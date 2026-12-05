/**
 * inlineFlatten — inline の木 (文字列・inline・ルビ・画像・脚注の参照・leader・縦中横など) を、行分割の単位 (Atom) の並びに平らにする。
 * 字の計測 (Measurer) はここで 1 度だけ行い、字間・word-spacing・合字・つながる字・双方向の制御文字・罫線つき inline の枠を atom に持たせる。
 * 改行の機会 (markLineBreaks)・約物の詰め (adjustJapaneseSpacing)・分綴・双方向の深さは、この後で inlineLayout.ts が付ける。
 * inline の種類ごとの処理は flattenText・flattenInlineElement・… に分かれ、flattenInline がそれらを順に呼ぶ
 */
import { featureMap } from './featureValues';
import type { LFootnote, LImage, LInline, LInlineContainer, LLeader, LPageNumberCitation, LRuby, LTateChuYoko, WritingMode } from './types';
import { isVariationSequence, UNIT_CLUSTER, UNIT_CONT, type GlyphMetrics, type Measurer } from './measurer';
import { mayCluster } from './grapheme';
import { CONTEXT_MARK, NOT_WORD_INITIAL } from './fontkitShaping';
import { openTypeLanguages } from './languageTag';
import { unitFeatures } from './orthographicSyllable';
import { cssBaselineRatio, inlineAreaMetrics, isGreekCyrillicLetter, normalLineBounds, type LoadedFont } from './fontManager';
import { LIGATURE_FEATURES, ligatureTable } from './ligature';
import { isWrapSpace } from './jis';
import { rangeTable } from './lineBreak';
import { JT_DATA, JT_VALUES } from './unicodeData';
import { lineHeightOf, newNode, resolveStyle, type ResolvedStyle } from './lnode';
import { withOpticalSize } from './fontVariation';
import { borderToLogicalWidths, normBorder, normEdges, toLogical } from './geometry';
import { sourceRef } from './sourceRef';
import type { Atom, FlattenState, InlineChild, InlineContentArea, InlineFrame } from './inlineLayout';
import { pushAll } from './arrayLoop';
import { warichuArea, type WarichuGroup } from './warichu';

/**
 * 分綴した行の終わりに出す字の atom の並び。字は hyphenate-character (CSS Text 4 §6.3.2)・hyphenation-character (XSL 1.1 §7.10.5) の
 * 文字列 (hyphenLimits.character)、無ければ U+002D。空の文字列なら空の並び (何も出さずに分ける)。
 * 書式は、その字を含む並びの書式 (XSL §7.10.5: その字の書式は、その字を含む流れの要素から受け継ぐ)。
 * 書体に無い字は、ほかの字と同じく、字を持つ書体で代える (Measurer.glyph)。和欧の混植の組では、U+2010 を、語の字と同じ欧文の書体から
 * 取る (glyphOf に latinWord の印を付けて呼ぶ。印が無いと、U+2010 は和文の書体の全角の字になる)
 */
export function hyphenAtoms(st: ResolvedStyle, glyphOf: (ch: string) => GlyphMetrics, runId: number, bg: Atom['bg'], primaryRatio?: number): Atom[] {
  return [...(st.hyphenLimits?.character ?? '-')].map((ch) => {
    const g = glyphOf(ch);
    return { kind: 'glyph', first: ch, last: ch, advance: g.advance, isSpace: false, runId, st, bg, g, insertedHyphen: true, ...(primaryRatio !== undefined ? { primaryRatio } : {}) };
  });
}

/**
 * HTML の行 (ResolvedStyle.fontBaseline) の、書式 st の字の基線の位置 (字の大きさの箱の上端からの比): st の最初に使える書体
 * (空白の字の書体。CSS Inline 3 §5.3) の上の高さ・下の深さから決める (fontManager.ts の cssBaselineRatio)。ほかの文書は undefined
 */
export function fontBaselineRatio(st: ResolvedStyle, m: Measurer, wm: WritingMode): number | undefined {
  return st.fontBaseline ? cssBaselineRatio(m.glyph(primaryChar(st), runStyleOf(st), wm).font) : undefined;
}

/**
 * HTML の行 (fontBaseline): 行の高さの計算 (lineMetrics.ts の atomAboveBelow) で、どの atom (字・ルビ・leader・改行の印) も、その書式の
 * 最初に使える書体の基線の位置を使うようにする。行内の箱 (画像・inline-block など) は箱の上下 (box.above・below) を使うが、
 * 罫線・余白つきの inline の両端の空きは、その inline の支柱の位置に使う (lineMetrics.ts の layoutBoundsMetrics)
 */
function applyFontBaseline(out: Atom[], m: Measurer, wm: WritingMode): void {
  let memo: Map<ResolvedStyle, number> | undefined;
  for (const a of out) {
    if (!a.st.fontBaseline) continue;
    memo ??= new Map();
    let r = memo.get(a.st);
    if (r === undefined) memo.set(a.st, (r = fontBaselineRatio(a.st, m, wm)!));
    a.primaryRatio = r;
  }
}

/** 欧文の合字の字 (Unicode の互換用の合字) */
const LATIN_LIGATURES: Array<[string, string]> = [
  ['ffi', '\uFB03'],
  ['ffl', '\uFB04'],
  ['ff', '\uFB00'],
  ['fi', '\uFB01'],
  ['fl', '\uFB02'],
];

/** fi・fl などを合字の字に置き換える (has がその字を描けると答えたものだけ) */
function applyLatinLigatures(text: string, has: (ch: string, seq: string) => boolean): string {
  let out = text;
  for (const [seq, lig] of LATIN_LIGATURES) if (out.includes(seq) && has(lig, seq)) out = out.split(seq).join(lig);
  return out;
}

/** 書体が liga の機能を持たず (合字の表が無い)、等幅でもないか。このときは、書体が持つ合字の字形 (U+FB01 など) をそのまま使う。書体ごとに覚える */
const noLigaCache = new WeakMap<GlyphMetrics['font'], boolean>();
function fontLacksLigaButHasGlyphs(font: GlyphMetrics['font']): boolean {
  let v = noLigaCache.get(font);
  if (v === undefined) {
    try {
      const fk = font.fk as unknown as { availableFeatures?: string[]; post?: { isFixedPitch?: boolean } };
      v = !(fk.availableFeatures ?? []).includes('liga') && !fk.post?.isFixedPitch;
    } catch {
      v = false;
    }
    noLigaCache.set(font, v);
  }
  return v;
}

/**
 * 書体の合字の表 (OpenType の liga。features を渡せば、その合字の機能: dlig・hlig など) で、字の並び seq が 1 つの字形になるか。
 * 書体の整形 (fontkit の layout) の結果で確かめる。書体ごとに覚える
 */
const ligaCache = new WeakMap<GlyphMetrics['font'], Map<string, boolean>>();
const STANDARD_LIGA: readonly string[] = ['liga'];
function fontLigates(font: GlyphMetrics['font'], seq: string, features: readonly string[] = STANDARD_LIGA): boolean {
  let byFont = ligaCache.get(font);
  if (!byFont) ligaCache.set(font, (byFont = new Map()));
  const key = features === STANDARD_LIGA ? seq : `${features.join(',')}\u0000${seq}`;
  let v = byFont.get(key);
  if (v === undefined) {
    try {
      // 標準の合字 (liga) を使わないとき (任意の合字 dlig だけなど) は、liga・clig を切って、その機能だけで確かめる
      const feats = features.includes('liga') ? { kern: false, liga: true } : { kern: false, liga: false, clig: false };
      v = font.fk.layout(seq, { ...feats, ...featureMap(features) } as never).glyphs.length === 1;
    } catch {
      v = false;
    }
    if (byFont.size > 20000) byFont.clear();
    byFont.set(key, v);
  }
  return v;
}

/** 書体の合字の表を引く機能の組: 有効な合字の機能に、clig (liga が有効なとき) と必須の合字 rlig を足す */
function tableFeaturesOf(features: readonly string[]): string[] {
  const out = [...features];
  if (out.includes('liga') && !out.includes('clig')) out.push('clig');
  if (!out.includes('rlig')) out.push('rlig');
  return out;
}

/** 合字の並びに入れない字 (空白・改行・制御の字)。空白をまたぐ合字は作らない (行の折り返し・語間の処理は空白を 1 つの単位として扱う) */
const NOT_IN_LIGATURE = /^[\s\u0000-\u001f\u00ad\u200b-\u200f\u2028-\u202e\u2066-\u2069]$/; // Unicode の空白: 空白の字 (U+3000 も) をまたぐ合字は作らない

/**
 * 書体の合字の表 (ligature.ts) で、chars の i 字目から始まる合字の並びの字の数 (無ければ 1)。
 * 表の合字を、書体が並べた順 (優先する順。長い並びが先) に見て、最初に合ったものを使う (書体の整形と同じ区切りになる)。
 * 並びの字がみな同じ書体 font で描かれ、空白を含まず、書体の整形でも 1 つの字形になるときだけ
 */
function tableLigatureLength(chars: string[], i: number, font: GlyphMetrics['font'], fontAt: (k: number) => GlyphMetrics['font'] | null, features: readonly string[], tableFeatures: readonly string[]): number {
  const table = ligatureTable(font, tableFeatures);
  if (!table?.extended) return 1;
  const fk = font.fk as unknown as { glyphForCodePoint(cp: number): { id: number } };
  const gid = (k: number) => fk.glyphForCodePoint(chars[k].codePointAt(0)!).id;
  const ligs = table.byFirst.get(gid(i));
  if (!ligs) return 1;
  // 並びに使える字の続く長さ (表のいちばん長い並びまで)
  let run = 1;
  while (run < table.maxLen && i + run < chars.length && !NOT_IN_LIGATURE.test(chars[i + run]) && fontAt(i + run) === font) run++;
  if (run < 2) return 1;
  const ids = [0];
  for (let k = 1; k < run; k++) ids.push(gid(i + k));
  for (const comps of ligs) {
    const len = comps.length + 1;
    if (len < 2 || len > run) continue;
    let ok = true;
    for (let k = 1; k < len && ok; k++) ok = ids[k] === comps[k - 1];
    if (!ok) continue;
    const seq = chars.slice(i, i + len).join('');
    // 結合文字・ZWJ などを含む並び (書記素クラスタの道でまとめる) と、つながる字 (アラビア文字など。joiningUnits が並びごと書体に渡す) は、ここではまとめない
    if (mayCluster(seq) || JOINING_HINT.test(seq)) continue;
    if (fontLigates(font, seq, features)) return len;
  }
  return 1;
}

/**
 * 文字列を字の単位に分ける。合字にするときは、書体の liga で 1 つの字形になる欧文の字の並び (4〜2 字) を 1 単位にまとめる
 * (Unicode に合字の字の無い並び: fft・ffk など)。並びの字がみな同じ書体で描かれるときだけ。
 * fontOf は字を描く書体 (字ごとに 1 度だけ引く)。
 * opts.features は有効な合字の機能 (既定は liga)。opts.extended を真にすると、書体の合字の表 (GSUB の LookupType 4) にある並びを、
 * 字の種類・長さを限らずにまとめる (語をアイコンにする書体の twitter・arrow_back・3d_rotation など。空白はまたがない。BMP の字で始まる並びだけ)。
 * 表に無い並びは、従来どおり欧文の字の 4〜2 字を書体の整形で確かめる (文脈依存の置き換えで合字を作る書体のため)
 */
export function ligatureUnits(text: string, fontOf: (ch: string) => GlyphMetrics['font'] | null, opts?: { features?: readonly string[]; extended?: boolean }): string[] {
  const chars = Array.from(text);
  const out: string[] = [];
  const LATIN = /^[A-Za-zﬀ-ﬄ]$/;
  const latin = chars.map((ch) => LATIN.test(ch));
  const fonts: Array<GlyphMetrics['font'] | null | undefined> = new Array(chars.length);
  const fontAt = (k: number) => (fonts[k] === undefined ? (fonts[k] = fontOf(chars[k])) : fonts[k]);
  const features = opts?.features ?? STANDARD_LIGA;
  // 表を引く機能: 標準の合字は liga と clig (Fonts 4 §6.4 の common-ligatures)。必須の合字 (rlig) はいつも
  const tableFeatures = opts?.extended ? tableFeaturesOf(features) : null;
  // 欧文の字の並びを書体の整形で確かめるのは、任意の合字 (liga・dlig など) が有効なとき (必須の合字だけのときは、表にある並びだけ)
  const latinRule = features.some((f) => f !== 'rlig');
  for (let i = 0; i < chars.length; ) {
    let n = 1;
    if (tableFeatures && i + 1 < chars.length && chars[i].length === 1 && !NOT_IN_LIGATURE.test(chars[i])) {
      const f0 = fontAt(i);
      if (f0) n = tableLigatureLength(chars, i, f0, fontAt, features, tableFeatures);
    }
    if (n === 1 && latinRule && latin[i] && i + 1 < chars.length && latin[i + 1]) {
      // 欧文の字が続く長さ (4 字まで) の中で、同じ書体で描く字の並び
      let run = 1;
      while (run < 4 && i + run < chars.length && latin[i + run]) run++;
      const f0 = fontAt(i);
      let same = 1;
      while (same < run && f0 && fontAt(i + same) === f0) same++;
      for (let len = same; len >= 2; len--) {
        if (fontLigates(f0!, chars.slice(i, i + len).join(''), features)) {
          n = len;
          break;
        }
      }
    }
    out.push(n === 1 ? chars[i] : chars.slice(i, i + n).join(''));
    i += n;
  }
  return out;
}

/** 有効な合字の機能の組 (ligatureFeaturesOf の結果) */
interface LigatureFeatures {
  /** 有効な合字の機能 (書体の整形で並びを確かめるときに使う) */
  active: readonly string[];
  /** 書体の合字の表を引く機能 (active に clig・rlig を足したもの) と、その鍵 */
  table: readonly string[];
  tableKey: string;
  /** 合字の字形を測り・描くときの機能の組 (無ければ、書式の fontFeatures のまま) */
  style?: string[];
  /** active の鍵 */
  key: string;
  /** liga だけ (従来の合字) か */
  standard: boolean;
}

/**
 * 書式 st で有効な、任意の合字の機能。無ければ null。
 * ・標準の合字 (liga。font-variant-ligatures の既定・axf:ligature-mode) と、font-variant-ligatures・font-feature-settings で有効にした
 *   任意の合字 (dlig)・歴史的な合字 (hlig)・clig (CSS Fonts 4 §6.4・§6.12)
 * ・字間 (letter-spacing) が 0 でないときは、font-feature-settings で明示したもの (forcedLigatures) だけ
 *   (CSS Text 3 §7.2: 字の間の空きが 0 でないときは任意の合字を当てない。ただし font-feature-settings の指定はこの決まりより優先する。
 *   Fonts 4 §7.2 の順でも、letter-spacing による合字の無効化の後に font-feature-settings が当たる)
 */
function optionalLigaturesOf(st: ResolvedStyle): LigatureFeatures | null {
  const own = st.fontFeatures;
  if (st.letterSpacing) {
    if (!st.forcedLigatures?.length) return null;
    return ligFeatureSet(st.forcedLigatures, [...(own ?? []), ...st.forcedLigatures.filter((f) => !own?.includes(f))]);
  }
  const extra = own?.length ? own.filter((f) => f !== 'liga' && LIGATURE_FEATURES.includes(f)) : undefined;
  if (!st.latinLigatures) return extra?.length ? ligFeatureSet(extra, own!) : null;
  if (!extra?.length) return ligFeatureMemo.get(own ?? NO_FEATURES) ?? ligFeatureSet(STANDARD_LIGA, [...(own ?? []), 'liga'], own ?? NO_FEATURES);
  return ligFeatureSet(['liga', ...extra], [...own!, 'liga']);
}
const NO_FEATURES: string[] = [];

