export type AgentRole = "planner" | "investigator" | "evidence" | "skeptic" | "source" | "adjudicator";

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

export type FinishAction = {
  action: "finish";
  tasks: { role: AgentRole; objective: string }[];
  findings: Finding[];
  uncertainty: string;
  nextActions: string[];
};

export type AgentAction = ToolAction | FinishAction;

const tools = new Set(["search", "read_artifact", "list_artifacts", "list_claims", "list_questions", "propose_hypothesis", "fetch_url"]);
const roles = new Set<AgentRole>(["planner", "investigator", "evidence", "skeptic", "source", "adjudicator"]);

export function roleContract(role: AgentRole): string {
  return [
    `You are the ${role} agent in RABBIT//HOLE.`,
    "You are not a narrator. You may only know what a tool observation just returned.",
    "Reply with one JSON object and no other text.",
    'To use a tool: {"action":"tool","tool":"search|read_artifact|list_artifacts|list_claims|list_questions|propose_hypothesis|fetch_url","input":{}}',
    'To stop: {"action":"finish","tasks":[{"role":"investigator","objective":"..."}],"findings":[{"text":"...","kind":"retrieved|inference|unverified","subjectId":null}],"uncertainty":"...","nextActions":["..."]}',
    "kind=retrieved is allowed only for text that appeared in a tool observation in this task.",
    "propose_hypothesis stores an inference. It does not create a source-backed claim and it does not assign an epistemic label.",
    "search input is {query}. read_artifact input is {artifactId}. list_artifacts input is {}. list_claims input is {status?}. list_questions input is {}. propose_hypothesis input is {text, subjectId, kind}. fetch_url input is {url} and preserves the snapshot as an artifact.",
    duty(role),
  ].join("\n");
}

function duty(role: AgentRole): string {
  switch (role) {
    case "planner":
      return "Break the objective into at most three tasks. Prefer the investigator. Do not investigate yourself. Finish immediately with tasks.";
    case "investigator":
      return "Follow the objective through the ledger. Search and read before you infer. Then finish with what the tools showed, what you infer, and what is still open.";
    case "evidence":
      return "State only what the held sources support. Search and read. Do not invent corroboration.";
    case "skeptic":
      return "Look for a simpler explanation and for disconfirming material. Do not adopt another agent's conclusion; you have not been shown one.";
    case "source":
      return "Examine anchors, repetition versus independent artifacts, and the citation statement already in the context. Do not claim a search you did not run.";
    case "adjudicator":
      return "You are shown the other agents' finished findings. Compare them. Do not smooth disagreement into certainty. Do not assign an epistemic label; the ledger does that.";
  }
}

export function parseAgentAction(raw: string): AgentAction | { error: string } {
  const trimmed = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return { error: "The model did not return JSON." };
  let value: unknown;
  try {
    value = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return { error: "The model returned malformed JSON." };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "The model returned a non-object." };
  const record = value as Record<string, unknown>;
  if (record["action"] === "tool") {
    const tool = record["tool"];
    if (typeof tool !== "string" || !tools.has(tool)) return { error: "Unknown tool." };
    const input = record["input"];
    return {
      action: "tool",
      tool: tool as ToolAction["tool"],
      input: input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {},
    };
  }
  if (record["action"] === "finish") {
    return {
      action: "finish",
      tasks: parseTasks(record["tasks"]),
      findings: parseFindings(record["findings"]),
      uncertainty: typeof record["uncertainty"] === "string" ? record["uncertainty"] : "",
      nextActions: stringList(record["nextActions"]),
    };
  }
  return { error: "The model action was neither tool nor finish." };
}

function parseTasks(value: unknown): { role: AgentRole; objective: string }[] {
  if (!Array.isArray(value)) return [];
  const tasks: { role: AgentRole; objective: string }[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const role = record["role"];
    const objective = record["objective"];
    if (typeof role !== "string" || !roles.has(role as AgentRole) || role === "planner") continue;
    if (typeof objective !== "string" || !objective.trim()) continue;
    tasks.push({ role: role as AgentRole, objective: objective.trim() });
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
