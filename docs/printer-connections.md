# Printer connections: OctoPrint and Moonraker

InkPlot can hand a plot straight to **OctoPrint** or to **Moonraker** (Klipper) instead of
you copying a G-code file. From Plot Studio you can upload it, start it, pause, resume
or stop it, and see how far the printer has got.

> Automated tests use simulated printers. A live read-only check covered Klipper
> status and subscriptions. Physical plotting and machine controls remain unverified.

## Turning it on

Connections are off until whoever runs the InkPlot server lists the hosts InkPlot may
contact. Set `INKPLOT_PRINTER_HOSTS` to the host names (or `host:port`) exactly as they
appear in the printer's address, separated by commas:

```bash
INKPLOT_PRINTER_HOSTS=octopi.local,192.168.1.20:7125 npm start
```

With Docker Compose, add it to `environment:`:

```yaml
    environment:
      INKPLOT_PRINTER_HOSTS: "octopi.local"
```

The InkPlot server needs to reach that host over the network. It is the server that
talks to the printer software, never the browser.

Open **Printers**, pick a profile and find **Printer connection**. Select a
permitted address or enter the full URL. Save and test the connection.
Uncheck **Enable connection for this profile** and save to disconnect without
deleting the address or key. This stops monitoring and clears pending upload
authorizations. It does not stop a running machine. Reconnect only when you
have checked its state. Each profile has its own connection settings.

Connection fields follow these conventions.

| Field | OctoPrint | Moonraker |
| --- | --- | --- |
| Address | `http://octopi.local/`, or with its path behind a proxy, e.g. `https://host/octoprint/` | `http://klipper.local:7125/` (7125 is Moonraker's usual port) |
| API key | An application key or the API key from OctoPrint's settings | Only needed if Moonraker's `[authorization]` is on and the InkPlot server is not one of its `trusted_clients` |

**Save**, then **Test connection**. The test reads OctoPrint's version and job state, or
Moonraker's server info. It reports whether the printer software is ready, for example
whether Klipper is running.

## Setting up Klipper

1. Enable the [server login](security.md) or restrict access to a trusted local machine.
   Anyone with access to the app can operate configured printers. Use HTTPS on shared networks.
   Add only a trusted printer host and port to the allowlist above. Use a stable address and
   trusted DNS. Keep the printer API off the public internet.
2. Select **Klipper** in the printer profile and save. Select **Moonraker**, enter its
   base address and optional API key, save the connection and test it. Enter the key
   again when changing the endpoint or backend. The server needs WebSocket access to
   the same base path. The dashboard reconnects automatically and waits for a new snapshot.
3. Check the hostname, firmware, homed axes and machine travel. Klipper reports
   toolhead coordinates. **Ready** means Klipper is running. It says nothing about
   clearance. Measure the holder offset, clamps, paper origin, safe rectangle, park
   point and Z range yourself. Enter them in [calibration](printer-calibration.md).
   Reported travel never overwrites these values. If discovery fails, edit the profile
   manually. Remote movement still requires fresh telemetry.
4. For optional homing, first inspect the machine's homing sequence, probe and endstops.
   Remove the **pen and holder**. Select **Home XYZ** in the guide or open **Move and measure**.
   Confirm the full travel path for that one homing operation. Individual
   axes are offered for supported kinematics. Z alone requires homed X and Y.
   Custom homing overrides block this control. A configured safe Z home may move XY too.
5. Establish safe initial heights manually. Save measured Z at rest for contact and
   clearance, then reconfirm both calibration steps. Jogging requires dry-run calibration.
   An arrow tap sends one step immediately. Start with the smallest increment. XY requires pen clearance. Z steps are limited to
   1 mm and 2 mm/s, XY to 10 mm and 20 mm/s, with lower profile limits respected.
   Jogging cannot descend below the saved contact height. Use the printer's own controls
   for initial positioning outside the calibrated envelope.
6. Start with one pen and one sheet. Review the simulation, upload a dry run, review the
   file and complete the checklist. Stay beside the machine with a physical stop available.
   Do not operate it from another client at the same time. Other software can change state
   between a check and a command. After a timeout, inspect the machine before any further action.

### What the dashboard checks

The server reads the current state again before motion. Starts require idle status,
homed XYZ, profile limits inside machine travel, a known in-range position, matching
G-code and toolhead coordinates, zero homing offsets and 100% speed. The nozzle and
bed must report zero targets and at most 40 °C. This is a conservative software
threshold. Check for residual heat in person. Missing data, extra unsupported heaters
or overridden motion commands can block operation. An active mesh or offsets may
prevent a match. InkPlot never changes the printer configuration to compensate.

Klipper files use a fixed sequence including `TURN_OFF_HEATERS`, millimetres, absolute
coordinates, a lift before travel, a raised park and a final motion wait. They skip
custom profile blocks and leave motors enabled. Firmware idle timeouts still apply.
Before running an exported file independently, repeat the checks yourself.

Progress follows bytes read. Remaining time extrapolates from print duration and
progress, so it can vary substantially. Optional webcam viewing uses MJPEG or refreshes JPEG snapshots
about once per second. Only same-origin `/webcam/?action=snapshot` or `?action=stream` endpoints (including
numbered webcams) are accepted. No credentials are forwarded. A separate camera host,
a WebRTC-only stream or an unsupported path stays unavailable.

## Sending and plotting

In Plot Studio choose the printer, then **Upload dry run** or **Upload plot** in
**Send to printer**. With **All pages** selected, the pages go as one file that waits
before each new sheet (see [plotting.md](plotting.md)). Uploading starts nothing.
Files are named `inkplot-<document>.gcode`; Moonraker adds a unique suffix and keeps them in the `inkplot` folder
of its G-code files.

**Start…** opens a checklist: the paper is fixed at the calibrated position, the pen
holder is fitted as during calibration, nothing is in the way, and you stay at the
printer. The plot starts when all four are ticked.

### Checks on the InkPlot server

The server does not trust the browser. Before it uploads a file it checks it again
against the printer profile stored on the server:

- no command the G-code inspector calls dangerous (heating, extrusion, probing, tool or
  filament changes, firmware settings), and no homing unless the profile allows it;
- every move stays inside the machine limits and every speed within the maximum
  speeds;
- nothing makes the position unknowable: arcs (`G2`/`G3`), `G92` on X, Y or Z, inches
  (`G20`), or relative moves before the position is known;
- the calibration is complete for what the file does: everything for plotting, the
  motion data for a dry run.

It starts only the file it uploaded last for that printer, only once, within a day,
and only if the printer profile has not changed since the upload. To plot the same file
again, upload it again.

### Sheets and pauses

Before each new sheet, InkPlot's files park the head with the pen up and then run the
profile's **New sheet** G-code:

- **Marlin through OctoPrint:** the default ends with `M0`. With OctoPrint's default
  settings, `M0` and `M1` pause OctoPrint's job and are not passed on to the printer.
  This comes from OctoPrint's source code (its *Pausing commands* and *Blocked
  commands*); it has not been tried with a real OctoPrint. The printer's display shows
  the `M117` message. Insert the sheet, then press **Resume** in InkPlot or in OctoPrint.
  If you changed those two settings, check the behaviour with a dry run first.
