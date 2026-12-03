// Builds the release packages: .output/mediagrab-<version>-chrome.zip and
// -edge.zip, plus SHA256SUMS.txt. Run with `npm run package`.
//
// Before writing checksums it checks that each build is the shipped
// configuration: the package version, no website access at install, and no
// source maps. It then verifies the archives themselves, as they will be
// published (scripts/verify-package.mjs).
import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUTPUT = '.output';
const BROWSERS = ['chrome', 'edge'];
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));

// The end-to-end variant must never be packaged.
const env = { ...process.env };
delete env.MEDIAGRAB_E2E;

function filesIn(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? filesIn(path) : [path];
  });
}

function fail(message) {
  console.error(`package-release: ${message}`);
  process.exit(1);
}

const artifacts = [];
for (const browser of BROWSERS) {
  execSync(`npx wxt zip -b ${browser}`, { stdio: 'inherit', env });

  const buildDir = join(OUTPUT, `${browser}-mv3`);
  const manifest = JSON.parse(readFileSync(join(buildDir, 'manifest.json'), 'utf8'));
  if (manifest.version !== version) {
    fail(`${browser} manifest version ${manifest.version} does not match package.json ${version}`);
  }
  if (manifest.host_permissions?.length) {
    fail(`${browser} build requests website access at install: ${manifest.host_permissions}`);
  }
  const maps = filesIn(buildDir).filter((file) => file.endsWith('.map'));
  if (maps.length > 0) fail(`${browser} build contains source maps: ${maps.join(', ')}`);

  const zip = join(OUTPUT, `mediagrab-${version}-${browser}.zip`);
  if (!existsSync(zip)) fail(`expected ${zip} to exist`);
  artifacts.push(zip);
}

const sums = artifacts.map((file) => {
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
  return `${hash}  ${file.slice(OUTPUT.length + 1)}`;
});
writeFileSync(join(OUTPUT, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);
console.info(`\nRelease packages in ${OUTPUT}/:\n${sums.join('\n')}\n`);

try {
  execFileSync(process.execPath, ['scripts/verify-package.mjs'], { stdio: 'inherit' });
} catch {
  process.exit(1);
}
