import argparse
import base64
import ipaddress
import json
import mimetypes
import os
import re
import socket
import sys
import threading
import urllib.parse
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from rabbit.conflicts import find as find_conflicts, suggested as suggested_conflicts
from rabbit.engine import Engine
from rabbit.exporting import archive, dossier, restore
from rabbit.guide import answer as guide_answer
from rabbit.intake import Intake
from rabbit.providers import PROVIDERS, SEARCH_PROVIDERS, Provider, check_key_env, search_web, semantic_search
from rabbit.sample import seed
from rabbit.store import Store, now, visible

ROOT = Path(__file__).resolve().parent
MAX_BODY = 768 * 2**20  # a file arrives base64-encoded inside JSON, so this allows an original of about 570 MB
STATUSES = {"directly-observed", "source-documented", "independently-corroborated", "reasonably-inferred",
            "hypothetical", "contested", "contradicted", "unresolved", "currently-untestable"}


def file_name(title, ending):
    """A download named after its investigation, with nothing a file system refuses."""
    stem = re.sub(r"\s+", " ", re.sub(r'[\\/:*?"<>|\x00-\x1f]', " ", title or "")).strip(" .")[:80].strip(" .")
    return f"{stem or 'investigation'}.{ending}"


class Application:
    def __init__(self, data_dir, example=True):
        self.store = Store(data_dir)
        self.intake = Intake(self.store)
        if example and not self.store.list("investigation"):
            seed(self.store, self.intake)
        self.engine = Engine(self.store, self.intake)

    def state(self, iid, before=None):
        investigation = self.store.get(iid)
        everything = self.store.snapshot(iid, before)
        retired = [{"id": r["id"], "kind": r["kind"], "title": r.get("title") or r.get("name") or r["kind"], "retired_at": r.get("retired_at")}
                   for r in everything if r.get("retired")]
        records = visible(everything)
        for record in records:
            for key in ("text", "segments", "vectors", "checkpoint", "inputs", "events"):
                record.pop(key, None)
            if record["kind"] == "operation" and record.get("parent_id"):
                record.pop("output", None)
        return {"investigation": investigation, "records": records, "conflicts": find_conflicts(records),
                "suggested_conflicts": suggested_conflicts(records), "retired": retired,
                "pulse": self.store.pulse(iid),
                "history": [{k: v for k, v in h.items() if k != "snapshot"} for h in self.store.history(iid, 40)],
                "as_of": before}

    def credential_state(self):
        saved = [p for p in PROVIDERS if self.store.credentials.has(p)]
        return {"saved_credentials": saved, "credential_addresses": {p: self.store.credentials.address(p) for p in saved},
                "saved_search_credentials": [p for p in SEARCH_PROVIDERS if self.store.credentials.has("search:" + p)]}

    @staticmethod
    def watch_urls(values):
        urls = [str(u).strip() for u in values or [] if str(u).strip()]
        if not urls or any(urllib.parse.urlparse(u).scheme not in {"http", "https"} for u in urls):
            raise ValueError("Give the watch at least one address, each starting with http:// or https://.")
        return urls

    def validate_refs(self, iid, identifiers):
        for ident in identifiers:
            record = self.store.get(ident)
            if record["investigation_id"] != iid:
                raise ValueError("Evidence must belong to this investigation.")

    def post(self, path, body):
        store = self.store
        if path == "/api/investigations":
            title = str(body.get("title", "")).strip()
            if not title:
                raise ValueError("Give the investigation a title.")
            return store.create("investigation", title=title, description=body.get("description", ""), status="active")
        if path == "/api/sample":
            return seed(store, self.intake)
        if path == "/api/settings":
            if body.get("provider") not in PROVIDERS:
                raise ValueError("Choose a supported provider connection.")
            if int(body.get("context_chars", 48000)) < 1000:
                raise ValueError("The context budget must be at least 1,000 characters.")
            return store.save_settings(body)
        if path == "/api/models":
            provider = body.get("provider") or store.settings()["provider"]
            if provider not in PROVIDERS or provider == "none":
                raise ValueError("Choose a provider to fetch its models.")
            saved = bool(body.get("save_connection"))
            if saved:
                active = store.settings()["provider"]
                connection = {k: body[k] for k in ("base_url", "key_env") if k in body}
                changes = {"provider": active, "profiles": {provider: connection},
                           "api_keys": {provider: body.get("api_key", "")}}
                if provider == active:
                    changes.update(connection)
                store.save_settings(changes)
            settings = {**store.runtime_settings(provider), **body, "provider": provider}
            check_key_env(settings.get("key_env", ""))
            # A saved key goes only to the server address it was saved for, never to one named in this request.
            settings["_api_key"] = body.get("api_key") or store.credentials.get(provider, settings["base_url"])
            bound = store.credentials.address(provider)
            if not settings["_api_key"] and store.credentials.has(provider) and bound is not None:
                raise ValueError(f"The saved key belongs to {bound}. Enter the key again to use it with this address.")
            result = {"connection_saved": saved, **self.credential_state()}
            if saved:
                result["settings"] = store.settings()
            try:
                result["models"] = Provider(settings).models()
            except Exception as error:
                if not saved:
                    raise
                return {**result, "error": str(error)}
            catalogs = store.settings()["model_catalogs"]
            catalogs[provider] = {"base_url": settings["base_url"].rstrip("/"), "models": result["models"], "fetched_at": now()}
            store.save_settings({"model_catalogs": catalogs})
            return result
        if path == "/api/guide":
            return guide_answer(store, body)
        if path == "/api/search-test":
            # One query through the connection as it stands in the form; nothing is saved by a test.
            settings = store.runtime_settings()
            kind = body.get("search_provider") or ""
            if kind not in SEARCH_PROVIDERS:
                raise ValueError("Choose SearXNG, Brave Search or Tavily to test a search.")
            settings.update(search_provider=kind, search_url=str(body.get("search_url", settings.get("search_url", ""))).strip())
            if SEARCH_PROVIDERS[kind]["key_env"]:
                env = check_key_env(str(body.get("key_env") or "").strip())
                settings["search_key_env"] = {**settings["search_key_env"], kind: env}
                settings["_search_key"] = body.get("api_key") or store.credentials.get("search:" + kind, SEARCH_PROVIDERS[kind]["base_url"])
            query = str(body.get("query") or "").strip() or "rabbit hole"
            leads = search_web(settings, query)
            return {"provider": SEARCH_PROVIDERS[kind]["name"], "query": query, "leads": len(leads),
                    "first": [{"title": lead["title"], "url": lead["url"]} for lead in leads[:3]]}
        if path == "/api/import-archive":
            return restore(store, base64.b64decode(body["data"], validate=True))
        if path == "/api/ingest":
            iid = body["investigation_id"]
            self.store.get(iid)
            if body.get("urls"):
                return self.engine.start(iid, "ingest", f"Import {len(body['urls'])} source URLs", urls=body["urls"])
            raw = base64.b64decode(body["data"], validate=True) if "data" in body else body.get("text", "").encode()
            if not raw or ("data" not in body and not raw.strip()):
                raise ValueError("There is nothing to save yet. Add some text, an address or a file with something in it." if "data" not in body else
                                 "That file is empty, so there is nothing to preserve.")
            name = body.get("name") or "Untitled evidence.txt"
            if "data" not in body and Path(name).suffix.lower() in {".pdf", ".docx", ".odt", ".xlsx"}:
                name += ".txt"  # a pasted passage titled like a document is still plain text
            return self.intake.ingest(iid, raw, name, body.get("mime"))
        if path == "/api/transcript":
            if not body.get("text", "").strip():
                raise ValueError("Add transcript text first.")
            return self.intake.add_transcript(body["artifact_id"], body["text"])
        if path == "/api/reextract":
            return self.intake.reextract(body["artifact_id"])
        if path == "/api/operations":
            return self.engine.start(body["investigation_id"], body["mode"], body["objective"], **body.get("options", {}))
        match = re.fullmatch(r"/api/operations/([a-f0-9]+)/control", path)
        if match:
            return self.engine.control(match[1], body["action"])
        if path == "/api/hypotheses":
            iid = body["investigation_id"]
            store.get(iid)
            support, challenge = body.get("support", []), body.get("challenge", [])
            self.validate_refs(iid, support + challenge)
            if not body.get("title", "").strip():
                raise ValueError("Give the hypothesis a title.")
            return store.create("hypothesis", iid, title=body["title"], statement=body.get("statement", ""),
                falsification=body.get("falsification", ""), support=support, challenge=challenge, status="hypothetical")
        if path == "/api/notes":
            iid = body["investigation_id"]
            store.get(iid)
            if not body.get("body", "").strip():
                raise ValueError("Write a note first.")
            return store.create("note", iid, title=body.get("title") or "Research note", body=body["body"],
                                record_id=body.get("record_id"), note_type=body.get("note_type", "note"))
        if path == "/api/relationships":
            iid = body["investigation_id"]
            self.validate_refs(iid, [body["source"], body["target"]] + ([body["artifact_id"]] if body.get("artifact_id") else []))
            return store.create("relationship", iid, source=body["source"], target=body["target"],
                relation=body.get("relation") or "proposed association", artifact_id=body.get("artifact_id"),
                status="hypothetical", derivation=body.get("rationale", "User-proposed relationship"))
        if path == "/api/watches":
            iid, interval = body["investigation_id"], int(body.get("interval_minutes", 60))
            store.get(iid)
            urls = self.watch_urls(body.get("urls"))
            if interval < 1:
                raise ValueError("Check a watch every minute at the most often; give an interval of 1 or more.")
            return store.create("watch", iid, title=body.get("title") or "Source watch", urls=urls,
                interval_minutes=interval, enabled=True, next_run=now(), last_run=None)
        match = re.fullmatch(r"/api/records/([a-f0-9]+)", path)
        if match:
            record = store.get(match[1])
            if set(body) == {"retired"} and record["kind"] in {"artifact", "note", "hypothesis", "watch"}:
                # Retiring hides a record from lists, counts, conflicts, the graph and model context. Nothing is
                # deleted: it stays in the history and can be brought back.
                if body["retired"]:
                    return store.update(record["id"], retired=True, retired_at=now(), **({"enabled": False} if record["kind"] == "watch" else {}))
                return store.update(record["id"], retired=False, retired_at=None)
            allowed = {"claim": {"status", "rationale", "evidence", "challenges"},
                       "hypothesis": {"title", "statement", "status", "falsification", "support", "challenge"},
                       "entity": {"name", "title", "entity_type", "aliases", "description", "status"},
                       "note": {"title", "body", "note_type"},
                       "watch": {"enabled", "title", "interval_minutes", "next_run", "urls"},
                       "investigation": {"title", "description", "status"}}
            if record["kind"] not in allowed:
                raise ValueError("Original evidence is immutable; attach a correction or transcript instead.")
            changes = {k: v for k, v in body.items() if k in allowed[record["kind"]]}
            if "status" in changes and record["kind"] not in {"investigation", "watch"} and changes["status"] not in STATUSES:
                raise ValueError("Unknown evidence classification.")
            if record["kind"] == "watch":
                if "urls" in changes:
                    changes["urls"] = self.watch_urls(changes["urls"])
                if "interval_minutes" in changes:
                    changes["interval_minutes"] = int(changes["interval_minutes"])
                    if changes["interval_minutes"] < 1:
                        raise ValueError("Check a watch every minute at the most often; give an interval of 1 or more.")
                    if changes["interval_minutes"] != record.get("interval_minutes") and "next_run" not in changes:
                        # The next check follows the new interval, counted from the last one.
                        last = datetime.fromisoformat(record["last_run"]) if record.get("last_run") else datetime.now(timezone.utc)
                        changes["next_run"] = (last + timedelta(minutes=changes["interval_minutes"])).isoformat()
                if "title" in changes and not str(changes["title"]).strip():
                    raise ValueError("Give the watch a name.")
                if record.get("retired"):
                    raise ValueError("This watch is retired. Bring it back from the retired list before changing it.")
            for field in ("support", "challenge", "evidence", "challenges"):
                if field in changes:
                    self.validate_refs(record["investigation_id"], changes[field])
            return store.update(record["id"], **changes)
        raise ValueError("Unknown action.")


