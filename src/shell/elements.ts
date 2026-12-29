/**
 * <bwalletx-bar>, <bwalletx-topbar>, <bwalletx-drawer>: the bApp shell drawn on the web.
 * Values match the bWalletX Dock exactly (see docs/BAPP-SHELL in the wallet repo).
 * Framework-free; React wrappers in ./react.ts.
 */
import { SLOT_IDS, isSlotId, slotPath, type BappManifest, type SlotId } from './manifest.js';
import { detectWalletUA, walletState } from './wallet.js';
import { pageAddress, pictureAddress } from '../address.js';
import { draw, h, svgNode, svgText, type Shape } from '../dom.js';

export const TOKENS = {
  barHeight: 88, barBg: '#0A0B0D', hairline: '#1C1C1E', icon: 20, active: '#FFD24D', inactive: '#F2F2F0',
  label: '#98A2B3', bSize: 52, stripHeight: 28, rowHeight: 56, tool: 36, toolRing: '#2A2A2C', toolIcon: '#F5B800',
} as const;

const DEFAULT_LABELS: Record<SlotId, string> = { wallet: 'Wallet', exchange: 'Exchange', b: 'b', feed: 'Feed', chat: 'Chat' };
const shape = (...parts: Shape[]): Shape => ['svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, ...parts];
const path = (d: string): Shape => ['path', { d }];
const SHAPES = {
  wallet: shape(['rect', { x: 3, y: 6, width: 18, height: 13, rx: 2 }], path('M3 10h18')),
  exchange: shape(path('M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4')),
  feed: shape(['rect', { x: 4, y: 4, width: 16, height: 16, rx: 2 }], path('M8 9h8M8 13h8M8 17h5')),
  chat: shape(path('M21 12a8 8 0 0 1-12 7l-5 1 1-4a8 8 0 1 1 16-4z')),
  menu: shape(path('M4 6h16M4 12h16M4 18h16')),
  close: shape(path('M6 6l12 12M18 6L6 18')),
};
/** The shell's icons as markup, for your own page. */
export const ICONS = {
  wallet: svgText(SHAPES.wallet), exchange: svgText(SHAPES.exchange), feed: svgText(SHAPES.feed),
  chat: svgText(SHAPES.chat), menu: svgText(SHAPES.menu), close: svgText(SHAPES.close),
};

const Base: typeof HTMLElement = typeof HTMLElement === 'undefined' ? (class {} as unknown as typeof HTMLElement) : HTMLElement;

/** in-wallet attribute: "true" / "false" force it; anything else = auto-detect. */
function inWallet(el: HTMLElement): boolean {
  const a = el.getAttribute('in-wallet');
  if (a === 'true' || a === '') return true;
  if (a === 'false') return false;
  return walletState().inWallet || detectWalletUA().inWallet;
}

function emit(el: HTMLElement, type: string, detail: unknown, cancelable = false): boolean {
  return el.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true, cancelable }));
}

/**
 * Fire bapp-navigate; unless prevented (or navigate="manual"), go to the path. Checked here too, at the press: a manifest
 * can change after it was drawn. A path that isn't a page of this site goes nowhere, and no event carries it.
 */
function navigate(el: HTMLElement, detail: { slot?: SlotId; path: string | null }): void {
  const to = pageAddress(detail.path);
  if (detail.path !== null && !to) return;
  const ok = emit(el, 'bapp-navigate', { ...detail, source: 'web' }, true);
  if (ok && to && el.getAttribute('navigate') !== 'manual') location.assign(to);
}

abstract class ShellElement extends Base {
  protected _manifest: BappManifest | null = null;
  private readonly onWallet = () => this.render();
  get manifest(): BappManifest | null { return this._manifest; }
  set manifest(m: BappManifest | null) { this._manifest = m; this.render(); }
  connectedCallback(): void {
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    window.addEventListener('bapp-wallet', this.onWallet);
    this.render();
  }
  disconnectedCallback(): void { window.removeEventListener('bapp-wallet', this.onWallet); }
  attributeChangedCallback(): void { if (this.shadowRoot) this.render(); }
  protected accent(): string { return this._manifest?.theme?.accent ?? TOKENS.active; }
  /** The accent goes in as one property's value, so whatever it says it can't add a rule of its own. */
  protected tint<E extends HTMLElement>(e: E): E { e.style.setProperty('--bwx-accent', this.accent()); return e; }
  abstract render(): void;
}

