import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { intakeReport, openStore, type EvidenceStore } from "../src/index.js";

const stores: EvidenceStore[] = [];
afterEach(() => {
  for (const store of stores) store.close();
  stores.length = 0;
});

function tempStore(): EvidenceStore {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-intake-"));
  const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
  stores.push(store);
  return store;
}

function file(store: EvidenceStore, investigationId: string, title: string, text: string, mediaType = "text/plain") {
  const names = ["Northline Instruments", "Harbor Station", "Kite-4", "Delta Works"].filter((name) => text.includes(name));
  return store.ingestDocument({
    investigationId,
    title,
    mediaType,
    filename: null,
    bytes: Buffer.from(text),
    text,
    validFrom: null,
    extraction: {
      claims: text.split(/(?<=\.)\s+/).map((sentence) => ({ text: sentence, start: text.indexOf(sentence), end: text.indexOf(sentence) + sentence.length })),
      entities: names.map((name) => ({ text: name, start: text.indexOf(name), end: text.indexOf(name) + name.length, kind: "name" })),
      mentions: names.map((_, entityIndex) => ({ claimIndex: 0, entityIndex })),
    },
  });
}

describe("intake report", () => {
  it("separates what is known, what is new, and where to go next", () => {
    const store = tempStore();
    const other = store.openInvestigation("Other").id;
    file(store, other, "Elsewhere", "Harbor Station appears in another investigation entirely.");
    const investigationId = store.openInvestigation("Main").id;
    file(store, investigationId, "Northline memo", "Northline Instruments shipped the Kite-4 relay to Harbor Station. Northline Instruments lists Kite-4 as withdrawn in 1979.");
    const second = file(store, investigationId, "Harbor log", "Harbor Station logged the relay. Northline Instruments lists Kite-4 as withdrawn in 1981. Delta Works was not involved. See the Northline memo.");
    const dossier = store.readInvestigation(investigationId)!;
    const report = intakeReport(dossier, second.artifactId, second.duplicate)!;

    expect(report.submitted).toMatchObject({ title: "Harbor log", claims: 4, entities: 4, anchoring: "line", duplicate: false });
    expect(report.submitted.anchored).toBe(4);
    expect(report.known.repeatedEntities.map((item) => item.name).sort()).toEqual(["Harbor Station", "Kite-4", "Northline Instruments"]);
    expect(report.known.cites).toEqual([{ artifactId: expect.any(String), title: "Northline memo" }]);
    expect(report.known.echoes.some((echo) => echo.kind === "entity" && echo.label.toLowerCase().includes("harbor"))).toBe(true);
    expect(report.unfamiliar.newEntities.map((item) => item.name)).toEqual(["Delta Works"]);
    expect(report.opportunities.some((question) => question.kind === "conflict")).toBe(true);
    expect(report.quality[0]).toContain("anchored to lines");
  });

  it("is honest about a duplicate and about material with no text", () => {
    const store = tempStore();
    const investigationId = store.openInvestigation("Main").id;
    const first = file(store, investigationId, "Memo", "Northline Instruments shipped the Kite-4 relay to Harbor Station.");
    const again = file(store, investigationId, "Memo again", "Northline Instruments shipped the Kite-4 relay to Harbor Station.");
    expect(again.duplicate).toBe(true);
    expect(again.artifactId).toBe(first.artifactId);
    const dossier = store.readInvestigation(investigationId)!;
    expect(intakeReport(dossier, again.artifactId, true)!.quality[0]).toContain("Byte-identical");

    const image = store.ingestDocument({
      investigationId,
      title: "scan.png",
      mediaType: "image/png",
      filename: "scan.png",
      bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      text: "Image scan.png: png 2×3, 4 bytes. Preserved as bytes; no text was read from it.",
      validFrom: null,
      extraction: { claims: [], entities: [], mentions: [] },
    });
    const report = intakeReport(store.readInvestigation(investigationId)!, image.artifactId)!;
    expect(report.submitted.claims).toBe(0);
    expect(report.quality.join(" ")).toMatch(/OCR and visual analysis are not available/);
    expect(intakeReport(dossier, "missing")).toBeNull();
  });
});
