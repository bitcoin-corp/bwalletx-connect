import { PrivateKey } from '@bsv/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PER_MINUTE, restorePairing } from '../src/pair';
import { Tabs, type Answer, type TabSide } from '../src/tabs';
import { memory, pairedHere, relayHere, until, wait } from './real-relay';

// Two windows of one site and one phone, over the relay's own code.
let relay: Awaited<ReturnType<typeof relayHere>>;
const wallets: { close(): void }[] = [];
beforeEach(async () => void (relay = await relayHere()));
afterEach(async () => {
  vi.unstubAllGlobals();
  wallets.splice(0).forEach((w) => w.close());
  await relay.stop();
});
const pay = (w: { createAction(p: { description: string }): Promise<unknown> }, description = 'x') => w.createAction({ description });
const BroadcastChannelPost = BroadcastChannel.prototype.postMessage;
const mine = <T extends { close(): void }>(w: T) => (wallets.push(w), w);

describe('two windows that both wait for an approval', () => {
  it('share the one connection: nobody takes it from the other, and both get their answer', async () => {
    const { phone, A, tab, answer } = await pairedHere(relay, { slowActions: true });
    const B = mine(await tab());
    mine(A);
    const a = pay(A, 'a');
    const b = pay(B, 'b');
    await until(() => phone.ids.length === 2);
    const before = relay.site.length;
    await wait(4_000);
    expect(relay.site.length).toBe(before);
    expect(before).toBe(1);
    await answer(phone.spends.indexOf('b'), { txid: 'for b' });
    await answer(phone.spends.indexOf('a'), { txid: 'for a' });
    await expect(a).resolves.toEqual({ txid: 'for a' });
    await expect(b).resolves.toEqual({ txid: 'for b' });
    expect(phone.spends.sort()).toEqual(['a', 'b']);
  });

  it('the connected one is closed: the other connects, and gets an approval that was given in between', async () => {
    const { phone, A, tab, answer } = await pairedHere(relay, { slowActions: true });
    const B = mine(await tab());
    const b = pay(B, 'b');
    await until(() => phone.ids.length === 1);
    A.close();
    await answer(0, { txid: 'for b' });
    await expect(b).resolves.toEqual({ txid: 'for b' });
    expect(phone.spends).toEqual(['b']);
  });

  it('…also when it goes without a word', async () => {
    const { phone, A, tab, answer } = await pairedHere(relay, { slowActions: true });
    mine(A);
    const B = mine(await tab());
    const b = pay(B, 'b');
    await until(() => phone.ids.length === 1);
    // The window was killed: its socket is gone, and it hears and says nothing any more.
    (A as unknown as { close(): void }).close = () => {};
    vi.spyOn(Tabs.prototype, 'free').mockImplementation(() => {});
    A.forget = async () => {};
    relay.site[0]!.ws.terminate();
    await answer(0, { txid: 'for b' });
    await expect(b).resolves.toEqual({ txid: 'for b' });
    vi.restoreAllMocks();
  }, 15_000);

  it('the connection drops while both wait: one of them has it again, and the other leaves it there', async () => {
    const { phone, A, tab, answer } = await pairedHere(relay, { slowActions: true });
    const B = mine(await tab());
    mine(A);
    const a = pay(A, 'a');
    const b = pay(B, 'b');
    await until(() => phone.ids.length === 2);
    relay.site[0]!.ws.terminate();
    await wait(7_000); // each has tried by now, and looked again
    expect(relay.site.length).toBe(2);
    expect(relay.site[1]!.closed).toBeUndefined();
    await answer(phone.spends.indexOf('b'), { txid: 'for b' });
    await answer(phone.spends.indexOf('a'), { txid: 'for a' });
    await expect(a).resolves.toEqual({ txid: 'for a' });
    await expect(b).resolves.toEqual({ txid: 'for b' });
  }, 15_000);

  it('the one that has the connection is just connecting again: what the other asks goes out once it has, over that one', async () => {
    const mem = memory();
    let slow = 0;
    const socket = (url: string) => {
      if (!slow) return relay.siteSocket(url);
      // A connection that takes its time.
      const s = { readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null, send: (d: string) => real?.send(d), close: () => real?.close() } as unknown as ReturnType<typeof relay.siteSocket>;
      let real: ReturnType<typeof relay.siteSocket> | undefined;
      setTimeout(() => {
        real = relay.siteSocket(url);
        real.onopen = (e) => (Object.assign(s, { readyState: 1 }), s.onopen?.(e));
        real.onmessage = (e) => s.onmessage?.(e);
        real.onclose = (e) => (Object.assign(s, { readyState: 3 }), s.onclose?.(e));
      }, slow);
      return s;
    };
    const { phone, A, tab } = await pairedHere(relay, {}, { socket }, mem);
    mine(A);
    const B = mine(await tab());
    slow = 1_500;
    relay.site[0]!.ws.terminate();
    await wait(20);
    const from = Date.now();
    void A.getPublicKey({ identityKey: true });
    await wait(400);
    await expect(pay(B, 'b')).resolves.toBeTruthy();
    expect(Date.now() - from).toBeLessThan(4_000);
    expect(phone.spends).toEqual(['b']);
    expect(relay.site.length).toBe(2);
  }, 15_000);

  it('without a way to hear each other, they wait longer each time instead of taking turns every second', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const { phone, A, tab } = await pairedHere(relay, { slowActions: true });
    const B = mine(await tab());
    mine(A);
    void pay(A, 'a').catch(() => {});
    void pay(B, 'b').catch(() => {});
    await until(() => phone.ids.length === 2);
    await wait(9_000);
    // 1 + 2 + 4 seconds for each of them, not one every second.
    expect(relay.site.length).toBeLessThanOrEqual(8);
    expect(relay.site.flatMap((s) => s.errors)).toEqual([]);
  }, 20_000);
});

