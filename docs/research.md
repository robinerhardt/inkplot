# Research: prior art and reusable components

Status: Milestone 0 research, December 2026. Every project below was checked by
cloning or fetching its repository and reading the README, docs, license file and
selected source files. Metadata (license, last push, stars) comes from the GitHub
API on 2026-12-17. Nothing here was run blindly. Where a claim comes only from a
project's own README, it is marked *(README claim)*.

## Summary and decision

**InkPlot is built as an independent project.** It reuses mature, permissively
licensed libraries and its design borrows ideas from the projects below. No existing
project covers more than a fraction of the scope: a millimetre-accurate document
editor, personal multi-variant handwriting profiles, native Goodnotes stroke
import, and safe printer-specific G-code with calibration. Several overlap strongly
with one area each, but they use incompatible licenses, are single-purpose CLIs, or
are written in a stack that would force a second runtime on us.

- **Language:** TypeScript end to end. Goodnotes parsing, handwriting
  synthesis, plotting and G-code all run in a shared, isomorphic `@inkplot/core`
  package. It runs in the browser for privacy and responsiveness, and in Node for
  tests and the server. A Python backend was evaluated and rejected for now. Its
  main draws, PyMuPDF and scikit-image, either have JS equivalents we need anyway
  (pdf.js) or are AGPL (PyMuPDF). It would also double the container and the CI
  matrix. Python stays an option for later *optional* ML/vectorisation workers.
- **License of InkPlot:** GNU AGPL-3.0-only (see [LICENSE](../LICENSE) and
  [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)). InkPlot is a network
  application, so the AGPL keeps modified hosted versions open. All bundled
  dependencies are permissive (MIT, ISC, BSD-3-Clause, BlueOak-1.0.0, Apache-2.0)
  and therefore compatible. No code from the projects below has been copied so far;
  the Goodnotes decoder is an independent implementation that was verified against
  the user's own sample, and the MIT-licensed `parser-for-goodnotes` wiki was used as
  format documentation and is credited.
- **What the AGPL change allows and still forbids.** Code from AGPL-3.0 projects
  (VHS, handwriting-helper) and GPL-3.0 projects (goodparse, via GPLv3 §13) *could*
  now be reused with their notices kept, if a future need justifies it and the
  provenance is recorded in THIRD_PARTY_NOTICES.md. Still incompatible: Kurvengefahr
  (GPL-2.0-only, cannot be combined with any GPLv3-family license), and every project
  or model without a license (slothitude/plotter, `sjvasquez/handwriting-synthesis`
  weights), which stay all-rights-reserved.

## Projects investigated

### utrost/VHS: Vector Handwriting System
- **Functionality:** a browser glyph collector, plus a Python "assembler" that turns
  text into single-stroke handwriting SVG using several captured variants per
  glyph. It has mm page settings, margins, line drift and a multi-frame layout.
  It also has a tracer for scanned glyphs (`docs/GUIDE_TRACER.md`) and a cursive
  joining plan (R2, roadmap only).
- **Architecture:** Python (Flask-style server) with static HTML collector UI;
  glyph JSON files per character in `glyphs/<font>/`, optional `kerning.json`.
- **License:** AGPL-3.0. **Maintenance:** active (last push 2026-09). 10 stars.
- **Code quality:** reasonable. It has tests for the assembler, server contracts
  and accessibility.
- **Reusable:** ideas only, because of the AGPL. The per-glyph variant JSON concept
  and the drift model confirm our own approach.
- **Limitations:** no plotter control or G-code, and no document editor. Cursive
  joining is still planned.
- **Suitability:** high conceptual overlap with the handwriting library; no code reuse.

### migl06/penclone
- **Functionality:** turns typed text into personal *print* handwriting from your own
  pen strokes (German first: umlauts, ß, hyphenation). It uses guided sample
  sentences, multi-variant glyph sets, a baseline drift model (Ornstein-Uhlenbeck)
  measured from the writer's samples, and exports to PDF, SVG, PNG, InkML,
  Xournal++ and Excalidraw. It also ships a CLI, an MCP server and research
  tooling (OCR CER, blind tests).
- **Architecture:** Node (JS) runtime plus a Python research/pipeline folder.
- **License:** MIT. **Maintenance:** very active (push 2026-12-13), beta 0.1.0-beta.2.
- **Code quality:** high on documentation. It has an evidence policy, a
  known-issues list and explicit feature-status tables.
