export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export type ModelProbe = { reachable: boolean; detail: string };

export type LanguageModel = {
  id: string;
  /**
   * One completion. `signal` is the campaign's: when it aborts, the call in flight is dropped, so
   * Terminate does not wait for a slow model to finish its answer.
   */
  complete(input: { system: string; messages: ChatMessage[]; signal?: AbortSignal | undefined }): Promise<string>;
  /** Cheap reachability check; never throws. Models without a probe are reported as unverified. */
  probe?(): Promise<ModelProbe>;
};

export function scriptedModel(responses: string[], id = "scripted"): LanguageModel & { calls: { system: string; messages: ChatMessage[] }[] } {
  let index = 0;
  const calls: { system: string; messages: ChatMessage[] }[] = [];
  return {
    id,
    calls,
    async complete(input) {
      calls.push({ system: input.system, messages: input.messages });
      const next = responses[index];
      index += 1;
      if (next === undefined) throw new Error("Scripted model has no response left.");
      return next;
    },
  };
}

/** Accepts "127.0.0.1:11434", "localhost:1234/v1", or a full URL; returns a URL without trailing slash. */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export const MODEL_PROVIDERS = ["ollama", "lmstudio", "openrouter", "venice", "anthropic", "openai", "openai-compat", "gemini"] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

/**
 * The variable that names each provider's model. No model id is written into this file: an id comes
 * from configuration, or, for a local server, from the server's own list of what it has loaded.
 */
const MODEL_VARIABLE: Record<ModelProvider, string> = {
  ollama: "OLLAMA_MODEL",
  lmstudio: "LMSTUDIO_MODEL",
  openrouter: "OPENROUTER_MODEL",
  venice: "VENICE_MODEL",
  anthropic: "ANTHROPIC_MODEL",
  openai: "OPENAI_MODEL",
  "openai-compat": "OPENAI_MODEL",
  gemini: "GEMINI_MODEL",
};

const OLLAMA_DEFAULT_HOST = "http://127.0.0.1:11434";
const LMSTUDIO_DEFAULT_BASE = "http://127.0.0.1:1234/v1";
/** A slow local model on another machine can take a minute or more for one long answer. */
const DEFAULT_TIMEOUT_MS = 180_000;
/** Anthropic requires a cap on every request; this leaves room for thinking before the answer. */
const ANTHROPIC_DEFAULT_MAX_TOKENS = 16_000;

type CallSettings = {
  timeoutMs: number;
  /** Output-token cap sent with every completion, or null to leave it to the provider. */
  maxTokens: number | null;
};

function positiveInteger(raw: string | undefined): number | null {
  if (!raw?.trim()) return null;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : null;
}

function callSettings(env: NodeJS.ProcessEnv): CallSettings {
  return {
    timeoutMs: positiveInteger(env["RABBIT_MODEL_TIMEOUT_MS"]) ?? DEFAULT_TIMEOUT_MS,
    maxTokens: positiveInteger(env["RABBIT_MODEL_MAX_TOKENS"]),
  };
}

function configuredModel(provider: ModelProvider, env: NodeJS.ProcessEnv): string {
  return (env[MODEL_VARIABLE[provider]] || env["RABBIT_MODEL_ID"] || "").trim();
}

type Built = { model: LanguageModel | null; reason: string };

/**
 * One provider with an explicit model id (`name`, else the provider's variable). Returns null, with
 * the reason, when the credentials or the id are missing; nothing is filled in with a guess.
 */
