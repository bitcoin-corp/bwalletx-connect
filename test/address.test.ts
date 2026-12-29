// @vitest-environment happy-dom
/** 0.9.11: addresses from a manifest, a server or an attribute are checked when they are drawn and again when they are pressed. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { pageAddress, pictureAddress } from '../src/address';
import { avatarUrlFor } from '../src/account';
import { defineBwalletxSignin } from '../src/element';
import { defineBappShell, ShellBridge, type BappManifest } from '../src/shell/index';

const SITE = 'https://app.example/films/one?x=1#y';
const BAD = [
  'javascript:window.__ran=1', 'JaVaScRiPt:window.__ran=1', '  javascript:window.__ran=1', '\u0001javascript:window.__ran=1', 'java\tscript:window.__ran=1', 'java\nscript:window.__ran=1', 'javascript\r\n:window.__ran=1',
  'javascript://app.example/%0awindow.__ran=1', 'data:text/html,<script>window.__ran=1</script>', 'blob:https://app.example/1b2c', 'blob:http://localhost:3000/1b2c', 'vbscript:x', 'file:///etc/hosts', 'intent://x#Intent;end', 'about:blank',
  '//other.example', '/\\other.example', '\\\\other.example', '/\t/other.example', 'https://other.example/a', 'https://app.example.other.example/', 'https://app.example@other.example/', 'http://app.example/a', 'https://app.example:8443/', 'http://localhost:1/',
];

describe('pageAddress', () => {
  it.each(BAD)('refuses %j', (p) => expect(pageAddress(p, SITE)).toBeNull());
  it.each([
    ['/feed', 'https://app.example/feed'], ['two', 'https://app.example/films/two'], ['../b?q=1#z', 'https://app.example/b?q=1#z'], ['?tab=2', 'https://app.example/films/one?tab=2'], ['#top', 'https://app.example/films/one?x=1#top'],
    [' /feed\n', 'https://app.example/feed'], ['https://app.example/x', 'https://app.example/x'], ['HTTPS://APP.example/x', 'https://app.example/x'], ['/javascript:alert(1)', 'https://app.example/javascript:alert(1)'],
  ])('%j is a page of this site', (p, full) => expect(pageAddress(p, SITE)).toBe(full));
  it('anything that isn’t words is refused, and so is a page with no address of its own', () => {
    for (const p of ['', null, undefined, 0, {}, ['/a']]) expect(pageAddress(p, SITE)).toBeNull();
    for (const base of ['about:srcdoc', 'data:text/html,x', 'file:///a.html', '']) expect(pageAddress('/a', base)).toBeNull();
  });
});

describe('pictureAddress', () => {
  it.each([...BAD.filter((p) => !/^(\/|\\|https:)/.test(p)), 'data:text/html;image/png,x', 'data:,x', 'data:application/x;base64,aaaa', 'http://pics.example/a.png', ''])('refuses %j', (p) => expect(pictureAddress(p, SITE)).toBeNull());
  it.each(['https://pics.example/a.png', 'data:image/png;base64,iVBO', 'DATA:image/svg+xml,%3Csvg/%3E', '/icon.png', '//pics.example/a.png'])('%j is fine', (p) => expect(pictureAddress(p, SITE)).toBe(new URL(p, SITE).href));
  it('http only for this site’s own, on this computer', () => {
    for (const at of ['http://localhost:3000/', 'http://127.0.0.1:8080/', 'http://[::1]:5000/', 'http://app.localhost/']) expect(pictureAddress('/i.png', at)).toBe(`${at}i.png`);
    expect(pictureAddress('http://localhost:9999/i.png', 'http://localhost:3000/')).toBeNull();
    expect(pictureAddress('http://localhost:3000/i.png', SITE)).toBeNull();
    for (const at of ['http://app.example/', 'http://localhost.evil.example/', 'http://192.168.1.4/']) expect(pictureAddress('/i.png', at)).toBeNull();
  });
});

type Shell = HTMLElement & { manifest: BappManifest | null };
const HERE = location.origin;
const manifest = (path: string, icon = '/i.png'): BappManifest => {
  const slot = () => ({ path, enabled: true });
  return { version: 1, name: 'App', icon, home: path, slots: { wallet: slot(), exchange: slot(), b: slot(), feed: slot(), chat: slot() }, drawer: [{ label: 'One', path, icon }, { label: 'Two', path: '/two' }] };
};
const mount = (tag: string, m: BappManifest) => {
  const e = document.createElement(tag) as Shell;
  document.body.append(e);
  e.manifest = m;
  return e;
};
const all = <E extends HTMLElement>(e: Element, q: string) => Array.from(e.shadowRoot!.querySelectorAll<E>(q));

describe('the app shell', () => {
  beforeAll(() => defineBappShell());
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });
  const watch = () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const events: Event[] = [];
    const note = (e: Event) => void events.push(e);
    for (const t of ['bapp-navigate', 'bapp-b-press']) document.addEventListener(t, note);
    return { assign, events, stop: () => ['bapp-navigate', 'bapp-b-press'].forEach((t) => document.removeEventListener(t, note)) };
  };

  it.each(BAD)('never draws or follows %j', (path) => {
    const w = watch();
    const drawer = mount('bwalletx-drawer', manifest(path));
    expect(all<HTMLAnchorElement>(drawer, 'a').map((a) => a.getAttribute('href'))).toEqual([`${HERE}/two`]);
    const bar = mount('bwalletx-bar', manifest(path));
    expect(all<HTMLButtonElement>(bar, 'button').map((b) => b.disabled)).toEqual([true, true, true, true, true]);

    // Changed after it was drawn, without telling the element.
    const m = manifest('/ok');
    const late = [mount('bwalletx-drawer', m), mount('bwalletx-bar', m)];
    for (const d of m.drawer) d.path = path;
    for (const s of Object.values(m.slots)) s.path = path;
    for (const e of late) for (const b of all(e, 'a:not([data-i="0"]),button')) b.click();
    expect([w.assign.mock.calls, w.events]).toEqual([[], []]);
    w.stop();
  });

  it('goes to pages of this site, with the full address on the link and the manifest’s own path in the event', () => {
    const w = watch();
    const drawer = mount('bwalletx-drawer', manifest('/feed?x=1'));
    expect(all(drawer, 'a').map((a) => a.getAttribute('href'))).toEqual([`${HERE}/feed?x=1`, `${HERE}/feed?x=1`, `${HERE}/two`]);
    all(drawer, 'a')[2]!.click();
    all(mount('bwalletx-bar', manifest('/feed?x=1')), '[data-slot=chat]')[0]!.click();
    expect(w.assign.mock.calls).toEqual([[`${HERE}/two`], [`${HERE}/feed?x=1`]]);
    expect(w.events.map((e) => (e as CustomEvent).detail.path)).toEqual(['/two', '/feed?x=1']);
    w.stop();
  });

  it('the (b) slot needs no path', () => {
    const w = watch();
    const m = manifest('/x');
    delete m.slots.b.path;
    all(mount('bwalletx-bar', m), '[data-slot=b]')[0]!.click();
    expect(w.events.map((e) => [e.type, (e as CustomEvent).detail])).toEqual([['bapp-b-press', { path: null }]]);
    w.stop();
  });

  it('icons: a bad one is left out, and the top bar shows the letters', () => {
    for (const icon of ['javascript:window.__ran=1', 'data:text/html,x', 'http://other.example/i.png']) {
      expect(all(mount('bwalletx-topbar', manifest('/a', icon)), '.app')[0]!.innerHTML).toBe('Ap');
      expect(all(mount('bwalletx-drawer', manifest('/a', icon)), 'img')).toEqual([]);
    }
    for (const icon of ['/i.png', 'https://pics.example/i.png', 'data:image/png;base64,iVBO']) expect(all(mount('bwalletx-topbar', manifest('/a', icon)), '.app img')[0]!.getAttribute('src')).toBe(new URL(icon, location.href).href);
  });

  it('inside the wallet: the dock can’t send the page anywhere else either', () => {
    const assign = vi.fn();
    const win = Object.assign(new EventTarget(), { location: { origin: 'https://app.example', href: SITE, assign }, document, postMessage: () => {} }) as unknown as Window;
    Object.assign(win, { parent: win });
    const seen: unknown[] = [];
    win.addEventListener('bapp-navigate', (e) => seen.push((e as CustomEvent).detail.path));
    for (const path of [...BAD, '/feed']) {
      const b = new ShellBridge({ manifest: manifest(path), win, userAgent: 'bWallet/5' }).start();
      win.dispatchEvent(Object.assign(new Event('message'), { data: { type: 'bapp:navigate', slot: 'feed' }, source: null, origin: 'https://app.example' }));
      b.stop();
    }
    expect([assign.mock.calls, seen]).toEqual([[['https://app.example/feed']], ['/feed']]);
  });
});

describe('the avatar on the sign-in button', () => {
  beforeAll(() => {
    defineBwalletxSignin();
    defineBappShell();
  });
  const KEY = '02' + 'ab'.repeat(32);
  const src = (avatar: string | null) => {
    const e = document.createElement('bwalletx-signin');
    for (const [k, v] of Object.entries({ state: 'signed-in', 'identity-key': KEY, handle: '$a', ...(avatar !== null && { 'avatar-url': avatar }) })) e.setAttribute(k, v);
    document.body.append(e);
    const img = e.shadowRoot!.querySelector('img');
    e.remove();
    return img && img.getAttribute('src');
  };
  it('https or data:image/ only, else the one made from the key', () => {
    for (const ok of ['https://pics.example/a.png', 'data:image/png;base64,iVBO']) expect(src(ok)).toBe(ok);
    for (const no of [null, 'javascript:window.__ran=1', 'java\tscript:x', 'http://pics.example/a.png', 'data:text/html,x', 'blob:https://a.example/1']) expect(src(no)).toBe(avatarUrlFor(KEY));
    expect(src('')).toBeNull();
  });

  it('a relative one follows the page’s <base>, and is checked where it ends up; manifest paths follow the page’s own address', () => {
    const base = document.head.appendChild(document.createElement('base'));
    try {
      base.href = 'https://cdn.example/people/';
      expect(document.baseURI).toBe('https://cdn.example/people/');
      expect(src('me.png')).toBe('https://cdn.example/people/me.png');
      expect(src('/me.png')).toBe('https://cdn.example/me.png');
      expect(src('java\tscript:x')).toBe(avatarUrlFor(KEY));
      const drawer = mount('bwalletx-drawer', manifest('/feed'));
      expect(all(drawer, 'a[data-i]').map((a) => a.getAttribute('href'))).toEqual([`${HERE}/feed`, `${HERE}/feed`, `${HERE}/two`]);
      drawer.remove();
      base.href = 'http://pics.example/'; // http, and not this site
      expect(src('me.png')).toBe(avatarUrlFor(KEY));
      base.href = `${HERE}/people/`; // this site over http, on this computer
      expect(src('me.png')).toBe(`${HERE}/people/me.png`);
    } finally {
      base.remove();
    }
  });
});
