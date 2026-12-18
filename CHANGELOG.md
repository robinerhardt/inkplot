# Changelog

InkPlot follows [Semantic Versioning](https://semver.org/). All workspaces share one
version. During 0.x, bump the minor version for new functionality or breaking changes
and the patch version for compatible fixes. Call out breaking changes and migrations
here. Document, backup and handwriting formats have independent schema versions.

## 0.2.0 (unreleased)

- Hardened XML, SVG, ZIP and G-code parsing, prevented HTTP caching of private API
  data and extended the Docker smoke test to ARM64. Updated Playwright to 1.66.1.

- Added Chromium and WebKit workflows, viewport checks, axe audits, static security
  checks, dependency updates and version consistency checks.
- Improved keyboard access to layer and object selection, control names, headings and
  light and dark theme contrast. Use F2 on a layer name to rename it.
- Removed registry publication from CI. The About screen reads the package version.
- Fixed first-use language selection for Japanese and German browsers. Saved server
  preferences still apply across devices.
- Added reproducible light, dark and Japanese screenshots with synthetic writing.
- Existing data formats and calibration requirements are unchanged.

## 0.1.0 (development baseline)

- Added the local editor, handwriting and letter studios, Japanese layout, imports,
  simulation, export and optional printer connections.
- Added offline editing, optional login, version history and checked backup restores.
