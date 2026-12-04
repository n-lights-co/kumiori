/**
 * 見開きのページマスター (アンテナハウスの拡張 axf:spread-page-master・axf:spread-region)。左右のページを並べた 1 枚の仮のページとして組み、
 * 領域の木にするときに左右の 2 枚のシートに分ける (design/spread-page-master.md)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Area, AreaTree, SheetArea } from '../src/types';
import { DEFAULT_FONTS, childrenOf, typesetFo } from '../src/index';
import { importXslFo } from '../src/xslfoImport';
import { trimMarkLines } from '../src/paint';
import { encodePngStored } from '../src/pixels';
import { createTypesetter } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions"';
const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const PT = 72 / 25.4;
/** 左右とも 100mm × 100mm、余白 10mm、下の柱 (region-after) 10mm。見開きのまたがる領域 spread は、上から 10mm〜40mm、左右の端から 10mm */
const MASTERS =
  `<fo:simple-page-master master-name="p" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body margin-bottom="10mm"/><fo:region-after extent="10mm"/></fo:simple-page-master>` +
  `<axf:spread-page-master master-name="s" axf:left-page-master-reference="p" axf:right-page-master-reference="p">` +
  `<axf:spread-region region-name="spread" margin-top="10mm" margin-left="10mm" margin-right="10mm" height="30mm"/></axf:spread-page-master>`;
const doc = (seq: string, extra = '') => `<?xml version="1.0"?><fo:root ${NS} xml:lang="ja" font-size="10pt"><fo:layout-master-set>${MASTERS}${extra}</fo:layout-master-set>${seq}</fo:root>`;
const footer = `<fo:static-content flow-name="xsl-region-after"><fo:block>p<fo:page-number/></fo:block></fo:static-content>`;

/** シートの字を、行 (y) ごとに、ページの左上からの x とともに集める */
const texts = (s: SheetArea) => {
  const rows = new Map<number, Array<{ x: number; t: string }>>();
  const rec = (a: Area, ox: number, oy: number) => {
    const x = ox + (a.x ?? 0);
    const y = oy + (a.y ?? 0);
    const b = a as unknown as { text?: string; padding?: { left: number; top: number }; border?: { left?: { width: number }; top?: { width: number } } };
    if (a.type === 'glyph') {
      const k = Math.round(y);
      rows.set(k, [...(rows.get(k) ?? []), { x, t: b.text ?? '' }]);
    }
    for (const c of childrenOf(a)) rec(c as Area, x + (b.border?.left?.width ?? 0) + (b.padding?.left ?? 0), y + (b.border?.top?.width ?? 0) + (b.padding?.top ?? 0));
  };
  rec({ ...s.page, x: 0, y: 0 } as unknown as Area, 0, 0);
  return [...rows.entries()].sort((p, q) => p[0] - q[0]).map(([y, g]) => ({ y, x: Math.min(...g.map((v) => v.x)), t: g.sort((p, q) => p.x - q.x).map((v) => v.t).join('') }));
};
const typeset = async (xml: string): Promise<AreaTree> => (await typesetFo(xml, { loadFont: loadCachedFont })).areaTree;

