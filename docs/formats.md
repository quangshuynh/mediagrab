# Supported formats

MediaGrab recognises media by evidence, strongest first: the server's
`Content-Type`, the element's `type` attribute, the file extension, and the
kind of element. Generic types such as `application/octet-stream` or
`text/plain` are ignored as evidence. When nothing identifies the format, the
popup says "Unknown format" rather than guessing.

## Downloadable files

| Category  | Extensions                                                                                                    | Main MIME types                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Video     | `mp4` `m4v` `webm` `mov` `qt` `mkv` `avi` `mpeg` `mpg` `ogv` `3gp` `3g2` `wmv` `flv` `m2ts` `mts`             | `video/mp4`, `video/webm`, `video/quicktime`, `video/x-matroska`, `video/x-msvideo`, `video/mpeg`, `video/ogg`, `video/3gpp`, `video/x-ms-wmv`, `video/x-flv`                             |
| Audio     | `mp3` `wav` `aac` `m4a` `m4b` `ogg` `oga` `flac` `opus` `weba` `wma` `aif` `aiff` `mka` `amr` `mid` `midi`    | `audio/mpeg`, `audio/wav`, `audio/aac`, `audio/mp4`, `audio/ogg`, `audio/flac`, `audio/opus`, `audio/webm`, `audio/x-ms-wma`, `audio/aiff`, `audio/x-matroska`, `audio/amr`, `audio/midi` |
| Images    | `jpg` `jpeg` `jpe` `jfif` `png` `apng` `webp` `avif` `gif` `svg` `bmp` `ico` `tif` `tiff` `heic` `heif` `jxl` | `image/jpeg`, `image/png`, `image/apng`, `image/webp`, `image/avif`, `image/gif`, `image/svg+xml`, `image/bmp`, `image/x-icon`, `image/tiff`, `image/heic`, `image/heif`, `image/jxl`     |
| Subtitles | `vtt` `srt` `ttml` `dfxp` `ass` `ssa`                                                                         | `text/vtt`, `application/x-subrip`, `application/ttml+xml`, `text/x-ssa`                                                                                                                  |

Common aliases are understood too (for example `audio/x-wav`, `audio/mp3`,
`image/jpg`, `video/avi`, `application/x-mpegurl`).

Other `video/*`, `audio/*` and `image/*` types are listed in their category
with the type the server reported. Media embedded as `data:` URLs is
downloadable up to 2 MB.

MediaGrab saves files exactly as the server delivers them. It does not
convert formats; whether a file plays depends on your media player.

## Streams

| Format                              | Status                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------- |
| HLS (`.m3u8`)                       | Downloadable when it is video on demand and unencrypted                   |
| DASH (`.mpd`)                       | Downloadable when it is static (on demand), single-period and unprotected |
| Adobe HDS (`.f4m`)                  | Recognised, not supported                                                 |
| Microsoft Smooth Streaming (`.ism`) | Recognised, not supported                                                 |

Stream segments (`.ts`, `.m4s`, `.cmfv`, `.cmfa`) are not listed one by one.
They are counted, and when a page plays segments without a visible manifest,
one item explains why that playback cannot be saved. See
[streaming.md](streaming.md) for the details.

## Recognised but never downloaded

| What                                                                            | Why                                                                                                                                  |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Encrypted HLS (`EXT-X-KEY` other than `NONE`) and DASH with `ContentProtection` | Protected media; MediaGrab does not decrypt or circumvent protection                                                                 |
| Live streams (HLS without `EXT-X-ENDLIST`, dynamic DASH)                        | Live recording is not part of this version                                                                                           |
| Media Source players (`blob:` URLs)                                             | The page assembles the media in memory; there is no file to save. A stream manifest found on the same page can be downloaded instead |
| `data:` URLs over 2 MB                                                          | Kept out of memory on purpose                                                                                                        |

## Detected versus downloadable

Every item shows whether it can be downloaded. Items that cannot are greyed
out, explain why, and have no download button. A manifest is never presented
as if it were the video: stream items show the qualities and tracks the
manifest offers and are downloaded segment by segment.
