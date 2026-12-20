# Architecture

## Goals that shape the design

1. **Preview = plot.** One function turns a document into plot geometry. The editor
   preview, the Plot Studio simulation and every G-code exporter consume its output.
2. **Physical units everywhere.** Document coordinates are millimetres, with the origin
   at the top-left of the page and y pointing down. Machine coordinates appear only
   in the printer layer.
3. **Private by default.** Parsing (Goodnotes, PDF, SVG) and handwriting synthesis run
   in the browser. The server stores files on the user's disk. There is no
   telemetry. Only explicitly configured printer connections can contact printer hosts.
4. **Simple to self-host.** One container, one process and one data directory. No
   database server, no Python runtime and no GPU.

## Layout (npm workspaces)

```
packages/core      @inkplot/core: pure TypeScript, no DOM, no Node APIs
  src/geometry     vectors, affine matrices, bezier flattening, polylines, bounds
  src/document     document model, factories, validation, migrations
  src/handwriting  .inkfont model, validation, text layout + variant engine, PRNG
  src/fonts        single-line (Hershey) fonts and their glyph renderer; reader for a
                   user-imported KanjiVG copy (fallback glyphs, stroke-order hints)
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
`buildProgram` can start at any path (`startAt`, to continue an interrupted plot; ops keep
the original path numbers, which the G-code repeats as `; stroke n/total`) and be told which
pen is already in the holder. `buildJob` builds one program per sheet and carries the pen
from sheet to sheet; `exportGcodeJob` checks every sheet like a single page and writes one
file that parks and waits for a new sheet between them. Document text that ends up in
comments or pause messages is reduced to one line, so a name can never start a command.

`simulate(program)` computes timing, distances, pen lifts and pen changes, and
produces the timeline the Plot Studio animates. Timing follows the firmware planner
(`plot/motion.ts`): trapezoidal speed profiles at the profile's acceleration,
cornering speeds from junction deviation and look-ahead across each run of XY moves
between pen lifts. Z moves are full stops. It does not model the planner's finite
buffer, serial transfer limits or input shaping, and pen changes count no time.

### Coordinate transform (page → machine)

```
machine = paperOrigin + R(orientation) · page  −  penOffset
```

- `paperOrigin`: machine coordinates of the paper's top-left corner, from calibration.
- `orientation`: whether the paper's y axis points to machine −Y (the default on
  Marlin printers, where Y+ goes towards the back) or to +Y.
- `penOffset`: pen tip relative to the nozzle position that firmware reports,
  from calibration. The firmware moves the *nozzle*, so the pen offset is subtracted.

## PDF import

PDFs are read in the browser, never on the server. pdf.js (Apache-2.0) is loaded only
when a PDF is opened, together with its worker. InkPlot uses pdf.js's *legacy* build,
because the modern build relies on very recent JavaScript (`Map.getOrInsertComputed`)
that slightly older iPad Safari versions lack.

- **Reference picture:** the page rendered to a canvas at 150 dpi (at most 2480 px a
  side), stored as PNG or JPEG, whichever is smaller, in an image object with
  `plot: false`.
- **Plottable lines:** `page.getOperatorList()` goes through `pdfVectorsToSvg`
  (core/import/pdf-vector), then the regular `importSvg`. The converter follows
  `save`/`restore`, transforms, forms, annotation appearances and hidden PDF layers
  (optional content). Fills are left to the SVG importer's fill strategy. It counts what
  it does not convert (text, pictures, gradients, white shapes) and notes clips smaller
  than the page, so the dialog can say so. The result is ordinary document objects: the
  plot pipeline does not know they came from a PDF.
- **Editable text:** stream pdf.js text runs, group nearby baselines and order
  horizontal lines top to bottom or vertical columns right to left. Keep line
  breaks and infer paragraphs from spacing. Limit extraction to 100,000 UTF-16
  units per selection, 25,000 items and 3,000 lines per page. A scan needs a
  separate text layer. Missing Unicode maps, rotated or overlapping text, columns
  and hidden text can give incorrect or unexpected results. Review before saving.
- Drawings and pictures go on a locked bottom layer. Text goes on a separate
  editable layer with approximate positions and sizes in the selected font.
  Letter Studio receives an in-memory draft of the text only and reflows it on
  stationery. Original PDF bytes and embedded fonts are not saved.
- pdf.js needs data files for CJK text (character maps) and for JPEG 2000 and JBIG2
  pictures (decoders). A small Vite plugin serves them in development and copies them
  to `pdfjs/` in the web build. The WebAssembly decoders are left out; pdf.js uses its
  JavaScript versions, so the CSP stays without `wasm-unsafe-eval`.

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
  kanjivg.json               the user's own KanjiVG import (stroke paths only), if any
  printer-links.json         OctoPrint / Moonraker connections and API keys (mode 0600)
  auth-sessions.json         login sessions, hashed (mode 0600), with INKPLOT_PASSWORD only
  .revisions/<collection>/<id>/<saved ms>[-kept].json.gz   version history
  .trash/<collection>/       deleted items (not signatures)
  backups/                   automatic and manual backups (or INKPLOT_BACKUP_DIR)
```

