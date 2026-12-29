/**
 * The flow entry points, called through the hosted seam (runtime.ts) so a fix on the channel reaches every site.
 * Same names, signatures and types as the bundled ones. Pure helpers and constants are exported straight from their
 * modules and always run bundled.
 */
import * as accessClient from './access-client.js';
import * as connectFlow from './connect-flow.js';
import * as discover from './discover.js';
import * as metanet from './metanet.js';
import * as modal from './modal.js';
import * as pair from './pair.js';
import * as payment from './pay.js';
import * as signin from './signin.js';
import * as wallets from './wallets.js';
import { viaHosted } from './runtime.js';

export const findBwalletX = viaHosted('findBwalletX', discover.findBwalletX);
export const discoverBwalletX = viaHosted('discoverBwalletX', discover.discoverBwalletX);
export const prewarmBwalletX = viaHosted('prewarmBwalletX', discover.prewarmBwalletX, 'peek');

export const pairBwalletX = viaHosted('pairBwalletX', pair.pairBwalletX);
export const restorePairing = viaHosted('restorePairing', pair.restorePairing);
// Always this copy: it is the one that took the return off the address (stripReturnHash keeps the page on it).
export { resumeConnect } from './pair.js';
export const resumeReturnedPairing = viaHosted('resumeReturnedPairing', pair.resumeReturnedPairing);

export const signInWithBwalletX = viaHosted('signInWithBwalletX', signin.signInWithBwalletX);
export const signInAndVerify = viaHosted('signInAndVerify', signin.signInAndVerify);
export const connectBwalletX = viaHosted('connectBwalletX', signin.connectBwalletX);

export const pay = viaHosted('pay', payment.pay);
export const tip = viaHosted('tip', payment.tip);
export const buyToken = viaHosted('buyToken', payment.buyToken);

export const discoverWallets = viaHosted('discoverWallets', wallets.discoverWallets);
export const pairingModal = viaHosted('pairingModal', modal.pairingModal, 'now');
export const pickWallet = viaHosted('pickWallet', modal.pickWallet);
export const chooseWallet = viaHosted('chooseWallet', modal.chooseWallet);

export const requestAccess = viaHosted('requestAccess', accessClient.requestAccess);
export const proveHoldings = viaHosted('proveHoldings', accessClient.proveHoldings);

export const runConnect = viaHosted('runConnect', connectFlow.runConnect);
export const runSilentMetanet = viaHosted('runSilentMetanet', connectFlow.runSilentMetanet);
export const connectMetanetDesktop = viaHosted('connectMetanetDesktop', metanet.connectMetanetDesktop);
export const trySilentMetanet = viaHosted('trySilentMetanet', metanet.trySilentMetanet);
// The once-per-load silent attempt lives in whichever copy runs the flows.
export const silentAttemptUsed = viaHosted('silentAttemptUsed', metanet.silentAttemptUsed, 'peek');
export const claimSilentAttempt = viaHosted('claimSilentAttempt', metanet.claimSilentAttempt, 'now');
export const resetSilentAttempt = viaHosted('resetSilentAttempt', metanet.resetSilentAttempt, 'now');
