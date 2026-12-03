// Checks the release packages written by `npm run package`: their names,
// SHA256SUMS.txt, the versions in package.json and package-lock.json, and each
// package's contents against the shipped configuration (manifest at the root,
// expected permissions only, no website access at install, every referenced
// file present, no development or test files, no test data, no credentials).
// See scripts/lib/package-check.mjs for the rules.
//
// Usage: npm run verify:package [-- <output folder>]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkChecksums, checkPackage, readZip, sha256 } from './lib/package-check.mjs';

const OUTPUT = process.argv[2] ?? '.output';
const BROWSERS = ['chrome', 'edge'];
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));

const problems = [];
if (lock.version !== version || lock.packages?.['']?.version !== version) {
  problems.push(`package-lock.json does not have version ${version}: run npm install`);
}

const packages = new Map();
const summary = [];
for (const browser of BROWSERS) {
  const name = `mediagrab-${version}-${browser}.zip`;
  const path = join(OUTPUT, name);
  if (!existsSync(path)) {
    problems.push(`${name} is missing: run npm run package`);
    continue;
  }
  const data = readFileSync(path);
  packages.set(name, data);
  let files;
  try {
    files = readZip(data);
  } catch (error) {
    problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  problems.push(...checkPackage(files, { version }).map((problem) => `${name}: ${problem}`));
  const unpacked = [...files.values()].reduce((sum, file) => sum + file.length, 0);
  summary.push(
    `${name}: ${data.length} bytes, ${files.size} files, ${unpacked} bytes unpacked, sha256 ${sha256(data)}`,
  );
}

const sums = join(OUTPUT, 'SHA256SUMS.txt');
if (existsSync(sums)) problems.push(...checkChecksums(readFileSync(sums, 'utf8'), packages));
else problems.push('SHA256SUMS.txt is missing: run npm run package');

if (problems.length > 0) {
  console.error(
    `Package verification failed:\n${problems.map((line) => `  - ${line}`).join('\n')}`,
  );
  process.exit(1);
}
console.info(`Package verification passed for MediaGrab ${version}:\n  ${summary.join('\n  ')}`);
