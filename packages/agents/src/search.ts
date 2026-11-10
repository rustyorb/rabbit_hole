/**
 * Web search for agents: three interchangeable backends, one result shape.
 *
 * A search result is a lead. It names a page that may hold something; it is not that page, it is not
 * preserved, and nothing in it is evidence. The tool that wraps this (`web_search` in tools.ts)
 * hands the leads to the agent marked as such, and the only way a lead becomes material is
 * `fetch_url`, which preserves the page as an artifact.
 */
export type SearchLead = { title: string; url: string; snippet: string };

export const SEARCH_BACKENDS = ["searxng", "brave", "tavily"] as const;
export type SearchBackend = (typeof SEARCH_BACKENDS)[number];

export type SearchOutcome = { leads: SearchLead[] } | { error: string };

export type WebSearch = {
  backend: SearchBackend;
  /** Never throws: a search that could not run says why. */
  search(query: string, options?: { limit?: number | undefined; signal?: AbortSignal | undefined }): Promise<SearchOutcome>;
  /** Reachability, where it can be learned without spending a query. Never throws. */
  probe(): Promise<{ reachable: boolean; detail: string }>;
};

const TIMEOUT_MS = 15_000;
const DEFAULT_LEADS = 5;
const MAX_LEADS = 8;
/**
 * One bound for all three backends, inside the tightest documented one (Brave: 600 characters and
 * 75 words). A model that pastes a paragraph gets its opening searched, not a refused request.
 */
const MAX_QUERY_CHARS = 400;
const MAX_QUERY_WORDS = 50;

/** What each backend needs before it can be used. */
const REQUIRES: Record<SearchBackend, string> = {
  searxng: "SEARXNG_BASE_URL",
  brave: "BRAVE_SEARCH_API_KEY",
  tavily: "TAVILY_API_KEY",
};

/**
 * Picks the backend from the environment. One configured backend is used. With several,
 * RABBIT_SEARCH names the one to use; left unset, the first configured in the order searxng, brave,
 * tavily is used and the detail says so. RABBIT_SEARCH=off turns web search off. A backend is never
 * swapped for another when it fails: the failure is reported and the agent gets no leads.
 */
export function searchFromEnv(env: NodeJS.ProcessEnv = process.env): { search: WebSearch | null; detail: string } {
  const configured = SEARCH_BACKENDS.filter((name) => Boolean(env[REQUIRES[name]]?.trim()));
  const choice = env["RABBIT_SEARCH"]?.trim().toLowerCase();
  if (choice === "off" || choice === "none") return { search: null, detail: "Web search is turned off (RABBIT_SEARCH=off)." };
  if (choice) {
    if (!(SEARCH_BACKENDS as readonly string[]).includes(choice)) {
      return { search: null, detail: `RABBIT_SEARCH="${choice}" is not a search backend. Known: ${SEARCH_BACKENDS.join(", ")}, or off.` };
    }
    const name = choice as SearchBackend;
    if (!configured.includes(name)) return { search: null, detail: `RABBIT_SEARCH=${name} needs ${REQUIRES[name]}.` };
    return { search: backend(name, env), detail: `Web search uses ${name} (RABBIT_SEARCH).` };
  }
  const first = configured[0];
  if (!first) return { search: null, detail: `No web search backend is configured. Set ${SEARCH_BACKENDS.map((name) => REQUIRES[name]).join(", ")}.` };
  if (configured.length === 1) return { search: backend(first, env), detail: `Web search uses ${first}.` };
  return {
    search: backend(first, env),
    detail: `Web search uses ${first}. ${configured.slice(1).join(" and ")} ${configured.length === 2 ? "is" : "are"} also configured; set RABBIT_SEARCH to choose.`,
  };
}

function backend(name: SearchBackend, env: NodeJS.ProcessEnv): WebSearch {
  switch (name) {
    case "searxng":
      return searxng((env["SEARXNG_BASE_URL"] ?? "").trim());
    case "brave":
      return brave((env["BRAVE_SEARCH_API_KEY"] ?? "").trim());
    case "tavily":
      return tavily((env["TAVILY_API_KEY"] ?? "").trim());
  }
}

function boundedQuery(query: string): string {
  return query.replace(/\s+/g, " ").trim().split(" ").slice(0, MAX_QUERY_WORDS).join(" ").slice(0, MAX_QUERY_CHARS);
}

function boundedLimit(limit: number | undefined): number {
  return Math.min(MAX_LEADS, Math.max(1, Math.floor(limit ?? DEFAULT_LEADS)));
}

function requestSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** A failed request, in the backend's own words where it gave any. */
async function failure(name: string, response: Response): Promise<string> {
  let detail = "";
  try {
    const text = await response.text();
    try {
      const body = JSON.parse(text) as { error?: unknown; detail?: unknown; message?: unknown };
      const inner = body.error && typeof body.error === "object" ? ((body.error as { detail?: unknown; message?: unknown }).detail ?? (body.error as { message?: unknown }).message) : body.error;
      const nested = body.detail && typeof body.detail === "object" ? (body.detail as { error?: unknown }).error : body.detail;
      const said = [inner, nested, body.message].find((part): part is string => typeof part === "string" && part.length > 0);
      detail = said ?? text;
    } catch {
      // An HTML error page says nothing useful beyond the status.
      detail = /^\s*</.test(text) ? "" : text;
    }
  } catch {
    detail = "";
  }
  const reason = detail.replace(/\s+/g, " ").trim().slice(0, 200);
  return `${name} answered ${response.status}${reason ? `: ${reason}` : "."}`;
}

