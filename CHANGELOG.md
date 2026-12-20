# Changelog

InkPlot follows [Semantic Versioning](https://semver.org/). All workspaces share one
version. During 0.x, bump the minor version for new functionality or breaking changes
and the patch version for compatible fixes. Call out breaking changes and migrations
here. Document, backup and handwriting formats have independent schema versions.

## 0.2.0 (unreleased)

- Show the usable pen area, nozzle and tip on the bed. Account for pen offset in movement, alignment, parking and G-code checks. Untouched travel defaults follow edits to bed size before calibration.

- Mark printer actions, use one-tap directional arrows and keep a single confirmation for homing. Add paper thickness presets, a measured test dot, a brief nozzle check and visible pen travel limits.
- Support manual pause, resume and cancel on InkPlot jobs when Klipper exposes all three verified native aliases. Keep automatic pauses blocked with custom macros.

- Add a confirmed move to bed centre before pen insertion and a touch or mouse target picker with pen offset correction for paper alignment.

- Add confirmed setup jogs for pen insertion, contact, lift and paper positioning without granting plot access.

- Guide holder mounting, pen insertion, contact and lift separately. Capture live measurements during first setup while keeping movement gated by saved calibration.

- Guide first-time printer setup through four stages with animated illustrations, confirmed homing, live measurements and one shared test sheet.

- Enable or disable printer connections per profile while keeping the saved address and key.

- Guide writers through a local toolkit for optional external AI assistance. Review sample origins and missing letters, test new text and restore prior revisions after targeted corrections.
- Keep word samples at word boundaries, avoid joining punctuation and prefer measured paths over synthesized alternatives.
- Open documents by URL, return to the library after saving and keep advanced letter settings folded.
- Choose physical pens independently of document colours. Fit a temporary paper position, preview its boundary and record rigid or spring-holder contact measurements.

- Add a Klipper dashboard with Moonraker subscriptions, optional webcam snapshots, guarded manual movement and Z measurements. Use fixed Klipper output, verify uploaded files before start and block incompatible pause macros. Re-enter the API key after changing connection type or address.

- Keep newly saved profiles visible when an earlier profile list finishes loading late.
- Trace dark lines in a scan locally, compare the result and use it as approximate ink or a profile sample. Start an import from the Capture tab to reuse the current style.
- Select a word or line from native ink or PDF strokes and correct character boundaries before training a profile. Preserve available Goodnotes pressure arrays and manually place supported reference attachments (synthetic tests).
- Import selected PDF pages as editable lines or a Letter Studio draft in a chosen handwriting style. Combine text with reference images and vector drawings.

- Hardened XML, SVG, ZIP and G-code parsing, prevented HTTP caching of private API
  data and extended the Docker smoke test to ARM64. Updated Playwright to 1.66.1.
- Improved first-use hints and sample management in all three languages. Capture now ignores stale document responses. Calibration pages retain the saved printer and Plot Studio clears stale export permissions on selection changes.
- Added Chromium and WebKit workflows, viewport checks, axe audits, static security
  checks, dependency updates and version consistency checks.
- Improved keyboard access to layer and object selection, control names, headings and
  light and dark theme contrast. Use F2 on a layer name to rename it.
- Removed registry publication from CI. The About screen reads the package version.
- Fixed first-use language selection for Japanese and German browsers. Saved server
  preferences still apply across devices.
- Added a bilingual Mount Fuji postcard, a handwriting comparison and a brighter dark wordmark. Screenshots use reproducible synthetic data.
- Added a TrueNAS Compose example and a staged Sidewinder X1 test checklist.
- Existing data formats and calibration requirements are unchanged.

## 0.1.0 (development baseline)

- Added the local editor, handwriting and letter studios, Japanese layout, imports,
  simulation, export and optional printer connections.
- Added offline editing, optional login, version history and checked backup restores.
