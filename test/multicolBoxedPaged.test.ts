/**
 * block 方向の罫線・padding のある段組のコンテナも、ページ (外の段組の段) をまたいで段を続ける。
 * - 段組のコンテナの断片が、その断片の段を入れる (CSS Multi-column 1 §8.1)。切れ目の罫線・padding は、ふだんのブロックの断片と同じ
 *   (CSS Fragmentation 3 §5.4 の box-decoration-break、XSL 1.1 §4.3.1 の conditionality)
 * - 段組の中のページの区切りは、ページを区切る (CSS Fragmentation 3 §4.3。XSL 1.1 §7.20.2)
 * - 段組の段の中の、罫線・padding のある段組は、外の段をまたいで分かれ、外の段組の最後の行の (釣り合わせた) 段の高さで組む
 *   (行の位置は、Chromium 158 で印刷した PDF と同じ。test/layoutChromium.test.ts にも、画面の組み方で比べる見本がある)
 * 前は 1 つの箱に組んだので、ページより長い段組はページの下へはみ出し (「ボックスがページより大きいため溢れます」)、段組の中のページの区切りは
 * 段の区切りになり、段組の段の中の段組は外の段をまたがなかった
 * (https://www.w3.org/TR/css-multicol-1/・https://www.w3.org/TR/css-break-3/・https://www.w3.org/TR/xsl11/ 2026-11-27 取得)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

interface Line { page: number; x: number; y: number; bottom: number; t: string }
interface Box { page: number; y: number; h: number; top: number; bottom: number }
async function lay(text: string, opts: Record<string, string> = {}) {
  const r = await typeset(text, { name: opts.compat ? 't.fo' : 't.html', loadFont: loadCachedFont, ...opts } as never);
  const lines: Line[] = [];
  const boxes: Box[] = [];
  const textOf = (a: AreaNode): string => (a.type === 'glyph' ? ((a as unknown as { text: string }).text ?? '') : childrenOf(a).map(textOf).join(''));
  r.areaTree.sheets.forEach((s, page) => {
    const rec = (a: AreaNode, ox: number, oy: number) => {
      const n = a as unknown as { x?: number; y?: number; height?: number; border?: { left?: { width?: number }; top?: { width?: number }; bottom?: { width?: number } }; padding?: { left?: number; top?: number } };
      const x = ox + (n.x ?? 0);
      const y = oy + (n.y ?? 0);
      if (a.type === 'line') {
        const t = textOf(a).trim();
        if (t) lines.push({ page, x, y, bottom: y + (n.height ?? 0), t });
        return;
      }
      // 罫線の太さ 3pt の箱 (段組のコンテナの断片)
      if (a.type === 'block' && (n.border?.left?.width ?? 0) === 3) boxes.push({ page, y, h: n.height ?? 0, top: n.border?.top?.width ?? 0, bottom: n.border?.bottom?.width ?? 0 });
      for (const c of childrenOf(a)) rec(c, x + (n.border?.left?.width ?? 0) + (n.padding?.left ?? 0), y + (n.border?.top?.width ?? 0) + (n.padding?.top ?? 0));
    };
    rec(s.page as unknown as AreaNode, 0, 0);
  });
  return { lines, boxes, pages: r.areaTree.sheets.length, warnings: r.warnings.map((w) => (typeof w === 'string' ? w : (w as { message: string }).message)).join('\n') };
}
const at = (r: Awaited<ReturnType<typeof lay>>, t: string) => r.lines.find((l) => l.t === t);

/** ページは 300pt × 200pt、余白 20pt (本文の高さ 160pt)。字は 10pt、行の高さ 12pt */
const html = (body: string, css = '') =>
  `<!doctype html><html lang="en"><head><style>@page{size:300pt 200pt;margin:20pt} body{margin:0;font:10pt/12pt sans-serif;orphans:1;widows:1} p{margin:0} .m{columns:2;column-gap:10pt;padding:6pt 0;border:3pt solid black} ${css}</style></head><body>${body}</body></html>`;
