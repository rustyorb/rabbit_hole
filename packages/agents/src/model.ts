export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export type LanguageModel = {
  id: string;
  complete(input: { system: string; messages: ChatMessage[] }): Promise<string>;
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
    return ollamaModel(env["OLLAMA_HOST"] || "http://127.0.0.1:11434", env["OLLAMA_MODEL"] || "llama3.1");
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
      baseUrl: env["OPENAI_BASE_URL"],
      model: env["OPENAI_MODEL"] || "llama3.1",
    });
  }

  return null;
}

export async function modelFromEnvAsync(env: NodeJS.ProcessEnv = process.env): Promise<LanguageModel | null> {
  const direct = modelFromEnv(env);
  if (direct && direct.id !== "lmstudio:local-model") return direct;

  const lmStudio = await detectLmStudio(env);
  if (lmStudio) return lmStudio;

  if (direct) return direct;

  const host = env["OLLAMA_HOST"] || "http://127.0.0.1:11434";
  try {
    const response = await fetch(`${host.replace(/\/$/, "")}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { models?: { name: string }[] };
    const name = body.models?.[0]?.name ?? env["OLLAMA_MODEL"] ?? "llama3.1";
    return ollamaModel(host, name);
  } catch {
    return null;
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
    async complete(input) {
      const response = await fetch(`${options.baseUrl.replace(/\/$/, "")}/chat/completions`, {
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
    baseUrl: env["LMSTUDIO_BASE_URL"] || "http://127.0.0.1:1234/v1",
    model: env["LMSTUDIO_MODEL"] || env["RABBIT_MODEL_ID"] || "local-model",
  });
}

async function detectLmStudio(env: NodeJS.ProcessEnv): Promise<LanguageModel | null> {
  const baseUrl = env["LMSTUDIO_BASE_URL"] || "http://127.0.0.1:1234/v1";
  const explicit = env["LMSTUDIO_MODEL"] || env["RABBIT_MODEL_ID"];
  if (explicit) return lmStudioModel(env);
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/models`, { signal: AbortSignal.timeout(2000) });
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
  return {
    id: `ollama:${model}`,
    async complete(input) {
      const response = await fetch(`${host.replace(/\/$/, "")}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          stream: false,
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
