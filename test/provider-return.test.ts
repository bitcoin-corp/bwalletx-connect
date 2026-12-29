// @vitest-environment happy-dom
// @vitest-environment-options {"happyDOM":{"url":"https://example.com/"},"url":"https://example.com/"}
import { createRequire } from 'node:module';
import { PrivateKey, ProtoWallet } from '@bsv/sdk';
import { StrictMode, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineBwalletxSignin } from '../src/element';
import { READ_AGAIN_MS } from '../src/after-return';
import { pairBwalletX, restorePairing, _resetResume } from '../src/pair';
import { createChallenge, memoryStore } from '../src/server';
import { BwalletXProvider, useBwalletX, type BwalletXContextValue, type BwalletXProviderProps } from '../src/react';
import { pay as paySats } from '../src/pay';
import { notedAccount } from '../src/same-account';
import { _resetBwalletxButtons, defineBwalletxButton } from '../src/wallet-button';
import { brc100Option, pairingOption } from '../src/wallets';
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
/** Who the site's session says is here, at each reading: the last one stays. */
let session: (string | null)[];
let reading: Promise<void> | null;
READ_AGAIN_MS.splice(0, READ_AGAIN_MS.length, 10, 20, 30, 40, 50);
const roots: { unmount(): void }[] = [];
beforeEach(() => {
  _resetResume();
  localStorage.clear();
  relay = new FakeRelay(ORIGIN);
  posts = [];
  verifying = reading = null;
  session = [`02${'ab'.repeat(32)}`];
  vi.stubGlobal('WebSocket', function (url: string) { return relay.socket(url); });
  vi.stubGlobal('fetch', async (url: string) => {
    posts.push(url);
    if (url === '/verify' && verifying) await verifying;
    if (url === '/session' && reading) await reading;
    if (url === '/challenge') return new Response(JSON.stringify(await createChallenge({ origin: location.origin, store: memoryStore({ quiet: true }) })), { headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ handle: 'ann', ...(url === '/session' && { identityKey: session.length > 1 ? session.shift() : session[0] }) }), { headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  roots.splice(0).forEach((r) => r.unmount());
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

/** The provider on a page, in development mode, where every effect runs twice. */
const page = (more: Partial<BwalletXProviderProps> = {}) => {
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
const returned = async (fold = true) => {
  let phone!: ReturnType<typeof fakePhone>;
  const root = PrivateKey.fromRandom();
  void pairBwalletX({
    origin: ORIGIN, returnTo: `${ORIGIN}/`, storage: null, socket: relay.socket, readHash: () => '', replaceUrl: () => {}, onCode: () => {}, ...(!fold && { onWake: () => () => {} }),
    login: { nonce: 'nonce-1234567890', expiresAt: Date.now() + 60_000 },
    onLink: (l) => (phone = fakePhone(l, relay.socket, root, { fold, v2: true, manual: !fold })),
  }).catch(() => {});
  if (!fold) {
    // The first tab is asleep: nothing on the way says whose wallet it is.
    await until(() => phone?.sealer);
    relay.kill([...relay.channels.keys()][0]!, 'site');
    await phone.connect();
  }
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

describe('a sign-in started here, and finished in another tab', () => {
  const key = (c: string) => `02${c.repeat(64)}`;
  const [A, B] = [key('a'), key('b')];
  const paidBy: string[] = [];
  beforeEach(() => void (paidBy.length = 0));
  const hc = { id: 'hc', name: 'A', kind: 'handcash', isBwalletX: false, connect: async () => ({ wallet: null, payer: { pay: async () => (paidBy.push('A'), { txid: '00'.repeat(32) }) }, identityKey: A, optionId: 'hc', kind: 'handcash' }) };
  /** Connected as A with a wallet that isn't a pairing. Then bWalletX, whose answer goes to another tab. */
  const away = async (more: Partial<BwalletXProviderProps> = {}) => {
    const { seen } = page({
      sessionUrl: '/session', pairing: false, rememberChoice: false, ...more,
      extraWallets: [
        hc,
        { id: 'bwalletx-pairing', name: 'bWalletX', kind: 'pairing', isBwalletX: true, connect: async () => { throw Object.assign(new Error('Signed in from another tab.'), { code: 'RETURNED_IN_ANOTHER_TAB' }); } },
      ] as never,
    });
    await until(() => seen.now?.status === 'connected' || seen.now?.status === 'idle');
    await seen.now.connect({ walletId: 'hc' });
    await until(() => seen.now.identityKey === A && seen.now.walletId === 'hc');
    return { seen, go: () => seen.now.connect({ walletId: 'bwalletx-pairing' }) };
  };
  const pay = (seen: { now: BwalletXContextValue }) => (async () => seen.now.pay({ to: '1BoatSLRHtKNngkdXEeobR76b53LETtpyT', sats: 1000 }))();

  /** While connecting here, `there` happens in another tab. */
  const returns = (there: () => Promise<unknown>) =>
    ({ extraWallets: [{ id: 'bwalletx-pairing', name: 'bWalletX', kind: 'pairing', isBwalletX: true, connect: async () => { await there(); throw Object.assign(new Error('x'), { code: 'RETURNED_IN_ANOTHER_TAB' }); } }] as never, sessionUrl: '/session', pairing: false });

  it('the new account is shown, and nothing is paid from the wallet that was here before', async () => {
    session = [A];
    const { seen, go } = await away();
    session = [B];
    await go();
    await until(() => seen.now.identityKey === B);
    expect(seen.now).toMatchObject({ signedIn: true, wallet: null, walletId: null });
    await expect(pay(seen)).rejects.toThrow('Connect a wallet first');
    expect(paidBy).toEqual([]);
  });

  it('a remembered wallet is only picked up again for the account that signed in with it', async () => {
    const paid: string[] = [];
    const announce = () => window.dispatchEvent(Object.assign(new Event('brc100:announceWallet'), { detail: { info: { rdns: 'io.yours', name: 'Yours' }, wallet: { createAction: async () => (paid.push('A'), { txid: '00'.repeat(32) }) } } }));
    window.addEventListener('brc100:requestWallet', announce);
    try {
      localStorage.setItem('bwx:wallet', JSON.stringify({ type: 'io.yours', substrate: 'injected', v: 1 }));
      localStorage.setItem('bwx:wallet-key', JSON.stringify({ type: 'io.yours', substrate: 'injected', key: A }));
      session = [A];
      const { seen } = page({ ...returns(async () => void (session = [B])), autoConnect: true, discoverMs: 10 });
      await until(() => seen.now?.walletId === 'io.yours'); // theirs: picked up without asking
      expect(seen.now.identityKey).toBe(A);
      await seen.now.connect({ walletId: 'bwalletx-pairing' });
      await until(() => seen.now.identityKey === B);
      await wait(150);
      expect(seen.now).toMatchObject({ identityKey: B, wallet: null, walletId: null });
      await expect(pay(seen)).rejects.toThrow('Connect a wallet first');
      // …nor when it isn't known who signed in with it.
      localStorage.removeItem('bwx:wallet-key');
      const later = page({ sessionUrl: '/session', autoConnect: true, discoverMs: 10 });
      await until(() => later.seen.now?.identityKey === B);
      await wait(150);
      expect(later.seen.now.walletId).toBeNull();
      expect(paid).toEqual([]);
    } finally {
      window.removeEventListener('brc100:requestWallet', announce);
    }
  });

  it('a wallet of another kind is connected while the session is being read: the account stays the one that pays', async () => {
    session = [B];
    let read = () => {};
    reading = new Promise((r) => (read = r));
    const { seen } = page({ ...returns(async () => {}), extraWallets: [hc] as never });
    await until(() => seen.now?.status === 'restoring');
    await seen.now.connect({ walletId: 'hc' });
    await until(() => seen.now.walletId === 'hc');
    read();
    await wait(50);
    expect(seen.now).toMatchObject({ status: 'connected', identityKey: A, walletId: 'hc' });
    await pay(seen).catch(() => {});
    expect(new Set(paidBy)).toEqual(new Set(['A']));
  });

  it('…without a session to read, nobody is shown any more', async () => {
    const { seen, go } = await away({ sessionUrl: undefined });
    await go();
    await until(() => seen.now.status === 'idle');
    await wait(200);
    expect(seen.now).toMatchObject({ identityKey: null, signedIn: false });
    await expect(pay(seen)).rejects.toThrow('Connect a wallet first');
  });

  it('the session still says who was here before: read again until it changes', async () => {
    session = [A];
    const { seen, go } = await away();
    session = [A, A, B];
    const all = new Set<string | null>();
    await go();
    await until(() => seen.now.status === 'idle');
    for (; seen.now.identityKey !== B; await wait(2)) all.add(seen.now.identityKey);
    expect([...all]).toEqual([null]);
    expect(seen.now.signedIn).toBe(true);
  });

  it('…it never does: signed out, also when they come back to this tab; a change after that is seen', async () => {
    session = [A];
    const { seen, go } = await away();
    const from = posts.length;
    await go();
    await wait(400);
    const reads = posts.slice(from).filter((p) => p === '/session').length;
    expect(reads).toBe(READ_AGAIN_MS.length);
    window.dispatchEvent(new Event('pageshow'));
    await wait(50);
    expect(seen.now).toMatchObject({ status: 'idle', identityKey: null, signedIn: false });
    session = [B];
    window.dispatchEvent(new Event('pageshow'));
    await until(() => seen.now.identityKey === B);
  });

  it('the same account signed in again: shown, because the new pairing says that it is theirs', async () => {
    const root = PrivateKey.fromRandom();
    const same = root.toPublicKey().toString();
    session = [same];
    const { seen } = page(returns(() => inAnotherTab(root)));
    await until(() => seen.now?.identityKey === same);
    await seen.now.connect({ walletId: 'bwalletx-pairing' });
    await until(() => seen.now.signedIn && seen.now.status === 'connected');
    expect(seen.now.identityKey).toBe(same);
  });

  it('…an older wallet, so it isn’t known whose the new pairing is: nobody is shown', async () => {
    session = [A];
    const { seen } = page(returns(async () => {}));
    await until(() => seen.now?.identityKey === A);
    await seen.now.connect({ walletId: 'bwalletx-pairing' });
    await wait(400);
    expect(seen.now).toMatchObject({ status: 'idle', identityKey: null });
  });

  it('a pairing from before says nothing about who has just signed in', async () => {
    const old = PrivateKey.fromRandom();
    await inAnotherTab(old);
    const was = old.toPublicKey().toString();
    session = [was];
    const { seen } = page(returns(async () => {}));
    await until(() => seen.now?.identityKey === was);
    session = [was, was, B];
    await seen.now.connect({ walletId: 'bwalletx-pairing' });
    await until(() => seen.now.status === 'idle');
    await until(() => seen.now.status === 'connected');
    expect(seen.now.identityKey).toBe(B);
  });

  it('the wallet comes back here, and the session was read before its sign-in: the wallet’s own account stays', async () => {
    const { key: own } = await returned();
    session = [A];
    let read = () => {};
    reading = new Promise((r) => (read = r));
    const { seen } = page({ sessionUrl: '/session' });
    await until(() => seen.now?.signedIn);
    read();
    await wait(50);
    expect(seen.now).toMatchObject({ status: 'connected', identityKey: own });
    expect(seen.now.wallet).toBeTruthy();
  });

  it('…an older wallet, that doesn’t say whose it is: never shown as the account from before', async () => {
    await returned(false);
    session = [A];
    verifying = null;
    const { seen } = page({ sessionUrl: '/session' });
    await until(() => seen.now?.wallet);
    await wait(50);
    expect(seen.now).toMatchObject({ status: 'connected', identityKey: null, signedIn: false });
  });

  it('a wallet that was only connected isn’t kept beside another account from the session', async () => {
    session = [null];
    const { seen } = await away();
    session = [B];
    window.dispatchEvent(new Event('pageshow'));
    await until(() => seen.now.identityKey === B);
    expect(seen.now.wallet).toBeNull();
    await expect(pay(seen)).rejects.toThrow('Connect a wallet first');
    expect(paidBy).toEqual([]);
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

  /** Connecting goes on in the app. What this returns: the wallet has come back, to another tab. */
  const away = async (_el: HTMLElement, go: () => void) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1');
    go();
    await until(() => document.querySelector('[data-way="app"]') ?? document.querySelector('.bwx-ov a.bwx-primary'));
    (document.querySelector('[data-way="app"]') as HTMLElement | null)?.click();
    await until(() => document.querySelector('.bwx-ov a.bwx-primary'));
    await wait(20);
    return () => {
      for (const k of Object.keys(localStorage)) if (k.startsWith('bwalletx.connect.return.')) localStorage.removeItem(k);
      window.dispatchEvent(new Event('pageshow'));
    };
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

  it('the page is shown while the sign-in is being finished: that one counts, not who the session named before', async () => {
    let through!: () => void;
    verifying = new Promise((r) => (through = r));
    const { key } = await returned();
    const el = element({ 'session-url': '/session' }) as ReturnType<typeof element> & { account: { identityKey: string } | null };
    await until(() => posts.includes('/verify'));
    window.dispatchEvent(new Event('pageshow'));
    await wait(30);
    expect(el.account).toBeNull();
    through();
    await until(() => el.state === 'signed-in');
    expect(el.account!.identityKey).toBe(key);
    expect(posts).not.toContain('/session');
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

  it('signed in as one account, and another one finishes signing in in another tab: the first is gone at once', async () => {
    const [A, B] = [`02${'a'.repeat(64)}`, `02${'b'.repeat(64)}`];
    session = [A];
    const el = element({ 'session-url': '/session', 'discover-ms': '10' }) as ReturnType<typeof element> & { switchToBwalletX(): Promise<void>; account: { identityKey: string } | null };
    await until(() => el.state === 'signed-in');
    const seen: string[] = [];
    el.addEventListener('bwalletx-signed-out', () => seen.push(`out ${el.account?.identityKey ?? 'nobody'}`));
    const gone = await away(el, () => void el.switchToBwalletX());
    session = [A, A, B];
    gone();
    await until(() => seen.length > 0);
    for (; el.state !== 'signed-in'; await wait(2)) if (el.account) seen.push(el.account.identityKey);
    expect(seen).toEqual(['out nobody']);
    expect(el.account!.identityKey).toBe(B);
    vi.restoreAllMocks();
  });

  it('…and after connecting here again, finished in another tab, they are signed in here too', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1');
    await returned();
    const el = element({ 'session-url': '/session', 'discover-ms': '10' });
    await until(() => el.state === 'signed-in');
    await inAnotherTab();
    heard();
    await until(() => el.state === 'signed-out');
    (el.shadowRoot!.querySelector('button') as HTMLElement).click();
    await until(() => document.querySelector('[data-way="app"]'));
    (document.querySelector('[data-way="app"]') as HTMLElement).click();
    await until(() => document.querySelector('.bwx-ov a.bwx-primary'));
    await wait(20);
    session = [`02${'cd'.repeat(32)}`];
    // The other tab took the return.
    for (const k of Object.keys(localStorage)) if (k.startsWith('bwalletx.connect.return.')) localStorage.removeItem(k);
    window.dispatchEvent(new Event('pageshow'));
    await until(() => el.state === 'signed-in');
    expect((el as unknown as { account: { identityKey: string } }).account.identityKey).toBe(session[0]);
    vi.restoreAllMocks();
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

describe('another account is opened in the wallet', () => {
  const nothingSent = { code: 'ANOTHER_WALLET', maybeSent: false };
  it('the wallet came back from the phone with its key: it is asked all the same, and nothing is paid', async () => {
    const { phone, key } = await returned();
    const { seen } = page();
    await until(() => seen.now?.signedIn && seen.now.wallet);
    expect(seen.now.identityKey).toBe(key);
    const to = PrivateKey.fromRandom().toAddress();
    await expect(seen.now.pay({ to, sats: 1 })).resolves.toBeTruthy();
    phone.open(PrivateKey.fromRandom());
    await expect(seen.now.pay({ to, sats: 1 })).rejects.toMatchObject(nothingSent);
    await expect(seen.now.tip({ to, sats: 1 })).rejects.toMatchObject(nothingSent);
    await expect(seen.now.wallet!.createAction({ description: 'x' })).rejects.toMatchObject(nothingSent);
    expect(phone.spends).toHaveLength(1);
  });

  it('a wallet in this browser: the provider’s wallet and what connect() gives stop as well', async () => {
    let publicKey = `02${'a'.repeat(64)}`;
    const createAction = vi.fn(async () => ({ txid: '00'.repeat(32) }));
    const wallet = { isAuthenticated: async () => ({ authenticated: true }), getPublicKey: async () => ({ publicKey }), createAction } as never;
    const { seen } = page({ challengeUrl: undefined, verifyUrl: undefined, extraWallets: [brc100Option(wallet, { id: 'w', name: 'W' })] });
    await until(() => seen.now);
    const got = await seen.now.connect({ walletId: 'w' });
    await until(() => seen.now.wallet);
    await expect(seen.now.wallet!.createAction({ description: 'x' })).resolves.toBeTruthy();
    publicKey = `02${'b'.repeat(64)}`;
    for (const call of [() => seen.now.pay({ to: PrivateKey.fromRandom().toAddress(), sats: 1 }), () => seen.now.wallet!.createAction({ description: 'x' }), () => got!.wallet!.createAction({ description: 'x' })])
      await expect(call()).rejects.toMatchObject(nothingSent);
    expect(createAction).toHaveBeenCalledTimes(1);
  });

  it('Disconnect: nothing pays from that moment on, also while the site is still ending its session', async () => {
    const createAction = vi.fn(async () => ({ txid: '00'.repeat(32) }));
    const wallet = { isAuthenticated: async () => ({ authenticated: true }), getPublicKey: async () => ({ publicKey: `02${'a'.repeat(64)}` }), createAction } as never;
    const { seen } = page({ challengeUrl: undefined, verifyUrl: undefined, extraWallets: [brc100Option(wallet, { id: 'w', name: 'W' })] });
    await until(() => seen.now);
    await seen.now.connect({ walletId: 'w' });
    await until(() => seen.now.wallet);
    const held = seen.now.wallet!;
    let through = () => {};
    vi.stubGlobal('fetch', () => new Promise((r) => (through = () => r(new Response('{}')))));
    const gone = seen.now.disconnect();
    await expect((async () => seen.now.pay({ to: PrivateKey.fromRandom().toAddress(), sats: 1 }))()).rejects.toThrow('Connect a wallet first');
    await expect(held.createAction({ description: 'x' })).rejects.toMatchObject(nothingSent);
    through();
    await gone;
    await until(() => seen.now.status === 'idle');
    expect(seen.now.wallet).toBeNull();
    expect(createAction).not.toHaveBeenCalled();
  });
});

describe('Disconnect while Connect is still going', () => {
  const root = PrivateKey.fromRandom();
  /** `at`: the step that waits until `go`. */
  const connecting = async (at: 'wallet' | 'verify', more: Partial<BwalletXProviderProps> = {}) => {
    let go = () => {};
    const held = new Promise<void>((r) => (go = r));
    let reached = false;
    const pw = new ProtoWallet(root);
    const wait_ = async () => { if (at === 'wallet') { reached = true; await held; } };
    const wallet = {
      isAuthenticated: async () => ({ authenticated: true }),
      getPublicKey: async (a: { identityKey: true }) => (await wait_(), pw.getPublicKey(a)),
      createSignature: async (a: Parameters<ProtoWallet['createSignature']>[0]) => (await wait_(), pw.createSignature(a)),
      createAction: vi.fn(async () => ({ txid: '00'.repeat(32) })),
    };
    if (at === 'verify') verifying = held;
    const { seen } = page({ extraWallets: [brc100Option(wallet as never, { id: 'w', name: 'W' })], ...more });
    await until(() => seen.now);
    const result = seen.now.connect({ walletId: 'w' });
    await until(() => reached || (at === 'verify' && posts.includes('/verify')));
    return { seen, go, result, wallet };
  };
  const nobodyHere = async (seen: { now: BwalletXContextValue }) => {
    await wait(50);
    expect(seen.now).toMatchObject({ status: 'idle', identityKey: null, wallet: null, signedIn: false });
    expect(localStorage.getItem('bwx:wallet')).toBeNull();
  };

  it('the wallet approves after it: nothing is posted, and nobody is signed in', async () => {
    const { seen, go, result } = await connecting('wallet');
    await seen.now.disconnect();
    go();
    expect(await result).toBeNull();
    await nobodyHere(seen);
    expect(posts).not.toContain('/verify');
  });

  it('…the same without a sign-in, and that wallet doesn’t pay', async () => {
    const { seen, go, result, wallet } = await connecting('wallet', { verifyUrl: undefined, challengeUrl: undefined });
    await seen.now.disconnect();
    go();
    expect(await result).toBeNull();
    await nobodyHere(seen);
    await expect(paySats(wallet as never, { to: root.toAddress(), sats: 1 })).rejects.toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
  });

  it('the sign-in is with the site already: the session it makes is ended after it', async () => {
    const { seen, go, result } = await connecting('verify');
    const gone = seen.now.disconnect();
    await until(() => posts.includes('/logout'));
    go();
    await gone;
    expect(await result).toBeNull();
    await nobodyHere(seen);
    expect(posts.filter((p) => p === '/logout')).toHaveLength(2);
  });

  it('a phone is paired after it: that pairing doesn’t stay', async () => {
    let link = '';
    const phonePairing = pairingOption(() => ({ origin: ORIGIN, socket: relay.socket, onCode: () => {}, onLink: (l: string) => (link = l) }));
    const { seen } = page({ pairing: false, extraWallets: [phonePairing] });
    await until(() => seen.now);
    const result = seen.now.connect({ walletId: 'bwalletx-pairing' });
    await until(() => link);
    await seen.now.disconnect();
    const phone = fakePhone(link, relay.socket, root, { v2: true });
    expect(await result).toBeNull();
    await until(() => phone.closed);
    expect(stored()).toBeNull();
    await nobodyHere(seen);
  });
});

describe('Disconnect on an element', () => {
  const key = `02${'a'.repeat(64)}`;
  const pays = (w: unknown) => paySats(w as never, { to: PrivateKey.fromRandom().toAddress(), sats: 1 });
  const inPage = () => {
    const pw = new ProtoWallet(PrivateKey.fromRandom());
    const wallet = { isAuthenticated: async () => ({ authenticated: true }), waitForAuthentication: async () => ({ authenticated: true }), getPublicKey: (a: { identityKey: true }) => pw.getPublicKey(a), createSignature: (a: Parameters<ProtoWallet['createSignature']>[0]) => pw.createSignature(a), createAction: async () => ({ txid: '00'.repeat(32) }) };
    const announce = () => window.dispatchEvent(Object.assign(new Event('brc100:announceWallet'), { detail: { info: { rdns: 'com.bwalletx.extension', name: 'bWalletX' }, wallet } }));
    window.addEventListener('brc100:requestWallet', announce);
    return { wallet, stop: () => window.removeEventListener('brc100:requestWallet', announce) };
  };

  it('<bwalletx-signin>: its wallet doesn’t pay from that moment on', async () => {
    const { wallet, stop } = inPage();
    try {
      defineBwalletxSignin();
      const el = document.createElement('bwalletx-signin') as HTMLElement & { signOut(): Promise<void>; state: string; button: HTMLElement };
      for (const [k, v] of [['challenge-url', '/challenge'], ['verify-url', '/verify'], ['logout-url', '/logout'], ['lookup-url', 'off']]) el.setAttribute(k!, v!);
      document.body.append(el);
      el.button.click();
      await until(() => el.state === 'signed-in');
      await expect(pays(wallet)).resolves.toBeTruthy();
      void el.signOut();
      expect(notedAccount(wallet)).toBeNull(); // before anything is waited for
      await expect(pays(wallet)).rejects.toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    } finally {
      stop();
    }
  });

  it('<bwalletx-button>: the same', async () => {
    const { wallet, stop } = inPage();
    try {
      defineBwalletxButton();
      const el = document.createElement('bwalletx-button') as HTMLElement & { connect(): Promise<void>; disconnect(): void; state: string };
      el.setAttribute('lookup-url', 'off');
      document.body.append(el);
      await el.connect();
      expect(el.state).toBe('connected');
      await expect(pays(wallet)).resolves.toBeTruthy();
      el.disconnect();
      expect(notedAccount(wallet)).toBeNull();
      await expect(pays(wallet)).rejects.toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    } finally {
      stop();
      _resetBwalletxButtons();
    }
  });

  it('<bwalletx-button>: the pairing it shows ends, and the wallet is told; a newer one from another tab stays', async () => {
    const button = async () => {
      vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ identityKey: key })));
      defineBwalletxButton();
      const el = document.createElement('bwalletx-button') as HTMLElement & { disconnect(): void; state: string };
      el.setAttribute('lookup-url', 'off');
      el.setAttribute('session-url', '/session');
      document.body.append(el);
      await until(() => el.state === 'connected');
      await wait(20);
      return el;
    };
    await inAnotherTab();
    const phone = second;
    (await button()).disconnect();
    await until(() => phone.closed);
    expect(stored()).toBeNull();
    document.body.innerHTML = '';
    _resetBwalletxButtons();
    await inAnotherTab();
    const el = await button();
    await wait(5);
    const newer = await inAnotherTab();
    el.disconnect();
    await wait(100);
    expect(stored()!.c).toBe(newer!.c);
    _resetBwalletxButtons();
  });
});
