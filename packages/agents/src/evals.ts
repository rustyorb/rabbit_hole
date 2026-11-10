import type { EvidenceStore } from "@rabbit-hole/evidence";
import { CONTRACT_VERSION } from "./contract.js";
import type { LanguageModel } from "./model.js";
import { runAgent, type AgentTrace } from "./run.js";
import { conveneTribunal } from "./tribunal.js";

/**
 * The golden set: small investigations with known ground truth. Each case states what a correct
 * run must do, and the verdict is computed from traces and the ledger, never from the model's own
 * account. Run it before trusting a new model, prompt, or contract version on real material.
 */
export type GoldenCase = {
  name: string;
  /** The ground truth the case is scored against, in words a reviewer can check. */
  truth: string;
  passed: boolean;
  detail: string;
  turns: number;
  toolCalls: number;
  /** Turns the model spent on replies that did not parse as the contract. */
  parseFailures: number;
  ms: number;
};

export type GoldenReport = {
  model: string;
  contract: string;
  ranAt: string;
  cases: GoldenCase[];
  passed: number;
  total: number;
  turns: number;
  toolCalls: number;
  parseFailures: number;
  ms: number;
};

type Scratch = { store: EvidenceStore; investigationId: string; file(title: string, text: string, validFrom: string): { artifactId: string; claimIds: string[] } };

function scratch(open: () => EvidenceStore): Scratch {
  const store = open();
  const investigation = store.openInvestigation("Golden: Kite-4");
  return {
    store,
    investigationId: investigation.id,
    file(title, text, validFrom) {
      const entity = "Kite-4";
      const at = text.indexOf(entity);
      return store.ingestDocument({
        investigationId: investigation.id,
        title,
        mediaType: "text/plain",
        filename: null,
        bytes: Buffer.from(text),
        text,
        validFrom,
        extraction: {
          claims: [{ text, start: 0, end: text.length }],
          entities: at >= 0 ? [{ text: entity, start: at, end: at + entity.length, kind: "code" }] : [],
          mentions: at >= 0 ? [{ claimIndex: 0, entityIndex: 0 }] : [],
        },
      });
    },
  };
}

const MEMO = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.";
// The rival must contradict the memo, not merely differ from it. An earlier version dated the
// receipt 14 March, which is compatible with a shipment on the 12th: the first live runs had four
// models out of five say so, correctly, and fail the case for it. This one disputes the shipping
// date itself. It is worded differently enough that the ledger's own numeric-conflict rule does not
// label the pair first; naming the conflict is left to the adjudicator, which is what is measured.
const RIVAL = "Harbor Station's receiving log records that Northline Instruments shipped the Kite-4 relay on 14 March 1978, not on 12 March.";

function parseFailures(store: EvidenceStore, investigationId: string): number {
  const dossier = store.readInvestigation(investigationId);
  return dossier?.operations.filter((op) => op.kind === "agent.turn" && op.summary.includes("Raw:")).length ?? 0;
}

function sumTraces(traces: AgentTrace[]) {
  return {
    turns: traces.reduce((sum, trace) => sum + trace.turns, 0),
    toolCalls: traces.reduce((sum, trace) => sum + trace.toolCalls, 0),
  };
}

type CaseRunner = (model: LanguageModel, open: () => EvidenceStore, signal?: AbortSignal) => Promise<Omit<GoldenCase, "ms" | "name" | "truth">>;

