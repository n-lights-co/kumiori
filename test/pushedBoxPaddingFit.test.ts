/**
 * 前のページに最初の行が入らずに次のページへ送られた、上に padding のある箱 (pre など) の行も、ページの下端を越えない。
 * 改ページで中身の無い断片を開き直しに戻した箱は、次のページで最初の行を置くときに上の罫線・padding を付けて開くので、
 * 行がページに入るかの計算にも、その分を数える (前は数えず、padding の分だけ下端を越えて行を置いた。Chromium・WeasyPrint は越えない)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typesetHtml, type AreaNode, type GlyphArea, type HtmlDefaults } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const hasText = (a: AreaNode): boolean => (a.type === 'glyph' ? !!(a as GlyphArea).text.trim() : childrenOf(a).some(hasText));

/** ページごとの、いちばん下の行の下端 (ページの上から。字のある行) */
async function bottoms(html: string, style: HtmlDefaults): Promise<number[]> {
  const t = (await typesetHtml(html, { loadFont: loadCachedFont, style })).areaTree;
  return t.sheets.map((sh) => {
    let max = 0;
    const rec = (a: AreaNode, oy: number) => {
      const y = oy + a.y;
      if (a.type === 'line' && hasText(a)) max = Math.max(max, y + a.height);
      for (const c of childrenOf(a)) rec(c, y + a.padding.top + (a.border.top?.width ?? 0));
    };
    rec(sh, 0);
    return max;
  });
}

describe('次のページへ送られた、上に padding のある箱の行', () => {
  // 本文の高さ 260pt (行 14pt)。16 個の段落 (224pt) の後ろの pre (padding 10pt) は、最初の 2 行 (orphans) が入らないので、
  // 丸ごと次のページへ送られる。次のページでは、上の padding 10pt の下から 17 行 (238pt) までが入る
  const code = Array.from({ length: 39 }, (_, i) => `code line ${i + 1}`).join('\n');
  const html = `<!doctype html><html lang="en"><head><style>@page { size: 300pt 300pt; margin: 20pt } body { margin: 0; font: 10pt/14pt serif } p { margin: 0 } pre { margin: 0; padding: 10pt; font: 10pt/14pt monospace }</style></head><body>${Array.from({ length: 16 }, (_, i) => `<p>para ${i}</p>`).join('')}<pre>${code}</pre></body></html>`;
  for (const style of ['browser', 'weasyprint'] as const)
    it(`ページの下端 (280pt) を越えない (${style})`, async () => {
      const b = await bottoms(html, style);
      expect(b.length).toBeGreaterThanOrEqual(3);
      for (const y of b) expect(y).toBeLessThanOrEqual(280 + 0.01);
    });
});
