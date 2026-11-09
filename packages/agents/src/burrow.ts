import type { EvidenceStore } from "@rabbit-hole/evidence";
import type { LanguageModel } from "./model.js";
import { runAgent, type AgentTrace, type BudgetMeter } from "./run.js";
import type { ToolOptions } from "./tools.js";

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
}): Promise<{ traces: AgentTrace[] }> {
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
  const branchBudget = (max: number) => ({
    turns: 0,
    toolCalls: 0,
    maxTurns: Math.max(2, Math.floor(max / branchTasks.length)),
    maxToolCalls: Math.max(2, Math.floor((input.maxToolCalls ?? 8) / branchTasks.length)),
  });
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
    }),
  );
  return { traces };
}

async function recurseInvestigator(
  store: EvidenceStore,
  model: LanguageModel,
  investigationId: string,
  role: "investigator" | "evidence" | "skeptic" | "source",
  objective: string,
  context: string,
  budget: import("./run.js").BudgetMeter,
  depthLeft: number,
  traces: AgentTrace[],
  toolOptions?: ToolOptions,
): Promise<void> {
  if (budget.turns >= budget.maxTurns || depthLeft <= 0) return;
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
