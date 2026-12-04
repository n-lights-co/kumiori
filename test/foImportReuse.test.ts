/**
 * XSL-FO の読み込みの、組み直しでの再利用 (page-sequence の単位。台帳の PKG-97 の案 F。design/incremental-import.md)。
 * 前の読み込みを渡して読み込んだ結果 (再利用したもの) が、初めから読み込んだ結果と、文書の木・入力の場所・読み込みの報告まで同じことを確かめる
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { importXslFo, type FoImportReuseStats, type ImportOptions } from '../src/xslfoImport';
import { xmlParse } from '../src/xmlParse';
import { firstImportDifference } from '../src/foImportReuse';
// @ts-expect-error JavaScript のモジュール
import { expand, extractSamples } from '../scripts/conformance-lib.mjs';

const parse = (t: string) => xmlParse(t, 'doc.fo');
const base: ImportOptions = { sourceName: 'doc.fo', mapFont: (f, bold, lang) => `${f.join(',')}|${bold}|${lang ?? ''}` };

/** 木を凍結する (型付きの配列は凍結できないので除く) */
function deepFreeze(v: unknown, seen = new Set<object>()): void {
  if (!v || typeof v !== 'object' || seen.has(v) || ArrayBuffer.isView(v)) return;
  seen.add(v);
  Object.freeze(v);
  for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k], seen);
}

/** a を読んでから b を読む (a の結果を再利用して)。初めから読んだ b と同じことを確かめ、再利用の数を返す */
function check(a: string, b: string, opts: ImportOptions = {}): FoImportReuseStats {
  // タグ付き PDF の構造の木 (既定) でも同じ
  if (opts.tagged === undefined) {
    const t = check(a, b, { ...opts, tagged: true });
    const u = check(a, b, { ...opts, tagged: false });
    expect(t).toEqual(u);
    return t;
  }
  const first = importXslFo(a, parse, { ...base, ...opts, reuse: {} });
  // 前の読み込みの木は、前の文書の組版も持っているので、再利用しても書き換えない (凍結して、書き換えれば TypeError)
  deepFreeze(first.document);
  const stats: FoImportReuseStats = { reused: 0, read: 0 };
  const again = importXslFo(b, parse, { ...base, ...opts, reuse: { prev: first.reuseState, stats } });
  const fresh = importXslFo(b, parse, { ...base, ...opts });
  expect(firstImportDifference(again, fresh)).toBeUndefined();
  return stats;
}

/** 文書の page-sequence の開始タグの位置 */
const seqStarts = (t: string) => [...t.matchAll(/<fo:page-sequence[\s>]/g)].map((m) => m.index!);
/** i 番目の page-sequence の中の、最初の fo:block の中身の頭に字を足す */
function editSeq(t: string, i: number, add = '直'): string {
  const at = seqStarts(t)[i];
  const m = /<fo:block(\s[^>]*)?>/g;
  m.lastIndex = at;
  const hit = m.exec(t)!;
  const p = hit.index + hit[0].length;
  return t.slice(0, p) + add + t.slice(p);
}

const foSpec = expand(fs.readFileSync('docs/conformance/fo/kumiori-xsl-fo.fo', 'utf8'), 'fo') as string;

