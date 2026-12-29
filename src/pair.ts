import { PrivateKey, ProtoWallet, Utils, type WalletInterface } from '@bsv/sdk';
import { framedOnTouch, isTouchDevice, topPageError } from './device.js';
import { promptWhile, type OpenPrompt, type SameDevice } from './open-prompt.js';
import { keepBundled } from './runtime.js';
import { inOrder } from './in-order.js';
import { ANOTHER_WALLET } from './codes.js';
import { saysSent } from './refusal.js';
import { ASK_TIMES, askAccount, asksItself, CONFIRMED_MS, CONFIRMED_SAME_PHONE_MS, connectedAs, isSpend, notedAccount, stillAs, tooSlow, type Asked } from './same-account.js';
import { Tabs, type Answer, type Handed } from './tabs.js';
import {
  DEFAULT_RELAY,
  LOGIN_EXPIRY_RE,
  LOGIN_NONCE_RE,
  PAIR_VERSION,
  QR_LIFETIME_S,
  RET_MAX_BYTES,
  RID_RE,
  Sealer,
  deriveSession,
  isSealed,
  loginMessageFor,
  claimDigest,
  newChannel,
  newClaim,
  newRequestId,
  pairUrl,
  parseReturnFragment,
  relaySocketUrl,
  sessionWalletClaim,
  walletClaimFor,
  type BrowserHint,
  type HelloFrame,
  type PairMessage,
  type ReadyLogin,
  type SealedFrame,
  browserHint as browserHintFrom,
} from './protocol.js';

/** localStorage-shaped storage. Methods may be sync or async. */
export interface PairStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

/** The minimum of the browser WebSocket API this package uses (the `ws` package also fits). */
export interface SocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}
export type SocketFactory = (url: string) => SocketLike;

export interface PairConnectionOptions {
  /** Where the pairing is kept so it survives a reload. Default: localStorage, else memory only. */
  storage?: PairStorage | null;
  /** Storage key. Default 'bwalletx.connect.pairing.v1'. */
  storageKey?: string;
  /** Opens a socket. Default: the global WebSocket. Pass one to run in Node or to test. */
  socket?: SocketFactory;
  /** Per-call timeout in ms. Default 120000. */
  callTimeoutMs?: number;
  /**
   * (0.9.0) Subscribe to "the page is back": visible again, pageshow, online, focus, hashchange. Returns an
   * unsubscribe. iOS freezes a tab the user leaves (to open bWalletX) and kills its relay socket; this is when the
   * socket is reopened. Default: those document/window events. Tests pass their own.
   */
  onWake?: (fn: () => void) => () => void;
  /**
   * While a request waits for a wallet on this same phone, "Open bWalletX" is shown until the answer comes. false: never;
   * a function: draw your own (WaitingRequest: href, label, action; return a function that takes it away). Default: what
   * configureConnect({ openPrompt }) says, else the built-in bar. Nothing is shown for a wallet on another device.
   */
  openPrompt?: OpenPrompt;
}

export interface PairingOptions extends PairConnectionOptions {
  /**
   * Show this link as a QR code, and as text to copy (web.bwalletx.com takes it pasted). Called once the pairing service
   * is ready for the wallet, so a wallet that opens it at once is never turned away.
   */
  onLink: (link: string) => void;
  /** Show this 4-digit code. The wallet shows the same one; the user checks they match. */
  onCode: (code: string) => void;
  /** Pairing has started and the link isn't ready yet: say that it's on its way. onLink follows, or the promise rejects. */
  onStart?: () => void;
  /** (0.9.0) The wallet tapped Connect. The sign-in (if any) comes next; a modal can say "approve in bWalletX". */
  onPaired?: () => void;
  signal?: AbortSignal;
  /** Relay host. Default relay.bwallet.space. */
  relay?: string;
  /** This page's origin, as the relay will see it. Default location.origin. */
  origin?: string;
  /**
   * (0.9.0) Same phone: the page the sign-in starts on. Must be https on exactly this origin. Only origin + path are
   * kept, in this browser; the link names the origin's root, which bWalletX 5.2.61+ opens after Connect with the
   * result in the fragment; that page calls resumeReturnedPairing(), which gives this page back to go to.
   * pairingModal() sets it on phones and tablets; leave it unset for a QR another device scans.
   */
  returnTo?: string;
  /** (0.9.0) The browser this page runs in (`b`), so the wallet returns to it. Default: from the user agent. */
  browser?: BrowserHint;
  /**
   * (0.9.0) The sign-in challenge to fold into Connect: the wallet asks ONCE ("Connect and sign in") and sends the
   * signature with its ready, so the user isn't sent back to the wallet a second time. `nonce` is the challenge's
   * keyID; `expiresAt` its expiry (ms or ISO). The challenge text must be createChallenge's (loginMessageFor).
   */
  login?: { nonce: string; expiresAt: number | string };
  /** (0.9.0) Where a return tab finds this pairing. Default: localStorage (shared by the tabs of this origin). */
  returnStorage?: PairStorage | null;
  /**
   * (0.9.0) After the wallet says "signed in, see the return" (`ls`), how long to wait for that return before pairing
   * without it (the sign-in then goes as a request, on the wallet's separate sheet). Default 20000 ms.
   */
  returnWaitMs?: number;
  /** (0.9.0) Tests: the current location hash, and how to drop it from the address bar. */
  readHash?: () => string;
  replaceUrl?: (url: string) => void;
}

/** The sign-in a wallet folded into its Connect (0.9.0): ready to post to your verify route. */
export interface FoldedSignIn {
  identityKey: string;
  /** DER signature as number[]. */
  signature: number[];
  nonce: string;
}

/** A BRC-100 wallet whose every call goes, end-to-end encrypted, to the paired phone or web wallet. */
export type PairedWallet = WalletInterface & {
  /** Close the relay connection. The pairing stays stored; the next call reconnects. */
  close(): void;
  /** Tell the wallet to unpair, close, and delete the stored pairing. */
  forget(): Promise<void>;
  /**
   * (0.9.0) Set when the wallet signed the sign-in challenge with Connect (PairingOptions.login). The wallet's
   * getPublicKey({ identityKey: true }) and createSignature for that challenge are then answered here, once, with no
   * second trip to the phone.
   */
  readonly signedIn?: FoldedSignIn;
  /** The identity key, when the wallet gave it with Connect: getPublicKey({ identityKey: true }) then answers from here. */
  readonly identityKey?: string;
};

interface StoredPairing {
  v: 1;
  c: string; // channel
  r: string; // relay host
  s: string; // our pairing private key (hex). Random; not a wallet key.
  k: string; // the wallet's pairing public key
  sent: number;
  lastSeen: number;
  pairedAt: number;
  sc?: string; // our relay site claim, sent on every connect. Pairings stored before 0.5.4 get one on reconnect.
  /**
   * (0.9.2) Wallet claim v2: the wallet's sealed `ready` named its session claim (checked against our own derivation),
   * so every reconnect sends that claim's digest as `wc` and a channel the relay re-creates stays bound to the phone.
   */
  wv?: 2;
  /**
   * (0.9.2) A site claim we are about to rotate to: saved BEFORE the socket that brings it opens, because the relay pins
   * it at the upgrade, and a page that dies before `onopen` would otherwise be left holding a claim the channel no
   * longer accepts. Tried (without `wc`) after `sc`; becomes `sc` once a socket with it opens.
   */
  sn?: string;
  /** (0.9.2) When `sn` was written (ms). Another tab's pending claim younger than PENDING_MS is never replaced. */
  sa?: number;
  /** The wallet is on this same phone: its app, or the web wallet in another tab. */
  sd?: SameDevice;
  /**
   * The wallet's last sealed `ready` said that it checks `forAccount` (protocol.ts). ⚠ Another wallet would pay from whichever
   * account is open, so this goes again with the first `ready` that doesn't say it.
   */
  fa?: 1;
  /** When that `ready` was heard (ms): a later one counts, whichever tab stores first. */
  fh?: number;
  /** Whose wallet it is (the identity key), once that is known: it proved it, or answered it over this pairing. */
  id?: string;
}

/** A pairing in progress, saved for the tab the wallet returns to (keyed by the link's one-time `rid`). */
interface PendingReturn {
  v: 1;
  c: string;
  r: string;
  s: string;
  sc: string;
  e: number; // link expiry, seconds
  rid: string;
  ret: string;
  /** The page the pairing started on (origin + path, no query or fragment). Never sent anywhere. */
  page?: string;
  at: number;
  ln?: string;
  /** The nonce is the page's own (no sign-in was asked for): it only brings the identity key. */
  own?: true;
  /** What the sign-in in the link says about when it ends: part of what is signed. */
  lx?: string;
  /** Which wallet on this phone the person opened. */
  via?: SameDevice;
  /**
   * Set when the tab that started it finished it by itself, awake all along. The keys are gone from here then (`s`, `sc`
   * are empty); the tab the wallet comes back to finds that it is connected already (`joinTaken`).
   */
  taken?: number;
}

const DEFAULT_KEY = 'bwalletx.connect.pairing.v1';
export const RETURN_PREFIX = 'bwalletx.connect.return.';
const RETURN_TTL_MS = 10 * 60 * 1000;
const OPEN = 1;
const CONNECTING = 0;
const RESEND_DEDUPE_MS = 1500;
/** Between tries to connect again, with a little chance in it so that two pages don't go in step. */
const REOPEN_STEPS = [1000, 2000, 4000, 8000, 15_000, 30_000];
const reopenIn = (tries: number) => REOPEN_STEPS[Math.min(tries, REOPEN_STEPS.length - 1)]! * (0.85 + Math.random() * 0.3);
/** While another tab is connected: how often to make sure that it still is. */
const OTHER_TAB_MS = 5_000;
/** A connection that isn't up by then won't be. */
const OPEN_MS = 10_000;
/**
 * The pairing service takes 60 messages a minute for the two sides together, and a request brings an answer: each counts as
 * two here. This side stops short of 60 and waits, which leaves room for what the wallet says by itself.
 */
export const PER_MINUTE = 52;
/** Out of sight for longer than this, a phone may have closed the connection without telling the page. */
const ASLEEP_MS = 5_000;
/** Saying goodbye to the wallet is best effort: the pairing goes after this, said or not. */
const GOODBYE_MS = 2_000;
const within = (ms: number, p: Promise<unknown>) => {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<void>((r) => (t = setTimeout(r, ms)))]).finally(() => clearTimeout(t));
};
const removed = () => new Error('This pairing was removed. Pair again.');
export { ANOTHER_WALLET };
/** Another wallet was connected in another tab: this tab doesn't go over to it by itself. */
const anotherWallet = () =>
  Object.assign(new Error('Another wallet was connected to this site in another tab, so this tab can’t use the one it had. Connect again here.'), { code: ANOTHER_WALLET });
const isAnother = (e: unknown) => (e as { code?: unknown } | null)?.code === ANOTHER_WALLET;
const maybeSent = (why: string) =>
  Object.assign(new Error(`${why} It may still have done this: check bWalletX, and which account is open in it, before you try again.`), { code: 'NO_ANSWER_MAYBE_SENT', maybeSent: true });
/** It never left: said in so many words of a call that acts, since the caller has to know. */
const notSent = (action: string, e: Error): Error =>
  safeToResend(action) ? e : Object.assign(new Error(e.message), { code: (e as { code?: unknown }).code, maybeSent: false });
/** A payment that waited longer than that, and hasn't been sent. Never seen outside `Link.spend`. */
class Unconfirmed extends Error {}

/** The wallet doesn't know the payment that names its account, and refused it. Never seen outside `Link.spend`. */
class Unknown extends Error {}
/** What the wallets that don't know an action answer. ⚠ Only this says so: never silence. */
const UNSUPPORTED = 'ERR_UNSUPPORTED_REQUEST';
/** Answers to a payment that say that nothing was signed or sent. */
const REFUSED = new Set([ANOTHER_WALLET, 'ERR_INVALID_REQUEST', 'EXPIRED']);
/**
 * The wallet takes a payment that names its account up to a minute after its `until`, as the two clocks may differ. So its
 * answer is listened for this much longer, before nobody knows what became of it.
 */
const LISTEN_MS = 65_000;
const noAnswer = () => Object.assign(new Error('No answer from bWalletX. Open it, unlocked, with the account that is connected here, and approve.'), { code: 'NO_ANSWER' });
/** A request as it goes to the wallet. `by`: when it ends here without an answer. */
const request = (r: { id: string; action: string; params: unknown; forAccount?: string; by: number }): PairMessage => ({
  t: 'req',
  id: r.id,
  params: r.params,
  ...(r.forAccount ? { action: `${r.action}For`, forAccount: r.forAccount, until: Math.floor((r.by - LISTEN_MS) / 1000) } : { action: r.action }),
});

