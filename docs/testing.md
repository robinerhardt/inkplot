# Testing InkPlot

Use Node.js 24 and run these commands from the repository root.

```sh
npm ci --ignore-scripts
npm run check
npx playwright install --with-deps chromium webkit
npm run test:e2e
```

The check runs ESLint (including security rules), TypeScript, Vitest, production
builds, SPDX and version checks. Run it before each commit. After a UI edit, rebuild
before Playwright. To isolate one failure, use e.g.
`npm run test:e2e -- --project=tablet --grep 'kana'`.

Playwright starts the built server on 127.0.0.1 with separate temporary storage on
28797 (synthetic profiles, postcard and uncalibrated printer), 28798 (shared settings
and backup restore) and 28799 (random test password). An occupied port stops the run.
No existing data directory, printer host or live printer is needed. Normal shutdown
removes these directories. Never seed a personal server or commit browser artifacts.
Traces may contain the disposable session or test password. CI retains a failed
browser report for five days.

Chromium and WebKit cover editing, history, Japanese capture, fallback, vertical
letters and SVG downloads. The import suite creates synthetic PDF pages,
notebooks and scans at runtime. It checks Unicode, layer separation, document
dimensions, region selection, profile reuse and corrected boundaries. Chromium
also prints a German PDF with an embedded font and tests the narrow import dialog. Network emulation is Chromium-only. The layout tests
also run on a portrait tablet and phone. They attach screenshots and check viewport
bounds, non-scrollable clipping, dialog containment and hit targets. axe checks
include WCAG 2.2 AA target size. Device presets emulate browser viewports and input,
not an actual Pencil, printer or IME. Check screen readers, keyboard-only use,
high zoom and real touch devices separately before claiming accessibility conformance.

## CI and security

The CI jobs clone into a fresh SHA-256 repository, verify the event commit, then run
local tools on the files. The check job runs static analysis and fails on high or
critical npm advisories. Regex heuristics emit review warnings, including on bounded
date patterns. Dynamic filesystem and object access need manual review and tests.
No source upload to a scanning service or Code Security subscription is required.
Dependabot is configured for weekly npm, Docker and Actions updates. Its hosted
updater is separate from the workflow. A green check alone cannot verify updater
support for SHA-256. See the [roadmap](roadmap.md) for verification status.

The image job waits for both checks. It builds linux/amd64 and linux/arm64 without
publishing, then starts each architecture with a read-only root and checks its user,
health endpoint and web UI. ARM64 runs under QEMU on the AMD64 runner.

## Guided setup

`e2e/guides.spec.ts` downloads and inspects a local toolkit, imports synthetic
JSON, renders a test plot and restores a version after a correction. Printer
tests use synthetic profiles, manual measurements and simulated endpoints.
They cannot establish handwriting resemblance, physical clearance or ink flow.

## Screenshots

After installing Chromium, run `npm run demo:screenshots` from the checkout. This
rebuilds the production app and writes real browser captures to `docs/assets/`.
The screenshot project reuses the synthetic Playwright seed and temporary servers,
including the Hershey-derived profile from `tools/demo/synthetic-profile.mjs`.
It creates a postcard from editor objects and enters the letters through the UI.
The letters use Uniform variation to ignore the random seed. Small rasterization
differences can occur between captures, so these images are not pixel baselines.
The postcard uses synthetic Latin and kana samples from Hershey Script and
Hershey Japanese. The comparison captures the actual Plot Studio canvas area with
travel moves hidden. The vertical Japanese letter includes additional characters
to demonstrate the fallback warning.
Use an installed Japanese system font. Font rendering varies by OS.

For manual exploration only, `npm run demo:seed` writes the synthetic profile to a
running local development server at port 8787. It replaces that demo ID. Use a
disposable server without personal files. Screenshot generation needs no manual seed.
