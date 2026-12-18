# Import documents and handwriting

Use **Home → Import file**. InkPlot reads the original locally. Creating a
document saves the chosen content to your InkPlot server. Profile training saves
only the samples you confirm. Only use handwriting with the writer's permission.

## Reuse handwriting

1. Prefer a native Goodnotes notebook for pen strokes. Select one page. For
   a PDF, choose **Plottable lines** and select one page with stroked paths.
   Printed text, fills and photographs are not original pen strokes.
2. Choose **Add to handwriting profile**. Drag around one word or line. Include
   accents and dots. Check the selected strokes and choose **Next**.
3. Choose an existing style or **New profile** and confirm consent. Tap individual
   strokes to correct the selection. Adjust the baseline and x-height guides.
4. Type the exact characters. Save a single sample or a whole word, or choose
   the split option for individual characters. Set horizontal or vertical order,
   move boundaries and reassign misplaced strokes before saving.
5. Check the result in **Handwriting → Samples** and **Test text**. Repeat for
   variants. Select the profile in Letter Studio to write new text with it.

Native import covers a [verified subset](goodnotes-format.md). New profile
assignment and manual attachment placement have synthetic coverage. If an item
is missing, compare a PDF export. PDF paths can include rules and diagrams.
They do not reliably preserve pen direction, original order, pressure or timing.

## Import a document

Export a PDF with selectable text from Word, Pages, LibreOffice, Typst, LaTeX,
Notability or Goodnotes. Keep fonts embedded and text searchable where possible.
Select pages by thumbnail. The first 50 are offered. Split larger files locally.

- **Editable text** previews the extracted reading order. Pick a font or
  handwriting style. Create a document for separate editable lines on pages
  of the original size, or open the text in Letter Studio for a new layout.
  Letter Studio receives text only. Save the draft before leaving.
- Check **Reference picture** for a visual comparison and **Plottable lines**
  for vector drawings. Hide the locked background layer when comparing new
  writing to the original. Avoid plotting duplicate outlines.
- **Reference picture** alone keeps the page as a non-plotting image. **Both**
  keeps the picture and plottable drawing without adding editable text.

Check columns, paragraph breaks, German accents, Japanese glyphs, vertical text
and line lengths. Hidden text, font encodings and complex layouts may change
reading order or cause missing or extra text. Check the extracted text for
private material before saving. There is no OCR. For [technical limits](architecture.md#pdf-import)
see the architecture notes.

## Trace a scan

For dark handwriting on plain light paper, import a PNG or JPEG, or select a
single PDF page in **Reference picture** mode. Choose **Trace dark lines**.
Compare the original and the preview. Raise the ink threshold for lighter
marks, lower it to remove background noise and reduce smoothing to keep corners.

Use **Add to handwriting profile** to train from a selected region, or create
a document containing the traced lines. You can also start in the **Capture**
tab with **Import handwriting** to preselect that profile and style.

This experimental tool estimates the centre of dark marks. It works best on
a tightly cropped word or drawing. It cannot infer the original stroke order,
timing or pressure. Intersections split lines. Small dots can disappear and
ruled paper, shadows or photos can introduce extra lines. Keep a reference
picture instead if the result is poor. PDF pages keep their physical dimensions.
Standalone images use 96 dpi and shrink to fit the page.

The browser reduces the image to at most 1024 pixels per side, thins a binary
mask in two passes per round, follows connected lines and simplifies them.
Processing stops at 180,000 dark pixels, 32 rounds, 60,000 edges, 5,000 points
per line or 3,000 paths. Overly complex inputs produce a warning instead of
a partial plot. No image or handwriting recognition service is involved.
