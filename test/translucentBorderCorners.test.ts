/**
 * 罫線の描き方 (Chromium と比べた違いの直し):
 *  - 辺ごとに濃さの違う半透明の罫線は、角を斜めに分けて描く (重ねて濃くしない。CSS Backgrounds 3 §4.4)
 *  - 罫線をつぶした表の外周のセルの背景は、表の外枠の中央まで塗る (CSS 2.1 §17.6.2)。半透明の外枠の内側の半分の下に、セルの背景が見える
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { DEFAULT_FONTS, typeset } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

async function png(body: string, css: string) {
  const r = await typeset(`<!DOCTYPE html><html><head><style>@page{size:300pt 150pt;margin:0} html,body{margin:0;background:#fff} ${css}</style></head><body>${body}</body></html>`, { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
  const img = PNG.sync.read(Buffer.from(await r.renderPageToPng(0, { dpi: 96 })));
  return (x: number, y: number) => [0, 1, 2].map((k) => img.data[(y * img.width + x) * 4 + k]);
}

describe('罫線の描き方', () => {
  it('濃さの違う半透明の辺の角は、斜めに分ける (左上の角の、上の辺の側は上の辺の色だけ、左の辺の側は左の辺の色だけ)', async () => {
    const px = await png('<div></div>', 'div{position:absolute;left:20px;top:20px;width:100px;height:80px;border:20px solid rgba(255,0,0,.5);border-left-color:rgba(0,0,255,.5);border-top-color:rgba(0,128,0,.3)}');
    // 上の辺の帯の中で、角の斜めの境より上 (x 37, y 22): 上の辺 (緑 0.3) だけ。前は左の辺と重なって濃くなった
    const top = px(37, 22);
    const topOnly = px(80, 22);
    for (let k = 0; k < 3; k++) expect(Math.abs(top[k] - topOnly[k])).toBeLessThanOrEqual(3);
    // 左の辺の帯の中で、境より下 (x 22, y 37): 左の辺 (青 0.5) だけ
    const left = px(22, 37);
    const leftOnly = px(22, 80);
    for (let k = 0; k < 3; k++) expect(Math.abs(left[k] - leftOnly[k])).toBeLessThanOrEqual(3);
  });
  it('罫線をつぶした表の外周のセルの背景は、半透明の外枠の内側の半分の下にも塗る', async () => {
    const px = await png('<table><tr><td></td><td></td></tr></table>', 'table{border-collapse:collapse;border:12px solid rgba(0,0,0,.4)} td{width:50px;height:40px;background:#fc0;border:4px solid #00f}');
    // 外枠の外の半分 (y 3): 白の上の灰色。内の半分 (y 9): 黄色の上の灰色 (緑の成分が白の上より小さく、赤の成分より小さい)
    const outer = px(60, 3);
    const inner = px(60, 9);
    expect(outer[0]).toBeCloseTo(outer[2], -1);
    expect(inner[2]).toBeLessThan(outer[2] - 40);
  });
});
