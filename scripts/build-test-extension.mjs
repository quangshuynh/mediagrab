// Builds the end-to-end test variant of MediaGrab into .output/chrome-mv3-e2e.
//
// It is a normal production build. The only difference from the shipped build
// is `host_permissions` for the local fixture servers in its manifest, because
// automated browsers cannot answer permission prompts (see docs/testing.md).
import { execSync } from 'node:child_process';

execSync('npx wxt build', {
  stdio: 'inherit',
  env: { ...process.env, MEDIAGRAB_E2E: '1' },
});
