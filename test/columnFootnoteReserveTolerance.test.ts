/**
 * 段組のページの脚注の予約 (layoutColumnSequence・ColumnReservePlan) の、字の高さの端数の扱い (test/columnFootnoteReserve.test.ts の続き):
 *  - アンテナハウス互換の、行がページに入るかの判定の許容 (lineFitToleranceAh。0.038pt) の分だけ、本文の行は予約の中へはみ出してよいので、
 *    脚注もその分は本文の下端と重ねて置く (前は、予約どおりの高さの脚注が、許容の分だけはみ出した行の下に入らないとして、次のページへ送った)
 *  - 要った高さが、試した予約より字の高さの端数 (0.05pt 未満) だけ高いときも、その高さを試す (前は試さずに上限との中間へ上げ、
 *    段に本文が半分ほどしか入らなかった)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typesetFo, type AreaNode, type GlyphArea } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 2 段の本文 (13 行ずつ) と 2 つの脚注。行の高さ lh で、本文と脚注がページ (210pt) にちょうど入るかを変える */
const fo = (lh: string) => {
  const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `<fo:block>L${from + i}</fo:block>`).join('');
  const note = (k: number, ref: string) => `<fo:block>${ref}<fo:footnote><fo:inline>${k}</fo:inline><fo:footnote-body><fo:block>N${k}</fo:block></fo:footnote-body></fo:footnote></fo:block>`;
  return `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="200pt" page-height="210pt" margin="0pt"><fo:region-body column-count="2" column-gap="10pt"/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body" font-size="10pt" line-height="${lh}" font-family="serif">${lines(1, 10)}${note(1, 'F')}${lines(12, 25)}${note(2, 'G')}</fo:flow></fo:page-sequence></fo:root>`;
};

/** ページごとの字 (空白を除いてつなげたもの) */
async function pages(lh: string): Promise<string[]> {
  const t = (await typesetFo(fo(lh), { loadFont: loadCachedFont, compat: 'antenna' })).areaTree;
  return t.sheets.map((sh) => {
    let s = '';
    const rec = (a: AreaNode) => {
      if (a.type === 'glyph') s += (a as GlyphArea).text.trim();
      for (const c of childrenOf(a)) rec(c);
    };
    rec(sh);
    return s;
  });
}

describe('段組のページの脚注の予約 (アンテナハウス互換)', () => {
  it('本文の行が許容 (0.038pt) の内で予約にはみ出しても、脚注を同じページに置く', async () => {
    // 13 行 × 14.001pt + 脚注 2 行 (14.001pt) = 210.015pt (ページより 0.015pt 高い)
    const p = await pages('14.001pt');
    expect(p).toHaveLength(1);
    expect(p[0]).toContain('N2');
  });
  it('要った高さが試した予約よりわずかに高くても、段に本文を詰め、入らない分だけを次のページへ送る', async () => {
    // 13 行 × 14.002pt + 脚注 2 行 = 210.03pt。前は予約を段の半分ほどに上げ、1 ページ目の段に 7 行ずつしか置かなかった
    expect(await pages('14.002pt')).toHaveLength(1);
    // 許容を超える (13 行 × 14.004pt + 脚注 2 行 = 210.06pt): 段の最後の行だけを次のページへ送る
    const p = await pages('14.004pt');
    expect(p).toHaveLength(2);
    expect(p[0]).toContain('L24');
    expect(p[1]).toContain('L25');
  });
});
