# Roadmap and feature status

This page is the single source of truth for what InkPlot can and cannot do. It is
updated with every change that affects a feature.

| Label | Meaning |
| --- | --- |
| **Hardware-verified** | Tested on a physical plotter. |
| **Tested** | Implemented and covered by automated tests (`npm run check`; Playwright where noted). |
| **Verified in browser** | Implemented and exercised by hand in the web UI; no automated browser test yet. |
| **Implemented** | Implemented but not yet exercised end to end. |
| **Partial** | Part of the requirement exists; the note says what is missing. |
| **Experimental** | Works in some cases; results may be wrong or change. |
| **Missing** | Not implemented yet. |
| **Blocked** | Cannot proceed without something outside the project (noted). |

> **Hardware:** no G-code from InkPlot has been run on a physical printer yet. Nothing
> below is hardware-verified. Plotting features are verified in simulation and tests only.

The six phases below come from the development plan of December 2026. The first
section lists the foundation they build on.

## Foundation

| Feature | Status | Notes |
| --- | --- | --- |
| mm document model, pages, layers, pens, validation | Tested | `packages/core/src/document` |
| Editor: selection, transforms, snapping, guides, rulers, grid | Verified in browser | Model operations unit-tested |
| Group / ungroup, arrange, align, distribute, move to layer | Tested | |
| Undo / redo with gesture coalescing | Tested | |
| Shapes, freehand ink, single-line text | Verified in browser | |
| Plot preview in the editor (same geometry as the exporter) | Verified in browser | |
| SVG import with sanitising; outline / hatch / skip fills | Tested | |
| Native Goodnotes stroke extraction | Tested | Verified against one real notebook (717 visible strokes); synthetic fixtures in tests |
| Scan to centre lines | Experimental | [Trace dark lines](imports.md#trace-a-scan) in PNG, JPEG or one rendered PDF page. Adjustable threshold, smoothing and sample assignment. Synthetic coverage. Original pen order is unknown. |
| Images as non-plotted references | Verified in browser | |
| G-code inspection (read-only) | Tested | |
| Local file storage, atomic writes, backup / restore with archive limits | Tested | |
| Docker image (amd64 + arm64, non-root, health check, read-only root) | Tested | Built and smoke-tested locally and in CI |
| CI on the SHA-256 repository | Tested | Custom checkout step; `actions/checkout` cannot fetch SHA-256 commits |
| Light / dark theme, English / German / Japanese UI | Verified in browser | Saved preferences apply to the whole server |

## Phase 1 — Natural handwriting engine

| Requirement | Status | Notes |
| --- | --- | --- |
| [Guided profile creation](handwriting-guide.md) | Tested | Local toolkit, schema, prompt, import, comparison, selective revision and recovery in Playwright. External generation and resemblance to real writers still need evaluation |
| Sample provenance | Tested | Declared captured, reconstructed and synthesized samples. Synthetic variants only fill gaps. No automatic verification of authorship |
| Multiple captured variants per character | Tested | Weighted choice, no repeat within a sliding window |
| Variation of letter / word spacing, baseline, size, slant | Tested | Line, word and glyph levels plus slow drift of size and slant |
| Configurable intensity, completely deterministic mode | Tested | Intensity 0–2; preset "Uniform" (`exact`) ignores the seed and always uses the same variant per context |
| Reproducible seeded variation | Tested | Variant choice is independent of the intensity |
| Context-aware glyph selection | Tested | Position in the word, captured neighbours (`context`), join fit. Samples get `context` once segmentation exists (Phase 2) |
| Cursive connections and ligatures from captured handwriting | Tested | Opt-in per text. Joins only between detected lead-out / lead-in strokes, with manual override per sample; captured ligature and word samples are used first |
| Preserve stroke direction and order | Tested | |
| Use captured pressure and timing | Tested | Kept through layout; used for playback and pressure display in the studio. Not sent to printers |
| Missing-character detection and fallback reporting | Tested | Counts and positions per character: equivalent, composed (ä, が), fallback font or missing; "Capture" shortcut in the studio |
| Live comparison of samples and generated writing | Verified in browser | Studio → Test: captured variants next to generated ones, writing playback |
| Variation never compromises legibility or plotter safety | Tested | Hard limits at any intensity, tighter for kanji and kana; no glyph collisions; finite coordinates |

## Phase 2 — Handwriting training

| Requirement | Status | Notes |
| --- | --- | --- |
| Characters, words and sentences as exercises | Tested, verified in browser | Single characters on the line or in a square cell; words and sentences split into characters (row of cells for Japanese); the whole word can be kept too |
| Training recommendations | Tested, verified in browser | "Capture next": missing, then composed, approximate-only and too-few characters; targets per character class; phrases from a document that cover what is missing |
| Assisted segmentation of words and sentences, manual correction | Tested, verified in browser | Boundaries from the ink profile and expected widths; joining strokes cut; boundaries draggable (also by keyboard); strokes reassignable by hand. Not tried on real cursive handwriting yet |
| Goodnotes import and sample assignment | Partial | [Import](imports.md) from native ink or stroked PDF lines, select a region, create a consented profile, split and correct characters. Synthetic browser tests only for new assignment, raw pressure retention and manual Goodnotes reference placement. Native text boxes and event timing remain undecoded. |
| German, English, Japanese (kana, user-defined kanji) | Tested | Latin, German, kana and kanji collections; the writer's own collections from any text |
| Japanese without capturing thousands of characters | Partial | Exercises from the document to be written, missing characters first; kana fallback font with 24 kanji; with a KanjiVG copy the user imports, its kanji as fallback (reported as such, never as handwriting). Kanji in the writer's own style from captured components: not implemented |
| Grapheme clusters, Japanese punctuation and layout | Tested | See [Japanese](#japanese) |
| Import, export, duplicate, manage profiles | Partial | Export, style duplicate and JSON import exist; profile duplicate only used on import conflicts |
| Profile quality metrics and visual comparisons | Tested | Coverage per collection, variant targets, spread of variants, duplicates, outliers; captured and generated side by side in the test view |
| Handwriting data stays local | Tested | No external requests; CSP `connect-src 'self'` |

## Phase 3 — Document and letter studio

| Requirement | Status | Notes |
| --- | --- | --- |
| Word wrapping | Tested | Within one text box |
| Pagination and multi-page text flows | Tested, verified in browser | Letter studio: the body flows across pages and areas (both halves of a 原稿用紙 sheet); breaks between lines, keeps furigana with its base; see [letters.md](letters.md) |
| Margins, alignment, paragraph spacing, line height, indentation | Tested, verified in browser | Paragraph spacing, first-line indent and justification in the editor and the letter studio |
| Letter, postcard, envelope and custom paper templates | Tested, verified in browser | 19 stationery templates (letters, postcards, envelopes, Japanese); JIS B4–B6, はがき and envelope sizes; postal boxes and stamp areas approximate |
| Ruled, dotted and grid writing guides | Tested, verified in browser | Backgrounds and template guides (boxes, rules, manuscript squares) are visual only; text keeps to a template's rules or squares; guides plot only after an explicit action |
| Reusable document templates | Tested, verified in browser | Save any document as a template; new documents copy its pages, guides, pens and letter settings |
| PDF to editable text and Letter Studio | Tested | Selectable text in page order, approximate lines and vertical columns, choice of handwriting profile. [Import limits](architecture.md#pdf-import) include complex layouts, scans and hidden text. |
| PDF background import (reference-only or plottable) | Tested, verified in browser | pdf.js in the browser. Each page as a reference picture (never plotted), as plottable lines at true size, or both, on a locked layer at the bottom: under the current page, as new pages or as a new document. Text, pictures and gradients are not turned into lines, and the dialog says how many; clips are ignored (reported). Hidden PDF layers are left out. Japanese text with fonts that are not embedded is drawn with bundled character maps. Tested with synthetic PDFs, not yet with real-world files |
| Signature library with privacy safeguards | Tested, verified in browser | Drawn on a pad (pen pressure, pen over touch) or taken from editor ink. Consent is recorded and someone else's signature needs a per-document confirmation. Placed copies are marked, exports warn, deleting removes the file at once. Insert in the editor, or after the last line of a letter |
| Print-ready previews with accurate dimensions | Tested, verified in browser | Vector PDF at true size with exactly the plotted lines (same paths as SVG and G-code); letter studio page previews |
| Batch document and page export | Tested, verified in browser | All pages of a document: one PDF, or a ZIP with one SVG, dry-run or G-code file per page; calibration and safety checks per page, nothing exported if one page fails |
| Backgrounds and guides never plotted unintentionally | Tested | Images are `plot: false`; guides are not geometry |
| Paste a letter → profile → layout → multi-page plot | Verified in browser | Letter studio → document → editor and Plot Studio; not yet plotted on paper |

## Japanese

Japanese is developed across the phases; this section collects its status. Japanese
fallback glyphs come from the Hershey fonts: all kana and 24 kanji, so most kanji
need the writer's own samples.

| Requirement | Status | Notes |
| --- | --- | --- |
| Hiragana, katakana, small kana, dakuten and handakuten | Tested, verified in browser | Captured in a square cell that keeps their place; layout and composition (か + ゛ → が) |
| Kanji (Jōyō, Jinmeiyō, user-defined) | Tested | Collections from Unicode Unihan 18 (Jōyō, Jinmeiyō) and your own; any kanji can be captured and laid out |
| Japanese punctuation, iteration marks, ー, full-width forms | Tested | Full-width and ASCII forms stand in for each other and are reported |
| Line breaking (kinsoku), hanging 、。 | Tested | Latin words inside Japanese stay whole |
| Vertical writing (縦書き), columns right to left | Tested, verified in browser | Orientation after Unicode UAX #50: upright, sideways, moved (、。, small kana) or turned (brackets, ー, …) |
| Tate-chū-yoko (縦中横) | Tested | Numbers of one or two digits and !? marks in vertical text |
| Furigana | Tested, verified in browser | Aozora notation 漢字《かんじ》 and ｜base《reading》; horizontal and vertical; one reading per kanji (mono-ruby) by marking each: 東《とう》京《きょう》 |
| Mixed Japanese and Latin in one text | Tested | |
| Fallback glyphs with reporting | Tested | Hershey Japanese: kana, 。、ー and 24 kanji; small kana scaled from full-size kana; reported as fallback, never as handwriting |
| Natural variation without distorting complex kanji | Tested | Tighter limits for cells, damped by stroke count |
| Missing kanji and kana | Tested | Reported, and kept as an empty space to write in by hand |
| Punctuation spacing (約物の詰め) | Tested | Adjacent marks (。」, 」「, 「『, 」・, ・「) give up the doubled half-cell blank (JLREQ 3.1.4), never closer than the ink of handwritten marks allows; horizontal and vertical, not on manuscript paper. Not implemented: half-width brackets at line start and line end |
| Ruby positioning refinements (overhang, mono-ruby) | Tested | A longer reading overhangs adjacent kana by up to one reading character before the base is spaced out (1:2:1 over several kanji); the room comes back at line edges. A shorter reading is spread 1:2:1 over its base. Not implemented: jukugo-ruby (熟語ルビ) |
| Kana and kanji exercises, collections by grade, Jōyō | Tested, verified in browser | Grades 1–6 from MEXT (2017), the other Jōyō kanji, Jinmeiyō; exercises from any document |
| JLPT groupings | Blocked | The community lists (tanos.co.uk, CC BY) could not be reached to confirm their licence version; paste a list into your own collection meanwhile |
| KanjiVG import (local copy only) | Tested, verified in browser | Settings → Kanji from KanjiVG: reads `kanjivg-*.xml`, `.xml.gz`, single SVGs or the SVG zip in the browser (size limits, variants such as `-Kaisho` left out), stores only the stroke paths on the server, included in backups. Fallback glyphs for kanji and kana, before the bundled Japanese font; numbered stroke-order hints while capturing. Never bundled or downloaded by InkPlot. Tested with synthetic files in KanjiVG's format; not yet tried with a real KanjiVG release |
| Genkō yōshi, hagaki, nengajō, envelopes, JIS paper sizes | Tested, verified in browser | 原稿用紙 (one character per square), はがき both sides, 年賀状 with the Reiwa date, 便箋, 長形3号/4号; JIS B sizes |
| Japanese user interface and documentation | Tested, verified in browser | 日本語 in Settings, detected from the browser until server settings are saved; installed Japanese fonts and strict line breaking; Japanese glyph forms for kanji in other interface languages; [user guide](ja/README.md). The other docs are English |
| IME input without shortcut conflicts | Tested | Enter and Escape that confirm or cancel a conversion never act, submit or close a dialog; editor shortcuts ignore text fields. Checked in the browser with simulated composition events (Chrome and Safari behaviour), not yet typed with a real IME |

## Phase 4 — iPad and Apple Pencil

| Requirement | Status | Notes |
| --- | --- | --- |
| Desktop, tablet and mobile layouts | Verified in browser | Desktop, 768 px tablet and 375 px phone: no page scrolls sideways; card columns stack on phones |
| Stylus input through Pointer Events | Implemented | Capture pad, editor pen, signature pad. Simulated pen events only; not tried with a real stylus |
| Pressure, timing and tilt | Tested | Tilt from `tiltX`/`tiltY` or altitude and azimuth, stored per point when the browser reports it ([tablet.md](tablet.md)); not used by the generator yet. Not tried with a real pen |
| Distinguish stylus from touch | Tested | Settings → Touch and pen, per device: fingers draw until a pen is used (default), never, or always |
| Palm rejection | Tested | All three writing surfaces: touches during a pen stroke are ignored; a finger stroke in progress is dropped when the pen lands. Simulated events only |
| Pinch-to-zoom and panning | Verified in browser | Mouse emulation only |
| Installable PWA | Verified in browser | Manifest, PNG and maskable icons (`npm run brand`), service worker that keeps the app and never API answers. Chromium on macOS: worker active, app opens with the server stopped. Needs HTTPS or localhost. Not tried on iPad |
| Offline editing and capture with sync and conflict handling | Tested | Copies in IndexedDB, waiting changes, sync on reconnect; ETag/If-Match on the server (412 on conflict). Conflicts keep both versions (profiles are joined). Unit and server tests; verified in browser with a stopped server and with a second origin as the other device. Per-device off switch |
| Documented browser limitations | Implemented | [tablet.md](tablet.md): what web pages cannot get from Apple Pencil, HTTPS for offline use, conflict rules |

## Phase 5 — Advanced plotting

| Requirement | Status | Notes |
| --- | --- | --- |
| Travel optimisation that keeps handwriting order | Tested | |
| Configurable writing and travel speeds | Tested | Per printer profile |
| Multiple printer, pen and paper profiles | Tested, verified in browser | Printer profiles; saved pens (kept with the settings, added to any document); paper types: thickness raises both pen heights by the difference to the calibration paper (never lowers them), optional highest drawing speed. Not tried on a printer |
| Calibration test patterns | Verified in browser | One combined test page |
| Plot duration estimates | Tested | Acceleration, junction-deviation cornering and look-ahead, from the printer profile (`plot/motion.ts`); pen changes and USB transfer limits are not counted. Not compared with a stopwatch on a real printer yet |
| Physical pen selection | Tested | Single by default, original pens, custom mapping and exclusions before optimization |
| Reachable pen area | Tested | Bed and offset overlay, travel and park checks, guarded arrows and file validation. Holder clearance needs a physical check |
| Temporary paper alignment | Tested | Manual two or four corners, saved browser guides, rigid fit and raised boundary preview. Physical alignment unverified |
| Guided calibration in four stages | Tested | Resume from saved checks, confirm homing, capture live measurements and confirm a pen-free move to bed centre, select raised pen targets by touch or drag and fine-tune with bounded setup moves before full calibration, review one test sheet and play diagrams. Motion tested with simulated Moonraker |
| Height guide and small jogs | Tested | Single-step directional pad, thickness presets, pen dot and raised nozzle inspection, optional bounded compensation for compliant holders. Automated math and simulated motion checks. Contact must be observed |
| Manual pen changes for multi-colour documents | Tested | Pause with a message; in multi-page files the pen carries over from sheet to sheet |
| Multi-page plotting queues | Verified in browser | One G-code file for several pages: the head parks and the printer waits for each new sheet (profile's **New sheet** G-code), or one file per page as a ZIP ([plotting.md](plotting.md)). Not yet run on a printer; whether the X1's stock display resumes from `M0` is unverified |
| Safe interruption and recovery | Verified in browser | Continue an interrupted plot from any stroke, picked on the preview; every stroke is numbered in the G-code. With a printer connection: pause, resume and stop from Plot Studio, and continue from the stroke the printer was reading. Checked against a simulated OctoPrint only; [plotting.md](plotting.md) explains what stopping can do on a real printer |
| OctoPrint and Moonraker integrations (off by default) | Tested | Off unless `INKPLOT_PRINTER_HOSTS` lists hosts. Upload, start after a checklist, pause, resume, stop and status with the stroke being read ([printer-connections.md](printer-connections.md)). Server tests against simulated OctoPrint and Moonraker servers; checked by hand in the browser against a simulated OctoPrint that pauses at `M0` like OctoPrint's defaults. Physical job control unverified |
| Per-profile connection switch | Tested | Keep the endpoint and server-side key while disabled. The server allowlist still applies |
| Klipper dashboard and manual motion | Tested | Read-only status and WebSocket subscription checked live. Simulated reconnect, heater, one-time homing, jog, native Klipper job aliases, job ownership and file integrity tests. Physical movement, pauses and pen changes still require manual validation |
| Webcam monitoring | Partial | Opt-in same-origin MJPEG and JPEG snapshots. No external camera proxy or WebRTC. Real camera testing outstanding |
| Strict G-code validation, calibration requirement, bounds checks | Tested | Files sent to a printer are checked again on the server (`gcode/check.ts`) |

## Phase 6 — Production readiness

| Requirement | Status | Notes |
| --- | --- | --- |
| Optional authentication; reverse-proxy authentication docs | Tested, verified in browser | One password (`INKPLOT_PASSWORD` or `INKPLOT_PASSWORD_FILE`); login page, a login dialog when a session ends while the app is open, log out (removes this device's copies) and log out everywhere. Caddy and nginx examples in [security.md](security.md); those were not run here |
| Secure session handling | Tested | Random 256-bit tokens, stored hashed; `HttpOnly`, `SameSite=Strict`, `Secure` over HTTPS; 30 days; ended by logout, logout everywhere or a new password; failed logins limited per address and in total; `X-Forwarded-*` believed only from `INKPLOT_TRUST_PROXY` |
| Automated backups, restore validation | Tested, verified in browser | Daily or weekly backups to the backup folder (`INKPLOT_BACKUP_DIR`), only when something changed, newest N kept; list, download, delete and restore them in Settings. Archives carry a SHA-256 of their contents, and damaged ones are refused. A restore first shows what the backup holds and what it would change, then writes only what differs and keeps replaced versions in the version history |
| Document revision history and recovery | Tested, verified in browser | Versions of documents, templates, handwriting profiles and printers kept on the server (at most one per 10 minutes, thinned by age), restorable from the editor and the handwriting studio with a preview; keep a version on request; delete a history. Deleted items go to a trash folder (no restore view for it yet) |
| Playwright end-to-end tests | Tested | [Browser workflows](testing.md), including delayed profile loading, region selection, sample reuse, training from horizontal Japanese letters, vertical letters and calibration-page printer selection |
| Desktop and tablet viewport regression tests | Tested | Chromium desktop and phone, WebKit tablet in both orientations, including dialogs |
| Dependabot or Renovate | Tested | Weekly Dependabot. Hosted update jobs succeeded for npm, GitHub Actions and Docker on the private SHA-256 repository |
| Import limits and API privacy | Tested | [Regex review](security.md#review-notes-for-020), stored ZIP sizes and no-store API responses |
| CodeQL or equivalent scanning | Tested | ESLint security rules on application and core code, npm audit in CI. No CodeQL subscription required |
| Accessibility and keyboard navigation | Partial | axe, contrast, named groups, keyboard layer and object selection, F2 rename, dialog dismissal. Screen reader and physical touch testing outstanding |
| Complete German, English and Japanese translations | Tested, verified in browser | Every message in all three languages, safety checks included; a test checks completeness and placeholders. Technical details (server validation paths, importer details) stay in English |
| Installation, configuration, troubleshooting, calibration docs | Implemented | [Docker](../README.md#quick-start) and [TrueNAS Community Edition](truenas.md), security and [first physical test](printer-calibration.md#first-physical-test) guides. TrueNAS steps not run on a NAS |
| Branding and synthetic screenshots | Tested | [SVG brand](brand.md), [reproducible browser captures](testing.md#screenshots) in light, dark and Japanese views |
| Semantic versioning and changelog | Tested | [0.2.0 development version](../CHANGELOG.md). CI checks workspace and lockfile consistency |
| Scanners and Actions work with SHA-256 objects | Tested | Manual Git SHA-256 checkout, file-based security lint, npm audit and hosted dependency updates passed on 4641344 |
