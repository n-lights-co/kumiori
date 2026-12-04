/**
 * 段落の行ごとの脚注の高さの見積もり (layoutEngine の footCost): 前の行で積んだと見なした脚注の後ろの間隔は、脚注の間の間隔で数える
 * (最初の脚注の前の区切りの高さで数えない)。1 つの段落の行ごとに脚注があっても、行ごとに段落を分けたときと同じだけ 1 ページに置く
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml, childrenOf, type AreaNode, type GlyphArea } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** ページごとの字 */
const pages = async (body: string) => {
  const r = await typesetHtml(
    `<!DOCTYPE html><html lang="en"><head><style>@page { size: 200pt 200pt; margin: 10pt; @footnote { border-top: 0.5pt solid; padding-top: 30pt } } body { margin: 0; font-size: 10pt; line-height: 12pt } p { margin: 0; text-indent: 0 } .f { float: footnote }</style></head><body>${body}</body></html>`,
    { loadFont: loadCachedFont },
  );
  return r.areaTree.sheets.map((s) => {
    let t = '';
    const rec = (a: AreaNode) => {
      if (a.type === 'line') t += ' ';
      if (a.type === 'glyph') t += (a as GlyphArea).text;
      for (const c of childrenOf(a)) rec(c);
    };
    rec(s);
    return t;
  });
};

describe('段落の行ごとの脚注の高さの見積もり', () => {
  it('区切りの高い脚注の領域でも、1 つの段落の行ごとの脚注を、段落を分けたときと同じだけ 1 ページに置く', async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `L${i}<span class="f">N${i}</span>`);
    const one = await pages(`<p>${lines.join('<br>')}</p>`);
    const split = await pages(lines.map((l) => `<p>${l}</p>`).join(''));
    expect(one).toEqual(split);
    // 1 ページ目に 5 行と、その 5 つの脚注 (直す前は 3 行)
    expect(one[0].match(/N\d+/g)).toEqual(['N0', 'N1', 'N2', 'N3', 'N4']);
  });
});
