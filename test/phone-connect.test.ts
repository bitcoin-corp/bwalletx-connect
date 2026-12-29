// @vitest-environment happy-dom
import { PrivateKey } from '@bsv/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureConnect, _resetHostedRuntime } from '../src/runtime';
import { chooseWallet, pairingModal } from '../src/modal';
import { clearPairing, endResume, hasReturnFragment, pairBwalletX, resumeConnect, restorePairing, RETURN_PREFIX, _resetResume, type PairStorage } from '../src/pair';
import { signInAndVerify, signInWithBwalletX } from '../src/signin';
import { createChallenge, memoryStore, verifySignIn } from '../src/server';
import { pairingOption } from '../src/wallets';
import { connectedAs } from '../src/same-account';
import { signInErrorText } from '../src/account';
import { promptWhile, PROMPT_AFTER_MS, type WaitingRequest } from '../src/open-prompt';
import { FakeRelay } from './fake-relay';
import { fakePhone, type FakePhoneOptions } from './phone';

const ORIGIN = 'https://example.com';
const PAGE = `${ORIGIN}/room`;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => unknown, ms = 4000) => {
  for (const end = Date.now() + ms; !ok(); await wait(5)) if (Date.now() > end) throw new Error('timed out waiting');
};
const memory = () => {
  const m = new Map<string, string>();
  const storage: PairStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  return { m, storage };
};
const on = (ua: string) => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
const framed = () => vi.spyOn(window, 'parent', 'get').mockReturnValue({} as Window & typeof globalThis);
const link = () => document.querySelector('[data-bwalletx-open]')?.shadowRoot?.querySelector('a') ?? null;

beforeEach(() => {
  _resetResume();
  _resetHostedRuntime();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

/** One phone: the site's first tab pairs, the wallet signs with Connect and says where it would go back to. */
const samePhone = (o: { login?: { nonce: string; expiresAt: number }; phone?: FakePhoneOptions; storage?: PairStorage; returns?: PairStorage; hash?: 'real' } = {}) => {
  const relay = new FakeRelay(ORIGIN);
  const root = PrivateKey.fromRandom();
  const s = { relay, root, returns: o.returns ?? memory().storage, storage: o.storage ?? memory().storage, phone: null as unknown as ReturnType<typeof fakePhone> };
  const paired = pairBwalletX({
    origin: ORIGIN, returnTo: PAGE, storage: s.storage, returnStorage: s.returns, socket: relay.socket, callTimeoutMs: 800, returnWaitMs: 5000, login: o.login,
    ...(o.hash !== 'real' && { readHash: () => '', replaceUrl: () => {} }), onCode: () => {},
    onLink: (l) => (s.phone = fakePhone(l, relay.socket, root, { fold: true, v2: true, ...o.phone })),
  });
  paired.catch(() => {});
  return { ...s, paired, get phone() { return s.phone; } };
};
const LOGIN = () => ({ nonce: 'nonce-1234567890', expiresAt: Date.now() + 60_000 });
const back = (s: ReturnType<typeof samePhone>) => ({
  hash: s.phone.returnTo!.slice(s.phone.returnTo!.indexOf('#')), href: s.phone.returnTo!, returnStorage: s.returns, storage: s.storage, socket: s.relay.socket, replaceUrl: () => {}, callTimeoutMs: 800,
});

describe('inside a frame on a phone', () => {
  for (const [what, ua] of [['iPhone', IPHONE], ['Android', ANDROID]] as const) {
    it(`${what}: refused before anything is shown, and says where to run`, async () => {
      on(ua);
      framed();
      const socket = vi.fn();
      const onLink = vi.fn();
      const e = await pairBwalletX({ ...pairingModal(), origin: ORIGIN, socket, onLink }).catch((x: Error) => x);
      expect(e).toMatchObject({ code: 'TOP_PAGE_NEEDED', message: expect.stringContaining('top page') });
      await expect(chooseWallet([])).rejects.toMatchObject({ code: 'TOP_PAGE_NEEDED' });
      expect(document.querySelector('.bwx-ov')).toBeNull();
      expect(socket).not.toHaveBeenCalled();
      expect(onLink).not.toHaveBeenCalled();
      expect(signInErrorText(e)).toMatch(/Open this page on its own/);
    });
  }

  it('a QR for another device is as before, also there; and so is a computer', async () => {
    framed();
    on(IPHONE);
    expect(pairingModal({ mode: 'qr' }).returnTo).toBeUndefined();
    const relay = new FakeRelay(ORIGIN);
    await expect(pairBwalletX({ origin: ORIGIN, storage: null, socket: relay.socket, onCode: () => {}, onLink: (l) => void fakePhone(l, relay.socket, PrivateKey.fromRandom()) })).resolves.toBeTruthy();
  });

  for (const [what, ua] of [['iPhone', IPHONE], ['Android', ANDROID]] as const)
    it(`${what}: the sheet has the QR for another device, and that one connects`, async () => {
      on(ua);
      framed();
      const relay = new FakeRelay(ORIGIN);
      const option = pairingOption(() => ({ ...modal(), origin: ORIGIN, storage: null, socket: relay.socket }));
      let shown = '';
      const modal = () => {
        const m = pairingModal();
        return { ...m, onLink: (l: string) => { m.onLink(l); shown = document.querySelector('.bwx-box')!.innerHTML; void fakePhone(l, relay.socket, PrivateKey.fromRandom()); } };
      };
      const picked = chooseWallet([option]);
      expect(Array.from(document.querySelectorAll('[data-way]'), (e) => (e as HTMLElement).dataset.way)).toEqual(['phone', 'get']);
      expect(document.querySelector('.bwx-box')!.textContent).toMatch(/open this page on its own/);
      (document.querySelector('[data-way="phone"]') as HTMLElement).click();
      await expect((await picked)!.connect({ identity: false })).resolves.toBeTruthy();
      expect(shown).toMatch(/<svg/);
    });

  it('another wallet that is there can still be chosen; the ways that can’t work aren’t offered', async () => {
    on(IPHONE);
    framed();
    const other = { id: 'x', name: 'Other', kind: 'brc100' as const, isBwalletX: false, substrate: 'injected' as const, connect: vi.fn() };
    const picked = chooseWallet([pairingOption(() => pairingModal()), other as never], { showOthers: true });
    expect(document.querySelector('[data-way="app"]')).toBeNull();
    (document.querySelector('[data-wallet="x"]') as HTMLElement).click();
    expect((await picked)?.id).toBe('x');
  });
});

describe('the link', () => {
  it('is given out only once the channel is open; until then the card says that it’s coming', async () => {
    const relay = new FakeRelay(ORIGIN);
    const seen: string[] = [];
    const modal = pairingModal({ mode: 'qr' });
    let open = () => {};
    const socket = (url: string) => {
      const s = relay.socket(url);
      open = () => seen.push(`channel ${s.readyState}`);
      return s;
    };
    const paired = pairBwalletX({
      ...modal, origin: ORIGIN, storage: null, socket, onCode: () => {},
      onStart: () => { modal.onStart!(); seen.push(document.querySelector('.bwx-box')!.textContent!); },
      onLink: (l) => { open(); modal.onLink(l); void fakePhone(l, relay.socket, PrivateKey.fromRandom()); },
    });
    await paired;
    expect(seen[0]).toMatch(/One moment/);
    expect(seen[0]).toMatch(/Cancel/);
    expect(seen[1]).toBe('channel 1');
    expect(document.querySelector('.bwx-qr svg')).toBeTruthy();
    modal.close();
  });

  it('a first connection that fails is tried again before the person is told', async () => {
    const relay = new FakeRelay(ORIGIN);
    relay.refuse = true;
    setTimeout(() => (relay.refuse = false), 200);
    const paired = pairBwalletX({ origin: ORIGIN, storage: null, socket: relay.socket, onCode: () => {}, onLink: (l) => void fakePhone(l, relay.socket, PrivateKey.fromRandom()) });
    await expect(paired).resolves.toBeTruthy();
    // It never opened, so the try that does still has to name the wallet's claim.
    expect(relay.urls.filter((u) => u.includes('role=site')).every((u) => u.includes('wc='))).toBe(true);
    relay.refuse = true;
    const onLink = vi.fn();
    await expect(pairBwalletX({ origin: ORIGIN, storage: null, socket: relay.socket, onCode: () => {}, onLink })).rejects.toThrow('Could not reach');
    expect(onLink).not.toHaveBeenCalled();
  });

  it('cancelled while it opens: over, and no link', async () => {
    const modal = pairingModal();
    const onLink = vi.fn();
    const p = pairBwalletX({ ...modal, origin: ORIGIN, storage: null, socket: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} }), onLink });
    await until(() => document.querySelector('.bwx-box button'));
    (document.querySelector('.bwx-box button') as HTMLElement).click();
    await expect(p).rejects.toThrow('cancelled');
    expect(onLink).not.toHaveBeenCalled();
    expect(document.querySelector('.bwx-ov')).toBeNull();
  });
});

