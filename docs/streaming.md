# Streaming (HLS and DASH)

Many sites deliver video as a stream: a manifest (`.m3u8` for HLS, `.mpd` for
DASH) that lists qualities, tracks and hundreds of short segments. A manifest
is not a video file, and MediaGrab never saves it as if it were one. It reads
the manifest, lets you choose what to save, downloads the segments and joins
them into a file: a standard MP4 file whenever the stream's codecs allow it,
otherwise the stream's own format.

## What is supported

### HLS

- Master playlists with several qualities (`EXT-X-STREAM-INF`), labelled by
  resolution (for example "720p") and estimated size.
- Alternative audio and subtitle renditions (`EXT-X-MEDIA`), with language and
  name when the playlist states them.
- MPEG-TS segments, saved as `.mp4` when they carry H.264 video and AAC
  audio (the usual case) and as `.ts` otherwise; fragmented MP4 segments with
  an initialisation segment (`EXT-X-MAP`), saved as `.mp4` (video) or `.m4a`
  (audio); packed AAC and MP3 audio.
- Byte-range segments (`EXT-X-BYTERANGE`) and discontinuities, as long as the
  initialisation segment stays the same.
- Playlists that list a quality several times, once per server or per sound
  format: each quality is offered once, and the sound that belongs to it is
  chosen with it.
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

1. When streams appear in the popup or manager, MediaGrab reads the manifests of the
   first eight (and, for HLS, the first media playlist of each) to list the
   qualities and tracks. The others are read when you ask for them or download them.
   These requests go to the stream's own server, as the page's player's do. A
   request that the server refused is not repeated by itself.
2. You choose a quality (the default follows _Preferred stream quality_) and,
   where offered, an audio track and subtitles, then click _Download_.
3. The service worker starts an offscreen document. It asks for the first segment
   alone. When its server may not be read, MediaGrab tries once more, then says which
   site needs your permission, and goes on once you have given it. After the first
   segment it fetches up to four at a time and writes them in order into a
   temporary file in the browser's origin private file system. At most 8 MB per
   segment wait in memory; a segment may be as large as the whole film.
   A slow server is no reason to give up, only a silent one: after 30 seconds
   without any data, or when the connection breaks, the segment continues where
   it stopped. The download fails when three attempts in a row bring nothing.
4. The joined file's container is checked (for example that an MPEG-TS file
   starts with sync bytes).
