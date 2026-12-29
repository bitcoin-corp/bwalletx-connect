import { PrivateKey } from '@bsv/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pairBwalletX, restorePairing, type PairStorage } from '../src/pair';
import { SEAL_LIMIT, Sealer, deriveSession, isSealed, newChannel, type PairMessage, type SealedFrame } from '../src/protocol';
import { pay, type PaymentError } from '../src/pay';
import { WALLET_FAILURES } from './wallet-errors';
import { FakeRelay } from './fake-relay';
import { fakePhone, type FakePhoneOptions } from './phone';

const ORIGIN = 'https://example.com';

const memory = (later = false) => {
  const m = new Map<string, string>();
  const as = <T,>(v: T) => (later ? wait(1).then(() => v) : v);
  const storage: PairStorage = { getItem: (k) => as(m.get(k) ?? null), setItem: (k, v) => as(void m.set(k, v)) as void, removeItem: (k) => as(void m.delete(k)) as void };
  const stored = () => JSON.parse([...m.values()][0]) as { sent: number; lastSeen: number };
  return { m, storage, stored };
};

const paired = async (opts: FakePhoneOptions = {}, callTimeoutMs = 600, storage: PairStorage | null = null) => {
  const relay = new FakeRelay(ORIGIN);
  let phone!: ReturnType<typeof fakePhone>;
  const wallet = await pairBwalletX({
    origin: ORIGIN,
    storage,
    socket: relay.socket,
    callTimeoutMs,
    onCode: () => {},
    onLink: (link) => setTimeout(() => (phone = fakePhone(link, relay.socket, PrivateKey.fromRandom(), opts)), 0),
  });
  /** The site's end of the socket, and the numbers of the sealed frames it sends from now on. */
  const site = () => [...relay.channels.values()][0].site!;
  const numbers: number[] = [];
  const watch = () => {
    const ws = site();
    const send = ws.send.bind(ws);
    ws.send = (data: string) => {
      const f = JSON.parse(data);
      if (isSealed(f)) numbers.push(f.s);
      send(data);
    };
  };
  return { relay, phone, wallet, site, numbers, watch };
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rising = (n: number[]) => n.every((x, i) => i === 0 || x > n[i - 1]);
const codeOf = (r: PromiseSettledResult<unknown>) => (r.status === 'rejected' ? (r.reason as { code?: string }).code : 'ok');

/** The next encryptions take this long, in turn; 'fails' is one that throws. */
const slowEncrypt = (...ms: (number | 'fails' | 'never')[]) => {
  const real = crypto.subtle.encrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...a) => {
    const next = ms.shift();
    if (next === 'fails') throw new Error('could not encrypt');
    if (next === 'never') return new Promise<ArrayBuffer>(() => {});
    if (next) await wait(next);
    return real(...a);
  });
};
const slowDecrypt = (...ms: number[]) => {
  const real = crypto.subtle.decrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...a) => {
    const next = ms.shift();
    if (next) await wait(next);
    return real(...a);
  });
};

const LIMIT = SEAL_LIMIT.ms;
afterEach(() => {
  vi.restoreAllMocks();
  SEAL_LIMIT.ms = LIMIT;
});

