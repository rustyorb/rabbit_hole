import type { AsOf, CampaignBranch, Dossier, GraphDiff, IntakeReport, Investigation, OpenQuestion, SearchHit } from "./types";

export type AgentTrace = {
  taskId: string;
  role: string;
  model: string;
  status: string;
  toolCalls: number;
  findings: { text: string; kind: string }[];
  uncertainty: string;
  nextActions: string[];
  error: string | null;
};

export type TribunalResult = {
  campaignId: string;
  terminated: boolean;
  /** False when the ledger cap was reached and the campaign record was refused; the traces are still returned. */
  recorded: boolean;
  traces: AgentTrace[];
  recordedContradictions: { claimId: string; otherClaimId: string }[];
  /** "models" when the panel's briefs came from more than one model, "context" when isolation alone separated them. */
  independence: "models" | "context";
  dossier: Dossier;
};

export type FrontierResult = {
  campaignId: string;
  terminated: boolean;
  traces: AgentTrace[];
  targets: string[];
  fetched: { url: string; artifactId: string; claims: number }[];
  changed: { url: string; oldArtifactId: string; newArtifactId: string }[];
  skipped: { subjectId: string; reason: string }[];
  pending: { subjectId: string; kind: string; label: string; reason: string }[];
  briefingId: string | null;
  dossier: Dossier;
};

export type Convergence = { label: string; subjectId: string | null; branches: string[]; hypothesisId: string | null };

export type BurrowResult = {
  campaignId: string;
  terminated: boolean;
  /** False when the ledger cap was reached and the campaign record was refused; the traces are still returned. */
  recorded: boolean;
  traces: AgentTrace[];
  convergences: Convergence[];
  branches: CampaignBranch[];
  outcome: { claims: number; hypotheses: number; artifacts: number; openQuestions: number; contradictions: number };
  triggered: OpenQuestion[];
  dossier: Dossier;
};

export type ModelLaneReport = {
  tier: "light" | "deep";
  model: string;
  source: string;
  roles: string[];
  reachable: boolean;
  detail: string;
};

export type Health = {
  ok: boolean;
  model: string | null;
  reachable: boolean;
  detail: string;
  contract: string;
  lanes: ModelLaneReport[];
  warnings: string[];
  /** The web search backend agents may use for leads, or null with the reason none is configured. */
  search: { backend: string | null; reachable: boolean; detail: string };
};

export type GoldenCase = {
  name: string;
  truth: string;
  passed: boolean;
  detail: string;
  turns: number;
  toolCalls: number;
  parseFailures: number;
  ms: number;
};

export type GoldenReport = {
  model: string;
  contract: string;
  ranAt: string;
  cases: GoldenCase[];
  passed: number;
  total: number;
  turns: number;
  toolCalls: number;
  parseFailures: number;
  ms: number;
};

export type DiscoveryHit = SearchHit & { dates: string[] | null; distanceKm: number | null; via: string[] };

export type DiscoveryResult = {
  query: { q: string; kind?: string; status?: string; semantic?: boolean; before?: string; after?: string; entities?: string[]; near?: { lat: number; lon: number; km: number }; secondaryOnly?: boolean };
  applied: string[];
  hits: DiscoveryHit[];
  excluded: { undated: number; outsideWindow: number; unlocated: number; outsideRadius: number; offEntity: number; notSecondary: number };
  unknownEntities: string[];
};

export type CompoundDropResult = {
  manifest: { artifactId: string; claims: number };
  filed: { path: string; artifactId: string; kind: string; claims: number; duplicate: boolean }[];
  skipped: { path: string; reason: string }[];
  dossier: Dossier | null;
  intake: IntakeReport | null;
};

/** One drop, one artifact. `result.artifactId` is the artifact that holds the bytes, which for a duplicate is the one already held. */
export type DropResult = {
  result: { artifactId: string; duplicate: boolean; tombstoned: boolean; claimIds: string[]; entityIds: string[]; operationId: string };
  dossier: Dossier;
  intake: IntakeReport | null;
};

/** Several loose files in one request: each filed on its own, with any the ledger refused named. */
export type LooseDropResult = {
  files: { name: string; artifactId: string; duplicate: boolean; claims: number }[];
  skipped: { name: string; reason: string }[];
  dossier: Dossier | null;
};

export type UrlDropResult =
  | { url: string; ok: true; artifactId: string; duplicate: boolean; claims: number }
  | { url: string; ok: false; error: string; message: string };

export type ActiveCampaign = {
  id: string;
  investigationId: string;
  kind: "burrow" | "tribunal" | "frontier" | "evals";
  subjectId: string;
  startedAt: string;
  steps: number;
  stopping: boolean;
  paused: boolean;
  pausedAt: string | null;
};

async function fail(response: Response): Promise<never> {
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  throw new Error(body?.message ?? `Request failed (${response.status}).`);
}

