/** The gold "b". Only markSvg is public (element.ts passes it on). */
import { svgNode, svgText, type Shape } from './dom.js';

let uid = 0;
/** The gold "b" (bwalletx-site/logo.svg). Ids are unique per copy so several marks can share a page. */
function markShape(px: number): Shape {
  const n = ++uid;
  return ['svg', { viewBox: '23 8 74 100', width: Math.round(px * 0.74), height: px, 'aria-hidden': 'true', focusable: 'false' },
    ['defs', {},
      ['linearGradient', { id: `bwxg${n}`, gradientUnits: 'userSpaceOnUse', x1: 0, y1: 12, x2: 0, y2: 105 },
        ['stop', { offset: '0', 'stop-color': '#FFE58A' }], ['stop', { offset: '.55', 'stop-color': '#FFD24D' }], ['stop', { offset: '1', 'stop-color': '#C98F00' }]],
      ['mask', { id: `bwxh${n}` }, ['rect', { width: 140, height: 140, fill: '#fff' }], ['circle', { cx: 60, cy: 72, r: 15, fill: '#000' }]]],
    ['g', { fill: `url(#bwxg${n})`, mask: `url(#bwxh${n})` }, ['polygon', { points: '45,12 45,76 27,76 27,30' }], ['circle', { cx: 60, cy: 72, r: 33 }]]];
}
/** The gold "b" as an element. */
export const markNode = (px = 20): SVGElement => svgNode(markShape(px));
/** The gold "b" as markup, for your own page. */
export const markSvg = (px = 20): string => svgText(markShape(px));
