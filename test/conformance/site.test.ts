import { readFileSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { announceExtension, extensionWallet, pairLinkOf, refused, walletFor } from './wallet';

// Run with: pnpm test:site <site.json>. See README.md in this folder.
interface Site {
  url: string;
  connect: string;
  connected: string;
  disconnect?: string;
  ask?: string;
  request?: string;
  requested?: string;
  local?: string;
  getUrl?: string;
  extensionUrl?: string;
}
const file = process.env.SITE;
const site: Site = file ? JSON.parse(readFileSync(file, 'utf8')) : { url: '', connect: '', connected: '' };

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const WAIT = 15_000;
const LIMIT = 285_000; // the whole run

const canAsk = !!(site.ask || (site.request && site.requested));
describe.skipIf(!file)(`connecting to ${site.url}${site.local ? ` (NOT the live site: the copy at ${site.local})` : ''}`, { timeout: 45_000 }, () => {
  let browser: Browser;
  let context: BrowserContext | undefined;
  let stop: ReturnType<typeof setTimeout>;
  const wallets: { close(): void }[] = [];

  beforeAll(async () => {
    const mac = process.platform === 'darwin';
    browser = await chromium.launch({ executablePath: process.env.CHROME, args: mac ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : [] });
    stop = setTimeout(() => void browser.close(), LIMIT);
  });
  afterEach(async () => {
    wallets.splice(0).forEach((w) => w.close());
    await context?.close().catch(() => {});
    context = undefined;
    expect(refused.splice(0).filter((a) => /action|output|certificate/i.test(a)), 'the site asked for a payment, or something as serious').toEqual([]);
  });
  afterAll(async () => {
    clearTimeout(stop);
    await browser?.close();
  });

  const device = async (userAgent?: string) => {
    context = await browser.newContext(userAgent ? { userAgent, viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true } : { viewport: { width: 1200, height: 800 } });
    context.setDefaultTimeout(WAIT);
    // "Copy link" is how a test reads the QR.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void ((window as unknown as { __copied: string }).__copied = t) } });
    });
    // A copy that isn't published yet, shown under the site's own address (the wallet only returns to https).
    if (site.local) {
      const { origin } = new URL(site.url);
      await context.route(`${origin}/**`, async (route) => route.fulfill({ response: await route.fetch({ url: route.request().url().replace(origin, site.local!) }) }));
    }
    return context;
  };
  const open = async (url = site.url) => {
    const page = await context!.newPage();
    page.on('dialog', (d) => void d.accept().catch(() => {}));
    await page.goto(url);
    return page;
  };
  /** In whichever frame it is. */
  const find = async (page: Page, selector: string): Promise<Locator> => {
    const end = Date.now() + WAIT;
    while (Date.now() < end) {
      for (const frame of page.frames()) {
        const found = frame.locator(selector).first();
        if (await found.isVisible().catch(() => false)) return found;
      }
      await page.waitForTimeout(100);
    }
    throw new Error(`Not on the page after ${WAIT / 1000} s: ${selector}`);
  };
  const press = async (page: Page, selector: string) => (await find(page, selector)).click();
  const connected = (page: Page) => find(page, site.connected);
  /** The Connect sheet, then one of its rows. */
  const choose = async (page: Page, way: string) => {
    await press(page, site.connect);
    await press(page, `[data-way="${way}"]`);
  };
  const linkOf = async (page: Page, name: RegExp) => {
    const end = Date.now() + WAIT;
    while (Date.now() < end) {
      for (const frame of page.frames()) {
        const a = frame.locator('.bwx-box a.bwx-primary', { hasText: name });
        if (await a.isVisible().catch(() => false)) return { href: (await a.getAttribute('href'))!, frame };
      }
      await page.waitForTimeout(100);
    }
    throw new Error(`No link ${name} on the pairing card`);
  };
  /** Make the site ask its wallet for something free. Resolves when the page has the answer. */
  const ask = async (page: Page) => {
    if (!site.ask) {
      await press(page, site.request!);
      return find(page, site.requested!);
    }
    await connected(page);
    for (const frame of page.frames()) if (await frame.locator(site.connected).first().isVisible().catch(() => false)) return frame.evaluate(site.ask);
  };
  /** Not what the page says, but whether this wallet is reached. */
  const reaches = async (page: Page, w: Awaited<ReturnType<typeof walletFor>>) => {
    const before = w.phone.requests.length;
    await ask(page);
    await expect.poll(() => w.phone.requests.length, { timeout: WAIT, message: 'the wallet was asked' }).toBeGreaterThan(before);
  };
  const cards = async (page: Page) => (await Promise.all(page.frames().map((f) => f.locator('.bwx-ov').count()))).reduce((a, b) => a + b, 0);
  const wallet = async (link: string, opts?: { manual?: boolean }) => {
    const w = await walletFor(link, opts);
    wallets.push(w);
    return w;
  };
  const returned = async (w: Awaited<ReturnType<typeof wallet>>) => {
    await expect.poll(() => w.phone.returnTo, { timeout: WAIT, message: 'the wallet has somewhere to send the person back to' }).toBeTruthy();
    return w.phone.returnTo!;
  };
  const onPhone = async () => {
    await device(IPHONE);
    const first = await open();
    await choose(first, 'app');
    const { href, frame } = await linkOf(first, /Open bWallet/);
    return { first, href, frame };
  };
  const connectedPhone = async () => {
    const { first, href } = await onPhone();
    const w = await wallet(href);
    const back = await open(await returned(w));
    await connected(back);
    return { first, back, w };
  };

  it('iPhone: the link to the app is in the page itself, and asks to come back', async () => {
    const { first, href, frame } = await onPhone();
    expect(frame === first.mainFrame(), 'phones only open an app from a link in the page itself, not in a frame').toBe(true);
    const url = new URL(href);
    expect(url.origin + url.pathname).toBe('https://www.bwallet.space/pair');
    expect(url.searchParams.get('ret')).toBe(`${new URL(site.url).origin}/`);
    expect(url.searchParams.get('rid')).toBeTruthy();
  });

  it('Android: the link opens the app, with the web page to fall back on', async () => {
    await device(ANDROID);
    const page = await open();
    await choose(page, 'app');
    const { href, frame } = await linkOf(page, /Open bWallet/);
    expect(frame === page.mainFrame()).toBe(true);
    expect(href).toMatch(/^intent:\/\/pair\?.*scheme=bwalletx;S\.browser_fallback_url=https/);
  });

  it('iPhone: one approval, and the new tab says connected, also after a reload, and so does the first tab', async () => {
    const { first, back, w } = await connectedPhone();
    expect(w.phone.requests, 'nothing more is asked of a wallet that is now in the background').toEqual([]);
    expect(new URL(back.url()).hash, 'the return is gone from the address').toBe('');
    await back.reload();
    await connected(back);
    await first.reload();
    await connected(first);
  });

  it.skipIf(!site.disconnect)('disconnects, and stays disconnected after a reload', async () => {
    const { back } = await connectedPhone();
    await press(back, site.disconnect!);
    await find(back, site.connect);
    await back.reload();
    await find(back, site.connect);
  });

  it.skipIf(!canAsk)('the wallet really answers: after the return, after a reload, and in both tabs', async () => {
    const { first, back, w } = await connectedPhone();
    const step = async (where: string, page: Page) => {
      let timer: ReturnType<typeof setTimeout>;
      const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error(`No answer from the wallet ${where}`)), WAIT)));
      await Promise.race([reaches(page, w), late]).finally(() => clearTimeout(timer));
    };
    await step('after the return', back);
    await back.reload();
    await connected(back);
    await step('after a reload', back);
    await first.reload();
    await connected(first);
    await step('in the first tab, with both open', first);
    await step('in the second tab, with both open', back);
  });

  it.skipIf(!canAsk)('a request made while the wallet is asleep offers the way to it, and is answered when it wakes', async () => {
    const { back, w } = await connectedPhone();
    w.sleep();
    const answer = reaches(back, w);
    answer.catch(() => {});
    await find(back, 'a[href^="bwalletx:"]');
    await w.wake();
    await answer;
  });

  it('computer: connects by QR', async () => {
    await device();
    const page = await open();
    await choose(page, 'phone');
    await find(page, '.bwx-qr svg');
    await press(page, '.bwx-box button:has-text("Copy link")');
    let link = '';
    for (const frame of page.frames()) link ||= await frame.evaluate(() => (window as unknown as { __copied?: string }).__copied ?? '').catch(() => '');
    await wallet(link);
    await connected(page);
  });

  it('computer: connects with the web wallet', async () => {
    await device();
    const page = await open();
    await choose(page, 'web');
    const { href } = await linkOf(page, /web\.bwalletx\.com/);
    expect(new URL(href).origin).toBe('https://web.bwalletx.com');
    await wallet(pairLinkOf(href));
    await connected(page);
  });

  const withExtension = async (ready?: Promise<void>) => {
    await device();
    await context!.exposeFunction('__conformanceWallet', extensionWallet(ready));
    await context!.addInitScript(announceExtension);
    const page = await open();
    await press(page, site.connect);
    // Some sites go straight to the extension, some show the sheet first.
    const row = find(page, '[data-way="extension"]').then((r) => r.click());
    await Promise.race([row, connected(page)]).catch(() => {});
    row.catch(() => {});
    return page;
  };
  it('computer: connects with the extension', async () => {
    await connected(await withExtension());
  });
  it('computer: waits for a locked extension', async () => {
    let unlock!: () => void;
    const page = await withExtension(new Promise((r) => (unlock = r)));
    await page.waitForTimeout(2000);
    for (const frame of page.frames()) expect(await frame.locator(site.connected).count(), 'connected to a locked wallet').toBe(0);
    unlock();
    await connected(page);
  });

  for (const [where, ua, id, to] of [
    ['iPhone: "Get bWalletX"', IPHONE, 'get-bwalletx', site.getUrl ?? 'https://bwalletx.com/get'],
    ['computer: "Browser extension"', undefined, 'get-extension', site.extensionUrl ?? 'https://bwalletx.com/extension'],
  ] as const) {
    it(`${where} opens ${to} when there is none`, async () => {
      await device(ua);
      const page = await open();
      await press(page, site.connect);
      const asked = context!.waitForEvent('request', { predicate: (r) => r.isNavigationRequest() && new URL(r.url()).origin !== new URL(site.url).origin, timeout: 6000 });
      asked.catch(() => {});
      await press(page, `a[data-wallet="${id}"]`);
      const request = await asked;
      expect(request.url()).toBe(to);
      expect((await request.response())?.status(), 'the page is there').toBeLessThan(400);
    });
  }

  it('a wallet that says no leaves a page that can try again', async () => {
    await device();
    const page = await open();
    await choose(page, 'web');
    const no = await wallet(pairLinkOf((await linkOf(page, /web\.bwalletx\.com/)).href), { manual: true });
    await expect.poll(() => !!no.phone.sealer, { timeout: WAIT }).toBe(true);
    await no.decline();
    await expect.poll(() => cards(page), { timeout: WAIT, message: 'the card closes' }).toBe(0);
    await choose(page, 'web');
    await wallet(pairLinkOf((await linkOf(page, /web\.bwalletx\.com/)).href));
    await connected(page);
  });

  it('an expired link closes its card, and a new link works', async () => {
    await device();
    const page = await context!.newPage();
    await page.clock.install();
    await page.goto(site.url);
    await choose(page, 'web');
    const old = (await linkOf(page, /web\.bwalletx\.com/)).href;
    await page.clock.fastForward('02:05');
    await expect.poll(() => cards(page), { timeout: WAIT, message: 'the card closes' }).toBe(0);
    await choose(page, 'web');
    const { href } = await linkOf(page, /web\.bwalletx\.com/);
    expect(href).not.toBe(old);
    await wallet(pairLinkOf(href));
    await connected(page);
  });

  it('a second tab of the site says connected too', async () => {
    await connectedPhone();
    await connected(await open());
  });
});
