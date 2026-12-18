# Security and privacy

InkPlot handles personal data (handwriting, private notebooks), parses untrusted files
and produces instructions for a moving machine. This page describes the threat model
and the protections in place. Report security problems privately to the maintainer;
do not open a public issue.

## Threat model

- **Deployment:** a single user or household on a trusted machine or LAN. InkPlot has
  **no authentication**. The server listens on `127.0.0.1` by default, and the Docker
  Compose file publishes it on localhost only. If you expose it, put it behind a
  reverse proxy with authentication and TLS.
- **Untrusted input:** imported files (SVG, Goodnotes, images, G-code, JSON profiles,
  backup archives) may be malformed or malicious.
- **Physical safety:** wrong G-code can crash a pen into the bed or drive an axis past
  its limits. Heating commands on a 3D printer can start a fire.

## Data and privacy

- All data stays in the server's data directory (`INKPLOT_DATA_DIR`, `/data` in
  Docker). There is no telemetry, no analytics, no update check and no external fonts.
  The only outbound requests are to printer software the operator allows (see below);
  without `INKPLOT_PRINTER_HOSTS` there are none. The Content-Security-Policy limits
  the browser to the InkPlot server itself (`connect-src 'self'`).
- **Printer connections** ([printer-connections.md](printer-connections.md)) are off
  unless `INKPLOT_PRINTER_HOSTS` lists hosts. Addresses must use one of those hosts, with
  no credentials, query or fragment. Redirects are not followed, requests time out, and
  answers over 1 MB are refused. API keys stay in `printer-links.json` (mode 0600) in the
  data directory: they are never returned to browsers and never included in backups.
- Handwriting profiles record the subject's consent (date and optional note). A
  profile cannot be created without confirming consent.
- **Copies in the browser:** for offline use, the web app keeps what it loads
  (documents, templates, handwriting profiles, printers, signatures, settings, the
  KanjiVG import) in the browser's IndexedDB on each device that opens it, until they
  are removed. Settings → *Offline on this device* switches this off per device and
  removes the copies; clearing the site's data does the same. The copies are only ever
  sent to the InkPlot server. The service worker keeps the app's own files only,
  never API answers. See [tablet.md](tablet.md).
- Deleted documents, templates, profiles and printers go to a trash folder inside the
  data directory rather than being erased immediately. Signatures are the exception:
  deleting one removes the file at once.
- **Signatures** have their own collection, apart from handwriting profiles:
  - A signature is only stored with a consent record: whose it is, and whether it is
    the user's own or stored with the signer's permission.
  - Signatures are never used to generate text, and they appear in a document only
    when someone inserts one in the editor or chooses one in the letter studio.
  - Placing someone else's signature needs a confirmation that they agree to that
    document.
  - Placed signatures are marked. The layer list names them, and Plot Studio warns
    that exports and plots reproduce them.
  - There are no accounts yet: anyone who can open the InkPlot server can use the
    saved signatures. The library says so, and backups include them.
- `.gitignore` and `.dockerignore` exclude data directories, Goodnotes files, PDFs,
  handwriting exports and secrets. Tests use synthetic fixtures only.

## Input handling

| Input | Protection |
| --- | --- |
| All API bodies | Size limit (`INKPLOT_MAX_UPLOAD_MB`), strict structural validation of every document, profile and printer, ids restricted to `[A-Za-z0-9_-]{1,64}` |
| SVG | Parsed with InkPlot's own XML parser and converted to geometry. Nothing is rendered as SVG markup. Scripts, event handlers, `foreignObject` and external references are dropped and reported. DTD entity declarations are rejected. `<use>` expansion and nesting depth are bounded. |
| Goodnotes (`.goodnotes`, ZIP) | Entry count and size limits, Apple LZ4 and protobuf decoders with bounds checks, no file is written from archive paths |
| Backup restore (ZIP) | Entry count, per-entry and total size limits checked before inflating. Impossible compression ratios rejected. Only the collection folders (`documents/`, `templates/`, `profiles/`, `printers/`, `signatures/`), `settings.json` and `kanjivg.json` with valid ids are used; all entries are validated before anything is written. |
| KanjiVG import (`.xml`, `.xml.gz`, `.svg`, `.zip`) | Read in the browser with regular expressions, not an XML parser (no entities, no external references): at most 200 MB in, 400 MB unpacked (gzip inflated in pieces and stopped at the limit, zip sizes checked before inflating), 20,000 characters, 80 strokes each, path data limited to path commands and numbers. The server validates the stored form again. |
| PDF | Read in the browser only, by pdf.js in a Web Worker (at most 128 MB, 50 pages per import, pictures up to 50 megapixels). pdf.js 6 evaluates no code from the PDF: no JavaScript, no XFA forms, no `eval` (the CVE-2024-4367 class of bug is gone). WebAssembly is not used, so the CSP needs no `wasm-unsafe-eval`. Character maps and image decoders come from InkPlot's own server; a PDF cannot make the browser load anything else. Only drawing operations are converted, through the same SVG importer and its limits. |
| Images | Kept as data URLs (≤ 12 MB), never decoded on the server |
| G-code import | Read-only inspection with a line limit; never sent anywhere |
| G-code sent to a printer | Built by the browser, then checked again on the server against the stored printer profile (`checkGcodeForPrinter`): no dangerous commands, every move inside the machine limits, speeds within the maximum, no arcs, `G92` on axes, inches or relative moves from an unknown position, calibration complete. At most 64 MB |
| Static files | Served from the web build directory only; path traversal returns 403 |

HTTP responses carry `Content-Security-Policy`, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer` and `frame-ancestors 'self'`.

**Requests from other websites:** a page you visit could otherwise make your browser
send requests to InkPlot (cross-site request forgery). The server refuses every
changing request (anything but GET, HEAD and OPTIONS) that the browser marks as coming
from another site. `Sec-Fetch-Site` must be `same-origin` or `none`. Browsers
too old to send it (for example Safari before 16.4) are checked by their `Origin`
header instead, which must name the host the server sees; behind a reverse proxy, pass
the original `Host` (or `X-Forwarded-Host`) through. Requests with neither header come
from scripts and tools, not from a browser acting for another site, and are let
through.

## Machine safety

See [printer-calibration.md](printer-calibration.md). In short:

- No heating, extrusion or homing commands are generated. User-supplied start, end
  and pen-change G-code is inspected and rejected if it contains them (homing only
  when explicitly allowed).
- Executable G-code can't be exported until calibration is complete. Every move is
  checked against the machine limits, the paper, the Z range and the feed limits.
- A dry-run export keeps the pen raised for checking the path.
- InkPlot never sends commands to a printer by itself. With a printer connection,
  uploading, starting, pausing, resuming and stopping are each a click; starting needs a
  ticked checklist, resuming and stopping a confirmation. Only the file uploaded last
  is started, once, and only while the printer profile is unchanged. Status requests
  only read.

## Container

The image runs as the unprivileged `node` user. The Compose file sets a read-only root
filesystem, drops all capabilities and enables `no-new-privileges`. Only `/data` is
writable.

## Known limitations

- No authentication or multi-user separation (see threat model).
- No automated browser tests yet; UI-level protections are tested by hand.
- Dependency updates are manual; run `npm audit` before releases.