**Version history** (`apps/server/src/store.ts`): a write that replaces an item of a
collection with history (documents, templates, profiles, printers) first keeps the
stored file, gzipped, named after the time it was saved, if the newest revision is at
least 10 minutes older; `revisionsToDrop` then thins them (all of the last day, one per
day, after 30 days one per week, at most 200 or 100 MB per item; "kept" ones are never
thinned). Routes: `GET /api/<collection>/<id>/revisions[/<rev>]`, `POST` to keep the
stored version now, `DELETE` to drop the history. The app restores a version as an
ordinary change, after asking the server to keep the current one, so undo and the
offline sync work as for any edit.

**Backups** (`apps/server/src/backups.ts`): one zip format for downloads, scheduled
backups and restores. The manifest records the SHA-256 of every other entry; a
scheduled run is skipped when it matches the newest backup's, and a restore refuses an
archive whose entries do not match it. The schedule lives in `settings.json`
(`backups: { every: off | day | week, keep }`); the server looks a minute after start
and then every 15 minutes whether one is due. Restores report first
(`POST /api/restore?check=1`, `POST /api/backups/<name>/restore?check=1`) and write only
what differs.

**Why not SQLite (yet):** all entities are documents edited as a whole, the volumes
are small (hundreds of files), and plain JSON is inspectable, diff-able and
trivially backed up through a bind mount. Writes are atomic (temp file + rename).
If search or indexing needs grow, SQLite (`node:sqlite`) can be added as an
index *beside* the files without changing the formats.

**Versions:** an item's ETag is a hash of its file. `GET /api/<collection>/<id>` sends it;
`PUT` and `DELETE` with `If-Match` only write when the stored item is still that
version and answer `412` otherwise. Writes to one id run one at a time. A `PUT` to an
item that no longer exists writes it, so changes to something deleted elsewhere come
back instead of being lost.

**Offline copies (browser):** `apps/web/src/offline.ts` sits behind the API client. It
keeps what the app loads in IndexedDB (`inkplot-offline`: items with their ETag, the
last lists), keeps changes made without the server as *pending*, and sends them
oldest first when the server is back. On a `412` it settles the conflict (documents
and the rest: this device's version stays, the server's becomes a copy; profiles:
`mergeProfiles`) and reports it to the UI. The tests run it against a simulated
server (`offline.test.ts`). User-facing rules: [tablet.md](tablet.md).

## Web app

- React 19 + TypeScript + Vite. State lives in small stores with explicit actions.
  Undo/redo uses immutable document snapshots with structural sharing and a bounded
  history.
- The editor renders an **SVG scene in millimetres** (`viewBox` = page size). Zoom
  and pan are a view transform. The same `collectPlotPaths()` output is drawn in
  "plot view", so the user sees exactly what the pen will do.
- Pointer Events are used for every input device, with `getCoalescedEvents()` for
  full-rate Apple Pencil samples. Pressure, timestamps and tilt are kept; palm rejection
  and the per-device touch mode live in `pen.ts` ([tablet.md](tablet.md)).
- Installable app: `public/manifest.webmanifest`, icons from `npm run brand`, and a
  service worker (`sw/service-worker.js`) that the build fills with its file list. It
  keeps the app's files, never `/api/` answers. A new version waits until no page of
  the old one is open.
- i18n: typed dictionaries (en, de, ja) with a fallback to English; `<key>_one` holds a
  singular form (Japanese has none). Core messages that users see carry a key and
  parameters (`SafetyIssue.key`, `params`), so the app shows them in its language.
- Japanese text in the interface: elements that show kana or kanji get `lang="ja"`, so
  browsers draw unified Han characters in their Japanese forms, and a Japanese interface
  uses installed Japanese fonts with strict line breaking. No web fonts are loaded.
- Input methods: `keys.ts` ignores Enter and Escape while an IME composes, so confirming
  a conversion never submits a form or closes a dialog.
- Theme: CSS custom properties, light/dark/system.

## Server

Fastify serves the built SPA and a small JSON API (`/api/documents`, `/api/templates`,
`/api/profiles`, `/api/signatures`, `/api/printers`, `/api/settings`, `/api/kanjivg`,
`/api/backup`, `/api/restore`, `/api/health`). Items carry ETags (see Persistence). Body size limits,
id validation (`^[a-zA-Z0-9_-]{1,64}$`) and JSON schema checks protect the store.

