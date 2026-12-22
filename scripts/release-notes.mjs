// Prints the CHANGELOG.md section for a version, with how to install and update, for the
// GitHub release body.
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

const guide = 'https://github.com/quangshuynh/mediagrab/blob/main/docs/installation.md';

process.stdout.write(`${body}

## Install

Download the ZIP for your browser below: \`chrome\` for Chrome and Brave, \`edge\` for Edge. Extract it into a folder you will keep, open the extensions page, turn on _Developer mode_, choose _Load unpacked_ and select that folder. [Step by step](${guide})

## Update

Your settings and history belong to the folder MediaGrab was loaded from. Copy the new files over the old ones in that folder, then click the reload arrow on MediaGrab's card on the extensions page. Do not click _Remove_: that deletes everything MediaGrab stored. [More about updating](${guide}#updating)

\`SHA256SUMS.txt\` holds the checksums of the ZIP files.
`);
