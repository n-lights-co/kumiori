/**
 * 表・リストと、前後のブロックのつながりの強さ (XSL-FO の仕様どおりのモード)。前のブロックの keep-with-next・表の keep-with-previous は、
 * 前のブロックと表の最初の行を、表の keep-with-next・後ろのブロックの keep-with-previous は、表の最後の行と後ろのブロックを同じページに置く
 * (XSL 1.1 §7.20.4・§7.20.5)。全部を満たせないときは、表の行のつながりと強さを比べ、弱いものから破る (§4.8。同じ強さなら後ろのもの)。
 * 表の行のつながりの無い所 (keep の無い行の境目) で区切れば、どの keep も破らない。
 * 前は、表を 1 つの箱として扱い、行の並びを次のページへ送って前の見出しを残し、後ろのブロックを 1 つだけ次のページへ送った。
 * 互換モード (--compat antenna) は、前のとおり
 * (https://www.w3.org/TR/xsl11/ 2026-11-28 取得)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 行の文字 → ページの番号 (0 から) */
async function pages(text: string, compat = 'spec') {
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

/** ページは 300pt × 200pt、余白 20pt。本文の高さ 160pt に、12pt の行が 13 行入る */
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" font-family="sans-serif" font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="200pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
const B = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<fo:block>${p}${k + 1}</fo:block>`).join('');
/** k 番目 (1 から) の行の属性を attr(k) で書いた、1 行ずつの n 行の表 */
const table = (n: number, attr: (k: number) => string, ta = '') =>
  `<fo:table width="100%" ${ta}><fo:table-body>${Array.from({ length: n }, (_, k) => `<fo:table-row ${attr(k + 1)}><fo:table-cell><fo:block>R${k + 1}</fo:block></fo:table-cell></fo:table-row>`).join('')}</fo:table-body></fo:table>`;
const list = (n: number, attr: (k: number) => string) =>
  `<fo:list-block>${Array.from({ length: n }, (_, k) => `<fo:list-item ${attr(k + 1)}><fo:list-item-label end-indent="label-end()"><fo:block>*</fo:block></fo:list-item-label><fo:list-item-body start-indent="body-start()"><fo:block>I${k + 1}</fo:block></fo:list-item-body></fo:list-item>`).join('')}</fo:list-block>`;
const chain = (n: number, v: string) => (k: number) => (k < n ? `keep-with-next="${v}"` : '');

describe('前のブロックと、表の最初の行のつながり', () => {
  it('前のつながりが行のつながりより強ければ、見出しの後ろで行の並びを区切る', async () => {
    const m = await pages(fo(B('P', 4) + '<fo:block keep-with-next="5">H</fo:block>' + table(20, chain(20, '3'))));
    expect([m.get('H'), m.get('R1'), m.get('R8'), m.get('R9')]).toEqual([0, 0, 0, 1]);
  });
  it('前のつながりが弱ければ、表の前で区切る (行の並びは切らない所まで次のページへ)', async () => {
    const m = await pages(fo(B('P', 4) + '<fo:block keep-with-next="2">H</fo:block>' + table(20, chain(20, '5'))));
    expect([m.get('H'), m.get('R1'), m.get('R13'), m.get('R14')]).toEqual([0, 1, 1, 2]);
  });
  it('リストの最初の項目も同じ', async () => {
    const m = await pages(fo(B('P', 4) + '<fo:block keep-with-next="5">H</fo:block>' + list(20, chain(20, '3'))));
    expect([m.get('H'), m.get('I1'), m.get('I8'), m.get('I9')]).toEqual([0, 0, 0, 1]);
  });
});

describe('表の最後の行と、後ろのブロックのつながり', () => {
  it('行のつながりの無い所で区切って、最後の行を後ろのブロックと一緒に次のページへ送る', async () => {
    const m = await pages(fo(table(13, () => '') + '<fo:block keep-with-previous="always">A1</fo:block>' + B('Z', 2)));
    expect([m.get('R12'), m.get('R13'), m.get('A1')]).toEqual([0, 1, 1]);
  });
  it('表の keep-with-next が行のつながりより強ければ、行のつながりで区切る', async () => {
    const m = await pages(fo(table(13, chain(13, '3'), 'keep-with-next="5"') + '<fo:block>A1</fo:block>' + B('Z', 2)));
    expect([m.get('R12'), m.get('R13'), m.get('A1')]).toEqual([0, 1, 1]);
  });
  it('後ろのつながりが行のつながりより弱ければ、後ろのブロックだけを次のページへ', async () => {
    const m = await pages(fo(table(13, chain(13, 'always')) + '<fo:block keep-with-previous="2">A1</fo:block>' + B('Z', 2)));
    expect([m.get('R13'), m.get('A1')]).toEqual([0, 1]);
  });
  it('リストの最後の項目も同じ', async () => {
    const m = await pages(fo(list(13, () => '') + '<fo:block keep-with-previous="4">A1</fo:block>' + B('Z', 2)));
    expect([m.get('I12'), m.get('I13'), m.get('A1')]).toEqual([0, 1, 1]);
  });
});

describe('互換モードは、表を 1 つの箱として扱う (前のとおり)', () => {
  it('前のつながり・後ろのつながり', async () => {
    const a = await pages(fo(B('P', 4) + '<fo:block keep-with-next="5">H</fo:block>' + table(20, chain(20, '3'))), 'antenna');
    expect([a.get('H'), a.get('R1')]).toEqual([0, 1]);
    const b = await pages(fo(table(13, () => '') + '<fo:block keep-with-previous="always">A1</fo:block>' + B('Z', 2)), 'antenna');
    expect([b.get('R13'), b.get('A1')]).toEqual([0, 1]);
  });
});
