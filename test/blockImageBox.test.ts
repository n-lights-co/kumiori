/**
 * ブロックの画像の箱の大きさ (CSS 2.1 §10.3.4 → §10.3.2) と、大きさも viewBox も無い SVG の既定の大きさ (CSS Images 3 §5.2)。
 *  - display: block の img・svg と、grid の項目の画像の箱は、画像の使われる幅 (前は親の幅いっぱいで、背景・罫線・余白が画像より広く描かれた)。
 *    grid の項目の justify-self: normal は、置換要素では start と同じ (CSS Grid 1 §10.3)
 *  - 大きさも viewBox も無い SVG の既定の 300×150 は、幅と高さのそれぞれの既定で、縦横比ではない (前は 2 : 1 の比として持ち続け、幅を書くと
 *    高さも変わり、max-width が効かなかった)
 * 値は、Chromium で同じ HTML を組んだ箱の大きさ (scripts/layout-chromium-fuzz.mjs の --profile replaced で見つけたもの)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_FONTS, typeset, walkAreaTree, type FontSpec } from '../src/index';
import { encodePngStored } from '../src/pixels';
import { ensureFonts, fontDir } from './helpers';

const loadFont = async (spec: FontSpec) => {
  const f = path.join(fontDir, path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
  if (!fs.existsSync(f)) return undefined;
  const b = fs.readFileSync(f);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

// 217 × 36 px の PNG (162.75 × 27pt)
const png = encodePngStored({ width: 217, height: 36, rgba: new Uint8Array(217 * 36 * 4).fill(200) });
const dataUrl = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
/** 背景の色 #123456 の箱の [幅, 高さ] (pt) */
const box = async (body: string): Promise<[number, number]> => {
  const html = `<!DOCTYPE html><html><head><style>@page { size: 360pt 2000pt; margin: 0 } body { margin: 0 }</style></head><body>${body}</body></html>`;
  const r = await typeset(html, { loadFont, style: 'browser', files: [{ name: 'a.png', data: png }] });
  let out: [number, number] | undefined;
  walkAreaTree(r.areaTree, (a) => {
    if (!out && a.backgroundColor === '#123456' && a.type !== 'line' && a.type !== 'inline') out = [a.width, a.height];
  });
  return out!;
};

describe('ブロックの画像の箱は、画像の大きさ', () => {
  it('display: block の img (ファイルと data: の URL) の箱は、画像の幅に罫線と余白を足した幅 (前は親の幅いっぱい)', async () => {
    for (const src of ['a.png', dataUrl]) {
      const [w] = await box(`<img src="${src}" style="background:#123456;display:block;padding:3px">`);
      expect(w).toBeCloseTo(162.75 + 4.5, 1);
    }
  });
  it('data: の URL の JPEG の大きさは、SOF の印が後ろ (大きな APP1 の後) にあっても読む (先頭から少しずつデコードする)', async () => {
    // SOI・APP1 (20,000 バイト)・SOF0 (高さ 36・幅 217)・EOI。大きさだけを読むので、字形の中身は無くてよい
    const app1 = new Uint8Array(4 + 20_000);
    app1.set([0xff, 0xe1, (20_002 >> 8) & 0xff, 20_002 & 0xff]);
    const sof = [0xff, 0xc0, 0x00, 0x11, 8, 0, 36, 0, 217, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0];
    const jpeg = new Uint8Array([0xff, 0xd8, ...app1, ...sof, 0xff, 0xd9]);
    const [w] = await box(`<img src="data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}" style="background:#123456;display:block">`);
    expect(w).toBeCloseTo(162.75, 1);
  });
  it('grid の項目の画像 (justify-self: normal) は、領域の幅に伸ばさない', async () => {
    const [w] = await box(`<div style="display:grid"><img src="${dataUrl}" style="background:#123456"></div>`);
    expect(w).toBeCloseTo(162.75, 1);
  });
  it('display: block の、大きさも viewBox も無い svg の箱は、既定の 300px の幅', async () => {
    const [w, h] = await box('<svg style="background:#123456;display:block"></svg>');
    expect(w).toBeCloseTo(225, 1);
    expect(h).toBeCloseTo(112.5, 1);
  });
});

describe('大きさも viewBox も無い SVG の既定の 300×150 は、縦横比ではない', () => {
  it('幅だけを書いても、高さは既定の 150px のまま (前は幅の半分)', async () => {
    expect(await box('<div><svg style="background:#123456;width:25%"></svg></div>')).toEqual([90, 112.5]);
    const [, h] = await box('<div><svg width="306" style="background:#123456"></svg></div>');
    expect(h).toBeCloseTo(112.5, 1);
  });
  it('max-width・min-width が効く (前は 300px の幅のまま)', async () => {
    const [w1] = await box('<div><svg style="background:#123456;max-width:50%"></svg></div>');
    expect(w1).toBeCloseTo(180, 1);
    const [w2] = await box('<div><svg style="background:#123456;max-width:123px"></svg></div>');
    expect(w2).toBeCloseTo(92.25, 1);
  });
  it('svg の height の属性は、CSS の height が auto のとき、その高さ', async () => {
    const [w, h] = await box('<div><svg height="76" style="background:#123456;min-width:50%"></svg></div>');
    expect(w).toBeCloseTo(225, 1);
    expect(h).toBeCloseTo(57, 1);
  });
});