function build(provider: ModelProvider, name: string, env: NodeJS.ProcessEnv, source: string): Built {
  const model = name || configuredModel(provider, env);
  const needsModel = (): Built => ({
    model: null,
    reason: `${source} names no model. Set ${MODEL_VARIABLE[provider]}, or a lane as ${provider}:<model id>, to an id from the provider's own list.`,
  });
  const needsKey = (variable: string): Built => ({ model: null, reason: `${source} needs ${variable}.` });
  const settings = callSettings(env);
  switch (provider) {
    case "ollama":
      if (!model) return needsModel();
      return { model: ollamaModel(normalizeBaseUrl(env["OLLAMA_HOST"] || OLLAMA_DEFAULT_HOST), model, settings), reason: "" };
    case "lmstudio":
      if (!model) return needsModel();
      return {
        model: openAiCompatibleModel({
          provider: "lmstudio",
          apiKey: env["LMSTUDIO_API_KEY"] || "lm-studio",
          baseUrl: normalizeBaseUrl(env["LMSTUDIO_BASE_URL"] || LMSTUDIO_DEFAULT_BASE),
          model,
          settings,
        }),
        reason: "",
      };
    case "openrouter": {
      const apiKey = env["OPENROUTER_API_KEY"];
      if (!apiKey) return needsKey("OPENROUTER_API_KEY");
      if (!model) return needsModel();
      return {
        model: openAiCompatibleModel({
          provider: "openrouter",
          apiKey,
          baseUrl: env["OPENROUTER_BASE_URL"] || "https://openrouter.ai/api/v1",
          model,
          settings,
          headers: {
            ...(env["OPENROUTER_HTTP_REFERER"] ? { "HTTP-Referer": env["OPENROUTER_HTTP_REFERER"] } : {}),
            "X-Title": env["OPENROUTER_APP_TITLE"] || "RABBIT//HOLE",
          },
        }),
        reason: "",
      };
    }
    case "venice": {
      const apiKey = env["VENICE_API_KEY"];
      if (!apiKey) return needsKey("VENICE_API_KEY");
      if (!model) return needsModel();
      return {
        model: openAiCompatibleModel({ provider: "venice", apiKey, baseUrl: env["VENICE_BASE_URL"] || "https://api.venice.ai/api/v1", model, settings }),
        reason: "",
      };
    }
    case "anthropic": {
      const apiKey = env["ANTHROPIC_API_KEY"];
      if (!apiKey) return needsKey("ANTHROPIC_API_KEY");
      if (!model) return needsModel();
      return { model: anthropicModel({ apiKey, model, baseUrl: env["ANTHROPIC_BASE_URL"] || "https://api.anthropic.com", effort: env["ANTHROPIC_EFFORT"]?.trim() || null, settings }), reason: "" };
    }
    case "openai": {
      const apiKey = env["OPENAI_API_KEY"];
      if (!apiKey) return needsKey("OPENAI_API_KEY");
      if (!model) return needsModel();
      return {
        model: openAiCompatibleModel({ provider: "openai", apiKey, baseUrl: env["OPENAI_BASE_URL"] || "https://api.openai.com/v1", model, settings }),
        reason: "",
      };
    }
    case "openai-compat": {
      const baseUrl = env["OPENAI_BASE_URL"];
      if (!baseUrl) return needsKey("OPENAI_BASE_URL");
      if (!model) return needsModel();
      return {
        model: openAiCompatibleModel({ provider: "openai-compat", apiKey: env["OPENAI_API_KEY"] || "local", baseUrl: normalizeBaseUrl(baseUrl), model, settings }),
        reason: "",
      };
    }
    case "gemini": {
      const apiKey = env["GEMINI_API_KEY"];
      if (!apiKey) return needsKey("GEMINI_API_KEY");
      if (!model) return needsModel();
      return {
        model: geminiModel({ apiKey, model, baseUrl: env["GEMINI_BASE_URL"] || "https://generativelanguage.googleapis.com/v1beta", settings }),
        reason: "",
      };
    }
  }
}

/**
 * Builds a model from a lane spec "provider:model" (the model part may itself contain colons, as an
 * Ollama "name:tag" does). Credentials and hosts come from the same env variables the single-model
 * path uses, so a spec never carries a secret. Returns null, with a reason, when the provider has no
 * credentials or the spec names no model; a misconfigured lane is reported, never silently replaced
 * by another provider.
 */
export function modelFromSpec(spec: string, env: NodeJS.ProcessEnv = process.env): Built {
  const trimmed = spec.trim();
  const colon = trimmed.indexOf(":");
  const provider = (colon < 0 ? trimmed : trimmed.slice(0, colon)).toLowerCase() as ModelProvider;
  const name = colon < 0 ? "" : trimmed.slice(colon + 1).trim();
  if (!(MODEL_PROVIDERS as readonly string[]).includes(provider)) {
    return { model: null, reason: `Unknown provider "${provider}" in "${spec}". Known: ${MODEL_PROVIDERS.join(", ")}.` };
  }
  return build(provider, name, env, `Lane "${spec}"`);
}

/**
 * The providers the environment points at, in the order they are tried. RABBIT_MODEL names one
 * outright; otherwise each provider whose key or host is set is a candidate.
 */
