/**
 * background-attachment: fixed (CSS Backgrounds 3 §2.5: ページの媒体では、背景をページボックスに固定する。D-142):
 * 位置と大きさの基準を、箱の置かれたページのページボックス (仕上がりの用紙の全体。@page の背景の fixed と同じ基準) にし、
 * 描く範囲は箱のまま。ページをまたぐ箱は、ページごとに、そのページのボックスに対して置く
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { encodePngStored } from '../src/pixels';
import { supportsCssDeclaration } from '../src/cssCascade';
import { near, paintHtml, prepareFonts } from './paintPixels';

beforeAll(prepareFonts, 300_000);

const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
// 16×16px (12×12pt) の緑の画像
const files = [{ name: 'g.png', data: encodePngStored({ width: 16, height: 16, rgba: new Uint8Array(Array.from({ length: 256 }, () => [0, 200, 0, 255]).flat()) }) }];
const page = (body: string, css = '') => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>t</title><style>@page { size: 200pt 100pt; margin: 10pt } body { margin: 0 } ${css}</style></head><body>${body}</body></html>`;

describe('background-attachment: fixed', () => {
  it('グラデーションの大きさと位置はページボックス: 左右に離れた 2 つの箱は、ページの左の色と右の色', async () => {
    const css = '.b { position: absolute; top: 0; width: 20pt; height: 40pt; background: linear-gradient(to right, #ff0000, #0000ff) fixed }';
    const { r, pic } = await paintHtml(page('<div class="b" style="left: 0"></div><div class="b" style="right: 0"></div>', css));
    // 左の箱 (用紙の x 10〜30pt) は右端も赤に近く、右の箱 (170〜190pt) は左端も青に近い
    expect(near(pic.at(28, 30), RED, 60)).toBe(true);
    expect(near(pic.at(172, 30), BLUE, 60)).toBe(true);
    expect(r.warnings).toEqual([]);
    // scroll なら、どちらの箱も、箱の中で赤から青 (左の箱の右端は青に近く、右の箱の左端は赤に近い)
    const s = await paintHtml(page('<div class="b" style="left: 0"></div><div class="b" style="right: 0"></div>', css.replace(' fixed', '')));
    expect(near(s.pic.at(28, 30), BLUE, 60)).toBe(true);
    expect(near(s.pic.at(172, 30), RED, 60)).toBe(true);
  });
  it('画像の位置はページボックスの right bottom。描く範囲は箱のまま (箱の外の所には描かない)。ページをまたぐ箱は、ページごとに置く', async () => {
    const css = '.b { height: 150pt; background: url(g.png) no-repeat right bottom fixed }';
    for (const pg of [0, 1]) {
      const { pic } = await paintHtml(page('<div class="b"></div>', css), { files, page: pg });
      // 用紙 (200 × 100pt) の右下の 12pt 四方 (箱は余白の内側なので、用紙の右下の角は箱の外: 描かない)。
      // 2 ページ目の箱 (y 10〜70) の右下は、画像の範囲 (188〜200, 88〜100) の外 (scroll なら箱の右下に描く)
      expect(near(pic.at(195, 95), [255, 255, 255])).toBe(true);
      if (pg === 1) expect(near(pic.at(185, 65), [255, 255, 255])).toBe(true);
    }
    // 箱が用紙の右下まで届けば、そこに描く
    const full = await paintHtml(page('<div class="b"></div>', '@page { margin: 0 } ' + css), { files, page: 0 });
    expect(near(full.pic.at(195, 95), [0, 200, 0])).toBe(true);
    expect(near(full.pic.at(180, 95), [255, 255, 255])).toBe(true);
    // 用紙の余白の内側の箱に、右下の余白に掛かる画像は、箱の中の所 (x 188〜190) だけ描く
    const edge = await paintHtml(page('<div class="b"></div>', '@page { margin: 10pt 9pt 0 0 } ' + css), { files, page: 0 });
    expect(near(edge.pic.at(190, 95), [0, 200, 0])).toBe(true);
    expect(near(edge.pic.at(195, 95), [255, 255, 255])).toBe(true);
  });
  it('@supports: fixed も対応した値', () => {
    expect(supportsCssDeclaration('background-attachment', 'fixed')).toBe(true);
    expect(supportsCssDeclaration('background', 'url(a.png) fixed')).toBe(true);
  });
});
