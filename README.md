<p align="center">
  <img src="docs/readme/hero.webp" alt="rabbit//hole. One fragment. Infinite questions. No lost trails." width="100%">
</p>

<p align="center"><em>Follow the evidence. Challenge the pattern. Expand the unknown.</em></p>

<p align="center">
  Give it a question, a link or a folder of files. It keeps the originals, pulls out what each source says,<br>
  and never lets a claim come loose from the passage it came from.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/runs-on%20your%20machine-F15A24?style=for-the-badge&labelColor=050505" alt="Runs on your machine">
  <img src="https://img.shields.io/badge/your%20data-stays%20local-F8F5EF?style=for-the-badge&labelColor=050505" alt="Your data stays local">
  <img src="https://img.shields.io/badge/Windows%20edition-nothing%20to%20install-F15A24?style=for-the-badge&labelColor=050505" alt="Windows edition: nothing to install">
  <img src="https://img.shields.io/badge/AI%20model-optional-F8F5EF?style=for-the-badge&labelColor=050505" alt="AI model optional">
  <img src="https://img.shields.io/badge/status-working%20foundation%200.1.0-F15A24?style=for-the-badge&labelColor=050505" alt="Status: working foundation 0.1.0">
</p>

<p align="center">
  <a href="#run-it">Run it</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#watch-a-real-run">A real run</a> ·
  <a href="#a-look-around">A look around</a> ·
  <a href="#whats-inside">What's inside</a> ·
  <a href="#two-editions">Two editions</a> ·
  <a href="#questions">Questions</a> ·
  <a href="#for-tinkerers">For tinkerers</a>
</p>

<p align="center"><img src="docs/readme/divider.svg" alt="" width="100%"></p>

> [!IMPORTANT]
> **The thesis.** An investigation falls apart the moment a claim comes loose from where it was found. So nothing here is ever a bare fact: every claim, name and date opens the exact passage it came from, and the original that passage sits in is never changed.

## Run it

On Windows, with Python 3.11 or later already installed:

```powershell
cd windows-workbench
python -X utf8 app.py
```

Then open <http://127.0.0.1:4783>. Or double-click `windows-workbench\start.cmd`. There is nothing to install and nothing to build: it uses Python's standard library, SQLite and plain browser JavaScript.

Type a question, paste a link, or choose **Add files instead**. That is the whole setup.

<details>
<summary>An installer, other devices on your network, and the second edition</summary>

- **Installer.** `python installer/build.py --makensis C:\tools\nsis\makensis.exe` builds `RabbitHole-Setup-x64.exe`, which bundles Python and adds a tray launcher. Details in the [Windows workbench README](windows-workbench/README.md).
- **Other devices.** `start-lan.cmd` also answers on your local subnet, with no sign-in, so use it only on a network you trust. The server answers only to its own names and addresses.
- **The TypeScript edition** (Node 22 or later and pnpm): `pnpm install`, then `pnpm dev`, then open <http://127.0.0.1:5173>. See [Two editions](#two-editions) for what it is.

</details>

<p align="center"><img src="docs/readme/divider.svg" alt="" width="100%"></p>

## How it works

<p align="center">
  <img src="docs/readme/trail.svg" alt="Six steps along one line: a fragment, the original kept, text with anchors, claims names and dates, connect and challenge, keep watching. A watched page that changes comes back in as a new original." width="100%">
</p>

**It keeps the original.** Every file and every retrieved page is stored byte for byte under its SHA-256 before anything else happens. Extraction, transcripts and corrections become new linked records; the original is never edited.

**It reads without deciding.** Each sentence a source states becomes a claim with its page and line. Names, dates and coordinates are picked out the same way. A claim means "this source says this", not "this is true", and the screen says so.

**It shows where sources disagree.** When the same sentence turns up in two sources with a different number or date, both passages are put side by side. It points at the pair. It does not pick a winner.

**It lets you argue with it.** Write down a rival explanation and what evidence would change your mind, then have a panel of model reviews examine it independently. Their agreement is recorded as analysis, never as corroboration.

**It keeps going after you stop.** Notes, a dossier you can export, a portable archive with every original inside, and watches that keep each changed version of a page.

<p align="center"><img src="docs/readme/divider.svg" alt="" width="100%"></p>

## Watch a real run

<p align="center">
  <img src="docs/readme/timelapse.gif" alt="A recording of the app: a question is typed, two web pages are retrieved, claims are filtered, the graph and the timeline are opened." width="100%">
</p>