function candidates(env: NodeJS.ProcessEnv): ModelProvider[] {
  const named = env["RABBIT_MODEL"]?.trim().toLowerCase();
  if (named) return (MODEL_PROVIDERS as readonly string[]).includes(named) ? [named as ModelProvider] : [];
  const found: ModelProvider[] = [];
  if (env["OPENROUTER_API_KEY"]) found.push("openrouter");
  if (env["VENICE_API_KEY"]) found.push("venice");
  if (env["LMSTUDIO_BASE_URL"] || env["LMSTUDIO_MODEL"]) found.push("lmstudio");
  if (env["OLLAMA_HOST"] || env["OLLAMA_MODEL"]) found.push("ollama");
  if (env["ANTHROPIC_API_KEY"]) found.push("anthropic");
  if (env["OPENAI_API_KEY"]) found.push("openai");
  else if (env["OPENAI_BASE_URL"]) found.push("openai-compat");
  if (env["GEMINI_API_KEY"]) found.push("gemini");
  return found;
}

/** The single model the environment configures outright, without asking any server what it holds. */
export function modelFromEnv(env: NodeJS.ProcessEnv = process.env): LanguageModel | null {
  for (const provider of candidates(env)) {
    const built = build(provider, "", env, provider);
    if (built.model) return built.model;
  }
  return null;
}

/**
 * The single-model path, with the reasons a configured provider was passed over. A cloud provider
 * with a key but no model id is not used, and says so. A local server (LM Studio, Ollama) with no
 * model id is asked what it has loaded or pulled, and that list picks the model. When nothing
 * configured could be built, the two local servers are tried at their default addresses.
 */
export async function resolveModelFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<{ model: LanguageModel | null; notes: string[] }> {
  const notes: string[] = [];
  const named = env["RABBIT_MODEL"]?.trim().toLowerCase();
  if (named && !(MODEL_PROVIDERS as readonly string[]).includes(named)) {
    return { model: null, notes: [`RABBIT_MODEL="${named}" is not a known provider. Known: ${MODEL_PROVIDERS.join(", ")}.`] };
  }
  const listed = candidates(env);
  const settings = callSettings(env);
  const detect = (provider: "lmstudio" | "ollama") => (provider === "lmstudio" ? detectLmStudio(env, settings) : detectOllama(env, settings));
  for (const provider of listed) {
    if (!configuredModel(provider, env) && (provider === "lmstudio" || provider === "ollama")) {
      const found = await detect(provider);
      if (found && !("note" in found)) return { model: found, notes };
      notes.push(found ? found.note : `${provider === "lmstudio" ? "LM Studio" : "Ollama"} did not answer at its configured address, and no model id is set for it. ${provider} is not used.`);
      continue;
    }
    const built = build(provider, "", env, named ? `RABBIT_MODEL=${provider}` : PROVIDER_SOURCE[provider]);
    if (built.model) return { model: built.model, notes };
    notes.push(`${built.reason} ${provider} is not used.`);
  }
  if (!named) {
    // Nothing configured could be built: a local server answering at its default address is what is left to try.
    for (const provider of ["lmstudio", "ollama"] as const) {
      if (listed.includes(provider)) continue;
      const found = await detect(provider);
      if (found && !("note" in found)) return { model: found, notes };
    }
  }
  return { model: null, notes };
}

export async function modelFromEnvAsync(env: NodeJS.ProcessEnv = process.env): Promise<LanguageModel | null> {
  return (await resolveModelFromEnv(env)).model;
}

/** How each provider came to be a candidate, for the sentence that says why it was passed over. */
const PROVIDER_SOURCE: Record<ModelProvider, string> = {
  ollama: "OLLAMA_HOST is set but the configuration",
  lmstudio: "LMSTUDIO_BASE_URL is set but the configuration",
  openrouter: "OPENROUTER_API_KEY is set but the configuration",
  venice: "VENICE_API_KEY is set but the configuration",
  anthropic: "ANTHROPIC_API_KEY is set but the configuration",
  openai: "OPENAI_API_KEY is set but the configuration",
  "openai-compat": "OPENAI_BASE_URL is set but the configuration",
  gemini: "GEMINI_API_KEY is set but the configuration",
};

export function modelConfigHelp(): string {
  return [
    "Set a provider and its model id, then restart the ledger.",
    "Keys: OPENROUTER_API_KEY, VENICE_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY; local servers: LMSTUDIO_BASE_URL (default http://127.0.0.1:1234/v1), OLLAMA_HOST, or OPENAI_BASE_URL for any OpenAI-compatible server.",
    "Model id: <PROVIDER>_MODEL (OPENROUTER_MODEL, VENICE_MODEL, ANTHROPIC_MODEL, OPENAI_MODEL, GEMINI_MODEL, LMSTUDIO_MODEL, OLLAMA_MODEL), taken from the provider's own model list. No id is assumed for a cloud provider; LM Studio and Ollama are asked what they have loaded when none is set.",
    `Or route by task weight with RABBIT_MODEL_LIGHT / RABBIT_MODEL_DEEP / RABBIT_MODEL_PANEL = provider:model, where provider is one of ${MODEL_PROVIDERS.join(", ")}.`,
    "Optional: RABBIT_MODEL_MAX_TOKENS caps the output of every call, RABBIT_MODEL_TIMEOUT_MS bounds it in time, ANTHROPIC_EFFORT sets Claude's effort.",
  ].join(" ");
}

