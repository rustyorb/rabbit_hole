import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { createApp, type UrlDropResult } from "../src/app.js";

const open: EvidenceStore[] = [];

function app(options?: Parameters<typeof createApp>[1]) {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-server-"));
  const store = openStore({
    dbPath: path.join(dir, "ledger.sqlite"),
    blobDir: path.join(dir, "blobs"),
  });
  open.push(store);
  return createApp(store, options);
}

afterEach(() => {
  for (const store of open) store.close();
  open.length = 0;
});

async function postJson(application: ReturnType<typeof createApp>, url: string, body: unknown) {
  return application.request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("ledger api", () => {
  test("drops text into a dossier and searches a claim", async () => {
    const application = app();
    const created = await postJson(application, "/api/investigations", { title: "Kite-4" });
    expect(created.status).toBe(201);
    const investigation = (await created.json()) as { id: string };
    const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978. The relay used a 400 MHz link designated NLI-K4.";
    const dropped = await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Memo",
      text,
      validFrom: "1978-03-12",
    });
    expect(dropped.status).toBe(201);
    const dossier = await application.request(`/api/investigations/${investigation.id}`);
    const body = (await dossier.json()) as { claims: { text: string; epistemic: { status: string; rule: string } }[]; artifacts: { sha256: string }[] };
    expect(body.claims.length).toBeGreaterThan(0);
    expect(body.claims[0]?.epistemic.rule).toBe("anchor.source_documented");
    const found = await application.request(`/api/investigations/${investigation.id}/search?q=NLI-K4`);
    const hits = (await found.json()) as { kind: string }[];
    expect(hits.some((hit) => hit.kind === "claim" || hit.kind === "entity")).toBe(true);
    const content = await application.request(`/api/artifacts/${(await (await application.request(`/api/investigations/${investigation.id}`)).json() as Promise<{ artifacts: { id: string }[] }>).artifacts[0]!.id}/content`);
    expect(content.status).toBe(200);
    expect(await content.text()).toContain("Northline Instruments");
  });

  test("a second artifact with the same sentence corroborates, and a contradiction overrides it", async () => {
    const application = app();
    const created = await postJson(application, "/api/investigations", { title: "Dispute" });
    const investigation = (await created.json()) as { id: string };
    const shared = "The relay used a 400 MHz link designated NLI-K4.";
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Memo",
      text: `${shared} Northline Instruments lists Kite-4 as withdrawn in 1981.`,
    });
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Log",
      text: `${shared} Northline Instruments lists Kite-4 as withdrawn in 1979.`,
    });
    const before = (await (await application.request(`/api/investigations/${investigation.id}`)).json()) as {
      claims: { id: string; text: string; epistemic: { status: string } }[];
    };
    const sharedClaims = before.claims.filter((claim) => claim.text === shared);
    expect(sharedClaims.every((claim) => claim.epistemic.status === "independently_corroborated")).toBe(true);
    const left = before.claims.find((claim) => claim.text.includes("1981"));
    const right = before.claims.find((claim) => claim.text.includes("1979"));
    expect(left && right).toBeTruthy();
    const contested = await postJson(application, `/api/investigations/${investigation.id}/contradictions`, {
      claimId: left!.id,
      otherClaimId: right!.id,
    });
    expect(contested.status).toBe(200);
    const after = (await contested.json()) as { claims: { id: string; epistemic: { status: string; rule: string } }[] };
    expect(after.claims.find((claim) => claim.id === left!.id)?.epistemic).toMatchObject({
      status: "contested",
      rule: "contradiction.contested",
    });
  });

  test("valid time hides the later fragment", async () => {
    const application = app();
    const created = await postJson(application, "/api/investigations", { title: "Dates" });
    const investigation = (await created.json()) as { id: string };
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Log",
      text: "Harbor Station logged the relay arrival in the March book.",
      validFrom: "1978-03-12",
    });
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Catalog",
      text: "A later catalog repeats the Kite-4 designation for collectors.",
      validFrom: "1990-01-01",
    });
    const during = (await (
      await application.request(`/api/investigations/${investigation.id}?validTime=1980-01-01`)
    ).json()) as { artifacts: { title: string }[] };
    expect(during.artifacts.map((artifact) => artifact.title)).toEqual(["Log"]);
  });

  test("global search spans investigations", async () => {
    const application = app();
    const a = (await (await postJson(application, "/api/investigations", { title: "One" })).json()) as { id: string };
    const b = (await (await postJson(application, "/api/investigations", { title: "Two" })).json()) as { id: string };
    await postJson(application, `/api/investigations/${a.id}/drop`, { title: "A", text: "UniqueAlphaToken in memo." });
    await postJson(application, `/api/investigations/${b.id}/drop`, { title: "B", text: "Other material." });
    const response = await application.request("/api/search?q=UniqueAlphaToken");
    const hits = (await response.json()) as { investigationTitle: string }[];
    expect(hits.some((hit) => hit.investigationTitle === "One")).toBe(true);
  });

  test("graph diff reports what a later drop added and which claims were relabeled", async () => {
    const application = app();
    const created = await postJson(application, "/api/investigations", { title: "Delta" });
    const investigation = (await created.json()) as { id: string };
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Memo",
      text: "Northline Instruments lists Kite-4 as withdrawn in 1981.",
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const from = new Date().toISOString();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await postJson(application, `/api/investigations/${investigation.id}/drop`, {
      title: "Log",
      text: "Northline Instruments lists Kite-4 as withdrawn in 1979.",
    });
    const missing = await application.request(`/api/investigations/${investigation.id}/graph/diff`);
    expect(missing.status).toBe(400);
    const response = await application.request(`/api/investigations/${investigation.id}/graph/diff?from=${encodeURIComponent(from)}`);
    expect(response.status).toBe(200);
    const diff = (await response.json()) as {
      addedNodes: { kind: string; label: string }[];
      removedNodes: unknown[];
      relabeled: { before: string; after: string }[];
    };
    expect(diff.addedNodes.some((node) => node.kind === "artifact" && node.label === "Log")).toBe(true);
    expect(diff.removedNodes).toEqual([]);
    expect(diff.relabeled.some((item) => item.after === "contested")).toBe(true);
  });

  test("csv rows and source lines become anchored claims with locators", async () => {
    const application = app();
    const created = await postJson(application, "/api/investigations", { title: "Formats" });
    const investigation = (await created.json()) as { id: string };
    const csv = new FormData();
    csv.set("file", new File(["Vendor,Unit,Withdrawn\nNorthline Instruments,Kite-4,1981\nHarbor Station,NLI-K4,1979\n"], "units.csv", { type: "text/csv" }));
    const csvDrop = await application.request(`/api/investigations/${investigation.id}/drop`, { method: "POST", body: csv });
    expect(csvDrop.status).toBe(201);
    const code = new FormData();
    code.set("file", new File(["// Kite-4 relay firmware, withdrawn after the 1981 audit.\nexport function tuneRelay(f: number) {\n  return f;\n}\n"], "relay.ts"));
    const codeDrop = await application.request(`/api/investigations/${investigation.id}/drop`, { method: "POST", body: code });
    expect(codeDrop.status).toBe(201);
    const dossier = (await (await application.request(`/api/investigations/${investigation.id}`)).json()) as {
      artifacts: { id: string; title: string; mediaType: string; text: string }[];
      claims: { text: string; artifactId: string; locator: string | null }[];
      entities: { name: string; kind: string }[];
    };
    const table = dossier.artifacts.find((artifact) => artifact.title === "units.csv");
    expect(table?.mediaType).toBe("text/csv");
    const rows = dossier.claims.filter((claim) => claim.artifactId === table?.id);
    expect(rows.map((claim) => claim.locator)).toEqual(["row 1", "row 2"]);
    expect(rows[1]?.text).toBe("Row 2 · Vendor: Harbor Station; Unit: NLI-K4; Withdrawn: 1979.");
    const source = dossier.artifacts.find((artifact) => artifact.title === "relay.ts");
    expect(source?.mediaType).toBe("text/x-typescript");
    const lines = dossier.claims.filter((claim) => claim.artifactId === source?.id);
    expect(lines.map((claim) => claim.locator)).toEqual(["line 1", "line 2"]);
    expect(dossier.entities.some((entity) => entity.name === "tuneRelay" && entity.kind === "code")).toBe(true);
    const content = await application.request(`/api/artifacts/${table!.id}/content`);
    expect(await content.text()).toContain("Vendor,Unit,Withdrawn");
  });

  test("unknown investigation is a 404", async () => {
    const application = app();
    const response = await application.request("/api/investigations/missing");
    expect(response.status).toBe(404);
  });

  test("the ledger answers only to a local Host and to a page of that same host, and grants no CORS", async () => {
    const application = app();
    for (const host of ["localhost", "127.0.0.1:8787", "localhost:5173", "[::1]:8787"]) {
      const local = await application.request(`http://${host}/api/investigations`);
      expect(local.status, host).toBe(200);
      expect(local.headers.get("access-control-allow-origin")).toBeNull();
    }
    // Another site's name pointed at this machine (DNS rebinding), with or without a port.
    for (const host of ["attacker.example:8787", "localhost.attacker.example", "127.0.0.1.attacker.example"]) {
      const rebound = await application.request(`http://${host}/api/investigations`);
      expect(rebound.status, host).toBe(403);
      expect(((await rebound.json()) as { error: string }).error).toBe("forbidden");
    }
    // A page from anywhere else, a sandboxed frame ("null"), and another local port are all other origins.
    for (const origin of ["https://evil.example", "null", "http://localhost:3000"]) {
      const foreign = await application.request("http://localhost:8787/api/investigations", { headers: { origin } });
      expect(foreign.status, origin).toBe(403);
    }
    const preflight = await application.request("/api/investigations", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    // The workbench page through the dev proxy: the browser's Origin and the forwarded Host agree.
    const proxied = await application.request("http://127.0.0.1:5173/api/investigations", {
      method: "POST",
      headers: { origin: "http://127.0.0.1:5173", "content-type": "application/json" },
      body: JSON.stringify({ title: "From the workbench" }),
    });
    expect(proxied.status).toBe(201);
  });

  test("preserved bytes are served so they cannot run as a page: a download for documents, inline only for images", async () => {
    const application = app();
    const investigation = (await (await postJson(application, "/api/investigations", { title: "Blobs" })).json()) as { id: string };
    const upload = async (file: File) => {
      const form = new FormData();
      form.set("file", file);
      const response = await application.request(`/api/investigations/${investigation.id}/drop`, { method: "POST", body: form });
      return ((await response.json()) as { result: { artifactId: string } }).result.artifactId;
    };
    const pageId = await upload(new File(["<html><body><script>fetch('/api/investigations')</script>A fetched page with a script in it.</body></html>"], 'Été "notice".html', { type: "text/html" }));
    const page = await application.request(`/api/artifacts/${pageId}/content`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(page.headers.get("content-security-policy")).toBe("sandbox");
    expect(page.headers.get("content-disposition")).toBe(`attachment; filename="_t_ _notice_.html"; filename*=UTF-8''${encodeURIComponent('Été "notice".html')}`);
    expect(await page.text()).toContain("A fetched page with a script in it.");

    const png = new Uint8Array(32);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    const imageId = await upload(new File([png], "scan.png", { type: "image/png" }));
    const image = await application.request(`/api/artifacts/${imageId}/content`);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("content-disposition")).toBeNull();
    expect(image.headers.get("x-content-type-options")).toBe("nosniff");
    expect(image.headers.get("content-security-policy")).toBe("sandbox");
    expect(new Uint8Array(await image.arrayBuffer())[1]).toBe(0x50);
  });

  test("a request over the body limit is refused with a 413 that states the limit", async () => {
    const application = app({ maxBodyBytes: 2048 });
    const investigation = (await (await postJson(application, "/api/investigations", { title: "Limits" })).json()) as { id: string };
    const sentence = "Northline Instruments shipped the Kite-4 relay to Harbor Station. ";
    const tooLarge = await postJson(application, `/api/investigations/${investigation.id}/drop`, { title: "Big", text: sentence.repeat(60) });
    expect(tooLarge.status).toBe(413);
    expect((await tooLarge.json()) as { error: string; message: string }).toEqual({
      error: "too_large",
      message: "The upload is larger than the 2048 bytes this ledger accepts in one request.",
    });
    const form = new FormData();
    form.set("file", new File([sentence.repeat(60)], "big.txt", { type: "text/plain" }));
    expect((await application.request(`/api/investigations/${investigation.id}/drop`, { method: "POST", body: form })).status).toBe(413);
    const fits = await postJson(application, `/api/investigations/${investigation.id}/drop`, { title: "Small", text: sentence });
    expect(fits.status).toBe(201);
    const dossier = (await (await application.request(`/api/investigations/${investigation.id}`)).json()) as { artifacts: { title: string }[] };
    expect(dossier.artifacts.map((artifact) => artifact.title)).toEqual(["Small"]);
  });
});

