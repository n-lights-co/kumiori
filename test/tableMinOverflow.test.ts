/**
 * 列の最小の幅の和が使える幅を超える CSS の表 (CSS 2.1 §17.5.2.2): 表の幅は、指定の幅 (または包含ブロックの幅) と、
 * 列の最小の幅の和 (MIN) の大きい方で、表は包含ブロックからはみ出す (Chromium・WeasyPrint と同じ)。
 * 以前は、列の最小の幅を使える幅に縮めていたので、切れない語がセルからはみ出し、狭い列の文の行分けが変わっていた。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { childrenOf, DEFAULT_FONTS, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 語の頭の字の、ページの左端からの位置 */
function wordStarts(sheet: AreaNode): Map<string, number> {
  const out = new Map<string, number>();
  const rec = (a: AreaNode, ox: number, oy: number) => {
    const n = a as AreaNode & { x?: number; y?: number; text?: string };
    const x = ox + (n.x ?? 0);
    const y = oy + (n.y ?? 0);
    if (a.type === 'glyph' && n.text && !out.has(n.text)) out.set(n.text, x);
    for (const c of childrenOf(a)) rec(c, x, y);
  };
  rec(sheet, 0, 0);
  return out;
}

describe('列の最小の幅の和が使える幅を超える表', () => {
  it('列を最小の幅のままにし、表を広げる (幅 100% の表も、幅の指定の無い表も)', async () => {
    for (const w of ['width:100%', '']) {
      const html =
        `<!doctype html><style>@page{size:300pt 300pt;margin:20pt} body{margin:0;font:10pt/12pt serif} table{${w};border-spacing:0} td{padding:0}</style>` +
        `<table><tr><td>Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</td><td>Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb</td></tr></table>`;
      const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
      const xs = wordStarts(r.areaTree.sheets[0]);
      const a = xs.get('A')!;
      const b = xs.get('B')!;
      // 2 つ目の列は、1 つ目の列の語の幅 (切れない語) の後ろから始まる (語が重ならない)
      expect(b - a).toBeGreaterThan(150);
    }
  }, 300_000);
});
