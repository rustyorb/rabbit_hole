import type { Dossier, EvidenceStore } from "@rabbit-hole/evidence";
import type { LanguageModel } from "./model.js";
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

export type BurrowResult = {
  traces: AgentTrace[];
  convergences: Convergence[];
};

export async function investigate(input: {
  store: EvidenceStore;
  model: LanguageModel;
  investigationId: string;
  subjectId: string;
  /** Overrides the default "plan an investigation of this subject" with a targeted objective. */
  objective?: string | undefined;
  depth?: number | undefined;
  maxTurns?: number | undefined;
  maxToolCalls?: number | undefined;
  toolOptions?: ToolOptions | undefined;
  signal?: AbortSignal | undefined;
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
    maxToolCalls: input.maxToolCalls ?? 6,
    signal: input.signal,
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

  const tasks = plan.tasks.length > 0 ? plan.tasks : [{ role: "investigator" as const, objective: `Investigate: ${subject}` }];
  const depth = Math.max(1, input.depth ?? 2);
  const branchTasks = tasks.slice(0, 3);
  const branchBudget = (max: number): BudgetMeter => ({
    turns: 0,
    toolCalls: 0,
    maxTurns: Math.max(2, Math.floor(max / branchTasks.length)),
    maxToolCalls: Math.max(2, Math.floor((input.maxToolCalls ?? 8) / branchTasks.length)),
    signal: input.signal,
  });
  const branches: { objective: string; traces: AgentTrace[] }[] = [];
  await Promise.all(
    branchTasks.map(async (task) => {
      if (budget.turns >= budget.maxTurns) return;
      const lane = branchBudget(budget.maxTurns - budget.turns);
      const laneTraces: AgentTrace[] = [];
      await recurseInvestigator(
        input.store,
        input.model,
        input.investigationId,
        task.role === "adjudicator" || task.role === "planner" ? "investigator" : task.role,
        task.objective,
        context,
        lane,
        depth,
        laneTraces,
        input.toolOptions,
      );
      budget.turns += lane.turns;
      budget.toolCalls += lane.toolCalls;
      traces.push(...laneTraces);
      branches.push({ objective: task.objective, traces: laneTraces });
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
  return { traces, convergences };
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
  model: LanguageModel,
  investigationId: string,
  role: "investigator" | "evidence" | "skeptic" | "source",
  objective: string,
  context: string,
  budget: BudgetMeter,
  depthLeft: number,
  traces: AgentTrace[],
  toolOptions?: ToolOptions,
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
  const followUp = trace.nextActions[0];
  if (!followUp || depthLeft <= 1 || budget.turns >= budget.maxTurns) return;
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
  );
}
