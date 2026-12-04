/**
 * 余白の箱の target-counter()・target-counters()・target-text() (CSS GCPM 3 §4.1・CSS Content 3 §2.6.2):
 * 余白の箱は要素ではないので、飛び先は文字列か url() で書く。値は本文の生成内容と同じに引く
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

const textOf = (a: AreaNode): string => (a.type === 'glyph' ? ((a as unknown as { text: string }).text ?? '') : childrenOf(a).map(textOf).join(''));
const pages = async (css: string, body: string) => {
  await ensureFonts(DEFAULT_FONTS.base);
  const html = `<!DOCTYPE html><html><head><title>t</title><style>@page { size: 120mm 80mm; margin: 20mm } ${css}</style></head><body>${body}</body></html>`;
  const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont });
  return { r, texts: r.areaTree.sheets.map((s) => childrenOf(s as unknown as AreaNode).map(textOf).join('')) };
};

describe('余白の箱の target-counters()', () => {
  it('入れ子のカウンターの値を区切りでつなぐ。page はページ番号、target-text() は参照先の字', async () => {
    const css =
      'section { counter-increment: s; counter-reset: s } h2::before { content: counters(s, ".") " " } ' +
      '@page { @top-center { content: "参照" target-counters("#t", s, ".") "/" target-counter(url(#t), page) "/" target-text("#t") } }';
    const body = '<section><h2>一</h2><section><h2>二</h2><section><h2 id="t">三</h2><p style="break-before: page">x</p></section></section></section>';
    const { r, texts } = await pages(css, body);
    expect(r.warnings.filter((w) => /未対応|知らない/.test(w))).toEqual([]);
    for (const t of texts) expect(t).toContain('参照1.1.1/1/');
    expect(texts[0]).toContain('三');
  });
  it('attr() の飛び先は、余白の箱では引かない (箱に要素が無い)', async () => {
    const { texts } = await pages('@page { @top-center { content: "x" target-counters(attr(href url), s, ".") "y" } }', '<p>a</p>');
    expect(texts[0]).toContain('xy');
  });
});
