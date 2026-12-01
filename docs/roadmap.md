# Roadmap

Plans, roughly in order. Nothing here will add DRM circumvention, access
control bypass, accounts, telemetry or mandatory servers.

## Next interval (1.1): release readiness and the companion app

- **Store listings** for the Chrome Web Store and Microsoft Edge Add-ons, with
  automatic updates, using the packages CI already builds.
- **Optional FFmpeg companion** (see [companion.md](companion.md)): a small
  native helper, installed separately, that MediaGrab talks to through native
  messaging to join separate audio and video tracks into one file, remux
  `.ts` to `.mp4`, extract audio and trim clips. Only allowlisted operations,
  no shell, no network.
- **Release checklist automation**: hand-checked permission prompts and the
  Edge and Brave smoke test written down as a script.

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
