/**
 * fo:flow-map の一式と、本文でない領域への流れ。
 * XSL 1.1 §6.4.1.4 (Flows and Flow Mapping)・§6.4.22 fo:flow-map・§6.4.23 fo:flow-assignment・§6.4.24 fo:flow-source-list・
 * §6.4.25 fo:flow-name-specifier・§6.4.26 fo:flow-target-list・§6.4.27 fo:region-name-specifier・§7.27.18〜§7.27.21
 * (flow-map-name・flow-map-reference・flow-name-reference・region-name-reference)。https://www.w3.org/TR/xsl11/
 * - 1 つの割り当ての流れの並びは、つないで 1 つの流れにする
 * - 本文でない領域 (region-start など) へ割り当てた流れは、その領域で本文と別にページを送って組み、同じ順のページに重ねる
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';
import { makeEngine } from './helpers';
import type { Area } from '../src/types';

let E: Awaited<ReturnType<typeof makeEngine>>;
beforeAll(async () => {
  E = await makeEngine();
});

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
const lms = (map = '') =>
  `<fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="30mm" margin="5mm">` +
  `<fo:region-body margin-left="40mm"/><fo:region-start extent="35mm"/></fo:simple-page-master>${map}</fo:layout-master-set>`;
const blocks = (tag: string, n: number) => Array.from({ length: n }, (_, k) => `<fo:block>${tag}${k + 1}</fo:block>`).join('');
const fo = (flows: string, map = '', ref = '') => `<?xml version="1.0"?><fo:root ${NS} font-size="10pt" line-height="12pt">${lms(map)}<fo:page-sequence master-reference="m"${ref ? ` flow-map-reference="${ref}"` : ''}>${flows}</fo:page-sequence></fo:root>`;
const flow = (name: string, body: string) => `<fo:flow flow-name="${name}">${body}</fo:flow>`;

/** ページごとの、字の並び (本文と、絶対配置の箱) と、その最初の字の x (pt) */
const texts = (a: Area): string => {
  const g = a as unknown as { type: string; text?: string; children?: Area[] };
  if (g.type === 'glyph') return g.text ?? '';
  return (g.children ?? []).map(texts).join('');
};
const pages = (src: string) => {
  const r = importXslFo(src, parse, { compat: 'spec' });
  const t = E.engine.layout(r.document);
  return {
    report: r.report,
    warnings: t.warnings ?? [],
    pages: t.sheets.map((s) => ({ body: texts(s.page.regionBody), side: s.page.absoluteAreas.map(texts).join(''), sideX: s.page.absoluteAreas.map((a) => a.x) })),
  };
};

describe('fo:flow-map の読み込み', () => {
  it('flow-map-reference の割り当てで、2 つの流れをつないで本文へ流し、別の流れを region-start へ流す', () => {
    const map = `<fo:flow-map flow-map-name="fm">` +
      `<fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="a"/><fo:flow-name-specifier flow-name-reference="b"/></fo:flow-source-list>` +
      `<fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-body"/></fo:flow-target-list></fo:flow-assignment>` +
      `<fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="notes"/></fo:flow-source-list>` +
      `<fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-start"/></fo:flow-target-list></fo:flow-assignment></fo:flow-map>`;
    const r = importXslFo(fo(flow('b', '<fo:block>BBB</fo:block>') + flow('notes', '<fo:block>NNN</fo:block>') + flow('a', '<fo:block>AAA</fo:block>'), map, 'fm'), parse, { compat: 'spec' });
    const seq = r.document.sequences[0];
    // 流れの並び (fo:flow-source-list の順) でつなぐ。書いた fo:flow の順ではない
    const body = JSON.stringify(seq.flow.children);
    expect(body.indexOf('AAA')).toBeGreaterThan(-1);
    expect(body.indexOf('AAA')).toBeLessThan(body.indexOf('BBB'));
    expect(body).not.toContain('NNN');
    expect(seq.regionFlows?.map((f) => f.region)).toEqual(['xsl-region-start']);
    expect(JSON.stringify(seq.regionFlows)).toContain('NNN');
    // 領域の矩形 (mm) をページマスターに書く: region-start は、ページの余白 5mm の内側の幅 35mm
    const rs = seq.master.regions?.["xsl-region-start"];
    expect([rs?.x, rs?.y, rs?.width, rs?.height].map((v) => Math.round((v ?? 0) * 1000) / 1000)).toEqual([5, 5, 35, 20]);
    expect(r.report.unsupported).toEqual({});
    expect(r.report.notes).toEqual([]);
  });

  it('割り当ての無い fo:flow は、読み込みの報告に数える。fo:flow-map の名前が合わなければ、暗黙の割り当てにして注意に出す', () => {
    const map = `<fo:flow-map flow-map-name="fm"><fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="a"/></fo:flow-source-list>` +
      `<fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-body"/></fo:flow-target-list></fo:flow-assignment></fo:flow-map>`;
    const a = importXslFo(fo(flow('a', '<fo:block>AAA</fo:block>') + flow('z', '<fo:block>ZZZ</fo:block>'), map, 'fm'), parse, { compat: 'spec' });
    expect(JSON.stringify(a.document.sequences[0].flow.children)).toContain('AAA');
    expect(a.report.unsupported).toEqual({ 'flow:z': 1 });
    const b = importXslFo(fo(flow('xsl-region-body', '<fo:block>AAA</fo:block>'), map, 'nothing'), parse, { compat: 'spec' });
    expect(JSON.stringify(b.document.sequences[0].flow.children)).toContain('AAA');
    expect(b.report.notes).toEqual(['flow-map-reference "nothing" に合う fo:flow-map が無いので、各 fo:flow を、flow-name と同じ名前の領域へ流しました']);
  });

  it('region-body と、region-body でない領域をつなぐ並びは、本文の流れのつなぎにする (組みは test/foRegionChain.test.ts)', () => {
    const map = `<fo:flow-map flow-map-name="fm"><fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="a"/></fo:flow-source-list>` +
      `<fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-body"/><fo:region-name-specifier region-name-reference="xsl-region-start"/></fo:flow-target-list></fo:flow-assignment></fo:flow-map>`;
    const r = importXslFo(fo(flow('a', '<fo:block>AAA</fo:block>'), map, 'fm'), parse, { compat: 'spec' });
    const seq = r.document.sequences[0];
    expect(JSON.stringify(seq.flow.children)).toContain('AAA');
    expect(r.report.notes ?? []).toEqual([]);
    // 囲む矩形 (region-start の左端 5mm から region-body の右端 95mm) を本文にし、領域ごとの矩形を段にする
    expect(seq.master.margins.left).toBeCloseTo(5, 3);
    expect(seq.master.bodyChain?.map((c) => Math.round(c.x))).toEqual([40, 0]);
    expect(seq.master.columns?.count).toBe(2);
  });
});