// ---------------------------------------------------------------- <bwalletx-bar>
const BAR_CSS = `
:host{display:block;--bwx-accent:${TOKENS.active}}
:host([hidden]),:host([data-in-wallet]){display:none!important}
nav{height:${TOKENS.barHeight}px;box-sizing:border-box;background:${TOKENS.barBg};border-top:1px solid ${TOKENS.hairline};
 display:flex;align-items:flex-start;padding:10px 0 env(safe-area-inset-bottom,0);font:10px/1.2 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif}
button{all:unset;box-sizing:border-box;flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;gap:4px;cursor:pointer;
 color:${TOKENS.inactive};-webkit-tap-highlight-color:transparent;touch-action:manipulation}
button:focus-visible{outline:2px solid var(--bwx-accent);outline-offset:2px;border-radius:10px}
button svg{width:${TOKENS.icon}px;height:${TOKENS.icon}px}
.lbl{font-size:10px;color:${TOKENS.label};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
button[aria-current="page"]{color:var(--bwx-accent)}
button[aria-current="page"] .lbl{color:var(--bwx-accent);font-weight:700}
button:disabled{opacity:.35;cursor:default;pointer-events:none}
.b{width:${TOKENS.bSize}px;height:${TOKENS.bSize}px;border-radius:50%;background:#000;border:2px solid var(--bwx-accent);box-sizing:border-box;
 display:grid;place-items:center;font:800 24px/1 Georgia,"Times New Roman",serif;color:var(--bwx-accent);margin-top:-4px}
button[data-slot="b"][aria-current="page"] .b{box-shadow:0 0 0 3px #FFD24D33}
`;

export class BwalletxBarElement extends ShellElement {
  static observedAttributes = ['active', 'in-wallet', 'hidden'];
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private held = false;
  get active(): SlotId | null { const a = this.getAttribute('active'); return isSlotId(a) ? a : null; }
  set active(s: SlotId | null) {
    if (s) this.setAttribute('active', s); else this.removeAttribute('active');
  }
  attributeChangedCallback(name?: string, old?: string | null, val?: string | null): void {
    super.attributeChangedCallback();
    if (name === 'active' && val !== old && isSlotId(val)) emit(this, 'bapp-active', { slot: val });
  }
  render(): void {
    const root = this.shadowRoot;
    if (!root) return;
    if (inWallet(this)) this.setAttribute('data-in-wallet', ''); else this.removeAttribute('data-in-wallet');
    const m = this._manifest;
    const active = this.active;
    const slots = SLOT_IDS.map((id) => {
      const s = m?.slots[id];
      // A slot is never hidden, so one that leads off this site is greyed out like one that isn't used.
      const enabled = !!s?.enabled && (s.path === undefined || !!pageAddress(s.path));
      const label = s?.label ?? DEFAULT_LABELS[id];
      const attrs = { type: 'button', 'data-slot': id, 'aria-current': active === id && 'page', disabled: !enabled, 'aria-disabled': !enabled && 'true' };
      if (id === 'b') {
        const b = h('button', { ...attrs, 'aria-label': `b agent${m ? ` in ${m.name}` : ''}` }, h('span', { class: 'b' }, 'b'));
        this.wireB(b);
        return b;
      }
      const b = h('button', { ...attrs, 'aria-label': label }, svgNode(SHAPES[id]), h('span', { class: 'lbl' }, label));
      b.addEventListener('click', () => this.go(id));
      return b;
    });
    draw(root, h('style', {}, BAR_CSS), this.tint(h('nav', { part: 'bar', 'aria-label': `${m ? m.name : 'App'} navigation` }, ...slots)));
  }
  private go(id: SlotId): void {
    const m = this._manifest;
    const path = m && slotPath(m, id);
    if (!m || !m.slots[id]?.enabled || (path && !pageAddress(path))) return;
    this.active = id;
    navigate(this, { slot: id, path: slotPath(m, id) });
  }
  /** (b): tap = bapp-b-press, hold (>=450ms) = bapp-b-hold {phase:'start'|'end'}. Hold-to-talk is a later phase. */
  private wireB(b: HTMLButtonElement): void {
    const clear = () => { if (this.holdTimer) clearTimeout(this.holdTimer); this.holdTimer = null; };
    b.addEventListener('pointerdown', () => {
      this.held = false; clear();
      this.holdTimer = setTimeout(() => { this.held = true; emit(this, 'bapp-b-hold', { phase: 'start' }); }, 450);
    });
    const up = () => { clear(); if (this.held) emit(this, 'bapp-b-hold', { phase: 'end' }); };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('pointerleave', up);
    b.addEventListener('click', () => {
      if (this.held) { this.held = false; return; }
      if (!this._manifest?.slots.b.enabled) return;
      const p = slotPath(this._manifest, 'b');
      if (p && !pageAddress(p)) return;
      emit(this, 'bapp-b-press', { path: p });
      if (p) this.go('b');
    });
  }
}

