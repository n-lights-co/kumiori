/**
 * measurer — 文字幅計測
 *
 * 計測バックエンドは 2 つ:
 *   canvas  : Canvas 2D measureText (ブラウザ。プレビューと同じ計測器)
 *   fontkit : フォントファイルの advanceWidth を直接合算 (PDF と同じ計測器 / Node テスト用)
 * 同一フォントファイルを見るため両者の結果は一致する (字ごとに測り、カーニング (kernPairs) と合字 (字の並びの単位) は組版側で足す)。
 *
 * 計測は 1000px の基準サイズで行い、実サイズへ線形スケールする（ヒンティングの影響を受けない）。
 */
import { trimCss } from './whitespace';
import { featureMap } from './featureValues';
import type { FontManager, LoadedFont } from './fontManager';
import { withOpticalSize } from './fontVariation';
import type { WritingMode } from './types';
import { isFullWidth, verticalTreatment, type VerticalTreatment } from './jis';
import { clusterUnits, mayCluster } from './grapheme';
import { CONTEXT_MARK, LANGUAGE_MARK, NOT_WORD_INITIAL, contextFeature, languageFeature } from './fontkitShaping';
import { ligatureTable } from './ligature';
import { kernablePair } from './orthographicSyllable';

/** resolveClusters の単位の種類: ふつうの字 (と、前の段階の単位・異体字の並び)・まとめて組むクラスタ・分けたクラスタの 2 つ目以降の字 */
export const UNIT_PLAIN = 0;
export const UNIT_CLUSTER = 1;
export const UNIT_CONT = 2;

/**
 * 書体がクラスタの全部の字を持たないときに、基底の字の書体が持つ先頭の並びを探す長さの上限 (符号位置の数。resolveClusters)。
 * UAX #29 の書記素クラスタに長さの上限は無いが、UAX #15 §13 (Stream-Safe Text Format) は、続けて置く結合文字 (non-starter) を 30 個まで
 * とし、絵文字の ZWJ の並び (UTS #51 の RGI) は 10 符号位置ほどに収まる。基底の字 1 つと 30 個の結合文字を含む 32 字にする
 * (これより長いクラスタの、32 字より後ろの字は、1 字ずつ書体を選ぶ。全部の字を持つ書体があるクラスタは、これまでどおりまとめて組む)
 */
const MAX_CLUSTER_SEARCH = 32;

/** 異体字セレクタ (字形を選ぶ U+FE00〜FE0F と、漢字の異体字の U+E0100〜E01EF) を含みうるか */
const HAS_VARIATION_SELECTOR = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
const VARIATION_SELECTOR = /^[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]$/u;
/** 描かない字 (Default_Ignorable_Code_Point。ZWJ・ZWNJ・異体字セレクタ・タグなど) */
const IGNORABLE = /^\p{Default_Ignorable_Code_Point}$/u;
/** 分解形を合成済みの字 (NFC) で組む並びの、基底の字 (ラテン・ギリシャ・キリル文字) */
const COMPOSABLE_BASE = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;
const HAS_IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
/** 異体字セレクタを後ろに付けられる基底の字 (文字・数字・記号・約物。空白・制御の字・結合文字には付けない) */
const VARIATION_BASE = /^[\p{L}\p{N}\p{S}\p{P}]$/u;

/**
 * 字の単位の並び (文字列なら字ごと) の、基底の字の直後の異体字セレクタを、基底の字と同じ単位にまとめる。
 * 異体字セレクタは基底の字と組で 1 つの字形を選ぶもので、字の単位 (UAX #29 の書記素クラスタ。GB9: × Extend) を分けない。
 * 異体字セレクタが無ければ、受け取った並びをそのまま返す
 */
export function variationUnits(units: string | string[]): string | string[] {
  if (typeof units === 'string' ? !HAS_VARIATION_SELECTOR.test(units) : !units.some((u) => VARIATION_SELECTOR.test(u))) return units;
  const out: string[] = [];
  for (const u of units) {
    const k = out.length - 1;
    if (VARIATION_SELECTOR.test(u) && k >= 0 && isVariationSequence(out[k] + u)) out[k] += u;
    else out.push(u);
  }
  return out;
}

/** 基底の字 1 つと、それに続く異体字セレクタだけの並びか (variationUnits がまとめた単位) */
export function isVariationSequence(unit: string): boolean {
  if (unit.length < 2 || !HAS_VARIATION_SELECTOR.test(unit)) return false;
  const cps = [...unit];
  return cps.length >= 2 && VARIATION_BASE.test(cps[0]) && cps.slice(1).every((c) => VARIATION_SELECTOR.test(c));
}

export interface RunStyle {
  fontFamily?: string;
  fontWeight?: number;
  /** pt */
  fontSize: number;
  /** 字幅の伸縮 (font-stretch。横書きだけ、字形を水平に拡縮する)。既定 1 */
  stretch?: number;
  /** 可変フォントの光学サイズの軸に渡す字の大きさの単位 (ルビを小さく組むときに、書体の名前の印の opsz を決め直す) */
  opticalSizeUnit?: 'pt' | 'px';
  /** 字形を差し替える OpenType の機能 (横書きだけ) */
  features?: string[];
  /** 縦書きの字の向き (text-orientation)。省略時は mixed */
  orientation?: 'mixed' | 'upright' | 'sideways';
  /** 欧文の書体で組む語 (ギリシャ文字・キリル文字が 2 字以上続く語) の字。書体を、欧文の字と同じに選ぶ (FontManager.latinWordFamily) */
  latinWord?: boolean;
  /** font-size-adjust (CSS Fonts 5 §3.4)。使う書体ごとに、字の大きさを変える (Measurer.adjustedSize) */
  sizeAdjust?: import('./types').FontSizeAdjust;
}

export interface GlyphMetrics {
  ch: string;
  font: LoadedFont;
  fontSize: number;
  /** 行内進行方向 (inline-progression) の送り長さ */
  advance: number;
  /** block 方向の厚み (1 文字枠 = em) */
  cross: number;
  /** 横組み時の自然な水平幅 (描画位置補正用) */
  naturalWidth: number;
  /** advance に足した字間・語間 (letter-spacing・word-spacing)。字形の送りではない分 (無ければ 0) */
  spacing?: number;
  /** 縦書きのときの処理 (横書きは undefined) */
  vertical?: VerticalTreatment;
  /** 字形の水平の拡縮 (font-stretch) */
  scaleX?: number;
  /** 描く字 (ch の代わり)。書体が持たない特殊な空白は、普通の空白の字形で描く (送りは advance) */
  draw?: string;
}

/**
 * 書体が持たないときの特殊な空白の幅 (em。Unicode の定める幅)。U+2007 (数字幅の空白) は「0」、U+2008 (句読点幅の空白) は「.」の幅。
 * 測る仕組みによって、書体に無い字は「字形の無い字」(豆腐) の幅になるので、決まった幅にそろえる
 */
const SPECIAL_SPACE_EM: Record<string, number | string> = {
  '\u2000': 0.5,
  '\u2001': 1,
  '\u2002': 0.5,
  '\u2003': 1,
  '\u2004': 1 / 3,
  '\u2005': 0.25,
  '\u2006': 1 / 6,
  '\u2007': '0',
  '\u2008': '.',
  '\u2009': 0.2,
  '\u200A': 0.1,
  '\u202F': 0.2,
  '\u205F': 4 / 18,
};

export interface RubyMetrics {
  baseAdvance: number;
  rubyAdvance: number;
  /** RubyArea が行内進行方向に占める長さ = max(base, ruby) */
  advance: number;
  /** ルビが block 方向に張り出す厚さ (ルビ文字サイズ) */
  rubyExtent: number;
  rubySize: number;
  baseGlyphs: GlyphMetrics[];
  rubyGlyphs: GlyphMetrics[];
  /** 下側のルビ (2 段目) の字と、その張り出す厚さ */
  underGlyphs?: GlyphMetrics[];
  underExtent?: number;
  /** 下側のルビの長さ (下側のルビがあるときだけ) */
  underAdvance?: number;
  /**
   * 同じ側に重ねる 2 段目のルビ (LRuby.rubySameSide): 1 段目の外 (親文字から遠い側) に置く字。outerUnder なら下側 (後ろの側) の外。
   * その厚さは、rubyExtent (上側) か underExtent (下側) に含める
   */
  outerGlyphs?: GlyphMetrics[];
  outerAdvance?: number;
  outerUnder?: boolean;
  /**
   * 横書きの ruby-position: inter-character (LRuby.rubyInterCharacter): 注釈 (rubyGlyphs) を、親文字の右に縦に並べる。
   * advance は親文字と注釈の列の長さの和。rubyExtent は 0 (行の上に張り出さない)
   */
  interCharacter?: boolean;
  /**
   * 上側と下側のルビの厚さの合計。これがあるとき、下側のルビも行の高さに数えず (親文字の下の張り出しに入れない)、
   * 行間がこの厚さより小さいときだけ、足りない分を行の上に足す (CSS Ruby 1 §3.6。ruby-position: under のルビ)
   */
  roomExtent?: number;
}

