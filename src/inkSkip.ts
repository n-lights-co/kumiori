/**
 * inkSkip — 下線・上線を、字の形と重なる所で切る (CSS の text-decoration-skip-ink。CSS Text Decoration 4 §2.10.4)。
 * 字の輪郭 (Sheet の座標の図形) と線の帯が重なる所を、線の長い向きの区間の並びにし、その区間を少し広げて (§2.10.4: 字の輪郭の両側に、
 * 少しの距離を空ける)、線から切り抜く形 (偶奇規則の切り抜き) にする。区間は、帯の中にある輪郭の辺の広がりと、帯の上・中・下の 3 本の走査線で
 * 塗られる所 (非零の巻き数) の和
 */
import type { Seg } from './matrix';

type Pt = [number, number];

/** 輪郭を折れ線にする (3 次ベジェは 8 つに分ける) */
function polylines(segs: readonly Seg[]): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  for (const s of segs) {
    if (s.op === 'M') {
      if (cur.length > 1) out.push(cur);
      cur = [[s.x, s.y]];
      x = sx = s.x;
      y = sy = s.y;
    } else if (s.op === 'L') {
      cur.push([s.x, s.y]);
      x = s.x;
      y = s.y;
    } else if (s.op === 'C') {
      for (let k = 1; k <= 8; k++) {
        const t = k / 8;
        const u = 1 - t;
        cur.push([u * u * u * x + 3 * u * u * t * s.x1 + 3 * u * t * t * s.x2 + t * t * t * s.x, u * u * u * y + 3 * u * u * t * s.y1 + 3 * u * t * t * s.y2 + t * t * t * s.y]);
      }
      x = s.x;
      y = s.y;
    } else {
      cur.push([sx, sy]);
      x = sx;
      y = sy;
    }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/**
 * 字の輪郭 segs が、帯 (向き across の座標が lo〜hi の所) に重なる区間 (向き along の座標の [始め, 終わり] の並び。重なりは合わせる)。
 * horizontal なら along は x (横の線)、そうでなければ y (縦書きの縦の線)
 */
export function inkSpans(segs: readonly Seg[], horizontal: boolean, lo: number, hi: number): Array<[number, number]> {
  const polys = polylines(segs);
  const A = horizontal ? 0 : 1;
  const C = horizontal ? 1 : 0;
  const spans: Array<[number, number]> = [];
  // 1. 帯の中にある辺の広がり
  for (const pl of polys)
    for (let k = 0; k + 1 < pl.length; k++) {
      const p = pl[k];
      const q = pl[k + 1];
      const c0 = p[C];
      const c1 = q[C];
      if (Math.max(c0, c1) < lo || Math.min(c0, c1) > hi) continue;
      // 辺を帯の中の部分に切る
      const at = (c: number) => (c1 === c0 ? p[A] : p[A] + ((q[A] - p[A]) * (c - c0)) / (c1 - c0));
      const t0 = Math.max(Math.min(c0, c1), lo);
      const t1 = Math.min(Math.max(c0, c1), hi);
      const a0 = c1 === c0 ? Math.min(p[A], q[A]) : at(t0);
      const a1 = c1 === c0 ? Math.max(p[A], q[A]) : at(t1);
      spans.push([Math.min(a0, a1), Math.max(a0, a1)]);
    }
  // 2. 走査線で塗られる所 (非零の巻き数)
  for (const c of [lo, (lo + hi) / 2, hi]) {
    const xs: Array<[number, number]> = [];
    for (const pl of polys)
      for (let k = 0; k + 1 < pl.length; k++) {
        const p = pl[k];
        const q = pl[k + 1];
        if (p[C] === q[C]) continue;
        const up = q[C] > p[C];
        if (up ? c < p[C] || c >= q[C] : c < q[C] || c >= p[C]) continue;
        xs.push([p[A] + ((q[A] - p[A]) * (c - p[C])) / (q[C] - p[C]), up ? 1 : -1]);
      }
    xs.sort((m, n) => m[0] - n[0]);
    let w = 0;
    for (let k = 0; k < xs.length; k++) {
      const before = w;
      w += xs[k][1];
      if (before === 0 && w !== 0) {
        let e = k + 1;
        let ww = w;
        while (e < xs.length && ww !== 0) ww += xs[e++][1];
        spans.push([xs[k][0], xs[Math.min(e, xs.length) - 1][0]]);
      }
    }
  }
  spans.sort((m, n) => m[0] - n[0]);
  const merged: Array<[number, number]> = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  return merged;
}

/**
 * 線の箱 (x, y, w, h) から、区間 spans (線の長い向きの座標) を gap だけ広げて抜いた切り抜きの形 (偶奇規則で使う)。
 * 抜く所が無ければ undefined
 */
export function inkClip(x: number, y: number, w: number, h: number, horizontal: boolean, spans: ReadonlyArray<[number, number]>, gap: number): Seg[] | undefined {
  const rect = (x0: number, y0: number, x1: number, y1: number): Seg[] => [
    { op: 'M', x: x0, y: y0 },
    { op: 'L', x: x1, y: y0 },
    { op: 'L', x: x1, y: y1 },
    { op: 'L', x: x0, y: y1 },
    { op: 'Z' },
  ];
  // 外の矩形は、線の太さの向きに、太さの数倍だけ広く取る (波線などの、箱から少しはみ出す線も切る。線の長さほどに広げると、
  // PNG の切り抜きの板が、行ごとにページの大きさになる)
  const pad = 3 * Math.min(w, h) + 2;
  const out: Seg[] = horizontal ? rect(x - 1, y - pad, x + w + 1, y + h + pad) : rect(x - pad, y - 1, x + w + pad, y + h + 1);
  const lo = horizontal ? x : y;
  const hi = horizontal ? x + w : y + h;
  // 抜く区間 (広げたもの)。間に残る線が線の太さより短ければ、つないで抜く (字の間の、点のように短い線を残さない)
  const minPiece = Math.min(w, h);
  const holes: Array<[number, number]> = [];
  for (const [a0, a1] of spans) {
    const s0 = Math.max(a0 - gap, lo - 1);
    const s1 = Math.min(a1 + gap, hi + 1);
    if (s1 <= s0) continue;
    const last = holes[holes.length - 1];
    if (last && s0 - last[1] < minPiece) last[1] = Math.max(last[1], s1);
    else holes.push([s0, s1]);
  }
  if (!holes.length) return undefined;
  for (const [s0, s1] of holes) out.push(...(horizontal ? rect(s0, y - pad, s1, y + h + pad) : rect(x - pad, s0, x + w + pad, s1)));
  return out;
}
