/**
 * grid と表の大きさの直し:
 *  - 左右の違うページに続く grid は、項目の寄与を 1 度だけ測る (CSS Grid 1 §12: 列と行の大きさは、分割する前の grid として決める)
 *  - width: min-content の箱の中の表は、列の最小の幅の和 (CSS 2.1 §17.5.2.2・CSS Sizing 3 §5.1)。使える幅に縮めない
 *  - 幅が auto の border-collapse: collapse の表 (隣り合うセルが境界線を共有する表) の、中身に合わせた幅は、外周の罫線の半分を足し直さない
 *    (外周のセルが外枠の罫線を持つ。Chromium と同じ)
 *  - grid の項目の min-content・max-content の寄与に、0.01pt の余裕を足さない (並ぶ列の位置がずれていかない)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { cascadeStyles } from '../src/cssCascade';
import { importHtml } from '../src/htmlImport';
import { childrenOf } from '../src/areaTree';
import { makeEngine } from './helpers';
import type { Area } from '../src/types';

let E: Awaited<ReturnType<typeof makeEngine>>;
beforeAll(async () => {
  E = await makeEngine();
});

function layout(body: string, css = '') {
  const d = new DOMParser().parseFromString(`<html><head><title>t</title></head><body>${body}</body></html>`, 'text/html') as unknown as Document;
  const styles = cascadeStyles(d, css, { viewport: { width: 600, height: 800 } });
  return E.engine.layout(importHtml(d, styles, { css }).document);
}
/** 背景の色 c の箱の幅 (1 ページ目) */
function widthOf(body: string, c: string, css = ''): number {
  const t = layout(body, css);
  let w: number | undefined;
  const rec = (a: Area) => {
    if (w === undefined && (a as { backgroundColor?: string }).backgroundColor === c) w = a.width;
    for (const k of childrenOf(a)) rec(k);
  };
  rec(t.sheets[0].page);
  return w!;
}
const td = (t: string) => `<td style="border:0.75pt solid #000;padding:6pt">${t}</td>`;
const table = (collapse: boolean) => `<table style="margin:0;border-collapse:${collapse ? 'collapse' : 'separate'};border-spacing:0"><tr>${td('alpha beta')}${td('gamma')}</tr></table>`;

describe('grid と表の大きさ', () => {
  it('左右の違うページに続く grid: 項目の寄与を、ページの左右ごとに測り直さない', () => {
    const items = Array.from({ length: 60 }, (_, k) => `<div>item ${k} text text</div>`).join('');
    const t = layout(`<div style="display:grid;grid-template-columns:auto 1fr">${items}</div>`, '@page { size: 200pt 150pt; margin: 10pt }');
    expect(t.sheets.length).toBeGreaterThan(4);
    // (左右ごとに測っていたときは、項目 1 つに 5 回を超えて組んでいた)
    expect(E.engine.stats.flows).toBeLessThan(60 * 4);
  });

  it('width: min-content の箱の中の表は、列の最小の幅の和 (1pt に縮めない)', () => {
    const minW = widthOf(`<div style="background:#c00000;width:min-content">${table(false)}</div>`, '#c00000');
    const shrink = widthOf(`<div style="background:#c00000;float:left;width:1pt"><div style="width:min-content;background:#00c000">${table(false)}</div></div>`, '#00c000');
    expect(minW).toBeGreaterThan(50);
    expect(shrink).toBeCloseTo(minW, 1);
  });

  it('幅が auto の collapse の表を包む、中身に合わせた幅の箱は、表の罫線の外の縁まで (外周の罫線の半分を足し直さない)', () => {
    const sep = widthOf(`<div style="background:#c00000;display:inline-block">${table(false)}</div>`, '#c00000');
    const col = widthOf(`<div style="background:#c00000;display:inline-block">${table(true)}</div>`, '#c00000');
    // collapse の表は、真ん中の罫線 1 本 (0.75pt) を 2 つのセルで分け合うので、separate の表より 0.75pt 狭い
    expect(sep - col).toBeCloseTo(0.75, 1);
  });

  it('min-content の列の項目の寄与に、0.01pt の余裕を足さない', () => {
    /** 背景の色 c の箱の左端 (最初の箱の左端からの距離) */
    const xOf = (body: string) => {
      const t = layout(body);
      const xs: Record<string, number> = {};
      const rec = (a: Area, ox: number) => {
        const c = (a as { backgroundColor?: string }).backgroundColor;
        if (c && xs[c] === undefined) xs[c] = ox + a.x;
        for (const k of childrenOf(a)) rec(k, ox + a.x);
      };
      rec(t.sheets[0].page, 0);
      return xs['#c00000'] - xs['#0000c0'];
    };
    const one = xOf('<div style="display:grid;grid-template-columns:min-content 1fr"><div style="background:#0000c0">abc</div><div style="background:#c00000">x</div></div>');
    const three = xOf('<div style="display:grid;grid-template-columns:min-content min-content min-content 1fr"><div style="background:#0000c0">abc</div><div>abc</div><div>abc</div><div style="background:#c00000">x</div></div>');
    expect(one).toBeGreaterThan(10);
    // 3 つの列の和 (列ごとに 0.01pt を足すと、0.02pt 余分にずれる)
    expect(Math.abs(three - 3 * one)).toBeLessThan(0.005);
  });
});
