# rabbit//hole — approved identity

**Locked by the user on 9 November 2026. Brand kit edition 03.**

`Asset 3dark.svg` and `Asset 3dark.png` are the supplied dark masters. The app and kit use byte-identical copies. `Asset 2.svg` is the supplied light master.

## Canonical assets

| Asset | Role |
|---|---|
| `web/assets/rabbit-hole-wordmark-dark.svg` | Primary app wordmark; white lettering and orange slashes/bunny, transparent. |
| `web/assets/rabbit-hole-wordmark-light.svg` | Original vector master; black lettering and the same orange, transparent. |
| Dark wordmark PNG | Supplied `Asset 3dark.png`, 570 × 100px. |
| Light wordmark PNG | 2280 × 398px export from the light SVG. |
| `web/assets/rabbit-hole-bunny.svg` | App favicon and standalone symbol, using the original bunny path unchanged on a square canvas. |
| `web/assets/rabbit-hole-bunny.png` | 256 × 256px transparent icon export. |

The supplied SVGs share the same 16 path geometries. The dark master has white lettering (`#FFFFFF`) and orange details (`#F15A24`). The light master has black lettering and the same orange.

## Color and typography

- Orange: `#F15A24` / RGB 241, 90, 36. This supersedes the earlier concept orange `#FF8200`.
- Warm white: `#F8F5EF` / RGB 248, 245, 239.
- Header black: `#000000`; main canvas: `#050505`; surfaces: `#101010` / `#191919`.
- Supporting type: `#B6B2AC`; quiet divider: `#303030`.
- Orange hover: `#FF743F`; dark text on filled orange controls.
- Outfit variable font for the interface; retain the supplied outlines for the wordmark. The font and its SIL OFL license ship with the kit.

## Placement

Preserve the 568.49 × 99.27 viewBox and aspect ratio. Both variants have transparent, tightly fitted canvases. Use layout padding for clear space: at least one lowercase letter-stem width (about 15 SVG units, or roughly 2.6% of the wordmark width) around the complete mark, including the ears.

App header widths: 280px desktop, 240px at narrower desktop sizes, 230px tablet, 250px mobile. At small icon sizes, use the isolated bunny. Its tiny ear opening can become subpixel at 16px; the complete shape and orange silhouette remain the identifier. No invented simplified symbol replaces the original geometry.

Use the dark variant on dark surfaces and the light variant on light surfaces. Do not stretch, recolor the orange independently, add effects, clip the ears, or substitute typed lettering. These rules apply until the user requests a brand revision.

## The bunny as guide

The wordmark is drawn in every header as two layers cut from the dark master: `rabbit-hole-wordmark-lettering.svg` and `rabbit-hole-wordmark-bunny.svg`. Together they are pixel-for-pixel the approved mark. The bunny hops in place on the home header only. When the guide is called, that same bunny layer leaves the wordmark (which keeps its gap), grows to about 60px wide while it is out, and returns to its exact place. The guide uses the original bunny path unchanged: no new poses, no recolouring. `web/guide.js` and `web/guide.css` hold the behaviour.

## Handoff

`web/brand-kit/index.html` is the browsable offline guide. `web/brand-kit/README.md` describes files and usage. `web/brand-kit/tokens/` contains CSS and JSON specifications. `work/package-brand-kit.py` builds edition 03 with the approved assets, refreshed screenshots, font license, and checksum manifest. Earlier kits are historical editions.
