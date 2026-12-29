// @vitest-environment happy-dom
/** 0.9.11: who tells the wallet about a Disconnect. The badge menu always (it is a press); React only with { wallet: true }. */
import { act, createElement, type MouseEventHandler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BwalletxSignin, BwalletXProvider, useBwalletX, type BwalletXContextValue } from '../src/react';

const KEY = '02' + 'ab'.repeat(32);
let root: Root;
let value: BwalletXContextValue;
let signedIn = true;
let posted: unknown[][];
const logouts = () => vi.mocked(fetch).mock.calls.filter(([u]) => u === '/logout').length;
const told = () => posted.filter(([m]) => (m as { type?: string })?.type === 'bwallet:disconnect');

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  signedIn = true;
  posted = [];
  vi.spyOn(window, 'postMessage').mockImplementation(((...a: unknown[]) => void posted.push(a)) as typeof window.postMessage);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/logout') signedIn = false;
    return new Response(JSON.stringify(url === '/session' && signedIn ? { identityKey: KEY, handle: '$alice' } : {}));
  }));
  const Page = () => {
    value = useBwalletX();
    return createElement(BwalletxSignin, { lookupUrl: 'off' });
  };
  const at = document.body.appendChild(document.createElement('div'));
  root = createRoot(at);
  await act(async () => root.render(createElement(BwalletXProvider, { sessionUrl: '/session', logoutUrl: '/logout', children: createElement(Page) })));
  await act(async () => void (await vi.waitFor(() => expect(value.status).toBe('connected'))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('React disconnect()', () => {
  it('ends the session and posts nothing', async () => {
    await act(() => value.disconnect());
    expect([value.status, logouts(), told()]).toEqual(['idle', 1, []]);
  });

  it('nor when it is used straight as onClick, whatever the event carries', async () => {
    const onClick: MouseEventHandler = value.disconnect; // and this must keep compiling
    await act(async () => void (await onClick(Object.assign(new MouseEvent('click'), { wallet: 'true' }) as never)));
    expect([value.status, told()]).toEqual(['idle', []]);
    await act(() => value.disconnect({ wallet: false }));
    expect(told()).toEqual([]);
  });

  it('with { wallet: true } it does both, and posts once', async () => {
    await act(() => value.disconnect({ wallet: true }));
    expect([value.status, logouts(), told()]).toEqual(['idle', 1, [[{ type: 'bwallet:disconnect' }, location.origin]]]);
  });
});

describe('Disconnect in the badge menu', () => {
  const press = () => {
    document.querySelector<HTMLElement & { button: HTMLButtonElement }>('bwalletx-signin')!.button.click();
    const items = document.querySelector('[data-bwalletx-menu]')!.shadowRoot!.querySelectorAll<HTMLButtonElement>('.item');
    Array.from(items).find((b) => b.textContent === 'Disconnect')!.click();
  };

  it('inside the provider: once, and the session ends once', async () => {
    await act(async () => press());
    await act(async () => void (await vi.waitFor(() => expect(value.status).toBe('idle'))));
    expect([logouts(), told().length]).toEqual([1, 1]);
  });

  it('on its own: once; signOut() from the page’s own code posts nothing', async () => {
    await act(async () => root.render(null));
    const mount = async () => {
      const e = document.createElement('bwalletx-signin') as HTMLElement & { state: string; signOut(): Promise<void> };
      for (const [k, v] of Object.entries({ 'session-url': '/session', 'logout-url': '/logout', 'lookup-url': 'off' })) e.setAttribute(k, v);
      document.body.append(e);
      await vi.waitFor(() => expect(e.state).toBe('signed-in'));
      return e;
    };
    const one = await mount();
    await one.signOut();
    expect([one.state, told()]).toEqual(['signed-out', []]);
    one.remove();
    signedIn = true;
    const two = await mount();
    press();
    await vi.waitFor(() => expect(two.state).toBe('signed-out'));
    expect(told()).toHaveLength(1);
  });
});
