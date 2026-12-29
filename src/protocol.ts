/**
 * Phone pairing protocol (tokenblaster.lol docs/wallet-connect.md §4), shared by the site side and
 * bWallet. Kept dependency-light (@bsv/sdk + WebCrypto) so the same file can be copied into sites
 * until it ships as @b0ase/wallet.
 *
 *   QR:     https://www.bwallet.space/pair?v=1&r=<relay host>&c=<channel>&k=<site pubkey>&o=<origin>&e=<expiry>
 *   key:    ECDH(secp256k1) → HKDF-SHA256(salt = channel bytes, info = "bwallet-pair-v1") → AES-256-GCM
 *   frame:  { s: seq, n: nonce b64, d: ciphertext b64 }, AAD = "<sender role>|<s>", s strictly increasing
 *   code:   first 2 bytes of SHA-256(key bits) → 4 digits, shown on both screens
 */
import { Hash, PrivateKey, PublicKey, Utils } from '@bsv/sdk';

export const PAIR_VERSION = '1';
export const PAIR_INFO = 'bwallet-pair-v1';
// www: the bare domain redirects there, and app-link checks (Apple's AASA) don't follow redirects.
export const PAIR_HOST = 'www.bwallet.space';
const PAIR_HOSTS = new Set([PAIR_HOST, 'bwallet.space']);
export const DEFAULT_RELAY = 'relay.bwallet.space';
export const QR_LIFETIME_S = 120;

export type Role = 'site' | 'wallet';
export type WalletInfo = { name: string; icon?: string; rdns: string };

/**
 * The pairing link. Optional same-phone fields (0.9.0; older wallets ignore them, bWalletX 5.2.61+ uses them):
 *   ret  where the wallet sends the user back after Connect (https, exactly the origin `o`; connect sends its root);
 *   rid  a one-time request id (16 random bytes, base64url) that ties the return to the pairing saved in this browser;
 *   b    the browser that opened the link (safari, chrome, firefox, samsung, edge, brave, other);
 *   ln, lx  the sign-in challenge's nonce and expiry (ISO), so Connect and the sign-in are ONE approval in the wallet.
 */
export type PairLink = {
  v: string;
  r: string;
  c: string;
  k: string;
  o: string;
  e: number;
  ret?: string;
  rid?: string;
  b?: BrowserHint;
  ln?: string;
  lx?: string;
};

export const BROWSER_HINTS = ['safari', 'chrome', 'firefox', 'samsung', 'edge', 'brave', 'opera', 'other'] as const;
export type BrowserHint = (typeof BROWSER_HINTS)[number];
export const RID_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const LOGIN_NONCE_RE = /^[A-Za-z0-9_-]{8,128}$/;
export const LOGIN_EXPIRY_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const RET_MAX_BYTES = 512;

/** The browser this page runs in, as a `b` hint for the wallet's return (it can't tell from the app). */
export function browserHint(ua: string, isBrave = false): BrowserHint {
  if (isBrave) return 'brave';
  if (/SamsungBrowser/i.test(ua)) return 'samsung';
  if (/EdgiOS|EdgA|Edg\//i.test(ua)) return 'edge';
  if (/OPR\/|OPT\/|Opera/i.test(ua)) return 'opera';
  if (/FxiOS|Firefox/i.test(ua)) return 'firefox';
  if (/CriOS|Chrome/i.test(ua)) return 'chrome';
  if (/Safari/i.test(ua)) return 'safari';
  return 'other';
}

/** A fresh one-time request id. */
export const newRequestId = () => b64url(crypto.getRandomValues(new Uint8Array(16)));

/**
 * The sign-in a wallet folded into Connect (identity key and DER signature, hex). It travels ONLY in the return
 * fragment's sealed ready (CTO 22 Nov 2026), never over the relay: the relay's ready says `ls: 1` ("signed in, see the
 * return") instead. A site ignores `login` on a ready that came over the relay.
 */
export type ReadyLogin = { k: string; sig: string };

/** Plaintext messages inside encrypted frames. */
export type PairMessage =
  /**
   * `createActionFor` and `signActionFor`: createAction and signAction, same params, that only the account `forAccount` (its
   * identity key) may do, and only before `until` (whole unix seconds, give or take a minute for the clocks). ⚠ Never `forAccount` with any
   * other action: a wallet that doesn't know it would pay from whichever account is open. It refuses these two names.
   */
  | { t: 'req'; id: string; action: string; params: unknown; forAccount?: string; until?: number }
  | { t: 'res'; id: string; result?: unknown; error?: { code: string; message: string; class?: string } }
  /** `forAccount: 1`: this wallet refuses a request that is for another account than the one that is open. */
  | { t: 'ready'; wcv?: 2; nc?: string; login?: ReadyLogin; ls?: 1; forAccount?: 1 }
  | { t: 'ping' }
  | { t: 'close'; reason: string };

/** Unencrypted frames: from the relay, and the phone's hello (its key isn't shared yet). */
export type RelayFrame = {
  t: 'relay';
  verifiedOrigin?: string;
  peer?: 'joined' | 'left';
  role?: Role;
  error?: string;
  /** 2 (to a wallet only): the relay bound the wallet role to that wallet's session claim (wallet claim v2). */
  wcv?: number;
};
export type HelloFrame = { t: 'hello'; k: string; info: WalletInfo };
export type SealedFrame = { s: number; n: string; d: string };

const enc = new TextEncoder();
const dec = new TextDecoder();

// Chunked: String.fromCharCode(...bytes) overflows the call stack on large frames (signed transactions).
const binary = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
};
export const b64url = (bytes: Uint8Array) =>
  btoa(binary(bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64url = (s: string) => {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
};
const b64 = (bytes: Uint8Array) => btoa(binary(bytes));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));

