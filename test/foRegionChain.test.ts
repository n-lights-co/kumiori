/**
 * 本文の流れを 2 つ以上の region-body につないで流す (XSL 1.1 §6.4.13・§6.4.22〜§6.4.27。design/region-chaining.md):
 * 1 ページの中で、fo:flow-target-list の順に領域 (と、その段) を埋め、埋まったら次のページの最初の領域へ進む。https://www.w3.org/TR/xsl11/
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
const blocks = (n: number) => Array.from({ length: n }, (_, k) => `<fo:block line-height="12pt">P${k + 1}</fo:block>`).join('');
const fo = (targets: string[], col2 = '', n = 12, body = '') =>
  `<?xml version="1.0"?><fo:root ${NS} font-size="10pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="60mm" margin="5mm">` +
  `<fo:region-body region-name="a" margin-right="50mm" margin-bottom="20mm"/><fo:region-body region-name="b" margin-left="50mm" ${col2}/></fo:simple-page-master>` +
  `<fo:flow-map flow-map-name="F"><fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="xsl-region-body"/></fo:flow-source-list><fo:flow-target-list>` +
  targets.map((t) => `<fo:region-name-specifier region-name-reference="${t}"/>`).join('') +
  `</fo:flow-target-list></fo:flow-assignment></fo:flow-map></fo:layout-master-set>` +
  `<fo:page-sequence master-reference="m" flow-map-reference="F"><fo:flow flow-name="xsl-region-body">${body || blocks(n)}</fo:flow></fo:page-sequence></fo:root>`;
/** ページごとの、段落の名前と x・y (pt。ページの左上から) */
const run = (targets: string[], col2 = '', n = 12) => {
  const r = importXslFo(fo(targets, col2, n), parse, { compat: 'spec' });
  const t = E.engine.layout(r.document);
  return {
    notes: r.report.notes ?? [],
    pages: t.sheets.map((sh) => {
      const out: Array<{ p: string; x: number; y: number }> = [];
      const walk = (a: Area, x0: number, y0: number, line: { s: string; x: number; y: number } | undefined) => {
        const g = a as unknown as { type: string; x: number; y: number; text?: string; children?: Area[] };
        const x = x0 + (g.x ?? 0);
        const y = y0 + (g.y ?? 0);
        if (g.type === 'line') {
          const l = { s: '', x, y };
          for (const c of g.children ?? []) walk(c, x, y, l);
          out.push({ p: l.s, x: l.x, y: l.y });
          return;
        }
        if (g.type === 'glyph' && line) line.s += g.text ?? '';
        for (const c of g.children ?? []) walk(c, x, y, line);
      };
      walk(sh.page.regionBody, 0, 0, undefined);
      return out;
    }),
  };
};
const MM = 72 / 25.4;

describe('region-body のつなぎ', () => {
  it('1 つ目の領域を埋めてから 2 つ目の領域へ、埋まったら次のページへ進む (報告しない)', () => {
    const r = run(['a', 'b']);
    expect(r.notes).toEqual([]);
    const p1 = r.pages[0];
    // 領域 a (左上。高さ 60 − 10 − 20 = 30mm = 85pt で 7 行) と、領域 b (右。高さ 50mm = 141pt で 11 行)
    const inA = p1.filter((l) => l.x < 50 * MM);
    const inB = p1.filter((l) => l.x >= 50 * MM);
    expect(inA.map((l) => l.p)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7']);
    expect(inB[0].p).toBe('P8');
    expect(inB[0].y).toBeCloseTo(5 * MM, 1);
    expect(r.pages.length).toBe(1);
  });
  it('並びの順に埋める (b を先に書けば、b から)', () => {
    const r = run(['b', 'a']);
    const inB = r.pages[0].filter((l) => l.x >= 50 * MM);
    expect(inB[0].p).toBe('P1');
  });
  it('領域の段組も、つなぎの中の段として順に埋める', () => {
    const r = run(['a', 'b'], 'column-count="2" column-gap="2mm"', 40);
    const p1 = r.pages[0];
    const firstB = p1.find((l) => l.x >= 50 * MM)!;
    // b (左端 55mm、幅 40mm) の 2 段目は、b の左端から (40mm − 2mm) / 2 + 2mm = 21mm
    const secondCol = p1.find((l) => l.x >= 75 * MM)!;
    expect(firstB.p).toBe('P8');
    expect(secondCol.p).toBe(`P${8 + 11}`);
    expect(r.pages.length).toBe(2);
    expect(r.pages[1][0].p).toBe(`P${8 + 22}`);
  });
});

describe('つないだ領域の脚注と向き (D-179)', () => {
  it('脚注は、参照を置いた領域の下に置く (§6.12.3)', () => {
    const fn = (k: number, t: string) => `<fo:block line-height="12pt">P${k}<fo:footnote><fo:inline>*</fo:inline><fo:footnote-body><fo:block>${t}</fo:block></fo:footnote-body></fo:footnote></fo:block>`;
    const body = [blocks(2), fn(3, 'FA'), blocks(4).replace(/P(\d+)/g, (_m, d) => `Q${d}`), fn(9, 'FB')].join('');
    const r = importXslFo(fo(['a', 'b'], '', 12, body), parse, { compat: 'spec' });
    const t = E.engine.layout(r.document);
    const pos: Record<string, { x: number; y: number }> = {};
    const walk = (a: Area, x0: number, y0: number) => {
      const g = a as unknown as { type: string; x: number; y: number; text?: string; children?: Area[] };
      const x = x0 + (g.x ?? 0);
      const y = y0 + (g.y ?? 0);
      if (g.type === 'glyph' && g.text && /^F/.test(g.text) && !pos[g.text]) pos[g.text] = { x, y };
      if (g.type === 'line') {
        let s2 = '';
        const collect = (c: Area) => {
          const cg = c as unknown as { type: string; text?: string; children?: Area[] };
          if (cg.type === 'glyph') s2 += cg.text ?? '';
          for (const cc of cg.children ?? []) collect(cc);
        };
        collect(a);
        if (/^F[AB]/.test(s2)) pos[s2.slice(0, 2)] = { x, y };
      }
      for (const c of g.children ?? []) walk(c, x, y);
    };
    walk(t.sheets[0].page.regionBody, 0, 0);
    // (ページの左上から) FA は領域 a (左。上端 5mm・下端 35mm) の下端の近く、FB は領域 b (右。下端 55mm) の下端の近く
    expect(pos.FA.x).toBeLessThan(50 * MM);
    expect(pos.FA.y).toBeGreaterThan(25 * MM);
    expect(pos.FA.y).toBeLessThan(35 * MM);
    expect(pos.FB.x).toBeGreaterThan(54 * MM);
    expect(pos.FB.y).toBeGreaterThan(40 * MM);
  });
  it('向きの違う region-body をつないだときは、最初の領域の向きで組み、知らせる', () => {
    const r = run(['a', 'b'], 'writing-mode="tb-rl"');
    expect(r.notes).toEqual(['fo:flow-target-list でつないだ region-body の書字方向・reference-orientation が違うので、最初の領域の向きで組みました']);
    expect(r.pages[0][0].p).toBe('P1');
  });
});