- **Klipper through Moonraker** uses built-in `[pause_resume]`. InkPlot lifts, parks
  and waits for queued moves before a planned `PAUSE`. Wait for the head to stop.
  Fit the next pen at the same height or replace the sheet, check clearance and resume.
  A manual pause mid-stroke may leave the tip on the paper. Do not move the head
  manually while paused. Resume can return to the saved position.

**Custom macros** for `PAUSE`, `RESUME` or `CANCEL_PRINT` may retract filament,
heat or move unexpectedly. InkPlot never runs those custom controls. With a
complete set of [Klipper command aliases](https://www.klipper3d.org/Config_Reference.html#gcode_macro)
named `PAUSE_BASE`, `RESUME_BASE` and `CANCEL_PRINT_BASE`, InkPlot can call
the original commands directly for an InkPlot job. It checks the mapping and
job identity again before each request. Alias overrides or missing controls
block this route. After a server restart, the job is no longer recognised.

**Pause and cancel may leave the tip on the paper.** Neither is an emergency
stop. Keep the hardware stop accessible. Do not reposition a paused printer.
Files with planned pauses still require unmodified native controls. Otherwise
use one pen and sheet per job. InkPlot does not rewrite macros.

Plot Studio recognises a pause before a new sheet and says which sheet to insert.

### Pausing and stopping

- **Pause** stops after the moves the printer has already queued. Whether the pen lifts
  depends on the printer software:
  - OctoPrint runs its *After print job is paused* script, and *Before print job is
    resumed* before it continues. OctoPrint's documentation has an example that lifts the
    head on pause and returns on resume. With a pen holder on the print head, lifting the
    head lifts the pen.
  - Klipper's built-in pause does not guarantee a lift.
- **Stop** runs OctoPrint's *After print job is cancelled* script or Klipper's
  `CANCEL_PRINT`. Those are written for 3D printing: check that they do not heat,
  extrude or move somewhere the pen holder could hit.

The printer reads a few moves ahead of the pen, so "reading stroke 423" means the pen is
at stroke 423 or a few strokes before it. After a pause or a stop, **Continue from
stroke 423** sets up [continuing an interrupted plot](plotting.md#continuing-an-interrupted-plot)
on the right page. Compare the preview with the paper and go back a few strokes if
needed.

## Security

- The address must be on `INKPLOT_PRINTER_HOSTS`, checked again on every request. The
  address may not contain a user name, password, query or fragment. Redirects are not
  followed. Requests time out after 10 seconds (uploads after 2 minutes), and answers
  over 1 MiB are refused except for bounded file verification and MJPEG (64 MiB each).
  Manual motion has a 90-second timeout. These timeouts do not stop the printer.
- Moonraker starts require the same SHA-256 file digest and consume the start permission
  before dispatch. Job controls require the same active filename started in this
  server session. After a server restart use the printer's own controls. Reconnection
  never restarts, resumes or repeats a command.
- API keys are stored in `printer-links.json` in the data directory, readable only by
  the server's user. They are never sent back to browsers and are **not** included in
  backups: after restoring a backup elsewhere, set the connection up again.
- The server refuses changes that browsers mark as coming from another website. A page
  you visit cannot make your browser start a plot. See [security.md](security.md).

## Errors

| Message | What to check |
| --- | --- |
| … is not one of the printer hosts this server allows | Add the host (with port, if the address has one) to `INKPLOT_PRINTER_HOSTS` and restart InkPlot |
| … does not answer | The address, the network between the InkPlot server and the printer, and whether the printer software runs |
| … refused access (HTTP 401/403) | The API key |
| … answered with a redirect | Use the final address, e.g. with `https://` or the trailing path |
| … cannot do this now | The printer software refused, for example because it is already printing or not connected to the printer; its reason is shown |
| The InkPlot server did not send this file | The listed problems; usually the printer profile changed. Rebuild the plot in Plot Studio |
