import { randomUUID } from "node:crypto";
import { StoreError, type EvidenceStore } from "@rabbit-hole/evidence";
import { CONTRACT_VERSION, parseAgentAction, roleContract, type AgentRole, type Finding, type PlannedTask } from "./contract.js";
import type { LanguageModel } from "./model.js";
import { resolveModel, type ModelSource } from "./router.js";
import { executeTool, type ToolOptions } from "./tools.js";

export type BudgetMeter = {
  turns: number;
  toolCalls: number;
  maxTurns: number;
  maxToolCalls: number;
  /** When aborted, the agent stops before its next model call and records why. */
  signal?: AbortSignal | undefined;
  /** Awaited before every model call; a paused campaign resolves it only when resumed. */
  gate?: (() => Promise<void>) | undefined;
};

export type AgentTrace = {
  taskId: string;
  role: AgentRole;
  model: string;
  /** Output contract version the role was run under. */
  contract: string;
  status: "completed" | "stopped" | "failed";
  toolCalls: number;
  turns: number;
  findings: Finding[];
  uncertainty: string;
  nextActions: string[];
  tasks: PlannedTask[];
  contradictions: { claimId: string; otherClaimId: string }[];
  error: string | null;
};

export async function runAgent(options: {
  store: EvidenceStore;
  model: ModelSource;
  investigationId: string;
  role: AgentRole;
  objective: string;
  context: string;
  budget: BudgetMeter;
  taskId?: string | undefined;
  toolOptions?: ToolOptions | undefined;
}): Promise<AgentTrace> {
  // Routing happens once, here, so a lane cannot change models mid-task.
  const input = { ...options, model: resolveModel(options.model, options.role) };
  const taskId = input.taskId ?? randomUUID();
  const messages: { role: "user" | "assistant"; content: string }[] = [
    { role: "user", content: `Objective:\n${input.objective}\n\nContext:\n${input.context}` },
  ];
  const trace: AgentTrace = {
    taskId,
    role: input.role,
    model: input.model.id,
    contract: CONTRACT_VERSION,
    status: "stopped",
    toolCalls: 0,
    turns: 0,
    findings: [],
    uncertainty: "",
    nextActions: [],
    tasks: [],
    contradictions: [],
    error: null,
  };
  let retrievedText = "";

  try {
    record(input, taskId, "agent.start", `${input.role} started. model=${input.model.id} contract=${CONTRACT_VERSION}`);
  } catch (error) {
    return exhausted(trace, error);
  }

  while (trace.turns < input.budget.maxTurns && input.budget.turns < input.budget.maxTurns) {
    if (input.budget.gate) await input.budget.gate();
    if (input.budget.signal?.aborted) {
      trace.status = "stopped";
      trace.uncertainty = `Terminated by ${typeof input.budget.signal.reason === "string" ? input.budget.signal.reason : "the analyst"} before turn ${trace.turns + 1}. Observations so far stay on the ledger.`;
      safeRecord(input, taskId, "agent.stop", trace.uncertainty);
      return trace;
    }
    trace.turns += 1;
    input.budget.turns += 1;
    let raw = "";
    try {
      raw = await input.model.complete({ system: roleContract(input.role), messages });
    } catch (error) {
      trace.status = "failed";
      trace.error = error instanceof Error ? error.message : "Model request failed.";
      safeRecord(input, taskId, "agent.error", trace.error);
      return trace;
    }

    const parsed = parseAgentAction(raw);
    if ("error" in parsed) {
      messages.push({ role: "assistant", content: raw });
      messages.push({
        role: "user",
        content: `${parsed.error} Reply with exactly one JSON object: either {"action":"tool","tool":"<name>","input":{...}} or {"action":"finish","findings":[...],"uncertainty":"...","nextActions":[...],"tasks":[...]}.`,
      });
      safeRecord(input, taskId, "agent.turn", `${parsed.error} Raw: ${raw.replace(/\s+/g, " ").slice(0, 200)}`);
      continue;
    }

    if (parsed.action === "tool") {
      if (trace.toolCalls >= input.budget.maxToolCalls || input.budget.toolCalls >= input.budget.maxToolCalls) {
        messages.push({ role: "assistant", content: raw });
        messages.push({ role: "user", content: "Tool budget is spent. Finish now from the observations you already have." });
        safeRecord(input, taskId, "agent.turn", "Tool call refused because the budget is spent.");
        continue;
      }
      trace.toolCalls += 1;
      input.budget.toolCalls += 1;
      let observation = "";
      try {
        observation = await executeTool(input.store, input.investigationId, parsed, input.role, input.toolOptions);
      } catch (error) {
        observation = error instanceof StoreError ? error.message : "Tool failed.";
      }
      retrievedText += `\n${observation}`;
      messages.push({ role: "assistant", content: raw });
      messages.push({ role: "user", content: `Tool observation from ${parsed.tool}:\n${observation}` });
      try {
        record(input, taskId, "agent.tool", `${parsed.tool}: ${observation.slice(0, 240)}`);
      } catch (error) {
        return exhausted(trace, error);
      }
      continue;
    }

    return finish(input, trace, taskId, parsed, retrievedText, null);
  }

  // Graceful stop: the lane is spent, but the agent did gather observations. One forced finish
  // turn lets it report them instead of discarding the work. It cannot call tools here.
  if (retrievedText.trim() && !input.budget.signal?.aborted) {
    messages.push({
      role: "user",
      content: "Your turn budget is spent. Do not call a tool. Reply now with one finish JSON object summarizing what the tool observations showed, what you infer, and what is still open.",
    });
    try {
      const raw = await input.model.complete({ system: roleContract(input.role), messages });
      const parsed = parseAgentAction(raw);
      if (!("error" in parsed) && parsed.action === "finish") {
        trace.turns += 1;
        return finish(input, trace, taskId, parsed, retrievedText, "Finished on a forced final turn after the budget was spent.");
      }
    } catch {
      // The model failed on the grace turn; fall through to a plain stop.
    }
  }

  trace.status = "stopped";
  trace.uncertainty = trace.uncertainty || "Stopped because the turn budget was spent.";
  safeRecord(input, taskId, "agent.stop", trace.uncertainty);
  return trace;
}

