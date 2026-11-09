# Overview progress (acceptance gate: **85%**)

Scored against `rabbithole_project_overview.md`. Update when capabilities land.

| Area | Weight | Score (0–100) | Notes |
|------|--------|---------------|-------|
| DROP multimodal ingest | 10 | 58 | text/file/pdf/url + URL batch; CSV/TSV rows → row-anchored claims; source files → line-anchored definitions/comments with code entities; JSON records → `path $.a[0].b` anchored claims; images preserved with header-read dimensions and an explicit no-OCR note; intake report on every drop and per artifact (`/artifacts/:id/intake`): submitted / already known (repeated names, echoes, cited held artifacts) / unfamiliar (new names, unsupported claims) / entry points (open questions touching it) / quality statements; Inspector intake panel. Missing: OCR, audio/video transcription, directory/repository compound drops, alias detection at intake |
| BURROW autonomous depth | 12 | 68 | verified live on Ollama: planner tasks, grounded tool calls, hypotheses on ledger, forced finish turn; branch convergence detection recorded as findings; abortable lanes + live campaign registry with Terminate (verified live); planner tasks carry explicit `done` criteria; every branch gets a measured outcome on the ledger (purpose, status, steps/turns/tools, grounded vs inferred vs unverified, criterion met/unmet, next actions); campaign ledger delta (claims/hypotheses/artifacts/questions/contradictions); contradiction-triggered follow-ups (`triggered`); fork/resume from a branch's next action via `objective` (verified live). Missing: pause, relevance thresholds, information-gain ranking inside the burrow itself |
| WEAVE graph | 8 | 62 | path highlight, component clustering, hubs/bridges/isolated, recordedAt snapshots, `/graph/diff` temporal difference + relabel list |
| TRIBUNAL | 8 | 62 | verified live: parallel lanes, adjudicator contradictions recorded on ledger, numeric-conflict rule |
| ECHO cross-memory | 8 | 72 | global search API + UI; derived cross-investigation echoes (shared bytes / names / propositions) with status disagreement, dossier section, `compare` command |
| FRONTIER monitoring | 8 | 58 | watches, per-investigation schedule, change detection, missing-source fetch, echoes in briefings, execution contract on the ledger (auto/ask fetch+burrow, authorized hosts, turns/pass), research-opportunity ranking with novelty penalty, pending decisions |
| Command center views | 14 | 70 | +ledger cap control, honest model health, graph analytics/diff, echoes, contract + opportunities + pending decisions in Agents monitor, `changed`/`compare` commands; Map: graticule, proximity clusters, measured distances (haversine), year filter, per-point dating with uncertainty; Timeline: per-source lanes, missing intervals, non-overlapping sources, one-subject-several-dates, uncertain filter, sync to graph; Hypothesis Lab: evidence matrix (support, contested support, falsifiable, rivals sharing claims), Examine → live tribunal (verified) |
| Agent fabric | 10 | 64 | model probe, JSON dialect parser, per-lane budgets, raw-output audit on parse failure, abort signals through every lane, active-campaign monitor |
| Provenance / ledger | 12 | 87 | +budget_raised event, contradiction author, derived numeric conflicts, claim locators derived from anchors |
| Semantic / hybrid search | 10 | 62 | BM25 over stemmed tokens + character-trigram resemblance (`packages/evidence/src/rank.ts`); every hit carries score, matched terms, and an explicit match grade (exact / lexical / semantic) so resemblance is never shown as a verified hit; global ECHO search merges by score; UI badges per hit. Missing: vector embeddings, cross-language neighbours, graph/temporal/geo-constrained queries |

**Weighted total:** **67.1%** = Σ(weight × score) / 100 (gate **85%**). Earlier headline figures were not recomputed from the table; this one is.

**Rule:** no “done” below **85%** weighted total. Update this table when slices land.

## Live verification log

- 2026-11-09 — Ollama `llama3.2:3b`. Root cause of "nothing works": `OLLAMA_HOST=127.0.0.1:11434` (no scheme) broke every model call; health reported green anyway. Fixed, health now probes. Burrow: planner → investigator, 6 tool calls, 3 hypotheses. Tribunal: 4 roles complete in 11s, adjudicator-named contradiction recorded, claim relabeled `contested`.
