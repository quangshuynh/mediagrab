import { execSync } from 'node:child_process';

/** Builds the shipped extension and the e2e variant (fixture-host access) before the run. */
export default function globalSetup(): void {
  if (process.env.SKIP_BUILD === '1') return;
  execSync('npx wxt build', { stdio: 'inherit' });
  execSync('npx wxt build --mode e2e', { stdio: 'inherit' });
}
