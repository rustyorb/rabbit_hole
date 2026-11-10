import { policyAllowsHost, type EvidenceStore, type Opportunity } from "@rabbit-hole/evidence";
import type { ModelSource } from "./router.js";
import { investigate } from "./burrow.js";
import type { AgentTrace } from "./run.js";
import { preserveUrl, type ToolOptions } from "./tools.js";

export type FrontierRun = {
  traces: AgentTrace[];
  /** Subject ids the run acted on, in priority order. */
  targets: string[];
  fetched: { url: string; artifactId: string; claims: number }[];
  changed: { url: string; oldArtifactId: string; newArtifactId: string }[];
  skipped: { subjectId: string; reason: string }[];
  /** Work the policy did not authorize; it waits for a person. */
  pending: { subjectId: string; kind: string; label: string; reason: string }[];
  briefingId: string | null;
};

/**
 * One bounded Frontier pass. Order of work is by expected information gain per unit of budget:
 *  1. change detection on watched URL sources (cheap, deterministic, may invalidate claims),
 *  2. missing sources cited by held artifacts (one fetch closes a question outright),
 *  3. conflicts between anchored claims (a targeted burrow for a third source),
 *  4. watched subjects and remaining questions (a shallow burrow each).
 * Subjects already campaigned recently are skipped so the Frontier does not circle.
 */
