import { PrivateKey, ProtoWallet } from '@bsv/sdk';
import WS from 'ws';
import { parsePairUrl, relaySocketUrl, walletClaimFor, type PairMessage } from '../../src/protocol';
import type { SocketLike } from '../../src/pair';
import { fakePhone } from '../phone';

/** The pairing link inside "Open the web wallet", which carries the same query. */
export function pairLinkOf(href: string): string {
  const url = new URL(href);
  if (url.searchParams.get('bwxpair') !== '1') return href;
  url.searchParams.delete('bwxpair');
  return `https://www.bwallet.space/pair?${url.searchParams}`;
}

// ProtoWallet is keys only. A paired bWalletX also says whether it is unlocked.
Object.assign(ProtoWallet.prototype, { isAuthenticated: async () => ({ authenticated: true }), waitForAuthentication: async () => ({ authenticated: true }) });

/** The simulated phone on the real relay, with a throwaway key. It can decline, fall asleep and wake up. */
export async function walletFor(link: string, opts: { manual?: boolean } = {}) {
  const l = parsePairUrl(link);
  const claim = await walletClaimFor(l.c, l.k);
  const missed: { data: unknown }[] = [];
  // The link is on screen a moment before the page has opened its channel, and the relay turns a wallet away until then.
  const join = () =>
    new Promise<WS>((resolve, reject) => {
      const ws = new WS(relaySocketUrl(l.r, l.c, 'wallet', undefined, claim));
      ws.onmessage = (ev) => void missed.push(ev);
      ws.onopen = () => resolve(ws);
      ws.onerror = (e) => reject(new Error(`The relay refused the wallet: ${e.message}`));
    });
  let ws: WS | undefined;
  for (let tries = 1; !ws; tries++) {
    ws = await join().catch(async (e: Error) => {
      if (tries >= 10) throw e;
      await new Promise((r) => setTimeout(r, 500));
      return undefined;
    });
  }
  ws.onerror = null;
  const phone = fakePhone(link, () => ws as unknown as SocketLike, PrivateKey.fromRandom(), { fold: true, v2: true, manual: opts.manual });
  let heard = phone.ws!.onmessage as ((ev: { data: unknown }) => unknown) | null;
  for (const ev of missed.splice(0)) await heard?.(ev);
  return {
    link: l,
    phone,
    /** The user pressed "Don't connect". */
    async decline() {
      const frame = await phone.sealer!.seal({ t: 'close', reason: 'declined' } satisfies PairMessage);
      phone.ws!.send(JSON.stringify(frame));
    },
    /** In the background: messages wait. */
    sleep() {
      heard = phone.ws!.onmessage as typeof heard;
      phone.ws!.onmessage = (ev) => void missed.push(ev);
    },
    async wake() {
      phone.ws!.onmessage = heard as SocketLike['onmessage'];
      for (const ev of missed.splice(0)) await heard?.(ev);
    },
    close: () => phone.ws?.close(),
  };
}

/** What bWalletX for Chrome answers, kept in this process. `ready` settles when it is unlocked. */
export function extensionWallet(ready: Promise<void> = Promise.resolve()) {
  const wallet = new ProtoWallet(PrivateKey.fromRandom()) as unknown as Record<string, (p: unknown) => Promise<unknown>>;
  let unlocked = false;
  void ready.then(() => (unlocked = true));
  return async (method: string, params: unknown) => {
    if (method === 'isAuthenticated') return { authenticated: unlocked };
    await ready;
    if (method === 'waitForAuthentication') return { authenticated: true };
    if (!['getPublicKey', 'createSignature', 'encrypt', 'decrypt', 'createHmac', 'verifySignature'].includes(method)) throw new Error(`${method} is not part of this test`);
    return wallet[method]!(params);
  };
}

/** Runs in the page: announces that wallet as the extension does. */
export function announceExtension() {
  const wallet = new Proxy({}, {
    get: (_t, method) =>
      typeof method !== 'string' || method === 'then'
        ? undefined
        : (params: unknown) => (window as unknown as { __conformanceWallet(m: string, p: unknown): Promise<unknown> }).__conformanceWallet(method, params ?? {}),
  });
  window.addEventListener('brc100:requestWallet', () =>
    window.dispatchEvent(new CustomEvent('brc100:announceWallet', { detail: { info: { rdns: 'com.bwalletx.extension', name: 'bWalletX' }, wallet } })),
  );
}
