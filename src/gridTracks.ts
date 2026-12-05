/**
 * grid の列 (行) の大きさを決める (CSS Grid 1 §7.2・§11 Grid Layout Algorithm の Track Sizing Algorithm)。HTML の読み込み (行に項目を並べる
 * 列の数・auto-fill の回数・幅の見積もり) と、組版エンジン (grid の行の表を置くときの、容器の実際の内容の幅で、列の幅を決める:
 * LTable.gridTemplate) の両方から呼ぶ。どちらからも循環せずに import できるように、CSS の字句と長さの読み手だけに頼る
 */
import { limits, noteLimitReached } from './limits';
import { lengthPx } from './cssCascade';
import { cssLen, gridMinmaxArgs, GRID_REPEAT, gridTrackListInvalid, gridTrackTokens } from './cssText';
import { trimCss } from './whitespace';

const PT_PER_PX = 0.75;

/**
 * grid-template-columns の列の数の上限。CSS Grid 1 §5.4 (Limiting Large Grids) は、実装がグリッドの大きさを実装の決めた上限に
 * 切ってよいとし、その上限は [-10000, 10000] の線を収めるべきとする。repeat() の回数 (§7.2.3 の <integer [1,∞]>) が大きくても
 * 宣言は有効のままなので、無効にはせず、列の数がこの上限に収まる回数に切る (ブラウザも repeat() の回数を自分の上限に切る)
 */
export const MAX_GRID_REPEAT = 10000;

/**
 * 百分率・長さの列の幅の上限 (pt)。1e400% は Infinity に読める。範囲を超える値は、実装の扱える範囲の値に収める (CSS Values 4 §10.9・§5.1。
 * 0 にすると、範囲に収める向きと逆で、列が幅 0 になって字がはみ出す)。和・差が Infinity・NaN にならない大きさにする
 */
const MAX_TRACK_PT = 1e7;

/**
 * 1 つの列の大きさ (pt。読めなければ undefined = 中身で決まる列として扱う): 計算値の長さ (px) と、百分率を含む calc()・min()・max()・clamp()
 * (百分率は容器の内容の幅 W に対する割合。CSS Grid 1 §7.2.1・CSS Values 4 §10)。負は 0、とても大きい値は MAX_TRACK_PT に収める
 */
