/**
 * 色と描画を Chromium の描画と比べる (見本は scripts/paint-chromium-samples.mjs、Chromium で描いた画素は test/paint-chromium.json。
 * 見本を直したら node scripts/paint-chromium.mjs で書き直す)。background-clip: text・border-image・3D の変換・相対色・SVG の light-dark() など。
 * Kumiori で 1 CSS px = 1 画素の PNG に描き、格子の点の色が Chromium と色の差 TOL の内で同じ点の割合が、見本ごとの下限 (MIN) 以上
 * (字の縁・図形の縁の画素は、アンチエイリアスの違いで少し違ってよい)
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { typeset } from '../src/index';
import { SAMPLES, W } from '../scripts/paint-chromium-samples.mjs';
import { loadFont, prepareFonts } from './paintPixels';

beforeAll(prepareFonts, 300_000);

const TOL = 48;
const MIN = 0.97;
const data = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'paint-chromium.json'), 'utf8')) as { width: number; step: number; samples: Array<{ name: string; h: number; px: string }> };

/** 見本の文書 (scripts/paint-chromium.mjs の sampleHtml と同じ) */
const sampleHtml = (s: { h: number; body: string }) =>
  `<!DOCTYPE html><html><head><style>@page { size: ${W * 0.75}pt ${s.h * 0.75}pt; margin: 0 } html, body { margin: 0; background: #fff; font-family: sans-serif; font-size: 16px } body { position: relative; height: ${s.h}px }</style></head><body>${s.body}</body></html>`;

describe('色と描画は Chromium と同じ (test/paint-chromium.json)', () => {
  for (const want of data.samples) {
    it(want.name, async () => {
      const s = SAMPLES.find((x: { name: string }) => x.name === want.name)!;
      const r = await typeset(sampleHtml(s), { kind: 'html', loadFont });
      expect(r.warnings).toEqual([]);
      const png = PNG.sync.read(Buffer.from(await r.renderPageToPng(0, { dpi: 96 })));
      let same = 0;
      let n = 0;
      const step = data.step;
      let k = 0;
      for (let y = Math.floor(step / 2); y < want.h; y += step)
        for (let x = Math.floor(step / 2); x < W; x += step, k++) {
          const c = [0, 2, 4].map((o) => parseInt(want.px.slice(k * 6 + o, k * 6 + o + 2), 16));
          const i = (y * png.width + x) * 4;
          const d = Math.max(...[0, 1, 2].map((ch) => Math.abs(png.data[i + ch] - c[ch])));
          n++;
          if (d <= TOL) same++;
        }
      expect(same / n, `${want.name}: ${same}/${n}`).toBeGreaterThanOrEqual(MIN);
    });
  }
});
