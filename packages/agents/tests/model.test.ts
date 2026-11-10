import { afterEach, describe, expect, test } from "vitest";
import { modelFromEnv, modelFromSpec, normalizeBaseUrl, resolveModelFromEnv, MODEL_PROVIDERS } from "../src/model.js";

/**
 * Every provider reply in this file is a shape that came back from the real service on
 * 2026-11-09, trimmed (signatures and ids shortened). Where a shape is taken from the provider's
 * documentation instead, the test says so.
 */
type Call = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null };

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});

/** Replaces fetch with a responder and records every request, with header names lower-cased. */
function stubFetch(respond: (call: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[name.toLowerCase()] = value;
    const call: Call = { url: String(input), method: init?.method ?? "GET", headers, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null };
    calls.push(call);
    if (init?.signal?.aborted) throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
    return respond(call);
  }) as typeof fetch;
  return calls;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ask = { system: "contract", messages: [{ role: "user" as const, content: "Objective" }] };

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
    stubFetch((call) => {
      if (call.url.endsWith("/api/tags")) return json({ models: [{ name: "llama3.2:3b" }] });
      return json({ error: "llama-server process has terminated: cudaMalloc failed: out of memory" }, 500);
    });
    const model = modelFromEnv({ OLLAMA_HOST: "127.0.0.1:11434", OLLAMA_MODEL: "llama3.2:3b" })!;
    expect((await model.probe!()).reachable).toBe(true);
    await expect(model.complete(ask)).rejects.toThrow(/out of memory/);
    const after = await model.probe!();
    expect(after.reachable).toBe(false);
    expect(after.detail).toContain("cudaMalloc failed");
    expect(after.detail).toMatch(/Last completion at \d\d:\d\d:\d\d UTC failed/);
  });

  test("a key with no credits lists models and fails every chat: the lane is down with OpenAI's own sentence", async () => {
    // GET /v1/models answered 200 with 101 models; POST /v1/chat/completions answered this 429.
    stubFetch((call) =>
      call.method === "GET"
        ? json({ object: "list", data: [{ id: "gpt-5-nano", object: "model" }] })
        : json(
            { error: { message: "You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.", type: "insufficient_quota", param: null, code: "credit_balance_exhausted" } },
            429,
          ),
    );
    const model = modelFromSpec("openai:gpt-5-nano", { OPENAI_API_KEY: "k" }).model!;
    expect((await model.probe!()).reachable).toBe(true);
    await expect(model.complete(ask)).rejects.toThrow("Model request failed (429): You have no credits remaining.");
    const after = await model.probe!();
    expect(after.reachable).toBe(false);
    expect(after.detail).toContain("You have no credits remaining");
  });
});

