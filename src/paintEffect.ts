/**
 * paintEffect — 描くときだけに効く効果 (CSS の transform・opacity) を、組んだ後の Area Tree に付ける。
 *
 * 変換 (CSS Transforms 1 §3) も不透明度 (CSS Color 4 §3.3) も、組版 (箱の位置・大きさ・あふれ・ページ分け) には関わらない:
 *  - Transforms 1 §3: 変換は見た目に効くが、あふれの範囲のほかは CSS の配置に影響しない (まわりの中身の流れを変えない)
 *  - CSS Fragmentation 3 §5.5: ページ分けは変換などの見た目の効果より前に起こり、効果は断片ごとに掛ける
 * そこで、組版エンジンは効果を知らないまま組み、できた Area のうち、効果を持つ入力の節 (BaseNode.paintEffect) から作ったものに、
 * transform (行列)・opacity を付ける。節と Area は sourceRef (入力の節の通し番号) で結ぶ。
 *
 *  - 変換は、その節そのものから作った Area (sourceRef が節の番号と同じもの) のうち、いちばん外のものに付ける。
 *    行列は、Area の大きさ (断片ごと) から作る (百分率と変換の原点は、基準の箱の大きさに対して。Transforms 1 §5・§6・§9)
 *  - 不透明度は、その節と子孫から作った Area のうち、いちばん外のものに付ける。行の中に並ぶ字 (枠の無い span の字) は、
 *    続いているものを 1 つの inline の Area にまとめてから付ける (まとめて 1 枚の絵にして重ねるため。Color 4 §3.3:
 *    不透明度は要素の全体に掛かり、字の重なりは濃くならない)
 * 効果を持つ節が 1 つも無い文書では、何もしない (Area Tree をたどらない)
 */
import { limits, noteLimitReached } from './limits';
import { isIdentity, mul, type Matrix } from './matrix';
import { sourceRef } from './sourceRef';
import type { Area, InlineArea, PaintEffect, SheetArea, TransformLength } from './types';

/**
 * 組版エンジンが、効果を持つ節の箱から作った Area に付ける印 (値は節の PaintEffect)。sourceRef の無い Area (写した節から作った表・
 * 回り込みの箱など) も、効果を持つ節の箱だと分かるようにする。applyPaintEffects が読んで消す (Area Tree には残らない)
 */
export const PAINT_EFFECT_MARK = '__paintEffect';
/**
 * sourceRef を持たない Area (字の背景の箱) に付ける、節の番号の印。効果を持つ節のある文書を組んでいる間 (paintEffectState.on) だけ付け、
 * applyPaintEffects が読んで消す
 */
export const PAINT_REF_MARK = '__paintRef';
/**
 * いま領域の木にしている文書に、効果を持つ節があるか (組版エンジンが、組み始めと、ページを領域の木にするたびに置く。組版は境目で待つので、
 * 同時に組むほかの文書が書き換えうる。ページを領域の木にする間は同期なので、その初めに置き直せば混ざらない)
 */
export const paintEffectState = { on: false };
type Marked = { [PAINT_EFFECT_MARK]?: PaintEffect; [PAINT_REF_MARK]?: number };

/** 効果を持つ節: 番号 k と、その子孫の番号の範囲 [k, end) */
export interface PaintEffectEntry {
  k: number;
  end: number;
  fx: PaintEffect;
  /** この節を含む、いちばん近い効果の節 */
  parent?: PaintEffectEntry;
}

/** 節の子孫の番号の最大 (番号は深さ優先・前順なので、子孫は [k, 最大] に並ぶ) */
function lastRefIn(node: object, k: number): number {
  let max = k;
  const seen = new Set<object>();
  const stack: unknown[] = [node];
  while (stack.length) {
    const v = stack.pop();
    if (!v || typeof v !== 'object' || seen.has(v)) continue;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const x of v) stack.push(x);
      continue;
    }
    const r = sourceRef(v);
    if (r !== undefined && r > max) max = r;
    for (const x of Object.values(v)) stack.push(x);
  }
  return max;
}

/** 入力の節の並び (indexDocument の結果) から、効果を持つ節を番号の順に集める。無ければ undefined */
export function collectPaintEffects(nodes: readonly object[]): PaintEffectEntry[] | undefined {
  let out: PaintEffectEntry[] | undefined;
  const open: PaintEffectEntry[] = [];
  nodes.forEach((n, k) => {
    const fx = (n as { paintEffect?: PaintEffect }).paintEffect;
    if (!fx || (!fx.transform && fx.opacity === undefined && !fx.outline && !fx.clip && !fx.perspectiveRoot && !fx.preserve3d && !fx.backfaceHidden)) return;
    while (open.length && open[open.length - 1].end <= k) open.pop();
    const e: PaintEffectEntry = { k, end: lastRefIn(n, k) + 1, fx, parent: open[open.length - 1] };
    open.push(e);
    (out ??= []).push(e);
  });
  return out;
}

const DEG = Math.PI / 180;

/**
 * 変換の行列 (CSS Transforms 1 §3: 単位行列から始め、変換の原点だけ移し、関数を左から掛け、原点の分を戻す)。
 * (bx, by) と bw × bh は、基準の箱 (transform-box) の、Area の左上からの位置と大きさ。行列の座標の原点は Area の左上
 */
