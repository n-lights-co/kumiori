/**
 * アンテナハウスの拡張の axf:break-distance (<length> | <percentage>): break-before・break-after の強制の区切りは、ページ (段) の残りの高さが
 * その値より小さいときだけ効かせる (残りに余裕があれば区切らない)。百分率は、ページ (段) の本文の高さに対する割合。
 * 拡張の名前空間の名前なので、仕様どおりのモードでも読む (CLAUDE.md の決まり)。製品の説明と見本 (サンプル FO 集の axf-break-distance-1) に合わせた:
 * 見本の 2 ページ目は、break-before="column" と axf:break-distance="30%" の 3 つのブロックのうち 2 つを同じ段に続け、残りが 30% を切った後の
 * 3 つ目だけを次の段へ送る
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

async function lines(text: string, compat: string) {
  const r = await typeset(text, { name: 't.fo', loadFont: loadCachedFont, compat } as never);
  const out: Array<{ page: number; x: number; y: number; t: string }> = [];
  const textOf = (a: AreaNode): string => (a.type === 'glyph' ? ((a as unknown as { text: string }).text ?? '') : childrenOf(a).map(textOf).join(''));
  r.areaTree.sheets.forEach((s, page) => {
    const rec = (a: AreaNode, ox: number, oy: number) => {
      const n = a as unknown as { x?: number; y?: number };
      const x = ox + (n.x ?? 0);
      const y = oy + (n.y ?? 0);
      if (a.type === 'line') {
        const t = textOf(a).trim();
        if (t) out.push({ page, x, y, t });
        return;
      }
      for (const c of childrenOf(a)) rec(c, x, y);
    };
    rec(s.page as unknown as AreaNode, 0, 0);
  });
  return out;
}
const at = (ls: Awaited<ReturnType<typeof lines>>, t: string) => ls.find((l) => l.t === t)!;
const L = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<fo:block>${p}${k + 1}</fo:block>`).join('');
/** ページは 300pt × 220pt、余白 20pt (本文の高さ 180pt。15 行)、2 段 */
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" font-family="sans-serif" font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="220pt" margin="20pt"><fo:region-body column-count="2" column-gap="10pt"/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
const B = (t: string, a: string) => `<fo:block ${a}>${t}</fo:block>${L(t + '-', 3)}`;

describe('axf:break-distance', () => {
  for (const compat of ['spec', 'antenna']) {
    it(`残りの高さが値より小さいときだけ break-before で区切る (百分率は本文の高さに対する割合) (${compat})`, async () => {
      // 30% は 54pt。A は 4 行 (48pt)。B の前の残りは 132pt、C の前は 84pt なので区切らず、D の前は 36pt なので区切る
      const d = 'break-before="column" axf:break-distance="30%"';
      const ls = await lines(fo(B('A', '') + B('B', d) + B('C', d) + B('D', d)), compat);
      expect(at(ls, 'B')).toMatchObject({ x: 20, y: 68 });
      expect(at(ls, 'C')).toMatchObject({ x: 20, y: 116 });
      expect(at(ls, 'D')).toMatchObject({ x: 155, y: 20 });
      // 長さでも書ける: 140pt なら B の前 (残り 132pt) で区切る
      const len = await lines(fo(B('A', '') + B('B', 'break-before="column" axf:break-distance="140pt"')), compat);
      expect(at(len, 'B')).toMatchObject({ x: 155, y: 20 });
      // axf:break-distance の無い区切りは、いつも区切る
      const plain = await lines(fo(B('A', '') + B('B', 'break-before="column"')), compat);
      expect(at(plain, 'B')).toMatchObject({ x: 155, y: 20 });
    });

    it(`break-after も、ブロックの後ろの残りの高さで決める (${compat})`, async () => {
      const ls = await lines(fo(`<fo:block break-after="page" axf:break-distance="50%">A</fo:block>${L('B', 2)}${L('C', 10)}<fo:block break-after="page" axf:break-distance="50%">E</fo:block>${L('F', 1)}`), compat);
      // A の後ろの残りは 168pt (50% の 90pt 以上) なので区切らない。E の後ろは 12 行目 (残り 24pt) なので区切る
      expect(at(ls, 'B1')).toMatchObject({ page: 0, x: 20, y: 32 });
      expect(at(ls, 'F1')).toMatchObject({ page: 1, x: 20, y: 20 });
    });
  }
});