/** 字・結合文字・書式の制御の字で終わる (その後ろは語の途中) */
const WORD_INNER = /[\p{L}\p{M}\p{Cf}]$/u;
/**
 * 共通の字 (引用符・ダッシュなど、Unicode の Script が Common・Inherited の字) に、前後の字の用字を当てて書体の言語系を選ぶか (contextScripts)
 */
const CONTEXT_SCRIPT = true;
/** 用字 (Unicode の Script) → OpenType の用字のタグ (共通の字に当てる、前後の字の用字。よく使う用字だけ) */
const SCRIPT_TAGS: Array<[RegExp, string]> = [
  [/^\p{Script=Han}/u, 'hani'],
  [/^[\p{Script=Hiragana}\p{Script=Katakana}]/u, 'kana'],
  [/^\p{Script=Hangul}/u, 'hang'],
  [/^\p{Script=Bopomofo}/u, 'bopo'],
  [/^\p{Script=Latin}/u, 'latn'],
  [/^\p{Script=Cyrillic}/u, 'cyrl'],
  [/^\p{Script=Greek}/u, 'grek'],
];
const COMMON_SCRIPT = /^[\p{Script=Common}\p{Script=Inherited}]/u;
/** 約物・記号 (共通の字のうち、用字で字形の変わりうる字) を含む文字列か (言語の無い文で、共通の字に前後の用字を当てて組むか) */
const MIXED_COMMON = /[\p{P}\p{S}]/u;
/** 用字のタグのある用字の字 (SCRIPT_TAGS と同じ) を含む文字列 */
const STRONG_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/u;
/**
 * 字の単位の並びの、共通の字の単位 (先頭の字の Script が Common・Inherited) に当てる用字のタグ (前の字の用字。前に無ければ後ろの字の用字)。
 * 用字のはっきりした字の単位は undefined (書体の整形が、字から用字を決める)。
 * 書体の言語系は用字ごとにあるので、共通の字を 1 字だけ組むと、書体の既定の用字 (DFLT) になり、言語系の字形 (locl) が効かない。
 * HarfBuzz と同じく、共通の字を前後の字の用字の並び (UAX #24 の Script の区切り) に入れて組む
 */
function contextScripts(units: string[]): Array<string | undefined> {
  const own = units.map((u) => (COMMON_SCRIPT.test(u) ? null : (SCRIPT_TAGS.find(([re]) => re.test(u))?.[1] ?? '')));
  const out: Array<string | undefined> = new Array(units.length).fill(undefined);
  let prev: string | undefined;
  for (let k = 0; k < units.length; k++) {
    const o = own[k];
    if (o === null) out[k] = prev;
    else prev = o || undefined;
  }
  let next: string | undefined;
  for (let k = units.length - 1; k >= 0; k--) {
    const o = own[k];
    if (o === null) out[k] ??= next;
    else next = o || undefined;
  }
  return out;
}

/** ベンガル文字 (U+0980〜U+09FF) で始まる字の単位 */
function isBengaliUnit(unit: string): boolean {
  const c = unit.charCodeAt(0);
  return c >= 0x0980 && c <= 0x09ff;
}
/** 語の途中の単位に足す印 (機能の名前でない。unitStyle で足し、隣の字との詰めを比べるときは fontFeaturesBetweenUnits が除く) */
const NOT_INITIAL = [NOT_WORD_INITIAL];
/** 標準の合字だけのときの結果 (書式の fontFeatures の配列ごと。文字列ごとに作り直さない) */
const ligFeatureMemo = new WeakMap<string[], LigatureFeatures>();
function ligFeatureSet(active0: readonly string[], style: string[], memoKey?: string[]): LigatureFeatures {
  const active = [...new Set(active0)];
  const table = tableFeaturesOf(active);
  const r: LigatureFeatures = { active, table, tableKey: table.join(','), style, key: active.join(','), standard: active.length === 1 && active[0] === 'liga' };
  if (memoKey) ligFeatureMemo.set(memoKey, r);
  return r;
}
/**
 * 必須の合字 (rlig) だけ。任意の合字が無効でも (font-variant-ligatures: none・字間のあるとき・axf:ligature-mode の無い XSL-FO)、必須の合字は当てる
 * (Fonts 4 §6.4: 必須の合字は、none を含むこれらの指定に左右されない。§7.1、Text 3 §7.2 の注: 必須の合字は rlig)。
 * 語をアイコンにする書体には、名前の合字を rlig に入れたものがある (Material Icons 4.0.0)
 */
const REQUIRED_LIGATURES: LigatureFeatures = { active: ['rlig'], table: ['rlig'], tableKey: 'rlig', key: 'rlig', standard: false };

/** ligatureUnits の結果 (測る仕組みごと。文字列と書体の指定で引く) */
const ligatureUnitsCache = new WeakMap<object, Map<string, string[]>>();

const joiningType = rangeTable(JT_DATA, JT_VALUES, 'U');
/** つながる字を含みうる並び (これが無ければ joiningUnits を使わない。アラビア文字・シリア文字・ンコ文字・マンダ文字・モンゴル文字など) */
const JOINING_HINT = /[\u0600-\u08FF\u1800-\u18AF\uA840-\uA87F\u{10AC0}-\u{10AFF}\u{10B80}-\u{10BAF}\u{10D00}-\u{10D3F}\u{10F30}-\u{10F6F}\u{10FB0}-\u{10FDF}\u{1E900}-\u{1E95F}]/u;

/**
 * つながる字 (Joining_Type が D・R・L・C の字と、その後ろの T の字) の並びを 1 単位にまとめる。
 * アラビア文字などの字形 (語頭・語中・語尾・独立形と必須の合字) は、書体の字形の置き換えで並びごとに決まるので、並びをまとめて測り、描く。
 * sameFont はまとめる並びのすべての字を同じ書体で描けるか
 */
export function joiningUnits(units: string[], sameFont: (seq: string) => boolean): string[] {
  const out: string[] = [];
  const joins = (u: string) => /^[DRLC]$/.test(joiningType(u.codePointAt(0)!));
  const attaches = (u: string) => /^[DRLCT]$/.test(joiningType(u.codePointAt(0)!));
  const single = (u: string | undefined) => u !== undefined && [...u].length === 1;
  for (let i = 0; i < units.length; ) {
    let j = i + 1;
    if (units[i].length === 1 || /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(units[i])) {
      // つながる字の間のゼロ幅非接合子 (U+200C。ペルシャ語の می‌خواهم など) は、並びを分けずに書体に渡す: 書体が、その前後の字を
      // つながらない形 (語尾形・語頭形) にし、字の間の調整 (GPOS) も 1 つの語として行う。語の途中に字間・両端揃えの空きも入らない
      // (CSS Text 3 §6.4.4・§7.2.1: つながる文字の語の字の間には、つながるかどうかによらず、空きを入れない)。
      // モンゴル文字の並びは、母音分離子 (MVS U+180E) と、接尾辞の前の幅の狭い空白 (NNBSP U+202F) も含める (書体が、その前後の字の形を決める)
      const mongolian = isMongolianLetter(units[i]);
      if (joins(units[i]))
        while (
          j < units.length &&
          single(units[j]) &&
          (attaches(units[j]) ||
            (units[j] === ZWNJ && single(units[j + 1]) && joins(units[j + 1])) ||
            (mongolian && (units[j] === '\u180E' || units[j] === '\u202F') && j + 1 < units.length && isMongolianLetter(units[j + 1])))
        )
          j++;
    }
    // つながる字が 2 つ以上あり、同じ書体で描けるときだけまとめる
    const seq = units.slice(i, j).join('');
    const nJoin = units.slice(i, j).filter(joins).length;
    if (j - i > 1 && nJoin >= 2 && sameFont(seq)) out.push(seq);
    else for (let k = i; k < j; k++) out.push(units[k]);
    i = j;
  }
  return out;
}

const ZWJ = '\u200D';
/** ラーム (U+0644) と、ラーム・アリフの必須の合字になるアリフ (U+0622・U+0623・U+0625・U+0627) */
const LAM = '\u0644';
const LAM_ALEF = /^[\u0622\u0623\u0625\u0627]$/;

/**
 * つながる字の並び (joiningUnits がまとめた語) を、字ごとの断片 (基底の字と、その後ろの結合文字 (Joining_Type が T の字)・ZWNJ) に分ける。
 * 語の途中で折るとき (word-break: break-all、overflow-wrap: anywhere。CSS Text 3 §5.1・§5.5) のため。
 * Text 3 §5.1 の注: アラビア文字のようにつながる用字を語の途中で折っても、字は、折らなかったときと同じ形 (語頭・語中・語尾) で組む。
 * そこで、前の字とつながる断片の前と、後ろの字とつながる断片の後ろに、ゼロ幅接合子 (U+200D。Joining_Type が C) を足して書体に渡す
 * (Unicode 15 §9.2「Cursive Connection」: ZWJ は、隣の字につながる形を選ばせる)。ラーム・アリフ (必須の合字) は 1 つの断片のままにする。
 * 書体がゼロ幅接合子の字形を持たない (描くと豆腐になる) ときは分けない (undefined)。
 * 戻り値の断片の first・last は ZWJ を除いた最初・最後の字、g は ZWJ を含めた並びを書体で組んだ字
 */
function joinedPieces(seq: string, glyph: (text: string, draw: string) => GlyphMetrics, primary: (g: GlyphMetrics) => Partial<Atom>): Array<Partial<Atom> & { first: string; last: string; g: GlyphMetrics; advance: number }> | undefined {
  const chars = [...seq];
  const groups: string[][] = [];
  for (const c of chars) {
    const t = joiningType(c.codePointAt(0)!);
    const prev = groups[groups.length - 1];
    // 結合文字 (T) と ZWNJ は前の字に付ける。ラーム・アリフは 1 つにする
    if (prev && (t === 'T' || c === ZWNJ || (LAM_ALEF.test(c) && prev.length === 1 && prev[0] === LAM))) prev.push(c);
    else groups.push([c]);
  }
  if (groups.length < 2) return undefined;
  const base = (g: string[], end: boolean) => (end ? [...g].reverse() : g).find((c) => joiningType(c.codePointAt(0)!) !== 'T');
  // 前後の断片がつながるか: 前の断片の最後の字が後ろへつながる字 (D・L・C)、後ろの断片の最初の字が前へつながる字 (D・R・C)。間に ZWNJ が無い
  const joinsNext = groups.map((g, i) => {
    if (i + 1 >= groups.length || g[g.length - 1] === ZWNJ) return false;
    const a = base(g, true);
    const b = base(groups[i + 1], false);
    return !!a && !!b && /^[DLC]$/.test(joiningType(a.codePointAt(0)!)) && /^[DRC]$/.test(joiningType(b.codePointAt(0)!));
  });
  const out: Array<Partial<Atom> & { first: string; last: string; g: GlyphMetrics; advance: number }> = [];
  for (let i = 0; i < groups.length; i++) {
    const text = groups[i].join('');
    const draw = `${i > 0 && joinsNext[i - 1] ? ZWJ : ''}${text}${joinsNext[i] ? ZWJ : ''}`;
    const g = glyph(text, draw);
    if (draw !== text && !g.font.fk.hasGlyphForCodePoint(0x200d)) return undefined;
    out.push({ first: groups[i][0], last: groups[i][groups[i].length - 1], g, advance: g.advance, ...primary(g) });
  }
  return out;
}

/** モンゴル文字の字 (U+1820〜U+18AA。伝統的なモンゴル文字・トド・シベ・満洲) */
function isMongolianLetter(u: string): boolean {
  const c = u.charCodeAt(0);
  return u.length === 1 && c >= 0x1820 && c <= 0x18aa;
}

