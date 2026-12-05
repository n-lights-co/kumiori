/**
 * cssText — CSS の値の文字列を扱う共通の補助関数。
 *
 *  - 区切り: 括弧・文字列の外の区切り文字で分ける (splitTop)、括弧の外の空白で分ける (splitWords)
 *  - 長さ: 絶対の長さの単位の表 (px と pt)、計算値の長さ (px) → pt (cssLen)
 *  - 色: CSS の色 (名前・#rgb・rgb()・hsl()、cssColorFunctions の hwb()・lab()・color()・color-mix() など) → RGBA (parseColor)、
 *    計算値の rgb() → Kumiori の色 #rrggbb (cssColor・cssColorAlpha)
 *
 * cssCascade・htmlPaged・htmlImport・cssGradient・cssSelector が使う (それぞれが持っていた同じ役割の関数を寄せたもの)
 */
import { NAMED_COLORS } from './color';
import { hasNoneComponent, isColorFunction, needsColorFunction, parseColorFunction } from './cssColorFunctions';
import { trimCss, trimCssEnd, trimCssStart } from './whitespace';

// ───────────────────────── 区切り ─────────────────────────

/** 文字列 (i は引用符の位置) の終わりの次の位置。逃がし (\) の次の字は読み飛ばす */
export function skipString(s: string, i: number): number {
  const q = s[i];
  let k = i + 1;
  // 逃がしていない改行で文字列は終わる (CSS Syntax 3 §4.3.5: bad-string。残りのスタイルシートを飲み込まない)
  // 「\」の後ろの CRLF は 1 つの改行 (§3.3 の前処理で LF になる) なので、まとめて飛ばす (§4.3.5: 「\」と改行は文字列を続ける)
  while (k < s.length && s[k] !== q && s[k] !== '\n') k += s[k] === '\\' ? (s[k + 1] === '\r' && s[k + 2] === '\n' ? 3 : 2) : 1;
  return s[k] === '\n' ? k : k + 1;
}

export interface SplitTopOptions {
  /** 空の片 (区切りが続くところ) も残す (引数の位置が意味を持つ並び) */
  keepEmpty?: boolean;
  /** [ ] の中でも分けない (セレクタの属性の条件) */
  brackets?: boolean;
}

/**
 * 区切り文字 sep で分ける (括弧・文字列の中では分けない)。片は前後の空白を除き、空の片は捨てる (keepEmpty で残す)。
 * sep が ' ' なら、続く空白をまとめて 1 つの区切りにする
 */
export function splitTop(s: string, sep: string, opts: SplitTopOptions = {}): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  const push = () => {
    const t = trimCss(cur);
    if (t || opts.keepEmpty) out.push(t);
    cur = '';
  };
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (c === '"' || c === "'") {
      const j = skipString(s, k);
      cur += s.slice(k, j);
      k = j - 1;
    } else if (c === '(' || (opts.brackets && c === '[')) (depth++, (cur += c));
    else if (c === ')' || (opts.brackets && c === ']')) (depth--, (cur += c));
    else if (depth <= 0 && (sep === ' ' ? /[\t\n\f\r ]/.test(c) : c === sep)) {
      // 空白の区切りは、続く空白をまとめる (空の片を作らない)
      if (sep !== ' ' || trimCss(cur) || opts.keepEmpty) push();
    } else cur += c;
  }
  push();
  return out;
}

/**
 * 値の末尾の !important を除き、前後の空白を除く。between が真なら「!」と「important」の間の空白も認める (CSS Syntax 3 §5.4.4 の読み方)。
 * value.replace(/\s*!\s*important\s*$/i, '').trim() と同じ結果。その正規表現は、空白の並びのどの位置からも照合を始めるので、
 * 空白の長い並びを含む値 (color: red + 空白 10 万個 + x) で、並びの長さの 2 乗の時間がかかった。末尾の空白を先に除いてから、「!」の位置だけで調べる
 */
export function stripImportant(value: string, between = true): string {
  const t = trimCssEnd(value);
  const m = (between ? /![\t\n\f\r ]*important$/i : /!important$/i).exec(t);
  return trimCss(m ? t.slice(0, m.index) : t);
}

