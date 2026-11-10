import { describe, expect, test } from "vitest";
import { CONTRACT_VERSION, FINISH_SHAPE, TOOL_NAMES, TOOL_SHAPE, parseAgentAction, roleContract } from "../src/contract.js";

describe("parseAgentAction dialects", () => {
  test("canonical tool call", () => {
    expect(parseAgentAction('{"action":"tool","tool":"search","input":{"query":"kite"}}')).toEqual({
      action: "tool",
      tool: "search",
      input: { query: "kite" },
    });
  });

  test("tool name placed in action (llama3.2 style)", () => {
    expect(parseAgentAction('{"action":"search","input":{"query":"kite"}}')).toEqual({
      action: "tool",
      tool: "search",
      input: { query: "kite" },
    });
  });

  test("tool field without action, arguments alias", () => {
    expect(parseAgentAction('{"tool":"read_artifact","arguments":{"artifactId":"a1"}}')).toEqual({
      action: "tool",
      tool: "read_artifact",
      input: { artifactId: "a1" },
    });
  });

  test("prose around the JSON and trailing text after it", () => {
    const raw = 'Sure, here is my move:\n```json\n{"action":"list_claims","input":{}}\n```\nLet me know.';
    expect(parseAgentAction(raw)).toEqual({ action: "tool", tool: "list_claims", input: {} });
  });

  test("finish synonyms and snake_case nextActions", () => {
    const parsed = parseAgentAction(
      '{"action":"done","findings":[{"text":"x","kind":"inference","subjectId":null}],"uncertainty":"u","next_actions":["a"]}',
    );
    expect(parsed).toMatchObject({ action: "finish", uncertainty: "u", nextActions: ["a"] });
  });

  test("findings without action means finish", () => {
    const parsed = parseAgentAction('{"findings":[{"text":"x","kind":"retrieved"}],"uncertainty":""}');
    expect(parsed).toMatchObject({ action: "finish", findings: [{ text: "x", kind: "retrieved", subjectId: null }] });
  });

  test("wrapped reply", () => {
    expect(parseAgentAction('{"response":{"action":"tool","tool":"list_questions","input":{}}}')).toEqual({
      action: "tool",
      tool: "list_questions",
      input: {},
    });
  });

  test("unknown tool is an error that names the tools", () => {
    const parsed = parseAgentAction('{"action":"tool","tool":"google","input":{}}');
    expect(parsed).toHaveProperty("error");
    expect((parsed as { error: string }).error).toContain("search");
    expect((parsed as { error: string }).error).toContain("web_search");
  });

  test("not JSON is an error", () => {
    expect(parseAgentAction("I will search now.")).toHaveProperty("error");
  });
});

