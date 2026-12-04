/**
 * 比例の列 (proportional-column-width。XSL 1.1 §5.10.4) のセルの中の百分率は、セルの内容の幅に対する値 (セルは参照領域。§6.7.10・§5.3.2)。
 * 前は、比例の列の幅を読み込みのときに決めず、中の百分率を表の幅で解いたので、width="100%" の表がセルの外 (ページの外) へはみ出し、
 * その字が PDF から失われた (組版の性質の試験 scripts/check-properties.mjs の字の保存で見つけたもの)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetFo, walkAreaTree } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
/** 2 列の表 (1 列目は 58pt、2 列目は col2) の 2 列目のセルに、背景の色 #c00000 の width="100%" の表を入れる */
const fo = (col2: string) =>
  `<?xml version="1.0"?><fo:root ${NS}><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="112mm" page-height="149mm" margin="13mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
  `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body" font-size="9pt">` +
  `<fo:table table-layout="fixed" width="100%"><fo:table-column column-width="58pt"/><fo:table-column column-width="${col2}"/><fo:table-body><fo:table-row>` +
  `<fo:table-cell><fo:block>a</fo:block></fo:table-cell><fo:table-cell padding="1pt">` +
  `<fo:table table-layout="fixed" width="100%" background-color="#c00000"><fo:table-column column-width="proportional-column-width(1)"/><fo:table-body><fo:table-row><fo:table-cell><fo:block>本文</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table>` +
  `</fo:table-cell></fo:table-row></fo:table-body></fo:table></fo:flow></fo:page-sequence></fo:root>`;

/** 背景の色 #c00000 の箱の幅 */
async function innerWidth(col2: string) {
  const r = await typesetFo(fo(col2), { loadFont: loadCachedFont });
  let w: number | undefined;
  walkAreaTree(r.areaTree, (a) => {
    const x = a as { backgroundColor?: string; width?: number };
    if (x.backgroundColor === '#c00000' && w === undefined) w = x.width;
  });
  return w;
}

describe('比例の列のセルの中の百分率', () => {
  it('width="100%" の表は、比例の列のセルの幅 (長さで同じ幅を書いた列と同じ)', async () => {
    // 本文の幅 112mm - 26mm = 243.78pt。2 列目は 243.78 - 58 = 185.78pt、セルの内容は左右の余白 1pt を引いた幅
    const prop = await innerWidth('proportional-column-width(1)');
    const fixed = await innerWidth(`${((112 - 26) * 72) / 25.4 - 58}pt`);
    expect(prop).toBeDefined();
    expect(prop!).toBeCloseTo(fixed!, 1);
    expect(prop!).toBeLessThan(190);
  });
});
