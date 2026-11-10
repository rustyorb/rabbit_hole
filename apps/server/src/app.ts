import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  conveneTribunal,
  investigate,
  modelConfigHelp,
  revisitOpenQuestions,
  type FrontierRun,
  type ModelSource,
  isRouter,
  runGoldenSet,
  CONTRACT_VERSION,
  type GoldenReport,
  type ToolOptions,
} from "@rabbit-hole/agents";
import { StoreError, diffDossiers, intakeReport, type AsOf, type Dossier, type EvidenceStore, type IntakeReport } from "@rabbit-hole/evidence";
import { discover, parseDiscovery } from "./discovery.js";
import {
  extractCode,
  extractPdfText,
  extractStructured,
  extractTabular,
  extractText,
  fetchRemotePage,
  imageMetadata,
  imageRecordText,
  isCodeFilename,
  isImageFile,
  isZipFile,
  looksStructured,
  normalizeArchivePath,
  planRepository,
  readZip,
  repositoryManifest,
  type ArchiveEntry,
  type Extraction,
} from "@rabbit-hole/ingest";

type ActiveCampaign = {
  id: string;
  investigationId: string;
  kind: "burrow" | "tribunal" | "frontier" | "evals";
  subjectId: string;
  startedAt: string;
  controller: AbortController;
  /** When set, lanes wait on this promise before their next model call. */
  paused: { promise: Promise<void>; resume: () => void } | null;
  pausedAt: string | null;
};