describe('XSL-FO の読み込みの、page-sequence の単位の再利用', () => {
  it('対応仕様説明書 (XSL-FO 編): 1 つの page-sequence を直すと、ほかの page-sequence を再利用し、結果は初めから読んだものと同じ', () => {
    const n = seqStarts(foSpec).length;
    expect(n).toBeGreaterThan(2);
    for (let i = 0; i < n; i++) {
      const s = check(foSpec, editSeq(foSpec, i));
      expect(s).toEqual({ reused: n - 1, read: 1 });
    }
  }, 120_000);

  it('前の page-sequence に要素を足しても、後ろの page-sequence を再利用し、構造の木の番号と文書の順をずらす', () => {
    const n = seqStarts(foSpec).length;
    for (const i of [0, 2]) {
      const s = check(foSpec, editSeq(foSpec, i, '<fo:inline font-weight="bold">足した</fo:inline><fo:footnote><fo:inline>*</fo:inline><fo:footnote-body><fo:block>注</fo:block></fo:footnote-body></fo:footnote>'));
      expect(s).toEqual({ reused: n - 1, read: 1 });
    }
  }, 120_000);

  it('構造の木の番号をずらして再利用しても、前の読み込みの木を書き換えない (写しの番号をずらす。前の木は、前の文書の組版が持っている)', () => {
    const first = importXslFo(foSpec, parse, { ...base, tagged: true, reuse: {} });
    deepFreeze(first.document);
    const b = editSeq(foSpec, 0, '<fo:block>足した</fo:block>');
    const stats: FoImportReuseStats = { reused: 0, read: 0 };
    const again = importXslFo(b, parse, { ...base, tagged: true, reuse: { prev: first.reuseState, stats } });
    expect(stats.reused).toBe(seqStarts(foSpec).length - 1);
    expect(firstImportDifference(again, importXslFo(b, parse, { ...base, tagged: true }))).toBeUndefined();
  }, 60_000);

  it('前の page-sequence で行の数が変わっても、後ろの page-sequence を再利用し、入力の場所 (行) を付け直す', () => {
    const n = seqStarts(foSpec).length;
    const s = check(foSpec, editSeq(foSpec, 1, '\n\n直\n'));
    expect(s).toEqual({ reused: n - 1, read: 1 });
  }, 60_000);

  it('対応仕様説明書の見本を page-sequence ごとに分けた文書: どの page-sequence を直しても同じ', () => {
    const samples = extractSamples(fs.readFileSync('docs/conformance/fo/kumiori-xsl-fo.fo', 'utf8'), 'fo') as Array<{ raw: string }>;
    const groups: string[] = [];
    for (let i = 0; i < samples.length; i += 12) groups.push(samples.slice(i, i + 12).map((x) => `<fo:block>${x.raw}</fo:block>`).join(''));
    const doc = (gs: string[]) =>
      `<?xml version="1.0" encoding="UTF-8"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" xml:lang="ja">` +
      `<fo:layout-master-set><fo:simple-page-master master-name="p" page-width="148mm" page-height="210mm" margin="12mm"><fo:region-body/><fo:region-before extent="10mm"/></fo:simple-page-master></fo:layout-master-set>` +
      gs.map((g) => `<fo:page-sequence master-reference="p"><fo:static-content flow-name="xsl-region-before"><fo:block><fo:retrieve-marker retrieve-class-name="h" retrieve-boundary="document"/></fo:block></fo:static-content><fo:flow flow-name="xsl-region-body">${g}</fo:flow></fo:page-sequence>`).join('\n') +
      `</fo:root>`;
    const text = doc(groups);
    let ok = 0;
    for (let i = 0; i < groups.length; i++) {
      const s = check(text, editSeq(text, i));
      expect(s.read).toBeGreaterThanOrEqual(1);
      ok += s.reused;
    }
    // 多くの page-sequence を再利用する (読み始めの状態が変わる所では読み直す)
    expect(ok).toBeGreaterThan(groups.length * (groups.length - 1) * 0.5);
  }, 300_000);

  const ns = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
  const lms = '<fo:layout-master-set><fo:simple-page-master master-name="p"><fo:region-body/><fo:region-before extent="10mm"/></fo:simple-page-master></fo:layout-master-set>';
  const seq = (body: string, before = '') => `<fo:page-sequence master-reference="p">${before ? `<fo:static-content flow-name="xsl-region-before">${before}</fo:static-content>` : ''}<fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence>`;
  // page-sequence は行を分けて書く (同じ行の前を直すと、列がずれて再利用しない)
  const root = (...seqs: string[]) => `<fo:root ${ns}>${lms}\n${seqs.join('\n')}</fo:root>`;

  it('索引の範囲が page-sequence をまたぐ: 終わりを消す・足す・始まりを直す', () => {
    const begin = '<fo:block>a<fo:index-range-begin id="r1" index-key="k"/>b</fo:block>';
    const end = '<fo:block>c<fo:index-range-end ref-id="r1"/>d</fo:block>';
    const list = '<fo:block><fo:index-page-citation-list><fo:index-key-reference ref-index-key="k"/></fo:index-page-citation-list></fo:block>';
    const a = root(seq(begin), seq(end), seq(list));
    // 終わりを消す (前の回に後ろで付けた終わりを、再利用した始まりに残さない。索引の範囲の状態が変わるので、後ろの page-sequence は読み直す)
    expect(check(a, root(seq(begin), seq('<fo:block>c</fo:block>'), seq(list))).reused).toBe(1);
    // 終わりを足す
    check(root(seq(begin), seq('<fo:block>c</fo:block>'), seq(list)), a);
    // 始まりの page-sequence を直す (後ろの、終わりの page-sequence を再利用する)
    expect(check(a, root(seq(begin.replace('a', 'A')), seq(end), seq(list))).reused).toBe(2);
  });

  it('fo:marker と、文書の全体から引く fo:retrieve-marker: marker を直した page-sequence の後ろも同じ', () => {
    const m = (t: string) => `<fo:block><fo:marker marker-class-name="h">${t}</fo:marker>本文</fo:block>`;
    const r = '<fo:block><fo:retrieve-marker retrieve-class-name="h" retrieve-boundary="document"/></fo:block>';
    const a = root(seq(m('一'), r), seq('<fo:block>二</fo:block>', r), seq(m('三'), r));
    expect(check(a, root(seq(m('壱'), r), seq('<fo:block>二</fo:block>', r), seq(m('三'), r))).reused).toBe(2);
  });

  it('読まなかった属性・知らない要素の報告: 前の page-sequence が報告を変えると、後ろは読み直す', () => {
    const a = root(seq('<fo:block>a</fo:block>'), seq('<fo:block foo="1">b</fo:block>'));
    const b = root(seq('<fo:block foo="2">a</fo:block>'), seq('<fo:block foo="1">b</fo:block>'));
    check(a, b);
    check(b, a);
    // ページ番号・しおり・脚注の番号は page-sequence ごとに閉じるので、前に足しても後ろを再利用する
    const c = root(seq('<fo:block>a</fo:block>'), seq('<fo:block axf:outline-level="1" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions">見出し<fo:page-number/></fo:block>'));
    const d = root(seq('<fo:block>a<fo:page-number/></fo:block>'), seq('<fo:block axf:outline-level="1" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions">見出し<fo:page-number/></fo:block>'));
    expect(check(c, d).reused).toBe(1);
  });

  it('書体の対応 (mapFont) の答えが変わったら、読み直す', () => {
    const a = root(seq('<fo:block font-family="X">a</fo:block>'), seq('<fo:block font-family="Y">b</fo:block>'));
    const first = importXslFo(a, parse, { ...base, reuse: {} });
    const stats: FoImportReuseStats = { reused: 0, read: 0 };
    const again = importXslFo(a, parse, { ...base, mapFont: (f, bold, lang) => (f[0] === 'Y' ? 'Other' : base.mapFont!(f, bold, lang)), reuse: { prev: first.reuseState, stats } });
    expect(stats).toEqual({ reused: 1, read: 1 });
    expect(JSON.stringify(again.document)).toContain('Other');
  });

  it('レイアウトマスターなど page-sequence の外を直したら、再利用しない', () => {
    const a = root(seq('<fo:block>a</fo:block>'), seq('<fo:block>b</fo:block>'));
    expect(check(a, a.replace('master-name="p"', 'master-name="p" page-width="100mm"')).reused).toBe(0);
    expect(check(a, a).reused).toBe(2);
  });
});
