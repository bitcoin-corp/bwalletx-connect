/* global process, console */
// pnpm test:site <site.json>
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const file = process.argv[2];
if (!file) {
  console.error('Which site? pnpm test:site test/conformance/sites/<site>.json');
  process.exit(2);
}
// One run at a time on a computer.
const lock = path.join(tmpdir(), 'bwalletx-conformance.lock');
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
try {
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
} catch {
  const other = Number(readFileSync(lock, 'utf8'));
  if (other && alive(other)) {
    console.error('Another run is going on this computer. Wait for it to finish.');
    process.exit(2);
  }
  writeFileSync(lock, String(process.pid));
}
const out = mkdtempSync(path.join(tmpdir(), 'conformance-'));
try {
  const report = path.join(out, 'report.json');
  const { status } = spawnSync('pnpm', ['exec', 'vitest', 'run', 'test/conformance/site.test.ts', '--reporter=verbose', '--reporter=json', `--outputFile.json=${report}`], {
    stdio: 'inherit',
    timeout: 300_000,
    env: { ...process.env, SITE: path.resolve(file) },
  });
  process.exitCode = status ?? 1;
  const cases = JSON.parse(readFileSync(report, 'utf8')).testResults.flatMap((f) => f.assertionResults);
  const count = (s) => cases.filter((c) => s.includes(c.status)).length;
  console.log(`${count(['passed'])} passed, ${count(['failed'])} failed, ${count(['skipped', 'pending', 'todo'])} not checked`);
} finally {
  rmSync(out, { recursive: true, force: true });
  rmSync(lock, { force: true });
}
