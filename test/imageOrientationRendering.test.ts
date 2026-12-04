/**
 * image-orientation と image-rendering (CSS Images 3 §5.1・§5.2)
 *  - 画像の置き場の大きさは EXIF の向きを当てたもの (from-image)。none・角度は元の画素から。背景の画像は、いつも EXIF の向き
 *  - 描画先は、元の画素の向き (PDF・PNG) と、デコードした画像の向き (ブラウザーの Canvas) の違いだけを回す。SVG には向きを 1 にした写しを入れる
 *  - image-rendering の smooth・high-quality は PDF の /Interpolate true (PDF/A・PDF/X では付けない)、pixelated・crisp-edges は PNG で近い画素
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont, pageOps } from './helpers';
import { PDFDocument, PDFName } from 'pdf-lib';
import { encodeJpeg } from '../src/jpeg';
import { composeOrientation, exifOrientation, exifToOrientation, invertOrientation, orientationMatrix, parseImageOrientation, withoutExifOrientation, NO_ORIENTATION, sameOrientation } from '../src/exifOrientation';
import { decodePng } from '../src/colorGlyphCanvas';
import { encodePng } from '../src/pixels';
import { unsupportedCssReport } from '../src/cssUnsupported';
import { parseCss } from '../src/htmlPaged';
import { inflateSync } from 'node:zlib';

/** 40 × 20 の JPEG (左半分が黒、右半分が白) に、EXIF の向き v を入れる */
function exifJpeg(v: number): Uint8Array {
  const W = 40;
  const H = 20;
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.fill(x < W / 2 ? 0 : 255, (y * W + x) * 3, (y * W + x) * 3 + 3);
  const jpg = encodeJpeg({ width: W, height: H, components: 3, data }, { quantScale: 0.1 });
  // APP1: "Exif\0\0" + TIFF (MM, 42, IFD の位置 8) + IFD (1 項目: 0x0112 SHORT 1 v) + 次の IFD 0
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, v, 0, 0, 0, 0, 0, 0];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const app1 = [0xff, 0xe1, ((body.length + 2) >> 8) & 0xff, (body.length + 2) & 0xff, ...body];
  const out = new Uint8Array(jpg.length + app1.length);
  out.set(jpg.subarray(0, 2));
  out.set(app1, 2);
  out.set(jpg.subarray(2), 2 + app1.length);
  return out;
}

const doc = async (body: string, css = '', files: Record<string, Uint8Array> = {}) => {
  await ensureFonts(DEFAULT_FONTS.base);
  const html = `<!DOCTYPE html><html><head><title>t</title><style>@page { size: 120mm 120mm; margin: 10mm } body { margin: 0 } img { display: block } ${css}</style></head><body>${body}</body></html>`;
  return typeset(html, { name: 't.html', loadFont: loadCachedFont, files: Object.entries(files).map(([name, data]) => ({ name, data })) });
};
const images = (r: Awaited<ReturnType<typeof typeset>>) => {
  const out: Array<Record<string, unknown>> = [];
  const rec = (a: AreaNode) => {
    if (a.type === 'image') out.push(a as unknown as Record<string, unknown>);
    for (const c of childrenOf(a)) rec(c);
  };
  rec(r.areaTree.sheets[0] as unknown as AreaNode);
  return out;
};

describe('EXIF の向きと、向きの計算', () => {
  it('EXIF の向きを読み、1 に書き換えた写しを作る', () => {
    for (let v = 1; v <= 8; v++) expect(exifOrientation(exifJpeg(v), 'jpeg')).toBe(v);
    const b = exifJpeg(6);
    const c = withoutExifOrientation(b, 'jpeg');
    expect(exifOrientation(c, 'jpeg')).toBe(1);
    expect(exifOrientation(b, 'jpeg')).toBe(6);
    expect(c.length).toBe(b.length);
  });
  it('向きの合成と逆。行列は元の箱を置いた箱に移す', () => {
    for (let v = 1; v <= 8; v++) {
      const o = exifToOrientation(v);
      expect(sameOrientation(composeOrientation(o, invertOrientation(o)), NO_ORIENTATION)).toBe(true);
    }
    // 時計回りに 90 度: 幅 40・高さ 20 の箱の左上 (0, 0) は、幅 20・高さ 40 の箱の右上 (20, 0) へ
    const m = orientationMatrix({ rot: 1 }, 40, 20);
    expect([m[0] * 0 + m[2] * 0 + m[4], m[1] * 0 + m[3] * 0 + m[5]]).toEqual([20, 0]);
    expect([m[0] * 40 + m[2] * 20 + m[4], m[1] * 40 + m[3] * 20 + m[5]]).toEqual([0, 40]);
  });
  it('image-orientation の値: 角度は 90 度の倍数に丸める (同じだけ離れていれば大きい方)', () => {
    expect(parseImageOrientation('from-image')).toBeUndefined();
    expect(parseImageOrientation('none')).toEqual({ rot: 0 });
    expect(parseImageOrientation('90deg')).toEqual({ rot: 1 });
    expect(parseImageOrientation('-90deg')).toEqual({ rot: 3 });
    expect(parseImageOrientation('45deg')).toEqual({ rot: 1 });
    expect(parseImageOrientation('44deg')).toEqual({ rot: 0 });
    expect(parseImageOrientation('0.5turn flip')).toEqual({ rot: 2, flip: true });
    expect(parseImageOrientation('flip')).toEqual({ rot: 0, flip: true });
    expect(parseImageOrientation('flip flip')).toBeNull();
    expect(parseImageOrientation('90')).toBeNull();
    expect(unsupportedCssReport(parseCss('img { image-orientation: 90deg flip; image-rendering: pixelated }'))).toEqual({ unsupported: {}, unknown: {}, invalid: {} });
  });
});

