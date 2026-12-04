/**
 * border-image (CSS Backgrounds 3 §6): 罫線の線種の代わりに、画像を 9 つに切り分けて罫線の画像の領域の角・辺・中に描く。
 * 一括指定 (§6.6) と個別の指定 (source・slice・width・outset・repeat)、グラデーションの画像、border の一括指定による初期値への戻し (§3.6)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { expand } from '../src/cssCascade';
import { encodePngStored } from '../src/pixels';
import { near, paintHtml, prepareFonts } from './paintPixels';

beforeAll(prepareFonts, 300_000);

// 30×30px の画像: 角 (10px 四方) は赤、辺は緑、中は青
const img = encodePngStored({
  width: 30,
  height: 30,
  rgba: new Uint8Array(
    Array.from({ length: 900 }, (_v, i) => {
      const x = i % 30;
      const y = Math.floor(i / 30);
      const cx = x < 10 || x >= 20;
      const cy = y < 10 || y >= 20;
      return cx && cy ? [255, 0, 0, 255] : cx || cy ? [0, 160, 0, 255] : [0, 0, 255, 255];
    }).flat(),
  ),
});
const files = [{ name: 'b.png', data: img }];
// 箱: border の箱は (20, 20) から 150×90pt、罫線 15pt
const page = (style: string) =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>t</title><style>@page { size: 200pt 140pt; margin: 0 } body { margin: 0 } div { box-sizing: border-box; width: 150pt; height: 90pt; margin: 20pt; border: 15pt solid #000 }</style></head><body><div style="${style}"></div></body></html>`;
const RED = [255, 0, 0];
const GREEN = [0, 160, 0];
const BLUE = [0, 0, 255];
const WHITE = [255, 255, 255];

describe('border-image', () => {
  it('角は角に、辺は辺に伸ばして描き、罫線の線種 (黒) は描かない。中は fill のときだけ描く', async () => {
    const { r, pic } = await paintHtml(page('border-image: url(b.png) 10'), { files, dpi: 144 });
    expect(near(pic.at(27, 27), RED)).toBe(true);
    expect(near(pic.at(162, 102), RED)).toBe(true);
    expect(near(pic.at(95, 27), GREEN)).toBe(true);
    expect(near(pic.at(27, 65), GREEN)).toBe(true);
    expect(near(pic.at(95, 65), WHITE)).toBe(true);
    expect(r.warnings).toEqual([]);
    const fill = await paintHtml(page('border-image: url(b.png) 10 fill'), { files, dpi: 144 });
    expect(near(fill.pic.at(95, 65), BLUE)).toBe(true);
  });

  it('個別の指定: slice の百分率・width・outset (罫線の画像の領域を外へ広げる)', async () => {
    const { pic } = await paintHtml(page('border-image-source: url(b.png); border-image-slice: 33.3333%; border-image-width: 8pt; border-image-outset: 6pt'), { files, dpi: 144 });
    // 領域は (14, 14) から 162×102。角は 8pt 四方
    expect(near(pic.at(16, 16), RED)).toBe(true);
    expect(near(pic.at(95, 16), GREEN)).toBe(true);
    // 幅 8pt の内側 (罫線 15pt の内側の残り) は何も描かない
    expect(near(pic.at(95, 25), WHITE)).toBe(true);
  });

  it('グラデーションの画像も描く (罫線の画像の領域の大きさの画像)', async () => {
    const { pic } = await paintHtml(page('border-image: linear-gradient(#ff0000, #ff0000) 1'), { dpi: 144 });
    expect(near(pic.at(27, 27), RED)).toBe(true);
    expect(near(pic.at(95, 27), RED)).toBe(true);
    expect(near(pic.at(95, 65), WHITE)).toBe(true);
  });

  it('round・space・repeat の並べ方 (辺は、辺の太さに合わせて縦横の比を保った片を並べる)', async () => {
    for (const mode of ['round', 'space', 'repeat']) {
      const { pic } = await paintHtml(page(`border-image: url(b.png) 10 ${mode}`), { files, dpi: 144 });
      expect(near(pic.at(27, 27), RED), mode).toBe(true);
      // 辺の片の中央は緑 (左の辺は y 35〜95。片の高さは 15pt: round・space は 35 から 4 枚、repeat は中央 (65) を中心に並べる)
      expect(near(pic.at(27, mode === 'repeat' ? 65 : 57.5), GREEN), mode).toBe(true);
    }
  });

  it('大きな倍率の PNG でも、切り分けた部分の境に隣の部分の色を混ぜない (部分の外の画素を補間に使わない)', async () => {
    // 8 倍 (576 dpi)。角 (赤) と上の辺 (緑) の境は x = 35pt。画像の 1 画素は 1.5pt (12 画素) なので、補間すると境の手前 0.3pt が混ざる
    const { pic } = await paintHtml(page('border-image: url(b.png) 10'), { files, dpi: 576 });
    expect(pic.at(34.9, 27)).toEqual(RED);
    expect(pic.at(35.1, 27)).toEqual(GREEN);
    expect(pic.at(27, 34.9)).toEqual(RED);
  });

  it('SVG の画像の切り分けた部分も、縦と横で違う比で伸ばす (縦横の比を保って縮めない)', async () => {
    // 30×30 の SVG: 角 (10 四方) は赤、辺は緑。上の辺 (中央の 10×10 の部分) を 120×15pt に伸ばす
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30"><rect width="30" height="30" fill="#00a000"/><path d="M0 0h10v10H0zM20 0h10v10H20zM0 20h10v10H0zM20 20h10v10H20z" fill="#ff0000"/><rect x="10" y="10" width="10" height="10" fill="#0000ff"/></svg>`;
    const { pic } = await paintHtml(page('border-image: url(b.svg) 10'), { files: [{ name: 'b.svg', data: new TextEncoder().encode(svg) }], dpi: 144 });
    // 上の辺の端の近く (縮めると、片が中央に寄って白くなる)
    expect(near(pic.at(37, 22), [0, 160, 0], 40)).toBe(true);
    expect(near(pic.at(153, 33), [0, 160, 0], 40)).toBe(true);
    expect(near(pic.at(27, 27), RED)).toBe(true);
  });

  it('読めない画像は、罫線の線種で描く', async () => {
    const { pic } = await paintHtml(page('border-image: url(none.png) 10'), { dpi: 144 });
    expect(near(pic.at(27, 27), [0, 0, 0])).toBe(true);
  });

  it('一括指定の分け方 (§6.6) と、border の一括指定で初期値に戻すこと (§3.6)', () => {
    expect(Object.fromEntries(expand('border-image', 'url(a.png) 10 20% fill / 2 auto / 3px round space'))).toEqual({
      'border-image-source': 'url(a.png)',
      'border-image-slice': '10 20% fill',
      'border-image-width': '2 auto',
      'border-image-outset': '3px',
      'border-image-repeat': 'round space',
    });
    expect(Object.fromEntries(expand('border-image', 'repeat url(a.png)'))).toMatchObject({ 'border-image-slice': '100%', 'border-image-width': '1', 'border-image-repeat': 'repeat' });
    expect(Object.fromEntries(expand('border-image', 'url(a.png) 10 // 3px'))).toMatchObject({ 'border-image-width': '1', 'border-image-outset': '3px' });
    expect(expand('border-image', 'url(a.png) 10 / / 3px foo')).toEqual([]);
    expect(Object.fromEntries(expand('border', '1px solid red'))).toMatchObject({ 'border-image-source': 'none', 'border-image-slice': '100%' });
  });
});
