/**
 * htmlPaged — CSS のうち、ブラウザが確定させない「ページの組版」の指定を、CSS の文字列から自前で読む。
 *
 *  - @page 規則 (名前・:first / :left / :right / :blank、size・margin・bleed・marks、余白の箱 @top-center など)
 *  - 一般の規則のうち、ブラウザが知らない値を持つ宣言 (string-set、position: running()、float: footnote、page、
 *    content の target-counter() / leader() / string() / element() / counter(page))。要素への当てはめは htmlImport で行う
 *  - content の値の字句解析
 */

import { cssNestLimit, limits, noteLimitReached } from './limits';
import { MAX_BACKTRACK_COMPOUNDS, parseNth, parseSelectorList, type NamespaceMap } from './cssSelector';
import { spotColor } from './color';
import { hex2, parseColor as parseCssColor, rgbHex, skipString, splitTop, splitWords, stripImportant, UNIT_PX, urlsIn } from './cssText';
import type { FontPaletteRule } from './colorGlyph';
import { MAX_COUNTER_LENGTH, parseCounterStyleRule, type CounterStyleRule } from './counterStyle';
import { FONT_WIDTH_KEYWORDS, parseVariationSettings } from './fontVariation';
import type { AhFlags } from './cssCascade';
import { msg } from './messages';
import { currentCall } from './callContext';
import { trimCss } from './whitespace';

/** 特色の名前 → 濃度 100% の代わりの CMYK (0〜1)。PANTONE などの値は Kumiori は持たず、使う人が渡す */
export type SpotColors = Record<string, [number, number, number, number]>;

/** コメントを除く (文字列の中の / * は残す) */
function stripComments(css: string): string {
  let out = '';
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '"' || c === "'") {
      const j = skipString(css, i);
      out += css.slice(i, j);
      i = j - 1;
    } else if (c === '/' && css[i + 1] === '*') {
      const e = css.indexOf('*/', i + 2);
      i = e < 0 ? css.length : e + 1;
    } else out += c;
  }
  return out;
}

/** '{' の次の位置 start から、対応する '}' の位置 (無ければ末尾) */
function matchBrace(s: string, start: number): number {
  let depth = 1;
  for (let k = start; k < s.length; k++) {
    const c = s[k];
    if (c === '"' || c === "'") k = skipString(s, k) - 1;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return k;
  }
  return s.length;
}

/** 宣言の並びを [名前, 値] にする (文字列・括弧の中の ; では分けない。!important は除く) */
export function splitDecls(body: string): Decl[] {
  const out: Decl[] = [];
  let cur = '';
  let paren = 0;
  const push = () => {
    const i = cur.indexOf(':');
    if (i > 0) {
      // カスタム プロパティ (--*) の名前は大文字・小文字を区別する (CSS Variables 1 §2)
      const n0 = trimCss(cur.slice(0, i));
      const name = n0.startsWith('--') ? n0 : n0.toLowerCase();
      const raw = cur.slice(i + 1);
      const important = /![\t\n\f\r ]*important[\t\n\f\r ]*$/i.test(raw);
      const value = trimCss(raw.replace(/![\t\n\f\r ]*important[\t\n\f\r ]*$/i, ''));
      // 宣言は書いた順のまま残す。同じ性質の宣言の勝ち負けは、カスケードが決める (後の宣言が勝つ。CSS Cascade 4 §6.1)。
      // 読めない値 (互換の指定の無いときの rgb-icc()・cmyk()) の宣言は、読む側が捨てる (CSS 2.1 §4.2。前の宣言が残る)
      out.push(important ? [name, value, true] : [name, value]);
    }
    cur = '';
  };
  for (let k = 0; k < body.length; k++) {
    const c = body[k];
    if (c === '"' || c === "'") {
      const j = skipString(body, k);
      cur += body.slice(k, j);
      k = j - 1;
    } else if (c === '(') (paren++, (cur += c));
    else if (c === ')') (paren--, (cur += c));
    else if (c === ';' && paren <= 0) push();
    else cur += c;
  }
  push();
  return out;
}

export interface PageRule {
  /** 名前付きページの名前 (無ければ全ページ) */
  name?: string;
  /** first・left・right・blank と、:nth() (nthKey の形の文字列。CSS GCPM 3 §3.1) */
  pseudos: string[];
  decls: Record<string, string>;
  /** 余白の箱 (top-center など) ごとの宣言 */
  boxes: Record<string, Record<string, string>>;
}

/** @font-face の 1 つ (src は url() の中身を並べたもの) */
export interface FontFaceRule {
  family: string;
  /** 登録する太さ (font-weight の記述子が 1 つの値ならその値。範囲は 400 を含めば 400、含まなければ下の端。無ければ 400) */
  weight: number;
  /** font-style の記述子が italic か oblique (0deg を含まない角度の範囲も)。斜体・斜めの書体の face (font-style の指定で選ばれる。CSS Fonts 4 §5.2) */
  italic: boolean;
  /** italic のうち、記述子が oblique のもの (斜めの書体の face。§5.2: @font-face の中では、italic と oblique を記述子の値で分ける) */
  oblique?: boolean;
  /** font-style の記述子が無い (auto) face */
  styleAuto?: boolean;
  srcs: string[];
  /** font-weight の記述子の範囲 (1 つの値は、両端が同じ範囲。CSS Fonts 4 §4.4)。記述子が無い (auto) ときは undefined */
  weightRange?: [number, number];
  /** font-width (font-stretch) の記述子の範囲 (百分率)。記述子が無い (auto) ときは undefined */
  widthRange?: [number, number];
  /**
   * font-style の記述子が oblique <角度>{1,2} で、範囲に 0deg を含むときの、角度の範囲 (度。時計回りが正)。
   * 立体から傾けられる可変フォント (slnt の軸) の face で、italic は偽になる (立体の書体として読み込む)
   */
  obliqueRange?: [number, number];
  /** font-variation-settings の記述子 (§4.6。札 → 値) */
  variationSettings?: Record<string, number>;
  /** font-named-instance の記述子 (§4.7。auto は undefined) */
  namedInstance?: string;
  /** unicode-range の範囲 (字の番号の [下, 上])。無ければすべての字 */
  ranges?: Array<[number, number]>;
  /**
   * 書体の上の高さ・下の深さ・行間を置き換える値 (ascent-override・descent-override・line-gap-override。CSS Fonts 4 §4.11。
   * 字の大きさに対する割合。normal の記述子は書かない)
   */
  metricsOverride?: { ascent?: number; descent?: number; lineGap?: number };
}

/**
 * @font-feature-values の規則 (CSS Fonts 4 §6.9): 書体のファミリーの名前 (小文字) の並びと、別の字形の種類 (stylistic・historical-forms・styleset・
 * character-variant・swash・ornaments・annotation) ごとの、名前 → 値の並び
 */
export interface FontFeatureValuesRule {
  families: string[];
  values: Partial<Record<FeatureValueType, Record<string, number[]>>>;
}
export type FeatureValueType = 'stylistic' | 'historical-forms' | 'styleset' | 'character-variant' | 'swash' | 'ornaments' | 'annotation';
/** 別の字形の種類ごとの、値の数の範囲 ([最小, 最大]。Fonts 4 §6.9.2) */
const FEATURE_VALUE_COUNTS: Record<FeatureValueType, [number, number]> = {
  stylistic: [1, 1],
  'historical-forms': [1, 1],
  styleset: [1, Infinity],
  'character-variant': [1, 2],
  swash: [1, 1],
  ornaments: [1, 1],
  annotation: [1, 1],
};

/**
 * @font-feature-values の中身を読む (CSS Fonts 4 §6.9.1・§6.9.2): 種類の塊 (@stylistic { 名前: 値 …; }) の宣言。値は 0 以上の整数の並びで、
 * 数が種類の範囲 (FEATURE_VALUE_COUNTS) に合わないもの・知らない種類の塊は無視する。font-display の記述子は、印刷では意味が無いので読まない
 */
function parseFeatureValues(body: string): FontFeatureValuesRule['values'] {
  const out: FontFeatureValuesRule['values'] = {};
  const text = body.replace(/\/\*[\s\S]*?\*\//g, '');
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open < 0) break;
    const head = trimCss(text.slice(i, open).replace(/^[\s\S]*;/, '')).toLowerCase();
    const close = matchBrace(text, open + 1);
    const inner = text.slice(open + 1, close);
    i = close + 1;
    const m = /^@(stylistic|historical-forms|styleset|character-variant|swash|ornaments|annotation)$/.exec(head);
    if (!m) continue;
    const type = m[1] as FeatureValueType;
    const [lo, hi] = FEATURE_VALUE_COUNTS[type];
    const tab = (out[type] ??= Object.create(null) as Record<string, number[]>);
    for (const [name, v] of splitDecls(inner)) {
      const ns = trimCss(v).split(/[\t\n\f\r ]+/);
      if (!/^-?[_a-zA-Z\u0080-\uffff][-\w\u0080-\uffff]*$/.test(name) || ns.length < lo || ns.length > hi || !ns.every((x) => /^\d+$/.test(x))) continue;
      tab[name] = ns.map((x) => parseInt(x, 10));
    }
  }
  return out;
}

/** 宣言の 1 つ: [性質, 値, !important] (splitDecls の形) */
export type Decl = [string, string, boolean?];

export interface StyleRule {
  selector: string;
  /**
   * 書いた順のすべての宣言 (規則の正の表現)。同じ性質の宣言が並ぶときも、それぞれの !important を持つ
   * (カスケードは、読めない後の宣言を捨てて前の宣言を使う。値の var() はそのまま: 要素ごとに置き換える)
   */
  list: Decl[];
  /**
   * list から導いた、性質ごとの最後の値 (根元の var() は置き換え済み。rootVars)。!important の区別は無い。
   * 規則の中身を性質の名前で引く簡単な読み方 (::footnote-call の規則など) 用。カスケードの勝ち負けには使わない
   */
  decls: Record<string, string>;
  /** この規則を書いたスタイルシートの名前空間の宣言 (@namespace。CSS Namespaces 3 §2)。セレクタはこの宣言で読む。宣言の無いシートは undefined */
  ns?: NamespaceMap;
  /** カスケードの層 (@layer。Cascade 5 §6.4) の順位 (0 から。大きいほど強い: 先に現れた層ほど小さく、入れ子の層は親の直下より小さい。layerRanks)。層の無い規則は undefined */
  layer?: number;
}

/** parseCss の結果 (CSS の文字列 1 つ分) */
export interface ParsedCss {
  pages: PageRule[];
  rules: StyleRule[];
  fontFaces: FontFaceRule[];
  counterStyles: Map<string, CounterStyleRule>;
  /** @font-palette-values の規則 (CSS Fonts 4 §9.2。書いた順)。無ければ undefined */
  fontPaletteValues?: FontPaletteRule[];
  /** @font-feature-values の規則 (CSS Fonts 4 §6.9。書いた順)。無ければ undefined */
  fontFeatureValues?: FontFeatureValuesRule[];
  /** 根元 (:root・html・*) の規則に書かれたカスタム プロパティ (自前で読む宣言の var() の置き換え用)。無ければ undefined */
  rootVars?: Record<string, string>;
  /** 読まずに捨てた、未対応の規則・書き方 (入れ子が深すぎる規則・照合の手間が大きすぎるセレクタなど)。現れた数だけ並べる。未対応の CSS の警告に出す (cssUnsupported)。無ければ undefined */
  ignored?: string[];
}

