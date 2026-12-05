/**
 * fontManager — TTF/OTF を 1 回だけ fetch し、
 *   ・Canvas 用: FontFace として document.fonts に登録
 *   ・PDF 用  : 生の ArrayBuffer (pdfFont.ts で埋め込み)
 *   ・組版用  : fontkit でパースしたメトリクス (em 内ベースライン位置・字形の有無)
 * を同一バイト列から作る。Canvas と PDF が「同じフォントファイル」を見るため、
 * 文字幅の食い違いが原理的に発生しない。
 */
import { trimCss } from './whitespace';
import { memoryRuntime } from './memoryEstimate';
import { limitsKey } from './limits';
import { extractFromCollection, isCollection } from './fontLoader';
import { toSfnt } from './webFont';
import { messageLang, msg } from './messages';
import { patchFontkitShaping } from './fontkitShaping';
import { patchFontkitCffFlex } from './fontkitCffFlex';
import { FONT_NOTICE, checkFontFile, dropTables, patchFontkitCffBudget, probeFont } from './fontSanity';
import { colorFontOf, orderByPresentation, prepareColorFont, presentationOf } from './colorGlyph';
import { instantiateFont, readVariationInfo, staticCff2ToCff, variationNamePrefix, type VariationInfo } from './fontInstancer';
import { splitVariation, variationNumber as num, variationSuffix, type VariationRequest } from './fontVariation';
import * as fontkit from 'fontkit';
import type { Font as FkFont } from './fontkitTypes';
import type { FontSpec } from './types';
import { diag, type DiagnosticCode, type Diagnostic } from './diagnostics';
import { KumioriFontError } from './errors';
import { rejoin, thisCall } from './callContext';
import { classifyFontKind, kindRank } from './fontKind';
import type { SystemFontKind } from './types';

export interface LoadedFont {
  key: string;
  family: string;
  weight: number;
  /** PDF 埋め込み用 */
  buffer: ArrayBuffer;
  /** Canvas 用 (ブラウザ環境のみ) */
  face?: FontFace;
  /** fontkit パース結果 (字形有無・メトリクス) */
  fk: FkFont;
  unitsPerEm: number;
  /** em ボックス上端からベースラインまでの距離 / em (既定 0.88) */
  baselineRatio: number;
  /** 書体の上下の高さの差 (hhea の ascent − descent の大きさ) / em。字ごとの行の高さの割り振り (fontLineMetrics) に使う */
  ascentMinusDescent: number;
  /** 書体の上の高さ・下の深さ (hhea の ascent・descent の大きさ) / em。XSL の text-altitude・text-depth (use-font-metrics) */
  ascent?: number;
  descent?: number;
  /** 書体の勧める行間 (hhea の lineGap) / em。負の値は 0 にする (CSS Inline 3 §3.2.2)。line-height: normal の行の高さに使う */
  lineGap?: number;
  /**
   * line-height: normal の行の高さを、書体の上下と行間 (ascent + descent + lineGap) から決める書体: HTML の @font-face で読み込んだ書体と、
   * fonts の選択肢・CLI の --font で足した書体 (fontMapping.ts の htmlNormalLineHeight が値を返す書体)。
   * 付いていない書体 (既定の書体) の normal は、書体の値を使わず、字の大きさの 1.2 倍 (htmlImport.ts)。代わりの書体として使われたときも、
   * 行の高さに数えない (normalLineBounds)
   */
  metricsLineHeight?: boolean;
  /**
   * 上の高さ・下の深さ・行間 (ascent・descent・lineGap) を、@font-face の ascent-override・descent-override・line-gap-override
   * (CSS Fonts 4 §4.11) で置き換えた書体。行内の箱の上下 (inlineAreaMetrics) も、置き換えた値で決める
   */
  metricsOverride?: true;
  /** name 表の PostScript 名 (nameID 6)・完全な名前 (nameID 4)。uniqueName で探す */
  postscriptName?: string;
  fullName?: string;
  /**
   * 可変フォント (OpenType Font Variations) の元の書体のとき: 軸・@font-face の記述子・作った実体。
   * この書体そのもの (buffer・fk) は既定の形 (default instance)。軸の値の違う形は、実体 (instanceOf を持つ LoadedFont) を作って使う
   */
  variable?: {
    info: VariationInfo;
    face: FaceDescriptors;
    /** 作った実体 (太さと軸の値ごとに 1 つ) */
    instances: Map<string, LoadedFont>;
    /** 実体を作れなかった (CFF2 の字形を読めないなど)。知らせを 1 度出して、以後は既定の形 (この書体そのもの) を返す */
    failed?: boolean;
  };
  /** 可変フォントの実体のとき: 元の書体と、軸の値 (札 → 値)。slanted は、傾きを軸 (slnt・ital) で付けた (描くときに傾けない) */
  instanceOf?: { master: LoadedFont; coords: Record<string, number>; slanted?: boolean };
  /** Canvas の ctx.font に書くファミリー名 (実体をブラウザに登録したとき。無ければ family) */
  cssFamily?: string;
  /**
   * 遅延の登録 (registerBuffer の lazy。TTC の中の書体): buffer・fk は、初めて触れたときに、登録のときと同じ下ごしらえで作る
   * (TTC の書体は、表を共有していても、取り出すと書体ごとに表を写すので、使わない書体の写しと解析の分のメモリを使わない)。
   * done は作ったか。作るまでは、字の有無・OS/2 などの表は view (TTC のまま開いた fontkit の書体。写さない) で見る (fontTables)。
   * color は色つきの表を持つか (colorFontOf が、作らずに答える)。token は書体の組の印の、ファイルの代わり (signature)
   */
  lazy?: { view: FkFont; done: boolean; color: boolean; token: object };
  /**
   * 書体そのものの傾き (斜体・斜めの書体のファイル。立体は undefined)。CSS Fonts 4 §5.2 の font-style の照合で選ぶ。
   * この書体で組んだ字は、描くときに傾けない (字の送りも、この書体のもの)
   */
  style?: FaceStyle;
  /** 書体そのものの幅 (百分率。CSS Fonts 4 §2.3 の表。標準の幅 100 は undefined)。§5.2 の font-width (font-stretch) の照合で選ぶ */
  width?: number;
  /**
   * 傾き・幅を持つ書体の、ファミリー名 (照合のときの名前)。このとき family は、ファミリー名に、その書体だけを指す印
   * (fontVariation.ts の variationSuffix: `{wdth=75,ital=1}`) を付けた名前で、family と weight で引き直すと同じ書体になる
   * (組んだ結果の GlyphArea.fontFamily に入る名前)
   */
  baseFamily?: string;
}

/** 書体そのものの傾き: 斜体 (italic) か、立体を傾けた形の書体 (oblique) */
export type FaceStyle = 'italic' | 'oblique';

/** 書体の登録のときに渡す、書体そのものの形 (傾き・幅)。省いたものは、立体・標準の幅 */
export interface FaceShape {
  style?: FaceStyle;
  /** 幅 (百分率。100 は標準) */
  width?: number;
}

/** 書体の、照合のときのファミリー名 (傾き・幅の印を外した名前) */
const groupOf = (f: Pick<LoadedFont, 'family' | 'baseFamily'>) => f.baseFamily ?? f.family;

/** OS/2 の usWidthClass (1〜9) → 幅の百分率 (CSS Fonts 4 §2.3 の表の値。OpenType の OS/2 の usWidthClass の表と同じ) */
const WIDTH_CLASS_PERCENT = [50, 62.5, 75, 87.5, 100, 112.5, 125, 150, 200];

/**
 * 書体の登録のときに渡す、@font-face の記述子 (CSS Fonts 4 §4.4・§4.7・§4.6 の、可変フォントに関わるもの)。
 * 省いた書体 (fonts の選択肢・--font で読み込んだ書体) は、入っている書体として、軸の範囲の全体を使う
 */
export interface FaceDescriptors {
  /** font-weight の範囲。'auto' (記述子が無い) は、選ぶときは登録の太さ (400)、軸の値は制限しない (§4.4) */
  weight?: [number, number] | 'auto';
  /** font-width (font-stretch) の範囲 (百分率)。'auto' は制限しない */
  width?: [number, number] | 'auto';
  /** font-style: oblique <角度>{1,2} の範囲 (度。時計回りが正)。slnt の軸の値を、この範囲に収める。省くと制限しない */
  oblique?: [number, number];
  /** font-variation-settings の記述子 (札 → 値) */
  settings?: Record<string, number>;
  /** font-named-instance の記述子 (名前つきの実体の名前) */
  namedInstance?: string;
}

/**
 * 範囲つきの書体の組 (FontManager.defineRanged) の face の 1 つ: 登録した書体名と、受け持つ字の範囲 (無ければすべての字)。
 * same は、記述子の組 (太さ・範囲) が同じ @font-face の、後の定義に付ける (CSS Fonts 4 §4.5・§5.2: 同じ記述子の face は 1 つの組
 * (composite face) になり、後に定義したものから字ごとに調べる): family は先の定義の書体名、weight はその太さ。
 * 太さの照合 (§5.2) は先の定義のファミリーの中で行い、その太さが選ばれる指定のときだけ、この face を調べる
 */
export interface RangedFace {
  family: string;
  ranges?: Array<[number, number]>;
  same?: { family: string; weight: number; style?: FaceStyle; width?: number };
}

const keyOf = (family: string, weight: number) => `${family}@${weight}`;

/**
 * 書体のファイルそのものの太さ・傾き (OpenType の OS/2 の表の usWeightClass と fsSelection の斜体の印。OS/2 が無ければ head の macStyle)。
 * WOFF・WOFF2 は sfnt に戻し、書体の集まりは最初の書体を読む (registerBuffer と同じ)。sfnt は、戻した書体のファイル (登録にそのまま渡せる)。
 * weight は 1〜1000 の値だけ (CSS Fonts 4 §2.2 の font-weight の範囲。外の値・表の無い書体・読めないファイルは undefined)。
 * variable は、可変フォント (fvar の表を持つ) か。
 * style は、書体そのものの傾き: fsSelection のビット 9 (OBLIQUE) があれば oblique、ビット 0 (ITALIC) があれば italic。
 * OS/2 の無い書体は、head の macStyle の斜体の印か、post の italicAngle が 0 でないとき italic。立体は undefined。
 * width は、幅の百分率 (OS/2 の usWidthClass を CSS Fonts 4 §2.3 の表で読み替えた値。標準の幅 (5)・表の無い書体は undefined)
 */
export function fontFileStyle(buffer: ArrayBuffer): { sfnt: ArrayBuffer; weight?: number; italic: boolean; variable: boolean; style?: FaceStyle; width?: number } {
  let sfnt = buffer;
  const none = { sfnt, italic: false, variable: false };
  try {
    sfnt = toSfnt(buffer);
    if (isCollection(sfnt)) sfnt = extractFromCollection(sfnt, 0);
    const v = new DataView(sfnt);
    const tables = new Map<string, number>();
    for (let i = 0, n = v.getUint16(4); i < n; i++) {
      const rec = 12 + i * 16;
      tables.set(String.fromCharCode(v.getUint8(rec), v.getUint8(rec + 1), v.getUint8(rec + 2), v.getUint8(rec + 3)), v.getUint32(rec + 8));
    }
    const os2 = tables.get('OS/2');
    const head = tables.get('head');
    const w = os2 !== undefined ? v.getUint16(os2 + 4) : undefined;
    // fsSelection (OS/2 の 62 バイト目) のビット 0 が ITALIC。OS/2 が無ければ、head の macStyle (44 バイト目) のビット 1
    const italic = os2 !== undefined ? (v.getUint16(os2 + 62) & 1) !== 0 : head !== undefined ? (v.getUint16(head + 44) & 2) !== 0 : false;
    const post = tables.get('post');
    // fsSelection のビット 9 が OBLIQUE (OS/2 の版 4 から)。post の italicAngle (4 バイト目からの 16.16 の固定小数) は、OS/2 の無い書体のときだけ見る
    const oblique = os2 !== undefined && (v.getUint16(os2 + 62) & 0x200) !== 0;
    const slanted = italic || (os2 === undefined && post !== undefined && v.getInt32(post + 4) !== 0);
    const style: FaceStyle | undefined = oblique ? 'oblique' : slanted ? 'italic' : undefined;
    const wc = os2 !== undefined ? v.getUint16(os2 + 6) : 5;
    const width = wc >= 1 && wc <= 9 && wc !== 5 ? WIDTH_CLASS_PERCENT[wc - 1] : undefined;
    return { sfnt, ...(w !== undefined && w >= 1 && w <= 1000 ? { weight: w } : {}), italic, variable: tables.has('fvar'), ...(style ? { style } : {}), ...(width !== undefined ? { width } : {}) };
  } catch {
    return { ...none, sfnt };
  }
}

/** OS/2 の typo の上下 (sTypoAscender − sTypoDescender) が、ちょうど 1em を成す書体か (Noto CJK などの和文の書体: 字の枠 = em の箱) */
function typoSpansEm(fk: LoadedFont['fk']): { typoAscender: number; typoDescender: number } | undefined {
  const upm = fk.unitsPerEm || 1000;
  const os2 = (fk as unknown as { 'OS/2'?: { typoAscender: number; typoDescender: number } })['OS/2'];
  return os2 && Math.abs(os2.typoAscender - os2.typoDescender - upm) < upm * 0.02 ? os2 : undefined;
}

/**
 * 行内の箱の内容の領域 (CSS 2.1 §10.6.1・CSS Inline 3 §6.4) に使う、書体の上の高さ・下の深さ (em に対する比)。
 * CSS Inline 3 §3.2.1 は、書体の ascent・descent の出どころを決めていない (注記は OS/2 の sTypoAscender・sTypoDescender を勧める)。
 *  - OS/2 の typo の上下が 1em を成す書体 (和文の書体): その値 (字の枠 = em の箱。行の中の基線の位置 baselineRatio と同じ決め方)
 *  - ほかの書体: hhea の ascent・descent (USE_TYPO_METRICS の書体では OS/2 の typo の値と同じ。Chromium が使う値)。
 *    typo の値が字の上下より小さい書体 (Tinos は 0.693・0.216 で、和文の字の枠より低い) があるので、typo の値は使わない
 */
export function inlineAreaMetrics(font: Pick<LoadedFont, 'fk' | 'lazy' | 'baselineRatio' | 'ascent' | 'descent' | 'metricsOverride'>): { ascent: number; descent: number } {
  if (font.metricsOverride && font.ascent !== undefined && font.descent !== undefined) return { ascent: font.ascent, descent: font.descent };
  if (typoSpansEm(fontTables(font))) return { ascent: font.baselineRatio, descent: 1 - font.baselineRatio };
  return { ascent: font.ascent ?? font.baselineRatio, descent: font.descent ?? 1 - font.baselineRatio };
}