/** Aborts when the campaign is terminated or the provider has not answered in time, whichever is first. */
function callSignal(settings: CallSettings, signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(settings.timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** A fetch that did not produce a response: say whether it was the clock, the analyst, or the network. */
function transportFailure(provider: string, settings: CallSettings, error: unknown, signal: AbortSignal | undefined): Error {
  if (signal?.aborted) return new Error(`The call to ${provider} was dropped because the run was terminated.`);
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return new Error(`No answer from ${provider} within ${settings.timeoutMs / 1000} seconds. Raise RABBIT_MODEL_TIMEOUT_MS if the model is only slow.`);
  }
  const cause = error instanceof Error ? (error.cause as { code?: unknown; message?: unknown } | undefined) : undefined;
  const detail = typeof cause?.code === "string" ? cause.code : typeof cause?.message === "string" ? cause.message : error instanceof Error ? error.message : String(error);
  return new Error(`Could not reach ${provider}: ${detail}.`);
}

async function post(provider: string, url: string, headers: Record<string, string>, body: unknown, settings: CallSettings, signal: AbortSignal | undefined): Promise<Response> {
  try {
    return await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: callSignal(settings, signal) });
  } catch (error) {
    throw transportFailure(provider, settings, error, signal);
  }
}

/** A reply body that is not JSON (a proxy's HTML error page, a cut connection) is reported as what it is. */
async function readJson<T>(provider: string, response: Response, settings: CallSettings, signal: AbortSignal | undefined): Promise<T> {
  let text = "";
  try {
    text = await response.text();
  } catch (error) {
    throw transportFailure(provider, settings, error, signal);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${provider} answered ${response.status} with something that is not JSON: ${text.replace(/\s+/g, " ").trim().slice(0, 160) || "(empty body)"}`);
  }
}

type OpenAiReply = {
  error?: { message?: unknown; code?: unknown } | string;
  choices?: {
    finish_reason?: string | null;
    message?: { content?: unknown; refusal?: unknown; reasoning?: unknown; reasoning_content?: unknown };
  }[];
  usage?: { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
};

/** Chat content is a string, or on some servers a list of typed parts; only text parts are the answer. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "")).join("");
}

/** Why an OpenAI-shaped reply carried no answer. The provider's own words where it gave any. */
function emptyOpenAiReply(provider: string, body: OpenAiReply, cap: number | null): string {
  if (body.error) {
    const message = typeof body.error === "string" ? body.error : typeof body.error.message === "string" ? body.error.message : JSON.stringify(body.error);
    return `${provider} answered with an error instead of a completion: ${message.replace(/\s+/g, " ").trim().slice(0, 240)}`;
  }
  const choice = body.choices?.[0];
  const finish = choice?.finish_reason ?? "none given";
  const refusal = choice?.message?.refusal;
  if (typeof refusal === "string" && refusal.trim()) return `The model refused: ${refusal.replace(/\s+/g, " ").trim().slice(0, 240)}`;
  const spent = body.usage?.completion_tokens;
  const reasoning = body.usage?.completion_tokens_details?.reasoning_tokens;
  const thought = Boolean(choice?.message?.reasoning || choice?.message?.reasoning_content) || (reasoning ?? 0) > 0;
  if (finish === "length") {
    const used = spent === undefined ? "its output budget" : `${spent} output tokens`;
    const onReasoning = reasoning === undefined ? (thought ? ", all of it on reasoning," : "") : ` (${reasoning} of them on reasoning)`;
    return `The model spent ${used}${onReasoning} and wrote no answer (finish_reason length${cap ? `, cap ${cap}` : ""}). Raise RABBIT_MODEL_MAX_TOKENS, or use a model or setting that reasons less.`;
  }
  if (finish === "content_filter") return "The provider withheld the reply (finish_reason content_filter).";
  return `Model returned no text (finish_reason ${finish}${thought ? "; it returned reasoning but no answer" : ""}).`;
}

function openAiCompatibleModel(options: {
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  settings: CallSettings;
  headers?: Record<string, string>;
}): LanguageModel {
  const base = normalizeBaseUrl(options.baseUrl);
  const auth = { authorization: `Bearer ${options.apiKey}` };
  // OpenAI's own API takes the cap as max_completion_tokens; the servers that copy its shape take max_tokens.
  const capField = options.provider === "openai" ? "max_completion_tokens" : "max_tokens";
  // Sent until a server says it does not take it: some models accept only their default temperature.
  let sendTemperature = true;
  return observed({
    id: `${options.provider}:${options.model}`,
    async probe() {
      try {
        if (options.provider === "openrouter") {
          // OpenRouter's model list answers without a key, so the key is checked where it is required.
          const key = await fetch(`${base}/key`, { headers: auth, signal: AbortSignal.timeout(5000) });
          if (!key.ok) return { reachable: false, detail: `OpenRouter did not accept the key (${key.status}): ${await failureDetail(key)}` };
        }
        const response = await fetch(`${base}/models`, { headers: auth, signal: AbortSignal.timeout(5000) });
        if (!response.ok) return { reachable: false, detail: `${options.provider} answered ${response.status} at /models: ${await failureDetail(response)}` };
        const body = (await response.json()) as { data?: { id: string }[] };
        const ids = body.data?.map((entry) => entry.id) ?? [];
        if (ids.length > 0 && !ids.includes(options.model)) {
          return { reachable: true, detail: `${options.provider} is up but does not list ${options.model}; it lists ${ids.length} models, among them ${ids.slice(0, 5).join(", ")}.` };
        }
        return { reachable: true, detail: `${options.provider} reachable.` };
      } catch (error) {
        return { reachable: false, detail: `${options.provider} unreachable at ${base}: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
    async complete(input) {
      const send = () =>
        post(
          options.provider,
          `${base}/chat/completions`,
          { ...auth, ...options.headers },
          {
            model: options.model,
            ...(sendTemperature ? { temperature: 0.2 } : {}),
            ...(options.settings.maxTokens ? { [capField]: options.settings.maxTokens } : {}),
            messages: [{ role: "system", content: input.system }, ...input.messages],
          },
          options.settings,
          input.signal,
        );
      let response = await send();
      if (!response.ok) {
        let failure = await requestFailure(response);
        if (sendTemperature && response.status === 400 && /temperature/i.test(failure.message)) {
          sendTemperature = false;
          response = await send();
          if (!response.ok) failure = await requestFailure(response);
        }
        if (!response.ok) throw failure;
      }
      const body = await readJson<OpenAiReply>(options.provider, response, options.settings, input.signal);
      const content = textOf(body.choices?.[0]?.message?.content);
      if (!content.trim()) throw new Error(emptyOpenAiReply(options.provider, body, options.settings.maxTokens));
      return content;
    },
  });
}

