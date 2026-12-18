# Plotting

Plot Studio shows exactly what the pen will draw. The preview, every export and the time
estimate come from the same plot program (see [architecture.md](architecture.md)). Before
you plot for the first time, calibrate the printer ([printer-calibration.md](printer-calibration.md)).

> **Status:** everything on this page is covered by automated tests and has been tried
> in the browser. None of it has been run on a physical printer yet. That includes
> how the Sidewinder X1's stock display handles the `M0` pauses.

## Exports

| Export | What you get |
| --- | --- |
| SVG | The plotted lines, for other plotter software. |
| PDF | The plotted lines at original size. Print it at 100 % to check the layout on paper. |
| Dry run | G-code that moves through the whole plot with the pen raised the whole time. |
| G-code | The plot for your printer. Only available once calibration is complete and every safety check passes. |

With **All pages**, the PDF holds every page and SVG comes as a ZIP file with one
file per page. For G-code you choose between:

- **One file, pause for each sheet.** After each page the pen lifts another 5 mm (up
  to the Z limit) and the head moves to the park position. The printer then runs the
  profile's **New sheet** G-code and waits. By default that is `M0` on Marlin and
  GRBL, and `PAUSE` on Klipper. Put the next sheet in exactly the same place, then
  continue on the printer.
- **One file per page (ZIP)**, to start each page yourself.

> **Check the pause first.** Firmware built without display support can skip `M0`.
> The printer would then draw the next page straight over the current one. Run the
> dry run of a two-page document once and make sure the printer really stops.

## Pens

**Single pen** is the default. Choose the pen already in the holder. This mode
has no colour pauses. Choose **Preserve document colours** to use the document's
pens, or map several colours to the same physical pen under **Custom**. Expand
the colour list to exclude colours. Review the simulated paths, pen list, time
and pause count. These choices affect plot exports, including SVG and PDF.
The document keeps its original colours.

Pens belong to a document. To use a pen in other documents, save it from the editor
(the bookmark button above the pen list); saved pens are listed in Settings, go into
backups and can be added to any document from its pen list.

When the next stroke needs a different pen, the pen lifts, the head parks and the
printer waits with the profile's pen-change G-code. In a multi-page file, the pen in the
holder carries over from one sheet to the next. A change is asked for only where a
stroke needs another pen. A file using several pens asks for its first pen at the start.
Check [firmware pause support](printer-connections.md) before relying on a pause.

## Position a sheet

Open alignment from the plot preview. Use the document size. For physical guides,
save a named position in this browser and select it again for the same printer
and dimensions. Check that the guides, axis directions and pen offsets still match.

For two points, identify the top left and top right in reading orientation.
For four, continue clockwise to bottom right and bottom left. Enter measured pen
tip coordinates in machine millimetres or use the live position with a raised
pen. The display includes the pen offset. Confirm each corner separately.
Use Back to correct a point. InkPlot rotates and translates the page rigidly.
Recheck corners if the maximum residual exceeds 0.5 mm or an average edge differs
by more than 0.75 mm. Unreachable sheets are blocked.

Check the bed diagram, margins and writing bounds. The boundary option replaces
the strokes with their bounding rectangle for a raised dry run on this sheet.
Inspect travel to and from it too. Secure clips outside every movement. A dry
run still moves the machine if executed. Clear boundary mode to review the
actual writing. Temporary alignment never changes printer calibration.

## Paper types

Card, envelopes and thick paper put their surface higher than the paper the contact
height was found on, so the pen would press harder or drag across them when it travels.
**Settings → Paper types** keeps a list of papers, each with its thickness and,
optionally, a highest drawing speed. Choose one in Plot Studio under **Paper**:

- On paper thicker than the calibration paper, pen-down and pen-up both go up by the
  difference: the same pressure while drawing and the same clearance while travelling.
- The pen is never lowered below the calibrated heights. On thinner paper the heights
  stay as calibrated, and Plot Studio warns that the pen may not reach the paper. Find
  the contact height again on that paper if lines are missing.
