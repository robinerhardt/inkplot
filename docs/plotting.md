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

When the next stroke needs a different pen, the pen lifts, the head parks and the
printer waits with the profile's pen-change G-code. In a multi-page file, the pen in the
holder carries over from one sheet to the next. A change is asked for only where a
stroke needs another pen. A document with more than one pen asks for its first pen at
the start of every file, so you never plot with the wrong one by accident.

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
pause, resume and stop from Plot Studio. Without one, InkPlot cannot pause or stop the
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
