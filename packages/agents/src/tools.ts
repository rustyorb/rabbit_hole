import type { EvidenceStore } from "@rabbit-hole/evidence";
import type { ToolAction } from "./contract.js";

export function executeTool(
  store: EvidenceStore,
  investigationId: string,
  action: ToolAction,
  author: string,
): string {
  switch (action.tool) {
    case "search": {
      const query = stringInput(action.input, "query");
      if (!query) return "No search ran. The tool input had no query.";
      const hits = store.search(investigationId, query).slice(0, 8);
      if (hits.length === 0) return `Search for "${query}" returned no hits in this investigation.`;
      return hits
        .map((hit) => `${hit.kind} ${hit.id} ${hit.status ?? ""} ${hit.label}`.replace(/\s+/g, " ").trim())
        .join("\n");
    }
    case "list_artifacts": {
      const dossier = store.readInvestigation(investigationId);
      if (!dossier) return "Investigation not found.";
      if (dossier.artifacts.length === 0) return "No artifacts in this investigation.";
      return dossier.artifacts
        .map((artifact) => `${artifact.id} ${artifact.title} sha256=${artifact.sha256.slice(0, 12)} bytes=${artifact.byteLength}`)
        .join("\n");
    }
    case "read_artifact": {
      const artifactId = stringInput(action.input, "artifactId");
      if (!artifactId) return "No artifact was read. The tool input had no artifactId.";
      const artifact = store.getArtifact(artifactId);
      const dossier = store.readInvestigation(investigationId);
      if (!artifact || artifact.investigationId !== investigationId || !dossier?.artifacts.some((item) => item.id === artifactId)) {
        return `Artifact ${artifactId} is not in this investigation. Nothing was read.`;
      }
      const text = artifact.text ?? "No text extracted. The bytes are preserved.";
      return `Artifact ${artifact.id} title=${artifact.title} sha256=${artifact.sha256}\n${text.slice(0, 4000)}`;
    }
    case "list_questions": {
      const dossier = store.readInvestigation(investigationId);
      if (!dossier) return "Investigation not found.";
      if (dossier.openQuestions.length === 0) return "No open questions in the current dossier.";
      return dossier.openQuestions.map((question) => `${question.kind} ${question.subjectId} ${question.text}`).join("\n");
    }
    case "propose_hypothesis": {
      const text = stringInput(action.input, "text");
      if (!text) return "No hypothesis was stored. The tool input had no text.";
      const kind = action.input["kind"] === "gap" || action.input["kind"] === "finding" ? action.input["kind"] : "inference";
      const subjectId = stringInput(action.input, "subjectId") || null;
      const stored = store.proposeHypothesis({
        investigationId,
        text,
        subjectId,
        author,
        kind,
      });
      return `Stored hypothesis ${stored.hypothesisId} as ${kind}. This is not a source-backed claim and it has no epistemic label.`;
    }
    default:
      return "Unknown tool. No work was performed.";
  }
}

function stringInput(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value.trim() : "";
}
