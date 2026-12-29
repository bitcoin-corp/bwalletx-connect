// Before a payment the wallet is asked which account is open, and only the one the page is connected as pays.
import { P2PKH, PrivateKey, ProtoWallet, type WalletInterface } from '@bsv/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buyToken, pay, tip, PaymentError, type PayRequest } from '../src/pay';
import { ACCOUNT_ANSWER_MS, askAccount, ASK_TIMES, CONFIRMED_MS, confirmAccount, confirmed, connectedAs, guarded } from '../src/same-account';
import { clearPairing, endResume, provedIdentity, restorePairing, type PairStorage } from '../src/pair';
import { connectBwalletX, signInAndVerify, signInWithBwalletX } from '../src/signin';
import { brc100Option } from '../src/wallets';
import { memory, pairedHere, relayHere, until, wait } from './real-relay';

const TXID = 'ab'.repeat(32);
const keyOf = (k: PrivateKey) => k.toPublicKey().toString();
const [first, second] = [PrivateKey.fromRandom(), PrivateKey.fromRandom()];
const to = PrivateKey.fromRandom().toAddress();
const script = new P2PKH().lock(to).toHex();
const errorOf = (p: Promise<unknown>) => p.then(() => { throw new Error('it was paid'); }, (e: PaymentError & { code: string }) => e);

/** A wallet in this browser. `open`: the person changes account in it. */
function browserWallet() {
  let pw = new ProtoWallet(first);
  const calls: string[] = [];
  const createAction = vi.fn(async () => (calls.push('createAction'), { txid: TXID }));
  const identity = vi.fn(async () => pw.getPublicKey({ identityKey: true }));
  const wallet = {
    createAction,
    signAction: createAction,
    isAuthenticated: async () => ({ authenticated: true }),
    createSignature: (a: Parameters<ProtoWallet['createSignature']>[0]) => pw.createSignature(a),
    getPublicKey: async (a: { identityKey?: true }) => {
      calls.push(a.identityKey ? 'identity' : 'key');
      return a.identityKey ? identity() : pw.getPublicKey(a);
    },
  } as unknown as WalletInterface;
  return { wallet, calls, createAction, identity, open: (k: PrivateKey) => void (pw = new ProtoWallet(k)) };
}
const connected = async () => {
  const w = browserWallet();
  await brc100Option(w.wallet, { id: 'x', name: 'x' }).connect();
  w.calls.length = 0;
  return w;
};

