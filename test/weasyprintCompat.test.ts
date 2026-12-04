/**
 * WeasyPrint の既定のスタイル (--style weasyprint) のときだけの、WeasyPrint の組み方 (compat.ts の WEASYPRINT_HTML_IMPORT_OPTIONS) と、
 * 仕様どおりの組み方 (ほかのスタイル。Chromium と同じ) の違い:
 *  - 中身の無い目印 (<span id></span>) だけの行: 仕様では無いものとして前後のマージンを相殺する (CSS 2.1 §9.4.2)。WeasyPrint は相殺しない
 *  - 見つからない target-counter() の参照: 「?」。WeasyPrint は空
 *  - 高さの決まった折り返しの flex の容器の 1 つだけの行: 仕様では align-content が normal・stretch のときだけ容器の高さ (Flexbox 1 §9.4 の 15)。
 *    WeasyPrint は align-content に関わらず容器の高さ
 *  - 罫線の太さ: ブラウザ (Chrome) は 1px 未満を 1px に切り上げ、端数を切り捨てる。WeasyPrint は丸めない (0.3pt の線は 0.3pt)
 * あわせて、相対配置の top の百分率 (包含ブロックの高さが決まっていればその割合。CSS 2.1 §9.4.3) を、どのスタイルでも解く
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typesetHtml, type AreaNode, type GlyphArea, type HtmlDefaults } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

interface G { text: string; y: number; line: number }
/** 1 ページ目の字 (ページの上からの位置と、何行目か) */
async function glyphs(html: string, style: HtmlDefaults): Promise<G[]> {
  const t = (await typesetHtml(html, { loadFont: loadCachedFont, style })).areaTree;
  const out: G[] = [];
  let line = -1;
  const rec = (a: AreaNode, oy: number) => {
    const y = oy + a.y;
    if (a.type === 'line') line++;
    if (a.type === 'glyph') out.push({ text: (a as GlyphArea).text, y, line });
    for (const c of childrenOf(a)) rec(c, y + a.padding.top + (a.border.top?.width ?? 0));
  };
  rec(t.sheets[0], 0);
  return out;
}
const doc = (css: string, body: string) =>
  `<!doctype html><html lang="en"><head><style>@page { size: 120mm 160mm; margin: 0 } body { margin: 0; font-size: 11pt; line-height: 1.5 } ${css}</style></head><body>${body}</body></html>`;
const first = (g: G[], text: string) => g.find((x) => x.text === text)!;

describe('中身の無い目印だけの行と、マージンの相殺', () => {
  const html = doc('p { margin: 0 0 11pt } h3 { font-size: 20pt; line-height: 30pt; margin: 20pt 0 }', '<section><p>A</p></section><section><span id="x"></span><h3>H</h3></section>');
  it('仕様 (browser): 段落の下 11pt と見出しの上 20pt を相殺する', async () => {
    const g = await glyphs(html, 'browser');
    const w = await glyphs(html, 'weasyprint');
    // 同じ文書の WeasyPrint の組み方より 11pt 上 (相殺しないと 11 + 20)
    expect(first(w, 'H').y - first(w, 'A').y - (first(g, 'H').y - first(g, 'A').y)).toBeCloseTo(11, 1);
  });
  it('目印の無い文書は、どちらも同じ', async () => {
    const plain = doc('p { margin: 0 0 11pt } h3 { font-size: 20pt; line-height: 30pt; margin: 20pt 0 }', '<section><p>A</p></section><section><h3>H</h3></section>');
    const g = await glyphs(plain, 'browser');
    const w = await glyphs(plain, 'weasyprint');
    expect(first(w, 'H').y - first(w, 'A').y).toBeCloseTo(first(g, 'H').y - first(g, 'A').y, 1);
  });
});

describe('ページの終わりの、中身の無い目印だけの行 (WeasyPrint の組み方)', () => {
  // ページの終わりの pre の下の余白 (15pt) が入らない所に、目印と見出しを置く
  const page = (n: number) =>
    `<!doctype html><html lang="en"><head><style>@page { size: 300pt 300pt; margin: 20pt } body { margin: 0; font: 10pt/12pt serif } p { margin: 0 } pre { margin: 15pt 0; font: 10pt/12pt monospace } h4 { margin: 20pt 0 5pt; font: bold 10pt/12pt serif }</style></head>` +
    `<body>${Array.from({ length: n }, (_, i) => `<p>fill ${i}</p>`).join('')}<pre>code</pre><section><span id="m"></span><h4>Title</h4><p>after</p></section></body></html>`;
  /** 見出しの字のページの番号と、ページの上からの位置 */
  const title = async (n: number) => {
    const t = (await typesetHtml(page(n), { loadFont: loadCachedFont, style: 'weasyprint' })).areaTree;
    let at: { page: number; y: number } | undefined;
    t.sheets.forEach((sh, k) => {
      const rec = (a: AreaNode, oy: number) => {
        const y = oy + a.y;
        if (!at && a.type === 'glyph' && (a as GlyphArea).text === 'T') at = { page: k, y };
        for (const c of childrenOf(a)) rec(c, y + a.padding.top + (a.border.top?.width ?? 0));
      };
      rec(sh, 0);
    });
    return at!;
  };
  it('保留中の余白が入らなければ、目印の行を次のページの頭に置き、見出しの上の余白は捨てない (見本: WeasyPrint 70.0)', async () => {
    // pre の下の余白がページに入る (余白の後ろで見出しを送る): 見出しの上の余白は、ページの頭で捨てる
    const fits = await title(18);
    // pre の下の余白がページに入らない: 目印の行が次のページの最初の内容になり、見出しの上の余白 (20pt) が残る
    const over = await title(19);
    expect(fits.page).toBe(1);
    expect(over.page).toBe(1);
    expect(over.y - fits.y).toBeCloseTo(20, 1);
  });
});

