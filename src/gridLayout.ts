/**
 * grid の容器を、行の帯ごとの表に組み立てる (CSS Grid 1 §7〜§8・§11・§12)。HTML の読み込み (flexNoRect) が、項目を組んだセルと配置の性質を
 * 渡して呼び、組版エンジンが、repeat(auto-fill | auto-fit, …) の回数が組むときの容器の幅で変わるときに、同じ値で呼び直す (gridReflow)。
 *  - 項目の配置は gridPlacement (§8.5)。列の大きさは、組版エンジンが gridTracks で決める (LTable.gridTemplate。列は grid の列の範囲 gridSpan)
 *  - 行をまたぐ項目の無い行の境目で、表を分ける (行の帯)。帯の間はページを分けられる所 (§12: 行の間の Class A の区切り)。行をまたぐ項目の
 *    ある行は、1 つの表の中の行にし、項目は行をまたぐセル (rowSpan) にする (表は rowSpan でつながる行を 1 つの塊として置く)
 *  - 行の大きさ (grid-template-rows・grid-auto-rows): 決まった長さは、行の高さの最小と最大 (中身ははみ出す)。minmax() の長さは最小・最大。
 *    fr の行は、組版エンジンが、帯の中身の高さを測って決める (gridRowFrOf。§11.7)。auto の行は中身の高さで、容器の高さが決まっていれば、
 *    余りを auto の行に配る (§11.8)
 *  - 項目の break-before・break-after は、項目の行へ伝わる (§12)。帯の最初の行の前・最後の行の後ろの区切りにする
 * このモジュールは、文書の木の型と、配置・列の決め方だけに頼る (読み込みにも組版エンジンにも循環せずに import できるように)
 */
import { expandTrackList, implicitTrackSizes, parseGridAreas, placeGridItems, resolveAbsGridArea, type GridPlacement, type GridPlacementInput } from './gridPlacement';
import { gridNeedsItems, gridTrackPlan, gridTracks } from './gridTracks';
import { limits, noteLimitReached } from './limits';
import { setGridItems } from './sourceRef';
import type { BreakKind, GridItemFloor, LBlock, LBlockContainer, LBlockLevel, LTable, LTableCell, LTableColumn, LTableRow, SubgridOwnGroup } from './types';
import { cssLen, gridMinmaxArgs } from './cssText';
import { trimCss } from './whitespace';

/**
 * 同じ区切りに当たる 2 つの強制の区切りの値を合わせる (CSS Fragmentation 3 §4.3: すべての種類の区切りを満たす。左右のページの指定は、
 * 流れの中で後ろの要素の値が勝つ)。a が流れの中で前の要素の値、b が後ろの要素の値
 */
export function mergeBreaks(a: BreakKind | undefined, b: BreakKind | undefined): BreakKind | undefined {
  const side = (k: BreakKind | undefined) => k === 'odd-page' || k === 'even-page';
  if (side(b)) return b;
  if (side(a)) return a;
  return a === 'page' || b === 'page' ? 'page' : (a ?? b);
}

/** 組み立てに渡す項目: 組んだセル、配置の性質の計算値、列の大きさへの寄与のもと、区切りの値 (セルの中身から外したもの) */
export interface GridBuildItem {
  cell: LTableCell;
  place: { rs: string; re: string; cs: string; ce: string };
  /** 列の大きさへの寄与のもと (GridItemFloor の size・floor・cap) */
  sizes: Omit<GridItemFloor, 'col' | 'end' | 'cell'>;
  /** 項目の前後の強制の区切り・避ける区切り・項目の中で分けない (break-inside: avoid) */
  breaks?: { before?: BreakKind; after?: BreakKind; avoidBefore?: boolean; avoidAfter?: boolean; keepTogether?: boolean };
  /** subgrid の中の項目なら、その subgrid の項目の番号 (この並びの中。subgrid は、中の項目より前に並ぶ) */
  sub?: number;
  /** subgrid の項目 (CSS Grid 2 §9) なら、subgrid の軸・線の名前・流れと、端の margin・border・padding の和 (pt。物理の向き) */
  subgrid?: GridSubgrid;
  /** 自分の列を持つ subgrid の中の項目 (親の列には寄与しない。placeSubgridItems が付ける) */
  ownTrack?: boolean;
}

/** subgrid の項目の値 (GridBuildItem.subgrid) */
export interface GridSubgrid {
  cols: boolean;
  rows: boolean;
  colNames: string[][];
  rowNames: string[][];
  column: boolean;
  dense: boolean;
  edges: { top: number; right: number; bottom: number; left: number };
  /** 四方の margin・border の和 (pt。物理の向き)。subgrid の padding の箱を、中の絶対配置の箱の基準にするときに、領域の端から内へ寄せる */
  outer?: { top: number; right: number; bottom: number; left: number };
  /** subgrid の column-gap・row-gap (pt。normal なら無い: 親の間隔のまま)。親の間隔との差の半分を、中の境の線に接する項目の余白に足す */
  colGap?: number;
  rowGap?: number;
  /** subgrid でない軸の自分の列 (grid-template-columns・grid-auto-columns・column-gap の値。行だけの subgrid のとき) */
  ownCols?: { tracks: string; auto: string; gap: number; justify?: 'start' | 'center' | 'end' };
  /** subgrid の書字方向 (縦書きなら vertical、行の中が物理の逆の向きなら rtl)。親と違えば、軸を親の軸へ物理の向きで対応させる */
  vertical?: 'rl' | 'lr';
  rtl?: boolean;
}

/** 組み立てに渡す grid の容器の値 (計算値。長さは pt) */
export interface GridBuildSpec {
  columns: string;
  rows: string;
  areas: string;
  autoColumns: string;
  autoRows: string;
  /** grid-auto-flow */
  column: boolean;
  dense: boolean;
  /** 列の間隔 (pt) と、百分率の間隔の比 (組むときの幅に掛ける) */
  colGap: number;
  colGapPct?: number;
  rowGap: number;
  /** 容器の内容の高さ (決まっていれば。行の百分率・fr の行・auto の行を伸ばす) */
  height?: number;
  /** 余りを auto の行に配る (align-content が normal・stretch。§11.8) */
  stretchRows: boolean;
  /** 右から左へ書く容器 (行の表の終わり (左) の側に、空きの列を足す) */
  rtl: boolean;
  /** 縦書きの容器 (列は上から下 (rtl なら下から上)、行は vertical-rl なら右から左、vertical-lr なら左から右) */
  vertical?: 'rl' | 'lr';
  /** justify-content (LTable.gridTemplate.justify。start に寄せる値は省く) */
  justify?: NonNullable<LTable['gridTemplate']>['justify'];
  /** auto の列を伸ばさない (justify-content が normal・stretch でない。CSS Grid 1 §11.8) */
  noStretch?: boolean;
  /** 列だけの subgrid で行を自分で持つもの: 列の幅を親の grid の列から引く (gridTemplate.inherit) */
  inheritCols?: NonNullable<NonNullable<LTable['gridTemplate']>['inherit']>;
  /** keep-together の行が新しいページにも入らないとき、緩める (LTableRow.keepTogetherYields) */
  yields: boolean;
  items: GridBuildItem[];
}

