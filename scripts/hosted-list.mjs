#!/usr/bin/env node
/**
 * cdn/releases.json: every version's hosted file with its hash, and which version each channel may serve. The watcher (check-hosted.mjs) compares
 * the live site with it, and publish.yml stops when a build isn't in it. A hosted file is the npm package's dist/bwalletx-connect.global.js with one
 * line changed, the address of its source map (build-hosted.mjs `served`), so its hash differs from npm's.
 *
 *   add [dir]            adds the versions in a hosted/ folder (pnpm build:hosted) that aren't in the list yet. canary may then serve the new one or the one before
 *   promote <x.y.z>      its channel may serve it, beside the one it serves now. Commit this BEFORE promoting
 *   settle               each channel may serve only its newest entry. Commit this once the change is out
 *   check [dir]          everything in a hosted/ folder is a listed version or a known channel, byte for byte, and every channel serves a version it may.
 *                        publish.yml runs it before it uploads, with --main <the main branch's list>: a branch can't vouch for itself. --files-only
 *                        leaves out which version a channel may serve; --branch-only is for a pull request, where nothing is released
 *   kept                 with --main <list>: no earlier release changed or went (CI)
 *   version              package.json's version is in the list (CI)
 * Option: --list <file>
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..'), args = process.argv.slice(2);
const take = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args.splice(i, 2)[1]; };
const file = resolve(take('list', join(root, 'cdn/releases.json'))), mainFile = take('main', null), has = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 && !!args.splice(i, 1); }, filesOnly = has('files-only'), branchOnly = has('branch-only'), [what, arg] = args;
const read = (f) => JSON.parse(readFileSync(f, 'utf8')), list = existsSync(file) ? read(file) : { versions: {}, channels: {} };
const VERSION = /^\d+\.\d+\.\d+$/, channelOf = (v) => (Number(v.split('.')[0]) >= 1 ? `v${v.split('.')[0]}` : `v0.${v.split('.')[1]}`);
const order = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
const stop = (t) => { console.error(t); process.exit(1); };
const save = () => { list.versions = Object.fromEntries(Object.entries(list.versions).sort(([a], [b]) => order(a, b))); writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`); };
const entry = (dir, v) => { const js = readFileSync(join(dir, v, 'connect.js')); return { sha256: createHash('sha256').update(js).digest('hex'), integrity: `sha384-${createHash('sha384').update(js).digest('base64')}` }; };
const inside = (dir) => readdirSync(dir).filter((v) => VERSION.test(v)).sort(order), hosted = () => resolve(arg ?? join(root, 'hosted'));
const same = (a, b) => !!b && a?.sha256 === b.sha256 && a?.integrity === b.integrity;

if (what === 'add') {
  for (const v of readdirSync(hosted())) if (/^\d/.test(v) && !VERSION.test(v)) stop(`"${v}": only versions like 1.2.3 are hosted`);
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
  if (!mainFile && !branchOnly) stop('check needs --main <the main branch\'s list>, or --branch-only where nothing is released');
  const dir = hosted(), lists = [list, ...(mainFile ? [read(resolve(mainFile))] : [])], allowed = lists.at(-1); let bad = 0, versions = 0, channels = 0; const no = (t) => { console.error(t); bad++; };
  const listed = (v) => lists.every((l) => Object.hasOwn(l.versions, v)), known = (c) => lists.every((l) => Object.hasOwn(l.channels, c)), kinds = (d) => readdirSync(d, { withFileTypes: true });
  // Everything there is, not only what looks like a version: what isn't known by name is refused.
  for (const f of kinds(dir)) {
    if (f.isFile() && f.name === 'channels.json') continue;
    if (f.isFile() && f.name === 'vercel.json') { if (!readFileSync(join(dir, f.name)).equals(readFileSync(join(root, 'cdn/vercel.json')))) no('vercel.json isn\'t cdn/vercel.json'); continue; }
    if (!f.isDirectory() || !(listed(f.name) || known(f.name))) { no(`"${f.name}" isn't a version in cdn/releases.json${mainFile ? ', here and on the main branch,' : ''} or a channel. A new version: pnpm build:hosted && node scripts/hosted-list.mjs add`); continue; }
    for (const x of kinds(join(dir, f.name))) if (!x.isFile() || !['connect.js', 'connect.js.sri', 'connect.js.map'].includes(x.name)) no(`${f.name}/${x.name} shouldn't be there`);
    if (known(f.name)) { channels++; continue; }
    const e = entry(dir, f.name); versions++; if (!lists.every((l) => same(l.versions[f.name], e))) no(`${f.name} isn't the file in cdn/releases.json${mainFile ? ', here and on the main branch' : ''}: ${e.sha256}`);
    if (existsSync(join(dir, f.name, 'connect.js.sri')) && readFileSync(join(dir, f.name, 'connect.js.sri'), 'utf8').trim() !== e.integrity) no(`${f.name}/connect.js.sri isn't its integrity`);
  }
  const m = read(join(dir, 'channels.json')), is = (d) => existsSync(join(dir, d, 'connect.js'));
  for (const [v, x] of Object.entries(m.versions ?? {})) if (!listed(v) || !is(v) || x?.integrity !== list.versions[v].integrity || x?.file !== `/${v}/connect.js`) no(`channels.json has "${v}", which isn't one of these files`);
  for (const [c, x] of Object.entries(m.channels ?? {})) {
    const v = x?.version; if (!known(c) || typeof v !== 'string' || !listed(v) || !is(c)) { no(`channels.json has "${c}" on "${String(v)}", which isn't a channel and a version in the list`); continue; }
    if (entry(dir, c).sha256 !== list.versions[v].sha256 || x.integrity !== list.versions[v].integrity) no(`${c}/connect.js isn't ${v}`);
    if (!filesOnly && ![...allowed.channels[c].now, ...allowed.channels[c].before].includes(v)) no(`${c} may not serve ${v}. Commit it to the main branch first: node scripts/hosted-list.mjs promote ${v}`);
  }
  if (Object.keys(m.versions ?? {}).length !== versions || Object.keys(m.channels ?? {}).length !== channels) no('channels.json doesn\'t name exactly what is there');
  if (!versions || !channels) no('nothing was checked'); if (bad) stop(`${bad} wrong. Nothing should be deployed.`); console.log(`all ${versions} versions and ${channels} channels are in the list`);
} else if (what === 'kept') {
  if (!mainFile) stop('kept needs --main <the main branch\'s list>'); const l = read(resolve(mainFile)), gone = Object.keys(l.versions).filter((v) => !same(list.versions[v], l.versions[v]));
  if (gone.length) stop(`${gone.join(', ')} changed or went from the list. A released file never changes.`); console.log(`all ${Object.keys(l.versions).length} earlier releases are as they were`);
} else if (what === 'version') {
  const { version } = read(join(root, 'package.json')); if (!list.versions[version]) stop(`${version} isn't in cdn/releases.json. A release adds itself: pnpm build:hosted && node scripts/hosted-list.mjs add`); console.log(`${version} is in the list`);
} else stop('add [dir] | promote <version> | settle | check [dir] | version');