describe('強制の区切りのある見出しの前の、目印だけの行と見出しの keep-with-next (WeasyPrint の組み方)', () => {
  // 目印 (<span id></span>) が見出しの前にあると、見出しの強制の区切り (page-break-before: always) は親の section へ伝わらず、見出しに残る。
  // 見出し (break-after: avoid) と後ろの段落のつながりを、区切りの前に確かめて、入らないので強制でない区切りで送り、見出しの上の余白を捨てていた
  const page = (n: number) =>
    `<!doctype html><html lang="en"><head><style>@page { size: 300pt 300pt; margin: 20pt } body { margin: 0; font: 10pt/12pt serif } p { margin: 0 } section { margin-bottom: 15pt } h2 { page-break-before: always; font: 20pt/24pt serif; margin: 30pt 0 5pt }</style></head>` +
    `<body><section>${Array.from({ length: n }, (_, i) => `<p>fill ${i}</p>`).join('')}</section><span id="d"></span><section id="s"><span id="i"></span><h2>Heading</h2><p>after</p></section></body></html>`;
  it('強制の区切りの後の見出しの上の余白は残す (CSS Fragmentation 3 §5.2。見本: WeasyPrint 70.0)', async () => {
    const t = (await typesetHtml(page(18), { loadFont: loadCachedFont, style: 'weasyprint' })).areaTree;
    expect(t.sheets).toHaveLength(2);
    let y: number | undefined;
    const rec = (a: AreaNode, oy: number) => {
      const yy = oy + a.y;
      if (y === undefined && a.type === 'glyph' && (a as GlyphArea).text === 'H') y = yy;
      for (const c of childrenOf(a)) rec(c, yy + a.padding.top + (a.border.top?.width ?? 0));
    };
    rec(t.sheets[1], 0);
    // ページの上の余白 20pt + 見出しの上の余白 30pt (捨てると 20pt)
    expect(y!).toBeGreaterThan(20 + 30 - 1);
  });
});

describe('font-size のキーワード (WeasyPrint の組み方)', () => {
  // 11pt の段落の sup・small (smaller) と larger、絶対のキーワード small
  const html = doc('', '<p style="font-size: 11pt">O<sup>2</sup><small>s</small><span style="font-size: larger">L</span><span style="font-size: small">k</span></p>');
  const sizes = async (style: HtmlDefaults) => {
    const t = (await typesetHtml(html, { loadFont: loadCachedFont, style })).areaTree;
    const out: Record<string, number> = {};
    const rec = (a: AreaNode) => {
      if (a.type === 'glyph') out[(a as GlyphArea).text] = (a as GlyphArea & { fontSize: number }).fontSize;
      for (const c of childrenOf(a)) rec(c);
    };
    rec(t.sheets[0]);
    return out;
  };
  it('WeasyPrint: smaller・larger は表の隣の大きさ、絶対のキーワードは WeasyPrint の表。仕様 (browser): 1.2 で割る・掛ける、Chrome の表', async () => {
    const w = await sizes('weasyprint');
    // 11pt (14.67px) より小さい最も近い表の大きさは small (128/9 px = 10.67pt)、大きいのは medium (16px = 12pt)
    expect(w['2']).toBeCloseTo(10.667, 2);
    expect(w.s).toBeCloseTo(10.667, 2);
    expect(w.L).toBeCloseTo(12, 2);
    expect(w.k).toBeCloseTo(10.667, 2);
    const g = await sizes('browser');
    expect(g['2']).toBeCloseTo(11 / 1.2, 2);
    expect(g.L).toBeCloseTo(13.2, 2);
    expect(g.k).toBeCloseTo(9.75, 2);
  });
});