/** Storage that no other tab can see. */
const alone = new WeakSet<PairStorage>();
function memoryStorage(): PairStorage {
  const m = new Map<string, string>();
  const store: PairStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  alone.add(store);
  return store;
}

function defaultStorage(): PairStorage {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* blocked storage */
  }
  return memoryStorage();
}

function defaultSocket(): SocketFactory {
  return (url) => {
    if (typeof WebSocket === 'undefined') throw new Error('No WebSocket here. Pass options.socket.');
    return new WebSocket(url) as unknown as SocketLike;
  };
}

/** visibilitychange (to visible), pageshow, online, focus and hashchange: the moments a frozen tab is back. */
export function onPageWake(fn: () => void): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {};
  const vis = () => {
    if (document.visibilityState !== 'hidden') fn();
  };
  const evs = ['pageshow', 'online', 'focus', 'hashchange'] as const;
  document.addEventListener('visibilitychange', vis);
  for (const e of evs) window.addEventListener(e, fn);
  return () => {
    document.removeEventListener('visibilitychange', vis);
    for (const e of evs) window.removeEventListener(e, fn);
  };
}

const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
/** May it connect again now? A phone freezes a page that is out of sight; a computer's goes on, and may be waiting for an approval. */
const awake = () => visible() || !isTouchDevice();

/** When a connection from before may be dead although it says it's open: the page was asleep, or the network changed. */
let doubtAt = 0;
if (typeof document !== 'undefined' && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  let hiddenAt = 0;
  document.addEventListener?.('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else {
      if (hiddenAt && Date.now() - hiddenAt > ASLEEP_MS) doubtAt = Date.now();
      hiddenAt = 0;
    }
  });
  window.addEventListener('online', () => (doubtAt = Date.now()));
}

/**
 * Review 3 (22 Nov 2026): the wallet's return fragment (#bwx=ok&rid=…&wk=…&f=…) leaves the address bar as soon as this
 * module loads, synchronously, and again on every hashchange (this listener is added before any script that loads
 * after connect), so history sync, analytics or session replay never read it. It is kept here, in memory, for
 * resumeReturnedPairing and a waiting pairBwalletX. Load connect before third-party scripts.
 */
interface OnePage {
  /** The return, taken off the address. */
  hash: string;
  /** What came of it, once for each page load (resumeConnect). */
  back: Promise<ResumedPairing | null | 'unfinished'> | null;
  verified: Promise<unknown> | null;
  /** Goes up when somebody signs out: what was being finished for them isn't any more. */
  outs: number;
  /** Pairings this page itself waits for: their return, in this same tab, is theirs. */
  waiting: Set<string>;
  /** The pairing this page is connected with, in the browser's own storage: what a Disconnect here ends (leavePairing). */
  uses: { channel: string | null; wallet: PairedWallet | null; id?: string; at?: number };
  /** Told when another wallet is connected in another tab (onAnotherWallet). */
  others: Set<() => void>;
}
// One for the page, also when it holds two copies of this module (the CommonJS entries each carry their own).
const onePage = ((globalThis as unknown as Record<symbol, OnePage | undefined>)[Symbol.for('bwalletx.connect.return.v1')] ??= {
  hash: '',
  back: null,
  verified: null,
  outs: 0,
  waiting: new Set(),
  uses: { channel: null, wallet: null },
  others: new Set(),
});
const isReturnHash = (h: string) => /(^#|&)bwx=ok(&|$)/.test(h);
function stripReturnHash() {
  if (typeof location === 'undefined' || !isReturnHash(location.hash)) return;
  onePage.hash = location.hash;
  keepBundled(); // the hosted copy never saw this hash
  try {
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  } catch {
    /* no history API: the hash stays */
  }
}
stripReturnHash();
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('hashchange', stripReturnHash);
/** (0.9.0) bWalletX's return is waiting to be finished (resumeReturnedPairing). */
export const hasReturnFragment = () => !!onePage.hash;
const defaultHash = () => onePage.hash;
const defaultHref = () => (typeof location !== 'undefined' ? location.href : '');
const defaultReplace = (url: string) => {
  onePage.hash = ''; // taken
  try {
    if (typeof history !== 'undefined') history.replaceState(history.state, '', url);
  } catch {
    /* the hash stays: harmless */
  }
};
const withoutHash = (href: string) => href.split('#')[0];
/** origin + path: no query, no fragment. */
const pageOf = (href: string) => {
  try {
    const u = new URL(href);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
};

/** A return to `ret` is one the wallet will accept for `origin`: https, exactly that origin, no port or userinfo. */
export function isAllowedReturn(ret: string, origin: string): boolean {
  if (!ret || ret.length > RET_MAX_BYTES) return false;
  try {
    const o = new URL(origin);
    const r = new URL(ret);
    if (o.protocol !== 'https:' || r.protocol !== 'https:' || r.username || r.password || r.port || o.port) return false;
    return r.origin === o.origin; // exactly this origin (review 22 Nov 2026: no subdomains)
  } catch {
    return false;
  }
}

const isoExpiry = (x: number | string) => {
  try {
    const iso = new Date(typeof x === 'number' ? x : Date.parse(x)).toISOString();
    return LOGIN_EXPIRY_RE.test(iso) ? iso : null;
  } catch {
    return null;
  }
};

function readPending(store: PairStorage, rid: string): Promise<PendingReturn | null> {
  return Promise.resolve(store.getItem(RETURN_PREFIX + rid))
    .then((raw) => {
      if (!raw) return null;
      const p = JSON.parse(raw) as PendingReturn;
      return p && p.v === 1 && p.rid === rid ? p : null;
    })
    .catch(() => null);
}
const writePending = (store: PairStorage, p: PendingReturn) =>
  Promise.resolve(store.setItem(RETURN_PREFIX + p.rid, JSON.stringify(p))).catch(() => {});
/** Taken (by this tab or another) or expired: the entry holds the site's pairing key, so it goes (review 22 Nov). */
const dropPending = (store: PairStorage, rid: string) => Promise.resolve(store.removeItem(RETURN_PREFIX + rid)).catch(() => {});
/** Finished here, by the tab that started it: what the return needs to join it, and no keys. */
const markTaken = (store: PairStorage, p: PendingReturn) => writePending(store, { ...p, s: '', sc: '', taken: Date.now() });
/** Remove return entries older than their 10 minutes (and unreadable ones). Needs a store that lists its keys. */
export function pruneReturns(store: PairStorage | null | undefined, now = Date.now()) {
  const s = store as (PairStorage & { key?: (i: number) => string | null; length?: number }) | null | undefined;
  if (!s || typeof s.key !== 'function' || typeof s.length !== 'number') return;
  const keys: string[] = [];
  try {
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k?.startsWith(RETURN_PREFIX)) keys.push(k);
    }
    for (const k of keys) {
      let ok = false;
      try {
        const p = JSON.parse(String(s.getItem(k))) as Partial<PendingReturn>;
        ok = typeof p?.at === 'number' && now - p.at <= RETURN_TTL_MS && now >= p.at - 60_000 && !(p.taken && p.s);
      } catch {
        ok = false;
      }
      if (!ok) s.removeItem(k);
    }
  } catch {
    /* storage blocked */
  }
}

const viaOf = new Map<string, SameDevice>();
const waitingHere = onePage.waiting;
/** The person opened this wallet on this phone with this link (pairingModal): later requests know what to bring to the front. */
export function noteSameDevice(link: string, via: SameDevice) {
  let rid: string | null = null;
  try {
    rid = new URL(link).searchParams.get('rid');
  } catch {
    /* not a link of ours */
  }
  if (!rid) return;
  viaOf.set(rid, via);
  const store = defaultStorage();
  void readPending(store, rid).then((p) => (p && !p.taken && p.via !== via ? writePending(store, { ...p, via }) : undefined));
}

const CLAIM_RE = /^[A-Za-z0-9_-]{22,64}$/;

/** (0.9.2) The code bWalletX itself answers with when a pairing has ended; sites already handle it. */
const REPAIR_NEEDED = 'REPAIR_NEEDED';
/** The pairing service's close code when the same side connects again somewhere else. */
const REPLACED = 4001;
const PROBE_MS = 10_000;
/** The first connection of a pairing is tried this often before the person is told. */
const FIRST_TRIES = 3;
const store = (storage: PairStorage, key: string, p: StoredPairing) =>
  Promise.resolve()
    .then(() => storage.setItem(key, JSON.stringify(p)))
    .catch(() => {});
/** How long another tab's pending claim counts as in flight (its socket opens or fails well within this). */
const PENDING_MS = 30_000;

function parseStored(raw: string | null): StoredPairing | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<StoredPairing>;
    const n = (x: unknown) => Number.isInteger(x) && (x as number) >= 0;
    if (p.v !== 1) return null;
    if (typeof p.c !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(p.c)) return null;
    if (typeof p.r !== 'string' || !/^[a-z0-9.-]+(:\d+)?$/i.test(p.r)) return null;
    if (typeof p.s !== 'string' || !/^[0-9a-f]{64}$/i.test(p.s)) return null;
    if (typeof p.k !== 'string' || !/^0[23][0-9a-f]{64}$/i.test(p.k)) return null;
    if (!n(p.sent) || !n(p.lastSeen) || !n(p.pairedAt)) return null;
    if (p.sc !== undefined && (typeof p.sc !== 'string' || !CLAIM_RE.test(p.sc))) return null;
    // Review of #24 (finding 4): an unknown wallet claim version is ignored (treated as v1), not a reason to drop the
    // pairing; so is a malformed pending claim.
    if (p.wv !== undefined && p.wv !== 2) delete p.wv;
    if (p.fh !== undefined && !n(p.fh)) delete p.fh;
    if (p.fa !== undefined && (p.fa !== 1 || !p.fh)) delete p.fa;
    if (p.sn !== undefined && (typeof p.sn !== 'string' || !CLAIM_RE.test(p.sn))) delete p.sn;
    if (p.sa !== undefined && !n(p.sa)) delete p.sa;
    if (p.sd !== undefined && p.sd !== 'app' && p.sd !== 'web') delete p.sd;
    return p as StoredPairing;
  } catch {
    return null;
  }
}

/**
 * (0.9.2) A wallet `ready` with `wcv: 2` names its session claim's digest (`nc`). True only when that matches the claim
 * we derive ourselves from our pairing key and the wallet's. Only ever asked of a SEALED ready: the plaintext hello's
 * `wcv` is never trusted (anyone on the relay path could add it).
 */
async function readySaysV2(msg: PairMessage, mine: PrivateKey, walletKey: string, channel: string): Promise<boolean> {
  if (msg.t !== 'ready' || msg.wcv !== 2 || typeof msg.nc !== 'string') return false;
  try {
    return msg.nc === (await claimDigest(sessionWalletClaim(mine, walletKey, channel)));
  } catch {
    return false;
  }
}

/** Only ever asked of a SEALED ready. */
const checksAccount = (msg: Extract<PairMessage, { t: 'ready' }>, before = 0) => ({ fa: msg.forAccount === 1 ? (1 as const) : undefined, fh: Math.max(Date.now(), before + 1) });

/** The folded sign-in in a ready, checked against the nonce this page asked for. */
function foldedFrom(login: ReadyLogin | undefined, nonce: string | undefined): FoldedSignIn | undefined {
  if (!login || !nonce) return undefined;
  if (typeof login.k !== 'string' || !/^0[23][0-9a-f]{64}$/i.test(login.k)) return undefined;
  if (typeof login.sig !== 'string' || !/^[0-9a-f]{16,200}$/i.test(login.sig) || login.sig.length % 2) return undefined;
  return { identityKey: login.k.toLowerCase(), signature: Utils.toArray(login.sig, 'hex'), nonce };
}

/** What a site's verify route answered. ⚠ Some say no with `{ ok: false }` instead of an error: that is a no as well. */
export function accepted<T>(answer: T): T {
  const a = answer as { ok?: unknown; error?: unknown } | null | undefined;
  if (a && typeof a === 'object' && a.ok === false) throw Object.assign(new Error(typeof a.error === 'string' ? a.error : 'The site didn’t accept this sign-in.'), { status: 401 });
  return answer;
}

/** Did this identity key sign our own nonce for this page? Only then is it taken for the wallet's without asking again. */
async function provesKey(f: FoldedSignIn, origin: string, expires: string): Promise<boolean> {
  try {
    const { valid } = await new ProtoWallet('anyone').verifySignature({
      protocolID: [2, 'bwallet sign in'],
      keyID: f.nonce,
      counterparty: f.identityKey,
      data: Utils.toArray(loginMessageFor(origin, f.nonce, expires), 'utf8'),
      signature: f.signature,
    });
    return !!valid;
  } catch {
    return false;
  }
}

