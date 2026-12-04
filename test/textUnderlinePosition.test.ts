/**
 * text-underline-position (CSS Text Decoration 4 §2.7・§2.8.1): 下線の位置。線を指定した要素の値で、祖先から出た下線には効かない
 *  - auto: いままでどおり (横書きは基線の少し下、縦書きは行の左)
 *  - under: 字面の下端 (書体のディセンダー) の下。from-font: 書体の下線の位置 (post の表)
 *  - left・right: 縦書きの下線を引く側 (横書きでは効かない)
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';
import { unsupportedCssReport } from '../src/cssUnsupported';
import { parseCss } from '../src/htmlPaged';

type Box = { x: number; y: number; w: number; h: number };
/** 下線の箱 (背景の色を塗った、字の並びの中の細いブロック) と、字の箱 */
const layout = async (css: string, body: string) => {
  await ensureFonts(DEFAULT_FONTS.base);
  const html = `<!DOCTYPE html><html><head><title>t</title><style>@page { size: 150mm 100mm; margin: 10mm; @bottom-center { content: none } } body { margin: 0 } p { margin: 0; font-size: 20pt } ${css}</style></head><body>${body}</body></html>`;
  const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont });
  const bars: Box[] = [];
  const glyphs: Box[] = [];
  const rec = (a: AreaNode, x: number, y: number) => {
    const o = a as unknown as { x: number; y: number; width: number; height: number; backgroundColor?: string };
    const ax = x + (o.x ?? 0);
    const ay = y + (o.y ?? 0);
    if (a.type === 'glyph') glyphs.push({ x: ax, y: ay, w: o.width, h: o.height });
    else if (a.type === 'block' && o.backgroundColor && o.width > 0 && (o.height < 5 || o.width < 5)) bars.push({ x: ax, y: ay, w: o.width, h: o.height });
    for (const c of childrenOf(a)) rec(c, ax, ay);
  };
  rec(r.areaTree.sheets[0] as unknown as AreaNode, 0, 0);
  return { bars, glyphs, r };
};

describe('text-underline-position', () => {
  it('under は auto より下に引く (字面の下端の下)', async () => {
    const auto = await layout('', '<p style="text-decoration: underline">gyp</p>');
    const under = await layout('', '<p style="text-decoration: underline; text-underline-position: under">gyp</p>');
    expect(auto.bars).toHaveLength(1);
    expect(under.bars).toHaveLength(1);
    expect(under.bars[0].y).toBeGreaterThan(auto.bars[0].y + 0.5);
  });
  it('from-font は書体の下線の位置に引く (auto と違う位置)', async () => {
    const auto = await layout('', '<p style="text-decoration: underline">gyp</p>');
    const ff = await layout('', '<p style="text-decoration: underline; text-underline-position: from-font">gyp</p>');
    expect(Math.abs(ff.bars[0].y - auto.bars[0].y)).toBeGreaterThan(0.01);
  });
  it('縦書きの right は行の右に、left (と auto) は左に引く', async () => {
    const v = (pos: string) => layout('p { writing-mode: vertical-rl; height: 60mm }', `<p style="text-decoration: underline; text-underline-position: ${pos}">あいう</p>`);
    const right = await v('right');
    const left = await v('left');
    const auto = await v('auto');
    const g = right.glyphs[0];
    expect(right.bars[0].x).toBeGreaterThan(g.x + g.w / 2);
    expect(left.bars[0].x).toBeLessThan(left.glyphs[0].x + left.glyphs[0].w / 2);
    expect(auto.bars[0].x).toBeCloseTo(left.bars[0].x, 3);
  });
  it('祖先から出た下線には効かない (下線を指定した要素の値)', async () => {
    const own = await layout('', '<p style="text-decoration: underline">a<span style="text-underline-position: under">gyp</span></p>');
    const ys = new Set(own.bars.map((b) => Math.round(b.y * 100)));
    expect(ys.size).toBe(1);
  });
  it('値の確かめ', () => {
    expect(unsupportedCssReport(parseCss('p { text-underline-position: under left } q { text-underline-position: from-font } s { text-underline-position: right }'))).toEqual({ unsupported: {}, unknown: {}, invalid: {} });
    expect(unsupportedCssReport(parseCss('p { text-underline-position: under from-font }')).invalid).toEqual({ 'text-underline-position: under from-font': 1 });
  });
});
