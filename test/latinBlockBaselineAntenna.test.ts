/**
 * XSL-FO の互換モード (--compat antenna) の、欧文のブロック (xml:lang が ja・zh・ko でない) の最初の行の基線。
 * アンテナハウスの見本では、書体によらず、字の大きさの 0.054 倍だけ上にある (行の上 = (行送り + (ascent − descent − 0.108) × 字の大きさ) / 2)。
 * 仕様のモードは変えない
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const fo = (lang: string) =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" font-family="serif" font-size="10pt" line-height="20pt" xml:lang="${lang}"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="300pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block>Hxg</fo:block></fo:flow></fo:page-sequence></fo:root>`;

/** 最初の字 H の基線の位置 (ページの上から) */
async function baseline(lang: string, compat: 'spec' | 'antenna') {
  const r = await typeset(fo(lang), { name: 't.fo', loadFont: loadCachedFont, compat } as never);
  let y: number | undefined;
  const rec = (a: any, oy: number) => {
    const yy = oy + (a.y ?? 0);
    if (a.type === 'glyph' && a.text === 'H' && y === undefined) y = yy;
    for (const c of childrenOf(a)) rec(c, yy);
  };
  rec(r.areaTree.sheets[0].page, 0);
  return y!;
}

describe('互換モードの欧文のブロックの基線', () => {
  it('互換モードでは、欧文のブロックの最初の行の基線が、仕様のモードの行の上下の決め方より字の大きさの 0.054 倍 (0.54pt) 上', async () => {
    const spec = await baseline('en', 'spec');
    const ah = await baseline('en', 'antenna');
    // この文書 (行送り 20pt・字の大きさ 10pt) では、直す前の互換モードの基線は仕様のモードと同じ所だった。互換モードだけ 0.54pt 上がる
    expect(spec - ah).toBeCloseTo(0.54, 4);
    // 和文のブロックは変えない (互換モードの和文のブロックの基線は、和文の字の上下で決まる)
    expect(await baseline('ja', 'antenna')).toBeCloseTo(24.79, 2);
  });
});
