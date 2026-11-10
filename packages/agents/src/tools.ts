import type { EvidenceStore } from "@rabbit-hole/evidence";
import { extractText, fetchRemotePage } from "@rabbit-hole/ingest";
import type { ToolAction } from "./contract.js";
import type { WebSearch } from "./search.js";

export type ToolOptions = {
  allowPrivateFetch?: boolean;
  /**
   * Set for agents the Frontier launched: why the investigation's policy does not authorize
   * fetching this URL unasked, or null when it does. Absent (a person launched the run), the
   * fetch_url tool is not gated by the policy.
   */
  fetchRefusal?: (url: string) => string | null;
  /** The web search backend, when one is configured. Absent or null, web_search says none is. */
  search?: WebSearch | null;
  /**
   * Set for agents the Frontier launched: why the policy does not let this run send a query to
   * the web unasked, or null when it does. A query names what the investigation is looking into.
   */
  searchRefusal?: () => string | null;
};

/** What one tool call produced: what the agent is told, what standing that has, and how the ledger records it. */
export type ToolOutcome = {
  observation: string;
  /**
   * What the observation is, which decides whether a finding may repeat it as `retrieved`:
   *  - "held": material on the ledger (search hits, an artifact's text, a preserved page). It can.
   *  - "lead": web search results. Not preserved, not evidence. It cannot.
   *  - "said": the tool's own sentence about what it did or did not do ("returned no hits", a
   *    refusal, an error). It cannot either. Such a sentence often repeats what the agent asked
   *    for, and an agent's own query must not come back to it as something it retrieved.
   */
  standing: "held" | "lead" | "said";
  /** The ledger step for this call, when it is more than the generic "agent.tool" line. */
  step: { kind: string; summary: string } | null;
};

const held = (observation: string): ToolOutcome => ({ observation, standing: "held", step: null });
const said = (observation: string): ToolOutcome => ({ observation, standing: "said", step: null });

export async function executeTool(
  store: EvidenceStore,
  investigationId: string,
  action: ToolAction,
  author: string,
  options?: ToolOptions,
  signal?: AbortSignal,
): Promise<ToolOutcome> {
  switch (action.tool) {
    case "search": {
      const query = stringInput(action.input, "query");
      if (!query) return said("No search ran. The tool input had no query.");
      const hits = store.search(investigationId, query).slice(0, 8);
      if (hits.length === 0) return said(`Search for "${query}" returned no hits in this investigation.`);
      return held(
        hits
          .map((hit) => `${hit.kind} ${hit.id} ${hit.status ?? ""} ${hit.label}`.replace(/\s+/g, " ").trim())
          .join("\n"),
      );
    }
    case "list_artifacts": {
      const dossier = store.readInvestigation(investigationId);
      if (!dossier) return said("Investigation not found.");
      if (dossier.artifacts.length === 0) return said("No artifacts in this investigation.");
      return held(
        dossier.artifacts
          .map((artifact) => `${artifact.id} ${artifact.title} sha256=${artifact.sha256.slice(0, 12)} bytes=${artifact.byteLength}`)
          .join("\n"),
      );
    }
    case "read_artifact": {
      const wanted = stringInput(action.input, "artifactId") || stringInput(action.input, "id") || stringInput(action.input, "title");
      if (!wanted) return said("No artifact was read. The tool input had no artifactId.");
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
        return said(`Artifact "${wanted}" is not in this investigation. Nothing was read. Artifacts you can read:\n${available || "(none)"}`);
      }
      const text = artifact.text ?? "No text extracted. The bytes are preserved.";
      return held(`Artifact ${artifact.id} title=${artifact.title} sha256=${artifact.sha256}\n${text.slice(0, 4000)}`);
    }
    case "list_claims": {
      const dossier = store.readInvestigation(investigationId);
      if (!dossier) return said("Investigation not found.");
      const status = stringInput(action.input, "status");
      const claims = dossier.claims.filter((claim) => !status || claim.epistemic.status === status);
      if (claims.length === 0) return said(status ? `No claims with status ${status}.` : "No claims in this investigation.");
      return held(
        claims
          .map((claim) => `${claim.id} ${claim.epistemic.status} ${claim.text.replace(/\s+/g, " ").slice(0, 160)}`)
          .join("\n"),
      );
    }
    case "list_questions": {
      const dossier = store.readInvestigation(investigationId);
      if (!dossier) return said("Investigation not found.");
      if (dossier.openQuestions.length === 0) return said("No open questions in the current dossier.");
      return held(dossier.openQuestions.map((question) => `${question.kind} ${question.subjectId} ${question.text}`).join("\n"));
    }
    case "fetch_url": {
      const url = stringInput(action.input, "url");
      if (!url) return said("No URL was fetched. The tool input had no url.");
      const refusal = options?.fetchRefusal?.(url);
      if (refusal) return said(`URL fetch refused: ${refusal}. Nothing was fetched.`);
      const preserved = await preserveUrl(store, investigationId, url, author, options);
      if ("error" in preserved) return said(`URL fetch refused or failed: ${preserved.error}`);
      return held(
        [
          `Preserved artifact ${preserved.artifactId} from ${preserved.finalUrl}.`,
          `sha256=${preserved.sha256.slice(0, 16)}`,
          preserved.text ? `Extracted text (first 2000 chars):\n${preserved.text.slice(0, 2000)}` : "No text could be extracted; bytes are preserved.",
        ].join("\n"),
      );
    }
    case "web_search":
      return webSearch(action, options, signal);
    case "propose_hypothesis": {
      const text = stringInput(action.input, "text");
      if (!text) return said("No hypothesis was stored. The tool input had no text.");
      const kind = action.input["kind"] === "gap" || action.input["kind"] === "finding" ? action.input["kind"] : "inference";
      const subjectId = stringInput(action.input, "subjectId") || null;
      const stored = store.proposeHypothesis({
        investigationId,
        text,
        subjectId,
        author,
        kind,
      });
      return said(`Stored hypothesis ${stored.hypothesisId} as ${kind}. This is not a source-backed claim and it has no epistemic label.`);
    }
    default:
      return said("Unknown tool. No work was performed.");
  }
}