/** Replies that real models gave on 2026-11-09 and that the parser used to throw away. */
describe("parseAgentAction, shapes seen from real models", () => {
  test("mistral-nemo: the tool's input as a bare string is its one required field", () => {
    // Before: input became {}, the tool said "No search ran. The tool input had no query.", and the model sent the same thing twice more.
    expect(parseAgentAction('{"action":"search","input":"Northline Instruments funding 1978"}')).toEqual({
      action: "tool",
      tool: "search",
      input: { query: "Northline Instruments funding 1978" },
    });
    expect(parseAgentAction('{"action":"tool","tool":"read_artifact","input":"Northline memo"}')).toMatchObject({ input: { artifactId: "Northline memo" } });
    expect(parseAgentAction('{"action":"list_artifacts"}')).toEqual({ action: "tool", tool: "list_artifacts", input: {} });
  });

  test("gemini-3.5-flash-lite: the tool's fields beside the tool name instead of under input", () => {
    expect(parseAgentAction('```json\n{"action":"tool","tool":"read_artifact","artifactId":"1066a01c-c2af-47df-9e83-9f800f6c2425"}\n```')).toEqual({
      action: "tool",
      tool: "read_artifact",
      input: { artifactId: "1066a01c-c2af-47df-9e83-9f800f6c2425" },
    });
    expect(parseAgentAction('```json\n{"action":"tool","tool":"search","query":"Northline Instruments funded 1978"}\n```')).toMatchObject({ tool: "search", input: { query: "Northline Instruments funded 1978" } });
  });

  test("mistral-nemo: a key written without quotes inside otherwise sound JSON", () => {
    const raw =
      '{"action":"finish","tasks":[],"findings":[{"text":"Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.",kind:"retrieved","subjectId":"6431df94-1c40-4ee4-acb3-3e6c4a062bf9"}],"uncertainty":"","nextActions":[],}';
    expect(parseAgentAction(raw)).toMatchObject({
      action: "finish",
      findings: [{ text: "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.", kind: "retrieved", subjectId: "6431df94-1c40-4ee4-acb3-3e6c4a062bf9" }],
    });
  });

  test("the repair touches the structure only: a value that looks like a bare key is left as the model wrote it", () => {
    const parsed = parseAgentAction('{"action":"finish","findings":[{"text":"The memo reads {draft, kind: internal, final: no}.","kind":"inference"}],"uncertainty":"a, b: c,",}');
    expect(parsed).toMatchObject({ findings: [{ text: "The memo reads {draft, kind: internal, final: no}." }], uncertainty: "a, b: c," });
  });

  test("mistral-nemo: a done criterion wrapped in a list of {text} is still the criterion", () => {
    // Before: done was not a string, so the task was recorded with no completion criterion and plan_contract failed.
    const raw = JSON.stringify({
      action: "finish",
      tasks: [
        {
          role: "investigator",
          objective: "Establish who shipped the Kite-4 relay, to whom, and when.",
          done: [{ text: "A source-backed claim confirming the shipper (e.g., Northline Instruments) of the Kite-4 relay, the recipient (e.g., Harbor Station), and the exact date (e.g., 12 March 1978).", kind: "retrieved" }],
        },
      ],
      findings: [],
      uncertainty: "Low.",
      nextActions: [],
    });
    expect(parseAgentAction(raw)).toMatchObject({
      tasks: [{ role: "investigator", done: "A source-backed claim confirming the shipper (e.g., Northline Instruments) of the Kite-4 relay, the recipient (e.g., Harbor Station), and the exact date (e.g., 12 March 1978)." }],
    });
    expect(parseAgentAction('{"action":"finish","tasks":[{"role":"investigator","objective":"x","done":false}]}')).toMatchObject({ tasks: [{ done: null }] });
  });

  test("gpt-5-nano on its forced final turn: observations, inferences and open items as keys is a finish in other words", () => {
    // Before: "neither a tool nor finish", and because it was the lane's last turn the source agent was recorded as stopped with no findings.
    const raw = JSON.stringify({
      observations: ["Artifact 67505bde-a590-411b-abcb-95bd27f5556b (Northline memo) states that Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978."],
      inferences: [
        {
          id: "f522da69-0915-4d45-bf32-fe61d2b88f1e",
          text: "The Northline memo's statement supports the claim that the Kite-4 relay was shipped on 12 March 1978.",
          subjectId: "44b9195d-1f4f-41ce-b0bb-9284b43a01de",
          kind: "inference",
        },
      ],
      open_items: [
        "Corroboration needed: Harbor Station receipt/log on 14 March 1978 or other documents to confirm the shipment date beyond a single source.",
        "Seek additional artifacts or anchors to confirm chronology and strengthen the evidentiary basis.",
      ],
      notes: "Two artifacts referenced in context; no circularity detected among them.",
    });
    expect(parseAgentAction(raw)).toEqual({
      action: "finish",
      tasks: [],
      findings: [
        { text: "Artifact 67505bde-a590-411b-abcb-95bd27f5556b (Northline memo) states that Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.", kind: "retrieved", subjectId: null },
        { text: "The Northline memo's statement supports the claim that the Kite-4 relay was shipped on 12 March 1978.", kind: "inference", subjectId: "44b9195d-1f4f-41ce-b0bb-9284b43a01de" },
      ],
      uncertainty: "Two artifacts referenced in context; no circularity detected among them.",
      nextActions: [
        "Corroboration needed: Harbor Station receipt/log on 14 March 1978 or other documents to confirm the shipment date beyond a single source.",
        "Seek additional artifacts or anchors to confirm chronology and strengthen the evidentiary basis.",
      ],
      contradictions: [],
    });
  });

  test("gemini-3.5-flash-lite at a 40-token cap: a reply cut off inside its object is reported as cut off, not as missing JSON", () => {
    const raw = '```json\n{\n  "action": "finish",\n  "findings": [\n    {\n      "text": "Carol lives in the green house",\n      ';
    const parsed = parseAgentAction(raw) as { error: string };
    expect(parsed.error).toContain("was cut off before its JSON object closed");
    expect(parsed.error).toContain("shorter JSON object");
  });
});

describe("role contract", () => {
  test("version 4 lists web_search and says what a lead is; the two reply shapes are the ones every reminder quotes", () => {
    expect(CONTRACT_VERSION).toBe("rh-agent-contract/4");
    expect(TOOL_NAMES).toContain("web_search");
    const contract = roleContract("investigator");
    expect(contract).toContain(`To use a tool: ${TOOL_SHAPE}`);
    expect(contract).toContain(`To stop: ${FINISH_SHAPE}`);
    expect(TOOL_SHAPE).toContain("fetch_url|web_search");
    expect(contract).toContain("A lead is not preserved and is not evidence. Never report a lead or its snippet as kind=retrieved.");
    expect(contract).toContain("To use a lead, fetch_url its URL");
    expect(parseAgentAction('{"action":"tool","tool":"web_search","input":{"query":"Kite-4 relay"}}')).toEqual({ action: "tool", tool: "web_search", input: { query: "Kite-4 relay" } });
  });
});
