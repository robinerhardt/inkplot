<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/inkplot-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/inkplot-logo-light.svg">
    <img src="docs/assets/brand/inkplot-logo-light.svg" alt="InkPlot" width="290">
  </picture>
  <h1>Plot documents in your own handwriting.</h1>
  <p>Write a few samples, paste a letter and preview the strokes before you plot.<br>
  InkPlot runs on your computer or home server without telemetry, a cloud account or an AI subscription.</p>
  <p>English · Deutsch · 日本語</p>
  <p><a href="#features">Features</a> · <a href="#file-formats">File formats</a> · <a href="#quick-start">Quick start</a> · <a href="#hardware">Hardware</a> · <a href="docs/ja/README.md">日本語ガイド</a></p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/editor-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/editor-light.png">
  <img src="docs/assets/editor-light.png" alt="Mount Fuji at sunrise on a Japanese postcard in the InkPlot editor">
</picture>

*“We saw Fuji at sunrise.” またいっしょにこようね。 — “Let’s come back together.”*

## Features

- **Guided profile creation.** Turn existing notes into a stroke profile with an external AI assistant of your choice. Compare new writing with your samples and refine individual letters. [See the workflow](docs/handwriting-guide.md).
- **Local handwriting capture.** Write with a [tablet pen](docs/tablet.md) or [import existing handwriting](docs/imports.md). Label a word, correct the suggested character splits and save the strokes to a profile. Several samples per letter let InkPlot vary the shape, spacing and slant.
- **Letters and layouts.** Paste text into [Letter Studio](docs/letters.md), choose stationery or arrange text and drawings in the editor. Japanese layouts support vertical writing, manuscript paper and furigana.
- **Plot preview.** Simulate the pen path and travel moves. Map colours to one or more pens, check paper alignment, save a plot file or connect to OctoPrint or Moonraker.
- **Local storage.** Edit offline and sync when your server is available again. Schedule local backups and review changes before restoring.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/comparison-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/comparison-light.png">
    <img src="docs/assets/comparison-light.png" width="520" alt="We saw Fuji at sunrise in a standard single-line font above and a handwriting profile below">
  </picture>
</p>

