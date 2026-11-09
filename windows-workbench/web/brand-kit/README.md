# rabbit//hole — brand kit

**Edition 03 · 9 November 2026 · approved production identity / locked**

Open **index.html** in a browser. The guide works offline after unzipping, including its local font and screenshots.

## Contents

| Folder | Contents |
|---|---|
| `assets/` | Supplied dark SVG and transparent 570 × 100px PNG, plus the light SVG and transparent 2280 × 398px PNG; original bunny symbol in SVG and transparent 256 × 256px PNG. |
| `fonts/` | Outfit variable font, weights 100–900, and its original SIL Open Font License. |
| `tokens/` | Reusable CSS variables and a matching JSON specification for color, typography, spacing, shape, and layout. |
| `screens/` | Actual desktop and mobile application captures. These are implementation examples, not mockups. |
| `references/` | Historical layout concepts. They contain the retired placeholder logo and earlier orange; current assets and tokens supersede those details. |
| `guide.css` + `index.html` | The standalone visual brand guide. |
| `BRAND.md` | The approved asset, color, geometry, and placement rules used by the project. |
| `manifest.json` | Edition/date and SHA-256 hashes for the packaged files. |

## Identity

Use **rabbit//hole** as the display name. The dark assets are byte-identical copies of the supplied `Asset 3dark.svg` and `Asset 3dark.png`. The dark version uses white lettering (`#FFFFFF`). The light version uses black lettering. Both keep the original orange double slashes and asymmetric bunny “o.” All 16 vector paths remain unchanged. Do not redraw the bunny or recreate the wordmark by typing in Outfit.

The SVG viewBox is 568.49 × 99.27. The canvases are tightly fitted and transparent. Leave at least one letter-stem width of clear space around the full mark (15 SVG units, about 2.6% of its width), including above the ears. Use layout padding for that space. Header widths are 280px desktop, 240px narrow desktop, 230px tablet, and 250px mobile. Preserve the aspect ratio.

Use `assets/bunny.svg` for compact app identification. Its original path is unchanged; the thin ear opening may become subpixel at 16px. SVG stays crisp at larger sizes. The supplied 256px PNG is a transparent raster export, not a separately redesigned symbol.

The approved UI direction is black, warm white, and vivid orange; large rounded geometric type; generous open space; thin dividing rules; and clear actions that carry a person through an investigation. Outfit is the companion interface typeface, not a claim about the lettering used in the logo.

## Core palette

| Token | Hex | RGB | Role |
|---|---|---|---|
| Black | `#000000` | 0, 0, 0 | Wordmark surround and header |
| Background | `#050505` | 5, 5, 5 | Main canvas |
| Surface | `#101010` | 16, 16, 16 | Composer, details, dialogs |
| Raised | `#191919` | 25, 25, 25 | Hover and raised surfaces |
| Warm white | `#F8F5EF` | 248, 245, 239 | Main type |
| Muted | `#B6B2AC` | 182, 178, 172 | Supporting type |
| Orange | `#F15A24` | 241, 90, 36 | Original SVG orange; slashes, bunny, primary actions, active paths, step numbers |
| Border | `#303030` | 48, 48, 48 | Quiet structural dividers |

These are digital sRGB values. No print profile, Pantone match, or press proof has been specified.

Use dark text on filled orange buttons. Orange and warm white both work as text on the black canvas; warm white on orange is not a suitable small-text pairing. Supporting text should remain readable; dark divider gray is for structure, not text.

## Applying the kit

Link `tokens/brand.css` and use its `--rh-*` variables. Keep the `fonts/` directory beside `tokens/`, or update the font URL if moving the files. The JSON specification is a portable plain JSON object; it does not require a particular design-tool plugin.

The current application uses the same core values in `web/brand.css`. The kit is a versioned handoff snapshot. Any approved brand revision should update the app, guide, tokens, screenshots, and this edition record together.

The app uses `web/assets/rabbit-hole-wordmark-dark.svg` and `web/assets/rabbit-hole-bunny.svg`. Its primary orange now matches the vector master exactly, replacing the earlier concept orange `#FF8200`. The project’s `AGENTS.md` records this approval so future work keeps the chosen identity. Earlier kits are historical editions.

## Typeface license and sources

Outfit: Copyright 2021 The Outfit Project Authors. The font is distributed under the SIL Open Font License 1.1; read `fonts/OFL.txt` for the complete terms. This license covers the font, not the user-supplied logo or the entire kit.

- [Google Fonts Outfit source and license](https://github.com/google/fonts/tree/main/ofl/outfit)
- [Outfit font project](https://github.com/Outfitio/Outfit-Fonts)

All screenshots were captured from the local running RABBIT//HOLE application on 9 November 2026. The branding investigation shown is real project work: the supplied logo, the design notes, and publicly retrieved Outfit metadata. No credentials or private settings files are included.
