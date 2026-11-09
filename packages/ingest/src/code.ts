import type { Extraction, Span } from "./extract.js";

export type CodeResult = {
  text: string;
  extraction: Extraction;
  language: string;
  symbols: string[];
};

const EXTENSIONS: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  swift: "swift",
  sh: "shell",
  ps1: "powershell",
  sql: "sql",
};

export function codeLanguage(filename: string): string | null {
  const extension = filename.toLowerCase().split(".").pop() ?? "";
  return EXTENSIONS[extension] ?? null;
}

export function isCodeFilename(filename: string): boolean {
  return codeLanguage(filename) !== null;
}

const definitionPatterns: RegExp[] = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:abstract\s+)?(?:class|interface|enum|type)\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
  /^\s*class\s+([A-Za-z_]\w*)\s*[(:]/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|impl)\s+([A-Za-z_]\w*)/,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/,
  /^\s*(?:public|private|protected|internal|static|final|abstract|\s)*\s*(?:class|interface|enum|record)\s+([A-Za-z_]\w*)/,
];

/**
 * Source files are read line by line. Each definition line and each comment line
 * becomes a claim anchored to that line, so the ledger can cite `file:line`.
 * Identifiers introduced by definitions are noted as code entities.
 */
export function extractCode(source: string, filename: string): CodeResult {
  const language = codeLanguage(filename) ?? "text";
  const text = source;
  const claims: Span[] = [];
  const entities: Extraction["entities"] = [];
  const mentions: Extraction["mentions"] = [];
  const seen = new Set<string>();
  const symbols: string[] = [];
  let offset = 0;
  let inBlockComment = false;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    const lead = line.length - line.trimStart().length;
    const start = offset + lead;
    const end = start + trimmed.length;
    offset += rawLine.length + 1;
    if (!trimmed) continue;

    const commentText = commentBody(trimmed, inBlockComment);
    if (trimmed.startsWith("/*") || trimmed.startsWith('"""') || trimmed.startsWith("'''")) inBlockComment = !trimmed.slice(2).includes(trimmed.startsWith("/*") ? "*/" : trimmed.slice(0, 3));
    else if (inBlockComment && (trimmed.includes("*/") || trimmed.includes('"""') || trimmed.includes("'''"))) inBlockComment = false;
    if (commentText !== null) {
      if (commentText.length >= 12) claims.push({ text: trimmed, start, end });
      continue;
    }

    for (const pattern of definitionPatterns) {
      const match = pattern.exec(line);
      const symbol = match?.[1];
      if (!symbol) continue;
      const claimIndex = claims.push({ text: trimmed, start, end }) - 1;
      const column = line.indexOf(symbol, match.index);
      const symbolStart = offset - rawLine.length - 1 + column;
      if (!seen.has(symbol)) {
        seen.add(symbol);
        symbols.push(symbol);
        entities.push({ text: symbol, start: symbolStart, end: symbolStart + symbol.length, kind: "code" });
      }
      const entityIndex = entities.findIndex((entity) => entity.text === symbol);
      if (entityIndex >= 0) mentions.push({ claimIndex, entityIndex });
      break;
    }
  }
  return { text, extraction: { claims, entities, mentions }, language, symbols };
}

function commentBody(trimmed: string, inBlockComment: boolean): string | null {
  if (inBlockComment) return trimmed.replace(/^\*+\s?/, "").replace(/\*\/\s*$/, "").trim();
  if (trimmed.startsWith("//")) return trimmed.replace(/^\/\/+\s?/, "").trim();
  if (trimmed.startsWith("#") && !trimmed.startsWith("#!")) return trimmed.replace(/^#+\s?/, "").trim();
  if (trimmed.startsWith("/*")) return trimmed.replace(/^\/\*+\s?/, "").replace(/\*\/\s*$/, "").trim();
  if (trimmed.startsWith("--")) return trimmed.replace(/^--+\s?/, "").trim();
  if (trimmed.startsWith('"""') || trimmed.startsWith("'''")) return trimmed.slice(3).replace(/("""|''')\s*$/, "").trim();
  return null;
}
