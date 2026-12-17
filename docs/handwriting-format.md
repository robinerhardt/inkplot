# Handwriting profile format (`inkplot-profile`, version 1)

## Why a new format

| Existing format | Why it does not fit on its own |
|---|---|
| TTF/OTF outline fonts | Closed outlines rather than pen trajectories; one shape per code point. Variants need OpenType `rand`/`calt` tricks or several fonts. No stroke order, timing or pressure |
| SVG fonts / Hershey | Single-line paths, but one glyph per character and no metadata |
| InkML (W3C) | Good for raw ink with time and pressure, but it has no concept of graphemes, variants, metrics or entry/exit points. InkPlot can *export* samples to InkML later |
| VHS glyph JSON, penclone profiles | Project-specific and undocumented as a stable interchange format. VHS is AGPL. We borrow the "several variants per character" concept |

So InkPlot defines a small, versioned JSON format. It stores the writer's
**genuine** samples losslessly, as ordered strokes and ordered points with optional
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
  "styles": [ /* Style */ ]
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
    "lineHeight": 9.0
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
    { "points": [[x, y], [x, y, t], [x, y, t, p]] }   // ordered; t = ms from sample start, p = 0..1
  ],
  "advance": 2.6,           // horizontal advance in style units
  "entry": [0.0, -0.8],     // optional: where a connecting stroke enters
  "exit": [2.4, -1.2],      // optional: where it leaves (for joined writing)
  "position": "any",        // "any" | "initial" | "medial" | "final" | "isolated"
  "weight": 1,              // selection weight (0 disables without deleting)
  "source": { "type": "capture", "exact": true },
  "createdAt": "…"
}
```

**Coordinates.** x grows to the right from the glyph origin (the left edge of its
advance box). y grows *down*, with the **baseline at y = 0**, so ascending parts
have negative y. Strokes keep their captured order. Each stroke is one pen-down
segment; the gap between strokes is a pen lift.

**`source.type`** is `capture`, `goodnotes`, `pdf-vector`, `scan` or `import`.
`exact: false` marks *approximate reconstructions* (for example centreline-traced
scans). The UI shows them differently and the quality report counts them apart.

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
5. **Natural variation** (scaled by preset × intensity, all seeded):
   - baseline: a mean-reverting random walk per line (an Ornstein-Uhlenbeck-like
     drift, as penclone measured on real writers), not white noise
   - per-glyph size ±, rotation ±, slant (shear) ±, spacing ±
   - per-word spacing ±, per-line spacing ±, and a small per-line start indent
   All of these are small relative transforms. They never warp a glyph's internal
   shape, so the writer stays recognisable.
6. **Missing graphemes:** reported in the result (`missing: ["Q"]`). By default they
   render with the bundled single-line fallback font and are flagged in the UI. They
   are never filled in silently with an outline font.

Presets: `consistent`, `neat`, `natural` (default), `casual`, `varied`. The same text,
style, preset and seed always gives identical output (this is covered by tests).

## Quality report

For each style: coverage of the selected character sets (lowercase, uppercase,
digits, German, punctuation), the number of variants per grapheme (target 10–20 for
frequent letters), missing graphemes, near-duplicate variants (by stroke-distance),
approximate (non-exact) sample share, and outliers in size.
