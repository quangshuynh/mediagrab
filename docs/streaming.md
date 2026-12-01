# Streaming (HLS and DASH)

Many sites deliver video as a stream: a manifest (`.m3u8` for HLS, `.mpd` for
DASH) that lists qualities, tracks and hundreds of short segments. A manifest
is not a video file, and MediaGrab never saves it as if it were one. It reads
the manifest, lets you choose what to save, downloads the segments and joins
them into a file.

## What is supported

### HLS

- Master playlists with several qualities (`EXT-X-STREAM-INF`), labelled by
  resolution (for example "720p") and estimated size.
- Alternative audio and subtitle renditions (`EXT-X-MEDIA`), with language and
  name when the playlist states them.
- MPEG-TS segments, saved as `.ts`; fragmented MP4 segments with an
  initialisation segment (`EXT-X-MAP`), saved as `.mp4` (video) or `.m4a`
  (audio); packed AAC and MP3 audio.
- Byte-range segments (`EXT-X-BYTERANGE`) and discontinuities, as long as the
  initialisation segment stays the same.
- WebVTT subtitle segments, merged into one `.vtt` file: one header, then
  the cues of every segment in order. Per-segment headers and
  `X-TIMESTAMP-MAP` lines are dropped, so cue times are used as written.
- Video on demand only: the playlist must end with `EXT-X-ENDLIST` or be
  marked `VOD`.

### DASH

- Static (on-demand), single-period manifests.
- `SegmentTemplate` with `$Number$`, `$Time$`, `$RepresentationID$` and
  `$Bandwidth$` (including width formats such as `$Number%05d$`), with or
  without `SegmentTimeline`; `SegmentList`; single-file representations
  (`BaseURL` with `SegmentBase`).
- Video and audio adaptation sets in MP4 or WebM, and WebVTT or TTML text
  tracks published as single files.

## How a stream is downloaded

1. When a stream appears in the popup or manager, MediaGrab reads its manifest
   (and, for HLS, the first media playlist) to list the qualities and tracks.
   This request goes to the stream's own server, as the page's player does.
2. You choose a quality (the default follows _Preferred stream quality_) and,
   where offered, an audio track and subtitles, then click _Download_.
3. The service worker starts an offscreen document. It fetches up to four
   segments at a time (each tried up to three times, with a 30-second
   timeout) and writes them in order into a temporary file in the browser's
   origin private file system. Only the segments in flight are held in memory.
4. The joined file's container is checked (for example that an MPEG-TS file
   starts with sync bytes), then the browser's download manager saves it under
   the name from your template. The temporary file is deleted.

Progress is shown segment by segment and the download can be cancelled at any
time. If the browser stops the service worker during a long download, the
offscreen document keeps working and the queue picks up its state when the
worker starts again.

## Separate audio and video

DASH almost always, and HLS often, keep audio and video in separate tracks.
MediaGrab saves them as two files next to each other (for example
`Title.mp4` and `Title (audio).m4a`; subtitles as `Title (subtitles).vtt`) and
says so before you download. Joining them into one file needs a multiplexer
such as FFmpeg:

```sh
ffmpeg -i "Title.mp4" -i "Title (audio).m4a" -c copy "Title (joined).mp4"
```

This is lossless and fast. Doing it inside MediaGrab is the job of the
optional companion app described in [companion.md](companion.md).

## What is refused, and why

| Case                                                                               | Behaviour                                                                                                                                           |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encrypted HLS (`EXT-X-KEY` or `EXT-X-SESSION-KEY` with a method other than `NONE`) | Listed as "encrypted or DRM-protected", not downloadable. MediaGrab does not fetch keys or decrypt anything, including AES-128 "clear key" streams. |
| DASH with `ContentProtection` (Widevine, PlayReady, FairPlay, ClearKey, CENC)      | Listed as DRM-protected, not downloadable.                                                                                                          |
| Live streams (HLS without `EXT-X-ENDLIST`, DASH `type="dynamic"`)                  | Listed as live; recording is not part of this version.                                                                                              |
| Multi-period DASH                                                                  | Refused: periods can switch codecs and timelines, which cannot be joined reliably without remuxing.                                                 |
| HLS whose initialisation segment changes mid-way                                   | Refused for the same reason.                                                                                                                        |
| Adobe HDS, Microsoft Smooth Streaming                                              | Recognised, not supported.                                                                                                                          |
| Manifests over 16 MB or with an unreasonable number of segments                    | Refused to protect memory.                                                                                                                          |
| Segment URLs that are not `http` or `https`                                        | Refused.                                                                                                                                            |

## Limits worth knowing

- Signed stream URLs expire. If a download fails partway with access errors,
  reload the page and start again.
- Quality labels and sizes come from the manifest. Sizes are estimates
  (bitrate × duration) and are marked with "≈".
- MediaGrab does not convert formats or re-encode. A `.ts` file plays in most
  players; some editors prefer MP4, which needs remuxing (`ffmpeg -i in.ts -c copy out.mp4`).
