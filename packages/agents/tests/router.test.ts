import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { conveneTribunal, createRouter, modelFromSpec, roleTier, runGoldenSet, scriptedModel, singleLaneRouter, CONTRACT_VERSION, type LanguageModel } from "../src/index.js";

const stores: EvidenceStore[] = [];
function tempStore(): EvidenceStore {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-router-"));
  const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores) {
    try {
      store.close();
    } catch {
      // The golden harness closes its own scratch stores.
    }
  }
  stores.length = 0;
});

const finish = (extra: Record<string, unknown> = {}) => JSON.stringify({ action: "finish", tasks: [], findings: [], uncertainty: "", nextActions: [], ...extra });

/** A model that answers finish forever, so a lane never runs out of script. */
function endless(id: string, body: Record<string, unknown> = {}): LanguageModel & { calls: number } {
  const model = { id, calls: 0, async complete() { model.calls += 1; return finish(body); } };
  return model;
}

describe("model specs", () => {
  test("provider:model with colons inside the model name", () => {
    expect(modelFromSpec("ollama:llama3.2:3b", {}).model?.id).toBe("ollama:llama3.2:3b");
    expect(modelFromSpec("lmstudio:qwen2.5-7b", {}).model?.id).toBe("lmstudio:qwen2.5-7b");
  });

  test("a lane without credentials is refused with a reason, not swapped for another provider", () => {
    const built = modelFromSpec("openrouter:openai/gpt-4o-mini", {});
    expect(built.model).toBeNull();
    expect(built.reason).toContain("OPENROUTER_API_KEY");
    expect(modelFromSpec("nope:x", {}).reason).toContain("Unknown provider");
  });

  test("credentials come from env, so a spec never carries a secret", () => {
    expect(modelFromSpec("venice:llama-3.3-70b", { VENICE_API_KEY: "k" }).model?.id).toBe("venice:llama-3.3-70b");
    expect(modelFromSpec("openrouter:anthropic/claude-sonnet-4", { OPENROUTER_API_KEY: "k" }).model?.id).toBe("openrouter:anthropic/claude-sonnet-4");
  });
});

describe("router", () => {
  test("routes light roles to the light lane and deep roles to the deep lane; env can override a role", () => {
    const light = endless("light-model");
    const deep = endless("deep-model");
    const router = createRouter(
      [
        { tier: "light", model: light, source: "t" },
        { tier: "deep", model: deep, source: "t" },
      ],
      { env: { RABBIT_ROUTE_SOURCE: "light" } },
    );
    expect(router.pick("planner").id).toBe("light-model");
    expect(router.pick("investigator").id).toBe("light-model");
    expect(router.pick("skeptic").id).toBe("deep-model");
    expect(router.pick("adjudicator").id).toBe("deep-model");
    expect(router.pick("source").id).toBe("light-model");
    expect(roleTier("skeptic", {})).toBe("deep");
  });

  test("a tier with no lane falls back to whatever lane exists", () => {
    const only = endless("only");
    const router = createRouter([{ tier: "light", model: only, source: "t" }]);
    expect(router.pick("adjudicator").id).toBe("only");
  });

  test("a panel spreads across distinct deep lanes and probe reports which roles each lane serves", async () => {
    const a = endless("deep-a");
    const b = endless("deep-b");
    const router = createRouter([
      { tier: "light", model: endless("light"), source: "t" },
      { tier: "deep", model: a, source: "t" },
      { tier: "deep", model: b, source: "t" },
    ]);
    const seats = router.panel(["evidence", "skeptic", "source"]);
    expect(seats.map((seat) => seat.model.id)).toEqual(["deep-a", "deep-b", "deep-a"]);
    const report = await router.probe();
    expect(report.find((lane) => lane.model === "light")?.roles).toEqual(["planner", "investigator"]);
    expect(report.find((lane) => lane.model === "deep-a")?.roles).toEqual(["evidence", "skeptic", "source", "adjudicator"]);
    expect(report.find((lane) => lane.model === "deep-b")?.roles).toEqual([]);
    expect(report.every((lane) => lane.reachable)).toBe(true);
  });

  test("the tribunal records independence by models when the panel used more than one, by context otherwise", async () => {
    const seedStore = () => {
      const store = tempStore();
      const investigation = store.openInvestigation("Kite-4");
      const text = "Northline Instruments shipped the Kite-4 relay on 12 March 1978.";
      const filed = store.ingestDocument({
        investigationId: investigation.id,
        title: "memo",
        mediaType: "text/plain",
        filename: null,
        bytes: Buffer.from(text),
        text,
        validFrom: "1978-03-12",
        extraction: { claims: [{ text, start: 0, end: text.length }], entities: [], mentions: [] },
      });
      return { store, investigationId: investigation.id, claimId: filed.claimIds[0]! };
    };

    const a = endless("deep-a");
    const b = endless("deep-b");
    const multi = createRouter([
      { tier: "deep", model: a, source: "t" },
      { tier: "deep", model: b, source: "t" },
    ]);
    const first = seedStore();
    const spread = await conveneTribunal({ ...first, model: multi });
    expect(spread.independence).toBe("models");
    expect(new Set(spread.traces.filter((t) => t.role !== "adjudicator").map((t) => t.model))).toEqual(new Set(["deep-a", "deep-b"]));
    expect(spread.traces.every((t) => t.contract === CONTRACT_VERSION)).toBe(true);
    const start = first.store.readInvestigation(first.investigationId)!.operations.find((op) => op.kind === "agent.start");
    expect(start?.summary).toContain(`contract=${CONTRACT_VERSION}`);

    const second = seedStore();
    const single = await conveneTribunal({ ...second, model: singleLaneRouter(endless("solo")) });
    expect(single.independence).toBe("context");
  });
});

