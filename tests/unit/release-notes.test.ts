import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

function releaseNotes(requested: string) {
  return spawnSync(process.execPath, ['scripts/release-notes.mjs', requested], {
    encoding: 'utf8',
  });
}

describe('release notes', () => {
  it('has a changelog section for the version in package.json', () => {
    const { status, stdout } = releaseNotes(`v${version}`);
    expect(status).toBe(0);
    expect(stdout).toMatch(/^### /m);
    expect(stdout).not.toMatch(/^## \[/m);
  });

  it('says how to install, and how to update without losing settings', () => {
    const { stdout } = releaseNotes(version);
    expect(stdout).toContain('Load unpacked');
    expect(stdout).toContain('reload arrow');
    expect(stdout).toContain('Do not click _Remove_');
    expect(stdout).toContain('docs/installation.md#updating');
    expect(stdout).toContain('SHA256SUMS.txt');
  });

  it('refuses a version without a changelog section', () => {
    const { status, stderr } = releaseNotes('9.9.9');
    expect(status).toBe(1);
    expect(stderr).toContain('CHANGELOG.md has no section for 9.9.9');
  });
});
