# Approved identity integration — 9 November 2026

## Edition 03

The app and kit use the supplied `Asset 3dark.svg` and `Asset 3dark.png`. Both copies match their source files byte for byte. The PNG is 570 × 100 pixels and the SVG has a 568.49 × 99.27 viewBox. The dark master uses white lettering (`#FFFFFF`). The app and guide were checked live, and desktop and mobile screenshots were refreshed.

The sections below record the earlier edition 02 integration and export comparison.

## Changes

- Installed the approved dark SVG in the app header with its actual 568.49 × 99.27 viewBox ratio. Removed negative offsets that compensated for the old placeholder's baked-in padding.
- Matched the app and kit primary orange to the original SVG's `#F15A24`; updated the hover color to `#FF743F`.
- Added the original bunny path as the SVG favicon and a 256px transparent PNG icon.
- Updated the guide, CSS/JSON tokens, README, and project instructions to the approved production identity. The original kit and old concept references remain historical; the second edition includes only the approved production assets in its assets folder.

## Geometry and export verification

- The original `Asset 2.svg` and installed dark SVG have identical viewBoxes and identical attributes on all 16 path elements. The only drawing-group change is inherited `fill="#f8f5ef"` for the dark lettering.
- The installed light SVG is byte-identical to the user-supplied original SVG.
- The standalone icon uses the final bunny path unchanged on a square canvas.
- Both 2280 × 398px wordmark PNGs and the 256 × 256px bunny PNG are RGBA with actual alpha spanning 0–255.
- PNGs are rendered from the SVGs with Inkscape. They are not byte-identical recolors of the original PNG; the original PNG is 570 × 100px and rasterizes edges slightly differently.
- After the user's spacing question, compared both native-size PNGs at half-opacity: the original has eight empty pixel columns between the extreme right of the “t” and left of the first slash; the 570px SVG-derived dark PNG has nine. No vector letter or slash was moved. The earlier rough AI-generated preview is excluded from the app and kit.

## Live checks

- At the native desktop browser width (1281px), the app uses the new SVG, a 280px logo width, the correct accent value, and the bunny favicon URL. The home, overview, connections graph, source inspector, and Settings were opened and captured.
- Settings retained the selected `claude-sonnet-5-5` model and the 14-model catalog. No connection settings were saved or changed.
- At 390 × 845px, the app header uses a 250px logo. Home and overview were checked and captured; document width remained within the viewport.
- The guide shows edition 02, the approval date, both loaded SVG wordmarks, and the exact bunny symbol. The palette displays the original orange and current digital values.
- The mobile guide's type specimen was adjusted to fit its container; final document client/scroll widths both measured 376px. The desktop app's client/scroll widths both measured 1266px. Temporary viewport overrides were reset.
- Both browser tabs ended with no captured warning or error logs.
- All local guide links resolve. CSS and JSON palette values match. Packaged file hashes and ZIP integrity passed.
- `node --check web/journey.js` passed. No backend behavior changed; the backend suite was not rerun for this asset/style update.