- **Reusable:** MIT, so ideas *and* code could be reused with attribution. The most
  valuable parts are the research-backed variation parameters: sentence-based
  sampling, random-walk baseline drift, and avoiding repeats once a writer has 8 or
  more samples. The engine design in InkPlot follows these findings
  (see [handwriting-format.md](handwriting-format.md)). No code is copied yet.
- **Limitations:** no joined cursive (by design), no document editor, no plotter
  pipeline, and the scan import is experimental.
- **Suitability:** the best reference for handwriting quality. If we later want
  its OU drift fitting, we can port it with attribution.

### tibordp/kurvengefahr
- **Functionality:** a browser CAD/CAM for pen plotters. It has a virtual bed,
  shapes, SVG/DXF import, hatch fills, single-line and outline fonts, raster
  tracing, G-code export and live Web Serial control (GRBL/EBB). Its handwriting
  comes from a Graves RNN running in the browser *(README claim)*.
- **Architecture:** TypeScript + React + Vite, Rust/WASM crate for heavy geometry,
  PWA, all client-side.
- **License:** GPL-2.0-only. **Maintenance:** active (push 2026-08). 24 stars.
- **Model weights caveat:** its tools README says the weights come from
  `sjvasquez/handwriting-synthesis`, which has **no license file**, and were
  trained on IAM-OnDB, which carries academic-use terms.
- **Reusable:** architecture inspiration only. GPL-2.0-only is incompatible with
  MIT reuse, and with GPL-3.0.
- **Suitability:** the closest overall competitor for the plotting/CAM half. It shows
  that the full pipeline (browser editor, preview, G-code) works well client-side.

### Aptimex/handwriting-helper
- **Functionality:** a Python CLI that turns text into G-code for 3D printers using
  the calligrapher.ai RNN (80 styles), with seeds, page layout, multi-page splitting,
  printer profiles in TOML and Bambu `.3mf` wrapping.
- **License:** AGPL-3.0. Its model is ported from calligrapher.ai, whose weights
  have unclear licensing (the same IAM-OnDB lineage).
- **Reusable:** none (AGPL, unclear weights). Its safety warnings are useful: it
  says to home the printer yourself and that absolute coordinates are dangerous.
- **Suitability:** low. It is a generic neural hand, not the user's own handwriting.

### Faitltd/Penstroke
- **Functionality:** typed text and CSV turned into variant handwriting from a
  single set of letterforms. It has presets (Natural, Neat, Casual, ...), an
  intensity slider, seeds, GRBL G-code, calibration sheets, and TTF centreline
  tracing *(README claims)*.
- **Architecture:** Python FastAPI backend + Svelte frontend.
- **License:** MIT. **Maintenance:** active (push 2026-09), 0 stars, young.
- **Reusable:** its preset taxonomy and intensity concept fit our variation presets.
  We copied no code.
- **Limitations:** a single letterform set (variation is synthetic), GRBL only.

### Kaih1825/parser-for-goodnotes (also published as document-parser-for-goodnotes)
- **Functionality:** a schema-free protobuf decoder, an Apple LZ4 (`bv41`)
  decompressor and a TPL decoder for `.goodnotes` (GN5/GN6). It extracts strokes,
  colours, shapes, text, images, audio and page order, and exports to JSON, SVG and
  PDF. It has a detailed bilingual wiki.
- **License:** MIT. **Maintenance:** active (push 2026-11-26). The README says it
  was written by "vibe coding" and verified against its own corpus.
- **Reusable:** its **wiki is the best public format documentation**. InkPlot's
  decoder is an independent TypeScript implementation. We checked the wiki's claims
  against the user's sample and confirmed them (see
  [goodnotes-format.md](goodnotes-format.md)), and we credit it there. Its legal
  notice is a useful model for our own wording on private data.