describe('messages go out in the order they were made', () => {
  it('two calls made together, and the first takes longer to encrypt: both reach the wallet', async () => {
    const { phone, wallet } = await paired();
    slowEncrypt(40, 0);
    const both = await Promise.allSettled([wallet.getPublicKey({ identityKey: true }), wallet.createAction({ description: 'x' })]);
    expect(phone.requests).toEqual(['getPublicKey', 'createAction']);
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
  });

  it('a spend that takes longer to encrypt than the read after it reaches the wallet', async () => {
    const { phone, wallet } = await paired();
    slowEncrypt(40, 0);
    const both = await Promise.allSettled([wallet.createAction({ description: 'x' }), wallet.getPublicKey({ identityKey: true })]);
    expect(phone.requests).toEqual(['createAction', 'getPublicKey']);
    expect(both.map((r) => (r.status === 'rejected' ? (r.reason as { code?: string }).code : 'ok'))).toEqual(['ok', 'ok']);
  });

  it('one message that fails does not hold up the ones after it', async () => {
    const { phone, wallet, numbers, watch } = await paired();
    watch();
    slowEncrypt('fails', 20, 0);
    const all = await Promise.allSettled([
      wallet.getPublicKey({ identityKey: true }),
      wallet.createAction({ description: 'x' }),
      wallet.getPublicKey({ identityKey: true }),
    ]);
    expect(all.map(codeOf)).toEqual(['NO_ANSWER', 'ok', 'ok']);
    expect(phone.requests).toEqual(['createAction', 'getPublicKey']);
    expect(rising(numbers)).toBe(true);
  });

  it('a socket that throws on one message still takes the next', async () => {
    const { phone, wallet, site } = await paired();
    const ws = site();
    const send = ws.send.bind(ws);
    ws.send = () => {
      ws.send = send;
      throw new Error('busy');
    };
    const all = await Promise.allSettled([wallet.getPublicKey({ identityKey: true }), wallet.createAction({ description: 'x' })]);
    expect(all.map(codeOf)).toEqual(['NO_ANSWER', 'ok']);
    expect(phone.requests).toEqual(['createAction']);
  });

  it('a call that was given up while it waited its turn is not sent afterwards', async () => {
    const { phone, wallet } = await paired({}, 60);
    slowEncrypt(150, 0);
    const from = Date.now();
    const all = await Promise.allSettled([wallet.getPublicKey({ identityKey: true }), wallet.createAction({ description: 'x' })]);
    expect(Date.now() - from).toBeLessThan(140); // told when its time was up, not when its turn came
    expect(all.map(codeOf)).toEqual(['NO_ANSWER', 'NO_ANSWER']); // not "maybe sent": it never was
    await wait(150);
    expect(phone.requests).toEqual([]);
  });

  it('asking again after the wallet rejoins, with a new call in the middle: all arrive, in order', async () => {
    const { phone, wallet, numbers, watch } = await paired({ slow: ['getPublicKey'] }, 900);
    const read = wallet.getPublicKey({ identityKey: true }).catch(() => 'no answer');
    await wait(20);
    expect(phone.requests).toEqual(['getPublicKey']);
    watch();
    slowEncrypt(0, 60, 0); // the wallet's ready, the read asked again, the spend
    phone.ws!.send(JSON.stringify(await phone.sealer!.seal({ t: 'ready' })));
    await wait(20);
    await expect(wallet.createAction({ description: 'x' })).resolves.toBeTruthy();
    expect(phone.requests).toEqual(['getPublicKey', 'getPublicKey', 'createAction']);
    expect(numbers).toHaveLength(2);
    expect(rising(numbers)).toBe(true);
    await read;
  });

  it('a spend waiting its turn when the wallet rejoins goes out once', async () => {
    const { phone, wallet, numbers, watch } = await paired();
    watch();
    const ready = await phone.sealer!.seal({ t: 'ready' });
    slowEncrypt(60, 0);
    const spend = wallet.createAction({ description: 'x' });
    await wait(10);
    phone.ws!.send(JSON.stringify(ready));
    await expect(spend).resolves.toBeTruthy();
    await wait(40);
    expect(phone.requests).toEqual(['createAction']);
    expect(numbers).toHaveLength(1);
  });

  it('unpairing goes out after what was already on its way', async () => {
    const { wallet, phone, numbers, watch } = await paired();
    watch();
    slowEncrypt(40, 0);
    slowDecrypt(30);
    const spend = wallet.createAction({ description: 'x' }).catch(() => undefined);
    await wait(5);
    await wallet.forget();
    // forget() ends once both are sent; the wallet may still be reading them.
    await vi.waitFor(() => expect(phone.requests).toEqual(['createAction']));
    expect(numbers).toHaveLength(2);
    expect(rising(numbers)).toBe(true);
    await spend;
  });
});

