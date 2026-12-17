# Third-party notices

InkPlot is licensed under the **GNU Affero General Public License v3.0 only**
(`AGPL-3.0-only`, see [LICENSE](LICENSE)). This file records where every piece of
third-party code, data, font, model or asset in InkPlot comes from, under which license
it is used, and why that license is compatible with AGPL-3.0-only. Original copyright
notices and license texts are preserved: bundled data keeps its notice in this
repository, and npm packages keep theirs in their own `LICENSE` files, which are
shipped unchanged in `node_modules` and in the Docker image.

When you add anything third-party, add an entry here **in the same change**. Never add
code, data or model weights without a license; "no license" means all rights reserved.

This is an engineering record, not legal advice.

## Summary

| Component | Kind | How it is used | License | Compatible with AGPL-3.0-only |
| --- | --- | --- | --- | --- |
| Hershey fonts (`futural`, `scripts`, `japanese`) | font data | converted and bundled in `packages/core/src/fonts/data/` | Hershey/Usenet distribution notice (permissive, attribution) | Yes, see below |
| parser-for-goodnotes wiki (Kaih1825) | documentation | read as format description only, **no code copied** | MIT | n/a (nothing copied); credited |
| React, React DOM, scheduler | npm runtime | web UI | MIT | Yes |
| lucide-react | npm runtime | icons in the web UI | ISC | Yes |
| fflate | npm runtime | ZIP reading/writing (Goodnotes, backups) | MIT | Yes |
| Fastify, @fastify/static and their dependencies | npm runtime | local HTTP server | MIT, ISC, BSD-3-Clause, BlueOak-1.0.0 | Yes |
| TypeScript | npm dev | compiler | Apache-2.0 | Yes (build tool, not distributed in output) |
| Vite, Vitest, ESLint, typescript-eslint, esbuild, Rollup | npm dev | build and test | MIT | Yes (build tools) |
| caniuse-lite | npm dev (transitive) | browser data for build tooling | CC-BY-4.0 | Yes (build-time data, not shipped) |

No machine-learning models, model weights, raster images, sound or third-party
handwriting samples are included.

## Hershey fonts

- **Files:** `tools/hershey/futural.jhf`, `tools/hershey/scripts.jhf`,
  `tools/hershey/japanese.jhf` (source data), `tools/hershey/hershey.txt` (original
  notice, unchanged), converted by `tools/hershey/convert.mjs` into
  `packages/core/src/fonts/data/hersheySans.ts`, `hersheyScript.ts` and
  `hersheyJapanese.ts`. The German umlauts and ß, and the small kana, are composed by
  InkPlot code from the Hershey base glyphs.
- **Source:** the Usenet distribution of the Hershey fonts. `japanese.jhf` is taken
  unchanged from the hershey-fonts 0.1 source package by Kamal Mostafa (Debian
  `hershey-fonts-data`, SHA-256 `9935d0c696fb16d02c8929ccfe98ba3045fbd9416855a09aafbb3b98a58f0039`), whose `futural.jhf` and
  `hershey.txt` are byte-identical to the copies above. That package's C library is
  GPL-2.0-or-later; InkPlot uses none of it. The Japanese file carries no character
  codes, so InkPlot identified its 173 glyphs by their shapes (see
  `tools/hershey/convert.mjs`).
- **Terms:** use for any purpose, commercial or otherwise, provided that the
  acknowledgements below are distributed with the font data, and that the data is not
  redistributed in the U.S. NTIS format.
- **Required acknowledgements:**
  - The Hershey Fonts were originally created by Dr. A. V. Hershey while working at the
    U. S. National Bureau of Standards.
  - The format of the Font data in this distribution was originally created by
    James Hurt, Cognition, Inc., 900 Technology Park Drive, Billerica, MA 01821.
- **Compatibility:** the terms are permissive. The only condition beyond attribution
  concerns the NTIS file format, which InkPlot does not use. The same data is
  redistributed in GPL software such as GNU plotutils. The converted data in InkPlot is
  not distributed in the NTIS format.

## Goodnotes format documentation

The structure overview in the MIT-licensed
[parser-for-goodnotes](https://github.com/Kaih1825/parser-for-goodnotes) wiki
(© Kaih1825) guided InkPlot's own, independently written decoder (see
[docs/goodnotes-format.md](docs/goodnotes-format.md)). No code was copied, and every
verified field was re-derived from real documents. Goodnotes is a trademark of
Goodnotes Limited; InkPlot is not affiliated with it.

## Projects studied but not used

These were studied for ideas only (see [docs/research.md](docs/research.md)). **No code,
data or assets from them are included.**

| Project | License | Could code be reused under AGPL-3.0-only? |
| --- | --- | --- |
| VHS (utrost) | AGPL-3.0 | Yes, with notices, if ever needed |
| handwriting-helper | AGPL-3.0 | Yes, with notices, if ever needed |
| goodparse | GPL-3.0 (repository and LICENSE file; the PyPI metadata says MIT) | Yes, via GPLv3 §13, with notices |
| penclone, Penstroke, vpype, parser-for-goodnotes | MIT | Yes, with notices |
| Kurvengefahr | GPL-2.0-only | **No**: GPL-2.0-only cannot be combined with GPLv3-family licenses |
| slothitude/plotter | no license | **No** (all rights reserved) |
| sjvasquez/handwriting-synthesis (Graves model weights) | no license | **No** (all rights reserved) |
| calligrapher.ai model | no public license | **No** |

## npm dependencies

Exact versions are pinned in `package-lock.json`. To reproduce the audit, run:

```bash
npm ls --omit=dev --all --json
```

and read each package's `license` field. At the last audit (2026-12-17) the 77
production packages were all MIT, ISC, BSD-3-Clause or BlueOak-1.0.0. All of these are
permissive and compatible with AGPL-3.0-only. Each package's own license file and
copyright notice stays with it in `node_modules`.

## Your data is not covered by InkPlot's license

The AGPL applies to InkPlot's source code. It does **not** apply to what you create or
process with InkPlot:

- your documents, imported files (PDF, SVG, Goodnotes, images, text),
- your handwriting profiles, styles and samples,
- printer profiles and settings,
- generated output such as SVG, PDF and G-code.

These belong to you, or to whoever holds the rights in the material you imported. The
InkPlot authors claim no rights in them, and using InkPlot does not license them under
the AGPL. The only third-party material InkPlot itself may place into generated output
is Hershey glyph geometry when you choose a Hershey font; its terms are the permissive
ones above.

Synthetic test fixtures written for this repository (for example
`packages/core/test/helpers/goodnotes-fixture.ts`) are part of InkPlot and are covered
by its license. Personal handwriting, documents and samples are never committed (see
`.gitignore`).
