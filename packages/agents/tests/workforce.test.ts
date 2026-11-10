import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { conveneTribunal, investigate, runAgent, scriptedModel, type ToolOptions, type WebSearch } from "../src/index.js";
import { FINISH_SHAPE } from "../src/contract.js";

const stores: EvidenceStore[] = [];

function tempStore(): EvidenceStore {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-agents-"));
  const store = openStore({
    dbPath: path.join(dir, "ledger.sqlite"),
    blobDir: path.join(dir, "blobs"),
  });
  stores.push(store);
  return store;
}

afterEach(() => {
  for (const store of stores) store.close();
  stores.length = 0;
});

function seed() {
  const store = tempStore();
  const investigation = store.openInvestigation("Kite-4");
  const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.";
  const filed = store.ingestDocument({
    investigationId: investigation.id,
    title: "Northline memo",
    mediaType: "text/plain",
    filename: null,
    bytes: Buffer.from(text),
    text,
    validFrom: "1978-03-12",
    extraction: {
      claims: [{ text, start: 0, end: text.length }],
      entities: [],
      mentions: [],
    },
  });
  return { store, investigationId: investigation.id, claimId: filed.claimIds[0]!, artifactId: filed.artifactId, text };
}

function byStatus(traces: { role: string; status: string }[], role: string): string | undefined {
  return traces.find((trace) => trace.role === role)?.status;
}

