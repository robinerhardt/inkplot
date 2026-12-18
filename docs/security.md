# Security and privacy

InkPlot handles personal data (handwriting, private notebooks), parses untrusted files
and produces instructions for a moving machine. This page describes the threat model
and the protections in place. Report security problems privately to the maintainer;
do not open a public issue.

## Threat model

- **Deployment:** a single user or household on a trusted machine or LAN. Without a
  password InkPlot has **no login**: the server listens on `127.0.0.1` by default, and
  the Docker Compose file publishes it on localhost only. Before exposing it, set a
  password ([Login](#login-optional)) or put it behind a reverse proxy that asks for a
  login, and use TLS either way.
- **Untrusted input:** imported files (SVG, Goodnotes, images, G-code, JSON profiles,
  backup archives) may be malformed or malicious.
- **Physical safety:** wrong G-code can crash a pen into the bed or drive an axis past
  its limits. Heating commands on a 3D printer can start a fire.

## Login (optional)

Set a password and InkPlot asks for it before anything loads:

```bash
INKPLOT_PASSWORD='a long passphrase'          # at least 8 characters
# or, with Docker secrets, a file whose first line is the password:
INKPLOT_PASSWORD_FILE=/run/secrets/inkplot_password
```

There is one password for the whole server, no user accounts. How it works:

- **The password is never stored.** At start-up the server derives scrypt keys from it
  (N = 2¹⁵, r = 8). Logins are compared in constant time.
- **Sessions:** a login gives a random 256-bit token in a cookie that is `HttpOnly`
  (scripts cannot read it), `SameSite=Strict` and, over HTTPS, `Secure`. The server
  keeps only SHA-256 hashes of the tokens (`auth-sessions.json`, mode 0600, not part of
  backups), so a copy of that file logs nobody in. Each login gets a new token.
- **Ending sessions:** after 30 days; with *Log out* (this device) or *Log out on all
  devices* in Settings; and for every device when the password changes, since the
  sessions file records a key of the password they were made with.
- **Guessing:** after 10 failed logins from one address within 15 minutes, that address
  waits; after 100 failed logins in total, every address waits. Use a long passphrase:
  the limits slow guessing down, they cannot make a short password safe.
- **What needs a login:** every `/api/` route except `/api/health` and the login
  itself, whatever the spelling of the path. The app's own files (HTML, scripts,
  styles) are public; they hold no user data.
- **Logging out removes this device's copies** (the offline store and cached settings;
  the language and theme stay for the login page). Changes made without the server and
  not yet sent are lost, and Settings warns before that. Other devices keep their copies
  until they log out there.
- **When a login ends while the app is open,** a dialog asks for the password on top of
  the page. Nothing open is closed; the editor saves again after the login.

### Behind a reverse proxy

Terminate TLS at the proxy, and tell InkPlot which proxy it can believe, so it knows
when a request came over HTTPS (for the `Secure` cookie) and which client sent it (for
the login limits):

```bash
INKPLOT_TRUST_PROXY=127.0.0.1          # the proxy runs on the same host
INKPLOT_TRUST_PROXY=172.16.0.0/12      # the proxy connects through a Docker network
```

Use the address InkPlot sees the proxy connect from; with Docker that is a container
network, not `127.0.0.1`. `loopback`, `linklocal` and `uniquelocal` are accepted too.
Without `INKPLOT_TRUST_PROXY`, `X-Forwarded-*` headers are ignored, since any client
could send them. `true` believes every client: use it only if nothing but the proxy can
reach InkPlot.

The proxy can also do the login instead of InkPlot, for example with HTTP basic
authentication or a single sign-on service such as Authelia or Authentik (forward
authentication). Leave `INKPLOT_PASSWORD` unset then, and make sure InkPlot itself is
reachable only through the proxy.

Caddy (gets a certificate by itself):

```caddyfile
inkplot.example.com {
	basic_auth {
		# caddy hash-password
		you $2a$14$…
	}
	reverse_proxy 127.0.0.1:8787
}
```

nginx:

```nginx
location / {
    auth_basic           "InkPlot";
    auth_basic_user_file /etc/nginx/inkplot.htpasswd;   # htpasswd -c … you
    proxy_pass           http://127.0.0.1:8787;
    proxy_set_header     Host $host;
    proxy_set_header     X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header     X-Forwarded-Proto $scheme;
    client_max_body_size 64m;                           # Goodnotes files and backups
}
```