/**
 * Calls that may be asked again with the same id after a reconnect: reads only (review 4, 22 Nov 2026: not even the
 * sign-in signature, which shows a sheet). Everything else is sent once; an unsent call goes out once when the link is
 * back.
 */
const READ_ONLY = new Set([
  'getPublicKey',
  'isAuthenticated',
  'waitForAuthentication',
  'getNetwork',
  'getVersion',
  'getHeight',
  'getHeaderForHeight',
  'listOutputs',
  'listActions',
  'listCertificates',
  'verifySignature',
  'verifyHmac',
  'discoverByIdentityKey',
  'discoverByAttributes',
]);
export function safeToResend(action: string, _params?: unknown): boolean {
  return READ_ONLY.has(action);
}

type Waiting = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  action: string;
  params: unknown;
  /** It reached a socket at least once. An unsent call is sent once when the link is back, spends included. */
  sent: boolean;
  /** Another tab has it, and hasn't said yet what became of it. */
  handed?: boolean;
  /** When it ends here without an answer. */
  by: number;
  /** A payment: the account that was confirmed for it, until when that counts, and on which connection keys. */
  confirmed?: { as: string; until: number; sealer: Sealer };
  /** The wallet itself checks that this account pays, so it wasn't asked first. */
  forAccount?: string;
  /** The question which account is open, and when it first went. ⚠ Its answer never changes who this page is connected as. */
  check?: Asked & { gone?: boolean };
  /** Asked by somebody who is connecting again (`connectingAgain`). */
  grant?: Grant;
};
/** One connect may take another account than the one that was known: whom the page was connected as when it began. */
interface Grant {
  noted: string | null | undefined;
  until: number;
}
/** Nobody has sent it, and nobody is about to. */
const untouched = (w: Waiting) => !w.sent && !w.handed;
/** It may have happened, and it isn't something that can be asked again: never said to have failed, and never sent twice. */
const mayHaveActed = (w: Waiting) => !untouched(w) && !safeToResend(w.action, w.params);

/** A request sent for another tab. */
type Guest = { action: string; params: unknown; until: number };
interface LinkExtras {
  openPrompt?: OpenPrompt;
  identityKey?: string;
}

class Link {
  private ws: SocketLike | null = null;
  private opening: Promise<void> | null = null;
  private waiting = new Map<string, Waiting>();
  private forgotten = false;
  /** `forget()` was called: nothing new is started. */
  private leaving = false;
  private tabs!: Tabs;
  private signedIn: FoldedSignIn | undefined;
  private guests = new Map<string, Guest>();
  /** Tries to connect since something last came of it. */
  private tries = 0;
  private openedAt = 0;
  /** When each message of the last minute went or came. */
  private traffic: number[] = [];
  /**
   * (0.9.2) Set when the relay answered and refused every claim we hold (REPAIR_NEEDED). Calls then fail at once, with
   * no sockets and no probe, until the stored claims change (another tab rotated or re-paired) or a socket opens.
   */
  private ended: { err: Error; sc?: string; sn?: string } | null = null;
  /** (0.9.2) The pending claim this Link wrote itself (any other stored one came from another tab). */
  private mine: string | null = null;
  private lastResend = 0;
  private joinTimer: ReturnType<typeof setTimeout> | undefined;
  private reopenTimer: ReturnType<typeof setTimeout> | undefined;
  private unwake: () => void;

  constructor(
    private p: StoredPairing,
    private sealer: Sealer,
    private storage: PairStorage,
    private key: string,
    private socket: SocketFactory,
    private timeoutMs: number,
    wake: (fn: () => void) => () => void,
    private extras: LinkExtras = {},
  ) {
    // iOS froze this tab while the user was in bWalletX and killed its socket: reopen it when the page is back, if a
    // call is still waiting for its answer (the wallet answers again, or the relay held the answer).
    this.unwake = wake(() => {
      if (!this.waiting.size) return;
      if (this.ws && this.openedAt < doubtAt) this.letGo();
      this.tries = 0;
      this.revive();
    });
    this.use(sealer);
  }

  /** Numbers and tabs, for the pairing in `p`. */
  private use(sealer: Sealer) {
    this.sealer = sealer;
    this.tabs = new Tabs(alone.has(this.storage) ? null : this.p.c, {
      connected: () => this.isOpen() || !!this.opening,
      ready: async () => {
        if (!this.isOpen()) await this.opening?.catch(() => {});
        return this.isOpen();
      },
      send: (r) => this.sendFor(r),
      answered: (msg) => this.settle(msg),
      free: () => {
        // Not all at once: the first to connect says so to the others.
        if (this.waiting.size && awake()) this.later(Math.random() * 200);
      },
      gone: () => {
        // This tab may be the one that is connected: then it is the one that can tell the wallet.
        void this.forget();
      },
    });
    // Another tab of this site may use the same stored pairing: its numbers and ours are one row, or the wallet would
    // take the lower ones for messages it had before.
    sealer.shared = {
      last: () => {
        const saved = this.readStored();
        return saved instanceof Promise ? saved.then((p) => p?.sent ?? 0) : (saved?.sent ?? 0);
      },
      took: () => this.persist(),
    };
  }

  private isOpen = () => !!this.ws && this.ws.readyState === OPEN;

  /** Take over a socket that is already open (the one pairing used). */
  adopt(ws: SocketLike) {
    this.ws = ws;
    this.wire(ws);
  }

