/**
 * text-overflow (CSS Overflow 3 §5.1・Overflow 4)・overflow-block・overflow-inline (Overflow 3 §3.1)・overflow-clip-margin (Overflow 4 §3.2)。
 * 描いた形の Chromium との比べは test/paintChromium.test.ts の text-overflow・overflow-x の見本
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml, childrenOf, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const doc = (body: string) => `<!doctype html><html><head><style>@page { size: 300pt 300pt; margin: 0 } body { margin: 0; font: 16px/20px sans-serif }</style></head><body>${body}</body></html>`;

/** 字 (text と、ページの上の x の範囲) と、切り抜く箱 */
async function scan(body: string) {
  const r = await typesetHtml(doc(body), { loadFont: loadCachedFont });
  const glyphs: Array<{ text: string; x: number; w: number }> = [];
  const clips: Array<{ clipEdge?: unknown }> = [];
  const rec = (a: AreaNode, ox: number) => {
    const g = a as unknown as { type: string; x?: number; width?: number; text?: string; clip?: boolean; clipEdge?: unknown; padding?: { left?: number }; border?: { left?: { width: number } } };
    const x = ox + (g.x ?? 0);
    if (g.type === 'glyph') glyphs.push({ text: g.text ?? '', x, w: g.width ?? 0 });
    if (g.clip) clips.push({ clipEdge: g.clipEdge });
    for (const c of childrenOf(a)) rec(c, x + (g.padding?.left ?? 0) + (g.border?.left?.width ?? 0));
  };
  rec(r.areaTree.sheets[0].page as unknown as AreaNode, 0);
  return { glyphs, clips, text: glyphs.map((g) => g.text).join(''), warnings: r.warnings };
}

const LONG = 'Typesetting with Kumiori engine';
const box = (style: string, text = LONG) => `<div style="width:150px;white-space:nowrap;overflow:hidden;${style}">${text}</div>`;

describe('text-overflow', () => {
  it('ellipsis: 行の右の端からはみ出す字を省き、U+2026 を端の内側に置く', async () => {
    const s = await scan(box('text-overflow:ellipsis'));
    expect(s.text.endsWith('…')).toBe(true);
    expect(s.text.length).toBeLessThan(LONG.length);
    const last = s.glyphs[s.glyphs.length - 1];
    expect(last.x + last.w).toBeLessThanOrEqual(112.5 + 0.01);
    expect(s.warnings).toEqual([]);
  });
  it('文字列の値・clip (何も足さない)・overflow が visible なら効かない', async () => {
    expect((await scan(box("text-overflow:'[x]'"))).text.endsWith('[x]')).toBe(true);
    expect((await scan(box('text-overflow:clip'))).text).toBe(LONG);
    expect((await scan(box('text-overflow:ellipsis;overflow:visible'))).text).toBe(LONG);
    // はみ出さない行には足さない
    expect((await scan(box('text-overflow:ellipsis', 'short'))).text).toBe('short');
  });
  it('右から左の行は左の端に置く。2 つの値は左の端・右の端', async () => {
    const rtl = await scan(box('text-overflow:ellipsis;direction:rtl'));
    const e = rtl.glyphs.find((g) => g.text === '…')!;
    expect(e.x).toBeLessThan(Math.min(...rtl.glyphs.filter((g) => g.text !== '…').map((g) => g.x)));
    expect(e.x).toBeGreaterThanOrEqual(-0.01);
    const two = await scan(box("text-overflow:'<' '>'"));
    expect(two.text.endsWith('>')).toBe(true);
    expect(two.text.includes('<')).toBe(false);
  });
});

describe('overflow-block・overflow-inline・overflow-clip-margin', () => {
  it('overflow-inline・overflow-block は、書字方向で overflow-x・overflow-y に写す (Overflow 3 §3.1)', async () => {
    expect((await scan('<div style="width:50px;height:20px;overflow-inline:clip">x</div>')).clips).toEqual([{ clipEdge: { top: 0, right: 0, bottom: 0, left: 0, axis: 'x' } }]);
    expect((await scan('<div style="width:50px;height:20px;overflow-block:clip">x</div>')).clips).toEqual([{ clipEdge: { top: 0, right: 0, bottom: 0, left: 0, axis: 'y' } }]);
    expect((await scan('<div style="writing-mode:vertical-rl;width:50px;height:20px;overflow-inline:clip">x</div>')).clips).toEqual([{ clipEdge: { top: 0, right: 0, bottom: 0, left: 0, axis: 'y' } }]);
  });
  it('片方が clip で、もう片方が hidden なら、clip は hidden と同じ (両方を padding の箱で切る)', async () => {
    expect((await scan('<div style="height:20px;overflow-x:clip;overflow-y:hidden">x</div>')).clips).toEqual([{}]);
  });
  it('overflow-clip-margin: 箱と長さ (clip のときだけ。hidden では効かない)', async () => {
    expect((await scan('<div style="height:20px;padding:4px;border:2px solid;overflow:clip;overflow-clip-margin:content-box 3px">x</div>')).clips).toEqual([{ clipEdge: { top: -0.75, right: -0.75, bottom: -0.75, left: -0.75 } }]);
    // 罫線 2px + 6px = 8px (6pt)
    expect((await scan('<div style="height:20px;border:2px solid;overflow:clip;overflow-clip-margin:border-box 6px">x</div>')).clips).toEqual([{ clipEdge: { top: 6, right: 6, bottom: 6, left: 6 } }]);
    expect((await scan('<div style="height:20px;overflow:hidden;overflow-clip-margin:20px">x</div>')).clips).toEqual([{}]);
  });
});