describe('image-orientation', () => {
  const files = { 'a.jpg': exifJpeg(6) };
  it('from-image (初期値): EXIF の向き (時計回りに 90 度) で、縦横を入れ替えた大きさで置く', async () => {
    const [img] = images(await doc('<img src="a.jpg">', '', files));
    expect(img.width).toBeCloseTo(15, 3);
    expect(img.height).toBeCloseTo(30, 3);
    expect(img.imageOrientation).toEqual({ rot: 1 });
  });
  it('none: 元の画素の向きのまま。角度は元の画素から回す', async () => {
    const [n] = images(await doc('<img src="a.jpg">', 'img { image-orientation: none }', files));
    expect([n.width, n.height]).toEqual([30, 15]);
    expect(n.imageOrientation).toBeUndefined();
    const [f] = images(await doc('<img src="a.jpg">', 'img { image-orientation: 180deg flip }', files));
    expect([f.width, f.height]).toEqual([30, 15]);
    expect(f.imageOrientation).toEqual({ rot: 2, flip: true });
  });
  it('PDF: 元の画素を、向きの行列で回して置く', async () => {
    const r = await doc('<img src="a.jpg">', '', files);
    const text = pageOps(await PDFDocument.load(await r.toPdf()));
    // 回す行列 (PDF の座標は y が上向きなので 0 -1 1 0 …) の中で、元の画素の向きの箱 (幅 30・高さ 15) に描く
    expect(text).toMatch(/0 -1 1 0 [-\d.]+ [-\d.]+ cm[\s\S]*?30 0 0 15 0 [-\d.]+ cm\n\/KmI[-\w]* Do/);
  });
  it('PNG: EXIF の向きで描く (左の黒は上に来る)', async () => {
    const r = await doc('<img src="a.jpg" style="width: 60pt; height: 120pt">', '', files);
    const png = decodePng(await r.renderPageToPng(0, { dpi: 72 } as never))!;
    const at = (x: number, y: number) => png.data[(y * png.width + x) * 4];
    const x0 = Math.round((10 * 72) / 25.4);
    // 時計回りに 90 度: 元の左 (黒) は上、右 (白) は下
    expect(at(x0 + 30, x0 + 20)).toBeLessThan(80);
    expect(at(x0 + 30, x0 + 100)).toBeGreaterThan(180);
  });
  it('SVG: 向きを 1 にした写しを入れ、回して置く', async () => {
    const r = await doc('<img src="a.jpg">', '', files);
    const svg = await r.renderPageToSvg(0);
    const b64 = /data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/.exec(svg)![1];
    expect(exifOrientation(Uint8Array.from(Buffer.from(b64, 'base64')), 'jpeg')).toBe(1);
  });
});

describe('image-rendering', () => {
  /** 2 × 1 の PNG (黒・白) */
  const twoPx = async () => encodePng({ width: 2, height: 1, rgba: new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]) } as never);
  it('画像の領域と背景の画像に、描き方を付ける (auto は付けない)', async () => {
    const files = { 'p.png': await twoPx() };
    const r = await doc('<img src="p.png" style="image-rendering: pixelated"><img src="p.png"><div style="width: 10pt; height: 10pt; background: url(p.png); image-rendering: crisp-edges"></div>', '', files);
    const [a, b] = images(r);
    expect(a.rendering).toBe('pixelated');
    expect(b.rendering).toBeUndefined();
    expect(JSON.stringify(r.areaTree)).toContain('"rendering":"crisp-edges"');
  });
  it('PDF: smooth・high-quality は /Interpolate true。PDF/A では付けない', async () => {
    const files = { 'p.png': await twoPx() };
    const smooth = await doc('<img src="p.png" style="width: 100pt; image-rendering: smooth">', '', files);
    const interp = async (bytes: Uint8Array) => {
      const pdf = await PDFDocument.load(bytes);
      const out: string[] = [];
      pdf.context.enumerateIndirectObjects().forEach(([, o]) => {
        const d = (o as { dict?: { get(k: unknown): unknown } }).dict;
        const sub = d?.get(PDFName.of('Subtype'));
        if (sub && String(sub) === '/Image') out.push(String(d!.get(PDFName.of('Interpolate')) ?? ''));
      });
      return out;
    };
    expect(await interp(await smooth.toPdf())).toEqual(['true']);
    const auto = await doc('<img src="p.png" style="width: 100pt">', '', files);
    expect(await interp(await auto.toPdf())).toEqual(['']);
    expect(await interp(await smooth.toPdf({ pdfa: { version: 'A-2b' } }))).toEqual(['']);
  });
  it('PNG: pixelated は、拡大しても画素をぼかさない (黒と白の境に灰色が出ない)', async () => {
    const files = { 'p.png': await twoPx() };
    const grays = async (style: string) => {
      const r = await doc(`<img src="p.png" style="width: 200pt; height: 20pt; ${style}">`, '', files);
      const png = decodePng(await r.renderPageToPng(0, { dpi: 72 } as never))!;
      const y = Math.round((10 * 72) / 25.4) + 10;
      let n = 0;
      for (let x = 0; x < png.width; x++) {
        const v = png.data[(y * png.width + x) * 4];
        if (v > 30 && v < 225) n++;
      }
      return n;
    };
    expect(await grays('image-rendering: pixelated')).toBeLessThanOrEqual(1);
    expect(await grays('')).toBeGreaterThan(10);
  });
});
void inflateSync;
