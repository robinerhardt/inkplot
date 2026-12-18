# Brand

**InkPlot** is one word with a capital I and P. The tagline is
*Plot documents in your own handwriting.*
(German: *Dokumente in deiner eigenen Handschrift plotten.*;
Japanese: *自分の手書き文字で文書をプロット。*)

## Logo

The mark is a cursive "i" written in one stroke. The dotted line is the pen-up move to
its dot, drawn the way Plot Studio shows travel moves. The wordmark is drawn with
single strokes and round caps, like a pen plotter would draw it.

| File | Use |
| --- | --- |
| [`inkplot-icon.svg`](assets/brand/inkplot-icon.svg) | App icon, avatars; works on light and dark backgrounds |
| [`inkplot-logo-light.svg`](assets/brand/inkplot-logo-light.svg) / [`-dark.svg`](assets/brand/inkplot-logo-dark.svg) | Icon and wordmark, for light / dark backgrounds |
| [`inkplot-wordmark-light.svg`](assets/brand/inkplot-wordmark-light.svg) / [`-dark.svg`](assets/brand/inkplot-wordmark-dark.svg) | Wordmark alone |
| [`inkplot-mark-light.svg`](assets/brand/inkplot-mark-light.svg) / [`-dark.svg`](assets/brand/inkplot-mark-dark.svg) | Mark without the tile, in ink blue |

- Below about 40 px the dotted travel line becomes noise. The favicon and the app's
  sidebar use the simplified mark (heavier stroke, no travel line).
- Keep clear space of a quarter of the icon's height around the logo.
- Don't recolour, stretch, outline or add effects to the logo, and don't set the wordmark
  in a font: it is drawn, not typed.

All geometry lives in [`apps/web/src/brand.ts`](../apps/web/src/brand.ts). After changing it,
run `npm run brand` to regenerate these files and the web favicon.

## Colour

A restrained palette: ink blue for the brand and for actions, neutral greys for
everything else.

| Role | Light theme | Dark theme |
| --- | --- | --- |
| Ink blue (brand, primary actions) | `#2f5bd3` | `#6f93f5` |
| Wordmark | `#1b1f27` | `#ffffff` |
| Text | `#1b1f27` | `#e7eaf0` |
| Background | `#f6f7f9` | `#15171c` |
| Surfaces | `#ffffff` | `#1d2027` |
| Warning | `#895600` | `#e4b155` |
| Danger | `#c43d3d` | `#f07a7a` |

The full set of UI colours is defined as CSS variables in
[`apps/web/src/styles.css`](../apps/web/src/styles.css).

## Typography

The interface uses the operating system's sans-serif font (San Francisco, Segoe UI,
Roboto and so on). InkPlot bundles no web fonts and loads none from the internet.

## Licence

The logo and these assets are part of the InkPlot repository and are licensed under
AGPL-3.0-only like the rest of it.