type FoundModel = LanguageModel | { note: string } | null;

/**
 * LM Studio's OpenAI-shaped list names every model on disk, loaded or not, and asking for one that
 * is not loaded makes the server load it. Its own list says which are loaded and which are
 * embedding models, so the model picked is one that is already in memory and can chat.
 */
async function detectLmStudio(env: NodeJS.ProcessEnv, settings: CallSettings): Promise<FoundModel> {
  const baseUrl = normalizeBaseUrl(env["LMSTUDIO_BASE_URL"] || LMSTUDIO_DEFAULT_BASE);
  const make = (model: string) => openAiCompatibleModel({ provider: "lmstudio", apiKey: env["LMSTUDIO_API_KEY"] || "lm-studio", baseUrl, model, settings });
  try {
    const native = await fetch(`${baseUrl.replace(/\/v1$/, "")}/api/v0/models`, { signal: AbortSignal.timeout(2500) });
    if (native.ok) {
      const body = (await native.json()) as { data?: { id?: string; type?: string; state?: string }[] };
      const chat = (body.data ?? []).filter((entry) => typeof entry.id === "string" && entry.type !== "embeddings");
      const loaded = chat.find((entry) => entry.state === "loaded");
      if (loaded?.id) return make(loaded.id);
      return { note: `LM Studio at ${baseUrl} has no chat model loaded${chat.length ? ` (it holds ${chat.length} on disk)` : ""}. Load one there, or set LMSTUDIO_MODEL. lmstudio is not used.` };
    }
  } catch {
    // An older server, or none: the OpenAI-shaped list below is the fallback.
  }
  try {
    const response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(2500) });
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: { id: string }[] };
    const model = body.data?.[0]?.id;
    return model ? make(model) : null;
  } catch {
    return null;
  }
}