export async function revisitOpenQuestions(input: {
  store: EvidenceStore;
  model: ModelSource | null;
  investigationId: string;
  limit?: number | undefined;
  maxTurns?: number | undefined;
  maxToolCalls?: number | undefined;
  toolOptions?: ToolOptions | undefined;
  /** Skip subjects with a campaign newer than this many hours. Default 6. */
  cooldownHours?: number | undefined;
  /** "frontier" for scheduled runs, "analyst" when a person pressed the button. */
  actor?: string | undefined;
  signal?: AbortSignal | undefined;
  /** Awaited before every model call; lets a campaign be paused and resumed without losing its lanes. */
  gate?: (() => Promise<void>) | undefined;
}): Promise<FrontierRun> {
  const dossier = input.store.readInvestigation(input.investigationId);
  if (!dossier) throw new Error("Investigation not found.");
  const actor = input.actor ?? "frontier";
  const limit = input.limit ?? 3;
  const cooldownMs = (input.cooldownHours ?? 6) * 3_600_000;
  const now = Date.now();
  const recent = new Set(
    dossier.agentCampaigns.filter((campaign) => now - Date.parse(campaign.recordedAt) < cooldownMs).map((campaign) => campaign.subjectId),
  );

  const run: FrontierRun = { traces: [], targets: [], fetched: [], changed: [], skipped: [], pending: [], briefingId: null };
  const lines: { text: string; subjectId: string | null }[] = [];
  const actions: string[] = [];
  const policy = dossier.frontierPolicy;
  const opportunities = dossier.opportunities;
  const pending = opportunities.filter((item) => !item.automatic);
  for (const item of pending) {
    run.pending.push({ subjectId: item.subjectId, kind: item.kind, label: item.label, reason: item.reasons[item.reasons.length - 1] ?? "requires approval" });
  }
  if (pending.length > 0) {
    lines.push({
      text: `${pending.length} opportunit${pending.length === 1 ? "y waits" : "ies wait"} for approval under the current policy (fetch ${policy.autoFetch ? "auto" : "ask"}, burrow ${policy.autoBurrow ? "auto" : "ask"}${policy.allowedHosts.length ? `, hosts ${policy.allowedHosts.join(", ")}` : ""}).`,
      subjectId: null,
    });
    actions.push(`Approve or launch by hand: ${pending.slice(0, 3).map((item) => item.label.slice(0, 60)).join(" · ")}.`);
  }

  // 1. Change detection on watched URL artifacts.
  const changeChecks = opportunities.filter((item) => item.kind === "change_check" && item.automatic);
  for (const item of changeChecks) {
    const artifact = dossier.artifacts.find((candidate) => candidate.id === item.subjectId);
    if (!artifact?.sourceUrl) continue;
    const url = artifact.sourceUrl;
    const result = await preserveUrl(input.store, input.investigationId, url, actor, input.toolOptions);
    if ("error" in result) {
      lines.push({ text: `${url} could not be re-fetched: ${result.error}`, subjectId: artifact.id });
      continue;
    }
    if (result.duplicate) {
      lines.push({ text: `${artifact.title} is unchanged at ${url}.`, subjectId: artifact.id });
      continue;
    }
    input.store.recordSupersession(input.investigationId, result.artifactId, artifact.id, actor);
    run.changed.push({ url, oldArtifactId: artifact.id, newArtifactId: result.artifactId });
    const dependent = dossier.claims.filter((claim) => claim.artifactId === artifact.id).length;
    lines.push({
      text: `${artifact.title} changed at ${url}. New snapshot preserved; ${dependent} claim${dependent === 1 ? "" : "s"} anchored to the old snapshot should be re-read.`,
      subjectId: result.artifactId,
    });
    actions.push(`Compare the two snapshots of ${artifact.title} and re-anchor affected claims.`);
  }

  // 2. Missing sources: fetch and preserve. One fetch closes the question.
  const missing = opportunities.filter((item): item is Opportunity & { target: string } => item.kind === "missing_source" && item.automatic && Boolean(item.target));
  for (const item of missing.slice(0, limit)) {
    if (recent.has(item.target)) {
      run.skipped.push({ subjectId: item.target, reason: "fetched recently" });
      continue;
    }
    run.targets.push(item.target);
    const result = await preserveUrl(input.store, input.investigationId, item.target, actor, input.toolOptions);
    if ("error" in result) {
      lines.push({ text: `Cited source ${item.target} could not be fetched: ${result.error}`, subjectId: item.subjectId });
      continue;
    }
    run.fetched.push({ url: item.target, artifactId: result.artifactId, claims: result.claimIds.length });
    lines.push({
      text: `Fetched cited source ${item.target}: ${result.claimIds.length} claim${result.claimIds.length === 1 ? "" : "s"} extracted and anchored.`,
      subjectId: result.artifactId,
    });
    if (result.claimIds.length > 0) actions.push(`Read the new claims from ${item.target} against the claim that cited it.`);
  }

  // Cross-investigation discovery: report echoes, and name any claim the other investigation labels differently.
  const disagreements = dossier.echoes.filter((echo) => echo.disagreement);
  const echoedInvestigations = [...new Set(dossier.echoes.map((echo) => echo.otherInvestigationTitle))];
  if (dossier.echoes.length > 0) {
    lines.push({
      text: `${dossier.echoes.length} echo${dossier.echoes.length === 1 ? "" : "es"} in ${echoedInvestigations.length} other investigation${echoedInvestigations.length === 1 ? "" : "s"} (${echoedInvestigations.slice(0, 3).join(", ")}).`,
      subjectId: null,
    });
  }
  for (const echo of disagreements.slice(0, 5)) {
    lines.push({
      text: `"${echo.label}" is ${echo.disagreement!.here.replace(/_/g, " ")} here but ${echo.disagreement!.there.replace(/_/g, " ")} in ${echo.otherInvestigationTitle}.`,
      subjectId: echo.subjectId,
    });
    actions.push(`Compare the evidence behind "${echo.label}" in ${echo.otherInvestigationTitle} with the evidence held here.`);
  }

  // 3 & 4. Burrows, in ranked order: conflicts, echo disagreements, watched subjects, remaining questions.
  const ranked = opportunities.filter(
    (item) => item.automatic && item.kind !== "change_check" && item.kind !== "missing_source",
  );

  // A burrow this pass launches works under the pass's contract: its agents may not fetch what the
  // Frontier itself is not authorized to fetch unasked. The same contract covers web search. With
  // fetching on, an agent may search, and each lead says whether its host is one the policy lets
  // this run fetch. With fetching off, nothing leaves the machine unasked, and a search query,
  // which names what the investigation is looking into, is not sent either.
  const burrowTools: ToolOptions = {
    ...input.toolOptions,
    fetchRefusal: (url) => {
      if (!policy.autoFetch) return "the investigation's policy does not authorize fetching without approval";
      return policyAllowsHost(policy, url) ? null : "the host is not in the policy's authorized list";
    },
    searchRefusal: () => (policy.autoFetch ? null : "the investigation's policy does not authorize reaching the web without approval"),
  };
  const budgetTurns = Math.min(input.maxTurns ?? policy.maxTurnsPerPass, policy.maxTurnsPerPass);
  let spentTurns = 0;
  const seen = new Set<string>();
  for (const item of ranked) {
    if (run.targets.length >= limit) break;
    if (seen.has(item.subjectId)) continue;
    seen.add(item.subjectId);
    if (recent.has(item.subjectId)) {
      run.skipped.push({ subjectId: item.subjectId, reason: "campaigned recently" });
      continue;
    }
    if (!input.model) {
      run.skipped.push({ subjectId: item.subjectId, reason: "no model configured" });
      continue;
    }
    if (spentTurns >= budgetTurns) break;
    if (input.signal?.aborted) {
      run.skipped.push({ subjectId: item.subjectId, reason: "pass terminated" });
      continue;
    }
    let burrow;
    try {
      burrow = await investigate({
        store: input.store,
        model: input.model,
        investigationId: input.investigationId,
        subjectId: item.subjectId,
        objective: item.objective,
        depth: 1,
        maxTurns: budgetTurns - spentTurns,
        maxToolCalls: input.maxToolCalls ?? 8,
        toolOptions: burrowTools,
        signal: input.signal,
        gate: input.gate,
      });
    } catch (error) {
      // One burrow that cannot run must not cost the pass its fetches, its other burrows and its briefing.
      run.skipped.push({ subjectId: item.subjectId, reason: `burrow failed: ${error instanceof Error ? error.message : "unknown error"}` });
      continue;
    }
    run.targets.push(item.subjectId);
    run.traces.push(...burrow.traces);
    spentTurns += burrow.traces.reduce((sum, trace) => sum + trace.turns, 0);
    const findings = burrow.traces.flatMap((trace) => trace.findings);
    const completed = burrow.traces.filter((trace) => trace.status === "completed").length;
    lines.push({
      text: `Burrowed ${item.subjectId.slice(0, 8)}: ${burrow.traces.length} agent${burrow.traces.length === 1 ? "" : "s"}, ${completed} finished, ${findings.length} finding${findings.length === 1 ? "" : "s"} recorded as hypotheses.`,
      subjectId: item.subjectId,
    });
  }

  if (lines.length > 0) {
    try {
      const briefing = input.store.recordBriefing({
        investigationId: input.investigationId,
        title: `Frontier pass by ${actor}`,
        lines,
        actions: actions.length > 0 ? actions : ["Nothing new changed the picture. Lower the revisit interval or add watch targets."],
      });
      run.briefingId = briefing.briefingId;
    } catch {
      // The ledger refused the briefing (budget). The run result still carries it.
    }
  }
  return run;
}
