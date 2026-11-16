# RABBIT//HOLE

### One fragment. Infinite questions. No lost trails.

A local investigative workbench that turns imported material into preserved sources, attributable claims, named entities, inspectable relationships, and a durable research trail.

**Status: working foundation, version 0.1.0.** The complete long-term vision is in [docs/VISION.md](docs/VISION.md). This implementation delivers the persistent investigator workflow and initial research, adversarial-review, and monitoring capabilities. It does not claim to implement every future capability in that vision.

![RABBIT//HOLE starting screen — actual running application](docs/home.jpg)

## Open the workbench

Run `RabbitHole-Setup-x64.exe` on 64-bit Windows and open **RABBIT-HOLE** from Start. Setup includes Python and installs for the current Windows user. The launcher opens the app in your browser and provides a tray menu to reopen or stop it. Installed investigations live in `%LOCALAPPDATA%\RabbitHole\Data` and are retained when uninstalling the program. To move an existing investigation into the installed copy, use the app’s archive export and restore.

To run from source, double-click **`start.cmd`**, then open **[RABBIT//HOLE](http://127.0.0.1:4783)**.

Or, from the project directory:

```powershell
python -X utf8 app.py
```

Python 3.11 or later is required; this build is tested with Python 3.14 on Windows. The application has no required package installation or frontend build step. It uses Python's standard library, SQLite FTS5, and browser-native JavaScript modules. Searchable PDF extraction additionally uses `pypdf` when already available; it is installed on the build machine. Without it, PDF originals are still preserved and the extraction limitation is shown.

The server starts on loopback by default. Stop the terminal with Ctrl+C when started interactively. Scheduled watches run while the server is running.

### LAN access

Choose **RABBIT-HOLE (LAN)** from Start or run `start-lan.cmd` from the source folder. These start port `4783` for clients on `192.168.0.0/24`. On another device, open `http://<host-LAN-IP>:4783/`. On the original build machine that address is `http://192.168.0.250:4783/`. For another subnet, pass it explicitly with `python -X utf8 app.py --lan 192.168.1.0/24` or `RabbitHole.exe --lan 192.168.1.0/24`.

The server answers only to its own names and addresses: `localhost`, this computer's name, loopback addresses, and in LAN mode addresses inside the chosen subnet. A request that arrives under any other name is refused, which stops a web page on another site from reaching the app through your browser. To reach it by another name, such as a DNS alias, add `--allow-host that-name`.

LAN mode serves the same shared investigations and controls over HTTP without sign-in. Use it on a network you trust. Windows Firewall must allow the server executable on the private network. If adding an inbound rule for the installed launcher, scope it to TCP port `4783`, the selected subnet, and the bundled `app\runtime\python.exe`. Stop the current server before starting a second LAN instance on that port.

To build the installer, use the [portable NSIS compiler](https://nsis.sourceforge.io/Download) and run:

```powershell
python installer/build.py --makensis C:\tools\nsis\makensis.exe
```

The build verifies the published SHA-256 of the [Python 3.14.10 Windows embeddable package](https://www.python.org/downloads/release/python-31410/) and writes `dist/RabbitHole-Setup-x64.exe`. It includes PDF text extraction when `pypdf` is available to the build Python. Live investigations and saved settings are outside the installer payload.

Options:

```powershell
python -X utf8 app.py --port 4783 --data-dir P:\rabbit_hole\data
python -X utf8 app.py --no-example
```

`--no-example` skips sample creation only for an empty evidence store. The default example is explicitly fictional and is kept separate from real investigations.

## Start with a question, a link, or a file

The app opens on **What pulled you in?** Enter a question and choose **Start investigation**, paste a single webpage URL to retrieve it into a new investigation, or choose **Add files instead**. Existing investigations appear under **Pick up the trail**; each card says what the investigation holds and when it last changed.

Every investigation opens on an **Overview** with its source material and a next action that reflects the actual research state. The four-step rail shows the path and what the investigation already holds at each step:

1. **Collect sources.** Add files, folders, pasted text, or URLs. Open a source to see its passage, provenance, and preserved original. On mobile, opening a source from the overview or research results takes you directly to its details.
2. **Follow leads.** Choose **Start research**, enter the question and starting URLs or search, then follow progress under **Research**. Request and link-depth settings remain available. Completed runs expose **Read findings**, titled source links, and every recorded research step.
3. **Review findings.** Read sources, inspect **Connections**, and use **Challenge** to compare interpretations. The graph starts with a source neighborhood; **Show full graph**, filters, and **Expand neighborhood** expose the wider trail. Graph, Sources, Timeline, Map, and Dossier views remain available.
4. **Keep going.** Follow another question, keep a note or open question, read the dossier, export, or **Watch** a source for changes. Work is saved locally as it happens; the home screen returns you to the same investigation.

![Investigation overview with source material and next actions](docs/overview.jpg)

**Sources** lists every claim with its source and filters for words, classification, and source. When the same sentence appears in two sources with a different number or date, both passages appear side by side under **Where sources disagree**, the Overview says so, and the dossier lists them.

**Edit details** renames an investigation or archives it. An archived investigation leaves the home screen and its watches stop checking; nothing is deleted, and **Show archived investigations** on the home screen brings it back.

Every screen has its own address, so Back, Forward, reload, and a pasted link return to the same view. **Ctrl+K / Command+K** opens global search. Graph nodes support keyboard selection, dragging, pan, and zoom. The details panel opens when a source, claim, or node is selected, and the selection persists across graph, evidence, timeline, and geographic views.

### The rabbit guide

<p align="center">
  <img src="../docs/readme/rabbit.gif" alt="A recording of the home screen: the bunny hops out of the logo, offers a walkthrough, hops to the question box and to the Add files button, says where to find him, and hops back into the logo." width="100%">
</p>

The bunny in the wordmark is also the guide. On a first visit it hops out and offers a walkthrough; after that, click it on any screen. It jumps down into a small dialogue, stands beside the control it is talking about with that control outlined, and hops back into the logo when you click it again, press Escape, or finish. While it is out, the wordmark keeps the gap it left.

- **Show me around** is a fixed tour of the screen you are on and needs no model.
- **Questions** ("where do my PDFs go?", "what should I do next?") go to the connected model in one call per question. The page sends the model the controls it can see and the model may name one of them; a place that is not on that list is discarded, so the rabbit never points at something that is not there. With no model connected it says so and points at Settings.
- It helps with the app, not the subject: it sends the investigation's title and record counts, never source text, and it states no findings.
- It moves as a rabbit, not as a logo: it crouches before a jump, its ears stream back in the air and flop forward on landing, an ear flicks while it waits, and the ears scissor while the model is answering. The poses are drawn in [AniCraft](https://github.com/storytold/anicraft) (`motion/rabbit-guide.anicraft`) from the wordmark bunny cut into body and two ears, and exported as a sprite sheet; standing still, it is the logo shape.
- With reduced motion set, it moves without the hop. **Ask the rabbit** in the top bar calls it too, for anyone who has not found the logo.

## Visual identity and branding kit

The user-approved identity is locked in: the finished bunny wordmark, black and warm-white surfaces, the original SVG orange `#F15A24`, and locally served Outfit typography. The app uses the supplied `Asset 3dark.svg` and the original bunny as its favicon. Edition 03 includes byte-identical copies of the supplied dark SVG and PNG. All source vector paths are preserved; the earlier placeholder is retired.

Open the **[brand guide in the running app](http://127.0.0.1:4783/brand-kit/index.html)**, or open `web/brand-kit/index.html` offline. **Edition 03** includes dark/light SVG and transparent PNG wordmarks, the bunny icon, font and license, palette, CSS/JSON tokens, spacing and typography specifications, real desktop/mobile captures, and a checksum manifest. Earlier concepts are marked as historical layout references. See [approved identity rules](docs/BRAND.md), [kit usage notes](web/brand-kit/README.md), and [design and flow notes](docs/BRAND-AND-FLOW.md).

Geometry, export, and live layout checks for this identity are recorded in [brand integration validation](docs/BRAND-LOCK-VALIDATION.md).

![Evidence connections in the updated interface](docs/connections.jpg)

## The six systems

| System | Working capabilities |
|---|---|
| **The Drop** | Files, folder selection, mixed collections, pasted text, URL collections; original-byte preservation and deduplication; HTML, text/code/CSV/JSON, searchable PDF, DOCX, ODT, XLSX extraction; linked transcripts for other formats. |
| **The Burrow** | Background research jobs, SearXNG discovery, source retrieval, bounded recursive link following, request/depth budgets, model synthesis, checkpointing, pause/resume/stop, and forked questions. |
| **The Weave** | Typed source-attributed edges, focused neighborhoods, full graph, filtering, progressive node rendering, drag/pan/zoom, source inspector, claim classification, date-mention timeline, coordinate plot, historical snapshots, and dossier. |
| **The Tribunal** | Hypothesis records with evidence links and falsification criteria; five independently prompted reviews; a subsequent adjudicator; preserved dissent and per-call model/usage records. |
| **The Echo** | SQLite persistence, source hashes, exact passage offsets, append-only revision history, FTS5 search across investigations, optional chunked embedding retrieval, annotations, open questions, and archive export/restore. |
| **The Frontier** | Scheduled URL watches, source baselines, changed-version preservation, reversion detection, discovery briefings, manual checks, pause/resume, and failure records. |

## Model connections

Open **Settings**. Every connection retains its own endpoint, model name, credential reference, and output-token setting. Models are discovered from the provider instead of hard-coding names that will go stale. No paid model is chosen automatically.

Enter your key and click **Save key & fetch models** beside the key field. This saves the connection immediately, fetches the complete server catalog, and populates a real **Model** dropdown in alphanumeric order (including natural numeric ordering). Leave the key blank to reuse the saved credential; local servers can work without a key. Select a model, then **Save connections** to apply it. Catalogs and model selections persist independently per provider. Refreshing never automatically switches your selected model. Custom/private aliases remain available through **Advanced connection settings → Manual model ID**.

Discovery follows all response pages, requests Venice's full catalog, and combines OpenRouter's model and embedding catalogs. The embedding selector also offers a server-populated dropdown. No model IDs are hard-coded or silently excluded by the application; the server determines which models it exposes. A failed refresh retains the last complete catalog and reports the error.

![Model settings with saved-key fetching and an alphanumeric dropdown](docs/model-settings.jpg)

| Provider | Built-in endpoint | Inference interface |
|---|---|---|
| Anthropic | `https://api.anthropic.com/v1` | Native Messages API, system instructions, text blocks, Anthropic headers and usage |
| OpenAI | `https://api.openai.com/v1` | Native Responses API, output text extraction, usage, response storage disabled |
| OpenRouter | `https://openrouter.ai/api/v1` | Chat Completions and model discovery |
| Venice AI | `https://api.venice.ai/api/v1` | Chat Completions and model discovery |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta` | Native generateContent and embedContent, system instruction, thought parts left out, usage metadata |
| Ollama | `http://127.0.0.1:11434` | Native chat, model tags, and embedding APIs |
| LM Studio | `http://127.0.0.1:1234/v1` | Local Chat Completions, models, and embeddings |
| Custom | Configurable | Compatible chat/models/embeddings endpoints |

Enter an API key in the local Settings form, or use the advanced field to name an existing server environment variable. On Windows, entered keys are protected using Windows DPAPI for the current account; only encrypted values are written to `data/credentials.dpapi.json`. They are never returned by the settings API or included in research archives. On other operating systems, use environment credentials. Changing the active connection does not discard the other profiles. The server process must inherit environment credentials when it starts.

A saved key belongs to the server address it was saved for. The app sends it nowhere else: if you change a connection's address, Settings says which address the key belongs to and asks for it again. An environment variable named as a key source must have a name ending in `KEY` or `TOKEN`.

If a new OpenAI credential is needed, ask Codex to open the secure OpenAI Platform setup flow. No credentials were created or selected during this build.

For semantic search, choose an embedding model and optionally a separate embedding connection. This permits, for example, Anthropic analysis with local Ollama embeddings. Text is embedded in chunks; the document score is the highest chunk cosine similarity. Similarity is labeled as such and never creates a verified relationship. This is a small-corpus retrieval implementation, not a vector database tuned for millions of documents.

Cloud analysis transmits the bounded evidence context to the chosen provider. Model calls record the provider, model, input context, available usage, and output. Token counts are provider-reported; dollar costs are not estimated.

## Search and autonomous work

Source URL retrieval works without an AI provider. Query-based source discovery uses the search connection chosen in Settings: a SearXNG server you run (JSON results enabled), Brave Search, or Tavily. A Brave or Tavily key is encrypted like a model key, or read from a named environment variable. **Test search** runs one query and reports how many leads came back. Search results are leads, not evidence, until a page is retrieved and saved. No search service is chosen for you.

Research fetches only what its dialog lists before it starts. Links in saved sources are followed only when that box is ticked.

Research budgets count requests: search, retrieval, and model synthesis. A job may finish its request budget with leads still in its queue, which it reports explicitly. Following links is a bounded breadth-first traversal, not an intelligent relevance planner. When a model is connected, the last request of the budget is kept for its synthesis, so a run with more leads than budget still ends with an analysis. The analysis draws on every saved source: each gets an equal share of the context limit, and shorter sources pass what they do not need to longer ones. A run that stopped for want of sources looks for them again when it is resumed. A Tribunal normally needs six model requests. A review or adjudication that fails does not use up its place in the budget, and an unfinished Tribunal can be resumed to run only what is missing. Five reviews receive the hypothesis, what would falsify it, excerpts of its attached sources marked supporting or challenging, and the other sources within the context limit; a long source is shown by the passages that share words with the hypothesis. No review sees another. Only the adjudicator receives their outputs. The hypothesis card shows the latest review's state and summary, labelled as model analysis.

Pause prevents further steps after in-flight work is saved. Restarted incomplete jobs become paused. They are not silently rerun. Watches catch up once when the app resumes; the app does not replay every missed interval. A check that a restart interrupted is cancelled, and its watch checks again on schedule. Restored archives keep watches disabled so reopening an archive does not start external activity.

## Evidence and provenance

```mermaid
flowchart LR
    A[Files / URLs / text] --> B[Immutable original bytes\nSHA-256 artifact store]
    B --> C[Extracted text\npage, line, character offsets]
    C --> D[Claim candidates]
    C --> E[Name candidates]
    C --> F[Date / coordinate mentions]
    D --> G[Source inspector + graph]
    E --> G
    F --> G
    G --> H[Hypotheses + independent reviews]
    H --> I[Research operations + source watches]
    I --> B
    B & C & D & E & F & G & H & I --> J[SQLite records + revision history]
    J --> K[Dossier + portable archive]
```

- A source-documented claim means the text occurs in a source. It is **not** a declaration that the assertion is true.
- Entity extraction uses literal name patterns. Names remain unresolved candidates; spelling matches are not identity verification.
- Graph `mentions` edges come from actual source spans. User-proposed relationships begin as hypothetical. A source can name hundreds of things; its neighbourhood in the graph shows the ones it mentions most, and says so.
- A web page is read for its content. Site menus, the page banner and the page footer are left out of the extracted text and of the links research follows, and the extraction method on the source says when that happened. The original page is preserved whole, and a header or footer inside the article itself is kept.
- Identical content at different source URLs shares a content hash but keeps separate attribution. Repeated acquisition of the same source is logged without multiplying its claim records.
- Reclassification preserves the previous assessment. Source originals cannot be overwritten through the editing API; corrections and transcripts become linked records.
- **Extract again** creates a linked text derivative from the preserved original. Previous findings remain in the history and evidence collection; improved extraction never rewrites original bytes.
- Model analyses remain operation outputs. Model agreement is not promoted to independent corroboration.
- A conflict candidate is derived from the text alone: the same sentence in two different sources, differing in a number or date. When a sentence holds several numbers, at least one must agree, so the next row of a series is not reported. It points at the pair; it does not decide which source is right.

## Storage and portability

```text
rabbit_hole/
├── app.py                     Local HTTP entry point
├── start.cmd                  Windows launcher
├── rabbit/
│   ├── store.py               SQLite records, FTS5, history, transactions
│   ├── intake.py              Preservation, extraction, exact anchors
│   ├── conflicts.py           Conflict candidates derived from claim text
│   ├── providers.py           Seven named providers + custom connection; SearXNG, Brave and Tavily search
│   ├── credentials.py         Windows account-bound credential storage
│   ├── engine.py              Research, Tribunal, scheduler, checkpoints
│   └── exporting.py           Dossiers and integrity-checked archives
├── web/                       Native JavaScript modules and dark UI
├── tests/test_core.py          Storage, protocol, workflow regression tests
├── docs/                      Vision, implementation notes, screenshots
└── data/                      Local evidence, database, encrypted credentials
```

Use **Export → Complete research archive** for a self-contained ZIP containing originals, structured records, revision history, and a Markdown dossier. **Add sources → Restore an investigation** validates original hashes and creates a new investigation with remapped references. The source investigation remains unchanged. Imported historical events are retained as an archived history record; original pre-import graph snapshots are not replayed into the new investigation's timeline.

Back up `data/` with the server stopped, or use research archives while it is running. DPAPI credentials are tied to the Windows account and are intentionally not portable research data.

## Validation and honest limits

```powershell
python -X utf8 -m unittest discover -s tests -v
python -X utf8 -m compileall -q app.py rabbit
node --check web/app.js
node --check web/journey.js
node --check web/views.js
node --check web/guide.js
```

The regression suite covers original hashes, deduplication, exact anchors, PDF page locations, Office XML, linked transcripts, immutable evidence, re-extraction, transactional rollback, history/snapshots, search, archive integrity and reference remapping, recursive depth/request budgets, retrieval failures, pause/resume/restart, monitoring changes and reversions, six provider protocols, profile persistence, encrypted credential storage, independent Tribunal contexts, semantic embedding reuse, conflict candidates, home-screen summaries, watch suspension for archived investigations, and local HTTP behavior.

Provider protocol tests use a controlled local HTTP fixture. **Verified against the real services on 9 and 10 November 2026:** analysis on OpenRouter, Gemini, Anthropic and Venice; embeddings on Gemini and LM Studio; Brave and Tavily search; model catalogues from all of them and from OpenAI. **Not verified live:** an OpenAI chat (the test key had no credit), Ollama (not running), SearXNG and LM Studio chat (both unreachable that night). Model quality is not claimed: on a cheap model about one reply in five was not valid JSON and is shown as written, with a warning. The backend and model-picker results are recorded in [docs/VALIDATION.md](docs/VALIDATION.md). The new flow, live source-retrieval walkthrough, mobile checks, and concept comparison are recorded in [docs/REDESIGN-VALIDATION.md](docs/REDESIGN-VALIDATION.md).

Current limitations:

- Automated OCR, speech transcription, visual interpretation, video understanding, and Git repository crawling are not connected. Files are preserved and can receive transcripts.
- Extraction is deterministic candidate generation, not multilingual named-entity resolution or scientific claim verification. There is no automatic entity merge or contradiction adjudication.
- The geographic view is a coordinate grid, not a basemap, historical geography service, or geospatial statistics engine.
- The graph is intended for moderate investigations, with focused neighborhoods and progressive rendering. Thousand-node performance has not been benchmarked.
- A retrieved source may weigh up to 512 MB and a single upload about 570 MB; larger ones are refused with a message. Links found while following a page are fetched wherever they point, including addresses on your own network.
- Conflict candidates from the text see verbatim sentences only and ignore footnote markers. **Ask a model where sources disagree** sends the claims in one model request and keeps only pairs that name two existing claims from different sources; the rest are dropped and counted. Suggestions are shown apart, are not findings, and change no classification. On two real pages a cheap model suggested 23 pairs: 11 were dropped by the check, about seven of the 12 kept were real disagreements.
- A source, note, hypothesis or watch can be retired: it leaves lists, counts, conflicts, the graph and model context, stays in the history, and comes back from **Retired items** on the Notes screen. Keyword search needs every word.
- Research has request/depth/output-token budgets, not dollar budgets or hard wall-clock deadlines. Requests have network timeouts; a stalled provider can delay a pause until its current call ends.
- Provider settings apply to the next run/resume; changing them does not alter a request already in progress. Context omissions and truncation are recorded with model inputs.
- No collaboration, cloud sync, domain-specific adapters, autonomous topic planner, cross-investigation entity merging, or production-scale queue service is claimed.

## Provider reference documentation

Implementation references: [Anthropic Messages](https://platform.claude.com/docs/en/api/messages), [OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create), [OpenRouter API](https://openrouter.ai/docs/api_reference/overview), [Venice Chat Completions](https://docs.venice.ai/api-reference/endpoint/chat/completions), [Ollama API](https://docs.ollama.com/api), [LM Studio compatibility](https://lmstudio.ai/docs/developer/openai-compat), and [SearXNG search settings](https://docs.searxng.org/admin/settings/settings_search.html).

Model discovery references: [Anthropic pagination](https://platform.claude.com/docs/en/api/models/list), [Venice full catalog](https://docs.venice.ai/api-reference/endpoint/models/list), [OpenRouter models](https://openrouter.ai/docs/api/api-reference/models/get-models), and [OpenRouter embedding models](https://openrouter.ai/docs/api/api-reference/embeddings/list-all-embeddings-models).

*Follow the evidence. Challenge the pattern. Expand the unknown.*
