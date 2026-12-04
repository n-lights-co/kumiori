/**
 * 同じタイプセッターで、言語 (lang) や上限 (limits) を変えて組み直したとき、前の呼び出しの読み込みの結果 (XSL-FO の page-sequence の再利用・
 * PDF の画像の読み込み) を使い回さず、初めから組んだものと同じ警告と結果になることを確かめる
 */
import { describe, expect, it } from 'vitest';
import { createTypesetter } from '../src/index';
import { loadCachedFont } from './helpers';

const seq = (body: string, fl = 'xsl-region-body') => `<fo:page-sequence master-reference="m"><fo:flow flow-name="${fl}">${body}</fo:flow></fo:page-sequence>`;
const fo = (a: string, b: string, fl = 'zzz') => `<?xml version="1.0"?>
<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="m"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>
${seq(a, fl)}
${seq(b)}
</fo:root>`;
const cols = '<fo:table><fo:table-column number-columns-repeated="50" column-width="1pt"/><fo:table-body><fo:table-row><fo:table-cell><fo:block>x</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table>';

describe('言語と上限を変えた組み直し', () => {
  it('XSL-FO: 再利用した page-sequence の警告を、前の呼び出しの言語のまま出さない', async () => {
    const t = await createTypesetter({ loadFont: loadCachedFont });
    await t.typeset(fo('<fo:block>a</fo:block>', '<fo:block>b</fo:block>'), { lang: 'ja' });
    const r = await t.typeset(fo('<fo:block>a</fo:block>', '<fo:block>b2</fo:block>'), { lang: 'en' });
    const f = await (await createTypesetter({ loadFont: loadCachedFont })).typeset(fo('<fo:block>a</fo:block>', '<fo:block>b2</fo:block>'), { lang: 'en' });
    expect(f.warnings.some((w) => /no region matches/.test(w))).toBe(true);
    expect(r.warnings).toEqual(f.warnings);
  }, 120_000);
  it('XSL-FO: 上限を下げた呼び出しに、前の上限で読み込んだ page-sequence を使い回さない', async () => {
    const t = await createTypesetter({ loadFont: loadCachedFont });
    await t.typeset(fo(cols, '<fo:block>b</fo:block>', 'xsl-region-body'));
    const opts = { lang: 'en' as const, limits: { tableColumns: 10 } };
    const r = await t.typeset(fo(cols, '<fo:block>b2</fo:block>', 'xsl-region-body'), opts);
    const f = await (await createTypesetter({ loadFont: loadCachedFont })).typeset(fo(cols, '<fo:block>b2</fo:block>', 'xsl-region-body'), opts);
    expect(f.warnings.some((w) => /number-columns-repeated/.test(w))).toBe(true);
    expect(r.warnings).toEqual(f.warnings);
    expect(JSON.stringify(r.areaTree)).toBe(JSON.stringify(f.areaTree));
  }, 120_000);
  it('PDF の画像: 同じバイト列を、言語を変えて組むと、その言語の警告になる', async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const bad = enc('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
    const junk = enc('xx%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj 2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj 3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
    const html = '<p><img src="a.pdf"><img src="b.pdf"></p>';
    const t = await createTypesetter({ loadFont: loadCachedFont });
    await t.typeset(html, { files: [{ name: 'a.pdf', data: bad }, { name: 'b.pdf', data: junk }], lang: 'ja' });
    const en = await t.typeset(html, { files: [{ name: 'a.pdf', data: bad }, { name: 'b.pdf', data: junk }], lang: 'en' });
    const fresh = await (await createTypesetter({ loadFont: loadCachedFont })).typeset(html, { files: [{ name: 'a.pdf', data: bad.slice() }, { name: 'b.pdf', data: junk.slice() }], lang: 'en' });
    expect(en.warnings).toEqual(fresh.warnings);
  }, 120_000);
});
