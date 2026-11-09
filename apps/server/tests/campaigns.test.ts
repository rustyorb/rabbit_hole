import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import type { LanguageModel } from "@rabbit-hole/agents";
import { createApp } from "../src/app.js";

const open: EvidenceStore[] = [];

afterEach(() => {
  for (const store of open) store.close();
  open.length = 0;
});

async function postJson(application: ReturnType<typeof createApp>, url: string, body: unknown) {
  return application.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

describe("campaign control", () => {
  test("a running burrow is visible as active and can be terminated; the ledger keeps the reason", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rh-campaigns-"));
    const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
    open.push(store);
    const investigation = store.openInvestigation("Control");
    const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.";
    const filed = store.ingestDocument({
      investigationId: investigation.id,
      title: "Memo",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from(text),
      text,
      validFrom: null,
      extraction: { claims: [{ text, start: 0, end: text.length }], entities: [], mentions: [] },
    });
    // A model that plans instantly, then answers each tool-calling turn slowly so a stop can land mid-run.
    let calls = 0;
    const model: LanguageModel = {
      id: "slow-scripted",
      async complete() {
        calls += 1;
        if (calls === 1) return JSON.stringify({ action: "finish", tasks: [{ role: "investigator", objective: "Keep searching." }], findings: [], uncertainty: "", nextActions: [] });
        await new Promise((resolve) => setTimeout(resolve, 60));
        return JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } });
      },
    };
    const app = createApp(store, { model });

    const running = postJson(app, `/api/investigations/${investigation.id}/burrow`, { subjectId: filed.claimIds[0], depth: 1, maxTurns: 40, maxToolCalls: 40 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const listed = (await (await app.request(`/api/campaigns/active?investigationId=${investigation.id}`)).json()) as { id: string; kind: string; steps: number; stopping: boolean }[];
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ kind: "burrow", stopping: false });
    expect(listed[0]!.steps).toBeGreaterThan(0);

    const stopped = await postJson(app, `/api/campaigns/${listed[0]!.id}/stop`, {});
    expect(stopped.status).toBe(200);
    expect(((await stopped.json()) as { stopping: boolean }).stopping).toBe(true);

    const response = await running;
    expect(response.status).toBe(200);
    const body = (await response.json()) as { terminated: boolean; traces: { role: string; status: string; uncertainty: string }[] };
    expect(body.terminated).toBe(true);
    const investigator = body.traces.find((trace) => trace.role === "investigator");
    expect(investigator?.status).toBe("stopped");
    expect(investigator?.uncertainty).toContain("Terminated by the analyst");
    expect(calls).toBeLessThan(40);
    expect((await (await app.request("/api/campaigns/active")).json()) as unknown[]).toEqual([]);
    expect(store.readInvestigation(investigation.id)!.operations.some((op) => op.kind === "agent.stop" && op.summary.includes("Terminated"))).toBe(true);
    expect((await (await postJson(app, "/api/campaigns/nope/stop", {})).json()) as { error: string }).toMatchObject({ error: "not_found" });
  });

  test("a paused campaign makes no model calls until resumed, and both interventions are on the ledger", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rh-campaigns-"));
    const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
    open.push(store);
    const investigation = store.openInvestigation("Pause");
    const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.";
    const filed = store.ingestDocument({
      investigationId: investigation.id,
      title: "Memo",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from(text),
      text,
      validFrom: null,
      extraction: { claims: [{ text, start: 0, end: text.length }], entities: [], mentions: [] },
    });
    let calls = 0;
    const model: LanguageModel = {
      id: "slow-scripted",
      async complete() {
        calls += 1;
        if (calls === 1) return JSON.stringify({ action: "finish", tasks: [{ role: "investigator", objective: "Keep searching." }], findings: [], uncertainty: "", nextActions: [] });
        await new Promise((resolve) => setTimeout(resolve, 40));
        return JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } });
      },
    };
    const app = createApp(store, { model });
    const running = postJson(app, `/api/investigations/${investigation.id}/burrow`, { subjectId: filed.claimIds[0], depth: 1, maxTurns: 40, maxToolCalls: 40 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const [listed] = (await (await app.request(`/api/campaigns/active`)).json()) as { id: string; paused: boolean }[];
    expect(listed?.paused).toBe(false);

    const paused = (await (await postJson(app, `/api/campaigns/${listed!.id}/pause`, {})).json()) as { paused: boolean; pausedAt: string | null };
    expect(paused.paused).toBe(true);
    expect(paused.pausedAt).not.toBeNull();
    // Let the in-flight call land, then observe that no new calls are made while paused.
    await new Promise((resolve) => setTimeout(resolve, 80));
    const frozen = calls;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(calls).toBe(frozen);

    const resumed = (await (await postJson(app, `/api/campaigns/${listed!.id}/resume`, {})).json()) as { paused: boolean };
    expect(resumed.paused).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(calls).toBeGreaterThan(frozen);

    await postJson(app, `/api/campaigns/${listed!.id}/stop`, {});
    expect((await running).status).toBe(200);
    const kinds = store.readInvestigation(investigation.id)!.operations.map((op) => op.kind);
    expect(kinds).toContain("agent.pause");
    expect(kinds).toContain("agent.resume");
  });
});
