/**
 * 表の行・列の visibility="collapse" (XSL 1.1 §7.30.17 が引く CSS2 §17.5.5): 行・列を、その場所ごと取り除く。https://www.w3.org/TR/xsl11/
 */
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';
import type { LTable } from '../src/types';

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
const imp = (body: string) =>
  importXslFo(
    `<?xml version="1.0"?><fo:root ${NS}><fo:layout-master-set><fo:simple-page-master master-name="m"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
      `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`,
    parse,
    { compat: 'spec' },
  );
const cell = (t: string, attrs = '') => `<fo:table-cell ${attrs}><fo:block>${t}</fo:block></fo:table-cell>`;
/** 行ごとのセルの字と、またぐ数 */
const grid = (t: LTable) => t.body.rows.map((r) => r.cells.map((c) => `${JSON.stringify(c.children).match(/"([A-Z0-9]+)"/)?.[1] ?? ''}${(c.colSpan ?? 1) > 1 ? `/c${c.colSpan}` : ''}${(c.rowSpan ?? 1) > 1 ? `/r${c.rowSpan}` : ''}`));

describe('visibility="collapse" の行・列', () => {
  it('行を取り除き、またぐセルの数を減らす。列を取り除き、列の数とまたぐ数を減らす。報告しない', () => {
    const r = imp(
      `<fo:table><fo:table-column column-width="10mm"/><fo:table-column column-width="20mm" visibility="collapse"/><fo:table-column column-width="30mm"/><fo:table-body>` +
        `<fo:table-row>${cell('A', 'number-rows-spanned="3"')}${cell('B')}${cell('C')}</fo:table-row>` +
        `<fo:table-row visibility="collapse">${cell('D')}${cell('E')}</fo:table-row>` +
        `<fo:table-row>${cell('F', 'number-columns-spanned="2"')}</fo:table-row>` +
        `</fo:table-body></fo:table>`,
    );
    const t = r.document.sequences[0].flow.children[0] as LTable;
    expect(t.columns.map((c) => c.width)).toEqual([expect.closeTo(28.35, 1), expect.closeTo(85.04, 1)]);
    expect(grid(t)).toEqual([['A/r2', 'C'], ['F']]);
    expect(r.report.unsupported).toEqual({});
  });
  it('collapse の行グループは、中の行をすべて取り除く', () => {
    const r = imp(`<fo:table><fo:table-body visibility="collapse"><fo:table-row>${cell('A')}</fo:table-row></fo:table-body><fo:table-body><fo:table-row>${cell('B')}</fo:table-row></fo:table-body></fo:table>`);
    expect(grid(r.document.sequences[0].flow.children[0] as LTable)).toEqual([['B']]);
  });
  it('取り除く行から始まる行またぎのセルは、残る行に空のセルとして残し、残る行のセルの列を変えない (CSS2 §17.5.5)', () => {
    const r = imp(
      `<fo:table><fo:table-column/><fo:table-column/><fo:table-column/><fo:table-body>` +
        `<fo:table-row visibility="collapse">${cell('A', 'number-rows-spanned="2"')}${cell('B')}${cell('C')}</fo:table-row>` +
        `<fo:table-row>${cell('D')}${cell('E')}</fo:table-row>` +
        `<fo:table-row>${cell('F')}${cell('G')}${cell('H')}</fo:table-row>` +
        `</fo:table-body></fo:table>`,
    );
    // D・E は 2・3 列目のまま (直す前は 1・2 列目へ詰まった)
    expect(grid(r.document.sequences[0].flow.children[0] as LTable)).toEqual([['', 'D', 'E'], ['F', 'G', 'H']]);
  });
});

