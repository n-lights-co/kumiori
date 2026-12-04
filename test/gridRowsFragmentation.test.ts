/**
 * grid の行とページの区切り (CSS Grid 1 §12 Fragmenting Grid Layout・CSS Fragmentation 3):
 *  - ページは、行の間で分ける (Class A の区切り)。ページに入らない行の項目は、その行ごと次のページへ送る (行の項目を前後のページに分けない)
 *  - ページより高い項目の行は、項目の中で分ける
 *  - 行をまたぐ項目のある行は、まとめて置く
 *  - 項目の break-before・break-after は、その項目の行へ伝わる。break-inside: avoid の項目の行は分けない
 *  - 項目の無い行・行の間隔 (row-gap) の高さも数える。ページの境目の間隔は、次のページの頭で捨てる
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typesetHtml, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** ページの高さ 200pt (余白 0)。背景の色ごとの箱 (ページの番号と、ページの上からの位置・高さ) */
async function pages(body: string) {
  const html = `<!DOCTYPE html><html><head><style>@page { size: 300pt 200pt; margin: 0 } body { margin: 0; font-size: 10pt; line-height: 12pt }</style></head><body>${body}</body></html>`;
  const r = await typesetHtml(html, { loadFont: loadCachedFont });
  const out = new Map<string, Array<{ page: number; y: number; h: number }>>();
  r.areaTree.sheets.forEach((sh, page) => {
    const rec = (a: AreaNode, oy: number) => {
      const g = a as unknown as { y?: number; height?: number; backgroundColor?: string; padding?: { top?: number }; border?: { top?: { width: number } } };
      const y = oy + (g.y ?? 0);
      const key = g.backgroundColor && g.backgroundColor !== 'transparent' ? String(g.backgroundColor).toLowerCase() : undefined;
      if (key && a.type !== 'line' && a.type !== 'inline') out.set(key, [...(out.get(key) ?? []), { page, y: Math.round(y * 100) / 100, h: Math.round((g.height ?? 0) * 100) / 100 }]);
      for (const c of childrenOf(a)) rec(c, y + (g.padding?.top ?? 0) + (g.border?.top?.width ?? 0));
    };
    rec(sh.page as unknown as AreaNode, 0);
  });
  return { out, pageCount: r.pageCount };
}
const hex = (k: number) => `#${(0x100000 + k * 0x010203).toString(16).slice(-6)}`;
const it3 = (n: number, style: (k: number) => string = () => '') => Array.from({ length: n }, (_, k) => `<div style="background:${hex(k)};${style(k)}">x${k}</div>`).join('');

describe('grid の行とページの区切り', () => {
  it('行の間で分ける: 行の項目は、どれも同じページの同じ位置にあり、ページをまたがない', async () => {
    // 3 列 × 10 行、行の高さ 45pt (60px)、間隔 6pt (8px): 1 ページに 4 行
    const { out, pageCount } = await pages(`<div style="display:grid;grid-template-columns:repeat(3,1fr);grid-auto-rows:60px;row-gap:8px">${it3(30)}</div>`);
    expect(pageCount).toBe(3);
    for (let r = 0; r < 10; r++) {
      const row = [0, 1, 2].map((c) => out.get(hex(r * 3 + c))!);
      for (const b of row) expect(b).toHaveLength(1);
      expect(new Set(row.map((b) => `${b[0].page}:${b[0].y}`)).size).toBe(1);
      expect(row[0][0].y + row[0][0].h).toBeLessThanOrEqual(200.01);
    }
    // 2 ページ目の最初の行は、ページの頭に置く (前の行との間隔は捨てる)
    expect(out.get(hex(12))![0]).toEqual({ page: 1, y: 0, h: 45 });
    expect(out.get(hex(15))![0].y).toBe(51);
  });

  it('ページより高い項目の行は、項目の中で分ける', async () => {
    const tall = Array.from({ length: 30 }, (_, k) => `line ${k}<br>`).join('');
    const { out } = await pages(`<div style="display:grid;grid-template-columns:1fr 1fr"><div style="background:${hex(0)}">${tall}</div><div style="background:${hex(1)}">b</div></div>`);
    expect(out.get(hex(0))!.map((b) => b.page)).toEqual([0, 1]);
  });

  it('行をまたぐ項目のある行は、まとめて次のページへ送る', async () => {
    // 行の高さ 45pt。行 1〜3 を、行 3〜4 をまたぐ項目がつなぐ: 1 ページ目に 3 行 (135pt + 間隔) までは入るが、4 行目と一緒に置く
    const { out } = await pages(
      `<div style="display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:60px;row-gap:4px">${it3(8, (k) => (k === 5 ? 'grid-row:span 2' : ''))}</div>`,
    );
    const y = (k: number) => out.get(hex(k))![0];
    // 項目 5 は行 3 から 2 行をまたぐ: 行 3・4 を同じページに置く
    expect(y(5).page).toBe(y(4).page);
    expect(y(5).h).toBe(93);
    expect(y(6).page).toBe(y(5).page);
  });

  it('項目の break-before: page は、その行の前で改ページする', async () => {
    const { out } = await pages(`<div style="display:grid;grid-template-columns:1fr 1fr">${it3(6, (k) => (k === 3 ? 'break-before:page' : ''))}</div>`);
    // 項目 3 は 2 行目の 2 列目。2 行目 (項目 2・3) が 2 ページ目の頭
    expect(out.get(hex(2))![0]).toMatchObject({ page: 1, y: 0 });
    expect(out.get(hex(3))![0]).toMatchObject({ page: 1, y: 0 });
    expect(out.get(hex(1))![0].page).toBe(0);
  });

  it('break-inside: avoid の項目の行は分けず、次のページへ送る', async () => {
    const lines = (n: number) => Array.from({ length: n }, (_, k) => `l${k}<br>`).join('');
    // 前に 12 行 (144pt) の段落を置き、残り 56pt に 8 行 (96pt) の項目は入らない
    const { out } = await pages(`<p style="margin:0">${lines(12)}</p><div style="display:grid;grid-template-columns:1fr 1fr"><div style="background:${hex(0)};break-inside:avoid">${lines(8)}</div><div style="background:${hex(1)}">b</div></div>`);
    expect(out.get(hex(0))).toEqual([{ page: 1, y: 0, h: 96 }]);
  });
});
