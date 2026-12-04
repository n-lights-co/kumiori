/**
 * 段組のコンテナ (section の column-count。ページをまたぐもの: layoutColumnsPaged) の中の脚注: 段の行ごとに、その行の参照の脚注の高さを
 * 段の高さから引いて (予約して) 段を埋める (ページの段組の予約と同じ考え)。前は引かずに段を埋めたので、脚注の領域が段の本文に重なり、
 * 「脚注がページに収まらないため溢れます」の警告が出た
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml, childrenOf, type AreaNode, type GlyphArea } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const doc = (css: string, n = 14) => {
  const ps = Array.from({ length: n }, (_, i) => `<p>本文の段落${i}。${'字'.repeat(30)}<span class="f">脚注${i}の本文。${'注'.repeat(20)}</span>続き。</p>`).join('');
  return typesetHtml(
    `<!DOCTYPE html><html lang="ja"><head><style>@page { size: 200pt 260pt; margin: 10pt } body { margin: 0; font-size: 9pt; line-height: 13pt } p { margin: 0 } .f { float: footnote; font-size: 7pt } ${css}</style></head><body><section>${ps}</section></body></html>`,
    { loadFont: loadCachedFont },
  );
};
const text = (a: AreaNode): string => (a.type === 'glyph' ? ((a as GlyphArea).text ?? '') : childrenOf(a).map(text).join(''));

describe('段組のコンテナの中の脚注', () => {
  it('脚注の領域が段の本文に重ならず、溢れの警告が出ない。脚注はどれも 1 度ずつ置く', async () => {
    const r = await doc('section { column-count: 2; column-gap: 10pt }');
    expect(r.warnings.filter((w) => /溢れ|収まりません/.test(w))).toEqual([]);
    for (const s of r.areaTree.sheets) {
      // 本文の領域の子 (段の行の箱と、脚注の領域) は、重ならずに上から並ぶ
      const kids = childrenOf(s.page.regionBody as unknown as AreaNode).map((a) => [a.y ?? 0, (a.y ?? 0) + (a.height ?? 0)]);
      for (let k = 1; k < kids.length; k++) expect(kids[k][0]).toBeGreaterThanOrEqual(kids[k - 1][1] - 0.01);
      expect(Math.max(...kids.map((x) => x[1]))).toBeLessThanOrEqual(240 + 0.01);
    }
    const all = r.areaTree.sheets.map((s) => text(s)).join('');
    expect(all.match(/脚注\d+の本文/g)).toEqual(Array.from({ length: 14 }, (_, i) => `脚注${i}の本文`));
  });
});
