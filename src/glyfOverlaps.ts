/**
 * glyfOverlaps — TrueType の単純な字形 ('glyf' の Simple Glyph) の読み書きと、輪郭の重なりの除去 (outlineUnion.ts)。
 * 可変フォントの実体 (fontInstancer.ts) は、字形の最初の点に OVERLAP_SIMPLE の印を付けて書き、PDF に埋め込む部分フォントを作るとき
 * (pdfFont.ts の _addGlyph の差し替え)、印の付いた字形だけ、重なりを取り除く (使う字形だけ。design/variable-font-instances.md の 2)
 */
import { fillDifference, removeOverlaps, reverseContours, type Contour, type Pt } from './outlineUnion';

/** 仕様の丸め (0.5 は上へ) */
const otRound = (v: number) => Math.floor(v + 0.5);

/** 単純な字形 (輪郭を点で持つ) を読んだもの */
export interface SimpleGlyph {
  endPts: number[];
  instructions: Uint8Array;
  flags: Uint8Array;
  xs: Float64Array;
  ys: Float64Array;
}

export function parseSimple(u8: Uint8Array, dv: DataView, at: number, contours: number): SimpleGlyph {
  let o = at + 10;
  const endPts: number[] = [];
  for (let i = 0; i < contours; i++) {
    endPts.push(dv.getUint16(o));
    o += 2;
  }
  const n = contours ? endPts[contours - 1] + 1 : 0;
  const ilen = dv.getUint16(o);
  o += 2;
  const instructions = u8.subarray(o, o + ilen);
  o += ilen;
  const flags = new Uint8Array(n);
  for (let i = 0; i < n; ) {
    const f = u8[o++];
    flags[i++] = f;
    if (f & 0x08) {
      let r = u8[o++];
      while (r-- > 0 && i < n) flags[i++] = f;
    }
  }
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  let v = 0;
  for (let i = 0; i < n; i++) {
    const f = flags[i];
    if (f & 0x02) v += f & 0x10 ? u8[o++] : -u8[o++];
    else if (!(f & 0x10)) {
      v += dv.getInt16(o);
      o += 2;
    }
    xs[i] = v;
  }
  v = 0;
  for (let i = 0; i < n; i++) {
    const f = flags[i];
    if (f & 0x04) v += f & 0x20 ? u8[o++] : -u8[o++];
    else if (!(f & 0x20)) {
      v += dv.getInt16(o);
      o += 2;
    }
    ys[i] = v;
  }
  return { endPts, instructions, flags, xs, ys };
}

/**
 * 字形の輪郭の重なりを取り除いた点の並び (outlineUnion.ts。design/variable-font-instances.md の 2)。重なりが無い・取り除けない・塗りが変わる
 * (画素で比べて、塗られた画素の 0.5% を超えて違う) ときは undefined。点の番号が変わるので、ヒントの命令は捨てる
 */
function withoutOverlaps(sg: SimpleGlyph, xs: Int32Array, ys: Int32Array): { g: SimpleGlyph; xs: Int32Array; ys: Int32Array } | undefined {
  if (sg.endPts.length === 0 || xs.length > MAX_UNION_POINTS) return undefined;
  // TrueType の輪郭 (2 次。続く 2 つの曲線の点の間には、中点に線の点がある) を、辺の並びにする
  const contours: Contour[] = [];
  let start = 0;
  for (const end of sg.endPts) {
    const n = end - start + 1;
    if (n < 2) {
      start = end + 1;
      continue;
    }
    const on = (i: number) => (sg.flags[start + i] & 1) !== 0;
    const pt = (i: number): Pt => [xs[start + i], ys[start + i]];
    // 線の点から始める (どの点も曲線の点なら、最初の 2 点の中点から)
    let first = -1;
    for (let i = 0; i < n; i++) if (on(i)) {
      first = i;
      break;
    }
    const seq: Array<{ p: Pt; on: boolean }> = [];
    if (first < 0) {
      const a = pt(0);
      const b = pt(1);
      seq.push({ p: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], on: true });
      for (let k = 1; k <= n; k++) seq.push({ p: pt(k % n), on: false });
    } else for (let k = 0; k <= n; k++) seq.push({ p: pt((first + k) % n), on: on((first + k) % n) });
    const c: Contour = [];
    let cur = seq[0].p;
    for (let k = 1; k < seq.length; k++) {
      const q = seq[k];
      if (q.on) {
        c.push([cur, q.p]);
        cur = q.p;
        continue;
      }
      const next = seq[k + 1] ?? seq[1];
      const end2: Pt = next.on ? next.p : [(q.p[0] + next.p[0]) / 2, (q.p[1] + next.p[1]) / 2];
      c.push([cur, q.p, end2]);
      cur = end2;
      if (next.on) k++;
    }
    contours.push(c.filter((e) => e.some((p) => p[0] !== e[0][0] || p[1] !== e[0][1])));
    start = end + 1;
  }
  let merged: Contour[] | undefined;
  try {
    merged = removeOverlaps(contours);
  } catch {
    return undefined;
  }
  if (!merged) return undefined;
  // TrueType の外形は時計回り。点は整数に丸める
  const out = reverseContours(merged).map((c) => c.map((e) => e.map(([x, y]) => [otRound(x), otRound(y)] as Pt)));
  const fd = fillDifference(contours, out, 64);
  if (fd.diff > Math.max(2, 0.005 * fd.filled)) return undefined;
  const px: number[] = [];
  const py: number[] = [];
  const fl: number[] = [];
  const endPts: number[] = [];
  for (const c of out) {
    for (const e of c) {
      // 辺の始めの点 (線の点) と、2 次の制御点 (曲線の点)
      px.push(e[0][0]);
      py.push(e[0][1]);
      fl.push(1);
      if (e.length === 3) {
        px.push(e[1][0]);
        py.push(e[1][1]);
        fl.push(0);
      }
    }
    endPts.push(px.length - 1);
  }
  if (px.length > 0xffff) return undefined;
  return { g: { endPts, instructions: new Uint8Array(0), flags: Uint8Array.from(fl), xs: new Float64Array(px), ys: new Float64Array(py) }, xs: Int32Array.from(px), ys: Int32Array.from(py) };
}