// ---------------------------------------------------------------- <bwalletx-topbar>
const TOP_CSS = `
:host{display:block;--bwx-accent:${TOKENS.active};font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif}
:host([hidden]){display:none!important}
.strip{height:${TOKENS.stripHeight}px;display:flex;align-items:center;justify-content:space-between;padding:0 16px;font-size:11px;color:#9a9a9a;background:${TOKENS.barBg}}
::slotted([slot^="strip"]){color:inherit}
.row{height:${TOKENS.rowHeight}px;box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:0 12px;background:${TOKENS.barBg};border-bottom:1px solid ${TOKENS.hairline}}
.btn,::slotted([slot="tools"]){all:unset;box-sizing:border-box;width:${TOKENS.tool}px;height:${TOKENS.tool}px;flex:none;border-radius:50%;border:1px solid ${TOKENS.toolRing};
 display:grid;place-items:center;color:${TOKENS.toolIcon};cursor:pointer;-webkit-tap-highlight-color:transparent}
.btn:focus-visible{outline:2px solid var(--bwx-accent);outline-offset:2px}
.btn svg{width:18px;height:18px}
.app{border-color:${TOKENS.toolIcon};background:#1a1405;font-weight:800;font-size:13px;line-height:1;overflow:hidden}
.app img{width:100%;height:100%;object-fit:cover}
.title{flex:1;min-width:0;color:#F2F2F0;font-weight:700;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.title small{display:block;color:#777;font-weight:500;font-size:11px}
.tools{display:flex;gap:8px}
`;

export class BwalletxTopbarElement extends ShellElement {
  static observedAttributes = ['title', 'subtitle', 'in-wallet', 'drawer', 'menu', 'strip', 'hidden'];
  render(): void {
    const root = this.shadowRoot;
    if (!root) return;
    const m = this._manifest;
    const wallet = inWallet(this);
    const menu = wallet || this.getAttribute('menu') === 'true';
    const name = this.getAttribute('title') ?? m?.name ?? '';
    const sub = this.getAttribute('subtitle');
    const initials = name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2) || 'b';
    const icon = pictureAddress(m?.icon);
    const strip = this.getAttribute('strip') !== 'off';
    const tool = (act: string, label: string, icon: Shape, run: () => void) => {
      const b = h('button', { type: 'button', class: 'btn', 'data-act': act, 'aria-label': label }, svgNode(icon));
      b.addEventListener('click', run);
      return b;
    };
    const app = h('button', { type: 'button', class: 'btn app', 'data-act': 'drawer', 'aria-label': `${name || 'App'} home and sections`, 'aria-haspopup': 'true' }, icon ? h('img', { src: icon, alt: '' }) : initials);
    app.addEventListener('click', () => {
      if (!emit(this, 'bapp-drawer-toggle', {}, true)) return;
      const id = this.getAttribute('drawer');
      const d = (id ? document.getElementById(id) : document.querySelector('bwalletx-drawer')) as BwalletxDrawerElement | null;
      d?.toggle();
    });
    draw(root, h('style', {}, TOP_CSS), this.tint(h('header', { part: 'topbar' },
      strip && h('div', { class: 'strip', part: 'strip' }, h('slot', { name: 'strip-left' }), h('slot', { name: 'strip-right' })),
      h('div', { class: 'row', part: 'row' },
        menu && tool('menu', 'bWalletX menu', SHAPES.menu, () => emit(this, 'bapp-menu', {})),
        app,
        h('div', { class: 'title', part: 'title' }, name, !!sub && h('small', {}, sub)),
        h('div', { class: 'tools' }, h('slot', { name: 'tools' }), wallet && tool('close', `Close ${name || 'app'}`, SHAPES.close, () => emit(this, 'bapp-close', {})))))));
  }
}

