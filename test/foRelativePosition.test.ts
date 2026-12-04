/**
 * relative-position="relative" (XSL 1.1 §7.13.5) の、fo:block 以外の要素 (行内の要素・コンテナー・表) と縦書き:
 * 組んだ後で箱を動かし、前後の配置は変えない。https://www.w3.org/TR/xsl11/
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
const imp = (body: string, wm = '') =>
  importXslFo(
    `<?xml version="1.0"?><fo:root ${NS} font-size="10pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body ${wm}/></fo:simple-page-master></fo:layout-master-set>` +
      `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`,
    parse,
    { compat: 'spec' },
  );
/** 字ごとの、ページの上の位置 (pt) */
const glyphs = (body: string, wm = '') => {
  const r = imp(body, wm);
  const t = E.engine.layout(r.document);
  const out: Record<string, { x: number; y: number }> = {};
  const walk = (a: Area, x0: number, y0: number) => {
    const g = a as unknown as { type: string; x: number; y: number; text?: string; children?: Area[] };
    const x = x0 + (g.x ?? 0);
    const y = y0 + (g.y ?? 0);
    if (g.type === 'glyph' && g.text) out[g.text] = { x, y };
    for (const c of g.children ?? []) walk(c, x, y);
  };
  walk(t.sheets[0].page.regionBody, 0, 0);
  return { out, report: r.report.unsupported, tree: t };
};

describe('relative-position (fo:block 以外)', () => {
  it('fo:inline: 字を動かし、後ろの字の位置は変えない', () => {
    const a = glyphs('<fo:block>x<fo:inline>a</fo:inline>z</fo:block>').out;
    const r = glyphs('<fo:block>x<fo:inline relative-position="relative" left="3pt" top="2pt">a</fo:inline>z</fo:block>');
    expect(r.report).toEqual({});
    expect(r.out.a.x - a.a.x).toBeCloseTo(3, 3);
    expect(r.out.a.y - a.a.y).toBeCloseTo(2, 3);
    expect(r.out.z).toEqual(a.z);
    // right・bottom は逆の向き
    const rb = glyphs('<fo:block>x<fo:inline relative-position="relative" right="3pt" bottom="2pt">a</fo:inline>z</fo:block>').out;
    expect(rb.a.x - a.a.x).toBeCloseTo(-3, 3);
    expect(rb.a.y - a.a.y).toBeCloseTo(-2, 3);
  });
  it('fo:block-container: 箱を動かし、後ろのブロックの位置は変えない', () => {
    const a = glyphs('<fo:block-container><fo:block>a</fo:block></fo:block-container><fo:block>z</fo:block>').out;
    const r = glyphs('<fo:block-container relative-position="relative" left="5pt" top="4pt"><fo:block>a</fo:block></fo:block-container><fo:block>z</fo:block>');
    expect(r.report).toEqual({});
    expect(r.out.a.x - a.a.x).toBeCloseTo(5, 3);
    expect(r.out.a.y - a.a.y).toBeCloseTo(4, 3);
    expect(r.out.z).toEqual(a.z);
  });
  it('縦書きの fo:block も、物理の向き (left・top) に動かす', () => {
    const vert = 'writing-mode="tb-rl"';
    const a = glyphs('<fo:block>あ</fo:block><fo:block>い</fo:block>', vert).out;
    const r = glyphs('<fo:block relative-position="relative" left="5pt" top="4pt">あ</fo:block><fo:block>い</fo:block>', vert);
    expect(r.report).toEqual({});
    expect(r.out['あ'].x - a['あ'].x).toBeCloseTo(5, 3);
    expect(r.out['あ'].y - a['あ'].y).toBeCloseTo(4, 3);
    expect(r.out['い']).toEqual(a['い']);
  });
});

describe('z-index の重なりの順 (§7.30.18・§5.4.5)', () => {
  /** コンテナの中の箱の字の、描く順 */
  const order = (body: string) => {
    const r = imp(body);
    const t = E.engine.layout(r.document);
    const out: string[] = [];
    const walk = (a: Area) => {
      const g = a as unknown as { type: string; text?: string; children?: Area[] };
      if (g.type === 'glyph' && g.text) out.push(g.text);
      for (const c of g.children ?? []) walk(c);
    };
    walk(t.sheets[0].page.regionBody);
    for (const a of t.sheets[0].page.absoluteAreas ?? []) walk(a);
    return { out, report: r.report.unsupported };
  };
  const abs = (z: string, t: string) => `<fo:block-container absolute-position="absolute" top="0pt" left="0pt" width="20pt" ${z}><fo:block>${t}</fo:block></fo:block-container>`;
  it('コンテナの中: 負の値の箱は中身より先 (背面)、正の値の箱は値の小さいものから。報告しない', () => {
    const r = order(`<fo:block-container height="40pt">${abs('z-index="2"', 'A')}${abs('z-index="1"', 'B')}${abs('z-index="-1"', 'C')}<fo:block>D</fo:block></fo:block-container>`);
    expect(r.out).toEqual(['C', 'D', 'B', 'A']);
    expect(r.report).toEqual({});
  });
  it('ページの絶対配置の箱も、値の小さいものから描く', () => {
    expect(order(`${abs('z-index="2"', 'A')}${abs('z-index="1"', 'B')}<fo:block>D</fo:block>`).out).toEqual(['D', 'B', 'A']);
  });
  it('fo:inline の中の fo:inline-container は、1 度だけずれ、行と後ろのブロックを動かさない', () => {
    const body = (rel: string) => `<fo:block>ab<fo:inline ${rel}>XY<fo:inline-container width="20pt"><fo:block>I</fo:block></fo:inline-container>Z</fo:inline>cd</fo:block><fo:block>n</fo:block>`;
    const a = glyphs(body('')).out;
    const r = glyphs(body('relative-position="relative" left="30pt" top="50pt"')).out;
    // 前後の字と後ろのブロックは動かない
    for (const k of ['a', 'd', 'n']) {
      expect(r[k].x, k).toBeCloseTo(a[k].x, 3);
      expect(r[k].y, k).toBeCloseTo(a[k].y, 3);
    }
    // ずらした行内の要素の字とコンテナーの中の字は、(30, 50) だけ動く
    for (const k of ['X', 'Z', 'I']) {
      expect(r[k].x - a[k].x, k).toBeCloseTo(30, 3);
      expect(r[k].y - a[k].y, k).toBeCloseTo(50, 3);
    }
  });
});

