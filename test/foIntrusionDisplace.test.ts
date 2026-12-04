/**
 * intrusion-displace (XSL 1.1 §7.19.3): 回り込み (fo:float の start・end) が食い込んだときの、行とブロックのずらし方。
 * none: ずらさない・line: 行の端を食い込みに重ならないだけずらす・indent: line のずらしに加えて、値を書いたブロックの中の行どうしの端の違いを保つ・
 * block: ブロックの始めに重なる食い込みに、ブロックの端が重ならないだけずらす (ブロックのすべての行が、その幅になる)。
 * https://www.w3.org/TR/xsl11/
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
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root ${NS} font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
  `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
/** 行の左端 (pt、本文の領域の左から) を、上から順に */
const lineXs = (a: Area, x0 = 0, out: number[] = []): number[] => {
  const g = a as unknown as { type: string; x: number; children?: Area[] };
  const x = x0 + (g.x ?? 0);
  if (g.type === 'line') out.push(Math.round(x * 100) / 100);
  for (const c of g.children ?? []) lineXs(c, x, out);
  return out;
};
const float = '<fo:float float="start"><fo:block-container width="20mm" height="30pt"><fo:block>F</fo:block></fo:block-container></fo:float>';
const text = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'.repeat(2);
const run = (attrs: string, inner = `<fo:block>${text}</fo:block>`) => {
  const r = importXslFo(fo(`${float}<fo:block ${attrs}>${inner}</fo:block>`), parse, { compat: 'spec' });
  const t = E.engine.layout(r.document);
  const rb = t.sheets[0].page.regionBody;
  return { xs: lineXs(rb, -rb.x).filter((_, k) => k > 0), unsupported: r.report.unsupported };
};
const W = (20 * 72) / 25.4;

describe('intrusion-displace', () => {
  it('line (初期値): 回り込みの横の行だけずらし、下の行はずらさない', () => {
    const { xs } = run('');
    expect(xs[0]).toBeCloseTo(W, 1);
    expect(xs[xs.length - 1]).toBeCloseTo(0, 1);
  });
  it('none: 行をずらさない', () => {
    const { xs, unsupported } = run('intrusion-displace="none"');
    expect(xs.every((x) => Math.abs(x) < 0.01)).toBe(true);
    expect(unsupported).toEqual({});
  });
  it('block: ブロックのすべての行を、回り込みの幅だけずらす', () => {
    const { xs } = run('intrusion-displace="block"');
    expect(xs.length).toBeGreaterThan(3);
    for (const x of xs) expect(x).toBeCloseTo(W, 1);
  });
  it('indent: 入れ子のブロックの字下げを、ずらした行の端からも保つ', () => {
    const inner = `<fo:block>${text.slice(0, 10)}</fo:block><fo:block start-indent="10mm">${text.slice(0, 10)}</fo:block>`;
    const line = run('', inner).xs;
    const ind = run('intrusion-displace="indent"', inner).xs;
    // line: 字下げした行 (10mm) も、回り込みの端 (20mm) にそろう。indent: 回り込みの端から 10mm 字下げする
    expect(line[1]).toBeCloseTo(W, 1);
    expect(ind[0]).toBeCloseTo(W, 1);
    expect(ind[1]).toBeCloseTo(W + (10 * 72) / 25.4, 1);
  });
  it('読めない値は報告する', () => {
    expect(run('intrusion-displace="sideways"').unsupported).toEqual({ 'intrusion-displace="sideways"': 1 });
  });
});

describe('fo:table・fo:list-block の clear (XSL 1.1 §7.19.1)', () => {
  const tableY = (clear: string) => {
    const tbl = `<fo:table ${clear} table-layout="fixed" width="30mm"><fo:table-column column-width="30mm"/><fo:table-body><fo:table-row><fo:table-cell><fo:block>T</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table>`;
    const r = importXslFo(fo(`${float}${tbl}`), parse, { compat: 'spec' });
    const t = E.engine.layout(r.document);
    const find = (a: Area, y0: number): number | undefined => {
      const g = a as unknown as { type: string; y: number; children?: Area[] };
      const y = y0 + (g.y ?? 0);
      if (g.type === 'table') return y;
      for (const c of g.children ?? []) {
        const v = find(c, y);
        if (v !== undefined) return v;
      }
      return undefined;
    };
    const rb = t.sheets[0].page.regionBody;
    return { y: find(rb, -rb.y)!, unsupported: r.report.unsupported };
  };
  it('clear="start" の表は、回り込みの下に置く。読み込みの報告に出さない', () => {
    expect(tableY('').y).toBeLessThan(1);
    const c = tableY('clear="start"');
    expect(c.y).toBeGreaterThanOrEqual(30 - 0.01);
    expect(c.unsupported).toEqual({});
  });
});

describe('intrusion-displace の auto と参照領域 (XSL 1.1 §7.19.3)', () => {
  const box = (attrs: string) => {
    const r = importXslFo(fo(`${float}<fo:block-container ${attrs}><fo:block>${text}</fo:block></fo:block-container>`), parse, { compat: 'spec' });
    const t = E.engine.layout(r.document);
    const rb = t.sheets[0].page.regionBody;
    return lineXs(rb, -rb.x).filter((_, k) => k > 0);
  };
  it('fo:block-container の auto は block と同じ: 回り込みの下の行も、コンテナーごとずれる', () => {
    const xs = box('');
    expect(xs.length).toBeGreaterThan(3);
    for (const x of xs) expect(x).toBeCloseTo(W, 1);
  });
  it('line を書けば、行だけをずらす', () => {
    const xs = box('intrusion-displace="line"');
    expect(xs[0]).toBeCloseTo(W, 1);
    expect(xs[xs.length - 1]).toBeCloseTo(0, 1);
  });
});
