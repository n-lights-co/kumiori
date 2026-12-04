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
  it('段組の本文の領域でも、高さを段の中身で決める', () => {
    const { tree } = run('', 'page-width="200pt" page-height="indefinite"', '<fo:block line-height="12pt">a</fo:block><fo:block line-height="12pt">b</fo:block><fo:block line-height="12pt">c</fo:block>', 'column-count="2"');
    expect(tree.sheets).toHaveLength(1);
    // 仮の大きさ (5000mm) にならない
    expect(tree.sheets[0].page.height).toBeLessThan(20 * MM + 40);
    expect(tree.sheets[0].page.height).toBeGreaterThanOrEqual(20 * MM + 12 - 0.01);
  });
  it('仮の大きさの半分 (2500mm) を超える中身も、脚注と取り違えずに 1 ページに組む', () => {
    const { tree } = run('', 'page-width="200pt" page-height="indefinite"', '<fo:block line-height="12pt">a</fo:block><fo:block line-height="12pt" space-before="8000pt">b</fo:block>');
    expect(tree.sheets).toHaveLength(1);
    expect(tree.sheets[0].page.height).toBeCloseTo(20 * MM + 8024, 1);
  });
  it('paginate の indefinite・両方の indefinite は、既定の大きさで組んで知らせる', () => {
    const a = run('media-usage="paginate"', 'page-width="100mm" page-height="indefinite"', '<fo:block>a</fo:block>');
    expect(Object.keys(a.r.report.unsupported).join()).toContain('page-height="indefinite"');
    const b = run('', 'page-width="indefinite" page-height="indefinite"', '<fo:block>a</fo:block>');
    expect(Object.keys(b.r.report.unsupported).join()).toContain('page-width="indefinite" page-height="indefinite"');
  });
  it('メモリ節約の組版 (lowMemory) でも、高さを中身で決める', async () => {
    const { typesetToPdf } = await import('../src/index');
    const { loadCachedFont } = await import('./helpers');
    const { PDFDocument } = await import('pdf-lib');
    const src = fo('', 'page-width="100mm" page-height="indefinite"', '<fo:block line-height="12pt">a</fo:block>');
    for (const lowMemory of [false, true]) {
      const r = await typesetToPdf(src, { kind: 'fo', loadFont: loadCachedFont }, { lowMemory });
      const h = (await PDFDocument.load(r.pdf)).getPage(0).getHeight();
      expect(h, `lowMemory=${lowMemory}`).toBeCloseTo(20 * MM + 12, 1);
    }
  });
  it('高さを中身で決める page-sequence を測る組版の間も、止めるシグナルが効く', async () => {
    const { typesetFo } = await import('../src/index');
    const { loadCachedFont } = await import('./helpers');
    const body = Array.from({ length: 4000 }, (_, i) => `<fo:block line-height="12pt">${i} 行の中身を組む</fo:block>`).join('');
    const src = fo('', 'page-width="100mm" page-height="indefinite"', body);
    const t0 = Date.now();
    await typesetFo(src, { loadFont: loadCachedFont });
    const full = Date.now() - t0;
    const ac = new AbortController();
    const t1 = Date.now();
    setTimeout(() => ac.abort(), 20);
    await expect(typesetFo(src, { loadFont: loadCachedFont, signal: ac.signal })).rejects.toThrow();
    // 直す前は、測る組版の間は境目を待たず、止めずに組み終えた
    expect(Date.now() - t1).toBeLessThan(full * 0.8);
  }, 120_000);
});

