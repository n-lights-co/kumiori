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
  it('透視 (perspective()・透視の成分を持つ matrix3d()) は未対応として知らせ、変換しない', async () => {
    const p = await matrixOf('transform: perspective(100px) rotateY(30deg)');
    expect(p.m).toBeUndefined();
    expect(p.warnings.join('\n')).toMatch(/未対応の CSS を無視しました: transform: perspective/);
    const m = await matrixOf('transform: matrix3d(1,0,0,0.01, 0,1,0,0, 0,0,1,0, 0,0,0,1)');
    expect(m.m).toBeUndefined();
  });
  it('@supports: 平らにできる 3D の変換は対応、透視は対応していない', () => {
    expect(supportsCssDeclaration('transform', 'rotateX(10deg)')).toBe(true);
    expect(supportsCssDeclaration('rotate', 'y 10deg')).toBe(true);
    expect(supportsCssDeclaration('translate', '1px 2px 3px')).toBe(true);
    expect(supportsCssDeclaration('transform', 'perspective(10px)')).toBe(false);
  });
});
