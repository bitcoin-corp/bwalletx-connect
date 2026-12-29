/**
 * The real <script> builds in Chrome, on a page with `require-trusted-types-for 'script'`, no policy allowed at all
 * (`trusted-types 'none'`) and `default-src 'none'`.
 *
 *   pnpm build && CHROME=<path to Chrome> pnpm test:chrome
 *   OLD_BUILD=<folder>   that folder's bwalletx-connect.global.js and bwalletx-shell.global.js draw every screen too,
 *                        and each picture must be the same, byte for byte
 *                        (0.9.10 fails on the two sheets with other wallets folded: it never folded them)
 *   PICTURES=<folder>    keeps the pictures
 *
 * The relay is a local copy (test/fixtures/relay.mjs). Nothing reaches relay.bwallet.space.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrivateKey, ProtoWallet } from '@bsv/sdk';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'tsup';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WS from 'ws';
import type { SocketLike } from '../../src/pair';
import { createRelay } from '../fixtures/relay.mjs';
import { fakePhone } from '../phone';
import { parsePairUrl, relaySocketUrl, walletClaimFor } from '../../src/protocol';

const { CHROME, OLD_BUILD, PICTURES } = process.env;
const ORIGIN = 'https://site.example';
const RULES = [
  "default-src 'none'", "script-src 'self'", "style-src 'unsafe-inline'", "img-src 'self' data: https://bwalletx.com",
  "connect-src 'self' https://pay.bwallet.space wss://relay.bwallet.space", "frame-src 'self'", "base-uri 'none'", "form-action 'none'",
  "require-trusted-types-for 'script'", "trusted-types 'none'",
].join('; ');
const NASTY = '<img src=x onerror="window.__ran=1"><b>Not bold</b>"\'&amp;';
const DEVICES = {
  desk: { viewport: { width: 1000, height: 1000 } },
  firefox: { viewport: { width: 1000, height: 1000 }, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0' },
  phone: { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1' },
};
type Device = keyof typeof DEVICES;
/** Each screen in screens.ts: what must be readable on it, and on which device. */
const SCREENS: [name: string, words: string[], device?: Device][] = [
  ['sheet: no wallet here', ['Connect bWalletX', 'Web wallet', 'Browser extension']],
  ['sheet: the extension is here', ['bWalletX in this browser', 'Yours', 'until BRC-100']],
  ['sheet: no bWalletX, so other wallets are open', ['Other wallets', 'Yours']],
  ['sheet: other wallets folded', ['Other wallets']],
  ['sheet: other wallets folded, phone', ['Other wallets'], 'phone'],
  ['sheet: a nasty name', [NASTY]],
  ['sheet: the in-app wallet and a desktop one', ['Recommended', 'Desktop app']],
  ['sheet on Firefox', ['Not for Firefox yet'], 'firefox'],
  ['sheet on a phone', ['Open the bWalletX app', 'Get bWalletX'], 'phone'],
  ['picker', [NASTY, 'HandCash']],
  ['picker: nothing found', ['No wallet found']],
  ['QR', ['Scan with bWalletX']],
  ['QR with its code and a nasty title', [NASTY, '4821']],
  ['open the app', ['Open bWalletX', '4821'], 'phone'],
  ['open the app, connected', ['Open bWalletX to approve'], 'phone'],
  ['open the web wallet', ['Open web.bwalletx.com']],
  ['sign-in: sizes, looks and words', ['Play with bWalletX', 'a line of your own']],
  ['sign-in: waiting and trouble', [NASTY, 'Approve in bWalletX…', 'Retry']],
  ['sign-in: other wallets', ['Some features need bWalletX · Switch', 'Not you?', 'Other wallets']],
  ['sign-in: signed in', ['$alice', NASTY]],
  ['sign-in: the menu', [`Signed in as ${NASTY}`, 'Switch to bWalletX', 'Disconnect']],
  ['sign-in: no wallet found', ["bWalletX wasn't found in this browser. Get bWalletX or use the web wallet. Other wallets"]],
  ['sign-in: asked the extension', ['Approve in bWalletX…', 'Use another way']],
  ['wallet button: get', ['Get bWalletX']],
  ['wallet button: looking', ['Connect bWalletX']],
  ['wallet button: connect', ['Connect bWalletX'], 'phone'],
  ['wallet button: connected', [NASTY]],
  ['plain button', ['Sign in with bWalletX']],
  ['app shell', [NASTY.slice(0, 40), '<i>Market</i>', '<b>sub</b>']],
  ['app shell in the wallet, menu open', ['<u>Studio</u>', '← Back to bWalletX']],
];
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="#f5b800"/></svg>';
/** Notes every broken rule and every message this window hears. */
const WATCH = `window.__bad=[];window.__heard=[];addEventListener('securitypolicyviolation',(e)=>__bad.push(e.effectiveDirective+' '+(e.sample||e.blockedURI)));addEventListener('message',(e)=>__heard.push(e.data));`;
const dist = path.resolve(import.meta.dirname, '../../dist');
const builds = (dir: string) => ({
  '/connect.js': readFileSync(path.join(dir, 'bwalletx-connect.global.js'), 'utf8'),
  '/shell.js': readFileSync(path.join(dir, 'bwalletx-shell.global.js'), 'utf8'),
});
interface InPage {
  __bad: string[];
  __heard: { type?: string }[];
  __ran?: number;
  __link?: string;
  __paired: Promise<string>;
  __show(name: string): Promise<void>;
  __keys(method: string, args: unknown): Promise<unknown>;
  bWalletXConnect: typeof import('../../src/index');
  npm: typeof import('../../src/index');
}
declare const window: Window & InPage;

