import type { ArchiveEntry } from "./archive.js";
import { codeLanguage } from "./code.js";
import type { Extraction } from "./extract.js";
import { looksStructured } from "./structured.js";

export type RepositoryFileKind = "code" | "document" | "data" | "structured" | "manifest";

export type RepositoryFile = { path: string; bytes: Buffer; kind: RepositoryFileKind; lines: number; language: string | null };

export type RepositoryPlan = {
  /** Common leading directory of every entry, stripped from paths ("my-repo-main/"). */
  root: string;
  included: RepositoryFile[];
  skipped: { path: string; reason: string }[];
  /** Files per language, descending. */
  languages: { language: string; files: number; lines: number }[];
  /** Facts read from manifests, each tied to the file it came from. */
  facts: { path: string; text: string }[];
  directories: string[];
};

const VENDORED = new Set(["node_modules", ".git", ".hg", ".svn", "dist", "build", "out", "target", "vendor", "__pycache__", ".venv", "venv", "coverage", ".next", ".turbo", ".cache", "bin", "obj"]);
const DOCUMENT_EXTENSIONS = [".md", ".markdown", ".txt", ".rst", ".adoc", ".html", ".htm"];
const DATA_EXTENSIONS = [".csv", ".tsv"];
const MANIFESTS = new Set(["package.json", "cargo.toml", "pyproject.toml", "go.mod", "pom.xml", "build.gradle", "gemfile", "composer.json", "requirements.txt", "setup.py", "dockerfile", "makefile", "license", "license.md", "license.txt"]);
const LOCKFILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "cargo.lock", "poetry.lock", "go.sum", "composer.lock", "gemfile.lock"]);

/**
 * Decides what a repository or directory drop will file. Vendored trees, lockfiles, binaries, and
 * minified bundles are skipped with the reason recorded; everything else is classified so the
 * server can pick the extractor. Nothing is summarized by a model: the plan is a deterministic
 * reading of paths and bytes.
 */
export function planRepository(entries: ArchiveEntry[], options?: { maxFiles?: number; maxFileBytes?: number }): RepositoryPlan {
  const maxFiles = options?.maxFiles ?? 250;
  const maxFileBytes = options?.maxFileBytes ?? 512 * 1024;
  const root = commonRoot(entries.map((entry) => entry.path));
  const included: RepositoryFile[] = [];
  const skipped: { path: string; reason: string }[] = [];
  const directories = new Set<string>();

  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  for (const entry of sorted) {
    const path = root ? entry.path.slice(root.length) : entry.path;
    if (!path) continue;
    const segments = path.split("/");
    if (segments.length > 1) directories.add(segments[0]!);
    const name = segments[segments.length - 1]!.toLowerCase();
    const vendored = segments.slice(0, -1).find((segment) => VENDORED.has(segment.toLowerCase()));
    if (vendored) {
      skipped.push({ path, reason: `inside ${vendored}/ (vendored or generated)` });
      continue;
    }
    if (LOCKFILES.has(name)) {
      skipped.push({ path, reason: "lockfile" });
      continue;
    }
    if (/\.min\.(js|css)$/.test(name) || /\.map$/.test(name)) {
      skipped.push({ path, reason: "minified or source map" });
      continue;
    }
    if (entry.bytes.length > maxFileBytes) {
      skipped.push({ path, reason: `${Math.round(entry.bytes.length / 1024)} KB exceeds the ${Math.round(maxFileBytes / 1024)} KB per-file limit` });
      continue;
    }
    if (entry.bytes.length === 0) {
      skipped.push({ path, reason: "empty" });
      continue;
    }
    if (isBinary(entry.bytes)) {
      skipped.push({ path, reason: "binary" });
      continue;
    }
    const kind = classify(name);
    if (!kind) {
      skipped.push({ path, reason: "no extractor for this file type" });
      continue;
    }
    if (included.length >= maxFiles) {
      skipped.push({ path, reason: `drop limit of ${maxFiles} files reached` });
      continue;
    }
    included.push({ path, bytes: entry.bytes, kind, lines: countLines(entry.bytes), language: codeLanguage(name) });
  }

  return { root, included, skipped, languages: languagesOf(included), facts: manifestFacts(included), directories: [...directories].sort() };
}

function languagesOf(included: RepositoryFile[]): RepositoryPlan["languages"] {
  const byLanguage = new Map<string, { files: number; lines: number }>();
  for (const file of included) {
    if (!file.language) continue;
    const current = byLanguage.get(file.language) ?? { files: 0, lines: 0 };
    current.files += 1;
    current.lines += file.lines;
    byLanguage.set(file.language, current);
  }
  return [...byLanguage.entries()].map(([language, counts]) => ({ language, ...counts })).sort((a, b) => b.files - a.files || a.language.localeCompare(b.language));
}

/**
 * The plan as it turned out: files the ledger refused move from included to skipped with the
 * reason, and the language counts and manifest facts are recomputed, so a manifest built from the
 * result states only what was actually filed.
 */
export function planAsFiled(plan: RepositoryPlan, refused: { path: string; reason: string }[]): RepositoryPlan {
  if (refused.length === 0) return plan;
  const gone = new Set(refused.map((item) => item.path));
  const included = plan.included.filter((file) => !gone.has(file.path));
  return { ...plan, included, skipped: [...plan.skipped, ...refused], languages: languagesOf(included), facts: manifestFacts(included) };
}

function classify(name: string): RepositoryFileKind | null {
  if (MANIFESTS.has(name)) return "manifest";
  if (codeLanguage(name)) return "code";
  if (DATA_EXTENSIONS.some((extension) => name.endsWith(extension))) return "data";
  if (looksStructured(name, "")) return "structured";
  if (DOCUMENT_EXTENSIONS.some((extension) => name.endsWith(extension))) return "document";
  if (!name.includes(".")) return "document";
  return null;
}

