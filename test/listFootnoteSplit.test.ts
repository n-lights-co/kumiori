/**
 * 中に脚注のあるリストの項目 (ul > li。リストは表で組む) を、ページの終わりで分ける: 分ける位置は、セルの中で行に持たせた脚注の高さも
 * ページの残りから引いて決める (layoutEngine の splitRow・FlowInit.heldFootnoteCost)。前は数えないので、脚注の入らない所で分けて、
 * 項目ごと次のページへ送り、次のページも本文 3 行ほどと脚注 3 つで止まった (0.5.0 から)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml, childrenOf, type AreaNode, type GlyphArea } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** ページごとの字の数 (リストの記号「•」は数えない) と警告 */
const counts = async (body: string) => {
  const r = await typesetHtml(`<!DOCTYPE html><html lang="ja"><head><style>@page { size: A5 } body { font-size: 10pt } .f { float: footnote }</style></head><body>${body}</body></html>`, { loadFont: loadCachedFont });
  const pages = r.areaTree.sheets.map((s) => {
    let n = 0;
    const rec = (a: AreaNode) => {
      if (a.type === 'glyph') n += [...((a as GlyphArea).text ?? '')].filter((c) => c !== '•' && c !== '◦').length;
      for (const c of childrenOf(a)) rec(c);
    };
    rec(s);
    return n;
  });
  return { pages, warnings: r.warnings };
};

describe('中に脚注のあるリストの項目を、ページの終わりで分ける', () => {
  const items = Array.from({ length: 12 }, (_, i) => `${'あ'.repeat(80)}<span class="f">脚注${i}</span><p>x${i}</p>`).join('');
  const pre = `<p>${'い'.repeat(900)}</p>`;
  it('ul > li の中身は、同じ中身の div と同じページ割り', async () => {
    const div = await counts(pre + `<div style="margin-left: 20pt">${items}</div>`);
    const li = await counts(pre + `<ul><li>${items}</li></ul>`);
    expect(li.pages).toEqual(div.pages);
    expect(li.warnings).toEqual(div.warnings);
  }, 60_000);
  it('入れ子のリスト (ul > li > ul > li) も、同じ字下げの div と同じページ割り', async () => {
    const div = await counts(pre + `<div style="margin-left: 40pt">${items}</div>`);
    const li = await counts(pre + `<ul><li><ul><li>${items}</li></ul></li></ul>`);
    expect(li.pages).toEqual(div.pages);
  }, 60_000);
});