/** fontkit で読んだ書体から、組版で使う寸法 (registerBuffer と、可変フォントの実体で同じ計算) */
function fontMetricsOf(fk: LoadedFont['fk']): Pick<LoadedFont, 'unitsPerEm' | 'baselineRatio' | 'ascentMinusDescent' | 'ascent' | 'descent' | 'lineGap'> {
  const upm = fk.unitsPerEm || 1000;
  // OS/2 typo メトリクスが ちょうど 1em を成すフォント (Noto CJK 等) は ideographic em ボックスと一致する
  const os2 = (fk as unknown as { 'OS/2'?: { typoAscender: number; typoDescender: number } })['OS/2'];
  let baselineRatio = 0.88;
  if (typoSpansEm(fk)) {
    baselineRatio = os2!.typoAscender / upm;
  } else if (typeof os2?.typoAscender !== 'number' && typeof fk.ascent === 'number' && typeof fk.descent === 'number' && fk.ascent > 0) {
    // OS/2 の表 (typo の値) の無い書体 (古い TrueType): hhea の上下 (A・D) で、CSS 2.1 §10.8.1 と同じ基準線の位置にする。
    // 行の上端から基準線までは 半行間 + A = LH/2 + (A − D)/2 なので、em の箱では比 0.5 + (A − D)/2 (em) に当たる
    baselineRatio = 0.5 + (fk.ascent + fk.descent) / (2 * upm);
  }
  const asc = Math.abs(fk.ascent ?? upm * 0.88) / upm;
  const desc = Math.abs(fk.descent ?? upm * 0.12) / upm;
  // 行間 (line gap) は 0 を下限にする (CSS Inline 3 §3.2.2: 負の line gap は 0 として扱う)
  const gap = Math.max((fk as unknown as { lineGap?: number }).lineGap ?? 0, 0) / upm;
  return { unitsPerEm: upm, baselineRatio, ascentMinusDescent: asc - desc, ascent: asc, descent: desc, lineGap: gap };
}

/**
 * CSS の行の中の基線の位置: 行内の箱 (高さ = line-height) の中で、字の大きさの箱 (高さ 1em。上下に半行間 (line-height − 1em) / 2 ずつ) の
 * 上端から基線までの長さ (em に対する比)。HTML の行 (ResolvedStyle.fontBaseline) が、最初に使える書体の値で使う。
 *
 * CSS Inline 3 §5.3 (Working Draft 2024-12-18。https://www.w3.org/TR/2024/WD-css-inline-3-20241218/ 、2026-11-11 取得):
 * 行間 L = line-height − (A + D) の半分ずつを、最初に使える書体の A の上と D の下に足す (A′ = A + L/2、D′ = D + L/2。L は負にもなる)。
 * 行内の箱の上端から基線までは A′ = (line-height + A − D) / 2 = 半行間 (line-height − 1em) / 2 + (0.5 + (A − D) / 2) em。
 * CSS 2.1 §10.8.1 も同じ式 (A′ = A + L/2)。A・D は書体の ascent・descent (§3.2.1: 書体全体の値で、出どころは決めていない。
 * 注記は OS/2 の sTypoAscender・sTypoDescender を勧め、無ければ hhea)。ここでは hhea の ascent・descent を使う: line-height: normal の
 * 行の高さ (fontMapping.ts の htmlNormalLineHeight・下の normalLineBounds) と同じ値で、ブラウザー (Chromium) もこの値で基線を置く。
 * 書体の上下が分からなければ、em の箱の比 (baselineRatio)
 */
export function cssBaselineRatio(font: Pick<LoadedFont, 'ascent' | 'descent' | 'baselineRatio'>): number {
  return font.ascent !== undefined && font.descent !== undefined ? 0.5 + (font.ascent - font.descent) / 2 : font.baselineRatio;
}

/**
 * line-height: normal の行内の箱の中の、代わりの書体 (最初に使える書体でない書体) の字が、行の高さに求める基線の上・下 (em に対する比)。
 *
 * CSS Inline 3 §5.3 (Working Draft 2024-12-18): 計算値が normal の行内の箱の layout bounds は、中の字すべてを囲む
 * (字ごとの A のいちばん高い所から、D のいちばん深い所まで。1 つの箱の字が別々の書体から来て、A・D が字ごとに違うことがあると注にある)。
 * A・D は、その字の書体の上の高さ・下の深さ。
 * normal のときは、書体の行間 (line gap) を半分ずつ A・D に足してよい (同じ節)。§5.1 の注・§6.4 の注も、代わりの書体の値が
 * normal の行の箱の大きさに効くと書く。CSS 2.1 §10.8.1 も、字ごとに A・D を決めるとする。
 * normal でないときは、最初に使える書体の値だけで決める (§5.3) ので、この関数は使わない。
 *
 *  - font が書体の値から決める書体 (metricsLineHeight): 上 = ascent + lineGap / 2、下 = descent + lineGap / 2 (hhea の値。fontMapping.ts の
 *    htmlNormalLineHeight が、最初に使える書体の normal を決めるのと同じ値)。行の中の基線も、最初に使える書体の同じ値 (ascent・descent) で
 *    置いてある (cssBaselineRatio) ので、そのまま基線の上・下になる (基線を字の枠の位置に置くアンテナハウス互換の行では、
 *    呼ぶ側が、基線のずれの分を足し引きする: inlineFlatten.ts の fallbackNormalOf)
 *  - 既定の書体 (metricsLineHeight の無い書体): undefined (数えない)。既定の書体の normal は、書体の値でなく字の大きさの 1.2 倍と決めてあり
 *    (CSS 2.1 §10.8.1 の勧める 1.0〜1.2。最初に使える書体が既定の書体のとき)、書体の値 (Noto Serif JP は 1.437) を持ち込むと、
 *    読み込んだ欧文の書体 + 既定の和文の書体で組む文書の行送りが広く変わる。行は、最初に使える書体の高さのまま (これまでと同じ)。
 *    ただし allFonts (ブラウザの既定のスタイル。TextStyle.normalLineHeightAllFonts) のときは、既定の書体も書体の値で数える
 *    (既定の書体の normal も書体の値で決めるので。Chromium と同じ)
 *  - 縦書き (vertical): 字は中央の基線にそろう (CSS Writing Modes 4 §4.2) ので、行の高さ (ascent + descent + lineGap) を半分ずつ
 */
export function normalLineBounds(font: Pick<LoadedFont, 'ascent' | 'descent' | 'lineGap' | 'metricsLineHeight' | 'instanceOf'>, vertical: boolean, allFonts = false): { above: number; below: number } | undefined {
  if ((!allFonts && !(font.instanceOf?.master ?? font).metricsLineHeight) || font.ascent === undefined || font.descent === undefined) return undefined;
  const gap = font.lineGap ?? 0;
  const a = font.ascent + gap / 2;
  const d = font.descent + gap / 2;
  return vertical ? { above: (a + d) / 2, below: (a + d) / 2 } : { above: a, below: d };
}

/**
 * 書体のファイルの下ごしらえ (registerBuffer の初め: WOFF・WOFF2 の戻し、集まりからの取り出し、表の目録の確かめ、可変でない CFF2 の作り直し) の結果。
 * どれもファイルの中身だけで決まるので、同じ中身のファイルには同じ結果を使い回す (FontPrepCache)。知らせの文は書体の名前を含むので、
 * 名前を入れる前の中身 (repaired・cff2Error) を持ち、登録のたびに、その登録の名前で知らせ直す
 */
interface PreparedFont {
  buffer: ArrayBuffer;
  /** 表の確かめで直したこと (checkFontFile の notes) */
  repaired: string[];
  /** CFF2 の輪郭を CFF にできなかった理由 */
  cff2Error?: string;
  /** 可変でない CFF2 の書体を、静的な CFF に作り直した (遅延の登録にしない) */
  rebuilt?: true;
}

/**
 * 書体のファイルの下ごしらえの覚え。鍵は、ファイルの長さと中身の短いハッシュ。当たったら、覚えた元の中身とバイトごとに比べて確かめる
 * (ハッシュの衝突で別の書体を使わない)。元の中身は写して持つ (渡したバッファを、使う側が後で書き換えても、覚えは変わらない)。
 * 器 (createTypesetter の reuse) が作り、文書をまたいで 1 つの覚えを使う (FontManager.sharePrep。器の初めの書体の読み込みには使わない)。
 * WOFF2 の戻し (Brotli の展開) が重く、@font-face の書体の多い文書で、組み直すたびに数百ミリ秒かかっていた。使い回すと、書体のバッファも
 * 同じものになるので、エリアツリーの書体の SHA-256 (areaResources.ts。バッファごとに覚える) も計算し直さない
 */
export class FontPrepCache {
  /**
   * used は最後に使った文書の番号 (止めた文書も)、usedFull は最後に使った組み終えた文書の番号 (0 なら無い)。
   * used だけで見ると、組み終えた文書の書体も、止めた文書で 1 度使うと used が上書きされ、組み終えた文書の書体と分からなくなる
   */
  private entries = new Map<string, Array<{ input: Uint8Array; prepared: PreparedFont; used: number; usedFull: number }>>();
  /** 文書の通し番号 (startDocument で進め、その文書の印として返す。止めた文書も数える) */
  private doc = 0;
  /** 最後に組み終えた (止めなかった) 文書の番号 (0 なら無い。finishDocument で決める) */
  private lastFull = 0;

  /**
   * 知らせの文 (repaired・cff2Error) は、そのときの言語 (TypesetOptions.lang) で作るので、鍵に言語を入れる。
   * 下ごしらえ (WOFF の戻しなど) は上限 (TypesetOptions.limits) で変わりうるので、上限の指紋も入れる
   */
  private keyOf(u: Uint8Array): string {
    return `${messageLang()}|${limitsKey()}|${bytesKey(u)}`;
  }

  get(input: ArrayBuffer): PreparedFont | undefined {
    const u = new Uint8Array(input);
    const e = this.entries.get(this.keyOf(u))?.find((x) => sameU8(x.input, u));
    if (!e) return undefined;
    e.used = this.doc;
    return e.prepared;
  }

  set(input: ArrayBuffer, prepared: PreparedFont): void {
    const u = new Uint8Array(input);
    const k = this.keyOf(u);
    const list = this.entries.get(k) ?? [];
    list.push({ input: u.slice(), prepared, used: this.doc, usedFull: 0 });
    this.entries.set(k, list);
  }

  /**
   * 次の文書を組み始める (器が文書ごとに呼ぶ)。その文書の印 (番号) を返す。前の文書で使わず、最後に組み終えた文書でも使わなかったものを捨てる
   * (エディタで別の文書に移ったとき、前の文書の書体を持ち続けない。持つのは、前の文書と、最後に組み終えた文書の書体まで)
   */
  startDocument(): number {
    this.doc++;
    for (const [k, list] of this.entries) {
      const keep = list.filter((e) => e.used >= this.doc - 1 || (this.lastFull > 0 && e.usedFull === this.lastFull));
      if (keep.length) this.entries.set(k, keep);
      else this.entries.delete(k);
    }
    return this.doc;
  }

  /**
   * 印 doc の文書を組み終えた (止めずに終わった): 最後に組み終えた文書にし、その文書で使ったものに印を覚えさせる (後の止めた文書で used が
   * 上書きされても残せるように)。止めた文書 (TypesetOptions.signal・maxPages) では呼ばない (cancelDocument)。
   * 組み終えたかを、次の文書の初めでなく、その文書の終わりに決める: 止めた文書の知らせは、すぐ次の文書の startDocument (同期で先に走る) の後に
   * 来ることがある (前は、遅れて来た知らせが次の文書に付き、止めた文書を組み終えた文書と数えて、組み終えた文書の書体を捨てた)
   */
  finishDocument(doc: number): void {
    if (doc < this.lastFull) return;
    this.lastFull = doc;
    for (const list of this.entries.values()) for (const e of list) if (e.used === doc) e.usedFull = doc;
  }

  /**
   * 印 doc の文書を止めた: その文書は「組み終えた文書」に数えない (finishDocument を呼ばない。この関数は印を受けるだけで、ほかの文書に触らない)。
   * 止めた文書のプレビューを何度組んでも、最後に組み終えた文書の書体 (止めた文書では使わなかった後ろのページのものも) は捨てない。
   * 止めた文書だけで使ったものは、次の文書の後は捨てる
   */
  cancelDocument(_doc: number): void {
    // 何もしない (組み終えた印を付けないことで、止めたことになる)。呼ぶ所をそろえるために置く
  }

  /** 覚えている書体の数 (試験で見る) */
  get size(): number {
    let n = 0;
    for (const list of this.entries.values()) n += list.length;
    return n;
  }

  /**
   * 覚えている書体のファイルの大きさ (バイト。Typesetter.memoryUsage の caches)。写して持つ元の中身と、下ごしらえの後のファイル
   * (元と同じ中身なら、呼ぶ側の ArrayBuffer をそのまま使う。given が真を返すもの (呼ぶ側が渡したもの) は数えない)
   */
  memoryBytes(given: (b: ArrayBuffer) => boolean = () => false): number {
    let n = 0;
    for (const list of this.entries.values())
      for (const e of list) {
        n += e.input.byteLength;
        if (!given(e.prepared.buffer)) n += e.prepared.buffer.byteLength;
      }
    return n;
  }

  /** 下ごしらえの後のファイルとして持っているか (TypesetResult.memoryUsage の fonts: 持っていれば、結果を手放しても、そのファイルは残る) */
  holds(buffer: ArrayBuffer): boolean {
    for (const list of this.entries.values()) for (const e of list) if (e.prepared.buffer === buffer) return true;
    return false;
  }

  /** 覚えたものをすべて捨てる (Typesetter.releaseCaches)。文書の番号は残す (組んでいる途中の文書の印は、そのまま使える) */
  clear(): void {
    this.entries.clear();
  }
}

/**
 * 読み込んだ書体 1 つが、ファイルのほかに持つもの (fontkit が読んだ表・字形のキャッシュ・組版で引いた字形の送りなど) の、
 * 書体の字形 1 つあたりの大きさ (バイト。estimateFontBytes)。scripts/measure-result-memory.mjs で、文書の書体 (@font-face) を使う文書の
 * 結果を手放したときに減ったヒープから、領域の木の分を除いて、文書の書体の字形の数で割った目安。Node 22 (V8) で、
 * 欧文の TrueType の書体 3 つ (字形 8,813・0.9MB) の文書で 1 つ約 500 バイト、対応仕様説明書の HTML と CSS 編 (書体 58・字形 136,286・
 * ファイル 33.9MB。CJK の大きな書体を含む) で約 520 バイト (ファイルの大きさに比べると 4.6 倍と 2.1 倍で、ファイルの大きさよりも、字形の数に揃う)。
 * (node の値)。Chromium 158 の Web Worker の中 (量は Worker の CDP の Runtime.getHeapUsage の usedSize) では、同じ 2 つの文書で約 200 バイトと約 160 バイト
 * (browser の値。V8 のポインタの圧縮で、物が小さい)。どちらを使うかは memoryEstimate.ts の memoryRuntime (Firefox・Safari は測っていないが、browser の値を使う)
 * (docs/development.md の「組んだ結果のメモリの見積もりの測り」)
 */
export const FONT_BYTES_PER_GLYPH = { node: 500, browser: 180 };

/**
 * 読み込んだ書体のメモリの見積もり (バイト。TypesetResult.memoryUsage・Typesetter.memoryUsage の fonts)。
 * 書体ごとに、読んだ表などの分 (字形の数 × FONT_BYTES_PER_GLYPH) と、ownsFile が真を返すファイル (同じファイルは 1 度) の大きさ
 */
export function estimateFontBytes(fonts: readonly LoadedFont[], ownsFile: (b: ArrayBuffer) => boolean = () => true): number {
  const files = new Set<ArrayBuffer>();
  const perGlyph = FONT_BYTES_PER_GLYPH[memoryRuntime()];
  let n = 0;
  for (const lf of fonts) {
    // 遅延の登録で、まだ作っていない書体は、写しも解析の結果も持たない (数えるために作らない)
    if (lf.lazy && !lf.lazy.done) continue;
    n += ((lf.fk as { numGlyphs?: number }).numGlyphs ?? 0) * perGlyph;
    if (!files.has(lf.buffer) && ownsFile(lf.buffer)) n += lf.buffer.byteLength;
    files.add(lf.buffer);
  }
  return n;
}

