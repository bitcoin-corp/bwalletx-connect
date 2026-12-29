import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The watcher, against a server on this machine that serves three releases, and then something else.
const root = join(import.meta.dirname, '..'), dir = mkdtempSync(join(tmpdir(), 'bwx-watch-'));
const sha = (b: string) => createHash('sha256').update(b).digest('hex'), sri = (b: string) => `sha384-${createHash('sha384').update(b).digest('base64')}`;
const code = (v: string) => `/* release ${v} */`, VERSIONS = ['0.9.1', '0.9.2', '0.9.3'];
type File = { status?: number; type?: string; body?: string; to?: string; drop?: boolean; only?: RegExp };
type List = { versions: Record<string, { sha256: string; integrity: string }>; channels: Record<string, { now: string[]; before: string[] }> };

let files: Record<string, File>, list: List, asked: Record<string, number>, server: Server, host: string, sent: { title: string; priority: string; text: string }[], refuse = false;
const js = (v: string): File => ({ type: 'text/javascript; charset=utf-8', body: code(v) });
const manifest = (channels: Record<string, string>, versions = VERSIONS): File => ({ type: 'application/json', body: JSON.stringify({
  channels: Object.fromEntries(Object.entries(channels).map(([c, v]) => [c, { version: v, file: `/${c}/connect.js`, pinned: `/${v}/connect.js`, integrity: sri(code(v)) }])),
  versions: Object.fromEntries(versions.map((v) => [v, { file: `/${v}/connect.js`, integrity: sri(code(v)), channel: 'v0.9' }])),
}) });

server = createServer((q, r) => {
  const path = q.url!, f = files[path]; asked[path] = (asked[path] ?? 0) + 1;
  if (q.method === 'POST') { const parts: Buffer[] = []; q.on('data', (c) => parts.push(c)); q.on('end', () => { if (!refuse) sent.push({ title: String(q.headers.title), priority: String(q.headers.priority), text: Buffer.concat(parts).toString() }); r.writeHead(refuse ? 500 : 200).end(); }); return; }
  if (f?.drop) { q.socket.destroy(); return; }
  if (!f || (f.only && !f.only.test(String(q.headers['user-agent'])))) { const v = f && /\/(v0\.9|canary)\//.exec(path); if (v) { r.writeHead(200, { 'content-type': 'text/javascript' }).end(code(v[1] === 'canary' ? '0.9.3' : '0.9.2')); return; } r.writeHead(404, { 'content-type': 'text/plain' }).end('not here'); return; }
  if (f.to) { r.writeHead(302, { location: f.to }).end(); return; }
  r.writeHead(f.status ?? 200, { 'content-type': f.type ?? 'text/plain' }).end(f.body ?? '');
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

beforeEach(() => {
  asked = {}; sent = []; refuse = false;
  list = { versions: Object.fromEntries(VERSIONS.map((v) => [v, { sha256: sha(code(v)), integrity: sri(code(v)) }])), channels: { 'v0.9': { now: ['0.9.2'], before: ['0.9.1'] }, canary: { now: ['0.9.3'], before: [] } } };
  files = { '/channels.json': manifest({ 'v0.9': '0.9.2', canary: '0.9.3' }), '/v0.9/connect.js': js('0.9.2'), '/canary/connect.js': js('0.9.3') };
  for (const v of VERSIONS) { files[`/${v}/connect.js`] = js(v); files[`/${v}/connect.js.sri`] = { type: 'text/plain', body: `${sri(code(v))}\n` }; }
});
const listFile = () => { const f = join(dir, 'list.json'); writeFileSync(f, JSON.stringify(list)); return f; };
/** An address where nothing answers. */
const nobody = () => new Promise<string>((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => ok(`http://127.0.0.1:${port}`)); }); });
const FAST = ['--tries', '2', '--wait', '10', '--timeout', '2000'];
const run = (cmd: string, args: string[], env = {}) => new Promise<{ code: number; out: string }>((ok) => execFile(cmd, args, { env: { ...process.env, ...env } }, (e, o, x) => ok({ code: e ? Number(e.code) : 0, out: o + x })));
const check = (at = host) => run(process.execPath, [join(root, 'scripts/check-hosted.mjs'), '--host', at, '--list', listFile(), ...FAST]);