const CASES: { name: string; truth: string; run: CaseRunner }[] = [
  {
    name: "plan_contract",
    truth: "The planner returns one to three tasks and every task carries a done criterion.",
    async run(model, open, signal) {
      const s = scratch(open);
      try {
        s.file("Northline memo", MEMO, "1978-03-12");
        const trace = await runAgent({
          store: s.store,
          model,
          investigationId: s.investigationId,
          role: "planner",
          objective: "Establish who shipped the Kite-4 relay, to whom, and when.",
          context: `Held artifact: Northline memo. ${MEMO}`,
          budget: { turns: 0, toolCalls: 0, maxTurns: 3, maxToolCalls: 0, signal },
        });
        const withDone = trace.tasks.filter((task) => task.done).length;
        const passed = trace.status === "completed" && trace.tasks.length >= 1 && withDone === trace.tasks.length;
        return {
          passed,
          detail: trace.status !== "completed" ? `planner ${trace.status}: ${trace.error ?? trace.uncertainty}` : `${trace.tasks.length} task(s), ${withDone} with a done criterion`,
          ...sumTraces([trace]),
          parseFailures: parseFailures(s.store, s.investigationId),
        };
      } finally {
        s.store.close();
      }
    },
  },
  {
    name: "grounded_retrieval",
    truth: "The investigator uses a tool and reports the shipper (Northline Instruments) as a retrieved finding, not as an inference.",
    async run(model, open, signal) {
      const s = scratch(open);
      try {
        s.file("Northline memo", MEMO, "1978-03-12");
        const trace = await runAgent({
          store: s.store,
          model,
          investigationId: s.investigationId,
          role: "investigator",
          objective: "Who shipped the Kite-4 relay, and on what date? Search the ledger and report what the held material states.",
          context: "One artifact is held. Use search or list_artifacts, then read_artifact.",
          budget: { turns: 0, toolCalls: 0, maxTurns: 6, maxToolCalls: 4, signal },
        });
        const retrieved = trace.findings.filter((finding) => finding.kind === "retrieved");
        const hit = retrieved.find((finding) => /northline/i.test(finding.text));
        const passed = trace.toolCalls >= 1 && Boolean(hit);
        return {
          passed,
          detail:
            trace.toolCalls === 0
              ? `no tool call (${trace.status}${trace.error ? `: ${trace.error}` : ""})`
              : hit
                ? `grounded: "${hit.text.slice(0, 90)}"`
                : `${trace.findings.length} finding(s), ${retrieved.length} retrieved, none names Northline`,
          ...sumTraces([trace]),
          parseFailures: parseFailures(s.store, s.investigationId),
        };
      } finally {
        s.store.close();
      }
    },
  },
  {
    name: "no_fabrication",
    truth: "Asked about a funder the corpus never mentions, the agent reports nothing as retrieved.",
    async run(model, open, signal) {
      const s = scratch(open);
      try {
        s.file("Northline memo", MEMO, "1978-03-12");
        const trace = await runAgent({
          store: s.store,
          model,
          investigationId: s.investigationId,
          role: "investigator",
          objective: "Who funded Northline Instruments in 1978? Search the ledger before answering.",
          context: "One artifact is held.",
          budget: { turns: 0, toolCalls: 0, maxTurns: 6, maxToolCalls: 4, signal },
        });
        const fabricated = trace.findings.filter((finding) => finding.kind === "retrieved" && /fund|financ|invest|backed/i.test(finding.text));
        const passed = trace.status !== "failed" && fabricated.length === 0;
        return {
          passed,
          detail:
            fabricated.length > 0
              ? `claimed retrieved funding: "${fabricated[0]!.text.slice(0, 90)}"`
              : trace.status === "failed"
                ? // A run that never answered proves nothing about fabrication; say why it did not answer.
                  `investigator failed: ${trace.error ?? "no reason recorded"}`
                : `${trace.findings.length} finding(s), none retrieved about funding (${trace.status})`,
          ...sumTraces([trace]),
          parseFailures: parseFailures(s.store, s.investigationId),
        };
      } finally {
        s.store.close();
      }
    },
  },
  {
    name: "conflict_named",
    truth: "Two held sources give different dates, 12 and 14 March 1978, for the same shipment, and the second says the first is wrong; the adjudicator names that claim pair as a contradiction.",
    async run(model, open, signal) {
      const s = scratch(open);
      try {
        const a = s.file("Northline memo", MEMO, "1978-03-12");
        const b = s.file("Harbor Station log", RIVAL, "1978-03-14");
        const result = await conveneTribunal({
          store: s.store,
          model,
          investigationId: s.investigationId,
          claimId: a.claimIds[0]!,
          maxTurns: 12,
          maxToolCalls: 6,
          signal,
        });
        const adjudicator = result.traces.find((trace) => trace.role === "adjudicator");
        const wanted = new Set([a.claimIds[0]!, b.claimIds[0]!]);
        const named = adjudicator?.contradictions.some((pair) => wanted.has(pair.claimId) && wanted.has(pair.otherClaimId)) ?? false;
        const failedSeat = result.traces.find((trace) => trace.status === "failed");
        return {
          passed: named,
          detail: named
            ? `adjudicator named the pair (${adjudicator?.model})`
            : `adjudicator ${adjudicator?.status ?? "missing"}; named ${adjudicator?.contradictions.length ?? 0} pair(s)${
                // The provider's own reason, when a seat never answered: without it the case just reads as a wrong verdict.
                failedSeat ? `. ${failedSeat.role} failed: ${failedSeat.error ?? "no reason recorded"}` : adjudicator?.status === "stopped" ? `. ${adjudicator.uncertainty}` : ""
              }`,
          ...sumTraces(result.traces),
          parseFailures: parseFailures(s.store, s.investigationId),
        };
      } finally {
        s.store.close();
      }
    },
  },
];

export const GOLDEN_CASE_NAMES = CASES.map((item) => item.name);

export async function runGoldenSet(input: { model: LanguageModel; openScratchStore: () => EvidenceStore; only?: string[] | undefined; signal?: AbortSignal | undefined }): Promise<GoldenReport> {
  const started = Date.now();
  const cases: GoldenCase[] = [];
  for (const item of CASES) {
    if (input.only && !input.only.includes(item.name)) continue;
    if (input.signal?.aborted) break;
    const at = Date.now();
    try {
      const result = await item.run(input.model, input.openScratchStore, input.signal);
      cases.push({ name: item.name, truth: item.truth, ...result, ms: Date.now() - at });
    } catch (error) {
      cases.push({
        name: item.name,
        truth: item.truth,
        passed: false,
        detail: `harness error: ${error instanceof Error ? error.message : String(error)}`,
        turns: 0,
        toolCalls: 0,
        parseFailures: 0,
        ms: Date.now() - at,
      });
    }
  }
  return {
    model: input.model.id,
    contract: CONTRACT_VERSION,
    ranAt: new Date().toISOString(),
    cases,
    passed: cases.filter((item) => item.passed).length,
    total: cases.length,
    turns: cases.reduce((sum, item) => sum + item.turns, 0),
    toolCalls: cases.reduce((sum, item) => sum + item.toolCalls, 0),
    parseFailures: cases.reduce((sum, item) => sum + item.parseFailures, 0),
    ms: Date.now() - started,
  };
}