describe('本文でない領域へ流す流れの組版', () => {
  it('region-start の流れは、本文と別にページを送り、同じ順のページの region-start の位置に置く', () => {
    // 本文は 2 ページ (1 ページに 4 行)、region-start の流れは 3 ページ分: 3 ページ目は、本文の無いページを足す
    const r = pages(fo(flow('xsl-region-body', blocks('B', 6)) + flow('xsl-region-start', blocks('S', 10))));
    expect(r.pages.length).toBe(3);
    expect(r.pages[0].body).toBe('B1B2B3B4');
    expect(r.pages[1].body).toBe('B5B6');
    expect(r.pages[2].body).toBe('');
    expect(r.pages.map((p) => p.side)).toEqual(['S1S2S3S4', 'S5S6S7S8', 'S9S10']);
    // region-start の左端 (5mm)
    for (const p of r.pages) expect(Math.round(p.sideX[0] * 100) / 100).toBeCloseTo((5 * 72) / 25.4, 1);
    expect(r.warnings).toEqual([]);
  });

  it('流れの id へのページ番号の参照は、重ねたページの番号を引く', () => {
    const r = pages(fo(flow('xsl-region-body', '<fo:block>p.<fo:page-number-citation ref-id="s9"/></fo:block>') + flow('xsl-region-start', blocks('S', 8) + '<fo:block id="s9">S9</fo:block>')));
    expect(r.pages.length).toBe(3);
    expect(r.pages[0].body).toBe('p.3');
  });
});

describe('fo:static-content の割り当て', () => {
  it('fo:flow-map で fo:static-content を、flow-name と違う名前の領域に置く (§6.4.24)', () => {
    const map = `<fo:flow-map flow-map-name="fm">` +
      `<fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="main"/></fo:flow-source-list>` +
      `<fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-body"/></fo:flow-target-list></fo:flow-assignment>` +
      `<fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="head"/></fo:flow-source-list>` +
      `<fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-start"/></fo:flow-target-list></fo:flow-assignment></fo:flow-map>`;
    const r = pages(fo(`<fo:static-content flow-name="head"><fo:block>HEAD</fo:block></fo:static-content>` + flow('main', '<fo:block>BODY</fo:block>'), map, 'fm'));
    expect(r.pages.map((p) => [p.body, p.side])).toEqual([['BODY', 'HEAD']]);
    expect(r.report.unsupported).toEqual({});
  });
});

describe('回した領域への流れ (reference-orientation。§7.21.3)', () => {
  it('region-start の reference-orientation="90" の領域へ流す流れは、回した領域の中に組む (報告しない)', () => {
    const src = (ro: string) =>
      `<?xml version="1.0"?><fo:root ${NS} font-size="10pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="60mm" margin="5mm">` +
      `<fo:region-body margin-left="25mm"/><fo:region-start extent="20mm" ${ro}/></fo:simple-page-master>` +
      `<fo:flow-map flow-map-name="f"><fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="side"/></fo:flow-source-list><fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-start"/></fo:flow-target-list></fo:flow-assignment>` +
      `<fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="xsl-region-body"/></fo:flow-source-list><fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-body"/></fo:flow-target-list></fo:flow-assignment></fo:flow-map></fo:layout-master-set>` +
      `<fo:page-sequence master-reference="m" flow-map-reference="f"><fo:flow flow-name="side"><fo:block>abc</fo:block></fo:flow><fo:flow flow-name="xsl-region-body"><fo:block>x</fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const r = importXslFo(src('reference-orientation="90"'), parse, { compat: 'spec' });
    expect(r.report.notes ?? []).toEqual([]);
    const t = E.engine.layout(r.document);
    // 領域の箱が回っている (Area の orientation)
    const rots: number[] = [];
    const walk = (a: Area) => {
      const g = a as unknown as { orientation?: number; children?: Area[] };
      if (g.orientation) rots.push(g.orientation);
      for (const c of g.children ?? []) walk(c);
    };
    for (const a of t.sheets[0].page.absoluteAreas ?? []) walk(a);
    expect(rots).toContain(90);
  });
});