export function transformMatrix(t: NonNullable<PaintEffect['transform']>, bx: number, by: number, bw: number, bh: number): Matrix {
  const len = (v: TransformLength, room: number) => (typeof v === 'number' ? v : (parseFloat(v) * room) / 100);
  const ox = bx + len(t.origin?.[0] ?? '50%', bw);
  const oy = by + len(t.origin?.[1] ?? '50%', bh);
  if (t.functions.some((f) => f.fn === 'rotate3d' || f.fn === 'matrix3d' || f.fn === 'perspective' || ((f.fn === 'translate' || f.fn === 'scale') && f.z !== undefined))) return flatTransform(t.functions, ox, oy, len, bw, bh);
  let m: Matrix = [1, 0, 0, 1, ox, oy];
  for (const f of t.functions) {
    let k: Matrix;
    switch (f.fn) {
      case 'matrix':
        k = [...f.m];
        break;
      case 'translate':
        k = [1, 0, 0, 1, len(f.x, bw), len(f.y, bh)];
        break;
      case 'scale':
        k = [f.x, 0, 0, f.y, 0, 0];
        break;
      case 'rotate': {
        // 時計回り (y は下向き): x' = x·cos − y·sin、y' = x·sin + y·cos (§14)
        const c = Math.cos(f.deg * DEG);
        const s = Math.sin(f.deg * DEG);
        k = [c, s, -s, c, 0, 0];
        break;
      }
      case 'skew':
        // skew(α, β): x' = x + y·tan α、y' = x·tan β + y (§14)
        k = [1, Math.tan(f.y * DEG), Math.tan(f.x * DEG), 1, 0, 0];
        break;
      default:
        // 3D の関数は flatTransform が扱う
        k = [1, 0, 0, 1, 0, 0];
    }
    m = mul(m, k);
  }
  m = mul(m, [1, 0, 0, 1, -ox, -oy]);
  // 誤差だけの成分 (rotate(90deg) の cos など) を 0 にそろえる
  return m.map((v) => (Math.abs(v) < 1e-12 ? 0 : v)) as Matrix;
}

/** 4 × 4 の行列 (行ごとの順。列ベクトル [x, y, z, 1] に左から掛ける) */
type Mat4 = number[];
const mul4 = (a: Mat4, b: Mat4): Mat4 => {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return out;
};

/**
 * 3D の関数を含む変換の行列: 4 × 4 の行列を、変換の原点を移して左から掛けて合成し (CSS Transforms 2 §6)、z = 0 の面へ正射影して
 * 2D の行列にする (透視の無い変換で、平らな箱の点 (x, y, 0) が写る x・y。z の成分と、z の行・列は x・y に効かない)。
 * 関数の行列は §12 (rotate3d は、単位ベクトルにした軸のまわりの回転の式。y は下向きなので、z の軸のまわりは時計回り)
 */
function flatTransform(fns: NonNullable<PaintEffect['transform']>['functions'], ox: number, oy: number, len: (v: TransformLength, room: number) => number, bw: number, bh: number): Matrix {
  const m = transform4(fns, ox, oy, len, bw, bh);
  return ([m[0], m[4], m[1], m[5], m[3], m[7]] as Matrix).map((v) => (Math.abs(v) < 1e-12 ? 0 : v)) as Matrix;
}

/** 変換の関数の並びの 4 × 4 の行列 (行ごとの順)。原点 (ox, oy) を移して左から掛け、原点の分を戻す (CSS Transforms 2 §6) */
function transform4(fns: NonNullable<PaintEffect['transform']>['functions'], ox: number, oy: number, len: (v: TransformLength, room: number) => number, bw: number, bh: number): Mat4 {
  const tr = (x: number, y: number, z: number): Mat4 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
  let m = tr(ox, oy, 0);
  for (const f of fns) {
    let k: Mat4;
    switch (f.fn) {
      case 'matrix':
        k = [f.m[0], f.m[2], 0, f.m[4], f.m[1], f.m[3], 0, f.m[5], 0, 0, 1, 0, 0, 0, 0, 1];
        break;
      case 'translate':
        k = tr(len(f.x, bw), len(f.y, bh), f.z ?? 0);
        break;
      case 'scale':
        k = [f.x, 0, 0, 0, 0, f.y, 0, 0, 0, 0, f.z ?? 1, 0, 0, 0, 0, 1];
        break;
      case 'rotate': {
        const c = Math.cos(f.deg * DEG);
        const s = Math.sin(f.deg * DEG);
        k = [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        break;
      }
      case 'skew':
        k = [1, Math.tan(f.x * DEG), 0, 0, Math.tan(f.y * DEG), 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        break;
      case 'rotate3d': {
        const n = Math.hypot(f.x, f.y, f.z) || 1;
        const [x, y, z] = [f.x / n, f.y / n, f.z / n];
        const half = (f.deg * DEG) / 2;
        const sc = Math.sin(half) * Math.cos(half);
        const sq = Math.sin(half) ** 2;
        k = [
          1 - 2 * (y * y + z * z) * sq, 2 * (x * y * sq - z * sc), 2 * (x * z * sq + y * sc), 0,
          2 * (x * y * sq + z * sc), 1 - 2 * (x * x + z * z) * sq, 2 * (y * z * sq - x * sc), 0,
          2 * (x * z * sq - y * sc), 2 * (y * z * sq + x * sc), 1 - 2 * (x * x + y * y) * sq, 0,
          0, 0, 0, 1,
        ];
        break;
      }
      case 'matrix3d':
        // 列ごとの順 (matrix3d() の書き方) を、行ごとの順にする
        k = Array.from({ length: 16 }, (_v, i) => f.m[(i % 4) * 4 + Math.floor(i / 4)]);
        break;
      case 'perspective':
        // perspective(d) (Transforms 2 §12.1): 4 行 3 列が −1/d。d が無い (none・0) なら単位行列
        k = perspective4(f.d);
        break;
    }
    m = mul4(m, k);
  }
  return mul4(m, tr(-ox, -oy, 0));
}

/** 透視の行列 (4 行 3 列が −1/d) */
const perspective4 = (d: number | undefined): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, d ? -1 / d : 0, 1];
const translate4 = (x: number, y: number): Mat4 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, 0, 0, 0, 0, 1];

/**
 * 4 × 4 の行列を、平らな箱 (z = 0) の点の射影 (3 × 3 の行列。行ごとの順: x' = (h0·x + h1·y + h2) / (h6·x + h7·y + h8)) にする
 * (CSS Transforms 2 §6 の後、透視で割る)
 */
function projectOf(m: Mat4): number[] {
  return [m[0], m[1], m[3], m[4], m[5], m[7], m[12], m[13], m[15]];
}