describe('the relay takes 60 messages a minute', () => {
  it('a site that asks for a lot at once: what is too much waits here, and nothing fails', async () => {
    const { phone, A } = await pairedHere(relay);
    mine(A);
    let failed = 0;
    const many = Array.from({ length: 70 }, () => A.getPublicKey({ identityKey: true }).catch(() => failed++));
    void many;
    await wait(1_500);
    expect(phone.requests.length).toBeGreaterThan(10);
    expect(phone.requests.length).toBeLessThanOrEqual(PER_MINUTE / 2);
    expect(relay.site[0]!.errors).toEqual([]);
    expect(failed).toBe(0);
  });

  it('it is full all the same: an approval that is being given isn’t lost', async () => {
    const { phone, A, answer } = await pairedHere(relay, { slowActions: true });
    mine(A);
    const paid = pay(A, 'a');
    await until(() => phone.ids.length === 1);
    // The wallet used the minute up.
    for (let i = 0; i < 60; i++) phone.ws!.send(JSON.stringify({ t: 'hello', k: 'x' }));
    await wait(100);
    let read = '';
    void A.getPublicKey({ identityKey: true }).then(() => (read = 'ok'), (e: Error) => (read = e.message));
    void Promise.resolve(relay.site[0]!.ws.send(JSON.stringify({ t: 'x' })));
    await until(() => relay.site[0]!.errors.includes('rate limited'));
    await wait(50);
    expect(read).toBe('');
    relay.later(61_000);
    await answer(0, { txid: 'paid' });
    await expect(paid).resolves.toEqual({ txid: 'paid' });
  });
});

/** Two windows of a site: each paired by itself, the second one later. `same`: with the same wallet, and that is known. */
const twice = async (one: Parameters<typeof pairedHere>[1] = {}, same = true) => {
  const mem = memory();
  const root = PrivateKey.fromRandom();
  const first = await pairedHere(relay, { root, ...one }, {}, mem);
  mine(first.A);
  await first.A.getPublicKey({ identityKey: true });
  await wait(5);
  return { mem, first, again: async () => {
    const second = await pairedHere(relay, same ? { root } : {}, {}, mem);
    mine(second.A);
    await second.A.getPublicKey({ identityKey: true });
    return second;
  } };
};