export interface TateChuYokoMetrics {
  /** 横組みの自然な幅の合計 */
  naturalWidth: number;
  scale: number;
  /** 占有する全角枠数 (常に 1) */
  frames: number;
  /** minScale 以上の圧縮で 1 文字枠に収まるか */
  fits: boolean;
  /** 縦書き行内での送り長さ = 1em */
  advance: number;
  /** 厚み (em) */
  cross: number;
  /** 字ごとの幅と、その字を測った書体 (先頭の字の書体 font に無い字は代替の書体で測る。描くときも同じ書体を使う) */
  chars: { ch: string; width: number; font: LoadedFont }[];
  /** 先頭の字の書体 (基線の位置の基準) */
  font: LoadedFont;
}

const REF_SIZE = 1000;

/**
 * 字形の送り (フォントの単位) を hmtx から読む。fontkit は字形の外形 (glyf) を読めないと、送りも layout も例外になる
 * (Arimo の最後の字形 U+00A0 など) ので、そのときに使う
 */
function hmtxAdvance(fk: LoadedFont['fk'], text: string): number {
  const f = fk as unknown as { glyphForCodePoint(cp: number): { id: number }; hmtx?: { metrics: { length: number; get(i: number): { advance: number } | undefined } } };
  const m = f.hmtx?.metrics;
  if (!m) return 0;
  return [...text].reduce((a, c) => a + (m.get(Math.min(f.glyphForCodePoint(c.codePointAt(0)!).id, m.length - 1))?.advance ?? 0), 0);
}

/**
 * 字形を水平に拡縮する比 (font-stretch)。幅の軸 (wdth) を持つ可変フォントは、軸の値で幅を変えるので、拡縮しない (CSS Fonts 4 §2.3:
 * 可変フォントでは wdth の軸で幅を変える。書体の範囲の外の幅は、最も近い値になる)。
 * 幅を持つ書体 (幅の狭い・広い書体のファイル。LoadedFont.width) も、font-stretch の指定で選ばれた書体そのものの幅で組むので、拡縮しない
 * (§2.3・§5.2: font-stretch は、ファミリーの中の幅の違う書体を選ぶ)
 */
function stretchOf(font: LoadedFont, style: Pick<RunStyle, 'stretch'>, ah = false): number {
  const master = font.instanceOf?.master ?? font;
  if (master.variable?.info.axes.some((a) => a.tag === 'wdth')) return 1;
  // アンテナハウス互換 (FontManager.widthMatchAh): font-stretch で幅を選んだときは、幅を持つ書体も、求める幅との比で拡縮する
  // (Arial Narrow (75%) で ultra-condensed (50%) なら 50/75)。幅の狭いファミリーを名前で選んだだけ (font-stretch が normal) なら、拡縮しない
  if (master.width !== undefined) return ah && style.stretch !== undefined && style.stretch !== 1 ? style.stretch / (master.width / 100) : 1;
  return style.stretch ?? 1;
}

export class Measurer {
  private ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
  /** 字の送り (em 比) を、書体ごとに字 (と OpenType の機能) で覚える。測り方 (backend) を変えたら消す */
  private cache = new Map<LoadedFont, Map<string, number>>();
  /** kern の結果 (書体ごと、2 字の組ごと) */
  private kernPairs = new Map<LoadedFont, Map<string, number>>();

  constructor(
    private fonts: FontManager,
    private backend: 'canvas' | 'fontkit' = typeof document !== 'undefined' ? 'canvas' : 'fontkit',
  ) {
    if (backend === 'canvas') {
      const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
      ctx.fontKerning = 'none';
      this.ctx = ctx;
    }
  }

  setBackend(b: 'canvas' | 'fontkit') {
    if (b === 'canvas' && !this.ctx) return;
    this.backend = b;
    this.cache.clear();
  }

  /**
   * 字の測りのキャッシュをすべて空にする (TypesetResult.dispose)。キャッシュは書体 (LoadedFont) を鍵に持つので、空にしないと、
   * 組んだ結果を手放しても、文書ごとの書体 (fontkit の表など) が残る
   */
  clear(): void {
    this.cache.clear();
    this.kernPairs.clear();
    this.vertCache.clear();
    this.vertFeatureCache = new WeakMap();
    this.contextSpaces.clear();
    this.extLig = null;
    this.stackCache.clear();
    this.clusterLigCache.clear();
    this.langCache.clear();
    this.contextCache.clear();
  }

  /** 前後の単位の文脈で字形が変わるか (contextMark)・単位をまたぐ合字か (ligatesAcross) の覚え。書体ごと */
  private contextCache = new Map<LoadedFont, Map<string, boolean>>();

  /** 文脈・合字の確かめに渡す機能 (組版の印のうち、言語と語の途中の印は残し、文脈の印は外す) */
  private static shapingFeatures(features: readonly string[] | undefined, vertical: boolean): Record<string, boolean> {
    return { kern: false, liga: false, clig: false, ...(vertical ? { vert: true } : {}), ...featureMap((features ?? []).filter((f) => !f.startsWith(CONTEXT_MARK))) };
  }

  private memoContext(font: LoadedFont, key: string, f: () => boolean): boolean {
    let m = this.contextCache.get(font);
    if (!m) this.contextCache.set(font, (m = new Map()));
    let v = m.get(key);
    if (v === undefined) {
      try {
        v = f();
      } catch {
        v = false;
      }
      if (m.size > 50000) m.clear();
      m.set(key, v);
    }
    return v;
  }

  /**
   * 字の単位 unit を、前の単位 before・後ろの単位 after を文脈にして組むと (書体の文脈の規則が単位の外を見る)、字形か位置が変わるなら、
   * その文脈の印 (fontkitShaping.ts の contextFeature。字の単位の書式の機能に足す) を返す。変わらない・文脈で切り出せないなら undefined
   * (design/cross-boundary-shaping.md の 2.3)
   */
  contextMark(font: LoadedFont, before: string, unit: string, after: string, features: readonly string[] | undefined, vertical = false): string[] | undefined {
    if (!before && !after) return undefined;
    const mark = contextFeature(before, after);
    const key = `c\u0000${mark[0]}\u0000${vertical ? 'v' : 'h'}\u0000${(features ?? []).join(',')}\u0000${unit}`;
    const v = this.memoContext(font, key, () => {
      const base = Measurer.shapingFeatures(features, vertical);
      const a = font.fk.layout(unit, base as never);
      const b = font.fk.layout(unit, { ...base, [mark[0]]: true } as never);
      // 最後の字形の送りの違いは見ない (後ろの単位との詰め (kern・dist)。組版が字の組の詰めとして別に引く)
      const last = a.glyphs.length - 1;
      return a.glyphs.length !== b.glyphs.length || a.glyphs.some((g, k) => g.id !== b.glyphs[k].id || (k < last && a.positions[k].xAdvance !== b.positions[k].xAdvance) || a.positions[k].xOffset !== b.positions[k].xOffset || a.positions[k].yOffset !== b.positions[k].yOffset);
    });
    return v ? mark : undefined;
  }

  /**
   * 隣り合う 2 つの字の単位 a・b を続けて組むと、字形が、別々に組んだ数より減るか (単位をまたぐ合字。タイ文字の ฤๅ (標準の合字 liga) など)。
   * 減るなら、組版は 2 つを 1 つの単位にする (design/cross-boundary-shaping.md の 2.3)
   */
  ligatesAcross(font: LoadedFont, a: string, b: string, features: readonly string[] | undefined, ligatures: readonly string[] = []): boolean {
    return this.memoContext(font, `l\u0000${(features ?? []).join(',')}\u0000${ligatures.join(',')}\u0000${a}\u0001${b}`, () => {
      // ligatures: 有効な合字の機能 (liga など。標準の合字が有効なら clig も)
      const f = { ...Measurer.shapingFeatures(features, false), ...featureMap(ligatures) };
      const n = (t: string) => font.fk.layout(t, f as never).glyphs.length;
      return n(a + b) < n(a) + n(b);
    });
  }

  /** 字の単位ごとの、言語系で字形が変わるか (languageMark) の覚え。書体ごと */
  private langCache = new Map<LoadedFont, Map<string, boolean>>();

