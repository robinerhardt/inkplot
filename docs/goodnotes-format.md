# Goodnotes (`.goodnotes`) format notes

> InkPlot is not affiliated with Goodnotes Limited. These notes describe what we
> observed in files that users are entitled to read. They are for
> interoperability with the user's own documents. There is no official spec, so
> every observation has a confidence level.

## Verification status

| What | Status | Evidence |
|---|---|---|
| ZIP container, index files | **Verified** | user sample (schema 24), synthetic tests |
| Page list (`index.notes.pb`) | **Verified** | user sample |
| Ink strokes (`vuA(v)A(S(uu))A(S(uuuu))vA(f)` TPL) | **Verified** | 779 records on the user sample: 717 visible strokes, 62 empty (60 deleted + 2 shape carriers); 27 206 points. The rendering overlays the Goodnotes PDF export of the same page at identical scale and position |
| RGBA colour (body field 4) | **Verified** | two colours on the sample, they match the PDF export |
| Lasso move offset (body field 6) | **Verified** | 186 moved strokes; without the offset the strokes land in the wrong places |
| Deleted strokes (header field 3 = 1) | **Verified** | 60 tombstones with empty geometry |
| Stroke order (header field 9) | **Likely** | monotonic sequence numbers; the order looks like natural writing order on the sample |
| Rectangle shape (body field 9 → 3) | **Verified** | the "VPI" box matches the PDF export |
| Polyline shape (body field 9 → 1) | **Verified** | the title underline matches the PDF export |
| Ellipse (9 → 4), other TPL variants (pencil 11-tuple, erased 6-tuple, CGPath) | **Documented by others, not verified here** | parser-for-goodnotes wiki; no sample available |
| Page background PDF (attachments) | **Partly verified** | the sample has a 3.5 kB grid template PDF; the page-to-attachment mapping lives in `index.events.pb` and is not decoded yet |
| Pressure, timestamps | **Not present** in the sample | pressure array (`A(f)`) is empty; no recording events |
| Text boxes, images, stickers, audio | **Not verified** | not in the sample |

Native import is **implemented for the verified subset**. Records outside that
subset are reported as "unsupported element" in the import report instead of being
dropped silently. When a page has none of the supported records, the importer
recommends the clearly labelled PDF fallback.

## Container

A `.goodnotes` file is a ZIP archive:

```
schema.pb               protobuf; field 1 = schema version (sample: 24; others report 35)
index.notes.pb          length-delimited records: {1: page UUID, 2: "notes/<UUID>"}
index.attachments.pb    length-delimited records: {1: attachment UUID, 2: "attachments/<UUID>"}
index.events.pb         event log: page order, deletions, page↔attachment bindings
index.search.pb, search/<UUID>   handwriting-recognition search index (not used)
notes/<UUID>            one record stream per page
attachments/<UUID>      PDFs (templates/backgrounds), images, audio
thumbnail.jpg, document.info.pb
```

All `.pb` and `notes/*` files are **streams of varint-length-prefixed protobuf
messages**. They are decoded schema-free: wire types 0, 1, 2 and 5. Groups (3 and 4)
are rejected.

## Page record stream (`notes/<UUID>`)

Elements come as *pairs* of records sharing a UUID.

**Header record**

| Field | Meaning | Confidence |
|---|---|---|
| 1 | element UUID (string) | verified |
| 2 | `{1: revision, 2: hash}` | likely |
| 3 | `1` = deleted (tombstone) | verified |
| 9 | sequence / z-order number | likely (monotonic) |
| 16 | element type; `24` = ink stroke | verified for 24 |

**Body record:** field 7 holds a message:

| Field | Meaning | Confidence |
|---|---|---|
| 1 | element UUID | verified |
| 2 | Apple-LZ4-compressed TPL image with geometry | verified |
| 4 | colour `{1: r, 2: g, 3: b, 4: a}` as float32 0..1 | verified |
| 6 | lasso translation `{1: dx, 2: dy}` float32; empty = none | verified |
| 9 | shape: `{1: point{1:x,2:y} repeated}` polyline, `{3: {1: centre, 2: size}}` rectangle, `{4: ...}` ellipse; `15`: line width | polyline/rect verified |
| 15 | copy of header field 2 | observed |
| 21 | element type (copy of 24) | observed |

Records with the same UUID can appear more than once (an append log). The
highest revision (header field 2.1) wins.

## Apple LZ4 framing