describe('a newer pairing, made in another window', () => {
  it('with the same wallet: the old window takes it up', async () => {
    const { mem, first, again } = await twice();
    const second = await again();
    const { c } = mem.stored();
    // The old one hears something: it used to write itself back at that.
    first.phone.ws!.send(JSON.stringify(await first.phone.sealer!.seal({ t: 'ping' })));
    await wait(50);
    expect(mem.stored().c).toBe(c);
    await pay(first.A, 'from the old window');
    expect(second.phone.spends).toEqual(['from the old window']);
    expect(first.phone.spends).toEqual([]);
    expect(mem.stored().c).toBe(c);
  });

  it('…once nothing that acts waits on the old one: that answer still comes', async () => {
    const { first, again } = await twice({ slowActions: true });
    const waiting = pay(first.A, 'one');
    await until(() => first.phone.spends.length === 1);
    const second = await again();
    void pay(first.A, 'two').catch(() => {});
    await until(() => first.phone.spends.length === 2);
    await first.pays(0, { txid: 'one' });
    await expect(waiting).resolves.toEqual({ txid: 'one' });
    await first.pays(1, {});
    await wait(50);
    await pay(first.A, 'three');
    expect(second.phone.spends).toEqual(['three']);
  });

  for (const [what, tell] of [['another wallet', true], ['one that isn’t known to be the same', false]] as const)
    it(`with ${what}: the old window doesn’t use it, and says so`, async () => {
      const mem = memory();
      const root = PrivateKey.fromRandom();
      const first = await pairedHere(relay, { root }, {}, mem);
      mine(first.A);
      await first.A.getPublicKey({ identityKey: true });
      await wait(5);
      const second = await pairedHere(relay, tell ? {} : { root }, {}, mem);
      mine(second.A);
      if (tell) await second.A.getPublicKey({ identityKey: true });
      const asked = second.phone.requests.length;
      for (const call of [() => pay(first.A), () => first.A.getPublicKey({ identityKey: true })]) await expect(call()).rejects.toMatchObject({ code: 'ANOTHER_WALLET' });
      expect(first.phone.spends).toEqual([]);
      expect(second.phone.requests).toHaveLength(asked);
      const { c } = mem.stored();
      await first.A.forget();
      expect(mem.stored().c).toBe(c);
      await expect(pay(second.A)).resolves.toBeTruthy();
    });

  it('…what waits on the old one still gets its answer there, and what hadn’t gone is told', async () => {
    const { first, again } = await twice({ slowActions: true }, false);
    const waiting = pay(first.A, 'one');
    await until(() => first.phone.spends.length === 1);
    const second = await again();
    await expect(pay(first.A, 'two')).rejects.toMatchObject({ code: 'ANOTHER_WALLET' });
    relay.site[0]!.ws.terminate(); // it connects again for the answer
    await wait(1_500);
    await first.pays(0, { txid: 'one' });
    await expect(waiting).resolves.toEqual({ txid: 'one' });
    expect([first.phone.spends, second.phone.spends]).toEqual([['one'], []]);
  });

  it('…also what waits for a connection there: it never goes to the other wallet', async () => {
    const { mem, again } = await twice({}, false);
    const offline = mine((await restorePairing({ storage: mem.storage, callTimeoutMs: 20_000, socket: () => { throw new Error('offline'); } }))!);
    vi.stubGlobal('BroadcastChannel', undefined);
    const waits = pay(offline, 'x');
    waits.catch(() => {});
    await wait(50);
    const second = await again();
    await expect(waits).rejects.toMatchObject({ code: 'ANOTHER_WALLET' });
    expect(second.phone.spends).toEqual([]);
  });

  it('a pairing that was removed isn’t put back by a window that still had it', async () => {
    const { m, phone, A } = await pairedHere(relay);
    mine(A);
    await A.getPublicKey({ identityKey: true }).catch(() => {});
    m.clear();
    phone.ws!.send(JSON.stringify(await phone.sealer!.seal({ t: 'ping' })));
    await wait(50);
    expect(m.size).toBe(0);
  });

  it('removed with forget(): the other window says so at once', async () => {
    const { phone, A, tab } = await pairedHere(relay, { slowActions: true });
    const B = mine(await tab());
    const b = pay(B, 'b').catch((e: { code?: string }) => e.code);
    await until(() => phone.ids.length === 1);
    await A.forget();
    expect(await b).toBe('NO_ANSWER_MAYBE_SENT');
    await expect(pay(B)).rejects.toThrow('This pairing was removed');
  });
});

