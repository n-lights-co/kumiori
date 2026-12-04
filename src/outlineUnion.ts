/**
 * outlineUnion — 字形の輪郭の重なりを取り除く (非ゼロの規則で塗られる所の外形だけの輪郭にする)。可変フォントを静的なフォントにして
 * 埋め込むとき (fontInstancer.ts) に使う。設計は design/variable-font-instances.md の 2。
 *
 * 手順: (1) 辺 (線分・2 次・3 次のベジェ) の組で、外接矩形が重なるものの交点を、曲線を二分しながら求める。(2) 交点で辺を分ける。
 * (3) 分けた辺ごとに、中点の左と右の少し離れた点の巻き数 (非ゼロの規則) を数え、片側だけが塗られる辺 (外形の辺) を残し、
 * 塗られる側が左になる向きにそろえる。(4) 残した辺を端点でつないで、閉じた輪郭にする。
 * 座標は y 上向き (字形の単位)。結果は、塗られる側が左 (反時計回りが外形)。TrueType の向き (外形は時計回り) には reverseContours で直す。
 * 求められない (辺がつながらない・交点が多すぎる・手間の予算を超えた) ときは undefined。形が変わっていないことの確かめ (画素で比べる) は fillDifference で呼ぶ側がする。
 *
 * 手間の予算: 交点を求める手間は、辺の組の数 (点の数の 2 乗) と、曲線の組ごとの二分の歩み (重なった曲線では上限まで回る) の積で伸びる。
 * 字形 1 つの手間 (二分の歩み・辺の組・巻き数を数える折れ線の点) の合計に予算 (UnionBudget) を持たせ、超えたら取り除かずに元の字形のまま使う。
 * 重なりのある輪郭は、元のままでも非ゼロの規則で正しく塗られる (TrueType の 'glyf' の OVERLAP_SIMPLE・PDF 32000-1 の 8.5.3.3.2) ので、
 * 取り除くのは見た目 (重なった所の縁の描画) をよくするためで、取り除かなくても塗りは変わらない
 */

export type Pt = [number, number];
/** 辺: 点が 2 つなら線分、3 つなら 2 次、4 つなら 3 次のベジェ */
export type Edge = Pt[];
/** 閉じた輪郭 (辺の終わりの点は、次の辺の始めの点と同じ。最後の辺の終わりは最初の辺の始め) */
export type Contour = Edge[];

/** 交点の数の上限 (超えれば、重なりを取り除かない) */
const MAX_HITS = 4096;
/** 曲線を二分して交点を詰める深さと、詰める大きさ (字形の単位) */
const MAX_DEPTH = 40;
const TOL = 1e-2;

/**
 * 重なりの除去にかける手間の予算 (残り。単位は曲線の組の二分の 1 歩ほど)。left が負になったら、そこで止めて、重なりを取り除かない。
 * 複数の字形で 1 つを共にすれば、字形の合計の上限になる (pdfFont.ts の文書ごとの予算)
 */
export interface UnionBudget {
  left: number;
}
/** 字形 1 つの手間の予算の既定 (約 80ms。ふつうのフォントの字形は、ほとんどが数千〜数万で、多くても 10 万ほど。超えるのは、重なった曲線の組の多い字形) */
export const GLYPH_UNION_BUDGET = 200_000;
/** 予算を使う。使い切ったら true */
const spend = (b: UnionBudget, n: number): boolean => (b.left -= n) < 0;

function pointAt(e: Edge, t: number): Pt {
  const u = 1 - t;
  if (e.length === 2) return [u * e[0][0] + t * e[1][0], u * e[0][1] + t * e[1][1]];
  if (e.length === 3) return [u * u * e[0][0] + 2 * u * t * e[1][0] + t * t * e[2][0], u * u * e[0][1] + 2 * u * t * e[1][1] + t * t * e[2][1]];
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [a * e[0][0] + b * e[1][0] + c * e[2][0] + d * e[3][0], a * e[0][1] + b * e[1][1] + c * e[2][1] + d * e[3][1]];
}