/**
 * 値の中の url(…) を、f の返す字に置き換える。f の引数は url() の中身 (引用符を外し、前後の空白を除いたもの)。
 * value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/g, …) と同じ結果。その正規表現は、後ろに「)」の無い「url(」が並ぶ値
 * (url( を 5 万個。600KB) で、「url(」ごとに末尾まで探すので、長さの 2 乗の時間がかかった。「)」は最後のものより後ろには無いので、
 * そこまでだけを調べる (後ろの「url(」は、元の正規表現でも合わない)。引用符の無い中身は、最初の「)」までを取ってから空白を除く
 */
export function replaceUrls(value: string, f: (url: string, whole: string) => string, ignoreCase = false): string {
  const last = value.lastIndexOf(')');
  if (last < 0) return value;
  const re = ignoreCase ? /url\([\t\n\f\r ]*(?:"([^"]*)"[\t\n\f\r ]*\)|'([^']*)'[\t\n\f\r ]*\)|([^)]*)\))/gi : /url\([\t\n\f\r ]*(?:"([^"]*)"[\t\n\f\r ]*\)|'([^']*)'[\t\n\f\r ]*\)|([^)]*)\))/g;
  return value.slice(0, last + 1).replace(re, (m, a?: string, b?: string, c?: string) => f(trimCss(a ?? b ?? c ?? ''), m)) + value.slice(last + 1);
}

/** 値の中の url(…) の中身 (引用符を外し、前後の空白を除いたもの) を、現れた順に並べる (replaceUrls と同じ読み方。url は大文字でもよい) */
export function urlsIn(value: string): string[] {
  const out: string[] = [];
  replaceUrls(value, (u) => (out.push(u), ''), true);
  return out;
}

/**
 * 値を、括弧・文字列の外の空白で語に分ける (url(a b)・入れ子の括弧 calc(1mm + (2mm * 2)) の中では分けない。括弧の深さを数える)。
 * 空の値は、空の語 1 つを返す
 */
export const splitWords = (v: string): string[] => {
  const out = splitTop(v, ' ');
  return out.length ? out : [''];
};

// ───────────────────────── 長さ ─────────────────────────

/** 絶対の長さの単位 → px (CSS Values 4 §6.2。q は 1/4 mm) */
export const UNIT_PX: Record<string, number> = { px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 25.4 / 4 };

/** 絶対の長さの単位 → pt (Kumiori の長さ) */
export const UNIT_PT: Record<string, number> = { px: 0.75, pt: 1, pc: 12, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, q: 72 / 25.4 / 4 };

/** cssLen が返す長さの絶対値の上限 (pt)。範囲を超える値 (1e400px は Infinity に読める) は、実装の扱える範囲に収める (CSS Values 4 §10.9・§5.1) */
const MAX_LEN_PT = 1e7;

/**
 * 計算値の長さ (px。pt・mm・cm・in・pc・q も読む。単位の無い数は px) → pt。読めなければ undefined。
 * 数は CSS の数の書き方 (CSS Syntax 3 §4.3.12: 符号の + -、小数、指数 e±n)。とても大きい値は ±MAX_LEN_PT に収める
 */
export function cssLen(v: string | undefined): number | undefined {
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(px|pt|mm|cm|in|pc|q)?$/i.exec(trimCss(v ?? ''));
  if (!m) return undefined;
  const x = parseFloat(m[1]) * UNIT_PT[(m[2] ?? 'px').toLowerCase()];
  return Number.isNaN(x) ? undefined : Math.max(-MAX_LEN_PT, Math.min(x, MAX_LEN_PT));
}

// ───────────────────────── 色 ─────────────────────────

/** システムの色 (Chrome の既定の値)。古いシステムの色は、Color 4 の付録 A (Deprecated CSS System Colors) の写し先の色 (ThreeDFace → ButtonFace、Window → Canvas、WindowText → CanvasText) */
// 色の名前 (入力の値) で引くので、原型を持たない表にする
const SYSTEM_COLORS = { __proto__: null, canvas: 'ffffff', canvastext: '000000', linktext: '0000ee', visitedtext: '551a8b', buttonface: 'efefef', buttontext: '000000', buttonborder: '767676', field: 'ffffff', fieldtext: '000000', graytext: '808080', highlight: 'b5d5ff', highlighttext: '000000', threedface: 'efefef', windowtext: '000000', window: 'ffffff' } as unknown as Record<string, string>;

