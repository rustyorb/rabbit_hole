import json
import math
import os
import re
import urllib.parse
import urllib.request
import urllib.error


PROVIDERS = {
    "none": {"name": "No model", "base_url": "", "key_env": ""},
    "anthropic": {"name": "Anthropic", "base_url": "https://api.anthropic.com/v1", "key_env": "ANTHROPIC_API_KEY"},
    "openai": {"name": "OpenAI", "base_url": "https://api.openai.com/v1", "key_env": "OPENAI_API_KEY"},
    "openrouter": {"name": "OpenRouter", "base_url": "https://openrouter.ai/api/v1", "key_env": "OPENROUTER_API_KEY"},
    "venice": {"name": "Venice AI", "base_url": "https://api.venice.ai/api/v1", "key_env": "VENICE_API_KEY"},
    "ollama": {"name": "Ollama · local", "base_url": "http://127.0.0.1:11434", "key_env": ""},
    "lmstudio": {"name": "LM Studio · local", "base_url": "http://127.0.0.1:1234/v1", "key_env": ""},
    "compatible": {"name": "Custom compatible endpoint", "base_url": "http://127.0.0.1:8000/v1", "key_env": ""},
}


def check_key_env(name):
    """A connection may read its key from an environment variable, but only one that is named like a key."""
    if name and not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*(?i:KEY|TOKEN)", name):
        raise ValueError("Name an environment variable that holds an API key; its name ends in KEY or TOKEN.")
    return name


