#!/usr/bin/env node
/**
 * Build the hosted channel (docs/HOSTED.md) from the <script> build, for the connect.bwalletx.com Vercel project:
 *
 *   hosted/<version>/connect.js        immutable, cached for a year
 *   hosted/<version>/connect.js.sri    its sha384 integrity
 *   hosted/<channel>/connect.js(.sri)  moving: the version the channel serves (v0.9 for 0.9.x, v1 from 1.0)
 *   hosted/canary/connect.js(.sri)     the version under soak
 *   hosted/channels.json               { channels: { v0.9: { version, file, integrity } }, versions: { … } }
 *   hosted/vercel.json                 headers (copied from cdn/vercel.json)
 *
 *   node scripts/build-hosted.mjs                    the built version goes to canary and its channel (local, tests)
 *   node scripts/build-hosted.mjs --archive --keep-live
 *       release tag: also pull every earlier hosted version from npm (verified tarballs), put the new one on canary
 *       only, and leave its channel on the version live now (read from the live channels.json) until promoted
 *   node scripts/build-hosted.mjs --archive --promote 0.9.7
 *       after the canary soak: the channel moves to 0.9.7
 *
 * Options: --input <file> (default dist/bwalletx-connect.global.js), --out <dir> (default hosted), --version <x.y.z>
 * (default package.json), --host <origin> (for --keep-live).
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = '@bwalletx/connect';
/** The first release that announces itself to the npm loader; earlier builds are never on a channel. */
const FIRST_HOSTED = '0.9.6';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = opt('version', pkg.version);
const input = resolve(opt('input', join(root, 'dist/bwalletx-connect.global.js')));
const out = resolve(opt('out', join(root, 'hosted')));
const host = opt('host', 'https://connect.bwalletx.com').replace(/\/+$/, '');

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
if (!SEMVER.test(version)) throw new Error(`bad version ${version}`);

const channelOf = (v) => {
  const [major, minor] = v.split('.').map((n) => parseInt(n, 10) || 0);
  return major >= 1 ? `v${major}` : `v0.${minor}`;
};
const cmp = (a, b) => {
  const [ca, pa] = a.split(/-(.*)/s, 2);
  const [cb, pb] = b.split(/-(.*)/s, 2);
  const x = ca.split('.').map(Number);
  const y = cb.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return Math.sign(x[i] - y[i]);
  if (pa === pb) return 0;
  return pa === undefined ? 1 : pb === undefined ? -1 : pa < pb ? -1 : 1;
};
const sri = (buf) => `sha384-${createHash('sha384').update(buf).digest('base64')}`;
const isRelease = (v) => !v.includes('-');