Printer connections (`apps/server/src/links.ts`, [printer-connections.md](printer-connections.md))
are off unless `INKPLOT_PRINTER_HOSTS` lists hosts. The server, not the browser, talks to
OctoPrint or Moonraker: `/api/links/:printerId` stores the address and API key
(`printer-links.json`, outside the collections and backups), and `…/test`, `…/status`,
`…/upload`, `…/start`, `…/pause`, `…/resume` and `…/cancel` call the printer software. An
upload is checked with `checkGcodeForPrinter` (`packages/core/src/gcode/check.ts`) against
the stored profile, and `start` accepts only the last upload, once, for an unchanged
profile. The browser keeps the uploaded text to map the reported file position to a
stroke (`gcode/progress.ts`). Errors carry a code and parameters for translation; printer
failures use HTTP 424, because the app reads 502–504 as "InkPlot server down".

For Klipper, `apps/server/src/klipper.ts` owns the authenticated Moonraker
[WebSocket subscription](https://moonraker.readthedocs.io/en/latest/external_api/printer/)
and merges deltas into a fresh snapshot after each connection. Up to eight monitors
serve the session-protected `…/live` endpoint. They expire after 30 seconds without
a reader. Ping timeouts discard stale state and retry delays grow from 0.5 to 15 seconds.
Only selected [status fields](https://www.klipper3d.org/Status_Reference.html) reach
the browser. Camera IDs index validated snapshots. `…/motion` translates a closed set
of confirmed actions into [Klipper commands](https://www.klipper3d.org/G-Codes.html).
Mutations are serialized and use fresh HTTP queries, independently of display data.
Setup moves check the displayed position against that snapshot and recompute
the destination server-side. The bed view uses the same positive Y direction
as the directional pad. Native Klipper aliases are fixed server constants.
Recognising those aliases never enables embedded pause macros in plot files.

An `onRequest` hook refuses changing requests (anything but GET, HEAD, OPTIONS, on any
path) that browsers mark as cross-site: `Sec-Fetch-Site` must be `same-origin` or
`none`; without it, an `Origin` header must name the server's own host. Requests with
neither header (scripts, curl) are let through. Direct USB/serial control (Web Serial)
is not implemented.

The optional login (`apps/server/src/auth.ts`) is a second `onRequest` hook, registered
before any route. It checks the matched route pattern (`req.routeOptions.url`), not the
raw path, so every `/api/` route except health and the login routes needs a session
cookie. Sessions are kept in memory and in `auth-sessions.json` as SHA-256 hashes. The
web app's `AuthGate` (`components/Auth.tsx`) asks for the password before the app
loads, and in a dialog when a request answers `auth-required` later.
`X-Forwarded-*` headers are believed only from the proxies in `INKPLOT_TRUST_PROXY`.

## Extension points

- `Importer` interface (`detect(bytes, name)`, `import(bytes, options)`).
- `GcodeDialect` (`marlin`, `klipper`, `grbl`).
- Handwriting uses stored strokes, deterministic seeded variation and local font data.
  No model, remote inference or AI service is required.

## External handwriting exchange

The guide assembles the checked-in [toolkit](../ai-toolkit/README.md) as static
assets in the browser. The Node validator and UI share the restricted v1 checker.
The guide reads plain JSON only, then applies the core profile validator. No
provider adapter runs in InkPlot. Only setup selections persist between visits.
The review renders temporary styles through the text engine and a transient
document through the plot pipeline, bypassing the committed layout cache. New
profiles receive fresh IDs. A targeted update keeps the existing style and
metrics and saves a server revision first.

## Physical placement

Plot Studio filters digital pens and maps surviving paths to physical pens after
collection and before optimization. A boundary pass uses the selected point
extents and a raised program with custom motion blocks cleared. In alignment,
the core applies axis directions and swaps, then fits a rigid rotation and
translation to measured pen-tip coordinates. It subtracts the pen offset last.
The same program supplies the machine overlay, limit checks and exported moves.
`printer/reach.ts` intersects the saved nozzle limits with the bed translated by
the negative pen offset. Live views also respect reported axis travel. The
result limits alignment, supervised moves, plot and parking positions, and
server-side file validation. The overlay translates the intersection back to tip
coordinates. Unmeasured offsets do not imply a verified writing area.
The preview keeps page coordinates for normal reading. A saved position stores
measurements in the browser, keyed by printer. It is rechecked on use. The
height guide stores calibrated values in the printer profile. The same gated
Moonraker motion route handles both guides.
