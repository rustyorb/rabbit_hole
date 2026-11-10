import type { Dossier, EvidenceStore } from "@rabbit-hole/evidence";
import { allocateTurns, rankTasks, scoreTask, type GainContext, type GainOptions, type GainScore } from "./prioritize.js";
import type { ModelSource } from "./router.js";
import { runAgent, type AgentTrace, type BudgetMeter } from "./run.js";
import type { ToolOptions } from "./tools.js";

export type Convergence = {
  /** The entity name or subject id that two or more branches reached independently. */
  label: string;
  subjectId: string | null;
  /** Objectives of the branches that met there. */
  branches: string[];
  hypothesisId: string | null;
};

/**
 * Every branch has a purpose, a status, a history, an evidence trail, and a measurable
 * outcome. Nothing here is the model's self-report alone: counts come from the traces,
 * and the ledger delta comes from the dossier before and after.
 */
export type BranchOutcome = {
  objective: string;
  role: string;
  /** What the planner said would complete the task, if it said. */
  done: string | null;
  status: "completed" | "stopped" | "failed" | "skipped";
  depth: number;
  turns: number;
  toolCalls: number;
  /** Findings grounded in tool observations vs. inferences vs. unverified assertions. */
  retrieved: number;
  inferred: number;
  unverified: number;
  /** Did any grounded finding cite the completion criterion's terms? Honest: unknown when no criterion. */
  criterion: "met" | "unmet" | "unknown";
  nextActions: string[];
  taskIds: string[];
  /** Expected information gain the branch was ranked by; null for the fallback task. */
  gain: GainScore | null;
  /** Why the branch was not run, when it was not. */
  skipReason: string | null;
};

export type BurrowResult = {
  traces: AgentTrace[];
  convergences: Convergence[];
  branches: BranchOutcome[];
  /** Ledger delta the campaign produced: what is measurably different now. */
  outcome: { claims: number; hypotheses: number; artifacts: number; openQuestions: number; contradictions: number };
  /** Open questions that did not exist before this campaign: conflicts the research surfaced, proposed as follow-ups. */
  triggered: Dossier["openQuestions"];
};

