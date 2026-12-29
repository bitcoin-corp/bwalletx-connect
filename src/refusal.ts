/**
 * What a wallet's error says about the thing it was asked for: the person said no, it never started, or it isn't known what became of it.
 * ⚠ The code decides. The words are for people, and the same words are used for a payment that did go to the network, so
 * they are only looked at when there is no code, and then only as whole sentences that wallets are known to refuse with.
 */

/** The payment was approved, and may have been sent or will be. */
const MAYBE_SENT = new Set<unknown>(['ERR_UNCERTAIN_DELIVERY', 'ERR_SEND_QUEUED', 'ERR_REPEAT_PAYMENT', 'WERR_STORAGE_MAYBE_SENT', 'NO_ANSWER_MAYBE_SENT']);
const DECLINED = new Set<unknown>(['ERR_PERMISSION_DENIED', 4001]);
/** It ended before anything was signed or sent, and nobody said no. */
const NOT_SENT = new Set<unknown>(['ERR_WALLET_LOCKED', 'WERR_INSUFFICIENT_FUNDS', 'WERR_LOCAL_STORE_NEEDED', 'WERR_NOT_ACTIVE', 'WERR_SPENT_ELSEWHERE']);

/** The sentences bWalletX and @bsv/wallet-toolbox refuse with, where a transport loses the code. */
const DECLINED_TEXT =
  /^(permission denied\.?|permission denied by user|user denied reconnect|the user has denied the request for permission\.?|user dismissed the unlock request)$/i;

/** The error's code, or undefined. 1 is what @bsv/sdk puts on an error that came without one. */
export function errorCode(e: unknown): unknown {
  const { code, isError } = (e ?? {}) as { code?: unknown; isError?: unknown };
  return code == null || code === '' || (code === 1 && isError === true) ? undefined : code;
}
export const errorText = (e: unknown): string => String((e as { message?: unknown } | null | undefined)?.message ?? e ?? '');

/** Whether a payment that ended with this may have been sent, when the wallet's code says so; else undefined. */
export function saysSent(e: unknown): boolean | undefined {
  const code = errorCode(e);
  return MAYBE_SENT.has(code) ? true : DECLINED.has(code) || NOT_SENT.has(code) ? false : undefined;
}

/** The person said no in the wallet. */
export function declined(e: unknown): boolean {
  const code = errorCode(e);
  return code !== undefined ? DECLINED.has(code) : DECLINED_TEXT.test(errorText(e).trim());
}
