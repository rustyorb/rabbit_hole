import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .credentials import Credentials
from .providers import PROVIDERS, SEARCH_PROVIDERS, check_key_env, search_kind


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def visible(records):
    """Records as an investigation shows them: nothing that was retired, and nothing read from a retired source.

    Retiring hides; it deletes nothing. The record, what was read from it and its history all stay in
    the store, and bringing it back shows them again.
    """
    gone = {r["id"] for r in records if r.get("retired")}
    if not gone:
        return records
    kept = [r for r in records if r["id"] not in gone and r.get("artifact_id") not in gone
            and not (r["kind"] == "relationship" and (r.get("source") in gone or r.get("target") in gone))]
    # A name that only a retired source mentioned has nothing left to stand on.
    mentioned = {r["target"] for r in kept if r["kind"] == "relationship" and r.get("relation") == "mentions"}
    was = {r["target"] for r in records if r["kind"] == "relationship" and r.get("relation") == "mentions"}
    kept = [r for r in kept if not (r["kind"] == "entity" and r["id"] in was and r["id"] not in mentioned)]
    return [{**r, "support": [i for i in r.get("support") or [] if i not in gone],
             "challenge": [i for i in r.get("challenge") or [] if i not in gone]} if r["kind"] == "hypothesis" else r for r in kept]