describe("model selection", () => {
  test("a provider is used when its key and its model id are both configured", () => {
    expect(modelFromEnv({ OPENROUTER_API_KEY: "sk-test", OPENROUTER_MODEL: "mistralai/mistral-nemo" })?.id).toBe("openrouter:mistralai/mistral-nemo");
    expect(modelFromEnv({ VENICE_API_KEY: "vn-test", VENICE_MODEL: "llama-3.2-3b" })?.id).toBe("venice:llama-3.2-3b");
    expect(modelFromEnv({ LMSTUDIO_MODEL: "meta-llama-3.1-8b" })?.id).toBe("lmstudio:meta-llama-3.1-8b");
    expect(modelFromEnv({ GEMINI_API_KEY: "g", GEMINI_MODEL: "models/gemini-3.5-flash-lite" })?.id).toBe("gemini:gemini-3.5-flash-lite");
  });

  test("OpenRouter wins over OpenAI when both are fully configured", () => {
    const model = modelFromEnv({ OPENROUTER_API_KEY: "or", OPENROUTER_MODEL: "a/b", OPENAI_API_KEY: "oa", OPENAI_MODEL: "c" });
    expect(model?.id).toBe("openrouter:a/b");
  });

  test("no model id is assumed for a cloud provider: a key alone builds nothing, and the reason names the variable to set", async () => {
    expect(modelFromEnv({ VENICE_API_KEY: "vn-test" })).toBeNull();
    expect(modelFromEnv({ ANTHROPIC_API_KEY: "sk-ant" })).toBeNull();
    const resolved = await resolveModelFromEnv({ RABBIT_MODEL: "anthropic", ANTHROPIC_API_KEY: "sk-ant" });
    expect(resolved.model).toBeNull();
    expect(resolved.notes).toEqual([expect.stringContaining("names no model. Set ANTHROPIC_MODEL")]);
    expect(resolved.notes[0]).toContain("anthropic is not used");
    const spec = modelFromSpec("gemini:", { GEMINI_API_KEY: "g" });
    expect(spec.model).toBeNull();
    expect(spec.reason).toContain("GEMINI_MODEL");
  });

  test("a key with no model id is passed over, with a note, for the next provider that is fully configured", async () => {
    const resolved = await resolveModelFromEnv({ OPENROUTER_API_KEY: "or", VENICE_API_KEY: "vn", VENICE_MODEL: "llama-3.2-3b" });
    expect(resolved.model?.id).toBe("venice:llama-3.2-3b");
    expect(resolved.notes).toEqual([expect.stringContaining("OPENROUTER_API_KEY is set but the configuration names no model")]);
  });

  test("every provider in the list builds from a lane spec, and an unknown one is refused by name", () => {
    const env = { OPENROUTER_API_KEY: "k", VENICE_API_KEY: "k", ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k", OPENAI_BASE_URL: "http://127.0.0.1:9/v1", GEMINI_API_KEY: "k" };
    for (const provider of MODEL_PROVIDERS) expect(modelFromSpec(`${provider}:some-model`, env).model?.id).toBe(`${provider}:some-model`);
    expect(modelFromSpec("gemini:x", {}).reason).toContain("GEMINI_API_KEY");
    expect(modelFromSpec("nope:x", env).reason).toContain("Known: ollama, lmstudio, openrouter, venice, anthropic, openai, openai-compat, gemini");
  });
});

describe("LM Studio detection", () => {
  // GET /api/v0/models on the owner's LM Studio: the chat model and an embedding model were loaded, 35 others were on disk.
  const native = {
    object: "list",
    data: [
      { id: "text-embedding-nomic-embed-text-v1.5", object: "model", type: "embeddings", state: "loaded", max_context_length: 2048 },
      { id: "ollama/llava/llava-latest.gguf", object: "model", type: "llm", state: "not-loaded", max_context_length: 32768 },
      { id: "outsourc-e-qwen3.8-27b-unleashed", object: "model", type: "vlm", state: "loaded", max_context_length: 262144, loaded_context_length: 12288 },
    ],
  };

  test("with no model id set, the model picked is the chat model that is loaded, not the first one on disk and not an embedding model", async () => {
    const calls = stubFetch((call) => (call.url.endsWith("/api/v0/models") ? json(native) : json({ data: native.data.map((entry) => ({ id: entry.id })) })));
    const resolved = await resolveModelFromEnv({ LMSTUDIO_BASE_URL: "http://192.168.0.177:1235/v1" });
    expect(resolved.model?.id).toBe("lmstudio:outsourc-e-qwen3.8-27b-unleashed");
    expect(calls[0]!.url).toBe("http://192.168.0.177:1235/api/v0/models");
  });

  test("nothing loaded is said, and no model on disk is picked (asking for one would make the server load it)", async () => {
    stubFetch((call) => (call.url.endsWith("/api/v0/models") ? json({ data: native.data.map((entry) => ({ ...entry, state: entry.type === "embeddings" ? "loaded" : "not-loaded" })) }) : json({ data: [] })));
    const resolved = await resolveModelFromEnv({ LMSTUDIO_BASE_URL: "http://192.168.0.177:1235/v1" });
    expect(resolved.model).toBeNull();
    expect(resolved.notes[0]).toContain("has no chat model loaded (it holds 2 on disk)");
  });
});

describe("Anthropic", () => {
  const env = { ANTHROPIC_API_KEY: "sk-ant-test" };

  test("sends no sampling parameters, and reads the answer from the text block behind a thinking block", async () => {
    // Before: every call to claude-haiku-5-5 came back 400 {"type":"error","error":{"type":"invalid_request_error",
    // "message":"`temperature` is deprecated for this model."}}. This is the reply once the parameter is gone.
    const calls = stubFetch(() =>
      json({
        model: "claude-haiku-5-5",
        type: "message",
        role: "assistant",
        content: [
          { type: "thinking", thinking: "", signature: "EuoBCkgIDxAC" },
          { type: "text", text: '{"action":"tool","tool":"read_artifact","input":{"artifactId":"3c493135"}}' },
        ],
        stop_reason: "end_turn",
        stop_details: null,
        usage: { input_tokens: 420, output_tokens: 140, output_tokens_details: { thinking_tokens: 80 } },
      }),
    );
    const model = modelFromSpec("anthropic:claude-haiku-5-5", env).model!;
    expect(await model.complete(ask)).toBe('{"action":"tool","tool":"read_artifact","input":{"artifactId":"3c493135"}}');
    const sent = calls[0]!;
    expect(sent.url).toBe("https://api.anthropic.com/v1/messages");
    expect(sent.headers["x-api-key"]).toBe("sk-ant-test");
    expect(Object.keys(sent.body!).sort()).toEqual(["max_tokens", "messages", "model", "system"]);
    expect(sent.body!["max_tokens"]).toBe(16000);
  });

  test("a reply that spent the whole cap thinking says so, with the cap and what to change", async () => {
    stubFetch(() =>
      json({
        model: "claude-haiku-5-5",
        type: "message",
        role: "assistant",
        content: [{ type: "thinking", thinking: "", signature: "EuoBCkgIDxAC" }],
        stop_reason: "max_tokens",
        stop_details: null,
        usage: { input_tokens: 166, output_tokens: 60, output_tokens_details: { thinking_tokens: 60 } },
      }),
    );
    const model = modelFromSpec("anthropic:claude-haiku-5-5", { ...env, RABBIT_MODEL_MAX_TOKENS: "60" }).model!;
    await expect(model.complete(ask)).rejects.toThrow(
      "The model spent its whole output cap of 60 tokens (60 of them thinking) and wrote no answer (stop_reason max_tokens). Raise RABBIT_MODEL_MAX_TOKENS, or set ANTHROPIC_EFFORT=low so it thinks less.",
    );
  });

  test("RABBIT_MODEL_MAX_TOKENS and ANTHROPIC_EFFORT reach the request", async () => {
    const calls = stubFetch(() => json({ content: [{ type: "text", text: "{}" }], stop_reason: "end_turn" }));
    await modelFromSpec("anthropic:claude-haiku-5-5", { ...env, RABBIT_MODEL_MAX_TOKENS: "900", ANTHROPIC_EFFORT: "low" }).model!.complete(ask);
    expect(calls[0]!.body).toMatchObject({ max_tokens: 900, output_config: { effort: "low" } });
  });

  test("the probe asks Anthropic for the model: a model the key cannot use is down, with the ids it can use", async () => {
    stubFetch((call) => {
      if (call.url.endsWith("/v1/models/claude-haiku-5-5")) return json({ type: "model", id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", max_input_tokens: 1000000, max_tokens: 128000 });
      if (call.url.includes("/v1/models?")) return json({ data: [{ type: "model", id: "claude-haiku-5-5" }, { type: "model", id: "claude-sonnet-5-5" }], has_more: false });
      return json({ type: "error", error: { type: "not_found_error", message: "model: not-a-real-model" }, request_id: "req_011CgtanTjUHEfyrd41XHXKX" }, 404);
    });
    expect(await modelFromSpec("anthropic:claude-haiku-5-5", env).model!.probe!()).toEqual({ reachable: true, detail: "Anthropic lists claude-haiku-5-5." });
    expect(await modelFromSpec("anthropic:not-a-real-model", env).model!.probe!()).toEqual({
      reachable: false,
      detail: "Anthropic does not offer not-a-real-model to this key (model: not-a-real-model). This key can use: claude-haiku-5-5, claude-sonnet-5-5.",
    });
  });

  test("a rejected key is Anthropic's own sentence, not a green light", async () => {
    stubFetch(() => json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" }, request_id: "req_011CgtanU25bgL7ZVBYAAy2u" }, 401));
    expect(await modelFromSpec("anthropic:claude-haiku-5-5", env).model!.probe!()).toEqual({ reachable: false, detail: "Anthropic answered 401: invalid x-api-key" });
  });
});

describe("OpenAI-shaped providers", () => {
  const env = { OPENROUTER_API_KEY: "sk-or-test" };

  test("a reasoning model that spends the whole budget reasoning: the reply has no content, and the error counts the tokens", async () => {
    // openai/gpt-5-nano through OpenRouter with max_tokens 200.
    const calls = stubFetch(() =>
      json({
        id: "gen-1794284171-4VUbGI7uii6mQ4sXXkfz",
        object: "chat.completion",
        model: "openai/gpt-5-nano",
        provider: "OpenAI",
        choices: [
          {
            index: 0,
            finish_reason: "length",
            native_finish_reason: "max_output_tokens",
            message: { role: "assistant", content: null, refusal: null, reasoning: null, reasoning_details: [{ type: "reasoning.encrypted", data: "gAAAAABq8pqB" }] },
          },
        ],
        usage: { prompt_tokens: 42, completion_tokens: 192, total_tokens: 234, cost: 0.0000789, completion_tokens_details: { reasoning_tokens: 192, image_tokens: 0, audio_tokens: 0 } },
      }),
    );
    const model = modelFromSpec("openrouter:openai/gpt-5-nano", { ...env, RABBIT_MODEL_MAX_TOKENS: "200" }).model!;
    await expect(model.complete(ask)).rejects.toThrow(
      "The model spent 192 output tokens (192 of them on reasoning) and wrote no answer (finish_reason length, cap 200). Raise RABBIT_MODEL_MAX_TOKENS, or use a model or setting that reasons less.",
    );
    expect(calls[0]!.body).toMatchObject({ model: "openai/gpt-5-nano", max_tokens: 200 });
    expect(calls[0]!.headers["authorization"]).toBe("Bearer sk-or-test");
  });

  test("no cap is sent unless one is configured, and OpenAI's own API takes it under its own name", async () => {
    const calls = stubFetch(() => json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "{}" } }] }));
    await modelFromSpec("openrouter:mistralai/mistral-nemo", env).model!.complete(ask);
    expect(Object.keys(calls[0]!.body!).sort()).toEqual(["messages", "model", "temperature"]);
    await modelFromSpec("openai:gpt-5-nano", { OPENAI_API_KEY: "k", RABBIT_MODEL_MAX_TOKENS: "500" }).model!.complete(ask);
    expect(calls[1]!.body).toMatchObject({ max_completion_tokens: 500 });
    expect(calls[1]!.body).not.toHaveProperty("max_tokens");
  });

  test("a local reasoning model's answer is its content, not its reasoning_content", async () => {
    // outsourc-e-qwen3.8-27b-unleashed on LM Studio.
    stubFetch(() =>
      json({
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: '{"action":"tool","tool":"list_claims","input":{}}', reasoning_content: "The user wants me to check the ledger first.", tool_calls: [] } }],
        usage: { prompt_tokens: 728, completion_tokens: 38, total_tokens: 766, completion_tokens_details: { reasoning_tokens: 19 } },
      }),
    );
    const model = modelFromSpec("lmstudio:outsourc-e-qwen3.8-27b-unleashed", { LMSTUDIO_BASE_URL: "http://192.168.0.177:1235/v1" }).model!;
    expect(await model.complete(ask)).toBe('{"action":"tool","tool":"list_claims","input":{}}');
  });

  test("a model that takes only its default temperature is asked again without one, and not sent one after that", async () => {
    // Not seen live: the OpenAI key had no credits, so every chat stopped at the 429 above. The body is the
    // one OpenAI documents for a reasoning model given a temperature other than 1.
    let refusals = 0;
    const calls = stubFetch((call) => {
      if ("temperature" in call.body!) {
        refusals += 1;
        return json({ error: { message: "Unsupported value: 'temperature' does not support 0.2 with this model. Only the default (1) value is supported.", type: "invalid_request_error", param: "temperature", code: "unsupported_value" } }, 400);
      }
      return json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "{}" } }] });
    });
    const model = modelFromSpec("openai:gpt-5-nano", { OPENAI_API_KEY: "k" }).model!;
    expect(await model.complete(ask)).toBe("{}");
    expect(await model.complete(ask)).toBe("{}");
    expect(refusals).toBe(1);
    expect(calls).toHaveLength(3);
  });

  test("the OpenRouter probe checks the key where a key is required: the model list answers without one", async () => {
    stubFetch((call) => (call.url.endsWith("/key") ? json({ error: { message: "Missing Authentication header", code: 401 } }, 401) : json({ data: [{ id: "mistralai/mistral-nemo" }] })));
    expect(await modelFromSpec("openrouter:mistralai/mistral-nemo", env).model!.probe!()).toEqual({
      reachable: false,
      detail: "OpenRouter did not accept the key (401): Missing Authentication header",
    });
  });

  test("a terminated run drops the call in flight, and that is not held against the provider", async () => {
    stubFetch((call) => (call.method === "GET" ? json({ data: [{ id: "mistralai/mistral-nemo" }] }) : json({ choices: [{ message: { content: "{}" } }] })));
    const model = modelFromSpec("venice:llama-3.2-3b", { VENICE_API_KEY: "k" }).model!;
    const controller = new AbortController();
    controller.abort("the analyst");
    await expect(model.complete({ ...ask, signal: controller.signal })).rejects.toThrow("The call to venice was dropped because the run was terminated.");
    expect((await model.probe!()).reachable).toBe(true);
  });

  test("a provider that never answers is given up on after the configured time, and the error says how long that was", async () => {
    globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof fetch;
    const model = modelFromSpec("venice:llama-3.2-3b", { VENICE_API_KEY: "k", RABBIT_MODEL_TIMEOUT_MS: "40" }).model!;
    await expect(model.complete(ask)).rejects.toThrow("No answer from venice within 0.04 seconds. Raise RABBIT_MODEL_TIMEOUT_MS if the model is only slow.");
  });
});

