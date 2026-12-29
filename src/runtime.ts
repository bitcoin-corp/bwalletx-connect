/**
 * The hosted channel (docs/HOSTED.md): how 150 sites pick up a connect fix without a redeploy, the way Stripe.js does.
 *
 * In a browser the npm build loads the evergreen copy, `<host>/<channel>/connect.js`, once per page and never waits
 * for it before painting. The first flow call (flows.ts) locks the page to one copy for the rest of its life: the
 * hosted one when it has loaded, is newer than this bundle and is on the same channel; otherwise this bundle. One copy
 * per page, so pairing sockets, the silent-attempt flag and the open sheet never split between two copies.
 *
 * This is the only module that knows a hosted copy exists. Servers, SSR, `hosted: false`, `<html
 * data-bwalletx-hosted="off">` and `BWALLETX_CONNECT_HOSTED=off` all mean "this bundle", and none of them touch window.
 * The hosted script only connects and signs through the wallet, like this bundle; neither ever holds a key.
 */
import type { OpenPrompt } from './open-prompt.js';
import { VERSION } from './version.js';

export const DEFAULT_HOST = 'https://connect.bwalletx.com';
/** How long the hosted script gets from injection before the page settles on this bundle. */
export const HOSTED_TIMEOUT_MS = 1500;
/** Where a hosted copy announces itself: `window.__bwalletxConnect = { version, channel, api }`. */
export const HOSTED_GLOBAL = '__bwalletxConnect';
/** Set to `off` on `<html>` to keep this bundle on a page. */
export const HOSTED_ATTRIBUTE = 'data-bwalletx-hosted';

/** A release line that only takes compatible fixes: `v0.9` for 0.9.x, `v1` for every 1.x. */
export function channelOf(version: string): string {
  const [major = 0, minor = 0] = version.split('.').map((n) => parseInt(n, 10) || 0);
  return major >= 1 ? `v${major}` : `v0.${minor}`;
}

export const CHANNEL = channelOf(VERSION);

/** Order two x.y.z versions; a pre-release (0.9.7-canary.1) comes before its release. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core = '', pre] = v.split(/-(.*)/s, 2);
    return { nums: core.split('.').map((n) => parseInt(n, 10) || 0), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre < y.pre ? -1 : 1;
}

export interface HostedConnect {
  version: string;
  channel: string;
  api: Record<string, unknown>;
}

export interface ConnectConfig {
  /** false: always use this bundle. true: use the hosted copy even where the page or env opts out. */
  hosted?: boolean;
  /** Origin that serves the channel files. Default https://connect.bwalletx.com. */
  host?: string;
  /** Load the canary channel file (staging sites during a soak) instead of the release channel. */
  canary?: boolean;
  /** ms from injection before falling back to this bundle. Default 1500. */
  timeoutMs?: number;
  /**
   * While a request waits for a wallet on the same phone, "Open bWalletX" is shown until the answer comes. false: never;
   * a function: draw your own (open-prompt.ts). Default true. Can be set at any time.
   */
  openPrompt?: OpenPrompt;
}

type Lock = 'hosted' | 'bundled';

/** Page-wide, shared by every copy of this channel on the page (the CJS entries each carry their own module). */
interface PageState {
  load?: 'loading' | 'ready' | 'failed' | 'off';
  lock?: Lock;
  settled?: Promise<void>;
  /** Newest bundled (npm) copy on the page; an older hosted copy leaves the elements to it. */
  bundled?: string;
  config: ConnectConfig;
}

const KEY = Symbol.for(`bwalletx.connect.runtime.${CHANNEL}`);

function page(): PageState {
  const g = globalThis as unknown as Record<symbol, PageState | undefined>;
  return (g[KEY] ??= { config: {} });
}

declare const __BWALLETX_HOSTED_BUILD__: boolean | undefined;
/** True in the <script> build (tsup defines the flag; browser.ts also says so): its flows are its own. */
let selfHosted = typeof __BWALLETX_HOSTED_BUILD__ !== 'undefined' && __BWALLETX_HOSTED_BUILD__;

