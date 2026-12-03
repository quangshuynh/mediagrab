# Architecture

This document explains how MediaGrab is put together and why. It is meant for
contributors and for anyone reviewing what the extension does.

## Goals that shape the design

- **Local-first and private.** No server, no telemetry, minimal permissions,
  website access only when the user asks for it.
- **Honest.** Detected is not the same as downloadable; unknown stays unknown;
  protected media is refused with a reason.
- **Robust under Manifest V3.** The service worker can stop at any time; state
  must survive that, and listeners must be registered synchronously.
- **Cheap on busy pages.** Detection runs in small slices, is debounced and is
  bounded in memory.
- **Testable.** Logic that does not need a browser is plain TypeScript in
  `src/core` with unit tests; everything else is tested in real Chromium.

## Tooling and why

| Choice                         | Reason                                                                                                                                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [WXT](https://wxt.dev) on Vite | Manifest V3 first, file-based entrypoints, the manifest generated in code per browser, Chrome/Edge/Firefox builds from one code base, packaging of extension and source ZIPs, and test helpers (`fakeBrowser`, a Vitest plugin). |
| TypeScript, strict             | `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`: page data is untrusted and often missing, so the compiler should force those checks.                                                                               |
| React 19                       | Two non-trivial UIs (popup, manager) share components. Rendering text through React, never as HTML, closes the main XSS route for page-derived strings.                                                                          |
| Tailwind CSS 4                 | Design tokens as CSS variables (light and dark), no runtime styling library.                                                                                                                                                     |
| Zod                            | Every message crossing a trust boundary is parsed, with size limits. Used in `jitless` mode because the extension's content security policy forbids `eval`.                                                                      |
| `idb`                          | A small promise wrapper over IndexedDB for history and the inventory.                                                                                                                                                            |
| Vitest and Playwright          | Unit tests with WXT's fake browser; end-to-end tests in the Chromium build Playwright installs, connected over the DevTools protocol so the real popup and real downloads can be used.                                           |

Alternatives considered:

- **Plasmo** offers a similar developer experience but builds with Parcel
  instead of Vite and adds its own runtime conventions (messaging, content
  script UI) to the extension. MediaGrab's UI lives in its own pages, so those
  conventions bring little, and Vite's plugin ecosystem (Tailwind, React) is
  what the project uses.
- **CRXJS** is a Vite plugin focused on development reloading. It does not
  generate per-browser manifests or packages, which the project needs for the
  Chrome, Edge and later Firefox builds.
- **Plain Vite** would mean hand-writing the multi-entry build, IIFE content
  script bundling, manifest generation and development reloading: what WXT
  already provides.

## Code layout

```
src/
  core/          Browser-independent logic, fully unit tested
    media/       Formats, candidates, classification, canonical keys, records, filters, quality
    streaming/   HLS and DASH parsing, analysis, segment plans, WebVTT merging
    download/    Job state machine, queue, file names, templates, history mapping, errors
    security/    URL schemes, redaction, restricted pages, host patterns
    settings/    Settings schema, defaults, migration and repair, import/export
    inventory/   Attribution records and CSV / JSON / Markdown export
    messages.ts  Zod schemas for every message; api.ts for response types
  platform/      Thin wrappers over browser APIs (storage, permissions, IndexedDB)
  background/    Service worker: routing, detection service, tab store, downloads,
                 stream coordination, injection, ports, badge
  content/       Detector that runs in pages: scanning, page metadata, observers
  offscreen/     Offscreen document: manifest analysis and stream assembly
  popup/, manager/, ui/   React UIs and shared components
  entrypoints/   WXT entrypoints that only wire the modules above together
```

Code in `src/core` never touches `chrome.*`. Browser APIs are reached through
`src/platform` (and WXT's `browser` object, re-exported as `ext`), so the core
can be tested without a browser and later reused for Firefox.

## Runtime components

```
 web page (isolated world)       service worker                      extension pages
┌────────────────────────┐ msg ┌──────────────────────────────┐ port ┌──────────────────┐
│ detector.js            │────▶│ route(): schema + sender     │◀────▶│ popup            │
│ DOM scan in 8 ms slices│     │ DetectionService → TabStore  │ msg  │ manager          │
│ MutationObserver       │     │ DownloadManager (queue)      │◀────▶│ (React)          │
│ PerformanceObserver    │     │ StreamCoordinator            │      └──────────────────┘
└────────────────────────┘     │ webRequest observer (read)   │ msg  ┌──────────────────┐
                               │ PortHub (throttled pushes)   │◀────▶│ offscreen.html   │
                               └──────────────────────────────┘      │ fetch + OPFS     │
                                   │ chrome.downloads                └──────────────────┘
                                   ▼
                             download folder
```

### Detector (content script)

`src/content/detector.ts` runs in the page's isolated world, injected either by
the user's click (`scripting.executeScript` under `activeTab`) or by a
dynamically registered content script for allowed sites (`document_idle`, all
frames). On start it says hello to the service worker, which decides whether
the page may be scanned (restricted pages, blocked sites, private windows) and
whether this is a new page.

It then:

- collects media elements and links in slices of at most 8 ms scheduled with
  `requestIdleCallback` (500 ms timeout), so it never blocks the page;
- watches the DOM with a `MutationObserver`, batching changes for 350 ms (at
  most 1.5 s), and rescans only the changed subtrees;
- listens for `loadedmetadata` and `load` events to fill in resolution and
  duration, and reads resource timing entries for media loaded by scripts;
- follows single-page-app navigation (`navigatesuccess`, `popstate`) and
  back/forward-cache restores (`pageshow`);
- reports in batches of at most 400 items, debounced by 300 ms, and stops
  after 3,000 distinct items per page.

The detector bundle is kept small (about 20 KB) by keeping Zod and other
background-only code out of it; limits shared with the background live in
`src/core/limits.ts`.

### Service worker

`src/background/index.ts` registers every listener synchronously when the
worker starts, then loads its state (`ready` promise) before handling events.

- **Routing.** Messages from pages (detector) and from MediaGrab's own pages
  are told apart by the sender. Each message is parsed with a Zod schema;
  anything malformed is dropped. Requests such as starting a download or
  clearing data are only accepted from MediaGrab's own pages.
- **DetectionService** turns raw observations into candidates, classifies them
  (`src/core/media/classify.ts`) and hands them to the **TabStore**. Network
  observations come from `webRequest.onHeadersReceived` for the resource types
  media, XHR/fetch, object and other, reading four response headers; requests
  made by MediaGrab itself and requests of documents that are not active
  (prerendering, back/forward cache, unloading) are ignored.
- **TabStore** keeps the media of each tab, keyed by tab, page epoch and a
  canonical media key, bounded to 400 items per tab and 40 tabs, and persisted
  to `storage.session` (debounced). It is restored when the worker restarts and
  pruned of tabs that no longer exist.
- **DownloadManager** owns the queue (see [Downloads](#downloads)).
- **StreamCoordinator** creates the offscreen document when a stream needs to
  be read or assembled, and closes it when idle.
- **PortHub** pushes live updates to open popups and manager pages over a
  long-lived port, throttled (120 ms for tab updates, 200 ms for downloads) so
  busy pages stay cheap. Download progress is polled from the browser (every
  second) only while a page is watching.

### Offscreen document

Service workers cannot create blob URLs for large files or parse XML with
`DOMParser`. The offscreen document (reason `BLOBS`) analyses DASH manifests
and assembles HLS and DASH downloads: it fetches segments with up to four
requests in flight, writes them in order into a file in the origin private
file system (OPFS) with back-pressure, checks the container, and hands a blob
URL of that file (with the right MIME type) to `chrome.downloads`. Memory use
stays bounded by the number of segments in flight, not the file size.
Leftover temporary files are deleted when the document starts.

### Popup and manager

The popup (`src/popup`) shows the active tab; the manager (`src/manager`,
also the options page) shows all tabs, downloads, history, the inventory and
settings. Both talk to the worker with one-off messages for actions and a port
for live state. They reconnect when the worker restarts.

## Permission model

| Permission                          | Kind                      | Used for                                                                                                                  |
| ----------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `storage`, `downloads`, `offscreen` | Required                  | Settings and state, saving files, stream assembly                                                                         |
| `activeTab`, `scripting`            | Required                  | Scanning the current page on click; registering the detector for allowed sites                                            |
| `webRequest`                        | Required                  | Read-only observation of responses on sites MediaGrab may access                                                          |
| `notifications`                     | Optional                  | Download-complete notifications, requested when the setting is turned on                                                  |
| `http://*/*`, `https://*/*`         | Optional host permissions | Requested per site (`http://example.com/*`, `https://example.com/*` and the same for `*.example.com`) or for all websites |

The install warning is only "Manage your downloads". Without host access the
worker cannot even read tab addresses; `activeTab` grants temporary access to
one tab after a click. When the user allows a site, the detector is registered
for the granted origins with `scripting.registerContentScripts`, excluding
blocked sites; the registration is rebuilt whenever permissions or settings
change. Browser-internal pages, extension stores and local files are never
scanned.

## State and service-worker restarts

| State              | Storage                                 | Notes                                                          |
| ------------------ | --------------------------------------- | -------------------------------------------------------------- |
| Settings           | `storage.local`                         | Versioned; `migrateSettings` repairs invalid fields one by one |
| Media per tab      | `storage.session`, key `tab:<id>`       | Restored on start, pruned to open tabs                         |
| Download jobs      | `storage.session`, key `downloads:jobs` | Reconciled with `chrome.downloads` on start                    |
| History, inventory | IndexedDB `mediagrab`                   | Redacted URLs, relative file paths, retention applied          |
| Stream assembly    | OPFS `mediagrab-streams/`               | Temporary                                                      |

A tab's media belongs to a page epoch identified by the browser's document id,
so media of a previous page never leaks into the next one. Same-document
(single-page-app) navigations start a new epoch too; late network responses
for the previous route are ignored for five seconds unless the page shows the
media again.

## Detection and classification

Classification is deterministic and ordered by evidence strength: a
`Content-Type` header (confidence 3), a `type` attribute (2), the file
extension (1), the element kind (0). Generic types such as
`application/octet-stream` do not count as evidence. Candidates are merged by
a canonical key (the URL without its fragment, with parameters sorted and
tracking, cache-busting and byte-range parameters removed), keeping the
strongest evidence and filling in missing facts. Downloads always use the
original URL. Stream segments (`.ts`,
`.m4s`) are counted, not listed; when a page plays fragments without any
visible manifest, one explanatory "segmented playback" item is shown instead.

Advertising is detected from known ad-serving hosts and ad containers in the
page, and hidden by default. Tracking pixels are dropped, and images smaller
than 100 × 100 pixels (when their size is known; adjustable in Settings) are
not listed. Small images that link to a larger image are treated as its
thumbnail.

## Downloads

Each download is a job with an explicit state machine
(`src/core/download/state.ts`): queued, starting, downloading, paused, then
completed, failed or cancelled. The queue starts jobs up to the concurrency
limit (3 by default). Network failures are retried with exponential backoff
(1 s, 2 s, 4 s … up to 30 s) and resume partial files when the server allows
it; refused (4xx) downloads are not retried. If the browser does not start a
download within 30 seconds, the attempt fails and can be retried. File names
come from a template, are sanitised, and conflicts are resolved by the
browser (`uniquify`). Finished jobs are written to history and, if enabled,
to the media inventory (not for private windows).

## Streaming

See [streaming.md](streaming.md) for what is supported and why some streams
are refused.

## Security

See [SECURITY.md](../SECURITY.md#how-mediagrab-is-hardened). In short: schema
validation of every message, sender checks for privileged requests, no HTML
injection, scheme allowlists, redaction of stored URLs, file name
sanitisation, the default Manifest V3 content security policy, and a source
check against invisible control characters.

## Decisions

- **No host permissions at install.** Detection works on click through
  `activeTab`; automatic detection is opt-in, per site or for all websites
  with a switch in Settings. This keeps the install warning to downloads only.
- **Requests stay within the optional host permissions.** The browser refuses
  a whole request unless each pattern in it lies within one of
  `http://*/*` and `https://*/*` on its own, so per-site requests name each
  scheme (`*://` would mean both). An end-to-end test checks that each request
  reaches the browser's prompt.
- **Browser download manager for files.** Downloads survive the popup closing,
  integrate with the browser's UI, and do not pass through extension memory.
- **Offscreen document and OPFS for streams.** The only Manifest V3-compatible
  way to join segments into a large file without holding it in memory.
- **Remuxing, not re-encoding, in the extension.** Streams become MP4 files
  through a small purpose-built MP4 writer and readers for MPEG-TS (H.264,
  AAC) and fragmented MP4 (`src/core/mp4`, about 2,500 lines with tests). They
  copy compressed samples, so they need neither a codec nor a WebAssembly
  build of FFmpeg (tens of megabytes in every install). Anything that would
  need decoding (other codecs into MP4, trimming at arbitrary frames,
  re-encoding) is left to the optional companion design in
  [companion.md](companion.md); when the writer cannot produce a valid file,
  the stream is saved in its own format instead.
- **The test build equals the shipped build** except for host access to the
  local fixture servers, verified file by file in the end-to-end tests.
