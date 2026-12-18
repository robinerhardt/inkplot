# InkPlot

InkPlot is a self-hosted, open-source document editor, handwriting studio and
pen-plotter controller. You write or import pages, render text in a real person's
handwriting (with that person's consent), and plot the result with a pen mounted on a
3D printer or a plotter. Everything runs locally: no cloud services, accounts or
telemetry.

The first target machine is an **Artillery Sidewinder X1** (stock Marlin) with a
passive pen holder; the pen is lifted with the Z axis.

> **Status: early development, private repository.** This README lists only what
> exists. [docs/roadmap.md](docs/roadmap.md) gives the status of every feature.
> **No InkPlot G-code has been run on a physical printer yet**; plotting is verified
> in simulation and tests only.

## What works today

- **Editor**: millimetre-based pages and layers, shapes, freehand ink, text in a
  single-line font or in a captured handwriting, transforms with snapping and guides,
  undo / redo, and a plot preview that uses exactly the exporter's geometry.
- **Import**: SVG (sanitised; fills as outline, hatching or skipped), PDF pages as a
  reference picture or as plottable lines, native Goodnotes notebooks (stroke
  extraction verified against a real notebook), images as non-plotted references, and
  read-only G-code inspection.
- **Handwriting studio**: consent-gated profiles with several styles per person, a
  capture pad with pressure and timing, coverage and quality reports, and natural
  variation with reproducible seeds. Characters that aren't captured fall back to a
  single-line font (for kanji also to a KanjiVG copy you import yourself), and the
  fallback is always marked.
- **Letter studio**: paste a letter, pick a handwriting and stationery (letters,
  postcards, envelopes, Japanese formats with vertical writing), and get a multi-page
  document. Signatures come from a library that records consent; any document can
  become a template.
- **Plot studio**: animated simulation, time and distance estimates, safety checks, SVG
  and print-ready PDF export, dry-run and G-code export for Marlin / Klipper / GRBL, for
  one page or all pages at once. G-code export is blocked until the printer is
  calibrated.
- **Printer studio**: profiles with an Artillery Sidewinder X1 template and an
  11-step calibration walkthrough with a test page.
- **Server**: local file storage, a version history for documents and handwriting,
  automatic backups with restores that show what they change, an optional password, no
  accounts, no telemetry.
- **Tablets and offline use**: pen pressure and tilt where the browser reports them,
  palm rejection, an installable app, and offline editing. Changes made offline are
  synced later, and nothing is overwritten when the same item was changed elsewhere
  ([docs/tablet.md](docs/tablet.md); not yet tried on a real iPad).
- English, German and Japanese (日本語), light and dark themes.

## Run with Docker

```bash
docker compose up -d --build
```

Then open http://localhost:8787. Data is stored in `./inkplot-data`. Without a
password InkPlot has no login, so the Compose file only listens on localhost. To use it
from other devices, set `INKPLOT_PASSWORD` or put it behind a reverse proxy that asks
for a login; [docs/security.md](docs/security.md) explains both. The image is built for `linux/amd64` and `linux/arm64` (TrueNAS
SCALE, Raspberry Pi, Apple Silicon); configuration options are in [.env.example](.env.example).

On Linux hosts the container runs as uid 1000: create `./inkplot-data` owned by that
uid, or set `user:` in `docker-compose.yml` to match your host user. The image's
runtime layout has been tested without Docker; the image itself is built and
smoke-tested in CI.

## Development

Requires Node.js 24.

```bash
npm install
```

```bash
npm run dev:server
```

```bash
npm run dev
```

```bash
npm run check
```

## Documentation

- [docs/research.md](docs/research.md): survey of existing projects, formats and libraries
- [docs/architecture.md](docs/architecture.md): system design and data flow
- [docs/goodnotes-format.md](docs/goodnotes-format.md): what is known (and verified) about `.goodnotes`
- [docs/handwriting-format.md](docs/handwriting-format.md): the handwriting profile format
- [docs/printer-calibration.md](docs/printer-calibration.md): calibrating a printer for plotting
- [docs/plotting.md](docs/plotting.md): exports, several pages, pen changes, time estimates, stopping and continuing a plot
- [docs/printer-connections.md](docs/printer-connections.md): optional OctoPrint and Moonraker connections, off by default
- [docs/security.md](docs/security.md): threat model, privacy and protections
- [docs/tablet.md](docs/tablet.md): pens, palm rejection, installing the app and offline use
- [docs/roadmap.md](docs/roadmap.md): status of every feature
- [docs/ja/README.md](docs/ja/README.md): 日本語ユーザーガイド (user guide in Japanese)
- [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md): how to work on InkPlot

## Privacy

Handwriting profiles, documents and settings stay in the server's data directory.
Personal Goodnotes files, PDFs, handwriting profiles and other private data must never
be committed; `.gitignore` excludes them. Only digitise handwriting from people who
have agreed to it.

## License

Copyright (C) 2026 Robin Erhardt and InkPlot contributors.

InkPlot is free software: you can redistribute it and/or modify it under the terms of
the **GNU Affero General Public License, version 3 only** (`AGPL-3.0-only`), as
published by the Free Software Foundation. It is distributed WITHOUT ANY WARRANTY; see
[LICENSE](LICENSE) for details.

Because InkPlot is a network application, the AGPL requires anyone who runs a
**modified** version for other users over a network to offer those users the
corresponding source code. Set `INKPLOT_SOURCE_URL` to the location of your source;
the app shows it in Settings → About.

**Your content is yours.** The AGPL covers InkPlot's code, not what you make with it.
Your documents, imported files, handwriting profiles and samples, printer profiles and
generated SVG, PDF or G-code are **not** licensed under the AGPL by using InkPlot, and
the InkPlot authors claim no rights in them.

Third-party components, their licenses and how they are used are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
