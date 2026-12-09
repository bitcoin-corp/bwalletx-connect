// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

describe('the hosted seam on a server (SSR, route handlers)', () => {
  it('never touches window or document and always runs the bundle', async () => {
    // No window here: any real access during import or a call would throw a ReferenceError.
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const rt = await import('../src/runtime.js');
    await import('../src/index.js');
    expect(timer).not.toHaveBeenCalled(); // nothing scheduled on import
    rt.configureConnect({ hosted: true }); // even when asked for
    rt.startHosted();
    const bundled = vi.fn(async () => 'bundled');
    await expect(rt.viaHosted('demo', bundled)()).resolves.toBe('bundled');
    expect(bundled).toHaveBeenCalledOnce();
    expect(rt.connectRuntime()).toMatchObject({ using: 'bundled', load: 'off' });
    expect(rt.registerHostedCopy({})).toBe(false);
    expect('window' in globalThis).toBe(false);
  });
});
