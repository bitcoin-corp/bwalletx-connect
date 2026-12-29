import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The watcher, against a server on this machine that serves three releases, and then something else.
const root = join(import.meta.dirname, '..'), dir = mkdtempSync(join(tmpdir(), 'bwx-watch-'));
const sha = (b: string) => createHash('sha256').update(b).digest('hex'), sri = (b: string) => `sha384-${createHash('sha384').update(b).digest('base64')}`;
const code = (v: string) => `/* release ${v} */`, VERSIONS = ['0.9.1', '0.9.2', '0.9.3'];
type File = { status?: number; type?: string; body?: string; to?: string; drop?: boolean; only?: (h: IncomingHttpHeaders) => boolean; raw?: (r: ServerResponse) => void };
type List = { versions: Record<string, { sha256: string; integrity: string }>; channels: Record<string, { now: string[]; before: string[] }> };

let files: Record<string, File>, list: List, asked: Record<string, number>, seen: IncomingHttpHeaders[], sent: { title: string; priority: string; text: string; token?: string }[], refuse = false;
const js = (v: string): File => ({ type: 'text/javascript; charset=utf-8', body: code(v) });
const manifest = (channels: Record<string, string>, versions = VERSIONS): File => ({ type: 'application/json', body: JSON.stringify({
  channels: Object.fromEntries(Object.entries(channels).map(([c, v]) => [c, { version: v, file: `/${c}/connect.js`, pinned: `/${v}/connect.js`, integrity: sri(code(v)) }])),
  versions: Object.fromEntries(versions.map((v) => [v, { file: `/${v}/connect.js`, integrity: sri(code(v)), channel: 'v0.9' }])),
}) });

const server: Server = createServer((q, r) => {
  const path = q.url!, f = files[path]; asked[path] = (asked[path] ?? 0) + 1; if (path === '/v0.9/connect.js') seen.push(q.headers);
  if (q.method === 'POST') { const parts: Buffer[] = []; q.on('data', (c) => parts.push(c)); q.on('end', () => { if (!refuse) sent.push({ title: String(q.headers.title), priority: String(q.headers.priority), text: Buffer.concat(parts).toString(), ...(q.headers.authorization ? { token: q.headers.authorization } : {}) }); r.writeHead(refuse ? 500 : 200).end(); }); return; }
  if (f?.raw) { f.raw(r); return; }
  if (f?.drop) { q.socket.destroy(); return; }
  if (!f || (f.only && !f.only(q.headers))) { const v = f && /\/(v0\.9|canary)\//.exec(path); if (v) { r.writeHead(200, { 'content-type': 'text/javascript' }).end(code(v[1] === 'canary' ? '0.9.3' : '0.9.2')); return; } r.writeHead(404, { 'content-type': 'text/plain' }).end('not here'); return; }
  if (f.to) { r.writeHead(302, { location: f.to }).end(); return; }
  r.writeHead(f.status ?? 200, { 'content-type': f.type ?? 'text/plain' }).end(f.body ?? '');
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

beforeEach(() => {
  asked = {}; seen = []; sent = []; refuse = false;
  list = { versions: Object.fromEntries(VERSIONS.map((v) => [v, { sha256: sha(code(v)), integrity: sri(code(v)) }])), channels: { 'v0.9': { now: ['0.9.2'], before: ['0.9.1'] }, canary: { now: ['0.9.3'], before: [] } } };
  files = { '/channels.json': manifest({ 'v0.9': '0.9.2', canary: '0.9.3' }), '/v0.9/connect.js': js('0.9.2'), '/canary/connect.js': js('0.9.3') };
  for (const v of VERSIONS) { files[`/${v}/connect.js`] = js(v); files[`/${v}/connect.js.sri`] = { type: 'text/plain', body: `${sri(code(v))}\n` }; }
});
const listFile = () => { const f = join(dir, 'list.json'); writeFileSync(f, JSON.stringify(list)); return f; };
/** An address where nothing answers. */
const nobody = () => new Promise<string>((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => ok(`http://127.0.0.1:${port}`)); }); });
const FAST = ['--tries', '2', '--wait', '10', '--timeout', '2000', '--limit', '20000'];
const run = (cmd: string, args: string[], env = {}) => new Promise<{ code: number; out: string }>((ok) => execFile(cmd, args, { env: { ...process.env, ...env } }, (e, o, x) => ok({ code: e ? Number(e.code) : 0, out: o + x })));
const check = (at = host, ...more: string[]) => run(process.execPath, [join(root, 'scripts/check-hosted.mjs'), '--host', at, '--list', listFile(), ...(more.length ? FAST.slice(0, -2) : FAST), ...more]);

