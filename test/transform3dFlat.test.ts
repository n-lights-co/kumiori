/**
 * 3D の変換 (CSS Transforms 2 §12) を、透視の無いものは、4 × 4 の行列で合成してから z = 0 の面へ正射影した 2D の行列として描く。
 * 透視 (perspective()・透視の成分を持つ matrix3d()) は平らにできないので、これまでどおり未対応として知らせる
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { typesetHtml, walkAreaTree } from '../src/index';
import type { Area } from '../src/types';
import { supportsCssDeclaration } from '../src/cssCascade';
import { loadFont, prepareFonts } from './paintPixels';

beforeAll(prepareFonts, 300_000);

const page = (style: string) =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>t</title><style>@page { size: 200pt 200pt; margin: 0 } body { margin: 0 } div { width: 100pt; height: 40pt; margin: 20pt; background: #00f }</style></head><body><div style="${style}"></div></body></html>`;
async function matrixOf(style: string) {
  const r = await typesetHtml(page(style), { name: 't.html', loadFont });
  let m: number[] | undefined;
  walkAreaTree(r.areaTree, (a) => void ((a as Area).transform && !m && (m = (a as Area).transform)));
  return { m: m?.map((v) => +v.toFixed(6)), warnings: r.warnings };
}
const near = (a: number[] | undefined, b: number[]) => {
  expect(a).toBeDefined();
  a!.forEach((v, k) => expect(v).toBeCloseTo(b[k], 3));
};

describe('3D の変換を平らにする', () => {
  it('rotateX は縦を cos 倍、rotateY は横を cos 倍に縮める (原点は箱の中央)', async () => {
    // 箱の中央 (左上から 50, 20)
    const x = await matrixOf('transform: rotateX(60deg)');
    near(x.m, [1, 0, 0, 0.5, 0, 10]);
    expect(x.warnings).toEqual([]);
    near((await matrixOf('transform: rotateY(180deg)')).m, [-1, 0, 0, 1, 100, 0]);
  });
  it('合成してから平らにする (rotateX(60deg) rotateX(-60deg) は動かさない)。translateZ・scaleZ は平らな箱を動かさない', async () => {
    const r = await matrixOf('transform: rotateX(60deg) rotateX(-60deg) translateZ(100px) scaleZ(3)');
    // 動かさない変換は、変換の無い箱と同じ (行列を付けない)
    if (r.m) near(r.m, [1, 0, 0, 1, 0, 0]);
    expect(r.warnings).toEqual([]);
  });
  it('rotate3d・matrix3d (透視の無いもの)・個別の rotate・translate・scale の 3D の値', async () => {
    const z = await matrixOf('transform: rotate3d(0, 0, 1, 90deg)');
    near(z.m, [0, 1, -1, 0, 70, -30]);
    near((await matrixOf('transform: matrix3d(2,0,0,0, 0,1,0,0, 0,0,1,0, 10,0,5,1)')).m, [2, 0, 0, 1, -42.5, 0]);
    near((await matrixOf('rotate: x 60deg')).m, [1, 0, 0, 0.5, 0, 10]);
    const t = await matrixOf('translate: 10px 0 50px; scale: 1 1 2');
    near(t.m, [1, 0, 0, 1, 7.5, 0]);
    expect(t.warnings).toEqual([]);
  });
  it('透視 (perspective()・透視の成分を持つ matrix3d()) は、2D の変換にせず、射影 (Area.projective) にする (描くときに画像にする)', async () => {
    const proj = async (style: string) => {
      const r = await typesetHtml(page(style), { name: 't.html', loadFont });
      let h: number[] | undefined;
      walkAreaTree(r.areaTree, (a) => void ((a as Area).projective && !h && (h = (a as Area).projective)));
      return { h, warnings: r.warnings };
    };
    const p = await proj('transform: perspective(100px) rotateY(30deg)');
    expect(p.h).toHaveLength(9);
    // 透視で割る成分 (x の係数) がある
    expect(Math.abs(p.h![6])).toBeGreaterThan(1e-4);
    expect(p.warnings).toEqual([]);
    const m = await proj('transform: matrix3d(1,0,0,0.01, 0,1,0,0, 0,0,1,0, 0,0,0,1)');
    expect(m.h).toHaveLength(9);
    // 射影は原点 (箱の中央) を動かさない: 中央の点はそのまま写る
    const at = (h: number[], x: number, y: number) => [(h[0] * x + h[1] * y + h[2]) / (h[6] * x + h[7] * y + h[8]), (h[3] * x + h[4] * y + h[5]) / (h[6] * x + h[7] * y + h[8])];
    near(at(p.h!, 50, 20), [50, 20]);
  });
  it('親の perspective (perspective-origin を原点に移した透視) を、子の 3D の変換の前に掛ける (CSS Transforms 2 §6.1)', async () => {
    const r = await typesetHtml('<!doctype html><html><head><style>@page { size: 300pt 200pt; margin: 0 } body { margin: 0 }</style></head><body><div style="perspective: 200px; perspective-origin: 0 0; width: 200px"><div style="height: 40px; transform: rotateY(30deg); background: #00f"></div></div></body></html>', { name: 't.html', loadFont });
    let h: number[] | undefined;
    walkAreaTree(r.areaTree, (a) => void ((a as Area).projective && !h && (h = (a as Area).projective)));
    expect(h).toHaveLength(9);
    expect(r.warnings).toEqual([]);
  });
  it('@supports: 平らにできる 3D の変換も、透視も対応', () => {
    expect(supportsCssDeclaration('transform', 'rotateX(10deg)')).toBe(true);
    expect(supportsCssDeclaration('rotate', 'y 10deg')).toBe(true);
    expect(supportsCssDeclaration('translate', '1px 2px 3px')).toBe(true);
    expect(supportsCssDeclaration('transform', 'perspective(10px)')).toBe(true);
    expect(supportsCssDeclaration('perspective', '100px')).toBe(true);
    expect(supportsCssDeclaration('perspective-origin', 'left 10px')).toBe(true);
    expect(supportsCssDeclaration('perspective', '-1px')).toBe(false);
  });
});