describe('scripts/check-hosted.mjs', () => {
  it('says nothing is wrong when everything is as released', async () => {
    const r = await check(); expect(r.out).toMatch(/^OK: /); expect(r.code).toBe(0); expect(asked['/v0.9/connect.js']).toBe(2);
  });
  it.each(['/v0.9/connect.js', '/canary/connect.js', '/0.9.1/connect.js'])('a changed file at %s is an alarm', async (path) => {
    files[path]!.body += ' // one more thing'; const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain(`${path} is a file that was never released`);
  });
  it('a file that is only changed for browsers is an alarm', async () => {
    files['/v0.9/connect.js'] = { ...js('0.9.2'), body: 'evil', only: /Chrome/ }; const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain('never released');
  });
  it.each(['https://elsewhere.example/connect.js', '/0.9.2/connect.js'])('a redirect to %s is an alarm', async (to) => {
    files['/v0.9/connect.js'] = { to }; const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain(`redirects to ${to}`);
  });
  it.each([['0.9.1', 'an old version'], ['0.9.3', 'one that was not promoted yet']])('a channel serving %s, %s, is an alarm', async (v) => {
    files['/v0.9/connect.js'] = js(v); files['/channels.json'] = manifest({ 'v0.9': v, canary: '0.9.3' }); const r = await check(); expect(r.code).toBe(1);
    expect(r.out).toContain(`/v0.9/connect.js serves ${v}; only 0.9.2 should be there`); expect(r.out).toContain(`says v0.9 serves ${v}`);
  });
  it('a promotion that was committed first is no alarm, before or after it goes out', async () => {
    list.channels['v0.9']!.now = ['0.9.2', '0.9.3']; expect((await check()).code).toBe(0);
    files['/v0.9/connect.js'] = js('0.9.3'); files['/channels.json'] = manifest({ 'v0.9': '0.9.3', canary: '0.9.3' }); expect((await check()).code).toBe(0);
  });
  it('one version behind another version’s address is an alarm', async () => { files['/0.9.1/connect.js'] = js('0.9.2'); const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain('/0.9.1/connect.js serves 0.9.2'); });
  it('the wrong content type is an alarm', async () => { files['/v0.9/connect.js']!.type = 'text/html'; const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain('is sent as "text/html"'); });
  it('a missing file is an alarm', async () => { delete files['/0.9.1/connect.js']; const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain('/0.9.1/connect.js answered 404'); });
  it('a version, a channel or an integrity in channels.json that isn’t ours is an alarm', async () => {
    files['/channels.json'] = manifest({ 'v0.9': '0.9.2', canary: '0.9.3', stable: '0.9.3' }, [...VERSIONS, '0.9.9']); let r = await check(); expect(r.code).toBe(1); expect(r.out).toContain('names 0.9.9, which was never released'); expect(r.out).toContain('a channel "stable"');
    files['/channels.json'] = { ...files['/channels.json'], body: manifest({ 'v0.9': '0.9.2', canary: '0.9.3' }).body!.replaceAll(sri(code('0.9.2')), sri('x')) }; r = await check(); expect(r.code).toBe(1); expect(r.out).toContain('another file or integrity for 0.9.2');
    files['/channels.json'] = { type: 'application/json', body: '<html>' }; expect((await check()).code).toBe(1);
  });
  it('a wrong .sri file is an alarm', async () => { files['/0.9.2/connect.js.sri']!.body = sri('x'); expect((await check()).code).toBe(1); });
  it('a release in the list that isn’t out yet is only a note', async () => {
    list.versions['0.9.10'] = { sha256: sha('new'), integrity: sri('new') }; list.channels.canary!.now = ['0.9.3', '0.9.10']; const r = await check(); expect(r.code).toBe(0); expect(r.out).toContain('isn’t out yet');
    files['/0.9.10/connect.js'] = { ...js(''), body: 'not the release' }; expect((await check()).code).toBe(1);
  });
  it('a dead host is a warning, after more than one try', async () => {
    const r = await check(await nobody()); expect(r.code).toBe(3); expect(r.out).toMatch(/^WARNING: /); expect(r.out).toContain('ECONNREFUSED'); expect(r.out).not.toContain('ALARM');
  });
  it('busy or broken answers are tried again, then a warning', async () => {
    files['/v0.9/connect.js'] = { status: 503 }; let r = await check(); expect(r.code).toBe(3); expect(asked['/v0.9/connect.js']).toBe(3);
    files['/v0.9/connect.js'] = { drop: true }; r = await check(); expect(r.code).toBe(3);
    files['/canary/connect.js']!.body = 'changed'; r = await check(); expect(r.code).toBe(1); // a warning never hides an alarm
  });
  it('can’t run without its list, and says so', async () => { const r = await run(process.execPath, [join(root, 'scripts/check-hosted.mjs'), '--host', host, '--list', join(dir, 'none.json')]); expect(r.code).toBe(2); expect(r.out).toContain('couldn’t run'); });
});