/** 射影が 2D の変換 (アフィン) か。そうなら 2D の行列、そうでなければ undefined */
function affineOf(h: number[]): Matrix | undefined {
  const w = h[8];
  if (!(Math.abs(w) > 1e-12) || Math.abs(h[6]) > 1e-9 * Math.abs(w) || Math.abs(h[7]) > 1e-9 * Math.abs(w)) return undefined;
  return ([h[0] / w, h[3] / w, h[1] / w, h[4] / w, h[2] / w, h[5] / w] as Matrix).map((v) => (Math.abs(v) < 1e-12 ? 0 : v)) as Matrix;
}

/** 変換に透視が入りうるか (perspective()・透視の成分を持つ matrix3d()・親の perspective) */
function hasPerspective(t: NonNullable<PaintEffect['transform']>): boolean {
  return !!t.parentPerspective || t.functions.some((f) => (f.fn === 'perspective' && !!f.d) || (f.fn === 'matrix3d' && (f.m[3] !== 0 || f.m[7] !== 0 || f.m[11] !== 0 || f.m[15] !== 1)));
}

/** Area a を基準の箱にする 4 × 4 の行列 (areaMatrix の 4 × 4 の版) */
function areaMatrix4(a: Area, t: NonNullable<PaintEffect['transform']>, dx = 0, dy = 0): Mat4 {
  const len = (v: TransformLength, room: number) => (typeof v === 'number' ? v : (parseFloat(v) * room) / 100);
  const turned = a.orientation === 90 || a.orientation === 270;
  let w = turned ? a.height : a.width;
  let h = turned ? a.width : a.height;
  let bx = dx;
  let by = dy;
  if (t.box === 'content-box' && !a.orientation) {
    const l = (a.border.left?.width ?? 0) + a.padding.left;
    const tp = (a.border.top?.width ?? 0) + a.padding.top;
    bx += l;
    by += tp;
    w = Math.max(w - l - (a.border.right?.width ?? 0) - a.padding.right, 0);
    h = Math.max(h - tp - (a.border.bottom?.width ?? 0) - a.padding.bottom, 0);
  }
  return transform4(t.functions, bx + len(t.origin?.[0] ?? '50%', w), by + len(t.origin?.[1] ?? '50%', h), len, w, h);
}

/** Area a を基準の箱にする行列。座標の原点は、a の左上から (dx, dy) だけ戻った点 (a を含む Area の左上) */
function areaMatrix(a: Area, t: NonNullable<PaintEffect['transform']>, dx = 0, dy = 0): Matrix {
  const turned = a.orientation === 90 || a.orientation === 270;
  const w = turned ? a.height : a.width;
  const h = turned ? a.width : a.height;
  // 基準の箱 (Transforms 1 §6): border の箱か、内容の箱 (回転した箱は、回転後の外接矩形)
  if (t.box !== 'content-box' || a.orientation) return transformMatrix(t, dx, dy, w, h);
  const l = (a.border.left?.width ?? 0) + a.padding.left;
  const tp = (a.border.top?.width ?? 0) + a.padding.top;
  const r = (a.border.right?.width ?? 0) + a.padding.right;
  const b = (a.border.bottom?.width ?? 0) + a.padding.bottom;
  return transformMatrix(t, dx + l, dy + tp, Math.max(w - l - r, 0), Math.max(h - tp - b, 0));
}

/** 外接矩形 (回転した箱は、回転後の大きさ) */
function boundsOf(a: Area): { x0: number; y0: number; x1: number; y1: number } {
  const turned = a.orientation === 90 || a.orientation === 270;
  return { x0: a.x, y0: a.y, x1: a.x + (turned ? a.height : a.width), y1: a.y + (turned ? a.width : a.height) };
}

/** 行の中の Area を、1 つの inline の Area (枠・余白の無い箱) にまとめる。子の座標は、まとめた箱の左上からに直す */
function wrapRun(run: Area[], type: 'inline' | 'block' = 'inline'): InlineArea {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const c of run) {
    const b = boundsOf(c);
    x0 = Math.min(x0, b.x0);
    y0 = Math.min(y0, b.y0);
    x1 = Math.max(x1, b.x1);
    y1 = Math.max(y1, b.y1);
  }
  const zero = { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    type: type as 'inline',
    x: x0,
    y: y0,
    width: x1 - x0,
    height: y1 - y0,
    margin: zero,
    padding: zero,
    border: {},
    writingMode: run[0].writingMode,
    children: run.map((c) => ({ ...c, x: c.x - x0, y: c.y - y0 })),
  };
}

/** 子を持つ Area の子 (字・画像・ルビ・縦中横・ページは、ここでは子を持たないものとして扱う) */
const kidsOf = (a: Area): Area[] | undefined => (a.type === 'glyph' || a.type === 'image' || a.type === 'ruby' || a.type === 'tate-chu-yoko' || a.type === 'page' ? undefined : (a as InlineArea).children);

/**
 * 組んだシートの Area に、効果 (transform・opacity) を付ける。entries は collectPaintEffects の結果 (番号の順)。
 *
 * 行の中 (line・inline の子) では、1 つの効果に当たる Area をまとめて 1 つの inline の Area にしてから付ける: 枠 (罫線・余白) の付いた
 * 行内の箱は、枠の Area と中身の Area が行の別々の子になり、枠の無い span の字は、書式の変わり目ごとに別々の子になる。
 * まとめた Area は、最初の中身の位置に置く (効果の付いた箱は重ね合わせの文脈を作り、行内の中身より後に描く。Color 4 §3.3・Transforms 1 §3)
 */
