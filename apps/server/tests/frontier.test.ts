import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { LanguageModel, ModelRouter } from "@rabbit-hole/agents";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { createApp, runDueFrontiers } from "../src/app.js";

const open: EvidenceStore[] = [];
let server: Server;
let base = "";
let noticeBody = "<html><title>Kite-4 notice</title><body><p>Northline Instruments withdrew Kite-4 in 1981.</p></body></html>";

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/notice") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(noticeBody);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  base = typeof address === "object" && address ? `http://127.0.0.1:${address.port}` : "";
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  for (const store of open) store.close();
  open.length = 0;
});

function boot() {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-frontier-"));
  const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
  open.push(store);
  const toolOptions = { allowPrivateFetch: true };
  return { store, app: createApp(store, { model: null, toolOptions }), toolOptions };
}

async function postJson(application: ReturnType<typeof createApp>, url: string, body: unknown) {
  return application.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

describe("frontier", () => {
  test("fetches a cited source that is not held, then detects a change on a watched source", async () => {
    const { store, app, toolOptions } = boot();
    const investigation = store.openInvestigation("Frontier");
    const memo = `Kite-4 was withdrawn in 1981. The notice is at ${base}/notice.`;
    await postJson(app, `/api/investigations/${investigation.id}/drop`, { title: "Memo", text: memo });

    let dossier = store.readInvestigation(investigation.id)!;
    expect(dossier.openQuestions.some((question) => question.kind === "missing_source" && question.target === `${base}/notice`)).toBe(true);

    // Pass 1 (no model): the missing source is fetched and preserved with provenance.
    const pass1 = await postJson(app, `/api/investigations/${investigation.id}/frontier`, {});
    expect(pass1.status).toBe(200);
    const body1 = (await pass1.json()) as { fetched: { url: string }[]; briefingId: string | null };
    expect(body1.fetched.map((item) => item.url)).toEqual([`${base}/notice`]);
    expect(body1.briefingId).toBeTruthy();

    dossier = store.readInvestigation(investigation.id)!;
    const notice = dossier.artifacts.find((artifact) => artifact.sourceUrl === `${base}/notice`);
    expect(notice?.acquiredBy).toBe("analyst");
    expect(dossier.openQuestions.some((question) => question.kind === "missing_source")).toBe(false);
    expect(dossier.briefings).toHaveLength(1);
    expect(dossier.briefings[0]?.lines[0]?.text).toContain("Fetched cited source");

    // Watch the fetched page, change it upstream, run a scheduled pass.
    store.addWatch({ investigationId: investigation.id, subjectId: notice!.id });
    const firstDue = store.scheduleFrontier({ investigationId: investigation.id, intervalHours: 24 }).nextDueAt;
    noticeBody = "<html><title>Kite-4 notice</title><body><p>Northline Instruments withdrew Kite-4 in 1979.</p></body></html>";

    const notDue = await runDueFrontiers(store, null, toolOptions, new Date());
    expect(notDue).toEqual([]);
    const due = await runDueFrontiers(store, null, toolOptions, new Date(Date.now() + 25 * 3_600_000));
    expect(due).toEqual([investigation.id]);

    dossier = store.readInvestigation(investigation.id)!;
    const supersedes = dossier.relationships.find((rel) => rel.kind === "supersedes");
    expect(supersedes?.toId).toBe(notice!.id);
    const fresh = dossier.artifacts.find((artifact) => artifact.id === supersedes?.fromId);
    expect(fresh?.acquiredBy).toBe("frontier");
    expect(fresh?.text).toContain("1979");
    expect(dossier.briefings).toHaveLength(2);
    expect(dossier.briefings[1]?.lines.some((line) => line.text.includes("changed at"))).toBe(true);
    expect(dossier.briefings[1]?.actions[0]).toContain("Compare the two snapshots");
    // The schedule was re-armed after the run.
    expect(Date.parse(dossier.frontierSchedule!.nextDueAt)).toBeGreaterThanOrEqual(Date.parse(firstDue));
    expect(dossier.operations.filter((op) => op.kind === "frontier.scheduled")).toHaveLength(2);
    // The old and new snapshots now disagree on the year, which the rule engine sees.
    expect(dossier.claims.some((claim) => claim.epistemic.rule === "numeric_conflict.contested")).toBe(true);
  });

  test("a pass skips a watch whose subject was tombstoned, and a burrow that cannot run is reported, not fatal", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rh-frontier-"));
    const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
    open.push(store);
    const finishing: LanguageModel = { id: "finishing", complete: async () => JSON.stringify({ action: "finish", tasks: [], findings: [], uncertainty: "", nextActions: [] }) };
    const app = createApp(store, { model: finishing });
    const investigation = store.openInvestigation("Stale watch");
    const dropped = (await (await postJson(app, `/api/investigations/${investigation.id}/drop`, { title: "Memo", text: "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978." })).json()) as { result: { claimIds: string[] } };
    const claimId = dropped.result.claimIds[0]!;
    store.addWatch({ investigationId: investigation.id, subjectId: claimId });
    store.tombstone(investigation.id, claimId, "claim");
    const pass = await postJson(app, `/api/investigations/${investigation.id}/frontier`, {});
    expect(pass.status).toBe(200);
    expect(((await pass.json()) as { targets: string[] }).targets).toEqual([]);

    // A lane that fails outright (a router with nothing behind it) costs the pass that burrow only.
    store.restore(investigation.id, claimId);
    const broken: ModelRouter = {
      kind: "router",
      lanes: [],
      warnings: [],
      pick: () => {
        throw new Error("No lane is configured for this role.");
      },
      panel: () => [],
      probe: async () => [],
    };
    const failing = await postJson(createApp(store, { model: broken }), `/api/investigations/${investigation.id}/frontier`, {});
    expect(failing.status).toBe(200);
    const body = (await failing.json()) as { targets: string[]; skipped: { subjectId: string; reason: string }[] };
    expect(body.targets).toEqual([]);
    expect(body.skipped).toEqual([{ subjectId: claimId, reason: "burrow failed: No lane is configured for this role." }]);
  });

  test("an agent in a burrow the Frontier launched may fetch only what the policy lets the Frontier fetch", async () => {
    // Plans one task; the investigator's first move is to fetch the notice, then it finishes.
    const model: LanguageModel = {
      id: "fetcher",
      async complete({ system, messages }) {
        if (/planner agent/.test(system)) return JSON.stringify({ action: "finish", tasks: [{ role: "investigator", objective: "Kite-4 withdrawn in 1981 or 1979: fetch the notice." }], findings: [], uncertainty: "", nextActions: [] });
        if (messages.length === 1) return JSON.stringify({ action: "tool", tool: "fetch_url", input: { url: `${base}/notice` } });
        return JSON.stringify({ action: "finish", findings: [], uncertainty: "", nextActions: [] });
      },
    };
    const run = async (policy: Record<string, unknown> | null, route: "frontier" | "burrow") => {
      const dir = mkdtempSync(path.join(tmpdir(), "rh-frontier-"));
      const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
      open.push(store);
      const app = createApp(store, { model, toolOptions: { allowPrivateFetch: true } });
      const id = store.openInvestigation("Bound").id;
      const first = (await (await postJson(app, `/api/investigations/${id}/drop`, { title: "Memo", text: "Kite-4 was withdrawn in 1981." })).json()) as { result: { claimIds: string[] } };
      await postJson(app, `/api/investigations/${id}/drop`, { title: "Log", text: "Kite-4 was withdrawn in 1979." });
      if (policy) await postJson(app, `/api/investigations/${id}/frontier/policy`, policy);
      const response = await postJson(app, `/api/investigations/${id}/${route}`, route === "burrow" ? { subjectId: first.result.claimIds[0], depth: 1 } : {});
      expect(response.status).toBe(200);
      const dossier = store.readInvestigation(id)!;
      return {
        fetched: dossier.artifacts.filter((artifact) => artifact.sourceUrl).length,
        observed: dossier.operations.filter((op) => op.kind === "agent.tool").map((op) => op.summary),
      };
    };
    expect((await run(null, "frontier")).fetched).toBe(1);
    expect((await run({ allowedHosts: ["127.0.0.1"] }, "frontier")).fetched).toBe(1);
    const unasked = await run({ autoFetch: false }, "frontier");
    expect(unasked.fetched).toBe(0);
    // The pass burrows the conflict and the unmerged name; each investigator asks, and each is refused.
    expect(unasked.observed.length).toBeGreaterThan(0);
    expect([...new Set(unasked.observed)]).toEqual(["fetch_url: URL fetch refused: the investigation's policy does not authorize fetching without approval. Nothing was fetched."]);
    const otherHost = await run({ allowedHosts: ["example.org"] }, "frontier");
    expect(otherHost.fetched).toBe(0);
    expect(otherHost.observed[0]).toContain("the host is not in the policy's authorized list");
    // A burrow a person launched is their own decision; the Frontier's contract does not gate it.
    expect((await run({ autoFetch: false }, "burrow")).fetched).toBe(1);
  });

  test("a pass spends no more model turns than the policy's turns per pass", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rh-frontier-"));
    const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
    open.push(store);
    let calls = 0;
    const model: LanguageModel = {
      id: "counting",
      async complete({ system }) {
        calls += 1;
        if (/planner agent/.test(system)) return JSON.stringify({ action: "finish", tasks: [{ role: "investigator", objective: "Kite-4 withdrawn in 1981 or 1979: search the ledger." }], findings: [], uncertainty: "", nextActions: [] });
        return JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } });
      },
    };
    const app = createApp(store, { model });
    const id = store.openInvestigation("Capped").id;
    // Two things to burrow: the conflict between the memos and the unmerged name they share.
    await postJson(app, `/api/investigations/${id}/drop`, { title: "Memo", text: "Kite-4 was withdrawn in 1981." });
    await postJson(app, `/api/investigations/${id}/drop`, { title: "Log", text: "Kite-4 was withdrawn in 1979." });
    await postJson(app, `/api/investigations/${id}/frontier/policy`, { maxTurnsPerPass: 3 });
    const pass = await postJson(app, `/api/investigations/${id}/frontier`, {});
    expect(pass.status).toBe(200);
    const body = (await pass.json()) as { traces: { turns: number }[] };
    expect(calls).toBeLessThanOrEqual(3);
    expect(body.traces.reduce((sum, trace) => sum + trace.turns, 0)).toBe(calls);
  });

  test("an idle pass records no campaign, and a revisit interval outside the range is a 400", async () => {
    const { store, app } = boot();
    const investigation = store.openInvestigation("Idle");
    await postJson(app, `/api/investigations/${investigation.id}/drop`, { title: "Note", text: "A single sentence with nothing in it to follow up on." });
    const before = store.readInvestigation(investigation.id)!.operations.length;
    const pass = await postJson(app, `/api/investigations/${investigation.id}/frontier`, {});
    expect(pass.status).toBe(200);
    const after = store.readInvestigation(investigation.id)!;
    expect(after.agentCampaigns).toEqual([]);
    expect(after.operations).toHaveLength(before);

    for (const intervalHours of [-5, 0, 1e15]) {
      const refused = await postJson(app, `/api/investigations/${investigation.id}/frontier/schedule`, { intervalHours });
      expect(refused.status, String(intervalHours)).toBe(400);
      expect(((await refused.json()) as { message: string }).message).toContain("between 1 and 720 hours");
    }
    expect(store.readInvestigation(investigation.id)!.frontierSchedule).toBeNull();
    const accepted = await postJson(app, `/api/investigations/${investigation.id}/frontier/schedule`, { intervalHours: 6 });
    expect(accepted.status).toBe(200);
    // A due, idle schedule re-arms and spends one operation on the ledger: the schedule itself.
    const due = await runDueFrontiers(store, null, undefined, new Date(Date.now() + 7 * 3_600_000));
    expect(due).toEqual([investigation.id]);
    const rearmed = store.readInvestigation(investigation.id)!;
    expect(rearmed.agentCampaigns).toEqual([]);
    expect(rearmed.operations.slice(before).map((op) => op.kind)).toEqual(["frontier.scheduled", "frontier.scheduled"]);
  });

  test("the policy gates what a pass does; unauthorized work is reported as pending, not done", async () => {
    const { store, app } = boot();
    const investigation = store.openInvestigation("Gated");
    await postJson(app, `/api/investigations/${investigation.id}/drop`, { title: "Memo", text: `Kite-4 was withdrawn in 1981. The notice is at ${base}/notice.` });

    // Authorize only an unrelated host: the fetch is an opportunity, but not an automatic one.
    const policy = await postJson(app, `/api/investigations/${investigation.id}/frontier/policy`, { allowedHosts: "example.org", autoBurrow: false, maxTurnsPerPass: 3 });
    expect(policy.status).toBe(200);
    const dossier = (await policy.json()) as { dossier: { frontierPolicy: { allowedHosts: string[]; autoBurrow: boolean; maxTurnsPerPass: number }; opportunities: { kind: string; automatic: boolean; reasons: string[] }[] } };
    expect(dossier.dossier.frontierPolicy).toMatchObject({ allowedHosts: ["example.org"], autoBurrow: false, maxTurnsPerPass: 3 });
    const fetchItem = dossier.dossier.opportunities.find((item) => item.kind === "missing_source");
    expect(fetchItem?.automatic).toBe(false);
    expect(fetchItem?.reasons).toContain("host not in the authorized list");

    const pass = await postJson(app, `/api/investigations/${investigation.id}/frontier`, {});
    const body = (await pass.json()) as { fetched: unknown[]; pending: { kind: string; reason: string }[] };
    expect(body.fetched).toEqual([]);
    expect(body.pending.some((item) => item.kind === "missing_source" && item.reason === "host not in the authorized list")).toBe(true);
    const after = store.readInvestigation(investigation.id)!;
    expect(after.artifacts).toHaveLength(1);
    expect(after.briefings[0]?.lines[0]?.text).toContain("for approval");

    // Widening the contract lets the next pass fetch it.
    await postJson(app, `/api/investigations/${investigation.id}/frontier/policy`, { allowedHosts: [] });
    const pass2 = await postJson(app, `/api/investigations/${investigation.id}/frontier`, {});
    const body2 = (await pass2.json()) as { fetched: { url: string }[] };
    expect(body2.fetched.map((item) => item.url)).toEqual([`${base}/notice`]);
  });
});