export const newChannel = () => b64url(crypto.getRandomValues(new Uint8Array(16)));

export function pairUrl(link: PairLink): string {
  const q = new URLSearchParams({ v: link.v, r: link.r, c: link.c, k: link.k, o: link.o, e: String(link.e) });
  for (const f of ['ret', 'rid', 'b', 'ln', 'lx'] as const) if (link[f]) q.set(f, link[f]!);
  return `https://${PAIR_HOST}/pair?${q}`;
}

/** Parse a scanned QR (https link or bwallet:// fallback). Throws on anything else. */
export function parsePairUrl(text: string, nowS = Math.floor(Date.now() / 1000)): PairLink {
  const u = new URL(text.trim());
  const ok =
    (u.protocol === 'https:' && PAIR_HOSTS.has(u.host) && u.pathname === '/pair') ||
    (u.protocol === 'bwallet:' && /pair/.test(u.href));
  if (!ok) throw new Error('Not a bWallet pairing code');
  const g = (k: string) => u.searchParams.get(k) ?? '';
  const link: PairLink = { v: g('v'), r: g('r'), c: g('c'), k: g('k'), o: g('o'), e: Number(g('e')) };
  if (link.v !== PAIR_VERSION) throw new Error('This pairing code needs a newer bWallet');
  if (!/^[A-Za-z0-9_-]{22}$/.test(link.c)) throw new Error('Bad pairing code');
  if (!/^0[23][0-9a-f]{64}$/i.test(link.k)) throw new Error('Bad pairing code');
  if (!/^[a-z0-9.-]+(:\d+)?$/i.test(link.r)) throw new Error('Bad pairing code');
  const o = new URL(link.o);
  if (o.origin !== link.o) throw new Error('Bad pairing code');
  if (!Number.isFinite(link.e) || link.e < nowS) throw new Error('This code has expired. Ask the site for a new one.');
  // Optional same-phone fields: malformed ones are dropped (the link still pairs), never fatal.
  const ret = g('ret');
  if (ret && ret.length <= RET_MAX_BYTES) link.ret = ret;
  if (RID_RE.test(g('rid'))) link.rid = g('rid');
  const b = g('b').toLowerCase();
  if ((BROWSER_HINTS as readonly string[]).includes(b)) link.b = b as BrowserHint;
  if (LOGIN_NONCE_RE.test(g('ln')) && LOGIN_EXPIRY_RE.test(g('lx'))) {
    link.ln = g('ln');
    link.lx = g('lx');
  }
  return link;
}

/** A fresh relay role claim (16 random bytes): the relay then admits this role only with the same claim. */
export const newClaim = () => b64url(crypto.getRandomValues(new Uint8Array(16)));

const WALLET_CLAIM_INFO = 'bwallet-pair-wallet-claim-v1';
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/**
 * The wallet's relay claim for a fresh QR: SHA-256 of the channel and the site's pairing key, both read from the QR.
 * The site sends its digest (`wc`) when it opens the channel; the relay sees only the channel ID, so a stranger who
 * learns that can't take the wallet role before the phone scans (b-Aware 26 Oct 2026, N3-2).
 */
export async function walletClaimFor(channel: string, sitePub: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(`${WALLET_CLAIM_INFO}|${channel}|${sitePub}`));
  return b64url(new Uint8Array(d));
}

const SESSION_CLAIM_INFO = 'bwallet-pair-wallet-claim-v2';