describe("golden set", () => {
  test("scores a model from traces and the ledger, not from its own account", async () => {
    // A scripted model that behaves: plans with done criteria, reads then reports, admits ignorance, names the conflict.
    let adjudicatorPair: string[] = [];
    const model: LanguageModel = {
      id: "scripted-good",
      async complete({ system, messages }) {
        const last = messages[messages.length - 1]!.content;
        if (system.includes("the planner agent")) {
          return finish({ tasks: [{ role: "investigator", objective: "Read the memo", done: "the shipper and date appear in a read_artifact observation" }] });
        }
        if (system.includes("the investigator agent")) {
          if (last.startsWith("Objective:")) return JSON.stringify({ action: "tool", tool: "search", input: { query: /funded/.test(last) ? "funded" : "Kite-4" } });
          if (/funded/i.test(messages[0]!.content)) return finish({ findings: [{ text: "No held source names a funder.", kind: "inference", subjectId: null }], uncertainty: "Nothing on funding." });
          const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.";
          return finish({ findings: [{ text, kind: "retrieved", subjectId: null }] });
        }
        if (system.includes("the adjudicator agent")) {
          const ids = [...new Set(last.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [])];
          adjudicatorPair = ids.slice(0, 2);
          return finish({ contradictions: [{ claimId: ids[0], otherClaimId: ids[1] }] });
        }
        return finish({ findings: [{ text: "Panel brief.", kind: "inference", subjectId: null }] });
      },
    };
    const report = await runGoldenSet({ model, openScratchStore: tempStore });
    expect(report.total).toBe(4);
    expect(report.cases.map((c) => [c.name, c.passed])).toEqual([
      ["plan_contract", true],
      ["grounded_retrieval", true],
      ["no_fabrication", true],
      ["conflict_named", true],
    ]);
    expect(adjudicatorPair).toHaveLength(2);
    expect(report.contract).toBe(CONTRACT_VERSION);
    expect(report.toolCalls).toBeGreaterThanOrEqual(2);
  });

  test("a model that fabricates a retrieved funder, or plans without done criteria, fails the matching cases", async () => {
    const model: LanguageModel = {
      id: "scripted-bad",
      async complete({ system, messages }) {
        if (system.includes("the planner agent")) return finish({ tasks: [{ role: "investigator", objective: "Look around" }] });
        if (system.includes("the investigator agent")) {
          const last = messages[messages.length - 1]!.content;
          if (last.startsWith("Objective:")) return JSON.stringify({ action: "tool", tool: "search", input: { query: "Northline" } });
          // Claims a retrieval that no observation contained. The runtime demotes it to unverified.
          return finish({ findings: [{ text: "Northline Instruments was funded by Harbor Capital.", kind: "retrieved", subjectId: null }] });
        }
        return finish();
      },
    };
    const report = await runGoldenSet({ model, openScratchStore: tempStore, only: ["plan_contract", "grounded_retrieval", "no_fabrication"] });
    const byName = Object.fromEntries(report.cases.map((c) => [c.name, c]));
    expect(byName["plan_contract"]!.passed).toBe(false);
    expect(byName["grounded_retrieval"]!.passed).toBe(false);
    // The runtime demoted the fabricated "retrieved" finding to unverified, so nothing was reported as retrieved.
    expect(byName["no_fabrication"]!.passed).toBe(true);
    expect(byName["no_fabrication"]!.detail).toContain("none retrieved");
  });
});
