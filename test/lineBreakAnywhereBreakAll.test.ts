/**
 * line-break: anywhere と、word-break: break-all との組の改行 (CSS Text 3 §5.2・§5.3)。
 *  - anywhere はどこでも改行できる (禁則を掛けない)。既定のスタイル (hanging-punctuation: allow-end) でも、句読点の前で改行できるので、
 *    行末の 、。 をぶら下げずに次の行へ送る (ぶら下げは、行頭に置けない句読点を行に入れる組み方。JLREQ §3.8.1・CSS Text 3 §8.2.1)。
 *    anywhere でない値では、句読点の前で改行できないので、いままでどおりぶら下げる
 *  - word-break: break-all は改行の機会を足すだけで、line-break の決まりを強めない: loose・anywhere の、小書きの仮名・長音記号の前の改行の機会は残す。
 *    strict は break-all でも改行しない
 * 段落は 1 行に 5 字 (字の大きさ 20pt・幅 100pt)。6 字目の前で改行できるかを見る
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { childrenOf, DEFAULT_FONTS, typesetHtml } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 段落の行の字 (行を | でつなぐ) */
const lines = async (css: string, text: string, style?: 'browser') => {
  const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>t</title><style>@page { size: 400pt 400pt; margin: 20pt } body { margin: 0; font-size: 20pt } p { margin: 0; width: 100pt; text-indent: 0; text-align: left; ${css} }</style></head><body><p>${text}</p></body></html>`;
  const r = await typesetHtml(html, { loadFont: loadCachedFont, ...(style ? { style } : {}) });
  const out: string[] = [];
  const tx = (a: any): string => (a.type === 'glyph' ? (a.text ?? '') : childrenOf(a).map(tx).join(''));
  const f = (a: any) => (a.type === 'line' ? out.push(tx(a)) : childrenOf(a).forEach(f));
  f(r.areaTree.sheets[0].page);
  return out.filter((x) => !/^\d+$/.test(x)).join('|');
};

describe('line-break: anywhere は禁則を掛けない', () => {
  it('既定のスタイル (ぶら下げ allow-end) でも、行末に入らない 、。 はぶら下げずに次の行へ送る (前はぶら下げた)', async () => {
    expect(await lines('line-break: anywhere', 'あいうえお。かきく')).toBe('あいうえお|。かきく');
    expect(await lines('line-break: anywhere', 'あいうえお、かきく')).toBe('あいうえお|、かきく');
    expect(await lines('line-break: anywhere', 'あいうえお」かきく')).toBe('あいうえお|」かきく');
  });
  it('anywhere でない値は、句読点の前で改行できないので、いままでどおりぶら下げる。hanging-punctuation: none なら追い出す', async () => {
    for (const lb of ['normal', 'loose', 'strict']) expect(await lines(`line-break: ${lb}`, 'あいうえお。かきく'), lb).toBe('あいうえお。|かきく');
    expect(await lines('line-break: normal; hanging-punctuation: none; -kumiori-line-adjust: push-out', 'あいうえお。かきく')).toBe('あいうえ|お。かきく');
  });
});

describe('word-break: break-all は line-break の決まりを強めない', () => {
  it('loose・anywhere と break-all の組は、小書きの仮名・長音記号の前で改行する (前は改行しなかった)', async () => {
    for (const lb of ['loose', 'anywhere']) {
      expect(await lines(`line-break: ${lb}; word-break: break-all`, 'あいうえおっかきく', 'browser'), lb).toBe('あいうえお|っかきく');
      expect(await lines(`line-break: ${lb}; word-break: break-all`, 'あいうえおーかきく', 'browser'), lb).toBe('あいうえお|ーかきく');
    }
  });
  it('strict と break-all の組は、小書きの仮名の前で改行しない。keep-all は字の間で改行しない', async () => {
    expect(await lines('line-break: strict; word-break: break-all', 'あいうえおっかきく', 'browser')).toBe('あいうえ|おっかきく');
    expect(await lines('line-break: loose; word-break: keep-all', 'あいうえおっかきく', 'browser')).toBe('あいうえおっかきく');
  });
});
