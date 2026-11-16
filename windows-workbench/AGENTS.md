# Model connection UX

- Provide a **Save key & fetch models** action beside API-key entry. Save the entered key and connection, immediately retrieve the model catalog, and show clear success or failure feedback.
- Populate a real model dropdown from the selected server. Fetch every response page and include every returned model; do not hard-code, curate, truncate, or silently filter the catalog.
- Sort model IDs alphanumerically, case-insensitively, with numeric portions in natural order. Deduplicate identical IDs only.
- Preserve each provider's selected model and saved credential. Refreshing the catalog must not choose a model for the user or overwrite another provider's settings.
- Keep an explicit manual-ID fallback for private/custom models. Model discovery must also work with saved credentials and keyless local servers.
- Verify the actual save/fetch/select/reopen flow in the application, in addition to protocol tests.

# Approved brand identity

- The user approved and locked the finished bunny wordmark on 9 November 2026. Use the supplied `Asset 3dark.svg` and `Asset 3dark.png` as the dark masters. Copy their bytes directly into the app and kit. The app uses `web/assets/rabbit-hole-wordmark-dark.svg`. The light variant is `rabbit-hole-wordmark-light.svg`; the exact extracted bunny is `rabbit-hole-bunny.svg`.
- Preserve the supplied vector paths, proportions, orange double slash, and asymmetric bunny ears. Do not recreate the wordmark as text, regenerate it with AI, or revert to the earlier placeholder unless the user requests it.
- Brand orange is `#F15A24`, taken from the user's SVG. Dark wordmark lettering is white `#FFFFFF`. Light wordmark lettering is black. Interface text uses warm white `#F8F5EF`. Outfit remains the interface font.
- The wordmark has a tight transparent 568.49 × 99.27 viewBox. Add layout padding rather than negative offsets or built-in image padding. Keep it at least 230px wide in the app header.
- Keep the app, brand guide, CSS/JSON tokens, and current screenshots aligned. `docs/BRAND.md` defines the approved identity; `web/brand-kit/` is the handoff source. Older concepts are historical layout references, not current logo assets.

# The rabbit guide

- The wordmark bunny is the in-app guide (`web/guide.js`, `web/guide.css`, `rabbit/guide.py`). It lives on `<body>`, outside `#app`, because `#app` is redrawn whole.
- Every place it can stand is a row in the `spots` table in `web/guide.js`: a selector, a label for the model, and optional walkthrough words. When a control is added, renamed or moved, update its row.
- A model may only name a place the page listed; `rabbit/guide.py` drops anything else. Keep that check.
- His motion is drawn in AniCraft, not in CSS. `motion/rabbit-guide.anicraft` is the animation (body and two ears as symbols, each clip named on the timeline); `python -X utf8 motion/build_rabbit_guide.py` rebuilds it from the poses in that script and exports `web/assets/rabbit-guide.png`, the sprite sheet `web/guide.js` plays. After editing the file in AniCraft itself, run the script with `--export`. The clip table at the top of `guide.js` must match the one the script prints.
- The parts are cut from the approved bunny path and every clip starts and ends on that shape. Keep it so: the rest pose is the logo.
- The first-visit offer is remembered in `localStorage` as `rh-guide-met`; `docs/readme/capture.py` sets it so README images show the screens without the guide.