describe('vertical-align: super・sub の上げ幅 (WeasyPrint の組み方)', () => {
  const html = doc('', '<p style="font-size: 11pt">B<sup>2</sup>x<sub>i</sub></p>');
  /** 行の基線からの、上付き・下付きの字の基線の高さ (上が正) */
  const shifts = async (style: HtmlDefaults) => {
    const t = (await typesetHtml(html, { loadFont: loadCachedFont, style })).areaTree;
    const ys: Record<string, number> = {};
    const rec = (a: AreaNode, oy: number) => {
      const y = oy + a.y;
      if (a.type === 'glyph') ys[(a as GlyphArea).text] = y + ((a as GlyphArea & { baselineY?: number }).baselineY ?? 0);
      for (const c of childrenOf(a)) rec(c, y + a.padding.top + (a.border.top?.width ?? 0));
    };
    rec(t.sheets[0], 0);
    return { sup: ys.B - ys['2'], sub: ys.B - ys.i };
  };
  it('WeasyPrint: その要素の字の大きさ (sup・sub は smaller で 10.67pt) の半分。仕様 (browser): 親の字の大きさの 0.35 倍・0.2 倍', async () => {
    const w = await shifts('weasyprint');
    expect(w.sup).toBeCloseTo(10.667 / 2, 1);
    expect(w.sub).toBeCloseTo(-10.667 / 2, 1);
    const g = await shifts('browser');
    expect(g.sup).toBeCloseTo(11 * 0.35, 1);
    expect(g.sub).toBeCloseTo(-11 * 0.2, 1);
  });
});

describe('斜線の後ろの改行 (WeasyPrint の組み方)', () => {
  // 斜線の後ろが 2 字: 仕様の側 (browser) は、斜線の後ろの次の改行の位置までの字数の下限 (UAX #14 §5.1 の調整。5 字) に満たないので、斜線の後ろで改行しない
  const html = doc('p { width: 44pt }', '<p>xxxx ab/cd</p>');
  it('WeasyPrint: 斜線の後ろで改行する。仕様 (browser): 改行せず、語ごと次の行へ送る', async () => {
    const w = await glyphs(html, 'weasyprint');
    expect(first(w, 'c').line).toBe(first(w, 'b').line + 1);
    expect(first(w, 'b').line).toBe(first(w, 'x').line);
    const g = await glyphs(html, 'browser');
    expect(first(g, 'c').line).toBe(first(g, 'b').line);
  });
});

describe('語頭のハイフンと、行内の箱の中の改行 (WeasyPrint の組み方)', () => {
  it('WeasyPrint: 語頭のハイフンの後ろでも改行する (Pango 1.52 は UAX #14 LB20a を持たない)。仕様 (browser): ハイフンの前で改行する', async () => {
    const html = doc('p { width: 44pt }', '<p>xxxx ab -cd</p>');
    const w = await glyphs(html, 'weasyprint');
    expect(first(w, '-').line).toBe(first(w, 'b').line);
    expect(first(w, 'c').line).toBe(first(w, 'b').line + 1);
    const g = await glyphs(html, 'browser');
    expect(first(g, '-').line).toBe(first(g, 'c').line);
  });
  it('WeasyPrint: 箱の中の改行の位置は、始端の padding を数えずに選び、数えてあふれれば箱の前で改行する。仕様 (browser): 箱の中の収まる位置で改行する', async () => {
    // 「ab -」は padding を数えなければ行に入り、数えると入らない。「ab」までは padding を数えても入る
    const html = (pad: string) => doc('p { width: 44pt }', `<p>xxxx <span style="padding-left: ${pad}">ab -cd</span></p>`);
    const g = await glyphs(html('3pt'), 'browser');
    const plain = await glyphs(doc('p { width: 44pt }', '<p>xxxx ab -cd</p>'), 'weasyprint');
    // 確かめの前提: padding の無いときは「xxxx ab -」まで 1 行目に入る
    expect(first(plain, '-').line).toBe(first(plain, 'x').line);
    expect(first(g, 'b').line).toBe(first(g, 'x').line);
    const w = await glyphs(html('3pt'), 'weasyprint');
    expect(first(w, 'a').line).toBe(first(w, 'x').line + 1);
  });
});

