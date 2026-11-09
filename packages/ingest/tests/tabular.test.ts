import { describe, expect, test } from "vitest";
import { detectDelimiter, extractTabular, parseDelimited } from "../src/tabular.js";

describe("tabular ingest", () => {
  test("detects delimiter and parses quoted cells", () => {
    expect(detectDelimiter("a\tb\tc\n1\t2\t3")).toBe("\t");
    expect(detectDelimiter("a;b;c")).toBe(";");
    expect(parseDelimited('name,note\n"Northline, Inc.","said ""hi"""\n', ",")).toEqual([
      ["name", "note"],
      ["Northline, Inc.", 'said "hi"'],
    ]);
  });

  test("each row becomes one claim anchored to its own line, with entities mentioned", () => {
    const csv = "Vendor,Unit,Withdrawn\nNorthline Instruments,Kite-4,1981\nHarbor Station,NLI-K4,1979\n";
    const result = extractTabular(csv);
    expect(result.headers).toEqual(["Vendor", "Unit", "Withdrawn"]);
    expect(result.rowCount).toBe(2);
    expect(result.extraction.claims).toHaveLength(2);
    const [first, second] = result.extraction.claims;
    expect(first?.text).toBe("Row 1 · Vendor: Northline Instruments; Unit: Kite-4; Withdrawn: 1981.");
    expect(result.text.slice(first!.start, first!.end)).toBe(first!.text);
    expect(result.text.slice(second!.start, second!.end)).toBe(second!.text);
    expect(result.text.slice(0, second!.start).split("\n").length).toBe(2);
    const names = result.extraction.entities.map((entity) => entity.text);
    expect(names).toEqual(expect.arrayContaining(["Northline Instruments", "Kite-4", "Harbor Station", "NLI-K4"]));
    const firstMentions = result.extraction.mentions.filter((mention) => mention.claimIndex === 0).map((mention) => names[mention.entityIndex]);
    expect(firstMentions).toEqual(expect.arrayContaining(["Northline Instruments", "Kite-4"]));
    expect(firstMentions).not.toContain("Harbor Station");
  });

  test("blank cells are left out of the row sentence", () => {
    const result = extractTabular("a,b\n1,\n");
    expect(result.extraction.claims[0]?.text).toBe("Row 1 · a: 1.");
  });
});
