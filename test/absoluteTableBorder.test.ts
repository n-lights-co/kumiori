/**
 * 絶対配置の表 (position: absolute の table): 罫線・背景は表の箱のもので、表を包む箱は持たない (CSS 2.1 §17.4)。
 * 流れの中の表と同じ大きさ・同じ罫線に組む (罫線をつぶした表も。§17.6.2)。WeasyPrint の既定のスタイルでは、幅の指定のある表の
 * 外枠の罫線を、まるごと箱の内側に置く (WeasyPrint の組み方)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { DEFAULT_FONTS, typeset } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 表を組み、y の高さの行で、赤 (R)・青 (B) の続く範囲を、x の小さい順に返す (96dpi の画素) */
async function runs(body: string, style = 'browser') {
  const r = await typeset(`<!DOCTYPE html><html><head><style>@page{size:400px 400px;margin:0} html,body{margin:0;background:#fff}</style></head><body>${body}</body></html>`, { name: 't.html', loadFont: loadCachedFont, style } as never);
  const img = PNG.sync.read(Buffer.from(await r.renderPageToPng(0, { dpi: 96 })));
  const kind = (x: number, y: number) => {
    const [rr, , bb] = [0, 1, 2].map((k) => img.data[(y * img.width + x) * 4 + k]);
    return rr > 200 && bb < 80 ? 'R' : bb > 200 && rr < 80 ? 'B' : '.';
  };
  return (y: number) => {
    const out: Array<[string, number, number]> = [];
    for (let x = 0; x < img.width; x++) {
      const k = kind(x, y);
      if (k === '.') continue;
      const last = out[out.length - 1];
      if (last && last[0] === k && last[2] === x - 1) last[2] = x;
      else out.push([k, x, x]);
    }
    return out;
  };
}

describe('絶対配置の表の罫線', () => {
  const cell = '<tr><td style="background:blue;height:40px;padding:0">A</td></tr>';
  it('幅の指定の無い表の罫線は 1 重 (前は包む箱にも付き、外枠の太さの分だけ大きかった)', async () => {
    const row = await runs(`<table style="position:absolute;top:0;left:0;border:20px solid red;border-spacing:0">${cell}</table>`);
    const r = row(40);
    expect(r[0]).toEqual(['R', 0, 19]);
    // 右の辺も 20px (画素の端数で ±1)
    expect(Math.abs(r[r.length - 1][2] - r[r.length - 1][1] - 19)).toBeLessThanOrEqual(1);
  });
  it('罫線をつぶした、幅の指定のある表は、流れの中の表と同じ範囲に組む', async () => {
    const t = (pos: string) => `<table style="${pos}border-collapse:collapse;border:20px solid red;width:200px">${cell}</table>`;
    const flow = (await runs(t('')))(40);
    const abs = (await runs(`<div style="height:200px"></div>${t('position:absolute;top:200px;left:0;')}`))(240);
    expect(abs).toEqual(flow);
  });
  it('WeasyPrint の既定のスタイルでは、罫線をつぶした、幅の指定のある表の外枠を、まるごと箱の内側に置き、外へ出る半分だけ箱を広げる', async () => {
    const t = (style: string) => runs(`<table style="position:absolute;top:0;left:0;border-collapse:collapse;border:20px solid red;width:200px">${cell}</table>`, style);
    const wp = (await t('weasyprint'))(40);
    expect(wp[0]).toEqual(['R', 0, 19]);
    // 幅 200px + 外へ出る半分 (左右で 20px)
    expect(wp[wp.length - 1][2]).toBe(219);
  });
});
