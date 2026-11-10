import hashlib
import io
import json
import re
import zipfile

from . import conflicts
from .store import now, visible


def dossier(store, investigation_id):
    investigation = store.get(investigation_id)
    records = visible(store.list(investigation_id=investigation_id))  # what was retired stays out of the dossier
    groups = {}
    for record in records:
        groups.setdefault(record["kind"], []).append(record)
    lines = [f"# {investigation['title']}", "", investigation.get("description", ""), "",
             f"Exported {now()}. Source assertions and model analyses are not independent verification.", "",
             "## Evidence inventory", ""]
    for a in groups.get("artifact", []):
        lines += [f"### {a['title']}", f"- Record: `{a['id']}`", f"- Original: `{a['filename']}`",
                  f"- SHA-256: `{a['sha256']}`", f"- Acquired: {a['created_at']}",
                  f"- Source: {a.get('url') or 'User-supplied material'}", f"- Extraction: {a['extraction']['method']}", ""]
        lines += [f"- Limitation: {w}" for w in a["extraction"].get("warnings", [])]
    lines += ["## Attributable claims", ""]
    for c in groups.get("claim", []):
        anchor = c.get("anchor", {})
        lines += [f"- **{c['status']}** — {c['statement']}",
                  f"  Source `{c['artifact_id']}`, page {anchor.get('page')}, line {anchor.get('line')}; {c.get('rationale', '')}"]
    found = conflicts.find(records)
    if found:
        titles = {a["id"]: a["title"] for a in groups.get("artifact", [])}
        lines += ["", "## Possible conflicts between sources", "",
                  f"{conflicts.RULE}. These are candidates to read side by side, not a finding about which source is right.", ""]
        for pair in found:
            lines += [f"- {titles.get(pair['artifacts'][0], pair['artifacts'][0])}: {pair['statements'][0]}",
                      f"  {titles.get(pair['artifacts'][1], pair['artifacts'][1])}: {pair['statements'][1]}",
                      "  Differs: " + "; ".join(f"{d['a']} / {d['b']}" for d in pair["differences"])]
    asked = conflicts.suggested(records)
    if asked and asked["pairs"]:
        titles = {a["id"]: a["title"] for a in groups.get("artifact", [])}
        lines += ["", "## Disagreements suggested by a model", "",
                  f"{conflicts.SUGGESTED} Asked of {asked['model'] or 'a model'}; each pair was checked to name two claims from different sources.", ""]
        for pair in asked["pairs"]:
            lines += [f"- {titles.get(pair['artifacts'][0], pair['artifacts'][0])}: {pair['statements'][0]}",
                      f"  {titles.get(pair['artifacts'][1], pair['artifacts'][1])}: {pair['statements'][1]}",
                      f"  The model's reason: {pair['reason']}"]
    lines += ["", "## Entities and identity candidates", ""]
    lines += [f"- {e['name']} — {e.get('entity_type', 'unclassified')}; {e['status']}" for e in groups.get("entity", [])]
    lines += ["", "## Timeline (source date mentions)", ""]
    lines += [f"- {e['date']}: {e['title']} [source `{e['artifact_id']}`]" for e in sorted(groups.get("event", []), key=lambda e: e["date"])]
    lines += ["", "## Competing hypotheses", ""]
    for h in groups.get("hypothesis", []):
        lines += [f"### {h['title']}", h.get("statement", ""), f"Status: {h['status']}",
                  f"Falsification criteria: {h.get('falsification', 'Not yet specified')}",
                  f"Supporting evidence: {', '.join(h.get('support', [])) or 'None attached'}",
                  f"Challenging evidence: {', '.join(h.get('challenge', [])) or 'None attached'}", ""]
    lines += ["## Notes and open questions", ""]
    lines += [f"- {n.get('title', 'Note')}: {n.get('body', '')}" for n in groups.get("note", [])]
    lines += ["", "## Research history", ""]
    for op in groups.get("operation", []):
        if op.get("parent_id"):
            continue
        lines += [f"### {op['title']}", f"{op['mode']} · {op['status']} · {op['created_at']}", op.get("message", ""), ""]
        if op.get("analysis"):
            lines += ["Model analysis (not independent evidence):", "```json", json.dumps(op["analysis"].get("output", op["analysis"]), indent=2), "```", ""]
    return "\n".join(lines)


def archive(store, investigation_id):
    buffer = io.BytesIO()
    records = [r for r in store.list(investigation_id=investigation_id) if r["kind"] != "embedding"]
    payload = {"format": "rabbit-hole", "version": 1, "exported_at": now(),
               "investigation": store.get(investigation_id), "records": records,
               "history": store.history(investigation_id, 2147483647)}
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zipped:
        zipped.writestr("investigation.json", json.dumps(payload, indent=2))
        zipped.writestr("dossier.md", dossier(store, investigation_id))
        for digest in {r["sha256"] for r in records if r["kind"] == "artifact"}:
            zipped.write(store.blobs / digest, "originals/" + digest)
    return buffer.getvalue()


def restore(store, raw):
    try:
        with store.transaction():
            return _restore(store, raw)
    except (zipfile.BadZipFile, KeyError, json.JSONDecodeError, UnicodeDecodeError):
        raise ValueError("That file is not a RABBIT//HOLE archive. Choose a .rabbit.zip file made with Export, Complete research archive. Nothing was imported.") from None


def _restore(store, raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as zipped:
        payload = json.loads(zipped.read("investigation.json"))
        if payload.get("format") != "rabbit-hole" or payload.get("version") != 1:
            raise ValueError("This is not a supported RABBIT//HOLE archive.")
        records = payload["records"]
        originals = {}
        for record in records:
            if record["kind"] == "artifact":
                digest = record["sha256"]
                if not re.fullmatch("[a-f0-9]{64}", digest):
                    raise ValueError("Invalid original artifact hash.")
                content = zipped.read("originals/" + digest)
                if hashlib.sha256(content).hexdigest() != digest:
                    raise ValueError("An original artifact failed its integrity check. Nothing was imported.")
                originals[digest] = content
    original = payload["investigation"]
    investigation = store.create("investigation", title=original["title"] + " (restored)",
        description=original.get("description", ""), restored_from=original["id"], status="active")
    mapping = {original["id"]: investigation["id"]}
    for digest, content in originals.items():
        path = store.blobs / digest
        if not path.exists():
            path.write_bytes(content)
    protected = {"id", "kind", "investigation_id", "created_at", "updated_at"}
    for record in records:
        data = {k: v for k, v in record.items() if k not in protected}
        if record["kind"] == "watch":
            data["enabled"] = False
        if record["kind"] == "operation" and data.get("status") in {"running", "queued"}:
            data["status"] = "paused"
        data["original_created_at"] = record["created_at"]
        created = store.create(record["kind"], investigation["id"], **data)
        mapping[record["id"]] = created["id"]

    def remap(value):
        if isinstance(value, str):
            return mapping.get(value, value)
        if isinstance(value, list):
            return [remap(v) for v in value]
        if isinstance(value, dict):
            return {k: remap(v) for k, v in value.items()}
        return value

    for record in records:
        current = store.get(mapping[record["id"]])
        store.update(current["id"], **{k: remap(v) for k, v in current.items() if k not in protected})
    store.create("import_history", investigation["id"], title="Original archived history",
                 events=remap(payload.get("history", [])), exported_at=payload.get("exported_at"))
    return investigation
