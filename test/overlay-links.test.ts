// @vitest-environment happy-dom
/**
 * 0.9.8: a click inside the card must not be cancelled. Both sheets closed on an outside click with
 * `ui.root.onclick = (e) => e.target === ui.root && done(null)`: for any click inside the card that returns false, and
 * a handler property that returns false cancels the event, so the "Browser extension" and "Get bWalletX" links never
 * opened (found on scammerscartel.com, 11 Dec 2026).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { chooseWallet, pickWallet } from '../src/modal';

const click = (t: Element) => {
  const e = new MouseEvent('click', { bubbles: true, cancelable: true });
  t.dispatchEvent(e);
  return e;
};
const root = () => document.querySelector('.bwx-ov') as HTMLElement;
/**
 * What the backdrop's onclick returns for a click on `t`. Browsers cancel the event when a handler property returns
 * false; happy-dom doesn't, so check the return value itself.
 */
const backdropReturns = (t: Element) => (root().onclick as (e: unknown) => unknown).call(root(), { target: t });

afterEach(() => document.querySelectorAll('.bwx-ov').forEach((n) => n.remove()));

describe('a click inside the sheet is never cancelled', () => {
  it('chooseWallet: the install-extension and Get bWalletX links still navigate', async () => {
    void chooseWallet([], { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36' });
    const links = Array.from(document.querySelectorAll('.bwx-ov a'));
    expect(links.length).toBeGreaterThan(0);
    for (const a of links) {
      expect(backdropReturns(a)).not.toBe(false);
      expect(click(a).defaultPrevented).toBe(false);
    }
    expect(root()).toBeTruthy(); // links leave the sheet open
  });

  it('chooseWallet: a click on the backdrop still closes it with null', async () => {
    const p = chooseWallet([]);
    click(root());
    await expect(p).resolves.toBeNull();
  });

  it('pickWallet: a click inside the card is not cancelled and does not close it', async () => {
    const p = pickWallet([]);
    const inner = root().querySelector('p,h2') as Element;
    expect(backdropReturns(inner)).not.toBe(false);
    expect(click(inner).defaultPrevented).toBe(false);
    expect(root()).toBeTruthy();
    click(root());
    await expect(p).resolves.toBeNull();
  });
});
