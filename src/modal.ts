/**
 * Built-in UI: the pairing QR modal and the wallet picker. Plain DOM, no framework, only created
 * when called in a browser.
 */
import qrcode from 'qrcode-generator';
import { noteSameDevice, type PairingOptions } from './pair.js';
import { isLocalDesktop, type WalletOption } from './wallets.js';
import { metanetOffered, metanetOption, METANET_NOTE } from './metanet.js';
import { GET_URL, markSvg } from './element.js';
import { chooserOrder, isPresentBwalletX, substrateOf } from './choice.js';
import { framedOnTouch, isTouchDevice, topPageError } from './device.js';
import { browserHint } from './protocol.js';

export { isTouchDevice };

/**
 * (Unreleased) The ways to connect bWalletX, shown as ONE sheet when no wallet answered at once (owner, 2 Dec 2026).
 *   - 'app'       phone: open the bWalletX app on this phone (after Connect it brings the user back to this page);
 *   - 'web'       the web wallet, web.bwalletx.com, opened on this request;
 *   - 'get'       phone: get bWalletX;
 *   - 'phone'     computer: scan a QR with the bWalletX app on a phone;
 *   - 'extension' computer: the Chrome extension (installed: use it; not installed: install it; in a browser it
 *                 isn't made for, e.g. Firefox or Safari, it goes after Web wallet and says so);
 *   - 'desktop'   computer: a desktop wallet that answered on this computer (only when one was found, e.g. with
 *                 discoverWallets({ probeLocal: true }), which is opt-in: Chrome asks for local network access).
 * Other BRC-100 wallets sit under a quiet "Other wallets" link, never in this list. HandCash is never a default.
 */
export type ConnectWay = 'app' | 'web' | 'get' | 'phone' | 'extension' | 'desktop';

/** The ways for this device, in the default order. */
export function connectWays(o: { touch: boolean; desktopFound?: boolean; noExtension?: boolean }): ConnectWay[] {
  if (o.touch) return ['app', 'web', 'get'];
  const base: ConnectWay[] = o.noExtension ? ['phone', 'web', 'extension'] : ['phone', 'extension', 'web'];
  return o.desktopFound ? [...base, 'desktop'] : base;
}

/** Browsers known to have no bWalletX extension yet (it is built for Chromium). Unknown browsers keep the usual row. */
const NO_EXTENSION_BROWSERS: Record<string, string> = { firefox: 'Firefox', safari: 'Safari', samsung: 'Samsung Internet' };

/** The browser's name when it has no bWalletX extension yet (e.g. "Firefox"), else null. */
export function extensionUnavailableIn(ua = typeof navigator !== 'undefined' ? navigator.userAgent ?? '' : ''): string | null {
  return NO_EXTENSION_BROWSERS[browserHint(ua)] ?? null;
}

/** The last way used on this device goes first; the rest keep their order. */
export function orderConnectWays(ways: readonly ConnectWay[], remembered: ConnectWay | null): ConnectWay[] {
  if (!remembered || !ways.includes(remembered)) return [...ways];
  return [remembered, ...ways.filter((w) => w !== remembered)];
}

/** localStorage key for the last way used on this device (per origin, as localStorage is). */
export const CONNECT_WAY_KEY = 'bwalletx.connect.way';
const REMEMBERED_WAYS: readonly ConnectWay[] = ['app', 'web', 'phone', 'extension', 'desktop'];
type KV = Pick<Storage, 'getItem' | 'setItem'>;
const localKv = (): KV | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function rememberedConnectWay(kv: KV | null = localKv()): ConnectWay | null {
  try {
    const v = kv?.getItem(CONNECT_WAY_KEY) ?? null;
    return v && (REMEMBERED_WAYS as readonly string[]).includes(v) ? (v as ConnectWay) : null;
  } catch {
    return null;
  }
}

export function rememberConnectWay(way: ConnectWay, kv: KV | null = localKv()): void {
  if (!REMEMBERED_WAYS.includes(way)) return;
  try {
    kv?.setItem(CONNECT_WAY_KEY, way);
  } catch {
    /* private mode: nothing remembered, nothing breaks */
  }
}

/** Where "Browser extension" sends someone who hasn't installed it. */
export const EXTENSION_URL = 'https://bwalletx.com/extension';
/** The web wallet's own entry for a pairing link (bWalletX src/mobile/pair/links.ts reads `bwxpair=1`). */
export const WEB_WALLET_PAIR_URL = 'https://web.bwalletx.com/m/settings';

