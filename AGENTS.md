# Notes for AI coding agents and contributors

These rules apply to anyone, human or AI, changing this repository.

## Non-negotiables

1. **Never commit personal data.** No real Goodnotes notebooks, PDFs, scans,
   handwriting profiles or samples, printer data, `.env` files, local launch settings or credentials. Tests use
   synthetic fixtures generated in code (`packages/core/test/helpers`). If you need a real
   file to investigate something, keep it outside the repository.
2. **Never fake functionality.** No placeholder buttons, no "coming soon" actions that
   pretend to work, no claims in docs that aren't backed by code. Update
   [docs/roadmap.md](docs/roadmap.md) with every feature change, using its status labels.
3. **Machine safety.** Never generate heating, extrusion or homing commands by default.
   Never send anything to a printer without an explicit user action. Never weaken the
   calibration gating or the safety checks in `packages/core/src/printer/safety.ts`.
4. **Preview equals plot.** The editor preview, Plot Studio and every exporter must use
   the same pipeline: `collectPlotPaths` → `optimizePaths` → `buildProgram` → export /
   `simulate`. Don't add a second geometry path for display.
5. **Licensing.** InkPlot is AGPL-3.0-only. Every source file starts with an SPDX
   header (`npm run check:spdx`). Only add dependencies with AGPL-compatible licences, and
   record new third-party code, fonts or data in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
   Do not copy code from projects whose licence is incompatible or unknown (see that file).
6. **No telemetry** and no runtime network access to third parties.
7. **Goodnotes claims.** Only describe Goodnotes features as working after they have
   been verified against real documents; record findings in
   [docs/goodnotes-format.md](docs/goodnotes-format.md).

## Layout

| Path | What |
| --- | --- |
| `packages/core` | Isomorphic TypeScript: document model, geometry, fonts, handwriting, importers, plot pipeline, G-code. No DOM or Node APIs beyond `TextDecoder` / `structuredClone`. |
| `apps/server` | Fastify server: storage, backup / restore, static web app. |
| `apps/web` | React + Vite UI. Talks to the server over `/api`. |
| `tools/` | Maintenance scripts (Hershey font conversion, SPDX checks). |
| `docs/` | Research, architecture, formats, calibration, security, roadmap. |

## Conventions

- Units are millimetres; page origin top-left, Y down; matrices `[a, b, c, d, e, f]`.
- Core imports use `.js` extensions (NodeNext). `@inkplot/core` resolves to the
  TypeScript source in tests and in Vite.
- Web state is immutable. Recipes passed to the editor's `change()` must be pure (React
  StrictMode runs them twice), so generate ids *outside* the recipe.
- UI strings go through `i18n.ts` in English, German **and** Japanese (Japanese has no
  `_one` singular forms). Messages from `packages/core` that users see carry a key and
  parameters (like `SafetyIssue.key`) so the app can translate them.
- Before you finish: `npm run check` (lint, typecheck, tests, build, SPDX). For UI
  changes, run `npm run test:e2e` and try the change in a browser. Keep CI checkout compatible with Git SHA-256.
