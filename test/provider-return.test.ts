// @vitest-environment happy-dom
import { createRequire } from 'node:module';
import { PrivateKey } from '@bsv/sdk';
import { StrictMode, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineBwalletxSignin } from '../src/element';
import { pairBwalletX, restorePairing, _resetResume } from '../src/pair';
import { BwalletXProvider, useBwalletX, type BwalletXContextValue } from '../src/react';
import { FakeRelay } from './fake-relay';
import { fakePhone } from './phone';

// react-dom comes with next (a dev dependency here).
const from = createRequire(createRequire(import.meta.url).resolve('next/package.json'));
const { createRoot } = from('react-dom/client') as { createRoot(el: Element): { render(x: unknown): void; unmount(): void } };

const ORIGIN = 'https://example.com';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => unknown, ms = 4000) => {
  for (const end = Date.now() + ms; !ok(); await wait(5)) if (Date.now() > end) throw new Error('timed out waiting');
};

let relay: FakeRelay;
let posts: string[];
let verifying: Promise<void> | null;
const roots: { unmount(): void }[] = [];
beforeEach(() => {
  _resetResume();
  localStorage.clear();
  relay = new FakeRelay(ORIGIN);
  posts = [];
  verifying = null;
  vi.stubGlobal('WebSocket', function (url: string) { return relay.socket(url); });
  vi.stubGlobal('fetch', async (url: string) => {
    posts.push(url);
    if (url === '/verify' && verifying) await verifying;
    return new Response(JSON.stringify({ handle: 'ann', ...(url === '/session' && { identityKey: `02${'ab'.repeat(32)}` }) }), { headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  roots.splice(0).forEach((r) => r.unmount());
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

/** The provider on a page, in development mode, where every effect runs twice. */
const page = (more: { sessionUrl?: string } = {}) => {
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  roots.push(root);
  const seen: { now: BwalletXContextValue } = { now: null! };
  const See = () => ((seen.now = useBwalletX()), null);
  root.render(createElement(StrictMode, null, createElement(BwalletXProvider, { verifyUrl: '/verify', challengeUrl: '/challenge', logoutUrl: '/logout', autoConnect: false, ...more }, createElement(See))));
  return { seen, root };
};
/** The wallet has come back to this new tab. */
const returned = async () => {
  let phone!: ReturnType<typeof fakePhone>;
  const root = PrivateKey.fromRandom();
  void pairBwalletX({
    origin: ORIGIN, returnTo: `${ORIGIN}/`, storage: null, socket: relay.socket, readHash: () => '', replaceUrl: () => {}, onCode: () => {},
    login: { nonce: 'nonce-1234567890', expiresAt: Date.now() + 60_000 },
    onLink: (l) => (phone = fakePhone(l, relay.socket, root, { fold: true, v2: true })),
  }).catch(() => {});
  await until(() => phone?.returnTo);
  location.hash = phone.returnTo!.split('#')[1]!;
  window.dispatchEvent(new Event('hashchange'));
  _forgetWaiting();
  return { phone, root, key: root.toPublicKey().toString() };
};
/** The tab that started it is another one; here both are in one process. */
const shared = () => (globalThis as unknown as Record<symbol, { waiting: Set<string>; back: unknown }>)[Symbol.for('bwalletx.connect.return.v1')]!;
const _forgetWaiting = () => shared().waiting.clear();

const KEY = 'bwalletx.connect.pairing.v1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? 'null') as { c: string } | null;
/** A pairing from before this page was loaded. */
const paired = async () => {
  await pairBwalletX({ origin: ORIGIN, socket: relay.socket, onCode: () => {}, onLink: (l) => void fakePhone(l, relay.socket, PrivateKey.fromRandom(), { v2: true }) });
  _resetResume();
};
/** Another tab pairs again: this page only sees what is in the browser's storage. */
let second: ReturnType<typeof fakePhone>;
const inAnotherTab = async (root = PrivateKey.fromRandom()) => {
  await wait(5);
  const m = new Map<string, string>();
  const w = await pairBwalletX({
    origin: ORIGIN, socket: relay.socket, onCode: () => {}, onLink: (l) => (second = fakePhone(l, relay.socket, root, { v2: true })),
    storage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) },
  });
  await w.getPublicKey({ identityKey: true });
  localStorage.setItem(KEY, m.get(KEY)!);
  return stored();
};

describe('BwalletXProvider, when the wallet comes back', () => {
  it('connected and signed in, and the sign-in is posted once', async () => {
    const { key, phone } = await returned();
    const { seen } = page();
    await until(() => seen.now?.signedIn);
    expect(seen.now).toMatchObject({ status: 'connected', identityKey: key, handle: 'ann', walletId: 'bwalletx-pairing' });
    expect(posts.filter((p) => p === '/verify')).toHaveLength(1);
    expect(phone.requests).toEqual([]);
  });

  it('signed out: a provider that mounts again doesn’t bring them back, and the pairing is gone', async () => {
    await returned();
    const first = page();
    await until(() => first.seen.now?.signedIn);
    const wallet = first.seen.now.wallet!;
    await first.seen.now.disconnect();
    await until(() => first.seen.now.status === 'idle');
    first.root.unmount();
    roots.length = 0;
    const again = page();
    await wait(80);
    expect(again.seen.now).toMatchObject({ status: 'idle', signedIn: false, identityKey: null, wallet: null });
    expect(posts.filter((p) => p === '/verify')).toHaveLength(1);
    expect(Object.keys(localStorage)).toEqual(['bwx:identityKey']); // who it was last time: a hint, not a sign-in
    await expect(wallet.createAction({ description: 'x' })).rejects.toThrow('This pairing was removed');
  });

  it('signed out while the sign-in is on its way: they stay out, and the session it makes is ended', async () => {
    await returned();
    let through = () => {};
    verifying = new Promise((r) => (through = r));
    const { seen } = page();
    await until(() => posts.includes('/verify'));
    await seen.now.disconnect();
    through();
    await until(() => posts.filter((p) => p === '/logout').length === 2);
    await wait(50);
    expect(posts.lastIndexOf('/logout')).toBeGreaterThan(posts.indexOf('/verify'));
    expect(seen.now).toMatchObject({ signedIn: false, identityKey: null, wallet: null });
  });

  it('…and the pairing is gone at once, and the wallet is told', async () => {
    const { phone } = await returned();
    let through = () => {};
    verifying = new Promise((r) => (through = r));
    const { seen } = page();
    await until(() => posts.includes('/verify'));
    expect(stored()).toBeTruthy();
    expect(seen.now.walletId).toBeNull(); // nothing on screen says yet that there is one
    await seen.now.disconnect();
    expect(stored()).toBeNull();
    expect(await restorePairing()).toBeNull();
    await until(() => phone.closed);
    through();
    await wait(50);
    expect(stored()).toBeNull();
  });

  it('signed out before the pairing is even finished: it is never stored, and the wallet is told', async () => {
    const { phone } = await returned();
    // The wallet's word is still on its way.
    const send = phone.ws!.send.bind(phone.ws!);
    const held: string[] = [];
    phone.ws!.send = (d: string) => void held.push(d);
    const { seen } = page();
    await until(() => held.length);
    await seen.now.disconnect();
    phone.ws!.send = send;
    held.forEach(send);
    await until(() => phone.closed);
    expect(stored()).toBeNull();
    expect(posts).not.toContain('/verify');
  });

  it('loaded again, so only the session says who it is: Disconnect ends the pairing as well', async () => {
    await paired();
    const { seen } = page({ sessionUrl: '/session' });
    await until(() => seen.now?.signedIn);
    expect(seen.now.wallet).toBeNull();
    await seen.now.disconnect();
    expect(stored()).toBeNull();
  });

  it('a newer pairing, made in another tab, stays when the older tab disconnects', async () => {
    await returned();
    const { seen } = page();
    await until(() => seen.now?.signedIn);
    const newer = await inAnotherTab();
    await seen.now.disconnect();
    expect(stored()).toEqual(newer);
  });
});

const heard = () => window.dispatchEvent(Object.assign(new Event('storage'), { key: KEY }));
describe('another wallet is connected in another tab', () => {
  for (const [how, tell] of [['the page hears of it', true], ['the page only finds out when it asks its wallet for something', false]] as const)
    it(`${how}: it doesn’t go on showing the first account, and nothing is asked of the second wallet`, async () => {
      const { phone, key } = await returned();
      const { seen } = page({ sessionUrl: '/session' });
      await until(() => seen.now?.signedIn && seen.now.wallet);
      expect(seen.now.identityKey).toBe(key);
      const wallet = seen.now.wallet!;
      const newer = await inAnotherTab();
      const [asked, sent] = [second.requests.length, posts.length];
      if (tell) heard();
      else await expect(wallet.createAction({ description: 'x' })).rejects.toMatchObject({ code: 'ANOTHER_WALLET' });
      await until(() => seen.now.status === 'idle');
      expect(seen.now).toMatchObject({ signedIn: false, identityKey: null, wallet: null });
      await expect((async () => seen.now.pay({ to: 'a@example.com', sats: 1 }))()).rejects.toThrow('Connect a wallet first');
      await expect(wallet.createAction({ description: 'x' })).rejects.toMatchObject({ code: 'ANOTHER_WALLET' });
      window.dispatchEvent(new Event('pageshow')); // back on this tab: it isn't quietly somebody else either
      await wait(80);
      expect(seen.now.status).toBe('idle');
      expect(second.requests).toHaveLength(asked);
      expect(phone.spends).toEqual([]);
      expect(posts.slice(sent)).toEqual([]); // the site's session is the other tab's
      await seen.now.disconnect();
      expect(stored()).toEqual(newer);
    });

  it('the same wallet: still connected, and Disconnect ends it', async () => {
    const { root } = await returned();
    const { seen } = page();
    await until(() => seen.now?.signedIn);
    const newer = await inAnotherTab(root);
    heard();
    await wait(50);
    expect(seen.now).toMatchObject({ status: 'connected', signedIn: true });
    expect(stored()!.c).toBe(newer!.c);
    await seen.now.disconnect();
    expect(stored()).toBeNull();
  });

  it('…and what is paid goes over the newer pairing', async () => {
    const { root } = await returned();
    const { seen } = page();
    await until(() => seen.now?.signedIn);
    await inAnotherTab(root);
    await expect(seen.now.wallet!.createAction({ description: 'x' })).resolves.toBeTruthy();
    expect(second.spends).toEqual(['x']);
    expect(seen.now.signedIn).toBe(true);
  });
});

describe('<bwalletx-signin>', () => {
  const element = (attrs: Record<string, string>) => {
    defineBwalletxSignin();
    const el = document.createElement('bwalletx-signin') as HTMLElement & { signOut(): Promise<void>; state: string };
    for (const [k, v] of Object.entries({ 'verify-url': '/verify', 'challenge-url': '/challenge', 'logout-url': '/logout', 'lookup-url': 'off', ...attrs })) el.setAttribute(k, v);
    document.body.append(el);
    return el;
  };

  it('Disconnect after the wallet came back: nothing is left to restore, and the wallet is told', async () => {
    const { phone } = await returned();
    const el = element({});
    await until(() => el.state === 'signed-in');
    expect(stored()).toBeTruthy();
    await el.signOut();
    expect(await restorePairing()).toBeNull();
    await until(() => phone.closed);
  });

  it('…also when the page was loaded again since', async () => {
    await paired();
    const el = element({ 'session-url': '/session' });
    await until(() => el.state === 'signed-in');
    await el.signOut();
    expect(await restorePairing()).toBeNull();
  });

  it('another wallet is connected in another tab: signed out here, and only here', async () => {
    const { key } = await returned();
    const el = element({ 'session-url': '/session' });
    await until(() => el.state === 'signed-in');
    expect((el as unknown as { account: { identityKey: string } }).account.identityKey).toBe(key);
    const newer = await inAnotherTab();
    const [asked, sent] = [second.requests.length, posts.length];
    let told = 0;
    el.addEventListener('bwalletx-signed-out', () => told++);
    heard();
    await until(() => el.state === 'signed-out');
    window.dispatchEvent(new Event('pageshow'));
    await wait(80);
    expect([el.state, told, posts.slice(sent)]).toEqual(['signed-out', 1, []]);
    expect(second.requests).toHaveLength(asked);
    expect(stored()).toEqual(newer);
  });

  it('…the same wallet: still signed in', async () => {
    const { root } = await returned();
    const el = element({});
    await until(() => el.state === 'signed-in');
    await inAnotherTab(root);
    heard();
    await wait(50);
    expect(el.state).toBe('signed-in');
    await el.signOut();
    expect(stored()).toBeNull();
  });

  it('a newer pairing, made in another tab, stays', async () => {
    await paired();
    const el = element({ 'session-url': '/session' });
    await until(() => el.state === 'signed-in');
    const newer = await inAnotherTab();
    await el.signOut();
    expect(stored()).toEqual(newer);
  });
});