class Store:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.blobs = self.root / "artifacts"
        self.blobs.mkdir(exist_ok=True)
        self.path = self.root / "rabbit-hole.sqlite3"
        self.credentials = Credentials(self.root)
        self._local = threading.local()
        with self.connect() as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS records (
                    id TEXT PRIMARY KEY, kind TEXT NOT NULL,
                    investigation_id TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    data TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS records_scope ON records(investigation_id,kind);
                CREATE TABLE IF NOT EXISTS history (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT,
                    record_id TEXT NOT NULL, investigation_id TEXT NOT NULL,
                    action TEXT NOT NULL, at TEXT NOT NULL, snapshot TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS history_scope ON history(investigation_id,seq);
                CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
                    record_id UNINDEXED, investigation_id UNINDEXED,
                    title, body, tokenize='unicode61'
                );
                CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                PRAGMA user_version=1;
            """)
        for provider in PROVIDERS:
            if self.credentials.has(provider) and self.credentials.address(provider) is None:
                self.credentials.bind(provider, self._address(self.settings(), provider))

    @staticmethod
    def _address(settings, provider):
        """The server address a provider's connection points at."""
        if provider == settings.get("provider") and settings.get("base_url"):
            return settings["base_url"]
        return settings.get("profiles", {}).get(provider, {}).get("base_url") or PROVIDERS.get(provider, {}).get("base_url", "")

    @contextmanager
    def connect(self):
        existing = getattr(self._local, "connection", None)
        if existing is not None:
            yield existing
            return
        db = sqlite3.connect(self.path, timeout=30)
        db.row_factory = sqlite3.Row
        try:
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

    @contextmanager
    def transaction(self):
        if getattr(self._local, "connection", None) is not None:
            yield
            return
        with self.connect() as db:
            self._local.connection = db
            try:
                yield
            finally:
                del self._local.connection

    @staticmethod
    def decode(row):
        if row is None:
            return None
        return {**json.loads(row["data"]), **{k: row[k] for k in
                ("id", "kind", "investigation_id", "created_at", "updated_at")}}

    def create(self, kind, investigation_id="", **data):
        stamp = now()
        record = {**data, "id": uuid.uuid4().hex, "kind": kind,
                  "investigation_id": investigation_id, "created_at": stamp, "updated_at": stamp}
        with self.connect() as db:
            db.execute("INSERT INTO records VALUES (?,?,?,?,?,?)", (
                record["id"], kind, investigation_id, stamp, stamp, json.dumps(data)))
            self._index(db, record, fresh=True)
            self._history(db, record, "created")
        return record

    def _history(self, db, record, action):
        db.execute("INSERT INTO history(record_id,investigation_id,action,at,snapshot) VALUES(?,?,?,?,?)",
                   (record["id"], record["investigation_id"] or record["id"], action, now(), json.dumps(record)))

    def _index(self, db, record, fresh=False):
        if record["kind"] not in {"artifact", "entity", "claim", "hypothesis", "note", "investigation"}:
            return
        # record_id is not an indexed column of the search table, so this DELETE reads all of it.
        # A new record has no row to remove; only a changed one pays for the scan.
        if not fresh:
            db.execute("DELETE FROM search_index WHERE record_id=?", (record["id"],))
        body = "\n".join(str(record.get(k, "")) for k in
                         ("text", "description", "statement", "question", "body", "aliases"))
        db.execute("INSERT INTO search_index VALUES(?,?,?,?)", (
            record["id"], record["investigation_id"], record.get("title", record.get("name", "")), body))

    def get(self, ident, required=True):
        with self.connect() as db:
            result = self.decode(db.execute("SELECT * FROM records WHERE id=?", (ident,)).fetchone())
        if required and result is None:
            raise ValueError("This record no longer exists.")
        return result

    def update(self, ident, **changes):
        with self.connect() as db:
            if not db.in_transaction:
                db.execute("BEGIN IMMEDIATE")
            record = self.decode(db.execute("SELECT * FROM records WHERE id=?", (ident,)).fetchone())
            if record is None:
                raise ValueError("This record no longer exists.")
            protected = {"id", "kind", "investigation_id", "created_at", "updated_at"}
            record.update({k: v for k, v in changes.items() if k not in protected})
            record["updated_at"] = now()
            data = {k: v for k, v in record.items() if k not in protected}
            db.execute("UPDATE records SET data=?,updated_at=? WHERE id=?",
                       (json.dumps(data), record["updated_at"], ident))
            self._index(db, record)
            self._history(db, record, "updated")
        return record

    def list(self, kind=None, investigation_id=None):
        clauses, args = [], []
        for key, val in (("kind", kind), ("investigation_id", investigation_id)):
            if val is not None:
                clauses.append(f"{key}=?")
                args.append(val)
        query = "SELECT * FROM records" + (" WHERE " + " AND ".join(clauses) if clauses else "")
        with self.connect() as db:
            return [self.decode(row) for row in db.execute(query + " ORDER BY created_at,id", args)]

    def live(self, investigation_id):
        """An investigation's records without what was retired."""
        return visible(self.list(investigation_id=investigation_id))

    def summaries(self):
        """Per investigation: how many records of each kind it holds and when it last changed. Retired records are not counted."""
        result = {}
        with self.connect() as db:
            retired = "SELECT id FROM records WHERE json_extract(data,'$.retired')=1"
            for row in db.execute("SELECT investigation_id,kind,COUNT(*) AS n,MAX(updated_at) AS latest FROM records "
                                  f"WHERE investigation_id!='' AND id NOT IN ({retired}) "
                                  f"AND COALESCE(json_extract(data,'$.artifact_id'),'') NOT IN ({retired}) GROUP BY investigation_id,kind"):
                entry = result.setdefault(row["investigation_id"], {"counts": {}, "last_activity": ""})
                entry["counts"][row["kind"]] = row["n"]
                entry["last_activity"] = max(entry["last_activity"], row["latest"])
            for row in db.execute("SELECT investigation_id,MAX(updated_at) AS latest FROM records WHERE investigation_id!='' GROUP BY investigation_id"):
                entry = result.setdefault(row["investigation_id"], {"counts": {}, "last_activity": ""})
                entry["last_activity"] = max(entry["last_activity"], row["latest"])
            # Renaming or archiving changes the investigation's own row, which holds no investigation_id.
            for row in db.execute("SELECT id,updated_at FROM records WHERE kind='investigation'"):
                entry = result.setdefault(row["id"], {"counts": {}, "last_activity": ""})
                entry["last_activity"] = max(entry["last_activity"], row["updated_at"])
        return result

    def pulse(self, investigation_id):
        """The newest change number for an investigation; it moves whenever any of its records does."""
        with self.connect() as db:
            return db.execute("SELECT COALESCE(MAX(seq),0) FROM history WHERE investigation_id=?", (investigation_id,)).fetchone()[0]

    def history(self, investigation_id=None, limit=300):
        with self.connect() as db:
            where, args = ("WHERE investigation_id=?", [investigation_id]) if investigation_id else ("", [])
            rows = db.execute(f"SELECT * FROM history {where} ORDER BY seq DESC LIMIT ?", [*args, limit])
            return [{**dict(r), "snapshot": json.loads(r["snapshot"])} for r in rows]

    def search(self, query, investigation_id=None, limit=100, count=False):
        """Records that hold every word of the query, best match first. With count, also how many there are in all."""
        import re
        terms = re.findall(r"\w+", query, re.UNICODE)
        if not terms:
            return ([], 0) if count else []
        match = " AND ".join('"' + term + '"' for term in terms)
        retired = "SELECT id FROM records WHERE json_extract(data,'$.retired')=1"
        where = (f"FROM search_index WHERE search_index MATCH ? AND record_id NOT IN ({retired}) AND record_id NOT IN "
                 f"(SELECT id FROM records WHERE json_extract(data,'$.artifact_id') IN ({retired}))")
        args = [match]
        if investigation_id:
            where += " AND investigation_id=?"
            args.append(investigation_id)
        with self.connect() as db:
            rows = db.execute(f"SELECT record_id,bm25(search_index) AS rank {where} ORDER BY rank LIMIT ?", [*args, limit]).fetchall()
            total = db.execute(f"SELECT COUNT(*) {where}", args).fetchone()[0] if count else 0
        results = [{**self.get(row["record_id"]), "match_type": "keyword", "rank": row["rank"]} for row in rows]
        return (results, total) if count else results

    def settings(self):
        defaults = {"provider": "none", "base_url": "", "model": "",
                    "key_env": "", "search_url": "", "search_provider": "",
                    "search_key_env": {k: v["key_env"] for k, v in SEARCH_PROVIDERS.items() if v["key_env"]},
                    "embedding_model": "", "embedding_provider": "",
                    "context_chars": 48000, "max_output_tokens": 4096, "anthropic_version": "2023-06-01",
                    "model_catalogs": {},
                    "profiles": {k: {**v, "model": "", "max_output_tokens": 4096} for k, v in PROVIDERS.items()}}
        with self.connect() as db:
            defaults.update({r["key"]: json.loads(r["value"]) for r in db.execute("SELECT * FROM settings")})
        # "none" is kept as chosen, so an address saved earlier does not switch web search back on.
        defaults["search_provider"] = search_kind(defaults) or ("none" if defaults["search_provider"] == "none" else "")
        return defaults

    def runtime_settings(self, provider=None):
        values = self.settings()
        if provider and provider != values["provider"]:
            values.update(values["profiles"].get(provider, PROVIDERS[provider]))
            values["provider"] = provider
        values["_api_key"] = self.credentials.get(values["provider"], self._address(values, values["provider"]))
        search = values["search_provider"]
        if SEARCH_PROVIDERS.get(search, {}).get("key_env"):
            values["_search_key"] = self.credentials.get("search:" + search, SEARCH_PROVIDERS[search]["base_url"])
        return values

    def save_settings(self, values):
        values = dict(values)
        current = self.settings()
        if values.get("provider") in PROVIDERS and values["provider"] != current["provider"]:
            # Switching connection brings that connection's own address, key source and model with it,
            # so a request never goes to the previous provider's address.
            profile = {**PROVIDERS[values["provider"]], **current["profiles"].get(values["provider"], {})}
            for key in ("base_url", "key_env", "model", "max_output_tokens"):
                values.setdefault(key, profile.get(key, 4096 if key == "max_output_tokens" else ""))
        for name in [values.get("key_env", ""), *(p.get("key_env", "") for p in values.get("profiles", {}).values())]:
            check_key_env(name)
        if values.get("search_provider") and values["search_provider"] not in {"none", *SEARCH_PROVIDERS}:
            raise ValueError("Choose SearXNG, Brave Search or Tavily as the search connection, or no web search.")
        if "search_key_env" in values:
            names = {k: check_key_env(str(v).strip()) for k, v in dict(values["search_key_env"]).items() if k in SEARCH_PROVIDERS}
            values["search_key_env"] = {**current["search_key_env"], **names}
        # A search key is kept the way a model key is: encrypted, and tied to the one address it is for.
        for search, secret_value in values.pop("search_api_keys", {}).items():
            if SEARCH_PROVIDERS.get(search, {}).get("key_env") and secret_value:
                self.credentials.save("search:" + search, secret_value, SEARCH_PROVIDERS[search]["base_url"])
        merged = {**current, **{k: values[k] for k in ("provider", "base_url") if values.get(k)},
                  "profiles": {**current["profiles"], **{name: {**current["profiles"].get(name, {}), **profile}
                                                         for name, profile in values.get("profiles", {}).items()}}}
        for provider, secret_value in values.pop("api_keys", {}).items():
            if provider in PROVIDERS and secret_value:
                self.credentials.save(provider, secret_value, self._address(merged, provider))
        secret = values.pop("api_key", "")
        if secret:
            self.credentials.save(merged["provider"], secret, self._address(merged, merged["provider"]))
        if "provider" in values:
            profiles = self.settings()["profiles"]
            for name, profile in values.get("profiles", {}).items():
                if name in PROVIDERS:
                    profiles[name] = {**profiles.get(name, PROVIDERS[name]), **{k: v for k, v in profile.items()
                        if k in {"base_url", "model", "key_env", "max_output_tokens"}}}
            provider = values["provider"]
            profiles[provider] = {**profiles.get(provider, PROVIDERS.get(provider, {})),
                                  **{k: values[k] for k in ("base_url", "model", "key_env", "max_output_tokens") if k in values}}
            values["profiles"] = profiles
        allowed = self.settings().keys()
        with self.connect() as db:
            for key, value in values.items():
                if key in allowed:
                    db.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", (key, json.dumps(value)))
        return self.settings()

    def snapshot(self, investigation_id, before=None):
        if not before:
            return self.list(investigation_id=investigation_id)
        with self.connect() as db:
            rows = db.execute("SELECT snapshot FROM history WHERE investigation_id=? AND at<=? ORDER BY seq",
                              (investigation_id, before))
            latest = {}
            for row in rows:
                obj = json.loads(row["snapshot"])
                if obj["kind"] != "investigation":
                    latest[obj["id"]] = obj
            return list(latest.values())