describe('ページの終わりの段落の下の padding・margin (WeasyPrint の組み方)', () => {
  // 本文の高さ 160mm (約 453.5pt)。段落 (下の padding 10pt) の最後の行の下端までがページに入る位置に置く
  const html = (h: number, box: string) =>
    doc('', `<p style="margin:0;line-height:12pt;font-size:10pt">x</p><div style="height:${h}pt"></div><div style="${box}"><p style="margin:0 0 20pt;padding:0 0 10pt;line-height:12pt;font-size:10pt">last</p><p style="margin:0;font-size:10pt">next</p></div>`);
  const onFirst = async (h: number, box: string, style: HtmlDefaults) => (await glyphs(html(h, box), style)).some((g) => g.text === 'l');
  it('WeasyPrint: 段落の下の padding を 2 度数え、親に下の padding があれば margin-bottom も数える。仕様 (browser): 段落の箱が入れば置く', async () => {
    // 段落の箱の下端 = 12 + h + 12 + 10 = h + 34。本文の高さ H = 453.54
    const H = (160 * 72) / 25.4;
    // 親に padding が無い: WeasyPrint は h + 44 <= H なら置く。仕様は h + 34 <= H
    expect(await onFirst(H - 48, '', 'weasyprint')).toBe(true);
    expect(await onFirst(H - 40, '', 'weasyprint')).toBe(false);
    expect(await onFirst(H - 40, '', 'browser')).toBe(true);
    // 親に下の padding がある: WeasyPrint は margin-bottom も数える (h + 64 <= H)
    expect(await onFirst(H - 68, 'padding-bottom:1pt', 'weasyprint')).toBe(true);
    expect(await onFirst(H - 60, 'padding-bottom:1pt', 'weasyprint')).toBe(false);
    expect(await onFirst(H - 60, 'padding-bottom:1pt', 'browser')).toBe(true);
  });
  it('WeasyPrint: 末尾に改行のある pre (pre-wrap) は、下の padding を 1 度だけ数える (末尾の改行の後ろに空の行を作るので)', async () => {
    const H = (160 * 72) / 25.4;
    // pre の 3 行の下端 = 12 + h + 10 + 36。下の padding 10pt を 1 度だけ数えて入るか
    const pre = (h: number, nl: string) =>
      doc('', `<p style="margin:0;line-height:12pt;font-size:10pt">x</p><div style="height:${h}pt"></div><div><pre style="margin:0;padding:10pt;font:10pt/12pt monospace;white-space:pre-wrap">l1\nl2\nl3${nl}</pre></div><p style="margin:0">next</p>`);
    const has = async (h: number, nl: string) => (await glyphs(pre(h, nl), 'weasyprint')).some((g) => g.text === 'l');
    expect(await has(H - 72, '\n')).toBe(true);
    // 末尾に改行が無ければ 2 度数えるので、同じ位置では入らない
    expect(await has(H - 72, '')).toBe(false);
  });
});

describe('セルの中身の break-before: avoid と行の区切り (WeasyPrint の組み方)', () => {
  // どのセルも break-before: avoid の ul で始まる表 (WeasyPrint の既定のスタイルの ul)。仕様では、どの行の間も避ける (CSS Fragmentation 3 §3.1.1)
  const rows = Array.from({ length: 10 }, (_, i) => `<tr><td><ul><li>r${i}</li></ul></td></tr>`).join('');
  const html = doc('ul { break-before: avoid }', `<p>x</p><div style="height:300pt"></div><table><thead><tr><th>Head</th></tr></thead><tbody>${rows}</tbody></table>`);
  it('WeasyPrint: セルの中身の避ける値を行へ伝えず、見出しの行の後ろに本体の行を続ける。仕様 (browser): 行をつなげ、本体を次のページへ送る', async () => {
    expect((await glyphs(html, 'weasyprint')).some((g) => g.text === 'r')).toBe(true);
    expect((await glyphs(html, 'browser')).some((g) => g.text === 'r')).toBe(false);
  });
});

describe('見つからない target-counter() の参照', () => {
  const html = doc('a::after { content: "[" target-counter(attr(href url), page) "]" }', '<p><a href="#none">T</a></p>');
  const text = async (style: HtmlDefaults) => (await glyphs(html, style)).map((x) => x.text).join('');
  it('仕様 (browser): 「?」、WeasyPrint の組み方: 空', async () => {
    expect(await text('browser')).toBe('T[?]');
    expect(await text('weasyprint')).toBe('T[]');
  });
});

