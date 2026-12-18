# Tablets, pens and offline use

InkPlot is a web app. On an iPad or another tablet it runs in the browser or as an app
installed from the browser. It does not need a native app. This page explains what it
can do with a pen, how to install it, how it works without the server, and what browsers
do not allow.

> **Status:** everything here has been tested with automated tests and in Chromium on
> macOS, using simulated pen events (pressure, tilt, palm) and a stopped server. It has
> **not yet been tried on a real iPad, with a real Apple Pencil or with any other
> physical stylus.** [roadmap.md](roadmap.md) tracks this.

## Pen input

Writing surfaces use Pointer Events: the capture pad in Handwriting, the editor's pen
tool and the signature pad. For a pen (`pointerType: "pen"`), every point stores:

| Value | Source | Use |
| --- | --- | --- |
| Position and time | Pointer Events | Stroke shape, writing order and playback |
| Pressure 0–1 | `pressure` | Shown as line width in the studio's sample view on request; a pen plotter cannot vary pressure |
| Tilt X and Y, −90° to 90° | `tiltX` / `tiltY`, or derived from `altitudeAngle` and `azimuthAngle` | Stored with handwriting samples and ink; not used by the generator yet |

Only data that the browser reports is stored. Mice and fingers give position and time
only. Signatures keep pressure but not tilt. The point format is described in
[handwriting-format.md](handwriting-format.md).

### What web pages cannot use

Browsers do not pass these Apple Pencil features to web pages, so InkPlot cannot use them:

- double-tap and squeeze gestures (on Pencil and Pencil Pro);
- barrel roll (Pencil Pro), haptic feedback;
- hover previews: browsers may report a hovering pen, but InkPlot ignores it.

iPadOS Scribble (handwriting turned into typed text) is a system feature. It applies to
InkPlot's text fields as it does on any web page. InkPlot neither adds to it nor turns it off.

### Palm rejection

A hand resting on the screen while you write reaches the page as touches. Settings →
**Touch and pen** decides what fingers do on writing surfaces. The choice is stored
per device:

| Setting | Fingers draw | Fingers pan and zoom (editor) |
| --- | --- | --- |
| Draw until a pen is used (default) | until a pen touches the screen in this session | after that |
| Only the pen draws | never | always |
| Fingers always draw | always | with two fingers |

In every mode, touches that start while the pen is writing are ignored. A finger stroke
that is in progress when the pen comes down is discarded, because it is usually the palm
landing first.

## Installing the app

- **iPad and iPhone (Safari):** Share → *Add to Home Screen*.
- **Chrome and Edge (desktop and Android):** the install button in the address bar or
  the browser menu.

The installed app opens without browser controls and uses the InkPlot icon.
Installing it and using it offline need a **secure connection**. Browsers allow service
workers only over HTTPS or on `localhost`. On a home network, put InkPlot behind a
reverse proxy with TLS (see [security.md](security.md)). Over plain HTTP from another
device the app still works, but it cannot open without the server.

## Working without the server

Two parts make InkPlot work offline:

1. **The app itself.** A service worker keeps the app's files on the device. Opening
   InkPlot shows the newest version when the server can be reached, and the kept
   version when it cannot. The worker never stores API answers. pdf.js character maps
   and image decoders are kept once a PDF import has used them.
2. **Your data.** The app keeps a copy of what it loads in the browser's storage
   (IndexedDB) on this device:
   - every document and template listed on the start page, which loads them for previews;
   - handwriting profiles, printers and settings;
   - signatures, once the signature library has been opened;
   - the KanjiVG import, if there is one.

Without the server you can open, edit and create documents, capture handwriting, write
letters, preview plots and export files. Exports are made in the browser. Backups,
restoring, the version history, and importing or removing KanjiVG need the server. Anything this device has
not loaded before is not available.

The sidebar shows **Offline** while the server cannot be reached, and how many
changes are waiting. The editor says *Saved on this device*. Waiting changes are sent
when the connection or the app comes back, every 30 seconds while any are waiting,
and when you select the sidebar entry.

### When something was changed in two places

Every copy records which server version it is based on, and every save sends that
version along (`If-Match`). If the item has changed on the server in the meantime,
the server refuses the save (HTTP 412) instead of overwriting the other change. The
app then settles the conflict without losing either version and tells you how:

| What | Changed on this device and elsewhere |
| --- | --- |
| Documents, templates, printers, signatures | This device's version stays. The other version is kept as a copy named “… (other version, date)”. |
| Handwriting profiles | Both are joined: styles, samples and collections from both sides. Where both have the same sample, this device's version wins. |
| Deleted on this device, changed elsewhere | The changed version is kept. |
| Changed on this device, deleted elsewhere | The item is restored with this device's version. |

Joining profiles never drops a capture. The cost: a sample deleted on one device while
another device was offline comes back after the sync, and can be deleted again.

The same check applies online. Two devices or two browser tabs that save the same
document are never silently overwritten. There is one exception: two tabs **on the
same device** that both change the same item **while offline** share that device's
copy, so the later save wins.

If the server refuses a waiting change for another reason, for example because it is
invalid, the change stays on the device, the sidebar shows it, and it is tried again later.

### Privacy and switching it off

The copies stay in this browser's storage and are never sent anywhere except to your
InkPlot server. On a shared device, switch them off in Settings → **Offline on this
device**. That removes the copies; it is refused while changes are still waiting.
Clearing the site's data in the browser removes them too. With copies off, InkPlot
works only with the server, as before.
