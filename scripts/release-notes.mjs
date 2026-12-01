// Prints the CHANGELOG.md section for a version, for the GitHub release body.
// Usage: node scripts/release-notes.mjs 1.0.0
import { readFileSync } from 'node:fs';

const version = process.argv[2]?.replace(/^v/, '');
if (!version) {
  console.error('Usage: node scripts/release-notes.mjs <version>');
  process.exit(1);
}

const lines = readFileSync('CHANGELOG.md', 'utf8').split(/\r?\n/);
const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
if (start === -1) {
  console.error(`CHANGELOG.md has no section for ${version}`);
  process.exit(1);
}
const end = lines.findIndex((line, index) => index > start && line.startsWith('## ['));
const body = lines
  .slice(start + 1, end === -1 ? undefined : end)
  .join('\n')
  .trim();

process.stdout.write(
  `${body}\n\n## Install\n\nDownload the ZIP for your browser, extract it, open the extensions page, turn on Developer mode, choose Load unpacked and select the extracted folder. Step by step: https://github.com/quangshuynh/mediadownloader/blob/main/docs/installation.md\n\nVerify downloads against SHA256SUMS.txt.\n`,
);