describe('相対配置の top の百分率と、折り返しの flex の容器の 1 つだけの行', () => {
  it('包含ブロックの高さが決まっていれば、その割合 (前は 0)', async () => {
    const g = await glyphs(doc('.box { height: 100pt } .r { position: relative; top: 40% }', '<div class="box"><div class="r">P</div></div>'), 'browser');
    const base = await glyphs(doc('.box { height: 100pt }', '<div class="box"><div>P</div></div>'), 'browser');
    expect(first(g, 'P').y - first(base, 'P').y).toBeCloseTo(40, 1);
  });
  it('高さの決まらない包含ブロックでは auto (0)', async () => {
    const g = await glyphs(doc('.r { position: relative; top: 40% }', '<div><div class="r">P</div></div>'), 'browser');
    const base = await glyphs(doc('', '<div><div>P</div></div>'), 'browser');
    expect(first(g, 'P').y).toBeCloseTo(first(base, 'P').y, 1);
  });
  // 包含ブロックは、いちばん近いブロックの容器の祖先 (CSS 2.1 §10.1 の 2)。行内の要素の height は効かない (§10.5) ので、その高さは基準にしない
  it('親が行内の要素なら、その height は読まず、ブロックの祖先までたどる', async () => {
    const at = async (css: string, body: string) => first(await glyphs(doc(css, body), 'browser'), 'X').y;
    const base = await at('', '<span style="height:100pt"><p>X</p></span>');
    // 高さの決まらない body が包含ブロックなので auto (ずらさない)
    expect(await at('', '<span style="height:100pt"><p style="position:relative;top:50%">X</p></span>')).toBeCloseTo(base, 1);
    // 行内の要素を 2 段はさんでも同じ
    expect(await at('', '<span style="height:100pt"><span style="height:80pt"><p style="position:relative;top:50%">X</p></span></span>')).toBeCloseTo(base, 1);
    // display: contents も飛ばす
    expect(await at('', '<div style="display:contents;height:100pt"><p style="position:relative;top:50%">X</p></div>')).toBeCloseTo(base, 1);
    // ブロックの祖先に height があれば、その割合でずらす (間の span の height は効かない)
    const blockBase = await at('', '<div style="height:60pt"><span style="height:100pt"><span><p>X</p></span></span></div>');
    expect((await at('', '<div style="height:60pt"><span style="height:100pt"><span><p style="position:relative;top:50%">X</p></span></span></div>')) - blockBase).toBeCloseTo(30, 1);
    expect((await at('', '<div style="height:60pt"><p style="position:relative;top:50%">X</p></div>')) - blockBase).toBeCloseTo(30, 1);
  });
  // flex・grid の項目は、計算値の display が inline (span) でもブロック化される (CSS Display 3 §2.7・Flexbox 1 §4・Grid 1 §6.1) ので、包含ブロックになる。
  // 祖父の容器 (100pt) でなく、項目の span (60pt) の割合でずらす。display: contents の中の項目も同じ (§2.5)
  for (const style of ['browser', 'weasyprint'] as const) {
    it(`flex・grid の項目の行内の要素は、包含ブロックとして飛ばさない (${style})`, async () => {
      const at = async (body: string) => first(await glyphs(doc('', body), style), 'X').y;
      for (const box of ['display:flex', 'display:inline-flex', 'display:grid', 'display:inline-grid']) {
        const html = (top: string, wrap = (x: string) => x) =>
          `<div style="${box};height:100pt;width:200pt">${wrap(`<span style="height:60pt"><b style="display:block;position:relative;top:${top}">X</b></span>`)}</div>`;
        const base = await at(html('0'));
        expect((await at(html('50%'))) - base).toBeCloseTo(30, 1);
        const contents = (x: string) => `<div style="display:contents">${x}</div>`;
        expect((await at(html('50%', contents))) - (await at(html('0', contents)))).toBeCloseTo(30, 1);
      }
    });
  }
  // Sphinx の印刷用の CSS の表紙の書き方: 項目の中の題を top: 40% で置く
  const cover = (ac: string) =>
    doc(`#cover { display: flex; flex-wrap: wrap; height: 400pt; align-content: ${ac} } .c { width: 100% } .m { position: relative; top: 40% }`, '<div id="cover"><div class="c"><div class="m">P</div></div></div>');
  it('仕様 (browser): align-content: normal なら項目は容器の高さに伸び、40% は容器の高さの割合 (Chromium と同じ)', async () => {
    const base = first(await glyphs(cover('normal').replace('top: 40%', 'top: 0'), 'browser'), 'P').y;
    expect(first(await glyphs(cover('normal'), 'browser'), 'P').y - base).toBeCloseTo(160, 1);
    // space-between では行を伸ばさず、項目の高さは決まらないので 0
    expect(first(await glyphs(cover('space-between'), 'browser'), 'P').y).toBeCloseTo(base, 1);
  });
  it('WeasyPrint の組み方: align-content: space-between でも、1 つだけの行は容器の高さ', async () => {
    const base = first(await glyphs(cover('normal').replace('top: 40%', 'top: 0'), 'weasyprint'), 'P').y;
    expect(first(await glyphs(cover('space-between'), 'weasyprint'), 'P').y - base).toBeCloseTo(160, 1);
  });
});