def request_json(url, payload=None, headers=None, timeout=120):
    request = urllib.request.Request(url, data=json.dumps(payload).encode() if payload is not None else None,
                                     headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        detail = provider_reason(error.read())
        host = urllib.parse.urlparse(url).netloc
        message = f"{host} answered HTTP {error.code}: {detail or error.reason}"
        error.close()
        raise ValueError(message) from None


def provider_reason(raw):
    """The provider's own explanation from an error body, shortened; empty when the body has none."""
    try:
        body = json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        return ""
    if not isinstance(body, dict):
        return ""
    reason = body.get("error", body.get("message", ""))
    if isinstance(reason, dict):
        reason = reason.get("message") or reason.get("type") or ""
    return " ".join(str(reason).split())[:300]


def spent(limit):
    return (f"The model used its whole output budget ({limit} tokens) before writing an answer; newer models think first. "
            "Raise Maximum output tokens in Settings and run it again.")


class Provider:
    def __init__(self, settings):
        self.settings = settings
        self.base = settings["base_url"].rstrip("/")
        self.kind = settings["provider"]
        self.model = settings["model"]

    @property
    def available(self):
        return self.kind != "none" and bool(self.model)

    def headers(self):
        key = self.settings.get("_api_key") or os.environ.get(self.settings.get("key_env", ""), "")
        if self.kind == "anthropic":
            return {"x-api-key": key, "anthropic-version": self.settings.get("anthropic_version", "2023-06-01")}
        return {"Authorization": "Bearer " + key} if key else {}

    def models(self):
        if self.kind == "none":
            raise ValueError("Choose a provider to discover its models.")
        if self.kind == "ollama":
            response = request_json(self.base + "/api/tags", headers=self.headers(), timeout=30)
            models = [m["name"] for m in response.get("models", [])]
        else:
            paths = ["/models?type=all" if self.kind == "venice" else "/models"]
            if self.kind == "openrouter":
                # /models is the public catalogue; /models/user is what this key can route to
                # (its provider and privacy settings applied, hidden models included).
                paths = ["/models/user" if self.headers() else "/models", "/embeddings/models"]
            models = []
            for path in paths:
                cursor, seen = None, set()
                while True:
                    suffix = ("&" if "?" in path else "?") + urllib.parse.urlencode({"after_id": cursor}) if cursor else ""
                    response = request_json(self.base + path + suffix, headers=self.headers(), timeout=30)
                    models.extend(m["id"] for m in response.get("data", []))
                    if not response.get("has_more"):
                        break
                    cursor = response.get("last_id")
                    if not cursor or cursor in seen:
                        raise ValueError("The server did not provide a new model-page cursor; the complete list could not be fetched. Try again.")
                    seen.add(cursor)
        def natural_key(value):
            return tuple((1, int(part)) if part.isdigit() else (0, part.casefold()) for part in re.split(r"(\d+)", value)), value
        return sorted(set(models), key=natural_key)

    def chat(self, system, content):
        if not self.available:
            raise ValueError("Choose a model in Settings to run AI analysis.")
        messages = [{"role": "system", "content": system}, {"role": "user", "content": content}]
        token_limit = int(self.settings.get("max_output_tokens", 4096))
        if self.kind == "anthropic":
            result = request_json(self.base + "/messages", {"model": self.model, "system": system,
                "messages": [{"role": "user", "content": content}], "max_tokens": token_limit}, self.headers())
            output = "\n".join(part["text"] for part in result.get("content", []) if part.get("type") == "text")
            usage = result.get("usage", {})
            if not output.strip() and result.get("stop_reason") == "max_tokens":
                raise ValueError(spent(token_limit))
        elif self.kind == "openai":
            result = request_json(self.base + "/responses", {"model": self.model, "instructions": system,
                "input": content, "max_output_tokens": token_limit, "store": False}, self.headers())
            if result.get("error"):
                raise ValueError(result["error"].get("message", "Model response failed."))
            output = "\n".join(part["text"] for item in result.get("output", [])
                for part in item.get("content") or [] if part.get("type") == "output_text")
            usage = result.get("usage", {})
            if not output.strip() and (result.get("incomplete_details") or {}).get("reason") == "max_output_tokens":
                raise ValueError(spent(token_limit))
        elif self.kind == "ollama":
            result = request_json(self.base + "/api/chat", {"model": self.model, "messages": messages,
                                  "stream": False, "format": "json", "options": {"num_predict": token_limit}})
            output = result.get("message", {}).get("content", "")
            usage = {"input_tokens": result.get("prompt_eval_count"), "output_tokens": result.get("eval_count")}
        else:
            body = {"model": self.model, "messages": messages, "stream": False, "max_tokens": token_limit}
            if self.kind == "venice":
                # Venice adds its own system prompt to every request unless told not to; an evidence
                # analysis must be steered by this app's instructions alone.
                body["venice_parameters"] = {"include_venice_system_prompt": False}
            result = request_json(self.base + "/chat/completions", body, self.headers())
            if result.get("error"):
                error = result["error"]
                raise ValueError(error.get("message", "Model response failed.") if isinstance(error, dict) else str(error))
            choice = (result.get("choices") or [{}])[0]
            output = (choice.get("message") or {}).get("content") or ""
            usage = result.get("usage", {})
            if not output.strip() and choice.get("finish_reason") == "length":
                raise ValueError(spent(token_limit))
        if not output.strip():
            raise ValueError("The provider returned no text. Check the model, output-token budget, and provider response.")
        clean = re.sub(r"^```(?:json)?\s*|\s*```$", "", output.strip())
        try:
            parsed = json.loads(clean)
        except json.JSONDecodeError:
            parsed = {"analysis": output, "format_warning": "Model did not return structured JSON; original output retained."}
        return {"output": parsed, "raw": output, "usage": usage, "provider": self.kind, "model": self.model}

    def embed(self, text):
        if self.kind == "anthropic":
            raise ValueError("Choose a separate embedding provider in Settings; Anthropic's Messages API does not provide embeddings.")
        model = self.settings.get("embedding_model")
        if not model:
            raise ValueError("Choose an embedding model in Settings for semantic search.")
        if self.kind == "ollama":
            result = request_json(self.base + "/api/embed", {"model": model, "input": text})
            return result["embeddings"][0]
        result = request_json(self.base + "/embeddings", {"model": model, "input": text}, self.headers())
        return result["data"][0]["embedding"]


def search_web(settings, query):
    base = settings.get("search_url", "").rstrip("/")
    if not base:
        raise ValueError("Add a SearXNG search URL in Settings, or investigate supplied source URLs.")
    url = base + ("&" if "?" in base else "?") + urllib.parse.urlencode({"q": query, "format": "json"})
    response = request_json(url, timeout=30)
    return [{"title": r.get("title", r.get("url", "")), "url": r.get("url", ""),
             "snippet": r.get("content", "")} for r in response.get("results", [])]


def cosine(a, b):
    if len(a) != len(b):
        raise ValueError("Embedding dimensions changed; rebuild the semantic index.")
    denom = math.sqrt(sum(x*x for x in a) * sum(x*x for x in b))
    return sum(x*y for x, y in zip(a, b)) / denom if denom else 0


def semantic_search(store, query, investigation_id=None):
    settings = store.settings()
    provider = Provider(store.runtime_settings(settings.get("embedding_provider") or None))
    query_vector = provider.embed(query)
    results = []
    cache = {r["artifact_id"]: r for r in store.list("embedding")}
    signature = f"{provider.kind}:{provider.base}:{provider.settings['embedding_model']}"
    for artifact in store.list("artifact", investigation_id):
        if not artifact["text"]:
            continue
        cached = cache.get(artifact["id"])
        # Chunk embeddings retain document coverage rather than silently truncating a source.
        if not cached or cached["signature"] != signature:
            vectors = [provider.embed(artifact["text"][i:i+6000]) for i in range(0, len(artifact["text"]), 6000)]
            values = {"artifact_id": artifact["id"], "signature": signature, "vectors": vectors}
            cached = store.update(cached["id"], **values) if cached else store.create("embedding", artifact["investigation_id"], **values)
        similarity = max(cosine(query_vector, vector) for vector in cached["vectors"])
        results.append({**artifact, "match_type": "semantic similarity", "similarity": similarity})
    return sorted(results, key=lambda r: r["similarity"], reverse=True)