/**
 * Leads from the open web. Nothing here is preserved and nothing here is evidence, and the
 * observation says so in its first line. Every attempt is its own ledger step (`agent.search`)
 * carrying the backend, the number of leads and the query, including the attempts that were
 * refused or failed: a query that left this machine, or was stopped from leaving, is on the record.
 */
async function webSearch(action: ToolAction, options: ToolOptions | undefined, signal: AbortSignal | undefined): Promise<ToolOutcome> {
  const query = (stringInput(action.input, "query") || stringInput(action.input, "q")).replace(/\s+/g, " ");
  const step = (backend: string, results: number, note: string) => ({
    kind: "agent.search",
    summary: `web_search backend=${backend} results=${results}${note ? ` ${note}` : ""} query="${query.slice(0, 200)}"`,
  });
  const none = (observation: string, backend: string, note: string): ToolOutcome => ({ observation, standing: "said", step: step(backend, 0, note) });
  if (!query) return none("No web search ran. The tool input had no query.", "none", "no query given");
  const refusal = options?.searchRefusal?.();
  if (refusal) return none(`Web search refused: ${refusal}. Nothing was sent.`, "none", `refused: ${refusal}.`);
  const search = options?.search;
  if (!search) {
    return none(
      "No web search ran: no web search backend is configured for this ledger. Work from the held material, or name the search you would run in nextActions.",
      "none",
      "not configured.",
    );
  }
  const outcome = await search.search(query, { signal });
  if ("error" in outcome) return none(`Web search failed on ${search.backend}: ${outcome.error} No leads were returned.`, search.backend, `failed: ${outcome.error}`);
  if (outcome.leads.length === 0) return none(`Web search (${search.backend}) for "${query}" returned no results.`, search.backend, "");
  const lines = outcome.leads.flatMap((item, index) => {
    const barred = options?.fetchRefusal?.(item.url);
    return [
      `${index + 1}. ${item.title}`,
      `   ${item.url}`,
      ...(item.snippet ? [`   snippet: ${item.snippet}`] : []),
      ...(barred ? [`   fetch_url is not authorized for this lead in this run: ${barred}.`] : []),
    ];
  });
  return {
    observation: [
      `Web search (${search.backend}) for "${query}": ${outcome.leads.length} lead${outcome.leads.length === 1 ? "" : "s"}.`,
      "LEADS ONLY. Nothing below is preserved and nothing below is evidence. Do not report a title or a snippet as retrieved. To use a lead, call fetch_url with its URL; the preserved page is what counts.",
      ...lines,
    ].join("\n"),
    standing: "lead",
    step: step(search.backend, outcome.leads.length, ""),
  };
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
