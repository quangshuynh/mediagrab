# Roadmap

Plans, in the order they are meant to be worked on. Nothing here will add DRM
circumvention, access control bypass, accounts, telemetry or mandatory servers.

**Interval numbers are not version numbers.** An interval is a stage of
development; a release has a version of its own. Intervals 1.0 and 1.1 became
version 1.0.0, and interval 1.2 leads to version 1.0.1. Interval 2.0 does not
have to become version 2.0.0.

Phase 1 is the state of the project today. Work on phases 2 to 4 has not
started. The notes below an interval are ideas collected so far, not promises.

## Phase 1: Foundation

- **1.0: Core extension** (done).
- **1.1: Real-world compatibility and release hardening** (done, released as
  1.0.0).
- **1.2: Release qualification and v1.0.0 preparation** (done). Version 1.0.0 had
  already been published when this interval began, so its fixes go into 1.0.1.

What each interval covered is in [progress.md](progress.md).

## Phase 2: Detection and processing

- **2.0: Detection Engine 2.0**
  - Checks on more real sites: Skool classrooms, Loom and Wistia players, streams
    on live sites, following the procedure in
    [testing.md](testing.md#manual-checks-before-a-release).
- **2.1: Streaming reliability**
  - Multi-period DASH where periods share codecs and timelines.
  - Recording of unencrypted live streams, from now until stopped, with a size
    limit.
- **2.2: Optional local media companion**
  - A helper for what a browser extension cannot do well. It stays optional, with
    a fixed list of operations, no shell and no network. The design is in
    [companion.md](companion.md).
- **2.3: Media conversion and processing**
  - Codecs that MP4 cannot hold, other output formats, trimming. Needs the
    companion.

## Phase 3: Productivity

- **3.0: Advanced download manager**
  - Keyboard shortcuts, and a context menu entry for links to media.
- **3.1: Media organization**
  - Import of an exported inventory, bulk editing.
- **3.2: Transcriber integration**
- **3.3: Creator workflow and attribution**
  - Licence presets, bulk editing of attribution.

## Phase 4: Expansion

- **4.0: Firefox compatibility**
  - Firefox supports Manifest V3 but not offscreen documents; stream assembly
    would run in its background page instead.
- **4.1: Public product website**
- **4.2: Browser store distribution**
  - Chrome Web Store and Microsoft Edge Add-ons, with automatic updates, using
    the packages CI already builds.
- **4.3: Long-term stability, accessibility and localization**
  - A review of the popup and manager with screen readers, and translations.

## Not planned

- Downloading or recording DRM-protected media.
- Site-specific extractors that defeat a site's restrictions.
- Cloud sync, accounts or anything that sends data off the device.