  /**
   * 字の単位 unit (書体 font で、機能 features で組む) を、言語系の候補 tags (languageTag.ts の openTypeLanguages) で組むと、字形か位置が変わるなら、
   * その言語の印 (fontkitShaping.ts の languageFeature。字の単位の書式の機能に足す) を返す。変わらなければ undefined。
   * CSS Fonts 4 §6.2: 内容の言語が分かれば、その言語から OpenType の言語系を決めて、字形を選び・置くのに使う (地域別の字形 locl・言語ごとの
   * 字の組の詰めなど)。言語で字形の変わらない字には印を付けない (組んだ結果のエリアツリーは、これまでと同じ)。
   * script (OpenType の用字のタグ。hani・kana・latn など) は、共通の字 (Unicode の Script が Common・Inherited の字。引用符・ダッシュなど) に
   * 当てる、前後の字の用字 (inlineFlatten.ts の contextScript)。書体の言語系は用字ごとに選ぶので、共通の字は前後の字の用字で引く
   * (HarfBuzz の用字の区切り (UAX #24) と同じ)。vertical は縦書き用の字形 (vert) と一緒に組むか
   */
  languageMark(font: LoadedFont, unit: string, features: readonly string[] | undefined, tags: readonly string[], script: string | undefined, vertical = false): string[] | undefined {
    // 書体に字の言語の言語系が無いとき (と、言語の無い文) も、共通の字には前後の字の用字を当てる (HarfBuzz・Chromium の用字の区切り。UAX #24)
    const tag = fontLanguageTag(font, tags) ?? '';
    if (!tag && !script) return undefined;
    const mark = languageFeature(script ? `${tag}:${script}` : tag);
    let m = this.langCache.get(font);
    if (!m) this.langCache.set(font, (m = new Map()));
    const key = `${mark[0]}\u0000${vertical ? 'v' : 'h'}\u0000${(features ?? []).join(',')}\u0000${unit}`;
    let v = m.get(key);
    if (v === undefined) {
      v = false;
      try {
        const base = { kern: false, liga: false, clig: false, ...(vertical ? { vert: true } : {}), ...featureMap((features ?? []).filter((f) => !f.startsWith(LANGUAGE_MARK))) };
        const text = this.clusterText(unit, font);
        const a = font.fk.layout(text, base as never);
        const b = font.fk.layout(text, { ...base, [mark[0]]: true } as never);
        v = a.glyphs.length !== b.glyphs.length || a.glyphs.some((g, k) => g.id !== b.glyphs[k].id || a.positions[k].xAdvance !== b.positions[k].xAdvance || a.positions[k].xOffset !== b.positions[k].xOffset || a.positions[k].yOffset !== b.positions[k].yOffset);
      } catch {
        v = false;
      }
      if (m.size > 50000) m.clear();
      m.set(key, v);
    }
    return v ? mark : undefined;
  }

  /** 測った幅が変わりうる状態 (測り方と書体の登録)。行分けの結果を覚えたものが古くなったかを見る */
  version(): string {
    return `${this.backend}:${this.fonts.generation}`;
  }

  /** 字の書体を引く名前: 欧文の書体で組む語の字 (latinWord) は、その印の付いた名前 */
  private familyOf(style: Pick<RunStyle, 'fontFamily' | 'latinWord'>): string | undefined {
    return style.latinWord ? this.fonts.latinWordFamily(style.fontFamily) : style.fontFamily;
  }

  font(style: Pick<RunStyle, 'fontFamily' | 'fontWeight'>): LoadedFont {
    return this.fonts.get(style.fontFamily, style.fontWeight ?? 400);
  }

  /** 横組みの水平 advance (1 文字単位) を em 比で返す */
  private emAdvance(font: LoadedFont, ch: string, features?: string[]): number {
    let byFont = this.cache.get(font);
    if (!byFont) this.cache.set(font, (byFont = new Map()));
    const k = features?.length ? ch + '\u0000' + features.join(',') : ch;
    const hit = byFont.get(k);
    if (hit !== undefined) return hit;
    let w: number;
    try {
      w = this.measureEm(font, ch, features);
    } catch {
      w = hmtxAdvance(font.fk, ch) / font.unitsPerEm;
    }
    byFont.set(k, w);
    return w;
  }

  private vertCache = new Map<LoadedFont, Map<string, boolean>>();
  /** 書体の縦書き用の字形 (OpenType の vert) が、この字を別の字形に替えるか */
  private hasVert(font: LoadedFont, ch: string): boolean {
    let m = this.vertCache.get(font);
    if (!m) this.vertCache.set(font, (m = new Map()));
    const hit = m.get(ch);
    if (hit !== undefined) return hit;
    let v = false;
    try {
      const plain = font.fk.layout(ch, { kern: false, liga: false, clig: false } as never).glyphs;
      const vert = font.fk.layout(ch, { kern: false, liga: false, clig: false, vert: true } as never).glyphs;
      v = plain.length === 1 && vert.length === 1 && plain[0].id !== vert[0].id && vert[0].id !== 0;
    } catch {
      v = false;
    }
    m.set(ch, v);
    return v;
  }

  private vertFeatureCache = new WeakMap<LoadedFont, boolean>();
  /** 書体が縦書き用の字形の機能 (OpenType の vert) を持つか (どの字を替えるかによらない) */
  private hasVertFeature(font: LoadedFont): boolean {
    let v = this.vertFeatureCache.get(font);
    if (v === undefined) {
      try {
        v = ((font.fk as unknown as { availableFeatures?: string[] }).availableFeatures ?? []).includes('vert');
      } catch {
        v = false;
      }
      this.vertFeatureCache.set(font, v);
    }
    return v;
  }

  private measureEm(font: LoadedFont, ch: string, features?: string[]): number {
    let w: number;
    if (features?.length) {
      // 機能を当てた字形の送り (Canvas では機能を指定できないので、どちらも fontkit で測る)
      // 送りは、機能で調整した後の値 (palt などの位置の機能も効く)
      const run = font.fk.layout(ch, { kern: false, liga: false, clig: false, ...featureMap(features) } as never);
      w = run.positions.reduce((a, p) => a + p.xAdvance, 0) / font.unitsPerEm;
    } else if (this.backend === 'canvas' && this.ctx && !font.instanceOf) {
      // 可変フォントの実体は、いつも fontkit で測る (ブラウザへの登録は後で終わるので、測り方を途中で変えない)
      this.ctx.font = this.fonts.cssFont(font, REF_SIZE);
      w = this.ctx.measureText(ch).width / REF_SIZE;
    } else {
      const run = font.fk.layout(ch, { kern: false, liga: false, clig: false } as never);
      // 複数の字の単位 (つながる字の並びなど) は、書体の GPOS で調整した送りの合計 (記号の送り・字の間の調整を含む)
      w = ([...ch].length > 1 ? run.positions.reduce((a, p) => a + p.xAdvance, 0) : run.glyphs.reduce((a, g) => a + g.advanceWidth, 0)) / font.unitsPerEm;
    }
    return w;
  }

  /**
   * ペアカーニング (em 比)。a の後ろに b が続くとき、a の送りに足す量 (詰めるなら負)。
   * フォントの kern / GPOS を fontkit で引く。a・b が別のフォントで描かれるときは 0。
   * features (smcp・onum など、字形を差し替える機能) は、差し替えた後の字形の組で引く (GSUB の後に GPOS を当てる。OpenType の処理の順)
   */
  kern(a: string, b: string, style: Pick<RunStyle, 'fontFamily' | 'fontWeight' | 'latinWord'> & { features?: string[]; skipClass0?: boolean }): number {
    const w = style.fontWeight ?? 400;
    const family = this.familyOf(style);
    const fa = this.fonts.getForChar(family, w, a);
    if (fa !== this.fonts.getForChar(family, w, b)) return 0;
    // 書体ごとに、2 字をつないだキーで覚える
    let pairs = this.kernPairs.get(fa);
    if (!pairs) this.kernPairs.set(fa, (pairs = new Map()));
    const feats = style.features ?? [];
    const k = a + '\u0000' + b + (feats.length ? '\u0000' + feats.join(',') : '') + (style.skipClass0 ? '\u0000c0' : '');
    const hit = pairs.get(k);
    if (hit !== undefined) return hit;
    let v = 0;
    try {
      const run = fa.fk.layout(a + b, { kern: true, liga: false, clig: false, ...featureMap(feats) } as never);
      if (run.glyphs.length === 2) v = (run.positions[0].xAdvance - run.glyphs[0].advanceWidth) / fa.unitsPerEm;
      // アンテナハウス互換: 組の表 (PairPos 形式 2) で、最初の字がクラス 0 の組は詰めない
      if (v && style.skipClass0 && run.glyphs.length === 2 && pairClassZero(fa.fk, run.glyphs[0].id, run.glyphs[1].id)) v = 0;
    } catch {
      v = 0;
    }
    pairs.set(k, v);
    return v;
  }

