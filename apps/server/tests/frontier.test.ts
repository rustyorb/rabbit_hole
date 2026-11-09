import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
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
