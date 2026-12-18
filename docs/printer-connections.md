# Printer connections: OctoPrint and Moonraker

InkPlot can hand a plot straight to **OctoPrint** or to **Moonraker** (Klipper) instead of
you copying a G-code file. From Plot Studio you can upload it, start it, pause, resume
or stop it, and see how far the printer has got.

> **Status:** tested against simulated OctoPrint and Moonraker servers, in automated
> tests and by hand in the browser. It has **not** been used with a real OctoPrint, a real
> Moonraker or a printer yet. Try a dry run first, and stay at the printer.

## What InkPlot does and does not do

It does:

- upload a plot or a dry run, built exactly like the G-code export, **without starting it**;
- start the file it just uploaded, after you tick a short checklist;
- pause, resume and stop the job, each on a click (resuming and stopping ask first);
- show the job's state, how much of the file the printer has read and which stroke it
  is reading, and set up continuing from that stroke after a pause or a stop.

It does not:

- start anything by itself, or send anything to the printer you did not click;
- connect OctoPrint to the printer, home, heat, or send single commands;
- change OctoPrint's or Klipper's settings.

While Plot Studio shows a printer with a connection, InkPlot asks for the job status
every 3 seconds during a job and every 10 seconds otherwise. These requests only read.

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

Then open **Printers**, pick the printer and fill in **Printer connection**:

| Field | OctoPrint | Moonraker |
| --- | --- | --- |
| Address | `http://octopi.local/`, or with its path behind a proxy, e.g. `https://host/octoprint/` | `http://klipper.local:7125/` (7125 is Moonraker's usual port) |
| API key | An application key or the API key from OctoPrint's settings | Only needed if Moonraker's `[authorization]` is on and the InkPlot server is not one of its `trusted_clients` |

**Save**, then **Test connection**. The test reads OctoPrint's version and job state, or
Moonraker's server info. It reports whether the printer software is ready, for example
whether Klipper is running.

## Sending and plotting

In Plot Studio choose the printer, then **Upload dry run** or **Upload plot** in
**Send to printer**. With **All pages** selected, the pages go as one file that waits
before each new sheet (see [plotting.md](plotting.md)). Uploading starts nothing.
Files are named `inkplot-<document>.gcode`; Moonraker keeps them in the `inkplot` folder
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
- **Klipper through Moonraker:** the default is `PAUSE`, which needs `[pause_resume]`
  (Mainsail and Fluidd configurations include `PAUSE`, `RESUME` and `CANCEL_PRINT`
  macros). InkPlot's **Resume** runs Moonraker's resume, which calls `RESUME`.

Plot Studio recognises a pause before a new sheet and says which sheet to insert.

### Pausing and stopping

- **Pause** stops after the moves the printer has already queued. Whether the pen lifts
  depends on the printer software:
  - OctoPrint runs its *After print job is paused* script, and *Before print job is
    resumed* before it continues. OctoPrint's documentation has an example that lifts the
    head on pause and returns on resume. With a pen holder on the print head, lifting the
    head lifts the pen.
  - Klipper's `PAUSE` macros usually lift and park the head.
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
  over 1 MB are refused.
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
