/**
 * リストの項目 (li) の箱: li の padding・罫線・背景を、本文の箱に付ける (外側の記号は li の箱の外: CSS Lists 3 §3.5)。
 * 背景は li の margin の内側だけに塗る (CSS Backgrounds 3 §3.7 の background-clip の既定 border-box)。
 * 上の padding・罫線があれば、最初の子の上の余白は li の中に残る (CSS 2.1 §8.3.1)。どれも、同じ箱の div と同じ所に置く
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml, childrenOf, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const doc = (body: string) =>
  typesetHtml(`<!DOCTYPE html><html><head><style>@page { size: 300pt 300pt; margin: 0 } body { margin: 0 } ul { margin: 0; padding: 0 0 0 20pt } p { margin: 0 } .d { margin: 0 0 0 20pt }</style></head><body>${body}</body></html>`, { loadFont: loadCachedFont });
/** 子の位置の基準 (親の内容の端) までの、親の上の端からの長さ (上の罫線と padding) */
const inset = (a: AreaNode) => ((a as { border?: { top?: { width?: number } } }).border?.top?.width ?? 0) + ((a as { padding?: { top?: number } }).padding?.top ?? 0);
/** 字 ch の、ページの上からの位置 (0.1 に丸める) */
const yOf = async (body: string, ch = 'a') => {
  const r = await doc(body);
  let y: number | undefined;
  const rec = (a: AreaNode, oy: number) => {
    const yy = oy + (a.y ?? 0);
    if (a.type === 'glyph' && (a as { text?: string }).text === ch && y === undefined) y = Math.round(yy * 10) / 10;
    for (const c of childrenOf(a)) rec(c, yy + inset(a));
  };
  rec(r.areaTree.sheets[0], 0);
  return y;
};
/** 背景を塗った領域の、ページの上からの位置と高さ */
const backgrounds = async (body: string) => {
  const r = await doc(body);
  const out: Array<[number, number]> = [];
  const rec = (a: AreaNode, oy: number) => {
    const yy = oy + (a.y ?? 0);
    if ((a as { backgroundColor?: string }).backgroundColor) out.push([Math.round(yy * 10) / 10, Math.round((a.height ?? 0) * 10) / 10]);
    for (const c of childrenOf(a)) rec(c, yy + inset(a));
  };
  rec(r.areaTree.sheets[0], 0);
  return out;
};

describe('リストの項目の箱 (padding・罫線・背景)', () => {
  const cases: Array<[string, string]> = [
    ['padding-top: 1pt', '<p style="margin-top: 30pt">a</p>'],
    ['border-top: 1pt solid', '<p style="margin-top: 30pt">a</p>'],
    ['padding: 10pt', 'a'],
    ['background: yellow', '<p style="margin-top: 30pt">a</p>'],
    ['margin-top: 20pt; background: yellow', '<p style="margin-top: 30pt">a</p>'],
  ];
  for (const [st, inner] of cases)
    it(`li { ${st} }: 同じ箱の div と同じ所に置く`, async () => {
      expect(await yOf(`<p>x</p><ul><li style="${st}">${inner}</li></ul>`)).toBe(await yOf(`<p>x</p><div class="d" style="${st}">${inner}</div>`));
    });
  it('2 つ目の項目と、入れ子のリストの最初の子も、上の padding があれば余白を中に残す', async () => {
    expect(await yOf('<ul><li>x</li><li style="padding-top: 1pt"><p style="margin-top: 30pt">a</p></li></ul>')).toBe(await yOf('<div class="d">x</div><div class="d" style="padding-top: 1pt"><p style="margin-top: 30pt">a</p></div>'));
    expect(await yOf('<ul><li style="padding-top: 1pt"><ul><li><p style="margin-top: 30pt">a</p></li></ul></li></ul>')).toBe(await yOf('<div class="d" style="padding-top: 1pt"><div class="d"><p style="margin-top: 30pt">a</p></div></div>'));
  });
  it('背景は li の margin の所を塗らない (div と同じ所・同じ高さ)。罫線も描画する', async () => {
    const st = 'margin-top: 20pt; padding: 5pt; background: yellow';
    expect(await backgrounds(`<p>x</p><ul><li style="${st}">a</li></ul>`)).toEqual(await backgrounds(`<p>x</p><div class="d" style="${st}">a</div>`));
    const r = await doc('<ul><li style="border: 2pt solid red">a</li></ul>');
    expect(JSON.stringify(r.areaTree.sheets[0])).toMatch(/"border":\{"top":\{"width":2/);
  });
});
