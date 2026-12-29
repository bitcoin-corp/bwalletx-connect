/**
 * "Open bWalletX", shown while a request waits for a wallet on this same phone: the app is in the background, where it
 * can't show its approval, and only a tap can bring it to the front. It goes away with the answer.
 *
 * Off, or your own: `openPrompt` in the pairing options, or once for the page with configureConnect({ openPrompt }).
 */
import { isFramed } from './discover.js';
import { connectConfig } from './runtime.js';

export interface WaitingRequest {
  /** What brings the wallet to the front: put it on a link the person taps. */
  href: string;
  /** 'Open bWalletX', or 'Open the web wallet'. */
  label: string;
  /** The BRC-100 call that waits, e.g. 'createAction'. */
  action: string;
}
/**
 * true (default): the built-in bar. false: nothing. A function: draw your own; what it returns is called when it is over.
 */
export type OpenPrompt = boolean | ((w: WaitingRequest) => (() => void) | void);

/** Where the wallet on this same device is: the app, or the web wallet in another tab. */
export type SameDevice = 'app' | 'web';

/** A wallet that is in front answers most calls well within this. */
export const PROMPT_AFTER_MS = 700;

const LINK: Record<SameDevice, { href: string; label: string }> = {
  app: { href: 'bwalletx://open', label: 'Open bWalletX' }, // brings it to the front; there is nothing in it to read
  web: { href: 'https://web.bwalletx.com/', label: 'Open the web wallet' },
};

const CSS = `
:host{all:initial}
.b{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:2147482999;max-width:420px;margin:0 auto;display:flex;align-items:center;gap:10px;box-sizing:border-box;padding:10px 10px 10px 14px;border-radius:14px;border:1px solid #3a3220;background:#0b0b0b;color:#f4f1e8;font:14px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.45)}
.t{flex:1;min-width:0}
a{flex:none;display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border-radius:10px;background:linear-gradient(180deg,#fcd34d,#f59e0b);color:#000;font-weight:700;text-decoration:none}
button{flex:none;width:36px;height:44px;border:0;background:none;color:#bdb6a3;font:20px/1 system-ui,sans-serif;cursor:pointer}
a:focus-visible,button:focus-visible{outline:2px solid #e8c766;outline-offset:2px}
`;

let bar: { host: HTMLElement; users: number } | null = null;

/** One bar for the page, however many calls wait. */
function builtIn(w: WaitingRequest): () => void {
  // The pairing card is up and has the same link on it.
  if (document.querySelector('.bwx-ov a.bwx-primary')) return () => {};
  if (!bar) {
    const host = document.createElement('div');
    host.setAttribute('data-bwalletx-open', '');
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const box = document.createElement('div');
    box.className = 'b';
    box.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.className = 't';
    text.textContent = 'Waiting for your wallet to approve. Nothing there? Check which account is open in it.';
    const a = document.createElement('a');
    a.href = w.href;
    a.textContent = w.label;
    if (w.href.startsWith('https:')) {
      a.target = '_blank';
      a.rel = 'noopener';
    }
    const x = document.createElement('button');
    x.type = 'button';
    x.setAttribute('aria-label', 'Hide');
    x.textContent = '×';
    x.onclick = () => host.remove(); // the call still waits; the next one shows it again
    box.append(text, a, x);
    root.append(style, box);
    document.body.appendChild(host);
    bar = { host, users: 0 };
  }
  const mine = bar;
  mine.users++;
  return () => {
    if (--mine.users > 0) return;
    mine.host.remove();
    if (bar === mine) bar = null;
  };
}

/** Show it for as long as `done` takes, once it has taken a moment. */
export function promptWhile(done: Promise<unknown>, on: SameDevice, action: string, own?: OpenPrompt): void {
  if (typeof document === 'undefined' || isFramed()) return; // a link in a frame doesn't open the app
  const how = own ?? connectConfig().openPrompt ?? true;
  if (how === false) return;
  let hide: (() => void) | void;
  const timer = setTimeout(() => {
    try {
      const w = { ...LINK[on], action };
      hide = typeof how === 'function' ? how(w) : builtIn(w);
    } catch {
      /* a site's own prompt must never break the call */
    }
  }, PROMPT_AFTER_MS);
  const over = () => {
    clearTimeout(timer);
    try {
      hide?.();
    } catch {
      /* as above */
    }
  };
  done.then(over, over);
}
