import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// --keep-live reads the live channels.json; only a clean 404 may start the channel on the new release.
describe('scripts/build-hosted.mjs --keep-live fails closed', async () => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const input = join(dir, 'keep-live.global.js');
  writeFileSync(input, `/*! @bwalletx/connect ${version} | MIT */\nvar bWalletXConnect=(()=>({}))();\n`);
  const channel = version.startsWith('0.') ? `v${version.split('.').slice(0, 2).join('.')}` : `v${version.split('.')[0]}`;

  const run = (status: number, body: string, out: string) =>
    new Promise<{ code: number; stderr: string }>((resolve) => {
      const srv = createServer((_q, r) => r.writeHead(status, { 'content-type': 'application/json' }).end(body));
      srv.listen(0, '127.0.0.1', () => {
        const { port } = srv.address() as { port: number };
        execFile(process.execPath, [join(root, 'scripts/build-hosted.mjs'), '--input', input, '--out', out, '--keep-live', '--host', `http://127.0.0.1:${port}`], (err, _o, stderr) => {
          srv.close();
          resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stderr });
        });
      });
    });

  it('a 5xx stops the deploy instead of promoting the new release', async () => {
    const r = await run(503, 'down', join(dir, 'kl-503'));
    expect(r.code).not.toBe(0);
    expect(r.stderr).toMatch(/not deploying/);
  });

  it('an unreadable manifest stops the deploy', async () => {
    const r = await run(200, '<html>', join(dir, 'kl-html'));
    expect(r.code).not.toBe(0);
  });

  it('a live version that is not built stops the deploy', async () => {
    const r = await run(200, JSON.stringify({ channels: { [channel]: { version: '0.0.1' } } }), join(dir, 'kl-unknown'));
    expect(r.code).not.toBe(0);
  });

  it('a 404 (first deploy) starts the channel on this version', async () => {
    const out = join(dir, 'kl-404');
    const r = await run(404, '', out);
    expect(r.code).toBe(0);
    expect(JSON.parse(readFileSync(join(out, 'channels.json'), 'utf8')).channels[channel].version).toBe(version);
  });
});

// Every deploy takes the earlier releases from npm. Here npm is a script that has two releases and two pre-releases.
describe('scripts/build-hosted.mjs --archive', () => {
  it('leaves a pre-release on npm out, so it can’t stop the next deploy', () => {
    const bin = join(dir, 'bin'), pkg = join(dir, 'package/dist'), out = join(dir, 'archive'), input = join(dir, 'archive.global.js'); mkdirSync(bin); mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'bwalletx-connect.global.js'), '/* old */\n'); writeFileSync(join(pkg, 'bwalletx-connect.global.js.map'), '{}');
    writeFileSync(join(bin, 'npm'), `#!/bin/sh\ncase "$1" in\n view) echo '["0.9.5","0.9.6","0.9.7-beta.1","99.0.0-rc.1"]' ;;\n pack) tar -czf "$4/p.tgz" -C '${dir}' package && echo p.tgz ;;\nesac\n`); chmodSync(join(bin, 'npm'), 0o755);
    writeFileSync(input, `/*! @bwalletx/connect ${version} | MIT */\n`);
    execFileSync(process.execPath, [join(root, 'scripts/build-hosted.mjs'), '--archive', '--input', input, '--out', out], { stdio: 'pipe', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    expect(readdirSync(out).filter((f) => /^\d/.test(f)).sort()).toEqual(['0.9.6', version].sort());
  });
});
