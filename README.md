<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/inkplot-logo-dark.svg">
    <img src="docs/assets/brand/inkplot-logo-light.svg" alt="InkPlot" width="290">
  </picture>
  <h1>Your handwriting. Your printer. Your privacy.</h1>
  <p>Turn a typed letter into pen strokes, preview every line and take it to paper.<br>
  InkPlot runs on your own computer or home server. No AI, cloud account or telemetry.</p>
  <p><a href="https://github.com/robinerhardt/inkplot/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/robinerhardt/inkplot/actions/workflows/ci.yml/badge.svg?branch=main"></a> &nbsp; <code>AGPL-3.0-only</code> &nbsp; <code>EN · DE · 日本語</code></p>
  <p><a href="#quick-start">Quick start</a> · <a href="#compatibility">Compatibility</a> · <a href="docs/ja/README.md">日本語ガイド</a> · <a href="docs/roadmap.md">Roadmap</a> · <a href="CHANGELOG.md">Changelog</a></p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/editor-dark.png">
  <img src="docs/assets/editor-light.png" alt="A mountain postcard in the editor with the same greeting in a single-line font above and synthetic handwriting below">
</picture>

*One greeting, two pens. The lower line uses a synthetic profile generated from Hershey Script. All [screenshots](docs/testing.md#screenshots) use generated data.*

## From a sample to a page

1. **Capture a few letters.** Write several versions of each character in Handwriting Studio. InkPlot chooses among those strokes and varies spacing and slant. You can repeat a result with the same seed.
2. **Compose the page.** Paste text, choose [stationery](docs/letters.md) and review missing characters. Add drawings or import SVG, PDF or [Goodnotes strokes](docs/goodnotes-format.md). Japanese layouts include vertical writing and furigana.
3. **Preview the pen.** Watch the simulation, inspect travel moves and export SVG or a true-size PDF. Executable G-code requires [calibration](docs/printer-calibration.md) and safety checks.

| [Handwriting](docs/handwriting-format.md) | [Letter studio](docs/letters.md) | [Plot simulation](docs/plotting.md) |
| --- | --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/handwriting-dark.png"><img src="docs/assets/handwriting-light.png" alt="Captured variants and generated script"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/letter-dark.png"><img src="docs/assets/letter-light.png" alt="A letter laid out on A4"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/plot-dark.png"><img src="docs/assets/plot-light.png" alt="Completed postcard simulation with distance and time estimates"></picture> |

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
- **TrueNAS SCALE?** On a Compose-capable installation, build from the checkout with an absolute dataset mount such as `/mnt/tank/inkplot:/data`. Grant the container UID write access in the dataset ACL. For an assigned apps UID/GID of 568, set `user: "568:568"`. The default port is local to the NAS. See [network access and backups](docs/security.md) before connecting from another device.

**The default installation has no login.** Keep the loopback binding. For LAN access, configure HTTPS and a password or authenticated reverse proxy first. See [configuration](.env.example) and [printer connections](docs/printer-connections.md).

## Compatibility

**No physical hardware has been verified.** InkPlot is in private development.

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