function unreachable(name: string, error: unknown): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return `${name} did not answer within ${TIMEOUT_MS / 1000} seconds.`;
  const cause = error instanceof Error ? (error.cause as { code?: unknown; message?: unknown } | undefined) : undefined;
  const detail = typeof cause?.code === "string" ? cause.code : typeof cause?.message === "string" ? cause.message : error instanceof Error ? error.message : String(error);
  return `${name} could not be reached: ${detail}.`;
}

/** Titles and snippets arrive with highlight markup and entities (Brave wraps matches in <strong>); leads are plain text. */
function plain(text: unknown, max: number): string {
  if (typeof text !== "string") return "";
  const stripped = text
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.length > max ? `${stripped.slice(0, max - 1)}…` : stripped;
}

/** Keeps results that name an http(s) page, once each, in the backend's own order. */
function leadsFrom(items: unknown, pick: (item: Record<string, unknown>) => { title: unknown; url: unknown; snippet: unknown }, limit: number): SearchLead[] {
  if (!Array.isArray(items)) return [];
  const leads: SearchLead[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const picked = pick(item as Record<string, unknown>);
    if (typeof picked.url !== "string" || !/^https?:\/\//i.test(picked.url) || seen.has(picked.url)) continue;
    seen.add(picked.url);
    leads.push({ title: plain(picked.title, 160) || picked.url, url: picked.url, snippet: plain(picked.snippet, 320) });
    if (leads.length === limit) break;
  }
  return leads;
}

async function run(name: string, request: (signal: AbortSignal) => Promise<Response>, read: (body: unknown) => SearchLead[], signal: AbortSignal | undefined): Promise<SearchOutcome> {
  let response: Response;
  try {
    response = await request(requestSignal(signal));
  } catch (error) {
    return { error: signal?.aborted ? "The search was dropped because the run was terminated." : unreachable(name, error) };
  }
  if (!response.ok) return { error: await failure(name, response) };
  try {
    return { leads: read(await response.json()) };
  } catch {
    return { error: `${name} answered ${response.status} with something that is not JSON.` };
  }
}

/** SearXNG: GET /search?q=…&format=json. The instance must list json under search.formats, or it answers 403. */
function searxng(baseUrl: string): WebSearch {
  const base = (/^https?:\/\//i.test(baseUrl) ? baseUrl : `http://${baseUrl}`).replace(/\/+$/, "");
  return {
    backend: "searxng",
    async search(query, options) {
      const limit = boundedLimit(options?.limit);
      const params = new URLSearchParams({ q: boundedQuery(query), format: "json" });
      const outcome = await run(
        "SearXNG",
        (signal) => fetch(`${base}/search?${params.toString()}`, { headers: { accept: "application/json" }, signal }),
        (body) => leadsFrom((body as { results?: unknown }).results, (item) => ({ title: item["title"], url: item["url"], snippet: item["content"] }), limit),
        options?.signal,
      );
      if ("error" in outcome && / 403\b/.test(outcome.error)) {
        return { error: `${outcome.error} The instance has to allow the JSON format: add "json" to search.formats in its settings.yml.` };
      }
      return outcome;
    },
    async probe() {
      try {
        const response = await fetch(`${base}/config`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(2500) });
        return response.ok ? { reachable: true, detail: `SearXNG reachable at ${base}.` } : { reachable: false, detail: `SearXNG answered ${response.status} at ${base}/config.` };
      } catch (error) {
        return { reachable: false, detail: unreachable(`SearXNG at ${base}`, error) };
      }
    },
  };
}

/** Brave Search: GET /res/v1/web/search with the key in X-Subscription-Token; results under web.results. */
function brave(apiKey: string): WebSearch {
  return {
    backend: "brave",
    async search(query, options) {
      const limit = boundedLimit(options?.limit);
      // text_decorations=false asks for snippets without highlight markers; plain() still strips any that arrive.
      const params = new URLSearchParams({ q: boundedQuery(query), count: String(limit), text_decorations: "false" });
      return run(
        "Brave Search",
        (signal) => fetch(`https://api.search.brave.com/res/v1/web/search?${params.toString()}`, { headers: { accept: "application/json", "x-subscription-token": apiKey }, signal }),
        (body) => leadsFrom((body as { web?: { results?: unknown } }).web?.results, (item) => ({ title: item["title"], url: item["url"], snippet: item["description"] }), limit),
        options?.signal,
      );
    },
    async probe() {
      return { reachable: true, detail: "Brave Search is configured. It is not probed: a probe would spend a query." };
    },
  };
}

/** Tavily: POST /search with a bearer key; results[].content is the snippet. Basic depth costs one credit. */
function tavily(apiKey: string): WebSearch {
  return {
    backend: "tavily",
    async search(query, options) {
      const limit = boundedLimit(options?.limit);
      return run(
        "Tavily",
        (signal) =>
          fetch("https://api.tavily.com/search", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({ query: boundedQuery(query), max_results: limit, search_depth: "basic" }),
            signal,
          }),
        (body) => leadsFrom((body as { results?: unknown }).results, (item) => ({ title: item["title"], url: item["url"], snippet: item["content"] }), limit),
        options?.signal,
      );
    },
    async probe() {
      return { reachable: true, detail: "Tavily is configured. It is not probed: a probe would spend a credit." };
    },
  };
}
