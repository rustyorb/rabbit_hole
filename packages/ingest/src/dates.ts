export type DateMention = {
  raw: string;
  sortKey: string;
  precision: "day" | "month" | "year";
  start: number;
};

const months: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

export function extractDateMentions(text: string): DateMention[] {
  const found: DateMention[] = [];
  for (const match of text.matchAll(/\b(19|20)\d{2}-\d{2}-\d{2}\b/g)) {
    const raw = match[0];
    found.push({ raw, sortKey: raw, precision: "day", start: match.index ?? 0 });
  }
  for (const match of text.matchAll(
    /\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(19|20)\d{2}\b/gi,
  )) {
    const day = Number(match[1]);
    const monthToken = match[2];
    if (!monthToken) continue;
    const month = months[monthToken.toLowerCase()] ?? 1;
    const y = Number(match[0].slice(-4));
    const sortKey = `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    found.push({ raw: match[0], sortKey, precision: "day", start: match.index ?? 0 });
  }
  for (const match of text.matchAll(
    /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(19|20)\d{2}\b/gi,
  )) {
    const monthToken = match[1];
    if (!monthToken) continue;
    const month = months[monthToken.toLowerCase()] ?? 1;
    const day = Number(match[2]);
    const year = Number(match[0].slice(-4));
    const sortKey = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    found.push({ raw: match[0], sortKey, precision: "day", start: match.index ?? 0 });
  }
  for (const match of text.matchAll(/\b(19|20)\d{2}\b/g)) {
    const year = match[0];
    const at = match.index ?? 0;
    // A year inside an already-captured full date is the same mention, not a second one.
    if (found.some((item) => at >= item.start && at < item.start + item.raw.length)) continue;
    found.push({ raw: year, sortKey: `${year}-01-01`, precision: "year", start: at });
  }
  found.sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.start - b.start);
  return dedupeMentions(found);
}

function dedupeMentions(items: DateMention[]): DateMention[] {
  const seen = new Set<string>();
  const out: DateMention[] = [];
  for (const item of items) {
    const key = `${item.sortKey}:${item.start}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
