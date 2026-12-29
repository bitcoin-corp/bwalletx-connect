/** How bWalletX ends a payment, and what a site is to be told: the same whichever way the wallet is reached. */
export interface WalletFailure {
  code: string;
  message: string;
  class?: string;
}
type Row = [name: string, error: WalletFailure, code: string, maybeSent: boolean];
const UNLOCK_CLOSED = 'User dismissed the unlock request';
const uncertain = 'uncertain-delivery';

export const WALLET_FAILURES: Row[] = [
  ['a class of uncertain delivery, whatever the code', { code: 'WERR_NOT_ACTIVE', message: 'x', class: uncertain }, 'WALLET_ERROR', true],
  ['the same with the code of a No', { code: 'ERR_PERMISSION_DENIED', message: 'Permission denied.', class: uncertain }, 'WALLET_ERROR', true],
  ['the same with too little money', { code: 'WERR_INSUFFICIENT_FUNDS', message: 'Insufficient funds', class: uncertain }, 'WALLET_ERROR', true],
  ['another class decides nothing', { code: 'ERR_INTERNAL', message: 'x', class: 'permission-denied' }, 'WALLET_ERROR', true],
  ['a No', { code: 'ERR_PERMISSION_DENIED', message: 'Permission denied.', class: 'permission-denied' }, 'WALLET_REJECTED', false],
  ['the unlock window was closed', { code: 'ERR_WALLET_UNAVAILABLE', message: UNLOCK_CLOSED, class: 'unavailable' }, 'WALLET_REJECTED', false],
  ['the same, as a No', { code: 'ERR_PERMISSION_DENIED', message: UNLOCK_CLOSED, class: 'permission-denied' }, 'WALLET_REJECTED', false],
  ['unavailable, with other words', { code: 'ERR_WALLET_UNAVAILABLE', message: `${UNLOCK_CLOSED}.`, class: 'unavailable' }, 'WALLET_ERROR', true],
  ['unavailable, with the words of a No', { code: 'ERR_WALLET_UNAVAILABLE', message: 'Permission denied.', class: 'unavailable' }, 'WALLET_ERROR', true],
  ['unreachable', { code: 'ERR_WALLET_UNREACHABLE', message: 'Nothing was sent. Try again.', class: 'unreachable' }, 'WALLET_ERROR', true],
  ['unreachable, with the words for the unlock window', { code: 'ERR_WALLET_UNREACHABLE', message: UNLOCK_CLOSED, class: 'unreachable' }, 'WALLET_ERROR', true],
  ['uncertain delivery', { code: 'ERR_UNCERTAIN_DELIVERY', message: 'The user aborted a request.', class: uncertain }, 'WALLET_ERROR', true],
  ['left unticked', { code: 'ERR_LEFT_UNTICKED', message: 'This was left unticked in bWalletX.', class: 'permission-denied' }, 'WALLET_ERROR', false],
  ['a blocked site', { code: 'ERR_SITE_BLOCKED', message: 'You blocked this site.', class: 'policy-blocked' }, 'WALLET_ERROR', false],
  ['payees that can’t be read', { code: 'ERR_SPEND_NOT_COVERED', message: 'It was not shown or paid.', class: 'policy-blocked' }, 'WALLET_ERROR', false],
  ['a card nobody answered', { code: 'ERR_PROMPT_EXPIRED', message: 'Nobody answered.', class: 'unavailable' }, 'WALLET_ERROR', false],
  ['too little money', { code: 'WERR_INSUFFICIENT_FUNDS', message: 'x', class: 'insufficient-funds' }, 'INSUFFICIENT_FUNDS', false],
];