export function isBinary(bytes: Buffer): boolean {
  const sample = bytes.subarray(0, Math.min(bytes.length, 2048));
  let suspicious = 0;
  for (const byte of sample) {
    if (byte === 0) return true;
    if (byte < 7 || (byte > 14 && byte < 32)) suspicious += 1;
  }
  return sample.length > 0 && suspicious / sample.length > 0.1;
}

function countLines(bytes: Buffer): number {
  let lines = 1;
  for (const byte of bytes) if (byte === 10) lines += 1;
  return lines;
}

function commonRoot(paths: string[]): string {
  if (paths.length < 2) return "";
  const firstSegments = paths.map((path) => path.split("/")[0]!);
  const candidate = firstSegments[0]!;
  if (firstSegments.every((segment) => segment === candidate) && paths.every((path) => path.includes("/"))) return `${candidate}/`;
  return "";
}

/** Reads the few manifest fields that identify a codebase; each fact names the file it came from. */
export function manifestFacts(files: RepositoryFile[]): { path: string; text: string }[] {
  const facts: { path: string; text: string }[] = [];
  for (const file of files) {
    const name = file.path.split("/").pop()!.toLowerCase();
    const text = file.bytes.toString("utf8");
    if (name === "package.json") {
      try {
        const json = JSON.parse(text) as Record<string, unknown>;
        if (typeof json["name"] === "string") facts.push({ path: file.path, text: `package.json names the package ${json["name"]}${typeof json["version"] === "string" ? ` version ${json["version"]}` : ""}.` });
        if (typeof json["description"] === "string" && json["description"].trim()) facts.push({ path: file.path, text: `package.json describes it as: ${json["description"].trim()}` });
        const deps = json["dependencies"];
        if (deps && typeof deps === "object") {
          const names = Object.keys(deps as Record<string, unknown>);
          if (names.length > 0) facts.push({ path: file.path, text: `package.json declares ${names.length} runtime dependenc${names.length === 1 ? "y" : "ies"}: ${names.slice(0, 12).join(", ")}${names.length > 12 ? ", …" : ""}.` });
        }
        if (typeof json["license"] === "string") facts.push({ path: file.path, text: `package.json states the license ${json["license"]}.` });
      } catch {
        facts.push({ path: file.path, text: "package.json could not be parsed as JSON." });
      }
    } else if (name === "cargo.toml" || name === "pyproject.toml") {
      const match = text.match(/^\s*name\s*=\s*"([^"]+)"/m);
      const version = text.match(/^\s*version\s*=\s*"([^"]+)"/m);
      if (match) facts.push({ path: file.path, text: `${name} names the package ${match[1]}${version ? ` version ${version[1]}` : ""}.` });
    } else if (name === "go.mod") {
      const match = text.match(/^module\s+(\S+)/m);
      if (match) facts.push({ path: file.path, text: `go.mod names the module ${match[1]}.` });
    } else if (name.startsWith("license")) {
      const first = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0);
      if (first) facts.push({ path: file.path, text: `${file.path} begins: ${first.slice(0, 120)}` });
    } else if (name === "readme.md" || name === "readme" || name === "readme.txt") {
      const heading = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line.startsWith("#") || line.length > 0);
      if (heading) facts.push({ path: file.path, text: `${file.path} is headed: ${heading.replace(/^#+\s*/, "").slice(0, 120)}` });
    }
  }
  return facts;
}

/**
 * The text of the compound artifact: one line per fact and per filed path, so every line is a
 * claim anchored in the manifest. Child artifacts are cited from this one; the manifest is the
 * place to start reading a dropped codebase.
 */
export function repositoryManifest(title: string, plan: RepositoryPlan, source: { kind: "archive" | "directory"; name: string; totalEntries: number }): { text: string; extraction: Extraction } {
  const lines: string[] = [];
  lines.push(`${title} was dropped as ${source.kind === "archive" ? "an archive" : "a directory"} (${source.name}) holding ${source.totalEntries} file${source.totalEntries === 1 ? "" : "s"}.`);
  if (plan.root) lines.push(`All paths sit under the root directory ${plan.root.replace(/\/$/, "")}.`);
  if (plan.directories.length > 0) lines.push(`Top-level directories: ${plan.directories.join(", ")}.`);
  for (const entry of plan.languages) lines.push(`${entry.files} ${entry.language} file${entry.files === 1 ? "" : "s"} totalling ${entry.lines} lines.`);
  for (const fact of plan.facts) lines.push(fact.text);
  lines.push(`${plan.included.length} file${plan.included.length === 1 ? " was" : "s were"} filed as artifacts; ${plan.skipped.length} ${plan.skipped.length === 1 ? "was" : "were"} skipped.`);
  for (const file of plan.included) lines.push(`Filed ${file.path} as ${file.kind}${file.language ? ` (${file.language})` : ""}, ${file.lines} line${file.lines === 1 ? "" : "s"}.`);
  const reasons = new Map<string, number>();
  for (const item of plan.skipped) reasons.set(item.reason, (reasons.get(item.reason) ?? 0) + 1);
  for (const [reason, count] of [...reasons.entries()].sort((a, b) => b[1] - a[1])) lines.push(`Skipped ${count} file${count === 1 ? "" : "s"}: ${reason}.`);

  const text = lines.join("\n");
  const claims: Extraction["claims"] = [];
  let offset = 0;
  for (const line of lines) {
    claims.push({ text: line, start: offset, end: offset + line.length });
    offset += line.length + 1;
  }
  return { text, extraction: { claims, entities: [], mentions: [] } };
}
