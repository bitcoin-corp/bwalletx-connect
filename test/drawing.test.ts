// @vitest-environment happy-dom
/**
 * 0.9.11: everything is drawn with nodes and text, never markup in a string (src/dom.ts), and disconnect().
 * test/browser/trusted-types.test.ts looks at every screen in Chrome with the browser enforcing it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../src/index';
import { draw, h } from '../src/dom';
import { defineBwalletxSignin, markSvg } from '../src/element';
import { markNode } from '../src/mark';
import { chooseWallet, pairingModal, pickWallet, qrNode, qrSvg } from '../src/modal';
import { applyManifest, defineBappShell, ICONS, type BappManifest } from '../src/shell/index';
import { _resetBwalletxButtons, defineBwalletxButton } from '../src/wallet-button';
import type { WalletOption } from '../src/wallets';

const NASTY = '<img src=x onerror=alert(1)><b>x</b>"\'&lt;';
const src = resolve(import.meta.dirname, '../src');
const option = (o: Partial<WalletOption>): WalletOption => ({ id: 'x', name: 'x', kind: 'brc100', isBwalletX: false, substrate: 'injected', connect: async () => { throw new Error('unused'); }, ...o });

beforeAll(() => {
  defineBwalletxSignin();
  defineBwalletxButton();
  defineBappShell();
});
beforeEach(() => {
  localStorage.clear();
  _resetBwalletxButtons();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** Tags, attributes and words, whatever order the attributes are in and however numbers and ids are written. */
const shapeOf = (e: Element): unknown => [
  e.tagName.toLowerCase(),
  Object.fromEntries(Array.from(e.attributes, (a) => [a.name, a.value.replace(/bwx([gh])\d+/g, 'bwx$1')] as const).filter(([n]) => n !== 'xmlns').sort(([a], [b]) => (a < b ? -1 : 1))),
  Array.from(e.children, shapeOf),
];
const parsed = (markup: string) => {
  const d = document.createElement('div');
  d.innerHTML = markup;
  return d.firstElementChild!;
};

describe('no markup from strings', () => {
  it('no source file writes any, makes a worker or a policy, or runs text as code', () => {
    const bad = /\.(innerHTML|outerHTML|srcdoc)\b|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment|setHTML|\bnew (Worker|SharedWorker|Function)\b|\beval\(|importScripts|createPolicy|dangerouslySetInnerHTML/;
    for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))) {
      expect(readFileSync(resolve(src, f), 'utf8').split('\n').filter((l) => bad.test(l)), f).toEqual([]);
    }
  });

  it('the drawn b, QR code and icons are what the exported markup says', () => {
    expect(shapeOf(markNode(18))).toEqual(shapeOf(parsed(markSvg(18))));
    expect(markNode(18).namespaceURI).toBe('http://www.w3.org/2000/svg');
    const link = 'https://www.bwallet.space/pair?v=1&c=' + 'A'.repeat(120);
    expect(shapeOf(qrNode(link))).toEqual(shapeOf(parsed(qrSvg(link))));
    expect(ICONS.wallet).toBe('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18"/></svg>');
  });

  it('h: false, null and undefined leave an attribute or a child out; a string is text', () => {
    const e = h('p', { a: 'x"<', b: true, c: false, d: null, e: undefined, f: 0 }, NASTY, false, null, h('b'));
    expect(Array.from(e.attributes, (a) => [a.name, a.value])).toEqual([['a', 'x"<'], ['b', ''], ['f', '0']]);
    expect([e.textContent, e.children.length]).toEqual([NASTY, 1]);
    draw(e, 'new');
    expect(e.childNodes.length).toBe(1);
  });
});

