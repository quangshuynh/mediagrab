# Roadmap

Plans, in the order they are meant to be worked on. Nothing here will add DRM
circumvention, access control bypass, accounts, telemetry or mandatory servers.

**Interval numbers are not version numbers.** An interval is a stage of
development; a release has a version of its own. Intervals 1.0 and 1.1 became
version 1.0.0. Interval 1.2 prepared version 1.0.1, which was not published by
itself: its fixes are part of version 1.1.0, to which interval 1.3 leads. Interval
2.0 does not have to become version 2.0.0.

Phase 1 is the state of the project today. Work on phases 2 to 4 has not
started. The notes below an interval are ideas collected so far, not promises.

## Phase 1: Foundation

- **1.0: Core extension** (done).
- **1.1: Real-world compatibility and release hardening** (done, released as
  1.0.0).
- **1.2: Release qualification and v1.0.0 preparation** (done). Version 1.0.0 had
  already been published when this interval began, so its fixes went into 1.0.1.
- **1.3: Live site compatibility, detection accuracy and Quick Grab** (done, leads
  to 1.1.0).

What each interval covered is in [progress.md](progress.md).

## Phase 2: Detection and processing

- **2.0: Detection Engine 2.0**
  - Checks in a real Skool classroom and on other websites that need an account,
    by people who have one, following the
    [checklist](testing.md#skool-checklist). They decide what comes next there: the
    diagnostics report now tells a refusal, an expired address and missing access
    apart.
  - Embedded players that stay on the page while the page around them changes
    without reloading: they are listed again only after a scan.
  - Players that were already playing when MediaGrab was first opened: an offer to
    load the page again and to watch it from the start.
  - Evidence for more kinds of pages: several players that play at the same time,
    and qualities that a page asks for long after the video began.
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
  - Choosing a preferred quality once, for lessons that are saved one after the
    other.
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
