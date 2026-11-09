import { describe, expect, test } from "vitest";
import { parseAgentAction } from "../src/contract.js";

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
  });

  test("not JSON is an error", () => {
    expect(parseAgentAction("I will search now.")).toHaveProperty("error");
  });
});