describe('罫線の太さの丸め', () => {
  const width = async (style: HtmlDefaults, w: string) => {
    const t = (await typesetHtml(doc(`p { border-top: ${w} solid #c1c1c1 }`, '<p>A</p>'), { loadFont: loadCachedFont, style })).areaTree;
    let out: number | undefined;
    const rec = (a: AreaNode) => {
      out ??= a.border?.top?.width;
      for (const c of childrenOf(a)) rec(c);
    };
    rec(t.sheets[0]);
    return out;
  };
  it('ブラウザの組み方は 1px (0.75pt) に切り上げ、WeasyPrint の組み方は丸めない', async () => {
    expect(await width('browser', '0.3pt')).toBeCloseTo(0.75, 3);
    expect(await width('weasyprint', '0.3pt')).toBeCloseTo(0.3, 3);
    // 1px より太い線も、WeasyPrint の組み方は端数を残す (ブラウザは画素に切り捨てる)
    expect(await width('browser', '2pt')).toBeCloseTo(1.5, 3);
    expect(await width('weasyprint', '2pt')).toBeCloseTo(2, 3);
  });
  it('既定のスタイル (kumiori) も丸めない (PDF には画面の画素が無い)。vivliostyle はブラウザと同じに丸める', async () => {
    expect(await width('kumiori', '0.3pt')).toBeCloseTo(0.3, 3);
    expect(await width('kumiori', '2pt')).toBeCloseTo(2, 3);
    expect(await width('vivliostyle', '0.3pt')).toBeCloseTo(0.75, 3);
  });
});

describe('WeasyPrint の組み方: 表の列の最も狭い幅・箱の端の改行・入れ子の箱の下の padding', () => {
  /** 1 ページ目の字の左端の位置 */
  async function xs(html: string, style: HtmlDefaults): Promise<Array<{ text: string; x: number; line: number }>> {
    const t = (await typesetHtml(html, { loadFont: loadCachedFont, style })).areaTree;
    const out: Array<{ text: string; x: number; line: number }> = [];
    let line = -1;
    const rec = (a: AreaNode, ox: number) => {
      const x = ox + a.x;
      if (a.type === 'line') line++;
      if (a.type === 'glyph') out.push({ text: (a as GlyphArea).text, x, line });
      for (const c of childrenOf(a)) rec(c, x + a.padding.left + (a.border.left?.width ?? 0));
    };
    rec(t.sheets[0], 0);
    return out;
  }
  it('要素の間の空白だけのテキストは、最も狭い幅に前の語の幅と一緒に数える (列が空白 1 つ分広い)', async () => {
    const html = doc('table { width: 1pt; border-collapse: collapse } td { padding: 0 }', '<table><tr><td><span>aaaaaaaa</span> <span>b</span></td><td>X</td></tr></table>');
    const g = await xs(html, 'browser');
    const w = await xs(html, 'weasyprint');
    const sx = (a: typeof g) => a.find((x) => x.text === 'X')!.x;
    // 2 つ目の列の始まりが、空白 1 つ分 (11pt の字で 2〜4pt) 右
    expect(sx(w) - sx(g)).toBeGreaterThan(2);
    expect(sx(w) - sx(g)).toBeLessThan(4);
  });
  it('行の頭で始まった padding のある箱は、padding を数えなければ入るなら分けずに置く (WeasyPrint の split_inline_box)', async () => {
    // 字の幅だけなら 1 行に入り、左右の padding (6pt ずつ) を数えると入らない幅
    const probe = await xs(doc('', '<p><span>aaaa</span> <span>bbbb</span></p>'), 'browser');
    const end = Math.max(...probe.filter((x) => x.text !== ' ').map((x) => x.x)) + 6;
    const html = doc(`div { width: ${end + 4}pt } code { padding: 0 6pt; font: inherit }`, '<div><p><code><span>aaaa</span> <span>bbbb</span></code></p></div>');
    const g = await xs(html, 'browser');
    const w = await xs(html, 'weasyprint');
    expect(new Set(g.map((x) => x.line)).size).toBe(2);
    expect(new Set(w.map((x) => x.line)).size).toBe(1);
  });
  it('最後の子をたどった先の、下に padding のある箱の padding と子の margin まで、段落の最後の行と一緒にページに入るかで数える', async () => {
    // ページ (高さ 160mm) の下のほうに、padding のある箱の中の dl > dd > p を置く
    const page = (n: number) =>
      `<!doctype html><html lang="en"><head><style>@page { size: 120mm 160mm; margin: 0 } body { margin: 0; font: 11pt/16.5pt serif } p { margin: 0 } .box { padding: 12pt } dl { margin: 0 0 12pt } dd { margin: 0 }</style></head>` +
      `<body>${Array.from({ length: n }, (_, i) => `<p>fill ${i}</p>`).join('')}<div class="box"><dl><dt>term</dt><dd><p>last</p></dd></dl></div></body></html>`;
    const lastPage = async (n: number, style: HtmlDefaults) => {
      const t = (await typesetHtml(page(n), { loadFont: loadCachedFont, style })).areaTree;
      return t.sheets.findIndex((sh) => {
        let s = '';
        const rec = (a: AreaNode) => {
          if (a.type === 'glyph') s += (a as GlyphArea).text;
          for (const c of childrenOf(a)) rec(c);
        };
        rec(sh);
        return s.includes('last');
      });
    };
    // 前の段落を増やして、「last」の行だけが入り、dl の margin と箱の padding は入らない所を探す
    let found = false;
    for (let n = 20; n < 30 && !found; n++) {
      const b = await lastPage(n, 'browser');
      const w = await lastPage(n, 'weasyprint');
      if (b === 0 && w === 1) found = true;
    }
    expect(found).toBe(true);
  });
});