const inBrowser = () => typeof window !== 'undefined' && typeof document !== 'undefined';

function envOff(): boolean {
  try {
    // Written out in full so Next.js inlines the public one into client bundles.
    const v = process.env.NEXT_PUBLIC_BWALLETX_CONNECT_HOSTED ?? process.env.BWALLETX_CONNECT_HOSTED;
    return v === 'off' || v === 'false' || v === '0';
  } catch {
    return false; // no process in this bundle
  }
}

function optedOut(): boolean {
  const c = page().config.hosted;
  if (c !== undefined) return !c;
  if (inBrowser() && document.documentElement?.getAttribute(HOSTED_ATTRIBUTE) === 'off') return true;
  return envOff();
}

function hostedCopy(): HostedConnect | undefined {
  if (!inBrowser()) return undefined;
  const h = (window as unknown as Record<string, unknown>)[HOSTED_GLOBAL] as HostedConnect | undefined;
  return h && typeof h.version === 'string' && h.api && typeof h.api === 'object' ? h : undefined;
}

/** A hosted copy this bundle would hand its flows to: same channel, strictly newer. */
function eligible(h = hostedCopy()): h is HostedConnect {
  return !!h && h.channel === CHANNEL && compareVersions(h.version, VERSION) > 0;
}

const usable = () => !selfHosted && inBrowser() && !optedOut() && eligible();

/** Set before any flow runs, or keep the hosted copy out with `hosted: false`. Merges with earlier calls. */
export function configureConnect(c: ConnectConfig): void {
  const s = page();
  if (c.host !== undefined && !/^https:\/\/[^/]+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(c.host.replace(/\/+$/, ''))) {
    throw new TypeError(`configureConnect: host must be an https origin, got ${c.host}`);
  }
  s.config = { ...s.config, ...c };
  if (c.hosted === false && !s.lock) s.lock = 'bundled';
  if (c.hosted === true && s.load === 'off') s.load = undefined;
}

/** What was set for the page, for whichever copy runs. */
export const connectConfig = (): Readonly<ConnectConfig> => page().config;

/** Which copy this page runs. `using` is undefined until the first flow call decides. */
export function connectRuntime(): { version: string; channel: string; using?: Lock; hostedVersion?: string; load?: string } {
  const s = page();
  return { version: VERSION, channel: CHANNEL, using: s.lock, hostedVersion: hostedCopy()?.version, load: s.load };
}

/**
 * Start loading the hosted copy (once per page, no-op on a server, when opted out, or once the page has locked).
 * Called on import a tick later, so a top-level `configureConnect` still applies.
 */
export function startHosted(): void {
  if (selfHosted) return;
  const s = page();
  if (!s.bundled || compareVersions(VERSION, s.bundled) > 0) s.bundled = VERSION;
  if (s.load || s.lock) return;
  if (!inBrowser() || optedOut()) {
    s.load = 'off';
    return;
  }
  if (eligible()) {
    s.load = 'ready'; // the site's own <script> got here first
    return;
  }
  s.load = 'loading';
  let done!: () => void;
  s.settled = new Promise<void>((r) => (done = r));
  const host = (s.config.host ?? DEFAULT_HOST).replace(/\/+$/, '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = (ok: boolean) => {
    if (s.load !== 'loading') return;
    clearTimeout(timer);
    s.load = ok && eligible() ? 'ready' : 'failed';
    // Late, failed, older or other-channel: this bundle for the rest of the page.
    if (s.load === 'failed') s.lock ??= 'bundled';
    done();
  };
  try {
    const el = document.createElement('script');
    el.src = `${host}/${s.config.canary ? 'canary' : CHANNEL}/connect.js`;
    el.async = true;
    el.crossOrigin = 'anonymous';
    el.setAttribute('data-bwalletx-connect', CHANNEL);
    timer = setTimeout(() => settle(false), s.config.timeoutMs ?? HOSTED_TIMEOUT_MS);
    el.addEventListener('load', () => settle(true));
    el.addEventListener('error', () => settle(false)); // offline, DNS, 404, CSP
    (document.head ?? document.documentElement).appendChild(el);
  } catch {
    // A partial DOM (test stand-ins, stripped webviews) or a refused append: never leave callers waiting.
    settle(false);
  }
}

