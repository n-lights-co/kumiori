/**
 * ページより高い CSS の float は、ページで分ける (CSS Fragmentation 3 §2: float は分けられる箱)。ページに入る float は、分けずに次のページへ送る。
 * XSL-FO の fo:float は分けない (XSL 1.1 §6.10.2 は、side float をページで分けることを定めない。溢れて警告)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typeset, walkAreaTree } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const LONG = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'.repeat(3);
const html = (body: string) => `<!doctype html><html lang="ja"><head><style>@page { size: 200pt 200pt; margin: 10mm } body { font-size: 10pt }</style></head><body>${body}</body></html>`;

async function run(text: string, kind: 'html' | 'fo' = 'html') {
  const r = await typeset(text, { loadFont: loadCachedFont, kind });
  const chars: string[] = [];
  /** ページごとの、背景の色 #c00000 の箱の数 */
  const boxes: number[] = [];
  r.areaTree.sheets.forEach((sh, k) => {
    boxes[k] = 0;
    walkAreaTree({ ...r.areaTree, sheets: [sh] }, (a) => {
      if (a.type === 'glyph') chars.push(a.text);
      if ((a as { backgroundColor?: string }).backgroundColor === '#c00000') boxes[k]++;
    });
  });
  return { text: chars.join(''), pages: r.areaTree.sheets.length, warnings: r.warnings, boxes };
}

describe('ページより高い CSS の float を分ける', () => {
  it('ブロックの float を、ページで分け、字を失わない', async () => {
    const r = await run(html(`<div style="float:left;width:60pt;background:#c00000">${LONG}</div><p>本文</p>`));
    expect(r.warnings.filter((w) => /溢れ/.test(w))).toEqual([]);
    expect(r.pages).toBeGreaterThan(1);
    expect(r.boxes.filter((n) => n > 0).length).toBeGreaterThan(1);
    for (const c of new Set(LONG)) expect(r.text).toContain(c);
  });

  it('行の中に書いた float も分ける', async () => {
    const r = await run(html(`<p>前の字<span style="float:right;width:60pt;background:#c00000">${LONG}</span>本文</p>`));
    expect(r.warnings.filter((w) => /溢れ/.test(w))).toEqual([]);
    for (const c of new Set(LONG)) expect(r.text).toContain(c);
  });

  it('ページに入る float は分けずに、次のページへ送る', async () => {
    const r = await run(html(`<p>${'前の段落の字。'.repeat(30)}</p><div style="float:left;width:150pt;height:120pt;background:#c00000"></div><p>後</p>`));
    expect(r.boxes.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it('XSL-FO の fo:float は分けない (溢れて警告)', async () => {
    const fo = `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="200pt" page-height="200pt" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block><fo:float float="start"><fo:block-container width="60pt"><fo:block>${LONG}</fo:block></fo:block-container></fo:float>本文</fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const r = await run(fo, 'fo');
    expect(r.warnings.some((w) => /float がページより大きい/.test(w))).toBe(true);
  });
});