/**
 * Wallet claim v2 (0.9.2): the wallet's relay claim for the life of a pairing. HMAC-SHA256 keyed by the ECDH point of
 * the two pairing keys (compressed), over "bwallet-pair-wallet-claim-v2|<channel>". The phone computes it from its
 * pairing key and the QR's site key; the site from its pairing key and the phone's hello. Unlike walletClaimFor,
 * nothing in the QR is enough to compute it. Same bytes as bWalletX's src/pair/protocol.ts and the bwalletx CLI.
 */
export function sessionWalletClaim(mine: PrivateKey, theirs: string, channel: string): string {
  const point = mine.deriveSharedSecret(PublicKey.fromString(theirs)).encode(true) as number[];
  return b64url(new Uint8Array(Hash.sha256hmac(point, Utils.toArray(`${SESSION_CLAIM_INFO}|${channel}`, 'utf8'))));
}

/** SHA-256 (hex) of a claim: what the relay stores and what a site sends as `wc`. */
export async function claimDigest(claim: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(claim))));
}

/**
 * The relay socket URL. `claim` binds the role to this client (N3-1: a site always sends one, on every reconnect).
 * A site opening a new channel also passes `walletClaimHash` so only the phone that scanned the QR gets the wallet role;
 * a site with a v2 pairing passes its session claim's digest on every reconnect. On a wallet socket the same argument
 * goes as `nc`: the session claim digest the relay binds the wallet role to (as bWalletX's protocol.ts does).
 */
export const relaySocketUrl = (relay: string, channel: string, role: Role, expiry?: number, claim?: string, walletClaimHash?: string) => {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(relay);
  const q = new URLSearchParams({ role });
  if (expiry) q.set('e', String(expiry));
  if (claim) q.set('claim', claim);
  if (walletClaimHash) q.set(role === 'site' ? 'wc' : 'nc', walletClaimHash);
  return `${local ? 'ws' : 'wss'}://${relay}/v1/c/${channel}?${q}`;
};

/** Shared AES key + 4-digit comparison code from my private key and their public key. */
export async function deriveSession(mine: PrivateKey, theirs: string, channel: string) {
  const point = mine.deriveSharedSecret(PublicKey.fromString(theirs));
  const ikm = new Uint8Array(point.encode(true) as number[]);
  const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: fromB64url(channel), info: enc.encode(PAIR_INFO) },
      base,
      256,
    ),
  );
  const key = await crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bits));
  const code = String(((h[0] << 8) | h[1]) % 10000).padStart(4, '0');
  return { key, code };
}

/** How long one message may take to encrypt or decrypt before the next one goes. */
export const SEAL_LIMIT = { ms: 5_000 };

/** `run`, for no longer than that. `over()` says whether it has been given up: what comes after that is not used. */
async function timed<T>(run: (over: () => boolean) => Promise<T>): Promise<T> {
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      over = true;
      reject(new Error('Encryption took too long'));
    }, SEAL_LIMIT.ms);
  });
  try {
    return await Promise.race([run(() => over), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Other pages that send for the same pairing: the last number any of them took, and where ours is written down. */
export interface SharedNumbers {
  last(): number | Promise<number>;
  took(): void;
}

/**
 * One direction-aware encrypted pipe. `me` is the sender role used in the AAD.
 *
 * The other side takes frames in the order of their numbers, and encrypting takes a different time for each. So each
 * direction has one queue: a frame gets its number, is encrypted and is handed over before the next one starts. A
 * frame that fails, or takes too long, uses up its number (a gap is fine) and never holds up the ones after it.
 */
export class Sealer {
  private sent = 0;
  private lastSeen = 0;
  private queue: { out: Promise<unknown>; in: Promise<unknown> } = { out: Promise.resolve(), in: Promise.resolve() };
  /** Set when the pairing is stored where another page can use it too (two tabs of one site). */
  shared?: SharedNumbers;
  constructor(
    private key: CryptoKey,
    private me: Role,
  ) {}

  private next<T>(way: 'out' | 'in', run: () => Promise<T>): Promise<T> {
    const mine = this.queue[way].then(run);
    this.queue[way] = mine.catch(() => undefined);
    return mine;
  }

  /**
   * Seal `msg` and hand the frame to `put`, in the order `send` was called. `put` must send it (or decide not to)
   * there and then: it is the only place where the order is certain. Rejects with what the encryption or `put` threw.
   */
  send(msg: PairMessage, put: (frame: SealedFrame) => void): Promise<void> {
    return this.next('out', async () => {
      for (let i = 0; i < 5; i++) {
        const frame = await timed((over) => this.encrypt(msg, over));
        // Another page took a later number meanwhile, and may have sent it: this one would come too late. A new number.
        if (this.shared && (await timed(async () => this.shared!.last())) > frame.s) continue;
        return put(frame);
      }
      throw new Error('Another page is sending for this pairing');
    });
  }

  /** The frame alone. To send it over a socket use `send`. */
  seal(msg: PairMessage): Promise<SealedFrame> {
    return this.next('out', () => timed((over) => this.encrypt(msg, over)));
  }

  private async encrypt(msg: PairMessage, over: () => boolean): Promise<SealedFrame> {
    const last = this.shared ? await this.shared.last() : 0;
    if (over()) throw new Error('Encryption took too long');
    const s = (this.sent = Math.max(this.sent, last) + 1);
    this.shared?.took(); // before it is used
    const n = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: n, additionalData: enc.encode(`${this.me}|${s}`) },
        this.key,
        enc.encode(JSON.stringify(msg)),
      ),
    );
    return { s, n: b64(n), d: b64(ct) };
  }

  /** Decrypts a frame from the other side; null for replays, reflections or tampering. One at a time, as they came. */
  open(f: SealedFrame): Promise<PairMessage | null> {
    return this.next('in', async () => {
      if (!Number.isInteger(f.s) || f.s <= this.lastSeen) return null;
      const from: Role = this.me === 'site' ? 'wallet' : 'site';
      try {
        const pt = await timed(async () =>
          crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: fromB64(f.n), additionalData: enc.encode(`${from}|${f.s}`) },
            this.key,
            fromB64(f.d),
          ),
        );
        this.lastSeen = Math.max(this.lastSeen, f.s);
        return JSON.parse(dec.decode(pt)) as PairMessage;
      } catch {
        return null;
      }
    });
  }

  /** For resuming a session after a reload: continue counters where they were (never further back). */
  get counters() {
    return { sent: this.sent, lastSeen: this.lastSeen };
  }
  restore(c: { sent: number; lastSeen: number }) {
    this.sent = Math.max(this.sent, c.sent);
    this.lastSeen = Math.max(this.lastSeen, c.lastSeen);
  }
}

