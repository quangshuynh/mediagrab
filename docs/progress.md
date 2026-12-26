# Progress checklist

Status of each interval's requirements. ✅ done, 🟡 partial (see note),
⏭️ deferred to a later interval.

- [Interval 1.0: first release](#interval-10-first-release)
- [Interval 1.1: real-world compatibility and release hardening](#interval-11-real-world-compatibility-and-release-hardening)
- [Interval 1.2: release qualification](#interval-12-release-qualification)
- [Interval 1.3: live sites, detection accuracy and Quick Grab](#interval-13-live-sites-detection-accuracy-and-quick-grab)

Interval numbers are not version numbers: see [roadmap.md](roadmap.md).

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
- 🟡 The browser's own permission prompts are not part of the automated tests (see [testing.md](testing.md#what-is-not-automated)); they were answered in three browsers in Interval 1.3. Brave runs the automated suite since Interval 1.1, Google Chrome since Interval 1.2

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
- 🟡 Chrome and Edge: not done in this interval (Google Chrome followed in Interval 1.2)
- ✅ Documentation: README, CHANGELOG, compatibility, limitations, troubleshooting, installation, roadmap, testing, this checklist, PRIVACY and SECURITY
- ✅ Version 1.0.0 published on 2026-12-03

## Interval 1.2: release qualification

Goal: find out whether MediaGrab is ready for everyday use, and repair what is
not, without adding features. Branch `feat/interval-1.2-release-qualification`.

Version 1.0.0 was already public when this interval began. Its tag and files stay
as they are, and the repairs are released as 1.0.1.

### What the qualification found

The automated tests all passed at the start. The defects showed up where the
tests did not look:

- **Slow and broken connections.** Every part of a stream had 30 seconds in total,
  so a track that is one large file could never be finished on an ordinary
  connection. A test server that sends slowly now covers this.
- **Pages that are already open.** Taking access away or excluding a site only
  affected pages loaded afterwards.
- **Real websites.** They name the pieces of a stream like whole videos, redirect
  files, change titles late, and answer with a web page where a video should be.
  Twenty-one public pages were compared with what MediaGrab listed.
- **Comparison with the source.** Saved files were compared with the original
  streams frame by frame, which showed a shift of 83 ms in one kind of DASH
  stream and drift after missing parts.
- **A real update.** Updating the published 1.0.0, as people do, showed that the
  browser went on running the old background script after a restart.
- **Tests that needed a second try.** On GitHub's slower machines three tests failed
  at first and then passed. One read a colour too early. The other two had found
  real defects: tracking pixels listed as images, and a player described as not
  started while it was playing.
- **The release process itself.** The packages were never kept as artifacts of the
  workflows, which only warned about it.

### Checklist

- ✅ Repository, PR #9, CI, CodeQL, releases and open pull requests reviewed; H.264 parser fix present, its tests sharpened
- ✅ Three ways of detection: after a click, on chosen sites, on all websites; the last stays off until it is turned on
- ✅ Access taken away and exclusions take effect at once; access and settings survive restarts and updates; private windows off by default; nothing but "Manage your downloads" at installation
- 🟡 The browser's own permission prompt, answered by a person: on the list of [manual checks](testing.md#manual-checks-before-a-release) (done in Interval 1.3)
- ✅ Detection on public pages, and downloads from them, checked separately ([compatibility.md](compatibility.md#detection-on-public-pages))
- ✅ YouTube watch pages, Shorts and embedded videos on the live site: right title, length and links, and no download offered
- 🟡 Skool on the live website: not verified, because no classroom was available; [checklist and form for sharing results](testing.md#skool-checklist)
- ✅ Queue, retries, cancellation, clean-up, duplicate names, slow and broken connections, large files without large memory use
- ✅ MP4 files checked with FFprobe and decoded completely; pictures, sound and timing identical to seven public test streams; other codecs keep their format
- ✅ Security and privacy review: permissions, messages, page input, URL schemes, file names, isolation of tabs, content security policy, dependencies, redaction, retention, diagnostics report, temporary files
- ✅ Popup and manager reviewed in real browsers: themes, narrow windows, long titles, large lists, empty and error states, keyboard, contrast
- ✅ Packages built from a clean checkout, verified, installed, and the last release updated to them
- ✅ Google Chrome and Brave run the automated suite
- 🟡 Microsoft Edge: the automated suite passes in the _Release candidate_ workflow; no website was tried in Edge, which is not installed on the computer used for development
- ✅ Release candidate and release workflows repaired and shared; both run every check before anything is published
- ✅ README, installation, update, compatibility, limitations, troubleshooting, testing, architecture, privacy, security, performance, roadmap and changelog
- ⏭️ Version 1.0.1 was not published by itself; its fixes are part of 1.1.0

## Interval 1.3: live sites, detection accuracy and Quick Grab

Goal: find out why a real Skool classroom was listed as 93 entries, many of which
could not be read, show one entry for each video, and save media from the browser's
own menu. Branch `feat/interval-1.3-compatibility-quick-grab`.

### What was found

No classroom was available, so the report was reproduced on a
[synthetic course page](testing.md#the-course-page) that signs its addresses the
way such services do. Versions 1.0.0 and 1.0.1 behaved alike on it: 27 entries for
one lesson with a short preview clip.

- **Why one lesson was many entries.** A stream was known by its whole address,
  and the page gets a newly signed address for every request. The qualities have
  addresses of their own, which nothing tied to the stream.
- **Why the server refused.** On the synthetic page there are two reasons, which
  looked the same in the popup: the address has expired, or the service answers
  only requests that come from its own pages. Which of them applies on Skool is
  not known; the messages and the diagnostics report now tell them apart. Neither
  is worked around.
- **Why MediaGrab asked for access again and again.** It offered _Allow access_
  after every failure, also when it had access and the server had refused, and for
  one server at a time.
- **What the video of 720×900 and five seconds may be.** A clip that plays by itself
  without sound gave its name and size to the entry of the lesson. Such clips are
  now marked _Preview_, and a stream is tied to the player that shows it.
- **Why the next lesson showed the one before.** Streams that a page asks for just
  before it changes its address were counted to the lesson before, and late
  answers to the lesson after. In version 1.0.1, lessons that one embedded player
  shows one after the other added up: each left five entries, all under the title of
  the lesson that was open.
- **What other websites showed.** 31 public pages, ten embedded players and the 16
  samples of ReactPlayer's demo were opened with the new version, and most of them with
  the one before, for comparison. Among other things, YouTube's interface sounds stood
  above its video, Wikimedia's page takes its player apart before MediaGrab had read it,
  and videos of Twitch, Facebook and TikTok had a download button although the
  documentation said that they are left to the platforms' own tools.
- **What a stopped background script left behind.** Streams stayed on "Reading the
  stream manifest" for ever, helper documents stayed open, and many tabs with
  hundreds of pictures filled the browser's session storage, so that media was
  lost.

### Checklist

- ✅ Reported symptoms reproduced with 1.0.0, 1.0.1 and the new version, with causes found by measuring instead of assumed
- ✅ Streams known by their video, not by their signature; qualities, sound and subtitles beneath them; players tied to streams by evidence only, and uncertain cases said
- ✅ Refusals, expired addresses, missing access, invalid manifests, encryption, live streams and network errors told apart, each with what can be done
- ✅ One question for the servers of a page's streams; no repeated requests to servers that refuse; _Scan and check again_
- ✅ Changing lessons without reloading: the right title and stream, no leftovers, also with late answers, early requests and routes behind a `#`
- ✅ Popup with _This page_, _This site_ and _All pages_; library with open and earlier pages; search, filters, sorting and batch selection kept
- ✅ Lists of thousands of entries stay responsive ([performance.md](performance.md#long-lists-and-many-tabs))
- ✅ Quick Grab: _Save with MediaGrab_, two keyboard shortcuts, signs on the icon, a section in Settings; no new warning at installation
- ✅ Addresses that expired while a download waited are asked for once more; nothing is fetched twice at the same time
- ✅ Service-worker restarts, closed and left pages, storage limits and helper documents reviewed, each with a test
- ✅ YouTube, Vimeo, Loom, Wistia, Twitch, Facebook, TikTok and Dailymotion, files, streams, frames, shadow DOM, single-page applications and lazy loading checked on public pages ([compatibility.md](compatibility.md#detection-on-public-pages))
- ✅ The browser's own menu, shortcuts and permission prompt operated in Chromium, Google Chrome and Brave ([compatibility.md](compatibility.md#menu-shortcuts-and-permission-prompt))
- 🟡 Skool on the live website: not verified, because no classroom was available; [checklist and form for sharing results](testing.md#skool-checklist)
- 🟡 Microsoft Edge: only the automated tests, which pass in the _Release candidate_ workflow; it is not installed on the computer used for development
- 🟡 Downloads from public pages were not repeated with this version; they are on the list of [manual checks](testing.md#manual-checks-before-a-release)
- ✅ Release candidate built, verified, installed in clean profiles, and 1.0.0 updated to it
- ✅ Documentation and screenshots
- ✅ Version 1.1.0 ready to be published; the [releases page](https://github.com/quangshuynh/mediagrab/releases) shows which versions are
