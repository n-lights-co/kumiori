/**
 * text-justify (CSS Text 3 §6.4): 両端揃えで行の余りを配る字間
 *  - auto: 欧文は語間、和字を含む行は JLREQ §3.8.4 の順 (前のまま)
 *  - none: 両端揃えをしない。inter-word: 語間だけ。inter-character: 字と字の間のすべて (distribute も同じ)
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

type G = { text: string; x: number; y: number; width: number };
const firstLine = async (style: string, text: string) => {
  await ensureFonts(DEFAULT_FONTS.base);
  const html = `<!DOCTYPE html><html><head><title>t</title><style>@page { size: 150mm 80mm; margin: 10mm } p { width: 60mm; text-align: justify; margin: 0; font-size: 12pt; ${style} }</style></head><body><p>${text}</p></body></html>`;
  const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont });
  const out: G[] = [];
  const rec = (a: AreaNode, x: number, y: number) => {
    const ax = x + ((a as { x?: number }).x ?? 0);
    const ay = y + ((a as { y?: number }).y ?? 0);
    if (a.type === 'glyph') out.push({ text: (a as unknown as { text: string }).text, x: ax, y: ay, width: (a as { width?: number }).width ?? 0 });
    for (const c of childrenOf(a)) rec(c, ax, ay);
  };
  rec(r.areaTree.sheets[0] as unknown as AreaNode, 0, 0);
  const y0 = Math.min(...out.map((g) => g.y));
  return out.filter((g) => Math.abs(g.y - y0) < 1).sort((a, b) => a.x - b.x);
};
/** 字の間の空き (前の字の終わりから次の字の始めまで) */
const gapsOf = (gs: G[]) => gs.slice(1).map((g, k) => g.x - (gs[k].x + gs[k].width));
const right = (gs: G[]) => Math.max(...gs.map((g) => g.x + g.width));
const EN = 'The quick brown fox jumps incomprehensibilities and keeps running far away';
const JA = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよ';

describe('text-justify', () => {
  it('auto と inter-word は、欧文の語間だけを広げる (字の間は空けない)', async () => {
    for (const s of ['', 'text-justify: inter-word']) {
      const gs = await firstLine(s, EN);
      const inWord = gapsOf(gs).filter((_, k) => gs[k].text !== ' ' && gs[k + 1].text !== ' ');
      expect(Math.max(...inWord.map(Math.abs))).toBeLessThan(0.3);
    }
  });
  it('none は両端揃えをしない (行の始めにそろえ、右に余りが残る)', async () => {
    const a = await firstLine('', EN);
    const n = await firstLine('text-justify: none', EN);
    expect(right(n)).toBeLessThan(right(a) - 1);
  });
  it('inter-character は、欧文の字の間も同じだけ空ける。distribute も同じ', async () => {
    const auto = await firstLine('', EN);
    for (const s of ['text-justify: inter-character', 'text-justify: distribute']) {
      const gs = await firstLine(s, EN);
      expect(right(gs)).toBeCloseTo(right(auto), 0);
      const inWord = gapsOf(gs).filter((_, k) => gs[k].text !== ' ' && gs[k + 1].text !== ' ');
      expect(Math.min(...inWord)).toBeGreaterThan(0.05);
    }
  });
  it('inter-word は、和文の行 (語間の無い行) を広げない', async () => {
    const auto = await firstLine('', JA);
    const iw = await firstLine('text-justify: inter-word', JA);
    expect(right(iw)).toBeLessThanOrEqual(right(auto) + 0.01);
  });
  it('受け継ぐ (親の指定が子の段落に効く)', async () => {
    const a = await firstLine('', EN);
    const n = await firstLine('', `<span style="display: block; text-justify: none">${EN}</span>`);
    expect(right(n)).toBeLessThan(right(a) - 1);
  });
});
