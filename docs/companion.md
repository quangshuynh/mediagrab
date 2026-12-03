# Optional local companion (design)

Status: design only. Nothing in MediaGrab 1.0 needs or uses a companion.

Some jobs are beyond what a browser extension can do well. This document
describes an optional desktop helper, the _MediaGrab companion_, that would
let MediaGrab ask FFmpeg for specific operations.

## Evaluation for 1.0

The two most requested jobs, remuxing MPEG-TS to MP4 and joining separate
audio and video tracks, turned out not to need FFmpeg: they copy compressed
samples from one container into another, which MediaGrab now does itself (see
[streaming.md](streaming.md#mp4-output)). That covers the common stream
formats (H.264 and AAC in MPEG-TS, any codec in fragmented MP4) without an
install, a native host or a new permission, and downloads never depend on a
helper.

A companion remains the right tool, and stays a design, for what needs a
decoder or many container formats:

- transport streams with other codecs (HEVC, MP3, AC-3, E-AC-3) into MP4, and
  WebM or mixed-container tracks into one file;
- extracting audio into other formats, trimming at arbitrary frames,
  re-encoding;
- verifying playback-level details (A/V sync drift, decode errors) beyond the
  structural check MediaGrab runs.

It was not built for 1.0: the remaining cases are uncommon on the sites
MediaGrab targets, and a native helper adds an installer, signing and a
second release process. The design below is kept for when that changes.

## Principles

- **Optional.** Every current feature works without it. The settings page
  shows whether it is installed; nothing prompts users to install it.
- **Local only.** The companion never opens network connections, never
  downloads FFmpeg or updates on its own, and only touches files MediaGrab
  saved.
- **Allowlisted operations.** The extension sends a named operation with
  validated parameters. The companion builds the FFmpeg arguments itself; no
  shell, no free-form command lines, no arbitrary paths.
- **Same privacy rules** as the extension: no telemetry, no logs containing
  URLs or file names beyond a local, size-capped debug log the user can turn
  on.

## Why native messaging

| Option                                                | Verdict                                                                                                                                                                                                                             |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FFmpeg compiled to WebAssembly inside the extension   | Tens of megabytes added to every install; single-threaded unless the extension enables cross-origin isolation; memory limits make long files fail; slow for remuxing large files. Kept as a possible fallback for small files only. |
| A local HTTP server                                   | Any web page could try to reach it; needs authentication and port management. Rejected.                                                                                                                                             |
| **Native messaging** (`chrome.runtime.connectNative`) | The browser starts the helper only for MediaGrab's extension ID, over stdin/stdout. No open ports. Chosen.                                                                                                                          |

## Components

```
MediaGrab (extension)                     MediaGrab companion (native host)
┌─────────────────────────────┐  stdio   ┌──────────────────────────────────┐
│ CompanionClient             │◀────────▶│ message loop (length-prefixed    │
│  - optional permission:     │  JSON    │ JSON, max 1 MB per message)      │
│    nativeMessaging          │          │ operation allowlist + validation │
│  - job queue, progress      │          │ FFmpeg runner (bundled binary,   │
└─────────────────────────────┘          │ spawn without shell)             │
                                         └──────────────────────────────────┘
```

- The extension declares `nativeMessaging` as an **optional** permission,
  requested when the user enables the companion in settings.
- The companion is installed by its own installer, which registers the native
  messaging host manifest for Chrome, Edge and Brave with
  `allowed_origins` set to MediaGrab's extension ID only.
- FFmpeg is bundled with the companion (LGPL build), with its licence and
  source offer, and verified by checksum at build time.

## Protocol

Messages are JSON, at most 1 MB, with a protocol version.

```json
{ "v": 1, "id": "job-42", "op": "mux", "inputs": [12, 13], "output": { "name": "Title.mp4" } }
```

- **Inputs** are browser download IDs, not paths. The extension resolves them
  with `chrome.downloads.search` and sends the paths it got from the browser;
  the companion accepts only files inside the browser's download folder (or
  the folder the user chose for the companion) and refuses symbolic links and
  paths with `..`.
- **Output** is a file name only. The companion writes next to the first
  input, never overwrites (it adds a number), and reports the final path.

Allowed operations (version 1):

| `op`            | FFmpeg equivalent                             | Parameters                                      |
| --------------- | --------------------------------------------- | ----------------------------------------------- |
| `probe`         | `ffprobe -show_streams -show_format -of json` | one input                                       |
| `mux`           | `-i video -i audio -map 0:v -map 1:a -c copy` | two inputs                                      |
| `remux`         | `-i input -c copy output.mp4`                 | one input, target container from an allowlist   |
| `extract-audio` | `-i input -vn -c:a copy`                      | one input                                       |
| `trim`          | `-ss start -to end -i input -c copy`          | one input, times as numbers within the duration |

Responses: `{ "id", "status": "progress" | "done" | "error", "progress"?, "output"?, "error"? }`.
Errors use fixed codes (`input-not-allowed`, `ffmpeg-failed`, `unsupported`).

## Security review points

- Validate every message with the same schema discipline as the extension
  (sizes, types, enums); reject unknown fields.
- Never pass user strings into FFmpeg options; only numbers and allowlisted
  values become arguments, file names are sanitised and passed as separate
  arguments.
- Run FFmpeg with a time limit and a lowered priority; cancel on request or
  when the extension disconnects.
- Sign the installer and binaries; publish checksums.

## Testing plan

- Unit tests for message validation and argument building (no FFmpeg needed).
- Integration tests running the companion with the bundled FFmpeg against the
  generated fixture media; output verified with `ffprobe`.
- End-to-end tests in Chromium with a test native host manifest pointing at
  the built companion.