function tangentAt(e: Edge, t: number): Pt {
  const u = 1 - t;
  if (e.length === 2) return [e[1][0] - e[0][0], e[1][1] - e[0][1]];
  if (e.length === 3) return [2 * (u * (e[1][0] - e[0][0]) + t * (e[2][0] - e[1][0])), 2 * (u * (e[1][1] - e[0][1]) + t * (e[2][1] - e[1][1]))];
  return [
    3 * (u * u * (e[1][0] - e[0][0]) + 2 * u * t * (e[2][0] - e[1][0]) + t * t * (e[3][0] - e[2][0])),
    3 * (u * u * (e[1][1] - e[0][1]) + 2 * u * t * (e[2][1] - e[1][1]) + t * t * (e[3][1] - e[2][1])),
  ];
}

/** de Casteljau で、辺を t = 0.5 で 2 つに分ける */
function halves(c: Edge): [Edge, Edge] {
  if (c.length === 3) {
    const [p0, p1, p2] = c;
    const a: Pt = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
    const b: Pt = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    const m: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return [[p0, a, m], [m, b, p2]];
  }
  if (c.length === 4) {
    const [p0, p1, p2, p3] = c;
    const a: Pt = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
    const b: Pt = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    const d: Pt = [(p2[0] + p3[0]) / 2, (p2[1] + p3[1]) / 2];
    const e: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const f: Pt = [(b[0] + d[0]) / 2, (b[1] + d[1]) / 2];
    const m: Pt = [(e[0] + f[0]) / 2, (e[1] + f[1]) / 2];
    return [[p0, a, e, m], [m, f, d, p3]];
  }
  const m: Pt = [(c[0][0] + c[1][0]) / 2, (c[0][1] + c[1][1]) / 2];
  return [[c[0], m], [m, c[1]]];
}

/** de Casteljau で、辺の [t0, t1] の部分 */
function subEdge(e: Edge, t0: number, t1: number): Edge {
  const split = (c: Edge, t: number): [Edge, Edge] => {
    const left: Pt[] = [];
    const right: Pt[] = [];
    let pts = c;
    while (pts.length) {
      left.push(pts[0]);
      right.unshift(pts[pts.length - 1]);
      const next: Pt[] = [];
      for (let i = 0; i + 1 < pts.length; i++) next.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]);
      pts = next;
    }
    return [left, right];
  };
  let c = e;
  if (t1 < 1) c = split(c, t1)[0];
  if (t0 > 0) c = split(c, t0 / t1)[1];
  return c;
}

function bbox(e: Edge): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of e) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}
const meets = (a: number[], b: number[], pad = 0) => a[0] <= b[2] + pad && b[0] <= a[2] + pad && a[1] <= b[3] + pad && b[1] <= a[3] + pad;

/** 線分 ln と曲線 cv の交点 (曲線の t、線分の s)。線分の向きの法線との内積の符号の変わる所を、標本と二分で求める */
function lineCurve(ln: Edge, cv: Edge, out: Array<[number, number]>, swap: boolean): void {
  const [p, q] = ln;
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-18) return;
  const f = (t: number) => {
    const c = pointAt(cv, t);
    return -dy * (c[0] - p[0]) + dx * (c[1] - p[1]);
  };
  const roots: number[] = [];
  if (cv.length === 3) {
    // 2 次の曲線: 線からの離れ f(t) = A t² + B t + C を、式で解く
    const [c0, c1, c2] = cv;
    const fa = -dy * (c0[0] - 2 * c1[0] + c2[0]) + dx * (c0[1] - 2 * c1[1] + c2[1]);
    const fb = -dy * 2 * (c1[0] - c0[0]) + dx * 2 * (c1[1] - c0[1]);
    const fc = -dy * (c0[0] - p[0]) + dx * (c0[1] - p[1]);
    const scale = Math.abs(fa) + Math.abs(fb) + Math.abs(fc);
    if (Math.abs(fa) <= 1e-12 * scale) {
      if (Math.abs(fb) > 1e-12 * scale) roots.push(-fc / fb);
    } else {
      const disc = fb * fb - 4 * fa * fc;
      if (disc >= 0) {
        // 桁落ちを避ける形 (q = -(B + sign(B)√D) / 2。根は q / A と C / q)
        const q = -(fb + (fb >= 0 ? Math.sqrt(disc) : -Math.sqrt(disc))) / 2;
        roots.push(q / fa);
        if (q !== 0) roots.push(fc / q);
      }
    }
    for (let k = roots.length - 1; k >= 0; k--) {
      const t = roots[k];
      if (!(t >= -1e-9 && t <= 1 + 1e-9)) roots.splice(k, 1);
      else roots[k] = Math.min(1, Math.max(0, t));
    }
  } else {
    // 3 次の曲線: 32 の区間で符号の変わる所を探し、二分で詰める
    const N = 32;
    let t0 = 0;
    let f0 = f(0);
    for (let i = 1; i <= N; i++) {
      const t1 = i / N;
      const f1 = f(t1);
      if (f0 === 0) roots.push(t0);
      else if (f0 * f1 < 0) {
        let lo = t0;
        let hi = t1;
        let flo = f0;
        for (let k = 0; k < 50; k++) {
          const mid = (lo + hi) / 2;
          const fm = f(mid);
          if (fm === 0) {
            lo = hi = mid;
            break;
          }
          if (flo * fm < 0) hi = mid;
          else {
            lo = mid;
            flo = fm;
          }
        }
        roots.push((lo + hi) / 2);
      }
      t0 = t1;
      f0 = f1;
    }
    if (f0 === 0) roots.push(1);
  }
  for (const t of roots) {
    const c = pointAt(cv, t);
    const sl = ((c[0] - p[0]) * dx + (c[1] - p[1]) * dy) / len2;
    if (sl < -1e-9 || sl > 1 + 1e-9) continue;
    const pair: [number, number] = swap ? [Math.min(1, Math.max(0, sl)), t] : [t, Math.min(1, Math.max(0, sl))];
    if (!out.some(([u, v]) => Math.abs(u - pair[0]) < 1e-7 && Math.abs(v - pair[1]) < 1e-7)) out.push(pair);
  }
}

