/**
 * grid の項目の配置 (CSS Grid 1 §7.2.2・§7.3・§7.5〜§7.7・§8.3〜§8.5)。HTML の読み込み (行の帯の表を作る前に、項目の領域を決める) と、
 * カスケード (値の検査: grid-template-areas・grid-row-start などの文法) が使う。CSS の字句の読み手 (cssText) だけに頼る
 */
import { pushAll } from './arrayLoop';
import { GRID_REPEAT, splitTop } from './cssText';
import { trimCss } from './whitespace';

/**
 * grid-row-start・grid-column-start・grid-row-end・grid-column-end の値 (CSS Grid 1 §8.3 の <grid-line>)。
 * line: [<integer> && <custom-ident>?] (n は 0 でない)、span: [span && [<integer [1,∞]> || <custom-ident>]]、ident: <custom-ident> だけ
 */
export type GridLine = { kind: 'auto' } | { kind: 'line'; n: number; name?: string } | { kind: 'span'; n: number; name?: string } | { kind: 'ident'; name: string };

/** <custom-ident> (CSS Values 4 §4.2)。§8.3 では、さらに span・auto を除く。CSS 全体のキーワードと default も使えない */
const IDENT = /^-?(?:[_a-zA-Z\u0080-￿]|\\.)(?:[-\w\u0080-￿]|\\.)*$/;
const RESERVED = /^(span|auto|initial|inherit|unset|default|revert|revert-layer)$/i;
const isIdent = (t: string) => IDENT.test(t) && !RESERVED.test(t) && !/^--/.test(t);
const INTEGER = /^[+-]?\d+$/;

/** <grid-line> を読む。読めなければ undefined (宣言ごと無効。§8.3: 0 の整数・負の span も無効) */
export function parseGridLine(v: string): GridLine | undefined {
  const ws = trimCss(v ?? '').split(/[\t\n\f\r ]+/).filter(Boolean);
  if (ws.length === 1 && /^auto$/i.test(ws[0])) return { kind: 'auto' };
  if (ws.length === 1 && isIdent(ws[0])) return { kind: 'ident', name: ws[0] };
  if (!ws.length || ws.length > 3) return undefined;
  const span = ws.filter((w) => /^span$/i.test(w)).length;
  const ints = ws.filter((w) => INTEGER.test(w));
  const names = ws.filter((w) => !/^span$/i.test(w) && !INTEGER.test(w));
  if (span > 1 || ints.length > 1 || names.length > 1 || !names.every(isIdent)) return undefined;
  if (span) {
    // span は先頭か末尾 (span && [...]。[<integer> || <custom-ident>] の中には入らない)
    if (!/^span$/i.test(ws[0]) && !/^span$/i.test(ws[ws.length - 1])) return undefined;
    if (!ints.length && !names.length) return undefined;
    const n = ints.length ? parseInt(ints[0], 10) : 1;
    if (!(n >= 1)) return undefined;
    return { kind: 'span', n, ...(names.length ? { name: names[0] } : {}) };
  }
  if (!ints.length) return undefined;
  const n = parseInt(ints[0], 10);
  if (n === 0 || !Number.isFinite(n)) return undefined;
  return { kind: 'line', n, ...(names.length ? { name: names[0] } : {}) };
}

/** 名前の付いた領域 (CSS Grid 1 §7.3)。行と列は 0 から数える線の番号 ([r0, r1) × [c0, c1)) */
export interface GridAreas {
  rows: number;
  cols: number;
  areas: Map<string, { r0: number; r1: number; c0: number; c1: number }>;
}

/**
 * grid-template-areas の文字列の並び (none は undefined)。無効な値 (字の並びでない語・行ごとに数の違うセル・長方形にならない領域) は null。
 * セルの語は、識別子の字の並び (名前)、1 つ以上の「.」(名前の無いセル)、ほかの字 (誤り) に分ける (§7.3)
 */