describe('Sealer', () => {
  const pipes = async () => {
    const { key } = await deriveSession(PrivateKey.fromRandom(), PrivateKey.fromRandom().toPublicKey().toString(), newChannel());
    return { site: new Sealer(key, 'site'), wallet: new Sealer(key, 'wallet') };
  };
  const req = (id: string): PairMessage => ({ t: 'req', id, action: 'a', params: {} });
  const idOf = (m: PairMessage | null) => (m && 'id' in m ? m.id : null);

  it('hands frames over one at a time, in the order they were asked for', async () => {
    const { site } = await pipes();
    slowEncrypt(30, 'fails', 0);
    const out: number[] = [];
    const all = await Promise.allSettled(['1', '2', '3'].map((id) => site.send(req(id), (f) => void out.push(f.s))));
    expect(all.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(out).toEqual([1, 3]);
  });

  it('opens overlapping frames in the order they came, and the last number seen only goes up', async () => {
    const { site, wallet } = await pipes();
    const frames: SealedFrame[] = [];
    for (const id of ['1', '2', '3']) frames.push(await wallet.seal(req(id)));
    slowDecrypt(40, 0, 10);
    const got = await Promise.all(frames.map((f) => site.open(f)));
    expect(got.map(idOf)).toEqual(['1', '2', '3']);
    expect(site.counters.lastSeen).toBe(3);
    for (const f of frames) expect(await site.open(f)).toBeNull();
  });

  it('the same frame twice at once opens once', async () => {
    const { site, wallet } = await pipes();
    const f = await wallet.seal(req('1'));
    slowDecrypt(20, 0);
    expect((await Promise.all([site.open(f), site.open(f)])).map(idOf)).toEqual(['1', null]);
  });

  it('a frame that does not open changes nothing and does not hold up the next', async () => {
    const { site, wallet } = await pipes();
    const [a, b] = [await wallet.seal(req('1')), await wallet.seal(req('2'))];
    const got = await Promise.all([site.open({ ...a, s: 9 }), site.open({ s: 1, n: '%', d: '%' }), site.open(a), site.open(b)]);
    expect(got.map(idOf)).toEqual([null, null, '1', '2']);
    expect(site.counters.lastSeen).toBe(2);
  });

  it('restoring older counters never takes it back', async () => {
    const { site, wallet } = await pipes();
    await site.seal(req('1'));
    await site.open(await wallet.seal(req('1')));
    site.restore({ sent: 0, lastSeen: 0 });
    expect(site.counters).toEqual({ sent: 1, lastSeen: 1 });
    site.restore({ sent: 7, lastSeen: 5 });
    expect(site.counters).toEqual({ sent: 7, lastSeen: 5 });
  });
});

describe('one that never finishes', () => {
  it('an encryption that hangs is given up, and the ones after it go', async () => {
    const { phone, wallet } = await paired();
    SEAL_LIMIT.ms = 50;
    slowEncrypt('never', 0, 0);
    const all = await Promise.allSettled([wallet.getPublicKey({ identityKey: true }), wallet.createAction({ description: 'x' }), wallet.getPublicKey({ identityKey: true })]);
    expect(all.map(codeOf)).toEqual(['NO_ANSWER', 'ok', 'ok']);
    expect(phone.requests).toEqual(['createAction', 'getPublicKey']);
  });

  it('one that finishes too late is never sent', async () => {
    const { phone, wallet, numbers, watch } = await paired({}, 300);
    watch();
    SEAL_LIMIT.ms = 30;
    slowEncrypt(120, 0);
    const all = await Promise.allSettled([wallet.createAction({ description: 'x' }), wallet.getPublicKey({ identityKey: true })]);
    await wait(150);
    expect(all.map(codeOf)).toEqual(['NO_ANSWER', 'ok']);
    expect(phone.requests).toEqual(['getPublicKey']);
    expect(rising(numbers)).toBe(true);
  });

  it('a decryption that hangs does not stop the answers after it', async () => {
    const { wallet } = await paired();
    SEAL_LIMIT.ms = 50;
    const real = crypto.subtle.decrypt.bind(crypto.subtle);
    let first = true;
    vi.spyOn(crypto.subtle, 'decrypt').mockImplementation((...a) => {
      // The site's side reads what the wallet sent.
      const fromWallet = new TextDecoder().decode((a[0] as AesGcmParams).additionalData as Uint8Array).startsWith('wallet');
      if (!fromWallet || !first) return real(...a);
      first = false;
      return new Promise<ArrayBuffer>(() => {});
    });
    const all = await Promise.allSettled([wallet.getPublicKey({ identityKey: true }), wallet.createAction({ description: 'x' })]);
    expect(all.map(codeOf)).toEqual(['NO_ANSWER', 'ok']);
  });

  it('forget() removes the pairing all the same, and in good time', async () => {
    const { m, storage } = memory();
    const { wallet } = await paired({}, 60_000, storage);
    slowEncrypt('never', 'never', 'never');
    const spend = wallet.createAction({ description: 'x' });
    const read = wallet.getPublicKey({ identityKey: true });
    await wait(5);
    const from = Date.now();
    await wallet.forget();
    expect(Date.now() - from).toBeLessThan(3_000);
    expect(m.size).toBe(0);
    await expect(spend).rejects.toThrow('This pairing was removed');
    await expect(read).rejects.toThrow('This pairing was removed');
  });

  it('cancelling while pairing ends too', async () => {
    const relay = new FakeRelay(ORIGIN);
    const stop = new AbortController();
    const code = new Promise<void>((seen) => {
      void pairBwalletX({
        origin: ORIGIN,
        storage: null,
        socket: relay.socket,
        signal: stop.signal,
        onCode: () => seen(),
        onLink: (link) => setTimeout(() => fakePhone(link, relay.socket, PrivateKey.fromRandom(), { manual: true }), 0),
      }).catch((e: Error) => (ended = e.message));
    });
    let ended = '';
    await code;
    slowEncrypt('never');
    stop.abort();
    await wait(2_200);
    expect(ended).toBe('cancelled');
  });
});

describe('after forget()', () => {
  it('says that the pairing was removed, during it and after it', async () => {
    const { phone, wallet } = await paired({ slowActions: true, slow: ['getPublicKey'] }, 60_000);
    const spend = wallet.createAction({ description: 'x' });
    const read = wallet.getPublicKey({ identityKey: true });
    await wait(20);
    const going = wallet.forget();
    const during = wallet.createAction({ description: 'y' });
    await expect(during).rejects.toThrow('This pairing was removed');
    await going;
    await expect(wallet.getPublicKey({ identityKey: true })).rejects.toThrow('This pairing was removed');
    await expect(read).rejects.toThrow('This pairing was removed');
    // It had reached the wallet, so nobody may say that it didn't happen.
    await expect(spend).rejects.toMatchObject({ code: 'NO_ANSWER_MAYBE_SENT' });
    expect(phone.requests).toEqual(['createAction', 'getPublicKey']);
  });
});

it('a call made while forget() is still saying goodbye is refused at once', async () => {
  const { wallet } = await paired({}, 60_000);
  slowEncrypt('never');
  const going = wallet.forget();
  const from = Date.now();
  await expect(wallet.createAction({ description: 'x' })).rejects.toThrow('This pairing was removed');
  expect(Date.now() - from).toBeLessThan(500);
  await going;
});

it('parameters that cannot be turned into text fail at once, and nothing else does', async () => {
  const { phone, wallet } = await paired({}, 60_000);
  const loop: Record<string, unknown> = { description: 'x' };
  loop.self = loop;
  const good = wallet.createAction({ description: 'x' });
  await expect(wallet.createAction(loop as never)).rejects.toMatchObject({ code: 'BAD_PARAMS' });
  await expect(good).resolves.toBeTruthy();
  expect(phone.requests).toEqual(['createAction']);
});

it('an error whose code says whether a payment was sent carries that, and pay() passes it on', async () => {
  const { phone, wallet } = await paired({ slowActions: true, slow: ['getPublicKey', 'signAction'] }, 60_000);
  const answer = async (code: string, message: string) => {
    const n = phone.ids.length;
    await vi.waitFor(() => expect(phone.ids.length).toBeGreaterThan(n));
    phone.ws!.send(JSON.stringify(await phone.sealer!.seal({ t: 'res', id: phone.ids.at(-1)!, error: { code, message } })));
  };
  for (const code of ['ERR_UNCERTAIN_DELIVERY', 'ERR_SEND_QUEUED', 'ERR_REPEAT_PAYMENT', 'WERR_STORAGE_MAYBE_SENT', 'ERR_WALLET_UNREACHABLE', 'ERR_WALLET_UNAVAILABLE']) {
    void answer(code, 'Broadcast rejected: timeout');
    await expect(wallet.createAction({ description: 'x' })).rejects.toMatchObject({ code, maybeSent: true });
    void answer(code, 'Broadcast rejected: timeout');
    await expect(wallet.signAction({ reference: 'AAAA', spends: {} })).rejects.toMatchObject({ code, maybeSent: true });
    void answer(code, 'The user aborted a request.');
    await expect(pay(wallet, { to: PrivateKey.fromRandom().toAddress(), sats: 1 })).rejects.toMatchObject({ code: 'WALLET_ERROR', maybeSent: true });
  }
  for (const code of ['ERR_PERMISSION_DENIED', 'ERR_WALLET_LOCKED']) {
    void answer(code, 'x');
    await expect(wallet.createAction({ description: 'x' })).rejects.toMatchObject({ code, maybeSent: false });
  }
  void answer('ERR_INTERNAL', 'x');
  expect(await wallet.createAction({ description: 'x' }).catch((e: object) => e)).not.toHaveProperty('maybeSent');
  void answer('ERR_PERMISSION_DENIED', 'x');
  expect(await wallet.getPublicKey({ identityKey: true }).catch((e: object) => e)).not.toHaveProperty('maybeSent');
});

it('a paired wallet: what each of its errors means for a payment, and it is asked only once', async () => {
  const { phone, wallet } = await paired({ slowActions: true, slow: ['getPublicKey'] }, 60_000);
  for (const [name, error, code, maybeSent] of WALLET_FAILURES) {
    const n = phone.ids.length;
    const paying = pay(wallet, { to: PrivateKey.fromRandom().toAddress(), sats: 1 }).catch((e: PaymentError) => e);
    await vi.waitFor(() => expect(phone.ids.length).toBe(n + 1));
    phone.ws!.send(JSON.stringify(await phone.sealer!.seal({ t: 'res', id: phone.ids.at(-1)!, error })));
    const e = (await paying) as PaymentError;
    expect([name, e.code, e.maybeSent]).toEqual([name, code, maybeSent]);
    expect(e.cause).toMatchObject(error);
    expect(phone.ids.length).toBe(n + 1);
  }
});

it('a storage that is full does not lose an answer', async () => {
  const { storage } = memory();
  const { wallet } = await paired({}, 600, storage);
  storage.setItem = () => {
    throw new Error('quota');
  };
  const both = await Promise.allSettled([wallet.createAction({ description: 'x' }), wallet.getPublicKey({ identityKey: true })]);
  expect(both.map(codeOf)).toEqual(['ok', 'ok']);
});

describe.each([['localStorage', false], ['a storage that answers later', true]])('two tabs with one pairing (%s)', (_what, later) => {
  const tabs = async (opts: FakePhoneOptions = {}, timeout = 4_000) => {
    const { storage, stored, m } = memory(later as boolean);
    const a = await paired(opts, timeout, storage);
    const open = async () => (await restorePairing({ storage, socket: a.relay.socket, callTimeoutMs: timeout }))!;
    return { ...a, A: a.wallet, B: await open(), open, stored, m };
  };
  const spend = (w: { createAction(p: { description: string }): Promise<unknown> }) => w.createAction({ description: 'x' });

  it('one makes calls, and then the other: every one arrives, and no stored number goes down', async () => {
    const { phone, A, B, open, stored } = await tabs();
    for (let i = 0; i < 5; i++) await spend(B);
    const before = stored();
    await expect(spend(A)).resolves.toBeTruthy();
    const after = stored();
    expect(after.sent).toBeGreaterThan(before.sent);
    expect(after.lastSeen).toBeGreaterThan(before.lastSeen);
    await expect(spend(await open())).resolves.toBeTruthy();
    await expect(spend(B)).resolves.toBeTruthy();
    expect(phone.requests).toHaveLength(8);
  });

  it('both at the same moment, again and again: every one arrives and is answered', async () => {
    const { phone, A, B } = await tabs();
    for (let i = 0; i < 4; i++) {
      const both = await Promise.allSettled([spend(A), spend(B), A.getPublicKey({ identityKey: true })]);
      expect(both.map(codeOf)).toEqual(['ok', 'ok', 'ok']);
    }
    expect(phone.requests.filter((x) => x === 'createAction')).toHaveLength(8);
  }, 20_000);

  it('the other has gone further, and this one is still connected: it goes on from there, and stores nothing lower', async () => {
    const { m, A, phone, numbers, watch, stored } = await tabs();
    const [key, raw] = [...m.entries()][0];
    m.set(key, JSON.stringify({ ...JSON.parse(raw), sent: 100, lastSeen: 200 }));
    phone.ws!.send(JSON.stringify(await phone.sealer!.seal({ t: 'ping' }))); // it hears something: that is written down
    await wait(20);
    expect(stored()).toMatchObject({ sent: 100, lastSeen: 200 });
    watch();
    await expect(spend(A)).resolves.toBeTruthy();
    expect(numbers).toEqual([101]);
    expect(stored().sent).toBe(101);
    expect(stored().lastSeen).toBe(200);
  });

  it('what the other has read is not read again once this one is connected again', async () => {
    const { m, A } = await tabs({}, 300);
    const [key, raw] = [...m.entries()][0];
    A.close();
    m.set(key, JSON.stringify({ ...JSON.parse(raw), lastSeen: 200 }));
    await expect(A.getPublicKey({ identityKey: true })).rejects.toMatchObject({ code: 'NO_ANSWER' });
  });

  it('what one sent counts before anything was answered', async () => {
    const { phone, A, B } = await tabs({ slowActions: true });
    for (let i = 0; i < 3; i++) spend(B).catch(() => {});
    await wait(50);
    expect(phone.requests).toHaveLength(3);
    await expect(A.getPublicKey({ identityKey: true })).resolves.toBeTruthy();
  });

  it('one took its number before the other sent, and is connected again before it is ready: a new number', async () => {
    const { phone, A, B, watch, numbers } = await tabs();
    await spend(A);
    slowEncrypt(1_400, 0);
    const slow = spend(A);
    await wait(10);
    await spend(B);
    await wait(1_150); // A's socket was closed for B's; it is back by now
    watch();
    await expect(slow).resolves.toBeTruthy();
    expect(numbers).toHaveLength(1);
    expect(phone.requests).toHaveLength(3);
  });

  it('one is still encrypting when the other sends: it takes a new number', async () => {
    const { phone, A, B } = await tabs();
    await spend(A);
    slowEncrypt(80, 0);
    const slow = spend(A);
    await wait(10);
    await spend(B);
    await expect(slow).resolves.toBeTruthy();
    expect(phone.requests).toHaveLength(3);
  });

  it('the answer comes while the other tab is the one connected: the one that asked gets it', async () => {
    const { phone, A, B } = await tabs({ slowActions: true });
    const asked = spend(A);
    await wait(50);
    expect(phone.requests).toEqual(['createAction']);
    await B.getPublicKey({ identityKey: true }); // B is connected now, and A isn't
    phone.ws!.send(JSON.stringify(await phone.sealer!.seal({ t: 'res', id: phone.ids[0], result: { txid: 'done' } })));
    await expect(asked).resolves.toEqual({ txid: 'done' });
  });
});

it('any mix of calls, lost sockets and failures, in one tab and in two', async () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const wrong: unknown[] = [];
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  let ok = 0;
  let spends = 0;
  for (let run = 0; run < 16; run++) {
    vi.restoreAllMocks();
    const { storage, m } = memory(run % 4 === 3);
    const { relay, phone, wallet } = await paired({}, 1_500, storage);
    const tabs = run % 2 ? [wallet, (await restorePairing({ storage, socket: relay.socket, callTimeoutMs: 1_500 }))!] : [wallet];
    const channel = [...relay.channels.keys()][0];
    const took: number[] = [];
    vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...a) => {
      const x = rnd();
      const ours = new TextDecoder().decode((a[0] as AesGcmParams).additionalData as Uint8Array).startsWith('site');
      if (ours && x < 0.06) throw new Error('no');
      if (x < 0.6) await wait(rnd() * 30);
      return encrypt(...a);
    });
    vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...a) => {
      if (rnd() < 0.4) await wait(rnd() * 15);
      return decrypt(...a);
    });
    const calls: Promise<[string, string]>[] = [];
    for (let i = 0; i < 20; i++) {
      const x = rnd();
      const w = tabs[Math.floor(rnd() * tabs.length)];
      if (x < 0.12) {
        const live = relay.channels.get(channel)?.site;
        relay.kill(channel, 'site');
        live?.onclose?.({});
      } else if (x < 0.65) {
        const d = `spend ${run} ${i}`;
        spends++;
        calls.push(w.createAction({ description: d }).then(() => [d, 'ok'], (e: { code?: string }) => [d, String(e.code)]));
      } else calls.push(w.getPublicKey({ identityKey: true }).then(() => ['read', 'ok'], () => ['read', 'no']));
      if (m.size) took.push((JSON.parse([...m.values()][0]) as { sent: number }).sent);
      if (rnd() < 0.6) await wait(rnd() * 30);
    }
    for (const [d, code] of await Promise.all(calls)) {
      if (d === 'read') continue;
      const times = phone.spends.filter((x) => x === d).length;
      if (times > 1) wrong.push(['twice', d]);
      if (code === 'NO_ANSWER' && times) wrong.push(['said not to be sent, and it was', d]);
      if (code === 'ok') ok++;
    }
    if (took.some((n, i) => i > 0 && n < took[i - 1])) wrong.push(['a stored number went down', run, took]);
  }
  expect(wrong).toEqual([]);
  expect(ok / spends).toBeGreaterThan(0.6);
}, 60_000);