<p align="center"><sub>
  Recorded from the running app by <a href="docs/readme/capture.py"><code>docs/readme/capture.py</code></a> on 9 November 2026, at three times real speed.<br>
  One question, two pages retrieved live from Wikipedia, and out the other end: 165 claims, 203 name candidates and 172 date mentions, each tied to its passage. No AI model was connected.
</sub></p>

<p align="center"><img src="docs/readme/divider.svg" alt="" width="100%"></p>

## The rabbit shows you around

The bunny in the wordmark is the guide. On a first visit he hops out of the logo and offers a walkthrough; after that, click him on any screen and ask where something is. He stands beside the control he is talking about, and hops home when you are done.

<p align="center">
  <img src="docs/readme/rabbit.gif" alt="A recording of the home screen: the bunny in the wordmark hops out of the logo, offers a walkthrough, hops to the question box and to the Add files button with a few words at each, says where to find him, and hops back into the logo." width="100%">
</p>

<p align="center"><sub>
  Recorded from the running app by <a href="docs/readme/capture.py"><code>docs/readme/capture.py</code></a> on 15 November 2026, at real speed. No AI model was connected: the walkthrough needs none.<br>
  With a model connected he answers questions too, and may only point at a control that is really on the screen. His poses are drawn in <a href="https://github.com/storytold/anicraft">AniCraft</a> from the wordmark bunny itself; standing still, he is the logo. More in the <a href="windows-workbench/README.md#the-rabbit-guide">Windows workbench README</a>.
</sub></p>

<p align="center"><img src="docs/readme/divider.svg" alt="" width="100%"></p>

## A look around

Every picture here is the real app, captured by the same script. Nothing is mocked up.

<table>
  <tr>
    <td width="50%"><img src="docs/readme/home.webp" alt="The home screen with the question box and two investigations"><br><sub><b>Start anywhere.</b> A question, a link, a name, a theory. Each investigation card says what it holds and when it last changed.</sub></td>
    <td width="50%"><img src="docs/readme/overview.webp" alt="An investigation's overview with the four-step rail"><br><sub><b>Know where you are.</b> The rail shows what the investigation holds at each step, and the overview offers the next thing worth doing.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/sources.webp" alt="The list of claims with filters"><br><sub><b>What the sources say.</b> Every claim names its source, page and line. Filter by words, classification or source.</sub></td>
    <td><img src="docs/readme/conflicts.webp" alt="Two passages side by side with the differing numbers marked"><br><sub><b>Where sources disagree.</b> The differing numbers are marked. For this picture the script pasted in two short invented passages; the rule and the screen are the real ones.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/connections.webp" alt="The graph with a source at the centre and the names it mentions"><br><sub><b>Connections.</b> A source and the names it mentions most. Select a node and its details open beside it.</sub></td>
    <td><img src="docs/readme/timeline.webp" alt="A list of dates found in the sources"><br><sub><b>Dates in your sources.</b> Each one opens the passage it came from. A date in a document is a mention, not an established event.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/research.webp" alt="A finished research run with its steps"><br><sub><b>Follow the leads.</b> Each run records every step it took, can be paused and resumed, and stays in the investigation.</sub></td>
    <td><img src="docs/readme/settings.webp" alt="The connections dialog"><br><sub><b>Bring your own model, or none.</b> Seven providers and a custom endpoint. The model list always comes from the provider, whole and unfiltered.</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/readme/phone.webp" alt="The overview on a phone" width="300"><br>
  <sub>The same investigation on a phone.</sub>
</p>

<p align="center"><img src="docs/readme/divider.svg" alt="" width="100%"></p>

## What's inside

Six systems, named in the app's own vocabulary. Open one to see what it does today.

<details>
<summary><b>The Drop</b> · getting material in</summary>

Files, whole folders, pasted text and URLs. Originals are kept byte for byte and deduplicated by hash. Text is extracted from HTML, plain text, code, CSV, JSON, searchable PDF, DOCX, ODT and XLSX; anything else is preserved and can be given a transcript. A web page is read for its content: site menus, the banner and the footer are left out of the extracted text, and the source says when that happened.
</details>

<details>
<summary><b>The Burrow</b> · following leads</summary>

Background research runs that retrieve pages, follow their links to a depth you set, search through a SearXNG instance you point it at, and finish with a model's analysis when one is connected. Every run has a request budget, checkpoints, pause, resume and stop.
</details>

<details>
<summary><b>The Weave</b> · seeing how it connects</summary>

A graph of sources, names and hypotheses with edges that come from real passages; a claim list with filters; conflict candidates between sources; a timeline of date mentions; a coordinate plot; a dossier; and a view of the investigation as it stood at any earlier moment.
</details>

<details>
<summary><b>The Tribunal</b> · challenging an explanation</summary>

