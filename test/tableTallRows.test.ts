/**
 * 1 ページより高い表の行を、分けて置く (溢れさせて、ページの外の字を失わない。CSS Fragmentation 3 §4.4)。
 *  - 繰り返さない見出し (thead)・フッター (tfoot) の行 (CSS 2.1 §17.2・CSS Tables 3 §6.2: 1 ページに入らない見出し・フッターは繰り返さない)
 *  - 行の前の強制の区切り (break-before: page) の後ろのページにも入らない行
 *  - 次の行と離さない行 (セルの最後の子の break-after: avoid が伝わったもの。見出しの既定)
 * どれも、組版の生成した文書の性質の試験 (scripts/check-properties.mjs の字の保存) で見つけたもの
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml, walkAreaTree } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const LONG = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'.repeat(4);
const page = (body: string) => `<!doctype html><html lang="ja"><head><style>@page { size: 200pt 200pt; margin: 10mm } body { font-size: 10pt }</style></head><body>${body}</body></html>`;

/** 組んだ字 (エリアツリーの字の領域を、ページの順に並べたもの) と、ページの数・警告 */
async function typesetText(html: string) {
  const r = await typesetHtml(html, { loadFont: loadCachedFont });
  const chars: string[] = [];
  walkAreaTree(r.areaTree, (a) => {
    if (a.type === 'glyph') chars.push(a.text);
  });
  return { text: chars.join(''), pages: r.areaTree.sheets.length, warnings: r.warnings };
}

describe('1 ページより高い表の行を分ける', () => {
  for (const group of ['thead', 'tfoot'])
    it(`繰り返さない ${group} の 1 ページより高い行を、本体の行と同じく分ける`, async () => {
      const r = await typesetText(page(`<table style="width:100%"><${group}><tr><th>${LONG}</th><th>短い</th><th>ん</th></tr></${group}><tbody><tr><td>本体</td><td>x</td><td>y</td></tr></tbody></table>`));
      expect(r.warnings.filter((w) => /溢れ/.test(w))).toEqual([]);
      expect(r.pages).toBeGreaterThan(1);
      for (const c of [...new Set(LONG)]) expect(r.text).toContain(c);
      expect(r.text).toContain('本体');
    });

  it('行の前の強制の区切りの後ろのページにも入らない行を、分ける', async () => {
    const r = await typesetText(page(`<table><tbody><tr></tr><tr><td><div style="break-before:page;font-size:1.5em">${LONG}</div><div>最後</div></td></tr></tbody></table>`));
    expect(r.warnings.filter((w) => /溢れ/.test(w))).toEqual([]);
    expect(r.text).toContain('最後');
  });

  for (const [name, body] of [
    ['セルの最後が break-after: avoid のブロック', `<div style="break-after:avoid">${LONG}</div>`],
    ['セルの最後が見出し (既定の break-after: avoid)', `<h2>${LONG}</h2>`],
  ])
    for (const next of [false, true])
      it(`次の行と離さない行 (${name}${next ? '。後ろに行がある' : ''}) も、新しいページに入らなければ分ける`, async () => {
        const r = await typesetText(page(`<table><tbody><tr><td>${body}</td></tr>${next ? '<tr><td>次の行</td></tr>' : ''}</tbody></table>`));
        expect(r.warnings.filter((w) => /溢れ/.test(w))).toEqual([]);
        expect(r.pages).toBeGreaterThan(1);
        if (next) expect(r.text).toContain('次の行');
      });
});
