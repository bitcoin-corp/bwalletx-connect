/**
 * The account that is open in the wallet is the one this page is connected as. A person can change account in the wallet
 * at any time, so it is asked right before every call that spends, and the call isn't made for another account.
 */
import type { WalletInterface } from '@bsv/sdk';
import { ANOTHER_WALLET } from './codes.js';
import { declined, saysSent } from './refusal.js';
import type { Brc100Wallet } from './wallet-like.js';

/** The BRC-100 calls that make or finish a payment. */
const SPENDS = new Set(['createAction', 'signAction']);
export const isSpend = (action: string) => SPENDS.has(action);

/** How long a wallet that doesn't answer is waited for: it may have to be unlocked first. */
export const ACCOUNT_ANSWER_MS = 120_000;
/** How long an answer counts, from just before the question went. After that the person may have changed account. */
export const CONFIRMED_MS = 10_000;
/** The same for a wallet on this phone: the person has to go there, answer, and come back before the payment can go. */
export const CONFIRMED_SAME_PHONE_MS = 120_000;
/** How often it is asked for one payment, when the answers take longer than that. */
export const ASK_TIMES = 3;

interface Accounts {
  /** Who the page is connected as, for each wallet. null: it was connected, and isn't any more. */
  keys: WeakMap<object, string | null>;
  /** Wallets that ask before they spend, by themselves, and whom they expect. */
  selves: WeakMap<object, () => string | null | undefined>;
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
 * null: disconnected. This wallet then doesn't pay for the page until somebody is connected with it again.
 */
export function connectedAs(wallet: object | null | undefined, identityKey: string | null | undefined): void {
  if (!wallet) return;
  const key = keyOf(identityKey);
  if (key) page.keys.set(rawOf(wallet), key);
  else if (identityKey === null) page.keys.set(rawOf(wallet), null);
}
/** Set by `connectedAs` for this wallet. */
export const notedAccount = (wallet: object): string | null | undefined => page.keys.get(rawOf(wallet));
/** Who the page is connected as with this wallet, when it is known. */
export const connectedAccount = (wallet: object): string | null | undefined => notedAccount(wallet) ?? page.selves.get(wallet)?.();
/** This wallet asks by itself before it spends (a paired one). */
export const asksItself = (wallet: object, expects: () => string | null | undefined) => void page.selves.set(wallet, expects);

const codeOf = (e: unknown) => (e as { code?: string | number } | null)?.code;

const stopped = (why: string, code: string | number, cause?: unknown) => Object.assign(new Error(why), { code, maybeSent: false, ...(cause !== undefined && { cause }) });
/** Too slow, each time: the person may have changed account since. */
export const tooSlow = () => stopped('Your wallet took too long to confirm which account is open, so nothing was sent. Open it and try again.', 'ACCOUNT_NOT_CONFIRMED');

/** When a question went: `ask` puts a later time there when it had to wait before it could go. */
export interface Asked {
  at: number;
}
/** Who the page is connected as, read again: it can change while the wallet is asked. */
export type Expects = () => string | null | undefined;
/** Stop when the page is connected as somebody else by now, or as nobody. */
export function stillAs(expected: string, expects: Expects): void {
  if (expects() !== expected) throw stopped('The account connected here changed while your wallet was asked, so nothing was sent. Try again.', ANOTHER_WALLET);
}

/**
 * Ask who is open, and stop unless it is `expected`. Resolves with when the question went that was answered in time: what it
 * said counts from then, not from the answer. Whatever it throws says `maybeSent: false`: no payment was asked for yet.
 */
export async function askAccount(ask: (asked: Asked) => Promise<{ publicKey: string }>, expected: string | null, expects: Expects, ms = ACCOUNT_ANSWER_MS, counts = CONFIRMED_MS): Promise<number> {
  if (expected === null) throw stopped('This page isn’t connected with this wallet any more, so nothing was sent. Connect again.', ANOTHER_WALLET);
  for (let n = 0; n < ASK_TIMES; n++) {
    const asked = { at: Date.now() };
    await askOnce(() => ask(asked), expected, ms);
    stillAs(expected, expects);
    if (Date.now() - asked.at < counts) return asked.at;
  }
  throw tooSlow();
}

async function askOnce(ask: () => Promise<{ publicKey: string }>, expected: string, ms: number): Promise<void> {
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
    // Only the question failed. ⚠ Not with a code that says of a payment that it may have been sent.
    const code = declined(e) ? 'ERR_PERMISSION_DENIED' : saysSent(e) ? undefined : codeOf(e);
    throw stopped(`Your wallet didn’t confirm which account is open, so nothing was sent: ${why}`, code ?? 'ACCOUNT_NOT_CONFIRMED', e);
  } finally {
    clearTimeout(timer);
  }
  if (open !== expected.toLowerCase())
    throw stopped('Another account is open in your wallet than the one connected here, so nothing was sent. Change back to it, or connect again.', ANOTHER_WALLET);
}

/**
 * Call this right before your own `wallet.createAction` or `signAction`, on a wallet you hold yourself. Rejects with code
 * ANOTHER_WALLET when another account is open than the one the page is connected as, or when it was disconnected. `pay`, `tip`, `buyToken`, a paired
 * wallet and the provider's wallet do it by themselves; for those, and when nobody was ever connected with it, it does nothing.
 */
export async function confirmAccount(wallet: Pick<Brc100Wallet, 'getPublicKey'>): Promise<void> {
  (await confirmed(wallet))();
}
/** The same. What it resolves with is called right before the payment, with nothing in between: it looks once more. */
export async function confirmed(wallet: Pick<Brc100Wallet, 'getPublicKey'>): Promise<() => void> {
  const expects = () => notedAccount(wallet);
  const expected = expects();
  if (page.selves.has(wallet) || expected === undefined) return () => {};
  await askAccount(() => wallet.getPublicKey({ identityKey: true }), expected, expects);
  return () => stillAs(expected!, expects);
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
          (await confirmed(wallet))();
          try {
            return await v.apply(wallet, args);
          } catch (e) {
            const maybeSent = saysSent(e);
            if (maybeSent !== undefined && e instanceof Error && Object.isExtensible(e)) Object.assign(e, { maybeSent });
            throw e;
          }
        };
      },
    });
    page.made.set(wallet, made);
    page.from.set(made, wallet);
    asksItself(made, () => notedAccount(wallet));
  }
  return made;
}
