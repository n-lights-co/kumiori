/**
 * 3D の文脈 (CSS Transforms 2 §6.2・§8 の transform-style: preserve-3d) と backface-visibility (§9)。
 * 文脈の中の変換の箱は、根の 3D の空間で合成し (平らにしない)、箱ごとの絵を奥行きの遠い順に描く (交わる面は切り分けない)。
 * 裏が見える向きの backface-visibility: hidden の箱は描かない
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typeset, walkAreaTree } from '../src/index';
import type { Area } from '../src/types';
import { supportsCssDeclaration } from '../src/cssCascade';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const doc = (body: string, css = '') =>
  `<!doctype html><html lang="en"><head><title>t</title><style>@page { size: 300px 200px; margin: 0 } body { margin: 0 } ${css}</style></head><body>${body}</body></html>`;

/** PNG (96 dpi) の (x, y) px の色 */
async function pixels(html: string): Promise<(x: number, y: number) => [number, number, number]> {
  const r = await typeset(html, { kind: 'html', loadFont: loadCachedFont });
  expect(r.warnings).toEqual([]);
  const png = await r.renderPageToPng(0, { dpi: 96 });
  const { PNG } = await import('pngjs');
  const img = PNG.sync.read(Buffer.from(png));
  return (x, y) => {
    const i = (y * img.width + x) * 4;
    return [img.data[i], img.data[i + 1], img.data[i + 2]];
  };
}
const isRed = ([r, g, b]: [number, number, number]) => r > 180 && g < 80 && b < 80;
const isBlue = ([r, g, b]: [number, number, number]) => b > 150 && r < 80 && g < 80;

const CARD =
  '.scene { perspective: 400px; width: 160px; height: 100px; margin: 20px } .card { position: relative; width: 160px; height: 100px; transform-style: preserve-3d; transform: rotateY(var(--r)) } .face { position: absolute; inset: 0; backface-visibility: hidden } .front { background: #e00000 } .back { background: #0000e0; transform: rotateY(180deg) }';
const card = (deg: number) => doc(`<div class="scene"><div class="card" style="--r: ${deg}deg"><div class="face front"></div><div class="face back"></div></div></div>`, CARD);