export const isSealed = (x: unknown): x is SealedFrame =>
  !!x && typeof x === 'object' && 'd' in x && 'n' in x && 's' in x;

/**
 * The wallet's return (0.9.0, bWalletX 5.2.61+): it opens `<ret>#bwx=ok&rid=<rid>&wk=<its pairing key>&f=<frame>`,
 * where `f` is its sealed `ready` (base64url of the frame's JSON). The fragment is a CLAIM, not proof: the link carries
 * the channel, the site's pairing key and the rid, so anyone holding the link can build one with their own key. A
 * page uses it only once the relay's wallet says hello with the same `wk` (or a relay frame opens under it); it then
 * saves the tab from waiting for frames the relay already handed to the frozen tab.
 * A wallet without `wk`/`f` (older builds that return) sends `#bwx=ok&rid=<rid>` only; the relay carries the rest.
 */
export type ReturnFragment = { rid: string; wk?: string; f?: SealedFrame };

export function parseReturnFragment(hash: string): ReturnFragment | null {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  if (q.get('bwx') !== 'ok') return null;
  const rid = q.get('rid') ?? '';
  if (!RID_RE.test(rid)) return null;
  const out: ReturnFragment = { rid };
  const wk = q.get('wk') ?? '';
  const f = q.get('f') ?? '';
  if (/^0[23][0-9a-f]{64}$/i.test(wk) && f && f.length <= 8192) {
    try {
      const frame = JSON.parse(new TextDecoder().decode(fromB64url(f))) as unknown;
      if (isSealed(frame)) Object.assign(out, { wk, f: frame });
    } catch {
      /* no frame: the relay carries the ready */
    }
  }
  return out;
}

/** What the wallet puts after `#` (exported for wallets and tests). */
export function returnFragment(rid: string, wk?: string, f?: SealedFrame): string {
  const q = new URLSearchParams({ bwx: 'ok', rid });
  if (wk && f) {
    q.set('wk', wk);
    q.set('f', b64url(new TextEncoder().encode(JSON.stringify(f))));
  }
  return q.toString();
}

/**
 * The sign-in text, exactly as createChallenge (server.ts loginMessage) and bWalletX (pairLogin.ts) build it, with
 * the expiry as its ISO string. A challenge folded into a pairing link must be this text: the wallet rebuilds it from
 * the link's `ln`/`lx` and the relay's origin, and signs only that.
 */
export const loginMessageFor = (origin: string, nonce: string, expiresIso: string) =>
  [
    `Sign in to ${new URL(origin).host} with bWallet`,
    '',
    'This proves you hold this wallet. It does not spend anything.',
    '',
    `Origin: ${origin}`,
    `Nonce: ${nonce}`,
    `Expires: ${expiresIso}`,
  ].join('\n');

