# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Two programs, one repo

RABBIT//HOLE is a local investigative workbench. The repo holds two implementations that **share no code and no data format**. Decide which one a task is about before touching anything; a capability in one does not exist in the other.

| | Root (TypeScript) | `windows-workbench/` (Python) |
|---|---|---|
| Stack | pnpm workspace, Node ≥ 22, Hono, React 19 + Vite, Vitest | Python ≥ 3.11 standard library, SQLite FTS5, browser-native JS modules; no install, no build step |
| Storage | Append-only event log, everything else derived on read | Mutable `records` rows + `history` snapshots |
| Ports | API 8787, workbench 5173 | 4783 |
| Docs | `README.md`, `docs/OVERVIEW_PROGRESS.md` | its own `README.md`, `AGENTS.md`, `docs/` |

`rabbithole_project_overview.md` is the north star for both.

## Working agreement

- Owner's standing instruction (2026-11-09): "always push and merge". Commit finished work, push the branch, open a pull request and merge it once its checks pass, without asking each time. Stage files by name.
- The copy of the Windows workbench that runs day to day is outside this repo, at `P:\rabbit_hole`. It is not a git checkout and it holds the live `data/`. Changes made here do not reach it until its files are replaced and its server is restarted; ask before doing either.

## Completion gate (from `.cursor/rules/overview-85-gate.mdc`, always applies)

- `rabbithole_project_overview.md` is the acceptance standard. Work is not "done" while measured overview coverage is below **85%** (71.4% as of 2026-11-09), even after commits, passing tests, or closed todos.
- Score against §03–§05 and §12–§14 using the weighted table in `docs/OVERVIEW_PROGRESS.md`. Update that table (score, notes, recomputed weighted total) whenever a capability lands, and add live model runs to its verification log.
- Prefer vertical slices that advance several rows at once (provenance + UI + agents).
- End a pause with: full-overview %, Foundation %, last commit, what shipped, what is next.

## Commands: TypeScript monorepo (run from repo root)

```bash
pnpm install
pnpm dev          # server (tsx watch, :8787) + workbench (Vite, :5173, proxies /api)
pnpm test         # vitest in evidence, ingest, agents, server
pnpm typecheck    # tsc --noEmit in all five packages
pnpm build        # tsc emit for evidence/ingest, vite build for workbench

# one test file / one test by name
pnpm --filter @rabbit-hole/agents exec vitest run tests/router.test.ts
pnpm --filter @rabbit-hole/evidence exec vitest run tests/epistemic.test.ts -t "numeric"
```

There is no linter. The workbench has no tests; `typecheck` is its only check.

Server environment: `PORT`, `RABBIT_DATA_DIR` (default `./data`: `ledger.sqlite` + `blobs/`), `RABBIT_FRONTIER_TICK_MS` (`0` disables the scheduled Frontier), `RABBIT_FETCH_ALLOW_PRIVATE=1` (lets URL fetches reach private addresses). Model selection is by env and listed in `README.md`; lanes are routed with `RABBIT_MODEL_LIGHT` / `RABBIT_MODEL_DEEP` / `RABBIT_MODEL_PANEL` as `provider:model`, and `RABBIT_ROUTE_<ROLE>=light|deep` overrides one role. With no model, ingest, graph and dossier still work and the agent endpoints return `model_unavailable`.

## Commands: Windows workbench (run from `windows-workbench/`)

```powershell
python -X utf8 app.py                      # http://127.0.0.1:4783; --port, --data-dir, --no-example, --lan <subnet>
python -X utf8 -m unittest discover -s tests -v     # ~90 s
python -X utf8 -m unittest tests.test_core.CoreTests.test_claim_and_entity_anchors_are_exact
python -X utf8 -m compileall -q app.py rabbit
node --check web/app.js                    # also journey.js, views.js
python installer/build.py --makensis C:\tools\nsis\makensis.exe   # writes dist/RabbitHole-Setup-x64.exe
```

Tests must run from `windows-workbench/` (they import `app` directly) and write scratch data to `work/`.

The root `README.md` follows the owner's house style (hero, themed badges, SVG dividers, an animated SVG diagram, real screenshots and a timelapse). Its images are never drawn by hand: `python -X utf8 docs/readme/capture.py`, run from the repo root, starts the Windows workbench on a spare port with an empty data folder, drives it in Chrome, and rewrites everything in `docs/readme/`. Re-run it when the interface changes, and update the counts the README quotes from `docs/readme/run.json`.

