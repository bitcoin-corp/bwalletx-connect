#!/usr/bin/env node
/**
 * Does connect.bwalletx.com serve exactly what was released? Every version, every channel and channels.json are fetched and compared with
 * cdn/releases.json (docs/HOSTED.md, "The watcher"). It only reads, needs nothing but Node 22 and this one file, and has no secrets.
 *
 *   node scripts/check-hosted.mjs [--list cdn/releases.json | https://…] [--host https://connect.bwalletx.com]
 *
 * Ends with 0: all as released · 1: ALARM, something is served that wasn't released · 3: warning, it couldn't be reached · 2: our own list couldn't be read.
 *
 * ⚠ WHOEVER CONTROLS THE HOST MUST NEVER BE ABLE TO STOP THE ALARM. So nothing it answers is trusted to have the right type or size or to end; what is found is
 * printed at once; anything unexpected while reading it is an alarm by itself; and the whole run ends at its deadline with what was found so far.
 */
import { createHash } from 'node:crypto';
import { writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const host = opt('host', 'https://connect.bwalletx.com').replace(/\/+$/, '');
const listAt = opt('list', join(import.meta.dirname, '../cdn/releases.json'));
const TRIES = Number(opt('tries', 3)), WAIT = Number(opt('wait', 5000)), TIMEOUT = Number(opt('timeout', 20000));
/** For the whole run: how long it may take, and how many times anything is tried again. */
const LIMIT = Number(opt('limit', 360_000)), AGAIN = 6;
/** The most that is read of each kind of file. The real ones are about 0.6 MB, 2 kB and 71 bytes. */
const MOST = { script: 3e6, list: 2e5, integrity: 1000 }, MOST_ALARMS = 40;

const end = Date.now() + LIMIT, left = () => end - Date.now();
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
/** Words from the host, safe to print: one line of plain characters, and nothing GitHub's log would take for a command (`::name::`, or the older `##[name]`). */
const safe = (x, most = 60) => (typeof x === 'string' ? x.slice(0, most).replace(/[^\x20-\x7e]/g, '?').replace(/::/g, ':.').replace(/##/g, '#.') : `something that isn’t text (${Array.isArray(x) ? 'a list' : x === null ? 'null' : typeof x})`);
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const print = (t) => { try { writeSync(1, `${t}\n`); } catch { /* the exit code still says it */ } };

/**
 * How it asks. As the pages that load the script do, with their Origin and Referer, as a plain script tag, and as a script: a file that is only wrong for one
 * of them is still wrong. Pages and browsers are picked anew each run. ⚠ A host can still tell this from a real visitor (docs/HOSTED.md, "What it can't see").
 */
const PAGES = ['https://bwalletx.com', 'https://www.bchatx.com', 'https://bsheetsx.com', 'https://bwriterx.com', 'https://bmovies.app', 'https://bgamesx.com', 'https://bjobsx.com', 'https://bmusicx.com'];
const BROWSERS = {
  'Chrome on a Mac': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  'Chrome on Windows': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  'Chrome on Android': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  'Safari on an iPhone': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
};
const LANGUAGES = ['en-GB,en;q=0.9', 'en-US,en;q=0.9', 'de-DE,de;q=0.9,en;q=0.8', 'ja-JP,ja;q=0.9'];
const mix = (x) => x.map((v) => [Math.random(), v]).sort(([a], [b]) => a - b).map(([, v]) => v);
const pages = mix(PAGES), browsers = mix(Object.keys(BROWSERS)), languages = mix(LANGUAGES);
const visitor = (i, origin) => ({ who: `${browsers[i]}, on a page of ${pages[i]}${origin ? '' : ', with a plain script tag'}`, headers: {
  'user-agent': BROWSERS[browsers[i]], accept: '*/*', 'accept-language': languages[i], ...(origin ? { origin: pages[i] } : {}), referer: `${pages[i]}/`, 'sec-fetch-dest': 'script', 'sec-fetch-mode': 'cors', 'sec-fetch-site': 'cross-site' } });
const VISITORS = [visitor(0, true), visitor(1, true), visitor(2, false), { who: 'a script', headers: { 'user-agent': 'bwalletx-connect-watch' }, cache: 'no-store' }];
/** A network that fails. Any other failure is an answer that made no sense, or a wrong certificate. */
const NETWORK = /^(ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EPIPE|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_SOCKET|TimeoutError|AbortError)$/;

const found = { alarm: new Set(), warning: new Set(), note: new Set() }; let again = AGAIN, more = false, asWas = 0;
function say(kind, path, what) {
  const line = `${path} ${what}`; if (found[kind].has(line)) return;
  if (found[kind].size >= MOST_ALARMS) { if (!more) print('  … and more'); more = true; return; }
  found[kind].add(line); print(`  ${kind}: ${line}`); // at once: whatever happens next, this was said
}
const alarm = (path, what) => say('alarm', path, what), warn = (path, what) => say('warning', path, what);

function finish() {
  const how = found.alarm.size ? 'ALARM' : found.warning.size ? 'WARNING' : 'OK';
  print(how === 'ALARM' ? `ALARM: ${host} serves something that wasn’t released. What to do: docs/HOSTED.md, "If the alarm goes off".` : how === 'WARNING' ? `WARNING: ${host} couldn’t be checked fully. Nothing wrong was seen.` : `OK: ${host} serves what was released.`);
  process.exit(how === 'ALARM' ? 1 : how === 'WARNING' ? 3 : 0);
}

/** One file, or null when there is nothing to compare: the reason has been said already. */
async function get(path, most, as = VISITORS[0]) {
  let why = '', odd = false;
  for (let i = 0; i < TRIES; i++) {
    if (i) { if (again <= 0 || left() < WAIT * i) break; again--; await pause(WAIT * i); }
    if (left() <= 0) { why ||= 'wasn’t reached in time'; break; }
    try {
      const r = await fetch(host + path, { redirect: 'manual', cache: as.cache ?? 'default', headers: as.headers, signal: AbortSignal.timeout(Math.max(1, Math.min(TIMEOUT, left()))) });
      if (r.status >= 300 && r.status < 400) { alarm(path, `redirects to ${safe(r.headers.get('location'), 200)}; it never should`); return null; }
      // Busy, or keeping robots out: nothing was served, so nothing is known.
      if (r.status >= 500 || [403, 408, 425, 429].includes(r.status)) { why = `answered ${r.status}`; odd = false; await r.body?.cancel().catch(() => {}); continue; }
      const parts = []; let size = 0;
      for await (const c of r.body ?? []) { if ((size += c.length) > most) { alarm(path, `is over ${most} bytes, more than it can be`); return null; } parts.push(c); }
      return { status: r.status, type: (r.headers.get('content-type') ?? '').toLowerCase(), body: Buffer.concat(parts) };
    } catch (e) {
      const code = [e?.cause?.code, e?.code, e?.name].find((c) => typeof c === 'string') ?? 'unknown';
      odd = !NETWORK.test(code); why = odd ? `gave an answer or a certificate that isn’t right (${safe(code)})` : `couldn’t be reached (${safe(code)})`;
    }
  }
  if (odd) alarm(path, why); else warn(path, why);
  return null;
}
const typed = (path, r, want) => { if (!new RegExp(`^${want}\\s*(;|$)`).test(r.type)) alarm(path, `is sent as "${safe(r.type || 'nothing')}", not ${want}`); };

async function script(path, allowed, list, as) {
  const r = await get(path, MOST.script, as); if (!r) return;
  if (r.status !== 200) { alarm(path, `answered ${r.status}`); return; }
  typed(path, r, 'text/javascript');
  const hash = sha256(r.body), is = Object.keys(list.versions).find((v) => list.versions[v].sha256 === hash);
  if (allowed.includes(is)) return;
  alarm(path, is ? `serves ${is}; only ${allowed.join(' or ')} should be there` : `is a file that was never released (sha256 ${hash})`);
  if (asWas++ < MOST_ALARMS) print(`  seen: ${path} as ${as?.who ?? VISITORS[0].who}`); // watch-hosted.sh leaves these lines out when it asks whether the alarm changed
}

/** What it says about itself: the versions it names that are ours, or null when it can't be read. */
async function manifest(list) {
  const at = '/channels.json', m = await get(at, MOST.list); if (!m) return null;
  if (m.status !== 200) { alarm(at, `answered ${m.status}`); return null; }
  typed(at, m, 'application/json');
  let live; try { live = JSON.parse(m.body.toString('utf8')); } catch { alarm(at, 'isn’t JSON'); return null; }
  if (!isObject(live) || !isObject(live.versions) || !isObject(live.channels)) { alarm(at, 'isn’t the list it should be'); return null; }
  for (const [v, x] of Object.entries(live.versions)) {
    if (!Object.hasOwn(list.versions, v)) alarm(at, `names ${safe(v)}, which was never released`);
    else if (!isObject(x) || x.integrity !== list.versions[v].integrity || x.file !== `/${v}/connect.js`) alarm(at, `gives another file or integrity for ${v}`);
  }
  for (const [c, x] of Object.entries(live.channels)) {
    if (!Object.hasOwn(list.channels, c)) { alarm(at, `has a channel "${safe(c)}" that isn’t ours`); continue; }
    const allowed = list.channels[c].now, v = isObject(x) ? x.version : undefined;
    if (typeof v !== 'string' || !allowed.includes(v)) alarm(at, `says ${c} serves ${safe(v)}; only ${allowed.join(' or ')} should be there`);
    else if (x.integrity !== list.versions[v].integrity || x.file !== `/${c}/connect.js` || x.pinned !== `/${v}/connect.js`) alarm(at, `gives another file or integrity for ${c}`);
  }
  for (const c of Object.keys(list.channels)) if (!Object.hasOwn(live.channels, c)) alarm(at, `doesn’t name ${c}`);
  return Object.keys(live.versions).filter((v) => Object.hasOwn(list.versions, v));
}

async function version(v, list, live) {
  const newest = (live ?? []).reduce((a, b) => (!a || newer(b, a) ? b : a), '');
  if (live && !live.includes(v)) {
    if (newest && newer(v, newest)) { // in the list before its release goes out
      const r = await get(`/${v}/connect.js`, MOST.script); if (r && r.status === 404) { say('note', `/${v}/`, 'is in the list and isn’t out yet'); return; }
    } else alarm('/channels.json', `no longer names ${v}`);
  }
  await script(`/${v}/connect.js`, [v], list);
  const s = await get(`/${v}/connect.js.sri`, MOST.integrity); if (s && (s.status !== 200 || s.body.toString('utf8').trim() !== list.versions[v].integrity)) alarm(`/${v}/connect.js.sri`, 'isn’t this version’s integrity');
}

/** Our own list. Nothing of the host's has been read yet, so a failure here is ours. */
async function ours() {
  const text = /^https:/.test(listAt) ? await fetch(listAt, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) }).then((r) => { if (!r.ok) throw new Error(`it answered ${r.status}`); return r.text(); }) : await readFile(listAt, 'utf8');
  const list = JSON.parse(text), versions = Object.entries(list.versions ?? {}), channels = Object.entries(list.channels ?? {});
  if (!versions.length || !channels.length) throw new Error('it is empty');
  if (!versions.every(([v, x]) => /^\d+\.\d+\.\d+$/.test(v) && /^[0-9a-f]{64}$/.test(x.sha256) && /^sha384-/.test(x.integrity)) || !channels.every(([, c]) => Array.isArray(c.now) && c.now.length && c.now.every((v) => Object.hasOwn(list.versions, v)))) throw new Error('it isn’t the list it should be');
  return list;
}

let list = null; try { list = await ours(); } catch (e) { console.error(`The check couldn’t run. Our own list couldn’t be read: ${e.message}`); process.exit(2); }
// From here on, whatever goes wrong is the host's doing until somebody has looked.
const broke = (what) => (e) => alarm(what, `couldn’t be read without an error (${safe(String(e?.name))})`);
process.on('uncaughtException', (e) => { broke('the check')(e); finish(); }); process.on('unhandledRejection', (e) => { broke('the check')(e); finish(); });
setTimeout(() => { warn('the check', `ran out of time after ${Math.round(LIMIT / 1000)} seconds`); finish(); }, LIMIT);

// The channels first, and asked in every way: that is what sites load by themselves.
for (const [c, { now }] of Object.entries(list.channels)) for (const as of VISITORS) await script(`/${c}/connect.js`, now, list, as).catch(broke(`/${c}/connect.js`));
const live = await manifest(list).catch((e) => { broke('/channels.json')(e); return null; });
for (const v of Object.keys(list.versions)) await version(v, list, live).catch(broke(`/${v}/`));
finish();
