/**
 * 組み直しの組み比べ (scripts/relayout-check-lib.mjs) の速い版: リポジトリの小さな文書と、種を決めた乱数の文書 (scripts/gen-stress-docs.mjs) を、
 * 種を決めた乱数の所で直しながら組み、使い回しをする器 (createTypesetter の reuse) と、使い回さない器 (reuse: false) で、
 * 領域の木・診断 (場所まで)・警告・PDF のバイト列が同じことを確かめる。
 * 大きな文書 (対応仕様説明書・アンテナハウスのサンプル FO 集・『CSSページ組版入門』第 4 版・WeasyPrint の見本) は、
 * scripts/check-relayout.mjs で組み比べる (重いので、npm test には入れない)。
 * 部品そのもの (字の部分の切り出し・直し方) も、ここで確かめる。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createTypesetter, DEFAULT_FONTS, serializeAreaTree } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';
import { checkRelayout, editOnce, editSequence, seededRandom, textRanges, type RelayoutRow } from '../scripts/relayout-check-lib.mjs';
import { SHAPES } from '../scripts/gen-stress-docs.mjs';
import { SharedLineMemo } from '../src/layoutEngine';
// @ts-expect-error JavaScript のモジュール
import { expand } from '../scripts/conformance-lib.mjs';

// 使い回した段落の数 (SharedLineMemo.get が覚えを返した回数)。使い回しが当たらなくなる後退 (鍵が毎回違うなど) では、結果はいつも同じなので、
// 当たったことも確かめる
let hits = 0;
const sharedGet = SharedLineMemo.prototype.get;
SharedLineMemo.prototype.get = function (...a: Parameters<typeof sharedGet>) {
  const r = sharedGet.apply(this, a);
  if (r) hits++;
  return r;
};
afterAll(() => {
  SharedLineMemo.prototype.get = sharedGet;
});

const root = path.resolve(import.meta.dirname, '..');
const lib = { createTypesetter, serializeAreaTree } as never;

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base, ...DEFAULT_FONTS.mono]);
}, 300_000);

/** 違った版を、分かる文にする (落ちたときの報告) */
const failures = (rows: RelayoutRow[]) => rows.flatMap((r) => r.subjects.filter((s) => s.diff).map((s) => `${r.index}: ${r.label}: ${s.name}: ${JSON.stringify(s.diff)}`));

