import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore, type IntakeReport } from "@rabbit-hole/evidence";
import { createApp } from "../src/app.js";

const open: EvidenceStore[] = [];
afterEach(() => {
  for (const store of open) store.close();
  open.length = 0;
});

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-intake-"));
  const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
  open.push(store);
  return { store, app: createApp(store), investigationId: store.openInvestigation("Intake").id };
}

async function postJson(application: ReturnType<typeof createApp>, url: string, body: unknown) {
  return application.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

describe("DROP intake", () => {
  test("a text drop answers with an intake report: submitted, known, unfamiliar, opportunities", async () => {
    const { app, investigationId } = fixture();
    await postJson(app, `/api/investigations/${investigationId}/drop`, {
      title: "Northline memo",
      text: "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978. Northline Instruments lists Kite-4 as withdrawn in 1979.",
    });
    const response = await postJson(app, `/api/investigations/${investigationId}/drop`, {
      title: "Harbor log",
      text: "Harbor Station logged the relay on 12 March 1978. Northline Instruments lists Kite-4 as withdrawn in 1981. Delta Works was never consulted. See the Northline memo.",
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { intake: IntakeReport };
    expect(body.intake.submitted.title).toBe("Harbor log");
    expect(body.intake.submitted.anchoring).toBe("line");
    expect(body.intake.known.repeatedEntities.map((item) => item.name)).toEqual(expect.arrayContaining(["Harbor Station", "Northline Instruments"]));
    expect(body.intake.known.cites.map((item) => item.title)).toEqual(["Northline memo"]);
    expect(body.intake.unfamiliar.newEntities.map((item) => item.name)).toContain("Delta Works");
    expect(body.intake.opportunities.some((question) => question.kind === "conflict")).toBe(true);

    const again = await app.request(`/api/investigations/${investigationId}/artifacts/${body.intake.artifactId}/intake`);
    expect(again.status).toBe(200);
    expect(((await again.json()) as IntakeReport).artifactId).toBe(body.intake.artifactId);
  });

  test("a JSON file becomes path-anchored claims", async () => {
    const { app, investigationId, store } = fixture();
    const form = new FormData();
    form.set("file", new File([JSON.stringify({ vendor: "Northline Instruments", units: [{ model: "Kite-4", status: "withdrawn" }] })], "records.json", { type: "application/json" }));
    const response = await app.request(`/api/investigations/${investigationId}/drop`, { method: "POST", body: form });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { intake: IntakeReport };
    expect(body.intake.submitted.mediaType).toBe("application/json");
    expect(body.intake.submitted.anchoring).toBe("path");
    const dossier = store.readInvestigation(investigationId)!;
    const claim = dossier.claims.find((item) => item.text.includes("$.units[0].model"));
    expect(claim?.locator).toBe("path $.units[0].model");
  });

  test("an image is preserved with its dimensions and an honest no-OCR note", async () => {
    const { app, investigationId } = fixture();
    const png = new Uint8Array(32);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    png.set([0, 0, 0x04, 0x00], 16);
    png.set([0, 0, 0x03, 0x00], 20);
    const form = new FormData();
    form.set("file", new File([png], "scan.png", { type: "image/png" }));
    const response = await app.request(`/api/investigations/${investigationId}/drop`, { method: "POST", body: form });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { intake: IntakeReport; dossier: { artifacts: { text: string | null; mediaType: string }[] } };
    expect(body.intake.submitted.mediaType).toBe("image/png");
    expect(body.intake.submitted.claims).toBe(0);
    expect(body.intake.quality.join(" ")).toMatch(/OCR and visual analysis are not available/);
    expect(body.dossier.artifacts[0]?.text).toContain("png 1024×768");
  });
});
