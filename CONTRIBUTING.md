# Contributing to MediaGrab

Thanks for helping. Bug reports, test pages that break detection, fixes,
documentation and translations of ideas into tests are all welcome.

## Ground rules

MediaGrab saves media that a page already delivers to the browser in a form
the user can save. Contributions must keep it that way:

- **No circumvention.** No DRM removal or decryption, no extraction of keys or
  licences, no bypassing of logins, paywalls, rate limits, geo-blocking or
  other access controls, and no site-specific tricks that defeat a site's
  restrictions. Such pull requests are closed without review.
- **Explicit user action.** Nothing is downloaded without a click.
- **Local first.** No telemetry, analytics, remote configuration, remote code,
  accounts or mandatory servers.
- **Minimal permissions.** New permissions need a strong reason, should be
  optional where the browser allows it, and must be documented in
  [PRIVACY.md](PRIVACY.md).
- **Honest data.** Never invent metadata. Unknown values are shown as unknown;
  creator and licence come only from what a page states.

## Getting started

```sh
npm ci
npx playwright install chromium   # once, for the end-to-end tests
npm run dev                        # opens Chromium with MediaGrab loaded
npm run fixtures:serve             # local test pages on http://127.0.0.1:4173
```

[docs/development.md](docs/development.md) explains the project layout and
day-to-day workflow; [docs/architecture.md](docs/architecture.md) explains the
design.

## Before you open a pull request

```sh
npm run check       # typecheck, lint (incl. source character check), format, unit tests
npm run test:e2e    # real-browser tests (builds the extension first)
```

- Add or update tests with every behaviour change. Bug fixes start with a test
  that fails without the fix. Core logic belongs in `src/core` with unit tests;
  browser behaviour is covered end to end in `tests/e2e`.
- Test media must be generated or otherwise legally usable (see
  `tests/fixtures/site/README.md`). Never commit downloaded media, browser
  profiles, private URLs or anything from your own browsing.
- Keep the UI copy plain, specific and in sentence case. Errors say what
  happened and what to do next.
- Update the documentation and [CHANGELOG.md](CHANGELOG.md) when behaviour
  changes.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/):
  `feat(detection): …`, `fix(ui): …`, `docs: …`, `test(e2e): …`.
- One logical change per commit, with a message that explains why.
- Fill in the pull request template, including how you tested the change.

## Reporting bugs

Use the bug report form. Include the browser and version, MediaGrab's version,
what you expected and what happened. A public test page (or a minimal HTML
file) that reproduces detection problems helps most. Do not include private
URLs, signed links or personal data. Report vulnerabilities privately, as
described in [SECURITY.md](SECURITY.md).

## Licence

By contributing you agree that your contribution is licensed under the
project's [MIT licence](LICENSE).