The installed app (Add to Home Screen) and its offline copies work behind basic
authentication too: the browser sends the credentials with every request after the
first prompt.

## Data and privacy

- All data stays in the server's data directory (`INKPLOT_DATA_DIR`, `/data` in
  Docker). There is no telemetry, no analytics, no update check and no external fonts.
  The only outbound requests are to printer software the operator allows (see below);
  without `INKPLOT_PRINTER_HOSTS` there are none. The Content-Security-Policy limits
  the browser to the InkPlot server itself (`connect-src 'self'`).
- **Printer connections** ([printer-connections.md](printer-connections.md)) are off
  unless `INKPLOT_PRINTER_HOSTS` lists hosts. Addresses must use one of those hosts, with
  no credentials, query or fragment. Redirects are not followed, requests time out, and
  status responses are limited to 1 MiB. File verification and short MJPEG streams
  are capped at 64 MiB each. Camera requests carry no API key and use only approved
  same-origin webcam paths. API keys stay in `printer-links.json` (mode 0600) in the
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
  data directory. There is no trash restore screen. Signatures are the exception:
  deleting one removes the file at once.
- **Version history:** when a document, template, handwriting profile or printer is
  changed, the server keeps the version it replaces (`.revisions/` in the data
  directory, compressed): at most one every 10 minutes while someone works, all from the
  last day, then one per day, after 30 days one per week, and at most 200 versions or
  100 MB per item. Versions kept on request, and the versions a restore replaces, are
  not thinned out. So text removed from a document stays in its history until *Delete
  version history* (in the history dialog) or until the item is deleted, which deletes
  its history too. Signatures have no version history.
- **Automatic backups** (Settings → Automatic backups; daily by default, the newest 7
  kept) are zip files in the backup folder: `backups/` in the data directory, or
  `INKPLOT_BACKUP_DIR`. They hold everything a downloaded backup holds, handwriting and
  signatures included, so keep that folder as private as the data directory. A backup is
  written only when something changed since the last one. Deleting a signature or a
  document does not remove it from backups made before; they go as newer backups replace
  them, or when you delete them in Settings. Version history, the trash, login sessions
  and printer API keys are not part of backups. A backup folder on the same disk does not
  help when that disk fails: point `INKPLOT_BACKUP_DIR` at another disk, or copy the
  folder elsewhere.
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
| Backup restore (ZIP) | Entry count, per-entry and total size limits checked before inflating. Impossible compression ratios rejected. The manifest must say `inkplot-backup`, and the SHA-256 hash it records over every other entry must match (backups made before the hash existed have none and are checked entry by entry only). Only the collection folders (`documents/`, `templates/`, `profiles/`, `printers/`, `signatures/`), `settings.json` and `kanjivg.json` with valid ids are used; all entries are validated before anything is written. The app first asks the server what a restore would change (`?check=1`, nothing written) and shows it; only items that differ are written, and the versions they replace are kept in the version history. Stored backups are addressed by name only (`inkplot-backup-<date>.zip`), never by path. |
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
filesystem, drops all capabilities and enables `no-new-privileges`. Persistent writes go to `/data`. Compose also provides a temporary
`/tmp` filesystem.

## Review notes for 0.2.0

The ESLint nesting heuristic still warns on the following twelve patterns. Keep it
enabled. Revisit these conclusions when changing delimiters, anchors or input limits.