export type RGBA = [number, number, number, number];

/**
 * CSS の色 (名前・システムの色・#rgb(a)・#rrggbb(aa)・rgb()・rgba()・hsl()・hsla() と、Color 4 の hwb()・lab()・lch()・oklab()・oklch()・color()、
 * Color 5 の color-mix()) を読む (currentcolor は undefined ではなく 'current')。
 * Color 4・5 の関数は、sRGB の色域に収めた 8 ビットの sRGB にする (cssColorFunctions)。current は、color-mix() の中の currentcolor の色
 * (無ければ color の初期値の黒)
 */
export function parseColor(v: string, current?: RGBA): RGBA | 'current' | undefined {
  const s = trimCss(v).toLowerCase();
  if (s === 'currentcolor') return 'current';
  if (s === 'transparent') return [0, 0, 0, 0];
  const hexName = Object.hasOwn(NAMED_COLORS, s) ? NAMED_COLORS[s].slice(1) : SYSTEM_COLORS[s];
  const hex = hexName ?? (/^#([0-9a-f]{3,8})$/.exec(s)?.[1] ?? '');
  if (hex && [3, 4, 6, 8].includes(hex.length)) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex;
    const n = [0, 2, 4, 6].map((k) => parseInt(full.slice(k, k + 2) || 'ff', 16));
    return [n[0], n[1], n[2], n[3] / 255];
  }
  // light-dark(<color>, <color>) (CSS Color 5 §7): 要素の色の組 (color-scheme) が light なら前の色、dark なら後ろの色。
  // ここでは light の色にする (印刷の利用者の好みは light。dark の要素の値は、カスケードが resolveLightDark で先に選ぶ)。
  // 2 つとも色として読めなければ、色として読めない
  const ld = lightDarkArgs(s);
  if (ld) {
    const [l, d] = ld.map((x) => parseColor(x, current));
    return l === undefined || d === undefined ? undefined : l;
  }
  // none の成分 (Color 4 §4.4。新しい構文だけ) を書いた rgb()・hsl() は、Color 4 の関数と同じに読む (欠けた成分は 0)
  // 相対色 (Color 5 §4) と、成分に数学の関数 (calc() など) を書いた rgb()・hsl() も同じ
  if (hasNoneComponent(s) || needsColorFunction(s)) return parseColorFunction(s, (x) => parseColor(x), current ?? [0, 0, 0, 1]);
  // 括弧の中の前の空白は、下の split で落とす (\s* と [^)]* を並べると、閉じ括弧の無い長い空白で時間が 2 乗に伸びる)
  const m = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(s);
  if (!m) return isColorFunction(s) ? parseColorFunction(s, (x) => parseColor(x), current ?? [0, 0, 0, 1]) : undefined;
  const parts = m[2].split(/[\t\n\f\r ,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return undefined;
  // 成分は数か百分率 (Color 4 §5.1・§7)。数として読めない成分 (rgb(1, 2, 3, foo) など) があれば、色として読めない
  const NUM = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/;
  if (!parts.slice(1).every((p) => NUM.test(p))) return undefined;
  // alpha は、範囲 [0, 1] の外でも不正ではなく、範囲に丸める (Color 4 §4.2)
  const alpha = Math.min(1, Math.max(0, parts[3] === undefined ? 1 : parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])));
  if (m[1].startsWith('rgb')) {
    if (!NUM.test(parts[0])) return undefined;
    const ch = parts.slice(0, 3).map((p) => (p.endsWith('%') ? (parseFloat(p) * 255) / 100 : parseFloat(p)));
    return [...ch.map((x) => Math.round(Math.min(255, Math.max(0, x)))), alpha] as RGBA;
  }
  // 色相の単位 (CSS Values 4 §7.1 の <angle>): deg (既定)・grad・rad・turn
  const hm = /^(-?[\d.]+(?:e[-+]?\d+)?)(deg|grad|rad|turn)?$/i.exec(parts[0]);
  if (!hm) return undefined;
  const hv = parseFloat(hm[1]) * ({ deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 }[(hm[2] ?? 'deg').toLowerCase() as 'deg'] ?? 1);
  if (!Number.isFinite(hv)) return undefined;
  const h = ((hv % 360) + 360) % 360;
  // 彩度は 0% より小さければ 0% に丸める (Color 4 §7)。範囲の外の彩度・明度で sRGB の範囲を出た成分は、0〜255 に丸める
  // (計算値は 8 ビットの rgb()。Color 4 §16.2)
  const sat = Math.max(0, parseFloat(parts[1]) / 100);
  const l = parseFloat(parts[2]) / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)].map((x) => Math.round(Math.min(255, Math.max(0, x * 255)))).concat(alpha) as RGBA;
}

