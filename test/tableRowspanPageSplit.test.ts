/**
 * CSS の表で、行をまたぐセル (rowspan) で結びついた行の塊が、いまのページの残りに入らないとき: 次のページに入る塊でも、行の境目で分ける
 * (行の間は、行をまたぐセルがあっても区切ってよい所。CSS Fragmentation 3 §4.1・§4.4。Chromium・WeasyPrint も分ける)。
 * 前は、塊を丸ごと次のページへ送り、ページの下に空きを残した。XSL-FO の表は、前のとおり、1 ページに入らない塊だけを分ける。
 * 表の頭の見出しの行は、本体の最初の行と合わせる (塊の全体とは合わせない)。中身の無い、またぐセルの続きの断片は、続きの行を伸ばさない。
 * どれも Chromium・WeasyPrint と同じ
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typesetHtml, type AreaNode, type GlyphArea } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 行をまたぐセルの塊 (k の行が n 行。最初の行のセルが n 行をまたぐ) */
const rowsOf = (k: string, n: number) =>
  `<tr><td rowspan="${n}">${k}</td><td>${k}1</td></tr>` + Array.from({ length: n - 1 }, (_, j) => `<tr><td>${k}${j + 2}</td></tr>`).join('');
/** 1 ページに 14 行ほどの文書 (前に n 個の 1 行の段落) */
const docOf = (n: number, table: string) =>
  `<!doctype html><html lang="en"><head><style>@page { size: 200pt 220pt; margin: 10pt } body { margin: 0; font: 10pt/14pt serif } table { border-collapse: collapse } td { padding: 0 }</style></head><body>${Array.from({ length: n }, (_, i) => `<p style="margin:0">p${i}</p>`).join('')}<table>${table}</table></body></html>`;

/** ページごとの字 (空白を除いてつなげたもの) */
async function pages(html: string): Promise<string[]> {
  const t = (await typesetHtml(html, { loadFont: loadCachedFont, style: 'browser' })).areaTree;
  return t.sheets.map((sh) => {
    let s = '';
    const rec = (a: AreaNode) => {
      if (a.type === 'glyph') s += (a as GlyphArea).text.trim();
      for (const c of childrenOf(a)) rec(c);
    };
    rec(sh);
    return s;
  });
}

describe('行をまたぐセルの塊を、ページの残りに合わせて行の境目で分ける', () => {
  // 1 ページに 14 行ほど。前の段落 (8 行) の後ろに、4 行をまたぐセルの塊を 2 つ
  const rows = (k: string) =>
    `<tr><td rowspan="4">${k}</td><td>${k}1</td></tr><tr><td>${k}2</td></tr><tr><td>${k}3</td></tr><tr><td>${k}4</td></tr>`;
  const html = `<!doctype html><html lang="en"><head><style>@page { size: 200pt 220pt; margin: 10pt } body { margin: 0; font: 10pt/14pt serif } table { border-collapse: collapse } td { padding: 0 }</style></head><body>${Array.from({ length: 8 }, (_, i) => `<p style="margin:0">p${i}</p>`).join('')}<table>${rows('A')}${rows('B')}</table></body></html>`;
  it('入らない塊は、入る行までをいまのページに置き、残りの行と、またぐセルの中身の続きを次のページに置く', async () => {
    const p = await pages(html);
    // A の塊 (4 行) はいまのページに入り、B の塊は、入る行 (B1・B2) までをいまのページに置く (丸ごと次のページへ送らない)
    expect(p[0]).toContain('A4');
    expect(p[0]).toContain('B1');
    expect(p[1]).toContain('B4');
  });
});

describe('分けた塊の続きの後ろの塊も、ページの残りで分ける', () => {
  it('前の塊の続きの行が次のページの頭に置かれるとき、後ろの塊は、その後ろの残りに入る行までを置く', async () => {
    // A の塊 (8 行) は 1 ページ目と 2 ページ目に分かれる。B の塊 (13 行) は 2 ページ目の残りに入らないが、丸ごと 3 ページ目へ送らない
    // (前は、A の続きの行を次のページへ送る前に、1 ページ目の残り (無い) で B を分けようとして分けず、丸ごと送った)
    const p = await pages(docOf(8, rowsOf('A', 8) + rowsOf('B', 13)));
    expect(p[1]).toContain('A8');
    expect(p[1]).toContain('B1');
    expect(p[1]).toContain('B12');
    expect(p[2]).toContain('B13');
  });
});

describe('表の頭の見出しの行は、本体の最初の行と合わせる', () => {
  it('最初の塊がページの残りに入らなくても、見出しと入る行までをいまのページに置く', async () => {
    const p = await pages(docOf(10, `<thead><tr><th>H</th><th>h</th></tr></thead>${rowsOf('A', 6)}`));
    // 前は、見出しと最初の塊 (6 行) を合わせて調べ、表を丸ごと次のページへ送った
    expect(p[0]).toContain('Hh');
    expect(p[0]).toContain('A3');
    expect(p[1]).toContain('A4');
  });
});

describe('中身の無い、またぐセルの続きの断片', () => {
  it('またぐセルの中身が前のページに入りきったら、次のページの続きの行は、その行の中身の高さ', async () => {
    const t = (await typesetHtml(docOf(11, '<tr><td rowspan="4">X<br>Y<br>Z</td><td>A1</td></tr><tr><td>A2</td></tr><tr><td>A3</td></tr><tr><td>A4</td></tr><tr><td>E</td><td>E1</td></tr>'), { loadFont: loadCachedFont, style: 'browser' })).areaTree;
    const ys = new Map<string, number>();
    const rec = (a: AreaNode, y: number) => {
      const yy = y + ((a as { y?: number }).y ?? 0);
      // 字ごとの位置 (A4 の行の「4」と、次の行の「E」)
      if (a.type === 'glyph') ys.set((a as GlyphArea).text.trim(), yy);
      for (const c of childrenOf(a)) rec(c, yy);
    };
    rec(t.sheets[1], 0);
    // 前は、続きの断片が最初の断片 (3 行の中身) の高さのままで、A4 の行が 3 行分に伸び、E が下がった
    expect(ys.get('E')! - ys.get('4')!).toBeCloseTo(14, 0);
  });
});
