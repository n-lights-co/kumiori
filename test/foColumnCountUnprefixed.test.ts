/**
 * fo:block-container の接頭辞の無い column-count・column-gap (D-158)。
 * column-count・column-gap は fo:region-body のプロパティ (XSL 1.1 §7.27.2・§7.27.3 の Applies to)。fo:block-container の段組はアンテナハウスの
 * 拡張で、拡張の名前は axf:column-count・axf:column-gap。接頭辞の無い名前を fo:block-container に書くのは、標準の名前の意味を変える拡張の書き方なので、
 * 互換モード (--compat antenna) だけで読み、仕様どおりのモードでは読まずに (1 段のまま) 知らせる。axf: の付いた名前は、どのモードでも読む
 * (https://www.w3.org/TR/xsl11/ 2026-11-28 取得)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

async function lay(text: string, compat: string) {
  const r = await typeset(text, { name: 't.fo', loadFont: loadCachedFont, compat } as never);
  const xs = new Set<number>();
  const rec = (a: AreaNode, ox: number) => {
    const x = ox + ((a as unknown as { x?: number }).x ?? 0);
    if (a.type === 'line') return void xs.add(Math.round(x));
    for (const c of childrenOf(a)) rec(c, x);
  };
  rec(r.areaTree.sheets[0].page as unknown as AreaNode, 0);
  return { columns: xs.size, warnings: r.warnings.map((w) => (typeof w === 'string' ? w : (w as { message: string }).message)).join('\n') };
}
const L = Array.from({ length: 10 }, (_, k) => `<fo:block>L${k}</fo:block>`).join('');
const fo = (attrs: string) =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="300pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block-container ${attrs}>${L}</fo:block-container></fo:flow></fo:page-sequence></fo:root>`;

describe('fo:block-container の接頭辞の無い column-count・column-gap', () => {
  it('仕様どおりのモードでは読まずに 1 段で組み、知らせる', async () => {
    const r = await lay(fo('column-count="2" column-gap="12pt"'), 'spec');
    expect(r.columns).toBe(1);
    expect(r.warnings).toMatch(/column-count \(fo:block-container。--compat antenna のときだけ解釈する/);
    expect(r.warnings).toMatch(/column-gap \(fo:block-container/);
  });
  it('互換モードでは、これまでどおり読む', async () => {
    const r = await lay(fo('column-count="2" column-gap="12pt"'), 'antenna');
    expect(r.columns).toBe(2);
    expect(r.warnings).not.toMatch(/column-count/);
  });
  for (const compat of ['spec', 'antenna']) {
    it(`axf:column-count・axf:column-gap は、どのモードでも読む (${compat})`, async () => {
      const r = await lay(fo('axf:column-count="2" axf:column-gap="12pt"'), compat);
      expect(r.columns).toBe(2);
      expect(r.warnings).not.toMatch(/column-count|column-gap/);
    });
  }
});
