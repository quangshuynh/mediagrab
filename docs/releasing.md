# Releasing

For maintainers. A release is made by pushing a tag: `v<version>` starts the
[Release workflow](../.github/workflows/release.yml), which checks everything
once more, builds the packages and publishes them. Nothing else publishes
anything.

## 1. Prepare the version

1. Set the version, without a tag:

   ```sh
   npm version 1.1.0 --no-git-tag-version
   ```

2. Add a section `## [1.1.0] - <date>` to [CHANGELOG.md](../CHANGELOG.md). It
   becomes the text of the release. `node scripts/release-notes.mjs 1.1.0`
   prints it as it will be published, and a unit test fails while the section
   for the version in `package.json` is missing.
3. Update [compatibility.md](compatibility.md) with what was tested.
4. Scan the whole branch before it is merged:

   ```sh
   gh workflow run codeql.yml --ref <branch>
   ```

   Then check that there are no open
   [code scanning alerts](https://github.com/quangshuynh/mediagrab/security/code-scanning)
   for the branch. The scan of a pull request does not replace this: it shows only
   alerts on the lines that changed, and in a large pull request not even all of
   these, because GitHub hands it only a part of the changes. For version 1.1.0 it
   looked at 99 of 216 files.

5. Merge into `main`, wait until _CI_ and _CodeQL_ have passed for that commit, and
   check that there are no open alerts for `main` either.

## 2. Try a release candidate

Run the [Release candidate workflow](../.github/workflows/release-candidate.yml)
on `main` (_Actions → Release candidate → Run workflow_), or:

```sh
gh workflow run release-candidate.yml --ref main
```

It does everything the release does except publish, and repeats the browser and
package tests in Google Chrome and Microsoft Edge. Its artifact
`mediagrab-<version>-rc-<number>` holds the packages, their checksums and the
release notes. Go through the
[manual checks](testing.md#manual-checks-before-a-release) with these files.

## 3. Publish

```sh
git switch main
git pull
git tag -a v1.1.0 -m "MediaGrab 1.1.0"
git push origin v1.1.0
```

The Release workflow then runs these steps in order, and publishes only if all of
them pass:

| Step | What happens                                                                                            |
| ---- | ------------------------------------------------------------------------------------------------------- |
| 1    | The tag is compared with the version in `package.json`                                                  |
| 2    | Types, lint, formatting and unit tests; audit of the dependencies that end up in the packages           |
| 3    | Browser tests in Chromium                                                                               |
| 4    | The Chrome and Edge packages are built from the lockfile                                                |
| 5    | Their contents are verified: manifest, version, permissions, files, no test data, no secrets, checksums |
| 6    | The package is installed in a clean profile, and the last release is updated to it                      |
| 7    | The release notes are taken from the changelog                                                          |
| 8    | The GitHub release is created with both ZIP files and `SHA256SUMS.txt`                                  |

If a step fails, nothing has been published: delete the tag
(`git push --delete origin v1.1.0` and `git tag -d v1.1.0`), fix the problem on
`main`, and start again from step 2.

## 4. Check what was published

Download the ZIP files and `SHA256SUMS.txt` from the release page and compare
them ([installation.md](installation.md#checking-the-download)). Install one of
them, or update your own installation with it.

The packages can be rebuilt by anyone: a clean checkout of the tag, `npm ci` and
`npm run package` give the same files with the same checksums.

## When a published release has a problem

Publish a new version. Do not move its tag or replace its files: people and
tools compare the checksums, and the update tests start from the last release.

## Repository settings the process relies on

Only the owner can change these, under _Settings → Code security_ (_Advanced
Security_ in some accounts):

- **Private vulnerability reporting:** [SECURITY.md](../SECURITY.md) sends people
  to it.
- **Dependency graph** and **Dependabot alerts:** without the graph, the
  dependency review in CI is skipped with a warning. `npm audit` runs in any case.
