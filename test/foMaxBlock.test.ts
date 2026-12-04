/**
 * block 方向の下限・上限 (XSL 1.1 §5.3.3・§7.15.3・§7.15.8〜§7.15.11): 横書きの max-height、縦書きの min-width・max-width、
 * block-progression-dimension の .minimum・.maximum。https://www.w3.org/TR/xsl11/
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
/** 字 z の位置 (後ろのブロックがどこから始まるか) */
const zAt = (body: string, wm = '') => {
  const r = imp(body + '<fo:block>z</fo:block>', wm);
  const t = E.engine.layout(r.document);
  let p: { x: number; y: number } | undefined;
  const walk = (a: Area, x0: number, y0: number) => {
    const g = a as unknown as { type: string; x: number; y: number; text?: string; children?: Area[] };
    const x = x0 + (g.x ?? 0);
    const y = y0 + (g.y ?? 0);
    if (g.type === 'glyph' && g.text === 'z') p = { x, y };
    for (const c of g.children ?? []) walk(c, x, y);
  };
  walk(t.sheets[0].page.regionBody, 0, 0);
  return { p: p!, report: r.report.unsupported };
};
const lines = (n: number) => Array.from({ length: n }, (_, k) => `<fo:block line-height="12pt">${k}</fo:block>`).join('');

describe('block 方向の上限・下限', () => {
  it('横書きの max-height: 中身が多くても箱はそこで止まり、後ろのブロックはその下から', () => {
    for (const tag of ['block', 'block-container']) {
      const base = zAt(`<fo:${tag}>${lines(5)}</fo:${tag}>`).p.y;
      const r = zAt(`<fo:${tag} max-height="24pt">${lines(5)}</fo:${tag}>`);
      expect(r.report).toEqual({});
      expect(base - r.p.y).toBeCloseTo(36, 3);
      // 中身が少なければ効かない
      expect(zAt(`<fo:${tag} max-height="100pt">${lines(5)}</fo:${tag}>`).p.y).toBeCloseTo(base, 3);
      // .maximum も同じ
      expect(zAt(`<fo:${tag} block-progression-dimension.maximum="24pt">${lines(5)}</fo:${tag}>`).p.y).toBeCloseTo(r.p.y, 3);
    }
  });
  it('縦書きの min-width・max-width は block 方向の下限・上限', () => {
    const vert = 'writing-mode="tb-rl"';
    const base = zAt(`<fo:block-container>${lines(5)}</fo:block-container>`, vert).p.x;
    const max = zAt(`<fo:block-container max-width="24pt">${lines(5)}</fo:block-container>`, vert);
    expect(max.report).toEqual({});
    expect(max.p.x - base).toBeCloseTo(36, 3);
    const min = zAt(`<fo:block-container min-width="100pt">${lines(1)}</fo:block-container>`, vert);
    expect(min.report).toEqual({});
    expect(zAt(`<fo:block-container>${lines(1)}</fo:block-container>`, vert).p.x - min.p.x).toBeCloseTo(88, 3);
  });
});

describe('画像の枠の上限 (max-width・max-height)', () => {
  it('枠を書かず上限だけを書いた画像は、scale-to-fit で上限に収まるまで縮める (広げない)', () => {
    const r = imp('<fo:block><fo:external-graphic src="a.png" max-width="4cm" max-height="2.5cm" content-width="scale-to-fit"/></fo:block>');
    const img = JSON.parse(JSON.stringify(r.document.sequences[0].flow.children[0])).children[0];
    expect(img.width).toBeCloseTo((4 / 2.54) * 72, 3);
    expect(img.height).toBeUndefined();
    expect(img.fitLimit).toEqual({ w: 'down' });
    expect(r.report.unsupported).toEqual({});
  });
  it('content-* が scale-to-fit でない画像の上限は、黙って捨てずに読まなかったものとして数える', () => {
    const r = imp('<fo:block><fo:external-graphic src="a.png" max-width="4cm"/></fo:block>');
    expect(Object.keys(r.report.unsupported).join()).toContain('max-width');
  });
});

describe('scaling-method (§7.15.13)', () => {
  it('integer-pixels は補間しない描き方 (pixelated)、resample-any-method は補間する描き方 (smooth)', () => {
    const img = (v: string) => {
      const r = imp(`<fo:block><fo:external-graphic src="a.png" scaling-method="${v}"/></fo:block>`);
      return [JSON.parse(JSON.stringify(r.document.sequences[0].flow.children[0])).children[0].imageRendering, r.report.unsupported];
    };
    expect(img('integer-pixels')).toEqual(['pixelated', {}]);
    expect(img('resample-any-method')).toEqual(['smooth', {}]);
    expect(img('auto')).toEqual([undefined, {}]);
  });
});
