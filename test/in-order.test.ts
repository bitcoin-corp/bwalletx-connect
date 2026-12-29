import { PrivateKey } from '@bsv/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pairBwalletX } from '../src/pair';
import { Sealer, deriveSession, isSealed, newChannel, type PairMessage, type SealedFrame } from '../src/protocol';
import { FakeRelay } from './fake-relay';
import { fakePhone, type FakePhoneOptions } from './phone';

const ORIGIN = 'https://example.com';

const paired = async (opts: FakePhoneOptions = {}, callTimeoutMs = 600) => {
  const relay = new FakeRelay(ORIGIN);
  let phone!: ReturnType<typeof fakePhone>;
  const wallet = await pairBwalletX({
    origin: ORIGIN,
    storage: null,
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
const slowEncrypt = (...ms: (number | 'fails')[]) => {
  const real = crypto.subtle.encrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...a) => {
    const next = ms.shift();
    if (next === 'fails') throw new Error('could not encrypt');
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

afterEach(() => vi.restoreAllMocks());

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
    const spend = wallet.createAction({ description: 'x' }).catch(() => undefined);
    await wait(5);
    await wallet.forget();
    expect(phone.requests).toEqual(['createAction']);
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
