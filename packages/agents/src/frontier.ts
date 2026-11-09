import type { EvidenceStore } from "@rabbit-hole/evidence";
import type { LanguageModel } from "./model.js";
import { investigate } from "./burrow.js";
import type { AgentTrace } from "./run.js";
import type { ToolOptions } from "./tools.js";

/** Bounded revisit of open questions — not full autonomous monitoring yet. */
export async function revisitOpenQuestions(input: {
  store: EvidenceStore;
  model: LanguageModel;
  investigationId: string;
  limit?: number | undefined;
  maxTurns?: number | undefined;
  maxToolCalls?: number | undefined;
  toolOptions?: ToolOptions | undefined;
}): Promise<{ traces: AgentTrace[]; targets: string[] }> {
  const dossier = input.store.readInvestigation(input.investigationId);
  if (!dossier) throw new Error("Investigation not found.");
  const fromWatches = dossier.watches.map((watch) => watch.subjectId);
  const fromQuestions = dossier.openQuestions.map((question) => question.subjectId);
  const targets = [...new Set([...fromWatches, ...fromQuestions])].slice(0, input.limit ?? 3);
  const traces: AgentTrace[] = [];
  for (const subjectId of targets) {
    if (traces.length > 0 && traces.reduce((sum, trace) => sum + trace.turns, 0) >= (input.maxTurns ?? 12)) break;
    const run = await investigate({
      store: input.store,
      model: input.model,
      investigationId: input.investigationId,
      subjectId,
      depth: 1,
      maxTurns: input.maxTurns ?? 12,
      maxToolCalls: input.maxToolCalls ?? 8,
      toolOptions: input.toolOptions,
    });
    traces.push(...run.traces);
  }
  return { traces, targets };
}