async function detectOllama(env: NodeJS.ProcessEnv, settings: CallSettings): Promise<FoundModel> {
  const host = normalizeBaseUrl(env["OLLAMA_HOST"] || OLLAMA_DEFAULT_HOST);
  try {
    const response = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!response.ok) return null;
    const body = (await response.json()) as { models?: { name: string }[] };
    const name = body.models?.[0]?.name;
    if (!name) return { note: `Ollama at ${host} has no models pulled. Pull one, or set OLLAMA_MODEL. ollama is not used.` };
    return ollamaModel(host, name, settings);
  } catch {
    return null;
  }
}

type AnthropicReply = {
  content?: { type?: string; text?: string }[];
  stop_reason?: string | null;
  stop_details?: { category?: string | null; explanation?: string | null } | null;
  usage?: { output_tokens?: number; output_tokens_details?: { thinking_tokens?: number } };
};

function anthropicModel(options: { apiKey: string; model: string; baseUrl: string; effort: string | null; settings: CallSettings }): LanguageModel {
  const base = normalizeBaseUrl(options.baseUrl).replace(/\/v1$/, "");
  const headers = { "x-api-key": options.apiKey, "anthropic-version": "2023-06-01" };
  const maxTokens = options.settings.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS;
  return observed({
    id: `anthropic:${options.model}`,
    async probe() {
      try {
        const response = await fetch(`${base}/v1/models/${encodeURIComponent(options.model)}`, { headers, signal: AbortSignal.timeout(5000) });
        if (response.ok) return { reachable: true, detail: `Anthropic lists ${options.model}.` };
        const reason = await failureDetail(response);
        if (response.status !== 404) return { reachable: false, detail: `Anthropic answered ${response.status}: ${reason}` };
        // The model is unknown to this key. Say what the key can use, from Anthropic's own list.
        let offered = "";
        try {
          const list = await fetch(`${base}/v1/models?limit=100`, { headers, signal: AbortSignal.timeout(5000) });
          if (list.ok) {
            const body = (await list.json()) as { data?: { id?: string }[] };
            const ids = (body.data ?? []).flatMap((entry) => (typeof entry.id === "string" ? [entry.id] : []));
            if (ids.length > 0) offered = ` This key can use: ${ids.join(", ")}.`;
          }
        } catch {
          // The 404 is the finding; the list is a courtesy.
        }
        return { reachable: false, detail: `Anthropic does not offer ${options.model} to this key (${reason}).${offered}` };
      } catch (error) {
        return { reachable: false, detail: `Anthropic unreachable at ${base}: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
    async complete(input) {
      // No temperature, top_p or top_k: current Claude models refuse a request that sets them.
      const response = await post(
        "Anthropic",
        `${base}/v1/messages`,
        headers,
        {
          model: options.model,
          max_tokens: maxTokens,
          ...(options.effort ? { output_config: { effort: options.effort } } : {}),
          system: input.system,
          messages: input.messages,
        },
        options.settings,
        input.signal,
      );
      if (!response.ok) throw await requestFailure(response);
      const body = await readJson<AnthropicReply>("Anthropic", response, options.settings, input.signal);
      // A reply can open with thinking blocks; the answer is the text blocks, wherever they sit.
      const content = (body.content ?? []).map((block) => (block.type === "text" || block.type === undefined ? (block.text ?? "") : "")).join("");
      if (content.trim()) return content;
      if (body.stop_reason === "max_tokens") {
        const thinking = body.usage?.output_tokens_details?.thinking_tokens;
        throw new Error(
          `The model spent its whole output cap of ${maxTokens} tokens${thinking ? ` (${thinking} of them thinking)` : ""} and wrote no answer (stop_reason max_tokens). Raise RABBIT_MODEL_MAX_TOKENS${options.effort ? "" : ", or set ANTHROPIC_EFFORT=low so it thinks less"}.`,
        );
      }
      if (body.stop_reason === "refusal") {
        const why = [body.stop_details?.category, body.stop_details?.explanation].filter((part): part is string => typeof part === "string" && part.length > 0).join(": ");
        throw new Error(`The model declined the request (stop_reason refusal${why ? `; ${why}` : ""}).`);
      }
      throw new Error(`Model returned no text (stop_reason ${body.stop_reason ?? "none given"}).`);
    },
  });
}

type GeminiReply = {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string; finishMessage?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { candidatesTokenCount?: number; thoughtsTokenCount?: number };
};

/**
 * Google's Gemini API (generateContent). The key travels in the x-goog-api-key header, never in the
 * URL. No sampling parameters are sent: current models ignore temperature, and nothing here needs it.
 */
function geminiModel(options: { apiKey: string; model: string; baseUrl: string; settings: CallSettings }): LanguageModel {
  const base = normalizeBaseUrl(options.baseUrl);
  // The list names models as "models/<id>"; either spelling is accepted in configuration.
  const name = options.model.replace(/^models\//, "");
  const headers = { "x-goog-api-key": options.apiKey };
  return observed({
    id: `gemini:${name}`,
    async probe() {
      try {
        const response = await fetch(`${base}/models/${encodeURIComponent(name)}`, { headers, signal: AbortSignal.timeout(5000) });
        if (response.ok) {
          const model = (await response.json()) as { supportedGenerationMethods?: string[] };
          const methods = model.supportedGenerationMethods ?? [];
          if (methods.length > 0 && !methods.includes("generateContent")) {
            return { reachable: false, detail: `Gemini lists ${name}, but not for generateContent (it supports ${methods.join(", ")}).` };
          }
          return { reachable: true, detail: `Gemini lists ${name}.` };
        }
        const reason = await failureDetail(response);
        if (response.status !== 404) return { reachable: false, detail: `Gemini answered ${response.status}: ${reason}` };
        let offered = "";
        try {
          const list = await fetch(`${base}/models?pageSize=1000`, { headers, signal: AbortSignal.timeout(5000) });
          if (list.ok) {
            const body = (await list.json()) as { models?: { name?: string; supportedGenerationMethods?: string[] }[] };
            const ids = (body.models ?? []).flatMap((entry) =>
              typeof entry.name === "string" && (entry.supportedGenerationMethods ?? []).includes("generateContent") ? [entry.name.replace(/^models\//, "")] : [],
            );
            if (ids.length > 0) offered = ` This key can use ${ids.length} models for generateContent, among them ${ids.slice(0, 8).join(", ")}.`;
          }
        } catch {
          // The 404 is the finding; the list is a courtesy.
        }
        return { reachable: false, detail: `Gemini does not offer ${name} to this key (${reason}).${offered}` };
      } catch (error) {
        return { reachable: false, detail: `Gemini unreachable at ${base}: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
    async complete(input) {
      const response = await post(
        "Gemini",
        `${base}/models/${encodeURIComponent(name)}:generateContent`,
        headers,
        {
          systemInstruction: { parts: [{ text: input.system }] },
          contents: input.messages.map((message) => ({ role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }] })),
          // JSON mode. Without it Gemini takes a reply shaped like {"action":"tool",...} for an attempt to call
          // a function, finds none declared, and returns no text at all (finishReason MALFORMED_FUNCTION_CALL):
          // one call in four on the first live run, none in eight with this set.
          generationConfig: { responseMimeType: "application/json", ...(options.settings.maxTokens ? { maxOutputTokens: options.settings.maxTokens } : {}) },
        },
        options.settings,
        input.signal,
      );
      if (!response.ok) throw await requestFailure(response);
      const body = await readJson<GeminiReply>("Gemini", response, options.settings, input.signal);
      const candidate = body.candidates?.[0];
      // Thought parts are the model's reasoning summary, not its answer.
      const content = (candidate?.content?.parts ?? []).map((part) => (part.thought ? "" : (part.text ?? ""))).join("");
      if (content.trim()) return content;
      if (body.promptFeedback?.blockReason) throw new Error(`Gemini blocked the prompt (blockReason ${body.promptFeedback.blockReason}).`);
      const finish = candidate?.finishReason ?? "none given";
      if (finish === "MALFORMED_FUNCTION_CALL") {
        // The model wrote its reply and Gemini took it for a call to a function, which this request never
        // declares. The reply is not lost: Gemini quotes it in finishMessage ("Malformed function call:
        // call:{...}"). JSON mode makes this rare; when it still happens, what the model wrote is its answer.
        const written = candidate?.finishMessage ?? "";
        const at = written.indexOf("{");
        if (at >= 0) return written.slice(at);
      }
      if (finish === "MAX_TOKENS") {
        const thoughts = body.usageMetadata?.thoughtsTokenCount;
        throw new Error(
          `The model reached its output cap${options.settings.maxTokens ? ` of ${options.settings.maxTokens} tokens` : ""}${thoughts ? ` (${thoughts} tokens went to thinking)` : ""} and wrote no answer (finishReason MAX_TOKENS). Raise RABBIT_MODEL_MAX_TOKENS.`,
        );
      }
      throw new Error(`Model returned no text (finishReason ${finish}${candidate?.finishMessage ? `: ${candidate.finishMessage.replace(/\s+/g, " ").slice(0, 160)}` : ""}).`);
    },
  });
}

function ollamaModel(host: string, model: string, settings: CallSettings): LanguageModel {
  const base = normalizeBaseUrl(host);
  return observed({
    id: `ollama:${model}`,
    async probe() {
      try {
        const response = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(3000) });
        if (!response.ok) return { reachable: false, detail: `Ollama answered ${response.status} at ${base}.` };
        const body = (await response.json()) as { models?: { name: string }[] };
        const names = body.models?.map((entry) => entry.name) ?? [];
        const wanted = model.includes(":") ? model : `${model}:latest`;
        if (!names.includes(wanted) && !names.includes(model)) {
          return {
            reachable: false,
            detail: names.length === 0 ? `Ollama is running at ${base} but has no models pulled. Run: ollama pull ${model}` : `Ollama does not have ${model}; pulled: ${names.join(", ")}.`,
          };
        }
        return { reachable: true, detail: `Ollama reachable with ${model}.` };
      } catch (error) {
        return { reachable: false, detail: `Ollama unreachable at ${base}: ${error instanceof Error ? error.message : String(error)}. Start it with: ollama serve` };
      }
    },
    async complete(input) {
      const response = await post(
        "Ollama",
        `${base}/api/chat`,
        {},
        {
          model,
          stream: false,
          format: "json",
          options: { temperature: 0.2, ...(settings.maxTokens ? { num_predict: settings.maxTokens } : {}) },
          messages: [{ role: "system", content: input.system }, ...input.messages],
        },
        settings,
        input.signal,
      );
      if (!response.ok) throw await requestFailure(response);
      const body = await readJson<{ message?: { content?: string }; done_reason?: string }>("Ollama", response, settings, input.signal);
      const content = body.message?.content;
      if (!content?.trim()) throw new Error(`Model returned no text${body.done_reason ? ` (done_reason ${body.done_reason})` : ""}.`);
      return content;
    },
  });
}

