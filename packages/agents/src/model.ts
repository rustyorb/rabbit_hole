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
  if (env["ANTHROPIC_API_KEY"]) {
    return anthropicModel(env["ANTHROPIC_API_KEY"], env["ANTHROPIC_MODEL"] || "claude-sonnet-4-5");
  }
  if (env["OPENAI_API_KEY"]) {
    return openAiModel({
      apiKey: env["OPENAI_API_KEY"],
      baseUrl: env["OPENAI_BASE_URL"] || "https://api.openai.com/v1",
      model: env["OPENAI_MODEL"] || "gpt-4.1-mini",
    });
  }
  if (env["OPENAI_BASE_URL"]) {
    return openAiModel({
      apiKey: env["OPENAI_API_KEY"] || "ollama",
      baseUrl: env["OPENAI_BASE_URL"],
      model: env["OPENAI_MODEL"] || "llama3.1",
    });
  }
  if (env["OLLAMA_HOST"] || env["RABBIT_MODEL"] === "ollama") {
    return ollamaModel(env["OLLAMA_HOST"] || "http://127.0.0.1:11434", env["OLLAMA_MODEL"] || "llama3.1");
  }
  return null;
}

export async function modelFromEnvAsync(env: NodeJS.ProcessEnv = process.env): Promise<LanguageModel | null> {
  const direct = modelFromEnv(env);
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

function openAiModel(options: { apiKey: string; baseUrl: string; model: string }): LanguageModel {
  return {
    id: `openai:${options.model}`,
    async complete(input) {
      const response = await fetch(`${options.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          "content-type": "application/json",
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
