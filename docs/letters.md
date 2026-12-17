# Letters and stationery

The letter studio (**Letters** in the sidebar) turns a pasted letter into pages. You
choose stationery and a handwriting (or a single-line font). InkPlot lays out the text
on as many pages as it needs and shows every page. **Create document** saves the pages
as an ordinary document. You can then change it in the editor or plot it in Plot
Studio, both of which show exactly what the plotter draws.

A document made this way remembers the letter. **Edit letter** in the editor's page
settings opens it in the studio again. **Update document** lays the pages out again, so
changes made to those pages in the editor are lost; InkPlot asks first.

## Text layout

- **Paragraphs.** Every line break starts a paragraph. *Paragraph spacing* adds space
  between paragraphs, as a multiple of the line pitch. *First-line indent* indents
  each paragraph's first line. A page that continues a paragraph starts without the
  indent.
- **Alignment.** Left, centre, right or justified. Justified text widens the word gaps
  of full lines (between characters in Japanese) but never more than three word
  spaces; the last line of a paragraph stays ragged.
- **Pages.** The text breaks between lines only. Blank lines at a page break stay on
  the earlier page. Furigana stay with their base. Each page holds exactly its part of
  the text, and the parts join back to the letter.
- **Missing characters.** Characters that neither your handwriting nor the bundled
  single-line fonts can draw are listed and left out. A kanji or kana keeps an empty
  space, so you can write it in by hand.

## Stationery

| Group | Templates |
| --- | --- |
| Letters | A4 letter (sender, recipient, date, body), A4 on lined paper, US Letter, A5 note |
| Cards | Postcard A6, postcard 6 × 4 in |
| Envelopes | DL, C5, C6, US #10 |
| Japanese | はがき address side and message side, 年賀状, 縦書き and 横書き 便箋 (B5), 原稿用紙 vertical and horizontal (400 squares), 長形3号 and 長形4号 envelopes |

Areas you leave empty are not written. On the Western letter templates the date and the
body move up when the areas above them are empty. The recipient stays where a window
envelope expects it.

Templates print **guides**: postal code boxes, stamp areas, rules and manuscript
squares. Guides are shown in the editor and the previews and are **never plotted**.
For plain paper you can plot them on purpose: **Plot the guides too** in the page
settings turns them into drawings on their own layer. Undo reverts it.

Postal code boxes and stamp areas follow the usual layouts approximately (Japan Post's
seven boxes, 3 + 4, at the top right of a はがき). Pre-printed cards and envelopes have
their own boxes; check the placement on a test sheet before plotting on them.

## Ruled and manuscript paper

On ruled stationery the text keeps to the rules. Horizontal lines sit on the rules.
Vertical columns (縦書き) are centred between them. Line spacing then comes from the
paper, and paragraph spacing rounds to whole lines.

On 原稿用紙 every kanji, kana and full-width character fills its own square and the
squares set the size. Punctuation such as 。 and 、 takes the upper right of its square
in vertical writing. A full-width space (　) is an empty square, so start paragraphs
and titles with 　 as usual. Latin letters and digits written sideways take as many
squares as they need. The vertical template has two halves of ten columns. The text
fills the right half first, then the left half, then the next sheet.

Clear **Write on the lines of the paper** (or **One character per square**) to write
freely on the same stationery. In the editor, **Write freely** in a text's properties
does the same for one text.

## Japanese dates

The 年賀状 template suggests 謹賀新年 and the date of the coming new year in the
Reiwa era written in kanji (令和九年　元旦 for 2027). You can change both.

## Templates of your own

Any document can become a template: **Save as template** in the document's menu on
the start page. **New document** then offers it under *Your templates*, and the copy
keeps its pages, guides, pens and letter settings (such as the sender and the
handwriting). A template made from a letter opens again in the letter studio. To change
a template, make a document from it, edit it, and save it as a template under the same
name. InkPlot asks before replacing it.

## Signature

Choose a signature from the library (**Handwriting → Signatures**). It is placed
below the last line of the body, aligned like the text, at the width you set. If
the last page is full, it moves to a new page. Someone else's signature is only
placed after you confirm that they agree to this letter. Vertical letters get no
signature. If a chosen signature has been deleted from the library, the studio
says so and places none.

Signatures are stored apart from handwriting profiles and always with a consent
record. See [security.md](security.md#data-and-privacy).

## Your own letterhead from a PDF

Finish the letter first, then open it in the editor and import the letterhead PDF with
**Put under current page**:

- **Reference picture**: you see the letterhead while you check the layout, and only
  your letter is plotted. Use this for paper that already has the letterhead printed
  on it.
- **Plottable lines**: the pen draws the letterhead's lines too, but not its text.

Updating the letter from the letter studio replaces its pages, and with them the
letterhead, so import it again after an update.

## Printing and plotting

**Plot** opens the letter in Plot Studio. With **All pages** selected, the exports cover
the whole letter:

- **PDF**: every page at true size with exactly the lines the plotter draws. Print it at
  100 % to check the layout on paper before plotting.
- **SVG**, **dry run** and **G-code**: a ZIP archive with one file per page, numbered in
  page order (`Brief-1.gcode`, `Brief-2.gcode`, …). Each G-code file is a complete job
  for one sheet, so you change the paper between files. G-code needs a calibrated
  printer. If any page fails a safety check, nothing is exported and the page is named.

## Limits

- A letter has at most 40 pages; cards and envelopes have one page. Text that does
  not fit is reported, not shrunk.
- Layout is deterministic: the same letter, handwriting, settings and seed give the
  same pages. **Vary again** picks a new seed.
- Ruled paper aligns the text with the rules by geometry. A printed pad's rules may
  sit differently from the template's, so line up a test sheet first.