/**
 * subgrid (項目の番号) を基準にする絶対配置の箱の領域 (CSS Grid 2 §9.1・§9): 箱の grid-row・grid-column などを subgrid の線で解き、
 * いちばん外の grid の線の番号に直したもの。auto の線 (と subgrid でない軸) は subgrid の領域の端の線で、inset は、その側を subgrid の
 * padding の箱まで内へ寄せる量 (subgrid の margin・border)
 */
export type SubgridAbsArea = (place: { rs: string; re: string; cs: string; ce: string }) => { r0: number; r1: number; c0: number; c1: number; inset: { top: number; right: number; bottom: number; left: number }; own?: { group: SubgridOwnGroup; s0?: number; s1?: number } };

/** 組み立てた grid: 容器の子 (行の帯の表と、項目の無い行の空き)、帯の表、帯の表の前後の避ける区切り、auto-fill の回数 */
export interface GridBuilt {
  children: LBlockLevel[];
  tables: LTable[];
  /** 配置の入力と結果 (絶対配置の子の領域を解くため: resolveAbsGridArea) */
  placement?: { input: GridPlacementInput; result: GridPlacement; subAbs?: Map<number, SubgridAbsArea> };
  avoids: Map<LTable, { before?: boolean; after?: boolean }>;
  colTimes?: number;
}

/** 1 つの行の大きさの関数のうち、行の表で表せるもの: 高さの最小・最大 (pt)、fr の係数、最大が auto (余りを配る行) */
interface RowFn {
  min?: number;
  max?: number;
  fr?: number;
  auto?: boolean;
}

