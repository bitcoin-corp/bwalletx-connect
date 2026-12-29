/**
 * <bwalletx-button>: THE one wallet control for a site's nav (owner, 28 Oct 2026: no more duplicate Connect / Get
 * bWalletX / handle badges side by side). It renders exactly one thing, by state:
 *
 *   no wallet in this browser      → "Get bWalletX" (a link: extension / iphone / android / get, by platform)
 *   a wallet here, not connected   → "Connect bWalletX" (the extension, the in-app browser, or a QR to the phone)
 *   connected                      → the $handle chip (gold b + handle); click to disconnect
 *
 * Phones can't be told apart from "not installed" (the app is a separate browser), so they get Connect: it pairs.
 * The look is the official button (SIGNIN_CSS + the gold b mark from <bwalletx-signin>).
 *
 * GUARD: one per page. A second <bwalletx-button> hides itself, and legacy controls inside the same header/nav
 * (`[data-bwx-connect]`, `.nav-connect`, `.nav-acct`, links to bwalletx.com/get) are hidden, each with a
 * console warning. Use only this element; don't add your own Get or Connect links.
 *
 * ON LOAD: discovery only (0.5.6). No wallet call, so no key leaves the wallet and no wallet shows a prompt without a
 * tap. A reload shows Connect again unless `session-url` reports a live session from your server (no wallet call);
 * one tap reconnects (bWalletX answers an approved site without a sheet). Nothing is stored: the old `bwx:connected`
 * entry held the identity key and is deleted on load. 0.6.0 keeps the wallet TYPE instead (`bwx:wallet`, shared with
 * <bwalletx-signin>): a 0.5.5 entry becomes { type: 'bwalletx' } and its key is deleted; Disconnect forgets it.
 *
 * Attributes: size (sm | md | lg, default sm), get-url (overrides the platform link), discover-ms (default 800),
 * lookup-url (handle lookup, default pay.bwallet.space; "off" to skip), session-url (GET → { identityKey, paymail? }
 * from your server: shows the chip on load with no wallet call).
 * Events (bubble, composed): bwalletx-connected { identityKey }, bwalletx-disconnected.
 */
import { connectedAs } from './same-account.js';
import { discoverBwalletX } from './discover.js';
import { leavePairing, notePairing } from './pair.js';
import { connectBwalletX } from './signin.js';
import { pairingModal } from './modal.js';
import { markSvg, SIGNIN_CSS } from './element.js';
import { BWALLETX_TYPE, forgetWalletChoice, rememberWalletChoice, rememberedWalletChoice } from './choice.js';
import type { Substrate } from './wallets.js';
import { keepBundled } from './runtime.js';

export const BUTTON_TAG = 'bwalletx-button';
/** Legacy (0.5.5) localStorage key that held the identity key. Deleted on load since 0.5.6; never written. */
export const CONNECTED_KEY = 'bwx:connected';

/**
 * (0.6.0) Migrate the 0.5.5 `bwx:connected` entry to the type-only record: the user had connected bWalletX here, so
 * remember { type: 'bwalletx' } (unless a choice is already remembered) and delete the key. True when one was there.
 */
export function migrateConnectedKey(): boolean {
  const had = dropLegacyConnectedKey();
  if (had && !rememberedWalletChoice()) rememberBwalletX('extension');
  return had;
}

function rememberBwalletX(substrate: Substrate) {
  rememberWalletChoice({ id: 'bwalletx', name: 'bWalletX', kind: substrate === 'pairing' ? 'pairing' : 'brc100', isBwalletX: true, substrate, connect: async () => { throw new Error('unused'); } });
}

/** Delete the 0.5.5 `bwx:connected` entry (it held the identity key). True when one was there. */
export function dropLegacyConnectedKey(): boolean {
  try {
    const had = globalThis.localStorage?.getItem(CONNECTED_KEY) != null;
    if (had) globalThis.localStorage?.removeItem(CONNECTED_KEY);
    return had;
  } catch {
    return false;
  }
}
const LOOKUP = 'https://pay.bwallet.space/api/paymail/lookup?key=';
const LEGACY = '[data-bwx-connect], .nav-connect, .nav-acct, a[href^="https://bwalletx.com/get"], a[href^="https://www.bwalletx.com/get"]';

export type ButtonState = 'checking' | 'none' | 'available' | 'connecting' | 'connected';