## Architecture: TypeScript monorepo

Dependency direction: `evidence` (no deps) and `ingest` (only `pdf-parse`) are leaves; `agents` uses both; `apps/server` uses all three; `apps/workbench` talks to the server over HTTP and imports a few pure helpers from `ingest`.

Workspace packages export `./src/index.ts` directly. There is no build between packages: `tsx` and Vitest consume the sources (the Vitest configs inline the workspace deps). Relative imports carry `.js` extensions (NodeNext). `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are on, which is why payloads are read as `payload["key"]` with type checks and optional fields are declared `T | undefined`.

### `packages/evidence`: the ledger

- **One table, append-only.** `store.ts` is the write side: every mutation is an `EvidenceStore` method that appends events inside a transaction. `project.ts` is the read side: `project()` folds the events, `dossierFrom()` builds the `Dossier`. Claims' epistemic status, the graph and its analytics, open questions, opportunities, echoes and identity candidates are recomputed on every read and never stored.
- **Adding a kind of record** touches four places: `EventType` in `types.ts`, an append method in `store.ts`, a case in `apply()` in `project.ts`, and the `Dossier` shape. The workbench keeps a hand-written copy of these types in `apps/workbench/src/types.ts`; change both.
- **Epistemic labels are derived, never assigned.** `classifyClaim` in `epistemic.ts` computes the status from provenance (anchors, independent sources, recorded contradictions, numeric conflicts). No API, tool or agent can pass a label in; they record contradictions or hypotheses and the rule engine relabels. Independence is counted per source, not per artifact: `sourceGroups` in `lineage.ts` joins artifacts linked by `supersedes` or `cites`, or fetched from the same URL, so a newer snapshot of a page never corroborates the older one.
- **Nothing is deleted.** Tombstone/restore, identity merge/split and supersession are events. Tombstoning an artifact also hides the claims and entities read from it, and a re-drop of the same bytes finds the tombstoned artifact instead of filing a second copy. Time travel is bitemporal: `asOf.recordedAt` filters in SQL, `asOf.validTime` filters in the fold.
- **The budget is on the ledger.** `toolCallLimit` (default 200 per investigation) counts every `operation.recorded` event: ingests, agent steps, hypotheses, contradictions. When it is spent the store throws `StoreError`, and it can only be raised (`raiseBudget`). This is why agent code wraps ledger writes in try/catch and carries on with the in-memory trace. `store.budget()` reports what is left; a compound drop checks it before writing anything, and a campaign that finishes after the cap is spent is still returned with `recorded: false`.
- Blobs are content-addressed by SHA-256; a repeated drop of the same bytes in one investigation records `ingest.duplicate` and skips extraction.
- Every read replays the whole event log; there are no snapshots or projections tables.

### `packages/ingest`: deterministic extraction

Text in, `Extraction` out (`claims`, `entities`, `mentions`, all with character offsets). No model calls. Format-specific shapers produce anchorable text: CSV/TSV rows, source-code definitions, JSON as `$.path = value` lines, image header metadata, ZIP archives and directory drops through `planRepository` into one manifest artifact that cites a child artifact per file. The server's `shapeText` picks the shaper.

The workbench imports `dates`, `geo`, `spatial` and `temporal` helpers from this package's barrel into the browser bundle. Keep those modules free of Node APIs.

### `packages/agents`: the workforce

- **`runAgent` (`run.ts`) is the only loop.** The model replies with one JSON object, either a tool call or a finish, parsed by the deliberately tolerant `parseAgentAction` in `contract.ts`. Provider-native tool calling is not used. Tools (`tools.ts`) read and write the ledger only, plus `fetch_url`, which preserves the page as an artifact.
- **Grounding is checked, not trusted.** A finding marked `retrieved` whose text did not appear in a tool observation is downgraded to `unverified`; inferences and unverified findings are stored as hypotheses, never as claims.
- **`CONTRACT_VERSION`** is stamped on every trace and `agent.start` step. Bump it when the role contract text, the tool list or the finish shape changes.
- **Campaigns** compose `runAgent`: `burrow.ts` (planner, then gain-ranked investigator branches in parallel via `prioritize.ts`, following `nextActions` to a depth), `tribunal.ts` (evidence / skeptic / source in parallel with isolated context and separate budget lanes, then an adjudicator that sees only their briefs and may name contradicting claim ids), `frontier.ts` (one bounded pass over `dossier.opportunities` under the investigation's `FrontierPolicy`; unauthorized work is reported as pending).
- **Models** are `{ id, complete({ system, messages }) }` (`model.ts`). `router.ts` maps roles to light/deep lanes; a misconfigured lane is reported as a warning, never swapped for another provider. `BudgetMeter` carries turns, tool calls, the abort signal and the pause gate through every lane. The caps are hard: `allocateTurns` hands out exactly the total (branches that cannot get the floor are skipped with a reason), planner usage is deducted, and the forced finish is the last budgeted turn.
- **Tests script the model.** `scriptedModel([...])` returns exact JSON replies in order, so a change to how many model calls a campaign makes, or in what order, breaks existing scripts. `evals.ts` is the golden set, run on throwaway stores.

### `apps/server` and `apps/workbench`

`createApp(store, { model, toolOptions, openScratchStore })` in `app.ts` builds the whole Hono app; tests open a temp store and call `app.request(...)` without listening. `index.ts` only wires env, the store, the router and the Frontier timer. The in-memory `active` campaign map exists solely for pause/resume/stop; the durable record is on the ledger. `POST /api/investigations/:id/drop` is the single intake door: JSON (`text`, `url`, `urls`, `fragments`) or multipart (`file`; `files` + `paths`, which is one directory drop under a manifest when the paths have folders and separate single-file drops when they do not; a ZIP becomes a repository drop).

The server answers only to a local `Host` and to an `Origin` equal to that host, sends no CORS grant, and refuses a request over 64 MB. The dev proxy in `apps/workbench/vite.config.ts` therefore uses the object form with `changeOrigin: false`: the string shorthand rewrites `Host`, and every POST from the workbench would be refused. Preserved bytes are served as downloads (images inline) under a sandbox policy. URL fetching (`packages/ingest/src/fetch-url.ts`) follows redirects by hand, re-checking each hop and every resolved address against the private ranges unless `RABBIT_FETCH_ALLOW_PRIVATE=1`.

The workbench is one React file (`App.tsx`, every view) plus `api.ts` (typed fetch client) and small pure modules (`map.ts`, `timeline.ts`, `graph-path.ts`).

## Architecture: Windows workbench

`app.py` is a `ThreadingHTTPServer` whose `Application.post` dispatches on path. `rabbit/store.py` holds JSON records by kind with a `history` table and an FTS5 index; `intake.py` preserves originals and extracts with exact anchors; `providers.py` implements the six provider protocols plus a custom one; `engine.py` runs research jobs, the Tribunal and the watch scheduler with checkpoints; `exporting.py` builds dossiers and integrity-checked archives; `credentials.py` wraps Windows DPAPI; `conflicts.py` derives conflict candidates from claim text on every state read and stores nothing. `web/` is native ES modules served as-is: `app.js` owns state, events and routing (`#/<investigation id>/<screen>`), `journey.js` and `views.js` return HTML strings, and `flow.css` loads last for flow additions so the long single-line rules in the other stylesheets rarely need editing. The JS packs many statements per line (some lines run past 1,000 characters), so find code there by pattern, not by line number. `pypdf` is optional and the only third-party import.

Rules carried from `windows-workbench/AGENTS.md`:

- **Model catalogs come from the server.** Fetch every response page, include every returned model, sort IDs case-insensitively in natural numeric order, deduplicate identical IDs only. Never hard-code, curate, truncate or filter the list. Refreshing must not pick a model or overwrite another provider's saved model or credential. Keep the manual model-ID fallback, and keep discovery working with saved credentials and keyless local servers. Verify the real save → fetch → select → reopen flow in the running app, not only the protocol tests.
- **The brand is locked** (approved 9 November 2026; `docs/BRAND.md` defines it, `web/brand-kit/` is the handoff source). Use the supplied wordmark and bunny SVG/PNG bytes as they are; do not redraw the wordmark as text, regenerate it, or revert to the placeholder. Orange is `#F15A24`, interface text `#F8F5EF`, font Outfit (served locally). The wordmark's viewBox is tight: add layout padding rather than negative offsets, and keep it at least 230px wide in the header. Keep the app, the brand guide, the CSS/JSON tokens and the screenshots in agreement.
