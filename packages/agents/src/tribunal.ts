import type { EvidenceStore } from "@rabbit-hole/evidence";
import type { AgentRole } from "./contract.js";
import { isRouter, resolveModel, type ModelSource } from "./router.js";
import { runAgent, type AgentTrace, type BudgetMeter } from "./run.js";
import type { ToolOptions } from "./tools.js";

const panel: AgentRole[] = ["evidence", "skeptic", "source"];

export type TribunalResult = {
  traces: AgentTrace[];
  /** Contradictions the adjudicator named that the ledger accepted (both ids real, not already recorded). */
  recordedContradictions: { claimId: string; otherClaimId: string }[];
  /**
   * How independent the panel was. "models" when the briefs came from more than one model;
   * "context" when one model answered every lane and independence rests on isolation alone.
   */
  independence: "models" | "context";
};

/**
 * Three panel agents examine the claim in parallel, each with its own lane of the budget, so a
 * verbose evidence agent cannot starve the skeptic. The adjudicator has a reserved lane, sees only
 * the finished briefs, and may name claim pairs in conflict; those become ledger contradictions
 * attributed to the adjudicator, and the epistemic rule engine decides what that means.
 */
export async function conveneTribunal(input: {
  store: EvidenceStore;
  model: ModelSource;
  investigationId: string;
  claimId: string;
  maxTurns?: number | undefined;
  maxToolCalls?: number | undefined;
  toolOptions?: ToolOptions | undefined;
  signal?: AbortSignal | undefined;
  /** Awaited before every model call; lets a campaign be paused and resumed without losing its lanes. */
  gate?: (() => Promise<void>) | undefined;
}): Promise<TribunalResult> {
  const dossier = input.store.readInvestigation(input.investigationId);
  if (!dossier) throw new Error("Investigation not found.");
  const claim = dossier.claims.find((item) => item.id === input.claimId);
  if (!claim) throw new Error("That claim is not in the current dossier.");
  const artifact = dossier.artifacts.find((item) => item.id === claim.artifactId);
  // Entities are noted per artifact, so two sources about the same subject carry different entity
  // ids until a person merges them. Relate claims by the names those ids resolve to, not by the ids.
  const nameOf = new Map(dossier.entities.map((entity) => [entity.id, entity.name.trim().toLowerCase()]));
  const names = (ids: string[]) => ids.map((id) => nameOf.get(id)).filter((name): name is string => Boolean(name));
  const subjectNames = names(claim.entityIds);
  const related = dossier.claims
    .filter((item) => item.id !== claim.id && (claim.epistemic.contradictingClaimIds.includes(item.id) || sharesEntity(names(item.entityIds), subjectNames)))
    .slice(0, 8)
    .map((item) => `Related claim ${item.id} [${item.epistemic.status}]: ${item.text}`);
  const context = [
    `Claim ${claim.id}: ${claim.text}`,
    `Current rule label: ${claim.epistemic.status} via ${claim.epistemic.rule}. ${claim.epistemic.basis}`,
    `Anchor artifact: ${artifact?.title ?? claim.artifactId}`,
    ...related,
    dossier.citation.statement,
    "You have not been shown any other agent's conclusion.",
  ].join("\n");

  const maxTurns = input.maxTurns ?? 12;
  const maxToolCalls = input.maxToolCalls ?? 9;
  const adjudicatorTurns = Math.max(2, Math.floor(maxTurns / 4));
  const panelTurns = Math.max(2, Math.floor((maxTurns - adjudicatorTurns) / panel.length));
  const panelTools = Math.max(1, Math.floor(maxToolCalls / panel.length));
  const lane = (turns: number, tools: number): BudgetMeter => ({ turns: 0, toolCalls: 0, maxTurns: turns, maxToolCalls: tools, signal: input.signal, gate: input.gate });

  const seats = isRouter(input.model) ? input.model.panel(panel) : panel.map((role) => ({ role, model: resolveModel(input.model, role) }));
  const traces = await Promise.all(
    seats.map(({ role, model }) =>
      runAgent({
        store: input.store,
        model,
        investigationId: input.investigationId,
        role,
        objective: `Examine this claim in your role and no other: ${claim.text}`,
        context,
        budget: lane(panelTurns, panelTools),
        toolOptions: input.toolOptions,
      }),
    ),
  );

  const briefs = [
    `Claim under review ${claim.id}: ${claim.text}`,
    ...related,
    "",
    ...traces.map(
      (trace) =>
        `${trace.role} [${trace.status}] (model ${trace.model})\nfindings: ${trace.findings.map((finding) => `${finding.kind}: ${finding.text}`).join(" | ") || "none"}\nuncertainty: ${trace.uncertainty || "none"}`,
    ),
  ].join("\n\n");
  const adjudicator = await runAgent({
    store: input.store,
    model: input.model,
    investigationId: input.investigationId,
    role: "adjudicator",
    objective: "Compare these independent finishes. Preserve disagreement. Name claim ids that directly conflict.",
    context: briefs,
    budget: lane(adjudicatorTurns, 0),
    toolOptions: input.toolOptions,
  });
  traces.push(adjudicator);

  const known = new Set(dossier.claims.map((item) => item.id));
  const recordedContradictions: { claimId: string; otherClaimId: string }[] = [];
  const named = adjudicator.contradictions.length > 0 ? adjudicator.contradictions : contradictionsFromText(adjudicator.findings.map((f) => f.text), known);
  adjudicator.contradictions = named;
  for (const pair of named) {
    if (!known.has(pair.claimId) || !known.has(pair.otherClaimId)) continue;
    try {
      const result = input.store.recordContradiction(input.investigationId, pair.claimId, pair.otherClaimId, "adjudicator");
      if (!result.duplicate) recordedContradictions.push(pair);
    } catch {
      // The ledger refused (budget or bad ids). The adjudicator's brief still stands in the trace.
    }
  }
  const panelModels = new Set(traces.filter((trace) => trace.role !== "adjudicator").map((trace) => trace.model));
  return { traces, recordedContradictions, independence: panelModels.size > 1 ? "models" : "context" };
}

function sharesEntity(a: string[], b: string[]): boolean {
  return a.some((id) => b.includes(id));
}

/**
 * Smaller models put the verdict in prose: "Contradictions: [id-a, id-b]". If a finding talks about
 * contradiction and names exactly two known claim ids, that is the same statement in a different shape.
 */
function contradictionsFromText(texts: string[], known: Set<string>): { claimId: string; otherClaimId: string }[] {
  const pairs: { claimId: string; otherClaimId: string }[] = [];
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  for (const text of texts) {
    if (!/contradict|conflict|incompatible/i.test(text)) continue;
    const ids = [...new Set((text.match(uuid) ?? []).map((id) => id.toLowerCase()))].filter((id) => known.has(id));
    if (ids.length === 2) pairs.push({ claimId: ids[0]!, otherClaimId: ids[1]! });
  }
  return pairs;
}
