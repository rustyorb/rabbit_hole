import type { EvidenceStore } from "@rabbit-hole/evidence";
import { extractText, fetchRemotePage } from "@rabbit-hole/ingest";
import type { ToolAction } from "./contract.js";

export type ToolOptions = {
  allowPrivateFetch?: boolean;
  /**
   * Set for agents the Frontier launched: why the investigation's policy does not authorize
   * fetching this URL unasked, or null when it does. Absent (a person launched the run), the
   * fetch_url tool is not gated by the policy.
   */
  fetchRefusal?: (url: string) => string | null;
};

export async function executeTool(
  store: EvidenceStore,
  investigationId: string,
  action: ToolAction,
  author: string,
  options?: ToolOptions,
): Promise<string> {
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
      const wanted = stringInput(action.input, "artifactId") || stringInput(action.input, "id") || stringInput(action.input, "title");
      if (!wanted) return "No artifact was read. The tool input had no artifactId.";
      const dossier = store.readInvestigation(investigationId);
      const lower = wanted.toLowerCase();
      const match =
        dossier?.artifacts.find((item) => item.id === wanted) ??
        dossier?.artifacts.find((item) => item.id.startsWith(lower)) ??
        dossier?.artifacts.find((item) => item.title.toLowerCase() === lower) ??
        dossier?.artifacts.find((item) => item.title.toLowerCase().includes(lower));
      const artifact = match ? store.getArtifact(match.id) : null;
      if (!artifact || artifact.investigationId !== investigationId) {
        const available = dossier?.artifacts.map((item) => `${item.id} ${item.title}`).join("\n") ?? "";
        return `Artifact "${wanted}" is not in this investigation. Nothing was read. Artifacts you can read:\n${available || "(none)"}`;
      }
      const text = artifact.text ?? "No text extracted. The bytes are preserved.";
      return `Artifact ${artifact.id} title=${artifact.title} sha256=${artifact.sha256}\n${text.slice(0, 4000)}`;
    }
    case "list_claims": {
      const dossier = store.readInvestigation(investigationId);
      if (!dossier) return "Investigation not found.";
      const status = stringInput(action.input, "status");
      const claims = dossier.claims.filter((claim) => !status || claim.epistemic.status === status);
      if (claims.length === 0) return status ? `No claims with status ${status}.` : "No claims in this investigation.";
      return claims
        .map((claim) => `${claim.id} ${claim.epistemic.status} ${claim.text.replace(/\s+/g, " ").slice(0, 160)}`)
        .join("\n");
    }
    case "list_questions": {
      const dossier = store.readInvestigation(investigationId);
      if (!dossier) return "Investigation not found.";
      if (dossier.openQuestions.length === 0) return "No open questions in the current dossier.";
      return dossier.openQuestions.map((question) => `${question.kind} ${question.subjectId} ${question.text}`).join("\n");
    }
    case "fetch_url": {
      const url = stringInput(action.input, "url");
      if (!url) return "No URL was fetched. The tool input had no url.";
      const refusal = options?.fetchRefusal?.(url);
      if (refusal) return `URL fetch refused: ${refusal}. Nothing was fetched.`;
      const preserved = await preserveUrl(store, investigationId, url, author, options);
      if ("error" in preserved) return `URL fetch refused or failed: ${preserved.error}`;
      return [
        `Preserved artifact ${preserved.artifactId} from ${preserved.finalUrl}.`,
        `sha256=${preserved.sha256.slice(0, 16)}`,
        preserved.text ? `Extracted text (first 2000 chars):\n${preserved.text.slice(0, 2000)}` : "No text could be extracted; bytes are preserved.",
      ].join("\n");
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

export type PreservedUrl = {
  artifactId: string;
  finalUrl: string;
  sha256: string;
  text: string;
  duplicate: boolean;
  claimIds: string[];
};

/** Fetch a page and preserve it as an artifact with a "Source URL:" header so the ledger knows which URL it holds. */
export async function preserveUrl(
  store: EvidenceStore,
  investigationId: string,
  url: string,
  author: string,
  options?: ToolOptions,
): Promise<PreservedUrl | { error: string }> {
  let page;
  try {
    page = await fetchRemotePage(url, options?.allowPrivateFetch ? { allowPrivate: true } : {});
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Fetch failed." };
  }
  const result = store.ingestDocument({
    investigationId,
    title: page.title,
    mediaType: page.contentType,
    filename: null,
    bytes: page.bytes,
    text: page.text || null,
    validFrom: null,
    extraction: page.text ? extractText(page.text) : { claims: [], entities: [], mentions: [] },
    sourceUrl: page.finalUrl,
    acquiredBy: author,
  });
  return {
    artifactId: result.artifactId,
    finalUrl: page.finalUrl,
    sha256: store.getArtifact(result.artifactId)?.sha256 ?? "",
    text: page.text,
    duplicate: result.duplicate,
    claimIds: result.claimIds,
  };
}

function stringInput(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value.trim() : "";
}
