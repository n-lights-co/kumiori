/**
 * 段組の段の高さをそろえる (釣り合わせる) とき、break-after: avoid・avoid-column で結んだ並びを段の境目で分ける高さを選ばない
 * (CSS Multi-column 1 §7.1 は、区切りの規則を守った上で段の高さをそろえる。break-after の avoid・avoid-column は、段の区切りを
 * 避ける (CSS Fragmentation 3 §3.1・§4.4))。avoid-page は段の区切りを避けないので、ふだんの釣り合わせのまま。
 * Chromium も同じ (7 つの段落を break-after: avoid で結ぶと、全部を 1 段目に置く。avoid-page なら 4 つと 3 つ)。
 * --style ah では、avoid-page も段の区切りを避ける (アンテナハウスの見本に合わせる互換の動き)
 * (https://www.w3.org/TR/css-multicol-1/・https://www.w3.org/TR/css-break-3/ 2026-11-29 取得)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const html = (v: string, last = 'auto') =>
  `<!doctype html><html lang="en"><head><style>@page{size:400px 400px;margin:20px} body{margin:0;font:10px/12px serif} .c{columns:2;column-gap:12px;width:300px} p{margin:0;break-after:${v}} p:last-child{break-after:${last}}</style></head><body><div class="c">${Array.from({ length: 7 }, (_, k) => `<p>P${k}</p>`).join('')}</div></body></html>`;

/** 段落ごとの、段の番号 (0 は 1 段目) */
async function columns(v: string, style?: string, last?: string) {
  const r = await typeset(html(v, last), { name: 't.html', loadFont: loadCachedFont, ...(style ? { style } : {}) } as never);
  const xs: number[] = [];
  const textOf = (a: AreaNode): string => (a.type === 'glyph' ? ((a as unknown as { text: string }).text ?? '') : childrenOf(a).map(textOf).join(''));
  const rec = (a: AreaNode, ox: number) => {
    const x = ox + ((a as unknown as { x?: number }).x ?? 0);
    if (a.type === 'line') {
      if (/^P\d/.test(textOf(a).trim())) xs.push(x);
      return;
    }
    for (const c of childrenOf(a)) rec(c, x);
  };
  rec(r.areaTree.sheets[0].page as unknown as AreaNode, 0);
  const x0 = Math.min(...xs);
  return xs.map((x) => (x > x0 + 100 ? 1 : 0));
}

describe('段の釣り合わせと break-after: avoid', () => {
  it('avoid・avoid-column で結んだ並びは分けず、1 段目に置く', async () => {
    expect(await columns('avoid')).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(await columns('avoid-column')).toEqual([0, 0, 0, 0, 0, 0, 0]);
    // 最後の段落にも avoid があり、並びが段組の中身の終わりまでつながるときも同じ
    expect(await columns('avoid', undefined, 'avoid')).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
  it('avoid-page と auto は、ふだんどおりに釣り合わせる (4 つと 3 つ)', async () => {
    expect(await columns('avoid-page')).toEqual([0, 0, 0, 0, 1, 1, 1]);
    expect(await columns('auto')).toEqual([0, 0, 0, 0, 1, 1, 1]);
  });
  it('--style ah では、avoid-page も段の区切りを避ける (アンテナハウスの見本: CSS-Print の目次の例は 7 行を 1 段目に入れる)', async () => {
    expect(await columns('avoid-page', 'ah')).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(await columns('avoid-page', 'ah', 'avoid-page')).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(await columns('avoid-page', undefined, 'avoid-page')).toEqual([0, 0, 0, 0, 1, 1, 1]);
    expect(await columns('auto', 'ah')).toEqual([0, 0, 0, 0, 1, 1, 1]);
  });
});
