/**
 * hanging-punctuation: last (CSS Text 3 §8.2.1): 段落の最後の行の末尾の終わり括弧類・引用符 (Pe・Pf・Pi と ' ") を、行の外へぶら下げる。
 * ぶら下げた字は、行に収まるかの判定・揃え・両端揃えに数えない
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';
import { unsupportedCssReport } from '../src/cssUnsupported';
import { parseCss } from '../src/htmlPaged';

type G = { text: string; x: number; y: number; width: number };
const glyphs = async (style: string, text: string, width = '10em') => {
  await ensureFonts(DEFAULT_FONTS.base);
  const html = `<!DOCTYPE html><html><head><title>t</title><style>@page { size: 150mm 80mm; margin: 10mm } p { width: ${width}; margin: 0; text-indent: 0; font-size: 12pt; ${style} } @page { @bottom-center { content: none } }</style></head><body><p>${text}</p></body></html>`;
  const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont });
  const out: G[] = [];
  const rec = (a: AreaNode, x: number, y: number) => {
    const ax = x + ((a as { x?: number }).x ?? 0);
    const ay = y + ((a as { y?: number }).y ?? 0);
    if (a.type === 'glyph') out.push({ text: (a as unknown as { text: string }).text, x: ax, y: ay, width: (a as { width?: number }).width ?? 0 });
    for (const c of childrenOf(a)) rec(c, ax, ay);
  };
  rec(r.areaTree.sheets[0] as unknown as AreaNode, 0, 0);
  // 本文の字だけ (ページの余白の箱のノンブルを除く)
  return out.filter((g) => g.y < 150);
};
const LEFT = (10 * 72) / 25.4;
const RIGHT = LEFT + 10 * 12;
const lines = (gs: G[]) => new Set(gs.map((g) => Math.round(g.y / 10))).size;

describe('hanging-punctuation: last', () => {
  it('最後の行に 1 字だけあふれる終わり括弧を、行の外へぶら下げる (次の行に送らない)', async () => {
    // 約物の半角の詰め (text-spacing-trim) をせずに、「 と 9 字で行がちょうど埋まる
    const t = '「あいうえおかきくけ」';
    const none = await glyphs('text-spacing-trim: space-all', t);
    const last = await glyphs('text-spacing-trim: space-all; hanging-punctuation: last', t);
    expect(lines(none)).toBe(2);
    expect(lines(last)).toBe(1);
    const close = last.find((g) => g.text === '」')!;
    expect(close.x).toBeGreaterThanOrEqual(RIGHT - 0.5);
  });
  it('収まる行でも、揃えに数えない (右揃えで、ぶら下げた字は右の端の外)', async () => {
    const gs = await glyphs('hanging-punctuation: last; text-align: right', '「あいう」');
    const u = gs.find((g) => g.text === 'う')!;
    expect(u.x + u.width).toBeCloseTo(RIGHT, 1);
    expect(gs.find((g) => g.text === '」')!.x).toBeGreaterThanOrEqual(RIGHT - 0.5);
  });
  it('欧文の引用符 (Pf) と ’ もぶら下げる。最後の字でなければぶら下げない', async () => {
    const q = await glyphs('hanging-punctuation: last; text-align: right', '“abc”');
    expect(q.find((g) => g.text === '”')!.x).toBeGreaterThanOrEqual(RIGHT - 0.5);
    const mid = await glyphs('hanging-punctuation: last; text-align: right', '「あ」い');
    const i = mid.find((g) => g.text === 'い')!;
    expect(i.x + i.width).toBeCloseTo(RIGHT, 1);
  });
  it('段落の途中の行の末尾はぶら下げない (first・allow-end と組んで書ける)', async () => {
    const gs = await glyphs('hanging-punctuation: first last allow-end', 'あいうえおかきくけ」こさしすせ');
    expect(lines(gs)).toBe(2);
  });
  it('未対応の値に数えない', () => {
    expect(unsupportedCssReport(parseCss('p { hanging-punctuation: first allow-end last }')).unsupported).toEqual({});
  });
});