describe('a wallet in this browser', () => {
  afterEach(() => void vi.useRealTimers());

  it('the same account: asked right before, once, and paid', async () => {
    const w = await connected();
    await expect(pay(w.wallet, { to, sats: 5 })).resolves.toMatchObject({ txid: TXID });
    expect(w.calls).toEqual(['identity', 'createAction']);
  });

  const ways: [string, (w: WalletInterface) => Promise<unknown>][] = [
    ['pay', (w) => pay(w, { to, sats: 5 })],
    ['pay, to an identity key', (w) => pay(w, { to: keyOf(PrivateKey.fromRandom()), sats: 5 })],
    ['tip', (w) => tip(w, { to, sats: 5 })],
    ['buyToken', (w) => buyToken(w, { token: '$X', amount: 1, quote: async () => ({ outputs: [{ script, satoshis: 5 }] }) })],
  ];
  for (const [name, spend] of ways)
    it(`another account is open: ${name} stops, and says that nothing was sent`, async () => {
      const w = await connected();
      w.open(second);
      for (let i = 0; i < 2; i++) {
        const e = await errorOf(spend(w.wallet));
        expect(e).toBeInstanceOf(PaymentError);
        expect(e).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
      }
      expect(w.createAction).not.toHaveBeenCalled();
      w.open(first); // changed back
      await expect(spend(w.wallet)).resolves.toBeTruthy();
    });

  it('changed while the payment was being prepared: stopped too', async () => {
    const w = await connected();
    const resolvePaymail = async () => (w.open(second), { outputs: [{ script, satoshis: 5 }] });
    expect(await errorOf(pay(w.wallet, { to: 'a@example.com', sats: 5 }, { resolvePaymail }))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    expect(w.createAction).not.toHaveBeenCalled();
  });

  it('the question fails, or its answer is no key: nothing is sent', async () => {
    const w = await connected();
    w.identity.mockRejectedValueOnce(new Error('socket hang up'));
    expect(await errorOf(pay(w.wallet, { to, sats: 5 }))).toMatchObject({ code: 'WALLET_ERROR', maybeSent: false });
    w.identity.mockResolvedValueOnce({ publicKey: '' });
    expect(await errorOf(pay(w.wallet, { to, sats: 5 }))).toMatchObject({ code: 'WALLET_ERROR', maybeSent: false });
    expect(w.createAction).not.toHaveBeenCalled();
  });

  it('the question isn’t answered in time: nothing is sent, also when the answer comes later', async () => {
    const w = await connected();
    vi.useFakeTimers();
    let late = (_: { publicKey: string }) => {};
    w.identity.mockReturnValueOnce(new Promise((r) => (late = r)));
    const e = errorOf(pay(w.wallet, { to, sats: 5 }));
    await vi.advanceTimersByTimeAsync(ACCOUNT_ANSWER_MS + 1);
    expect(await e).toMatchObject({ code: 'WALLET_ERROR', maybeSent: false });
    late({ publicKey: keyOf(first) });
    await vi.advanceTimersByTimeAsync(1000);
    expect(w.createAction).not.toHaveBeenCalled();
  });

  it('the payment itself was asked for and its answer was lost: it may have been sent', async () => {
    const w = await connected();
    w.createAction.mockRejectedValueOnce(new Error('socket hang up'));
    expect(await errorOf(pay(w.wallet, { to, sats: 5 }))).toMatchObject({ code: 'WALLET_ERROR', maybeSent: true });
    expect(w.createAction).toHaveBeenCalledTimes(1);
  });

  it('connected by signing in; a sign-in the site refuses changes nothing', async () => {
    const w = browserWallet();
    const challenge = async () => ({ nonce: 'n', keyID: 'n', message: 'hello' });
    await signInWithBwalletX({ wallet: w.wallet, challenge });
    w.open(second);
    await expect(signInAndVerify({ wallet: w.wallet, challenge, verify: async () => ({ ok: false }) })).rejects.toThrow();
    expect(await errorOf(pay(w.wallet, { to, sats: 5 }))).toMatchObject({ code: 'ANOTHER_WALLET' });
    await signInAndVerify({ wallet: w.wallet, challenge, verify: async () => ({}) });
    await expect(pay(w.wallet, { to, sats: 5 })).resolves.toBeTruthy();
  });

  it('disconnected: it doesn’t pay until somebody is connected again, and other wallets keep their account', async () => {
    const [w, other] = [await connected(), await connected()];
    const own = guarded(w.wallet);
    await endResume();
    await clearPairing();
    for (const one of [w, other]) one.open(second);
    for (const one of [w.wallet, own, other.wallet]) expect(await errorOf(pay(one, { to, sats: 5 }))).toMatchObject({ code: 'ANOTHER_WALLET' });
    for (const one of [w, other]) one.open(first);
    connectedAs(w.wallet, null);
    for (const call of [() => pay(w.wallet, { to, sats: 5 }), () => own.createAction({ description: 'hello' }), () => confirmAccount(w.wallet)])
      expect(await errorOf(call())).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    expect(w.createAction).not.toHaveBeenCalled();
    await expect(pay(other.wallet, { to, sats: 5 })).resolves.toBeTruthy();
    await brc100Option(w.wallet, { id: 'x', name: 'x' }).connect();
    await expect(pay(own, { to, sats: 5 })).resolves.toBeTruthy();
  });

  it('the page changes who is connected while the wallet is asked: stopped', async () => {
    for (const to_ of [keyOf(second), null]) {
      const w = await connected();
      w.identity.mockImplementationOnce(async () => (connectedAs(w.wallet, to_), { publicKey: keyOf(first) }));
      expect(await errorOf(pay(w.wallet, { to, sats: 5 }))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
      expect(w.createAction).not.toHaveBeenCalled();
    }
  });

  it('…at once when the answer comes: it isn’t taken as confirmed', async () => {
    const answer = async () => ({ publicKey: keyOf(first) });
    await expect(askAccount(answer, keyOf(first), () => keyOf(first))).resolves.toBeTypeOf('number');
    expect(await errorOf(askAccount(answer, keyOf(first), () => keyOf(second)))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
  });

  it('…and at the last moment, after the answer', async () => {
    const w = await connected();
    const go = await confirmed(w.wallet);
    expect(go).not.toThrow();
    connectedAs(w.wallet, keyOf(second));
    expect(go).toThrow(expect.objectContaining({ code: 'ANOTHER_WALLET', maybeSent: false }));
  });

  it('signed in or disconnected while a connect asks who it is: the connect doesn’t undo that', async () => {
    const w = await connected();
    w.identity.mockImplementationOnce(async () => (connectedAs(w.wallet, null), { publicKey: keyOf(first) }));
    await brc100Option(w.wallet, { id: 'x', name: 'x' }).connect();
    expect(await errorOf(pay(w.wallet, { to, sats: 5 }))).toMatchObject({ code: 'ANOTHER_WALLET' });
  });

  it('the question fails with a code that would leave a payment unclear: no payment was asked for, so nothing was sent', async () => {
    const w = await connected();
    const fails = async (code: string, message: string) => {
      w.identity.mockRejectedValueOnce(Object.assign(new Error(message), { code }));
      const e = await errorOf(pay(w.wallet, { to, sats: 5 }));
      expect(w.createAction).not.toHaveBeenCalled();
      return e;
    };
    for (const code of ['ERR_WALLET_UNAVAILABLE', 'ERR_WALLET_UNREACHABLE', 'ERR_UNCERTAIN_DELIVERY']) expect(await fails(code, 'x')).toMatchObject({ code: 'WALLET_ERROR', maybeSent: false });
    for (const code of ['ERR_WALLET_UNAVAILABLE', 'ERR_PERMISSION_DENIED']) expect(await fails(code, 'User dismissed the unlock request')).toMatchObject({ code: 'WALLET_REJECTED', maybeSent: false });
  });

  it('a slow answer: asked again before it pays, and not for ever', async () => {
    const w = await connected();
    vi.useFakeTimers();
    const slowly = () => new Promise<{ publicKey: string }>((r) => setTimeout(() => r({ publicKey: keyOf(first) }), CONFIRMED_MS + 1));
    // The person changes account while the first answer is on its way.
    w.identity.mockImplementationOnce(() => (w.open(second), slowly()));
    const changed = errorOf(pay(w.wallet, { to, sats: 5 }));
    await vi.advanceTimersByTimeAsync(CONFIRMED_MS * 2);
    expect(await changed).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    w.open(first);
    w.calls.length = 0;
    w.identity.mockImplementation(slowly);
    const never = errorOf(pay(w.wallet, { to, sats: 5 }));
    await vi.advanceTimersByTimeAsync(CONFIRMED_MS * (ASK_TIMES + 2));
    expect(await never).toMatchObject({ code: 'WALLET_ERROR', maybeSent: false });
    expect(w.calls).toEqual(Array(ASK_TIMES).fill('identity'));
    expect(w.createAction).not.toHaveBeenCalled();
  });

  it('the wallet that the provider gives says whether a payment may have been sent, when the wallet’s code does', async () => {
    const fails = (code?: string) => {
      const wallet = { createAction: async () => Promise.reject(Object.assign(new Error('x'), { ...(code && { code }) })) } as unknown as WalletInterface;
      return guarded(wallet).createAction({ description: 'x' }).catch((e: { maybeSent?: boolean }) => e.maybeSent);
    };
    expect(await fails('ERR_UNCERTAIN_DELIVERY')).toBe(true);
    expect(await fails('WERR_NOT_ACTIVE')).toBe(false);
    expect(await fails()).toBeUndefined();
  });

  it('a page’s own calls: confirmAccount, or a wallet that does it by itself', async () => {
    const w = browserWallet();
    await confirmAccount(w.wallet); // nobody is connected: nothing to compare
    expect(w.calls).toEqual([]);
    connectedAs(w.wallet, keyOf(first).toUpperCase());
    const own = guarded(w.wallet);
    expect(guarded(w.wallet)).toBe(own);
    await own.createAction({ description: 'hello' });
    await pay(own, { to, sats: 5 });
    expect(w.calls).toEqual(['identity', 'createAction', 'identity', 'createAction']);
    w.open(second);
    for (const call of [() => confirmAccount(w.wallet), () => own.createAction({ description: 'hello' }), () => own.signAction({ reference: '', spends: {} })])
      expect(await errorOf(call())).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    expect(w.createAction).toHaveBeenCalledTimes(2);
  });
});

describe('a paired wallet', () => {
  let relay: Awaited<ReturnType<typeof relayHere>>;
  const wallets: { close(): void }[] = [];
  beforeEach(async () => void (relay = await relayHere()));
  afterEach(async () => {
    vi.restoreAllMocks();
    wallets.splice(0).forEach((w) => w.close());
    await relay.stop();
  });
  const paired = async (o: Parameters<typeof pairedHere>[1] = {}, more: Parameters<typeof pairedHere>[2] = {}) => {
    const p = await pairedHere(relay, { root: first, ...o }, more, memory());
    wallets.push(p.A);
    await p.A.getPublicKey({ identityKey: true }); // the page asks who it is
    p.phone.requests.length = p.phone.ids.length = 0;
    return p;
  };
  /** `wallet` can change while it runs: the wallet was updated, or another build has the pairing. */
  const pairedLive = async (wallet: { forAccount: boolean }) => paired({ forAccount: () => wallet.forAccount });
  const x = (description = 'hello') => ({ description });
  const order: PayRequest = { to, sats: 5 };

  it('the same account: asked right before, once, and paid', async () => {
    const { A, phone } = await paired();
    await expect(A.createAction(x())).resolves.toBeTruthy();
    await expect(pay(A, order)).resolves.toBeTruthy();
    expect(phone.requests).toEqual(['getPublicKey', 'createAction', 'getPublicKey', 'createAction']);
  });

  it('another account is open: nothing is sent, however often it is tried', async () => {
    const { A, phone } = await paired();
    phone.open(second);
    const toKey = { to: keyOf(PrivateKey.fromRandom()), sats: 5 };
    for (const call of [() => A.createAction(x()), () => pay(A, order), () => pay(A, toKey), () => pay(A, toKey)])
      expect(await errorOf(call())).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    expect(phone.spends).toEqual([]);
    phone.open(first);
    await expect(pay(A, toKey)).resolves.toMatchObject({ remittance: { senderIdentityKey: keyOf(first) } });
  });

  it('the page asks for the key while another account is open: that doesn’t change who pays', async () => {
    const { A, phone, tab, stored } = await paired();
    phone.open(second);
    await expect(A.getPublicKey({ identityKey: true })).resolves.toEqual({ publicKey: keyOf(second) });
    expect(await errorOf(A.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    const B = await tab();
    wallets.push(B);
    await B.getPublicKey({ identityKey: true });
    expect(await errorOf(B.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    expect(stored()).toMatchObject({ id: keyOf(first) });
    expect(phone.spends).toEqual([]);
  });

  it('…connecting again does', async () => {
    const { A, phone, storage } = await paired();
    phone.open(second);
    await brc100Option(A, { id: 'x', name: 'x' }).connect();
    await expect(A.createAction(x())).resolves.toBeTruthy();
    A.close();
    phone.open(first);
    const { wallet } = await connectBwalletX({ pairing: { storage, socket: relay.siteSocket, onLink: () => {}, onCode: () => {} } });
    wallets.push(wallet as never);
    // The page hasn't asked who it is yet, and a payment's own question isn't that.
    for (let i = 0; i < 2; i++) expect(await errorOf(wallet.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET' });
    await wallet.getPublicKey({ identityKey: true });
    await expect(wallet.createAction(x())).resolves.toBeTruthy();
  });

  it('the page changes who is connected while the payment gets ready to go: stopped', async () => {
    const { A, phone } = await paired();
    const real = crypto.subtle.encrypt.bind(crypto.subtle);
    let sealed = 0;
    vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...a) => {
      const site = new TextDecoder().decode((a[0] as AesGcmParams).additionalData as Uint8Array).startsWith('site');
      if (site && ++sealed === 2) connectedAs(A, keyOf(second));
      return real(...a);
    });
    expect(await errorOf(A.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    expect(phone.requests).toEqual(['getPublicKey']);
  });

  describe('connecting again may take another account', () => {
    const again = async (o: Parameters<typeof paired>[0] = {}) => {
      const p = await paired(o);
      p.phone.open(second);
      p.A.close();
      const { wallet } = await connectBwalletX({ pairing: { storage: p.storage, socket: relay.siteSocket, callTimeoutMs: 300, onLink: () => {}, onCode: () => {} } });
      wallets.push(wallet as never);
      const stops = async () => expect(await errorOf(wallet.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
      return { ...p, wallet, ask: () => wallet.getPublicKey({ identityKey: true }), stops };
    };
    it('…but not after its question failed', async () => {
      const refuse: Record<string, { code: string; message: string }> = {};
      const { ask, stops } = await again({ refuse });
      refuse.getPublicKey = { code: 'WERR', message: 'no' };
      await expect(ask()).rejects.toThrow('no');
      delete refuse.getPublicKey;
      await ask();
      await stops();
    });
    it('…nor after it wasn’t answered in time', async () => {
      const slow: string[] = [];
      const { ask, stops } = await again({ slow });
      slow.push('getPublicKey');
      await expect(ask()).rejects.toMatchObject({ code: 'NO_ANSWER' });
      slow.length = 0;
      await ask();
      await stops();
    });
    it('…nor when somebody was known in another way first', async () => {
      const { wallet, ask, stops } = await again();
      provedIdentity(wallet, keyOf(first));
      await ask();
      await stops();
    });
    it('…nor much later', async () => {
      const { ask, stops } = await again();
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + CONFIRMED_MS + 1000);
      await ask();
      clock.mockRestore();
      await stops();
    });
  });

  describe('that checks the account itself (forAccount in its ready)', () => {
    const last = (p: Awaited<ReturnType<typeof paired>>) => p.phone.raw.at(-1)!;

    it('one message: the payment, with the account beside what is paid', async () => {
      const p = await paired({ forAccount: true });
      expect(p.stored()).toMatchObject({ fa: 1 });
      await expect(p.A.createAction(x())).resolves.toBeTruthy();
      expect(last(p)).toEqual({ t: 'req', id: p.phone.ids[0], action: 'createActionFor', params: x(), forAccount: keyOf(first), until: expect.any(Number) });
      const left = last(p).until! - Date.now() / 1000; // the site waits 20 seconds here, and never less than it says
      expect(left).toBeGreaterThan(17);
      expect(left).toBeLessThanOrEqual(20);
      await p.A.signAction({ reference: 'r', spends: {} });
      expect(last(p)).toMatchObject({ action: 'signActionFor', params: { reference: 'r', spends: {} }, forAccount: keyOf(first) });
      const B = await p.tab(); // after a reload, and through the tab that is connected
      wallets.push(B);
      await expect(pay(B, order)).resolves.toBeTruthy();
      expect(last(p)).toMatchObject({ action: 'createActionFor', forAccount: keyOf(first), until: expect.any(Number) });
      expect(p.phone.requests).toEqual(['createActionFor', 'signActionFor', 'createActionFor']);
      await p.A.getPublicKey({ identityKey: true });
      expect('forAccount' in last(p)).toBe(false);
    });

    it('it refuses: nothing was sent, and the pairing stays', async () => {
      const p = await paired({ forAccount: true });
      p.phone.open(second);
      const { c } = p.stored();
      for (const call of [() => p.A.createAction(x()), () => pay(p.A, order)]) expect(await errorOf(call())).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
      expect(p.phone.spends).toEqual([]);
      expect(p.phone.requests).toEqual(['createActionFor', 'createActionFor']);
      expect([p.stored().c, p.phone.closed]).toEqual([c, undefined]);
      p.phone.open(first);
      await expect(p.A.createAction(x())).resolves.toBeTruthy();
    });

    it('it can’t read the request: nothing was sent', async () => {
      const refuse = { createActionFor: { code: 'ERR_INVALID_REQUEST', message: 'forAccount is not an identity key' } };
      const { A } = await paired({ forAccount: true, refuse });
      expect(await errorOf(A.createAction(x()))).toMatchObject({ code: 'ERR_INVALID_REQUEST', maybeSent: false });
      expect(await errorOf(pay(A, order))).toMatchObject({ code: 'WALLET_ERROR', maybeSent: false });
    });

    it('too late for the wallet: nothing was sent', async () => {
      const { A } = await paired({ forAccount: true, refuse: { createActionFor: { code: 'EXPIRED', message: 'The site has stopped waiting.' } } });
      expect(await errorOf(A.createAction(x()))).toMatchObject({ code: 'EXPIRED', maybeSent: false });
      expect(await errorOf(pay(A, order))).toMatchObject({ code: 'WALLET_ERROR', maybeSent: false });
    });

    describe('an older wallet has the pairing when the payment comes, and nobody knew', () => {
      const old = async () => {
        const wallet = { forAccount: true };
        const p = await pairedLive(wallet);
        wallet.forAccount = false;
        return p;
      };
      it('another account is open: it refuses, is asked, and the payment stops', async () => {
        const p = await old();
        p.phone.open(second);
        expect(await errorOf(pay(p.A, order))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
        expect(p.phone.requests).toEqual(['createActionFor', 'getPublicKey']);
        expect(p.phone.spends).toEqual([]);
        expect(p.stored()).not.toHaveProperty('fa');
      });
      it('the right account: paid once, and the next one is asked first at once', async () => {
        const p = await old();
        await expect(pay(p.A, order)).resolves.toBeTruthy();
        expect(p.phone.requests).toEqual(['createActionFor', 'getPublicKey', 'createAction']);
        expect(p.phone.spends).toHaveLength(1);
        const [named, , plain] = p.phone.raw.slice(-3);
        expect(plain!.params).toEqual(named!.params);
        for (const k of ['forAccount', 'until']) expect(plain).not.toHaveProperty(k);
        await p.A.signAction({ reference: 'r', spends: {} });
        expect(p.phone.requests.slice(3)).toEqual(['getPublicKey', 'signAction']);
      });
      it('the page connects as somebody else before that refusal comes: nobody pays', async () => {
        for (const [now, open] of [[keyOf(second), second], [keyOf(second), first], [null, first]] as const) {
          const p = await old();
          p.phone.requests.length = 0;
          const refuse = p.phone.ws!.send.bind(p.phone.ws);
          // Between the payment that names its account and the answer to it.
          p.phone.ws!.send = (f) => { connectedAs(p.A, now); p.phone.open(open); refuse(f); };
          expect(await errorOf(pay(p.A, order))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
          expect(p.phone.requests).toEqual(['createActionFor']);
          expect(p.phone.spends).toEqual([]);
        }
      });
      it('…also when it goes through another tab', async () => {
        const p = await old();
        const B = await p.tab();
        wallets.push(B);
        await expect(B.createAction(x())).resolves.toBeTruthy();
        expect(p.phone.requests).toEqual(['createActionFor', 'getPublicKey', 'createAction']);
        expect(p.phone.spends).toHaveLength(1);
      });
    });

    it('any other error is no refusal: the ordinary payment doesn’t follow', async () => {
      const p = await paired({ forAccount: true, refuse: { signActionFor: { code: 'ERR_UNKNOWN', message: 'something went wrong' } } });
      const e = await errorOf(p.A.signAction({ reference: 'r', spends: {} }));
      expect(e).toMatchObject({ code: 'ERR_UNKNOWN' });
      expect(e).not.toHaveProperty('maybeSent');
      expect(p.phone.requests).toEqual(['signActionFor']);
      expect(p.stored()).toMatchObject({ fa: 1 });
    });

    it('a wallet that doesn’t say so is asked first, also when its plain hello says it', async () => {
      const { A, phone, stored } = await paired({ helloForAccount: true });
      expect(stored()).not.toHaveProperty('fa');
      await expect(A.createAction(x())).resolves.toBeTruthy();
      expect(phone.requests).toEqual(['getPublicKey', 'createAction']);
      expect(phone.raw.at(-1)).not.toHaveProperty('forAccount');
      phone.open(second);
      expect(await errorOf(A.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
      expect(phone.spends).toHaveLength(1);
    });

    it('it comes back without it, then with it: each ready counts', async () => {
      const wallet = { forAccount: true };
      const p = await pairedLive(wallet);
      wallet.forAccount = false;
      await p.phone.ready();
      await until(() => !('fa' in p.stored()));
      p.phone.open(second);
      expect(await errorOf(p.A.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
      expect(p.phone.requests).toEqual(['getPublicKey']);
      expect(p.phone.spends).toEqual([]);
      wallet.forAccount = true;
      p.phone.open(first);
      await p.phone.ready();
      await until(() => 'fa' in p.stored());
      await expect(p.A.createAction(x())).resolves.toBeTruthy();
      expect(p.phone.requests).toEqual(['getPublicKey', 'createActionFor']);
    });

    it('…while a payment gets ready to go: it is asked first after all', async () => {
      const wallet = { forAccount: true };
      const p = await pairedLive(wallet);
      const real = crypto.subtle.encrypt.bind(crypto.subtle);
      let go: (() => void) | undefined;
      vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...a) => {
        const site = new TextDecoder().decode((a[0] as AesGcmParams).additionalData as Uint8Array).startsWith('site');
        if (site && !go) await new Promise<void>((r) => (go = r));
        return real(...a);
      });
      const e = errorOf(p.A.createAction(x()));
      await until(() => go);
      wallet.forAccount = false;
      p.phone.open(second);
      await p.phone.ready();
      await until(() => !('fa' in p.stored()));
      go!();
      expect(await e).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
      expect(p.phone.requests).toEqual(['getPublicKey']);
    });

    describe('with a storage that takes its time', () => {
      const KEY = 'bwalletx.connect.pairing.v1';
      /** Reads give what was there when they began (`early`) or when they end; each read and write takes the next of these. */
      const slowly = (m: Map<string, string>, reads: number[], writes: number[], early: boolean) => {
        let [r, w, busy] = [0, 0, 0];
        const take = async (ms: number) => { busy++; await wait(ms); busy--; };
        const storage: PairStorage = {
          getItem: async (k) => {
            const was = m.get(k) ?? null;
            await take(reads[r++ % reads.length]!);
            return early ? was : (m.get(k) ?? null);
          },
          setItem: async (k, v) => { await take(writes[w++ % writes.length]!); m.set(k, v); },
          removeItem: async (k) => void m.delete(k),
        };
        return { storage, idle: async () => { for (let quiet = 0; quiet < 5; quiet = busy ? 0 : quiet + 1) await wait(10); } };
      };
      const times: [string, number[], number[]][] = [
        ['slow reads', [80], [0]],
        ['slow writes', [0], [80]],
        ['reads that overtake each other', [90, 5, 40], [10]],
        ['writes that overtake each other', [5], [90, 5, 40]],
        ['both', [60, 0, 90, 10], [70, 0, 20]],
      ];
      for (const early of [true, false])
        for (const [what, reads, writes] of times)
          it(`${what}, ${early ? 'as it was' : 'as it is'}: a wallet that comes back without it is asked first`, async () => {
            const wallet = { forAccount: true };
            const mem = memory();
            const slow = slowly(mem.m, reads, writes, early);
            const p = await pairedHere(relay, { root: first, forAccount: () => wallet.forAccount }, { storage: slow.storage }, mem);
            wallets.push(p.A);
            await p.A.getPublicKey({ identityKey: true });
            await slow.idle();
            expect(mem.stored()).toMatchObject({ fa: 1 });
            await p.A.createAction(x());
            p.phone.requests.length = p.phone.spends.length = 0;
            wallet.forAccount = false;
            p.phone.open(second);
            await p.phone.ready();
            await p.phone.ws!.send(JSON.stringify(await p.phone.sealer!.seal({ t: 'ping' }))); // another frame, so another write
            for (const ms of [15, 30, 60]) {
              await wait(ms);
              expect(await errorOf(p.A.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
            }
            expect(p.phone.spends).toEqual([]);
            expect(new Set(p.phone.requests)).toEqual(new Set(['getPublicKey']));
            // What is left in the storage says the same, for the next page.
            await slow.idle();
            expect(mem.stored()).not.toHaveProperty('fa');
            p.A.close();
            const next = (await restorePairing({ storage: slow.storage, socket: relay.siteSocket }))!;
            wallets.push(next);
            expect(await errorOf(next.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
          });

      it('the write from just before that ready would land last: the storage still ends without it', async () => {
        const wallet = { forAccount: true };
        const mem = memory();
        const writes = [0];
        const slow = slowly(mem.m, [0], writes, true);
        const p = await pairedHere(relay, { root: first, forAccount: () => wallet.forAccount }, { storage: slow.storage }, mem);
        wallets.push(p.A);
        await slow.idle();
        const began: string[] = [];
        const set = slow.storage.setItem;
        slow.storage.setItem = (k, v) => { writes[0] = began.push(v) === 1 ? 100 : 0; return set(k, v); };
        // One that is on its way when the ready comes, and nothing after it.
        await p.phone.ws!.send(JSON.stringify(await p.phone.sealer!.seal({ t: 'ping' })));
        await until(() => began.length === 1);
        wallet.forAccount = false;
        await p.phone.ready();
        await wait(200);
        await slow.idle();
        expect(began[0]).toContain('"fa":1');
        expect(mem.stored()).not.toHaveProperty('fa');
      });

      it('a later ready that another tab heard and stored is taken; an earlier one isn’t', async () => {
        const wallet = { forAccount: false };
        const p = await pairedLive(wallet);
        const { fh } = p.stored() as unknown as { fh: number };
        const store = (more: object) => p.m.set(KEY, JSON.stringify({ ...p.stored(), fa: 1, ...more }));
        for (const [when, first_] of [[fh - 1, 'getPublicKey'], [fh, 'getPublicKey'], [undefined, 'getPublicKey'], [fh + 1, 'createActionFor']] as const) {
          store({ fh: when });
          wallet.forAccount = first_ === 'createActionFor';
          p.phone.requests.length = 0;
          await p.A.createAction(x());
          expect([when, p.phone.requests[0]]).toEqual([when, first_]);
        }
      });
    });

    it('…and the tab that sends knows it before the tab that asks does', async () => {
      const wallet = { forAccount: true };
      const p = await pairedLive(wallet);
      const B = await p.tab();
      wallets.push(B);
      // B is on its way, with what it knew, when the wallet comes back without it.
      const post = BroadcastChannel.prototype.postMessage;
      let held: (() => void) | undefined;
      vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation(function (this: BroadcastChannel, m: { t: string }) {
        if (m.t !== 'hand' || held) return post.call(this, m);
        held = () => post.call(this, m);
      });
      const e = errorOf(B.createAction(x()));
      await until(() => held);
      wallet.forAccount = false;
      p.phone.open(second);
      await p.phone.ready();
      await until(() => !('fa' in p.stored()));
      held!();
      expect(await e).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
      expect(p.phone.spends).toEqual([]);
      expect(p.phone.requests).toEqual(['getPublicKey']);
    });
  });

  it('a slow answer: asked again before it pays', async () => {
    const slow: string[] = [];
    const { A, phone, answer } = await paired({ slow });
    slow.push('getPublicKey');
    const e = errorOf(A.createAction(x()));
    await until(() => phone.ids.length === 1);
    await wait(CONFIRMED_MS + 100);
    phone.open(second); // after the wallet looked, and before its answer came
    slow.length = 0;
    await answer(0, { publicKey: keyOf(first) });
    expect(await e).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    expect(phone.requests).toEqual(['getPublicKey', 'getPublicKey']);
  }, 20_000);

  it('…after the page was loaded again, and from a tab that sends through another one', async () => {
    const { A, phone, tab } = await paired();
    const B = await tab();
    wallets.push(B);
    await expect(B.createAction(x())).resolves.toBeTruthy();
    phone.open(second);
    expect(await errorOf(B.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    A.close();
    expect(await errorOf(B.createAction(x()))).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    expect(phone.spends).toHaveLength(1);
  });

  it('the question fails: nothing is sent', async () => {
    const refuse: Record<string, { code: string; message: string }> = {};
    const { A, phone } = await paired({ refuse });
    refuse.getPublicKey = { code: 'WERR', message: 'it is locked' };
    expect(await errorOf(A.createAction(x()))).toMatchObject({ code: 'WERR', maybeSent: false });
    expect(await errorOf(pay(A, order))).toMatchObject({ code: 'WALLET_ERROR', maybeSent: false });
    expect(phone.spends).toEqual([]);
  });

  it('the question isn’t answered in time: nothing is sent', async () => {
    const slow: string[] = [];
    const { A, phone } = await paired({ slow }, { callTimeoutMs: 300 });
    slow.push('getPublicKey');
    expect(await errorOf(A.createAction(x()))).toMatchObject({ code: 'NO_ANSWER', maybeSent: false });
    expect(await errorOf(pay(A, order))).toMatchObject({ code: 'WALLET_ERROR', maybeSent: false });
    await wait(100);
    expect(phone.spends).toEqual([]);
  });

  it('the payment went to the wallet and no answer came: it may have been sent', async () => {
    const { A, phone } = await paired({ slowActions: true }, { callTimeoutMs: 300 });
    expect(await errorOf(A.createAction(x()))).toMatchObject({ code: 'NO_ANSWER_MAYBE_SENT', maybeSent: true });
    expect(await errorOf(pay(A, order))).toMatchObject({ code: 'WALLET_ERROR', maybeSent: true });
    expect(phone.spends).toHaveLength(2);
  });

  it('the pairing ended before anything was sent: it says so', async () => {
    const { A, phone } = await paired();
    await A.forget();
    expect(await errorOf(pay(A, order))).toMatchObject({ code: 'WALLET_ERROR', maybeSent: false });
    expect(phone.spends).toEqual([]);
  });

  it('a payment that couldn’t go for a while: the account is asked for again before it goes', async () => {
    const slow: string[] = [];
    const { A, phone } = await paired({ slow });
    // The payment itself takes too long to get ready, and the person changes account meanwhile.
    const real = crypto.subtle.encrypt.bind(crypto.subtle);
    let sealed = 0;
    let go = () => {};
    vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...a) => {
      const site = new TextDecoder().decode((a[0] as AesGcmParams).additionalData as Uint8Array).startsWith('site');
      if (site && ++sealed === 2) await new Promise<void>((r) => (go = r));
      return real(...a);
    });
    const e = errorOf(A.createAction(x()));
    await until(() => sealed === 2);
    phone.open(second);
    await wait(10_200);
    go();
    expect(await e).toMatchObject({ code: 'ANOTHER_WALLET', maybeSent: false });
    expect(phone.requests).toEqual(['getPublicKey', 'getPublicKey']);
  }, 20_000);
});