/** version -> { js, map } of its <script> build */
const builds = new Map();
const MAP_URL = /\/\/# sourceMappingURL=\S+\s*$/;
/** Point the source map comment at the file served next to it. */
const served = (js, map) => ({ js: map ? Buffer.from(js.toString('utf8').replace(MAP_URL, '//# sourceMappingURL=connect.js.map\n')) : js, map });
/** A published version's <script> build, from its npm tarball (npm checks the registry integrity). */
function fromNpm(v) {
  const dir = mkdtempSync(join(tmpdir(), 'bwx-hosted-'));
  try {
    const file = execFileSync('npm', ['pack', `${PKG}@${v}`, '--pack-destination', dir, '--silent'], { encoding: 'utf8' }).trim().split('\n').pop();
    const js = 'package/dist/bwalletx-connect.global.js';
    execFileSync('tar', ['-xzf', join(dir, file), '-C', dir, js, `${js}.map`]);
    return served(readFileSync(join(dir, js)), readFileSync(join(dir, `${js}.map`)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const published = flag('archive') ? [].concat(JSON.parse(execFileSync('npm', ['view', PKG, 'versions', '--json'], { encoding: 'utf8' }))) : [];
// A pre-release on npm (0.9.12-beta.1) is never hosted, and mustn't stop the next deploy either: the list takes plain versions only.
for (const v of published) if (isRelease(v) && cmp(v, FIRST_HOSTED) >= 0) builds.set(v, fromNpm(v));

// Not on npm yet (a release run: the version is staged, not approved): this checkout's build. Once published, its
// tarball wins, so a later promotion run never changes the bytes behind an immutable URL.
if (!builds.has(version)) {
  if (!existsSync(input)) throw new Error(`${input} is missing: run pnpm build first`);
  const own = readFileSync(input);
  // The build must be the version it claims (its licence banner names it), or the channel would lie.
  if (!own.subarray(0, 200).toString('utf8').includes(`@bwalletx/connect ${version} `)) {
    throw new Error(`${input} is not the ${version} build`);
  }
  builds.set(version, served(own, existsSync(`${input}.map`) ? readFileSync(`${input}.map`) : null));
}

const versions = [...builds.keys()].sort(cmp);
const channels = {};
// Every other channel serves its newest release.
for (const v of versions) if (isRelease(v) && channelOf(v) !== channelOf(version)) channels[channelOf(v)] = v;

let target = version;
if (flag('promote')) {
  target = opt('promote');
  if (!builds.has(target)) throw new Error(`--promote ${target}: not built or published`);
  if (channelOf(target) !== channelOf(version)) throw new Error(`--promote ${target}: not on ${channelOf(version)}`);
} else if (flag('keep-live')) {
  // Fail closed: only a clean 404 (nothing deployed yet) may start the channel on this version. A network error, a
  // 5xx or an unreadable manifest must never promote an unsoaked release to every site.
  const res = await fetch(`${host}/channels.json`, { cache: 'no-store' }).catch((e) => {
    throw new Error(`--keep-live: could not read ${host}/channels.json (${e.message}); not deploying`);
  });
  let kept;
  if (res.status !== 404) {
    if (!res.ok) throw new Error(`--keep-live: ${host}/channels.json answered ${res.status}; not deploying`);
    const live = await res.json().catch(() => {
      throw new Error(`--keep-live: ${host}/channels.json is not JSON; not deploying`);
    });
    kept = live?.channels?.[channelOf(version)]?.version;
    if (kept !== undefined && (typeof kept !== 'string' || !builds.has(kept))) {
      throw new Error(`--keep-live: live ${channelOf(version)} is ${kept}, which is not built or published; not deploying`);
    }
  }
  // First deploy of a channel (404, or the manifest has no such channel yet): the new version starts it.
  target = kept ?? version;
}
channels[channelOf(version)] = target;
channels.canary = version;

rmSync(out, { recursive: true, force: true });
const write = (rel, data) => {
  const p = join(out, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
};

const manifest = { name: PKG, generated: new Date().toISOString(), channels: {}, versions: {} };
for (const v of versions) {
  const { js: buf, map } = builds.get(v);
  const integrity = sri(buf);
  write(`${v}/connect.js`, buf);
  write(`${v}/connect.js.sri`, `${integrity}\n`);
  if (map) write(`${v}/connect.js.map`, map);
  manifest.versions[v] = { file: `/${v}/connect.js`, integrity, channel: channelOf(v) };
}
for (const [ch, v] of Object.entries(channels)) {
  const { js: buf, map } = builds.get(v);
  write(`${ch}/connect.js`, buf);
  if (map) write(`${ch}/connect.js.map`, map);
  write(`${ch}/connect.js.sri`, `${sri(buf)}\n`);
  manifest.channels[ch] = { version: v, file: `/${ch}/connect.js`, pinned: `/${v}/connect.js`, integrity: sri(buf) };
}
write('channels.json', `${JSON.stringify(manifest, null, 2)}\n`);
copyFileSync(join(root, 'cdn/vercel.json'), join(out, 'vercel.json'));

console.log(`hosted/: ${versions.length} version(s); ${Object.entries(channels).map(([c, v]) => `${c} → ${v}`).join(', ')}`);
console.log(readdirSync(out).sort().join(' '));
