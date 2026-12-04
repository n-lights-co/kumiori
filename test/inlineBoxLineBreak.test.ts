/**
 * 行内の箱の罫線・内側の空き (padding) の詰め物は、改行の機会を決める字の並びに入れず、前後の字どうしで機会を決める (UAX #14)。
 * 前は詰め物を U+FFFC (CB: 前後で改行してよい) として並べたので、padding のある <code>/</code> の前 (LB13: SY の前は、空白の後でも
 * 改行しない) や、箱の後ろの「,」の前 (LB13: IS の前) で改行していた
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typesetHtml, type AreaNode, type GlyphArea, type HtmlDefaults } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 1 ページ目の行ごとの字 (空白を除く) */
async function lines(html: string, style: HtmlDefaults = 'browser'): Promise<string[]> {
  const t = (await typesetHtml(html, { loadFont: loadCachedFont, style })).areaTree;
  const out: string[] = [];
  const rec = (a: AreaNode) => {
    if (a.type === 'line') out.push('');
    if (a.type === 'glyph' && out.length) out[out.length - 1] += (a as GlyphArea).text.trim();
    for (const c of childrenOf(a)) rec(c);
  };
  rec(t.sheets[0]);
  return out.filter((l) => l);
}
const doc = (css: string, body: string) =>
  `<!doctype html><html lang="en"><head><style>@page { size: 200pt 400pt; margin: 10pt } body { margin: 0; font: 10pt/14pt serif } ${css}</style></head><body>${body}</body></html>`;

describe('padding のある行内の箱の前後の改行の機会', () => {
  // 幅をごく狭くして、改行してよい所ごとに行を分ける
  const seq = ['+', '-', '*', '@', '/', '//', '%'].map((x) => `<code>${x}</code>`).join(', ');
  for (const style of ['browser', 'weasyprint'] as const) {
    it(`斜線 (SY) の前と、箱の後ろの「,」(IS) の前では改行しない (${style})`, async () => {
      const padded = await lines(doc('div { width: 1pt } code { padding: 1pt 3pt }', `<div><p>${seq}.</p></div>`), style);
      const plain = await lines(doc('div { width: 1pt }', `<div><p>${seq}.</p></div>`), style);
      // padding の有無で、改行の機会は同じ (「@, /, //,」は分けない。「,」だけの行を作らない)
      expect(padded).toEqual(plain);
      expect(padded).toContain('@,/,//,');
      expect(padded.some((l) => l === ',')).toBe(false);
    });
  }
});