export function parseGridAreas(v: string): GridAreas | undefined | null {
  const src = trimCss(v ?? '');
  if (!src || /^none$/i.test(src)) return undefined;
  const strs = splitTop(src, ' ');
  const rows: string[][] = [];
  for (const s of strs) {
    const m = /^(["'])([\s\S]*)\1$/.exec(s);
    if (!m) return null;
    const cells: string[] = [];
    // 識別子の字 (CSS Syntax 3 §4.2 の ident code point: 英数字・_・-・U+0080 以上) の並び、「.」の並び、空白
    const re = /([-\w\u0080-￿]+)|(\.+)|([\t\n\f\r ]+)|([\s\S])/g;
    let t: RegExpExecArray | null;
    while ((t = re.exec(m[2]))) {
      if (t[1] !== undefined) cells.push(t[1]);
      else if (t[2] !== undefined) cells.push('.');
      else if (t[4] !== undefined) return null;
    }
    rows.push(cells);
  }
  if (!rows.length || !rows[0].length || rows.some((r) => r.length !== rows[0].length)) return null;
  const areas = new Map<string, { r0: number; r1: number; c0: number; c1: number }>();
  rows.forEach((r, i) =>
    r.forEach((name, j) => {
      if (name === '.') return;
      const a = areas.get(name);
      if (!a) areas.set(name, { r0: i, r1: i + 1, c0: j, c1: j + 1 });
      else {
        a.r0 = Math.min(a.r0, i);
        a.r1 = Math.max(a.r1, i + 1);
        a.c0 = Math.min(a.c0, j);
        a.c1 = Math.max(a.c1, j + 1);
      }
    }),
  );
  // 領域は、ひと続きの長方形 (覆う長方形の中のセルが、どれもその名前)
  for (const [name, a] of areas) for (let i = a.r0; i < a.r1; i++) for (let j = a.c0; j < a.c1; j++) if (rows[i][j] !== name) return null;
  return { rows: rows.length, cols: rows[0].length, areas };
}

/**
 * 列 (行) の並び (grid-template-columns・grid-template-rows の計算値) を、展開した大きさの語と、線ごとの名前にする (§7.2.2・§7.2.3)。
 * repeat(n, …) は n 回、repeat(auto-fill | auto-fit, …) は times 回 (読み込み・組版が決めた回数) 展開する。repeat() の中の線の名前も
 * 繰り返し、隣り合う名前の並びはつなぐ ([a] 10px [b] を 2 回で [a] 10px [b a] 10px [b])。auto は auto-fill・auto-fit の列の範囲 [from, to)。
 * max は展開する列の数の上限 (§5.4)
 */
export function expandTrackList(v: string, times: number, max: number): { sizes: string[]; names: string[][]; auto?: [number, number]; capped?: boolean } {
  let capped = false;
  const sizes: string[] = [];
  const names: string[][] = [[]];
  let auto: [number, number] | undefined;
  const src = trimCss(v ?? '');
  if (!src || /^none$/i.test(src)) return { sizes, names };
  const addNames = (t: string) => {
    const inner = trimCss(t.slice(1, -1));
    if (inner) pushAll(names[names.length - 1], inner.split(/[\t\n\f\r ]+/));
  };
  const addTrack = (t: string) => {
    if (sizes.length >= max) {
      capped = true;
      return;
    }
    sizes.push(t);
    names.push([]);
  };
  for (const t of splitTop(src, ' ', { brackets: true })) {
    if (t.startsWith('[')) {
      addNames(t);
      continue;
    }
    const m = GRID_REPEAT.exec(t);
    if (!m) {
      addTrack(t);
      continue;
    }
    const isAuto = /^auto-(fill|fit)$/i.test(m[1]);
    const n = isAuto ? Math.max(1, times) : Math.max(1, parseInt(m[1], 10) || 1);
    const body = splitTop(m[2], ' ', { brackets: true });
    const from = sizes.length;
    for (let k = 0; k < n; k++) {
      if (sizes.length >= max) {
        capped = true;
        break;
      }
      for (const b of body) (b.startsWith('[') ? addNames(b) : addTrack(b));
    }
    if (isAuto) auto = [from, sizes.length];
  }
  return { sizes, names, ...(auto ? { auto } : {}), ...(capped ? { capped: true } : {}) };
}

/** 1 つの軸の線の名前 (0 から数える線の番号ごと)。明示の grid の線の数は tracks + 1 */
interface AxisNames {
  tracks: number;
  /** 名前 → その名前の付いた線の番号 (0 から。昇順) */
  lines: Map<string, number[]>;
}

function axisNames(names: string[][], tracks: number, areaLines: Array<[string, number]>): AxisNames {
  const lines = new Map<string, number[]>();
  const add = (n: string, i: number) => {
    const l = lines.get(n);
    if (!l) lines.set(n, [i]);
    else if (!l.includes(i)) l.push(i);
  };
  names.forEach((ns, i) => ns.forEach((n) => add(n, i)));
  for (const [n, i] of areaLines) add(n, i);
  for (const l of lines.values()) l.sort((a, b) => a - b);
  return { tracks, lines };
}

/** 1 つの軸の配置 (線の番号は 0 から。負も、明示の grid の外もある)。def が無ければ自動の配置で、span は占める列 (行) の数 */
type AxisPlace = { def: [number, number] } | { span: number };

/**
 * 線を探す (§8.3)。from の線から dir の向き (1: 後ろへ、-1: 前へ) に、name の付いた n 本目の線。足りなければ、明示の grid の外の
 * 暗黙の線は、どれもその名前を持つとして数える (後ろへ探すときは明示の grid の後ろの線、前へ探すときは前の線)。from は含めない
 */
function findNamed(ax: AxisNames, name: string, n: number, from: number, dir: 1 | -1): number {
  const ls = ax.lines.get(name) ?? [];
  const last = ax.tracks;
  if (dir > 0) {
    const after = ls.filter((l) => l > from);
    if (n <= after.length) return after[n - 1];
    // 明示の grid の後ろの暗黙の線 (from より後ろのもの)
    return Math.max(last, from) + (n - after.length);
  }
  const before = ls.filter((l) => l < from).reverse();
  if (n <= before.length) return before[n - 1];
  return Math.min(0, from) - (n - before.length);
}

/** 決まった線 (line・ident) の番号 (0 から)。start は始めの側の値か (ident の name-start・name-end の選び分け) */
function resolveLine(ax: AxisNames, v: GridLine, start: boolean): number | undefined {
  if (v.kind === 'ident') {
    // 領域の名前: name-start (name-end) の付いた最初の線。無ければ、「1 name」と同じ
    const own = ax.lines.get(`${v.name}-${start ? 'start' : 'end'}`);
    if (own?.length) return own[0];
    return findNamed(ax, v.name, 1, -1, 1);
  }
  if (v.kind !== 'line') return undefined;
  if (v.name === undefined) return v.n > 0 ? v.n - 1 : ax.tracks + 1 + v.n;
  return v.n > 0 ? findNamed(ax, v.name, v.n, -1, 1) : findNamed(ax, v.name, -v.n, ax.tracks + 1, -1);
}

/** 1 つの軸の配置を決める (§8.3・§8.3.1 の食い違いの扱い) */
function resolveAxis(ax: AxisNames, s: GridLine, e: GridLine, clamp: (n: number) => number): AxisPlace {
  const sl = resolveLine(ax, s, true);
  const el = resolveLine(ax, e, false);
  if (sl === undefined && el === undefined) {
    // 両方とも auto か span: 自動の配置。span が 2 つなら、終わりの側を捨てる。名前の付いた span だけなら、span 1
    const sp = s.kind === 'span' ? s : e.kind === 'span' ? e : undefined;
    return { span: sp && sp.name === undefined ? sp.n : 1 };
  }
  let a: number;
  let b: number;
  if (sl !== undefined && el !== undefined) {
    a = sl;
    b = el;
    if (a > b) [a, b] = [b, a];
    if (a === b) b = a + 1;
  } else if (sl !== undefined) {
    a = sl;
    b = e.kind === 'span' ? (e.name !== undefined ? findNamed(ax, e.name, e.n, a, 1) : a + e.n) : a + 1;
  } else {
    b = el!;
    a = s.kind === 'span' ? (s.name !== undefined ? findNamed(ax, s.name, s.n, b, -1) : b - s.n) : b - 1;
  }
  a = clamp(a);
  b = clamp(b);
  if (b <= a) b = a + 1;
  return { def: [a, b] };
}

/**
 * 絶対配置の grid の子の領域 (CSS Grid 2 §9.1): 配置の性質の線を、配置の結果 P の線の番号 (暗黙の grid の始めの線を 0) にする。
 * auto の線、span の付いた側の相手が auto のもの、暗黙の grid に無い線は undefined (その側は、容器の padding の端)。
 * 絶対配置の子は暗黙の grid の線を足さない (§9.1)
 */
export function resolveAbsGridArea(inp: GridPlacementInput, P: GridPlacement, place: { rs: string; re: string; cs: string; ce: string }): { r0?: number; r1?: number; c0?: number; c1?: number } {
  const areas = parseGridAreas(inp.areas) ?? undefined;
  const colT = expandTrackList(inp.columns, inp.colTimes, inp.max);
  const rowT = expandTrackList(inp.rows, inp.rowTimes, inp.max);
  const colsExplicit = Math.max(colT.sizes.length, areas?.cols ?? 0);
  const rowsExplicit = Math.max(rowT.sizes.length, areas?.rows ?? 0);
  const areaLines = (axis: 'r' | 'c'): Array<[string, number]> =>
    areas ? [...areas.areas].flatMap(([n, a]): Array<[string, number]> => [[`${n}-start`, axis === 'r' ? a.r0 : a.c0], [`${n}-end`, axis === 'r' ? a.r1 : a.c1]]) : [];
  const g = (v: string) => parseGridLine(v) ?? { kind: 'auto' as const };
  const one = (ax: AxisNames, s: GridLine, e: GridLine, before: number, count: number): [number | undefined, number | undefined] => {
    let a = resolveLine(ax, s, true);
    let b = resolveLine(ax, e, false);
    if (a !== undefined && b === undefined && e.kind === 'span') b = e.name !== undefined ? findNamed(ax, e.name, e.n, a, 1) : a + e.n;
    if (b !== undefined && a === undefined && s.kind === 'span') a = s.name !== undefined ? findNamed(ax, s.name, s.n, b, -1) : b - s.n;
    if (a !== undefined && b !== undefined && a > b) [a, b] = [b, a];
    const inGrid = (x: number | undefined) => (x === undefined || x + before < 0 || x + before > count ? undefined : x + before);
    return [inGrid(a), inGrid(b)];
  };
  const [r0, r1] = one(axisNames(rowT.names, rowsExplicit, areaLines('r')), g(place.rs), g(place.re), P.rowsBefore, P.rows);
  const [c0, c1] = one(axisNames(colT.names, colsExplicit, areaLines('c')), g(place.cs), g(place.ce), P.colsBefore, P.cols);
  return { ...(r0 !== undefined ? { r0 } : {}), ...(r1 !== undefined ? { r1 } : {}), ...(c0 !== undefined ? { c0 } : {}), ...(c1 !== undefined ? { c1 } : {}) };
}

/** 配置の入力: grid の容器 */
export interface GridPlacementInput {
  /** grid-template-columns・grid-template-rows の計算値 */
  columns: string;
  rows: string;
  /** grid-template-areas の計算値 */
  areas: string;
  /** repeat(auto-fill | auto-fit, …) の回数 (列・行) */
  colTimes: number;
  rowTimes: number;
  /** grid-auto-flow: column (列を先に埋める)・dense */
  column: boolean;
  dense: boolean;
  /** 項目ごとの grid-row-start・grid-row-end・grid-column-start・grid-column-end の計算値 (order の順) */
  items: Array<{ rs: string; re: string; cs: string; ce: string }>;
  /** 1 つの軸の線の数の上限 (§5.4。両側に、明示の grid からこの数の線まで) */
  max: number;
}

/** 配置の結果。線の番号は 0 から、暗黙の grid の始めの線を 0 とする */
export interface GridPlacement {
  /** 項目ごとの領域 [r0, r1) × [c0, c1) */
  items: Array<{ r0: number; r1: number; c0: number; c1: number }>;
  /** 暗黙の grid の列・行の数 */
  cols: number;
  rows: number;
  /** 明示の grid の前に足した暗黙の列・行の数 */
  colsBefore: number;
  rowsBefore: number;
  /** 明示の grid の列・行のうち、grid-template-columns・grid-template-rows が大きさを決めた数 (残りは grid-auto-columns・grid-auto-rows) */
  colsSized: number;
  rowsSized: number;
  /** 明示の grid の列・行の数 */
  colsExplicit: number;
  rowsExplicit: number;
  /** 展開した大きさの語 (明示の grid の、大きさを決めた列・行) */
  colSizes: string[];
  rowSizes: string[];
  /** auto-fill・auto-fit の列 (行) の範囲 (暗黙の grid の始めから数える) */
  colAuto?: [number, number];
  /** 列か行の並びを、上限 (max) で切った */
  capped?: boolean;
  rowAuto?: [number, number];
}

/**
 * grid の項目を置く (CSS Grid 1 §8.5 Grid Item Placement Algorithm)。grid-auto-flow: row の手順で書き、column なら行と列を入れ替えて呼ぶ。
 *  1. 両方の軸の決まった項目を置く
 *  2. 行の決まった項目を、その行に置く (sparse は、この段でその行に置いた項目より後ろ。dense は最初に空いた所)
 *  3. 暗黙の grid の列を決める (列の決まった項目を収め、自動の項目のいちばん大きい span を収める)
 *  4. 残りの項目を、置き場所の位置 (cursor) を進めながら置く (行は必要なだけ足す)
 */
export function placeGridItems(inp: GridPlacementInput): GridPlacement {
  const areas = parseGridAreas(inp.areas) ?? undefined;
  const colT = expandTrackList(inp.columns, inp.colTimes, inp.max);
  const rowT = expandTrackList(inp.rows, inp.rowTimes, inp.max);
  const colsExplicit = Math.max(colT.sizes.length, areas?.cols ?? 0);
  const rowsExplicit = Math.max(rowT.sizes.length, areas?.rows ?? 0);
  const areaLines = (axis: 'r' | 'c'): Array<[string, number]> =>
    areas ? [...areas.areas].flatMap(([n, a]): Array<[string, number]> => [[`${n}-start`, axis === 'r' ? a.r0 : a.c0], [`${n}-end`, axis === 'r' ? a.r1 : a.c1]]) : [];
  const cAx = axisNames(colT.names, colsExplicit, areaLines('c'));
  const rAx = axisNames(rowT.names, rowsExplicit, areaLines('r'));
  // 線は、明示の grid から上限の数の線までに収める (§5.4)
  const clampC = (n: number) => Math.max(-inp.max, Math.min(n, colsExplicit + inp.max));
  const clampR = (n: number) => Math.max(-inp.max, Math.min(n, rowsExplicit + inp.max));
  const g = (v: string) => parseGridLine(v) ?? { kind: 'auto' as const };
  // 流れの向き (major: 置き場所の位置が進む軸。row の流れでは列) と、交わる軸 (minor: 足していく軸。row の流れでは行)
  const its = inp.items.map((it) => {
    const r = resolveAxis(rAx, g(it.rs), g(it.re), clampR);
    const c = resolveAxis(cAx, g(it.cs), g(it.ce), clampC);
    return inp.column ? { a: r, b: c } : { a: c, b: r };
  });
  // a: 埋めていく軸 (row の流れでは列)、b: 足していく軸 (行)。明示の a の数
  const aExplicit = inp.column ? rowsExplicit : colsExplicit;
  const out: Array<{ a0: number; a1: number; b0: number; b1: number } | undefined> = new Array(its.length);
  // 占めたセル: b の番号 → a の番号の、重ならない区間 [a0, a1) の並び (始まりの順。広い span の項目でも、セルごとに数えない)
  const occ = new Map<number, Array<[number, number]>>();
  /** b の行で、[a0, a1) に重なる区間の終わり (重ならなければ -Infinity) */
  const blockEnd = (a0: number, a1: number, b: number): number => {
    const iv = occ.get(b);
    if (!iv) return -Infinity;
    // a1 より前に始まる最後の区間 (2 分探し)
    let lo = 0;
    let hi = iv.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (iv[mid][0] < a1) lo = mid + 1;
      else hi = mid;
    }
    const k = lo - 1;
    return k >= 0 && iv[k][1] > a0 ? iv[k][1] : -Infinity;
  };
  /** [a0, a1) × [b0, b1) が空いていれば -Infinity、空いていなければ、重なる区間の終わりのいちばん後ろ (そこまで a を進めてよい) */
  const blocked = (a0: number, a1: number, b0: number, b1: number) => {
    let e = -Infinity;
    for (let b = b0; b < b1; b++) e = Math.max(e, blockEnd(a0, a1, b));
    return e;
  };
  const fits = (a0: number, a1: number, b0: number, b1: number) => blocked(a0, a1, b0, b1) === -Infinity;
  const mark = (k: number, a0: number, a1: number, b0: number, b1: number) => {
    out[k] = { a0, a1, b0, b1 };
    for (let b = b0; b < b1; b++) {
      const iv = occ.get(b) ?? [];
      // 重なる・隣り合う区間とつなぐ
      let s0 = a0;
      let s1 = a1;
      const keep: Array<[number, number]> = [];
      for (const x of iv) {
        if (x[1] < s0 || x[0] > s1) keep.push(x);
        else {
          s0 = Math.min(s0, x[0]);
          s1 = Math.max(s1, x[1]);
        }
      }
      keep.push([s0, s1]);
      keep.sort((x, y) => x[0] - y[0]);
      occ.set(b, keep);
    }
  };
  const span = (p: AxisPlace) => ('def' in p ? p.def[1] - p.def[0] : p.span);
  // 1. 両方の軸の決まった項目
  its.forEach((it, k) => {
    if ('def' in it.a && 'def' in it.b) mark(k, it.a.def[0], it.a.def[1], it.b.def[0], it.b.def[1]);
  });
  // 2. b の決まった項目 (row の流れでは、行の決まった項目)
  const rowCursor = new Map<number, number>();
  its.forEach((it, k) => {
    if (out[k] || !('def' in it.b)) return;
    const [b0, b1] = it.b.def;
    const n = span(it.a);
    let a = inp.dense ? 0 : (rowCursor.get(b0) ?? 0);
    for (let e = blocked(a, a + n, b0, b1); e !== -Infinity; e = blocked(a, a + n, b0, b1)) a = Math.max(a + 1, e);
    mark(k, a, a + n, b0, b1);
    if (!inp.dense) rowCursor.set(b0, a + n);
  });
  // 3. 暗黙の grid の a の線の範囲 [aMin, aMax]
  let aMin = 0;
  let aMax = aExplicit;
  its.forEach((it, k) => {
    const o = out[k];
    const d = o ? [o.a0, o.a1] : 'def' in it.a ? it.a.def : undefined;
    if (d) {
      aMin = Math.min(aMin, d[0]);
      aMax = Math.max(aMax, d[1]);
    }
  });
  let widest = 0;
  its.forEach((it, k) => {
    if (!out[k] && !('def' in it.a)) widest = Math.max(widest, it.a.span);
  });
  if (widest > aMax - aMin) aMax = aMin + widest;
  // 4. 残りの項目
  let bMin = 0;
  its.forEach((_it, k) => {
    const o = out[k];
    if (o) bMin = Math.min(bMin, o.b0);
  });
  let curA = aMin;
  let curB = bMin;
  // dense の空きを探す始めの b (それより前の b は、どれも埋まっている)
  let denseFrom = bMin;
  const full = (b: number) => {
    const iv = occ.get(b);
    return !!iv && iv.some((x) => x[0] <= aMin && x[1] >= aMax);
  };
  its.forEach((it, k) => {
    if (out[k]) return;
    const nb = span(it.b);
    if ('def' in it.a) {
      const [a0, a1] = it.a.def;
      if (inp.dense) curB = denseFrom;
      else if (a0 < curA) curB++;
      curA = a0;
      while (!fits(a0, a1, curB, curB + nb)) curB++;
      mark(k, a0, a1, curB, curB + nb);
      return;
    }
    const na = it.a.span;
    if (inp.dense) {
      while (full(denseFrom)) denseFrom++;
      curA = aMin;
      curB = denseFrom;
    }
    for (;;) {
      for (let e = blocked(curA, curA + na, curB, curB + nb); curA + na <= aMax && e !== -Infinity; e = blocked(curA, curA + na, curB, curB + nb)) curA = Math.max(curA + 1, e);
      if (curA + na <= aMax) break;
      curB++;
      curA = aMin;
    }
    mark(k, curA, curA + na, curB, curB + nb);
  });
  // b の範囲
  const bExplicit = inp.column ? colsExplicit : rowsExplicit;
  let bMax = bExplicit;
  for (const o of out) {
    if (!o) continue;
    bMin = Math.min(bMin, o.b0);
    bMax = Math.max(bMax, o.b1);
  }
  // 行と列に戻し、暗黙の grid の始めを 0 にする
  const cMin = inp.column ? bMin : aMin;
  const cMax = inp.column ? bMax : aMax;
  const rMin = inp.column ? aMin : bMin;
  const rMax = inp.column ? aMax : bMax;
  const shift = (o: { a0: number; a1: number; b0: number; b1: number }) =>
    inp.column ? { r0: o.a0 - rMin, r1: o.a1 - rMin, c0: o.b0 - cMin, c1: o.b1 - cMin } : { r0: o.b0 - rMin, r1: o.b1 - rMin, c0: o.a0 - cMin, c1: o.a1 - cMin };
  const sh = (r: [number, number] | undefined, by: number): [number, number] | undefined => (r ? [r[0] - by, r[1] - by] : undefined);
  const colAuto = sh(colT.auto, cMin);
  const rowAuto = sh(rowT.auto, rMin);
  return {
    items: out.map((o) => shift(o!)),
    cols: cMax - cMin,
    rows: rMax - rMin,
    colsBefore: -cMin,
    rowsBefore: -rMin,
    colsSized: colT.sizes.length,
    rowsSized: rowT.sizes.length,
    colsExplicit,
    rowsExplicit,
    colSizes: colT.sizes,
    rowSizes: rowT.sizes,
    ...(colAuto ? { colAuto } : {}),
    ...(rowAuto ? { rowAuto } : {}),
    ...(colT.capped || rowT.capped ? { capped: true } : {}),
  };
}

/**
 * 暗黙の grid の列 (行) の大きさの語の並び (§7.6): 明示の grid の前に足した before 本は、grid-auto-columns の並びを後ろから、
 * 大きさを決めた明示の列 (sized 本) の後ろは、並びを前から繰り返す (領域だけが決めた明示の列も、こちら)
 */
export function implicitTrackSizes(auto: string, before: number, sized: string[], total: number): string[] {
  const pat = splitTop(trimCss(auto ?? '') || 'auto', ' ', { brackets: true }).filter((t) => t && !t.startsWith('['));
  if (!pat.length) pat.push('auto');
  const m = pat.length;
  const out: string[] = [];
  for (let j = before - 1; j >= 0; j--) out.push(pat[m - 1 - (j % m)]);
  pushAll(out, sized);
  for (let k = 0; out.length < total; k++) out.push(pat[k % m]);
  return out.slice(0, total);
}