describe('a spend is never sent twice, and never said to have failed when it may have happened', () => {
  const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string; message: string }) => e.code ?? e.message);
  /** Until `go`, the next key that is worked out isn't ready. */
  const slowKey = () => {
    const real = crypto.subtle.deriveBits.bind(crypto.subtle);
    let go = () => {};
    const held = new Promise<void>((r) => (go = r));
    vi.spyOn(crypto.subtle, 'deriveBits').mockImplementationOnce(async (...a) => (await held, real(...a)));
    return () => go();
  };
  const slowSite = (ms: number) => {
    const real = crypto.subtle.encrypt.bind(crypto.subtle);
    let first = true;
    vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...a) => {
      const site = new TextDecoder().decode((a[0] as AesGcmParams).additionalData as Uint8Array).startsWith('site');
      if (site && first) {
        first = false;
        await wait(ms);
      }
      return real(...a);
    });
  };

  it('it goes out on the old pairing while the newer one is being taken up: it stays there', async () => {
    const slow: string[] = [];
    const { first, again } = await twice({ slowActions: true, slow });
    slow.push('getPublicKey');
    const paid = pay(first.A, 'once'); // which account is open is asked first
    await until(() => first.phone.requests.length === 2);
    const second = await again();
    const go = slowKey();
    await first.answer(1, { publicKey: (JSON.parse(first.m.get('bwalletx.connect.pairing.v1')!) as { id: string }).id });
    await wait(30);
    // The wallet says it is back, so what waits is sent.
    first.phone.ws!.send(JSON.stringify(await first.phone.sealer!.seal({ t: 'ready' })));
    await until(() => first.phone.spends.length === 1);
    go();
    await wait(100);
    expect(second.phone.spends).toEqual([]);
    await first.pays(0, { txid: 'once' });
    await expect(paid).resolves.toEqual({ txid: 'once' });
    expect(first.phone.spends).toEqual(['once']);
    // And now that nothing waits, the newer one is taken up.
    await pay(first.A, 'next');
    expect(second.phone.spends).toEqual(['next']);
    vi.restoreAllMocks();
  });

  it('…the same for one that another window had it send', async () => {
    const { first, again } = await twice({ slowActions: true });
    const B = mine(await first.tab());
    await wait(5);
    const paid = pay(B, 'for B');
    await until(() => first.phone.spends.length === 1);
    const second = await again();
    void pay(first.A, 'its own').catch(() => {});
    await until(() => first.phone.spends.length === 2);
    await first.pays(0, { txid: 'for B' });
    await expect(paid).resolves.toEqual({ txid: 'for B' });
    expect(second.phone.spends).toEqual([]);
  });

  it('handed to another window, and the time is up before that one could send it: it isn’t sent afterwards, and isn’t said to have failed', async () => {
    const { phone, A, tab } = await pairedHere(relay, {}, { callTimeoutMs: 400 });
    mine(A);
    const B = mine(await tab());
    slowSite(700);
    expect(await codeOf(pay(B, 'late'))).toBe('NO_ANSWER_MAYBE_SENT');
    await wait(800);
    expect(phone.spends).toEqual([]);
    vi.restoreAllMocks();
  });

  it('…a read is simply not answered', async () => {
    const { A, tab } = await pairedHere(relay, {}, { callTimeoutMs: 400 });
    mine(A);
    const B = mine(await tab());
    slowSite(700);
    expect(await codeOf(B.getPublicKey({ identityKey: true }))).toBe('NO_ANSWER');
    vi.restoreAllMocks();
  });

  it('…the pairing is removed meanwhile: the same', async () => {
    const { A, tab } = await pairedHere(relay);
    mine(A);
    const B = mine(await tab());
    slowSite(500);
    const paid = codeOf(pay(B, 'x'));
    const read = codeOf(B.getPublicKey({ identityKey: true }));
    await wait(250);
    await B.forget();
    expect(await paid).toBe('NO_ANSWER_MAYBE_SENT');
    expect(await read).toMatch(/This pairing was removed/);
    vi.restoreAllMocks();
  });

  it('the window that took it says nothing more: it isn’t sent again from here', async () => {
    const { phone, A, tab } = await pairedHere(relay, { slowActions: true }, { callTimeoutMs: 8_500 });
    mine(A);
    const B = mine(await tab());
    vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation(function (this: BroadcastChannel, m: { t: string }) {
      if (m.t !== 'handed') BroadcastChannelPost.call(this, m);
    });
    expect(await codeOf(pay(B, 'once'))).toBe('NO_ANSWER_MAYBE_SENT');
    expect(phone.spends).toEqual(['once']);
    expect(relay.site.length).toBe(1);
    vi.restoreAllMocks();
  }, 15_000);

  it('the wallet ends the pairing while one waits', async () => {
    const { phone, A } = await pairedHere(relay, { slowActions: true });
    const paid = codeOf(pay(A));
    await until(() => phone.ids.length === 1);
    phone.ws!.send(JSON.stringify(await phone.sealer!.seal({ t: 'close', reason: 'x' })));
    expect(await paid).toBe('NO_ANSWER_MAYBE_SENT');
  });
});

