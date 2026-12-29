/* Runs in the page. Every screen the package draws, with fixed content, so two builds can be compared picture by picture. */
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const LINK = 'https://www.bwallet.space/pair?v=1&r=relay.example&c=AAAAAAAAAAAAAAAAAAAAAA&k=02aa&o=https%3A%2F%2Fsite.example&e=9999999999';
/** What a wallet, a relay or a server could send as a name. If any of it ran, window.__ran would be set. */
const NASTY = '<img src=x onerror="window.__ran=1"><b>Not bold</b>"\'&amp;';
const DOT = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 8 8%22%3E%3Crect width=%228%22 height=%228%22 fill=%22%2338bdf8%22/%3E%3C/svg%3E';
const KEY = '02' + 'ab'.repeat(32);

const c = () => (window as Any).bWalletXConnect;
const stage = () => document.getElementById('stage')!;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wallet = (id: string, name: string, more: object = {}) => ({ id, name, kind: 'brc100', isBwalletX: false, substrate: 'injected', connect: async () => null, ...more });
const ext = () => wallet('bwalletx', 'bWalletX', { isBwalletX: true, substrate: 'extension', wallet: {} });
const pair = () => wallet('bwalletx-pairing', 'bWalletX on your phone', { isBwalletX: true, kind: 'pairing', substrate: 'pairing' });
const other = (name: string, icon?: string) => wallet('w-' + name.length, name, { icon, wallet: {} });
const handcash = () => wallet('handcash', 'HandCash', { kind: 'handcash', substrate: 'app' });
const tag = (name: string, attrs: Record<string, string>): Any => {
  const e = document.createElement(name);
  for (const k in attrs) e.setAttribute(k, attrs[k]!);
  stage().append(e);
  return e;
};
const sign = (a: Record<string, string>) => tag('bwalletx-signin', a);
const button = (a: Record<string, string>) => tag('bwalletx-button', a);
const qr = (o: object) => {
  const m = c().pairingModal(o);
  m.onLink(LINK);
  return m;
};
async function shell(inWallet: boolean) {
  const slot = (path: string, enabled = true, label?: string) => ({ path, enabled, ...(label && { label }) });
  const manifest = {
    version: 1, name: NASTY.slice(0, 40), icon: '/icon.svg', home: '/', theme: { accent: '#38bdf8' }, like: null,
    slots: { wallet: slot('/w'), exchange: slot('/x', true, '<i>Market</i>'), b: slot('/b'), feed: slot('/f'), chat: slot('/c', false) },
    drawer: [{ label: '<u>Studio</u>', path: '/studio', icon: '/icon.svg' }, { label: 'Library', path: '/library' }],
  };
  const at = { 'in-wallet': String(inWallet) };
  const top = tag('bwalletx-topbar', { ...at, subtitle: '<b>sub</b>' });
  const all = [top, tag('bwalletx-bar', { active: 'feed', 'in-wallet': 'false' }), tag('bwalletx-drawer', { ...at, current: '/library' })];
  for (const e of all) e.manifest = manifest;
  if (inWallet) top.shadowRoot.querySelector('[data-act=drawer]').click();
}