/** 書体のバッファの通し番号 (FontManager.signature。同じバッファには同じ番号) */
const bufferSerials = new WeakMap<object, number>();
let nextBufferSerial = 1;
function bufferSerial(b: object): number {
  let n = bufferSerials.get(b);
  if (n === undefined) bufferSerials.set(b, (n = nextBufferSerial++));
  return n;
}

/** バイト列の長さと、短いハッシュ (FNV-1a を 4 バイトずつ。覚えの鍵だけに使い、同じかどうかは sameU8 で確かめる) */
function bytesKey(u: Uint8Array): string {
  let h = 0x811c9dc5;
  const n4 = u.length & ~3;
  const words = u.byteOffset % 4 === 0 ? new Uint32Array(u.buffer, u.byteOffset, n4 / 4) : undefined;
  if (words) for (let i = 0; i < words.length; i++) h = Math.imul(h ^ words[i], 0x01000193);
  else for (let i = 0; i < n4; i += 4) h = Math.imul(h ^ (u[i] | (u[i + 1] << 8) | (u[i + 2] << 16) | (u[i + 3] << 24)), 0x01000193);
  for (let i = n4; i < u.length; i++) h = Math.imul(h ^ u[i], 0x01000193);
  return `${u.length}:${(h >>> 0).toString(36)}`;
}

