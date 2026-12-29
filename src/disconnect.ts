import { clearPairing, type PairConnectionOptions } from './pair.js';

/**
 * Disconnect, for your own Disconnect button. It forgets a phone pairing (as clearPairing does) and tells the bWalletX
 * extension that this site is disconnected, so the wallet asks before the site connects again.
 *
 *   button.onclick = () => void disconnect();
 *
 * ⚠ Only when the person presses Disconnect. Not when the wallet changed account, not when a session ran out, not on load.
 *
 * In a frame: the extension listens to the page in the tab, not to frames in it, so only the pairing is forgotten there. The
 * outer page must call disconnect() itself, for its own site. This never asks the outer page to do it: any frame could send
 * such a message, and a stranger's frame could then sign people out of the site it sits in.
 */
export async function disconnect(opts: Pick<PairConnectionOptions, 'storage' | 'storageKey'> = {}): Promise<void> {
  // To this window only, at once. The extension takes the site from the browser, never from the message.
  try {
    window.postMessage({ type: 'bwallet:disconnect' }, location.origin);
  } catch {
    /* no window, or a page with no address of its own */
  }
  await clearPairing(opts);
}
