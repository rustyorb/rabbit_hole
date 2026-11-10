import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { conveneTribunal, investigate, scriptedModel } from "../src/index.js";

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
