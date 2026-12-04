/**
 * 悪い入力 (小さな入力で時間を使い切らせるもの) の時間の試験を 1 か所に集めたもの。
 * 0.5.0 までの読み直し・脆弱性検査で見つけた入力のうち、ほかの試験に時間の確かめが無いものと、まだ直していないものを置く
 * (直したものの多くは、それぞれの試験 (audit*.test.ts・selectorChain・structureQuadratic・htmlLimits など) に時間の上限つきである)。
 *
 * 時間は、機械の速さに揺れないように、絶対の秒ではなく比で縛る (test/timing.ts):
 *  - expectRatio: 悪い入力と、同じ量のふつうの入力 (閉じた要素・飾りの無い規則など) を交互に測り、CPU の時間の比を見る
 *  - expectGrowth: 大きさ n と 4n で測り、比を見る (線形なら 4、2 乗なら 16。上限は 8)
 *
 * まだ直していない入力は it.skip にして置く。直す束は、直したら skip を外し、通ることを確かめる
 * (測った時間を、それぞれのコメントに書く。外したときに上限を超えれば、直しが足りない)。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import * as fontkit from 'fontkit';
import { DOMParser } from '@xmldom/xmldom';
import { DEFAULT_FONTS, typesetFo, typesetHtml } from '../src/index';
import { defaultFontBuffer, ensureFonts, loadCachedFont } from './helpers';
import { cpuMs, expectGrowth, expectRatio, scaled } from './timing';
import { svgTable, withTables } from './colorFontBuilder';
import { emfRle } from './metafileExpansionInputs';
import { colorFontOf, prepareColorFont } from '../src/colorGlyph';
import { svgGlyphReader } from '../src/colorGlyphSvg';
import type { XmlNode } from '../src/svg';
import { withoutMcids } from '../src/pdfImageEmbed';
import { inlineImageHeads } from '../src/pdfxVerify';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
  // 書体の読み込みと JIT を温める (初めの 1 回の手間が、比の片方にだけ入らないように)
  await typesetHtml('<p>温め warm</p>', { loadFont: loadCachedFont });
}, 300_000);

const H = (body: string, css = '') => `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`;
const html = (text: string, o: Record<string, unknown> = {}) => typesetHtml(text, { loadFont: loadCachedFont, ...o });

describe('直した悪い入力', () => {
  // SEC-11・SEC-10 (直した): gzip で縮めた応答 (8MB の空白は 8KB) の @import を並べた数 KB の文書が、件数 × 1 件の上限 (cssBytes 16MB) を
  // 取ってためた (直す前の main で、15MB の CSS の @import 100 件が 3.5GB・67 秒)。取る CSS の長さの合計を importedCssChars で止め、
  // 取って持つ量の合計 (画像・フォントも) を fetchTotalBytes で止める (詳しい試験は test/fetchTotalLimit.test.ts)
  it('gzip で縮めたネットワークの CSS の @import を並べても、CSS の長さの合計の上限までしか取らない', async () => {
    const http = await import('node:http');
    const { gzipSync } = await import('node:zlib');
    const body = gzipSync(Buffer.alloc(8 * 1024 * 1024, 0x20));
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests++;
      res.writeHead(200, { 'content-type': 'text/css', 'content-encoding': 'gzip' });
      res.end(body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const css = Array.from({ length: 100 }, (_, k) => `@import url(${base}/c${k}.css);`).join('');
      await html(H('<p>x</p>', css));
      expect(requests).toBeLessThanOrEqual(8);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 120_000);
  // SEC-23・SEC-26 (直した): ネットワークの CSS・フォントの取得と、図の中の画像の取得には全体の時限が無く、応答しない URL を @import に並べると、
  // 件数 ÷ 8 × 30 秒 (直す前の main で、@import 160 行が 601 秒) かかった。呼び出しの全体の時限 (limits.fetchTotalMs) で止める
  it('応答しない URL の @import を並べても、ネットワークからの取得の全体の時限で止まる', async () => {
    const http = await import('node:http');
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests++;
      // 頭だけを返して、本体を送らない
      res.writeHead(200, { 'content-type': 'text/css' });
      res.flushHeaders();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const css = Array.from({ length: 100 }, (_, k) => `@import url(${base}/slow${k}.css);`).join('');
      const t0 = Date.now();
      const r = await html(H('<p>x</p>', css), { fetchTimeoutMs: 400, limits: { fetchTotalMs: 1000 } });
      // 直す前は 100 ÷ 8 × 0.4 秒 = 5 秒ほど、100 件を取りに行った
      expect(Date.now() - t0).toBeLessThan(4000);
      expect(requests).toBeLessThan(50);
      expect(r.diagnostics.some((d) => d.code === 'limit/reached' && JSON.stringify(d.args ?? {}).includes('fetchTotalMs'))).toBe(true);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 60_000);
  // SEC-04 (直した): pre の中のタブの長い並びが、PDF に書くときの字の並びの元の字を調べ直す手間で、タブの数の 2 乗を超えて伸びた
  // (直す前の main で、タブ 10 万個が 1.7 秒、20 万個が 10 秒、40 万個が 80 秒)
  // D-247 の 3 (直した): SVG の画像の中の image が、自分を綴りの違う参照 (a.svg?1・a.svg#x など) で指すと、どれも別の画像として
  // 初めて置く扱いになり、外の SVG の予算に数えずに 8 段まで組んだ (4 つの綴りで 4 の 8 乗回の解析)。鍵を、? と # を除いた参照にし、
  // 1 つの SVG で組む SVG の画像の数にも上限 (SVG_IMAGE_DOCS) を置いた
  it('自分を綴りの違う参照で指す SVG の画像も、すぐに組み終える', async () => {
    const self = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/>' + ['a.svg?1', 'a.svg?2', 'a.svg#x', './a.svg'].map((h) => `<image href="${h}" width="5" height="5"/>`).join('') + '</svg>';
    const { ms } = await cpuMs(async () => (await typesetHtml('<p><img src="a.svg" style="width:100pt"></p><svg width="100" height="100"><image href="a.svg" width="100" height="100"/></svg>', { loadFont: loadCachedFont, files: [{ name: 'a.svg', data: self }] })).toPdf());
    expect(ms).toBeLessThan(scaled(8000));
  }, 120_000);
  it('pre の中のタブの長い並びの手間は、タブの数にほぼ比例する', async () => {
    await expectGrowth(8, async (n) => (await html(H(`<pre>${'\t'.repeat(n)}</pre>`))).toPdf(), 50_000, { label: 'pre の中のタブ', reps: 2 });
  }, 300_000);
  // SEC-27 (直した): 見出し (h1〜h6) だけを並べた文書は、見出しの既定のスタイル (break-after: avoid) で全体が 1 つのつながりになり、
  // 改ページを決めるたびに、つながりの端から端までを数え直した (並びの末尾を数える関数を、ループの条件で毎回呼んでいた)。
  // 直す前の main で、600 個が 18 秒、1200 個が 2 分あまり。つながりの区間を覚える
  it('見出しだけを並べた文書の手間は、見出しの数にほぼ比例する', async () => {
    const heads = (n: number) => Array.from({ length: n }, (_, k) => `<h${(k % 6) + 1}>見出し${k}</h${(k % 6) + 1}>`).join('');
    await expectGrowth(8, (n) => html(H(heads(n))), 300, { label: '見出しの数' });
  }, 300_000);
  // HTM-204 (直した): 閉じない <li> を並べると、128 段の入れ子の上限で平らにした後も、入れ子の表 (リストも表で組む) の深い段で、
  // ページの残りが無く分けられない段ごとに、行の高さを測る組みをやり直し、中の段を全部組み直した (段の数 × 中身)。
  // 直す前の main で、閉じない <ul><li> × 500 は 1.85 秒、閉じた <li> 500 個の文書は 0.51 秒 (比 3.6。× 4,000 は 11.8 秒)。
  // 組んだセルの箱の木をキャッシュして再利用する直し (Flow.layoutCell) で、0.54 秒と比 2.5 ほど
  it('閉じない <ul><li> を並べた文書も、閉じた同じ数の <li> の文書の数倍で組む (深い入れ子の表)', async () => {
    const n = 500;
    await expectRatio(4, () => html(H('<ul><li>x'.repeat(n))), () => html(H('<ul>' + '<li>x</li>'.repeat(n) + '</ul>')), { label: '閉じない <li>' });
  }, 300_000);

  // HTM-204・LAY-22 (直した): 閉じない <table><tr><td> を並べると、128 段の入れ子の中に表が並び、祖先の段ごとの計測 (中身の幅) と
  // 行の高さを測る組みで、中の表を組み直した (段の数 × 中身)。直す前の main で、× 250 は 4.0 秒、閉じた行 250 個の表は 0.40 秒 (比 10)。
  // × 1,000 は 17.7 秒。直した後は × 250 が 1.4 秒ほど (比 3 ほど)
  it('閉じない <table><tr><td> を並べた文書も、閉じた同じ数の行の表の数倍で組む (深い入れ子の表)', async () => {
    const n = 250;
    await expectRatio(4, () => html(H('<table><tr><td>x'.repeat(n))), () => html(H('<table>' + '<tr><td>x</td></tr>'.repeat(n) + '</table>')), { label: '閉じない <td>' });
  }, 300_000);

  // LAY-22 (直した): <table> を 1 万回開く文書 (70KB) は、128 段の入れ子の中に 1 万個の表が並び、祖先の段ごとに中の表を組み直した
  // (直す前の main で 43 秒)。直した後は 2 秒ほど。2,000 個と 8,000 個で伸び方を見る (段の数は 128 段で変わらない)
  it('<table> を開き続ける文書の手間は、表の数にほぼ比例する (128 段の入れ子の中の表)', async () => {
    await expectGrowth(8, (n) => html(H('<table>'.repeat(n))), 2000, { label: '<table> を開き続ける' });
  }, 300_000);

  // HTM-202 の一部 (直した): 入れ子の表 (リストも表で組む) で、外の段の行をページで分けるたびに、中の段の行を測る組みをやり直し、段 k の表を k 回組んだ。
  // 手間は入れ子の深さ × 中身。直す前 (30aa759 の前) は、<p> 1000 個を入れ子のリストに入れると、深さ 16 で 1.0〜1.3 秒、深さ 64 で 3.0 秒 (比 2.4〜3.0)。
  // 分けると決まる行では、前に測った高さを使って測る組みを省く直しで、深さ 16 と 64 は 0.4〜0.5 秒でほぼ同じ (比 1.1〜1.3)。
  // 前は、入れ子の無い同じ中身との時間の比 (上限 2) で見ていたが、並列で走らせると CPU の取り合いで比が 2.0〜2.2 に揺れて落ちたので、
  // 同じ形の文書の深さの伸び方で見る (CPU の取り合いは両方に掛かる)。ページの残りが無く分けられない深い段の手間 (閉じない <li> を並べたもの) は、上の HTM-204 のもの
  it('入れ子のリストの中の長い中身の手間は、入れ子の深さにほとんどよらない (HTM-202 の一部)', async () => {
    const body = '<p>y</p>'.repeat(1000);
    await expectGrowth(1.8, (d) => html(H('<ul><li>x'.repeat(d) + body)), 16, { label: '入れ子のリストの深さ' });
  }, 300_000);

  // HTM-201 (直した): 後続の兄弟の結合子 (A ~ B) の照合が、規則 × 要素 × 前の兄弟の手間。.cN ~ * の規則 4,500 個と <p> 400 個で 52 秒 (直す前の main。CPU)。
  // 規則 500 個と <p> 400 個で、~ の規則は 6.1 秒、同じ数の隣の兄弟の結合子 (+) の規則は 0.31 秒 (比 20)。
  // 親ごと・左の部分ごとに、初めに合う子の位置を覚える直しで通る (規則 4,500 個と <p> 400 個で 1.4 秒。+ の規則は 1.3 秒)
  it('後続の兄弟の結合子 (~) の規則が多くても、隣の兄弟の結合子 (+) の同じ数の規則の数倍で組む (HTM-201)', async () => {
    const rules = Array.from({ length: 500 }, (_, i) => `.c${i} ~ * { color: red }`).join('\n');
    const body = '<p>x</p>'.repeat(400);
    await expectRatio(3, () => html(H(body, rules)), () => html(H(body, rules.replaceAll(' ~ ', ' + '))), { label: '.cN ~ * の規則 500 個' });
  }, 300_000);

  // OUT-89 (直した): PNG の画素化で、グラデーションの止まり点を 1 画素ごとに先頭から探していたので、1 画素の手間が止まり点の数に比例した。
  // 直す前の main で、周期 0.02px の箱 40 個は 2.7 秒、周期 20px の同じ箱は 0.33 秒 (比 8)。周期 0.005px の箱 10 個は比 11。止まり点を二分で探す直しで通る
  it('止まり点の多い繰り返しのグラデーションも、止まり点の少ないものの数倍で PNG にする (OUT-89)', async () => {
    const page = (period: number) =>
      html(H('<div class=g></div>'.repeat(10), `.g { height: 20px; background: repeating-linear-gradient(90deg, red 0, blue ${period}px, red ${2 * period}px) }`));
    const [fine, coarse] = await Promise.all([page(0.005), page(20)]);
    await expectRatio(3, () => fine.renderPageToPng(0, { dpi: 96 }), () => coarse.renderPageToPng(0, { dpi: 96 }), { label: '周期 0.005px のグラデーション' });
  }, 300_000);

  it('<col span> と colspan の大きな表は、上限 (1000) で抑え、1 セルの表の数倍で組む', async () => {
    // 前は <col span="4000000"> で列を 400 万作り、<td colspan="100000"> で組版が 7.4 秒
    await expectRatio(4, () => html(H('<table><col span="4000000"><tr><td colspan="100000">a</td></tr></table>')), () => html(H('<table><tr><td>a</td></tr></table>')), { label: '大きな span' });
  }, 120_000);

  it('深い入れ子 (div 1600 段と span 1600 段) は、上限で平らにし、同じ数の並んだ要素の数倍で組む', async () => {
    // 前は div 800 段・span 1200 段でスタックを使い切った (入れ子の上限 128 段の外は平らに読む)
    const d = 1600;
    await expectRatio(
      4,
      () => html(H('<div>'.repeat(d) + 'x' + '</div>'.repeat(d) + '<span>'.repeat(d) + 'y' + '</span>'.repeat(d))),
      () => html(H('<div>x</div>'.repeat(d) + '<span>y</span>'.repeat(d))),
      { label: '深い入れ子' },
    );
  }, 120_000);

  it('入れ子の深い calc() (4000 段) は、深い所へ入らずに読み、calc の無い文書の数倍で組む', async () => {
    // 前は段ごとに再帰して、スタックがあふれた (48KB で 9 秒の後に例外)
    const d = 4000;
    await expectRatio(3, () => html(H('<p class=c>x</p>', `.c { filter: blur(${'calc('.repeat(d)}1px + 10%${')'.repeat(d)}) }`)), () => html(H('<p class=c>x</p>', '.c { filter: blur(1px) }')), {
      label: '深い calc()',
    });
  }, 120_000);

  it('自分を 5 回 @import する CSS は、循環を切り、@import の無い文書の数倍で組む', async () => {
    // 前は展開が指数的に膨らみ、ヒープを使い切った
    const files = [{ name: 'a.css', data: '@import "a.css";'.repeat(5) + 'p { color: red }' }];
    const r = await html(H('<p>x</p>', '@import "a.css";'), { files });
    expect(r.pageCount).toBe(1);
    await expectRatio(3, () => html(H('<p>x</p>', '@import "a.css";'), { files }), () => html(H('<p>x</p>', 'p { color: red }')), { label: '自分を @import する CSS' });
  }, 120_000);

  it('::footnote-call の前の選択子の、後続の兄弟の結合子の長い並びも、すぐに照合する', async () => {
    // 前は css-select の総当たりで、兄弟 60 個 (742 バイト) で 137 秒
    const sel = '.nope' + ' ~ div'.repeat(30);
    const doc = (css: string) => H('<div>x</div>'.repeat(60) + '<p>本文<span class=f>注</span></p>', css);
    await expectRatio(3, () => html(doc(`.f { float: footnote } ${sel} .f::footnote-call { content: "*" }`)), () => html(doc('.f { float: footnote } .f::footnote-call { content: "*" }')), {
      label: '::footnote-call の兄弟の並び',
    });
  }, 120_000);

  // SVG-30 (直した): SVG の text の字を、PDF の文字として描くのに、字の輪郭の線分も作って捨てていた (和字 9.6 万字の 1 つの text で 17.5 秒・RSS 5.1GB)。
  // PDF の文字として描ける字は、輪郭を要るときだけ作る直しで 2.8 秒・341MB。同じ字を本文の段落に置いた文書と比べる
  it('多数の字の SVG の text も、同じ字の段落の数倍で PDF にする (字の輪郭を作らない)', async () => {
    const n = 6000;
    const text = '漢字の多い文書を組む試し'.repeat(n / 12);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><text x="0" y="20" font-size="2">${text}</text></svg>`;
    await expectRatio(1.5, async () => (await html(H(svg))).toPdf(), async () => (await html(H(`<p>${text}</p>`))).toPdf(), { label: 'SVG の text の字' });
  }, 300_000);

  // IMG-33 (直した): 縦書きの SVG の text の字は、横書きの直し (SVG-30) の後も、字ごとに輪郭を作り、縦書き用の字形があるかを字ごとに 2 度組んで調べていた
  // (和字 9.6 万字を 40 本の縦書きの text に置いた SVG で 45.5 秒・RSS 4.7GB。同じ字の横書きは 1.2 秒・244MB)。縦書きの字も PDF の文字として描き
  // (縦書き用の字形は、字の並びに vert の機能を付けて引く)、縦書き用の字形の有無を書体と字ごとに覚える直しで 2.5 秒・525MB。同じ字の横書きの text と比べる
  it('多数の字の縦書きの SVG の text も、同じ字の横書きの text の数倍で PDF にする (字の輪郭を作らない)', async () => {
    // 6,000 字で、直す前は比 26、直した後は 2.3
    const n = 6000;
    const text = 'あいうえお漢字の多い文書を組む試し'.repeat(n / 17);
    const svg = (wm: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><text x="300" y="0" font-size="2" writing-mode="${wm}">${text}</text></svg>`;
    await expectRatio(4, async () => (await html(H(svg('tb')))).toPdf(), async () => (await html(H(svg('lr')))).toPdf(), { label: '縦書きの SVG の text の字' });
  }, 300_000);

  // FO-32 (直した): 数式の字を 1 字ずつ輪郭の path にして SVG に書き、data: の URI で往復させていた (4 万桁の mn で 7.2 秒・995MB・PDF 5.5MB)。
  // 数式の書体の字そのものの字形は SVG の文字にし、PDF の文字として描く直しで 3.1 秒・363MB・92KB。同じ数字の段落と比べる
  it('長い数の数式も、同じ数字の段落の数倍で PDF にする (字を輪郭にしない)', async () => {
    const digits = '1234567890'.repeat(400);
    await expectRatio(4, async () => (await html(H(`<p><math><mn>${digits}</mn></math></p>`))).toPdf(), async () => (await html(H(`<p>${digits}</p>`))).toPdf(), { label: '数式の数字' });
  }, 300_000);

  // IMG-48 の一部 (直した): CCITT の G4 の白紙 (10000 × 10000。1,375 バイト) を、1 ビットの画素を RGBA (400MB) にして PNG に書き、PDF で読み直していた
  // (3.9 秒・RSS 1.6GB)。1 ビットの灰色の PNG に直接書く直しで 1.3 秒・252MB。同じ大きさの白い 1 ビットの PNG と比べる
  it('CCITT の白紙の TIFF も、同じ大きさの白い 1 ビットの PNG の数倍で PDF にする', async () => {
    const side = 4000;
    const tif = blankG4(side, side);
    const png = whitePng1(side, side);
    await expectRatio(3, async () => (await html(H('<img src="a.tif" style="width:10cm">'), { files: [{ name: 'a.tif', data: tif }] })).toPdf(), async () => (await html(H('<img src="a.png" style="width:10cm">'), { files: [{ name: 'a.png', data: png }] })).toPdf(), { label: 'CCITT の白紙' });
  }, 300_000);

  // IMG-48 (直した): メタファイル (WMF・EMF)・CGM の中の画素の画像を、PNG の base64 にして SVG の文に入れていた (3000 × 3000 の RLE8 の DIB
  // (9KB) で SVG の文が 48MB、2.3 秒・RSS の山 +258MB)。中の画像を別の画像として持ち、名前で参照する直しで、SVG の文は 260 バイト、0.8 秒・+160MB。
  // 同じ大きさの白い 1 ビットの PNG と比べる (2000 × 2000 で、直す前は比 9.3、直した後は 3.0)
  it('大きな画素の画像を描く EMF も、同じ大きさの PNG の数倍で PDF にする (画素を SVG の文にしない)', async () => {
    const side = 2000;
    const emf = emfRle(side, side, 4096);
    const png = whitePng1(side, side);
    await expectRatio(4, async () => (await html(H('<img src="a.emf" style="width:10cm">'), { files: [{ name: 'a.emf', data: emf }] })).toPdf(), async () => (await html(H('<img src="a.png" style="width:10cm">'), { files: [{ name: 'a.png', data: png }] })).toPdf(), { label: 'EMF の大きな DIB' });
  }, 300_000);

  // IMG-33 (直した): draw.io の html=0 の 5 万行のラベル (49KB) は 7.6 秒。本体が 1 字ずつ書体で組み直していた (fontkit の組みの下ごしらえ)。
  // 書体と字ごとに組みを覚える直しと、輪郭を作らない直しで 3.3 秒。同じ行を pre で置いた文書と比べる
  it('draw.io の行の多いラベルも、同じ行の pre の数倍で PDF にする', async () => {
    const n = 1000;
    const lines = Array.from({ length: n }, (_, i) => `line ${i}`);
    const drawio = new TextEncoder().encode(`<mxfile><diagram id="d" name="p"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="${lines.join('&#xa;')}" style="text;html=0;whiteSpace=nowrap;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="100" height="100" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>`);
    await expectRatio(1.5, async () => (await html(H('<img src="a.drawio" style="width:10cm">'), { files: [{ name: 'a.drawio', data: drawio }] })).toPdf(), async () => (await html(H(`<pre>${lines.join('\n')}</pre>`))).toPdf(), { label: 'draw.io のラベルの行' });
  }, 300_000);

  // OUT-32 (直した): 字形の多い SVG の表の文書を、字形ごとに文書の全体を解析していた (字形の数 × 文書の長さ)。字形ごとに、ほかの字形の要素を除いた
  // 短い文書を解析する直しで、字形ごとに別の文書に入れた書体と同じほどの手間になる
  it('字形の多い SVG の表の文書も、字形ごとの文書に分けた書体の数倍で、字形を全部読む', async () => {
    const tinos = await defaultFontBuffer('Tinos-Regular.ttf');
    const reader = svgGlyphReader((t: string) => new DOMParser().parseFromString(t, 'image/svg+xml') as unknown as XmlNode);
    const n = 300;
    const glyph = (i: number) => `<g id="glyph${i}"><path d="M0 -10 L${10 + (i % 7)} -10 L10 0 Z" fill="#c00"/><circle cx="5" cy="-5" r="${2 + (i % 3)}" fill="#00c"/></g>`;
    const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
    const run = (docs: Parameters<typeof svgTable>[0]) => () => {
      const buffer = withTables(tinos, { 'SVG ': svgTable(docs) });
      const fk = fontkit.create(new Uint8Array(buffer));
      prepareColorFont(fk);
      const cf = colorFontOf({ fk, buffer })!;
      cf.svgReader = reader;
      for (let g = 1; g <= n; g++) expect(cf.glyph(g)).toBeDefined();
    };
    const ids = Array.from({ length: n }, (_, i) => i + 1);
    await expectRatio(3, run([{ start: 1, end: n, doc: svg(ids.map(glyph).join('')) }]), run(ids.map((i) => ({ start: i, end: i, doc: svg(glyph(i)) }))), { label: 'SVG の表の字形' });
  }, 300_000);

  it('閉じた <li> を並べた文書の手間は、<li> の数に比例する', async () => {
    // 閉じない <li> の形 (上の HTM-204 のもの) と比べる元。1 万個で 2.5 秒ほど
    await expectGrowth(8, (n) => html(H('<ul>' + '<li>x</li>'.repeat(n) + '</ul>')), 500, { label: '<li> の並び' });
  }, 120_000);
  // CSS-27 (直した形の種): 行内要素の境目をまたぐ字の単位・前後の単位の文脈 (inlineFlatten.ts の contextPass)。要素の先頭の結合文字は、
  // 前の要素の字とまとめて組み直す。要素の数だけ組み直しても、同じ字を 1 つの要素に書いた文書の数倍に収まる
  it('要素ごとに結合文字を分けた文書 (e<span>&#x301;</span> の並び) も、合成済みの字の文書の数倍で組む', async () => {
    const n = 2000;
    await expectRatio(4, () => html(H(`<p>${'e<span>&#x301;</span>'.repeat(n)}</p>`)), () => html(H(`<p>${'<span>é</span>'.repeat(n)}</p>`)), { label: '要素の先頭の結合文字' });
  }, 300_000);
  // CSS-27 (直した形の種): 点線の丸を補う並び (独立の母音字 + 母音記号) と、文脈で組む用字の字の並び (書体の無い字。豆腐の書体で組む)
  it('点線の丸を補う並びと、文脈で組む用字の書体の無い字の並びも、ふつうの字の文書の数倍で組む', async () => {
    const n = 3000;
    await expectRatio(4, () => html(H(`<p lang="hi">${'अा'.repeat(n)} ${'মনোভাব '.repeat(n / 6)}</p>`)), () => html(H(`<p lang="hi">${'ab'.repeat(n)} ${'abcdefg '.repeat(n / 6)}</p>`)), { label: '点線の丸・文脈の字' });
  }, 300_000);
  // NC-30 (直した形の種): 熟語ルビ (ruby-merge: auto) の、親文字の多い熟語 (JLREQ 付録 F の置き方。空きの量を 2 分探しで決める)
  it('親文字の多い熟語ルビも、親文字ごとのルビ (separate) の数倍で組む', async () => {
    const pairs = '漢<rt>かんかんかん</rt>'.repeat(400);
    await expectRatio(3, () => html(H(`<p><ruby style="ruby-merge: auto">${pairs}</ruby></p>`)), () => html(H(`<p><ruby>${pairs}</ruby></p>`)), { label: '熟語ルビ' });
  }, 300_000);
  // HTM-180 (直した形の種): ページをまたぐ段組の中の、ページ (外の段) をまたぐ段組 (段組の入れ子の深さ 2)。中の段組は、外の段組の続く段の高さで
  // 組むので、外の段組の釣り合わせの試し組みのたびに組み直す (design/nested-multicol.md)。段落 300 個で、入れ子の無い段組の 0.6〜1 秒に対して、
  // 罫線・padding の無いもので 4 秒、あるもので 5 秒ほど (比 5〜7)。深さの上限で抑えるので、深さとともに 2 乗では増えない。
  // 前は、入れ子の無い段組との時間の比 (上限 12) で見ていたが、比が前 (直した後の main) でも 10.9〜12.6 に揺れて、ci:local で落ちたので、
  // 同じ形の文書の、段落の数の伸び方で見る (HTM-202 と同じ形。CPU の取り合いは両方に掛かる)
  it('ページをまたぐ段組の中の段組 (深さ 2) の手間は、段落の数にほぼ比例する (HTM-180)', async () => {
    for (const css of ['.m { columns: 2 } p { margin: 0 }', '.m { columns: 2; padding: 4px 0; border-top: 1px solid } p { margin: 0 }']) {
      await expectGrowth(8, (n) => html(H(`<div class="m"><div class="m">${'<p>multi column text</p>'.repeat(n)}</div></div>`, css)), 150, { label: '段組の入れ子の段落の数' });
    }
  }, 600_000);
  // 段組と絶対配置の入れ子 (D-167 で直した): 位置を指定しない段組の中の、外を基準にする絶対配置の箱を、段の釣り合わせの試し組みのたびに組むと、
  // 入れ子の段ごとに組む流れが約 20 倍になった (段 16 で 53,347 → 直した後 143)。試し組みでも集めて捨てる直しで、手間は深さにほぼ比例する
  it('絶対配置の箱と段組を入れ子にした文書の手間は、入れ子の深さにほぼ比例する', async () => {
    const lvl = '<div style="position:absolute"><div style="column-count:2">';
    await expectGrowth(8, (d) => html(H(`<div style="position:relative">${lvl.repeat(d)}x${'</div></div>'.repeat(d)}</div>`)), 2, { label: '絶対配置と段組の入れ子の深さ' });
  }, 300_000);
  // NF-35 (直した形の種): keep の強さの比べ方。同じ整数の強さの keep-with-next の長い並び (新しいページにも入らない) は、緩める状態を二分で探す
  // (1 つずつ緩めると、並びの長さの 2 乗の試し組みになる。直す途中の形で 300 個が 30 秒)。always の並びの数倍で組む
  it('同じ整数の強さの keep-with-next の長い並びも、always の並びの数倍で組む (NF-35)', async () => {
    const fo = (v: string) =>
      `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="200pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${Array.from({ length: 300 }, (_, k) => `<fo:block keep-with-next="${v}">B${k}</fo:block>`).join('')}<fo:block>END</fo:block></fo:flow></fo:page-sequence></fo:root>`;
    await expectRatio(3, () => typesetFo(fo('1'), { loadFont: loadCachedFont }), () => typesetFo(fo('always'), { loadFont: loadCachedFont }), { label: '整数の強さの並び' });
  }, 300_000);
  // NF-35 (直した形の種): 表の行の keep の強さ。整数の強さでつながった長い行の並び (何ページにもわたる) は、ページごとに切る所を選ぶ
  // (並びの中の切れ目を、ページに入る範囲で 1 度ずつ見る)。強さの無い always の並び (前のとおり、ページの 9 割で切る) の数倍で組む
  it('整数の強さでつながった表の行の長い並びも、always の並びの数倍で組む (NF-35)', async () => {
    const fo = (v: (k: number) => string) =>
      `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="200pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:table width="100%"><fo:table-body>${Array.from({ length: 1500 }, (_, k) => `<fo:table-row keep-with-next="${v(k)}"><fo:table-cell><fo:block>R${k}</fo:block></fo:table-cell></fo:table-row>`).join('')}</fo:table-body></fo:table></fo:flow></fo:page-sequence></fo:root>`;
    await expectRatio(3, () => typesetFo(fo((k) => String((k * 7) % 5 + 1)), { loadFont: loadCachedFont }), () => typesetFo(fo(() => 'always'), { loadFont: loadCachedFont }), { label: '整数の強さの行の並び' });
  }, 300_000);
  // NF-35・S-08 (直した形の種): 整数の強さの keep で、見出しと表が交互につながった長い並び (文書の全体が 1 つの並び)。ブロックの並びの
  // 切れ目 (relaxedEnd) を、並びの途中の子ごとに先頭からたどり直し、試し組みが並びの終わりまで組んでいた (0.9.0 の束 K4 の main で 300 組が
  // 18.6 秒、つながりの無い同じ文書は 0.68 秒)。切れ目を覚え、試し組みを先頭の次のページを開いた所で打ち切る。表の前後のつながりも
  // (表ごとに、後ろのブロックの最初の行までの高さを試し組みで測る)、つながりの無い同じ文書の数倍で組む
  it('前後のブロックとつながる表の多い文書も、つながりの無い同じ文書の数倍で組む', async () => {
    const fo = (keep: boolean) =>
      `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="200pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${Array.from({ length: 300 }, (_, t) => `<fo:block${keep ? ` keep-with-next="${(t % 4) + 1}"` : ''}>H${t}</fo:block><fo:table width="100%"${keep ? ' keep-with-next="3"' : ''}><fo:table-body>${Array.from({ length: (t % 7) + 2 }, (_, k) => `<fo:table-row${keep && k % 2 ? ' keep-with-next="2"' : ''}><fo:table-cell><fo:block>R${t}-${k}</fo:block></fo:table-cell></fo:table-row>`).join('')}</fo:table-body></fo:table>`).join('')}<fo:block>END</fo:block></fo:flow></fo:page-sequence></fo:root>`;
    await expectRatio(3, () => typesetFo(fo(true), { loadFont: loadCachedFont }), () => typesetFo(fo(false), { loadFont: loadCachedFont }), { label: '前後とつながる表' });
  }, 300_000);
  // SEC-45 (直した): 行の中で見つけた絶対配置の箱 (top・left が auto で、static position に置くもの) の目印の箱を、箱ごとに、基準の箱の断片の木
  // (ページを基準にする箱は、置いた行ごとに、まだ置いていない箱ごとに行の木) の頭からたどって探し、箱の数の 2 乗の手間がかかった
  // (直す前の main で、position: relative の div の中に <p>…<span style="position:absolute">a</span></p> を 1 万個並べた 0.5MB の文書が 154 秒)。
  // 断片の木 (行の木) を 1 度だけたどって、目印をまとめて探す
  it('行の中で見つけた絶対配置の箱の多い文書の手間は、箱の数にほぼ比例する (基準の箱の中)', async () => {
    const doc = (n: number) => H('<div style="position:relative">' + Array.from({ length: n }, (_, k) => `<p>p${k}<span style="position:absolute">a</span></p>`).join('') + '</div>');
    await expectGrowth(8, (n) => html(doc(n)), 1000, { label: '基準の箱の中の絶対配置の箱', reps: 2 });
  }, 300_000);
  it('行の中で見つけた絶対配置の箱の多い文書の手間は、箱の数にほぼ比例する (ページを基準にする箱)', async () => {
    const doc = (n: number) => H('<p>' + Array.from({ length: n }, (_, k) => `w${k} <span style="position:absolute">a</span>`).join(' ') + '</p>');
    await expectGrowth(8, (n) => html(doc(n)), 1000, { label: 'ページを基準にする絶対配置の箱', reps: 2 });
  }, 300_000);
  // HTM-180 (まだ直していない): 罫線・padding のある段組の深い入れ子 (段組の入れ子の深さ 3 以上のものは 1 つの箱に組む)。中身の多い 1 つの箱の段組を、外の段組の
  // 釣り合わせのたびに釣り合わせ直す。深さ 8 の入れ子の中の段落 300 個は、入れ子の無い段組の 40 倍ほど (0.9.0 の束 K3 の前の main で 16.7 秒と 0.42 秒。
  // 後で 33.8 秒と 0.50 秒)。深い段は、組む回数の上限 (段組の入れ子 4 段) で 1 段に組む
  it.skip('罫線・padding のある段組の深い入れ子も、入れ子の無い段組の数倍で組む', async () => {
    const body = '<p>multi column text</p>'.repeat(300);
    const css = '.m { columns: 2; padding: 4px 0; border-top: 1px solid } p { margin: 0 }';
    await expectRatio(6, () => html(H('<div class="m">'.repeat(8) + body + '</div>'.repeat(8), css)), () => html(H(`<div class="m">${body}</div>`, css)), { label: '段組の深い入れ子' });
  }, 300_000);
});

describe('字の影・下線の抜き・フォントの機能・名前空間の悪い入力 (0.9.0 の束 S1)', () => {
  const words = '<p>' + 'word '.repeat(400) + '</p>';
  // 直す前 (Form XObject を使わずに、ずらした字の輪郭を 24 回書いた) は、ぼかしの影の 400 語の段落の PDF が 3.7 秒・12.7MB
  // (影の無い段落は 0.06 秒)。図形を 1 つの Form XObject に書いて置き直す直しで 0.2 秒ほど・0.54MB
  it('ぼかしの影の段落も、ぼかしの無い影の段落の数倍で PDF にする (影の形を 1 度だけ書く)', async () => {
    const [blur, flat] = await Promise.all([html(H(words, 'p { text-shadow: 1px 1px 3px red }')), html(H(words, 'p { text-shadow: 1px 1px red }'))]);
    await expectRatio(4, () => blur.toPdf(), () => flat.toPdf(), { label: 'ぼかしの影の PDF' });
  }, 300_000);
  // 直す前は、ぼかしの幅 10 万 px の影の PNG で、広げた板 (数十億画素) を確保して記憶を使い切り、幅 200px の影も、行ごとにページの大きさの板を
  // 細かい画素のままぼかして 3.4 秒 (影の無い段落は 0.2 秒)。板の大きさの上限と、粗い板でぼかす直しで、0.4 秒ほど
  it('ぼかしの幅の大きな影・ずらしの大きな影も、ぼかしの無い影の数倍で PNG にする (記憶を使い切らない)', async () => {
    const flat = await html(H(words, 'p { text-shadow: 1px 1px red }'));
    for (const sh of ['100000px 100000px 100000px red, -5px -5px 99999px blue', '2px 2px 200px red']) {
      const r = await html(H(words, `p { text-shadow: ${sh} }`));
      await expectRatio(4, () => r.renderPageToPng(0, { dpi: 96 }), () => flat.renderPageToPng(0, { dpi: 96 }), { label: `影 ${sh} の PNG` });
    }
  }, 300_000);
  // 直す前は、下線を抜く切り抜きの外の矩形を線の長さほど上下に広げていて、PNG の切り抜きの板が行ごとにページの大きさになった
  // (3,000 語の下線の PNG が 1.9 秒、抜かないものは 0.2 秒)。字の輪郭も字ごとに作り直した (PDF は 0.45 秒と 0.06 秒)
  it('下線を抜く (text-decoration-skip-ink: all) 長い文も、抜かない文の数倍で PNG・PDF にする', async () => {
    const doc = (si: string) => html(H(`<p style="text-decoration:underline;text-decoration-skip-ink:${si}">` + 'gypq '.repeat(3000) + '</p>'));
    const [all, none] = await Promise.all([doc('all'), doc('none')]);
    await expectRatio(4, () => all.renderPageToPng(0, { dpi: 96 }), () => none.renderPageToPng(0, { dpi: 96 }), { label: '下線を抜く PNG' });
    // PDF は、抜いた区間ごとに切り抜きの矩形を書くので、抜かない文の 4〜5 倍ほど
    await expectRatio(6, () => all.toPdf(), () => none.toPdf(), { label: '下線を抜く PDF' });
  }, 300_000);
  it('@font-feature-values の多い規則・深い入れ子も、同じ数のふつうの規則の数倍で組む', async () => {
    const n = 5000;
    const ffv = '@font-feature-values Foo { ' + Array.from({ length: n }, (_, k) => `@styleset { s${k}: ${(k % 20) + 1} 2 3 }`).join(' ') + ' }';
    const plain = Array.from({ length: n }, (_, k) => `.c${k} { color: red }`).join(' ');
    await expectRatio(4, () => html(H('<p style="font-family:Foo;font-variant-alternates:styleset(s1,s2)">x</p>', ffv)), () => html(H('<p>x</p>', plain)), { label: '多い @font-feature-values' });
    await expectRatio(4, () => html(H('<p>x</p>', '@font-feature-values A { '.repeat(3000) + '}'.repeat(3000))), () => html(H('<p>x</p>', plain)), { label: '深い @font-feature-values' });
  }, 300_000);
  it('極端な font-size-adjust も、指定の無い文書の数倍で組む', async () => {
    for (const v of ['1000000', '0.000001']) await expectRatio(4, () => html(H(words, `p { font-size-adjust: ${v} }`)), () => html(H(words)), { label: `font-size-adjust: ${v}` });
  }, 300_000);
  // 直す前は、@namespace ごとに接頭辞の表を写していたので、宣言の数の 2 乗の手間 (2 万個で 21 秒)。1 つの表に足していく直しで 0.2 秒ほど
  it('@namespace の多いシートも、同じ数のふつうの規則の数倍で組む', async () => {
    const n = 20000;
    await expectRatio(
      4,
      () => html(H('<p>x</p>', Array.from({ length: n }, (_, k) => `@namespace p${k} url(u${k});`).join(' ') + ' p|a { color: red }')),
      () => html(H('<p>x</p>', Array.from({ length: n }, (_, k) => `.c${k} { color: red }`).join(' '))),
      { label: '多い @namespace' },
    );
  }, 300_000);
});

describe('回り込みの形・配置・はみ出しの悪い入力 (0.9.0 の束 S2)', () => {
  const TEXT = '<p style="text-align:left">' + 'lorem ipsum dolor sit amet '.repeat(200) + '</p>';
  // 点の多い polygon() の shape-outside: 辺を帯に割り付ける手間は、上限 (shapeOutside.ts の SHAPE_WORK) を超えると帯を太くするので、点の数にほぼ比例する
  it('点の多い polygon() の回り込みの形の手間は、点の数にほぼ比例する', async () => {
    const poly = (n: number) => Array.from({ length: n }, (_, k) => `${k % 2 ? 0 : 100}% ${((k / n) * 100).toFixed(4)}%`).join(',');
    await expectGrowth(8, (n) => html(H(`<div style="float:left;width:200px;height:600px;shape-outside:polygon(${poly(n)})"></div>${TEXT}`)), 5000, { label: '点の多い polygon()' });
  }, 300_000);
  // 大きな画像の shape-image-threshold: 画像を 1 度だけ画素に戻し (画像ごとに覚える)、画素の行ごとの範囲を 1 度だけ作る。手間は画素の数にほぼ比例する
  it('大きな画像の回り込みの形の手間は、画像の画素の数にほぼ比例する', async () => {
    const url = (n: number) => `data:image/png;base64,${Buffer.from(alphaPng(n, n)).toString('base64')}`;
    await expectGrowth(8, (n) => html(H(`<div style="float:left;width:300px;height:300px;shape-outside:url(${url(Math.round(Math.sqrt(n)))});shape-image-threshold:0.3"></div>${TEXT}`)), 400 * 400, { label: '大きな画像の形' });
  }, 300_000);
  // 回り込みの形の float の多い文書: float ごとの帯の表は、形の高さの帯の数 (上限 SHAPE_MAX_ROWS) までなので、float の数に比例する
  it('回り込みの形の float の多い文書の手間は、float の数にほぼ比例する', async () => {
    const one = '<div style="float:left;width:40px;height:40px;shape-outside:circle(50%);shape-margin:5px"></div><p>x y z w</p>';
    await expectGrowth(8, (n) => html(H(one.repeat(n))), 200, { label: '形の float の数' });
  }, 300_000);
  // とても大きな shape-margin: 広げる手間は、帯を太くして上限 (SHAPE_WORK) の内に収める
  it('とても大きな shape-margin も、shape-margin の無い形の数倍で組む', async () => {
    const f = (m: string) => html(H(`<div style="float:left;width:300px;height:2000px;shape-outside:circle(10%);shape-margin:${m}"></div>${TEXT}`));
    await expectRatio(4, () => f('100000px'), () => f('0'), { label: '大きな shape-margin' });
  }, 300_000);
  // 深く入れ子にした subgrid: subgrid ごとに中の項目を 1 度だけ置き、親の grid の項目にする。入れ子の項目は同じ領域に重なるので、重ねる層の数も
  // 深さに比例する
  it('深く入れ子にした subgrid の手間は、深さにほぼ比例する', async () => {
    const lvl = '<div style="display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;grid-column:1 / -1;grid-row:1 / -1;padding:1px">';
    await expectGrowth(8, (d) => html(H(`<div style="display:grid;grid-template-columns:50px 1fr;grid-template-rows:auto auto">${lvl.repeat(d)}<div>x</div><div>y</div>${'</div>'.repeat(d)}</div>`)), 60, { label: '入れ子の subgrid の深さ' });
  }, 300_000);
  // とても大きな透視の箱: 1 つの箱の画像は 1,600 万ピクセルまで (超えるときは解像度を下げて警告する)。描く手間はその画素の数で止まる
  it('とても大きな透視の箱は、解像度を下げて 1 つの箱の上限の内で描き、警告を出す', async () => {
    const r = await html(H('<div style="perspective:800px"><div style="width:6000px;height:6000px;transform:rotateY(20deg);background:linear-gradient(red, blue)">x</div></div>', '@page { size: 5000px 6100px; margin: 0 } body { margin: 0 }'));
    const t0 = Date.now();
    await r.toPdf();
    expect(Date.now() - t0).toBeLessThan(60_000);
    const d = r.diagnostics.find((x) => x.code === 'image/perspective-resolution');
    expect(d?.args?.dpi).toBeLessThan(300);
  }, 300_000);
  // 視点の後ろにかかる透視 (箱の一部が w ≦ 0 に写る): 写る先の矩形は元の範囲の数倍までに抑え、後ろの所は描かない
  it('視点の後ろにかかる透視の箱も、限りのある大きさの画像で描く', async () => {
    const r = await html(H('<div style="perspective:20px"><div style="width:400px;height:300px;transform:rotateY(80deg);background:#c00">x</div></div>'));
    const t0 = Date.now();
    await r.toPdf();
    expect(Date.now() - t0).toBeLessThan(30_000);
  }, 300_000);
  // 透視の箱の多いページ: 1 ページで画像にする画素の合計 (limits.perspectivePagePixels) を超えた箱は、2D の変換で近似する。手間は箱の数にほぼ比例する
  it('透視の箱の多い文書の手間は、箱の数にほぼ比例する', async () => {
    const one = '<div style="perspective:200px;margin:2px"><div style="height:20px;transform:rotateX(30deg);background:#36c">a</div></div>';
    await expectGrowth(8, async (n) => (await html(H(one.repeat(n)))).toPdf(), 100, { label: '透視の箱の数' });
  }, 300_000);
  // 交わる面の多い 3D の文脈: BSP 木で切った面は、面の数の 16 倍 (limits.sceneSplits) までに抑え、超えたら切らずに奥行きの順に戻す。
  // 手間は面の数にほぼ比例する
  it('交わる面の多い 3D の文脈の手間は、面の数にほぼ比例する', async () => {
    const face = (k: number) => `<div style="position:absolute;inset:0;background:#36c;transform:rotateY(${(k * 37) % 180}deg) rotateX(${(k * 23) % 90}deg)"></div>`;
    await expectGrowth(8, async (n) => (await html(H(`<div style="perspective:500px"><div style="position:relative;width:150px;height:150px;transform-style:preserve-3d">${Array.from({ length: n }, (_, k) => face(k)).join('')}</div></div>`))).toPdf(), 40, { label: '交わる面の数' });
  }, 300_000);
  // 自分の行の多い subgrid (列だけの subgrid の、subgrid でない軸の行): 親の配置の後に 1 度だけ組み直すので、手間は項目の数にほぼ比例する
  it('自分の行の多い subgrid の手間は、項目の数にほぼ比例する', async () => {
    await expectGrowth(8, (n) => html(H(`<div style="display:grid;grid-template-columns:1fr 1fr"><div style="display:grid;grid-column:1 / 3;grid-template-columns:subgrid;grid-template-rows:repeat(${n / 2}, auto)">${'<div>x</div>'.repeat(n)}</div></div>`)), 100, { label: '自分の行の項目の数' });
  }, 300_000);
  // 自分の列の多い subgrid (行だけの subgrid の、subgrid でない軸の列): 自分の列を組と幅ごとに 1 度だけ決めるので、手間は項目の数にほぼ比例する
  it('自分の列の多い subgrid の手間は、項目の数にほぼ比例する', async () => {
    await expectGrowth(8, (n) => html(H(`<div style="display:grid;grid-template-rows:auto auto"><div style="display:grid;grid-row:span 2;grid-template-rows:subgrid;grid-template-columns:repeat(${n / 2}, auto)">${'<div>x</div>'.repeat(n)}</div></div>`)), 100, { label: '自分の列の項目の数' });
  }, 300_000);
  // 面の多い 3D の文脈 (transform-style: preserve-3d): 面を合成して奥行きの順に並べる手間は、面の数にほぼ比例する (並べ替えは n log n)
  it('面の多い 3D の文脈の手間は、面の数にほぼ比例する', async () => {
    const face = (k: number) => `<div style="position:absolute;left:${k % 50}px;top:${k % 37}px;width:40px;height:20px;background:#36c;transform:translateZ(${(k * 7) % 61}px) rotateX(${k % 30}deg);backface-visibility:hidden"></div>`;
    await expectGrowth(8, async (n) => (await html(H(`<div style="position:relative;width:200px;height:100px;transform-style:preserve-3d;transform:rotateY(10deg)">${Array.from({ length: n }, (_, k) => face(k)).join('')}</div>`))).toPdf(), 100, { label: '3D の文脈の面の数' });
  }, 300_000);
  // 項目の多い subgrid: 中の項目を置く手間は、項目の数にほぼ比例する
  it('項目の多い subgrid の手間は、項目の数にほぼ比例する', async () => {
    await expectGrowth(8, (n) => html(H(`<div style="display:grid;grid-template-columns:repeat(4, 1fr)"><div style="display:grid;grid-column:1 / -1;grid-row:span ${n / 4};grid-template-columns:subgrid;grid-template-rows:subgrid">${'<div>x</div>'.repeat(n)}</div></div>`)), 400, { label: 'subgrid の項目の数' });
  }, 300_000);
});

/** n × n の、斜めに薄くなる不透明度の黒の PNG (色の種類 6) */
function alphaPng(w: number, h: number): Uint8Array {
  const stride = w * 4 + 1;
  const raw = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * stride + 1 + x * 4 + 3] = Math.max(0, 255 - Math.round((255 * (x + y)) / (w + h)));
  return pngOf(w, h, 6, 8, raw);
}

