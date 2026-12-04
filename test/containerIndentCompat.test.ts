/**
 * fo:block-container の中の要素は、コンテナの start-indent・end-indent の値を受け継ぎ、コンテナの内容の端から測る (XSL 1.1 §5.3.2)。
 * 互換モード (--compat antenna) も同じ (アンテナハウスの見本 axf-float-x-alternate-1 などで、中の段落がコンテナの start-indent の分だけ下がる)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const fo = `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" font-family="serif" font-size="10pt" xml:lang="en"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="300pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block-container start-indent="12pt" border="solid 1pt" padding="10pt"><fo:block>H</fo:block></fo:block-container></fo:flow></fo:page-sequence></fo:root>`;

async function xOfH(compat: 'spec' | 'antenna') {
  const r = await typeset(fo, { name: 't.fo', loadFont: loadCachedFont, compat } as never);
  let x: number | undefined;
  const rec = (a: any, ox: number) => {
    const xx = ox + (a.x ?? 0) + (a.type !== 'glyph' ? (a.border?.left?.width ?? 0) + (a.padding?.left ?? 0) : 0);
    if (a.type === 'glyph' && a.text === 'H' && x === undefined) x = ox + (a.x ?? 0);
    for (const c of childrenOf(a)) rec(c, xx);
  };
  rec(r.areaTree.sheets[0].page, 0);
  return x!;
}

describe('block-container の中の start-indent', () => {
  it('互換モードでも、中の段落はコンテナの start-indent (12pt) を受け継ぎ、内容の端 (20 + 12 = 32pt) から 12pt 下がる', async () => {
    expect(await xOfH('antenna')).toBeCloseTo(44, 1);
    expect(await xOfH('spec')).toBeCloseTo(44, 1);
  });
});
