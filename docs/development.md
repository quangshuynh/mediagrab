# Development

## Setup

```sh
npm ci                              # also runs `wxt prepare` (generated types in .wxt/)
npx playwright install chromium     # browser for end-to-end tests and screenshots
```

Node.js 20.19 or later is required; `.nvmrc` pins the version CI uses.

## Everyday commands

| Command                         | What it does                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `npm run dev`                   | Development build with live reload, opened in a fresh Chromium profile                                 |
| `npm run dev:edge`              | The same for Edge                                                                                      |
| `npm run fixtures:serve`        | Serves the local test site on `http://127.0.0.1:4173` (and a second origin on `http://localhost:4174`) |
| `npm run build` / `build:edge`  | Production builds in `.output/chrome-mv3` and `.output/edge-mv3`                                       |
| `npm run build:test-extensions` | The production build plus the end-to-end variant in `.output/chrome-mv3-e2e`                           |
| `npm run package`               | Release ZIPs for Chrome and Edge with SHA-256 checksums, and a check of their contents                 |
| `npm run verify:package`        | Only the check of the ZIPs' contents                                                                   |
| `npm run test:package`          | Installs the release ZIP in a clean profile and updates to it (needs `npm run package`)                |
| `npm run check`                 | Typecheck, lint (ESLint and the source character check), formatting, unit tests                        |
| `npm run test:watch`            | Unit tests in watch mode                                                                               |
| `npm run test:coverage`         | Unit tests with a coverage report in `coverage/`                                                       |
| `npm run test:e2e`              | End-to-end tests in real Chromium (builds first)                                                       |
| `npm run screenshots`           | Regenerates `docs/screenshots` from the real extension                                                 |
| `npm run perf`                  | Performance measurements, about 10 minutes (see [performance.md](performance.md))                      |
| `npm run fixtures:generate`     | Regenerates the fixture media (needs `ffmpeg`)                                                         |
| `npm run icons:generate`        | Renders the toolbar icons from `docs/assets/logo.svg`                                                  |

## Trying changes by hand

1. `npm run fixtures:serve` in one terminal.
2. `npm run dev` in another. WXT opens Chromium with MediaGrab loaded and
   reloads it when files change.
3. Open `http://127.0.0.1:4173/` for an index of test pages: video, audio,
   images, subtitles, streams, protected media, dynamic content, frames, a
   single-page app, advertisements, attribution metadata and a heavy page.

The development build has no website access, like the shipped build. Click
MediaGrab's button to scan a page, or choose _Detect automatically here_ to
grant the fixture site.

## Project layout

See [architecture.md](architecture.md#code-layout). In short:

- `src/core`: plain TypeScript, no browser APIs, unit tested next to the code
  (`*.test.ts`).
- `src/platform`: the only place that calls browser storage, permission and
  IndexedDB APIs.
- `src/background`, `src/content`, `src/offscreen`: the extension's runtime
  pieces.
- `src/popup`, `src/manager`, `src/ui`: React UIs.
- `src/entrypoints`: WXT entrypoints; they only wire modules together.
- `tests/e2e`: Playwright specs and the harness; `tests/perf`: measurements;
  `tests/fixtures/site`: the local test site; `tests/server`: its server.

## Conventions

- TypeScript strict mode with `noUncheckedIndexedAccess`; no `any`.
- Messages crossing a boundary get a Zod schema in `src/core/messages.ts`.
- UI text: plain, specific, sentence case; errors say what happened and what
  to do. Unknown values are shown as "Unknown", never guessed.
- Styling uses the design tokens in `src/ui/styles.css` (light and dark).
- Write non-printing characters in source as escape sequences, never as the
  characters themselves: `npm run lint` rejects invisible and bidirectional
  control characters in code and documentation
  (`node scripts/check-source-chars.mjs --fix` rewrites them as escapes).
- Conventional Commits (`feat(scope): …`, `fix(scope): …`).

## Dependencies

CI refuses known vulnerabilities: moderate ones in what ends up in the packages,
severe ones in the build tools as well (`npm audit`). `overrides` in
`package.json` puts a corrected version in place of one that another package
still asks for. There is one entry:

- `domutils` (since 2026-12-25): WXT reads the project's own HTML files with
  `linkedom`, whose parsers ask for versions with known vulnerabilities. The
  packages are the same byte for byte with and without the entry. It can go as
  soon as `npm audit` finds nothing without it.

## Debugging

- **Service worker:** `chrome://extensions` → MediaGrab → _Inspect views:
  service worker_. State lives in `chrome.storage.session` (`tab:<id>`,
  `downloads:jobs`).
- **Detector:** the page's DevTools → _Sources_ → _Content scripts_.
- **Offscreen document:** appears under _Inspect views_ while a stream is
  analysed or assembled.
- **End-to-end failures:** `test-results/` holds a Playwright trace for each
  failed test (`npx playwright show-trace <file>`). Set `HEADED=1` to watch the
  browser and `CHROME_LOG=chrome.log` to capture Chromium's own logs.

## Releasing

See [releasing.md](releasing.md).