/** 行の大きさの語 (<track-size>) を、行の表で表せる形にする (§7.2.1)。百分率は、容器の高さが決まっていればその割合、ほかは auto */
function rowFn(t: string, H: number | undefined): RowFn {
  const len = (x: string): number | undefined => {
    const s = trimCss(x);
    if (/%$/.test(s)) return H === undefined ? undefined : (parseFloat(s) * H) / 100;
    if (/%/.test(s)) return undefined;
    const v = cssLen(s);
    return v === undefined || !Number.isFinite(v) ? undefined : Math.max(v, 0);
  };
  const isFr = (x: string) => /fr$/i.test(trimCss(x));
  const mm = gridMinmaxArgs(t);
  if (mm) {
    const lo = len(mm[0]);
    const hi = isFr(mm[1]) ? undefined : len(mm[1]);
    return { ...(lo !== undefined ? { min: lo } : {}), ...(hi !== undefined ? { max: Math.max(hi, lo ?? 0) } : {}), ...(isFr(mm[1]) ? { fr: Math.max(parseFloat(mm[1]) || 0, 0) } : {}), ...(/^auto$/i.test(trimCss(mm[1])) ? { auto: true } : {}) };
  }
  if (isFr(t)) return { fr: Math.max(parseFloat(t) || 0, 0) };
  if (/^auto$/i.test(trimCss(t))) return { auto: true };
  if (/^fit-content\(/i.test(t) || /^(min|max)-content$/i.test(trimCss(t))) return {};
  const v = len(t);
  return v === undefined ? { auto: true } : { min: v, max: v };
}

/**
 * fr の行の決め方 (gridRowFrOf): 同じ grid の帯の表 (tables。項目の無い帯は無い) と、帯ごとの fr の係数の和 (fr。0 は fr の行の無い帯)、
 * 帯のほかの高さ (gaps: 帯の間の間隔と項目の無い行の高さの和)、容器の内容の高さ (height。決まっていれば)。組版エンジンが、帯の中身の高さを
 * 測り、fr の 1 つ分を決める (§11.7: 容器の高さが決まっていれば、余りを fr の係数で分け、決まらなければ、帯の高さ ÷ 係数の最大)
 */
export interface GridRowFrGroup {
  tables: LTable[];
  fr: number[];
  /**
   * 行が 2 つ以上の帯 (行をまたぐ項目のある帯) の、表の行ごとの fr の係数 (fr でない行・行の間の間隔の行は 0) と、帯の中の決まった高さ
   * (間隔の行と、長さの決まった行の高さの和)。1 つの行の帯は undefined
   */
  rows: Array<{ fr: number[]; fixed: number } | undefined>;
  gaps: number;
  height?: number;
}
const rowFrGroups = new WeakMap<LTable, { group: GridRowFrGroup; index: number }>();
/** fr の行のある grid の帯の表の、fr の決め方 (GridRowFrGroup) と、その中の番号 */
export function gridRowFrOf(t: LTable): { group: GridRowFrGroup; index: number } | undefined {
  return rowFrGroups.get(t);
}

/**
 * repeat(auto-fill | auto-fit, …) の列のある grid の容器 (LBlock) の、組み直しの値 (組版エンジンが、組むときの容器の幅で回数が変われば、
 * buildGrid を呼び直す: gridReflow)。読み込みのときの幅の見積もりで決めた回数 (colTimes) と、組み立ての値
 */
export interface GridReflow {
  spec: GridBuildSpec;
  colTimes: number;
  /** 容器の子のうち、grid の帯の前に置いた絶対配置の箱の数 */
  extra: number;
  /** 回数ごとに組み立て直した容器 (組版エンジンが入れる) */
  nodes: Map<number, LBlockLevel>;
}
const reflowSpecs = new WeakMap<object, GridReflow>();
export function gridReflowOf(container: object): GridReflow | undefined {
  return reflowSpecs.get(container);
}
export function setGridReflow(container: LBlock, spec: GridBuildSpec, built: GridBuilt): void {
  if (built.colTimes === undefined) return;
  reflowSpecs.set(container, { spec, colTimes: built.colTimes, extra: container.children.length - built.children.length, nodes: new Map() });
}

/**
 * 折り返しの flex の容器 (flex-wrap。読み込みの flexNoRect) の、組み直しの値: 読み込みのときの容器の内容の幅の見積もり W で行に分けたので、
 * 組むときの容器の幅が違えば、組版エンジンがその幅で組み立て直す (build。Flexbox 1 §9.3: 行は flex の容器の内容の幅で分ける)。
 * extra は、容器の子のうち、行の前に置いた絶対配置の箱の数
 */
export interface FlexReflow {
  W: number;
  extra: number;
  build: (W: number) => LBlock;
  /** 幅ごとに組み立て直した容器 (組版エンジンが入れる) */
  nodes: Map<number, LBlockLevel>;
}
const flexReflows = new WeakMap<object, FlexReflow>();
export function flexReflowOf(container: object): FlexReflow | undefined {
  return flexReflows.get(container);
}
export function setFlexReflow(container: LBlock, r: Omit<FlexReflow, 'nodes'>): void {
  flexReflows.set(container, { ...r, nodes: new Map() });
}

/** 列 (行) の並びに repeat(auto-fill | auto-fit, …) があるか */
export function hasAutoRepeat(v: string): boolean {
  return /repeat\([\t\n\f\r ]*auto-(fill|fit)[\t\n\f\r ]*,/i.test(v ?? '');
}

/**
 * grid の容器を組み立てる。W は容器の内容の幅 (列の幅の見積もりと、auto-fill の回数)。colTimes を渡すと、auto-fill の回数をそれにする
 * (組版エンジンが、組むときの容器の幅で数えた回数。0 は、容器の幅が決まらないときの 1 回)
 */
export function buildGrid(spec: GridBuildSpec, W: number, colTimes?: number): GridBuilt {
  const max = limits().gridTracks;
  const colGap = spec.colGapPct !== undefined ? spec.colGapPct * W : spec.colGap;
  // auto-fill・auto-fit の回数 (§7.2.3.2): 列は容器の幅、行は容器の高さ (決まらなければ 1 回)
  let times = colTimes;
  if (times === undefined && hasAutoRepeat(spec.columns)) {
    const rep: { times?: number } = {};
    gridTrackPlan(spec.columns, W, colGap, undefined, rep);
    times = rep.times ?? 1;
  }
  let rowTimes = 1;
  if (hasAutoRepeat(spec.rows) && spec.height !== undefined) {
    const rep: { times?: number } = {};
    gridTrackPlan(spec.rows, spec.height, spec.rowGap, undefined, rep);
    rowTimes = rep.times ?? 1;
  }
  const pinp: GridPlacementInput = {
    columns: spec.columns,
    rows: spec.rows,
    areas: spec.areas,
    colTimes: Math.max(times ?? 1, 1),
    rowTimes,
    column: spec.column,
    dense: spec.dense,
    items: spec.items.filter((it) => it.sub === undefined).map((it) => it.place),
    max,
  };
  const P0: GridPlacement = placeGridItems(pinp);
  const SG = spec.items.some((it) => it.subgrid) ? placeSubgridItems(spec, P0, max, pinp) : undefined;
  const P: GridPlacement = SG ? { ...P0, items: SG.items } : P0;
  // 列・行の並びを上限 (limits.gridTracks) で切ったら、上限に当たったことを知らせる (組版の結果の診断 limit/reached)
  if (P.capped) noteLimitReached('gridTracks');
  // 列の大きさの語の並び (暗黙の列を含む。repeat() は展開してある)
  const colSizes = implicitTrackSizes(spec.autoColumns, P.colsBefore, P.colSizes, Math.max(P.cols, 1));
  const tracks = colSizes.join(' ');
  // auto-fit の、項目の無い繰り返しの列 (幅 0 にして、両側の間隔を畳む: §7.2.3.2)
  let collapse: number[] | undefined;
  if (P.colAuto && /repeat\([\t\n\f\r ]*auto-fit/i.test(spec.columns)) {
    const used = new Uint8Array(P.cols);
    for (const b of P.items) for (let c = b.c0; c < b.c1; c++) used[c] = 1;
    collapse = [];
    for (let c = P.colAuto[0]; c < P.colAuto[1]; c++) if (!used[c]) collapse.push(c);
    if (!collapse.length) collapse = undefined;
  }
  const plan = gridTrackPlan(tracks, W, colGap);
  // 列の幅の見積もり (組版エンジンが、組むときの幅で決め直す)
  const est = gridTracks(tracks, W, colGap, undefined, undefined, collapse || spec.noStretch ? { ...(collapse ? { collapse } : {}), ...(spec.noStretch ? { stretch: false } : {}) } : undefined);
  const spanW = (a: number, b: number) => {
    let w = colGap * Math.max(b - a - 1, 0);
    for (let k = a; k < b; k++) w += est[k] ?? 0;
    return w;
  };
  const gridTemplate: NonNullable<LTable['gridTemplate']> = { tracks, gap: spec.colGap, ...(spec.colGapPct !== undefined ? { gapPct: spec.colGapPct } : {}), ...(collapse ? { collapse } : {}), ...(spec.justify ? { justify: spec.justify, ...(spec.rtl ? { rtl: true } : {}) } : {}), ...(spec.inheritCols ? { inherit: spec.inheritCols } : {}), ...(spec.noStretch ? { noStretch: true as const } : {}) };
  // 項目の寄与を測る列があれば (百分率の列も、中身の幅を測るときは auto: §7.2.1)、項目を組版エンジンに渡す
  const gridItems: GridItemFloor[] | undefined = !plan || gridNeedsItems(plan) || plan.fns.some((f) => f.pct) ? [] : undefined;
  if (gridItems) setGridItems(gridTemplate, gridItems);
  // 行の大きさ
  const rowSizes = implicitTrackSizes(spec.autoRows, P.rowsBefore, P.rowSizes, P.rows);
  const rowFns = rowSizes.map((t) => rowFn(t, spec.height));
  gridTemplate.lines = { rowSizes: rowFns.map((f) => f.min ?? 0), rowGap: spec.rowGap, ...(spec.rtl ? { rtl: true as const } : {}) };
  const anyFr = rowFns.some((f) => f.fr !== undefined);
  // 行の境目 r (行 r − 1 と行 r の間) を、行をまたぐ項目がまたぐか (差分の並びで数える)
  const cross = new Int32Array(P.rows + 1);
  P.items.forEach((b) => {
    if (b.r1 - b.r0 > 1) {
      cross[b.r0 + 1]++;
      cross[b.r1]--;
    }
  });
  // subgrid の端の仮の項目も、またぐ行を 1 つの帯にする (行の高さを、帯の表の中で決めるため)
  for (const h of SG?.edgeHyp.values() ?? [])
    for (const [a, b] of h.r ?? [])
      if (b - a > 1) {
        cross[a + 1]++;
        cross[b]--;
      }
  for (let r = 1; r <= P.rows; r++) cross[r] += cross[r - 1];
  // 帯: [s, e) の行。行の始まりごとの項目
  const byRow = new Map<number, number[]>();
  P.items.forEach((b, k) => {
    const l = byRow.get(b.r0);
    if (l) l.push(k);
    else byRow.set(b.r0, [k]);
  });
  const children: LBlockLevel[] = [];
  const tables: LTable[] = [];
  const avoids = new Map<LTable, { before?: boolean; after?: boolean }>();
  const frGroup: GridRowFrGroup = { tables: [], fr: [], rows: [], gaps: 0, ...(spec.height !== undefined ? { height: spec.height } : {}) };
  let pending = 0;
  /** 帯の表を作る。its は帯の項目の番号 (行・列の順)、[s, e) は帯の行 */
  const band = (its: number[], s: number, e: number) => {
    const multi = e - s > 1;
    // 列の境目: 項目の列の始まりと終わり (と 0)
    const cuts = new Set<number>([0]);
    for (const k of its) {
      cuts.add(P.items[k].c0);
      cuts.add(P.items[k].c1);
    }
    // 格子の終わり: 明示の格子の列は、項目が無くてもある (CSS Grid 1 §7.1)。項目の後ろの列 (項目の無い grid は全部の列) の幅 (固定の大きさ・
    // minmax の最小) を容器の中身の大きさに入れるため、格子の終わりでも区切る (CSS Grid 1 §12。Chromium と同じ。前は項目の端だけで区切り、
    // 後ろの列を表の列にしなかったので、中身の幅を測ると、その列の幅が抜けた (項目の無い grid は 0))
    if (P.cols > 0) cuts.add(P.cols);
    const xs = [...cuts].sort((a, b) => a - b);
    // 表の列: 区切りの間ごとの列と、その間の間隔の列 (間隔が 0 で百分率でもなく、justify-content で列の間に余りを配りもしなければ、
    // 間隔の列は作らない)
    const withGaps = colGap > 0 || spec.colGapPct !== undefined || /^space-/.test(spec.justify ?? '');
    const columns: LTableColumn[] = [];
    /** 区切りの番号 → 表の列の番号 */
    const colAt = new Map<number, number>();
    for (let i = 0; i + 1 < xs.length; i++) {
      if (i > 0 && withGaps) columns.push({ type: 'table-column', width: colGap, gridGap: true });
      colAt.set(xs[i], columns.length);
      columns.push({ type: 'table-column', width: Math.max(spanW(xs[i], xs[i + 1]), 0), gridSpan: [xs[i], xs[i + 1]] });
    }
    colAt.set(xs[xs.length - 1], columns.length + (withGaps ? 1 : 0));
    const ncols = columns.length;
    if (spec.rtl) columns.push({ type: 'table-column', width: '1*' });
    // 表の行: grid の行ごとと、その間の間隔の行 (行をまたぐ帯だけ)
    const rowAt = (r: number) => (multi && spec.rowGap > 0 ? (r - s) * 2 : r - s);
    const nrows = rowAt(e - 1) + 1;
    const rows: LTableRow[] = [];
    const filled: Array<Uint8Array> = Array.from({ length: nrows }, () => new Uint8Array(ncols + 1));
    /** 行 j の、列 c から始まるセル */
    const starts: Array<Map<number, LTableCell>> = Array.from({ length: nrows }, () => new Map());
    let bb: BreakKind | undefined;
    let ba: BreakKind | undefined;
    let avB = false;
    let avA = false;
    let keep = false;
    for (const k of its) {
      const b = P.items[k];
      const it = spec.items[k];
      const c0 = colAt.get(b.c0)!;
      const c1 = colAt.get(b.c1)! - (withGaps ? 1 : 0);
      const j0 = rowAt(b.r0);
      const j1 = rowAt(b.r1 - 1) + 1;
      const colSpan = c1 - c0;
      const rowSpan = j1 - j0;
      const hyp = SG?.edgeHyp.get(k);
      // 項目の無い端の行までまたぐ仮の項目 (表の行の区間に直す)
      const edgeSpans = hyp?.r?.map(([a, b, extra]) => ({ start: rowAt(a) - j0, span: rowAt(b - 1) + 1 - rowAt(a), extra }));
      const cell = colSpan > 1 || rowSpan > 1 || edgeSpans ? { ...it.cell, ...(colSpan > 1 ? { colSpan } : {}), ...(rowSpan > 1 ? { rowSpan } : {}), ...(edgeSpans ? { gridEdgeSpans: edgeSpans } : {}) } : it.cell;
      starts[j0].set(c0, cell);
      for (let j = j0; j < j1; j++) for (let c = c0; c < c1; c++) filled[j][c] = 1;
      if (!it.ownTrack) gridItems?.push({ col: b.c0, ...(b.c1 - b.c0 > 1 ? { end: b.c1 } : {}), cell, ...it.sizes });
      if (!it.ownTrack) for (const [a, z, extra] of hyp?.c ?? []) gridItems?.push({ col: a, ...(z - a > 1 ? { end: z } : {}), cell, ...it.sizes, extra });
      if (b.r0 === s) {
        bb = mergeBreaks(bb, it.breaks?.before);
        avB ||= !!it.breaks?.avoidBefore;
      }
      if (b.r1 === e) {
        ba = mergeBreaks(ba, it.breaks?.after);
        avA ||= !!it.breaks?.avoidAfter;
      }
      keep ||= !!it.breaks?.keepTogether;
    }
    let frSum = 0;
    let autoRow = false;
    const rowFr: number[] = [];
    let fixed = 0;
    for (let j = 0; j < nrows; j++) {
      const isGap = multi && spec.rowGap > 0 && j % 2 === 1;
      const r = s + (multi && spec.rowGap > 0 ? j >> 1 : j);
      const rowIndex = isGap ? undefined : r;
      const f: RowFn = isGap ? { min: spec.rowGap, max: spec.rowGap } : rowFns[r];
      if (!isGap && f.fr !== undefined) frSum += f.fr;
      rowFr.push(!isGap && f.fr !== undefined ? f.fr : 0);
      if (f.fr === undefined && f.min !== undefined && f.max === f.min) fixed += f.min;
      if (!isGap && f.auto) autoRow = true;
      const cells: LTableCell[] = [];
      for (let c = 0; c < ncols; ) {
        const start = starts[j].get(c);
        if (start) {
          cells.push(start);
          c += start.colSpan ?? 1;
        } else if (filled[j][c]) c++;
        else {
          cells.push({ type: 'table-cell', children: [] });
          c++;
        }
      }
      if (spec.rtl) cells.push({ type: 'table-cell', children: [] });
      const row: LTableRow = {
        type: 'table-row',
        cells,
        ...(f.min !== undefined && f.min > 0 ? { minHeight: f.min } : {}),
        ...(f.max !== undefined ? { maxHeight: f.max } : {}),
        ...(keep ? { keepTogether: true, ...(spec.yields ? { keepTogetherYields: true } : {}) } : {}),
        ...(rowIndex !== undefined ? { gridRow: rowIndex } : {}),
      };
      rows.push(row);
    }
    const t: LTable = {
      type: 'table',
      columns,
      gridTemplate,
      // 右から左へ書く横書きの grid: 列の和が容器より広ければ、表を始めの側 (右) にそろえ、はみ出す分を左へ出す (CSS Grid 1 §10.5・CSS Box
      // Alignment 3 §5.1: justify-content: normal は start。Chromium と同じ。前は左にそろえ、右へはみ出した)
      ...(spec.rtl && !spec.vertical ? { flexOverflowStart: true } : {}),
      // 項目の無い行の空きは、行の帯の表の block の始めの側の余白 (縦書きの容器では、vertical-rl は右、vertical-lr は左)
      ...(pending > 0 ? { margin: { [spec.vertical === 'rl' ? 'right' : spec.vertical === 'lr' ? 'left' : 'top']: pending } } : {}),
      ...(spec.height !== undefined && spec.stretchRows && !anyFr && autoRow ? { flexGrow: 1 } : {}),
      // 高さの決まらない容器の、auto の行を伸ばせる帯 (align-content: normal・stretch。CSS Grid 1 §11.8): 容器が項目として伸ばされたら
      // (flex・grid の項目の stretch)、組版エンジンが帯の行も伸ばす (LTable.gridStretchRows → LNode.flexLineAuto)
      ...(spec.height === undefined && spec.stretchRows && !anyFr && autoRow ? { gridStretchRows: true } : {}),
      ...(bb ? { breakBefore: bb } : {}),
      ...(ba ? { breakAfter: ba } : {}),
      ...(!bb && avB ? { keepWithPrevious: true } : {}),
      ...(!ba && avA ? { keepWithNext: true } : {}),
      body: { type: 'table-body', rows },
    } as LTable;
    if ((!bb && avB) || (!ba && avA)) avoids.set(t, { ...(!bb && avB ? { before: true } : {}), ...(!ba && avA ? { after: true } : {}) });
    frGroup.gaps += pending;
    frGroup.tables.push(t);
    frGroup.fr.push(frSum);
    frGroup.rows.push(multi ? { fr: rowFr, fixed } : undefined);
    pending = 0;
    children.push(t);
    tables.push(t);
  };
  for (let r = 0; r < P.rows; ) {
    if (r > 0) pending += spec.rowGap;
    let e = r + 1;
    while (e < P.rows && cross[e] > 0) e++;
    const its: number[] = [];
    for (let q = r; q < e; q++) its.push(...(byRow.get(q) ?? []));
    if (!its.length) {
      // 項目の無い行: 決まった高さ (と間隔) を、次の帯の前の空きにする
      pending += rowFns[r].min ?? 0;
      r = e;
      continue;
    }
    its.sort((x, y) => P.items[x].r0 - P.items[y].r0 || P.items[x].c0 - P.items[y].c0 || x - y);
    // 同じ grid の領域を占める項目 (grid-area: 1 / 1 を 2 つ書くなど): 1 つのセルに、項目を重ねて置く (CSS Grid 1 §8.5・§9.1: 項目は
    // 重なってよく、後の項目が上に描かれる)。セルの中身は、項目を同じ所から組んで重ねる箱 (LBlockContainer.layered。高さはいちばん高い項目)。
    // セルの揃え・伸ばしは、最初の項目のもの
    for (let i = 0; i < its.length; i++) {
      const a0 = P.items[its[i]];
      const same: number[] = [];
      for (let j = i + 1; j < its.length; j++) {
        const b0 = P.items[its[j]];
        if (b0.r0 === a0.r0 && b0.r1 === a0.r1 && b0.c0 === a0.c0 && b0.c1 === a0.c1) same.push(j);
      }
      // 自分の列を持つ subgrid の中の項目は、セルごとに自分の列の位置があるので、まとめない (下の重ねる表に分ける)
      if (!same.length || spec.items[its[i]].cell.subTrack || same.some((j) => spec.items[its[j]].cell.subTrack)) continue;
      const k0 = its[i];
      const group = [k0, ...same.map((j) => its[j])];
      const first = spec.items[k0];
      const merged: LBlockContainer = { type: 'block-container', layered: true, children: group.flatMap((k) => spec.items[k].cell.children) as LBlockLevel[] };
      // 列の大きさへの寄与: どの項目も決まった大きさなら大きい方、そうでなければ中身を測る (書いた最小の大きさは大きい方)
      const ss = group.map((k) => spec.items[k].sizes);
      const floors = ss.map((x) => x.floor).filter((v): v is number => v !== undefined);
      const sizes: GridBuildItem['sizes'] = ss.every((x) => x.size !== undefined) ? { size: Math.max(...ss.map((x) => x.size!)) } : floors.length ? { floor: Math.max(...floors) } : {};
      spec.items[k0] = { ...first, sizes, cell: { ...first.cell, children: [merged] } };
      for (let j = same.length - 1; j >= 0; j--) its.splice(same[j], 1);
    }
    // 重なりを分ける (一部だけ重なる項目: 表のセルは重ねられないので、重ならない項目の組ごとに、同じ帯の表を作って重ねる。
    // CSS Grid 1 §9.1: 項目は重なってよく、後の項目が上に描かれる)
    const layers: number[][] = [];
    for (const k of its) {
      const b = P.items[k];
      let placed = false;
      for (const L of layers) {
        if (L.every((o) => P.items[o].c1 <= b.c0 || P.items[o].c0 >= b.c1 || P.items[o].r1 <= b.r0 || P.items[o].r0 >= b.r1)) {
          L.push(k);
          placed = true;
          break;
        }
      }
      if (!placed) layers.push([k]);
    }
    if (layers.length === 1) band(layers[0], r, e);
    else {
      // 組ごとの表 (同じ帯・同じ行の数) を、同じ所から組んで重ねる箱 (LBlockContainer.layered・gridLayers) に入れる。行の高さは、
      // 組んだ後に、どの表でも同じ行のいちばん高い値にそろえる (layoutEngine の layered)。前の空き (帯の前の margin) は箱に移す
      const at = children.length;
      for (const L of layers) band(L, r, e);
      const ts = children.splice(at) as LTable[];
      const top = (ts[0].margin as { top?: number } | undefined)?.top;
      if (top !== undefined) delete ts[0].margin;
      children.push({ type: 'block-container', layered: true, gridLayers: true, ...(top ? { margin: { top } } : {}), children: ts } as LBlockContainer);
    }
    r = e;
  }
  // 項目の無い grid (列だけを書いた空の容器): 中身の無いセルの行の帯を 1 つ置き、列の幅を grid の列の指定から決める (CSS Grid 1 §11:
  // 項目が無くても、列は決まった大きさ・minmax() の最小の大きさ・fr で決まる。Chromium と同じ。前は帯を作らず、容器の中身の幅が 0 になり、
  // flex・grid の項目にした空の grid の箱が描かれなかった)。行が無ければ、高さの無い行にする
  if (!tables.length && !spec.items.length && pending === 0) {
    if (!rowFns.length) rowFns.push({ min: 0, max: 0 } as RowFn);
    band([], 0, 1);
  }
  // 最初の帯の前・最後の帯の後ろの、項目の無い行の空き
  if (pending > 0) children.push({ type: 'block', [spec.vertical ? 'width' : 'height']: pending, children: [] } as LBlock);
  if (anyFr) frGroup.tables.forEach((t, index) => rowFrGroups.set(t, { group: frGroup, index }));
  return { children, tables, avoids, placement: { input: pinp, result: P, ...(SG?.subAbs.size ? { subAbs: SG.subAbs } : {}) }, ...(times !== undefined && hasAutoRepeat(spec.columns) ? { colTimes: Math.max(times, 1) } : {}) };
}

/**
 * subgrid の中の項目を置く (CSS Grid 2 §9): subgrid の領域の中を、subgrid の軸は親の線のまま、subgrid でない軸は 1 つの列・行として、
 * 中の項目を subgrid の中の grid として置き (§8.5。subgrid には暗黙の列・行が無いので、外に出た線は subgrid の端に収める: §9.1)、
 * 親の grid の線の番号に直す。subgrid の端の線に接する項目には、subgrid の margin・border・padding の和を、その側の margin に足す
 * (§9.4: subgrid の余白・枠・内側の余白は、端の項目の余白として数える)。入れ子の subgrid は、外の subgrid の領域が決まってから置く
 * (中の項目は subgrid の後ろに並ぶ)。P0 は subgrid の中でない項目の配置。返す並びは spec.items と同じ順
 */
function placeSubgridItems(spec: GridBuildSpec, P0: GridPlacement, max: number, pinp: GridPlacementInput): { items: GridPlacement['items']; subAbs: Map<number, SubgridAbsArea>; edgeHyp: Map<number, SubgridEdgeHyp> } {
  const subAbs = new Map<number, SubgridAbsArea>();
  const edgeHyp = new Map<number, SubgridEdgeHyp>();
  const out: GridPlacement['items'] = new Array(spec.items.length);
  let j = 0;
  spec.items.forEach((it, k) => {
    if (it.sub === undefined) out[k] = P0.items[j++];
  });
  // 親の grid の線の名前 (暗黙の grid の始めから数えた線の番号 → 名前)。grid-template-areas の領域から暗黙に付く名前 (name-start・name-end) も含む
  // (CSS Grid 2 §9.1・§9.2: subgrid の中では、親の線の名前も、その線の名前として使える。入れ子の subgrid は、外の subgrid の名前を足したもの)
  type LineNames = Map<number, string[]>;
  const top = (axis: 'c' | 'r'): LineNames => {
    const m: LineNames = new Map();
    const add = (i: number, n: string) => (m.get(i) ?? m.set(i, []).get(i)!).push(n);
    const before = axis === 'c' ? P0.colsBefore : P0.rowsBefore;
    expandTrackList(axis === 'c' ? pinp.columns : pinp.rows, axis === 'c' ? pinp.colTimes : pinp.rowTimes, max).names.forEach((ns, i) => ns.forEach((n) => add(before + i, n)));
    const ar = parseGridAreas(pinp.areas);
    if (ar) for (const [n, a] of ar.areas) {
      add(before + (axis === 'c' ? a.c0 : a.r0), `${n}-start`);
      add(before + (axis === 'c' ? a.c1 : a.r1), `${n}-end`);
    }
    return m;
  };
  const namesOf = new Map<number, { c: LineNames; r: LineNames }>();
  const rootNames = { c: top('c'), r: top('r') };
  // 親の間隔 (入れ子の subgrid では、外の subgrid の間隔)
  const gapsOf = new Map<number, { c: number; r: number }>();
  const rootGaps = { c: spec.colGap, r: spec.rowGap };
  /** subgrid の項目の、端に足した余白 (外の subgrid の端の分。入れ子の subgrid の中の端の項目にも足す) */
  const carried = new Map<number, { top: number; right: number; bottom: number; left: number }>();
  const kids = new Map<number, number[]>();
  spec.items.forEach((it, k) => {
    if (it.sub !== undefined) (kids.get(it.sub) ?? kids.set(it.sub, []).get(it.sub)!).push(k);
  });
  // 軸の物理の向き (CSS Writing Modes 4 §2・CSS Grid 2 §9.1: subgrid の軸は、自分の書字方向で決まる。親と向きが違えば、線の番号を裏返す。
  // 直交する subgrid は、自分の列の軸が親の行の軸になる)。横書き: 列は x (rtl は逆)、行は y。縦書き: 列は y (rtl は逆)、行は x (vertical-rl は逆)
  type Ax = 'c' | 'r';
  const phys = (vertical: 'rl' | 'lr' | undefined, rtl: boolean | undefined, a: Ax): { xy: 'x' | 'y'; s: 1 | -1 } =>
    a === 'c' ? { xy: vertical ? 'y' : 'x', s: rtl ? -1 : 1 } : vertical ? { xy: 'x', s: vertical === 'rl' ? -1 : 1 } : { xy: 'y', s: 1 };
  const topAx = (vertical: 'rl' | 'lr' | undefined, rtl: boolean | undefined, a: Ax): { t: Ax; flip: boolean } => {
    const p = phys(vertical, rtl, a);
    const t: Ax = phys(spec.vertical, spec.rtl, 'c').xy === p.xy ? 'c' : 'r';
    return { t, flip: phys(spec.vertical, spec.rtl, t).s !== p.s };
  };
  spec.items.forEach((it, k) => {
    const sg = it.subgrid;
    const area = out[k];
    const ks = kids.get(k);
    if (!sg || !area || !ks) return;
    const spanT = { c: area.c1 - area.c0, r: area.r1 - area.r0 };
    const from = { c: area.c0, r: area.r0 };
    // subgrid の列・行の軸が当たる、いちばん外の grid の軸と、向きを裏返すか
    const mC = topAx(sg.vertical, sg.rtl, 'c');
    const mR = topAx(sg.vertical, sg.rtl, 'r');
    const on = { [mC.t]: sg.cols, [mR.t]: sg.rows } as Record<Ax, boolean>;
    /** subgrid の軸 m の i 本目の線の、いちばん外の grid の線の番号 */
    const topLine = (m: { t: Ax; flip: boolean }, i: number) => (m.flip ? from[m.t] + spanT[m.t] - i : from[m.t] + i);
    const pn = (it.sub !== undefined && namesOf.get(it.sub)) || rootNames;
    // 線の名前: subgrid の名前の並びと、親の線の名前 (subgrid の領域の中の線)
    const own = (subOn: boolean, names: string[][], m: { t: Ax; flip: boolean }): string[][] => {
      const r: string[][] = [];
      for (let i = 0; i <= spanT[m.t]; i++) r.push(subOn ? [...(names[i] ?? []), ...(pn[m.t].get(topLine(m, i)) ?? [])] : []);
      return r;
    };
    const cn = own(sg.cols, sg.colNames, mC);
    const rn = own(sg.rows, sg.rowNames, mR);
    {
      // 入れ子の subgrid は、この subgrid の名前を親の名前として使う (subgrid でない軸は、親の名前を使えない)
      const abs = (subOn: boolean, ls: string[][], m: { t: Ax; flip: boolean }): LineNames => (subOn ? new Map(ls.map((ns, i) => [topLine(m, i), ns] as [number, string[]])) : new Map());
      namesOf.set(k, { [mC.t]: abs(sg.cols, cn, mC), [mR.t]: abs(sg.rows, rn, mR) } as { c: LineNames; r: LineNames });
    }
    const pg = (it.sub !== undefined && gapsOf.get(it.sub)) || rootGaps;
    const g = { [mC.t]: sg.cols && sg.colGap !== undefined ? sg.colGap : pg[mC.t], [mR.t]: sg.rows && sg.rowGap !== undefined ? sg.rowGap : pg[mR.t] } as Record<Ax, number>;
    gapsOf.set(k, g);
    // 間隔の差 (CSS Grid 2 §9.2: subgrid の間隔と親の間隔の差の半分を、中の境の線の両側の項目の余白にする。負にもなる)
    const d = { c: on.c ? (g.c - pg.c) / 2 : 0, r: on.r ? (g.r - pg.r) / 2 : 0 };
    const tracks = (subOn: boolean, span: number, names: string[][]) => {
      if (!subOn) return 'auto';
      const nm = (i: number) => (names[i]?.length ? `[${names[i].join(' ')}] ` : '');
      let v = '';
      for (let i = 0; i < span; i++) v += `${nm(i)}auto `;
      return trimCss(v + nm(span));
    };
    // subgrid の中の grid として置く (subgrid の書字方向の列・行。中の項目の grid-column・grid-row は、subgrid の軸のもの)
    // 自分の列 (行だけの subgrid で、列の軸が親の列の軸に当たるもの): 中の項目を、自分の列の中に置く
    const ownC = !sg.cols && sg.ownCols && mC.t === 'c' && !spec.vertical ? sg.ownCols : undefined;
    const Linp: GridPlacementInput = { columns: ownC ? ownC.tracks : tracks(sg.cols, spanT[mC.t], cn), rows: tracks(sg.rows, spanT[mR.t], rn), areas: 'none', colTimes: 1, rowTimes: 1, column: sg.column, dense: sg.dense, items: ks.map((c) => spec.items[c].place), max };
    const L = placeGridItems(Linp);
    // 自分の列が 2 つ以上 (暗黙の列も数える) なら、組の値を作る (1 つなら、中の項目は subgrid の領域の全体を占める: いまのまま)
    let group: SubgridOwnGroup | undefined;
    if (ownC && L.cols > 1) {
      const sizes = implicitTrackSizes(ownC.auto, L.colsBefore, L.colSizes, L.cols);
      const cS = spec.rtl ? 'right' : 'left';
      const cE = spec.rtl ? 'left' : 'right';
      const edge0 = { ...sg.edges };
      const upE = carried.get(k);
      if (upE) for (const sd of ['top', 'right', 'bottom', 'left'] as const) edge0[sd] += upE[sd];
      const ob = sg.outer ?? { top: 0, right: 0, bottom: 0, left: 0 };
      group = { tracks: sizes.join(' '), gap: ownC.gap, items: [], edgeStart: edge0[cS], edgeEnd: edge0[cE], outerStart: ob[cS], outerEnd: ob[cE], ...(mC.flip ? { flip: true } : {}), ...(ownC.justify ? { justify: ownC.justify } : {}) };
      it.cell.ownGroup = group;
    }
    const fit = (a: number, b: number, before: number, span: number, subOn: boolean): [number, number] => {
      if (!subOn) return [0, span];
      let x = Math.max(0, Math.min(a - before, span));
      let y = Math.max(0, Math.min(b - before, span));
      if (y <= x) {
        if (x >= span) x = span - 1;
        y = x + 1;
      }
      return [x, y];
    };
    /** subgrid の軸の区間 [a, b) を、いちばん外の grid の軸の区間 (subgrid の領域の始めから) に直す */
    const toTop = ([a, b]: [number, number], m: { t: Ax; flip: boolean }): [number, number] => (m.flip ? [spanT[m.t] - b, spanT[m.t] - a] : [a, b]);
    const edge = { ...sg.edges };
    const up = carried.get(k);
    if (up) for (const sd of ['top', 'right', 'bottom', 'left'] as const) edge[sd] += up[sd];
    // いちばん外の grid の列・行の始めと終わりの線の、物理の側 (横書き: 列は左から右 (rtl は右から左)、行は上から下。縦書き: 列は上から下
    // (rtl は下から上)、行は vertical-rl なら右から左、vertical-lr なら左から右)
    const v = spec.vertical;
    const cS = v ? (spec.rtl ? 'bottom' : 'top') : spec.rtl ? 'right' : 'left';
    const cE = v ? (spec.rtl ? 'top' : 'bottom') : spec.rtl ? 'left' : 'right';
    const rS = v === 'rl' ? 'right' : v === 'lr' ? 'left' : 'top';
    const rE = v === 'rl' ? 'left' : v === 'lr' ? 'right' : 'bottom';
    // 中の絶対配置の箱の領域 (subgrid が基準のとき。CSS Grid 2 §9.1): subgrid の線で解いて、外の grid の線に直す
    {
      const outer = sg.outer ?? { top: 0, right: 0, bottom: 0, left: 0 };
      subAbs.set(k, (place) => {
        const a = resolveAbsGridArea(Linp, L, place);
        const r: { r0?: number; r1?: number; c0?: number; c1?: number } = {};
        const put = (subOn: boolean, m: { t: Ax; flip: boolean }, l0: number | undefined, l1: number | undefined, before: number) => {
          if (!subOn) return;
          const span = spanT[m.t];
          const loc = (l: number | undefined) => (l === undefined ? undefined : Math.max(0, Math.min(l - before, span)));
          let [x, y] = [loc(l0), loc(l1)];
          if (m.flip) [x, y] = [y === undefined ? undefined : span - y, x === undefined ? undefined : span - x];
          if (x !== undefined) r[m.t === 'c' ? 'c0' : 'r0'] = from[m.t] + x;
          if (y !== undefined) r[m.t === 'c' ? 'c1' : 'r1'] = from[m.t] + y;
        };
        put(sg.cols, mC, a.c0, a.c1, L.colsBefore);
        put(sg.rows, mR, a.r0, a.r1, L.rowsBefore);
        // 自分の列の線 (行だけの subgrid): 列の位置は組むときに決まるので、線の番号を渡す (組版の placeAbsIn が、自分の列の幅から位置を求める)
        const ownLine = (l: number | undefined) => (l === undefined ? undefined : Math.max(0, l - L.colsBefore));
        const own = group && (a.c0 !== undefined || a.c1 !== undefined) ? { group, ...(a.c0 !== undefined ? { s0: ownLine(a.c0) } : {}), ...(a.c1 !== undefined ? { s1: ownLine(a.c1) } : {}) } : undefined;
        // auto の線は subgrid の padding の端 (領域の端から margin・border だけ内)
        const cS = spec.rtl ? 'right' : 'left';
        const cE = spec.rtl ? 'left' : 'right';
        // subgrid の端の線は、subgrid の内容の箱の端 (margin・border・padding の内。Chromium と同じ。端の項目の余白と同じ量: §9.4)
        const inset = { top: r.r0 === undefined ? outer.top : r.r0 === area.r0 ? edge.top : 0, bottom: r.r1 === undefined ? outer.bottom : r.r1 === area.r1 ? edge.bottom : 0, left: 0, right: 0 };
        inset[cS] = r.c0 === undefined ? outer[cS] : r.c0 === area.c0 ? edge[cS] : 0;
        inset[cE] = r.c1 === undefined ? outer[cE] : r.c1 === area.c1 ? edge[cE] : 0;
        if (own) {
          inset.left = 0;
          inset.right = 0;
        }
        return { r0: r.r0 ?? area.r0, r1: r.r1 ?? area.r1, c0: r.c0 ?? area.c0, c1: r.c1 ?? area.c1, inset, ...(own ? { own } : {}) };
      });
    }
    ks.forEach((c, q) => {
      const b = L.items[q];
      if (group) {
        // 自分の列の範囲 (暗黙の列の始めから)。寄与は自分の列へ (親の列には、subgrid の箱の寄与として足す)
        const s0 = b.c0;
        const s1 = Math.max(b.c1, s0 + 1);
        const ci = spec.items[c];
        // (寄与を測るセルは、自分の列の印の無いもの: 測る組みが、また自分の列を求めないように)
        const { subTrack: _st, ...plainCell } = ci.cell;
        group.items.push({ col: s0, ...(s1 - s0 > 1 ? { end: s1 } : {}), cell: plainCell as LTableCell, ...ci.sizes });
        ci.cell.subTrack = { group, s0, s1 };
        ci.ownTrack = true;
      }
      const t: Record<Ax, [number, number]> = { c: [0, 0], r: [0, 0] };
      t[mC.t] = toTop(fit(b.c0, b.c1, L.colsBefore, spanT[mC.t], sg.cols), mC);
      t[mR.t] = toTop(fit(b.r0, b.r1, L.rowsBefore, spanT[mR.t], sg.rows), mR);
      const [c0, c1] = t.c;
      const [r0, r1] = t.r;
      out[c] = { r0: area.r0 + r0, r1: area.r0 + r1, c0: area.c0 + c0, c1: area.c0 + c1 };
      const add = { top: 0, bottom: 0, left: 0, right: 0 };
      add[rS] = r0 === 0 ? edge[rS] : d.r;
      add[rE] = r1 === spanT.r ? edge[rE] : d.r;
      add[cS] = c0 === 0 ? edge[cS] : d.c;
      add[cE] = c1 === spanT.c ? edge[cE] : d.c;
      if (spec.items[c].subgrid) carried.set(c, add);
      addItemMargins(spec.items[c], add, !!v);
    });
    // 項目の無い端の列・行 (CSS Grid 2 §9 の subgrid-edge-placeholders): subgrid の端の線に接する項目が無ければ、端にいちばん近い項目ごとに、
    // その項目から端までまたぐ仮の項目を足す (大きさは項目の寄与に、その端の margin・border・padding の和を足したもの)。同じ数をまたぐ項目の
    // いちばん大きいものだけを仮の項目にする決まりは、項目ごとに足しても、列・行の大きさは同じ (大きい方が勝つ)
    const real = ks.filter((c) => !spec.items[c].ownTrack && out[c]);
    if (real.length) {
      for (const t of ['c', 'r'] as const) {
        if (!on[t]) continue;
        const [k0, k1] = t === 'c' ? (['c0', 'c1'] as const) : (['r0', 'r1'] as const);
        const sideS = t === 'c' ? cS : rS;
        const sideE = t === 'c' ? cE : rE;
        const hi = Math.max(...real.map((c) => out[c][k1]));
        const lo = Math.min(...real.map((c) => out[c][k0]));
        const put = (c: number, a: number, b: number, extra: number) => {
          if (!(extra > 0)) return;
          const h = edgeHyp.get(c) ?? edgeHyp.set(c, {}).get(c)!;
          (h[t] ??= []).push([a, b, extra]);
        };
        if (hi < area[k1]) for (const c of real) if (out[c][k1] === hi) put(c, out[c][k0], area[k1], edge[sideE]);
        if (lo > area[k0]) for (const c of real) if (out[c][k0] === lo) put(c, area[k0], out[c][k1], edge[sideS]);
      }
    }
  });
  return { items: out, subAbs, edgeHyp };
}

/** subgrid の端の仮の項目 (placeSubgridItems の edgeHyp): 軸ごとの、いちばん外の grid の線の区間 [a, b) と、足す大きさ (pt) */
type SubgridEdgeHyp = { c?: Array<[number, number, number]>; r?: Array<[number, number, number]> };

/** 項目の箱の余白に、四方の値を足す (subgrid の端の分)。列の大きさへの寄与 (sizes) にも、列の向きの両側 (横書きは左右、縦書きは上下) の分を足す */
function addItemMargins(it: GridBuildItem, add: { top: number; right: number; bottom: number; left: number }, vertical = false) {
  if (!add.top && !add.right && !add.bottom && !add.left) return;
  const n = it.cell.children.find((x) => typeof x !== 'string') as LBlock | undefined;
  if (!n) return;
  const m = { ...((n.margin ?? {}) as Partial<Record<'top' | 'right' | 'bottom' | 'left', number>>) };
  for (const sd of ['top', 'right', 'bottom', 'left'] as const) if (add[sd]) m[sd] = (typeof m[sd] === 'number' ? m[sd]! : 0) + add[sd];
  (n as { margin?: unknown }).margin = m;
  // 伸ばす項目の block の向きの負の余白: 中身の高さは縮まないので、伸ばす量に足す (LTableCell.stretchBonus)
  if (it.cell.stretchContent) {
    const b0 = vertical ? 'left' : 'top';
    const b1 = vertical ? 'right' : 'bottom';
    const neg = Math.max(0, -(typeof m[b0] === 'number' ? m[b0]! : 0)) + Math.max(0, -(typeof m[b1] === 'number' ? m[b1]! : 0));
    if (neg > 0) it.cell.stretchBonus = neg;
  }
  const w = vertical ? add.top + add.bottom : add.left + add.right;
  if (w) {
    const z = it.sizes;
    it.sizes = { ...z, ...(z.size !== undefined ? { size: z.size + w } : {}), ...(z.floor !== undefined ? { floor: z.floor + w } : {}), ...(z.cap !== undefined ? { cap: z.cap + w } : {}) };
  }
}