A hypothesis records its supporting and challenging sources and what would falsify it. Five independently prompted model reviews look at it without seeing each other, and an adjudicator compares them while keeping the dissent. A failed call can be retried without paying for the rest again.
</details>

<details>
<summary><b>The Echo</b> · remembering</summary>

Records live in one SQLite file with full revision history, and the originals sit beside it as files named by their hash. Search across every investigation by keyword, or by meaning if you connect an embedding model. Notes, open questions, and a portable archive that carries the originals and restores with hashes checked.
</details>

<details>
<summary><b>The Frontier</b> · keeping watch</summary>

Watches retrieve the URLs you choose on a schedule while the app is running, keep each changed version, notice when a page reverts, and write a briefing. Archiving an investigation stops its watches.
</details>

<p align="center"><img src="docs/readme/divider.svg" alt="" width="100%"></p>

## Two editions

This repository holds two programs built toward the same idea. They share no code and no data format, so pick one.

| | Windows workbench | TypeScript edition |
|---|---|---|
| Where | [`windows-workbench/`](windows-workbench/README.md) | the repository root: `packages/`, `apps/` |
| What it is | The interface shown on this page. Python standard library, SQLite, browser JavaScript. | An append-only event ledger with an agent workforce and a React workbench. |
| Strongest at | The whole path a person walks: collect, follow, review, keep going. Provider settings, archives, installer. | Rigour underneath: a claim's status is computed from provenance by rule and can never be typed in; agents must show a tool observation for anything they call retrieved. |
| Storage | Records with full revision history | Events only; everything else is derived on read |
| Tests | 69 | 225 |

The long-range plan is [`rabbithole_project_overview.md`](rabbithole_project_overview.md). [`docs/OVERVIEW_PROGRESS.md`](docs/OVERVIEW_PROGRESS.md) scores the TypeScript edition against it: 72.3% of the way, against a bar of 85% before anything is called done.

<p align="center"><img src="docs/readme/divider.svg" alt="" width="100%"></p>

## Questions

<details>
<summary>Does anything leave my computer?</summary>

Not unless you ask it to. Sources, records and settings live in a `data` folder beside the app. Two things reach the network: retrieving a URL you gave it (or links from it, when you set a depth), and calling an AI model if you connect one, which sends the selected source text to that provider. With no model connected, nothing is sent to any AI service.
</details>

<details>
<summary>Do I need an AI model?</summary>

No. Collecting, extracting, the claim list, conflicts, the graph, the timeline, search, notes, the dossier and watches all work without one. A model adds the written analysis at the end of a research run and the Tribunal's reviews. Anthropic, OpenAI, Google Gemini, OpenRouter, Venice AI, Ollama, LM Studio and any compatible endpoint are supported; local ones need no key. Web search can run through a SearXNG server you host, Brave Search or Tavily.
</details>

<details>
<summary>What does "claim" mean here? Is it saying the claim is true?</summary>

No. A claim is a sentence a source states, kept with the exact place it was found. It starts as "source documented", which means only that the text occurs in that source. You can reclassify it with a reason, and the earlier assessment stays in the history.
</details>

<details>
<summary>Why "name candidate" and not "person" or "organisation"?</summary>

Because names are found by their shape in the text, not by understanding it. Two candidates with the same spelling are not assumed to be the same thing, and some candidates are not names at all. You decide what is real, and you can edit, alias and annotate them.
</details>

<details>
<summary>How good is the conflict detection?</summary>

Two kinds, kept apart. The built-in one is narrow on purpose: it reports the same sentence, word for word, in two different sources with a different number or date. If you connect a model you can also ask it where sources disagree; its suggestions are checked (both claims must exist and come from different sources), shown separately, and never treated as findings. It will not notice "revenue was 4.2 million" against "revenues of 4.9 million", and it skips lines a source repeats with different numbers, such as page footers. When it reports something, the two passages really do differ in exactly the way shown.
</details>

<details>
<summary>Can I move an investigation to another computer?</summary>

Yes. **Export → Complete research archive** gives one ZIP with the originals, every record, the history and a Markdown dossier. **Add sources → Restore an investigation** checks every hash and rebuilds it. Saved API keys are tied to your Windows account and are never part of an archive.
</details>

<details>
<summary>What can it not do yet?</summary>