/** 重なりを取り除く字形の点の数の上限 (超える字形はそのまま。交点を求める手間は辺の数の 2 乗) */
const MAX_UNION_POINTS = 2000;

/** 単純な字形を書き出す (座標は整数)。点が重なりうるので、最初の点に OVERLAP_SIMPLE を立てる ('glyf' の Simple glyph flags。overlap が false なら立てない) */
export function writeSimple(g: SimpleGlyph, xs: Int32Array, ys: Int32Array, bbox: [number, number, number, number], overlap = true): Uint8Array {
  const n = xs.length;
  const flags = new Uint8Array(n);
  const xb: number[] = [];
  const yb: number[] = [];
  let px = 0;
  let py = 0;
  for (let i = 0; i < n; i++) {
    let f = (g.flags[i] & 0x01) | (i === 0 && overlap ? 0x40 : 0);
    const dx = xs[i] - px;
    const dy = ys[i] - py;
    if (dx === 0) f |= 0x10;
    else if (dx >= -255 && dx <= 255) {
      f |= 0x02 | (dx > 0 ? 0x10 : 0);
      xb.push(Math.abs(dx));
    } else xb.push((dx >> 8) & 0xff, dx & 0xff);
    if (dy === 0) f |= 0x20;
    else if (dy >= -255 && dy <= 255) {
      f |= 0x04 | (dy > 0 ? 0x20 : 0);
      yb.push(Math.abs(dy));
    } else yb.push((dy >> 8) & 0xff, dy & 0xff);
    flags[i] = f;
    px = xs[i];
    py = ys[i];
  }
  const fb: number[] = [];
  for (let i = 0; i < n; ) {
    let r = 1;
    while (i + r < n && flags[i + r] === flags[i] && r < 256) r++;
    if (r > 1) fb.push(flags[i] | 0x08, r - 1);
    else fb.push(flags[i]);
    i += r;
  }
  const size = 10 + g.endPts.length * 2 + 2 + g.instructions.length + fb.length + xb.length + yb.length;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setInt16(0, g.endPts.length);
  dv.setInt16(2, bbox[0]);
  dv.setInt16(4, bbox[1]);
  dv.setInt16(6, bbox[2]);
  dv.setInt16(8, bbox[3]);
  let o = 10;
  for (const e of g.endPts) {
    dv.setUint16(o, e);
    o += 2;
  }
  dv.setUint16(o, g.instructions.length);
  o += 2;
  out.set(g.instructions, o);
  o += g.instructions.length;
  out.set(fb, o);
  o += fb.length;
  out.set(xb, o);
  o += xb.length;
  out.set(yb, o);
  return out;
}

/**
 * 1 つの字形のデータ (glyf の 1 字形分) の重なりを取り除いたもの。単純な字形で、最初の点に OVERLAP_SIMPLE (0x40) の印があるものだけ。
 * 重なりが無い・取り除けない・塗りが変わるときは undefined (元のまま使う)
 */
export function glyphWithoutOverlaps(data: Uint8Array): Uint8Array | undefined {
  if (data.length < 12) return undefined;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const contours = dv.getInt16(0);
  if (contours <= 0) return undefined;
  let sg: SimpleGlyph;
  try {
    sg = parseSimple(data, dv, 0, contours);
  } catch {
    return undefined;
  }
  if (!sg.flags.length || !(sg.flags[0] & 0x40)) return undefined;
  const xs = Int32Array.from(sg.xs);
  const ys = Int32Array.from(sg.ys);
  const m = withoutOverlaps(sg, xs, ys);
  if (!m) return undefined;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  m.xs.forEach((x, i) => {
    const y = m.ys[i];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  });
  return writeSimple(m.g, m.xs, m.ys, [x0, y0, x1, y1], false);
}
