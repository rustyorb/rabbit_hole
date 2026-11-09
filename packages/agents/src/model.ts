export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export type ModelProbe = { reachable: boolean; detail: string };

export type LanguageModel = {
  id: string;
  complete(input: { system: string; messages: ChatMessage[] }): Promise<string>;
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
      calls.push(input);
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

export function modelFromEnv(env: NodeJS.ProcessEnv = process.env): LanguageModel | null {
  const provider = env["RABBIT_MODEL"]?.toLowerCase();

  if (provider === "openrouter" || env["OPENROUTER_API_KEY"]) {
    if (env["OPENROUTER_API_KEY"]) return openRouterModel(env, env["OPENROUTER_API_KEY"]);
    if (provider === "openrouter") return null;
  }
  if (provider === "venice" || env["VENICE_API_KEY"]) {
    if (env["VENICE_API_KEY"]) return veniceModel(env, env["VENICE_API_KEY"]);
    if (provider === "venice") return null;
  }
  if (provider === "lmstudio" || env["LMSTUDIO_BASE_URL"] || env["LMSTUDIO_MODEL"]) {
    return lmStudioModel(env);
  }
  if (provider === "ollama" || env["OLLAMA_HOST"]) {
    return ollamaModel(normalizeBaseUrl(env["OLLAMA_HOST"] || "http://127.0.0.1:11434"), env["OLLAMA_MODEL"] || "llama3.1");
  }
  if (provider === "anthropic" || env["ANTHROPIC_API_KEY"]) {
    if (env["ANTHROPIC_API_KEY"]) {
      return anthropicModel(env["ANTHROPIC_API_KEY"], env["ANTHROPIC_MODEL"] || "claude-sonnet-4-5");
    }
    if (provider === "anthropic") return null;
  }
  if (provider === "openai" || env["OPENAI_API_KEY"]) {
    if (env["OPENAI_API_KEY"]) {
      return openAiCompatibleModel({
        provider: "openai",
        apiKey: env["OPENAI_API_KEY"],
        baseUrl: env["OPENAI_BASE_URL"] || "https://api.openai.com/v1",
        model: env["OPENAI_MODEL"] || "gpt-4.1-mini",
      });
    }
    if (provider === "openai") return null;
  }
  if (env["OPENAI_BASE_URL"]) {
    return openAiCompatibleModel({
      provider: "openai-compat",
      apiKey: env["OPENAI_API_KEY"] || "local",
      baseUrl: normalizeBaseUrl(env["OPENAI_BASE_URL"]),
      model: env["OPENAI_MODEL"] || "llama3.1",
    });
  }

  return null;
}

export async function modelFromEnvAsync(env: NodeJS.ProcessEnv = process.env): Promise<LanguageModel | null> {
  const direct = modelFromEnv(env);
  const ollamaUnpinned = direct?.id.startsWith("ollama:") && !env["OLLAMA_MODEL"];
  if (direct && direct.id !== "lmstudio:local-model" && !ollamaUnpinned) return direct;

  if (!ollamaUnpinned) {
    const lmStudio = await detectLmStudio(env);
    if (lmStudio) return lmStudio;
    if (direct) return direct;
  }

  const host = normalizeBaseUrl(env["OLLAMA_HOST"] || "http://127.0.0.1:11434");
  try {
    const response = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { models?: { name: string }[] };
    const name = env["OLLAMA_MODEL"] ?? body.models?.[0]?.name ?? "llama3.1";
    return ollamaModel(host, name);
  } catch {
    return direct ?? null;
  }
}

export function modelConfigHelp(): string {
  return [
    "Set one provider and restart the ledger:",
    "OPENROUTER_API_KEY (+ OPENROUTER_MODEL)",
    "VENICE_API_KEY (+ VENICE_MODEL)",
    "LMSTUDIO_BASE_URL or LMSTUDIO_MODEL (OpenAI-compatible, default http://127.0.0.1:1234/v1)",
    "ANTHROPIC_API_KEY, OPENAI_API_KEY, OLLAMA_HOST, or auto-detect LM Studio / Ollama.",
    "Route by task weight with RABBIT_MODEL_LIGHT / RABBIT_MODEL_DEEP / RABBIT_MODEL_PANEL = provider:model (ollama:llama3.2:3b, openrouter:openai/gpt-4o-mini, venice:llama-3.3-70b, lmstudio:<id>, anthropic:<id>, openai:<id>).",
  ].join(" ");
}

export const MODEL_PROVIDERS = ["ollama", "lmstudio", "openrouter", "venice", "anthropic", "openai", "openai-compat"] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

/**
 * Builds a model from a lane spec "provider:model" (the model part may itself contain colons, as in
 * "ollama:llama3.2:3b"). Credentials and hosts come from the same env variables the single-model
 * path uses, so a spec never carries a secret. Returns null, with a reason, when the provider has no
 * credentials; a misconfigured lane is reported, never silently replaced by another provider.
 */
export function modelFromSpec(spec: string, env: NodeJS.ProcessEnv = process.env): { model: LanguageModel | null; reason: string } {
  const trimmed = spec.trim();
  const colon = trimmed.indexOf(":");
  const provider = (colon < 0 ? trimmed : trimmed.slice(0, colon)).toLowerCase() as ModelProvider;
  const name = colon < 0 ? "" : trimmed.slice(colon + 1).trim();
  if (!(MODEL_PROVIDERS as readonly string[]).includes(provider)) {
    return { model: null, reason: `Unknown provider "${provider}" in "${spec}". Known: ${MODEL_PROVIDERS.join(", ")}.` };
  }
  switch (provider) {
    case "ollama":
      return { model: ollamaModel(normalizeBaseUrl(env["OLLAMA_HOST"] || "http://127.0.0.1:11434"), name || env["OLLAMA_MODEL"] || "llama3.1"), reason: "" };
    case "lmstudio":
      return { model: lmStudioModel({ ...env, LMSTUDIO_MODEL: name || env["LMSTUDIO_MODEL"] || "local-model" }), reason: "" };
    case "openrouter":
      if (!env["OPENROUTER_API_KEY"]) return { model: null, reason: `Lane "${spec}" needs OPENROUTER_API_KEY.` };
      return { model: openRouterModel({ ...env, OPENROUTER_MODEL: name || env["OPENROUTER_MODEL"] }, env["OPENROUTER_API_KEY"]), reason: "" };
    case "venice":
      if (!env["VENICE_API_KEY"]) return { model: null, reason: `Lane "${spec}" needs VENICE_API_KEY.` };
      return { model: veniceModel({ ...env, VENICE_MODEL: name || env["VENICE_MODEL"] }, env["VENICE_API_KEY"]), reason: "" };
    case "anthropic":
      if (!env["ANTHROPIC_API_KEY"]) return { model: null, reason: `Lane "${spec}" needs ANTHROPIC_API_KEY.` };
      return { model: anthropicModel(env["ANTHROPIC_API_KEY"], name || env["ANTHROPIC_MODEL"] || "claude-sonnet-4-5"), reason: "" };
    case "openai":
      if (!env["OPENAI_API_KEY"]) return { model: null, reason: `Lane "${spec}" needs OPENAI_API_KEY.` };
      return {
        model: openAiCompatibleModel({
          provider: "openai",
          apiKey: env["OPENAI_API_KEY"],
          baseUrl: env["OPENAI_BASE_URL"] || "https://api.openai.com/v1",
          model: name || env["OPENAI_MODEL"] || "gpt-4.1-mini",
        }),
        reason: "",
      };
    case "openai-compat":
      if (!env["OPENAI_BASE_URL"]) return { model: null, reason: `Lane "${spec}" needs OPENAI_BASE_URL.` };
      return {
        model: openAiCompatibleModel({
          provider: "openai-compat",
          apiKey: env["OPENAI_API_KEY"] || "local",
          baseUrl: normalizeBaseUrl(env["OPENAI_BASE_URL"]),
          model: name || env["OPENAI_MODEL"] || "llama3.1",
        }),
        reason: "",
      };
  }
}

function openAiCompatibleModel(options: {
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  headers?: Record<string, string>;
}): LanguageModel {
  return observed({
    id: `${options.provider}:${options.model}`,
    async probe() {
      try {
        const response = await fetch(`${normalizeBaseUrl(options.baseUrl)}/models`, {
          headers: { authorization: `Bearer ${options.apiKey}` },
          signal: AbortSignal.timeout(3000),
        });
        if (!response.ok) return { reachable: false, detail: `${options.provider} answered ${response.status} at /models.` };
        const body = (await response.json()) as { data?: { id: string }[] };
        const ids = body.data?.map((entry) => entry.id) ?? [];
        if (ids.length > 0 && !ids.includes(options.model)) {
          return { reachable: true, detail: `${options.provider} is up but does not list ${options.model}; available: ${ids.slice(0, 5).join(", ")}.` };
        }
        return { reachable: true, detail: `${options.provider} reachable.` };
      } catch (error) {
        return { reachable: false, detail: `${options.provider} unreachable at ${normalizeBaseUrl(options.baseUrl)}: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
    async complete(input) {
      const response = await fetch(`${normalizeBaseUrl(options.baseUrl)}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          "content-type": "application/json",
          ...options.headers,
        },
        body: JSON.stringify({
          model: options.model,
          temperature: 0.2,
          messages: [{ role: "system", content: input.system }, ...input.messages],
        }),
      });
      if (!response.ok) throw await requestFailure(response);
      const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
      const content = body.choices?.[0]?.message?.content;
      if (!content) throw new Error("Model returned an empty completion.");
      return content;
    },
  });
}