export async function investigate(input: {
  store: EvidenceStore;
  model: ModelSource;
  investigationId: string;
  subjectId: string;
  /** Overrides the default "plan an investigation of this subject" with a targeted objective. */
  objective?: string | undefined;
  depth?: number | undefined;
  maxTurns?: number | undefined;
  maxToolCalls?: number | undefined;
  toolOptions?: ToolOptions | undefined;
  signal?: AbortSignal | undefined;
  /** Awaited before every model call; lets a campaign be paused and resumed without losing its lanes. */
  gate?: (() => Promise<void>) | undefined;
  /** Relevance / novelty thresholds for information-gain prioritization. */
  gain?: GainOptions | undefined;
}): Promise<BurrowResult> {
  const dossier = input.store.readInvestigation(input.investigationId);
  if (!dossier) throw new Error("Investigation not found.");
  const claim = dossier.claims.find((item) => item.id === input.subjectId);
  const entity = dossier.entities.find((item) => item.id === input.subjectId);
  const artifact = dossier.artifacts.find((item) => item.id === input.subjectId);
  const subject = claim?.text ?? entity?.name ?? artifact?.title;
  if (!subject) throw new Error("That subject is not in the current dossier.");

  const budget: BudgetMeter = {
    turns: 0,
    toolCalls: 0,
    maxTurns: input.maxTurns ?? 8,
    maxToolCalls: input.maxToolCalls ?? 8,
    signal: input.signal,
    gate: input.gate,
  };
  const context = [
    `Investigation: ${dossier.investigation.title}`,
    dossier.citation.statement,
    `Open questions: ${dossier.openQuestions.map((question) => question.text).join(" | ") || "none"}`,
    `Subject ${input.subjectId}: ${subject}`,
  ].join("\n");

  const traces: AgentTrace[] = [];
  const plan = await runAgent({
    store: input.store,
    model: input.model,
    investigationId: input.investigationId,
    role: "planner",
    objective: input.objective ? `${input.objective}\nSubject: ${subject}` : `Plan an investigation of this subject: ${subject}`,
    context,
    budget,
    toolOptions: input.toolOptions,
  });
  traces.push(plan);

  const tasks = plan.tasks.length > 0 ? plan.tasks : [{ role: "investigator" as const, objective: `Investigate: ${subject}`, done: null }];
  const depth = Math.max(1, input.depth ?? 2);

  // Information-gain prioritization: the planner proposes, the ledger decides what is worth the
  // budget. Off-subject or already-held tasks are skipped with the reason on the ledger, and the
  // remaining branches share turns in proportion to their expected gain.
  const gainContext: GainContext = {
    subject: [subject, ...dossier.artifacts.map((item) => item.title), ...dossier.entities.map((item) => item.name)].join(" "),
    held: [...dossier.claims.map((item) => item.text), ...dossier.hypotheses.map((item) => item.text)],
    openQuestions: dossier.openQuestions.map((question) => question.text),
  };
  const prioritized = rankTasks(tasks, gainContext, { limit: 3, ...input.gain });
  const outcomes: BranchOutcome[] = [];
  for (const item of prioritized.skipped) {
    const role = item.task.role === "adjudicator" || item.task.role === "planner" ? "investigator" : item.task.role;
    outcomes.push({ ...branchOutcome(item.task, role, [], "skipped"), gain: item.score, skipReason: item.reason });
  }
  safeStep(input, plan.taskId, "agent.prioritize", [
    ...prioritized.ranked.map((item) => `#${item.rank} gain ${item.score.gain} (relevance ${item.score.relevance}, novelty ${item.score.novelty}): ${item.task.objective.slice(0, 80)}`),
    ...prioritized.skipped.map((item) => `skipped (${item.reason}): ${item.task.objective.slice(0, 80)}`),
  ].join(" | ") || "No tasks to rank.");

  const branchTasks = prioritized.ranked;
  // The caps are the campaign's, not each lane's: the branches share what the planner left of the
  // turns and of the tool calls, so the whole burrow stays inside maxTurns and maxToolCalls.
  const remainingTurns = Math.max(0, budget.maxTurns - budget.turns);
  const turnShares = allocateTurns(remainingTurns, branchTasks.map((item) => item.score.gain));
  const toolShares = allocateTurns(Math.max(0, budget.maxToolCalls - budget.toolCalls), branchTasks.map((item) => item.score.gain), 2);
  const branches: { objective: string; traces: AgentTrace[] }[] = [];
  await Promise.all(
    branchTasks.map(async (item, index) => {
      const task = item.task;
      const role = task.role === "adjudicator" || task.role === "planner" ? "investigator" : task.role;
      if (remainingTurns === 0) {
        outcomes.push({ ...branchOutcome(task, role, [], "skipped"), gain: item.score, skipReason: "turn budget already spent by the planner" });
        return;
      }
      if (turnShares[index] === 0) {
        outcomes.push({ ...branchOutcome(task, role, [], "skipped"), gain: item.score, skipReason: "not enough turns left for this branch" });
        return;
      }
      const lane: BudgetMeter = { turns: 0, toolCalls: 0, maxTurns: turnShares[index]!, maxToolCalls: toolShares[index]!, signal: input.signal, gate: input.gate };
      const laneTraces: AgentTrace[] = [];
      await recurseInvestigator(input.store, input.model, input.investigationId, role, task.objective, context, lane, depth, laneTraces, input.toolOptions, gainContext, input.gain);
      budget.turns += lane.turns;
      budget.toolCalls += lane.toolCalls;
      traces.push(...laneTraces);
      branches.push({ objective: task.objective, traces: laneTraces });
      outcomes.push({ ...branchOutcome(task, role, laneTraces, null), gain: item.score, skipReason: null });
    }),
  );

  const convergences = detectConvergence(dossier, branches);
  for (const convergence of convergences) {
    try {
      const { hypothesisId } = input.store.proposeHypothesis({
        investigationId: input.investigationId,
        text: `Branches converge on "${convergence.label}": ${convergence.branches.map((objective) => objective.slice(0, 80)).join(" / ")}. Independent lines of inquiry reached the same subject; check whether they share a source before treating it as corroboration.`,
        subjectId: convergence.subjectId,
        author: "burrow",
        kind: "finding",
      });
      convergence.hypothesisId = hypothesisId;
    } catch {
      // The ledger refused (budget). The convergence is still returned to the caller.
    }
  }

  const after = input.store.readInvestigation(input.investigationId) ?? dossier;
  const before = new Set(dossier.openQuestions.map((question) => question.id));
  const triggered = after.openQuestions.filter((question) => !before.has(question.id));
  const contradictionsOf = (d: Dossier) => d.claims.reduce((sum, claim) => sum + claim.epistemic.contradictingClaimIds.length, 0) / 2;
  const outcome = {
    claims: after.claims.length - dossier.claims.length,
    hypotheses: after.hypotheses.length - dossier.hypotheses.length,
    artifacts: after.artifacts.length - dossier.artifacts.length,
    openQuestions: after.openQuestions.length - dossier.openQuestions.length,
    contradictions: Math.round(contradictionsOf(after) - contradictionsOf(dossier)),
  };
  return { traces, convergences, branches: outcomes, outcome, triggered };
}

