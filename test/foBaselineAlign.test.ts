/**
 * 行内の要素の基線の揃え: alignment-baseline・alignment-adjust・dominant-baseline (XSL 1.1 §7.14.1・§7.14.2・§7.14.5)。
 * 子の auto の inline は親の基線の表 (字の大きさも) を受け継ぐので、alignment-baseline だけでは動かない。dominant-baseline で表を決め直すと、
 * その字の大きさの表の基線を、親の表の同じ名前の基線にそろえる。alignment-adjust の長さの正の値は、箱を上げる。https://www.w3.org/TR/xsl11/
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
  `<?xml version="1.0"?><fo:root ${NS} font-size="20pt" line-height="30pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
  `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
/** 字 → 字の箱の上端の y (pt。基線と同じだけ動く) */
const baselines = (src: string) => {
  const r = importXslFo(fo(src), parse, { compat: 'spec' });
  const t = E.engine.layout(r.document);
  const out: Record<string, number> = {};
  const walk = (a: Area, y0: number) => {
    const g = a as unknown as { type: string; y: number; text?: string; baselineY?: number; children?: Area[] };
    const y = y0 + (g.y ?? 0);
    if (g.type === 'glyph' && g.text) out[g.text] = Math.round(y * 1000) / 1000;
    for (const c of g.children ?? []) walk(c, y);
  };
  walk(t.sheets[0].page.regionBody, 0);
  return { out, unsupported: r.report.unsupported };
};
const small = (attrs: string) => baselines(`<fo:block>A<fo:inline font-size="10pt" ${attrs}>b</fo:inline></fo:block>`);

describe('alignment-baseline・dominant-baseline・alignment-adjust', () => {
  it('alignment-baseline だけでは、親の基線の表のままなので動かない (§7.14.5 の auto)', () => {
    const a = small('');
    const b = small('alignment-baseline="central"');
    expect(b.out.b).toBeCloseTo(a.out.b, 3);
    expect(b.unsupported).toEqual({});
  });
  it('dominant-baseline で字の大きさの表に決め直し、alignment-baseline="central" で、小さい字の中央を親の中央の基線にそろえる (字が上がる)', () => {
    const a = small('');
    // dominant-baseline だけでは、そろえる基線は親の主な基線 (alphabetic) のまま
    expect(small('dominant-baseline="central"').out.b).toBeCloseTo(a.out.b, 3);
    const b = small('dominant-baseline="central" alignment-baseline="central"');
    expect(b.out.b).toBeLessThan(a.out.b - 1);
    // 親の主な基線を central にすれば、子は reset-size (字の大きさだけ決め直す) で、中央にそろう
    const c = baselines(`<fo:block>A<fo:inline dominant-baseline="central">x<fo:inline font-size="10pt" dominant-baseline="reset-size">b</fo:inline></fo:inline></fo:block>`);
    expect(c.out.b).toBeCloseTo(b.out.b, 3);
    // reset-size と alignment-baseline="text-before-edge": 上端をそろえる (中央より上)
    expect(small('dominant-baseline="reset-size" alignment-baseline="text-before-edge"').out.b).toBeLessThan(b.out.b);
  });
  it('alignment-adjust の長さの正の値は、箱を上げる。百分率は line-height に対する値', () => {
    const a = small('');
    expect(small('alignment-adjust="3pt"').out.b).toBeCloseTo(a.out.b - 3, 3);
    // 子の line-height は継承した 30pt。10% は 3pt
    expect(small('alignment-adjust="-10%"').out.b).toBeCloseTo(a.out.b + 3, 3);
  });
  it('読めない値は報告する', () => {
    expect(small('alignment-baseline="top" dominant-baseline="before-edge" alignment-adjust="x"').unsupported).toEqual({ 'alignment-baseline="top"': 1, 'dominant-baseline="before-edge"': 1, 'alignment-adjust="x"': 1 });
  });
});
