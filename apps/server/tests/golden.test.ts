import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { createApp } from "../src/app.js";

const open: EvidenceStore[] = [];

function application() {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-golden-"));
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

const memo =
  "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978. The relay used a 400 MHz link designated NLI-K4. Northline Instruments lists Kite-4 as withdrawn in 1981.";
const log =
  "Harbor Station logged the relay on 12 March 1978. The relay used a 400 MHz link designated NLI-K4. Northline Instruments lists Kite-4 as withdrawn in 1979.";

describe("golden northline investigation", () => {
  test("the sample fragments produce anchored claims, corroboration, and an unmerged identity", async () => {
    const app = application();
    const created = await app.request("/api/investigations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Kite-4" }),
    });
    const investigation = (await created.json()) as { id: string };
    await app.request(`/api/investigations/${investigation.id}/drop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Northline memo", text: memo, validFrom: "1978-03-12" }),
    });
    await app.request(`/api/investigations/${investigation.id}/drop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Harbor Station log", text: log, validFrom: "1978-03-12" }),
    });
    const dossier = (await (await app.request(`/api/investigations/${investigation.id}`)).json()) as {
      claims: { text: string; epistemic: { status: string; rule: string } }[];
      identityCandidates: { label: string }[];
      citation: { statement: string };
      openQuestions: { kind: string }[];
    };
    const shared = dossier.claims.filter((claim) => claim.text === "The relay used a 400 MHz link designated NLI-K4.");
    expect(shared).toHaveLength(2);
    expect(shared.every((claim) => claim.epistemic.status === "independently_corroborated")).toBe(true);
    expect(shared[0]?.epistemic.rule).toBe("lineage.independently_corroborated");
    expect(dossier.identityCandidates.map((candidate) => candidate.label)).toEqual(
      expect.arrayContaining(["Harbor Station", "Northline Instruments"]),
    );
    expect(dossier.citation.statement).toBe("No circularity detected among the 2 artifacts held in this investigation.");
    expect(dossier.openQuestions.some((question) => question.kind === "identity")).toBe(true);

    const exported = await app.request(`/api/investigations/${investigation.id}/export`);
    expect(exported.status).toBe(200);
    const archive = (await exported.json()) as { events: { type: string }[] };
    expect(archive.events.some((event) => event.type === "artifact.preserved")).toBe(true);
    expect(archive.events.some((event) => event.type === "claim.asserted")).toBe(true);
  });
});
