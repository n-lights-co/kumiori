/**
 * 改ページの説明 (TypesetOptions.explainBreaks → AreaTree.pageBreaks) と、組版の検品の報告 (TypesetOptions.inspect → TypesetResult.inspection)。
 *  - 区切りごとの規則: 強制の区切り・keep-with-next・keep-together・widows・orphans・分けない箱・ふつうの区切り・段組の段の区切り
 *  - 頼まないときは集めず、エリアツリーは頼んだときと pageBreaks のほかは同じ
 *  - 傷の種類: 段落の最後の行・ページの末の見出し・行頭の約物と同じ文字の続き・ハイフネーションの続きとページの末・語間の開きすぎ・語間の川
 *  - XSL-FO の keep-*.within-page (段組のページの段の区切りを許す) と axf:avoid-widow-words
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, serializeAreaTree, typesetFo, typesetHtml, type AreaNode, type GlyphArea, type TypesetOptions, type TypesetResult } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const html = (body: string, css = '', lang = 'en') =>
  `<!doctype html><html lang="${lang}"><head><style>@page { size: 120mm 80mm; margin: 10mm } body { margin: 0; font-size: 10pt; line-height: 14pt } p { margin: 0 } ${css}</style></head><body>${body}</body></html>`;
const run = (body: string, css = '', opts: Parameters<typeof typesetHtml>[1] = {}, lang = 'en') => typesetHtml(html(body, css, lang), { loadFont: loadCachedFont, explainBreaks: true, ...opts });
const lines = (n: number, w = 'line') => Array.from({ length: n }, (_, k) => `<p>${w} ${k + 1}</p>`).join('');
/** シートごとの行の字 */
function sheetLines(r: TypesetResult): string[][] {
  return r.areaTree.sheets.map((s) => {
    const out: string[] = [];
    const rec = (a: AreaNode) => {
      if (a.type === 'line') out.push('');
      if (a.type === 'glyph') out[out.length - 1] += (a as GlyphArea).text;
      for (const c of childrenOf(a)) rec(c);
    };
    rec(s.page.regionBody);
    return out;
  });
}

