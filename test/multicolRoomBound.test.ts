/**
 * 段組の段が取れる高さの上限と、keep どうしのぶつかり。
 * - ページを持たない流れ (高さを決めた箱・float・絶対配置の箱の中) の段組の段は、置く場所の残りより高くしない。それより高い段に入らない
 *   分けない指定のブロックは分ける (XSL 1.1 §7.20.3。CSS Fragmentation 3 §3.3)。
 *   - 90°・270° 回した箱 (reference-orientation) の中では、局所の縦と横がページの横と縦になる。段の高さの上限は、段の block の向きの
 *     ページの大きさ (前は回す前の向きで選び、回した箱の中の横書きの段組の段を、ページの高さで切っていた)。直交する書字方向の箱・float の中も
 *     同じ決め方で、前から合っていたものを確かめる
 *   - XSL-FO の仕様どおりのモードの、top だけで高さの無い絶対配置の箱の中の段組の段は、基準の参照領域 (本文領域) の下端まで (§7.6.1。
 *     前は紙の下端まで)
 * - keep-with-next の見出しの後ろの、keep-together.within-page の表の行は、同じページの段に分けてよいので、見出しを次の段へ送らずに、
 *   見出しの後ろで行を分ける (どちらの keep も守れる。§4.8・§7.20.3。前は行を次の段へ送り、見出しとのつながりを破っていた)。
 *   HTML の break-after: avoid と break-inside: avoid-page は test/layoutChromium.test.ts で Chromium と比べる
 * (https://www.w3.org/TR/xsl11/ 2026-11-27 取得)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

interface Line { page: number; x: number; y: number; t: string }
async function lay(text: string, compat = 'spec') {
  const r = await typeset(text, { name: 't.fo', loadFont: loadCachedFont, compat } as never);
  const lines: Line[] = [];
  const textOf = (a: AreaNode): string => (a.type === 'glyph' ? ((a as unknown as { text: string }).text ?? '') : childrenOf(a).map(textOf).join(''));
  r.areaTree.sheets.forEach((s, page) => {
    // 位置は、回した箱の中でも局所の座標のまま足す (回した箱の中の行どうしの位置を比べる)
    const rec = (a: AreaNode, ox: number, oy: number) => {
      const n = a as unknown as { x?: number; y?: number; border?: { left?: { width?: number }; top?: { width?: number } }; padding?: { left?: number; top?: number } };
      const x = ox + (n.x ?? 0);
      const y = oy + (n.y ?? 0);
      if (a.type === 'line') {
        const t = textOf(a).trim();
        if (t) lines.push({ page, x, y, t });
        return;
      }
      for (const c of childrenOf(a)) rec(c, x + (n.border?.left?.width ?? 0) + (n.padding?.left ?? 0), y + (n.border?.top?.width ?? 0) + (n.padding?.top ?? 0));
    };
    rec(s.page as unknown as AreaNode, 0, 0);
  });
  return lines;
}
const at = (ls: Line[], t: string) => ls.find((l) => l.t === t)!;
const L = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<fo:block>${p}${k + 1}</fo:block>`).join('');
/** 字は 10pt、行の高さ 12pt。ページは 300pt × h、余白 20pt */
const fo = (body: string, h = 200, region = '') =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" font-family="sans-serif" font-size="10pt" line-height="12pt" widows="1" orphans="1"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="${h}pt" margin="20pt"><fo:region-body${region}/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
/** 2 段の段組の中の、17 行 (204pt) の分けない指定のブロックと 2 行 */
const MC = `<fo:block-container axf:column-count="2" axf:column-gap="6pt"><fo:block keep-together.within-column="always">${L('K', 17)}</fo:block>${L('A', 2)}</fo:block-container>`;

