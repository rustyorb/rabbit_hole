import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildRanker, stem, tokenize } from "../src/rank.js";
import { openStore } from "../src/store.js";

describe("hybrid ranking", () => {
  it("stems inflections so query terms meet document terms", () => {
    expect(stem("shipped")).toBe("shipp");
    expect(stem("shipping")).toBe("shipp");
    expect(stem("relays")).toBe("relay");
    expect(stem("stations")).toBe("station");
    expect(stem("companies")).toBe("company");
    expect(tokenize("The relays were shipped to Harbor Station")).toEqual(["relay", "shipp", "harbor", "station"]);
  });

  it("ranks the phrase match first, then full-term matches, then partial matches", () => {
    const docs = [
      { id: "a", text: "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1979." },
      { id: "b", text: "A relay was shipped from the harbor by an unnamed instrument maker." },
      { id: "c", text: "Harbor Station received a shipment of relays." },
      { id: "d", text: "The weather in March was mild." },
    ];
    const ranker = buildRanker(docs, (doc) => doc.text);
    const hits = ranker.query("relay to Harbor Station");
    expect(hits[0]?.item.id).toBe("a");
    expect(hits[0]?.match).toBe("exact");
    const ids = hits.map((hit) => hit.item.id);
    expect(ids).toContain("b");
    expect(ids).toContain("c");
    expect(ids).not.toContain("d");
    expect(hits.find((hit) => hit.item.id === "c")?.match).toBe("lexical");
    for (let i = 1; i < hits.length; i += 1) expect(hits[i - 1]!.score).toBeGreaterThanOrEqual(hits[i]!.score);
  });

  it("only surfaces resemblance-only neighbours in semantic mode and labels them as such", () => {
    const docs = [
      { id: "near", text: "Kite-4 relais versandt" },
      { id: "far", text: "An entirely unrelated sentence about tea." },
    ];
    const ranker = buildRanker(docs, (doc) => doc.text);
    expect(ranker.query("Kite-4 relay").map((hit) => hit.item.id)).toEqual(["near"]);
    expect(ranker.query("relais").map((hit) => hit.item.id)).toEqual(["near"]);
    const strict = ranker.query("fersand");
    expect(strict).toHaveLength(0);
    const loose = ranker.query("fersand", { semantic: true });
    expect(loose.map((hit) => hit.item.id)).toEqual(["near"]);
    expect(loose[0]?.match).toBe("semantic");
  });

  it("search hits carry score, match grade, and matched terms through the store", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rh-rank-"));
    const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
    const investigationId = store.openInvestigation("Rank").id;
    const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station.";
    store.ingestDocument({
      investigationId,
      title: "Memo",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from(text),
      text,
      validFrom: null,
      extraction: {
        claims: [{ text: "Northline Instruments shipped the Kite-4 relay to Harbor Station.", start: 0, end: 65 }],
        entities: [{ text: "Northline Instruments", start: 0, end: 21, kind: "org" }],
        mentions: [{ claimIndex: 0, entityIndex: 0 }],
      },
    });
    const hits = store.search(investigationId, "relays shipped by Northline");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.match).toBe("lexical");
    expect(hits[0]?.matched).toEqual(expect.arrayContaining(["relay", "shipp", "northline"]));
    expect(hits[0]?.score).toBeGreaterThan(0);
    expect(hits.some((hit) => hit.kind === "entity")).toBe(false);
    const loose = store.search(investigationId, "relays shipped by Northline", undefined, { semantic: true });
    const entity = loose.find((hit) => hit.kind === "entity");
    expect(entity?.match).toBe("semantic");
    expect(entity?.matched).toEqual(["northline"]);
    expect(store.search(investigationId, "", undefined, { kind: "claim" })[0]?.score).toBe(0);
  });
});
