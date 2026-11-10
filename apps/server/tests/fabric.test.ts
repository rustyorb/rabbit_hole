import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { createRouter, CONTRACT_VERSION, type LanguageModel, type ModelSource, type WebSearch } from "@rabbit-hole/agents";
import { createApp } from "../src/app.js";

const open: EvidenceStore[] = [];
afterEach(() => {
  for (const store of open) {
    try {
      store.close();
    } catch {
      // scratch stores are closed by the harness
    }
  }
  open.length = 0;
});

function tempStore(): EvidenceStore {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-fabric-"));
  const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
  open.push(store);
  return store;
}

const finish = (extra: Record<string, unknown> = {}) => JSON.stringify({ action: "finish", tasks: [], findings: [], uncertainty: "", nextActions: [], ...extra });

function lane(id: string, reachable: boolean): LanguageModel {
  return {
    id,
    async probe() {
      return { reachable, detail: reachable ? `${id} reachable.` : `${id} is down.` };
    },
    async complete({ system }) {
      if (system.includes("the planner agent")) return finish({ tasks: [{ role: "investigator", objective: "x", done: "y" }] });
      return finish();
    },
  };
}

describe("agent fabric over HTTP", () => {
  test("health reports every lane, the roles it serves, the contract version, and unreachable lanes by name", async () => {
    const router = createRouter([
      { tier: "light", model: lane("ollama:small", true), source: "RABBIT_MODEL_LIGHT" },
      { tier: "deep", model: lane("openrouter:big", false), source: "RABBIT_MODEL_DEEP" },
    ]);
    const app = createApp(tempStore(), { model: router });
    const health = (await (await app.request("/api/health")).json()) as {
      model: string;
      reachable: boolean;
      detail: string;
      contract: string;
      lanes: { tier: string; model: string; roles: string[]; reachable: boolean }[];
    };
    expect(health.model).toBe("ollama:small");
    expect(health.reachable).toBe(false);
    expect(health.detail).toContain("openrouter:big");
    expect(health.contract).toBe(CONTRACT_VERSION);
    expect(health.lanes.map((item) => [item.tier, item.model, item.reachable])).toEqual([
      ["light", "ollama:small", true],
      ["deep", "openrouter:big", false],
    ]);
    expect(health.lanes[0]!.roles).toEqual(["planner", "investigator"]);
  });

  test("the golden set runs against the chosen tier on scratch ledgers and leaves the real ledger untouched", async () => {
    const real = tempStore();
    const router = createRouter([
      { tier: "light", model: lane("light-lane", true), source: "t" },
      { tier: "deep", model: lane("deep-lane", true), source: "t" },
    ]);
    const app = createApp(real, { model: router, openScratchStore: tempStore });
    const before = real.listInvestigations().length;

    const response = await app.request("/api/evals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tier: "deep", only: ["plan_contract", "no_fabrication"] }),
    });
    expect(response.status).toBe(200);
    const report = (await response.json()) as { model: string; contract: string; cases: { name: string; passed: boolean }[]; total: number };
    expect(report.model).toBe("deep-lane");
    expect(report.contract).toBe(CONTRACT_VERSION);
    expect(report.cases.map((item) => item.name)).toEqual(["plan_contract", "no_fabrication"]);
    expect(report.cases[0]!.passed).toBe(true);
    expect(real.listInvestigations().length).toBe(before);

    const listed = (await (await app.request("/api/evals")).json()) as { model: string }[];
    expect(listed.map((item) => item.model)).toEqual(["deep-lane"]);
  });

  test("with no model, health says why: what the environment asked for and could not be built, then how to configure one", async () => {
    const note = "ANTHROPIC_API_KEY is set but the configuration names no model. Set ANTHROPIC_MODEL, or a lane as anthropic:<model id>, to an id from the provider's own list. anthropic is not used.";
    const app = createApp(tempStore(), { model: null, modelNotes: [note] });
    const health = (await (await app.request("/api/health")).json()) as { model: string | null; reachable: boolean; detail: string; warnings: string[] };
    expect(health.model).toBeNull();
    expect(health.reachable).toBe(false);
    expect(health.warnings).toEqual([note]);
    expect(health.detail.startsWith(`${note} No model is configured. Set a provider and its model id`)).toBe(true);
    // The agent routes refuse with the same help rather than a bare status.
    const refused = await app.request("/api/investigations/x/burrow", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { message: string }).message).toContain("GEMINI_API_KEY");
  });

  test("health names the web search backend, how it was chosen, and whether it answers", async () => {
    const backend = (reachable: boolean): WebSearch => ({
      backend: "searxng",
      search: async () => ({ leads: [] }),
      probe: async () => ({ reachable, detail: "SearXNG at http://192.168.0.177:8888 could not be reached: ETIMEDOUT." }),
    });
    const chosen = "Web search uses searxng. brave and tavily are also configured; set RABBIT_SEARCH to choose.";
    const searchOf = async (options: Parameters<typeof createApp>[1]) => ((await (await createApp(tempStore(), options).request("/api/health")).json()) as { search: unknown }).search;
    expect(await searchOf({ model: lane("solo", true), toolOptions: { search: backend(true) }, searchDetail: chosen })).toEqual({ backend: "searxng", reachable: true, detail: chosen });
    expect(await searchOf({ model: lane("solo", true), toolOptions: { search: backend(false) }, searchDetail: chosen })).toEqual({
      backend: "searxng",
      reachable: false,
      detail: `${chosen} SearXNG at http://192.168.0.177:8888 could not be reached: ETIMEDOUT.`,
    });
    const none = "No web search backend is configured. Set SEARXNG_BASE_URL, BRAVE_SEARCH_API_KEY, TAVILY_API_KEY.";
    expect(await searchOf({ model: null, searchDetail: none })).toEqual({ backend: null, reachable: false, detail: none });
  });

  test("a tribunal's answer says whether its panel was independent by models or by context alone", async () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Panel");
    const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.";
    const filed = store.ingestDocument({ investigationId: investigation.id, title: "Memo", mediaType: "text/plain", filename: null, bytes: Buffer.from(text), text, validFrom: null, extraction: { claims: [{ text, start: 0, end: text.length }], entities: [], mentions: [] } });
    const convene = async (model: ModelSource) => {
      const response = await createApp(store, { model }).request(`/api/investigations/${investigation.id}/tribunal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claimId: filed.claimIds[0] }) });
      return (await response.json()) as { independence: string; traces: { role: string; model: string }[] };
    };
    const mixed = await convene(
      createRouter([
        { tier: "light", model: lane("light-lane", true), source: "RABBIT_MODEL_LIGHT" },
        { tier: "deep", model: lane("anthropic:deep", true), source: "RABBIT_MODEL_DEEP" },
        { tier: "deep", model: lane("openrouter:panel", true), source: "RABBIT_MODEL_PANEL[0]" },
      ]),
    );
    expect(mixed.independence).toBe("models");
    expect(mixed.traces.map((trace) => `${trace.role}=${trace.model}`)).toEqual(["evidence=anthropic:deep", "skeptic=openrouter:panel", "source=anthropic:deep", "adjudicator=anthropic:deep"]);
    expect((await convene(lane("solo", true))).independence).toBe("context");
  });

  test("without a scratch store the evals route refuses instead of writing into the ledger", async () => {
    const app = createApp(tempStore(), { model: lane("solo", true) });
    const response = await app.request("/api/evals", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(response.status).toBe(501);
  });
});
