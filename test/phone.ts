import { Hash, PrivateKey, ProtoWallet, Utils } from '@bsv/sdk';
import {
  Sealer,
  claimDigest,
  deriveSession,
  isSealed,
  loginMessageFor,
  parsePairUrl,
  relaySocketUrl,
  returnFragment,
  sessionWalletClaim,
  type PairMessage,
  type SealedFrame,
} from '../src/protocol';
import type { SocketFactory, SocketLike } from '../src/pair';

/** walletClaimFor (protocol.ts), at once: the wallet's claim on the channel, made from what is in the QR. */
const qrClaim = (channel: string, sitePub: string) =>
  Utils.toBase64(Hash.sha256(Utils.toArray(`bwallet-pair-wallet-claim-v1|${channel}|${sitePub}`, 'utf8')))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const digest = (claim: string) => Utils.toHex(Hash.sha256(Utils.toArray(claim, 'utf8')));

export interface FakePhoneOptions {
  /** Derive the session first, then send hello and the sealed ready in the same tick (worst case for the site). */
  burst?: boolean;
  /**
   * bWalletX 5.2.61+: sign the link's sign-in (ln/lx) with Connect. The signature goes ONLY in the return fragment's
   * sealed ready; over the relay the ready says `ls: 1` ("signed in, see the return") and carries no signature.
   */
  fold?: boolean;
  /** An old/hostile wallet that puts the signature in the RELAY ready (sites must ignore it). */
  loginOverRelay?: boolean;
  /** Don't Connect on join; call phone.connect() later (the user is reading the card). */
  manual?: boolean;
  /** createAction is recorded but never answered (the payment sheet is still up). */
  slowActions?: boolean;
  /** These actions are recorded but never answered (their sheet is still up). */
  slow?: string[];
  /** A wallet that knows createActionFor and signActionFor, and says so in every sealed ready. Any other one refuses them. */
  forAccount?: boolean | (() => boolean);
  /** A plaintext hello that says so (nobody may trust that). */
  helloForAccount?: boolean;
  /** The wallet answers these with this error. */
  refuse?: Record<string, { code: string; message: string }>;
  /** bWalletX 5.2.61+ (wallet claim v2): every ready names the session claim's digest (`wcv: 2, nc`). */
  v2?: boolean;
  /** A plaintext hello that says `wcv: 2` (a site must not trust it: only the sealed ready's `nc` counts). */
  helloWcv?: boolean;
  /** The `nc` the readies name, instead of the real session claim's digest (a wallet the site must not believe). */
  wrongNc?: string;
  /** The identity key it says is its own, instead of the one it signs with. */
  claims?: string;
}

/**
 * A simulated bWalletX phone: what src/mobile/pair/sessions.ts does on scan and Connect. Like the real wallet it
 * says hello and ready again when the site rejoins, and answers a repeated request id with the stored answer.
 */
