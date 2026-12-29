/** Device checks shared by the modal and the Metanet Desktop option (no DOM created here). */
/**
 * True on a phone or tablet: a coarse pointer with no hover, or a mobile user agent (iPadOS reports
 * a Mac UA, so touch points count too). Scanning a QR shown on the same screen is impossible there.
 */
export function isTouchDevice(env: { navigator?: Navigator; matchMedia?: (q: string) => MediaQueryList } = globalThis as never): boolean {
  const nav = env.navigator;
  if (!nav) return false;
  const ua = nav.userAgent ?? '';
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua)) return true;
  if (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1) return true;
  try {
    return !!env.matchMedia?.('(pointer: coarse)').matches && !env.matchMedia?.('(hover: hover)').matches;
  } catch {
    return false;
  }
}

/** The person has to connect from the page itself: a phone only opens the wallet app from there. */
export const TOP_PAGE_NEEDED = 'TOP_PAGE_NEEDED';
export const topPageError = () =>
  Object.assign(
    new Error('This page is inside a frame, and a phone only opens bWalletX from the page itself. Start connecting in the top page (window.top), not in a frame.'),
    { name: 'TopPageNeededError', code: TOP_PAGE_NEEDED },
  );
/** On a phone or tablet, inside another page. A frame that belongs to the wallet itself never gets as far as pairing. */
export function framedOnTouch(): boolean {
  if (typeof window === 'undefined' || !isTouchDevice()) return false;
  try {
    return window.parent !== window;
  } catch {
    return true;
  }
}
