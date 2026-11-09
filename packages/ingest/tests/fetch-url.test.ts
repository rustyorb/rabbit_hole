import { describe, expect, test } from "vitest";
import { assertFetchableUrl, htmlToText } from "../src/fetch-url.js";

describe("fetch-url", () => {
  test("strips HTML to readable text", () => {
    const text = htmlToText("<html><body><h1>Northline</h1><p>Memo body.</p></body></html>");
    expect(text).toContain("Northline");
    expect(text).toContain("Memo body.");
  });

  test("blocks private hosts by default", () => {
    expect(() => assertFetchableUrl("http://127.0.0.1/test")).toThrow(/blocked/);
    expect(assertFetchableUrl("http://127.0.0.1/test", true).hostname).toBe("127.0.0.1");
  });
});