describe('段組の段が取れる高さの上限 (回した箱・直交する箱・float の中)', () => {
  for (const compat of ['spec', 'antenna']) {
    it(`90° 回した箱の中の段組の段は、局所の block の向き (ページの横、版面の幅 260pt) まで取れる (${compat})`, async () => {
      // 回した箱の局所の大きさは 150pt × 260pt (行の向き × block の向き)。分けない指定のブロック (204pt) は 1 段に入る
      for (const rot of ['90', '270']) {
        const ls = await lay(fo(`<fo:block-container reference-orientation="${rot}" width="150pt" height="260pt">${MC}</fo:block-container>`), compat);
        expect(at(ls, 'K17').x, rot).toBe(at(ls, 'K1').x);
        expect(at(ls, 'A1').x, rot).toBeGreaterThan(at(ls, 'K1').x);
      }
    });

    it(`直交する書字方向の箱の中の縦書きの段組・float の中の段組は、前のとおり (${compat})`, async () => {
      // 縦書きの段組の段の block の向きはページの横 (版面の幅 260pt)。17 行 (204pt) は 1 段に入る
      for (const body of [`<fo:block-container writing-mode="tb-rl" width="260pt">${MC}</fo:block-container>`, `<fo:block-container absolute-position="absolute" top="0pt" left="0pt" writing-mode="tb-rl" width="260pt" height="150pt">${MC}</fo:block-container>`]) {
        const ls = await lay(fo(body), compat);
        expect(at(ls, 'K17').y).toBe(at(ls, 'K1').y);
        expect(at(ls, 'A1').y).toBeGreaterThan(at(ls, 'K1').y);
      }
      // float の中の横書きの段組の段は、版面の高さ (160pt) まで。17 行は入らないので分ける
      const f = await lay(fo(`<fo:float float="start"><fo:block-container width="200pt">${MC}</fo:block-container></fo:float><fo:block>after</fo:block>`), compat);
      expect(at(f, 'K17').x).toBeGreaterThan(at(f, 'K1').x);
    });
  }

  it('仕様どおりのモードの、top だけの絶対配置の箱の中の段組の段は、本文領域の下端まで', async () => {
    // 本文領域は y = 20〜220 (region-body の margin-bottom 60pt)。箱は y = 120 から。分けない指定のブロック 13 行 (156pt) は 100pt に入らないので分ける
    const body = `<fo:block>x</fo:block><fo:block-container absolute-position="absolute" top="100pt" left="0pt" width="260pt"><fo:block-container axf:column-count="2" axf:column-gap="12pt"><fo:block keep-together.within-column="always">${L('K', 13)}</fo:block></fo:block-container></fo:block-container>`;
    const ls = await lay(fo(body, 300, ' margin-bottom="60pt"'));
    expect(at(ls, 'K1')).toMatchObject({ x: 20, y: 120 });
    expect(at(ls, 'K13').x).toBeGreaterThan(100);
    expect(Math.max(...ls.filter((l) => /^K/.test(l.t)).map((l) => l.y + 12))).toBeLessThanOrEqual(220.01);
  });
});

describe('keep どうしのぶつかり: keep-with-next の見出しと、keep-together.within-page の表の行', () => {
  const table = `<fo:block keep-with-next="always">HEAD</fo:block><fo:table width="100%"><fo:table-body><fo:table-row keep-together.within-page="always"><fo:table-cell>${L('R', 12)}</fo:table-cell></fo:table-row></fo:table-body></fo:table>`;
  for (const compat of ['spec', 'antenna']) {
    it(`段組のページ・ブロックのコンテナーの段組の中で、見出しの後ろで行を同じページの次の段へ分ける (${compat})`, async () => {
      for (const ls of [
        await lay(fo(L('P', 7) + table, 200, ' column-count="2" column-gap="10pt"'), compat),
        await lay(fo(`<fo:block-container axf:column-count="2" axf:column-gap="10pt">${L('P', 7)}${table}${L('Z', 20)}</fo:block-container>`), compat),
      ]) {
        expect(at(ls, 'HEAD')).toMatchObject({ page: 0, x: 20, y: 104 });
        expect(at(ls, 'R1')).toMatchObject({ page: 0, x: 20, y: 116 });
        expect(at(ls, 'R12')).toMatchObject({ page: 0, x: 155 });
      }
    });
  }
});
