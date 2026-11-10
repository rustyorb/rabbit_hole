import { randomUUID } from "node:crypto";
import { StoreError, type EvidenceStore } from "@rabbit-hole/evidence";
import { CONTRACT_VERSION, FINISH_SHAPE, TOOL_SHAPE, parseAgentAction, roleContract, type AgentRole, type Finding, type PlannedTask } from "./contract.js";
import { groundedIn } from "./grounding.js";
import type { LanguageModel } from "./model.js";
import { resolveModel, type ModelSource } from "./router.js";
import { executeTool, type ToolOptions } from "./tools.js";

export type BudgetMeter = {
  turns: number;
  toolCalls: number;
  maxTurns: number;
  maxToolCalls: number;
  /** When aborted, the agent stops: the model call in flight is dropped and the ledger records why. */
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
    {
      role: "user",
      content: `Objective:\n${input.objective}\n\nContext:\n${input.context}${
        // A lane with no tool calls (the adjudicator, a plan-only planner) is told so, instead of spending a turn finding out.
        input.budget.maxToolCalls <= 0 ? "\n\nNo tool calls are available in this task. Reply with the finish object." : ""
      }`,
    },
  ];
  /** Adds an instruction for the model. Two user messages in a row are folded into one, which every provider accepts. */
  const tell = (content: string) => {
    const last = messages[messages.length - 1];
    if (last?.role === "user") last.content = `${last.content}\n\n${content}`;
    else messages.push({ role: "user", content });
  };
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
  // What tools returned from held material: the only text a `retrieved` finding may repeat.
  let groundingText = "";
  // What web search returned. Leads are shown to the agent and kept apart: they ground nothing.
  let leadText = "";
  let observed = false;
  const terminatedBy = () => (typeof input.budget.signal?.reason === "string" ? input.budget.signal.reason : "the analyst");

  try {
    record(input, taskId, "agent.start", `${input.role} started. model=${input.model.id} contract=${CONTRACT_VERSION}`);
  } catch (error) {
    return exhausted(trace, error);
  }

  while (trace.turns < input.budget.maxTurns && input.budget.turns < input.budget.maxTurns) {
    if (input.budget.gate) await input.budget.gate();
    if (input.budget.signal?.aborted) {
      trace.status = "stopped";
      trace.uncertainty = `Terminated by ${terminatedBy()} before turn ${trace.turns + 1}. Observations so far stay on the ledger.`;
      safeRecord(input, taskId, "agent.stop", trace.uncertainty);
      return trace;
    }
    // Graceful stop, inside the budget: when this is the last turn the lane allows and the agent
    // has gathered observations, the turn is spent on a forced finish so the work is reported
    // instead of discarded. It cannot call tools on this turn.
    const forced = input.budget.turns === input.budget.maxTurns - 1 && observed;
    if (forced) {
      tell(
        `Your turn budget is spent. Do not call a tool. Reply now with exactly one finish object in this shape: ${FINISH_SHAPE} Put what the tool observations showed in findings as kind retrieved (their own words), what you infer as kind inference, and what is still open in uncertainty and nextActions.`,
      );
    }
    trace.turns += 1;
    input.budget.turns += 1;
    let raw = "";
    try {
      raw = await input.model.complete({ system: roleContract(input.role), messages, signal: input.budget.signal });
    } catch (error) {
      if (input.budget.signal?.aborted) {
        // Terminated while the model was answering: the call was dropped, which is a stop, not a model failure.
        trace.status = "stopped";
        trace.uncertainty = `Terminated by ${terminatedBy()} during turn ${trace.turns}; the model call in flight was dropped. Observations so far stay on the ledger.`;
        safeRecord(input, taskId, "agent.stop", trace.uncertainty);
        return trace;
      }
      trace.status = "failed";
      trace.error = error instanceof Error ? error.message : "Model request failed.";
      safeRecord(input, taskId, "agent.error", trace.error);
      return trace;
    }

    const parsed = parseAgentAction(raw);
    // The forced turn was the last one: a reply that is not a finish leaves nothing to continue with.
    if (forced && (("error" in parsed) || parsed.action !== "finish")) {
      trace.uncertainty = `Stopped because the turn budget was spent, and the final reply was not a finish object${"error" in parsed ? ` (${parsed.error})` : " (it asked for another tool call)"}. Observations so far stay on the ledger.`;
      safeRecord(input, taskId, "agent.turn", `Forced final turn did not finish. Raw: ${raw.replace(/\s+/g, " ").slice(0, 200)}`);
      break;
    }
    if ("error" in parsed) {
      messages.push({ role: "assistant", content: raw });
      tell(`${parsed.error} Reply with exactly one JSON object: either ${TOOL_SHAPE} or ${FINISH_SHAPE}`);
      safeRecord(input, taskId, "agent.turn", `${parsed.error} Raw: ${raw.replace(/\s+/g, " ").slice(0, 200)}`);
      continue;
    }

    if (parsed.action === "tool") {
      if (trace.toolCalls >= input.budget.maxToolCalls || input.budget.toolCalls >= input.budget.maxToolCalls) {
        messages.push({ role: "assistant", content: raw });
        tell(`Tool budget is spent. Finish now from the observations you already have, as one object in this shape: ${FINISH_SHAPE}`);
        safeRecord(input, taskId, "agent.turn", "Tool call refused because the budget is spent.");
        continue;
      }
      trace.toolCalls += 1;
      input.budget.toolCalls += 1;
      let outcome;
      try {
        outcome = await executeTool(input.store, input.investigationId, parsed, input.role, input.toolOptions, input.budget.signal);
      } catch (error) {
        // The ledger's own refusals are sentences for the agent; anything else is a fault, named so it reaches the record.
        outcome = { observation: error instanceof StoreError ? error.message : `Tool failed: ${error instanceof Error ? error.message : "unknown error"}.`, standing: "said" as const, step: null };
      }
      observed = true;
      // Only held material can ground a finding. A lead is kept apart so the trace can say a finding repeated one;
      // the tool's own sentences (no hits, a refusal) ground nothing and are not kept.
      if (outcome.standing === "held") groundingText += `\n${outcome.observation}`;
      else if (outcome.standing === "lead") leadText += `\n${outcome.observation}`;
      messages.push({ role: "assistant", content: raw });
      messages.push({ role: "user", content: `Tool observation from ${parsed.tool}:\n${outcome.observation}` });
      try {
        if (outcome.step) record(input, taskId, outcome.step.kind, outcome.step.summary);
        else record(input, taskId, "agent.tool", `${parsed.tool}: ${outcome.observation.slice(0, 240)}`);
      } catch (error) {
        return exhausted(trace, error);
      }
      continue;
    }

    return finish(input, trace, taskId, parsed, groundingText, leadText, forced ? "Finished on a forced final turn as the budget ran out." : null);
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
  groundingText: string,
  leadText: string,
  note: string | null,
): AgentTrace {
  let fromLeads = 0;
  trace.findings = parsed.findings.map((finding) => {
    if (finding.kind !== "retrieved") return finding;
    if (groundedIn(finding.text, groundingText)) return finding;
    // It repeats a web search lead: the page was never fetched, so nothing was retrieved.
    if (leadText && groundedIn(finding.text, leadText)) fromLeads += 1;
    return { ...finding, kind: "unverified" as const };
  });
  const leadNote =
    fromLeads > 0
      ? `${fromLeads} finding${fromLeads === 1 ? " repeats" : "s repeat"} a web search lead that was not fetched, and ${fromLeads === 1 ? "is" : "are"} recorded as unverified; fetch_url the page to preserve it.`
      : null;
  trace.uncertainty = [parsed.uncertainty, leadNote, note].filter((part): part is string => Boolean(part)).join(" ").trim();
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
