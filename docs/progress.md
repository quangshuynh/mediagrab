# Progress checklist

Status of each interval's requirements. ✅ done, 🟡 partial (see note),
⏭️ deferred to a later interval.

- [Interval 1.0: first release](#interval-10-first-release)
- [Interval 1.1: real-world compatibility and release hardening](#interval-11-real-world-compatibility-and-release-hardening)

## Interval 1.0: first release

### Principles

- ✅ Free and open source (MIT), no accounts, telemetry, ads, subscriptions, watermarks or limits
- ✅ No mandatory servers or paid APIs; everything runs locally
- ✅ Minimal permissions; website access optional and revocable
- ✅ No download without an explicit user action
- ✅ No DRM, authentication or paywall circumvention; protected media refused with a reason

### Foundation

- ✅ TypeScript (strict), React, WXT and Vite, Manifest V3, Tailwind CSS, Lucide icons
- ✅ Vitest, Playwright, ESLint, Prettier
- ✅ Browser APIs behind a platform layer; core logic browser-independent
- ✅ Chrome, Edge and Brave builds (one Chromium build; Edge package from the same code)
- ⏭️ Firefox (planned; see [roadmap](roadmap.md))

### Detection

- ✅ Detection on click (`activeTab`) and automatic detection on allowed sites
- ✅ DOM scanning: video, audio, source, img, srcset, picture, lazy-loading attributes, track, links, embed/object, Open Graph
- ✅ Dynamic content (debounced MutationObserver), frames, single-page-app navigation, back/forward cache
- ✅ Read-only network detection with optional host permissions
- ✅ Resource timing for media loaded by scripts
- ✅ Detected versus downloadable distinguished everywhere
- ✅ Deterministic classification, deduplication, ad and thumbnail detection
- ✅ No invented metadata ("Unknown" when unknown)

### Popup

- ✅ Branding, page title and domain, counts, detection and permission status, rescan
- ✅ Search, category filters (All, Video, Audio, Images, Subtitles, Streams), sorting
- ✅ Media rows with thumbnail, format, resolution, duration, size; stream quality and track selection
- ✅ Menu: Download, Download as…, Preview, Copy media link, Copy page link, Open source page, Details, Hide
- ✅ Loading, empty, no-access, restricted, excluded, private-window, unsupported and error states
- ✅ Light and dark themes

### Manager

- ✅ Library with previews, search, filters, grouping by site or type, sorting, multi-select and batch download
- ✅ Download queue, history, storage management, settings
- ✅ Media inventory with attribution and exports

### Downloads

- ✅ Browser download manager, queue with concurrency limit, progress, speed, time left
- ✅ Pause, resume, cancel, automatic retries with backoff, recovery after service-worker restarts
- ✅ Duplicate names, file name sanitisation and templates, notifications (optional), history
- ✅ Large files never loaded into extension memory

### Streaming

- ✅ HLS and DASH parsing, quality, audio and subtitle selection
- ✅ Assembly on disk (offscreen document and OPFS) with progress and cancellation
- ✅ Encrypted, DRM-protected, live and unsupported streams refused with reasons
- ✅ Separate audio and video joined into one MP4 file without re-encoding when MP4 can hold their codecs (Interval 1.1); kept as separate files otherwise
- ⏭️ Live recording

### Companion

- ✅ Design for an optional FFmpeg companion over native messaging ([companion.md](companion.md))
- ⏭️ Implementation (no longer needed for MP4 output or joining; see Interval 1.1)

### Creator workflow

- ✅ Source tracking, attribution only when stated, tags, projects
- ✅ File name templates (`{project}/{domain}/{title}_{resolution}.{extension}` and more)
- ✅ Export to CSV, JSON and Markdown; no assumption that media is free to reuse

### Settings

- ✅ Detection, downloads and file names, site access, privacy and retention, appearance, creator workflow
- ✅ Import, export and reset

### Privacy and security

- ✅ [PRIVACY.md](../PRIVACY.md) and [SECURITY.md](../SECURITY.md)
- ✅ URL redaction in stored data; file locations stored relative to the download folder
- ✅ Sender validation and schema validation of all messages
- ✅ XSS prevention (no HTML injection), dangerous URL schemes rejected, browser-internal pages never scanned
- ✅ Private windows off by default; one-step data clearing

### Performance

- ✅ Debounced and sliced detection, bounded caches, cleanup of closed tabs and idle media
- ✅ Service-worker restart recovery
- ✅ Reproducible measurements ([performance.md](performance.md), `npm run perf`)

### Testing

- ✅ Unit tests for core logic, background services, the detector and UI components
- ✅ End-to-end tests in real Chromium with local, legally usable fixtures
- ✅ Downloaded files verified byte for byte; assembled streams verified as playable media
- 🟡 Permission prompts, Chrome and Edge checked by hand (browsers cannot automate prompts, and branded Chrome cannot load the test build); Brave runs the automated suite since Interval 1.1 (see [testing.md](testing.md))

### Repository

- ✅ README with logo, real screenshots, feature matrix, installation, build and test instructions
- ✅ LICENSE, SECURITY, PRIVACY, CONTRIBUTING, CHANGELOG
- ✅ Architecture, installation, development, testing, troubleshooting, compatibility, limitations, roadmap, streaming, formats, performance and companion documents
- ✅ Issue templates, pull request template, Dependabot
- ✅ GitHub Actions: typecheck, lint, format, unit tests, end-to-end tests, build, packaging, dependency audit and review, CodeQL, tagged releases with Chrome and Edge packages
- ✅ Screenshots generated from the real extension (`npm run screenshots`)

## Interval 1.1: real-world compatibility and release hardening

Goal: fix what failed on real sites (Skool classroom videos not detected,
YouTube not identified, embedded players recognised inconsistently) and make
the first release ready to publish. Branch
`feat/interval-1.1-compatibility-release-hardening`.

### Why the tests passed while real sites failed

The 1.0 fixtures were plain pages: a `<video>` element pointing at a file with
a media extension, served with a media content type, and streams linked from
the page. Real course and video sites differ in ways the fixtures never
exercised:

- **Players hide their media.** Course players are web components whose
  `<video>` sits in a (often closed) shadow root, play through Media Source
  (`blob:` addresses) and fetch their streams by script. The detector did not
  look inside shadow roots, ignored `blob:` players, and had no notion of a
  player separate from a media file, so a playing lesson could show nothing.
- **Embeds were invisible.** YouTube, Vimeo, Loom and Wistia lessons are
  cross-origin frames, often lazily loaded (`data-src`). Frames were not
  listed as players, and YouTube's own media requests were dropped as
  platform-only without saying why, so YouTube looked "not identified".
- **Lessons change without reloading.** Single-page-app navigation started a
  new page in the background while the detector kept its manual-scan state
  for the old one; metadata was read before the page had parsed it.
- **Delivery that does not look like media.** Addresses without extensions,
  `application/octet-stream` with a `Content-Disposition` file name, partial
  responses, initialisation segments fetched by script, and one listing per
  rendition playlist. CDNs that send `Access-Control-Allow-Origin: *` refuse
  requests that carry cookies.
- **Timing.** The detector registration was replaced on every service-worker
  start (pages and frames loading at that moment were not scanned), and two
  stream analyses at once could reach the offscreen document before it
  listened. The end-to-end harness opened pages before the extension had
  started, which hid or randomly exposed such races.
- **Permission requests never reached a real browser.** Unit tests use a fake
  browser that grants any pattern, and end-to-end tests cannot answer the
  browser's prompt, so no test saw that Chrome refused _Detect automatically
  here_ on domain names such as a course site: `*://example.com/*` is not
  within `http://*/*` or `https://*/*` on its own. Requests now name each
  scheme, and an end-to-end test checks that each one reaches the prompt.

### Checklist

- ✅ Audit of detection, embeds, YouTube, statuses, streams and packaging, with the root causes above
- ✅ PR #7 (TypeScript 7) investigated: typescript-eslint 8.74 supports TypeScript below 6.1 only, so the upgrade breaks linting. Not merged; Dependabot now holds back TypeScript minor and major updates until typescript-eslint supports them
- ✅ Dynamic, lazily loaded and cross-origin players; single-page-app lesson changes; Media Source players; open, closed and nested shadow roots
- ✅ Addresses without or with misleading extensions, HTTP 206, generic content types, `Content-Disposition`
- ✅ HLS and DASH listed once per stream, several players and sources per page, media loaded before the popup opened, site access declined or revoked
- ✅ False positives filtered: thumbnails, advertisements, stream fragments and rendition playlists
- ✅ Player detection, media identification and downloadability kept apart (players, media and streams are separate records with their own status)
- ✅ Skool: native lesson streams, YouTube, Vimeo, Loom and Wistia lessons; titles, formats, qualities, durations and providers; lesson changes followed without a restart; everything local
- 🟡 Skool on the live site: not verified (no classroom access during development); manual procedure in [testing.md](testing.md#manual-checks-before-a-release)
- ✅ YouTube watch pages, Shorts and embeds: title, thumbnail, duration, source page, provider, availability, and YouTube Studio as the official method (checked on public pages on 2026-12-03)
- ✅ Eight page and player statuses, diagnostics panel, report without page addresses, titles, file names or tokens
- ✅ Site access: per-site requests fixed for domain names (the browser refused them); access to all websites as a switch in Settings, off until turned on, kept through browser restarts and updates and removed with the switch (tested on the release package)
- ✅ MP4 output: MPEG-TS to MP4, fragmented MP4 joined, separate video and audio joined without re-encoding, output validated, originals kept when MP4 cannot hold the codecs; direct downloads need nothing else
- ✅ FFmpeg companion evaluated and kept as a design ([companion.md](companion.md))
- ✅ Tests: cross-origin players, site access granted, declined and revoked, lessons that change, late players, Media Source players, extensionless media, 206, supported, unsupported and protected streams, several players, service-worker restart, diagnostics, valid MP4 files, private report
- ✅ Release packages `mediagrab-1.0.0-chrome.zip`, `mediagrab-1.0.0-edge.zip` and `SHA256SUMS.txt`, verified automatically (manifest at the root, files, versions, permissions, no host permissions, no test data or secrets, checksums)
- ✅ Clean install and in-place update with settings kept, tested on the release package in CI; manual release candidate workflow
- ✅ Real-site checks in Chromium 159 and Brave 1.100 (public file, public HLS stream, YouTube, Vimeo embed): results in [compatibility.md](compatibility.md#sites-and-players)
- 🟡 Chrome and Edge checked by hand: not done yet (branded Chrome cannot load the test build; Edge was not installed); procedure in [testing.md](testing.md#manual-checks-before-a-release)
- ✅ Documentation: README, CHANGELOG, compatibility, limitations, troubleshooting, installation, roadmap, testing, this checklist, PRIVACY and SECURITY
- ⏭️ Publishing the 1.0.0 release (needs the maintainer's approval)