describe('WeasyPrint の組み方: 字形の大きさの 1/1024 px の切り捨て', () => {
  /** 1 ページ目の字の右端 (いちばん右のもの) */
  async function rightEdge(html: string, style: HtmlDefaults): Promise<number> {
    const t = (await typesetHtml(html, { loadFont: loadCachedFont, style })).areaTree;
    let r = 0;
    const rec = (a: AreaNode, ox: number) => {
      const x = ox + a.x;
      if (a.type === 'glyph') r = Math.max(r, x + a.width);
      for (const c of childrenOf(a)) rec(c, x + a.padding.left + (a.border.left?.width ?? 0));
    };
    rec(t.sheets[0], 0);
    return r;
  }
  const html = '<!doctype html><html lang="en"><head><style>@page { size: 400pt 200pt; margin: 0 } body { margin: 0; font: 11pt/14pt serif }</style></head><body><p style="margin:0">mmmmmmmmmmmmmmmmmmmmmmmmmmmmmm</p></body></html>';
  it('11pt (14.667px) の字は、Pango に渡す int(14.667 × 1024) / 1024 px の大きさで送る (WeasyPrint 70.0 の text/line_break.py)', async () => {
    const wp = await rightEdge(html, 'weasyprint');
    const browser = await rightEdge(html, 'browser');
    // 11pt = 14.6667px → 15018.67 単位 → 15018 単位。行の長さは 15018 / 15018.67 の比だけ短い
    expect(wp / browser).toBeCloseTo(15018 / ((11 * 4 * 1024) / 3), 5);
    expect(wp).toBeLessThan(browser - 0.005);
  });
});

describe('WeasyPrint の組み方: 要素の境目の字詰めと、th の揃え', () => {
  /** 1 ページ目の字ごとの左端 (字 → x。同じ字は最後のもの) */
  async function xs(html: string, style: HtmlDefaults): Promise<Map<string, number>> {
    const t = (await typesetHtml(html, { loadFont: loadCachedFont, style })).areaTree;
    const m = new Map<string, number>();
    const rec = (a: AreaNode, ox: number) => {
      const x = ox + a.x;
      if (a.type === 'glyph') m.set((a as GlyphArea).text.trim(), x);
      for (const c of childrenOf(a)) rec(c, x + a.padding.left + (a.border.left?.width ?? 0));
    };
    rec(t.sheets[0], 0);
    return m;
  }
  const doc = (body: string) => `<!doctype html><html lang="en"><head><style>@page { size: 300pt 200pt; margin: 0 } body { margin: 0; font: 20pt/24pt serif }</style></head><body>${body}</body></html>`;
  it('字詰め (kern) は、要素の境目をまたぐ字の組には当てない (WeasyPrint はテキストの箱ごとに Pango で並べる)。ほかのスタイルは当てる', async () => {
    const gap = async (body: string, style: HtmlDefaults) => {
      const m = await xs(doc(body), style);
      return m.get('V')! - m.get('A')!;
    };
    // 同じテキストの中の AV は、どちらも詰める
    const inText = await gap('<p>AV</p>', 'weasyprint');
    expect(inText).toBeCloseTo(await gap('<p>AV</p>', 'browser'), 3);
    // 要素の境目をまたぐ A|V: WeasyPrint は詰めない (同じテキストより広い)。ブラウザは詰める
    expect(await gap('<p>A<span>V</span></p>', 'weasyprint')).toBeGreaterThan(inText + 0.5);
    expect(await gap('<p>A<span>V</span></p>', 'browser')).toBeCloseTo(inText, 3);
  });
  it('th は中央にそろえない (WeasyPrint 70.0 の既定のスタイルに th の text-align は無い)。ほかのスタイルは中央', async () => {
    const html = doc('<table style="border-collapse: collapse"><tr><th style="padding: 0">H</th></tr><tr><td style="padding: 0">wide cell text</td></tr></table>');
    expect((await xs(html, 'weasyprint')).get('H')).toBeCloseTo(0, 1);
    expect((await xs(html, 'browser')).get('H')).toBeGreaterThan(20);
  });
});

