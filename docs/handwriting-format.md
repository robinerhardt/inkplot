# Handwriting profile format (`inkplot-profile`, version 1)

## Why a new format

| Existing format | Why it does not fit on its own |
|---|---|
| TTF/OTF outline fonts | Closed outlines rather than pen trajectories; one shape per code point. Variants need OpenType `rand`/`calt` tricks or several fonts. No stroke order, timing or pressure |
| SVG fonts / Hershey | Single-line paths, but one glyph per character and no metadata |
| InkML (W3C) | Good for raw ink with time and pressure, but it has no concept of graphemes, variants, metrics or entry/exit points. InkPlot can *export* samples to InkML later |
| VHS glyph JSON, penclone profiles | Project-specific and undocumented as a stable interchange format. VHS is AGPL. We borrow the "several variants per character" concept |

So InkPlot defines a small, versioned JSON format. It stores the writer's
samples losslessly, as ordered strokes and ordered points with optional
time and pressure, and adds the metadata the layout engine needs.

## File structure

A profile describes one **person** and any number of **styles** (for example
"Everyday", "Neat", "Fast"). It is saved as `<id>.json` in the data directory. It
can be exported as a single JSON file (`.inkprofile.json`). A style can be exported
on its own as `.inkfont.json`.

```jsonc
{
  "format": "inkplot-profile",
  "version": 1,
  "id": "p_8f2k…",
  "name": "Alex Example",
  "consent": { "confirmed": true, "date": "2026-12-17", "note": "own handwriting" },
  "createdAt": "…", "updatedAt": "…",
  "styles": [ /* Style */ ],
  "collections": [           // optional: the writer's own character collections for training
    { "id": "col_…", "name": "Family", "chars": ["L", "e", "山", "田"] }
  ]
}
```

### Style

```jsonc
{
  "id": "s_…",
  "name": "Everyday",
  "metrics": {               // in style units: 1 unit = 1 mm at capture size
    "xHeight": 3.0,          // baseline → top of "x"
    "capHeight": 4.6,
    "ascender": 5.0,         // positive = above baseline
    "descender": 2.0,        // positive = below baseline
    "wordSpacing": 2.2,      // default gap between words
    "letterSpacing": 0.25,   // extra gap added after each glyph
    "lineHeight": 9.0,
    "cellSize": 6.3          // optional: square cell for kanji and kana (default 2.1 × xHeight)
  },
  "samples": [ /* Sample */ ]
}
```

### Sample (one genuine handwritten variant)

```jsonc
{
  "id": "g_…",
  "grapheme": "a",          // a grapheme cluster, ligature ("ch", "tt") or word ("und")
  "kind": "glyph",          // "glyph" | "ligature" | "word"
  "strokes": [
    { "points": [[x, y], [x, y, t], [x, y, t, p], [x, y, t, p, tx, ty]] }
    // ordered; t = ms from sample start, p = pressure 0..1,
    // tx, ty = pen tilt in whole degrees (−90..90), only where the browser reports it
  ],
  "advance": 2.6,           // horizontal advance in style units
  "entry": [0.0, -0.8],     // optional: where a connecting stroke enters
  "exit": [2.4, -1.2],      // optional: where it leaves (for joined writing)
  "position": "any",        // "any" | "initial" | "medial" | "final" | "isolated"
  "weight": 1,              // selection weight (0 disables without deleting)
  "context": { "before": "a", "after": "d" },  // optional: neighbours it was written with
  "joins": { "entry": true, "exit": false },   // optional: manual override of detected joins
  "source": { "type": "capture", "exact": true },
  "createdAt": "…"
}
```

**Coordinates.** x grows to the right from the glyph origin (the left edge of its
advance box). y grows *down*, with the **baseline at y = 0**, so ascending parts
have negative y. Strokes keep their captured order. Each stroke is one pen-down
segment; the gap between strokes is a pen lift.

**Kanji and kana** are written in a square cell of `metrics.cellSize`. The cell's bottom
edge is 0.12 cells below the baseline and its top 0.88 cells above it, like the
ideographic em box of fonts. Vertical text keeps a character's position in its cell.

**`source.type`** is `capture`, `goodnotes`, `pdf-vector`, `scan`, `import` or `synthesized`.
`exact: false` marks *approximate reconstructions* (for example centreline-traced
scans). The UI shows them differently and the quality report counts them apart.

Synthetic approximations always have `exact: false`. They can fill gaps when no
non-synthetic variant is available. The [guided exchange](handwriting-guide.md)
uses a [strict subset](../ai-toolkit/profile.schema.json) with one style, at most
10,000 samples, 40 per unit, 2,048 points per sample and 200,000 points overall.
It accepts up to 12 NFC grapheme clusters per unit. General profile exports
can contain more styles and optional metadata. Use the regular import for those.