describe('transform-style: preserve-3d と backface-visibility', () => {
  it('裏返したカード: 表の面は裏向きなので描かず、裏の面 (rotateY(180deg)) が見える', async () => {
    const at = await pixels(card(160));
    expect(isBlue(at(100, 70))).toBe(true);
    const front = await pixels(card(20));
    expect(isRed(front(100, 70))).toBe(true);
  });
  it('文脈の中の箱は、根の 3D の空間で合成する (rotateY(60deg) の中の rotateY(-60deg) は、もとの向き)', async () => {
    const r = await typeset(
      doc('<div style="transform-style:preserve-3d;transform:rotateY(60deg);width:200px;height:100px;margin:20px"><div style="transform:rotateY(-60deg);height:50px;background:#e00000"></div></div>'),
      { kind: 'html', loadFont: loadCachedFont },
    );
    let h: number[] | undefined;
    walkAreaTree(r.areaTree, (a) => void ((a as Area).scene3d && !(a as Area).sceneRoot && (h = (a as Area).scene3d!.h)));
    expect(h).toBeDefined();
    // 合成した行列は単位行列 (平らにしてから掛けると、横が cos²60° = 1/4 に縮む)
    [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((v, k) => expect(h![k]).toBeCloseTo(v, 6));
  });
  it('奥行きの順: translateZ の大きい (手前の) 箱を、文書の順に関わらず上に描く', async () => {
    const at = await pixels(
      doc(
        '<div style="perspective:500px;margin:20px"><div style="position:relative;width:200px;height:120px;transform-style:preserve-3d"><div style="position:absolute;left:0;top:0;width:120px;height:80px;background:#e00000;transform:translateZ(40px)"></div><div style="position:absolute;left:40px;top:30px;width:120px;height:80px;background:#0000e0;transform:translateZ(-40px)"></div></div></div>',
      ),
    );
    // 重なる所は、手前の赤 (後に書いた青は奥)
    expect(isRed(at(110, 75))).toBe(true);
  });
  it('文脈の外の backface-visibility: hidden: rotateY(180deg) の箱は描かず、scaleX(-1) の箱 (裏ではない) は描く', async () => {
    const at = await pixels(
      doc('<div style="width:100px;height:60px;margin:10px;background:#e00000;transform:rotateY(180deg);backface-visibility:hidden"></div><div style="width:100px;height:60px;margin:10px;background:#0000e0;transform:scaleX(-1);backface-visibility:hidden"></div>'),
    );
    expect(isRed(at(60, 40))).toBe(false);
    expect(isBlue(at(60, 120))).toBe(true);
  });
  it('重ね合わせをまとめる性質 (opacity < 1) のある preserve-3d は flat (文脈を作らない)', async () => {
    const r = await typeset(
      doc('<div style="transform-style:preserve-3d;opacity:0.5;transform:rotateY(60deg);width:200px;height:100px"><div style="transform:rotateY(-60deg);height:50px;background:#e00000"></div></div>'),
      { kind: 'html', loadFont: loadCachedFont },
    );
    let scene = false;
    walkAreaTree(r.areaTree, (a) => void ((a as Area).sceneRoot && (scene = true)));
    expect(scene).toBe(false);
  });
  it('交わる面は、交わりで切り分けて奥行きの順に描く (PNG・PDF・SVG。切った部分は切り抜き)', async () => {
    const html = doc(
      '<div style="perspective:600px;margin:20px;width:160px"><div style="position:relative;width:160px;height:160px;transform-style:preserve-3d;transform:rotateX(15deg) rotateY(35deg)"><div style="position:absolute;inset:0;background:#00b000"></div><div style="position:absolute;inset:0;background:#e0b000;transform:rotateY(70deg)"></div></div></div>',
      '@page { size: 300px 220px }',
    );
    const r = await typeset(html, { kind: 'html', loadFont: loadCachedFont });
    expect(r.warnings).toEqual([]);
    let cut = 0;
    let parts = 0;
    walkAreaTree(r.areaTree, (a) => {
      const ps = (a as Area).scene3d?.parts;
      if (ps?.some((p) => p.poly)) cut++;
      parts += ps?.length ?? 0;
    });
    // 後に入れた面 (rotateY(70deg)) が、根の面 (変換の無い緑の面を含む) の平面で 2 つに切られる (部分は 1 + 2)
    expect(cut).toBe(1);
    expect(parts).toBe(3);
    const svg = await r.renderPageToSvg(0);
    expect((svg.match(/<clipPath/g) ?? []).length).toBeGreaterThanOrEqual(2);
    const pdf = Buffer.from(await r.toPdf()).toString('latin1');
    expect(pdf.length).toBeGreaterThan(1000);
    const { PNG } = await import('pngjs');
    const img = PNG.sync.read(Buffer.from(await r.renderPageToPng(0, { dpi: 96 })));
    let green = 0;
    let yellow = 0;
    for (let i = 0; i < img.data.length; i += 4) {
      const [R, G, B] = [img.data[i], img.data[i + 1], img.data[i + 2]];
      if (G > 150 && R < 60 && B < 60) green++;
      if (R > 180 && G > 150 && B < 60) yellow++;
    }
    expect(green).toBeGreaterThan(2000);
    expect(yellow).toBeGreaterThan(1000);
  });
  it('@supports: transform-style と backface-visibility', () => {
    expect(supportsCssDeclaration('transform-style', 'preserve-3d')).toBe(true);
    expect(supportsCssDeclaration('backface-visibility', 'hidden')).toBe(true);
    expect(supportsCssDeclaration('transform-style', '3d')).toBe(false);
  });
});
