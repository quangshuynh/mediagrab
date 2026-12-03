# Changelog

All notable changes to MediaGrab are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/).

## [1.0.0] - 2026-12-03

The first release: media detection and downloading for Chromium browsers.

### Added

- Detection on request: clicking the toolbar button scans the current page
  once, without standing website access (`activeTab`).
- Automatic detection on sites the user allows, one by one from the popup or
  all websites with a switch in Settings (off until turned on, revocable, kept
  through browser restarts and updates), including content added later,
  lazy-loaded images, frames, single-page-app navigation and pages restored
  from the back/forward cache.
- Read-only network detection of media and stream manifests that players load
  in the background, reading only four response headers.
- Deterministic classification of video, audio, images, subtitles and streams
  from content type, `type` attributes, file extensions and elements, with
  duplicate merging, likely-advertisement and thumbnail detection, and
  "Unknown" for anything not known.
- Downloads through the browser's download manager: queue with a concurrency
  limit, progress with speed and time left, pause, resume, cancel, automatic
  retries after network errors, duplicate-name handling and safe file names.
- HLS and DASH downloads (video on demand, unencrypted) with quality, audio
  track and subtitle selection, assembled on disk in an offscreen document.
- MP4 output for streams: MPEG-TS (H.264 and AAC) and fragmented MP4 segments
  are saved as one standard MP4 file without re-encoding, and separate video
  and audio renditions are joined into it. The file is checked before it is
  saved; when MP4 cannot hold a stream's codecs, the original files are kept
  and a transport stream is never renamed to `.mp4`.
- Player recognition: video players and embeds from YouTube, Vimeo, Loom,
  Wistia, Skool, Mux and other platforms, recognised from their public
  addresses, including players in shadow DOM, lazily loaded frames and Media
  Source players, with title, thumbnail, duration and a link to the video's
  page. Players, media and what can be downloaded are listed separately.
- Page and player statuses: _No media detected_, _Video player detected_,
  _Additional site permission required_, _Playback has not started_,
  _Stream detected_, _Media source unavailable_, _Official download required_
  and _Protected media unsupported_, each with what to do next.
- Links to official download tools where a platform allows downloads only
  through them (YouTube Studio for your own uploads).
- Diagnostics in the popup: detector and site access state, readable and
  unreadable frames, what was found and filtered, and why; a report to copy or
  save that contains statuses, counts and site origins only.
- Course pages that change lessons without reloading are followed, and
  streams from video CDNs that allow any site to read their files are saved
  with the toolbar button alone.
- Clear refusals, with reasons, for encrypted and DRM-protected streams, live
  streams, Media Source players, unsupported streaming formats and manifests.
- Popup with search, category filters, sorting, preview, details, copy links,
  hiding items, stream quality selection and a download queue summary.
- Manager page with the library of detected media (grouping by site or type,
  multi-select, batch download, preview), downloads, history and settings.
- Creator workflow: source tracking, attribution taken only from what pages
  state, tags, projects, file name templates and inventory export to CSV,
  JSON and Markdown.
- Settings for detection, downloads, privacy and appearance, with import,
  export and reset; light and dark themes. Buttons, switches, drop-down
  lists, text boxes and checkboxes change when the pointer is over them.
- Documentation, real screenshots, unit tests, end-to-end tests in real
  Chromium and reproducible performance measurements.
- Release packages that are checked automatically before publishing
  (manifest, permissions, files, references, test data, secrets and
  checksums) and installed and updated in a clean browser profile in CI.

### Compatibility

- Tested in Chromium 159 and Brave 1.100. Chrome and Edge use the same
  package and are expected to work; check them by hand as described in
  `docs/testing.md`. Not every website is supported: see
  `docs/compatibility.md` for players, platforms and how far each was checked,
  and `docs/limitations.md` for what MediaGrab does not do.

### Security and privacy

- No accounts, telemetry, analytics, ads or remote code.
- Every page message validated against a schema; privileged requests accepted
  only from MediaGrab's own pages.
- Signed and secret URL parameters redacted from history and exports; saved
  file locations stored relative to the download folder.
- Private windows off by default; one-step clearing of all stored data.
