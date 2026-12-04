/**
 * fo:multi-switch・fo:multi-case・fo:multi-toggle・fo:multi-properties・fo:multi-property-set (XSL 1.1 §6.9) の、印刷のページでの見え方:
 * 最初の状態 (starting-state="show" の fo:multi-case、印刷のページで合う active-state="link") を組む。https://www.w3.org/TR/xsl11/
 */
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
const imp = (body: string) =>
  importXslFo(
    `<?xml version="1.0"?><fo:root ${NS}><fo:layout-master-set><fo:simple-page-master master-name="m"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
      `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`,
    parse,
    { compat: 'spec' },
  );
const json = (body: string) => JSON.stringify(imp(body).document.sequences[0].flow.children);

describe('fo:multi-*', () => {
  it('組まない fo:multi-case (隠したもの・2 つ目より後ろの show) とその中の要素を、未対応として報告しない', () => {
    const r = imp('<fo:multi-switch><fo:multi-case starting-state="hide"><fo:block>C1</fo:block></fo:multi-case><fo:multi-case><fo:block>C2</fo:block></fo:multi-case><fo:multi-case><fo:block>C3</fo:block></fo:multi-case></fo:multi-switch>');
    expect(r.report.unsupported).toEqual({});
    const s = JSON.stringify(r.document.sequences[0].flow.children);
    expect(s).toContain('C2');
    expect(s).not.toContain('C1');
    expect(s).not.toContain('C3');
  });
  it('fo:multi-switch は starting-state="show" の最初の fo:multi-case を組み、報告しない。fo:multi-toggle は中身を組む', () => {
    const r = imp(
      '<fo:block><fo:multi-switch><fo:multi-case starting-state="hide" case-name="a">A</fo:multi-case><fo:multi-case case-name="b" case-title="B">B<fo:multi-toggle switch-to="a">T</fo:multi-toggle></fo:multi-case></fo:multi-switch></fo:block>',
    );
    const s = JSON.stringify(r.document.sequences[0].flow.children);
    expect(s).toContain('"B"');
    expect(s).toContain('"T"');
    expect(s).not.toContain('"A"');
    expect(r.report.unsupported).toEqual({});
  });
  it('fo:multi-properties は、fo:basic-link の中なら active-state="link" の組を fo:wrapper に重ね、ほかの組は重ねない', () => {
    const body = (pre: string, post: string) =>
      `<fo:block>${pre}<fo:multi-properties><fo:multi-property-set active-state="link" color="#0000ff"/><fo:multi-property-set active-state="visited" color="#800080"/><fo:wrapper>W</fo:wrapper></fo:multi-properties>${post}</fo:block>`;
    const inLink = json(body('<fo:basic-link external-destination="url(https://example.com/)">', '</fo:basic-link>'));
    expect(inLink).toContain('"color":"#0000ff"');
    expect(inLink).not.toContain('#800080');
    const plain = imp(body('', ''));
    const s = JSON.stringify(plain.document.sequences[0].flow.children);
    expect(s).toContain('"W"');
    expect(s).not.toContain('#0000ff');
    expect(plain.report.unsupported).toEqual({});
  });
});