describe('scripts/check-hosted.mjs', () => {
  it('says nothing is wrong when everything is as released', async () => {
    const r = await check(); expect(r.out).toMatch(/^OK: /m); expect(r.code).toBe(0); expect(asked['/v0.9/connect.js']).toBe(4);
  });
  it.each(['/v0.9/connect.js', '/canary/connect.js', '/0.9.1/connect.js'])('a changed file at %s is an alarm', async (path) => {
    files[path]!.body += ' // one more thing'; const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain(`${path} is a file that was never released`);
  });
  it.each<[string, (h: IncomingHttpHeaders) => boolean]>([
    ['browsers', (h) => /Mozilla/.test(String(h['user-agent']))], ['pages that send an Origin and a Referer', (h) => !!h.origin && h.referer === `${h.origin}/`],
    ['plain script tags', (h) => !h.origin && !!h.referer], ['scripts', (h) => !h.referer && !h.origin],
  ])('a file that is only changed for %s is an alarm, and it says who saw it', async (_n, only) => {
    files['/v0.9/connect.js'] = { ...js('0.9.2'), body: 'evil', only }; const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain('never released'); expect(r.out).toMatch(/^ {2}seen: \/v0\.9\/connect\.js as /m);
  });
  it('asks as more than one page and browser in a run, and not as the same ones every time', async () => {
    const runs = new Set<string>();
    for (let i = 0; i < 5; i++) { seen = []; await check(); expect(new Set(seen.map((h) => h.origin).filter(Boolean)).size).toBe(2); expect(new Set(seen.map((h) => h['user-agent'])).size).toBe(4); runs.add(seen.map((h) => `${h.origin} ${h['user-agent']}`).join()); }
    expect(runs.size).toBeGreaterThan(1); expect(seen.filter((h) => h.origin).every((h) => h.pragma === undefined && h['cache-control'] === undefined), 'a page doesn’t say no-cache').toBe(true);
  }, 30_000);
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
    const r = await check(await nobody()); expect(r.code).toBe(3); expect(r.out).toMatch(/^WARNING: /m); expect(r.out).toContain('ECONNREFUSED'); expect(r.out).not.toContain('ALARM');
  });
  it('busy or broken answers are tried again, then a warning', async () => {
    files['/v0.9/connect.js'] = { status: 503 }; let r = await check(); expect(r.code).toBe(3); expect(asked['/v0.9/connect.js']).toBe(8);
    files['/v0.9/connect.js'] = { drop: true }; r = await check(); expect(r.code).toBe(3);
    files['/canary/connect.js']!.body = 'changed'; r = await check(); expect(r.code).toBe(1); // a warning never hides an alarm
  });
  it('can’t run without its list, and says so', async () => { const r = await run(process.execPath, [join(root, 'scripts/check-hosted.mjs'), '--host', host, '--list', join(dir, 'none.json')]); expect(r.code).toBe(2); expect(r.out).toContain('couldn’t run'); });
});