/** 曲線どうしの交点を二分で探すときの、1 つの組の区間の数の上限 (重なる曲線 (同じ曲線を共にする辺) で、区間の数が爆発するのを止める) */
const MAX_PAIR_STEPS = 4000;

/**
 * 2 つの辺の交点の媒介変数の組 (t, s)。線分どうし・線分と曲線は式で、曲線どうしは外接矩形の二分で求める。
 * 二分の手間が上限を超えた組 (2 つの曲線が重なっている) は、交点を数えない。交点の数が limit を超えたら false。
 * 手間は budget から引く (使い切ったら false。呼ぶ側は budget.left < 0 で見分ける)
 */
function intersections(a: Edge, b: Edge, out: Array<[number, number]>, limit: number, budget: UnionBudget): boolean {
  if (spend(budget, 1)) return false;
  if (a.length === 2 && b.length > 2) {
    lineCurve(a, b, out, true);
    return out.length <= limit;
  }
  if (b.length === 2 && a.length > 2) {
    lineCurve(b, a, out, false);
    return out.length <= limit;
  }
  if (a.length === 2 && b.length === 2) {
    const [p, q] = a;
    const [r, s] = b;
    const d = (q[0] - p[0]) * (s[1] - r[1]) - (q[1] - p[1]) * (s[0] - r[0]);
    if (Math.abs(d) < 1e-12) return true; // 平行 (重なる辺は、巻き数で落ちる)
    const t = ((r[0] - p[0]) * (s[1] - r[1]) - (r[1] - p[1]) * (s[0] - r[0])) / d;
    const u = ((r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0])) / d;
    if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) out.push([Math.min(1, Math.max(0, t)), Math.min(1, Math.max(0, u))]);
    return out.length <= limit;
  }
  let steps = 0;
  const found = out.length;
  // 区間の曲線 (ea・eb) は、二分のたびに半分に分けて渡す (元の曲線から区間を切り出し直さない)
  const rec = (ea: Edge, t0: number, t1: number, eb: Edge, s0: number, s1: number, depth: number): boolean => {
    if (++steps > MAX_PAIR_STEPS) return false;
    if (spend(budget, 1)) return false;
    const ba = bbox(ea);
    const bb = bbox(eb);
    if (!meets(ba, bb, TOL)) return true;
    const sa = Math.max(ba[2] - ba[0], ba[3] - ba[1]);
    const sb = Math.max(bb[2] - bb[0], bb[3] - bb[1]);
    if ((sa < TOL && sb < TOL) || depth >= MAX_DEPTH) {
      const t = (t0 + t1) / 2;
      const s = (s0 + s1) / 2;
      // 同じ交点を、隣の区間から 2 度数えない (見比べる交点の数も手間に数える)
      if (spend(budget, (out.length - found) / 16)) return false;
      if (!out.some(([pt, ps]) => Math.abs(pt - t) < 1e-6 && Math.abs(ps - s) < 1e-6)) out.push([t, s]);
      return out.length <= limit;
    }
    if (sa >= sb) {
      const tm = (t0 + t1) / 2;
      const [l, r] = halves(ea);
      return rec(l, t0, tm, eb, s0, s1, depth + 1) && rec(r, tm, t1, eb, s0, s1, depth + 1);
    }
    const sm = (s0 + s1) / 2;
    const [l, r] = halves(eb);
    return rec(ea, t0, t1, l, s0, sm, depth + 1) && rec(ea, t0, t1, r, sm, s1, depth + 1);
  };
  if (rec(a, 0, 1, b, 0, 1, 0)) return true;
  if (budget.left < 0) return false;
  // 手間の上限を超えた (2 つの曲線が重なる・接する所が長い): この組の交点は数えない。結果の塗りの確かめ (fillDifference) が、
  // 違う形になった字形を元に戻す
  out.length = found;
  return steps <= MAX_PAIR_STEPS || out.length <= limit;
}

