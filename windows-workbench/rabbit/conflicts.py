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


def signature(statement):
    """Returns (words with every number replaced by '#', the numbers in order)."""
    words, numbers = [], []
    for token in _TOKEN.findall(statement.casefold()):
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
        if numbers and len(words) >= 3:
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