/** ギリシャ文字・キリル文字が 2 字続く所を含みうる文字列 (間に結合文字・語の中のハイフン・アポストロフィがあってもよい) */
const GREEK_CYRILLIC_PAIR = /[\u0370-\u052F\u1F00-\u1FFF][\p{M}\-\u2010'\u2019]*[\u0370-\u052F\u1F00-\u1FFF]/u;
const WORD_JOINER = /^[-\u2010'\u2019]$/;

/**
 * 欧文の書体で組む語の字に印を付ける: ギリシャ文字・キリル文字が 2 字以上続く語 (Россия・Ελλάδα・αβγ) の字。
 * 日本語の文書の既定の書体の組 (和文の書体 + 欧文の書体) では、和文の書体が基本のギリシャ文字・キリル文字を持つので、これらの字は和文の書体で
 * 組まれる。単独の 1 字 (α 線・Ω・β 版) はそれでよい (和文の字と並ぶ記号) が、語は、和文の書体が持たない字 (アクセントの付いたギリシャ文字、
 * ウクライナ語に固有の字など) だけが欧文の書体になり、1 つの語の中で書体が混ざる。語は、ラテン文字の語と同じく、欧文の書体で組む
 * (CSS Fonts 4 §2.1.5: 総称の書体は、字の範囲によって別の書体を組み合わせたものでよい。どう組み合わせるかは実装が決める)。
 * 語の決め方 (字の単位の並び units の上で):
 *  - 語の字は、ギリシャ文字・キリル文字の字 (isGreekCyrillicLetter。結合文字の付いた字の単位は、基底の字で見る)
 *  - 字と字の間のハイフン (U+002D・U+2010)・アポストロフィ (U+0027・U+2019) 1 つは、語をつなぐ (Санкт-Петербург は 1 つの語)。
 *    UAX #29 の語の境目 (WB6・WB7: 字の間の MidLetter では切らない) に倣い、ハイフンも加えた (ハイフンでつないだ語の前後で書体を変えない)
 *  - ラテン文字・数字・和字・空白・ほかの記号は、語を切る (μm の μ、β-カロテンの β、α線の α は 1 字なので、これまでどおり和文の書体)
 *  - 字が 2 つ以上ある語の、字の単位に印を付ける (ハイフン・アポストロフィには付けない。これらは元から欧文の字)
 * 同じ文字列 (1 つの inline の中の文字列) の中だけで見る (inline の境目をまたぐ語は、境目で切れる)
 */
export function markLatinWords(units: string[]): boolean[] | null {
  const letter = units.map((u) => isGreekCyrillicLetter(u));
  let marks: boolean[] | null = null;
  for (let i = 0; i < units.length; ) {
    if (!letter[i]) {
      i++;
      continue;
    }
    let j = i + 1;
    let n = 1;
    for (;;) {
      if (letter[j]) j++;
      else if (j + 1 < units.length && WORD_JOINER.test(units[j]) && letter[j + 1]) j += 2;
      else break;
      n++;
    }
    if (n >= 2) {
      marks ??= new Array<boolean>(units.length).fill(false);
      for (let k = i; k < j; k++) marks[k] = letter[k];
    }
    i = j;
  }
  return marks;
}

const ZWNJ = '\u200C';
/**
 * 単独の「描かない字」: 書式の制御の字 (Cf) で Default_Ignorable_Code_Point のもの (ZWNJ・ZWJ・LRM・RLM・ALM・WJ・双方向の制御文字など)。
 * 前の字とまとまらなかったもの (LRM・RLM・WJ は書記素クラスタを作らない。ZWNJ・ZWJ は、前がつながる字の並びのとき) は、幅 0 で、何も描かない:
 * Unicode 標準 §5.21 (Default Ignorable Code Points は、見える字形を出さず、送りも持たない)、CSS Text 3 §4 (書体が持たない
 * Default_Ignorable の字は、描画で無視する)・§7.2 (字間は、見えない幅 0 の書式の字 (Cf) を、無いものとして空ける)。
 * 書体は、これらの字を空白の字形に割り当てていることが多く (Tinos・Noto の各書体)、そのまま測ると空白 1 つ分の幅になる
 */
const LONE_IGNORABLE = /^(?=\p{Cf})\p{Default_Ignorable_Code_Point}$/u;

/** Unicode の Alphabetic (letter-spacing を空ける字。XSL §7.17.2) */
const ALPHABETIC = /\p{Alphabetic}/u;


/** flattenInline の 1 回の呼び出しの文脈 (inline の種類ごとの関数に渡す) */
interface FlattenCtx {
  st: ResolvedStyle;
  m: Measurer;
  state: FlattenState;
  bg?: string;
  wm: WritingMode;
  /** できた atom の並び (種類ごとの関数がここへ足す。前の子の最後の atom を書き換えるものもある: ソフトハイフン・結合文字の字間) */
  out: Atom[];
}

/** 枠 (罫線・余白つきの inline) の通し番号 */
let frameSeq = 0;

/** 入力の節 c から作った atom (start から後ろ) に、c の通し番号を付ける (中の inline の番号を先に付けたものは、そのまま) */
function markRef(out: Atom[], c: unknown, start: number): void {
  const r = sourceRef(c);
  if (r !== undefined) for (let q = start; q < out.length; q++) out[q].ref ??= r;
}

export function flattenInline(
  children: InlineChild[],
  st: ResolvedStyle,
  m: Measurer,
  state: FlattenState = { run: 0 },
  bg?: string,
): Atom[] {
  const cx: FlattenCtx = { st, m, state, bg, wm: st.wm, out: [] };
  const wm = cx.wm;
  flattenDepth.set(state, (flattenDepth.get(state) ?? 0) + 1);
  try {
    // タブ位置の間隔 (tab-size。CSS Text 3 §4.2): 数は、タブにいちばん近いブロック容器の空白の字 (U+0020) の送り (字間・語間を含む) の何倍か。
    // 最初の呼び出しの書式が、段落のブロックの書式 (中の inline の呼び出しは、同じ state を受け継ぐ)。初期値は 8。
    // タブ位置までが 0.5ch より短ければ次のタブ位置へ (§4.1.2)。ch は、ブロックの書体の「0」の送り
    if (!state.tab) {
      const rs = runStyleOf(st);
      const ts = st.tabSize ?? 8;
      const size = typeof ts === 'number' ? ts * (m.glyph(' ', rs, wm).advance + (st.letterSpacing ?? 0) + (st.wordSpacing ?? 0)) : ts.length;
      state.tab = { size: Math.max(size, 0), half: m.glyph('0', rs, wm).advance / 2 };
    }
    for (const c0 of children) {
      const start0 = cx.out.length;
      // 欧文の合字 (axf:ligature-mode="latin")。書体が合字の字 (U+FB00〜U+FB04) を持つときはその字に置き換える (無い並びは、下で書体の liga を使う)
      // 字間 (letter-spacing) のあるときは、合字にしない (Text 3 §7.2)。font-feature-settings で liga を明示したときは、字間があっても合字にする (同じ節)
      // 合字の字に置き換えるのは、書体の liga がその並びを合字にするとき (Fonts 4 §6.4: 標準の合字は書体の liga が定める) と、
      // 書体が liga を持たないが合字の字形 (U+FB01 など) を持つとき (Tinos・Arimo など。等幅の書体は除く: 字幅を保つため)。
      // liga を持つのにその並びを合字にしない書体 (Source Code Pro など) は、合字の字形があっても合字にしない
      const c =
        typeof c0 === 'string' && st.latinLigatures && (!st.letterSpacing || !!st.forcedLigatures?.includes('liga')) && /f[fil]/.test(c0)
          ? applyLatinLigatures(c0, (ch, seq) => {
              const f = m.glyph('f', runStyleOf(st), wm).font;
              return m.glyph(ch, runStyleOf(st), wm).font === f && (fontLigates(f, seq) || fontLacksLigaButHasGlyphs(f));
            })
          : c0;
      if (typeof c === 'string') {
        flattenText(c, cx);
        const tr = (state.textRuns = (state.textRuns ?? 0) + 1);
        for (let k = start0; k < cx.out.length; k++) if (cx.out[k].kind === 'glyph') cx.out[k].textRun = tr;
      } else if (c.type === 'inline') flattenInlineElement(c, cx);
      else if (c.type === 'ruby') flattenRuby(c, cx);
      else if (c.type === 'image' || c.type === 'inline-container') flattenInlineBox(c, cx);
      else if (c.type === 'page-number-citation') flattenCitation(c, cx);
      else if (c.type === 'footnote') flattenFootnoteRef(c, cx);
      else if (c.type === 'leader') flattenLeader(c, cx);
      else if (c.type === 'tate-chu-yoko') flattenTateChuYoko(c, cx);
      else if (isDroppedBlock(c)) state.dropped?.((c as { type: string }).type);
      if (typeof c0 === 'object') markRef(cx.out, c0, start0);
    }
  } finally {
    flattenDepth.set(state, flattenDepth.get(state)! - 1);
  }
  // 書体の基線の比 (applyFontBaseline) は、いちばん外の呼び出しで 1 度だけ付ける (中の inline の字も、外の呼び出しの out に入る)。
  // inline の入れ子の段ごとに全部の字に付け直すと、段数 × 字の数の手間になった (<b><i><a><font> × 3 万で 6 秒)。
  // 付ける値は字の書式だけで決まり、中の呼び出しの後で読む所は無いので、結果は同じ
  if (!flattenDepth.get(state)) {
    // 行内要素の境目をまたぐ字の単位と、前後の単位を見て字形を決める書体の規則 (design/cross-boundary-shaping.md)。段落の全体の並びで 1 度だけ
    contextPass(cx.out, m, wm, state);
    applyFontBaseline(cx.out, m, wm);
  }
  return cx.out;
}

/** 前後の単位の文脈で字形を決めることのある用字 (インド系・シンハラ・タイ・ラオ・チベット・ミャンマー・クメール) の字を含む */
const CONTEXT_SHAPING_TEXT = /[\u0900-\u0DFF\u0E00-\u0EFF\u0F00-\u0FFF\u1000-\u109F\u1780-\u17FF\uA9E0-\uA9FF\uAA60-\uAA7F]/;
/**
 * 前後の単位の文脈の長さ (単位の数)。書体の文脈の規則は、前後の 1 つの音節を見るものが多いが、チベット文字の上の母音記号の形は、
 * 区切りの点 (ツェク) を挟んだ次の音節を見る (Noto Serif Tibetan。HarfBuzz と照らして確かめた)
 */
const CONTEXT_UNITS = 2;
/** 単独の結合文字で始まる */
const LONE_MARK = /^[\p{Mn}\p{Me}]/u;
/** ギリシャ文字・キリル文字・ベンガル文字 (境目で語の見分けを直す字) */
const WORD_RESCAN_TEXT = /[\u0370-\u03FF\u0400-\u052F\u1F00-\u1FFF\u0980-\u09FF]/;

/** atom の字の単位の字の並び (字の atom でないもの・隠した字・空白・足したハイフンは undefined) */
function unitOfAtom(a: Atom | undefined): string | undefined {
  if (!a || a.kind !== 'glyph' || !a.g || a.hidden || a.isSpace || a.insertedHyphen || a.tab) return undefined;
  if (a.cluster) return a.cluster;
  const d = a.g.draw;
  if (d && d !== ' ') return d;
  return a.first === a.last ? a.first : undefined;
}

/**
 * 字の atom a の後ろに b が続くとき、2 つの間で字の整形が続くか (CSS Text 3 §7.3 の、整形を切らなければならない場合でない)。
 * 境目の罫線・余白・詰め物の枠、上げ下げ (vertical-align)、双方向の分離の境目では切る。書体と、字形を差し替える機能と言語が同じこと
 */
function shapingContinues(a: Atom, b: Atom): boolean {
  if (!a.g || !b.g || a.g.font !== b.g.font) return false;
  if (a.frameClose || b.frameOpen || (a.shift ?? 0) !== (b.shift ?? 0) || a.bidiClose?.length || b.bidiOpen?.length) return false;
  if (a.st.language !== b.st.language || a.st.textOrientation !== b.st.textOrientation) return false;
  return sameFeatureList(fontFeaturesBetweenUnits(a.st), fontFeaturesBetweenUnits(b.st));
}
function sameFeatureList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((f, k) => f === y[k]);
}

/** atom を、書式 a.st (と a.latinWord) で測り直す (字間・語間の分 g.spacing は残す) */
function remeasureAtom(a: Atom, m: Measurer, wm: WritingMode): void {
  const old = a.g!;
  const sp = old.spacing ?? 0;
  const rs = a.latinWord ? { ...runStyleOf(a.st), latinWord: true } : runStyleOf(a.st);
  let g: GlyphMetrics;
  if (a.cluster) g = m.clusterGlyph(a.cluster, rs, wm);
  else if (old.draw && old.draw !== ' ' && [...old.draw].length > 1) g = wm === 'horizontal-tb' ? { ...m.glyph(old.draw, rs, wm), draw: old.draw } : m.clusterGlyph(old.draw, rs, wm);
  else g = m.glyph(a.first, rs, wm);
  a.advance += g.advance - (old.advance - sp);
  a.g = sp ? { ...g, advance: g.advance + sp, spacing: sp } : g;
  if (g.font !== old.font) {
    delete a.primaryRatio;
    delete a.primaryFont;
    delete a.fallbackNormal;
    Object.assign(a, primaryPropsOf(m, wm, a.st, g));
  }
}

/** 2 つの隣り合う字の atom a・b を、1 つの字の単位 (クラスタ) にする。a の書式で描く (b の字の終わりの印は引き継ぐ) */
function mergeAtoms(out: Atom[], k: number, m: Measurer, wm: WritingMode): void {
  const a = out[k];
  const b = out[k + 1];
  a.cluster = unitOfAtom(a)! + unitOfAtom(b)!;
  a.last = b.last;
  for (const key of PIECE_END_KEYS) {
    if (b[key] !== undefined) (a as unknown as Record<string, unknown>)[key] = b[key];
    else delete (a as unknown as Record<string, unknown>)[key];
  }
  const sp = a.g!.spacing ?? 0;
  const g = m.clusterGlyph(a.cluster, a.latinWord ? { ...runStyleOf(a.st), latinWord: true } : runStyleOf(a.st), wm);
  a.g = sp ? { ...g, advance: g.advance + sp, spacing: sp } : g;
  a.advance = a.g.advance;
  out.splice(k + 1, 1);
}
/** 字の atom の終わりの側の印 (2 つの atom を 1 つにするとき、後ろの atom から引き継ぐもの) */
const PIECE_END_KEYS = ['bidiClose', 'frameClose', 'trail', 'lsTrail', 'ovR', 'hyphen', 'softHyphen'] as const;

/**
 * 段落の atom の並び out に、行内要素の境目をまたぐ字の単位と、前後の単位を見て字形を決める書体の規則を当てる (design/cross-boundary-shaping.md の 2)。
 *  1. 要素の先頭の単独の結合文字: 前の単位を文脈にして組み (基底の字に載る)、書体が 1 つの字形に合成するなら、前の単位とまとめる (CSS Text 3 §1.4・§7.3)
 *  2. ギリシャ文字・キリル文字の語 (欧文の書体で組む) と、ベンガル文字の語の途中の印を、要素の境目をまたいで見分け直す
 *  3. 文脈の規則を持つ用字の単位を、前後の単位を文脈にして組む (書体の文脈の規則)。単位をまたぐ合字は、1 つの単位にまとめる
 * どれも、整形の続く組 (shapingContinues) の間だけ。当てはまる字の無い段落は、安い見分けだけで素通りする
 */
function contextPass(out: Atom[], m: Measurer, wm: WritingMode, state: FlattenState): void {
  let shaping = false;
  let rescan = false;
  let marks = false;
  for (let k = 0; k < out.length; k++) {
    const a = out[k];
    if (a.kind !== 'glyph') continue;
    const u = a.cluster ?? a.first;
    if (CONTEXT_SHAPING_TEXT.test(u)) shaping = true;
    if (k > 0 && out[k - 1].st !== a.st) {
      if (LONE_MARK.test(u) && !a.cluster && !a.clusterCont) marks = true;
      if (WORD_RESCAN_TEXT.test(u)) rescan = true;
    }
  }
  if (!shaping && !rescan && !marks) return;
  const horizontal = wm === 'horizontal-tb';
  const vertical = !horizontal;
  // 1. 要素の先頭の単独の結合文字
  if (marks) {
    for (let k = 1; k < out.length; k++) {
      const a = out[k];
      const p = out[k - 1];
      if (a.kind !== 'glyph' || a.cluster || a.clusterCont || p.st === a.st || !LONE_MARK.test(a.first)) continue;
      const mark = unitOfAtom(a);
      const base = unitOfAtom(p);
      if (!mark || !base || !shapingContinues(p, a)) continue;
      const font = a.g!.font;
      const ctx = m.contextMark(font, base, mark, '', a.st.fontFeatures, vertical);
      if (ctx) {
        a.st = unitStyle(a.st, ctx);
        remeasureAtom(a, m, wm);
      } else if (horizontal && m.ligatesAcross(font, base, mark, a.st.fontFeatures)) {
        // 書体が基底の字と結合文字を 1 つの字形にする (e + U+0301 → é): 前の単位とまとめ、前の書式で描く (§1.4: どちらかの側の書式で描いてよい)
        mergeAtoms(out, k - 1, m, wm);
        k--;
      }
    }
  }
  // 2. 語の見分けを、要素の境目をまたいで直す
  if (rescan) {
    for (let i = 0; i < out.length; ) {
      // 字の atom の続き (空白・箱・改行で切る)
      let j = i;
      while (j < out.length && unitOfAtom(out[j]) !== undefined) j++;
      if (j - i >= 2 && out.slice(i + 1, j).some((a, k) => a.st !== out[i + k].st)) {
        const units = out.slice(i, j).map((a) => unitOfAtom(a)!);
        const lw = !state.noLatinWords ? markLatinWords(units) : null;
        for (let k = i; k < j; k++) {
          const a = out[k];
          let changed = false;
          if (lw?.[k - i] && !a.latinWord) {
            a.latinWord = true;
            changed = true;
          }
          // ベンガル文字の語の途中の単位 (要素の先頭のもの): 前に置く母音記号を語頭の形にしない
          if (k > i && horizontal && a.cluster && isBengaliUnit(a.cluster) && out[k - 1].st !== a.st && WORD_INNER.test(units[k - i - 1]) && !a.st.fontFeatures?.includes(NOT_WORD_INITIAL)) {
            a.st = unitStyle(a.st, NOT_INITIAL);
            changed = true;
          }
          if (changed) remeasureAtom(a, m, wm);
        }
      }
      i = Math.max(j, i + 1);
    }
  }
  // 3. 前後の単位を文脈にして組む
  if (shaping) {
    for (let k = 0; k < out.length; k++) {
      const a = out[k];
      const u = unitOfAtom(a);
      if (!u || !CONTEXT_SHAPING_TEXT.test(u) || a.st.fontFeatures?.some((f) => f.startsWith(CONTEXT_MARK))) continue;
      const font = a.g!.font;
      const next = out[k + 1];
      const n = next && shapingContinues(a, next) ? unitOfAtom(next) : undefined;
      // 単位をまたぐ合字 (タイ文字の ฤๅ など。合字の機能 (標準の合字 liga など) が有効な書式で、書体の合字が 2 つの単位を 1 つの字形にする):
      // 1 つの単位にまとめ、その合字の機能で組む (横書きだけ。字間のある書式は合字にしない: CSS Text 3 §7.2)
      const lig = horizontal && n ? optionalLigaturesOf(a.st) : null;
      if (n && lig?.style && m.ligatesAcross(font, u, n, a.st.fontFeatures, lig.table)) {
        a.st = unitStyle(a.st, lig.table as string[]);
        mergeAtoms(out, k, m, wm);
        k--;
        continue;
      }
      // 文脈は、前後 CONTEXT_UNITS 単位まで (整形の続く組の間だけ)
      let p = '';
      for (let q = k - 1, c = 0; q >= 0 && c < CONTEXT_UNITS && shapingContinues(out[q], out[q + 1]); q--, c++) {
        const x = unitOfAtom(out[q]);
        if (x === undefined) break;
        p = x + p;
      }
      let nn = n ?? '';
      for (let q = k + 2, c = 1; n !== undefined && q < out.length && c < CONTEXT_UNITS && shapingContinues(out[q - 1], out[q]); q++, c++) {
        const x = unitOfAtom(out[q]);
        if (x === undefined) break;
        nn += x;
      }
      if (!p && !nn) continue;
      const ctx = m.contextMark(font, p, u, nn, a.st.fontFeatures, vertical);
      if (ctx) {
        a.st = unitStyle(a.st, ctx);
        remeasureAtom(a, m, wm);
      }
    }
  }
}

/**
 * 行の中に置けないブロック水準の部品 (行内の箱の子に入ったブロック・表。絶対配置の箱は流れの外なので除く)。読み込みが行内の箱をブロックの前後で
 * 分ける (CSS 2.1 §9.2.1.1。HTML の読み込みの splitInlineAtBlocks) ので、ふつうは来ない。来たら置かずに知らせる (FlattenState.dropped)
 */
function isDroppedBlock(c: unknown): boolean {
  const n = c as { type?: string; absolutePosition?: boolean };
  return (n.type === 'block' || n.type === 'table' || n.type === 'block-container') && !n.absolutePosition;
}

/** flattenInline の呼び出しの深さ (FlattenState ごと。インラインブロックの中身は別の FlattenState で組む) */
const flattenDepth = new WeakMap<FlattenState, number>();

/** 文字列: 字ごとの atom (合字・つながる字の並びは 1 単位。ソフトハイフン・ゼロ幅空白・改行は印)。字間 (letter-spacing)・word-spacing はここで送りに足す */
function flattenText(c: string, cx: FlattenCtx): void {
  const { st, m, state, bg, wm, out } = cx;
  // 残したタブ (空白を詰めない書式の中の U+0009。CSS Text 3 §4.1.2): 空白の字の atom にタブの印を付ける (字は描かない。送りは、行の中の位置で
  // 決まるので、行を分けるときに決める)。タブの前後は、別々の字の並びとして組む。空白を詰める書式の中のタブは、空白の字と同じ
  if (c.includes('\t')) {
    c.split('\t').forEach((part, i) => {
      if (i) {
        const n0 = out.length;
        flattenText(' ', cx);
        const sp = out[out.length - 1];
        if (out.length > n0 && sp.kind === 'glyph' && st.collapseSpaces === false && state.tab) sp.tab = state.tab;
      }
      if (part) flattenText(part, cx);
    });
    return;
  }
  const runStyle = runStyleOf;
  // 合字: 書体の合字の機能 (liga。指定があれば dlig・hlig・clig も) で 1 つの字形になる並びを 1 単位に (横書きだけ)。
  // 候補は欧文の字の並び。語をアイコンにする書体のように、それに収まらない合字を持つ書体が読み込まれているときは、書体の合字の表から引く
  // 任意の合字が無効でも、必須の合字 (rlig) で語をアイコンにする書体が読み込まれていれば、その並びはまとめる
  const ligFeats = wm === 'horizontal-tb' && c.length > 1 ? (optionalLigaturesOf(st) ?? (m.hasExtendedLigatures(REQUIRED_LIGATURES.table, 'rlig') ? REQUIRED_LIGATURES : null)) : null;
  const ligExt = !!ligFeats && m.hasExtendedLigatures(ligFeats.table, ligFeats.tableKey);
  const ligSt = ligFeats && (ligExt || /[A-Za-zﬀ-ﬄ]{2}/.test(c)) ? { ...st, fontFeatures: ligFeats.style ?? st.fontFeatures } : null;
  let units0: string | string[] = c;
  if (ligSt && ligFeats) {
    // 同じ文字列・同じ書体の指定なら、前に分けた結果を使う (試し組みで同じ段落を何度も組む)
    const rs = runStyle(st);
    const key = `${rs.fontFamily}\u0000${rs.fontWeight}\u0000${rs.stretch ?? ''}\u0000${(rs.features ?? []).join(',')}\u0000${rs.orientation ?? ''}\u0000${ligFeats.key}${ligExt ? '+' : ''}\u0000${c}`;
    let hit = ligatureUnitsCache.get(m)?.get(key);
    if (!hit) {
      hit = ligatureUnits(c, (x) => m.glyph(x, rs, wm).font, ligFeats.standard && !ligExt ? undefined : { features: ligFeats.active, extended: ligExt });
      let byM = ligatureUnitsCache.get(m);
      if (!byM) ligatureUnitsCache.set(m, (byM = new Map()));
      if (byM.size > 20000) byM.clear();
      byM.set(key, hit);
    }
    units0 = hit;
  }
  // つながる字 (アラビア文字など) の並びは 1 単位にする。縦書きでは、横倒しで組むとき (text-orientation: mixed・sideways) だけ:
  // 横倒しの字は、横書きの組み方のまま 1 つの並びとして 90° 回す (CSS Writing Modes 3 §5.1.1 sideways typesetting)。
  // 正立で組むとき (upright) は、つながる文字も 1 字ずつ独立形で組む (同 upright typesetting)。
  // モンゴル文字 (縦書きの用字。字は横倒し = UAX #50 の Vertical_Orientation が R) も、この決まりで、横書きの字形を 90 度回して上から下へつなぐ
  const joinable = JOINING_HINT.test(c) && (wm === 'horizontal-tb' || st.textOrientation !== 'upright');
  const units1 = joinable
    ? joiningUnits(Array.from(units0), (seq) => {
        // 並びの中のゼロ幅非接合子 (U+200C) は、並びの書体がその字 (字形の無い字として隠す字) を持てばよい
        const fonts = Array.from(seq, (x) => (x === ZWNJ ? null : m.glyph(x, runStyle(st), wm).font));
        const f0 = fonts.find((f) => f);
        return !!f0 && fonts.every((f) => (f ? f === f0 : f0.fk.hasGlyphForCodePoint(0x200c)));
      })
    : units0;
  // 字の単位 (書記素クラスタ。UAX #29 の拡張書記素クラスタ): 基底の字と、その後ろの結合文字・異体字セレクタ (U+FE00〜FE0F・U+E0100〜E01EF)、
  // 絵文字の並び (肌の色・ZWJ・国旗・キーキャップ・タグ) などは、1 単位 (1 つの atom) にする。改行・字間 (letter-spacing)・両端揃えの空きは
  // 字の単位の間にだけ入る (CSS Text 3 §1.3 の typographic character unit、§5.1・§8.2)。
  // 結合文字・ZWJ などを含みうる文字列だけ、クラスタにまとめる (含まなければ、字ごとにそのまま)
  const clusters = mayCluster(c) ? m.resolveClusters(units1, runStyle(st), wm, !!st.letterSpacing) : null;
  const units = clusters ? clusters.units : units1;
  // ギリシャ文字・キリル文字の語を欧文の書体で組む (markLatinWords)
  const latinWords = !state.noLatinWords && GREEK_CYRILLIC_PAIR.test(c) ? markLatinWords(Array.from(units)) : null;
  let wi = 0;
  let ui = 0;
  // クラスタに当てる任意の合字の機能と、その書式 (要るときに 1 度だけ作る)
  let clusterLig: LigatureFeatures | null | undefined;
  let clusterLigSt: ResolvedStyle | undefined;
  const primaryProps = (st: ResolvedStyle, g: { font: LoadedFont }) => primaryPropsOf(m, wm, st, g);
  // 前の字の単位 (同じ文字列の中)。語の途中かどうかを見る
  let unitBefore = '';
  // 字の言語の書体の言語系 (CSS Fonts 4 §6.2。Measurer.languageMark)。言語系のタグの候補と、共通の字に当てる前後の字の用字
  // font-language-override (CSS Fonts 4 §6.13) があれば、その札の言語系だけで組む (字の言語は、書体の選び分けにだけ使う)
  const langTags = st.fontLanguageOverride ? [st.fontLanguageOverride] : openTypeLanguages(st.language);
  // 言語の無い文も、共通の字 (引用符・ダッシュなど) と用字のはっきりした字が並ぶ文字列は、共通の字に前後の字の用字を当てて組む
  // (UAX #24 の Script_Extensions と同じ考え方。用字ごとに字形の違う書体 (Noto Serif SC の — など) で、Chromium と同じ字形にする)
  const unitList = langTags.length || (CONTEXT_SCRIPT && MIXED_COMMON.test(c) && STRONG_SCRIPT.test(c)) ? Array.from(units) : undefined;
  const scripts = unitList && CONTEXT_SCRIPT ? contextScripts(unitList) : undefined;
  /** 言語の印・用字の印を見るか (言語のある文か、共通の字に前後の用字を当てる文) */
  const marking = langTags.length > 0 || !!scripts?.some((x) => x !== undefined);
  let li = 0;
  /** 字の単位 text を書体 font で組むときの、言語の印を足した書式 (言語で字形が変わらなければ、元の書式のまま) */
  const withLanguage = (s0: ResolvedStyle, text: string, font: LoadedFont, k: number): ResolvedStyle => {
    const mark = m.languageMark(font, text, s0.fontFeatures, langTags, scripts?.[k], wm !== 'horizontal-tb' && s0.textOrientation !== 'sideways');
    return mark ? unitStyle(s0, mark) : s0;
  };
  for (const ch0 of units) {
    const before = unitBefore;
    unitBefore = ch0;
    const uk = li++;
    const unitKind = clusters ? clusters.kinds[ui++] : 0;
    const inLatinWord = !!latinWords?.[wi++];
    // まとめて組むクラスタと、基底の字と異体字セレクタの並び: 字の種類で決まる処理 (禁則・約物の詰め・和欧間のアキ・字間) は基底の字
    // (並びの最初の字) で行い、描く文字列だけを並びにする
    const whole = unitKind === UNIT_CLUSTER;
    const variation = !whole && ch0.length > 1 && isVariationSequence(ch0);
    const ch = variation || whole ? String.fromCodePoint(ch0.codePointAt(0)!) : ch0;
    if (joinable && [...ch].length > 1 && JOINING_HINT.test(ch)) {
      // つながる字の並び: まとめて測り、描く (書体の字形の置き換えで、語頭・語中・語尾の形と必須の合字が決まる)
      // 縦書き: 並びを 1 つの書体でまとめて組み、横倒しにする (clusterGlyph。基底の字の向きで決まる: アラビア文字・モンゴル文字は横倒し)
      const jg = (s0: ResolvedStyle) => (wm === 'horizontal-tb' ? { ...m.glyph(ch, runStyle(s0), wm), draw: ch } : m.clusterGlyph(ch, runStyle(s0), wm));
      let g = jg(st);
      const jst = marking ? withLanguage(st, ch, g.font, uk) : st;
      if (jst !== st) g = jg(jst);
      const chars = [...ch];
      const atom: Atom = { kind: 'glyph', first: chars[0], last: chars[chars.length - 1], advance: g.advance, isSpace: false, runId: state.run, st: jst, bg, g, ...primaryProps(st, g) };
      // 語の途中で折ってよい書式 (word-break: break-all、overflow-wrap: anywhere・break-word。XSL-FO は語の途中の強制分割) なら、
      // 字ごとに分けた並びを作れるようにしておく (行に分ける前に、splitJoinedAtoms が要るものだけ分ける)
      if (wm === 'horizontal-tb' && (st.wordBreak === 'break-all' || st.overflowWrap !== 'normal')) atom.splitJoined = () => joinedPieces(ch, (text, draw) => m.contextGlyph(text, draw, runStyle(jst), wm), (p) => primaryProps(st, p));
      out.push(atom);
      continue;
    }
    if (!variation && ligSt && ch.length > 1 && !/[\uD800-\uDBFF]/.test(ch[0])) {
      // 合字の字形: 字の並びをまとめて、liga を当てて測り、描く
      let g = { ...m.glyph(ch, runStyle(ligSt), wm), draw: ch };
      const lst = marking ? withLanguage(ligSt, ch, g.font, uk) : ligSt;
      if (lst !== ligSt) g = { ...m.glyph(ch, runStyle(lst), wm), draw: ch };
      // 字間 (字間があっても合字になるのは、font-feature-settings で合字を明示したときと、必須の合字): 合字は 1 つの字の単位なので、
      // その後ろに空ける (Text 3 §7.2)。XSL の字間は、Alphabetic の字で始まる合字の前後に半分ずつ (下の 1 字のときと同じ。XSL §7.17.2)
      if (st.xslLetterSpacing && st.letterSpacing && ALPHABETIC.test(ch[0])) {
        const h = st.letterSpacing / 2;
        out.push({ kind: 'glyph', first: ch[0], last: ch[ch.length - 1], advance: g.advance + st.letterSpacing, isSpace: false, runId: state.run, st: lst, bg, g, dx: h, lsLead: h, lsTrail: h, ...primaryProps(st, g) });
        continue;
      }
      const ls = st.letterSpacing && !st.xslLetterSpacing ? st.letterSpacing : 0;
      if (ls) {
        g.advance += ls;
        g.spacing = (g.spacing ?? 0) + ls;
      }
      out.push({ kind: 'glyph', first: ch[0], last: ch[ch.length - 1], advance: g.advance, isSpace: false, runId: state.run, st: lst, bg, g, ...(ls > 0 ? { lsTrail: ls } : {}), ...primaryProps(st, g) });
      continue;
    }
    if (ch === '\n') {
      out.push({ kind: 'break', first: '\n', last: '\n', advance: 0, isSpace: false, runId: state.run, st });
      continue;
    }
    if (ch === '\u00AD') {
      // ソフトハイフン (CSS Text 3 §5.3): 字形を描かず、そこで改行したときだけ行末にハイフンを出す分綴の位置にする
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'glyph' && prev.g) {
        // 行末に出す字は hyphenate-character (CSS Text 4 §6.3.2 の注: ソフトハイフンで分けたときも同じ字を出す)
        prev.hyphen = hyphenAtoms(st, (c) => m.glyph(c, { ...runStyle(st), latinWord: true }, wm), prev.runId, bg, fontBaselineRatio(st, m, wm));
        prev.softHyphen = true;
      }
      continue;
    }
    if (ch === '\u200B') {
      // ゼロ幅空白: 字形を描かず、改行できる位置だけを作る (linefeed-treatment="treat-as-zero-width-space")
      out.push({ kind: 'box', first: ' ', last: ' ', advance: 0, isSpace: true, runId: state.run, st, bg, box: { node: newNode('block', wm, {}), adv: 0, cross: 0, above: 0, below: 0 } });
      continue;
    }
    if (!whole && !variation && unitKind !== UNIT_CONT && LONE_IGNORABLE.test(ch)) {
      // 単独の描かない字: 幅 0 で、字形を描かない (双方向の並べ替え・改行の決まりには、その字として加わる)
      // 行の高さには、その書式の空白の字と同じだけ加わる (字形を持つ代わりの書体の上下を、行の高さに持ち込まない)
      const g = { ...m.glyph(' ', runStyle(st), wm), ch, advance: 0, naturalWidth: 0 };
      out.push({ kind: 'glyph', first: ch, last: ch, advance: 0, isSpace: false, runId: state.run, st, bg, g, hidden: true });
      continue;
    }
    // まとめて組むクラスタ (絵文字の並びなど): 任意の合字の機能 (既定で有効な liga など) が有効で、書体のその機能が並びの字形を変えるときは、
    // その機能を当てて測り、描く (絵文字の並びの字形を liga で作る書体。Fonts 4 §7.1: 標準の合字は既定で有効)。変えないときは、従来のまま
    let ust = st;
    if (whole && wm === 'horizontal-tb') {
      if (clusterLig === undefined) clusterLig = optionalLigaturesOf(st);
      if (clusterLig?.style && m.clusterLigates(ch0, runStyle(st), clusterLig.active)) ust = clusterLigSt ??= { ...st, fontFeatures: clusterLig.style };
    }
    // 正書法の音節 (ミャンマー文字・ラオ文字) の中の字の組の詰め: その単位を書体に渡すときだけ、機能を足す (orthographicSyllable.ts)
    if (whole && wm === 'horizontal-tb') {
      const extra = unitFeatures(ch0, { kerning: st.kerning });
      if (extra && !extra.every((f) => ust.fontFeatures?.includes(f))) ust = unitStyle(ust, extra);
    }
    // ベンガル文字の語の途中の単位: 前に置く母音記号を語頭の形にしない (fontkitShaping.ts の「語頭の形」の補い)。語の途中 = 前の単位が
    // 字・結合文字で終わる (HarfBuzz のインド系の整形と同じ見分け: 前の字が字 (L)・結合文字 (M)・書式の制御 (Cf) なら語頭でない)
    if (whole && wm === 'horizontal-tb' && before && isBengaliUnit(ch0) && WORD_INNER.test(before)) ust = unitStyle(ust, NOT_INITIAL);
    const rsOf = (x: ResolvedStyle) => (inLatinWord ? { ...runStyle(x), latinWord: true } : runStyle(x));
    const measure = (s0: ResolvedStyle) => (whole ? m.clusterGlyph(ch0, rsOf(s0), wm) : variation ? m.variationGlyph(ch0, rsOf(s0), wm) : m.glyph(ch, rsOf(s0), wm));
    let g = measure(whole ? ust : st);
    if (marking) {
      // 言語で字形の変わる字の単位は、言語の印を足した書式で測り、描く (Measurer.languageMark)
      const lst = withLanguage(ust, ch0, g.font, uk);
      if (lst !== ust) {
        ust = lst;
        g = measure(ust);
      }
    }
    // glyph-orientation-horizontal (XSL 1.1 §7.29.2) の 90・270 度の字: 字の領域の幅は、字の縦の幅 (1 em)
    if (wm === 'horizontal-tb' && (st.glyphOrientationHorizontal === 90 || st.glyphOrientationHorizontal === 270)) g = { ...g, advance: st.fontSize };
    // 分けたクラスタの 2 つ目以降の字 (どの書体も並び全体を持たないとき。字ごとに組む): 前の字と同じ字の単位なので、前の字との間で改行せず、字間も空けない
    const cont = unitKind === UNIT_CONT;
    // 結合文字 (Mn・Me) の前には字間を空けない (letter-spacing は字の単位 (書記素クラスタ) の間に空ける。CSS Text 3 §8.2)
    const mark = cont || (!whole && /^[\p{Mn}\p{Me}]$/u.test(ch));
    const clusterProps = whole ? { cluster: ch0 } : cont ? { clusterCont: true, glue: true } : undefined;
    // 前の字の後ろの字間を、結合文字の後ろへ移す (字の単位の後ろに空ける)
    let movedLs = false;
    if (mark) {
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'glyph' && prev.lsTrail && prev.g) {
        prev.advance -= prev.lsTrail;
        prev.g.advance -= prev.lsTrail;
        prev.g.spacing = (prev.g.spacing ?? 0) - prev.lsTrail;
        g.advance += prev.lsTrail;
        g.spacing = (g.spacing ?? 0) + prev.lsTrail;
        delete prev.lsTrail;
        movedLs = true;
      }
    }
    if (st.xslLetterSpacing && st.letterSpacing) {
      // XSL: Alphabetic の字の前後に letter-spacing の半分ずつ (字面は前の半分だけ後ろへ)。それ以外の字には空けない
      if (!cont && ALPHABETIC.test(ch)) {
        const h = st.letterSpacing / 2;
        // 字の箱 (g.advance) は字の幅のまま。送り (advance) にだけ前後の空きを足す
        out.push({ kind: 'glyph', first: ch, last: ch, advance: g.advance + st.letterSpacing, isSpace: isWrapSpace(ch), runId: state.run, st: ust, bg, g, dx: h, lsLead: h, lsTrail: h, ...clusterProps, ...(inLatinWord ? { latinWord: true } : {}) });
        continue;
      }
    } else if (!mark && st.letterSpacing) {
      // 字間は字の送り (g.advance) に足す。足した分は g.spacing に残す (字形の送りと区別する: 鏡像の字への置き換え・横倒しの字の位置)
      g.advance += st.letterSpacing;
      g.spacing = (g.spacing ?? 0) + st.letterSpacing;
    }
    // word-spacing: 語を分ける字 (空白・ノーブレークスペースなど。Text 3 §7.1) の幅に足す
    // XSL-FO の treat-as-word-space (§7.17.7): true の字は語を分ける字として、false の字は字として扱う
    if (st.wordSpacing && (st.treatAsWordSpace ?? (ch === ' ' || ch === '\u00a0' || ch === '\u1361' || ch === '\u{10100}' || ch === '\u{10101}' || ch === '\u{1039F}' || ch === '\u{1091F}'))) {
      g.advance += st.wordSpacing;
      g.spacing = (g.spacing ?? 0) + st.wordSpacing;
    }
    // 字の後ろの letter-spacing は、行末では捨てる (行に入るかの判定と行の幅に数えない)
    out.push({
      kind: 'glyph',
      first: ch,
      last: ch,
      advance: g.advance,
      // XSL-FO の suppress-at-line-break (§7.17.3): suppress の字は行の始め・終わりで捨て (空白と同じ)、retain の字は捨てない
      isSpace: st.suppressAtBreak ? st.suppressAtBreak === 'suppress' : isWrapSpace(ch),
      runId: state.run,
      st: ust,
      bg,
      g,
      ...clusterProps,
      ...(inLatinWord ? { latinWord: true } : {}),
      ...(st.letterSpacing > 0 && !st.xslLetterSpacing && (!mark || movedLs) ? { lsTrail: st.letterSpacing } : {}),
      ...primaryProps(st, g),
    });
  }
}

