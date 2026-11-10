import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "../src/index.js";

const stores: EvidenceStore[] = [];

function tempStore(now?: () => string): EvidenceStore {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-evidence-"));
  const store = openStore({
    dbPath: path.join(dir, "ledger.sqlite"),
    blobDir: path.join(dir, "blobs"),
    ...(now ? { now } : {}),
  });
  stores.push(store);
  return store;
}

afterEach(() => {
  for (const store of stores) store.close();
  stores.length = 0;
});

describe("EvidenceStore", () => {
  test("retitle appends a new event and leaves the original title in the log", () => {
    let clock = "2020-01-01T00:00:00.000Z";
    const store = tempStore(() => clock);
    const opened = store.openInvestigation("Alpha");
    clock = "2021-01-01T00:00:00.000Z";
    const renamed = store.retitle(opened.id, "Beta");

    expect(renamed.title).toBe("Beta");
    const events = store.listEvents();
    expect(events.map((event) => event.type)).toEqual(["investigation.opened", "investigation.retitled"]);
    expect(events[0]?.payload["title"]).toBe("Alpha");
    expect(store.listInvestigations({ recordedAt: "2020-06-01T00:00:00.000Z" }).map((item) => item.title)).toEqual([
      "Alpha",
    ]);
    expect(store.listInvestigations({ recordedAt: "2021-06-01T00:00:00.000Z" }).map((item) => item.title)).toEqual([
      "Beta",
    ]);
  });

  test("ingest preserves bytes, anchors claims, and skips a duplicate hash", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Kite-4");
    const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.";
    const first = store.ingestDocument({
      investigationId: investigation.id,
      title: "Memo",
      mediaType: "text/plain",
      filename: "memo.txt",
      bytes: Buffer.from(text),
      text,
      validFrom: "1978-03-12",
      extraction: {
        claims: [{ text, start: 0, end: text.length }],
        entities: [{ text: "Northline Instruments", start: 0, end: 22, kind: "name" }],
        mentions: [{ claimIndex: 0, entityIndex: 0 }],
      },
    });
    const again = store.ingestDocument({
      investigationId: investigation.id,
      title: "Memo",
      mediaType: "text/plain",
      filename: "memo.txt",
      bytes: Buffer.from(text),
      text,
      validFrom: "1978-03-12",
      extraction: { claims: [], entities: [], mentions: [] },
    });

    expect(again.duplicate).toBe(true);
    expect(again.artifactId).toBe(first.artifactId);
    const dossier = store.readInvestigation(investigation.id);
    expect(dossier?.artifacts).toHaveLength(1);
    expect(dossier?.claims[0]?.text).toBe(text);
    expect(dossier?.claims[0]?.entityIds).toEqual(first.entityIds);
    expect(dossier?.claims[0]?.epistemic.status).toBe("source_documented");
    expect(store.readBlob(dossier!.artifacts[0]!.sha256)?.toString("utf8")).toBe(text);
    const preserved = store.listEvents().filter((event) => event.type === "artifact.preserved");
    expect(preserved).toHaveLength(1);
  });

  test("valid time hides a later artifact without erasing it", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Dates");
    const early = "Harbor Station logged the relay in March 1978.";
    const late = "A catalog printed in 1990 repeats the designation.";
    store.ingestDocument({
      investigationId: investigation.id,
      title: "Log",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from(early),
      text: early,
      validFrom: "1978-03-12",
      extraction: {
        claims: [{ text: early, start: 0, end: early.length }],
        entities: [],
        mentions: [],
      },
    });
    store.ingestDocument({
      investigationId: investigation.id,
      title: "Catalog",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from(late),
      text: late,
      validFrom: "1990-01-01",
      extraction: {
        claims: [{ text: late, start: 0, end: late.length }],
        entities: [],
        mentions: [],
      },
    });

    const during = store.readInvestigation(investigation.id, { validTime: "1980-01-01" });
    expect(during?.artifacts.map((artifact) => artifact.title)).toEqual(["Log"]);
    expect(during?.claims).toHaveLength(1);
    const later = store.readInvestigation(investigation.id, { validTime: "1991-01-01" });
    expect(later?.artifacts).toHaveLength(2);
    expect(store.listEvents().filter((event) => event.type === "artifact.preserved")).toHaveLength(2);
  });

  test("the same sentence in a second artifact becomes independently corroborated", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Corroboration");
    const sentence = "The relay used a 400 MHz link designated NLI-K4.";
    const drop = (title: string, body: string) =>
      store.ingestDocument({
        investigationId: investigation.id,
        title,
        mediaType: "text/plain",
        filename: null,
        bytes: Buffer.from(body),
        text: body,
        validFrom: null,
        extraction: {
          claims: [{ text: sentence, start: body.indexOf(sentence), end: body.indexOf(sentence) + sentence.length }],
          entities: [],
          mentions: [],
        },
      });
    drop("Memo", `Note. ${sentence}`);
    drop("Log", sentence);
    const dossier = store.readInvestigation(investigation.id);
    expect(dossier?.claims.every((claim) => claim.epistemic.status === "independently_corroborated")).toBe(true);
  });

  test("a newer snapshot, a citing artifact, or a second copy from the same URL does not corroborate its source", () => {
    const sentence = "Northline Instruments withdrew the Kite-4 relay from sale in 1981.";
    const statuses = (link: "supersedes" | "cites" | "sourceUrl" | "none") => {
      const store = tempStore();
      const investigation = store.openInvestigation(`Lineage ${link}`);
      const file = (title: string, note: string) => {
        const body = `${sentence} ${note}`;
        return store.ingestDocument({
          investigationId: investigation.id,
          title,
          mediaType: "text/plain",
          filename: null,
          bytes: Buffer.from(body),
          text: body,
          validFrom: null,
          extraction: { claims: [{ text: sentence, start: 0, end: sentence.length }], entities: [], mentions: [] },
          sourceUrl: link === "sourceUrl" ? "https://Example.org/notice/" : null,
        });
      };
      const first = file("Notice", "Generated at 10:00.");
      const second = file("Notice again", "Generated at 11:00.");
      if (link === "supersedes") store.recordSupersession(investigation.id, second.artifactId, first.artifactId, "frontier");
      if (link === "cites") store.recordCitation(investigation.id, second.artifactId, first.artifactId);
      return store.readInvestigation(investigation.id)!.claims.map((claim) => claim.epistemic.status);
    };
    expect(statuses("none")).toEqual(["independently_corroborated", "independently_corroborated"]);
    expect(statuses("supersedes")).toEqual(["source_documented", "source_documented"]);
    expect(statuses("cites")).toEqual(["source_documented", "source_documented"]);
    expect(statuses("sourceUrl")).toEqual(["source_documented", "source_documented"]);
  });

  test("recording a contradiction marks both claims contested and does not duplicate", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Dispute");
    const left = "Northline Instruments lists Kite-4 as withdrawn in 1981.";
    const right = "Northline Instruments lists Kite-4 as withdrawn in 1979.";
    const a = store.ingestDocument({
      investigationId: investigation.id,
      title: "A",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from(left),
      text: left,
      validFrom: null,
      extraction: { claims: [{ text: left, start: 0, end: left.length }], entities: [], mentions: [] },
    });
    const b = store.ingestDocument({
      investigationId: investigation.id,
      title: "B",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from(right),
      text: right,
      validFrom: null,
      extraction: { claims: [{ text: right, start: 0, end: right.length }], entities: [], mentions: [] },
    });
    const claimA = a.claimIds[0]!;
    const claimB = b.claimIds[0]!;
    const first = store.recordContradiction(investigation.id, claimA, claimB);
    const second = store.recordContradiction(investigation.id, claimB, claimA);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    const dossier = store.readInvestigation(investigation.id);
    expect(dossier?.claims.map((claim) => claim.epistemic.status)).toEqual(["contested", "contested"]);
  });

  test("the same name in two artifacts stays unmerged and is listed as a candidate", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Aliases");
    const drop = (title: string) => {
      const text = `${title} mentions Harbor Station in the log.`;
      store.ingestDocument({
        investigationId: investigation.id,
        title,
        mediaType: "text/plain",
        filename: null,
        bytes: Buffer.from(text),
        text,
        validFrom: null,
        extraction: {
          claims: [{ text, start: 0, end: text.length }],
          entities: [{ text: "Harbor Station", start: text.indexOf("Harbor Station"), end: text.indexOf("Harbor Station") + 14, kind: "name" }],
          mentions: [{ claimIndex: 0, entityIndex: 0 }],
        },
      });
    };
    drop("One");
    drop("Two");
    const dossier = store.readInvestigation(investigation.id);
    expect(dossier?.entities).toHaveLength(2);
    expect(dossier?.identityCandidates).toEqual([
      {
        label: "Harbor Station",
        entityIds: dossier!.entities.map((entity) => entity.id),
        artifactIds: dossier!.entities.map((entity) => entity.artifactId),
      },
    ]);
  });
});