function gridTrackLen(t: string, W: number): number | undefined {
  const fit = (v: number) => (Number.isNaN(v) ? 0 : Math.min(Math.max(v, 0), MAX_TRACK_PT));
  const abs = cssLen(t);
  if (abs !== undefined) return fit(abs);
  // 百分率だけの語 (10%): 容器の内容の幅 W に対する割合 (CSS Grid 1 §7.2.1)。W が 0 (中身の幅を測るとき) の 1e400% は 0 × Infinity = NaN なので 0
  if (/^[+]?[\d.]+(e[+-]?\d+)?%$/i.test(trimCss(t))) return fit((parseFloat(t) * W) / 100);
  if (!/^(calc|min|max|clamp)\(/i.test(t)) return undefined;
  const px = lengthPx(t, { fs: 16, rootFs: 16, vw: NaN, vh: NaN, pct: W / PT_PER_PX });
  return px !== undefined && Number.isFinite(px) ? fit(px * PT_PER_PX) : undefined;
}

/** 列の最小の大きさの関数 (min track sizing function。§11.2) */
type MinFn = { k: 'fixed'; v: number } | { k: 'auto' | 'min-content' | 'max-content' };
/** 列の最大の大きさの関数 (max track sizing function)。fit は fit-content(v)、fr は flexible (f は係数) */
type MaxFn = { k: 'fixed'; v: number } | { k: 'auto' | 'min-content' | 'max-content' } | { k: 'fit'; v: number } | { k: 'fr'; f: number };
/** 1 つの列の大きさの関数の組。pct: 語が百分率を含む (容器の幅で変わる。中身の幅を測るときは auto: §7.2.1) */
export interface TrackFn {
  min: MinFn;
  max: MaxFn;
  pct: boolean;
}

/**
 * 展開した列の並びと、列ごとの大きさの関数 (gridTrackPlan)。capped: 列の数を上限 (limits.gridTracks) で切った
 * (使うたびに、上限に当たったことを知らせる。覚えた計画を使い回すときも: noteLimitReached)
 */
export interface GridTrackPlan {
  toks: string[];
  fns: TrackFn[];
  capped?: boolean;
}

/**
 * grid の項目の、列の大きさへの寄与 (§11.5。どれも外側の大きさ、pt)。項目は列 [a, b) を占める。
 * minimum: 書いた大きさからの最小の寄与 (min-width の長さ・決まった width・スクロールの容器の枠と内側の余白。§11.5 の minimum contribution の、
 * 使う最小の大きさが auto でないもの)。autoMin: 中身による最小の大きさ (§6.6 の content-based minimum size。項目が最小の大きさの関数が auto の
 * 列を占めるときだけ効き、占める列がどれも決まった最大の大きさなら、その和で抑える)。minc・maxc: min-content・max-content の寄与
 */
export interface GridItemSizes {
  a: number;
  b: number;
  minimum: number;
  autoMin?: number;
  minc: number;
  maxc: number;
}

/**
 * 列の大きさの決め方の付け足し (gridTracks・gridTrackPlan)。
 * items: 項目の寄与 (組版エンジンが、組むときと同じ折り返しで、項目の中身を測る)。
 * minOf: 列ごとの、書いた大きさからの最小の寄与 (前からの呼び方。1 列だけを占める項目の minimum の最大)。
 * indefinite: 容器の幅が決まらない (中身の幅を測る組版。W は使わない)。'min' は min-content、'max' (true も) は max-content の大きさで決める
 * (§11.6・§11.7: free space が 0・無限。百分率の列は auto: §7.2.1・CSS Sizing 3 §5.2.1)。
 * collapse: auto-fit の、項目の無い繰り返しの列 (幅 0 にし、両側の間隔も 1 つに畳む: §7.2.3.2)。
 * stretch: 余った幅を、最大の大きさが auto の列に等しく配るか (§11.8: justify-content が normal・stretch のとき。既定は配る)
 */
export interface GridTrackOptions {
  items?: readonly GridItemSizes[];
  minOf?: (k: number) => number;
  indefinite?: boolean | 'min' | 'max';
  collapse?: readonly number[];
  stretch?: boolean;
}

/** 大きさの語 (<track-breadth>) を読む。fr は係数、百分率は、容器の幅が決まらなければ auto */
function breadth(x: string, W: number, indefinite: boolean): MinFn | MaxFn {
  const t = trimCss(x);
  if (/^auto$/i.test(t)) return { k: 'auto' };
  if (/^min-content$/i.test(t)) return { k: 'min-content' };
  if (/^max-content$/i.test(t)) return { k: 'max-content' };
  if (/fr$/i.test(t)) {
    const f = parseFloat(t);
    return { k: 'fr', f: Number.isFinite(f) ? Math.max(f, 0) : f > 0 ? Infinity : 0 };
  }
  if (indefinite && /%/.test(t)) return { k: 'auto' };
  const v = gridTrackLen(t, W);
  return v === undefined ? { k: 'auto' } : { k: 'fixed', v };
}

/** 1 つの語 (展開した列の大きさ。<track-size>) の大きさの関数 (§7.2.1・§11.4)。列の位置に依らない */
function trackFn(t: string, W: number, indefinite: boolean): TrackFn {
  const pct = /%/.test(t);
  const mm = gridMinmaxArgs(t);
  if (mm) {
    // minmax(min, max): 最大が最小より小さければ、最大は最小と同じ (§7.2.3)
    let min = breadth(mm[0], W, indefinite) as MinFn | MaxFn;
    let max = breadth(mm[1], W, indefinite) as MaxFn;
    if (min.k === 'fr' || min.k === 'fit') min = { k: 'auto' };
    if (min.k === 'fixed' && max.k === 'fixed' && max.v < min.v) max = { k: 'fixed', v: min.v };
    return { min: min as MinFn, max, pct };
  }
  const fc = /^fit-content\(([\s\S]*)\)$/i.exec(t);
  if (fc) {
    const arg = trimCss(fc[1]);
    // fit-content(<length-percentage>): 最小は auto、最大は max-content を arg で抑えたもの。百分率の arg は、容器の幅が決まらなければ max-content
    const v = indefinite && /%/.test(arg) ? undefined : gridTrackLen(arg, W);
    return { min: { k: 'auto' }, max: v === undefined ? { k: 'max-content' } : { k: 'fit', v }, pct };
  }
  const b = breadth(t, W, indefinite);
  // fr の列の最小の大きさは auto (§7.2.4)
  if (b.k === 'fr') return { min: { k: 'auto' }, max: b, pct };
  return { min: b as MinFn, max: b as MaxFn, pct };
}

/**
 * gridTrackPlan・gridTracks の覚え: 項目の寄与を渡さない呼び出しの結果は、入力 (並びの文字列・W・gap・auto-fill の回数・indefinite・collapse) だけで
 * 決まるので、覚えて返す (HTML の読み込みは、容器ごとに、同じ並びで何度も呼ぶ。同じ並びの容器も多い)。
 * 列の数は上限 MAX_GRID_REPEAT まであるので、覚える数に上限を置き、古いものから捨てる。返す計画は凍らせて、呼び手が書き換えないようにする
 */
const PLAN_MEMO_MAX = 16;
/** 覚えた計画と、auto-fill の回数 (times)、その計画での W の列の幅 (tracks: gridTracks。求めたときに入れる) */
interface PlanMemoEntry {
  plan: GridTrackPlan | undefined;
  times?: number;
  tracks?: readonly number[];
}
const planMemo = new Map<string, PlanMemoEntry>();

/** 計画の覚えの鍵 (-0 は鍵の文字列で 0 と区別できないので覚えない: undefined)。列の数の上限 (limits.gridTracks) で結果が変わるので、鍵に入れる */
function planKey(v: string, W: number, gap: number, rep: { times?: number } | undefined, indefinite: GridTrackOptions['indefinite'], extra = ''): string | undefined {
  if (Object.is(W, -0) || Object.is(gap, -0)) return undefined;
  return JSON.stringify([v ?? '', W, gap, rep?.times ?? null, indefinite === true ? 'max' : indefinite || '', limits().gridTracks, extra]);
}

/**
 * grid-template-columns を、列の並びと、列ごとの大きさの関数にする (gridTracks の前半)。none・無効な並びは undefined (容器の幅いっぱいの 1 列)。
 * rep は repeat(auto-fill | auto-fit, …) の回数の受け渡し: rep.times が有れば、その回数で展開し、無ければ W から数えた回数を rep.times に入れる
 * (読み込みのときの幅の見積もりで決めた回数を、組むときに、容器の実際の幅で列の幅を決め直すときにも使う: 行に並べた項目の数を変えないため)
 */
export function gridTrackPlan(v: string, W: number, gap: number, _floorOf?: unknown, rep?: { times?: number }, opt?: GridTrackOptions): GridTrackPlan | undefined {
  const ind = !!opt?.indefinite;
  const key = planKey(v, W, gap, rep, opt?.indefinite);
  if (key === undefined) return noteCapped(trackBase(v, W, gap, rep, ind));
  let hit = planMemo.get(key);
  if (hit) {
    // 新しく使ったものを後ろへ (捨てるのは前から)
    planMemo.delete(key);
    planMemo.set(key, hit);
  } else {
    const r: { times?: number } = { times: rep?.times };
    const plan = trackBase(v, W, gap, r, ind);
    if (plan) {
      Object.freeze(plan.toks);
      for (const f of plan.fns) Object.freeze(f);
      Object.freeze(plan.fns);
    }
    hit = { plan: plan && Object.freeze(plan), times: r.times };
    planMemo.set(key, hit);
    if (planMemo.size > PLAN_MEMO_MAX) planMemo.delete(planMemo.keys().next().value!);
  }
  if (rep && hit.times !== undefined) rep.times = hit.times;
  return noteCapped(hit.plan);
}

/** 列の数を上限で切った計画なら、上限に当たったことを知らせる (組版の結果の診断 limit/reached。呼び出しごとに 1 度) */
function noteCapped(plan: GridTrackPlan | undefined): GridTrackPlan | undefined {
  if (plan?.capped) noteLimitReached('gridTracks');
  return plan;
}

/** 列の並びを展開し、語ごとに読む (gridTrackPlan の中身)。none・無効な並びは undefined */
function trackBase(v: string, W: number, gap: number, rep: { times?: number } | undefined, indefinite: boolean): GridTrackPlan | undefined {
  const src = trimCss(v ?? '');
  if (!src || src === 'none') return undefined;
  // 列の並び (CSS Grid 1 §7.2: <track-list>) を、括弧の外の空白で語に分ける。線の名前 ([a b]。<line-names>) は列ではないので飛ばす。
  // repeat(n, a b) は展開する。回数は、中の列の数 × 回数が上限 (limits.gridTracks) に収まる数に切る (巨大な回数で配列・文字列を作らない)。
  // repeat(auto-fill | auto-fit, …) (§7.2.3.2) の回数は、容器の幅に入る最大の数 (1 以上): 列の大きさは、最大の大きさの関数が
  // 決まった長さならそれ、そうでなければ最小の大きさの関数 (minmax(80px, 1fr) は 80px)。どちらも決まらなければ 1 回。
  // 容器の幅が決まらない (indefinite) ときは 1 回 (§7.2.3.2: 決まった大きさ・最大の大きさが無ければ、並びを 1 度だけ繰り返す)
  let capped = false;
  // 無効な列の並び (宣言ごと無効: 初期値 none と同じ 1 列。CSS Grid 1 §7.2。カスケードも、同じ検査で宣言を捨てる: cssText の gridTrackListInvalid)
  if (gridTrackListInvalid(src, (t) => gridTrackLen(t, W) !== undefined)) return undefined;
  const definite = (t: string): number | undefined => {
    const mm = gridMinmaxArgs(t);
    if (mm) {
      const lo = gridTrackLen(mm[0], W);
      const hi = gridTrackLen(mm[1], W);
      // minmax の最大が最小より小さければ、最小 (§7.2.3)
      return hi !== undefined ? Math.max(hi, lo ?? 0) : lo;
    }
    return gridTrackLen(t, W);
  };
  const expandTracks = (list: string[]): string[] =>
    list.flatMap((t) => {
      const m = GRID_REPEAT.exec(t);
      if (!m) return [t];
      const body = expandTracks(gridTrackTokens(m[2]));
      let times: number;
      if (/^auto-(fill|fit)$/i.test(m[1])) {
        const sizes = body.map(definite);
        const one = sizes.every((x) => x !== undefined) ? (sizes as number[]).reduce((a, b) => a + b, 0) + gap * body.length : undefined;
        // (幅は mm と pt を行き来した値なので、丸めの誤差で 1 列少なく数えないように、わずかに余裕を見る)
        // 容器の幅から、ほかの列 (どれも決まった大きさ。上の確かめ) とその間隔を引いた残りに入る回数 (§7.2.3.2)
        const others = list.filter((x) => x !== t).map(definite);
        const used = others.reduce<number>((a, x) => a + (x ?? 0) + gap, 0);
        times = rep?.times ?? (indefinite ? 1 : one !== undefined && one > 0 ? Math.max(1, Math.floor((W - used + gap) / one + 1e-6)) : 1);
        if (rep) rep.times = times;
      } else times = parseInt(m[1], 10) || 1;
      const most = Math.max(1, Math.floor(limits().gridTracks / Math.max(body.length, 1)));
      if (times > most) {
        capped = true;
        times = most;
      }
      return Array.from({ length: times }, () => body).flat();
    });
  const all = expandTracks(gridTrackTokens(src));
  if (all.length > limits().gridTracks) capped = true;
  const toks = all.slice(0, limits().gridTracks);
  // 語ごとの読み取り (正規表現・長さ) は、列の位置 k に依らないので、語の種類ごとに 1 度だけ行う
  // (repeat() を展開した語は、ふつう数種類で、列は上限 MAX_GRID_REPEAT まである。列ごとに読み直すと、その数だけ正規表現を繰り返す)
  const infos = new Map<string, TrackFn>();
  const fns = toks.map((t) => {
    let x = infos.get(t);
    if (!x) infos.set(t, (x = trackFn(t, W, indefinite)));
    return x;
  });
  // とても大きい係数 (1e307fr) と、有限でない係数 (1e400fr は Infinity に読める) は、比を変えずに、最大の係数が 1 になるように縮める
  // (CSS Values 4 §5.1・§10.9: 範囲を超える値は、実装の扱える値に収める。和・積が Infinity・NaN にならないように)。
  // 縮める前の係数の和は 1 以上なので、和が 1 より小さいときの扱い (§11.7.1) は変わらない
  let top = 0;
  for (const f of fns) if (f.max.k === 'fr' && f.max.f > top) top = f.max.f;
  const out = top > 1e6 ? fns.map((f) => (f.max.k === 'fr' ? { ...f, max: { k: 'fr' as const, f: top === Infinity ? (f.max.f === Infinity ? 1 : 0) : f.max.f / top } } : f)) : fns;
  return { toks, fns: out, ...(capped ? { capped: true } : {}) };
}

/** 列の並びに、項目の中身を測る必要のある列があるか (最小・最大の大きさの関数のどちらかが、決まった長さでない列。読み込みが、項目を組版エンジンに渡すか決める) */
export function gridNeedsItems(plan: GridTrackPlan | undefined): boolean {
  return !!plan && plan.fns.some((f) => f.min.k !== 'fixed' || f.max.k !== 'fixed');
}

/** 項目の max-content の寄与が要る列か (§11.5: 最大の大きさが auto・max-content・fit-content() か、最小の大きさが max-content) */
export function gridNeedsMaxContent(plan: GridTrackPlan | undefined): boolean {
  return !!plan && plan.fns.some((f) => f.min.k === 'max-content' || f.max.k === 'auto' || f.max.k === 'max-content' || f.max.k === 'fit');
}

/**
 * grid-template-columns → 列の幅 (pt)。W は容器の内容の幅、gap は列の間隔 (pt)。CSS Grid 1 §11.3 の Track Sizing Algorithm で決める:
 * §11.4 大きさの初期値 → §11.5 中身で決まる列 (項目の寄与。1 列だけの項目、列をまたぐ項目の順) → §11.6 余りで伸ばす → §11.7 fr の列 →
 * §11.8 auto の列を伸ばす。floorOf は前からの呼び方 (列ごとの、中身による最小の大きさ。opt.items が無いとき、1 列だけの項目として数える)、
 * rep は auto-fill・auto-fit の回数の受け渡し (gridTrackPlan)、opt は項目の寄与など (GridTrackOptions)
 */
export function gridTracks(v: string, W: number, gap: number, floorOf?: (k: number) => number, rep?: { times?: number }, opt?: GridTrackOptions): number[] {
  const plan = gridTrackPlan(v, W, gap, undefined, rep, opt);
  if (!plan) return [opt?.indefinite ? 0 : W];
  const plain = !floorOf && !opt?.items && !opt?.minOf;
  const key = plain ? planKey(v, W, gap, rep, opt?.indefinite, JSON.stringify([opt?.collapse ?? null, opt?.stretch ?? true])) : undefined;
  if (key !== undefined) {
    let hit = planMemo.get(`t${key}`);
    if (!hit) {
      hit = { plan, tracks: sizeTracks(plan.fns, W, gap, [], opt) };
      planMemo.set(`t${key}`, hit);
      if (planMemo.size > PLAN_MEMO_MAX) planMemo.delete(planMemo.keys().next().value!);
    }
    // (覚えた列の幅は、呼び手が書き換えても覚えが変わらないように、写しを返す)
    return hit.tracks!.slice();
  }
  let items = opt?.items ?? [];
  if (!opt?.items && (floorOf || opt?.minOf)) {
    // 前からの呼び方: 列ごとの下限を、その列だけを占める項目として数える
    items = plan.fns.flatMap((_f, k): GridItemSizes[] => {
      const auto = floorOf?.(k) ?? 0;
      const min = opt?.minOf?.(k) ?? 0;
      if (!(auto > 0) && !(min > 0)) return [];
      const c = Math.max(auto, min);
      return [{ a: k, b: k + 1, minimum: min, autoMin: auto, minc: c, maxc: c }];
    });
  }
  return sizeTracks(plan.fns, W, gap, items, opt);
}

/**
 * 列の大きさを決める (§11.3〜§11.8)。W は容器の内容の幅 (indefinite なら使わない)、gap は列の間隔。返すのは列ごとの幅
 * (collapse の列は 0)
 */
function sizeTracks(fns: readonly TrackFn[], W: number, gap: number, items0: readonly GridItemSizes[], opt: GridTrackOptions | undefined): number[] {
  const n = fns.length;
  const constraint: 'min' | 'max' | undefined = opt?.indefinite === 'min' ? 'min' : opt?.indefinite ? 'max' : undefined;
  const collapsed = new Set(opt?.collapse ?? []);
  const live = n - [...collapsed].filter((k) => k >= 0 && k < n).length;
  // 間隔は、畳んだ列の分を除いた列の間 (§7.2.3.2: 畳んだ列の両側の間隔は 1 つに畳む)
  const gaps = gap * Math.max(live - 1, 0);
  const base: number[] = new Array(n);
  const limit: number[] = new Array(n);
  const flex = (k: number) => fns[k].max.k === 'fr' && !collapsed.has(k);
  const frOf = (k: number) => (fns[k].max as { f: number }).f;
  const intrinsicMin = (k: number) => fns[k].min.k !== 'fixed';
  const intrinsicMax = (k: number) => fns[k].max.k === 'auto' || fns[k].max.k === 'min-content' || fns[k].max.k === 'max-content' || fns[k].max.k === 'fit';
  // max-content として扱う最大の大きさ (auto・fit-content() も。§11.5 の Note)
  const maxContentMax = (k: number) => fns[k].max.k === 'auto' || fns[k].max.k === 'max-content' || fns[k].max.k === 'fit';
  const fitArg = (k: number) => (fns[k].max.k === 'fit' ? (fns[k].max as { v: number }).v : Infinity);
  // §11.4 大きさの初期値: 最小が決まった長さならそれ、ほかは 0。最大が決まった長さならそれ、ほかは無限。最大は最小より小さくしない
  for (let k = 0; k < n; k++) {
    if (collapsed.has(k)) {
      base[k] = limit[k] = 0;
      continue;
    }
    const f = fns[k];
    base[k] = f.min.k === 'fixed' ? f.min.v : 0;
    limit[k] = f.max.k === 'fixed' ? f.max.v : Infinity;
    if (limit[k] < base[k]) limit[k] = base[k];
  }
  // 項目 (占める列が範囲の中にあるもの)
  const items = items0.filter((it) => it.a >= 0 && it.b <= n && it.b > it.a);
  const spansFlex = (it: GridItemSizes) => {
    for (let k = it.a; k < it.b; k++) if (flex(k)) return true;
    return false;
  };
  const spanGaps = (it: GridItemSizes) => gap * (it.b - it.a - 1);
  // 項目の最小の寄与 (§11.5 の minimum contribution・§6.6): 書いた最小 (minimum) と、中身による最小 (autoMin。占める列に最小が auto の列が
  // あるときだけ。占める列がどれも決まった最大の大きさなら、その和 (と間の間隔) で抑える)。2 つ以上の列を占め、そのどれかが fr の列なら、
  // 中身による最小は使わない (§6.6: 自動の最小の大きさは 0。Chromium と同じ。前は使い、またぐ項目の幅を fr の列の基準の大きさに足して、
  // ほかの auto の列が中身の幅まで伸びなかった)
  const minContribution = (it: GridItemSizes) => {
    let auto = 0;
    if (it.autoMin !== undefined && it.autoMin > 0 && !(it.b - it.a > 1 && spansFlex(it))) {
      let anyAuto = false;
      let allFixed = true;
      let cap = spanGaps(it);
      for (let k = it.a; k < it.b; k++) {
        if (fns[k].min.k === 'auto') anyAuto = true;
        if (fns[k].max.k === 'fixed') cap += (fns[k].max as { v: number }).v;
        else allFixed = false;
      }
      if (anyAuto) auto = allFixed ? Math.min(it.autoMin, cap) : it.autoMin;
    }
    return Math.max(it.minimum, auto);
  };
  // 抑えた min-content・max-content の寄与 (§11.5 の limited contribution): 占める列がどれも決まった最大の大きさ (1 列なら fit-content() の
  // 引数も) なら、その和で抑え、最小の寄与より小さくしない
  const limited = (it: GridItemSizes, v: number) => {
    let cap = spanGaps(it);
    for (let k = it.a; k < it.b; k++) {
      const m = fns[k].max;
      if (m.k === 'fixed') cap += m.v;
      else if (m.k === 'fit' && it.b - it.a === 1) cap += m.v;
      else return Math.max(v, minContribution(it));
    }
    return Math.max(Math.min(v, cap), minContribution(it));
  };
  // §11.5 の 2: 1 列だけを占める項目で、fr でない、中身で決まる列の大きさを決める
  const limCand: number[] = new Array(n).fill(-1);
  for (const it of items) {
    if (it.b - it.a !== 1) continue;
    const k = it.a;
    if (flex(k) || collapsed.has(k)) continue;
    const mf = fns[k].min.k;
    if (mf === 'min-content') base[k] = Math.max(base[k], it.minc);
    else if (mf === 'max-content') base[k] = Math.max(base[k], it.maxc);
    else if (mf === 'auto') base[k] = Math.max(base[k], constraint ? limited(it, it.minc) : minContribution(it));
    const xf = fns[k].max.k;
    if (xf === 'min-content') limCand[k] = Math.max(limCand[k], it.minc);
    else if (xf === 'auto' || xf === 'max-content' || xf === 'fit') limCand[k] = Math.max(limCand[k], it.maxc);
  }
  for (let k = 0; k < n; k++) {
    if (limCand[k] >= 0) limit[k] = fns[k].max.k === 'fit' ? Math.min(limCand[k], fitArg(k)) : limCand[k];
    if (limit[k] < base[k]) limit[k] = base[k];
  }
  // 増やす量を、列に配る (§11.5.1 Distributing Extra Space Across Spanned Tracks)。which: 増やすのが基準の大きさか成長の上限か。
  // affected: 増やす列。contrib: 項目の寄与。beyond: 上限を超えて配る列 (無ければ affected の全部)。byFlex: fr の係数の比で配る
  const infGrow = new Set<number>();
  const distribute = (which: 'base' | 'limit', group: readonly GridItemSizes[], affected: (k: number) => boolean, contrib: (it: GridItemSizes) => number, beyond: (k: number) => boolean, byFlex = false) => {
    const planned = new Map<number, number>();
    const cur = (k: number) => (which === 'base' ? base[k] : Number.isFinite(limit[k]) ? limit[k] : base[k]);
    // 上限まで配るときの、列ごとの上限
    const cap = (k: number) => (which === 'base' ? Math.min(limit[k], fitArg(k)) : Number.isFinite(limit[k]) && !infGrow.has(k) ? limit[k] : fitArg(k));
    for (const it of group) {
      let sum = spanGaps(it);
      for (let k = it.a; k < it.b; k++) sum += cur(k);
      let space = contrib(it) - sum;
      if (!(space > 0)) continue;
      const aff: number[] = [];
      const non: number[] = [];
      for (let k = it.a; k < it.b; k++) if (!collapsed.has(k)) (affected(k) ? aff : non).push(k);
      if (!aff.length) continue;
      const inc = new Map<number, number>();
      if (byFlex) {
        // fr の列だけに、係数の比で配る (係数の和が 1 より小さければ、その割合を比で、残りを等しく)
        let fsum = 0;
        for (const k of aff) fsum += frOf(k);
        for (const k of aff) inc.set(k, fsum >= 1 ? (space * frOf(k)) / fsum : space * frOf(k) + (space * (1 - fsum)) / aff.length);
        space = 0;
      } else {
        space = fill(aff, space, (k) => Math.max(cap(k) - cur(k), 0), inc);
        // 余れば、増やさない列の上限までで受ける (増やす列の上限を超えないように。受けた分は、その列を変えない)
        if (space > 0 && non.length) space = fill(non, space, (k) => Math.max((which === 'base' ? Math.min(limit[k], fitArg(k)) : Number.isFinite(limit[k]) ? limit[k] : fitArg(k)) - cur(k), 0), new Map());
        if (space > 0) {
          const over = aff.filter(beyond);
          const to = over.length ? over : aff;
          for (const k of to) inc.set(k, (inc.get(k) ?? 0) + space / to.length);
        }
      }
      for (const [k, v] of inc) if (v > (planned.get(k) ?? 0)) planned.set(k, v);
    }
    for (const [k, v] of planned) {
      if (which === 'base') base[k] += v;
      else {
        if (!Number.isFinite(limit[k])) {
          limit[k] = base[k] + v;
          infGrow.add(k);
        } else limit[k] += v;
      }
    }
  };
  // §11.5 の 3: 列をまたぐ項目 (fr の列を占めないもの) を、またぐ数の小さい順に
  const spanning = items.filter((it) => it.b - it.a > 1 && !spansFlex(it)).sort((x, y) => x.b - x.a - (y.b - y.a));
  for (let i = 0; i < spanning.length; ) {
    const s = spanning[i].b - spanning[i].a;
    let j = i;
    while (j < spanning.length && spanning[j].b - spanning[j].a === s) j++;
    const group = spanning.slice(i, j);
    i = j;
    // 最小が中身で決まる列の基準の大きさ: 最小の寄与 (大きさを測る組版では、抑えた min-content の寄与)
    distribute('base', group, intrinsicMin, (it) => (constraint ? limited(it, it.minc) : minContribution(it)), intrinsicMax);
    // 最小が min-content・max-content の列: min-content の寄与
    distribute('base', group, (k) => fns[k].min.k === 'min-content' || fns[k].min.k === 'max-content', (it) => it.minc, intrinsicMax);
    // max-content で測るとき、最小が auto・max-content の列: 抑えた max-content の寄与。最小が max-content の列は、いつも max-content の寄与
    if (constraint === 'max') distribute('base', group, (k) => fns[k].min.k === 'auto' || fns[k].min.k === 'max-content', (it) => limited(it, it.maxc), maxContentMax);
    distribute('base', group, (k) => fns[k].min.k === 'max-content', (it) => it.maxc, maxContentMax);
    for (let k = 0; k < n; k++) if (limit[k] < base[k]) limit[k] = base[k];
    // 最大が中身で決まる列の成長の上限: min-content の寄与、最大が max-content の列 (auto・fit-content() も) は max-content の寄与
    distribute('limit', group, intrinsicMax, (it) => it.minc, intrinsicMax);
    distribute('limit', group, maxContentMax, (it) => it.maxc, maxContentMax);
  }
  // §11.5 の 4: fr の列を占める項目 (1 列だけのものも) は、fr の列の基準の大きさだけを、係数の比で増やす。増やすのは、前の段 (§11.5 の 3) と同じく、
  // 最小の大きさの関数が中身で決まる列だけ (最小が決まった長さの minmax(20px, 1fr) の列は増やさない。ほかの列は決まった大きさの関数として扱う)。
  // 前は最小が決まった長さの fr の列も、項目の幅まで広げた (Chromium は §11.7 の fr の大きさで決める)
  const flexItems = items.filter(spansFlex);
  if (flexItems.length) {
    const flexIntrinsicMin = (k: number) => flex(k) && intrinsicMin(k);
    distribute('base', flexItems, flexIntrinsicMin, (it) => (constraint ? limited(it, it.minc) : minContribution(it)), flexIntrinsicMin, true);
    const flexMaxContentMin = (k: number) => flex(k) && (fns[k].min.k === 'auto' || fns[k].min.k === 'max-content');
    if (constraint === 'max') distribute('base', flexItems, flexMaxContentMin, (it) => limited(it, it.maxc), flexMaxContentMin, true);
  }
  // §11.5 の 5: 無限のままの成長の上限は、基準の大きさ
  for (let k = 0; k < n; k++) if (!Number.isFinite(limit[k]) || limit[k] < base[k]) limit[k] = base[k];
  const sum = () => {
    let s = 0;
    for (let k = 0; k < n; k++) s += base[k];
    return s;
  };
  // §11.6 余りで伸ばす: 余りを、どの列にも等しく配り、成長の上限で止める (max-content では余りが無限で、どの列も上限まで。min-content では 0)
  if (constraint === 'max') for (let k = 0; k < n; k++) base[k] = limit[k];
  else if (!constraint) {
    const free = W - gaps - sum();
    if (free > 0) {
      const inc = new Map<number, number>();
      const all: number[] = [];
      for (let k = 0; k < n; k++) if (!collapsed.has(k)) all.push(k);
      fill(all, free, (k) => limit[k] - base[k], inc);
      for (const [k, v] of inc) base[k] += v;
    }
  }
  // §11.7 fr の列を伸ばす
  const flexTracks: number[] = [];
  for (let k = 0; k < n; k++) if (flex(k)) flexTracks.push(k);
  if (flexTracks.length && constraint !== 'min') {
    let f = 0;
    if (!constraint) {
      if (W - gaps - sum() > 0) f = frSize(flexTracks, W - gaps - (sum() - flexTracks.reduce((a, k) => a + base[k], 0)), base, frOf);
    } else {
      // 容器の幅が決まらない (max-content): fr の列の基準の大きさ ÷ 係数 (係数が 1 以下なら基準の大きさ) と、fr の列を占める項目の
      // max-content の寄与から求めた fr の 1 つ分の、最大
      for (const k of flexTracks) f = Math.max(f, frOf(k) > 1 ? base[k] / frOf(k) : base[k]);
      for (const it of flexItems) {
        const fl: number[] = [];
        let other = spanGaps(it);
        for (let k = it.a; k < it.b; k++) (flex(k) ? fl.push(k) : (other += base[k]));
        f = Math.max(f, frSize(fl, it.maxc - other, base, frOf));
      }
    }
    for (const k of flexTracks) if (f * frOf(k) > base[k]) base[k] = f * frOf(k);
  }
  // §11.8 auto の列を伸ばす: 余った幅を、最大の大きさが auto の列に等しく配る
  if (!constraint && opt?.stretch !== false) {
    const free = W - gaps - sum();
    const autos: number[] = [];
    for (let k = 0; k < n; k++) if (!collapsed.has(k) && fns[k].max.k === 'auto') autos.push(k);
    if (free > 0 && autos.length) for (const k of autos) base[k] += free / autos.length;
  }
  return base;
}

/**
 * space を列 tracks に等しく配る (列ごとの余地 room(k) で止め、止まった列の分を残りの列に配り直す)。配った量を inc に足し、配りきれなかった量を返す。
 * 余地の小さい順に並べて、1 度で決める (手間は、列の数 × その対数)
 */
function fill(tracks: readonly number[], space: number, room: (k: number) => number, inc: Map<number, number>): number {
  if (!(space > 0) || !tracks.length) return space;
  const rs = tracks.map((k) => ({ k, r: Math.max(room(k) - (inc.get(k) ?? 0), 0) })).sort((x, y) => x.r - y.r);
  let left = space;
  for (let i = 0; i < rs.length; i++) {
    const share = left / (rs.length - i);
    const give = Math.min(share, rs[i].r);
    if (give > 0) inc.set(rs[i].k, (inc.get(rs[i].k) ?? 0) + give);
    left -= give;
  }
  return left > 1e-9 ? left : 0;
}

/**
 * fr の 1 つ分 (§11.7.1 Find the Size of an fr): space (fr の列のほかの列の大きさを引いた残り) を、fr の列の係数の和 (1 より小さければ 1) で割る。
 * その幅 × 係数が基準の大きさより小さい列は、fr でない列として除き、やり直す。基準の大きさ ÷ 係数の大きい列から除く (手間は列の数 × その対数)
 */
function frSize(tracks: readonly number[], space: number, base: readonly number[], frOf: (k: number) => number): number {
  if (!tracks.length) return 0;
  // 係数 0 の列は、比で幅を取らない (基準の大きさのまま。余りから引く)
  let left = space;
  const act: number[] = [];
  for (const k of tracks) {
    if (frOf(k) > 0) act.push(k);
    else left -= base[k];
  }
  if (!act.length) return 0;
  // 基準の大きさ ÷ 係数 の大きい順 (係数のとても小さい列の比は Infinity に溢れうるが、順は保つ)
  act.sort((x, y) => base[y] / frOf(y) - base[x] / frOf(x) || 0);
  let fsum = 0;
  for (const k of act) fsum += frOf(k);
  let i = 0;
  for (;;) {
    const hyp = Math.max(left, 0) / Math.max(fsum, 1);
    if (i < act.length && hyp * frOf(act[i]) < base[act[i]]) {
      left -= base[act[i]];
      fsum -= frOf(act[i]);
      i++;
      continue;
    }
    return hyp;
  }
}
