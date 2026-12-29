#!/usr/bin/env node
/**
 * cdn/releases.json: every version's hosted file with its hash, and which version each channel may serve. The watcher (check-hosted.mjs) compares
 * the live site with it, and publish.yml stops when a build isn't in it. A hosted file is the npm package's dist/bwalletx-connect.global.js with one
 * line changed, the address of its source map (build-hosted.mjs `served`), so its hash differs from npm's.
 *
 *   add [dir]            adds the versions in a hosted/ folder (pnpm build:hosted) that aren't in the list yet. canary may then serve the new one or the one before
 *   promote <x.y.z>      its channel may serve it, beside the one it serves now. Commit this BEFORE promoting
 *   settle               each channel may serve only its newest entry. Commit this once the change is out
 *   check [dir]          every file in a hosted/ folder is in the list, and every channel serves a version it may. publish.yml runs this before it uploads
 *   version              package.json's version is in the list (CI)
 * Options: --list <file>; for check, --allowed <file> (the main branch's list, in a release run) and --files-only (not the channels).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..'), args = process.argv.slice(2);
const take = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args.splice(i, 2)[1]; };
const file = resolve(take('list', join(root, 'cdn/releases.json'))), allowedFile = take('allowed', file), filesOnly = args.includes('--files-only') && !!args.splice(args.indexOf('--files-only'), 1), [what, arg] = args;
const read = (f) => JSON.parse(readFileSync(f, 'utf8')), list = existsSync(file) ? read(file) : { versions: {}, channels: {} };
const VERSION = /^\d+\.\d+\.\d+$/, channelOf = (v) => (Number(v.split('.')[0]) >= 1 ? `v${v.split('.')[0]}` : `v0.${v.split('.')[1]}`);
const order = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
const stop = (t) => { console.error(t); process.exit(1); };
const save = () => { list.versions = Object.fromEntries(Object.entries(list.versions).sort(([a], [b]) => order(a, b))); writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`); };
const entry = (dir, v) => { const js = readFileSync(join(dir, v, 'connect.js')); return { sha256: createHash('sha256').update(js).digest('hex'), integrity: `sha384-${createHash('sha384').update(js).digest('base64')}` }; };
const inside = (dir) => readdirSync(dir).filter((v) => VERSION.test(v)).sort(order), hosted = () => resolve(arg ?? join(root, 'hosted'));
const same = (a, b) => a?.sha256 === b.sha256 && a?.integrity === b.integrity;

if (what === 'add') {
  for (const v of inside(hosted())) {
    const e = entry(hosted(), v), had = list.versions[v];
    if (had && !same(had, e)) stop(`${v} is in the list with another hash. A released file never changes. If it isn't released yet, take its entry out and add it again.`);
    if (had) continue;
    const before = Object.keys(list.versions).sort(order).at(-1); list.versions[v] = e;
    if (!before || order(v, before) > 0) list.channels.canary = { now: before ? [before, v] : [v], before: list.channels.canary?.before ?? [] };
    list.channels[channelOf(v)] ??= { now: [v], before: [] }; console.log(`added ${v}: ${e.sha256}`);
  }
  save();
} else if (what === 'promote') {
  if (!list.versions[arg]) stop(`${arg} isn't in the list`);
  const c = list.channels[channelOf(arg)]; c.now = [...c.now.filter((v) => v !== arg), arg]; save(); console.log(`${channelOf(arg)} may serve ${c.now.join(' or ')}`);
} else if (what === 'settle') {
  for (const [name, c] of Object.entries(list.channels)) { const is = c.now.at(-1); c.before = [...new Set([...c.before, ...c.now.slice(0, -1)])].filter((v) => v !== is); c.now = [is]; console.log(`${name} serves ${is}`); } save();
} else if (what === 'check') {
  const dir = hosted(), channels = read(join(dir, 'channels.json')).channels, allowed = read(resolve(allowedFile)); let bad = 0; const no = (t) => { console.error(t); bad++; };
  for (const v of inside(dir)) { const e = entry(dir, v); if (!list.versions[v]) no(`${v} isn't in cdn/releases.json. Add it: pnpm build:hosted && node scripts/hosted-list.mjs add`); else if (!same(list.versions[v], e)) no(`${v} isn't the file in cdn/releases.json: ${e.sha256}`); if (!same(allowed.versions[v], e)) no(`${v} isn't the file in the list on the main branch`); }
  if (!filesOnly) for (const [name, c] of Object.entries(channels)) {
    const a = allowed.channels[name]; if (![...(a?.now ?? []), ...(a?.before ?? [])].includes(c.version)) no(`${name} may not serve ${c.version}. Commit it to the main branch first: node scripts/hosted-list.mjs promote ${c.version}`);
    const js = createHash('sha256').update(readFileSync(join(dir, name, 'connect.js'))).digest('hex'); if (js !== list.versions[c.version]?.sha256) no(`${name}/connect.js isn't ${c.version}`);
  }
  if (bad) stop(`${bad} wrong. Nothing should be deployed.`); console.log(`all ${inside(dir).length} versions are in the list`);
} else if (what === 'version') {
  const { version } = read(join(root, 'package.json')); if (!list.versions[version]) stop(`${version} isn't in cdn/releases.json. A release adds itself: pnpm build:hosted && node scripts/hosted-list.mjs add`); console.log(`${version} is in the list`);
} else stop('add [dir] | promote <version> | settle | check [dir] | version');
