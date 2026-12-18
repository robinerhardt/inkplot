# From evidence to pen strokes

1. Confirm one writer, permission and desired style. Ask for the transcription
   if labels are uncertain. Work on one writing style at a time. Inventory the
   supplied files with code. Bound decompression and page counts. Ignore embedded
   actions and never execute supplied scripts. Separate handwriting from ruled
   lines, typed text, decorations and signatures. Keep several lines aside for review.
2. Prefer original ordered pen data. If a proprietary notebook cannot be decoded,
   ask for an InkPlot export of selected samples or a vector PDF. Inspect PDF
   operators and SVG transforms with code. Retain stroked centrelines, apply all
   transforms and flatten curves finely. A filled outline is not a centreline.
   For images, correct perspective from the paper edges, deskew, isolate ink and
   trace the centreline. Inspect crossings and detached marks visually. Never
   claim recovered order, pressure or timing for a raster source.
3. Align a transcription with visual word groups, then grapheme clusters in NFC.
   Inspect dots, umlauts and crossings together with their base. Keep inseparable
   groups as ligature or word samples. Do not cut a continuous stroke arbitrarily.
   Omit doubtful labels. Ask for targeted repeats instead of drawing coordinates
   from memory. Never derive paths from the kit examples.
4. Estimate a baseline per line from non-descenders. Remove page rotation but keep
   local variation, individual tilt and overshoot. Use a single isotropic scale per
   writing size, ideally measured in mm. Set x = 0 at the left advance origin,
   y = 0 on the baseline, right and down positive. Preserve ascenders above zero
   (negative y) and descenders below it. Estimate xHeight from lowercase bodies,
   capHeight from capitals, ascender and descender as positive distances. Measure
   advance from neighbouring origins less letterSpacing. Use typical residual letter
   gap, extra word gap and baseline pitch for letterSpacing, wordSpacing and
   lineHeight. Do not independently stretch letters to a standard box.
5. Keep stroke order and direction. One stroke spans one contact. Points are
   [x,y], optionally followed by milliseconds from sample start, pressure 0..1 and
   both tilt angles in degrees. Omit unknown channels. Keep pen lifts between
   detached marks. Retain authentic variants with distinct IDs and weight 1.
   Use position any unless evidence supports initial, medial, final or isolated.
   context.before and context.after describe adjacent graphemes. For natural joins
   use actual first and last endpoints as entry and exit, setting joins.entry or
   joins.exit only where a stroke physically connects. Never connect a final dot.
   Use kind glyph for a single cluster, ligature for a connected sequence and word
   for a whole word. Do not substitute words inside longer words.
6. English needs capitals, apostrophes, contractions, repeated letters and pairs
   such as th and ll. German needs äöüÄÖÜß, compounds, ch, sch and punctuation.
   For Japanese include kana, small kana, dakuten, common kanji and 、。 in context.
   Use a consistent square cellSize and preserve relative ink placement inside
   the cell. Keep Japanese characters separate for vertical composition. Review both
   directions, mixed digits and Latin text. Never mirror or rotate individual glyphs.
7. Mark copied original strokes source.exact true with type capture or goodnotes.
   Use exact false for reconstructed PDF, scan or imported paths. For explicitly
   requested synthesized approximations use type synthesized and exact false.
   Otherwise leave gaps for InkPlot fallback. Do not pad coverage with jittered clones.
   Set consent.confirmed false. The writer confirms independently in InkPlot.
8. Render the output with code on unseen sentences and paragraphs. Compare to held-out
   handwriting at the same scale. Check relative widths, baseline scatter, repeated
   shapes, word gaps, stroke order, joins, punctuation and small loops at pen width.
   Reject long connecting lines, doubled outlines, false bridges and implausible
   jumps. Report uncovered units and uncertain reconstructions separately. Run the
   validator and provide the file plus a short account of evidence and limitations.