## Lossless guarantees

- Import, then export, gives the same data apart from key order. Unknown fields
  under `extra` are kept.
- Point precision is kept to 0.001 mm on export (`round3`). This is far finer than
  any pen.
- No resampling happens at storage time. Smoothing and simplification are applied
  only when plot geometry is generated.

## Ownership, consent and licensing

A handwriting profile is personal data about the person who wrote the samples. It is
stored only in the server's data directory and leaves it only when someone exports it.
Creating a profile requires confirming that the writer agreed to the digitisation;
the confirmation is stored in `consent`.

Profiles, styles and samples are **not** part of InkPlot and are **not** licensed under
InkPlot's AGPL-3.0-only license. They belong to the writer (or whoever holds the rights
in them). The format specification in this document is part of InkPlot's
documentation; anyone may write or read files in this format. Never commit real
profiles to the repository; `.gitignore` excludes `*.inkprofile.json` and
`*.inkfont.json` outside the test fixtures.

**`context`** is set when a sample was cut out of a word. The engine prefers it when
the text has the same neighbours.

**`joins`** overrides the automatic detection of lead-in and lead-out strokes (see
"Joins" below). Leave it out to use the detection.

`context`, `joins` and `cellSize` are optional and were added without a version
change. Older InkPlot versions validate only the fields they know, so they accept
such files and ignore these fields.

## Signatures (`inkplot-signature`)

Signatures are not part of a profile. Each one is its own file in the signature
library (`signatures/<id>.json`):

```json
{
  "format": "inkplot-signature",
  "version": 1,
  "id": "sig_…",
  "name": "Full signature",
  "strokes": [{ "points": [[0, 8.3, 0, 0.42], [1.2, 7.9, 16, 0.45]] }],
  "width": 50,
  "height": 10,
  "consent": { "basis": "own", "signer": "Alex Example", "at": "2026-12-17T19:21:56Z" },
  "createdAt": "…",
  "updatedAt": "…"
}
```

Strokes are in mm with the top-left of their bounding box at 0, 0. Timing and pen
pressure are kept when the device reports them. `basis` is `own` or `permission`, and
the server refuses a signature without a consent record. A placed signature is a copy:
an ink object with `"signature": { "id", "name" }` in the document.

## Generation engine (variant-based, deterministic)

Input: text, style, box width, target x-height (mm), a variation preset and a seed.

1. **Segmentation:** `Intl.Segmenter` splits the text into grapheme clusters
   (Unicode-safe, so `ä` as `a` + combining mark is one grapheme). Words are split
   on whitespace. Explicit newlines are kept.
2. **Unit matching:** a greedy longest match per word. Word samples come first, then
   ligatures, then single graphemes. Positional variants (`initial`/`final`) are
   preferred where they exist.
3. **Variant choice:** a weighted random choice with a seeded PRNG (`sfc32`). It
   avoids the last *k* variants used for the same grapheme (*k* = min(variants − 1, 3)),
   so repeats only happen when a grapheme has very few samples.
4. **Layout:** advance widths, letter and word spacing, and line wrapping to the box
   width. Lines start at the box top + ascender.
5. **Natural variation** (scaled by preset × intensity, all seeded), in layers like
   real writing:
   - per line: a small tilt of the baseline, start indent and line spacing
   - per word: shared size, slant and baseline offset, plus a slow drift of size and
     slant across the text
   - per glyph: size, rotation, slant and letter spacing; the baseline follows a
     mean-reverting random walk (as penclone measured on real writers), not white noise
   Every value is clamped to fixed limits (`VARIATION_LIMITS`, for example size ±14 %,
   rotation ±5°), whatever the intensity. A glyph is never pushed into its neighbour.
   Kanji and kana use tighter limits, damped further by stroke count, so dense kanji
   barely change. Variation never warps a glyph's internal shape.
6. **Context-aware choice:** among the candidates, variants captured with the same
   neighbours (`context`) and, when joining, variants whose lead-in starts at the
   height where the previous letter's lead-out ends, are more likely. Variant choice
   uses its own random stream, so changing the intensity never changes which samples
   are used.