function openRouterModel(env: NodeJS.ProcessEnv, apiKey: string): LanguageModel {
  return openAiCompatibleModel({
    provider: "openrouter",
    apiKey,
    baseUrl: env["OPENROUTER_BASE_URL"] || "https://openrouter.ai/api/v1",
    model: env["OPENROUTER_MODEL"] || env["RABBIT_MODEL_ID"] || "openai/gpt-4o-mini",
    headers: {
      ...(env["OPENROUTER_HTTP_REFERER"] ? { "HTTP-Referer": env["OPENROUTER_HTTP_REFERER"] } : {}),
      "X-Title": env["OPENROUTER_APP_TITLE"] || "RABBIT//HOLE",
    },
  });
}

function veniceModel(env: NodeJS.ProcessEnv, apiKey: string): LanguageModel {
  return openAiCompatibleModel({
    provider: "venice",
    apiKey,
    baseUrl: env["VENICE_BASE_URL"] || "https://api.venice.ai/api/v1",
    model: env["VENICE_MODEL"] || env["RABBIT_MODEL_ID"] || "llama-3.3-70b",
  });
}

function lmStudioModel(env: NodeJS.ProcessEnv): LanguageModel {
  return openAiCompatibleModel({
    provider: "lmstudio",
    apiKey: env["LMSTUDIO_API_KEY"] || "lm-studio",
    baseUrl: normalizeBaseUrl(env["LMSTUDIO_BASE_URL"] || "http://127.0.0.1:1234/v1"),
    model: env["LMSTUDIO_MODEL"] || env["RABBIT_MODEL_ID"] || "local-model",
  });
}

