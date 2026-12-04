/**
 * marker-side (CSS Lists 3 §3.7) と、右から左のリストの記号の側。Chromium は marker-side を解釈しないので、ここで確かめる
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml, childrenOf, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 字ごとの x (pt)。字 → x の並び */
async function glyphX(body: string): Promise<Record<string, number[]>> {
  const r = await typesetHtml(`<!doctype html><html><head><style>@page { size: 400pt 400pt; margin: 0 } body { margin: 0 40px; font: 12px/15px sans-serif } ol { margin: 0; padding: 0 30px } li { margin: 0 }</style></head><body>${body}</body></html>`, { loadFont: loadCachedFont });
  const out: Record<string, number[]> = {};
  const rec = (a: AreaNode, ox: number) => {
    const g = a as unknown as { type: string; x?: number; text?: string };
    const x = ox + (g.x ?? 0);
    if (g.type === 'glyph' && g.text) (out[g.text] ??= []).push(Math.round(x * 100) / 100);
    for (const c of childrenOf(a)) rec(c, x);
  };
  rec(r.areaTree.sheets[0].page as unknown as AreaNode, 0);
  return out;
}

describe('marker-side (CSS Lists 3 §3.7)', () => {
  it('左から右のリストの記号は、本文の左', async () => {
    const g = await glyphX('<ol><li>A</li></ol>');
    expect(g['1'][0]).toBeLessThan(g['A'][0]);
    expect(g['.'][0]).toBeLessThan(g['A'][0]);
  });
  it('右から左のリストの記号は、本文の右 (右の字下げ padding-inline-start の中)', async () => {
    const ltr = await glyphX('<ol><li>A</li></ol>');
    const g = await glyphX('<ol dir="rtl"><li>A</li></ol>');
    expect(g['1'][0]).toBeGreaterThan(g['A'][0]);
    // 本文は右の端 (字下げの内側) に寄る。左から右のリストの本文の左の端と、左右が対称
    expect(g['A'][0] - ltr['A'][0]).toBeGreaterThan(200);
  });
  it('match-self (初期値): 項目の書字方向がリストと逆なら、記号は項目の始めの側 (リストの終わりの側)', async () => {
    const g = await glyphX('<ol><li>A</li><li dir="rtl">B</li></ol>');
    expect(g['1'][0]).toBeLessThan(g['A'][0]);
    expect(g['2'][0]).toBeGreaterThan(g['B'][0]);
  });
  it('match-parent: 記号はリストの書字方向の始めの側', async () => {
    const g = await glyphX('<ol style="marker-side:match-parent"><li>A</li><li dir="rtl">B</li></ol>');
    expect(g['2'][0]).toBeLessThan(g['B'][0]);
    expect(Math.abs(g['2'][0] - g['1'][0])).toBeLessThan(8);
  });
});
