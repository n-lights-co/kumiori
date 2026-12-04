/**
 * grid の見本 (scripts/grid-chromium-samples.mjs) を Chromium で組み、項目の箱 (背景の色ごとの位置と大きさ。pt) を test/grid-chromium.json に書く。
 * test/gridChromium.test.ts が、Kumiori で組んだ箱と比べる。見本を直したら、このスクリプトで書き直す。
 *
 *   node scripts/grid-chromium.mjs            (KUMIORI_CHROMIUM で Chromium の実行ファイルを指せる: scripts/chromium.mjs)
 *
 * 字は Kumiori の既定の sans-serif と同じ Arimo (.cache/fonts/Arimo-Regular.ttf。無ければ npm test が取る) を、Chromium にも渡す
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { chromiumLaunchOptions } from './chromium.mjs';
import { SAMPLES } from './grid-chromium-samples.mjs';

const root = path.resolve(import.meta.dirname, '..');
const font = path.join(root, '.cache/fonts/Arimo-Regular.ttf');
if (!fs.existsSync(font)) throw new Error(`${font} が無い (npm test を 1 度走らせると取る)`);
// file: の URL は、setContent で組んだページからは読まれない (字が Arimo にならない) ので、data: の URL で渡す
const fontData = fs.readFileSync(font).toString('base64');
const W = 480;

/** 見本の文書 (Kumiori と Chromium の両方で同じ) */
export function sampleHtml(body) {
  return `<!DOCTYPE html><html><head><style>@page { size: ${W * 0.75}pt 2000pt; margin: 0 } body { margin: 0; font-family: sans-serif; font-size: 16px; line-height: 20px }</style></head><body>${body}</body></html>`;
}

const browser = await chromium.launch(chromiumLaunchOptions());
const page = await browser.newPage({ viewport: { width: W, height: 2000 } });
const out = [];
for (const s of SAMPLES) {
  const html = sampleHtml(s.body).replace('<style>', `<style>@font-face { font-family: KArimo; src: url("data:font/ttf;base64,${fontData}") } body, body * { font-family: KArimo !important }`);
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const boxes = await page.evaluate(() => {
    const r = {};
    for (const el of document.querySelectorAll('[style*="background"]')) {
      const c = getComputedStyle(el).backgroundColor;
      const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c);
      if (!m) continue;
      const hex = '#' + [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, '0')).join('');
      const b = el.getBoundingClientRect();
      (r[hex] ??= []).push([b.x, b.y, b.width, b.height].map((v) => Math.round(v * 0.75 * 100) / 100));
    }
    return r;
  });
  out.push({ name: s.name, body: s.body, ...(s.relative ? { relative: true } : {}), boxes });
}
await browser.close();
const file = path.join(root, 'test/grid-chromium.json');
const json = JSON.stringify({ note: 'scripts/grid-chromium.mjs が Chromium で測った、grid の見本の項目の箱 (背景の色ごとの [x, y, 幅, 高さ]。pt)', width: W, samples: out }, null, 1);
// 数の並びは 1 行に
fs.writeFileSync(file, json.replace(/\[\s+(-?[\d.]+),\s+(-?[\d.]+),\s+(-?[\d.]+),\s+(-?[\d.]+)\s+\]/g, '[$1, $2, $3, $4]') + '\n');
console.log(`${file}: ${out.length} の見本`);
