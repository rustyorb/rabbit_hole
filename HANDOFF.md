# Handoff

Last updated 2026-11-09, late evening. Read `CLAUDE.md` first for how the repo is laid out.

## State

- **`main` is ahead of the copy that runs day to day.** The Windows workbench in this repo has a flow pass and a round of review fixes that the live copy at `P:\rabbit_hole` does not have. Replacing its files and restarting its server is waiting on the owner's go; nothing there was touched.
- **Windows workbench** (`windows-workbench/`): 51 tests pass. Driven in a browser at desktop and phone widths on a scratch data folder.
- **TypeScript edition** (repo root): 158 tests pass, typecheck and build are clean. Sixteen fixes from a code review are in. Checked live through the workbench on `127.0.0.1:5173`: create, drop, and a cross-origin request refused.
- **README**: rewritten in the house style; every image comes from `docs/readme/capture.py`.
- **Overview gate**: 71.4% against the 85% bar in `docs/OVERVIEW_PROGRESS.md`. Nothing in this pass moved that score; it measures the TypeScript edition's capabilities, and this pass fixed defects and worked on the Windows edition.

## What was done (2026-11-09)

Windows workbench, flow:
- Every screen has an address, so Back, Forward, reload and pasted links work. Screens scroll to the top and keep keyboard focus.
- The step rail reports what the investigation holds at each step. The details panel opens only when something is selected.
- Home cards show contents and last change. "Edit details" renames or archives an investigation; archived ones stop their watches.
- "Where sources disagree": conflict candidates from the claim text (`rabbit/conflicts.py`), side by side, in the dossier too. Claim list filters.
- Notes written on a record show on that record. Search opens with the cursor in the box. A button cannot be fired twice by a double click. Adding files from the home screen shows progress. On a phone, tapping a claim brings its details into view.

Windows workbench, fixes found by review:
- Sentences are no longer cut at a decimal point. Search index writes no longer scan the whole index. Updates no longer overwrite each other across threads. The page polls one change number, not the whole investigation.
- A watch is no longer stuck after a restart. A failed Tribunal call is refunded and an unfinished Tribunal resumes. Research keeps its last step for the model and re-reads its sources when a blocked run is resumed. Model context draws on every source, not the start of the first.
- A saved key is tied to the server address it was saved for. The server answers only to its own names and addresses. Stored values are escaped on the page. Request and source sizes are capped with a message.
- Web pages are read for their content (menus, banner and footer left out, said on the source). A source's graph neighbourhood shows the names it mentions most.

TypeScript edition, fixes found by review (16, each with a test except the two workbench type changes):
- Evidence: tombstoning an artifact hides what was read from it; versions, citing copies and same-URL copies of a source no longer count as independent corroboration; identity questions reopen for a mention filed after a merge; a cited URL keeps the case of its path.
- Safety: no open CORS, local Host and same Origin only; preserved bytes cannot run as a page; redirects and resolved addresses are checked on every hop; zip entries are limited by what they unpack to; requests are capped at 64 MB.
- Runs: turn and tool caps hold; a Frontier-launched agent may fetch only what the policy allows; a finished campaign survives a spent budget; a watch on a hidden subject no longer stops every pass; the revisit interval is bounded.
- Intake: a compound drop that would overrun the budget is refused up front; loose PDFs and images dropped together are each preserved; URL failures say why, and a batch keeps what it could fetch.

Repository:
- `CLAUDE.md`, this file, the README and its capture script, 20 repository topics.

## What's next

1. **Put the new Windows workbench where it runs.** Copy `windows-workbench/` (everything except `data/`, `work/`, `dist/`, `__pycache__/`) over `P:\rabbit_hole`, then restart its server (`python -X utf8 P:\rabbit_hole\app.py --lan 192.168.0.0/24`). Its `data/` is untouched by this. Saved keys bind themselves to their current address on first start. Rebuild the installer afterwards if the installed copy is used.
2. **Windows workbench, known and not fixed:**
   - The Tribunal sends only the hypothesis statement. Its attached sources and falsification text never reach the reviewers, its dialog shows URL and depth fields that do nothing, and the hypothesis card does not show that a review ran.
   - Conflict candidates see verbatim sentences only. There is no route from a claim to other sources that mention the same name or figure.
   - Search has no "this investigation only" scope, and "Investigate this query" starts research in whichever investigation was open last.
   - Watches cannot be edited or removed. The progress dialog does not refresh while it is open.
   - Links found while crawling are fetched wherever they point, including private addresses. Left alone on purpose: blocking them would also block crawling an intranet wiki. It needs a setting, not a silent rule.
   - Updating an indexed record still scans the search index once (creating one no longer does). `anchor()` is a linear scan per record. A `database is locked` error inside a job could still kill its thread.
   - Name candidates include fragments such as "Retrieved July". Extraction is by shape, by design; ranking by mentions hides most of them.
3. **TypeScript edition, known and not fixed:**
   - The budget counts operations that are never refused (schedules, briefings, watches, tombstones), so a long-running schedule can still use it up. Idle passes no longer record a campaign, which was the worst of it.
   - Filing gets very slow when many claims are numeric conflicts of each other (a 120-note test was stopped at 180 s). It predates this pass.
   - A cited URL whose fetched artifact was tombstoned stays an open question and is fetched again after each cooldown.
   - `HTTP://` in capitals is not recognised as a cited URL. Tribunal seat floors exceed `maxTurns` below 8.
   - Workbench: no way to restore a tombstone or add a citation; launches have no in-flight state; results land at the bottom of the Agents view; the first graph click leaves the graph; the time-travel view is replaced by the present after any action; policy inputs carry over between investigations. The workbench has no tests, so its changes in this pass were checked by typecheck and one live session only.
4. **The 85% gate.** The lowest rows are Frontier monitoring (58), Weave graph (62) and semantic search (62).

## How to verify

```powershell
# Windows workbench
cd windows-workbench
python -X utf8 -m unittest discover -s tests      # 51 tests
python -X utf8 app.py --port 4793 --data-dir data  # a scratch copy; the live one is on 4783
```

```bash
# TypeScript edition, from the repo root
pnpm test && pnpm typecheck

# README images, from the repo root (needs Playwright for Python, Pillow, ffmpeg, network)
python -X utf8 docs/readme/capture.py
```

In the browser: open an investigation, reload, press Back. Add two sources that share a sentence with a different number and look under Sources. Archive an investigation from "Edit details" and bring it back from the home screen.