function sameU8(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  const n4 = a.length & ~3;
  if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0) {
    const wa = new Uint32Array(a.buffer, a.byteOffset, n4 / 4);
    const wb = new Uint32Array(b.buffer, b.byteOffset, n4 / 4);
    for (let i = 0; i < wa.length; i++) if (wa[i] !== wb[i]) return false;
  } else for (let i = 0; i < n4; i++) if (a[i] !== b[i]) return false;
  for (let i = n4; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 書体の知らせの種類 (fontSanity.ts の fontNotice の kind) の診断の名前 */
function fontNoticeCode(kind: string): DiagnosticCode {
  switch (kind) {
    case 'table-unused':
      return 'font/table-unused';
    case 'layout':
    case 'layout-run':
      return 'font/shaping-failed';
    case 'color-budget':
      return 'font/color-glyph-too-complex';
    default:
      // cff-glyph・glyph-data (読めない字形の輪郭)
      return 'font/glyph-unreadable';
  }
}

/**
 * 書体のファイル buffer を fontkit で読み、組版に使う差し替えを掛ける (登録と、可変フォントの実体で同じ)。
 * fontkit は表を使うときに読むので、ここで使う表を読んでみる (fontSanity.ts の probeFont): 読めない書体は FontFileError (呼ぶ側は、その書体を使わない)。
 * 読みが大きすぎる表 (壊れた・細工した GSUB・GPOS など。fontkit が上限なしに展開して、メモリを使い切った) は、外して読み直す
 * (その書体は、その表の機能 (合字・カーニングなど) なしで組む)。notice: 利用者に知らせる文の出し先。
 * probe が偽なら読んでみない (可変フォントの実体: 表は、検査を通った元の書体のものを写すので、実体ごとに読み直さない)
 */
function openFontkit(buffer: ArrayBuffer, notice: (m: string, kind: string) => void, probe = true): { buffer: ArrayBuffer; fk: FkFont } {
  const create = (b: ArrayBuffer) => {
    const fk = fontkit.create(new Uint8Array(b));
    (fk as unknown as Record<symbol, unknown>)[FONT_NOTICE] = notice;
    patchFontkitShaping(fk);
    // CFF の字形の読みを正す: hflex・hflex1 と、CID 方式の書体の FDSelect の範囲 (輪郭で描くとき・字形の外接枠を使うとき。CFF・CFF2 の表の無い書体には何もしない)
    patchFontkitCffFlex(fk);
    // CFF の字形の読みに上限を置く (部品の呼び出しの倍々の鎖で、送りを読むだけで時間とメモリを使い切った)
    patchFontkitCffBudget(fk);
    // 輪郭の表を持たない、ビットマップだけの色つきの書体 (CBDT の絵文字) を組めるようにする (ほかの書体には何もしない)
    prepareColorFont(fk);
    return fk;
  };
  let fk = create(buffer);
  if (!probe) return { buffer, fk };
  let { over } = probeFont(fk);
  // 読みの大きすぎる表を外して作り直し、作り直した書体も読んでみる。外す表が無くなるまで繰り返す (1 回ごとに 1 つ以上の表を外すので、
  // 表の数の回までで終わる)。作り直すと、表の並びと位置が変わるので、元の書体で読めずにすぐ誤りになった表 (ファイルの終わりを越える表) が、
  // 作り直した書体では読める中身になり、読みが大きすぎることがある。前は作り直した書体の読みの結果を見なかったので、そのような表を、
  // 組むときに予算なしで読み、止まらなかった (表の終わりを越えるように 16 バイトを足した COLR の書体の GSUB)
  const dropped: string[] = [];
  while (over.length) {
    dropped.push(...over);
    buffer = dropTables(buffer, over);
    fk = create(buffer);
    ({ over } = probeFont(fk));
  }
  if (dropped.length)
    notice(
      msg(
        `表 (${dropped.map((t) => trimCss(t)).join('・')}) の読みが大きすぎるので、その表を使いません (合字・カーニングなどの機能が効かないことがあります)`,
        `the table(s) ${dropped.map((t) => trimCss(t)).join(', ')} take too much to read and are not used (ligatures, kerning and other features may not apply)`,
      ),
      'table-unused',
    );
  return { buffer, fk };
}

/**
 * 書体の表を読む fontkit の書体 (字の有無・OS/2・hhea などを見るため)。遅延の登録でまだ作っていない書体は、TTC のまま開いた書体
 * (LoadedFont.lazy の view) を返し、buffer・fk を作らない
 */
export function fontTables(lf: Pick<LoadedFont, 'fk' | 'lazy'>): FkFont {
  return lf.lazy && !lf.lazy.done ? lf.lazy.view : lf.fk;
}

/** 遅延の登録で、書体を作るもと (TTC の書体の集まりの sfnt と、その中の番号) と、TTC のまま開いた書体 (LoadedFont.lazy の view) */
export interface LazyFace {
  collection: ArrayBuffer;
  index: number;
  view: FkFont;
}

/** 遅延の登録の書体を、registerBuffer と同じ下ごしらえ (取り出し・検査・CFF2 の作り直し・fontkit で開いて読みを確かめる) で作る関数 */
function lazyMaker(src: LazyFace, notice: (m: string, kind: string) => void): () => { buffer: ArrayBuffer; fk: FkFont } {
  const { collection, index } = src;
  return () => {
    let b = checkFontFile(extractFromCollection(collection, index)).buffer;
    b = staticCff2ToCff(b) ?? b;
    return openFontkit(b, notice);
  };
}

/**
 * lf の buffer・fk を、初めて触れたときに make で作るゲッターにする (遅延の登録)。作ったら値の性質に置き換える。
 * ゲッターは lf と make だけを持つ (登録のときに作った書体の写しと解析の結果を持ち続けない)
 */
function makeLazy(lf: LoadedFont, make: () => { buffer: ArrayBuffer; fk: FkFont }): void {
  const materialize = () => {
    const got = make();
    Object.defineProperty(lf, 'buffer', { value: got.buffer, writable: true, enumerable: true, configurable: true });
    Object.defineProperty(lf, 'fk', { value: got.fk, writable: true, enumerable: true, configurable: true });
    lf.lazy!.done = true;
    return got;
  };
  Object.defineProperty(lf, 'buffer', { get: () => materialize().buffer, set: (v: ArrayBuffer) => Object.defineProperty(lf, 'buffer', { value: v, writable: true, enumerable: true, configurable: true }), enumerable: true, configurable: true });
  Object.defineProperty(lf, 'fk', { get: () => materialize().fk, set: (v: FkFont) => Object.defineProperty(lf, 'fk', { value: v, writable: true, enumerable: true, configurable: true }), enumerable: true, configurable: true });
}

export class FontManager {
  /**
   * アンテナハウス互換の幅の照合 (互換の指定のとき。api.ts が文書ごとに付ける): font-stretch で、求める幅にいちばん近い幅の書体を選び
   * (nearestWidth)、選んだ書体の幅と求める幅の違いを、字形の水平の拡縮で埋める (measurer.ts の stretchOf)。仕様の組み方 (CSS Fonts 4 §5.2) は、
   * 100% 以下なら狭い方から探し、選んだ書体の幅のまま組む
   */
  widthMatchAh = false;
  private fonts = new Map<string, LoadedFont>();
  private fallbackFamily: string | null = null;
  /** 日本語フォント → 欧文用フォント (欧文の字幅・字形を Times / Arial 系にするための、文字ごとの切り替え) */
  private latinFor = new Map<string, string>();

  /**
   * この書体の組の写し。読み込んだ書体 (字形の解析を済ませたもの) と、欧文の書体・別名・範囲の指定を引き継ぐ。
   * 写しに足した書体や指定は、元に影響しない (同じ書体で、文書ごとに書体を足して組むときに使う)
   */
  fork(): FontManager {
    const f = new FontManager();
    f.fonts = new Map(this.fonts);
    f.fallbackFamily = this.fallbackFamily;
    f.latinFor = new Map(this.latinFor);
    f.stacks = new Map(this.stacks);
    f.ranged = new Map(this.ranged);
    f.aliases = new Map([...this.aliases].map(([k, v]) => [k, new Set(v)]));
    f.canvasInstances = this.canvasInstances;
    f.limitedChars = new Map(this.limitedChars);
    f.limitedKinds = new Map(this.limitedKinds);
    f.adopted = new Set(this.adopted);
    // 書体の下ごしらえの覚え: 器 (sharePrep) なら写しと分け合う
    f.sharePrep = this.sharePrep;
    if (this.sharePrep) f.prepCache = this.prepCache;
    return f;
  }

  /**
   * 字を限った書体 (書体の key → 組むのに使ってよい字)。OS の書体 (systemFonts) を、文書で欠けていた字だけの後備にする (adopt の onlyChars)。
   * hasGlyph は、限った書体については、この字のほかは持たないものとして答える
   */
  private limitedChars = new Map<string, ReadonlySet<string>>();
  /** 字を限った書体 (OS の書体) の種類 (書体の key → 種類)。後備の順 (fallbackOrder) で、指定の書体と同じ種類の書体を先にする */
  private limitedKinds = new Map<string, SystemFontKind>();

  /**
   * 別の組で読み込んだ書体を、この組にも入れる (解析し直さない)。onlyChars を渡せば、その字のほかには使わない
   * (OS の書体を、文書で欠けていた字だけに使う。ほかの字の書体の選び方を変えない)
   */
  adopt(lf: LoadedFont, o: { onlyChars?: readonly string[]; kind?: SystemFontKind } = {}) {
    if (o.onlyChars) {
      this.limitedChars.set(lf.key, new Set(o.onlyChars));
      this.limitedKinds.set(lf.key, o.kind ?? 'unknown');
    }
    this.charFallback.clear();
    this.forCharMemo.clear();
    this.clusterMemo.clear();
    this.getMemo.clear();
    this.generation++;
    this.fonts.set(lf.key, lf);
    this.adopted.add(lf);
    if (!this.fallbackFamily) this.fallbackFamily = lf.family;
  }
  /** 別の組から入れた書体 (adopt。器が読み込んで持つ、数式・等幅・記号の書体と OS の書体)。文書ごとの書体に数えない (ownFonts) */
  private adopted = new Set<LoadedFont>();

  /**
   * 既に読み込み済みの ArrayBuffer を登録 (Node テストやローカルファイル用)。
   * 可変フォント (fvar を持つ書体) は、既定の形をこの書体として登録し、ほかの軸の値は、引くときに実体を作る (find・instance)。
   * 輪郭が CFF2 の可変フォントは、既定の形も、引くときに実体 (静的な CFF にしたもの) を作る (CFF2 のままでは PDF に埋め込めない)。
   * face: @font-face の記述子 (省くと、入っている書体として軸の範囲の全体を使う)。
   * shape: 書体そのものの傾き・幅 (斜体の書体・幅の狭い書体など)。同じファミリー名・太さでも、傾き・幅の違う書体は別に登録され、
   * font-style・font-stretch の指定で選ばれる (CSS Fonts 4 §5.2)。省くと、立体・標準の幅の書体として登録する (今までと同じ)
   */
  async registerBuffer(family: string, weight: number, buffer: ArrayBuffer, canvas = true, face?: FaceDescriptors, shape?: FaceShape, lazy?: LazyFace): Promise<LoadedFont> {
    // WOFF・WOFF2 は、ふつうの書体のファイル (TTF・OTF) に戻してから登録する (PDF にはそのまま埋め込めない。webFont.ts)。
    // 書体の集まり (TTC と、WOFF2 の書体の集まりを戻したもの) は、最初の書体を使う (@font-face で集まりを指したとき)
    // 下ごしらえは、同じ中身のファイルなら覚えたものを使う (FontPrepCache)。知らせは、この登録の名前で出し直す
    const input = buffer;
    let prepared = this.prepCache?.get(buffer);
    if (!prepared) {
      let b = toSfnt(buffer);
      if (isCollection(b)) b = extractFromCollection(b, 0);
      // 表の目録と、必ず使う表の形を確かめる。部品の展開が大きすぎる複合の字形は空にする (fontSanity.ts)
      const checked = checkFontFile(b);
      b = checked.buffer;
      // 可変でない CFF2 の書体 (fvar の無い、輪郭が CFF2 の OpenType) は、静的な CFF に作り直して登録する (CFF2 の輪郭は PDF に埋め込めない)
      let cff2Error: string | undefined;
      try {
        b = staticCff2ToCff(b) ?? b;
      } catch (e) {
        cff2Error = e instanceof Error ? e.message : String(e);
      }
      prepared = { buffer: b, repaired: checked.notes, ...(cff2Error !== undefined ? { cff2Error } : {}), ...(b !== checked.buffer ? { rebuilt: true } : {}) };
      this.prepCache?.set(input, prepared);
    }
    buffer = prepared.buffer;
    for (const n of prepared.repaired) this.onNotice(diag('font/repaired', `${family}: ${n}`, { font: family }));
    if (prepared.cff2Error !== undefined) {
      const why = prepared.cff2Error;
      this.onNotice(
        diag('font/cff2-not-converted', msg(
          `${family}: CFF2 のアウトラインのフォントを、PDF に埋め込める形 (CFF) にできません (${why})。PDF では文字が正しく出ないことがあります`,
          `${family}: cannot convert the font with CFF2 outlines to an embeddable form (CFF) (${why}). Glyphs may not render correctly in the PDF`,
        ), { font: family }),
      );
    }
    const notice = (m: string, kind: string) => {
      this.noticeCount++;
      this.onNotice(diag(fontNoticeCode(kind), `${family}: ${m}`, { font: family }));
    };
    // 壊れた・細工した書体を、組む前に見分ける (fontSanity.ts)。使えない書体は FontFileError (呼ぶ側が知らせて、その書体を使わない)
    const opened = openFontkit(buffer, notice);
    buffer = opened.buffer;
    const fk = opened.fk;
    this.charFallback.clear();
    this.forCharMemo.clear();
    this.clusterMemo.clear();
    this.getMemo.clear();
    this.generation++;
    const info = readVariationInfo(buffer);
    if (info?.unsupported && !this.unsupportedWarned.has(input)) {
      // 輪郭の差分 (TrueType の gvar か、CFF2) を持たない可変フォントの実体は作れない: 既定の形のまま 1 つの太さの書体として使う
      this.unsupportedWarned.add(input);
      this.onNotice(
        diag('font/variable-unsupported', msg(
          `${family}: アウトラインの差分 (gvar の表か CFF2 のアウトライン) を持たない可変フォントには対応していません。既定の形 (default instance) で組み、太さ・幅などの軸は効きません`,
          `${family}: variable fonts without outline variations (a gvar table or CFF2 outlines) are not supported; the default instance is used and the weight, width and other axes have no effect`,
        ), { font: family }),
      );
    }
    // 傾き・幅を持つ書体は、その書体だけを指す印を付けた名前で登録する (名前と太さで引き直すと、同じ書体になる)
    const style = shape?.style;
    const width = shape?.width !== undefined && shape.width !== 100 && shape.width > 0 ? shape.width : undefined;
    const baseFamily = style || width !== undefined ? family : undefined;
    if (baseFamily !== undefined) family = baseFamily + variationSuffix({ ...(width !== undefined ? { wdth: width } : {}), ...(style === 'italic' ? { ital: true } : style === 'oblique' ? { slnt: OBLIQUE_FACE_ANGLE } : {}) });
    let fontFace: FontFace | undefined;
    if (canvas && typeof FontFace !== 'undefined' && typeof document !== 'undefined') {
      // 同じ名前・太さの書体を登録し直すとき (画面で、同じ font-family の名前で別のファイルを指す文書を続けて開いたとき) は、
      // 前の書体をブラウザから外す (同じ名前の FontFace が 2 つ残ると、Canvas が前の書体で描くことがある)
      const old = this.fonts.get(keyOf(family, weight));
      if (old) dropBrowserFaces(old);
      // ブラウザには、印の付いた名前のまま、立体の書体として登録する (ctx.font にその名前を書いて選ぶ。ブラウザの側で傾き・幅を照合させない)
      fontFace = new FontFace(family, buffer.slice(0), { weight: String(weight) });
      rejoin(thisCall(), await fontFace.load());
      document.fonts.add(fontFace);
    }
    const names = fk as unknown as { postscriptName?: string; fullName?: string };
    const lf: LoadedFont = {
      key: keyOf(family, weight),
      family,
      weight,
      buffer,
      face: fontFace,
      fk,
      ...fontMetricsOf(fk),
      ...(names.postscriptName ? { postscriptName: names.postscriptName } : {}),
      ...(names.fullName ? { fullName: names.fullName } : {}),
      ...(info && !info.unsupported ? { variable: { info, face: face ?? {}, instances: new Map<string, LoadedFont>() } } : {}),
      ...(style ? { style } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(baseFamily !== undefined ? { baseFamily } : {}),
    };
    if (lf.variable) this.canvasInstances = this.canvasInstances || canvas;
    // 遅延の登録 (TTC の中の書体。LoadedFont.lazy): 下ごしらえで何も変えなかった書体 (直した・表を外した・CFF2 を作り直した書体と、
    // 可変フォントは除く) は、作った写し (buffer) と解析の結果 (fk) を手放し、初めて触れたときに、同じ下ごしらえで作り直す
    // (作り直しても同じバイト列なので、組版の結果は同じ)。字の有無などは、TTC のまま開いた書体 (lazy.view) で見る
    if (lazy && !fontFace && !lf.variable && !prepared.repaired.length && prepared.cff2Error === undefined && !prepared.rebuilt && opened.buffer === prepared.buffer) {
      const dir = (lazy.view as unknown as { directory?: { tables?: Record<string, unknown> } }).directory?.tables ?? {};
      lf.lazy = { view: lazy.view, done: false, color: !!((dir.COLR && dir.CPAL) || (dir.CBDT && dir.CBLC) || dir.sbix || dir['SVG ']), token: {} };
      makeLazy(lf, lazyMaker(lazy, notice));
    }
    this.fonts.set(lf.key, lf);
    this.getMemo.clear(); // face.load() の await の間に get が呼ばれていることがある
    if (!this.fallbackFamily) this.fallbackFamily = family;
    return lf;
  }
  /**
   * 読み込んだ書体 (同じ書体は 1 度。可変フォントの、引いたときに作った実体も入れる)。
   * Typesetter.memoryUsage の fonts (器の書体の組) と、TypesetResult.memoryUsage の fonts (ownFonts) が数える
   */
  loadedFonts(): LoadedFont[] {
    const out = new Set<LoadedFont>();
    for (const lf of this.fonts.values()) {
      out.add(lf);
      for (const x of lf.variable?.instances.values() ?? []) out.add(x);
    }
    return [...out];
  }

  /**
   * この組 (fork の写し) で足した書体: 文書ごとの書体 (CSS の @font-face・XSL-FO と一緒に渡した書体・SVG の @font-face)。
   * 写しの元 base にある書体と、別の組から入れた書体 (adopt。器が持ち続ける数式・等幅・記号の書体と OS の書体) は入れない
   * (結果を手放しても、器が持ち続ける)。元の可変フォントの実体も、元の書体の側に覚えるので入れない
   */
  ownFonts(base: FontManager): LoadedFont[] {
    const shared = new Set(base.fonts.values());
    const out = new Set<LoadedFont>();
    for (const lf of this.fonts.values()) {
      if (shared.has(lf) || this.adopted.has(lf)) continue;
      out.add(lf);
      for (const x of lf.variable?.instances.values() ?? []) out.add(x);
    }
    return [...out];
  }

  /**
   * この組で足した書体 (ownFonts) を外し、字ごと・名前ごとの書体の選びのキャッシュを空にする (TypesetResult.dispose)。
   * 元と共有する書体は外さない。外した後は、この組では組めない・描けない (dispose の後に使わない)
   */
  releaseOwnFonts(base: FontManager): void {
    const own = new Set(this.ownFonts(base));
    for (const [key, lf] of this.fonts)
      if (own.has(lf)) {
        this.fonts.delete(key);
        dropBrowserFaces(lf);
      }
    this.charFallback.clear();
    this.forCharMemo.clear();
    this.clusterMemo.clear();
    this.getMemo.clear();
    this.axesMemo = undefined;
    this.generation++;
  }

  /**
   * 登録した書体 (ファミリー名と太さ) を外す。ブラウザに登録した FontFace (可変フォントの実体のものも) も外す。
   * 画面で、前に開いた文書の @font-face の書体を、次の文書に残さないために使う (API は、文書ごとの写し (fork) に登録するので要らない)。
   * 外したら true
   */
  remove(family: string, weight: number): boolean {
    const lf = this.fonts.get(keyOf(family, weight));
    if (!lf) return false;
    this.fonts.delete(lf.key);
    dropBrowserFaces(lf);
    this.charFallback.clear();
    this.forCharMemo.clear();
    this.clusterMemo.clear();
    this.getMemo.clear();
    this.generation++;
    return true;
  }
  /** 可変フォントの実体も、ブラウザ (document.fonts) に登録するか (可変フォントを canvas: true で登録したとき) */
  private canvasInstances = false;
  /**
   * 書体の下ごしらえの覚え (FontPrepCache) と、それを写し (fork) と分け合うか。分け合うのは器 (createTypesetter の reuse) のときで、
   * 文書をまたいで、同じ中身の書体の下ごしらえを使い回す
   */
  prepCache?: FontPrepCache;
  sharePrep = false;
  /**
   * 実体を作れない可変フォントを知らせた書体のファイル (書体の組ごとに、渡されたバッファごとに 1 度)。写しは新しい組なので、また知らせる。
   * 渡されたバッファ (下ごしらえの前) で覚える: 下ごしらえを使い回すと、下ごしらえの後のバッファは文書をまたいで同じものになるので、
   * それで覚えると、使い回すかどうかで知らせる回数が変わる
   */
  private unsupportedWarned = new WeakSet<ArrayBuffer>();
  /**
   * この組に登録した書体の fontkit の書体が、組む途中 (字の整形・字形の読み込み) で出した知らせの数 (fontSanity.ts の fontNotice は、書体と種類ごとに 1 度だけ出す)。
   * 文書をまたぐ行分けの覚え (layoutEngine.ts の SharedLineMemo) は、組む間にこれが増えた段落を覚えない (覚えから使うと、次の文書で字を整形せず、知らせが出なくなる)
   */
  noticeCount = 0;
  /** 書体について利用者に知らせること (対応していない可変フォントなど) の出し先。既定は console.warn (API は、結果の warnings と diagnostics に入れる) */
  onNotice: (d: Diagnostic) => void = (d) => console.warn(d.message);

  /** URL (複数ならフォールバック順) から fetch して登録 */
  async load(spec: FontSpec, onProgress?: (msg: string) => void): Promise<LoadedFont> {
    // 斜体の書体 (spec.style) は、傾きの印を付けて登録する
    return this.registerBuffer(spec.family, spec.weight ?? 400, rejoin(thisCall(), await this.fetchSpec(spec, onProgress)), true, undefined, spec.style ? { style: spec.style } : undefined);
  }
  /** spec の書体のファイルを取る (urls を順に試す。書体のファイルらしくないものは飛ばす) */
  private async fetchSpec(spec: FontSpec, onProgress?: (msg: string) => void): Promise<ArrayBuffer> {
    const weight = spec.weight ?? 400;
    let lastErr: unknown;
    for (const url of spec.urls) {
      try {
        onProgress?.(msg(`フォント取得: ${spec.family} ${weight} ← ${url}`, `fetching font: ${spec.family} ${weight} ← ${url}`));
        const res = rejoin(thisCall(), await fetch(url));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = rejoin(thisCall(), await res.arrayBuffer());
        if (!looksLikeFont(buf)) throw new KumioriFontError('font/load-failed', msg('フォントファイルではありません', 'not a font file'), { args: { font: spec.family } });
        return buf;
      } catch (e) {
        lastErr = e;
        onProgress?.(msg(`  失敗 (${String(e)}) → 次の候補へ`, `  failed (${String(e)}) → trying the next one`));
      }
    }
    throw new KumioriFontError('font/load-failed', msg(`フォント ${spec.family}@${weight} を取得できませんでした: ${String(lastErr)}`, `could not fetch the font ${spec.family}@${weight}: ${String(lastErr)}`), { args: { font: spec.family } });
  }

  /**
   * いくつかの書体を取って登録する (画面の既定の書体)。取得は並行に、登録は specs の順に行う (登録の順は、字の無いときに探す書体の順
   * (fallbackOrder) を決めるので、取得の終わった順にしない)。太字の枠の扱いは registerDefaults (API の既定の書体と同じ)
   */
  async loadAll(specs: FontSpec[], onProgress?: (msg: string) => void): Promise<void> {
    const bufs = rejoin(thisCall(), await Promise.all(specs.map((s) => this.fetchSpec(s, onProgress))));
    rejoin(thisCall(), await this.registerDefaults(specs.map((spec, i) => ({ spec, buf: bufs[i] }))));
  }

  /**
   * 既定の書体を、渡した順に登録する。太字の枠 (weight 600 以上) に、同じファミリーの標準の太さと同じ中身のファイルが渡されたときは、
   * 太字の書体は無いものとして登録しない (太字の指定の字は、標準の太さの書体を太らせて描く。inlineLayout の fakeBold。
   * CSS Fonts 4 §2.2.2: 太い書体の無いファミリーの太字は、処理系が作る)。--font-dir・loadFont・public/fonts で既定の書体を、
   * 太字を持たない書体 (MS 明朝・MS ゴシックなど) に入れ替えるときに、同じファイルを両方の名前で置ける
   */
  async registerDefaults(list: ReadonlyArray<{ spec: FontSpec; buf: ArrayBuffer }>, canvas = true): Promise<void> {
    const regular = new Map<string, ArrayBuffer>();
    for (const { spec, buf } of list) {
      const weight = spec.weight ?? 400;
      if (weight < 600) regular.set(spec.family, buf);
      else if (sameBytes(regular.get(spec.family), buf)) continue;
      rejoin(thisCall(), await this.registerBuffer(spec.family, weight, buf, canvas));
    }
  }

  /**
   * PostScript 名か完全な名前 (書体を 1 つずつ指す名前) が name の、読み込んだ書体 (ASCII の大文字小文字は区別しない)。
   * CSS Fonts 4 では、この名前で探すのは @font-face の src: local() だけ (font-family はファミリー名で探す)。
   * アンテナハウス互換の選択肢 (font-family に書いた PostScript 名で書体を選ぶ) で使う
   */
  uniqueName(name: string): LoadedFont | undefined {
    const n = name.toLowerCase();
    return [...this.fonts.values()].find((f) => f.postscriptName?.toLowerCase() === n || f.fullName?.toLowerCase() === n);
  }

  /** 登録の鍵 (「名前@太さ」。LoadedFont.key) で、登録した書体を引く (名前の読み替え・代わりの書体は使わない) */
  byKey(key: string): LoadedFont | undefined {
    return this.fonts.get(key);
  }

  /**
   * 書体の組の印: 登録した書体 (名前・太さ・傾き・幅と、書体のファイルの中身の番号)、欧文の書体・別名・総称の書体の並び・範囲の指定・字を限った書体の字。
   * 印の同じ組は、同じ字の並びと書式に、同じ書体と同じ字の送りを返す (行分けの結果を文書をまたいで使い回すときに比べる: layoutEngine.ts の
   * SharedLineMemo)。書体のファイルの中身の番号は、バッファごとに振る (同じ中身の書体でも、下ごしらえを使い回さずに別のバッファになったものは、
   * 違う書体とみなす。違うとみなしても、使い回さないだけで、結果は変わらない)
   */
  signature(): string {
    const fonts = [...this.fonts].map(([k, f]) =>
      JSON.stringify([k, f.family, f.weight, bufferSerial(f.lazy ? f.lazy.token : f.buffer), f.style ?? '', f.width ?? '', f.baseFamily ?? '', !!f.metricsLineHeight, f.variable ? f.variable.face : 0, f.metricsOverride ? [f.ascent, f.descent, f.lineGap] : 0]),
    );
    return JSON.stringify([
      fonts,
      this.fallbackFamily,
      [...this.latinFor],
      [...this.aliases].map(([k, v]) => [k, [...v]]),
      [...this.stacks],
      [...this.ranged].map(([k, faces]) => [k, faces.map((f) => [f.family, f.ranges ?? 0, f.same ?? 0])]),
      [...this.limitedChars].map(([k, chars]) => [k, [...chars].join(''), this.limitedKinds.get(k)]),
    ]);
  }

  /** 読み込んだ書体と、その後に、これまでに作った可変フォントの実体 (作った順) */
  all(): LoadedFont[] {
    const out = [...this.fonts.values()];
    for (const i of this.handed.values()) if (i.instanceOf && this.fonts.get(i.instanceOf.master.key) === i.instanceOf.master) out.push(i);
    return out;
  }
  /**
   * この組が返した可変フォントの実体 (元の書体の key + 太さ・軸の値 → 実体)。all() が返す (PDF に埋める書体)。
   * 実体そのものは、元の書体の側 (LoadedFont.variable.instances) にも覚えて、書体の組の写し (fork) の間で使い回す。そちらは数に上限があり、
   * 古いものから忘れるが、この組が返した実体は、ここで持ち続ける (1 つの文書の中で、同じ指定は同じ実体)
   */
  private handed = new Map<string, LoadedFont>();
  /**
   * handed に入れた順の記録 (id と実体)。器が前の文書のページを組まずに使うとき、そのページを組んだときに返した実体を、同じ順に返し直す
   * (rehand)。返し直さないと、PDF に埋める実体 (all) の順と、実体の数の上限の決め方が、初めから組んだときと違う
   */
  private handedLog: Array<[string, LoadedFont]> = [];
  private hand(id: string, lf: LoadedFont) {
    if (!this.handed.has(id)) this.handedLog.push([id, lf]);
    this.handed.set(id, lf);
  }
  /** 返した実体の数 (handedLog の長さ) */
  get handedCount(): number {
    return this.handedLog.length;
  }
  /** 返した実体の、[from, to) 番目の記録 */
  handedSince(from: number, to = this.handedLog.length): Array<[string, LoadedFont]> {
    return this.handedLog.slice(from, to);
  }
  /** 記録の実体を、同じ順に返したことにする (まだ返していないものだけ) */
  rehand(list: ReadonlyArray<[string, LoadedFont]>) {
    for (const [id, lf] of list) if (!this.handed.has(id)) this.hand(id, lf);
  }
  /** 実体の数の上限を知らせた可変フォント (元の書体) */
  private instanceCapWarned = new WeakSet<LoadedFont>();

  /**
   * 読み込んだ可変フォントの軸の札 (すべての書体の分)。可変フォントが無ければ undefined。
   * 傾きを持つ書体 (斜体の書体) があれば ital、幅を持つ書体があれば wdth も入る (スタイルの解決が、その指定を書体の名前の印に付ける。lnode.ts)
   */
  variationAxes(): ReadonlySet<string> | undefined {
    if (this.axesMemo?.[0] !== this.generation) {
      const tags = new Set<string>();
      for (const f of this.fonts.values()) {
        for (const a of f.variable?.info.axes ?? []) tags.add(a.tag);
        // 傾き・幅を持つ書体 (斜体の書体・幅の狭い書体): font-style・font-stretch の指定を、書体を引く名前の印で渡してもらう
        if (f.style) tags.add('ital');
        if (f.width !== undefined) tags.add('wdth');
      }
      this.axesMemo = [this.generation, tags.size ? tags : undefined];
    }
    return this.axesMemo[1];
  }
  private axesMemo?: [number, ReadonlySet<string> | undefined];
  /**
   * variationAxes の ital・wdth のうち、可変フォントの軸ではなく、傾き・幅を持つ静的な書体 (斜体の書体・幅の狭い書体) のためだけに入っているもの。
   * スタイルの解決が、その印を外した書体の名前 (ResolvedStyle.fontFamilySpec) も作る: 「同じ書体の指定か」を名前で比べる所 (行の高さの計算) が、
   * 斜体の書体・幅の違う書体を読み込んだかどうかで結果を変えないようにする
   */
  staticShapeMarks(): { ital: boolean; wdth: boolean } | undefined {
    let ital = false;
    let wdth = false;
    let varSlant = false;
    let varWidth = false;
    for (const f of this.fonts.values()) {
      if (f.style) ital = true;
      if (f.width !== undefined) wdth = true;
      for (const a of f.variable?.info.axes ?? []) {
        if (a.tag === 'ital' || a.tag === 'slnt') varSlant = true;
        if (a.tag === 'wdth') varWidth = true;
      }
    }
    ital = ital && !varSlant;
    wdth = wdth && !varWidth;
    return ital || wdth ? { ital, wdth } : undefined;
  }

  /**
   * 可変フォント master の、太さ weight・軸の値の指定 req の形。CSS Fonts 4 §7.2 (Feature and variation precedence) の順に軸の値を決める:
   *  1. font-weight・font-width・font-style から wght・wdth・slnt (ital)。@font-face の記述子の範囲に収める ('auto' は収めない。§4.4)
   *  2. font-named-instance の記述子の、名前つきの実体の値 (§4.7)
   *  3. font-variation-settings の記述子
   *  4. font-optical-sizing: auto の opsz (§8.1。字の大きさ。単位は呼び出し側が決める: lnode.ts の applyVariation)
   *  5. font-variation-settings の性質 (§8.2)
   * 最後に、書体の軸の範囲に収める (§7.2・§8.2)。既定の形で、太さも登録の太さなら、master そのもの。
   * ほかは、実体 (静的な書体にしたもの。fontInstancer.ts) を (太さ・軸の値) ごとに 1 度だけ作って覚える。
   * 輪郭が CFF2 の書体は、既定の形も実体にする (CFF2 の輪郭は PDF に埋め込めないので、静的な CFF にしたものを測って描く)。
   * 実体を作れない書体 (CFF2 の字形が読めないなど) は、知らせを 1 度出して、master そのものを返す
   */
  private instance(master: LoadedFont, weight: number, req: VariationRequest | undefined): LoadedFont {
    const v = master.variable!;
    if (v.failed) return master;
    const axes = v.info.axes;
    const face = v.face;
    const at = (tag: string) => axes.findIndex((a) => a.tag === tag);
    const clampTo = (x: number, r: [number, number] | 'auto' | undefined) => (Array.isArray(r) ? Math.min(r[1], Math.max(r[0], x)) : x);
    const clampAxis = (i: number, x: number) => Math.min(axes[i].max, Math.max(axes[i].min, x));
    const wg = at('wght');
    const effW = wg >= 0 ? clampAxis(wg, clampTo(weight, face.weight)) : master.weight;
    const resolve = (r: VariationRequest | undefined): number[] => {
      const coords = axes.map((a) => a.default);
      // 1. 太さ・幅・傾き
      if (wg >= 0) coords[wg] = effW;
      const wd = at('wdth');
      if (wd >= 0) coords[wd] = clampTo(r?.wdth ?? 100, face.width);
      const it = at('ital');
      const sl = at('slnt');
      // §5.2: ital の軸のある可変フォントは、italic で ital を 1 にする。oblique は slnt (ital は使わない)
      if (r?.ital && it >= 0) coords[it] = 1;
      else if ((r?.ital || r?.slnt !== undefined) && sl >= 0) {
        // slnt の軸は反時計回りが正 (CSS は時計回りが正。§2.4 の注)。書体の持つ CSS の角度の範囲は [-max, -min]
        // @font-face の font-style の範囲があれば、その中 (§7.2: 記述子の値に収めてから、書体の持つ値に収める)
        const lo = Math.max(-axes[sl].max, face.oblique?.[0] ?? -90);
        const hi = Math.min(-axes[sl].min, face.oblique?.[1] ?? 90);
        let angle = 0;
        if (r.ital) {
          // §5.2 の italic: ital が無ければ、11deg 以上の最も小さい oblique、無ければ 11deg より小さい最も大きい oblique (正の角度だけ)
          if (hi >= 11) angle = Math.max(11, lo);
          else if (hi > 0) angle = hi;
        } else angle = Math.min(hi, Math.max(lo, r.slnt!));
        if (angle !== 0) coords[sl] = -angle;
      }
      // 2. 名前つきの実体 (§5.1 の名前の照合: 大文字小文字を区別しない)
      if (face.namedInstance) {
        const n = face.namedInstance.toLowerCase();
        const ni = v.info.instances.find((x) => x.name.toLowerCase() === n);
        if (ni) ni.coords.forEach((c, i) => (coords[i] = c));
      }
      // 3. 記述子の font-variation-settings、4. opsz、5. 性質の font-variation-settings
      const apply = (settings: Record<string, number> | undefined) => {
        for (const [tag, val] of Object.entries(settings ?? {})) {
          const i = at(tag);
          if (i >= 0 && Number.isFinite(val)) coords[i] = val;
        }
      };
      apply(face.settings);
      const op = at('opsz');
      if (op >= 0 && r?.opsz !== undefined) coords[op] = r.opsz;
      apply(r?.settings);
      for (let i = 0; i < coords.length; i++) coords[i] = clampAxis(i, coords[i]);
      return coords;
    };
    const coords = resolve(req);
    const key = `${effW}|${coords.join(',')}`;
    const id = `${master.key}\u0000${key}`;
    const mine = this.handed.get(id);
    if (mine && (mine === master || mine.instanceOf?.master === master)) return mine;
    const hit = v.instances.get(key);
    if (hit) {
      this.hand(id, hit);
      return hit;
    }
    const isDefault = coords.every((c, i) => c === axes[i].default);
    // 静的な書体に作り直すか: 既定の形でない実体と、CFF2 の書体のすべての形
    const rebuild = !isDefault || v.info.cff2;
    if (rebuild) {
      // 1 つの組 (文書) で作る実体の数の上限: 16〜64 (書体のファイルの大きさで、実体のバイト列の合計が 256MB ほどに収まる数)。
      // 実体は 1 つ作るごとに書体の全体を作り直す (465KB の書体で 50ms ほど) ので、31KB の HTML で 800 種類の font-weight を指定すると、
      // 42 秒・1.5GB かかった。正当な文書の実体は、太さ・幅・傾き・字の大きさ (opsz) の組で、多くて数十。
      // 超えたら、既に作った実体のうち、軸の値の最も近いもので組む (書体ごとに 1 度知らせる)
      const capN = Math.max(16, Math.min(64, Math.floor(256e6 / Math.max(1, master.buffer.byteLength))));
      const made = [...this.handed.values()].filter((f) => f.instanceOf?.master === master);
      if (made.length >= capN) {
        const range = axes.map((a) => Math.max(a.max - a.min, 1e-9));
        let best = made[0];
        let bestD = Infinity;
        for (const f of made) {
          const c = f.instanceOf!.coords;
          let d = 0;
          axes.forEach((a, i) => (d += ((c[a.tag] - coords[i]) / range[i]) ** 2));
          d += ((f.weight - effW) / 1000) ** 2;
          if (d < bestD) {
            bestD = d;
            best = f;
          }
        }
        if (!this.instanceCapWarned.has(master)) {
          this.instanceCapWarned.add(master);
          this.onNotice(
            diag('font/variable-instances-capped', msg(
              `${master.family}: 可変フォントのインスタンス (軸の値の組) が多すぎます (${capN} 個まで)。それより後の指定は、軸の値の最も近いインスタンスで組みます`,
              `${master.family}: too many instances (combinations of axis values) of the variable font (at most ${capN}); later requests use the instance with the nearest axis values`,
            ), { font: master.family }),
          );
        }
        this.hand(id, best);
        return best;
      }
    }
    let lf: LoadedFont;
    if (isDefault && effW === master.weight && !rebuild) lf = master;
    else {
      // 実体の名前: 元の名前 + 「太さだけから決まる値」と違う軸の値 (font-variation-settings の形の印)。この名前と太さで引き直すと、同じ実体になる
      // 傾き・幅の印を持つ元の書体 (斜体の可変フォントなど) は、その印だけの指定から決まる値と比べる (名前には、元の書体の印も残す)
      const own = master.baseFamily !== undefined ? splitVariation(master.family)[1] : undefined;
      const plain = resolve(own);
      const extra: Record<string, number> = {};
      axes.forEach((a, i) => {
        if (coords[i] !== plain[i]) extra[a.tag] = coords[i];
      });
      const coordMap = Object.fromEntries(axes.map((a, i) => [a.tag, coords[i]]));
      const slanted = (coordMap.slnt ?? 0) !== 0 || (coordMap.ital ?? 0) >= 0.5;
      let buffer = master.buffer;
      let fk = master.fk;
      let metrics: ReturnType<typeof fontMetricsOf> = { unitsPerEm: master.unitsPerEm, baselineRatio: master.baselineRatio, ascentMinusDescent: master.ascentMinusDescent, ascent: master.ascent, descent: master.descent, lineGap: master.lineGap };
      if (rebuild) {
        let r: ReturnType<typeof instantiateFont>;
        try {
          r = instantiateFont(master.buffer, v.info, coords);
        } catch (e) {
          if (!v.info.cff2) {
            // 表が壊れていて実体を作れない可変フォント (gvar・glyf の位置が範囲の外など): 文書の全体を誤りにせず、既定の形のまま使って知らせる
            v.failed = true;
            const why = e instanceof Error ? e.message : String(e);
            this.onNotice(
              diag('font/variable-failed', msg(
                `${master.family}: 可変フォントのインスタンスを作れません (${why})。既定の形 (default instance) で組み、太さ・幅などの軸は効きません`,
                `${master.family}: cannot instantiate the variable font (${why}); the default instance is used and the weight, width and other axes have no effect`,
              ), { font: master.family }),
            );
            return master;
          }
          // CFF2 の表・字形が読めない書体: 実体を作らず、既定の形のまま使う (CFF2 の輪郭は PDF に埋め込める形にできていない)
          v.failed = true;
          const why = e instanceof Error ? e.message : String(e);
          this.onNotice(
            diag('font/variable-failed', msg(
              `${master.family}: CFF2 の可変フォント (アウトラインが CFF2 の OpenType) のインスタンスを作れません (${why})。既定の形 (default instance) で組み、太さ・幅などの軸は効きません。PDF では文字が正しく出ないことがあります (TrueType のアウトラインの可変フォントか、静的なフォントを使ってください)`,
              `${master.family}: cannot instantiate the CFF2 variable font (${why}); the default instance is used and the weight, width and other axes have no effect. Glyphs may not render correctly in the PDF (use a variable font with TrueType outlines, or static fonts)`,
            ), { font: master.family }),
          );
          return master;
        }
        for (const n of r.notes) this.onNotice(diag('font/repaired', `${master.family}: ${n}`, { font: master.family }));
        buffer = r.buffer;
        try {
          ({ buffer, fk } = openFontkit(buffer, (m, kind) => this.onNotice(diag(fontNoticeCode(kind), `${master.family}: ${m}`, { font: master.family })), false));
        } catch (e) {
          // 作った実体が読めない (元の表の壊れ方による): 既定の形のまま使う
          v.failed = true;
          const why = e instanceof Error ? e.message : String(e);
          this.onNotice(diag('font/variable-failed', msg(`${master.family}: 可変フォントのインスタンスを作れません (${why})。既定の形 (default instance) で組みます`, `${master.family}: cannot instantiate the variable font (${why}); the default instance is used`), { font: master.family }));
          return master;
        }
        metrics = fontMetricsOf(fk);
      }
      // PostScript 名: 「ファミリー名_値+札…」(既定の値でない軸だけ。Adobe Technical Note #5902 の、名前の無い実体の名前の作り方に倣う)
      const prefix = variationNamePrefix(master.buffer) || (master.postscriptName ?? master.family).replace(/[^A-Za-z0-9-]/g, '');
      const ps = isDefault ? (master.postscriptName ?? prefix) : prefix + axes.map((a, i) => (coords[i] !== a.default ? `_${num(coords[i])}${a.tag.replace(/[^A-Za-z0-9]/g, '')}` : '')).join('');
      lf = {
        key: `${master.key}{${axes.map((a, i) => `${a.tag}=${num(coords[i])}`).join(',')}}`,
        family: groupOf(master) + variationSuffix({ ...own, settings: extra }),
        weight: effW,
        buffer,
        fk,
        ...metrics,
        postscriptName: ps.slice(0, 127),
        ...(master.fullName ? { fullName: master.fullName } : {}),
        instanceOf: { master, coords: coordMap, ...(slanted ? { slanted: true } : {}) },
      };
      if (this.canvasInstances && rebuild) registerInstanceFace(lf);
    }
    // 元の書体の側に覚える数の上限: 実体のバイト列の合計が 200MB ほどに収まる数 (4〜256)。超えたら古いものから忘れる
    const cap = Math.max(4, Math.min(256, Math.floor(200e6 / Math.max(1, master.buffer.byteLength))));
    while (v.instances.size >= cap) v.instances.delete(v.instances.keys().next().value!);
    v.instances.set(key, lf);
    this.hand(id, lf);
    return lf;
  }
  /** lf が可変フォントの元の書体なら、いまの指定 (varNow) と太さの形。ほかの書体はそのまま */
  private use(lf: LoadedFont, weight: number): LoadedFont {
    return lf.variable ? this.instance(lf, weight, this.varNow) : lf;
  }
  /** いま引いている書体の名前に付いていた、軸の値の指定 (get・getForChar・getForCluster の呼び出しの間だけ) */
  private varNow: VariationRequest | undefined;
  private varKey = '';

  /**
   * family + weight に最も近い登録フォントを返す。family 不明なら最初に登録されたファミリ。
   * 名前に軸の値の指定の印 (variationSuffix) が付いていれば、可変フォントは、その指定の実体を返す
   */
  get(family: string | undefined, weight = 400): LoadedFont {
    // 字ごと (PDF の書き出しでは字ごとに 2 度) に呼ばれるので、結果を覚える (下の find は呼ぶたびに配列を作る)
    // 軸の値の指定のある名前を引いている間 (varNow) の、印の無い名前は、指定ごとに分けて覚える
    const memoKey = this.varKey && family !== undefined && family.charCodeAt(family.length - 1) !== 125 ? family + this.varKey : family;
    let byWeight = this.getMemo.get(memoKey);
    if (!byWeight) this.getMemo.set(memoKey, (byWeight = new Map()));
    const memo = byWeight.get(weight);
    if (memo) return memo;
    const r = this.find(family, weight);
    byWeight.set(weight, r);
    return r;
  }
  /** get の結果 (書体名・太さごと)。書体の登録・欧文の書体の指定・書体の組の定義で消す (forCharMemo と同時) */
  private getMemo = new Map<string | undefined, Map<number, LoadedFont>>();
  /** 名前 family の印を外し、その指定を varNow にして fn を呼ぶ (印が無ければ、いまの varNow のまま) */
  private withRequest<T>(family: string | undefined, fn: (plain: string | undefined) => T): T {
    if (family === undefined || family.charCodeAt(family.length - 1) !== 125) return fn(family);
    const [plain, req, suffix] = splitVariation(family);
    if (!req) return fn(family);
    const was = this.varNow;
    const wasKey = this.varKey;
    this.varNow = req;
    this.varKey = suffix;
    try {
      return fn(plain);
    } finally {
      this.varNow = was;
      this.varKey = wasKey;
    }
  }
  private find(family0: string | undefined, weight: number): LoadedFont {
    return this.withRequest(family0, (family) => {
      // 範囲つきの書体の組は、空白 (U+0020) を受け持つ face (後に定義したものから。Fonts 4 §5.2 の first available font)。
      // 字ごとの選び分けは getForChar
      // 順の列を持つ組 (defineStack の list) は、その基本の書体 (別の組の名前・範囲つきの書体の組の名前のこともある) をもう 1 段たどる
      const listed = family ? this.stacks.get(family) : undefined;
      const target = listed?.list ? listed.base : family;
      const loaded = target ? [...(this.ranged.get(target) ?? [])].reverse().filter((f) => this.isLoaded(f.family) && (!f.same || this.sameApplies(f.same, weight))) : [];
      const rangedFirst = (loaded.find((f) => !f.ranges || f.ranges.some(([a, b]) => a <= 0x20 && 0x20 <= b)) ?? loaded[loaded.length - 1])?.family;
      // 組の基本の書体が、また組の名前のこと (総称の和文の書体を差し替えたとき: 既定の和文の書体の名前が、差し替えた書体の組になる。
      // fontMapping の setGenericFont) は、組の名前をたどる (順の列を持つ組は除く。輪になっても止まるよう、たどる数を限る)
      let real = rangedFirst ?? target;
      for (let k = 0; !rangedFirst && real && k < 4; k++) {
        const st = this.stacks.get(real);
        if (!st || st.list) break;
        real = st.base;
      }
      const fam = real && this.isLoaded(real) ? real : this.fallbackFamily;
      if (!fam) throw new KumioriFontError('font/none-registered', msg('フォントが 1 つも登録されていません', 'no font is registered'));
      // 幅 → 傾き → 太さの順に絞る (Fonts 4 §5.2)。傾き・幅を持つ書体の無いファミリーは、太さだけ (今までと同じ)
      const faces = this.matchShape(this.facesOf(fam));
      // 可変フォントのあるファミリーは、太さの範囲で選ぶ (Fonts 4 §5.2)。選んだ書体が可変フォントなら、その太さ・指定の実体
      if (faces.some((f) => f.variable)) return this.use(faces[matchWeightRange(faces.map(weightRangeOf), weight)], weight);
      return faces.find((f) => f.weight === weight) ?? faces[nearestWeightIndex(faces.map((f) => f.weight), weight)];
    });
  }

  /**
   * ファミリー名 name の書体 (照合のときの名前 = 傾き・幅の印を外した名前が name の書体と、name が別名 (addFamilyAlias) の書体)。登録の順
   */
  private facesOf(name: string): LoadedFont[] {
    const alias = this.aliases.get(name);
    const out: LoadedFont[] = [];
    for (const f of this.fonts.values()) if (groupOf(f) === name || alias?.has(f.key)) out.push(f);
    return out;
  }
  /**
   * ファミリーの別名 (別名 → その名前で指す書体の key)。幅の違う書体が 1 つのファミリーにまとまっているとき
   * (Arial Narrow は、ファミリー名 (name 表の nameID 16) が Arial で、幅 (OS/2 の usWidthClass) が condensed の書体)、
   * その書体だけを指す元の名前 (nameID 1 の "Arial Narrow") を別名として覚える。CSS Fonts 4 §5.2: ファミリー名は、入っている書体から探す
   * (書体の別名を含めてよい)。別名で引いたときは、その書体の中だけで傾き・太さを照合する
   */
  private aliases = new Map<string, Set<string>>();
  /** いま読み込んであるファミリー family のすべての書体を、別名 alias でも指す (addFamilyAlias をそれぞれに) */
  addFamilyAliasOf(alias: string, family: string) {
    for (const f of [...this.fonts.values()]) if (groupOf(f) === family) this.addFamilyAlias(alias, f);
  }
  addFamilyAlias(alias: string, font: LoadedFont) {
    let set = this.aliases.get(alias);
    if (!set) this.aliases.set(alias, (set = new Set()));
    set.add(font.key);
    this.forCharMemo.clear();
    this.clusterMemo.clear();
    this.getMemo.clear();
    this.generation++;
  }
  /**
   * 幅 → 傾きの順に、書体の並びを絞る (CSS Fonts 4 §5.2 の font-width・font-style の照合。その後の太さの照合は find)。
   * 指定は、いま引いている名前の印 (varNow: wdth・ital・slnt)。傾き・幅を持つ書体が 1 つも無ければ、並びのまま返す。
   *  - 幅: 求める幅を含む書体があれば、それら。無ければ、求める幅が 100% 以下なら狭い方 (近い順) → 広い方 (近い順)、100% を超えるなら逆
   *  - 傾き: italic は 斜体 → 斜め → 立体。oblique (11deg 以上) は 斜め → 斜体 → 立体。normal と、11deg より小さい・負の oblique は
   *    立体 → 斜め → 斜体 (§5.2: 11deg より小さい角度は、0 に向かって探すので、立体が先)。斜体と斜めの角度の細かい照合はしない
   *    (静的な書体は、角度を持たない 1 つの斜体・斜めとして扱う。可変フォントの slnt・ital の軸は instance が決める)
   */
  private matchShape(faces: LoadedFont[]): LoadedFont[] {
    if (!faces.some((f) => f.style || f.width !== undefined)) return faces;
    const req = this.varNow;
    const ranges = faces.map(widthRangeOf);
    const w = this.widthMatchAh ? nearestWidth(ranges, req?.wdth ?? 100) : matchWidth(ranges, req?.wdth ?? 100);
    let set = faces.filter((_, i) => ranges[i][0] <= w && w <= ranges[i][1]);
    const order: Array<FaceStyle | undefined> = req?.ital ? ['italic', 'oblique', undefined] : req?.slnt !== undefined && req.slnt >= 11 ? ['oblique', 'italic', undefined] : [undefined, 'oblique', 'italic'];
    for (const s of order) {
      const hit = set.filter((f) => f.style === s);
      if (hit.length) {
        set = hit;
        break;
      }
    }
    return set;
  }
  /**
   * 字を持つ書体を、読み込み済みのすべての書体から探すとき (並びのどの書体も持たない字。§5.2 の installed font fallback) の順:
   * 太さの近い順 (今までと同じ)。同じ近さの中では、ファミリーの登録の順で、同じファミリーの中は、いまの指定の傾き・幅に合う書体が先
   * (立体の指定の字に、先に登録した斜体の書体・幅の狭い書体を使わない)。傾き・幅を持つ書体が無ければ、今までと同じ順
   */
  /**
   * 後備の順。base (指定の書体) を渡せば、字を限った書体 (OS の書体。adopt の onlyChars) を、ほかの書体の後ろに、
   * base と同じ種類の書体 → 種類の分からない書体 → ほかの種類の書体の順で並べる (fontKind.ts の kindRank)。ほかの書体の順は変えない
   */
  private fallbackOrder(weight: number, base?: LoadedFont): LoadedFont[] {
    const order = this.plainFallbackOrder(weight);
    if (!this.limitedKinds.size) return order;
    const want = base ? this.kindOf(base) : 'serif';
    const rank = (f: LoadedFont) => kindRank(want, this.limitedKinds.get(f.key)!);
    const limited = order.filter((f) => this.limitedKinds.has(f.key));
    // 同じ順位の中は、登録の順のまま (sort は安定)
    return [...order.filter((f) => !this.limitedKinds.has(f.key)), ...limited.sort((a, b) => rank(a) - rank(b))];
  }

  /**
   * 書体の指定 (family・weight) の所の字に、OS の書体の後備を探すときの種類 (fallbackOrder が先にする種類。kindRank と同じく、
   * sans のほかは serif として扱う)。組む前に、文書の字がどの種類の OS の書体を要るかを見込むのに使う (fontMapping.ts の missingCharKinds)
   */
  systemKindFor(family: string | undefined, weight: number): 'serif' | 'sans' {
    return this.kindOf(this.get(family, weight)) === 'sans' ? 'sans' : 'serif';
  }

  /**
   * 書体の種類 (指定の書体として。OS の書体の後備の順を決める)。既定の書体は、値によらず決めておく (明朝の組は serif、ゴシックの組は sans)。
   * ほかの書体は、OS/2 の panose・sFamilyClass と名前から (fontKind.ts の classifyFontKind)
   */
  private kindOf(lf: LoadedFont): SystemFontKind {
    const master = lf.instanceOf?.master ?? lf;
    const fixed = DEFAULT_FONT_KINDS.get(master.baseFamily ?? master.family) ?? DEFAULT_FONT_KINDS.get(master.family);
    if (fixed) return fixed;
    let k = fontKinds.get(master);
    if (!k) {
      const os2 = (fontTables(master) as unknown as { 'OS/2'?: { panose?: number[]; sFamilyClass?: number } })['OS/2'];
      k = classifyFontKind({ panose: os2?.panose ?? [], familyClass: os2?.sFamilyClass ?? 0, family: master.family });
      fontKinds.set(master, k);
    }
    return k;
  }

  private plainFallbackOrder(weight: number): LoadedFont[] {
    const all = [...this.fonts.values()];
    const byWeight = (a: LoadedFont, b: LoadedFont) => Math.abs(a.weight - weight) - Math.abs(b.weight - weight);
    if (!all.some((f) => f.style || f.width !== undefined)) return all.sort(byWeight);
    const groupIndex = new Map<string, number>();
    all.forEach((f, i) => {
      if (!groupIndex.has(groupOf(f))) groupIndex.set(groupOf(f), i);
    });
    const req = this.varNow;
    const wantStyle: FaceStyle | undefined = req?.ital ? 'italic' : req?.slnt !== undefined && req.slnt >= 11 ? 'oblique' : undefined;
    const wantWidth = req?.wdth ?? 100;
    const styleCost = (f: LoadedFont) => (f.style === wantStyle ? 0 : f.style && wantStyle ? 1 : 2);
    const widthCost = (f: LoadedFont) => Math.abs((f.width ?? 100) - wantWidth);
    return all.sort((a, b) => byWeight(a, b) || groupIndex.get(groupOf(a))! - groupIndex.get(groupOf(b))! || styleCost(a) - styleCost(b) || widthCost(a) - widthCost(b));
  }

  /**
   * family の欧文 (ASCII・Latin-1・Latin Extended) を latinFamily のフォントで組む。
   * 日本語フォントの欧文は幅が広く、Times / Arial など欧文フォント前提の組版 (XSL-FO の文書など) と行の長さがずれるため。
   * latinFamily が字形を持たない文字は、元のフォントにフォールバックする。
   */
  /** setLatinFallback で決めた、その書体の欧文の代わりの書体 (無ければ undefined) */
  latinFallbackOf(family: string): string | undefined {
    return this.latinFor.get(family);
  }

  setLatinFallback(family: string, latinFamily: string) {
    this.latinFor.set(family, latinFamily);
    this.forCharMemo.clear();
    this.clusterMemo.clear();
    this.getMemo.clear();
    this.generation++;
  }

  private stacks = new Map<string, { base: string; latin?: string; first?: boolean; symbol?: string; list?: readonly string[] }>();

  /**
   * 範囲つきの書体の組 (CSS の @font-face の unicode-range。Fonts 4 §4.5): 名前 → face の並び (登録した書体名と、受け持つ字の範囲)。
   * 字ごとに、範囲に入り、その字形を持つ最初の face を使う
   */
  private ranged = new Map<string, RangedFace[]>();
  defineRanged(name: string, faces: RangedFace[]) {
    this.ranged.set(name, faces);
    this.forCharMemo.clear();
    this.clusterMemo.clear();
    this.getMemo.clear();
    this.generation++;
  }
  /**
   * 記述子の組が同じ face の、後の定義 (RangedFace.same) を、その太さの指定で使うか: 先の定義のファミリーで太さを照合した結果 (Fonts 4 §5.2) が、
   * その face の太さのとき。先の定義の書体が読み込まれていなければ、後の定義だけがその組
   */
  private sameApplies(same: NonNullable<RangedFace['same']>, weight: number): boolean {
    if (!this.isLoaded(same.family)) return true;
    const hit = this.get(same.family, weight);
    const face = hit.instanceOf?.master ?? hit;
    // 傾き・幅の記述子も同じ face のときだけ (記述子の組が同じ face どうしを重ねる)
    return face.weight === same.weight && face.style === same.style && face.width === same.width;
  }
  private pickRanged(name: string, weight: number, ch: string): LoadedFont | undefined {
    const faces = this.ranged.get(name);
    if (!faces) return undefined;
    const cp = ch.codePointAt(0) ?? 0;
    // 範囲が重なるときは、後に定義した face から調べる (Fonts 4 §4.5.1)
    for (const f of [...faces].reverse()) {
      if (f.ranges && !f.ranges.some(([a, b]) => cp >= a && cp <= b)) continue;
      if (!this.isLoaded(f.family)) continue;
      if (f.same && !this.sameApplies(f.same, weight)) continue;
      const lf = this.get(f.family, weight);
      if (this.hasGlyph(lf, ch)) return lf;
    }
    return undefined;
  }

  /**
   * 「欧文は latin、和文は base」という指定に名前 (alias) を付ける。FO の font-family="Times New Roman, MS 明朝" のように、
   * 欧文用と和文用で別のフォントを並べる指定を表す。latin を省けば、base のフォントだけで組む (欧文も base の字形)。
   * first を付けると、latin が持つ字は (欧文に限らず「…」なども) すべて latin で組む (CSS の font-family の並びの先頭の書体)。
   * symbol を付けると、latin が持たない記号 (● など。和文の字・全角の字を除く) を、base より先に symbol の書体で組む (欧文の文書)。
   * list を付けると、順のある書体の列 (CSS の font-family の並び。CSS Fonts 4 §5.2) になる: 字ごとに、列の前から順に、その字を持つ最初の書体を使う (findInList)。
   * 列の項目は、読み込んだ書体のファミリ・範囲つきの書体の組 (defineRanged)・別の組 (総称の写し先の、和文 + 欧文の組) の名前。
   * このとき base は、組の基本の書体 (get が返す書体。行の基準などに使う) を決める名前で、latin は使わない
   */
  defineStack(alias: string, base: string, latin?: string, opts: { first?: boolean; symbol?: string; list?: readonly string[] } = {}) {
    // 同じ定義をもう 1 度しても、覚えた結果 (字ごとの書体・行分け) は消さない (HTML の取り込みは、要素ごとに同じ並びを定義し直す。
    // 順の列は、項目の総称の組も一緒に定義し直すので、そのたびに消すと、取り込みの途中の字の幅の計算が毎回やり直しになる)
    const old = this.stacks.get(alias);
    if (old && old.base === base && old.latin === latin && !!old.first === !!opts.first && old.symbol === (opts.symbol || undefined) && (old.list?.join('\u0000') ?? null) === (opts.list?.join('\u0000') ?? null)) return;
    this.forCharMemo.clear();
    this.clusterMemo.clear();
    this.getMemo.clear();
    this.generation++;
    this.stacks.set(alias, { base, latin, ...(opts.first ? { first: true } : {}), ...(opts.symbol ? { symbol: opts.symbol } : {}), ...(opts.list ? { list: [...opts.list] } : {}) });
  }

  /** defineStack で決めた組の定義 (組でない名前は undefined) */
  stackOf(alias: string): Readonly<{ base: string; latin?: string; first?: boolean; symbol?: string; list?: readonly string[] }> | undefined {
    return this.stacks.get(alias);
  }

  /** その名前の書体 (読み込み済みのファミリ、または defineStack の別名) があるか */
  has(family0: string): boolean {
    const family = splitVariation(family0)[0];
    return this.stacks.has(family) || this.isLoaded(family);
  }

  /** 1 文字のためのフォント (欧文フォントの指定があり、その字形があればそちら) */
  getForChar(family: string | undefined, weight: number, ch: string): LoadedFont {
    // 書体名 → 太さ → 字 の入れ子で引く (呼ぶたびに文字列のキーを組み立てない)
    let byWeight = this.forCharMemo.get(family);
    if (!byWeight) this.forCharMemo.set(family, (byWeight = new Map()));
    let byChar = byWeight.get(weight);
    if (!byChar) byWeight.set(weight, (byChar = new Map()));
    const memo = byChar.get(ch);
    if (memo) return memo;
    const r = this.findForChar(family, weight, ch);
    byChar.set(ch, r);
    return r;
  }
  /** getForChar の結果 (書体名・太さ・字ごと)。書体の登録・欧文の書体の指定・書体の組の定義で消す */
  private forCharMemo = new Map<string | undefined, Map<number, Map<string, LoadedFont>>>();
  /** 書体の登録・欧文の書体・書体の組が変わるたびに増える (行分けの結果を覚えたものが古くなったかを見る) */
  generation = 0;
  private findForChar(family0: string | undefined, weight: number, ch: string): LoadedFont {
    // 欧文の書体で組む語の字 (latinWordFamily の名前): 印を外して、ギリシャ文字・キリル文字も欧文の字として選ぶ
    if (family0?.endsWith(LATIN_WORD)) {
      const was = this.latinWordNow;
      this.latinWordNow = true;
      try {
        return this.findForChar(family0.slice(0, -LATIN_WORD.length) || undefined, weight, ch);
      } finally {
        this.latinWordNow = was;
      }
    }
    return this.withRequest(family0, (family) => this.findForCharPlain(family, weight, ch));
  }
  /** findForChar の本体 (名前の印は外してある。軸の値の指定は varNow) */
  private findForCharPlain(family: string | undefined, weight: number, ch: string): LoadedFont {
    const listed = family ? this.stacks.get(family)?.list : undefined;
    if (listed) return this.findInList(family!, listed, weight, ch);
    if (family && this.ranged.has(family) && !/[\s\u0000-\u001f]/.test(ch)) { // Unicode の空白: 空白の字か (U+3000・U+00A0 なども。幅を持つ空白は WIDE_SPACE で別に見る)
      const r = this.pickRanged(family, weight, ch);
      if (r) return r;
    }
    const base = this.get(family, weight);
    const stack = family ? this.stacks.get(family) : undefined;
    const lf = stack ? stack.latin : this.latinFor.get(groupOf(base));
    // 欧文の書体が範囲つきの書体の組なら、字ごとに face を選ぶ
    if (lf && this.ranged.has(lf) && (this.latinChar(ch) || (stack?.first && !/[\s\u0000-\u001f]/.test(ch)))) { // Unicode の空白: 空白の字か (U+3000・U+00A0 なども。幅を持つ空白は WIDE_SPACE で別に見る)
      const r = this.pickRanged(lf, weight, ch);
      if (r) return r;
    }
    if (lf && (this.latinChar(ch) || (stack?.first && !/[\s\u0000-\u001f]/.test(ch)))) { // Unicode の空白: 空白の字か (U+3000・U+00A0 なども。幅を持つ空白は WIDE_SPACE で別に見る)
      const f = this.isLoaded(lf) ? this.get(lf, weight) : undefined;
      if (f && this.hasGlyph(f, ch)) return f;
    }
    // 欧文の文書の記号: 欧文の書体が持たなければ、和文の書体より先に記号用の欧文の書体で
    if (stack?.symbol && !isCjkChar(ch) && !/\s/.test(ch) && this.isLoaded(stack.symbol)) { // Unicode の空白: 空白の字 (U+3000 なども) は記号の書体で探さない
      const f = this.get(stack.symbol, weight);
      if (this.hasGlyph(f, ch)) return f;
    }
    // 基本の書体が持たない字 (ヘブライ語・記号など): 欧文の書体、読み込み済みのほかの書体の順に、その字を持つ書体を探す。
    // 幅を持つ空白 (U+0020・U+00A0・U+3000 など) も同じ: 空白の字形を持たない書体 (絵文字の書体・アイコンの書体など) を指定した行で、
    // 空白を「字が無い」しるしにしない (CSS Fonts 4 §5.2 の書体の選び方に、空白の特別な扱いは無い。HTML の font-family の並び
    // (findInList) と同じ)。改行・タブなどの制御の字は、字形を探さない
    if ((!/[\s\u0000-\u001f]/.test(ch) || WIDE_SPACE.test(ch)) && !this.hasGlyph(base, ch)) { // Unicode の空白: 空白の字か (U+3000・U+00A0 なども。幅を持つ空白は WIDE_SPACE で別に見る)
      // 探す順は、いまの指定の傾き・幅にもよる (fallbackOrder) ので、指定の印 (varKey) ごとに覚える
      const key = `${base.key}|${this.varKey}|${ch}`;
      let hit = this.charFallback.get(key);
      if (hit === undefined) {
        const cands = [
          ...(lf && this.isLoaded(lf) ? [this.get(lf, weight)] : []),
          ...this.fallbackOrder(weight, base),
        ];
        // 既定で絵文字の表示になる字 (UTS #51) は、色つきの書体を先に探す (色つきの書体が無ければ、順は変わらない)
        hit = orderByPresentation(cands, ch).find((f) => f !== base && f !== base.instanceOf?.master && this.hasGlyph(f, ch)) ?? null;
        this.charFallback.set(key, hit);
      }
      if (hit) return this.use(hit, weight);
    }
    return base;
  }
  /** いま選んでいる字が、欧文の書体で組む語 (ギリシャ文字・キリル文字が 2 字以上続く語) の字か (findForChar・getForCluster の呼び出しの間だけ) */
  private latinWordNow = false;
  /** 欧文の書体 (和欧の混植の組の欧文の側) で組む字か: 欧文の字と、欧文の書体で組む語の中のギリシャ文字・キリル文字 */
  private latinChar(ch: string): boolean {
    // 欧文の語に付く分綴の字 U+2010 (HYPHEN) も、語の字と同じ欧文の書体で (和文の書体の全角のハイフンにしない。inlineFlatten の hyphenAtoms)
    return isLatinForFallback(ch) || (this.latinWordNow && (isGreekCyrillicLetter(ch) || ch === '\u2010'));
  }
  /**
   * 書体の名前 family の、「欧文の書体で組む語の字」用の名前。getForChar・getForCluster に渡すと、和欧の混植の組 (総称・既定の書体、
   * font-family の並びの中のそれら) で、ギリシャ文字・キリル文字を欧文の字と同じに選ぶ (欧文の書体がその字を持てば欧文の書体。
   * 持たなければ、これまでどおりの後備)。混植の組でない書体 (作者が指定した書体・読み込んだ書体) では、何も変わらない
   */
  latinWordFamily(family: string | undefined): string {
    return (family ?? '') + LATIN_WORD;
  }
  /** 基本の書体が持たない字の、代わりの書体 (null は、どの書体も持たない) */
  private charFallback = new Map<string, LoadedFont | null>();

  /** そのファミリの書体が 1 つでも読み込まれているか */
  private isLoaded(family: string): boolean {
    const alias = this.aliases.get(family);
    for (const f of this.fonts.values()) if (groupOf(f) === family || alias?.has(f.key)) return true;
    return false;
  }

  /**
   * 順のある書体の列 (defineStack の list) の 1 つの項目が、その字に使う書体 (その項目のどの書体も字を持たなければ undefined)。
   * CSS Fonts 4 §5.2: 並びの名前ごとに、その字の字形があるかを見て、無ければ次の名前へ進む。
   *  - 範囲つきの書体の組: 範囲に入り、字形を持つ face (pickRanged。§5.2 の composite face)
   *  - 別の組・欧文の代わりの書体を持つ書体 (総称の写し先。§2.1.5: 総称は、字の範囲によって別の書体を組み合わせたものでよい):
   *    その組の中の選び方 (欧文の字は欧文の書体、欧文の文書の記号は記号の書体、ほかは基本の書体。findForChar と同じ) で、字形を持つもの
   *  - 読み込んだ書体のファミリ: その書体が字形を持てば、その書体
   * 項目の外 (読み込み済みのほかの書体) へは探しに行かない
   */
  private pickInEntry(entry: string, weight: number, ch: string): LoadedFont | undefined {
    const blank = /[\s\u0000-\u001f]/.test(ch); // Unicode の空白: 空白の字か (U+3000・U+00A0 なども。幅を持つ空白は WIDE_SPACE で別に見る)
    if (this.ranged.has(entry)) {
      if (!blank) return this.pickRanged(entry, weight, ch);
      // 空白は、空白を受け持つ face (get)。face が 1 つも読み込まれていなければ、この項目は無い
      if (!this.ranged.get(entry)!.some((f) => this.isLoaded(f.family))) return undefined;
      const f = this.get(entry, weight);
      return this.hasGlyph(f, ch) ? f : undefined;
    }
    const stack = this.stacks.get(entry);
    const baseName = stack ? stack.base : entry;
    const lf = stack ? stack.latin : this.latinFor.get(baseName);
    if (lf && (this.latinChar(ch) || (stack?.first && !blank))) {
      if (this.ranged.has(lf)) {
        const r = this.pickRanged(lf, weight, ch);
        if (r) return r;
      } else if (this.isLoaded(lf)) {
        const f = this.get(lf, weight);
        if (this.hasGlyph(f, ch)) return f;
      }
    }
    if (stack?.symbol && !isCjkChar(ch) && !/\s/.test(ch) && this.isLoaded(stack.symbol)) { // Unicode の空白: 空白の字 (U+3000 なども) は記号の書体で探さない
      const f = this.get(stack.symbol, weight);
      if (this.hasGlyph(f, ch)) return f;
    }
    if (this.isLoaded(baseName)) {
      const f = this.get(baseName, weight);
      if (this.hasGlyph(f, ch)) return f;
    }
    // 基本の書体が持たない字 (記号など) を、欧文の書体が持つとき
    if (lf && !blank && !this.ranged.has(lf) && this.isLoaded(lf)) {
      const f = this.get(lf, weight);
      if (this.hasGlyph(f, ch)) return f;
    }
    return undefined;
  }

  /**
   * 順のある書体の列 (CSS の font-family の並び) から、1 字の書体を選ぶ (CSS Fonts 4 §5.2)。
   *  1. 列の前から順に、その字を持つ最初の項目の書体 (空白も同じ。§5.2 の手順に、空白の特別な扱いは無い)
   *  2. 列のどの項目も持たない字: 読み込み済みのほかの書体 (列に無い書体。§5.2 の installed font fallback に当たる) から、太さの近い順
   *  3. どの書体も持たない字と、どの項目も持たない空白・制御の字: 組の基本の書体 (その書体の「字が無い」しるしになる)
   */
  private findInList(family: string, list: readonly string[], weight: number, ch: string): LoadedFont {
    for (const entry of list) {
      const f = this.pickInEntry(entry, weight, ch);
      if (f) return f;
    }
    if (!/[\s\u0000-\u001f]/.test(ch)) { // Unicode の空白: 空白の字か (U+3000・U+00A0 なども。幅を持つ空白は WIDE_SPACE で別に見る)
      const hit = orderByPresentation(this.fallbackOrder(weight, this.get(family, weight)), ch).find((f) => this.hasGlyph(f, ch));
      if (hit) return this.use(hit, weight);
    }
    return this.get(family, weight);
  }

  /**
   * 字の単位 (書記素クラスタ。基底の字 + 結合文字、絵文字の並びなど) をまとめて組む書体。クラスタは 1 つの書体で組む
   * (基底の字と結合文字を同じ書体で組まないと、結合文字の位置が合わない。CSS Fonts 4 §5.3 Cluster matching)。
   *  1. 基底の字の書体 (getForChar) が、並びの字をすべて持てば、その書体
   *  2. 無ければ、並びのほかの字に選ばれる書体・読み込み済みのほかの書体の順に、並びの字をすべて持つ書体 (絵文字の並びを持つ書体など)。
   *     順のある書体の列 (defineStack の list。CSS の font-family の並び) では、その前に、列の前から順に探す (§5.3 の手順 1)
   *  3. どの書体も並び全体を持たなければ null (呼び出し側が、並びを分けて字ごとに組む)
   * 字形を持たなくてよい字 (描かない字: ZWJ・異体字セレクタ・タグなど。Default_Ignorable_Code_Point) は、持つかどうかを見ない
   */
  getForCluster(family: string | undefined, weight: number, unit: string): LoadedFont | null {
    const key = `${family ?? ''}\u0000${weight}\u0000${unit}`;
    const memo = this.clusterMemo.get(key);
    if (memo !== undefined) return memo;
    const chars = [...unit];
    const need = chars.filter((c, k) => k === 0 || !DEFAULT_IGNORABLE.test(c));
    const covers = (f: LoadedFont) => need.every((c) => this.hasGlyph(f, c));
    const base = this.getForChar(family, weight, chars[0]);
    let hit: LoadedFont | null = base;
    // 異体字セレクタによる表示の指定 (U+FE0F = 絵文字の表示、U+FE0E = 文字の表示。UTS #51 ED-8・ED-9): 基底の字の書体が並びの字を持っていても、
    // 指定と違う種類の書体 (絵文字の表示に、色つきの表の無い書体。文字の表示に、色つきの書体) なら、指定に合う書体をほかから探す
    // (CSS Fonts 4 §5.3: 異体字セレクタの付いた並びは、その並びに合う字形を後備の書体から探してから、基底の字だけで選ぶ)
    const shown = presentationOf(unit);
    const suits = (f: LoadedFont) => !shown?.explicit || (shown.want === 'emoji') === !!colorFontOf(f);
    if (!covers(base) || !suits(base)) {
      // 順のある書体の列 (defineStack の list) は、列の前から順に、並びの字をすべて持つ書体を探す (§5.3 の手順 1: 並びのファミリーを 1 つずつ見る)
      const latinWord = !!family?.endsWith(LATIN_WORD);
      const named = latinWord ? family!.slice(0, -LATIN_WORD.length) : family;
      hit = this.withRequest(named, (plain) => {
        const list = plain ? this.stacks.get(plain)?.list : undefined;
        const was = this.latinWordNow;
        this.latinWordNow = latinWord;
        let listed: LoadedFont[];
        try {
          listed = list ? list.flatMap((e) => need.map((c) => this.pickInEntry(e, weight, c)).filter((f): f is LoadedFont => !!f)) : [];
        } finally {
          this.latinWordNow = was;
        }
        const cands = [...listed, ...need.slice(1).map((c) => this.getForChar(family, weight, c)), ...this.fallbackOrder(weight, base)];
        const other = (f: LoadedFont) => f !== base && f !== base.instanceOf?.master;
        const ordered = orderByPresentation(cands, unit);
        // 基底の字の書体が並びを持つのにここへ来るのは、表示の指定 (U+FE0F・U+FE0E) と書体の種類が合わないとき: 合う書体が無ければ、基底の字の書体のまま
        if (covers(base)) {
          const suited = ordered.find((f) => other(f) && covers(f) && suits(f));
          return suited ? this.use(suited, weight) : base;
        }
        const found = ordered.find((f) => other(f) && covers(f));
        return found ? this.use(found, weight) : null;
      });
    }
    if (this.clusterMemo.size > 20000) this.clusterMemo.clear();
    this.clusterMemo.set(key, hit);
    return hit;
  }
  /** getForCluster の結果 (書体名・太さ・並びごと)。forCharMemo と同時に消す */
  private clusterMemo = new Map<string, LoadedFont | null>();

  /** Canvas の ctx.font に渡す文字列 */
  cssFont(font: LoadedFont, sizePx: number): string {
    return `${font.weight} ${sizePx}px "${font.cssFamily ?? font.family}"`;
  }

  hasGlyph(font: LoadedFont, ch: string): boolean {
    if (this.limitedChars.size) {
      const only = this.limitedChars.get(font.instanceOf?.master.key ?? font.key);
      if (only && !only.has(ch)) return false;
    }
    const cp = ch.codePointAt(0)!;
    return fontTables(font).hasGlyphForCodePoint(cp);
  }
}

/**
 * 既定の書体の種類 (書体の値で決めると、版の違いで変わりうるので、名前で決めておく)。明朝の組 (Noto Serif JP・Tinos・XSL-FO の等幅の和文) は serif、
 * ゴシックの組 (Noto Sans JP・Arimo) は sans
 */
const DEFAULT_FONT_KINDS = new Map<string, SystemFontKind>([
  ['Noto Serif JP', 'serif'],
  ['Tinos', 'serif'],
  ['Kumiori Mono Serif', 'serif'],
  ['Noto Sans JP', 'sans'],
  ['Arimo', 'sans'],
]);
/** 書体の種類の覚え (書体ごと。fork の間で分け合う) */
const fontKinds = new WeakMap<LoadedFont, SystemFontKind>();

/** 幅を持つ空白の字 (字形で幅が決まる。改行・タブ・行と段落の区切りは含めない) */
const WIDE_SPACE = /^[ \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]$/;

/** 字形を持たなくても描ける字 (書体が組むときに隠す。ZWJ・ZWNJ・異体字セレクタ・タグなど) */
const DEFAULT_IGNORABLE = /^\p{Default_Ignorable_Code_Point}$/u;

/** latinWordFamily が書体の名前の後ろに付ける印 */
const LATIN_WORD = '\u0001latin-word';

/**
 * ギリシャ文字・キリル文字の字 (General_Category が L の字): ギリシャ (U+0370〜03FF)・キリル (U+0400〜052F)・Greek Extended (U+1F00〜1FFF)。
 * 字の組の詰め (kern) の対象 (inlineLayout.ts の isLatinAlnumOrPunct) と同じ範囲
 */
export function isGreekCyrillicLetter(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  return ((cp >= 0x370 && cp <= 0x52f) || (cp >= 0x1f00 && cp <= 0x1fff)) && /^\p{L}/u.test(ch);
}

/** sfnt ヘッダ (TrueType / OpenType / TTC) の簡易判定。SPA フォールバックの HTML を弾く */
/** 2 つのバイト列の中身が同じか */
function sameBytes(a: ArrayBuffer | undefined, b: ArrayBuffer): boolean {
  if (!a || a.byteLength !== b.byteLength) return false;
  if (a === b) return true;
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

function looksLikeFont(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 12) return false;
  const tag = new TextDecoder('latin1').decode(new Uint8Array(buf, 0, 4));
  return tag === 'OTTO' || tag === 'true' || tag === 'ttcf' || tag === '\u0000\u0001\u0000\u0000';
}

/** 和文 (中国語・韓国語を含む) の字・全角の字 (仮名・漢字・ハングル・CJK の約物・全角形) */
export function isCjkChar(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  return (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xffef) || cp >= 0x20000;
}

/** 欧文フォントで組む文字: ASCII・Latin-1 補助・Latin Extended-A/B・Latin Extended Additional (全角で組まれる記号 × ÷ § ¶ ° ± ¨ ´ は除く) */
export function isLatinForFallback(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || (cp >= 0x100 && cp <= 0x24f)) return !'§¨°±´¶×÷'.includes(ch);
  // Latin Extended Additional (ベトナム語の ế・ệ など、ローマ字の ṃ・ḥ など): 語のほかの字 (ASCII・Latin-1) と同じ欧文の書体で組む
  // (和文の書体がこの範囲の字を持つと、1 つの語の中で書体が混ざる)
  if (cp >= 0x1e00 && cp <= 0x1eff) return true;
  // 欧文の合字 (ﬀ ﬁ ﬂ ﬃ ﬄ ﬅ ﬆ)
  if (cp >= 0xfb00 && cp <= 0xfb06) return true;
  return false;
}

/**
 * 太さの後備 (CSS Fonts 4 §5.2 の font-weight の照合): 同じ太さが無いとき、
 * 400 は 500 → 軽い方 → 重い方、500 は 400 → 軽い方 → 重い方、400 未満は軽い方 → 重い方、500 より重いときは重い方 → 軽い方。
 * weights (登録した書体の太さ。空でない) の中で選ぶものの添え字を返す。同点 (同じ太さが複数) は先に登録したもの
 */
export function nearestWeightIndex(weights: readonly number[], weight: number): number {
  const exact = weights.indexOf(weight);
  if (exact >= 0) return exact;
  const pick = (test: (w: number) => boolean, better: (a: number, b: number) => boolean): number => {
    let best = -1;
    weights.forEach((w, i) => {
      if (test(w) && (best < 0 || better(w, weights[best]))) best = i;
    });
    return best;
  };
  // 軽い方のうち最も近いもの・重い方のうち最も近いもの
  const lighter = (limit: number) => pick((w) => w < limit, (a, b) => a > b);
  const heavier = (limit: number) => pick((w) => w > limit, (a, b) => a < b);
  if (weight === 400 && weights.includes(500)) return weights.indexOf(500);
  if (weight === 500 && weights.includes(400)) return weights.indexOf(400);
  const first = weight > 500 ? heavier(weight) : lighter(weight);
  if (first >= 0) return first;
  const second = weight > 500 ? lighter(weight) : heavier(weight);
  return second >= 0 ? second : 0;
}

/** 書体が選ばれる太さの範囲 (Fonts 4 §4.4・§5.2): 可変フォントは、font-weight の記述子の範囲 ('auto' は登録の太さ。記述子の無い、入っている書体は wght の軸の範囲) */
function weightRangeOf(f: LoadedFont): [number, number] {
  const v = f.variable;
  if (!v) return [f.weight, f.weight];
  if (Array.isArray(v.face.weight)) return v.face.weight;
  const wg = v.info.axes.find((a) => a.tag === 'wght');
  return v.face.weight === 'auto' || !wg ? [f.weight, f.weight] : [wg.min, wg.max];
}

/**
 * 書体が選ばれる幅の範囲 (百分率。Fonts 4 §4.4・§5.2): 静的な書体は、その幅 (標準は 100)。可変フォントは、font-width の記述子の範囲
 * (記述子の無い、入っている書体は wdth の軸の範囲。'auto' は、選ぶときは書体の幅 = 標準)
 */
function widthRangeOf(f: LoadedFont): [number, number] {
  const v = f.variable;
  if (v) {
    if (Array.isArray(v.face.width)) return v.face.width;
    const wd = v.info.axes.find((a) => a.tag === 'wdth');
    if (wd && v.face.width !== 'auto') return [wd.min, wd.max];
  }
  const w = f.width ?? 100;
  return [w, w];
}

/**
 * 幅の照合 (CSS Fonts 4 §5.2 の font-width)。書体の幅の範囲の並び (空でない) から、選ぶ幅の値を返す:
 *  - 求める幅を含む範囲があれば、求める幅
 *  - 無ければ: 求める幅が 100% 以下なら、狭い方を近い順 → 広い方を近い順。100% を超えるなら、広い方を近い順 → 狭い方を近い順
 */
/**
 * アンテナハウス互換の幅の照合 (FontManager.widthMatchAh): 求める幅にいちばん近い幅の書体。同じだけ離れていれば、標準の幅 (100%) に近い方。
 * 選んだ書体の幅と求める幅の違いは、字形を水平に拡縮して埋める (measurer.ts の stretchOf)。アンテナハウスのサンプル FO 集の font-stretch-1
 * (Arial と Arial Narrow を持つ sans-serif) で、semi-condensed (87.5%) は Arial を 87.5% に、ultra-condensed (50%) は Arial Narrow (75%) を
 * 50/75 に縮めて組む (見本の PDF の語の幅で確かめた)
 */
export function nearestWidth(ranges: ReadonlyArray<readonly [number, number]>, width: number): number {
  let best = width;
  let bestD = Infinity;
  for (const [a, b] of ranges) {
    const v = width < a ? a : width > b ? b : width;
    const d = Math.abs(v - width);
    if (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && Math.abs(v - 100) < Math.abs(best - 100))) ((best = v), (bestD = d));
  }
  return best;
}

