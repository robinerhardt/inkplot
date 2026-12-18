# Contributing to InkPlot

Thanks for helping. InkPlot is in early development; [docs/roadmap.md](docs/roadmap.md)
shows what exists and what is planned.

## Setup

Requires Node.js 24.

```bash
npm install
```

Run the API server (port 8787, data in `./data`, which is git-ignored):

```bash
npm run dev:server
```

Run the web app with hot reload (port 5173, proxies `/api` to the server):

```bash
npm run dev
```

To try the handwriting features without writing samples yourself, load a synthetic
demo profile into a disposable local development server. It is generated from the bundled Hershey script
font with small random deformations and synthetic timing and pressure, so it is
nobody's handwriting:

```bash
npm run demo:seed
```

Before opening a pull request:

```bash
npm run check
```

That runs ESLint, the TypeScript checks, all Vitest suites, the production build and the
SPDX and [version](CHANGELOG.md) checks. `node tools/spdx.mjs --fix` adds missing headers.
For browser changes, install the [test browsers](docs/testing.md) and run
`npm run test:e2e` against the fresh build. Use `npm run demo:screenshots` to refresh
the synthetic README images. Keep private data out of screenshots and reports.

## Guidelines

- Read [AGENTS.md](AGENTS.md): the rules there (privacy, safety, honesty, licensing)
  apply to every contribution.
- Keep changes focused, with tests. Core logic belongs in `packages/core`, where it can
  be unit-tested without a browser.
- Never add real personal files as fixtures. Generate synthetic data in the test helpers.
- Update `docs/roadmap.md` when a feature's status changes, and the relevant format or
  architecture doc when behaviour changes.
- UI text must be added in English, German and Japanese (`apps/web/src/i18n.ts`); the type
  checker and `i18n.test.ts` report missing translations and mismatched placeholders.

## Licence of contributions

InkPlot is licensed under the GNU Affero General Public License v3.0 only. By
submitting a contribution you agree that it is licensed under the same terms, and you
confirm you have the right to submit it. New third-party code, fonts or data must have
an AGPL-compatible licence and be listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
