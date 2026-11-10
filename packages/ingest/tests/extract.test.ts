import { describe, expect, test } from "vitest";
import { extractText } from "../src/index.js";

const memo = [
  "MEMORANDUM",
  "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978. The relay used a 400 MHz link designated NLI-K4.",
].join("\n");

describe("extractText", () => {
  test("splits sentences, keeps offsets, and ignores the short heading", () => {
    const extraction = extractText(memo);
    expect(extraction.claims.map((claim) => claim.text)).toEqual([
      "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.",
      "The relay used a 400 MHz link designated NLI-K4.",
    ]);
    for (const claim of extraction.claims) {
      expect(memo.slice(claim.start, claim.end)).toBe(claim.text);
    }
  });

  test("a period inside a number or a name does not end a claim", () => {
    const text = "Acme Holdings reported revenue of $4.2 million for 2021. The mast stands at 34.0522, -118.2437 near example.org. Version v1.beta shipped late!";
    expect(extractText(text).claims.map((claim) => claim.text)).toEqual([
      "Acme Holdings reported revenue of $4.2 million for 2021.",
      "The mast stands at 34.0522, -118.2437 near example.org.",
      "Version v1.beta shipped late!",
    ]);
    for (const claim of extractText(text).claims) expect(text.slice(claim.start, claim.end)).toBe(claim.text);
  });

  test("names, codes, and acronyms are linked to the claims that contain them", () => {
    const extraction = extractText(memo);
    const names = extraction.entities.map((entity) => `${entity.kind}:${entity.text}`);
    expect(names).toContain("name:Northline Instruments");
    expect(names).toContain("name:Harbor Station");
    expect(names).toContain("code:Kite-4");
    expect(names).toContain("acronym:NLI-K4");
    const byClaim = extraction.claims.map((_, index) =>
      extraction.mentions.filter((mention) => mention.claimIndex === index).map((mention) => extraction.entities[mention.entityIndex]?.text),
    );
    expect(byClaim[0]).toEqual(expect.arrayContaining(["Northline Instruments", "Harbor Station", "Kite-4"]));
    expect(byClaim[1]).toContain("NLI-K4");
    expect(byClaim[1]).not.toContain("Harbor Station");
  });

  test("sentence-leading words are not part of a name", () => {
    const extraction = extractText("The Paris office denied it. See Harbor Station for details. The Kite relay failed. In Northline Instruments we trust.");
    const names = extraction.entities.filter((entity) => entity.kind === "name").map((entity) => entity.text);
    expect(names).toEqual(["Harbor Station", "Northline Instruments"]);
    for (const entity of extraction.entities) {
      expect("The Paris office denied it. See Harbor Station for details. The Kite relay failed. In Northline Instruments we trust.".slice(entity.start, entity.end)).toBe(entity.text);
    }
  });

  test("a long line without a period still becomes a claim", () => {
    const line = "Harbor Station recorded the relay arrival without closing punctuation here";
    const extraction = extractText(line);
    expect(extraction.claims).toHaveLength(1);
    expect(extraction.claims[0]?.text).toBe(line);
  });
});
