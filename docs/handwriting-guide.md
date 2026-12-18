# Make a profile from existing handwriting

A profile holds pen paths, spacing and alternate ways of writing the same character.
InkPlot can use them to write text you have never written on paper. Start with a
short passage and compare it with a real page in front of you.

## Choose a workflow

**Handwriting → Create with an AI assistant** prepares files on your device.
InkPlot has no AI provider connection. Only you can pass the files to an assistant.
If handwriting must stay private, choose **Write samples by hand** instead.
You can [import and label strokes](imports.md) there too, or use a tablet to
correct one awkward letter. No AI account is needed to edit or plot.

1. Choose languages and review the character sets. Start with everyday characters.
   For German, add umlauts, ß, compounds and common pairs. For English, include
   capitals, contractions, punctuation and repeated letters. For Japanese, include
   small kana, voiced marks, common kanji and punctuation in both writing directions.
2. Collect several natural paragraphs by one writer at a similar size. Include
   different positions of the same letter. Keep a few lines aside to compare later.
   Original Goodnotes ink may retain pen order and pressure. Try a vector PDF
   from other note apps or an SVG with open paths next. A scan or a straight,
   evenly lit photograph can show shape but cannot establish stroke order.
   The optional worksheet in the toolkit helps fill gaps.
3. Pick an assistant that can examine images, read files and run code. Review
   its privacy policy first. Remove confidential pages, signatures, location
   metadata and names. Attach only files you intend to share, up to five files
   totalling 24 MiB. InkPlot copies their bytes unchanged into the download.
4. Copy the prompt and download the [toolkit](../ai-toolkit/README.md).
   The ZIP contains the instructions, schema, examples, validator, your request
   and any chosen attachments. Inspect it before sharing. Ask your assistant to
   extract real paths and return one validated **.inkprofile.json**. It may need
   your help labelling words. If it cannot inspect the files, switch to manual capture.
5. You can close the guide while you wait. Reopen it on the same browser and
   installation. Only language, set, source choices and the step through file
   selection are remembered. Reopen files and re-enter feedback when needed.
6. Drop the returned JSON into the guide. Never run a script from the assistant.
   InkPlot checks one version 1 style up to 8 MiB. If validation fails, give the
   reported field and the [schema](../ai-toolkit/profile.schema.json) back to the
   assistant. Use only a trusted copy of the bundled validator.

## Compare and refine

Test a fresh paragraph, then type a few tricky words. Compare the original samples
with the generated lines, play the strokes and open the plot simulation. Look at
loop sizes, slant, spacing, dots and how letters meet. Toggle connections and
try a second seed. For Japanese, check vertical placement as well.

The counts reflect the file's own origin labels. InkPlot cannot verify who wrote
a sample. Flags suggest possible size, width or baseline differences. A genuine
writer can have unusual variants. Check fallback letters closely even when the
overall coverage looks good.

Save as a new profile and start a letter, or select an existing style with the
same x-height. **Merge** adds new paths. **Replace** overwrites all variants
of the units you list, keeping the style's metrics and other units. Separate
units with spaces. A word sample and its individual letters are different units.

To revise later, open the style and choose **Refine a style**. Select the affected
units and describe the problem. Including the style shares its entire set of
strokes and metrics, even when fixing a single character. This is opt-in. The
request includes your feedback and flagged characters. Review the ZIP before
sharing it. Import the response and compare both versions on the same text.
An update requires the InkPlot server to keep a revision. Use profile history
to restore an earlier version. Keep a separate backup for long-term storage.
