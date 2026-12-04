/**
 * 組み方の見本 (scripts/layout-chromium-samples.mjs。表・flex・画像・フォームの部品など、束ごとの直しを確かめるもの) を Chromium で組み、
 * 背景の色ごとの箱 (位置と大きさ。pt) を test/layout-chromium.json に書く。test/layoutChromium.test.ts が、Kumiori で組んだ箱と比べる。
 * 見本を直したら、このスクリプトで書き直す (grid の見本は scripts/grid-chromium.mjs、描画の見本は scripts/paint-chromium.mjs)。
 *
 *   node scripts/layout-chromium.mjs            (KUMIORI_CHROMIUM で Chromium の実行ファイルを指せる: scripts/chromium.mjs)
 *
 * 字は Kumiori の既定の sans-serif と同じ Arimo (.cache/fonts/Arimo-Regular.ttf。無ければ npm test が取る) を、Chromium にも渡す
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { chromiumLaunchOptions } from './chromium.mjs';
import { SAMPLES, sampleHtml, W } from './layout-chromium-samples.mjs';

const root = path.resolve(import.meta.dirname, '..');
const font = path.join(root, '.cache/fonts/Arimo-Regular.ttf');
if (!fs.existsSync(font)) throw new Error(`${font} が無い (npm test を 1 度走らせると取る)`);
const fontData = fs.readFileSync(font).toString('base64');

const browser = await chromium.launch(chromiumLaunchOptions());
// 画面の高さは、Kumiori の見本のページの高さ (sampleHtml の @page の 2000pt = 2000 / 0.75 px) にそろえる (初期の包含ブロックの大きさ:
// bottom で置く絶対配置の箱・百分率の高さ。CSS 2.1 §10.1)
const page = await browser.newPage({ viewport: { width: W, height: Math.round(2000 / 0.75) } });
const out = [];
for (const s of SAMPLES) {
  // 字のファイルは data: の URL で渡す (setContent の文書 (about:blank) からは file: の URL を読めない)
  const html = sampleHtml(s).replace('<style>', `<style>@font-face { font-family: KArimo; src: url("data:font/ttf;base64,${fontData}") } body, body * { font-family: KArimo !important }`);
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
  out.push({ name: s.name, body: s.body, ...(s.css ? { css: s.css } : {}), ...(s.relative ? { relative: true } : {}), ...(s.inline ? { inline: s.inline } : {}), boxes });
}
await browser.close();
const file = path.join(root, 'test/layout-chromium.json');
const json = JSON.stringify({ note: 'scripts/layout-chromium.mjs が Chromium で測った、組み方の見本の箱 (背景の色ごとの [x, y, 幅, 高さ]。pt)', width: W, samples: out }, null, 1);
fs.writeFileSync(file, json.replace(/\[\s+(-?[\d.]+),\s+(-?[\d.]+),\s+(-?[\d.]+),\s+(-?[\d.]+)\s+\]/g, '[$1, $2, $3, $4]') + '\n');
console.log(`${file}: ${out.length} の見本`);
