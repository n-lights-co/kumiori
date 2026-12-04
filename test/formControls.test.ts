/**
 * フォームの部品の中身 (HTML §4.10.5・§4.10.7・§15.5.15):
 *  - input の value の文字を、部品のボックスの中に描く (空なら placeholder を薄い色で。password は「•」)
 *  - ボタンの input は value (無ければ Submit・Reset)
 *  - ドロップダウンの select は、選んだ option (無ければ無効でない最初の option) の文字だけを描く。リストボックス (multiple・size 2 以上) は option を並べる
 *  - 幅の指定の無い input は、size (既定 20) の字の数の幅
 * Chromium と比べる見本は scripts/layout-chromium-samples.mjs の「input の…」「select は…」
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, childrenOf, typesetHtml, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

type G = { text: string; color?: string };
/** 1 ページ目の字 (文字と色) と、行内の箱 (inline-container) の幅 (pt) */
async function run(body: string) {
  const r = await typesetHtml(`<!DOCTYPE html><html><head><style>@page { margin: 0 } body { margin: 0; font: 16px/20px sans-serif }</style></head><body>${body}</body></html>`, { loadFont: loadCachedFont });
  const glyphs: G[] = [];
  const boxes: number[] = [];
  const rec = (a: AreaNode) => {
    const g = a as unknown as { text?: string; color?: unknown; width?: number };
    if (a.type === 'glyph') glyphs.push({ text: g.text ?? '', color: g.color === undefined ? undefined : String(g.color) });
    // 行内の箱 (inline-container) は、中にブロックを持つ inline の領域
    if (a.type === 'inline' && childrenOf(a).some((k) => k.type === 'block')) boxes.push(Math.round((g.width ?? 0) * 100) / 100);
    for (const c of childrenOf(a)) rec(c);
  };
  rec(r.areaTree.sheets[0].page as unknown as AreaNode);
  return { text: glyphs.map((g) => g.text).join(''), glyphs, boxes, warnings: r.warnings };
}

describe('input の値の文字', () => {
  it('value の文字を描く (直す前は描かなかった)', async () => {
    const r = await run('<p>A<input value="XYZ">B<textarea>TTT</textarea>C</p>');
    expect(r.text).toContain('AXYZBTTTC');
  });
  it('空の input は placeholder を薄い色で描く。value があれば value', async () => {
    const r = await run('<p><input placeholder="名前"></p>');
    expect(r.text).toContain('名前');
    expect(r.glyphs.find((g) => g.text === '名')?.color).toMatch(/757575|117, 117, 117/i);
    expect((await run('<p><input placeholder="名前" value="X"></p>')).text).not.toContain('名前');
  });
  it('password は字の数だけ「•」にする', async () => {
    const r = await run('<p><input type="password" value="abc"></p>');
    expect(r.text).toContain('•••');
    expect(r.text).not.toContain('abc');
  });
  it('ボタンの input は value、無ければ Submit・Reset', async () => {
    expect((await run('<p><input type="submit"><input type="reset"><input type="button" value="Go"></p>')).text).toContain('SubmitResetGo');
  });
  it('checkbox・radio・hidden には字を描かない', async () => {
    expect((await run('<p>a<input type="checkbox" value="on"><input type="radio" value="r"><input type="hidden" value="h">b</p>')).text).toContain('ab');
  });
  it('値の改行は除く。1 行で折り返さない', async () => {
    const r = await run('<div style="width:60px"><input style="width:40px" value="aaaa bbbb cccc"></div>');
    expect(r.text).toContain('aaaa bbbb cccc');
  });
});

describe('input の幅 (size)', () => {
  it('幅の指定が無ければ、size の字の数の幅 (既定 20)', async () => {
    const s5 = (await run('<p><input size="5" style="padding:0;border:0;font:inherit"></p>')).boxes[0];
    const s20 = (await run('<p><input style="padding:0;border:0;font:inherit"></p>')).boxes[0];
    // Arimo 16px: 平均の字の幅 9.30px・外接矩形の幅 52px → size 5 は ceil(46.5) + 52 − 9.30 = 89.7px、20 は ceil(186.1) + 42.7 = 229.7px
    expect(s5).toBeCloseTo(89.7 * 0.75, 0);
    expect(s20).toBeCloseTo(229.7 * 0.75, 0);
  });
  it('幅を書けば、その幅', async () => {
    expect((await run('<p><input size="5" style="width:200px;padding:0;border:0;box-sizing:content-box;font:inherit"></p>')).boxes[0]).toBeCloseTo(150, 1);
  });
});

describe('select', () => {
  it('選んだ option の文字だけを描く (直す前は option を全部並べた)', async () => {
    const r = await run('<p>C<select><option>O1</option><option selected>O2</option></select>D</p>');
    expect(r.text).toContain('CO2D');
    expect(r.text).not.toContain('O1');
  });
  it('selected が無ければ、無効でない最初の option', async () => {
    expect((await run('<p>C<select><option disabled>X</option><option>First</option><option>Second</option></select>D</p>')).text).toContain('CFirstD');
  });
  it('selected が複数なら最後のもの。label の属性があれば、それ', async () => {
    expect((await run('<p><select><option selected>A</option><option selected label="LB">B</option></select></p>')).text).toContain('LB');
  });
  it('リストボックス (multiple・size が 2 以上) は option を並べる', async () => {
    const r = await run('<p><select multiple><option>O1</option><option>O2</option></select></p>');
    expect(r.text).toContain('O1');
    expect(r.text).toContain('O2');
  });
});