  /**
   * 字の単位 a の後ろに字の単位 b が続くときの、字の組の詰め (em 比。a の送りに足す量)。単位 (基底の字 + 記号、積み重ね、合字) を
   * そのまま書体に渡して引く: 単位の字形が基底の字の字形と違う (チベット文字の積み重ねの合字、インド系の文字の結合子音・前に置く
   * 母音記号など) と、基底の字の組では引けないため (書体の、字の単位の間の詰め・空け。GPOS の kern・dist)。
   * 2 つの単位を続けて組んだ字形が、別々に組んだ字形の並びと同じとき、送りの合計の差を詰めとする (並びで字形が変わるときは、
   * 基底の字の組 lastBase・b の最初の字で引く)。featuresA・featuresB は、それぞれの単位を組む機能
   */
  kernUnits(a: string, b: string, lastBase: string, style: Pick<RunStyle, 'fontFamily' | 'fontWeight'> & { featuresA?: string[]; featuresB?: string[]; features?: string[] }): number {
    const w = style.fontWeight ?? 400;
    const fa = this.fonts.getForCluster(style.fontFamily, w, a) ?? this.fonts.getForChar(style.fontFamily, w, String.fromCodePoint(a.codePointAt(0)!));
    const b0 = String.fromCodePoint(b.codePointAt(0)!);
    if (fa !== (this.fonts.getForCluster(style.fontFamily, w, b) ?? this.fonts.getForChar(style.fontFamily, w, b0))) return 0;
    let pairs = this.kernPairs.get(fa);
    if (!pairs) this.kernPairs.set(fa, (pairs = new Map()));
    // 前後の単位の文脈の印は外す (2 つの単位を続けて組むので、組そのものが文脈になる)
    const noCtx = (f: string[] | undefined) => (f?.some((x) => x.startsWith(CONTEXT_MARK)) ? f.filter((x) => !x.startsWith(CONTEXT_MARK)) : (f ?? []));
    const fA = noCtx(style.featuresA);
    const fB = noCtx(style.featuresB);
    const k = `\u0001${a}\u0000${b}\u0000${fA.join(',')}\u0000${fB.join(',')}`;
    const hit = pairs.get(k);
    if (hit !== undefined) return hit;
    let v: number | undefined;
    try {
      // 語の途中の印 (ベンガル文字。fontkitShaping.ts の NOT_WORD_INITIAL) のある組は、3 つとも語頭の形 (init) を当てずに比べる:
      // つないで組むと b は語頭でなくなり、a だけが語頭の形だと、別々に組んだ字形と食い違うため
      const noInit = fA.includes(NOT_WORD_INITIAL) || fB.includes(NOT_WORD_INITIAL);
      const on = (fs: string[]) => ({ liga: false, clig: false, ...featureMap(fs.filter((f) => f !== NOT_WORD_INITIAL)), ...(noInit ? { init: false } : {}), kern: true });
      const run = fa.fk.layout(this.clusterText(a, fa) + this.clusterText(b, fa), on([...fA, ...fB]) as never);
      const ra = fa.fk.layout(this.clusterText(a, fa), on(fA) as never);
      const rb = fa.fk.layout(this.clusterText(b, fa), on(fB) as never);
      const ids = (r: { glyphs: Array<{ id: number }> }) => r.glyphs.map((g) => g.id).join(',');
      const adv = (r: { positions: Array<{ xAdvance: number }> }) => r.positions.reduce((s, p) => s + p.xAdvance, 0);
      if (ids(run) === [ids(ra), ids(rb)].filter(Boolean).join(',')) v = (adv(run) - adv(ra) - adv(rb)) / fa.unitsPerEm;
    } catch {
      v = undefined;
    }
    v ??= this.kern(lastBase, b0, { fontFamily: style.fontFamily, fontWeight: style.fontWeight, features: style.features });
    if (pairs.size > 50000) pairs.clear();
    pairs.set(k, v);
    return v;
  }

  private contextSpaces = new Map<LoadedFont, Map<string, number>>();
  /**
   * 字 prev と字 next の間の空白 (U+0020) の送りが、書体の文脈の置き換え (OpenType の calt など) で変わる量 (em 比。変わらなければ 0)。
   * ハングルの書体 (Noto Sans KR など) は、ハングルとハングルの間の空白を、幅の広い空白の字形に置き換える (calt)。字ごとに測ると
   * この置き換えが当たらず、語間が書体の決めた幅より狭くなる。文脈の置き換えは既定で有効 (CSS Fonts 4 §6.4 の font-variant-ligatures:
   * normal は contextual を含む)。3 字が同じ書体で描かれるときだけ。字の組の詰め (kern) は含めない (kern で別に足す)
   */
  contextSpaceDelta(prev: string, next: string, style: Pick<RunStyle, 'fontFamily' | 'fontWeight'>): number {
    const w = style.fontWeight ?? 400;
    const font = this.fonts.getForChar(style.fontFamily, w, ' ');
    if (font !== this.fonts.getForChar(style.fontFamily, w, prev) || font !== this.fonts.getForChar(style.fontFamily, w, next)) return 0;
    let m = this.contextSpaces.get(font);
    if (!m) this.contextSpaces.set(font, (m = new Map()));
    const k = prev + next;
    let v = m.get(k);
    if (v === undefined) {
      v = 0;
      try {
        const off = { kern: false, liga: false, clig: false };
        const run = font.fk.layout(`${prev} ${next}`, { ...off } as never);
        const alone = font.fk.layout(' ', { ...off } as never);
        // 字形が 3 つ (字・空白・字) のまま、空白の字形が替わったときだけ
        if (run.glyphs.length === 3 && alone.glyphs.length === 1 && run.glyphs[1].id !== alone.glyphs[0].id) v = (run.positions[1].xAdvance - alone.positions[0].xAdvance) / font.unitsPerEm;
      } catch {
        v = 0;
      }
      if (m.size > 20000) m.clear();
      m.set(k, v);
    }
    return v;
  }
  /** hasExtendedLigatures の結果 (機能の組ごと)。書体の登録が変わったら (FontManager.generation) 作り直す */
  private extLig: { generation: number; byKey: Map<string, boolean> } | null = null;
  /**
   * 読み込んだ書体のどれかが、機能 features (liga・dlig など) で、欧文の字の 2〜4 字に収まらない合字 (語をアイコンにする書体の
   * 長い名前、数字・記号を含む並びなど。ligature.ts の LigatureTable.extended) を持つか。
   * 持つ書体が 1 つも無い文書では、合字の候補を従来どおり欧文の字の並びに限る (字ごとに書体を引かない)
   */
  hasExtendedLigatures(features: readonly string[], key = features.join(',')): boolean {
    if (!this.extLig || this.extLig.generation !== this.fonts.generation) this.extLig = { generation: this.fonts.generation, byKey: new Map() };
    let v = this.extLig.byKey.get(key);
    if (v === undefined) {
      v = this.fonts.all().some((f) => ligatureTable(f, features)?.extended);
      this.extLig.byKey.set(key, v);
    }
    return v;
  }