// Whoever controls the host must never be able to stop the alarm.
describe('scripts/check-hosted.mjs, with a host that is hostile on purpose', () => {
  const EVIL = '/v0.9/connect.js is a file that was never released', evil = () => { files['/v0.9/connect.js']!.body = 'evil'; };
  const drip = (type: string): File => ({ raw: (r) => { r.writeHead(200, { 'content-type': type }); const t = setInterval(() => r.write(' '), 20); r.on('close', () => clearInterval(t)); } });
  const endless = (type: string): File => ({ raw: (r) => { r.writeHead(200, { 'content-type': type }); const more = () => { while (!r.destroyed && r.write('x'.repeat(65536))); }; r.on('drain', more); more(); } });

  it.each([
    ['an object that can’t be text', { toString: 1, valueOf: 1 }], ['null', null], ['a list', ['0.9.2']], ['a number', 0.9], ['nothing', undefined], ['a name every object has', 'constructor'], ['a very long one', '0.9.2'.repeat(9000)],
  ])('an odd version in channels.json, %s: an alarm, and everything else is still checked', async (_n, version) => {
    evil(); files['/channels.json'] = { type: 'application/json', body: JSON.stringify({ channels: { 'v0.9': { version }, canary: null, __proto__x: 1 }, versions: { '0.9.1': version, '0.9.2': null, constructor: {} } }) };
    const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain(EVIL); expect(r.out).toContain('/channels.json says v0.9 serves'); expect(r.out).toContain('names constructor'); expect(r.out).toMatch(/\nALARM: .*\n$/); expect(r.out.length).toBeLessThan(6000);
  });
  it.each(['{', '', 'null', '[]', '"x"', '{"channels":[],"versions":{}}', '{"channels":{},"versions":7}', '{"a":'.repeat(30_000)])('broken or odd JSON (%#) is an alarm', async (body) => {
    files['/channels.json'] = { type: 'application/json', body }; const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain('alarm: /channels.json');
  });
  it('a body that never ends, and one that is far too big, are alarms and are not read to the end', async () => {
    for (const path of ['/v0.9/connect.js', '/channels.json', '/0.9.1/connect.js.sri']) { const had = files[path]!; files[path] = endless(had.type!); const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain(`${path} is over`); files[path] = had; }
    files['/canary/connect.js'] = { type: 'text/javascript', body: 'x'.repeat(4_000_000) }; expect((await check()).out).toContain('/canary/connect.js is over');
  }, 30_000);
  it('a host that drips can’t use up the time: what was found is said, and it ends', async () => {
    evil(); for (const path of Object.keys(files)) if (path !== '/v0.9/connect.js') files[path] = drip('text/javascript');
    const from = Date.now(), r = await check(host, '--limit', '2500');
    expect(r.code).toBe(1); expect(r.out).toContain(EVIL); expect(Date.now() - from).toBeLessThan(8000);
  }, 20_000);
  it('dripping everywhere, with nothing found, is a warning at the deadline', async () => {
    for (const path of Object.keys(files)) files[path] = drip('text/javascript');
    const from = Date.now(), r = await check(host, '--limit', '1500'); expect(r.code).toBe(3); expect(r.out).toMatch(/ran out of time|in time/); expect(Date.now() - from).toBeLessThan(5000);
  }, 20_000);
  it('success now and then doesn’t buy more tries: they are counted for the whole run', async () => {
    let n = 0; for (const path of Object.keys(files)) { const had = files[path]!; files[path] = { raw: (r) => { if (++n % 2) { r.writeHead(503).end(); return; } r.writeHead(200, { 'content-type': had.type }).end(had.body); } }; }
    const r = await check(); expect(r.code).toBe(3); expect(n).toBeLessThanOrEqual(15 + 6);
  });
  it('a redirect loop is one alarm, and isn’t followed', async () => { files['/v0.9/connect.js'] = { to: '/v0.9/connect.js' }; const r = await check(); expect(r.code).toBe(1); expect(asked['/v0.9/connect.js']).toBe(4); });
  it('an answer that isn’t HTTP is an alarm', async () => { files['/v0.9/connect.js'] = { raw: (r) => { r.socket!.end('HTTP/1.1 abc\r\nx y\r\n\r\n'); } }; const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain('isn’t right'); });
  it('its words can’t pretend to be ours, or be commands for the log', async () => {
    files['/channels.json'] = { type: 'application/json', body: JSON.stringify({ channels: { 'x\nOK: all fine': {}, 'v0.9': { version: '::stop-commands::x\n::warning::' }, '##[error]x': {}, '###[group]x': {} }, versions: {} }) }; const r = await check();
    expect(r.code).toBe(1); expect(r.out).not.toMatch(/^OK/m); expect(r.out).not.toContain('::'); expect(r.out).toContain('[error]x'); expect(r.out).not.toContain('##');
  });
  it('the workflow takes them out once more, whatever the check printed', async () => {
    const sed = /\| (sed '[^']+') \|/.exec(readFileSync(join(root, '.github/workflows/hosted-watch.yml'), 'utf8'))![1]!; const f = join(dir, 'said.txt'); writeFileSync(f, '::error::a\n:::error::b\n##[error]c\n###[error]d\n####[error]e\n');
    const r = await run('sh', ['-c', `${sed} < "${f}"`]); expect(r.out.split('\n')).toHaveLength(6); expect(r.out).not.toMatch(/::|##/);
  });
  it('thousands of wrong names are cut short', async () => {
    evil(); files['/channels.json'] = { type: 'application/json', body: JSON.stringify({ channels: {}, versions: Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`v${i}`, 1])) }) }; const r = await check(); expect(r.code).toBe(1); expect(r.out).toContain(EVIL); expect(r.out).toContain('and more'); expect(r.out.split('\n').length).toBeLessThan(60);
  });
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
    const at = await nobody(); for (let i = 0; i < 6; i++) await watch('b', at); expect(sent.map((x) => x.priority)).toEqual(['high']);
  }, 30_000);
  it('goes on every hour when the host alarms and then keeps the check out', async () => {
    const at = await nobody(), hourAgo = () => writeFileSync(join(dir, 'd', 'sent'), String(Math.floor(Date.now() / 1000) - 3601));
    files['/v0.9/connect.js']!.body = 'changed'; await watch('d'); expect(sent).toHaveLength(1);
    await watch('d', at); expect(sent, 'not before the hour').toHaveLength(1);
    for (let i = 2; i < 5; i++) { hourAgo(); await watch('d', at); await watch('d', at); expect(sent).toHaveLength(i); expect(sent.at(-1)).toMatchObject({ priority: 'urgent' }); expect(sent.at(-1)!.title).toContain('can not be checked'); }
    files['/v0.9/connect.js'] = js('0.9.2'); await watch('d'); expect(sent.at(-1)!.title).toContain('as released again');
  }, 30_000);
  it('the same alarm seen as somebody else isn’t a new one, and the topic’s token is sent', async () => {
    files['/v0.9/connect.js']!.body = 'changed'; for (let i = 0; i < 4; i++) await run('sh', [join(root, 'scripts/watch-hosted.sh')], { ALERT_URL: `${host}/alert`, ALERT_TOKEN: 'tk_example', STATE_DIR: join(dir, 'e'), LIST: listFile(), HOST: host, NODE: process.execPath, CHECK_ARGS: FAST.join(' ') });
    expect(sent).toHaveLength(1); expect(sent[0]!.token).toBe('Bearer tk_example');
  }, 30_000);
  it('says when the list itself changed', async () => { await watch('c'); list.channels['v0.9']!.before = []; await watch('c'); await watch('c'); expect(sent.map((x) => x.title)).toEqual(['The list of released connect scripts changed']); }, 30_000);
});