describe('axf:spread-page-master', () => {
  it('見開きは左右の 2 枚のシートになり、右のページの柱は次のページ番号で組む', async () => {
    const tree = await typeset(doc(`<fo:page-sequence master-reference="s" initial-page-number="2">${footer}<fo:flow flow-name="xsl-region-body"><fo:block>本文</fo:block></fo:flow></fo:page-sequence>`));
    expect(tree.sheets.length).toBe(2);
    expect(tree.sheets.map((s) => s.page.pageNumber)).toEqual([2, 3]);
    for (const s of tree.sheets) expect(s.page.width).toBeCloseTo(100 * PT, 3);
    const foot = (s: SheetArea) => texts(s).find((r) => /^p\d/.test(r.t));
    expect(foot(tree.sheets[0])?.t).toBe('p2');
    expect(foot(tree.sheets[1])?.t).toBe('p3');
    // 右のページの柱は、右のページの左上から同じ位置
    expect(foot(tree.sheets[1])!.x).toBeCloseTo(foot(tree.sheets[0])!.x, 1);
  });

  it('またがる領域の中身は、左右のページに分かれ、region-body は、またがる領域の下の矩形に縮む', async () => {
    const tree = await typeset(
      doc(`<fo:page-sequence master-reference="s"><fo:flow flow-name="spread"><fo:block text-align="justify" text-align-last="justify">左左左左左左左左左左左左右右右右右右右右右右右右</fo:block></fo:flow><fo:flow flow-name="xsl-region-body"><fo:block>本文</fo:block></fo:flow></fo:page-sequence>`),
    );
    const [l, r] = tree.sheets.map(texts);
    const sl = l.find((x) => x.t.includes('左'))!;
    // 左右のページに置かれた行 (どちらにも同じ行。用紙の端で切って描く)。右のページでは、左のページの幅だけ左へずれる
    const sr = r.find((x) => x.t.includes('右'))!;
    expect(sl.x).toBeCloseTo(10 * PT, 0);
    expect(sr.x).toBeCloseTo(10 * PT - 100 * PT, 0);
    // 本文は、またがる領域 (上から 40mm まで) の下から
    const body = l.find((x) => x.t === '本文')!;
    expect(body.y).toBeGreaterThan(40 * PT);
  });

  it('左右の region-body はつないで流し、左のページを埋めたら右のページへ進む', async () => {
    const paras = Array.from({ length: 40 }, (_, i) => `<fo:block>段落${i + 1}</fo:block>`).join('');
    const tree = await typeset(doc(`<fo:page-sequence master-reference="s"><fo:flow flow-name="xsl-region-body">${paras}</fo:flow></fo:page-sequence>`));
    const [l, r] = tree.sheets.slice(0, 2).map(texts);
    expect(l[0].t).toBe('段落1');
    // 右のページの本文は、左のページの続きから、右のページの左の余白の所に置く
    const n = l.filter((x) => x.t.startsWith('段落')).length;
    expect(r[0].t).toBe(`段落${n + 1}`);
    expect(r[0].x).toBeCloseTo(10 * PT, 0);
  });

  it('page-sequence-master の位置も 2 つ進む: 見開きへの参照 2 つで見開き 1 つ、その後に次のマスター', async () => {
    const psm = `<fo:page-sequence-master master-name="psm"><fo:single-page-master-reference master-reference="s"/><fo:single-page-master-reference master-reference="s"/><fo:repeatable-page-master-reference master-reference="p"/></fo:page-sequence-master>`;
    const paras = Array.from({ length: 60 }, (_, i) => `<fo:block>段落${i + 1}</fo:block>`).join('');
    const tree = await typeset(doc(`<fo:page-sequence master-reference="psm">${footer}<fo:flow flow-name="xsl-region-body">${paras}</fo:flow></fo:page-sequence>`, psm));
    expect(tree.sheets.length).toBeGreaterThan(2);
    expect(tree.sheets.map((s) => s.page.pageNumber)).toEqual(tree.sheets.map((_, i) => i + 1));
    // 3 ページ目からは、見開きでないマスター (柱の番号も続く)
    expect(texts(tree.sheets[2]).find((r) => /^p\d/.test(r.t))?.t).toBe('p3');
  });

  it('右のページに置いた id のリンクの飛び先とページ番号の参照は、右のページ', async () => {
    const paras = Array.from({ length: 15 }, (_, i) => `<fo:block>段落${i + 1}</fo:block>`).join('');
    const tree = await typeset(
      doc(`<fo:page-sequence master-reference="s" initial-page-number="2"><fo:flow flow-name="xsl-region-body"><fo:block id="a">先頭 <fo:page-number-citation ref-id="a"/> <fo:page-number-citation ref-id="b"/></fo:block>${paras}<fo:block id="b">右</fo:block></fo:flow></fo:page-sequence>`),
    );
    expect(tree.destinations?.a).toBe(0);
    expect(tree.sheets.length).toBe(2);
    expect(texts(tree.sheets[1]).some((r) => r.t === '右')).toBe(true);
    expect(tree.destinations?.b).toBe(1);
    expect(texts(tree.sheets[0])[0].t).toBe('先頭 2 3');
  });

  it('縦書きの見開きでも、右のページに置いた id のリンクの飛び先とページ番号の参照は、右のページ', async () => {
    // またがる領域の無い見開き (左右の region-body をつないで、右から左へ流す)
    const extra = `<axf:spread-page-master master-name="v" axf:left-page-master-reference="p" axf:right-page-master-reference="p"/>`;
    const paras = Array.from({ length: 30 }, () => `<fo:block>段落 あいうえおかきくけこ</fo:block>`).join('');
    const tree = await typeset(
      doc(
        `<fo:page-sequence master-reference="v" writing-mode="tb-rl" initial-page-number="2"><fo:flow flow-name="xsl-region-body"><fo:block id="a">先頭<fo:page-number-citation ref-id="b"/></fo:block>${paras}<fo:block id="b">終端</fo:block></fo:flow></fo:page-sequence>`,
        extra,
      ),
    );
    expect(tree.sheets.length).toBe(2);
    const has = (s: SheetArea, t: string) => texts(s).some((r) => r.t.includes(t));
    expect(has(tree.sheets[1], '終')).toBe(true);
    expect(tree.destinations?.a).toBe(0);
    expect(tree.destinations?.b).toBe(1);
    // 参照は右のページの番号 (3。数字は参照のほかに無い)
    expect(has(tree.sheets[0], '3')).toBe(true);
    expect(has(tree.sheets[0], '2')).toBe(false);
  });

  it('先頭から N ページで止める (maxPages) ときも、見開きの右のページを足し、見開きを 2 ページと数える', async () => {
    const extra = `<axf:spread-page-master master-name="v" axf:left-page-master-reference="p" axf:right-page-master-reference="p"/>`;
    const paras = Array.from({ length: 300 }, (_, i) => `<fo:block>段落${i + 1}</fo:block>`).join('');
    const xml = doc(`<fo:page-sequence master-reference="v">${footer}<fo:flow flow-name="xsl-region-body"><fo:block id="x">参照 <fo:page-number-citation ref-id="x"/></fo:block>${paras}</fo:flow></fo:page-sequence>`, extra);
    const full = await typeset(xml);
    expect(full.sheets.length).toBeGreaterThan(12);
    for (const n of [3, 4]) {
      const cut = (await typesetFo(xml, { loadFont: loadCachedFont, maxPages: n })).areaTree;
      expect(cut.truncated?.maxPages).toBe(n);
      expect(cut.sheets.map((s) => s.page.pageNumber)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
      // 中身は全体を組んだときと同じ (右のページの中身も抜けない)
      for (let k = 0; k < n; k++) expect(texts(cut.sheets[k]).map((r) => r.t)).toEqual(texts(full.sheets[k]).map((r) => r.t));
    }
  });

  it('force-page-count と odd-or-even は、見開きを 2 ページと数える', async () => {
    const tree = await typeset(
      doc(
        `<fo:page-sequence master-reference="s" initial-page-number="2" force-page-count="end-on-odd">${footer}<fo:flow flow-name="xsl-region-body"><fo:block>a</fo:block></fo:flow></fo:page-sequence>` +
          `<fo:page-sequence master-reference="p">${footer}<fo:flow flow-name="xsl-region-body"><fo:block>b</fo:block></fo:flow></fo:page-sequence>`,
      ),
    );
    // 見開き (2・3) の後は白ページを足さずに、次の page-sequence が 4 ページから
    expect(tree.sheets.map((s) => s.page.pageNumber)).toEqual([2, 3, 4]);
  });

  it('見開きの背景は、見開きの全体に 1 つ。左右のページのマスターが見つからなければ使わずに知らせる', async () => {
    const xml = doc(`<fo:page-sequence master-reference="b"><fo:flow flow-name="xsl-region-body"><fo:block>a</fo:block></fo:flow></fo:page-sequence>`, `<axf:spread-page-master master-name="b" axf:left-page-master-reference="p" axf:right-page-master-reference="p" background-color="#ff0000"/><axf:spread-page-master master-name="x" axf:left-page-master-reference="p" axf:right-page-master-reference="none"/>`);
    const tree = await typeset(xml);
    const bg = (s: SheetArea) => s.page.behindAreas.find((a) => a.backgroundColor === '#ff0000')!;
    expect(bg(tree.sheets[0]).x).toBeCloseTo(0, 3);
    expect(bg(tree.sheets[0]).width).toBeCloseTo(200 * PT, 3);
    expect(bg(tree.sheets[1]).x).toBeCloseTo(-100 * PT, 3);
    const im = importXslFo(xml, parse);
    expect(im.report.unsupported['axf:spread-page-master']).toBe(1);
  });
  it('右のページに置く、左右をまたぐ物の写しは、タグ付き PDF の飾りにし、リンクを外す (中身は左のページ)', async () => {
    const tree = await typeset(
      doc(`<fo:page-sequence master-reference="s"><fo:flow flow-name="spread"><fo:block text-align="center"><fo:basic-link external-destination="https://example.com/">見開きの中央をまたぐ見出し</fo:basic-link></fo:block></fo:flow><fo:flow flow-name="xsl-region-body"><fo:block>本文</fo:block></fo:flow></fo:page-sequence>`),
    );
    const lines = (s: SheetArea) => {
      const out: Area[] = [];
      const rec = (a: Area) => {
        if (a.type === 'line') out.push(a);
        else for (const c of childrenOf(a)) rec(c as Area);
      };
      for (const a of s.page.absoluteAreas) rec(a);
      return out;
    };
    const hasLink = (a: Area): boolean => !!a.link || childrenOf(a).some((c) => hasLink(c as Area));
    const [l] = lines(tree.sheets[0]);
    const [r] = lines(tree.sheets[1]);
    expect(l.artifact).toBeUndefined();
    expect(hasLink(l)).toBe(true);
    expect(r.artifact).toBe(true);
    expect(hasLink(r)).toBe(false);
  });

  it('region-body が右のページだけにある見開きの id は、右のページ', async () => {
    // またがる領域が左のページの全体を覆い、左のページの region-body を外す
    const extra = `<axf:spread-page-master master-name="r" axf:left-page-master-reference="p" axf:right-page-master-reference="p"><axf:spread-region region-name="cover" margin-right="100mm"/></axf:spread-page-master>`;
    const tree = await typeset(doc(`<fo:page-sequence master-reference="r" initial-page-number="2"><fo:flow flow-name="xsl-region-body"><fo:block id="a">右 <fo:page-number-citation ref-id="a"/></fo:block></fo:flow></fo:page-sequence>`, extra));
    expect(tree.sheets.length).toBe(2);
    expect(tree.destinations?.a).toBe(1);
    expect(texts(tree.sheets[1]).find((r) => r.t.startsWith('右'))?.t).toBe('右 3');
  });

  it('force-page-count の白ページに見開きのマスターが選ばれて偶奇を合わせられなければ、白ページを足さずに知らせる', async () => {
    const r = await typesetFo(doc(`<fo:page-sequence master-reference="s" initial-page-number="2" force-page-count="end-on-even">${footer}<fo:flow flow-name="xsl-region-body"><fo:block>a</fo:block></fo:flow></fo:page-sequence>`), { loadFont: loadCachedFont });
    // 見開きは 2 ページずつなので、最後を偶数にはできない (前は白ページの見開きを 2 つ足して、それでも合わなかった)
    expect(r.areaTree.sheets.map((s) => s.page.pageNumber)).toEqual([2, 3]);
    expect((r.diagnostics ?? []).filter((d) => d.code === 'layout/force-page-count-unmet')).toHaveLength(1);
    // 1 ページ目が見開きでなく、後ろが見開きの繰り返し: 偶数にできない
    const psm = `<fo:page-sequence-master master-name="m"><fo:single-page-master-reference master-reference="p"/><fo:repeatable-page-master-reference master-reference="s"/></fo:page-sequence-master>`;
    const r2 = await typesetFo(doc(`<fo:page-sequence master-reference="m" force-page-count="even">${footer}<fo:flow flow-name="xsl-region-body"><fo:block>一</fo:block></fo:flow></fo:page-sequence>`, psm), { loadFont: loadCachedFont });
    expect(r2.areaTree.sheets.map((s) => s.page.pageNumber)).toEqual([1]);
    expect((r2.diagnostics ?? []).filter((d) => d.code === 'layout/force-page-count-unmet')).toHaveLength(1);
  });

  it('数値の force-page-count の白ページに見開きのマスターを選んだら、右のページも足す', async () => {
    const r = await typesetFo(doc(`<fo:page-sequence master-reference="s" force-page-count="6">${footer}<fo:flow flow-name="xsl-region-body"><fo:block>a</fo:block></fo:flow></fo:page-sequence>`), { loadFont: loadCachedFont, compat: 'antenna' });
    expect(r.areaTree.sheets.map((s) => s.page.pageNumber)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(texts(r.areaTree.sheets[5]).find((x) => /^p\d/.test(x.t))?.t).toBe('p6');
  });

  it('またがる領域からあふれた中身は、見開きでないページに置かずに飛ばし、次の見開きに流す。見開きがもう来なければ止めて 1 件だけ知らせる', async () => {
    const spr = (n: number) => `<fo:flow flow-name="spread">${Array.from({ length: n }, (_, i) => `<fo:block>またがる${i}</fo:block>`).join('')}</fo:flow>`;
    const body = `<fo:flow flow-name="xsl-region-body"><fo:block>本文</fo:block></fo:flow>`;
    // 見開きの後は、見開きでないページの繰り返し: 収まらない中身は捨てて、region-flow-overflow を 1 件だけ (行ごとのエラーを出さない)
    const psm1 = `<fo:page-sequence-master master-name="m1"><fo:single-page-master-reference master-reference="s"/><fo:repeatable-page-master-reference master-reference="p"/></fo:page-sequence-master>`;
    const r1 = await typesetFo(doc(`<fo:page-sequence master-reference="m1">${footer}${spr(200)}${body}</fo:page-sequence>`, psm1), { loadFont: loadCachedFont });
    expect(r1.areaTree.sheets.map((s) => s.page.pageNumber)).toEqual([1, 2]);
    expect((r1.diagnostics ?? []).map((d) => d.code)).toEqual(['layout/region-flow-overflow']);
    // 見開きでないページを挟んで、また見開き: 挟んだページを飛ばして、後ろの見開きに続きを置く
    const psm2 = `<fo:page-sequence-master master-name="m2"><fo:single-page-master-reference master-reference="p"/><fo:repeatable-page-master-reference master-reference="s"/></fo:page-sequence-master>`;
    const r2 = await typesetFo(doc(`<fo:page-sequence master-reference="m2">${footer}${spr(12)}${body}</fo:page-sequence>`, psm2), { loadFont: loadCachedFont });
    expect(r2.diagnostics ?? []).toEqual([]);
    const sheets = r2.areaTree.sheets;
    expect(sheets.length).toBeGreaterThanOrEqual(5);
    const rows = sheets.map((s) => texts(s).map((r) => r.t).join('|'));
    // 1 ページ目 (見開きでない) には置かない。またがる0 は 2 ページ目 (見開きの左)、またがる11 も見開きのどこか
    expect(rows[0]).not.toContain('またがる');
    expect(rows[1]).toContain('またがる0');
    expect(rows.some((r, i) => i >= 3 && r.includes('またがる11'))).toBe(true);
  });

  it('またがる領域を含めてつないだ流れ (段組の組み) も、見開きでないページを飛ばし、見開きがもう来なければ止めて 1 件だけ知らせる', async () => {
    // 上に region-before (10mm) のあるページ q と、その見開き c。流れ x を、見開きのまたがる領域 spread と region-before につなぐ (flow-map)。
    // 見開きでは左右のページの region-before を段にしてつなぎ、見開きでないページ q には、その流れの領域が無い
    const masters =
      `<fo:simple-page-master master-name="q" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body margin-top="10mm" margin-bottom="10mm"/><fo:region-before extent="10mm"/><fo:region-after extent="10mm"/></fo:simple-page-master>` +
      `<axf:spread-page-master master-name="c" axf:left-page-master-reference="q" axf:right-page-master-reference="q">` +
      `<axf:spread-region region-name="spread" margin-top="30mm" margin-left="10mm" margin-right="10mm" height="20mm"/></axf:spread-page-master>`;
    const map =
      `<fo:flow-map flow-map-name="F"><fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="x"/></fo:flow-source-list>` +
      `<fo:flow-target-list><fo:region-name-specifier region-name-reference="spread"/><fo:region-name-specifier region-name-reference="xsl-region-before"/></fo:flow-target-list></fo:flow-assignment>` +
      `<fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="xsl-region-body"/></fo:flow-source-list>` +
      `<fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-body"/></fo:flow-target-list></fo:flow-assignment></fo:flow-map>`;
    const flows = (n: number) =>
      `<fo:flow flow-name="x">${Array.from({ length: n }, (_, i) => `<fo:block>つなぐ${i}</fo:block>`).join('')}</fo:flow>` +
      `<fo:flow flow-name="xsl-region-body"><fo:block>本文</fo:block></fo:flow>`;
    // 見開きの後は、見開きでないページの繰り返し: 収まらない中身は捨てて、region-flow-overflow を 1 件だけ (行ごとのエラーを出さない)
    const psm1 = `<fo:page-sequence-master master-name="m1"><fo:single-page-master-reference master-reference="c"/><fo:repeatable-page-master-reference master-reference="q"/></fo:page-sequence-master>`;
    const r1 = await typesetFo(doc(`<fo:page-sequence master-reference="m1" flow-map-reference="F">${footer}${flows(200)}</fo:page-sequence>`, masters + psm1 + map), { loadFont: loadCachedFont });
    expect(r1.areaTree.sheets.map((s) => s.page.pageNumber)).toEqual([1, 2]);
    expect((r1.diagnostics ?? []).map((d) => d.code)).toEqual(['layout/region-flow-overflow']);
    // 見開きでないページを挟んで、また見開き: 挟んだページを飛ばして、後ろの見開きに続きを置く (中身を捨てない)
    const psm2 = `<fo:page-sequence-master master-name="m2"><fo:single-page-master-reference master-reference="q"/><fo:repeatable-page-master-reference master-reference="c"/></fo:page-sequence-master>`;
    const r2 = await typesetFo(doc(`<fo:page-sequence master-reference="m2" flow-map-reference="F">${footer}${flows(16)}</fo:page-sequence>`, masters + psm2 + map), { loadFont: loadCachedFont });
    expect(r2.diagnostics ?? []).toEqual([]);
    const rows = r2.areaTree.sheets.map((s) => texts(s).map((r) => r.t).join('|'));
    expect(rows[0]).not.toContain('つなぐ');
    expect(rows[1]).toContain('つなぐ0');
    expect(rows.some((r, i) => i >= 3 && r.includes('つなぐ15'))).toBe(true);
  });

  it('fo:flow-map で、見開きのまたがる領域どうしをつなぐと、並びの順に埋める (2 つ目からの領域を外さない)', async () => {
    // 見開き c の、上のまたがる領域 a (10mm〜30mm) と下のまたがる領域 b (50mm〜70mm)。流れ x を a → b につなぐ
    const masters =
      `<axf:spread-page-master master-name="c" axf:left-page-master-reference="p" axf:right-page-master-reference="p">` +
      `<axf:spread-region region-name="a" margin-top="10mm" margin-left="10mm" margin-right="10mm" height="20mm"/>` +
      `<axf:spread-region region-name="b" margin-top="50mm" margin-left="10mm" margin-right="10mm" height="20mm"/></axf:spread-page-master>`;
    const map =
      `<fo:flow-map flow-map-name="F"><fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="x"/></fo:flow-source-list>` +
      `<fo:flow-target-list><fo:region-name-specifier region-name-reference="a"/><fo:region-name-specifier region-name-reference="b"/></fo:flow-target-list></fo:flow-assignment>` +
      `<fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="xsl-region-body"/></fo:flow-source-list>` +
      `<fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-body"/></fo:flow-target-list></fo:flow-assignment></fo:flow-map>`;
    const x = `<fo:flow flow-name="x">${Array.from({ length: 8 }, (_, i) => `<fo:block>つなぐ${i}</fo:block>`).join('')}</fo:flow>`;
    const r = await typesetFo(doc(`<fo:page-sequence master-reference="c" flow-map-reference="F">${footer}${x}<fo:flow flow-name="xsl-region-body"><fo:block>本文</fo:block></fo:flow></fo:page-sequence>`, masters + map), { loadFont: loadCachedFont });
    expect(r.diagnostics ?? []).toEqual([]);
    // a に 4 行、b に 4 行: 1 つの見開き (2 シート) に収まり、a からあふれた中身は、同じ見開きの b に続く (直す前は b を外し、次の見開きの a に置いた)
    expect(r.areaTree.sheets.length).toBe(2);
    const rows = texts(r.areaTree.sheets[0]);
    const at = (t: string) => rows.find((v) => v.t.includes(t))?.y;
    expect(at('つなぐ0')!).toBeLessThan(30 * PT);
    expect(at('つなぐ7')!).toBeGreaterThan(50 * PT);
    expect(at('つなぐ7')!).toBeLessThan(70 * PT);
  });

  it('axf:printer-marks の crop-trim は仕上がりの線だけの角のトンボ、cross-registration は円を重ねたセンタートンボ', async () => {
    const pm = (marks: string) =>
      `<?xml version="1.0"?><fo:root ${NS}><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" axf:bleed="3mm" axf:printer-marks="${marks}"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block>a</fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const full = (await typeset(pm('crop cross'))).sheets[0];
    const trim = (await typeset(pm('crop-trim cross-registration'))).sheets[0];
    expect(trim.cornerMarksTrimOnly).toBe(true);
    expect(trim.centerMarkCircle).toBe(true);
    // 角は 4 か所 × 4 本 → 4 か所 × 2 本。センタートンボは 4 か所に、48 の辺の円が足される
    expect(trimMarkLines(full).length).toBe(16 + 8);
    expect(trimMarkLines(trim).length).toBe(8 + 8 + 4 * 48);
    expect(importXslFo(pm('crop-trim cross-circle'), parse).report.unsupported).toEqual({});
  });

  it('背景の画像の大きさは、画像に書かれた解像度で決める (fo:external-graphic と同じ)', async () => {
    const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    const crc = (b: Uint8Array) => {
      let c = ~0;
      for (const x of b) {
        c ^= x;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
      }
      return ~c >>> 0;
    };
    // 192 × 192 画素、192dpi (1 インチ = 72pt 角)
    const b = encodePngStored({ width: 192, height: 192, rgba: new Uint8Array(192 * 192 * 4).fill(200) } as never);
    const body = new Uint8Array([...'pHYs'].map((c) => c.charCodeAt(0)).concat(be32(7559), be32(7559), [1]));
    const png = new Uint8Array([...b.subarray(0, 33), ...be32(9), ...body, ...be32(crc(body)), ...b.subarray(33)]);
    const xml = `<?xml version="1.0"?><fo:root ${NS}><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block-container height="40mm" background-image="a.png" background-repeat="no-repeat"><fo:block/></fo:block-container></fo:flow></fo:page-sequence></fo:root>`;
    const t = await createTypesetter({ loadFont: loadCachedFont });
    const tree = (await t.typeset(xml, { kind: 'fo', files: [{ name: 'a.png', data: png }] })).areaTree;
    let bg: { width: number; height: number } | undefined;
    const rec = (a: Area) => {
      if (a.backgroundImage) bg = a.backgroundImage;
      for (const c of childrenOf(a)) rec(c as Area);
    };
    rec(tree.sheets[0].page.regionBody);
    expect(bg!.width).toBeCloseTo(72, 1);
    expect(bg!.height).toBeCloseTo(72, 1);
    expect('intrinsicFromImage' in bg!).toBe(false);
  });
});
