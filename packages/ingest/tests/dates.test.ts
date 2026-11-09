import { describe, expect, test } from "vitest";
import { extractDateMentions } from "../src/dates.js";

describe("extractDateMentions", () => {
  test("reads ISO and prose dates", () => {
    const mentions = extractDateMentions("Shipped on 12 March 1978. Withdrawn in 1981.");
    expect(mentions.some((item) => item.raw.includes("March 1978"))).toBe(true);
    expect(mentions.some((item) => item.raw === "1981" && item.precision === "year")).toBe(true);
  });

  test("a year inside a full date is one mention, not two", () => {
    const mentions = extractDateMentions("Field survey, 14 March 1978. Logged at 51.5074, -0.1278.");
    expect(mentions).toHaveLength(1);
    expect(mentions[0]).toMatchObject({ sortKey: "1978-03-14", precision: "day" });
  });
});
