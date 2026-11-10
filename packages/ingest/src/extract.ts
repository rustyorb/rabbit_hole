export type EntityKind = "name" | "acronym" | "code";

export type Span = {
  text: string;
  start: number;
  end: number;
};

export type Extraction = {
  claims: Span[];
  entities: Array<Span & { kind: EntityKind }>;
  mentions: { claimIndex: number; entityIndex: number }[];
};

const namePattern = /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+\b/g;
const codePattern = /\b[A-Z][a-z]+-\d+\b/g;
const acronymPattern = /\b[A-Z]{2,}(?:-[A-Z0-9]+)?\b/g;

export function extractText(input: string): Extraction {
  const claims = findClaims(input).filter((claim) => claim.text.length >= 20);
  const entities = findEntities(input);
  const mentions: Extraction["mentions"] = [];
  claims.forEach((claim, claimIndex) => {
    entities.forEach((entity, entityIndex) => {
      if (appearsIn(claim.text, entity.text)) mentions.push({ claimIndex, entityIndex });
    });
  });
  return { claims, entities, mentions };
}

/**
 * Sentences end at `.`, `!`, `?`, or a line break. A period between two digits (34.0522,
 * version 2.1, 3.5 km) is part of a number, not a boundary, and a period followed directly by
 * a letter (`v1.beta`, `example.com`) is not one either.
 */
function findClaims(input: string): Span[] {
  const spans: Span[] = [];
  let start = 0;
  const flush = (end: number) => {
    const raw = input.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    if (trimmed) spans.push({ text: trimmed, start: start + lead, end: start + lead + trimmed.length });
    start = end;
  };
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]!;
    if (char === "\n") {
      flush(index);
      start = index + 1;
      continue;
    }
    if (char !== "." && char !== "!" && char !== "?") continue;
    let end = index;
    while (end + 1 < input.length && (input[end + 1] === "." || input[end + 1] === "!" || input[end + 1] === "?")) end += 1;
    const previous = input[index - 1] ?? "";
    const next = input[end + 1] ?? "";
    if (char === "." && /\d/.test(previous) && /\d/.test(next)) continue;
    if (char === "." && /[A-Za-z0-9]/.test(next)) continue;
    flush(end + 1);
    index = end;
  }
  flush(input.length);
  return spans;
}

function findEntities(input: string): Array<Span & { kind: EntityKind }> {
  const found: Array<Span & { kind: EntityKind }> = [];
  collect(input, namePattern, "name", found);
  collect(input, codePattern, "code", found);
  collect(input, acronymPattern, "acronym", found);
  found.sort((a, b) => a.start - b.start);
  const seen = new Set<string>();
  const unique: Array<Span & { kind: EntityKind }> = [];
  for (const entity of found) {
    const key = entity.text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entity);
  }
  return unique;
}

/** Sentence-leading words that capitalise without naming anything: "The Kite", "See Harbor". */
const LEAD_WORDS = new Set(["The", "A", "An", "In", "On", "At", "By", "For", "From", "See", "This", "That", "These", "Those", "It", "If", "As", "To", "Of", "And", "But", "Or", "When", "Then", "There", "Here"]);

function collect(input: string, pattern: RegExp, kind: EntityKind, found: Array<Span & { kind: EntityKind }>): void {
  for (const match of input.matchAll(pattern)) {
    let text = match[0];
    let start = match.index ?? 0;
    if (kind === "name") {
      const words = text.split(/\s+/);
      while (words.length > 0 && LEAD_WORDS.has(words[0]!)) {
        start += words[0]!.length + 1;
        words.shift();
      }
      if (words.length < 2) continue;
      text = words.join(" ");
    }
    const end = start + text.length;
    if (found.some((item) => start < item.end && end > item.start)) continue;
    found.push({ text, start, end, kind });
  }
}

function appearsIn(claim: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\b)${escaped}(?:\\b|$)`).test(claim);
}
