import { Hono } from "hono";
import { cors } from "hono/cors";
import { StoreError, type AsOf, type EvidenceStore } from "@rabbit-hole/evidence";
import { extractText } from "@rabbit-hole/ingest";

export function createApp(store: EvidenceStore): Hono {
  const app = new Hono();
  app.use("/api/*", cors());

  app.onError((error, c) => {
    if (error instanceof StoreError) {
      const status = error.code === "not_found" ? 404 : error.code === "too_large" ? 413 : 400;
      return c.json({ error: error.code, message: error.message }, status);
    }
    console.error(error);
    return c.json({ error: "internal", message: "Ledger request failed." }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/investigations", (c) => c.json(store.listInvestigations(asOfFrom(c.req.query()))));

  app.post("/api/investigations", async (c) => {
    const body = await readJson(c.req.raw);
    const title = typeof body["title"] === "string" ? body["title"] : "";
    return c.json(store.openInvestigation(title), 201);
  });

  app.post("/api/investigations/:id/title", async (c) => {
    const body = await readJson(c.req.raw);
    const title = typeof body["title"] === "string" ? body["title"] : "";
    return c.json(store.retitle(c.req.param("id"), title));
  });

  app.get("/api/investigations/:id", (c) => {
    const dossier = store.readInvestigation(c.req.param("id"), asOfFrom(c.req.query()));
    if (!dossier) return c.json({ error: "not_found", message: "Investigation not found." }, 404);
    return c.json(dossier);
  });

  app.get("/api/investigations/:id/search", (c) => {
    return c.json(store.search(c.req.param("id"), c.req.query("q") ?? "", asOfFrom(c.req.query())));
  });

  app.post("/api/investigations/:id/contradictions", async (c) => {
    const body = await readJson(c.req.raw);
    const claimId = typeof body["claimId"] === "string" ? body["claimId"] : "";
    const otherClaimId = typeof body["otherClaimId"] === "string" ? body["otherClaimId"] : "";
    store.recordContradiction(c.req.param("id"), claimId, otherClaimId);
    const dossier = store.readInvestigation(c.req.param("id"));
    return c.json(dossier);
  });

  app.post("/api/investigations/:id/drop", async (c) => {
    const investigationId = c.req.param("id");
    const contentType = c.req.header("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = await readJson(c.req.raw);
      const text = typeof body["text"] === "string" ? body["text"] : "";
      if (!text.trim()) return c.json({ error: "bad_request", message: "Text is empty." }, 400);
      const title = typeof body["title"] === "string" && body["title"].trim() ? body["title"] : "Text fragment";
      const filename = typeof body["filename"] === "string" ? body["filename"] : null;
      const validFrom = typeof body["validFrom"] === "string" && body["validFrom"] ? body["validFrom"] : null;
      const result = store.ingestDocument({
        investigationId,
        title,
        mediaType: "text/plain",
        filename,
        bytes: Buffer.from(text, "utf8"),
        text,
        validFrom,
        extraction: extractText(text),
      });
      return c.json({ result, dossier: store.readInvestigation(investigationId) }, 201);
    }

    const form = await c.req.parseBody();
    const file = form["file"];
    if (!(file instanceof File)) return c.json({ error: "bad_request", message: "File is missing." }, 400);
    const bytes = Buffer.from(await file.arrayBuffer());
    const text = looksTextual(file) ? bytes.toString("utf8") : null;
    const validFrom = typeof form["validFrom"] === "string" && form["validFrom"] ? form["validFrom"] : null;
    const titleField = typeof form["title"] === "string" ? form["title"].trim() : "";
    const result = store.ingestDocument({
      investigationId,
      title: titleField || file.name || "Uploaded fragment",
      mediaType: file.type || (text ? "text/plain" : "application/octet-stream"),
      filename: file.name || null,
      bytes,
      text,
      validFrom,
      extraction: text ? extractText(text) : { claims: [], entities: [], mentions: [] },
    });
    return c.json({ result, dossier: store.readInvestigation(investigationId) }, 201);
  });

  app.get("/api/artifacts/:id/content", (c) => {
    const artifact = store.getArtifact(c.req.param("id"));
    if (!artifact) return c.json({ error: "not_found", message: "Artifact not found." }, 404);
    const blob = store.readBlob(artifact.sha256);
    if (!blob) return c.json({ error: "not_found", message: "Blob is missing." }, 404);
    return c.body(new Uint8Array(blob), 200, {
      "content-type": artifact.mediaType || "application/octet-stream",
    });
  });

  return app;
}

function asOfFrom(query: Record<string, string | undefined>): AsOf | undefined {
  const asOf: AsOf = {};
  if (query["recordedAt"]) asOf.recordedAt = query["recordedAt"];
  if (query["validTime"]) asOf.validTime = query["validTime"];
  return query["recordedAt"] || query["validTime"] ? asOf : undefined;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => ({}));
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  return body as Record<string, unknown>;
}

function looksTextual(file: File): boolean {
  const type = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  if (type.startsWith("text/")) return true;
  if (type === "application/json" || type === "application/xml") return true;
  return [".txt", ".md", ".csv", ".json", ".xml", ".html"].some((extension) => name.endsWith(extension));
}
