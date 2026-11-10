import { deflateRawSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { isBinary, isZipFile, normalizeArchivePath, planRepository, readZip, repositoryManifest } from "../src/index.js";

/** Builds a real ZIP (central directory + local headers) so the reader is tested against the format, not a mock. */
export function buildZip(files: { path: string; data: Buffer | string; store?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const data = typeof file.data === "string" ? Buffer.from(file.data, "utf8") : file.data;
    const compressed = file.store ? data : deflateRawSync(data);
    const method = file.store ? 0 : 8;
    const name = Buffer.from(file.path, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, compressed);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

const repo = [
  { path: "kite-main/package.json", data: JSON.stringify({ name: "kite-relay", version: "4.0.1", description: "Relay firmware tooling", dependencies: { hono: "^4", zod: "^3" }, license: "MIT" }) },
  { path: "kite-main/README.md", data: "# Kite-4 relay tools\n\nNorthline Instruments internal tooling." },
  { path: "kite-main/src/relay.ts", data: "// Relay driver for the Kite-4 unit\nexport function openRelay(port: number) {\n  return port;\n}\n" },
  { path: "kite-main/src/stations.csv", data: "station,code\nHarbor Station,HS-1\n" },
  { path: "kite-main/node_modules/hono/index.js", data: "module.exports = {}" },
  { path: "kite-main/pnpm-lock.yaml", data: "lockfileVersion: 9" },
  { path: "kite-main/assets/logo.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1, 2, 3]), store: true },
  { path: "kite-main/dist/bundle.min.js", data: "!function(){}();" },
  { path: "kite-main/src/", data: "" },
];

describe("readZip", () => {
  test("reads stored and deflated entries from the central directory and drops directory entries", async () => {
    const zip = buildZip(repo);
    expect(isZipFile("x.bin", "", zip)).toBe(true);
    expect(isZipFile("repo.zip", "")).toBe(true);
    const result = await readZip(zip);
    expect(result.entries.map((entry) => entry.path)).toEqual(repo.filter((f) => !f.path.endsWith("/")).map((f) => f.path));
    expect(result.entries.find((entry) => entry.path.endsWith("relay.ts"))?.bytes.toString()).toContain("openRelay");
    expect(result.entries.find((entry) => entry.path.endsWith("logo.png"))?.bytes[0]).toBe(0x89);
    expect(result.skipped).toEqual([]);
  });

  test("refuses oversize entries and non-ZIP bytes honestly", async () => {
    const zip = buildZip([{ path: "big.txt", data: "x".repeat(5000) }, { path: "small.txt", data: "ok" }]);
    const result = await readZip(zip, { maxEntryBytes: 1000 });
    expect(result.entries.map((entry) => entry.path)).toEqual(["small.txt"]);
    expect(result.skipped[0]).toMatchObject({ path: "big.txt" });
    expect(result.skipped[0]!.reason).toContain("per-file limit");
    await expect(readZip(Buffer.from("not a zip at all, just text"))).rejects.toThrow(/Not a ZIP/);
  });

  test("limits are enforced on what an entry unpacks to, not on the size the archive declares", async () => {
    const zip = buildZip([{ path: "bomb.txt", data: "a".repeat(4 * 1024 * 1024) }, { path: "small.txt", data: "ok" }]);
    // Rewrite the first central-directory record so the archive claims the entry is 100 bytes.
    zip.writeUInt32LE(100, zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
    const result = await readZip(zip);
    expect(result.entries.map((entry) => entry.path)).toEqual(["small.txt"]);
    expect(result.skipped).toEqual([{ path: "bomb.txt", reason: "unpacks to more than the 2048 KB per-file limit (the archive declared 100 bytes)" }]);
  });

  test("an archive stops unpacking at its total limit and names the files it left", async () => {
    const zip = buildZip(["a", "b", "c"].map((name) => ({ path: `${name}.txt`, data: name.repeat(1000) })));
    const result = await readZip(zip, { maxTotalBytes: 2500 });
    expect(result.entries.map((entry) => entry.path)).toEqual(["a.txt", "b.txt"]);
    expect(result.skipped.map((item) => item.path)).toEqual(["c.txt"]);
    expect(result.skipped[0]!.reason).toMatch(/archive limit of \d+ MB of unpacked data reached/);
  });

  test("archive paths cannot escape their root", () => {
    expect(normalizeArchivePath("../../etc/passwd")).toBe("etc/passwd");
    expect(normalizeArchivePath(".\\src\\..\\a.ts")).toBe("src/a.ts");
  });
});

describe("planRepository", () => {
  test("strips the common root, skips vendored/lock/binary/minified files with reasons, classifies the rest, and reads manifest facts", async () => {
    const { entries } = await readZip(buildZip(repo));
    const plan = planRepository(entries);
    expect(plan.root).toBe("kite-main/");
    expect(plan.included.map((file) => [file.path, file.kind])).toEqual([
      ["package.json", "manifest"],
      ["README.md", "document"],
      ["src/relay.ts", "code"],
      ["src/stations.csv", "data"],
    ]);
    expect(plan.skipped.map((item) => [item.path, item.reason])).toEqual([
      ["assets/logo.png", "binary"],
      ["dist/bundle.min.js", "inside dist/ (vendored or generated)"],
      ["node_modules/hono/index.js", "inside node_modules/ (vendored or generated)"],
      ["pnpm-lock.yaml", "lockfile"],
    ]);
    expect(plan.languages).toEqual([{ language: "typescript", files: 1, lines: 5 }]);
    expect(plan.directories).toEqual(["assets", "dist", "node_modules", "src"]);
    expect(plan.facts.map((fact) => fact.text)).toEqual([
      "package.json names the package kite-relay version 4.0.1.",
      "package.json describes it as: Relay firmware tooling",
      "package.json declares 2 runtime dependencies: hono, zod.",
      "package.json states the license MIT.",
      "README.md is headed: Kite-4 relay tools",
    ]);
    expect(isBinary(Buffer.from("plain text\nwith lines"))).toBe(false);
  });

  test("the manifest text is one anchored claim per line, so the compound drop itself is citable", async () => {
    const { entries } = await readZip(buildZip(repo));
    const plan = planRepository(entries);
    const manifest = repositoryManifest("Kite tooling", plan, { kind: "archive", name: "kite.zip", totalEntries: entries.length });
    const lines = manifest.text.split("\n");
    expect(manifest.extraction.claims).toHaveLength(lines.length);
    for (const claim of manifest.extraction.claims) {
      expect(manifest.text.slice(claim.start, claim.end)).toBe(claim.text);
    }
    expect(lines[0]).toBe("Kite tooling was dropped as an archive (kite.zip) holding 8 files.");
    expect(lines).toContain("All paths sit under the root directory kite-main.");
    expect(lines).toContain("Filed src/relay.ts as code (typescript), 5 lines.");
    expect(lines).toContain("Skipped 1 file: inside node_modules/ (vendored or generated).");
  });
});