/**
 * 輪郭を折れ線にしたもの (巻き数を数えるため)。曲線は、大きさに応じて、弦と曲線の離れが tol (字形の単位) ほどになるように分ける
 * (曲線の大きさ L を n に分けた弦の離れは、おおよそ L / (8 n²))。外形の辺を選ぶ巻き数 (辺から 0.25 離れた点) には 0.02、
 * 塗りの確かめ (fillDifference) には画素の大きさの 1/200 (字形の 64 の画素なら 0.08 ほど)
 */
function polylines(contours: Contour[], tol = 0.02): Pt[][] {
  return contours.map((c) => {
    const pts: Pt[] = [];
    for (const e of c) {
      const b = bbox(e);
      const n = e.length === 2 ? 1 : Math.min(256, Math.max(4, Math.ceil(Math.sqrt(Math.max(b[2] - b[0], b[3] - b[1]) / (8 * tol)))));
      for (let k = 0; k < n; k++) pts.push(pointAt(e, k / n));
    }
    return pts;
  });
}

/** 巻き数を数える折れ線の点の、二分の 1 歩に当たる数 (手間の予算の単位に直す) */
const WINDING_PER_STEP = 32;
/** 折れ線の点の数 */
const polyPoints = (polys: Pt[][]) => polys.reduce((n, p) => n + p.length, 0);

/** 点 p の巻き数 (非ゼロの規則) */
function winding(polys: Pt[][], p: Pt): number {
  let w = 0;
  for (const poly of polys) {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      if (a[1] <= p[1]) {
        if (b[1] > p[1] && (b[0] - a[0]) * (p[1] - a[1]) - (p[0] - a[0]) * (b[1] - a[1]) > 0) w++;
      } else if (b[1] <= p[1] && (b[0] - a[0]) * (p[1] - a[1]) - (p[0] - a[0]) * (b[1] - a[1]) < 0) w--;
    }
  }
  return w;
}

/** 輪郭の符号つきの面積 (正なら反時計回り。曲線は端と制御点の多角形で近似) */
function signedArea(c: Contour): number {
  let a = 0;
  for (const e of c)
    for (let i = 0; i + 1 < e.length; i++) a += e[i][0] * e[i + 1][1] - e[i + 1][0] * e[i][1];
  return a / 2;
}

/**
 * 輪郭の重なりがあるか: 隣り合わない辺が交わる (輪郭どうし・1 つの輪郭の中)、または同じ向きの輪郭が、もう 1 つの中にある (非ゼロの規則で 2 重に塗る)。
 * 穴 (向きの逆の、中の輪郭) だけの字は、重なりが無い。手間の予算 (既定は字形 1 つ分) を使い切ったら、確かめずに false (取り除かない)
 */
export function mayOverlap(contours: Contour[], budget: UnionBudget = { left: GLYPH_UNION_BUDGET }): boolean {
  return overlapScan(contours, budget) === true;
}

