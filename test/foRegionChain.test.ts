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
  it('同じ領域の名前を 2 度書いても、同じ領域に 2 回流さない (2 度目は飛ばして知らせる)', () => {
    const a = run(['a', 'b']);
    const r = importXslFo(fo(['a', 'b', 'a'], '', 12), parse, { compat: 'spec' });
    expect(Object.keys(r.report.unsupported).join()).toContain('fo:flow-target-list');
    const dup = run(['a', 'b', 'a']);
    // 字の重なりが無く、つながり方は 2 度目を書かないものと同じ
    expect(dup.pages).toEqual(a.pages);
  });
  it('つないだ領域の流れの span="all" は、組まずに知らせる (段の区切りの後の段が、領域の矩形からはみ出さない)', () => {
    const body = `<fo:block span="all" line-height="12pt">S</fo:block>${blocks(30)}`;
    const r = importXslFo(fo(['a', 'b'], 'column-count="2"', 0, body), parse, { compat: 'spec' });
    expect(Object.keys(r.report.unsupported).join()).toContain('span="all"');
    const t = E.engine.layout(r.document);
    expect(JSON.stringify(t.diagnostics ?? [])).not.toContain('line-overflow');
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


describe('region-body でない領域へのつなぎ', () => {
  // 100mm × 60mm、余白 5mm。region-before (高さ 15mm)・region-after (高さ 15mm)・region-body (上下 15mm を空ける)
  const doc = (targets: string[], flows: string, extra = '') =>
    `<?xml version="1.0"?><fo:root ${NS} font-size="10pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="60mm" margin="5mm">` +
    `<fo:region-body margin-top="15mm" margin-bottom="15mm"/><fo:region-before extent="15mm" ${extra}/><fo:region-after extent="15mm"/></fo:simple-page-master>` +
    `<fo:flow-map flow-map-name="F"><fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="x"/></fo:flow-source-list><fo:flow-target-list>` +
    targets.map((t) => `<fo:region-name-specifier region-name-reference="${t}"/>`).join('') +
    `</fo:flow-target-list></fo:flow-assignment>` +
    `<fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="y"/></fo:flow-source-list><fo:flow-target-list><fo:region-name-specifier region-name-reference="xsl-region-body"/></fo:flow-target-list></fo:flow-assignment>` +
    `</fo:flow-map></fo:layout-master-set><fo:page-sequence master-reference="m" flow-map-reference="F">${flows}</fo:page-sequence></fo:root>`;
  /** ページごとの、行の字と y (pt。ページの上から。本文と、絶対配置の箱の中) */
  const lines = (src: string) => {
    const r = importXslFo(src, parse, { compat: 'spec' });
    const t = E.engine.layout(r.document);
    return {
      notes: r.report.notes ?? [],
      pages: t.sheets.map((sh) => {
        const out: Array<{ p: string; y: number }> = [];
        const walk = (a: Area, x0: number, y0: number) => {
          const g = a as unknown as { type: string; x: number; y: number; text?: string; children?: Area[] };
          const x = x0 + (g.x ?? 0);
          const y = y0 + (g.y ?? 0);
          if (g.type === 'line') {
            let s2 = '';
            const collect = (c: Area) => {
              const cg = c as unknown as { type: string; text?: string; children?: Area[] };
              if (cg.type === 'glyph') s2 += cg.text ?? '';
              for (const cc of cg.children ?? []) collect(cc);
            };
            collect(a);
            out.push({ p: s2, y });
            return;
          }
          for (const c of g.children ?? []) walk(c, x, y);
        };
        walk(sh.page.regionBody, 0, 0);
        for (const ab of sh.page.absoluteAreas) walk(ab, 0, 0);
        return out;
      }),
    };
  };
  const flowOf = (name: string, tag: string, n: number) => `<fo:flow flow-name="${name}">${Array.from({ length: n }, (_, k) => `<fo:block line-height="12pt">${tag}${k + 1}</fo:block>`).join('')}</fo:flow>`;

  it('region-body から region-after へ: 本文を埋めてから region-after へ、埋まったら次のページへ (報告しない)', () => {
    const r = lines(doc(['xsl-region-body', 'xsl-region-after'], flowOf('x', 'P', 12)).replace(/<fo:flow-assignment><fo:flow-source-list><fo:flow-name-specifier flow-name-reference="y"\/>.*?<\/fo:flow-assignment>/, ''));
    expect(r.notes).toEqual([]);
    const p1 = r.pages[0];
    // 本文 (上端 20mm・高さ 20mm = 56.7pt で 4 行)、region-after (上端 40mm・高さ 15mm = 42.5pt で 3 行)
    expect(p1.map((l) => l.p)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7']);
    expect(p1[0].y).toBeGreaterThan(19 * MM);
    expect(p1[0].y).toBeLessThan(22 * MM);
    expect(p1[4].y).toBeGreaterThan(39 * MM);
    expect(p1[4].y).toBeLessThan(42 * MM);
    expect(r.pages[1][0].p).toBe('P8');
  });
  it('region-body でない領域だけのつなぎ (region-before から region-after へ): 本文と別にページを送り、領域を順に埋める', () => {
    const r = lines(doc(['xsl-region-before', 'xsl-region-after'], flowOf('y', 'B', 2) + flowOf('x', 'S', 8)));
    expect(r.notes).toEqual([]);
    const p1 = r.pages[0];
    const s1 = p1.filter((l) => l.p.startsWith('S'));
    expect(s1.map((l) => l.p)).toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6']);
    // S1〜S3 は region-before (上端 5mm)、S4〜S6 は region-after (上端 40mm)
    expect(s1[0].y).toBeLessThan(8 * MM);
    expect(s1[3].y).toBeGreaterThan(39 * MM);
    expect(p1.filter((l) => l.p.startsWith('B')).map((l) => l.p)).toEqual(['B1', 'B2']);
    expect(r.pages[1].filter((l) => l.p.startsWith('S')).map((l) => l.p)).toEqual(['S7', 'S8']);
  });
  it('region-body でない領域につないだ流れの脚注は、参照を置いた領域の下に置き、知らせる', () => {
    const fn = '<fo:block line-height="12pt">S1<fo:footnote><fo:inline>*</fo:inline><fo:footnote-body><fo:block line-height="12pt">FN</fo:block></fo:footnote-body></fo:footnote></fo:block>';
    const r = lines(doc(['xsl-region-before', 'xsl-region-after'], flowOf('y', 'B', 1) + `<fo:flow flow-name="x">${fn}</fo:flow>`));
    expect(r.notes).toEqual(['region-body でない領域へつないだ流れの脚注は、参照を置いた領域の下に置きました (その領域には脚注の領域が無く、仕様に定めがありません)']);
    const f = r.pages[0].find((l) => l.p === 'FN');
    // region-before (5mm〜20mm) の下端の近く
    expect(f).toBeDefined();
    expect(f!.y).toBeGreaterThan(10 * MM);
    expect(f!.y).toBeLessThan(20 * MM);
  });
  it('回した領域のつなぎは、回さずに組み、知らせる', () => {
    const r = lines(doc(['xsl-region-before', 'xsl-region-after'], flowOf('y', 'B', 1) + flowOf('x', 'S', 2), 'reference-orientation="180"'));
    expect(r.notes).toContain('fo:flow-target-list でつないだ、reference-orientation が 0 でない領域は、回さずに組みました');
    expect(r.pages[0].filter((l) => l.p.startsWith('S')).map((l) => l.p)).toEqual(['S1', 'S2']);
  });
});
