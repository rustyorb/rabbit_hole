export type AgentRole = "planner" | "investigator" | "evidence" | "skeptic" | "source" | "adjudicator";

/**
 * The structured output contract is a versioned artifact. Every agent step on the ledger carries the
 * version that produced it, so a prompt change and a model swap are both visible in the record and
 * the golden set (`evals.ts`) can be compared across versions. Bump when the role contract text, the
 * tool list, or the finish shape changes.
 */
export const CONTRACT_VERSION = "rh-agent-contract/3";

export type Finding = {
  text: string;
  kind: "retrieved" | "inference" | "unverified";
  subjectId: string | null;
};

export type ToolAction = {
  action: "tool";
  tool: "search" | "read_artifact" | "list_artifacts" | "list_claims" | "list_questions" | "propose_hypothesis" | "fetch_url";
  input: Record<string, unknown>;
};

export type PlannedTask = {
  role: AgentRole;
  objective: string;
  /** Explicit completion criterion: what evidence would mean this task is done. */
  done: string | null;
};

export type FinishAction = {
  action: "finish";
  tasks: PlannedTask[];
  findings: Finding[];
  uncertainty: string;
  nextActions: string[];
  /** Adjudicator only: pairs of claim ids that the briefs show to be in direct conflict. */
  contradictions: { claimId: string; otherClaimId: string }[];
};

export type AgentAction = ToolAction | FinishAction;

const tools = new Set(["search", "read_artifact", "list_artifacts", "list_claims", "list_questions", "propose_hypothesis", "fetch_url"]);
const roles = new Set<AgentRole>(["planner", "investigator", "evidence", "skeptic", "source", "adjudicator"]);

export function roleContract(role: AgentRole): string {
  return [
    `You are the ${role} agent in RABBIT//HOLE. Contract ${CONTRACT_VERSION}.`,
    "You are not a narrator. You may only know what a tool observation just returned.",
    "Reply with one JSON object and no other text.",
    'To use a tool: {"action":"tool","tool":"search|read_artifact|list_artifacts|list_claims|list_questions|propose_hypothesis|fetch_url","input":{}}',
    'To stop: {"action":"finish","tasks":[{"role":"investigator","objective":"...","done":"what evidence would complete this task"}],"findings":[{"text":"...","kind":"retrieved|inference|unverified","subjectId":null}],"uncertainty":"...","nextActions":["..."]}',
    "kind=retrieved is allowed only for text that appeared in a tool observation in this task.",
    "propose_hypothesis stores an inference. It does not create a source-backed claim and it does not assign an epistemic label.",
    "search input is {query}. read_artifact input is {artifactId}. list_artifacts input is {}. list_claims input is {status?}. list_questions input is {}. propose_hypothesis input is {text, subjectId, kind}. fetch_url input is {url} and preserves the snapshot as an artifact.",
    duty(role),
  ].join("\n");
}

function duty(role: AgentRole): string {
  switch (role) {
    case "planner":
      return "Break the objective into at most three evidence-seeking tasks, each with a done criterion naming the evidence that would complete it. Prefer the investigator. Do not investigate yourself. Finish immediately with tasks.";
    case "investigator":
      return "Follow the objective through the ledger. Search and read before you infer. Then finish with what the tools showed, what you infer, and what is still open.";
    case "evidence":
      return "State only what the held sources support. Search and read. Do not invent corroboration.";
    case "skeptic":
      return "Look for a simpler explanation and for disconfirming material. Do not adopt another agent's conclusion; you have not been shown one.";
    case "source":
      return "Examine anchors, repetition versus independent artifacts, and the citation statement already in the context. Do not claim a search you did not run.";
    case "adjudicator":
      return [
        "You are shown the other agents' finished findings. Compare them. Do not smooth disagreement into certainty. Do not assign an epistemic label; the ledger does that.",
        'If two claim ids in the briefs state incompatible things, include them in finish as "contradictions":[{"claimId":"...","otherClaimId":"..."}]. Only use claim ids that appear in the briefs.',
      ].join(" ");
  }
}

const finishWords = new Set(["finish", "finished", "done", "stop", "final", "complete", "answer"]);