const SCREENS: Record<string, () => unknown> = {
  'sheet: no wallet here': () => void c().chooseWallet([pair()]),
  'sheet: the extension is here': () => void c().chooseWallet([ext(), pair(), other('Yours', DOT), handcash()], { showOthers: true }),
  'sheet: no bWalletX, so other wallets are open': () => void c().chooseWallet([pair(), other('Yours', DOT)]),
  'sheet: other wallets folded': () => void c().chooseWallet([ext(), pair(), other('Yours', DOT)]),
  'sheet: other wallets folded, phone': () => void c().chooseWallet([{ ...ext(), id: 'in-app', substrate: 'in-app' }, pair(), other('Yours', DOT)]),
  'sheet: a nasty name': () => void c().chooseWallet([pair(), other(NASTY)], { showOthers: true, title: NASTY }),
  'sheet: the in-app wallet and a desktop one': () => void c().chooseWallet([{ ...ext(), id: 'in-app', substrate: 'in-app' }, pair(), { ...other('Desk'), id: c().DESKTOP_OPTION_ID, substrate: 'json-api' }]),
  'sheet on Firefox': () => void c().chooseWallet([pair()]),
  'sheet on a phone': () => void c().chooseWallet([pair()]),
  picker: () => void c().pickWallet([ext(), other('Yours', DOT), other(NASTY), handcash()]),
  'picker: nothing found': () => void c().pickWallet([], { title: 'Pick one' }),
  QR: () => qr({ mode: 'qr' }),
  'QR with its code and a nasty title': () => qr({ mode: 'qr', title: NASTY }).onCode('4821'),
  'open the app': () => qr({ mode: 'app' }).onCode('4821'),
  'open the app, connected': () => qr({ mode: 'app' }).onPaired(),
  'open the web wallet': () => qr({ mode: 'web' }),
  'sign-in: sizes, looks and words': () => {
    for (const size of ['lg', 'md', 'sm', 'icon']) for (const theme of ['gold', 'dark', 'light']) sign({ size, theme });
    for (const label of ['continue', 'connect', 'get', 'play']) sign({ label, size: 'md' });
    for (const a of [{ brand: 'bWallet' }, { subtitle: 'a line of your own' }, { subtitle: 'off' }, { disabled: '' }, { 'full-width': '' }]) sign(a as unknown as Record<string, string>);
  },
  'sign-in: waiting and trouble': () => {
    for (const size of ['lg', 'md', 'sm', 'icon']) for (const state of ['pending', 'restoring', 'error']) sign({ size, state, error: size === 'lg' ? NASTY : 'Sign-in cancelled' });
    sign({ loading: '' });
  },
  'sign-in: other wallets': () => {
    sign({ 'other-wallets': 'on', state: 'signed-out' });
    sign({ metanet: 'on', 'challenge-url': '/c', stateless: '' });
    sign({ 'wallet-type': 'io.yours', 'switch-note': 'on', state: 'signed-out' });
    sign({ 'wallet-type': 'metanet', metanet: 'on', state: 'signed-out' });
    sign({ 'wallet-type': 'metanet', metanet: 'on', state: 'pending' });
  },
  'sign-in: signed in': () => {
    for (const size of ['lg', 'md', 'sm', 'icon']) for (const theme of ['gold', 'light']) sign({ size, theme, state: 'signed-in', 'identity-key': KEY, handle: '$alice', 'avatar-url': DOT });
    sign({ state: 'signed-in', 'identity-key': KEY, paymail: NASTY, 'avatar-url': '/missing.png' });
    sign({ state: 'signed-in', 'identity-key': KEY, 'avatar-url': DOT });
  },
  'sign-in: the menu': () => sign({ state: 'signed-in', 'identity-key': KEY, paymail: NASTY, 'avatar-url': DOT, 'wallet-type': 'io.yours' }).button.click(),
  'sign-in: no wallet found': async () => {
    sign({ 'challenge-url': '/challenge', 'discover-ms': '50' }).button.click();
    await wait(500);
    (document.querySelector('.bwx-row button') as HTMLElement).click(); // Cancel on the sheet
    await wait(100);
  },
  'sign-in: asked the extension': async () => {
    window.fetch = () => new Promise(() => {}); // the site's challenge takes its time
    addEventListener('brc100:requestWallet', () => dispatchEvent(new CustomEvent('brc100:announceWallet', { detail: { info: { rdns: 'com.bwalletx.extension', name: 'bWalletX' }, wallet: { getPublicKey: async () => ({}), createSignature: async () => ({}) } } })));
    sign({ 'challenge-url': '/challenge' }).button.click();
    await wait(400);
  },
  'wallet button: get': async () => {
    button({ size: 'lg', 'discover-ms': '50' });
    await wait(500);
  },
  'wallet button: looking': () => button({ 'discover-ms': '60000' }),
  'wallet button: connect': () => button({ size: 'md', 'discover-ms': '60000' }),
  'wallet button: connected': async () => {
    button({ 'session-url': '/session', 'lookup-url': 'off', 'discover-ms': '50' });
    await wait(500);
  },
  'plain button': () => c().renderButton(stage()),
  'app shell': () => shell(false),
  'app shell in the wallet, menu open': () => shell(true),
};
Object.assign(window, {
  __show: async (name: string) => {
    if (!SCREENS[name]) throw new Error(`no screen ${name}`);
    await SCREENS[name]!();
  },
});