/**
 * line-height: normal の字が代わりの書体 (fonts のうち、最初に使える書体 primary でないもの) で組まれたとき、それらの書体が
 * 行の高さに求める基線の上・下 (pt) を、Atom.fallbackNormal として返す (数える書体が無ければ、項目なし)。
 * CSS Inline 3 §5.3: normal の行内の箱は、中の字すべての書体の上下を囲む (fontManager.ts の normalLineBounds)
 */
function fallbackNormalOf(fonts: LoadedFont[], primary: LoadedFont, fontSize: number, wm: WritingMode, fontBaseline: boolean | undefined, allFonts?: boolean): { fallbackNormal?: { above: number; below: number } } {
  // 行の基線を字の枠 (em の箱) の位置に置く横書きの行 (アンテナハウス互換。fontBaseline の無い HTML の行): 行の基線は、最初に使える書体の
  // ascent・descent で置いた位置から (baselineRatio − cssBaselineRatio) em だけずれているので、代わりの書体の上下にも同じずれを足し引きする
  // (行の高さが、書体の上下どうしを基線でそろえて囲んだ高さと同じになる)
  const shift = fontBaseline || wm !== 'horizontal-tb' ? 0 : primary.baselineRatio - cssBaselineRatio(primary);
  let out: { above: number; below: number } | undefined;
  for (const f of fonts) {
    if (f === primary) continue;
    // allFonts (ブラウザの既定のスタイル): 既定の書体 (読み込んでいない書体) も、その書体の値で数える (TextStyle.normalLineHeightAllFonts)
    const b = normalLineBounds(f, wm !== 'horizontal-tb', allFonts);
    if (b) out = { above: Math.max(out?.above ?? 0, (b.above + shift) * fontSize), below: Math.max(out?.below ?? 0, (b.below - shift) * fontSize) };
  }
  return out ? { fallbackNormal: out } : {};
}

