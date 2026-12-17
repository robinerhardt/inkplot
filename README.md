# InkPlot

InkPlot is a self-hosted, open-source document editor, handwriting studio and
pen-plotter controller. You write or import pages, render text in a real person's
handwriting (with that person's consent), and plot the result with a pen mounted on a
3D printer or a plotter. Everything runs locally: no cloud services, accounts or
telemetry.

The first target machine is an **Artillery Sidewinder X1** (stock Marlin) with a
passive pen holder; the pen is lifted with the Z axis.

> **Status: early development (milestone 1), private repository.** This README lists
> only what exists. See [docs/roadmap.md](docs/roadmap.md) for the status of every
> feature (implemented and tested / implemented but not verified / experimental /
> planned).

## What works today

- **Core engine** (`packages/core`, tested): mm-based document model, SVG import with
  sanitising, native Goodnotes stroke extraction (verified against a real notebook),
  handwriting profile format, variant-based handwriting layout, single-line Hershey
  fonts, the plot pipeline (geometry → optimisation that keeps handwriting order →
  device-independent plot program → simulation), and G-code export for
  Marlin/Klipper/GRBL behind safety checks and calibration gating.
- **Server** (`apps/server`, tested): local file storage, backup and restore, upload
  limits and security headers.
- **Web app** (`apps/web`): in progress.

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