def make_handler(application):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            if args and str(args[1] if len(args) > 1 else "") not in {"200", "304"}:
                super().log_message(format, *args)

        def send(self, data, mime="application/json; charset=utf-8", status=200, filename=None):
            if not isinstance(data, bytes):
                data = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", re.sub(r"[\r\n]", "", mime))
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if filename:
                self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(filename))
            self.end_headers()
            self.wfile.write(data)

        def trusted_host(self):
            # A page on another site can point its own domain name at this machine (DNS rebinding) and then
            # read or change investigations from the visitor's browser. That request carries the other
            # site's name in Host, so only this machine's own names and addresses are served.
            host = (self.headers.get("Host") or "").strip().lower()
            name = (host if host.endswith("]") else host.rsplit(":", 1)[0]).strip("[]")
            if name in {"localhost", socket.gethostname().lower(), *getattr(self.server, "allowed_hosts", ())}:
                return True
            try:
                address = ipaddress.ip_address(name)
            except ValueError:
                return False
            lan = getattr(self.server, "lan", None)
            return address.is_loopback or (lan is not None and address.version == 4 and address in lan)

        def refuse_host(self):
            self.send({"error": "This address is not served. Open the app at its own address, or start it with --allow-host for another name."}, status=403)

        def do_GET(self):
            if not self.trusted_host():
                return self.refuse_host()
            parsed = urllib.parse.urlparse(self.path)
            path, query = parsed.path, urllib.parse.parse_qs(parsed.query)
            store = application.store
            try:
                if path == "/api/bootstrap":
                    return self.send({"investigations": store.list("investigation"), "summaries": store.summaries(),
                                      "settings": store.settings(),
                                      "providers": PROVIDERS, "search_providers": SEARCH_PROVIDERS, **application.credential_state(),
                                      "version": "0.1.0", "data_dir": str(store.root)})
                if path == "/api/health":
                    return self.send({"ok": True, "version": "0.1.0"})
                if path == "/api/search":
                    q = query.get("q", [""])[0]
                    iid = query.get("investigation_id", [None])[0]
                    if query.get("mode", [""])[0] == "semantic":
                        results = semantic_search(store, q, iid)
                        total = len(results)
                    else:
                        results, total = store.search(q, iid, count=True)
                    # Each result says where it is from: its source and its investigation.
                    names = {}
                    def name(ident):
                        if ident and ident not in names:
                            names[ident] = (store.get(ident, required=False) or {}).get("title", "")
                        return names.get(ident, "")
                    return self.send({"total": total, "results": [{**{k: v for k, v in r.items() if k not in {"text", "segments", "vectors"}},
                        "source_title": name(r.get("artifact_id")), "investigation_title": name(r["investigation_id"] or r["id"])} for r in results]})
                match = re.fullmatch(r"/api/investigations/([a-f0-9]+)/pulse", path)
                if match:
                    return self.send({"pulse": store.pulse(match[1])})
                match = re.fullmatch(r"/api/investigations/([a-f0-9]+)", path)
                if match:
                    return self.send(application.state(match[1], query.get("before", [None])[0]))
                match = re.fullmatch(r"/api/records/([a-f0-9]+)", path)
                if match:
                    return self.send(store.get(match[1]))
                match = re.fullmatch(r"/api/history/([a-f0-9]+)", path)
                if match:
                    return self.send(store.history(match[1]))
                match = re.fullmatch(r"/api/dossier/([a-f0-9]+)", path)
                if match:
                    content = dossier(store, match[1])
                    if "download" in query:
                        return self.send(content.encode(), "text/markdown; charset=utf-8", filename=file_name(store.get(match[1])["title"], "dossier.md"))
                    return self.send({"markdown": content})
                match = re.fullmatch(r"/api/export/([a-f0-9]+)", path)
                if match:
                    return self.send(archive(store, match[1]), "application/zip", filename=file_name(store.get(match[1])["title"], "rabbit.zip"))
                match = re.fullmatch(r"/api/original/([a-f0-9]+)", path)
                if match:
                    artifact = store.get(match[1])
                    return self.send((store.blobs / artifact["sha256"]).read_bytes(), artifact["mime"], filename=artifact["filename"])
                if path == "/favicon.ico":
                    return self.send(b"", "image/x-icon", 204)
                static = (ROOT / "web" / ("index.html" if path == "/" else path.lstrip("/"))).resolve()
                if not static.is_relative_to((ROOT / "web").resolve()) or not static.is_file():
                    return self.send({"error": "Not found"}, status=404)
                mime = {".js": "text/javascript", ".css": "text/css", ".html": "text/html"}.get(static.suffix, mimetypes.guess_type(str(static))[0] or "application/octet-stream")
                return self.send(static.read_bytes(), mime + ("; charset=utf-8" if mime.startswith("text/") else ""))
            except (ValueError, KeyError) as error:
                self.send({"error": str(error)}, status=400)
            except Exception as error:
                self.send({"error": str(error)}, status=500)

        def do_POST(self):
            if not self.trusted_host():
                return self.refuse_host()
            try:
                # This local application accepts its own browser origin, without a login flow.
                origin = self.headers.get("Origin")
                if origin and urllib.parse.urlparse(origin).netloc != self.headers.get("Host"):
                    return self.send({"error": "Use the app's own browser tab for this action."}, status=403)
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 <= length <= MAX_BODY:
                    return self.send({"error": f"That is larger than this app accepts in one request ({MAX_BODY // 2**20} MB)."}, status=413)
                body = json.loads(self.rfile.read(length) or b"{}")
                self.send(application.post(urllib.parse.urlparse(self.path).path, body))
            except (ValueError, KeyError, TypeError) as error:
                self.send({"error": str(error)}, status=400)
            except Exception as error:
                self.send({"error": str(error)}, status=500)

    return Handler