- **Limitations:** Python only. Its heuristics (for example the 300-unit "distance
  split guard") are rendering policies, not format facts.

### goodparse (PyPI 0.1.0, franzthiemann/goodparse)
- **Functionality:** converts `.goodnotes` to Xournal++, Excalidraw or PDF,
  keeping strokes with per-point width. It has a pure-Python core.
- **License: inconsistent.** The PyPI metadata says MIT, but the bundled
  `LICENSE` file and the GitHub repository say **GPL-3.0**. Until clarified we
  treat it as GPL-3.0 and copy nothing.
- **Suitability:** confirms that the format is tractable. Not used.

### slothitude/plotter
- **Functionality:** a single-file Python/Flask app that turns a Marlin 3D printer
  into a pen plotter. It has SVG plotting, Hershey and script fonts, image tracing,
  Wacom live drawing, calibration of tool Z and XY offset, and serial streaming
  over WebSocket.
- **License: none** (no license file). That means all rights reserved, so it cannot
  be reused.
- **Suitability:** its step flow (Setup → Create → Prepare → Plot) and the
  idea of calibrating the XY offset of a pen next to the nozzle are validated
  concepts. No reuse.

### vpype (abey79/vpype)
- MIT, very active (push 2026-12-13, ~1k stars). It is the reference toolkit for
  plotter vector processing: line merging, line sorting (greedy + 2-opt), simplify,
  multi-layer, page layout and hatching via plugins.
- **Use:** its algorithms (line-sort with and without reversing, merge tolerance) are
  the model for our path optimiser, but in TypeScript. vpype's
  "reverse lines when sorting" is optional in InkPlot and **off for handwriting**.
  Bundling vpype would require Python.

### Hershey fonts
- Single-stroke vector fonts by A. V. Hershey (U.S. National Bureau of Standards).
  The Usenet distribution (as packaged in `kamalmostafa/hershey-fonts`) may be
  **converted and redistributed for any purpose**, provided that the
  acknowledgements are distributed with the data and the NTIS format is not used.
- **Use:** InkPlot bundles Roman Simplex (`futural`) and Script Simplex (`scripts`),
  converted to JSON. The acknowledgements are in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
  The surrounding `libhersheyfont` code is GPL-2.0 and is **not** used.

### Inkscape single-line fonts and plotter extensions
- **Hershey Text extension** (Inkscape core, GPL-2.0+) uses SVG fonts such as the EMS
  fonts by Evil Mad Scientist. **AxiDraw/EggBot extensions** are GPL-2.0/GPL-3.0.
  We use concepts only.
- **Relief SingleLine** (isdat-type, OFL-1.1) is an open-path OpenType font. It is a
  candidate for a bundled single-line *sans*. It is not bundled yet because it needs
  an OTF parser (opentype.js, MIT) that reads open contours without closing them.
  This is planned in Milestone 5.

### Handwriting synthesis models
- **Graves (2013) RNN-MDN**, through `sjvasquez/handwriting-synthesis` (no license),
  calligrapher.ai (proprietary weights), and Kurvengefahr and handwriting-helper
  ports. The weights are trained on IAM-OnDB (non-commercial academic terms).
  **We will not bundle them.** They also produce a generic hand, not the user's.
- **Sigma-lognormal models** (Plamondon et al.) are used by penclone for small
  timing-based variation. They need no GPU or training, which makes them a
  candidate for Milestone 6.
- **Decision:** start with a deterministic, variant-based stroke engine. A local
  model can later plug in through a `StrokeSynthesizer` interface
  (see [architecture.md](architecture.md)). Any bundled model must have a clear
  license.

### PDF-to-vector and SVG-to-G-code libraries
- **pdf.js** (Apache-2.0, very active): renders pages and exposes the operator list
  (`getOperatorList`: moveTo, lineTo, curveTo, text). That lets us extract real vector
  paths and detect raster-only pages in the browser. **Used** for PDF import (legacy
  build, loaded on demand; see [architecture.md](architecture.md#pdf-import)).
- **PyMuPDF**: AGPL/commercial. Rejected.
- **tesseract.js** (Apache-2.0): local OCR, optional, with lazy-loaded language data.
  It is the candidate for optional OCR.
- **skeleton-tracing** (MIT, by LingDong-): raster skeleton to polylines. It is the
  candidate for centreline tracing of scans. Results must be labelled
  *approximate reconstruction*.
- **SVG to G-code:** existing JS libraries (for example `svg2gcode` variants) are
  small, unmaintained or GRBL-specific. G-code generation is simple. Safety
  validation is the hard part and has to be ours, so it is implemented in `@inkplot/core`.
- **Canvas libraries:** Fabric.js (MIT) and Konva (custom MIT-like) are
  pixel/canvas-oriented. InkPlot renders an **SVG scene graph in millimetres**, so
  the preview *is* the plot geometry, and it stays crisp at any zoom. Paper.js was
  considered for boolean ops; it is not needed yet.

## Reused third-party components (runtime)

| Component | License | Purpose |
|---|---|---|
| React, React DOM | MIT | UI |
| Vite | MIT | build/dev |
| fflate | MIT | ZIP reading for `.goodnotes` and profile packages |
| lucide-react | ISC | icons |
| Fastify, @fastify/static | MIT | local HTTP server |
| Hershey font data | Hershey distribution terms | bundled single-line fonts |

Development-only: TypeScript, Vitest, ESLint, typescript-eslint (all MIT/Apache-2.0).
