import { extractText, type Extraction } from "./extract.js";

export type TabularResult = {
  /** One line per row: `Row N · Header: value; Header: value.` Claims anchor to these lines. */
  text: string;
  extraction: Extraction;
  delimiter: string;
  headers: string[];
  rowCount: number;
};

const MAX_ROWS = 5_000;

export function detectDelimiter(sample: string): string {
  const firstLine = sample.split(/\r?\n/, 1)[0] ?? "";
  const candidates: [string, number][] = [",", "\t", ";", "|"].map((delimiter) => [delimiter, firstLine.split(delimiter).length - 1]);
  candidates.sort((a, b) => b[1] - a[1]);
  return candidates[0]?.[1] ? candidates[0][0] : ",";
}

export function parseDelimited(input: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index] ?? "";
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      row.push(cell);
      cell = "";
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
    } else {
      cell += char;
    }
  }
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

/**
 * Turns a delimited dataset into row-anchored claims. Each data row becomes one
 * sentence on its own line, so a claim's start/end offsets point at exactly one row
 * and the line number in the rendered text is the row's locator.
 */
export function extractTabular(input: string, options?: { delimiter?: string }): TabularResult {
  const delimiter = options?.delimiter ?? detectDelimiter(input);
  const rows = parseDelimited(input, delimiter);
  const headers = (rows[0] ?? []).map((header, index) => header.trim() || `column ${index + 1}`);
  const body = rows.slice(1, 1 + MAX_ROWS);
  const lines = body.map((cells, index) => {
    const pairs = headers
      .map((header, column) => {
        const value = (cells[column] ?? "").trim();
        return value ? `${header}: ${value}` : null;
      })
      .filter((pair): pair is string => pair !== null);
    return `Row ${index + 1} · ${pairs.join("; ")}.`;
  });
  const text = lines.join("\n");
  const extraction = extractText(text);
  // Rows are the unit of assertion: one claim per line, not one per sentence fragment.
  const claims = lines.map((line, index) => {
    const start = lines.slice(0, index).reduce((sum, item) => sum + item.length + 1, 0);
    return { text: line, start, end: start + line.length };
  });
  const mentions: Extraction["mentions"] = [];
  claims.forEach((claim, claimIndex) => {
    extraction.entities.forEach((entity, entityIndex) => {
      if (entity.start >= claim.start && entity.end <= claim.end) mentions.push({ claimIndex, entityIndex });
    });
  });
  return { text, extraction: { claims, entities: extraction.entities, mentions }, delimiter, headers, rowCount: body.length };
}