- A highest drawing speed only ever slows the pen down (for absorbent paper, or ink that
  needs time). Travel and pen-lift speeds stay the profile's.
- The raised heights go through the same safety checks as everything else, so they
  must stay inside the machine limits. The estimate, the preview and every export use
  the adjusted values, and the G-code header names the paper and the extra height.

The thickness of the calibration paper is entered with the contact height on the
printer page; without it, InkPlot assumes 0.1 mm. Typical thicknesses: office paper
80 g/m² ≈ 0.1 mm, 120 g/m² ≈ 0.15 mm, card 300 g/m² ≈ 0.35 mm. Envelopes vary: measure
them with calipers where the pen writes, and leave out seams and flaps. With a
[printer connection](printer-connections.md), the start dialog names the paper the
uploaded file was made for.

Paper types change the pen heights only by the thickness you enter. They have not been
tried on a printer yet: check the first lines on a new paper before plotting a whole
page.

## Time estimates

The estimate times every move the way the firmware's motion planner does:

- the head speeds up and slows down at the profile's acceleration;
- it slows down for corners, as set by junction deviation;
- it looks ahead along each stroke.

Pen lifts take time too. On handwriting they are often the largest part, so a faster
Z feed or a smaller lift shortens a plot noticeably. Pen and sheet changes are not
counted. Sending many tiny moves over USB can also make a plot slower than estimated.

The printer page has the acceleration and cornering values. They are only used for the
estimate and are never sent to the printer.

| Firmware | Where to find the values |
| --- | --- |
| Marlin | `M503` prints `M204 T` (acceleration for moves without extrusion), `M201 Z` and `M205 J` (junction deviation). |
| Klipper | `max_accel` in `printer.cfg`. Junction deviation = `square_corner_velocity`² × 0.414 ÷ `max_accel`. |
| GRBL | `$120`/`$121` (X/Y acceleration), `$122` (Z) and `$11` (junction deviation). |

## Stopping a plot

Prefer the printer's **pause** to **stop**. What "stop" does is part of your firmware's
configuration and differs between printers. Some lift and park the head, others switch
the motors off, and some home X and Y right away. Homing would drag a lowered pen across
the page. Before your first long plot, find out what yours does:

- Marlin: `EVENT_GCODE_SD_ABORT` (older versions: `EVENT_GCODE_SD_STOP`).
- Klipper: your `CANCEL_PRINT` macro.

With a [printer connection](printer-connections.md) to OctoPrint or Moonraker you can
pause, resume and stop jobs started in this server session from Plot Studio. Klipper requires unmodified built-in pause controls. Without one, InkPlot cannot pause or stop the
printer.

## Continuing an interrupted plot

Every stroke is numbered in the G-code (`; stroke 768/1913`). Plot Studio can continue
from any stroke:

1. Leave the paper where it is. If it moved, the rest will not line up.
2. Did the printer switch its motors off, restart, or lose power? Then take the pen out,
   home the printer and put the pen back at its calibrated height. See steps 1–5 of the
   calibration; a test line on scrap paper shows whether the height is right.
3. In Plot Studio, tick **Continue an interrupted plot**.
4. Move the timeline until the preview matches the paper, then press **Continue from
   stroke …**. If you already know the number, type it in. Strokes already on paper show
   pale in the preview. With a [printer connection](printer-connections.md), **Continue
   from stroke …** in *Send to printer* sets the page and the stroke the printer was
   reading; the pen may be a few strokes behind it.
5. Export the G-code. A dry run first is a good idea. The file lifts the pen before its
   first move and starts with the chosen stroke. With **All pages**, the pages before
   this one are left out.

A stroke that was half drawn when the plot stopped is drawn again in full. Most pens
just darken the part drawn twice.

Only the G-code and dry-run exports continue from the chosen stroke. SVG and PDF always
contain the whole page.