export function createApp(store: EvidenceStore, options?: { model?: ModelSource | null; openScratchStore?: () => EvidenceStore; toolOptions?: ToolOptions }): Hono {
  const model = options?.model ?? null;
  const toolOptions = options?.toolOptions;
  const app = new Hono();
  app.use("/api/*", cors());

  // In-flight agent campaigns. The ledger holds the durable record; this map only exists so a
  // person can terminate a run that is still spending budget.
  const active = new Map<string, ActiveCampaign>();
  const startCampaign = (investigationId: string, kind: ActiveCampaign["kind"], subjectId: string): ActiveCampaign => {
    const campaign: ActiveCampaign = { id: randomUUID(), investigationId, kind, subjectId, startedAt: new Date().toISOString(), controller: new AbortController(), paused: null, pausedAt: null };
    active.set(campaign.id, campaign);
    return campaign;
  };
  // The gate every lane awaits before a model call. Pausing swaps in an unresolved promise;
  // resuming resolves it. A terminate while paused also releases the gate so the lane can record why it stopped.
  const gateFor = (campaign: ActiveCampaign) => async () => {
    while (campaign.paused && !campaign.controller.signal.aborted) await campaign.paused.promise;
  };
  const pause = (campaign: ActiveCampaign) => {
    if (campaign.paused) return;
    let resume = () => undefined as void;
    const promise = new Promise<void>((resolve) => {
      resume = resolve;
    });
    campaign.paused = { promise, resume };
    campaign.pausedAt = new Date().toISOString();
    try {
      store.recordAgentStep({ investigationId: campaign.investigationId, taskId: campaign.id, role: "planner", kind: "agent.pause", summary: `${campaign.kind} paused by the analyst.`, model: "ledger" });
    } catch {
      // The pause still holds; the ledger simply did not take the note.
    }
  };
  const resume = (campaign: ActiveCampaign) => {
    if (!campaign.paused) return;
    campaign.paused.resume();
    campaign.paused = null;
    campaign.pausedAt = null;
    try {
      store.recordAgentStep({ investigationId: campaign.investigationId, taskId: campaign.id, role: "planner", kind: "agent.resume", summary: `${campaign.kind} resumed by the analyst.`, model: "ledger" });
    } catch {
      // Same as above.
    }
  };
  const describe = (campaign: ActiveCampaign) => {
    const dossier = store.readInvestigation(campaign.investigationId);
    const steps = dossier?.operations.filter((op) => op.kind.startsWith("agent.") && op.recordedAt >= campaign.startedAt).length ?? 0;
    return {
      id: campaign.id,
      investigationId: campaign.investigationId,
      kind: campaign.kind,
      subjectId: campaign.subjectId,
      startedAt: campaign.startedAt,
      steps,
      stopping: campaign.controller.signal.aborted,
      paused: campaign.paused !== null,
      pausedAt: campaign.pausedAt,
    };
  };

  app.post("/api/campaigns/:id/pause", (c) => {
    const campaign = active.get(c.req.param("id"));
    if (!campaign) return c.json({ error: "not_found", message: "No such campaign is running." }, 404);
    pause(campaign);
    return c.json(describe(campaign));
  });

  app.post("/api/campaigns/:id/resume", (c) => {
    const campaign = active.get(c.req.param("id"));
    if (!campaign) return c.json({ error: "not_found", message: "No such campaign is running." }, 404);
    resume(campaign);
    return c.json(describe(campaign));
  });

  app.get("/api/campaigns/active", (c) => {
    const investigationId = c.req.query("investigationId");
    return c.json([...active.values()].filter((item) => !investigationId || item.investigationId === investigationId).map(describe));
  });

  app.post("/api/campaigns/:id/stop", (c) => {
    const campaign = active.get(c.req.param("id"));
    if (!campaign) return c.json({ error: "not_found", message: "No such campaign is running." }, 404);
    campaign.controller.abort("the analyst");
    if (campaign.paused) resume(campaign);
    return c.json(describe(campaign));
  });

  app.onError((error, c) => {
    if (error instanceof StoreError) {
      const status = error.code === "not_found" ? 404 : error.code === "too_large" ? 413 : 400;
      return c.json({ error: error.code, message: error.message }, status);
    }
    console.error(error);
    return c.json({ error: "internal", message: "Ledger request failed." }, 500);
  });

  app.get("/api/health", async (c) => {
    if (!model) return c.json({ ok: true, model: null, reachable: false, detail: "No model configured.", contract: CONTRACT_VERSION, lanes: [], warnings: [] });
    if (isRouter(model)) {
      const lanes = await model.probe();
      const primary = model.pick("investigator");
      const unreachable = lanes.filter((lane) => !lane.reachable);
      const detail =
        unreachable.length === 0
          ? `${lanes.length} lane${lanes.length === 1 ? "" : "s"} reachable.`
          : unreachable.map((lane) => `${lane.tier} ${lane.model}: ${lane.detail}`).join(" ");
      return c.json({ ok: true, model: primary.id, reachable: unreachable.length === 0, detail, contract: CONTRACT_VERSION, lanes, warnings: model.warnings });
    }
    const probe = model.probe ? await model.probe() : { reachable: true, detail: "Configured (not probed)." };
    return c.json({ ok: true, model: model.id, reachable: probe.reachable, detail: probe.detail, contract: CONTRACT_VERSION, lanes: [], warnings: [] });
  });

  // The golden set. Reports are kept in memory per model id so the Agents view can show the last
  // measured result for each lane; the scratch ledgers it runs against are thrown away.
  const goldenReports = new Map<string, GoldenReport>();
  app.get("/api/evals", (c) => c.json([...goldenReports.values()].sort((a, b) => b.ranAt.localeCompare(a.ranAt))));
  app.post("/api/evals", async (c) => {
    if (!model) return c.json({ error: "model_unavailable", message: modelHelp() }, 503);
    if (!options?.openScratchStore) return c.json({ error: "unsupported", message: "This ledger was started without a scratch store for evaluations." }, 501);
    const body = await readJson(c.req.raw);
    const tier = body["tier"] === "deep" ? "deep" : "light";
    const only = Array.isArray(body["only"]) ? body["only"].filter((item): item is string => typeof item === "string") : undefined;
    const target = isRouter(model) ? model.pick(tier === "deep" ? "skeptic" : "investigator") : model;
    const campaign = startCampaign("golden", "evals", target.id);
    try {
      const report = await runGoldenSet({ model: target, openScratchStore: options.openScratchStore, only, signal: campaign.controller.signal });
      goldenReports.set(report.model, report);
      return c.json(report);
    } finally {
      active.delete(campaign.id);
    }
  });

  app.get("/api/search", (c) => {
    const kind = c.req.query("kind");
    const status = c.req.query("status");
    const filter: { kind?: string; status?: string; semantic?: boolean } = {};
    if (kind) filter.kind = kind;
    if (status) filter.status = status;
    if (c.req.query("semantic") === "1" || c.req.query("semantic") === "true") filter.semantic = true;
    return c.json(store.searchAll(c.req.query("q") ?? "", asOfFrom(c.req.query()), filter));
  });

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

  app.post("/api/investigations/:id/budget", async (c) => {
    const body = await readJson(c.req.raw);
    const limit = numberBody(body, "toolCallLimit");
    if (limit === undefined || limit === null) return c.json({ error: "bad_request", message: "toolCallLimit is required." }, 400);
    return c.json(store.raiseBudget(c.req.param("id"), limit));
  });

  app.get("/api/investigations/:id", (c) => {
    const dossier = store.readInvestigation(c.req.param("id"), asOfFrom(c.req.query()));
    if (!dossier) return c.json({ error: "not_found", message: "Investigation not found." }, 404);
    return c.json(dossier);
  });

  app.get("/api/investigations/:id/graph/diff", (c) => {
    const query = c.req.query();
    const from = query["from"];
    const to = query["to"];
    if (!from) return c.json({ error: "bad_request", message: "from (recordedAt ISO timestamp) is required." }, 400);
    const before = store.readInvestigation(c.req.param("id"), { recordedAt: from });
    const after = store.readInvestigation(c.req.param("id"), to ? { recordedAt: to } : undefined);
    if (!after) return c.json({ error: "not_found", message: "Investigation not found." }, 404);
    const empty = { ...after, graph: { nodes: [], edges: [], analytics: after.graph.analytics }, claims: [] };
    return c.json({ from, to: to ?? null, ...diffDossiers(before ?? (empty as typeof after), after) });
  });

  // Structured discovery: a free-form command (`text`) or explicit parameters, constrained by
  // time, place, and the graph. Hits that cannot be judged against a constraint are excluded and counted.
  app.get("/api/investigations/:id/discover", (c) => {
    const investigationId = c.req.param("id");
    const dossier = store.readInvestigation(investigationId, asOfFrom(c.req.query()));
    if (!dossier) return c.json({ error: "not_found", message: "Investigation not found." }, 404);
    const params = c.req.query();
    const query = parseDiscovery(params["text"] ?? params["q"] ?? "");
    if (params["before"]) query.before = params["before"];
    if (params["after"]) query.after = params["after"];
    if (params["status"]) query.status = params["status"];
    if (params["kind"] === "claim" || params["kind"] === "entity" || params["kind"] === "artifact") query.kind = params["kind"];
    if (params["semantic"] === "1" || params["semantic"] === "true") query.semantic = true;
    if (params["secondary"] === "1" || params["secondary"] === "true") query.secondaryOnly = true;
    if (params["entity"]) query.entities = [...(query.entities ?? []), ...params["entity"].split("|").map((item) => item.trim()).filter(Boolean)];
    const lat = Number(params["lat"]);
    const lon = Number(params["lon"]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && params["lat"] && params["lon"]) {
      const km = Number(params["km"]);
      query.near = { lat, lon, km: Number.isFinite(km) && km > 0 ? km : 25 };
    }
    const result = discover(dossier, query, (q, filter) => store.search(investigationId, q, asOfFrom(params), filter));
    return c.json(result);
  });

  app.get("/api/investigations/:id/search", (c) => {
    const kind = c.req.query("kind");
    const status = c.req.query("status");
    const filter: { kind?: string; status?: string; semantic?: boolean } = {};
    if (kind) filter.kind = kind;
    if (status) filter.status = status;
    if (c.req.query("semantic") === "1" || c.req.query("semantic") === "true") filter.semantic = true;
    return c.json(store.search(c.req.param("id"), c.req.query("q") ?? "", asOfFrom(c.req.query()), filter));
  });

  app.post("/api/investigations/:id/hypotheses/:hypothesisId/refine", async (c) => {
    const body = await readJson(c.req.raw);
    const supportClaimIds = Array.isArray(body["supportClaimIds"])
      ? body["supportClaimIds"].filter((item): item is string => typeof item === "string")
      : undefined;
    store.refineHypothesis({
      investigationId: c.req.param("id"),
      hypothesisId: c.req.param("hypothesisId"),
      falsificationCriteria: typeof body["falsificationCriteria"] === "string" ? body["falsificationCriteria"] : undefined,
      supportClaimIds,
    });
    return c.json(store.readInvestigation(c.req.param("id")));
  });

  app.post("/api/investigations/:id/watches", async (c) => {
    const body = await readJson(c.req.raw);
    const subjectId = typeof body["subjectId"] === "string" ? body["subjectId"] : "";
    const label = typeof body["label"] === "string" ? body["label"] : undefined;
    const result = store.addWatch({ investigationId: c.req.param("id"), subjectId, label });
    return c.json({ watchId: result.watchId, dossier: store.readInvestigation(c.req.param("id")) });
  });

  app.get("/api/investigations/:id/export", (c) => c.json(store.exportInvestigation(c.req.param("id"))));

  app.post("/api/investigations/:id/citations", async (c) => {
    const body = await readJson(c.req.raw);
    const fromArtifactId = typeof body["fromArtifactId"] === "string" ? body["fromArtifactId"] : "";
    const toArtifactId = typeof body["toArtifactId"] === "string" ? body["toArtifactId"] : "";
    store.recordCitation(c.req.param("id"), fromArtifactId, toArtifactId);
    return c.json(store.readInvestigation(c.req.param("id")));
  });

  app.post("/api/investigations/:id/tombstones", async (c) => {
    const body = await readJson(c.req.raw);
    const targetId = typeof body["targetId"] === "string" ? body["targetId"] : "";
    const targetKind = body["targetKind"];
    if (targetKind !== "artifact" && targetKind !== "claim" && targetKind !== "entity") {
      return c.json({ error: "bad_request", message: "targetKind must be artifact, claim, or entity." }, 400);
    }
    store.tombstone(c.req.param("id"), targetId, targetKind);
    return c.json(store.readInvestigation(c.req.param("id")));
  });

  app.post("/api/investigations/:id/restores", async (c) => {
    const body = await readJson(c.req.raw);
    const targetId = typeof body["targetId"] === "string" ? body["targetId"] : "";
    store.restore(c.req.param("id"), targetId);
    return c.json(store.readInvestigation(c.req.param("id")));
  });

  app.post("/api/investigations/:id/identities", async (c) => {
    const body = await readJson(c.req.raw);
    const label = typeof body["label"] === "string" ? body["label"] : "";
    const entityIds = Array.isArray(body["entityIds"])
      ? body["entityIds"].filter((item): item is string => typeof item === "string")
      : [];
    store.mergeEntities(c.req.param("id"), entityIds, label);
    return c.json(store.readInvestigation(c.req.param("id")));
  });

  app.post("/api/investigations/:id/identities/:mergeId/split", (c) => {
    store.splitIdentity(c.req.param("id"), c.req.param("mergeId"));
    return c.json(store.readInvestigation(c.req.param("id")));
  });

  app.post("/api/investigations/:id/burrow", async (c) => {
    if (!model) return c.json({ error: "model_unavailable", message: modelHelp() }, 503);
    const body = await readJson(c.req.raw);
    const subjectId = typeof body["subjectId"] === "string" ? body["subjectId"] : "";
    // A fork or resume: the same subject, but a branch's follow-up as the objective.
    const objective = typeof body["objective"] === "string" && body["objective"].trim() ? body["objective"].trim() : null;
    const campaign = startCampaign(c.req.param("id"), "burrow", subjectId);
    try {
      const result = await investigate({
        store,
        model,
        investigationId: c.req.param("id"),
        subjectId,
        objective: objective ?? undefined,
        depth: numberBody(body, "depth") ?? 2,
        maxTurns: numberBody(body, "maxTurns") ?? 10,
        maxToolCalls: numberBody(body, "maxToolCalls") ?? 8,
        toolOptions,
        signal: campaign.controller.signal,
        gate: gateFor(campaign),
      });
      store.recordAgentCampaign({
        investigationId: c.req.param("id"),
        kind: "burrow",
        subjectId,
        objective,
        traces: result.traces as unknown as Record<string, unknown>[],
        branches: result.branches as unknown as Record<string, unknown>[],
        outcome: result.outcome,
      });
      return c.json({
        campaignId: campaign.id,
        terminated: campaign.controller.signal.aborted,
        traces: result.traces,
        convergences: result.convergences,
        branches: result.branches,
        outcome: result.outcome,
        triggered: result.triggered,
        dossier: store.readInvestigation(c.req.param("id")),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Investigation failed.";
      return c.json({ error: "bad_request", message }, 400);
    } finally {
      active.delete(campaign.id);
    }
  });

  app.post("/api/investigations/:id/tribunal", async (c) => {
    if (!model) return c.json({ error: "model_unavailable", message: modelHelp() }, 503);
    const body = await readJson(c.req.raw);
    const claimId = typeof body["claimId"] === "string" ? body["claimId"] : "";
    const campaign = startCampaign(c.req.param("id"), "tribunal", claimId);
    try {
      const result = await conveneTribunal({
        store,
        model,
        investigationId: c.req.param("id"),
        claimId,
        maxTurns: numberBody(body, "maxTurns") ?? 12,
        maxToolCalls: numberBody(body, "maxToolCalls") ?? 9,
        toolOptions,
        signal: campaign.controller.signal,
        gate: gateFor(campaign),
      });
      store.recordAgentCampaign({
        investigationId: c.req.param("id"),
        kind: "tribunal",
        subjectId: claimId,
        traces: result.traces as unknown as Record<string, unknown>[],
      });
      return c.json({
        campaignId: campaign.id,
        terminated: campaign.controller.signal.aborted,
        traces: result.traces,
        recordedContradictions: result.recordedContradictions,
        dossier: store.readInvestigation(c.req.param("id")),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Tribunal failed.";
      return c.json({ error: "bad_request", message }, 400);
    } finally {
      active.delete(campaign.id);
    }
  });

  app.post("/api/investigations/:id/frontier/schedule", async (c) => {
    const body = await readJson(c.req.raw);
    const intervalHours = numberBody(body, "intervalHours") ?? 24;
    const result = store.scheduleFrontier({ investigationId: c.req.param("id"), intervalHours });
    return c.json({ ...result, dossier: store.readInvestigation(c.req.param("id")) });
  });

  app.post("/api/investigations/:id/frontier/policy", async (c) => {
    const body = await readJson(c.req.raw);
    const hosts = Array.isArray(body["allowedHosts"])
      ? body["allowedHosts"].filter((item): item is string => typeof item === "string")
      : typeof body["allowedHosts"] === "string"
        ? body["allowedHosts"].split(/[,\s]+/).filter(Boolean)
        : undefined;
    const maxTurns = numberBody(body, "maxTurnsPerPass");
    const result = store.setFrontierPolicy({
      investigationId: c.req.param("id"),
      autoFetch: typeof body["autoFetch"] === "boolean" ? body["autoFetch"] : undefined,
      autoBurrow: typeof body["autoBurrow"] === "boolean" ? body["autoBurrow"] : undefined,
      allowedHosts: hosts,
      maxTurnsPerPass: maxTurns ?? undefined,
    });
    return c.json({ ...result, dossier: store.readInvestigation(c.req.param("id")) });
  });

  app.post("/api/investigations/:id/frontier", async (c) => {
    const body = await readJson(c.req.raw);
    const campaign = startCampaign(c.req.param("id"), "frontier", "frontier");
    try {
      const result = await runFrontierPass(store, model, toolOptions, c.req.param("id"), {
        limit: numberBody(body, "limit") ?? 3,
        maxTurns: numberBody(body, "maxTurns") ?? 14,
        maxToolCalls: numberBody(body, "maxToolCalls") ?? 10,
        actor: "analyst",
        signal: campaign.controller.signal,
        gate: gateFor(campaign),
      });
      return c.json({ ...result, campaignId: campaign.id, terminated: campaign.controller.signal.aborted, dossier: store.readInvestigation(c.req.param("id")) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Frontier revisit failed.";
      return c.json({ error: "bad_request", message }, 400);
    } finally {
      active.delete(campaign.id);
    }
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
      const url = typeof body["url"] === "string" ? body["url"].trim() : "";
      const urlList = Array.isArray(body["urls"])
        ? body["urls"].filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        : [];
      if (urlList.length > 0) {
        const validFrom = typeof body["validFrom"] === "string" && body["validFrom"] ? body["validFrom"] : null;
        const results = [];
        let dossier = store.readInvestigation(investigationId);
        for (const entry of urlList.slice(0, 12)) {
          const result = await ingestFromUrl(store, investigationId, entry.trim(), validFrom, toolOptions?.allowPrivateFetch ?? false);
          results.push(result);
          dossier = citeMentionedTitles(store, investigationId, result.artifactId, result.text) ?? dossier;
        }
        return c.json({ results, dossier }, 201);
      }
      if (url) {
        const validFrom = typeof body["validFrom"] === "string" && body["validFrom"] ? body["validFrom"] : null;
        const result = await ingestFromUrl(store, investigationId, url, validFrom, toolOptions?.allowPrivateFetch ?? false);
        const dossier = citeMentionedTitles(store, investigationId, result.artifactId, result.text);
        return c.json({ result, dossier, intake: dossier ? intakeReport(dossier, result.artifactId, result.duplicate) : null }, 201);
      }
      const fragments = Array.isArray(body["fragments"]) ? body["fragments"] : [];
      if (fragments.length > 0) {
        const validFrom = typeof body["validFrom"] === "string" && body["validFrom"] ? body["validFrom"] : null;
        const results = [];
        let dossier = store.readInvestigation(investigationId);
        for (const entry of fragments.slice(0, 24)) {
          if (!entry || typeof entry !== "object") continue;
          const record = entry as Record<string, unknown>;
          const text = typeof record["text"] === "string" ? record["text"] : "";
          if (!text.trim()) continue;
          const title = typeof record["title"] === "string" && record["title"].trim() ? record["title"] : "Text fragment";
          const result = store.ingestDocument({
            investigationId,
            title,
            mediaType: "text/plain",
            filename: null,
            bytes: Buffer.from(text, "utf8"),
            text,
            validFrom,
            extraction: extractText(text),
          });
          results.push(result);
          dossier = citeMentionedTitles(store, investigationId, result.artifactId, text) ?? dossier;
        }
        if (results.length === 0) return c.json({ error: "bad_request", message: "No fragments had text." }, 400);
        return c.json({ results, dossier }, 201);
      }
      const text = typeof body["text"] === "string" ? body["text"] : "";
      if (!text.trim()) return c.json({ error: "bad_request", message: "Text is empty." }, 400);
      const title = typeof body["title"] === "string" && body["title"].trim() ? body["title"] : "Text fragment";
      const filename = typeof body["filename"] === "string" ? body["filename"] : null;
      const validFrom = typeof body["validFrom"] === "string" && body["validFrom"] ? body["validFrom"] : null;
      const shaped = shapeText(text, filename ?? "", "text/plain");
      const result = store.ingestDocument({
        investigationId,
        title,
        mediaType: shaped.mediaType,
        filename,
        bytes: Buffer.from(text, "utf8"),
        text: shaped.text,
        validFrom,
        extraction: shaped.extraction,
      });
      const dossier = citeMentionedTitles(store, investigationId, result.artifactId, shaped.text);
      return c.json({ result, dossier, intake: dossier ? intakeReport(dossier, result.artifactId, result.duplicate) : null }, 201);
    }

    const form = await c.req.parseBody({ all: true });
    const validFromField = typeof form["validFrom"] === "string" && form["validFrom"] ? form["validFrom"] : null;
    const titleField = typeof form["title"] === "string" ? form["title"].trim() : "";

    // A directory drop: several files, each with its relative path. One manifest artifact cites
    // every filed child, so the drop is navigable as a whole and each file keeps its own anchors.
    const many = form["files"];
    const fileList = Array.isArray(many) ? many.filter((item): item is File => item instanceof File) : many instanceof File ? [many] : [];
    if (fileList.length > 0) {
      const rawPaths = form["paths"];
      const paths = Array.isArray(rawPaths) ? rawPaths.map(String) : typeof rawPaths === "string" ? [rawPaths] : [];
      const entries = await Promise.all(
        fileList.map(async (item, index) => ({ path: normalizeArchivePath(paths[index] || item.name), bytes: Buffer.from(await item.arrayBuffer()) })),
      );
      const name = entries[0]!.path.split("/")[0] || "directory";
      const result = ingestRepository(store, investigationId, entries, { kind: "directory", name, title: titleField || name, validFrom: validFromField, unreadable: [] });
      return c.json(result, 201);
    }

    const file = form["file"];
    if (!(file instanceof File)) return c.json({ error: "bad_request", message: "File is missing." }, 400);
    const bytes = Buffer.from(await file.arrayBuffer());

    if (isZipFile(file.name, file.type, bytes)) {
      let archive;
      try {
        archive = await readZip(bytes);
      } catch (error) {
        return c.json({ error: "bad_request", message: error instanceof Error ? error.message : "Archive could not be read." }, 400);
      }
      const result = ingestRepository(store, investigationId, archive.entries, {
        kind: "archive",
        name: file.name,
        title: titleField || file.name.replace(/\.zip$/i, ""),
        validFrom: validFromField,
        unreadable: archive.skipped,
        originalBytes: bytes,
      });
      return c.json(result, 201);
    }
    let text: string | null = looksTextual(file) ? bytes.toString("utf8") : null;
    if (!text && (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"))) {
      try {
        text = await extractPdfText(bytes);
      } catch {
        text = null;
      }
    }
    const validFrom = validFromField;
    let shaped = text ? shapeText(text, file.name, file.type || "text/plain") : null;
    if (!shaped && isImageFile(file.name, file.type)) {
      const meta = imageMetadata(bytes);
      const record = imageRecordText(file.name, meta, bytes.length);
      shaped = {
        text: record,
        mediaType: meta ? `image/${meta.format}` : file.type || "application/octet-stream",
        extraction: { claims: [], entities: [], mentions: [] },
      };
    }
    const result = store.ingestDocument({
      investigationId,
      title: titleField || file.name || "Uploaded fragment",
      mediaType: shaped?.mediaType ?? (file.type || "application/octet-stream"),
      filename: file.name || null,
      bytes,
      text: shaped?.text ?? null,
      validFrom,
      extraction: shaped?.extraction ?? { claims: [], entities: [], mentions: [] },
    });
    const dossier = citeMentionedTitles(store, investigationId, result.artifactId, shaped?.text ?? null);
    return c.json({ result, dossier, intake: dossier ? intakeReport(dossier, result.artifactId, result.duplicate) : null }, 201);
  });

  app.get("/api/investigations/:id/artifacts/:artifactId/intake", (c) => {
    const dossier = store.readInvestigation(c.req.param("id"), asOfFrom(c.req.query()));
    if (!dossier) return c.json({ error: "not_found", message: "Investigation not found." }, 404);
    const report = intakeReport(dossier, c.req.param("artifactId"));
    if (!report) return c.json({ error: "not_found", message: "Artifact not found." }, 404);
    return c.json(report);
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

function modelHelp(): string {
  return `No model is configured. ${modelConfigHelp()}`;
}

function numberBody(body: Record<string, unknown>, key: string): number | null {
  const value = body[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asOfFrom(query: Record<string, string | undefined>): AsOf | undefined {
  const asOf: AsOf = {};
  if (query["recordedAt"]) asOf.recordedAt = query["recordedAt"];
  if (query["validTime"]) asOf.validTime = query["validTime"];
  return query["recordedAt"] || query["validTime"] ? asOf : undefined;
}

/** One Frontier pass with every target recorded as its own campaign, so cooldowns work per subject. */
export async function runFrontierPass(
  store: EvidenceStore,
  model: ModelSource | null,
  toolOptions: ToolOptions | undefined,
  investigationId: string,
  options: { limit: number; maxTurns: number; maxToolCalls: number; actor: string; signal?: AbortSignal | undefined; gate?: (() => Promise<void>) | undefined },
): Promise<FrontierRun> {
  const result = await revisitOpenQuestions({
    store,
    model,
    investigationId,
    limit: options.limit,
    maxTurns: options.maxTurns,
    maxToolCalls: options.maxToolCalls,
    toolOptions,
    actor: options.actor,
    signal: options.signal,
    gate: options.gate,
  });
  const subjects = result.targets.length > 0 ? result.targets : ["none"];
  for (const subjectId of subjects) {
    try {
      store.recordAgentCampaign({
        investigationId,
        kind: "frontier",
        subjectId,
        traces: result.traces as unknown as Record<string, unknown>[],
      });
    } catch {
      // Budget refused the campaign record; the briefing and artifacts are already on the ledger.
    }
  }
  return result;
}

/**
 * Scheduled autonomy: every investigation with a due Frontier schedule gets one pass, then the
 * schedule is advanced by its own interval. Returns the ids that ran.
 */
export async function runDueFrontiers(
  store: EvidenceStore,
  model: ModelSource | null,
  toolOptions: ToolOptions | undefined,
  now: Date = new Date(),
): Promise<string[]> {
  const ran: string[] = [];
  for (const investigation of store.listInvestigations()) {
    const dossier = store.readInvestigation(investigation.id);
    const schedule = dossier?.frontierSchedule;
    if (!schedule || Date.parse(schedule.nextDueAt) > now.getTime()) continue;
    try {
      await runFrontierPass(store, model, toolOptions, investigation.id, { limit: 3, maxTurns: 14, maxToolCalls: 10, actor: "frontier" });
    } catch {
      // A failed pass must not stop the others; the next tick retries after the interval.
    }
    try {
      store.scheduleFrontier({ investigationId: investigation.id, intervalHours: schedule.intervalHours });
    } catch {
      // Budget refused; the stale schedule will be retried next tick and skipped if still refused.
    }
    ran.push(investigation.id);
  }
  return ran;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => ({}));
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  return body as Record<string, unknown>;
}

async function ingestFromUrl(
  store: EvidenceStore,
  investigationId: string,
  url: string,
  validFrom: string | null,
  allowPrivate: boolean,
) {
  const page = await fetchRemotePage(url, { allowPrivate });
  const result = store.ingestDocument({
    investigationId,
    title: page.title,
    mediaType: page.contentType,
    filename: null,
    bytes: page.bytes,
    text: page.text || null,
    validFrom,
    extraction: page.text ? extractText(page.text) : { claims: [], entities: [], mentions: [] },
    sourceUrl: page.finalUrl,
    acquiredBy: "analyst",
  });
  return { ...result, text: page.text || null };
}

export type CompoundDropResult = {
  manifest: { artifactId: string; claims: number };
  filed: { path: string; artifactId: string; kind: string; claims: number; duplicate: boolean }[];
  skipped: { path: string; reason: string }[];
  dossier: Dossier | null;
  intake: IntakeReport | null;
};

/**
 * A repository or directory as one compound drop. The manifest artifact is filed first and
 * carries the plan (what was filed, what was skipped and why, manifest facts) as line-anchored
 * claims; each included file is filed through the same extractor the single-file path uses, then
 * cited from the manifest. Nothing in the tree is summarized by a model.
 */
function ingestRepository(
  store: EvidenceStore,
  investigationId: string,
  entries: ArchiveEntry[],
  source: { kind: "archive" | "directory"; name: string; title: string; validFrom: string | null; unreadable: { path: string; reason: string }[]; originalBytes?: Buffer },
): CompoundDropResult {
  const plan = planRepository(entries);
  const skipped = [...source.unreadable, ...plan.skipped];
  const manifest = repositoryManifest(source.title, { ...plan, skipped }, { kind: source.kind, name: source.name, totalEntries: entries.length + source.unreadable.length });
  const parent = store.ingestDocument({
    investigationId,
    title: source.title,
    mediaType: source.kind === "archive" ? "application/zip" : "text/x-rabbit-manifest",
    filename: source.name,
    bytes: source.originalBytes ?? Buffer.from(manifest.text, "utf8"),
    text: manifest.text,
    validFrom: source.validFrom,
    extraction: manifest.extraction,
  });
  const filed: CompoundDropResult["filed"] = [];
  for (const file of plan.included) {
    const text = file.bytes.toString("utf8");
    const shaped = shapeText(text, file.path, "text/plain");
    const child = store.ingestDocument({
      investigationId,
      title: file.path,
      mediaType: shaped.mediaType,
      filename: file.path,
      bytes: file.bytes,
      text: shaped.text,
      validFrom: source.validFrom,
      extraction: shaped.extraction,
    });
    filed.push({ path: file.path, artifactId: child.artifactId, kind: file.kind, claims: child.claimIds.length, duplicate: child.duplicate });
    try {
      store.recordCitation(investigationId, parent.artifactId, child.artifactId);
    } catch {
      // The ledger refused (cap). The child is still filed; the manifest line still names it.
    }
  }
  const dossier = store.readInvestigation(investigationId);
  return {
    manifest: { artifactId: parent.artifactId, claims: parent.claimIds.length },
    filed,
    skipped,
    dossier,
    intake: dossier ? intakeReport(dossier, parent.artifactId, parent.duplicate) : null,
  };
}

function citeMentionedTitles(store: EvidenceStore, investigationId: string, artifactId: string, text: string | null) {
  const dossier = store.readInvestigation(investigationId);
  if (!dossier || !text) return dossier;
  for (const artifact of dossier.artifacts) {
    if (artifact.id === artifactId) continue;
    const title = artifact.title.trim();
    if (title.length < 8) continue;
    if (!text.toLowerCase().includes(title.toLowerCase())) continue;
    store.recordCitation(investigationId, artifactId, artifact.id);
  }
  return store.readInvestigation(investigationId);
}

function looksTextual(file: File): boolean {
  const type = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  if (type.startsWith("text/")) return true;
  if (type === "application/json" || type === "application/xml") return true;
  if (isCodeFilename(name)) return true;
  return [".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".html"].some((extension) => name.endsWith(extension));
}

/**
 * Picks the extractor by what the bytes are: delimited datasets become row-anchored
 * claims, source files become line-anchored definitions and comments, and everything
 * else is read as prose. The returned text is what claims' offsets point into.
 */
function shapeText(text: string, filename: string, mediaType: string): { text: string; mediaType: string; extraction: Extraction } {
  const name = filename.toLowerCase();
  const type = mediaType.toLowerCase();
  if (name.endsWith(".tsv") || type === "text/tab-separated-values") {
    const table = extractTabular(text, { delimiter: "\t" });
    return { text: table.text, mediaType: "text/tab-separated-values", extraction: table.extraction };
  }
  if (name.endsWith(".csv") || type === "text/csv") {
    const table = extractTabular(text);
    return { text: table.text, mediaType: "text/csv", extraction: table.extraction };
  }
  if (looksStructured(name, type)) {
    const structured = extractStructured(text);
    if (structured.leaves > 0) return { text: structured.text, mediaType: "application/json", extraction: structured.extraction };
  }
  if (isCodeFilename(name)) {
    const code = extractCode(text, name);
    return { text, mediaType: `text/x-${code.language}`, extraction: code.extraction };
  }
  return { text, mediaType: type || "text/plain", extraction: extractText(text) };
}