No OCR, speech transcription or image understanding: such files are preserved and can be given a transcript. The map is a coordinate grid, not a real map. Entity matching across sources is by spelling only. The providers have been run for real in both editions (the Windows workbench README lists which; the TypeScript edition's golden set, burrow, tribunal and Frontier ran on 10 November 2026 against Anthropic, OpenRouter, Venice, Gemini and LM Studio models). Model quality is not claimed, and an OpenAI chat, Ollama and a live SearXNG search were not reachable when that was done.
</details>

<p align="center"><img src="docs/readme/divider.svg" alt="" width="100%"></p>

## For tinkerers

```powershell
# Windows workbench, from windows-workbench\
python -X utf8 -m unittest discover -s tests -v      # 69 tests, about three minutes
python -X utf8 app.py --port 4783 --data-dir D:\cases --no-example
```

```bash
# TypeScript edition, from the repository root
pnpm test          # 225 tests across evidence, ingest, agents and server
pnpm typecheck
pnpm --filter @rabbit-hole/agents exec vitest run tests/router.test.ts   # one file
```

- **How it is built.** The TypeScript edition is an append-only event ledger (`packages/evidence`): every change appends an event, and everything on screen (a claim's status, the graph, the open questions) is recomputed from that log each time it is read, which is why a status can never be typed in. `packages/ingest` turns files into anchored text with no model involved, `packages/agents` runs the one agent loop and downgrades anything an agent calls retrieved that did not appear in a tool observation, and `apps/` holds the server and the workbench. The Windows edition's layout is in [its README](windows-workbench/README.md#storage-and-portability).
- **Models for the TypeScript edition** are chosen by environment variable.

  <details>
  <summary>The variables</summary>

  - OpenRouter: `OPENROUTER_API_KEY`, with `OPENROUTER_MODEL` and optionally `OPENROUTER_BASE_URL`, `OPENROUTER_HTTP_REFERER`, `OPENROUTER_APP_TITLE`
  - Venice AI: `VENICE_API_KEY`, with `VENICE_MODEL` and optionally `VENICE_BASE_URL`
  - LM Studio: `LMSTUDIO_BASE_URL` (default `http://127.0.0.1:1234/v1`), optionally `LMSTUDIO_MODEL` and `LMSTUDIO_API_KEY`; the loaded model is detected at startup if unset
  - Anthropic: `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`, optionally `ANTHROPIC_EFFORT`
  - OpenAI: `OPENAI_API_KEY` and `OPENAI_MODEL`, optionally `OPENAI_BASE_URL`
  - Gemini: `GEMINI_API_KEY` and `GEMINI_MODEL`
  - No model id is assumed: a cloud key without its `_MODEL` is reported in health and not used
  - `RABBIT_MODEL_MAX_TOKENS` caps each call's output; `RABBIT_MODEL_TIMEOUT_MS` (default 180000) bounds it
  - Web search for agents: `SEARXNG_BASE_URL`, `BRAVE_SEARCH_API_KEY` or `TAVILY_API_KEY`; `RABBIT_SEARCH=searxng|brave|tavily|off` chooses. Results are leads; a page counts only after it is fetched and preserved
  - Ollama at `http://127.0.0.1:11434` is detected when nothing else is set
  - `RABBIT_MODEL=openrouter|venice|lmstudio|ollama|anthropic|openai|openai-compat|gemini` forces a provider; `RABBIT_MODEL_ID` overrides the model
  - `RABBIT_MODEL_LIGHT`, `RABBIT_MODEL_DEEP` and `RABBIT_MODEL_PANEL` take `provider:model` and route light and deep roles to different models

  Without a model, ingest, graph and dossier still work, and Investigate, Tribunal and Frontier answer `model_unavailable`.
  </details>

- **The pictures on this page** are regenerated by `python -X utf8 docs/readme/capture.py`. It starts the app on a spare port with an empty data folder, drives it in Chrome, and writes the images into `docs/readme/`. It needs Playwright for Python, Pillow and ffmpeg.
- **The identity** (wordmark, bunny, orange `#F15A24`, the Outfit typeface) is locked. The rules and the full kit are in [`windows-workbench/docs/BRAND.md`](windows-workbench/docs/BRAND.md) and `windows-workbench/web/brand-kit/`.

<p align="center"><img src="docs/readme/divider.svg" alt="" width="100%"></p>

## Credits

- **Typeface:** [Outfit](https://fonts.google.com/specimen/Outfit), used under the SIL Open Font License; the licence ships beside the font in `windows-workbench/web/assets/`.
- **Hero image:** the project's own wordmark over a real capture of the graph, set in Outfit and rendered by the capture script. No generated art.
- **The run shown:** the two retrieved pages are the Wikipedia articles "Wow! signal" and "Ohio State University Radio Observatory" (the Big Ear telescope), whose text is available under CC BY-SA 4.0.
- **Badges:** [Shields.io](https://shields.io).

<p align="center"><em>Every fragment is an entry point.</em></p>
