/**
 * One page of a site, in its own process: a published npm build of @bwalletx/connect, the real hosted script, and a
 * wallet in the browser. hosted-real.test.ts runs it and reads the JSON it prints.
 *   node hosted-page.mjs <package> <entry> <hosted script file>
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { PrivateKey, ProtoWallet } from '@bsv/sdk';
import { Window } from 'happy-dom';

const [pkg, entry, file] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what) => {
  for (const end = Date.now() + 5000; !ok(); await wait(5)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
};

// The page.
const win = new Window({ url: 'https://example.com/', width: 1200, height: 800 });
const names = ['document', 'location', 'history', 'navigator', 'localStorage', 'sessionStorage', 'customElements', 'getComputedStyle', 'requestAnimationFrame',
  'cancelAnimationFrame', 'matchMedia', 'MutationObserver', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'Node', 'Element', 'HTMLElement', 'HTMLIFrameElement', 'ShadowRoot', 'DocumentFragment'];
for (const n of names) {
  const v = win[n];
  Object.defineProperty(globalThis, n, { configurable: true, writable: true, value: /^[a-z]/.test(n) && typeof v === 'function' ? v.bind(win) : v });
}
Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: win });
globalThis.IS_REACT_ACT_ENVIRONMENT = false;

// The hosted script arrives a little after the page asked for it. Nothing here touches the network.
const asked = [];
const runHosted = () => vm.runInThisContext(readFileSync(file, 'utf8'), { filename: 'connect.js' });
const append = document.head.appendChild.bind(document.head);
document.head.appendChild = (el) => {
  if (el.tagName !== 'SCRIPT') return append(el);
  asked.push(el.src);
  setTimeout(() => {
    runHosted();
    el.dispatchEvent(new Event('load'));
  }, 20);
  return el;
};

// The wallet, and the site's own routes.
const key = PrivateKey.fromRandom();
const proto = new ProtoWallet(key);
const calls = { signatures: 0, payments: 0 };
const wallet = {
  isAuthenticated: async () => ({ authenticated: true }),
  waitForAuthentication: async () => ({ authenticated: true }),
  getPublicKey: (a) => proto.getPublicKey(a),
  createSignature: (a) => (calls.signatures++, proto.createSignature(a)),
  createAction: async () => (calls.payments++, { txid: 'ab'.repeat(32) }),
};
win.addEventListener('brc100:requestWallet', () =>
  win.dispatchEvent(new win.CustomEvent('brc100:announceWallet', { detail: { info: { rdns: 'com.bwalletx.extension', name: 'bWalletX' }, wallet } })));

const server = await import(`${pkg}/server`);
const store = server.memoryStore({ quiet: true });
const answer = (j, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
const challenge = () => server.createChallenge({ origin: location.origin, store });
const verify = async (r) => {
  const identityKey = await server.verifySignIn({ ...r, origin: location.origin, store });
  if (!identityKey) throw new Error('the signature was not accepted');
  return { identityKey, handle: 'ann' };
};
globalThis.fetch = win.fetch = async (url, o) => {
  const path = String(url);
  if (path === '/challenge') return answer(await challenge());
  if (path === '/verify') return answer(await verify(JSON.parse(o.body)));
  return answer({}, 404);
};
const to = { to: PrivateKey.fromRandom().toAddress(), sats: 1000 };

/** Every kind of wallet call, through one copy's functions. */
async function functions(c) {
  const out = {};
  const run = async (name, call) => {
    try {
      out[name] = await call();
    } catch (e) {
      out[name] = `${e?.name}: ${e?.message}`;
    }
  };
  await run('discoverBwalletX', async () => (await c.discoverBwalletX(50))?.method);
  await run('findBwalletX', async () => (await c.findBwalletX(50)) === wallet);
  await run('prewarmBwalletX', async () => (await c.prewarmBwalletX(), 'ran'));
  await run('discoverWallets', async () => (await c.discoverWallets({ ms: 50 })).filter((w) => w.isBwalletX).map((w) => w.kind));
  await run('connectBwalletX', async () => (await c.connectBwalletX({ discoverMs: 50 })).method);
  await run('signInAndVerify', async () => (await c.signInAndVerify({ challenge, verify, discoverMs: 50 })).verified.handle);
  await run('pay', async () => (await c.pay(wallet, to)).txid);
  await run('restorePairing', async () => (await c.restorePairing()) ?? null);
  await run('pairingModal', async () => { const m = c.pairingModal(); m.close?.(); return typeof m; });
  return out;
}

async function element() {
  const el = document.createElement('bwalletx-signin');
  el.setAttribute('challenge-url', '/challenge');
  el.setAttribute('verify-url', '/verify');
  el.setAttribute('logout-url', '/logout');
  let signedIn, failed;
  el.addEventListener('bwalletx-signed-in', (e) => (signedIn = e.detail));
  el.addEventListener('bwalletx-error', (e) => (failed = e.detail));
  document.body.appendChild(el);
  el.button.click();
  await until(() => signedIn || failed, 'the element to sign in');
  return signedIn ? { handle: signedIn.response?.handle, me: signedIn.identityKey === key.toPublicKey().toString() } : String(failed?.error ?? failed);
}

async function provider() {
  const { createElement } = await import('react');
  // react-dom comes with next (a dev dependency here).
  const { createRoot } = createRequire(createRequire(import.meta.url).resolve('next/package.json'))('react-dom/client');
  const { BwalletXProvider, useBwalletX } = await import(`${pkg}/react`);
  const root = document.body.appendChild(document.createElement('div'));
  let now;
  const See = () => ((now = useBwalletX()), null);
  createRoot(root).render(createElement(BwalletXProvider, { challengeUrl: '/challenge', verifyUrl: '/verify', logoutUrl: '/logout', discoverMs: 50 }, createElement(See)));
  await until(() => now, 'the provider');
  const errors = [];
  const run = (call) => call().catch((e) => (errors.push(`${e?.name}: ${e?.message}`), null));
  await run(() => now.connect());
  if (!errors.length) await until(() => now.signedIn || now.error, 'the provider to sign in');
  const paid = await run(() => now.pay(to));
  return { status: now.status, handle: now.handle, paid: paid?.txid, errors: [...errors, ...(now.error ? [String(now.error)] : [])] };
}

const out = {};
let c;
if (entry === 'functions') {
  c = await import(pkg);
  out.functions = await functions(c);
} else if (entry === 'provider') {
  c = await import(pkg);
  out.provider = await provider();
} else if (entry === 'element') {
  // <bwalletx-signin> in the page's HTML, the npm build's functions beside it.
  c = await import(pkg);
  await c.discoverBwalletX(50);
  if (!customElements.get('bwalletx-signin')) await import(`${pkg}/element`);
  out.element = await element();
  out.functions = await functions(c);
} else if (entry === 'element-first') {
  // The npm build's own element, then the hosted script from a tag in the page.
  await import(`${pkg}/element`);
  c = await import(pkg);
  runHosted();
  out.element = await element();
  out.functions = await functions(c);
} else if (entry === 'script-first') {
  // The site calls the hosted script itself before the npm build has done anything.
  runHosted();
  out.script = await functions(globalThis.bWalletXConnect);
  c = await import(pkg);
  out.functions = await functions(c);
}
out.runtime = c.connectRuntime();
out.calls = calls;
out.asked = asked;
process.stdout.write(`${JSON.stringify(out)}\n`, () => process.exit(0));
