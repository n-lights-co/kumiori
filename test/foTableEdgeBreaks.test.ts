/**
 * XSL-FO の表 (とリスト) の、本体の最初の行の break-before・最後の行の break-after。
 * break-before は、その FO の最初の領域をページ (段) の最初に置き、break-after は最後の領域を最後に置く (XSL 1.1 §7.20.2・§7.20.1。
 * fo:table-row・fo:list-item にも当たる)。最初の行の前で区切るには、表の始まりの前で区切る (表の見出しも一緒に次のページへ)。
 * 前は、最初の行の前・最後の行の後ろの区切りを使わなかった (途中の行の区切りは前から効く)
 * (https://www.w3.org/TR/xsl11/ 2026-11-27 取得)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

async function pages(text: string, compat: string) {
  const r = await typeset(text, { name: 't.fo', loadFont: loadCachedFont, compat } as never);
  const out = new Map<string, number>();
  const textOf = (a: AreaNode): string => (a.type === 'glyph' ? ((a as unknown as { text: string }).text ?? '') : childrenOf(a).map(textOf).join(''));
  r.areaTree.sheets.forEach((s, page) => {
    const rec = (a: AreaNode) => {
      if (a.type === 'line') {
        const t = textOf(a).trim();
        if (t && !out.has(t)) out.set(t, page);
        return;
      }
      for (const c of childrenOf(a)) rec(c);
    };
    rec(s.page as unknown as AreaNode);
  });
  return out;
}
const L = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<fo:block>${p}${k + 1}</fo:block>`).join('');
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" font-family="sans-serif" font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="200pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
const R = (a: string, t: string) => `<fo:table-row ${a}><fo:table-cell><fo:block>${t}</fo:block></fo:table-cell></fo:table-row>`;
const LI = (a: string, t: string) => `<fo:list-item ${a}><fo:list-item-label end-indent="label-end()"><fo:block>*</fo:block></fo:list-item-label><fo:list-item-body start-indent="body-start()"><fo:block>${t}</fo:block></fo:list-item-body></fo:list-item>`;

describe('表とリストの最初の行の break-before・最後の行の break-after (XSL 1.1 §7.20.1・§7.20.2)', () => {
  for (const compat of ['spec', 'antenna']) {
    it(`最初の行の break-before は、表の前で区切る (見出しも一緒に次のページへ) (${compat})`, async () => {
      const a = await pages(fo(`${L('P', 3)}<fo:table width="100%"><fo:table-body>${R('break-before="page"', 'R1')}${R('', 'R2')}</fo:table-body></fo:table>`), compat);
      expect([a.get('P3'), a.get('R1'), a.get('R2')]).toEqual([0, 1, 1]);
      const h = await pages(fo(`${L('P', 3)}<fo:table width="100%"><fo:table-header>${R('', 'H')}</fo:table-header><fo:table-body>${R('break-before="page"', 'R1')}</fo:table-body></fo:table>`), compat);
      expect([h.get('H'), h.get('R1')]).toEqual([1, 1]);
      // odd-page: 次の奇数ページ (3 ページ目) から
      const o = await pages(fo(`${L('P', 3)}<fo:table width="100%"><fo:table-body>${R('', 'R1')}${R('break-before="page"', 'R2')}</fo:table-body></fo:table>${L('Q', 1)}<fo:table width="100%"><fo:table-body>${R('break-before="odd-page"', 'S1')}</fo:table-body></fo:table>`), compat);
      expect([o.get('R1'), o.get('R2'), o.get('Q1'), o.get('S1')]).toEqual([0, 1, 1, 2]);
    });
    it(`最後の行の break-after は表の後ろで、リストの最初の項目の break-before・最後の項目の break-after はリストの前後で区切る (${compat})`, async () => {
      const r = await pages(fo(`${L('P', 3)}<fo:table width="100%"><fo:table-body>${R('', 'R1')}${R('break-after="page"', 'R2')}</fo:table-body></fo:table>${L('Q', 1)}<fo:list-block>${LI('break-before="page"', 'I1')}${LI('break-after="page"', 'I2')}</fo:list-block>${L('Z', 1)}`), compat);
      expect([r.get('R2'), r.get('Q1'), r.get('I1'), r.get('I2'), r.get('Z1')]).toEqual([0, 1, 2, 2, 3]);
    });
  }
});
