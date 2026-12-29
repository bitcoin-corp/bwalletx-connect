import { PrivateKey } from '@bsv/sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { pairBwalletX } from '../../src/pair';
import { FakeRelay } from '../fake-relay';
import { fakePhone } from '../phone';
import { allowed, extensionWallet, refused } from './wallet';

const EMPTY = {
  listOutputs: { totalOutputs: 0, outputs: [] },
  listActions: { totalActions: 0, actions: [] },
};

describe('the test wallet', () => {
  afterEach(() => void refused.splice(0));

  it('answers a look at what it holds with an empty list, as the extension', async () => {
    const ask = extensionWallet();
    expect(await ask('listOutputs', { basket: 'saves' })).toEqual(EMPTY.listOutputs);
    expect(await ask('listActions', { labels: ['saves'] })).toEqual(EMPTY.listActions);
    expect(refused).toEqual([]);
  });

  it('answers it the same way over a pairing', async () => {
    const relay = new FakeRelay();
    const wallet = await pairBwalletX({
      origin: relay.origin,
      storage: null,
      socket: relay.socket,
      onCode: () => {},
      onLink: (link) => setTimeout(() => fakePhone(link, relay.socket, PrivateKey.fromRandom()), 0),
    });
    expect(await wallet.listOutputs({ basket: 'saves' })).toEqual(EMPTY.listOutputs);
    expect(await wallet.listActions({ labels: ['saves'] })).toEqual(EMPTY.listActions);
    await wallet.forget();
  });

  it.each(['createAction', 'signAction', 'abortAction', 'internalizeAction', 'relinquishOutput', 'acquireCertificate', 'listCertificates', 'proveCertificate'])('still refuses %s', async (action) => {
    expect(allowed(action, {})).toBe(false);
    await expect(extensionWallet()(action, {})).rejects.toThrow(`doesn't do ${action}`);
    expect(refused).toEqual([action, action]);
  });
});
