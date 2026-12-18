<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/inkplot-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/inkplot-logo-light.svg">
    <img src="docs/assets/brand/inkplot-logo-light.svg" alt="InkPlot" width="290">
  </picture>
  <h1>Plot documents in your own handwriting.</h1>
  <p>Write a few samples, paste a letter and preview the strokes before you plot.<br>
  InkPlot runs on your computer or home server without AI, telemetry or a cloud account.</p>
  <p><a href="https://github.com/robinerhardt/inkplot/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/robinerhardt/inkplot/actions/workflows/ci.yml/badge.svg?branch=main"></a> &nbsp; <code>AGPL-3.0-only</code> &nbsp; <code>EN · DE · 日本語</code></p>
  <p><a href="#quick-start">Quick start</a> · <a href="#compatibility">Compatibility</a> · <a href="docs/ja/README.md">日本語ガイド</a> · <a href="docs/roadmap.md">Roadmap</a> · <a href="CHANGELOG.md">Changelog</a></p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/editor-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/editor-light.png">
  <img src="docs/assets/editor-light.png" alt="Mount Fuji at sunrise on a Japanese postcard in the InkPlot editor">
</picture>

*“We saw Fuji at sunrise.” またいっしょにこようね。 — “Let’s come back together.”*

## From a sample to a page

1. **Write a few samples.** In Handwriting Studio, choose a character and write it several times. Choose a saved document under **Character set** to practise just the letters you need.
2. **Lay out the page.** Paste text, choose [stationery](docs/letters.md) and check for missing characters. Japanese layouts support vertical writing and furigana. You can also add drawings or import SVG, PDF and [Goodnotes strokes](docs/goodnotes-format.md).
3. **Check the pen path.** Watch the simulation and export an SVG or a life-size PDF. G-code export requires [calibration](docs/printer-calibration.md) and safety checks.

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

## Quick start

Install Docker with Compose. With access to this private repository, open a terminal and run the following commands. The first build downloads dependencies and creates a local image.

```sh
git clone https://github.com/robinerhardt/inkplot.git
cd inkplot
mkdir -p inkplot-data
docker compose up -d --build
docker compose ps
```

Open [localhost:8787](http://localhost:8787) and choose **Write a letter**. You can start with a built-in font. To stop the app, run `docker compose down`. Your files stay in `./inkplot-data`.

- **Permission denied on Linux?** Give the container user (UID 1000) write access to the data folder or set `user:` in [Compose](docker-compose.yml) to the folder owner's numeric UID and GID.
- **Page won't open?** Check `docker compose logs --tail=50 inkplot`. If port 8787 is busy, change the mapping to `127.0.0.1:8788:8787`, run `docker compose up -d` and open port 8788.
- **TrueNAS SCALE** — Follow the [installation guide](docs/truenas.md) for private image transfer, dataset permissions, login and backups.

**The default installation has no login.** Keep the loopback binding. For LAN access, configure HTTPS and a password or authenticated reverse proxy first. See [configuration](.env.example) and [printer connections](docs/printer-connections.md).

## Compatibility

**No physical hardware has been verified.** Start with the [Sidewinder X1 test checklist](docs/printer-calibration.md#first-physical-test).

| Target | Tested in software | Still unverified |
| --- | --- | --- |
| Artillery Sidewinder X1 · Marlin | Pen-holder profile, calibration gate and export | Physical clearance, Z lift and sheet changes |
| Other Marlin, Klipper and GRBL machines | Generic profiles and G-code output | Machine-specific limits and firmware behaviour |
| OctoPrint and Moonraker | Simulated servers, upload and job controls | Live connections and physical jobs |
| Desktop, iPad and phone | Chromium and WebKit browser tests | Physical iPad, Pencil and native IME input |

## FAQ

**Where does my handwriting go?** Samples stay on your server and in enabled [offline copies](docs/tablet.md) and backups. Only capture handwriting with consent. InkPlot needs no model or external handwriting service.

**What if a character is missing?** The studio marks fallback strokes and reports gaps. For more kanji you can [import KanjiVG locally](docs/ja/README.md) or capture the characters you need.

**Will previewing start my printer?** No. Printer connections are off by default. Upload and start are separate actions. See the [plotting guide](docs/plotting.md) before running a job.

## Development and license

Use Node.js 24. Run `npm ci`, then `npm run dev:server` and `npm run dev` in separate terminals. See [testing](docs/testing.md), [architecture](docs/architecture.md), [branding](docs/brand.md), [contributing](CONTRIBUTING.md) and [repository rules](AGENTS.md).

Copyright © 2026 Robin Erhardt and InkPlot contributors. [GNU AGPL v3 only](LICENSE), without warranty. For modified versions offered over a network, provide corresponding source to users via `INKPLOT_SOURCE_URL`. Your documents, handwriting and plot files remain yours. See [third-party notices](THIRD_PARTY_NOTICES.md).
