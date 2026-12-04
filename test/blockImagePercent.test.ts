/**
 * display: block の画像の百分率の幅・上限 (max-width) を、組むときに包含ブロックで解き、表のセルの中の min-content の寄与を 0 にする
 * (CSS 2.1 §10.2・§10.4・§17.5.2、CSS Sizing 3 §5.2.1・§5.2.2)。前は、画像を包むブロックに、読み込みのときの見積もりの画像の幅を
 * 長さの幅として付けていたので、width: 60% が 60% の 60% になり、max-width: 100% の画像が表を広げて版面の外へ出した。
 * Chromium で同じ HTML を組んだ比 (画像の幅 / 表の幅) と照らす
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

describe('display: block の画像の百分率の幅 (表のセルの中)', () => {
  // 1600 × 800 px (1200pt。版面より広い)
  const png = encodePngStored({ width: 1600, height: 800, rgba: new Uint8Array(1600 * 800 * 4).fill(200) });
  const sizes = async (html: string) => {
    const r = await typeset(`<html><body>${html}</body></html>`, { loadFont, files: [{ name: 'a.png', data: png }] });
    const tables: number[] = [];
    const images: number[] = [];
    walkAreaTree(r.areaTree, (a) => {
      if (a.type === 'table') tables.push(a.width);
      if (a.type === 'image') images.push(a.width);
    });
    // 版面の幅 (本文の領域の内容の幅)
    const body = r.areaTree.sheets[0].page.regionBody.width;
    return { table: tables[0], image: images[0], body };
  };
  it('max-width: 100% の画像は、幅 50% の表を広げない (セルに合わせて縮む)', async () => {
    const { table, image, body } = await sizes('<table border=1 style="width:50%"><tr><td><img src=a.png style="display:block;max-width:100%"></td><td>右</td></tr></table>');
    expect(table).toBeCloseTo(body / 2, 1);
    expect(image).toBeLessThan(table);
  });
  it('max-width: 100% の画像は、幅の指定の無い表を版面の外へ出さない', async () => {
    const { table, image, body } = await sizes('<table border=1><tr><td><img src=a.png style="display:block;max-width:100%"></td><td>右</td></tr></table>');
    expect(table).toBeLessThanOrEqual(body + 0.01);
    // セルの内容の幅いっぱい (Chromium では表の 96%)
    expect(image / table).toBeGreaterThan(0.85);
  });
  it('width: 60% は、セルの内容の幅の 60% (前は 60% の 60%)。<td> の直下でない入れ子・行内の画像も同じ', async () => {
    const block = await sizes('<table border=1 style="width:50%"><tr><td><img src=a.png style="display:block;width:60%"></td><td>右</td></tr></table>');
    const nested = await sizes('<table border=1 style="width:50%"><tr><td><div><img src=a.png style="display:block;width:60%"></div></td><td>右</td></tr></table>');
    const inline = await sizes('<table border=1 style="width:50%"><tr><td><img src=a.png style="width:60%"></td><td>右</td></tr></table>');
    expect(block.table).toBeCloseTo(block.body / 2, 1);
    // Chromium の比は 0.55 (列の分け方の違いで、Kumiori はセルが少し狭い)。前は 0.36
    expect(block.image / block.table).toBeGreaterThan(0.48);
    expect(nested.image).toBeCloseTo(block.image, 1);
    expect(inline.image).toBeCloseTo(block.image, 1);
  });
  it('幅の指定の無い表の width: 60% の画像は、表を版面の幅まで広げ、セルの 60% (Chromium の比は 0.575)', async () => {
    const { table, image, body } = await sizes('<table border=1><tr><td><img src=a.png style="display:block;width:60%"></td><td>右</td></tr></table>');
    expect(table).toBeCloseTo(body, 1);
    expect(image / table).toBeGreaterThan(0.5);
    expect(image / table).toBeLessThan(0.6);
  });
  it('table-layout: fixed の表でも、セルの 60%', async () => {
    const { table, image } = await sizes('<table border=1 style="width:50%;table-layout:fixed"><tr><td><img src=a.png style="display:block;width:60%"></td><td>右</td></tr></table>');
    // Chromium の比は 0.29 (列は半分ずつ)
    expect(image / table).toBeGreaterThan(0.25);
    expect(image / table).toBeLessThan(0.3);
  });
  it('罫線のある画像の箱は、画像の幅に合う (箱の幅を百分率で解く)', async () => {
    const r = await typeset('<html><body><div style="width:400pt"><img src=a.png style="display:block;width:50%;border:4pt solid red"></div></body></html>', { loadFont, files: [{ name: 'a.png', data: png }] });
    const blocks: number[] = [];
    let image = 0;
    walkAreaTree(r.areaTree, (a) => {
      if (a.type === 'image') image = a.width;
      if (a.type === 'block' && (a as { border?: unknown }).border) blocks.push(a.width);
    });
    expect(image).toBeCloseTo(200, 1);
    expect(blocks.some((w) => Math.abs(w - 208) < 0.5)).toBe(true);
  });
  it('既定のスタイルの img { max-width: 100% } で縮める、高さの属性だけの display: block の画像は、縦横比を保つ', async () => {
    // 3000 × 1000 px の画像に height="400" (幅は縦横比から 1200px = 900pt で、版面より広い)
    const wide = encodePngStored({ width: 3000, height: 1000, rgba: new Uint8Array(3000 * 1000 * 4).fill(120) });
    const r = await typeset('<html><body><img src="w.png" height="400" style="display:block"></body></html>', { loadFont, files: [{ name: 'w.png', data: wide }] });
    let w = 0;
    let h = 0;
    walkAreaTree(r.areaTree, (a) => {
      if (a.type === 'image') [w, h] = [a.width, a.height];
    });
    const body = r.areaTree.sheets[0].page.regionBody.width;
    expect(w).toBeCloseTo(body, 1);
    expect(h).toBeCloseTo(w / 3, 1);
  });
});
