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

  it('force-page-count の白ページに見開きのマスターを選んだら、右のページも足す', async () => {
    const tree = await typeset(doc(`<fo:page-sequence master-reference="s" initial-page-number="2" force-page-count="end-on-even">${footer}<fo:flow flow-name="xsl-region-body"><fo:block>a</fo:block></fo:flow></fo:page-sequence>`));
    // 見開きは 2 ページずつなので、最後を偶数にはできない (2 回まで白ページの見開きを足して止める)
    expect(tree.sheets.map((s) => s.page.pageNumber)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(texts(tree.sheets[5]).find((r) => /^p\d/.test(r.t))?.t).toBe('p7');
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
