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
