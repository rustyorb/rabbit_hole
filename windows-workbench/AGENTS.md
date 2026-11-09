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