/** Words every completion criterion uses; they say nothing about the subject. */
const CRITERION_BOILERPLATE = new Set([
  "held", "artifact", "artifacts", "names", "named", "source", "sources", "evidence", "claim", "claims", "document", "documents",
  "record", "records", "shows", "states", "confirms", "confirmed", "found", "exists", "that", "this", "with", "from", "which",
  "whether", "there", "their", "been", "have", "will", "would", "should", "primary", "secondary", "independent", "verifiable",
  "identified", "identify", "located", "locate", "ledger", "investigation", "task", "complete", "completed", "when", "what",
]);

/** A branch's record, computed from its traces rather than taken from the model's word. */
export function branchOutcome(
  task: { objective: string; done: string | null },
  role: string,
  laneTraces: AgentTrace[],
  forced: "skipped" | null,
): BranchOutcome {
  const findings = laneTraces.flatMap((trace) => trace.findings);
  const retrieved = findings.filter((finding) => finding.kind === "retrieved");
  const last = laneTraces[laneTraces.length - 1];
  const status: BranchOutcome["status"] =
    forced ?? (laneTraces.length === 0 ? "skipped" : laneTraces.some((trace) => trace.status === "failed") ? "failed" : last?.status === "completed" ? "completed" : "stopped");
  let criterion: BranchOutcome["criterion"] = "unknown";
  if (task.done) {
    const terms = task.done
      .toLowerCase()
      .split(/[^\p{L}\p{N}-]+/u)
      .filter((term) => term.length >= 4 && !CRITERION_BOILERPLATE.has(term));
    const grounded = retrieved.map((finding) => finding.text.toLowerCase()).join(" ");
    const hit = terms.filter((term) => grounded.includes(term)).length;
    criterion = terms.length > 0 && hit >= Math.ceil(terms.length / 2) ? "met" : "unmet";
  }
  return {
    objective: task.objective,
    role,
    done: task.done,
    status,
    depth: laneTraces.length,
    turns: laneTraces.reduce((sum, trace) => sum + trace.turns, 0),
    toolCalls: laneTraces.reduce((sum, trace) => sum + trace.toolCalls, 0),
    retrieved: retrieved.length,
    inferred: findings.filter((finding) => finding.kind === "inference").length,
    unverified: findings.filter((finding) => finding.kind === "unverified").length,
    criterion,
    nextActions: last?.nextActions ?? [],
    taskIds: laneTraces.map((trace) => trace.taskId),
    gain: null,
    skipReason: forced === "skipped" ? "budget spent" : null,
  };
}

function safeStep(input: { store: EvidenceStore; investigationId: string }, taskId: string, kind: string, summary: string): void {
  try {
    input.store.recordAgentStep({ investigationId: input.investigationId, taskId, role: "planner", kind, summary: summary.slice(0, 600), model: "ledger" });
  } catch {
    // The ledger refused; the decision still shapes the run and is returned in the outcomes.
  }
}