/** Where "Get bWalletX" goes for this user agent. */
export function getUrlFor(ua: string, touchMac = false): string {
  if (/iPhone|iPad|iPod/i.test(ua) || (touchMac && /Macintosh/.test(ua))) return 'https://bwalletx.com/iphone';
  if (/Android/i.test(ua)) return 'https://bwalletx.com/android';
  if (/Chrome\//.test(ua) && !/Edg\/|OPR\//.test(ua)) return 'https://bwalletx.com/extension';
  return 'https://bwalletx.com/get';
}

/** What a signed-out button should say before/after discovery. */
export function stateFor(o: { connected: boolean; found: boolean | null; phone: boolean }): ButtonState {
  if (o.connected) return 'connected';
  if (o.found === null) return o.phone ? 'available' : 'checking';
  return o.found || o.phone ? 'available' : 'none';
}

/** $alice for alice@bwalletx.com, other paymails in full, else a short key. */
export function handleLabel(key: string, paymail: string | null): string {
  if (paymail && /@bwalletx\.com$/i.test(paymail)) return '$' + paymail.split('@')[0];
  if (paymail) return paymail;
  return key.slice(0, 6) + '…' + key.slice(-4);
}

const CHIP_CSS = `
a.b,button.b{all:unset;box-sizing:border-box}
.chip{background:#0b0b0c;color:#ffd24d;border:1px solid rgba(255,210,77,.45);box-shadow:none}
.chip:hover{background:#151517;border-color:#ffd24d}
.chip .dot{width:8px;height:8px;border-radius:50%;background:#34d399;flex:none}
.txt b{overflow:hidden;text-overflow:ellipsis;max-width:min(40vw,220px)}
:host(:not([size])) button,:host(:not([size])) a.btn,:host([size=sm]) a.btn{padding:6px 12px 6px 6px;border-radius:8px;font-size:13px;gap:8px;min-height:36px}
:host(:not([size])) .mark,:host([size=sm]) a.btn .mark{width:22px;height:22px}
a.btn{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:12px;cursor:pointer;
 padding:16px 20px;border-radius:12px;font-size:16px;font-weight:700;line-height:1.2;background:linear-gradient(180deg,#fcd34d,#f59e0b);color:#000;
 box-shadow:0 10px 15px -3px rgba(245,158,11,.2),0 4px 6px -4px rgba(245,158,11,.2)}
a.btn:hover{background:linear-gradient(180deg,#fde68a,#fbbf24)}
a.btn:focus-visible{outline:2px solid #b45309;outline-offset:3px}
:host([size=md]) a.btn{padding:10px 16px;border-radius:10px;font-size:15px;gap:10px}
`;

const live = new Set<HTMLElement>();

function createClass(): CustomElementConstructor {
  return class BwalletxButtonElement extends HTMLElement {
    #root: ShadowRoot;
    #state: ButtonState = 'checking';
    #key: string | null = null;
    #wallet: object | null = null;
    #paymail: string | null = null;
    #duplicate = false;

    constructor() {
      super();
      this.#root = this.attachShadow({ mode: 'open' });
    }

    get state(): ButtonState { return this.#state; }
    get identityKey(): string | null { return this.#key; }

    connectedCallback() {
      if (live.size && ![...live].includes(this)) {
        this.#duplicate = true;
        this.hidden = true;
        console.warn('[bwalletx] A second <bwalletx-button> is on this page; it is hidden. Use one per page.');
        return;
      }
      live.add(this);
      this.#hideLegacy();
      migrateConnectedKey();
      const phone = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
      this.#set(stateFor({ connected: false, found: null, phone }));
      const ms = Number(this.getAttribute('discover-ms')) || 800;
      // Discovery only: no wallet call on load (no key leaves the wallet, no prompt without a tap).
      void discoverBwalletX(ms).then((f) => {
        if (!this.isConnected) return;
        if (this.#state !== 'connected' && this.#state !== 'connecting') this.#set(stateFor({ connected: false, found: !!f, phone }));
      }).catch(() => { if (this.#state === 'checking') this.#set('none'); });
      void this.#restoreSession();
    }

    /** A live session your server reports (session-url): the chip, with no wallet call. */
    async #restoreSession() {
      const url = this.getAttribute('session-url');
      if (!url) return;
      try {
        const r = await fetch(url, { credentials: 'include', headers: { accept: 'application/json' } });
        const j = (await r.json().catch(() => ({}))) as { identityKey?: string | null; paymail?: string | null };
        if (j.identityKey && this.isConnected && this.#state !== 'connected' && this.#state !== 'connecting') {
          this.#connected(j.identityKey);
          if (j.paymail) { this.#paymail = j.paymail; this.#render(); }
        }
      } catch { /* no session */ }
    }

    disconnectedCallback() { if (!this.#duplicate) live.delete(this); }


    #hideLegacy() {
      const scope = this.closest('header, nav') ?? document;
      for (const el of Array.from(scope.querySelectorAll<HTMLElement>(LEGACY))) {
        if (el === this || el.contains(this)) continue;
        el.hidden = true;
        el.style.setProperty('display', 'none', 'important');
        console.warn('[bwalletx] Hid a second wallet control next to <bwalletx-button>:', el, '. Use only <bwalletx-button>; don\'t add your own Get or Connect links.');
      }
    }

    #emit(type: string, detail?: unknown) { this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true })); }

    #set(s: ButtonState) { this.#state = s; this.setAttribute('state', s); this.#render(); }

    #connected(key: string) {
      this.#key = key; this.#set('connected');
      void notePairing(); // what a Disconnect here ends
      this.#emit('bwalletx-connected', { identityKey: key });
      const lookup = this.getAttribute('lookup-url');
      if (lookup === 'off') return;
      void fetch((lookup ?? LOOKUP) + encodeURIComponent(key)).then((r) => (r.ok ? r.json() : null)).then((j: { paymail?: unknown } | null) => {
        if (j && typeof j.paymail === 'string' && this.#key === key) { this.#paymail = j.paymail; this.#render(); }
      }).catch(() => undefined);
    }

    async connect() {
      if (this.#state === 'connecting' || this.#state === 'connected') return;
      const modal = pairingModal({ title: 'Connect bWalletX' });
      this.#set('connecting');
      try {
        const { wallet, method } = await connectBwalletX({ pairing: modal });
        const { publicKey } = await wallet.getPublicKey({ identityKey: true });
        connectedAs(wallet, publicKey);
        this.#wallet = wallet;
        // The user tapped Connect bWalletX: remember the TYPE for this origin (never the key).
        rememberBwalletX(method === 'pairing' ? 'pairing' : method === 'in-app' ? 'in-app' : 'extension');
        this.#connected(publicKey);
      } catch (e) {
        if ((e as { code?: string })?.code === 'NOT_FOUND') this.#set('none');
        else { this.#set('available'); if ((e as { name?: string })?.name !== 'AbortError') console.warn('[bwalletx] connect:', e); }
      } finally {
        try { modal.close(); } catch { /* closed */ }
      }
    }

    disconnect() {
      connectedAs(this.#wallet, null); // at once: it doesn't pay from here on
      this.#wallet = null;
      leavePairing();
      try { window.postMessage({ type: 'bwallet:disconnect' }, location.origin); } catch { /* no window */ }
      this.#key = null; this.#paymail = null; dropLegacyConnectedKey();
      if (rememberedWalletChoice()?.type === BWALLETX_TYPE) forgetWalletChoice();
      this.#set('available');
      this.#emit('bwalletx-disconnected');
    }

    #render() {
      const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
      const size = this.getAttribute('size') ?? 'sm';
      const px = size === 'lg' ? 20 : size === 'md' ? 17 : 15;
      const mark = `<span class="mark" part="mark">${markSvg(px)}</span>`;
      const css = `<style>${SIGNIN_CSS}${CHIP_CSS}</style>`;
      const s = this.#state;
      if (s === 'none') {
        const href = this.getAttribute('get-url') ?? getUrlFor(navigator.userAgent, (navigator.maxTouchPoints ?? 0) > 1);
        this.#root.innerHTML = `${css}<a class="btn" part="button" href="${esc(href)}" target="_blank" rel="noopener">${mark}<span class="txt" part="text"><b part="label">Get bWalletX</b></span></a>`;
        return;
      }
      if (s === 'connected' && this.#key) {
        const name = handleLabel(this.#key, this.#paymail);
        this.#root.innerHTML = `${css}<button type="button" class="chip" part="button chip" title="Connected to bWalletX. Click to disconnect." aria-label="Connected as ${esc(name)}. Disconnect">${mark}<span class="txt" part="text"><b part="label">${esc(name)}</b></span><span class="dot" aria-hidden="true"></span></button>`;
        this.#root.querySelector('button')!.onclick = () => this.disconnect();
        return;
      }
      const busy = s === 'connecting' || s === 'checking';
      this.#root.innerHTML = `${css}<button type="button" part="button"${busy ? ' aria-busy="true"' : ''}>${busy ? '<span class="mark" part="mark"><span class="spin" aria-hidden="true"></span></span>' : mark}<span class="txt" part="text"><b part="label">${s === 'connecting' ? 'Connecting…' : 'Connect bWalletX'}</b></span></button>`;
      this.#root.querySelector('button')!.onclick = () => void this.connect();
    }
  };
}

/** Register <bwalletx-button> (idempotent; no-op on a server). */
export function defineBwalletxButton(tag = BUTTON_TAG): void {
  if (typeof customElements === 'undefined' || customElements.get(tag)) return;
  customElements.define(tag, createClass());
  keepBundled();
}

/** Test hook: forget which button owns the page. */
export function _resetBwalletxButtons() { live.clear(); }