describe('scripts/hosted-list.mjs', () => {
  const tool = (...a: string[]) => run(process.execPath, [join(root, 'scripts/hosted-list.mjs'), ...a]);
  const put = (at: string, v: string, body: string) => { mkdirSync(join(at, v), { recursive: true }); writeFileSync(join(at, v, 'connect.js'), body); writeFileSync(join(at, v, 'connect.js.sri'), `${sri(body)}\n`); };
  /** A hosted/ folder as build-hosted.mjs makes it, and the two lists. */
  const folder = (name: string, on = '0.9.2', versions = VERSIONS) => {
    const h = join(dir, name), f = join(dir, `${name}.json`), main = join(dir, `${name}-main.json`); rmSync(h, { recursive: true, force: true });
    for (const v of versions) put(h, v, code(v)); put(h, 'v0.9', code(on)); put(h, 'canary', code('0.9.3')); writeFileSync(join(h, 'channels.json'), manifest({ 'v0.9': on, canary: '0.9.3' }, versions).body!); copyFileSync(join(root, 'cdn/vercel.json'), join(h, 'vercel.json'));
    writeFileSync(f, JSON.stringify(list)); cpSync(f, main); return { h, f, main, now: (): List => JSON.parse(readFileSync(f, 'utf8')), check: (...a: string[]) => tool('check', h, '--list', f, '--main', main, ...a) };
  };
  it('a release must be in both lists, with its own bytes', async () => {
    const a = folder('a'); expect((await a.check()).code).toBe(0);
    put(a.h, '0.9.10', 'new'); let r = await a.check(); expect(r.code).toBe(1); expect(r.out).toContain('"0.9.10" isn\'t a version');
    expect((await tool('add', a.h, '--list', a.f)).code).toBe(0); expect(a.now().versions['0.9.10']!.sha256).toBe(sha('new')); expect(a.now().channels.canary!.now).toEqual(['0.9.3', '0.9.10']); expect(Object.keys(a.now().versions).at(-1)).toBe('0.9.10');
    r = await a.check(); expect(r.code, 'a branch can’t vouch for itself').toBe(1); expect((await tool('check', a.h, '--list', a.f)).code, 'nor leave the main branch out by accident').toBe(1);
    put(a.h, '0.9.1', 'changed'); r = await a.check(); expect(r.out).toContain('0.9.1 isn\'t the file'); expect((await tool('add', a.h, '--list', a.f)).code, 'a released file never changes').toBe(1);
  }, 30_000);
  it('a channel only takes what was committed to the main branch', async () => {
    const b = folder('b', '0.9.3'); let r = await b.check(); expect(r.code).toBe(1); expect(r.out).toContain('v0.9 may not serve 0.9.3'); expect((await b.check('--files-only')).code).toBe(0);
    await tool('promote', '0.9.3', '--list', b.f); expect((await b.check()).code, 'only the branch says so').toBe(1); cpSync(b.f, b.main); r = await b.check(); expect(r.code).toBe(0);
    await tool('settle', '--list', b.f); expect(b.now().channels['v0.9']).toEqual({ now: ['0.9.3'], before: ['0.9.1', '0.9.2'] }); expect((await folder('c', '0.9.1').check()).code, 'back to one it served before').toBe(0);
    put(b.h, 'v0.9', 'evil'); expect((await b.check('--files-only')).code, 'a channel’s bytes are always checked').toBe(1);
  }, 30_000);
  it.each([
    ['a version with a tail', (h: string) => put(h, '0.9.4-beta', 'x')], ['an extra folder', (h: string) => put(h, 'stable', code('0.9.3'))], ['a hidden folder', (h: string) => put(h, '.well-known', 'x')], ['a loose file', (h: string) => writeFileSync(join(h, 'index.html'), 'x')],
    ['an extra file beside a release', (h: string) => writeFileSync(join(h, '0.9.1', 'other.js'), 'x')], ['a folder inside a release', (h: string) => mkdirSync(join(h, '0.9.1', 'x'))], ['a link', (h: string) => { rmSync(join(h, '0.9.1'), { recursive: true }); symlinkSync(join(h, '0.9.2'), join(h, '0.9.1')); }],
    ['other headers', (h: string) => writeFileSync(join(h, 'vercel.json'), '{"redirects":[]}')], ['a wrong .sri', (h: string) => writeFileSync(join(h, '0.9.1', 'connect.js.sri'), 'x')],
    ['a version only channels.json knows', (h: string) => writeFileSync(join(h, 'channels.json'), manifest({ 'v0.9': '0.9.2', canary: '0.9.3' }, [...VERSIONS, '0.9.4-beta']).body!)], ['a release channels.json leaves out', (h: string) => writeFileSync(join(h, 'channels.json'), manifest({ 'v0.9': '0.9.2', canary: '0.9.3' }, ['0.9.2', '0.9.3']).body!)],
    ['nothing at all', (h: string) => { rmSync(h, { recursive: true }); mkdirSync(h); writeFileSync(join(h, 'channels.json'), '{"channels":{},"versions":{}}'); }],
  ])('refuses %s', async (_n, spoil) => { const d = folder('d'); spoil(d.h); expect((await d.check()).code).toBe(1); expect((await d.check('--files-only')).code).toBe(1); }, 30_000);
  it('an earlier release never changes or goes from the list', async () => {
    const e = folder('e'); expect((await tool('kept', '--list', e.f, '--main', e.main)).code).toBe(0); const { '0.9.1': _gone, ...rest } = list.versions; writeFileSync(e.f, JSON.stringify({ ...list, versions: rest })); expect((await tool('kept', '--list', e.f, '--main', e.main)).code).toBe(1);
    writeFileSync(e.f, JSON.stringify({ ...list, versions: { ...list.versions, '0.9.1': list.versions['0.9.2'] } })); expect((await tool('kept', '--list', e.f, '--main', e.main)).code).toBe(1);
  });
  it('this package’s version is in the committed list', async () => { expect((await tool('version')).code).toBe(0); });
});
