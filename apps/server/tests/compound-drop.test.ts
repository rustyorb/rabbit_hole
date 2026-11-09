import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type Dossier, type EvidenceStore } from "@rabbit-hole/evidence";
import { createApp, type CompoundDropResult } from "../src/app.js";

const open: EvidenceStore[] = [];
afterEach(() => {
  for (const store of open) store.close();
  open.length = 0;
});

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-compound-"));
  const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
  open.push(store);
  const investigation = store.openInvestigation("Compound");
  return { store, app: createApp(store), investigationId: investigation.id };
}

function zip(files: { path: string; data: string }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const data = Buffer.from(file.data, "utf8");
    const compressed = deflateRawSync(data);
    const name = Buffer.from(file.path, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, compressed);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centrals.reduce((sum, part) => sum + part.length, 0), 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

const tree = [
  { path: "relay-main/package.json", data: JSON.stringify({ name: "kite-relay", version: "4.0.1", license: "MIT" }) },
  { path: "relay-main/README.md", data: "# Kite-4 relay tools\n\nNorthline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978." },
  { path: "relay-main/src/relay.ts", data: "// Relay driver for the Kite-4 unit\nexport function openRelay(port: number) {\n  return port;\n}\n" },
  { path: "relay-main/node_modules/x/index.js", data: "module.exports = 1" },
];

describe("compound drops", () => {
  test("a ZIP archive is filed as a manifest artifact that cites one artifact per included file, with skips explained", async () => {
    const { app, investigationId } = setup();
    const form = new FormData();
    form.set("file", new File([new Uint8Array(zip(tree))], "relay.zip", { type: "application/zip" }));
    const response = await app.request(`/api/investigations/${investigationId}/drop`, { method: "POST", body: form });
    expect(response.status).toBe(201);
    const result = (await response.json()) as CompoundDropResult;
    expect(result.filed.map((item) => [item.path, item.kind])).toEqual([
      ["package.json", "manifest"],
      ["README.md", "document"],
      ["src/relay.ts", "code"],
    ]);
    expect(result.skipped).toEqual([{ path: "node_modules/x/index.js", reason: "inside node_modules/ (vendored or generated)" }]);
    expect(result.manifest.claims).toBeGreaterThan(5);

    const dossier = result.dossier as Dossier;
    const manifest = dossier.artifacts.find((artifact) => artifact.id === result.manifest.artifactId)!;
    expect(manifest.title).toBe("relay");
    expect(manifest.mediaType).toBe("application/zip");
    // The manifest cites every child; the child keeps its own anchors (a README sentence, a code definition line).
    const cited = dossier.relationships.filter((rel) => rel.kind === "cites" && rel.fromId === manifest.id).map((rel) => rel.toId);
    expect(new Set(cited)).toEqual(new Set(result.filed.map((item) => item.artifactId)));
    const readmeClaims = dossier.claims.filter((claim) => claim.artifactId === result.filed[1]!.artifactId);
    expect(readmeClaims.some((claim) => claim.text.includes("Harbor Station"))).toBe(true);
    const codeClaims = dossier.claims.filter((claim) => claim.artifactId === result.filed[2]!.artifactId);
    expect(codeClaims.some((claim) => claim.text.includes("openRelay"))).toBe(true);
    const manifestClaims = dossier.claims.filter((claim) => claim.artifactId === manifest.id).map((claim) => claim.text);
    expect(manifestClaims).toContain("package.json names the package kite-relay version 4.0.1.");
    expect(manifestClaims).toContain("Skipped 1 file: inside node_modules/ (vendored or generated).");
    // The intake report treats the manifest as the dropped artifact.
    expect(result.intake?.artifactId).toBe(manifest.id);
    expect(result.intake?.known.cites.map((item) => item.artifactId).sort()).toEqual(result.filed.map((item) => item.artifactId).sort());
  });

  test("a directory upload (files + relative paths) is the same compound drop without an archive", async () => {
    const { app, investigationId } = setup();
    const form = new FormData();
    for (const file of tree.slice(0, 3)) {
      form.append("files", new File([file.data], file.path.split("/").pop()!, { type: "text/plain" }));
      form.append("paths", file.path);
    }
    form.set("title", "Relay checkout");
    const response = await app.request(`/api/investigations/${investigationId}/drop`, { method: "POST", body: form });
    expect(response.status).toBe(201);
    const result = (await response.json()) as CompoundDropResult;
    expect(result.filed.map((item) => item.path)).toEqual(["package.json", "README.md", "src/relay.ts"]);
    const dossier = result.dossier as Dossier;
    const manifest = dossier.artifacts.find((artifact) => artifact.id === result.manifest.artifactId)!;
    expect(manifest.title).toBe("Relay checkout");
    expect(manifest.mediaType).toBe("text/x-rabbit-manifest");
    expect(dossier.claims.filter((claim) => claim.artifactId === manifest.id).map((claim) => claim.text)).toContain("Relay checkout was dropped as a directory (relay-main) holding 3 files.");
  });

  test("bytes that claim to be a ZIP but are not are refused with the reason", async () => {
    const { app, investigationId } = setup();
    const form = new FormData();
    form.set("file", new File(["definitely not an archive"], "broken.zip", { type: "application/zip" }));
    const response = await app.request(`/api/investigations/${investigationId}/drop`, { method: "POST", body: form });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { message: string }).message).toContain("Not a ZIP");
  });
});