function query(asOf: AsOf): string {
  const params = new URLSearchParams();
  if (asOf.recordedAt) params.set("recordedAt", new Date(asOf.recordedAt).toISOString());
  if (asOf.validTime) params.set("validTime", asOf.validTime);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export const api = {
  async investigations(): Promise<Investigation[]> {
    const response = await fetch("/api/investigations");
    if (!response.ok) return fail(response);
    return response.json() as Promise<Investigation[]>;
  },

  async create(title: string): Promise<Investigation> {
    const response = await fetch("/api/investigations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Investigation>;
  },

  async retitle(id: string, title: string): Promise<Investigation> {
    const response = await fetch(`/api/investigations/${id}/title`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Investigation>;
  },

  async raiseBudget(id: string, toolCallLimit: number): Promise<Investigation> {
    const response = await fetch(`/api/investigations/${id}/budget`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ toolCallLimit }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Investigation>;
  },

  async dossier(id: string, asOf: AsOf): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}${query(asOf)}`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },

  async graphDiff(id: string, from: string, asOf: AsOf): Promise<GraphDiff> {
    const params = new URLSearchParams({ from: new Date(from).toISOString() });
    if (asOf.recordedAt) params.set("to", new Date(asOf.recordedAt).toISOString());
    const response = await fetch(`/api/investigations/${id}/graph/diff?${params.toString()}`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<GraphDiff>;
  },

  /** Structured discovery: the free-form text carries its own constraints (before/after/with/near/secondary). */
  async discover(id: string, text: string, asOf: AsOf, filter?: { status?: string; semantic?: boolean }): Promise<DiscoveryResult> {
    const params = new URLSearchParams(query(asOf).replace(/^\?/, ""));
    params.set("text", text);
    if (filter?.status) params.set("status", filter.status);
    if (filter?.semantic) params.set("semantic", "1");
    const response = await fetch(`/api/investigations/${id}/discover?${params.toString()}`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<DiscoveryResult>;
  },

  async search(
    id: string,
    q: string,
    asOf: AsOf,
    filter?: { kind?: string; status?: string; semantic?: boolean },
  ): Promise<SearchHit[]> {
    const params = new URLSearchParams(query(asOf).replace(/^\?/, ""));
    if (q) params.set("q", q);
    if (filter?.kind) params.set("kind", filter.kind);
    if (filter?.status) params.set("status", filter.status);
    if (filter?.semantic) params.set("semantic", "1");
    const response = await fetch(`/api/investigations/${id}/search?${params.toString()}`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<SearchHit[]>;
  },

  async searchAll(
    q: string,
    asOf: AsOf,
    filter?: { kind?: string; status?: string; semantic?: boolean },
  ): Promise<import("./types").GlobalSearchHit[]> {
    const params = new URLSearchParams(query(asOf).replace(/^\?/, ""));
    if (q) params.set("q", q);
    if (filter?.kind) params.set("kind", filter.kind);
    if (filter?.status) params.set("status", filter.status);
    if (filter?.semantic) params.set("semantic", "1");
    const response = await fetch(`/api/search?${params.toString()}`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<import("./types").GlobalSearchHit[]>;
  },

  async refineHypothesis(
    id: string,
    hypothesisId: string,
    input: { falsificationCriteria: string; supportClaimIds: string[] },
  ): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/hypotheses/${hypothesisId}/refine`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },

  async addWatch(id: string, subjectId: string, label?: string): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/watches`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subjectId, label }),
    });
    if (!response.ok) return fail(response);
    const body = (await response.json()) as { dossier: Dossier };
    return body.dossier;
  },

  async exportArchive(id: string): Promise<unknown> {
    const response = await fetch(`/api/investigations/${id}/export`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<unknown>;
  },

  async tombstone(id: string, targetId: string, targetKind: "artifact" | "claim" | "entity"): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/tombstones`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetId, targetKind }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },

  async restore(id: string, targetId: string): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/restores`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetId }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },

  async merge(id: string, entityIds: string[], label: string): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/identities`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entityIds, label }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },

  async split(id: string, mergeId: string): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/identities/${mergeId}/split`, { method: "POST" });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },

  /** Every URL is reported: preserved, or refused or failed with the reason. Rejects only when none could be preserved. */
  async dropUrls(id: string, urls: string[], validFrom: string | null): Promise<{ results: UrlDropResult[]; dossier: Dossier }> {
    const response = await fetch(`/api/investigations/${id}/drop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ urls, validFrom }),
    });
    if (!response.ok) return fail(response);
    return (await response.json()) as { results: UrlDropResult[]; dossier: Dossier };
  },

  async dropUrl(id: string, url: string, validFrom: string | null): Promise<DropResult> {
    const response = await fetch(`/api/investigations/${id}/drop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, validFrom }),
    });
    if (!response.ok) return fail(response);
    return (await response.json()) as DropResult;
  },

  async dropText(id: string, input: { title: string; text: string; validFrom: string | null }): Promise<DropResult> {
    const response = await fetch(`/api/investigations/${id}/drop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) return fail(response);
    return (await response.json()) as DropResult;
  },

  /**
   * One file. The server decides what it is from the bytes: a ZIP (which includes anything packed
   * as one) comes back as a compound drop, a manifest artifact plus one artifact per readable file.
   */
  async dropFile(id: string, file: File, validFrom: string | null): Promise<DropResult | CompoundDropResult> {
    const form = new FormData();
    form.set("file", file);
    if (validFrom) form.set("validFrom", validFrom);
    const response = await fetch(`/api/investigations/${id}/drop`, { method: "POST", body: form });
    if (!response.ok) return fail(response);
    return (await response.json()) as DropResult | CompoundDropResult;
  },

  /** Several loose files picked together: each is preserved as its own artifact, whatever its kind. */
  async dropFiles(id: string, files: File[], validFrom: string | null): Promise<LooseDropResult> {
    const form = new FormData();
    for (const file of files) {
      form.append("files", file);
      form.append("paths", file.name);
    }
    if (validFrom) form.set("validFrom", validFrom);
    const response = await fetch(`/api/investigations/${id}/drop`, { method: "POST", body: form });
    if (!response.ok) return fail(response);
    return (await response.json()) as LooseDropResult;
  },

  /** A directory: every file with its relative path, filed as one compound drop. */
  async dropDirectory(id: string, files: { file: File; path: string }[], title: string | null, validFrom: string | null): Promise<CompoundDropResult> {
    const form = new FormData();
    for (const entry of files) {
      form.append("files", entry.file);
      form.append("paths", entry.path);
    }
    if (title) form.set("title", title);
    if (validFrom) form.set("validFrom", validFrom);
    const response = await fetch(`/api/investigations/${id}/drop`, { method: "POST", body: form });
    if (!response.ok) return fail(response);
    return (await response.json()) as CompoundDropResult;
  },

  async intake(id: string, artifactId: string): Promise<IntakeReport> {
    const response = await fetch(`/api/investigations/${id}/artifacts/${artifactId}/intake`);
    if (!response.ok) return fail(response);
    return (await response.json()) as IntakeReport;
  },

  async health(): Promise<Health> {
    const response = await fetch("/api/health");
    if (!response.ok) return fail(response);
    return response.json() as Promise<Health>;
  },

  async goldenReports(): Promise<GoldenReport[]> {
    const response = await fetch("/api/evals");
    if (!response.ok) return fail(response);
    return response.json() as Promise<GoldenReport[]>;
  },

  async runGolden(tier: "light" | "deep"): Promise<GoldenReport> {
    const response = await fetch("/api/evals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tier }) });
    if (!response.ok) return fail(response);
    return response.json() as Promise<GoldenReport>;
  },

  async burrow(id: string, subjectId: string, objective?: string): Promise<BurrowResult> {
    const response = await fetch(`/api/investigations/${id}/burrow`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subjectId, depth: 2, maxTurns: 10, maxToolCalls: 8, ...(objective ? { objective } : {}) }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<BurrowResult>;
  },

  async activeCampaigns(investigationId?: string): Promise<ActiveCampaign[]> {
    const response = await fetch(`/api/campaigns/active${investigationId ? `?investigationId=${investigationId}` : ""}`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<ActiveCampaign[]>;
  },

  async stopCampaign(id: string): Promise<ActiveCampaign> {
    const response = await fetch(`/api/campaigns/${id}/stop`, { method: "POST" });
    if (!response.ok) return fail(response);
    return response.json() as Promise<ActiveCampaign>;
  },

  async pauseCampaign(id: string, action: "pause" | "resume"): Promise<ActiveCampaign> {
    const response = await fetch(`/api/campaigns/${id}/${action}`, { method: "POST" });
    if (!response.ok) return fail(response);
    return response.json() as Promise<ActiveCampaign>;
  },

  async scheduleFrontier(id: string, intervalHours = 24): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/frontier/schedule`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ intervalHours }),
    });
    if (!response.ok) return fail(response);
    const body = (await response.json()) as { dossier: Dossier };
    return body.dossier;
  },

  async setFrontierPolicy(
    id: string,
    input: { autoFetch?: boolean; autoBurrow?: boolean; allowedHosts?: string[]; maxTurnsPerPass?: number },
  ): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/frontier/policy`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) return fail(response);
    const body = (await response.json()) as { dossier: Dossier };
    return body.dossier;
  },

  async frontier(id: string): Promise<FrontierResult> {
    const response = await fetch(`/api/investigations/${id}/frontier`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limit: 3 }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<FrontierResult>;
  },

  async tribunal(id: string, claimId: string): Promise<TribunalResult> {
    const response = await fetch(`/api/investigations/${id}/tribunal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ claimId, maxTurns: 14, maxToolCalls: 9 }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<TribunalResult>;
  },

  async contradict(id: string, claimId: string, otherClaimId: string): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/contradictions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ claimId, otherClaimId }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },
};
