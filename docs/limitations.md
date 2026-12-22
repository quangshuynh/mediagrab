# Known limitations

MediaGrab is deliberately limited in some areas, and browsers limit it in
others. This page lists what it does not do, and why.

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
  that reverse-engineers a site's player or API. Players such as YouTube,
  Vimeo or Loom are recognised from their public addresses only (the provider
  and the video id in the address); MediaGrab never reads a player's private
  API, deciphers signatures or extracts streams a player does not load in the
  open.
- **Platforms that offer downloads only through their own tools** (YouTube,
  Dailymotion, Facebook, TikTok, Twitch) are listed with _Official download
  required_ and a link to those tools where one exists, never downloaded from
  their players.
- **Not every website is supported.** What MediaGrab does with each kind of
  player, and how far that was checked, is in
  [compatibility.md](compatibility.md#sites-and-players).
- **Nothing downloads without a click.** There is no automatic downloading.

## Not in this version

- **Live streams** are recognised but not recorded.
- **YouTube's length while an advertisement plays:** when you go from one YouTube
  video to the next without reloading the page, the length shown can be that of
  an advertisement until the video itself starts.
- **Separate audio and video tracks are joined only when their formats
  allow it**: both fragmented MP4, or both MPEG-TS with H.264 and AAC. Other
  combinations (WebM, packed audio, mixed containers) are saved as two files
  (see [streaming.md](streaming.md#separate-audio-and-video)).
- **No format conversion, trimming or re-encoding.** Streams are copied into
  MP4 without re-encoding when their codecs allow it; otherwise they are saved
  as delivered (for example `.ts` with MP3 or AC-3 audio). See
  [streaming.md](streaming.md#mp4-output).
- **Multi-period DASH** and HLS streams whose initialisation segment changes
  are refused: their parts can differ in codec and timeline, and joining them
  could produce a file that plays wrongly.
- **Adobe HDS and Microsoft Smooth Streaming** are not supported.
- **Media Source players** (`blob:` URLs) cannot be saved unless the page also
  exposes an HLS or DASH manifest that MediaGrab can see.
- **Firefox and Safari** are not supported yet (see [roadmap.md](roadmap.md)).
- **No store listing, so no automatic updates.** MediaGrab is installed as an
  unpacked extension. You update it by replacing its files (see
  [installation.md](installation.md#updating)), and some browser versions show
  a developer-mode notice when they start.

## Browser constraints

- **Pages MediaGrab cannot read:** browser pages (`chrome://`, `edge://`),
  extension stores, other extensions' pages, the new tab page, and `file://`
  pages. Browsers do not allow extensions there.
- **Media in cross-origin frames** is found when MediaGrab has access to the
  frame's site (automatic detection with that site allowed, or all sites);
  on click, the browser only grants access to the top page's site. Such a
  player is listed with _Additional site permission required_ and an _Allow_
  button for the player's site.
- **Frames are recognised as players** from their address (known providers)
  or from the player features they ask for (autoplay and full screen,
  encrypted media, picture-in-picture). Other frames are not listed as
  players; _Diagnostics_ shows them, marked _No player found_.
- **Network detection needs site access.** On click (`activeTab`) MediaGrab
  sees the page's elements but not requests the page made before the click.
  Starting playback after opening the popup, or allowing the site, helps.
- **Access you allow applies to pages opened from then on.** Pages that were
  already open need a reload to be watched automatically. Access you take away
  ends at once, in open pages too.
- **Private windows and cookies.** A download started from a private window is
  requested with the cookies of your ordinary windows, because that is what
  the browser gives extensions there. The website can therefore recognise you.
  _Work in private windows_ says so and is off by default.
- **The service worker can be stopped by the browser** when idle. MediaGrab
  restores its state when it starts again; a stream download in progress
  continues in the offscreen document. Closing the browser or reloading the
  extension does end a stream download. It is marked as failed and can be
  started again.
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
- A file that a page offers under two different addresses is listed twice.
- A stream is named after its player or page. Where neither has a title, its
  name is the one in its address, which can be a meaningless identifier.
- Text tracks that hold preview pictures or chapter marks for a player are listed
  under subtitles, because they have the same format.
- Images whose size is unknown are always listed; very small images are
  hidden once their size is known.
- A tab keeps at most 400 media items (the least recently seen are dropped
  first) and the detector reports at most 3,000 items per page, to bound
  memory on very large pages.