/** 白紙の CCITT G4 の TIFF (行ごとに V0 の 1 ビット。side は 8 の倍数) */
function blankG4(w: number, h: number): Uint8Array {
  const data = new Uint8Array(h / 8 + 3).fill(0xff);
  data.fill(0, h / 8);
  const entries: Array<[number, number, number]> = [[256, 4, w], [257, 4, h], [258, 3, 1], [259, 3, 4], [262, 3, 0], [273, 4, 0], [277, 3, 1], [278, 4, h], [279, 4, data.length]];
  const ifdOff = 8;
  const dataOff = ifdOff + 2 + entries.length * 12 + 4;
  const buf = new Uint8Array(dataOff + data.length);
  const v = new DataView(buf.buffer);
  buf.set([0x49, 0x49, 42, 0]);
  v.setUint32(4, ifdOff, true);
  v.setUint16(ifdOff, entries.length, true);
  entries.forEach(([tag, type, val], i) => {
    const p = ifdOff + 2 + i * 12;
    v.setUint16(p, tag, true);
    v.setUint16(p + 2, type, true);
    v.setUint32(p + 4, 1, true);
    const value = tag === 273 ? dataOff : val;
    if (type === 3) v.setUint16(p + 8, value, true);
    else v.setUint32(p + 8, value, true);
  });
  buf.set(data, dataOff);
  return buf;
}