5. When the codecs allow it, a second pass over the local file copies the
   samples into one MP4 file (see [MP4 output](#mp4-output)). Then the
   browser's download manager saves the result under the name from your
   template, and the temporary files are deleted.

Progress is shown as it downloads, then as "Creating MP4 file" with its own
percentage. The download can be cancelled at any time, which deletes its
temporary files. If the browser stops the service worker during a long
download, the offscreen document keeps working and the queue picks up its state
when the worker starts again. If the browser itself is closed, the temporary
files are deleted the next time MediaGrab starts.

## MP4 output

MediaGrab turns these into one standard MP4 file, without re-encoding:

| Stream                                                           | Result                                   |
| ---------------------------------------------------------------- | ---------------------------------------- |
| MPEG-TS with H.264 video and AAC audio (most HLS)                | `Title.mp4` (or `Title.m4a`, audio only) |
| Separate video and audio tracks, both fragmented MP4 (HLS, DASH) | `Title.mp4` with both tracks             |
| Separate video and audio tracks, both MPEG-TS with H.264 and AAC | `Title.mp4` with both tracks             |
| A single fragmented MP4 track                                    | Already MP4: saved as joined             |

How it works:

- Nothing is decoded or re-encoded: the compressed frames are copied as they
  are, so quality is the original's and the work takes seconds even for long
  videos. Video frames become MP4 samples and their parameter sets move into
  the sample description; AAC frames lose their ADTS headers. Fragmented MP4
  tracks keep their sample description byte for byte, whatever their codec.
- Memory stays at one chunk at a time: the media data is written as it is
  read and the sample index is written at the end.
- Timing comes from the stream's own timestamps. Edit lists keep each track's
  original start, so audio and video stay aligned as they were; the delay
  caused by B-frame reordering and AAC encoder priming is skipped as a player
  would skip it. The pixel aspect ratio of scaled renditions is kept.
- Where a track has a gap of up to five seconds, the last frame before it is
  shown longer, so that sound and picture still meet afterwards. A larger jump,
  a jump backwards, a discontinuity announced by the playlist or a timestamp
  that wraps around starts a new timeline, which continues directly after the
  old one. Each such break can shift sound against picture by less than one
  frame.
- DASH streams whose picture and sound start at different times
  (`presentationTimeOffset`) are aligned by those times.
- The finished file's structure is checked (sample tables that agree, every
  chunk inside the media data) before it is offered for download.
- The copy needs free browser storage for a second file of the same size
  while it runs.

MediaGrab keeps the stream's own format instead, unchanged, when:

- a transport stream carries other codecs (for example HEVC, MP3, AC-3 or
  E-AC-3 audio), is scrambled, or changes its tracks or audio format mid-way;
- a fragmented MP4 track is encrypted or switches sample descriptions;
- separate tracks use different containers (for example WebM, or packed AAC
  audio next to MPEG-TS video);
- there is not enough free storage for the copy, or the result fails its
  check.

A transport stream is never renamed to `.mp4`: either a real MP4 file is
written, or the `.ts` file is saved as it was delivered.

## Separate audio and video

DASH almost always, and HLS often, keep audio and video in separate tracks.
When both are fragmented MP4, or both MPEG-TS with H.264 and AAC, MediaGrab
joins them into one MP4 file as described above. Otherwise it saves them as
two files next to each other (for example `Title.webm` and
`Title (audio).webm`; subtitles as `Title (subtitles).vtt`). The popup says
so before you download. Such files can be joined losslessly with FFmpeg:

```sh
ffmpeg -i "Title.webm" -i "Title (audio).webm" -c copy "Title (joined).webm"
```

## What is refused, and why

| Case                                                                               | Behaviour                                                                                                                                           |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encrypted HLS (`EXT-X-KEY` or `EXT-X-SESSION-KEY` with a method other than `NONE`) | Listed as "encrypted or DRM-protected", not downloadable. MediaGrab does not fetch keys or decrypt anything, including AES-128 "clear key" streams. |
| DASH with `ContentProtection` (Widevine, PlayReady, FairPlay, ClearKey, CENC)      | Listed as DRM-protected, not downloadable.                                                                                                          |
| Live streams (HLS without `EXT-X-ENDLIST`, DASH `type="dynamic"`)                  | Listed as live; recording is not part of this version.                                                                                              |
| Multi-period DASH                                                                  | Refused: periods can differ in codec and timeline, and joining them could produce a file that plays wrongly.                                        |
| HLS whose initialisation segment changes mid-way                                   | Refused for the same reason.                                                                                                                        |
| Adobe HDS, Microsoft Smooth Streaming                                              | Recognised, not supported.                                                                                                                          |
| Manifests over 16 MB or with an unreasonable number of segments                    | Refused to protect memory.                                                                                                                          |
| Segment URLs that are not `http` or `https`                                        | Refused.                                                                                                                                            |

## Limits worth knowing

- Signed stream addresses expire. When those of the chosen quality have expired
  before a download starts, MediaGrab asks the stream's manifest for new ones, once,
  and keeps your choice. If the manifest's own address has expired too, reload the
  page, start the video and click _Retry_: the download then uses the new address.
- Quality labels and sizes come from the manifest. Sizes are estimates
  (bitrate × duration) and are marked with "≈".
- MediaGrab copies streams into MP4 but never re-encodes. A transport stream
  with other codecs stays `.ts`, which plays in most players; an editor that
  needs MP4 can get it with `ffmpeg -i in.ts -c copy out.mp4` when the codecs
  fit, or by re-encoding.