/** 字の単位に機能を足した書式 (元の書式と足す機能ごとに 1 つ) と、その元の書式の機能 */
const unitStyles = new WeakMap<ResolvedStyle, Map<string[], ResolvedStyle>>();
const unitBaseFeatures = new WeakMap<ResolvedStyle, { features: string[] | undefined }>();
function unitStyle(st: ResolvedStyle, extra: string[]): ResolvedStyle {
  let by = unitStyles.get(st);
  if (!by) unitStyles.set(st, (by = new Map()));
  let hit = by.get(extra);
  if (!hit) {
    hit = { ...st, fontFeatures: [...(st.fontFeatures ?? []), ...extra.filter((f) => !st.fontFeatures?.includes(f))] };
    by.set(extra, hit);
    unitBaseFeatures.set(hit, unitBaseFeatures.get(st) ?? { features: st.fontFeatures });
  }
  return hit;
}
/**
 * 書式の OpenType の機能のうち、字の単位の中だけのために足したもの (unitStyle) を除いたもの。隣の字との字の組の詰めは、これで比べ、これで引く
 * (単位の中の合字・詰めの機能の有無で、隣の字と書式が違うことにしない)
 */
export function fontFeaturesBetweenUnits(st: ResolvedStyle): string[] | undefined {
  const base = unitBaseFeatures.get(st);
  return base ? base.features : st.fontFeatures;
}

