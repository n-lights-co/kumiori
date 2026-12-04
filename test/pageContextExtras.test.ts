/**
 * ページ文脈・余白の箱・@footnote の、CSS Paged Media 3 の付録 A に無い性質 (§6 は振る舞いを決めていないので、文書の要素と同じに読む):
 *  - 論理の名前の margin・padding・border・大きさ (CSS Logical 1。ページの書字方向 (根の要素) で物理の名前にする)
 *  - 余白の箱の box-shadow (CSS Backgrounds 3 §7.1)
 *  - @footnote の background-color (脚注の領域の背景)
 */
import { describe, expect, it } from 'vitest';
import { childrenOf, typesetHtml, type AreaNode } from '../src/index';
import { physicalPageDecls } from '../src/htmlImport';
import { loadCachedFont } from './helpers';

type G = { x?: number; y?: number; width?: number; height?: number; backgroundColor?: string; boxShadow?: unknown; padding?: { left?: number; top?: number }; border?: { left?: { width: number }; top?: { width: number } } };
/** 1 ページ目の、背景の色ごとの箱 ([x, y, 幅, 高さ]。pt) と、影のある箱 */
async function pageBoxes(html: string) {
  const r = await typesetHtml(html, { loadFont: loadCachedFont });
  const bg: Record<string, number[][]> = {};
  const shadows: unknown[] = [];
  const rec = (a: AreaNode, ox: number, oy: number) => {
    const g = a as unknown as G;
    const x = ox + (g.x ?? 0);
    const y = oy + (g.y ?? 0);
    if (g.backgroundColor) (bg[String(g.backgroundColor).toLowerCase()] ??= []).push([x, y, g.width ?? 0, g.height ?? 0].map((v) => Math.round(v * 100) / 100));
    if (g.boxShadow) shadows.push(g.boxShadow);
    for (const c of childrenOf(a)) rec(c, x + (g.padding?.left ?? 0) + (g.border?.left?.width ?? 0), y + (g.padding?.top ?? 0) + (g.border?.top?.width ?? 0));
  };
  rec(r.areaTree.sheets[0].page as unknown as AreaNode, 0, 0);
  return { bg, shadows };
}

describe('論理の名前 (physicalPageDecls)', () => {
  it('横書き・縦書き・右から左で、物理の辺にする (後の宣言が勝つ)', () => {
    expect(physicalPageDecls({ 'margin-block-start': '1pt', 'padding-inline-start': '2pt', 'border-inline-end': '1pt solid red', 'inline-size': '30pt' }, 'horizontal-tb', false)).toEqual({ 'margin-top': '1pt', 'padding-left': '2pt', 'border-right': '1pt solid red', width: '30pt' });
    expect(physicalPageDecls({ 'margin-inline': '1pt 2pt', 'max-block-size': '5pt' }, 'horizontal-tb', true)).toEqual({ 'margin-right': '1pt', 'margin-left': '2pt', 'max-height': '5pt' });
    expect(physicalPageDecls({ 'padding-block-start': '3pt', 'margin-inline-start': '4pt', 'inline-size': '9pt' }, 'vertical-rl', false)).toEqual({ 'padding-right': '3pt', 'margin-top': '4pt', height: '9pt' });
    expect(physicalPageDecls({ 'padding-block-start': '3pt' }, 'vertical-lr', false)).toEqual({ 'padding-left': '3pt' });
    expect(physicalPageDecls({ 'padding-left': '1pt', 'padding-inline-start': '2pt' }, 'horizontal-tb', false)).toEqual({ 'padding-left': '2pt' });
    // 論理の名前の無い宣言は、そのまま
    const d = { 'margin-top': '1pt' };
    expect(physicalPageDecls(d, 'horizontal-tb', false)).toBe(d);
  });
});

describe('余白の箱', () => {
  const doc = (box: string) => `<!DOCTYPE html><html><head><style>@page { size: 200pt 200pt; margin: 40pt; @top-left { content: "h"; background: #c00000; ${box} } }</style></head><body>x</body></html>`;

  it('margin-inline-start・padding-block-start は、margin-left・padding-top と同じに組む', async () => {
    const logical = (await pageBoxes(doc('margin-inline-start: 10pt; padding-block-start: 5pt'))).bg['#c00000'];
    const physical = (await pageBoxes(doc('margin-left: 10pt; padding-top: 5pt'))).bg['#c00000'];
    expect(logical).toEqual(physical);
    expect(logical).not.toEqual((await pageBoxes(doc(''))).bg['#c00000']);
  });

  it('box-shadow を描画する', async () => {
    expect((await pageBoxes(doc('box-shadow: 2pt 2pt 0 #000'))).shadows).toHaveLength(1);
    expect((await pageBoxes(doc(''))).shadows).toHaveLength(0);
  });
});

describe('@footnote', () => {
  it('background-color は、区切りの前の空きの後ろから領域の終わりまでを塗る', async () => {
    const html = `<!DOCTYPE html><html><head><style>@page { size: 200pt 200pt; margin: 20pt; @footnote { background-color: #00c000; margin-top: 6pt; border-top: 1pt solid #000 } } .fn { float: footnote }</style></head><body>本文<span class="fn">注の文</span></body></html>`;
    const { bg } = await pageBoxes(html);
    const b = bg['#00c000'];
    expect(b).toHaveLength(1);
    const [x, y, w, h] = b[0];
    expect(x).toBeCloseTo(20, 1);
    expect(w).toBeCloseTo(160, 1);
    // 領域の下端 (本文の領域の下端) まで
    expect(y + h).toBeCloseTo(180, 1);
    expect(h).toBeGreaterThan(5);
  });
});

describe('css/media-page-size', () => {
  const doc = (page: string, media: string) => `<!DOCTYPE html><html><head><style>@page { ${page} } ${media}</style></head><body>x</body></html>`;
  const codes = async (html: string, opts: { pageSize?: string } = {}) => (await typesetHtml(html, { loadFont: loadCachedFont, ...opts })).diagnostics.filter((d) => d.code === 'css/media-page-size');
  it('用紙の大きさに依る @media があり、@page の size の用紙が評価に使った用紙と違えば、1 件だけ出す', async () => {
    const d = await codes(doc('size: A5 landscape', '@media (orientation: landscape) { p { color: red } } @media (min-width: 100mm) { p { color: blue } }'));
    expect(d).toHaveLength(1);
    expect(d[0].severity).toBe('warning');
    expect(d[0].args).toEqual({ mediaPage: '210mm × 297mm', pageSize: '210mm × 148mm' });
  });
  it('@media を使わない文書・用紙の大きさに依らない @media・用紙が同じとき (pageSize を渡したときも) は出さない', async () => {
    expect(await codes(doc('size: A5 landscape', 'p { color: red }'))).toHaveLength(0);
    expect(await codes(doc('size: A5 landscape', '@media print { p { color: red } }'))).toHaveLength(0);
    expect(await codes(doc('size: A4', '@media (orientation: portrait) { p { color: red } }'))).toHaveLength(0);
    expect(await codes(doc('size: A5 landscape', '@media (orientation: landscape) { p { color: red } }'), { pageSize: 'A5 landscape' })).toHaveLength(0);
  });
});
