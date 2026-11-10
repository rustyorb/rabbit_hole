"""Conflict candidates between sources, derived from the claim text alone.

Two claims from different sources are a candidate when they are the same sentence
word for word and disagree only in a number or a date. Nothing here decides which
source is right; it points at the pair so a person can read both passages.

It sees verbatim sentences only. "Revenue was 4.2 million" against "revenues of 4.9
million" is not reported, and a line that any one source repeats with different
numbers (a page footer, a table row) is treated as a template and skipped.
"""
import hashlib
import re

RULE = "Same sentence, different number or date"
_TOKEN = re.compile(r"(?:(?<![^\W_])[-−](?=\d))?[^\W_]+(?:[-.,:/'’][^\W_]+)*")
_HAS_LETTER = re.compile(r"[^\W\d_]")
# A reference marker in the text ([245], [a], [n 5], [note 3], [citation needed]) numbers the page's
# footnotes, not anything the sentence says. web/views.js marks numbers by the same rule.
_MARKER = re.compile(r"\[\s*(?:\d+|[a-z]{1,2}|(?:n|note|nb|lower-alpha)\s*\d+|citation needed)\s*\]", re.I)


def signature(statement):
    """Returns (words with every number replaced by '#', the numbers in order)."""
    words, numbers = [], []
    for token in _TOKEN.findall(_MARKER.sub(" ", statement).casefold()):
        if _HAS_LETTER.search(token):
            words.append(token)
        else:
            words.append("#")
            numbers.append(token)
    return tuple(words), tuple(numbers)


def find(records):
    """Conflict candidates among the claim records, most numbers-in-common first."""
    groups = {}
    for claim in records:
        if claim.get("kind") != "claim" or not claim.get("artifact_id"):
            continue
        words, numbers = signature(claim.get("statement", ""))
        # A line of little but figures (a coordinate line, a table row) is a template, not a sentence.
        if numbers and sum(len(word) >= 3 and word != "#" for word in words) >= 3:
            groups.setdefault(words, []).append((numbers, claim))
    found = []
    for members in groups.values():
        by_source = {}
        for numbers, claim in members:
            by_source.setdefault(claim["artifact_id"], set()).add(numbers)
        if any(len(values) > 1 for values in by_source.values()):
            continue
        for index, (left_numbers, left) in enumerate(members):
            for right_numbers, right in members[index + 1:]:
                if left["artifact_id"] == right["artifact_id"] or left_numbers == right_numbers:
                    continue
                differences = [{"position": i, "a": a, "b": b}
                               for i, (a, b) in enumerate(zip(left_numbers, right_numbers)) if a != b]
                # A sentence whose numbers all differ is usually the next row of a series
                # (another year, another amount), not a disagreement about one fact.
                if len(left_numbers) > 1 and len(differences) == len(left_numbers):
                    continue
                first, second = sorted((left, right), key=lambda c: (c.get("created_at", ""), c["id"]))
                if first is not left:
                    differences = [{**d, "a": d["b"], "b": d["a"]} for d in differences]
                found.append({"id": hashlib.sha256((first["id"] + second["id"]).encode()).hexdigest()[:16],
                              "rule": RULE, "claims": [first["id"], second["id"]],
                              "artifacts": [first["artifact_id"], second["artifact_id"]],
                              "statements": [first["statement"], second["statement"]],
                              "differences": differences, "shared_numbers": len(left_numbers) - len(differences)})
    found.sort(key=lambda c: (-c["shared_numbers"], c["id"]))
    return found


# ---- Suggestions from a model -------------------------------------------------------------------
#
# The rule above cannot see "revenue was 4.2 million" against "revenues of 4.9 million". A model can
# be asked, and what it answers is checked here before anyone sees it. A suggestion is a pair of
# passages to read side by side; it never changes how a claim is classified.

SUGGESTED = "Suggested by a model. Read both passages; this is not a finding."
_WORD = re.compile(r"[^\W\d_]{4,}")


def _groups(records):
    """Claim id -> the source it belongs to. Two saved versions of one address are one source."""
    sources = {a["id"]: a.get("source_group") or a["id"] for a in records if a.get("kind") == "artifact"}
    return {c["id"]: sources.get(c["artifact_id"], c["artifact_id"]) for c in records
            if c.get("kind") == "claim" and c.get("artifact_id") and c.get("statement")}


