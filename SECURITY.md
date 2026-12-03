# Security policy

## Supported versions

Security fixes are made for the latest release. MediaGrab is distributed as an
unpacked extension, so updating means installing the newest release package
(see [docs/installation.md](docs/installation.md)).

| Version              | Supported |
| -------------------- | --------- |
| 1.x (latest release) | Yes       |
| Older releases       | No        |

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub:
[Security → Report a vulnerability](https://github.com/quangshuynh/mediagrab/security/advisories/new).
Do not open a public issue for a vulnerability.

Include what you found, the steps or a test page to reproduce it, the browser
and MediaGrab version, and the impact you see. You will get an acknowledgement
within seven days and a plan or fix as soon as the issue is understood.
Reports are credited in the release notes unless you prefer otherwise.

## Scope

In scope, for example:

- a web page making MediaGrab run code, read data it should not, or change its
  state (messages from pages are untrusted and validated);
- cross-site scripting in the popup or manager, for example through media
  titles, file names or page metadata;
- MediaGrab reading or storing cookies, credentials, request headers or
  traffic of sites it was not given access to;
- secrets (tokens, signatures, credentials) left unredacted in stored history,
  the inventory or exports;
- the diagnostics report containing page or media addresses, titles, file
  names, tokens or other page content;
- path traversal or unsafe characters in saved file names;
- downloads started without a user action;
- weaknesses in the build, release or dependency pipeline.

Out of scope:

- requests to add DRM removal, decryption, signature deciphering, paywall or
  login bypass, player restriction workarounds or other circumvention. These
  are not security issues and will not be implemented;
- issues that need a compromised browser or operating system;
- media a site serves openly being downloadable.

## How MediaGrab is hardened

- Minimal permissions; website access is optional, granted per site and
  revocable. Browser-internal pages and extension stores are never scanned.
- Every message from a page is parsed with a strict schema (Zod) and size
  limits. Messages for privileged actions are accepted only from MediaGrab's
  own pages.
- React renders all page-derived text as text; no `innerHTML`. Only `http`,
  `https` and media `data:` URLs are handled; `javascript:`, `file:` and other
  schemes are rejected. Links opened from MediaGrab are checked first.
- Manifest V3's default content security policy, which MediaGrab does not
  relax, forbids remote and inline scripts and `eval`. Fonts, icons and all
  code are bundled; nothing executable is loaded from the network.
- File names are sanitised (reserved names, control and path characters,
  length) before they reach the download manager.
- A source check rejects invisible and bidirectional control characters
  (Trojan Source) in the code base. Dependencies are kept current by Dependabot
  and checked in CI.
- Players are recognised from their public addresses only. MediaGrab does not
  call players' private APIs, decipher signed addresses or load anything a
  player keeps from the page.
- The diagnostics report is built from statuses, counts and origins; tests
  check that it contains no page addresses, titles, file names or tokens.
- Release packages are checked before they are published: exact permissions,
  no host permissions or static content scripts, no source maps, test data or
  anything that looks like a key or token, and matching checksums
  (`SHA256SUMS.txt`). CI installs the release package in a clean profile and
  updates it in place.