| Pattern | Input and review |
| --- | --- |
| auth.ts · proxy entry | Operator configuration. The optional slash separates a bounded CIDR suffix. The two address alternatives each scan at most one token. |
| backups.ts · NAME | Fixed-width timestamp and optional 1–3 digit counter. No unbounded repetition. |
| links.ts · HOST_ENTRY | Operator allowlist. Label characters exclude the separating dot and colon. Only one possible end of a label can match a delimiter. URL parsing and host matching still apply. |
| Editor.tsx · clipboard SVG | Anchored prefix. The optional XML declaration ends at the first closing angle bracket. Whitespace runs are separated by literal markup. |
| i18n.ts · JAPANESE_SCRIPT | Two Unicode character classes match single code points. No repeated groups. |
| kanjivg.ts · KANJI_TAG | Fixed. Repeated unclosed elements previously rescanned the remainder. Scan opening and closing tags once, retaining only the latest opening tag. Variant names cannot cross markup. |
| kanjivg.ts · GROUP_ID | Fixed. The previous SVG group search could cross malformed openers. Isolate each tag before checking one anchored ID. The path tag scanner has the same boundary. |
| kanjivg.ts · STROKE_ID | Anchored code point with optional variant. The suffix starts with a literal hyphen and ends with digits. Digit runs at distinct candidate suffixes cannot overlap. |
| check.ts · G command | Anchored integer with a dot-delimited optional fraction. No required trailing match that can force a search for another split. |
| inspect.ts · G/M/T command | Same numeric structure after one command letter. Both readers now strip parenthesis comments in one forward pass, including unfinished comments. |
| svgpath.ts · numRe | Sticky match at the cursor. Fraction digits now require the decimal point. Exponents have a separate marker. Trailing decimal points remain valid. |
| svg.ts · lengthMm | Fixed. Trim first so whitespace after a number cannot be split between two runs around an empty unit. Integer and decimal forms are separate. |

The tests use synthetic malformed tags, incomplete comments and inconsistent ZIP
headers. All ZIP readers check stored entries against their actual stored size before
copying them. KanjiVG ZIPs also have an entry limit. Keep file size limits in place.
These checks do not establish a worst-case time bound for every parser.

API responses, including names, settings and backup downloads, use `no-store`.
IndexedDB remains a separate, optional local copy. The app shell cache excludes API
responses. Printer credentials stay outside backup collections. Browser tests use
isolated data directories, disable printer hosts and check for off-origin HTTP requests.
The server tests use simulated printer endpoints.

## Dependency decisions

Use the current patched Node 24 LTS line. [24.24.0](https://nodejs.org/en/blog/release/v24.24.0/)
includes security fixes. Playwright 1.66.1 updates the test browsers without changing
the runtime. Two proposed major updates remain incompatible with this configuration.

- [PR 3](https://github.com/robinerhardt/inkplot/pull/3) changes Node types from
  24 to 26. The two printer upload adapters in `links.ts` fail TS2322 because their
  Uint8Array may use ArrayBufferLike where BlobPart expects ArrayBuffer-backed bytes.
  Keep runtime and types aligned. Test both multipart uploads when migrating.
- [PR 4](https://github.com/robinerhardt/inkplot/pull/4) proposes TypeScript 7.0.2.
  npm ci stops with ERESOLVE because typescript-eslint 8.76.0 requires TypeScript
  >=4.8.4 and <6.1.0. Upgrade the toolchain together once supported, without forcing
  peer dependencies.

[PR 1](https://github.com/robinerhardt/inkplot/pull/1) concerns the CI artifact
uploader only. It remains a separate major-version review. No runtime incompatibility
was established for that action.

## Local text and scan imports

PDF extraction can include hidden or off-page text. Check the preview and remove
sensitive material before saving or sharing any document. Letter drafts stay in
memory until saved. Samples save separately from the source document. The
[scan limits](imports.md#trace-a-scan) bound processing after browser decoding.
Native notebook attachments are only rendered on explicit selection. The same
image and PDF byte limits apply as for direct import.

## Known limitations

- One password for everything: no user accounts, roles or separate data per user.
- [Automated checks](testing.md) cover login, offline sync, backup restores and
  calibration gating. Review dependency updates and static analysis warnings manually.
- A backup manifest checks integrity, not the identity of the author. Restore only
  archives from trusted sources. Protect browser storage, backup files and server
  directories with device access controls.

## Handwriting assistant handoff

The downloadable toolkit is built locally from bundled resources. File attachments
may contain personal metadata and are only added by explicit selection. A refinement
request contains the user's input and flagged units. The optional style attachment
includes all sample geometry for one style, with replacement identifiers and dates.
No AI credentials, API calls or automatic uploads are involved. Opening the GitHub
link leaves the installation. Protect any copy sent outside InkPlot separately.

The guide does not unpack responses. Its strict JSON subset rejects undeclared
fields and invalid versions, checks sample and point budgets and requires fresh
confirmation before saving. Origin labels are assertions from the producer.
Review the paths and use normal plot checks before allowing any execution.