/**
 * Branch convergence: a subject that two or more independent branches named in their
 * findings. Matched by finding subject id, or by a dossier entity name (4+ chars) that
 * appears in the finding text. Only branches that finished with findings count.
 */
export function detectConvergence(
  dossier: Pick<Dossier, "entities">,
  branches: { objective: string; traces: AgentTrace[] }[],
): Convergence[] {
  const names = new Map<string, { id: string; name: string }>();
  for (const entity of dossier.entities) {
    const key = entity.name.toLowerCase();
    if (key.length >= 4 && !names.has(key)) names.set(key, { id: entity.id, name: entity.name });
  }
  const reached = new Map<string, { label: string; subjectId: string | null; branches: Set<string> }>();
  const touch = (key: string, label: string, subjectId: string | null, objective: string) => {
    const entry = reached.get(key) ?? { label, subjectId, branches: new Set<string>() };
    entry.branches.add(objective);
    reached.set(key, entry);
  };
  for (const branch of branches) {
    for (const trace of branch.traces) {
      for (const finding of trace.findings) {
        if (finding.subjectId) touch(`id:${finding.subjectId}`, finding.subjectId, finding.subjectId, branch.objective);
        const text = finding.text.toLowerCase();
        for (const [key, entity] of names) {
          if (text.includes(key)) touch(`name:${key}`, entity.name, entity.id, branch.objective);
        }
      }
    }
  }
  return [...reached.values()]
    .filter((entry) => entry.branches.size >= 2)
    .map((entry) => ({ label: entry.label, subjectId: entry.subjectId, branches: [...entry.branches], hypothesisId: null }));
}

async function recurseInvestigator(
  store: EvidenceStore,
  model: ModelSource,
  investigationId: string,
  role: "investigator" | "evidence" | "skeptic" | "source",
  objective: string,
  context: string,
  budget: BudgetMeter,
  depthLeft: number,
  traces: AgentTrace[],
  toolOptions?: ToolOptions,
  gainContext?: GainContext,
  gainOptions?: GainOptions,
): Promise<void> {
  if (budget.turns >= budget.maxTurns || depthLeft <= 0 || budget.signal?.aborted) return;
  const trace = await runAgent({
    store,
    model,
    investigationId,
    role,
    objective,
    context,
    budget,
    toolOptions,
  });
  traces.push(trace);
  if (trace.nextActions.length === 0 || depthLeft <= 1 || budget.turns >= budget.maxTurns) return;

  // The follow-up is the highest-gain next action, not the first one the model listed. What the
  // branch just found counts as held now, so a follow-up that only restates it is not pursued.
  let followUp: string | undefined = trace.nextActions[0];
  if (gainContext) {
    const held = [...gainContext.held, ...trace.findings.map((finding) => finding.text)];
    const ranked = rankTasks(
      trace.nextActions.map((action) => ({ objective: action, done: null })),
      { ...gainContext, held },
      { ...gainOptions, limit: 1 },
    );
    followUp = ranked.ranked[0]?.task.objective;
    const summary = followUp
      ? `follow-up gain ${ranked.ranked[0]!.score.gain}: ${followUp.slice(0, 80)}${ranked.skipped.length > 0 ? ` | not pursued: ${ranked.skipped.map((item) => `${item.task.objective.slice(0, 50)} (${item.reason})`).join("; ")}` : ""}`
      : `no follow-up pursued: ${ranked.skipped.map((item) => `${item.task.objective.slice(0, 50)} (${item.reason})`).join("; ")}`;
    safeStep({ store, investigationId }, trace.taskId, "agent.prioritize", summary);
    if (!followUp) return;
  }
  if (!followUp) return;
  await recurseInvestigator(
    store,
    model,
    investigationId,
    "investigator",
    followUp,
    `${context}\nPrior finding: ${trace.findings.map((finding) => finding.text).join(" | ") || "none"}`,
    budget,
    depthLeft - 1,
    traces,
    toolOptions,
    gainContext,
    gainOptions,
  );
}