describe('a name from anywhere is only text', () => {
  const only = (root: ParentNode) => {
    expect(root.querySelectorAll('script,b b,h2 *,.name *,.who *,.err *,.lbl *').length).toBe(0);
    expect(Array.from(root.querySelectorAll('*')).some((e) => Array.from(e.attributes).some((a) => a.name.startsWith('on')))).toBe(false);
  };

  it('in both sheets', () => {
    void chooseWallet([option({ name: NASTY })], { showOthers: true, title: NASTY });
    void pickWallet([option({ name: NASTY })], { title: NASTY });
    for (const s of Array.from(document.querySelectorAll('.bwx-ov'))) {
      expect(s.querySelector('h2')!.textContent).toBe(NASTY);
      expect(s.textContent!.split(NASTY).length).toBeGreaterThan(2);
      only(s);
    }
    pairingModal({ title: NASTY, mode: 'qr' }).onLink('https://www.bwallet.space/pair?v=1');
    only(document);
  });

  it('on the sign-in button, its menu and the app shell', () => {
    const e = document.createElement('bwalletx-signin') as HTMLElement & { button: HTMLButtonElement };
    for (const [k, v] of Object.entries({ state: 'signed-in', 'identity-key': '02' + 'ab'.repeat(32), paymail: NASTY, 'avatar-url': '"><script>' })) e.setAttribute(k, v);
    document.body.append(e);
    expect(e.shadowRoot!.querySelector('.name')!.textContent).toBe(NASTY);
    expect(e.shadowRoot!.querySelector('img')!.getAttribute('src')).toBe(`${location.origin}/%22%3E%3Cscript%3E`);
    only(e.shadowRoot!);
    e.button.click();
    expect(document.querySelector('[data-bwalletx-menu]')!.shadowRoot!.querySelector('.who')!.textContent).toBe(`Signed in as ${NASTY}`);
    e.setAttribute('state', 'error');
    e.setAttribute('error', NASTY);
    expect(e.shadowRoot!.querySelector('.err')!.textContent).toBe(NASTY);
    only(e.shadowRoot!);

    const slot = { path: '/x', enabled: true, label: NASTY };
    document.body.append(document.createElement('bwalletx-topbar'), document.createElement('bwalletx-bar'), document.createElement('bwalletx-drawer'));
    applyManifest({ version: 1, name: NASTY, icon: '/i.png', home: '/', slots: { wallet: slot, exchange: slot, b: slot, feed: slot, chat: slot }, drawer: [{ label: NASTY, path: '/a' }], theme: { accent: 'red;position:fixed' } } as unknown as BappManifest);
    for (const t of ['topbar', 'bar', 'drawer']) {
      const root = document.querySelector(`bwalletx-${t}`)!.shadowRoot!;
      expect(root.textContent).toContain(NASTY);
      expect((root.querySelector('header,nav') as HTMLElement).style.position).toBe('');
      only(root);
    }
  });
});

describe('disconnect()', () => {
  const KEY = 'bwalletx.connect.pairing.v1';

  it('forgets the pairing and tells the extension at once, in this window only', async () => {
    localStorage.setItem(KEY, '{}');
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
    const done = api.disconnect();
    expect(post.mock.calls).toEqual([[{ type: 'bwallet:disconnect' }, location.origin]]);
    await done;
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('still forgets it where the message can’t be sent', async () => {
    localStorage.setItem(KEY, '{}');
    vi.spyOn(window, 'postMessage').mockImplementation(() => { throw new Error('no address'); });
    await api.disconnect();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('nothing sends it but a press: not loading, not clearPairing, not leaving the page, not the button’s own disconnect()', async () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
    const b = document.createElement('bwalletx-button') as HTMLElement & { disconnect(o?: { wallet?: boolean }): void };
    b.setAttribute('discover-ms', '5');
    document.body.append(b);
    await api.clearPairing();
    b.remove();
    const told = () => post.mock.calls.filter(([m]) => (m as { type?: string } | null)?.type === 'bwallet:disconnect').length;
    expect(told()).toBe(0);
    for (const [o, times] of [[undefined, 0], [{ wallet: false }, 0], [{ wallet: 'yes' as unknown as boolean }, 0], [{ wallet: true }, 1]] as const) {
      localStorage.setItem(KEY, '{}');
      b.disconnect(o);
      expect(told()).toBe(times);
      await vi.waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
    }
  });
});

describe('what the package exports', () => {
  it('@bwalletx/connect/element: the markup helper, not our own drawing helpers', async () => {
    const names = Object.keys(await import('../src/define'));
    expect(names).toContain('markSvg');
    expect(names.filter((n) => /Node$|Shape$|^(h|draw|svgText|pageAddress|pictureAddress)$/.test(n))).toEqual([]);
  });
});
