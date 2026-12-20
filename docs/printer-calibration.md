# Printer calibration

InkPlot refuses to export executable G-code until a printer profile is calibrated.
This page explains the eleven calibration steps in **Printers → Calibration**, using
the Artillery Sidewinder X1 with a passive pen holder as the example.

> **Status:** the walkthrough and the safety gating are implemented and tested in
> software. No InkPlot G-code has been run on a physical Sidewinder X1 yet, so treat
> every suggested value as a starting point and stay next to the machine during the
> first plots.

The setup opens at the next unfinished task. Use the four stage buttons to review
a previous task. Illustrations play automatically. Select an illustration to pause or resume it.

1. **Prepare printer.** Home with the pen and holder removed. On a connected
   Klipper profile, select **Home XYZ** for one confirmed homing cycle.
   Confirm the move at the machine. Then mount the empty holder.
   Check the bed dimensions before choosing **Move to bed centre**. This assumes
   the front left is the origin. If Z is below 5 mm the head rises to 5 mm first.
   Check the entire route and raise further beforehand if needed. Wait until
   motion has stopped before fitting the pen. Bed size never expands travel limits.
2. **Set pen height.** Record first contact and lift together. You can copy each Z
   reading from a connected Klipper printer after checking it physically.
   Choose a thickness preset or enter a measurement. Paper weight is only
   an estimate of thickness. A4 specifies dimensions, not thickness.
3. **Position paper.** Record the pen and nozzle positions at the same mark to
   calculate the offset, or enter measured values. **Make dot and lift** uses
   the measured first contact without extra pressure. It records the head
   position and returns to the starting height. Centre the cold nozzle over
   the dot with the arrows. **Lower briefly to check** holds for two seconds
   with the pen 0.4 mm above measured contact, then returns. This does not
   detect or target nozzle contact. Check the mark visually before saving.
   Both actions need the original pen and test paper, verified contact and
   clearance, and a starting height at or above lift within 10 mm of drawing Z.
   Tap or drag on the bed to preview a straight move. Check the dashed path
   for obstacles and confirm **Move to target**. InkPlot accounts for the saved
   pen offset. Fine-tune with the X/Y buttons and check the actual tip before
   recording a corner. Up points to the back of the bed and down to the front.
   Orange areas are outside the tip range. This range combines the measured
   head limits, firmware limits and pen offset. Check the limits in this step
   if they still refer to an older bed size. Never assume the whole bed is safe.
   The hollow circle marks the nozzle, the red dot marks the tip. Their separation
   shows the measured offset. A tip to the right of the nozzle leaves a strip
   on the left unreachable. A tip in front leaves a strip at the back.
   The diagram cannot measure the holder body, clips or other obstacles.
   Reduce the nozzle limits where necessary and confirm the plotting area again.
   Once the raised tip is above the first sheet's top-left corner, use its live position
   to save the origin. Subsequent sheets can use a saved alignment from Plot Studio.
4. **Test the plot.** Open a single sheet for the measurements and handwriting.
   Preview and dry-run it before checking the paper. Confirm the results yourself.

The detailed checklist below describes the individual measurements. Experienced
users can open the setup tools directly.

## Measure contact on a spare sheet

Use **Set pen height** for a new holder or paper. Use a copy of the printer
profile for a different combination and name it for the pen, holder and paper.
Record the actual paper thickness. Leave the pen out during homing.
Follow the setup checklist and the holder manufacturer's clearance requirements.

1. With the machine cold, position the raised pen over a secured sacrificial
   sheet. Keep the whole holder clear of fixtures. With Moonraker, the guide
   offers an upward step before inserting the pen, small contact and lift
   steps, and X/Y steps at or above the saved lift height. The printer must be
   cold, homed and idle. Orange-bordered arrow buttons move immediately, one
   step per tap. Watch the entire path. Target moves and automatic dips require
   a separate confirmation. Use the printer controls if there is
   no connection.
2. Approach in small deliberate steps. The guide offers 0.1 and 0.05 mm steps.
   Watch for first contact. The printer cannot detect it. Stop immediately
   if anything binds. Never probe for a hard stop. Live movement cannot go
   below a saved drawing height. During first contact, watch the tip and stop at first touch.
3. Record first contact and a higher absolute travel Z. Allow at least 0.5 mm
   above first contact in the guide, and more where needed for real clearance.
   Keep compensation at zero for rigid holders. For a compliant holder, enter
   only separately verified spring travel within the holder's specifications.
   The 0.2 mm software cap is not a recommended amount or a force measurement.
