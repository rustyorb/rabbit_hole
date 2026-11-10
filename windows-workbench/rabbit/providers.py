import html
import json
import math
import os
import re
import time
import urllib.parse
import urllib.request
import urllib.error


PROVIDERS = {
    "none": {"name": "No model", "base_url": "", "key_env": ""},
    "anthropic": {"name": "Anthropic", "base_url": "https://api.anthropic.com/v1", "key_env": "ANTHROPIC_API_KEY"},
    "openai": {"name": "OpenAI", "base_url": "https://api.openai.com/v1", "key_env": "OPENAI_API_KEY"},
    "gemini": {"name": "Google Gemini", "base_url": "https://generativelanguage.googleapis.com/v1beta", "key_env": "GEMINI_API_KEY"},
    "openrouter": {"name": "OpenRouter", "base_url": "https://openrouter.ai/api/v1", "key_env": "OPENROUTER_API_KEY"},
    "venice": {"name": "Venice AI", "base_url": "https://api.venice.ai/api/v1", "key_env": "VENICE_API_KEY"},
    "ollama": {"name": "Ollama · local", "base_url": "http://127.0.0.1:11434", "key_env": ""},
    "lmstudio": {"name": "LM Studio · local", "base_url": "http://127.0.0.1:1234/v1", "key_env": ""},
    "compatible": {"name": "Custom compatible endpoint", "base_url": "http://127.0.0.1:8000/v1", "key_env": ""},
}

# Where a search for new sources is sent. SearXNG is a server you run, so its address is yours to give;
# Brave and Tavily are services with one address each and a key.
SEARCH_PROVIDERS = {
    "searxng": {"name": "SearXNG", "base_url": "", "key_env": ""},
    "brave": {"name": "Brave Search", "base_url": "https://api.search.brave.com/res/v1/web/search", "key_env": "BRAVE_SEARCH_API_KEY"},
    "tavily": {"name": "Tavily", "base_url": "https://api.tavily.com/search", "key_env": "TAVILY_API_KEY"},
}


def check_key_env(name):
    """A connection may read its key from an environment variable, but only one that is named like a key."""
    if name and not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*(?i:KEY|TOKEN)", name):
        raise ValueError("Name an environment variable that holds an API key; its name ends in KEY or TOKEN.")
    return name


def request_json(url, payload=None, headers=None, timeout=120):
    request = urllib.request.Request(url, data=json.dumps(payload).encode() if payload is not None else None,
                                     headers={"Content-Type": "application/json", **(headers or {})})
    host = urllib.parse.urlparse(url).netloc
    started = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
    except urllib.error.HTTPError as error:
        detail = provider_reason(error.read())
        message = f"{host} answered HTTP {error.code}: {detail or error.reason}"
        error.close()
        raise ValueError(message) from None
    except (urllib.error.URLError, TimeoutError) as error:
        if isinstance(getattr(error, "reason", error), TimeoutError):
            if time.monotonic() - started < timeout - 1:  # the connection itself was never made
                raise ValueError(f"Could not connect to {host}; nothing is answering at that address. Check that the server is running and reachable.") from None
            raise ValueError(f"{host} did not answer within {timeout} seconds. Check that the server is running, then try again.") from None
        raise ValueError(f"Could not reach {host} ({getattr(error, 'reason', error)}). Check the address and that the server is running.") from None
    try:
        return json.loads(raw)
    except ValueError:
        raise ValueError(f"{host} answered, but not with JSON. Check the address in Settings.") from None


def provider_reason(raw):
    """The provider's own explanation from an error body, shortened; empty when the body has none."""
    try:
        body = json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        return ""
    if not isinstance(body, dict):
        return ""
    reason = body.get("error") or body.get("detail") or body.get("message") or ""
    if isinstance(reason, dict):
        # Brave names the fields it could not accept one level further down.
        meta = reason.get("meta") if isinstance(reason.get("meta"), dict) else {}
        fields = [item.get("msg", "") for item in meta.get("errors") or [] if isinstance(item, dict)]
        reason = reason.get("message") or reason.get("error") or reason.get("detail") or reason.get("type") or ""
        reason = ": ".join(part for part in (str(reason), "; ".join(filter(None, fields))) if part)
    elif isinstance(reason, list):
        reason = "; ".join(str(item.get("msg", item)) if isinstance(item, dict) else str(item) for item in reason)
    return " ".join(str(reason).split())[:300]