  /**
   * 1 文字のメトリクス。
   *  horizontal-tb: advance = 水平幅,           cross = em
   *  vertical-rl  : advance = 字の「高さ」(正立全角=em / 横倒し=水平幅), cross = 字の「幅」(= em 枠)
   */
  glyph(ch: string, style: RunStyle, wm: WritingMode): GlyphMetrics {
    const font = this.fonts.getForChar(this.familyOf(style), style.fontWeight ?? 400, ch);
    const fs = this.glyphSize(style, font);
    const em = style.fontSize;
    // 書体が持たない特殊な空白 (U+2000〜U+200A・U+202F・U+205F): 決まった幅の、普通の空白の字形
    const special = SPECIAL_SPACE_EM[ch];
    if (special !== undefined && !this.fonts.hasGlyph(font, ch)) {
      const sp = this.fonts.getForChar(style.fontFamily, style.fontWeight ?? 400, ' ');
      const w = (typeof special === 'string' ? this.emAdvance(sp, special) : special) * fs;
      return { ch, font: sp, fontSize: fs, advance: w, cross: em, naturalWidth: w, draw: ' ' };
    }
    const natural = this.emAdvance(font, ch, wm === 'horizontal-tb' ? style.features : undefined) * fs;
    if (wm === 'horizontal-tb') {
      const k = stretchOf(font, style, this.fonts.widthMatchAh);
      if (k !== 1) return { ch, font, fontSize: fs, advance: natural * k, cross: em, naturalWidth: natural * k, scaleX: k };
      return { ch, font, fontSize: fs, advance: natural, cross: em, naturalWidth: natural };
    }
    let t = verticalTreatment(ch, (c) => this.fonts.hasGlyph(font, c), style.orientation, (c) => this.hasVert(font, c), this.hasVertFeature(font));
    // 縦書きでも、字形を差し替える機能 (font-feature-settings・font-variant-*。CSS Fonts 4 §6・§7) を当てる。正立の字は縦書き用の字形 (vert) と
    // 一緒に、横倒しの字は横書きと同じに。字の位置を動かす機能 (kern・palt など。行の向きの調整) は、縦書きの字には当てない (verticalFeatures)
    const vf = verticalFeatures(style.features).filter((f) => shapingMark(f) || featuresOfFont(font).has(f));
    if (vf.length) {
      if (t.mode === 'rotate') return { ch, font, fontSize: fs, advance: this.emAdvance(font, ch, vf) * fs, cross: em, naturalWidth: this.emAdvance(font, ch, vf) * fs, vertical: { ...t, features: vf } };
      t = { ...t, features: [...(t.features ?? []), ...vf.filter((f) => !t.features?.includes(f))] };
    }
    // 横倒し字は 90° 回すので進行方向の長さは元の水平幅。正立の字は 1em 送り (text-orientation: upright の欧字・書体の縦書き用の字形も)。
    // 言語の印・文脈の印だけの機能は、字形を差し替える機能に数えない
    const advance = t.mode === 'rotate' ? natural : isFullWidth(ch) || style.orientation === 'upright' || t.features?.some((f) => !shapingMark(f)) ? fs : natural;
    const nat = t.features ? this.emAdvance(font, ch, t.features) * fs : t.glyph === ch ? natural : this.emAdvance(font, t.glyph) * fs;
    return { ch, font, fontSize: fs, advance, cross: em, naturalWidth: nat, vertical: t };
  }

  /**
   * 字形の大きさの刻み (1pt あたりの数。0 なら刻まない)。WeasyPrint の組み方 (LDocument.glyphSizePango) では 1024 × 4/3: WeasyPrint 70.0 の
   * text/line_break.py は、Pango に渡す字の大きさを int(font_size * Pango.SCALE) (font_size は px、Pango.SCALE は 1024) で切り捨てるので、
   * 字の送りと字形は、その大きさで決まる (行の長さは、指定の大きさで測るより 1/1024 px の端数の比だけ短い)。組版の初めに、文書ごとに入れる
   */
  glyphSizeQuantum = 0;

  /** 字形の大きさ (font-size-adjust を当て、glyphSizeQuantum で刻んだもの) */
  private glyphSize(style: RunStyle, font: LoadedFont): number {
    const s = style.sizeAdjust ? this.adjustedSize(style, font) : style.fontSize;
    const q = this.glyphSizeQuantum;
    return q > 0 ? Math.floor(s * q + 1e-6) / q : s;
  }

  /** 書体ごとの、font-size-adjust の比の値 (字の大きさ 1 あたり)。書体 → 比の種類 → 値 */
  private adjustMetrics = new WeakMap<LoadedFont, Map<string, number | undefined>>();

  /**
   * font-size-adjust (CSS Fonts 5 §3.4) で使う大きさ: u = (m / m′) × s。s は要素の字の大きさ、m は指定の値 (from-font は、要素の最初に使える書体の値)、
   * m′ は、その字を組む書体の値。比の種類は ex-height (OS/2 の sxHeight、無ければ x の高さ)・cap-height (sCapHeight、無ければ H の高さ)・
   * ch-width (0 の送り)・ic-width (水 U+6C34 の送り)・ic-height (水の縦の送り、無ければ 1em)。値を決められない書体は、そのままの大きさ
   */
  adjustedSize(style: RunStyle, font: LoadedFont): number {
    const a = style.sizeAdjust;
    const s = style.fontSize;
    if (!a) return s;
    const m1 = this.fontMetric(font, a.metric);
    let m = a.value;
    if (m === 'from-font') m = this.fontMetric(this.fonts.getForChar(this.familyOf(style), style.fontWeight ?? 400, ' '), a.metric) ?? 0;
    if (!m1 || !(m > 0)) return s;
    return (m / m1) * s;
  }

  /** 書体の font-size-adjust の比の値 (字の大きさ 1 あたり。決められなければ undefined) */
  private fontMetric(font: LoadedFont, metric: import('./types').FontSizeAdjust['metric']): number | undefined {
    let byFont = this.adjustMetrics.get(font);
    if (!byFont) this.adjustMetrics.set(font, (byFont = new Map()));
    if (byFont.has(metric)) return byFont.get(metric);
    let v: number | undefined;
    try {
      const fk = font.fk as unknown as { 'OS/2'?: { xHeight?: number; capHeight?: number }; xHeight?: number; capHeight?: number; glyphForCodePoint(c: number): { id: number; bbox?: { maxY: number }; advanceWidth: number; advanceHeight?: number } ; hasGlyphForCodePoint(c: number): boolean };
      const upm = font.unitsPerEm;
      const glyphOf = (c: number) => (fk.hasGlyphForCodePoint(c) ? fk.glyphForCodePoint(c) : undefined);
      if (metric === 'ex-height') v = (fk['OS/2']?.xHeight || fk.xHeight || glyphOf(0x78)?.bbox?.maxY || 0) / upm;
      else if (metric === 'cap-height') v = (fk['OS/2']?.capHeight || fk.capHeight || glyphOf(0x48)?.bbox?.maxY || 0) / upm;
      else if (metric === 'ch-width') v = (glyphOf(0x30)?.advanceWidth ?? 0) / upm;
      else if (metric === 'ic-width') v = (glyphOf(0x6c34)?.advanceWidth ?? 0) / upm;
      else {
        const g = glyphOf(0x6c34);
        v = g ? (g.advanceHeight || upm) / upm : undefined;
      }
    } catch {
      v = undefined;
    }
    if (!(v && v > 0)) v = undefined;
    byFont.set(metric, v);
    return v;
  }

  /**
   * 字の並び text を、前後に字 (ゼロ幅接合子など) を足した並び draw として組んだ字 (横書き)。書体は text で選び (draw の先頭の
   * ゼロ幅接合子で書体を選ばない)、送りは draw をその書体で組んだ幅。つながる字の語を分けた断片 (inlineFlatten.ts の joinedPieces) に使う
   */
  contextGlyph(text: string, draw: string, style: RunStyle, wm: WritingMode): GlyphMetrics {
    const g = this.glyph(text, style, wm);
    if (draw === text) return { ...g, draw };
    const k = g.scaleX ?? 1;
    const w = this.emAdvance(g.font, draw, wm === 'horizontal-tb' ? style.features : undefined) * g.fontSize * k;
    return { ...g, advance: w, naturalWidth: w, draw };
  }

  /**
   * 基底の字と異体字セレクタの並び (variationUnits の単位) のメトリクス。書体・送り・縦書きの扱いは基底の字で決め、
   * 描く文字列だけを並びにする (描く側が、並びから異体字の字形を選べるように。横書きは draw、縦書きは vertical.glyph)。
   * 横書きの送りは並びで測る (字形が替わって幅が変わる書体のため)
   */
  variationGlyph(unit: string, style: RunStyle, wm: WritingMode): GlyphMetrics {
    const base = String.fromCodePoint(unit.codePointAt(0)!);
    const g = this.glyph(base, style, wm);
    // 表示の指定 (U+FE0F = 絵文字の表示、U+FE0E = 文字の表示。UTS #51): 指定に合う書体 (色つきの書体・色つきでない書体。
    // FontManager.getForCluster) が、基底の字の書体と別にあれば、並びをその書体でまとめて組む
    if (/[\uFE0E\uFE0F]/.test(unit)) {
      const suited = this.fonts.getForCluster(this.familyOf(style), style.fontWeight ?? 400, unit);
      if (suited && suited !== g.font) return this.clusterGlyph(unit, style, wm);
    }
    if (wm === 'horizontal-tb') {
      const seq = this.glyph(unit, style, wm);
      return { ...g, advance: seq.advance, naturalWidth: seq.naturalWidth, draw: g.draw ?? unit };
    }
    // 縦書き用の字 (VERTICAL_FORMS の字) に替えたときは、その字のまま (異体字セレクタは付けない)
    if (g.vertical) g.vertical = { ...g.vertical, glyph: g.vertical.glyph === base ? unit : g.vertical.glyph };
    return g;
  }