4. Raise before travelling. Repeat at several positions. Stop and investigate
   any unevenness. Confirm only after observing both contact and clearance.
   Save in InkPlot. This does not write firmware offsets or macros.
5. [Position the paper](plotting.md#position-a-sheet) and verify a raised
   boundary run before trying ink. The calibration page contains short lines,
   distance marks, a square, a circle and text. Use a copy in the editor to
   isolate a short line first. Inspect for skipping, dragging or indentations.
   If a line fails, stop and check ink, holder, thickness and surface. Never
   compensate for a missing line by increasing pressure.

Thicker media raise both heights by the additional thickness when chosen in
Plot Studio. Never assume a previous contact measurement fits new stock.

## What InkPlot never does

- It never heats the hotend or the bed and never extrudes. The safety check rejects
  heating commands (`M104`, `M109`, `M140`, `M190`, chamber and PID-tuning commands)
  and any move with an `E` axis, including inside your own start, end and pen-change
  G-code.
- It never homes (`G28`) unless you enable **Allow homing** in the profile. Homing with
  a pen installed can crash the pen into the bed.
- It never sends anything to a printer on its own. You copy the exported file to the
  printer yourself (SD card, OctoPrint, …), or, with an optional
  [printer connection](printer-connections.md), upload and start it with a click.
  Uploading never starts a plot.
- It never exports executable G-code while calibration data is missing or the plot
  would leave the safe area.

## Coordinates in one paragraph

Page coordinates are millimetres from the page's top-left corner, with Y pointing
down. The printer moves its **nozzle**; the pen sits next to it. The **pen offset**
is *pen position − nozzle position*. The **paper origin** is the pen position when it
is over the page's top-left corner. The **X/Y direction** settings say which way
page X and page Y run on the bed. On the Sidewinder X1, page Y usually runs towards
the front of the bed, which is machine −Y (`yDir = -1`).

```
nozzle = paperOrigin + direction × pagePosition − penOffset
```

## The steps

| # | Step | Required for plotting | Required for a dry run | Value recorded |
| --- | --- | --- | --- | --- |
| 1 | Home the printer without a pen | ✔ | ✔ | — |
| 2 | Mount the pen holder | | | — |
| 3 | Raise Z, then insert the pen | | | — |
| 4 | Find the pen contact height | ✔ | | `pen.zDown` |
| 5 | Set the pen-up height | ✔ | ✔ | `pen.zUp` |
| 6 | Measure the XY pen offset | ✔ | ✔ | `pen.offsetX/Y` |
| 7 | Set the paper origin | ✔ | ✔ | `paper.originX/Y` |
| 8 | Confirm the safe plotting area | ✔ | ✔ | machine limits |
| 9 | Plot test lines | | | — |
| 10 | Plot test squares | | | — |
| 11 | Plot test handwriting | | | — |

1. **Home without a pen.** For [Klipper manual homing](printer-connections.md#setting-up-klipper), remove the holder too. Remove the pen and home all axes from the printer's own
   menu. InkPlot's G-code assumes the printer was homed *before* the pen went in.
2. **Mount the holder** next to the hotend. Keep the hotend cold.
3. **Raise Z** within verified limits until the pen can be inserted safely with
   clearance above the bed and all fixtures.
4. **Contact height.** Put paper on the bed. Lower Z in the smallest controlled steps from the printer
   menu until the pen just marks the paper. Enter that Z as *pen down*. Do not add an arbitrary depth below contact. Also
   enter the thickness of that paper (0.1 mm for 80 g/m² office paper, the default):
   [paper types](plotting.md#paper-types) for card and envelopes are measured against
   it.
5. **Pen-up height.** Usually 1–2 mm above pen down. The pen must clear paper bumps,
   tape and clips. The safety check warns when the clearance is under 0.5 mm.
6. **XY offset.** Make a dot with the pen at a known nozzle position, then jog the
   nozzle over the dot. The offset is *pen − nozzle*. If the pen sits 30 mm to the
   left of the nozzle, the X offset is −30.
7. **Paper origin.** Jog until the **pen** is over the page's top-left corner and
   enter the pen position (nozzle position + offset). Check the X/Y directions: on
   the Sidewinder X1 with the page's top edge at the back of the bed, `xDir = 1`,
   `yDir = -1`.
8. **Plotting area.** Set the machine limits to the area the *nozzle* may reach with
   the holder mounted. The holder often makes the edges unreachable. Every exported
   move is checked against these limits.
9. **Test lines**: the *Create test page* button builds a page with 100 mm lines and
   ticks, a 50 mm square, a Ø 40 mm circle and a line of handwriting. Export a
   **dry run** first: it moves with the pen up so you can watch the path. Then plot
   it and measure: 100 mm must be 100 mm.
10. **Test squares**: the square must be square, and the circle round.
11. **Test handwriting**: check that the pen lifts cleanly between strokes and letters
    don't smear. Adjust pen-down depth and feeds if needed.

## Suggested starting values (Sidewinder X1)

| Setting | Template value |
| --- | --- |
| Writing feed | 30 mm/s |
| Travel feed | 60 mm/s |
| Z feed | 5 mm/s |
| Pen lift | 1–2 mm above contact |
| Bed / limits | 300 × 300 mm, Z 0–50 mm (narrow these in step 8) |
| Park position | X 10, Y 290 (lift 5 mm, then move) |
| Pen change | `M0` pause with a message on the display |
| New sheet (multi-page files) | `M0` pause with a message on the display |
| Acceleration / cornering (time estimate only) | 500 mm/s² XY, 100 mm/s² Z, junction deviation 0.013 mm (Marlin's default); read yours with `M503` |

These values come from typical passive pen-holder setups, not from a measured machine.

## Troubleshooting

- **Export button disabled**: Plot Studio lists the missing steps and failed checks.
- **"Moves leave the safe machine area"**: the paper origin, the directions or the
  offset are wrong, or the page doesn't fit the reachable area. Re-check step 7 with a
  dry run.
- **Pen drags between strokes**: raise the pen-up height.
- **Lines are faint or skip**: check ink flow, paper flatness and feed. Re-measure contact without forcing the tip.

## First physical test

**Manual checklist, unverified on hardware.** Use the [manufacturer's instructions](https://www.artillery3d.com/pages/3d-printing-user-support)
for your exact printer and the holder maker's fitting procedure. Stop if the mounting,
firmware behaviour or travel limits are uncertain. A simulation cannot detect collisions.

### Before enabling motion

- [ ] Locate the physical stop or accessible power switch. Keep hands away during
  motion. If the machine drags, stalls, heats unexpectedly or moves the wrong way,
  stop immediately using the machine controls and cut power if needed. Do not rely
  on a browser or network stop. Wait for all motion to cease before inspecting.
- [ ] With power off and the machine cold, inspect the mount, tip retention, cable
  slack and bed travel. Keep fixtures clear of the entire carriage and moving bed.
  Remove anything that could interfere with homing. If safe installation would
  require working on a powered carriage, stop and resolve the mounting method first.
- [ ] Use a single sheet of scrap paper secured flat. Follow steps 1–8 above.
  Home with no pen using the printer controls. Leave automatic homing off.
  If position is lost, remove the pen and start over.
- [ ] Record the pen, paper, offset, origin, directions, measured contact and absolute
  raised Z. Check clearance across the sheet and along the park route including the
  final lift to the lesser of pen-up plus 5 mm and the configured Z maximum.
  Verify both nozzle and pen paths. Save the profile. Never mark an untested step done.

### Increase the test area gradually

1. [ ] **Pen-up pass.** Draw a single 10 mm square well inside the measured area
   using one pen in the editor. In Plot Studio select the saved printer and turn on
   travel moves. Check start, corners, lifts and park. Export **Dry run** and inspect
   the file for pen-up travel throughout, including the first move. Leave custom
   commands empty. Check for unexpected homing, heat or extrusion. Transfer the
   reviewed file manually and supervise the entire pass. Stop at any contact.
2. [ ] **First ink.** After a clean dry run and verified contact, repeat with normal
   export for the same square. Measure both sides and diagonals. Look for drag
   marks or paper movement. If mirrored, check direction. If shifted, verify origin
   and offset. If skewed, check paper alignment and mechanics before continuing.
3. [ ] **Calibration sheet.** Use **Create test page** only if its whole path fits.
   Dry-run this larger job first, then compare both 100 mm axes, tick spacing,
   square and circle with the preview. Record actual dimensions and any deviation.
4. [ ] **Handwriting page.** Use a consented profile, a few repeated letters,
   punctuation and kana. Check fallback warnings, dots, clean lifts, spacing and
   legibility. Test vertical text separately. Repeat the dry run for each new layout.
5. [ ] **Complete letter.** Use one sheet and one pen. Check line endings, margins
   and every travel segment before a dry run and supervised ink pass. Defer pen
   changes and multi-page pauses until separately verified on the firmware.

For each pass record the commit, profile, media, preview stroke count, estimated
time, actual time, measured dimensions, smears and unexpected moves in a private
log. Change one setting at a time. After a stop check the mount and paper, re-home
without the pen, re-establish calibration and repeat the dry run before resuming.