def spent(limit):
    return (f"The model used its whole output budget ({limit} tokens) before writing an answer; newer models think first. "
            "Raise Maximum output tokens in Settings and run it again.")


def parse_reply(output):
    """The JSON object in a model's reply, however it was wrapped; None when there is none."""
    clean = re.sub(r"^```(?:json)?\s*|\s*```$", "", output.strip())
    candidates = [clean]
    if "{" in clean and "}" in clean:
        candidates.append(clean[clean.index("{"):clean.rindex("}") + 1])  # words before or after the object
    for candidate in candidates:
        try:
            return json.loads(candidate)
        except json.JSONDecodeError:
            continue
    return None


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
        if self.kind == "gemini":
            return {"x-goog-api-key": key} if key else {}
        return {"Authorization": "Bearer " + key} if key else {}

    @staticmethod
    def gemini_id(name):
        """Gemini lists a model as models/<id>; the id is what a request names."""
        return name[len("models/"):] if name.startswith("models/") else name

    def models(self):
        if self.kind == "none":
            raise ValueError("Choose a provider to discover its models.")
        if self.kind == "ollama":
            response = request_json(self.base + "/api/tags", headers=self.headers(), timeout=30)
            models = [m["name"] for m in response.get("models", [])]
        elif self.kind == "gemini":
            models, token, seen = [], None, set()
            while True:
                query = {"pageSize": 1000, **({"pageToken": token} if token else {})}
                response = request_json(self.base + "/models?" + urllib.parse.urlencode(query), headers=self.headers(), timeout=30)
                models.extend(self.gemini_id(m["name"]) for m in response.get("models", []))
                token = response.get("nextPageToken")
                if not token:
                    break
                if token in seen:
                    raise ValueError("The server did not provide a new model-page cursor; the complete list could not be fetched. Try again.")
                seen.add(token)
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
        cut = False  # the provider says the answer stopped at the output limit
        if self.kind == "anthropic":
            result = request_json(self.base + "/messages", {"model": self.model, "system": system,
                "messages": [{"role": "user", "content": content}], "max_tokens": token_limit}, self.headers())
            output = "\n".join(part["text"] for part in result.get("content", []) if part.get("type") == "text")
            usage = result.get("usage", {})
            cut = result.get("stop_reason") == "max_tokens"
        elif self.kind == "openai":
            result = request_json(self.base + "/responses", {"model": self.model, "instructions": system,
                "input": content, "max_output_tokens": token_limit, "store": False}, self.headers())
            if result.get("error"):
                raise ValueError(result["error"].get("message", "Model response failed."))
            output = "\n".join(part["text"] for item in result.get("output", [])
                for part in item.get("content") or [] if part.get("type") == "output_text")
            usage = result.get("usage", {})
            cut = (result.get("incomplete_details") or {}).get("reason") == "max_output_tokens"
        elif self.kind == "gemini":
            result = request_json(f"{self.base}/models/{urllib.parse.quote(self.gemini_id(self.model))}:generateContent",
                {"systemInstruction": {"parts": [{"text": system}]}, "contents": [{"role": "user", "parts": [{"text": content}]}],
                 "generationConfig": {"maxOutputTokens": token_limit}}, self.headers())
            candidate = (result.get("candidates") or [{}])[0]
            # A thinking model's reasoning arrives as parts marked thought; only the answer is kept.
            output = "".join(part.get("text", "") for part in (candidate.get("content") or {}).get("parts") or [] if not part.get("thought"))
            usage = result.get("usageMetadata", {})
            reason = candidate.get("finishReason", "")
            cut = reason == "MAX_TOKENS"
            blocked = (result.get("promptFeedback") or {}).get("blockReason")
            if not output.strip() and blocked:
                raise ValueError(f"Gemini refused the request before answering (block reason {blocked}). Rephrase the question or the sources sent, or choose another model.")
            if not output.strip() and reason and reason not in {"STOP", "MAX_TOKENS"}:
                raise ValueError(f"Gemini stopped without an answer (finish reason {reason}). Run it again, or choose another model.")
        elif self.kind == "ollama":
            result = request_json(self.base + "/api/chat", {"model": self.model, "messages": messages,
                                  "stream": False, "format": "json", "options": {"num_predict": token_limit}})
            output = result.get("message", {}).get("content", "")
            usage = {"input_tokens": result.get("prompt_eval_count"), "output_tokens": result.get("eval_count")}
            cut = result.get("done_reason") == "length"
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
            cut = choice.get("finish_reason") == "length"
        if not output.strip() and cut:
            raise ValueError(spent(token_limit))
        if not output.strip():
            raise ValueError("The provider returned no text. Check the model, output-token budget, and provider response.")
        parsed = parse_reply(output)
        if parsed is None:
            parsed = {"analysis": output, "format_warning":
                      (f"The answer was cut off at the output limit ({token_limit} tokens), so it is shown as the model wrote it. "
                       "Raise Maximum output tokens in Settings, or ask a narrower question, and run it again.") if cut else
                      "Model did not return structured JSON; original output retained."}
        return {"output": parsed, "raw": output, "usage": usage, "provider": self.kind, "model": self.model, "truncated": cut}

    def embed(self, text):
        if self.kind == "anthropic":
            raise ValueError("Choose a separate embedding provider in Settings; Anthropic's Messages API does not provide embeddings.")
        model = self.settings.get("embedding_model")
        if not model:
            raise ValueError("Choose an embedding model in Settings for semantic search.")
        if self.kind == "ollama":
            result = request_json(self.base + "/api/embed", {"model": model, "input": text})
            return result["embeddings"][0]
        if self.kind == "gemini":
            result = request_json(f"{self.base}/models/{urllib.parse.quote(self.gemini_id(model))}:embedContent",
                                  {"content": {"parts": [{"text": text}]}}, self.headers())
            return result["embedding"]["values"]
        result = request_json(self.base + "/embeddings", {"model": model, "input": text}, self.headers())
        return result["data"][0]["embedding"]


