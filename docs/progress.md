# Progress checklist: Interval 1.0

Status of the first interval's requirements. ✅ done, 🟡 partial (see note),
⏭️ deferred to a later interval.

## Principles

- ✅ Free and open source (MIT), no accounts, telemetry, ads, subscriptions, watermarks or limits
- ✅ No mandatory servers or paid APIs; everything runs locally
- ✅ Minimal permissions; website access optional and revocable
- ✅ No download without an explicit user action
- ✅ No DRM, authentication or paywall circumvention; protected media refused with a reason

## Foundation

- ✅ TypeScript (strict), React, WXT and Vite, Manifest V3, Tailwind CSS, Lucide icons
- ✅ Vitest, Playwright, ESLint, Prettier
- ✅ Browser APIs behind a platform layer; core logic browser-independent
- ✅ Chrome, Edge and Brave builds (one Chromium build; Edge package from the same code)
- ⏭️ Firefox (planned; see [roadmap](roadmap.md))

## Detection

- ✅ Detection on click (`activeTab`) and automatic detection on allowed sites
- ✅ DOM scanning: video, audio, source, img, srcset, picture, lazy-loading attributes, track, links, embed/object, Open Graph
- ✅ Dynamic content (debounced MutationObserver), frames, single-page-app navigation, back/forward cache
- ✅ Read-only network detection with optional host permissions
- ✅ Resource timing for media loaded by scripts
- ✅ Detected versus downloadable distinguished everywhere
- ✅ Deterministic classification, deduplication, ad and thumbnail detection
- ✅ No invented metadata ("Unknown" when unknown)

## Popup

- ✅ Branding, page title and domain, counts, detection and permission status, rescan
- ✅ Search, category filters (All, Video, Audio, Images, Subtitles, Streams), sorting
- ✅ Media rows with thumbnail, format, resolution, duration, size; stream quality and track selection
- ✅ Menu: Download, Download as…, Preview, Copy media link, Copy page link, Open source page, Details, Hide
- ✅ Loading, empty, no-access, restricted, excluded, private-window, unsupported and error states
- ✅ Light and dark themes

## Manager

- ✅ Library with previews, search, filters, grouping by site or type, sorting, multi-select and batch download
- ✅ Download queue, history, storage management, settings
- ✅ Media inventory with attribution and exports

## Downloads

- ✅ Browser download manager, queue with concurrency limit, progress, speed, time left
- ✅ Pause, resume, cancel, automatic retries with backoff, recovery after service-worker restarts
- ✅ Duplicate names, file name sanitisation and templates, notifications (optional), history
- ✅ Large files never loaded into extension memory

## Streaming

- ✅ HLS and DASH parsing, quality, audio and subtitle selection
- ✅ Assembly on disk (offscreen document and OPFS) with progress and cancellation
- ✅ Encrypted, DRM-protected, live and unsupported streams refused with reasons
- 🟡 Separate audio and video saved as two files; joining needs the companion
- ⏭️ Live recording

## Companion

- ✅ Design for an optional FFmpeg companion over native messaging ([companion.md](companion.md))
- ⏭️ Implementation

## Creator workflow

- ✅ Source tracking, attribution only when stated, tags, projects
- ✅ File name templates (`{project}/{domain}/{title}_{resolution}.{extension}` and more)
- ✅ Export to CSV, JSON and Markdown; no assumption that media is free to reuse

## Settings

- ✅ Detection, downloads and file names, site access, privacy and retention, appearance, creator workflow
- ✅ Import, export and reset

## Privacy and security

- ✅ [PRIVACY.md](../PRIVACY.md) and [SECURITY.md](../SECURITY.md)
- ✅ URL redaction in stored data; file locations stored relative to the download folder
- ✅ Sender validation and schema validation of all messages
- ✅ XSS prevention (no HTML injection), dangerous URL schemes rejected, browser-internal pages never scanned
- ✅ Private windows off by default; one-step data clearing

## Performance

- ✅ Debounced and sliced detection, bounded caches, cleanup of closed tabs and idle media
- ✅ Service-worker restart recovery
- ✅ Reproducible measurements ([performance.md](performance.md), `npm run perf`)

## Testing

- ✅ Unit tests for core logic, background services, the detector and UI components
- ✅ End-to-end tests in real Chromium with local, legally usable fixtures
- ✅ Downloaded files verified byte for byte; assembled streams verified as playable media
- 🟡 Permission prompts and Edge/Brave checked by hand (browsers cannot automate prompts; see [testing.md](testing.md))

## Repository

- ✅ README with logo, real screenshots, feature matrix, installation, build and test instructions
- ✅ LICENSE, SECURITY, PRIVACY, CONTRIBUTING, CHANGELOG
- ✅ Architecture, installation, development, testing, troubleshooting, compatibility, limitations, roadmap, streaming, formats, performance and companion documents
- ✅ Issue templates, pull request template, Dependabot
- ✅ GitHub Actions: typecheck, lint, format, unit tests, end-to-end tests, build, packaging, dependency audit and review, CodeQL, tagged releases with Chrome and Edge packages
- ✅ Screenshots generated from the real extension (`npm run screenshots`)
