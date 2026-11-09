# Brand and flow validation — 9 November 2026

## Scope

Frontend journey, labels, result presentation, and styling; local brand assets and a standalone branding kit. No backend protocol, credential, database, inference, or research-budget changes were made for this redesign. The earlier 32-test backend result remains documented in `VALIDATION.md`; it was not rerun for this frontend-only change.

## Live application walkthrough

Verified in the running application at `http://127.0.0.1:4783/`, using real UI interactions:

1. The default home screen displays the question/link composer, file alternative, four-step guide, and real stored investigation rows.
2. Created **How should rabbit//hole look and guide an investigation?** from the home composer. The empty overview displayed **Your question has a home.** and real next actions.
3. Imported the supplied bunny logo and `BRAND-AND-FLOW.md` using the native file chooser. Both were preserved. The text document produced attributable claim candidates; the image honestly remained preservation-only. Opened and read the full source.
4. The overview changed to **You have a starting point.** with the two actual sources.
5. Ran a live source retrieval for the official Google Fonts Outfit metadata, using one request and zero link-following levels. It completed with one successful request, no failed requests, and no model synthesis. This checked the real retrieve/progress/result path without a paid inference call.
6. Opened **Read findings** and **Read latest research**. The result showed the source title `METADATA.pb`, its origin URL, and a working **Read source** action. Full recorded research steps remain in a disclosure.
7. Used **Keep an open question**. The note form defaulted to **Open question** and saved the actual pending final-wordmark question. Reopened it under **Notes** and verified the stored content.
8. **Keep going** exposed follow-up research, notes, dossier, export, and watches. Opened the live dossier and verified it includes the three source records, claims, research result, and open question. Opened the Export dialog and verified both archive/dossier links; no additional archive download was claimed in this pass.
9. Opened **Connections → Show full graph**. It displayed all 11 current graph nodes and 8 sourced relationships. Source details, originals, annotations, extraction, and research actions remained accessible.
10. Reopened **Settings**. Anthropic's 14-model alphanumeric catalog, saved-key state, selected `claude-sonnet-5-5`, output limit 9600, and context 48000 were preserved. No connection setting was changed. The previous live fetch/save/reopen validation is in `VALIDATION.md`.

The branding investigation is retained as useful project work. Existing investigations and user research were preserved. The imported design note is an immutable snapshot from before the approval wording was updated in the working document; the saved open question records that later approval.

## Responsive and visual checks

- Reference-size desktop: requested 1536 × 1024 viewport, browser reports approximately 1537px due to display scaling. Home, overview, graph, and settings checked. The final overview capture was refreshed at the native 1281px width to remove transient focus/hover artifacts.
- Native browser viewport after reset: approximately 1281 × 720. Home fit without horizontal page overflow.
- Mobile: requested 390 × 844, browser reports 390 × 845. Home and overview fit without horizontal overflow. Source results, full source, and settings were usable; the settings dialog's content width equaled its scroll width (344px).
- Opening a source from the overview/result on mobile now scrolls its details into view; the inspector top was measured at approximately 0px after opening `METADATA.pb`. This avoids making the user search below a long claim list.
- Fixed search-icon overlap and dropdown text clipping in the graph toolbar found during visual review.
- JavaScript syntax checks passed for `web/app.js`, `web/journey.js`, and `web/views.js`.

## Fidelity ledger

Viewed both generated concept images and the actual home/overview captures together during the final QA pass. The concepts are in `web/brand-kit/references/`; live captures are in `docs/` and `web/brand-kit/screens/`.

| Anchor | Approved concept | Implemented result / decision |
|---|---|---|
| Brand header | Bunny wordmark left; three navigation actions right | Same structure, exact user-supplied PNG preserved. The real asset includes its original canvas padding. |
| Palette | Black, warm white, orange | Shared core values `#050505`, `#F8F5EF`, `#FF8200`; black header and quiet gray dividing rules. |
| Home composition | Large starting question and composer left, numbered guide right | Same two-column composition and sequence; stacked on mobile. No permanent sidebar. |
| Typography | Rounded geometric, bold question and section titles | Local Outfit variable font; display up to 84px. Actual font metrics differ from generated lettering. Working UI controls use readable compact sizes instead of the enlarged concept controls. |
| Input and actions | One outlined composer, source alternative left, orange start action right | Same hierarchy and real working form. Mobile places the primary start action first in the stacked action group. |
| Return to work | Thin ruled investigation rows below the composer | Real stored rows and descriptions; three investigations instead of the concept's two. Titles wrap rather than being replaced by fabricated short copy. |
| Investigation navigation | Back link, title/actions, four-step rail, plain-language tools | Same structure. The overview rail does not falsely mark a completed/current work stage; an active tool highlights its actual stage. |
| Overview body | Source list and next action left; guidance right | Same open layout and divider. The actual completed research changes the heading to **There's more to examine** and the action to **Read latest research**. |
| Recent activity | Wide, quiet panel under the workspace | Real timestamped events and a View history action; no invented activity labels. |
| Dense evidence tools | Not fully specified in the concepts | Graph, source inspector, tables, dialogs, and all existing capabilities use the same colors/type with practical dense spacing. |

The listed differences are deliberate adaptations for real records, source integrity, responsive behavior, and usable controls. No unexplained composition or palette drift remains in the two reference screens.

## Branding handoff

The kit includes an offline HTML guide, original placeholder PNG, Outfit variable font and OFL license, CSS/JSON tokens, screenshots, and clearly labeled generated concepts. Its ZIP integrity check passed, and the bundled wordmark's SHA-256 equals the user-supplied original. It includes no settings or credential files.

The guide was visually checked in the browser at native desktop and 390px mobile widths; no horizontal page overflow was reported. The local Outfit face and real screenshots loaded. All local HTML links resolve on disk, and the JSON palette matches its CSS variables. Both app and guide browser logs had no captured errors or warnings at the end of the walkthrough. Temporary viewport overrides were reset.

The kit is a digital identity handoff with a placeholder PNG. A final wordmark, editable vector master, transparent logo export, and print color proof are not claimed.
