import { describe, expect, test } from "vitest";
import { modelFromEnv, normalizeBaseUrl } from "../src/model.js";

describe("normalizeBaseUrl", () => {
  test("adds a scheme to bare host:port like OLLAMA_HOST=127.0.0.1:11434", () => {
    expect(normalizeBaseUrl("127.0.0.1:11434")).toBe("http://127.0.0.1:11434");
    expect(normalizeBaseUrl("localhost:1234/v1/")).toBe("http://localhost:1234/v1");
    expect(normalizeBaseUrl("https://openrouter.ai/api/v1/")).toBe("https://openrouter.ai/api/v1");
  });

  test("ollama host without scheme yields a fetchable model id", () => {
    const model = modelFromEnv({ OLLAMA_HOST: "127.0.0.1:11434", OLLAMA_MODEL: "llama3.1" });
    expect(model?.id).toBe("ollama:llama3.1");
  });
});

describe("observed health", () => {
  test("a model whose last completion failed reports unreachable with the provider's reason, even when the server pings", async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      const target = String(url);
      calls.push(target);
      if (target.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "llama3.2:3b" }] }), { status: 200 });
      return new Response(JSON.stringify({ error: "llama-server process has terminated: cudaMalloc failed: out of memory" }), { status: 500 });
    }) as typeof fetch;
    try {
      const model = modelFromEnv({ OLLAMA_HOST: "127.0.0.1:11434", OLLAMA_MODEL: "llama3.2:3b" })!;
      expect((await model.probe!()).reachable).toBe(true);
      await expect(model.complete({ system: "s", messages: [{ role: "user", content: "u" }] })).rejects.toThrow(/out of memory/);
      const after = await model.probe!();
      expect(after.reachable).toBe(false);
      expect(after.detail).toContain("cudaMalloc failed");
      expect(after.detail).toContain("Last completion at");
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("modelFromEnv", () => {
  test("selects OpenRouter when key is set", () => {
    const model = modelFromEnv({
      OPENROUTER_API_KEY: "sk-test",
      OPENROUTER_MODEL: "anthropic/claude-sonnet-4",
    });
    expect(model?.id).toBe("openrouter:anthropic/claude-sonnet-4");
  });

  test("selects Venice when key is set", () => {
    const model = modelFromEnv({
      VENICE_API_KEY: "vn-test",
    });
    expect(model?.id).toBe("venice:llama-3.3-70b");
  });

  test("selects LM Studio with explicit model", () => {
    const model = modelFromEnv({
      LMSTUDIO_MODEL: "meta-llama-3.1-8b",
    });
    expect(model?.id).toBe("lmstudio:meta-llama-3.1-8b");
  });

  test("OpenRouter wins over OpenAI when both keys exist", () => {
    const model = modelFromEnv({
      OPENROUTER_API_KEY: "or",
      OPENAI_API_KEY: "oa",
    });
    expect(model?.id.startsWith("openrouter:")).toBe(true);
  });
});
