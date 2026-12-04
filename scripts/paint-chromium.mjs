/**
 * 色と描画の見本 (scripts/paint-chromium-samples.mjs) を Chromium で描き、画素の色を test/paint-chromium.json に書く。
 * test/paintChromium.test.ts が、Kumiori で描いた画素と比べる。見本を直したら、このスクリプトで書き直す。
 *
 *   node scripts/paint-chromium.mjs            (KUMIORI_CHROMIUM で Chromium の実行ファイルを指せる: scripts/chromium.mjs)
 *
 * 画素は、STEP px ごとの格子の点の色 (#rrggbb を 6 字ずつつなげた文字列)。字は Kumiori の既定の sans-serif と同じ Arimo を Chromium にも渡す
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { chromiumLaunchOptions } from './chromium.mjs';
import { SAMPLES, W } from './paint-chromium-samples.mjs';

export const STEP = 5;
const root = path.resolve(import.meta.dirname, '..');
const font = path.join(root, '.cache/fonts/Arimo-Regular.ttf');
if (!fs.existsSync(font)) throw new Error(`${font} が無い (npm test を 1 度走らせると取る)`);

/** 見本の文書 (Kumiori と Chromium の両方で同じ) */
export function sampleHtml(s) {
  return `<!DOCTYPE html><html><head><style>@page { size: ${W * 0.75}pt ${s.h * 0.75}pt; margin: 0 } html, body { margin: 0; background: #fff; font-family: sans-serif; font-size: 16px } body { position: relative; height: ${s.h}px }</style></head><body>${s.body}</body></html>`;
}

const fontData = fs.readFileSync(font).toString('base64');
const browser = await chromium.launch(chromiumLaunchOptions());
const out = [];
for (const s of SAMPLES) {
  const page = await browser.newPage({ viewport: { width: W, height: s.h }, deviceScaleFactor: 1 });
  // 書体は data: URL で渡す (setContent の文書 (about:blank) からは file: の書体を引けない)
  const html = sampleHtml(s).replace('<style>', `<style>@font-face { font-family: KArimo; src: url("data:font/ttf;base64,${fontData}") } body, body * { font-family: KArimo !important }`);
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const png = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: W, height: s.h } }));
  let px = '';
  for (let y = Math.floor(STEP / 2); y < s.h; y += STEP)
    for (let x = Math.floor(STEP / 2); x < W; x += STEP) {
      const i = (y * png.width + x) * 4;
      px += [png.data[i], png.data[i + 1], png.data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    }
  out.push({ name: s.name, h: s.h, px });
  await page.close();
}
await browser.close();
const file = path.join(root, 'test/paint-chromium.json');
fs.writeFileSync(file, JSON.stringify({ note: 'scripts/paint-chromium.mjs が Chromium で描いた、色と描画の見本の画素 (STEP px ごとの格子の点の #rrggbb)', width: W, step: STEP, samples: out }, null, 1) + '\n');
console.log(`${file}: ${out.length} の見本`);
