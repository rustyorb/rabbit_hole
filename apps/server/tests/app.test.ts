import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { createApp } from "../src/app.js";

const open: EvidenceStore[] = [];

function app() {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-server-"));
  const store = openStore({
    dbPath: path.join(dir, "ledger.sqlite"),
    blobDir: path.join(dir, "blobs"),
  });
  open.push(store);
  return createApp(store);
}

afterEach(() => {
  for (const store of open) store.close();
  open.length = 0;
});

async function postJson(application: ReturnType<typeof createApp>, url: string, body: unknown) {
  return application.request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("ledger api", () => {
  test("drops text into a dossier and searches a claim", async () => {
    const application = app();
    const created = await postJson(application, "/api/investigations", { title: "Kite-4" });
    expect(created.status).toBe(201);
    const investigation = (await created.json()) as { id: string };
    const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978. The relay used a 400 MHz link designated NLI-K4.";
    const dropped = await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Memo",
      text,
      validFrom: "1978-03-12",
    });
    expect(dropped.status).toBe(201);
    const dossier = await application.request(`/api/investigations/${investigation.id}`);
    const body = (await dossier.json()) as { claims: { text: string; epistemic: { status: string; rule: string } }[]; artifacts: { sha256: string }[] };
    expect(body.claims.length).toBeGreaterThan(0);
    expect(body.claims[0]?.epistemic.rule).toBe("anchor.source_documented");
    const found = await application.request(`/api/investigations/${investigation.id}/search?q=NLI-K4`);
    const hits = (await found.json()) as { kind: string }[];
    expect(hits.some((hit) => hit.kind === "claim" || hit.kind === "entity")).toBe(true);
    const content = await application.request(`/api/artifacts/${(await (await application.request(`/api/investigations/${investigation.id}`)).json() as Promise<{ artifacts: { id: string }[] }>).artifacts[0]!.id}/content`);
    expect(content.status).toBe(200);
    expect(await content.text()).toContain("Northline Instruments");
  });

  test("a second artifact with the same sentence corroborates, and a contradiction overrides it", async () => {
    const application = app();
    const created = await postJson(application, "/api/investigations", { title: "Dispute" });
    const investigation = (await created.json()) as { id: string };
    const shared = "The relay used a 400 MHz link designated NLI-K4.";
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Memo",
      text: `${shared} Northline Instruments lists Kite-4 as withdrawn in 1981.`,
    });
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Log",
      text: `${shared} Northline Instruments lists Kite-4 as withdrawn in 1979.`,
    });
    const before = (await (await application.request(`/api/investigations/${investigation.id}`)).json()) as {
      claims: { id: string; text: string; epistemic: { status: string } }[];
    };
    const sharedClaims = before.claims.filter((claim) => claim.text === shared);
    expect(sharedClaims.every((claim) => claim.epistemic.status === "independently_corroborated")).toBe(true);
    const left = before.claims.find((claim) => claim.text.includes("1981"));
    const right = before.claims.find((claim) => claim.text.includes("1979"));
    expect(left && right).toBeTruthy();
    const contested = await postJson(application, `/api/investigations/${investigation.id}/contradictions`, {
      claimId: left!.id,
      otherClaimId: right!.id,
    });
    expect(contested.status).toBe(200);
    const after = (await contested.json()) as { claims: { id: string; epistemic: { status: string; rule: string } }[] };
    expect(after.claims.find((claim) => claim.id === left!.id)?.epistemic).toMatchObject({
      status: "contested",
      rule: "contradiction.contested",
    });
  });

  test("valid time hides the later fragment", async () => {
    const application = app();
    const created = await postJson(application, "/api/investigations", { title: "Dates" });
    const investigation = (await created.json()) as { id: string };
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Log",
      text: "Harbor Station logged the relay arrival in the March book.",
      validFrom: "1978-03-12",
    });
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Catalog",
      text: "A later catalog repeats the Kite-4 designation for collectors.",
      validFrom: "1990-01-01",
    });
    const during = (await (
      await application.request(`/api/investigations/${investigation.id}?validTime=1980-01-01`)
    ).json()) as { artifacts: { title: string }[] };
    expect(during.artifacts.map((artifact) => artifact.title)).toEqual(["Log"]);
  });

  test("global search spans investigations", async () => {
    const application = app();
    const a = (await (await postJson(application, "/api/investigations", { title: "One" })).json()) as { id: string };
    const b = (await (await postJson(application, "/api/investigations", { title: "Two" })).json()) as { id: string };
    await postJson(application, `/api/investigations/${a.id}/drop`, { title: "A", text: "UniqueAlphaToken in memo." });
    await postJson(application, `/api/investigations/${b.id}/drop`, { title: "B", text: "Other material." });
    const response = await application.request("/api/search?q=UniqueAlphaToken");
    const hits = (await response.json()) as { investigationTitle: string }[];
    expect(hits.some((hit) => hit.investigationTitle === "One")).toBe(true);
  });

  test("graph diff reports what a later drop added and which claims were relabeled", async () => {
    const application = app();
    const created = await postJson(application, "/api/investigations", { title: "Delta" });
    const investigation = (await created.json()) as { id: string };
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Memo",
      text: "Northline Instruments lists Kite-4 as withdrawn in 1981.",
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const from = new Date().toISOString();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Log",
      text: "Northline Instruments lists Kite-4 as withdrawn in 1979.",
    });
    const missing = await application.request(`/api/investigations/${investigation.id}/graph/diff`);
    expect(missing.status).toBe(400);
    const response = await application.request(`/api/investigations/${investigation.id}/graph/diff?from=${encodeURIComponent(from)}`);
    expect(response.status).toBe(200);
    const diff = (await response.json()) as {
      addedNodes: { kind: string; label: string }[];
      removedNodes: unknown[];
      relabeled: { before: string; after: string }[];
    };
    expect(diff.addedNodes.some((node) => node.kind === "artifact" && node.label === "Log")).toBe(true);
    expect(diff.removedNodes).toEqual([]);
    expect(diff.relabeled.some((item) => item.after === "contested")).toBe(true);
  });

  test("unknown investigation is a 404", async () => {
    const application = app();
    const response = await application.request("/api/investigations/missing");
    expect(response.status).toBe(404);
  });
});
