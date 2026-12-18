# Printer calibration

InkPlot refuses to export executable G-code until a printer profile is calibrated.
This page explains the eleven calibration steps in **Printers → Calibration**, using
the Artillery Sidewinder X1 with a passive pen holder as the example.

> **Status:** the walkthrough and the safety gating are implemented and tested in
> software. No InkPlot G-code has been run on a physical Sidewinder X1 yet, so treat
> every suggested value as a starting point and stay next to the machine during the
> first plots.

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

1. **Home without a pen.** Remove the pen and home all axes from the printer's own
   menu. InkPlot's G-code assumes the printer was homed *before* the pen went in.
2. **Mount the holder** next to the hotend. Keep the hotend cold.
3. **Raise Z** by about 10 mm, then insert the pen so its tip sits a few millimetres
   above the bed.
4. **Contact height.** Put paper on the bed. Lower Z in 0.1 mm steps from the printer
   menu until the pen just marks the paper. Enter that Z as *pen down*. A passive
   holder needs a little pressure: 0.1–0.3 mm below first contact is typical. Also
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
- **Lines are faint or skip**: lower the pen-down Z in 0.1 mm steps, or slow the writing feed.