describe('組み比べの部品', () => {
  it('字の部分: タグ・注釈・CDATA・処理命令・style と script の中を除き、属性の値の中の > で切れない', () => {
    const text = '<?xml version="1.0"?><!DOCTYPE html><!-- 注釈 --><p title="a > b">字<b>太字</b> </p><style>p { color: red }</style><script>x < 1</script><![CDATA[ 生 ]]>終わり';
    const parts = textRanges(text).map(([s, e]) => text.slice(s, e));
    expect(parts).toEqual(['字', '太字', '終わり']);
  });

  it('直し方: 種が同じなら同じ直し。文字参照の中とサロゲートの対の間は切らない。タグは壊さない', () => {
    const text = '<p>a&amp;b&#x3042;c😀d</p><p>和文の段落。</p>';
    const a = editSequence(text, { seed: 5, edits: 6 });
    const b = editSequence(text, { seed: 5, edits: 6 });
    expect(a.map((v) => v.text)).toEqual(b.map((v) => v.text));
    expect(a[0].text).toBe(text);
    expect(a[a.length - 1].text).toBe(text);
    const rng = seededRandom(1);
    for (let k = 0; k < 300; k++) {
      const { text: t } = editOnce(text, rng);
      // タグの数と並びは変わらない。文字参照は、そのままか、まるごと消えるか
      expect(t.match(/<[^>]*>/g)).toEqual(['<p>', '</p>', '<p>', '</p>']);
      expect(t).not.toMatch(/&(?!amp;|#x3042;)/);
      expect(t).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
    }
  });
});

/** 組み比べる文書 (名前・文字列・器の設定・文書ごとの設定) */
function docs() {
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
  const drawio = new Uint8Array(fs.readFileSync(path.join(root, 'examples/drawio-pages/diagrams.drawio')));
  const files = () => [{ name: 'diagrams.drawio', data: drawio.slice() }];
  return [
    { name: 'samples/check/fo/indent-inheritance-1.fo (spec)', hits: true, text: read('samples/check/fo/indent-inheritance-1.fo'), options: { kind: 'fo', compat: 'spec' } },
    { name: 'samples/check/fo/indent-inheritance-1.fo (antenna)', text: read('samples/check/fo/indent-inheritance-1.fo'), options: { kind: 'fo', compat: 'antenna' } },
    { name: 'examples/drawio-pages/pages.html', text: read('examples/drawio-pages/pages.html'), options: () => ({ kind: 'html', files: files() }) },
    { name: 'examples/drawio-pages/pages.fo', text: read('examples/drawio-pages/pages.fo'), options: () => ({ kind: 'fo', files: files() }) },
    // 表 (列の幅を測る組み・セルの短い段落の多いもの)・XSL-FO の表と入れ子・長い段落
    { name: 'gen:table', hits: true, text: SHAPES.table.make(40), options: { kind: 'html' } },
    { name: 'gen:fotable', hits: true, text: SHAPES.fotable.make(40), options: { kind: 'fo' } },
    { name: 'gen:fonest', hits: true, text: SHAPES.fonest.make(120), options: { kind: 'fo' } },
    { name: 'gen:para', hits: true, text: SHAPES.para.make(4), options: { kind: 'html' } },
    // 整数の強さの keep でつながった、1 ページに入らない表の行・リストの項目の並び (弱いつながりで切る)
    { name: '整数の強さの keep の表の行・リストの項目 (spec)', text: keepStrengthRowsFo(), options: { kind: 'fo', compat: 'spec' } },
    // page-sequence の多い XSL-FO (読み込みの、page-sequence の単位の再利用。marker・索引の範囲・しおり・ページ番号の参照が page-sequence をまたぐ)
    { name: 'page-sequence の多い XSL-FO', hits: true, text: manySequencesFo(), options: { kind: 'fo' } },
  ];
}

/** page-sequence の多い XSL-FO: 柱 (文書の全体から引く fo:retrieve-marker)・page-sequence をまたぐ索引の範囲・しおり・ページ番号の参照・脚注 */
function manySequencesFo(): string {
  const chapter = (c: number) => {
    const paras = Array.from({ length: 6 }, (_, k) => `<fo:block space-after="2pt">第 ${c} 章の段落 ${k}。${k === 2 ? `<fo:inline index-key="語${c % 3}">索引の語</fo:inline>` : ''}${k === 3 ? `<fo:footnote><fo:inline>*</fo:inline><fo:footnote-body><fo:block>脚注 ${c}。</fo:block></fo:footnote-body></fo:footnote>` : ''}組み直しで、直していない章の読み込みを再利用する。The other chapters are reused.</fo:block>`).join('');
    const range = c === 1 ? '<fo:block><fo:index-range-begin id="rg" index-key="範囲"/>範囲の始まり。</fo:block>' : c === 3 ? '<fo:block>範囲の終わり。<fo:index-range-end ref-id="rg"/></fo:block>' : '';
    return `<fo:page-sequence master-reference="p" initial-page-number="auto"><fo:static-content flow-name="xsl-region-before"><fo:block font-size="8pt"><fo:retrieve-marker retrieve-class-name="ch" retrieve-boundary="document"/> <fo:page-number/></fo:block></fo:static-content><fo:flow flow-name="xsl-region-body">
<fo:block id="ch${c}" axf:outline-level="1" font-weight="bold"><fo:marker marker-class-name="ch">第 ${c} 章</fo:marker>第 ${c} 章 (${c > 0 ? `前の章は <fo:page-number-citation ref-id="ch${c - 1}"/> ページから` : '初めの章'})</fo:block>
${range}${paras}</fo:flow></fo:page-sequence>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" xml:lang="ja">
<fo:layout-master-set><fo:simple-page-master master-name="p" page-width="105mm" page-height="148mm" margin="10mm"><fo:region-body margin-top="8mm"/><fo:region-before extent="6mm"/></fo:simple-page-master></fo:layout-master-set>
${Array.from({ length: 5 }, (_, c) => chapter(c)).join('\n')}
<fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block>索引: 範囲 <fo:index-page-citation-list><fo:index-key-reference ref-index-key="範囲"/></fo:index-page-citation-list>、語0 <fo:index-page-citation-list><fo:index-key-reference ref-index-key="語0"/></fo:index-page-citation-list></fo:block></fo:flow></fo:page-sequence>
</fo:root>`;
}

/** 整数の強さの keep-with-next・keep-with-previous でつながった、1 ページに入らない表の行とリストの項目の並び */
function keepStrengthRowsFo(): string {
  const rows = Array.from({ length: 45 }, (_, k) => `<fo:table-row keep-with-next="${k % 17 === 6 ? 2 : 6}"><fo:table-cell border="1pt solid"><fo:block>行 ${k}。強さのある行の文。</fo:block></fo:table-cell></fo:table-row>`).join('');
  const items = Array.from({ length: 30 }, (_, k) => `<fo:list-item keep-with-previous="${k % 11 === 5 ? 1 : 4}"><fo:list-item-label end-indent="label-end()"><fo:block>・</fo:block></fo:list-item-label><fo:list-item-body start-indent="body-start()"><fo:block>項目 ${k}。リストの項目の文。</fo:block></fo:list-item-body></fo:list-item>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xml:lang="ja">
<fo:layout-master-set><fo:simple-page-master master-name="p" page-width="105mm" page-height="148mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>
<fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block>前の段落。表とリストの行は、整数の強さの keep でつながる。</fo:block>
<fo:block keep-with-next="7">表の前の見出し。</fo:block><fo:table table-layout="fixed" width="100%" keep-with-next="5"><fo:table-header><fo:table-row><fo:table-cell border="1pt solid"><fo:block>見出し</fo:block></fo:table-cell></fo:table-row></fo:table-header><fo:table-body>${rows}</fo:table-body></fo:table>
<fo:block keep-with-previous="3">表の後ろの段落。</fo:block><fo:list-block keep-with-previous="4">${items}</fo:list-block></fo:flow></fo:page-sequence></fo:root>`;
}

/** 段落をまたぐ変更バーと改訂バーのある XSL-FO。edits の番号の段落に字を足す */
function barsFo(edits: number[] = []): string {
  const p = (i: number) => `<fo:block space-after="3pt">段落 ${i}。${edits.includes(i) ? '直した所。' : ''}変更バーの中の段落の行は、隣の行と繋いで 1 本の線にする。The bar joins adjacent lines into one.</fo:block>`;
  const run = (from: number, n: number) => Array.from({ length: n }, (_, k) => p(from + k)).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" xml:lang="ja">
<fo:layout-master-set><fo:simple-page-master master-name="p" page-width="105mm" page-height="148mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>
<fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${run(0, 2)}
<fo:block><fo:change-bar-begin change-bar-class="a" change-bar-color="blue" change-bar-style="solid" change-bar-width="2pt"/>${run(2, 6)}<fo:change-bar-end change-bar-class="a"/></fo:block>
<fo:block axf:revision-bar-color="red" axf:revision-bar-width="2pt" axf:revision-bar-position="end">${run(8, 6)}</fo:block>${run(14, 2)}</fo:flow></fo:page-sequence></fo:root>`;
}

describe('使い回しの有無で、決めた所を直しながら組んだ結果が同じ', () => {
  it('段落をまたぐ変更バー (fo:change-bar-begin) と改訂バー (axf:revision-bar-*) が、違う文書で覚えた段落の行の間で切れない', async () => {
    // バーは、文書の中のバーのオブジェクトの同じものどうしで隣の行と繋ぐ。2 つ目の文書で直した段落 (3・9) を、3 つ目の文書で
    // 2 つ目の文書の覚えから、ほかの段落を 1 つ目の文書の覚えから使うと、前は、そこでバーが切れていた
    const versions = [[], [3, 9], [3, 9, 5, 11], []].map((e, k) => ({ text: barsFo(e), label: `${k}` }));
    const r = await checkRelayout({ lib, setup: { loadFont: loadCachedFont }, options: { kind: 'fo', compat: 'antenna' }, versions });
    expect(failures(r.versions)).toEqual([]);
  }, 300_000);
});

describe('使い回しの有無で、前の page-sequence の構造の節の数を変えながら組んだ結果が同じ (XSL-FO の読み込みの再利用)', () => {
  it('前の page-sequence にブロックを足して、後ろの page-sequence の読み込みを番号をずらして再利用する・さらに次の page-sequence にも足す', async () => {
    // 前の page-sequence で構造の節の数が変わると、後ろの page-sequence は入力の節の番号 (tag) をずらして再利用する。
    // 前は、前の読み込みの木の中でその場でずらしていて、その木を持つ前の組版を次の版が使い回すと、領域の木が違った
    // 見本 (アンテナハウスのサンプル FO 集の表の罫線の見本) で見つけた並び: 前の page-sequence のブロックを消す → 足す。
    // 対応仕様説明書 (XSL-FO 編) の、i 番目の page-sequence の最初の fo:block の前に、ブロックを足す
    const spec = expand(fs.readFileSync(path.join(root, 'docs/conformance/fo/kumiori-xsl-fo.fo'), 'utf8'), 'fo') as string;
    const addBlock = (t: string, i: number) => {
      const at = [...t.matchAll(/<fo:page-sequence[\s>]/g)][i]!.index!;
      const m = /<fo:block(\s[^>]*)?>/g;
      m.lastIndex = at;
      const hit = m.exec(t)!;
      return t.slice(0, hit.index) + '<fo:block>足した</fo:block>' + t.slice(hit.index);
    };
    const one = addBlock(spec, 0);
    const versions = [spec, one, addBlock(one, 1), spec].map((text, k) => ({ text, label: `${k}` }));
    const r = await checkRelayout({ lib, setup: { loadFont: loadCachedFont }, options: { kind: 'fo' }, versions });
    expect(failures(r.versions)).toEqual([]);
  }, 300_000);
});

describe('使い回しの有無で、乱数の所を直しながら組んだ結果が同じ (scripts/relayout-check-lib.mjs)', () => {
  let check: string | undefined;
  beforeAll(() => {
    // XSL-FO の読み込みで再利用した page-sequence を、初めから読み込んだものと比べる (違えば例外)
    check = process.env.KUMIORI_IMPORT_REUSE_CHECK;
    process.env.KUMIORI_IMPORT_REUSE_CHECK = '1';
  });
  afterAll(() => {
    if (check === undefined) delete process.env.KUMIORI_IMPORT_REUSE_CHECK;
    else process.env.KUMIORI_IMPORT_REUSE_CHECK = check;
  });
  for (const d of docs()) {
    it(d.name, async () => {
      const versions = editSequence(d.text, { seed: 11, edits: 3 });
      expect(versions.length).toBe(5);
      let last = hits;
      const subjects = [
        {
          name: 'reuse',
          stats: () => {
            const n = hits - last;
            last = hits;
            return { sharedLineHits: n };
          },
        },
      ];
      const r = await checkRelayout({ lib, setup: { loadFont: loadCachedFont }, options: d.options, versions, subjects });
      expect(failures(r.versions)).toEqual([]);
      expect(r.ok).toBe(true);
      expect(r.versions.every((v) => v.pages > 0)).toBe(true);
      // 2 つ目からの版は、前の版で覚えた段落を使い回す (直したのは数か所なので、ほとんどの段落は当たる)
      const per = r.versions.map((v) => (v.subjects[0].stats as { sharedLineHits: number }).sharedLineHits);
      if (d.hits) expect(per.slice(1).every((n) => n > 0), `使い回した段落 ${per.join('/')}`).toBe(true);
    }, 300_000);
  }
});

/** カスケードの再利用 (design/incremental-cascade.md) を試す HTML: 兄弟の結合子・構造の擬似クラス・カウンター・目次の target-counter (2 回の変換)・
 * しおり (見出しに id を付けて DOM を書き換える)・attr() の生成内容・dir="auto"・:empty・パーセント値の幅・カスタムプロパティ */
function styleHtml(): string {
  const sec = (i: number) => `<section class="${i % 2 ? 'odd' : 'even'}"><h2 id="s${i}">節 ${i}</h2><p class="lead">節 ${i} の初めの段落。The first paragraph.</p>
<p>本文の段落 ${i}。<span class="em">強め</span>と<a href="#s${(i + 1) % 6}">次の節</a>。</p><p></p><ul><li>項目 a</li><li class="x">項目 b</li><li data-n="${i}">項目 c</li></ul>
<div class="box"><p dir="auto">שלום ${i}</p><p class="wide">幅の段落</p></div><h3>小見出し ${i}</h3><table><tr><td>セル</td><td class="r">右</td></tr></table></section>`;
  return `<!doctype html><html lang="ja"><head><style>
@page { size: 105mm 148mm; margin: 10mm }
:root { --accent: #336699; counter-reset: fig }
nav a::after { content: leader(dotted) target-counter(attr(href url), page) }
h2 { counter-increment: sec; break-before: auto } h2::before { content: counter(sec) ". " }
h2 + p { font-weight: bold } h3 ~ table { margin-top: 1em } p.lead + p { text-indent: 1em }
li:first-child { color: green } li:nth-child(2n) { color: purple } li:last-of-type::after { content: " (" attr(data-n) ")" }
p:empty { display: none } .odd .em { color: var(--accent) } .even > p { line-height: 1.8 }
.box { border: 1px solid gray; padding: 2px; width: 80% } .wide { width: 50%; max-width: 60mm }
:dir(rtl) { text-align: right } td.r { text-align: right } section.x h2 { color: red }
</style></head><body><nav>${Array.from({ length: 6 }, (_, i) => `<p><a href="#s${i}">節 ${i}</a></p>`).join('')}</nav>${Array.from({ length: 6 }, (_, i) => sec(i)).join('\n')}</body></html>`;
}

describe('使い回しの有無で、スタイルを直しながら組んだ結果が同じ (カスケードの再利用)', () => {
  let check: string | undefined;
  beforeAll(() => {
    // 再利用した計算値を、計算し直したものと比べる (違えば例外)
    check = process.env.KUMIORI_CASCADE_REUSE_CHECK;
    process.env.KUMIORI_CASCADE_REUSE_CHECK = '1';
  });
  afterAll(() => {
    if (check === undefined) delete process.env.KUMIORI_CASCADE_REUSE_CHECK;
    else process.env.KUMIORI_CASCADE_REUSE_CHECK = check;
  });
  const htmlDocs = [
    { name: 'カスケードの再利用の試しの HTML', text: styleHtml(), options: { kind: 'html' } },
    ...docs().filter((d) => (typeof d.options === 'function' ? d.options() : d.options).kind === 'html'),
  ];
  for (const d of htmlDocs)
    it(d.name, async () => {
      const versions = editSequence(d.text, { seed: 13, edits: 4, styleRate: 0.6, blockRate: 0.2 });
      expect(versions.some((v) => v.edit?.op === 'style')).toBe(true);
      const r = await checkRelayout({ lib, setup: { loadFont: loadCachedFont }, options: d.options, versions });
      expect(failures(r.versions)).toEqual([]);
      expect(r.ok).toBe(true);
    }, 300_000);
});
