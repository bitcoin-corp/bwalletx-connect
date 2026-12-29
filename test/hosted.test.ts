// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHANNEL, DEFAULT_HOST, HOSTED_GLOBAL, HOSTED_TIMEOUT_MS, _resetHostedRuntime, afterHostedSettles, channelOf, compareVersions,
  configureConnect, connectRuntime, keepBundled, registerHostedCopy, startHosted, viaHosted,
} from '../src/runtime.js';
import { VERSION } from '../src/version.js';
import { AccessError, MetanetUnreachableError, PaymentError, pay } from '../src/index.js';

const w = window as unknown as Record<string, unknown>;
let scripts: HTMLScriptElement[] = [];

/** What the hosted channel file does when it runs: announce itself. */
function arrive(version: string, api: Record<string, unknown>, channel = CHANNEL) {
  w[HOSTED_GLOBAL] = { version, channel, api };
  scripts[0]!.dispatchEvent(new Event('load'));
}

const newer = () => {
  const [a, b, c] = VERSION.split('.').map(Number);
  return `${a}.${b}.${c! + 1}`;
};

beforeEach(() => {
  _resetHostedRuntime();
  document.documentElement.removeAttribute('data-bwalletx-hosted');
  scripts = [];
  // Never fetch: keep the element out of the DOM and fire its events by hand.
  vi.spyOn(document.head, 'appendChild').mockImplementation((n) => {
    scripts.push(n as HTMLScriptElement);
    return n;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('channels and versions', () => {
  it('0.x channels are major.minor, from 1.0 the major', () => {
    expect(channelOf('0.9.6')).toBe('v0.9');
    expect(channelOf('0.10.0')).toBe('v0.10');
    expect(channelOf('1.4.2')).toBe('v1');
    expect(CHANNEL).toBe(channelOf(VERSION));
  });

  it('orders versions numerically, pre-releases first', () => {
    expect(compareVersions('0.9.10', '0.9.9')).toBe(1);
    expect(compareVersions('0.9.6', '0.9.6')).toBe(0);
    expect(compareVersions('0.9.7-canary.1', '0.9.7')).toBe(-1);
    expect(compareVersions('0.9.7-canary.1', '0.9.6')).toBe(1);
  });

  it('VERSION matches package.json', () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});

describe('the hosted seam', () => {
  it('loads the channel file once, async, cross-origin, from the default host', () => {
    configureConnect({ hosted: true });
    startHosted();
    startHosted();
    expect(scripts).toHaveLength(1);
    expect(scripts[0]!.src).toBe(`${DEFAULT_HOST}/${CHANNEL}/connect.js`);
    expect(scripts[0]!.async).toBe(true);
    expect(scripts[0]!.crossOrigin).toBe('anonymous');
  });

  it('uses a newer hosted copy on the same channel', async () => {
    configureConnect({ hosted: true });
    startHosted();
    const hosted = vi.fn(async () => 'hosted');
    arrive(newer(), { demo: hosted });
    const f = viaHosted('demo', async (..._args: number[]) => 'bundled');
    await expect(f(1, 2)).resolves.toBe('hosted');
    expect(hosted).toHaveBeenCalledWith(1, 2);
    expect(connectRuntime()).toMatchObject({ using: 'hosted', hostedVersion: newer(), channel: CHANNEL });
  });

  it("routes the package's own flow exports (pay) through it", async () => {
    configureConnect({ hosted: true });
    startHosted();
    const hostedPay = vi.fn(async () => ({ txid: 'hosted' }));
    arrive(newer(), { pay: hostedPay });
    const src = {} as Parameters<typeof pay>[0];
    await expect(pay(src, { to: 'a@b.c', sats: 1 } as Parameters<typeof pay>[1])).resolves.toEqual({ txid: 'hosted' });
    expect(hostedPay).toHaveBeenCalledOnce();
  });

  it('ignores an older or equal hosted copy', async () => {
    for (const v of ['0.9.0', VERSION]) {
      _resetHostedRuntime();
      scripts = [];
      configureConnect({ hosted: true });
      startHosted();
      const hosted = vi.fn(async () => 'hosted');
      arrive(v, { demo: hosted });
      await expect(viaHosted('demo', async () => 'bundled')()).resolves.toBe('bundled');
      expect(hosted).not.toHaveBeenCalled();
    }
  });

  it('ignores a newer copy on another channel', async () => {
    configureConnect({ hosted: true });
    startHosted();
    const hosted = vi.fn(async () => 'hosted');
    arrive('1.0.0', { demo: hosted }, 'v1');
    await expect(viaHosted('demo', async () => 'bundled')()).resolves.toBe('bundled');
    expect(hosted).not.toHaveBeenCalled();
  });

  it('falls back on a timeout, and stays bundled when the script turns up late', async () => {
    vi.useFakeTimers();
    configureConnect({ hosted: true });
    startHosted();
    const f = viaHosted('demo', async () => 'bundled');
    const first = f(); // waits for the load to settle
    await vi.advanceTimersByTimeAsync(HOSTED_TIMEOUT_MS);
    await expect(first).resolves.toBe('bundled');
    const hosted = vi.fn(async () => 'hosted');
    arrive(newer(), { demo: hosted });
    await expect(f()).resolves.toBe('bundled');
    expect(hosted).not.toHaveBeenCalled();
    expect(connectRuntime()).toMatchObject({ using: 'bundled', load: 'failed' });
  });

  it('falls back on a load error (offline, CSP, 404)', async () => {
    configureConnect({ hosted: true });
    startHosted();
    scripts[0]!.dispatchEvent(new Event('error'));
    await expect(viaHosted('demo', async () => 'bundled')()).resolves.toBe('bundled');
    expect(connectRuntime().using).toBe('bundled');
  });

  it('falls back when the script cannot even be added (partial DOM), and never leaves callers waiting', async () => {
    configureConnect({ hosted: true });
    vi.spyOn(document, 'createElement').mockImplementation(() => {
      throw new TypeError('document.createElement is not a function');
    });
    expect(() => startHosted()).not.toThrow();
    expect(connectRuntime().load).toBe('failed');
    await expect(viaHosted('demo', async () => 'bundled')()).resolves.toBe('bundled');
    expect(connectRuntime().using).toBe('bundled');
  });

  it('waits for an in-flight load on the first call, then never again', async () => {
    configureConnect({ hosted: true });
    startHosted();
    const f = viaHosted('demo', async () => 'bundled');
    const first = f();
    arrive(newer(), { demo: async () => 'hosted' });
    await expect(first).resolves.toBe('hosted');
    // Locked: a sync flow answers in the same tick.
    expect(viaHosted('sync', () => 'bundled', 'now')()).toBe('bundled'); // hosted has no "sync": bundled stands in
    expect(viaHosted('demo', () => 'bundled', 'now')()).toBeInstanceOf(Promise);
  });

  it('one page, one copy: the first call decides', async () => {
    configureConnect({ hosted: true });
    startHosted();
    expect(viaHosted('demo', () => 'bundled', 'now')()).toBe('bundled'); // nothing loaded yet
    arrive(newer(), { demo: () => 'hosted' });
    expect(viaHosted('demo', () => 'bundled', 'now')()).toBe('bundled');
  });

  it('peek uses the hosted copy without locking the page', () => {
    configureConnect({ hosted: true });
    startHosted();
    expect(viaHosted('warm', () => 'bundled', 'peek')()).toBe('bundled');
    expect(connectRuntime().using).toBeUndefined();
    arrive(newer(), { warm: () => 'hosted' });
    expect(viaHosted('warm', () => 'bundled', 'peek')()).toBe('hosted');
    expect(connectRuntime().using).toBeUndefined();
  });

  it('a configured host and the canary channel', () => {
    configureConnect({ hosted: true, host: 'https://cdn.example.com/', canary: true });
    startHosted();
    expect(scripts[0]!.src).toBe('https://cdn.example.com/canary/connect.js');
    expect(() => configureConnect({ host: 'http://evil.example.com' })).toThrow(TypeError);
  });

  it('bundled elements keep the page on the bundle', async () => {
    configureConnect({ hosted: true });
    keepBundled();
    startHosted();
    expect(scripts).toHaveLength(0);
    await expect(viaHosted('demo', async () => 'bundled')()).resolves.toBe('bundled');
  });

  it("a return from the wallet app keeps the page on the bundle (it took the hash)", async () => {
    configureConnect({ hosted: true });
    history.replaceState(null, '', '/play#bwx=ok&s=abc');
    vi.resetModules();
    await import('../src/pair.js');
    expect(location.hash).toBe('');
    startHosted();
    expect(scripts).toHaveLength(0);
    expect(connectRuntime().using).toBe('bundled');
  });

  it('afterHostedSettles runs at once when nothing is loading, else after the load', async () => {
    const ran = vi.fn();
    afterHostedSettles(ran); // env says off: at once
    expect(ran).toHaveBeenCalledOnce();
    _resetHostedRuntime();
    configureConnect({ hosted: true });
    const later = vi.fn();
    afterHostedSettles(later);
    expect(later).not.toHaveBeenCalled();
    scripts[0]!.dispatchEvent(new Event('error'));
    await Promise.resolve();
    expect(later).toHaveBeenCalledOnce();
  });
});

describe('opting out', () => {
  it('hosted: false', async () => {
    configureConnect({ hosted: false });
    startHosted();
    expect(scripts).toHaveLength(0);
    w[HOSTED_GLOBAL] = { version: newer(), channel: CHANNEL, api: { demo: async () => 'hosted' } };
    await expect(viaHosted('demo', async () => 'bundled')()).resolves.toBe('bundled');
  });

  it('<html data-bwalletx-hosted="off">', async () => {
    vi.stubEnv('BWALLETX_CONNECT_HOSTED', '');
    document.documentElement.setAttribute('data-bwalletx-hosted', 'off');
    startHosted();
    expect(scripts).toHaveLength(0);
    await expect(viaHosted('demo', async () => 'bundled')()).resolves.toBe('bundled');
    vi.unstubAllEnvs();
  });

  it('BWALLETX_CONNECT_HOSTED=off (this suite runs with it)', () => {
    expect(process.env.BWALLETX_CONNECT_HOSTED).toBe('off');
    startHosted();
    expect(scripts).toHaveLength(0);
    expect(connectRuntime().load).toBe('off');
  });

  it('with no opt-out at all it loads', () => {
    vi.stubEnv('BWALLETX_CONNECT_HOSTED', '');
    startHosted();
    expect(scripts).toHaveLength(1);
    vi.unstubAllEnvs();
  });
});

describe('the hosted build announcing itself', () => {
  it('registers, never over a newer copy, and leaves the elements to a newer bundle', () => {
    expect(registerHostedCopy({ a: 1 })).toBe(true);
    expect(w[HOSTED_GLOBAL]).toMatchObject({ version: VERSION, channel: CHANNEL });

    _resetHostedRuntime();
    w[HOSTED_GLOBAL] = { version: '9.9.9', channel: 'v9', api: {} };
    expect(registerHostedCopy({ a: 1 })).toBe(false);
    expect((w[HOSTED_GLOBAL] as { version: string }).version).toBe('9.9.9');

    _resetHostedRuntime();
    configureConnect({ hosted: true });
    startHosted(); // an npm bundle of this same version announces itself
    expect(registerHostedCopy({ a: 1 })).toBe(false);
  });
});

describe('inside the hosted copy', () => {
  // The hosted copy is built from the same source, so its api holds functions made by viaHosted too.
  it.each(['wait', 'now', 'peek'] as const)('its own functions run when the page chose it (%s)', (how) => {
    configureConnect({ hosted: true });
    startHosted();
    const own = viaHosted('demo', () => 'own', how);
    registerHostedCopy({ demo: own });
    (globalThis as unknown as Record<symbol, { lock?: string }>)[Symbol.for(`bwalletx.connect.runtime.${CHANNEL}`)]!.lock = 'hosted';
    expect(own()).toBe('own');
  });

  it('never chooses for the page, and never waits for itself to load', () => {
    configureConnect({ hosted: true });
    startHosted(); // still loading
    const own = viaHosted('demo', () => 'own');
    registerHostedCopy({ demo: own });
    expect(own()).toBe('own');
    expect(connectRuntime()).toMatchObject({ using: undefined, load: 'loading' });
  });

  it('runs its own functions, not those of a newer copy that arrived later', () => {
    const own = viaHosted('demo', () => 'own', 'now');
    registerHostedCopy({ demo: own });
    w[HOSTED_GLOBAL] = { version: newer(), channel: CHANNEL, api: { demo: () => 'later' } };
    expect(own()).toBe('own');
  });
});

describe('errors from the hosted copy', () => {
  it('still pass instanceof', () => {
    class Other extends Error {}
    const named = (name: string) => Object.assign(new Other('x'), { name });
    expect(named('PaymentError')).toBeInstanceOf(PaymentError);
    expect(named('AccessError')).toBeInstanceOf(AccessError);
    expect(named('MetanetUnreachableError')).toBeInstanceOf(MetanetUnreachableError);
    expect(named('Error')).not.toBeInstanceOf(PaymentError);
    expect(new PaymentError('NO_FUNDS' as never, 'x')).toBeInstanceOf(PaymentError);
    class Sub extends PaymentError {}
    expect(new PaymentError('NO_FUNDS' as never, 'x')).not.toBeInstanceOf(Sub);
  });
});
