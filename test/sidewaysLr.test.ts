/**
 * writing-mode: sideways-lr (CSS Writing Modes 4 §3.2): vertical-lr に字を横倒しにして組んだ行を、行ごとに 180° 回して描く。
 * 行の中の画像は向きを戻す (行の 180° にもう 180°)。描いた形の Chromium との比べは test/paintChromium.test.ts の sideways の見本
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml, childrenOf, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const PNG1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

async function areas(body: string): Promise<Array<{ type: string; orientation?: number; writingMode?: string }>> {
  const r = await typesetHtml(`<!doctype html><html><head><style>@page { size: 300pt 300pt; margin: 0 } body { margin: 0; font: 12px/15px sans-serif }</style></head><body>${body}</body></html>`, { loadFont: loadCachedFont });
  const out: Array<{ type: string; orientation?: number; writingMode?: string }> = [];
  const rec = (a: AreaNode) => {
    out.push(a as unknown as { type: string; orientation?: number });
    for (const c of childrenOf(a)) rec(c);
  };
  rec(r.areaTree.sheets[0].page as unknown as AreaNode);
  return out;
}

describe('writing-mode: sideways-lr', () => {
  it('行は vertical-lr で組み、行ごとに 180° 回す。画像は向きを戻す', async () => {
    const a = await areas(`<div style="writing-mode:sideways-lr;height:200px">ab <img src="${PNG1}" style="width:10px;height:10px"> cd</div>`);
    const lines = a.filter((x) => x.type === 'line');
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => l.orientation === 180 && l.writingMode === 'vertical-lr')).toBe(true);
    const img = a.find((x) => x.type === 'image')!;
    expect(img.orientation).toBe(180);
  });
  it('中の横書きの箱の行は回さない。sideways-rl の行も回さない', async () => {
    const a = await areas('<div style="writing-mode:sideways-lr;height:200px"><div style="writing-mode:horizontal-tb;width:100px">x</div></div><div style="writing-mode:sideways-rl;height:100px">y</div>');
    const lines = a.filter((x) => x.type === 'line');
    expect(lines.map((l) => l.orientation ?? 0)).toEqual([0, 0]);
  });
});