describe('改ページの説明', () => {
  it('ふつうの区切りは fill。区切りの前のページと、次へ送った段落の入力の場所を付ける', async () => {
    const r = await run(lines(30));
    const b = r.areaTree.pageBreaks!;
    expect(b.length).toBe(r.pageCount - 1);
    expect(b.map((x) => x.sheet)).toEqual(b.map((_, k) => k));
    expect(b.every((x) => x.rule === 'fill' && x.level === 'page')).toBe(true);
    expect(b[0].source?.element).toBe('p');
    expect(b[0].source?.line).toBe(1);
  });

  it('強制の区切りは forced と種類 (break-before: page)', async () => {
    const r = await run('<p>a</p><p class="b">b</p>', '.b { break-before: page }');
    expect(r.areaTree.pageBreaks).toEqual([{ pageIndex: 0, sheet: 0, level: 'page', rule: 'forced', kind: 'page', source: expect.objectContaining({ element: 'p.b' }) }]);
  });

  it('見出しの後ろの区切りを避けて見出しの前で区切ったときは keep-with-next (見出しの場所)', async () => {
    // ページに 12 行入る。見出しは 12 行目に入るが、後ろの段落が入らないので、見出しの前で区切る
    const r = await run(`${lines(11)}<h2>Head</h2><p>after</p>`, 'h2 { margin: 0; font-size: 10pt; line-height: 14pt }');
    const b = r.areaTree.pageBreaks!;
    expect(b[0].rule).toBe('keep-with-next');
    expect(b[0].source?.element).toMatch(/^h2/);
    expect(sheetLines(r)[1][0]).toBe('Head');
  });

  it('break-inside: avoid の箱を次へ送ったときは keep-together', async () => {
    const r = await run(`${lines(10)}<div class="k">${lines(5, 'kept')}</div>`, '.k { break-inside: avoid }');
    expect(r.areaTree.pageBreaks![0]).toMatchObject({ rule: 'keep-together', source: { element: 'div.k' } });
  });

  it('widows で行を次へ回したときは widows、orphans で段落ごと送ったときは orphans', async () => {
    // ページに 12 行。14 行の段落は 12 行が入り、残りの 2 行が widows に足りないので、10 行で区切る
    const para = 'word '.repeat(160);
    const w = await run(`<p class="p">${para}</p>`, '.p { widows: 4; orphans: 1 }');
    expect(w.areaTree.pageBreaks![0]).toMatchObject({ rule: 'widows', source: { element: 'p.p' } });
    expect(sheetLines(w)[0].length).toBe(10);
    // 11 行の後ろの段落は、1 行しか入らず orphans に足りないので、段落の前で区切る
    const o = await run(`${lines(11)}<p class="p">${para}</p>`, '.p { widows: 1; orphans: 3 }');
    expect(o.areaTree.pageBreaks![0]).toMatchObject({ rule: 'orphans', source: { element: 'p.p' } });
  });

  it('守れずに分けたときは violated: ページに入りきらない break-inside: avoid の箱 (keep-together)・ページの頭でも守れない widows', async () => {
    const k = await run(`<div class="k">${lines(20, 'kept')}</div>`, '.k { break-inside: avoid }');
    expect(k.areaTree.pageBreaks![0]).toMatchObject({ rule: 'keep-together', violated: true, source: { element: 'div.k' } });
    const w = await run(`<p class="p">${'word '.repeat(160)}</p>`, '.p { widows: 20; orphans: 1 }');
    expect(w.areaTree.pageBreaks![0]).toMatchObject({ rule: 'widows', violated: true });
    // 守れた区切りには付けない
    const ok = await run(`${lines(10)}<div class="k">${lines(5, 'kept')}</div>`, '.k { break-inside: avoid }');
    expect(ok.areaTree.pageBreaks![0].violated).toBeUndefined();
  });

  it('分けられない表の行がページの残りに入らないときは unbreakable (行の場所)', async () => {
    const rows = Array.from({ length: 8 }, (_, k) => `<tr><td>r${k + 1}<br>second</td></tr>`).join('');
    const r = await run(`${lines(1)}<table class="t">${rows}</table>`, 'table { border-collapse: collapse } td { padding: 0 } tr { break-inside: avoid }');
    expect(r.areaTree.pageBreaks![0].rule).toBe('unbreakable');
    expect(r.areaTree.pageBreaks![0].source?.sourceRef).toBeTypeOf('number');
  });

  it('頼まないときは集めない。エリアツリーは pageBreaks のほかは頼んだときと同じ', async () => {
    const body = `${lines(20)}<h2>Head</h2>${lines(10)}`;
    const on = await run(body);
    const off = await run(body, '', { explainBreaks: false });
    expect(off.areaTree.pageBreaks).toBeUndefined();
    expect(on.areaTree.pageBreaks!.length).toBeGreaterThan(0);
    const { pageBreaks: _p, ...rest } = on.areaTree;
    expect(serializeAreaTree({ ...rest } as typeof on.areaTree)).toBe(serializeAreaTree(off.areaTree));
  });

  it('XSL-FO の段組のページ: 同じページの段の区切りは column (段の番号)、ページの区切りは page', async () => {
    const blocks = Array.from({ length: 40 }, (_, k) => `<fo:block>line ${k + 1}</fo:block>`).join('');
    const fo = `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="100mm" page-height="60mm" margin="5mm"><fo:region-body column-count="2"/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body" font-size="10pt" line-height="12pt">${blocks}</fo:flow></fo:page-sequence></fo:root>`;
    const r = await typesetFo(fo, { loadFont: loadCachedFont, explainBreaks: true });
    const b = r.areaTree.pageBreaks!;
    expect(b[0]).toMatchObject({ sheet: 0, level: 'column', column: 0, rule: 'fill' });
    expect(b[1]).toMatchObject({ sheet: 0, level: 'page', column: 1 });
  });

  it('explainBreaks・inspect の値を確かめる', async () => {
    await expect(typesetHtml(html('<p>a</p>'), { loadFont: loadCachedFont, explainBreaks: 'yes' as unknown as boolean })).rejects.toThrow(/explainBreaks/);
    await expect(typesetHtml(html('<p>a</p>'), { loadFont: loadCachedFont, inspect: { kinds: ['nai' as 'river'] } })).rejects.toThrow(/inspect/);
  });
});

