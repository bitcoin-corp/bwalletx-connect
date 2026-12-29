#!/usr/bin/env node
/**
 * Does connect.bwalletx.com serve exactly what was released? Every version, every channel and channels.json are fetched and compared with
 * cdn/releases.json (docs/HOSTED.md, "The watcher"). It only reads, needs nothing but Node 22 and this one file, and has no secrets.
 *
 *   node scripts/check-hosted.mjs [--list cdn/releases.json | https://…] [--host https://connect.bwalletx.com] [--json]
 *
 * Ends with 0: all as released · 1: ALARM, something is served that wasn't released · 3: warning, it couldn't be reached · 2: it couldn't run.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const host = opt('host', 'https://connect.bwalletx.com').replace(/\/+$/, '');
const listAt = opt('list', join(import.meta.dirname, '../cdn/releases.json'));
const TRIES = Number(opt('tries', 3)), WAIT = Number(opt('wait', 5000)), TIMEOUT = Number(opt('timeout', 20000));
const MAX = 8e6; // no hosted file is near this

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
/** As a visitor's browser asks, and as a script asks: a file that is only wrong for one of them is still wrong. */
const ASKING = {
  browser: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', accept: '*/*', 'accept-language': 'en-GB,en;q=0.9', 'sec-fetch-dest': 'script', 'sec-fetch-mode': 'cors', 'sec-fetch-site': 'cross-site' },
  script: { 'user-agent': 'bwalletx-connect-watch' },
};
const BAD_CERTIFICATE = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ALTNAME/;

const alarms = [], warnings = [], notes = [];
const say = (to, path, what) => { if (!to.some((x) => x.path === path && x.what === what)) to.push({ path, what }); };

let down = false; // it didn't answer the last time: one try each from then on, so a dead host is told in minutes
/** One file, or null when there is nothing to compare: the reason is already in alarms or warnings. */
async function get(path, as = 'browser') {
  let why = '';
  const tries = down ? 1 : TRIES;
  for (let i = 0; i < tries; i++) {
    if (i) await pause(WAIT * i);
    try {
      const r = await fetch(host + path, { redirect: 'manual', cache: 'no-store', headers: ASKING[as], signal: AbortSignal.timeout(TIMEOUT) });
      if (r.status >= 300 && r.status < 400) { say(alarms, path, `redirects to ${String(r.headers.get('location')).slice(0, 200)}; it never should`); return null; }
      // Busy, or keeping robots out: nothing was served, so nothing is known.
      if (r.status >= 500 || [403, 408, 425, 429].includes(r.status)) { why = `answered ${r.status}`; continue; }
      const parts = []; let size = 0;
      for await (const c of r.body ?? []) { if ((size += c.length) > MAX) { say(alarms, path, `is over ${MAX} bytes`); return null; } parts.push(c); }
      down = false;
      return { status: r.status, type: (r.headers.get('content-type') ?? '').toLowerCase(), body: Buffer.concat(parts) };
    } catch (e) {
      const code = String(e?.cause?.code ?? e?.code ?? e?.name ?? '');
      if (BAD_CERTIFICATE.test(code)) { say(alarms, path, `has a certificate that isn’t right (${code})`); return null; }
      why = `couldn’t be reached (${code || e.message})`;
    }
  }
  down = true;
  say(warnings, path, `${why}${tries > 1 ? `, ${tries} times` : ''}`);
  return null;
}
const typed = (path, r, want) => { if (!new RegExp(`^${want}\\s*(;|$)`).test(r.type)) say(alarms, path, `is sent as "${r.type || 'nothing'}", not ${want}`); };

async function script(path, allowed, list, as) {
  const r = await get(path, as); if (!r) return;
  if (r.status !== 200) { say(alarms, path, `answered ${r.status}`); return; }
  typed(path, r, 'text/javascript');
  const hash = sha256(r.body), is = Object.keys(list.versions).find((v) => list.versions[v].sha256 === hash);
  if (!is) say(alarms, path, `is a file that was never released (sha256 ${hash})`);
  else if (!allowed.includes(is)) say(alarms, path, `serves ${is}; only ${allowed.join(' or ')} should be there`);
}

async function main() {
  const list = JSON.parse(/^https:/.test(listAt) ? await fetch(listAt, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) }).then((r) => { if (!r.ok) throw new Error(`the list answered ${r.status}`); return r.text(); }) : await readFile(listAt, 'utf8'));
  if (!Object.keys(list.versions ?? {}).length || !Object.keys(list.channels ?? {}).length) throw new Error('the list is empty');

  // What it says about itself
  const m = await get('/channels.json'); let live = null;
  if (m && m.status !== 200) say(alarms, '/channels.json', `answered ${m.status}`);
  else if (m) {
    typed('/channels.json', m, 'application/json');
    try { live = JSON.parse(m.body.toString('utf8')); if (typeof live.channels !== 'object' || typeof live.versions !== 'object' || !live.channels || !live.versions) throw 0; } catch { live = null; say(alarms, '/channels.json', 'isn’t the list it should be'); }
  }
  if (live) {
    for (const [v, x] of Object.entries(live.versions)) {
      if (!Object.hasOwn(list.versions, v)) say(alarms, '/channels.json', `names ${v.slice(0, 40)}, which was never released`);
      else if (x?.integrity !== list.versions[v].integrity || x?.file !== `/${v}/connect.js`) say(alarms, '/channels.json', `gives another file or integrity for ${v}`);
    }
    for (const [c, x] of Object.entries(live.channels)) {
      const allowed = Object.hasOwn(list.channels, c) ? list.channels[c].now : null, v = String(x?.version).slice(0, 40);
      if (!allowed) say(alarms, '/channels.json', `has a channel "${c.slice(0, 40)}" that isn’t ours`);
      else if (!allowed.includes(v)) say(alarms, '/channels.json', `says ${c} serves ${v}; only ${allowed.join(' or ')} should be there`);
      else if (x.integrity !== list.versions[v].integrity || x.file !== `/${c}/connect.js` || x.pinned !== `/${v}/connect.js`) say(alarms, '/channels.json', `gives another file or integrity for ${c}`);
    }
    for (const c of Object.keys(list.channels)) if (!Object.hasOwn(live.channels, c)) say(alarms, '/channels.json', `doesn’t name ${c}`);
  }

  // What it serves. Channels first, and asked twice: that is what sites load by themselves.
  for (const [c, { now }] of Object.entries(list.channels)) for (const as of ['browser', 'script']) await script(`/${c}/connect.js`, now, list, as);
  const newest = live ? Object.keys(live.versions).filter((v) => Object.hasOwn(list.versions, v)).reduce((a, b) => (!a || newer(b, a) ? b : a), '') : '';
  for (const [v, want] of Object.entries(list.versions)) {
    if (live && !Object.hasOwn(live.versions, v) && newest && newer(v, newest)) { // in the list before its release goes out
      const r = await get(`/${v}/connect.js`); if (r && r.status === 404) { say(notes, `/${v}/`, 'is in the list and isn’t out yet'); continue; }
    } else if (live && !Object.hasOwn(live.versions, v)) say(alarms, '/channels.json', `no longer names ${v}`);
    await script(`/${v}/connect.js`, [v], list);
    const s = await get(`/${v}/connect.js.sri`); if (s && (s.status !== 200 || s.body.toString('utf8').trim() !== want.integrity)) say(alarms, `/${v}/connect.js.sri`, 'isn’t this version’s integrity');
  }

  const how = alarms.length ? 'ALARM' : warnings.length ? 'WARNING' : 'OK';
  if (args.includes('--json')) console.log(JSON.stringify({ how, host, at: new Date().toISOString(), alarms, warnings, notes }, null, 2));
  else {
    console.log(how === 'ALARM' ? `ALARM: ${host} serves something that wasn’t released. What to do: docs/HOSTED.md, "If the alarm goes off".` : how === 'WARNING' ? `WARNING: ${host} couldn’t be checked fully. Nothing wrong was seen.` : `OK: ${host} serves what was released. ${Object.keys(list.versions).length} versions; ${Object.entries(list.channels).map(([c, x]) => `${c}: ${x.now.join(' or ')}`).join(', ')}.`);
    for (const [word, l] of [['alarm', alarms], ['warning', warnings], ['note', notes]]) for (const x of l) console.log(`  ${word}: ${x.path} ${x.what}`);
  }
  process.exitCode = alarms.length ? 1 : warnings.length ? 3 : 0;
}
main().catch((e) => { console.error(`The check couldn’t run: ${e.message}`); process.exitCode = 2; });
