/**
 * The account that is open in the wallet is the one this page is connected as. A person can change account in the wallet
 * at any time, so it is asked right before every call that spends, and the call isn't made for another account.
 */
import type { WalletInterface } from '@bsv/sdk';
import { ANOTHER_WALLET } from './codes.js';
import type { Brc100Wallet } from './wallet-like.js';

/** The BRC-100 calls that make or finish a payment. */
const SPENDS = new Set(['createAction', 'signAction']);
export const isSpend = (action: string) => SPENDS.has(action);

/** How long a wallet that doesn't answer is waited for: it may have to be unlocked first. */
export const ACCOUNT_ANSWER_MS = 120_000;

interface Accounts {
  /** Who the page is connected as, for each wallet. */
  keys: WeakMap<object, string>;
  /** Wallets that ask before they spend, by themselves, and whom they expect. */
  selves: WeakMap<object, () => string | undefined>;
  /** What `guarded` made for a wallet, and the other way round. */
  made: WeakMap<object, WalletInterface>;
  from: WeakMap<object, object>;
}
// One for the page, also when it holds two copies of this module (the hosted one, the CommonJS entries).
const page = ((globalThis as unknown as Record<symbol, Accounts | undefined>)[Symbol.for('bwalletx.connect.accounts.v1')] ??= {
  keys: new WeakMap(),
  selves: new WeakMap(),
  made: new WeakMap(),
  from: new WeakMap(),
});

const keyOf = (k: unknown) => (typeof k === 'string' && /^0[23][0-9a-f]{64}$/i.test(k) ? k.toLowerCase() : undefined);
const rawOf = (w: object) => page.from.get(w) ?? w;

/**
 * The page is connected as this account, with this wallet: only it may pay from now on. The sign-in functions, the provider
 * and the wallet options do this. Call it when you show an account that you got in another way (your own session, say).
 * null: nobody is connected with it any more.
 */
export function connectedAs(wallet: object | null | undefined, identityKey: string | null | undefined): void {
  if (!wallet) return;
  const key = keyOf(identityKey);
  if (key) page.keys.set(rawOf(wallet), key);
  else if (identityKey === null) page.keys.delete(rawOf(wallet));
}
/** Set by `connectedAs` for this wallet. */
export const notedAccount = (wallet: object): string | undefined => page.keys.get(rawOf(wallet));
/** Who the page is connected as with this wallet, when it is known. */
export const connectedAccount = (wallet: object): string | undefined => notedAccount(wallet) ?? page.selves.get(wallet)?.();
/** Signed out: nobody is connected with any wallet. */
export function forgetAccounts(): void {
  page.keys = new WeakMap();
}
/** This wallet asks by itself before it spends (a paired one). */
export const asksItself = (wallet: object, expects: () => string | undefined) => void page.selves.set(wallet, expects);

const codeOf = (e: unknown) => (e as { code?: string | number } | null)?.code;

/** Ask who is open, and stop unless it is `expected`. Whatever it throws says `maybeSent: false`: nothing was asked for yet. */
export async function askAccount(ask: () => Promise<{ publicKey: string }>, expected: string, ms = ACCOUNT_ANSWER_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let open: string | undefined;
  try {
    const late = new Promise<never>((_, no) => {
      timer = setTimeout(() => no(Object.assign(new Error('no answer in time'), { code: 'NO_ANSWER' })), ms);
    });
    open = keyOf((await Promise.race([Promise.resolve().then(ask), late]))?.publicKey);
    if (!open) throw new Error('it gave no identity key');
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw Object.assign(new Error(`Your wallet didn’t confirm which account is open, so nothing was sent: ${why}`), {
      code: codeOf(e) ?? 'ACCOUNT_NOT_CONFIRMED',
      maybeSent: false,
      cause: e,
    });
  } finally {
    clearTimeout(timer);
  }
  if (open !== expected.toLowerCase())
    throw Object.assign(new Error('Another account is open in your wallet than the one connected here, so nothing was sent. Change back to it, or connect again.'), {
      code: ANOTHER_WALLET,
      maybeSent: false,
    });
}

/**
 * Call this right before your own `wallet.createAction` or `signAction`, on a wallet you hold yourself. Rejects with code
 * ANOTHER_WALLET when another account is open than the one the page is connected as. `pay`, `tip`, `buyToken`, a paired
 * wallet and the provider's wallet do it by themselves; for those, and when nobody is connected, it does nothing.
 */
export async function confirmAccount(wallet: Pick<Brc100Wallet, 'getPublicKey'>): Promise<void> {
  if (page.selves.has(wallet)) return;
  const expected = notedAccount(wallet);
  if (expected) await askAccount(() => wallet.getPublicKey({ identityKey: true }), expected);
}

/** The same wallet, which confirms the account before it spends. One for each wallet, so it can be compared. */
export function guarded(wallet: WalletInterface): WalletInterface {
  if (page.selves.has(wallet)) return wallet;
  let made = page.made.get(wallet);
  if (!made) {
    made = new Proxy({} as WalletInterface, {
      has: (_t, name) => name in wallet,
      get: (_t, name) => {
        const v = Reflect.get(wallet, name, wallet) as unknown;
        if (typeof v !== 'function') return v;
        if (typeof name !== 'string' || !isSpend(name)) return v.bind(wallet);
        return async (...args: unknown[]) => {
          await confirmAccount(wallet);
          return v.apply(wallet, args);
        };
      },
    });
    page.made.set(wallet, made);
    page.from.set(made, wallet);
    asksItself(made, () => notedAccount(wallet));
  }
  return made;
}