describe('XSL-FO の keep の within-page と within-column (XSL 1.1 §7.20.3〜§7.20.5)', () => {
  const fo = (keepAttr: string) => {
    const before = Array.from({ length: 3 }, (_, k) => `<fo:block>b${k + 1}</fo:block>`).join('');
    const kept = Array.from({ length: 4 }, (_, k) => `<fo:block>k${k + 1}</fo:block>`).join('');
    return `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="100mm" page-height="40mm" margin="0"><fo:region-body column-count="2"/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body" font-size="10pt" line-height="20pt">${before}<fo:block ${keepAttr}>${kept}</fo:block></fo:flow></fo:page-sequence></fo:root>`;
  };
  /** 段ごとの行 (段組の段の箱の並び) */
  const columns = async (keepAttr: string) => {
    const r = await typesetFo(fo(keepAttr), { loadFont: loadCachedFont, explainBreaks: true });
    return { breaks: r.areaTree.pageBreaks!, pages: r.pageCount, lines: sheetLines(r) };
  };
  it('within-column は箱を次の段へ送る (keep-together)', async () => {
    const c = await columns('keep-together.within-column="always"');
    expect(c.breaks[0]).toMatchObject({ level: 'column', rule: 'keep-together' });
    expect(c.lines[0].slice(0, 3)).toEqual(['b1', 'b2', 'b3']);
    expect(c.lines[0][3]).toBe('k1');
  });
  it('within-page だけなら、同じページの段の区切りを許す (箱をその場から組み始めて、次の段へ分ける)', async () => {
    const c = await columns('keep-together.within-page="always"');
    expect(c.breaks[0]).toMatchObject({ level: 'column', rule: 'fill' });
    expect(c.pages).toBe(1);
  });
});

describe('axf:avoid-widow-words (アンテナハウスの拡張)', () => {
  const fo = (attrs: string, text: string, lang = 'en') =>
    `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="80mm" page-height="100mm" margin="5mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body" font-size="10pt" xml:lang="${lang}"><fo:block ${attrs}>${text}</fo:block></fo:flow></fo:page-sequence></fo:root>`;
  const last = async (attrs: string, text: string, lang?: string) => {
    const r = await typesetFo(fo(attrs, text, lang), { loadFont: loadCachedFont });
    const ls = sheetLines(r)[0];
    return { last: ls[ls.length - 1], n: ls.length, warnings: r.warnings };
  };
  it('true: 段落の最後の行に 1 語だけを残さない (未対応の警告も出さない)', async () => {
    // 最後の行が 1 語になる長さの段落を探す
    let text = '';
    for (let k = 20; k < 80; k++) {
      const t = Array.from({ length: k }, (_, j) => (j % 3 ? 'word' : 'longer')).join(' ');
      const plain = await last('', t);
      if (!plain.last.trim().includes(' ')) {
        text = t;
        break;
      }
    }
    expect(text).not.toBe('');
    const avoided = await last('axf:avoid-widow-words="true"', text);
    expect(avoided.last.trim().split(' ').length).toBeGreaterThan(1);
    expect(avoided.warnings.join('\n')).not.toMatch(/avoid-widow-words/);
  });
  it('和文: 最後の行の 1 文字を避ける。cjk-punctuation="true" なら句読点を数えない', async () => {
    const t = 'あ'.repeat(43) + '。';
    const base = await last('', t, 'ja');
    const plain = await last('axf:avoid-widow-words="true"', t, 'ja');
    const punct = await last('axf:avoid-widow-words="true" axf:avoid-widow-words-cjk-punctuation="true"', t, 'ja');
    // 句読点を数えるなら「あ。」で足りる。数えないなら、句読点の前に 2 文字以上
    expect([...punct.last.replace('。', '')].length).toBeGreaterThanOrEqual(2);
    expect([...plain.last].length).toBeGreaterThanOrEqual(2);
    expect(base.n).toBeGreaterThan(0);
  });
});