function lockNow(): Lock {
  const s = page();
  return (s.lock ??= usable() ? 'hosted' : 'bundled');
}

function hostedFn<F>(name: string): F | undefined {
  const f = hostedCopy()?.api[name];
  return typeof f === 'function' ? (f as F) : undefined;
}

/**
 * Route one flow entry point through the hosted copy.
 *   wait (default, async flows): if the page hasn't decided and the hosted script is still loading (≤ timeoutMs from
 *     import), wait for it, then lock. Once locked there is no extra tick, so a click keeps its user activation.
 *   now (sync flows): lock with what is here now.
 *   peek (prewarm): use the hosted copy if it would win, without locking the page.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function viaHosted<F extends (...args: any[]) => any>(name: string, bundled: F, how: 'wait' | 'now' | 'peek' = 'wait'): F {
  const pick = (lock: Lock): F => (lock === 'hosted' ? hostedFn<F>(name) ?? bundled : bundled);
  return function (this: unknown, ...args: Parameters<F>): ReturnType<F> {
    // The hosted copy always runs its own flow. The page's choice is for the npm builds to make: "hosted" means this copy
    // here, so following it from here would lead straight back to this function.
    if (selfHosted) return bundled.apply(this, args) as ReturnType<F>;
    const s = page();
    if (how === 'peek') return pick(s.lock ?? (usable() ? 'hosted' : 'bundled')).apply(this, args);
    if (how === 'wait' && !s.lock) {
      startHosted();
      if (s.load === 'loading' && s.settled) return s.settled.then(() => pick(lockNow()).apply(this, args)) as ReturnType<F>;
    }
    return pick(lockNow()).apply(this, args);
  } as F;
}

/** Run `fn` once the hosted script has arrived, failed or timed out (at once when nothing is loading). */
export function afterHostedSettles(fn: () => void): void {
  startHosted();
  const s = page();
  if (s.load === 'loading' && !s.lock && s.settled) void s.settled.then(fn);
  else fn();
}

/**
 * This bundle holds page state a hosted copy can't see (it registered the elements, or it took the wallet app's
 * return fragment off the URL), so it runs the page.
 */
export function keepBundled(): void {
  if (!selfHosted) page().lock ??= 'bundled';
}

/**
 * The hosted build announces itself (never over a newer copy) and says whether it should register the elements:
 * not when the page already settled on its bundle, a newer copy is here, or the bundle is as new or newer.
 */
export function registerHostedCopy(api: Record<string, unknown>): boolean {
  selfHosted = true;
  if (!inBrowser()) return false;
  const w = window as unknown as Record<string, unknown>;
  const cur = w[HOSTED_GLOBAL] as HostedConnect | undefined;
  const newest = !cur || compareVersions(VERSION, cur.version) > 0;
  if (newest) w[HOSTED_GLOBAL] = { version: VERSION, channel: CHANNEL, api } satisfies HostedConnect;
  const s = page();
  return newest && s.lock !== 'bundled' && (!s.bundled || compareVersions(VERSION, s.bundled) > 0);
}

/** Test hook: a fresh page. */
export function _resetHostedRuntime(): void {
  (globalThis as unknown as Record<symbol, unknown>)[KEY] = undefined;
  selfHosted = false;
  if (inBrowser()) delete (window as unknown as Record<string, unknown>)[HOSTED_GLOBAL];
}

// Begin on import, a tick later. Never on a server.
if (inBrowser()) setTimeout(startHosted, 0);