/** Returns the first balanced top-level JSON object in the text, tolerating prose before or after it. */
function firstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

export function parseAgentAction(raw: string): AgentAction | { error: string } {
  const trimmed = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  const candidate = firstJsonObject(trimmed);
  if (!candidate) return { error: "The model did not return JSON." };
  let value: unknown;
  try {
    value = JSON.parse(candidate);
  } catch {
    try {
      value = JSON.parse(trimmed.slice(trimmed.indexOf("{"), trimmed.lastIndexOf("}") + 1));
    } catch {
      return { error: "The model returned malformed JSON." };
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "The model returned a non-object." };
  let record = value as Record<string, unknown>;
  // Some models wrap the reply: {"response": {...}} or {"output": {...}}.
  for (const wrapper of ["response", "output", "result"]) {
    const inner = record[wrapper];
    if (inner && typeof inner === "object" && !Array.isArray(inner) && Object.keys(record).length === 1) {
      record = inner as Record<string, unknown>;
    }
  }

  const actionWord = typeof record["action"] === "string" ? record["action"].trim().toLowerCase() : "";
  const toolWord = typeof record["tool"] === "string" ? record["tool"].trim().toLowerCase() : typeof record["name"] === "string" ? record["name"].trim().toLowerCase() : "";
  const toolName = tools.has(toolWord) ? toolWord : tools.has(actionWord) ? actionWord : "";

  if (actionWord === "tool" || actionWord === "call" || actionWord === "use_tool" || (toolName && !finishWords.has(actionWord))) {
    if (!toolName) return { error: `Unknown tool "${toolWord || actionWord}". Known tools: ${[...tools].join(", ")}.` };
    const input = record["input"] ?? record["arguments"] ?? record["args"] ?? record["parameters"];
    return {
      action: "tool",
      tool: toolName as ToolAction["tool"],
      input: input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {},
    };
  }
  if (finishWords.has(actionWord) || (!actionWord && ("findings" in record || "tasks" in record || "uncertainty" in record))) {
    return {
      action: "finish",
      tasks: parseTasks(record["tasks"]),
      findings: parseFindings(record["findings"]),
      uncertainty: typeof record["uncertainty"] === "string" ? record["uncertainty"] : "",
      nextActions: stringList(record["nextActions"] ?? record["next_actions"]),
      contradictions: parseContradictions(record["contradictions"]),
    };
  }
  return { error: `The model action "${actionWord || "(missing)"}" was neither a tool nor finish.` };
}

function parseContradictions(value: unknown): { claimId: string; otherClaimId: string }[] {
  if (!Array.isArray(value)) return [];
  const pairs: { claimId: string; otherClaimId: string }[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const claimId = record["claimId"] ?? record["claim_id"] ?? record["a"];
    const otherClaimId = record["otherClaimId"] ?? record["other_claim_id"] ?? record["b"];
    if (typeof claimId !== "string" || typeof otherClaimId !== "string" || claimId === otherClaimId) continue;
    pairs.push({ claimId, otherClaimId });
    if (pairs.length === 5) break;
  }
  return pairs;
}

function parseTasks(value: unknown): PlannedTask[] {
  if (!Array.isArray(value)) return [];
  const tasks: PlannedTask[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const role = record["role"];
    const objective = record["objective"];
    if (typeof role !== "string" || !roles.has(role as AgentRole) || role === "planner") continue;
    if (typeof objective !== "string" || !objective.trim()) continue;
    const done = record["done"] ?? record["completion"] ?? record["criterion"];
    tasks.push({ role: role as AgentRole, objective: objective.trim(), done: typeof done === "string" && done.trim() ? done.trim() : null });
    if (tasks.length === 3) break;
  }
  return tasks;
}

function parseFindings(value: unknown): Finding[] {
  if (!Array.isArray(value)) return [];
  const findings: Finding[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const text = record["text"];
    if (typeof text !== "string" || !text.trim()) continue;
    const kind = record["kind"];
    findings.push({
      text: text.trim(),
      kind: kind === "retrieved" || kind === "inference" ? kind : "unverified",
      subjectId: typeof record["subjectId"] === "string" ? record["subjectId"] : null,
    });
  }
  return findings;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 5);
}