describe('組版の検品の報告', () => {
  const ins = async (body: string, css = '', lang = 'en', kinds?: TypesetOptions['inspect']) => {
    const r = await typesetHtml(html(body, css, lang), { loadFont: loadCachedFont, inspect: kinds ?? true });
    return r.inspection!.issues;
  };

  it('頼まないときは inspection が無い', async () => {
    const r = await typesetHtml(html('<p>a</p>'), { loadFont: loadCachedFont });
    expect(r.inspection).toBeUndefined();
  });

  it('和文の段落の最後の行が 1 文字 (short-last-line)。ページと行の箱と入力の場所を付ける', async () => {
    // 1 行の字数 (行の長さ / 10pt) と同じ数の字の後ろに 1 字
    const n = Math.floor((120 / 25.4 * 72 - 20 / 25.4 * 72) / 10);
    const issues = await ins(`<p>${'あ'.repeat(n)}い。</p>`, 'p { text-indent: 0 }', 'ja');
    const s = issues.filter((i) => i.kind === 'short-last-line');
    expect(s.length).toBe(1);
    expect(s[0].text).toBe('い。');
    expect(s[0].sheet).toBe(0);
    expect(s[0].rect.width).toBeGreaterThan(0);
    expect(s[0].source?.element).toBe('p');
  });

  it('見出しがページの末に残る (stranded-heading。keep を外した見出し)', async () => {
    const issues = await ins(`${lines(11)}<h2>Head</h2><p>after</p>`, 'h2 { margin: 0; font-size: 10pt; line-height: 14pt; break-after: auto }');
    const h = issues.filter((i) => i.kind === 'stranded-heading');
    expect(h.length).toBe(1);
    expect(h[0].text).toBe('Head');
    expect(h[0].source?.element).toMatch(/^h2/);
  });

  it('行頭の同じ語・行頭の約物の続き (stacked-line-start・stacked-punctuation)', async () => {
    const issues = await ins('<p style="width: 3em">the the the the</p><p>「あ」<br>「い」<br>「う」</p>', '', 'en');
    expect(issues.some((i) => i.kind === 'stacked-line-start' && i.text.startsWith('the') && i.lines === 3)).toBe(true);
    const p = issues.find((i) => i.kind === 'stacked-punctuation' && i.edge === 'start');
    expect(p?.lines).toBe(3);
  });

  it('ハイフネーションの続きと、ページの末のハイフネーション (consecutive-hyphens・page-end-hyphen)', async () => {
    const word = 'antidisestablishmentarianism';
    // 狭い行に長い語を並べると、語ごとにいくつもの行がハイフネーションで終わる (ページの最後の 12 行目も)
    const issues = await ins(`${lines(1)}<p style="width: 3.5em; hyphens: auto">${Array(40).fill(word).join(' ')}</p>`);
    expect(issues.some((i) => i.kind === 'consecutive-hyphens' && (i.lines ?? 0) >= 3)).toBe(true);
    expect(issues.some((i) => i.kind === 'page-end-hyphen')).toBe(true);
  });

  it('両端揃えの語間の開きすぎ (loose-line。行の悪さ) と、種類を絞る (kinds)', async () => {
    const body = '<p style="text-align: justify; width: 12em">a extraordinarily b incomprehensibilities c</p>';
    const all = await ins(body);
    const loose = all.filter((i) => i.kind === 'loose-line');
    expect(loose.length).toBeGreaterThan(0);
    expect(loose[0].badness).toBeGreaterThan(200);
    const only = await ins(body, '', 'en', { kinds: ['river'] });
    expect(only.every((i) => i.kind === 'river')).toBe(true);
  });

  it('プログラムの表示 (pre) の行と、空白で語を分けない文字 (タイ文字) の段落の最後の行は見ない', async () => {
    const issues = await ins('<pre>{\n{\n{\n}</pre><p style="width: 6em" lang="th">ปฏิบัติต่อกันด้วยจิตวิญญาณแห่งภราดรภาพ ปฏิบัติต่อกันด้วยจิตวิญญาณแห่งภราดรภาพ</p>');
    expect(issues).toEqual([]);
  });

  it('語間の川 (river): 広げた語間が 3 行以上縦につながる', async () => {
    // 2 語の行を両端揃えで組むと、語間がどの行も同じ位置で大きく開く
    const issues = await ins('<p style="text-align: justify; text-align-last: justify; width: 10em; text-indent: 0">aaa bbb<br>aaa bbb<br>aaa bbb<br>x</p>');
    const r = issues.filter((i) => i.kind === 'river');
    expect(r.length).toBeGreaterThan(0);
    expect(r[0].lines).toBe(3);
    expect(r[0].text).toBe('aaa bbb\naaa bbb\naaa bbb');
  });
});
