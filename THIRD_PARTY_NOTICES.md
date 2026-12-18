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
| Unicode Unihan database (`kJoyoKanji`, `kJinmeiyoKanji`) | character data | extracted to `tools/kanji/`, converted into `packages/core/src/handwriting/data/kanji.ts` | Unicode License v3 (Unicode-3.0, permissive, notice required) | Yes, see below |
| MEXT 学年別漢字配当表 (kanji by school grade) | list of facts from a government notice | `tools/kanji/mext-grades.txt`, converted into the same file | not protected by copyright (Japanese Copyright Act, Art. 13) | Yes, see below |
| parser-for-goodnotes wiki (Kaih1825) | documentation | read as format description only, **no code copied** | MIT | n/a (nothing copied); credited |
| [ws](https://github.com/websockets/ws) and @types/ws | npm runtime and development | server-side Moonraker subscriptions and type declarations | MIT | Yes |
| React, React DOM, scheduler | npm runtime | web UI | MIT | Yes |
| lucide-react | npm runtime | icons in the web UI | ISC | Yes |
| fflate | npm runtime | ZIP reading/writing (Goodnotes, backups), PDF compression | MIT | Yes |
| pdf.js (`pdfjs-dist`, legacy build) | npm runtime | PDF import in the browser (page pictures, drawing operations); loaded only when a PDF is opened | Apache-2.0 | Yes (Apache-2.0 is compatible with the GPLv3 family) |
| core-js | polyfills inside pdf.js's legacy build | as part of pdf.js | MIT | Yes |
| Adobe CMap resources (shipped with pdf.js) | character-map data | served under `pdfjs/cmaps/` so that CJK text in PDFs can be drawn | BSD-3-Clause | Yes |
| OpenJPEG and PDFium JBIG2 decoders (JavaScript builds shipped with pdf.js) | image decoders | served under `pdfjs/wasm/` for JPEG 2000 and JBIG2 pictures in PDFs | BSD-2-Clause (OpenJPEG), BSD-3-Clause (PDFium); Mozilla's wrappers BSD-2-Clause and Apache-2.0 | Yes |
| @napi-rs/canvas | optional npm dependency of pdf.js | used by pdf.js under Node.js only (tests), and by `npm run brand` to draw InkPlot's own PNG app icons; not in the web build or the container image | MIT | Yes |
| Fastify, @fastify/static and their dependencies | npm runtime | local HTTP server | MIT, ISC, BSD-3-Clause, BlueOak-1.0.0 | Yes |
| @playwright/test, playwright, playwright-core | npm dev | browser tests and synthetic screenshots | Apache-2.0 | Yes (test tools) |
| @axe-core/playwright, axe-core | npm dev | accessibility tests | MPL-2.0 | Yes (unmodified test tools, excluded from app) |
| eslint-plugin-security | npm dev | static analysis | Apache-2.0 | Yes (build tool) |
| safe-regex, regexp-tree | npm dev (transitive) | regular expression checks | MIT | Yes (build tools) |
| TypeScript | npm dev | compiler | Apache-2.0 | Yes (build tool, not distributed in output) |
| Vite, Vitest, ESLint, typescript-eslint, esbuild, Rollup | npm dev | build and test | MIT | Yes (build tools) |
| caniuse-lite | npm dev (transitive) | browser data for build tooling | CC-BY-4.0 | Yes (build-time data, not shipped) |
| KanjiVG | stroke data | **not included**: users may import a copy they downloaded themselves (see below) | CC BY-SA 3.0 | Not bundled, so not a question for InkPlot's license |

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

## KanjiVG (imported by users, not included)

[KanjiVG](https://kanjivg.tagaini.net) by Ulrich Apel describes the strokes of kanji and
kana in writing order. It is licensed under Creative Commons Attribution-Share Alike 3.0.
InkPlot contains no KanjiVG data and never downloads it. In Settings, users can import a
copy they downloaded themselves; InkPlot reads it in the browser and stores the stroke
paths on the user's own server (`kanjivg.json` in the data folder, included in backups).
The tests use synthetic files in KanjiVG's format with made-up coordinates.

Settings shows the attribution and the license next to the import. Its terms apply to
the imported data and, as far as they reach, to work that contains its glyphs; InkPlot
leaves that judgement to the user and says so.

## Kanji lists

The training collections (kanji by school grade, the Jōyō and Jinmeiyō lists) are
generated by `tools/kanji/build.mjs` into `packages/core/src/handwriting/data/kanji.ts`.
The script refuses data that does not have the published sizes (2,136 Jōyō kanji; 80,
160, 200, 202, 193 and 191 kanji in grades 1 to 6, all of them Jōyō kanji).

- **Unicode Unihan 18.0.0.** `tools/kanji/unihan-japanese.txt` holds the
  `kJoyoKanji` and `kJinmeiyoKanji` lines of `Unihan_OtherMappings.txt`, unchanged
  (from <https://www.unicode.org/Public/UCD/latest/ucd/Unihan.zip>). The data is under
  the Unicode License v3, which is permissive. Its text is in
  `tools/kanji/unicode-license.txt` and below.
- **MEXT school grades.** `tools/kanji/mext-grades.txt` lists the 1,026 kyōiku kanji by
  grade, as in the 学年別漢字配当表 of the Course of Study for Elementary Schools
  (小学校学習指導要領, notice of the Ministry of Education, March 2017, in force
  since 2020). InkPlot read the grade numbers that the ministry prints beside each
  kanji in its 音訓の小・中・高等学校段階別割り振り表 (March 2017,
  <https://www.mext.go.jp/a_menu/shotou/new-cs/__icsFiles/afieldfile/2017/05/15/1385768.pdf>).
  Notices of Japanese state organs are not protected by copyright (Copyright Act,
  Article 13), and which kanji a grade learns is a fact.
- **Not included: JLPT levels.** The plan was to add the community JLPT kanji lists of
  tanos.co.uk (Creative Commons Attribution). The site could not be reached on
  2026-12-17, so the licence version could not be confirmed and the lists are not
  included. Writers can paste any list into a collection of their own.

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```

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

and check the corresponding entries in `package-lock.json`. At the last audit (2026-12-18) every installed
production package was MIT, ISC, BSD-3-Clause, BlueOak-1.0.0 or Apache-2.0 (pdf.js). All
of these are permissive and compatible with AGPL-3.0-only. Each package's own license
file and copyright notice stays with it in `node_modules`. The pdf.js data that the web
build copies to `pdfjs/` keeps its license files next to it (`pdfjs/cmaps/LICENSE`,
`pdfjs/wasm/LICENSE_*`).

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
