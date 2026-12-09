import { describe, expect, it, vi } from 'vitest';

const pair = vi.hoisted(() => ({ restorePairing: vi.fn(), pairBwalletX: vi.fn() }));
vi.mock('../src/pair', async (orig) => ({ ...(await orig<object>()), ...pair }));

import { pairingOption } from '../src/wallets';

const KEY = '02' + 'ab'.repeat(32);
const card = () => ({ onLink: () => undefined, onCode: () => undefined, close: vi.fn() });

describe('pairing card closes when connect settles (0.9.5)', () => {
  it('closes after a new pairing signs in', async () => {
    const p = card();
    pair.restorePairing.mockResolvedValueOnce(null);
    pair.pairBwalletX.mockResolvedValueOnce({ signedIn: { identityKey: KEY, signature: [], nonce: 'n' } });
    const r = await pairingOption(() => p).connect();
    expect(r.identityKey).toBe(KEY);
    expect(p.close).toHaveBeenCalledTimes(1);
  });

  it('closes when pairing fails', async () => {
    const p = card();
    pair.restorePairing.mockResolvedValueOnce(null);
    pair.pairBwalletX.mockRejectedValueOnce(new Error('cancelled'));
    await expect(pairingOption(() => p).connect()).rejects.toThrow('cancelled');
    expect(p.close).toHaveBeenCalledTimes(1);
  });

  it('works with pairing options that have no close()', async () => {
    pair.restorePairing.mockResolvedValueOnce({ signedIn: { identityKey: KEY, signature: [], nonce: 'n' } });
    const r = await pairingOption({ onLink: () => undefined, onCode: () => undefined }).connect();
    expect(r.identityKey).toBe(KEY);
  });
});
