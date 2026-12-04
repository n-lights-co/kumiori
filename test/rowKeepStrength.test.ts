/**
 * 表の行・リストの項目の keep-with-next・keep-with-previous の整数の強さ (XSL-FO の仕様どおりのモード)。
 * keep の整数は強さで、always はどの整数より強い (XSL 1.1 §7.20.4・§7.20.5)。全部の keep を満たせないときは、弱いものから破る (§4.8)。
 * つながった行の並びが新しいページにも入らないときは、前の部分がページに入る範囲の、いちばん弱いつながり (同じ強さなら最後のもの) で切る
 * (ブロックの並びと同じ決め方。test/keepStrengthWithin.test.ts)。前は、整数を always と同じに扱い、並びがページの 9 割を超えた所で切った。
 * 互換モード (--compat antenna) は、これまでどおり強さを比べない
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
/** 名前 p の 1 から n までの、ページの番号の並び (同じページの続きを 1 つにまとめた、ページごとの [最初, 最後]) */
function runs(m: Map<string, number>, p: string, n: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let k = 1; k <= n; k++) {
    const pg = m.get(`${p}${k}`)!;
    if (out.length && m.get(`${p}${out[out.length - 1][1]}`) === pg) out[out.length - 1][1] = k;
    else out.push([k, k]);
  }
  return out;
}

/** ページは 300pt × 200pt、余白 20pt。本文の高さ 160pt に、12pt の行が 13 行入る */
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" font-family="sans-serif" font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="200pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
const B = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<fo:block>${p}${k + 1}</fo:block>`).join('');
/** k 番目 (1 から) の行の属性を attr(k) で書いた、1 行ずつの n 行の表 (header があれば見出しの行) */
const table = (n: number, attr: (k: number) => string, header = '') =>
  `<fo:table width="100%">${header ? `<fo:table-header><fo:table-row><fo:table-cell><fo:block>${header}</fo:block></fo:table-cell></fo:table-row></fo:table-header>` : ''}<fo:table-body>${Array.from({ length: n }, (_, k) => `<fo:table-row ${attr(k + 1)}><fo:table-cell><fo:block>R${k + 1}</fo:block></fo:table-cell></fo:table-row>`).join('')}</fo:table-body></fo:table>`;
const list = (n: number, attr: (k: number) => string) =>
  `<fo:list-block>${Array.from({ length: n }, (_, k) => `<fo:list-item ${attr(k + 1)}><fo:list-item-label end-indent="label-end()"><fo:block>*</fo:block></fo:list-item-label><fo:list-item-body start-indent="body-start()"><fo:block>I${k + 1}</fo:block></fo:list-item-body></fo:list-item>`).join('')}</fo:list-block>`;

describe('表の行の keep-with-next・keep-with-previous の整数の強さ (XSL 1.1 §4.8・§7.20.4・§7.20.5)', () => {
  it('1 ページに入らない並びは、いちばん弱いつながりで切る', async () => {
    // 8 行目の後ろだけが 2、ほかは 5
    const m = await pages(fo(table(20, (k) => (k === 8 ? 'keep-with-next="2"' : k < 20 ? 'keep-with-next="5"' : ''))));
    expect(runs(m, 'R', 20)).toEqual([
      [1, 8],
      [9, 20],
    ]);
  });

  it('同じ強さなら、前の部分がページに入る範囲で最後のつながりで切る', async () => {
    const m = await pages(fo(table(20, (k) => (k < 20 ? 'keep-with-next="5"' : ''))));
    expect(runs(m, 'R', 20)).toEqual([
      [1, 13],
      [14, 20],
    ]);
  });

  it('弱いつながりで切った後ろの always の並びも、ページに入る範囲で最後のつながりで切る', async () => {
    // keep-with-previous: 6 行目の前だけが 3、2 行目から後ろは always
    const m = await pages(fo(B('P', 2) + table(20, (k) => (k === 6 ? 'keep-with-previous="3"' : k > 1 ? 'keep-with-previous="always"' : ''))));
    expect(m.get('P2')).toBe(0);
    expect(runs(m, 'R', 20)).toEqual([
      [1, 5],
      [6, 18],
      [19, 20],
    ]);
  });

  it('繰り返す見出しのある表: 見出しの分を除いた高さに入る範囲で切る', async () => {
    const m = await pages(fo(table(20, (k) => (k < 20 ? 'keep-with-next="5"' : ''), 'H')));
    expect(runs(m, 'R', 20)).toEqual([
      [1, 12],
      [13, 20],
    ]);
  });

  it('新しいページに入る並びは切らずに、次のページへ送る', async () => {
    const m = await pages(fo(B('P', 8) + table(10, (k) => (k === 4 ? 'keep-with-next="1"' : k < 10 ? 'keep-with-next="5"' : ''))));
    expect(m.get('P8')).toBe(0);
    expect(runs(m, 'R', 10)).toEqual([[1, 10]]);
    expect(m.get('R1')).toBe(1);
  });

  it('互換モードは、強さを比べない (前のとおり)', async () => {
    const m = await pages(fo(table(20, (k) => (k === 8 ? 'keep-with-next="2"' : k < 20 ? 'keep-with-next="5"' : ''))), 'antenna');
    expect(m.get('R8')).toBe(m.get('R9'));
  });
});

describe('リストの項目の keep の整数の強さ', () => {
  it('keep-with-previous の弱いつながりで切る', async () => {
    const m = await pages(fo(list(20, (k) => (k === 10 ? 'keep-with-previous="1"' : k > 1 ? 'keep-with-previous="4"' : ''))));
    expect(runs(m, 'I', 20)).toEqual([
      [1, 9],
      [10, 20],
    ]);
  });
});
