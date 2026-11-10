import { afterEach, describe, expect, test } from "vitest";
import { searchFromEnv } from "../src/search.js";

/**
 * The Brave and Tavily bodies are what the two services returned on 2026-11-09 for the query
 * "Marconi wireless station Poldhu 1901 transatlantic signal", trimmed to the fields that matter
 * plus a few that do not. The SearXNG body follows the project's documentation of its JSON format
 * (docs.searxng.org/dev/search_api.html): the owner's instance did not answer that night.
 */
type Call = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null };

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});

function stubFetch(respond: (call: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[name.toLowerCase()] = value;
    const call: Call = { url: String(input), method: init?.method ?? "GET", headers, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return calls;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const BRAVE_BODY = {
  type: "search",
  query: { original: "Marconi wireless station Poldhu 1901 transatlantic signal", more_results_available: true, country: "us" },
  mixed: { type: "mixed", main: [] },
  videos: { type: "videos", results: [{ type: "video_result", url: "https://www.youtube.com/watch?v=x", title: "Not a web result" }] },
  web: {
    type: "search",
    family_friendly: true,
    results: [
      {
        title: "Milestones:Reception of Transatlantic Radio Signals, 1901 - Engineering and Technology History Wiki",
        url: "https://ethw.org/Milestones:Reception_of_Transatlantic_Radio_Signals,_1901",
        is_source_local: false,
        description: "At Signal Hill on December 12, ... receiver and a wire antenna kept aloft by a kite, they heard <strong>Morse code for the letter &quot;S&quot; transmitted from Poldhu, Cornwall</strong>....",
        page_age: "2024-01-01T00:00:00",
        language: "en",
        type: "search_result",
        subtype: "generic",
        extra_snippets: ["Another excerpt."],
      },
      {
        title: "History of the Site – Marconi Centre Poldhu",
        url: "https://marconi-centre-poldhu.org.uk/about/history/",
        description: "Marconi pictured at Signal Hill, Newfoundland, just after receiving the first wireless signal to cross the Atlantic on the <strong>12th December 1901</strong>.",
        type: "search_result",
      },
    ],
  },
};

const TAVILY_BODY = {
  query: "Marconi wireless station Poldhu 1901 transatlantic signal",
  follow_up_questions: null,
  answer: null,
  images: [],
  results: [
    {
      url: "https://ethw.org/Milestones:Reception_of_Transatlantic_Radio_Signals,_1901",
      title: "Milestones:Reception of Transatlantic Radio Signals, 1901 - Engineering and Technology History Wiki",
      content: "In 1901, Marconi built a powerful wireless station at Poldhu, Cornwall, (corresponding IEEE Milestone) in preparation for a transatlantic test.\n\nThe spark-gap transmitter fed a mammoth antenna array [...] Then a series of disasters struck.",
      score: 0.8668671,
      raw_content: null,
      id: "139328-00",
    },
    {
      url: "https://www.visitcornwall.com/things-to-do/insider-recommendations/the-signal-that-changed-everything-marconi-s-legacy-in-cornwall",
      title: "The Signal that Changed Everything: Marconi’s Legacy in Cornwall",
      content: "Pin\n\nPoldhu Cove\n\nFew realise that this quiet coastal spot played a pivotal role in shaping how the world connects today.",
      score: 0.83710164,
      raw_content: null,
      id: "1349a5-01",
    },
  ],
  response_time: 1.09,
};

const SEARXNG_BODY = {
  query: "Marconi Poldhu 1901",
  number_of_results: 0,
  results: [
    { url: "https://ethw.org/Milestones:Reception_of_Transatlantic_Radio_Signals,_1901", title: "Milestones:Reception of Transatlantic Radio Signals, 1901", content: "At Signal Hill on December 12, 1901 …", engine: "duckduckgo", engines: ["duckduckgo", "brave"], score: 3.2, category: "general" },
    { url: "https://ethw.org/Milestones:Reception_of_Transatlantic_Radio_Signals,_1901", title: "The same page from a second engine", content: "Duplicate.", engine: "brave", category: "general" },
    { url: "magnet:?xt=urn:btih:abc", title: "Not a page", content: "", engine: "piratebay", category: "files" },
    { url: "https://marconi-centre-poldhu.org.uk/about/history/", title: "History of the Site", content: "", engine: "google", category: "general" },
  ],
  answers: [],
  suggestions: [],
  unresponsive_engines: [],
};

describe("web search backends", () => {
  test("Brave: GET with the key in X-Subscription-Token; web results become plain-text leads", async () => {
    const calls = stubFetch(() => json(BRAVE_BODY));
    const { search } = searchFromEnv({ BRAVE_SEARCH_API_KEY: "BSA-test" });
    const outcome = await search!.search("Marconi wireless station Poldhu 1901 transatlantic signal");
    expect(outcome).toEqual({
      leads: [
        {
          title: "Milestones:Reception of Transatlantic Radio Signals, 1901 - Engineering and Technology History Wiki",
          url: "https://ethw.org/Milestones:Reception_of_Transatlantic_Radio_Signals,_1901",
          // The <strong> highlight markup and the &quot; entities are gone: a lead is plain text.
          snippet: 'At Signal Hill on December 12, ... receiver and a wire antenna kept aloft by a kite, they heard Morse code for the letter "S" transmitted from Poldhu, Cornwall....',
        },
        {
          title: "History of the Site – Marconi Centre Poldhu",
          url: "https://marconi-centre-poldhu.org.uk/about/history/",
          snippet: "Marconi pictured at Signal Hill, Newfoundland, just after receiving the first wireless signal to cross the Atlantic on the 12th December 1901.",
        },
      ],
    });
    const sent = new URL(calls[0]!.url);
    expect(`${sent.origin}${sent.pathname}`).toBe("https://api.search.brave.com/res/v1/web/search");
    expect(Object.fromEntries(sent.searchParams)).toEqual({ q: "Marconi wireless station Poldhu 1901 transatlantic signal", count: "5", text_decorations: "false" });
    expect(calls[0]!.headers["x-subscription-token"]).toBe("BSA-test");
    expect(calls[0]!.url).not.toContain("BSA-test");
  });

  test("Tavily: POST with a bearer key; results[].content is the snippet", async () => {
    const calls = stubFetch(() => json(TAVILY_BODY));
    const { search } = searchFromEnv({ TAVILY_API_KEY: "tvly-test" });
    const outcome = await search!.search("Marconi wireless station Poldhu 1901 transatlantic signal", { limit: 3 });
    expect(outcome).toMatchObject({
      leads: [
        { url: "https://ethw.org/Milestones:Reception_of_Transatlantic_Radio_Signals,_1901", snippet: expect.stringMatching(/^In 1901, Marconi built a powerful wireless station at Poldhu, Cornwall, .* The spark-gap transmitter/) },
        { title: "The Signal that Changed Everything: Marconi’s Legacy in Cornwall", snippet: "Pin Poldhu Cove Few realise that this quiet coastal spot played a pivotal role in shaping how the world connects today." },
      ],
    });
    expect(calls[0]).toMatchObject({
      url: "https://api.tavily.com/search",
      method: "POST",
      body: { query: "Marconi wireless station Poldhu 1901 transatlantic signal", max_results: 3, search_depth: "basic" },
    });
    expect(calls[0]!.headers["authorization"]).toBe("Bearer tvly-test");
  });

  test("SearXNG: GET /search with format=json; one lead per page, web pages only", async () => {
    const calls = stubFetch(() => json(SEARXNG_BODY));
    const { search } = searchFromEnv({ SEARXNG_BASE_URL: "192.168.0.177:8888/" });
    const outcome = await search!.search("Marconi Poldhu 1901");
    expect(outcome).toEqual({
      leads: [
        { title: "Milestones:Reception of Transatlantic Radio Signals, 1901", url: "https://ethw.org/Milestones:Reception_of_Transatlantic_Radio_Signals,_1901", snippet: "At Signal Hill on December 12, 1901 …" },
        { title: "History of the Site", url: "https://marconi-centre-poldhu.org.uk/about/history/", snippet: "" },
      ],
    });
    expect(calls[0]!.url).toBe("http://192.168.0.177:8888/search?q=Marconi+Poldhu+1901&format=json");
  });

  test("a failed search says why, in the backend's own words, and never throws", async () => {
    // Brave and Tavily: the bodies each returned for a key that is not valid.
    stubFetch((call) =>
      call.url.includes("brave")
        ? json({ error: { code: "SUBSCRIPTION_TOKEN_INVALID", detail: "The provided subscription token is invalid.", meta: { component: "authentication" }, status: 422 }, type: "ErrorResponse" }, 422)
        : call.url.includes("tavily")
          ? json({ detail: { error: "Unauthorized: missing or invalid API key." } }, 401)
          : new Response("<!doctype html><title>403 Forbidden</title>", { status: 403, headers: { "content-type": "text/html" } }),
    );
    expect(await searchFromEnv({ BRAVE_SEARCH_API_KEY: "bad" }).search!.search("x")).toEqual({ error: "Brave Search answered 422: The provided subscription token is invalid." });
    expect(await searchFromEnv({ TAVILY_API_KEY: "bad" }).search!.search("x")).toEqual({ error: "Tavily answered 401: Unauthorized: missing or invalid API key." });
    expect(await searchFromEnv({ SEARXNG_BASE_URL: "http://127.0.0.1:8888" }).search!.search("x")).toEqual({
      error: 'SearXNG answered 403. The instance has to allow the JSON format: add "json" to search.formats in its settings.yml.',
    });
  });

  test("an instance that does not answer is a sentence, for the search and for the health probe", async () => {
    // What the owner's SearXNG did on the night: the connection was never accepted.
    globalThis.fetch = (async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ETIMEDOUT" } });
    }) as typeof fetch;
    const { search } = searchFromEnv({ SEARXNG_BASE_URL: "http://192.168.0.177:8888" });
    expect(await search!.search("x")).toEqual({ error: "SearXNG could not be reached: ETIMEDOUT." });
    expect(await search!.probe()).toEqual({ reachable: false, detail: "SearXNG at http://192.168.0.177:8888 could not be reached: ETIMEDOUT." });
  });

  test("a query is a query: whitespace is folded and a pasted paragraph is cut to its opening", async () => {
    const calls = stubFetch(() => json({ results: [] }));
    const { search } = searchFromEnv({ SEARXNG_BASE_URL: "http://127.0.0.1:8888" });
    await search!.search(`  Kite-4\n relay   ${"word ".repeat(120)}`);
    const sent = new URL(calls[0]!.url).searchParams.get("q")!;
    expect(sent.startsWith("Kite-4 relay word")).toBe(true);
    expect(sent.split(" ")).toHaveLength(50);
    expect(await search!.search("anything")).toEqual({ leads: [] });
  });
});

describe("choosing the backend", () => {
  test("none configured: no backend, and the message names the three variables", () => {
    expect(searchFromEnv({})).toEqual({ search: null, detail: "No web search backend is configured. Set SEARXNG_BASE_URL, BRAVE_SEARCH_API_KEY, TAVILY_API_KEY." });
  });

  test("one configured is used; several need RABBIT_SEARCH to choose, and until it is set the first is used and the others are named", () => {
    expect(searchFromEnv({ TAVILY_API_KEY: "t" })).toMatchObject({ search: { backend: "tavily" }, detail: "Web search uses tavily." });
    const all = { SEARXNG_BASE_URL: "http://127.0.0.1:8888", BRAVE_SEARCH_API_KEY: "b", TAVILY_API_KEY: "t" };
    expect(searchFromEnv(all)).toMatchObject({ search: { backend: "searxng" }, detail: "Web search uses searxng. brave and tavily are also configured; set RABBIT_SEARCH to choose." });
    expect(searchFromEnv({ ...all, RABBIT_SEARCH: "Brave" })).toMatchObject({ search: { backend: "brave" }, detail: "Web search uses brave (RABBIT_SEARCH)." });
    expect(searchFromEnv({ ...all, RABBIT_SEARCH: "tavily" }).search?.backend).toBe("tavily");
  });

  test("RABBIT_SEARCH naming a backend with no credentials, an unknown name, or off, gives no backend and says why", () => {
    expect(searchFromEnv({ TAVILY_API_KEY: "t", RABBIT_SEARCH: "brave" })).toEqual({ search: null, detail: "RABBIT_SEARCH=brave needs BRAVE_SEARCH_API_KEY." });
    expect(searchFromEnv({ TAVILY_API_KEY: "t", RABBIT_SEARCH: "google" })).toEqual({ search: null, detail: 'RABBIT_SEARCH="google" is not a search backend. Known: searxng, brave, tavily, or off.' });
    expect(searchFromEnv({ TAVILY_API_KEY: "t", RABBIT_SEARCH: "off" })).toEqual({ search: null, detail: "Web search is turned off (RABBIT_SEARCH=off)." });
  });

  test("Brave and Tavily are not probed, because a probe would spend a query", async () => {
    const calls = stubFetch(() => json({}));
    expect((await searchFromEnv({ BRAVE_SEARCH_API_KEY: "b" }).search!.probe()).reachable).toBe(true);
    expect((await searchFromEnv({ TAVILY_API_KEY: "t" }).search!.probe()).reachable).toBe(true);
    expect(calls).toHaveLength(0);
  });
});