/** mayOverlap の中身。予算を使い切ったら undefined */
function overlapScan(contours: Contour[], budget: UnionBudget): boolean | undefined {
  const boxes = contours.map((c) => bbox(c.flat()));
  const edgeBoxes = contours.map((c) => c.map(bbox));
  // 輪郭ごとの折れ線 (中にあるかを見るとき。1 度だけ作る)
  const polyOf: Array<Pt[][] | undefined> = [];
  const polyFor = (i: number) => {
    let p = polyOf[i];
    if (!p) {
      p = polyOf[i] = polylines([contours[i]]);
      spend(budget, polyPoints(p) / WINDING_PER_STEP);
    }
    return p;
  };
  const cross = (a: Edge, b: Edge): boolean | undefined => {
    const hits: Array<[number, number]> = [];
    intersections(a, b, hits, 4, budget);
    if (budget.left < 0) return undefined;
    return hits.some(([t, s]) => t > 1e-4 && t < 1 - 1e-4 && s > 1e-4 && s < 1 - 1e-4);
  };
  for (let i = 0; i < contours.length; i++)
    for (let j = i + 1; j < contours.length; j++) {
      if (!meets(boxes[i], boxes[j])) continue;
      for (let a = 0; a < contours[i].length; a++)
        for (let b = 0; b < contours[j].length; b++) {
          if (!meets(edgeBoxes[i][a], edgeBoxes[j][b])) continue;
          const x = cross(contours[i][a], contours[j][b]);
          if (x !== false) return x;
        }
      // 交わらない 2 つの輪郭: 片方がもう片方の中にあり、向きが同じなら、重なり
      const polys = polyFor(i);
      const polysJ = polyFor(j);
      if (spend(budget, (polyPoints(polys) + polyPoints(polysJ)) / WINDING_PER_STEP)) return undefined;
      const inI = winding(polys, contours[j][0][0]) !== 0;
      const inJ = winding(polysJ, contours[i][0][0]) !== 0;
      if ((inI || inJ) && Math.sign(signedArea(contours[i])) === Math.sign(signedArea(contours[j]))) return true;
    }
  for (let k = 0; k < contours.length; k++) {
    const c = contours[k];
    const eb = edgeBoxes[k];
    for (let i = 0; i < c.length; i++)
      for (let j = i + 2; j < c.length; j++) {
        if (i === 0 && j === c.length - 1) continue;
        if (!meets(eb[i], eb[j])) continue;
        const x = cross(c[i], c[j]);
        if (x !== false) return x;
      }
  }
  return false;
}

/**
 * 重なりを取り除いた輪郭 (塗られる側が左)。重なりの無い輪郭はそのまま返さず undefined (呼ぶ側が元のまま使う)。求められなければ undefined。
 * 手間の予算 (既定は字形 1 つ分。mayOverlap の確かめと共にする) を使い切ったら、そこで止めて undefined (元の輪郭のまま使う)
 */