  /**
   * 字の単位の並びを、組版の字の単位 (書記素クラスタ。UAX #29 の拡張書記素クラスタ。grapheme.ts の clusterUnits) にまとめ、
   * 単位ごとに組み方 (kinds) を決める。2 字以上の単位が 1 つも無ければ null (受け取った並びを、字ごとにそのまま使う)。
   * 2 字以上のクラスタの書体は、CSS Fonts 4 §5.3 (Cluster matching) の順で決める:
   *  - 基底の字と異体字セレクタだけの並び: UNIT_PLAIN のまま (variationGlyph で測る。これまでと同じ)
   *  - 並びの字をすべて持つ書体がある (FontManager.getForCluster): UNIT_CLUSTER (clusterGlyph で、その書体でまとめて測る)
   *  - 無いが、並びが 1 字に合成でき (NFC。e + U+0301 → é)、その字を持つ書体がある: 合成した 1 字に置き換える (UNIT_PLAIN)
   *  - どれでもない: 基底の字の書体が持つ最も長い先頭の並びを 1 つの単位にし、残りの字は 1 字ずつ (UNIT_CONT。字ごとに書体を選ぶ。
   *    これまでと同じ字形になる。前の字との間では、改行せず、字間も空けない)
   * 縦書き (wm) の正立の字のクラスタで、書体が並びを 1 字分の字形にまとめないもの (送りのある字形が 2 つ以上残る: 書体に合字の無い
   * 絵文字の ZWJ の並び、合成されないハングルの字母など) は、1 字分の枠に横に並べると行からはみ出すので、字ごとに分けて縦に並べる (UNIT_CONT)。
   * spaced は、字間 (letter-spacing) が 0 でないか (clusterUnits)
   */
  resolveClusters(units: string | string[], style: Pick<RunStyle, 'fontFamily' | 'fontWeight' | 'orientation'>, wm: WritingMode = 'horizontal-tb', spaced = false): { units: string[]; kinds: Uint8Array } | null {
    const mergedAt: boolean[] = [];
    const cl = clusterUnits(units, mergedAt, spaced);
    if (!cl) return null;
    const weight = style.fontWeight ?? 400;
    const out: string[] = [];
    const kinds: number[] = [];
    for (let i = 0; i < cl.length; i++) {
      const u = cl[i];
      // 1 字、前の段階の単位 (合字・つながる字の並び。clusterUnits は中を見ない)、異体字の並び
      if (!mergedAt[i] || isVariationSequence(u)) {
        out.push(u);
        kinds.push(UNIT_PLAIN);
        continue;
      }
      // ラテン・ギリシャ・キリル文字の分解形 (NFD。ベトナム語の e + U+0323 + U+0302、多調のギリシャ語など): 合成済みの字 (NFC) を
      // 書体が持てば、その字で組む。正準等価な並びは同じ見た目にする (Unicode の適合性 C6・Unicode 標準 §5.13)。CSS Fonts 4 §5.3 の
      // クラスタの照合も、並びが 1 字に正準等価でその字を書体が持てば、その字形を使うと定める。書体の位置合わせ (GPOS の mark) に
      // 頼ると、欧文の結合文字の位置を持たない書体 (Tinos の標準の太さなど) で、記号が基底の字からずれる
      if (COMPOSABLE_BASE.test(u)) {
        const nfc = u.normalize('NFC');
        if (nfc !== u) {
          if (nfc.length === (nfc.codePointAt(0)! > 0xffff ? 2 : 1)) {
            if (this.fonts.hasGlyph(this.fonts.getForChar(style.fontFamily, weight, nfc), nfc)) {
              out.push(nfc);
              kinds.push(UNIT_PLAIN);
              continue;
            }
          } else if (this.fonts.getForCluster(style.fontFamily, weight, nfc)) {
            // 一部だけ合成できる並び (合成済みの字 + 残りの結合文字): 合成した並びを、書体でまとめて組む
            out.push(nfc);
            kinds.push(UNIT_CLUSTER);
            continue;
          }
        }
      }
      const whole = this.fonts.getForCluster(style.fontFamily, weight, u);
      if (whole && wm !== 'horizontal-tb' && this.stacksWhenUpright(whole, u, style.orientation)) {
        const chars = [...u];
        out.push(chars[0]);
        kinds.push(UNIT_PLAIN);
        for (const c of chars.slice(1)) {
          out.push(c);
          kinds.push(UNIT_CONT);
        }
        continue;
      }
      if (whole) {
        out.push(u);
        kinds.push(UNIT_CLUSTER);
        continue;
      }
      const nfc = u.normalize('NFC');
      if (nfc !== u && nfc.length === (nfc.codePointAt(0)! > 0xffff ? 2 : 1) && this.fonts.hasGlyph(this.fonts.getForChar(style.fontFamily, weight, nfc), nfc)) {
        out.push(nfc);
        kinds.push(UNIT_PLAIN);
        continue;
      }
      // 基底の字の書体が持つ、最も長い先頭の並び (2 字以上なら 1 つの単位)。残りは 1 字ずつ
      const chars = [...u];
      // 探す並びの長さは MAX_CLUSTER_SEARCH 字まで (それより後ろの字は 1 字ずつ)。並びを 1 字ずつ縮めて書体に尋ねると、クラスタの字の数の
      // 2 乗の手間になり、ZWJ でつないだ絵文字 1 万組 (U+1F468 U+200D の繰り返し。70KB) の 1 つのクラスタで 24 秒かかった
      let n = Math.min(chars.length - 1, MAX_CLUSTER_SEARCH);
      while (n > 1 && this.fonts.getForCluster(style.fontFamily, weight, chars.slice(0, n).join('')) !== this.fonts.getForChar(style.fontFamily, weight, chars[0])) n--;
      const head = chars.slice(0, n).join('');
      out.push(head);
      kinds.push(n > 1 && !isVariationSequence(head) ? UNIT_CLUSTER : UNIT_PLAIN);
      for (const c of chars.slice(n)) {
        out.push(c);
        kinds.push(UNIT_CONT);
      }
    }
    return { units: out, kinds: Uint8Array.from(kinds) };
  }

  /**
   * 書体に渡すクラスタの文字列。書体が字形を持たない「描かない字」(ZWJ・ZWNJ・タグなど。Default_Ignorable_Code_Point) は、書体に渡さない:
   * 字形が無いので書体の置き換えの規則にも現れず、渡すと「字形の無い字」(.notdef) になる (fontkit は .notdef を最初に作ったときの字で
   * 覚えるので、隠れるか豆腐になるかが、それまでに組んだ字で変わってしまう)。異体字セレクタは、cmap が基底の字と組で引くので渡す
   */
  private clusterText(unit: string, font: LoadedFont): string {
    if (!HAS_IGNORABLE.test(unit)) return unit;
    return [...unit].filter((c, k) => k === 0 || VARIATION_SELECTOR.test(c) || !IGNORABLE.test(c) || this.fonts.hasGlyph(font, c)).join('');
  }

  private stackCache = new Map<LoadedFont, Map<string, boolean>>();
  /** 縦書きで正立する字のクラスタを書体 font で組むと、送りのある字形が 2 つ以上になるか (1 字分の枠に収まらない) */
  private stacksWhenUpright(font: LoadedFont, unit: string, orientation: RunStyle['orientation']): boolean {
    const base = String.fromCodePoint(unit.codePointAt(0)!);
    if (verticalTreatment(base, (c) => this.fonts.hasGlyph(font, c), orientation, (c) => this.hasVert(font, c), this.hasVertFeature(font)).mode !== 'upright') return false;
    let m = this.stackCache.get(font);
    if (!m) this.stackCache.set(font, (m = new Map()));
    let v = m.get(unit);
    if (v === undefined) {
      try {
        v = font.fk.layout(this.clusterText(unit, font), { kern: false, liga: false, clig: false } as never).positions.filter((p) => p.xAdvance > 0).length > 1;
      } catch {
        v = false;
      }
      if (m.size > 20000) m.clear();
      m.set(unit, v);
    }
    return v;
  }