function finish(
  input: { store: EvidenceStore; investigationId: string; role: AgentRole; model: LanguageModel },
  trace: AgentTrace,
  taskId: string,
  parsed: Extract<ReturnType<typeof parseAgentAction>, { action: "finish" }>,
  retrievedText: string,
  note: string | null,
): AgentTrace {
  trace.findings = parsed.findings.map((finding) => {
    if (finding.kind !== "retrieved") return finding;
    if (retrievedText.includes(finding.text.slice(0, 80))) return finding;
    return { ...finding, kind: "unverified" as const };
  });
  trace.uncertainty = note ? `${parsed.uncertainty} ${note}`.trim() : parsed.uncertainty;
  trace.nextActions = parsed.nextActions;
  trace.tasks = parsed.tasks;
  trace.contradictions = input.role === "adjudicator" ? parsed.contradictions : [];
  trace.status = "completed";
  const summary = trace.findings.map((finding) => `${finding.kind}: ${finding.text}`).join(" | ") || "Finished with no findings.";
  safeRecord(input, taskId, "agent.finish", summary.slice(0, 400));
  for (const finding of trace.findings) {
    if (finding.kind === "retrieved") continue;
    try {
      input.store.proposeHypothesis({
        investigationId: input.investigationId,
        text: finding.text,
        subjectId: finding.subjectId,
        author: input.role,
        kind: finding.kind === "inference" ? "inference" : "gap",
      });
    } catch {
      trace.uncertainty = `${trace.uncertainty} A finding was not stored because the budget or the ledger refused it.`.trim();
    }
  }
  return trace;
}

function record(
  input: { store: EvidenceStore; investigationId: string; role: AgentRole; model: LanguageModel },
  taskId: string,
  kind: string,
  summary: string,
): void {
  input.store.recordAgentStep({
    investigationId: input.investigationId,
    taskId,
    role: input.role,
    kind,
    summary,
    model: input.model.id,
  });
}

function safeRecord(
  input: { store: EvidenceStore; investigationId: string; role: AgentRole; model: LanguageModel },
  taskId: string,
  kind: string,
  summary: string,
): void {
  try {
    record(input, taskId, kind, summary);
  } catch {
    // The ledger refused another write. The in-memory trace still returns.
  }
}

function exhausted(trace: AgentTrace, error: unknown): AgentTrace {
  trace.status = "stopped";
  trace.error = error instanceof Error ? error.message : "Budget exhausted.";
  trace.uncertainty = trace.error;
  return trace;
}