export function matchWidth(ranges: ReadonlyArray<readonly [number, number]>, width: number): number {
  if (ranges.some(([a, b]) => a <= width && width <= b)) return width;
  // 範囲は求める幅を含まないので、丸ごと狭い方か広い方にある: 狭い方は上の端、広い方は下の端が最も近い値
  const below = ranges.filter(([, b]) => b < width).map(([, b]) => b);
  const above = ranges.filter(([a]) => a > width).map(([a]) => a);
  const narrower = below.length ? Math.max(...below) : undefined;
  const wider = above.length ? Math.min(...above) : undefined;
  return (width <= 100 ? (narrower ?? wider) : (wider ?? narrower)) ?? width;
}

/** 斜めの書体 (oblique) を指す印に書く角度 (度)。静的な書体は角度で照合しないので、斜めの書体と分かる値 (CSS の oblique の既定の角度) であればよい */
const OBLIQUE_FACE_ANGLE = 14;

/**
 * 太さの照合 (CSS Fonts 4 §5.2 の font-weight)。太さの範囲 (可変フォント) を持つ face を含む並びから、選ぶものの添え字を返す。
 *  - 求める太さを範囲に含む face があれば、それ (複数あれば先のもの)
 *  - 無ければ: 400〜500 は、求める太さから 500 までを昇順 → 求める太さより軽い方を降順 → 500 より重い方を昇順。
 *    400 未満は、軽い方を降順 → 重い方を昇順。500 より重いときは、重い方を昇順 → 軽い方を降順
 */