  /**
   * 2 字以上のクラスタ (resolveClusters の UNIT_CLUSTER) のメトリクス。並びを 1 つの書体 (FontManager.getForCluster) にまとめて渡し、
   * 書体の字形の置き換え (GSUB: 合成・絵文字の並びの字形) と位置合わせ (GPOS: 結合文字を基底の字に載せる) を通した送りの合計を測る。
   * 描く文字列は並び全体 (横書きは draw、縦書きは vertical.glyph)。描く側も同じ書体で並びを組む (areaResources.ts の glyphIds・glyphPositions)。
   * 字の種類で決まること (縦書きの向き・縦書き用の字形・全角の送り) は、基底の字 (並びの最初の字) で決める
   */
  clusterGlyph(unit0: string, style: RunStyle, wm: WritingMode): GlyphMetrics {
    const base = String.fromCodePoint(unit0.codePointAt(0)!);
    const weight = style.fontWeight ?? 400;
    const font = this.fonts.getForCluster(this.familyOf(style), weight, unit0) ?? this.fonts.getForChar(this.familyOf(style), weight, base);
    const unit = this.clusterText(unit0, font);
    const fs = this.glyphSize(style, font);
    const natural = this.emAdvance(font, unit, wm === 'horizontal-tb' ? style.features : undefined) * fs;
    if (wm === 'horizontal-tb') {
      const k = stretchOf(font, style, this.fonts.widthMatchAh);
      if (k !== 1) return { ch: base, font, fontSize: fs, advance: natural * k, cross: fs, naturalWidth: natural * k, scaleX: k, draw: unit };
      return { ch: base, font, fontSize: fs, advance: natural, cross: fs, naturalWidth: natural, draw: unit };
    }
    let t = verticalTreatment(base, (c) => this.fonts.hasGlyph(font, c), style.orientation, (c) => this.hasVert(font, c), this.hasVertFeature(font));
    // 言語の印・文脈の印は、縦書きのクラスタにも付ける (送りの判定には数えない)
    const marks = style.features?.filter(shapingMark);
    const realFeatures = !!t.features?.length;
    if (marks?.length) t = { ...t, features: [...(t.features ?? []), ...marks] };
    // 基底の字を縦書き用の字 (VERTICAL_FORMS の字) に替えたときも、後ろの結合文字は残す
    const text = t.glyph === base ? unit : t.glyph + unit.slice(base.length);
    const advance = t.mode === 'rotate' ? natural : isFullWidth(base) || style.orientation === 'upright' || realFeatures ? fs : natural;
    const nat = t.features ? this.emAdvance(font, text, t.features) * fs : text === unit ? natural : this.emAdvance(font, text) * fs;
    return { ch: base, font, fontSize: fs, advance, cross: fs, naturalWidth: nat, vertical: { ...t, glyph: text } };
  }

  private clusterLigCache = new Map<LoadedFont, Map<string, boolean>>();
  /**
   * 2 字以上のクラスタ unit0 を組む書体の、合字の機能 features (liga・dlig など) が、その並びの字形を変えるか
   * (絵文字の並びの字形を、合成 ccmp でなく合字 liga で作る書体)。書体がその機能を持たなければ、組まずに偽
   */
  clusterLigates(unit0: string, style: RunStyle, features: readonly string[]): boolean {
    const base = String.fromCodePoint(unit0.codePointAt(0)!);
    const weight = style.fontWeight ?? 400;
    const font = this.fonts.getForCluster(this.familyOf(style), weight, unit0) ?? this.fonts.getForChar(this.familyOf(style), weight, base);
    let m = this.clusterLigCache.get(font);
    if (!m) {
      this.clusterLigCache.set(font, (m = new Map()));
      // 書体が持つ機能 (この鍵は字の並びにならない)
      let has = false;
      try {
        has = ((font.fk as unknown as { availableFeatures?: string[] }).availableFeatures ?? []).some((f) => f === 'liga' || f === 'clig' || f === 'dlig' || f === 'hlig');
      } catch {
        has = false;
      }
      m.set('', has);
    }
    if (!m.get('')) return false;
    const key = `${features.join(',')}\u0000${(style.features ?? []).join(',')}\u0000${unit0}`;
    let v = m.get(key);
    if (v === undefined) {
      try {
        const text = this.clusterText(unit0, font);
        const own = featureMap((style.features ?? []));
        const ids = (feats: object) => font.fk.layout(text, feats as never).glyphs.map((g) => g.id).join(',');
        v = ids({ kern: false, liga: false, clig: false, ...own }) !== ids({ kern: false, liga: false, clig: false, ...own, ...featureMap(features) });
      } catch {
        v = false;
      }
      if (m.size > 20000) {
        const has = m.get('')!;
        m.clear();
        m.set('', has);
      }
      m.set(key, v);
    }
    return v;
  }

  /**
   * 横書きの 1 行の文字列の送りの合計 (pt。字間・語間は含めない)。kerning なら、行を組むとき (inlineLayout.ts の adjustJapaneseSpacing と
   * layoutEngine.ts の kern の関数) と同じ字の組に、同じ値 (書体の kern・GPOS を features の後で引いた値 × 字の大きさ) のカーニングを足す。
   * 中身の幅 (max-content・min-content。CSS Sizing 3 §5.1) の見積もりに使う。行を組むときの幅と食い違うと、見積もった幅に字が入りきらない
   * (カーニングで広がる組の字が、overflow-wrap: break-word で割れる)。CSS Fonts 4 §6.3: font-kerning の auto・normal は、組むときも測るときも同じに掛ける
   */
  textAdvance(text: string, style: RunStyle, opts: { kerning?: boolean; features?: string[] } = {}): number {
    const gs = this.glyphs(text, style, 'horizontal-tb');
    let w = 0;
    for (let i = 0; i < gs.length; i++) {
      w += gs[i].advance;
      if (!opts.kerning || i + 1 >= gs.length) continue;
      const a = [...gs[i].ch].pop()!;
      const b = [...gs[i + 1].ch][0];
      if (!kernablePair(a, b)) continue;
      w += this.kern(a, b, { fontFamily: style.fontFamily, fontWeight: style.fontWeight, ...(opts.features?.length ? { features: opts.features } : {}) }) * style.fontSize;
    }
    return w;
  }

  /** 文字列を字の単位ごとに計測 (基底の字と異体字セレクタの並び・書記素クラスタは 1 つ) */
  glyphs(text: string, style: RunStyle, wm: WritingMode, letterSpacing = 0): GlyphMetrics[] {
    const out: GlyphMetrics[] = [];
    // 2 字以上のクラスタを含みうるとき (結合文字・異体字セレクタ・ZWJ などがある) だけ、クラスタにまとめる
    const r = mayCluster(text) ? this.resolveClusters(text, style, wm) : null;
    let i = 0;
    for (const ch of r ? r.units : text) {
      const g = r?.kinds[i++] === UNIT_CLUSTER ? this.clusterGlyph(ch, style, wm) : isVariationSequence(ch) ? this.variationGlyph(ch, style, wm) : this.glyph(ch, style, wm);
      if (letterSpacing) {
        g.advance += letterSpacing;
        g.spacing = letterSpacing;
      }
      out.push(g);
    }
    return out;
  }

  /**
   * ルビ: 親文字とルビ文字の長さを比較して RubyArea 全体の確保長を決める。
   *   advance  = max(baseAdvance, rubyAdvance)
   *   rubyExtent = ルビ文字サイズ (block 方向に張り出す厚さ)
   */
  ruby(baseText: string, rubyText: string, style: RunStyle, wm: WritingMode, rubyScale = 0.5, underText?: string, rubyFeatures?: string[], extra?: { outerText?: string; outerUnder?: boolean; interCharacter?: boolean }): RubyMetrics {
    const rubySize = style.fontSize * rubyScale;
    let rubyStyle: RunStyle = { ...style, fontSize: rubySize, ...(style.fontFamily ? { fontFamily: withOpticalSize(style.fontFamily, rubySize, style.opticalSizeUnit) } : {}) };
    let rubyGlyphs: GlyphMetrics[] | undefined;
    if (rubyFeatures) {
      // ルビの字の機能 (rt の font-variant-east-asian: ruby (既定のスタイル) など) のうち、ルビの字の書体が持つものだけで計る
      // (書体に無い機能は字形を変えない。CSS Fonts 4 §7.2。無い機能を付けて計ると、機能を当てる遅い計り方になる)
      const { features: _f, ...plain } = rubyStyle;
      const probe = this.glyphs(rubyText + (underText ?? ''), plain, wm);
      const fonts = new Set(probe.map((g) => g.font));
      const f = [...rubyFeatures.filter((x) => [...fonts].some((font) => featuresOfFont(font).has(x))), ...(style.features ?? []).filter(shapingMark)];
      rubyStyle = f.length ? { ...plain, features: f } : plain;
      if (!f.length && !underText) rubyGlyphs = probe;
    }
    const baseGlyphs = this.glyphs(baseText, style, wm);
    rubyGlyphs ??= this.glyphs(rubyText, rubyStyle, wm);
    const baseAdvance = baseGlyphs.reduce((a, g) => a + g.advance, 0);
    const rubyAdvance = rubyGlyphs.reduce((a, g) => a + g.advance, 0);
    const underGlyphs = underText ? this.glyphs(underText, rubyStyle, wm) : undefined;
    const underAdvance = underGlyphs ? underGlyphs.reduce((a, g) => a + g.advance, 0) : 0;
    if (extra?.interCharacter && rubyText && wm === 'horizontal-tb') {
      // 注釈の列: 親文字の右に、注釈の字の大きさの幅で縦に並べる (CSS Ruby 1 §4.1 の inter-character)
      return { baseAdvance, rubyAdvance, advance: baseAdvance + rubySize, rubyExtent: 0, rubySize, baseGlyphs, rubyGlyphs, interCharacter: true };
    }
    const outerGlyphs = extra?.outerText ? this.glyphs(extra.outerText, rubyStyle, wm) : undefined;
    const outerAdvance = outerGlyphs ? outerGlyphs.reduce((a, g) => a + g.advance, 0) : 0;
    if (outerGlyphs) {
      // 同じ側に重ねる 2 段目: その側の厚さを 2 段分にする
      const under = !!extra?.outerUnder;
      return {
        baseAdvance,
        rubyAdvance,
        advance: Math.max(baseAdvance, rubyAdvance, underAdvance, outerAdvance),
        rubyExtent: (rubyText ? rubySize : 0) + (under ? 0 : rubySize),
        rubySize,
        baseGlyphs,
        rubyGlyphs,
        ...(underGlyphs ? { underGlyphs, underAdvance } : {}),
        ...(underGlyphs || under ? { underExtent: (underGlyphs ? rubySize : 0) + (under ? rubySize : 0) } : {}),
        outerGlyphs,
        outerAdvance,
        ...(under ? { outerUnder: true } : {}),
      };
    }
    return {
      baseAdvance,
      rubyAdvance,
      advance: Math.max(baseAdvance, rubyAdvance, underAdvance),
      rubyExtent: rubyText ? rubySize : 0,
      rubySize,
      baseGlyphs,
      rubyGlyphs,
      ...(underGlyphs ? { underGlyphs, underExtent: rubySize, underAdvance } : {}),
    };
  }