describe('resumeConnect', () => {
  it('nothing to resume: null at once, however often, and nothing is touched', async () => {
    const socket = vi.fn();
    const verify = vi.fn();
    for (let i = 0; i < 3; i++) expect(await resumeConnect({ socket, verify })).toBeNull();
    for (const hash of ['#', '#bwx=ok', '#bwx=ok&rid=short', '#other', '#bwx=ok&rid=AAAAAAAAAAAAAAAAAAAAAA']) expect(await resumeConnect({ hash, socket, verify, replaceUrl: () => {} })).toBeNull();
    expect(socket).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });

  it('a new tab at the root: connected, signed in once, and on to the page they started on', async () => {
    const s = samePhone({ login: LOGIN() });
    await until(() => s.phone?.returnTo);
    const verify = vi.fn(async () => ({ handle: 'ann' }));
    const navigate = vi.fn();
    const o = { ...back(s), verify, navigate };
    const [a, b] = await Promise.all([resumeConnect(o), resumeConnect(o)]);
    const c = await resumeConnect(o);
    expect(a).toMatchObject({ identityKey: s.root.toPublicKey().toString(), page: PAGE, verified: { handle: 'ann' } });
    expect(b!.wallet).toBe(a!.wallet);
    expect(c!.wallet).toBe(a!.wallet);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ identityKey: a!.identityKey, nonce: 'nonce-1234567890' }));
    await until(() => navigate.mock.calls.length);
    expect(navigate).toHaveBeenCalledWith(PAGE);
    // Connected, and usable straight away.
    expect(s.phone.requests).toEqual([]);
    await expect(a!.wallet.createAction({ description: 'x' })).resolves.toBeTruthy();
  });

  it('refused by the site: said to whoever asked, and they stay on this page', async () => {
    const s = samePhone({ login: LOGIN() });
    await until(() => s.phone?.returnTo);
    const navigate = vi.fn();
    const o = { ...back(s), navigate, verify: () => Promise.reject(new Error('no')) };
    await expect(resumeConnect(o)).rejects.toThrow('no');
    await expect(resumeConnect(o)).rejects.toThrow('no');
    await wait(20);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('the button took the return without a route to post it to; the site’s own call still posts it', async () => {
    const s = samePhone({ login: LOGIN() });
    await until(() => s.phone?.returnTo);
    await resumeConnect({ ...back(s), goBack: false });
    const verify = vi.fn(async () => 1);
    expect((await resumeConnect({ verify, goBack: false }))?.verified).toBe(1);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it('the connection drops while it finishes: tried again, not given up', async () => {
    const s = samePhone({ login: LOGIN() });
    await until(() => s.phone?.returnTo);
    let n = 0;
    const socket = (url: string) => {
      if (n++ < 2) s.relay.refuse = true;
      const x = s.relay.socket(url);
      s.relay.refuse = false;
      return x;
    };
    await expect(resumeConnect({ ...back(s), socket, goBack: false })).resolves.toMatchObject({ identityKey: s.root.toPublicKey().toString() });
    expect(n).toBe(3);
  });

  it('there was something to finish, and the wallet can’t be reached: says so', async () => {
    const s = samePhone({ login: LOGIN() });
    await until(() => s.phone?.returnTo);
    s.relay.refuse = true;
    await expect(resumeConnect({ ...back(s), waitMs: 100 })).rejects.toMatchObject({ code: 'RETURN_UNFINISHED' });
  });

  it('the wallet came back to the very tab that waits: that one finishes it', async () => {
    const s = samePhone({ login: LOGIN(), phone: { manual: true }, hash: 'real' });
    await until(() => s.phone?.sealer);
    void s.phone.connect();
    await until(() => s.phone.returnTo);
    location.hash = s.phone.returnTo!.split('#')[1]!;
    window.dispatchEvent(new Event('hashchange'));
    expect(location.hash).toBe('');
    expect(await resumeConnect({ socket: s.relay.socket })).toBeNull();
    expect((await s.paired).signedIn?.identityKey).toBe(s.root.toPublicKey().toString());
    expect(hasReturnFragment()).toBe(false);
  });
});

describe('signed out', () => {
  it('what was finished for them isn’t handed out again, and its connection is closed', async () => {
    const s = samePhone({ login: LOGIN() });
    await until(() => s.phone?.returnTo);
    const verify = vi.fn(async () => 1);
    const r = (await resumeConnect({ ...back(s), verify, goBack: false }))!;
    expect(r.signIn).toBeTruthy();
    await clearPairing({ storage: s.storage });
    expect(await resumeConnect({ verify, goBack: false })).toBeNull();
    expect(await resumeConnect({ ...back(s), verify, goBack: false })).toBeNull();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(await restorePairing({ storage: s.storage })).toBeNull();
  });

  it('…while the sign-in was being posted: nobody is signed in by it, and it is known when to end its session', async () => {
    const s = samePhone({ login: LOGIN() });
    await until(() => s.phone?.returnTo);
    let posted = () => {};
    const navigate = vi.fn();
    const r = resumeConnect({ ...back(s), navigate, verify: () => new Promise<void>((ok) => (posted = ok)) });
    await until(() => posted.toString() !== '() => {}');
    let through: boolean | null = null;
    void endResume().then((x) => (through = x));
    await wait(20);
    expect(through).toBeNull();
    posted();
    expect(await r).toBeNull();
    await until(() => through !== null);
    expect(through).toBe(true);
    await wait(20);
    expect(navigate).not.toHaveBeenCalled();
    expect(await endResume()).toBe(false);
  });

  it('…while the wallet was still being asked: the pairing isn’t stored', async () => {
    const s = samePhone({ login: LOGIN() });
    await until(() => s.phone?.returnTo);
    const { m, storage } = memory();
    const r = resumeConnect({ ...back(s), storage, goBack: false });
    await endResume();
    expect(await r).toBeNull();
    await wait(50);
    expect(m.size).toBe(0);
  });

  it('a wallet that is still held can’t write the pairing back', async () => {
    const s = samePhone();
    const w = await s.paired;
    await clearPairing({ storage: s.storage });
    await w.createAction({ description: 'x' });
    expect(await restorePairing({ storage: s.storage })).toBeNull();
  });

  it('forgetting an old pairing leaves the newer one that is stored', async () => {
    const { m, storage } = memory();
    const old = await samePhone({ storage }).paired;
    await wait(5);
    await samePhone({ storage }).paired;
    const now = [...m.values()][0];
    await old.forget();
    expect([...m.values()][0]).toBe(now);
  });
});

describe('what the wallet can say, it says with Connect', () => {
  it('a plain connect on a phone brings the identity key too, so nothing is asked of a wallet that is in the background', async () => {
    const s = samePhone();
    await until(() => s.phone?.returnTo);
    const r = (await resumeConnect({ ...back(s), goBack: false }))!;
    expect(r.signIn).toBeNull(); // no sign-in was asked for, so none is reported
    expect(r.wallet.signedIn).toBeUndefined();
    expect(r.identityKey).toBe(s.root.toPublicKey().toString());
    for (let i = 0; i < 2; i++) expect((await r.wallet.getPublicKey({ identityKey: true })).publicKey).toBe(r.identityKey);
    expect(s.phone.requests).toEqual([]);
  });

  it('…but only a key it proves: another’s isn’t believed, and the wallet is asked', async () => {
    const claims = PrivateKey.fromRandom().toPublicKey().toString();
    for (const asleep of [true, false]) {
      _resetResume();
      const s = samePhone({ phone: { claims, manual: true } });
      await until(() => s.phone?.sealer);
      if (asleep) s.relay.kill([...s.relay.channels.keys()][0]!, 'site');
      await s.phone.connect();
      if (!asleep) await s.paired;
      const r = (await resumeConnect({ ...back(s), goBack: false }))!;
      expect(r.identityKey).toBeNull();
      expect((await r.wallet.getPublicKey({ identityKey: true })).publicKey).toBe(s.root.toPublicKey().toString());
    }
  });

  it('…also when it comes back to the tab that waits', async () => {
    const theirs = PrivateKey.fromRandom().toPublicKey().toString();
    for (const claims of [undefined, theirs]) {
      const s = samePhone({ phone: { manual: true, claims }, hash: 'real' });
      await until(() => s.phone?.sealer);
      // The return is here before the relay says anything.
      s.phone.ws!.send = () => {};
      await s.phone.connect();
      location.hash = s.phone.returnTo!.split('#')[1]!;
      window.dispatchEvent(new Event('hashchange'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      const w = await s.paired;
      expect(w.identityKey).toBe(claims ? undefined : s.root.toPublicKey().toString());
      expect(JSON.parse(s.storage.getItem('bwalletx.connect.pairing.v1') as string).id).toBe(w.identityKey);
    }
  });

  it('the first tab was asleep, or awake and done already: the new one is connected either way, once', async () => {
    for (const asleep of [true, false]) {
      _resetResume();
      const s = samePhone({ phone: { manual: true } });
      await until(() => s.phone?.sealer);
      if (asleep) s.relay.kill([...s.relay.channels.keys()][0]!, 'site');
      await s.phone.connect();
      if (!asleep) await s.paired;
      const r = await resumeConnect({ ...back(s), goBack: false });
      expect(r?.identityKey).toBe(s.root.toPublicKey().toString());
      expect(r?.page).toBe(PAGE);
      expect(JSON.parse(s.storage.getItem('bwalletx.connect.pairing.v1') as string).id).toBe(r!.identityKey); // kept, so other tabs know whose it is
      await expect(r!.wallet.createAction({ description: 'x' })).resolves.toBeTruthy();
      _resetResume();
      expect(await resumeConnect({ ...back(s), goBack: false })).toBeNull(); // the same return again: nothing
    }
  });

  it('the first tab is only just storing the pairing: the new one waits for that', async () => {
    const { m, storage } = memory();
    let stored = 0;
    const slow: PairStorage = { ...storage, setItem: async (k, v) => { if (!m.has(k)) await wait(300); storage.setItem(k, v); stored++; } };
    const s = samePhone({ storage: slow });
    await until(() => s.phone?.returnTo);
    await until(() => JSON.parse(s.returns.getItem(`${RETURN_PREFIX}${s.phone.returnTo!.match(/rid=([^&]+)/)![1]}`) as string ?? '{}').taken);
    expect(stored).toBe(0);
    expect((await resumeConnect({ ...back(s), goBack: false }))?.identityKey).toBe(s.root.toPublicKey().toString());
  });

  it('a return from another wallet than the one that is paired joins nothing', async () => {
    const s = samePhone();
    await until(() => s.phone?.returnTo);
    await s.paired;
    const b = back(s);
    const other = PrivateKey.fromRandom().toPublicKey().toString();
    expect(await resumeConnect({ ...b, hash: b.hash.replace(/wk=[0-9a-f]+/, `wk=${other}`), goBack: false })).toBeNull();
  });

  it('…and the tab that waited doesn’t wait for a return that only brings that', async () => {
    const s = samePhone();
    const from = Date.now();
    const w = await s.paired;
    expect(Date.now() - from).toBeLessThan(250);
    expect(w.signedIn).toBeUndefined();
  });

  it('an older wallet that knows nothing of it: as before', async () => {
    const s = samePhone({ phone: { fold: false } });
    const w = await s.paired;
    expect((await w.getPublicKey({ identityKey: true })).publicKey).toBe(s.root.toPublicKey().toString());
    expect(s.phone.requests).toEqual(['getPublicKey']);
  });

  const signIn = async (touch: boolean, stored = false) => {
    const relay = new FakeRelay(ORIGIN);
    const store = memoryStore({ quiet: true });
    const { storage } = memory();
    const root = PrivateKey.fromRandom();
    const challenge = vi.fn((identityKey?: string) => createChallenge({ origin: ORIGIN, identityKey, store }));
    let phone!: ReturnType<typeof fakePhone>;
    const links: string[] = [];
    let hash = '';
    const pairing = {
      origin: ORIGIN, storage, returnStorage: memory().storage, socket: relay.socket, callTimeoutMs: 1500, onCode: () => {}, replaceUrl: () => {}, readHash: () => hash,
      onWake: (fn: () => void) => { const t = setInterval(() => phone?.returnTo && ((hash = phone.returnTo.slice(phone.returnTo.indexOf('#'))), fn()), 20); return () => clearInterval(t); },
      ...(touch && { returnTo: PAGE }),
      onLink: (l: string) => { links.push(l); hash = ''; phone = fakePhone(l, relay.socket, root, { fold: true, v2: true }); },
    };
    const go = () => signInAndVerify({ challenge, discoverMs: 10, pairing, verify: async (r) => ({ ok: await verifySignIn({ origin: ORIGIN, store, ...r }) }) });
    if (stored) await go();
    const at = phone?.requests.length ?? 0;
    const r = await go();
    expect(r.verified.ok).toBe(root.toPublicKey().toString());
    return { asked: phone.requests.slice(stored && !touch ? at : 0), links, challenges: challenge.mock.calls.length };
  };
  it('signInWithBwalletX on a phone: one approval, one challenge, and no request after it', async () => {
    expect(await signIn(true)).toMatchObject({ asked: [], challenges: 1 });
  });
  it('…again with a pairing stored: a fresh link, which opens the wallet; not a request it can’t show', async () => {
    const r = await signIn(true, true);
    expect(r.asked).toEqual([]);
    expect(r.links).toHaveLength(2);
  });
  it('…on a computer the stored pairing is used, as before', async () => {
    const r = await signIn(false, true);
    expect(r.links).toHaveLength(1);
    expect(r.asked).toContain('createSignature');
  });
  it('they take longer to approve than a challenge lasts: a new one is asked for, and they are signed in', async () => {
    const relay = new FakeRelay(ORIGIN);
    const store = memoryStore({ quiet: true });
    const root = PrivateKey.fromRandom();
    const challenge = vi.fn((identityKey?: string) => createChallenge({ origin: ORIGIN, identityKey, store }));
    const r = await signInAndVerify({
      // The first one has run out by the time they approve.
      challenge, discoverMs: 10, verify: async (x) => ({ ok: x.nonce === (await challenge.mock.results[0]!.value).nonce ? null : await verifySignIn({ origin: ORIGIN, store, ...x }) }),
      pairing: { origin: ORIGIN, storage: null, socket: relay.socket, onCode: () => {}, onLink: (l) => void fakePhone(l, relay.socket, root, { v2: true }) },
    });
    expect(r.verified.ok).toBe(root.toPublicKey().toString());
    expect(challenge).toHaveBeenCalledTimes(2);
    // With the key known from before, only the signature is asked for: the server's yes says whose wallet it is.
    const { storage } = memory();
    let phone!: ReturnType<typeof fakePhone>;
    await signInAndVerify({
      challenge, discoverMs: 10, identityKeyHint: root.toPublicKey().toString(), verify: async (x) => ({ ok: await verifySignIn({ origin: ORIGIN, store, ...x }) }),
      pairing: { origin: ORIGIN, storage, socket: relay.socket, onCode: () => {}, onLink: (l) => (phone = fakePhone(l, relay.socket, root, { v2: true })) },
    });
    expect(phone.requests).toEqual(['createSignature']);
    expect(JSON.parse(storage.getItem('bwalletx.connect.pairing.v1') as string).id).toBe(root.toPublicKey().toString());
  });
  /** A pairing, and what is kept about whose wallet it is. */
  const pairedAs = (root: PrivateKey) => {
    const relay = new FakeRelay(ORIGIN);
    const { storage } = memory();
    return { pairing: { origin: ORIGIN, storage, socket: relay.socket, onCode: () => {}, onLink: (l: string) => void fakePhone(l, relay.socket, root, { v2: true }) }, kept: () => (JSON.parse(storage.getItem('bwalletx.connect.pairing.v1') as string) as { id?: string }).id };
  };
  const NO = [['throws', () => { throw Object.assign(new Error('no'), { status: 401 }); }], ['answers { ok: false }', () => ({ ok: false })], ['takes anything', () => ({ ok: true })]] as const;
  for (const [how, no] of NO)
    it(`another account than the remembered one is connected, and the site ${how}: signed in as the one that signed, and the pairing is kept as theirs`, async () => {
      const store = memoryStore({ quiet: true });
      const root = PrivateKey.fromRandom();
      const { pairing, kept } = pairedAs(root);
      const r = await signInAndVerify({
        discoverMs: 10, pairing, identityKeyHint: PrivateKey.fromRandom().toPublicKey().toString(),
        challenge: (identityKey) => createChallenge({ origin: ORIGIN, identityKey, store }),
        verify: async (x) => ((await verifySignIn({ origin: ORIGIN, store, ...x }).catch(() => null)) ? { ok: true } : no()),
      });
      expect(r.result.identityKey).toBe(root.toPublicKey().toString());
      expect(kept()).toBe(r.result.identityKey);
    });
  it('the site says no with { ok: false }: that is a failed sign-in', async () => {
    const store = memoryStore({ quiet: true });
    const { pairing } = pairedAs(PrivateKey.fromRandom());
    await expect(signInAndVerify({ discoverMs: 10, pairing, challenge: (identityKey) => createChallenge({ origin: ORIGIN, identityKey, store }), verify: async () => ({ ok: false }) })).rejects.toMatchObject({ status: 401, stage: 'verify' });
  });
  it('…also when the wallet comes back in a new tab', async () => {
    const s = samePhone({ login: LOGIN() });
    await until(() => s.phone?.returnTo);
    await expect(resumeConnect({ ...back(s), goBack: false, verify: async () => ({ ok: false }) })).rejects.toMatchObject({ status: 401 });
  });
  it('a site that says who it is wrongly told: a key that didn’t sign is never kept as the wallet’s', async () => {
    const store = memoryStore({ quiet: true });
    const { pairing, kept } = pairedAs(PrivateKey.fromRandom());
    await signInAndVerify({ discoverMs: 10, pairing, identityKey: PrivateKey.fromRandom().toPublicKey().toString(), challenge: (identityKey) => createChallenge({ origin: ORIGIN, identityKey, store }), verify: async () => ({}) });
    expect(kept()).toBeUndefined();
  });

  it('the signature that came with the pairing is for another challenge than the one at hand: that pair is never posted', async () => {
    const store = memoryStore({ quiet: true });
    const relay = new FakeRelay(ORIGIN);
    const root = PrivateKey.fromRandom();
    let hash = '';
    let phone!: ReturnType<typeof fakePhone>;
    // A site that keeps one object for its challenge, and asked for another one meanwhile.
    const kept = {} as Awaited<ReturnType<typeof createChallenge>>;
    const challenge = async (identityKey?: string) => Object.assign(kept, await createChallenge({ origin: ORIGIN, identityKey, store }));
    const r = await signInAndVerify({
      challenge, discoverMs: 10, verify: async (x) => ({ ok: !!(await verifySignIn({ origin: ORIGIN, store, ...x })) }),
      pairing: {
        origin: ORIGIN, returnTo: PAGE, storage: memory().storage, returnStorage: memory().storage, socket: relay.socket, onCode: () => {}, replaceUrl: () => {}, readHash: () => hash,
        onWake: (fn) => { const t = setInterval(() => phone?.returnTo && ((hash = phone.returnTo.slice(phone.returnTo.indexOf('#'))), fn()), 20); return () => clearInterval(t); },
        onLink: (l) => { void challenge().then(() => (phone = fakePhone(l, relay.socket, root, { fold: true, v2: true }))); },
      },
    });
    expect(r.verified.ok).toBe(true);
    expect(phone.requests).toContain('createSignature');
  });
  it('a server that wants the key first: the old order', async () => {
    const relay = new FakeRelay(ORIGIN);
    const store = memoryStore({ quiet: true });
    let phone!: ReturnType<typeof fakePhone>;
    const r = await signInWithBwalletX({
      discoverMs: 10,
      challenge: async (key) => { if (!key) throw new Error('identityKey must be a compressed public key (66 hex chars)'); return createChallenge({ origin: ORIGIN, identityKey: key, store }); },
      pairing: { origin: ORIGIN, storage: null, socket: relay.socket, onCode: () => {}, onLink: (l) => (phone = fakePhone(l, relay.socket, PrivateKey.fromRandom())) },
    });
    expect(await verifySignIn({ origin: ORIGIN, store, ...r })).toBe(r.identityKey);
    expect(phone.requests).toEqual(['getPublicKey', 'createSignature']);
  });
});

describe('“Open bWalletX” while a request waits', () => {
  const connected = async (openPrompt?: false | ((w: WaitingRequest) => () => void)) => {
    const slow: string[] = [];
    const s = Object.assign(samePhone({ phone: { slowActions: true, slow } }), { slow });
    await s.paired;
    return { s, w: (await restorePairing({ storage: s.storage, socket: s.relay.socket, callTimeoutMs: 5000, openPrompt }))! };
  };
  const done = async (s: ReturnType<typeof samePhone>) => s.phone.ws!.send(JSON.stringify(await s.phone.sealer!.seal({ t: 'res', id: s.phone.ids.at(-1)!, result: { txid: 'ok' } })));

  it('is shown when the answer takes a moment, and goes away with it', async () => {
    const { s, w } = await connected();
    const paid = w.createAction({ description: 'x' });
    await wait(PROMPT_AFTER_MS / 2);
    expect(link()).toBeNull();
    await until(link);
    expect(link()!.getAttribute('href')).toBe('bwalletx://open');
    expect(link()!.textContent).toBe('Open bWalletX');
    void w.createAction({ description: 'y' }).catch(() => {});
    await wait(PROMPT_AFTER_MS + 50);
    expect(document.querySelectorAll('[data-bwalletx-open]')).toHaveLength(1);
    await s.phone.ws!.send(JSON.stringify(await s.phone.sealer!.seal({ t: 'res', id: s.phone.ids[0]!, result: { txid: 'ok' } })));
    await paid;
    expect(link()).toBeTruthy(); // the second one still waits
    await done(s);
    await until(() => !link());
  });

  it('a payment asks for the account first: one prompt for both, and it goes when another account is open', async () => {
    const seen: string[] = [];
    let gone = 0;
    const { s, w } = await connected((r) => (seen.push(r.action), () => void gone++));
    await w.getPublicKey({ identityKey: true });
    s.slow.push('getPublicKey');
    const paid = w.createAction({ description: 'x' }).catch((e: { code?: string }) => e.code);
    await until(() => seen.length);
    await wait(PROMPT_AFTER_MS + 50);
    expect([seen, gone]).toEqual([['createAction'], 0]);
    await s.phone.ws!.send(JSON.stringify(await s.phone.sealer!.seal({ t: 'res', id: s.phone.ids.at(-1)!, result: { publicKey: `02${'b'.repeat(64)}` } })));
    expect(await paid).toBe('ANOTHER_WALLET');
    await until(() => gone === 1);
    expect(seen).toEqual(['createAction']);
    expect(s.phone.spends).toEqual([]);
  });

  it('a quick answer shows nothing', async () => {
    const { w } = await connected();
    await w.getPublicKey({ protocolID: [1, 'a test'], keyID: '1' });
    await wait(PROMPT_AFTER_MS + 50);
    expect(link()).toBeNull();
  });

  it('off, or the site’s own: here, or for the whole page', async () => {
    const off = await connected(false);
    void off.w.createAction({ description: 'x' }).catch(() => {});
    const over = vi.fn();
    const own = vi.fn((_w: WaitingRequest) => over);
    const mine = await connected(own);
    const paid = mine.w.createAction({ description: 'x' });
    await until(() => own.mock.calls.length);
    expect(own).toHaveBeenCalledWith({ href: 'bwalletx://open', label: 'Open bWalletX', action: 'createAction' });
    expect(over).not.toHaveBeenCalled();
    await done(mine.s);
    await paid;
    await until(() => over.mock.calls.length);
    configureConnect({ openPrompt: false });
    const page = await connected();
    void page.w.createAction({ description: 'x' }).catch(() => {});
    await wait(PROMPT_AFTER_MS + 50);
    expect(link()).toBeNull();
  });

  it('a wallet on another device: nothing here to open', async () => {
    const relay = new FakeRelay(ORIGIN);
    const w = await pairBwalletX({ origin: ORIGIN, storage: null, socket: relay.socket, callTimeoutMs: 5000, onCode: () => {}, onLink: (l) => void fakePhone(l, relay.socket, PrivateKey.fromRandom(), { slowActions: true }) });
    void w.createAction({ description: 'x' }).catch(() => {});
    await wait(PROMPT_AFTER_MS + 50);
    expect(link()).toBeNull();
  });

  it('the web wallet on this phone: that is what it opens', async () => {
    let end = () => {};
    promptWhile(new Promise<void>((r) => (end = r)), 'web', 'createAction');
    await until(link);
    expect(link()!.href).toBe('https://web.bwalletx.com/');
    expect(link()!.target).toBe('_blank');
    end();
    await until(() => !link());
  });

  it('the pairing card says which wallet was opened, and that is remembered', async () => {
    on(IPHONE);
    const modal = pairingModal();
    const relay = new FakeRelay(ORIGIN);
    const { m, storage } = memory();
    const paired = pairBwalletX({
      ...modal, origin: ORIGIN, returnTo: PAGE, storage, socket: relay.socket,
      onLink: (l) => {
        modal.onLink(l);
        const web = Array.from(document.querySelectorAll('.bwx-box a') as unknown as ArrayLike<HTMLAnchorElement>).find((a) => a.href.startsWith('https://web.'))!;
        web.addEventListener('click', (e) => e.preventDefault());
        web.click();
        void fakePhone(l, relay.socket, PrivateKey.fromRandom());
      },
    });
    await paired;
    expect(JSON.parse([...m.values()][0]!).sd).toBe('web');
  });
});

describe('a payment on one phone', () => {
  // The clock is ours; what the page and the wallet work out (keys, messages) takes real time, more on a slow computer.
  const turn = () => new Promise((r) => setImmediate(r));
  const pass = async (ms: number) => void (await vi.advanceTimersByTimeAsync(ms));
  afterEach(() => void vi.useRealTimers());

  /** `sd`: false: a pairing from before it was kept that the wallet is on this phone. */
  const connected = async (sd = true) => {
    const s = samePhone({ phone: { slow: ['getPublicKey', 'createAction'] } });
    await s.paired;
    const KEY = 'bwalletx.connect.pairing.v1';
    if (!sd) await s.storage.setItem(KEY, JSON.stringify({ ...JSON.parse(await s.storage.getItem(KEY) as string), sd: undefined }));
    const w = (await restorePairing({ storage: s.storage, socket: s.relay.socket, openPrompt: false }))!;
    connectedAs(w, s.root.toPublicKey().toString());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const answer = async (result: unknown) => s.phone.ws!.send(JSON.stringify(await s.phone.sealer!.seal({ t: 'res', id: s.phone.ids.at(-1)!, result })));
    /** Until the wallet has had this many requests: a millisecond of our clock at a time. */
    const asked = async (n: number) => {
      for (const end = performance.now() + 4000; s.phone.requests.length < n; await turn()) {
        if (performance.now() > end) throw new Error(`the wallet was asked ${s.phone.requests.length} times, not ${n}`);
        await pass(1);
      }
    };
    return { s, w, answer, asked, me: { publicKey: s.root.toPublicKey().toString() } };
  };

  for (const [what, ua, sd] of [['the wallet is known to be here', '', true], ['an older pairing, on an iPhone', IPHONE, false]] as const)
    for (const seconds of [20, 90])
      it(`${what}: the person takes ${seconds} seconds in the wallet each time, and pays, asked once`, async () => {
        if (ua) on(ua);
        const { s, w, answer, asked, me } = await connected(sd);
        const paid = w.createAction({ description: 'hello' });
        await asked(1);
        await pass(seconds * 1000);
        expect(s.phone.requests).toEqual(['getPublicKey']);
        await answer(me);
        await asked(2);
        expect(s.phone.requests).toEqual(['getPublicKey', 'createAction']);
        await pass(seconds * 1000);
        await answer({ txid: 'paid' });
        await expect(paid).resolves.toEqual({ txid: 'paid' });
        expect(s.phone.requests).toEqual(['getPublicKey', 'createAction']);
      });

  it('a wallet that checks the account itself: one trip, and nothing is asked first', async () => {
    for (const fold of [true, false]) {
      _resetResume();
      const slow: string[] = [];
      const s = samePhone({ login: fold ? LOGIN() : undefined, phone: { forAccount: true, slow, manual: true } });
      await until(() => s.phone?.sealer);
      s.relay.kill([...s.relay.channels.keys()][0]!, 'site'); // the first tab is asleep: the new one gets it from the return
      await s.phone.connect();
      const { wallet, identityKey } = (await resumeConnect({ ...back(s), goBack: false }))!;
      slow.push('createActionFor');
      const paid = wallet.createAction({ description: 'hello' });
      await until(() => s.phone.raw.length);
      expect(s.phone.raw).toMatchObject([{ action: 'createActionFor', forAccount: identityKey }]);
      await s.phone.ws!.send(JSON.stringify(await s.phone.sealer!.seal({ t: 'res', id: s.phone.ids[0]!, result: { txid: 'paid' } })));
      await expect(paid).resolves.toEqual({ txid: 'paid' });
      expect(s.phone.requests).toEqual(['createActionFor']);
    }
  });

  describe('named for its account: how long the answer is listened for', () => {
    const MIN = 60_000;
    const named = async (o: Parameters<typeof restorePairing>[0] = {}) => {
      const s = samePhone({ phone: { forAccount: true, slow: ['createActionFor'] } });
      await s.paired;
      const w = (await restorePairing({ storage: s.storage, socket: s.relay.socket, openPrompt: false, ...o }))!;
      connectedAs(w, s.root.toPublicKey().toString());
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const began = Date.now();
      let end: unknown;
      void w.createAction({ description: 'hello' }).then((r) => (end = r), (e: unknown) => (end = e));
      const ended = async () => { for (const by = performance.now() + 4000; !end; await turn()) if (performance.now() > by) throw new Error('it still waits'); return end; };
      const asked = async () => { for (const by = performance.now() + 4000; !s.phone.raw.length; await turn(), await pass(1)) if (performance.now() > by) throw new Error('nothing was asked'); };
      const reply = async (r: object) => s.phone.ws!.send(JSON.stringify(await s.phone.sealer!.seal({ t: 'res', id: s.phone.ids[0]!, ...r } as never)));
      return { s, began, ended, asked, reply, end: () => end };
    };

    it('the wallet has until the site’s time is up, and a minute for the clocks: an answer in that minute counts', async () => {
      for (const [r, is] of [
        [{ result: { txid: 'paid' } }, { txid: 'paid' }],
        [{ error: { code: 'EXPIRED', message: 'The site has stopped waiting.' } }, { code: 'EXPIRED', maybeSent: false }],
      ] as const) {
        const { s, began, asked, ended, reply, end } = await named();
        await asked();
        expect(s.phone.raw[0]!.until).toBe(Math.floor((began + 2 * MIN) / 1000));
        await pass(3 * MIN); // the last moment for the wallet, and some way to go for its answer
        expect(end()).toBeUndefined();
        await reply(r);
        expect(await ended()).toMatchObject(is);
        vi.useRealTimers();
      }
    });

    it('…after that nobody knows. Silence is no refusal: nothing else is sent', async () => {
      const { s, asked, ended, end } = await named();
      await asked();
      await pass(3 * MIN + 4_000);
      expect(end()).toBeUndefined();
      await pass(2_000);
      expect(await ended()).toMatchObject({ code: 'NO_ANSWER_MAYBE_SENT', maybeSent: true, message: expect.stringContaining('which account is open') });
      await pass(MIN);
      expect(s.phone.requests).toEqual(['createActionFor']);
    });

    it('one that couldn’t go in the site’s own time doesn’t go any more, and says so then', async () => {
      vi.stubGlobal('BroadcastChannel', undefined); // no other tab to send it
      const { s, ended, end } = await named({ socket: () => { throw new Error('offline'); } });
      await pass(2 * MIN - 100);
      expect(end()).toBeUndefined();
      await pass(200);
      expect(await ended()).toMatchObject({ code: 'NO_ANSWER', maybeSent: false });
      expect(s.phone.requests).toEqual([]);
      vi.unstubAllGlobals();
    });
  });

  it('a wallet on another device: 20 seconds is too long there, so it is asked again', async () => {
    const { s, w, answer, asked, me } = await connected(false);
    const paid = w.createAction({ description: 'hello' });
    await asked(1);
    await pass(20_000);
    await answer(me);
    await asked(2);
    expect(s.phone.requests).toEqual(['getPublicKey', 'getPublicKey']);
    await answer(me);
    await asked(3);
    await answer({ txid: 'paid' });
    await expect(paid).resolves.toEqual({ txid: 'paid' });
  });

  it('another account is connected during the trip: the payment still stops', async () => {
    const { s, w, answer, asked, me } = await connected();
    const e = w.createAction({ description: 'hello' }).catch((x: unknown) => x);
    await asked(1);
    await pass(90_000);
    connectedAs(w, `02${'b'.repeat(64)}`);
    await answer(me);
    expect(await e).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    expect(s.phone.spends).toEqual([]);
  });
});