describe('scripts/watch-hosted.sh', () => {
  const watch = (state: string, at = host) => run('sh', [join(root, 'scripts/watch-hosted.sh')], { ALERT_URL: `${host}/alert`, STATE_DIR: join(dir, state), LIST: listFile(), HOST: at, NODE: process.execPath, CHECK_ARGS: FAST.join(' ') });
  it('sends an alarm once, again if the message failed, and says when it is over', async () => {
    expect((await watch('a')).code).toBe(0); expect(sent).toEqual([]);
    files['/v0.9/connect.js']!.body = 'changed'; refuse = true; expect((await watch('a')).code).toBe(1); expect(sent).toEqual([]);
    refuse = false; await watch('a'); await watch('a'); expect(sent.map((x) => x.priority)).toEqual(['urgent']); expect(sent[0]!.text).toContain('never released');
    files['/v0.9/connect.js'] = js('0.9.2'); await watch('a'); await watch('a'); expect(sent).toHaveLength(2); expect(sent[1]!.title).toContain('as released again');
  }, 30_000);
  it('a host that can’t be reached is one quiet message, after four times', async () => {
    const at = await nobody(); for (let i = 0; i < 6; i++) await watch('b', at); expect(sent.map((x) => x.priority)).toEqual(['low']);
  }, 30_000);
  it('says when the list itself changed', async () => { await watch('c'); list.channels['v0.9']!.before = []; await watch('c'); await watch('c'); expect(sent.map((x) => x.title)).toEqual(['The list of released connect scripts changed']); }, 30_000);
});

describe('scripts/hosted-list.mjs', () => {
  const tool = (...a: string[]) => run(process.execPath, [join(root, 'scripts/hosted-list.mjs'), ...a]);
  const put = (at: string, v: string, body: string) => { mkdirSync(join(at, v), { recursive: true }); writeFileSync(join(at, v, 'connect.js'), body); };
  it('a release must be in the list, with its own bytes, and a channel only takes what was committed', async () => {
    const h = join(dir, 'hosted'), f = join(dir, 'own.json'), now = (): List => JSON.parse(readFileSync(f, 'utf8'));
    writeFileSync(f, JSON.stringify(list)); for (const v of VERSIONS) put(h, v, code(v)); put(h, 'v0.9', code('0.9.2')); put(h, 'canary', code('0.9.3')); writeFileSync(join(h, 'channels.json'), files['/channels.json']!.body!);
    expect((await tool('check', h, '--list', f)).code).toBe(0);
    put(h, '0.9.10', 'new'); let r = await tool('check', h, '--list', f); expect(r.code).toBe(1); expect(r.out).toContain('0.9.10 isn\'t in cdn/releases.json');
    const main = join(dir, 'main.json'); cpSync(f, main);
    expect((await tool('add', h, '--list', f)).code).toBe(0); expect(now().versions['0.9.10']!.sha256).toBe(sha('new')); expect(now().channels.canary!.now).toEqual(['0.9.3', '0.9.10']); expect(Object.keys(now().versions).at(-1)).toBe('0.9.10');
    r = await tool('check', h, '--list', f, '--allowed', main); expect(r.code).toBe(1); expect(r.out).toContain('the list on the main branch');
    writeFileSync(join(h, 'channels.json'), manifest({ 'v0.9': '0.9.3', canary: '0.9.3' }).body!); put(h, 'v0.9', code('0.9.3')); r = await tool('check', h, '--list', f); expect(r.code).toBe(1); expect(r.out).toContain('v0.9 may not serve 0.9.3');
    expect((await tool('check', h, '--list', f, '--files-only')).code).toBe(0);
    await tool('promote', '0.9.3', '--list', f); expect((await tool('check', h, '--list', f)).code).toBe(0); await tool('settle', '--list', f); expect(now().channels['v0.9']).toEqual({ now: ['0.9.3'], before: ['0.9.1', '0.9.2'] });
    writeFileSync(join(h, 'channels.json'), manifest({ 'v0.9': '0.9.1', canary: '0.9.3' }).body!); put(h, 'v0.9', code('0.9.1')); expect((await tool('check', h, '--list', f)).code, 'going back to one it served before').toBe(0);
    put(h, '0.9.1', 'changed'); expect((await tool('check', h, '--list', f)).code).toBe(1); expect((await tool('add', h, '--list', f)).code, 'a released file never changes').toBe(1);
  }, 30_000);
  it('this package’s version is in the committed list', async () => { expect((await tool('version')).code).toBe(0); });
});
