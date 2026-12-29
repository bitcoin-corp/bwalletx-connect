/**
 * Addresses that come from a manifest, a server or an attribute, checked before the page goes there or shows them. They
 * are resolved the way the browser would, so spaces, tabs, line ends and capitals can't hide a scheme.
 */
function resolve(address: unknown, base: string): URL | null {
  if (typeof address !== 'string' || !address) return null;
  try {
    return new URL(address, base);
  } catch {
    return null;
  }
}
const here = () => (typeof location === 'undefined' ? '' : location.href);

/** A page of this site over http(s), as a full address. Null for anything else: javascript:, data:, blob:, another site. */
export function pageAddress(address: unknown, base = here()): string | null {
  const u = resolve(address, base);
  return u && /^https?:$/.test(u.protocol) && u.origin === resolve(base, base)?.origin ? u.href : null;
}

const LOCAL = /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/;
/**
 * A picture: https, or data:image/. Null for anything else, but this site's own over http while it runs on this computer.
 * base: what a relative address follows, when that isn't the page's own address (`page`).
 */
export function pictureAddress(address: unknown, base = here(), page = base): string | null {
  const u = resolve(address, base);
  if (!u) return null;
  const ok = u.protocol === 'https:' || /^data:image\/[a-z0-9.+-]+[;,]/i.test(u.href) || (u.protocol === 'http:' && LOCAL.test(u.hostname) && u.origin === resolve(page, page)?.origin);
  return ok ? u.href : null;
}
