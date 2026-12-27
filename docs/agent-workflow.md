# Agent task guide

Use [architecture](architecture.md#code-layout) to locate the affected module. Start with the relevant section and the smallest local fixture. [Testing](testing.md) and the [contribution rules](../CONTRIBUTING.md) cover the checks before review. The route IDs also appear in the optional `contextpilot.json`.

| Route           | Start here                                                                                        | Focused verification                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `detection`     | [Runtime layout](architecture.md#code-layout)                                                     | Detection and content scanner tests, then the local detection fixture                                |
| `browser-apis`  | [Security](../SECURITY.md#how-mediagrab-is-hardened) and [permissions](../PRIVACY.md#permissions) | Platform unit tests and the affected site-access flow                                                |
| `downloads`     | [Download flow](streaming.md#how-a-stream-is-downloaded)                                          | Background downloads and core download tests                                                         |
| `parsers`       | [Supported media](formats.md) and [streaming](streaming.md#what-is-supported)                     | Streaming and MP4 parser tests with generated media                                                  |
| `extension-ui`  | [Development](development.md#project-layout)                                                      | The UI and settings Playwright spec and `npm run check`                                              |
| `compatibility` | [Browser support](compatibility.md#browsers)                                                      | The compatibility fixture and relevant browser checks                                                |
| `regression`    | [Test guide](testing.md)                                                                          | Reproduce with a local fixture, check the affected spec and run `npm run check`                      |
| `release`       | [Release guide](releasing.md)                                                                     | `npm run package`, `npm run verify:package` and `npm run test:package` for a local release candidate |

Read the [current progress](progress.md) for milestone or release work. Generated extension output, test reports, browser profiles and local downloads belong outside commits.

## Progress and handoff

Aim for 75–150 words for routine reports and 150–300 words for complex reports. Keep subagent returns short. Expand when acceptance criteria, risk or the request calls for more detail.

Aim for a 300–600 token handoff. Record the goal, branch, worktree, changed files, constraints, commands and results, unfinished work and next check. Keep private inputs and logs local. When resuming, check the branch and diff and rerun checks whose inputs changed.
