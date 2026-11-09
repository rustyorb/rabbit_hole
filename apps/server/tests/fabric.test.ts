import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { createRouter, CONTRACT_VERSION, type LanguageModel } from "@rabbit-hole/agents";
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

  test("without a scratch store the evals route refuses instead of writing into the ledger", async () => {
    const app = createApp(tempStore(), { model: lane("solo", true) });
    const response = await app.request("/api/evals", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(response.status).toBe(501);
  });
});
