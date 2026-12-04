/**
 * text-shadow (CSS Text Decoration 3 §4): 字と飾りの線の影。値は box-shadow と同じ形 (広がり・inset は無い)。受け継ぐ。
 * 影は字の輪郭から作り、PDF・PNG・SVG・画面のどれにも同じ図形で描く (ぼかしは、ずらした形の重ねで近似する)
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont, pageOps } from './helpers';
import { decodePng } from '../src/colorGlyphCanvas';
import { textShadowsOf } from '../src/htmlImport';
import { unsupportedCssReport } from '../src/cssUnsupported';
import { parseCss } from '../src/htmlPaged';
import { PDFDocument } from 'pdf-lib';

const doc = async (style: string, text = 'H') => {
  await ensureFonts(DEFAULT_FONTS.base);
  const html = `<!DOCTYPE html><html><head><title>t</title><style>@page { size: 100mm 60mm; margin: 10mm; @bottom-center { content: none } } body { margin: 0 } p { margin: 0; font: bold 60pt sans-serif; color: black } ${style}</style></head><body><p>${text}</p></body></html>`;
  return typeset(html, { name: 't.html', loadFont: loadCachedFont });
};
const inlines = (r: Awaited<ReturnType<typeof typeset>>) => {
  const out: Array<Record<string, unknown>> = [];
  const rec = (a: AreaNode) => {
    if (a.type === 'inline') out.push(a as unknown as Record<string, unknown>);
    for (const c of childrenOf(a)) rec(c);
  };
  rec(r.areaTree.sheets[0] as unknown as AreaNode);
  return out;
};
/** PNG の画素 (72dpi) の、赤い所の数 (影の色) */
const redPixels = async (r: Awaited<ReturnType<typeof typeset>>) => {
  const png = decodePng(await r.renderPageToPng(0, { dpi: 72 } as never))!;
  let n = 0;
  let minX = Infinity;
  for (let i = 0; i < png.width * png.height; i++) {
    const [R, G, B] = [png.data[i * 4], png.data[i * 4 + 1], png.data[i * 4 + 2]];
    // 赤みのある画素 (ぼかした影は、白に混ざった淡い赤になる)
    if (R - Math.max(G, B) > 30) {
      n++;
      minX = Math.min(minX, i % png.width);
    }
  }
  return { n, minX };
};

describe('text-shadow の値', () => {
  it('色を書かない影は要素の色。currentcolor も。複数の影', () => {
    expect(textShadowsOf('2px 3px', '#112233')).toEqual([{ dx: 1.5, dy: 2.25, color: '#112233' }]);
    expect(textShadowsOf('1px 1px 2px red, currentcolor 0 0 4px', '#00ff00')).toEqual([
      { dx: 0.75, dy: 0.75, color: 'red', blur: 1.5 },
      { dx: 0, dy: 0, color: '#00ff00', blur: 3 },
    ]);
    expect(textShadowsOf('none', '#000')).toEqual([]);
    expect(textShadowsOf('1e9px 0', '#000')[0].dx).toBe(10000);
  });
  it('書き方の確かめ (広がり・inset は無効。ぼかしは負にできない)', () => {
    const ok = 'p { text-shadow: 1px 1px } q { text-shadow: red 1px 1px 2px, 1px 1px blue } s { text-shadow: none }';
    expect(unsupportedCssReport(parseCss(ok))).toEqual({ unsupported: {}, unknown: {}, invalid: {} });
    for (const bad of ['1px', '1px 1px 1px 1px', 'inset 1px 1px', '1px 1px -2px', '1px red 1px'])
      expect(Object.keys(unsupportedCssReport(parseCss(`p { text-shadow: ${bad} }`)).invalid)).toHaveLength(1);
  });
});

describe('text-shadow の描画', () => {
  it('行内の領域に影を付ける。受け継ぎ、none で打ち消す', async () => {
    const r = await doc('p { text-shadow: 4pt 4pt red } span { text-shadow: none }', 'H<span>I</span>');
    const [a, b] = inlines(r);
    expect(a.textShadow).toEqual([{ dx: 4, dy: 4, color: 'red' }]);
    expect(b.textShadow).toBeUndefined();
  });
  it('PNG: 影の色が、字の右下にずれて出る。ぼかすと広がる', async () => {
    const none = await redPixels(await doc(''));
    const hard = await redPixels(await doc('p { text-shadow: 6pt 6pt red }'));
    const blur = await redPixels(await doc('p { text-shadow: 6pt 6pt 8pt red }'));
    expect(none.n).toBe(0);
    expect(hard.n).toBeGreaterThan(50);
    // ぼかした影は、ぼかさない影より左まで広がる
    expect(blur.minX).toBeLessThan(hard.minX);
  });
  it('PDF: 影は字の輪郭の図形で、字の前に描く (字としては書かない)', async () => {
    const r = await doc('p { text-shadow: 6pt 6pt red }');
    const ops = pageOps(await PDFDocument.load(await r.toPdf()));
    const fill = ops.indexOf('1 0 0 rg');
    const text = ops.indexOf('BT');
    expect(fill).toBeGreaterThan(-1);
    expect(fill).toBeLessThan(text);
    // 字の並び (Tj) は 1 つ (影は字にしない)
    expect((ops.match(/Tj/g) ?? []).length).toBe(1);
  });
  it('飾りの線にも影を付ける', async () => {
    const plain = await redPixels(await doc('p { text-shadow: 0 8pt red }', '_'));
    const deco = await redPixels(await doc('p { text-shadow: 0 8pt red; text-decoration: underline }', '_'));
    expect(deco.n).toBeGreaterThan(plain.n);
  });
  it('SVG にも描く', async () => {
    const svg = await (await doc('p { text-shadow: 6pt 6pt red }')).renderPageToSvg(0);
    expect(svg).toMatch(/fill="(#ff0000|#f00|rgb\(255, ?0, ?0\))"/i);
  });
});