/** light-dark(a, b) の 2 つの引数 (括弧の外のカンマで分ける)。light-dark() でなければ undefined。s は小文字で前後の空白の無い値 */
function lightDarkArgs(s: string): [string, string] | undefined {
  if (!s.startsWith('light-dark(') || !s.endsWith(')')) return undefined;
  const args = splitTop(s.slice(11, -1), ',').map((x) => trimCss(x));
  return args.length === 2 && args.every(Boolean) ? (args as [string, string]) : undefined;
}

/**
 * 値の中の light-dark(<color>, <color>) (CSS Color 5 §7) を、要素の色の組 (dark が偽なら light) の側の色に置き換える。
 * 入れ子の light-dark() も、内側まで置き換える。引数の数が違うものは、そのまま残す (色として読めない値になる)
 */
export function resolveLightDark(v: string, dark: boolean): string {
  const re = /light-dark\(/gi;
  let out = '';
  let pos = 0;
  for (let m = re.exec(v); m; m = re.exec(v)) {
    // 名前の一部 (my-light-dark( など) は関数ではない
    if (m.index > 0 && /[-\w]/.test(v[m.index - 1])) continue;
    let depth = 0;
    let end = -1;
    for (let i = m.index + 10; i < v.length; i++) {
      const ch = v[i];
      if (ch === '"' || ch === "'") i = skipString(v, i) - 1;
      else if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end < 0) break;
    const args = splitTop(v.slice(m.index + 11, end), ',').map((x) => trimCss(x));
    if (args.length !== 2) continue;
    out += v.slice(pos, m.index) + resolveLightDark(args[dark ? 1 : 0], dark);
    pos = end + 1;
    re.lastIndex = pos;
  }
  return out + v.slice(pos);
}

/** RGBA → ブラウザの計算値の形 (rgb(r, g, b)、半透明なら rgba(r, g, b, a)) */
export const fmtColor = (c: RGBA) => (c[3] >= 1 ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${+c[3].toFixed(3)})`);

/** 計算値の rgb(r, g, b) / rgba(r, g, b, a) (a は数か %) を読む。alpha が無ければ 1。読めなければ undefined */
export function parseRgbFn(v: string): { r: number; g: number; b: number; a: number } | undefined {
  const m = /^rgba?\([\t\n\f\r ]*([\d.]+)[\t\n\f\r ,]+([\d.]+)[\t\n\f\r ,]+([\d.]+)(?:[\t\n\f\r ,/]+([\d.]+%?))?[\t\n\f\r ]*\)$/i.exec(trimCss(v));
  if (!m) return undefined;
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return { r: parseFloat(m[1]), g: parseFloat(m[2]), b: parseFloat(m[3]), a };
}

/** 0〜255 の値 → 2 桁の 16 進 */
export const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, '0');

/** 色の成分 (0〜255) → #rrggbb */
export const rgbHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** 計算値の rgb(a) / #rgb → Kumiori の色 #rrggbb。半透明は白い紙の上に重ねた色にする (Kumiori の色は不透明)。透明なら undefined */
export function cssColor(v: string): string | undefined {
  const s = trimCss(v);
  const c = parseRgbFn(s);
  if (c) {
    if (c.a === 0) return undefined;
    return rgbHex(255 - c.a * (255 - c.r), 255 - c.a * (255 - c.g), 255 - c.a * (255 - c.b));
  }
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) return `#${[...s.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  // 計算値を通らない値 (ページの文脈の宣言など) の、Color 4・5 の色の関数は、ここで sRGB にする
  if (isColorFunction(s.toLowerCase()) || needsColorFunction(s.toLowerCase())) {
    const fc = parseColor(s);
    if (Array.isArray(fc)) return cssColor(fmtColor(fc));
  }
  if (s === 'transparent' || s === '') return undefined;
  return s;
}