describe("url drops", () => {
  let server: Server;
  let base = "";

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/notice") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html><title>Kite-4 notice</title><body><p>Northline Instruments withdrew Kite-4 in 1981.</p></body></html>");
        return;
      }
      if (req.url === "/moved") {
        res.writeHead(302, { location: "/notice" });
        res.end();
        return;
      }
      res.writeHead(500);
      res.end("upstream fell over");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    base = typeof address === "object" && address ? `http://127.0.0.1:${address.port}` : "";
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test("a refused URL is a 400 and a failed fetch is a 502, each with the real reason", async () => {
    const strict = app();
    const strictId = ((await (await postJson(strict, "/api/investigations", { title: "Strict" })).json()) as { id: string }).id;
    const blocked = await postJson(strict, `/api/investigations/${strictId}/drop`, { url: `${base}/notice` });
    expect(blocked.status).toBe(400);
    expect((await blocked.json()) as { error: string; message: string }).toEqual({
      error: "bad_request",
      message: "Private or local URLs are blocked. Set RABBIT_FETCH_ALLOW_PRIVATE=1 to override.",
    });
    const invalid = await postJson(strict, `/api/investigations/${strictId}/drop`, { url: "not a url" });
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { message: string }).message).toBe("URL is not valid.");

    const local = app({ toolOptions: { allowPrivateFetch: true } });
    const localId = ((await (await postJson(local, "/api/investigations", { title: "Local" })).json()) as { id: string }).id;
    const failed = await postJson(local, `/api/investigations/${localId}/drop`, { url: `${base}/broken` });
    expect(failed.status).toBe(502);
    expect((await failed.json()) as { error: string; message: string }).toEqual({ error: "fetch_failed", message: "Fetch failed (500)." });
    // A redirect is followed hop by hop and the artifact records where the page was actually read.
    const moved = await postJson(local, `/api/investigations/${localId}/drop`, { url: `${base}/moved` });
    expect(moved.status).toBe(201);
    const body = (await moved.json()) as { result: { artifactId: string }; dossier: { artifacts: { id: string; sourceUrl: string | null }[] } };
    expect(body.dossier.artifacts.find((artifact) => artifact.id === body.result.artifactId)?.sourceUrl).toBe(`${base}/notice`);
  });

  test("a URL batch keeps what it could preserve and reports every URL", async () => {
    const application = app({ toolOptions: { allowPrivateFetch: true } });
    const id = ((await (await postJson(application, "/api/investigations", { title: "Batch" })).json()) as { id: string }).id;
    const mixed = await postJson(application, `/api/investigations/${id}/drop`, { urls: [`${base}/notice`, "ftp://example.org/file", `${base}/broken`] });
    expect(mixed.status).toBe(201);
    const body = (await mixed.json()) as { results: UrlDropResult[]; dossier: { artifacts: { id: string }[] } };
    expect(body.results.map((item) => [item.url, item.ok, item.ok ? "" : item.error])).toEqual([
      [`${base}/notice`, true, ""],
      ["ftp://example.org/file", false, "bad_request"],
      [`${base}/broken`, false, "fetch_failed"],
    ]);
    expect(body.results[1]).toMatchObject({ message: "Only http and https URLs can be retrieved." });
    expect(body.dossier.artifacts.map((artifact) => artifact.id)).toEqual([body.results[0]!.ok ? body.results[0]!.artifactId : ""]);

    const none = await postJson(application, `/api/investigations/${id}/drop`, { urls: ["ftp://example.org/file", `${base}/broken`] });
    expect(none.status).toBe(502);
    const refusal = (await none.json()) as { error: string; message: string; results: UrlDropResult[] };
    expect(refusal.error).toBe("fetch_failed");
    expect(refusal.message).toBe("None of the 2 URLs could be preserved. Only http and https URLs can be retrieved.");
    expect(refusal.results).toHaveLength(2);

    // Past the batch size nothing is fetched, and the response says so instead of dropping the URL silently.
    const many = await postJson(application, `/api/investigations/${id}/drop`, { urls: Array.from({ length: 13 }, () => `${base}/notice`) });
    const overflow = ((await many.json()) as { results: UrlDropResult[] }).results[12]!;
    expect(overflow).toMatchObject({ ok: false, message: "Not fetched: a batch takes at most 12 URLs." });
  });
});