describe("Gemini", () => {
  const env = { GEMINI_API_KEY: "g-test" };

  test("generateContent: the key travels in a header, the system prompt is a system instruction, assistant turns are model turns", async () => {
    // gemini-3.5-flash-lite.
    const calls = stubFetch(() =>
      json({
        candidates: [
          {
            content: { parts: [{ text: '{"action":"finish","findings":[],"uncertainty":"none","nextActions":[]}', thoughtSignature: "EjQKMgG+Pvb7" }], role: "model" },
            finishReason: "STOP",
            index: 0,
          },
        ],
        usageMetadata: { promptTokenCount: 31, candidatesTokenCount: 17, totalTokenCount: 48, promptTokensDetails: [{ modality: "TEXT", tokenCount: 31 }], serviceTier: "standard" },
        modelVersion: "gemini-3.5-flash-lite",
        responseId: "rJryas-oHsubjrEP0oDYwQs",
      }),
    );
    const model = modelFromSpec("gemini:gemini-3.5-flash-lite", env).model!;
    const messages = [
      { role: "user" as const, content: "Objective" },
      { role: "assistant" as const, content: '{"action":"tool","tool":"search","input":{"query":"Kite-4"}}' },
      { role: "user" as const, content: "Tool observation from search:\nno hits" },
    ];
    expect(await model.complete({ system: "contract", messages })).toBe('{"action":"finish","findings":[],"uncertainty":"none","nextActions":[]}');
    const sent = calls[0]!;
    expect(sent.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    expect(sent.url).not.toContain("key");
    expect(sent.headers["x-goog-api-key"]).toBe("g-test");
    expect(sent.body).toEqual({
      systemInstruction: { parts: [{ text: "contract" }] },
      contents: [
        { role: "user", parts: [{ text: "Objective" }] },
        { role: "model", parts: [{ text: '{"action":"tool","tool":"search","input":{"query":"Kite-4"}}' }] },
        { role: "user", parts: [{ text: "Tool observation from search:\nno hits" }] },
      ],
      generationConfig: { responseMimeType: "application/json" },
    });
  });

  test("a reply Gemini took for a function call comes back with no text: the request asks for JSON so that is rare, and when it happens the reply is read from where Gemini quotes it", async () => {
    // gemini-3.5-flash-lite. The model's reply was a correct contract tool call; Gemini read it as a call to
    // a function nobody had declared. First live golden run: 5 of 20 calls. With JSON mode: 1 of 37.
    const taken = (finishMessage: string) =>
      json({
        candidates: [{ content: { parts: [{ text: "", thoughtSignature: "EmIKYAFpFH0T" }], role: "model" }, finishReason: "MALFORMED_FUNCTION_CALL", index: 0, finishMessage }],
        usageMetadata: { promptTokenCount: 432, totalTokenCount: 432, promptTokensDetails: [{ modality: "TEXT", tokenCount: 432 }], serviceTier: "standard" },
        modelVersion: "gemini-3.5-flash-lite",
      });
    const replies = [
      'Malformed function call: call:{"action":"tool","tool":"list_artifacts","input":{}}',
      'Malformed function call: call:__use_tool__jsw__ {"action":"tool","tool":"list_artifacts","input":{}}',
      'Malformed function call: call:{"action":"tool","tool":"search","query":"Northline Instruments 1978 funded"}',
      "Malformed function call",
    ];
    const calls = stubFetch(() => taken(replies.shift()!));
    const model = modelFromSpec("gemini:gemini-3.5-flash-lite", env).model!;
    expect(await model.complete(ask)).toBe('{"action":"tool","tool":"list_artifacts","input":{}}');
    expect(await model.complete(ask)).toBe('{"action":"tool","tool":"list_artifacts","input":{}}');
    expect(await model.complete(ask)).toBe('{"action":"tool","tool":"search","query":"Northline Instruments 1978 funded"}');
    // Nothing quoted: there is no reply to read, and the error carries Gemini's reason.
    await expect(model.complete(ask)).rejects.toThrow("Model returned no text (finishReason MALFORMED_FUNCTION_CALL: Malformed function call).");
    expect(calls[0]!.body).toMatchObject({ generationConfig: { responseMimeType: "application/json" } });
  });

  test("thought parts are left out of the answer", async () => {
    // gemma-4-26b-a4b-it through the Gemini API: a thought part, then the answer.
    stubFetch(() =>
      json({
        candidates: [
          {
            content: {
              parts: [
                { text: 'The user wants a specific JSON output: `{"action":"finish","findings":[],"uncertainty":"none","nextActions":[]}`.\nPlan: Output the JSON object.', thought: true },
                { text: '{"action":"finish","findings":[],"uncertainty":"none","nextActions":[]}' },
              ],
              role: "model",
            },
            finishReason: "STOP",
            index: 0,
          },
        ],
        usageMetadata: { promptTokenCount: 31, candidatesTokenCount: 17, totalTokenCount: 172, thoughtsTokenCount: 124, serviceTier: "standard" },
        modelVersion: "gemma-4-26b-a4b-it",
      }),
    );
    expect(await modelFromSpec("gemini:gemma-4-26b-a4b-it", env).model!.complete(ask)).toBe('{"action":"finish","findings":[],"uncertainty":"none","nextActions":[]}');
  });

  test("a reply that is all thought when the cap is reached says so, and the cap is sent as maxOutputTokens", async () => {
    // Composed from the two shapes above (a thought part; finishReason MAX_TOKENS): the flash-lite model
    // used live cut its answer short at the cap instead, which the contract parser reports as cut off.
    const calls = stubFetch(() =>
      json({ candidates: [{ content: { parts: [{ text: "Working out who lives where.", thought: true }], role: "model" }, finishReason: "MAX_TOKENS", index: 0 }], usageMetadata: { promptTokenCount: 107, thoughtsTokenCount: 40, totalTokenCount: 147 } }),
    );
    await expect(modelFromSpec("gemini:gemini-3.5-flash-lite", { ...env, RABBIT_MODEL_MAX_TOKENS: "40" }).model!.complete(ask)).rejects.toThrow(
      "The model reached its output cap of 40 tokens (40 tokens went to thinking) and wrote no answer (finishReason MAX_TOKENS). Raise RABBIT_MODEL_MAX_TOKENS.",
    );
    expect(calls[0]!.body).toMatchObject({ generationConfig: { responseMimeType: "application/json", maxOutputTokens: 40 } });
  });

  test("Google's own reason reaches the caller: a model that does not exist, a key that is not valid", async () => {
    stubFetch((call) =>
      call.headers["x-goog-api-key"] === "bad"
        ? json({ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID", domain: "googleapis.com" }] } }, 400)
        : json(
            {
              error: {
                code: 404,
                message: "models/not-a-real-model is not found for API version v1beta, or is not supported for generateContent. Call ModelService.ListModels to see the list of available models and their supported methods.",
                status: "NOT_FOUND",
              },
            },
            404,
          ),
    );
    await expect(modelFromSpec("gemini:not-a-real-model", env).model!.complete(ask)).rejects.toThrow("Model request failed (404): models/not-a-real-model is not found for API version v1beta");
    await expect(modelFromSpec("gemini:gemini-3.5-flash-lite", { GEMINI_API_KEY: "bad" }).model!.complete(ask)).rejects.toThrow("Model request failed (400): API key not valid. Please pass a valid API key.");
  });

  test("the probe asks Gemini for the model, and for a model it does not have it names ones the key can use for generateContent", async () => {
    stubFetch((call) => {
      if (call.url.endsWith("/models/gemini-3.5-flash-lite")) return json({ name: "models/gemini-3.5-flash-lite", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent", "countTokens"], thinking: true });
      if (call.url.endsWith("/models/gemini-embedding-2")) return json({ name: "models/gemini-embedding-2", supportedGenerationMethods: ["embedContent"] });
      if (call.url.includes("/models?"))
        return json({
          models: [
            { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent", "countTokens"] },
            { name: "models/gemini-embedding-2", supportedGenerationMethods: ["embedContent"] },
            { name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] },
          ],
        });
      return json({ error: { code: 404, message: "Model is not found: models/not-a-real-model for api version v1beta", status: "NOT_FOUND" } }, 404);
    });
    expect(await modelFromSpec("gemini:gemini-3.5-flash-lite", env).model!.probe!()).toEqual({ reachable: true, detail: "Gemini lists gemini-3.5-flash-lite." });
    expect((await modelFromSpec("gemini:gemini-embedding-2", env).model!.probe!()).detail).toBe("Gemini lists gemini-embedding-2, but not for generateContent (it supports embedContent).");
    expect(await modelFromSpec("gemini:not-a-real-model", env).model!.probe!()).toEqual({
      reachable: false,
      detail:
        "Gemini does not offer not-a-real-model to this key (Model is not found: models/not-a-real-model for api version v1beta). This key can use 2 models for generateContent, among them gemini-2.5-flash, gemini-3.5-flash-lite.",
    });
  });
});
