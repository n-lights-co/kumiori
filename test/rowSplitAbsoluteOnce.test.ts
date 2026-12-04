/**
 * ページをまたいで分けた表の行・リストの項目の中の絶対配置の箱は、1 つだけ置く。
 * 絶対配置の FO が作る領域は 1 つ (XSL 1.1 §7.6.1)。CSS の絶対配置のボックスも、要素ごとに 1 つ (CSS 2.1 §9.6)。
 * 前は、行の高さを測る組み (分けずに組む) と、行を分ける組みの両方が、ページの置き場に同じ箱を置いたので、2 回描かれていた
 * (分けられずに分けない組みに戻るときも、分ける組みが置いた箱が残った)。
 * (https://www.w3.org/TR/xsl11/・https://www.w3.org/TR/CSS2/ 2026-11-27 取得)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

async function lines(text: string, opts: Record<string, string>) {
  const r = await typeset(text, { loadFont: loadCachedFont, ...opts } as never);
  const out: Array<{ page: number; t: string }> = [];
  const textOf = (a: AreaNode): string => (a.type === 'glyph' ? ((a as unknown as { text: string }).text ?? '') : childrenOf(a).map(textOf).join(''));
  r.areaTree.sheets.forEach((s, page) => {
    const rec = (a: AreaNode) => {
      if (a.type === 'line') {
        const t = textOf(a).trim();
        if (t) out.push({ page, t });
        return;
      }
      for (const c of childrenOf(a)) rec(c);
    };
    rec(s.page as unknown as AreaNode);
  });
  return { out, pages: r.areaTree.sheets.length };
}
const count = (ls: Array<{ t: string }>, t: string) => ls.filter((l) => l.t === t).length;

const L = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<fo:block>${p}${k + 1}</fo:block>`).join('');
const AB = (t: string) => `<fo:block-container absolute-position="absolute" top="10pt" left="150pt" width="60pt"><fo:block>${t}</fo:block></fo:block-container>`;
/** ページは 300pt × 200pt、余白 20pt。どの行・項目も 20 行で、ページをまたぐ */
const fo = `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" font-family="sans-serif" font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="200pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${L('P', 5)}<fo:list-block><fo:list-item><fo:list-item-label end-indent="label-end()"><fo:block>*</fo:block></fo:list-item-label><fo:list-item-body start-indent="body-start()">${L('L', 20)}${AB('ABS1')}</fo:list-item-body></fo:list-item></fo:list-block><fo:table width="100%"><fo:table-body><fo:table-row><fo:table-cell>${L('T', 20)}${AB('ABS2')}</fo:table-cell></fo:table-row></fo:table-body></fo:table><fo:block-container>${L('B', 3)}<fo:list-block><fo:list-item><fo:list-item-label end-indent="label-end()"><fo:block>*</fo:block></fo:list-item-label><fo:list-item-body start-indent="body-start()">${L('N', 20)}${AB('ABS3')}</fo:list-item-body></fo:list-item></fo:list-block></fo:block-container></fo:flow></fo:page-sequence></fo:root>`;
const P = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<p>${p}${k + 1}</p>`).join('');
const html = `<!doctype html><html lang="en"><head><style>@page{size:300pt 200pt;margin:20pt} body{margin:0;font:10pt/12pt sans-serif} p{margin:0}</style></head><body>${P('P', 5)}<ol><li>${P('M', 20)}<div style="position:absolute;top:0;right:0">ABS3</div></li></ol><table><tr><td>${P('V', 20)}<div style="position:absolute;top:0;right:0">ABS4</div></td></tr></table></body></html>`;

describe('ページをまたぐ表の行・リストの項目の中の絶対配置の箱は 1 つ', () => {
  for (const compat of ['spec', 'antenna']) {
    it(`XSL-FO のリストの項目・表のセル・コンテナーの中のリストの項目 (${compat})`, async () => {
      const r = await lines(fo, { name: 't.fo', compat });
      for (const t of ['ABS1', 'ABS2', 'ABS3']) expect(count(r.out, t), t).toBe(1);
      // 行・項目はページをまたいでいる
      expect(r.out.find((l) => l.t === 'L1')!.page).toBeLessThan(r.out.find((l) => l.t === 'L20')!.page);
    });
  }
  it('HTML のリストの項目・表のセル (位置の基準の無い絶対配置の箱)', async () => {
    const r = await lines(html, { name: 't.html' });
    for (const t of ['ABS3', 'ABS4']) expect(count(r.out, t), t).toBe(1);
  });
});
