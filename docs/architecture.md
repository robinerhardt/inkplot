# Architecture

## Goals that shape the design

1. **Preview = plot.** One function turns a document into plot geometry. The editor
   preview, the Plot Studio simulation and every G-code exporter consume its output.
2. **Physical units everywhere.** Document coordinates are millimetres, with the origin
   at the top-left of the page and y pointing down. Machine coordinates appear only
   in the printer layer.
3. **Private by default.** Parsing (Goodnotes, PDF, SVG) and handwriting synthesis run
   in the browser. The server only stores files on the user's disk. There is no
   telemetry and no external calls.
4. **Simple to self-host.** One container, one process and one data directory. No
   database server, no Python runtime and no GPU.

## Layout (npm workspaces)

```
packages/core      @inkplot/core: pure TypeScript, no DOM, no Node APIs
  src/geometry     vectors, affine matrices, bezier flattening, polylines, bounds
  src/document     document model, factories, validation, migrations
  src/handwriting  .inkfont model, validation, text layout + variant engine, PRNG
  src/fonts        single-line (Hershey) fonts and their glyph renderer
  src/plot         document → PlotPaths → PlotProgram (IR), optimiser, stats/simulation
  src/printer      printer profiles, calibration state, safety validation
  src/gcode        IR → G-code (Marlin, Klipper, GRBL dialects), G-code inspector
  src/import       SVG parser/sanitiser, Goodnotes decoder
apps/server        @inkplot/server: Fastify; REST storage API + static web UI
apps/web           @inkplot/web: React + Vite SPA
```

`@inkplot/core` runs identically in the browser, in Node (server and tests) and in
a future CLI. All business logic lives there and is unit-tested with Vitest.

## Data flow

```
             ┌──────────── import (browser) ────────────┐
 .svg .goodnotes .pdf ──► core/import ──► Document objects / handwriting samples
                                                     │
 text + profile ──► core/handwriting (layout, variants, seed) ──► strokes (mm)
                                                     │
 letter + stationery ──► core/document/letter (flowText across pages) ──► Document
                                                     │
 Document ──► core/plot/collect ──► PlotPath[]  (page mm, pen, order constraints)
                                     │
                     ┌───────────────┼───────────────┐
                editor preview   optimiser      SVG / PDF export
                                     │
             PrinterProfile ──► core/plot/program ──► PlotProgram (IR, machine mm)
                                     │
                     ┌───────────────┼──────────────────┐
                 simulation     safety validation    gcode exporters
```

`plotPage` (core/plot/page) is the single entry point for one page's geometry
(collect, then optimise). Plot Studio, every export and the batch exports (one PDF, or
a ZIP with a file per page) go through it.

### Plot geometry (`PlotPath`)

```ts
interface PlotPath {
  points: Vec2[];          // page millimetres, already flattened
  pen: string;             // pen/colour id → tool changes
  sourceId: string;        // document object id (for highlighting)
  preserveDirection: boolean; // true for handwriting: never reverse
  orderGroup?: string;     // paths in a group keep their relative order
}
```

Handwriting, Goodnotes ink and freehand strokes set `preserveDirection` and share an
`orderGroup` per object, so the optimiser may reorder *whole objects* but never
scramble or reverse strokes inside a word.

### Plot program IR

The IR is a flat list of machine-space operations, `travel`, `penDown`, `draw`,
`penUp`, `toolChange`, `pause` and `pageBreak`, each carrying feed rates. The IR is
dialect-neutral. The exporters only translate syntax and start/end blocks.
`simulate(program)` computes timing (trapezoid-free constant-feed estimate plus Z
moves), distances, pen lifts and pen changes, and produces the timeline the Plot
Studio animates.

### Coordinate transform (page → machine)

```
machine = paperOrigin + R(orientation) · page  −  penOffset
```

- `paperOrigin`: machine coordinates of the paper's top-left corner, from calibration.
- `orientation`: whether the paper's y axis points to machine −Y (the default on
  Marlin printers, where Y+ goes towards the back) or to +Y.
- `penOffset`: pen tip relative to the nozzle position that firmware reports,
  from calibration. The firmware moves the *nozzle*, so the pen offset is subtracted.

## Persistence

A filesystem store under `INKPLOT_DATA_DIR` (default `./data`, `/data` in Docker):

```
data/
  documents/<id>.json        InkPlot project files (format "inkplot-document")
  templates/<id>.json        reusable documents (same format); "new from template" copies one
  profiles/<id>.json         handwriting person + styles (format "inkplot-profile")
  signatures/<id>.json       signature library (format "inkplot-signature"), deleted for good
  printers/<id>.json         printer profiles
  settings.json
  backups/                   created on demand (zip)
```

**Why not SQLite (yet):** all entities are documents edited as a whole, the volumes
are small (hundreds of files), and plain JSON is inspectable, diff-able and
trivially backed up through a bind mount. Writes are atomic (temp file + rename).
If search or indexing needs grow, SQLite (`node:sqlite`) can be added as an
index *beside* the files without changing the formats.

## Web app

- React 19 + TypeScript + Vite. State lives in small stores with explicit actions.
  Undo/redo uses immutable document snapshots with structural sharing and a bounded
  history.
- The editor renders an **SVG scene in millimetres** (`viewBox` = page size). Zoom
  and pan are a view transform. The same `collectPlotPaths()` output is drawn in
  "plot view", so the user sees exactly what the pen will do.
- Pointer Events are used for every input device, with `getCoalescedEvents()` for
  full-rate Apple Pencil samples. Pressure and timestamps are kept.
- i18n: typed dictionaries (en and de) with a fallback to English.
- Theme: CSS custom properties, light/dark/system.

## Server

Fastify serves the built SPA and a small JSON API (`/api/documents`, `/api/profiles`,
`/api/printers`, `/api/settings`, `/api/backup`, `/api/health`). Body size limits,
id validation (`^[a-zA-Z0-9_-]{1,64}$`) and JSON schema checks protect the store.
The server has no printer access. Direct printer control (OctoPrint, Moonraker,
Web Serial) is a later, opt-in feature.

## Extension points

- `Importer` interface (`detect(bytes, name)`, `import(bytes, options)`).
- `GcodeDialect` (`marlin`, `klipper`, `grbl`).
- `StrokeSynthesizer`: the variant engine is the default. A local ML model can
  implement the same interface later.
