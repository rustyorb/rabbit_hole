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
    "ANTHROPIC_API_KEY, OPENAI_API_KEY, OLLAMA_HOST, or auto-detect LM Studio / Ollama",
  ].join(" ");
}

function openAiCompatibleModel(options: {
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  headers?: Record<string, string>;
}): LanguageModel {
  return {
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
      if (!response.ok) throw new Error(`Model request failed (${response.status}).`);
      const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
      const content = body.choices?.[0]?.message?.content;
      if (!content) throw new Error("Model returned an empty completion.");
      return content;
    },
  };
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
  return {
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
      if (!response.ok) throw new Error(`Model request failed (${response.status}).`);
      const body = (await response.json()) as { content?: { text?: string }[] };
      const content = body.content?.map((block) => block.text ?? "").join("") ?? "";
      if (!content) throw new Error("Model returned an empty completion.");
      return content;
    },
  };
}

function ollamaModel(host: string, model: string): LanguageModel {
  const base = normalizeBaseUrl(host);
  return {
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
      if (!response.ok) throw new Error(`Model request failed (${response.status}).`);
      const body = (await response.json()) as { message?: { content?: string } };
      const content = body.message?.content;
      if (!content) throw new Error("Model returned an empty completion.");
      return content;
    },
  };
}