def search_kind(settings):
    """Which search connection is in use: '' for none. A SearXNG address saved before the choice existed still counts."""
    kind = settings.get("search_provider") or ("searxng" if settings.get("search_url") else "")  # "none" is a choice too
    return kind if kind in SEARCH_PROVIDERS else ""


def plain(text):
    """A snippet as words: Brave marks the matched terms with tags and escapes the rest."""
    return " ".join(html.unescape(re.sub(r"<[^>]+>", "", str(text or ""))).split())


def search_web(settings, query):
    """Leads for a query: titles, addresses and snippets. Nothing here is evidence until a page is retrieved and preserved."""
    kind = search_kind(settings)
    if not kind:
        raise ValueError("Choose a search connection in Settings, or give the research source URLs to start from.")
    name = SEARCH_PROVIDERS[kind]["name"]
    if kind == "searxng":
        base = settings.get("search_url", "").rstrip("/")
        if not base:
            raise ValueError("Add the address of your SearXNG server in Settings, or give the research source URLs to start from.")
        url = base + ("&" if "?" in base else "?") + urllib.parse.urlencode({"q": query, "format": "json"})
        response = request_json(url, timeout=30)
        return [{"title": r.get("title", r.get("url", "")), "url": r.get("url", ""),
                 "snippet": r.get("content", "")} for r in response.get("results", [])]
    key = settings.get("_search_key") or os.environ.get((settings.get("search_key_env") or {}).get(kind, ""), "")
    if not key:
        raise ValueError(f"{name} needs an API key. Add it in Settings, under Source discovery.")
    if kind == "brave":
        url = SEARCH_PROVIDERS[kind]["base_url"] + "?" + urllib.parse.urlencode({"q": query, "count": 20, "text_decorations": "false"})
        response = request_json(url, headers={"X-Subscription-Token": key, "Accept": "application/json"}, timeout=30)
        return [{"title": plain(r.get("title") or r.get("url")), "url": r.get("url", ""), "snippet": plain(r.get("description"))}
                for r in (response.get("web") or {}).get("results", [])]
    response = request_json(SEARCH_PROVIDERS[kind]["base_url"], {"query": query, "search_depth": "basic", "max_results": 10},
                            {"Authorization": "Bearer " + key}, timeout=30)
    return [{"title": r.get("title") or r.get("url", ""), "url": r.get("url", ""), "snippet": r.get("content") or ""}
            for r in response.get("results", [])]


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
        if not artifact["text"] or artifact.get("retired"):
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
