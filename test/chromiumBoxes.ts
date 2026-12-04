/**
 * Chromium と比べる試験 (test/gridChromium.test.ts・test/layoutChromium.test.ts) が使う、Kumiori で組んだ背景の色ごとの箱。
 * 箱の集め方と比べ方は scripts/chromium-boxes.mjs (scripts/layout-chromium-fuzz.mjs と共にする)
 */
import { childrenOf, typesetHtml } from '../src/index';
import { loadCachedFont } from './helpers';
import { kumioriBoxesOf } from '../scripts/chromium-boxes.mjs';

export { boxDiffs } from '../scripts/chromium-boxes.mjs';

/** Kumiori で組んだ、背景の色ごとの箱 ([x, y, 幅, 高さ]。pt。1 ページ目) */
export async function kumioriBoxes(html: string): Promise<Record<string, number[][]>> {
  const r = await typesetHtml(html, { loadFont: loadCachedFont });
  return kumioriBoxesOf(r.areaTree, childrenOf);
}
