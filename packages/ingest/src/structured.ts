import type { Extraction } from "./extract.js";
import { extractText } from "./extract.js";

export type StructuredResult = {
  /** One line per leaf: `path = value`. Claims' offsets point into this text. */
  text: string;
  extraction: Extraction;
  leaves: number;
};

/**
 * Structured records (JSON) become path-anchored assertions: every leaf value is
 * a line `$.a.b[2] = value`, so a claim can say exactly which field it came from.
 */
export function extractStructured(raw: string): StructuredResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const fallback = extractText(raw);
    return { text: raw, extraction: fallback, leaves: 0 };
  }
  const lines: { path: string; value: string }[] = [];
  walk(parsed, "$", lines, 0);
  const text = lines.map((line) => `${line.path} = ${line.value}`).join("\n");
  const claims: Extraction["claims"] = [];
  let offset = 0;
  for (const line of lines) {
    const full = `${line.path} = ${line.value}`;
    if (line.value.length >= 3 && !/^(true|false|null)$/.test(line.value)) claims.push({ text: full, start: offset, end: offset + full.length });
    offset += full.length + 1;
  }
  const entities: Extraction["entities"] = [];
  const seen = new Set<string>();
  for (const entity of extractText(text).entities) {
    const key = entity.text.toLowerCase();
    if (seen.has(key) || /^\$/.test(entity.text)) continue;
    seen.add(key);
    entities.push(entity);
  }
  const mentions: Extraction["mentions"] = [];
  claims.forEach((claim, claimIndex) => {
    entities.forEach((entity, entityIndex) => {
      if (claim.text.toLowerCase().includes(entity.text.toLowerCase())) mentions.push({ claimIndex, entityIndex });
    });
  });
  return { text, extraction: { claims, entities, mentions }, leaves: lines.length };
}

function walk(value: unknown, path: string, out: { path: string; value: string }[], depth: number): void {
  if (depth > 24 || out.length > 5000) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, `${path}[${index}]`, out, depth + 1));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const segment = /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `.${key}` : `["${key.replace(/"/g, '\\"')}"]`;
      walk(item, `${path}${segment}`, out, depth + 1);
    }
    return;
  }
  out.push({ path, value: value === null ? "null" : String(value).replace(/\s+/g, " ").trim() });
}

export function looksStructured(filename: string, mediaType: string): boolean {
  return filename.toLowerCase().endsWith(".json") || mediaType.toLowerCase() === "application/json";
}