```
"bv41" u32 uncompressedSize u32 storedSize <LZ4 block>   compressed block
"bv4-" u32 size u32 size <raw bytes>                      stored block
"bv4$"                                                     end of stream
```

The blocks are standard LZ4 raw blocks. Back-references may reach into earlier
blocks, so a shared history window is kept. Bytes after `bv4$` are a protobuf
trailer. In our sample it is empty; colour lives in body field 4.

## TPL image (Troy D. Hanson's tpl)

```
"tpl" flags:u8 imageSize:u32le formatString\0 <values>
```

The format characters are `v`=u16, `u`=u32 (Goodnotes stores float32 bit patterns),
`f`=f64, `A(...)` = u32 count + elements, `S(...)` = struct. Values follow in format
order.

For the ink format `vuA(v)A(S(uu))A(S(uuuu))vA(f)`:

| Index | Type | Meaning |
|---|---|---|
| 0 | v | tool (sample: 2 = pen) |
| 1 | u→f32 | nominal width (GN units) |
| 2 | A(v) | per-sample flags: 0 = pen lifts before this segment, 1 = continue |
| 3 | A(S(uu)) | start point(s) |
| 4 | A(S(uuuu)) | segments `(x1, y1, x2, y2)`. InkPlot reads them as **quadratic Bézier segments**: `(x1, y1)` is the control point and `(x2, y2)` is on the curve (see below) |
| 5 | v | unknown (always 1) |
| 6 | A(f) | pressure (empty in the sample) |

### Segment interpretation (evidence)

We rendered the sample both ways as hairlines at 600 dpi and checked them against
the ink mask of the Goodnotes PDF export:

| Interpretation | Centreline inside exported ink | Inside ink eroded by 2 px |
|---|---|---|
| both points as polyline samples | 100.00 % | 99.96 % |
| quadratic Bézier (control, end) | 100.00 % | **99.99 %** |

The two readings differ by a median of 0.024 mm (p99 0.17 mm, max 0.74 mm). The
quadratic reading is slightly more central and gives smoother paths, so InkPlot
uses it. This should be re-checked with more samples (fast writing, pencil, other
schema versions).

## Coordinates

Goodnotes uses a **132 dpi** page space with y pointing down. The conversion is
`mm = gn × 25.4 / 132`. The sample page is A4 (595.28 × 841.89 pt =
1091.3 × 1543.5 GN units). Page size comes from the background PDF `/MediaBox` when
there is one. Otherwise it falls back to A4 and the import report says so.

## Writing order and handwriting extraction

Strokes are sorted by header field 9, which preserves the writer's order: that is
what handwriting extraction and order-preserving plotting need. The sample mixes
connected and disconnected handwriting. One stroke can span several letters, and
one letter can take several strokes, so InkPlot never assumes one stroke equals one
character (see [handwriting-format.md](handwriting-format.md)).

## Safety

The importer enforces limits on ZIP entry count, total uncompressed size,
per-entry size, the declared LZ4 sizes and TPL array counts (all checked before
allocation), and ignores path components. Malformed data raises a typed
`GoodnotesFormatError`. It never crashes the app or hangs.

## Credits

The format overview of the MIT-licensed
[parser-for-goodnotes wiki](https://github.com/Kaih1825/parser-for-goodnotes) by
Kaih1825 was the starting point. Everything listed as verified above was
re-derived from the user's sample.

## Import changes tested with synthetic notebooks only

The existing schema-24 geometry evidence above still applies. No additional real
notebook was available for these tests.

- The import dialog can pass one page of opaque ink directly to the shared
  [profile workflow](imports.md). Shapes and highlighters are excluded from training.
  Notebook order comes from the notes index. Stroke order uses header field 9.
  Curves are flattened, so exact source ink means native geometry, not a byte copy.
- Nonempty finite field-6 TPL pressure arrays (up to 100,000 values) are retained
  as `sourcePressure` on the first output polyline of each ink record. This is
  document metadata only. Correspondence to flattened points is unknown. No
  timing, speed or pressure samples are fabricated for a profile.
- For one selected page, choose a single-page PDF or PNG/JPEG attachment manually.
  The rendered picture is locked, excluded from plotting and placed at the top
  left. A PDF sets the page dimensions. An image fits within the existing page.
  Inspect alignment before saving. There is no automatic attachment mapping,
  text box decoding, sticker positioning or event timeline reconstruction.
