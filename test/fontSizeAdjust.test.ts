/**
 * font-size-adjust (CSS Fonts 5 §3.4): 字を組む書体ごとに、u = (m / m′) × s の大きさで描く。m は指定の値 (from-font は最初に使える書体の値)、
 * m′ はその書体の値。行の高さ・em の長さは変えない
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as fontkit from 'fontkit';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, fontDir, loadCachedFont } from './helpers';
import { parseFontSizeAdjust } from '../src/cssCascade';
import { unsupportedCssReport } from '../src/cssUnsupported';
import { parseCss } from '../src/htmlPaged';

const glyphs = async (css: string, text = 'x') => {
  await ensureFonts(DEFAULT_FONTS.base);
  const html = `<!DOCTYPE html><html><head><title>t</title><style>@page { size: 100mm 60mm; margin: 10mm; @bottom-center { content: none } } body { margin: 0 } p { margin: 0; font: 20pt Tinos; line-height: 30pt } ${css}</style></head><body><p>${text}</p></body></html>`;
  const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont });
  const out: Array<{ text: string; fontSize: number; width: number }> = [];
  const lines: number[] = [];
  const rec = (a: AreaNode) => {
    const o = a as unknown as { text: string; fontSize: number; width: number; height: number };
    if (a.type === 'glyph') out.push({ text: o.text, fontSize: o.fontSize, width: o.width });
    if (a.type === 'line') lines.push(o.height);
    for (const c of childrenOf(a)) rec(c);
  };
  rec(r.areaTree.sheets[0] as unknown as AreaNode);
  return { glyphs: out, lines };
};
/** Tinos の x の高さ (em) */
const tinosEx = () => {
  const f = fontkit.create(new Uint8Array(fs.readFileSync(path.join(fontDir, 'Tinos-Regular.ttf')))) as unknown as { 'OS/2': { xHeight: number }; unitsPerEm: number };
  return f['OS/2'].xHeight / f.unitsPerEm;
};

describe('font-size-adjust の値', () => {
  it('読む', () => {
    expect(parseFontSizeAdjust('none')).toBeNull();
    expect(parseFontSizeAdjust('0.5')).toEqual({ metric: 'ex-height', value: 0.5 });
    expect(parseFontSizeAdjust('cap-height from-font')).toEqual({ metric: 'cap-height', value: 'from-font' });
    expect(parseFontSizeAdjust('ic-width 1')).toEqual({ metric: 'ic-width', value: 1 });
    for (const bad of ['-1', 'ex-height', 'foo 0.5', '0.5 0.5']) expect(parseFontSizeAdjust(bad)).toBeUndefined();
    expect(unsupportedCssReport(parseCss('p { font-size-adjust: 0.5 } q { font-size-adjust: ch-width from-font }'))).toEqual({ unsupported: {}, unknown: {}, invalid: {} });
  });
});

describe('font-size-adjust の組版', () => {
  it('x の高さの比が指定の値になる大きさで描く。行の高さは変えない', async () => {
    const plain = await glyphs('');
    const adj = await glyphs('p { font-size-adjust: 0.6 }');
    const want = (0.6 / tinosEx()) * 20;
    expect(plain.glyphs[0].fontSize).toBeCloseTo(20, 3);
    expect(adj.glyphs[0].fontSize).toBeCloseTo(want, 3);
    // 送りも、描く大きさの送り
    expect(adj.glyphs[0].width / plain.glyphs[0].width).toBeCloseTo(want / 20, 3);
    expect(adj.lines[0]).toBeCloseTo(plain.lines[0], 5);
  });
  it('from-font は、最初に使える書体の値 (同じ書体なら大きさは変わらない)', async () => {
    const ff = await glyphs('p { font-size-adjust: from-font }');
    expect(ff.glyphs[0].fontSize).toBeCloseTo(20, 3);
  });
  it('受け継ぎ、none で打ち消す', async () => {
    const r = await glyphs('p { font-size-adjust: 0.6 } span { font-size-adjust: none }', 'x<span>x</span>');
    expect(r.glyphs[0].fontSize).not.toBeCloseTo(20, 3);
    expect(r.glyphs[1].fontSize).toBeCloseTo(20, 3);
  });
  it('書体の無い所 (和字の代わりの書体) も、その書体の値で変える', async () => {
    const r = await glyphs('p { font-family: Tinos, "Noto Serif JP"; font-size-adjust: ex-height from-font }', 'xあ');
    // 和字は Noto Serif JP で組み、その x の高さを Tinos の x の高さにそろえる
    expect(r.glyphs[1].fontSize).not.toBeCloseTo(20, 3);
  });
});
void fs;
