# Implementation plan and design contract

1. Preserve originals, source anchors, structured records, searchable text, and revision history in a local SQLite store.
2. Build the complete artifact → claim/entity → graph → source inspector → dossier workflow.
3. Add checkpointed URL research, independent model reviews, source watches, provider configuration, and portable archives.
4. Verify source integrity and recovery with focused tests; exercise the real browser flow at desktop and mobile sizes.

## Design system

Reference: generated primary-screen concept in `work/concept.png`. This is a design reference, not user-approved artwork. The delivered interface uses code-native controls and graphs.

- Color: background `#0c0e11`, surfaces `#13171b`, raised `#1b2025`, borders `#30363d`, foreground `#edf0f2`, secondary `#a7afb9`, amber `#dfa963`.
- Typography: Segoe UI/system sans, 14px interface, 12px supporting text; Consolas monospace for evidence identifiers, hashes, timestamps, graph relation labels.
- Geometry: 220px navigation, flexible central canvas, 310px evidence inspector at the reference desktop size; 6px controls, fine dividers, 8/12/16/24px spacing scale.
- Main composition: investigation header → Graph/Evidence/Timeline/Map/Dossier tabs → toolbar → graph and inspector → activity ledger.
- Navigation: THE DROP, THE BURROW, THE WEAVE, THE TRIBUNAL, THE ECHO, THE FRONTIER, Settings.
- Icons: native inline SVG, 20px, 1.6px outline, rounded caps, currentColor. No raster assets are required in the application UI.
- States: selected amber node and nav item; muted source provenance; visible keyboard focus; status text accompanies all color coding.
- Responsive: compact horizontal navigation under 950px; inspector below workspace under 720px; compact graph arrangement when its canvas is under 600px; no horizontal page overflow; scrollable long evidence.

## Deliberate implementation decisions

- Python standard library, SQLite FTS5, native JavaScript modules. No framework install is necessary; the user's no-install instruction takes precedence over the React/Vite default.
- Existing optional `pypdf` is used when available. Office XML and text/HTML parsing require no packages. Every file can be preserved; unsupported OCR/audio/video extraction is disclosed and user-supplied transcripts remain linked to the original.
- No paid model selected. Anthropic, OpenAI, OpenRouter, Venice AI, Ollama, and LM Studio have built-in connection profiles, with a custom compatible option. Provider credentials use a named environment variable or Windows account-bound DPAPI encryption, never browser storage or research exports.
- Example records are explicitly fictional. Graph edges use actual stored source occurrences. The concept's invented edges are replaced with factual `mentions` edges from those example files.
- Window minimize/maximize/close icons in the concept are omitted because this is a browser application. Investigation selector, evidence counts, settings connectivity, and an add-evidence control are functional additions needed by the requested product.
- Geographic view plots explicit coordinate candidates on a labeled longitude/latitude grid; basemap/historical boundary providers are future work.
- Scheduled source monitoring runs while the local server is running. Restarted operations are paused for explicit resumption; no OS service is installed.