// ---------------------------------------------------------------- <bwalletx-drawer>
const DRAWER_CSS = `
:host{position:fixed;inset:var(--bwx-drawer-top,84px) 0 var(--bwx-drawer-bottom,88px) 0;z-index:50;display:none;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif}
:host([open]){display:block}
.scrim{position:absolute;inset:0;background:#0009}
nav{position:absolute;top:0;left:0;bottom:0;width:min(78%,320px);box-sizing:border-box;background:#0d0e10;border-right:1px solid ${TOKENS.hairline};padding:14px;overflow:auto}
h4{margin:10px 0 6px;font-size:11px;color:#777;letter-spacing:.08em;text-transform:uppercase;font-weight:600}
a{display:flex;align-items:center;gap:10px;padding:11px 10px;border-radius:10px;color:#F2F2F0;text-decoration:none;font-size:15px}
a img{width:20px;height:20px}
a[aria-current="page"]{background:#1a1405;color:var(--bwx-accent)}
a:focus-visible{outline:2px solid var(--bwx-accent)}
hr{border:0;border-top:1px solid ${TOKENS.hairline};margin:10px 0}
.back{color:${TOKENS.toolIcon}}
`;

export class BwalletxDrawerElement extends ShellElement {
  static observedAttributes = ['open', 'current', 'in-wallet'];
  get open(): boolean { return this.hasAttribute('open'); }
  set open(v: boolean) { this.toggleAttribute('open', v); }
  toggle(force?: boolean): void { this.open = force ?? !this.open; }
  render(): void {
    const root = this.shadowRoot;
    if (!root) return;
    const m = this._manifest;
    const cur = this.getAttribute('current') ?? (typeof location !== 'undefined' ? location.pathname : '/');
    const items = m ? [{ label: 'Home', path: m.home }, ...m.drawer] : [];
    const links = items.map((it, i) => {
      const href = pageAddress(it.path);
      if (!href) return null; // the address a middle click or "open in a new tab" uses, so a bad one is never drawn
      const icon = 'icon' in it ? pictureAddress(it.icon) : null;
      const a = h('a', { href, 'data-i': i, 'aria-current': it.path === cur && 'page' }, icon && h('img', { src: icon, alt: '' }), it.label);
      a.addEventListener('click', (e) => {
        e.preventDefault();
        this.toggle(false);
        navigate(this, { path: it.path });
      });
      return a;
    });
    const nav = this.tint(h('nav', { part: 'drawer', 'aria-label': `${m ? m.name : 'App'} sections` }, h('h4', {}, m?.name), ...links));
    if (inWallet(this)) {
      const back = h('a', { href: '#', class: 'back', 'data-act': 'close' }, '← Back to bWalletX');
      back.addEventListener('click', (e) => { e.preventDefault(); this.toggle(false); emit(this, 'bapp-close', {}); });
      nav.append(h('hr'), back);
    }
    const scrim = h('div', { class: 'scrim', part: 'scrim' });
    scrim.addEventListener('click', () => this.toggle(false));
    draw(root, h('style', {}, DRAWER_CSS), scrim, nav);
  }
}

/** Register the three elements (idempotent). */
export function defineBappShell(): void {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('bwalletx-bar')) customElements.define('bwalletx-bar', BwalletxBarElement);
  if (!customElements.get('bwalletx-topbar')) customElements.define('bwalletx-topbar', BwalletxTopbarElement);
  if (!customElements.get('bwalletx-drawer')) customElements.define('bwalletx-drawer', BwalletxDrawerElement);
}

/** Give every shell element on the page the same manifest. */
export function applyManifest(m: BappManifest, root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement & { manifest: BappManifest | null }>('bwalletx-bar,bwalletx-topbar,bwalletx-drawer').forEach((el) => { el.manifest = m; });
}
