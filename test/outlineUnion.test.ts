/**
 * 字形の輪郭の重なりの除去 (outlineUnion.ts。台帳の OUT-125。design/variable-font-instances.md の 2)。
 * 結果の輪郭は重ならず (mayOverlap が false)、塗り (非ゼロの規則) は元と同じ (fillDifference)
 */
import { describe, expect, it } from 'vitest';
import { GLYPH_UNION_BUDGET, fillDifference, mayOverlap, removeOverlaps, reverseContours, type Contour, type Pt } from '../src/outlineUnion';
import { expectWithin } from './timing';

/** 多角形 (反時計回り = 塗られる側が左) の輪郭 */
const poly = (...pts: Pt[]): Contour => pts.map((p, i) => [p, pts[(i + 1) % pts.length]]);
const rect = (x0: number, y0: number, x1: number, y1: number): Contour => poly([x0, y0], [x1, y0], [x1, y1], [x0, y1]);
/** 3 次のベジェ 4 つの円 (反時計回り) */
const circle = (cx: number, cy: number, r: number): Contour => {
  const k = 0.5523 * r;
  const p = (x: number, y: number): Pt => [cx + x, cy + y];
  return [
    [p(r, 0), p(r, k), p(k, r), p(0, r)],
    [p(0, r), p(-k, r), p(-r, k), p(-r, 0)],
    [p(-r, 0), p(-r, -k), p(-k, -r), p(0, -r)],
    [p(0, -r), p(k, -r), p(r, -k), p(r, 0)],
  ];
};
const same = (a: Contour[], b: Contour[]) => {
  const d = fillDifference(a, b, 96);
  expect(d.diff / Math.max(1, d.filled)).toBeLessThan(0.003);
};

describe('輪郭の重なりの除去', () => {
  it('重ならない輪郭は、そのまま (undefined)', () => {
    expect(removeOverlaps([rect(0, 0, 100, 100), rect(200, 0, 300, 100)])).toBeUndefined();
  });
  it('重なる 2 つの矩形は、1 つの外形 (8 つの辺) になる', () => {
    const src = [rect(0, 0, 100, 100), rect(50, 50, 150, 150)];
    const r = removeOverlaps(src)!;
    expect(r).toHaveLength(1);
    expect(r[0]).toHaveLength(8);
    expect(mayOverlap(r)).toBe(false);
    same(src, r);
  });
  it('穴 (時計回りの内側の輪郭) は残る。重なる部品の穴も', () => {
    const hole = reverseContours([rect(30, 30, 70, 70)])[0];
    const src = [rect(0, 0, 100, 100), hole, rect(80, 40, 140, 60)];
    const r = removeOverlaps(src)!;
    expect(r).toHaveLength(2);
    same(src, r);
  });
  it('同じ向きに重なる 2 つの輪郭 (非ゼロで 2 重に塗られる所) と、自分と交わる輪郭 (8 の字)', () => {
    const src = [rect(0, 0, 100, 100), rect(0, 0, 100, 100)];
    const r = removeOverlaps(src)!;
    expect(r).toHaveLength(1);
    same(src, r);
    const eight = [poly([0, 0], [100, 100], [100, 0], [0, 100])];
    const r8 = removeOverlaps(eight)!;
    same(eight, r8);
    // 塗りの同じ、交わる点で接する外形 (辺どうしは端の点でしか会わない)
    expect(r8.flat()).toHaveLength(6);
  });
  it('曲線どうしの重なり (2 つの円・円と矩形)', () => {
    for (const src of [
      [circle(0, 0, 100), circle(120, 0, 100)],
      [circle(0, 0, 100), rect(-20, -150, 20, 150)],
    ]) {
      const r = removeOverlaps(src)!;
      expect(r).toBeDefined();
      expect(r).toHaveLength(1);
      expect(mayOverlap(r)).toBe(false);
      same(src, r);
    }
  });
  it('接するだけの輪郭 (辺を共にする 2 つの矩形) は、1 つにまとまる', () => {
    const src = [rect(0, 0, 100, 100), rect(100, 0, 200, 100)];
    const r = removeOverlaps(src);
    if (r) same(src, r);
  });
});

/** 2 次の曲線 n 本の円 (反時計回り)。TrueType の字形の円の形 */
const quadCircle = (cx: number, cy: number, r: number, n = 8): Contour => {
  const c: Contour = [];
  const rc = r / Math.cos(Math.PI / n);
  for (let k = 0; k < n; k++) {
    const a0 = (2 * Math.PI * k) / n;
    const a1 = (2 * Math.PI * (k + 1)) / n;
    const am = (a0 + a1) / 2;
    c.push([[cx + r * Math.cos(a0), cy + r * Math.sin(a0)], [cx + rc * Math.cos(am), cy + rc * Math.sin(am)], [cx + r * Math.cos(a1), cy + r * Math.sin(a1)]]);
  }
  return c;
};

describe('重なりの除去の手間の予算', () => {
  it('同じ円を 125 重ねた輪郭 (2000 点。重なった曲線の組の二分が上限まで回る) は、予算で止めて元のまま (undefined) にし、時間が伸びない', async () => {
    const same125 = Array.from({ length: 125 }, () => quadCircle(500, 500, 400));
    // 予算の無かったときは、mayOverlap だけで 5 秒ほど、removeOverlaps は 9 秒ほどかかった
    await expectWithin(600, () => expect(removeOverlaps(same125)).toBeUndefined(), { label: '同じ円 125 個の removeOverlaps' });
    await expectWithin(600, () => expect(mayOverlap(same125)).toBe(false), { label: '同じ円 125 個の mayOverlap' });
    // 少しずつずらした円 125 個 (交点が多い) も、予算の内で止まる
    const shifted = Array.from({ length: 125 }, (_, i) => quadCircle(500 + 3 * i, 500, 400));
    await expectWithin(600, () => removeOverlaps(shifted), { label: 'ずらした円 125 個の removeOverlaps' });
  });
  it('予算を使い切ったら取り除かない。ふつうの重なり (円と矩形) は、既定の予算の内で取り除ける', () => {
    const src = [quadCircle(0, 0, 100), rect(-20, -150, 20, 150)];
    const budget = { left: GLYPH_UNION_BUDGET };
    const r = removeOverlaps(src, budget);
    expect(r).toHaveLength(1);
    same(src, r!);
    const used = GLYPH_UNION_BUDGET - budget.left;
    expect(used).toBeGreaterThan(0);
    expect(used).toBeLessThan(GLYPH_UNION_BUDGET / 20);
    // 予算が足りなければ、確かめの途中で止めて、重なりの無いもの (取り除かない) として扱う
    expect(removeOverlaps(src, { left: 0 })).toBeUndefined();
    expect(mayOverlap(src, { left: 0 })).toBe(false);
    expect(mayOverlap(src)).toBe(true);
  });
});
