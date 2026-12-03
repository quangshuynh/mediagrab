# Known limitations

MediaGrab 1.0 is deliberately limited in some areas. This page lists what it
does not do, and why.

## By design (will not change)

- **Protected media is never downloaded.** Encrypted HLS, DASH with
  `ContentProtection` (Widevine, PlayReady, FairPlay, ClearKey) and any other
  DRM-protected media are recognised and explained, not downloaded. MediaGrab
  does not fetch keys, decrypt or record protected playback.
- **No circumvention of access controls.** Logins, paywalls, expiring or
  signed links, referrer checks, rate limits and geo-blocking are respected.
  If a server refuses a download, MediaGrab reports the refusal.
- **No site-specific extractors.** MediaGrab works from what pages and players
  expose in general (elements, manifests, responses). It has no per-site code
  that reverse-engineers a site's player or API.
- **Nothing downloads without a click.** There is no automatic downloading.

## Not in this version

- **Live streams** are recognised but not recorded.
- **Separate audio and video tracks are joined only when their formats
  allow it**: both fragmented MP4, or both MPEG-TS with H.264 and AAC. Other
  combinations (WebM, packed audio, mixed containers) are saved as two files
  (see [streaming.md](streaming.md#separate-audio-and-video)).
- **No format conversion, trimming or re-encoding.** Streams are copied into
  MP4 without re-encoding when their codecs allow it; otherwise they are saved
  as delivered (for example `.ts` with MP3 or AC-3 audio). See
  [streaming.md](streaming.md#mp4-output).
- **Multi-period DASH** and HLS streams whose initialisation segment changes
  are refused, because joining them reliably needs remuxing.
- **Adobe HDS and Microsoft Smooth Streaming** are not supported.
- **Media Source players** (`blob:` URLs) cannot be saved unless the page also
  exposes an HLS or DASH manifest that MediaGrab can see.
- **Firefox and Safari** are not supported yet (see [roadmap.md](roadmap.md)).
- **No store listing.** MediaGrab is installed as an unpacked extension, so the
  browser does not update it automatically and shows a developer-mode notice
  on some versions.

## Browser constraints

- **Pages MediaGrab cannot read:** browser pages (`chrome://`, `edge://`),
  extension stores, other extensions' pages, the new tab page, and `file://`
  pages. Browsers do not allow extensions there.
- **Media in cross-origin frames** is found when MediaGrab has access to the
  frame's site (automatic detection with that site allowed, or all sites);
  on click, the browser only grants access to the top page's site.
- **Network detection needs site access.** On click (`activeTab`) MediaGrab
  sees the page's elements but not requests the page made before the click.
  Starting playback after opening the popup, or allowing the site, helps.
- **The service worker can be stopped by the browser** when idle. MediaGrab
  restores its state when it starts again; a stream download in progress
  continues in the offscreen document, and an interrupted one is marked as
  failed and can be retried.
- **Chromium resumes some interrupted downloads by itself.** MediaGrab follows
  the browser's own state for those downloads.
- **Subtitle timing in merged HLS WebVTT files** follows the cue times as
  written; `X-TIMESTAMP-MAP` offsets are not applied.

## Detection accuracy

- Metadata is only what pages and servers state. Sizes are "Unknown" until a
  server reports them; stream sizes are estimates (bitrate × duration).
- Advertisement detection uses known ad-serving hosts and ad containers. It can
  miss ads or, rarely, flag non-ads; flagged items are hidden by default and
  can be shown with _Show likely advertisements_.
- Images whose size is unknown are always listed; very small images are
  hidden once their size is known.
- A tab keeps at most 400 media items (the least recently seen are dropped
  first) and the detector reports at most 3,000 items per page, to bound
  memory on very large pages.
