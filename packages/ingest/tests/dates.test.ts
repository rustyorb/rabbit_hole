import { describe, expect, test } from "vitest";
import { extractDateMentions } from "../src/dates.js";

describe("extractDateMentions", () => {
  test("reads ISO and prose dates", () => {
    const mentions = extractDateMentions("Shipped on 12 March 1978. Withdrawn in 1981.");
    expect(mentions.some((item) => item.raw.includes("March 1978"))).toBe(true);
    expect(mentions.some((item) => item.raw === "1981" && item.precision === "year")).toBe(true);
  });
});
