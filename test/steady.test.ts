import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PER_MINUTE } from '../src/pair';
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

describe('a newer pairing, made in another window', () => {
  it('wins, and the old window takes it up', async () => {
    const mem = memory();
    const first = await pairedHere(relay, {}, {}, mem);
    mine(first.A);
    await wait(5);
    const second = await pairedHere(relay, {}, {}, mem);
    mine(second.A);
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
    const mem = memory();
    const first = await pairedHere(relay, { slowActions: true }, {}, mem);
    mine(first.A);
    const waiting = pay(first.A, 'one');
    await until(() => first.phone.ids.length === 1);
    const second = await pairedHere(relay, {}, {}, mem);
    mine(second.A);
    void pay(first.A, 'two').catch(() => {});
    await until(() => first.phone.ids.length === 2);
    await first.answer(0, { txid: 'one' });
    await expect(waiting).resolves.toEqual({ txid: 'one' });
    await first.answer(1, {});
    await wait(50);
    await pay(first.A, 'three');
    expect(second.phone.spends).toEqual(['three']);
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

describe('Tabs', () => {
  const side = (o: Partial<TabSide> = {}): TabSide => ({ connected: () => false, send: async () => 'sent', answered: () => false, free: () => {}, gone: () => {}, ...o });
  const msg: Answer = { t: 'res', id: '1', result: 1 };

  it('the channel has the pairing’s own id in its name, so two pairings on one site never hear each other', () => {
    const names: string[] = [];
    vi.stubGlobal('BroadcastChannel', class { constructor(n: string) { names.push(n); } postMessage() {} close() {} });
    for (const id of ['one', 'two']) new Tabs(id, side()).listen(true);
    expect(names).toEqual(['bwalletx-pair:one', 'bwalletx-pair:two']);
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
    expect(await t.hand({ id: '1', action: 'a', params: {}, waits: 1 })).toBe('no');
  });

  it('a request that comes too late, or can’t be read, isn’t sent', async () => {
    const send = vi.fn(async () => 'sent' as const);
    const holder = new Tabs('x', side({ connected: () => true, send }));
    holder.listen(true);
    const bus = new BroadcastChannel('bwalletx-pair:x');
    const ask = { t: 'hand', from: 'o', n: '1', id: '1', action: 'a', waits: 1 };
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
