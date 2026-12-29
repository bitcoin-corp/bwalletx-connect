/* global process, console */
// pnpm test:site <site.json>
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const file = process.argv[2];
if (!file) {
  console.error('Which site? pnpm test:site test/conformance/sites/<site>.json');
  process.exit(2);
}
const { status } = spawnSync('pnpm', ['exec', 'vitest', 'run', 'test/conformance/site.test.ts', '--reporter=verbose'], {
  stdio: 'inherit',
  timeout: 300_000,
  env: { ...process.env, SITE: path.resolve(file) },
});
process.exit(status ?? 1);
