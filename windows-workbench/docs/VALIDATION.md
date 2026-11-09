# Validation record

Build date: November 9, 2026. Runtime: Python 3.14 on Windows. This record separates automated checks, actual browser interactions, and unverified external services.

## Automated checks

**Latest full suite: 32 tests passed in 62.227 seconds**, including four model-catalog regression tests added after the initial 28-test build. Command: `python -X utf8 -m unittest discover -s tests -v`.

- Python compilation: `python -X utf8 -m compileall -q app.py rabbit` — passed.
- JavaScript syntax: `node --check` for `web/app.js`, `web/graph.js`, `web/views.js`, and `web/ui.js` — passed.
- Provider requests in automated tests go to a controlled local HTTP fixture. These verify request/response handling, model discovery, embeddings, error behavior, and independent review contexts. They do not establish real provider availability or model quality.
- Tests use isolated temporary stores. No paid inference, API-key creation, package installation, model download, or public deployment occurred.

## Actual browser walkthrough

The running app at `http://127.0.0.1:4783` was exercised through its interface.

| Workflow | Observed result |
|---|---|
| Example investigation | Graph, selected source, original passage, provenance, and activity ledger render from stored fictional records. |
| Provider settings | All six requested providers appear alongside the custom option. Switching Anthropic and LM Studio populates their distinct endpoints; the form was cancelled without selecting a paid model or saving credentials. |
| New investigation | Created **RABBIT//HOLE · product architecture** with the user's vision as its subject. |
| File intake | Imported the supplied vision through the file chooser. The original produced 57 name candidates and 319 claim candidates with source anchors. |
| Claim assessment | Opened the vision's introductory claim at page 1, line 8, and saved a rationale distinguishing the product vision from implemented capability. |
| Annotation | Added **Next validation: live provider investigation**, preserving the remaining model-validation work as an open question. |
| Cross-investigation search | Searched for `oscillator` from the architecture investigation, opened a result from the fictional sample, and retained its selection when changing views. |
| Timeline and map | The sample shows five date mentions and its explicit coordinate on a labeled coordinate grid. No geographic basemap is claimed. |
| Portable archive | Downloaded a complete architecture archive through Export. Inspected its ZIP: 436 records, 438 historical events, and matching hashes for every included original. This export precedes the later Ollama source retrieval. |
| Live URL retrieval | Retrieved `https://docs.ollama.com/api` through The Drop. The operation completed with **1 retrieved source; 0 failures**, preserved the original HTML, and recorded its tool activity. |
| Re-extraction | A real source revealed inert HTML template content in extraction. The parser now ignores templates; **Extract again** created `introduction.extracted.txt` linked to **Introduction - Ollama**, preserving the original and earlier findings. A regression test covers this path. |
| Mobile intake | Opened The Drop and its **Preserve a passage** dialog at a 390px viewport. The dialog, fields, and action controls fit inside the viewport. |

The specification original has SHA-256 `33bccfb77ad92d1048057156241b4c6da3d5096c1f95063e5495acc77969564e`. Records generated from this document are extraction candidates, not independent corroboration of the described product.

## Visual and responsive verification

Actual screenshots: [desktop](workbench.jpg) and [mobile](mobile.jpg). The design concept is retained in `work/concept.png` for comparison; it is not an application screenshot.

Observed viewport dimensions were 1537 × 1024 for the desktop override, 390 × 845 for the mobile override, and 1281 × 720 after restoring the normal browser size. No horizontal page overflow was detected in those checks. Browser warning/error logs were empty at final inspection. Temporary viewport overrides were reset.

| Comparison point | Final result |
|---|---|
| Overall composition | Retains the concept's left navigation, central graph, right source inspector, and lower activity ledger. |
| Color and contrast | Charcoal surfaces, pale text, fine borders, and restrained amber selection/action accents match the intended dark interface. |
| Navigation | All six named systems are implemented as working destinations. Functional subtitles clarify their roles. |
| Graph hierarchy | Selected source remains the visual center of a focused neighborhood, with readable source-linked relationships. Actual extracted names and `mentions` relationships replace the concept's invented connections. |
| Source inspector | Original passage, acquisition information, extraction type, hash, and a persistent **Investigate this** action appear together. Longer detail scrolls within the panel on desktop. |
| Research activity | The ledger displays actual stored revisions instead of decorative sample actions. |
| Responsive behavior | Mobile navigation becomes horizontal, the inspector stacks below the graph, and compact graph nodes use a separate arrangement and saved layout. Resizing redraws the graph to preserve readable labels. |

Intentional differences from the concept: browser window controls are omitted; source counts, provider status, investigation selection, global search, and export are functional additions. The graph starts with a useful source neighborhood and offers the full graph. The screenshot's fictional investigation is explicitly labeled as an example.

## External services and remaining scope

The initial build did not call a live AI model. During the subsequent model-picker fix, the user's already saved Anthropic connection successfully returned **14 model IDs** from the live server. Model discovery is verified; this change did not execute an inference request. The selected `claude-sonnet-5-5` model and output-token setting were preserved. Other providers' live catalogs, embedding inference, and a production SearXNG service remain unverified by this build's checks.

The build is the persistent-investigator foundation described in the vision, with initial research, Tribunal, and monitoring features. Automatic OCR/transcription/visual interpretation, repository crawling, advanced identity resolution, intelligent recursive planning, historical basemaps, large-graph benchmarks, collaboration, and distributed execution remain future work. Full details are in the README.

## Model-picker correction

- Replaced the autocomplete-only field and printed model list with a native dropdown and **Save key & fetch models** beside API-key entry.
- The live browser flow reused the saved key, fetched 14 Anthropic models, and verified their natural alphanumeric ordering. A temporary unsaved selection survived switching to LM Studio and back. The user's original Sonnet selection was restored before saving; a full page reload and reopened Settings retained both that selection and all 14 catalog entries.
- Automated checks cover a multi-page catalog with 163 distinct IDs, exact-ID deduplication, numeric sorting, all provider catalog paths, OpenRouter's embedding catalog, repeated/missing cursors, failed later pages, saved-key reuse, key retention after retrieval failure, and preservation of another active provider/model.
- The rule is recorded in the repository's `AGENTS.md` and in the user's standing-preference notes for future AI builds.
- The controls also fit a 390px mobile viewport with no horizontal page overflow. Final browser warning/error logs were empty. [Actual updated settings screenshot](model-settings.jpg).

## Approved brand and guided-flow redesign

The subsequent frontend redesign adds a question-first home, contextual investigation overview, four-step journey, readable research result links, and explicit continuation choices. It applies the supplied bunny wordmark and approved black/white/orange direction. The live create/import/retrieve/read/note walkthrough, desktop/mobile checks, concept fidelity ledger, and branding-kit checks are documented in [REDESIGN-VALIDATION.md](REDESIGN-VALIDATION.md). These checks do not claim a new backend-suite run or paid inference validation.
