/**
 * @font-face の ascent-override・descent-override・line-gap-override (CSS Fonts 4 §4.11): 書体の上の高さ・下の深さ・行間を、
 * 字の大きさに対する割合で置き換える。line-height: normal の行の高さと、行の中の基線の位置に効く
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, fontDir, fontFileName, loadCachedFont } from './helpers';
import { parseCss } from '../src/htmlPaged';
import { unsupportedCssReport } from '../src/cssUnsupported';

const fontFile = () => {
  const spec = DEFAULT_FONTS.base.find((f) => /tinos/i.test(f.family) || /Tinos/i.test(fontFileName(f)))!;
  return new Uint8Array(fs.readFileSync(path.join(fontDir, fontFileName(spec))));
};
/** 2 行の段落の、行の高さ (pt) と、1 行目の字の基線の位置 */
const lines = async (desc: string) => {
  await ensureFonts(DEFAULT_FONTS.base);
  const html = `<!DOCTYPE html><html><head><title>t</title><style>@font-face { font-family: T; src: url(t.ttf); ${desc} } @page { size: 100mm 100mm; margin: 10mm; @bottom-center { content: none } } body { margin: 0 } p { margin: 0; font: 20pt T; width: 3em }</style></head><body><p>ab ab</p></body></html>`;
  const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, files: [{ name: 't.ttf', data: fontFile() }] });
  const ls: Array<{ y: number; h: number }> = [];
  const gs: Array<{ y: number }> = [];
  const rec = (a: AreaNode, y: number) => {
    const o = a as unknown as { y: number; height: number; baselineY?: number };
    const ay = y + (o.y ?? 0);
    if (a.type === 'line') ls.push({ y: ay, h: o.height });
    if (a.type === 'glyph') gs.push({ y: ay + (o.baselineY ?? 0) });
    for (const c of childrenOf(a)) rec(c, ay);
  };
  rec(r.areaTree.sheets[0] as unknown as AreaNode, 0);
  return { lineHeight: ls[0].h, baseline: gs[0].y - ls[0].y, warnings: r.warnings };
};

describe('ascent-override・descent-override・line-gap-override', () => {
  it('行の高さ (line-height: normal) は、置き換えた上下と行間の和', async () => {
    const a = await lines('ascent-override: 100%; descent-override: 50%; line-gap-override: 0%');
    expect(a.lineHeight).toBeCloseTo(20 * 1.5, 1);
    expect(a.baseline).toBeCloseTo(20, 1);
    const b = await lines('ascent-override: 80%; descent-override: 20%; line-gap-override: 20%');
    expect(b.lineHeight).toBeCloseTo(20 * 1.2, 1);
    // 行間は上下に半分ずつ (CSS Inline 3 §3.2.2)
    expect(b.baseline).toBeCloseTo(20 * 0.8 + 2, 1);
  });
  it('normal と書かないときは、書体の値のまま', async () => {
    const n = await lines('ascent-override: normal');
    const none = await lines('');
    expect(n.lineHeight).toBeCloseTo(none.lineHeight, 3);
  });
  it('記述子を読む (負の値・読めない値は無視)。警告に出さない', () => {
    const f = (d: string) => parseCss(`@font-face { font-family: X; src: url(x.ttf); ${d} }`).fontFaces[0].metricsOverride;
    expect(f('ascent-override: 90%; descent-override: 10% 20%; line-gap-override: 0%')).toEqual({ ascent: 0.9, descent: 0.1, lineGap: 0 });
    expect(f('ascent-override: -10%; descent-override: 1em')).toBeUndefined();
    expect(unsupportedCssReport(parseCss('@font-face { font-family: X; src: url(x.ttf); ascent-override: 90% }')).unsupported).toEqual({});
  });
});
