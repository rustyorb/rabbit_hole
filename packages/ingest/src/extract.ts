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

function findClaims(input: string): Span[] {
  const spans: Span[] = [];
  const pattern = /[^.!?\n]+(?:[.!?]+|(?=\n|$))/g;
  for (const match of input.matchAll(pattern)) {
    const raw = match[0];
    const lead = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const start = (match.index ?? 0) + lead;
    spans.push({ text: trimmed, start, end: start + trimmed.length });
  }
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

function collect(input: string, pattern: RegExp, kind: EntityKind, found: Array<Span & { kind: EntityKind }>): void {
  for (const match of input.matchAll(pattern)) {
    const text = match[0];
    const start = match.index ?? 0;
    const end = start + text.length;
    if (found.some((item) => start < item.end && end > item.start)) continue;
    found.push({ text, start, end, kind });
  }
}

function appearsIn(claim: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\b)${escaped}(?:\\b|$)`).test(claim);
}