/** 根元のカスタム プロパティで var() を置き換える (parseCss が decls に行うものと同じ。変数が無ければそのまま) */
export function substituteRootVars(v: string, rootVars: Record<string, string> | undefined): string {
  return rootVars && /var\(/i.test(v) ? resolveVars(v, rootVars) : v;
}

/**
 * 別々に読んだシートを、書いた順に 1 つにまとめる (規則・@page・@font-face は並べ、@counter-style は後のシートが勝つ)。
 * 層の順位と根元の変数はシートごとに決めたままなので、前のシートに @layer・カスタム プロパティ・var() が無いとき
 * (prepareHtml の既定のスタイル + 作成者スタイルシート) に、つなげた文字列を読んだ結果と同じになる
 */
export function concatCss(...sheets: ParsedCss[]): ParsedCss {
  const rootVars = sheets.reduce<Record<string, string> | undefined>((a, s) => (s.rootVars ? { ...a, ...s.rootVars } : a), undefined);
  return {
    pages: sheets.flatMap((s) => s.pages),
    rules: sheets.flatMap((s) => s.rules),
    fontFaces: sheets.flatMap((s) => s.fontFaces),
    counterStyles: new Map(sheets.flatMap((s) => [...s.counterStyles])),
    ...(sheets.some((s) => s.fontPaletteValues) ? { fontPaletteValues: sheets.flatMap((s) => s.fontPaletteValues ?? []) } : {}),
    ...(sheets.some((s) => s.fontFeatureValues) ? { fontFeatureValues: sheets.flatMap((s) => s.fontFeatureValues ?? []) } : {}),
    ...(rootVars ? { rootVars } : {}),
    ...(sheets.some((s) => s.ignored) ? { ignored: sheets.flatMap((s) => s.ignored ?? []) } : {}),
  };
}

/** メディアクエリを評価するときの用紙 (page box。余白を含む用紙の全体) の大きさ (px) */
export interface MediaPage {
  width: number;
  height: number;
}

/** 用紙の大きさ (mm) → メディアクエリの評価に使う大きさ (px) */
export const mediaPageOf = (page: { width: number; height: number }): MediaPage => ({ width: (page.width / 25.4) * 96, height: (page.height / 25.4) * 96 });

/**
 * メディアクエリが、用紙の大きさに依る条件 (width・height・device-width・device-height・aspect-ratio・device-aspect-ratio・orientation と、
 * その min-・max-) を含むか。CSS Paged Media 3 §7.1: こうした条件で条件づけた size の宣言は、無視しなければならない
 */
export const mediaDependsOnPageSize = (list: string): boolean => /(?<![\w])(width|height|aspect-ratio|orientation)(?![\w-])/i.test(list);

/**
 * メディアクエリの並び (Media Queries 4) を、印刷の媒体として評価する。width・height などの媒体の特徴は、page box の大きさで見る
 * (Media Queries 4 §4.1・§4.2: ページの媒体では page box の幅・高さ。page box は余白を含む用紙の全体。CSS 2 §13.2)。
 * その大きさは、@page の規則が無いときに選ばれる用紙 (page。既定は A4 の 794×1123px) のもので、@page の size は見ない
 * (CSS Paged Media 3 §7.1: Media queries do not honor size)。読めない条件は合わないものとする (§3.2)
 */
export function matchMedia(list: string, page: MediaPage = { width: 793.7, height: 1122.5 }): boolean {
  const q = trimCss(list).toLowerCase();
  if (!q) return true;
  const one = (m: string): boolean => {
    let s = trimCss(m);
    let neg = false;
    if (/^not[\t\n\f\r ]/.test(s)) {
      neg = true;
      s = trimCss(s.slice(4));
    } else if (/^only[\t\n\f\r ]/.test(s)) s = trimCss(s.slice(5));
    const parts = splitOnAnd(s);
    let ok = true;
    for (const part of parts) {
      const t = trimCss(part);
      if (!t) continue;
      if (/^[a-z-]+$/.test(t)) {
        // 媒体の種類
        if (!(t === 'all' || t === 'print')) ok = false;
        continue;
      }
      // 長さ → px (em・rem は既定の字の大きさ 16px)
      const px = (v: string) => {
        const m2 = /^(-?[\d.]+)(px|cm|mm|in|pt|pc|em|rem)?$/.exec(trimCss(v));
        if (!m2) return NaN;
        const u = m2[2] ?? 'px';
        return parseFloat(m2[1]) * (u === 'em' || u === 'rem' ? 16 : UNIT_PX[u]);
      };
      const dim = (key: string) => (key.includes('width') ? page.width : page.height);
      // 範囲の書き方 (Media Queries 4 §2.4.4): (width >= 600px)・(400px < width <= 800px)
      const range = /^\([\t\n\f\r ]*(?:([^<>=()]+?)[\t\n\f\r ]*(<=|<|>=|>|=)[\t\n\f\r ]*)?(width|height|device-width|device-height)[\t\n\f\r ]*(<=|<|>=|>|=)?[\t\n\f\r ]*([^<>=()]+?)?[\t\n\f\r ]*\)$/.exec(t);
      if (range && (range[1] !== undefined || range[4] !== undefined)) {
        const d = dim(range[3]);
        const cmp = (a: number, op: string, b: number) => (op === '<' ? a < b : op === '<=' ? a <= b + 0.5 : op === '>' ? a > b : op === '>=' ? a >= b - 0.5 : Math.abs(a - b) <= 0.5);
        if (range[1] !== undefined) {
          const v = px(range[1]);
          if (Number.isNaN(v)) return false;
          if (!cmp(v, range[2], d)) ok = false;
        }
        if (range[4] !== undefined) {
          const v = px(range[5] ?? '');
          if (Number.isNaN(v)) return false;
          if (!cmp(d, range[4], v)) ok = false;
        }
        continue;
      }
      const f = /^\([\t\n\f\r ]*([a-z-]+)[\t\n\f\r ]*(?::[\t\n\f\r ]*([^)]+))?\)$/.exec(t);
      if (!f) return false;
      const [, name, raw] = f;
      if (/^(min-|max-)?(device-)?(width|height)$/.test(name)) {
        if (raw === undefined) continue;
        const v = px(raw);
        if (Number.isNaN(v)) return false;
        const d = dim(name);
        if (name.startsWith('min-') ? d < v : name.startsWith('max-') ? d > v : Math.abs(d - v) > 0.5) ok = false;
      } else if (name === 'orientation') {
        if (raw !== undefined && trimCss(raw) !== (page.height >= page.width ? 'portrait' : 'landscape')) ok = false;
      } else if (name === 'color' || name === 'min-color' || name === 'grid' || name === 'scripting' || name === 'hover' || name === 'pointer') {
        // 印刷 (白黒とは限らない): color は合う。grid・scripting・hover・pointer は合わない (none)
        if (name === 'grid' || name === 'hover' || name === 'pointer') ok = ok && raw !== undefined && /^(0|none)$/.test(trimCss(raw));
        if (name === 'scripting') ok = ok && raw !== undefined && trimCss(raw) === 'none';
      } else return false;
    }
    return neg ? !ok : ok;
  };
  return q.split(',').some((m) => one(m));
}

/**
 * 「空白 and 空白」で分ける。s.split(/\s+and\s+/) と同じ結果。その正規表現は、空白の並びのどの位置からも照合を始めるので、
 * 空白の長い並び (@media の条件に改行 10 万個) で、並びの長さの 2 乗の時間がかかった。「空白 1 つ + and + 空白 1 つ」を探して、前後の空白を足す
 */
function splitOnAnd(s: string): string[] {
  const out: string[] = [];
  const re = /[\t\n\f\r ]and[\t\n\f\r ]/g;
  let from = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    let a = m.index;
    while (a > from && /[\t\n\f\r ]/.test(s[a - 1])) a--;
    let b = m.index + 5;
    while (b < s.length && /[\t\n\f\r ]/.test(s[b])) b++;
    out.push(s.slice(from, a));
    from = re.lastIndex = b;
  }
  out.push(s.slice(from));
  return out;
}

/**
 * @supports の宣言 (prop: value) を読めるか。cssCascade が、知っている性質と値で判定する関数を入れる
 * (入れる前は、すべて読めるものとする)。ah は、アンテナハウスの拡張の値の読み方 (互換の指定のときだけ渡す)
 */
let supportsDecl: (prop: string, value: string, ah?: AhFlags) => boolean = () => true;
export function setSupportsDecl(f: (prop: string, value: string, ah?: AhFlags) => boolean) {
  supportsDecl = f;
}

/**
 * @supports の条件 (Conditional 3 §6)。not・and・or を評価する。宣言は、読める性質と値のときだけ真。
 * ah は、アンテナハウスの拡張の値の読み方 (互換の指定 (--style ah) のときだけ渡す。カスケード (cascadeStyles) に渡すものと同じ。
 * 省けば、拡張の値は読まないものとして答える。§6.1: 対応していると答えるのは、宣言を受け付けるときだけ)
 */
export function matchSupports(cond: string, ah?: AhFlags): boolean {
  const state = { tooDeep: false };
  const r = supportsCondition(cond, ah, 0, state);
  // 入れ子が深すぎる条件は、読めない条件として偽 (Conditional 3 §6: 読めない条件は偽。途中の not で真に返さない)
  return state.tooDeep ? false : r;
}
function supportsCondition(cond: string, ah: AhFlags | undefined, depth: number, state: { tooDeep: boolean }): boolean {
  // 括弧・not・and・or の入れ子ごとに再帰し、段ごとに条件の全体を見るので、(not (not (… を 3 万段に重ねた条件 (180KB) で、
  // 呼び出しの段を使い切った (その前に、段の数 × 長さの時間もかかる)。実在の条件の入れ子は数段なので、MAX_CSS_NESTING で止める
  if (depth > cssNestLimit(MAX_CSS_NESTING)) {
    state.tooDeep = true;
    return false;
  }
  const matchSupports = (x: string, a?: AhFlags) => supportsCondition(x, a, depth + 1, state);
  const c = trimCss(cond);
  if (/^not[\t\n\f\r ]/i.test(c)) return !matchSupports(c.slice(4), ah);
  // 外側の括弧を外す
  if (c.startsWith('(') && c.endsWith(')')) {
    let depth = 0;
    let whole = true;
    for (let i = 0; i < c.length; i++) {
      if (c[i] === '(') depth++;
      else if (c[i] === ')') depth--;
      if (depth === 0 && i < c.length - 1) {
        whole = false;
        break;
      }
    }
    if (whole) return matchSupports(c.slice(1, -1), ah);
  }
  const or = splitTopWord(c, 'or');
  if (or.length > 1) return or.some((x) => matchSupports(x, ah));
  const and = splitTopWord(c, 'and');
  if (and.length > 1) return and.every((x) => matchSupports(x, ah));
  // 宣言 (prop: value)
  const d = /^([-\w\u0080-\uffff]+)[\t\n\f\r ]*:[\t\n\f\r ]*([\s\S]*)$/.exec(c);
  if (d) {
    const prop = d[1].startsWith('--') ? d[1] : d[1].toLowerCase();
    // 自前で読む宣言のうち、接頭辞の無い名前に書いたアンテナハウスの拡張の値 (float: top・width: 3gr・cmyk() など。compatOnlyValue) は、
    // 互換の指定のときだけ読むので、そのときだけ真 (§6.1: 宣言を受け付けるときだけ対応していると答える)
    // 値の文法の決まっている性質は、文法に合う値だけ (validPagedValue。互換の指定のときは、これまでどおり調べない)
    const paged = isPagedDecl(prop, trimCss(d[2])) && (!!ah?.ahPagedValues || (compatOnlyValue(prop, trimCss(d[2])) === undefined && validPagedValue(prop, trimCss(d[2]))));
    return prop.startsWith('--') || paged || supportsDecl(prop, trimCss(d[2]), ah);
  }
  return true;
}
function splitTopWord(s: string, word: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let last = 0;
  const re = new RegExp(`^[\\t\\n\\f\\r ]${word}[\\t\\n\\f\\r ]`, 'i');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') depth--;
    else if (depth === 0 && re.test(s.slice(i, i + word.length + 2))) {
      out.push(s.slice(last, i));
      last = i + word.length + 1;
    }
  }
  out.push(s.slice(last));
  return out.map((x) => trimCss(x)).filter(Boolean);
}

/**
 * 規則の入れ子 (@media・@supports・@layer の塊、入れ子のスタイル規則) と、@supports の条件の括弧の入れ子の深さの上限。
 * 入れ子ごとに再帰して読むので、「@media all {」を 5000 個、「p {」を 10 万個、「p { & 」を 3000 個重ねた CSS (数十〜数百 KB) で、
 * 呼び出しの段を使い切り (Maximum call stack size exceeded)、文書が組めなかった。上限より深い塊は読まずに、未対応の CSS の警告に数える。
 * CSS の仕様に入れ子の深さの上限は無い (CSS Nesting 1・Conditional 3)。実在のスタイルシートの入れ子は数段 (手で書く入れ子で 5〜6 段、
 * @layer・@media・@supports を重ねても 10 段ほど) なので、64 段あれば届かない
 */
export const MAX_CSS_NESTING = 64;
/** 深すぎる入れ子の規則を捨てたことの知らせ (未対応の CSS の通知に入る。言語は読むときのもの) */
const tooDeep = () => msg('深すぎる入れ子の規則 (rules nested too deeply)', 'rules nested too deeply');
/**
 * 照合の手間が大きすぎるので当てないセレクタ (cssSelector の MAX_BACKTRACK_COMPOUNDS・Selector.tooComplex)。規則のほかのセレクタは当てる
 */
const tooComplex = () =>
  msg(
    `複合セレクターが ${MAX_BACKTRACK_COMPOUNDS} 個を超える、結合子の種類の混ざったセレクター (当てない) (selectors with more than ${MAX_BACKTRACK_COMPOUNDS} compound selectors mixing kinds of combinators; not matched)`,
    `selectors with more than ${MAX_BACKTRACK_COMPOUNDS} compound selectors mixing kinds of combinators (not matched)`,
  );
/**
 * 照合の覚えの合計が予算 (cssSelector の BT_MEMO_BUDGET) を超えたので、それより後は当てなかった、結合子の種類の混ざったセレクタ
 * (未対応の CSS の通知に入る。tooComplex と同じ扱い)
 */
export const tooComplexTotal = () =>
  msg(
    '照合の計算量の合計が大きすぎるため、途中から当てなかった、結合子の種類の混ざったセレクター (selectors mixing kinds of combinators, not matched after their total matching cost grew too large)',
    'selectors mixing kinds of combinators, not matched after their total matching cost grew too large',
  );
/** @layer の名前の、点で区切った段の数の上限 (layerRanks) */
const MAX_LAYER_DEPTH = 32;
/** 入れ子の規則を展開したセレクタの数の上限 (styleRule) */
export const MAX_NESTED_SELECTORS = 10_000;

/**
 * カスケードの層の順位 (Cascade 5 §6.4)。名前 (入れ子は a.b) の集まり (初めて現れた順) → 0 からの順位 (大きいほど強い)。
 * 入れ子の層は親の層の中に並び、親の層に直接書いた宣言は、その入れ子の層のどれよりも強い。
 * 層ごとに、親の中で現れた順の番号の並び (末尾は親自身を表す Infinity) を作り、辞書順に並べる:
 * a.x → [0, 0, ∞]、a.y → [0, 1, ∞]、a → [0, ∞]、b → [1, ∞] の順
 */