  /**
   * 縦中横: 文字列を横組みで計測し、全角 1 文字枠 (em × em) に収まるか判定する。
   *   横幅 W が em を超えるなら水平方向に scale = em / W へ圧縮。
   *   scale が minScale 未満になる (読みづらいほど潰れる) 場合は fits = false とし、
   *   呼び出し側で横倒し組み (通常の縦書きの欧文扱い) にフォールバックさせる。
   * 縦書き行内での送り長さは常に 1em (= 1 文字分)。
   */
  tateChuYoko(text: string, style: RunStyle, minScale = 0.5): TateChuYokoMetrics {
    const fs = style.fontSize;
    const font = this.fonts.getForChar(style.fontFamily, style.fontWeight ?? 400, [...text][0] ?? '0');
    const chars = [...text].map((ch) => {
      const f = this.fonts.getForChar(style.fontFamily, style.fontWeight ?? 400, ch);
      return { ch, width: this.emAdvance(f, ch) * fs, font: f };
    });
    const naturalWidth = chars.reduce((a, c) => a + c.width, 0);
    const scale = naturalWidth <= fs ? 1 : fs / naturalWidth;
    return { naturalWidth, scale, frames: 1, fits: scale >= minScale - 1e-9, advance: fs, cross: fs, chars, font };
  }
}

/** 書体が持つ OpenType の機能 (GSUB・GPOS の機能の名前) */
/**
 * 書体 font の GSUB・GPOS に、言語系の候補 tags (先に書いたものから) のどれかの言語系があれば、そのタグ (無ければ undefined)。
 * 言語系 (LangSysRecord) は用字ごとにあるので、どれかの用字にあればよい。書体ごとに覚える
 */
const fontLangSystems = new WeakMap<object, Set<string>>();
/** 組版が字の単位に足す印のうち、縦書きでも残すもの (言語の印・文脈の印。書体の機能の名前ではない) */
const shapingMark = (f: string): boolean => f.startsWith(LANGUAGE_MARK) || f.startsWith(CONTEXT_MARK);
export function fontLanguageTag(font: LoadedFont, tags: readonly string[]): string | undefined {
  if (!tags.length) return undefined;
  let set = fontLangSystems.get(font);
  if (!set) {
    set = new Set();
    try {
      for (const t of ['GSUB', 'GPOS'] as const) {
        const tab = (font.fk as unknown as Record<string, { scriptList?: Array<{ script: { langSysRecords: Array<{ tag: string }> } }> } | undefined>)[t];
        for (const sc of tab?.scriptList ?? []) for (const l of sc.script.langSysRecords) set.add(trimCss(l.tag));
      }
    } catch {
      /* 表の読めない書体は、言語系が無いものとする */
    }
    fontLangSystems.set(font, set);
  }
  return tags.find((t) => set.has(t));
}

const fontFeatureSets = new WeakMap<object, Set<string>>();
export function featuresOfFont(font: LoadedFont): Set<string> {
  let set = fontFeatureSets.get(font);
  if (!set) {
    let av: string[] = [];
    try {
      av = ((font.fk as { availableFeatures?: string[] }).availableFeatures ?? []) as string[];
    } catch {
      av = [];
    }
    fontFeatureSets.set(font, (set = new Set(av)));
  }
  return set;
}

/**
 * 字の位置を動かす機能 (GPOS の機能。OpenType の Feature Tags の登録の表で、位置の調整とされるもの)。縦書きの字には当てない
 * (Kumiori は字ごとに送りを決め、字形の差し替え (GSUB) の結果だけを使う。横書きの kern は、字の組で別に引く)
 */
const POSITIONING_FEATURES = new Set(['kern', 'palt', 'halt', 'pkna', 'chws', 'vpal', 'vhal', 'vkrn', 'vchw', 'mark', 'mkmk', 'dist', 'cpsp', 'curs', 'abvm', 'blwm', 'lfbd', 'rtbd', 'opbd']);
/** 縦書きの字に当てる機能 (位置を動かす機能を除いたもの) */
export const verticalFeatures = (features: readonly string[] | undefined): string[] => (features ?? []).filter((f) => !POSITIONING_FEATURES.has(f));

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Coverage 表の中の字か (OpenType の共通の表 Coverage: 形式 1 は字の一覧、形式 2 は字の範囲) */
function inCoverage(cov: any, gid: number): boolean {
  if (!cov) return false;
  if (cov.version === 1) return (cov.glyphs as number[]).includes(gid);
  return (cov.rangeRecords as Array<{ start: number; end: number }>).some((r) => gid >= r.start && gid <= r.end);
}
/** ClassDef 表の字のクラス (どのクラスにも割り当てていない字はクラス 0。OpenType chapter2 の Class Definition Table) */
function classOf(cd: any, gid: number): number {
  if (!cd) return 0;
  if (cd.version === 1) {
    const k = gid - cd.startGlyph;
    return k >= 0 && k < cd.classValueArray.length ? cd.classValueArray[k] : 0;
  }
  const r = (cd.classRangeRecord as Array<{ start: number; end: number; class: number }>).find((x) => gid >= x.start && gid <= x.end);
  return r ? r.class : 0;
}
/**
 * kern の機能の組の表で、字 a・b の組に当たる最初の副表が形式 2 (クラスの組) で、a がクラス 0 か。
 * 形式 1 の副表は、a を含んでも b との組が無ければ次の副表へ進む (GPOS の PairPos の当て方)
 */
export function pairClassZero(fk: any, a: number, b: number): boolean {
  try {
    const gpos = fk?.GPOS;
    if (!gpos) return false;
    const idx = new Set<number>();
    for (const r of gpos.featureList ?? []) if (r.tag === 'kern') for (const i of r.feature.lookupListIndexes) idx.add(i);
    for (const i of [...idx].sort((x, y) => x - y)) {
      const lk = gpos.lookupList.get(i);
      if (!lk || (lk.lookupType !== 2 && lk.lookupType !== 9)) continue;
      for (const st0 of lk.subTables ?? []) {
        const st = lk.lookupType === 9 ? st0.extension : st0;
        if (!st || (lk.lookupType === 9 && st0.lookupType !== 2) || !inCoverage(st.coverage, a)) continue;
        if (st.version === 1) {
          const set = st.pairSets?.get?.(st.coverage.version === 1 ? st.coverage.glyphs.indexOf(a) : coverageIndex(st.coverage, a)) ?? [];
          if ([...set].some((p: { secondGlyph: number }) => p.secondGlyph === b)) return false;
          continue;
        }
        return classOf(st.classDef1, a) === 0;
      }
    }
  } catch {
    return false;
  }
  return false;
}
function coverageIndex(cov: any, gid: number): number {
  for (const r of cov.rangeRecords as Array<{ start: number; end: number; startCoverageIndex: number }>) if (gid >= r.start && gid <= r.end) return r.startCoverageIndex + gid - r.start;
  return -1;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
