import { P2PKH, PrivateKey, ProtoWallet, PublicKey, type WalletInterface } from '@bsv/sdk';
import { WALLET_FAILURES } from './wallet-errors';
import { describe, expect, it, vi } from 'vitest';
import { toAccessError } from '../src/access-client';
import { isUserRejection } from '../src/account';
import { BRC29_PROTOCOL, PaymentError, amountInSats, buyToken, pay, tip } from '../src/pay';

const me = PrivateKey.fromRandom();

function fakeWallet(createAction: WalletInterface['createAction'] = vi.fn(async () => ({ txid: 'ab'.repeat(32) }))) {
  const pw = new ProtoWallet(me);
  return {
    createAction,
    getPublicKey: (a: Parameters<WalletInterface['getPublicKey']>[0]) => pw.getPublicKey(a),
  } as unknown as WalletInterface & { createAction: ReturnType<typeof vi.fn> };
}

describe('pay', () => {
  it('pays an address with one createAction and an optional OP_RETURN memo', async () => {
    const w = fakeWallet();
    const to = PrivateKey.fromRandom().toAddress();
    const r = await pay(w, { to, sats: 1234, memo: 'hi', memoOnChain: true });
    expect(w.createAction).toHaveBeenCalledTimes(1);
    const args = w.createAction.mock.calls[0][0];
    expect(args.outputs[0]).toMatchObject({ lockingScript: new P2PKH().lock(to).toHex(), satoshis: 1234 });
    expect(args.outputs[1]).toMatchObject({ satoshis: 0, lockingScript: '006a026869' });
    expect(args.description.length).toBeGreaterThanOrEqual(5);
    expect(r).toMatchObject({ txid: 'ab'.repeat(32), sats: 1234 });
  });

  it('pays an identity key with a BRC-29 derived output and returns the remittance', async () => {
    const w = fakeWallet();
    const recipient = PrivateKey.fromRandom();
    const r = await pay(w, { to: recipient.toPublicKey().toString(), sats: 50 });
    const { derivationPrefix, derivationSuffix, senderIdentityKey } = r.remittance!;
    expect(senderIdentityKey).toBe(me.toPublicKey().toString());
    // The recipient can derive the same key from their side.
    const { publicKey } = await new ProtoWallet(recipient).getPublicKey({
      protocolID: BRC29_PROTOCOL,
      keyID: `${derivationPrefix} ${derivationSuffix}`,
      counterparty: senderIdentityKey,
      forSelf: true,
    });
    expect(r.outputs[0].script).toBe(new P2PKH().lock(PublicKey.fromString(publicKey).toHash() as number[]).toHex());
  });

  it('converts usd, and validates amounts', async () => {
    expect(await amountInSats({ usd: 0.01 }, { usdPerBsv: 50 })).toBe(20_000);
    await expect(amountInSats({ sats: 0 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(amountInSats({})).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(pay(fakeWallet(), { to: 'not a thing', sats: 1 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('resolves a paymail through the injected resolver', async () => {
    const w = fakeWallet();
    const script = new P2PKH().lock(PrivateKey.fromRandom().toAddress()).toHex();
    const r = await pay(w, { to: 'bob@example.com', sats: 10 }, { resolvePaymail: async () => ({ outputs: [{ script, satoshis: 10 }] }) });
    expect(r.outputs[0].script).toBe(script);
  });

  it('never retries: a declined or failed spend throws once', async () => {
    const declined = fakeWallet(vi.fn(async () => Promise.reject(new Error('Permission denied.'))));
    const e = await pay(declined, { to: PrivateKey.fromRandom().toAddress(), sats: 1 }).catch((x) => x);
    expect(e).toBeInstanceOf(PaymentError);
    expect(e).toMatchObject({ code: 'WALLET_REJECTED', maybeSent: false });
    expect(declined.createAction).toHaveBeenCalledTimes(1);
    const broken = fakeWallet(vi.fn(async () => Promise.reject(new Error('socket hang up'))));
    await expect(pay(broken, { to: PrivateKey.fromRandom().toAddress(), sats: 1 })).rejects.toMatchObject({ code: 'WALLET_ERROR', maybeSent: true });
    expect(broken.createAction).toHaveBeenCalledTimes(1);
  });

  describe('what the wallet’s error means', () => {
    const script = new P2PKH().lock(PrivateKey.fromRandom().toAddress()).toHex();
    const ways: [string, (w: WalletInterface) => Promise<unknown>][] = [
      ['pay', (w) => pay(w, { to: PrivateKey.fromRandom().toAddress(), sats: 1 })],
      ['tip', (w) => tip(w, { to: PrivateKey.fromRandom().toAddress(), sats: 1 })],
      ['buyToken', (w) => buyToken(w, { token: '$X', amount: 1, quote: async () => ({ outputs: [{ script, satoshis: 1 }] }) })],
    ];
    const fails = async (error: unknown) => {
      const all = [];
      for (const [, go] of ways) {
        const w = fakeWallet(vi.fn(async () => Promise.reject(error)));
        const e = (await go(w).then(() => null, (x) => x)) as PaymentError;
        expect(w.createAction).toHaveBeenCalledTimes(1);
        all.push([e.code, e.maybeSent]);
      }
      expect(new Set(all.map(String)).size).toBe(1);
      return all[0];
    };
    const coded = (message: string, code: unknown, more = {}) => Object.assign(new Error(message), { code, ...more });
    const UNCLEAR = ['ERR_UNCERTAIN_DELIVERY', 'ERR_SEND_QUEUED', 'ERR_REPEAT_PAYMENT', 'WERR_STORAGE_MAYBE_SENT'];
    const WORDS = ['The user aborted a request.', 'The operation was aborted', 'Broadcast rejected: timeout', 'Request cancelled', 'Permission denied.', 'Not enough funds', 'User denied', ''];

    for (const code of UNCLEAR)
      it(`${code}: it may have been sent, whatever the words are`, async () => {
        for (const words of WORDS) expect([words, await fails(coded(words, code))]).toEqual([words, ['WALLET_ERROR', true]]);
      });

    it('the person said no: the wallet’s code for that', async () => {
      for (const words of ['Permission denied.', 'You closed it', '']) {
        expect(await fails(coded(words, 'ERR_PERMISSION_DENIED', { status: 403, isError: true }))).toEqual(['WALLET_REJECTED', false]);
        expect(await fails(coded(words, 4001))).toEqual(['WALLET_REJECTED', false]);
      }
    });

    it('any other code is no refusal, even with the words of one', async () => {
      for (const code of ['ERR_INTERNAL', 'ERR_WALLET_UNAVAILABLE', 'ERR_BROADCAST', 5, -32603, 'ABORT_ERR', 20])
        for (const words of ['User denied the request', 'Permission denied.', 'The operation was aborted', 'insufficient funds'])
          expect([code, words, await fails(coded(words, code))]).toEqual([code, words, ['WALLET_ERROR', true]]);
    });

    it('it stopped before anything was signed, and nobody said no: the wallet’s own message, and nothing was sent', async () => {
      for (const code of ['ERR_WALLET_LOCKED', 'WERR_LOCAL_STORE_NEEDED', 'WERR_NOT_ACTIVE', 'WERR_SPENT_ELSEWHERE'])
        for (const words of WORDS) expect([code, words, await fails(coded(words, code))]).toEqual([code, words, ['WALLET_ERROR', false]]);
      const w = fakeWallet(vi.fn(async () => Promise.reject(coded('Your wallet is locked.', 'ERR_WALLET_LOCKED'))));
      await expect(pay(w, { to: PrivateKey.fromRandom().toAddress(), sats: 1 })).rejects.toThrow('Your wallet is locked.');
      for (const words of WORDS) expect(await fails(coded(words, 'WERR_INSUFFICIENT_FUNDS'))).toEqual(['INSUFFICIENT_FUNDS', false]);
    });

    it.each(WALLET_FAILURES)('a wallet in this browser: %s', async (_name, { message, ...more }, code, maybeSent) => {
      expect(await fails(Object.assign(new Error(message), more))).toEqual([code, maybeSent]);
    });

    it('no code: only the sentences that wallets refuse with', async () => {
      for (const words of ['Permission denied.', 'Permission denied by user', 'User denied reconnect', 'The user has denied the request for permission.', 'User dismissed the unlock request']) {
        expect([words, await fails(new Error(words))]).toEqual([words, ['WALLET_REJECTED', false]]);
        // As @bsv/sdk passes it on from a wallet that sent none, or one it doesn't know (code 1).
        expect([words, await fails(coded(words, 1, { isError: true }))]).toEqual([words, ['WALLET_REJECTED', false]]);
      }
      for (const words of [...WORDS.slice(0, 4), 'Broadcast failed: the node rejected the transaction', 'Transaction rejected', 'user session expired', 'fetch aborted', 'Permission denied by the storage server', 'Error: User denied, then sent', 'User denied', 'Broadcast failed: insufficient funds', 'socket hang up', ''])
        expect([words, await fails(new Error(words))]).toEqual([words, ['WALLET_ERROR', true]]);
      expect(await fails('Permission denied.')).toEqual(['WALLET_REJECTED', false]);
      expect(await fails(undefined)).toEqual(['WALLET_ERROR', true]);
    });

    it('isUserRejection reads it the same way, for a site’s own calls', () => {
      for (const code of UNCLEAR) for (const words of WORDS) expect(isUserRejection(coded(words, code))).toBe(false);
      for (const words of ['The user aborted a request.', 'Broadcast rejected: timeout', 'connect ECONNREFUSED: connection refused']) expect(isUserRejection(new Error(words))).toBe(false);
      for (const e of [coded('x', 'ERR_PERMISSION_DENIED'), coded('x', 4001), new Error('Permission denied.'), new Error('cancelled'), new Error('Pairing was declined in bWalletX'), new PaymentError('WALLET_REJECTED', 'x')]) expect(isUserRejection(e)).toBe(true);
      expect(isUserRejection(new PaymentError('WALLET_ERROR', 'The wallet doesn’t know yet: The user aborted a request.', true))).toBe(false);
      expect(toAccessError(coded('Broadcast rejected: timeout', 'ERR_UNCERTAIN_DELIVERY')).code).toBe('bad_request');
      expect(toAccessError(new Error('User rejected the request')).code).toBe('user_rejected');
    });
  });

  it('tip labels the action; a legacy payer is used as-is', async () => {
    const w = fakeWallet();
    await tip(w, { to: PrivateKey.fromRandom().toAddress(), sats: 5 });
    expect(w.createAction.mock.calls[0][0].labels).toContain('tip');
    const legacy = { pay: vi.fn(async (r: { sats: number }) => ({ txid: 'cd'.repeat(32), sats: r.sats, outputs: [] })) };
    expect(await pay(legacy, { to: '$alice', sats: 7 })).toMatchObject({ sats: 7 });
  });
});

describe('buyToken', () => {
  it('uses the quote hook, pays once and calls onPaid', async () => {
    const w = fakeWallet();
    const script = new P2PKH().lock(PrivateKey.fromRandom().toAddress()).toHex();
    const onPaid = vi.fn();
    const r = await buyToken(w, { token: '$BOASE', amount: 100, quote: async () => ({ outputs: [{ script, satoshis: 300 }, { script, satoshis: 20 }], onPaid }) });
    expect(r.sats).toBe(320);
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ txid: 'ab'.repeat(32) }));
    expect(w.createAction.mock.calls[0][0].labels).toContain('token-buy');
  });
});