class WorkbenchServer(ThreadingHTTPServer):
    def __init__(self, port, handler, lan=None, allowed_hosts=()):
        self.lan = lan
        self.allowed_hosts = {name.strip().lower() for name in allowed_hosts}
        super().__init__(("0.0.0.0" if lan else "127.0.0.1", port), handler)

    def verify_request(self, request, client_address):
        address = ipaddress.IPv4Address(client_address[0])
        return address.is_loopback or (self.lan is not None and address in self.lan)


def main():
    parser = argparse.ArgumentParser(description="RABBIT//HOLE local investigation workbench")
    parser.add_argument("--port", type=int, default=4783)
    parser.add_argument("--lan", type=ipaddress.IPv4Network, metavar="IPV4_SUBNET",
                        help="Also accept connections from this IPv4 subnet")
    parser.add_argument("--allow-host", action="append", default=[], metavar="NAME",
                        help="Also answer to this host name (for a name other than localhost or this computer's own)")
    parser.add_argument("--data-dir", default=str(ROOT / "data"))
    parser.add_argument("--no-example", action="store_true")
    parser.add_argument("--stop-on-stdin", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    application = Application(args.data_dir, not args.no_example)
    server = WorkbenchServer(args.port, make_handler(application), args.lan, args.allow_host)
    print(f"RABBIT//HOLE http://127.0.0.1:{server.server_port}\nEvidence: {application.store.root}", flush=True)
    if args.lan:
        print(f"LAN clients: {args.lan}", flush=True)
    if args.stop_on_stdin:
        def wait_for_launcher():
            sys.stdin.buffer.read()
            server.shutdown()

        threading.Thread(target=wait_for_launcher, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        application.engine.shutdown.set()
        server.server_close()


if __name__ == "__main__":
    main()
