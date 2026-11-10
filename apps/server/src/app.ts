import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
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
import { discover, parseDiscovery } from "./discovery.js";
import {
  MAX_FRONTIER_INTERVAL_HOURS,
  MIN_FRONTIER_INTERVAL_HOURS,
  StoreError,
  diffDossiers,
  intakeReport,
  type AsOf,
  type Dossier,
  type EvidenceStore,
  type IngestResult,
  type IntakeReport,
} from "@rabbit-hole/evidence";
import {
  FetchUrlError,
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
  planAsFiled,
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
  /** A burrow forked onto a follow-up is a different run from the plain burrow on the same subject. */
  objective: string | null;
  startedAt: string;
  controller: AbortController;
  /** When set, lanes wait on this promise before their next model call. */
  paused: { promise: Promise<void>; resume: () => void } | null;
  pausedAt: string | null;
};

/** Names this ledger answers to. Anything else in Host is another site's name pointed at this machine. */
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Room for a scanned PDF or a repository archive; the whole body is held in memory while it is read. */
const MAX_BODY_BYTES = 64 * 1024 * 1024;

export function createApp(
  store: EvidenceStore,
  options?: {
    model?: ModelSource | null;
    /** Why a provider the environment points at is not in use; /api/health shows these even when there is no model at all. */
    modelNotes?: string[];
    openScratchStore?: () => EvidenceStore;
    /** Carries the web search backend (`search`) when one is configured. */
    toolOptions?: ToolOptions;
    /** How the web search backend was chosen, or why there is none. */
    searchDetail?: string;
    maxBodyBytes?: number;
  },
): Hono {
  const model = options?.model ?? null;
  const toolOptions = options?.toolOptions;
  const maxBodyBytes = options?.maxBodyBytes ?? MAX_BODY_BYTES;
  const app = new Hono();

  // The ledger is a local service with no accounts, so who may talk to it is decided here: only a
  // request addressed to this machine by a local name, and, when a browser says which page sent
  // it, only a page served from that same host. No CORS grant is sent; the workbench reaches the
  // API through its own origin (the Vite proxy forwards the page's Host unchanged).
  app.use("/api/*", async (c, next) => {
    const host = (c.req.header("host") ?? new URL(c.req.url).host).toLowerCase();
    if (!LOCAL_HOSTNAMES.has(hostnameOf(host))) {
      return c.json({ error: "forbidden", message: "This ledger only answers requests addressed to localhost." }, 403);
    }
    const origin = c.req.header("origin");
    if (origin !== undefined && originHost(origin) !== host) {
      return c.json({ error: "forbidden", message: "Requests from another origin are refused." }, 403);
    }
    return next();
  });
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: maxBodyBytes,
      onError: (c) =>
        c.json({ error: "too_large", message: `The upload is larger than the ${megabytes(maxBodyBytes)} this ledger accepts in one request.` }, 413),
    }),
  );

  // In-flight agent campaigns. The ledger holds the durable record; this map only exists so a
  // person can terminate a run that is still spending budget.
  const active = new Map<string, ActiveCampaign>();
  const startCampaign = (investigationId: string, kind: ActiveCampaign["kind"], subjectId: string, objective: string | null = null): ActiveCampaign => {
    const campaign: ActiveCampaign = { id: randomUUID(), investigationId, kind, subjectId, objective, startedAt: new Date().toISOString(), controller: new AbortController(), paused: null, pausedAt: null };
    active.set(campaign.id, campaign);
    return campaign;
  };
  // The same launch arriving twice (a double click, a retried request) must not run twice. A run that
  // has been told to stop no longer counts, so it can be launched again without waiting for it to wind down.
  const alreadyRunning = (investigationId: string, kind: ActiveCampaign["kind"], subjectId: string, objective: string | null = null) => {
    const twin = [...active.values()].find(
      (item) => item.investigationId === investigationId && item.kind === kind && item.subjectId === subjectId && item.objective === objective && !item.controller.signal.aborted,
    );
    if (!twin) return null;
    const what = kind === "evals" ? `The golden set on ${subjectId}` : kind === "frontier" ? "A Frontier pass on this investigation" : `A ${kind} on this subject`;
    return {
      error: "already_running",
      campaignId: twin.id,
      message: `${what} has been running since ${twin.startedAt.slice(11, 19)} UTC. A second one was not started; wait for it, or terminate it first.`,
    };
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

  // The web search backend agents may use for leads: which one, how it was chosen, and whether it answers.
  const searchHealth = async () => {
    const search = toolOptions?.search ?? null;
    if (!search) return { backend: null, reachable: false, detail: options?.searchDetail ?? "No web search backend is configured." };
    const probe = await search.probe();
    const chosen = options?.searchDetail ?? `Web search uses ${search.backend}.`;
    return { backend: search.backend, reachable: probe.reachable, detail: probe.reachable ? chosen : `${chosen} ${probe.detail}` };
  };

  app.get("/api/health", async (c) => {
    if (!model) {
      // "No model" always comes with the reason: what the environment asked for and why it was not used.
      const notes = options?.modelNotes ?? [];
      return c.json({ ok: true, model: null, reachable: false, detail: [...notes, modelHelp()].join(" "), contract: CONTRACT_VERSION, lanes: [], warnings: notes, search: await searchHealth() });
    }
    if (isRouter(model)) {
      const [lanes, search] = await Promise.all([model.probe(), searchHealth()]);
      const primary = model.pick("investigator");
      const unreachable = lanes.filter((lane) => !lane.reachable);
      const detail =
        unreachable.length === 0
          ? `${lanes.length} lane${lanes.length === 1 ? "" : "s"} reachable.`
          : unreachable.map((lane) => `${lane.tier} ${lane.model}: ${lane.detail}`).join(" ");
      return c.json({ ok: true, model: primary.id, reachable: unreachable.length === 0, detail, contract: CONTRACT_VERSION, lanes, warnings: model.warnings, search });
    }
    const [probe, search] = await Promise.all([model.probe ? model.probe() : { reachable: true, detail: "Configured (not probed)." }, searchHealth()]);
    return c.json({ ok: true, model: model.id, reachable: probe.reachable, detail: probe.detail, contract: CONTRACT_VERSION, lanes: [], warnings: [], search });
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
    const twin = alreadyRunning("golden", "evals", target.id);
    if (twin) return c.json(twin, 409);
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
    const twin = alreadyRunning(c.req.param("id"), "burrow", subjectId, objective);
    if (twin) return c.json(twin, 409);
    const campaign = startCampaign(c.req.param("id"), "burrow", subjectId, objective);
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
      const recorded = recordCampaign(store, {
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
        recorded,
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
    const twin = alreadyRunning(c.req.param("id"), "tribunal", claimId);
    if (twin) return c.json(twin, 409);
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
      const recorded = recordCampaign(store, {
        investigationId: c.req.param("id"),
        kind: "tribunal",
        subjectId: claimId,
        traces: result.traces as unknown as Record<string, unknown>[],
      });
      return c.json({
        campaignId: campaign.id,
        terminated: campaign.controller.signal.aborted,
        recorded,
        traces: result.traces,
        recordedContradictions: result.recordedContradictions,
        // "models" when the panel's briefs came from more than one model, "context" when isolation alone separated them.
        independence: result.independence,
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
    const twin = alreadyRunning(c.req.param("id"), "frontier", "frontier");
    if (twin) return c.json(twin, 409);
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
        // A batch keeps what it could preserve: one bad URL is reported beside the others, not instead of them.
        const validFrom = typeof body["validFrom"] === "string" && body["validFrom"] ? body["validFrom"] : null;
        const results: UrlDropResult[] = [];
        for (const [index, entry] of urlList.entries()) {
          const target = entry.trim();
          if (index >= MAX_URLS_PER_BATCH) {
            results.push({ url: target, ok: false, error: "bad_request", message: `Not fetched: a batch takes at most ${MAX_URLS_PER_BATCH} URLs.` });
            continue;
          }
          try {
            const result = await ingestFromUrl(store, investigationId, target, validFrom, toolOptions?.allowPrivateFetch ?? false);
            citeMentionedTitles(store, investigationId, result.artifactId, result.text);
            results.push({ url: target, ok: true, artifactId: result.artifactId, duplicate: result.duplicate, claims: result.claimIds.length });
          } catch (error) {
            const failure = dropFailure(error);
            if (!failure || failure.status === 404) throw error;
            results.push({ url: target, ok: false, error: failure.error, message: failure.message });
          }
        }
        const dossier = store.readInvestigation(investigationId);
        const failures = results.filter((item): item is Extract<UrlDropResult, { ok: false }> => !item.ok);
        if (failures.length === results.length) {
          const fetchFailed = failures.some((item) => item.error === "fetch_failed");
          return c.json(
            { error: fetchFailed ? "fetch_failed" : "bad_request", message: `None of the ${results.length} URLs could be preserved. ${failures[0]?.message ?? ""}`.trim(), results, dossier },
            fetchFailed ? 502 : 400,
          );
        }
        return c.json({ results, dossier }, 201);
      }
      if (url) {
        const validFrom = typeof body["validFrom"] === "string" && body["validFrom"] ? body["validFrom"] : null;
        let result;
        try {
          result = await ingestFromUrl(store, investigationId, url, validFrom, toolOptions?.allowPrivateFetch ?? false);
        } catch (error) {
          // A refused URL is the caller's mistake; a fetch that failed is the far side's. Both say why.
          if (error instanceof FetchUrlError) {
            const failure = dropFailure(error)!;
            return c.json({ error: failure.error, message: failure.message }, failure.status);
          }
          throw error;
        }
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
      const named = fileList.map((item, index) => ({ item, path: normalizeArchivePath(paths[index] || item.name) }));

      // Loose files picked or dropped together are not a directory. Each goes through the same
      // extractor a single upload does, so a PDF, an image or an Office file is preserved with its
      // bytes instead of being planned as part of a repository and skipped as binary.
      if (named.every((entry) => !entry.path.includes("/"))) {
        const files: LooseDropResult["files"] = [];
        const skipped: LooseDropResult["skipped"] = [];
        for (const { item } of named) {
          try {
            const upload = await ingestUpload(store, investigationId, item, "", validFromField);
            if ("manifest" in upload) {
              files.push({ name: item.name, artifactId: upload.manifest.artifactId, duplicate: false, claims: upload.filed.reduce((sum, child) => sum + child.claims, upload.manifest.claims) });
            } else {
              files.push({ name: item.name, artifactId: upload.result.artifactId, duplicate: upload.result.duplicate, claims: upload.result.claimIds.length });
            }
          } catch (error) {
            if (!(error instanceof StoreError) || error.code === "not_found") throw error;
            skipped.push({ name: item.name, reason: error.message });
          }
        }
        const loose: LooseDropResult = { files, skipped, dossier: store.readInvestigation(investigationId) };
        return c.json(loose, 201);
      }

      const entries = await Promise.all(named.map(async ({ item, path }) => ({ path, bytes: Buffer.from(await item.arrayBuffer()) })));
      const name = entries[0]!.path.split("/")[0] || "directory";
      const result = ingestRepository(store, investigationId, entries, { kind: "directory", name, title: titleField || name, validFrom: validFromField, unreadable: [] });
      return c.json(result, 201);
    }

    const file = form["file"];
    if (!(file instanceof File)) return c.json({ error: "bad_request", message: "File is missing." }, 400);
    return c.json(await ingestUpload(store, investigationId, file, titleField, validFromField), 201);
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
    // Preserved bytes came from somewhere else and are served from the ledger's own origin, so they
    // are never sniffed into another type and never run as a document. Images stay inline for the
    // Inspector's <img>; everything else is a download.
    const mediaType = artifact.mediaType || "application/octet-stream";
    const headers: Record<string, string> = {
      "content-type": mediaType,
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
    };
    if (!mediaType.toLowerCase().startsWith("image/")) headers["content-disposition"] = attachmentDisposition(artifact.filename ?? artifact.title);
    return c.body(new Uint8Array(blob), 200, headers);
  });

  return app;
}

function modelHelp(): string {
  return `No model is configured. ${modelConfigHelp()}`;
}

/**
 * Writes the campaign record. A run that finished must not be thrown away because the ledger cap
 * was reached while it ran: the caller still returns the traces, and says the record was refused.
 */
function recordCampaign(store: EvidenceStore, input: Parameters<EvidenceStore["recordAgentCampaign"]>[0]): boolean {
  try {
    store.recordAgentCampaign(input);
    return true;
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    return false;
  }
}

/** "localhost:5173" -> "localhost"; "[::1]:8787" -> "[::1]". */
function hostnameOf(host: string): string {
  if (host.startsWith("[")) return host.slice(0, host.indexOf("]") + 1);
  return host.split(":")[0] ?? "";
}

/** The host (name and port) of an Origin header, or "" when it is not a URL ("null", garbage). */
function originHost(origin: string): string {
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return "";
  }
}

function megabytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : `${bytes} bytes`;
}

/** Stored bytes offered as a download: a plain ASCII name for old clients, the real one for the rest. */
function attachmentDisposition(name: string): string {
  const base = name.split(/[\\/]/).pop() || "artifact";
  return `attachment; filename="${base.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(base)}`;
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
  // A pass that acted on nothing records no campaign: there is no subject to cool down, and an
  // idle schedule should not spend the investigation's ledger budget.
  for (const subjectId of result.targets) {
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
      // An interval recorded before the range was enforced is pulled into it, so the schedule
      // re-arms instead of staying due on every tick.
      const intervalHours = Math.min(MAX_FRONTIER_INTERVAL_HOURS, Math.max(MIN_FRONTIER_INTERVAL_HOURS, schedule.intervalHours));
      store.scheduleFrontier({ investigationId: investigation.id, intervalHours });
    } catch {
      // The ledger refused; the stale schedule will be retried next tick and skipped if still refused.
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

const MAX_URLS_PER_BATCH = 12;

/** One URL of a batch drop: what was preserved, or why it was not. */
export type UrlDropResult =
  | { url: string; ok: true; artifactId: string; duplicate: boolean; claims: number }
  | { url: string; ok: false; error: string; message: string };

/** The status and message for a drop that could not be completed, or null for an error that is not the caller's to read. */
function dropFailure(error: unknown): { status: 400 | 404 | 413 | 502; error: string; message: string } | null {
  if (error instanceof FetchUrlError) {
    return error.kind === "refused" ? { status: 400, error: "bad_request", message: error.message } : { status: 502, error: "fetch_failed", message: error.message };
  }
  if (error instanceof StoreError) {
    return { status: error.code === "not_found" ? 404 : error.code === "too_large" ? 413 : 400, error: error.code, message: error.message };
  }
  return null;
}

export type SingleDropResult = { result: IngestResult; dossier: Dossier | null; intake: IntakeReport | null };

/** Several loose files in one request: each filed on its own, with the ones the ledger refused named. */
export type LooseDropResult = {
  files: { name: string; artifactId: string; duplicate: boolean; claims: number }[];
  skipped: { name: string; reason: string }[];
  dossier: Dossier | null;
};

export type CompoundDropResult = {
  manifest: { artifactId: string; claims: number };
  filed: { path: string; artifactId: string; kind: string; claims: number; duplicate: boolean }[];
  skipped: { path: string; reason: string }[];
  dossier: Dossier | null;
  intake: IntakeReport | null;
};

/**
 * One uploaded file. A ZIP becomes a compound drop; anything else is preserved as one artifact,
 * with text where an extractor can read it (text formats, PDF) and a metadata record for images.
 */
async function ingestUpload(
  store: EvidenceStore,
  investigationId: string,
  file: File,
  title: string,
  validFrom: string | null,
): Promise<SingleDropResult | CompoundDropResult> {
  const bytes = Buffer.from(await file.arrayBuffer());
  if (isZipFile(file.name, file.type, bytes)) {
    let archive;
    try {
      archive = await readZip(bytes);
    } catch (error) {
      throw new StoreError("bad_request", error instanceof Error ? error.message : "Archive could not be read.");
    }
    return ingestRepository(store, investigationId, archive.entries, {
      kind: "archive",
      name: file.name,
      title: title || file.name.replace(/\.zip$/i, ""),
      validFrom,
      unreadable: archive.skipped,
      originalBytes: bytes,
    });
  }
  let text: string | null = looksTextual(file) ? bytes.toString("utf8") : null;
  if (!text && (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"))) {
    try {
      text = await extractPdfText(bytes);
    } catch {
      text = null;
    }
  }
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
    title: title || file.name || "Uploaded fragment",
    mediaType: shaped?.mediaType ?? (file.type || "application/octet-stream"),
    filename: file.name || null,
    bytes,
    text: shaped?.text ?? null,
    validFrom,
    extraction: shaped?.extraction ?? { claims: [], entities: [], mentions: [] },
  });
  const dossier = citeMentionedTitles(store, investigationId, result.artifactId, shaped?.text ?? null);
  return { result, dossier, intake: dossier ? intakeReport(dossier, result.artifactId, result.duplicate) : null };
}

/**
 * A repository or directory as one compound drop. Each included file is filed through the same
 * extractor the single-file path uses; the manifest artifact is then written from what was
 * actually filed (what was filed, what was skipped and why, manifest facts) as line-anchored
 * claims, and cites every child. Nothing in the tree is summarized by a model.
 */
function ingestRepository(
  store: EvidenceStore,
  investigationId: string,
  entries: ArchiveEntry[],
  source: { kind: "archive" | "directory"; name: string; title: string; validFrom: string | null; unreadable: { path: string; reason: string }[]; originalBytes?: Buffer },
): CompoundDropResult {
  const plan = planRepository(entries);
  // One operation for the manifest, then a filing and a citation for every file. The whole drop is
  // refused before anything is written rather than stopped halfway with the ledger closed.
  const needed = 1 + 2 * plan.included.length;
  const { used, limit } = store.budget(investigationId);
  if (used + needed > limit) {
    throw new StoreError(
      "bad_request",
      `This drop needs ${needed} ledger operations (1 for the manifest and 2 for each of its ${plan.included.length} files), but ${Math.max(0, limit - used)} of ${limit} are left. Raise the budget to at least ${used + needed} or drop fewer files. Nothing was filed.`,
    );
  }
  const filed: CompoundDropResult["filed"] = [];
  const refused: { path: string; reason: string }[] = [];
  for (const file of plan.included) {
    const text = file.bytes.toString("utf8");
    const shaped = shapeText(text, file.path, "text/plain");
    try {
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
    } catch (error) {
      if (!(error instanceof StoreError) || error.code === "not_found") throw error;
      refused.push({ path: file.path, reason: `not filed: ${error.message}` });
    }
  }
  // The manifest is written last, from the outcome: a file the ledger refused is listed as skipped, not as filed.
  const outcome = planAsFiled(plan, refused);
  const skipped = [...source.unreadable, ...outcome.skipped];
  const manifest = repositoryManifest(source.title, { ...outcome, skipped }, { kind: source.kind, name: source.name, totalEntries: entries.length + source.unreadable.length });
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
  for (const child of filed) {
    try {
      store.recordCitation(investigationId, parent.artifactId, child.artifactId);
    } catch {
      // The ledger refused the link (a tombstoned duplicate). The child is filed; the manifest line names it.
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
  // A re-drop of a tombstoned artifact adds nothing to the dossier, so there is nothing to cite from.
  if (!dossier.artifacts.some((artifact) => artifact.id === artifactId)) return dossier;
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
