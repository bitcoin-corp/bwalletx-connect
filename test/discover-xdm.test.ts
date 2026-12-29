// @vitest-environment happy-dom
import { PrivateKey, XDM, type WalletError } from '@bsv/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pay, type PaymentError } from '../src/pay';
import { WALLET_FAILURES, type WalletFailure } from './wallet-errors';

describe('discoverBwalletX in the bWalletX in-wallet frame', () => {
  afterEach(() => vi.restoreAllMocks());

  it('returns null at the top level when nothing is injected (no XDM probe)', async () => {
    const { discoverBwalletX } = await import('../src/discover');
    const post = vi.spyOn(window, 'postMessage');
    expect(await discoverBwalletX(20)).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  const answering = (origin: string) => {
    const parent = { postMessage: vi.fn() };
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parent as unknown as Window);
    parent.postMessage.mockImplementation((msg: { id: string }) => {
      const ev = new MessageEvent('message', {
        data: { type: 'CWI', isInvocation: false, id: msg.id, status: 'success', result: { authenticated: true } },
        origin,
      });
      Object.defineProperty(ev, 'source', { value: parent });
      Object.defineProperty(ev, 'isTrusted', { value: true });
      queueMicrotask(() => window.dispatchEvent(ev));
    });
    return parent;
  };
  const parentIs = (origin: string) =>
    Object.defineProperty(document, 'referrer', { value: `${origin}/`, configurable: true });

  it('ATTACK: a parent that is not bWalletX is never asked, even if it would answer', async () => {
    parentIs('https://evil.example');
    const parent = answering('https://evil.example');
    const { discoverBwalletX } = await import('../src/discover');
    expect(await discoverBwalletX(30)).toBeNull();
    expect(parent.postMessage).not.toHaveBeenCalled();
  });

  it('ATTACK: an answer from another origin than the bWalletX parent is ignored', async () => {
    parentIs('capacitor://localhost');
    answering('https://evil.example');
    const { discoverBwalletX } = await import('../src/discover');
    expect(await discoverBwalletX(30)).toBeNull();
  });

  it('asks the bWalletX parent at its exact origin', async () => {
    parentIs('capacitor://localhost');
    const parent = answering('capacitor://localhost');
    const { discoverBwalletX } = await import('../src/discover');
    expect((await discoverBwalletX(50))?.method).toBe('in-app');
    expect(parent.postMessage.mock.calls[0][1]).toBe('capacitor://localhost');
  });

  it('uses XDM when framed and the parent answers', async () => {
    parentIs('capacitor://localhost');
    const parent = { postMessage: vi.fn() };
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parent as unknown as Window);
    parent.postMessage.mockImplementation((msg: { id: string }) => {
      const ev = new MessageEvent('message', {
        data: { type: 'CWI', isInvocation: false, id: msg.id, status: 'success', result: { authenticated: true } },
        origin: 'capacitor://localhost',
      });
      Object.defineProperty(ev, 'source', { value: parent });
      Object.defineProperty(ev, 'isTrusted', { value: true });
      queueMicrotask(() => window.dispatchEvent(ev));
    });
    const { discoverBwalletX } = await import('../src/discover');
    const found = await discoverBwalletX(50);
    expect(found?.method).toBe('in-app');
    expect(parent.postMessage).toHaveBeenCalled();
  });

  it('returns null when framed but the parent never answers', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage: vi.fn() } as unknown as Window);
    const { discoverBwalletX } = await import('../src/discover');
    expect(await discoverBwalletX(30)).toBeNull();
  });

  /** The app's frame, which answers a payment as bWalletX does: its own code first, then the SDK's number beside it. */
  const failing = async (error: WalletFailure, before: (id: string, send: (data: object, from?: object) => void) => void = () => {}) => {
    const origin = 'capacitor://localhost';
    parentIs(origin);
    const parent = { postMessage: vi.fn() };
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parent as unknown as Window);
    const send = (data: object, from: { origin?: string; source?: unknown; isTrusted?: boolean } = {}) => {
      const ev = new MessageEvent('message', { data: { type: 'CWI', isInvocation: false, ...data }, origin: from.origin ?? origin });
      Object.defineProperty(ev, 'source', { value: from.source ?? parent });
      Object.defineProperty(ev, 'isTrusted', { value: from.isTrusted ?? true });
      window.dispatchEvent(ev);
    };
    parent.postMessage.mockImplementation(({ id, call }: { id: string; call: string }) =>
      queueMicrotask(() => {
        if (call === 'isAuthenticated') return send({ id, status: 'success', result: { authenticated: true } });
        const { message: description, ...rest } = error;
        before(id, send);
        send({ id, status: 'error', description, ...rest });
        send({ id, status: 'error', description, ...rest, code: 1, errorCode: error.code });
      }),
    );
    const { discoverBwalletX } = await import('../src/discover');
    const { wallet } = (await discoverBwalletX(50))!;
    const e = (await pay(wallet, { to: PrivateKey.fromRandom().toAddress(), sats: 1 }).catch((x: PaymentError) => x)) as PaymentError;
    expect(parent.postMessage.mock.calls.filter(([m]) => m.call === 'createAction')).toHaveLength(1);
    return e;
  };

  it.each(WALLET_FAILURES)('a payment in the app’s frame: %s', async (_name, error, code, maybeSent) => {
    const e = await failing(error);
    expect(e).toMatchObject({ code, maybeSent });
    expect(e.cause).toMatchObject(error);
  });

  it('ATTACK: an error counts only from the parent, at its origin, for this call, in the SDK’s shape', async () => {
    const e = await failing({ code: 'ERR_UNCERTAIN_DELIVERY', message: 'x' }, (id, send) => {
      const no = { id, status: 'error', description: 'Permission denied.', code: 1, errorCode: 'ERR_PERMISSION_DENIED' };
      send(no, { origin: 'https://evil.example' });
      send(no, { source: { postMessage: vi.fn() } });
      send(no, { isTrusted: false });
      send({ ...no, id: `${id}x` });
      for (const bad of [{ code: 0 }, { code: 256 }, { code: 'ERR_PERMISSION_DENIED' }, { description: 1 }, { description: 'x'.repeat(4097) }, { type: 'X' }, { isInvocation: true }, { status: 'no' }]) send({ ...no, ...bad });
    });
    expect(e).toMatchObject({ code: 'WALLET_ERROR', maybeSent: true, cause: { code: 'ERR_UNCERTAIN_DELIVERY' } });
  });

  it('an error without the wallet’s own code is as the SDK gives it', async () => {
    const { FrameWallet } = await import('../src/frame-wallet');
    for (const [code, message] of [[1, 'Wallet operation failed'], [9, 'Wallet operation failed'], [2, 'words'], [7, 'words']] as const) {
      const parent = { postMessage: vi.fn(({ id }: { id: string }) => queueMicrotask(() => {
        const ev = new MessageEvent('message', { data: { type: 'CWI', isInvocation: false, id, status: 'error', description: 'words', code }, origin: 'capacitor://localhost' });
        Object.defineProperty(ev, 'source', { value: parent });
        Object.defineProperty(ev, 'isTrusted', { value: true });
        window.dispatchEvent(ev);
      })) };
      vi.spyOn(window, 'parent', 'get').mockReturnValue(parent as unknown as Window);
      const both = [];
      for (const w of [new FrameWallet('capacitor://localhost', 1000), new XDM('capacitor://localhost', 1000)]) both.push(await w.getHeight({}).catch((e: WalletError) => [e.name, e.code, e.message, e.isError]));
      expect(both[0]).toEqual(both[1]);
      expect(both[0]).toContain(message);
    }
  });
});