def listing(records, limit):
    """The claims to put before a model, within a character limit shared fairly between the sources.

    Returns (payload, handles, total): the payload names sources s1, s2... and claims c1, c2...; handles
    maps each short claim id back to the record. When a source's claims do not all fit its share, the
    ones that share uncommon words with another source go first, and those carrying a number before those without.
    """
    group = _groups(records)
    claims = [c for c in records if c.get("id") in group]
    titles = {a["id"]: a.get("title") or a.get("filename") or "" for a in records if a.get("kind") == "artifact"}
    words, used_by, frequency = {}, {}, {}
    for claim in claims:
        words[claim["id"]] = set(_WORD.findall(claim["statement"].casefold()))
        for word in words[claim["id"]]:
            used_by.setdefault(word, set()).add(group[claim["id"]])
            frequency[word] = frequency.get(word, 0) + 1

    def weight(claim):
        shared = sum(1 / frequency[word] for word in words[claim["id"]] if len(used_by[word]) > 1)
        return shared * (2 if re.search(r"\d", claim["statement"]) else 1)

    by_source = {}
    for claim in claims:
        by_source.setdefault(claim["artifact_id"], []).append(claim)
    cost = lambda claim: len(claim["statement"]) + 40
    # Every source gets an equal share of the limit; what a short source does not need goes to the longer ones.
    order, remaining, chosen = sorted(by_source, key=lambda a: sum(map(cost, by_source[a]))), limit, set()
    for position, artifact in enumerate(order):
        share = remaining // (len(order) - position)
        for claim in sorted(by_source[artifact], key=weight, reverse=True):
            if cost(claim) <= share:
                share -= cost(claim)
                remaining -= cost(claim)
                chosen.add(claim["id"])
    names = {artifact: f"s{n}" for n, artifact in enumerate(by_source, 1)}
    handles, lines = {}, []
    for claim in claims:
        if claim["id"] in chosen:
            handle = f"c{len(handles) + 1}"
            handles[handle] = claim["id"]
            lines.append({"id": handle, "source": names[claim["artifact_id"]], "statement": claim["statement"]})
    payload = {"sources": [{"source": name, "title": titles.get(artifact, "")} for artifact, name in names.items()], "claims": lines}
    return payload, handles, len(claims)


def check(reply, handles, records):
    """What survives of a model's suggestions: (kept, dropped), dropped being a count per reason.

    A pair is kept only when both claims were sent and still exist, come from different sources, are
    given a reason, and are not already a candidate found from the text alone.
    """
    claims = {c["id"]: c for c in records if c.get("kind") == "claim"}
    group = _groups(records)
    verbatim = {frozenset(c["claims"]) for c in find(records)}
    kept, dropped, seen = [], {}, set()

    def drop(why):
        dropped[why] = dropped.get(why, 0) + 1

    pairs = reply.get("pairs") if isinstance(reply, dict) else reply
    if not isinstance(pairs, list):
        return [], {"was not a list of pairs": 1}
    for pair in pairs:
        if not isinstance(pair, dict):
            drop("was not in the form asked for")
            continue
        ids = [handles.get(str(pair.get(side, "")).strip()) for side in ("a", "b")]
        reason = " ".join(str(pair.get("reason") or "").split())[:400]
        if not all(ident in group for ident in ids):
            drop("named a claim that does not exist")
        elif ids[0] == ids[1]:
            drop("paired a claim with itself")
        elif group[ids[0]] == group[ids[1]]:
            drop("paired two claims from the same source")
        elif frozenset(ids) in verbatim:
            drop("was already listed as the same sentence with a different number")
        elif frozenset(ids) in seen:
            drop("repeated an earlier suggestion")
        elif not reason:
            drop("gave no reason")
        else:
            seen.add(frozenset(ids))
            first, second = sorted((claims[ids[0]], claims[ids[1]]), key=lambda c: (c.get("created_at", ""), c["id"]))
            kept.append({"id": hashlib.sha256((first["id"] + second["id"]).encode()).hexdigest()[:16],
                         "claims": [first["id"], second["id"]], "artifacts": [first["artifact_id"], second["artifact_id"]],
                         "statements": [first["statement"], second["statement"]], "reason": reason})
    return kept, dropped


def suggested(records):
    """The newest finished model comparison, with the pairs that still hold up; None when none was run."""
    runs = [r for r in records if r.get("kind") == "operation" and r.get("mode") == "conflicts"
            and not r.get("parent_id") and r.get("status") == "complete"]
    if not runs:
        return None
    run = max(runs, key=lambda r: (r.get("created_at", ""), r["id"]))
    group = _groups(records)
    verbatim = {frozenset(c["claims"]) for c in find(records)}
    pairs = [p for p in run.get("suggestions") or [] if all(i in group for i in p["claims"]) and frozenset(p["claims"]) not in verbatim]
    return {"operation_id": run["id"], "model": run.get("model", ""), "at": run.get("finished_at") or run.get("updated_at"),
            "rule": SUGGESTED, "pairs": pairs, "dropped": run.get("dropped") or {},
            "sent_claims": run.get("sent_claims"), "total_claims": run.get("total_claims")}
