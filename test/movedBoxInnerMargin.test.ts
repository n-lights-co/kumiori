/**
 * 改ページで、padding のある箱を丸ごと次のページへ送るとき、箱の中の最初の子の上の margin を残す (CSS Fragmentation 3 §5.2:
 * 区切りに接する margin だけを捨て、padding の後ろの margin は区切りに接しない)。以前は、箱を開き直すときに捨て、子の位置が margin の分だけずれた
 * (負の margin で padding に食い込ませた見出しの帯: Sphinx の注記の囲み)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { childrenOf, DEFAULT_FONTS, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 字 ch の、ページの上端からの位置と、ページの番号 */
function findGlyph(sheets: AreaNode[], ch: string): { page: number; y: number } | undefined {
  for (let p = 0; p < sheets.length; p++) {
    let found: number | undefined;
    const rec = (a: AreaNode, oy: number) => {
      const n = a as AreaNode & { y?: number; text?: string };
      const y = oy + (n.y ?? 0);
      if (found === undefined && a.type === 'glyph' && n.text === ch) found = y;
      for (const c of childrenOf(a)) rec(c, y);
    };
    rec(sheets[p], 0);
    if (found !== undefined) return { page: p, y: found };
  }
  return undefined;
}

describe('丸ごと次のページへ送った、padding のある箱の中の margin', () => {
  for (const mt of ['-6pt', '8pt']) {
    it(`最初の子の上の margin (${mt}) を、次のページでも padding の後ろに空ける`, async () => {
      const box = `<div style="padding:12pt;background:#eee"><p style="margin:${mt} 0 0;padding:4pt">T</p><p style="margin:0">body</p></div>`;
      const css = `<style>@page{size:300pt 300pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0}</style>`;
      // 比べ: ページの頭から置いた箱
      const top = await typeset(`<!doctype html>${css}${box}`, { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
      const want = findGlyph(top.areaTree.sheets, 'T')!;
      // ページの終わり近くで、箱の最初の子が入らずに送られる
      const moved = await typeset(`<!doctype html>${css}<p>x</p><div style="height:236pt"></div>${box}`, { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
      const got = findGlyph(moved.areaTree.sheets, 'T')!;
      expect(got.page).toBe(1);
      expect(got.y).toBeCloseTo(want.y, 1);
    }, 300_000);
  }
});