/** 白い 1 ビットの灰色の PNG */
function whitePng1(w: number, h: number): Uint8Array {
  const stride = Math.ceil(w / 8) + 1;
  const raw = new Uint8Array(stride * h).fill(0xff);
  for (let y = 0; y < h; y++) raw[y * stride] = 0;
  return pngOf(w, h, 0, 1, raw);
}

/** PNG のファイル (color は色の種類、depth はビットの深さ、raw は行ごとに先頭のフィルターの 1 バイトを付けた画素) */
function pngOf(w: number, h: number, color: number, depth: number, raw: Uint8Array): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, body: Uint8Array) => {
    const out = new Uint8Array(12 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, body.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(body, 8);
    dv.setUint32(8 + body.length, crc(out.subarray(4, 8 + body.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, w);
  new DataView(ihdr.buffer).setUint32(4, h);
  ihdr.set([depth, color, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', new Uint8Array(deflateSync(raw))), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
}

describe('画像・埋め込む PDF の悪い入力 (0.9.0 の束 V)', () => {
  // SEC-22 (直した): 埋め込む PDF の中身の流れに、ID の無い BI を並べると、MCID を外す読み (withoutMcids) が BI ごとに流れの終わりまで ID を探し、
  // 長さの 2 乗の時間になっていた (直す前の main で、BI 2 万個 (540 バイトの PDF) が 11 秒、4 万個が 49 秒)。PDF/X の検査の同じ形の正規表現も
  // SEC-02 (直した): フォントの表の読みの予算はフォントごとで、文書の全体の合計が無かった (予算を使い切るフォントを @font-face で並べると、
  // 1 つにつき数秒ずつ伸びた)。呼び出しの合計 (limits.fontReadsTotal) で縛る。合計を使い切った後のフォントは読めない (代わりのフォントで組むか、誤り)
  it('フォントの表の読みは、呼び出しの合計の上限で止まる', async () => {
    await expect(html(H('<p>あいう fi</p>'), { limits: { fontReadsTotal: 1000 } })).rejects.toThrow(/fontReadsTotal/);
    // 既定の上限では、ふつうの文書は上限に当たらない
    const r = await html(H('<p>あいう fi</p><p style="font-family:sans-serif">かき</p>'));
    expect(r.diagnostics.map((d) => d.code)).not.toContain('limit/reached');
  });
  // SEC-39 (直した): 互換の指定の force-page-count の数値は、白ページを page-sequence ごとに 1 万ページまで足し、文書の全体の上限が無かった
  // (直す前の main で、force-page-count="10000" の page-sequence を 30 個並べた 4.8KB の FO が 30 万ページ・76 秒・3.4GB)。
  // 足す白ページの数を、文書の全体で limits.forcedBlankPages (既定 1 万) で止め、limit/reached を 1 件出す
  it('force-page-count の数値で足す白ページは、文書の全体の上限で止まる', async () => {
    const ps = '<fo:page-sequence master-reference="a" force-page-count="10000"><fo:flow flow-name="xsl-region-body"><fo:block>x</fo:block></fo:flow></fo:page-sequence>';
    const fo = `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="a" page-width="100mm" page-height="100mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>${ps.repeat(30)}</fo:root>`;
    const r = await typesetFo(fo, { loadFont: loadCachedFont, compat: 'antenna', limits: { forcedBlankPages: 40 } });
    // 本文のページ (page-sequence ごとに 1 ページ) と、白ページ 40 ページ
    expect(r.areaTree.sheets.length).toBe(40 + 30);
    const reached = r.diagnostics.filter((d) => d.code === 'limit/reached');
    expect(reached.map((d) => (d.args as { limit: string }).limit)).toEqual(['forcedBlankPages']);
    // 上限の内なら、前と同じに足す
    const ok = await typesetFo(fo.replace(ps.repeat(30), ps.replace('10000', '5').repeat(2)), { loadFont: loadCachedFont, compat: 'antenna', limits: { forcedBlankPages: 40 } });
    expect(ok.areaTree.sheets.length).toBe(10);
    expect(ok.diagnostics.map((d) => d.code)).not.toContain('limit/reached');
  });
  it('埋め込む PDF の中身の、ID の無い BI の並びの読みは、長さに比例する', async () => {
    const bis = (n: number) => new TextEncoder().encode('q BI '.repeat(1) + 'BI '.repeat(n) + 'Q');
    await expectGrowth(8, (n) => withoutMcids(bis(n), undefined), 20_000, { label: 'withoutMcids の BI' });
    await expectGrowth(8, (n) => inlineImageHeads(' BI '.repeat(n)), 20_000, { label: 'PDF/X の検査の BI' });
    // ID のある画像は、これまでどおり読み飛ばす (画素の中の BDC を命令と読まない)
    const ok = new TextEncoder().encode('BI /W 1 /H 1 ID \x00/X <</MCID 0>> BDC EI /P <</MCID 1>> BDC EMC');
    expect(new TextDecoder('latin1').decode(withoutMcids(ok, undefined))).toBe('BI /W 1 /H 1 ID \x00/X <</MCID 0>> BDC EI /P BMC EMC');
    expect(inlineImageHeads('q BI /W 1 /F /Fl ID xx EI BI /W 2 ID yy EI')).toEqual(['/W 1 /F /Fl', '/W 2']);
  });
});
