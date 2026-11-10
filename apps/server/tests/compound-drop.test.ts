import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type Dossier, type EvidenceStore } from "@rabbit-hole/evidence";
import { createApp, type CompoundDropResult, type LooseDropResult } from "../src/app.js";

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

  test("a compound drop that would overrun the ledger budget is refused up front with the numbers, and files nothing", async () => {
    const { app, store } = setup();
    const investigationId = store.openInvestigation("Tight", 6).id;
    const drop = () => {
      const form = new FormData();
      for (const file of tree.slice(0, 3)) {
        form.append("files", new File([file.data], file.path.split("/").pop()!, { type: "text/plain" }));
        form.append("paths", file.path);
      }
      return app.request(`/api/investigations/${investigationId}/drop`, { method: "POST", body: form });
    };
    const response = await drop();
    expect(response.status).toBe(400);
    expect(((await response.json()) as { message: string }).message).toBe(
      "This drop needs 7 ledger operations (1 for the manifest and 2 for each of its 3 files), but 6 of 6 are left. Raise the budget to at least 7 or drop fewer files. Nothing was filed.",
    );
    const dossier = store.readInvestigation(investigationId)!;
    expect(dossier.artifacts).toHaveLength(0);
    expect(dossier.operations).toHaveLength(0);

    // With the cap raised to what the message asked for, the same drop goes through whole.
    store.raiseBudget(investigationId, 7);
    const retry = await drop();
    expect(retry.status).toBe(201);
    const result = (await retry.json()) as CompoundDropResult;
    expect(result.filed).toHaveLength(3);
    expect(store.readInvestigation(investigationId)!.operations).toHaveLength(7);
  });

  test("the manifest states what was actually filed: a file the ledger refused is listed as skipped, not as filed", async () => {
    const { app, investigationId } = setup();
    // A small CSV whose row sentences repeat ten long headers per row: over the ledger's text limit once shaped.
    const headers = Array.from({ length: 10 }, (_, column) => `column_${column}_${"x".repeat(120)}`);
    const wide = [headers.join(","), ...Array.from({ length: 1000 }, () => headers.map(() => "1").join(","))].join("\n");
    const form = new FormData();
    form.append("files", new File(["# Kite-4 relay tools\n\nNorthline Instruments shipped the Kite-4 relay to Harbor Station."], "README.md", { type: "text/plain" }));
    form.append("paths", "relay/README.md");
    form.append("files", new File([wide], "wide.csv", { type: "text/csv" }));
    form.append("paths", "relay/wide.csv");
    const response = await app.request(`/api/investigations/${investigationId}/drop`, { method: "POST", body: form });
    expect(response.status).toBe(201);
    const result = (await response.json()) as CompoundDropResult;
    expect(result.filed.map((item) => item.path)).toEqual(["README.md"]);
    expect(result.skipped).toEqual([{ path: "wide.csv", reason: "not filed: Text longer than 1,000,000 characters." }]);
    const dossier = result.dossier as Dossier;
    expect(dossier.artifacts.map((artifact) => artifact.title).sort()).toEqual(["README.md", "relay"]);
    const manifestClaims = dossier.claims.filter((claim) => claim.artifactId === result.manifest.artifactId).map((claim) => claim.text);
    expect(manifestClaims).toContain("1 file was filed as artifacts; 1 was skipped.");
    expect(manifestClaims).toContain("Filed README.md as document, 3 lines.");
    expect(manifestClaims.some((text) => text.startsWith("Filed wide.csv"))).toBe(false);
    expect(manifestClaims).toContain("Skipped 1 file: not filed: Text longer than 1,000,000 characters..");
  });

  test("loose files dropped together are each preserved through the single-file extractor, whatever their kind", async () => {
    const { app, store, investigationId } = setup();
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(64, 0), Buffer.from("not a readable stream")]);
    const png = new Uint8Array(32);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    png.set([0, 0, 0x04, 0x00], 16);
    png.set([0, 0, 0x03, 0x00], 20);
    const docx = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(40, 0)]);
    const form = new FormData();
    const add = (file: File) => {
      form.append("files", file);
      form.append("paths", file.name);
    };
    add(new File([new Uint8Array(pdf)], "report-a.pdf", { type: "application/pdf" }));
    add(new File([png], "scan.png", { type: "image/png" }));
    add(new File([new Uint8Array(docx)], "minutes.doc", { type: "application/msword" }));
    add(new File(["Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978."], "memo.txt", { type: "text/plain" }));
    const response = await app.request(`/api/investigations/${investigationId}/drop`, { method: "POST", body: form });
    expect(response.status).toBe(201);
    const result = (await response.json()) as LooseDropResult;
    expect(result.files.map((item) => [item.name, item.duplicate])).toEqual([["report-a.pdf", false], ["scan.png", false], ["minutes.doc", false], ["memo.txt", false]]);
    expect(result.skipped).toEqual([]);
    const dossier = store.readInvestigation(investigationId)!;
    // One artifact per file, no manifest, and every original byte is on the ledger.
    expect(dossier.artifacts.map((artifact) => [artifact.title, artifact.mediaType, artifact.byteLength])).toEqual([
      ["report-a.pdf", "application/pdf", pdf.length],
      ["scan.png", "image/png", 32],
      ["minutes.doc", "application/msword", docx.length],
      ["memo.txt", "text/plain", 82],
    ]);
    expect(store.readBlob(dossier.artifacts[0]!.sha256)?.equals(pdf)).toBe(true);
    expect(dossier.artifacts[1]!.text).toContain("png 1024×768");
    expect(dossier.claims.filter((claim) => claim.artifactId === result.files[3]!.artifactId)).toHaveLength(1);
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