export function matchWeightRange(ranges: ReadonlyArray<readonly [number, number]>, weight: number): number {
  const inside = ranges.findIndex(([a, b]) => a <= weight && weight <= b);
  if (inside >= 0) return inside;
  // 範囲が求める太さを含まないので、face は丸ごと軽い方か重い方にある: 重い方は下の端、軽い方は上の端が最も近い値
  const above = (limit: number, max = Infinity) => {
    let best = -1;
    ranges.forEach(([a], i) => {
      if (a > limit && a <= max && (best < 0 || a < ranges[best][0])) best = i;
    });
    return best;
  };
  const below = (limit: number) => {
    let best = -1;
    ranges.forEach(([, b], i) => {
      if (b < limit && (best < 0 || b > ranges[best][1])) best = i;
    });
    return best;
  };
  const order = weight >= 400 && weight <= 500 ? [above(weight, 500), below(weight), above(500)] : weight < 400 ? [below(weight), above(weight)] : [above(weight), below(weight)];
  const hit = order.find((i) => i >= 0);
  return hit ?? 0;
}

/** 書体と、その可変フォントの実体の FontFace を、ブラウザ (document.fonts) から外す (ブラウザの外では何もしない) */
function dropBrowserFaces(lf: LoadedFont) {
  if (typeof document === 'undefined') return;
  for (const f of [lf, ...(lf.variable?.instances.values() ?? [])]) {
    if (!f.face) continue;
    document.fonts.delete(f.face);
    f.face = undefined;
  }
}