export function layerRanks(names: Iterable<string>): Map<string, number> {
  // 親 ('' は最上位) → 子の名前 → 親の中で現れた順の番号。a.x だけが現れた a も層として数える
  // (子を配列で持ち、重なりの確かめ (includes) と並べるときの比べ (indexOf) で並びをたどると、同じ親の下の層の数の 2 乗の手間になり、
  // 8 万の名前の @layer 文 (549KB) で 27 秒かかった)
  const children = new Map<string, Map<string, number>>();
  const all = new Set<string>();
  // 点で区切った段の数は MAX_LAYER_DEPTH まで見る (それより深い名前は、MAX_LAYER_DEPTH 段目の層と同じ順位にする)。段ごとに、そこまでの名前を
  // 作って並べるので、5000 段の名前 1 つ (10KB) で、段の数の 3 乗の手間になり、1 分を超えていた
  const deep = new Map<string, string>();
  for (const full of names) {
    const fullParts = full.split('.');
    const layerDepth = cssNestLimit(MAX_LAYER_DEPTH);
    const parts = fullParts.length > layerDepth ? fullParts.slice(0, layerDepth) : fullParts;
    if (parts !== fullParts) deep.set(full, parts.join('.'));
    for (let i = 1; i <= parts.length; i++) {
      const parent = parts.slice(0, i - 1).join('.');
      all.add(parts.slice(0, i).join('.'));
      let c = children.get(parent);
      if (!c) children.set(parent, (c = new Map()));
      if (!c.has(parts[i - 1])) c.set(parts[i - 1], c.size);
    }
  }
  // 層ごとの比べの鍵 (親の中の番号の並び。末尾は親自身を表す Infinity) は、並べる前に 1 度だけ作る
  const keys = new Map<string, number[]>();
  for (const name of all) {
    const parts = name.split('.');
    keys.set(name, [...parts.map((p, i) => children.get(parts.slice(0, i).join('.'))!.get(p)!), Infinity]);
  }
  const sorted = [...all].sort((a, b) => {
    const ka = keys.get(a)!;
    const kb = keys.get(b)!;
    for (let i = 0; i < Math.min(ka.length, kb.length); i++) {
      const d = ka[i] - kb[i];
      if (d) return d;
    }
    return 0;
  });
  const ranks = new Map(sorted.map((n, i) => [n, i]));
  for (const [full, cut] of deep) ranks.set(full, ranks.get(cut)!);
  return ranks;
}

/**
 * CSS の規則を読む。@media は印刷の媒体として条件を評価する (matchMedia。mediaPage は、@page の無いときに選ばれる用紙の大きさ (px)。
 * 無ければ A4)。@supports・@layer の中も読む。ah は、@supports の条件に使う、アンテナハウスの拡張の値の読み方 (matchSupports。
 * 互換の指定のときだけ渡す)
 */
