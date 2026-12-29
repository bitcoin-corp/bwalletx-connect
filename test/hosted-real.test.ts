/**
 * The real hosted script taking over from the real npm builds that are out there. hosted.test.ts uses stand-ins for the
 * hosted copy; here the script is built from this source as the release builds it, and the npm builds are the published
 * ones. Each case is a page of its own, in its own process (fixtures/hosted-page.mjs).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { build, type Options } from 'tsup';
import config from '../tsup.config.js';

const PUBLISHED = ['0.9.6', '0.9.7', '0.9.8'];
/** The script calls itself this, so it is newer than every published build whatever version this source says. */
const NEXT = '0.9.999';
const TXID = 'ab'.repeat(32);

const dir = mkdtempSync(join(tmpdir(), 'bwx-hosted-real-'));
const script = join(dir, 'bwalletx-connect.global.js');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeAll(async () => {
  const hosted = (config as Options[]).find((o) => !Array.isArray(o.entry) && o.entry?.['bwalletx-connect'])!;
  await build({
    ...hosted,
    config: false,
    silent: true,
    sourcemap: false,
    outDir: dir,
    esbuildPlugins: [{
      name: 'next-version',
      setup: (b) => b.onLoad({ filter: /[\\/]src[\\/]version\.ts$/ }, () => ({ contents: `export const VERSION = '${NEXT}';`, loader: 'ts' })),
    }],
  });
  expect(readFileSync(script, 'utf8')).toContain(NEXT);
}, 60_000);

interface Page {
  functions?: Record<string, unknown>;
  script?: Record<string, unknown>;
  element?: unknown;
  provider?: unknown;
  runtime: { version: string; using?: string; hostedVersion?: string };
  calls: { signatures: number; payments: number };
  asked: string[];
}

const open = async (version: string, entry: string): Promise<Page> => {
  const env = { ...process.env };
  delete env.BWALLETX_CONNECT_HOSTED; // the suite runs with it off
  const { stdout } = await promisify(execFile)(process.execPath, [join(import.meta.dirname, 'fixtures/hosted-page.mjs'), `connect-${version}`, entry, script], { env, timeout: 25_000 });
  return JSON.parse(stdout.trim().split('\n').pop()!) as Page;
};

const WORKED = {
  discoverBwalletX: 'extension',
  findBwalletX: true,
  prewarmBwalletX: 'ran',
  discoverWallets: ['brc100'],
  connectBwalletX: 'extension',
  signInAndVerify: 'ann',
  pay: TXID,
  restorePairing: null,
  pairingModal: 'object',
};

describe.each(PUBLISHED)('npm %s with a newer hosted script', (version) => {
  const hosted = { version, using: 'hosted', hostedVersion: NEXT };

  it('functions', async () => {
    const p = await open(version, 'functions');
    expect(p.functions).toEqual(WORKED);
    expect(p.runtime).toMatchObject(hosted);
    expect(p.calls).toEqual({ signatures: 1, payments: 1 });
    expect(p.asked).toEqual(['https://connect.bwalletx.com/v0.9/connect.js']);
  }, 30_000);

  it('the React provider', async () => {
    const p = await open(version, 'provider');
    expect(p.provider).toEqual({ status: 'connected', handle: 'ann', paid: TXID, errors: [] });
    expect(p.runtime).toMatchObject(hosted);
    expect(p.calls).toEqual({ signatures: 1, payments: 1 });
  }, 30_000);

  it('the element, registered by the hosted script', async () => {
    const p = await open(version, 'element');
    expect(p.element).toEqual({ handle: 'ann', me: true });
    expect(p.functions).toEqual(WORKED);
    expect(p.runtime).toMatchObject(hosted);
  }, 30_000);

  it("the npm build's own element keeps the page on the npm build", async () => {
    const p = await open(version, 'element-first');
    expect(p.element).toEqual({ handle: 'ann', me: true });
    expect(p.functions).toEqual(WORKED);
    expect(p.runtime).toMatchObject({ ...hosted, using: 'bundled' });
  }, 30_000);

  it('the site calls the hosted script first: the npm build joins it, one copy on the page', async () => {
    const p = await open(version, 'script-first');
    expect(p.script).toEqual(WORKED);
    expect(p.functions).toEqual(WORKED);
    expect(p.runtime).toMatchObject(hosted);
    expect(p.asked).toEqual([]);
  }, 30_000);
});