function pairQuery(link: string): string | null {
  try {
    const u = new URL(link);
    return u.protocol === 'https:' && u.pathname === '/pair' ? u.searchParams.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The link that opens the bWalletX app on this phone for a pairing link (https://www.bwallet.space/pair?…).
 * Android: an intent for bwalletx://pair?… with the https link as the fallback, so it opens the app whether or not
 * Android verified the https app link (an unverified one opens the bwallet.space web page instead), and a phone
 * without the app gets that page (web wallet, Get bWallet). Elsewhere: the https link, a universal link on iOS
 * (bwalletx:// would show Safari's "address is invalid" error when the app isn't installed).
 */
export function appPairHref(link: string, ua = typeof navigator !== 'undefined' ? navigator.userAgent ?? '' : ''): string {
  const q = pairQuery(link);
  if (!q || !/Android/i.test(ua)) return link;
  return `intent://pair?${q}#Intent;scheme=bwalletx;S.browser_fallback_url=${encodeURIComponent(link)};end`;
}

/** The web wallet opened on this pairing request: no copy and paste. */
export function webWalletPairUrl(link: string): string {
  const q = pairQuery(link);
  return q ? `${WEB_WALLET_PAIR_URL}?bwxpair=1&${q}` : WEB_WALLET_PAIR_URL;
}

/**
 * How the next pairing link is shown, set by the sheet when the user picks a pairing way ('phone' → QR, 'app' → open
 * the app, 'web' → the web wallet) and taken by pairingModal's onLink. One pairing option serves all three.
 */
let nextVia: 'qr' | 'app' | 'web' | null = null;
const takeVia = () => {
  const v = nextVia;
  nextVia = null;
  return v;
};

const CSS = `
.bwx-ov{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px;font:15px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.bwx-box{background:#0b0b0b;color:#f4f1e8;border:1px solid #3a3220;border-radius:16px;width:min(360px,100%);padding:20px;box-shadow:0 20px 60px rgba(0,0,0,.5)}
.bwx-box h2{margin:0 0 6px;font-size:18px;color:#e8c766}
.bwx-box p{margin:0 0 14px;color:#bdb6a3;font-size:14px}
.bwx-qr{background:#fff;border-radius:12px;padding:12px;display:flex;justify-content:center}
.bwx-qr svg{width:100%;height:auto;max-width:260px}
.bwx-code{margin:14px 0 0;text-align:center;font-size:28px;letter-spacing:.3em;color:#e8c766;font-variant-numeric:tabular-nums}
.bwx-row{display:flex;gap:8px;margin-top:14px}
.bwx-btn{flex:1;border:1px solid #3a3220;background:#15130e;color:#f4f1e8;border-radius:10px;padding:10px 12px;font:inherit;cursor:pointer}
.bwx-btn:hover{border-color:#e8c766}
a.bwx-btn{display:block;text-align:center;text-decoration:none;box-sizing:border-box}
.bwx-primary{background:linear-gradient(180deg,#fcd34d,#f59e0b);color:#000;border:0;font-weight:700;min-height:48px;padding:13px 12px}
.bwx-stack{display:flex;flex-direction:column;gap:8px}
.bwx-list{display:flex;flex-direction:column;gap:8px}
.bwx-opt{display:flex;align-items:center;gap:10px;text-align:left}
.bwx-opt img{width:24px;height:24px;border-radius:6px}
.bwx-tag{margin-left:auto;font-size:11px;color:#8d866f;white-space:nowrap}
.bwx-opt{min-height:48px;box-sizing:border-box}
a.bwx-btn.bwx-opt{display:flex;text-align:left}
.bwx-btn:focus{outline:none}
.bwx-btn:focus-visible{outline:2px solid #e8c766;outline-offset:2px}
.bwx-mk{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;border-radius:50%;background:#000}
.bwx-ico{display:inline-grid;place-items:center;flex:none;width:28px;height:28px;border-radius:8px;background:#2a2518;color:#e8c766;font-weight:700;font-size:13px}
.bwx-opt img{width:28px;height:28px;border-radius:8px;flex:none}
.bwx-txt{display:flex;flex-direction:column;min-width:0;gap:1px}
.bwx-txt b{font-weight:600}
.bwx-txt small{font-size:12px;color:#8d866f;font-weight:400}
.bwx-primary .bwx-txt small{color:rgba(0,0,0,.68)}
.bwx-primary .bwx-tag{color:rgba(0,0,0,.6)}
.bwx-sep{font-size:12px;color:#8d866f;margin:6px 2px 0}
.bwx-foot{font-size:12px;color:#8d866f;margin:12px 0 0}
.bwx-lnk{display:block;margin:12px auto 0;background:none;border:0;color:#8d866f;font:inherit;font-size:13px;text-decoration:underline;cursor:pointer}
.bwx-lnk:hover{color:#e8c766}
`;

function mount(): { root: HTMLDivElement; box: HTMLDivElement; close: () => void } {
  const root = document.createElement('div');
  root.className = 'bwx-ov';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  const style = document.createElement('style');
  style.textContent = CSS;
  const box = document.createElement('div');
  box.className = 'bwx-box';
  root.append(style, box);
  document.body.appendChild(root);
  return { root, box, close: () => root.remove() };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** An SVG QR code for `text` (error correction M). */
export function qrSvg(text: string): string {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}


export interface PairingModalOptions {
  title?: string;
  /**
   * 'qr' shows the pairing QR (desktop). 'app' hands off to the bWalletX app on this device: the
   * pairing link is a universal link / Android app link that opens the app, and the bwallet.space
   * page behind it explains what to do when the app is not installed. Default 'auto': 'app' on touch
   * devices, 'qr' elsewhere.
   */
  mode?: 'auto' | 'qr' | 'app' | 'web';
  /** Called when the user closes the modal (the pairing is then aborted). */
  onCancel?: () => void;
}

/**
 * PairingOptions that show a QR modal. Pass to signInWithBwalletX({ pairing: pairingModal() }) or
 * connectBwalletX. The modal opens when the link is ready and shows the match code. Call `close()`
 * once pairing settles (useBwalletX does this for you); Cancel aborts the pairing.
 */
export function pairingModal(o: PairingModalOptions = {}): PairingOptions & { close(): void } {
  const ac = new AbortController();
  let ui: ReturnType<typeof mount> | null = null;
  let codeEl: HTMLDivElement | null = null;
  let shownVia: 'qr' | 'app' | 'web' | null = null;
  const close = () => {
    ui?.close();
    ui = null;
  };
  ac.signal.addEventListener('abort', close);
  // 0.9.0, same phone: ask bWalletX to send the user back to this page after Connect (it can't otherwise: Safari and
  // Chrome never come back on their own), and say which browser to return to.
  // In a frame the sheet's pick was the QR for another device: then nothing comes back here.
  const sameDevice = o.mode === 'app' || ((o.mode ?? 'auto') !== 'qr' && isTouchDevice() && !(nextVia === 'qr' && framedOnTouch()));
  const cancelButton = () => {
    const cancel = el('button', 'bwx-btn', 'Cancel');
    cancel.onclick = () => {
      o.onCancel?.();
      ac.abort();
    };
    return cancel;
  };
  // origin + path only: a query (OAuth codes, tokens) or fragment never goes into a pairing link (review 22 Nov 2026).
  const here = typeof location !== 'undefined' ? `${location.origin}${location.pathname}` : '';
  return {
    signal: ac.signal,
    close,
    ...(sameDevice && here && { returnTo: here }),
    onStart() {
      if (typeof document === 'undefined' || ac.signal.aborted) return;
      close();
      ui = mount();
      const p = el('p', '', 'One moment…');
      p.setAttribute('role', 'status');
      const row = el('div', 'bwx-row');
      row.append(cancelButton());
      ui.box.append(el('h2', '', o.title ?? 'Connect bWalletX'), p, row);
    },
    onPaired() {
      // Connected. With an older bWalletX the sign-in is a second approval there: say so, and offer the way back.
      const p = ui?.box.querySelector('p');
      if (!p || !sameDevice || shownVia !== 'app') return;
      p.textContent = 'Connected. If bWalletX asks you to approve the sign-in, approve it there, then come back to this page.';
      const stack = ui?.box.querySelector('.bwx-stack');
      const open = stack?.querySelector('a.bwx-primary') as HTMLAnchorElement | null;
      if (open) {
        // Brings the app to the front without starting a new pairing (bwalletx:// opens the app; nothing to parse).
        open.href = 'bwalletx://open';
        open.textContent = 'Open bWalletX to approve';
      }
    },
    onLink(link) {
      if (typeof document === 'undefined') return;
      close();
      ui = mount();
      // The sheet's pick wins for this link; then the mode; 'auto' is the app on a phone, the QR elsewhere.
      const picked = takeVia();
      const via = picked ?? (o.mode === 'app' || o.mode === 'web' || o.mode === 'qr' ? o.mode : isTouchDevice() ? 'app' : 'qr');
      shownVia = via;
      const app = via === 'app';
      const h = el('h2', '', o.title ?? 'Connect bWalletX');
      const cancel = cancelButton();
      codeEl = el('div', 'bwx-code', '');
      codeEl.setAttribute('aria-live', 'polite');
      if (app) {
        // Same device: no QR to scan. The link opens the bWalletX app (universal link); approve there,
        // then come back to this tab, which is still waiting on the pairing channel.
        const p = el('p', '', 'Open bWalletX and approve. It brings you back to this page.');
        const stack = el('div', 'bwx-stack');
        const open = el('a', 'bwx-btn bwx-primary', 'Open bWalletX');
        open.href = appPairHref(link);
        open.rel = 'noopener';
        open.addEventListener('click', () => noteSameDevice(link, 'app'));
        // The web wallet opens on this same request (no copy and paste); its Return comes back here too.
        const web = el('a', 'bwx-btn', 'Use the web wallet instead');
        web.href = webWalletPairUrl(link);
        web.target = '_blank';
        web.rel = 'noopener';
        web.addEventListener('click', () => noteSameDevice(link, 'web'));
        stack.append(open, web, cancel);
        ui.box.append(h, p, codeEl, stack);
        return;
      }
      if (via === 'web') {
        // The web wallet opens on this request. A link the user taps, not window.open after an await (blocked).
        const p = el('p', '', 'Open the web wallet and approve. Check it shows the same code.');
        const stack = el('div', 'bwx-stack');
        const open = el('a', 'bwx-btn bwx-primary', 'Open web.bwalletx.com');
        open.href = webWalletPairUrl(link);
        open.target = '_blank';
        open.rel = 'noopener';
        open.addEventListener('click', () => noteSameDevice(link, 'web'));
        const copy = el('button', 'bwx-btn', 'Copy link');
        copy.onclick = () => void navigator.clipboard?.writeText(link).then(() => (copy.textContent = 'Copied'));
        stack.append(open, copy, cancel);
        ui.box.append(h, p, codeEl, stack);
        return;
      }
      const p = el('p', '', 'Scan with bWalletX on your phone, or paste the link into web.bwalletx.com.');
      const qr = el('div', 'bwx-qr');
      qr.innerHTML = qrSvg(link);
      const row = el('div', 'bwx-row');
      const copy = el('button', 'bwx-btn', 'Copy link');
      copy.onclick = () => void navigator.clipboard?.writeText(link).then(() => (copy.textContent = 'Copied'));
      row.append(copy, cancel);
      ui.box.append(h, p, qr, codeEl, row);
    },
    onCode(code) {
      if (codeEl) {
        codeEl.textContent = code;
        const p = ui?.box.querySelector('p');
        if (p) p.textContent = 'Check bWalletX shows the same code, then tap Connect.';
      }
    },
  };
}

/** Show the picker; resolves with the chosen option, or null if closed. */
export function pickWallet(options: WalletOption[], o: { title?: string } = {}): Promise<WalletOption | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const ui = mount();
    const done = (w: WalletOption | null) => {
      ui.close();
      resolve(w);
    };
    ui.box.append(el('h2', '', o.title ?? 'Choose a wallet'));
    if (!options.length) ui.box.append(el('p', '', 'No wallet found. Get bWalletX at bwalletx.com.'));
    const list = el('div', 'bwx-list');
    for (const w of options) {
      const b = el('button', 'bwx-btn bwx-opt');
      if (w.icon) {
        const img = el('img');
        img.src = w.icon;
        img.alt = '';
        b.append(img);
      }
      b.append(el('span', '', w.name));
      if (w.kind === 'handcash') b.append(el('span', 'bwx-tag', 'until BRC-100'));
      b.onclick = () => done(w);
      list.append(b);
    }
    const cancel = el('button', 'bwx-btn', 'Cancel');
    cancel.onclick = () => done(null);
    ui.root.onclick = (e) => {
      // A block body on purpose: a handler property that returns false cancels the click, which killed the links.
      if (e.target === ui.root) done(null);
    };
    ui.box.append(list, el('div', 'bwx-row'));
    (ui.box.lastChild as HTMLElement).append(cancel);
  });
}

export interface ChooseWalletOptions {
  /** Default "Choose a wallet". */
  title?: string;
  /** Where "Get bWalletX" points. Default https://bwalletx.com/get */
  getUrl?: string;
  /**
   * Offer "Use Metanet Desktop or another BRC-100 wallet" (0.7.0; was "Desktop wallet"). Default true. It calls
   * localhost:3321 only when tapped (metanetOption), never while the chooser opens, and is never shown on a phone or
   * inside a frame.
   */
  desktop?: boolean;
  /** Where "Browser extension" points when it isn't installed. Default https://bwalletx.com/extension */
  extensionUrl?: string;
  /** Show the other wallets at once (the sheet was opened from "Other wallets"). Default false: a quiet link. */
  showOthers?: boolean;
  /** Default navigator.userAgent. Decides whether the extension row says it isn't made for this browser. */
  userAgent?: string;
}

function optionRow(w: WalletOption, primary: boolean, sub?: string, tag?: string): HTMLButtonElement {
  const b = el('button', `bwx-btn bwx-opt${primary ? ' bwx-primary' : ''}`);
  b.type = 'button';
  b.dataset.wallet = w.id;
  if (w.isBwalletX) {
    const mk = el('span', 'bwx-mk');
    mk.innerHTML = markSvg(18);
    b.append(mk);
  } else if (w.icon) {
    const img = el('img');
    img.src = w.icon;
    img.alt = '';
    b.append(img);
  } else {
    b.append(el('span', 'bwx-ico', (w.name.trim().charAt(0) || 'W').toUpperCase()));
  }
  const t = el('span', 'bwx-txt');
  t.append(el('b', '', w.name));
  if (sub) t.append(el('small', '', sub));
  b.append(t);
  if (tag) b.append(el('span', 'bwx-tag', tag));
  return b;
}

/**
 * The sheet of ways to connect (owner, 2 Dec 2026; was the 0.5.6 wallet chooser). ONE sheet, big plain rows, bWalletX
 * only, the last way used on this device first (connectWays, rememberedConnectWay):
 *   - computer: Phone (scan a QR with the bWalletX app) · Browser extension (gold when it is here; else install it)
 *     · Web wallet · Desktop app (only when one answered on this computer);
 *   - phone: Open the bWalletX app · Web wallet · Get bWalletX.
 * bWalletX in the app's own browser (in-app or its frame) is a gold first row. Every other wallet (other BRC-100
 * wallets that were detected, "Use Metanet Desktop or another BRC-100 wallet" on computers, app-supplied options with
 * HandCash last) sits under a quiet "Other wallets" link. Resolves with the chosen option, or null when closed. The
 * phone, app and web rows all resolve with the phone-pairing option; pairingModal then shows the QR, the app link or
 * the web wallet link. "Get bWalletX" and "install the extension" are links and leave the sheet open.
 */
export function chooseWallet(options: readonly WalletOption[], o: ChooseWalletOptions = {}): Promise<WalletOption | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  // On a phone, the wallet on this same phone can't be opened from inside a frame. A QR for another device works.
  const framed = framedOnTouch();
  if (framed && !options.length) return Promise.reject(topPageError());
  nextVia = null;
  return new Promise((resolve) => {
    const ui = mount();
    ui.root.dataset.bwxChooser = '';
    const done = (w: WalletOption | null, way?: ConnectWay) => {
      document.removeEventListener('keydown', onKey, true);
      ui.close();
      if (w && way) {
        if (!framed) rememberConnectWay(way);
        if (w.kind === 'pairing') nextVia = way === 'web' ? 'web' : way === 'app' ? 'app' : 'qr';
      }
      resolve(w);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        done(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    ui.box.append(el('h2', '', o.title ?? 'Connect bWalletX'));
    const list = el('div', 'bwx-list');
    const touch = isTouchDevice();
    const present = options.filter(isPresentBwalletX);
    const extension = present.find((w) => substrateOf(w) === 'extension');
    const inApp = present.filter((w) => w !== extension);
    const pairing = options.find((w) => w.kind === 'pairing');
    const desktop = options.find((w) => isLocalDesktop(w) && !!w.wallet);
    const link = (cls: string, href: string, id: string, title: string, sub: string) => {
      const a = el('a', `bwx-btn bwx-opt${cls}`);
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      a.dataset.wallet = id;
      const mk = el('span', 'bwx-mk');
      mk.innerHTML = markSvg(18);
      const t = el('span', 'bwx-txt');
      t.append(el('b', '', title), el('small', '', sub));
      a.append(mk, t);
      return a;
    };
    // bWalletX in the app's own browser: it is right here, so it leads.
    for (const w of inApp) {
      const row = optionRow(w, true, 'Recommended');
      row.onclick = () => done(w);
      list.append(row);
    }
    // Firefox, Safari…: no bWalletX extension for this browser yet, so Web wallet goes before it and it says so.
    const noExtIn = extension ? null : extensionUnavailableIn(o.userAgent);
    const ways: ConnectWay[] = framed ? ['phone', 'get'] : orderConnectWays(connectWays({ touch, desktopFound: !!desktop, noExtension: !!noExtIn }), rememberedConnectWay());
    for (const way of ways) {
      let row: HTMLElement | null = null;
      if ((way === 'app' || way === 'phone' || way === 'web') && pairing) {
        const name = way === 'app' ? 'Open the bWalletX app' : way === 'phone' ? (framed ? 'Another phone or tablet' : 'Phone') : 'Web wallet';
        const sub = way === 'app' ? 'Approve there, then you come back here' : way === 'phone' ? 'Scan a QR with the bWalletX app' : 'web.bwalletx.com';
        const b = optionRow({ ...pairing, name }, false, sub);
        b.onclick = () => done(pairing, way);
        row = b;
      } else if (way === 'get') {
        row = link('', o.getUrl ?? GET_URL, 'get-bwalletx', 'Get bWalletX', 'Free, for iPhone and Android');
      } else if (way === 'extension') {
        if (extension) {
          const b = optionRow({ ...extension, name: 'Browser extension' }, true, 'bWalletX in this browser');
          b.onclick = () => done(extension, way);
          row = b;
        } else {
          const sub = noExtIn ? `Not for ${noExtIn} yet: use Web wallet or Phone` : 'Install it for Chrome, then try again';
          row = link('', o.extensionUrl ?? EXTENSION_URL, 'get-extension', 'Browser extension', sub);
          row.addEventListener('click', () => rememberConnectWay('extension'));
        }
      } else if (way === 'desktop' && desktop) {
        const b = optionRow({ ...desktop, name: 'Desktop app' }, false, 'Found on this computer');
        b.onclick = () => done(desktop, way);
        row = b;
      }
      if (!row) continue;
      row.dataset.way = way;
      list.append(row);
    }
    ui.box.append(list);
    if (framed && pairing) ui.box.append(el('p', '', 'To use bWalletX on this phone, open this page on its own, not inside another page.'));

    // Other wallets: quiet, folded. Detected BRC-100 wallets, Metanet Desktop (computers), then app-supplied options.
    const others = chooserOrder(options.filter((w) => !w.isBwalletX && w !== desktop));
    const metanet = o.desktop !== false && metanetOffered() && !options.some((w) => w.substrate === 'json-api' || w.substrate === 'cicada');
    if (others.length || metanet) {
      const more = el('div', 'bwx-list');
      more.hidden = true;
      more.dataset.bwxOthers = '';
      for (const w of others) {
        const tag = w.kind === 'handcash' ? 'until BRC-100' : w.kind === 'brc100' ? 'Fewer features' : undefined;
        const row = optionRow(w, false, undefined, tag);
        row.onclick = () => done(w);
        more.append(row);
      }
      if (metanet) {
        const d = metanetOption();
        const row = optionRow(d, false, METANET_NOTE);
        row.title = 'Connects to Metanet Desktop on this computer, never to a browser extension.';
        row.onclick = () => done(d);
        more.append(row);
      }
      more.append(el('p', 'bwx-foot', 'Some features need bWalletX.'));
      const toggle = el('button', 'bwx-lnk', 'Other wallets');
      toggle.type = 'button';
      toggle.dataset.bwxOtherWallets = '';
      toggle.onclick = () => {
        more.hidden = false;
        toggle.remove();
      };
      // Opened from "Other wallets" (the user asked for them): show them straight away.
      if (o.showOthers) more.hidden = false;
      else ui.box.append(toggle);
      ui.box.append(more);
    }
    const row = el('div', 'bwx-row');
    const cancel = el('button', 'bwx-btn', 'Cancel');
    cancel.type = 'button';
    cancel.onclick = () => done(null);
    row.append(cancel);
    ui.box.append(row);
    ui.root.onclick = (e) => {
      // A block body on purpose: a handler property that returns false cancels the click, which killed the links.
      if (e.target === ui.root) done(null);
    };
    (list.querySelector('a,button') as HTMLElement | null)?.focus();
  });
}
