import { describe, expect, test } from "vitest";
import { codeLanguage, extractCode, isCodeFilename } from "../src/code.js";

describe("code ingest", () => {
  test("recognises languages by extension", () => {
    expect(codeLanguage("relay.ts")).toBe("typescript");
    expect(codeLanguage("relay.py")).toBe("python");
    expect(isCodeFilename("notes.md")).toBe(false);
  });

  test("definitions and comments become line-anchored claims; symbols become code entities", () => {
    const source = [
      "// Kite-4 relay firmware, withdrawn after the 1981 audit.",
      "import { x } from './x';",
      "",
      "export function tuneRelay(frequency: number) {",
      "  return frequency * 2;",
      "}",
      "",
      "/* The NLI-K4 link runs at 400 MHz. */",
      "export class RelayLink {",
      "  // short",
      "}",
      "const parse = (input: string) => input.trim();",
    ].join("\n");
    const result = extractCode(source, "relay.ts");
    expect(result.language).toBe("typescript");
    expect(result.symbols).toEqual(["tuneRelay", "RelayLink", "parse"]);
    const lines = result.extraction.claims.map((claim) => source.slice(0, claim.start).split("\n").length);
    expect(lines).toEqual([1, 4, 8, 9, 12]);
    for (const claim of result.extraction.claims) expect(source.slice(claim.start, claim.end)).toBe(claim.text);
    for (const entity of result.extraction.entities) expect(source.slice(entity.start, entity.end)).toBe(entity.text);
    const relayClaim = result.extraction.claims.findIndex((claim) => claim.text.startsWith("export class RelayLink"));
    const relayEntity = result.extraction.entities.findIndex((entity) => entity.text === "RelayLink");
    expect(result.extraction.mentions).toContainEqual({ claimIndex: relayClaim, entityIndex: relayEntity });
  });

  test("python docstrings, defs, and hash comments", () => {
    const source = ['"""Relay tooling for the Harbor Station archive."""', "def withdraw(unit):", "    # withdrawn in 1979 per the log", "    return unit", "class Relay:", "    pass"].join("\n");
    const result = extractCode(source, "relay.py");
    expect(result.symbols).toEqual(["withdraw", "Relay"]);
    expect(result.extraction.claims.map((claim) => claim.text)).toEqual([
      '"""Relay tooling for the Harbor Station archive."""',
      "def withdraw(unit):",
      "# withdrawn in 1979 per the log",
      "class Relay:",
    ]);
  });
});
