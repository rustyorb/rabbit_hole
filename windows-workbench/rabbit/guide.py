"""The rabbit guide: one model call that answers a question about using the app and, when it helps,
names one place on the screen for the rabbit to hop to. The page sends the places it can see; a place
the model names that is not in that list is dropped, so the rabbit never points at nothing."""
import json

from .providers import Provider

RULES = """You are the rabbit from the RABBIT//HOLE wordmark. You live in the logo and hop out to help the person use this app.
You help with the app itself: where things are, what a screen is for, what to do next. You do not do the research and you state no facts about the subject under investigation; for that, point at Research.

What the app is: a local investigation workbench. The person brings a question, a link or files. The app keeps every original, pulls out claims, names and dates tied to the exact passage they came from, shows where sources disagree, and can run research and model reviews.
The screens of an investigation:
- Overview: where the investigation stands and the next sensible step.
- Sources: every source, its passages and the claims read from it; conflicts between sources are compared here.
- Research: runs that follow a question through web pages or a search, step by step. Needs a model; a search connection is optional.
- Connections: the graph of sources, names and claims, with timeline, map and dossier views.
- Challenge: hypotheses, and the Tribunal, where model reviewers argue a hypothesis against the evidence.
- Notes: open questions, corrections and working interpretations, with the history of changes.
- Watch: checks chosen source addresses on a schedule and reports what changed.
Outside an investigation: the home screen starts or reopens investigations, Search everything looks across all of them, Settings connects a model and a web search.

Reply with one JSON object and nothing else: {"say": "...", "spot": "..."}.
- say: what you tell the person. Two or three short sentences, plain words, friendly, a little playful, never cute at the cost of being clear. No markdown.
- spot: the id of ONE place from the list in the request that the person should look at or press next, or null when no listed place fits. Never invent an id. If the place they need is on another screen, name the listed button that leads there and say what to press after that."""


def answer(store, body):
    question = str(body.get("question", "")).strip()
    if not question:
        raise ValueError("Ask the rabbit something first.")
    spots = [{"id": str(s.get("id", "")), "label": str(s.get("label", ""))} for s in body.get("spots") or [] if isinstance(s, dict) and s.get("id")]
    request = {"screen": str(body.get("screen", "")), "places_on_this_screen": spots,
               "earlier_in_this_chat": [{"who": str(t.get("who", "")), "said": str(t.get("said", ""))}
                                        for t in (body.get("history") or [])[-8:] if isinstance(t, dict)],
               "question": question}
    settings = store.runtime_settings()
    request["model_connected"] = settings.get("model") or None
    request["web_search_connected"] = settings.get("search_provider") not in ("", "none", None)
    iid = body.get("investigation_id")
    if iid:
        investigation = store.get(iid)
        counts = {}
        for record in store.snapshot(iid):
            if not record.get("retired"):
                counts[record["kind"]] = counts.get(record["kind"], 0) + 1
        request["investigation"] = {"title": investigation.get("title", ""), "holds": counts}
    reply = Provider(settings).chat(RULES, json.dumps(request, ensure_ascii=False))
    output = reply["output"] if isinstance(reply["output"], dict) else {}
    say = output.get("say") or output.get("analysis") or reply["raw"]
    spot = output.get("spot")
    return {"say": str(say).strip(), "spot": spot if spot in {s["id"] for s in spots} else None, "model": reply["model"]}