  private wire(ws: SocketLike) {
    this.lastResend = 0; // counted for each socket: what couldn't go on the last one goes on this one
    this.openedAt = Date.now();
    ws.onmessage = inOrder((ev: { data: unknown }) => this.onFrame(String(ev.data)));
    ws.onerror = null;
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.listen();
      const replaced = (ev as { code?: number } | undefined)?.code === REPLACED;
      if (!replaced) this.tabs.free();
      // Not an error (0.9.0): on a phone this is the tab going to sleep. Calls keep waiting (each has its timeout);
      // the socket is reopened now if the page is showing, else when it is back. When another tab took over, it isn't
      // taken back: `revive` asks that tab.
      if (this.waiting.size && awake()) this.later();
    };
    this.listen();
  }

  /** Hear the other tabs while there is something to say to them, or to hear. */
  private listen() {
    this.tabs.listen(!this.forgotten && (this.isOpen() || this.waiting.size > 0));
  }

  /** Close the connection without waiting to be told that it's closed. */
  private letGo() {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onclose = null;
    ws.onmessage = null;
    try {
      ws.close();
    } catch {
      /* closed */
    }
  }

  private later(ms = reopenIn(this.tries++)) {
    clearTimeout(this.reopenTimer);
    this.reopenTimer = setTimeout(() => this.revive(), ms);
  }

  /** Calls wait, and this tab isn't connected: through the tab that is, else connect. */
  private revive() {
    if (this.forgotten || !this.waiting.size) return;
    const st = this.ws?.readyState;
    if (st === OPEN || st === CONNECTING) return;
    clearTimeout(this.reopenTimer);
    void (async () => {
      await this.takeNewer().catch((e: Error) => {
        // Nothing new goes out from here. What may have happened already still gets its answer, on the pairing it went on.
        for (const [id, w] of [...this.waiting]) if (!mayHaveActed(w)) this.fail(id, w, e);
      });
      if (!this.waiting.size) return this.listen();
      if (this.tabs.usable && (await this.tabs.another())) {
        // It has the connection: what was asked is answered there, and handed over. Never taken from it.
        this.tabs.want([...this.waiting].filter(([, w]) => w.sent).map(([id]) => id));
        await Promise.all([...this.waiting].filter(([, w]) => untouched(w)).map(([id, w]) => this.throughOther(id, w)));
        this.later(OTHER_TAB_MS);
        return;
      }
      if (this.forgotten || !this.waiting.size || this.isOpen()) return;
      await this.ensure();
      await this.sendUnsent();
    })().catch(() => {
      if (this.waiting.size && awake()) this.later();
    });
  }

  /** Another tab sends it. True when this tab needn't: it was sent, or that tab will take it in a moment. */
  private async throughOther(id: string, w: Waiting): Promise<boolean> {
    if (!untouched(w)) return true;
    if (this.dropLate(id, w)) return true;
    w.handed = true;
    this.goes(w);
    const how = await this.tabs.hand({ id, action: w.action, params: w.params, forAccount: w.forAccount, by: w.by });
    w.handed = false;
    // 'unknown': it may have gone. A read is simply asked again.
    if (how === 'sent' || (how === 'unknown' && !safeToResend(w.action, w.params))) w.sent = true;
    if (how === 'busy' && w.forAccount) this.takeFlag(await this.readStored());
    this.dropLate(id, w);
    return how !== 'no';
  }

  /** For another tab. ⚠ With its id, so that the wallet runs it once whoever sends it. */
  private async sendFor(r: Handed): Promise<'sent' | 'busy'> {
    const known = this.guests.get(r.id);
    if (known) return 'sent';
    if (!this.isOpen()) return 'busy';
    if (!(await this.room(() => Date.now() > r.until))) return 'busy';
    const sealer = this.sealer;
    await sealer.send(request(r), (frame) => {
      if (this.sealer !== sealer) throw new Error('Another pairing now');
      if (r.forAccount && Date.now() >= r.by - LISTEN_MS) throw new Error('Too late');
      if (r.forAccount && !this.p.fa) throw new Error('This wallet doesn’t check the account'); // the tab that asked finds that out
      if (Date.now() > r.until) throw new Error('Too late');
      if (!this.isOpen()) throw new Error('Not connected to the bWalletX pairing service');
      this.guests.set(r.id, { action: r.action, params: r.params, until: r.by });
      this.ws!.send(JSON.stringify(frame));
    });
    return 'sent';
  }

  /**
   * Wait until another message may go: see PER_MINUTE. A call that waits here hasn't been sent, so nothing about it is in
   * doubt. False: it was given up meanwhile.
   */
  private async room(over: () => boolean | undefined): Promise<boolean> {
    for (;;) {
      if (over()) return false;
      const now = Date.now();
      this.traffic = this.traffic.filter((t) => now - t < 60_000);
      if (this.traffic.length < PER_MINUTE) {
        this.traffic.push(now, now);
        return true;
      }
      await new Promise((r) => setTimeout(r, Math.min(1000, this.traffic[0]! + 60_000 - now + 5)));
    }
  }

  /** ⚠ Never a lower number than the one that is stored: another tab may have gone further. */
  private persist() {
    const write = (saved: StoredPairing | null) => {
      if (this.forgotten) return;
      const { sent, lastSeen } = this.sealer.counters;
      this.takeFlag(saved);
      this.p = { ...this.p, sent: Math.max(sent, saved?.sent ?? 0), lastSeen: Math.max(lastSeen, saved?.lastSeen ?? 0), ...((this.p.id ?? saved?.id) && { id: this.p.id ?? saved?.id }) };
      // It was stored before this existed. So another one is there now, or it was removed (signed out): neither is undone.
      if (!saved) return;
      const { fh } = this.p;
      try {
        // ⚠ A storage that takes its time: a `ready` heard since may be stored already, and this put the one before it back.
        const stored = () => (this.p.fh !== fh ? this.persist() : undefined);
        void Promise.resolve(this.storage.setItem(this.key, JSON.stringify(this.p))).then(stored).catch(() => {});
      } catch {
        /* full, or not allowed: this page goes on with what it has in memory */
      }
    };
    if (this.forgotten) return;
    const saved = this.readStored();
    if (saved instanceof Promise) void saved.then(write);
    else write(saved);
  }

  /** An answer to a call of this tab. ⚠ The wallet answers whichever tab is connected: one for another tab is passed on (`tabs`). */
  private settle(msg: Answer): boolean {
    const w = this.waiting.get(msg.id);
    if (!w) return false;
    clearTimeout(w.timer);
    this.waiting.delete(msg.id);
    this.tries = 0;
    if (msg.error) {
      const { code, message, class: kind } = msg.error;
      // ⚠ ANOTHER_WALLET here is about the account that is open. The pairing is as good as before.
      const sent = isSpend(w.action) ? (saysSent(msg.error) ?? (REFUSED.has(code) ? false : undefined)) : undefined;
      if (w.forAccount && code === UNSUPPORTED && !sent) w.reject(new Unknown());
      else w.reject(Object.assign(new Error(message), { code, ...(typeof kind === 'string' && { class: kind }), ...(sent !== undefined && { maybeSent: sent }) }));
    } else {
      const asked = w.params as { identityKey?: unknown } | null;
      // ⚠ Only while nobody is known. After that only a sign-in that was checked, or connecting again, changes who it is:
      // the site may ask for the key at any time, and would pay from whichever account is open then.
      if (!w.check && w.action === 'getPublicKey' && asked?.identityKey === true && (!this.p.id || (w.grant && w.grant === this.grant && w.grant.noted === this.noted())))
        this.knownAs((msg.result as { publicKey?: unknown } | null)?.publicKey);
      w.resolve(msg.result);
    }
    return true;
  }

  /** This call ends with this. ⚠ One that may have happened says that instead. */
  private fail(id: string, w: Waiting, e: Error) {
    clearTimeout(w.timer);
    this.waiting.delete(id);
    w.reject(mayHaveActed(w) ? maybeSent(e.message) : e instanceof Unconfirmed ? e : notSent(w.action, e));
  }
  /** The question about the account goes now. The first time counts: the wallet may answer that one. */
  private goes(w: Waiting) {
    if (w.check && !w.check.gone) Object.assign(w.check, { at: Date.now(), gone: true });
  }
  /** A payment that hasn't gone, and whose account was confirmed too long ago, or on another pairing: not like this. */
  private dropLate(id: string, w: Waiting): boolean {
    const c = w.confirmed;
    if (!c || !untouched(w) || this.waiting.get(id) !== w) return false;
    if (w.forAccount && Date.now() >= w.by - LISTEN_MS) {
      this.fail(id, w, noAnswer()); // its time is up, and it never went
      return true;
    }
    try {
      stillAs(c.as, this.expects);
    } catch (e) {
      this.fail(id, w, e as Error);
      return true;
    }
    if (Date.now() < c.until && c.sealer === this.sealer && (!w.forAccount || this.p.fa)) return false;
    this.fail(id, w, new Unconfirmed());
    return true;
  }
  private failAll(e: Error) {
    for (const [id, w] of [...this.waiting]) this.fail(id, w, e);
  }

  /** Whose wallet this pairing is with. Kept with it, so that another tab knows as well. */
  knownAs(id: unknown) {
    if (typeof id !== 'string' || !/^0[23][0-9a-f]{64}$/i.test(id)) return;
    this.grant = null; // whoever was connecting: it is known now
    if (this.p.id === id.toLowerCase()) return;
    this.p = { ...this.p, id: id.toLowerCase() };
    this.persist();
    this.usedHere();
  }
  /** What a Disconnect on this page ends, and what another tab's pairing is compared with. */
  private usedHere() {
    if (this.handle && onePage.uses.wallet === this.handle) onePage.uses = { channel: this.p.c, wallet: this.handle, id: this.p.id, at: this.p.pairedAt };
  }
  /** What a sealed `ready` says about whether the wallet checks the account. */
  hears(msg: Extract<PairMessage, { t: 'ready' }>) {
    this.p = { ...this.p, ...checksAccount(msg, this.p.fh) };
    this.persist();
  }
  /** The same, from the storage. ⚠ Only from a `ready` after the one this tab knows; when that can't be told, it doesn't. */
  private takeFlag(saved: StoredPairing | null) {
    if (!saved) return;
    const [theirs, mine] = [saved.fh ?? 0, this.p.fh ?? 0];
    if (theirs > mine) this.p = { ...this.p, fa: saved.fa, fh: saved.fh };
    else if (theirs === mine && saved.fa !== this.p.fa) this.p = { ...this.p, fa: undefined };
  }
  private handle: PairedWallet | null = null;
  /** Another account was open when it was last asked: what came with Connect isn't what the wallet would say now. */
  private moved = false;
  private fromConnect = () => this.signedIn?.identityKey ?? this.extras.identityKey;
  /** Who this page is connected as. */
  private expects = (): string | null | undefined => {
    const noted = this.noted();
    return noted !== undefined ? noted : (this.p.id ?? this.fromConnect());
  };
  private noted = () => (this.handle ? notedAccount(this.handle) : undefined);
  /**
   * The person is connecting again with this pairing: the next question who it is, asked soon, takes whichever account is
   * open. That one only: when it fails, or somebody is known in another way first, there is nothing left of this.
   */
  private grant: Grant | null = null;
  connecting() {
    this.grant = { noted: this.noted(), until: Date.now() + CONFIRMED_MS };
  }

  private async ensure() {
    if (this.forgotten || this.leaving) throw removed();
    if (this.ws && this.ws.readyState === OPEN) return;
    if (this.ended) {
      const saved = await this.readStored();
      if (!saved || (saved.sc === this.ended.sc && saved.sn === this.ended.sn)) throw this.ended.err;
      this.ended = null; // the stored claims changed since: worth one more try
    }
    this.opening ??= this.reopen().finally(() => (this.opening = null));
    await this.opening;
  }

  /**
   * The stored record, if it is still this pairing (same channel and keys). Read synchronously when the storage is
   * (localStorage), so a read followed by persist() has no await between them.
   */
  private readStored(): StoredPairing | null | Promise<StoredPairing | null> {
    const p = this.readAny();
    const mine = (x: StoredPairing | null) => (x && this.isMine(x) ? x : null);
    return p instanceof Promise ? p.then(mine) : mine(p);
  }

  private isMine = (p: StoredPairing) => p.c === this.p.c && p.s === this.p.s && p.k === this.p.k;

  /**
   * Another tab paired again, so this one's pairing is an old one. The newer one is taken up when it is with the same wallet.
   * ⚠ Another wallet, or one that isn't known to be the same: never. The person sees one account here, and would pay from
   * another. Then this throws ANOTHER_WALLET, and the page is told. ⚠ Nor while something that can't be asked twice waits
   * for its answer: that comes on the old one.
   */
  private async takeNewer(): Promise<void> {
    const p = await this.readAny();
    if (!p || this.isMine(p) || p.pairedAt < this.p.pairedAt || this.forgotten) return;
    if (!this.p.id || p.id !== this.p.id) {
      if (this.handle && onePage.uses.wallet === this.handle) tellOthers();
      throw anotherWallet();
    }
    const waits = () =>
      [...this.waiting.values()].some(mayHaveActed) || [...this.guests.values()].some((g) => Date.now() < g.until && !safeToResend(g.action, g.params));
    if (waits()) return;
    const { key } = await deriveSession(PrivateKey.fromHex(p.s), p.k, p.c);
    await this.opening?.catch(() => {}); // a connection of the old one that is on its way would land on the new one
    // ⚠ Asked again, and nothing waits between here and the end: something may have gone out meanwhile.
    if (this.forgotten || this.opening || p.pairedAt < this.p.pairedAt || waits()) return;
    this.letGo();
    this.tabs.listen(false);
    const sealer = new Sealer(key, 'site');
    sealer.restore(p);
    Object.assign(this, { p, ended: null, mine: null, traffic: [], lastResend: 0, tries: 0 });
    this.signedIn = undefined;
    this.guests.clear();
    for (const w of this.waiting.values()) if (safeToResend(w.action, w.params)) w.sent = false; // asked again on the new one
    this.use(sealer);
    this.usedHere();
    this.listen();
  }

  /** The stored record, whichever pairing it is. */
  private readAny(): StoredPairing | null | Promise<StoredPairing | null> {
    try {
      const r = this.storage.getItem(this.key);
      if (r && typeof (r as Promise<string | null>).then === 'function') return Promise.resolve(r).then(parseStored, () => null);
      return parseStored(r as string | null);
    } catch {
      return null;
    }
  }

  /** Take the stored claims (another tab may have rotated them, or learned wv). True when sc or sn changed. */
  private adoptClaims(saved: StoredPairing | null): boolean {
    if (!saved) return false;
    this.takeFlag(saved);
    const changed = (!!saved.sc && saved.sc !== this.p.sc) || saved.sn !== this.p.sn;
    const { sn: _sn, sa: _sa, ...mine } = this.p;
    this.p = {
      ...mine,
      sc: saved.sc ?? this.p.sc,
      ...(saved.sn && { sn: saved.sn, ...(saved.sa !== undefined && { sa: saved.sa }) }),
      ...((saved.wv === 2 || this.p.wv === 2) && { wv: 2 as const }),
    };
    return changed;
  }

  private async reopen() {
    // Another tab of this origin may have rotated the site claim (or learned wv) since we loaded: start from the stored
    // claims, so we neither present a stale claim nor write one back over the new one.
    const saved = await this.readStored();
    this.adoptClaims(saved);
    if (saved) this.sealer.restore(saved);
    if (this.forgotten) throw removed();
    // Pairings stored before site claims get one now; the relay binds it on this connect.
    if (!this.p.sc) {
      this.p = { ...this.p, sc: newClaim() };
      this.persist();
    }
    const key = PrivateKey.fromHex(this.p.s);
    // Wallet claim v2 (0.9.2): always name the session claim's digest. On a live channel already bound to it the relay
    // changes nothing; a channel it lost (31-day idle drop, lost state file) is re-created bound to it, so only the
    // paired phone gets the wallet role. After the relay's legacy cutoff (30 Nov 2026) a channel can't be re-created
    // without `wc` at all.
    // A v1 pairing (stored before 0.9.2, or the wallet never named its session claim) opens WITHOUT `wc`: the QR-bound
    // claim's digest must never reach a live channel, or the relay would re-bind a session-bound wallet role back to it
    // and anyone who saw the QR could then evict the phone.
    const v2 = () => this.p.wv === 2;
    const scWc = async () => (v2() ? claimDigest(sessionWalletClaim(key, this.p.k, this.p.c)) : undefined);
    const tried = new Set<string>();
    let othersInFlight = false;
    const attempt = async (claim: string, withWc?: string) => {
      if (this.forgotten) throw removed();
      tried.add(claim);
      try {
        await this.openSite(claim, withWc, () => this.useClaim(claim));
        return true;
      } catch {
        if (this.forgotten) throw removed();
        return false;
      }
    };
    /** Claims another tab stored that this reopen hasn't tried yet: sc (with its wc), then the pending one (never wc). */
    const tryAdopted = async () => {
      if (this.p.sc && !tried.has(this.p.sc) && (await attempt(this.p.sc, await scWc()))) return true;
      return !!this.p.sn && !tried.has(this.p.sn) && (await attempt(this.p.sn));
    };
    // v1 only: re-create the channel bound to the QR claim, the only wallet claim a v1 pairing knows, under a FRESH site
    // claim. That is safe on a channel that still exists, because of two relay checks (relay.mjs claimOk and attach):
    //  - claimOk refuses a claim the channel doesn't hold when its site claim is held, before `wc` is looked at;
    //  - even where it admits one (a channel opened without a site claim), `wc` moves the wallet binding only for
    //    `siteProven`: the channel's siteBinds AND a site claim the relay ALREADY held, never one pinned by this socket.
    // So the QR digest can only ever open a channel the relay no longer has. The claim is saved as pending (`sn`) BEFORE
    // the socket opens (review of #24, finding 1): the relay pins it at the upgrade, and a page that dies before onopen
    // must still be able to come back with it.
    const fresh = async () => {
      // Compare-and-set (re-check of #24): if another tab stored a different claim or its own pending claim, use those
      // rather than writing ours over them. With localStorage (synchronous) nothing runs between this read and the
      // write below; an asynchronous storage can't promise that.
      const peek = this.readStored();
      const saved = peek instanceof Promise ? await peek : peek;
      if (this.adoptClaims(saved)) return tryAdopted();
      // A pending claim we didn't write is another tab's rotation: while it may still be in flight, don't race it.
      const age = Date.now() - (this.p.sa ?? 0); // a time in the future (clock change, bad data) is not in flight
      if (this.p.sn && this.p.sn !== this.mine && age >= 0 && age < PENDING_MS) {
        othersInFlight = true;
        return false;
      }
      const sn = newClaim();
      this.mine = sn;
      this.p = { ...this.p, sn, sa: Date.now() };
      this.persist();
      const qr = await claimDigest(await walletClaimFor(this.p.c, key.toPublicKey().toString()));
      return attempt(sn, qr);
    };

    if (await attempt(this.p.sc!, await scWc())) return;
    const pending = this.p.sn;
    // A pending claim from a retry whose socket we never saw open: the relay may hold it. Never with `wc`.
    if (pending && (await attempt(pending))) return;
    // No pending claim to lose, so a new one can't strand one the relay pinned.
    if (!v2() && !pending && (await fresh())) return;
    // Everything was refused, or the relay can't be reached: a browser can't tell which (both are a 1006 close). Only a
    // relay that answers makes a refusal mean anything; until then the calls wait and the socket is retried as before.
    if (!(await this.relayAnswers())) throw new Error('Could not reach the bWalletX pairing service');
    if (await attempt(this.p.sc!, await scWc())) return; // the first refusal may have been a blip
    if (this.p.sn && (await attempt(this.p.sn))) return;
    // Kept (re-check of #24, finding 4 asked): the pending claim was just refused by a relay that answers, so it holds
    // nothing, and without this a channel that is still missing could never be re-created once a pending claim exists
    // (a page that died before its retry reached the relay, or a blip on that retry): the first branch above skips
    // fresh() whenever a pending claim exists. The only way to strand a pinned claim here is a second blip on the
    // pending attempt right after the relay answered; that ends in REPAIR_NEEDED, not a hijack.
    if (!v2() && (await fresh())) return;
    // Before the verdict: another tab may have rotated the claim while we tried (re-check of #24).
    if (this.adoptClaims(await this.readStored()) && (await tryAdopted())) return;
    // Another tab's rotation may still land: not a verdict yet. The calls wait and the socket is retried shortly.
    if (othersInFlight) throw new Error('Could not reach the bWalletX pairing service');
    // The relay answers and refuses every claim we have: the channel is someone else's now. Say so (the same code
    // bWalletX answers with when a pairing has ended), instead of "Could not reach…" on every retry for ever.
    const err = Object.assign(new Error('This pairing has ended. Pair with bWalletX again.'), { code: REPAIR_NEEDED });
    this.ended = { err, sc: this.p.sc, sn: this.p.sn };
    this.failAll(err);
    throw err;
  }

  /** The claim a socket just opened with is ours from now on; a pending one is no longer needed. */
  private useClaim(claim: string) {
    this.ended = null;
    this.mine = null;
    if (this.p.sc === claim && this.p.sn === undefined) return;
    const { sn: _sn, sa: _sa, ...rest } = this.p;
    this.p = { ...rest, sc: claim };
    this.persist();
  }

  /**
   * Does the relay answer at all? Opens a site socket on a new, random channel (it is never used, and the relay drops
   * it within minutes) and closes it. Only asked after every claim was refused. A socket, not an HTTPS request: a network that blocks WebSocket
   * upgrades (some proxies, antivirus) but lets HTTPS through must not look like a relay that refuses us.
   */
  private async relayAnswers(): Promise<boolean> {
    const e = Math.floor(Date.now() / 1000) + QR_LIFETIME_S - 10;
    const url = relaySocketUrl(this.p.r, newChannel(), 'site', e, newClaim(), await claimDigest(newClaim()));
    return new Promise<boolean>((resolve) => {
      let ws: SocketLike;
      const done = (ok: boolean) => {
        clearTimeout(timer);
        ws.onopen = ws.onerror = ws.onclose = null;
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        resolve(ok);
      };
      try {
        ws = this.socket(url);
      } catch {
        return resolve(false);
      }
      const timer = setTimeout(() => done(false), PROBE_MS);
      ws.onopen = () => done(true);
      ws.onerror = () => done(false);
      ws.onclose = () => done(false);
    });
  }

  private openSite(sc: string, wc?: string, onOpen?: () => void) {
    // A fresh expiry lets the relay recreate the channel if it was dropped; the wallet rejoins on its own.
    const e = Math.floor(Date.now() / 1000) + QR_LIFETIME_S - 10;
    const ws = this.socket(relaySocketUrl(this.p.r, this.p.c, 'site', e, sc, wc));
    return new Promise<void>((resolve, reject) => {
      const no = () => {
        clearTimeout(timer);
        reject(new Error('Could not reach the bWalletX pairing service'));
      };
      const timer = setTimeout(() => {
        ws.onopen = ws.onerror = ws.onclose = null;
        ws.close();
        no();
      }, OPEN_MS);
      ws.onopen = () => {
        clearTimeout(timer);
        onOpen?.();
        this.ws = ws;
        this.wire(ws);
        resolve();
      };
      ws.onerror = no;
      ws.onclose = no;
    });
  }

  private async onFrame(raw: string) {
    let f: unknown;
    try {
      f = JSON.parse(raw);
    } catch {
      return;
    }
    const t = (f as { t?: string; error?: string }).t;
    if (t === 'relay') {
      const rf = f as { error?: string; peer?: string; role?: string };
      if (rf.error === 'rate limited' || rf.error === 'queue full') return this.notTaken(rf.error);
      if (rf.error) return this.failAll(new Error(`bWalletX pairing service: ${rf.error}`));
      // The phone is back. bWalletX follows with a ready; a build that doesn't still gets the resend, once.
      if (rf.peer === 'joined' && rf.role === 'wallet') {
        clearTimeout(this.joinTimer);
        this.joinTimer = setTimeout(() => void this.resend(), RESEND_DEDUPE_MS);
      }
      return;
    }
    const msg = isSealed(f) ? await this.sealer.open(f) : null;
    if (msg?.t !== 'res') this.traffic.push(Date.now()); // an answer was counted with its request
    if (!msg) return;
    this.persist();
    if (msg.t === 'res') {
      if (this.settle(msg)) return;
      this.guests.delete(msg.id);
      this.tabs.pass(msg);
    } else if (msg.t === 'ready') {
      this.hears(msg); // ⚠ first of all: what waits goes out below
      // Said at pairing and again whenever either side rejoins: ask again for anything unanswered, with the SAME ids
      // (bWalletX answers a repeated id from its stored answer; it never runs a request twice).
      clearTimeout(this.joinTimer);
      void this.resend();
      // (0.9.2) A v1 pairing upgrades here: the wallet's sealed ready names its session claim (bWalletX 5.2.61+ does on
      // every rejoin). From now on every reconnect sends its digest as `wc`, which also re-binds the wallet role to it
      // on a channel still bound to the QR claim (the relay accepts that from the site claim that opened the channel).
      if (this.p.wv !== 2 && (await readySaysV2(msg, PrivateKey.fromHex(this.p.s), this.p.k, this.p.c)) && !this.forgotten) {
        this.p = { ...this.p, wv: 2 };
        this.persist();
      }
    } else if (msg.t === 'close') {
      this.drop();
      this.tabs.gone();
      this.failAll(new Error('bWalletX disconnected this site. Pair again.'));
    }
  }

  /**
   * The pairing service dropped a message of ours and doesn't say which. ⚠ No call fails for it: one the person is just
   * approving would be lost. A read is asked again, once there is room; anything else waits for its answer, since it may
   * have got there.
   */
  private notTaken(why: string) {
    if (why === 'rate limited') this.traffic = Array.from({ length: PER_MINUTE }, () => Date.now());
    for (const w of this.waiting.values()) if (w.sent && safeToResend(w.action, w.params)) w.sent = false;
    // With a full queue the wallet is away: its next `ready` asks again.
    if (why === 'rate limited') void this.sendUnsent();
  }

  private async sendUnsent() {
    for (const [id, w] of [...this.waiting]) if (untouched(w)) await this.post(id, w).catch(() => {});
  }

  private async resend() {
    if (Date.now() - this.lastResend < RESEND_DEDUPE_MS) return;
    this.lastResend = Date.now();
    for (const [id, w] of this.waiting) {
      // Review 22 Nov 2026: only reads are asked again (review 4: not the sign-in either). A spend (or anything that acts) is never
      // re-sent: bWalletX's record of answered ids is in memory, so after iOS kills it a re-sent createAction would
      // show a second payment sheet. It keeps waiting for its own answer, and times out as "maybe sent".
      if (w.handed || (w.sent && !safeToResend(w.action, w.params))) continue;
      if (!this.isOpen()) return;
      await this.post(id, w, w.sent).catch(() => {}); // it keeps waiting, and the next one still goes
    }
    for (const [id, g] of this.guests) {
      if (Date.now() > g.until) this.guests.delete(id);
      else if (safeToResend(g.action, g.params) && this.isOpen() && (await this.room(() => !this.isOpen())))
        await this.sealer.send({ t: 'req', id, action: g.action, params: g.params }, (f) => this.isOpen() && this.ws!.send(JSON.stringify(f))).catch(() => {});
    }
  }

  /**
   * Send one request, in its turn. Everything is asked again when its turn has come: by then the call may have been
   * answered or given up (it was told that nothing was sent), or `resend` may have sent it already.
   */
  private async post(id: string, w: Waiting, again = false): Promise<void> {
    const over = () => this.waiting.get(id) !== w || w.handed || (w.sent && !again);
    if (!(await this.room(over))) return;
    const sealer = this.sealer;
    return sealer.send(request({ ...w, id }), (frame) => {
      if (over() || this.dropLate(id, w)) return;
      if (this.sealer !== sealer) throw new Error('Another pairing now'); // sealed for the old one: it goes again
      const ws = this.ws;
      if (!ws || ws.readyState !== OPEN) throw new Error('Not connected to the bWalletX pairing service');
      this.goes(w);
      ws.send(JSON.stringify(frame));
      w.sent = true;
    });
  }

  async call(action: string, params: unknown): Promise<unknown> {
    try {
      JSON.stringify(params);
    } catch {
      const e = Object.assign(new Error('These parameters can’t be sent to bWalletX: they can’t be turned into text.'), { code: 'BAD_PARAMS' });
      throw notSent(action, e);
    }
    const g = this.grant;
    const grant = g && action === 'getPublicKey' && (params as { identityKey?: unknown }).identityKey === true && g.until ? g : undefined;
    if (grant) {
      if (Date.now() > grant.until) this.grant = null;
      grant.until = 0; // used: the next one doesn't get it
    }
    const result = isSpend(action) ? this.spend(action, params) : this.start(action, params, { grant });
    // One for the whole call, also when the account is asked for first.
    if (this.p.sd) promptWhile(result, this.p.sd, action, this.extras.openPrompt);
    return result;
  }

  /**
   * A wallet that checks the account itself gets it with the payment. With any other a payment goes out only right after it
   * said that the account this page is connected as is open. When it couldn't go at once, that is asked again first. ⚠ Asked of the wallet itself, never answered from what this page remembers.
   */
  private async spend(action: string, params: unknown): Promise<unknown> {
    // A pairing from before this was kept (`sd`) counts as this phone's own on a phone.
    const counts = this.p.sd || isTouchDevice() ? CONFIRMED_SAME_PHONE_MS : CONFIRMED_MS;
    const expected = this.expects(); // ⚠ once: whoever is connected when it starts pays, or nobody
    for (let n = 0; n < ASK_TIMES; n++) {
      // The pairing is gone, which `start` says; or the page never learned who it is with: nothing to compare.
      if (this.forgotten || this.leaving || expected === undefined) return this.start(action, params);
      if (n && expected !== null) stillAs(expected, this.expects);
      this.takeFlag(await this.readStored());
      const forAccount = this.p.fa && expected && /^0[23][0-9a-f]{64}$/.test(expected) ? expected : undefined;
      let at = Infinity; // it is checked when it gets there
      try {
        if (!forAccount) at = await askAccount((check) => this.start('getPublicKey', { identityKey: true }, { check }) as Promise<{ publicKey: string }>, expected, this.expects, this.timeoutMs + 1000, counts);
        this.moved = false;
      } catch (e) {
        if (isAnother(e)) this.moved = true;
        throw e;
      }
      try {
        return await this.start(action, params, { confirmed: { as: expected!, until: at + counts, sealer: this.sealer }, forAccount });
      } catch (e) {
        if (isAnother(e)) this.moved = true;
        // An older wallet has the pairing now. It refused, so nothing was sent: it is asked first, and gets the ordinary one.
        if (e instanceof Unknown) this.hears({ t: 'ready' });
        else if (!(e instanceof Unconfirmed)) throw e;
      }
    }
    throw tooSlow();
  }

  private async start(action: string, params: unknown, how: Pick<Waiting, 'confirmed' | 'check' | 'grant' | 'forAccount'> = {}): Promise<unknown> {
    const id = `${action}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const ms = this.timeoutMs + (how.forAccount ? LISTEN_MS : 0);
    const result = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        const w = this.waiting.get(id);
        if (!w || !this.waiting.delete(id)) return;
        if (!mayHaveActed(w)) reject(notSent(action, noAnswer()));
        else reject(maybeSent('No answer from bWalletX.'));
      }, ms);
      this.waiting.set(id, { resolve, reject, timer, action, params, sent: false, by: Date.now() + ms, ...how });
    });
    // When it hasn't gone by then, it doesn't go any more.
    const last = how.forAccount ? this.timeoutMs : how.confirmed ? how.confirmed.until - Date.now() : undefined;
    const late = last !== undefined ? setTimeout(() => this.waiting.has(id) && this.dropLate(id, this.waiting.get(id)!), last + 1) : undefined;
    this.tries = 0;
    this.listen();
    const heard = () => (clearTimeout(late), this.listen());
    result.then(heard, heard); // and it can end while this is still waiting to send; the caller hears it from the return below
    try {
      if (this.forgotten || this.leaving) throw removed();
      await this.takeNewer();
      const w = this.waiting.get(id);
      if (!w || this.dropLate(id, w)) return result;
      // Another tab of this site is connected: it sends this one too, and this tab doesn't take the connection from it.
      if (!this.isOpen() && this.tabs.usable && (await this.tabs.another()) && (await this.throughOther(id, w))) {
        this.later(OTHER_TAB_MS);
        return result;
      }
      await this.ensure();
      if (this.waiting.get(id) === w) await Promise.race([this.post(id, w), result]); // given up while it waited its turn: say so at once
    } catch (e) {
      if (!this.waiting.has(id)) return result; // it has its answer already
      // Couldn't send now (the tab is going to sleep, or the relay is unreachable this second): the call waits, and
      // goes out when the socket is back and the wallet says ready. A removed pairing fails at once.
      if (this.forgotten || this.leaving) {
        const w = this.waiting.get(id);
        if (w) {
          clearTimeout(w.timer);
          this.waiting.delete(id);
          this.listen();
        }
        throw w && mayHaveActed(w) ? maybeSent(removed().message) : notSent(action, removed());
      }
      if (isAnother(e)) {
        const w = this.waiting.get(id);
        if (w) this.fail(id, w, e as Error);
        this.listen();
        return result;
      }
      // (0.9.2) REPAIR_NEEDED: this call fails now (it was failed already if it was the one that found out).
      if (this.ended && e === this.ended.err) {
        const w = this.waiting.get(id);
        if (w) this.fail(id, w, this.ended.err);
        return result;
      }
      if (awake()) this.later();
    }
    return result;
  }

  close() {
    const had = this.isOpen();
    this.letGo();
    if (had) this.tabs.free();
    this.listen();
  }

  private drop() {
    this.forgotten = true;
    this.unwake();
    clearTimeout(this.reopenTimer);
    clearTimeout(this.joinTimer);
    // ⚠ Only this one: another may have been stored since.
    const go = (p: StoredPairing | null) => (p ? this.storage.removeItem(this.key) : undefined);
    const saved = this.readStored();
    void Promise.resolve(saved instanceof Promise ? saved.then(go) : go(saved)).catch(() => {});
    this.close();
  }

  private going: Promise<void> | null = null;
  forget(): Promise<void> {
    return (this.going ??= this.leave());
  }

  private async leave() {
    if (this.forgotten) return;
    this.leaving = true;
    try {
      if (this.ws && this.ws.readyState === OPEN) {
        // After what is already on its way.
        await within(GOODBYE_MS, this.sealer.send({ t: 'close', reason: 'site unpaired' }, (f) => this.ws?.send(JSON.stringify(f))));
      }
    } catch {
      /* best effort */
    }
    if (this.forgotten) return;
    this.drop();
    this.tabs.gone();
    this.endAll();
  }

  /** The pairing is gone: no answer can come any more. */
  private endAll() {
    this.failAll(removed());
  }

  wallet(signedIn?: FoldedSignIn): PairedWallet {
    this.signedIn = signedIn;
    const identityKey = this.fromConnect;
    let sigGiven = false;
    const local = (method: string, params: unknown): Promise<unknown> | null => {
      const p = (params ?? {}) as Record<string, unknown>;
      // Given with Connect: the wallet needn't be opened for it, unless another account was found open since.
      const known = identityKey();
      if (method === 'getPublicKey' && known && !this.moved && p.identityKey === true && !p.protocolID && !p.counterparty)
        return Promise.resolve({ publicKey: known });
      if (!signedIn) return null;
      const proto = p.protocolID as unknown[] | undefined;
      if (
        method === 'createSignature' &&
        !sigGiven &&
        Array.isArray(proto) &&
        proto[0] === 2 &&
        proto[1] === 'bwallet sign in' &&
        p.keyID === signedIn.nonce &&
        p.counterparty === 'anyone'
      ) {
        sigGiven = true;
        return Promise.resolve({ signature: signedIn.signature.slice() });
      }
      return null;
    };
    const wallet = new Proxy({} as PairedWallet, {
      get: (_t, method) => {
        if (method === 'close') return () => this.close();
        if (method === 'forget') return () => this.forget();
        if (method === 'signedIn') return signedIn;
        if (method === 'identityKey') return identityKey();
        if (typeof method !== 'string' || method === 'then' || method === 'toJSON') return undefined;
        return (params: unknown) => local(method, params) ?? this.call(method, params ?? {});
      },
    });
    linkOf.set(wallet, this);
    this.handle = wallet;
    asksItself(wallet, this.expects);
    if (this.key === DEFAULT_KEY && this.storage === defaultStorage()) onePage.uses = { channel: this.p.c, wallet, id: this.p.id, at: this.p.pairedAt };
    return wallet;
  }
}

/**
 * Pair with bWalletX on a phone (scan the QR, or open the link on the same phone) or web.bwalletx.com (paste the link).
 * Resolves with a wallet once the user taps Connect. The pairing is stored (see `storage`) so `restorePairing()` can
 * reconnect after a reload without a new QR.
 *
 * 0.9.0: the relay socket dying is not a failure (on a phone it is the tab going to sleep while the user is in
 * bWalletX): it is reopened when the page is back, and the wallet's hello and ready, held by the relay or said again
 * by the wallet, finish the pairing. With `returnTo` the wallet sends the user back here; with `login` the sign-in is
 * signed with Connect.
 */
export function pairBwalletX(opts: PairingOptions): Promise<PairedWallet> {
  const storage = opts.storage === undefined ? defaultStorage() : (opts.storage ?? memoryStorage());
  const returns = opts.returnStorage === undefined ? defaultStorage() : (opts.returnStorage ?? memoryStorage());
  pruneReturns(returns);
  const key = opts.storageKey ?? DEFAULT_KEY;
  const socket = opts.socket ?? defaultSocket();
  const relay = opts.relay ?? DEFAULT_RELAY;
  const origin = opts.origin ?? (typeof location !== 'undefined' ? location.origin : '');
  const wake = opts.onWake ?? onPageWake;
  const readHash = opts.readHash ?? defaultHash;
  const replaceUrl = opts.replaceUrl ?? defaultReplace;
  if (!origin) return Promise.reject(new Error('pairBwalletX needs options.origin outside a browser'));
  // Before anything is shown: the link would open inside the frame, and the app would never hear of it.
  if (opts.returnTo && framedOnTouch()) return Promise.reject(topPageError());

  const siteKey = PrivateKey.fromRandom(); // a throwaway pairing key, not a wallet key
  const channel = newChannel();
  const expiry = Math.floor(Date.now() / 1000) + QR_LIFETIME_S;
  // b-Aware 26 Oct 2026: our own role claim (N3-1), and the digest of the wallet claim only the QR can produce (N3-2).
  const siteClaim = newClaim();
  const sitePub = siteKey.toPublicKey().toString();
  // Same phone (0.9.0): the one-time id that ties the return to this pairing. Review 22 Nov 2026: the link names only
  // this origin's root (the wallet returns there: a path chosen by an unproven link is not followed), and no query or
  // fragment ever goes into the link (OAuth codes and the like). The page itself is kept here, for after the return.
  const page = opts.returnTo ? pageOf(opts.returnTo) : '';
  const sameDevice = !!page && isAllowedReturn(page, origin);
  const ret = sameDevice ? `${new URL(origin).origin}/` : '';
  const rid = sameDevice ? newRequestId() : undefined;
  // On this same phone the wallet is in the background again as soon as the person is back here, so what it can say is
  // asked for with Connect. Without a sign-in of the site's, a nonce of our own brings the identity key with it.
  const own = sameDevice && !opts.login;
  const login = own ? { nonce: newRequestId(), expiresAt: expiry * 1000 } : opts.login;
  const ln = login && LOGIN_NONCE_RE.test(login.nonce) ? login.nonce : undefined;
  const lx = ln ? isoExpiry(login!.expiresAt) ?? undefined : undefined;
  const b: BrowserHint | undefined = sameDevice
    ? opts.browser ??
      (typeof navigator !== 'undefined' ? browserHintOf(navigator) : undefined)
    : undefined;

  return walletClaimFor(channel, sitePub).then(claimDigest).then((wc) => new Promise<PairedWallet>((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error('cancelled'));
    let ws: SocketLike | null = null;
    let everOpen = false;
    let sealer: Sealer | null = null;
    let walletKey = '';
    let settled = false;
    let reopenTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingSaved = false;
    let returnWait: ReturnType<typeof setTimeout> | undefined;
    let opening: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    let shown = false;
    let finishing = false;
    const done = () => {
      settled = true;
      if (rid) waitingHere.delete(rid);
      clearTimeout(timer);
      clearTimeout(opening);
      clearTimeout(reopenTimer);
      clearTimeout(returnWait);
      unwake();
    };
    const fail = (e: Error) => {
      if (settled) return;
      done();
      const s = ws;
      ws = null;
      s?.close();
      reject(e);
    };
    const timer = setTimeout(() => fail(new Error('The pairing code expired. Show a new one.')), QR_LIFETIME_S * 1000);
    opts.signal?.addEventListener('abort', () => {
      // Tell the wallet, so its Connect card doesn't stay up after the user closed ours (best effort).
      const s = ws;
      if (!s || !sealer || s.readyState !== OPEN || settled) return fail(new Error('cancelled'));
      void within(GOODBYE_MS, sealer.send({ t: 'close', reason: 'site cancelled' }, (f) => s.send(JSON.stringify(f))))
        .catch(() => undefined)
        .finally(() => fail(new Error('cancelled')));
    });

    // Review 22 Nov 2026: a return fragment is only a CLAIM. Anyone holding the link (it carries the channel, our
    // pairing key and the rid) can seal a `ready` with their own key and sign-in. It counts only once the relay's
    // wallet (the one the relay bound to this channel) says hello with the same key.
    let provisional: { wk: string; f: SealedFrame } | null = null;

    const onHello = async (h: HelloFrame) => {
      if (sealer) return; // said again after a rejoin: we have it
      walletKey = h.k;
      const s = await deriveSession(siteKey, walletKey, channel);
      if (sealer) return;
      sealer = new Sealer(s.key, 'site');
      opts.onCode(s.code);
      const p = provisional;
      provisional = null;
      if (p && p.wk.toLowerCase() === h.k.toLowerCase()) {
        const msg = await sealer.open(p.f);
        if (msg?.t === 'ready') await finish(msg, ws);
      }
    };

    const finish = async (msg: Extract<PairMessage, { t: 'ready' }>, sock: SocketLike | null) => {
      if (settled || finishing || !sealer) return;
      finishing = true; // from here on, that the entry is gone says nothing about another tab
      if (rid && pendingSaved) {
        // Review 22 Nov 2026: another tab (the wallet's return) may have finished this pairing already: then stop.
        const p = await readPending(returns, rid);
        if (settled) return;
        if (!p || p.taken) return fail(Object.assign(new Error('Signed in from another tab.'), { code: 'RETURNED_IN_ANOTHER_TAB' }));
        // With the return in hand (`login` comes only in that) nothing is left for another tab to do.
        if (msg.login) await dropPending(returns, rid);
        else await markTaken(returns, p);
      }
      if (settled) return;
      // (0.9.2) Wallet claim v2: only from the SEALED ready's `nc`, checked against our own derivation.
      const v2 = await readySaysV2(msg, siteKey, walletKey, channel);
      if (settled) return;
      done();
      const p: StoredPairing = { v: 1, c: channel, r: relay, s: siteKey.toHex(), k: walletKey, ...sealer.counters, pairedAt: Date.now(), sc: siteClaim, ...checksAccount(msg), ...(v2 && { wv: 2 as const }), ...(rid && { sd: viaOf.get(rid) ?? 'app' }) };
      const folded = foldedFrom(msg.login, ln);
      const proven = !!folded && (await provesKey(folded, origin, lx!));
      if (proven) p.id = folded.identityKey.toLowerCase();
      await store(storage, key, p);
      const link = new Link(p, sealer, storage, key, socket, opts.callTimeoutMs ?? 120_000, wake, {
        openPrompt: opts.openPrompt,
        ...(proven && own && { identityKey: folded!.identityKey }),
      });
      if (sock && sock.readyState === OPEN) link.adopt(sock);
      else sock?.close();
      try {
        opts.onPaired?.();
      } catch {
        /* UI only */
      }
      resolve(link.wallet(own ? undefined : folded));
    };

    // The wallet signed in with Connect and sends the signature in its return (the fragment), not over the relay. Wait
    // for that return (takeHash, or a new tab); if none comes, pair without it and the sign-in goes as a request.
    const onSignedInSeeReturn = async (msg: Extract<PairMessage, { t: 'ready' }>, sock: SocketLike) => {
      if (pendingSaved && rid && !(await readPending(returns, rid)) && !finishing)
        return fail(Object.assign(new Error('Signed in from another tab.'), { code: 'RETURNED_IN_ANOTHER_TAB' }));
      if (await takeHash()) return;
      clearTimeout(returnWait);
      returnWait = setTimeout(() => {
        if (!settled) void finish(msg, ws ?? sock);
      }, opts.returnWaitMs ?? 20_000);
    };

    const handler = (sock: SocketLike) =>
      inOrder(async (ev: { data: unknown }) => {
        if (settled || sock !== ws) return;
        let f: unknown;
        try {
          f = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if ((f as HelloFrame).t === 'hello' && typeof (f as HelloFrame).k === 'string') return onHello(f as HelloFrame);
        if (!sealer || !isSealed(f)) return;
        const msg = await sealer.open(f);
        if (!msg) return;
        if (msg.t === 'ready') {
          // CTO 22 Nov 2026: a sign-in signature never counts when it came over the relay (a script that opened this
          // channel could be reading it). It comes only in the return fragment, in this browser.
          const relayed = { ...msg, login: undefined };
          // Nobody waits for a return that only brings the identity key: that can be asked for later.
          if (msg.ls && rid && !own) await onSignedInSeeReturn(relayed, sock);
          else await finish(relayed, sock);
        } else if (msg.t === 'close') fail(new Error('Pairing was declined in bWalletX'));
      });

    const open = () => {
      let s: SocketLike;
      try {
        // The connect that opens the channel names the wallet's claim (`wc`); once it is open, later ones rejoin it with ours.
        s = socket(relaySocketUrl(relay, channel, 'site', expiry, siteClaim, everOpen ? undefined : wc));
      } catch (e) {
        if (!everOpen) return fail(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      ws = s;
      const gone = () => {
        clearTimeout(opening);
        if (settled || ws !== s) return;
        ws = null;
        // Not up yet: a moment's trouble on the way is no reason to give up. The person sees that it's on its way.
        if (!everOpen && ++tries >= FIRST_TRIES) return fail(new Error('Could not reach the bWalletX pairing service'));
        // 0.9.0: not a failure. On a phone the tab went to sleep while the user is in bWalletX; rejoin now if the
        // page is showing, else when it is back (the relay holds the wallet's frames meanwhile, and the wallet says
        // hello and ready again when we rejoin).
        if (visible() || !everOpen) {
          clearTimeout(reopenTimer);
          reopenTimer = setTimeout(revive, everOpen ? reopenIn(tries++) : 400 * tries);
        }
      };
      opening = setTimeout(() => {
        s.onopen = s.onclose = null;
        s.close();
        gone();
      }, OPEN_MS);
      s.onopen = () => {
        clearTimeout(opening);
        everOpen = true;
        // Only now can a wallet join: shown any earlier, one that is quick would be turned away.
        if (!shown && !settled) {
          shown = true;
          opts.onLink(link);
        }
      };
      s.onmessage = handler(s);
      s.onerror = null;
      s.onclose = gone;
    };

    // The wallet sent the user back to this same tab (a hash change, or the page shown again with the hash).
    const takeHash = async () => {
      const frag = rid ? parseReturnFragment(readHash()) : null;
      if (!frag || frag.rid !== rid) return false;
      replaceUrl(withoutHash(defaultHref()) || ret);
      if (!frag.f || !frag.wk) return false; // an older wallet: the relay carries hello and ready
      if (!sealer) {
        // Not confirmed yet: kept until the relay's wallet says hello with this key (onHello), never used before.
        provisional = { wk: frag.wk, f: frag.f };
        return false;
      }
      if (walletKey.toLowerCase() !== frag.wk.toLowerCase()) return false; // not the wallet the relay bound: ignored
      const msg = await sealer.open(frag.f);
      if (msg?.t === 'ready') {
        await finish(msg, ws);
        return true;
      }
      return false;
    };

    const revive = async () => {
      if (settled) return;
      if (rid) {
        // Another tab (the wallet's return opened a new one) took this pairing: stop, don't fight it for the relay.
        const p = pendingSaved ? await readPending(returns, rid) : null;
        if (finishing) return;
        if (pendingSaved && (!p || p.taken))
          return fail(Object.assign(new Error('Signed in from another tab.'), { code: 'RETURNED_IN_ANOTHER_TAB' }));
        if (await takeHash()) return;
      }
      if (settled) return;
      const st = ws?.readyState;
      if (st === OPEN || st === CONNECTING) return;
      open();
    };
    const unwake = wake(() => void revive());

    const link = pairUrl({
      v: PAIR_VERSION,
      r: relay,
      c: channel,
      k: sitePub,
      o: origin,
      e: expiry,
      ...(sameDevice && rid && { ret, rid, ...(b && { b }) }),
      ...(ln && lx && { ln, lx }),
    });
    if (rid) {
      waitingHere.add(rid);
      void writePending(returns, { v: 1, c: channel, r: relay, s: siteKey.toHex(), sc: siteClaim, e: expiry, rid, ret, page, at: Date.now(), ...(ln && { ln }), ...(lx && { lx }), ...(own && { own }) })
        .then(() => readPending(returns, rid))
        .then((p) => {
          pendingSaved = !!p; // only an entry we know was written can later say "taken" by its absence
        });
    }
    try {
      opts.onStart?.();
    } catch {
      /* UI only */
    }
    open();
  }));
}

function browserHintOf(nav: Navigator): BrowserHint {
  return browserHintFrom(nav.userAgent ?? '', !!(nav as { brave?: unknown }).brave);
}

export interface ResumeOptions extends PairConnectionOptions {
  returnStorage?: PairStorage | null;
  /** Tests: the location's hash and href, and how to drop the hash from the address bar. */
  hash?: string;
  href?: string;
  replaceUrl?: (url: string) => void;
  /** How long to wait for the relay when the fragment has no frame (an older wallet). Default 30000 ms. */
  waitMs?: number;
}

export interface ResumedPairing {
  wallet: PairedWallet;
  /** The sign-in signed with Connect: post it to your verify route. null when the wallet didn't fold one. */
  login: FoldedSignIn | null;
  /**
   * The page the sign-in started on (origin + path, from this browser's own storage; the wallet returns to the root).
   * Go there after verifying, if it isn't where you are.
   */
  page: string | null;
}

/**
 * (0.9.0) Call on page load. bWalletX sent the user back to `<page>#bwx=ok&rid=…` after Connect (on iOS and Android
 * that is a NEW tab): if this browser saved that pairing, finish it here and return the wallet and the folded
 * sign-in; post `login` to your verify route. The hash is removed either way. Resolves null when there is nothing to
 * resume (no fragment, an unknown or used rid, or an expired one). BwalletXProvider and <bwalletx-signin> do this.
 */
