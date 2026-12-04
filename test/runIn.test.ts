/**
 * display: run-in (CSS Display 3 §2.6): run-in の並びの後に、新しい整形文脈を作らないブロックがあれば、その中身の先頭に入る。
 * そうでなければ、行内の箱として組む (並びを包む無名のブロック)。Chromium は run-in を解釈しない (block と同じ) ので、ここで確かめる
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml, childrenOf, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 行 (line の Area) ごとの字 */
async function lines(body: string, css = ''): Promise<string[]> {
  const r = await typesetHtml(`<!doctype html><html><head><style>@page { size: 400pt 400pt; margin: 0 } body { margin: 0; font: 12px/15px sans-serif } p, h3, div { margin: 0 } ${css}</style></head><body>${body}</body></html>`, { loadFont: loadCachedFont });
  const out: string[] = [];
  const text = (a: AreaNode): string => {
    const g = a as unknown as { type: string; text?: string };
    return (g.type === 'text' || g.type === 'glyph' ? (g.text ?? '') : '') + childrenOf(a).map(text).join('');
  };
  const rec = (a: AreaNode) => {
    if ((a as unknown as { type: string }).type === 'line') out.push(text(a));
    else for (const c of childrenOf(a)) rec(c);
  };
  rec(r.areaTree.sheets[0].page as unknown as AreaNode);
  return out;
}

describe('display: run-in (CSS Display 3 §2.6)', () => {
  it('後ろのブロックの最初の行の先頭に入る (間の空白は捨てる)', async () => {
    expect(await lines('<h3 style="display:run-in">Head.</h3>\n<p>Body text</p>')).toEqual(['Head.Body text']);
  });
  it('続いた run-in の並びは、まとめて入り、::before の前に置く', async () => {
    expect(await lines('<dt style="display:run-in">A</dt> <dt style="display:run-in">B</dt><div class=x>c</div>', '.x::before { content: "[" }')).toEqual(['AB[c']);
  });
  it('run-in の書式は run-in の要素のもの (後ろのブロックの書式を受け継がない)', async () => {
    const r = await typesetHtml('<!doctype html><html><body><span style="display:run-in;font-size:30px">H</span><p style="font-size:10px;margin:0">t</p></body></html>', { loadFont: loadCachedFont });
    const sizes: number[] = [];
    const rec = (a: AreaNode) => {
      const g = a as unknown as { type: string; fontSize?: number };
      if (g.type === 'glyph' && g.fontSize) sizes.push(g.fontSize);
      for (const c of childrenOf(a)) rec(c);
    };
    rec(r.areaTree.sheets[0].page as unknown as AreaNode);
    expect(sizes.slice(0, 2)).toEqual([22.5, 7.5]);
  });
  it('後ろが整形文脈を作るブロック・ブロックでないなら、行内の箱として組む', async () => {
    expect(await lines('<h3 style="display:run-in">Head</h3><div style="overflow:hidden">Body</div>')).toEqual(['Head', 'Body']);
    expect(await lines('<h3 style="display:run-in">Head</h3><table><tr><td>Cell</td></tr></table>')).toEqual(['Head', 'Cell']);
    expect(await lines('<div><h3 style="display:run-in">Head</h3> text</div>')).toEqual(['Head text']);
    expect(await lines('<h3 style="display:run-in">Head</h3>')).toEqual(['Head']);
  });
  it('間の回り込み・絶対配置の箱を飛ばす。中にブロックを持つ run-in は入れない', async () => {
    expect(await lines('<h3 style="display:run-in">H</h3><span style="float:right">F</span><p>T</p>')).toContain('HT');
    expect(await lines('<h3 style="display:run-in">H<div>D</div></h3><p>T</p>')).toEqual(['H', 'D', 'T']);
  });
});