/** 計算値の rgb(a) → #rrggbb、半透明なら #rrggbbaa (箱の背景。描くときに下の色と重ねる)。透明なら undefined */
export function cssColorAlpha(v: string): string | undefined {
  const c = parseRgbFn(v);
  if (!c || c.a >= 1) return cssColor(v);
  if (c.a <= 0) return undefined;
  return `${rgbHex(c.r, c.g, c.b)}${hex2(c.a * 255)}`;
}

/** grid-template-columns の列の並び (CSS Grid 1 §7.2: <track-list>) を、括弧の外の空白で語に分ける。線の名前 ([a b]。<line-names>) は列ではないので飛ばす */
export const gridTrackTokens = (s: string): string[] => splitTop(s, ' ', { brackets: true }).filter((t) => t && !t.startsWith('['));

/**
 * repeat(回数, 列の並び) (CSS Grid 1 §7.2.3)。exec の結果の [1] は回数 (前後の空白を除く)、[2] は列の並び (前の空白を除く)。
 * 正規表現 (/^repeat\(\s*([^,]+?)\s*,\s*([\s\S]*)\)$/i と同じ結果) にせず、前から 1 度読む: 空白を読む所が続く正規表現は、
 * カンマの無い・閉じない repeat( と長い空白で、入力の長さの 2 乗以上の手間になる
 */