export async function resumeReturnedPairing(opts: ResumeOptions = {}): Promise<ResumedPairing | null> {
  const r = await takeReturn(opts);
  return r === 'unfinished' ? null : r;
}

/** 'unfinished': there was a pairing to finish, and the wallet couldn't be reached to confirm it. */
async function takeReturn(opts: ResumeOptions): Promise<ResumedPairing | null | 'unfinished'> {
  const outs = onePage.outs;
  const hash = opts.hash ?? defaultHash();
  const frag = parseReturnFragment(hash);
  if (!frag) return null;
  // A pairing on this very page waits for it (the wallet came back to the same tab): that one takes it.
  if (waitingHere.has(frag.rid) && opts.hash === undefined) return null;
  const href = opts.href ?? defaultHref();
  (opts.replaceUrl ?? defaultReplace)(withoutHash(href));
  const returns = opts.returnStorage === undefined ? defaultStorage() : (opts.returnStorage ?? memoryStorage());
  pruneReturns(returns);
  const p = await readPending(returns, frag.rid);
  if (!p || Date.now() - p.at > RETURN_TTL_MS || !RID_RE.test(p.rid)) return null;
  const storage = opts.storage === undefined ? defaultStorage() : (opts.storage ?? memoryStorage());
  const key = opts.storageKey ?? DEFAULT_KEY;
  if (onePage.outs !== outs) return null;
  if (p.taken) return joinTaken(opts, p, frag, href, returns, storage, key);
  const socket = opts.socket ?? defaultSocket();
  const S = PrivateKey.fromHex(p.s);

  type Got = { sealer: Sealer; wk: string; msg: Extract<PairMessage, { t: 'ready' }>; ws: SocketLike };
  // The fragment's sealed ready (bWalletX 5.2.61+) is PROVISIONAL (review 22 Nov 2026): anyone holding the link can
  // forge one with their own key. It is used only once the relay's wallet says hello with the same key, or a frame
  // from the relay opens under it. Without a fragment, hello and ready come from the relay alone.
  let pending: Omit<Got, 'ws'> | null = null;
  if (frag.wk && frag.f) {
    const { key: aes } = await deriveSession(S, frag.wk, p.c);
    const sealer = new Sealer(aes, 'site');
    const msg = await sealer.open(frag.f);
    if (msg?.t === 'ready') pending = { sealer, wk: frag.wk, msg };
  }
  const got = await new Promise<Got | null>((resolve) => {
    let sealer: Sealer | null = null;
    let wk = '';
    let over = false;
    let tries = 0;
    let ws: SocketLike | null = null;
    let again: ReturnType<typeof setTimeout> | undefined;
    let opening: ReturnType<typeof setTimeout> | undefined;
    const end = (v: Omit<Got, 'ws'> | null) => {
      if (over) return;
      over = true;
      clearTimeout(t);
      clearTimeout(again);
      clearTimeout(opening);
      if (v && ws) return resolve({ ...v, ws }); // the connection goes on: what is asked next goes straight away
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
      resolve(null);
    };
    const t = setTimeout(() => end(null), opts.waitMs ?? 30_000);
    const connect = () => {
      if (over) return;
      let s: SocketLike;
      try {
        s = socket(relaySocketUrl(p.r, p.c, 'site', undefined, p.sc));
      } catch {
        return end(null);
      }
      ws = s;
      const gone = () => {
        clearTimeout(opening);
        if (over || ws !== s) return;
        ws = null;
        // A phone that has just come back may not have its network yet.
        again = setTimeout(connect, reopenIn(tries++) / 2);
      };
      opening = setTimeout(() => {
        s.onopen = s.onclose = null;
        s.close();
        gone();
      }, OPEN_MS);
      s.onopen = () => clearTimeout(opening);
      s.onclose = gone;
      s.onerror = null;
      s.onmessage = inOrder(async (ev: { data: unknown }) => {
        if (over || ws !== s) return;
        let f: unknown;
        try {
          f = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if ((f as HelloFrame).t === 'hello' && typeof (f as HelloFrame).k === 'string' && !sealer) {
          wk = (f as HelloFrame).k;
          // The relay's wallet confirms the fragment: same key.
          if (pending && pending.wk.toLowerCase() === wk.toLowerCase()) return end(pending);
          pending = null; // a different key: the fragment was not from the relay's wallet
          sealer = new Sealer((await deriveSession(S, wk, p.c)).key, 'site');
          return;
        }
        if (!isSealed(f)) return;
        if (pending && (await pending.sealer.open(f))) return end(pending); // a relay frame under the fragment's key
        if (!sealer) return;
        const msg = await sealer.open(f);
        // Over the relay: never a sign-in signature (CTO 22 Nov 2026), only "paired".
        if (msg?.t === 'ready') end({ sealer, wk, msg: { ...msg, login: undefined } });
      });
    };
    connect();
  });
  if (!got) return 'unfinished';
  // Taken only once confirmed, so a forged or unconfirmed fragment never stops the tab that started the pairing.
  const again = await readPending(returns, frag.rid);
  const out = onePage.outs !== outs;
  if (!again || again.taken || out) {
    got.ws.onclose = null;
    if (out) await goodbye(got);
    got.ws.close();
    if (out) await dropPending(returns, frag.rid);
    return again && !out ? joinTaken(opts, again, frag, href, returns, storage, key) : null;
  }
  await dropPending(returns, frag.rid); // taken: the entry (it holds the site's pairing key) goes
  // (0.9.2) Wallet claim v2: only from the sealed ready's `nc` (the fragment's or the relay's), checked against our own.
  const v2 = await readySaysV2(got.msg, S, got.wk, p.c);
  const stored: StoredPairing = { v: 1, c: p.c, r: p.r, s: p.s, k: got.wk, ...got.sealer.counters, pairedAt: Date.now(), sc: p.sc, sd: again.via ?? 'app', ...checksAccount(got.msg), ...(v2 && { wv: 2 as const }) };
  if (onePage.outs !== outs) {
    got.ws.onclose = null;
    await goodbye(got);
    got.ws.close();
    return null;
  }
  const folded = foldedFrom(got.msg.login, p.ln) ?? null;
  const login = p.own ? null : folded;
  const proven = !!folded && (await provesReturn(folded, p));
  if (proven) stored.id = folded!.identityKey.toLowerCase();
  if (onePage.outs === outs) await store(storage, key, stored);
  const link = new Link(stored, got.sealer, storage, key, socket, opts.callTimeoutMs ?? 120_000, opts.onWake ?? onPageWake, {
    openPrompt: opts.openPrompt,
    ...(proven && p.own && { identityKey: folded!.identityKey }),
  });
  if (got.ws.readyState === OPEN) link.adopt(got.ws);
  return { wallet: link.wallet(login ?? undefined), login, page: pageBack(p, href) };
}

/** Signed out before it was stored: the wallet doesn't keep it either. */
const goodbye = (g: { sealer: Sealer; ws: SocketLike }) =>
  within(GOODBYE_MS, g.sealer.send({ t: 'close', reason: 'site unpaired' }, (f) => g.ws.send(JSON.stringify(f)))).catch(() => {});

const provesReturn = (f: FoldedSignIn, p: PendingReturn) => provesKey(f, new URL(p.ret).origin, p.lx ?? isoExpiry(p.e * 1000) ?? '');

/** The page to go on to: only one on this very origin. */
const pageBack = (p: PendingReturn, href: string) => (p.page && isAllowedReturn(p.page, new URL(href || p.page).origin) ? p.page : null);

/** How long the tab that finished a pairing may take to store it. */
const JOIN_MS = 3000;

/**
 * The other tab was awake and finished the pairing already, so it is stored. This tab, which the person is looking at,
 * joins it, with what the wallet put in its return. ⚠ Only from the wallet that pairing is with: the other tab had that
 * confirmed. Once.
 */
async function joinTaken(opts: ResumeOptions, p: PendingReturn, frag: NonNullable<ReturnType<typeof parseReturnFragment>>, href: string, returns: PairStorage, storage: PairStorage, key: string): Promise<ResumedPairing | null> {
  // It says "taken" just before it stores the pairing, so that may still be on its way.
  let stored: StoredPairing | null = null;
  for (const end = Date.now() + JOIN_MS; ; await new Promise((r) => setTimeout(r, 25))) {
    stored = parseStored(await Promise.resolve(storage.getItem(key)).catch(() => null));
    if (stored?.c === p.c || Date.now() > end || !(await readPending(returns, p.rid))) break;
  }
  if (!stored || stored.c !== p.c || (frag.wk && frag.wk.toLowerCase() !== stored.k.toLowerCase())) return null;
  await dropPending(returns, p.rid);
  const { key: aes } = await deriveSession(PrivateKey.fromHex(stored.s), stored.k, stored.c);
  const said = frag.f ? await new Sealer(aes, 'site').open(frag.f) : null; // a sealer of its own: it only reads this
  const folded = said?.t === 'ready' ? foldedFrom(said.login, p.ln) : undefined;
  const sealer = new Sealer(aes, 'site');
  sealer.restore(stored);
  const proven = !!folded && (await provesReturn(folded, p));
  const link = new Link(stored, sealer, storage, key, opts.socket ?? defaultSocket(), opts.callTimeoutMs ?? 120_000, opts.onWake ?? onPageWake, {
    openPrompt: opts.openPrompt,
    ...(proven && p.own && { identityKey: folded!.identityKey }),
  });
  // Said before the other tab went on, so it only takes that away.
  if (said?.t === 'ready' && said.forAccount !== 1) link.hears(said);
  if (proven) link.knownAs(folded!.identityKey);
  const login = p.own ? null : (folded ?? null);
  return { wallet: link.wallet(login ?? undefined), login, page: pageBack(p, href) };
}

export interface ResumeConnectOptions extends ResumeOptions {
  /**
   * Post the sign-in to your verify route (the same body as always: identityKey, nonce, signature). Called once, only when
   * the wallet signed in with Connect. What it resolves with is `verified`. When it rejects, so does resumeConnect.
   */
  verify?: (signIn: FoldedSignIn) => Promise<unknown>;
  /** The wallet returns to the site's root. Go on to the page the person started on, after `verify`. Default true. */
  goBack?: boolean;
  /** Tests: how to go to that page. */
  navigate?: (url: string) => void;
}
export interface ResumedConnect {
  /** Connected: ask it for whatever you need. */
  wallet: PairedWallet;
  identityKey: string | null;
  /** The sign-in signed with Connect, or null when none was asked for. */
  signIn: FoldedSignIn | null;
  /** What `verify` resolved with. */
  verified: unknown;
  /** The page the person started on, or null when it's this one or isn't known. */
  page: string | null;
}

/**
 * Finish connecting when the person comes back from the wallet on the same phone. Call it on every page load, on every
 * page that may be the site's root: `const back = await resumeConnect({ verify })`.
 *
 * The wallet comes back to the ROOT of the site, usually in a NEW tab, with `#bwx=ok&…`. This takes that off the address,
 * finishes the pairing the other tab started, posts the sign-in, and goes on to the page they started on. Resolves null at
 * once when there is nothing to resume, without touching the network. However often it is called, it runs once for each page
 * load, and every call gets the same answer (so React's double effects are fine). Rejects with code RETURN_UNFINISHED when
 * there was something to finish and the wallet couldn't be reached: ask the person to connect again.
 *
 * BwalletXProvider and <bwalletx-signin> do this by themselves.
 */
export async function resumeConnect(opts: ResumeConnectOptions = {}): Promise<ResumedConnect | null> {
  const outs = onePage.outs;
  const out = () => onePage.outs !== outs; // they signed out meanwhile: nobody is signed in by this any more
  if (!onePage.back) {
    const frag = parseReturnFragment(opts.hash ?? defaultHash());
    if (!frag || (waitingHere.has(frag.rid) && opts.hash === undefined)) return null;
    onePage.back = takeReturn(opts);
  }
  const r = await onePage.back;
  if (!r || out()) return null;
  if (r === 'unfinished') throw Object.assign(new Error('bWalletX couldn’t be reached to finish connecting. Connect again.'), { code: 'RETURN_UNFINISHED' });
  // The sign-in can be used once, so it is posted once: by the first caller that says where.
  if (r.login && opts.verify) onePage.verified ??= Promise.resolve(opts.verify(r.login)).then(accepted);
  const verified = await onePage.verified;
  if (out()) return null;
  const here = pageOf(opts.href ?? defaultHref());
  const page = r.page && r.page !== here ? r.page : null;
  if (page && opts.goBack !== false)
    // After whoever called has had the answer, and any sign-in is through.
    setTimeout(() => {
      void Promise.resolve(onePage.verified).then(
        () => !out() && (opts.navigate ? opts.navigate(page) : typeof location !== 'undefined' && location.replace(page)),
        () => {}, // it was refused: they stay here, where that is said
      );
    }, 0);
  return { wallet: r.wallet, identityKey: r.wallet.identityKey ?? null, signIn: r.login, verified: verified ?? undefined, page };
}
/**
 * Signed out: what this page finished, or is finishing, for the return is over, and is never handed out again. Resolves
 * once a sign-in that is being posted is through (at once when there is none): a session it made has to be ended after that.
 */
export async function endResume(): Promise<boolean> {
  const { back, verified } = onePage;
  onePage.outs++;
  Object.assign(onePage, { hash: '', back: null, verified: null });
  void back?.then((r) => (r && r !== 'unfinished' ? r.wallet.forget() : undefined)).catch(() => {});
  if (!verified) return false;
  await verified.catch(() => {});
  return true;
}
/** Test hook: as on a fresh page. */
export const _resetResume = () => void Object.assign(onePage, { hash: '', back: null, verified: null, uses: { channel: null, wallet: null } });

/** The pairing in the browser's own storage. */
async function storedHere(): Promise<StoredPairing | null> {
  try {
    return parseStored(await defaultStorage().getItem(DEFAULT_KEY));
  } catch {
    return null;
  }
}
/** The pairing that is stored now, and whose wallet it is when that is known. */
export async function storedPairing(): Promise<{ channel: string; id?: string } | null> {
  const p = await storedHere();
  return p && { channel: p.c, id: p.id };
}
/** The page shows somebody as signed in, from the site's session: with the pairing that is stored now, if there is one. */
export async function notePairing(): Promise<void> {
  const p = await storedHere();
  if (p && p.c !== onePage.uses.channel) onePage.uses = { channel: p.c, wallet: null, id: p.id, at: p.pairedAt };
}

/** A pairing's own Link, for what isn't a wallet call. */
const linkOf = new WeakMap<object, Link>();
/** A signature of this wallet was accepted for this identity. Nothing when it isn't a paired one. */
export function provedIdentity(wallet: unknown, identityKey: string): void {
  if (wallet && typeof wallet === 'object') linkOf.get(wallet)?.knownAs(identityKey);
}

/** The person connects again, with a pairing from before: whichever account the wallet names now is theirs. */
export function connectingAgain(wallet: object): void {
  linkOf.get(wallet)?.connecting();
}

const tellOthers = () => {
  for (const fn of [...onePage.others]) fn();
};
/** The pairing that is stored now, beside the one this page uses. */
async function lookForAnother() {
  const p = await storedHere(), u = onePage.uses;
  if (!p || !u.channel) return;
  if (p.c === u.channel) return void (u.id ??= p.id); // another tab found out whose it is
  if (p.pairedAt < (u.at ?? 0) || (u.id && p.id === u.id)) return;
  tellOthers();
}
/**
 * `fn` runs when another wallet than the one this page is connected with was connected in another tab (or one that isn't
 * known to be the same). ⚠ The page still shows the old account, so it has to say that it isn't connected any more.
 */
export function onAnotherWallet(fn: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const heard = (e: StorageEvent) => void ((e.key === DEFAULT_KEY || e.key === null) && lookForAnother());
  const unwake = onPageWake(() => void lookForAnother());
  window.addEventListener('storage', heard);
  onePage.others.add(fn);
  return () => {
    onePage.others.delete(fn);
    window.removeEventListener('storage', heard);
    unwake();
  };
}
/**
 * Disconnected on this page: the pairing it uses ends, also one that is still being finished, and the wallet and the other
 * tabs are told. ⚠ Only that one: a newer pairing that another tab has made since is that tab's, and stays. `left`: it is
 * gone from this browser. `posted`: as endResume.
 */
export function leavePairing(): { left: Promise<void>; posted: Promise<boolean> } {
  const { channel, wallet, id } = onePage.uses;
  onePage.uses = { channel: null, wallet: null };
  connectedAs(wallet, null); // only this one: another wallet on the page keeps its account
  const posted = endResume();
  const left = (async () => {
    await wallet?.forget();
    const p = await storedHere();
    // Or the same wallet's newer one: the person disconnects that wallet, and this tab may use it.
    if (!p || !channel || (p.c !== channel && !(id && p.id === id))) return;
    // Nobody here holds it (the page was loaded again since): this removes it, and tells the tabs that do.
    const w = await restorePairing();
    if (onePage.uses.wallet === w) onePage.uses = { channel: null, wallet: null };
    await w?.forget();
  })().catch(() => {});
  return { left, posted };
}

/**
 * The wallet from a pairing stored by an earlier `pairBwalletX`, or null if there is none.
 * It connects on the first call. The wallet must still have this site paired.
 */
export async function restorePairing(opts: PairConnectionOptions = {}): Promise<PairedWallet | null> {
  const storage = opts.storage === undefined ? defaultStorage() : (opts.storage ?? memoryStorage());
  const key = opts.storageKey ?? DEFAULT_KEY;
  const p = parseStored(await Promise.resolve(storage.getItem(key)).catch(() => null));
  if (!p) return null;
  const { key: aes } = await deriveSession(PrivateKey.fromHex(p.s), p.k, p.c);
  const sealer = new Sealer(aes, 'site');
  sealer.restore({ sent: p.sent, lastSeen: p.lastSeen });
  return new Link(p, sealer, storage, key, opts.socket ?? defaultSocket(), opts.callTimeoutMs ?? 120_000, opts.onWake ?? onPageWake, { openPrompt: opts.openPrompt }).wallet();
}

/** Delete the stored pairing without telling the wallet (one that is still being finished ends as with `forget()`). */
export async function clearPairing(opts: Pick<PairConnectionOptions, 'storage' | 'storageKey'> = {}) {
  void endResume();
  const storage = opts.storage === undefined ? defaultStorage() : (opts.storage ?? memoryStorage());
  await Promise.resolve(storage.removeItem(opts.storageKey ?? DEFAULT_KEY)).catch(() => {});
}