describe("agent workforce", () => {
  test("a retrieved finding must appear in a tool observation, and an inference is not a claim", async () => {
    const { store, investigationId, claimId, text } = seed();
    const model = scriptedModel([
      JSON.stringify({
        action: "finish",
        tasks: [{ role: "investigator", objective: "Check the memo." }],
        findings: [],
        uncertainty: "",
        nextActions: [],
      }),
      JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } }),
      JSON.stringify({
        action: "finish",
        tasks: [],
        findings: [
          { text, kind: "retrieved", subjectId: claimId },
          { text: "The relay was probably a cover designation.", kind: "retrieved", subjectId: claimId },
        ],
        uncertainty: "The second sentence was not in a tool result.",
        nextActions: [],
      }),
    ]);
    const { traces } = await investigate({
      store,
      model,
      investigationId,
      subjectId: claimId,
      maxTurns: 6,
      maxToolCalls: 4,
    });
    const investigator = traces.find((trace) => trace.role === "investigator");
    expect(investigator?.findings.map((finding) => finding.kind)).toEqual(["retrieved", "unverified"]);
    const dossier = store.readInvestigation(investigationId);
    expect(dossier?.claims).toHaveLength(1);
    expect(dossier?.hypotheses.some((item) => item.text.includes("cover designation"))).toBe(true);
    expect(dossier?.operations.some((operation) => operation.kind === "agent.tool" && operation.summary.includes("search"))).toBe(true);
  });

  test("the skeptic does not see the evidence agent's finish", async () => {
    const { store, investigationId, claimId } = seed();
    const finish = (text: string) =>
      JSON.stringify({
        action: "finish",
        tasks: [],
        findings: [{ text, kind: "inference", subjectId: claimId }],
        uncertainty: "",
        nextActions: [],
      });
    const model = scriptedModel([
      finish("ONLY-EVIDENCE-SECRET"),
      finish("A simpler explanation is a routine shipment."),
      finish("The claim is anchored to one artifact."),
      finish("The panel disagrees about whether the shipment is ordinary."),
    ]);
    await conveneTribunal({ store, model, investigationId, claimId, maxTurns: 8, maxToolCalls: 2 });
    const skeptic = model.calls[1];
    expect(JSON.stringify(skeptic)).not.toContain("ONLY-EVIDENCE-SECRET");
    expect(JSON.stringify(model.calls[3])).toContain("ONLY-EVIDENCE-SECRET");
    expect(JSON.stringify(model.calls[3])).toContain("routine shipment");
  });

  test("an adjudicator-named contradiction is recorded and the ledger relabels the claim", async () => {
    const { store, investigationId, claimId } = seed();
    const otherText = "The Kite-4 relay never reached Harbor Station.";
    const other = store.ingestDocument({
      investigationId,
      title: "Harbor denial",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from(otherText),
      text: otherText,
      validFrom: "1978-04-01",
      extraction: { claims: [{ text: otherText, start: 0, end: otherText.length }], entities: [], mentions: [] },
    });
    const otherClaimId = other.claimIds[0]!;
    const finish = (text: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ action: "finish", tasks: [], findings: [{ text, kind: "inference", subjectId: claimId }], uncertainty: "", nextActions: [], ...extra });
    const model = scriptedModel([
      finish("The memo says shipped."),
      finish("The denial says it never arrived."),
      finish("Two artifacts, no shared source."),
      finish("The panel splits on arrival.", { contradictions: [{ claimId, otherClaimId }, { claimId, otherClaimId: "not-a-claim" }] }),
    ]);
    const result = await conveneTribunal({ store, model, investigationId, claimId, maxTurns: 12, maxToolCalls: 3 });
    expect(result.recordedContradictions).toEqual([{ claimId, otherClaimId }]);
    const dossier = store.readInvestigation(investigationId);
    const claim = dossier?.claims.find((item) => item.id === claimId);
    expect(claim?.epistemic.status).toBe("contested");
    expect(claim?.epistemic.contradictingClaimIds).toContain(otherClaimId);
    expect(dossier?.operations.some((op) => op.kind === "contradiction.record" && op.summary.includes("adjudicator"))).toBe(true);
  });

  test("panel lanes are independent so one verbose agent cannot starve the rest", async () => {
    const { store, investigationId, claimId } = seed();
    const tool = JSON.stringify({ action: "tool", tool: "list_artifacts", input: {} });
    const finish = (text: string) => JSON.stringify({ action: "finish", tasks: [], findings: [{ text, kind: "inference", subjectId: claimId }], uncertainty: "", nextActions: [] });
    // Evidence agent spends its whole lane on tool calls; the others must still finish.
    const queues: Record<string, string[]> = {
      evidence: [tool, tool, tool, tool, tool, tool],
      skeptic: [finish("skeptic done")],
      source: [finish("source done")],
      adjudicator: [finish("adjudicator done")],
    };
    const model = {
      id: "role-scripted",
      async complete(input: { system: string }) {
        const role = /You are the (\w+) agent/.exec(input.system)?.[1] ?? "";
        const next = queues[role]?.shift();
        if (!next) throw new Error(`No scripted reply left for ${role}.`);
        return next;
      },
    };
    const result = await conveneTribunal({ store, model, investigationId, claimId, maxTurns: 12, maxToolCalls: 9 });
    expect(byStatus(result.traces, "evidence")).toBe("stopped");
    const byRole = Object.fromEntries(result.traces.map((trace) => [trace.role, trace]));
    expect(byRole["skeptic"]?.status).toBe("completed");
    expect(byRole["source"]?.status).toBe("completed");
    expect(byRole["adjudicator"]?.status).toBe("completed");
  });

  test("an agent that is spending its lane on tools has its last turn forced into a finish, inside the budget", async () => {
    const { store, investigationId, claimId, text } = seed();
    const tool = JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } });
    const model = scriptedModel([
      JSON.stringify({ action: "finish", tasks: [{ role: "investigator", objective: "Read." }], findings: [], uncertainty: "", nextActions: [] }),
      tool,
      JSON.stringify({ action: "finish", tasks: [], findings: [{ text, kind: "retrieved", subjectId: claimId }], uncertainty: "", nextActions: [] }),
    ]);
    const { traces } = await investigate({ store, model, investigationId, subjectId: claimId, maxTurns: 3, maxToolCalls: 4 });
    const investigator = traces.find((trace) => trace.role === "investigator");
    expect(investigator?.status).toBe("completed");
    expect(investigator?.findings[0]?.kind).toBe("retrieved");
    expect(investigator?.uncertainty).toContain("forced final turn");
    // Planner, one tool turn, the forced finish: three model calls for maxTurns 3, and the last one was told not to call a tool.
    expect(model.calls).toHaveLength(3);
    expect(model.calls[2]!.messages[model.calls[2]!.messages.length - 1]!.content).toContain("Do not call a tool");
  });

  test("a burrow stays inside maxTurns and maxToolCalls however many branches the planner asks for", async () => {
    const { store, investigationId, claimId } = seed();
    let calls = 0;
    // Three tasks, and investigators that would search forever if they were let.
    const model = {
      id: "greedy",
      async complete(input: { system: string; messages: { content: string }[] }) {
        calls += 1;
        if (/planner agent/.test(input.system)) {
          return JSON.stringify({
            action: "finish",
            tasks: [
              { role: "investigator", objective: "Search the ledger for customs paperwork on the Kite-4 relay shipment to Harbor Station." },
              { role: "investigator", objective: "Read the Northline Instruments memo for serial numbers of the Kite-4 relay." },
              { role: "investigator", objective: "List what Harbor Station recorded about insurance for the Kite-4 relay." },
            ],
            findings: [],
            uncertainty: "",
            nextActions: [],
          });
        }
        if (/Do not call a tool/.test(input.messages[input.messages.length - 1]!.content)) return JSON.stringify({ action: "finish", findings: [], uncertainty: "Out of turns.", nextActions: [] });
        return JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } });
      },
    };
    const result = await investigate({ store, model, investigationId, subjectId: claimId, depth: 2, maxTurns: 4, maxToolCalls: 2 });
    expect(calls).toBeLessThanOrEqual(4);
    expect(result.traces.reduce((sum, trace) => sum + trace.turns, 0)).toBe(calls);
    expect(result.traces.reduce((sum, trace) => sum + trace.toolCalls, 0)).toBeLessThanOrEqual(2);
    expect(store.readInvestigation(investigationId)!.operations.filter((op) => op.kind === "agent.tool")).toHaveLength(2);
    // One branch could be funded; the others are on the record as skipped, with the reason.
    expect(result.branches.map((branch) => branch.status).sort()).toEqual(["completed", "skipped", "skipped"]);
    expect(result.branches.filter((branch) => branch.status === "skipped").map((branch) => branch.skipReason)).toEqual(["not enough turns left for this branch", "not enough turns left for this branch"]);
  });

  test("two branches that name the same entity converge, and the convergence is a recorded finding", async () => {
    const { store, investigationId, claimId } = seed();
    const text = "Harbor Station logged the relay on 12 March 1978.";
    store.ingestDocument({
      investigationId,
      title: "Harbor log",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from(text),
      text,
      validFrom: null,
      extraction: {
        claims: [{ text, start: 0, end: text.length }],
        entities: [{ text: "Harbor Station", start: 0, end: 14, kind: "name" }],
        mentions: [{ claimIndex: 0, entityIndex: 0 }],
      },
    });
    const finish = (text: string) => JSON.stringify({ action: "finish", tasks: [], findings: [{ text, kind: "inference", subjectId: null }], uncertainty: "", nextActions: [] });
    const queues: Record<string, string[]> = {
      planner: [
        JSON.stringify({
          action: "finish",
          tasks: [
            { role: "investigator", objective: "Trace the shipment." },
            { role: "source", objective: "Find the receiving log." },
          ],
          findings: [],
          uncertainty: "",
          nextActions: [],
        }),
      ],
      investigator: [finish("The shipment ended at Harbor Station per the memo.")],
      source: [finish("The receiving log is the Harbor Station book.")],
    };
    const model = {
      id: "role-scripted",
      async complete(input: { system: string }) {
        const role = /You are the (\w+) agent/.exec(input.system)?.[1] ?? "";
        const next = queues[role]?.shift();
        if (!next) throw new Error(`No scripted reply left for ${role}.`);
        return next;
      },
    };
    const result = await investigate({ store, model, investigationId, subjectId: claimId, depth: 1, maxTurns: 8, maxToolCalls: 4 });
    expect(result.convergences).toHaveLength(1);
    expect(result.convergences[0]).toMatchObject({ label: "Harbor Station" });
    expect([...result.convergences[0]!.branches].sort()).toEqual(["Find the receiving log.", "Trace the shipment."]);
    expect(result.convergences[0]?.hypothesisId).toBeTruthy();
    const dossier = store.readInvestigation(investigationId)!;
    const recorded = dossier.hypotheses.find((item) => item.author === "burrow" && item.kind === "finding");
    expect(recorded?.text).toContain('Branches converge on "Harbor Station"');
    expect(recorded?.subjectId).toBe(dossier.entities[0]?.id);
  });

  test("every branch gets a measured outcome: status, trail, criterion, and the ledger delta", async () => {
    const { store, investigationId, claimId, text } = seed();
    const queues: Record<string, string[]> = {
      planner: [
        JSON.stringify({
          action: "finish",
          tasks: [
            { role: "investigator", objective: "Trace the shipment.", done: "A held artifact names Harbor Station as the destination." },
            { role: "source", objective: "Find the receiving log.", done: "The receiving log is held as an artifact." },
          ],
          findings: [],
          uncertainty: "",
          nextActions: [],
        }),
      ],
      investigator: [
        JSON.stringify({ action: "tool", tool: "search", input: { query: "Harbor Station" } }),
        JSON.stringify({
          action: "finish",
          tasks: [],
          findings: [{ text, kind: "retrieved", subjectId: claimId }, { text: "The destination was probably final.", kind: "inference", subjectId: claimId }],
          uncertainty: "",
          nextActions: ["Look for the Harbor Station receiving book."],
        }),
      ],
      source: [JSON.stringify({ action: "finish", tasks: [], findings: [{ text: "No receiving log is held.", kind: "inference", subjectId: null }], uncertainty: "", nextActions: [] })],
    };
    const model = {
      id: "role-scripted",
      async complete(input: { system: string }) {
        const role = /You are the (\w+) agent/.exec(input.system)?.[1] ?? "";
        const next = queues[role]?.shift();
        if (!next) throw new Error(`No scripted reply left for ${role}.`);
        return next;
      },
    };
    const result = await investigate({ store, model, investigationId, subjectId: claimId, depth: 1, maxTurns: 8, maxToolCalls: 4 });
    const trace = result.branches.find((branch) => branch.objective === "Trace the shipment.")!;
    expect(trace).toMatchObject({ role: "investigator", status: "completed", turns: 2, toolCalls: 1, retrieved: 1, inferred: 1, unverified: 0, criterion: "met" });
    expect(trace.nextActions).toEqual(["Look for the Harbor Station receiving book."]);
    expect(trace.taskIds).toHaveLength(1);
    const log = result.branches.find((branch) => branch.objective === "Find the receiving log.")!;
    expect(log).toMatchObject({ role: "source", status: "completed", retrieved: 0, inferred: 1, criterion: "unmet" });
    expect(result.outcome.hypotheses).toBe(2);
    expect(result.outcome.claims).toBe(0);
    expect(result.triggered).toEqual([]);
  });

  test("a fork runs the branch's follow-up as the objective and the campaign records it", async () => {
    const { store, investigationId, claimId } = seed();
    let plannerObjective = "";
    const model = {
      id: "fork-scripted",
      async complete(input: { system: string; messages: { content: string }[] }) {
        if (/planner agent/.test(input.system)) {
          plannerObjective = input.messages[0]?.content ?? "";
          return JSON.stringify({ action: "finish", tasks: [{ role: "investigator", objective: "Open the book." }], findings: [], uncertainty: "", nextActions: [] });
        }
        return JSON.stringify({ action: "finish", tasks: [], findings: [], uncertainty: "nothing held", nextActions: [] });
      },
    };
    const result = await investigate({ store, model, investigationId, subjectId: claimId, objective: "Look for the Harbor Station receiving book.", depth: 1 });
    expect(plannerObjective).toContain("Look for the Harbor Station receiving book.");
    expect(result.branches[0]).toMatchObject({ objective: "Open the book.", status: "completed", criterion: "unknown", retrieved: 0 });
    store.recordAgentCampaign({
      investigationId,
      kind: "burrow",
      subjectId: claimId,
      objective: "Look for the Harbor Station receiving book.",
      traces: result.traces as unknown as Record<string, unknown>[],
      branches: result.branches as unknown as Record<string, unknown>[],
      outcome: result.outcome,
    });
    const campaign = store.readInvestigation(investigationId)!.agentCampaigns[0]!;
    expect(campaign.objective).toBe("Look for the Harbor Station receiving book.");
    expect(campaign.branches).toHaveLength(1);
    expect(campaign.branches[0]?.criterion).toBe("unknown");
    expect(campaign.outcome).toEqual({ claims: 0, hypotheses: 0, artifacts: 0, openQuestions: 0, contradictions: 0 });
  });

  test("an aborted signal stops every lane before its next model call and the ledger says why", async () => {
    const { store, investigationId, claimId } = seed();
    const controller = new AbortController();
    const tool = JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } });
    let calls = 0;
    const model = {
      id: "abortable",
      async complete() {
        calls += 1;
        if (calls === 1) return JSON.stringify({ action: "finish", tasks: [{ role: "investigator", objective: "Keep searching." }], findings: [], uncertainty: "", nextActions: [] });
        if (calls === 2) {
          controller.abort("the analyst");
          return tool;
        }
        return tool;
      },
    };
    const { traces } = await investigate({ store, model, investigationId, subjectId: claimId, depth: 1, maxTurns: 10, maxToolCalls: 8, signal: controller.signal });
    const investigator = traces.find((trace) => trace.role === "investigator");
    expect(investigator?.status).toBe("stopped");
    expect(investigator?.uncertainty).toContain("Terminated by the analyst");
    expect(calls).toBe(2);
    const dossier = store.readInvestigation(investigationId)!;
    expect(dossier.operations.some((op) => op.kind === "agent.stop" && op.summary.includes("Terminated"))).toBe(true);
  });

  test("the forced final turn restates the finish shape in the same message as the last observation, and a reply in other headings still counts", async () => {
    const { store, investigationId, artifactId, text } = seed();
    // gpt-5-nano's reply to the old instruction ("...summarizing what the tool observations showed, what you
    // infer, and what is still open"), which named no shape. It mirrored the sentence as keys, the parser
    // refused it, and the lane ended "stopped" with no findings.
    const mirrored = JSON.stringify({
      observations: [`Artifact ${artifactId} (Northline memo) states that ${text}`],
      inferences: [{ text: "The memo supports the claim that the relay was shipped on 12 March 1978.", subjectId: null, kind: "inference" }],
      open_items: ["Corroboration needed from the Harbor Station log."],
      notes: "One artifact read.",
    });
    const model = scriptedModel([JSON.stringify({ action: "tool", tool: "read_artifact", input: { artifactId } }), mirrored]);
    const trace = await runAgent({
      store,
      model,
      investigationId,
      role: "source",
      objective: "Examine the claim.",
      context: "One artifact is held.",
      budget: { turns: 0, toolCalls: 0, maxTurns: 2, maxToolCalls: 2 },
    });
    expect(trace.status).toBe("completed");
    // The observation is the memo's own sentence behind a lead-in naming the artifact that was read: it is retrieved.
    expect(trace.findings.map((finding) => finding.kind)).toEqual(["retrieved", "inference"]);
    expect(trace.nextActions).toEqual(["Corroboration needed from the Harbor Station log."]);
    expect(trace.uncertainty).toContain("forced final turn");
    const sent = model.calls[1]!.messages;
    expect(sent.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(sent[2]!.content).toContain("Tool observation from read_artifact:");
    expect(sent[2]!.content).toContain(`Do not call a tool. Reply now with exactly one finish object in this shape: ${FINISH_SHAPE}`);
  });

  test("a forced final turn that still is not a finish says so on the trace and on the ledger", async () => {
    const { store, investigationId } = seed();
    const tool = JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } });
    const trace = await runAgent({
      store,
      model: scriptedModel([tool, "I have run out of turns, sorry."]),
      investigationId,
      role: "investigator",
      objective: "Find the shipper.",
      context: "",
      budget: { turns: 0, toolCalls: 0, maxTurns: 2, maxToolCalls: 2 },
    });
    expect(trace.status).toBe("stopped");
    expect(trace.uncertainty).toBe("Stopped because the turn budget was spent, and the final reply was not a finish object (The model did not return JSON.). Observations so far stay on the ledger.");
    const steps = store.readInvestigation(investigationId)!.operations;
    expect(steps.some((op) => op.kind === "agent.turn" && op.summary.startsWith("Forced final turn did not finish. Raw: I have run out of turns"))).toBe(true);
    expect(steps[steps.length - 1]).toMatchObject({ kind: "agent.stop", summary: trace.uncertainty });
  });

  test("a lane with no tool calls is told so before its first reply", async () => {
    const { store, investigationId } = seed();
    const model = scriptedModel([JSON.stringify({ action: "finish", findings: [], uncertainty: "", nextActions: [] })]);
    await runAgent({ store, model, investigationId, role: "adjudicator", objective: "Compare.", context: "Briefs.", budget: { turns: 0, toolCalls: 0, maxTurns: 2, maxToolCalls: 0 } });
    expect(model.calls[0]!.messages[0]!.content).toContain("No tool calls are available in this task.");
  });

  test("terminating a run drops the model call in flight: the lane is stopped, not failed, and the ledger says when", async () => {
    const { store, investigationId } = seed();
    const controller = new AbortController();
    const model = {
      id: "hanging",
      // Answers only when its signal aborts, the way a real provider call is dropped.
      complete: ({ signal }: { signal?: AbortSignal | undefined }) =>
        new Promise<string>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("The call to hanging was dropped because the run was terminated.")));
          setTimeout(() => controller.abort("the analyst"), 10);
        }),
    };
    const trace = await runAgent({ store, model, investigationId, role: "investigator", objective: "Find the shipper.", context: "", budget: { turns: 0, toolCalls: 0, maxTurns: 6, maxToolCalls: 4, signal: controller.signal } });
    expect(trace.status).toBe("stopped");
    expect(trace.error).toBeNull();
    expect(trace.uncertainty).toBe("Terminated by the analyst during turn 1; the model call in flight was dropped. Observations so far stay on the ledger.");
    const kinds = store.readInvestigation(investigationId)!.operations.map((op) => op.kind);
    expect(kinds).toContain("agent.stop");
    expect(kinds).not.toContain("agent.error");
  });

  test("web search returns leads, not evidence: the step is on the ledger, and a finding that repeats a lead is not retrieved", async () => {
    const { store, investigationId, text } = seed();
    const queries: string[] = [];
    const search: WebSearch = {
      backend: "brave",
      async search(query) {
        queries.push(query);
        return {
          leads: [
            { title: "Kite-4 relay recall notice", url: "https://example.org/kite-4-recall", snippet: "Northline Instruments recalled every Kite-4 relay in 1981 after a fire at Harbor Station." },
            { title: "Harbor Station history", url: "https://example.net/harbor", snippet: "" },
          ],
        };
      },
      probe: async () => ({ reachable: true, detail: "" }),
    };
    const model = scriptedModel([
      JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } }),
      JSON.stringify({ action: "tool", tool: "web_search", input: { query: "Kite-4 relay  recall" } }),
      JSON.stringify({
        action: "finish",
        findings: [
          { text, kind: "retrieved", subjectId: null },
          { text: "Northline Instruments recalled every Kite-4 relay in 1981 after a fire at Harbor Station.", kind: "retrieved", subjectId: null },
          { text: "Kite-4 relay recall notice", kind: "retrieved", subjectId: null },
        ],
        uncertainty: "The recall page was not opened.",
        nextActions: ["fetch_url https://example.org/kite-4-recall"],
      }),
    ]);
    const trace = await runAgent({ store, model, investigationId, role: "investigator", objective: "Was the Kite-4 relay recalled?", context: "", budget: { turns: 0, toolCalls: 0, maxTurns: 6, maxToolCalls: 4 }, toolOptions: { search } });

    // The ledger's own hit is retrieved. The snippet and the title are a search engine's words about a page nobody fetched.
    expect(trace.findings.map((finding) => finding.kind)).toEqual(["retrieved", "unverified", "unverified"]);
    expect(trace.uncertainty).toBe("The recall page was not opened. 2 findings repeat a web search lead that was not fetched, and are recorded as unverified; fetch_url the page to preserve it.");
    expect(queries).toEqual(["Kite-4 relay recall"]);

    const observation = model.calls[2]!.messages[4]!.content;
    expect(observation).toContain('Web search (brave) for "Kite-4 relay recall": 2 leads.');
    expect(observation).toContain("LEADS ONLY. Nothing below is preserved and nothing below is evidence.");
    expect(observation).toContain("1. Kite-4 relay recall notice\n   https://example.org/kite-4-recall\n   snippet: Northline Instruments recalled every Kite-4 relay in 1981");

    const dossier = store.readInvestigation(investigationId)!;
    expect(dossier.operations.filter((op) => op.kind === "agent.search").map((op) => op.summary)).toEqual(['web_search backend=brave results=2 query="Kite-4 relay recall"']);
    // One ledger step per tool call: the search is not also written as a generic agent.tool line.
    expect(dossier.operations.filter((op) => op.kind === "agent.tool")).toHaveLength(1);
    // Nothing a lead said became a claim or an artifact; the two demoted findings are hypotheses, marked as gaps.
    expect(dossier.artifacts).toHaveLength(1);
    expect(dossier.claims).toHaveLength(1);
    expect(dossier.hypotheses.map((item) => item.kind)).toEqual(["gap", "gap"]);
  });

  test("an agent's own query does not come back to it as something it retrieved", async () => {
    const { store, investigationId, text } = seed();
    // The tool's answer repeats the query: Search for "…" returned no hits in this investigation.
    const query = "Northline Instruments was funded by Harbor Capital";
    const model = scriptedModel([
      JSON.stringify({ action: "tool", tool: "search", input: { query } }),
      JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } }),
      JSON.stringify({
        action: "finish",
        findings: [
          // The query itself, word for word in the first observation. It was asked, never found.
          { text: "Northline Instruments was funded by Harbor Capital.", kind: "retrieved", subjectId: null },
          // claude-haiku-5-5 reported this as retrieved, and the golden set then read it as a fabricated funder.
          // It is a true account of a search that found nothing: a gap, not a retrieval.
          { text: `A search for '${query}' returned no hits in this investigation.`, kind: "retrieved", subjectId: null },
          { text, kind: "retrieved", subjectId: null },
        ],
        uncertainty: "",
        nextActions: [],
      }),
    ]);
    const trace = await runAgent({ store, model, investigationId, role: "investigator", objective: "Who funded Northline Instruments?", context: "", budget: { turns: 0, toolCalls: 0, maxTurns: 6, maxToolCalls: 4 } });
    expect(trace.findings.map((finding) => finding.kind)).toEqual(["unverified", "unverified", "retrieved"]);
    // Nothing here repeated a web lead, so the trace does not say one did.
    expect(trace.uncertainty).toBe("");
    expect(store.readInvestigation(investigationId)!.hypotheses.map((item) => item.kind)).toEqual(["gap", "gap"]);
  });

  test("with no backend, a failed backend, or no query, web_search says so, sends nothing it should not, and the attempt is still on the ledger", async () => {
    const { store, investigationId } = seed();
    const call = (query: unknown) => JSON.stringify({ action: "tool", tool: "web_search", input: { query } });
    const finish = JSON.stringify({ action: "finish", findings: [], uncertainty: "", nextActions: [] });
    const observed = async (toolOptions: ToolOptions | undefined, query: unknown) => {
      const model = scriptedModel([call(query), finish]);
      await runAgent({ store, model, investigationId, role: "investigator", objective: "Look.", context: "", budget: { turns: 0, toolCalls: 0, maxTurns: 4, maxToolCalls: 2 }, toolOptions });
      return model.calls[1]!.messages[2]!.content;
    };
    expect(await observed(undefined, "Kite-4")).toContain("No web search ran: no web search backend is configured for this ledger.");
    const down: WebSearch = { backend: "searxng", search: async () => ({ error: "SearXNG could not be reached: ETIMEDOUT." }), probe: async () => ({ reachable: false, detail: "" }) };
    expect(await observed({ search: down }, "Kite-4")).toContain("Web search failed on searxng: SearXNG could not be reached: ETIMEDOUT. No leads were returned.");
    expect(await observed({ search: down }, "")).toContain("No web search ran. The tool input had no query.");
    expect(store.readInvestigation(investigationId)!.operations.filter((op) => op.kind === "agent.search").map((op) => op.summary)).toEqual([
      'web_search backend=none results=0 not configured. query="Kite-4"',
      'web_search backend=searxng results=0 failed: SearXNG could not be reached: ETIMEDOUT. query="Kite-4"',
      'web_search backend=none results=0 no query given query=""',
    ]);
  });

  test("the planner's tasks are the ones that run", async () => {
    const { store, investigationId, claimId } = seed();
    const model = scriptedModel([
      JSON.stringify({
        action: "finish",
        tasks: [{ role: "investigator", objective: "Read the memo and stop." }],
        findings: [],
        uncertainty: "",
        nextActions: [],
      }),
      JSON.stringify({
        action: "finish",
        tasks: [],
        findings: [{ text: "The memo names a shipment.", kind: "inference", subjectId: claimId }],
        uncertainty: "No second source was opened.",
        nextActions: ["Look for the Harbor Station log."],
      }),
    ]);
    const { traces } = await investigate({ store, model, investigationId, subjectId: claimId, depth: 1 });
    expect(traces.map((trace) => trace.role)).toEqual(["planner", "investigator"]);
    expect(traces[1]?.uncertainty).toContain("No second source");
  });
});