export function applyPaintEffects(sheets: readonly SheetArea[], entries: readonly PaintEffectEntry[]): void {
  if (!entries.length) return;
  type Active = readonly PaintEffectEntry[];
  /** 印 (PAINT_EFFECT_MARK) の付いた Area → その効果。印は読んだら消す */
  const marks = new Map<object, PaintEffectEntry>();
  const byFx = new Map<PaintEffect, PaintEffectEntry>();
  for (const e of entries) if (!byFx.has(e.fx)) byFx.set(e.fx, e);
  const refMarks = new Map<object, number>();
  const refOf = (c: Area) => c.sourceRef ?? refMarks.get(c);
  const unmark = (c: Area) => {
    const ref = (c as Marked)[PAINT_REF_MARK];
    if (ref !== undefined) {
      delete (c as Marked)[PAINT_REF_MARK];
      refMarks.set(c, ref);
    }
    const fx = (c as Marked)[PAINT_EFFECT_MARK];
    if (!fx) return;
    delete (c as Marked)[PAINT_EFFECT_MARK];
    const e = byFx.get(fx);
    if (e) marks.set(c, e);
  };
  /** 番号 r を範囲に含む効果のうち、いちばん内のもの */
  const innermost = (r: number): PaintEffectEntry | undefined => {
    let lo = 0;
    let hi = entries.length - 1;
    let at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (entries[mid].k <= r) {
        at = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    let e: PaintEffectEntry | undefined = at < 0 ? undefined : entries[at];
    while (e && r >= e.end) e = e.parent;
    return e;
  };
  // 同じ要素から作った 2 つの節 (回り込みの箱と中のブロックなど) は、同じ効果の物を持つ: 1 度だけ付ける
  const on = (active: Active, e: PaintEffectEntry) => active.some((x) => x.fx === e.fx);
  const fades = (e: PaintEffectEntry) => e.fx.opacity !== undefined && e.fx.opacity < 1;
  /** この Area が、効果 e の節の箱そのものか (変換の基準の箱) */
  const isBox = (c: Area, e: PaintEffectEntry) => (marks.has(c) ? marks.get(c)!.fx === e.fx : c.sourceRef === e.k);
  /** この Area に付ける効果: まだ付けていない (祖先の Area に付いていない) もののうち、いちばん外のもの */
  const match = (c: Area, active: Active): PaintEffectEntry | undefined => {
    let found: PaintEffectEntry | undefined;
    // 印の付いた Area は、その効果の節の箱そのもの
    const own = marks.get(c);
    if (own && !on(active, own)) found = own;
    const r = refOf(c);
    if (r === undefined) return found;
    for (let e = innermost(r); e; e = e.parent) {
      if (on(active, e)) continue;
      // 変換だけの効果は、節の箱そのものの Area にだけ付ける。不透明度は子孫の Area にも付ける
      if (e.k === r || fades(e)) found = e;
    }
    return found;
  };
  /**
   * 行の中の Area に付ける効果。番号も印も無い inline (書式の変わり目ごとの字の並び) は、中の Area がみな同じ効果に当たれば、
   * その効果に当たるものとする
   */
  const lifted = (c: Area, active: Active, depth = 0): PaintEffectEntry | undefined => {
    unmark(c);
    const m = match(c, active);
    if (m || c.type !== 'inline' || c.sourceRef !== undefined || marks.has(c) || !c.children.length || depth > 4) return m;
    const first = lifted(c.children[0], active, depth + 1);
    return first && c.children.every((k) => lifted(k, active, depth + 1) === first) ? first : undefined;
  };
  /** root の中から、効果 e の節の箱の Area を探す。x・y は root の左上からの位置 */
  const findBox = (root: Area, e: PaintEffectEntry, x = 0, y = 0, depth = 0): { a: Area; x: number; y: number } | undefined => {
    if (isBox(root, e)) return { a: root, x, y };
    const kids = depth < 6 ? kidsOf(root) : undefined;
    if (!kids) return undefined;
    const cx = x + (root.border.left?.width ?? 0) + root.padding.left;
    const cy = y + (root.border.top?.width ?? 0) + root.padding.top;
    for (const k of kids) {
      unmark(k);
      const hit = findBox(k, e, cx + k.x, cy + k.y, depth + 1);
      if (hit) return hit;
    }
    return undefined;
  };
  /**
   * Area c に効果 e を付ける。変換は、c の中の e の節の箱 (c そのものか、まとめた中の枠・画像) を基準にする。
   * 輪郭線 (outline。CSS UI 4 §3) は、節の箱の Area に付ける (断片ごと。罫線の箱の外側に描くので、まとめた Area ではなく箱そのものに)。
   * 切り抜きの矩形 (clip。CSS 2.1 §11.1.2) も、節の箱の Area に付ける
   */
  const set = (c: Area, e: PaintEffectEntry) => {
    if (fades(e)) c.opacity = Math.max(e.fx.opacity!, 0) * (c.opacity ?? 1);
    const box = (e.fx.transform || e.fx.outline || e.fx.clip || e.fx.perspectiveRoot || e.fx.preserve3d || e.fx.backfaceHidden) && findBox(c, e);
    if (box && e.fx.perspectiveRoot) roots.push({ a: box.a, root: e.fx.perspectiveRoot });
    // 3D の文脈 (CSS Transforms 2 §6.2): 根の箱と、文脈の中の変換の箱の 4 × 4 の行列を覚え、最後に合成する (scenesOf)
    if (box && e.fx.preserve3d && !e.fx.in3d) {
      sceneRoots.set(c, e.fx.contextPerspective);
      if (e.fx.contextPerspective) sceneNeedP.set(c, e.fx.contextPerspective);
    }
    if (box && e.fx.transform && (e.fx.in3d || (e.fx.preserve3d && !e.fx.in3d))) m4Of.set(c, areaMatrix4(box.a, e.fx.transform, box.x, box.y));
    // 文脈の中の面の箱: 変換のある箱と、backface-visibility: hidden の箱 (変換が無くても、親の面の向きで裏表が決まる)
    if (box && e.fx.in3d && (e.fx.transform || e.fx.backfaceHidden)) in3dAreas.add(c);
    if (box && e.fx.backfaceHidden) backHidden.add(c);
    // 3D の文脈の外の、backface-visibility: hidden の箱 (CSS Transforms 2 §9): 変換の行列の逆の m33 が負 (裏が見える向き) なら描かない。
    // 親の perspective を掛ける箱は、掛けてから決める (perspectiveOf)
    if (box && e.fx.backfaceHidden && e.fx.transform && !e.fx.in3d && !e.fx.preserve3d && !e.fx.transform.parentPerspective && backFacing(areaMatrix4(box.a, e.fx.transform, box.x, box.y))) c.opacity = 0;
    if (box && e.fx.outline) box.a.outline = e.fx.outline;
    if (box && e.fx.clip) {
      // 切り抜きの矩形 (CSS 2.1 §11.1.2): auto の辺は、罫線の箱のその辺 (top・left は 0、right は箱の幅、bottom は箱の高さ)。
      // 断片ごとに、その断片の箱から決める。right ≦ left・bottom ≦ top なら何も見えない (幅・高さ 0)
      const k = e.fx.clip;
      const l = k.left ?? 0;
      const t = k.top ?? 0;
      // XSL-FO の clip (fromSides。CSS2 §11.1.2): right・bottom は、右・下の端から内へ測る
      const r = k.right === undefined ? box.a.width : k.fromSides ? box.a.width - k.right : k.right;
      const b = k.bottom === undefined ? box.a.height : k.fromSides ? box.a.height - k.bottom : k.bottom;
      box.a.clipRect = { x: l, y: t, width: Math.max(r - l, 0), height: Math.max(b - t, 0) };
    }
    if (box && e.fx.transform && hasPerspective(e.fx.transform)) {
      // 透視の入る変換 (CSS Transforms 2 §6): 4 × 4 の行列のまま持ち、射影にする。親の perspective は、親の箱の位置が分かってから
      // (下の perspectiveOf) 掛ける。2D の変換にできれば、ふつうの変換にする
      const m4 = areaMatrix4(box.a, e.fx.transform, box.x, box.y);
      if (e.fx.transform.parentPerspective) pending.set(c, { m4, root: e.fx.transform.parentPerspective });
      setProjective(c, projectOf(m4));
    } else if (box && e.fx.transform) {
      const m = areaMatrix(box.a, e.fx.transform!, box.x, box.y);
      const cur = c.transform ? mul(m, c.transform) : m;
      if (isIdentity(cur)) delete c.transform;
      else c.transform = cur;
    }
  };
  /** 親の perspective の箱 (その perspective の性質の値) と、親の perspective を掛ける変換の Area */
  const roots: Array<{ a: Area; root: NonNullable<PaintEffect['perspectiveRoot']> }> = [];
  const pending = new Map<Area, { m4: Mat4; root: NonNullable<PaintEffect['perspectiveRoot']> }>();
  /** 3D の文脈の根の箱 → 文脈に掛ける perspective (無ければ undefined) */
  const sceneRoots = new Map<Area, NonNullable<PaintEffect['perspectiveRoot']> | undefined>();
  /** perspective を掛ける文脈の根 (perspectiveOf が、perspective の箱の中の位置を求める) */
  const sceneNeedP = new Map<Area, NonNullable<PaintEffect['perspectiveRoot']>>();
  /** 文脈の根の箱の、perspective の行列 (根の箱の左上を原点にしたもの) */
  const sceneP = new Map<Area, Mat4>();
  const m4Of = new Map<Area, Mat4>();
  const in3dAreas = new Set<Area>();
  const backHidden = new Set<Area>();
  const done = new WeakSet<object>();
  const settled = new WeakSet<object>();
  const stack: Array<{ a: Area | SheetArea; active: Active }> = sheets.map((s) => ({ a: s, active: [] }));
  /** c に、当たる効果を外のものから順にすべて付けて、中をたどる */
  const settle = (c: Area, first: PaintEffectEntry, active: Active) => {
    // 2 つのシートが同じ Area の物を持つときも、効果は 1 度だけ付ける
    if (settled.has(c)) return;
    settled.add(c);
    let act = active;
    for (let m: PaintEffectEntry | undefined = first; m; m = match(c, act)) {
      set(c, m);
      act = [...act, m];
    }
    stack.push({ a: c, active: act });
  };
  /**
   * ページの直下の Area (絶対配置の箱・後ろの層): 不透明度の箱の子孫で、その箱の外 (ページの直下) に出した Area が続いて並ぶときは、
   * 1 つの Area にまとめてから不透明度を掛ける (CSS Color 4 §3.2: opacity は、要素と子孫を 1 枚の絵にしてから掛ける。
   * opacity が 1 未満の箱は重ね合わせの文脈を作り (CSS 2 付録 E・Positioned Layout 3)、絶対配置の子孫はその中で描く。
   * 子ごとに掛けると、子の重なりが濃くなる)。まとめるのは並びの続いたものだけ (重ねる順を変えない)。
   * 不透明度の箱そのものの中身 (流れの中の背景など) は、本文の側に残るので、それとは別々に掛かる
   */
  const pageRuns = (kids: Area[], active: Active): Area[] => {
    for (const c of kids) unmark(c);
    const eff = kids.map((c) => match(c, active));
    const grouped = (i: number) => {
      const e = eff[i];
      return !!e && fades(e) && !isBox(kids[i], e) ? e.fx : undefined;
    };
    const out: Area[] = [];
    for (let i = 0; i < kids.length; ) {
      const fx = grouped(i);
      let j = i + 1;
      if (fx) while (j < kids.length && grouped(j) === fx) j++;
      if (j - i < 2) {
        out.push(kids[i]);
        if (eff[i]) settle(kids[i], eff[i]!, active);
        else stack.push({ a: kids[i], active });
        i = j;
        continue;
      }
      const run = kids.slice(i, j);
      const w = wrapRun(run, 'block');
      run.forEach((c0, n) => {
        if (marks.has(c0)) marks.set(w.children[n], marks.get(c0)!);
        if (refMarks.has(c0)) refMarks.set(w.children[n], refMarks.get(c0)!);
      });
      out.push(w);
      settle(w, eff[i]!, active);
      i = j;
    }
    return out;
  };
  const list = (kids: Area[], active: Active, inLine: boolean): Area[] => {
    for (const c of kids) unmark(c);
    const eff = kids.map((c) => (inLine ? lifted(c, active) : match(c, active)));
    if (!eff.some(Boolean)) {
      for (const c of kids) stack.push({ a: c, active });
      return kids;
    }
    // 行の中: 同じ効果に当たる Area (枠と中身) をまとめる。枠 (印の付いた、行内の箱の罫線・背景の Area) は行の子の先頭に
    // あるので、まとめた Area は最初の中身の位置に置く
    // (同じ要素から作った 2 つの節は、別の PaintEffectEntry でも同じ効果の物 fx を持つので、fx でまとめる)
    const groups = new Map<PaintEffect, number[]>();
    if (inLine) eff.forEach((e, i) => e && groups.set(e.fx, [...(groups.get(e.fx) ?? []), i]));
    const out: Area[] = [];
    kids.forEach((c, i) => {
      const e = eff[i];
      const members = e && groups.get(e.fx);
      if (!e) {
        out.push(c);
        stack.push({ a: c, active });
      } else if (!members || members.length === 1) {
        out.push(c);
        // 1 つだけなら、まとめない。中の Area がみな当たるだけの inline は、そのまま中をたどる (中の Area に付く)
        if (match(c, active) === e) settle(c, e, active);
        else stack.push({ a: c, active });
      } else if (i === (members.find((j) => marks.get(kids[j])?.fx !== e.fx) ?? members[0])) {
        const run = members.map((j) => kids[j]);
        const w = wrapRun(run);
        // 印は、写した子に引き継ぐ
        run.forEach((c0, n) => {
          if (marks.has(c0)) marks.set(w.children[n], marks.get(c0)!);
          if (refMarks.has(c0)) refMarks.set(w.children[n], refMarks.get(c0)!);
        });
        out.push(w);
        settle(w, e, active);
      }
    });
    return out;
  };
  while (stack.length) {
    const { a, active } = stack.pop()!;
    if (done.has(a)) continue;
    done.add(a);
    switch (a.type) {
      case 'sheet':
        stack.push({ a: a.page, active });
        break;
      case 'page':
        a.behindAreas = pageRuns(a.behindAreas, active) as typeof a.behindAreas;
        list([a.regionBody], active, false);
        a.absoluteAreas = pageRuns(a.absoluteAreas, active) as typeof a.absoluteAreas;
        break;
      case 'glyph':
      case 'image':
      case 'ruby':
      case 'tate-chu-yoko':
        break;
      default:
        // (子の持ち方は areaTree.ts の childrenOf と同じ)
        a.children = list(a.children, active, a.type === 'line' || a.type === 'inline');
    }
  }
  if (pending.size || sceneNeedP.size) for (const r of roots) perspectiveOf(r.a, r.root, pending, sceneNeedP, sceneP, backHidden);
  for (const [r] of sceneRoots) sceneOf(r, sceneRoots, sceneP.get(r), m4Of, in3dAreas, backHidden, sceneEye.get(r));
}

/** 文脈の根の箱 → 視点 (perspective のある文脈。sceneOf の切り分け) */
const sceneEye = new WeakMap<Area, [number, number, number]>();


type V3 = [number, number, number];
/** 面の多角形の頂点: 3D の点 (根の 3D の空間) と、箱の中の 2D の座標 */
type SplitVert = { p: V3; u: number; v: number };
type SplitPoly = { e: number; pts: SplitVert[]; n: V3; d: number };

/**
 * 3D の文脈の面を、BSP 木で、交わりで切り分けて、視点から遠い順に並べる (CSS Transforms 2 §6.2。design/preserve-3d-split.md)。
 * polys は面の箱の矩形を写した凸多角形。eye は視点 (無ければ z の正の向きの無限遠)。返すのは、描く順の (面の番号、箱の中の多角形。切られなければ undefined)。
 * 切った面が上限を超えたら undefined (案 A の順に戻す)
 */
function splitScene(polys: SplitPoly[], eye: V3 | undefined, max: number): Array<{ e: number; poly?: number[] }> | undefined {
  type Node = { n: V3; d: number; on: SplitPoly[]; front?: Node; back?: Node };
  let count = polys.length;
  const EPS = 1e-6;
  const side = (n: V3, d: number, p: V3) => n[0] * p[0] + n[1] * p[1] + n[2] * p[2] + d;
  const scale = (n: V3) => Math.hypot(n[0], n[1], n[2]) || 1;
  /** 面 q を平面 (n, d) で分ける: 前・後ろ・同じ平面 (0) */
  const split = (q: SplitPoly, n: V3, d: number): { f?: SplitPoly; b?: SplitPoly; on?: true } => {
    const tol = EPS * scale(n) * Math.max(1, ...q.pts.map((x) => Math.abs(x.p[0]) + Math.abs(x.p[1]) + Math.abs(x.p[2])));
    const s = q.pts.map((x) => side(n, d, x.p));
    const pos = s.some((v) => v > tol);
    const neg = s.some((v) => v < -tol);
    if (!pos && !neg) return { on: true };
    if (!neg) return { f: q };
    if (!pos) return { b: q };
    const f: SplitVert[] = [];
    const b: SplitVert[] = [];
    for (let i = 0; i < q.pts.length; i++) {
      const a = q.pts[i];
      const c = q.pts[(i + 1) % q.pts.length];
      const sa = s[i];
      const sc = s[(i + 1) % q.pts.length];
      if (sa >= -tol) f.push(a);
      if (sa <= tol) b.push(a);
      if ((sa > tol && sc < -tol) || (sa < -tol && sc > tol)) {
        const t = sa / (sa - sc);
        const m: SplitVert = { p: [a.p[0] + (c.p[0] - a.p[0]) * t, a.p[1] + (c.p[1] - a.p[1]) * t, a.p[2] + (c.p[2] - a.p[2]) * t], u: a.u + (c.u - a.u) * t, v: a.v + (c.v - a.v) * t };
        f.push(m);
        b.push(m);
      }
    }
    count++;
    return { f: { ...q, pts: f }, b: { ...q, pts: b } };
  };
  let root: Node | undefined;
  for (const q0 of polys) {
    // 木に入れる (くり返しで。分けた片は、それぞれ下の子へ)
    const work: Array<{ q: SplitPoly; at: Node | undefined; set: (x: Node) => void }> = [{ q: q0, at: root, set: (x) => (root = x) }];
    while (work.length) {
      const { q, at, set } = work.pop()!;
      if (!at) {
        set({ n: q.n, d: q.d, on: [q] });
        continue;
      }
      const r = split(q, at.n, at.d);
      if (r.on) at.on.push(q);
      if (r.f) work.push({ q: r.f, at: at.front, set: (x) => (at.front = x) });
      if (r.b) work.push({ q: r.b, at: at.back, set: (x) => (at.back = x) });
      if (count > max) return undefined;
    }
  }
  const out: Array<{ e: number; poly?: number[] }> = [];
  const whole = new Set<SplitPoly>(polys);
  // 遠い側の子、節の面、近い側の子の順 (くり返しで)
  const stack: Array<Node | SplitPoly[]> = root ? [root] : [];
  while (stack.length) {
    const x = stack.pop()!;
    if (Array.isArray(x)) {
      for (const q of x) out.push({ e: q.e, ...(whole.has(q) ? {} : { poly: q.pts.flatMap((t) => [t.u, t.v]) }) });
      continue;
    }
    const s = eye ? side(x.n, x.d, eye) : x.n[2];
    const near = s >= 0 ? x.front : x.back;
    const far = s >= 0 ? x.back : x.front;
    if (near) stack.push(near);
    stack.push([...x.on].sort((a, b) => a.e - b.e));
    if (far) stack.push(far);
  }
  return out;
}

/** 4 × 4 の行列 m の、3 × 3 の小行列 (行 rs・列 cs) の行列式 */
function det3of(m: Mat4, rs: readonly number[], cs: readonly number[]): number {
  const e = (r: number, c: number) => m[rs[r] * 4 + cs[c]];
  return e(0, 0) * (e(1, 1) * e(2, 2) - e(1, 2) * e(2, 1)) - e(0, 1) * (e(1, 0) * e(2, 2) - e(1, 2) * e(2, 0)) + e(0, 2) * (e(1, 0) * e(2, 1) - e(1, 1) * e(2, 0));
}

/**
 * 裏が見える向きか (CSS Transforms 2 §9: 合成した 3D の変換の行列の逆行列の m33 が負)。逆の m33 は、行と列の 2 を除いた小行列式 ÷ 行列式
 */
function backFacing(m: Mat4): boolean {
  const det = m[0] * det3of(m, [1, 2, 3], [1, 2, 3]) - m[1] * det3of(m, [1, 2, 3], [0, 2, 3]) + m[2] * det3of(m, [1, 2, 3], [0, 1, 3]) - m[3] * det3of(m, [1, 2, 3], [0, 1, 2]);
  if (!(Math.abs(det) > 1e-12)) return false;
  return det3of(m, [0, 1, 3], [0, 1, 3]) / det < 0;
}

/**
 * 3D の文脈 (CSS Transforms 2 §6.2・§8 の transform-style: preserve-3d) の根の箱 root: 中の、文脈の中の変換の箱 (in3d) の行列を、
 * 根の箱の左上を原点にした 3D の空間で、祖先の変換の行列に続けて掛けて合成し (平らにしない)、文脈の perspective (P。根の箱の左上を原点に
 * したもの) を前に掛ける。箱ごとに、その箱の左上を原点にした射影・中央の奥行き・裏向き (backface-visibility: hidden) を Area.scene3d に、
 * 根の箱に Area.sceneRoot を書く (描画は、奥行きの遠い順に箱ごとに描く。交わる面は切り分けない)。中の変換の箱が無ければ何もしない
 */
function sceneOf(root: Area, roots: ReadonlyMap<Area, unknown>, P: Mat4 | undefined, m4Of: ReadonlyMap<Area, Mat4>, in3d: ReadonlySet<Area>, backHidden: ReadonlySet<Area>, eye?: V3) {
  const I: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const entries: Array<{ a: Area; acc: Mat4; x: number; y: number }> = [{ a: root, acc: m4Of.get(root) ?? I, x: 0, y: 0 }];
  const stack: Array<{ a: Area; x: number; y: number; acc: Mat4; depth: number }> = [];
  const push = (a: Area, x: number, y: number, acc: Mat4, depth: number) => {
    const kids = kidsOf(a);
    if (!kids || depth > 64) return;
    const cx = x + (a.border.left?.width ?? 0) + a.padding.left;
    const cy = y + (a.border.top?.width ?? 0) + a.padding.top;
    for (const k of kids) stack.push({ a: k, x: cx + k.x, y: cy + k.y, acc, depth: depth + 1 });
  };
  push(root, 0, 0, entries[0].acc, 0);
  while (stack.length) {
    const { a, x, y, acc, depth } = stack.pop()!;
    // 中の、別の 3D の文脈の根 (平らな箱の中の preserve-3d): その箱の絵の中で描く
    if (roots.has(a)) continue;
    const m = in3d.has(a) ? (m4Of.get(a) ?? I) : undefined;
    if (m) {
      const accA = mul4(acc, mul4(translate4(x, y), mul4(m, translate4(-x, -y))));
      entries.push({ a, acc: accA, x, y });
      push(a, x, y, accA, depth);
    } else push(a, x, y, acc, depth);
  }
  if (entries.length < 2) return;
  // 交わる面の切り分け (BSP): 面の行列がどれもアフィンのときだけ (透視の成分のある面は、3D の比と箱の中の比が合わない)
  let order: Array<{ e: number; poly?: number[] }> | undefined;
  if (entries.every((e) => Math.abs(e.acc[12]) < 1e-12 && Math.abs(e.acc[13]) < 1e-12 && Math.abs(e.acc[14]) < 1e-12 && Math.abs(e.acc[15] - 1) < 1e-12)) {
    const at = (m: Mat4, x: number, y: number): V3 => [m[0] * x + m[1] * y + m[3], m[4] * x + m[5] * y + m[7], m[8] * x + m[9] * y + m[11]];
    const polys: SplitPoly[] = [];
    entries.forEach((e, i) => {
      const w = e.a.width;
      const h = e.a.height;
      const pts: SplitVert[] = [
        { p: at(e.acc, e.x, e.y), u: 0, v: 0 },
        { p: at(e.acc, e.x + w, e.y), u: w, v: 0 },
        { p: at(e.acc, e.x + w, e.y + h), u: w, v: h },
        { p: at(e.acc, e.x, e.y + h), u: 0, v: h },
      ];
      const a = pts[0].p;
      const b = pts[1].p;
      const c = pts[3].p;
      const u: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v: V3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (Math.hypot(n[0], n[1], n[2]) > 1e-9) polys.push({ e: i, pts, n, d: -(n[0] * a[0] + n[1] * a[1] + n[2] * a[2]) });
    });
    if (polys.length === entries.length) {
      order = splitScene(polys, eye, Math.min(16 * polys.length, limits().sceneSplits));
      if (!order) noteLimitReached('sceneSplits');
    }
  }
  const partsOf = new Map<number, Array<{ k: number; poly?: number[] }>>();
  order?.forEach((o, k) => (partsOf.get(o.e) ?? partsOf.set(o.e, []).get(o.e)!).push({ k, ...(o.poly ? { poly: o.poly.map((v) => +v.toFixed(4)) } : {}) }));
  entries.forEach((e, i) => {
    const parts = partsOf.get(i);
    (e as { parts?: Array<{ k: number; poly?: number[] }> }).parts = parts;
  });
  for (const e of entries) {
    const full = P ? mul4(P, e.acc) : e.acc;
    const h = projectOf(mul4(translate4(-e.x, -e.y), mul4(full, translate4(e.x, e.y)))).map((v) => (Math.abs(v) < 1e-12 ? 0 : v));
    // 奥行き: 箱の中央を、文脈の行列 (perspective の前) で写した z
    const cx = e.x + e.a.width / 2;
    const cy = e.y + e.a.height / 2;
    const w = e.acc[12] * cx + e.acc[13] * cy + e.acc[15];
    const z = (e.acc[8] * cx + e.acc[9] * cy + e.acc[11]) / (Math.abs(w) > 1e-12 ? w : 1);
    const hidden = backHidden.has(e.a) && backFacing(full);
    const parts = (e as { parts?: Array<{ k: number; poly?: number[] }> }).parts;
    e.a.scene3d = { h, z, ...(hidden ? { hidden: true as const } : {}), ...(parts ? { parts } : {}) };
    delete e.a.projective;
    delete e.a.transform;
  }
  root.sceneRoot = true;
}

/** 射影 h を Area c に付ける: 2D の変換にできれば transform、できなければ projective (transform は外す) */
function setProjective(c: Area, h: number[]) {
  const aff = affineOf(h);
  if (aff) {
    delete c.projective;
    if (isIdentity(aff)) delete c.transform;
    else c.transform = aff;
  } else {
    delete c.transform;
    c.projective = h.map((v) => (Math.abs(v) < 1e-12 ? 0 : v));
  }
}

/**
 * 親の perspective (CSS Transforms 2 §6.1・§7.1): 箱 root の中の、親の perspective を掛ける変換の Area に、透視の行列 (perspective-origin を
 * 原点に移した perspective(d)) を、変換の前に掛ける。透視の原点は root の border の箱の左上から。変換の Area の座標は、その Area の左上が原点
 * なので、root の中の位置 p だけ移して掛ける: T(o − p)・P(d)・T(p − o)・M
 */
function perspectiveOf(
  root: Area,
  pr: NonNullable<PaintEffect['perspectiveRoot']>,
  pending: Map<Area, { m4: Mat4; root: NonNullable<PaintEffect['perspectiveRoot']> }>,
  sceneNeedP?: Map<Area, NonNullable<PaintEffect['perspectiveRoot']>>,
  sceneP?: Map<Area, Mat4>,
  backHidden?: ReadonlySet<Area>,
) {
  const len = (v: TransformLength, room: number) => (typeof v === 'number' ? v : (parseFloat(v) * room) / 100);
  const ox = len(pr.origin[0], root.width);
  const oy = len(pr.origin[1], root.height);
  const stack: Array<{ a: Area; x: number; y: number; depth: number }> = [];
  const push = (a: Area, x: number, y: number, depth: number) => {
    const kids = kidsOf(a);
    if (!kids || depth > 64) return;
    const cx = x + (a.border.left?.width ?? 0) + a.padding.left;
    const cy = y + (a.border.top?.width ?? 0) + a.padding.top;
    for (const k of kids) stack.push({ a: k, x: cx + k.x, y: cy + k.y, depth: depth + 1 });
  };
  push(root, 0, 0, 0);
  while (stack.length) {
    const { a, x, y, depth } = stack.pop()!;
    // 3D の文脈の根: 文脈に掛ける perspective を、根の箱の左上を原点にした行列で覚える (sceneOf が、文脈の箱の行列の前に掛ける)
    if (sceneNeedP?.get(a) === pr) {
      sceneNeedP.delete(a);
      sceneP!.set(a, mul4(mul4(translate4(ox - x, oy - y), perspective4(pr.d)), translate4(x - ox, y - oy)));
      // 視点 (根の箱の左上を原点にした 3D の点。perspective-origin の点から perspective の距離だけ手前): 交わる面の切り分けの前後
      sceneEye.set(a, [ox - x, oy - y, pr.d]);
    }
    const p = pending.get(a);
    if (p && p.root === pr) {
      pending.delete(a);
      const m = mul4(mul4(translate4(ox - x, oy - y), perspective4(pr.d)), mul4(translate4(x - ox, y - oy), p.m4));
      setProjective(a, projectOf(m));
      // backface-visibility: hidden (CSS Transforms 2 §9): 親の perspective を掛けた行列で、裏向きなら描かない
      if (backHidden?.has(a) && backFacing(m)) a.opacity = 0;
      // 透視を掛けた箱の中の変換には、この perspective を掛けない (transform-style: flat。§6.1)
      continue;
    }
    push(a, x, y, depth);
  }
}
