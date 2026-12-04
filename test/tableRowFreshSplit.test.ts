/**
 * ページ (段) の残りに、表の行の 1 行目も入らないとき。行は次のページへ送り、送った先でも入らない高さなら、そこで行の中を区切る
 * (CSS Fragmentation 3 §4.4 と XSL 1.1 §7.20.3 の既定 auto: 行の中で区切ってよい。前は、送った先で分けずに、ページからはみ出した。
 * 前の中身がページの下端近くまであると、表の最初の行で起きた)。分けられずにはみ出す行は、送った先でも警告を出す
 * (前は、ページの頭に置いた行だけに出していた)。HTML の段組の形は test/layoutChromium.test.ts で Chromium と比べる
 * (https://www.w3.org/TR/css-break-3/・https://www.w3.org/TR/xsl11/ 2026-11-28 取得)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

interface Line { page: number; y: number; t: string }
async function lay(text: string, opts: Record<string, string>) {
  const r = await typeset(text, { loadFont: loadCachedFont, ...opts } as never);
  const lines: Line[] = [];
  const textOf = (a: AreaNode): string => (a.type === 'glyph' ? ((a as unknown as { text: string }).text ?? '') : childrenOf(a).map(textOf).join(''));
  r.areaTree.sheets.forEach((s, page) => {
    const rec = (a: AreaNode, oy: number) => {
      const n = a as unknown as { y?: number; border?: { top?: { width?: number } }; padding?: { top?: number } };
      const y = oy + (n.y ?? 0);
      if (a.type === 'line') {
        const t = textOf(a).trim();
        if (t) lines.push({ page, y, t });
        return;
      }
      for (const c of childrenOf(a)) rec(c, y + (n.border?.top?.width ?? 0) + (n.padding?.top ?? 0));
    };
    rec(s.page as unknown as AreaNode, 0);
  });
  return { lines, pages: r.areaTree.sheets.length, codes: (r.diagnostics ?? []).map((d) => d.code) };
}
const at = (ls: Line[], t: string) => ls.find((l) => l.t === t)!;

/** ページは 300pt × 200pt、余白 20pt (本文は y = 20〜180、12pt の行で 13 行) */
const P = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<p>${p}${k + 1}</p>`).join('');
const html = (body: string) =>
  `<!doctype html><html><head><style>@page{size:300pt 200pt;margin:20pt} body{margin:0;font:10pt/12pt sans-serif} p{margin:0} ul,table{margin:0} td{padding:2pt}</style></head><body>${body}</body></html>`;
const SVG = '<svg width="100" height="400" style="display:block"><rect width="100" height="400" fill="red"/></svg>';
const B = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<fo:block>${p}${k + 1}</fo:block>`).join('');
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" font-family="sans-serif" font-size="10pt" line-height="12pt" widows="1" orphans="1"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="200pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;

describe('ページの残りに 1 行目も入らない表の行は、次のページの頭から分ける', () => {
  it('HTML: 前がブロックのとき・リストのとき', async () => {
    // (前の中身 13 行の後ろには、上の padding と 1 行目が入らない。切れ目では下の padding を空けないので、12 行なら 1 行目は入る)
    for (const before of [P('Q', 13), `<ul><li>${P('Q', 13)}</li></ul>`]) {
      const r = await lay(html(`${before}<table><tr><td>${P('T', 20)}</td></tr></table>`), { name: 't.html' });
      expect(at(r.lines, 'T1').page).toBe(1);
      // 次のページに入るだけ置き、残りを 3 ページ目へ
      expect(at(r.lines, 'T12').page).toBe(1);
      expect(at(r.lines, 'T20').page).toBe(2);
      expect(r.lines.filter((l) => /^[QT]/.test(l.t) && l.y + 12 > 180.01)).toEqual([]);
      expect(r.codes).not.toContain('layout/table-row-overflow');
    }
  });

  for (const compat of ['spec', 'antenna']) {
    it(`XSL-FO (${compat})`, async () => {
      const r = await lay(fo(`${B('Q', 13)}<fo:table width="100%"><fo:table-body><fo:table-row><fo:table-cell padding="2pt">${B('T', 20)}</fo:table-cell></fo:table-row></fo:table-body></fo:table>`), { name: 't.fo', compat });
      expect(at(r.lines, 'T1').page).toBe(1);
      expect(at(r.lines, 'T20').page).toBe(2);
      expect(r.lines.filter((l) => /^[QT]/.test(l.t) && l.y + 12 > 180.01)).toEqual([]);
    });
  }

  it('分けられずにはみ出す行は、送った先でも警告を出す', async () => {
    for (const before of ['', P('Q', 12)]) {
      const r = await lay(html(`${before}<table><tr><td>${SVG}</td></tr></table>`), { name: 't.html' });
      expect(r.codes, before ? '送った行' : 'ページの頭の行').toContain('layout/table-row-overflow');
    }
    // 入る行には出さない
    const ok = await lay(html(`${P('Q', 12)}<table><tr><td>${P('T', 5)}</td></tr></table>`), { name: 't.html' });
    expect(ok.codes).not.toContain('layout/table-row-overflow');
  });
});
