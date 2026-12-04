/**
 * page-citation-strategy (XSL 1.1 §7.30.10): fo:page-number-citation-last が数えるページ。all (初期値) は要素が生んだ白ページも、
 * normal は普通の領域のページだけ、non-blank は外に置く領域 (脚注の続き・float) のページも含め、白ページは含めない。https://www.w3.org/TR/xsl11/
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
const run = (body: string) => {
  const r = importXslFo(
    `<?xml version="1.0"?><fo:root ${NS} font-size="10pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="60mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
      `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`,
    parse,
    { compat: 'spec' },
  );
  const t = E.engine.layout(r.document);
  const text = (k: number) => {
    let s = '';
    const walk = (a: Area) => {
      const g = a as unknown as { type: string; text?: string; children?: Area[] };
      if (g.type === 'glyph' && g.text) s += g.text;
      for (const c of g.children ?? []) walk(c);
    };
    walk(t.sheets[k].page.regionBody);
    return s;
  };
  return { text, pages: t.sheets.length, report: r.report.unsupported, warnings: t.diagnostics ?? [] };
};
const cite = (attrs: string) => `<fo:block>[<fo:page-number-citation-last ref-id="x" ${attrs}/>]</fo:block>`;

describe('page-citation-strategy', () => {
  it('all は、要素の break-after が生んだ白ページまで、normal・non-blank は含めない', () => {
    const body = (attrs: string) => `${cite(attrs)}<fo:block id="x" break-after="odd-page">a</fo:block><fo:block>b</fo:block>`;
    const all = run(body(''));
    expect(all.pages).toBe(3);
    expect(all.text(0)).toContain('[2]');
    expect(run(body('page-citation-strategy="all"')).text(0)).toContain('[2]');
    expect(run(body('page-citation-strategy="normal"')).text(0)).toContain('[1]');
    expect(run(body('page-citation-strategy="non-blank"')).text(0)).toContain('[1]');
    expect(all.report).toEqual({});
  });
  it('次の兄弟の break-before が生んだ白ページも、all は含める', () => {
    const r = run(`${cite('')}<fo:block id="x">a</fo:block><fo:block break-before="odd-page">b</fo:block>`);
    expect(r.text(0)).toContain('[2]');
  });
  it('読めない値は報告する。引く id が無ければ、id の名前で警告する', () => {
    expect(run(cite('page-citation-strategy="x"') + '<fo:block id="x">a</fo:block>').report).toEqual({ 'page-citation-strategy="x"': 1 });
    const r = run(`<fo:block>[<fo:page-number-citation-last ref-id="nope"/>]</fo:block>`);
    expect(JSON.stringify(r.warnings)).toContain('"id":"nope"');
    expect(JSON.stringify(r.warnings)).not.toContain('kumiori-pcs');
  });
});