const P = (p: string, n: number, from = 1) => Array.from({ length: n }, (_, k) => `<p>${p}${from + k}</p>`).join('');
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" font-family="sans-serif" font-size="10pt" line-height="12pt" widows="1" orphans="1" xml:lang="en"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="200pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
const FL = (p: string, n: number) => Array.from({ length: n }, (_, k) => `<fo:block>${p}${k + 1}</fo:block>`).join('');

describe('罫線・padding のある段組は、ページをまたいで段を続ける (HTML)', () => {
  for (const style of [undefined, 'ah'] as const) {
    const opts: Record<string, string> = style ? { style } : {};
    it(`ページより長い段組は、ページごとの断片に分かれ、はみ出さない (${style ?? '既定'})`, async () => {
      const r = await lay(html(`<p>head</p><div class="m">${P('a', 60)}</div><p>tail</p>`), opts);
      expect(r.warnings).not.toMatch(/ページより大きい/);
      expect(r.pages).toBe(3);
      // どの行も、本文の領域 (y = 20..180) の中
      for (const l of r.lines.filter((l) => /^a/.test(l.t))) expect(l.bottom).toBeLessThanOrEqual(180.01);
      // 1 ページ目の段: head (12pt) と上の罫線・padding (9pt) の後ろの 139pt に 11 行ずつ
      expect(r.lines.filter((l) => l.page === 0 && /^a/.test(l.t)).length).toBe(22);
      // 断片の罫線: 上は最初の断片だけ、下は最後の断片だけ (box-decoration-break: slice)
      expect(r.boxes.map((b) => [b.page, b.top, b.bottom])).toEqual([[0, 3, 0], [1, 0, 0], [2, 0, 3]]);
      // 最後の断片の下の罫線・padding の後ろに tail
      const last = r.boxes[2];
      expect(at(r, 'tail')).toMatchObject({ page: 2 });
      expect(at(r, 'tail')!.y).toBeCloseTo(last.y + last.h, 1);
    });

    it(`box-decoration-break: clone は、どの断片にも上下の罫線・padding を付け、その分を段の高さから引く (${style ?? '既定'})`, async () => {
      const r = await lay(html(`<div class="m" style="box-decoration-break:clone">${P('a', 60)}</div>`), opts);
      expect(r.warnings).not.toMatch(/ページより大きい/);
      expect(r.boxes.every((b) => b.top === 3 && b.bottom === 3)).toBe(true);
      for (const b of r.boxes) expect(b.y + b.h).toBeLessThanOrEqual(180.01);
    });

    it(`段組の中の break-before: page は、ページを区切る (${style ?? '既定'})`, async () => {
      const r = await lay(html(`<div class="m">${P('a', 5)}<p style="break-before:page">x1</p>${P('b', 8)}</div>`), opts);
      expect(at(r, 'a5')?.page).toBe(0);
      expect(at(r, 'x1')).toMatchObject({ page: 1, x: 23 });
      expect(r.boxes.map((b) => [b.page, b.top, b.bottom])).toEqual([[0, 3, 0], [1, 0, 3]]);
    });

  }
});