/** inline: 中身を自分の書式で平らにし、small-caps・unicode-bidi・空の支柱・罫線と余白の枠・外側の空き・id の目印・改行の禁止・baseline-shift・固定の長さを当てる */
function flattenInlineElement(c: LInline, cx: FlattenCtx): void {
  const { st, m, state, bg, wm, out } = cx;
  const runStyle = runStyleOf;
  let s2 = resolveStyle(st, { ...c, writingMode: undefined });
  // 基線の表 (XSL 1.1 §7.14.5): 決め直す inline は、子へ伝える表を書く (字の大きさは、この inline のもの)
  const xa = c.baselineAlign;
  const parentTable = st.baselineTable ?? { dom: 'alphabetic' as const, st };
  if (xa?.dominant || (xa && c.baselineShift)) s2 = { ...s2, baselineTable: { dom: xa.dominant && xa.dominant !== 'reset-size' ? xa.dominant : parentTable.dom, st: s2 } };
  state.run++;
  // 行を分ける改行 (行頭では無視する): 改行の atom にする
  if (c.softBreak) {
    out.push({ kind: 'break', soft: true, first: '\n', last: '\n', advance: 0, isSpace: false, runId: state.run, st: s2 });
    return;
  }
  let children = c.children as InlineChild[];
  if (c.smallCaps) {
    // small caps: 書体が smcp (all-small-caps は c2sc も) を持てば、その字形を使う。持たなければ、小文字 (all は大文字も) を
    // 字の大きさの 0.7 倍の大文字で代わりに組む (Fonts 4 §6.6: 書体に字形が無いときは合成する)
    const all = c.smallCaps === 'all';
    const feats = (m.glyph('a', runStyle(s2), wm).font as { fk?: { availableFeatures?: string[] } }).fk?.availableFeatures ?? [];
    if (feats.includes('smcp') && (!all || feats.includes('c2sc')) && wm === 'horizontal-tb')
      s2 = { ...s2, fontFeatures: [...(s2.fontFeatures ?? []), 'smcp', ...(all ? ['c2sc'] : [])] };
    // font-synthesis-small-caps: none (CSS Fonts 4 §2.8.3): 書体に字形が無ければ、作らずにそのままの字で組む
    else if (s2.synthesizeSmallCaps === false) {
      // (そのまま)
    } else
      children = children.flatMap((k): InlineChild[] => {
        if (typeof k !== 'string') return [k];
        const out: InlineChild[] = [];
        for (const mm of k.matchAll(all ? /\p{L}+|[^\p{L}]+/gu : /\p{Ll}+|[^\p{Ll}]+/gu)) {
          const part = mm[0];
          const small = all ? /\p{L}/u.test(part) : /\p{Ll}/u.test(part);
          // 大文字と小文字の区別の無い字 (漢字・仮名) は、そのまま
          if (small && part.toUpperCase() !== part) out.push({ type: 'inline', fontSize: s2.fontSize * 0.7, children: [part.toUpperCase()] } as InlineChild);
          else out.push(part);
        }
        return out;
      });
  }
  // 背景画像のある inline と、背景を字の形で切り抜く inline (background-clip: text。CSS Backgrounds 4 §2.1) は、背景を枠の箱で描く
  // (字ごとの背景にしない: 字ごとの背景は、枠の箱の画像の上に重なり、字の形で切り抜けない)
  const textClip = c.backgroundClip === 'text' || (!!c.backgroundImage && [c.backgroundImage, ...(c.backgroundImage.under ?? [])].some((l) => l.clip === 'text'));
  const frameBg = textClip || !!c.backgroundImage;
  let kids = flattenInline(children, s2, m, state, frameBg ? bg : (c.backgroundColor ?? bg));
  if (c.warichu) kids = warichuAtoms(c, kids, cx, s2);
  // 内容の領域 (CSS の inline): 背景・枠・リンクの範囲の、block 方向の広がり。この inline の最初に使える書体と字の大きさで決まる
  // 割注の inline の内容の領域は、割注の 2 行と括弧の範囲 (warichu.ts の warichuArea)。どの文書の行でも、その範囲に罫線・余白・背景を付ける
  const wariArea = c.warichu ? kids.find((a) => a.wari)?.wari?.g.area : undefined;
  const area = c.backgroundColor || c.backgroundImage || c.border || c.padding || c.link || c.annotation || c.outline ? (wariArea ?? inlineContentArea(s2, m, wm)) : undefined;
  // この inline の背景を引き継いだ字 (中の inline の字も。自分の背景を持つ inline の字は、その inline の領域が付いている) に、領域を付ける
  if (area && c.backgroundColor && !frameBg) {
    for (const a of kids) {
      if (a.bg && !a.bgArea) a.bgArea = area;
      for (const h of a.hyphen ?? []) if (h.bg && !h.bgArea) h.bgArea = area;
    }
  }
  // unicode-bidi: 中身の前後に双方向の制御文字を入れる (外側の inline の制御文字が外になる)
  const ctl = bidiControls(c.unicodeBidi, s2.direction === 'rtl');
  if (ctl && kids.length) {
    kids[0].bidiOpen = [...ctl[0], ...(kids[0].bidiOpen ?? [])];
    const last = kids[kids.length - 1];
    last.bidiClose = [...(last.bidiClose ?? []), ...ctl[1]];
  }
  // 中身の無い CSS の行内要素: 幅 0 の箱に、自分の字の大きさと line-height の高さ (支柱) を持たせる (CSS 2.1 §10.8)
  if (c.emptyStrut && !kids.length && wm === 'horizontal-tb') {
    const br = fontBaselineRatio(s2, m, wm) ?? m.glyph(' ', runStyle(s2), wm).font.baselineRatio;
    const half = (lineHeightOf(s2) - s2.fontSize) / 2;
    const above = br * s2.fontSize + half;
    const below = (1 - br) * s2.fontSize + half;
    kids.push({ kind: 'box', idMark: true, first: '\uFFFC', last: '\uFFFC', advance: 0, isSpace: false, runId: ++state.run, st: s2, glue: true, ...(c.id ? { src: c.id } : {}), box: { node: newNode('block', wm, { isize: 0, bsize: 0 }), adv: 0, cross: 0, above, below } });
  }
  // 罫線・余白つきの inline: 始端・終端に「余白 + 罫線」ぶんの空き (atom) を置き、行を作るときに枠を描く。
  // リンク・注釈つきの inline も同じ枠の仕組みで、行ごとの範囲を求める (空きは置かない)。輪郭線 (outline) も、行ごとの範囲に描く
  // (場所を取らないので、空きは置かない。CSS UI 4 §3)
  // 罫線の画像だけの枠も、罫線の箱を描く (border-image-width の長さは、罫線の太さが 0 でも効く。CSS Backgrounds 3 §6.4)
  const bimg = c.borderImage ? state.borderImage?.(c.borderImage) : undefined;
  const hasBox = !!(c.border || c.padding || bimg);
  if ((hasBox || frameBg || c.link || c.annotation || c.outline) && kids.length) {
    const frame: InlineFrame = { id: ++frameSeq, border: normBorder(c.border), padding: normEdges(c.padding), bg: c.backgroundColor, ...(c.backgroundClip ? { bgClip: c.backgroundClip } : {}), ...(c.backgroundImage && state.bgImage?.(c.backgroundImage) ? { bgImage: state.bgImage(c.backgroundImage) } : {}), ...(bimg ? { borderImage: bimg } : {}), box: hasBox || frameBg, ...(c.borderRadius ? { radius: c.borderRadius } : {}), ...(hasBox && c.boxDecorationBreak === 'clone' ? { clone: true } : {}), ...(hasBox && c.paintEffect ? { fx: c.paintEffect } : {}) };
    if (textClip) frame.textClip = frame.id;
    if (s2.relShift) frame.relShift = s2.relShift;
    if (c.link) frame.link = c.link;
    if (c.annotation) frame.annot = c.annotation;
    if (c.link || c.annotation) {
      const r = sourceRef(c);
      if (r !== undefined) frame.linkRef = r;
    }
    if (c.outline) {
      frame.outline = c.outline;
      const r = sourceRef(c);
      if (r !== undefined) frame.outlineRef = r;
    }
    if (area) frame.area = area;
    // clone の枠の margin (CSS の margin = bound) は、行で分かれた断片のそれぞれに付け直す (CSS Fragmentation 3 §5.4)
    if (frame.clone && c.inlineMargin?.bound && (c.inlineMargin.start || c.inlineMargin.end)) frame.cloneMargin = { start: c.inlineMargin.start ?? 0, end: c.inlineMargin.end ?? 0 };
    if (hasBox) {
      const pl = toLogical(frame.padding, wm);
      const bl = borderToLogicalWidths(frame.border, wm);
      const spacer = (adv: number, extra: Partial<Atom>): Atom => ({
        kind: 'box',
        first: '\uFFFC',
        last: '\uFFFC',
        advance: adv,
        isSpace: false,
        runId: ++state.run,
        st: s2,
        box: { node: newNode('block', wm, { isize: adv, bsize: 0 }), adv, cross: 0, above: 0, below: 0 },
        ...extra,
      });
      kids.unshift(spacer(pl.is + bl.is, { frameOpen: frame, frameSpacer: true }));
      kids[1].glue = true; // 枠の始まりと最初の文字の間では改行しない
      kids.push(spacer(pl.ie + bl.ie, { frameClose: frame, glue: true, frameSpacer: true }));
      state.run++;
    }
    frame.first = kids[0];
    for (const a of kids) a.frames = [frame, ...(a.frames ?? [])];
  }
  // 外側の空き (margin): 枠の外に、空白の箱を置く
  const im = c.inlineMargin;
  if (im && kids.length) {
    // CSS の margin (bound) は、箱の最初・最後の字と分けない: 行を分ける位置は、箱の margin の端の外 (CSS Text 3 §5.5: 箱の最初の字の前・
    // 最後の字の後ろの改行の機会では、箱のすぐ前・すぐ後ろ (margin の端) で分ける。CSS 2.1 §9.4.2: 行内の箱を分けた所では、margin・
    // border・padding は見えない = 分けていない端には付く)。改行の機会は markLineBreaks が edgeGap を見て付け直す。
    // 中身の無い箱 (支柱・目印だけ) は、これまでどおり (字が無いので、どちらの行に置くかは決まらない)。箱の端が空白のとき
    // (<span>五 </span> の終わりの側など) も、これまでどおり: 行を分けるのは箱の中の空白の所で、箱が分かれる
    const content = kids.filter((k) => !k.idMark && !k.frameOpen && !k.frameClose);
    const bound = (edge: Atom | undefined) => !!im.bound && !!edge && !edge.isSpace;
    const gap = (adv: number, edge: 'start' | 'end', on: boolean): Atom => ({ kind: 'box', first: '\uFFFC', last: '\uFFFC', advance: adv, isSpace: false, runId: ++state.run, st: s2, ...(on ? { edgeGap: edge } : {}), box: { node: newNode('block', wm, { isize: adv, bsize: 0 }), adv, cross: 0, above: 0, below: 0 } });
    if (im.start) {
      const on = bound(content[0]);
      kids.unshift({ ...gap(im.start, 'start', on), ...(on && im.dropStartAtWrap ? { dropAtWrap: true } : {}) });
    }
    if (im.end) kids.push(gap(im.end, 'end', bound(content[content.length - 1])));
    state.run++;
  }
  // inline の id は、最初の atom に付けて、その行が置かれたページで記録する (page-number-citation の参照先)
  if (c.id && kids.length && !kids[0].src) kids[0].src = c.id;
  // 行の中で見つけた絶対配置の箱の目印: 幅 0 の箱 (前の字との間で改行しない)。組んだ後で、この箱の位置を static position にする。
  // タグ付き PDF の、構造の順の置き場所だけの目印 (structMark) も同じ箱。目印に構造の節が付いていれば (tag)、箱に入力の節の番号を付け、
  // 描くときに、その所を構造の節の置き場所にする (paint.ts の Painter.place)
  if ((c.staticAnchor !== undefined || c.structMark) && !kids.length) {
    const r = c.tag !== undefined ? sourceRef(c) : undefined;
    kids.push({ kind: 'box', idMark: true, staticMark: true, first: '\uFFFC', last: '\uFFFC', advance: 0, isSpace: false, runId: ++state.run, st: s2, glue: true, box: { node: newNode('block', wm, { isize: 0, bsize: 0, ...(c.staticAnchor !== undefined ? { absAnchor: c.staticAnchor } : {}), ...(r !== undefined ? { ref: r } : {}) }), adv: 0, cross: 0, above: 0, below: 0 } });
  }
  // 行の中に書いた float の目印: 幅 0 の箱 (前の字との間で改行しない。絶対配置の箱の目印と同じく、行末の空白を捨てるときは飛ばす)。
  // 組版は、この箱を含む行を組むときに float を置く (layoutInlineRunFloating)
  if (c.floatAnchor !== undefined && !kids.length)
    kids.push({ kind: 'box', idMark: true, staticMark: true, floatMark: c.floatAnchor, first: '\uFFFC', last: '\uFFFC', advance: 0, isSpace: false, runId: ++state.run, st: s2, glue: true, box: { node: newNode('block', wm, { isize: 0, bsize: 0 }), adv: 0, cross: 0, above: 0, below: 0 } });
  // 中身の無い inline (HTML の <a id="…"></a> のような目印) は、幅 0 の箱で位置を記録する (前の字との間で改行しない)
  if (c.id && !kids.length)
    kids.push({ kind: 'box', idMark: true, first: '\uFFFC', last: '\uFFFC', advance: 0, isSpace: false, runId: ++state.run, st: s2, glue: true, src: c.id, box: { node: newNode('block', wm, { isize: 0, bsize: 0 }), adv: 0, cross: 0, above: 0, below: 0 } });
  // keep-together.within-line: inline の中では改行しない (2 つ目以降の atom の前で改行させない)
  if (c.noBreak) for (let q = 1; q < kids.length; q++) {
    kids[q].glue = true;
    if (c.keepWithinLine) kids[q].keepGlue = true;
  }
  // alignment-baseline・alignment-adjust (XSL 1.1 §7.14.1・§7.14.2): この inline のそろえる点を、親の表の基線にそろえる。
  // 縦書きの行も同じ (基線の位置は、行の上の側 (縦書きは右、vertical-lr は左) への距離。em の箱を回したもの。BASE の表は縦の軸の値を使う)
  if (xa) {
    const own = s2.baselineTable ?? parentTable;
    const target = xa.alignment ?? parentTable.dom;
    // 画像の箱 (LInline.baselineAlign.box): そろえる点は、箱の端から作る基線の表で決める (いま箱の下端が、この inline の基線に乗っている)
    const img = xa.box ? kids.find((k) => k.kind === 'box' && !k.idMark && !k.edgeGap)?.box : undefined;
    // 縦書きの行は、字・箱を em の箱の中央 (central) でそろえて置く (大きさの違う字の欧文の基線はそろっていない) ので、基線の位置を
    // central からの距離に直して差を取る (字の大きさが同じなら、横書きと同じ差になる)。画像の箱の点は、置いた位置 (中央) からの距離
    const vertical = wm !== 'horizontal-tb';
    const centralOf = (st2: ResolvedStyle) => (vertical ? baselinePosition('central', st2, m, wm) : 0);
    const point = img ? imageAlignPoint(xa, img.above, img.below) : (typeof xa.adjust === 'number' ? baselinePosition(own.dom, own.st, m, wm) - xa.adjust : baselinePosition(xa.adjust ?? target, own.st, m, wm)) - centralOf(own.st);
    const d = baselinePosition(target, parentTable.st, m, wm) - centralOf(parentTable.st) - point;
    if (Math.abs(d) > 1e-9) shiftAtoms(kids, d);
  }
  if (c.baselineShift) shiftAtoms(kids, c.baselineShift === 'super' ? st.fontSize * 0.35 : c.baselineShift === 'sub' ? -st.fontSize * 0.2 : c.baselineShift);
  // vertical-align のキーワード (CSS 2.1 §10.8.1)。縦書きの行は、まだ扱わない (画像の top・bottom と同じ。基線にそろえる)
  else if (c.verticalAlign && wm === 'horizontal-tb') alignKeyword(c.verticalAlign, kids, st, s2, m, wm);
  pushAll(out, kids);
  if (c.width !== undefined) {
    // 固定の長さ (inline-progression-dimension) に満たない分は、余白 (inline の背景色が付く) で埋める
    const used = kids.reduce((a, k) => a + k.advance, 0);
    if (c.width > used + 0.01) {
      const fs = s2.fontSize;
      const br = fontBaselineRatio(s2, m, wm) ?? m.glyph(' ', runStyle(s2), wm).font.baselineRatio;
      const w = c.width - used;
      out.push({
        kind: 'box',
        first: '\uFFFC',
        last: '\uFFFC',
        advance: w,
        isSpace: false,
        runId: kids.length ? kids[kids.length - 1].runId : state.run,
        st: s2,
        bg: c.backgroundColor ?? bg,
        box: { node: newNode('block', wm, { isize: w, bsize: fs }), adv: w, cross: fs, above: br * fs, below: (1 - br) * fs },
      });
    }
  }
  state.run++;
}

/**
 * 割注 (LInline.warichu。warichu.ts): 中身の atom に割注の印を付け、前後に括弧の atom (割注の字の 2 倍の大きさ。JLREQ §3.4.2) を置く。
 * 中身の強制改行と leader は、割注の 2 行の中に置けないので捨てる。中身 (空白でない字) が無ければ、割注にしない (括弧も置かず、中身は
 * ふつうの inline として組む。読み込みが構造 (Warichu) を作らないのと同じ: htmlImport.ts の hasWarichuContent・xslfoImport.ts の warichuCandidate)
 */
function warichuAtoms(c: LInline, kids: Atom[], cx: FlattenCtx, s2: ResolvedStyle): Atom[] {
  const w = c.warichu!;
  const { st, m, wm } = cx;
  const text = kids.filter((a) => a.kind !== 'break' && a.kind !== 'leader');
  const blankAtom = (a: Atom) => !!a.idMark || a.isSpace || (/^\s$/u.test(a.first) && /^\s$/u.test(a.last)); // Unicode の空白: 字形の無い空白の字 (U+3000 も)
  if (text.every(blankAtom)) return text;
  const outerRatio = fontBaselineRatio(st, m, wm) ?? m.glyph(primaryChar(st), runStyleOf(st), wm).font.baselineRatio;
  // 字を描く em の箱の基線の比 (字の領域は、字の書体の基線の比で置く: inlineLayout.ts の buildLineNode・glyphNode)
  const emRatio = (x: ResolvedStyle) => (wm === 'horizontal-tb' ? m.glyph(primaryChar(x), runStyleOf(x), wm).font.baselineRatio : 0.5);
  const outerEmRatio = emRatio(st);
  const innerRatio = emRatio(s2);
  const area = warichuArea(s2.fontSize, st.fontSize, outerEmRatio, wm);
  const g: WarichuGroup = {
    st: s2,
    outer: st,
    outerRatio,
    outerEmRatio,
    innerRatio,
    wm,
    rtl: wm === 'horizontal-tb' && st.direction === 'rtl',
    area,
    ...(c.backgroundColor ? { bg: c.backgroundColor } : {}),
    ...(cx.bg ? { outerBg: cx.bg } : {}),
  };
  const bst = resolveStyle(s2, { fontSize: s2.fontSize * 2 });
  const brackets = (str: string, part: 'open' | 'close', tag: LInline | undefined): Atom[] => {
    if (!str) return [];
    // 括弧の字の背景は、割注の inline の背景 (中身の字と同じ。無ければ、まわりから引き継いだ背景)
    const sub: FlattenCtx = { ...cx, st: bst, bg: c.backgroundColor ?? cx.bg, out: [] };
    flattenText(str, sub);
    const ref = sourceRef(tag);
    for (const a of sub.out) {
      a.wari = { g, part };
      if (ref !== undefined) a.ref = ref;
    }
    return sub.out;
  };
  // 中の inline の枠 (この時点で付いている枠) の数を覚える。割注の inline とその祖先の枠は、この後で前に足される
  for (const a of text) a.wari = { g, part: 'text', ...(a.frames?.length ? { inner: a.frames.length } : {}) };
  return [...brackets(w.open, 'open', w.tagParts?.open), ...text, ...brackets(w.close, 'close', w.tagParts?.close)];
}