/**
 * 可変フォントの実体 (静的な書体にしたもの) を、ブラウザの document.fonts に登録する (Canvas の fillText で描くため)。
 * Canvas では、可変フォントの軸の値を自由には選べない: ctx.font で選べるのは太さだけで、幅は ctx.fontStretch の語 (9 段) だけ、
 * ctx.fontVariationSettings は無い (HTML の CanvasTextDrawingStyles)。そこで、測るのと同じ実体のバイト列を、別の名前の書体として登録する。
 * 読み込みが後で終わるブラウザでは (FontFace.load は非同期)、終わるまで face が無いので、字の輪郭で描く (canvasRenderer.ts)。
 * 測るのは、どちらのときも fontkit の実体 (measurer.ts)。登録する書体も同じバイト列なので、幅は食い違わない
 */
function registerInstanceFace(lf: LoadedFont) {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return;
  try {
    const cssFamily = lf.key;
    const face = new FontFace(cssFamily, lf.buffer.slice(0), { weight: String(Math.min(1000, Math.max(1, lf.weight))) });
    const ready = () => {
      document.fonts.add(face);
      lf.cssFamily = cssFamily;
      lf.face = face;
    };
    // バイト列から作った FontFace は、作った時点で読み込みが済んでいるブラウザがある (Chromium)。そのときは、すぐに使う
    if (face.status === 'loaded') ready();
    else face.load().then(ready, () => undefined);
  } catch {
    // 登録できなければ、輪郭で描く
  }
}