describe('WeasyPrint の組み方: ページの最初の中身の箱は、下の padding を親の中で数え直さない', () => {
  /** 下の padding 10pt の pre (3 行。行の高さ 20pt) の最後の行が、1 ページ目に入るか */
  async function fits(extra: number, trail: boolean, before: boolean): Promise<boolean> {
    const pre = `line1\nline2\nline3${trail ? '\n' : ''}`;
    const h = 60 + (before ? 20 : 0) + extra;
    const html = `<!doctype html><html lang="en"><head><style>@page { size: 300pt ${h}pt; margin: 0 } body { margin: 0; font: 10pt/20pt monospace } pre { margin: 0; padding: 0 0 10pt 0; font: inherit; white-space: pre-wrap } p { margin: 0 }</style></head><body>${before ? '<p>before</p>' : ''}<div><pre>${pre}</pre></div><p>after</p></body></html>`;
    const t = (await typesetHtml(html, { loadFont: loadCachedFont, style: 'weasyprint' })).areaTree;
    let s = '';
    const rec = (a: AreaNode) => {
      if (a.type === 'glyph') s += (a as GlyphArea).text;
      for (const c of childrenOf(a)) rec(c);
    };
    rec(t.sheets[0]);
    return s.includes('line3');
  }
  // 最後の行の下に要る空き (WeasyPrint 70.0 で測った境目): 終わりの改行の無い pre は、行を置くときに自分の padding (10pt) を空け、
  // 前に中身があれば、親の中で pre の下端をもう 1 度数える (20pt)。終わりの改行のある pre は、行を置くときには空けない
  const cases: Array<[boolean, boolean, number]> = [
    [false, false, 10],
    [false, true, 20],
    [true, false, 0],
    [true, true, 10],
  ];
  for (const [trail, before, need] of cases)
    it(`終わりの改行${trail ? 'あり' : 'なし'}・前の中身${before ? 'あり' : 'なし'}: ${need}pt`, async () => {
      if (need > 0) expect(await fits(need - 0.1, trail, before)).toBe(false);
      expect(await fits(need, trail, before)).toBe(true);
    });
});

describe('WeasyPrint の組み方: padding のある箱の中に畳まれて残る margin がページを越えると、箱を丸ごと次のページへ送る', () => {
  /** ページごとの字 (空白を除いてつなげたもの) */
  async function pages(h: number, style: HtmlDefaults): Promise<string[]> {
    const html = `<!doctype html><html lang="en"><head><style>@page { size: 300pt ${h}pt; margin: 0 } body { margin: 0; font: 10pt/20pt serif } p { margin: 0 } .box { padding: 0 0 5pt 0 } .last { margin-bottom: 15pt }</style></head><body><p>before</p><div class="box"><p>a1</p><p>a2</p><div><p class="last">a3</p></div></div><p>after</p></body></html>`;
    const t = (await typesetHtml(html, { loadFont: loadCachedFont, style })).areaTree;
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
  // 箱の中身 (a1〜a3) は 80pt で入るが、中の段落の margin-bottom (15pt) は、margin の無い div を通って箱の中に残り、中身の下端が 95pt になる。
  // WeasyPrint 70.0 は、ページの高さが 95pt より低いと、箱を分けずに丸ごと次のページへ送る (layout/block.py の content_page_overflow。手元の WeasyPrint で確かめた)
  for (const h of [80, 90])
    it(`ページの高さ ${h}pt: 箱を丸ごと次のページへ`, async () => {
      expect(await pages(h, 'weasyprint')).toEqual(['before', 'a1a2a3', 'after']);
    });
  it('ページの高さ 95pt: 箱はいまのページに入る', async () => {
    expect((await pages(95, 'weasyprint'))[0]).toBe('beforea1a2a3');
  });
  it('ほかのスタイルは、ページの終わりの margin を捨てて置く (CSS Fragmentation 3 §5.2)', async () => {
    expect((await pages(90, 'browser'))[0]).toBe('beforea1a2a3');
  });
});

describe('WeasyPrint の組み方: vertical-align: bottom の高い箱は、行の箱を下へだけ伸ばす', () => {
  // 行の高さ 12pt の段落の頭に、line-height 16pt・40pt の「•」を vertical-align: bottom で置く (Sphinx の印刷用の CSS の目次の項目)
  const html = '<!doctype html><html lang="en"><head><style>@page { size: 300pt 200pt; margin: 20pt } body { margin: 0; font: 12pt/12pt serif } p { margin: 0 } p::before { content: "• "; font-size: 40pt; line-height: 16pt; vertical-align: bottom }</style></head><body><p>Text</p></body></html>';
  /** 「T」の上端 (ページの上から) */
  async function textTop(style: HtmlDefaults): Promise<number> {
    const g = await glyphs(html, style);
    return g.find((x) => x.text === 'T')!.y;
  }
  it('WeasyPrint は、行の残り (字) を行の上に置き、「•」の分だけ行を下へ伸ばす (layout/inline.py line_box_verticality)', async () => {
    const wp = await textTop('weasyprint');
    const browser = await textTop('browser');
    // Chromium は行を上へ伸ばし、字は 16pt の行の下に寄る。WeasyPrint は 4pt (16pt − 12pt) 上
    expect(browser - wp).toBeCloseTo(4, 0);
  });
});
