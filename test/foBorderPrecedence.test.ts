/**
 * border-collapse="collapse-with-precedence" と border-*-precedence。
 * XSL 1.1 §7.28.3 (collapse-with-precedence は、優先順位で罫線のぶつかりを決める)・§6.7.10 (線分ごとに、優先順位のいちばん高い罫線)・
 * §7.28.1・§7.28.2・§7.28.4・§7.28.6 (force | <integer>。初期値は表 6・セル 5・列 4・行 3・本体 2・ヘッダー 1・フッター 0)。
 * https://www.w3.org/TR/xsl11/
 */
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';
import { collapseTableBorders } from '../src/tableBorders';
import type { LTable } from '../src/types';

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
const table = (collapse: string, tAttrs: string, cAttrs: string, rAttrs = '') => {
  const src =
    `<?xml version="1.0"?><fo:root ${NS}><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
    `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:table border-collapse="${collapse}" table-layout="fixed" width="40mm" ${tAttrs}><fo:table-column column-width="20mm"/><fo:table-column column-width="20mm"/>` +
    `<fo:table-body><fo:table-row ${rAttrs}><fo:table-cell ${cAttrs}><fo:block>a</fo:block></fo:table-cell><fo:table-cell><fo:block>b</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table></fo:flow></fo:page-sequence></fo:root>`;
  const r = importXslFo(src, parse, { compat: 'spec' });
  const t = collapseTableBorders(r.document.sequences[0].flow.children[0] as LTable, 'horizontal-tb');
  return { t, unsupported: r.report.unsupported };
};
const thin = 'border="0.5pt solid #ff0000"';
const thick = 'border="3pt solid #0000ff"';

describe('collapse-with-precedence', () => {
  it('collapse では太い方が勝つが、collapse-with-precedence では優先順位の高い表 (6) がセル (5) に勝つ', () => {
    const a = table('collapse', thin, thick);
    expect(a.t.border).toMatchObject({ top: { width: 3, color: '#0000ff' } });
    const b = table('collapse-with-precedence', thin, thick);
    expect(b.t.border).toMatchObject({ top: { width: 0.5, color: '#ff0000' } });
    expect(b.unsupported).toEqual({});
  });
  it('border-*-precedence で順位を変える。force はどの整数より高い', () => {
    const a = table('collapse-with-precedence', thin, `${thick} border-before-precedence="7"`);
    // 上の辺は、1 つ目のセルの線分がセル (7) の太い線、2 つ目の線分が表 (6) の細い線。線分ごとに違うので、表の外枠でなく、端のセルが持つ
    expect((a.t.border as Record<string, unknown>).top).toBeUndefined();
    expect(a.t.body.rows[0].cells[0].border).toMatchObject({ top: { width: 3, color: '#0000ff' } });
    // (細い線は、辺のいちばん太い線と中心をそろえて描く: 場所は 1.75pt、描く太さは 0.5pt)
    expect(a.t.body.rows[0].cells[1].border).toMatchObject({ top: { color: '#ff0000', collapse: { paintWidth: 0.5 } } });
    // 左の辺 (start) は表の 6 のまま (線分は 1 つなので、表の外枠が持つ)
    expect(a.t.border).toMatchObject({ left: { width: 0.5 } });
    const b = table('collapse-with-precedence', `${thin} border-before-precedence="force"`, `${thick} border-before-precedence="1000"`);
    expect(b.t.border).toMatchObject({ top: { width: 0.5 } });
  });
  it('行 (3) は、列 (4) にもセル (5) にも負ける。罫線の無い要素は数えない', () => {
    const r = table('collapse-with-precedence', '', 'border-end="0.5pt solid #ff0000"', 'border="3pt solid #0000ff"');
    // セルの間の線: セル (5) の細い線が、行 (3) の太い線に勝つ (行の罫線は、外周の辺にしか当たらない)
    const cell = r.t.body.rows[0].cells[1];
    expect(cell.border).toMatchObject({ left: { color: '#ff0000' } });
    // 上の辺: セルに罫線は無いので、行の線
    expect(r.t.body.rows[0].cells[0].border).toMatchObject({ top: { width: 3, color: '#0000ff' } });
  });
  it('読めない値は報告する', () => {
    expect(table('collapse-with-precedence', 'border-after-precedence="high"', '').unsupported).toEqual({ 'border-after-precedence="high"': 1 });
  });
});
