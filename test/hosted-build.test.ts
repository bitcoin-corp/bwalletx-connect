import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const dir = mkdtempSync(join(tmpdir(), 'bwx-hosted-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sha384 = (b: Buffer) => `sha384-${createHash('sha384').update(b).digest('base64')}`;
const build = (input: string, out: string) =>
  execFileSync(process.execPath, [join(root, 'scripts/build-hosted.mjs'), '--input', input, '--out', out], { encoding: 'utf8', stdio: 'pipe' });

describe('scripts/build-hosted.mjs', () => {
  const input = join(dir, 'connect.global.js');
  const out = join(dir, 'hosted');
  writeFileSync(input, `/*! @bwalletx/connect ${version} | MIT */\nvar bWalletXConnect=(()=>({}))();\n//# sourceMappingURL=bwalletx-connect.global.js.map\n`);
  writeFileSync(`${input}.map`, '{"version":3,"sources":[],"mappings":""}');
  build(input, out);
  const manifest = JSON.parse(readFileSync(join(out, 'channels.json'), 'utf8'));
  const file = readFileSync(join(out, version, 'connect.js'));
  const channel = version.startsWith('0.') ? `v${version.split('.').slice(0, 2).join('.')}` : `v${version.split('.')[0]}`;

  it('writes the immutable version, its channel and canary with the same bytes', () => {
    expect(readFileSync(join(out, channel, 'connect.js')).equals(file)).toBe(true);
    expect(readFileSync(join(out, 'canary', 'connect.js')).equals(file)).toBe(true);
    expect(file.toString()).toContain('//# sourceMappingURL=connect.js.map');
    expect(readFileSync(join(out, version, 'connect.js.map'), 'utf8')).toContain('"version":3');
  });

  it("records each file's real sha384 in the manifest and the .sri files", () => {
    const integrity = sha384(file);
    expect(manifest.versions[version]).toEqual({ file: `/${version}/connect.js`, integrity, channel });
    expect(manifest.channels[channel]).toMatchObject({ version, file: `/${channel}/connect.js`, pinned: `/${version}/connect.js`, integrity });
    expect(manifest.channels.canary).toMatchObject({ version, integrity });
    expect(readFileSync(join(out, version, 'connect.js.sri'), 'utf8').trim()).toBe(integrity);
    expect(readFileSync(join(out, channel, 'connect.js.sri'), 'utf8').trim()).toBe(integrity);
  });

  it('ships the CDN headers: immutable versions, 5-minute channels, CORS *, nosniff', () => {
    const v = JSON.parse(readFileSync(join(out, 'vercel.json'), 'utf8')) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
    const all = v.headers.find((h) => h.source === '/(.*)')!.headers;
    expect(all).toEqual(expect.arrayContaining([
      { key: 'Access-Control-Allow-Origin', value: '*' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Cache-Control', value: 'public, max-age=300' },
    ]));
    const versioned = v.headers.find((h) => h.source.startsWith('/(\\d+'))!;
    expect(new RegExp(`^${versioned.source}$`).test(`/${version}/connect.js`)).toBe(true);
    expect(new RegExp(`^${versioned.source}$`).test(`/${channel}/connect.js`)).toBe(false);
    expect(versioned.headers).toEqual([{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }]);
  });

  it('refuses a build that is not the version it claims', () => {
    const wrong = join(dir, 'wrong.js');
    writeFileSync(wrong, '/*! @bwalletx/connect 0.0.1 | MIT */\n');
    expect(() => build(wrong, join(dir, 'hosted-wrong'))).toThrow();
  });
});
