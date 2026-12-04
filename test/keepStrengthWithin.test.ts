/**
 * XSL-FO の keep の残り: 表の行と段組のコンテナーの中の within-page・within-column の区別と、keep の強さの比べ方。
 * - keep-together・keep-with-next・keep-with-previous の within-page は同じページの領域、within-column は同じ段の領域に置く
 *   (XSL 1.1 §7.20.3〜§7.20.5)。段の区切りは within-page の keep を破らない (§4.8)。表の行 (§7.20.3 は fo:table-row にも当たる) と、
 *   ブロックのコンテナーの段組 (アンテナハウスの拡張の axf:column-count) の中でも同じ
 * - keep の値の整数は強さで、大きいほど強く、always はどの整数より強い (§7.20.3〜§7.20.5)。全部の keep を満たせないときは、弱い keep から
 *   緩める (§4.8)。つながりの並び (keep-with-next) が新しいページにも入らなければ、いちばん弱いつながりで区切る。前とのつながりより弱い
 *   keep-together のブロックは、送らずに分ける
 * HTML の break-inside: avoid-page と段組の段の区切りは、test/layoutChromium.test.ts で Chromium と比べる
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
/** 字は 10pt、行の高さ 12pt。ページは 300pt × 200pt、余白 20pt (本文の高さ 160pt。13 行)。cols があれば region-body を段組に */
const fo = (body: string, cols = '') =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" font-family="sans-serif" font-size="10pt" line-height="12pt" widows="1" orphans="1"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="200pt" margin="20pt"><fo:region-body${cols}/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
const L = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<fo:block>${p}${k + 1}</fo:block>`).join('');
const COLS = ' column-count="2" column-gap="10pt"';

describe('表の行の keep-together の within-page と within-column (XSL 1.1 §7.20.3・§4.8)', () => {
  const doc = (keep: string) => fo(`${L('P', 8)}<fo:table width="100%"><fo:table-body><fo:table-row ${keep}><fo:table-cell>${L('R', 12)}</fo:table-cell></fo:table-row></fo:table-body></fo:table>`, COLS);
  for (const compat of ['spec', 'antenna']) {
    it(`within-page だけなら、同じページの次の段へ分ける。within-column・成分の無い形は、次の段へ送る (${compat})`, async () => {
      // 1 段目の残りは 5 行。行は 12 行
      const p = await lay(doc('keep-together.within-page="always"'), compat);
      expect(at(p, 'R1')).toMatchObject({ page: 0, x: 20 });
      expect(at(p, 'R12')).toMatchObject({ page: 0, x: 155 });
      for (const k of ['keep-together.within-column="always"', 'keep-together="always"']) {
        const c = await lay(doc(k), compat);
        expect(at(c, 'R1')).toMatchObject({ page: 0, x: 155, y: 20 });
      }
    });
  }
});

describe('ブロックのコンテナーの段組の中の within-page と within-column', () => {
  const bc = (keep: string, after = 30) => `<fo:block-container axf:column-count="2" axf:column-gap="10pt">${L('P', 8)}<fo:block ${keep}>${L('K', 6)}</fo:block>${L('Q', after)}</fo:block-container>`;
  for (const compat of ['spec', 'antenna']) {
    it(`ページをまたぐ段組: within-page だけなら同じページの次の段へ分け、within-column なら次の段へ送る (${compat})`, async () => {
      const p = await lay(fo(bc('keep-together.within-page="always"')), compat);
      expect(at(p, 'K1')).toMatchObject({ page: 0, x: 20 });
      expect(at(p, 'K6')).toMatchObject({ page: 0, x: 155 });
      const c = await lay(fo(bc('keep-together.within-column="always"')), compat);
      expect(at(c, 'K1')).toMatchObject({ page: 0, x: 155, y: 20 });
      expect(at(c, 'K6')).toMatchObject({ page: 0, x: 155 });
    });
    it(`1 つの箱に組む段組 (高さを決めたもの) でも同じ (${compat})`, async () => {
      const box = (keep: string) => `<fo:block-container height="120pt" axf:column-count="2" axf:column-gap="10pt">${L('P', 7)}<fo:block ${keep}>${L('K', 4)}</fo:block>${L('Q', 4)}</fo:block-container>`;
      const p = await lay(fo(box('keep-together.within-page="always"')), compat);
      expect(at(p, 'K1').x).toBe(20);
      expect(at(p, 'K4').x).toBe(155);
      const c = await lay(fo(box('keep-together.within-column="always"')), compat);
      expect(at(c, 'K1')).toMatchObject({ x: 155, y: 20 });
    });
  }
});

describe('keep の強さ: 整数は強さで、always はどの整数より強い。全部を満たせなければ、弱い keep から緩める (XSL 1.1 §7.20・§4.8)', () => {
  it('keep-with-next の並びが新しいページにも入らなければ、いちばん弱いつながりで区切る', async () => {
    const B = (kwn: string, p: string) => `<fo:block keep-with-next="${kwn}">${L(p, 3)}</fo:block>`;
    // 並びは A〜G の 21 行で、1 ページ (13 行) に入らない。C と D の間のつながり (強さ 1) がいちばん弱い
    const ls = await lay(fo(`${L('P', 2)}${B('always', 'A')}${B('always', 'B')}${B('1', 'C')}${B('always', 'D')}${B('always', 'E')}${B('3', 'F')}${L('G', 3)}`));
    expect(at(ls, 'C3').page).toBe(0);
    expect(at(ls, 'D1')).toMatchObject({ page: 1, y: 20 });
    expect(at(ls, 'G3').page).toBe(1);
    // 同じ強さなら、後ろのつながりから緩める (並びの頭をできるだけ長く保つ): A〜D と E の頭 (13 行) を新しいページに一緒に置き、E と F の間で区切る
    const eq = await lay(fo(`${L('P', 2)}${B('2', 'A')}${B('2', 'B')}${B('2', 'C')}${B('2', 'D')}${B('2', 'E')}${B('2', 'F')}${L('G', 3)}`));
    expect(at(eq, 'P2').page).toBe(0);
    expect(at(eq, 'A1')).toMatchObject({ page: 1, y: 20 });
    expect(at(eq, 'E1').page).toBe(1);
    expect(at(eq, 'F1').page).toBe(2);
  });

  it('並びと keep-together を一緒に満たせなければ、弱いほうを緩める。一緒に満たせるなら、並びの前で区切って両方を守る', async () => {
    // 見出し (1 行) と 13 行のブロックは、1 ページ (13 行) に一緒には入らない。ブロックだけなら入る
    const doc = (kwn: string, kt: string, n = 13) => fo(`${L('P', 6)}<fo:block keep-with-next="${kwn}">HEAD</fo:block><fo:block keep-together="${kt}">${L('K', n)}</fo:block>`);
    // keep-together が弱い: 送らずに、見出しの後ろで分ける
    const weak = await lay(doc('always', '5'));
    expect([at(weak, 'HEAD').page, at(weak, 'K1').page, at(weak, 'K13').page]).toEqual([0, 0, 1]);
    // 強さが同じ (always): 前のとおり、ブロックを送る (見出しとのつながりを破る)
    const strong = await lay(doc('always', 'always'));
    expect([at(strong, 'HEAD').page, at(strong, 'K1').page]).toEqual([0, 1]);
    // つながりのほうが弱い: keep-together を守って送る
    const kwn = await lay(doc('1', '5'));
    expect([at(kwn, 'HEAD').page, at(kwn, 'K1').page, at(kwn, 'K13').page]).toEqual([0, 1, 1]);
    // 一緒に入るなら (ブロック 8 行)、強さによらず、見出しの前で区切る
    const both = await lay(doc('always', '5', 8));
    expect([at(both, 'HEAD').page, at(both, 'K1').page, at(both, 'K8').page]).toEqual([1, 1, 1]);
  });
});