/** atom の中の inline の内容の領域 (この inline と、中の inline のもの。外側の inline の領域は、まだ付いていない) */
function contentAreas(kids: Atom[]): Set<InlineContentArea> {
  const areas = new Set<InlineContentArea>();
  for (const a of kids) {
    if (a.bgArea) areas.add(a.bgArea);
    for (const f of a.frames ?? []) if (f.area) areas.add(f.area);
  }
  return areas;
}

/**
 * 画像の箱のそろえる点 (pt。いまの基線から上が正)。画像には基線の表が無い (XSL 1.1 §7.14.1) ので、箱の端から作る:
 * 上端 (before-edge・text-before-edge・hanging)、下端 (after-edge・text-after-edge・ideographic・alphabetic・主な基線。§7.14.1 の auto も下端)、
 * 上下の中ほど (central・middle・mathematical)。長さ・百分率 (箱の高さに対する比) は、主な基線 (下端) からの距離 (正の値は点を下に取る)
 */
function imageAlignPoint(xa: NonNullable<LInline['baselineAlign']>, above: number, below: number): number {
  const a = xa.adjust;
  if (xa.adjustPct !== undefined) return -below - xa.adjustPct * (above + below);
  if (typeof a === 'number') return -below - a;
  switch (a) {
    case 'before-edge':
    case 'text-before-edge':
    case 'hanging':
      return above;
    case 'central':
    case 'middle':
    case 'mathematical':
      return (above - below) / 2;
    default:
      return -below;
  }
}

/** inline の中身を d だけ上げる (負なら下げる): 字と、行内の箱 (画像・数式など。枠の始まり・終わりの空きは除く) と、内容の領域 */
/**
 * 基線の位置 (pt。書式 st の alphabetic の基線から上が正)。書体の基線の表 (BASE) は読まず、CSS Inline 3 の付録 A.2 のとおり、最初に使える書体の
 * em の箱の上下 (baselineRatio) から作る: text-before-edge・before-edge は上端、text-after-edge・after-edge・ideographic は下端、central はその中ほど、
 * middle は x の高さ (OS/2 の sxHeight。無ければ 0.5em) の半分、mathematical は middle と同じ、hanging は 0.6em
 */
function baselinePosition(name: import('./types').BaselineName, st: ResolvedStyle, m: Measurer, wm: WritingMode): number {
  if (name === 'alphabetic') return 0;
  const f = m.glyph(primaryChar(st), runStyleOf(st), wm).font;
  const fs = st.fontSize;
  // 書体の BASE の表 (OpenType の BASE。基線の位置の表) があれば、その値を使う (XSL 1.1 §7.14.5: 基線の表は、書体の基線の表から作る)
  const base = baseTableBaselines(f, wm);
  if (base) {
    const v = name === 'ideographic' ? base.ideo : name === 'hanging' ? base.hang : name === 'mathematical' ? base.math : name === 'central' && base.ideo !== undefined && base.idtp !== undefined ? (base.ideo + base.idtp) / 2 : undefined;
    if (v !== undefined) return v * fs;
  }
  const br = fontBaselineRatio(st, m, wm) ?? f.baselineRatio;
  const asc = br * fs;
  const desc = (1 - br) * fs;
  switch (name) {
    case 'text-before-edge':
    case 'before-edge':
      return asc;
    case 'text-after-edge':
    case 'after-edge':
    case 'ideographic':
      return -desc;
    case 'central':
      return (asc - desc) / 2;
    case 'hanging':
      return 0.6 * fs;
    default: {
      const xh = (f.fk as { xHeight?: number }).xHeight;
      return ((xh && xh > 0 ? xh / f.unitsPerEm : 0.5) * fs) / 2;
    }
  }
}

/**
 * 書体の BASE の表 (OpenType 1.9 の BASE。横書きは horizAxis、縦書きは vertAxis) の、既定の用字 (DFLT。無ければ latn・最初の用字) の基線の位置
 * (em に対する比。romn (欧文の基線) からの上向きの距離)。表が無ければ undefined。書体ごとに覚える
 */
const baseCache = new WeakMap<object, Map<string, Partial<Record<'ideo' | 'idtp' | 'hang' | 'math', number>> | null>>();
export function baseTableBaselines(f: { fk: unknown; unitsPerEm: number }, wm: WritingMode): Partial<Record<'ideo' | 'idtp' | 'hang' | 'math', number>> | undefined {
  const key = wm === 'horizontal-tb' ? 'h' : 'v';
  let byAxis = baseCache.get(f);
  if (!byAxis) baseCache.set(f, (byAxis = new Map()));
  if (byAxis.has(key)) return byAxis.get(key) ?? undefined;
  let out: Partial<Record<'ideo' | 'idtp' | 'hang' | 'math', number>> | null = null;
  try {
    type Coord = { coordinate: number } | null;
    type Axis = { baseTagList?: string[]; baseScriptList?: Array<{ tag: string; script?: { baseValues?: { baseCoords: Coord[] } | null } | null }> } | null;
    const table = (f.fk as { BASE?: { horizAxis?: Axis; vertAxis?: Axis } }).BASE;
    const axis = key === 'h' ? table?.horizAxis : table?.vertAxis;
    const tags = axis?.baseTagList;
    const scripts = axis?.baseScriptList;
    const rec = scripts?.find((x) => x.tag === 'DFLT') ?? scripts?.find((x) => x.tag === 'latn') ?? scripts?.[0];
    const coords = rec?.script?.baseValues?.baseCoords;
    if (tags && coords && coords.length === tags.length) {
      const at = (t: string) => {
        const k = tags.indexOf(t);
        const c = k >= 0 ? coords[k] : null;
        return c ? c.coordinate : undefined;
      };
      const romn = at('romn') ?? 0;
      const o: Partial<Record<'ideo' | 'idtp' | 'hang' | 'math', number>> = {};
      for (const t of ['ideo', 'idtp', 'hang', 'math'] as const) {
        const v = at(t);
        if (v !== undefined) o[t] = (v - romn) / f.unitsPerEm;
      }
      if (Object.keys(o).length) out = o;
    }
  } catch {
    out = null;
  }
  byAxis.set(key, out);
  return out ?? undefined;
}

function shiftAtoms(kids: Atom[], d: number): void {
  for (const a of kids) if (a.kind === 'glyph' || a.kind === 'leader' || (a.kind === 'box' && !a.frameOpen && !a.frameClose)) a.shift = (a.shift ?? 0) + d;
  for (const ar of contentAreas(kids)) ar.shift += d;
}

/**
 * vertical-align のキーワード (CSS 2.1 §10.8.1。置き換えでない行内の箱)。行内の箱は line-height の高さの箱: 最初に使える書体の基線の上・下
 * (em の箱。lineMetrics.ts の atomAboveBelow と同じ値) に、半行間 ((line-height − 字の大きさ) / 2。負にもなる) を足したもの (§10.8.1)。
 *  - top・bottom: 行の高さを決めてから、行の箱の上端・下端にそろえる (lineMetrics.ts の lineMetricsAligned)。ここでは、中身の atom に部分木の印を付ける。
 *    中の top・bottom の要素は、それ自身の部分木 (外側の部分木に入れない。§10.8.1 の aligned subtree)
 *  - middle: 箱の上下の中央を、親の基線から親の x-height の半分だけ上に (x-height は書体の OS/2 の sxHeight。無ければ 0.5em)
 *  - text-top・text-bottom: 箱の上端・下端を、親の内容の領域 (親の書式の最初に使える書体の em の箱) の上端・下端に
 */
function alignKeyword(va: NonNullable<LInline['verticalAlign']>, kids: Atom[], parent: ResolvedStyle, own: ResolvedStyle, m: Measurer, wm: WritingMode): void {
  if (va === 'top' || va === 'bottom') {
    const group = {};
    for (const a of kids) {
      // 中の top・bottom の要素 (alignGroup の付いた atom) と、top・bottom の行内の箱 (画像・inline-block など。lineAlign だけが付く) は、
      // それぞれ自分の部分木なので、外側の部分木に入れない (§10.8.1: aligned subtree は、vertical-align が top・bottom でない子孫だけを含む)
      if (a.alignGroup || a.lineAlign || a.ownLineAlign) continue;
      a.lineAlign = va;
      a.alignGroup = group;
      a.alignBase = a.shift ?? 0;
    }
    for (const ar of contentAreas(kids)) ar.alignBase ??= ar.shift;
    return;
  }
  const ratio = (st: ResolvedStyle) => fontBaselineRatio(st, m, wm) ?? m.glyph(primaryChar(st), runStyleOf(st), wm).font.baselineRatio;
  const fs = own.fontSize;
  const br = ratio(own);
  const half = (lineHeightOf(own) - fs) / 2;
  const above = br * fs + half;
  const below = (1 - br) * fs + half;
  const pfs = parent.fontSize;
  const pbr = ratio(parent);
  let d: number;
  if (va === 'text-top') d = pbr * pfs - above;
  else if (va === 'text-bottom') d = below - (1 - pbr) * pfs;
  else {
    const f = m.glyph(primaryChar(parent), runStyleOf(parent), wm).font;
    const xh = (f.fk as { xHeight?: number }).xHeight;
    const x = xh && xh > 0 ? xh / f.unitsPerEm : 0.5;
    d = (x * pfs) / 2 - (above - below) / 2;
  }
  if (d) shiftAtoms(kids, d);
}

/**
 * inline の内容の領域 (inlineBoxFontMetrics の文書だけ。CSS 2.1 §10.6.1・CSS Inline 3 §6.4 の inline-sizing: normal):
 * 最初に使える書体 (空白の字の書体。§5.3) の上の高さ・下の深さ (書体のどの値を使うかは fontManager.ts の inlineAreaMetrics)。
 * 縦書きは、字が中央の基線にそろう (CSS Writing Modes 4 §4.2) ので、中央の基線を挟んで半分ずつ
 */
function inlineContentArea(st: ResolvedStyle, m: Measurer, wm: WritingMode): InlineContentArea | undefined {
  if (!st.inlineBoxFontMetrics) return undefined;
  const fm = inlineAreaMetrics(m.glyph(primaryChar(st), runStyleOf(st), wm).font);
  const above = fm.ascent * st.fontSize;
  const below = fm.descent * st.fontSize;
  if (wm !== 'horizontal-tb') return { above: (above + below) / 2, below: (above + below) / 2, shift: 0 };
  return { above, below, shift: 0 };
}

/** ルビ: 親文字とルビ文字をまとめて 1 つの atom にする */
function flattenRuby(c: LRuby, cx: FlattenCtx): void {
  const { st, m, state, bg, wm, out } = cx;
  const runStyle = runStyleOf;
  const s2 = resolveStyle(st, { ...c, writingMode: undefined });
  state.run++;
  // ruby-position: under (CSS Ruby 1 §4.1): rubyText を下側 (縦書きは左)、2 段目 (rubyTextUnder) を上側に置く
  const under = c.rubyPosition === 'under';
  // 同じ側に重ねる 2 段目 (rubySameSide。§4.1): 1 段目の外に置く。横書きの inter-character: 注釈を親文字の右に縦に並べる
  const same = !!c.rubySameSide && !!c.rubyTextUnder;
  const r = c.rubyInterCharacter && wm === 'horizontal-tb'
    ? m.ruby(c.baseText, c.rubyText, runStyle(s2), wm, s2.rubyScale, undefined, c.rubyFeatures, { interCharacter: true })
    : same
      ? under
        ? m.ruby(c.baseText, '', runStyle(s2), wm, s2.rubyScale, c.rubyText, c.rubyFeatures, { outerText: c.rubyTextUnder, outerUnder: true })
        : m.ruby(c.baseText, c.rubyText, runStyle(s2), wm, s2.rubyScale, undefined, c.rubyFeatures, { outerText: c.rubyTextUnder })
      : under
        ? m.ruby(c.baseText, c.rubyTextUnder ?? '', runStyle(s2), wm, s2.rubyScale, c.rubyText, c.rubyFeatures)
        : m.ruby(c.baseText, c.rubyText, runStyle(s2), wm, s2.rubyScale, c.rubyTextUnder, c.rubyFeatures);
  // CSS の行の高さ (primaryFontMetrics) では、下側に置いた注釈も行の高さに数えない (§3.6: 注釈の箱は行の中身の高さに数えず、
  // 上側と下側の厚さの合計が行間に収まらない分だけ空ける)。ruby-position: under のルビのほか、指定の無い 2 段目のルビ (下側) と、
  // 下側 (横書き)・左側 (vertical-rl) の圏点 (字ごとの 2 段目のルビとして置く。CSS Text Decoration 4 §3.4: 圏点の行の高さへの
  // 効き方はルビと同じ) も同じ
  if ((under || r.underExtent) && s2.primaryFontMetrics) r.roomExtent = r.rubyExtent + (r.underExtent ?? 0);
  // 色・配り方の並び: [上側の 1 段目, 下側の 1 段目 (か、外の段)]。同じ側に重ねるときは [内の段, 外の段]
  const colors = under && !same ? [c.rubyColorUnder, c.rubyColor] : [c.rubyColor, c.rubyColorUnder];
  // ruby-align (§4.3): 注釈・親文字ごとの値。無ければ、まわりから継承した値 (HTML の入力は space-around。XSL-FO の入力は無し = これまでの配り方)
  const [a1, a2, ab] = [c.rubyAlign ?? st.rubyAlign, c.rubyAlignUnder ?? st.rubyAlign, c.rubyAlignBase ?? st.rubyAlign];
  const aligns = under && !same ? [a2, a1, ab] : [a1, a2, ab];
  const chars = [...c.baseText];
  // 親文字が代わりの書体の字なら、行の高さは最初に使える書体の上下で決める (字と同じ。CSS Inline 3 §5.3)
  const primary = s2.primaryFontMetrics ? m.glyph(primaryChar(s2), runStyle(s2), wm).font : undefined;
  const baseFont = r.baseGlyphs[0]?.font;
  out.push({
    kind: 'ruby',
    first: chars[0] ?? '',
    last: chars[chars.length - 1] ?? '',
    advance: r.advance,
    isSpace: false,
    runId: state.run,
    st: s2,
    bg,
    r,
    src: c.id,
    ...(c.tagParts ? { rubyRefs: { base: sourceRef(c.tagParts.base), text: sourceRef(c.tagParts.text) } } : {}),
    ...(c.rubyColor || c.rubyColorUnder ? { rubyColors: colors as [string | undefined, string | undefined] } : {}),
    ...(c.rubyFeatures ? { rubyFeatures: c.rubyFeatures } : {}),
    ...(c.jukugo !== undefined && !c.rubyTextUnder ? { jukugo: c.jukugo } : {}),
    ...(aligns.some((x) => x) ? { rubyAligns: aligns as NonNullable<Atom['rubyAligns']> } : {}),
    ...(primary && baseFont && primary !== baseFont ? { primaryRatio: primary.baselineRatio, primaryFont: { ascent: primary.ascent, descent: primary.descent, baselineRatio: primary.baselineRatio } } : {}),
    // line-height: normal の親文字が代わりの書体の字のとき、その書体の上下も行の高さに数える (字と同じ。CSS Inline 3 §5.3)
    ...(primary && s2.lineHeightNormal ? fallbackNormalOf(r.baseGlyphs.map((g) => g.font), primary, s2.fontSize, wm, s2.fontBaseline, s2.normalLineHeightAllFonts) : {}),
  });
  state.run++;
}