7. **Joins (optional, off by default):** two letters in a word are joined only when the
   previous sample ends in a lead-out stroke and the next starts with a lead-in (or
   the sample's `joins` says so), and both ends are within 0.35 x-heights vertically.
   The next letter is moved so the captured strokes meet; the connection is the
   writer's own ink plus a short bridge. Print letters, which start or end with a
   downstroke, are not detected as joinable.
8. **Characters without a matching sample**, all reported with counts and positions:
   - *equivalent:* the same character in another width or typographic form (Ａ → A,
     ’ → ')
   - *composed:* a captured base letter plus a mark (ä = a + ¨, が = か + ゛). A captured
     mark sample (¨ ´ ゛ ゜ …) is used if there is one; otherwise InkPlot draws a
     small mark and flags the result as approximate
   - *fallback:* drawn with the bundled single-line font, shown in red in the studio
   - *missing:* left out
   Nothing is substituted silently.
9. **Japanese and other cell characters** are laid out in square cells. Lines may break
   between any two of them, except where Japanese line-breaking rules (kinsoku) forbid
   it. 、 and 。 may hang past the line end. Latin words inside Japanese text stay whole.
10. **Vertical writing (縦書き):** lines become columns from top to bottom, ordered
    right to left. Each character is set by its Unicode vertical orientation (UAX #50):
    upright in its cell, sideways with its run (Latin words, longer numbers), moved to
    the upper right (、。 and small kana) or turned inside its cell (brackets, ー, …).
    Numbers of one or two digits are set across one cell (tate-chū-yoko).
11. **Furigana** in Aozora notation (`漢字《かんじ》`, `｜base《reading》`) are laid out
    at half size above the base, or to its right in vertical text, and written after
    it. Following JLREQ, a reading longer than its base may overhang adjacent kana by up
    to one reading character; only what remains spaces out the base (1:2:1 over several
    kanji), and at a line edge the overhang's room comes back. A shorter reading of
    several characters is spread 1:2:1 over the base. Marking each kanji separately
    (`東《とう》京《きょう》`) gives every kanji its own reading. Characters of the
    reading are reported like any other.
12. **Punctuation spacing (約物の詰め):** two adjacent marks that would leave a whole
    blank cell between them (。」, 」「, 「『, 」・, ・「) give up half of it, as JLREQ
    3.1.4 describes. Handwritten marks sit anywhere in their cells, so their measured
    ink limits how close they come. Manuscript paper keeps one square per character.
13. **Timing and pressure:** captured timing is carried into one timeline for the whole
    text, and pressure is kept per point. The studio uses them to play the writing back
    and to show pressure as line width. Neither is sent to the printer: a pen plotter
    with a passive pen holder cannot vary pressure. Pen tilt is stored when the browser
    reports it ([tablet.md](tablet.md)) but not used by the generator yet.

Presets: `exact` (no variation, no random choice: the seed has no effect),
`consistent` (no geometric variation; variants still alternate), `neat`, `natural`
(default), `casual`, `varied`. The same text, style, preset and seed always give
identical output (covered by tests).

## Quality report

For each style:

- coverage of the Latin character sets, of the kana and kanji collections the style
  has begun, and of the writer's own collections;
- the number of variants per character against a target: 12 for frequent letters, 8
  for frequent kana, 5 for other characters, 4 for other kana and 3 for kanji;
- how much the variants of a character differ (mean stroke distance in x-heights);
- near-duplicate variants and *outliers*: samples far from the other samples of their
  character (at least three), which are often slips;
- the share of approximate (non-exact) samples.

## Training

**Collections.** Built in: the Latin sets, letter pairs and short words; hiragana and
katakana with voiced and small forms; Japanese punctuation and marks; the kyōiku kanji
by school grade (MEXT, 2017); the remaining Jōyō kanji; Jinmeiyō kanji and their
variant forms. Writers can make their own collections from any text (stored in the
profile as `collections`). Any document can serve as a collection of the characters it
uses.

**What to capture next.** For a collection or a document, InkPlot lists characters the
style cannot draw at all first, then those it only composes (が from か and ゛), then
those with only approximate samples, then those with fewer variants than their target.
Characters a document uses often come first and get a higher target (up to 12).
Characters that differ only in width or typography from a captured one (Ａ and A, ’
and ') count as covered. For a document, InkPlot also proposes short phrases from the
text that hold the most characters still missing.

**Cells.** Kanji, kana and Japanese punctuation are captured in a square cell. The
sample keeps its place in the cell: x = 0 at the cell's left edge, the baseline 0.88
cells below its top, advance one cell (`cellSize`). This is how 、 stays low and っ
small.

**Words and sentences.** A text of several characters is written as a whole and then
split:

- In a row of cells (Japanese text) each stroke belongs to the cell that holds most of it.
- On a line, InkPlot proposes boundaries where little ink crosses, the widths fit the
  characters (narrow i, wide m, square kanji; the style's own widths where known) and
  word spaces fall into gaps.
- Strokes that lie mostly in one character go to it whole (an i-dot written last).
  Joining strokes of cursive writing are cut at the boundary, and the letter keeps the
  cut as its edge, so it can join again.

The writer can move boundaries and give strokes to another character by hand. Each
character becomes a sample with its neighbours as `context`; the whole word can be
kept as well. The same splitting works on ink in the editor and on strokes imported
from Goodnotes, top to bottom for vertical writing.