The top line uses a built-in single-line font. The blue line uses a handwriting profile. All [screenshots](docs/testing.md#screenshots) use fictional documents and synthetic samples generated from Hershey fonts.

| [Handwriting](docs/handwriting-format.md) | [Letter studio](docs/letters.md) | [Plot simulation](docs/plotting.md) |
| --- | --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/handwriting-dark.png"><source media="(prefers-color-scheme: light)" srcset="docs/assets/handwriting-light.png"><img src="docs/assets/handwriting-light.png" alt="Captured variants and generated script"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/letter-dark.png"><source media="(prefers-color-scheme: light)" srcset="docs/assets/letter-light.png"><img src="docs/assets/letter-light.png" alt="A letter laid out on A4"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/plot-dark.png"><source media="(prefers-color-scheme: light)" srcset="docs/assets/plot-light.png"><img src="docs/assets/plot-light.png" alt="Completed postcard simulation with distance and time estimates"></picture> |

## From notes to a letter

Open **Handwriting** and choose your languages and samples. Download the
[toolkit](ai-toolkit/README.md), copy your prompt and give both to an assistant
that can inspect files and run code. Drop the returned profile into InkPlot,
try a new sentence and save it to start your first letter.

InkPlot sends nothing to AI providers. You decide what to share. For a fully
local workflow, capture or label strokes directly in InkPlot.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/guide-dark.png">
  <img src="docs/assets/guide-light.png" width="760" alt="Choosing handwriting sources and practice text in the profile guide">
</picture>

## File formats

**Start with PDF** for Word, Pages, LibreOffice, Typst, LaTeX or Notability. Export with selectable text and embedded fonts. For original Goodnotes pen strokes, try the native notebook first.

| Format | Import | Export |
| --- | --- | --- |
| PDF | Editable lines or a letter draft in your chosen handwriting. Combine text with plottable vectors and reference images. | True-size vector pages |
| Goodnotes | [Native strokes and supported shapes](docs/goodnotes-format.md) from compatible notebooks | — |
| SVG | Plottable geometry with outline and hatch options | Pen paths |
| PNG, JPEG | Reference image or [experimental line tracing](docs/imports.md#trace-a-scan) | — |
| Plain text | Editable text | — |
| InkPlot JSON | Projects, handwriting profiles and styles | Projects, profiles and styles |
| G-code | Read-only inspection | Dry runs and calibrated plots |

Select pages and review the [import preview](docs/imports.md). PDF reading order, columns and vertical text can shift. Scans have no editable text without a text layer. Tracing estimates lines and cannot recover the original pen order. Reference images never plot.

## Quick start

InkPlot runs in a browser. Install Docker with Compose on the computer that will store your files. On Windows or macOS, start Docker Desktop first.

1. Download the repository using **Code → Download ZIP** and extract it, or clone it with Git.
2. Open a terminal in the folder containing [docker-compose.yml](docker-compose.yml) and run the following commands. The first build downloads dependencies.

   ```sh
   mkdir inkplot-data
   docker compose up -d --build
   docker compose ps
   ```

3. Once the service is healthy, open [localhost:8787](http://localhost:8787). Choose **Write a letter** to try a built-in font or **Import file** to start with a document.

Run `docker compose down` to stop InkPlot. Documents and profiles stay in `inkplot-data`. Keep that folder when updating and back it up separately.

**The default installation has no login.** Keep the local port binding. Before connecting from another device, configure HTTPS and a password or authenticated proxy using the [security guide](docs/security.md).

<details>
<summary>Troubleshooting</summary>

- If the page stays unavailable, check `docker compose logs --tail=50 inkplot`. If port 8787 is in use, change the mapping to `127.0.0.1:8788:8787`, run `docker compose up -d` and open port 8788.
- On Linux, grant UID 1000 write access to the data folder or set `user:` in Compose to its owner's numeric UID and GID.

</details>

## Hardware

InkPlot includes a passive pen-holder profile for the Artillery Sidewinder X1 and generic profiles for Marlin, Klipper and GRBL. Optional [OctoPrint and Moonraker connections](docs/printer-connections.md) are disabled by default. Upload and start are separate actions.

With [Klipper](docs/printer-connections.md#setting-up-klipper), check live positions, temperatures and job progress, jog calibrated axes and save measured pen heights. Custom pause macros can restrict job controls and pen changes.

**Physical plotting has not yet been validated.** [Calibrate your machine](docs/printer-calibration.md), check the simulated path and start with a supervised [pen-up dry run](docs/printer-calibration.md#first-physical-test).

## Guides

[Import and train](docs/imports.md) · [Japanese writing](docs/ja/README.md) · [Plotting](docs/plotting.md) · [Configuration](.env.example) · [TrueNAS Community Edition](docs/truenas.md) · [Roadmap and test status](docs/roadmap.md) · [Changelog](CHANGELOG.md)

## Development and license

For development, use Node.js 24. Run `npm ci`, then `npm run dev:server` and `npm run dev` in separate terminals. See [testing](docs/testing.md), [CI](https://github.com/robinerhardt/inkplot/actions/workflows/ci.yml), [architecture](docs/architecture.md), [branding](docs/brand.md), [contributing](CONTRIBUTING.md) and [repository rules](AGENTS.md).

Copyright © 2026 Robin Erhardt and InkPlot contributors. [GNU AGPL v3 only](LICENSE), without warranty. For modified versions offered over a network, provide corresponding source to users via `INKPLOT_SOURCE_URL`. Your documents, handwriting and plot files remain yours. See [third-party notices](THIRD_PARTY_NOTICES.md).