export function parseCss(css: string, mediaPage?: MediaPage, ah?: AhFlags): ParsedCss {
  const pages: PageRule[] = [];
  const fontFaces: FontFaceRule[] = [];
  const fontPaletteValues: FontPaletteRule[] = [];
  const fontFeatureValues: FontFeatureValuesRule[] = [];
  const counterStyles = new Map<string, CounterStyleRule>();
  const rules: StyleRule[] = [];
  // カスケードの層 (Cascade 5 §6.4): 名前 (入れ子は a.b)。初めて現れた順 (@layer a, b; の文も含む)。
  // 順位は、すべて読んだ後に layerRanks で決める (後から現れる入れ子の層 (a.x) も、親 (a) の中に並べるため)。層の規則は layered に集める
  const layers = new Set<string>();
  const layered: Array<[StyleRule, string]> = [];
  let anonLayers = 0;
  let curLayer: string | undefined;
  // 用紙の大きさに依るメディアクエリの中にいる深さ (その中の @page の size は読まない。Page 3 §7.1)
  let sizeQualified = 0;
  const ignored: string[] = [];
  // 名前空間の宣言 (@namespace)。シートの初めの宣言だけを読むので、規則の現れる前に決まる
  let nsMap: NamespaceMap | undefined;
  // @charset・@import・@namespace のほかの規則が現れたか (その後の @namespace は無効。CSS Namespaces 3 §2)
  let ruleSeen = false;
  const layerOf = (name: string) => layers.add(name);
  // 規則の入れ子の深さ (walk と styleRule で共通に数える)
  let nesting = 0;
  const walk = (text: string) => {
    if (nesting >= cssNestLimit(MAX_CSS_NESTING)) {
      if (/[^\t\n\f\r ]/.test(text)) ignored.push(tooDeep());
      return;
    }
    nesting++;
    try {
      walk1(text);
    } finally {
      nesting--;
    }
  };
  const walk1 = (text: string) => {
    let i = 0;
    while (i < text.length) {
      const open = nextBraceOrSemi(text, i);
      if (open < 0) break;
      const head = trimCss(text.slice(i, open));
      if (text[open] === ';') {
        // @layer a, b; は層の順だけを決める。ほか (@import / @charset) は読まない
        if (/^@layer\b/i.test(head)) for (const n of head.slice(6).split(',').map((x) => trimCss(x)).filter(Boolean)) layerOf(curLayer ? `${curLayer}.${n}` : n);
        // @namespace (CSS Namespaces 3 §2): 接頭辞 (省けば既定の名前空間) と、名前空間の URI (文字列か url())。
        // @charset・@import と前の @namespace のほかの規則より後に書いたものと、書き方の誤ったものは無効 (読まない)。
        // 同じ接頭辞を 2 度宣言したら、後のもの
        else if (/^@namespace\b/i.test(head)) {
          const m = /^@namespace[\t\n\f\r ]+(?:(-?[_a-zA-Z\u0080-\uffff][-\w\u0080-\uffff]*)[\t\n\f\r ]+)?(?:"([^"]*)"|'([^']*)'|url\([\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^)\t\n\f\r "']*))[\t\n\f\r ]*\))[\t\n\f\r ]*$/i.exec(head);
          if (m && !ruleSeen && nesting === 1) {
            const uri = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? '';
            // 宣言は規則より前にしか無いので、1 つの表に足していく (宣言ごとに表を写さない。宣言の数の 2 乗の手間にしない)
            nsMap ??= { prefixes: new Map<string, string>() };
            if (m[1]) (nsMap.prefixes as Map<string, string>).set(m[1], uri);
            else nsMap.default = uri;
          }
        } else if (!/^@(charset|import)\b/i.test(head)) ruleSeen = true;
        i = open + 1;
        continue;
      }
      ruleSeen = true;
      const close = matchBrace(text, open + 1);
      const body = text.slice(open + 1, close);
      i = close + 1;
      if (/^@media\b/i.test(head)) {
        if (matchMedia(head.slice(6), mediaPage)) {
          const q = mediaDependsOnPageSize(head.slice(6)) ? 1 : 0;
          sizeQualified += q;
          walk(body);
          sizeQualified -= q;
        }
      }
      // @page のセレクタの並び (Page 3 §4.3: <page-selector-list> = <page-selector>#) は、セレクタごとに同じ宣言の規則にする
      else if (/^@page\b/i.test(head)) {
        const sels = head.slice(5).split(',').map((x) => trimCss(x));
        for (const sel of sels.length ? sels : ['']) {
          const rule = parsePageBody(sel, body);
          // 用紙の大きさに依るメディアクエリ (width・height・orientation など) で条件づけた size の宣言は無視する (Page 3 §7.1)。
          // ほかの宣言 (余白など) は読む
          if (sizeQualified) delete rule.decls.size;
          pages.push(rule);
        }
      }
      else if (/^@supports\b/i.test(head)) {
        if (matchSupports(head.slice(9), ah)) walk(body);
      }
      // @layer の塊: 中の規則を、その層の規則として読む (名前の無い層は、それぞれ別の層)
      else if (/^@layer\b/i.test(head)) {
        const n = trimCss(head.slice(6)) || `\0anon${anonLayers++}`;
        const saved = curLayer;
        curLayer = saved ? `${saved}.${n}` : n;
        layerOf(curLayer);
        walk(body);
        curLayer = saved;
      }
      // @counter-style (Counter Styles 3 §3): 同じ名前の規則は後のものが勝つ。none は名前にできない
      else if (/^@counter-style[\t\n\f\r ]/i.test(head)) {
        const name = trimCss(head.slice(14));
        if (name && !/^none$/i.test(name)) counterStyles.set(name, parseCounterStyleRule(splitDecls(body.replace(/\/\*[\s\S]*?\*\//g, '')).map(([k, v]) => [k, v])));
      } else if (/^@font-feature-values[\t\n\f\r ]/i.test(head)) {
        // @font-feature-values <family-name># { … } (Fonts 4 §6.9.1)。総称のファミリーの名前は書けない (書いた規則は無効)
        const families = splitTop(head.slice(20), ',').map((f) => trimCss(unquote(trimCss(f))).replace(/[\t\n\f\r ]+/g, ' ').toLowerCase()).filter(Boolean);
        if (families.length && !families.some((f) => /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|math|emoji|fangsong|ui-serif|ui-sans-serif|ui-monospace|ui-rounded)$/.test(f))) fontFeatureValues.push({ families, values: parseFeatureValues(body) });
      } else if (/^@font-palette-values[\t\n\f\r ]/i.test(head)) {
        // @font-palette-values --名前 { font-family; base-palette; override-colors } (CSS Fonts 4 §9.2)。
        // 名前は <dashed-ident>。font-family の無い規則は無効 (§9.2: must be ignored entirely)。総称を含む並びは構文の誤り (§9.2.1)
        const name = trimCss(head.slice(20));
        const d = Object.fromEntries(splitDecls(body.replace(/\/\*[\s\S]*?\*\//g, '')));
        const families = splitTop(d['font-family'] ?? '', ',').filter((t) => trimCss(t)).map((f) => unquote(trimCss(f))).filter(Boolean);
        if (/^--[^\t\n\f\r ]+$/.test(name) && families.length && !families.some((f) => /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|math|ui-serif|ui-sans-serif|ui-monospace|ui-rounded)$/i.test(f))) {
          const bp = trimCss(d['base-palette'] ?? '').toLowerCase();
          const base = bp === 'light' || bp === 'dark' ? bp : /^\d+$/.test(bp) ? parseInt(bp, 10) : undefined;
          // override-colors: 「番号 色」の、カンマ区切りの並び (§9.2.3)。色は絶対の色 (currentcolor・読めない色があれば、記述子ごと無効)。
          // 色は #rrggbb (半透明なら #rrggbbaa) にして持つ
          const absolute = (v: string) => {
            const c = parseCssColor(v);
            return Array.isArray(c) ? `${rgbHex(c[0], c[1], c[2])}${c[3] < 1 ? hex2(c[3] * 255) : ''}` : undefined;
          };
          const pairs = splitTop(d['override-colors'] ?? '', ',').filter((t) => trimCss(t)).map((item) => /^[\t\n\f\r ]*(\d+)[\t\n\f\r ]+(.+?)[\t\n\f\r ]*$/.exec(item)).map((m) => (m ? ([parseInt(m[1], 10), absolute(m[2])] as const) : undefined));
          const colors = pairs.length && pairs.every((x) => x && x[1]) ? pairs.map((x) => [x![0], x![1]!] as [number, string]) : undefined;
          fontPaletteValues.push({ name, families, ...(base !== undefined ? { base } : {}), ...(colors ? { colors } : {}) });
        }
      } else if (/^@font-face\b/i.test(head)) {
        const d = Object.fromEntries(splitDecls(body));
        const family = unquote(d['font-family'] ?? '');
        const w = (d['font-weight'] ?? 'normal').toLowerCase();
        const srcs = urlsIn(d.src ?? '');
        // font-weight は 1 つの値か範囲 (可変の書体。Fonts 4 §4.4)。範囲は 400 を含めば 400、含まなければ下の端で登録する
        const ws = String(w).split(/[\t\n\f\r ]+/).map((x: string) => (x === 'bold' ? 700 : x === 'normal' ? 400 : parseInt(x, 10) || 400));
        const weight = ws.length > 1 ? (ws[0] <= 400 && 400 <= ws[1] ? 400 : ws[0]) : ws[0];
        // unicode-range (Fonts 4 §4.5): U+0-7F・U+4??・U+0025-00FF の並び
        const ranges = String(d['unicode-range'] ?? '')
          .split(',')
          .map((r: string) => trimCss(r).replace(/^u\+/i, ''))
          .filter(Boolean)
          .map((r: string): [number, number] | undefined => {
            if (/\?/.test(r)) return [parseInt(r.replace(/\?/g, '0'), 16), parseInt(r.replace(/\?/g, 'F'), 16)];
            const [a, b] = r.split('-').map((x: string) => parseInt(x.replace(/^u\+/i, ''), 16));
            return Number.isFinite(a) ? [a, Number.isFinite(b) ? b : a] : undefined;
          })
          .filter((x): x is [number, number] => !!x);
        // 可変フォントに関わる記述子 (Fonts 4 §4.4: 範囲は、端を入れ替えて昇順にする。auto は範囲なし)
        const sorted = (a: number[]): [number, number] | undefined => (a.length && a.every((x) => Number.isFinite(x)) ? [Math.min(a[0], a[a.length - 1]), Math.max(a[0], a[a.length - 1])] : undefined);
        const weightRange = d['font-weight'] !== undefined && w !== 'auto' ? sorted(ws.slice(0, 2)) : undefined;
        const fw = trimCss((d['font-width'] ?? d['font-stretch'] ?? 'auto').toLowerCase());
        const widthRange = fw !== 'auto' ? sorted(fw.split(/[\t\n\f\r ]+/).slice(0, 2).map((x: string) => FONT_WIDTH_KEYWORDS[x] ?? (/%$/.test(x) ? parseFloat(x) : NaN))) : undefined;
        // font-style: oblique <角度>{1,2} (§4.4)。0deg を含む範囲は、立体も受け持つ face (可変フォントの slnt の軸)
        const ob = /^[\t\n\f\r ]*oblique[\t\n\f\r ]+(-?[\d.]+)deg(?:[\t\n\f\r ]+(-?[\d.]+)deg)?[\t\n\f\r ]*$/i.exec(d['font-style'] ?? '');
        const obRange = ob ? sorted([parseFloat(ob[1]), parseFloat(ob[2] ?? ob[1])]) : undefined;
        const obliqueRange = obRange && obRange[0] <= 0 && 0 <= obRange[1] ? obRange : undefined;
        const variationSettings = d['font-variation-settings'] !== undefined ? parseVariationSettings(d['font-variation-settings']) : undefined;
        // ascent-override・descent-override・line-gap-override (Fonts 4 §4.11: [ normal | <percentage [0,∞]> ]{1,2})。百分率は字の大きさに
        // 対する割合。2 つ目の値 (§4.11 は、合成した斜体・縦書きなどのためにとってある) は読まない。読めない値の記述子は無視する (normal と同じ)
        const pctOf = (v: string | undefined) => {
          const m = /^[\t\n\f\r ]*(\d+(?:\.\d*)?|\.\d+)%(?:[\t\n\f\r ]+(?:normal|(?:\d+(?:\.\d*)?|\.\d+)%))?[\t\n\f\r ]*$/.exec(v ?? '');
          return m ? parseFloat(m[1]) / 100 : undefined;
        };
        const mo = { ascent: pctOf(d['ascent-override']), descent: pctOf(d['descent-override']), lineGap: pctOf(d['line-gap-override']) };
        const metricsOverride = Object.fromEntries(Object.entries(mo).filter(([, v]) => v !== undefined)) as NonNullable<FontFaceRule['metricsOverride']>;
        const ni = /^[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)')[\t\n\f\r ]*$/.exec(d['font-named-instance'] ?? '');
        const namedInstance = ni ? (ni[1] ?? ni[2]) : undefined;
        if (family && srcs.length)
          fontFaces.push({
            family,
            weight,
            italic: /italic|oblique/i.test(d['font-style'] ?? '') && !obliqueRange,
            ...(/oblique/i.test(d['font-style'] ?? '') && !obliqueRange ? { oblique: true } : {}),
            ...(d['font-style'] === undefined || /^[\t\n\f\r ]*auto[\t\n\f\r ]*$/i.test(d['font-style']) ? { styleAuto: true } : {}),
            srcs,
            ...(ranges.length ? { ranges } : {}),
            ...(obliqueRange ? { obliqueRange } : {}),
            ...(weightRange ? { weightRange } : {}),
            ...(widthRange ? { widthRange } : {}),
            ...(variationSettings && Object.keys(variationSettings).length ? { variationSettings } : {}),
            ...(namedInstance ? { namedInstance } : {}),
            ...(Object.keys(metricsOverride).length ? { metricsOverride } : {}),
          });
      }
      else if (!head.startsWith('@') && head) styleRule(splitTop(head, ','), body);
    }
  };
  /**
   * 規則 (CSS の入れ子を含む)。中の規則のセレクタは、& を親のセレクタに置き換え、& が無ければ親の子孫にする。
   * 中の規則を除いた宣言が、この規則の宣言
   */
  function styleRule(selectors: string[], body: string) {
    if (nesting >= cssNestLimit(MAX_CSS_NESTING)) {
      ignored.push(tooDeep());
      return;
    }
    nesting++;
    try {
      styleRule1(selectors, body);
    } finally {
      nesting--;
    }
  }
  function styleRule1(selectors: string[], body: string) {
    // セレクタの並びに読めないものが 1 つでもあれば、規則ごと捨てる (Selectors 4 §3.9)。& を含む入れ子のものは置き換えてから調べる
    const parsed = selectors.map((sel) => (sel.includes('&') ? undefined : parseSelectorList(sel, false, nsMap)));
    if (parsed.some((list) => list && !list.length)) return;
    if (parsed.some((list) => list?.some((x) => x.tooComplex))) ignored.push(tooComplex());
    let rest = '';
    let i = 0;
    // 中の規則は、この規則の宣言の後に並べる (同じ詳細度なら、中の規則が勝つ)
    const later: Array<() => void> = [];
    while (i < body.length) {
      const open = nextNested(body, i);
      if (open < 0) {
        rest += body.slice(i);
        break;
      }
      // { の前の、直前の ; または } の後から { までが、中の規則のセレクタ
      const semi = Math.max(body.lastIndexOf(';', open), body.lastIndexOf('}', open));
      const start = Math.max(semi + 1, i);
      rest += body.slice(i, start);
      const head = trimCss(body.slice(start, open));
      const close = matchBrace(body, open + 1);
      const inner = body.slice(open + 1, close);
      i = close + 1;
      // 入れ子の @media・@supports (CSS Nesting 1 §3.2): 条件に合えば、中の宣言と規則を、この規則のセレクタに当てる
      if (/^@media\b/i.test(head)) {
        if (matchMedia(head.slice(6), mediaPage)) later.push(() => styleRule(selectors, inner));
        continue;
      }
      if (/^@supports\b/i.test(head)) {
        if (matchSupports(head.slice(9), ah)) later.push(() => styleRule(selectors, inner));
        continue;
      }
      if (head.startsWith('@')) continue; // ほかの入れ子の @ 規則は読まない
      const nested = splitTop(head, ',');
      // 入れ子の規則のセレクタは、親の並び × 子の並びに展開する (CSS Nesting 1 §3.1) ので、並びを入れ子にすると掛け算で増える
      // (4 つの並びを 5 段で 4^5 × … 。316 バイトの CSS でヒープを使い切った)。展開した数が上限を超える規則は読まない
      if (selectors.length * nested.length > limits().nestedSelectors) {
        noteLimitReached('nestedSelectors');
        continue;
      }
      const full = selectors.flatMap((p) => nested.map((n) => (n.includes('&') ? n.replace(/&/g, p) : `${p} ${n}`)));
      later.push(() => styleRule(full, inner));
    }
    const pairs = splitDecls(rest);
    // decls は list から導く (性質ごとの最後の値)
    const decls = Object.fromEntries(pairs.map(([k, v]) => [k, v]));
    if (curLayer !== undefined) layerOf(curLayer);
    if (Object.keys(decls).length)
      for (const sel of selectors) {
        const r: StyleRule = { selector: sel, list: pairs, decls, ...(nsMap ? { ns: nsMap } : {}) };
        if (curLayer !== undefined) layered.push([r, curLayer]);
        rules.push(r);
      }
    for (const f of later) f();
  }
  walk(stripComments(css));
  // CSS の変数 (:root・html に書いた --名前) を、自前で読む宣言 (decls・@page) の中で展開する (var(--名前, 既定値))。
  // list は展開しない (カスケードが要素ごとに置き換える)
  const vars: Record<string, string> = {};
  for (const r of rules) if (/^(:root|html|\*)$/i.test(trimCss(r.selector))) for (const [k, v] of Object.entries(r.decls)) if (k.startsWith('--')) vars[k] = v;
  const rootVars = Object.keys(vars).length ? vars : undefined;
  if (rootVars) {
    // カスタム プロパティ (--名前) の宣言そのものは置き換えない: その値は decls から名前で読まれることがなく (根元の変数の表 vars は
    // 置き換える前の値から作る)、置き換えると、互いに参照する変数の連鎖 (:root に --a1: var(--a0) var(--a0) … を 5000 個。177KB) で、
    // 宣言ごとに 2 の 10 乗倍に膨らませた値を作って 10 秒と 700MB を使った
    const sub = (d: Record<string, string>) => {
      for (const k of Object.keys(d)) if (!k.startsWith('--')) d[k] = substituteRootVars(d[k], rootVars);
    };
    for (const pg of pages) {
      sub(pg.decls);
      for (const b of Object.values(pg.boxes)) sub(b);
    }
    for (const r of rules) sub(r.decls);
  }
  const ranks = layerRanks(layers);
  for (const [r, name] of layered) r.layer = ranks.get(name);
  return { pages, rules, fontFaces, counterStyles, ...(fontPaletteValues.length ? { fontPaletteValues } : {}), ...(fontFeatureValues.length ? { fontFeatureValues } : {}), ...(rootVars ? { rootVars } : {}), ...(ignored.length ? { ignored } : {}) };
}

/**
 * var() を置き換えた値の長さの上限 (字の数)。CSS Variables 1 §3.3「Safely Handling Overly-Long Variables」: 変数を何重にも参照して
 * 値を指数的に膨らませる攻撃を避けるため、実装は var() の展開後の長さに上限を置かなければならず、超える var() は、その宣言を
 * 計算値の時点で無効にする。数は実装が決める。Chromium の上限 (2097152 バイト) と同じにする (data URI を入れた変数も収まる)
 */
export const MAX_VAR_LENGTH = 2 * 1024 * 1024;

/** 呼び出しごとの、var() の置き換えで作った文字の数の合計 (limits.varSubstitutionChars) */
const varCharMeters = new WeakMap<object, { used: number }>();

/**
 * var() の置き換えで n 字を作ることを、呼び出しの合計 (limits.varSubstitutionChars) に数える。合計が上限を超えたら false を返し、
 * 上限に当たったことを記録する (呼び出しの終わりに、1 件の limit/reached)。false のとき、置き換える側は、その宣言を計算値の時点で無効にする
 * (CSS Variables 1 §3.3 の、長すぎる置き換えと同じ扱い)。
 * 1 つの var() の展開の長さの上限 (MAX_VAR_LENGTH) だけでは、同じ長い値を要素ごと・宣言ごとに置き換え直し、置き換えた値を読み直す手間
 * (展開の長さ × 要素の数) を縛れない (数 KB の HTML で、組版に数十秒と 1GB を使わせられた)。呼び出しの外 (試験で直に呼ぶとき) は数えない
 */
export function spendVarChars(n: number): boolean {
  const call = currentCall();
  if (!call) return true;
  let m = varCharMeters.get(call);
  if (!m) varCharMeters.set(call, (m = { used: 0 }));
  if ((m.used += n) <= limits().varSubstitutionChars) return true;
  noteLimitReached('varSubstitutionChars');
  return false;
}

/**
 * var(--名前, 既定値) を、変数の値に置き換える (変数の中の var() も、深さ 10 まで)。
 * 置き換えた値の長さの合計 (と置き換えの回数) が上限 (MAX_VAR_LENGTH) を超えたら、宣言を無効として空の値を返す
 * (未定義の変数だけの値と同じ扱い。Variables 1 §3.3)。budget は、入れ子の置き換えで共有する残りの長さ
 */
export function resolveVars(v: string, vars: Record<string, string>, depth = 0, budget: { left: number } = { left: MAX_VAR_LENGTH }): string {
  if (depth > 10) return v;
  // 名前は識別子の字 (CSS Syntax 3 §4.2 の ident code point: 英数字・_・-・ASCII でない字。cssCascade の VAR_RE・cssSelector の IDENT と同じ範囲)
  const out = v.replace(/var\([\t\n\f\r ]*(--[-\w\u0080-\uffff]+)[\t\n\f\r ]*(?:,[\t\n\f\r ]*((?:[^()]|\([^()]*\))*))?\)/g, (_m, name: string, fb: string | undefined) => {
    if (budget.left < 0) return '';
    const val = vars[name] ?? fb ?? '';
    // 空の値の置き換えも 1 と数える (長さが増えない置き換えを、指数的な回数だけ繰り返させない)
    budget.left -= val.length + 1;
    // 呼び出しの合計の上限 (spendVarChars) に当たっても、宣言を無効にする
    if (budget.left < 0 || !spendVarChars(val.length + 1)) {
      budget.left = -1;
      return '';
    }
    return /var\(/.test(val) ? resolveVars(val, vars, depth + 1, budget) : val;
  });
  return budget.left < 0 ? '' : out;
}

/** 宣言の並びの中の、入れ子の規則の { の位置 (文字列・括弧の中は除く)。無ければ -1 */
function nextNested(s: string, from: number): number {
  let paren = 0;
  for (let k = from; k < s.length; k++) {
    const c = s[k];
    if (c === '"' || c === "'") k = skipString(s, k) - 1;
    else if (c === '(') paren++;
    else if (c === ')') paren--;
    else if (c === '{' && paren <= 0) return k;
  }
  return -1;
}

function nextBraceOrSemi(s: string, from: number): number {
  // from からの最初の空白でない字 (まだ無ければ空)。; のたびに s.slice(from, k).trim() を作って先頭を見ると、{ の無いまま ; の並ぶ
  // CSS (a;a;a;… を 10 万個) で、長さの 2 乗の時間がかかる
  let first = '';
  for (let k = from; k < s.length; k++) {
    const c = s[k];
    // ; は @規則の文 (@layer a; @import …;) の終わり。規則の間の迷子の ; (b{} ; p{…}) も区切りとして読み飛ばす (p の規則を落とさない)
    if (c === ';' && (first === '@' || first === '')) return k;
    if (!first && trimCss(c)) first = c;
    if (c === '"' || c === "'") k = skipString(s, k) - 1;
    else if (c === '{') return k;
  }
  return -1;
}

function parsePageBody(sel: string, body: string): PageRule {
  // ページの名前は識別子 (CSS Syntax 3 §4.2: ASCII でない字も使える。@page 表紙 { … })
  // 擬似クラスは :first などの名前と、:nth(An+B [of <custom-ident>]) (CSS GCPM 3 §3.1)
  const m = /^(-?[a-z_\u0080-\uffff][-\w\u0080-\uffff]*)?((?::(?:[a-z-]+|nth\([^()]*\)))*)[\t\n\f\r ]*$/i.exec(trimCss(sel));
  // 余白の箱の表は、入力の名前 (@constructor { … } など) で引くので、原型を持たないものにする
  const rule: PageRule = { pseudos: [], decls: {}, boxes: Object.create(null) };
  if (m) {
    if (m[1]) rule.name = m[1];
    rule.pseudos = [...(m[2] ?? '').matchAll(/:(nth\(([^()]*)\)|[a-z-]+)/gi)].map((x) => {
      if (x[2] === undefined) return x[1].toLowerCase();
      // 引数の読めない :nth() は、セレクタごと無効 (どのページにも当たらない)
      const of = /^(.*?)[\t\n\f\r ]+of[\t\n\f\r ]+(-?[a-z_\u0080-\uffff][-\w\u0080-\uffff]*)[\t\n\f\r ]*$/i.exec(x[2]);
      const ab = parseNth(of ? of[1] : x[2]);
      return ab ? nthKey(ab[0], ab[1], of?.[2]) : 'unknown';
    });
  } else rule.pseudos = ['unknown'];
  // 入れ子の余白の箱を取り出し、残りを宣言として読む
  let rest = '';
  let i = 0;
  const re = /@([a-z-]+)[\t\n\f\r ]*\{/gi;
  let mm: RegExpExecArray | null;
  while ((mm = re.exec(body))) {
    rest += body.slice(i, mm.index);
    const close = matchBrace(body, re.lastIndex);
    rule.boxes[mm[1].toLowerCase()] = declTable(splitDecls(body.slice(re.lastIndex, close)));
    i = close + 1;
    re.lastIndex = i;
  }
  rest += body.slice(i);
  rule.decls = declTable(splitDecls(rest));
  return rule;
}

/** 背景の個別の性質 (background の一括指定が値を決めるもの。CSS Backgrounds 3 §2.10) */
const BACKGROUND_LONGHAND = /^background-(color|image|repeat|attachment|position(-x|-y)?|size|origin|clip)$/;

/**
 * 宣言 (名前 k・値 v) を表 out に足す。後の宣言が勝つ (CSS Cascade 4 §6.1)。表は書いた順を持たないので、background の一括指定は、
 * それより前に足した背景の個別の性質を除いてから足す (一括指定は、書かなかった個別の性質も初期値にする。CSS Backgrounds 3 §2.10)。
 * こうすると、表に一括指定と個別の性質の両方があれば、個別の性質は一括指定より後に書いたもので、読む側は個別の性質を先に見ればよい
 */
export function setDecl(out: Record<string, string>, k: string, v: string): void {
  if (k === 'background') for (const n of Object.keys(out)) if (BACKGROUND_LONGHAND.test(n)) delete out[n];
  out[k] = v;
}

/** 宣言の並びを、名前で引く表にする (setDecl で書いた順に足す) */
function declTable(list: Decl[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of list) setDecl(out, k, v);
  return out;
}

/** :nth() の擬似クラスを表す文字列 (PageRule.pseudos と PageSelect.nth の鍵)。of は、ページの組の名前 (CSS GCPM 3 §3.1) */
export function nthKey(a: number, b: number, of?: string): string {
  return `nth(${a},${b}${of !== undefined ? `,${of}` : ''})`;
}

/** nthKey の鍵を読み戻す (鍵でなければ undefined) */
export function parseNthKey(key: string): { a: number; b: number; of?: string } | undefined {
  const m = /^nth\((-?\d+),(-?\d+)(?:,(.+))?\)$/.exec(key);
  return m ? { a: parseInt(m[1], 10), b: parseInt(m[2], 10), ...(m[3] !== undefined ? { of: m[3] } : {}) } : undefined;
}

/** ページの選び方 (名前・先頭・左右・白・:nth()) */
export interface PageSelect {
  name?: string;
  first?: boolean;
  side?: 'left' | 'right';
  blank?: boolean;
  /** 名前の無い :first は、文書の先頭のページ (最初のシーケンス) だけに当てる */
  firstSequence?: boolean;
  /** このページに合う :nth() の鍵 (nthKey) */
  nth?: string[];
}

/**
 * @page の論理的な余白 (margin-block・margin-inline とその -start / -end。Logical 1 §4.2) を写す物理の辺。
 * ページの書字方向 (根元の要素の writing-mode・direction) で決める。2 値の一括指定は [start, end] の 2 辺
 */
function pageMarginSides(prop: string, wm: string, dir: string): Array<'top' | 'right' | 'bottom' | 'left'> | undefined {
  const m = /^margin-(block|inline)(?:-(start|end))?$/.exec(prop);
  if (!m) return undefined;
  const vertical = /^vertical|^tb|^sideways/.test(wm);
  const rl = wm === 'vertical-rl' || wm === 'tb-rl' || wm === 'tb' || wm === 'sideways-rl';
  const side = (edge: string): 'top' | 'right' | 'bottom' | 'left' => {
    const start = edge === 'start';
    if (m[1] === 'block') return vertical ? (start === rl ? 'right' : 'left') : start ? 'top' : 'bottom';
    // sideways-lr は行が下から上へ進む (inline-start が下)
    return vertical ? (start !== (dir === 'rtl') !== (wm === 'sideways-lr') ? 'top' : 'bottom') : start !== (dir === 'rtl') ? 'left' : 'right';
  };
  return m[2] ? [side(m[2])] : [side('start'), side('end')];
}

/** @page 規則の詳細度 (名前 > :first・:blank・:nth() > :left・:right。CSS Paged Media 3 §4.2) */
function pageRuleSpec(r: PageRule): number {
  // :nth() の詳細度: CSS GCPM 3 §3.1 には詳細度の文が無いので、ページを番号で選ぶ似た擬似クラスの :first と同じにする (仕様に無く、:first に揃えた)
  return (r.name ? 100 : 0) + r.pseudos.reduce((a, p) => a + (p === 'first' || p === 'blank' || p.startsWith('nth(') ? 10 : 1), 0);
}

/** @page 規則がページ (sel) に当てはまるか */
function pageRuleMatches(r: PageRule, sel: PageSelect): boolean {
  if (r.name && r.name !== sel.name) return false;
  return r.pseudos.every((p) =>
    p === 'first' ? !!sel.first && (!!r.name || sel.firstSequence !== false) : p === 'left' || p === 'right' ? sel.side === p : p === 'blank' ? !!sel.blank : p.startsWith('nth(') ? !!sel.nth?.includes(p) : false,
  );
}

type PageDecls = Record<string, string>;
type PageBoxes = Record<string, Record<string, string>>;

/** 1 つの規則の宣言と余白の箱を、表 (decls・boxes) に重ねる (後の規則が勝つ) */
function layerPageRule(decls: PageDecls, boxes: PageBoxes, r: PageRule, wm: string, dir: string): void {
  // margin の一括指定は、個別の性質に分けてから重ねる (後の規則の margin が、前の規則の margin-top を上書きする)
  for (const [k, v] of Object.entries(r.decls)) {
    if (k === 'margin') {
      const [t, rr = t, b = t, l = rr] = splitWords(v);
      Object.assign(decls, { 'margin-top': t, 'margin-right': rr, 'margin-bottom': b, 'margin-left': l });
    } else {
      // 論理的な余白 (margin-block: 3cm 2cm など) も、物理の辺に分けて重ねる (後の規則の margin-top と正しく上書きし合う)
      const sides = pageMarginSides(k, wm, dir);
      if (sides) {
        const ws = splitWords(v);
        sides.forEach((sd, n) => (decls[`margin-${sd}`] = ws[n] ?? ws[0]));
      } else if (k === 'size' && splitWords(v).some((w) => /^(-[\d.]|\+?0*\.?0+(?![\d.])[a-z]*$)/i.test(trimCss(w)))) {
        // 負の長さ・0 の長さの size は無効 (CSS Paged Media 3 §7.1: 負の長さは無効。0 の用紙は組めない)。
        // 無効な宣言は読み捨てる (CSS Syntax 3 §5.4.6) ので、前の規則の size が残る
        continue;
      } else setDecl(decls, k, v);
    }
  }
  for (const [b, d] of Object.entries(r.boxes)) {
    const box: Record<string, string> = { ...boxes[b] };
    for (const [k, v] of Object.entries(d)) setDecl(box, k, v);
    boxes[b] = box;
  }
}

/**
 * ページに当てはまる @page 規則を、詳細度 (名前 > :first・:blank > :left・:right) と出現順で重ねる。
 * wm・dir はページの書字方向と向き (論理的な余白を物理の辺に写す基準。省略は横書き・左から右)
 */
export function resolvePageRules(pages: PageRule[], sel: PageSelect, wm = 'horizontal-tb', dir = 'ltr'): { decls: PageDecls; boxes: PageBoxes } {
  const matched = pages.filter((r) => pageRuleMatches(r, sel));
  const sorted = matched.map((r, k) => ({ r, s: pageRuleSpec(r), k })).sort((a, b) => a.s - b.s || a.k - b.k);
  // 入力の名前 (宣言の名前・余白の箱の名前) で引く表なので、原型を持たないものにする
  const decls: PageDecls = Object.create(null);
  const boxes: PageBoxes = Object.create(null);
  for (const { r } of sorted) layerPageRule(decls, boxes, r, wm, dir);
  return { decls, boxes };
}

/**
 * 宣言の表への、続けて重ねた規則の効き目 (setDecl の重ね方を、まとめて 1 度に当てる形にしたもの)。
 * clear: その間に background の一括指定があった (それより前の背景の個別の性質を除く)。writes: 最後に残る値 (表に足す順)
 */
interface DeclEffect {
  clear: boolean;
  writes: PageDecls;
}

/** 効き目 e を表 out に当てる (e を作った規則を out に順に重ねたのと同じ表になる。表の名前の順も同じ) */
function applyDeclEffect(out: PageDecls, e: DeclEffect): void {
  if (e.clear) for (const n of Object.keys(out)) if (BACKGROUND_LONGHAND.test(n)) delete out[n];
  Object.assign(out, e.writes);
}

/** 効き目 a の後に b を重ねた効き目 (a・b は書き換えない) */
function composeDeclEffect(a: DeclEffect, b: DeclEffect): DeclEffect {
  const writes: PageDecls = Object.create(null);
  for (const [k, v] of Object.entries(a.writes)) if (!(b.clear && BACKGROUND_LONGHAND.test(k))) writes[k] = v;
  Object.assign(writes, b.writes);
  return { clear: a.clear || b.clear, writes };
}

/** 続けて重ねた規則の効き目 (宣言と、余白の箱ごと) */
interface PageEffect {
  decls: DeclEffect;
  boxes: Map<string, DeclEffect>;
}

/**
 * 規則の並び (rules) の効き目。空の表に順に重ねた表が、最後に残る値 (writes) になる (背景の一括指定の前の個別の性質は、
 * そのときに表から消える)。一括指定があったかどうか (clear) は、規則の宣言の名前から分かる (規則の表 (declTable) では、
 * 個別の性質は一括指定より後にしか無いので、規則の中の一括指定は、それより前の規則の個別の性質だけを消す)
 */
function pageRulesEffect(rules: PageRule[], wm: string, dir: string): PageEffect {
  const decls: PageDecls = Object.create(null);
  const boxes: PageBoxes = Object.create(null);
  let clear = false;
  const boxClear = new Set<string>();
  for (const r of rules) {
    layerPageRule(decls, boxes, r, wm, dir);
    if (Object.hasOwn(r.decls, 'background')) clear = true;
    for (const [n, d] of Object.entries(r.boxes)) if (Object.hasOwn(d, 'background')) boxClear.add(n);
  }
  const bm = new Map<string, DeclEffect>();
  for (const n of Object.keys(boxes)) bm.set(n, { clear: boxClear.has(n), writes: boxes[n] });
  return { decls: { clear, writes: decls }, boxes: bm };
}

/** 効き目 a の後に b を重ねた効き目 */
function composePageEffect(a: PageEffect, b: PageEffect): PageEffect {
  // 余白の箱の表は、初めて現れる箱の名前を、そのときに表の終わりに足す (Map の順と同じ)
  const boxes = new Map(a.boxes);
  for (const [n, e] of b.boxes) {
    const x = boxes.get(n);
    boxes.set(n, x ? composeDeclEffect(x, e) : e);
  }
  return { decls: composeDeclEffect(a.decls, b.decls), boxes };
}

/** 効き目を表に当てる */
function applyPageEffect(decls: PageDecls, boxes: PageBoxes, e: PageEffect): void {
  applyDeclEffect(decls, e.decls);
  for (const [n, be] of e.boxes) {
    const box: Record<string, string> = { ...boxes[n] };
    applyDeclEffect(box, be);
    boxes[n] = box;
  }
}

/**
 * resolvePageRules と同じ結果を返す関数を作る。:nth() のページ (PageSelect.nth) を多く引くとき
 * (鍵ごとにページのマスターを作るとき) に使い、規則の数を R・鍵の数を K として、R×K でなく R + K ほどの手間にする。
 *  - :nth() を持つ規則は、鍵で引ける表にする。1 つのページで調べるのは、:nth() の無い規則と、そのページの鍵の規則だけ
 *  - :nth() の無い規則のうち当てはまるものを、名前・:first・左右・白の組ごとに 1 度だけ選び、詳細度と出現順に並べる (L)。
 *    鍵の規則は、L の決まった位置に入るので、その位置の前までを重ねた表と、その位置から後ろの効き目を、組ごとに 1 度の
 *    走査で作っておく (鍵の規則の入りうる位置だけ)
 * 結果 (規則の重なりの順・詳細度。CSS Paged Media 3 §4.2、:nth() は CSS GCPM 3 §3.1) は resolvePageRules と同じ
 */
export function pageRuleResolver(pages: PageRule[], wm = 'horizontal-tb', dir = 'ltr'): (sel: PageSelect) => { decls: PageDecls; boxes: PageBoxes } {
  type Entry = { r: PageRule; s: number; k: number };
  const plain: Entry[] = [];
  const nthRules: Entry[] = [];
  const byKey = new Map<string, Entry[]>();
  pages.forEach((r, k) => {
    const e = { r, s: pageRuleSpec(r), k };
    // :nth() の鍵がいくつあっても、ページの鍵の組に全部が入っていなければ当たらないので、初めの鍵の表に入れれば足りる
    const key = r.pseudos.find((p) => p.startsWith('nth('));
    if (key === undefined) plain.push(e);
    else {
      nthRules.push(e);
      let list = byKey.get(key);
      if (!list) byKey.set(key, (list = []));
      list.push(e);
    }
  });
  const before = (a: Entry, b: Entry) => a.s - b.s || a.k - b.k;
  type Table = { decls: PageDecls; boxes: PageBoxes };
  const copy = (t: Table): Table => ({ decls: Object.assign(Object.create(null), t.decls), boxes: Object.assign(Object.create(null), t.boxes) });
  type Combo = { list: Entry[]; prefix: Map<number, Table>; suffix: Map<number, PageEffect> };
  const combos = new Map<string, Combo>();
  /** L の中で、詳細度と出現順が e より前のものの数 (e の入る位置) */
  const pos = (list: Entry[], e: Entry) => {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (before(list[mid], e) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const comboOf = (sel: PageSelect): Combo => {
    const ck = JSON.stringify([sel.name ?? null, !!sel.first, sel.side ?? null, !!sel.blank, sel.firstSequence ?? null]);
    let c = combos.get(ck);
    if (c) return c;
    const list = plain.filter((e) => pageRuleMatches(e.r, sel)).sort(before);
    // 鍵の規則の入りうる位置 (この組のページに、鍵が合えば当たる規則のもの) と、L の終わり
    const at = new Set<number>([list.length]);
    for (const e of nthRules) if (pageRuleMatches(e.r, { ...sel, nth: e.r.pseudos })) at.add(pos(list, e));
    const ps = [...at].sort((x, y) => x - y);
    const prefix = new Map<number, Table>();
    const t: Table = { decls: Object.create(null), boxes: Object.create(null) };
    let i = 0;
    for (const p of ps) {
      for (; i < p; i++) layerPageRule(t.decls, t.boxes, list[i].r, wm, dir);
      prefix.set(p, copy(t));
    }
    const suffix = new Map<number, PageEffect>();
    let acc = pageRulesEffect([], wm, dir);
    suffix.set(list.length, acc);
    for (let j = ps.length - 2; j >= 0; j--) {
      acc = composePageEffect(pageRulesEffect(list.slice(ps[j], ps[j + 1]).map((e) => e.r), wm, dir), acc);
      suffix.set(ps[j], acc);
    }
    combos.set(ck, (c = { list, prefix, suffix }));
    return c;
  };
  return (sel) => {
    if (!sel.nth?.length) return resolvePageRules(pages, sel, wm, dir);
    const c = comboOf(sel);
    const extra = [...new Set(sel.nth.flatMap((k) => byKey.get(k) ?? []))].filter((e) => pageRuleMatches(e.r, sel)).sort(before);
    if (!extra.length) return copy(c.prefix.get(c.list.length)!);
    const first = pos(c.list, extra[0]);
    const t = copy(c.prefix.get(first)!);
    let i = first;
    for (const e of extra) {
      // 鍵の規則の間に入る L の規則は、ここで重ねる (鍵の規則が詳細度の違う 2 つ以上のときだけ)
      for (const p = pos(c.list, e); i < p; i++) layerPageRule(t.decls, t.boxes, c.list[i].r, wm, dir);
      layerPageRule(t.decls, t.boxes, e.r, wm, dir);
    }
    applyPageEffect(t.decls, t.boxes, c.suffix.get(i)!);
    return t;
  };
}

export type ContentToken = { kind: 'str'; v: string } | { kind: 'fn'; name: string; args: string[] } | { kind: 'ident'; v: string };

/** content (や string-set の値) を字句に分ける */
export function parseContent(v: string): ContentToken[] {
  const out: ContentToken[] = [];
  let k = 0;
  while (k < v.length) {
    const c = v[k];
    if (/[\t\n\f\r ]/.test(c)) {
      k++;
    } else if (c === '"' || c === "'") {
      const j = skipString(v, k);
      out.push({ kind: 'str', v: unescapeCss(v.slice(k + 1, j - 1)) });
      k = j;
    } else {
      // 識別子・関数の名前 (CSS Syntax 3 §4.2: ASCII でない字も使える。string(題)・counter(章) の名前など)
      const m = /^[a-z_\u0080-\uffff-][-\w\u0080-\uffff]*/i.exec(v.slice(k));
      if (!m) {
        k++;
        continue;
      }
      k += m[0].length;
      if (v[k] === '(') {
        // 対応する ) まで (入れ子の括弧・文字列を含む)
        let depth = 1;
        let j = k + 1;
        for (; j < v.length && depth > 0; j++) {
          if (v[j] === '"' || v[j] === "'") j = skipString(v, j) - 1;
          else if (v[j] === '(') depth++;
          else if (v[j] === ')') depth--;
        }
        out.push({ kind: 'fn', name: m[0].toLowerCase(), args: splitTop(v.slice(k + 1, j - 1), ',') });
        k = j;
      } else out.push({ kind: 'ident', v: m[0] }); // 名前 (string-set の名前など) は大文字・小文字を区別する
    }
  }
  return out;
}

/** 16 進の逃がしの字。0・サロゲート・0x10FFFF を超える値は U+FFFD (CSS Syntax 3 §4.3.7 consume an escaped code point) */
export function cssCodePoint(hex: string): string {
  const cp = parseInt(hex, 16);
  return String.fromCodePoint(cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? 0xfffd : cp);
}

/**
 * CSS の文字列のエスケープを戻す (\a は改行、\XXXX は文字)。
 *  - 16 進の後ろの空白 1 つは、エスケープの一部 (CSS Syntax 3 §4.3.7)。空白は CSS の空白 (空白・タブ・改行) だけで、
 *    U+00A0・U+3000 などは字として残す。CRLF は 1 つの改行 (§3.3 の前処理で LF になる)
 *  - 「\」と改行は、何も足さずに読み捨てる (§4.3.5 consume a string token: 文字列を次の行へ続ける書き方)
 */
export function unescapeCss(s: string): string {
  return s.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\n\r\f])?|(\r\n|[\n\r\f])|([\s\S]))/gi, (_m, hex: string | undefined, nl: string | undefined, ch: string | undefined) =>
    hex ? cssCodePoint(hex) : nl ? '' : (ch ?? ''),
  );
}

/**
 * 字を CSS の文字列 ("…") に書く (CSSOM §2.1 serialize a string)。計算値 (content など) を作るときに使い、unescapeCss・unquote・
 * parseContent で元の字に戻る。JSON の書き方 ("\n") は CSS では「\」と「n」(字 n) になるので使わない (CSS Syntax 3 §4.3.7)
 *  - U+0000 は U+FFFD
 *  - 制御文字 (U+0001〜U+001F・U+007F) は 16 進の逃がし (\a など) と、後ろの空白 1 つ (次の字が 16 進の字でも紛れないように)
 *  - 「"」と「\」は前に「\」を付ける
 */
export function serializeCssString(s: string): string {
  let out = '"';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0) out += '\ufffd';
    else if (cp <= 0x1f || cp === 0x7f) out += `\\${cp.toString(16)} `;
    else if (ch === '"' || ch === '\\') out += `\\${ch}`;
    else out += ch;
  }
  return out + '"';
}

/**
 * 印刷の色 → Kumiori の色 (#rrggbb / cmyk(c,m,y,k))。読めなければ undefined
 *  - device-cmyk(c m y k) (CSS Color 5)・cmyk(c, m, y, k) (アンテナハウスの書き方。値は device-cmyk と同じ)
 *  - rgb-icc(r, g, b, #CMYK, c, m, y, k) / rgb-icc(#CMYK, …) (アンテナハウス): CMYK
 *  - rgb-icc(…, #Grayscale, g): グレースケール (g = 0 が黒、1 が白。gray(g)。PDF では DeviceGray)
 *  - rgb-icc(r, g, b, #Separation, '名前', 濃度): 特色。その名前の値 (spots) があれば特色 (spot(…)) にする。
 *    無ければ、代わりの RGB を濃度で薄めた色 (RGB が無ければ墨の濃度)
 * ahFunctions が偽なら、CSS の関数 device-cmyk() (CSS Color 5 §12.1) だけを読む。cmyk() と rgb-icc() は CSS の色の関数に無い
 * アンテナハウスの拡張の書き方 (rgb-icc() は XSL 1.1 §5.10.2 の関数で、CSS には無い) なので、互換の指定のときだけ読む (compatOnlyValue)
 */
export function printColor(v: string, spots?: SpotColors, ahFunctions = true): string | undefined {
  const num = (t: string) => (trimCss(t).endsWith('%') ? parseFloat(t) / 100 : parseFloat(t));
  let m = (ahFunctions ? /(?:device-|(?<![\w-]))cmyk\(([^)]*)\)/i : /\bdevice-cmyk\(([^)]*)\)/i).exec(v);
  if (m) {
    const p = m[1].split('/')[0].split(/[\t\n\f\r ,]+/).filter(Boolean).map(num);
    if (p.length >= 4) return `cmyk(${p.slice(0, 4).join(',')})`;
  }
  m = ahFunctions ? /rgb-icc\(([^)]*)\)/i.exec(v) : null;
  if (!m) return undefined;
  // 引数は位置で読むので、空の引数も残す
  const args = splitTop(m[1], ',', { keepEmpty: true });
  const k = args.findIndex((a) => a.startsWith('#'));
  const rgbArgs = k > 0 ? args.slice(0, k).map((a) => parseFloat(a)) : [];
  const kind = (k >= 0 ? args[k] : '').toLowerCase();
  const rest = k >= 0 ? args.slice(k + 1) : [];
  const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, '0')).join('')}`;
  if (kind === '#cmyk' && rest.length >= 4) return `cmyk(${rest.slice(0, 4).map(num).join(',')})`;
  if (kind === '#grayscale' && rest.length >= 1) return `gray(${num(rest[0])})`;
  if (kind === '#separation' || kind === '#registration') {
    // 特色の名前 (引用符で囲む) と濃度 (省くと 1)
    const quoted = rest.length && /^["']/.test(trimCss(rest[0]));
    const tint = rest.length > (quoted ? 1 : 0) ? num(rest[rest.length - 1]) : 1;
    const t = Number.isFinite(tint) ? tint : 1;
    // 特色の値 (使う人が渡したもの) があれば、特色 (PDF の Separation) にする
    const name = kind === '#separation' && quoted ? unquote(trimCss(rest[0]).replace(/^["']|["']$/g, '')) : undefined;
    const sp = name !== undefined ? spots?.[name] : undefined;
    // 代わりの RGB は、特色の値が無いときの色 (下の行) と同じに濃度を掛けたもの。立体の罫線の明暗の色はこれから作る
    const alt = rgbArgs.length >= 3 ? (rgbArgs.slice(0, 3).map((c) => 255 - t * (255 - c)) as [number, number, number]) : undefined;
    if (name !== undefined && sp) return spotColor(name, t, sp, alt);
    if (alt) return hex(...alt);
    return `cmyk(0,0,0,${t})`;
  }
  return rgbArgs.length >= 3 ? hex(rgbArgs[0], rgbArgs[1], rgbArgs[2]) : undefined;
}

/** 引用符を外す (引用符が無ければそのまま) */
export function unquote(s: string): string {
  const t = trimCss(s);
  return /^(["'])[\s\S]*\1$/.test(t) ? unescapeCss(t.slice(1, -1)) : t;
}

/**
 * アンテナハウスの拡張 (-ah-) のうち、標準の指定に読み替えるもの。値も読み替える
 *  -ah-text-autospace: none → no-autospace、それ以外 (ideograph-alpha など) → normal
 *  -ah-punctuation-trim: none → space-start space-adjacent allow-end (行頭・隣り合う約物・行末のどれも二分にしない。行末は、追込みでは詰める:
 *    アンテナハウスの拡張は製品の動きに合わせるので、space-all (追込みでも行末を詰めない) にしない)、start と行末の指定 (end・allow-end・end-except-fullstop) → trim-both、start だけ → trim-start、
 *    それ以外 (adjacent だけなど) → normal
 *  -ah-text-autospace-width: 和欧間のアキの大きさ (そのまま)
 */
/** -ah-punctuation-trim の値 (start・end・allow-end・end-except-fullstop・adjacent・all・none の組) を text-spacing-trim に読み替える */
function ahPunctuationTrim(v: string): string {
  const t = trimCss(v).toLowerCase().split(/[\t\n\f\r ]+/);
  if (t.includes('none')) return 'space-start space-adjacent allow-end';
  if (t.includes('all')) return 'trim-all';
  const start = t.includes('start');
  const end = t.some((x) => x === 'end' || x === 'allow-end' || x === 'end-except-fullstop');
  return start && end ? 'trim-both' : start ? 'trim-start' : 'normal';
}

export const AH_ALIASES: Record<string, { prop: string; value: (v: string) => string }> = {
  '-ah-text-autospace': { prop: 'text-autospace', value: (v) => (/^none$/i.test(trimCss(v)) ? 'no-autospace' : 'normal') },
  '-ah-hanging-punctuation': { prop: 'hanging-punctuation', value: (v) => v },
  '-ah-line-height-shift-adjustment': { prop: 'line-height-shift-adjustment', value: (v) => trimCss(v).toLowerCase() },
  // XSL の line-stacking-strategy (§7.16.6。font-height は、どの行もブロックの字の高さと半行間で同じ高さにする。継承する)
  '-ah-line-stacking-strategy': { prop: 'line-stacking-strategy', value: (v) => trimCss(v).toLowerCase() },
  '-ah-image-resolution': { prop: 'image-resolution', value: (v) => v },
  '-ah-punctuation-trim': { prop: 'text-spacing-trim', value: ahPunctuationTrim },
  '-ah-text-autospace-width': { prop: 'text-autospace-width', value: (v) => trimCss(v).toLowerCase() },
  // 追込みで詰めてよいアキ (アンテナハウスの axf:text-justify-trim と同じ。継承する。htmlImport の textStyle・textJustifyTrim.ts)
  '-ah-text-justify-trim': { prop: 'text-justify-trim', value: (v) => trimCss(v).toLowerCase() },
  // XSL の linefeed-treatment (§7.16.7。ignore は改行を捨てる。継承する)
  '-ah-linefeed-treatment': { prop: 'linefeed-treatment', value: (v) => trimCss(v).toLowerCase() },
  // text-align の inside・outside (アンテナハウスの拡張の値。下の isPagedDecl) を、-ah-text-align でも読む
  '-ah-text-align': { prop: 'text-align', value: (v) => trimCss(v).toLowerCase() },
  // text-align-last の inside・outside も、-ah-text-align-last でも読む
  '-ah-text-align-last': { prop: 'text-align-last', value: (v) => trimCss(v).toLowerCase() },
  // float の拡張の値 (top・bottom・inside・outside・center・alternate・multicol など。下の isPagedDecl) を、-ah-float でも読む。
  // 接頭辞の付いた名前なので、どのスタイルでも読む (接頭辞の無い float に書いた拡張の値は、互換の指定のときだけ。compatOnlyValue)
  '-ah-float': { prop: 'float', value: (v) => trimCss(v).toLowerCase() },
  // 利用者が足す・外す禁則の文字 (アンテナハウスの拡張。XSL-FO の axf: の同じ名前と同じ。継承する。htmlImport の textStyle・jis.ts の kinsokuOf)
  '-ah-append-non-starter-characters': { prop: 'append-non-starter-characters', value: (v) => v },
  '-ah-except-non-starter-characters': { prop: 'except-non-starter-characters', value: (v) => v },
  '-ah-append-non-end-of-line-characters': { prop: 'append-non-end-of-line-characters', value: (v) => v },
  '-ah-except-non-end-of-line-characters': { prop: 'except-non-end-of-line-characters', value: (v) => v },
  // 縁取り (アンテナハウスの拡張 -ah-text-stroke・-width・-color と、Compat Standard §5.5〜§5.7 の -webkit-text-stroke・-width・-color。
  // どれも継承する。接頭辞の付いた名前なので、どのスタイルでも読む。htmlImport の textStrokeOf)
  '-ah-text-stroke': { prop: 'text-stroke', value: (v) => trimCss(v) },
  '-ah-text-stroke-width': { prop: 'text-stroke-width', value: (v) => trimCss(v) },
  '-ah-text-stroke-color': { prop: 'text-stroke-color', value: (v) => trimCss(v) },
  '-webkit-text-stroke': { prop: 'text-stroke', value: (v) => trimCss(v) },
  '-webkit-text-stroke-width': { prop: 'text-stroke-width', value: (v) => trimCss(v) },
  '-webkit-text-stroke-color': { prop: 'text-stroke-color', value: (v) => trimCss(v) },
};

/** float の値のうち、CSS の値 (CSS 2.1 §9.5.1 の left・right・none、Logical 1 §2.1 の inline-start・inline-end、GCPM 3 §2.4 の footnote) */
const CSS_FLOAT_VALUE = /^(left|right|none|inline-start|inline-end|footnote)$/;
/**
 * アンテナハウスの float の拡張の値の語 (横・縦の位置と、基準の領域)。float: top page・bottom column・multicol top・sidenote など。
 * top・bottom は CSS Page Floats 3 §3.2 (2015 年の最初の公開草案) の float にもあるが、その意味は float-reference (初期値 inline では
 * inline-start・inline-end と同じ) で決まり、Kumiori は float-reference を読まない。ページ・段の上下へ送る組み方はアンテナハウスの
 * float の意味なので、拡張の値として扱う
 */
const AH_FLOAT_WORDS = /^(left|right|none|start|end|inside|outside|center|alternate|top|bottom|before|after|page|column|multicol|sidenote|column-outside)$/;
/** 印刷の色の関数のうち、CSS に無いアンテナハウスの書き方 (cmyk()・rgb-icc())。device-cmyk() は CSS Color 5 §12.1 */
const AH_COLOR_FUNCTION = /(?:\brgb-icc|(?<![\w-])cmyk)\(/i;
/** 印刷の色を自前で読む性質 (isPagedDecl と同じ) */
const PRINT_COLOR_PROP = /^(color|background-color|background|border(-(top|right|bottom|left))?(-color)?)$/;

/**
 * 接頭辞の無い名前 (標準のプロパティ) に書いた、アンテナハウスの拡張の値か。拡張の値なら警告に出す名前、違えば undefined。
 * 標準の名前の意味を変えるので、互換の指定 (--style ah) のときだけ読み、指定の無いときは無効の値として捨てて警告に出す
 * (CSS 2.1 §4.2: 読めない値の宣言は無視する)。接頭辞の付いた名前 (-ah-float・-ah-text-align) に書いた値は、どのスタイルでも読む
 *  - float: CSS の値 (CSS_FLOAT_VALUE) のほかの値 (top・bottom・start・end・inside・outside・center・alternate・multicol・sidenote など)
 *  - width: <数>gr (段組の段と段の間を数える単位。CSS Values 4 の単位に無い)
 *  - text-align: inside・outside (CSS Text 3 §6.1 の値に無い。XSL 1.1 §7.16.9 の値)
 *  - text-autospace: none (CSS Text 4 §8.4 の値に無い。空きを入れない、というアンテナハウスの書き方。CSS の値は no-autospace)
 *  - 色: cmyk()・rgb-icc() (CSS Color 4・5 の関数に無い。標準は device-cmyk())
 */
export function compatOnlyValue(prop: string, value: string): string | undefined {
  const v = stripImportant(value).toLowerCase();
  if (prop === 'float') return isAhFloatValue(v) && !CSS_FLOAT_VALUE.test(v) ? `float: ${v.replace(/[\t\n\f\r ]+/g, ' ')}` : undefined;
  if (prop === 'width') return /\dgr\b/.test(v) ? msg('width: <数>gr', 'width: <number>gr') : undefined;
  if (prop === 'text-align' || prop === 'text-align-last') return /^(inside|outside)$/.test(v) ? `${prop}: ${v}` : undefined;
  if (prop === 'text-autospace') return v === 'none' ? 'text-autospace: none' : undefined;
  if (PRINT_COLOR_PROP.test(prop) && AH_COLOR_FUNCTION.test(v)) return `${prop}: ${/rgb-icc\(/.test(v) ? 'rgb-icc()' : 'cmyk()'}`;
  return undefined;
}

/** || でつないだ組の値 (CSS Values 4 §2.3): 語のすべてがどれかの組に当たり、同じ組の語が 2 つ無い */
function oneOfEach(words: string[], groups: RegExp[]): boolean {
  const used = new Set<number>();
  for (const w of words) {
    const k = groups.findIndex((g, i) => !used.has(i) && g.test(w));
    if (k < 0) return false;
    used.add(k);
  }
  return words.length > 0;
}
/** <autospace> = no-autospace | [ ideograph-alpha || ideograph-numeric || punctuation ] || [ insert | replace ] (CSS Text 4 §8.4) */
const isAutospace = (ws: string[]) => (ws.length === 1 && ws[0] === 'no-autospace') || oneOfEach(ws, [/^ideograph-alpha$/, /^ideograph-numeric$/, /^punctuation$/, /^(insert|replace)$/]);
/**
 * text-spacing-trim の値を、行頭・隣り合う約物・行末の 3 つの位置ごとの組み方にしたもの (CSS Text 4 §8.5 の計算値:
 * auto か trim-all の 1 語か、行頭 (start)・隣り合う所 (adjacent)・行末 (end) の位置ごとの 3 語)
 *  - start: space (space-start: 始め括弧類を全角)・trim (trim-start: 二分)・first (space-first: 段落の 1 行目と強制改行の後の行は全角、ほかは二分)
 *  - adjacent: trim (trim-adjacent: 隣り合う約物のアキを詰める)・space (space-adjacent: 詰めない)
 *  - end: allow (allow-end: 入らないときだけ二分)・trim (trim-end: 二分)・space (space-end: 全角)
 *  - all: trim-all (位置・前後の字によらず、全角の括弧類・中点類を二分。§8.5.2)
 */
export type SpacingTrim = { all: true } | { all?: false; start: 'space' | 'trim' | 'first'; adjacent: 'space' | 'trim'; end: 'space' | 'trim' | 'allow' };
/**
 * <spacing-trim> を読む (CSS Text 4 §8.5。編集者草案の文法):
 *   [ trim-start | space-start | space-first ] || [ trim-adjacent | space-adjacent ] || [ trim-end | space-end | allow-end ] | trim-both | space-all | trim-all
 * 省いた位置は trim-start trim-adjacent allow-end の値になる。normal (初期値) は space-start trim-adjacent allow-end。
 * 勧告候補より前の草案 (www.w3.org/TR) の値 (space-all | normal | space-first | trim-start | trim-both | trim-all) は、この文法の中にある。
 * 読めない値・auto は undefined (auto は、利用者エージェントが選ぶ値。Kumiori は初期値の normal と同じに組む)
 */
export function parseSpacingTrim(value: string): SpacingTrim | undefined {
  const ws = trimCss(value).toLowerCase().split(/[\t\n\f\r ]+/).filter(Boolean);
  if (ws.length === 1) {
    const w = ws[0];
    if (w === 'trim-all') return { all: true };
    if (w === 'normal') return { start: 'space', adjacent: 'trim', end: 'allow' };
    if (w === 'space-all') return { start: 'space', adjacent: 'space', end: 'space' };
    if (w === 'trim-both') return { start: 'trim', adjacent: 'trim', end: 'trim' };
  }
  const groups = [/^(trim|space)-start$|^space-first$/, /^(trim|space)-adjacent$/, /^(trim|space)-end$|^allow-end$/];
  if (!oneOfEach(ws, groups)) return undefined;
  const at = (g: number) => ws.find((w) => groups[g].test(w));
  const st = at(0), ad = at(1), en = at(2);
  return {
    start: st === 'space-start' ? 'space' : st === 'space-first' ? 'first' : 'trim',
    adjacent: ad === 'space-adjacent' ? 'space' : 'trim',
    end: en === 'trim-end' ? 'trim' : en === 'space-end' ? 'space' : 'allow',
  };
}
/** <spacing-trim> の 1 つの値か (text-spacing の中の語を見分ける) */
export const SPACING_TRIM_WORD = /^(space-all|normal|trim-both|trim-all|(trim|space)-(start|adjacent|end)|space-first|allow-end)$/;

/**
 * 自前で読む宣言 (isPagedDecl) のうち、値の文法の決まっている性質の値が、その文法に合うか。合わない値の宣言は、無効の宣言として
 * 捨てる (前の宣言を打ち消さない。CSS 2.1 §4.2) し、@supports にも対応していないと答える (Conditional 3 §6.1)。
 * ここで扱わない性質 (string-set・bookmark-label・content・image-resolution・接頭辞の付いた -ah-* など) は、いつも真。
 * 大域のキーワード (inherit など) は真。アンテナハウス互換のスタイルのときは、この検査をしない (拡張の値を含む宣言を、これまでどおり読む)
 */
export function validPagedValue(prop: string, value: string): boolean {
  const v = stripImportant(value).toLowerCase();
  if (/^(inherit|initial|unset|revert|revert-layer)$/.test(v)) return true;
  const ws = v.split(/[\t\n\f\r ]+/).filter(Boolean);
  switch (prop) {
    case 'footnote-policy':
      // auto | line | block (CSS GCPM 3 §2.8)
      return /^(auto|line|block)$/.test(v);
    case 'footnote-display':
      // block | inline | compact (CSS GCPM 3 §2.3)
      return /^(block|inline|compact)$/.test(v);
    case 'page':
      // auto | <custom-ident> (CSS Paged Media 3 §10.1 Using Named Pages)
      return ws.length === 1 && /^(--|-?[a-z_\u0080-\uffff])[-\w\u0080-\uffff]*$/i.test(ws[0]);
    case 'bookmark-level':
      // none | <integer [1,∞]> (CSS Content 3 §6.1 / GCPM 3)
      return v === 'none' || (/^\+?\d+$/.test(v) && parseInt(v, 10) >= 1);
    case 'bookmark-state':
      // open | closed (CSS Content 3 §6.3)
      return v === 'open' || v === 'closed';
    case 'text-autospace':
      // normal | <autospace> | auto (CSS Text 4 §8.4)
      return v === 'normal' || v === 'auto' || isAutospace(ws);
    case 'text-spacing-trim':
      // <spacing-trim> | auto (CSS Text 4 §8.5)。初期値の normal も読む
      return v === 'auto' || parseSpacingTrim(v) !== undefined;
    case 'text-spacing': {
      // none | auto | <spacing-trim> || <autospace> (CSS Text 4 §8.6)
      if (v === 'none' || v === 'auto') return true;
      const trims = ws.filter((w) => SPACING_TRIM_WORD.test(w));
      const rest = ws.filter((w) => !SPACING_TRIM_WORD.test(w));
      // (normal は <spacing-trim> の語。<autospace> に normal は無い)
      return (trims.length === 0 || parseSpacingTrim(trims.join(' ')) !== undefined) && (rest.length === 0 ? trims.length > 0 : isAutospace(rest));
    }
    case 'hanging-punctuation':
      // none | [ first || [ force-end | allow-end ] || last ] (CSS Text 3 §8.2)
      return v === 'none' || oneOfEach(ws, [/^first$/, /^(force-end|allow-end)$/, /^last$/]);
    case 'ruby-position':
      // [ alternate || [ over | under ] ] | inter-character (CSS Ruby 1 §4.1)
      return v === 'inter-character' || oneOfEach(ws, [/^alternate$/, /^(over|under)$/]);
    case 'ruby-align':
      // start | center | space-between | space-around (CSS Ruby 1 §4.3)
      return /^(start|center|space-between|space-around)$/.test(v);
    case 'ruby-merge':
      // separate | merge | auto (CSS Ruby 1 §4.2)
      return /^(separate|merge|auto)$/.test(v);
    case 'ruby-overhang':
      // auto | none (CSS Ruby 1 §5.1)
      return /^(auto|none)$/.test(v);
    case 'text-combine-upright':
      // none | all | [ digits <integer [2,4]>? ] (CSS Writing Modes 4 §9.1: 2〜4 の外の整数は不正)
      return v === 'none' || v === 'all' || (ws[0] === 'digits' && (ws.length === 1 || (ws.length === 2 && /^\+?[234]$/.test(ws[1]))));
    case 'string-set':
      // none | [ <custom-ident> <content-list> ]# (CSS GCPM 3 §1.1.1)
      return v === 'none' || splitTopLevelCommas(stripImportant(value)).every((part) => {
        const w = contentWords(part);
        return w.length >= 2 && /^-?[a-z_\u0080-\uffff][-\w\u0080-\uffff]*$/i.test(w[0]) && w[0].toLowerCase() !== 'none' && w.slice(1).every(contentListWord);
      });
    case 'bookmark-label': {
      // <content-list> (CSS GCPM 3 §5.2・CSS Content 3 §6.2)
      const w = contentWords(stripImportant(value));
      return w.length > 0 && w.every(contentListWord);
    }
    case 'image-resolution':
      // [ from-image || <resolution> ] && snap? (CSS Images 4 §6.1)
      return oneOfEach(ws, [/^from-image$/, /^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?(dpi|dpcm|dppx|x)$/, /^snap$/]) && ws.some((w) => w !== 'snap');
    case 'line-height-shift-adjustment':
      // consider-shifts | disregard-shifts (CSS Inline 3 の旧案・XSL 1.1 §7.16.6)
      return /^(consider-shifts|disregard-shifts)$/.test(v);
    case 'alignment-baseline':
      // baseline | text-bottom | alphabetic | ideographic | middle | central | mathematical | text-top (CSS Inline 3 §4.2.2)。
      // SVG 1.1 §10.9.2 の値 (auto・before-edge・text-before-edge・after-edge・text-after-edge・hanging) も、古い値として受け付ける
      return /^(baseline|text-bottom|alphabetic|ideographic|middle|central|mathematical|text-top|auto|before-edge|text-before-edge|after-edge|text-after-edge|hanging)$/.test(v);
  }
  return true;
}

/** 値をカンマで分ける (括弧・文字列の中では分けない) */
function splitTopLevelCommas(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (let k = 0; k < value.length; k++) {
    const c = value[k];
    if (c === '"' || c === "'") {
      let j = k + 1;
      while (j < value.length && value[j] !== c) j += value[j] === '\\' ? 2 : 1;
      cur += value.slice(k, j + 1);
      k = j;
    } else if (c === '(') (depth++, (cur += c));
    else if (c === ')') (depth--, (cur += c));
    else if (c === ',' && depth <= 0) (out.push(trimCss(cur)), (cur = ''));
    else cur += c;
  }
  out.push(trimCss(cur));
  return out;
}
/** 値を語 (文字列・関数・語) に分ける (括弧・文字列の中では分けない) */
function contentWords(value: string): string[] {
  const out: string[] = [];
  const re = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[-\w\u0080-\uffff]+\((?:[^()"']|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\([^()]*\))*\)|[^\t\n\f\r "'()]+|[^\t\n\f\r ]/gy;
  const s = trimCss(value);
  for (let k = 0; k < s.length; ) {
    if (/[\t\n\f\r ]/.test(s[k])) {
      k++;
      continue;
    }
    re.lastIndex = k;
    const m = re.exec(s);
    if (!m) return ['('];
    out.push(m[0]);
    k = re.lastIndex;
  }
  return out;
}
/** <content-list> の 1 つの語 (CSS GCPM 3 §1.1.1・CSS Content 3 §2.1): 文字列・counter()・counters()・content()・attr()・string() と引用符の語 */
function contentListWord(w: string): boolean {
  if (/^["']/.test(w)) return w.length >= 2 && w[w.length - 1] === w[0];
  if (/^(open-quote|close-quote|no-open-quote|no-close-quote)$/i.test(w)) return true;
  return /^(counter|counters|content|attr|string|target-counter|target-counters|target-text|leader)\(.*\)$/is.test(w);
}

/** float の値が、自前で読む語 (footnote と、アンテナハウスの拡張の語) だけから成るか */
function isAhFloatValue(v: string): boolean {
  const ws = v.split(/[\t\n\f\r ]+/).filter(Boolean);
  return ws.length > 0 && ws.every((w) => w === 'footnote' || AH_FLOAT_WORDS.test(w));
}

/** 宣言のうち、ブラウザが確定させない (知らない) 値を持つもの。要素に当てはめて読む */
export function isPagedDecl(prop: string, value: string): boolean {
  if (prop === 'string-set' || prop === 'page' || prop === 'bookmark-level' || prop === 'bookmark-label' || prop === 'bookmark-state') return true;
  // 脚注が入らないときの扱い (CSS GCPM 3 §2.8。auto | line | block。継承しない)
  // 脚注の置き方 (CSS GCPM 3 §2.3。block | inline | compact。継承しない)。
  // どちらも、どの値でも自前で読む宣言にする (値は validPagedValue で確かめる。読めない値を、知らないプロパティでなく読めない値として警告する)
  if (prop === 'footnote-policy' || prop === 'footnote-display') return true;
  // アンテナハウスの拡張の長さの単位 gr (段組の段・段の間の幅。float: multicol の幅) は、ブラウザが読めないので自前で読む
  // (アンテナハウス互換のスタイルのときだけ使う。compatOnlyValue)
  if (prop === 'width' && /\dgr\b/i.test(value)) return true;
  if (prop === 'position') return /running\(/i.test(value);
  // text-align の inside・outside: アンテナハウスの拡張の値 (ページのノドの側・小口の側にそろえる。XSL 1.1 §7.16.9 の値)。
  // CSS Text 3 §6.1 の text-align には無いので、カスケードは無効の値として捨てる。自前で読み、-ah-text-align に書いたものと、
  // アンテナハウス互換のスタイルのときの text-align に書いたものだけ使う (compatOnlyValue・HtmlImportOptions.textAlignInsideOutsideAh)
  // text-align-last も同じ (XSL 1.1 §7.16.10 の text-align-last の inside・outside)
  if (prop === 'text-align' || prop === 'text-align-last') return /^(inside|outside)$/i.test(trimCss(value));
  // float は left / right / none 以外 (footnote・アンテナハウスの top / bottom / center / alternate など) を自前で読む。
  // アンテナハウスの拡張の値は、-ah-float に書いたものと、アンテナハウス互換のスタイルのときの float に書いたものだけ使う (compatOnlyValue)
  // (知らない語を含む値 (float: zzz) は読まない。@supports にも対応していないと答える)
  if (prop === 'float') return !/^(left|right|none|inline-start|inline-end)$/i.test(trimCss(value)) && isAhFloatValue(trimCss(value).toLowerCase());
  // 和文組版の指定 (ブラウザによっては知らない。継承するので、祖先をたどって読む)
  if (prop === 'text-autospace' || prop === 'text-spacing-trim' || prop === 'text-spacing' || prop === 'hanging-punctuation') return true;
  // ルビの配置 (CSS Ruby 1 §4・§5.1。指定の有無を見分けるために、自前で読む。継承するので、祖先をたどって読む)
  if (prop === 'ruby-position' || prop === 'ruby-align' || prop === 'ruby-merge' || prop === 'ruby-overhang') return true;
  // ブラウザが読めない色 (印刷の CMYK・特色)
  if ((prop === 'color' || prop === 'background-color' || prop === 'background') && /(?:\b(device-cmyk|rgb-icc)|(?<![\w-])cmyk)\(/i.test(value)) return true;
  // 罫線の印刷の色 (border・border-color・border-<辺>・border-<辺>-color)
  if (/^border(-(top|right|bottom|left))?(-color)?$/.test(prop) && /(?:\b(device-cmyk|rgb-icc)|(?<![\w-])cmyk)\(/i.test(value)) return true;
  if (AH_ALIASES[prop] || prop === 'image-resolution' || prop === 'line-height-shift-adjustment') return true;
  // アンテナハウスの画像の中身の大きさ (fo の content-width / content-height と同じ)
  if (prop === '-ah-content-width' || prop === '-ah-content-height') return true;
  // アンテナハウスの行グリッド
  if (prop === '-ah-baseline-grid') return true;
  // アンテナハウスの -ah-display-align (XSL 1.1 §7.14.4 の display-align: 高さの決まった箱の中での内容の上下の揃え)
  if (prop === '-ah-display-align') return true;
  // アンテナハウスの -ah-lang (要素の言語。XSL 1.1 §7.9.2 の language と同じ)
  if (prop === '-ah-lang') return true;
  // アンテナハウスの -ah-last-line-end-indent (XSL 1.1 §7.16.3 の last-line-end-indent)
  if (prop === '-ah-last-line-end-indent') return true;
  // アンテナハウスのフロートの拡張のうち、横の位置 (-ah-float-x) と、それを読むかを決める縦の位置 (-ah-float-y)
  if (prop === '-ah-float-x' || prop === '-ah-float-y') return true;
  // アンテナハウスの段間罫の長さ・揃え・表示
  if (prop === '-ah-column-rule-length' || prop === '-ah-column-rule-align' || prop === '-ah-column-rule-display') return true;
  // 行の中の揃え (CSS Inline 3 の alignment-baseline・アンテナハウスの -ah-alignment-baseline)
  if (prop === 'alignment-baseline' || prop === '-ah-alignment-baseline') return true;
  if (prop === 'text-combine-upright') return /digits/i.test(value);
  if (prop === 'content') return /(target-counters?|target-text|leader|string|element)\(|counter\([\t\n\f\r ]*pages?[\t\n\f\r ]*[,)]/i.test(value);
  return false;
}

/**
 * counter() の書式 (list-style-type) で数を文字にする。書式の範囲の外の数は、fallback の decimal で表す
 * (Counter Styles 3 §2 の手順 2・§3.5 の range・§3.7 の fallback。定義済みの書式の範囲は §6.1・§6.2):
 * lower-roman・upper-roman は 1〜3999、lower-alpha・upper-alpha (alphabetic) は 1 以上、cjk-decimal は 0 以上。
 * 範囲に限りの無い numeric (decimal-leading-zero・full-width-decimal) の負の数は、絶対値の表記の前に負の符号 (-) を付ける (§2 の手順 3・5)
 */
export function counterText(type: string, n: number): string {
  const inRange = (min: number, max = Infinity) => Number.isInteger(n) && n >= min && n <= max;
  switch (type) {
    case 'lower-alpha':
    case 'lower-latin':
    case 'upper-alpha':
    case 'upper-latin':
      if (!inRange(1)) return String(n);
      break;
    case 'lower-roman':
    case 'upper-roman':
      if (!inRange(1, 3999)) return String(n);
      break;
    case 'cjk-decimal':
      if (!inRange(0)) return String(n);
      break;
    case 'full-width-decimal':
      if (n < 0) return `-${counterText(type, -n)}`;
      break;
  }
  const alpha = (k: number, upper: boolean) => {
    let s = '';
    for (let x = k; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(((x - 1) % 26) + (upper ? 65 : 97)) + s;
    return s;
  };
  const roman = (k: number) => {
    const t: Array<[number, string]> = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
    // 千の位の m を並べた表記が長すぎる数は、10 進で書く (Counter Styles 3 §2: 長すぎる表記は代わりの書式にしてよい。MAX_COUNTER_LENGTH)
    if (k / 1000 > MAX_COUNTER_LENGTH - 12) return String(k);
    let s = '';
    let x = k;
    for (const [v, r] of t) while (x >= v) (s += r), (x -= v);
    return s;
  };
  switch (type) {
    case 'none':
      return '';
    case 'disc':
      return '•';
    case 'circle':
      return '◦';
    case 'square':
      return '▪';
    // 開閉の印 (Counter Styles 3 §6.3 の例の字。左から右への書字の向き)
    case 'disclosure-open':
      return '▾';
    case 'disclosure-closed':
      return '▸';
    case 'decimal-leading-zero':
      return String(n).padStart(2, '0');
    case 'lower-alpha':
    case 'lower-latin':
      return alpha(n, false);
    case 'upper-alpha':
    case 'upper-latin':
      return alpha(n, true);
    case 'lower-roman':
      return roman(n);
    case 'upper-roman':
      return roman(n).toUpperCase();
    case 'cjk-decimal':
      return [...String(n)].map((d) => '〇一二三四五六七八九'[+d]).join('');
    case 'full-width-decimal':
      return [...String(n)].map((d) => '０１２３４５６７８９'[+d]).join('');
    default:
      return String(n);
  }
}

/** counter(page, 書式) の書式 → Kumiori のページ番号の書式 (pageNumberFormat) */
export function pageNumberFormatOf(type: string | undefined): string | undefined {
  switch (type) {
    case 'lower-roman':
      return 'i';
    case 'upper-roman':
      return 'I';
    case 'lower-alpha':
    case 'lower-latin':
      return 'a';
    case 'upper-alpha':
    case 'upper-latin':
      return 'A';
    case 'decimal-leading-zero':
      return '01';
    case 'cjk-decimal':
      return '一';
    case 'full-width-decimal':
      return '１';
    default:
      return undefined;
  }
}

// 入力の名前 (プロパティ・値・属性の値) で引く定数の表は、原型を持たないものにする: 原型があると、constructor・__proto__・toString などの名前で
// Object.prototype の関数を拾い、30 バイトほどの入力 (p { constructor: 1 }) で、文書の全体が TypeError で組めなくなる
for (const t of [AH_ALIASES]) Object.setPrototypeOf(t, null);
