import type { EvidenceStore } from "@rabbit-hole/evidence";
import type { AgentRole } from "./contract.js";
import type { LanguageModel } from "./model.js";
import { runAgent, type AgentTrace, type BudgetMeter } from "./run.js";
import type { ToolOptions } from "./tools.js";

const panel: AgentRole[] = ["evidence", "skeptic", "source"];

export async function conveneTribunal(input: {
  store: EvidenceStore;
  model: LanguageModel;
  investigationId: string;
  claimId: string;
  maxTurns?: number | undefined;
  maxToolCalls?: number | undefined;
  toolOptions?: ToolOptions | undefined;
}): Promise<{ traces: AgentTrace[] }> {
  const dossier = input.store.readInvestigation(input.investigationId);
  if (!dossier) throw new Error("Investigation not found.");
  const claim = dossier.claims.find((item) => item.id === input.claimId);
  if (!claim) throw new Error("That claim is not in the current dossier.");
  const artifact = dossier.artifacts.find((item) => item.id === claim.artifactId);
  const context = [
    `Claim ${claim.id}: ${claim.text}`,
    `Current rule label: ${claim.epistemic.status} via ${claim.epistemic.rule}. ${claim.epistemic.basis}`,
    `Anchor artifact: ${artifact?.title ?? claim.artifactId}`,
    dossier.citation.statement,
    "You have not been shown any other agent's conclusion.",
  ].join("\n");

  const budget: BudgetMeter = {
    turns: 0,
    toolCalls: 0,
    maxTurns: input.maxTurns ?? 10,
    maxToolCalls: input.maxToolCalls ?? 8,
  };
  const traces: AgentTrace[] = [];
  for (const role of panel) {
    traces.push(
      await runAgent({
        store: input.store,
        model: input.model,
        investigationId: input.investigationId,
        role,
        objective: `Examine this claim in your role and no other: ${claim.text}`,
        context,
        budget,
        toolOptions: input.toolOptions,
      }),
    );
  }

  const briefs = traces
    .map((trace) => `${trace.role}\nfindings: ${trace.findings.map((finding) => `${finding.kind}: ${finding.text}`).join(" | ") || "none"}\nuncertainty: ${trace.uncertainty || "none"}`)
    .join("\n\n");
  traces.push(
    await runAgent({
      store: input.store,
      model: input.model,
      investigationId: input.investigationId,
      role: "adjudicator",
      objective: "Compare these independent finishes. Preserve disagreement.",
      context: briefs,
      budget,
      toolOptions: input.toolOptions,
    }),
  );
  return { traces };
}