/** 画像・inline-container: Flow が組んだ行内の箱 (state.image / state.inlineBox) を atom にし、alignment-baseline で基線に対する位置を決める */
function flattenInlineBox(c: LImage | LInlineContainer, cx: FlattenCtx): void {
  const { st, m, state, bg, wm, out } = cx;
  const runStyle = runStyleOf;
  const s2 = resolveStyle(st, { ...c, writingMode: undefined });
  let spec = c.type === 'image' ? state.image?.(c, s2) : state.inlineBox?.(c, s2);
  // 画像の下端・上端を字面の下端・上端に揃える (字面は最初に使える書体の上下)
  // vertical-align: top・bottom の inline-block (ownLineAlign) も、行の箱の上端・下端に揃える (CSS 2.1 §10.8.1: top は、揃える部分木の上端を
  // 行の箱の上端に揃える)。前は字面の上端・下端 (before-edge・after-edge) に揃え、行の高さ (line-height) が字面より高いと、半分の行間だけずれた
  // (縦書きの行でも、inline-block の top・bottom は行の箱の上 (over。右)・下 (under。左) に揃える: CSS Writing Modes 3 §4.2。行の block の向きが
  // 左から右の vertical-lr では、行の箱の始めの側が under なので、top・bottom を入れ替える。画像は横書きだけ)
  const lineAlign =
    wm !== 'horizontal-tb' && !(c.type === 'inline-container' && c.ownLineAlign)
      ? undefined
      : c.type === 'image'
        ? c.alignmentBaseline === 'line-bottom'
          ? 'bottom'
          : c.alignmentBaseline === 'line-top'
            ? 'top'
            : undefined
        : c.ownLineAlign && (c.alignmentBaseline === 'after-edge' || c.alignmentBaseline === 'before-edge')
          ? (c.alignmentBaseline === 'after-edge') !== (wm === 'vertical-lr')
            ? 'bottom'
            : 'top'
          : undefined;
  if (spec && c.type === 'image' && c.alignmentBaseline && !lineAlign && wm === 'horizontal-tb') {
    // 字面は、行の基準の書体 (最初に使える書体。アンテナハウス互換の和文の行は和文の書体 = primaryChar) の em の箱。
    // XSL 1.1 §7.9.1: text-after-edge は em の箱の下端で、和文の書体では ideographic の基線 (見本の PDF: CSS-Print 第 4 版の目次のアイコン)
    const br = m.glyph(primaryChar(s2), runStyle(s2), wm).font.baselineRatio;
    const h = spec.above + spec.below;
    // central: 画像の中央を、字の em の箱の中央 (中央の基線。CSS Inline 3 §4.2.1・XSL §7.9.1) に揃える
    const below = c.alignmentBaseline === 'after-edge' ? (1 - br) * s2.fontSize : c.alignmentBaseline === 'central' ? h / 2 - (br - 0.5) * s2.fontSize : h - br * s2.fontSize;
    spec = { ...spec, above: h - below, below };
  }
  let middleShift = 0;
  if (spec && c.type === 'inline-container' && c.alignmentBaseline === 'middle' && !lineAlign) {
    // vertical-align: middle (CSS 2.1 §10.8.1): 箱の上下の中央を、親の基線から親の x の高さの半分だけ上に置く。縦書きの行の基線は中央の基線
    // (CSS Writing Modes 3 §4.2・CSS Inline 3 §4.1 の dominant-baseline の既定) で、上は over の側。x の高さは、親の最初に使える書体の
    // OS/2 の sxHeight (無ければ 0.5em。CSS Values 4 §6.1.1 の ex と同じ)
    const f = m.glyph(primaryChar(st), runStyle(st), wm).font;
    const xh = (f.fk as { xHeight?: number }).xHeight;
    const up = ((xh && xh > 0 ? xh / f.unitsPerEm : 0.5) * st.fontSize) / 2;
    if (wm === 'horizontal-tb') {
      const h = spec.above + spec.below;
      spec = { ...spec, above: h / 2 + up, below: h / 2 - up };
    } else middleShift = wm === 'vertical-lr' ? -up : up; // 縦書きの行の shift は block の始めの側が正 (vertical-lr は under の側)
  }
  if (spec) {
    state.run++;
    // 行の中の、分けられない箱 (画像・inline-block) そのものには、飾りの線を引かない (CSS Text Decoration 3 §2。HTML の読み込みが decorateBox: false を付ける)
    const boxSt = c.decorateBox === false && s2.textDecoration ? { ...s2, textDecoration: undefined } : s2;
    // 囲む inline の背景 (bg) は、箱の所も塗る: 行内の箱 (inline) の背景は、その内容の領域に、中の分けられない箱の所も含めて続けて塗る
    // (CSS 2.1 §9.2.2・§14.2・CSS Backgrounds 3 §2.7。塗る高さは、囲む inline の内容の領域 (bgArea。flattenInlineElement が付ける) で、
    // 箱の高さではない)。箱そのものの背景は、箱が自分で描く
    out.push({ kind: 'box', first: '\uFFFC', last: '\uFFFC', advance: spec.adv, isSpace: false, runId: state.run, st: boxSt, bg, box: spec, ...(c.type === 'image' && c.noWrapInCellMin ? { noWrapInCellMin: true } : {}), ...(lineAlign ? { lineAlign } : {}), ...(c.type === 'inline-container' && c.ownLineAlign ? { ownLineAlign: true } : {}), ...(middleShift ? { shift: middleShift } : {}) });
    state.run++;
  }
}

/** page-number-citation: 参照先のページ番号 (state.cite) の字を組み、2 回目の組版で差し替えられるよう印を付ける */
function flattenCitation(c: LPageNumberCitation, cx: FlattenCtx): void {
  const { st, m, state, bg, out } = cx;
  const s2 = resolveStyle(st, { ...c, writingMode: undefined });
  state.run++;
  const cited = flattenInline([state.cite?.(c.refId, c.last, c.format, c.physical, s2) ?? '?'], s2, m, state, bg);
  // 参照の字に印を付ける (2 回目の組版で、番号の幅が同じなら組み直さずに字だけ差し替える)
  const key = JSON.stringify([c.refId, c.last, c.format, c.physical]);
  for (const a of cited) a.cite = key;
  pushAll(out, cited);
  state.run++;
}

/**
 * 代わりの書体の字: 行の高さは、最初に使える書体 (空白の字の書体) の上下で決める (CSS Inline 3 §5.3)。
 * 1 字の字形と同じく、合字・つながる字の並びの字形と、脚注の参照記号の字にも当てる
 */
function primaryPropsOf(m: FlattenCtx['m'], wm: WritingMode, st: ResolvedStyle, g: { font: LoadedFont }): Partial<Atom> {
  const primary = st.primaryFontMetrics ? m.glyph(primaryChar(st), runStyleOf(st), wm).font : undefined;
  if (!primary || primary === g.font) return {};
  return {
    primaryRatio: primary.baselineRatio,
    primaryFont: { ascent: primary.ascent, descent: primary.descent, baselineRatio: primary.baselineRatio },
    ...(st.lineHeightNormal ? fallbackNormalOf([g.font], primary, st.fontSize, wm, st.fontBaseline, st.normalLineHeightAllFonts) : {}),
  };
}

/** 脚注の参照記号: ラベルの字を小さく持ち上げて組む (先頭の字が本体への参照 fnRef を持つ) */
function flattenFootnoteRef(c: LFootnote, cx: FlattenCtx): void {
  const { st, m, state, bg, wm, out } = cx;
  const runStyle = runStyleOf;
  const label = state.footnote?.label(c) ?? '*';
  const base = c.referenceStyle ? resolveStyle(st, c.referenceStyle) : st;
  const refSize = st.fontSize * (c.referenceScale ?? state.footnote?.scale ?? 0.7);
  // 可変フォントの光学サイズ (書体の名前の印の opsz) は、小さくした字の大きさに合わせる
  const s2 = { ...base, fontSize: refSize, ...(base.varAxes ? { fontFamily: withOpticalSize(base.fontFamily, refSize, base.fontOpticalSizeUnit) } : {}), ...(c.referenceWeight ? { fontWeight: c.referenceWeight } : {}), ...(c.referenceLineHeight ? { lineHeightPt: c.referenceLineHeight } : {}), ...(c.referenceAutospace !== undefined ? { textAutospace: c.referenceAutospace } : {}) };
  const rs = c.referenceShift;
  const shift = rs === 'none' ? 0 : rs === 'sub' ? -st.fontSize * 0.2 : typeof rs === 'number' ? rs : st.fontSize * 0.35;
  // タグ付き PDF: 参照の印の字は、参照 (Reference) の構造の節の番号 (読み込みが付けた、中身の無い節の番号)
  const callRef = c.tagParts ? sourceRef(c.tagParts.call) : undefined;
  state.run++;
  [...label].forEach((ch, k) => {
    const g = m.glyph(ch, runStyle(s2), wm);
    out.push({
      kind: 'glyph',
      first: ch,
      last: ch,
      advance: g.advance,
      isSpace: false,
      runId: state.run,
      st: s2,
      bg,
      g,
      glue: true,
      shift,
      fnRef: k === 0 ? c : undefined,
      ...(callRef !== undefined ? { ref: callRef } : {}),
      ...primaryPropsOf(m, wm, s2, g),
    });
  });
  state.run++;
}

/** leader: 点・線・文字列の繰り返しの atom (最小・最適・最大の長さは positionLine で伸縮する) */
function flattenLeader(c: LLeader, cx: FlattenCtx): void {
  const { st, m, state, bg, wm, out } = cx;
  const runStyle = runStyleOf;
  const s2 = resolveStyle(st, { ...c, writingMode: undefined });
  state.run++;
  const pattern = c.pattern ?? 'dots';
  let g: GlyphMetrics | undefined;
  let pitch = 0;
  let gs: GlyphMetrics[] | undefined;
  if (pattern === 'dots') {
    const chars = [...(c.patternText ?? (wm !== 'horizontal-tb' ? '・' : '.'))];
    g = m.glyph(chars[0] ?? '.', runStyle(s2), wm);
    // 点の間隔の既定は字の送り幅 (leader-pattern-width="use-font-metrics")
    // 字の幅より狭い leader-pattern-width は、字の幅にする (§7.22.3)
    pitch = Math.max(c.patternWidth ?? 0, g.advance);
    if (chars.length > 1) {
      // 文字列の繰り返し (leader-pattern="use-content")。単位の幅は字の送りの合計
      gs = chars.map((ch) => m.glyph(ch, runStyle(s2), wm));
      pitch = Math.max(c.patternWidth ?? 0, gs.reduce((a, x) => a + x.advance, 0));
    }
  }
  // 百分率の成分は、置く領域の寸法から決める。中身の長さを測るときは決められない (最小と最適は minimum、最大は無限)
  const pc = c.lengthPct;
  const res = (k: 'minimum' | 'optimum' | 'maximum') => (pc?.[k] === undefined ? c.length?.[k] : state.intrinsic || state.containerI === undefined ? undefined : pc[k]! * state.containerI);
  // CSS の leader(): 繰り返す字は少なくとも 1 回は見せる (Content 3 §2.5.2)
  const min = Math.max(res('minimum') ?? 0, c.cssLeader && pattern === 'dots' ? pitch : 0);
  const opt = Math.max(state.intrinsic && pc?.optimum !== undefined ? min : (res('optimum') ?? 0), min);
  // 中身の長さを測るときは伸ばさない (伸びた長さが列の幅を決めてしまわないように)
  const max = state.intrinsic ? opt : Math.max(res('maximum') ?? Infinity, opt);
  out.push({
    kind: 'leader',
    first: '',
    last: '',
    advance: opt,
    isSpace: false,
    runId: state.run,
    st: s2,
    bg,
    leader: { pattern, g, ...(gs ? { gs } : {}), pitch, thickness: c.ruleThickness ?? 0.5, ...(c.ruleStyle && c.ruleStyle !== 'solid' ? { ruleStyle: c.ruleStyle } : {}), min, opt, max, ...(c.cssLeader ? { css: true } : {}), ...(c.cssLeaderFromStart ? { fromStart: true } : {}), ...(c.alignment && pattern === 'dots' ? { align: c.alignment } : {}) },
    src: c.id,
  });
  state.run++;
}

/** 縦中横: 縦書きなら 1 つの atom に (潰れすぎるときは横倒しの字に戻す)。横書きなら中の文字列をそのまま組む */
function flattenTateChuYoko(c: LTateChuYoko, cx: FlattenCtx): void {
  const { st, m, state, bg, wm, out } = cx;
  const runStyle = runStyleOf;
  const s2 = resolveStyle(st, { ...c, writingMode: undefined });
  if (wm !== 'horizontal-tb') {
    state.run++;
    const t = m.tateChuYoko(c.text, runStyle(s2));
    if (!t.fits && !c.fit) {
      // 潰れすぎる場合は縦中横にせず、欧文と同じ横倒し組みにフォールバック (CSS の縦中横 (fit) は縮めて 1em に収める)
      pushAll(out, flattenInline([c.text], s2, m, state, bg));
      state.run++;
      return;
    }
    const chars = [...c.text];
    out.push({
      kind: 'tcy',
      first: chars[0] ?? '',
      last: chars[chars.length - 1] ?? '',
      advance: t.advance,
      isSpace: false,
      runId: state.run,
      st: s2,
      bg,
      t,
      src: c.id,
    });
    state.run++;
  } else {
    state.run++;
    pushAll(out, flattenInline([c.text], s2, m, state, bg));
    state.run++;
  }
}

/**
 * unicode-bidi の inline の、中身の前と後ろに入れる双方向の制御文字 (Writing Modes 3 §2.4.2 の表)。normal は undefined
 */
export function bidiControls(ub: Atom['st']['unicodeBidi'], rtl: boolean): [number[], number[]] | undefined {
  switch (ub) {
    case 'embed':
      return [[rtl ? 0x202b : 0x202a], [0x202c]];
    case 'isolate':
      return [[rtl ? 0x2067 : 0x2066], [0x2069]];
    case 'bidi-override':
      return [[rtl ? 0x202e : 0x202d], [0x202c]];
    case 'isolate-override':
      return [[0x2068, rtl ? 0x202e : 0x202d], [0x202c, 0x2069]];
    case 'plaintext':
      return [[0x2068], [0x2069]];
    default:
      return undefined;
  }
}

/** 計測 (Measurer.glyph) に渡すスタイル (書体・大きさ・字幅の伸縮・OpenType の機能・縦書きの字の向き) */
export function runStyleOf(s: ResolvedStyle) {
  return { fontFamily: s.fontFamily, fontWeight: s.fontWeight, fontSize: s.fontSize, stretch: s.fontStretch, features: s.fontFeatures, orientation: s.textOrientation, ...(s.fontOpticalSizeUnit ? { opticalSizeUnit: s.fontOpticalSizeUnit } : {}), ...(s.fontSizeAdjust ? { sizeAdjust: s.fontSizeAdjust } : {}) };
}

/**
 * 最初に使える書体を探す字 (CSS Inline 3 §5.3 の first available font: 空白の字の書体)。
 * アンテナハウス互換 (primaryFontByLang) では、lang が日本語・中国語・韓国語なら和文の字 (国) の書体
 */
export function primaryChar(st: { primaryFontByLang?: boolean; language?: string }): string {
  return st.primaryFontByLang && st.language && /^(ja|zh|ko)\b/i.test(st.language) ? '\u56FD' : ' ';
}