export const GRID_REPEAT = {
  exec(t: string): [string, string, string] | null {
    if (!/^repeat\(/i.test(t) || !t.endsWith(')')) return null;
    const inner = t.slice(7, -1);
    const comma = inner.indexOf(',');
    if (comma <= 0) return null;
    const count = inner.slice(0, comma);
    return [t, trimCss(count) || count.slice(-1), trimCssStart(inner.slice(comma + 1))];
  },
  test(t: string): boolean {
    return this.exec(t) !== null;
  },
};

/** minmax(最小, 最大) の 2 つの引数 (CSS Grid 1 §7.2.3)。括弧の外のカンマで分ける (minmax(min(100%, 200px), 1fr) の min() の中のカンマで切らない) */
export function gridMinmaxArgs(t: string): [string, string] | undefined {
  const m = /^minmax\(([\s\S]*)\)$/i.exec(t);
  const args = m ? splitTop(m[1], ',') : [];
  return args.length === 2 ? [trimCss(args[0]), trimCss(args[1])] : undefined;
}

/**
 * grid-template-columns の列の並びが無効か (宣言ごと無効。CSS Grid 1 §7.2)。isLength は、語が長さ・百分率 (calc() などを含む) か。
 * カスケード (読めない宣言を捨てて、前の宣言を使う: CSS 2.1 §4.2) と、列の幅を決める gridTrackPlan (無効なら none と同じ 1 列) が使う:
 *  - 負の大きさ (<track-breadth> の長さ・百分率は 0 以上。§7.2.1。数学の関数の中の数は見ない)
 *  - repeat() の中の repeat() (§7.2.3.1: repeat() は入れ子にできない)
 *  - 最小の大きさが fr の minmax() (§7.2.3: minmax() の最小の大きさは <inflexible-breadth> で、<flex> は書けない)
 *  - auto-fill・auto-fit の repeat() (<auto-repeat>) が 2 つ以上か、それと一緒に、決まった大きさでない列 (fr・auto・中身で決まる列) を書いたもの
 *    (§7.2.3.2: <auto-track-list> の列と <auto-repeat> の中の列は <fixed-size> だけ)
 */
export function gridTrackListInvalid(src: string, isLength: (t: string) => boolean): boolean {
  const top = gridTrackTokens(src);
  const inner = (t: string) => {
    const m = GRID_REPEAT.exec(t);
    return m ? gridTrackTokens(m[2]) : [t];
  };
  const all = top.flatMap(inner);
  // 負の数は、列の大きさそのもの (語か、minmax() の引数) が負の数のときだけ。数学の関数 (min()・max()・calc() など) の中の負の数は、
  // 式の値が負でなければ有効で、負なら 0 以上に抑える (CSS Values 4 §10.12: 範囲の外の計算値は抑える) ので、宣言を無効にしない。
  // 値が 0 の数 (-0・-0px・-0%・-0fr) は、負でない (CSS Values 4 §5.1: 0 以上の範囲に入る)
  const negative = all.some((t) => (gridMinmaxArgs(t) ?? [t]).some((b) => /^-/.test(b) && parseFloat(b) !== 0));
  const nested = top.some((t) => GRID_REPEAT.test(t) && inner(t).some((x) => /^repeat\(/i.test(x)));
  const flexMin = all.some((t) => /fr$/i.test(gridMinmaxArgs(t)?.[0] ?? ''));
  const autoReps = top.filter((t) => /^auto-(fill|fit)$/i.test(GRID_REPEAT.exec(t)?.[1] ?? ''));
  const fixedBreadth = (t: string) => !/fr$/i.test(t) && isLength(t);
  const fixedSize = (t: string) => {
    const mm = gridMinmaxArgs(t);
    return mm ? fixedBreadth(mm[0]) || (fixedBreadth(mm[1]) && !/fr$/i.test(mm[0])) : fixedBreadth(t);
  };
  // 語ごとの文法 (§7.2.1 の <track-size>: <track-breadth> | minmax(<inflexible-breadth>, <track-breadth>) | fit-content(<length-percentage [0,∞]>))。
  // 知らない語 (masonry・1fr foo の foo)・負の fit-content() は無効。repeat() の回数は、1 以上の整数・auto-fill・auto-fit
  // (数学の関数は、計算値の時点で整数にする: カスケードの gridRepeatCounts)。読めない repeat( (カンマの無いもの) も無効
  const badToken = all.some((t) => !gridTrackSizeOk(t, isLength));
  const badRepeat = top.some((t) => {
    if (!/^repeat\(/i.test(t)) return false;
    const m = GRID_REPEAT.exec(t);
    if (!m) return true;
    const n = m[1];
    if (/^auto-(fill|fit)$/i.test(n)) return !gridTrackTokens(m[2]).length;
    if (/^(calc|min|max|clamp|round|mod|rem|abs|sign)\(/i.test(n)) return !gridTrackTokens(m[2]).length;
    return !/^\+?\d+$/.test(n) || !(parseInt(n, 10) >= 1) || !gridTrackTokens(m[2]).length;
  });
  const badNames = splitTop(src, ' ', { brackets: true }).some((t) => t.startsWith('[') && !/^\[[^\[\]]*\]$/.test(t));
  return negative || nested || flexMin || badToken || badRepeat || badNames || autoReps.length > 1 || (autoReps.length === 1 && !all.every(fixedSize));
}

/** 1 つの列 (行) の大きさ (CSS Grid 1 §7.2.1 の <track-size>) として読めるか。isLength は、語が長さ・百分率か */
export function gridTrackSizeOk(t: string, isLength: (t: string) => boolean): boolean {
  const breadth = (x: string, flex: boolean) => /^(auto|min-content|max-content)$/i.test(x) || (flex && /^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?fr$/i.test(x) && !(parseFloat(x) < 0)) || (!/fr$/i.test(x) && isLength(x));
  const mm = gridMinmaxArgs(t);
  if (mm) return breadth(mm[0], false) && breadth(mm[1], true);
  if (/^minmax\(/i.test(t)) return false;
  const fc = /^fit-content\(([\s\S]*)\)$/i.exec(t);
  if (fc) return isLength(trimCss(fc[1])) && !(/^-/.test(trimCss(fc[1])) && parseFloat(trimCss(fc[1])) !== 0);
  return breadth(t, true);
}