export function removeOverlaps(contours: Contour[], budget: UnionBudget = { left: GLYPH_UNION_BUDGET }): Contour[] | undefined {
  const cs = contours.filter((c) => c.length > 0);
  if (!cs.length || overlapScan(cs, budget) !== true) return undefined;
  const edges: Array<{ e: Edge; cuts: Array<{ t: number; p: Pt }>; c: number; k: number; n: number }> = [];
  cs.forEach((c, ci) => c.forEach((e, k) => edges.push({ e: [...e], cuts: [], c: ci, k, n: c.length })));
  const boxes = edges.map((x) => bbox(x.e));
  // 点をそろえる: 交点と頂点の、0.05 単位より近い点は同じ点にする (別の辺の組から求めた同じ交点・頂点の近くの交点が、少しずつずれるので、
  // つなぐときに同じ点にならない)。格子 (0.05 の升) で近くの点を引く
  const SNAP = 0.05;
  const grid = new Map<string, Pt[]>();
  const snap = (p: Pt): Pt => {
    const gx = Math.floor(p[0] / SNAP);
    const gy = Math.floor(p[1] / SNAP);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const q of grid.get(`${gx + dx},${gy + dy}`) ?? []) if (Math.abs(q[0] - p[0]) <= SNAP && Math.abs(q[1] - p[1]) <= SNAP) return q;
    const k = `${gx},${gy}`;
    const l = grid.get(k);
    if (l) l.push(p);
    else grid.set(k, [p]);
    return p;
  };
  for (const { e } of edges) {
    e[0] = snap(e[0]);
    e[e.length - 1] = snap(e[e.length - 1]);
  }
  let total = 0;
  for (let i = 0; i < edges.length; i++)
    for (let j = i + 1; j < edges.length; j++) {
      if (!meets(boxes[i], boxes[j], TOL)) continue;
      // 同じ輪郭の隣り合う辺 (端の点を共にする) は、交わらないとみる (曲線が自分の隣の辺と交わる輪は、ほとんど無い)
      if (edges[i].c === edges[j].c && (Math.abs(edges[i].k - edges[j].k) === 1 || Math.abs(edges[i].k - edges[j].k) === edges[i].n - 1)) continue;
      const hits: Array<[number, number]> = [];
      if (!intersections(edges[i].e, edges[j].e, hits, MAX_HITS, budget)) return undefined;
      for (const [t, s] of hits) {
        // 端の点どうしの接し (つながった辺の端) は、切らない。曲線の交点は二分で詰めた近似なので、端の点の近く (字形の単位で 0.01) も端とみる
        const pa = pointAt(edges[i].e, t);
        const pb = pointAt(edges[j].e, s);
        const nearEnd = (e: Edge, q: Pt, u: number) => u < 1e-4 || u > 1 - 1e-4 || Math.hypot(q[0] - e[0][0], q[1] - e[0][1]) < 0.01 || Math.hypot(q[0] - e[e.length - 1][0], q[1] - e[e.length - 1][1]) < 0.01;
        const endT = nearEnd(edges[i].e, pa, t);
        const endS = nearEnd(edges[j].e, pb, s);
        if (endT && endS) continue;
        const p: Pt = snap([(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2]);
        if (!endT) edges[i].cuts.push({ t, p });
        if (!endS) edges[j].cuts.push({ t: s, p });
        if (++total > MAX_HITS) return undefined;
      }
    }
  // 交点で分ける (分けた端の点は、交点の点にそろえる: つなぐときに同じ点になるように)
  const pieces: Edge[] = [];
  for (const { e, cuts } of edges) {
    cuts.sort((a, b) => a.t - b.t);
    let t0 = 0;
    let p0 = e[0];
    for (const c of [...cuts, { t: 1, p: e[e.length - 1] }]) {
      if (c.t - t0 < 1e-4 || c.p === p0) {
        // 同じ交点を、ほかの辺の組からも数えたもの (と、端の点のすぐ近くの交点)
        if (t0 > 0) p0 = c.p;
        continue;
      }
      const sub = t0 === 0 && c.t === 1 ? e.map((p) => [...p] as Pt) : subEdge(e, t0, c.t).map((p) => [...p] as Pt);
      sub[0] = p0;
      sub[sub.length - 1] = c.p;
      pieces.push(sub);
      t0 = c.t;
      p0 = c.p;
    }
  }
  // 外形の辺を選ぶ (辺ごとに 2 点の巻き数を数える手間を、先に予算から引く)
  const polys = polylines(cs);
  if (spend(budget, ((2 * pieces.length + 1) * polyPoints(polys)) / WINDING_PER_STEP)) return undefined;
  const kept: Edge[] = [];
  for (const e of pieces) {
    const m = pointAt(e, 0.5);
    let d = tangentAt(e, 0.5);
    let len = Math.hypot(d[0], d[1]);
    if (len < 1e-9) {
      d = [e[e.length - 1][0] - e[0][0], e[e.length - 1][1] - e[0][1]];
      len = Math.hypot(d[0], d[1]);
      if (len < 1e-9) continue;
    }
    const eps = 0.25;
    const n: Pt = [(-d[1] / len) * eps, (d[0] / len) * eps];
    const left = winding(polys, [m[0] + n[0], m[1] + n[1]]) !== 0;
    const right = winding(polys, [m[0] - n[0], m[1] - n[1]]) !== 0;
    if (left === right) continue;
    kept.push(left ? e : [...e].reverse());
  }
  // 同じ辺が 2 度残る (同じ向きに重なる辺) ものを 1 つにする
  const key = (e: Edge) => e.map(([x, y]) => `${Math.round(x * 64)},${Math.round(y * 64)}`).join(' ');
  const seen = new Set<string>();
  const uniq = kept.filter((e) => {
    const k = key(e);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // つなぐ: 終わりの点に始めの点の近い辺へ
  const pk = (p: Pt) => `${Math.round(p[0] * 64)},${Math.round(p[1] * 64)}`;
  const byStart = new Map<string, number[]>();
  uniq.forEach((e, i) => {
    const k = pk(e[0]);
    const l = byStart.get(k);
    if (l) l.push(i);
    else byStart.set(k, [i]);
  });
  const used = new Uint8Array(uniq.length);
  const out: Contour[] = [];
  for (let i = 0; i < uniq.length; i++) {
    if (used[i]) continue;
    const c: Contour = [];
    let cur = i;
    const startKey = pk(uniq[i][0]);
    for (let guard = 0; guard <= uniq.length; guard++) {
      used[cur] = 1;
      c.push(uniq[cur]);
      const endKey = pk(uniq[cur][uniq[cur].length - 1]);
      if (endKey === startKey) break;
      const next = byStart.get(endKey)?.find((k) => !used[k]);
      if (next === undefined) return undefined;
      cur = next;
    }
    if (pk(c[c.length - 1][c[c.length - 1].length - 1]) !== startKey) return undefined;
    // 端の点をそろえる (つないだ辺の始めの点を、前の辺の終わりの点にする)
    for (let k = 0; k < c.length; k++) c[(k + 1) % c.length][0] = c[k][c[k].length - 1];
    // 交点の近くの、近い点をそろえてできた小さな輪 (面積がほとんど無いもの) は捨てる
    if (Math.abs(signedArea(c)) < 0.5) continue;
    out.push(c);
  }
  return out;
}

/** 輪郭の向きを逆にする (TrueType の外形は時計回り) */
export function reverseContours(cs: Contour[]): Contour[] {
  return cs.map((c) => [...c].reverse().map((e) => [...e].reverse()));
}

/**
 * 2 つの輪郭の組の塗り (非ゼロの規則) の違い: 外接矩形を size × size の画素に分け、画素の中心の塗りが違う画素の数と、塗られた画素の数。
 * 行ごとに、折れ線の辺と行の中心の線の交わり (向きつき) を求め、左から足していく (画素ごとに全部の辺を数えない)
 */
export function fillDifference(a: Contour[], b: Contour[], size = 64): { diff: number; filled: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const c of [...a, ...b])
    for (const e of c)
      for (const [x, y] of e) {
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
  if (!(x1 >= x0)) return { diff: 0, filled: 0 };
  const w = x1 - x0 || 1;
  const h = y1 - y0 || 1;
  const rowFill = (polys: Pt[][], y: number): Int8Array => {
    const hits: Array<[number, number]> = [];
    for (const poly of polys) {
      const n = poly.length;
      for (let i = 0; i < n; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % n];
        if ((p[1] <= y) === (q[1] <= y)) continue;
        hits.push([p[0] + ((y - p[1]) * (q[0] - p[0])) / (q[1] - p[1]), q[1] > p[1] ? 1 : -1]);
      }
    }
    hits.sort((u, v) => u[0] - v[0]);
    const out = new Int8Array(size);
    let wnd = 0;
    let k = 0;
    for (let i = 0; i < size; i++) {
      const x = x0 + ((i + 0.5013) * w) / size;
      while (k < hits.length && hits[k][0] < x) wnd += hits[k++][1];
      out[i] = wnd !== 0 ? 1 : 0;
    }
    return out;
  };
  // 曲線を折れ線にする細かさは、画素の大きさの 1/200 (0.0025〜0.1。粗いと、画素の中心の近くを通る辺で、同じ塗りを違うと数える)
  const tol = Math.min(0.1, Math.max(0.0025, Math.min(w, h) / size / 200));
  const pa = polylines(a, tol);
  const pb = polylines(b, tol);
  let diff = 0;
  let filled = 0;
  for (let j = 0; j < size; j++) {
    const y = y0 + ((j + 0.4987) * h) / size;
    const ra = rowFill(pa, y);
    const rb = rowFill(pb, y);
    for (let i = 0; i < size; i++) {
      filled += ra[i];
      if (ra[i] !== rb[i]) diff++;
    }
  }
  return { diff, filled };
}