describe('罫線・padding のある段組のコンテナは、ページをまたいで段を続ける (XSL-FO)', () => {
  for (const compat of ['spec', 'antenna'] as const) {
    it(`ページより長い段組と、段組の中の break-before="page" (${compat})`, async () => {
      const bc = (inner: string, a = '') => `<fo:block-container axf:column-count="2" axf:column-gap="10pt" padding="6pt" border="3pt solid black"${a}>${inner}</fo:block-container>`;
      const r = await lay(fo(`<fo:block>head</fo:block>${bc(FL('a', 60))}<fo:block>tail</fo:block>`), { compat });
      expect(r.warnings).not.toMatch(/ページより大きい/);
      for (const l of r.lines) expect(l.bottom).toBeLessThanOrEqual(180.01);
      // conditionality="discard" (初期値): 切れ目には罫線を残さない
      expect(r.boxes.map((b) => [b.top, b.bottom])).toEqual([[3, 0], [0, 0], [0, 3]]);
      // retain: どの断片にも残す (XSL 1.1 §7.8.3 の border-before-width.conditionality)
      const k = await lay(fo(bc(FL('a', 60), ' border-before-width.conditionality="retain" border-after-width.conditionality="retain"')), { compat });
      expect(k.boxes.every((b) => b.top === 3 && b.bottom === 3)).toBe(true);
      for (const b of k.boxes) expect(b.y + b.h).toBeLessThanOrEqual(180.01);
      const b = await lay(fo(bc(`${FL('a', 5)}<fo:block break-before="page">x1</fo:block>${FL('b', 8)}`)), { compat });
      expect(at(b, 'a5')?.page).toBe(0);
      expect(at(b, 'x1')?.page).toBe(1);
    });
  }
});

describe('段組の段の中の、罫線・padding のある段組 (入れ子) は、外の段をまたいで分かれる', () => {
  // 外の段組 (2 段・段間 10pt・上下の罫線 2pt と padding 4pt) の中の、段組 (2 段・段間 6pt・上下の罫線 1pt と padding 4pt) の 60 行
  const doc = html(
    `<p>head</p><div class="o">${P('a', 3)}<div class="i">${P('b', 60)}</div>${P('c', 5)}</div><p>tail</p>`,
    '.o{columns:2;column-gap:10pt;padding:4pt 0;border-top:2pt solid black;border-bottom:2pt solid black} .i{columns:2;column-gap:6pt;padding:4pt 0;border-top:1pt solid red;border-bottom:1pt solid red}',
  );
  it('行の位置は Chromium と同じ', async () => {
    const r = await lay(doc);
    // Chromium で印刷した PDF の行の位置 (行の箱の上端。Kumiori の行の上端と同じ所になるように、字の上端からの差を足したもの)
    const want: Array<[string, number, number, number]> = [
      ['b1', 0, 20, 79], ['b9', 0, 85.5, 79], ['b17', 0, 155, 38], ['b28', 0, 220.5, 38], ['b38', 0, 220.5, 158],
      ['b39', 1, 20, 20], ['b47', 1, 85.5, 20], ['b55', 1, 155, 20], ['b58', 1, 220.5, 20], ['c1', 1, 155, 61], ['tail', 1, 20, 127],
    ];
    for (const [t, page, x, y] of want) {
      const l = at(r, t);
      expect(l, t).toBeDefined();
      expect([t, l!.page, l!.x, l!.y]).toEqual([t, page, expect.closeTo(x, 0) as unknown as number, expect.closeTo(y, 0) as unknown as number]);
    }
    expect(r.warnings).not.toMatch(/ページより大きい|収まりません/);
  });
});

describe('段組の入れ子の深さ 3 以上の、罫線・padding のある段組は、1 つの箱に組む (D-157。design/nested-multicol.md)', () => {
  it('ページより長ければ、ページの下へはみ出し、警告を出す', async () => {
    const css = '.m{columns:2;column-gap:6pt;padding:2pt 0;border-top:1pt solid black}';
    const r = await lay(html(`<div class="m"><div class="m"><div class="m">${P('a', 80)}</div></div></div>`, css));
    expect(r.warnings).toMatch(/ボックスがページより大きいため溢れます/);
    // 深さ 2 までなら、ページをまたいで分け、警告を出さない
    const two = await lay(html(`<div class="m"><div class="m">${P('a', 80)}</div></div>`, css));
    expect(two.warnings).not.toMatch(/ページより大きい/);
    expect(two.pages).toBeGreaterThan(1);
  }, 120_000);
});

