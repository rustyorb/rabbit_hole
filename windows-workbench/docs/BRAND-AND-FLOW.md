# Brand and investigation flow

## Implementation plan

1. Replace the graph-first opening screen with a question/link composer, file entry, plain-language flow guide, and real investigation list.
2. Add an overview and four-step navigation to every investigation; connect intake, research progress/results, source review, and continuation through visible actions.
3. Apply the supplied wordmark and its black, warm-white, orange, rounded geometric visual direction across every existing tool and Settings.
4. Exercise a real create/import/review/continue flow, provider settings, and desktop/mobile layouts; compare screenshots to both design references.

The approved direction and workflow are implemented. The [revised Figma home](https://www.figma.com/design/Mee8XSu8lAWhcYSEF6zLtZ/Untitled?node-id=1-2) adds a divided guide, investigation cards, and a two-second bunny hop on the home screen. The motion follows vector 1:24 and uses the path from the supplied dark master. The app honors the reduced-motion preference. Live walkthrough results and the screenshot comparison are recorded in [REDESIGN-VALIDATION.md](REDESIGN-VALIDATION.md). The reusable brand guide is at `web/brand-kit/index.html`.

## Design contract

The app uses a byte-identical copy of the supplied `Asset 3dark.svg` at `web/assets/rabbit-hole-wordmark-dark.svg`. The kit also includes the supplied `Asset 3dark.png`. The light wordmark uses `Asset 2.svg`. The original bunny path is the app icon. The user locked this identity on 9 November 2026; [BRAND.md](BRAND.md) and `AGENTS.md` record the decision. The UI uses a locally served Outfit variable font with its SIL OFL license.

Two generated references established the layout: `work/brand-home-concept.png` and `work/brand-overview-concept.png`. The user approved that design direction with “i love this design.” Their earlier logo and orange are superseded by the finished identity. The app uses real controls, live records, and the approved vector wordmark.

- Black `#050505`, raised black `#101010`, warm white `#f8f5ef`, approved orange `#f15a24`, quiet gray dividers `#303030`.
- Outfit 400–750 for UI and headings, up to 100px primary question, 42–48px investigation title, 28–38px section headings, 16–18px body, 14–16px controls. Monospace remains reserved for source hashes and literal passages.
- Horizontal brand/header, no permanent left sidebar. Wide open editorial layout, thin divider rows, one purposeful input container, and restrained orange actions.
- Home: “What pulled you in?”, question/link composer, “Add files instead”, “Start investigation”, four-step explanation, and “Pick up the trail” investigation rows.
- Case: visible title, source/export actions, four-step journey rail, plain-language tools, contextual overview and next actions. Existing graph, source detail, history, monitoring, model selection, and research controls remain accessible.
- Mobile: stacked input/flow guidance, horizontally scrollable tool navigation, source inspector below the content, and no page overflow.

Intentional content differences from the concepts: lists use actual stored records and descriptions; next-step wording reflects real source and operation state; the source inspector appears when a source/finding is opened, while the overview stays open and uncluttered. Settings and long evidence text retain practical compact sizes. No source or interpretation is discarded by the redesign.