describe.skipIf(!CHROME)('on a page that allows no markup from strings', { timeout: 60_000 }, () => {
  let browser: Browser;
  let stop: ReturnType<typeof setTimeout>;
  let helpers: Record<string, string>;
  let port = 0;
  const tmp = mkdtempSync(path.join(tmpdir(), 'connect-tt-'));
  const http = createServer();
  const relay = createRelay({ server: http, stateFile: null, log: () => {} });

  beforeAll(async () => {
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    port = (http.address() as AddressInfo).port;
    writeFileSync(path.join(tmp, 'npm.ts'), `import * as npm from ${JSON.stringify(path.join(dist, 'index.js'))};\nObject.assign(window, { npm });\n`);
    await build({
      entry: { screens: path.join(import.meta.dirname, 'screens.ts'), npm: path.join(tmp, 'npm.ts') }, outDir: path.join(tmp, 'out'),
      format: ['iife'], platform: 'browser', target: 'es2022', noExternal: [/.*/], config: false, silent: true,
    });
    helpers = {
      '/watch.js': WATCH,
      '/screens.js': readFileSync(path.join(tmp, 'out/screens.global.js'), 'utf8'),
      '/npm.js': readFileSync(path.join(tmp, 'out/npm.global.js'), 'utf8'),
    };
    browser = await chromium.launch({ executablePath: CHROME, args: process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : [] });
    stop = setTimeout(() => void browser.close(), 270_000);
  }, 60_000);
  afterAll(async () => {
    clearTimeout(stop);
    await browser?.close();
    relay.close();
    http.closeAllConnections();
    http.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  /** A site with these scripts. rules: null is a site with no rules, as most are. */
  async function site(scripts: string[], o: { rules?: string | null; code?: Record<string, string>; device?: Device; body?: string; hosted?: boolean } = {}) {
    const rules = o.rules === undefined ? RULES : o.rules;
    const code: Record<string, string> = { ...helpers, ...(o.code ?? builds(dist)) };
    const errors: string[] = [];
    const asked: string[] = [];
    const context = await browser.newContext({ ...DEVICES[o.device ?? 'desk'], reducedMotion: 'reduce' });
    await context.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.hostname === 'bwalletx.com' || u.pathname === '/icon.svg') return route.fulfill({ contentType: 'image/svg+xml', body: ICON });
      if (u.origin !== ORIGIN) {
        asked.push(u.href);
        return route.abort();
      }
      if (u.pathname === '/session') return route.fulfill({ json: { identityKey: '02' + 'cd'.repeat(32), paymail: NASTY } });
      if (u.pathname in code) return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: code[u.pathname]! });
      if (u.pathname !== '/' && u.pathname !== '/frame') return route.fulfill({ status: 404, body: '' });
      const tags = ['/watch.js', ...scripts].map((s) => `<script src="${s}"></script>`).join('');
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: rules ? { 'content-security-policy': rules } : {},
        body: `<!doctype html><html lang="en"${o.hosted === false ? ' data-bwalletx-hosted="off"' : ''}><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:16px;background:#e7e5e4}#stage>*{margin:6px}</style>${tags}<body>${u.pathname === '/' ? (o.body ?? '<div id="stage"></div>') : ''}</body></html>`,
      });
    });
    await context.routeWebSocket(/.*/, (ws) => {
      const to = new URL(ws.url());
      const up = new WS(`ws://127.0.0.1:${port}${to.pathname}${to.search}`, { origin: ORIGIN });
      const waiting: (string | Buffer)[] = [];
      ws.onMessage((m) => (up.readyState === 1 ? up.send(m) : void waiting.push(m)));
      ws.onClose(() => up.close());
      up.on('open', () => waiting.splice(0).forEach((m) => up.send(m)));
      up.on('message', (m) => ws.send(m.toString()));
      up.on('close', () => void ws.close().catch(() => {}));
      up.on('error', () => {});
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/404|ERR_FAILED/.test(m.text())) errors.push(m.text());
    });
    await page.goto(`${ORIGIN}/`);
    const clean = async () => {
      expect(await page.evaluate(() => window.__bad), 'rules broken').toEqual([]);
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => window.__ran), 'a name ran as code').toBeUndefined();
    };
    return { page, context, errors, asked, clean };
  }
  async function draw(name: string, device: Device | undefined, o: { rules?: string | null; code?: Record<string, string> } = {}) {
    const s = await site(['/connect.js', '/shell.js', '/screens.js'], { ...o, device });
    await s.page.evaluate((n) => window.__show(n), name);
    await s.page.waitForTimeout(150);
    return { ...s, picture: await s.page.screenshot({ animations: 'disabled', caret: 'hide' }) };
  }
  /** Everything written on the page, shadow roots too. */
  const words = (page: Page) =>
    page.evaluate(() => {
      const all = (n: Node): string =>
        Array.from(n.childNodes, (x) => (x.nodeName === 'STYLE' ? '' : x.nodeType === 3 ? x.nodeValue : ((x as Element).shadowRoot ? all((x as Element).shadowRoot!) : '') + all(x))).join('');
      return all(document.body);
    });

  it('the rules are on: markup from a string is refused here', async () => {
    const { page, context } = await site([]);
    const said = await page.evaluate(() => {
      try {
        document.body.innerHTML = '<b>x</b>';
        return 'allowed';
      } catch (e) {
        return (e as Error).name;
      }
    });
    expect(said).toBe('TypeError');
    expect(await page.evaluate(() => window.__bad.length)).toBeGreaterThan(0);
    await context.close();
  });

  it.each(SCREENS)('%s', async (name, expected, device) => {
    const now = await draw(name, device);
    await now.clean();
    const text = await words(now.page);
    for (const w of expected) expect(text).toContain(w);
    await now.context.close();
    const file = name.replace(/\W+/g, '-');
    const keep = (picture: Buffer, as: string) => {
      if (!PICTURES) return;
      mkdirSync(PICTURES, { recursive: true });
      writeFileSync(path.join(PICTURES, `${file}.${as}.png`), picture);
    };
    keep(now.picture, 'new');
    if (!OLD_BUILD) return;
    const was = await draw(name, device, { rules: null, code: builds(OLD_BUILD) });
    keep(was.picture, 'old');
    await was.context.close();
    expect(now.picture.equals(was.picture), 'looks as it did').toBe(true);
  });

  it('"Other wallets" by keyboard: folded rows are skipped, Enter opens them, Enter folds them', async () => {
    const s = await draw('sheet: other wallets folded', 'desk');
    const link = s.page.getByRole('button', { name: 'Other wallets' });
    const yours = s.page.getByRole('button', { name: 'Yours' });
    const focused = () => s.page.evaluate(() => document.activeElement?.textContent);
    expect([await link.getAttribute('aria-expanded'), await yours.isVisible()]).toEqual(['false', false]);
    await link.focus();
    await s.page.keyboard.press('Tab');
    expect(await focused()).toBe('Cancel');
    await s.page.keyboard.press('Shift+Tab');
    await s.page.keyboard.press('Enter');
    expect([await link.getAttribute('aria-expanded'), await yours.isVisible(), await focused()]).toEqual(['true', true, 'Other wallets']);
    await s.page.keyboard.press('Tab');
    expect(await focused()).toContain('Yours');
    await s.page.keyboard.press('Shift+Tab');
    await s.page.keyboard.press('Enter');
    expect([await link.getAttribute('aria-expanded'), await yours.isVisible()]).toEqual(['false', false]);
    await s.clean();
    await s.context.close();
  });

  it('and on a site with no rules at all', async () => {
    for (const [name, , device] of SCREENS.filter(([n]) => ['QR', 'sheet: the extension is here', 'sign-in: signed in', 'app shell'].includes(n))) {
      const s = await draw(name, device, { rules: null });
      await s.clean();
      await s.context.close();
    }
  });

  it('connects with the extension; Disconnect on the button tells it, once', async () => {
    const s = await site(['/connect.js']);
    const keys = new ProtoWallet(PrivateKey.fromRandom()) as unknown as Record<string, (a: unknown) => Promise<unknown>>;
    await s.page.exposeFunction('__keys', (method: string, args: unknown) => (/uthenti/.test(method) ? { authenticated: true } : keys[method]!(args)));
    await s.page.evaluate(() => {
      const wallet = new Proxy({}, { get: (_t, m) => (typeof m !== 'string' || m === 'then' ? undefined : (a: unknown) => window.__keys(m, a ?? {})) });
      addEventListener('brc100:requestWallet', () => dispatchEvent(new CustomEvent('brc100:announceWallet', { detail: { info: { rdns: 'com.bwalletx.extension', name: 'bWalletX' }, wallet } })));
      const b = document.createElement('bwalletx-button');
      b.setAttribute('lookup-url', 'off');
      document.getElementById('stage')!.append(b);
    });
    const button = (state: string) => s.page.locator(`bwalletx-button[state=${state}]`);
    const told = () => s.page.evaluate(() => window.__heard.filter((m) => m?.type === 'bwallet:disconnect').length);
    await button('available').click();
    await button('connected').waitFor();
    expect(await told()).toBe(0);
    await button('connected').click();
    await button('available').waitFor();
    await s.page.waitForTimeout(50);
    expect(await told()).toBe(1);
    await s.clean();
    await s.context.close();
  });

  it('pairs by QR over the local relay; disconnect() forgets it', async () => {
    const s = await site(['/connect.js']);
    await s.page.evaluate(() => {
      const C = window.bWalletXConnect;
      const pairing = C.pairingModal({ mode: 'qr' });
      const show = pairing.onLink;
      pairing.onLink = (link) => {
        show(link);
        window.__link = link;
      };
      window.__paired = C.pairBwalletX(pairing).then(async (w) => (await w.getPublicKey({ identityKey: true })).publicKey);
    });
    await s.page.locator('.bwx-qr svg path').waitFor();
    const link = await s.page.evaluate(() => window.__link!);
    await s.page.waitForTimeout(400); // the relay turns a phone away until the page has opened its channel
    const root = PrivateKey.fromRandom();
    const l = parsePairUrl(link);
    const u = new URL(relaySocketUrl(l.r, l.c, 'wallet', undefined, await walletClaimFor(l.c, l.k)));
    const phone = fakePhone(link, () => new WS(`ws://127.0.0.1:${port}${u.pathname}${u.search}`) as unknown as SocketLike, root, { v2: true });
    expect(await s.page.evaluate(() => window.__paired)).toBe(root.toPublicKey().toString());
    const kept = () => s.page.evaluate(() => localStorage.getItem('bwalletx.connect.pairing.v1') !== null);
    expect(await kept()).toBe(true);
    await s.page.evaluate(() => window.bWalletXConnect.disconnect());
    expect(await kept()).toBe(false);
    phone.ws?.close();
    await s.clean();
    await s.context.close();
  });

  it('a manifest can’t run script or lead off the site, on a page with no rules: click and middle click', async () => {
    const s = await site(['/shell.js'], { rules: null });
    let opened = 0;
    s.context.on('page', () => void opened++);
    const bad = ['javascript:window.__ran=1', 'JaVaScRiPt:window.__ran=1', '  javascript:window.__ran=1', 'java\tscript:window.__ran=1', 'java\nscript:window.__ran=1', 'data:text/html,<script>opener.__ran=1</script>', 'blob:https://site.example/1', '//other.example'];
    await s.page.evaluate((bad) => {
      const slot = (path: string) => ({ path, enabled: true });
      const drawer = document.createElement('bwalletx-drawer') as HTMLElement & { manifest: unknown };
      const bar = document.createElement('bwalletx-bar') as typeof drawer;
      drawer.setAttribute('open', '');
      document.getElementById('stage')!.append(bar, drawer);
      const m = { version: 1, name: 'App', icon: bad[0], home: bad[0], slots: Object.fromEntries(['wallet', 'exchange', 'b', 'feed', 'chat'].map((id, i) => [id, slot(bad[i]!)])), drawer: [...bad.map((path, i) => ({ label: `Bad ${i}`, path, icon: path })), { label: 'Good', path: '/frame' }, { label: 'Turns bad', path: '/later' }] };
      drawer.manifest = bar.manifest = m;
      m.drawer.at(-1)!.path = bad[0]!; // after it was drawn
    }, bad);
    const links = s.page.locator('bwalletx-drawer a');
    expect(await links.allTextContents()).toEqual(['Good', 'Turns bad']);
    expect(await s.page.locator('bwalletx-bar button:not([disabled])').count()).toBe(0);
    await links.nth(0).click({ button: 'middle' });
    await links.nth(1).click({ button: 'middle' });
    await expect.poll(() => opened).toBe(2);
    // A middle click goes to the link's own address, so that is what must be good. (The new tab itself is out of this test's reach.)
    expect(await links.evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href))).toEqual([`${ORIGIN}/frame`, `${ORIGIN}/later`]);
    await links.nth(1).click();
    await s.page.waitForTimeout(150);
    expect([s.page.url(), await s.page.evaluate(() => window.__ran), s.asked]).toEqual([`${ORIGIN}/`, undefined, []]);
    await s.page.evaluate(() => document.querySelector('bwalletx-drawer')!.setAttribute('open', ''));
    await links.nth(0).click();
    await s.page.waitForURL(`${ORIGIN}/frame`);
    await s.context.close();
  });

  it('in a frame, disconnect() says nothing to the page around it', async () => {
    const s = await site(['/connect.js'], { body: '<iframe src="/frame"></iframe>' });
    const frame = s.page.frames().find((f) => f.url().endsWith('/frame'))!;
    await frame.waitForFunction(() => 'bWalletXConnect' in window);
    await frame.evaluate(() => window.bWalletXConnect.disconnect());
    await s.page.waitForTimeout(100);
    expect(await frame.evaluate(() => window.__heard)).toEqual([{ type: 'bwallet:disconnect' }]);
    expect(await s.page.evaluate(() => window.__heard)).toEqual([]);
    await s.context.close();
  });

  it.each([false, true])('the npm build, hosted: %s', async (hosted) => {
    const s = await site(['/npm.js'], { hosted });
    const using = await s.page.evaluate(async () => {
      await window.npm.discoverWallets();
      void window.npm.chooseWallet([]);
      return window.npm.connectRuntime().using;
    });
    expect(using).toBe('bundled');
    await s.page.locator('.bwx-ov h2').waitFor();
    // Adding a script from a URL needs a policy too. Left on, the browser refuses it once and the page's own copy runs.
    if (hosted) expect(await s.page.evaluate(() => window.__bad)).toEqual([expect.stringContaining('require-trusted-types-for')]);
    else await s.clean();
    expect(s.asked.filter((u) => u.includes('connect.bwalletx.com'))).toEqual([]);
    await s.context.close();
  });
});
