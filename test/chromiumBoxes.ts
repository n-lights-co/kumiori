/**
 * Chromium と比べる試験 (test/gridChromium.test.ts・test/layoutChromium.test.ts) が使う、Kumiori で組んだ背景の色ごとの箱
 */
import { childrenOf, typesetHtml, type AreaNode } from '../src/index';
import { loadCachedFont } from './helpers';

/** Kumiori で組んだ、背景の色ごとの箱 ([x, y, 幅, 高さ]。pt。1 ページ目) */
export async function kumioriBoxes(html: string): Promise<Record<string, number[][]>> {
  const r = await typesetHtml(html, { loadFont: loadCachedFont });
  const out: Record<string, number[][]> = {};
  const sh = r.areaTree.sheets[0];
  // 180° 回した領域 (sideways-lr の行: Area.orientation) の中の箱は、その領域の中で点対称に置き直す (描画と同じ)
  type Box = { key: string; b: number[] };
  const rec = (a: AreaNode, ox: number, oy: number, sink: Box[]) => {
    const g = a as unknown as { x?: number; y?: number; width?: number; height?: number; backgroundColor?: string; orientation?: number; padding?: { left?: number; top?: number }; border?: { left?: { width: number }; top?: { width: number } } };
    const x = ox + (g.x ?? 0);
    const y = oy + (g.y ?? 0);
    const key = g.backgroundColor && g.backgroundColor !== 'transparent' ? String(g.backgroundColor).toLowerCase() : undefined;
    if (key && a.type !== 'line' && a.type !== 'inline') sink.push({ key, b: [x, y, g.width ?? 0, g.height ?? 0] });
    const inner: Box[] = g.orientation === 180 ? [] : sink;
    for (const c of childrenOf(a)) rec(c, x + (g.padding?.left ?? 0) + (g.border?.left?.width ?? 0), y + (g.padding?.top ?? 0) + (g.border?.top?.width ?? 0), inner);
    if (g.orientation === 180) for (const k of inner) sink.push({ key: k.key, b: [2 * x + (g.width ?? 0) - k.b[0] - k.b[2], 2 * y + (g.height ?? 0) - k.b[1] - k.b[3], k.b[2], k.b[3]] });
  };
  const all: Box[] = [];
  rec(sh.page as unknown as AreaNode, 0, 0, all);
  for (const { key, b } of all) (out[key] ??= []).push(b.map((v) => Math.round(v * 100) / 100));
  return out;
}

/**
 * 見本の箱を、Chromium で測った箱と比べ、TOL pt を超えて違う箱を返す (relative の見本は、最初の色の最初の箱からの位置で比べる)。
 * inlineOnly は、行の中の箱を行の向きの位置と長さだけで比べる (真なら横書きの x と幅、'vertical' なら縦書きの y と高さ)
 */
export function boxDiffs(want: Record<string, number[][]>, got: Record<string, number[][]>, tol: number, relative = false, inlineOnly: boolean | 'vertical' = false): string[] {
  const first = Object.keys(want)[0];
  const shift = (b: number[] | undefined, o: number[] | undefined) => (b && relative && o ? [b[0] - o[0], b[1] - o[1], b[2], b[3]] : b);
  const bad: string[] = [];
  for (const [c, want0] of Object.entries(want)) {
    const g = got[c] ?? [];
    want0.forEach((w0, k) => {
      const w = shift(w0, want[first][0])!;
      const b = shift(g[k], got[first]?.[0]);
      if (!b || b.some((v, i) => (!inlineOnly || i % 2 === (inlineOnly === 'vertical' ? 1 : 0)) && Math.abs(v - w[i]) > tol)) bad.push(`${c}: Chromium ${JSON.stringify(w)} / Kumiori ${JSON.stringify(b)}`);
    });
  }
  return bad;
}
