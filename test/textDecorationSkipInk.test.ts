/**
 * text-decoration-skip-ink (CSS Text Decoration 4 §2.10.4): 下線・上線を、字の形と重なる所で切る。取り消し線は切らない。
 * all はどの字でも、auto は和字 (漢字・仮名など) のほかの字で切る (Chromium と同じ。XSL-FO の text-decoration は切らない)。none は切らない
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont, pageOps } from './helpers';
import { decodePng } from '../src/colorGlyphCanvas';
import { inkClip, inkSpans } from '../src/inkSkip';
import { unsupportedCssReport } from '../src/cssUnsupported';
import { parseCss } from '../src/htmlPaged';
import { PDFDocument } from 'pdf-lib';

const doc = async (style: string, text = 'gjpqy') => {
  await ensureFonts(DEFAULT_FONTS.base);
  const html = `<!DOCTYPE html><html><head><title>t</title><style>@page { size: 100mm 40mm; margin: 5mm; @bottom-center { content: none } } body { margin: 0 } p { margin: 0; font: 40pt Tinos; color: black; text-decoration: underline red; text-decoration-thickness: 2pt; text-underline-offset: 6pt } ${style}</style></head><body><p>${text}</p></body></html>`;
  return typeset(html, { name: 't.html', loadFont: loadCachedFont });
};
/** PNG の、下線の行 (赤い所の最も多い行) の赤い画素の数 */
const underlineRed = async (r: Awaited<ReturnType<typeof typeset>>) => {
  const png = decodePng(await r.renderPageToPng(0, { dpi: 144 } as never))!;
  let best = 0;
  for (let y = 0; y < png.height; y++) {
    let n = 0;
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * 4;
      if (png.data[i] > 180 && png.data[i + 1] < 90 && png.data[i + 2] < 90) n++;
    }
    best = Math.max(best, n);
  }
  return best;
};
const bars = (r: Awaited<ReturnType<typeof typeset>>) => {
  const out: Array<Record<string, unknown>> = [];
  const rec = (a: AreaNode) => {
    if (a.type === 'block' && (a as unknown as { backgroundColor?: string }).backgroundColor) out.push(a as unknown as Record<string, unknown>);
    for (const c of childrenOf(a)) rec(c);
  };
  rec(r.areaTree.sheets[0] as unknown as AreaNode);
  return out;
};

describe('inkSpans・inkClip', () => {
  it('帯に重なる所を区間にする (塗られた中も含む)', () => {
    // 10〜20 の幅の縦の棒 (帯の上下を貫く) と、帯の外の棒
    const sq = (x0: number, x1: number, y0: number, y1: number) => [
      { op: 'M' as const, x: x0, y: y0 },
      { op: 'L' as const, x: x1, y: y0 },
      { op: 'L' as const, x: x1, y: y1 },
      { op: 'L' as const, x: x0, y: y1 },
      { op: 'Z' as const },
    ];
    expect(inkSpans([...sq(10, 20, 0, 100), ...sq(30, 40, 0, 5)], true, 50, 60)).toEqual([[10, 20]]);
    expect(inkClip(0, 50, 100, 2, true, [[10, 20]], 1)).toHaveLength(10);
    // 間に残る線が太さ (2) より短ければ、つないで抜く
    expect(inkClip(0, 50, 100, 2, true, [[10, 20], [21, 30]], 0)).toHaveLength(10);
    expect(inkClip(0, 50, 100, 2, true, [[10, 20], [25, 30]], 0)).toHaveLength(15);
    expect(inkClip(0, 50, 100, 2, true, [], 1)).toBeUndefined();
  });
});

describe('text-decoration-skip-ink', () => {
  it('all は、ディセンダーの所で下線を切る。none は切らない', async () => {
    const none = await underlineRed(await doc('p { text-decoration-skip-ink: none }'));
    const all = await underlineRed(await doc('p { text-decoration-skip-ink: all }'));
    expect(all).toBeLessThan(none * 0.85);
  });
  it('取り消し線は切らない。線の箱だけに印を付ける', async () => {
    const r = await doc('p { text-decoration: underline line-through red; text-decoration-skip-ink: all }');
    const bs = bars(r);
    expect(bs.filter((b) => b.skipInk === 'all')).toHaveLength(1);
    expect(bs.length).toBe(2);
  });
  it('PDF: 偶奇規則の切り抜き (W*) の中に線を描く', async () => {
    const r = await doc('p { text-decoration-skip-ink: all }');
    const ops = pageOps(await PDFDocument.load(await r.toPdf()));
    expect(ops).toMatch(/W\*/);
  });
  it('受け継ぐ。線を指定した要素の値を使う', async () => {
    const own = bars(await doc('body { text-decoration-skip-ink: all }'));
    expect(own[0].skipInk).toBe('all');
    const child = bars(await doc('p { text-decoration-skip-ink: none }', '<span style="text-decoration-skip-ink: all">gjpqy</span>'));
    expect(child.every((b) => b.skipInk === undefined)).toBe(true);
  });
  it('auto (初期値) は、欧文の字の所で切り、和字の所は切らない (Chromium と同じ)', async () => {
    const none = await underlineRed(await doc('p { text-decoration-skip-ink: none }'));
    const auto = await underlineRed(await doc(''));
    expect(auto).toBeLessThan(none * 0.85);
    expect(bars(await doc(''))[0].skipInk).toBe('auto');
    // 和字 (Noto Serif JP の漢字・仮名) は、字が下線の帯に掛かっても切らない
    const ja = 'p { font-family: "Noto Serif JP"; text-underline-offset: -4pt }';
    const jaNone = await underlineRed(await doc(`${ja} p { text-decoration-skip-ink: none }`, '漢字かな'));
    expect(await underlineRed(await doc(ja, '漢字かな'))).toBe(jaNone);
    expect(await underlineRed(await doc(`${ja} p { text-decoration-skip-ink: all }`, '漢字かな'))).toBeLessThan(jaNone);
  });
  it('XSL-FO の text-decoration は切らない (XSL 1.1 §7.17.4 に切る指定は無い)', async () => {
    const fo = `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="40mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block font-size="40pt" text-decoration="underline">gjpqy</fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const r = await typeset(fo, { name: 't.fo', loadFont: loadCachedFont });
    const bs = bars(r);
    expect(bs.length).toBe(1);
    expect(bs[0].skipInk).toBeUndefined();
  });
  it('値の確かめ', () => {
    expect(unsupportedCssReport(parseCss('p { text-decoration-skip-ink: all } q { text-decoration-skip-ink: none } s { text-decoration-skip-ink: auto }'))).toEqual({ unsupported: {}, unknown: {}, invalid: {} });
    expect(Object.keys(unsupportedCssReport(parseCss('p { text-decoration-skip-ink: some }')).invalid)).toHaveLength(1);
  });
});