/** The provider's own explanation from a failed response: the message inside its error object, else the body. */
async function failureDetail(response: Response): Promise<string> {
  let detail = "";
  try {
    const text = await response.text();
    try {
      const body = JSON.parse(text) as { error?: unknown; message?: unknown; detail?: unknown };
      const inner = body.error && typeof body.error === "object" ? (body.error as { message?: unknown }).message : (body.error ?? body.message ?? body.detail);
      detail = typeof inner === "string" ? inner : text;
    } catch {
      detail = text;
    }
  } catch {
    detail = "";
  }
  return detail.replace(/\s+/g, " ").trim().slice(0, 240) || "no reason given";
}

/** The provider's own explanation (an out-of-memory loader, a bad key, a missing model) belongs on the ledger, not just the status code. */
async function requestFailure(response: Response): Promise<Error> {
  const detail = await failureDetail(response);
  return new Error(`Model request failed (${response.status})${detail === "no reason given" ? "." : `: ${detail}`}`);
}

/**
 * A reachability probe that only pings the server said "green" while every completion failed with
 * an out-of-memory loader. Health must reflect observed outcomes: the model remembers its last
 * completion result, and a failure more recent than the last success (within ten minutes) is
 * reported as unreachable with the provider's own reason. A call dropped because the analyst
 * terminated the run is not the provider's failure and is not remembered.
 */
function observed(model: LanguageModel): LanguageModel {
  let lastFailure: { at: number; message: string } | null = null;
  let lastSuccessAt = 0;
  const probe = model.probe;
  return {
    id: model.id,
    async probe() {
      const base = probe ? await probe() : { reachable: true, detail: "Configured (not probed)." };
      if (!base.reachable) return base;
      if (lastFailure && lastFailure.at > lastSuccessAt && Date.now() - lastFailure.at < 10 * 60_000) {
        return { reachable: false, detail: `Last completion at ${new Date(lastFailure.at).toISOString().slice(11, 19)} UTC failed: ${lastFailure.message}` };
      }
      return base;
    },
    async complete(input) {
      try {
        const content = await model.complete(input);
        lastSuccessAt = Date.now();
        return content;
      } catch (error) {
        if (!input.signal?.aborted) lastFailure = { at: Date.now(), message: error instanceof Error ? error.message : String(error) };
        throw error;
      }
    },
  };
}
