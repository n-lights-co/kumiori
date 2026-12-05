/**
 * cssCascade — ブラウザを経由せずに CSS を解釈し、要素ごとの計算値を返す (htmlImport の StyleSource の代わり)。
 *
 *  ① 規則を集める: 既定のスタイルシート (HTML_UA_CSS) → 文書の CSS → style 属性。HTML の属性による指定 (img の width など) も読む
 *  ② カスケード: !important・出どころ (既定 < 作成者 < style 属性。!important は逆順)・詳細度・書いた順で、性質ごとに勝つ宣言を決める。
 *     一括指定 (margin・border・background・font など) は個別の性質に分けてから比べる。読めない値の宣言は捨てる (前の宣言が残る)
 *  ③ 計算値: 継承・初期値・inherit / initial / unset、var()、長さ (em・rem・%・vw・calc() など) を px に、色を rgb() にする。
 *     値の形はブラウザの getComputedStyle に合わせる (htmlImport はブラウザの値と同じように読む)
 *
 * レイアウトはしないので、幅・高さが auto の要素の寸法 (ブラウザが返す使用値) は返さない (auto のまま)。
 * 百分率の幅・余白は、包含ブロックの幅を親から順に見積もって px にする。
 */
import type { FontSizeAdjust } from './types';
import { parseImageOrientation } from './exifOrientation';
import { cssNestLimit, limits, limitsKey } from './limits';
import { MAX_VAR_LENGTH, spendVarChars, parseCss, parseSpacingTrim, setSupportsDecl, serializeCssString, splitDecls, unescapeCss, validPagedValue, type ParsedCss } from './htmlPaged';
import { parseGridAreas, parseGridLine } from './gridPlacement';
import { fmtColor, GRID_REPEAT, splitWords, gridTrackListInvalid, parseColor, replaceUrls, resolveLightDark, splitTop, stripImportant, UNIT_PX, type RGBA } from './cssText';
import { parseVariationSettings } from './fontVariation';
import { UNSUPPORTED_CSS_PROPERTIES, UNSUPPORTED_CSS_VALUES } from './cssUnsupported';
import { is3dTransformValue } from './cssTransform';
import { isShapeOutsideValue } from './shapeOutside';
import { asciiLower, createSelectorMemo, matches, matchesAbove, matchesRightmost, namespaceKey, parentDecides, parseSelectorList, selectorIndex, selectorListParts, setDocumentMode, splitsAtParent, type Selector } from './cssSelector';
import type { StyleSource } from './htmlImport';
import { addSelectorDeps, diffDomShapes, domShape, type DomShape, type SelectorDeps } from './cascadeReuse';
import { blockLevelDisplay, bodyPageSwitchHolder, ownPageName, pageSwitchBox, pageSwitchHolder } from './pageFlow';
import { maxOf, minOf, pushAll } from './arrayLoop';
import { trimCss, trimCssEnd, trimCssStart } from './whitespace';

/** 計算値を持つ疑似要素 */
type PseudoName = 'before' | 'after' | 'first-letter' | 'first-line' | 'marker';

/**
 * HTML の既定のスタイルシート。
 *
 * 前半は、HTML Living Standard (WHATWG) の 15 章「Rendering」の CSS (15.3〜15.5) による
 * (https://html.spec.whatwg.org/multipage/rendering.html 、2026-11-04 取得)。
 * Copyright © WHATWG (Apple, Google, Mozilla, Microsoft)。ソースコードに取り込んだ部分は BSD 3-Clause License
 * (THIRD_PARTY_NOTICES.md の 5 節)。
 * 仕様の CSS のうち、組版に効かないもの (:hover などの動的な疑似クラス・::backdrop・フォームの部品の appearance・
 * ISO-8859-8 の文書の規則) は除いた。
 * 文書の互換モード (quirks mode) の規則は、Kumiori が互換モードを判定しないので入れていない。
 * 文章で書かれた規則のうち、CSS で書けるものは CSS で書いた (center 要素)。
 * th の text-align: center (親の text-align が初期値のときだけ) と、閉じた details の中身を隠すことは、カスケードの中で行う。
 * ol・ul・menu の counter-reset: list-item は、htmlImport が start・reversed とまとめて行う。
 *
 * 後半は、仕様に値の決まりの無い部分の既定 (Chrome の既定のうち組版に効くもの): フォームの部品の字の大きさ・書体・余白・背景、
 * ルビの注釈の字の大きさなど。
 *
 * 後半のうちルビの規則 (rb の white-space と、rtc・rt の字の大きさなど) は、CSS Ruby 1 の付録 A.1 の既定のスタイルシートを写したもの
 * (https://www.w3.org/TR/css-ruby-1/#default-stylesheet 、取得した版は https://www.w3.org/TR/2022/WD-css-ruby-1-20221231/ )。
 * This software includes material copied from or derived from CSS Ruby Annotation Layout Module Level 1 (https://www.w3.org/TR/2022/WD-css-ruby-1-20221231/).
 * Copyright © 2022 W3C® (MIT, ERCIM, Keio, Beihang).
 * (ライセンスの本文は THIRD_PARTY_NOTICES.md の 8 節)
 */
export const HTML_UA_CSS = `
/* 15.3.1 Hidden elements */
area, base, basefont, datalist, head, link, meta, noembed, noframes, param, rp, script, style, template, title { display: none; }
[hidden]:not([hidden=until-found i]):not(embed) { display: none; }
[hidden=until-found i]:not(embed) { content-visibility: hidden; }
embed[hidden] { display: inline; height: 0; width: 0; }
input[type=hidden i] { display: none !important; }

/* 15.3.2 The page */
html, body { display: block; }
/* body の余白 8px は、仕様では属性 (marginheight など) による指定の既定。印刷向けの既定のスタイルで打ち消せるように、ここに置く */
body { margin: 8px; }

/* 15.3.3 Flow content */
address, blockquote, center, dialog, div, figure, figcaption, footer, form, header, hr, legend, listing, main, p, plaintext, pre, search, xmp { display: block; }
blockquote, figure, listing, p, plaintext, pre, xmp { margin-block: 1em; }
blockquote, figure { margin-inline: 40px; }
address { font-style: italic; }
listing, plaintext, pre, xmp { font-family: monospace; white-space: pre; }
dialog:not([open]) { display: none; }
dialog { position: absolute; inset-inline-start: 0; inset-inline-end: 0; width: fit-content; height: fit-content; margin: auto; border: solid; padding: 1em; background-color: Canvas; color: CanvasText; }
[popover]:not(:popover-open):not(dialog[open]) { display: none; }
dialog:popover-open { display: block; }
[popover] { position: fixed; inset: 0; width: fit-content; height: fit-content; margin: auto; border: solid; padding: 0.25em; overflow: auto; color: CanvasText; background-color: Canvas; }
slot { display: contents; }
/* center 要素は、中の字と子孫の箱を中央にそろえる (15.3.3 の文章) */
center { text-align: -webkit-center; }

/* 15.3.4 Phrasing content */
cite, dfn, em, i, var { font-style: italic; }
b, strong { font-weight: bolder; }
code, kbd, samp, tt { font-family: monospace; }
big { font-size: larger; }
small { font-size: smaller; }
sub { vertical-align: sub; }
sup { vertical-align: super; }
sub, sup { line-height: normal; font-size: smaller; }
ruby { display: ruby; }
rt { display: ruby-text; }
:link { color: #0000EE; }
:link { text-decoration: underline; }
mark { background: yellow; color: black; }
abbr[title], acronym[title] { text-decoration: dotted underline; }
ins, u { text-decoration: underline; }
del, s, strike { text-decoration: line-through; }
q::before { content: open-quote; }
q::after { content: close-quote; }
nobr { white-space: nowrap; }
nobr wbr { white-space: normal; }

/* 15.3.5 Bidirectional text */
[dir]:dir(ltr), bdi:dir(ltr), input[type=tel i]:dir(ltr) { direction: ltr; }
[dir]:dir(rtl), bdi:dir(rtl) { direction: rtl; }

address, blockquote, center, div, figure, figcaption, footer, form, header, hr,
legend, listing, main, p, plaintext, pre, summary, xmp, article, aside,
:heading, hgroup, nav, search, section, table, caption, colgroup, col, thead,
tbody, tfoot, tr, td, th, dir, dd, dl, dt, menu, ol, ul, li, bdi, output,
[dir=ltr i], [dir=rtl i], [dir=auto i] {
  unicode-bidi: isolate; 
}

bdo, bdo[dir] { unicode-bidi: isolate-override; } 

input[dir=auto i]:is([type=search i], [type=tel i], [type=url i],
[type=email i]), textarea[dir=auto i], pre[dir=auto i] {
  unicode-bidi: plaintext;
}

/* 15.3.6 Sections and headings */
article, aside, :heading, hgroup, nav, section { display: block; }
:heading { font-weight: bold; }
:heading(1) { margin-block: 0.67em; font-size: 2.00em; }
:heading(2) { margin-block: 0.83em; font-size: 1.50em; }
:heading(3) { margin-block: 1.00em; font-size: 1.17em; }
:heading(4) { margin-block: 1.33em; font-size: 1.00em; }
:heading(5) { margin-block: 1.67em; font-size: 0.83em; }
:heading(6, 7, 8, 9) { font-size: 0.67em; margin-block: 2.33em; }

/* 15.3.7 Lists */
dir, dd, dl, dt, menu, ol, ul { display: block; }
li { display: list-item; text-align: match-parent; }
dir, dl, menu, ol, ul { margin-block: 1em; }
:is(dir, dl, menu, ol, ul) :is(dir, dl, menu, ol, ul) { margin-block: 0; }
dd { margin-inline-start: 40px; }
dir, menu, ol, ul { padding-inline-start: 40px; }
ol { list-style-type: decimal; }
dir, menu, ul { list-style-type: disc; }
:is(dir, menu, ol, ul) :is(dir, menu, ul) { list-style-type: circle; }
:is(dir, menu, ol, ul) :is(dir, menu, ol, ul) :is(dir, menu, ul) { list-style-type: square; }

/* 15.3.8 Tables */
table { display: table; }
caption { display: table-caption; }
colgroup, colgroup[hidden] { display: table-column-group; }
col, col[hidden] { display: table-column; }
thead, thead[hidden] { display: table-header-group; }
tbody, tbody[hidden] { display: table-row-group; }
tfoot, tfoot[hidden] { display: table-footer-group; }
tr, tr[hidden] { display: table-row; }
td, th { display: table-cell; }
colgroup[hidden], col[hidden], thead[hidden], tbody[hidden], tfoot[hidden], tr[hidden] { visibility: collapse; }
table { box-sizing: border-box; border-spacing: 2px; border-collapse: separate; text-indent: initial; }
td, th { padding: 1px; }
th { font-weight: bold; }
caption { text-align: center; }
thead, tbody, tfoot, table > tr { vertical-align: middle; }
tr, td, th { vertical-align: inherit; }
thead, tbody, tfoot, tr { border-color: inherit; }
table:is([rules=none i], [rules=groups i], [rules=rows i], [rules=cols i], [rules=all i], [frame=void i], [frame=above i], [frame=below i], [frame=hsides i], [frame=lhs i], [frame=rhs i], [frame=vsides i], [frame=box i], [frame=border i]),
table:is([rules=none i], [rules=groups i], [rules=rows i], [rules=cols i], [rules=all i]) > tr > :is(td, th),
table:is([rules=none i], [rules=groups i], [rules=rows i], [rules=cols i], [rules=all i]) > :is(thead, tbody, tfoot) > tr > :is(td, th) { border-color: black; }
:is(table, thead, tbody, tfoot, tr) > form { display: none !important; }

/* 15.3.10 Form controls */
input, button, textarea { letter-spacing: initial; word-spacing: initial; line-height: initial; }
input, select, button, textarea { text-transform: initial; text-indent: initial; text-shadow: initial; }
input, select, textarea { text-align: initial; }
input:is([type=reset i], [type=button i], [type=submit i]), button { text-align: center; }
input, button { display: inline-block; }
input:is([type=radio i], [type=checkbox i], [type=reset i], [type=button i], [type=submit i], [type=color i], [type=search i]), select, button { box-sizing: border-box; }
textarea { white-space: pre-wrap; }

/* 15.3.11 The hr element */
hr { color: gray; border-style: inset; border-width: 1px; margin-block: 0.5em; margin-inline: auto; overflow: hidden; }

/* 15.3.12 The fieldset and legend elements */
fieldset { display: block; margin-inline: 2px; border: groove 2px ThreeDFace; padding-block: 0.35em 0.625em; padding-inline: 0.75em; min-inline-size: min-content; }
legend { padding-inline: 2px; }

/* 15.4.1 Embedded content */
iframe { border: 2px inset; }
video { object-fit: contain; }

/* 15.5.5 The details and summary elements */
details, summary { display: block; }
details > summary:first-of-type { display: list-item; counter-increment: list-item 0; list-style: disclosure-closed inside; }
details[open] > summary:first-of-type { list-style-type: disclosure-open; }

/* 15.5.13 The marquee element */
marquee { display: inline-block; text-align: initial; }

/* 15.5.16 The select element */
option { display: block; }
optgroup { display: block; font-weight: bolder; }
select { letter-spacing: initial; word-spacing: initial; line-height: initial; }
select { display: inline-block; }

/* ここから、仕様に値の決まりの無い部分の既定 (Chrome の既定のうち組版に効くもの) */
ruby { text-indent: 0; } rt { text-align: start; }

/* CSS Ruby 1 の付録 A.1 (ルビを組む UA の既定のスタイルシート。https://www.w3.org/TR/css-ruby-1/#default-stylesheet)。
   台湾の注音 (bopomofo) の 30% の規則は、セレクタの並びの終わりに , があって無効な規則なので入れない。
   rbc・rtc・rb の display (ruby-base-container・ruby-text-container・ruby-base) も入れない: Kumiori の読める display の語 (KEYWORDS) に無く、
   書いても宣言ごと捨てられる (3 つとも inline のまま。ルビの組み立ては htmlImport が要素の名前 rb・rt・rtc で行う) */
rb   { white-space: nowrap; }
ruby, rb, rt, rbc, rtc { unicode-bidi: isolate; }
rtc, rt {
  font-variant-east-asian: ruby;
  text-justify: ruby;
  text-emphasis: none;
  white-space: nowrap;
  line-height: 1; }
rtc, :not(rtc) > rt {
  font-size: 50%; }
/* CSS Text Decoration 3 の付録 B (UA の既定のスタイルシート。https://www.w3.org/TR/css-text-decor-3/#default-stylesheet) のうち、
   言語ごとの圏点の位置: 中国語は字の下 (縦書きは右)、日本語・韓国語は字の上 (clreq §5.3.1 の着重号) */
:root:lang(zh), [lang|=zh] { text-emphasis-position: under right; }
[lang|=ja], [lang|=ko] { text-emphasis-position: over right; }
/* CSS Inline 3 §7.4.1 (UA の既定のスタイルシート): 言語ごとの、最初の字 (initial-letter) を合わせる位置 */
[lang]:lang(zh, ja, ko, ii) { initial-letter-align: ideographic; }
[lang]:lang(hi, mr, ne, pi, kok, brx, mai, sd, sa) { initial-letter-align: hanging; }
[lang]:lang('*-Latn', '*-Cyrl') { initial-letter-align: alphabetic; }
[lang]:lang('*-Hani', '*-Hant', '*-Hans') { initial-letter-align: ideographic; }
input, textarea, select, button { font-size: 13.3333px; }
input { padding: 1px 2px; } textarea { padding: 2px; }
input, textarea, select { background-color: white; }
input, select, button { font-family: Arial; } textarea { font-family: monospace; }
input[type="submit"], input[type="button"], input[type="reset"], button { padding: 1px 6px; white-space: pre; background-color: rgb(239, 239, 239); }
textarea { display: inline-block; }
`;

/**
 * 互換モード (quirks mode) の文書の既定のスタイル (HTML Living Standard の 15 章の「In quirks mode」の規則。2026-11-04 取得)。
 * Copyright © WHATWG (Apple, Google, Mozilla, Microsoft)。ソースコードに取り込んだ部分は BSD 3-Clause License (THIRD_PARTY_NOTICES.md の 5 節)
 */
export const QUIRKS_UA_CSS = `
/* 15.3.3 */ form { margin-block-end: 1em; }
/* 15.3.7 */ li { list-style-position: inside; }
li :is(dir, menu, ol, ul) { list-style-position: outside; }
:is(dir, menu, ol, ul) :is(dir, menu, ol, ul, li) { list-style-position: unset; }
/* 15.3.8 */ table { font-weight: initial; font-style: initial; font-variant: initial; font-size: initial; line-height: initial; white-space: initial; text-align: initial; }
/* 15.3.10 */ input:not([type=image i]), textarea { box-sizing: border-box; }
/* 15.4.2 */ img[align=left i] { margin-right: 3px; }
img[align=right i] { margin-left: 3px; }
`;

/** 先頭の # を省いた 16 進の色 (color: ff0000 など) を認める性質 (CSS Color 4 の付録 B。Quirks Mode §3.1) */
const QUIRKY_COLOR_PROPS = new Set(['background-color', 'border-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'color']);
/** 単位の無い長さを認める性質 (CSS Values 4 の付録 C。Quirks Mode §3.2) */
const QUIRKY_LENGTH_PROPS = new Set(
  'background-position border-spacing border-top-width border-right-width border-bottom-width border-left-width border-width bottom clip font-size height left letter-spacing margin-right margin-left margin-top margin-bottom margin max-height max-width min-height min-width padding-top padding-right padding-bottom padding-left padding right text-indent top vertical-align width word-spacing'.split(' '),
);
/**
 * 互換モードで読む作成者スタイルシートの値 (Quirks Mode Standard §3.1・§3.2。https://quirks.spec.whatwg.org/ 、2026-11-04 取得)。
 * 色: 3 字か 6 字の 16 進の名前 (ident)、整数、整数と単位をつないだもの (6 字に満たなければ前に 0 を足す) を、# の付いた色とする。
 * 長さ: 関数の外の、単位の無い数を px とする (0 以外)
 */
function quirkyValue(prop: string, value: string): string {
  const v = trimCss(value);
  if (QUIRKY_COLOR_PROPS.has(prop)) {
    if (/^[A-Za-z][0-9A-Fa-f]{2}$|^[A-Za-z][0-9A-Fa-f]{5}$/.test(v) && /^[0-9A-Fa-f]+$/.test(v)) return '#' + v;
    const m = /^(\d+)([A-Za-z][A-Za-z0-9]*)?$/.exec(v);
    if (m) {
      const s = (m[1] + (m[2] ?? '')).padStart(6, '0');
      if (s.length === 6 && /^[0-9A-Fa-f]+$/.test(s)) return '#' + s;
    }
    return value;
  }
  if (QUIRKY_LENGTH_PROPS.has(prop) && !/\(/.test(v)) return v.replace(/(^|[\t\n\f\r ])([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(?=[\t\n\f\r ]|$)/g, (_m, sp: string, n: string) => (parseFloat(n) === 0 ? sp + n : `${sp}${n}px`));
  return value;
}

/** 既定の余白を持つ要素 (HTML Living Standard §15.3.9) */
const DEFAULT_MARGIN_ELEMENTS = /^(blockquote|dir|dl|h[1-6]|listing|menu|ol|p|plaintext|pre|ul|xmp)$/;
/** 中身のある節: 要素の空白だけでない字か、要素 (§15.3.9 の substantial) */
const isSubstantial = (n: Node) => n.nodeType === 1 || ((n.nodeType === 3 || n.nodeType === 4) && /[^\t\n\f\r ]/.test(n.textContent ?? ''));
/**
 * 互換モードの余白の打ち消し (HTML Living Standard §15.3.9)。body・td・th の子の、既定の余白を持つ要素について、
 * 前に中身のある兄弟が無ければ上の余白を 0 (空なら下の余白も 0)。td・th の子で、後ろに中身のある兄弟が無く空なら上の余白を 0。
 * td・th の子の p で、後ろに中身のある兄弟が無ければ下の余白を 0
 */
function marginQuirks(el: Element): Array<[string, string]> {
  const n = (el.localName ?? el.nodeName).toLowerCase();
  if (!DEFAULT_MARGIN_ELEMENTS.test(n)) return [];
  const parent = el.parentNode as Element | null;
  const pn = (parent?.nodeType === 1 ? ((parent.localName ?? parent.nodeName) as string) : '').toLowerCase();
  if (!/^(body|td|th)$/.test(pn)) return [];
  // 前・後ろの兄弟は、中身のあるものに当たるまでだけ見る (兄弟の並びの全体を要素ごとに作ると、兄弟の数の 2 乗の手間になり、
  // DOCTYPE の無い 2 万段落の文書 (160KB) で 50 秒あまり掛かっていた)
  const some = (from: Node | null, next: (n: Node) => Node | null) => {
    for (let k = from; k; k = next(k)) if (isSubstantial(k)) return true;
    return false;
  };
  const noBefore = !some(el.previousSibling, (k) => k.previousSibling);
  const noAfter = !some(el.nextSibling, (k) => k.nextSibling);
  const blank = !Array.from(el.childNodes).some(isSubstantial);
  const cell = pn === 'td' || pn === 'th';
  const out: Array<[string, string]> = [];
  if (noBefore || (cell && noAfter && blank)) out.push(['margin-block-start', '0']);
  if ((noBefore && blank) || (cell && n === 'p' && noAfter)) out.push(['margin-block-end', '0']);
  return out;
}

type Origin = 0 | 0.5 | 1 | 2; // 既定 (HTML の既定のスタイル)・既定 (その上に重ねる既定)・作成者・style 属性

interface RuleEntry {
  sel: Selector;
  decls: Array<[string, string, boolean]>;
  origin: Origin;
  order: number;
  /** カスケードの層の順位 (層の無い規則は undefined) */
  layer?: number;
  /** 照合を、右端と、その左の部分 (要素の親で決まる) に分けられる (cssSelector の splitsAtParent) */
  split?: boolean;
  /** 左の部分を最後に照合した要素の親と、その答え (split の規則。兄弟に使い回す) */
  abovePar?: Node | null;
  aboveOk?: boolean;
  /**
   * 同じセレクタ (同じ Selector) の規則の並び (この規則を含む。宣言の順)。並びの先頭の規則にだけ置き、索引には先頭の規則だけを入れる。
   * 照合はセレクタで決まり (出どころ・層・宣言によらない。Selectors 4 §3)、詳細度もセレクタで決まるので、1 度照合して、並びの全部の規則を当てる
   */
  same?: RuleEntry[];
}

/** 計算値 (要素 1 つ分) */
interface Computed {
  v: ComputedValues;
  /** line-height の数値 (number のまま継承する。値は px にして返す) */
  lhNumber?: number;
  /** 字の大きさ (px) */
  fs: number;
  /** 行の高さ (px。根元の要素の値を rlh の基準にする) */
  lh?: number;
  /** 字の大きさが既定の大きさ (medium など) から来たか (monospace は 13px にする: Chrome と同じ) */
  fsKeyword: boolean;
  /** text-emphasis-color が currentcolor か (受け継いだ先の字の色にする。Text Decoration 3 §3.2)。偽のときだけ色が決まっている */
  emphasisCurrent?: boolean;
  /** 内容の幅の見積もり (px。百分率の基準) */
  cw: number;
  /** 絶対配置の子の包含ブロックの幅 (位置の基準の祖先の padding box の幅。無ければページの領域の幅) */
  pcw: number;
  /** この要素を置くページの領域の幅 (px。名前付きのページ (page) を指定した要素から下は、そのページの領域の幅。無ければ viewport の幅) */
  pw?: number;
  /** 子が、名前付きのページの切り替えを置ける箱の並びか (pageFlow.ts の pageSwitchHolder。読み込みの pageFlowEls と同じ) */
  pf?: boolean;
  /**
   * この要素を、領域の幅が w (px) のページに置いたときの内容の幅の見積もり (根元の要素と、切り替えを置く箱だけ)。
   * 子が別のページに切り替わると、読み込みが祖先の箱を切り替えの所で分け、断片をそのページに置くので、そのページの幅で見積もり直す
   */
  cwAt?: (w: number) => number;
  /** 子の高さの百分率の基準 (px。決まらなければ undefined で、子の百分率の高さは auto) */
  ch?: number;
  /**
   * 百分率 (と、百分率を含む calc() の線形の和) で指定した width・min-width・max-width・margin-*・padding-*・text-indent の、
   * 割合 (f: 基準 1px あたりの px) と長さの部分 (px)。計算値 (v) には見積もりの基準で長さにした値を入れ、これは、組むときに
   * 実際の包含ブロックの大きさで解き直すために読み込みへ渡す (CSS 2.1 §10.2・§8.3・§8.4・§16.1)
   */
  pct?: Record<string, { f: number; px: number }>;
  /** カスタム プロパティ (--名前) */
  vars: VarTable;
  /** 明示した性質 (auto かどうか) */
  specified: Map<string, string>;
  /** SVG の表示の性質 (と color・opacity) の、勝った宣言 (文書の中の <svg> に渡すかを決める) */
  svgFrom?: Map<string, DeclaredValue>;
  /** 箱の大きさの性質 (SIZING_PROPS) の、勝った宣言の出どころ (StyleSource.sizeOrigin) */
  sizeFrom?: Map<string, SizeOrigin>;
  /** style() が返す読み手 (1 度作って使い回す) */
  view?: { getPropertyValue(name: string): string };
}

// 計算値に入れる関数 (cwAt・style() の読み手) は、カスケードの関数 (cascadeStyles) の外で作る。中で作ると、クロージャーがカスケードの全体
// (要素ごとの計算値の表・DOM) をつかみ、タイプセッターが前の文書の計算値を持つ (reuse) と、前の文書の DOM まで残る

/** 内容の幅の見積もり (包含ブロックの幅 cb → 内容の幅)。hb は左右の padding と罫線の和 */
function contentFromCb(v: ComputedValues, floated: boolean, abs: boolean): { hb: number; fromCb: (cb: number) => number } {
  const pxOf = (p: string) => parseFloat(v.get(p) ?? '0') || 0;
  const hb = pxOf('padding-left') + pxOf('padding-right') + pxOf('border-left-width') + pxOf('border-right-width');
  const w = v.get('width')!;
  const fromCb = (cb: number) => {
    if (w !== 'auto' && /px$/.test(w)) return Math.max(0, parseFloat(w) - (v.get('box-sizing') === 'border-box' ? hb : 0));
    if (/^(block|list-item|flex|grid|table|flow-root)$/.test(v.get('display')!) && !floated && !abs) return Math.max(0, cb - pxOf('margin-left') - pxOf('margin-right') - hb);
    return cb;
  };
  return { hb, fromCb };
}

/** max-width・min-width で内容の幅を抑える式 (CSS 2.1 §10.4。値は box-sizing に従う) */
function contentLimit(v: ComputedValues, hb: number): (c: number) => number {
  const bs = v.get('box-sizing') === 'border-box' ? hb : 0;
  const mx = v.get('max-width') ?? 'none';
  const mn = v.get('min-width') ?? 'auto';
  return (c: number) => {
    if (/px$/.test(mx)) c = Math.min(c, Math.max(0, parseFloat(mx) - bs));
    if (/px$/.test(mn)) c = Math.max(c, Math.max(0, parseFloat(mn) - bs));
    return c;
  };
}

/** ほかのページの領域の幅での内容の幅 (Computed.cwAt) */
function widthAt(limit: (c: number) => number, fromCb: (cb: number) => number, cbwAt: (w: number) => number): (x: number) => number {
  return (x: number) => limit(fromCb(cbwAt(x)));
}
/** 根元の要素の包含ブロックの幅は、ページの領域の幅そのもの */
const sameWidth = (x: number) => x;
/** ページの幅によらない幅 */
function fixedWidth(w: number): () => number {
  return () => w;
}
/** style() が返す読み手 (1 度作って使い回す) */
function viewOf(c: Computed): { getPropertyValue(name: string): string } {
  return (c.view ??= { getPropertyValue: (name: string) => c.v.get(name) ?? '' });
}

/** 計算値の欄のうち、値で比べるもの (sameComputed)。ここに無い欄を持つ計算値は、同じとしない (欄を足したときに比べ漏らさない) */
const COMPUTED_SCALAR = new Set(['lhNumber', 'fs', 'lh', 'fsKeyword', 'emphasisCurrent', 'cw', 'pcw', 'pw', 'pf', 'ch']);

const sameMap = <V>(a: ReadonlyMap<string, V> | undefined, b: ReadonlyMap<string, V> | undefined, eq: (x: V, y: V) => boolean = (x, y) => x === y): boolean => {
  if (!a || !b) return a === b;
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (!b.has(k)) return false;
    if (!eq(v, b.get(k)!)) return false;
  }
  return true;
};

/**
 * 2 つの計算値が、読み込みが読むどの欄でも同じか (カスケードの再利用の打ち切り。design/incremental-cascade.md の 3.4)。
 * 関数の欄 (cwAt: ほかのページの幅での見積もり) は、自分の計算値 (v) と、親の計算値の cwAt・cw で決まるので、
 * 親の計算値が同じオブジェクト (sameParent) のときだけ、ほかの欄が同じなら同じとする
 */
function sameComputed(a: Computed, b: Computed, sameParent: boolean): boolean {
  if (a === b) return true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (k === 'view') continue;
    if (k === 'cwAt') {
      if (!sameParent || !a.cwAt !== !b.cwAt) return false;
      continue;
    }
    const x = (a as unknown as Record<string, unknown>)[k];
    const y = (b as unknown as Record<string, unknown>)[k];
    if (COMPUTED_SCALAR.has(k)) {
      if (x !== y) return false;
    } else if (k === 'v') {
      if (!a.v.sameAs(b.v)) return false;
    } else if (k === 'vars') {
      if (!a.vars.sameAs(b.vars)) return false;
    } else if (k === 'specified') {
      if (!sameMap(a.specified, b.specified)) return false;
    } else if (k === 'sizeFrom') {
      if (!sameMap(a.sizeFrom, b.sizeFrom)) return false;
    } else if (k === 'svgFrom') {
      if (!sameMap(a.svgFrom, b.svgFrom, (p, q) => p.prop === q.prop && p.value === q.value && p.rank === q.rank && p.lay === q.lay && p.spec === q.spec && p.order === q.order)) return false;
    } else if (k === 'pct') {
      const pa = a.pct ?? {};
      const pb = b.pct ?? {};
      const names = new Set([...Object.keys(pa), ...Object.keys(pb)]);
      for (const n of names) if (pa[n]?.f !== pb[n]?.f || pa[n]?.px !== pb[n]?.px) return false;
    } else return false;
  }
  return true;
}

// ───────────────────────── 性質の表 ─────────────────────────

type Kind = 'len' | 'len-auto' | 'len-normal' | 'len-none' | 'color' | 'raw' | 'border-width' | 'int-auto';

/** 性質: [継承するか, 初期値, 値の種類] */
const PROPS: Record<string, [boolean, string, Kind]> = {
  color: [true, 'rgb(0, 0, 0)', 'color'],
  'background-color': [false, 'rgba(0, 0, 0, 0)', 'color'],
  'background-image': [false, 'none', 'raw'],
  'background-repeat': [false, 'repeat', 'raw'],
  'background-position-x': [false, '0%', 'raw'],
  'background-position-y': [false, '0%', 'raw'],
  'background-size': [false, 'auto', 'raw'],
  // 層ごとの、位置の基準の領域・描く範囲・固定 (Backgrounds 3 §2.8・§2.7・§2.5)。背景の性質は、どれも層ごとの値のコンマ区切りの並び (§2.1)
  'background-origin': [false, 'padding-box', 'raw'],
  'background-clip': [false, 'border-box', 'raw'],
  // 罫線の画像 (CSS Backgrounds 3 §6.1〜§6.6)
  'border-image-source': [false, 'none', 'raw'],
  'border-image-slice': [false, '100%', 'raw'],
  'border-image-width': [false, '1', 'raw'],
  'border-image-outset': [false, '0', 'raw'],
  'border-image-repeat': [false, 'stretch', 'raw'],
  'background-attachment': [false, 'scroll', 'raw'],
  display: [false, 'inline', 'raw'],
  position: [false, 'static', 'raw'],
  float: [false, 'none', 'raw'],
  clear: [false, 'none', 'raw'],
  'z-index': [false, 'auto', 'int-auto'],
  top: [false, 'auto', 'len-auto'],
  right: [false, 'auto', 'len-auto'],
  bottom: [false, 'auto', 'len-auto'],
  left: [false, 'auto', 'len-auto'],
  width: [false, 'auto', 'len-auto'],
  'aspect-ratio': [false, 'auto', 'raw'],
  height: [false, 'auto', 'len-auto'],
  'min-width': [false, 'auto', 'len-auto'],
  'min-height': [false, 'auto', 'len-auto'],
  'max-width': [false, 'none', 'len-none'],
  'max-height': [false, 'none', 'len-none'],
  'box-sizing': [false, 'content-box', 'raw'],
  'box-decoration-break': [false, 'slice', 'raw'],
  'initial-letter': [false, 'normal', 'raw'],
  // 回り込みの形 (CSS Shapes 1 §6.1〜§6.3)
  'shape-outside': [false, 'none', 'raw'],
  'shape-margin': [false, '0px', 'len'],
  'shape-image-threshold': [false, '0', 'raw'],
  'initial-letter-align': [true, 'alphabetic', 'raw'],
  'margin-top': [false, '0px', 'len-auto'],
  'margin-right': [false, '0px', 'len-auto'],
  'margin-bottom': [false, '0px', 'len-auto'],
  'margin-left': [false, '0px', 'len-auto'],
  'padding-top': [false, '0px', 'len'],
  'padding-right': [false, '0px', 'len'],
  'padding-bottom': [false, '0px', 'len'],
  'padding-left': [false, '0px', 'len'],
  'border-top-width': [false, 'medium', 'border-width'],
  'border-right-width': [false, 'medium', 'border-width'],
  'border-bottom-width': [false, 'medium', 'border-width'],
  'border-left-width': [false, 'medium', 'border-width'],
  'border-top-style': [false, 'none', 'raw'],
  'border-right-style': [false, 'none', 'raw'],
  'border-bottom-style': [false, 'none', 'raw'],
  'border-left-style': [false, 'none', 'raw'],
  'border-top-color': [false, 'currentcolor', 'color'],
  'border-right-color': [false, 'currentcolor', 'color'],
  'border-bottom-color': [false, 'currentcolor', 'color'],
  'border-left-color': [false, 'currentcolor', 'color'],
  'border-collapse': [true, 'separate', 'raw'],
  'border-spacing': [true, '0px 0px', 'raw'],
  'table-layout': [false, 'auto', 'raw'],
  'caption-side': [true, 'top', 'raw'],
  'empty-cells': [true, 'show', 'raw'],
  'vertical-align': [false, 'baseline', 'raw'],
  // Chrome の既定の書体 (標準の書体の設定)
  'font-family': [true, '"Times New Roman"', 'raw'],
  'font-size': [true, '16px', 'raw'],
  'font-weight': [true, '400', 'raw'],
  'font-style': [true, 'normal', 'raw'],
  'font-stretch': [true, '100%', 'raw'],
  // 可変フォントの軸の値 (Fonts 4 §8.1・§8.2)
  'font-optical-sizing': [true, 'auto', 'raw'],
  'font-variation-settings': [true, 'normal', 'raw'],
  'font-variant': [true, 'normal', 'raw'],
  'font-variant-caps': [true, 'normal', 'raw'],
  'font-variant-numeric': [true, 'normal', 'raw'],
  'font-variant-east-asian': [true, 'normal', 'raw'],
  'font-variant-ligatures': [true, 'normal', 'raw'],
  'font-variant-position': [true, 'normal', 'raw'],
  // 別の字形の選び方 (Fonts 4 §6.8。名前は @font-feature-values で決める。受け継ぐ)
  'font-variant-alternates': [true, 'normal', 'raw'],
  'font-kerning': [true, 'auto', 'raw'],
  // 書体に無い字形を作ってよいか (Fonts 4 §2.8.1〜§2.8.4。auto | none。継承する)
  'font-synthesis-weight': [true, 'auto', 'raw'],
  'font-synthesis-style': [true, 'auto', 'raw'],
  'font-synthesis-small-caps': [true, 'auto', 'raw'],
  'font-synthesis-position': [true, 'auto', 'raw'],
  'font-feature-settings': [true, 'normal', 'raw'],
  // 字の大きさの調整 (Fonts 5 §3.4: none | [ ex-height | cap-height | ch-width | ic-width | ic-height ]? [ from-font | <number [0,∞]> ]。受け継ぐ)
  'font-size-adjust': [true, 'none', 'raw'],
  // 字形を選ぶ書体の言語系 (OpenType の language system。Fonts 4 §6.13: normal | <string>。受け継ぐ)
  'font-language-override': [true, 'normal', 'raw'],
  // font-palette (CSS Fonts 4 §9.1): 継承する。font の一括指定では戻らない (§3.7 の「Cascaded Independently」)
  'font-palette': [true, 'normal', 'raw'],
  // 絵文字の表示 (CSS Fonts 4 §6.12)
  'font-variant-emoji': [true, 'normal', 'raw'],
  'line-height': [true, 'normal', 'raw'],
  'letter-spacing': [true, 'normal', 'len-normal'],
  'word-spacing': [true, '0px', 'len-normal'],
  // タブ位置の間隔 (CSS Text 3 §4.2。https://www.w3.org/TR/css-text-3/#tab-size-property 、2026-11-11 取得):
  // <number [0,∞]> | <length [0,∞]>。初期値 8。継承する。計算値は、指定した数か、絶対の長さ
  'tab-size': [true, '8', 'raw'],
  'text-align': [true, 'start', 'raw'],
  'text-align-last': [true, 'auto', 'raw'],
  // 両端そろえの空きの配り方 (CSS Text 3 §6.4: auto | none | inter-word | inter-character。distribute は inter-character の古い名前)
  'text-justify': [true, 'auto', 'raw'],
  'text-indent': [true, '0px', 'len'],
  'text-transform': [true, 'none', 'raw'],
  'text-decoration-line': [false, 'none', 'raw'],
  'text-decoration-style': [false, 'solid', 'raw'],
  'text-decoration-color': [false, 'currentcolor', 'color'],
  // 線の太さ (Text Decoration 4 §2.4: auto | from-font | <length> | <percentage>。百分率は 1em に対する割合で、計算値は % のまま)
  'text-decoration-thickness': [false, 'auto', 'len-auto'],
  // 下線をずらす量 (Text Decoration 4 §2.8: auto | <length> | <percentage>。受け継ぐ。百分率は % のまま受け継ぎ、線を指定した要素の 1em で決める)
  'text-underline-offset': [true, 'auto', 'len-auto'],
  // 下線・上線を字の形の所で切るか (Text Decoration 4 §2.10.4: auto | none | all。受け継ぐ)
  'text-decoration-skip-ink': [true, 'auto', 'raw'],
  // 字の影 (Text Decoration 3 §4: none | [ <color>? && <length>{2,3} ]#。受け継ぐ)
  'text-shadow': [true, 'none', 'raw'],
  // 下線の位置 (Text Decoration 4 §2.7: auto | [ from-font | under ] || [ left | right ]。受け継ぐ)
  'text-underline-position': [true, 'auto', 'raw'],
  'white-space': [true, 'normal', 'raw'],
  // 折り返すか (CSS Text 4 §5.1: wrap | nowrap。初期値 wrap。受け継ぐ)。white-space と text-wrap の両方の個別の性質 (一括指定は下の SHORTHANDS)
  'text-wrap-mode': [true, 'wrap', 'raw'],
  // 行の並べ方の選び方 (CSS Text 4 §5.4: auto | balance | stable | pretty | avoid-short-last-line。初期値 auto。受け継ぐ)
  'text-wrap-style': [true, 'auto', 'raw'],
  'word-break': [true, 'normal', 'raw'],
  'overflow-wrap': [true, 'normal', 'raw'],
  'line-break': [true, 'auto', 'raw'],
  hyphens: [true, 'manual', 'raw'],
  // 分綴の制限 (CSS Text 4 §6.3.2〜§6.3.5。どれも受け継ぐ)。hyphenate-limit-zone の百分率は行の長さに対する割合なので、% のまま受け継ぐ
  'hyphenate-character': [true, 'auto', 'raw'],
  'hyphenate-limit-chars': [true, 'auto', 'raw'],
  'hyphenate-limit-lines': [true, 'no-limit', 'raw'],
  'hyphenate-limit-last': [true, 'none', 'raw'],
  'hyphenate-limit-zone': [true, '0px', 'len'],
  direction: [true, 'ltr', 'raw'],
  'unicode-bidi': [false, 'normal', 'raw'],
  'writing-mode': [true, 'horizontal-tb', 'raw'],
  'text-orientation': [true, 'mixed', 'raw'],
  'text-combine-upright': [true, 'none', 'raw'],
  'text-emphasis-style': [true, 'none', 'raw'],
  'text-emphasis-color': [true, 'currentcolor', 'color'],
  // 字の塗りの色 (WHATWG Compatibility Standard の -webkit-text-fill-color。background-clip: text と一緒に広く使われている)。
  // currentcolor は語のまま継承する (子の color で決まる。CSS Color 4 §15.5)ので、指定のまま運ぶ
  '-webkit-text-fill-color': [true, 'currentcolor', 'raw'],
  'text-emphasis-position': [true, 'over right', 'raw'],
  'text-spacing-trim': [true, 'normal', 'raw'],
  // 要素の色の組 (CSS Color Adjust 1 §2.2)。light-dark() の色を選ぶ (CSS Color 5 §7)
  'color-scheme': [true, 'normal', 'raw'],
  // 初期値は normal (CSS Text 4 §8.4 https://www.w3.org/TR/css-text-4/ 2026-11-05 取得。ideograph-alpha ideograph-numeric と同じ)
  'text-autospace': [true, 'normal', 'raw'],
  'ruby-position': [true, 'over', 'raw'],
  // 割注 (Kumiori の拡張。htmlImport.ts の warichuOf): none | auto、括弧は auto | none | <string> <string>。どちらも受け継がない
  '-kumiori-warichu': [false, 'none', 'raw'],
  '-kumiori-warichu-brackets': [false, 'auto', 'raw'],
  // 行の調整の方式 (Kumiori の拡張。htmlImport.ts の textStyle): push-in (追込み。初期値) | push-out (追出し)。受け継ぐ
  '-kumiori-line-adjust': [true, 'push-in', 'raw'],
  'list-style-type': [true, 'disc', 'raw'],
  'list-style-position': [true, 'outside', 'raw'],
  // 外側の記号を置く側 (CSS Lists 3 §3.7)
  'marker-side': [true, 'match-self', 'raw'],
  'list-style-image': [true, 'none', 'raw'],
  visibility: [true, 'visible', 'raw'],
  'content-visibility': [false, 'visible', 'raw'],
  orphans: [true, '2', 'raw'],
  widows: [true, '2', 'raw'],
  quotes: [true, 'auto', 'raw'],
  overflow: [false, 'visible', 'raw'],
  'overflow-x': [false, 'visible', 'raw'],
  'overflow-y': [false, 'visible', 'raw'],
  // 行の終わりではみ出した字の描き方 (CSS Overflow 3 §5.1・Overflow 4 の 2 つの値と文字列)
  'text-overflow': [false, 'clip', 'raw'],
  // overflow: clip の切り抜きの端 (CSS Overflow 4 §3.2 の overflow-clip-margin の辺ごとの値。一括指定は overflow-clip-margin)
  'overflow-clip-margin-top': [false, '0px', 'raw'],
  'overflow-clip-margin-right': [false, '0px', 'raw'],
  'overflow-clip-margin-bottom': [false, '0px', 'raw'],
  'overflow-clip-margin-left': [false, '0px', 'raw'],
  'object-fit': [false, 'fill', 'raw'],
  // 画像の向きと拡大・縮小の仕方 (CSS Images 3 §5.1・§5.2。どちらも受け継ぐ)
  'image-orientation': [true, 'from-image', 'raw'],
  'image-rendering': [true, 'auto', 'raw'],
  'object-position': [false, '50% 50%', 'raw'],
  opacity: [false, '1', 'raw'],
  content: [false, 'normal', 'raw'],
  'counter-reset': [false, 'none', 'raw'],
  'counter-increment': [false, 'none', 'raw'],
  'counter-set': [false, 'none', 'raw'],
  'break-before': [false, 'auto', 'raw'],
  'break-after': [false, 'auto', 'raw'],
  'break-inside': [false, 'auto', 'raw'],
  'page-break-before': [false, 'auto', 'raw'],
  'page-break-after': [false, 'auto', 'raw'],
  'page-break-inside': [false, 'auto', 'raw'],
  page: [false, 'auto', 'raw'],
  'column-count': [false, 'auto', 'int-auto'],
  'column-width': [false, 'auto', 'len-auto'],
  'column-gap': [false, 'normal', 'len-normal'],
  'row-gap': [false, 'normal', 'len-normal'],
  'column-rule-width': [false, 'medium', 'border-width'],
  'column-rule-style': [false, 'none', 'raw'],
  'column-rule-color': [false, 'currentcolor', 'color'],
  // 輪郭線 (CSS UI 4 §3。https://www.w3.org/TR/css-ui-4/#outline-props 、2026-11-11 取得): 場所を取らない線。どれも継承しない。
  // outline-width (§3.2) は <line-width>、outline-style (§3.3) は auto | <outline-line-style>、outline-color (§3.4) は auto | <color>
  // (初期値 auto は、線種が auto でなければ currentColor)、outline-offset (§3.5) は <length>
  'outline-width': [false, 'medium', 'border-width'],
  'outline-style': [false, 'none', 'raw'],
  'outline-color': [false, 'auto', 'raw'],
  'outline-offset': [false, '0px', 'len'],
  // 切り抜きの矩形 (CSS 2.1 §11.1.2・CSS Masking 1 付録 A「The deprecated clip property」: 非推奨だが、対応は求められている)。
  // rect(<top>, <right>, <bottom>, <left>) | auto。絶対配置の要素にだけ効く。継承しない。計算値は、4 つの値が auto か絶対の長さの矩形
  clip: [false, 'auto', 'raw'],
  'column-span': [false, 'none', 'raw'],
  'column-fill': [false, 'balance', 'raw'],
  'flex-direction': [false, 'row', 'raw'],
  'flex-wrap': [false, 'nowrap', 'raw'],
  'flex-grow': [false, '0', 'raw'],
  'flex-shrink': [false, '1', 'raw'],
  'flex-basis': [false, 'auto', 'len-auto'],
  order: [false, '0', 'raw'],
  'grid-template-columns': [false, 'none', 'raw'],
  // 行の並び・名前の付いた領域・暗黙の列と行の大きさ・自動の配置の向き (CSS Grid 1 §7.2・§7.3・§7.6・§7.7)
  'grid-template-rows': [false, 'none', 'raw'],
  'grid-template-areas': [false, 'none', 'raw'],
  'grid-auto-columns': [false, 'auto', 'raw'],
  'grid-auto-rows': [false, 'auto', 'raw'],
  'grid-auto-flow': [false, 'row', 'raw'],
  // 項目の線 (CSS Grid 1 §8.3)
  'grid-column-start': [false, 'auto', 'raw'],
  'grid-column-end': [false, 'auto', 'raw'],
  'grid-row-start': [false, 'auto', 'raw'],
  'grid-row-end': [false, 'auto', 'raw'],
  'justify-content': [false, 'normal', 'raw'],
  'align-items': [false, 'normal', 'raw'],
  'align-self': [false, 'auto', 'raw'],
  // grid の項目の行の向きの揃え (CSS Box Alignment 3 §6.1・§7.1。legacy の受け継ぎは読まない)
  'justify-items': [false, 'legacy', 'raw'],
  'justify-self': [false, 'auto', 'raw'],
  'align-content': [false, 'normal', 'raw'],
  'border-top-left-radius': [false, '0px', 'raw'],
  'border-top-right-radius': [false, '0px', 'raw'],
  'border-bottom-right-radius': [false, '0px', 'raw'],
  'border-bottom-left-radius': [false, '0px', 'raw'],
  'box-shadow': [false, 'none', 'raw'],
  filter: [false, 'none', 'raw'],
  transform: [false, 'none', 'raw'],
  // 変換の原点・基準の箱 (CSS Transforms 1 §5・§6) と、個別の変換 (CSS Transforms 2 §5)
  'transform-origin': [false, '50% 50%', 'raw'],
  // 透視 (CSS Transforms 2 §7.1・§7.2): 子の 3D の変換に掛ける透視の距離と、その原点
  perspective: [false, 'none', 'raw'],
  'perspective-origin': [false, '50% 50%', 'raw'],
  'transform-box': [false, 'view-box', 'raw'],
  'transform-style': [false, 'flat', 'raw'],
  'backface-visibility': [false, 'visible', 'raw'],
  translate: [false, 'none', 'raw'],
  rotate: [false, 'none', 'raw'],
  scale: [false, 'none', 'raw'],
  'string-set': [false, 'none', 'raw'],
};
/** 計算値を決めるプロパティの名前 (要素ごとに Object.keys を作らない) */
const PROP_NAMES = Object.keys(PROPS);
/** カスタム プロパティの「必ず無効な値」の印 */
const INVALID = Symbol('invalid');

/** ブロック化 (float・絶対配置・根元の要素の display) */
// CSS 2.1 §9.7 の表 (float・絶対配置の箱の display): 表の内部の箱はすべて block
/**
 * 2 値の display (Display 3 §2.2) の短い書き方 (block flow → block、inline flow-root → inline-block など。計算値の表記はこの形。
 * 短い書き方の無い block math・block ruby は 2 値のまま)
 */
const DISPLAY_SHORT: Record<string, string> = {
  'block flow': 'block', 'inline flow': 'inline', 'run-in flow': 'run-in', 'block flow-root': 'flow-root', 'inline flow-root': 'inline-block',
  'block flex': 'flex', 'inline flex': 'inline-flex', 'block grid': 'grid', 'inline grid': 'inline-grid', 'block table': 'table', 'inline table': 'inline-table',
  'inline ruby': 'ruby', 'inline math': 'math',
};
function shortDisplay(v: string): string {
  const t = trimCss(v).toLowerCase().split(/[\t\n\f\r ]+/);
  if (t.length < 2) return v;
  // list-item を含むもの (Display 3 §2.4): block flow list-item → list-item、inline flow list-item → inline list-item
  if (t.includes('list-item')) {
    const outer = t.filter((x) => x !== 'list-item' && x !== 'flow').join(' ') || 'block';
    return outer === 'block' ? 'list-item' : `${outer} list-item`;
  }
  // 外側 (block・inline・run-in) と内側の語の順は問わない
  const outer = t.find((x) => x === 'block' || x === 'inline' || x === 'run-in');
  const inner = t.find((x) => x !== outer);
  if (t.length !== 2 || !outer || !inner) return v;
  return DISPLAY_SHORT[`${outer} ${inner}`] ?? `${outer} ${inner}`;
}
const BLOCKIFY: Record<string, string> = { inline: 'block', 'inline-block': 'block', 'inline-table': 'table', 'inline-flex': 'flex', 'inline-grid': 'grid', 'table-row': 'block', 'table-cell': 'block', 'table-row-group': 'block', 'table-header-group': 'block', 'table-footer-group': 'block', 'table-column': 'block', 'table-column-group': 'block', 'table-caption': 'block', contents: 'contents', 'run-in': 'block' };

// ───────────────────────── 値 ─────────────────────────

/** CSS の色の読み取りは cssText (cssGradient などと共通)。ここから使う側のために名前を残す */
export { parseColor } from './cssText';

const fmtPx = (n: number) => `${+n.toFixed(4)}px`;

/**
 * 色を読む。color-mix() の中と、相対色の元の色 (rgb(from currentcolor …)。Color 5 §4) の currentcolor は、current (計算値の色。rgb() の形) にする。
 * 計算値は混ぜた結果の色にする (Color 5 §10.1 では、currentcolor を含む color-mix() の計算値は関数のままで、継承先の color で決め直す。
 * Kumiori は宣言した要素の色で決める)
 */
const parseColorWith = (raw: string, current: string | undefined) => {
  const cur = current !== undefined && /color-mix\(|\([\t\n\f\r ]*from[\t\n\f\r ]/i.test(raw) && /currentcolor/i.test(raw) ? parseColor(current) : undefined;
  return parseColor(raw, Array.isArray(cur) ? (cur as RGBA) : undefined);
};

/**
 * 宣言の無い、継承しないプロパティの初期値の計算値 (要素によらないもの)。プロパティごとに 1 度だけ求めて覚える。
 * 要素によるもの (currentcolor は要素の色、border-*-width は同じ要素の線種で決まる) と、初期値が読めないものは undefined (本来の経路で計算する)
 */
const INITIAL_COMPUTED = new Map<string, string | null>();
function initialComputed(p: string, kind: Kind, initial: string, colorVal: string): string | undefined {
  if (kind === 'color') {
    const c = parseColor(initial);
    return c === 'current' || c === undefined ? colorVal : fmtColor(c);
  }
  if (kind === 'border-width') return undefined;
  let hit = INITIAL_COMPUTED.get(p);
  if (hit === undefined) {
    const lv = initial.toLowerCase();
    if (kind === 'len' || kind === 'len-auto' || kind === 'len-none' || kind === 'len-normal') {
      if ((kind === 'len-auto' && lv === 'auto') || (kind === 'len-none' && lv === 'none') || (kind === 'len-normal' && lv === 'normal')) hit = lv;
      else {
        const m = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px)?$/.exec(lv);
        hit = m ? fmtPx(parseFloat(m[1])) : null;
      }
    } else if (kind === 'int-auto') hit = /^-?\d+$/.test(initial) ? initial : 'auto';
    else hit = computeKeyword(p, initial, undefined, { fs: 16, rootFs: 16, vw: 0, vh: 0 });
    INITIAL_COMPUTED.set(p, hit);
  }
  return hit ?? undefined;
}
/** NON_INHERITED_DEFAULT・ALWAYS_COMPUTED を作る (初めてカスケードするとき。モジュールの読み込みの途中では、computeKeyword の使う表がまだ無い) */
function prepareNonInheritedDefaults(): void {
  if (NON_INHERITED_DEFAULT.size || ALWAYS_COMPUTED.length) return;
  for (const p of PROP_NAMES) {
    const [inh, initial, kind] = PROPS[p];
    if (inh) continue;
    // 色の初期値が currentcolor のもの: initialComputed は要素の色を返す
    const d = kind === 'color' ? (initialComputed(p, kind, initial, '\0') === '\0' ? null : initialComputed(p, kind, initial, '')!) : initialComputed(p, kind, initial, '');
    if (d === undefined) {
      ALWAYS_COMPUTED.push(p);
      ALWAYS_COMPUTED_SET.add(p);
    }
    else NON_INHERITED_DEFAULT.set(p, d);
  }
}
/** 開発用: 近道の値と本来の計算の値を比べて、食い違いを console.error に出す (環境変数 KUMIORI_CSS_CHECK) */
const CHECK_FAST = !!(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.KUMIORI_CSS_CHECK;
const checkSeen = new Set<string>();

/** 長さの基準 */
interface LenCtx {
  fs: number;
  rootFs: number;
  vw: number;
  vh: number;
  /** 要素の行の高さ・根元の行の高さ (px。lh・rlh の単位)。無ければ字の大きさの 1.2 倍 */
  lh?: number;
  rootLh?: number;
  /** % の基準 (無ければ % は読めない) */
  pct?: number;
}

const CALC_NUMBER = /-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?[a-z%]*/iy;
const CALC_FUNCTION = /[a-z-]+\([^()]*(?:\([^()]*\)[^()]*)*\)/iy;
const CALC_NAME = /[a-z-]+/iy;
/**
 * 数の式を項 (数・長さ、( ) + - * /、関数) に分ける。項にならない字は飛ばす。
 * body.match(/(?:数と単位)|[()+\-*\/]|名前\(…\)/gi) と同じ結果 (位置ごとに、数、記号、関数の順に試す) を、位置を進めながら作る。
 * 1 つの正規表現で探すと、関数にならない名前の字の並び (calc(aaa…a) の 10 万字) で、並びのどの位置からも「名前(」を探し直すので、
 * 長さの 2 乗の時間がかかった。名前の並びの先頭で関数にならなければ、並びの途中から始めても同じ所で合わないので、並びの終わりまで試さない
 */
function calcTokens(body: string): string[] {
  const toks: string[] = [];
  let noFunctionBefore = 0;
  for (let i = 0; i < body.length; ) {
    CALC_NUMBER.lastIndex = i;
    const num = CALC_NUMBER.exec(body);
    if (num) {
      toks.push(num[0]);
      i += num[0].length;
      continue;
    }
    const c = body[i];
    if (c === '(' || c === ')' || c === '+' || c === '-' || c === '*' || c === '/') {
      toks.push(c);
      i++;
      continue;
    }
    if (i >= noFunctionBefore) {
      CALC_FUNCTION.lastIndex = i;
      const fn = CALC_FUNCTION.exec(body);
      if (fn) {
        toks.push(fn[0]);
        i += fn[0].length;
        continue;
      }
      CALC_NAME.lastIndex = i;
      noFunctionBefore = CALC_NAME.exec(body) ? CALC_NAME.lastIndex : i + 1;
    }
    i++;
  }
  return toks;
}

/** 長い値の長さの読みのキャッシュ (LONG_LENGTH_MEMO_MIN 字以上の値だけ。値 → 長さの基準と calc() の入れ子の上限の鍵 → 結果) */
const LONG_LENGTH_MEMO = new Map<string, Map<string, number | undefined>>();
/** キャッシュする値の長さの下限 (字)。ふつうの値は短く、読み直しても安い */
const LONG_LENGTH_MEMO_MIN = 1024;
/** キャッシュする値の数の上限 (超えたら空にする。長い値を持ち続けない) */
const LONG_LENGTH_MEMO_MAX = 4;

/**
 * 長さ (calc() を含む) を px に。読めなければ undefined。
 * 長い値 (var() で長い式を置き換えた calc() など) は、結果を値の文字列と長さの基準ごとにキャッシュする: 同じ値を要素ごとに字句に分けて
 * 解き直さない (結果は値・基準・calc() の入れ子の上限だけで決まるので、キャッシュしても変わらない)
 */
export function lengthPx(v: string, ctx: LenCtx): number | undefined {
  if (v.length < LONG_LENGTH_MEMO_MIN) return lengthPxUncached(v, ctx);
  const key = `${ctx.fs},${ctx.rootFs},${ctx.vw},${ctx.vh},${ctx.lh},${ctx.rootLh},${ctx.pct},${cssNestLimit(MAX_CALC_DEPTH)}`;
  let byCtx = LONG_LENGTH_MEMO.get(v);
  if (byCtx?.has(key)) return byCtx.get(key);
  const r = lengthPxUncached(v, ctx);
  if (!byCtx) {
    if (LONG_LENGTH_MEMO.size >= LONG_LENGTH_MEMO_MAX) LONG_LENGTH_MEMO.clear();
    LONG_LENGTH_MEMO.set(v, (byCtx = new Map()));
  }
  if (byCtx.size >= 256) byCtx.clear();
  byCtx.set(key, r);
  return r;
}
function lengthPxUncached(v: string, ctx: LenCtx): number | undefined {
  const s = trimCss(v).toLowerCase();
  if (s === '0') return 0;
  // 数の書き方: 先頭の + と、指数の + も読む (Values 4 §5.3)
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)([a-z%]*)$/.exec(s);
  if (m) {
    const n = parseFloat(m[1]);
    const u = m[2];
    if (UNIT_PX[u] !== undefined) return n * UNIT_PX[u];
    if (u === 'em') return n * ctx.fs;
    if (u === 'rem') return n * ctx.rootFs;
    // ex・ch は字形から測れないので 0.5em (Values 4 §6.1.1 の代わりの値)。ic は全角の字の幅 (1em)、cap は大文字の高さ (0.7em で見積もる)
    if (u === 'ex' || u === 'ch') return n * ctx.fs * 0.5;
    if (u === 'ic') return n * ctx.fs;
    if (u === 'cap') return n * ctx.fs * 0.7;
    if (u === 'rex' || u === 'rch') return n * ctx.rootFs * 0.5;
    if (u === 'ric') return n * ctx.rootFs;
    if (u === 'lh') return n * (ctx.lh ?? ctx.fs * 1.2);
    if (u === 'rlh') return n * (ctx.rootLh ?? ctx.rootFs * 1.2);
    // 印刷のページでは、小さい・大きい・動的なビューポートの単位も、ページの領域の大きさ。vi・vb は横書きの inline・block 方向
    if (/^[sld]?v(w|i)$/.test(u)) return (n * ctx.vw) / 100;
    if (/^[sld]?v(h|b)$/.test(u)) return (n * ctx.vh) / 100;
    if (/^[sld]?vmin$/.test(u)) return (n * Math.min(ctx.vw, ctx.vh)) / 100;
    if (/^[sld]?vmax$/.test(u)) return (n * Math.max(ctx.vw, ctx.vh)) / 100;
    if (u === '%') return ctx.pct === undefined ? undefined : (n * ctx.pct) / 100;
    if (u === '' && n === 0) return 0;
    return undefined;
  }
  const f = /^(calc|min|max|clamp)\((.*)\)$/.exec(s);
  if (f) return calcPx(f[1], f[2], ctx);
  return undefined;
}

/**
 * calc() の中の括弧と数学の関数の入れ子の深さの上限。超えたら読めない値にする (読みは呼び出しの入れ子なので、細工した値
 * (calc( を 5,000 段) で RangeError になり、文書の全体が組めなかった。実在の値の入れ子は数段)
 */
const MAX_CALC_DEPTH = 64;

/** calc() / min() / max() / clamp() を px に。depth: 外の calc() の中の入れ子の深さ */
function calcPx(fn: string, body: string, ctx: LenCtx, depth = 0): number | undefined {
  if (depth > cssNestLimit(MAX_CALC_DEPTH)) return undefined;
  if (fn !== 'calc') {
    // 読むのは min()・max()・clamp() だけ (ほかの関数を clamp() として読まない)。引数は、min()・max() が 1 つ以上、
    // clamp() はちょうど 3 つ (Values 4 §10.2。空の引数は読めない)
    if (fn !== 'min' && fn !== 'max' && fn !== 'clamp') return undefined;
    const raw = splitTop(body, ',', { keepEmpty: true });
    if (fn === 'clamp' ? raw.length !== 3 : raw.length < 1) return undefined;
    const args = raw.map((a) => (a ? calcPx('calc', a, ctx, depth + 1) : undefined));
    if (args.some((a) => a === undefined)) return undefined;
    const n = args as number[];
    return fn === 'min' ? minOf(n) : fn === 'max' ? maxOf(n) : Math.max(n[0], Math.min(n[1], n[2]));
  }
  // 項に分ける: 数・長さ・( ) と + - * /
  // 数は指数表記 (1e2px) も 1 つの項 (Values 4 §5.3。e の後に数字が続くときだけ。1em の e は単位)
  const toks = calcTokens(body);
  // 項にならない字 (calc(10px foo) の foo など) が残れば、式として読めない (読める所だけを拾って値にしない)
  if (toks.join('').replace(/[\t\n\f\r ]+/g, '') !== body.replace(/[\t\n\f\r ]+/g, '')) return undefined;
  let k = 0;
  /** 括弧の入れ子の深さ (外の calc() の中の深さ depth から数える) */
  let level = depth;
  // 単位の無い数は { n, unitless: true }
  type Val = { n: number; unitless: boolean } | undefined;
  const primary = (): Val => {
    const t = toks[k++];
    if (t === undefined) return undefined;
    if (t === '(') {
      if (++level > cssNestLimit(MAX_CALC_DEPTH)) return undefined;
      const v = expr();
      level--;
      k++; // )
      return v;
    }
    if (/^[a-z-]+\(/i.test(t)) {
      const inner = /^([a-z-]+)\((.*)\)$/i.exec(t)!;
      const r = inner[1].toLowerCase() === 'var' ? undefined : calcPx(inner[1].toLowerCase(), inner[2], ctx, level + 1);
      return r === undefined ? undefined : { n: r, unitless: false };
    }
    if (/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/.test(t)) return { n: parseFloat(t), unitless: true };
    const px = lengthPx(t, ctx);
    return px === undefined ? undefined : { n: px, unitless: false };
  };
  const term = (): Val => {
    let a = primary();
    while (toks[k] === '*' || toks[k] === '/') {
      const op = toks[k++];
      const b = primary();
      if (!a || !b) return undefined;
      // 型の検査 (Values 4 §10.9): 掛け算は少なくとも一方が数、割り算の右は 0 でない数
      if (op === '*' && !a.unitless && !b.unitless) return undefined;
      if (op === '/' && (!b.unitless || b.n === 0)) return undefined;
      a = op === '*' ? { n: a.n * b.n, unitless: a.unitless && b.unitless } : { n: a.n / b.n, unitless: a.unitless };
    }
    return a;
  };
  const expr = (): Val => {
    let a = term();
    while (toks[k] === '+' || toks[k] === '-') {
      const op = toks[k++];
      const b = term();
      if (!a || !b) return undefined;
      // 足し算・引き算は同じ型どうし (数と長さは足せない)
      if (a.unitless !== b.unitless) return undefined;
      a = { n: op === '+' ? a.n + b.n : a.n - b.n, unitless: a.unitless && b.unitless };
    }
    return a;
  };
  const r = expr();
  // 余った字があれば読めない。長さの文脈では、結果が単位の無い数なら読めない (0 は除く)
  if (k < toks.length) return undefined;
  if (r && r.unitless && r.n !== 0) return undefined;
  return r?.n;
}

/** absoluteLengths が関数ごとに中へ入る、数学の関数の入れ子の深さの上限 */
const MAX_MATH_NEST = 32;
/** 値の中の数学の関数 (calc()・min()・max()・clamp()) の始まり (minmax( の中の max( には当たらない) */
const MATH_FN_START = /(?<![\w-])(calc|min|max|clamp)\(/gi;
/** 値の中の、単位の付いた数 (名前・#色・url() の中の字の並びの一部は除く) */
const DIMENSION_TOKEN = /(?<![\w.#-])[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?[a-z]+(?![\w(-])/gi;

/**
 * 値の中の長さ (em・rem・vw・calc() など) を、絶対の長さ (px) にする。計算値の “lengths made absolute” (CSS Values 4 §4.5。
 * grid-template-columns (CSS Grid 1 §7.2)・box-shadow (CSS Backgrounds 3 §6.1)・filter (Filter Effects 1 §5) などの計算値)。
 * 百分率・fr・数・角度・語は、そのまま。百分率を含む calc() は、基準の大きさが組むまで決まらないので、式の中の長さだけを px にして
 * 式のまま残す (CSS Values 4 §10.11: 計算値は、百分率と長さの和に簡約した式)。url() の中は変えない。
 * nonNegative: 負の値の書けない所 (grid-template-columns の列の大きさ) で、数学の関数 (calc()・min() など) を解いた負の結果は 0 に切り詰める
 * (CSS Values 4 §10.12。負の数で書いた値は、読めない宣言として捨ててある)。範囲に収めるのは、いちばん外の式の結果だけで、百分率を含む式の
 * 中の、入れ子の関数 (calc(50% + min(-10px, 5px)) の min()) の負の値は、そのまま (§10.12: 範囲は、いちばん外の式の最後の値にだけ当て、式の中の途中の値には当てない)
 */
export function absoluteLengths(raw: string, ctx: LenCtx, nonNegative = false, nest = 0): string {
  const c: LenCtx = { ...ctx, pct: undefined };
  // 絶対の単位 (pt・mm など) の長さは、書いたままにする (読み手 cssLen が読める。px に直して丸めると、8pt が 8.000025pt になる)
  const dims = (s: string) =>
    s.replace(DIMENSION_TOKEN, (t) => {
      if (UNIT_PX[/[a-z]+$/i.exec(t)![0].toLowerCase()] !== undefined) return t;
      const px = lengthPx(t, c);
      return px !== undefined ? fmtPx(px) : t;
    });
  let out = '';
  let i = 0;
  const s = trimCss(raw);
  // 入れ子の深い数学の関数は、関数ごとに中へ入らず、単位の付いた数だけを 1 度に px にする (深さごとに式を読み直すと、深さ × 長さの手間になり、
  // 再帰でスタックがあふれて文書全体が組めない)。式の意味 (長さを絶対の長さにした式) は同じ
  if (nest >= cssNestLimit(MAX_MATH_NEST)) return absoluteLengthsOutsideUrl(s, dims);
  MATH_FN_START.lastIndex = 0;
  for (let m = MATH_FN_START.exec(s); m; m = MATH_FN_START.exec(s)) {
    // 対になる「)」まで
    let depth = 0;
    let j = m.index + m[0].length - 1;
    for (; j < s.length; j++) {
      if (s[j] === '(') depth++;
      else if (s[j] === ')' && --depth === 0) break;
    }
    if (j >= s.length) break;
    const fn = s.slice(m.index, j + 1);
    const px = lengthPx(fn, c);
    out += absoluteLengthsOutsideUrl(s.slice(i, m.index), dims) + (px !== undefined ? fmtPx(nonNegative ? Math.max(px, 0) : px) : `${m[1].toLowerCase()}(${absoluteLengths(fn.slice(m[0].length, -1), ctx, false, nest + 1)})`);
    i = j + 1;
    MATH_FN_START.lastIndex = i;
  }
  return out + absoluteLengthsOutsideUrl(s.slice(i), dims);
}
/**
 * url(…) の外の字の並びにだけ f を当てる。閉じない url( は、値の終わりで閉じる (CSS Syntax 3 §4.3.6: url はファイルの終わりでも終わる。
 * 閉じの「)」を必ず探すと、閉じない url( の並びで、出てくる所ごとに終わりまで読んで、長さの 2 乗の手間になる)
 */
function absoluteLengthsOutsideUrl(s: string, f: (s: string) => string): string {
  if (!/url\(/i.test(s)) return f(s);
  return s
    .split(/(url\((?:"[^"]*"|'[^']*'|[^)]*)(?:\)|$))/i)
    .map((part, k) => (k % 2 ? part : f(part)))
    .join('');
}

/**
 * 計算値の、長さ・百分率・百分率と長さの和の calc() (calc(50% + 10px) など。CSS Values 4 §10.11 の、百分率と長さの和に簡約した式) を、
 * 百分率 (pct。50% なら 50) と長さ (px) の和に分ける。min()・max()・clamp() の中の百分率など、和に分けられないものは undefined。
 * ctx は、計算値でない値 (ページの文脈の宣言など) の em・rem などの基準
 */
export function percentPlusLength(v: string, ctx: LenCtx = { fs: 16, rootFs: 16, vw: 0, vh: 0 }): { pct: number; px: number } | undefined {
  const s = trimCss(v).toLowerCase();
  if (/%/.test(s) && /(?<![\w-])(min|max|clamp)\(/.test(s)) return undefined;
  const px = lengthPx(s, { ...ctx, pct: 0 });
  const at100 = lengthPx(s, { ...ctx, pct: 100 });
  if (px === undefined || at100 === undefined) return undefined;
  return { pct: +(at100 - px).toFixed(6), px };
}

/**
 * 列の並びの repeat() の回数に書いた数学の関数 (repeat(calc(1 + 1), 10px)) を、整数にする (CSS Values 4 §10.9: <integer> の位置の
 * 計算の結果は、いちばん近い整数に丸める。CSS Grid 1 §7.2.3 の回数は 1 以上なので、1 より小さければ 1)。読めなければそのまま
 */
function gridRepeatCounts(raw: string, ctx: LenCtx): string {
  if (!/repeat\([\t\n\f\r ]*(calc|min|max|clamp|round|mod|rem|abs|sign)\(/i.test(raw)) return raw;
  return splitTop(raw, ' ', { brackets: true })
    .map((t) => {
      const m = GRID_REPEAT.exec(t);
      if (!m || !HAS_MATH_FUNCTION.test(m[1])) return t;
      // (calc() の中の calc() は、括弧と同じ。CSS Values 4 §10.1)
      const px = lengthPx(`calc((${m[1].replace(/\bcalc\(/gi, '(')}) * 1px)`, { ...ctx, pct: undefined });
      return px !== undefined && Number.isFinite(px) ? `repeat(${Math.max(1, Math.round(px))}, ${m[2]})` : t;
    })
    .join(' ');
}

/** var() の呼び出し (名前の一部でない var(。-var( や my-var( は、ほかの名前の関数) */
const VAR_FN = /(?<![\w-])var\(/i;

/** 値を語に分ける (括弧・文字列の外の空白で) */
const tokens = (v: string) => splitTop(v, ' ');

/** 数・整数の書き方 (Values 4 §5.2・§5.3)。読めるかの検査・計算値を決める所・一括指定を分ける所で使う (食い違うと、読めると判定した値が初期値になる) */
const CSS_NUMBER = /^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
const CSS_INTEGER = /^[+-]?\d+$/;

// ───────────────────────── SVG の表示の性質 ─────────────────────────

const SVG_NS = 'http://www.w3.org/2000/svg';
/**
 * 文書の中にじかに書いた <svg> に渡す、SVG の表示の性質: [継承するか, 初期値 (計算値の形)]。
 * 値の定義・初期値・継承は SVG 2 の 13 章 (https://www.w3.org/TR/SVG2/painting.html 、2026-11-10 取得): fill・fill-rule・fill-opacity は §13.4、
 * stroke・stroke-opacity・stroke-width・stroke-linecap・stroke-linejoin・stroke-miterlimit・stroke-dasharray・stroke-dashoffset は §13.5。
 * HTML の要素の箱には効かない (継承して、中の <svg> に届くだけ)。color と opacity は PROPS にある。
 * SVG の側 (svg.ts) が属性として読む性質も、同じ道で届ける (2026-11-11 取得):
 *  - clip-rule (CSS Masking 1 §6.2: nonzero | evenodd。継承する)
 *  - stop-color・stop-opacity (SVG 2 §14.2.4.2: 継承しない。初期値は black・1)
 *  - text-anchor (SVG 2 §11.10.1.1: start | middle | end。継承する)
 *  - marker-start・marker-mid・marker-end (SVG 2 §13.7.2: none | <marker-ref>。継承する。一括指定 marker は §13.7.3)
 *  - vector-effect (SVG 2 §8.13: 継承しない。svg.ts が描ける none・non-scaling-stroke・non-scaling-size だけを読む)
 */
const SVG_STYLE_PROPS: Record<string, [boolean, string]> = {
  fill: [true, 'rgb(0, 0, 0)'],
  stroke: [true, 'none'],
  'stroke-width': [true, '1px'],
  'fill-opacity': [true, '1'],
  'stroke-opacity': [true, '1'],
  'fill-rule': [true, 'nonzero'],
  'stroke-linecap': [true, 'butt'],
  'stroke-linejoin': [true, 'miter'],
  'stroke-miterlimit': [true, '4'],
  'stroke-dasharray': [true, 'none'],
  'stroke-dashoffset': [true, '0px'],
  'clip-rule': [true, 'nonzero'],
  'stop-color': [false, 'rgb(0, 0, 0)'],
  'stop-opacity': [false, '1'],
  'text-anchor': [true, 'start'],
  'marker-start': [true, 'none'],
  'marker-mid': [true, 'none'],
  'marker-end': [true, 'none'],
  'vector-effect': [false, 'none'],
};
const SVG_STYLE_PROP_NAMES = Object.keys(SVG_STYLE_PROPS);
const SVG_PRESENTATION_ATTRS = [...SVG_STYLE_PROP_NAMES, 'color', 'opacity'];
const SVG_STYLE_KEYWORDS: Record<string, RegExp> = {
  'fill-rule': /^(nonzero|evenodd)$/,
  'stroke-linecap': /^(butt|round|square)$/,
  'stroke-linejoin': /^(miter|round|bevel)$/,
  'clip-rule': /^(nonzero|evenodd)$/,
  'text-anchor': /^(start|middle|end)$/,
  // non-rotation・fixed-position (SVG 2 §8.13) は描けないので、読めない値にする
  'vector-effect': /^(none|non-scaling-stroke|non-scaling-size)$/,
};
/** fill の属性が別の意味を持つ要素 (アニメーションの要素。SVG 2 §6.6 の表) */
const SVG_ANIMATION = /^(animate|animatemotion|animatetransform|animatecolor|set)$/;

/**
 * SVG の表示の性質の値 → 計算値。読めない値は undefined (宣言を捨てる)。
 *  - <paint> (SVG 2 §13.2): none | <color> | <url> [none | <color>]? | context-fill | context-stroke。色は計算値にし、currentcolor は語のまま
 *    (CSS Color 4 §15.5: currentcolor の計算値はそれ自身)
 *  - 不透明度 (<'opacity'> = 数か百分率): 数にして [0, 1] に丸める (SVG 2 §13.4.3)
 *  - stroke-width・stroke-dashoffset (<length-percentage> | <number>): 数は利用者単位 (px)。計算値は絶対の長さか百分率。stroke-width の負の値は不正 (§13.5.3)
 *  - stroke-dasharray: none か、カンマか空白で区切った長さ・百分率・数の並び。負の値があれば不正 (§13.5.6)
 *  - stroke-miterlimit: 数。負の値は不正 (§13.5.5)
 */
function svgStyleValue(prop: string, raw: string, ctx: LenCtx, current?: string): string | undefined {
  const s = trimCss(raw);
  const l = s.toLowerCase();
  const color = (t: string) => {
    const c = parseColorWith(t, current);
    return c === undefined ? undefined : c === 'current' ? 'currentcolor' : fmtColor(c);
  };
  // 数 (利用者単位 = px)・長さ → px、百分率はそのまま
  const len = (t: string, nonNegative: boolean) => {
    if (/^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?%$/.test(t)) return nonNegative && parseFloat(t) < 0 ? undefined : `${parseFloat(t)}%`;
    const px = CSS_NUMBER.test(t) ? parseFloat(t) : lengthPx(t, { ...ctx, pct: undefined });
    return px === undefined || !Number.isFinite(px) || (nonNegative && px < 0) ? undefined : fmtPx(px);
  };
  switch (prop) {
    case 'fill':
    case 'stroke': {
      if (l === 'none' || l === 'context-fill' || l === 'context-stroke') return l;
      const u = /^(url\((?:"[^"]*"|'[^']*'|[^()"']*)\))[\t\n\f\r ]*(.*)$/i.exec(s);
      if (!u) return color(s);
      if (!u[2]) return u[1];
      const fb = u[2].toLowerCase() === 'none' ? 'none' : color(u[2]);
      return fb === undefined ? undefined : `${u[1]} ${fb}`;
    }
    case 'stop-color':
      // <color> (SVG 2 §14.2.4.2)
      return color(s);
    case 'marker-start':
    case 'marker-mid':
    case 'marker-end':
      // none | <marker-ref> (= <url>。SVG 2 §13.7.2)
      return l === 'none' ? l : /^url\((?:"[^"]*"|'[^']*'|[^()"']*)\)$/i.test(s) ? s : undefined;
    case 'fill-opacity':
    case 'stop-opacity':
    case 'stroke-opacity': {
      const n = CSS_NUMBER.test(l) ? parseFloat(l) : /^[+-]?(\d+(?:\.\d*)?|\.\d+)%$/.test(l) ? parseFloat(l) / 100 : NaN;
      return Number.isFinite(n) ? String(+Math.min(1, Math.max(0, n)).toFixed(4)) : undefined;
    }
    case 'stroke-width':
      return len(l, true);
    case 'stroke-dashoffset':
      return len(l, false);
    case 'stroke-miterlimit':
      return CSS_NUMBER.test(l) && parseFloat(l) >= 0 ? String(parseFloat(l)) : undefined;
    case 'stroke-dasharray': {
      if (l === 'none') return l;
      const parts = splitTop(l, ',', { keepEmpty: true }).map((g) => tokens(g));
      if (!parts.length || parts.some((g) => !g.length)) return undefined;
      const out = parts.flat().map((t) => len(t, true));
      return out.every((x) => x !== undefined) ? out.join(' ') : undefined;
    }
    default:
      return SVG_STYLE_KEYWORDS[prop]?.test(l) ? l : undefined;
  }
}
/** 計算値 → 書き出す SVG の値 (px の長さは利用者単位の数。currentcolor は SVG の書き方) */
const svgStyleText = (prop: string, v: string) =>
  prop === 'stroke-width' || prop === 'stroke-dashoffset' || prop === 'stroke-dasharray' ? v.replace(/px\b/g, '') : v.replace(/\bcurrentcolor\b/g, 'currentColor');

/**
 * text-indent の値を、長さ (百分率) の部分と hanging・each-line の語に分ける (CSS Text 3 §8.1:
 * [ <length-percentage> ] && hanging? && each-line?)。構文に合わなければ undefined
 */
export function splitTextIndent(v: string): { len: string; kws: string[] } | undefined {
  const ts = tokens(trimCss(v));
  const kws = ts.filter((t) => /^(hanging|each-line)$/i.test(t)).map((t) => t.toLowerCase());
  const rest = ts.filter((t) => !/^(hanging|each-line)$/i.test(t));
  if (rest.length !== 1 || new Set(kws).size !== kws.length) return undefined;
  return { len: rest[0], kws };
}

// ───────────────────────── 一括指定 ─────────────────────────

const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const BORDER_STYLES = /^(none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/;
/** アンテナハウスの拡張の線種 (CSS の値ではない)。cascadeStyles の ahBorderStyles のときだけ読む */
const AH_BORDER_STYLES = /^(dot-dash|dot-dot-dash|wave)$/;
/**
 * アンテナハウスの拡張の読み方 (cascadeStyles の設定から作り、expand・valid に引数で渡す。モジュール全体の状態にはしない:
 * 計算値は style() が呼ばれたときに遅延して決まるので、別の設定の cascadeStyles が後から作られても、前の StyleSource の計算に効かない)
 *  - ahBorderStyles: 線種 dot-dash・dot-dot-dash・wave を border-style の値として読む
 *  - ahCounterFlags: counter() の名前の後の physical・reverse を読む
 */
export interface AhFlags {
  ahBorderStyles: boolean;
  ahCounterFlags: boolean;
  /** 数の式 (calc() など) の中の、型の無い attr() を数として読む (resolveAttrFunctions)。省けば読まない */
  ahAttrNumber?: boolean;
  /**
   * 自前で読む宣言 (htmlPaged の isPagedDecl) のうち、接頭辞の無い名前に書いた拡張の値 (float: top など・width: <数>gr・text-align: inside・
   * cmyk()・rgb-icc()。htmlPaged の compatOnlyValue) を読む。@supports の答えに使う (読み込みは HtmlImportOptions.ahCssExtensions)。省けば読まない
   */
  ahPagedValues?: boolean;
}
/** 拡張を読まない (ブラウザと同じ) */
const NO_AH: AhFlags = { ahBorderStyles: false, ahCounterFlags: false };
/** 拡張をすべて読む (アンテナハウス互換。compat.ts の ahCascadeOptions と、prepareHtml の @supports の読み方) */
export const ALL_AH: AhFlags = { ahBorderStyles: true, ahCounterFlags: true, ahAttrNumber: true, ahPagedValues: true };
const isBorderStyle = (t: string, ah: AhFlags) => BORDER_STYLES.test(t) || (ah.ahBorderStyles && AH_BORDER_STYLES.test(t));
const isLenLike = (t: string) => /^(-?(?:\d+(?:\.\d*)?|\.\d+)[a-z%]*|calc\(.*\)|min\(.*\)|max\(.*\)|clamp\(.*\)|var\(.*\))$/i.test(t);
const isColorLike = (t: string) => parseColor(t) !== undefined || /^var\(/i.test(t);
/**
 * 印刷の色の関数: device-cmyk() (CSS Color 5 §12.1 の <color>)。互換の指定のときは、アンテナハウスの cmyk()・rgb-icc() も (htmlPaged の compatOnlyValue)。
 * カスケードは画面の色として読まないので、一括指定 (border・background) の中では色の値として受け、分けた性質の色は既定の色にする。
 * 印刷の色そのものは、読み込みが自前で読んだ宣言から拾う (htmlImport の borderPrint・printOf)。受けないと、一括指定の宣言ごと読めない
 * 宣言として捨てられ、罫線の幅・線種や背景の画像まで消える
 */
const isPrintColor = (t: string, ah: AhFlags) => /^device-cmyk\(.*\)$/i.test(t) || (!!ah.ahPagedValues && /^(?:cmyk|rgb-icc)\(.*\)$/i.test(t));

function fourSides(v: string): [string, string, string, string] {
  const t = tokens(v);
  const [a, b = a, c = a, d = b] = t;
  return [a, b, c, d];
}

/** font の一括指定が初期値に戻すだけの性質 (Fonts 4 §2.7 の Reset Implicitly のうち、ここで扱うもの) */
const FONT_RESET_ONLY: Array<[string, string]> = [
  ['font-variant-numeric', 'normal'],
  ['font-variant-east-asian', 'normal'],
  ['font-variant-ligatures', 'normal'],
  ['font-variant-position', 'normal'],
  ['font-kerning', 'auto'],
  ['font-feature-settings', 'normal'],
  ['font-optical-sizing', 'auto'],
  ['font-variation-settings', 'normal'],
  ['font-language-override', 'normal'],
  ['font-variant-alternates', 'normal'],
  ['font-size-adjust', 'none'],
];

/** Kumiori の知っているプロパティか: PROPS にある (論理のプロパティは物理に直して)、または一括指定を分けた性質がすべて PROPS にある */
export function isKnownCssProperty(prop: string, value = '', ah: AhFlags = NO_AH): boolean {
  const known = (p: string) => !!PROPS[p] || !!SVG_STYLE_PROPS[p] || !!PROPS[logicalToPhysical(p, 'horizontal-tb', 'ltr') ?? ''];
  if (known(prop)) return true;
  // 一括指定は、値が読めなくて分けられないとき (text-wrap: bogus など) も、名前は知っているので、初期値で分けた性質で見る
  // (読めない値の宣言は、ほかの性質と同じく、知らない性質としては数えずに捨てる。CSS 2.1 §4.2)
  let parts = expand(prop, value, ah);
  if (!parts.length) parts = expand(prop, 'initial', ah);
  return parts.length > 0 && parts.every(([p]) => p !== prop && known(p));
}

/**
 * @supports の宣言 (と @import の supports()) に、対応していると答えるか。CSS Conditional 3 §6.1 (Definition of support):
 * 宣言を、規則の中で (構文の誤りとして捨てずに) 受け付けるときに対応しているとし、性質と値の両方を「使える水準で」実装していなければ、
 * 受け付けても対応していると答えてもいけない。値の一部だけを実装しているものも、対応しているとは答えない。
 *  - 名前を知らない性質は偽 (印刷に関わらない性質 (animation-*・cursor など) も、読まないので偽)
 *  - 名前は読むが組版に使わない性質 (cssUnsupported の UNSUPPORTED_CSS_PROPERTIES。text-shadow・outline など) は偽
 *  - 対応している性質の、読まない値 (UNSUPPORTED_CSS_VALUES。hyphenate-limit-last: page など。3D の変換 (transform: rotateX() など) も) は偽
 *  - 一括指定は、分けた性質のどれかが上の 2 つに当たれば偽 (未対応の性質を初期値に戻すだけの一括指定は真)
 *  - 値が読めない宣言は偽 (display: foo・color: notacolor など)。カスケードが宣言を構文の誤りとして捨てるかの検査
 *    (cascadeDecls の、一括指定を分けて valid で調べる検査) と同じ判定を通す: 一括指定は、分けられない値・分けた性質のどれかが読めない値なら偽。
 *    値の無い宣言 (display: ) も偽
 *  - var() を含む値は、性質が上の 3 つに当たらなければ真 (Variables 1 §3: var() を含む値は、構文を調べる時点では有効とみなし、
 *    置き換えた後の計算値の時点で調べる。@supports は置き換える前に答えるので、読めるかは決まらない)
 *  - カスタム プロパティ (--x: 何でも) は、ここへ来る前に真 (htmlPaged の matchSupports。Variables 1 §2.1: 値の構文はほぼ何でも受け付ける)
 * アンテナハウスの拡張の値 (線種 dot-dash など・counter() の physical・reverse) は、互換の指定 (--style ah) のときだけカスケードが読むので、
 * @supports もそのときだけ真にする (ah = カスケードに渡すのと同じ読み方。省けば拡張を読まない)。§6.1 の注記: 機能を入り切りする
 * 開発者向けの設定は、対応の定義に効く (試しの機能を入り切りする設定で、対応しているかどうかが変わってよい)。
 * 互換の指定によらず読む拡張 (-ah- の付いたプロパティなど) は、どちらのときも受け付けるので、どちらのときも真。
 * counter() の拡張は、互換の指定のときも、使える書き方 (counter(page physical)) だけを真にする。
 * display: grid のように、性質と値は読み、働きの一部が未対応のものも真のまま
 */
export function supportsCssDeclaration(prop: string, value: string, ah: AhFlags = NO_AH): boolean {
  const p = prop.toLowerCase();
  const v = stripImportant(value);
  const unsupported = (lp: string, lv: string, longhandOfShorthand: boolean) => {
    const t = trimCss(lv).toLowerCase();
    if (UNSUPPORTED_CSS_PROPERTIES.has(lp)) return !longhandOfShorthand || !(t === (PROPS[lp]?.[1] ?? '').toLowerCase() || /^(inherit|initial|unset|revert|revert-layer)$/.test(t));
    // 3D の変換 (transform の 3D の関数など) は読まない
    if (is3dTransformValue(lp, t)) return true;
    return !!UNSUPPORTED_CSS_VALUES[lp]?.includes(t);
  };
  if (unsupported(p, v, false)) return false;
  // var() を含む値は、性質を知っているかを、var() の無い仮の値で見る (一括指定は、値が無いと分けられない)
  // attr() を含む値も、置き換えた後に構文を調べるので、ここでは有効とみなす (CSS Values 5 §7.7。content などは attr() を自前で読むので除く)
  // (var() は、名前の一部でない var( だけ。-var( は、名前 -var の関数で、var() ではない: CSS Syntax 3 §4.3.4・CSS Variables 1 §3)
  const hasVar = VAR_FN.test(v) || (substitutesAttr(p) && ATTR_FN_RE.test(v));
  if (!isKnownCssProperty(p, v, ah) && !(hasVar && isKnownCssProperty(p, 'initial'))) return false;
  if (hasVar) return true;
  const parts = expand(p, v, ah);
  if (parts.some(([lp, lv]) => lp !== p && unsupported(lp, lv, true))) return false;
  // 値が読めるか (カスケードが宣言を捨てるかの検査と同じ。cascadeDecls)
  if (!v || !parts.length) return false;
  // counter() の拡張のうち、使えるのは counter(page physical) だけ (htmlImport の evalContent)。ほかの書き方 (reverse・page でない
  // カウンタの physical) は、互換のカスケードが宣言として受け付けても何も出さないので、対応しているとは答えない (§6.1: 使える水準)
  if (p === 'content' && ah.ahCounterFlags) {
    const bare = v.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '"s"');
    for (const m of bare.matchAll(/\bcounter\(([^(),]*)/gi)) {
      const words = trimCss(m[1]).toLowerCase().split(/[\t\n\f\r ]+/);
      if (words.length > 1 && !(words.length === 2 && words[0] === 'page' && words[1] === 'physical')) return false;
    }
  }
  return parts.every(([lp, lv]) => valid(lp, lv, ANY_CTX, ah));
}
setSupportsDecl(supportsCssDeclaration);

/**
 * 作成者の宣言を、カスケードが読めない値の宣言として捨てるか (cascadeDecls と同じ判定: 一括指定は、分けられない値・分けた性質のどれかが
 * 読めない値なら捨てる。CSS 2.1 §4.2・CSS Syntax 3 §8.1)。値の無い宣言も捨てる。
 * var()・attr() を含む値は偽 (Variables 1 §3・Values 5 §7.7.1: 置き換えた後の計算値の時点で調べるので、字面では決まらない)。
 * ah はカスケードに渡すのと同じ読み方 (互換の指定のときの拡張の線種など)
 */
export function isDroppedCssDeclaration(prop: string, value: string, ah: AhFlags = NO_AH): boolean {
  const p = prop.toLowerCase();
  const v = stripImportant(value);
  if (VAR_FN.test(v) || (substitutesAttr(p) && ATTR_FN_RE.test(v))) return false;
  if (!v) return true;
  const parts = expand(p, v, ah);
  return !parts.length || parts.some(([lp, lv]) => !valid(lp, lv, ANY_CTX, ah));
}

/** 一括指定を分けた結果 ([性質, 値] の並び) */
type Longhands = Array<[string, string]>;
/** 一括指定を分ける関数。v は前後の空白を除いた値、global は大域のキーワード (inherit など) か */
type Expander = (prop: string, v: string, global: boolean, ah: AhFlags) => Longhands;

const GLOBAL_KEYWORD = /^(inherit|initial|unset|revert|revert-layer)$/i;
/** 同じ値を、それぞれの性質に */
const each = (props: readonly string[], v: string): Longhands => props.map((p) => [p, v] as [string, string]);
/** 1〜2 値 (start end) の一括指定を、start・end の性質に */
const startEnd = (start: string, end: string, v: string, global: boolean): Longhands => {
  const [a, b = a] = global ? [v, v] : tokens(v);
  return [[start, a], [end, b]];
};

/** 四辺の一括指定 (margin・padding・inset・border-width など): 性質の名前は side(辺) で作る */
const fourSideShorthand =
  (side: (prop: string, s: (typeof SIDES)[number]) => string): Expander =>
  (prop, v, global) => {
    if (global) return each(SIDES.map((s) => side(prop, s)), v);
    const f = fourSides(v);
    return SIDES.map((s, k) => [side(prop, s), f[k]]);
  };

/** border・border-<辺>・column-rule: 幅・線種・色を語の種類で振り分ける */
const borderShorthand: Expander = (prop, v, global, ah) => {
  const sides = prop === 'border' ? [...SIDES] : prop === 'column-rule' ? [''] : [prop.slice(7)];
  const pre = (s: string) => (prop === 'column-rule' ? 'column-rule-' : `border-${s}-`);
  if (global) return sides.flatMap((s) => ['width', 'style', 'color'].map((k) => [pre(s) + k, v] as [string, string]));
  let w = 'medium';
  let st = 'none';
  let col = 'currentcolor';
  for (const t of tokens(v)) {
    if (isBorderStyle(t.toLowerCase(), ah)) st = t.toLowerCase();
    else if (/^(thin|medium|thick)$/i.test(t) || isLenLike(t)) w = t;
    else if (isPrintColor(t, ah)) col = 'currentcolor';
    else col = t;
  }
  return sides.flatMap((s) => [[pre(s) + 'width', w], [pre(s) + 'style', st], [pre(s) + 'color', col]] as Longhands);
};

/**
 * background の一括指定 (Backgrounds 3 §2.10: <bg-layer># , <final-bg-layer>)。層ごとの画像・繰り返し・位置・大きさ・基準の領域・描く範囲・
 * 固定を、それぞれの性質のコンマ区切りの並びにする (§2.1)。色は最後の層にだけ書ける。
 * 箱の語 (<visual-box>) は、1 つなら background-origin と background-clip の両方、2 つなら 1 つ目が origin、2 つ目が clip (§2.10)。
 * どの種類にも当たらない語 (-webkit-linear-gradient() など、読めない値) があれば、宣言ごと読めない (空を返す。前の宣言を消さない。
 * CSS 2.1 §4.2: 読めない値の宣言は無視する)。Backgrounds 4 の text (描く範囲) は background-clip だけを text にする
 */
const backgroundShorthand: Expander = (_prop, v, global, ah) => {
  const props = ['background-color', 'background-image', 'background-repeat', 'background-position-x', 'background-position-y', 'background-size', 'background-origin', 'background-clip', 'background-attachment'];
  if (global) return each(props, v);
  const layers = splitTop(v, ',', { keepEmpty: true });
  let color = 'rgba(0, 0, 0, 0)';
  const images: string[] = [];
  const repeats: string[] = [];
  const xs: string[] = [];
  const ys: string[] = [];
  const sizes: string[] = [];
  const origins: string[] = [];
  const clips: string[] = [];
  const attachments: string[] = [];
  for (let li = 0; li < layers.length; li++) {
    const isLast = li === layers.length - 1;
    // 位置と大きさを分ける / は、括弧 (url() など) の外のものだけ
    let depth = 0;
    const spaced = [...layers[li]].map((ch) => (ch === '(' ? (depth++, ch) : ch === ')' ? (depth--, ch) : ch === '/' && depth === 0 ? ' / ' : ch)).join('');
    const ts = tokens(spaced);
    if (!ts.length) return [];
    let lImage: string | undefined;
    let lRepeat: string | undefined;
    const lPos: string[] = [];
    let lSize: string | undefined;
    let lAttachment: string | undefined;
    const lBoxes: string[] = [];
    let lText = false;
    for (let k = 0; k < ts.length; k++) {
      const t = ts[k];
      const tl = t.toLowerCase();
      if (/^(url|(repeating-)?(linear|radial|conic)-gradient|image-set)\(/i.test(t) || tl === 'none') lImage = t;
      else if (/^(repeat|no-repeat|repeat-x|repeat-y|space|round)$/.test(tl)) lRepeat = lRepeat === undefined || lRepeat === 'repeat' || !/^(repeat|no-repeat|space|round)$/.test(tl) ? tl : `${lRepeat} ${tl}`;
      else if (t === '/') {
        const sz: string[] = [];
        while (k + 1 < ts.length && (isLenLike(ts[k + 1]) || /^(auto|cover|contain)$/i.test(ts[k + 1]))) sz.push(ts[++k]);
        if (!sz.length) return [];
        lSize = sz.join(' ');
      } else if (/^(left|right|top|bottom|center)$/.test(tl) || isLenLike(t)) lPos.push(t);
      else if (/^(scroll|fixed|local)$/.test(tl)) lAttachment = tl;
      else if (/^(border-box|padding-box|content-box)$/.test(tl)) lBoxes.push(tl);
      // 描く範囲の text (CSS Backgrounds 4 §2.1 の <bg-clip>): background-clip だけを text にする (background-origin は変えない)
      else if (tl === 'text' && !lText) lText = true;
      else if (isColorLike(t)) {
        // 色は最後の層だけ。var() は何になるか分からないので通す (色としては使わない)
        if (/^var\(/i.test(t)) continue;
        if (!isLast) return [];
        color = t;
      } else if (isPrintColor(t, ah)) {
        // 印刷の色 (上の isPrintColor)。色は最後の層だけ。分けた background-color は透明のまま
        if (!isLast) return [];
      } else return [];
    }
    if (lBoxes.length > 2 || (lText && lBoxes.length > 1)) return [];
    const [px, py] = positionXY(lPos);
    images.push(lImage ?? 'none');
    repeats.push(lRepeat ?? 'repeat');
    xs.push(px);
    ys.push(py);
    sizes.push(lSize ?? 'auto');
    origins.push(lBoxes[0] ?? 'padding-box');
    clips.push(lText ? 'text' : (lBoxes[1] ?? lBoxes[0] ?? 'border-box'));
    attachments.push(lAttachment ?? 'scroll');
  }
  const list = (a: string[]) => a.join(', ');
  return [
    ['background-color', color],
    ['background-image', list(images)],
    ['background-repeat', list(repeats)],
    ['background-position-x', list(xs)],
    ['background-position-y', list(ys)],
    ['background-size', list(sizes)],
    ['background-origin', list(origins)],
    ['background-clip', list(clips)],
    ['background-attachment', list(attachments)],
  ];
};

const fontVariantShorthand: Expander = (_prop, v, global) => {
  // 一括指定 (Fonts 4 §6.11): 値の語を、それぞれの個別の指定に振り分ける。none は合字だけ none、ほかは normal
  const parts = ['font-variant-ligatures', 'font-variant-caps', 'font-variant-numeric', 'font-variant-east-asian', 'font-variant-position', 'font-variant-alternates'];
  if (global) return [['font-variant', v], ...each(parts, v)];
  const t = trimCss(v).toLowerCase();
  const out: Record<string, string[]> = Object.fromEntries(parts.map((p) => [p, []]));
  if (t !== 'normal' && t !== 'none')
    for (const w of tokens(t)) {
      if (/^(no-)?(common|discretionary|historical)-ligatures$|^(no-)?contextual$/.test(w)) out['font-variant-ligatures'].push(w);
      else if (/^(small-caps|all-small-caps|petite-caps|all-petite-caps|unicase|titling-caps)$/.test(w)) out['font-variant-caps'].push(w);
      else if (/^(lining-nums|oldstyle-nums|proportional-nums|tabular-nums|diagonal-fractions|stacked-fractions|ordinal|slashed-zero)$/.test(w)) out['font-variant-numeric'].push(w);
      else if (/^(jis78|jis83|jis90|jis04|simplified|traditional|full-width|proportional-width|ruby)$/.test(w)) out['font-variant-east-asian'].push(w);
      else if (/^(sub|super)$/.test(w)) out['font-variant-position'].push(w);
      else if (/^(historical-forms|(stylistic|styleset|character-variant|swash|ornaments|annotation)\(.*\))$/s.test(w)) out['font-variant-alternates'].push(w);
      else return []; // 知らない値: 宣言を捨てる
    }
  return [
    ['font-variant', trimCss(v)],
    ...parts.map((p): [string, string] => [p, t === 'none' && p === 'font-variant-ligatures' ? 'none' : out[p].join(' ') || 'normal']),
  ];
};

const fontShorthand: Expander = (_prop, v, global) => {
  // 指定できるものと、初期値に戻すだけのもの (Fonts 4 §2.7)
  const props = ['font-style', 'font-variant', 'font-variant-caps', 'font-weight', 'font-stretch', 'font-size', 'line-height', 'font-family', ...FONT_RESET_ONLY.map(([p]) => p)];
  if (global) return each(props, v);
  // 「/」の前後の空白を除いて ' / ' にする (v.replace(/\s*\/\s*/g, ' / ') と同じ結果。その正規表現は、空白の長い並びで 2 乗の時間がかかった)
  const slashParts = v.split('/');
  const ts = tokens(slashParts.map((x, i) => (i > 0 ? (i < slashParts.length - 1 ? trimCss(x) : trimCssStart(x)) : slashParts.length > 1 ? trimCssEnd(x) : x)).join(' / '));
  const out: Record<string, string> = { 'font-style': 'normal', 'font-variant': 'normal', 'font-variant-caps': 'normal', 'font-weight': 'normal', 'font-stretch': 'normal', 'line-height': 'normal', ...Object.fromEntries(FONT_RESET_ONLY) };
  let k = 0;
  for (; k < ts.length; k++) {
    const t = ts[k].toLowerCase();
    if (t === 'normal') continue;
    if (/^(italic|oblique)$/.test(t)) out['font-style'] = t;
    else if (t === 'small-caps') out['font-variant'] = out['font-variant-caps'] = t;
    // 太さ (Fonts 4 §2.2 の <font-weight-absolute> = normal | bold | <number [1,1000]>、bolder・lighter)。数は font-weight の
    // 宣言と同じ読み方 (550.5・+700・50 も太さ。範囲の外の数は太さではない)
    else if (/^(bold|bolder|lighter)$/.test(t) || (CSS_NUMBER.test(t) && parseFloat(t) >= 1 && parseFloat(t) <= 1000)) out['font-weight'] = t;
    else if (/condensed|expanded/.test(t)) out['font-stretch'] = t;
    else break;
  }
  if (k >= ts.length) return []; // システムの書体 (caption など) は読まない
  out['font-size'] = ts[k++];
  if (ts[k] === '/') {
    out['line-height'] = ts[k + 1] ?? 'normal';
    k += 2;
  }
  out['font-family'] = ts.slice(k).join(' ');
  if (!out['font-family']) return [];
  return Object.entries(out);
};

const listStyleShorthand: Expander = (_prop, v, global) => {
  if (global) return each(['list-style-type', 'list-style-position', 'list-style-image'], v);
  let type = 'disc';
  let position = 'outside';
  let image = 'none';
  let nones = 0;
  // <'list-style-position'> || <'list-style-image'> || <'list-style-type'> (Lists 3 §3.6): それぞれ 1 つまで。none は、書いていない
  // type と image の両方に当たるので 2 つまで。合わなければ宣言ごと読めない (以前は、後の語で上書きしていた)
  const seen = { position: 0, image: 0, type: 0 };
  for (const t of tokens(v)) {
    const tl = t.toLowerCase();
    if (tl === 'inside' || tl === 'outside') (position = tl), seen.position++;
    else if (/^url\(/.test(tl)) (image = t), seen.image++;
    else if (tl === 'none') nones++;
    else (type = t), seen.type++;
  }
  if (seen.position > 1 || seen.image > 1 || seen.type > 1 || nones + seen.image + seen.type > 2) return [];
  if (nones && type === 'disc') type = 'none';
  return [['list-style-type', type], ['list-style-position', position], ['list-style-image', image]];
};

const textDecorationShorthand: Expander = (_prop, v, global) => {
  // 一括指定 (Text Decoration 3 §2.4 の <line> || <style> || <color> に、Text Decoration 4 §2.6 で太さが加わった)。
  // 書いていないものは初期値に戻す。text-underline-position・text-underline-offset は含まない (戻さない)
  if (global) return each(['text-decoration-line', 'text-decoration-style', 'text-decoration-color', 'text-decoration-thickness'], v);
  const lines: string[] = [];
  let style = 'solid';
  let color = 'currentcolor';
  let thickness = 'auto';
  // どの種類にも当たらない語・同じ種類の 2 つ目の語があれば、宣言ごと読めない (空を返す。CSS 2.1 §4.2。以前は読み飛ばしていた)
  const seen = { style: 0, color: 0, thickness: 0, none: 0 };
  for (const t of tokens(v)) {
    const tl = t.toLowerCase();
    if (/^(underline|overline|line-through|blink)$/.test(tl)) lines.push(tl);
    // spelling-error・grammar-error (Text Decoration 4 §2.1) は線を引かない (これまでどおり、線は none として分ける)
    else if (/^(spelling-error|grammar-error)$/.test(tl)) seen.none++;
    else if (/^(solid|double|dotted|dashed|wavy)$/.test(tl)) (style = tl), seen.style++;
    else if (tl === 'auto' || tl === 'from-font' || lengthPx(tl, { ...ANY_CTX, pct: 100 }) !== undefined) (thickness = tl), seen.thickness++;
    else if (tl === 'none') seen.none++;
    else if (isColorLike(t)) (color = t), seen.color++;
    else return [];
  }
  if (seen.style > 1 || seen.color > 1 || seen.thickness > 1 || seen.none > 1 || (seen.none && lines.length) || new Set(lines).size !== lines.length) return [];
  return [['text-decoration-line', lines.join(' ') || 'none'], ['text-decoration-style', style], ['text-decoration-color', color], ['text-decoration-thickness', thickness]];
};

/** 圏点の一括指定 (Text Decoration 3 §3.3: <'text-emphasis-style'> || <'text-emphasis-color'>)。書いていないものは初期値に戻す。位置は含まない */
const textEmphasisShorthand: Expander = (_prop, v, global) => {
  if (global) return each(['text-emphasis-style', 'text-emphasis-color'], v);
  const style: string[] = [];
  let color = 'currentcolor';
  for (const t of tokens(v)) {
    // 圏点にする文字列 ('＊' など) と形の語は style、それ以外で色として読めるものは color
    if (!/^["']/.test(t) && !/^(none|filled|open|dot|circle|double-circle|triangle|sesame)$/i.test(t) && isColorLike(t)) color = t;
    else style.push(t);
  }
  return [['text-emphasis-style', style.join(' ') || 'none'], ['text-emphasis-color', color]];
};

const flexShorthand: Expander = (_prop, v, global) => {
  if (global) return each(['flex-grow', 'flex-shrink', 'flex-basis'], v);
  const lv = v.toLowerCase();
  if (lv === 'none') return [['flex-grow', '0'], ['flex-shrink', '0'], ['flex-basis', 'auto']];
  if (lv === 'auto') return [['flex-grow', '1'], ['flex-shrink', '1'], ['flex-basis', 'auto']];
  const nums: string[] = [];
  let basis = '0%';
  let bases = 0;
  for (const t of tokens(v)) {
    if (/^-?[\d.]+$/.test(t)) nums.push(t);
    else (basis = t), bases++;
  }
  // none | [ <'flex-grow'> <'flex-shrink'>? || <'flex-basis'> ] (Flexbox 1 §7.1): 数は 2 つまで (3 つ目の単位の無い 0 は flex-basis)、
  // flex-basis は 1 つまで。合わなければ宣言ごと読めない (以前は、余りの語を読み飛ばしていた)
  if (bases > 1 || nums.length > 3 || (nums.length === 3 && (bases > 0 || parseFloat(nums[2]) !== 0))) return [];
  return [['flex-grow', nums[0] ?? '1'], ['flex-shrink', nums[1] ?? '1'], ['flex-basis', basis]];
};

/**
 * grid の配置の一括指定の値を、括弧・文字列の外の「/」で分ける (CSS Grid 1 §8.4)。max より多い・空の部分があれば [undefined]
 */
function gridLineHalves(v: string, max: number): Array<string | undefined> {
  const parts = splitTop(v, '/', { keepEmpty: true });
  if (!parts.length || parts.length > max || parts.some((x) => !x)) return [undefined];
  return parts;
}

/** 省いた <grid-line> の値 (§8.4): 対になる値が <custom-ident> だけなら、その名前。ほかは auto */
function gridLineDefault(a: string): string {
  return parseGridLine(a)?.kind === 'ident' ? trimCss(a) : 'auto';
}

/**
 * grid-template の一括指定 (CSS Grid 1 §7.4) を、行・列・領域の値に分ける。読めなければ undefined。
 *  - none: どれも none
 *  - <'grid-template-rows'> / <'grid-template-columns'>: 領域は none
 *  - [ <line-names>? <string> <track-size>? <line-names>? ]+ [ / <explicit-track-list> ]?: 文字列が領域、文字列の後ろの大きさ
 *    (無ければ auto) が行の大きさ、前後の線の名前が行の線の名前 (隣り合う名前はつなぐ)。列は「/」の後ろ (無ければ none)
 */
function gridTemplateShorthand(v: string): { rows: string; columns: string; areas: string } | undefined {
  if (/^none$/i.test(trimCss(v))) return { rows: 'none', columns: 'none', areas: 'none' };
  const parts = splitTop(v, '/', { keepEmpty: true });
  if (parts.length > 2 || parts.some((x) => !x)) return undefined;
  const left = splitTop(parts[0], ' ', { brackets: true });
  if (!left.some((t) => /^["']/.test(t))) {
    if (parts.length !== 2) return undefined;
    return { rows: parts[0], columns: parts[1], areas: 'none' };
  }
  // 領域の書き方: 列の並びは、auto-fill・auto-fit の repeat() を書けない (<explicit-track-list>)
  if (parts[1] !== undefined && /repeat\([\t\n\f\r ]*auto-(fill|fit)/i.test(parts[1])) return undefined;
  const strs: string[] = [];
  const rows: string[] = [];
  let names: string[] = [];
  let state: 'start' | 'string' | 'size' | 'after' | 'before' = 'start';
  const flushNames = () => {
    if (names.length) rows.push(`[${names.join(' ')}]`);
    names = [];
  };
  for (const t of left) {
    if (t.startsWith('[')) {
      if (!t.endsWith(']')) return undefined;
      // 行の後ろの名前と、次の行 (文字列) の前の名前は、つないで 1 つの線の名前にする。行と行の間に書ける名前の並びは、その 2 つまで
      if (state === 'before' || (state === 'start' && names.length)) return undefined;
      if (state === 'string') rows.push('auto');
      pushAll(names, trimCss(t.slice(1, -1)).split(/[\t\n\f\r ]+/).filter(Boolean));
      const was = state as 'start' | 'string' | 'size' | 'after' | 'before';
      state = was === 'string' || was === 'size' ? 'after' : was === 'after' ? 'before' : was;
      continue;
    }
    if (/^["']/.test(t)) {
      if (state === 'string') rows.push('auto');
      flushNames();
      strs.push(t);
      state = 'string';
      continue;
    }
    // 大きさ (repeat() は書けない: <track-size>)
    if (state !== 'string' || /^repeat\(/i.test(t)) return undefined;
    rows.push(t);
    state = 'size';
  }
  if (state === 'string') rows.push('auto');
  flushNames();
  if (!strs.length) return undefined;
  return { rows: rows.join(' '), columns: parts[1] ?? 'none', areas: strs.join(' ') };
}

/**
 * grid の一括指定 (CSS Grid 1 §7.8) を分ける。読めなければ undefined。
 *  - <'grid-template'>: 暗黙の大きさは auto、流れは row
 *  - <'grid-template-rows'> / [ auto-flow && dense? ] <'grid-auto-columns'>?: 流れは column
 *  - [ auto-flow && dense? ] <'grid-auto-rows'>? / <'grid-template-columns'>: 流れは row
 */
function gridShorthand(v: string): { rows: string; columns: string; areas: string; autoRows: string; autoColumns: string; flow: string } | undefined {
  const parts = splitTop(v, '/', { keepEmpty: true });
  const hasFlow = (x: string) => splitTop(x, ' ', { brackets: true }).some((t) => /^auto-flow$/i.test(t));
  if (!parts.some(hasFlow)) {
    const t = gridTemplateShorthand(v);
    return t ? { ...t, autoRows: 'auto', autoColumns: 'auto', flow: 'row' } : undefined;
  }
  if (parts.length !== 2 || parts.some((x) => !x) || (hasFlow(parts[0]) && hasFlow(parts[1]))) return undefined;
  const side = hasFlow(parts[0]) ? 0 : 1;
  const ts = splitTop(parts[side], ' ', { brackets: true });
  // auto-flow && dense? は、並びの先頭 (順は問わない)。残りが暗黙の大きさ
  let k = 0;
  let dense = false;
  let flow = 0;
  while (k < ts.length && /^(auto-flow|dense)$/i.test(ts[k])) {
    if (/^dense$/i.test(ts[k])) {
      if (dense) return undefined;
      dense = true;
    } else if (flow++) return undefined;
    k++;
  }
  if (!flow) return undefined;
  const sizes = ts.slice(k).join(' ') || 'auto';
  const f = `${side === 0 ? 'row' : 'column'}${dense ? ' dense' : ''}`;
  return side === 0
    ? { rows: 'none', columns: parts[1], areas: 'none', autoRows: sizes, autoColumns: 'auto', flow: f }
    : { rows: parts[0], columns: 'none', areas: 'none', autoRows: 'auto', autoColumns: sizes, flow: f };
}

/**
 * 一括指定ごとの、個別の性質への分け方の表 (ここに無い性質はそのまま 1 つの宣言)。
 * 論理的な性質 (margin-block など) は論理的な名前のまま持ち、要素の書字方向が決まってから物理的な性質に写す (Logical 1 §4。logicalToPhysical)
 */
const SHORTHANDS = new Map<string, Expander>();
const shorthand = (props: string[], f: Expander) => props.forEach((p) => SHORTHANDS.set(p, f));

// all: direction・unicode-bidi とカスタム プロパティのほかのすべて。値は大域のキーワードだけ (Cascade 5 §3.2)
shorthand(['all'], (_p, v, global) => (global ? each(Object.keys(PROPS).filter((p) => p !== 'direction' && p !== 'unicode-bidi'), v) : []));
shorthand(['margin', 'padding'], fourSideShorthand((prop, s) => `${prop}-${s}`));
// font-synthesis (Fonts 4 §2.8.5): none | [weight || style || small-caps || position]。書いた語の性質は auto、書かなかった語の性質は none
shorthand(['font-synthesis'], (_p, v, global) => {
  const LONG = ['weight', 'style', 'small-caps', 'position'];
  if (global) return each(LONG.map((k) => `font-synthesis-${k}`), v);
  const ws = v.toLowerCase().split(/[\t\n\f\r ]+/).filter(Boolean);
  if (!ws.length) return [];
  if (ws.length === 1 && ws[0] === 'none') return LONG.map((k): [string, string] => [`font-synthesis-${k}`, 'none']);
  if (ws.some((w) => !LONG.includes(w)) || new Set(ws).size !== ws.length) return [];
  return LONG.map((k): [string, string] => [`font-synthesis-${k}`, ws.includes(k) ? 'auto' : 'none']);
});
shorthand(['inset'], fourSideShorthand((_prop, s) => s));
shorthand(['border-width', 'border-style', 'border-color'], fourSideShorthand((prop, s) => `border-${s}-${prop.split('-')[1]}`));
// アンテナハウスの拡張の -ah-padding-start などは、XSL の padding-start などに当たる (論理的な余白・内側の余白)
shorthand(
  ['-ah-padding-start', '-ah-padding-end', '-ah-padding-before', '-ah-padding-after', '-ah-margin-start', '-ah-margin-end', '-ah-margin-before', '-ah-margin-after'],
  (prop, v) => {
    const [, base, side] = /^-ah-(padding|margin)-(\w+)$/.exec(prop)!;
    return [[`${base}-${{ start: 'inline-start', end: 'inline-end', before: 'block-start', after: 'block-end' }[side]}`, v]];
  },
);
shorthand(['margin-block', 'padding-block', 'margin-inline', 'padding-inline'], (prop, v, global) => {
  const [base, axis] = prop.split('-');
  return startEnd(`${base}-${axis}-start`, `${base}-${axis}-end`, v, global);
});
shorthand(['border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'column-rule'], (prop, v, global, ah) => {
  const out = borderShorthand(prop, v, global, ah);
  // border の一括指定は、border-image を初期値に戻す (CSS Backgrounds 3 §3.6: border は border-image の個別の性質を書けず、初期値にする)
  if (prop === 'border' && out.length) out.push(...(BORDER_IMAGE_PROPS.map((p) => [p, global ? v : PROPS[p][1]]) as Longhands));
  return out;
});
const BORDER_IMAGE_PROPS = ['border-image-source', 'border-image-slice', 'border-image-width', 'border-image-outset', 'border-image-repeat'];
/**
 * border-image の一括指定 (CSS Backgrounds 3 §6.6): <'border-image-source'> || <'border-image-slice'> [ / <'border-image-width'> | / <'border-image-width'>? / <'border-image-outset'> ]? || <'border-image-repeat'>。
 * 書いていない性質は初期値。構文に合わなければ空 (宣言を捨てる)
 */
shorthand(['border-image'], (_p, v, global) => {
  if (global) return each(BORDER_IMAGE_PROPS, v);
  // / は括弧の外のものだけを区切りにする
  let depth = 0;
  const spaced = [...v].map((ch) => (ch === '(' ? (depth++, ch) : ch === ')' ? (depth--, ch) : ch === '/' && depth === 0 ? ' / ' : ch)).join('');
  const ts = tokens(spaced);
  let source: string | undefined;
  let repeat: string[] | undefined;
  const slice: string[] = [];
  let width: string[] | undefined;
  let outset: string[] | undefined;
  let k = 0;
  const isNumPct = (t: string) => /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?%?$/i.test(t) || /^fill$/i.test(t);
  while (k < ts.length) {
    const t = ts[k];
    const tl = t.toLowerCase();
    if (source === undefined && (tl === 'none' || /^(url|(repeating-)?(linear|radial|conic)-gradient|image-set)\(/i.test(t))) {
      source = t;
      k++;
    } else if (repeat === undefined && /^(stretch|repeat|round|space)$/.test(tl)) {
      repeat = [tl];
      if (/^(stretch|repeat|round|space)$/i.test(ts[k + 1] ?? '')) repeat.push(ts[++k].toLowerCase());
      k++;
    } else if (!slice.length && isNumPct(t)) {
      while (k < ts.length && isNumPct(ts[k])) slice.push(ts[k++]);
      // / の後ろは width、さらに / の後ろは outset (width は省ける)
      if (ts[k] === '/') {
        k++;
        const w: string[] = [];
        while (k < ts.length && ts[k] !== '/' && (isLenLike(ts[k]) || /^auto$/i.test(ts[k]))) w.push(ts[k++]);
        if (w.length) width = w;
        if (ts[k] === '/') {
          k++;
          const o: string[] = [];
          while (k < ts.length && isLenLike(ts[k])) o.push(ts[k++]);
          if (!o.length) return [];
          outset = o;
        } else if (!w.length) return [];
      }
    } else return [];
  }
  return [
    ['border-image-source', source ?? 'none'],
    ['border-image-slice', slice.length ? slice.join(' ') : '100%'],
    ['border-image-width', width ? width.join(' ') : '1'],
    ['border-image-outset', outset ? outset.join(' ') : '0'],
    ['border-image-repeat', repeat ? repeat.join(' ') : 'stretch'],
  ];
});
/**
 * clip の rect() の 4 つの値 (top・right・bottom・left) を取り出す。CSS 2.1 §11.1.2: 値はコンマで区切る。コンマ無し (空白区切り) の書き方も
 * 受け付けるが、混ぜた書き方は受け付けない (コンマ区切りは必須、コンマ無しは任意で、両者を混ぜた書き方は認めない)。rect() でない・値が 4 つでないなら undefined
 */
function clipRectParts(lv: string): string[] | undefined {
  const m = /^rect\(([\s\S]*)\)$/.exec(trimCss(lv));
  if (!m) return undefined;
  const inner = trimCss(m[1]);
  const parts = inner.includes(',') ? splitTop(inner, ',', { keepEmpty: true }).map((t) => trimCss(t)) : tokens(inner);
  if (parts.length !== 4 || parts.some((t) => !t || tokens(t).length !== 1)) return undefined;
  return parts;
}

// marker (SVG 2 §13.7.3): none | <marker-ref>。marker-start・marker-mid・marker-end に同じ値を入れる
shorthand(['marker'], (_p, v) => each(['marker-start', 'marker-mid', 'marker-end'], v));
/** 輪郭線の線種 (CSS UI 4 §3.3 の <outline-line-style>: <line-style> から hidden を除いたもの) */
const OUTLINE_LINE_STYLE = /^(none|dotted|dashed|solid|double|groove|ridge|inset|outset)$/;
// outline (CSS UI 4 §3.1): <'outline-width'> || <'outline-style'> || <'outline-color'>。outline-offset は含まない (§3.1 の注記)。
// auto は線種にも色にもなる: auto だけ、または auto と太さだけ (線種・色の語が無い) のときは、線種と色の両方を auto にする (§3.1)。
// 同じ種類の語が 2 つあれば、宣言ごと読めない (色でない語は、色として受け取り、色の検査で落ちる)
shorthand(['outline'], (_p, v, global) => {
  if (global) return each(['outline-width', 'outline-style', 'outline-color'], v);
  let w: string | undefined;
  let st: string | undefined;
  let col: string | undefined;
  let autos = 0;
  const ts = tokens(v);
  for (const t of ts) {
    const l = t.toLowerCase();
    if (l === 'auto') autos++;
    else if (OUTLINE_LINE_STYLE.test(l)) {
      if (st !== undefined) return [];
      st = l;
    } else if (/^(thin|medium|thick)$/.test(l) || isLenLike(t)) {
      if (w !== undefined) return [];
      w = t;
    } else {
      if (col !== undefined) return [];
      col = t;
    }
  }
  if (!ts.length) return [];
  if (autos === 1 && st === undefined && col === undefined) st = col = 'auto';
  else
    for (let k = 0; k < autos; k++) {
      if (st === undefined) st = 'auto';
      else if (col === undefined) col = 'auto';
      else return [];
    }
  return [['outline-width', w ?? 'medium'], ['outline-style', st ?? 'none'], ['outline-color', col ?? 'auto']];
});
// 論理的な罫線 (Logical 1 §5): 論理的な名前の個別の性質 (border-block-start-width など) のまま持ち、
// 要素の書字方向が決まってから物理的な辺に写す (logicalToPhysical)
shorthand(['border-block-start', 'border-block-end', 'border-inline-start', 'border-inline-end'], (prop, v, _g, ah) =>
  expand('border-top', v, ah).map(([k, x]) => [k.replace('border-top', prop), x] as [string, string]),
);
shorthand(['border-block', 'border-inline'], (prop, v, _g, ah) => [...expand(`${prop}-start`, v, ah), ...expand(`${prop}-end`, v, ah)]);
shorthand(['border-block-width', 'border-block-style', 'border-block-color', 'border-inline-width', 'border-inline-style', 'border-inline-color'], (prop, v, global) => {
  const [, axis, k] = /^border-(block|inline)-(\w+)$/.exec(prop)!;
  return startEnd(`border-${axis}-start-${k}`, `border-${axis}-end-${k}`, v, global);
});
shorthand(['inset-block', 'inset-inline'], (prop, v, global) => startEnd(`${prop}-start`, `${prop}-end`, v, global));
// アンテナハウスの拡張の -ah-border-radius (角の丸み)。border-radius と同じに読む
shorthand(['-ah-border-radius'], (_p, v, _g, ah) => expand('border-radius', v, ah));
// -webkit-initial-letter (接頭辞付きの古い書き方) は、initial-letter と同じに読む
shorthand(['-webkit-initial-letter'], (_p, v) => [['initial-letter', v]]);
// -webkit-box-decoration-break (接頭辞付きの古い書き方) は、box-decoration-break と同じに読む
shorthand(['-webkit-box-decoration-break'], (_p, v) => [['box-decoration-break', v]]);
// -webkit-background-clip (接頭辞付きの古い書き方。background-clip: text の書き方として広く使われている) は、background-clip と同じに読む
shorthand(['-webkit-background-clip'], (_p, v) => [['background-clip', v]]);
// アンテナハウスの拡張のうち、標準のプロパティと同じ名前に -ah- を付けたもの (製品の公開の説明 (AH Formatter のオンラインマニュアル) で
// 「CSS (-ah-)名前」と書かれ、接頭辞を付けても付けなくても同じ働きのもの)。標準の名前と同じに読む (値は標準のプロパティの値。
// 標準に無い値は、標準の名前と同じく読めない値として捨てて数える)。ほかの所で読む -ah- の名前 (上の -ah-border-radius や、
// htmlPaged の AH_ALIASES のもの) と、標準に無い名前 (-ah-tab-stops など) は除く
shorthand(
  [
    'background', 'background-attachment', 'background-clip', 'background-image', 'background-origin', 'background-position', 'background-repeat', 'background-size',
    'block-size', 'inline-size', 'max-block-size', 'max-inline-size', 'min-block-size', 'min-inline-size', 'margin-block-start', 'margin-block-end', 'margin-inline-start', 'margin-inline-end',
    'box-decoration-break', 'box-shadow', 'box-sizing', 'break-after', 'break-before', 'break-inside',
    'column-count', 'column-fill', 'column-gap', 'column-rule', 'column-rule-color', 'column-rule-style', 'column-rule-width', 'column-span', 'column-width', 'columns',
    'counter-set', 'display', 'font-feature-settings', 'font-size-adjust', 'font-stretch', 'font-variant', 'hyphenate-character', 'hyphens', 'line-break', 'list-style-type',
    'object-fit', 'object-position', 'overflow', 'text-decoration', 'text-emphasis-color', 'text-emphasis-position', 'text-emphasis-style', 'text-indent', 'text-justify',
    'text-orientation', 'text-overflow', 'text-shadow', 'text-transform', 'text-underline-position', 'transform', 'transform-origin', 'unicode-bidi', 'vertical-align',
    'word-break', 'word-wrap', 'writing-mode',
  ].map((n) => `-ah-${n}`),
  (prop, v, _g, ah) => expand(prop.slice(4), v, ah),
);
// アンテナハウスの拡張の -ah-text-align・-ah-text-align-last (text-align・text-align-last と同じに読む)・角の丸み
shorthand(['-ah-text-align', '-ah-text-align-last', '-ah-border-top-left-radius', '-ah-border-top-right-radius', '-ah-border-bottom-right-radius', '-ah-border-bottom-left-radius'], (prop, v) => [[prop.slice(4), v]]);
// アンテナハウスの拡張の飾り線 (-ah-text-decoration-line・-style・-color と、線の太さの -ah-text-line-width) は、CSS Text Decoration の
// text-decoration-line・-style・-color・-thickness と同じに読む。線の種類の wave は wavy (Text Decoration 3 §2.2)。
// CSS に無い線の種類 (dot-dash・dot-dot-dash・groove など) は、無効の値として捨てる
shorthand(['-ah-text-decoration-line', '-ah-text-decoration-color'], (prop, v) => [[prop.slice(4), v]]);
shorthand(['-ah-text-decoration-style'], (_p, v) => [['text-decoration-style', /^[\t\n\f\r ]*wave[\t\n\f\r ]*$/i.test(v) ? 'wavy' : v]]);
shorthand(['-ah-text-line-width'], (_p, v) => [['text-decoration-thickness', v]]);
// SVG 1.1 の glyph-orientation-vertical (CSS Writing Modes 4 §5.1.3): text-orientation の一括指定として読む。auto は mixed、0deg (0) は upright、
// 90deg (90) は sideways。ほかの値は無効 (宣言ごと捨てる)
shorthand(['glyph-orientation-vertical'], (_p, v, global) => {
  if (global) return [['text-orientation', v]];
  const k = trimCss(v).toLowerCase();
  const to = k === 'auto' ? 'mixed' : /^0(deg)?$/.test(k) ? 'upright' : /^90(deg)?$/.test(k) ? 'sideways' : undefined;
  return to ? [['text-orientation', to]] : [];
});
shorthand(['border-radius'], (_p, v, global) => {
  if (global) return each(['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'], v);
  // 水平の半径 / 垂直の半径 (/ が無ければ同じ)
  const [hv, vv] = v.split('/').map((x) => trimCss(x));
  const fh = fourSides(hv);
  const fv = vv ? fourSides(vv) : fh;
  return (['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const).map((c, k) => [`border-${c}-radius`, fh[k] === fv[k] ? fh[k] : `${fh[k]} ${fv[k]}`]);
});
shorthand(['background'], backgroundShorthand);
shorthand(['background-position'], (_p, v, global) => {
  if (global) return each(['background-position-x', 'background-position-y'], v);
  // 層ごとの位置 (コンマ区切り。Backgrounds 3 §2.1・§2.6)。どの層も <bg-position> (1〜4 の語の <position>) でなければ、宣言ごと読めない
  // (長さ・百分率は、数と単位の形と数学の関数だけを見る。単位の名前は、分けた後の個別の性質の検査が見る)
  const lenPct = (t: string) => HAS_MATH_FUNCTION.test(t) || /^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?([a-z]+|%)$/i.test(t) || /^[+-]?0*\.?0+$/.test(t);
  if (!splitTop(v, ',', { keepEmpty: true }).every((layer) => isCssPosition(tokens(layer).map((t) => t.toLowerCase()), lenPct, true))) return [];
  const pairs = splitTop(v, ',').map((layer) => positionXY(tokens(layer)));
  if (!pairs.length) pairs.push(positionXY([]));
  return [['background-position-x', pairs.map((q) => q[0]).join(', ')], ['background-position-y', pairs.map((q) => q[1]).join(', ')]];
});
shorthand(['font-variant'], fontVariantShorthand);
shorthand(['font'], fontShorthand);
shorthand(['list-style'], listStyleShorthand);
shorthand(['columns'], (_p, v, global) => {
  if (global) return each(['column-width', 'column-count'], v);
  let width = 'auto';
  let count = 'auto';
  // <'column-width'> || <'column-count'> (Multi-column 1 §3.3): 語は 2 つまでで、幅・数はそれぞれ 1 つまで。合わなければ宣言ごと読めない
  // (以前は、後の語で上書きしていた)
  const ts = tokens(v);
  let widths = 0;
  let counts = 0;
  for (const t of ts) {
    // 段の数は整数 (Multi-column 1 §3.2 の column-count: auto | <integer [1,∞]>。column-count の宣言と同じ読み方: +2 も整数)
    if (CSS_INTEGER.test(t)) (count = t), counts++;
    else if (t.toLowerCase() !== 'auto') (width = t), widths++;
  }
  if (ts.length > 2 || widths > 1 || counts > 1) return [];
  return [['column-width', width], ['column-count', count]];
});
shorthand(['text-decoration'], textDecorationShorthand);
shorthand(['text-emphasis'], textEmphasisShorthand);
shorthand(['overflow'], (_p, v) => {
  const [a, b = a] = tokens(v);
  return [['overflow', v], ['overflow-x', a], ['overflow-y', b]];
});
// overflow-clip-margin (CSS Overflow 4 §3.2): 4 つの辺に同じ値。overflow-clip-margin-inline・-block は、その向きの 2 つの辺 (論理の名前のまま渡し、
// 要素の書字方向で物理の辺に写す: logicalToPhysical)
shorthand(['overflow-clip-margin'], (_p, v) => ['top', 'right', 'bottom', 'left'].map((s) => [`overflow-clip-margin-${s}`, v] as [string, string]));
shorthand(['overflow-clip-margin-inline', 'overflow-clip-margin-block'], (p, v) => ['start', 'end'].map((e) => [`${p}-${e}`, v] as [string, string]));
// place-items・place-self (CSS Box Alignment 3 §7.3・§6.3): <'align-*'> <'justify-*'>?。後ろを省くと、前と同じ値
shorthand(['place-items', 'place-self'], (p, v) => {
  const [a, b = a] = splitTop(v, '/').length > 1 ? [] : (() => {
    const ws = tokens(v);
    // 2 語の値 (first baseline・safe center など) は、1 つの値として読む
    if (ws.length === 2 && (/^(first|last|safe|unsafe)$/.test(ws[0]) || ws.includes('baseline'))) return [v];
    if (ws.length === 3 && /^(first|last|safe|unsafe)$/.test(ws[0])) return [`${ws[0]} ${ws[1]}`, ws[2]];
    if (ws.length === 3 && /^(safe|unsafe)$/.test(ws[1])) return [ws[0], `${ws[1]} ${ws[2]}`];
    if (ws.length === 4) return [`${ws[0]} ${ws[1]}`, `${ws[2]} ${ws[3]}`];
    return ws.length <= 2 ? ws : [];
  })();
  if (a === undefined) return [];
  const kind = p === 'place-items' ? 'items' : 'self';
  return [[`align-${kind}`, a], [`justify-${kind}`, b]];
});
shorthand(['gap'], (_p, v) => {
  const [a, b = a] = tokens(v);
  return [['row-gap', a], ['column-gap', b]];
});
shorthand(['flex'], flexShorthand);
// grid-row・grid-column (CSS Grid 1 §8.4): <grid-line> [ / <grid-line> ]?。後ろを省くと、前が <custom-ident> ならその名前、ほかは auto
shorthand(['grid-row', 'grid-column'], (p, v, global) => {
  const [a, b] = global ? [v, v] : gridLineHalves(v, 2);
  if (a === undefined) return [];
  return [[`${p}-start`, a], [`${p}-end`, b ?? gridLineDefault(a)]];
});
// grid-area (§8.4): <grid-line> [ / <grid-line> ]{0,3}。row-start / column-start / row-end / column-end の順。省いた値は、対になる値が
// <custom-ident> ならその名前 (column-start は row-start の名前)、ほかは auto
shorthand(['grid-area'], (_p, v, global) => {
  if (global) return each(['grid-row-start', 'grid-column-start', 'grid-row-end', 'grid-column-end'], v);
  const h = gridLineHalves(v, 4);
  if (h[0] === undefined) return [];
  const rs = h[0];
  const cs = h[1] ?? gridLineDefault(rs);
  const re = h[2] ?? gridLineDefault(rs);
  const ce = h[3] ?? gridLineDefault(cs);
  return [['grid-row-start', rs], ['grid-column-start', cs], ['grid-row-end', re], ['grid-column-end', ce]];
});
// grid-template (§7.4) と grid (§7.8)
shorthand(['grid-template'], (_p, v, global) => {
  if (global) return each(['grid-template-rows', 'grid-template-columns', 'grid-template-areas'], v);
  const t = gridTemplateShorthand(v);
  return t ? [['grid-template-rows', t.rows], ['grid-template-columns', t.columns], ['grid-template-areas', t.areas]] : [];
});
shorthand(['grid'], (_p, v, global) => {
  const props = ['grid-template-rows', 'grid-template-columns', 'grid-template-areas', 'grid-auto-rows', 'grid-auto-columns', 'grid-auto-flow'];
  if (global) return each(props, v);
  const g = gridShorthand(v);
  return g ? props.map((q, k) => [q, [g.rows, g.columns, g.areas, g.autoRows, g.autoColumns, g.flow][k]] as [string, string]) : [];
});
shorthand(['flex-flow'], (_p, v) => {
  let dir = 'row';
  let wrap = 'nowrap';
  for (const t of tokens(v)) {
    if (/wrap/.test(t)) wrap = t;
    else dir = t;
  }
  return [['flex-direction', dir], ['flex-wrap', wrap]];
});
// 改ページの古い書き方 page-break-* と break-* は、互いの値も持つ
shorthand(['page-break-before', 'page-break-after', 'page-break-inside'], (prop, v) => {
  const side = prop.slice(11);
  const lv = v.toLowerCase();
  return [[prop, v], [`break-${side}`, lv === 'always' ? 'page' : lv]];
});
shorthand(['break-before', 'break-after'], (prop, v) => [[prop, v], [`page-break-${prop.slice(6)}`, v === 'page' || v === 'always' ? 'always' : /^(auto|avoid|left|right)$/.test(v) ? v : 'auto']]);
shorthand(['break-inside'], (prop, v) => [[prop, v], ['page-break-inside', /avoid/.test(v) ? 'avoid' : 'auto']]);
// white-space (CSS Text 4 §3): white-space-collapse・text-wrap-mode・white-space-trim の一括指定。Kumiori は、空白の扱いを
// white-space の 1 つの値 (normal・pre・nowrap・pre-wrap・pre-line・break-spaces) に持ち、折り返すかを text-wrap-mode にも分ける
// (§3 の表: normal → wrap、pre → nowrap、pre-wrap → wrap、pre-line → wrap。nowrap は collapse と nowrap)。
// text-wrap-style は white-space の個別の性質ではないので、戻さない
shorthand(['white-space'], (_p, v, global) => [['white-space', v], ['text-wrap-mode', global ? v : /^(pre|nowrap)$/i.test(v) ? 'nowrap' : 'wrap']]);
// text-wrap (CSS Text 4 §5.5): <'text-wrap-mode'> || <'text-wrap-style'>。書かなかった性質は初期値 (wrap・auto)
shorthand(['text-wrap'], (_p, v, global) => {
  if (global) return [['text-wrap-mode', v], ['text-wrap-style', v]];
  let mode: string | undefined;
  let style: string | undefined;
  for (const t of tokens(v)) {
    const k = t.toLowerCase();
    if (/^(wrap|nowrap)$/.test(k) && mode === undefined) mode = k;
    else if (/^(auto|balance|stable|pretty|avoid-short-last-line)$/.test(k) && style === undefined) style = k;
    else return [];
  }
  return mode === undefined && style === undefined ? [] : [['text-wrap-mode', mode ?? 'wrap'], ['text-wrap-style', style ?? 'auto']];
});
shorthand(['white-space-collapse'], (_p, v) => [['white-space', v === 'preserve' ? 'pre-wrap' : v === 'collapse' ? 'normal' : v]]);
shorthand(['word-wrap'], (_p, v) => [['overflow-wrap', v]]);
// text-align は text-align-all と text-align-last の一括指定 (CSS Text 3 §6.1): justify-all は両方を justify、match-parent は両方を match-parent、
// ほかの値は text-align-all に入れて text-align-last を auto に戻す。text-align-all の値は text-align の名前のまま持つ。
// 書けない値 (アンテナハウス互換の inside・outside など、text-align の値の確かめに任せるもの) は、text-align-last を変えない
shorthand(['text-align'], (_p, v, global) => {
  const k = v.toLowerCase();
  if (global) return [['text-align', v], ['text-align-last', v]];
  if (!/^(start|end|left|right|center|justify|justify-all|match-parent|-webkit-center|-webkit-left|-webkit-right)$/.test(k)) return [['text-align', v]];
  return [['text-align', v], ['text-align-last', k === 'justify-all' ? 'justify' : k === 'match-parent' ? 'match-parent' : 'auto']];
});
// text-align-all (CSS Text 3 §6.2: start | end | left | right | center | justify | match-parent。継承する): text-align の一括指定の個別の性質。
// 計算値は text-align の名前で持つ (上の text-align の一括指定と同じ置き場)ので、text-align-last は変えない
shorthand(['text-align-all'], (_p, v, global) => {
  if (global) return [['text-align', v]];
  return /^(start|end|left|right|center|justify|match-parent)$/i.test(trimCss(v)) ? [['text-align', trimCss(v).toLowerCase()]] : [];
});
// font-width (Fonts 4 §2.3)。font-stretch は、その古い名前 (legacy name alias)。計算値は font-stretch に持つ
shorthand(['font-width'], (_p, v) => [['font-stretch', v]]);

/** 一括指定を個別の性質に分ける (分けないものはそのまま)。ah はアンテナハウスの拡張の読み方 (線種) */
export function expand(prop: string, value: string, ah: AhFlags = NO_AH): Longhands {
  const v = trimCss(value);
  const f = SHORTHANDS.get(prop);
  return f ? f(prop, v, GLOBAL_KEYWORD.test(v), ah) : [[prop, v]];
}

/** 論理的な性質の名前 → 物理的な性質の名前 (Logical 1 §4: 要素自身の writing-mode と direction で写す) */
export function logicalToPhysical(prop: string, wm: string, dir: string): string | undefined {
  const vertical = /^vertical|^tb|^sideways/.test(wm);
  const rl = wm === 'vertical-rl' || wm === 'tb-rl' || wm === 'tb' || wm === 'sideways-rl';
  // sideways-lr は行が下から上へ進むので、inline-start は下 (Writing Modes 4 §3.2)
  const inlineUp = wm === 'sideways-lr';
  if (prop === 'inline-size') return vertical ? 'height' : 'width';
  if (prop === 'block-size') return vertical ? 'width' : 'height';
  // overflow-inline・overflow-block (CSS Overflow 3 §3.1): 行の向き・ブロックの向きのはみ出し
  if (prop === 'overflow-inline') return vertical ? 'overflow-y' : 'overflow-x';
  if (prop === 'overflow-block') return vertical ? 'overflow-x' : 'overflow-y';
  const mm = /^(min|max)-(inline|block)-size$/.exec(prop);
  if (mm) return `${mm[1]}-${(mm[2] === 'inline') !== vertical ? 'width' : 'height'}`;
  const m = /^(margin|padding|border|inset|overflow-clip-margin)-(block|inline)-(start|end)(-width|-style|-color)?$/.exec(prop);
  if (!m || (m[1] === 'border') !== !!m[4]) return undefined;
  const [, base, axis, edge, sub = ''] = m;
  let side: string;
  if (axis === 'block') side = vertical ? ((edge === 'start') === rl ? 'right' : 'left') : edge === 'start' ? 'top' : 'bottom';
  else side = vertical ? ((edge === 'start') !== (dir === 'rtl') !== inlineUp ? 'top' : 'bottom') : (edge === 'start') !== (dir === 'rtl') ? 'left' : 'right';
  // inset-* は top・right・bottom・left (Logical 1 §4.3)
  return base === 'inset' ? side : `${base}-${side}${sub}`;
}

/**
 * 背景の位置の語 (left center 20% など) → [x, y]。
 * 3・4 値 (bottom 10px right 20px など) は、語の後の長さ・百分率をその端からの距離とする (Backgrounds 3 §2.6)。
 * 右・下の端からの長さは "right 10px" のように端の語を付けて返す (百分率は 100% から引く)
 */
export function positionXY(ts: string[]): [string, string] {
  const kw = { __proto__: null, left: '0%', right: '100%', top: '0%', bottom: '100%', center: '50%' } as unknown as Record<string, string>;
  let x = '0%';
  let y = '0%';
  if (!ts.length) return [x, y];
  if (ts.length >= 3) {
    // 語と、その後の距離 (省略は 0) の組。center の後には距離を置けない
    const groups: Array<[string, string | undefined]> = [];
    for (const t of ts) {
      const l = t.toLowerCase();
      const last = groups[groups.length - 1];
      if (kw[l] !== undefined) groups.push([l, undefined]);
      else if (last && last[1] === undefined && last[0] !== 'center') last[1] = t;
      else return [x, y];
    }
    if (groups.length !== 2) return [x, y];
    const horiz = (k: string) => k === 'left' || k === 'right';
    const vert = (k: string) => k === 'top' || k === 'bottom';
    let [[ka, oa], [kb, ob]] = groups;
    if (vert(ka) || horiz(kb)) [[ka, oa], [kb, ob]] = [[kb, ob], [ka, oa]];
    if (vert(ka) || horiz(kb)) return [x, y];
    const edge = (k: string, off: string | undefined) => {
      if (off === undefined) return kw[k];
      if (k === 'left' || k === 'top') return off;
      const pct = /^(-?[\d.]+)%$/.exec(off);
      return pct ? `${100 - parseFloat(pct[1])}%` : `${k} ${off}`;
    };
    return [edge(ka, oa), edge(kb, ob)];
  }
  if (ts.length === 1) {
    const t = ts[0].toLowerCase();
    if (t === 'top' || t === 'bottom') return ['50%', kw[t]];
    return [kw[t] ?? ts[0], '50%'];
  }
  const [a, b] = ts.map((t) => t.toLowerCase());
  if (a === 'top' || a === 'bottom' || b === 'left' || b === 'right') [x, y] = [kw[b] ?? ts[1], kw[a] ?? ts[0]];
  else [x, y] = [kw[a] ?? ts[0], kw[b] ?? ts[1]];
  return [x, y];
}

// ───────────────────────── カスケード ─────────────────────────

/** アンテナハウス互換の罫線の太さの thin・medium・thick (1pt・3pt・5pt を px で) */
export const AH_BORDER_KEYWORDS = { thin: 4 / 3, medium: 4, thick: 20 / 3 };

/** WeasyPrint の font-size のキーワードの大きさ (px。CascadeOptions.fontSizeKeywordsWp) */
const WP_FONT_SIZE_KEYWORDS = { __proto__: null, 'xx-small': 9.6, 'x-small': 12, small: 128 / 9, medium: 16, large: 19.2, 'x-large': 24, 'xx-large': 32 } as unknown as Record<string, number>;
const WP_FONT_SIZE_STEPS = [9.6, 12, 128 / 9, 16, 19.2, 24, 32];
/** WeasyPrint の smaller (dir −1)・larger (dir 1): 親の大きさより小さい (大きい) 最も近い表の大きさ。表の外なら 0.8 倍・1.2 倍 */
function wpFontSizeStep(parent: number, dir: 1 | -1): number {
  if (dir < 0) {
    for (let i = WP_FONT_SIZE_STEPS.length - 1; i >= 0; i--) if (WP_FONT_SIZE_STEPS[i] < parent) return WP_FONT_SIZE_STEPS[i];
    return parent * 0.8;
  }
  for (const v of WP_FONT_SIZE_STEPS) if (v > parent) return v;
  return parent * 1.2;
}

export interface CascadeOptions {
  /** ページの領域の大きさ (px)。vw・vh と、根元の要素の幅の基準 */
  viewport?: { width: number; height: number };
  /** 既定のスタイルシート (省略時は HTML_UA_CSS) */
  uaCss?: string;
  /**
   * uaCss の上に重ねる既定のスタイル (印刷向け・互換の既定)。出どころは既定のままで、uaCss の宣言には詳細度によらず勝つ
   * (HTML の既定のスタイルの :heading() などは詳細度が高いので、同じ層に入れると h2 { … } のような上書きが効かない)。
   * 文字列か、parseCss で読んだもの (prepareHtml の uaSheet。同じ CSS を読み直さない)
   */
  uaExtraCss?: string | ParsedCss;
  /**
   * 文書の互換性のモード (HTML Living Standard §13.2.6.4.1。documentMode で決める)。省略時は no-quirks。
   * quirks では、15 章の互換モードの規則 (QUIRKS_UA_CSS・余白の打ち消し・nowrap と width) を当て、ID とクラスのセレクタは大文字小文字を区別しない
   */
  quirksMode?: 'no-quirks' | 'limited-quirks' | 'quirks';
  /**
   * 名前付きのページ (@page <名前>) の領域の幅 (px)。page でそのページを指定した要素から下は、百分率の幅の基準を、viewport の幅でなく
   * そのページの領域の幅で見積もる (CSS Paged Media 3 §10.1・§3.3: ページの領域が、そのページの中身の包含ブロック)
   */
  pageWidths?: ReadonlyMap<string, number>;
  /**
   * 名前付きのページ (@page <名前>) の領域の高さ (px)。文書の最初のページが名前付きのページ (根元の要素か body の page) なら、
   * 根元の要素の百分率の高さの基準 (初期包含ブロックの高さ) を、viewport の高さでなく、そのページの領域の高さにする
   * (CSS Paged Media 3 §3.3: 根元の要素の包含ブロックは、最初のページのページ領域)
   */
  pageHeights?: ReadonlyMap<string, number>;
  /**
   * 罫線の太さを画素に丸めない (ブラウザ (Chrome) は 1px 未満を 1px に切り上げ、それ以上は端数を切り捨てる)。
   * 既定のスタイル (kumiori)・WeasyPrint・アンテナハウス互換で使う (border: 0.3pt の枠は 0.3pt の太さで描く。compat.ts の styleCascadeOptions)
   */
  noBorderSnap?: boolean;
  /**
   * font-size のキーワードを、WeasyPrint の表で解く (WeasyPrint の既定のスタイル): 絶対のキーワードは medium (16px) の 3/5・3/4・8/9・1・6/5・3/2・2 倍、
   * smaller・larger は、親の大きさより小さい (大きい) 最も近い表の大きさ (表の外なら 0.8 倍・1.2 倍)。CSS Fonts 4 §2.5 は、どちらも割合を決めていない
   * (既定は Chrome と同じ表と、1.2 で割る・掛ける)。WeasyPrint 70.0 の css/computed_values.py の FONT_SIZE_KEYWORDS・font_size で確かめた
   */
  fontSizeKeywordsWp?: boolean;
  /**
   * th を中央にそろえない (WeasyPrint の既定のスタイル: WeasyPrint 70.0 の css/html5_ua.css に th の text-align の規則は無く、親から受け継ぐ)。
   * 既定は HTML Living Standard §15.3.8 のとおり、親の text-align が初期値なら中央
   */
  noThCenterWp?: boolean;
  /**
   * 等幅の書体 (font-family が monospace だけ) で、字の大きさが既定の大きさから来ていれば 13/16 にする (Chrome の既定の書体の設定の大きさ。
   * CSS の仕様の決まりではない)。ブラウザの計算値と比べるときに使う。既定は使わない
   */
  monospaceSize13?: boolean;
  /**
   * font-weight の bolder・lighter を、CSS 2.1 §15.6 のとおり書体にある太さで決める (互換。既定は Fonts 4 §2.2.1 の表)。
   * family は計算値の font-family。書体の太さが分からなければ undefined を返す (Fonts 4 の表で決める)
   */
  relativeWeight?: (family: string, parentWeight: number, kind: 'bolder' | 'lighter') => number | undefined;
  /**
   * 罫線の太さの thin・medium・thick (px)。省略時はブラウザと同じ 1px・3px・5px。アンテナハウス互換では 1pt・3pt・5pt
   */
  borderKeywords?: { thin: number; medium: number; thick: number };
  /** アンテナハウスの拡張の線種 (dot-dash・dot-dot-dash・wave) を border-style の値として読む (アンテナハウス互換。既定ではブラウザと同じく捨てる) */
  ahBorderStyles?: boolean;
  /** content の counter() の名前に続く physical・reverse (アンテナハウスの拡張: counter(<ident> [physical || reverse]?, …)) を読む */
  ahCounterFlags?: boolean;
  /**
   * 数の式 (calc()・min()・max()・clamp() など) の中の、型の無い attr() を、属性の値が数なら数として読む (アンテナハウス互換。
   * margin-top: calc(attr(data-n) * 20mm) のような書き方)。既定では CSS Values 5 §7.7 のとおり文字列で、その宣言は計算値の時点で無効
   */
  ahAttrNumber?: boolean;
  /**
   * 接頭辞の無い名前に書いたアンテナハウスの拡張の値を読む (AhFlags.ahPagedValues)。カスケードでは、一括指定 (border・background) の中の
   * 印刷の色 cmyk()・rgb-icc() を色の値として受ける (device-cmyk() は CSS Color 5 の値なので、この指定によらず受ける)
   */
  ahPagedValues?: boolean;
  /** attr() を置き換えた結果、計算値の時点で無効になった宣言 (その性質は unset) を知らせる。prop・value は書かれたままの宣言 */
  onInvalidAttr?: (prop: string, value: string) => void;
  /**
   * 結合子の種類が混ざったセレクタの照合の覚えの予算 (cssSelector の BT_MEMO_BUDGET) を使い切り、それより後はそのようなセレクタを当てなくなったことを知らせる (1 度だけ)
   */
  onSelectorBudget?: () => void;
  /** 照合の手間を数える (試験で、規則と要素の組を照合した回数 (selectorMatches) を確かめる) */
  stats?: { selectorMatches: number };
  /**
   * 前の文書のカスケードの結果の再利用 (タイプセッターの再組版。design/incremental-cascade.md)。渡すと、結果の snapshot() で、
   * この文書の結果を次の文書に渡せる形にする。prev は前の文書の snapshot() の結果。key は、呼び出し側が決める、カスケードの全体に効く入力のうち、
   * このオプションの値から読めないもの (relativeWeight の元になった @font-face の太さなど) の文字列 (前と違えば、再利用しない)
   */
  reuse?: CascadeReuseOptions;
}

/** CascadeOptions.reuse */
export interface CascadeReuseOptions {
  prev?: CascadeSnapshot;
  key: string;
  /** 数える (試験と確かめの道具) */
  stats?: CascadeReuseStats;
  /** 再利用した計算値を、計算し直したものと比べ、違えば例外にする (確かめの道具。遅い) */
  verify?: boolean;
}

/** 再利用の数 (CascadeReuseOptions.stats) */
export interface CascadeReuseStats {
  /** 前の文書の計算値を使った要素 (計算し直して前と同じだったものを含む) */
  reused: number;
  /** 計算した要素 */
  computed: number;
  /** 汚れた要素 (前の文書の要素との対応で決めたもの) */
  dirty: number;
  /** 全部を計算し直した理由 (再利用しなかったとき) */
  full?: string;
}

/** 要素 1 つ分の、前の文書のカスケードの結果 (読み込みが DOM を書き換える前に決めたものだけ) */
interface StyleEntry {
  c?: Computed;
  /** c を計算したときの attr() の通知 (再利用するときに、同じ順に出し直す) */
  ev?: Array<[string, string]>;
  pseudo?: Partial<Record<PseudoName, Computed>>;
  pev?: Partial<Record<PseudoName, Array<[string, string]>>>;
  has?: Partial<Record<string, boolean>>;
  svg?: SvgComputed;
}

/** SVG の表示の性質の計算値 (svgStyle) */
interface SvgComputed {
  v: Map<string, string>;
  own: string[];
}

/** 前の文書のカスケードの結果 (cascadeStyles の snapshot()。DOM そのものは持たない) */
export interface CascadeSnapshot {
  key: string;
  shape: DomShape;
  entries: Array<StyleEntry | undefined>;
}

/**
 * snapshot のメモリの見積もり (バイト。Typesetter.memoryUsage)。要素の形 (名前・属性の文字列と番号の表) と、計算値の表の項目の数から見積もる
 * (対応仕様説明書の HTML で実測と合わせた係数。おおよその値)
 */
export function cascadeSnapshotBytes(s: CascadeSnapshot): number {
  let bytes = 0;
  const seen = new Set<Computed>();
  const computed = (c: Computed | undefined) => {
    if (!c || seen.has(c)) return;
    seen.add(c);
    const items = c.v.entryCount() + c.specified.size + c.vars.ownCount() + (c.svgFrom?.size ?? 0) + (c.sizeFrom?.size ?? 0);
    bytes += 800 + 92 * items;
  };
  for (let i = 0; i < s.shape.n; i++) {
    bytes += 64 + 2 * (s.shape.names[i].length + s.shape.attrs[i].length);
    const e = s.entries[i];
    if (!e) continue;
    bytes += 64;
    computed(e.c);
    if (e.pseudo) for (const c of Object.values(e.pseudo)) computed(c);
    if (e.svg) bytes += 120 + 56 * e.svg.v.size;
  }
  return bytes;
}

/** cascadeStyles の結果 */
export interface CascadeStyleSource extends StyleSource {
  /** 次の文書の CascadeOptions.reuse.prev に渡すもの (reuse を渡したときだけ。読み込みを終えてから呼ぶ) */
  snapshot(): CascadeSnapshot | undefined;
}

/** カスケードの関数のオプションのうち、key で覆うもの (値から読めない関数)。ほかの関数のオプションがあれば、再利用しない */
const REUSE_FN_OPTIONS = new Set(['relativeWeight', 'onInvalidAttr', 'onSelectorBudget']);

/**
 * 要素のカスタム プロパティの表 (名前 → 計算値)。自分で定義した分 (own) と、親の表への参照 (parent) で持つ。
 * 親の表を要素ごとに写すと、:root に 2 万個の変数があり、自分の変数を 1 つ持つ要素が 2000 個ある文書 (405KB) で、2 万 × 2000 個の
 * 項目を持ち、2GB を使った。own の null は「必ず無効な値」(親の値を隠す)。
 * 鎖が長くならないよう、作り終えたとき (compact) に、自分の 2 倍以下の大きさの親の分は自分に写してまとめる
 * (下へ行くほど 2 倍より大きくなるので、鎖の長さは、変数の数の対数で収まる。大きな親の表は写さない)
 */
class VarTable {
  private own = new Map<string, string | null>();
  constructor(private parent?: VarTable) {}
  get(name: string): string | undefined {
    for (let t: VarTable | undefined = this; t; t = t.parent) {
      const v = t.own.get(name);
      if (v !== undefined) return v ?? undefined;
    }
    return undefined;
  }
  set(name: string, value: string): void {
    this.own.set(name, value);
  }
  delete(name: string): void {
    this.own.set(name, null);
  }
  /** 自分で持つ値の数 (メモリの見積もり) */
  ownCount(): number {
    return this.own.size;
  }
  /** 引いた値が、どの名前でも o と同じか (カスケードの再利用の比べ。design/incremental-cascade.md の 3.4) */
  sameAs(o: VarTable): boolean {
    if (o === this) return true;
    const names = new Set<string>();
    for (const x of [this, o]) for (let t: VarTable | undefined = x; t; t = t.parent) for (const k of t.own.keys()) names.add(k);
    for (const k of names) if (this.get(k) !== o.get(k)) return false;
    return true;
  }
  compact(): this {
    while (this.parent && this.parent.own.size <= 2 * this.own.size) {
      const merged = new Map(this.parent.own);
      for (const [k, v] of this.own) merged.set(k, v);
      this.own = merged;
      this.parent = this.parent.parent;
    }
    return this;
  }
}

/**
 * 継承する性質の計算値の表。親と違う値 (own) と、親の表への参照 (parent) で持つ (VarTable と同じ考え方)。
 * 要素ごとに継承する性質の全部を写すと、要素の数 × 性質の数 (100 近く) の項目を持ち、深い入れ子の要素が十数万ある文書
 * (<b><i><a><font> × 3 万) で 1GB を超えた。親と同じ値は持たない。作り終えたとき (compact) に、自分の 2 倍以下の大きさの親の分は
 * 自分に写してまとめる (鎖の長さは、性質の数の対数で収まる)
 */
class InheritedValues {
  own = new Map<string, string>();
  constructor(public parent?: InheritedValues) {}
  get(name: string): string | undefined {
    for (let t: InheritedValues | undefined = this; t; t = t.parent) {
      const v = t.own.get(name);
      if (v !== undefined) return v;
    }
    return undefined;
  }
  /** 引いた値が、どの名前でも o と同じか (VarTable.sameAs と同じ) */
  sameAs(o: InheritedValues): boolean {
    if (o === this) return true;
    const names = new Set<string>();
    for (const x of [this, o]) for (let t: InheritedValues | undefined = x; t; t = t.parent) for (const k of t.own.keys()) names.add(k);
    for (const k of names) if (this.get(k) !== o.get(k)) return false;
    return true;
  }
  compact(): void {
    while (this.parent && this.parent.own.size <= 2 * this.own.size) {
      const merged = new Map(this.parent.own);
      for (const [k, v] of this.own) merged.set(k, v);
      this.own = merged;
      this.parent = this.parent.parent;
    }
  }
}

/**
 * 継承しない性質の、宣言の無いときの計算値 (要素によらないもの。PROPS の性質ごと)。null は要素の色 (currentcolor)。
 * 無いもの (border-*-width は同じ要素の線種で決まる。初期値が読めないもの) は、要素ごとに計算して持つ
 */
const NON_INHERITED_DEFAULT = new Map<string, string | null>();
/** 継承しない性質のうち、宣言が無くても要素ごとに計算するもの (NON_INHERITED_DEFAULT に無いもの) */
const ALWAYS_COMPUTED: string[] = [];
const ALWAYS_COMPUTED_SET = new Set<string>();
/** 計算値を決める前に、性質の表の外で決める性質 (字の大きさ・書体・色・行の高さ。計算値の表を順に決める所では飛ばす) */
const PRESET_PROPS = new Set(['font-family', 'font-size', 'color', 'text-emphasis-color', 'line-height']);

/**
 * 要素の計算値の表 (名前 → 計算値)。継承する性質は InheritedValues (親と違う値だけ)、継承しない性質は、宣言の無いときの値
 * (NON_INHERITED_DEFAULT) と違う値だけを持つ。性質の表 (PROPS) に無い名前 (-kumiori-…・text-decoration など) は、決めた要素だけが持つ。
 * 引いた値は、すべての性質を要素ごとに持っていたときと同じ
 */
class ComputedValues {
  private own = new Map<string, string>();
  private inh: InheritedValues;
  /** inh がこの要素の表か (偽なら親の表をそのまま使っている) */
  private inhOwn = false;
  constructor(parent?: ComputedValues) {
    this.inh = parent ? parent.inh : new InheritedValues();
    this.inhOwn = !parent;
  }
  get(name: string): string | undefined {
    const def = PROPS[name];
    if (def?.[0]) return this.inh.get(name);
    const v = this.own.get(name);
    if (v !== undefined || !def) return v;
    const d = NON_INHERITED_DEFAULT.get(name);
    return d === null ? this.inh.get('color') : d;
  }
  set(name: string, value: string): void {
    const def = PROPS[name];
    if (def?.[0]) {
      if (this.inh.get(name) === value) return;
      if (!this.inhOwn) {
        this.inh = new InheritedValues(this.inh);
        this.inhOwn = true;
      }
      this.inh.own.set(name, value);
      return;
    }
    if (def && NON_INHERITED_DEFAULT.has(name)) {
      const d = NON_INHERITED_DEFAULT.get(name);
      if (value === (d === null ? this.inh.get('color') : d)) {
        this.own.delete(name);
        return;
      }
    }
    this.own.set(name, value);
  }
  /** 作り終えたとき: 継承する性質の表の鎖を短くする */
  done(): void {
    if (this.inhOwn) this.inh.compact();
  }
  /** 持っている値の数 (メモリの見積もり。継承する性質の表は、この要素の分だけ) */
  entryCount(): number {
    return this.own.size + (this.inhOwn ? this.inh.own.size : 0);
  }
  /** 引いた値が、どの性質でも o と同じか (カスケードの再利用の比べ。継承しない性質の宣言の無いときの値は、同じ表から引くので own と inh で比べられる) */
  sameAs(o: ComputedValues): boolean {
    if (o === this) return true;
    if (this.own.size !== o.own.size) return false;
    for (const [k, v] of this.own) if (o.own.get(k) !== v) return false;
    return this.inh.sameAs(o.inh);
  }
}

/** 宣言の強さ (rank) が既定のスタイル (UA) の出どころか */
const isUa = (rank: number) => rank < 1 || rank === 5;

/** 宣言の出どころ (StyleSource.sizeOrigin): 既定のスタイル・HTML の属性による指定 (presentational hints)・作成者 (style 属性も) */
type SizeOrigin = 'ua' | 'hint' | 'author';

/** 要素に当たる宣言 (declsFor)。rank は出どころと !important による強さ、lay は層、spec は詳細度、order は書いた順 */
interface DeclaredValue {
  prop: string;
  value: string;
  rank: number;
  lay: number;
  spec: number;
  order: number;
}

/**
 * 識別子に使える字 (CSS Syntax 3 §4.2 の ident code point: 英数字・_・-・ASCII でない字。cssSelector の IDENT と同じ範囲で、
 * ASCII でない字は U+0080 以上をすべて通す)
 */
const NAME_CHAR = String.raw`[-\w\u0080-\uffff]`;
const NAME_START = String.raw`[a-zA-Z_\u0080-\uffff]`;

/**
 * attr() を自前で読む性質 (属性の値を文字として使う。htmlImport の content・string-set・bookmark-label の読み方)。カスケードでは置き換えない
 */
const ATTR_OWN_PROPS = new Set(['content', 'string-set', 'bookmark-label']);
/** カスケードが attr() を置き換える性質か。拡張の性質 (-ah- など、- で始まる名前) は、値をそのまま読む側 (htmlImport) に任せる */
const substitutesAttr = (prop: string) => !ATTR_OWN_PROPS.has(prop) && !prop.startsWith('-');
/** 値の中の attr( (-ah-attr-img( などの、名前の一部が attr の関数は除く) */
const ATTR_FN_RE = new RegExp(String.raw`(?<!${NAME_CHAR})attr\(`, 'i');
const ATTR_NUM = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
const ATTR_NUM_RE = new RegExp(`^${ATTR_NUM}$`, 'i');
const ATTR_LEN_UNITS = 'px|pt|pc|mm|cm|q|in|em|rem|ex|ch|ic|cap|lh|rlh|vw|vh|vi|vb|vmin|vmax';
/** <attr-unit> として受け付ける単位の名前 (CSS の寸法の単位) と % */
const ATTR_UNIT_RE = new RegExp(`^(?:${ATTR_LEN_UNITS}|deg|grad|rad|turn|s|ms|hz|khz|dpi|dpcm|dppx|x|fr|%)$`, 'i');
const ATTR_IDENT_RE = new RegExp(String.raw`^-?(?:${NAME_START}|--?${NAME_START})${NAME_CHAR}*$|^--${NAME_CHAR}*$`);

/** 値 v の中の位置 at から始まる「(」に対応する「)」の位置 (引用符の中の括弧は数えない)。無ければ -1 */
function closingParen(v: string, at: number): number {
  let depth = 0;
  let quote = '';
  for (let i = at; i < v.length; i++) {
    const c = v[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

/** 引数の並びを、一番外側の最初のカンマで 2 つに分ける (カンマが無ければ 2 つ目は undefined) */
function splitFirstComma(v: string): [string, string | undefined] {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) return [v.slice(0, i), v.slice(i + 1)];
  }
  return [v, undefined];
}

/** 値 v の位置 at が、数の式の関数 (calc()・min()・max()・clamp() など。CSS Values 4 §10) の中か */
function insideMathFunction(v: string, at: number): boolean {
  const stack: string[] = [];
  let quote = '';
  let name = '';
  for (let i = 0; i < at; i++) {
    const c = v[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') {
      stack.push(name.toLowerCase());
      name = '';
    } else if (c === ')') stack.pop();
    else if (/[-\w]/.test(c)) name += c;
    else name = '';
  }
  return stack.some((n) => /^(calc|min|max|clamp|round|mod|rem|abs|sign|sin|cos|tan|asin|acos|atan|atan2|pow|sqrt|hypot|log|exp)$/.test(n));
}

/**
 * 属性の値 raw を <syntax> (CSS Values 5 §3.3 の一部: '*'、<型の名前>、識別子、それらを | でつないだもの) として読む。
 * 合えば置き換える字、合わなければ undefined。繰り返しの記号 (+・#) の付いたもの、<url>・<image>・<transform-function>・<transform-list> は
 * 読まない (合わないものとして fallback に回す。<url> は §7.7 で attr() に使えない)
 */
function attrBySyntax(raw: string, syntax: string): string | undefined {
  const v = trimCss(raw);
  const syn = trimCss(syntax).replace(/^(["'])(.*)\1$/, '$2');
  if (syn === '*') return v;
  const dim = (units: string) => new RegExp(`^${ATTR_NUM}(?:${units})$`, 'i').test(v);
  for (const comp of syn.split('|').map((c) => trimCss(c))) {
    const m = /^<([a-z-]+)>$/i.exec(comp);
    if (!m) {
      // 識別子: 属性の値がその識別子のとき
      if (ATTR_IDENT_RE.test(comp) && v === comp) return v;
      continue;
    }
    const zero = /^[+-]?0+(?:\.0+)?$/.test(v);
    switch (m[1].toLowerCase()) {
      case 'number':
        if (ATTR_NUM_RE.test(v)) return v;
        break;
      case 'integer':
        if (/^[+-]?\d+$/.test(v)) return v;
        break;
      case 'length':
        if (dim(ATTR_LEN_UNITS) || zero) return v;
        break;
      case 'percentage':
        if (dim('%')) return v;
        break;
      case 'length-percentage':
        if (dim(`${ATTR_LEN_UNITS}|%`) || zero) return v;
        break;
      case 'angle':
        if (dim('deg|grad|rad|turn') || zero) return v;
        break;
      case 'time':
        if (dim('s|ms')) return v;
        break;
      case 'resolution':
        if (dim('dpi|dpcm|dppx|x')) return v;
        break;
      case 'color':
        if (parseColor(v) !== undefined) return v;
        break;
      case 'custom-ident':
        if (ATTR_IDENT_RE.test(v) && !/^(inherit|initial|unset|revert|revert-layer|default)$/i.test(v)) return v;
        break;
      case 'string':
        if (/^(["']).*\1$/s.test(v)) return v;
        break;
    }
  }
  return undefined;
}

/**
 * 値の中の attr() を、要素 el の属性の値に置き換える (CSS Values 5 §7.7・§7.7.1: attr() は var() と同じく、計算値の時点で置き換える)。
 * 文法は、2024-11-11 の草案の attr( <attr-name> <syntax>? , <declaration-value>? ) と、編集者の草案の
 * attr( <attr-name> <attr-type>? , <declaration-value>? )、<attr-type> = type( <syntax> ) | raw-string | number | <attr-unit> の両方を読む。
 * CSS Values 3 の 2013-07-30 の勧告候補 (§8.3) の <type-or-unit> の名前のうち string・color・integer・length・angle・time も読む
 * (number と単位は編集者の草案と同じ書き方。url・frequency は読まず、fallback に回す)。
 *  - 型が無い・raw-string: 属性の値をそのまま CSS の文字列にする (字の解釈をしない)。属性が無ければ fallback、fallback も無ければ空の文字列
 *  - number: 前後の空白を除いて数として読む。<attr-unit> (px・mm・% など): 数として読み、その単位の寸法・百分率にする
 *  - type(<syntax>)・<syntax>: その型として読めた字に置き換える (attrBySyntax)
 *  - 属性が無い・型に合わない・知らない単位は fallback。fallback が無ければ、必ず無効な値 (invalid() を呼ぶ。その宣言は計算値の時点で無効)
 *  - asNumber (アンテナハウス互換): 数の式の関数の中の型の無い attr() は、属性の値が数なら数にする (数でなければ文字列のまま)
 * 名前空間つきの名前 (ns|name) は読まない (HTML に名前空間つきの属性は無い)。置き換えは深さ 10 まで (fallback の中の attr())
 */
export function resolveAttrFunctions(value: string, attrOf: (name: string) => string | null | undefined, invalid: () => void, asNumber = false, depth = 0): string {
  let v = value;
  let from = 0;
  for (let guard = 0; guard < 100; guard++) {
    const m = ATTR_FN_RE.exec(v.slice(from));
    if (!m) break;
    const start = from + m.index;
    const open = start + m[0].length - 1;
    const close = closingParen(v, open);
    if (close < 0) break;
    const [head, fb] = splitFirstComma(v.slice(open + 1, close));
    const hm = new RegExp(String.raw`^[\t\n\f\r ]*(${NAME_START}${NAME_CHAR}*|-${NAME_START}${NAME_CHAR}*)[\t\n\f\r ]*(.*)$`, 's').exec(head);
    const fallback = (): string => {
      if (fb === undefined || depth >= 10) {
        invalid();
        return '';
      }
      return resolveAttrFunctions(trimCss(fb), attrOf, invalid, asNumber, depth + 1);
    };
    let out: string;
    if (!hm) {
      invalid();
      out = '';
    } else {
      const raw = attrOf(hm[1]);
      const type = trimCss(hm[2]);
      const lower = type.toLowerCase();
      // string は、CSS Values 3 の 2013 年の勧告候補の <type-or-unit> の名前 (型の無いときと同じ)。color・integer・length・angle・time も
      // その名前で、いまの type(<color>) などと同じに読む
      const old = /^(color|integer|length|angle|time)$/.exec(lower);
      if (!type || lower === 'raw-string' || lower === 'string') {
        if (raw == null) out = fb !== undefined ? fallback() : '""';
        else if (asNumber && !type && ATTR_NUM_RE.test(trimCss(raw)) && insideMathFunction(v, start)) out = trimCss(raw);
        else out = `"${raw.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\a ')}"`;
      } else if (raw == null) out = fallback();
      else if (lower === 'number') out = ATTR_NUM_RE.test(trimCss(raw)) ? trimCss(raw) : fallback();
      else if (old) out = attrBySyntax(raw, `<${old[1]}>`) ?? fallback();
      else if (/^type\(/i.test(type) && type.endsWith(')')) out = attrBySyntax(raw, type.slice(type.indexOf('(') + 1, -1)) ?? fallback();
      else if (type.startsWith('<') || type === '*') out = attrBySyntax(raw, type) ?? fallback();
      else if (ATTR_UNIT_RE.test(type)) out = ATTR_NUM_RE.test(trimCss(raw)) ? `${trimCss(raw)}${lower}` : fallback();
      else out = fallback();
    }
    v = v.slice(0, start) + out + v.slice(close + 1);
    from = start + out.length;
  }
  return v;
}

/** var(--名前[, fallback]) (fallback は括弧の入れ子 2 段まで) */
/** var( に続く名前 (値の中の参照を、fallback の中のものも含めて拾う) */
const VAR_NAME_RE = new RegExp(String.raw`var\([\t\n\f\r ]*(--${NAME_CHAR}+)`, 'g');
const VAR_RE = new RegExp(String.raw`var\([\t\n\f\r ]*(--${NAME_CHAR}+)[\t\n\f\r ]*(?:,[\t\n\f\r ]*((?:[^()]|\((?:[^()]|\([^()]*\))*\))*))?\)`, 'g');

/** 組み込みの既定のスタイルシート (HTML_UA_CSS・QUIRKS_UA_CSS) を読んだもの (文書ごとに読み直さない。parseCss の結果は書き換えない) */
const BUILTIN_UA_SHEETS = new Map<string, ParsedCss>();
const sheetOf = (css: string | ParsedCss, ah?: AhFlags): ParsedCss => {
  if (typeof css !== 'string') return css;
  // 文字列の CSS は、このカスケードの拡張の読み方で @supports を読む (読んだものを渡されたときは、読んだ側の読み方)
  if (css !== HTML_UA_CSS && css !== QUIRKS_UA_CSS) return parseCss(css, undefined, ah);
  // 読み方は上限 (limits.cssNesting など) で変わりうるので、既定でない上限の呼び出しでは覚えたものを使わない
  if (limitsKey()) return parseCss(css);
  let hit = BUILTIN_UA_SHEETS.get(css);
  if (!hit) BUILTIN_UA_SHEETS.set(css, (hit = parseCss(css)));
  return hit;
};

/**
 * 文書と作成者スタイルシート (文書の CSS をまとめたもの。文字列か、parseCss で読んだもの (prepareHtml の authorSheet)) から、
 * 計算値を返す StyleSource を作る。既定のスタイルシートは opts.uaCss・uaExtraCss
 */
export function cascadeStyles(doc: Document, authorCss: string | ParsedCss, opts: CascadeOptions = {}): CascadeStyleSource {
  prepareNonInheritedDefaults();
  const vw = opts.viewport?.width ?? 794;
  const vh = opts.viewport?.height ?? 1123;
  // アンテナハウスの拡張の読み方 (expand・valid に渡す。この StyleSource の計算にだけ効く)
  const ah: AhFlags = { ahBorderStyles: !!opts.ahBorderStyles, ahCounterFlags: !!opts.ahCounterFlags, ahAttrNumber: !!opts.ahAttrNumber, ahPagedValues: !!opts.ahPagedValues };
  const rules: RuleEntry[] = [];
  const selCache = new Map<string, Selector[]>();
  let order = 0;
  /** 再利用のキーの、規則の部分 (reuse のときだけ) */
  const ruleKey: string[] | undefined = opts.reuse ? [] : undefined;
  const addSheet = (css: string | ParsedCss, origin: Origin) => {
    for (const r of sheetOf(css, ah).rules) {
      // 名前空間の宣言 (@namespace) のあるシートの規則は、セレクタを、その宣言で読む (同じ字のセレクタでも、宣言が違えば別のもの)
      const nk = r.ns ? `${r.selector}\u0002${namespaceKey(r.ns)}` : r.selector;
      ruleKey?.push(`${origin}\u0001${r.layer ?? ''}\u0001${nk}\u0001${JSON.stringify(r.list)}`);
      let sels = selCache.get(nk);
      if (!sels) {
        sels = parseSelectorList(r.selector, false, r.ns);
        // 並び (h1, p) の 1 つずつは、同じ字の 1 つだけのセレクタ (p) と同じ Selector にする (同じセレクタの規則をまとめて照合する。下の RuleEntry.same)
        if (sels.length > 1) {
          const nsk = r.ns ? `\u0002${namespaceKey(r.ns)}` : '';
          const parts = selectorListParts(r.selector);
          if (parts.length === sels.length) {
            sels = sels.map((s, k) => {
              const pk = parts[k] + nsk;
              const one = selCache.get(pk);
              if (one?.length === 1) return one[0];
              selCache.set(pk, [s]);
              return s;
            });
          }
        }
        selCache.set(nk, sels);
      }
      // 書いた順の宣言 (list)。同じ性質が並ぶときは、それぞれの !important で比べる
      const decls = r.list.map(([k, v, i]) => [k, v, !!i] as [string, string, boolean]);
      for (const sel of sels) rules.push({ sel, decls, origin, order: order++, ...(r.layer !== undefined ? { layer: r.layer } : {}) });
    }
  };
  const quirks = opts.quirksMode === 'quirks';
  setDocumentMode(doc, opts.quirksMode ?? 'no-quirks');
  addSheet(opts.uaCss ?? HTML_UA_CSS, 0);
  if (quirks) addSheet(QUIRKS_UA_CSS, 0);
  if (opts.uaExtraCss) addSheet(opts.uaExtraCss, 0.5);
  addSheet(authorCss, 1);

  // 右端の単純セレクタで分ける (要素ごとに調べる規則を減らす)
  // byParent は、照合の結果が要素の親で決まる規則 (右端が条件の無い * の、div *・g > * など。cssSelector の parentDecides)。親ごとに 1 度だけ照合する (parentRules)
  interface RuleGroup { byId: Map<string, RuleEntry[]>; byClass: Map<string, RuleEntry[]>; byTag: Map<string, RuleEntry[]>; rest: RuleEntry[]; byParent: RuleEntry[] }
  const newGroup = (): RuleGroup => ({ byId: new Map(), byClass: new Map(), byTag: new Map(), rest: [], byParent: [] });
  const add = (m: Map<string, RuleEntry[]>, k: string, r: RuleEntry) => (m.get(k) ?? m.set(k, []).get(k)!).push(r);
  // 互換モードでは、ID とクラスの大文字小文字を区別しないので、小文字にした名前で分ける
  const keyName = (n: string) => (quirks ? asciiLower(n) : n);
  /**
   * 祖先の複合セレクタ (子孫・子の結合子の左側。その相手は必ず要素の祖先) の id・クラス・要素名のどれか 1 つ ('#id'・'.class'・要素名)。
   * その名前を持つ祖先が無い要素には、規則は合わない。祖先の条件が無いか、名前の無い条件だけなら undefined
   */
  const ancestorKey = (sel: Selector): string | undefined => {
    let cls: string | undefined;
    let tag: string | undefined;
    for (let k = 1; k < sel.compounds.length; k++) {
      if (sel.combs[k - 1] !== ' ' && sel.combs[k - 1] !== '>') continue;
      const c = sel.compounds[k];
      if (c.ids.length) return `#${keyName(c.ids[0])}`;
      if (c.classes.length) cls ??= `.${keyName(c.classes[0])}`;
      else if (c.tag) tag ??= c.tag;
    }
    return cls ?? tag;
  };
  // 祖先の名前の無い規則 (plain) と、祖先の名前ごとの規則 (byAncestor)。
  // 右端だけで分けると、「.c1 p」「.c2 p」… のように右端が同じ規則が 2 万個あるとき、p の要素ごとに 2 万個を照合する
  // (2 万規則 × 2000 要素 (814KB) で 57 秒)。祖先の名前でも分けて、要素の祖先が持つ名前の規則だけを候補にする
  // (ブラウザが祖先の名前の集まりで規則をふるい落とすのと同じ考え方。候補を減らすだけで、合うかどうかは matches が決める)
  // 同じセレクタの規則は、まとめて 1 つとして索引に入れる (RuleEntry.same)。「p { margin-left: 1px }」を 2 万個書いた文書で、
  // 段落ごとに 2 万個を候補にして照合していた (規則の数 × 要素の数)。セレクタの字が同じ規則は、同じ Selector を持つ (selCache)
  const plain = newGroup();
  const byAncestor = new Map<string, RuleGroup>();
  const head = new Map<Selector, RuleEntry>();
  for (const r of rules) {
    const h = head.get(r.sel);
    if (h) {
      h.same!.push(r);
      continue;
    }
    r.same = [r];
    head.set(r.sel, r);
    const anc = ancestorKey(r.sel);
    const g = anc === undefined ? plain : (byAncestor.get(anc) ?? byAncestor.set(anc, newGroup()).get(anc)!);
    const c = r.sel.compounds[0];
    if (c.ids.length) add(g.byId, keyName(c.ids[0]), r);
    else if (c.classes.length) add(g.byClass, keyName(c.classes[0]), r);
    else if (c.tag) add(g.byTag, c.tag, r);
    else if (parentDecides(r.sel)) g.byParent.push(r);
    else g.rest.push(r);
    if (splitsAtParent(r.sel)) r.split = true;
  }
  const anyByParent = plain.byParent.length > 0 || [...byAncestor.values()].some((g) => g.byParent.length > 0);
  /** 要素の祖先が持つ名前のうち、byAncestor にあるもの。兄弟は同じなので、直前に調べた親の分を覚える (祖先ごとの表は持たない: 深い木で、深さの 2 乗の記憶を使わない) */
  let lastParent: Node | null = null;
  let lastAncestorKeys: string[] = [];
  const ancestorKeys = (el: Element): string[] => {
    const parent = el.parentNode;
    if (parent === lastParent) return lastAncestorKeys;
    const keys = new Set<string>();
    for (let a = parent; a && a.nodeType === 1; a = a.parentNode) {
      const e = a as Element;
      const tag = (e.localName ?? e.nodeName).toLowerCase();
      if (byAncestor.has(tag)) keys.add(tag);
      const id = e.getAttribute('id');
      if (id && byAncestor.has(`#${keyName(id)}`)) keys.add(`#${keyName(id)}`);
      const cls = e.getAttribute('class');
      if (cls) for (const c of cls.split(/[\t\n\f\r ]+/)) if (c && byAncestor.has(`.${keyName(c)}`)) keys.add(`.${keyName(c)}`);
    }
    lastParent = parent;
    return (lastAncestorKeys = [...keys]);
  };
  const candidates = (el: Element): RuleEntry[] => {
    const out: RuleEntry[] = [];
    const id = el.getAttribute('id');
    // 同じ名前のクラスを 2 度書いても (class="a a")、規則を 2 度候補にしない (どの規則も 1 つの組の 1 つの引き出しにだけ入り、
    // 祖先の名前 (ancestorKeys) も重ならないので、候補は重ならない。要素ごとに候補の集まりを作って重なりを除くと、規則の数 × 要素の数 の手間が大きい)
    const classes = [...new Set((el.getAttribute('class') ?? '').split(/[\t\n\f\r ]+/).filter(Boolean).map(keyName))];
    const tag = (el.localName ?? el.nodeName).toLowerCase();
    // 配列を引数に広げて push しない (規則が十数万個あると、引数の数の上限を超える)
    const all = (list: RuleEntry[] | undefined) => {
      if (list) for (const r of list) out.push(r);
    };
    const from = (g: RuleGroup) => {
      all(g.rest);
      if (id) all(g.byId.get(keyName(id)));
      for (const c of classes) all(g.byClass.get(c));
      all(g.byTag.get(tag));
    };
    from(plain);
    if (byAncestor.size) for (const k of ancestorKeys(el)) from(byAncestor.get(k)!);
    return out;
  };
  /** :has()・:nth-child(… of S) の照合の覚え。このカスケードの間だけ持つ (計算値と同じく、文書の木は変わらない前提) */
  // 結合子の種類の混ざったセレクタの覚えは、合計に予算を置く (SelectorMemo.btBudget。規則の数 × 要素の数 で増えるので)
  const selectorMemo = createSelectorMemo({ btBudget: limits().selectorWork, ...(opts.onSelectorBudget ? { onBtOver: opts.onSelectorBudget } : {}) });
  /**
   * 要素が規則のセレクタに合うか (matches と同じ答え)。右端と左の部分に分けられる規則 (RuleEntry.split) は、左の部分の答えを、
   * 最後に照合した親の分だけ覚えて、同じ親の子 (兄弟) に使い回す (計算値は木の順に求めるので、兄弟は続けて照合することが多い。
   * 親が替われば照合し直すので、答えは要素ごとに照合したのと同じ)。opts.stats には、右端を除いた照合 (祖先をたどるもの) の回数を数える
   */
  const ruleMatches = (el: Element, r: RuleEntry): boolean => {
    if (!r.split) {
      if (opts.stats) opts.stats.selectorMatches++;
      return matches(el, r.sel, undefined, selectorMemo);
    }
    if (!matchesRightmost(el, r.sel, selectorMemo)) return false;
    const parent = el.parentNode;
    if (parent && r.abovePar === parent) return r.aboveOk!;
    if (opts.stats) opts.stats.selectorMatches++;
    const ok = matchesAbove(el, r.sel, selectorMemo);
    r.abovePar = parent;
    r.aboveOk = ok;
    return ok;
  };
  /**
   * 照合の結果が要素の親で決まる規則 (RuleGroup.byParent) のうち、親 → その子に合うもの (疑似要素の規則も含む。疑似要素は declsFor で分ける)。
   * 最初の子を照合した結果を、兄弟に使い回す (cssSelector の parentDecides。答えは、子ごとに照合したのと同じ)
   */
  const parentRules = new WeakMap<Node, RuleEntry[]>();
  const byParentFor = (el: Element): RuleEntry[] => {
    const parent = el.parentNode;
    // 親が要素でなければ (根元の要素)、祖先が無いので、どの規則にも合わない
    if (!anyByParent || !parent || parent.nodeType !== 1) return [];
    let hit = parentRules.get(parent);
    if (hit) return hit;
    hit = [];
    const from = (g: RuleGroup) => {
      for (const r of g.byParent) {
        if (opts.stats) opts.stats.selectorMatches++;
        if (matches(el, r.sel, undefined, selectorMemo)) hit!.push(r);
      }
    };
    from(plain);
    if (byAncestor.size) for (const k of ancestorKeys(el)) from(byAncestor.get(k)!);
    parentRules.set(parent, hit);
    return hit;
  };

  const cache = new Map<Element, Computed>();
  const pseudoCache = new Map<Element, Partial<Record<PseudoName, Computed>>>();
  /** 擬似要素に当たる規則があるか (要素と擬似要素ごとに 1 度だけ照合する) */
  const pseudoHas = new Map<Element, Partial<Record<string, boolean>>>();
  const hasRules = (el: Element, which: string) => {
    let m = pseudoHas.get(el);
    if (!m) pseudoHas.set(el, (m = {}));
    let h = m[which];
    if (h === undefined) {
      const old = cleanSeed(el)?.e.has?.[which];
      m[which] = h = old ?? declsFor(el, which).length > 0;
      if (!mutated) (keep(el).has ??= {})[which] = h;
    }
    return h;
  };
  const rootEl = doc.documentElement;
  /** 文書の body (読み込み (htmlImport) と同じ見つけ方。無ければ根元の要素) */
  const bodyEl: Element = (doc as { body?: Element | null }).body ?? doc.getElementsByTagName?.('body')[0] ?? rootEl;
  /** ページの色の組 (CSS Color Adjust 1 §2.1: <meta name="color-scheme"> の content。最初の読めるもの)。無ければ normal */
  let pageScheme: string | undefined;
  const pageColorScheme = (): string => {
    if (pageScheme !== undefined) return pageScheme;
    pageScheme = 'normal';
    for (const m of Array.from((doc.getElementsByTagName?.('meta') ?? []) as ArrayLike<Element>)) {
      if (trimCss(m.getAttribute('name') ?? '').toLowerCase() !== 'color-scheme') continue;
      const c = trimCss(m.getAttribute('content') ?? '').toLowerCase();
      if (validColorScheme(c)) {
        pageScheme = c;
        break;
      }
    }
    return pageScheme;
  };

  // ── 前の文書のカスケードの結果の再利用 (design/incremental-cascade.md)
  const reuse = opts.reuse;
  /** この文書の DOM の形と、文書順の要素 (reuse のときだけ) */
  const shaped = reuse && rootEl ? domShape(rootEl) : undefined;
  let reuseKey = '';
  /** この文書の要素 → 前の文書の対応する要素の結果 (e)・その親の計算値 (parentC)・SVG の性質 (parentSvg)・汚れていないか (clean) */
  let seeds: Map<Element, { e: StyleEntry; parentC: Computed | undefined; parentSvg: SvgComputed | undefined; clean: boolean }> | undefined;
  /** 読み込みが DOM を書き換えた後か (StyleSource.domMutated)。書き換えた後は再利用せず、書き換えた後に決めた結果は次の文書に渡さない */
  let mutated = false;
  /** 読み込みが DOM を書き換える前に決めた結果 (snapshot に入れるもの) */
  const kept = new Map<Element, StyleEntry>();
  const keep = (el: Element): StyleEntry => kept.get(el) ?? kept.set(el, {}).get(el)!;
  /** いま計算している要素の attr() の通知の行き先 */
  let evSink: Array<[string, string]> | undefined;
  /** 確かめのための計算の間は、通知を外に出さない */
  let quiet = false;
  const invalidAttr = (p: string, v: string) => {
    evSink?.push([p, v]);
    if (!quiet) opts.onInvalidAttr?.(p, v);
  };
  if (reuse && shaped) {
    const fnBad = Object.entries(opts).some(([k, v]) => typeof v === 'function' && !REUSE_FN_OPTIONS.has(k));
    const optKey = JSON.stringify(opts, (k, v) => (k === 'reuse' || k === 'stats' || k === 'uaCss' || k === 'uaExtraCss' || typeof v === 'function' ? undefined : v instanceof Map ? [...v] : v));
    reuseKey = [reuse.key, limitsKey() ?? '', optKey, (doc as { contentType?: string }).contentType ?? '', pageColorScheme(), ...ruleKey!].join('\u0000');
    const deps: SelectorDeps = { sibling: false, empty: false, dir: false, has: false };
    let mixed = false;
    for (const r of rules) {
      addSelectorDeps(r.sel, deps);
      if (r.sel.btMixed) mixed = true;
    }
    const prev = reuse.prev;
    const why = !prev ? 'no previous document' : fnBad ? 'function option' : prev.key !== reuseKey ? 'style sheets or options' : quirks ? 'quirks mode' : mixed ? 'selector budget' : undefined;
    if (why) {
      if (reuse.stats) reuse.stats.full = why;
    } else {
      const bodyIdx = shaped.els.indexOf(bodyEl);
      const diff = diffDomShapes(prev!.shape, shaped.shape, deps, bodyEl === rootEl ? -1 : bodyIdx);
      if (diff.full) {
        if (reuse.stats) reuse.stats.full = diff.reason;
      } else {
        if (reuse.stats) reuse.stats.dirty = diff.dirtyCount;
        seeds = new Map();
        const pe = prev!.entries;
        const pp = prev!.shape.parent;
        for (let i = 0; i < shaped.els.length; i++) {
          const o = diff.corr[i];
          if (o < 0) continue;
          const e = pe[o];
          if (!e) continue;
          const po = pp[o];
          seeds.set(shaped.els[i], { e, parentC: po >= 0 ? pe[po]?.c : undefined, parentSvg: po >= 0 ? pe[po]?.svg : undefined, clean: !diff.dirty[i] });
        }
      }
    }
  }
  /** 種 (前の文書の結果) をそのまま使える要素か: 汚れておらず、書き換えの前 */
  const cleanSeed = (el: Element) => {
    if (mutated || !seeds) return undefined;
    const s = seeds.get(el);
    return s?.clean ? s : undefined;
  };

  /** 要素 (と疑似要素) に当たる宣言を、優先度の高い順に */
  /**
   * 根元の要素の百分率の高さの基準 (初期包含ブロックの高さ。px)。文書の最初のページの名前 (根元の要素の page、無ければ body の page。
   * 読み込み (htmlImport) の rootPage と同じ) の @page があれば、そのページの領域の高さ (CSS Paged Media 3 §3.3)。無ければ viewport の高さ
   */
  let rootVhMemo: number | undefined;
  const rootVh = (): number => {
    if (rootVhMemo !== undefined) return rootVhMemo;
    let h = vh;
    if (opts.pageHeights?.size) {
      const pageOf = (el: Element) => {
        const d = declsFor(el).find((x) => x.prop === 'page' && !/var\(/i.test(x.value));
        return d ? ownPageName(d.value) : undefined;
      };
      const name = pageOf(rootEl) ?? (bodyEl !== rootEl ? pageOf(bodyEl) : undefined);
      if (name !== undefined) h = opts.pageHeights.get(name) ?? vh;
    }
    return (rootVhMemo = h);
  };
  /**
   * 前の要素の、当たった規則の並びと宣言 (declsFor)。当たった規則の並びが同じで、規則のほかの宣言 (HTML の属性・style 属性など) が無い要素
   * (同じクラスの兄弟の段落など) には、同じ宣言の並びを返す (並べ直さない。宣言は規則で決まるので、同じ並びになる)
   */
  let lastDecls: { pseudo?: string; hits: RuleEntry[]; out: DeclaredValue[] } | undefined;
  const declsFor = (el: Element, pseudo?: string, parent?: Computed) => {
    const out: DeclaredValue[] = [];
    const push = (prop: string, value0: string, important: boolean, origin: Origin, specificity: number, ord: number, layer?: number) => {
      // 互換モードの作成者スタイルシート: 先頭の # を省いた 16 進の色・単位の無い長さ (Quirks Mode §3.1・§3.2)
      const value = quirks && origin >= 1 ? quirkyValue(prop, value0) : value0;
      // !important は出どころの順を逆にする (既定 > style 属性 > 作成者)
      const rank = important ? (origin < 1 ? 5 : origin === 2 ? 4 : 3) : origin;
      // 一括指定は、var() を置き換えてから分ける (計算値を決めるとき)
      // 層 (Cascade 5 §6.4): 通常の宣言は、層の無い規則が最も強く、層の間では後の層が強い。!important は逆
      const l = layer ?? Infinity;
      out.push({ prop, value, rank, lay: important ? -l : l, spec: specificity, order: ord });
    };
    const hits: RuleEntry[] = [];
    for (const r of candidates(el)) {
      if ((r.sel.pseudoElement ?? undefined) !== pseudo) continue;
      if (!ruleMatches(el, r)) continue;
      hits.push(r);
    }
    // 親で決まる規則は、親ごとに照合した結果から (どの規則も 1 つの組の 1 つの引き出しにだけ入るので、上の候補と重ならない。宣言は下で並べ直すので、加える順によらない)
    for (const r of byParentFor(el)) {
      if ((r.sel.pseudoElement ?? undefined) !== pseudo) continue;
      hits.push(r);
    }
    if (!pseudo) {
      // th は、親の text-align が初期値 (start) のときだけ、既定のスタイルで中央にそろえる (HTML Living Standard §15.3.8)
      if (!opts.noThCenterWp && (el.localName ?? el.nodeName).toLowerCase() === 'th' && (parent?.v.get('text-align') ?? 'start') === 'start') push('text-align', 'center', false, 0, 1, -1);
      // 互換モードの余白の打ち消し (HTML Living Standard §15.3.9)。既定のスタイルの規則として、h1 などの余白の規則より強く
      if (quirks) for (const [p, v] of marginQuirks(el)) push(p, v, false, 0, 1e9, -1);
      // HTML の属性による指定 (作成者スタイルシート より弱い)。Cascade 5 §6.5: 利用者と作成者の間の独立した出どころ
      // (author presentational hint origin) なので、作成者の規則には、層 (@layer) の中のものにも負ける。
      // revert では作成者の出どころの一部なので、出どころは作成者のまま、どの層よりも前 (弱い) 層に置く
      presentational(el, quirks).forEach(([p, v], k) => push(p, v, false, 1, -1, -1 + k / 1e6, -Infinity));
      // SVG の表示の属性 (fill="…" など) も同じ扱い: 作成者の出どころの、詳細度 0 の規則で、ほかの作成者のスタイルシートより前 (SVG 2 §6.6)
      if (el.namespaceURI === SVG_NS) svgPresentation(el).forEach(([p, v], k) => push(p, v, false, 1, -1, -1 + k / 1e6, -Infinity));
      const st = el.getAttribute('style');
      if (st) splitDecls(st).forEach(([p, v, imp], k) => push(p, v, !!imp, 2, 0, order + 1 + k / 1e4));
    }
    // 規則のほかの宣言が無く、当たった規則の並びが前の要素と同じなら、前の要素の並びを返す (規則の宣言を並べ直さない)
    const onlyRules = out.length === 0;
    const prev = lastDecls;
    if (onlyRules && prev && prev.pseudo === pseudo && prev.hits.length === hits.length && prev.hits.every((r, k) => r === hits[k])) return prev.out;
    // 規則の宣言 (宣言は下で並べ直すので、規則のほかの宣言の後に加えてよい)
    // (hits は同じセレクタの規則の並びの先頭。並びの全部の規則の宣言を加える)
    for (const h of hits) for (const r of h.same!) r.decls.forEach(([p, v, imp], k) => push(p, v, imp, r.origin, r.sel.specificity, r.order + k / 1e4, r.layer));
    out.sort((a, b) => b.rank - a.rank || (a.lay === b.lay ? 0 : b.lay > a.lay ? 1 : -1) || b.spec - a.spec || b.order - a.order);
    lastDecls = onlyRules ? { ...(pseudo !== undefined ? { pseudo } : {}), hits, out } : undefined;
    return out;
  };

  /**
   * ① カスタム プロパティの解決 (Variables 1 §2・§3)。計算値は、この要素で var() を置き換えた値。
   * initial・循環するもの・読めない参照を含むものは「必ず無効な値」(変数の表から除き、使う側で fallback を使う)。
   * 表は、自分で定義していなければ親の表をそのまま使う (要素ごとに写さない)
   */
  const resolveCustomProps = (decls: DeclaredValue[], parent: Computed | undefined): VarTable => {
    const ownVars = decls.some((d) => d.prop.startsWith('--'));
    const vars = ownVars || !parent ? new VarTable(parent?.vars) : parent.vars;
    const own = new Map<string, string>();
    for (const d of decls) if (d.prop.startsWith('--') && !own.has(d.prop)) own.set(d.prop, d.value);
    const state = new Map<string, 'busy' | 'done'>();
    // 循環 (Variables 1 §2.3): この要素のカスタム プロパティを節、値の中の var() の参照 (fallback の中のものも含む) を辺とするグラフで、
    // 循環の上にあるものは、すべて「必ず無効な値」(fallback があっても、使われない fallback の中の参照でも)
    const refs = new Map<string, string[]>();
    for (const [n, raw] of own) {
      if (!/var\(/i.test(raw)) continue;
      const to = [...raw.matchAll(VAR_NAME_RE)].map((m) => m[1]).filter((x) => own.has(x));
      if (to.length) refs.set(n, to);
    }
    // 循環の上にあるもの = 2 つ以上の節の強連結成分の節と、自分を参照する節。強連結成分を 1 度の深さ優先の探索 (Tarjan。再帰なし) で求める。
    // 節ごとに「自分に戻れるか」を探し直すと、5000 個の変数の連鎖 (--a2: var(--a1) …) で、節の数の 2 乗の手間がかかった。
    // 探索を終えた順 (ordered) は、参照される側が先に並ぶ: その順に値を決めれば、連鎖が何千段あっても、値を決める関数 (resolveOwn) が
    // 連鎖の深さだけ再帰しない (5000 段の連鎖で、呼び出しの段を使い切って文書が組めなかった)
    const cyclic = new Set<string>();
    const ordered: string[] = [];
    {
      const index = new Map<string, number>();
      const low = new Map<string, number>();
      const onStack = new Set<string>();
      const stack: string[] = [];
      for (const root of refs.keys()) {
        if (index.has(root)) continue;
        const work: Array<{ n: string; k: number }> = [{ n: root, k: 0 }];
        index.set(root, index.size);
        low.set(root, index.get(root)!);
        stack.push(root);
        onStack.add(root);
        while (work.length) {
          const f = work[work.length - 1];
          const to = refs.get(f.n) ?? [];
          if (f.k < to.length) {
            const m = to[f.k++];
            if (m === f.n) cyclic.add(m);
            if (!index.has(m)) {
              index.set(m, index.size);
              low.set(m, index.get(m)!);
              stack.push(m);
              onStack.add(m);
              work.push({ n: m, k: 0 });
            } else if (onStack.has(m)) low.set(f.n, Math.min(low.get(f.n)!, index.get(m)!));
            continue;
          }
          work.pop();
          const up = work[work.length - 1];
          if (up) low.set(up.n, Math.min(low.get(up.n)!, low.get(f.n)!));
          if (low.get(f.n) === index.get(f.n)) {
            const scc: string[] = [];
            for (;;) {
              const m = stack.pop()!;
              onStack.delete(m);
              scc.push(m);
              if (m === f.n) break;
            }
            if (scc.length > 1) for (const m of scc) cyclic.add(m);
            for (const m of scc) ordered.push(m);
          }
        }
      }
    }
    const resolveOwn = (name: string): string | typeof INVALID | undefined => {
      if (!own.has(name)) return vars.get(name);
      if (cyclic.has(name)) {
        vars.delete(name);
        return INVALID;
      }
      if (state.get(name) === 'done') return vars.get(name) ?? INVALID;
      if (state.get(name) === 'busy') return INVALID; // 循環
      state.set(name, 'busy');
      const raw = trimCss(own.get(name)!);
      const kw = raw.toLowerCase();
      let val: string | typeof INVALID;
      if (kw === 'initial' || kw === 'revert' || kw === 'revert-layer') val = INVALID;
      else if (kw === 'inherit' || kw === 'unset') val = parent?.vars.get(name) ?? INVALID;
      else {
        let bad = false;
        // 置き換えた値の長さの合計。上限 (MAX_VAR_LENGTH) を超えたら無効にする (Variables 1 §3.3: 多重参照で値を膨らませない)
        let length = 0;
        const sub = (t: string, depth = 0): string =>
          depth > 20
            ? ((bad = true), '')
            : t.replace(VAR_RE, (_m, n: string, fb?: string) => {
                const r = resolveOwn(n);
                if (typeof r === 'string') {
                  // 呼び出しの合計の上限 (limits.varSubstitutionChars。spendVarChars) を超えたときも無効にする
                  if ((length += r.length) <= MAX_VAR_LENGTH && spendVarChars(r.length)) return r;
                  bad = true;
                  return '';
                }
                // 循環に入ると、fallback があっても無効 (Variables 1 §2.3)
                if (r === INVALID && own.has(n) && state.get(n) === 'busy') {
                  bad = true;
                  return '';
                }
                if (fb !== undefined) return sub(fb, depth + 1);
                bad = true;
                return '';
              });
        const out = sub(raw);
        val = bad ? INVALID : out;
      }
      state.set(name, 'done');
      if (val === INVALID) vars.delete(name);
      else vars.set(name, val);
      return val;
    };
    for (const n of ordered) resolveOwn(n);
    for (const n of own.keys()) resolveOwn(n);
    return ownVars ? vars.compact() : vars;
  };

  /**
   * ② cascaded の決定 (Cascade 5 §5): 性質ごとに、読める値のうち一番強い宣言。一括指定は var() を置き換えてから分け、
   * どれか 1 つでも読めなければ宣言ごと捨てる。revert は既定のスタイルの宣言まで戻す。
   * 返す rank は、性質ごとの、決まった宣言の強さの順 (小さいほど強い)
   */
  const cascadeDecls = (decls: DeclaredValue[], vars: VarTable, fsCtx: () => LenCtx, el: Element): { cascaded: Map<string, string>; rank: Map<string, number>; svgFrom?: Map<string, DeclaredValue>; sizeFrom?: Map<string, SizeOrigin> } => {
    const cascaded = new Map<string, string>();
    const rank = new Map<string, number>();
    let svgFrom: Map<string, DeclaredValue> | undefined;
    let sizeFrom: Map<string, SizeOrigin> | undefined;
    // line-height を決めた宣言が既定のスタイルのものか (下の、ブロックにした等幅の要素の扱い)
    let lineHeightUa = false;
    const noteSvg = (p: string, d: DeclaredValue) => {
      if (p === 'line-height') lineHeightUa = isUa(d.rank);
      if (SVG_STYLE_PROPS[p] || p === 'color' || p === 'opacity') (svgFrom ??= new Map()).set(p, d);
      // 大きさの性質の出どころ: 既定のスタイル (UA)・HTML の属性による指定 (作成者の出どころの、詳細度 -1 の規則として足したもの)・作成者
      // 論理の名前 (inline-size・max-inline-size など) も覚え、論理→物理 (mapLogical) で、写した物理の名前の出どころにする
      if (SIZING_PROPS.has(p) || LOGICAL_SIZING.test(p)) (sizeFrom ??= new Map()).set(p, isUa(d.rank) ? 'ua' : d.rank === 1 && d.spec < 0 ? 'hint' : 'author');
    };
    // 値の無い (必ず無効な値の) カスタム プロパティを fallback なしで参照した宣言は、計算値の時点で無効 (Variables 1 §3・§3.1)。
    // 残りの語だけで読める値になっても、有効な宣言にしない
    let invalidVar = false;
    // 置き換えた値の長さの合計が上限 (MAX_VAR_LENGTH) を超えたら、空の値 (計算値の時点で無効な宣言) にする (Variables 1 §3.3)。
    // 呼び出しの全体で置き換えて作る文字の合計の上限 (limits.varSubstitutionChars。spendVarChars) を超えたときも同じ
    // (同じ長い値を、要素ごとに置き換え直すので、1 つの値の長さの上限だけでは、手間が要素の数との掛け算で増える)
    const resolveVar = (v: string, depth = 0, budget = { left: MAX_VAR_LENGTH }): string => {
      if (depth > 10 || !/var\(/i.test(v)) return v;
      const out = v.replace(VAR_RE, (_m, n: string, fb?: string) => {
        const r = vars.get(n) ?? fb ?? ((invalidVar = true), '');
        if ((budget.left -= r.length) < 0 || !spendVarChars(r.length)) {
          budget.left = -1;
          return '';
        }
        return r;
      });
      return budget.left < 0 ? '' : resolveVar(out, depth + 1, budget);
    };
    /** revert で既定のスタイルまで戻った性質 */
    const reverted = new Set<string>();
    for (const d of decls) {
      if (d.prop.startsWith('--')) continue;
      // 個別の性質 (一括指定でないもの。分けても自分の名前の 1 つだけ) で、もっと強い宣言で値が決まっていれば、この宣言は
      // 読めても読めなくても効かない (Cascade 5 §6: 勝つのは、読める宣言のうち一番強いもの。下の読めない var() の unset も、
      // 決まっていない性質だけに入れる)。置き換えと値の確かめ (valid) を飛ばす: 全部の要素に当たる同じ性質の規則が多いと、
      // 要素ごとに全部の宣言を確かめ直して、規則の数 × 要素の数 の手間がかかった
      if (cascaded.has(d.prop) && !SHORTHANDS.has(d.prop)) continue;
      // attr() も var() と同じく、計算値を決めるときに置き換え、置き換えた後に構文を調べる (CSS Values 5 §7.7.1)。
      // content など、属性の値を文字として自前で読む性質 (ATTR_OWN_PROPS) は置き換えない
      const hasAttr = substitutesAttr(d.prop) && ATTR_FN_RE.test(d.value);
      const hasVar = hasAttr || /var\(/i.test(d.value);
      invalidVar = false;
      const resolvedVar = resolveVar(d.value);
      const resolved = hasAttr && ATTR_FN_RE.test(resolvedVar) ? resolveAttrFunctions(resolvedVar, (n) => el.getAttribute(n), () => (invalidVar = true), !!ah.ahAttrNumber) : resolvedVar;
      const parts = expand(d.prop, resolved, ah);
      const bad = invalidVar || !trimCss(resolved) || !parts.length || (parts.length > 1 ? parts.some(([p, v]) => !valid(p, v, ANY_CTX, ah)) : parts.some(([p, v]) => !valid(p, v, fsCtx(), ah)));
      // var() を含む宣言は、置き換えた結果が読めなくても捨てない: 計算値の時点で無効な宣言として unset にする (Variables 1 §3.1)
      if (bad && hasVar) {
        let won = false;
        for (const [p] of expand(d.prop, 'unset', ah))
          if (!cascaded.has(p) && !(reverted.has(p) && !isUa(d.rank))) {
            cascaded.set(p, 'unset');
            rank.set(p, rank.size);
            noteSvg(p, d);
            won = true;
          }
        if (won && hasAttr) invalidAttr(d.prop, d.value);
        continue;
      }
      // 一括指定は、どれか 1 つでも読めなければ宣言ごと捨てる
      if (parts.length > 1 && bad) continue;
      for (const [p, v] of parts) {
        if (cascaded.has(p) || (reverted.has(p) && !isUa(d.rank)) || !valid(p, v, fsCtx(), ah)) continue;
        // revert: 作成者の出どころなら、既定のスタイル (UA) の宣言まで戻る。既定のスタイルの中の revert は unset (Cascade 5 §7.3)。
        // revert-layer は層を区別しないので revert と同じに扱う
        if (/^revert(-layer)?$/i.test(trimCss(v))) {
          if (isUa(d.rank)) {
            cascaded.set(p, 'unset');
            rank.set(p, rank.size);
          } else reverted.add(p);
          continue;
        }
        cascaded.set(p, v);
        rank.set(p, rank.size);
        noteSvg(p, d);
      }
    }
    // 既定のスタイルの、行内の等幅の要素 (code・kbd・samp・tt) の line-height (Kumiori の本の既定のスタイルの line-height: 1。htmlPrepare.ts の
    // KUMIORI_BOOK_CSS) は、行内の箱の高さを本文の支柱に収めるためのもの。作成者が display でブロック (block・list-item・flex・grid・table など) にした
    // 要素は、自分の行を組むので、親の line-height を受け継ぐ (規則の無いときと同じ。作成者の line-height はそのまま勝つ)
    if (lineHeightUa && /^(code|kbd|samp|tt)$/.test((el.localName ?? el.nodeName).toLowerCase())) {
      const d = trimCss(cascaded.get('display') ?? '').toLowerCase();
      if (d && !/^(inline\b|ruby|contents|none)/.test(d) && !/^(inline|revert|revert-layer|unset|initial|inherit)$/.test(d)) cascaded.set('line-height', 'inherit');
    }
    return { cascaded, rank, ...(svgFrom ? { svgFrom } : {}), ...(sizeFrom ? { sizeFrom } : {}) };
  };

  /**
   * 前の要素の cascadeDecls の結果。宣言の並び (declsFor が同じ並びを返したもの)・変数の表・長さの基準 (親の字の大きさ)・要素の名前が同じで、
   * attr() を含む宣言の無い要素 (同じ規則の当たる兄弟の段落など) には、同じ結果の写しを返す (宣言ごとの置き換えと確かめを、要素ごとにし直さない。
   * 結果は、これらだけで決まる)
   */
  let lastCascade: { decls: DeclaredValue[]; vars: VarTable; key: string; r: ReturnType<typeof cascadeDecls> } | undefined;
  const cascadeDeclsReusing = (decls: DeclaredValue[], vars: VarTable, fsCtx: () => LenCtx, el: Element): ReturnType<typeof cascadeDecls> => {
    const c = fsCtx();
    const key = `${c.fs},${c.rootFs},${c.pct},${(el.localName ?? el.nodeName).toLowerCase()}`;
    const prev = lastCascade;
    let r: ReturnType<typeof cascadeDecls>;
    if (prev && prev.decls === decls && prev.vars === vars && prev.key === key) r = prev.r;
    else {
      r = cascadeDecls(decls, vars, fsCtx, el);
      lastCascade = decls.some((d) => ATTR_FN_RE.test(d.value)) ? undefined : { decls, vars, key, r };
    }
    // 結果の表は、後 (論理→物理・light-dark()) で書き換えるので、写しを返す
    return {
      cascaded: new Map(r.cascaded),
      rank: new Map(r.rank),
      ...(r.svgFrom ? { svgFrom: new Map(r.svgFrom) } : {}),
      ...(r.sizeFrom ? { sizeFrom: new Map(r.sizeFrom) } : {}),
    };
  };

  /** ③ 論理→物理: 論理的な性質を、この要素の書字方向で物理的な性質に写す。同じ辺の物理的な性質と両方あれば、強い (先に決まった) 方 */
  const mapLogical = (cascaded: Map<string, string>, rank: Map<string, number>, parent: Computed | undefined, sizeFrom?: Map<string, SizeOrigin>) => {
    const pick = (p: string) => {
      const v = cascaded.get(p);
      return v === undefined || /^(inherit|initial|unset|revert|revert-layer)$/i.test(v) ? undefined : v.toLowerCase();
    };
    const wmV = pick('writing-mode') ?? parent?.v.get('writing-mode') ?? 'horizontal-tb';
    const dirV = pick('direction') ?? parent?.v.get('direction') ?? 'ltr';
    for (const [p, v] of [...cascaded]) {
      const phys = logicalToPhysical(p, wmV, dirV);
      if (!phys) continue;
      cascaded.delete(p);
      const rp = rank.get(p)!;
      const from = sizeFrom?.get(p);
      sizeFrom?.delete(p);
      if (!cascaded.has(phys) || (rank.get(phys) ?? Infinity) > rp) {
        cascaded.set(phys, v);
        rank.set(phys, rp);
        // 大きさの性質の出どころも写す (縦書きでは inline-size が height、block-size が width: Logical 1 §4.1)
        if (from) sizeFrom!.set(phys, from);
      }
    }
  };

  /**
   * ④ 幅・高さの見積もり: 内容の幅 (cw。子の百分率の基準)・位置の基準の幅 (pcw)・子の高さの基準 (ch) を、
   * 包含ブロックの幅 cbw と自分の計算値から見積もる。text-indent の百分率と、互換モードの表のセルの高さもここで決める
   */
  const estimateBoxSizes = (out: Computed, cbw: number, parent: Computed | undefined, isRoot: boolean, floated: boolean, abs: boolean, rootFs: number, cbwAt?: (w: number) => number) => {
    // 内容の幅 (百分率の基準) の見積もり
    const pxOf = (p: string) => parseFloat(out.v.get(p) ?? '0') || 0;
    const { hb, fromCb } = contentFromCb(out.v, floated, abs);
    out.cw = fromCb(cbw);
    // text-indent の百分率: 基準は自分の内側の幅 (Text 3 §8.1)
    {
      const sp = splitTextIndent(out.v.get('text-indent') ?? '');
      if (sp && /%/.test(sp.len)) {
        const tctx = (pct?: number): LenCtx => ({ fs: out.fs, rootFs, vw, vh, pct });
        const pp = percentParts(sp.len, tctx);
        if (pp) (out.pct ??= {})['text-indent'] = pp;
        const px = lengthPx(sp.len, tctx(out.cw));
        out.v.set('text-indent', [px !== undefined ? fmtPx(px) : '0px', ...sp.kws].join(' '));
      }
    }
    // max-width・min-width (CSS 2.1 §10.4): 幅を上限で抑え、下限まで広げる (下限が勝つ)。
    // 値は box-sizing に従う (border-box なら padding・border を含む)
    {
      const limit = contentLimit(out.v, hb);
      out.cw = limit(out.cw);
      // ほかのページの領域の幅での内容の幅: そのページでの包含ブロックの幅から同じ式で、上限・下限 (max-width・min-width) で抑える。
      // 幅の指定のある箱は、その幅のまま (百分率の幅は、計算値で、置いたページの幅から決めた長さになっている)。上限・下限の効いた auto の幅の
      // 箱は、組むときに、置く場所の幅を上限・下限で抑えた幅になる (読み込み (htmlImport の boxStyle) の estimatedSize。CSS 2.1 §10.4) ので、
      // そのページの幅から同じく抑える
      if (cbwAt) out.cwAt = widthAt(limit, fromCb, cbwAt);
    }
    out.pcw = out.v.get('position') !== 'static' ? out.cw + pxOf('padding-left') + pxOf('padding-right') : (parent?.pcw ?? vw);
    // 互換モードの表のセルの高さ (Quirks Mode Standard §3.13。https://quirks.spec.whatwg.org/ 、2026-11-04 取得)。
    // html・body をページの領域まで広げる §3.6・§3.7 は、計算値の min-height にはしない (body の最後の子の下の余白が body の余白と相殺されて
    // 広げた body の外に出て、ページからあふれることがある)。htmlImport の quirkBodyFill で、body を包むブロックに入れる
    if (quirks) {
      const vPad = pxOf('padding-top') + pxOf('padding-bottom') + pxOf('border-top-width') + pxOf('border-bottom-width');
      const contentBox = out.v.get('box-sizing') !== 'border-box';
      // §3.13: 表のセルの height・min-height・max-height は border-box として使う (計算値を内容の高さに直す)
      if (out.v.get('display') === 'table-cell' && contentBox)
        for (const hp of ['height', 'min-height', 'max-height']) {
          const hv = out.v.get(hp) ?? '';
          if (/px$/.test(hv)) out.v.set(hp, fmtPx(Math.max(0, parseFloat(hv) - vPad)));
        }
    }
    // 子の高さの百分率の基準: 自分の高さが決まっていれば内容の高さ。互換モードでは、高さが auto でも、
    // 絶対配置でなく表のセルでないブロックの箱なら、祖先の基準 (根元の要素は初期包含ブロックの高さ) を引き継ぐ (Quirks Mode §3.5)
    {
      const hv = out.v.get('height') ?? 'auto';
      const disp2 = out.v.get('display') ?? '';
      if (/px$/.test(hv)) {
        const vb = out.v.get('box-sizing') === 'border-box' ? pxOf('padding-top') + pxOf('padding-bottom') + pxOf('border-top-width') + pxOf('border-bottom-width') : 0;
        out.ch = Math.max(0, parseFloat(hv) - vb);
      } else if (quirks && !abs && /^(block|list-item|flow-root|inline-block|table-caption)$/.test(disp2)) out.ch = isRoot ? rootVh() : parent?.ch;
    }
  };

  const compute = (el: Element, parent: Computed | undefined, pseudo?: PseudoName): Computed => {
    const decls = declsFor(el, pseudo, parent);
    const isRoot = !pseudo && el === rootEl;
    const rootFs = cache.get(rootEl)?.fs ?? 16;
    const vars = resolveCustomProps(decls, parent);
    const fsCtx = (): LenCtx => ({ fs: parent?.fs ?? 16, rootFs: isRoot ? 16 : rootFs, vw, vh, pct: parent?.fs ?? 16 });
    const { cascaded, rank, svgFrom, sizeFrom } = cascadeDeclsReusing(decls, vars, fsCtx, el);
    mapLogical(cascaded, rank, parent, sizeFrom);
    // light-dark() (CSS Color 5 §7) は、要素の色の組の側の色にする。宣言が無ければ親の color-scheme を継ぐ
    if ([...cascaded.values()].some((v) => /light-dark\(/i.test(v))) {
      const csv = cascaded.get('color-scheme');
      const scheme = csv === undefined || /^(inherit|unset|revert|revert-layer)$/i.test(trimCss(csv)) ? (parent?.v.get('color-scheme') ?? 'normal') : /^initial$/i.test(trimCss(csv)) ? 'normal' : csv;
      const dark = usedColorScheme(scheme, pageColorScheme()) === 'dark';
      for (const [p, v] of cascaded) if (/light-dark\(/i.test(v)) cascaded.set(p, resolveLightDark(v, dark));
    }
    const out: Computed = { v: new ComputedValues(parent?.v), fs: 16, fsKeyword: true, cw: parent?.cw ?? vw, pcw: parent?.pcw ?? vw, vars, specified: cascaded, ...(svgFrom ? { svgFrom } : {}), ...(sizeFrom ? { sizeFrom } : {}) };
    const pv = (p: string) => parent?.v.get(p);
    const valueOf = (p: string): string => {
      const def = PROPS[p];
      let v = cascaded.get(p);
      const inheritedProp = def?.[0] ?? false;
      if (v !== undefined) {
        const lv = v.toLowerCase();
        if (lv === 'inherit' || ((lv === 'unset' || lv === 'revert' || lv === 'revert-layer') && inheritedProp)) return pv(p) ?? def?.[1] ?? '';
        if (lv === 'initial' || lv === 'unset' || lv === 'revert' || lv === 'revert-layer') return def?.[1] ?? '';
        return v;
      }
      v = inheritedProp && parent ? pv(p) : undefined;
      return v ?? def?.[1] ?? '';
    };

    // 字の大きさ
    const fsRaw = cascaded.get('font-size');
    const pfs = parent?.fs ?? 16;
    let fs = pfs;
    let fsKw = parent?.fsKeyword ?? true;
    if (fsRaw !== undefined && !/^(inherit|unset)$/i.test(fsRaw)) {
      const k = fsRaw.toLowerCase();
      const KW = { __proto__: null, 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 } as unknown as Record<string, number>;
      const wp = opts.fontSizeKeywordsWp;
      if (k === 'initial') ((fs = 16), (fsKw = true));
      else if (wp && WP_FONT_SIZE_KEYWORDS[k] !== undefined) ((fs = WP_FONT_SIZE_KEYWORDS[k]), (fsKw = true));
      else if (KW[k] !== undefined) ((fs = KW[k]), (fsKw = true));
      else if (k === 'smaller') fs = wp ? wpFontSizeStep(pfs, -1) : pfs / 1.2;
      else if (k === 'larger') fs = wp ? wpFontSizeStep(pfs, 1) : pfs * 1.2;
      else {
        // lh は親の行の高さ、rlh は根元の行の高さ (Values 4 §6.1.1。font-size の中では、自身の行の高さはまだ決まらない)
        const px = lengthPx(fsRaw, { fs: pfs, rootFs: isRoot ? 16 : rootFs, vw, vh, pct: pfs, lh: parent?.lh, rootLh: isRoot ? undefined : cache.get(rootEl)?.lh });
        if (px !== undefined) {
          // calc() の負の結果は 0 に切り詰める (CSS Values 4 §10.12。負の数で書いた値は、読めない宣言として捨ててある)
          fs = Math.max(px, 0);
          fsKw = /em|%/.test(k) && fsKw;
        }
      }
    }
    // 書体
    const family = fmtFamily(valueOf('font-family'));
    out.v.set('font-family', family);
    // Chrome の既定 (monospaceSize13): 等幅 (monospace だけの指定) で、字の大きさが既定の大きさから来ていれば 13/16 にする
    const mono = (f?: string) => trimCss(f ?? '').toLowerCase() === 'monospace';
    if (opts.monospaceSize13 && fsKw && mono(family) !== mono(parent?.v.get('font-family') ?? 'serif')) fs = mono(family) ? (fs * 13) / 16 : (fs * 16) / 13;
    out.fs = fs;
    out.fsKeyword = fsKw;
    out.v.set('font-size', fmtPx(fs));
    // lh・rlh の単位の基準: この要素 (と根元) の行の高さ (px)。行の高さが決まってから入れる (line-height の値の中では親の値)
    let ownLh: number | undefined = parent?.lh;
    let rootLh: number | undefined = isRoot ? undefined : cache.get(rootEl)?.lh;
    const ctx = (pct?: number): LenCtx => ({ fs, rootFs: isRoot ? fs : rootFs, vw, vh, pct, lh: ownLh, rootLh });

    // 色 (currentcolor の基準)
    const colorRaw = valueOf('color');
    // color の中の currentcolor は、継承した値 (Color 4 §15.5)
    const pc = parseColorWith(colorRaw, pv('color'));
    let colorVal = pc === 'current' || pc === undefined ? (pv('color') ?? 'rgb(0, 0, 0)') : fmtColor(pc);
    // 互換モード: color の初期値は quirk-inherit。初期値になった table は、文書の body の色を使う (Quirks Mode §3.12)
    if (quirks && !pseudo && (el.localName ?? el.nodeName).toLowerCase() === 'table' && /^(initial|revert|revert-layer)$/i.test(trimCss(cascaded.get('color') ?? ''))) {
      const body = Array.from(rootEl?.children ?? []).find((k) => (k.localName ?? k.nodeName).toLowerCase() === 'body');
      const bc = body ? cache.get(body)?.v.get('color') : undefined;
      if (bc) colorVal = bc;
    }
    out.v.set('color', colorVal);
    // 圏点の色 (Text Decoration 3 §3.2): currentcolor は語のまま受け継ぎ、受け継いだ要素の字の色になる
    // (currentcolor の計算値は currentcolor の語のままで、受け継いだ後に、その要素の color の値に解決する)。
    // 返す値は色 (この要素の字の色) にし、currentcolor であることは別に覚えて子へ渡す
    {
      const ecRaw = cascaded.get('text-emphasis-color');
      const lv = ecRaw === undefined ? undefined : trimCss(ecRaw).toLowerCase();
      let current: boolean;
      let ec = colorVal;
      if (lv === undefined || /^(inherit|unset|revert|revert-layer)$/.test(lv)) {
        current = parent ? parent.emphasisCurrent !== false : true;
        if (!current) ec = pv('text-emphasis-color') ?? colorVal;
      } else {
        const c = lv === 'initial' ? 'current' : parseColor(ecRaw!);
        current = c === 'current' || c === undefined;
        if (!current) ec = fmtColor(c as Exclude<typeof c, 'current' | undefined>);
      }
      out.emphasisCurrent = current;
      out.v.set('text-emphasis-color', ec);
    }

    // 行の高さ (数値は数値のまま継承する)
    const lhRaw = cascaded.get('line-height');
    if (lhRaw === undefined || /^(inherit|unset)$/i.test(lhRaw)) {
      out.lhNumber = parent?.lhNumber;
      out.v.set('line-height', parent?.lhNumber !== undefined ? fmtPx(parent.lhNumber * fs) : (pv('line-height') ?? 'normal'));
    } else if (/^(normal|initial)$/i.test(lhRaw)) out.v.set('line-height', 'normal');
    else if (CSS_NUMBER.test(trimCss(lhRaw))) {
      // 数の書き方は、読めるかの検査 (validUncached) と同じ (+1.5・1e1・.5 も数)
      out.lhNumber = parseFloat(lhRaw);
      out.v.set('line-height', fmtPx(out.lhNumber * fs));
    } else {
      const px = lengthPx(lhRaw, ctx(fs));
      out.v.set('line-height', px !== undefined ? fmtPx(px) : 'normal');
    }
    // 数値の line-height (計算値は数値のまま。CSS 2.1 §10.8.1) を読み手に渡す (脚注の参照番号など、字の大きさの違う擬似要素が受け継ぐとき)
    if (out.lhNumber !== undefined) out.v.set('-kumiori-line-height-number', String(out.lhNumber));
    // normal は字の大きさの 1.2 倍で見積もる
    const lhv = out.v.get('line-height') ?? 'normal';
    ownLh = lhv === 'normal' ? fs * 1.2 : parseFloat(lhv);
    if (isRoot) rootLh = ownLh;
    out.lh = ownLh;

    // 包含ブロックの幅 (百分率の基準)。絶対配置は位置の基準の祖先の padding box、固定配置はページの領域
    const posv = valueOf('position').toLowerCase();
    // 名前付きのページ (page): ページの領域が、そのページの中身の包含ブロック (CSS Paged Media 3 §10.1・§3.3)。
    // page が効くのは、読み込み (htmlImport) がページを切り替える箱だけ (見分け方は pageFlow.ts で、読み込みと同じ): 根元の要素 (html・body の page は、
    // 文書の最初のページの名前) と、切り替えを置ける箱の並び (親の pf) の中の、流れの中のブロック (float・絶対配置・固定配置・行内の箱・
    // 表のセルや flex の項目の中の箱では、ページは切り替わらないので、親のページの幅のまま)。
    // 切り替える箱の包含ブロックの幅は、親の内容の幅を、そのページの領域の幅で見積もり直したもの (cwAt。幅の指定のある祖先、上限・下限の
    // 効いた祖先は、その幅のまま)。名前の無い (@page <名前> の無い) ページは、名前の無いページ (viewport の幅)
    const ppw = parent?.pw ?? vw;
    const isBody = !pseudo && el === bodyEl;
    const flowBox = !pseudo && !isRoot && !isBody && !!parent?.pf && pageSwitchBox(blockLevelDisplay(shortDisplay(trimCss(valueOf('display')).toLowerCase())), posv, trimCss(valueOf('float')).toLowerCase());
    const pgName = isRoot || isBody || flowBox ? ownPageName(cascaded.get('page')) : undefined;
    out.pw = pgName !== undefined ? (opts.pageWidths?.get(pgName) ?? vw) : ppw;
    const cbwAt = isRoot ? sameWidth : isBody || flowBox ? (parent?.cwAt ?? fixedWidth(parent?.cw ?? vw)) : undefined;
    const flowCbw = isRoot ? out.pw : !parent ? vw : out.pw !== ppw && cbwAt ? cbwAt(out.pw) : parent.cw;
    const cbw = posv === 'fixed' ? out.pw : posv === 'absolute' ? (parent?.pcw ?? vw) : flowCbw;
    // 宣言の無いプロパティの近道: 継承するものは親の計算値をそのまま、継承しないものは初期値の計算値 (要素によらないもの) をそのまま使う。
    // 計算値は既に絶対値 (px・rgb()・語) なので、親の値を解釈し直しても同じ値になる。142 のプロパティを要素ごとに解釈し直す手間を省く。
    // その値は計算値の表 (ComputedValues) が親の表・初期値の表から引くので、ここでは決めない (根元の要素は、すべて決める)。
    // 決めるのは、宣言のある性質と、宣言が無くても要素ごとに決まる性質 (ALWAYS_COMPUTED) だけ
    const toCompute: Iterable<string> = !parent || CHECK_FAST ? PROP_NAMES : [...ALWAYS_COMPUTED, ...[...cascaded.keys()].filter((p) => PROPS[p] && !ALWAYS_COMPUTED_SET.has(p))];
    for (const p of toCompute) {
      if (PRESET_PROPS.has(p)) continue;
      const [inh, initial, kind] = PROPS[p];
      let fast: string | undefined;
      if (!cascaded.has(p)) fast = inh ? parent?.v.get(p) : initialComputed(p, kind, initial, colorVal);
      if (fast !== undefined && !CHECK_FAST) {
        out.v.set(p, fast);
        continue;
      }
      const raw = valueOf(p);
      const lv = raw.toLowerCase();
      let val: string;
      switch (kind) {
        case 'color': {
          const c = parseColorWith(raw, colorVal);
          val = c === 'current' || c === undefined ? colorVal : fmtColor(c);
          break;
        }
        case 'len':
        case 'len-auto':
        case 'len-none':
        case 'len-normal': {
          if ((kind === 'len-auto' && lv === 'auto') || (kind === 'len-none' && lv === 'none') || (kind === 'len-normal' && lv === 'normal')) {
            val = p === 'word-spacing' ? '0px' : lv;
            break;
          }
          // 表の列の幅の %: 基準は表の幅 (レイアウトで決まる) なので、% のまま返す (htmlImport が比例の列幅にする)
          if (p === 'width' && /%[\t\n\f\r ]*$/.test(raw) && /^table-column/.test(trimCss(valueOf('display')))) {
            val = trimCss(raw);
            break;
          }
          // 百分率の基準: margin・padding は包含ブロックの inline size (縦書きの包含ブロックでは高さ。ページの領域の高さで見積もる。
          // Writing Modes 3 §7.2)。text-indent は自分の内側の幅 (下で内容の幅が決まってから計算する。Text 3 §8.1)
          if (p === 'text-indent') {
            // hanging・each-line の語は計算値に残す (CSS Text 3 §8.1 の Computed value: plus any specified keywords)
            const sp = splitTextIndent(raw);
            if (sp && sp.kws.length) {
              const px = /%/.test(sp.len) ? undefined : lengthPx(sp.len, ctx(cbw));
              val = [px !== undefined ? fmtPx(px) : sp.len, ...sp.kws].join(' ');
              break;
            }
          }
          // row-gap・column-gap の %: 基準は自分の内容の箱 (包含ブロックではない) で、計算値は % のまま (CSS Box Alignment 3 §8.1)。
          // htmlImport が、flex・grid の容器の幅・高さから求める
          if ((p === 'text-indent' || p === 'row-gap' || p === 'column-gap' || p === 'hyphenate-limit-zone') && /%/.test(raw)) {
            val = trimCss(raw);
            break;
          }
          // 字間・語間の百分率は、字の大きさに対する割合 (CSS Text 4 §8.1・§8.2。https://www.w3.org/TR/2026/WD-css-text-4-20260814/ 、
          // 2026-11-18 取得: 百分率は、使われる字の大きさに対する割合で、計算値は長さと百分率のまま受け継ぐ)。
          // CSS Text 3 は長さだけ)。百分率のまま受け継ぎ、htmlImport が、その要素の字の大きさで長さにする。
          // 前は包含ブロックの幅に対する割合にしていた (10% で 45pt)
          if ((p === 'letter-spacing' || p === 'word-spacing') && /%/.test(raw)) {
            val = /%$/.test(trimCss(raw)) ? trimCss(raw) : absoluteLengths(raw, ctx());
            break;
          }
          // 飾りの線の太さ・下線のずらし (Text Decoration 4 §2.4・§2.8): 百分率は 1em に対する割合。% のまま返し (受け継ぐ先の字の大きさで変わる)、
          // htmlImport が、線を指定した要素の字の大きさで決める。from-font は語のまま
          if (p === 'text-decoration-thickness' || p === 'text-underline-offset') {
            if (lv === 'from-font' || /%/.test(raw)) {
              val = lv;
              break;
            }
          }
          const cbVertical = /^(vertical|tb|sideways)/.test(parent?.v.get('writing-mode') ?? '');
          // 高さの百分率: 包含ブロックの高さが決まっていればその高さ、根元の要素は初期包含ブロック (ページの領域) の高さ (CSS 2.1 §10.5)。
          // 互換モードでは、高さの決まった祖先までさかのぼる (Quirks Mode §3.5。ch の決め方は下)
          const heightBase = isRoot ? rootVh() : parent?.ch;
          const base = /^(height|min-height|max-height)$/.test(p) ? heightBase : /^(top|bottom)$/.test(p) ? undefined : cbVertical && /^(margin|padding)-/.test(p) ? vh : cbw;
          const px = lengthPx(raw, ctx(base));
          if (px !== undefined && PCT_LAYOUT_PROPS.has(p) && /%/.test(raw)) {
            const pp = percentParts(raw, ctx);
            if (pp) (out.pct ??= {})[p] = pp;
          }
          // 内容による大きさの語 (CSS Sizing 3 §3.2 の min-content・max-content・fit-content) は、語のまま。fit-content(<長さ>)
          // (CSS Sizing 4 §3.2) は、引数を長さにして残す (百分率は、長さ・百分率だけの値と同じ基準)
          if (px === undefined && SIZING_PROPS.has(p)) {
            const fc = /^fit-content\([\t\n\f\r ]*([^()]+?)[\t\n\f\r ]*\)$/.exec(lv);
            const arg = fc ? lengthPx(fc[1], ctx(base)) : undefined;
            if (fc) val = arg !== undefined && arg >= 0 ? `fit-content(${fmtPx(arg)})` : initial;
            else val = /^(min-content|max-content|fit-content)$/.test(lv) ? lv : p === 'width' || p === 'min-width' || p === 'max-width' ? raw : initial;
            break;
          }
          // 負が無効な性質の calc() などの負の結果は、0 に切り詰める (CSS Values 4 §10.12。負の数で書いた値は、読めない宣言として捨ててある)
          val = px !== undefined ? fmtPx(px < 0 && NON_NEGATIVE_LENGTH.has(p) ? 0 : px) : p === 'height' || p === 'min-height' || p === 'max-height' ? initial : raw;
          break;
        }
        case 'border-width': {
          // 線の種類が none・hidden なら 0 (Chrome は段間罫の幅は 0 にしない)
          const style = p === 'column-rule-width' ? 'solid' : valueOf(p.replace('-width', '-style'));
          if (/^(none|hidden)$/.test(style)) val = '0px';
          else {
            const kw = opts.borderKeywords ?? { thin: 1, medium: 3, thick: 5 };
            const px = lv === 'thin' ? kw.thin : lv === 'medium' ? kw.medium : lv === 'thick' ? kw.thick : lengthPx(raw, ctx());
            // Chrome は 1px 未満を 1px に切り上げ、それ以上は端数を切り捨てる (noBorderSnap では丸めない)
            // calc() の負の結果は 0 に切り詰める (CSS Values 4 §10.12)
            const w = px === undefined ? kw.medium : Math.max(px, 0);
            val = fmtPx(opts.noBorderSnap ? w : w > 0 && w < 1 ? 1 : Math.floor(w));
          }
          break;
        }
        case 'int-auto':
          // 整数の書き方は、読めるかの検査と同じ (先頭の + も読む)
          val = CSS_INTEGER.test(trimCss(raw)) ? String(parseInt(raw, 10)) : 'auto';
          break;
        default:
          // tab-size の計算値 (CSS Text 3 §4.2): 指定した数か、絶対の長さ (em などは px に直す)
          if (p === 'tab-size') {
            const t = trimCss(raw);
            const px = CSS_NUMBER.test(t) ? undefined : lengthPx(t, ctx());
            val = CSS_NUMBER.test(t) ? String(parseFloat(t)) : px !== undefined && px >= 0 ? fmtPx(px) : '8';
            break;
          }
          // clip の計算値 (CSS 2.1 §11.1.2): 4 つの値が auto か絶対の長さの矩形。コンマ区切りにそろえる
          if (p === 'clip') {
            const parts = clipRectParts(lv);
            val = parts ? `rect(${parts.map((t) => (t === 'auto' ? 'auto' : fmtPx(lengthPx(t, ctx()) ?? 0))).join(', ')})` : 'auto';
            break;
          }
          // border-spacing の計算値は 2 つの絶対長さ (CSS 2.1 §17.6.1)。pt・em なども px に直す (htmlImport は px として読む)
          if (p === 'border-spacing') {
            const xs = trimCss(raw).split(/[\t\n\f\r ]+/).map((v) => lengthPx(v, ctx()));
            if (xs.length >= 1 && xs.length <= 2 && xs.every((x) => x !== undefined && x >= 0)) {
              val = xs.map((x) => fmtPx(x!)).join(' ');
              break;
            }
          }
          // CSS 2.1 §15.6 の bolder・lighter (互換。書体にある、継承した太さより濃い・淡い次の太さ)
          if (p === 'font-weight' && opts.relativeWeight && (lv === 'bolder' || lv === 'lighter')) {
            const w = opts.relativeWeight(valueOf('font-family'), parseInt(parent?.v.get('font-weight') ?? '400', 10), lv);
            if (w !== undefined) {
              val = String(w);
              break;
            }
          }
          val = computeKeyword(p, raw, parent, ctx());
      }
      if (CHECK_FAST && fast !== undefined && fast !== val && !checkSeen.has(`${p}|${fast}|${val}`)) {
        checkSeen.add(`${p}|${fast}|${val}`);
        console.error(`[css fast] ${p}: 近道=${JSON.stringify(fast)} 本来=${JSON.stringify(val)} (${(el.localName ?? el.nodeName).toLowerCase()}${pseudo ? '::' + pseudo : ''})`);
      }
      out.v.set(p, val);
    }
    // 2 値の display (block flow など) は短い書き方に。ブロック化: float・絶対配置・根元の要素
    out.v.set('display', shortDisplay(out.v.get('display')!));
    const disp = out.v.get('display')!;
    const floated = out.v.get('float') !== 'none';
    const abs = /^(absolute|fixed)$/.test(out.v.get('position')!);
    if ((floated || abs || isRoot) && BLOCKIFY[disp] && disp !== 'contents') out.v.set('display', BLOCKIFY[disp]);
    // 絶対配置の箱のブロック化する前の display (static position の仮の箱の種類。CSS 2.1 §10.3.7・§10.6.4: 行内の箱なら行の中、ブロックの箱なら
    // 行の後ろ)。読み込みが読む内部の値
    if (abs) out.v.set('-kumiori-original-display', disp);
    if (abs) out.v.set('float', 'none');
    // 絶対配置の箱の height の百分率: 基準は包含ブロック (位置の基準の祖先) の padding の箱の高さで、その高さが中身で決まるときも決まる
    // (CSS 2.1 §10.5)。組版で決めるので、百分率そのものも渡す (上で親の高さから見積もった値は、中の箱の百分率の基準に使う)
    if (abs && /^\+?[\d.]+%$/.test(trimCss(valueOf('height')))) out.v.set('-kumiori-height-percent', trimCss(valueOf('height')));
    estimateBoxSizes(out, cbw, parent, isRoot, floated, abs, rootFs, cbwAt);
    // 子が切り替えを置ける箱の並びか: body (flex・grid でなければ) と、切り替えを置く箱のうちのふつうのブロック (読み込みの pageFlowEls と同じ)
    if (isBody) out.pf = bodyPageSwitchHolder(out.v.get('display')!);
    else if (flowBox) out.pf = pageSwitchHolder(out.v.get('display')!, out.v.get('column-count') ?? '', out.v.get('column-width') ?? '', el.localName ?? '');
    // 一括指定の値 (htmlImport が読むもの)
    out.v.set('text-decoration', out.v.get('text-decoration-line')!);
    // font-variant は個別の性質から (ligatures が none で、ほかが normal なら none)
    const fv = ['font-variant-ligatures', 'font-variant-caps', 'font-variant-numeric', 'font-variant-east-asian', 'font-variant-position'].map((p) => out.v.get(p)!);
    out.v.set('font-variant', fv[0] === 'none' && fv.slice(1).every((x) => x === 'normal') ? 'none' : fv.filter((x) => x !== 'normal' && x !== 'none').join(' ') || 'normal');
    {
      // 層ごと (コンマ区切り) に、x と y を組にする
      const bx = splitTop(out.v.get('background-position-x')!, ',');
      const by = splitTop(out.v.get('background-position-y')!, ',');
      out.v.set('background-position', bx.length <= 1 && by.length <= 1 ? `${out.v.get('background-position-x')} ${out.v.get('background-position-y')}` : Array.from({ length: Math.max(bx.length, by.length) }, (_, k) => `${bx[k % bx.length]} ${by[k % by.length]}`).join(', '));
    }
    if (pseudo && !cascaded.has('content')) out.v.set('content', 'none');
    out.v.done();
    return out;
  };

  /** 計算する (attr() の通知を集める) */
  const computeNoting = (el: Element, parent: Computed | undefined, pseudo?: PseudoName): { c: Computed; ev: Array<[string, string]> } => {
    const ev: Array<[string, string]> = [];
    const prevSink = evSink;
    evSink = ev;
    try {
      return { c: compute(el, parent, pseudo), ev };
    } finally {
      evSink = prevSink;
    }
  };
  /** 確かめ (reuse.verify): 再利用した計算値を、計算し直したものと比べる */
  const verifyReused = (el: Element, parent: Computed | undefined, used: Computed, pseudo?: PseudoName) => {
    quiet = true;
    let fresh: Computed;
    try {
      fresh = computeNoting(el, parent, pseudo).c;
    } finally {
      quiet = false;
    }
    if (!sameComputed(fresh, used, true)) throw new Error(`カスケードの再利用の結果が、計算し直したものと違います: <${(el.localName ?? el.nodeName).toLowerCase()}>${pseudo ? `::${pseudo}` : ''}`);
  };
  const get = (el: Element): Computed => {
    const hit = cache.get(el);
    if (hit) return hit;
    const p = el.parentNode && el.parentNode.nodeType === 1 ? get(el.parentNode as Element) : undefined;
    const seed = !mutated ? seeds?.get(el) : undefined;
    let c: Computed;
    let ev: Array<[string, string]>;
    if (seed?.clean && seed.e.c && p === seed.parentC) {
      // 汚れていない要素で、親の計算値も前の文書と同じ: 前の計算値をそのまま使い、計算したときの通知を出し直す
      c = seed.e.c;
      ev = seed.e.ev ?? [];
      for (const [pp, v] of ev) invalidAttr(pp, v);
      if (reuse?.stats) reuse.stats.reused++;
      if (reuse?.verify) verifyReused(el, p, c);
    } else {
      ({ c, ev } = computeNoting(el, p));
      if (reuse?.stats) reuse.stats.computed++;
      // 計算し直した値が前と同じなら、前の計算値 (同じオブジェクト) を使う (子が、前の計算値を使えるように)
      if (seed?.e.c && sameComputed(c, seed.e.c, p === seed.parentC)) {
        c = seed.e.c;
        if (reuse?.stats) reuse.stats.reused++;
      }
    }
    cache.set(el, c);
    if (shaped && !mutated) {
      const k = keep(el);
      k.c = c;
      if (ev.length) k.ev = ev;
    }
    return c;
  };
  const getPseudo = (el: Element, which: PseudoName): Computed => {
    const m = pseudoCache.get(el) ?? {};
    let c = m[which];
    if (c === undefined) {
      const base = get(el);
      const seed = cleanSeed(el);
      const old = seed && seed.e.c === base ? seed.e.pseudo?.[which] : undefined;
      let ev: Array<[string, string]>;
      if (old) {
        c = old;
        ev = seed!.e.pev?.[which] ?? [];
        for (const [pp, v] of ev) invalidAttr(pp, v);
        if (reuse?.verify) verifyReused(el, base, c, which);
      } else ({ c, ev } = computeNoting(el, base, which));
      m[which] = c;
      pseudoCache.set(el, m);
      if (shaped && !mutated) {
        const k = keep(el);
        (k.pseudo ??= {})[which] = c;
        if (ev.length) (k.pev ??= {})[which] = ev;
      }
    }
    return c;
  };
  const view = viewOf;
  // 当たる規則の無い ::before / ::after は content: none。読み込みはまず content を見るので、ほかの性質は読まれたときに計算する
  const NO_CONTENT = { getPropertyValue: (name: string) => (name === 'content' ? 'none' : '') };
  const pseudoView = (el: Element, which: PseudoName) => {
    if (pseudoCache.get(el)?.[which] === undefined && !hasRules(el, which)) {
      return { getPropertyValue: (name: string) => (name === 'content' ? NO_CONTENT.getPropertyValue(name) : view(getPseudo(el, which)).getPropertyValue(name)) };
    }
    return view(getPseudo(el, which));
  };

  /**
   * SVG の表示の性質の計算値 (要素ごと。継承は HTML の要素も通る) と、文書のスタイルシートで決まった性質 (own)。
   * own に入れるのは、作成者のスタイルシートの規則が勝った性質と、style 属性の var() を含む宣言が勝った性質
   * (表示の属性と、var() の無い style 属性は、単独の SVG でも同じに読めるので、書き足さない)。
   * 表示の属性・style 属性でも、Color 4・5 の色の関数 (SVG の読み込みは読まない) を使った値は、sRGB にした計算値を書き足す
   */
  const svgCache = new Map<Element, { v: Map<string, string>; own: string[] }>();
  const SVG_UNREADABLE = /\b(hwb|lab|lch|oklab|oklch|color|color-mix)\(/i;
  const fromSheet = (d: DeclaredValue | undefined) => !!d && (((d.rank === 1 || d.rank === 3) && d.spec >= 0) || ((d.rank === 2 || d.rank === 4) && /var\(/i.test(d.value)) || (d.rank >= 1 && d.rank <= 4 && SVG_UNREADABLE.test(d.value)));
  const svgOf = (el: Element): SvgComputed => {
    const hit = svgCache.get(el);
    if (hit) return hit;
    const parent = el.parentNode && el.parentNode.nodeType === 1 ? svgOf(el.parentNode as Element) : undefined;
    const c = get(el);
    const seed = cleanSeed(el);
    if (seed?.e.svg && seed.e.c === c && parent === seed.parentSvg) {
      svgCache.set(el, seed.e.svg);
      if (!mutated) keep(el).svg = seed.e.svg;
      return seed.e.svg;
    }
    const ctx: LenCtx = { fs: c.fs, rootFs: cache.get(rootEl)?.fs ?? 16, vw, vh };
    const v = new Map<string, string>();
    const own: string[] = [];
    for (const p of SVG_STYLE_PROP_NAMES) {
      const [inh, initial] = SVG_STYLE_PROPS[p];
      const raw = c.specified.get(p);
      const lv = raw === undefined ? undefined : trimCss(raw).toLowerCase();
      const inherited = () => parent?.v.get(p) ?? initial;
      let val: string | undefined;
      if (lv === undefined) val = inh ? inherited() : initial;
      else if (lv === 'inherit') val = inherited();
      else if (lv === 'initial') val = initial;
      else if (lv === 'unset' || lv === 'revert' || lv === 'revert-layer') val = inh ? inherited() : initial;
      else val = svgStyleValue(p, raw!, ctx, c.v.get('color')) ?? (inh ? inherited() : initial);
      v.set(p, val);
      if (fromSheet(c.svgFrom?.get(p))) own.push(p);
    }
    const out = { v, own };
    svgCache.set(el, out);
    if (shaped && !mutated) keep(el).svg = out;
    return out;
  };
  /** opacity の計算値 (数か百分率) → 数 ([0, 1] に丸める。Color 4 §4.2) */
  const opacityNumber = (t: string) => {
    const n = parseFloat(t) / (/%[\t\n\f\r ]*$/.test(t) ? 100 : 1);
    return String(+Math.min(1, Math.max(0, Number.isFinite(n) ? n : 1)).toFixed(4));
  };
  const svgStyle = (el: Element, isRoot: boolean): Array<[string, string]> => {
    const s = svgOf(el);
    const c = get(el);
    const out: Array<[string, string]> = s.own.map((p) => [p, svgStyleText(p, s.v.get(p)!)]);
    if (isRoot) {
      // <svg> の外の要素から継承した値 (<svg> に宣言・属性が無く、初期値でないもの)。単独の SVG には外が無いので、根元に書く
      for (const p of SVG_STYLE_PROP_NAMES) if (SVG_STYLE_PROPS[p][0] && !c.svgFrom?.has(p) && s.v.get(p) !== SVG_STYLE_PROPS[p][1]) out.push([p, svgStyleText(p, s.v.get(p)!)]);
      out.sort((a, b) => SVG_STYLE_PROP_NAMES.indexOf(a[0]) - SVG_STYLE_PROP_NAMES.indexOf(b[0]));
    }
    // color (currentcolor の基準。Color 4 §15.5): 根元では継承した値も書く (初期値の黒は書かない)
    const cf = c.svgFrom?.get('color');
    const color = c.v.get('color') ?? 'rgb(0, 0, 0)';
    if (fromSheet(cf) || (isRoot && !cf && color !== 'rgb(0, 0, 0)')) out.push(['color', color]);
    if (fromSheet(c.svgFrom?.get('opacity'))) out.push(['opacity', opacityNumber(c.v.get('opacity') ?? '1')]);
    // 色の組 (CSS Color Adjust 1 §2.2): 外の要素の色の組が dark だけなら、根元に書く (SVG の中の light-dark() を、外の色の組で選ぶ。CSS Color 5 §7)
    if (isRoot && usedColorScheme(c.v.get('color-scheme') ?? 'normal', pageColorScheme()) === 'dark') out.push(['color-scheme', 'dark']);
    return out;
  };

  let selIndex: ((text: string) => Element[]) | undefined;
  return {
    snapshot: () => {
      if (!shaped) return undefined;
      const { shape, els } = shaped;
      const entries: Array<StyleEntry | undefined> = new Array(shape.n);
      // 形は書き換えの前の DOM のもので、結果も書き換えの前に決めたものだけ (kept) なので、書き換えた後の DOM は見ない
      for (let i = 0; i < shape.n; i++) entries[i] = kept.get(els[i]);
      return { key: reuseKey, shape, entries };
    },
    domMutated: () => {
      mutated = true;
    },
    svgStyle,
    style: (el, pseudo) => (pseudo ? pseudoView(el, pseudo.slice(2) as PseudoName) : view(get(el))),
    hasPseudo: (el, pseudo) => hasRules(el, pseudo.slice(2)),
    isAuto: (el, prop) => {
      const v = get(el).specified.get(prop);
      return v === undefined || /^(auto|initial|unset|inherit)$/i.test(trimCss(v));
    },
    isPercent: (el, prop) => /%/.test(get(el).specified.get(prop) ?? ''),
    percentOf: (el, prop) => get(el).pct?.[prop],
    sizeOrigin: (el, prop) => get(el).sizeFrom?.get(prop),
    // 要素の索引は最初に選ぶときに作る (collectPaged が規則ごとに呼ぶ。全要素の照合を規則の数だけ繰り返さない)
    select: (selector, ns) => (selIndex ??= selectorIndex(doc))(selector, ns),
    contentWidth: (el) => get(el).cw,
  };
}

const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|math|emoji|fangsong)$/i;

/** 書体の並び: 名前は二重引用符で囲む (総称と、空白を含まない名前はそのまま。Chrome と同じ) */
function fmtFamily(v: string): string {
  return splitTop(v, ',')
    .map((n) => {
      const name = trimCss(n).replace(/^["']|["']$/g, '').replace(/[\t\n\f\r ]+/g, ' ');
      return GENERIC.test(name) || /^[-_a-zA-Z][-\w]*$/.test(name) ? name : `"${name}"`;
    })
    .join(', ');
}

const BORDER_STYLE = 'none hidden dotted dashed solid double groove ridge inset outset';
/** 語で指定する性質の、ブラウザ (Chrome) が読める語 (ほかの語を含む宣言は捨てる。float: footnote などは自前の読み取り (htmlPaged) で扱う) */
const KEYWORDS: Record<string, Set<string>> = Object.fromEntries(
  Object.entries({
    float: 'none left right inline-start inline-end',
    clear: 'none left right both inline-start inline-end',
    position: 'static relative absolute fixed sticky',
    'marker-side': 'match-self match-parent',
    display:
      'none contents block inline run-in inline-block flow-root flow list-item table inline-table table-row-group table-header-group table-footer-group table-row table-cell table-column-group table-column table-caption flex inline-flex grid inline-grid ruby ruby-text math',
    'border-top-style': BORDER_STYLE,
    'border-right-style': BORDER_STYLE,
    'border-bottom-style': BORDER_STYLE,
    'border-left-style': BORDER_STYLE,
    'column-rule-style': BORDER_STYLE,
    // auto | <outline-line-style> (CSS UI 4 §3.3: hidden は無い)
    'outline-style': 'auto none dotted dashed solid double groove ridge inset outset',
    direction: 'ltr rtl',
    hyphens: 'none manual auto',
    'hyphenate-limit-last': 'none always column page spread',
    'text-align': 'start end left right center justify justify-all match-parent -webkit-center -webkit-left -webkit-right -internal-center',
    'text-align-last': 'auto start end left right center justify match-parent',
    'text-justify': 'auto none inter-word inter-character distribute',
    // image-rendering (CSS Images 3 §5.2)
    'image-rendering': 'auto smooth high-quality pixelated crisp-edges',
    // text-decoration-skip-ink (Text Decoration 4 §2.10.4)
    'text-decoration-skip-ink': 'auto none all',
    'white-space': 'normal pre nowrap pre-wrap pre-line break-spaces',
    'text-wrap-mode': 'wrap nowrap',
    'text-wrap-style': 'auto balance stable pretty avoid-short-last-line',
    'list-style-position': 'inside outside',
    'box-sizing': 'content-box border-box',
    'box-decoration-break': 'slice clone',
    visibility: 'visible hidden collapse',
    'content-visibility': 'visible auto hidden',
    'border-collapse': 'collapse separate',
    'table-layout': 'auto fixed',
    'empty-cells': 'show hide',
    'column-span': 'none all',
    // column-fill: auto | balance | balance-all (CSS Multicol 1 §7.1)。balance-all は、ページをまたぐ段組の全部の断片を揃える値で、
    // Kumiori は balance と同じに組む (最後の断片だけでなく、どの断片も揃える組み方は無い)
    'column-fill': 'auto balance balance-all',
    'writing-mode': 'horizontal-tb vertical-rl vertical-lr sideways-rl sideways-lr lr lr-tb rl rl-tb tb tb-rl',
    'text-transform': 'none capitalize uppercase lowercase full-width full-size-kana math-auto',
    // 以下は、値の検査が無かった性質 (読めない値でも受け付けていた)。語は、それぞれの仕様の値の定義のとおり
    // caption-side (CSS 2.1 §17.4.1 の top・bottom、Logical 1 §2.1 の inline-start・inline-end)
    'caption-side': 'top bottom inline-start inline-end',
    // flex-direction・flex-wrap (Flexbox 1 §5.1・§5.2)
    'flex-direction': 'row row-reverse column column-reverse',
    'flex-wrap': 'nowrap wrap wrap-reverse',
    // font-kerning・font-variant-caps・font-variant-position (Fonts 4 §6.3・§6.5・§6.6)
    'font-kerning': 'auto normal none',
    // font-synthesis-* (Fonts 4 §2.8.1〜§2.8.4)
    'font-synthesis-weight': 'auto none',
    'font-synthesis-style': 'auto none oblique-only',
    'font-synthesis-small-caps': 'auto none',
    'font-synthesis-position': 'auto none',
    'font-variant-caps': 'normal small-caps all-small-caps petite-caps all-petite-caps unicase titling-caps',
    'font-variant-position': 'normal sub super',
    // line-break・overflow-wrap・word-break (Text 3 §5.3・§5.5・§5.2。word-break の manual・auto-phrase は Text 4 §6.1)
    'line-break': 'auto loose normal strict anywhere',
    'overflow-wrap': 'normal break-word anywhere',
    'word-break': 'normal keep-all break-all break-word manual auto-phrase',
    // overflow-x・overflow-y (Overflow 3 §3.1。overlay は auto の古い別名で、処理系は受け付けなければならない)
    'overflow-x': 'visible hidden clip scroll auto overlay',
    'overflow-y': 'visible hidden clip scroll auto overlay',
    // text-orientation (Writing Modes 4 §5.1。sideways-right は sideways の古い別名で、受け付けるなら計算値は sideways)
    'text-orientation': 'mixed upright sideways sideways-right',
    // unicode-bidi (Writing Modes 4 §2.2)
    'unicode-bidi': 'normal embed isolate bidi-override isolate-override plaintext',
  }).map(([k, v]) => [k, new Set(v.split(' '))]),
);

/**
 * initial-letter の値 (CSS Inline 3 §7.3) を、字の大きさ (行の数) と沈める行の数にする。normal・読めない値は undefined。
 * 沈める行の数を省くと drop (大きさを切り捨てた整数)、raise は 1
 */
export function parseInitialLetter(v: string): { size: number; sink: number } | undefined {
  const w = trimCss(v).toLowerCase().split(/[\t\n\f\r ]+/);
  if (w.length < 1 || w.length > 2) return undefined;
  const num = (x: string) => (/^\+?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?$/.test(x) ? parseFloat(x) : undefined);
  const kw = w.find((x) => x === 'drop' || x === 'raise');
  const nums = w.filter((x) => x !== kw);
  if (kw ? nums.length !== 1 : nums.length < 1) return undefined;
  const size = num(nums[0]);
  if (size === undefined || !(size >= 1)) return undefined;
  if (kw) return { size, sink: kw === 'raise' ? 1 : Math.floor(size) };
  if (nums.length === 1) return { size, sink: Math.floor(size) };
  const sink = num(nums[1]);
  if (sink === undefined || !Number.isInteger(sink) || sink < 1) return undefined;
  return { size, sink };
}

/** 箱の大きさの性質 (内容による大きさの語を取る。CSS Sizing 3 §3.1) */
const SIZING_PROPS = new Set(['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height']);
/** 大きさの性質の論理の名前 (Logical 1 §4.1)。出どころ (StyleSource.sizeOrigin) を、写した物理の名前に移す */
const LOGICAL_SIZING = /^(min-|max-)?(inline|block)-size$/;
/**
 * 長さの値が負なら無効な性質 (物理的な名前。論理的な名前は、写した物理的な名前で引く): padding (CSS 2.1 §8.4)、width・height と
 * min-*・max-* (§10.2・§10.4・§10.5・§10.7)、column-width (Multicol 1 §3.1)、column-gap・row-gap (Box Alignment 3 §8.1)、flex-basis
 * (Flexbox 1 §7.2.3: width と同じ値)、罫線の太さ (Backgrounds 3 §3.3 の <line-width>)・段間罫の太さ (Multicol 1 §4.2)、font-size (Fonts 4 §2.4)。
 * 負の長さの宣言は捨てて、カスケードの前の値 (UA の既定など) を使う。calc() などの数学の関数は、結果が負でも有効で、計算値で 0 に切り詰める
 * (CSS Values 4 §10.12)。負が有効な性質 (margin・text-indent・letter-spacing・word-spacing・top などの位置・vertical-align・outline-offset) は含めない
 */
/**
 * 組むときに、実際の包含ブロックの幅で百分率を解き直す性質 (Computed.pct)。flex-basis は、flex の項目の主軸の大きさ (htmlImport の
 * LTableColumn.percentWidth。基準は flex の容器の内容の幅)。left・right は、基準がページの領域の絶対配置・固定配置の箱
 * (LBlockContainer.pageArea) だけが読む (置くページの領域の幅で解く)
 */
const PCT_LAYOUT_PROPS = new Set(['width', 'flex-basis', 'min-width', 'max-width', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'left', 'right']);

/**
 * 百分率を含む長さ (10%・calc(50% + 2px) など) を、割合 (基準 1px あたりの px) と長さの部分 (px) に分ける。基準を 0・100・1000 として
 * 解き、線形でない式 (min()・max()・clamp() で基準により項が変わるもの) は分けない (undefined。見積もりのまま)
 */
function percentParts(v: string, ctx: (pct?: number) => LenCtx): { f: number; px: number } | undefined {
  const a = lengthPx(v, ctx(0));
  const b = lengthPx(v, ctx(100));
  const c = lengthPx(v, ctx(1000));
  if (a === undefined || b === undefined || c === undefined) return undefined;
  const f = (b - a) / 100;
  if (Math.abs(a + f * 1000 - c) > 1e-6 * Math.max(1, Math.abs(c))) return undefined;
  return { f, px: a };
}

const NON_NEGATIVE_LENGTH = new Set([
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  ...SIZING_PROPS,
  'column-width', 'column-gap', 'row-gap', 'flex-basis',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'column-rule-width',
  'font-size',
]);
/**
 * 長さ (か百分率) の値が、負の数で書いたもの (数学の関数は含まない。その結果は計算値で切り詰める)。範囲の検査は数の値で見るので、
 * -0・-0px・-0% は 0 で、負ではない (CSS Values 4 §4.1・§5: 範囲は値に対するもので、符号の字に対するものではない)
 */
const negativeLiteral = (v: string) => {
  const m = /^[\t\n\f\r ]*(-(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)/i.exec(v);
  return !!m && parseFloat(m[1]) < 0 && !HAS_MATH_FUNCTION.test(v);
};

/** 値が読めるかを調べるための、仮の長さの基準 */
const ANY_CTX: LenCtx = { fs: 16, rootFs: 16, vw: 800, vh: 800, pct: 100 };

/** 1 語だけを取るキーワードの性質 */
const SINGLE_KEYWORD = new Set([
  'float', 'clear', 'position', 'visibility', 'box-sizing', 'box-decoration-break', 'table-layout', 'border-collapse', 'caption-side', 'empty-cells', 'list-style-position', 'direction', 'overflow-x', 'overflow-y', 'white-space', 'text-wrap-mode', 'text-wrap-style', 'word-break', 'overflow-wrap', 'hyphens', 'hyphenate-limit-last',
  'text-align', 'text-align-last', 'text-justify', 'image-rendering', 'text-decoration-skip-ink', 'writing-mode', 'column-span', 'column-fill', 'content-visibility', 'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style', 'column-rule-style', 'outline-style',
  'flex-direction', 'flex-wrap', 'font-kerning', 'font-variant-caps', 'font-variant-position', 'line-break', 'text-orientation', 'unicode-bidi',
]);

/**
 * || でつないだ組の値 (CSS Values 4 §2.3: どれか 1 つ以上を、順不同で、組ごとに 1 つまで)。語のすべてがどれかの組に当たり、同じ組の語が
 * 2 つ無ければ真
 */
function oneOfEachGroup(words: string[], groups: RegExp[]): boolean {
  const used = new Set<number>();
  for (const w of words) {
    const k = groups.findIndex((g, i) => !used.has(i) && g.test(w));
    if (k < 0) return false;
    used.add(k);
  }
  return words.length > 0;
}
/** 数の式 (calc() など) を含む値か。中身は調べずに、読めるものとする */
const HAS_MATH_FUNCTION = /\b(calc|min|max|clamp|round|mod|rem|abs|sign)\(/i;

/** color-scheme の値 (normal | [ light | dark | <custom-ident> ]+ && only?。CSS Color Adjust 1 §2.2) か */
/**
 * font-size-adjust の値 (Fonts 5 §3.4: none | [ ex-height | cap-height | ch-width | ic-width | ic-height ]? [ from-font | <number [0,∞]> ])。
 * none は null、読めない値は undefined。比の種類を省けば ex-height
 */
export function parseFontSizeAdjust(v: string): FontSizeAdjust | null | undefined {
  const ws = trimCss(v).toLowerCase().split(/[\t\n\f\r ]+/).filter(Boolean);
  if (ws.length === 1 && ws[0] === 'none') return null;
  if (!ws.length || ws.length > 2) return undefined;
  const metric = ws.length === 2 ? ws[0] : 'ex-height';
  if (!/^(ex-height|cap-height|ch-width|ic-width|ic-height)$/.test(metric)) return undefined;
  const last = ws[ws.length - 1];
  if (last === 'from-font') return { metric: metric as FontSizeAdjust['metric'], value: 'from-font' };
  if (!/^\+?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?$/.test(last)) return undefined;
  const n = parseFloat(last);
  return Number.isFinite(n) ? { metric: metric as FontSizeAdjust['metric'], value: n } : undefined;
}

/** font-variant-alternates の値 (normal でないもの。Fonts 4 §6.8): 関数と historical-forms を、種類ごとに 1 つまで */
function validAlternates(v: string): boolean {
  const ID = String.raw`-?[_a-z\u0080-\uffff][-\w\u0080-\uffff]*`;
  const one = new RegExp(String.raw`^\([\t\n\f\r ]*${ID}[\t\n\f\r ]*\)$`, 'i');
  const list = new RegExp(String.raw`^\([\t\n\f\r ]*${ID}([\t\n\f\r ]*,[\t\n\f\r ]*${ID})*[\t\n\f\r ]*\)$`, 'i');
  const seen = new Set<string>();
  for (const w of splitWords(v)) {
    const m = /^([a-z-]+)(\(.*\))?$/is.exec(w);
    if (!m) return false;
    const name = m[1].toLowerCase();
    if (seen.has(name)) return false;
    seen.add(name);
    if (name === 'historical-forms') {
      if (m[2]) return false;
    } else if (name === 'styleset' || name === 'character-variant') {
      if (!m[2] || !list.test(m[2])) return false;
    } else if (/^(stylistic|swash|ornaments|annotation)$/.test(name)) {
      if (!m[2] || !one.test(m[2])) return false;
    } else return false;
  }
  return seen.size > 0;
}

/** text-shadow の 1 つの影: 色 (0 か 1 つ) と、長さ 2〜3 つ (横・縦・ぼかし。ぼかしは負でない)。色は長さの前か後ろ (長さの間には書けない) */
function validTextShadow(t: string, ctx: LenCtx): boolean {
  const ws = splitWords(t);
  if (!ws.length) return false;
  const isLen = (w: string) => HAS_MATH_FUNCTION.test(w) || lengthPx(w, ctx) !== undefined || /^[+-]?0$/.test(w);
  const lens = ws.map(isLen);
  const first = lens.indexOf(true);
  const last = lens.lastIndexOf(true);
  if (first < 0 || lens.slice(first, last + 1).some((x: boolean) => !x)) return false;
  const n = last - first + 1;
  if (n < 2 || n > 3) return false;
  const rest = [...ws.slice(0, first), ...ws.slice(last + 1)];
  if (rest.length > 1 || (rest.length === 1 && (first > 0) === (last < ws.length - 1))) return false;
  if (rest.length === 1 && parseColor(rest[0]) === undefined) return false;
  if (n === 3 && negativeLiteral(ws[last])) return false;
  return true;
}

function validColorScheme(v: string): boolean {
  const ws = trimCss(v).toLowerCase().split(/[\t\n\f\r ]+/).filter(Boolean);
  if (ws.length === 1 && ws[0] === 'normal') return true;
  const only = ws.filter((w) => w === 'only').length;
  const names = ws.filter((w) => w !== 'only');
  // only は先頭か末尾に 1 つだけ (&& は順不同。[...]+ の語の間には入らない)。<custom-ident> に normal・only は使えない。大域のキーワードは別に読む
  if (only > 1 || (only === 1 && ws[0] !== 'only' && ws[ws.length - 1] !== 'only')) return false;
  return names.length > 0 && names.every((w) => /^-?[_a-z][-\w]*$/.test(w) && w !== 'normal' && !/^(initial|inherit|unset|default|revert|revert-layer)$/.test(w));
}

/**
 * 要素の色の組 (CSS Color Adjust 1 §2.3 の used color scheme)。Kumiori は印刷の組版なので、利用者の好みは light (上書きではない好み) とする:
 *  - 対応の並びが無い (normal で、ページも normal) か、light も dark も無ければ、既定の light
 *  - 並びに light があれば light (好みが並びにある)
 *  - そうでなければ (dark だけ。only の有無によらず) 並びの最初の、対応する色の組 (dark)
 * element は要素の color-scheme の計算値、page はページの色の組 (<meta name="color-scheme">。要素が normal のとき使う)
 */
export function usedColorScheme(element: string, page: string): 'light' | 'dark' {
  const v = trimCss(trimCss(element).toLowerCase() === 'normal' ? page : element).toLowerCase();
  const ws = v.split(/[\t\n\f\r ]+/);
  if (ws.includes('light')) return 'light';
  return ws.includes('dark') ? 'dark' : 'light';
}

/**
 * 値の検査が無かった性質の、値の文法。どれも、それぞれの仕様の値の定義のとおり。この関数が扱わない性質は undefined
 * (lv は小文字にした値、ws はその語)
 */
/** 数か百分率 (CSS Values 4 §5.4・§5.5) */
const CSS_NUMBER_OR_PCT = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?%?$/;
/** <angle> (CSS Values 4 §7.1。0 は単位を省いてよい)。数学の関数も受け付ける */
const isCssAngle = (t: string) => /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?(deg|grad|rad|turn)$/.test(t) || /^[+-]?0+(\.0*)?$/.test(t) || HAS_MATH_FUNCTION.test(t);
/** <image> (CSS Images 3 §2.1・Images 4 §2.2): url()・グラデーション・image-set() など。小文字にした値 */
const isCssImage = (t: string) => /^(url|image-set|-webkit-image-set|image|cross-fade|element|(repeating-)?(linear|radial|conic)-gradient|-webkit-(repeating-)?(linear|radial)-gradient)\([^]*\)$/.test(trimCss(t));
/**
 * <position> (CSS Values 4 §9.1。小文字にした語の並び)。four: 端の語と距離の組の 3〜4 語の書き方 (object-position などの <position>) も読む。
 * 1 語 (語か <length-percentage>)、2 語 (横と縦。どちらも語なら順は問わない)、3〜4 語 (端の語の後ろに距離。center には距離を付けない)
 */
function isCssPosition(ws: string[], lenPct: (t: string, nonNegative: boolean) => boolean, four: boolean): boolean {
  const H = /^(left|right)$/;
  const V = /^(top|bottom)$/;
  const kw = (t: string) => /^(left|right|top|bottom|center)$/.test(t);
  if (ws.length === 1) return kw(ws[0]) || lenPct(ws[0], false);
  if (ws.length === 2) {
    const [a, b] = ws;
    if (kw(a) && kw(b)) return !((H.test(a) && H.test(b)) || (V.test(a) && V.test(b)));
    return (H.test(a) || a === 'center' || lenPct(a, false)) && (V.test(b) || b === 'center' || lenPct(b, false));
  }
  if (!four || ws.length > 4) return false;
  // 端の語と距離の組に分ける (語の後ろの距離は省ける。center には付けない)
  const groups: Array<[string, string | undefined]> = [];
  for (let k = 0; k < ws.length; k++) {
    if (!kw(ws[k])) return false;
    const off = k + 1 < ws.length && !kw(ws[k + 1]) ? ws[++k] : undefined;
    if (off !== undefined && (ws[k - 1] === 'center' || !lenPct(off, false))) return false;
    groups.push([off !== undefined ? ws[k - 1] : ws[k], off]);
  }
  if (groups.length !== 2) return false;
  const [[a], [b]] = groups;
  return !((H.test(a) && H.test(b)) || (V.test(a) && V.test(b)));
}
/** <shadow> (Backgrounds 3 §7.1) の語の並び。inset: inset を受け付けるか (text-shadow は受け付けない) */
function isCssShadow(ws: string[], lenPct: (t: string, nonNegative: boolean) => boolean, inset: boolean): boolean {
  let insets = 0;
  let colors = 0;
  const lens: number[] = [];
  for (let k = 0; k < ws.length; k++) {
    const t = ws[k];
    if (t === 'inset') {
      if (!inset || ++insets > 1) return false;
    } else if (!/%/.test(t) && lenPct(t, false)) {
      // 長さは続けて書く (間に色や inset を挟まない)
      if (lens.length && lens[lens.length - 1] !== k - 1) return false;
      lens.push(k);
    } else if (parseColor(t) !== undefined || /^(device-cmyk|light-dark|color-mix|color)\(/.test(t)) {
      if (++colors > 1) return false;
    } else return false;
  }
  if (lens.length < 2 || lens.length > (inset ? 4 : 3)) return false;
  // ぼかしの半径 (3 つ目) は負にできない
  return lens.length < 3 || !/^-/.test(ws[lens[2]]);
}

function validByGrammar(prop: string, lv: string, ws: string[], ctx: LenCtx): boolean | undefined {
  const lenPct = (t: string, nonNegative: boolean) => {
    if (HAS_MATH_FUNCTION.test(t)) return true;
    const px = lengthPx(t, { ...ctx, pct: 100 });
    return px !== undefined && !(nonNegative && /^-/.test(trimCss(t)) && px !== 0);
  };
  switch (prop) {
    case 'color-scheme':
      return validColorScheme(lv);
    case 'background-image':
    case 'list-style-image':
      // <bg-image># = none | <image> (Backgrounds 3 §2.2)・list-style-image: <image> | none (Lists 3 §3.3。カンマで並べない)
      return prop === 'list-style-image' ? lv === 'none' || isCssImage(lv) : splitTop(lv, ',', { keepEmpty: true }).every((t) => t === 'none' || isCssImage(t));
    case 'background-repeat':
      // <repeat-style># = repeat-x | repeat-y | [ repeat | space | round | no-repeat ]{1,2} (Backgrounds 3 §2.4)
      return splitTop(lv, ',', { keepEmpty: true }).every((t) => /^(repeat-x|repeat-y|(repeat|space|round|no-repeat)([\t\n\f\r ]+(repeat|space|round|no-repeat))?)$/.test(t));
    case 'background-position-x':
    case 'background-position-y': {
      // [ center | [ [ left | right | x-start | x-end ]? <length-percentage>? ]! ]# (Backgrounds 4 §2.3。縦は top・bottom・y-start・y-end)
      const edge = prop === 'background-position-x' ? /^(left|right|x-start|x-end)$/ : /^(top|bottom|y-start|y-end)$/;
      return splitTop(lv, ',', { keepEmpty: true }).every((t) => {
        const w = tokens(t);
        if (w.length === 1) return w[0] === 'center' || edge.test(w[0]) || lenPct(w[0], false);
        return w.length === 2 && edge.test(w[0]) && lenPct(w[1], false);
      });
    }
    case 'object-position':
      // <position> (CSS Images 3 §4.6・Values 4 §9.1)
      return isCssPosition(ws, lenPct, true);
    case 'perspective':
      // none | <length [0,∞]> (Transforms 2 §7.1)
      return lv === 'none' || (lenPct(ws[0], false) && ws.length === 1 && !/%/.test(ws[0]) && !/^-/.test(ws[0]));
    case 'perspective-origin':
      // <position> (Transforms 2 §7.2)
      return isCssPosition(ws, lenPct, false);
    case 'transform-origin': {
      // [ left | center | right | top | bottom | <length-percentage> ] | [ <x> && <y> ] <length>? (Transforms 1 §6。3 つ目は長さだけ)
      if (ws.length === 3) return isCssPosition(ws.slice(0, 2), lenPct, false) && !/%/.test(ws[2]) && lenPct(ws[2], false);
      return (ws.length === 1 && (/^(left|center|right|top|bottom)$/.test(ws[0]) || lenPct(ws[0], false))) || (ws.length === 2 && isCssPosition(ws, lenPct, false));
    }
    case 'translate':
      // none | <length-percentage> [ <length-percentage> <length>? ]? (Transforms 2 §5.1)
      return lv === 'none' || (ws.length >= 1 && ws.length <= 3 && ws.every((t, k) => lenPct(t, false) && !(k === 2 && /%/.test(t))));
    case 'scale':
      // none | [ <number> | <percentage> ]{1,3} (Transforms 2 §5.3)
      return lv === 'none' || (ws.length >= 1 && ws.length <= 3 && ws.every((t) => CSS_NUMBER_OR_PCT.test(t) || HAS_MATH_FUNCTION.test(t)));
    case 'rotate': {
      // none | <angle> | [ x | y | z | <number>{3} ] && <angle> (Transforms 2 §5.2)
      if (lv === 'none') return true;
      // 単位の無い 0 の角度は、ほかに角度が無いときだけ (rotate: 0。軸の数の 0 と区別する)
      const unit = (t: string) => isCssAngle(t) && !CSS_NUMBER.test(t);
      if (!ws.some(unit)) return ws.length === 1 && isCssAngle(ws[0]);
      if (ws.filter(unit).length !== 1) return false;
      const rest = ws.filter((t) => !unit(t));
      return rest.length === 0 || (rest.length === 1 && /^[xyz]$/.test(rest[0])) || (rest.length === 3 && rest.every((t) => CSS_NUMBER.test(t)));
    }
    case 'box-shadow':
      // none | <shadow># (Backgrounds 3 §7.1): <color>? && [ <length>{2} <length [0,∞]>? <length>? ] && inset?
      return lv === 'none' || splitTop(lv, ',', { keepEmpty: true }).every((t) => isCssShadow(tokens(t), lenPct, true));
    case 'filter': {
      // none | <filter-value-list> (Filter Effects 1 §5): フィルターの関数か url() の並び
      if (lv === 'none') return true;
      return ws.length > 0 && ws.every((t) => /^url\(/.test(t) || /^(blur|brightness|contrast|drop-shadow|grayscale|hue-rotate|invert|opacity|saturate|sepia)\([^]*\)$/.test(t));
    }
    case 'font-feature-settings':
      // normal | <feature-tag-value># (Fonts 4 §6.12): <opentype-tag> [ <integer [0,∞]> | on | off ]?。札は ASCII の印字できる字 4 つの文字列
      return (
        lv === 'normal' ||
        splitTop(lv, ',', { keepEmpty: true }).every((t) => {
          const w = tokens(t);
          return w.length >= 1 && w.length <= 2 && /^("[\x20-\x7e]{4}"|'[\x20-\x7e]{4}')$/.test(w[0]) && (w.length === 1 || /^(on|off|\+?\d+)$/.test(w[1]));
        })
      );
    case 'font-palette':
      // normal | light | dark | <palette-identifier> (--名前) | <palette-mix()> (Fonts 4 §9.1)
      return /^(normal|light|dark)$/.test(lv) || /^--[-\w\u0080-\uffff]+$/.test(lv) || /^palette-mix\(.*\)$/.test(lv);
    case 'string-set':
      // none | [ <custom-ident> <content-list> ]# (CSS GCPM 3 §1.1.1。自前の読み取りと同じ検査)
      return validPagedValue('string-set', lv);
    case '-webkit-text-fill-color':
      // <color> (Compatibility §5.2)
      return parseColor(lv) !== undefined;
    case 'grid-template-columns':
    case 'grid-template-rows':
      // none | <track-list> | <auto-track-list> (CSS Grid 1 §7.2)。無効な並び (minmax(1fr, 2fr)・負の大きさ・入れ子の repeat() など) の宣言は捨てる
      // (前の宣言が残る。CSS 2.1 §4.2)。語の読み方は、列の幅を決める gridTrackPlan と同じ (gridTrackListInvalid)
      // subgrid <line-name-list>? (CSS Grid 2 §9.1): 親の grid の線を使う。線の名前の並びは、名前だけの [ ] の並び
      if (/^subgrid([\t\n\f\r ]*\[[^\[\]]*\])*$/i.test(trimCss(lv))) return true;
      return lv === 'none' || !gridTrackListInvalid(lv, (t) => HAS_MATH_FUNCTION.test(t) || lengthPx(t, { ...ctx, pct: 100 }) !== undefined);
    case 'grid-auto-columns':
    case 'grid-auto-rows': {
      // <track-size>+ (CSS Grid 1 §7.6。repeat()・線の名前は書けない)
      const ts = splitTop(lv, ' ', { brackets: true });
      return ts.length > 0 && ts.every((t) => !t.startsWith('[') && !/^repeat\(/i.test(t)) && !gridTrackListInvalid(lv, (t) => HAS_MATH_FUNCTION.test(t) || lengthPx(t, { ...ctx, pct: 100 }) !== undefined);
    }
    case 'grid-template-areas':
      // none | <string>+ (CSS Grid 1 §7.3。行ごとのセルの数が同じで、名前の付いた領域が長方形)
      return lv === 'none' || !!parseGridAreas(lv);
    case 'grid-row-start':
    case 'grid-row-end':
    case 'grid-column-start':
    case 'grid-column-end':
      // <grid-line> (CSS Grid 1 §8.3。0 の整数・0 以下の span は無効)
      return parseGridLine(lv) !== undefined;
    case 'grid-auto-flow': {
      // [ row | column ] || dense (CSS Grid 1 §7.7)
      const axis = ws.filter((w) => w === 'row' || w === 'column').length;
      const dense = ws.filter((w) => w === 'dense').length;
      return ws.length > 0 && axis <= 1 && dense <= 1 && axis + dense === ws.length;
    }
    case 'text-spacing-trim':
      // <spacing-trim> | auto (CSS Text 4 §8.5。位置ごとの語の組 trim-start trim-end なども。htmlPaged の parseSpacingTrim)
      return lv === 'auto' || parseSpacingTrim(lv) !== undefined;
    case 'font-variant-ligatures':
      // normal | none | [ <common-lig-values> || <discretionary-lig-values> || <historical-lig-values> || <contextual-alt-values> ] (Fonts 4 §6.4)
      return lv === 'normal' || lv === 'none' || oneOfEachGroup(ws, [/^(no-)?common-ligatures$/, /^(no-)?discretionary-ligatures$/, /^(no-)?historical-ligatures$/, /^(no-)?contextual$/]);
    case 'font-variant-numeric':
      // normal | [ <numeric-figure-values> || <numeric-spacing-values> || <numeric-fraction-values> || ordinal || slashed-zero ] (Fonts 4 §6.7)
      return lv === 'normal' || oneOfEachGroup(ws, [/^(lining|oldstyle)-nums$/, /^(proportional|tabular)-nums$/, /^(diagonal|stacked)-fractions$/, /^ordinal$/, /^slashed-zero$/]);
    case 'font-style':
      // normal | italic | left | right | oblique <angle [-90deg,90deg]>? (Fonts 4 §2.4)
      return /^(normal|italic|left|right|oblique)$/.test(lv) || (ws.length === 2 && ws[0] === 'oblique' && (HAS_MATH_FUNCTION.test(ws[1]) || /^[+-]?(\d+(?:\.\d*)?|\.\d+)(deg|grad|rad|turn)$/.test(ws[1])));
    case 'font-stretch':
      // normal | <percentage [0,∞]> | ultra-condensed | … | ultra-expanded (Fonts 4 §2.3 の font-width。font-stretch はその古い名前)
      return /^(normal|(ultra|extra|semi)-(condensed|expanded)|condensed|expanded)$/.test(lv) || HAS_MATH_FUNCTION.test(lv) || /^\+?(\d+(?:\.\d*)?|\.\d+)%$/.test(lv);
    case 'image-orientation':
      // from-image | none | [ <angle> || flip ] (Images 3 §5.1)
      return parseImageOrientation(lv) !== null;
    case 'object-fit':
      // fill | none | [ contain | cover ] || scale-down (Images 4 §4.5。Images 3 §5.5 は 1 語だけ)
      return lv === 'fill' || lv === 'none' || oneOfEachGroup(ws, [/^(contain|cover)$/, /^scale-down$/]);
    case 'font-size-adjust':
      return parseFontSizeAdjust(lv) !== undefined;
    case 'font-variant-alternates':
      // normal | [ stylistic(<feature-value-name>) || historical-forms || styleset(<feature-value-name>#) || character-variant(<feature-value-name>#) ||
      // swash(<feature-value-name>) || ornaments(<feature-value-name>) || annotation(<feature-value-name>) ] (Fonts 4 §6.8)
      return lv === 'normal' || validAlternates(lv);
    case 'font-language-override':
      // normal | <string> (Fonts 4 §6.13)
      return lv === 'normal' || /^("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')$/.test(lv);
    case 'text-shadow':
      // none | [ <color>? && <length>{2,3} ]# (Text Decoration 3 §4。ぼかしの幅は負にできない)
      return lv === 'none' || splitTop(lv, ',', { keepEmpty: true }).every((t) => validTextShadow(trimCss(t), ctx));
    case 'text-underline-position':
      // auto | [ from-font | under ] || [ left | right ] (Text Decoration 4 §2.7)
      return lv === 'auto' || oneOfEachGroup(ws, [/^(from-font|under)$/, /^(left|right)$/]);
    case 'text-decoration-line':
      // none | [ underline || overline || line-through || blink ] | spelling-error | grammar-error (Text Decoration 4 §2.1)
      return /^(none|spelling-error|grammar-error)$/.test(lv) || oneOfEachGroup(ws, [/^underline$/, /^overline$/, /^line-through$/, /^blink$/]);
    case 'text-emphasis-style':
      // none | [ [ filled | open ] || [ dot | circle | double-circle | triangle | sesame ] ] | <string> (Text Decoration 3 §3.1)
      return lv === 'none' || /^("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')$/.test(lv) || oneOfEachGroup(ws, [/^(filled|open)$/, /^(dot|circle|double-circle|triangle|sesame)$/]);
    case 'text-combine-upright':
      // none | all | [ digits <integer [2,4]>? ] (Writing Modes 4 §9.1)
      return lv === 'none' || lv === 'all' || (ws[0] === 'digits' && (ws.length === 1 || (ws.length === 2 && /^\+?[234]$/.test(ws[1]))));
    case 'vertical-align': {
      // CSS 2.1 §10.8.1: baseline | sub | super | top | text-top | middle | bottom | text-bottom | <percentage> | <length>。
      // Inline 3 §4.1: [ first | last ] || <'alignment-baseline'> || <'baseline-shift'> (alignment-baseline は §4.2.2、baseline-shift は §4.2.3)
      const align = /^(baseline|text-bottom|alphabetic|ideographic|middle|central|mathematical|text-top)$/;
      const shift = (t: string) => /^(sub|super|top|center|bottom)$/.test(t) || lenPct(t, false);
      const used = { fl: 0, al: 0, sh: 0 };
      for (const w of ws) {
        if (/^(first|last)$/.test(w)) used.fl++;
        else if (align.test(w)) used.al++;
        else if (shift(w)) used.sh++;
        else return false;
      }
      return ws.length > 0 && used.fl <= 1 && used.al <= 1 && used.sh <= 1;
    }
    case 'tab-size': {
      // <number [0,∞]> | <length [0,∞]> (CSS Text 3 §4.2: 負の値は不正。百分率は無い)。
      // 数になる式 (calc(2 * 2) など) は読まない (長さになる式は読む)
      if (ws.length !== 1) return false;
      if (CSS_NUMBER.test(lv)) return parseFloat(lv) >= 0;
      const px = /%/.test(lv) ? undefined : lengthPx(lv, ctx);
      return px !== undefined && px >= 0;
    }
    case 'clip': {
      // rect(<top>, <right>, <bottom>, <left>) | auto。値は <length> | auto (負の長さも可。百分率は無い)。CSS 2.1 §11.1.2
      if (lv === 'auto') return true;
      const parts = clipRectParts(lv);
      return !!parts && parts.every((t) => t === 'auto' || (!/%/.test(t) && lenPct(t, false)));
    }
    case 'outline-width':
      // <line-width> = <length [0,∞]> | thin | medium | thick (CSS UI 4 §3.2・Backgrounds 3 §3.3: 負の値・百分率は不正)
      return ws.length === 1 && (/^(thin|medium|thick)$/.test(lv) || (!/%/.test(lv) && lenPct(lv, true)));
    case 'outline-offset':
      // <length> (CSS UI 4 §3.5: 負の値は、輪郭線を箱の内側へ縮める)
      return ws.length === 1 && !/%/.test(lv) && lenPct(lv, false);
    case 'outline-color':
      // auto | <color> (CSS UI 4 §3.4)
      return lv === 'auto' || parseColor(lv) !== undefined;
    case 'border-top-left-radius':
    case 'border-top-right-radius':
    case 'border-bottom-right-radius':
    case 'border-bottom-left-radius':
      // <length-percentage [0,∞]>{1,2} (Backgrounds 3 §4.1: 負の値は不正)
      return ws.length >= 1 && ws.length <= 2 && ws.every((w) => lenPct(w, true));
    case 'border-spacing':
      // <length>{1,2} (CSS 2.1 §17.6.1: 負の長さは取らない。百分率も取らない)
      return ws.length >= 1 && ws.length <= 2 && ws.every((w) => !/%$/.test(w) && lenPct(w, true));
    case 'flex-grow':
    case 'flex-shrink':
      // <number [0,∞]> (Flexbox 1 §7.2・§7.3: 負の値は不正)
      return HAS_MATH_FUNCTION.test(lv) || (CSS_NUMBER.test(lv) && parseFloat(lv) >= 0);
    case 'aspect-ratio': {
      // auto || <ratio> (Sizing 4 §5.1)。<ratio> = <number [0,∞]> [ / <number [0,∞]> ]? (Values 4 §5.7)
      const rest = trimCss(lv.replace(/(^|[\t\n\f\r ])auto([\t\n\f\r ]|$)/, ' '));
      if (!rest) return lv === 'auto';
      if (/(^|[\t\n\f\r ])auto([\t\n\f\r ]|$)/.test(rest)) return false;
      const nums = rest.split('/').map((x) => trimCss(x));
      return nums.length <= 2 && nums.every((n) => HAS_MATH_FUNCTION.test(n) || (CSS_NUMBER.test(n) && parseFloat(n) >= 0));
    }
    case 'align-content':
    case 'justify-content':
    case 'align-items':
    case 'align-self':
    case 'justify-items':
    case 'justify-self': {
      // Box Alignment 3 §4〜§6。<baseline-position> = [ first | last ]? && baseline、<content-distribution> = space-between | space-around |
      // space-evenly | stretch、<overflow-position> = unsafe | safe、<content-position> = center | start | end | flex-start | flex-end、
      // <self-position> = center | start | end | self-start | self-end | flex-start | flex-end
      const baseline = ws.includes('baseline') && ws.length <= 2 && ws.every((w) => /^(baseline|first|last)$/.test(w)) && ws.filter((w) => w === 'baseline').length === 1;
      const [ovf, pos] = ws.length === 2 && /^(safe|unsafe)$/.test(ws[0]) ? [true, ws[1]] : [false, ws.length === 1 ? ws[0] : ''];
      const content = /^(center|start|end|flex-start|flex-end)$/;
      const self = /^(center|start|end|self-start|self-end|flex-start|flex-end)$/;
      const distribution = /^(space-between|space-around|space-evenly|stretch)$/;
      switch (prop) {
        case 'align-content':
          // normal | <baseline-position> | <content-distribution> | <overflow-position>? <content-position>
          return baseline || content.test(pos) || (!ovf && (pos === 'normal' || distribution.test(pos)));
        case 'justify-content':
          // normal | <content-distribution> | <overflow-position>? [ <content-position> | left | right ]
          return content.test(pos) || /^(left|right)$/.test(pos) || (!ovf && (pos === 'normal' || distribution.test(pos)));
        case 'align-items':
          // normal | stretch | <baseline-position> | <overflow-position>? <self-position>
          return baseline || self.test(pos) || (!ovf && /^(normal|stretch)$/.test(pos));
        case 'justify-items':
          // normal | stretch | <baseline-position> | <overflow-position>? [ <self-position> | left | right ] | legacy | legacy && [ left | right | center ] (§7.1)
          return baseline || self.test(pos) || /^(left|right)$/.test(pos) || (!ovf && /^(normal|stretch|legacy)$/.test(pos)) || (ws.length === 2 && ws.includes('legacy') && ws.some((w) => /^(left|right|center)$/.test(w)));
        case 'justify-self':
          // auto | normal | stretch | <baseline-position> | <overflow-position>? [ <self-position> | left | right ] (§6.1)
          return baseline || self.test(pos) || /^(left|right)$/.test(pos) || (!ovf && /^(auto|normal|stretch)$/.test(pos));
        default:
          // auto | <overflow-position>? [ normal | <self-position> ] | stretch | <baseline-position>
          return baseline || self.test(pos) || pos === 'normal' || (!ovf && /^(auto|stretch)$/.test(pos));
      }
    }
    case 'text-autospace':
      // normal | <autospace> | auto (Text 4 §8.4)。<autospace> = no-autospace | [ ideograph-alpha || ideograph-numeric || punctuation ] || [ insert | replace ]
      // (以前は、語の組み合わせを調べなかった: no-autospace ideograph-alpha も受け付けていた)
      return lv === 'normal' || lv === 'auto' || lv === 'no-autospace' || oneOfEachGroup(ws, [/^ideograph-alpha$/, /^ideograph-numeric$/, /^punctuation$/, /^(insert|replace)$/]);
    case 'page':
      // auto | <custom-ident> (Paged Media 3 §10.1)
      return ws.length === 1 && new RegExp(`^(--|-?${NAME_START})${NAME_CHAR}*$`).test(ws[0]);
    case 'ruby-position':
      // [ alternate || [ over | under ] ] | inter-character (Ruby 1 §4.1)
      return lv === 'inter-character' || oneOfEachGroup(ws, [/^alternate$/, /^(over|under)$/]);
    case 'shape-outside':
      // none | [ <basic-shape> || <shape-box> ] | <image> (Shapes 1 §6.1)。相対の長さは、検査のために絶対の長さに直す
      return isShapeOutsideValue(absoluteLengths(lv, ctx));
    case 'text-overflow':
      // [ clip | ellipsis | <string> ]{1,2} (Overflow 3 §5.1・Overflow 4: 2 つなら行の左の端・右の端)。fade は読まない
      return ws.length >= 1 && ws.length <= 2 && ws.every((w) => /^(clip|ellipsis)$/.test(w) || /^("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')$/.test(w));
    case 'overflow-clip-margin-top':
    case 'overflow-clip-margin-right':
    case 'overflow-clip-margin-bottom':
    case 'overflow-clip-margin-left':
      // <visual-box> || <length [0,∞]> (Overflow 4 §3.2)
      return ws.length >= 1 && ws.length <= 2 && ws.filter((w) => /^(content-box|padding-box|border-box)$/.test(w)).length <= 1 && ws.filter((w) => !/^(content-box|padding-box|border-box)$/.test(w)).every((w) => lenPct(w, true) && !/%/.test(w)) && ws.filter((w) => !/^(content-box|padding-box|border-box)$/.test(w)).length <= 1;
    case 'shape-image-threshold':
      // <opacity-value> (Shapes 1 §6.2: <number> | <percentage>。範囲の外は、計算値で 0〜1 に収める)
      return /^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?%?$/.test(lv);
    case 'list-style-type':
      // <counter-style> | <string> | none (Lists 3 §3.4)。<counter-style> = <counter-style-name> | symbols() (Counter Styles 3 §6)
      return (ws.length === 1 && new RegExp(`^(--|-?${NAME_START})${NAME_CHAR}*$`).test(ws[0])) || /^("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|symbols\(.*\))$/.test(lv);
    case 'quotes':
      // auto | none | match-parent | [ <string> <string> ]+ (Content 3 §4.1)
      return /^(auto|none|match-parent)$/.test(lv) || (ws.length > 0 && ws.length % 2 === 0 && ws.every((w) => /^("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')$/.test(w)));
    case 'font-family':
      // [ <family-name> | <generic-family> ]# (Fonts 4 §2.1)。<family-name> = <string> | <custom-ident>+: 引用符の無い名前は、識別子の並び
      return splitTop(lv, ',', { keepEmpty: true }).every((f) => {
        const t = trimCss(f);
        return /^("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')$/.test(t) || (t !== '' && t.split(/[\t\n\f\r ]+/).every((w) => new RegExp(`^(--|-?(${NAME_START}|\\\\.))(${NAME_CHAR}|\\\\.)*$`).test(w)));
      });
    case 'counter-reset':
    case 'counter-increment':
    case 'counter-set': {
      // [ <counter-name> <integer>? ]+ | none (Lists 3 §4.1〜§4.3。counter-reset は reversed(<counter-name>) も: §4.1)
      if (lv === 'none') return true;
      const ident = new RegExp(`^(--|-?${NAME_START})${NAME_CHAR}*$`);
      let needName = true;
      for (const w of ws) {
        if (ident.test(w) || (prop === 'counter-reset' && /^reversed\([\t\n\f\r ]*[^()\t\n\f\r ]+[\t\n\f\r ]*\)$/.test(w))) needName = false;
        else if (!needName && (CSS_INTEGER.test(w) || HAS_MATH_FUNCTION.test(w))) needName = true;
        else return false;
      }
      return ws.length > 0;
    }
  }
  return undefined;
}

/** 読める値か (読めない宣言は捨てて、次に強い宣言を使う) */
/** valid の結果 (同じ規則の宣言を、当たる要素ごとに検査し直さない。読めるかは長さの基準の値にはよらない。モードの旗には左右されるので鍵に入れる) */
const VALID_CACHE = new Map<string, boolean>();
function valid(prop: string, v: string, ctx: LenCtx, ah: AhFlags): boolean {
  // calc() の入れ子の上限 (limits.cssNesting) で読めるかが変わるので、上限の指紋も鍵に入れる
  const key = `${ctx === ANY_CTX ? 'a' : 'f'}${ah.ahBorderStyles ? 'b' : ''}${ah.ahCounterFlags ? 'c' : ''}|${limitsKey()}|${prop}|${v}`;
  let hit = VALID_CACHE.get(key);
  if (hit === undefined) {
    if (VALID_CACHE.size > 50000) VALID_CACHE.clear();
    VALID_CACHE.set(key, (hit = validUncached(prop, v, ctx, ah)));
  }
  return hit;
}
function validUncached(prop: string, v: string, ctx: LenCtx, ah: AhFlags): boolean {
  if (/^(inherit|initial|unset|revert|revert-layer)$/i.test(trimCss(v))) return true;
  // 論理的な罫線の線種 (border-inline-start-style など。表には無い) は、対応する物理的な性質の値として調べる (Logical 1 §4.4: 値は同じ。
  // 以前は、語の検査を通らずに、どの値も受け付けていた)
  if (/^border-(block|inline)-(start|end)-style$/.test(prop)) return validUncached('border-top-style', v, ctx, ah);
  // always (Fragmentation 4 §3.1: いちばん近い断片化の文脈で改ページ・改段) は、ページでは page と同じ
  if (/^break-(before|after)$/.test(prop)) return /^(auto|avoid|avoid-page|avoid-column|page|column|left|right|recto|verso|always)$/i.test(trimCss(v));
  if (prop === 'break-inside') return /^(auto|avoid|avoid-page|avoid-column)$/i.test(trimCss(v));
  // initial-letter (CSS Inline 3 §7.3): normal | <数 1 以上> <整数 1 以上> | <数 1 以上> && [ drop | raise ]?
  if (prop === 'initial-letter') return trimCss(v).toLowerCase() === 'normal' || parseInitialLetter(v) !== undefined;
  // initial-letter-align (§7.4): [ border-box? [ alphabetic | ideographic | hanging | leading ]? ]!
  if (prop === 'initial-letter-align') return /^(border-box([\t\n\f\r ]+(alphabetic|ideographic|hanging|leading))?|alphabetic|ideographic|hanging|leading)$/i.test(trimCss(v));
  if (prop === 'content') {
    // ブラウザが知らない関数 (leader()・target-counter() など) を含む content は読めない (自前の読み取り htmlPaged で扱う)
    // (文字列の中の「\」と改行 (CSS Syntax 3 §4.3.5 の読み捨てる改行) も、文字列の一部)
    const bare = v.replace(/"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'/g, '"s"');
    // 名前の先頭からだけ探す (名前の途中から始めても、同じ「(」で終わる短い名前になるだけで、先頭からの照合が先に取る。
    // 途中からも探すと、「(」の続かない名前の字の長い並びで、長さの 2 乗の時間がかかった)
    const fns = [...bare.matchAll(/(?<![a-z-])([a-z-]+)\(/gi)].map((m) => m[1].toLowerCase());
    if (!fns.every((f) => /^(counter|counters|attr|url|image-set|(repeating-)?(linear|radial|conic)-gradient)$/.test(f))) return false;
    // counter(名前[, 書式])・counters(名前, 文字列[, 書式]) の引数。カンマの無い counter(page physical) は CSS の構文に無い (読めない)。
    // アンテナハウス互換 (ahCounterFlags) では、その拡張 counter(<ident> [physical || reverse]?, …) として通す。physical・reverse を
    // 書けるのは、カウンタが page のときだけ (アンテナハウスの公開の説明「関数の拡張」の CSS counter()。ほかのカウンタに書いた
    // counter(c reverse) は、互換のときも読めない宣言として捨てる。以前は受け付けて、何も出さなかった)
    // 名前は識別子 (CSS Syntax 3 §4.2。ASCII でない字も使える)
    const ident = new RegExp(`^-?${NAME_START}${NAME_CHAR}*$`);
    const ahPage = /^page([\t\n\f\r ]+(physical|reverse)|[\t\n\f\r ]+physical[\t\n\f\r ]+reverse|[\t\n\f\r ]+reverse[\t\n\f\r ]+physical)$/i;
    const counterName = ah.ahCounterFlags ? { test: (x: string) => ident.test(x) || ahPage.test(x) } : ident;
    for (const m of bare.matchAll(/\b(counters?)\(([^()]*)\)/gi)) {
      const args = m[2].split(',').map((x) => trimCss(x));
      const ok =
        m[1].toLowerCase() === 'counter'
          ? args.length <= 2 && counterName.test(args[0]) && (args.length < 2 || ident.test(args[1]))
          : args.length >= 2 && args.length <= 3 && ident.test(args[0]) && args[1] === '"s"' && (args.length < 3 || ident.test(args[2]));
      if (!ok) return false;
    }
    // 関数と文字列の外の語は、content の語だけ (CSS Content 3 §2.1: normal | none | [ <content-replacement> | <content-list> ] [ / … ]?。
    // <content-list> の語は <quote> と contents)。知らない語 (content: zzz) を含む値は読めない
    let rest = bare;
    for (let k = 0; k < 8 && /\(/.test(rest); k++) rest = rest.replace(/[a-z-]+\([^()]*\)/gi, ' "s" ');
    return tokens(rest.replace(/\//g, ' ')).every((w) => w === '"s"' || /^(normal|none|open-quote|close-quote|no-open-quote|no-close-quote|contents)$/i.test(w));
  }
  if (ah.ahBorderStyles && /^(border-(top|right|bottom|left)|column-rule)-style$/.test(prop) && AH_BORDER_STYLES.test(trimCss(v).toLowerCase())) return true;
  const kw = KEYWORDS[prop];
  // 1 語だけを取る性質 (float: left right などは読めない)
  if (kw && SINGLE_KEYWORD.has(prop) && tokens(v.toLowerCase()).length !== 1) return false;
  if (kw) return tokens(v.toLowerCase()).every((t) => kw.has(t));
  // 値の文法を調べる性質
  const byGrammar = validByGrammar(prop, trimCss(v).toLowerCase(), tokens(trimCss(v).toLowerCase()), ctx);
  if (byGrammar !== undefined) return byGrammar;
  // 数・整数の性質 (Cascade 5 §5: 読めない宣言は捨てる)
  const s0 = trimCss(v).toLowerCase();
  const num = CSS_NUMBER;
  const int = CSS_INTEGER;
  switch (prop) {
    case 'font-weight':
      return /^(normal|bold|bolder|lighter)$/.test(s0) || (num.test(s0) && parseFloat(s0) >= 1 && parseFloat(s0) <= 1000);
    case 'font-optical-sizing':
      // auto | none (Fonts 4 §8.1)
      return s0 === 'auto' || s0 === 'none';
    case 'font-variation-settings':
      // normal | [ <opentype-tag> <number> ]# (Fonts 4 §8.2。札は大文字小文字を区別する 4 字)
      return parseVariationSettings(v) !== undefined;
    case 'opacity':
      return num.test(s0) || /^[+-]?(\d+(?:\.\d*)?|\.\d+)%$/.test(s0);
    case 'background-origin':
      // <visual-box># (Backgrounds 3 §2.8: border-box | padding-box | content-box)
      return splitTop(s0, ',').every((t) => /^(border-box|padding-box|content-box)$/.test(trimCss(t)));
    case 'background-clip':
      // <bg-clip># (Backgrounds 3 §2.7 の <visual-box> と、Backgrounds 4 §2.1 の text)
      return splitTop(s0, ',').every((t) => /^(border-box|padding-box|content-box|text)$/.test(trimCss(t)));
    case 'font-variant-emoji':
      // normal | text | emoji | unicode (Fonts 4 §6.12)
      return /^(normal|text|emoji|unicode)$/.test(s0);
    case 'border-image-source':
      // none | <image> (Backgrounds 3 §6.1)
      return s0 === 'none' || /^(url|(repeating-)?(linear|radial|conic)-gradient)\(/.test(s0);
    case 'border-image-slice': {
      // [<number [0,∞]> | <percentage [0,∞]>]{1,4} && fill? (§6.2)
      const ws = s0.split(/[\t\n\f\r ]+/);
      const fill = ws.filter((w) => w === 'fill').length;
      const ns = ws.filter((w) => w !== 'fill');
      return fill <= 1 && (ws[0] === 'fill' || ws[ws.length - 1] === 'fill' || !fill) && ns.length >= 1 && ns.length <= 4 && ns.every((w) => /^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?%?$/.test(w));
    }
    case 'border-image-width': {
      // [<length-percentage [0,∞]> | <number [0,∞]> | auto]{1,4} (§6.3)
      const ws = splitTop(s0, ' ');
      return ws.length >= 1 && ws.length <= 4 && ws.every((w) => w === 'auto' || (/^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?(%|[a-z]+)?$/.test(w) && !w.startsWith('-')) || /^(calc|min|max|clamp)\(/.test(w));
    }
    case 'border-image-outset': {
      // [<length [0,∞]> | <number [0,∞]>]{1,4} (§6.4)
      const ws = splitTop(s0, ' ');
      return ws.length >= 1 && ws.length <= 4 && ws.every((w) => /^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?([a-z]+)?$/.test(w) || /^(calc|min|max|clamp)\(/.test(w));
    }
    case 'border-image-repeat':
      // [stretch | repeat | round | space]{1,2} (§6.5)
      return /^(stretch|repeat|round|space)([\t\n\f\r ]+(stretch|repeat|round|space))?$/.test(s0);
    case 'background-attachment':
      // <attachment># (Backgrounds 3 §2.5: scroll | fixed | local)
      return splitTop(s0, ',').every((t) => /^(scroll|fixed|local)$/.test(trimCss(t)));
    case 'transform':
      // none | <transform-function>+ (Transforms 1 §4。関数の名前は 2D と 3D (Transforms 2 §12)。引数の中身は読み込みのときに調べる)
      return s0 === 'none' || /^([\t\n\f\r ]*(matrix|matrix3d|translate|translatex|translatey|translatez|translate3d|scale|scalex|scaley|scalez|scale3d|rotate|rotatex|rotatey|rotatez|rotate3d|skew|skewx|skewy|perspective)\([^()]*(\([^()]*\)[^()]*)*\))+[\t\n\f\r ]*$/.test(s0);
    case 'transform-box':
      // content-box | border-box | fill-box | stroke-box | view-box (Transforms 1 §6)
      return /^(content-box|border-box|fill-box|stroke-box|view-box)$/.test(s0);
    case 'transform-style':
      // flat | preserve-3d (Transforms 2 §8)
      return /^(flat|preserve-3d)$/.test(s0);
    case 'backface-visibility':
      // visible | hidden (Transforms 2 §9)
      return /^(visible|hidden)$/.test(s0);
    case 'z-index':
      return s0 === 'auto' || int.test(s0);
    case 'text-decoration-style':
      // solid | double | dotted | dashed | wavy (Text Decoration 3 §2.2)
      return /^(solid|double|dotted|dashed|wavy)$/.test(s0);
    case 'text-decoration-thickness':
      // auto | from-font | <length> | <percentage> (Text Decoration 4 §2.4)
      return s0 === 'auto' || s0 === 'from-font' || lengthPx(s0, { ...ctx, pct: 100 }) !== undefined;
    case 'text-underline-offset':
      // auto | <length> | <percentage> (Text Decoration 4 §2.8)
      return s0 === 'auto' || lengthPx(s0, { ...ctx, pct: 100 }) !== undefined;
    case 'text-emphasis-position': {
      // [ over | under ] && [ right | left ]? (Text Decoration 3 §3.4)
      const ws = tokens(s0);
      const ou = ws.filter((w) => w === 'over' || w === 'under').length;
      const rl = ws.filter((w) => w === 'right' || w === 'left').length;
      return ou === 1 && rl <= 1 && ou + rl === ws.length;
    }
    case 'font-variant-east-asian': {
      // normal | [ <east-asian-variant-values> || <east-asian-width-values> || ruby ] (Fonts 4 §6.10): 組ごとに 1 つまで
      if (s0 === 'normal') return true;
      const ws = tokens(s0);
      const n = (re: RegExp) => ws.filter((w) => re.test(w)).length;
      const variant = n(/^(jis78|jis83|jis90|jis04|simplified|traditional)$/);
      const width = n(/^(full-width|proportional-width)$/);
      const ruby = n(/^ruby$/);
      return ws.length > 0 && variant <= 1 && width <= 1 && ruby <= 1 && variant + width + ruby === ws.length;
    }
    // order は整数だけ (2.5 などの宣言は捨てる。Flexbox 1 §5.4)
    case 'order':
      return int.test(s0);
    case 'orphans':
    case 'widows':
      return int.test(s0) && parseInt(s0, 10) >= 1;
    case 'hyphenate-character':
      // auto | <string> (Text 4 §6.3.2)
      return s0 === 'auto' || /^("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')$/.test(trimCss(v));
    case 'hyphenate-limit-chars': {
      // [ auto | <integer [0,∞]> ]{1,3} (Text 4 §6.3.4)
      const ws = tokens(s0);
      return ws.length >= 1 && ws.length <= 3 && ws.every((w) => w === 'auto' || (int.test(w) && parseInt(w, 10) >= 0));
    }
    case 'hyphenate-limit-lines':
      // no-limit | <integer [0,∞]> (Text 4 §6.3.5)
      return s0 === 'no-limit' || (int.test(s0) && parseInt(s0, 10) >= 0);
    case 'column-count':
      return s0 === 'auto' || (int.test(s0) && parseInt(s0, 10) >= 1);
    case 'line-height':
      // normal・負でない数・負でない長さか百分率 (CSS 2.1 §10.8.1: 負の値は不正)
      if (s0 === 'normal') return true;
      if (num.test(s0)) return parseFloat(s0) >= 0;
      return !/^-/.test(s0) && lengthPx(s0, { ...ctx, pct: 100 }) !== undefined;
    case 'background-size':
      // <bg-size># = [ <length-percentage [0,∞]> | auto ]{1,2} | cover | contain (Backgrounds 3 §2.9: 負の値は無効)。
      // 前は値を調べず、負の大きさで画像が消えていた (無効な宣言は捨て、前の値 (初期値 auto) のまま、画像本来の大きさで描く)
      return splitTop(s0, ',', { keepEmpty: true }).every((layer) => {
        const ws = tokens(trimCss(layer));
        if (ws.length === 1 && /^(cover|contain)$/.test(ws[0])) return true;
        return ws.length >= 1 && ws.length <= 2 && ws.every((w) => w === 'auto' || (!negativeLiteral(w) && lengthPx(w, { ...ctx, pct: 100 }) !== undefined));
      });
  }
  // 論理的な性質 (margin-inline-start・inline-size など。表には無い) は、対応する物理的な性質 (横書き・ltr のとき) の値として調べる
  const def = PROPS[prop] ?? PROPS[logicalToPhysical(prop, 'horizontal-tb', 'ltr') ?? ''];
  if (!def) return SVG_STYLE_PROPS[prop] ? svgStyleValue(prop, v, ctx) !== undefined : true;
  const kind = def[2];
  if (kind === 'color') return parseColor(v) !== undefined;
  // 負の長さは無効 (Fonts 4 §2.4)
  if (prop === 'font-size') return /^(xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger)$/i.test(trimCss(v)) || (!negativeLiteral(v) && lengthPx(v, { ...ctx, pct: 16 }) !== undefined);
  if (prop === 'text-indent') {
    const sp = splitTextIndent(v.toLowerCase());
    return !!sp && lengthPx(sp.len, { ...ctx, pct: 100 }) !== undefined;
  }
  if (kind === 'len' || kind === 'len-auto' || kind === 'len-none' || kind === 'len-normal' || kind === 'border-width') {
    const s = trimCss(v).toLowerCase();
    if (/^(auto|none|normal|thin|medium|thick|fit-content|min-content|max-content)$/.test(s)) return true;
    // fit-content(<長さ・百分率>) (CSS Sizing 4 §3.2): 大きさの性質だけ。負の値は読めない
    const fc = SIZING_PROPS.has(prop) ? /^fit-content\([\t\n\f\r ]*([^()]+?)[\t\n\f\r ]*\)$/.exec(s) : null;
    if (fc) return (lengthPx(fc[1], { ...ctx, pct: 100 }) ?? -1) >= 0;
    // 負の値が無効な性質 (padding・width・gap など。NON_NEGATIVE_LENGTH) の負の長さ・百分率は、読めない宣言 (前は負の値のまま使っていた)
    if (negativeLiteral(s) && NON_NEGATIVE_LENGTH.has(logicalToPhysical(prop, 'horizontal-tb', 'ltr') ?? prop)) return false;
    return lengthPx(s, { ...ctx, pct: 100 }) !== undefined;
  }
  return true;
}

/** 語で決まる性質の計算値 */
function computeKeyword(p: string, raw: string, parent: Computed | undefined, ctx: LenCtx): string {
  const lv = trimCss(raw).toLowerCase();
  switch (p) {
    case 'font-weight': {
      const pw = parseInt(parent?.v.get('font-weight') ?? '400', 10);
      if (lv === 'normal') return '400';
      if (lv === 'bold') return '700';
      if (lv === 'bolder') return String(pw < 350 ? 400 : pw < 550 ? 700 : 900);
      if (lv === 'lighter') return String(pw < 550 ? 100 : pw < 750 ? 400 : 700);
      // 数の書き方は、読めるかの検査 (validUncached) と同じ (550.5・+700・1e2 も数。Fonts 4 §2.2: 1〜1000 の数)
      return CSS_NUMBER.test(lv) ? String(parseFloat(lv)) : '400';
    }
    case 'font-stretch': {
      const KW = { __proto__: null, 'ultra-condensed': '50%', 'extra-condensed': '62.5%', condensed: '75%', 'semi-condensed': '87.5%', normal: '100%', 'semi-expanded': '112.5%', expanded: '125%', 'extra-expanded': '150%', 'ultra-expanded': '200%' } as unknown as Record<string, string>;
      return KW[lv] ?? raw;
    }
    case 'writing-mode':
      return /^(tb-rl|tb)$/.test(lv) ? 'vertical-rl' : lv === 'tb-lr' ? 'vertical-lr' : /^(lr|lr-tb|rl|rl-tb)$/.test(lv) ? 'horizontal-tb' : lv;
    case 'vertical-align': {
      const px = lengthPx(raw, { ...ctx, pct: undefined });
      return px !== undefined && !/^(baseline|sub|super|top|text-top|middle|bottom|text-bottom)$/.test(lv) ? `${+px.toFixed(4)}px` : lv;
    }
    case 'background-position-x':
    case 'background-position-y': {
      // 層ごとの値 (コンマ区切り。Backgrounds 3 §2.1) は、層ごとに計算値にする
      const layers = splitTop(raw, ',');
      if (layers.length > 1) return layers.map((l) => computeKeyword(p, l, parent, ctx)).join(', ');
      const kw = { __proto__: null, left: '0%', top: '0%', center: '50%', right: '100%', bottom: '100%' } as unknown as Record<string, string>;
      if (kw[lv]) return kw[lv];
      if (/%$/.test(lv)) return lv;
      // 百分率を含む calc() は、式の中の長さだけを絶対の長さにして、式のまま残す (Backgrounds 3 §2.6 の計算値: 長さと百分率の和。
      // 読み手 (setBackgroundPosition) が、百分率と長さに分ける)
      if (/%/.test(lv) && !/^(left|right|top|bottom)[\t\n\f\r ]/.test(lv)) return absoluteLengths(raw, ctx);
      // 端の語と距離 (right 10px など)。左・上からなら距離だけ。右・下からの百分率は 100% から引き、長さは端の語を残す
      const edge = /^(left|right|top|bottom)[\t\n\f\r ]+([^\t\n\f\r ]+|calc\(.*\))$/.exec(lv);
      if (edge) {
        const far = edge[1] === 'right' || edge[1] === 'bottom';
        if (/%$/.test(edge[2])) return far ? `${100 - parseFloat(edge[2])}%` : edge[2];
        if (/%/.test(edge[2])) return far ? `${edge[1]} ${absoluteLengths(edge[2], ctx)}` : absoluteLengths(edge[2], ctx);
        const px = lengthPx(edge[2], ctx);
        if (px === undefined) return raw;
        return far ? `${edge[1]} ${+px.toFixed(4)}px` : `${+px.toFixed(4)}px`;
      }
      const px = lengthPx(raw, ctx);
      return px !== undefined ? `${+px.toFixed(4)}px` : raw;
    }
    case 'overflow-clip-margin-top':
    case 'overflow-clip-margin-right':
    case 'overflow-clip-margin-bottom':
    case 'overflow-clip-margin-left':
      // 計算値は、箱の語と絶対の長さ (Overflow 4 §3.2)
      return absoluteLengths(trimCss(raw), ctx);
    case 'shape-outside':
      // 計算値は、指定のまま、長さだけを絶対の長さ (px) にする (Shapes 1 §6.1)
      return lv === 'none' ? 'none' : absoluteLengths(trimCss(raw), ctx);
    case 'object-position': {
      // <position> (CSS Images 3 §4.6。計算値は background-position と同じ): 横と縦の組にし、長さは px に。右・下の端からの距離は
      // calc(100% - 距離) (Chrome の計算値と同じ形)
      const [x, y] = positionXY(tokens(raw));
      const one = (v: string, axis: string) => {
        const c = computeKeyword(axis, v, parent, ctx);
        const far = /^(right|bottom)[\t\n\f\r ]+(.+)$/.exec(c);
        return far ? `calc(100% - ${far[2]})` : c;
      };
      return `${one(x, 'background-position-x')} ${one(y, 'background-position-y')}`;
    }
    case 'transform': {
      // 計算値は、指定のまま、長さだけを絶対の長さにする (Transforms 1 §4)。translate 系の関数の引数の長さを px に (百分率はそのまま)
      if (lv === 'none') return 'none';
      return trimCss(raw).replace(/\b(translate[xy]?)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gi, (_m, fn: string, body: string) => {
        const as = splitTop(body, ',').map((a) => {
          const px = /%[\t\n\f\r ]*$/.test(a) ? undefined : lengthPx(a, { ...ctx, pct: undefined });
          return px !== undefined ? `${+px.toFixed(4)}px` : trimCss(a);
        });
        return `${fn.toLowerCase()}(${as.join(', ')})`;
      });
    }
    case 'translate':
    case 'perspective':
    case 'perspective-origin':
    case 'transform-origin': {
      // 長さは px に (百分率と語はそのまま。Transforms 1 §5・Transforms 2 §5)
      if (lv === 'none') return 'none';
      return tokens(raw)
        .map((t) => {
          const px = /%$/.test(t) ? undefined : lengthPx(t, { ...ctx, pct: undefined });
          return px !== undefined ? `${+px.toFixed(4)}px` : t.toLowerCase();
        })
        .join(' ');
    }
    case 'border-top-left-radius':
    case 'border-top-right-radius':
    case 'border-bottom-right-radius':
    case 'border-bottom-left-radius': {
      // 長さは px に (百分率はそのまま)。水平と垂直が同じなら 1 つ (Chrome と同じ)。百分率を含む calc() は、式の中の長さだけを px にして、
      // 式のまま残す (Backgrounds 3 §4.1 の計算値: 百分率は、箱の大きさに対する割合のまま。読み手 (radiusOf) が箱の大きさで解く)
      const vals = tokens(raw).map((t) => (/%$/.test(t) ? t : /%/.test(t) ? absoluteLengths(t, ctx) : `${+(lengthPx(t, { ...ctx, pct: undefined }) ?? 0).toFixed(4)}px`));
      return vals.length === 2 && vals[0] === vals[1] ? vals[0] : vals.join(' ');
    }
    case 'counter-reset':
    case 'counter-increment':
    case 'counter-set': {
      // 数の無い名前には既定の数を付ける (increment は 1、reset・set は 0。Chrome と同じ)
      if (lv === 'none') return 'none';
      const ts = tokens(raw);
      const out: string[] = [];
      for (let k = 0; k < ts.length; k++) {
        const name = ts[k];
        const hasNum = /^-?\d+$/.test(ts[k + 1] ?? '');
        out.push(`${name} ${hasNum ? ts[++k] : p === 'counter-increment' ? '1' : '0'}`);
      }
      return out.join(' ');
    }
    case 'content': {
      // 文字列は、エスケープを戻した字を、CSS の文字列の書き方で書き直す (CSSOM §2.1 serialize a string。Chrome と同じ)。
      // 読む側 (parseContent・unquote) は CSS のエスケープとして読むので、JSON の書き方 ("\n") にしない (「\A」が字「n」になる)
      if (/^(normal|none)$/.test(lv)) return lv;
      // (「\」と改行 (文字列を次の行へ続ける書き方) も、エスケープとして読む: [\s\S])
      return trimCss(raw).replace(/"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'/g, (_m, a?: string, b?: string) => serializeCssString(unescapeCss(a ?? b ?? '')));
    }
    case 'background-size': {
      // 層ごとの値 (コンマ区切り。Backgrounds 3 §2.1) は、層ごとに計算値にする
      const layers = splitTop(raw, ',');
      if (layers.length > 1) return layers.map((l) => computeKeyword(p, l, parent, ctx)).join(', ');
      // 長さは絶対の長さ (px) にする (Backgrounds 3 §2.9 の計算値は、指定のとおりの値の長さを絶対の長さにしたもの)。
      // em・rem などを残すと、読む側 (cssLen) が絶対の単位しか読まないので、大きさの指定が無いものとして画像本来の大きさで描いていた。
      // 百分率と auto・cover・contain はそのまま
      const ts = tokens(raw).map((t) => {
        if (/^(auto|cover|contain)$/i.test(t) || /%$/.test(t)) return t;
        // 百分率を含む calc() は、式の中の長さだけを絶対の長さにして、式のまま残す (読み手が、背景の領域の大きさで解く)
        if (/%/.test(t)) return absoluteLengths(t, ctx);
        const px = lengthPx(t, { ...ctx, pct: undefined });
        // calc() の負の結果は 0 に切り詰める (CSS Values 4 §10.12)
        return px !== undefined ? `${+Math.max(px, 0).toFixed(4)}px` : t;
      });
      // 1 つだけの大きさは、高さが auto (Chrome は「125% auto」と返す)
      return ts.length === 1 && !/^(auto|cover|contain)$/i.test(ts[0]) ? `${ts[0]} auto` : ts.join(' ');
    }
    case 'grid-template-columns':
    case 'grid-template-rows':
    case 'grid-auto-columns':
    case 'grid-auto-rows':
      // 計算値は、指定のまま、長さを絶対の長さにしたもの (CSS Grid 1 §7.2 の Computed value: “as specified, with lengths made absolute”)。
      // repeat()・minmax()・fit-content() の中の長さも。百分率・fr・語・線の名前はそのまま (読み手 gridTracks は px と百分率を読む)。
      // 列の大きさは負にならないので、min(10px, -5px) などの負の結果は 0px にする (CSS Grid 1 §7.2.1・CSS Values 4 §10.12。負のまま渡すと、
      // 読み手が負の大きさの無効な並びとして捨てる)
      return lv === 'none' ? 'none' : absoluteLengths(gridRepeatCounts(raw, ctx), ctx, true);
    case 'border-image-width':
    case 'border-image-outset':
      // 計算値は、長さを絶対の長さにしたもの (Backgrounds 3 §6.3・§6.4: “as specified, with lengths made absolute”)。数・百分率・auto はそのまま
      return absoluteLengths(raw, ctx);
    case 'box-shadow':
    case 'filter':
      // 計算値は、長さを絶対の長さにしたもの (Backgrounds 3 §6.1 の box-shadow: “any <length> made absolute”。Filter Effects 1 §5 の
      // filter: “as specified”、関数の中の長さは絶対の長さ)。em・calc() のままだと、読み手 (shadowsOf) が影を読めず、影が消えていた
      return lv === 'none' ? 'none' : absoluteLengths(raw, ctx);
    case 'background-image':
    case 'list-style-image':
      // 計算値の url は引用符で囲む。中身に " があれば ' で囲み (data:image/svg+xml,<svg xmlns="…"> など)、両方あれば " を %22 にする
      // (URL の中の " は %22 と同じ。RFC 3986 §2.1)。中の " を囲みの " のまま並べると、読み手が中身の途中で url() を閉じ、背景が描かれなかった
      return replaceUrls(raw, (u) => (!u.includes('"') ? `url("${u}")` : !u.includes("'") ? `url('${u}')` : `url("${u.replace(/"/g, '%22')}")`));
    case 'text-align':
      // match-parent: 親の計算値を継ぐ。親の start・end は、親の direction で left・right にする (Text 3 §6.1)
      if (lv === 'match-parent') {
        // 根元の要素では start
        if (!parent) return 'start';
        const pv = parent.v.get('text-align') ?? 'start';
        if (pv !== 'start' && pv !== 'end') return pv;
        const rtl = parent.v.get('direction') === 'rtl';
        return (pv === 'start') !== rtl ? 'left' : 'right';
      }
      return lv;
    case 'text-align-last':
      // match-parent (text-align の一括指定で li の既定の text-align: match-parent から入るものも): text-align と同じく、親の計算値を継ぎ、
      // 親の start・end は親の direction で left・right にする (Text 3 §6.1・§6.3)。根元の要素では初期値の auto
      if (lv === 'match-parent') {
        if (!parent) return 'auto';
        const pv = parent.v.get('text-align-last') ?? 'auto';
        if (pv !== 'start' && pv !== 'end') return pv;
        const rtl = parent.v.get('direction') === 'rtl';
        return (pv === 'start') !== rtl ? 'left' : 'right';
      }
      return lv;
    case 'display':
    case 'position':
    case 'float':
    case 'clear':
    case 'white-space':
    case 'text-wrap-mode':
    case 'text-wrap-style':
    case 'list-style-position':
    case 'font-style':
    case 'box-sizing':
    case 'border-collapse':
    case 'direction':
      return lv;
    default:
      return trimCss(raw);
  }
}

/** 負でない整数の読み方 (HTML 5.2 §2.4.4.2)。読めなければ undefined */
const nonNegInt = (v: string | null): number | undefined => {
  const m = /^[\t\n\f\r ]*\+?(\d+)/.exec(v ?? '');
  return m ? parseInt(m[1], 10) : undefined;
};
/** 寸法の値の読み方 (HTML 5.2 §2.4.4.6): 数の後ろの字は無視する。nonZero なら 0 を無視する */
const dimension = (v: string | null, nonZero = false): string | undefined => {
  const m = /^[\t\n\f\r ]*(\d+(?:\.\d*)?)(%)?/.exec(v ?? '');
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  if (nonZero && n === 0) return undefined;
  return m[2] ? `${n}%` : `${n}px`;
};
/** 旧来の色の値 (色の名前・#16 進)。先頭の # を省いた 6 桁の 16 進は # を付ける */
const legacyColor = (v: string | null): string | undefined => {
  const t = trimCss(v ?? '');
  if (!t || /^transparent$/i.test(t)) return undefined;
  return /^[0-9a-f]{6}$/i.test(t) ? `#${t}` : t;
};
/** 旧来の字の大きさ (font の size。HTML 5.2 §10.3.4) */
const legacyFontSize = (v: string | null): string | undefined => {
  const m = /^[\t\n\f\r ]*([+-]?)(\d+)/.exec(v ?? '');
  if (!m) return undefined;
  let n = parseInt(m[2], 10);
  if (m[1] === '+') n += 3;
  else if (m[1] === '-') n = 3 - n;
  n = Math.max(1, Math.min(7, n));
  return ['x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large'][n - 1];
};
/** 表の部品の、属する表 (table > tr > td、table > thead・tbody・tfoot > tr > td) */
const tableOfCell = (el: Element): Element | undefined => {
  const tr = el.parentElement;
  if (!tr || tr.localName !== 'tr') return undefined;
  const p = tr.parentElement;
  if (p?.localName === 'table') return p;
  if (p && /^(thead|tbody|tfoot)$/.test(p.localName) && p.parentElement?.localName === 'table') return p.parentElement;
  return undefined;
};

/** HTML の属性による指定 (HTML Living Standard §15.3・§15.4 の presentational hints)。後のものほど強い */
/** 文書の body (リンクの色の属性を読む。要素ごとに探さない) */
const BODY_OF = new WeakMap<Document, Element | null>();
function bodyOf(doc: Document | null | undefined): Element | null {
  if (!doc) return null;
  let b = BODY_OF.get(doc);
  if (b === undefined) BODY_OF.set(doc, (b = doc.getElementsByTagName('body')[0] ?? null));
  return b;
}
/**
 * SVG の表示の属性のうち、文書の中の <svg> に渡す性質のもの (SVG 2 §6.6 の表: SVG の名前空間のどの要素にも書ける。
 * fill は、アニメーションの要素では別の意味の属性なので除く)。値は性質の値として読む (!important の付いた値は読めない値)
 */
function svgPresentation(el: Element): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const anim = SVG_ANIMATION.test((el.localName ?? el.nodeName).toLowerCase());
  for (const p of SVG_PRESENTATION_ATTRS) {
    const v = el.getAttribute(p);
    if (v !== null && trimCss(v) && !(anim && p === 'fill')) out.push([p, v]);
  }
  return out;
}
function presentational(el: Element, quirks = false): Array<[string, string]> {
  const n = (el.localName ?? el.nodeName).toLowerCase();
  const out: Array<[string, string]> = [];
  const at = (a: string) => el.getAttribute(a);
  const ci = (a: string) => {
    const v = at(a);
    return v === null ? undefined : trimCss(v).toLowerCase();
  };
  const setDim = (prop: string, a: string, nonZero = false) => {
    const v = dimension(at(a), nonZero);
    if (v) out.push([prop, v]);
  };
  const tablePart = /^(table|thead|tbody|tfoot|tr|td|th)$/.test(n);
  // 幅と高さ (table の width と td・th の width・height は 0 を無視する。§15.3.8)
  if (/^(img|video|canvas|iframe|embed|object)$/.test(n)) {
    setDim('width', 'width');
    setDim('height', 'height');
  } else if (n === 'table') {
    setDim('width', 'width', true);
    setDim('height', 'height');
  } else if (n === 'td' || n === 'th') {
    setDim('width', 'width', true);
    setDim('height', 'height', true);
  } else if (n === 'col') setDim('width', 'width');
  else if (/^(thead|tbody|tfoot|tr)$/.test(n)) setDim('height', 'height');
  else if (n === 'hr') setDim('width', 'width');
  // align
  const align = ci('align');
  // 表のセル・行の align は、Chrome と同じく -webkit-left などにする (htmlImport は接頭辞を除いて読む)
  const part = /^(td|th|tr|thead|tbody|tfoot|col|colgroup)$/.test(n);
  if (align) {
    if (part) {
      // absmiddle は text-align: center だけ。center・middle・left・right は子孫の箱もそろえる (-webkit-*)
      const a = align === 'middle' ? 'center' : align;
      if (/^(left|right|center)$/.test(a)) out.push(['text-align', `-webkit-${a}`]);
      else if (a === 'absmiddle') out.push(['text-align', 'center']);
      else if (a === 'justify') out.push(['text-align', 'justify']);
    } else if (/^(p|h[1-6])$/.test(n)) {
      if (/^(left|right|center|justify)$/.test(align)) out.push(['text-align', align]);
    } else if (n === 'div') {
      // 子孫の箱もそろえる (表の部品と同じ)
      const a = align === 'middle' ? 'center' : align;
      if (/^(left|right|center)$/.test(a)) out.push(['text-align', `-webkit-${a}`]);
      else if (a === 'justify') out.push(['text-align', 'justify']);
    } else if (n === 'caption') {
      if (align === 'bottom') out.push(['caption-side', 'bottom']);
    } else if (n === 'table') {
      if (align === 'left' || align === 'right') out.push(['float', align]);
      else if (align === 'center') out.push(['margin-inline-start', 'auto'], ['margin-inline-end', 'auto']);
    } else if (/^(img|embed|iframe|object)$/.test(n)) {
      if (align === 'left' || align === 'right') out.push(['float', align]);
      else {
        // center・middle は「要素の中央を親の基線に」(CSS の値に無いので middle で代える)
        const VA = { __proto__: null, top: 'top', baseline: 'baseline', texttop: 'text-top', absmiddle: 'middle', abscenter: 'middle', bottom: 'bottom', center: 'middle', middle: 'middle' } as unknown as Record<string, string>;
        if (VA[align]) out.push(['vertical-align', VA[align]]);
      }
    } else if (n === 'hr') {
      if (align === 'left') out.push(['margin-left', '0'], ['margin-right', 'auto']);
      else if (align === 'right') out.push(['margin-left', 'auto'], ['margin-right', '0']);
      else if (align === 'center') out.push(['margin-left', 'auto'], ['margin-right', 'auto']);
    }
  }
  const valign = ci('valign');
  if (valign && /^(thead|tbody|tfoot|tr|td|th)$/.test(n) && /^(top|middle|bottom|baseline)$/.test(valign)) out.push(['vertical-align', valign]);
  // 背景 (表の部品・body)
  if (tablePart || n === 'body') {
    const bg = legacyColor(at('bgcolor'));
    if (bg) out.push(['background-color', bg]);
    const im = at('background');
    // CSS の文字列に入れる (CSS Syntax 3 §4.3.5: \ と " はエスケープする)。タブ・改行は URL の解析で取り除かれる文字 (URL Standard §4.4) なので、先に取り除く
    if (im && trimCss(im)) out.push(['background-image', `url("${trimCss(im).replace(/[\t\n\r]/g, '').replace(/[\\"]/g, '\\$&')}")`]);
  }
  if (n === 'table') {
    const cs = nonNegInt(at('cellspacing'));
    if (cs !== undefined) out.push(['border-spacing', `${cs}px`]);
    const bc = legacyColor(at('bordercolor'));
    if (bc) out.push(['border-color', bc]);
    const b = at('border');
    if (b !== null) {
      // 読めなければ 1px。0 でなければ outset
      const w = nonNegInt(b) ?? 1;
      out.push(['border-width', `${w}px`]);
      if (w !== 0) out.push(['border-style', 'outset']);
    }
    const rules = ci('rules');
    if (rules && /^(none|groups|rows|cols|all)$/.test(rules)) out.push(['border-style', 'hidden'], ['border-collapse', 'collapse']);
    const FRAME = { __proto__: null, void: 'hidden', above: 'outset hidden hidden hidden', below: 'hidden hidden outset hidden', hsides: 'outset hidden outset hidden', lhs: 'hidden hidden hidden outset', rhs: 'hidden outset hidden hidden', vsides: 'hidden outset', box: 'outset', border: 'outset' } as unknown as Record<string, string>;
    const frame = ci('frame');
    if (frame && FRAME[frame]) out.push(['border-style', FRAME[frame]]);
  }
  if (n === 'td' || n === 'th') {
    const t = tableOfCell(el);
    if (t) {
      const b = t.getAttribute('border');
      if (b !== null && (nonNegInt(b) ?? 1) !== 0) out.push(['border-width', '1px'], ['border-style', 'inset']);
      const rulesAttr = t.getAttribute('rules');
      const rules = rulesAttr === null ? undefined : trimCss(rulesAttr).toLowerCase();
      if (rules === 'none' || rules === 'groups' || rules === 'rows') out.push(['border-width', '1px'], ['border-style', 'none']);
      // cols: 行の向きの両側だけ実線 (左右どちらも同じなので物理の名前で書く)
      else if (rules === 'cols') out.push(['border-width', '1px'], ['border-style', 'none solid']);
      else if (rules === 'all') out.push(['border-width', '1px'], ['border-style', 'solid']);
    }
    // cellpadding は、その表のセルの padding
    let tb: Element | null = el.parentElement;
    while (tb && tb.localName !== 'table') tb = tb.parentElement;
    const cp = nonNegInt(tb?.getAttribute('cellpadding') ?? null);
    if (cp !== undefined) out.push(['padding', `${cp}px`]);
    if (el.hasAttribute('nowrap')) {
      // 互換モード: width 属性が長さ (百分率でない) なら、nowrap を打ち消す (§15.3.8)
      const w = dimension(at('width'), true);
      out.push(['white-space', quirks && w && !w.endsWith('%') ? 'normal' : 'nowrap']);
    }
  }
  // rules=groups・rows の、行グループ・列グループ・行の罫線
  const ptab = el.parentElement?.localName === 'table' ? el.parentElement : el.parentElement?.parentElement?.localName === 'table' && n === 'tr' && /^(thead|tbody|tfoot)$/.test(el.parentElement.localName) ? el.parentElement.parentElement : undefined;
  const prulesAttr = ptab?.getAttribute('rules');
  const prules = prulesAttr == null ? undefined : trimCss(prulesAttr).toLowerCase();
  if (prules === 'groups' && el.parentElement === ptab) {
    if (/^(thead|tbody|tfoot)$/.test(n)) out.push(['border-top-width', '1px'], ['border-top-style', 'solid'], ['border-bottom-width', '1px'], ['border-bottom-style', 'solid']);
    else if (n === 'colgroup') out.push(['border-left-width', '1px'], ['border-left-style', 'solid'], ['border-right-width', '1px'], ['border-right-style', 'solid']);
  }
  if (prules === 'rows' && n === 'tr') out.push(['border-top-width', '1px'], ['border-top-style', 'solid'], ['border-bottom-width', '1px'], ['border-bottom-style', 'solid']);
  if (n === 'body') {
    const m = (a: string[]) => {
      for (const x of a) {
        if (!el.hasAttribute(x)) continue;
        const v = nonNegInt(el.getAttribute(x));
        return v === undefined ? '8px' : `${v}px`;
      }
      return undefined;
    };
    const MS: Array<[string, string[]]> = [
      // 上下は marginheight・topmargin、左右は marginwidth・leftmargin (§15.3.2。bottommargin・rightmargin は読まない)
      ['margin-top', ['marginheight', 'topmargin']],
      ['margin-right', ['marginwidth', 'leftmargin']],
      ['margin-bottom', ['marginheight', 'topmargin']],
      ['margin-left', ['marginwidth', 'leftmargin']],
    ];
    for (const [p, a] of MS) {
      const v = m(a);
      if (v) out.push([p, v]);
    }
    const tc = legacyColor(at('text'));
    if (tc) out.push(['color', tc]);
  }
  // body の link: 未訪問のリンクの色 (訪問済みのリンクは無い)
  if ((n === 'a' || n === 'area') && el.hasAttribute('href')) {
    const lc = legacyColor(bodyOf(el.ownerDocument)?.getAttribute('link') ?? null);
    if (lc) out.push(['color', lc]);
  }
  if (n === 'font') {
    const c = legacyColor(at('color'));
    if (c) out.push(['color', c]);
    const f = at('face');
    if (f) out.push(['font-family', f]);
    const sz = legacyFontSize(at('size'));
    if (sz) out.push(['font-size', sz]);
  }
  if (n === 'br') {
    const c = ci('clear');
    if (c === 'left' || c === 'right') out.push(['clear', c]);
    else if (c === 'all' || c === 'both') out.push(['clear', 'both']);
  }
  if (n === 'pre' && el.hasAttribute('wrap')) out.push(['white-space', 'pre-wrap']);
  if (/^(img|embed|object)$/.test(n)) {
    const hs = dimension(at('hspace'));
    if (hs) out.push(['margin-left', hs], ['margin-right', hs]);
    const vs = dimension(at('vspace'));
    if (vs) out.push(['margin-top', vs], ['margin-bottom', vs]);
  }
  if (n === 'img' || n === 'object') {
    const bw = nonNegInt(at('border'));
    if (bw !== undefined && bw > 0) out.push(['border-width', `${bw}px`], ['border-style', 'solid']);
  }
  // iframe の frameborder: 整数として読んで 0 か読めないなら、罫線の太さを 0 (§15.4.3)
  if (n === 'iframe' && el.hasAttribute('frameborder')) {
    const fb = /^[\t\n\f\r ]*([+-]?\d+)/.exec(at('frameborder') ?? '');
    if (!fb || parseInt(fb[1], 10) === 0) out.push(['border-width', '0']);
  }
  if (n === 'hr') {
    const col = legacyColor(at('color'));
    const solid = !!col || el.hasAttribute('noshade');
    if (solid) out.push(['border-style', 'solid']);
    const size = nonNegInt(at('size'));
    if (size !== undefined) {
      if (solid) out.push(['border-width', `${size / 2}px`]);
      else if (size === 1) out.push(['border-bottom-width', '0']);
      else if (size > 1) out.push(['height', `${size - 2}px`]);
    }
    if (col) out.push(['color', col]);
  }
  // リストの type (ol と li の数の種類は大文字小文字を区別する)
  const typeAttr = at('type');
  const type = typeAttr === null ? undefined : trimCss(typeAttr);
  if (type !== undefined && (n === 'ol' || n === 'li')) {
    const OL = { __proto__: null, '1': 'decimal', a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman' } as unknown as Record<string, string>;
    if (OL[type]) out.push(['list-style-type', OL[type]]);
  }
  if (type !== undefined && (n === 'ul' || n === 'li') && /^(none|disc|circle|square)$/i.test(type)) out.push(['list-style-type', type.toLowerCase()]);
  return out;
}

/**
 * CSS 2.1 §15.6 の bolder・lighter: 書体にある太さ (weights) のうち、継承した太さより濃い (淡い) 次の太さ。無ければ、数値で次の太さ
 * (100 刻み。900 より濃く、100 より淡くはしない)
 */
export function relativeWeightCss21(weights: number[], parentWeight: number, kind: 'bolder' | 'lighter'): number {
  const sorted = [...new Set(weights)].sort((a, b) => a - b);
  if (kind === 'bolder') return sorted.find((w) => w > parentWeight) ?? Math.min(900, Math.floor(parentWeight / 100) * 100 + 100);
  return [...sorted].reverse().find((w) => w < parentWeight) ?? Math.max(100, Math.ceil(parentWeight / 100) * 100 - 100);
}

/**
 * CSS の文字列 (か parseCss で読んだもの) の @font-face の規則から、書体の名前 (小文字) ごとの太さの一覧を集める
 * (規則は parseCss で読む: 注釈・@media・@supports・@layer の中も読み、太さの範囲は parseCss の登録する太さにする)
 */
export function fontFaceWeights(css: string | ParsedCss): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const f of (typeof css === 'string' ? parseCss(css) : css).fontFaces) {
    const fam = f.family.toLowerCase();
    if (fam) out.set(fam, [...(out.get(fam) ?? []), f.weight]);
  }
  return out;
}

// 入力の名前 (プロパティ・値・属性の値) で引く定数の表は、原型を持たないものにする: 原型があると、constructor・__proto__・toString などの名前で
// Object.prototype の関数を拾い、30 バイトほどの入力 (p { constructor: 1 }) で、文書の全体が TypeError で組めなくなる
for (const t of [PROPS, SVG_STYLE_PROPS, SVG_STYLE_KEYWORDS, KEYWORDS]) Object.setPrototypeOf(t, null);

/** 性質の表の名前の全部 (試験で、カスケードの再利用の計算値を、全部の性質で比べる) */
export const CASCADE_PROPERTY_NAMES: readonly string[] = Object.keys(PROPS);
