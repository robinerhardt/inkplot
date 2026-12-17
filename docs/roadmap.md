# Roadmap and feature status

This page is the single source of truth for what InkPlot can and cannot do. It is
updated with every change that affects a feature. Labels:

| Label | Meaning |
| --- | --- |
| **Tested** | Implemented and covered by automated tests (`npm run check`). |
| **Verified in browser** | Implemented and exercised by hand in the web UI; no automated browser test yet. |
| **Not verified** | Implemented but not yet exercised end to end. |
| **Experimental** | Works in some cases; results may be wrong or change. |
| **Planned** | Not implemented. |
| **Blocked** | Cannot proceed without something outside the project (noted). |

> **Hardware:** no G-code from InkPlot has been run on a physical printer yet. Every
> plotting feature below is verified in simulation and unit tests only. The first
> hardware test on the Artillery Sidewinder X1 is the next milestone.

## Core document model and editor

| Feature | Status | Notes |
| --- | --- | --- |
| mm document model, pages, layers, pens, validation | Tested | `packages/core/src/document` |
| Paper sizes, orientation, margins, background guides | Verified in browser | |
| Zoom / pan (wheel, pinch, Space, middle button), rulers, guides, grid | Verified in browser | Pinch only checked with mouse emulation, not on a real iPad |
| Snapping (page, margins, guides, grid, other objects) | Verified in browser | |
| Selection, marquee, move / scale / rotate handles, numeric fields | Verified in browser | Model operations unit-tested (`apps/web/src/editor/model.test.ts`) |
| Group / ungroup, arrange, align, distribute, move to layer | Tested | Unit tests for geometry preservation |
| Undo / redo with gesture coalescing | Tested | `history` reducer unit tests |
| Copy / paste / duplicate, paste SVG or images from the clipboard | Not verified | Clipboard paste of system content not yet exercised |
| Freehand ink with pen pressure | Verified in browser | Pressure only checked with mouse (no pressure); Apple Pencil untested |
| Lines, rectangles, ellipses, text, handwritten text | Verified in browser | |
| Plot preview in the editor (same geometry as the exporter) | Verified in browser | |
| Keyboard shortcuts, context menus | Verified in browser | |
| Light / dark theme, English / German | Verified in browser | |
| Tablet layout | Verified in browser | 768 px viewport emulation only |
| Automated browser tests (Playwright) | Planned | |

## Import

| Feature | Status | Notes |
| --- | --- | --- |
| SVG import with sanitising (scripts, handlers, external refs removed) | Tested | Also verified in browser |
| SVG fill strategies: outline / hatch / skip | Tested | |
| Native Goodnotes import: stroke extraction | Tested | Verified against one real notebook (717 visible strokes); synthetic fixtures in tests |
| Goodnotes: pen colour and width, highlighters skipped and reported | Tested | Highlighters are counted, not imported |
| Goodnotes: text boxes, images, shapes, PDF backgrounds | Planned | Not decoded yet |
| Goodnotes: manual stroke → character assignment | Verified in browser | "Add to handwriting profile" in the editor |
| Goodnotes: automatic segmentation into characters | Experimental | Only clustering into words / stroke groups |
| Images (PNG / JPEG) as non-plotted references | Verified in browser | |
| G-code inspection (read-only report) | Tested | |
| PDF import (vector / trace / reference) | Planned | The import dialog says so |
| Scans → approximate strokes | Planned | |

## Handwriting

| Feature | Status | Notes |
| --- | --- | --- |
| Profile format (lossless JSON, persons → styles → samples) | Tested | `docs/handwriting-format.md` |
| Consent required before a profile can be created | Verified in browser | |
| Profile / style CRUD, duplicate, export | Verified in browser | |
| Profile / style import, merge of samples | Not verified | `mergeSamples` is tested; UI import path not exercised |
| Capture pad with baseline / x-height guides, timing, pressure | Verified in browser | Pressure untested on real stylus |
| Character sets (lowercase, uppercase, digits, German, punctuation, symbols, combos, words) | Verified in browser | |
| Sample review (disable / delete), quality report, coverage | Verified in browser | |
| Variant selection without immediate repeats, variation presets, seeds | Tested | Deterministic |
| Ligatures / multi-letter samples | Tested | Longest match first |
| Fallback to single-line font, clearly marked | Tested | Shown in red in previews, listed in warnings |
| Japanese | Planned | Not claimed |
| ML-based synthesis | Planned | Optional, local only, never required |

## Fonts

| Feature | Status | Notes |
| --- | --- | --- |
| Single-line Hershey fonts | Tested | |
| TTF / OTF outline fonts (outline, hatch, centreline) | Planned | No silent substitution: missing glyphs are reported |

## Plot engine and printers

| Feature | Status | Notes |
| --- | --- | --- |
| Path collection, optimisation that keeps handwriting order | Tested | |
| Plot program IR, simulation, statistics | Tested | Time estimate assumes constant speed |
| G-code export for Marlin / Klipper / GRBL | Tested | **Not yet run on hardware** |
| Safety checks (bounds, Z range, feeds, forbidden commands) | Tested | No heating, extrusion or homing by default |
| Calibration gating (no export until calibrated) | Tested | Also verified in browser |
| Dry-run export (pen stays up) | Tested | |
| Printer profiles, Sidewinder X1 template, calibration walkthrough | Verified in browser | Suggested values are starting points |
| Calibration test page | Verified in browser | |
| Multiple pens / pen changes | Tested | Pause-based pen change |
| OctoPrint / Moonraker / serial sending | Planned | Will always require an explicit user action |

## Exports, storage, deployment

| Feature | Status | Notes |
| --- | --- | --- |
| Plot SVG export | Tested | |
| Project (document JSON) export | Verified in browser | |
| PDF export | Planned | |
| Local file storage, atomic writes, validation | Tested | |
| Backup / restore (ZIP) with archive protection | Tested | Zip-bomb and path-traversal checks |
| Docker image (multi-arch, non-root, health check) | Not verified | Runtime layout tested locally without Docker; CI builds and smoke-tests the image |
| GitHub Actions CI | Not verified | Runs on the first push |
| GHCR publishing | Not verified | Only when `PUBLISH_IMAGE` is `true`; no releases are created |

## Next steps

1. First hardware test on the Sidewinder X1: calibration walkthrough, test page, dry run, then a real plot.
2. Playwright browser tests for the editor, handwriting capture and plot export.
3. TTF / OTF fonts.
4. PDF import (vector paths first) and PDF export.
5. OctoPrint / Moonraker sending behind an explicit "send" action.
