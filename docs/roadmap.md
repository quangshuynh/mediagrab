# Roadmap

Plans, roughly in order. Nothing here will add DRM circumvention, access
control bypass, accounts, telemetry or mandatory servers.

## Interval 1.1: real-world compatibility and release hardening (done)

Part of the 1.0.0 release; see [progress.md](progress.md#interval-11-real-world-compatibility-and-release-hardening).

- Players and embeds recognised with their provider, title, thumbnail and
  duration; YouTube pointed to its official download method.
- One status per page and per player, and a diagnostics panel with a report
  that contains no page content.
- Streams saved as one MP4 file without re-encoding, with separate video and
  audio joined, so the FFmpeg companion is no longer needed for that.
- Release packages verified automatically and installed and updated in a
  clean profile in CI; a manual release candidate workflow.

## Next

- **Store listings** for the Chrome Web Store and Microsoft Edge Add-ons, with
  automatic updates, using the packages CI already builds.
- **Checks on more real sites**: Skool classrooms, Loom and Wistia players
  and DASH streams on live sites, following the manual procedure in
  [testing.md](testing.md#manual-checks-before-a-release); results go into
  [compatibility.md](compatibility.md).
- **Optional FFmpeg companion** (see [companion.md](companion.md)) remains a
  design: MP4 output no longer needs it. It would be the route to format
  conversion, trimming and codecs MP4 cannot hold. Only allowlisted
  operations, no shell, no network.

## Later

- **Firefox build** from the same code base. Firefox supports Manifest V3 but
  not offscreen documents; stream assembly would run in its background page
  instead.
- **Live stream recording** (unencrypted HLS and DASH): record from now until
  stopped, with a size limit.
- **Multi-period DASH** where periods share codecs and timelines.
- **Keyboard shortcuts** for the popup and a context-menu entry for links to
  media.
- **Localisation** of the interface.
- **Inventory improvements**: bulk editing of attribution, import of an
  exported inventory, licence presets.
- **Accessibility audit** of the popup and manager with screen readers.

## Not planned

- Downloading or recording DRM-protected media.
- Site-specific extractors that defeat a site's restrictions.
- Cloud sync, accounts or anything that sends data off the device.