async function detectLmStudio(env: NodeJS.ProcessEnv): Promise<LanguageModel | null> {
  const baseUrl = normalizeBaseUrl(env["LMSTUDIO_BASE_URL"] || "http://127.0.0.1:1234/v1");
  const explicit = env["LMSTUDIO_MODEL"] || env["RABBIT_MODEL_ID"];
  if (explicit) return lmStudioModel(env);
  try {
    const response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: { id: string }[] };
    const model = body.data?.[0]?.id;
    if (!model) return null;
    return openAiCompatibleModel({
      provider: "lmstudio",
      apiKey: env["LMSTUDIO_API_KEY"] || "lm-studio",
      baseUrl,
      model,
    });
  } catch {
    return null;
  }
}

function anthropicModel(apiKey: string, model: string): LanguageModel {
  return observed({
    id: `anthropic:${model}`,
    async complete(input) {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model,
          max_tokens: 1400,
          temperature: 0.2,
          system: input.system,
          messages: input.messages,
        }),
      });
      if (!response.ok) throw await requestFailure(response);
      const body = (await response.json()) as { content?: { text?: string }[] };
      const content = body.content?.map((block) => block.text ?? "").join("") ?? "";
      if (!content) throw new Error("Model returned an empty completion.");
      return content;
    },
  });
}

function ollamaModel(host: string, model: string): LanguageModel {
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
      const response = await fetch(`${normalizeBaseUrl(host)}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          stream: false,
          format: "json",
          options: { temperature: 0.2 },
          messages: [{ role: "system", content: input.system }, ...input.messages],
        }),
      });
      if (!response.ok) throw await requestFailure(response);
      const body = (await response.json()) as { message?: { content?: string } };
      const content = body.message?.content;
      if (!content) throw new Error("Model returned an empty completion.");
      return content;
    },
  });
}

/** The provider's own explanation (an out-of-memory loader, a bad key, a missing model) belongs on the ledger, not just the status code. */
async function requestFailure(response: Response): Promise<Error> {
  let detail = "";
  try {
    const text = await response.text();
    try {
      const body = JSON.parse(text) as { error?: unknown; message?: unknown };
      const inner = body.error && typeof body.error === "object" ? (body.error as { message?: unknown }).message : body.error ?? body.message;
      detail = typeof inner === "string" ? inner : text;
    } catch {
      detail = text;
    }
  } catch {
    detail = "";
  }
  const snippet = detail.replace(/\s+/g, " ").trim().slice(0, 240);
  return new Error(`Model request failed (${response.status})${snippet ? `: ${snippet}` : "."}`);
}

/**
 * A reachability probe that only pings the server said "green" while every completion failed with
 * an out-of-memory loader. Health must reflect observed outcomes: the model remembers its last
 * completion result, and a failure more recent than the last success (within ten minutes) is
 * reported as unreachable with the provider's own reason.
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
        return { reachable: false, detail: `Last completion at ${new Date(lastFailure.at).toISOString().slice(11, 19)} failed: ${lastFailure.message}` };
      }
      return base;
    },
    async complete(input) {
      try {
        const content = await model.complete(input);
        lastSuccessAt = Date.now();
        return content;
      } catch (error) {
        lastFailure = { at: Date.now(), message: error instanceof Error ? error.message : String(error) };
        throw error;
      }
    },
  };
}