export function fakePhone(link: string, socket: SocketFactory, root: PrivateKey, opts: FakePhoneOptions = {}) {
  const l = parsePairUrl(link);
  const P = PrivateKey.fromRandom();
  let pw = new ProtoWallet(root) as unknown as Record<string, (a: unknown) => Promise<unknown>>;
  const answers = new Map<string, PairMessage>();
  const state: {
    code?: string;
    ws?: SocketLike;
    sealer?: Sealer;
    /** The site said that the pairing is over. */
    closed?: boolean;
    requests: string[];
    /** Of those: their ids, and what each spend said it was for. */
    ids: string[];
    /** The requests as they came. */
    raw: Extract<PairMessage, { t: 'req' }>[];
    /** The wallet is back: its ready again. */
    ready: () => Promise<void>;
    spends: unknown[];
    readyFrame?: SealedFrame;
    /** Where the wallet would send the user back (ret + fragment), once Connected with a ret/rid link. */
    returnTo?: string;
    connect: () => Promise<void>;
    /** The person changes to this account in the wallet. */
    open: (root: PrivateKey) => void;
    hello: string;
    /** This pairing's session claim (wallet claim v2), as the phone computes it from its key and the QR's. */
    sessionClaim: string;
  } = { requests: [], ids: [], raw: [], ready: async () => {}, spends: [], hello: '', connect: async () => {}, open: (to) => void (pw = new ProtoWallet(to) as unknown as typeof pw), sessionClaim: sessionWalletClaim(P, l.k, l.c) };
  state.hello = JSON.stringify({
    t: 'hello',
    k: P.toPublicKey().toString(),
    info: { name: 'test', rdns: 'space.bwallet.mobile' },
    ...(opts.helloWcv && { wcv: 2 }),
    ...(opts.helloForAccount && { forAccount: 1 }),
  });
  const checks = () => (typeof opts.forAccount === 'function' ? opts.forAccount() : opts.forAccount);
  /** What bWalletX 5.2.61+ adds to every ready (readyFor in sessions.ts). */
  const v2Fields = async () =>
    ({ ...(opts.v2 && { wcv: 2 as const, nc: opts.wrongNc ?? (await claimDigest(state.sessionClaim)) }), ...(checks() && { forAccount: 1 as const }) });

  state.ready = async () => state.ws!.send(JSON.stringify(await state.sealer!.seal({ t: 'ready', ...(await v2Fields()) } as PairMessage)));

  const folded = () => !!((opts.fold || opts.loginOverRelay) && l.ln && l.lx);
  /** The relay's ready. */
  const relayReady = async (): Promise<PairMessage> =>
    opts.loginOverRelay ? loginReady() : folded() ? ({ t: 'ready', ls: 1, ...(await v2Fields()) } as PairMessage) : { t: 'ready', ...(await v2Fields()) };
  /** The ready with the signature, for the return fragment only. */
  const loginReady = async (): Promise<PairMessage> => {
    if (!folded()) return { t: 'ready', ...(await v2Fields()) };
    const message = loginMessageFor(l.o, l.ln!, l.lx!);
    const { signature } = (await pw.createSignature({
      protocolID: [2, 'bwallet sign in'],
      keyID: l.ln,
      counterparty: 'anyone',
      data: Array.from(new TextEncoder().encode(message)),
    })) as { signature: number[] };
    return { t: 'ready', ...(await v2Fields()), login: { k: opts.claims ?? root.toPublicKey().toString(), sig: Utils.toHex(signature) } };
  };
  /** Seal the relay ready, then (folded) the fragment's ready with the signature, which gets the HIGHER seq. */
  const readyFrames = async () => {
    const relayFrame = await state.sealer!.seal(await relayReady());
    const returnFrame = opts.fold && folded() ? await state.sealer!.seal(await loginReady()) : relayFrame;
    return { relayFrame, returnFrame };
  };

  state.connect = async () => {
    const ws = state.ws!;
    const { relayFrame, returnFrame } = await readyFrames();
    state.readyFrame = relayFrame;
    if (ws.readyState === 1) ws.send(JSON.stringify(relayFrame));
    if (l.ret && l.rid) state.returnTo = `${l.ret}#${returnFragment(l.rid, P.toPublicKey().toString(), returnFrame)}`;
  };

  const serve = (ws: SocketLike) => {
    ws.onmessage = async (ev) => {
      const f = JSON.parse(String(ev.data));
      if (f.t === 'relay' && f.verifiedOrigin && !state.sealer) {
        if (f.verifiedOrigin !== l.o) throw new Error('origin mismatch');
        if (opts.burst) {
          const s = await deriveSession(P, l.k, l.c);
          state.code = s.code;
          state.sealer = new Sealer(s.key, 'wallet');
          // Seal ready BEFORE saying hello, then send both in the same tick.
          const { relayFrame, returnFrame } = await readyFrames();
          state.readyFrame = relayFrame;
          ws.send(state.hello);
          ws.send(JSON.stringify(relayFrame));
          if (l.ret && l.rid) state.returnTo = `${l.ret}#${returnFragment(l.rid, P.toPublicKey().toString(), returnFrame)}`;
        } else {
          ws.send(state.hello);
          const s = await deriveSession(P, l.k, l.c);
          state.code = s.code;
          state.sealer = new Sealer(s.key, 'wallet');
          if (!opts.manual) await state.connect();
        }
        return;
      }
      // The site's tab came back: hello again (its key may have been lost with a frozen socket), and ready if Connected.
      if (f.t === 'relay' && f.peer === 'joined' && f.role === 'site' && state.sealer) {
        ws.send(state.hello);
        if (state.readyFrame) ws.send(JSON.stringify(await state.sealer.seal(await relayReady())));
        return;
      }
      if (!state.sealer || !isSealed(f)) return;
      const m = (await state.sealer.open(f)) as PairMessage | null;
      if (m?.t === 'close') state.closed = true;
      if (m?.t !== 'req') return;
      // A repeated id gets the stored answer, sealed afresh (bWalletX ReplyBook: never run twice).
      const seen = answers.get(m.id);
      if (seen) return ws.send(JSON.stringify(await state.sealer.seal(seen)));
      state.requests.push(m.action);
      state.ids.push(m.id);
      state.raw.push(m);
      const pays = /^(create|sign)Action(For)?$/.test(m.action);
      if (m.forAccount !== undefined && !m.action.endsWith('For')) throw new Error('forAccount with an action every wallet knows');
      if (pays && m.action.endsWith('For')) {
        const refuse = async (code: string, message: string) => ws.send(JSON.stringify(await state.sealer!.seal({ t: 'res', id: m.id, error: { code, message } } as PairMessage)));
        if (!checks()) return refuse('ERR_UNSUPPORTED_REQUEST', `Unknown action ${m.action}`);
        if (!/^0[23][0-9a-f]{64}$/.test(m.forAccount ?? '')) return refuse('ERR_INVALID_REQUEST', 'forAccount is not an identity key');
        if (!Number.isInteger(m.until) || m.until! <= 0 || m.until! >= 100_000_000_000) return refuse('ERR_INVALID_REQUEST', 'until is not in seconds');
        if (m.forAccount !== ((await pw.getPublicKey!.call(pw, { identityKey: true })) as { publicKey: string }).publicKey) return refuse('ANOTHER_WALLET', 'Another account is open in this wallet.');
        if (Date.now() > (m.until! + 60) * 1000) return refuse('EXPIRED', 'The site has stopped waiting.');
      }
      if (m.action.startsWith('createAction')) state.spends.push((m.params as { description?: unknown }).description);
      if (opts.slowActions && m.action.startsWith('createAction')) return;
      if (opts.slow?.includes(m.action)) return;
      if (opts.refuse?.[m.action]) return ws.send(JSON.stringify(await state.sealer.seal({ t: 'res', id: m.id, error: opts.refuse[m.action] } as PairMessage)));
      // ProtoWallet has no createAction: answer a spend with a stand-in txid.
      const result = pays ? { txid: '00'.repeat(32) } : m.action === 'isAuthenticated' ? { authenticated: true } : await pw[m.action].call(pw, m.params);
      const res: PairMessage = { t: 'res', id: m.id, result };
      answers.set(m.id, res);
      ws.send(JSON.stringify(await state.sealer.seal(res)));
    };
  };
  // The relay lets a wallet in only with the claim the QR gives it; a newer wallet names its session's claim too.
  state.ws = socket(relaySocketUrl(l.r, l.c, 'wallet', undefined, qrClaim(l.c, l.k), opts.v2 ? digest(state.sessionClaim) : undefined));
  serve(state.ws);
  return state;
}
