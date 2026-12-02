// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { appPairHref, isTouchDevice, pairingModal, webWalletPairUrl, WEB_WALLET_PAIR_URL } from '../src/modal';

const LINK = 'https://www.bwallet.space/pair?v=1&r=relay.example&c=AAAAAAAAAAAAAAAAAAAAAA&k=02aa&o=https%3A%2F%2Fsite.example&e=9999999999';
const nav = (userAgent: string, maxTouchPoints = 0) => ({ userAgent, maxTouchPoints }) as Navigator;
const mm = (coarse: boolean, hover: boolean) => (q: string) => ({ matches: q.includes('coarse') ? coarse : hover }) as MediaQueryList;

afterEach(() => document.querySelectorAll('.bwx-ov').forEach((e) => e.remove()));

describe('isTouchDevice', () => {
  it('phones and tablets are touch; desktops are not', () => {
    expect(isTouchDevice({ navigator: nav('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148') })).toBe(true);
    expect(isTouchDevice({ navigator: nav('Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari/537.36') })).toBe(true);
    expect(isTouchDevice({ navigator: nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 5) })).toBe(true); // iPadOS
    expect(isTouchDevice({ navigator: nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130', 0), matchMedia: mm(false, true) })).toBe(false);
    expect(isTouchDevice({ navigator: nav('Mozilla/5.0 (X11; Linux x86_64)'), matchMedia: mm(true, false) })).toBe(true);
    expect(isTouchDevice({ navigator: nav('Mozilla/5.0 (Windows NT 10.0) touch laptop'), matchMedia: mm(true, true) })).toBe(false);
    expect(isTouchDevice({})).toBe(false);
  });
});

describe('pairingModal on a phone', () => {
  it("mode 'app' shows Open bWalletX linking to the pairing universal link, and no QR", () => {
    const m = pairingModal({ mode: 'app' });
    m.onLink(LINK);
    expect(document.querySelector('.bwx-qr')).toBeNull();
    const open = document.querySelector('a.bwx-primary') as HTMLAnchorElement;
    expect(open.textContent).toBe('Open bWalletX');
    expect(open.getAttribute('href')).toBe(LINK);
    m.onCode('4821');
    expect(document.querySelector('.bwx-code')!.textContent).toBe('4821');
    m.close();
  });

  it('the web fallback opens web.bwalletx.com on this request (no copy and paste)', () => {
    const m = pairingModal({ mode: 'app' });
    m.onLink(LINK);
    const web = Array.from(document.querySelectorAll<HTMLAnchorElement>('a.bwx-btn')).find((b) => b.textContent?.includes('web wallet'))!;
    expect(web.target).toBe('_blank');
    expect(web.getAttribute('href')).toBe(webWalletPairUrl(LINK));
    m.close();
  });

  it("Android: 'Open bWalletX' is an intent for bwalletx://pair with the https link as the fallback", () => {
    const ua = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/142.0 Mobile Safari/537.36';
    const href = appPairHref(LINK, ua);
    expect(href.startsWith(`intent://pair?${new URL(LINK).searchParams}#Intent;scheme=bwalletx;`)).toBe(true);
    expect(href.endsWith(`S.browser_fallback_url=${encodeURIComponent(LINK)};end`)).toBe(true);
    expect(appPairHref(LINK, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148')).toBe(LINK);
    expect(appPairHref('https://evil.example/x', ua)).toBe('https://evil.example/x');
  });

  it("mode 'web': the web wallet link, Copy link and the code; no QR", () => {
    const m = pairingModal({ mode: 'web' });
    m.onLink(LINK);
    expect(document.querySelector('.bwx-qr')).toBeNull();
    const open = document.querySelector('a.bwx-primary') as HTMLAnchorElement;
    expect(open.textContent).toBe('Open web.bwalletx.com');
    expect(open.getAttribute('href')).toBe(`${WEB_WALLET_PAIR_URL}?bwxpair=1&${new URL(LINK).searchParams}`);
    m.onCode('4821');
    expect(document.querySelector('.bwx-code')!.textContent).toBe('4821');
    m.close();
  });

  it('cancel aborts in app mode; auto mode on a desktop still shows the QR', () => {
    const m = pairingModal({ mode: 'app' });
    m.onLink(LINK);
    (Array.from(document.querySelectorAll('button.bwx-btn')).find((b) => b.textContent === 'Cancel') as HTMLButtonElement).click();
    expect(m.signal!.aborted).toBe(true);
    expect(document.querySelector('.bwx-ov')).toBeNull();

    const d = pairingModal({ mode: 'qr' });
    d.onLink(LINK);
    expect(document.querySelector('.bwx-qr svg')).not.toBeNull();
    expect(document.querySelector('a.bwx-primary')).toBeNull();
    d.close();
  });
});
