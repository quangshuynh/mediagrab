# Changelog

All notable changes to MediaGrab are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/).

## [1.0.0] - Unreleased

The first release: media detection and downloading for Chromium browsers.

### Added

- Detection on request: clicking the toolbar button scans the current page
  once, without standing website access (`activeTab`).
- Automatic detection on sites the user allows (per site or all sites,
  revocable), including content added later, lazy-loaded images, frames,
  single-page-app navigation and pages restored from the back/forward cache.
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
  export and reset; light and dark themes.
- Documentation, real screenshots, unit tests, end-to-end tests in real
  Chromium and reproducible performance measurements.

### Security and privacy

- No accounts, telemetry, analytics, ads or remote code.
- Every page message validated against a schema; privileged requests accepted
  only from MediaGrab's own pages.
- Signed and secret URL parameters redacted from history and exports; saved
  file locations stored relative to the download folder.
- Private windows off by default; one-step clearing of all stored data.
