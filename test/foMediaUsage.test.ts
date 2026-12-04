/**
 * media-usage="bounded-in-one-dimension" (XSL 1.1 §7.27.11) と、page-height・page-width の indefinite (§7.27.13・§7.27.15):
 * page-sequence ごとに 1 ページを作り、行を積む向きの大きさを中身で決める。https://www.w3.org/TR/xsl11/
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';
import { makeEngine } from './helpers';

let E: Awaited<ReturnType<typeof makeEngine>>;
beforeAll(async () => {
  E = await makeEngine();
});
const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
const fo = (rootAttrs: string, pm: string, body: string, wm = '') =>
  `<?xml version="1.0"?><fo:root ${NS} font-size="10pt" ${rootAttrs}><fo:layout-master-set><fo:simple-page-master master-name="m" ${pm} margin="10mm"><fo:region-body ${wm}/></fo:simple-page-master></fo:layout-master-set>` +
  `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
const run = (rootAttrs: string, pm: string, body: string, wm = '') => {
  const r = importXslFo(fo(rootAttrs, pm, body, wm), parse, { compat: 'spec' });
  return { r, tree: E.engine.layout(r.document) };
};
const MM = 72 / 25.4;

describe('bounded-in-one-dimension', () => {
  it('page-height="indefinite" のページの高さは、中身の高さ + 上下の余白 (media-usage が auto でも)', () => {
    for (const usage of ['', 'media-usage="bounded-in-one-dimension"']) {
      const { tree } = run(usage, 'page-width="100mm" page-height="indefinite"', '<fo:block line-height="12pt">a</fo:block><fo:block line-height="12pt" space-before="6pt">b</fo:block>');
      expect(tree.sheets).toHaveLength(1);
      expect(tree.sheets[0].page.height).toBeCloseTo(20 * MM + 30, 2);
      expect(tree.sheets[0].page.width).toBeCloseTo(100 * MM, 2);
    }
  });
  it('bounded-in-one-dimension で page-height を書かないときも、高さを中身で決める。長い中身も 1 ページに組む', () => {
    const body = Array.from({ length: 120 }, (_, i) => `<fo:block line-height="12pt">${i}</fo:block>`).join('');
    const { tree } = run('media-usage="bounded-in-one-dimension"', 'page-width="100mm"', body);
    expect(tree.sheets).toHaveLength(1);
    expect(tree.sheets[0].page.height).toBeCloseTo(20 * MM + 120 * 12, 2);
  });
  it('paginate では indefinite を既定の大きさにしてページに分ける', () => {
    const body = Array.from({ length: 120 }, (_, i) => `<fo:block line-height="12pt">${i}</fo:block>`).join('');
    const { tree } = run('media-usage="paginate"', 'page-width="100mm" page-height="indefinite"', body);
    expect(tree.sheets.length).toBeGreaterThan(1);
  });
  it('両方を書いたとき・行の向きの大きさを中身で決めるときは、知らせて paginate で組む', () => {
    expect(Object.keys(run('media-usage="bounded-in-one-dimension"', 'page-width="100mm" page-height="100mm"', '<fo:block>a</fo:block>').r.report.unsupported)).toHaveLength(1);
    const { r, tree } = run('media-usage="bounded-in-one-dimension"', 'page-width="indefinite" page-height="100mm"', '<fo:block>a</fo:block>');
    expect(Object.keys(r.report.unsupported)[0]).toContain('page-width');
    expect(tree.sheets[0].page.height).toBeCloseTo(100 * MM, 2);
    expect(Object.keys(run('media-usage="unbounded"', '', '<fo:block>a</fo:block>').r.report.unsupported)).toEqual(['media-usage="unbounded"']);
  });
  it('縦書きでは幅を中身で決める', () => {
    const { tree } = run('', 'page-width="indefinite" page-height="100mm"', '<fo:block line-height="12pt">あ</fo:block><fo:block line-height="12pt">い</fo:block>', 'writing-mode="tb-rl"');
    expect(tree.sheets[0].page.width).toBeCloseTo(20 * MM + 24, 2);
  });
  it('脚注は中身の後ろに詰めた大きさで数える', () => {
    const { tree } = run('', 'page-width="100mm" page-height="indefinite"', '<fo:block line-height="12pt">a<fo:footnote><fo:inline>1</fo:inline><fo:footnote-body><fo:block line-height="12pt">note</fo:block></fo:footnote-body></fo:footnote></fo:block>');
    expect(tree.sheets[0].page.height).toBeCloseTo(20 * MM + 24, 2);
  });
});