describe('Tabs', () => {
  const side = (o: Partial<TabSide> = {}): TabSide => ({ connected: () => false, ready: async () => true, send: async () => 'sent', answered: () => false, free: () => {}, gone: () => {}, ...o });
  const msg: Answer = { t: 'res', id: '1', result: 1 };

  it('the channel has the pairing’s own id in its name, so two pairings on one site never hear each other', () => {
    const names: string[] = [];
    vi.stubGlobal('BroadcastChannel', class { constructor(n: string) { names.push(n); } postMessage() {} close() {} });
    for (const id of ['one', 'two']) new Tabs(id, side()).listen(true);
    expect(names).toEqual(['bwalletx-tabs:one', 'bwalletx-pair:one', 'bwalletx-tabs:two', 'bwalletx-pair:two']);
  });

  it('one that is still connecting takes nothing until it is connected; when it doesn’t get there, it was never sent', async () => {
    let open = (_: boolean) => {};
    const sent: string[] = [];
    const A = new Tabs('x1', side({ connected: () => true, ready: () => new Promise((r) => (open = r)), send: async (r) => (sent.push(r.id), 'sent') }));
    A.listen(true);
    const B = new Tabs('x1', side());
    const ask = (id: string, ms: number) => B.hand({ id, action: 'createAction', params: {}, by: Date.now() + ms });
    const never = ask('a', 900); // it is still connecting when the time is up
    expect(await never).toBe('no');
    open(true);
    await wait(50);
    expect(sent).toEqual([]);
    const no = ask('b', 5_000);
    await wait(700);
    open(false);
    expect(await no).toBe('busy');
    const yes = ask('c', 5_000);
    await wait(700);
    open(true);
    expect(await yes).toBe('sent');
    expect(sent).toEqual(['c']);
    A.listen(false);
  });

  it('this window was busy, and the other’s word waits to be heard: that counts, so it isn’t sent twice', async () => {
    // The other one took it in time. This one hears of it just after its own time was up.
    vi.stubGlobal('BroadcastChannel', class {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      postMessage(m: { t: string; n: string }) {
        if (m.t === 'hand') setTimeout(() => ['took', 'handed'].forEach((t) => this.onmessage?.({ data: { t, n: m.n, how: 'sent' } })), 630);
      }
      close() {}
    });
    const B = new Tabs('x2', side());
    B.listen(true);
    expect(await B.hand({ id: 'a', action: 'createAction', params: {}, by: Date.now() + 5_000 })).toBe('sent');
  });

  it('beside a window with version 0.9.8: each gets its own answers, and nothing else is said where that one listens', async () => {
    const theirs: unknown[] = [];
    const old = new BroadcastChannel('bwalletx-pair:x3');
    old.onmessage = (e) => theirs.push(e.data);
    const mineToo: string[] = [];
    const A = new Tabs('x3', side({ answered: (m) => (mineToo.push(m.id), true) }));
    A.listen(true);
    await A.another();
    A.free();
    A.pass(msg); // for the old one
    old.postMessage({ t: 'res', id: '2', result: 1 }); // and one it had for us
    await until(() => theirs.length && mineToo.length);
    await wait(50);
    expect(theirs).toEqual([msg]);
    expect(mineToo).toEqual(['2']);
    old.close();
    A.listen(false);
  });

  it('an answer is kept for a window that was asleep, until it takes it', async () => {
    const got: Answer[] = [];
    const holder = new Tabs('x', side());
    holder.pass(msg);
    await wait(20);
    const asleep = new Tabs('x', side({ answered: (m) => !!got.push(m) }));
    asleep.listen(true);
    asleep.want(['1', '2']);
    await until(() => got.length === 1);
    await wait(20);
    asleep.want(['1']);
    await wait(50);
    expect(got).toEqual([msg]);
    asleep.listen(false);
  });

  it('nothing stored, so no other window has it: nobody is asked', async () => {
    const t = new Tabs(null, side());
    expect(t.usable).toBe(false);
    expect(await t.another()).toBe(false);
    expect(await t.hand({ id: '1', action: 'a', params: {}, by: Date.now() + 1000 })).toBe('no');
  });

  it('a request that comes too late, or can’t be read, isn’t sent', async () => {
    const send = vi.fn(async () => 'sent' as const);
    const holder = new Tabs('x', side({ connected: () => true, send }));
    holder.listen(true);
    const bus = new BroadcastChannel('bwalletx-tabs:x');
    const ask = { t: 'hand', from: 'o', n: '1', id: '1', action: 'a', by: Date.now() + 9000, take: Date.now() + 9000 };
    bus.postMessage({ ...ask, text: '{}', until: Date.now() - 1 });
    bus.postMessage({ ...ask, text: '{', until: Date.now() + 1000 });
    bus.postMessage(null);
    await wait(50);
    expect(send).not.toHaveBeenCalled();
    bus.postMessage({ ...ask, text: '{"b":1}', until: Date.now() + 1000 });
    await until(() => send.mock.calls.length === 1);
    bus.close();
    holder.listen(false);
  });
});
