import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PrivateKey } from '@bsv/sdk';
import { WebSocket } from 'ws';
import { pairBwalletX, restorePairing, type PairStorage, type PairingOptions, type SocketLike } from '../src/pair';
import { createRelay } from './fixtures/relay.mjs';
import { fakePhone, type FakePhoneOptions } from './phone';

export const ORIGIN = 'https://example.com';
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const until = async (ok: () => unknown, ms = 5000) => {
  for (const end = Date.now() + ms; !ok(); await wait(5)) if (Date.now() > end) throw new Error('timed out waiting');
};
export const memory = () => {
  const m = new Map<string, string>();
  const storage: PairStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  return { m, storage, stored: () => JSON.parse(m.get('bwalletx.connect.pairing.v1')!) as { c: string; sent: number; pairedAt: number } };
};

/** The relay's own code on this computer, with every connection of the site's side written down. */
export async function relayHere() {
  const server = createServer();
  let ahead = 0;
  const relay = createRelay({ server, legacyUntil: 0, now: () => Date.now() + ahead });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const site: { url: string; ws: WebSocket; closed?: number; errors: string[] }[] = [];
  const open: WebSocket[] = [];
  const route = (url: string) => {
    const u = new URL(url);
    u.protocol = 'ws:';
    u.host = host;
    return u.toString();
  };
  const make = (url: string, role: 'site' | 'wallet') => {
    const ws = new WebSocket(route(url), role === 'site' ? { origin: ORIGIN } : {});
    ws.on('error', () => {});
    open.push(ws);
    if (role === 'site') {
      const one: (typeof site)[number] = { url, ws, errors: [] };
      ws.on('close', (code) => (one.closed = code));
      ws.on('message', (d) => {
        const f = JSON.parse(String(d)) as { t?: string; error?: string };
        if (f.t === 'relay' && f.error) one.errors.push(f.error);
      });
      site.push(one);
    }
    return ws as unknown as SocketLike;
  };
  return {
    site,
    siteSocket: (url: string) => make(url, 'site'),
    phoneSocket: (url: string) => make(url, 'wallet'),
    later: (ms: number) => void (ahead += ms),
    async stop() {
      open.forEach((w) => w.terminate());
      relay.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

/** A pairing over that relay, and more tabs of the same site. */
export async function pairedHere(relay: Awaited<ReturnType<typeof relayHere>>, o: FakePhoneOptions & { root?: PrivateKey } = {}, more: Partial<PairingOptions> = {}, mem = memory()) {
  let phone!: ReturnType<typeof fakePhone>;
  const options = { storage: mem.storage, socket: relay.siteSocket, callTimeoutMs: 20_000, ...more };
  const A = await pairBwalletX({
    origin: ORIGIN,
    onCode: () => {},
    // At once: the link is only given out when a wallet can use it.
    onLink: (link) => (phone = fakePhone(link, relay.phoneSocket, o.root ?? PrivateKey.fromRandom(), { v2: true, ...o })),
    ...options,
  });
  const tab = async () => (await restorePairing(options))!;
  const answer = async (i: number, result: unknown) => phone.ws!.send(JSON.stringify(await phone.sealer!.seal({ t: 'res', id: phone.ids[i]!, result })));
  /** The answer to the nth payment, whatever else was asked. */
  const pays = (n: number, result: unknown) => answer(phone.requests.flatMap((r, i) => (r === 'createAction' ? [i] : []))[n]!, result);
  return { ...mem, phone, A, tab, answer, pays };
}
