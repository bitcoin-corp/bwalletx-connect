/**
 * How this package draws: createElement, createElementNS and text nodes, never markup in a string. So it works on a
 * page with `require-trusted-types-for 'script'` and needs no Trusted Types policy, and a name from a wallet, a relay or
 * a site can only ever be text.
 */
type Attrs = Record<string, string | number | boolean | null | undefined>;
type Kid = Node | string | null | undefined | false;

function fill<E extends Element>(e: E, attrs: Attrs, kids: readonly Kid[]): E {
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v === true ? '' : String(v));
  for (const k of kids) if (k !== null && k !== undefined && k !== false && k !== '') e.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
  return e;
}

/** An element. Attributes that are null, undefined or false are left out; true is an empty one. A string child is text. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  return fill(document.createElement(tag), attrs, kids);
}

/** Replace everything in `root` (older browsers have no replaceChildren). */
export function draw(root: ParentNode & Node, ...kids: Kid[]): void {
  while (root.firstChild) root.removeChild(root.firstChild);
  for (const k of kids) if (k) root.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
}

/** A drawing of ours: [tag, attributes, ...parts]. One source for the nodes we draw and the markup we export. */
export type Shape = readonly [tag: string, attrs: Readonly<Record<string, string | number>>, ...parts: Shape[]];

const SVG = 'http://www.w3.org/2000/svg';
export function svgNode([tag, attrs, ...parts]: Shape): SVGElement {
  return fill(document.createElementNS(SVG, tag) as SVGElement, attrs, parts.map(svgNode));
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** The same drawing as text, for the exports that have always been strings (markSvg, ICONS). */
export function svgText([tag, attrs, ...parts]: Shape): string {
  const a = Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(String(v))}"`).join('');
  return parts.length ? `<${tag}${a}>${parts.map(svgText).join('')}</${tag}>` : `<${tag}${a}/>`;
}
