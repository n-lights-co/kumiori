/**
 * xslfoImport — XSL-FO (1.0/1.1) → Kumiori の論理ツリー (JSON)
 *
 * 方針: 「対応する要素を明示し、未対応は黙って捨てずに集計して報告する」。
 *  - ページ: simple-page-master / page-sequence-master (条件付き) / region-before・after・start・end の static-content
 *  - ブロック: block, inline, character, wrapper, block-container, float, footnote, leader, marker, retrieve-marker, page-number
 *  - 表: table-and-caption / table (header/footer/body/row/cell, colspan/rowspan, 列幅の固定・比例)、list-block (2 列の表へ)
 *  - ルビ: XSL-FO に標準が無いので、AH Formatter 向けの文書の書き方「inline-container に小さい block + 親文字 block」を LRuby に変換
 *    (アンテナハウス互換のときだけ。仕様モードでは、仕様どおりの inline-container として組む)
 *  - 画像 (external-graphic)・SVG・MathML (instream-foreign-object) は画像 (LImage) にする。MathML は、数式用の書体があれば
 *    mathLayout.ts で組み、無ければ行内の要素に組み替える (foMathFallback.ts)。読めない中身は、指定の寸法のプレースホルダにして報告する
 *
 * DOM は最小限のインターフェース (foDom.ts の XNode) だけを使う。ブラウザの DOMParser でも @xmldom/xmldom でも動く。
 *
 * ファイルの分け方: 親から子へ渡す文脈 (Ctx) は foContext.ts、fo:simple-page-master の読み取りは foPageMaster.ts、
 * 数式用の書体が無いときの MathML の組み替えは foMathFallback.ts。どちらも Importer の読み方 (attr・len・color など) を借りて動く
 */
import { isStackExhausted, limits, limitsKey, nestLimit, NESTING_DEPTHS, stackExhaustedError } from './limits';
import { parseTextJustifyTrim } from './textJustifyTrim';
import { messageLang, msg } from './messages';
import { countDroppedLink, judgeExternalLink, type DroppedLinks, type LinkPolicy } from './linkPolicy';
import { evalExpr, evalLength } from './foExpr';
import { FO_NS, KUMIORI_NS, serializeSvg, utf8Base64, type XEl, type XNode } from './foDom';
import { dropWarichuBoxes, parseWarichuBrackets } from './warichu';
import { WS_INITIAL, type Ctx, type WhiteSpace } from './foContext';
import { DEFAULT_PAGE_HEIGHT, DEFAULT_PAGE_WIDTH, readPageMaster, readSpreadMaster, type MasterInfo, type RegionRect } from './foPageMaster';
import { FoMathFallback } from './foMathFallback';
// 最小 DOM の型は foDom.ts に移した (api.ts・main.ts・テストは従来どおりここから読める)
export type { XNode } from './foDom';
import { applyTextTransform } from './textTransform';
import { STANDARD_STRUCT_TYPES, type StructNode } from './structure';
import { StructureBuilder, type StructDesc } from './structureBuilder';
import { urlFunctionBody } from './resources';
import type {
  BreakKind,
  Annotation,
  BoxShadow,
  FormField,
  LineNumbering,
  RevisionBar,
  LinkTarget,
  BackgroundImage,
  BorderSide,
  BorderPrecedence,
  BaselineName,
  LBookmark,
  EdgesInput,
  LBlock,
  LBlockContainer,
  BorderInput,
  LBlockLevel,
  LDocument,
  LFloat,
  AhLength,
  LFlow,
  LFootnote,
  LImage,
  LIndexEntry,
  LIndexKeyReference,
  LIndexPageCitationList,
  LInlineContainer,
  LInline,
  LWarichu,
  LPageNumberCitation,
  LInlineLevel,
  LLeader,
  LMarker,
  LPageSequence,
  LRetrieveMarker,
  LRetrieveTableMarker,
  LRuby,
  RubyAlign,
  TextDecorationStyle,
  LTable,
  LTableCell,
  LTableColumn,
  LTableRow,
  PageMaster,
  PageMasterCondition,
  LTableBody,
  Rotation,
  ConditionalPageMaster,
  TextStyle,
  HyphenLimits,
  WritingMode,
  WritingFlip,
} from './types';
import { PT_PER_MM } from './units';
import { withGrouping } from './pageNumber';
import { PCS_SEP, SCALE_CITATION_KEY } from './types';
import { MAX_COUNTER_LENGTH } from './counterStyle';
import { iccColor, isColorName, spotColor, toCss, type IccColor } from './color';
import { backgroundPdfSrc, normalizeSrc } from './assets';
import { gradientSvg, isCssGradient } from './cssGradient';
import { normBorder } from './geometry';
import type { FkFont, MathFont } from './mathFont';
import { layoutMathML, type MNode } from './mathLayout';
import { isAntennaCompat, type FoCompat } from './compat';
import { pushAll } from './arrayLoop';
import { graphemeClusters } from './grapheme';
import { kinsokuOf } from './jis';
import { firstLetterOf, stripDoctype } from './linearText';
import { KumioriInputError, KumioriLimitError } from './errors';
import { diag, type Diagnostic, type DiagnosticSource } from './diagnostics';
import { elementSource, tagNodeSource } from './sourceLocation';
import { sameNode, sameSubtree } from './foImportReuse';
import { nodeSource, shiftNodeSources, shiftSource } from './sourceRef';
import { countryToRegion } from './languageTag';
import { trimXml } from './whitespace';

/** 値が無い (undefined・null) ときは undefined、あれば XML の空白を前後から除く (無いこともある属性・プロパティの値に使う) */
const trimXmlOpt = (s: string | null | undefined): string | undefined => (s == null ? undefined : trimXml(s));

/** 表の列の番号・数の上限の既定 (呼び出しの上限 limits.tableColumns で動く) */
export const MAX_TABLE_COLUMNS = 1000;
/**
 * 要素の入れ子の深さ (fo:root から数える) の上限。読み込み・組版は、要素の入れ子を関数の再帰でたどるので、深すぎる文書は
 * JS の呼び出しの深さを使い切る (RangeError)。測ったところ、fo:block だけの入れ子で 800〜1000 段、fo:block-container と
 * fo:block の交互で 600〜800 段で切れるので、その 1/3 ほどにする。実在の文書の入れ子は数十段まで
 */
export const MAX_FO_NEST = NESTING_DEPTHS.fo;
/**
 * 段組のコンテナの中の、入れ子のブロックの中の span="all" を外へ出すときに作る、包むブロックの断片の数 (span ごとに 2 × 入れ子の深さ) の上限。
 * 実在の文書は、数段の入れ子の中に数十の span ほど。細工した FO (深い入れ子の一番下に何千もの span) で、断片を何十万も作らない
 */
const MAX_LIFTED_SPAN_PIECES = 20000;

/**
 * アンテナハウスの拡張の hsl(H, S, L)・hsla(H, S, L, A) → 色 (rgb(r,g,b)、透明度が 1 未満なら #rrggbbaa)。読めなければ undefined。
 * アンテナハウスの公開の説明 (サンプル FO 集の color-hsl-1 の本文。https://www.antenna.co.jp/AHF/help/ja/ahf-ext.html#hsl) のとおり:
 * 色相 H は単位の無い角度 (0・360 が赤、120 が緑、240 が青)。彩度 S・輝度 L・透明度 A は 0%〜100% か 0.0〜1.0 で、範囲の外は切り詰める
 * (たとえば 100% を超える彩度は 100% として扱う。サンプル FO 集の color-hsl-1 の例による)。HSL から RGB へは CSS Color 4 §7.1 の式 (hslToRgb) と同じ。
 * 色相は、説明 (ahf-ext.html の「関数」の hsl()・hsla()) のとおり単位の無い数だけを読む。角度の単位 (CSS Values 4 §7.1 の deg・grad・rad・turn)
 * や知らない字の付いた値は、互換の指定のときだけ読む拡張の値で、製品が読む書き方でないので、読めない色にする (呼ぶ側が知らせる)
 */
function ahHslColor(s: string): string | undefined {
  const m = /^hsl(a?)\(([^)]*)\)$/i.exec(trimXml(s));
  if (!m) return undefined;
  const p = m[2].split(',').map((x) => trimXml(x));
  if (p.length < 3 || p.length > 4) return undefined;
  const h = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(p[0]) ? parseFloat(p[0]) : NaN;
  /** 0%〜100% か 0.0〜1.0 → 0〜1 (切り詰める) */
  const unit = (v: string) => {
    const pc = /^(-?[\d.]+)%$/.exec(v);
    const n = pc ? parseFloat(pc[1]) / 100 : /^-?[\d.]+$/.test(v) ? parseFloat(v) : NaN;
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined;
  };
  const sat = unit(p[1]);
  const lig = unit(p[2]);
  const a = p.length === 4 ? unit(p[3]) : 1;
  if (!Number.isFinite(h) || sat === undefined || lig === undefined || a === undefined) return undefined;
  // CSS Color 4 §7.1 の hslToRgb
  const hue = (((h % 360) + 360) % 360) / 30;
  const f = (n: number) => {
    const k = (n + hue) % 12;
    return lig - sat * Math.min(lig, 1 - lig) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  const rgb = [f(0), f(8), f(4)].map((x) => Math.round(x * 255));
  if (a >= 1) return `rgb(${rgb.join(',')})`;
  return `#${rgb.map((x) => x.toString(16).padStart(2, '0')).join('')}${Math.round(a * 255).toString(16).padStart(2, '0')}`;
}

/** rgb-icc() の引数の始めの 3 つ (代わりの sRGB。XSL 1.1 §5.10.2) を 0〜255 の数にしたもの。数でないものがあれば undefined */
function rgbOf(p: string[]): [number, number, number] | undefined {
  const ch = p.slice(0, 3).map((x) => (x.endsWith('%') ? (parseFloat(x) * 255) / 100 : parseFloat(x)));
  return ch.length === 3 && ch.every((x) => Number.isFinite(x)) ? (ch as [number, number, number]) : undefined;
}
/** 割注にできる fo:inline の判定 (XslFoImporter.warichuCandidate): ブロック水準の要素・中をたどる行の中の要素・中身に数える要素 */
const WARICHU_BLOCKS = /^(block|table|table-and-caption|block-container|float|list-block)$/;
const WARICHU_INLINES = /^(inline|wrapper|basic-link|bidi-override)$/;
const WARICHU_CONTENT = /^(character|page-number|page-number-citation|page-number-citation-last|footnote)$/;
/** 入れ子が深すぎる文書の誤り */
const tooDeep = () => new KumioriLimitError('limit/nesting-depth', msg(`要素の入れ子が深すぎます (${nestLimit(MAX_FO_NEST)} 段まで)`, `elements are nested too deeply (up to ${nestLimit(MAX_FO_NEST)} levels)`));

export interface ImportOptions {
  /** 入力のファイルの名前 (診断の場所 source.file に入れる) */
  sourceName?: string;
  /**
   * タグ付き PDF の構造の木を作る (LDocument.structure と、入力の節の tag。structure.ts)。FO の要素を PDF の標準の構造の型 (ISO 32000-1 §14.8.4) に
   * 当て、fo:static-content と fo:leader を飾り (Artifact) にする。既定 false (構造の木を作らない)
   */
  tagged?: boolean;
  /**
   * 文書の外への飛び先のうち、通すもの (linkPolicy.ts)。既定では、http・https・mailto・tel の URL と相対の PDF だけをリンクにする。
   * 通さない飛び先はリンクにせず (字はそのまま組む)、report.droppedLinks に数える
   */
  links?: LinkPolicy;
  /** 特色の名前 → 濃度 100% の代わりの CMYK (0〜1)。rgb-icc(…, #Separation, '名前', 濃度) を特色 (PDF の Separation) にする */
  spotColors?: Record<string, [number, number, number, number]>;
  /** FO の font-family (カンマ区切りの並び) と太字かどうかから、使う書体 (ファミリ名) を決める。undefined なら親から継承 */
  /** 書体の割り当て。lang は要素の言語 (xml:lang・language。言語が日本語・中国語・韓国語でなければ、記号と単独のギリシャ文字・キリル文字も欧文の書体で組む) */
  mapFont?: (families: string[], bold: boolean, lang?: string, explicit?: boolean) => string | undefined;
  /** external-graphic が指す文字のファイル (MathML) の中身を返す。無ければ undefined (画像として扱う) */
  readText?: (src: string) => string | undefined;
  /** 仕上がり・塗り足し・トンボ (FO に無い印刷設定) */
  bleedMm?: number;
  trimMarks?: boolean;
  /**
   * 既定値の流儀。spec (既定): XSL-FO 1.1 の初期値どおり (12pt・行送り 1.2・start・ぶら下げ無し)。
   * antenna: 互換モード。AH Formatter 向けに書かれた文書も組めるようにする (10pt・行送り 1.2・行末の句読点を詰めて収める)。defaultFontSize / defaultLineHeight の指定はどちらでも優先
   */
  compat?: FoCompat;
  /** FO の既定フォントサイズ (medium)。既定は、仕様モードで 12pt、互換モード (antenna) で 10pt (XSL-FO 仕様では UA 依存) */
  defaultFontSize?: number;
  /** line-height="normal" に当てる行送り比。既定 1.2 */
  defaultLineHeight?: number;
  /**
   * 数式用の書体 (OpenType の MATH 表を持つ書体)。あれば MathML を、この書体の MATH 表の値で組み、字の輪郭の図形 (SVG) にする。
   * 無ければ、MathML を行内の要素 (上付き・分数の箱など) に組み替えて、本文の書体で組む
   */
  mathFont?: MathFont;
  /** 数式の書体に無い字 (和字など) を描く書体 */
  mathFallback?: (ch: string) => FkFont | undefined;
  /** 数式の字を SVG の文字 (text) として書くときの font-family (mathLayout.ts の MathLayoutOptions.family) */
  mathFamily?: (fk: FkFont, ch: string) => string | undefined;
  /**
   * 組み直しでの再利用 (page-sequence の単位。design/incremental-import.md の案 F)。prev は前の読み込みの結果 (ImportResult.reuseState)。
   * 中身 (XML の部分木) と、読み始めの状態 (通しの番号・報告・索引の範囲など) が前と同じ page-sequence は、読み直さずに、前の結果
   * (LPageSequence) を使い、読み込みの状態を、前の回に記録した差で進める。stats に、再利用した数と読んだ数を足す
   */
  reuse?: { prev?: FoImportState; stats?: FoImportReuseStats };
}

/** page-sequence の再利用の数 (ImportOptions.reuse.stats) */
export interface FoImportReuseStats {
  reused: number;
  read: number;
}

/** 読み込みの結果のうち、次の読み込みが再利用するもの (中身は読み込みの中だけで使う) */
export interface FoImportState {
  /** 再利用の元にした読み込み (その XML の木と、状態) */
  readonly importer: unknown;
  /** XML の字数 (memoryUsage の見積もり) */
  readonly size: number;
}

export interface ImportReport {
  /** 変換できなかった要素・属性の種類ごとの出現数 */
  unsupported: Record<string, number>;
  /** unsupported の項目ごとの、最初に現れた所 (診断の場所) */
  unsupportedAt?: Record<string, DiagnosticSource>;
  /** 近似や既定値で代用した箇所の説明 */
  notes: string[];
  /** 参照している画像の src (正規化済み)。UI が、同時に選択されたファイルと突き合わせる */
  images: string[];
  /** 添付ファイルの注釈が参照するファイル (axf:annotation-file-attachment。data: の URI は除く) */
  files?: string[];
  /** rgb-icc() が使う、fo:color-profile の ICC プロファイルのファイル (src。PDF の ICCBased の色空間にする) */
  colorProfiles?: string[];
  /** リンクにしなかった、文書の外への飛び先 (ImportOptions の links で通さないもの)。理由の見出しごとの件数 */
  droppedLinks?: DroppedLinks;
  /** 読み込みの診断 (タグ付き PDF の構造の木を作るときに上限に当たったことなど) */
  diagnostics?: Diagnostic[];
  counts: { sequences: number; blocks: number; tables: number; footnotes: number; floats: number; rubies: number };
}

export interface ImportResult {
  document: LDocument;
  report: ImportReport;
  /** 次の読み込みに渡す、再利用の元 (ImportOptions.reuse を渡し、再利用できる文書のときだけ) */
  reuseState?: FoImportState;
}

/** 前の読み込みの、page-sequence ごとの記録 (読み始めの状態と、読んだことで変わった状態の差) */
/**
 * root の中の targets (書き換える物) と、その祖先 (ふつうのオブジェクトと配列) だけを写した木を返す (ほかの物は分け合う)。
 * 写した物は memo に入れる (前の物 → 写し。同じ物は 1 度だけ写す)。入力の場所 (nodeSource) は写しにも付ける。
 * クラスの物の中は写さない (targets が、その中にあれば写せない)
 */
function copyPaths<T>(root: T, targets: ReadonlySet<object>, memo: Map<object, object>): T {
  const need = new Map<object, boolean>();
  const plain = (v: object) => Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null;
  const find = (v: unknown): boolean => {
    if (!v || typeof v !== 'object') return false;
    const hit = need.get(v);
    if (hit !== undefined) return hit;
    need.set(v, false);
    let r = targets.has(v) || memo.has(v);
    if (plain(v)) for (const x of Array.isArray(v) ? v : Object.values(v)) if (find(x)) r = true;
    need.set(v, r);
    return r;
  };
  const copy = (v: unknown): unknown => {
    if (!v || typeof v !== 'object' || !need.get(v) || !plain(v)) return v;
    const done = memo.get(v);
    if (done) return done;
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      memo.set(v, out);
      for (const x of v) out.push(copy(x));
      return out;
    }
    const out: Record<string, unknown> = Object.create(Object.getPrototypeOf(v));
    memo.set(v, out);
    for (const k of Object.keys(v)) out[k] = copy((v as Record<string, unknown>)[k]);
    const src = nodeSource(v);
    if (src) tagNodeSource(out, src);
    return out;
  };
  find(root);
  return copy(root) as T;
}

interface SeqRecord {
  el: XEl;
  seq: LPageSequence | undefined;
  /** 読み始めの状態 (Importer.entryKey) */
  entry: string;
  counts: Partial<ImportReport['counts']>;
  unsupported: Record<string, number>;
  unsupportedAt: Array<[string, DiagnosticSource]>;
  notes: string[];
  diagnostics: Diagnostic[];
  images: string[];
  files: string[];
  dropped: Array<[string, number, string]>;
  askedNames: string[];
  /** page-sequence の外の要素 (Importer.outside の順) の、読み終えたときの状態 */
  outside: OutsideState[];
  seqMasters: number[];
  flowMaps: string[];
  outlines: Array<{ level: number; title: string; id: string; group?: string }>;
  indexEls: Array<[XEl, LIndexEntry, { endId?: string; range?: boolean; point?: boolean }]>;
  indexEnds: Array<[XEl, string]>;
  rangeOps: Array<['open', string, LIndexEntry] | ['close', string]>;
  indexListSeen: boolean;
  retrieves: Array<{ r: LRetrieveMarker | LRetrieveTableMarker; ctx: Ctx }>;
  markers: Array<{ el: XEl; mk: LMarker }>;
  flags: [boolean, boolean, boolean, boolean];
  fieldSeq: number;
  /** 読み込みが呼んだ書体の対応 (mapFont) と、読んだ文字のファイル (readText)。再利用の前に、同じ答えになるかを確かめる */
  fonts: Map<string, { args: Parameters<NonNullable<ImportOptions['mapFont']>>; result: string | undefined }>;
  texts: Map<string, string | undefined>;
  /** タグ付き PDF の構造の木 (StructureBuilder) の、この page-sequence で作った節と状態 */
  struct?: SeqStruct;
}
/** page-sequence で作った構造の木の節と状態 (番号は、読んだときの番号。再生のときに、前の節の数の差でずらす) */
interface SeqStruct {
  /** 読み始めの構造の節の数・page-sequence の要素の文書の順 (foOrder) */
  n0: number;
  fo0: number;
  /** 作った節 (写し) と、その文書の順 */
  nodes: StructNode[];
  order: number[];
  /** 前からある節に足した子 (親, 子) */
  kidsOut: Array<[number, number]>;
  /** 部分木の要素 → 構造の節の番号 */
  of: Array<[XEl, number]>;
  liParts: Array<[number, { lbl?: number; lbody?: number }]>;
  /** 読み始めと読み終えたときの、飾りの節と、page-sequence の外の要素の構造の節の番号 (前からある節の番号を、今の番号に引き直す) */
  artifacts0: Partial<Record<ArtifactKind, number>>;
  outsideOf0: Array<number | undefined>;
  artifacts: Partial<Record<ArtifactKind, number>>;
  outsideOf: Array<number | undefined>;
  cellById: Array<[string, number]>;
  cellHeaders: Array<[number, string[]]>;
  regrouped: number[];
}
/** 次の読み込みに渡す、前の読み込みの記録 (FoImportState.importer) */
interface PrevImport {
  records: SeqRecord[];
  outsideNodes: Array<[XNode, number]>;
  optsKey: string;
  asked: WeakMap<XNode, Set<string> | null>;
  skipped: WeakSet<XNode>;
  reported: WeakSet<XNode>;
}
type ArtifactKind = NonNullable<StructNode['artifact']>;
/** page-sequence の外の要素の、尋ねた属性 (asked)・要素ごと捨てたか (skipped)・知らない要素として報告したか (reported) */
type OutsideState = [string[] | null | undefined, boolean, boolean];
/** 再利用で記録する、書体の対応と文字のファイルの呼び出し */
interface ReuseCalls {
  fonts: SeqRecord['fonts'];
  texts: SeqRecord['texts'];
}


// ───────────────────────── ユーティリティ ─────────────────────────



/**
 * 約物の前後のアキの宣言の要素 (fo:declarations の中の axf:*)。拡張の要素の名前は axf:space-start-punctuation (約物の前)・
 * axf:space-end-punctuation (約物の後)。以前から読んでいた space-before-punctuation・space-after-punctuation の名前も、同じ意味で読む
 */
const PUNCT_SPACING_KINDS: Record<string, 'before' | 'after' | 'punct-digit' | 'digit-punct'> = {
  'space-start-punctuation': 'before',
  'space-end-punctuation': 'after',
  'space-before-punctuation': 'before',
  'space-after-punctuation': 'after',
  'space-between-punctuation-and-digit': 'punct-digit',
  'space-between-digit-and-punctuation': 'digit-punct',
};
const PUNCT_SPACING_ELEMENTS = new Set(Object.keys(PUNCT_SPACING_KINDS));


/** 罫線の線種 (XSL 1.1 §7.8.20 の <border-style>。CSS2 §8.5.3 と同じ値) */
const CSS2_BORDER_STYLE = /^(none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/;
/** アンテナハウスの拡張の線種 (XSL 1.1 の <border-style> に無い値)。互換モードと、axf: の付いた属性でだけ読む */
const AH_BORDER_STYLE = /^(dot-dash|dot-dot-dash|wave)$/;
/** FO で font-size を指定しないときの大きさ (pt)。互換モードでは 10pt */
const DEFAULT_FO_FONT_SIZE = 10;
/** line-height=normal の代用 (倍率)。互換モードでは 10pt の行が 12pt、12pt の行が 14.4pt */
const DEFAULT_FO_LINE_HEIGHT = 1.2;

/** 仕様モードの分綴の初期値: 行末に出す字は U+2010 (XSL 1.1 §7.10.5 の hyphenation-character の初期値) */
const SPEC_HYPHEN_LIMITS: HyphenLimits = { character: '\u2010' };

/** 字だけを読む要素 (属性を尋ねずに読む。reportUnreadAttributes は、その属性を 1 つずつ報告する) */
const TEXT_ONLY_FO = new Set(['fo:bookmark-title']);
/**
 * 属性を尋ねずに扱う要素で、属性が要らないもの (reportUnreadAttributes は報告しない)。axf:footnote-number・axf:footnote-number-citation は
 * 脚注の自動の番号に置き換える (id・ref-id での対応づけは、脚注の中の位置で決まるので使わない)
 */
const HANDLED_WITHOUT_ATTRS = new Set(['axf:footnote-number', 'axf:footnote-number-citation']);
/**
 * 決まった値 (キーワード) しか取らない性質と、その値 (inherit を除く)。読み込みが読んだ属性の値がこの中に無ければ、無視したことを報告する
 * (reportUnreadAttributes)。値は XSL 1.1 の各節の Value の行: display-align §7.14.4、table-omit-header-at-break・-footer-at-break §7.28.14・
 * §7.28.13、force-page-count §7.27.6、hyphenate §7.10.4、white-space §7.16.8、page-position §7.27.11、odd-or-even §7.27.10、
 * blank-or-not-blank §7.27.1、border-collapse §7.28.3
 */
const ENUMERATED_VALUES: Record<string, readonly string[]> = {
  'border-collapse': ['collapse', 'collapse-with-precedence', 'separate'],
  'display-align': ['auto', 'before', 'center', 'after'],
  'table-omit-header-at-break': ['true', 'false'],
  'table-omit-footer-at-break': ['true', 'false'],
  'force-page-count': ['auto', 'even', 'odd', 'end-on-even', 'end-on-odd', 'no-force'],
  hyphenate: ['true', 'false'],
  'white-space': ['normal', 'pre', 'nowrap'],
  'page-position': ['first', 'last', 'rest', 'any', 'only'],
  'odd-or-even': ['odd', 'even', 'any'],
  'blank-or-not-blank': ['blank', 'not-blank', 'any'],
};
/**
 * 組版に効かない性質 (読まなくても結果は変わらないので、報告しない)。role・source-document は、視覚でない媒体のための手がかり
 * (XSL 1.1 §7.5 Common Accessibility Properties。§7.5.2 の role は、音声で読む機械などの別の表し方への手がかりで、組版には効かない)
 */
const NO_FORMATTING_EFFECT = new Set(['role', 'source-document']);
/**
 * 表の、継承される性質で、表の要素の外にも書けるもの (XSL 1.1 §5.1.4: 継承される性質は、どの FO にも書け、子孫へ受け継ぐ)。
 * 表を中に持たない要素に書いたものは効かないが、誤りではないので、値が値の表に合えば報告しない (border-collapse §7.28.3 は Inherited: yes)
 */
const INHERITED_TABLE_PROPS = new Set(['border-collapse']);


/** ドロップキャップの、継承される性質 (axf:initial-letters- の後ろの名前。アンテナハウスの公開の説明のドロップキャップの節) */
const IL_INHERITED = ['first-line-head-height', 'end-indent', 'leading-punctuation', 'leading-punctuation-position', 'leading-punctuation-shift', 'width', 'text-align', 'color', 'start-intrusion'];

/** ドロップキャップの字を包む行内の要素から、字の箱に写す字の書式 */
const CHAIN_STYLE = ['fontFamily', 'fontWeight', 'fontStyle', 'fontStretch', 'color', 'language', 'fontFeatures', 'letterSpacing', 'textShadow'] as const;

/** 値の並び (空白区切り) を、括弧の外の空白で分ける (括弧の中の式の空白では分けない) */
function splitOutsideParens(v: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of trimXml(v)) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(depth - 1, 0);
    if (/[\t\n\r ]/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * 字の用字の基線 (XSL 1.1 §7.14.2 の alignment-baseline の auto・§7.14.5 の use-script): 和字・漢字・ハングルは ideographic、
 * デーヴァナーガリー・ベンガル文字などの上に線のある用字は hanging、ほかは alphabetic。最初の字で決める
 */
function scriptBaseline(text: string): 'alphabetic' | 'ideographic' | 'hanging' {
  const ch = [...text][0];
  if (!ch) return 'alphabetic';
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f\uff00-\uffef]/u.test(ch)) return 'ideographic';
  if (/[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Tibetan}]/u.test(ch)) return 'hanging';
  return 'alphabetic';
}
/** script (§7.10.3) の ISO 15924 の符号の用字の基線 (scriptBaseline と同じ分け方) */
function scriptTagBaseline(tag: string): 'alphabetic' | 'ideographic' | 'hanging' {
  const t = tag.toLowerCase();
  if (/^(hani|hans|hant|hira|kana|hrkt|jpan|hang|kore|bopo)$/.test(t)) return 'ideographic';
  if (/^(deva|beng|guru|tibt)$/.test(t)) return 'hanging';
  return 'alphabetic';
}

class Importer {
  /** 本文の fo:page-number に付ける id の番号 */
  private pageNumberSeq = 0;
  /** fo:marker の番号 (LMarker.key。scopedNum で page-sequence ごとに閉じる) */
  private markerSeq = 0;
  /**
   * いま読んでいる fo:page-sequence の、文書の中の順の番号 (1 から。page-sequence の外は 0)。読み込みが作る id・鍵の通しの番号
   * (ページ番号・しおり・索引・熟語ルビ・instream-foreign-object・fo:marker) は、page-sequence ごとに 0 から数え、この番号を前に付ける
   * (scoped・scopedNum)。前の page-sequence の中身を変えても、後ろの page-sequence の出力が変わらないので、組み直しのときに、
   * 直していない page-sequence の読み込みの結果を再利用できる (FoImportMemo)
   */
  private seqOrd = 0;
  /** いま読んでいる fo:page-sequence の要素の、文書の順 (foOrder。タグ付き PDF の注の ID を、page-sequence ごとに閉じた番号にする) */
  private seqFoBase = 0;
  /** page-sequence ごとに閉じた番号の文字列 (id に使う) */
  private scoped(n: number): string {
    return this.seqOrd ? `${this.seqOrd}-${n}` : `${n}`;
  }
  /** page-sequence ごとに閉じた番号の数 (LMarker.key・熟語ルビの組の番号。page-sequence の番号 × 2^24 + n) */
  private scopedNum(n: number): number {
    return this.seqOrd * 0x1000000 + n;
  }
  report: ImportReport = { unsupported: Object.create(null), notes: [], images: [], counts: { sequences: 0, blocks: 0, tables: 0, footnotes: 0, floats: 0, rubies: 0 } };

  constructor(readonly opts: ImportOptions) {}
  /** 数式用の書体が無いときの MathML の組み替え (foMathFallback.ts) */
  private readonly foMath = new FoMathFallback(this);
  /** 読んだ fo:marker (要素と番号)。retrieve-marker の位置の文脈で中身を読み直すのに使う */
  private markerEls: Array<{ el: XEl; mk: LMarker }> = [];
  /** 読んだ fo:retrieve-marker と、その位置の文脈 */
  private retrieves: Array<{ r: LRetrieveMarker | LRetrieveTableMarker; ctx: Ctx }> = [];
  /** fo:table-header・fo:table-footer の中を読んでいる間の深さ (fo:retrieve-table-marker を置ける所。§6.13.7) */
  private inTableHF = 0;
  /** fo:marker の中身を読んでいる間の深さ (0 なら marker の外) */
  private inMarker = 0;
  /** 文字列の XML (CDATA に入った MathML・SVG) を読むためのパーサ */
  parseXml?: (xml: string) => XNode;

  /** instream-foreign-object の中身の要素。要素が無く、文字 (CDATA) が XML なら、それを読んで根の要素を返す */
  private foreignRoot(n: XEl): XEl | undefined {
    const el = this.els(n)[0];
    if (el) return el;
    const t = trimXml(n.textContent ?? '');
    if (!t.startsWith('<') || !this.parseXml) return undefined;
    try {
      const d = this.parseXml(stripDoctype(t));
      return (d.nodeType === 9 ? Array.from(d.childNodes).find((c) => c.nodeType === 1) : d) as XEl | undefined;
    } catch {
      return undefined;
    }
  }

  /** 約物の前後のアキ (axf:space-start-punctuation など。fo:declarations の中)。言語ごと */
  private punctRules: Array<{ kind: 'before' | 'after' | 'punct-digit' | 'digit-punct'; code: string; space: string; lang: string }> = [];

  /** 文書の中の axf:space-*-punctuation の宣言を集める (fo:declarations はどこにあってもよい) */
  private readPunctuationSpacing(root: XEl) {
    const kinds = PUNCT_SPACING_KINDS;
    const walk = (n: XEl) => {
      for (const c of this.els(n)) {
        const k = kinds[this.name(c)];
        const code = this.attr(c, 'code');
        if (k && code) this.punctRules.push({ kind: k, code, space: this.attr(c, 'space') ?? 'thin', lang: (this.attr(c, 'language') ?? '').toLowerCase() });
        else if (this.name(c) === 'declarations' || this.name(c) === 'page-sequence') walk(c);
      }
    };
    walk(root);
  }

  /**
   * 言語の約物のアキ: 宣言に合う記号の前 (後) に、指定のアキ (百分率は字の大きさに対する割合、thin は 1/6em) を行内の余白で入れる。
   * 記号の隣が空白なら入れない
   */
  private punctuationSpacing(t: string, ctx: Ctx): LInlineLevel[] {
    const lang = (ctx.lang ?? '').toLowerCase();
    const rules = this.punctRules.filter((r) => r.lang && (lang === r.lang || lang.startsWith(r.lang + '-')));
    if (!rules.length) return [t];
    const amount = (s: string) => (s === 'thin' ? ctx.fontSize / 6 : s === 'medium' ? ctx.fontSize / 4 : s === 'thick' ? ctx.fontSize / 3 : /%$/.test(s) ? (parseFloat(s) / 100) * ctx.fontSize : (this.len(s, ctx.fontSize) ?? 0));
    const chars = [...t];
    const out: LInlineLevel[] = [];
    let buf = '';
    chars.forEach((ch, k) => {
      const prev = chars[k - 1];
      const next = chars[k + 1];
      const isDigit = (c: string | undefined) => !!c && /\d/.test(c);
      const free = (c: string | undefined) => !!c && !/\s/.test(c) && c !== '\u00A0'; // Unicode の空白: 記号の隣が空白の字 (U+3000 も) ならアキを入れない
      let left = 0;
      let right = 0;
      for (const r of rules) {
        if (r.code !== ch) continue;
        if (r.kind === 'before' && free(prev)) left = Math.max(left, amount(r.space));
        if (r.kind === 'after' && free(next)) right = Math.max(right, amount(r.space));
        if (r.kind === 'punct-digit' && isDigit(next)) right = Math.max(right, amount(r.space));
        if (r.kind === 'digit-punct' && isDigit(prev)) left = Math.max(left, amount(r.space));
      }
      if (!left && !right) {
        buf += ch;
        return;
      }
      if (buf) out.push(buf);
      buf = '';
      out.push({ type: 'inline', padding: { ...(left ? { left } : {}), ...(right ? { right } : {}) }, children: [ch] });
    });
    if (buf) out.push(buf);
    return out;
  }

  /** line-height の成分 (数は字の大きさに掛け、長さ・百分率はそのまま) を pt にする */
  private lineHeightComponent(v: string | undefined, fs: number): number | undefined {
    if (v === undefined) return undefined;
    if (/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimXml(v))) return Math.max(parseFloat(v) * fs, 0);
    const n = this.len(v, fs, fs);
    return n === undefined ? undefined : Math.max(n, 0);
  }

  /**
   * span="all" は fo:flow の直下のブロックにだけ効く (§7.21.4) が、互換モードでは入れ子のブロックの span も効かせる。
   * flow の直下のブロックの先頭にある span="all" の子を、外へ出して flow の直下に並べる (改ページの指定は出した子へ移す)
   */
  private hoistSpans(children: LBlockLevel[], wm: WritingMode): LBlockLevel[] {
    const out: LBlockLevel[] = [];
    for (const c of children) {
      if (c.type !== 'block' || c.span === 'all') {
        out.push(c);
        continue;
      }
      const kids = c.children;
      let k = 0;
      while (k < kids.length && typeof kids[k] !== 'string' && (kids[k] as LBlock).type === 'block' && (kids[k] as LBlock).span === 'all') k++;
      if (k === 0) {
        out.push(c);
        continue;
      }
      const lead = kids.slice(0, k) as LBlock[];
      if (c.breakBefore && !lead[0].breakBefore) lead[0] = { ...lead[0], breakBefore: c.breakBefore };
      const before = this.beforeSideOf(wm);
      const marginOf = (b: LBlock) => (typeof b.margin === 'number' ? b.margin : (b.margin?.[before] ?? 0));
      // 親の space-before と、出した最初の子の space-before は隣り合う余白なので、大きいほうを残す (優先度は同じとみなす。XSL 1.1 §4.3.1)
      if (marginOf(c) > marginOf(lead[0])) {
        const m0 = lead[0].margin;
        const base = typeof m0 === 'number' ? { top: m0, right: m0, bottom: m0, left: m0 } : { ...(m0 ?? {}) };
        lead[0] = { ...lead[0], margin: { ...base, [before]: marginOf(c) }, ...(c.retainSpaceBefore ? { retainSpaceBefore: true } : {}) };
      }
      out.push(...lead);
      // 残りの部分は親のブロックの続きなので、親の space-before (block-start 側の margin) は持たない。親の前の空きは出した子の前だけ
      // (改ページした親の space-before は、span の後の段の先頭に空きを作らない)
      if (k < kids.length) {
        const rest: LBlock = { ...c, breakBefore: undefined, children: kids.slice(k) };
        if (typeof c.margin === 'number') rest.margin = { top: c.margin, right: c.margin, bottom: c.margin, left: c.margin, [before]: 0 };
        else if (c.margin?.[before] !== undefined) rest.margin = { ...c.margin, [before]: 0 };
        delete rest.retainSpaceBefore;
        delete rest.spaceBeforePrecedence;
        out.push(rest);
      }
    }
    return out;
  }

  /**
   * 段組のコンテナ (axf:column-count) の中の、入れ子のブロックの中の span="all" のブロックを、コンテナの直下へ出す (包むブロックを、
   * その前後で分ける)。アンテナハウスの拡張の段組 (XSL 1.1 には無い。§7.21.4 の span は fo:flow の直下のブロックにだけ効く) なので、
   * どのモードでも、製品の見本に合わせる: サンプル FO 集の axf-initial-letters-1 は、コンテナの中のブロックの中の span="all" のブロックも、
   * コンテナの幅に置き、その前後で段の組を分ける。分けた断片は、包むブロックの書式 (受け継ぐ性質) を持ち、block 方向の前の側の余白・
   * 罫線・padding と前の区切り・keep-with-previous は最初の断片だけに、後ろの側のものは最後の断片だけに残す。
   * id は、どの断片にも残す: 断片は、同じ FO の続きの領域 (ページをまたいだブロックの断片と同じ。ページ番号の参照・リンクの飛び先・
   * しおりは最初の断片の最初のページ、fo:page-number-citation-last は最後の断片の最後のページ。XSL 1.1 §6.6.11・§6.6.12)
   */
  private liftColumnSpans(children: Array<LBlockLevel | LInlineLevel>, wm: WritingMode): Array<LBlockLevel | LInlineLevel> {
    // 外へ出す span の数え上げ: 深さ d (包むブロックの数) の span を 1 つ外へ出すと、包むブロックが段ごとに分かれ、断片がおよそ 2d 増える。
    // 文書の順に足し、MAX_LIFTED_SPAN_PIECES を超えたら、それより後ろの span は外へ出さず、段の中のブロックとして組む
    // (組版は、コンテナの直下のブロックの span だけを見る)。深い入れ子の中に多くの span を置いた文書で、断片の数が
    // 深さ × span の数に膨らむのを防ぐ
    const keep = new Set<LBlock>();
    let pieces = 0;
    const stack: Array<{ k: LBlockLevel | LInlineLevel; d: number }> = [];
    for (let i = children.length - 1; i >= 0; i--) stack.push({ k: children[i], d: 0 });
    while (stack.length) {
      const { k, d } = stack.pop()!;
      if (typeof k === 'string' || k.type !== 'block') continue;
      if (k.span === 'all') {
        if (d === 0) continue;
        if (pieces + 2 * d > MAX_LIFTED_SPAN_PIECES) keep.add(k);
        else pieces += 2 * d;
        continue;
      }
      for (let i = k.children.length - 1; i >= 0; i--) stack.push({ k: k.children[i], d: d + 1 });
    }
    if (keep.size)
      this.note(
        msg(
          `段組のコンテナーの中の、入れ子のブロックの中の span="all" が多すぎるので、後ろの ${keep.size} 個は段抜きにせず、段の中に組みます`,
          `too many span="all" blocks nested inside blocks in a multi-column container; the last ${keep.size} are set within the columns instead of spanning them`,
        ),
      );
    const isSpan = (k: LBlockLevel | LInlineLevel): k is LBlock => typeof k !== 'string' && k.type === 'block' && k.span === 'all' && !keep.has(k);
    // 外へ出す span を中に持つか。部分木を 1 度だけたどる (覚えておく)
    const held = new Map<LBlock, boolean>();
    const holds = (k: LBlockLevel | LInlineLevel): k is LBlock => {
      if (typeof k === 'string' || k.type !== 'block' || k.span === 'all') return false;
      let v = held.get(k);
      if (v === undefined) held.set(k, (v = k.children.some((x) => isSpan(x) || holds(x))));
      return v;
    };
    return this.liftSpansIn(children, wm, isSpan, holds);
  }

  /** liftColumnSpans の本体 (入れ子のブロックへ再帰する)。isSpan は外へ出す span、holds はそれを中に持つブロック */
  private liftSpansIn(
    children: Array<LBlockLevel | LInlineLevel>,
    wm: WritingMode,
    isSpan: (k: LBlockLevel | LInlineLevel) => k is LBlock,
    holds: (k: LBlockLevel | LInlineLevel) => k is LBlock,
  ): Array<LBlockLevel | LInlineLevel> {
    if (!children.some(holds)) return children;
    const before = this.beforeSideOf(wm);
    const after = wm === 'horizontal-tb' ? 'bottom' : wm === 'vertical-lr' ? 'right' : 'left';
    /** 余白・padding・罫線の、残さない側を 0 (罫線は無し) にする */
    const cut = <T,>(v: T, sides: string[]): T => {
      if (v === undefined || !sides.length) return v;
      if (typeof v === 'number') {
        const e: Record<string, number> = { top: v, right: v, bottom: v, left: v };
        for (const sd of sides) e[sd] = 0;
        return e as T;
      }
      const single = typeof v === 'object' && v !== null && 'width' in (v as object);
      const e = (single ? { top: v, right: v, bottom: v, left: v } : { ...(v as object) }) as Record<string, unknown>;
      for (const sd of sides) e[sd] = single || typeof e[sd] === 'object' ? undefined : 0;
      return e as T;
    };
    const out: Array<LBlockLevel | LInlineLevel> = [];
    for (const c of children) {
      if (!holds(c)) {
        out.push(c);
        continue;
      }
      const inner = this.liftSpansIn(c.children, wm, isSpan, holds);
      const groups: Array<Array<LBlockLevel | LInlineLevel>> = [];
      for (const k of inner) {
        const last = groups[groups.length - 1];
        if (!isSpan(k) && last && !isSpan(last[0])) last.push(k);
        else groups.push([k]);
      }
      groups.forEach((g, i) => {
        const first = i === 0;
        const last = i === groups.length - 1;
        const sides = [...(first ? [] : [before]), ...(last ? [] : [after])];
        const piece: LBlock = { ...c, children: g, margin: cut(c.margin, sides), padding: cut(c.padding, sides), border: cut(c.border, sides) };
        if (!first) for (const k of ['breakBefore', 'keepWithPrevious', 'retainSpaceBefore', 'spaceBeforePrecedence'] as const) delete piece[k];
        // 2 つ目からの断片の最初の行は、ブロックの最初の行ではない (text-indent を当てない。XSL 1.1 §7.16.11)
        if (!first) piece.spanContinued = true;
        if (!last) for (const k of ['breakAfter', 'keepWithNext', 'retainSpaceAfter', 'spaceAfterPrecedence'] as const) delete piece[k];
        if (isSpan(g[0])) piece.span = 'all';
        for (const k of ['margin', 'padding', 'border'] as const) if (piece[k] === undefined) delete piece[k];
        out.push(piece);
      });
    }
    return out;
  }

  /** 書字方向での block-start 側の物理的な辺 */
  private beforeSideOf(wm: WritingMode): 'top' | 'left' | 'right' {
    return wm === 'horizontal-tb' ? 'top' : wm === 'vertical-lr' ? 'left' : 'right';
  }

  /** external-graphic が MathML のファイル (.mml / .xml・content-type が mathml) を指し、その中身を読めれば、根の math 要素を返す */
  private externalMath(n: XEl): XEl | undefined {
    const src = this.attr(n, 'src');
    if (!src || !this.opts.readText || !this.parseXml) return undefined;
    if (!/mathml/i.test(this.attr(n, 'content-type') ?? '') && !/\.(mml|xml)\W*\)?\W*$/i.test(src)) return undefined;
    const t = this.opts.readText(normalizeSrc(src));
    if (!t) return undefined;
    try {
      const d = this.parseXml(stripDoctype(t));
      const root = (d.nodeType === 9 ? Array.from(d.childNodes).find((c) => c.nodeType === 1) : d) as XEl | undefined;
      return root && this.name(root) === 'math' ? root : undefined;
    } catch {
      return undefined;
    }
  }

  /** 罫線の太さのキーワード (pt)。spec: CSS の値、antenna: thin 1pt・medium 3pt・thick 5pt */
  get borderKeywords(): Record<'thin' | 'medium' | 'thick', number> {
    return this.spec ? { thin: 0.75, medium: 2.25, thick: 3.75 } : { thin: 1, medium: 3, thick: 5 };
  }

  /** XSL-FO 1.1 の初期値どおりに組む (アンテナハウス互換の既定を使わない) */
  get spec() {
    // compat の判定は compat.ts の isAntennaCompat の 1 つ (組版・PDF の設定 (isAhCompat) と同じ判定。知らない値は公開 API の入口で誤りにする)
    return !isAntennaCompat(this.opts.compat);
  }
  /** font-size=medium の大きさ。spec: 12pt (CSS2 の推奨)、antenna: 10pt */
  get defaultFontSize() {
    return this.opts.defaultFontSize ?? (this.spec ? 12 : DEFAULT_FO_FONT_SIZE);
  }
  /** line-height=normal の比。spec: 1.2 (仕様の推奨範囲 1.0〜1.2 の上限)、antenna: 1.2 */
  get defaultLineHeight() {
    return this.opts.defaultLineHeight ?? (this.spec ? 1.2 : DEFAULT_FO_LINE_HEIGHT);
  }

  // ── 報告 ──
  miss(what: string, n = 1, where: XEl | undefined = this.curEl) {
    this.report.unsupported[what] = (this.report.unsupported[what] ?? 0) + n;
    // 最初に現れた所を、診断の場所にする (読んでいる要素の行・列。読み終えてから見直すところ (読まなかった属性) は、その要素を渡す)
    const at = (this.report.unsupportedAt ??= Object.create(null) as Record<string, DiagnosticSource>);
    if (!(what in at) && where) at[what] = this.locate(where);
  }
  /** 読んでいる要素 (診断の場所に使う。element の間) */
  private curEl?: XEl;
  /** 要素の場所 (行・列は xmldom の locator。ブラウザの DOMParser では無い) */
  private locate(el: XEl): DiagnosticSource {
    return elementSource(el as unknown as Parameters<typeof elementSource>[0], this.opts.sourceName);
  }
  /** 読まずに捨てる要素を、読み込みの報告に数える (FO の要素は fo:名前、ほかは書いたとおりの名前) */
  missElement(el: XEl, label?: string) {
    this.miss(label ?? (this.isFo(el) ? `fo:${this.name(el)}` : el.nodeName));
    this.skipped.add(el);
  }
  /** 要素ごと捨てた (missElement で報告した) 要素。その属性と中の要素は、重ねて報告しない */
  private skipped = new WeakSet<XNode>();
  /** fo:page-sequence-master と、fo:page-sequence から参照されたもの (参照されないものは、読み込みの報告に数えない) */
  private allSeqMasters: XEl[] = [];
  private usedSeqMasters = new Set<XEl>();
  /** 知らない要素として報告し、中身だけを読んだ要素。その属性は、重ねて報告しない (中の要素は見る) */
  private reported = new WeakSet<XNode>();
  /** 読み込みが 1 度でも値を尋ねた属性の名前 (どの要素かを問わない) */
  private askedNames = new Set<string>();
  /**
   * 読まずに捨てた属性・要素を、読み込みの報告 (未対応) に数える。読み込みが値を 1 度も尋ねなかった属性は、効かない
   * (未対応の性質・綴りの誤り・その要素では読まない性質)。黙って捨てずに知らせる:
   *  - 読んだ要素の、尋ねなかった属性: どの要素でも読まない性質は「属性の名前」、ほかの要素では読む性質は「属性の名前 (要素の名前)」
   *  - 中の要素ごと読まなかった要素 (自分も子孫も、属性を 1 つも尋ねていない): 「要素の名前 (親の要素の名前 の中)」。中は重ねて数えない
   *  - 子の要素を持たない、読まなかった要素 (字だけを読む fo:bookmark-title など): その属性を「属性の名前 (要素の名前)」
   * 見るのは、FO の要素と axf: の要素。要素ごと捨てたもの (missElement で報告済み) の中と、ほかの名前空間の要素 (SVG・MathML) の中は見ない。
   * 名前空間の宣言 (xmlns)・xml: の属性は見ない
   */
  reportUnreadAttributes(root: XEl) {
    // 未使用の fo:page-sequence-master: どの fo:page-sequence からも参照されないので中身を読まないが、捨てたのではない
    // (未対応の要素として報告しない)
    for (const m of this.allSeqMasters) if (!this.usedSeqMasters.has(m)) this.skipped.add(m);
    // 未使用の fo:flow-map も同じ (どの page-sequence の flow-map-reference も引かない)
    for (const m of this.flowMaps.values()) if (!this.usedFlowMaps.has(m)) this.skipped.add(m);
    const own = (el: XEl) => this.isFo(el) || el.nodeName.startsWith('axf:');
    const qn = (el: XEl) => (this.isFo(el) ? `fo:${this.name(el)}` : el.nodeName);
    // 自分か子孫が読まれた要素 (後ろから前へたどって、親へ伝える)
    const order: Array<{ el: XEl; parent?: XEl }> = [{ el: root }];
    for (let k = 0; k < order.length; k++) {
      const { el } = order[k];
      if (own(el) && !this.skipped.has(el)) for (const c of this.els(el)) order.push({ el: c, parent: el });
    }
    const live = new WeakSet<XNode>();
    for (let k = order.length - 1; k >= 0; k--) {
      const { el, parent } = order[k];
      if (this.asked.has(el)) live.add(el);
      if (live.has(el) && parent) live.add(parent);
    }
    const dead = new WeakSet<XNode>();
    for (const { el, parent } of order) {
      if (!own(el) || this.skipped.has(el) || (parent && dead.has(parent))) {
        if (parent && dead.has(parent)) dead.add(el);
        continue;
      }
      if (this.reported.has(el) || HANDLED_WITHOUT_ATTRS.has(qn(el))) continue;
      // どのページマスターにも領域が無くて組まれなかった fo:static-content は、捨てたのではなく使われないだけ (§6.4.1.4: 流れは、同じ名前の
      // 領域に割り当てる。その領域が無いページでは、置く所が無い) なので数えない。名前を知らないものは、読む所で「static-content:名前」として報告している
      if (qn(el) === 'fo:static-content' && !this.els(el).some((c) => live.has(c))) {
        dead.add(el);
        continue;
      }
      const asked = this.asked.get(el);
      if (!live.has(el) && !TEXT_ONLY_FO.has(qn(el))) {
        this.miss(parent ? msg(`${qn(el)} (${qn(parent)} の中)`, `${qn(el)} (in ${qn(parent)})`) : qn(el), 1, el as XEl);
        dead.add(el);
        continue;
      }
      for (const a of Array.from(el.attributes ?? [])) {
        const k = a.name;
        if (k === 'xmlns' || k.startsWith('xmlns:') || k.startsWith('xml:') || NO_FORMATTING_EFFECT.has(k)) continue;
        if (asked?.has(k) || INHERITED_TABLE_PROPS.has(k)) {
          // 読んだ属性でも、決まった値しか取らない性質の値が、値の表に無いもの (綴りの誤り・他の組版ソフトの値) は、無視したことを報告する
          // (読む所は知らない値を初期値・継承した値のままにする)
          const ok = ENUMERATED_VALUES[k];
          const v = trimXml(a.value);
          if (ok && v !== 'inherit' && !ok.includes(v) && !(k === 'force-page-count' && /^\d+$/.test(v))) this.miss(`${k}="${v.slice(0, 30)}"`, 1, el as XEl);
          continue;
        }
        this.miss(this.asked.has(el) && !this.askedNames.has(k) ? k : `${k} (${qn(el)})`, 1, el as XEl);
      }
    }
  }
  /**
   * 「正の整数」の <number> の値 (column-count・column-number・number-columns-repeated・number-columns-spanned・number-rows-spanned)。
   * 正でない値・整数でない値は、1 以上の最も近い整数に丸める (XSL 1.1 §7.27.2・§7.28.8・§7.28.12・§7.28.13・§7.28.14)。ちょうど半分の値の丸め方は仕様に無いので、Math.round (大きい方) にする。
   * 数として読めなければ NaN (呼ぶ側が初期値を使う)
   */
  posInt(v: string | undefined): number {
    const n = parseFloat(v ?? '');
    return Number.isFinite(n) ? Math.max(1, Math.round(n)) : NaN;
  }
  /**
   * 列の番号・数の値 (column-number・number-columns-repeated・number-columns-spanned・number-rows-spanned)。posInt と同じ規則で丸める。
   * 大きすぎる値は MAX_TABLE_COLUMNS にする (細工した FO で、何千万もの列やセルを作らない)
   */
  colInt(v: string | undefined, what: string): number {
    const n = this.posInt(v);
    const max = limits().tableColumns;
    if (!(n > max)) return n;
    this.note(msg(`${what}="${n}" は大きすぎるので ${max} にします`, `${what}="${n}" is too large; using ${max}`));
    return max;
  }

  /**
   * 近似や既定値で代用したことを、読み込みの報告 (notes。画面の変換レポート) と、組版の結果の診断 (fo/note。重さは警告: 指定を読まずに
   * 別の形で組んだ) に足す。同じ文は 1 度だけ、200 件まで。d を渡せば、fo/note の代わりにその診断を足す (master-reference の無い名前など)。
   * 場所は読んでいる要素
   */
  note(text: string, d?: Diagnostic) {
    if (this.report.notes.includes(text) || this.report.notes.length >= 200) return;
    this.report.notes.push(text);
    (this.report.diagnostics ??= []).push(d ?? diag('fo/note', text, undefined, this.here()));
  }
  /** 診断の場所: 要素 (省けば読んでいる要素) の行・列。どちらも無ければ入力のファイルだけ */
  private here(where: XEl | undefined = this.curEl): DiagnosticSource | undefined {
    return where ? this.locate(where) : this.opts.sourceName !== undefined ? { file: this.opts.sourceName } : undefined;
  }
  /** 参照する画像の src (正規化済み・data URI) を、読み込みの報告に足す (同じものは 1 度だけ) */
  addImage(src: string) {
    if (!this.report.images.includes(src)) this.report.images.push(src);
  }

  // ── DOM ヘルパー ──
  name(n: XNode): string {
    return n.localName ?? (n.nodeName.split(':').pop() as string);
  }
  isFo(n: XNode): boolean {
    return n.nodeType === 1 && (n.namespaceURI === FO_NS || n.nodeName.startsWith('fo:'));
  }
  els(n: XNode): XEl[] {
    return Array.from(n.childNodes).filter((c) => c.nodeType === 1);
  }
  /**
   * 要素ごとの、読み込みが値を尋ねた属性のうち、要素に書かれているものの名前 (尋ねなかった属性は、読まずに捨てている: reportUnreadAttributes)。
   * 尋ねたが、書かれた属性が 1 つも無い要素は null。書かれていない属性の名前は覚えない (読み込みは、要素ごとに、読む性質をすべて尋ねるので、
   * 書かれていないものまで覚えると、数十万の要素の文書で、要素の数 × 性質の数の名前を持つことになる)
   */
  private asked = new WeakMap<XNode, Set<string> | null>();
  private markAsked(n: XNode, k: string) {
    this.askedNames.add(k);
    this.askedLog?.add(k);
    const written = !!n.hasAttribute?.(k);
    const s = this.asked.get(n);
    if (s) {
      if (written) s.add(k);
    } else if (s === undefined || written) this.asked.set(n, written ? new Set([k]) : null);
  }
  /** 組まない要素 (選ばれない fo:multi-case など) とその子孫の属性を、すべて尋ねたことにする (読まなかった属性として報告しない) */
  private markAllAsked(n: XEl) {
    for (const a of Array.from((n.attributes ?? []) as ArrayLike<{ name: string }>)) this.markAsked(n, a.name);
    for (const c of this.els(n)) this.markAllAsked(c);
  }
  /**
   * Kumiori の拡張の属性 (名前空間 KUMIORI_NS の、局所名 local の属性)。接頭辞の名前は文書が決める。名前空間を宣言せずに kumiori: の属性を
   * 書いた文書は、XML の読み取り (xmlParse.ts) が誤りにする (Namespaces in XML 1.0 §5.1。誤りの文で、宣言の書き方を案内する)
   */
  kumioriAttr(n: XNode, local: string): string | undefined {
    for (const a of Array.from((n.attributes ?? []) as ArrayLike<{ name: string; value: string; namespaceURI?: string | null; localName?: string | null }>)) {
      if (a.namespaceURI === KUMIORI_NS && (a.localName ?? a.name.replace(/^.*:/, '')) === local) {
        this.markAsked(n, a.name);
        return trimXml(a.value);
      }
    }
    return undefined;
  }

  /**
   * 割注 (Kumiori の拡張。warichu.ts): fo:inline の kumiori:warichu="auto" (既定は none) で、中身を 2 行に割って行の中に入れる。前後の括弧は
   * kumiori:warichu-brackets (auto | none | 2 つの文字列。既定は auto = 全角の丸括弧)。XSL 1.1 にもアンテナハウスの拡張にも割注の書き方が無いので、
   * Kumiori の名前空間の属性にしている (どの互換の指定でも読む)
   */
  private warichuOf(n: XEl): LWarichu | undefined {
    const v = this.kumioriAttr(n, 'warichu');
    if (v === undefined || v === 'none') return undefined;
    if (v !== 'auto') {
      this.miss(`kumiori:warichu="${v.slice(0, 30)}"`);
      return undefined;
    }
    if (!this.isWarichuInline(n)) {
      // 割注の中の割注 (入れ子) は、割注の 2 行の中に、さらに 2 行を割って置けないので、内側は割注にしない。指定を読まなかったことを知らせる
      if (this.warichuCandidate(n) && this.inWarichu(n)) this.miss(msg('kumiori:warichu (割注の中の割注)', 'kumiori:warichu (warichu inside warichu)'));
      return undefined;
    }
    const bv = this.kumioriAttr(n, 'warichu-brackets');
    let b = parseWarichuBrackets(bv);
    if (!b) {
      this.miss(`kumiori:warichu-brackets="${(bv ?? '').slice(0, 30)}"`);
      b = parseWarichuBrackets('auto')!;
    }
    const w: LWarichu = { ...b };
    const parts = this.sb?.warichuParts(n, b);
    if (parts) w.tagParts = parts;
    return w;
  }

  /**
   * 割注として組む fo:inline か: 割注にできる fo:inline (warichuCandidate) で、割注の中の fo:inline でないもの (入れ子の内側は割注にしない)。
   * 構造の型 (Warichu) と組版 (warichuOf) は、どちらもこれで決める
   */
  private isWarichuInline(e: XEl): boolean {
    return this.warichuCandidate(e) && !this.inWarichu(e);
  }

  /**
   * 祖先に、割注にできる fo:inline (warichuCandidate) があるか。要素ごとに覚え、親の結果から決める (割注の fo:inline ごとに祖先を
   * たどり、祖先ごとに部分木を見直していたので、割注の数の 2 乗 × 入れ子の段数の手間になっていた)
   */
  private inWarichu(e: XEl): boolean {
    // 覚えた要素 (か根元) まで上り、そこから下りながら決める: 要素の答え = 親が要素なら、親の答えか、親が候補か
    const chain: XEl[] = [];
    for (let x: XEl | null = e; x && x.nodeType === 1 && !this.inWarichuMemo.has(x); x = x.parentNode as XEl | null) chain.push(x);
    for (let k = chain.length - 1; k >= 0; k--) {
      const p = chain[k].parentNode as XEl | null;
      // 祖先をたどるのは、行の中の要素 (WARICHU_INLINES) の間だけ (HTML の isWarichuElement が inline・contents の間だけたどるのと同じ)。
      // fo:inline-container などの字でない箱の中は、割注の中では箱ごと組まない (dropWarichuBoxes が知らせる) ので、割注の中に数えない
      const through = !!p && p.nodeType === 1 && this.isFo(p) && WARICHU_INLINES.test(this.name(p));
      this.inWarichuMemo.set(chain[k], !!p && p.nodeType === 1 && ((through && this.inWarichuMemo.get(p)!) || (this.isFo(p) && this.warichuCandidate(p))));
    }
    return this.inWarichuMemo.get(e)!;
  }
  /** 要素 → 祖先に割注にできる fo:inline があるか (inWarichu) */
  private inWarichuMemo = new WeakMap<XEl, boolean>();
  /** 要素 → 子の並び (行の中の要素の中も) にブロック水準の要素・中身があるか (warichuCandidate) */
  private warichuContentMemo = new WeakMap<XEl, { block: boolean; content: boolean }>();

  /**
   * 割注にできる fo:inline か: kumiori:warichu="auto" で、ブロック水準の要素を含まず (fo:wrapper・fo:inline など、行の中の要素の中も見る。
   * 読み込みは、ブロックを含む行の中の要素をブロックにする)、中身 (空白でない字・fo:character・ページ番号・脚注) があるもの。
   * 画像・fo:inline-container などの字でない箱は、割注の中では組まない (warichu.ts の dropWarichuBoxes) ので、中身に数えない
   */
  private warichuCandidate(e: XEl): boolean {
    if (this.name(e) !== 'inline' || this.kumioriAttr(e, 'warichu') !== 'auto') return false;
    const r = this.warichuContent(e);
    return !r.block && r.content;
  }

  /**
   * 要素の子の並び (行の中の要素 fo:inline・fo:wrapper などの中も) に、ブロック水準の要素と、中身 (空白でない字・fo:character・ページ番号・脚注)
   * があるか (warichuCandidate)。要素ごとに覚える (入れ子の割注の候補ごとに部分木を見直すと、入れ子の段数 × 大きさの手間になる)
   */
  private warichuContent(e: XEl): { block: boolean; content: boolean } {
    const memo = this.warichuContentMemo.get(e);
    if (memo) return memo;
    let block = false;
    let content = false;
    for (const c of Array.from(e.childNodes)) {
      if (c.nodeType === 3 || c.nodeType === 4) {
        if (/[^\t\n\r ]/.test(c.textContent ?? '')) content = true;
        continue;
      }
      if (c.nodeType !== 1 || !this.isFo(c as XEl)) continue;
      const nm = this.name(c as XEl);
      if (WARICHU_BLOCKS.test(nm)) {
        block = true;
        break;
      }
      if (WARICHU_CONTENT.test(nm)) content = true;
      if (WARICHU_INLINES.test(nm)) {
        const r = this.warichuContent(c as XEl);
        if (r.content) content = true;
        if (r.block) {
          block = true;
          break;
        }
      }
    }
    const r = { block, content };
    this.warichuContentMemo.set(e, r);
    return r;
  }

  attr(n: XNode, k: string): string | undefined {
    this.markAsked(n, k);
    if (n.hasAttribute && n.getAttribute && n.hasAttribute(k)) {
      const v = n.getAttribute(k);
      return v === null ? undefined : trimXml(v);
    }
    // 一括指定 (font・background・page-break-*・size) から決まる個別の性質。個別に書いた性質が勝つ (XSL 1.1 §5.2:
    // 個別の性質は、どの一括指定よりも細かい指定として勝つ)
    return this.shorthandsOf(n)?.[k];
  }

  /** 要素ごとの、一括指定を個別の性質に分けた結果 (一括指定の無い要素は null) */
  private expanded = new WeakMap<XNode, Record<string, string> | null>();
  private shorthandsOf(n: XNode): Record<string, string> | undefined {
    let e = this.expanded.get(n);
    if (e === undefined) {
      e = this.expandShorthands(n);
      this.expanded.set(n, e);
    }
    return e ?? undefined;
  }

  /**
   * 一括指定を、個別の性質に分ける (XSL 1.1 §5.2 Shorthand Expansion)。読むのは font (§7.31.13)・background (§7.31.1)・
   * page-break-after・page-break-before・page-break-inside (§7.31.16〜§7.31.18)・size (§7.31.21) と、position (§7.31.20) の relative-position。
   * border・margin・padding・white-space などは、それぞれを読む所で分けている。
   * 一括指定は、書いていない個別の性質を初期値に戻す。継承されない性質は、書かなければ初期値なので何も出さない
   * (font だけは継承される性質なので、初期値を出して親の値を打ち消す)。
   * inherit は、継承される性質 (font) では書かないのと同じ。ほかの読めない値は、何もせずに報告する
   */
  private expandShorthands(n: XNode): Record<string, string> | null {
    if (!n.hasAttribute || !n.getAttribute || !this.isFo(n)) return null;
    const own = (k: string) => {
      this.markAsked(n, k);
      return n.hasAttribute!(k) ? trimXml(n.getAttribute!(k) ?? '') : undefined;
    };
    const out: Record<string, string> = {};
    // font: [ [ <font-style> || <font-variant> || <font-weight> ]? <font-size> [ / <line-height> ]? <font-family> ] | caption | icon | … | inherit
    const font = own('font');
    if (font && font !== 'inherit') {
      const toks = splitTopLevel(font, ' ');
      const set: Record<string, string> = { 'font-style': 'normal', 'font-variant': 'normal', 'font-weight': 'normal', 'line-height': 'normal', 'font-stretch': 'normal' };
      let k = 0;
      for (; k < toks.length && k < 3; k++) {
        const t = toks[k];
        if (t === 'normal') continue;
        if (t === 'italic' || t === 'oblique') set['font-style'] = t;
        else if (t === 'small-caps') set['font-variant'] = t;
        else if (t === 'bold' || t === 'bolder' || t === 'lighter' || /^[1-9]00$/.test(t)) set['font-weight'] = t;
        else break;
      }
      // 残りは「大きさ [ / 行送り ] 書体の並び」。/ の前後の空白はあってもよい (CSS2 §15.2.5 の文法)
      const rest = toks.slice(k).join(' ');
      const m = /^([^\t\n\r ]+)[\t\n\r ]*\/[\t\n\r ]*([^\t\n\r ]+)[\t\n\r ]+([^\t\n\r ].*)$/.exec(rest) ?? /^([^\t\n\r ]+)()[\t\n\r ]+([^\t\n\r ].*)$/.exec(rest);
      if (/^(caption|icon|menu|message-box|small-caption|status-bar)$/.test(font)) {
        // システムのフォントの語 (CSS2 §15.2.5。XSL 1.1 §7.31.13 が引く): 画面の部品 (見出し・アイコン・メニューなど) のフォントで、
        // 個別のプロパティをすべてその値にする。印刷にはその機械のフォントが無いので、ゴシック系 (sans-serif) の標準の大きさ (medium) にする。
        // small-caption は小さな見出しのフォントなので、一段小さく (smaller)
        Object.assign(out, set, { 'font-size': font === 'small-caption' ? 'smaller' : 'medium', 'font-family': 'sans-serif' });
      } else if (m) {
        set['font-size'] = m[1];
        if (m[2]) set['line-height'] = m[2];
        set['font-family'] = m[3];
        Object.assign(out, set);
      } else this.miss(`font:${font.slice(0, 20)}`);
    }
    // background: [ <background-color> || <background-image> || <background-repeat> || <background-attachment> || <background-position> ] | inherit
    const bg = own('background');
    if (bg) {
      const pos: string[] = [];
      for (const t of splitTopLevel(bg, ' ')) {
        // グラデーションの関数 (拡張の値) も画像の指定として分ける。読む・読まないは backgroundImage が決める (互換モードだけ読む)
        if (/^url\(/i.test(t) || t === 'none' || isCssGradient(t)) out['background-image'] = t;
        else if (/^(repeat|repeat-x|repeat-y|no-repeat)$/.test(t)) out['background-repeat'] = t;
        else if (t === 'scroll' || t === 'fixed') out['background-attachment'] = t;
        else if (/^(top|bottom|left|right|center)$/.test(t) || /^[-+.\d]/.test(t)) pos.push(t);
        else if (t === 'inherit' && bg === 'inherit') this.miss('background:inherit');
        else out['background-color'] = t;
      }
      if (pos.length) out['background-position'] = pos.join(' ');
    }
    // page-break-before・page-break-after (§7.31.16・§7.31.17): always は break = page、left は even-page、right は odd-page、
    // avoid は keep-with-previous・keep-with-next = always。page-break-inside (§7.31.18): avoid は keep-together = always
    for (const [side, keep] of [['before', 'keep-with-previous'], ['after', 'keep-with-next']] as const) {
      const v = own(`page-break-${side}`);
      if (v === undefined) continue;
      const brk = v === 'always' ? 'page' : v === 'left' ? 'even-page' : v === 'right' ? 'odd-page' : v === 'auto' || v === 'avoid' ? 'auto' : undefined;
      if (brk === undefined) {
        this.miss(`page-break-${side}:${v.slice(0, 20)}`);
        continue;
      }
      out[`break-${side}`] = brk;
      out[keep] = v === 'avoid' ? 'always' : 'auto';
    }
    // position (§7.31.20): relative は relative-position = relative、ほかは static (absolute・fixed の absolute-position は blockContainer が読む)
    const position = own('position');
    if (position === 'relative' || position === 'static' || position === 'absolute' || position === 'fixed') out['relative-position'] = position === 'relative' ? 'relative' : 'static';
    const pbi = own('page-break-inside');
    if (pbi === 'avoid' || pbi === 'auto') out['keep-together'] = pbi === 'avoid' ? 'always' : 'auto';
    // inherit: keep-together は継承される性質 (§7.20.3) なので、書かないのと同じ
    else if (pbi !== undefined && pbi !== 'inherit') this.miss(`page-break-inside:${pbi.slice(0, 20)}`);
    // size (§7.31.21): page-width・page-height に写す。長さ 1 つは幅と高さの両方、2 つは幅・高さの順 (CSS2 §13.2.2 の例)。
    // auto は用紙の大きさ (page-width・page-height の auto)、landscape・portrait は用紙の長い辺を横・縦にする
    const size = own('size');
    if (size !== undefined && this.name(n) === 'simple-page-master') {
      const p = splitTopLevel(size, ' ');
      const [short, long] = [Math.min(DEFAULT_PAGE_WIDTH, DEFAULT_PAGE_HEIGHT), Math.max(DEFAULT_PAGE_WIDTH, DEFAULT_PAGE_HEIGHT)];
      if (size === 'auto') Object.assign(out, { 'page-width': 'auto', 'page-height': 'auto' });
      else if (size === 'landscape') Object.assign(out, { 'page-width': `${long}pt`, 'page-height': `${short}pt` });
      else if (size === 'portrait') Object.assign(out, { 'page-width': `${short}pt`, 'page-height': `${long}pt` });
      else if ((p.length === 1 || p.length === 2) && p.every((t) => /^[-+.\d]/.test(t) || t.includes('('))) Object.assign(out, { 'page-width': p[0], 'page-height': p[1] ?? p[0] });
      else this.miss(`size:${size.slice(0, 20)}`);
    }
    return Object.keys(out).length ? out : null;
  }
  /** 'name' と 'name.optimum' のうち存在する方 */
  attrOpt(n: XNode, k: string): string | undefined {
    return this.attr(n, k) ?? this.attr(n, `${k}.optimum`);
  }
  /**
   * 属性の値。inherit は「指定なし」(undefined) として返す: 継承される性質は、値を設定しなければ親の値を受け継ぐので、
   * それが inherit の意味 (XSL 1.1 §5.9.10.1: 親の計算値) になる。inherit を知らない値として既定に落としたり報告したりしないための共通の層。
   * 継承されない性質 (reference-orientation など) の inherit は親の計算値を取らないと誤るので、refOrientation のように別に親を見る
   */
  /**
   * 分綴の特性を、親から受け継いだ組 (parent) に重ねる。この要素に指定が無ければ undefined (親の組をそのまま受け継ぐ)。
   *  - hyphenation-character (XSL 1.1 §7.10.5): 行末に出す字 (1 字)
   *  - hyphenation-push-character-count (§7.10.6): 切れ目の後 (次の行へ送る側) の最小の字数。hyphenation-remain-character-count (§7.10.7): 前の最小の字数。
   *    どちらも 1 以上の最も近い整数に丸める (§7.10.6・§7.10.7)
   *  - hyphenation-ladder-count (§7.16.2): 続けて分綴する行の数の上限 (no-limit か、1 以上の整数に丸めた数)
   *  - hyphenation-keep (§7.16.1): column・page は、分綴した語の前後を同じ段・ページに置く (HyphenLimits.noBreakAfter)
   */
  private hyphenLimits(el: XEl, parent: HyphenLimits | undefined, fs = 12): HyphenLimits | undefined {
    // 親から受け継いだ組が無ければ、流儀の初期値 (仕様モードは行末の字 U+2010) に重ねる
    const o: HyphenLimits = { ...(parent ?? (this.spec ? SPEC_HYPHEN_LIMITS : undefined)) };
    let set = false;
    const count = (k: string): number | undefined => {
      const v = this.attrInh(el, k);
      const n = v === undefined ? NaN : parseFloat(v);
      return Number.isFinite(n) ? Math.max(1, Math.round(n)) : undefined;
    };
    const ch = this.attrInh(el, 'hyphenation-character');
    if (ch) {
      o.character = [...ch][0];
      set = true;
    }
    const push = count('hyphenation-push-character-count');
    if (push !== undefined) {
      o.minAfter = push;
      set = true;
    }
    const remain = count('hyphenation-remain-character-count');
    if (remain !== undefined) {
      o.minBefore = remain;
      set = true;
    }
    const ladder = this.attrInh(el, 'hyphenation-ladder-count');
    if (ladder === 'no-limit') {
      delete o.maxLines;
      set = true;
    } else {
      const n = count('hyphenation-ladder-count');
      if (n !== undefined) {
        o.maxLines = n;
        set = true;
      }
    }
    const keep = trimXmlOpt(this.attrInh(el, 'hyphenation-keep'));
    if (keep === 'column' || keep === 'page') {
      o.noBreakAfter = keep;
      set = true;
    } else if (keep === 'auto') {
      if (o.noBreakAfter) {
        delete o.noBreakAfter;
        set = true;
      }
    } else if (keep) this.miss(`hyphenation-keep:${keep}`);
    // アンテナハウスの拡張 (製品の公開の説明 ahf-ext.html のハイフネーションの拡張の節。どれも継承される。どのモードでも読む):
    //  - axf:hyphenation-zone: none | <length> | <percentage> (包含ブロックの幅に対する割合)。語の終わりから行末までの空きがこれ以下なら、
    //    次の語を分けない。CSS Text 4 §6.3.3 の hyphenate-limit-zone と同じ受け皿 (zone・zoneRatio)。0 以下は無効
    //  - axf:hyphenation-minimum-character-count: 分ける語の最小の字数 (1 以上の整数)。hyphenate-limit-chars の 1 つ目と同じ受け皿 (minWord)
    //  - axf:hyphenate-caps-word: true | false (すべて大文字の語を分けない) | false-all (最初の字が大文字の語を分けない)
    //  - axf:hyphenate-hyphenated-word: true | false (ハイフンでつないだ語を分けない)
    const zone = trimXmlOpt(this.attrInh(el, 'axf:hyphenation-zone'));
    if (zone !== undefined) {
      if (zone === 'none') {
        delete o.zone;
        delete o.zoneRatio;
        set = true;
      } else if (/%$/.test(zone) && parseFloat(zone) > 0) {
        delete o.zone;
        o.zoneRatio = parseFloat(zone) / 100;
        set = true;
      } else {
        const v = this.len(zone, fs);
        if (v !== undefined && v > 0) {
          delete o.zoneRatio;
          o.zone = v;
          set = true;
        } else this.miss(`axf:hyphenation-zone="${zone.slice(0, 20)}"`);
      }
    }
    const minc = trimXmlOpt(this.attrInh(el, 'axf:hyphenation-minimum-character-count'));
    if (minc !== undefined) {
      const n = parseFloat(minc);
      if (Number.isFinite(n) && n >= 1) {
        o.minWord = Math.round(n);
        set = true;
      } else this.miss(`axf:hyphenation-minimum-character-count="${minc.slice(0, 20)}"`);
    }
    const caps = trimXmlOpt(this.attrInh(el, 'axf:hyphenate-caps-word'));
    if (caps !== undefined) {
      if (caps === 'true') delete o.noCapsWords;
      else if (caps === 'false' || caps === 'false-all') o.noCapsWords = caps === 'false' ? 'all-caps' : 'capitalized';
      else this.miss(`axf:hyphenate-caps-word="${caps.slice(0, 20)}"`);
      set = true;
    }
    const hw = trimXmlOpt(this.attrInh(el, 'axf:hyphenate-hyphenated-word'));
    if (hw !== undefined) {
      if (hw === 'true') delete o.noHyphenatedWords;
      else if (hw === 'false') o.noHyphenatedWords = true;
      else this.miss(`axf:hyphenate-hyphenated-word="${hw.slice(0, 20)}"`);
      set = true;
    }
    return set ? o : undefined;
  }

  /**
   * 角丸の指定 (axf:border-radius。アンテナハウスの拡張なので、どのモードでも読む)。接頭辞の無い border-radius は XSL 1.1 に無い
   * プロパティで、アンテナハウスが拡張として読む書き方なので、互換モードのときだけ読む (見本の PDF: axf-form-field-1 の
   * border-radius="0.6em" のラジオボタンは丸い。CLAUDE.md の「接頭辞の無い名前に足された拡張は、互換の指定のときだけ」)
   */
  private borderRadiusAttr(n: XNode): string | undefined {
    return this.attr(n, 'axf:border-radius') ?? (this.spec ? undefined : this.attr(n, 'border-radius'));
  }

  /**
   * word-spacing の .minimum・.maximum (XSL 1.1 §7.17.8 の <space>。仕様モード): 既定の語間に加える調整の
   * 幅を、範囲で書ける。.minimum と .maximum が、その範囲の両端。
   * この要素に word-spacing (一括の値・成分) を書いたときだけ決め直す (書かなければ、親の限りを受け継ぐ: 継承される性質)。
   *  - 一括の値 (normal・<length>) は、3 つの成分を同じ値にする (§5.11 の <space> の短い形: その値を、
   *    どの <length> の成分にも与える)。成分を書けば、その成分が勝つ (§5.11: 成分を書いた形が、短い形を広げたものより優先する)
   *  - .minimum が .optimum より大きければ .optimum、.maximum が .optimum より小さければ .optimum とする (§5.11)
   *  - 縮める限り = .optimum − .minimum (inlineLayout の wordSpaceShrinkLimit。.minimum を書かなければ 0: 縮めない)
   *  - 広げる限り = .maximum − .optimum (wordSpaceStretchLimit)。.maximum を書かなければ限り無し ('none'): normal も <length> も
   *    .maximum = .optimum だが、両端揃えの行は語間を広げて埋める (§7.16.9 の justify: 行の中の箱を伸ばしてよい。Kumiori の今までの動き)
   * 互換モード (アンテナハウスの組み方は、語間を詰めず、両端揃えの行は語間を広げて埋める) は、.minimum・.maximum を書いたときだけ、その限りを使う
   * (一括の値・.optimum だけなら、限りは互換モードの既定のまま)
   */
  private readWordSpacingRange(el: XEl, s: TextStyle, opt: number, fs: number): void {
    const short = this.attr(el, 'word-spacing');
    const mnA = this.attr(el, 'word-spacing.minimum');
    const mxA = this.attr(el, 'word-spacing.maximum');
    const optA = this.attr(el, 'word-spacing.optimum');
    if (short === undefined && mnA === undefined && mxA === undefined && optA === undefined) return;
    if (!this.spec && mnA === undefined && mxA === undefined) return;
    const comp = (a: string | undefined, name: string): number | undefined => {
      if (a === undefined) return undefined;
      const v = a === 'normal' ? 0 : this.len(a, fs);
      if (v === undefined) this.miss(`${name}:${a.slice(0, 20)}`);
      return v;
    };
    const mn = comp(mnA, 'word-spacing.minimum');
    const mx = comp(mxA, 'word-spacing.maximum');
    if (this.spec || mn !== undefined) s.wordSpaceShrinkLimit = mn === undefined ? 0 : Math.max(opt - Math.min(mn, opt), 0);
    if (this.spec || mx !== undefined) s.wordSpaceStretchLimit = mx === undefined ? 'none' : Math.max(Math.max(mx, opt) - opt, 0);
  }

  attrInh(n: XNode, k: string): string | undefined {
    const v = this.attr(n, k);
    return v === 'inherit' ? undefined : v;
  }

  /** 要素の親 (convert で文書の木を一度たどって作る。継承しない性質の inherit を親の値にするのに使う) */
  private parents = new WeakMap<XEl, XEl>();
  /** 文書に fo:change-bar-begin・fo:change-bar-end がある (indexParents が見つける) */
  private hasChangeBars = false;
  /**
   * 変更バー (XSL 1.1 §6.13.2): fo:flow の中の要素・文字 → その始まりの所で効いている変更バーの並び (効いているものがある所だけ)。
   * 変更バーのある文書でだけ作る (prepareChangeBars)
   */
  private barsAt?: WeakMap<XNode, RevisionBar[]>;
  /**
   * 変更バーの範囲を、文書の順にたどって決める。fo:change-bar-begin と fo:change-bar-end は、fo:flow・fo:static-content の子孫のどこにでも置ける
   * 「点」(§6.2) で、同じ change-bar-class の、入れ子の深さの合うものどうしが組になる (§6.13.2 の Constraints)。組になる終わりの無い始まりは
   * 文書の終わりまで (§6.13.2)、組になる始まりの無い終わりは無視する (§6.13.3)。
   * 線の色・太さ・間隔・側・線種は、始まりの要素での値 (§7.30.2〜§7.30.6 の注。どれも継承される)。
   * バーを引くのは、region-body の、条件の付かない参照領域の中の領域 (§6.13.2): fo:static-content・脚注の本体・前方の float・fo:marker の中には付けない
   */
  private prepareChangeBars(root: XEl) {
    const map = new WeakMap<XNode, RevisionBar[]>();
    this.barsAt = map;
    let active: RevisionBar[] = NO_BARS;
    // class ごとの、開いている始まり (内側が後ろ)。線を引かない始まり (change-bar-style="none") は undefined
    const open = new Map<string, Array<RevisionBar | undefined>>();
    const inh = (el: XEl, k: string) => this.inheritedAttr(el, k);
    const todo: Array<{ n: XNode; on: boolean }> = [{ n: root, on: false }];
    for (let t = todo.pop(); t; t = todo.pop()) {
      const { n } = t;
      if (n.nodeType !== 1) {
        if (t.on && active.length && (n.nodeType === 3 || n.nodeType === 4)) map.set(n, active);
        continue;
      }
      const el = n as XEl;
      const fo = this.isFo(el);
      const name = this.name(el);
      if (fo && name === 'instream-foreign-object') continue;
      if (fo && name === 'change-bar-begin') {
        const cls = this.attr(el, 'change-bar-class') ?? '';
        if (!this.attr(el, 'change-bar-class')) this.miss(msg('fo:change-bar-begin (change-bar-class が無い)', 'fo:change-bar-begin (no change-bar-class)'));
        if (this.attr(el, 'z-index') !== undefined) this.miss('z-index (fo:change-bar-begin)');
        const bar = this.changeBarOf(inh, el);
        const list = open.get(cls) ?? [];
        open.set(cls, list);
        list.push(bar);
        if (bar) active = [...active, bar];
        continue;
      }
      if (fo && name === 'change-bar-end') {
        const list = open.get(this.attr(el, 'change-bar-class') ?? '');
        if (!list?.length) {
          this.miss(msg('fo:change-bar-end (組になる fo:change-bar-begin が無い)', 'fo:change-bar-end (no matching fo:change-bar-begin)'));
          continue;
        }
        const bar = list.pop();
        if (bar) active = active.filter((b) => b !== bar);
        if (!active.length) active = NO_BARS;
        continue;
      }
      const on = fo && name === 'flow' ? true : fo && (name === 'static-content' || name === 'footnote-body' || name === 'marker' || (name === 'float' && this.attr(el, 'float') === 'before')) ? false : t.on;
      if (on && active.length) map.set(el, active);
      const kids = Array.from(el.childNodes);
      for (let k = kids.length - 1; k >= 0; k--) todo.push({ n: kids[k], on });
    }
  }
  /** fo:change-bar-begin の線 (§7.30.2〜§7.30.6)。change-bar-style が none・hidden (初期値は none) なら引かない */
  private changeBarOf(inh: (el: XEl, k: string) => string | undefined, el: XEl): RevisionBar | undefined {
    const style = inh(el, 'change-bar-style') ?? 'none';
    if (style === 'none' || style === 'hidden') return undefined;
    const rb: RevisionBar = { color: this.color(inh(el, 'change-bar-color')) ?? this.color(inh(el, 'color')) ?? '#000000', changeBar: true };
    if (['dotted', 'dashed', 'double', 'groove', 'ridge', 'inset', 'outset'].includes(style)) rb.style = style as RevisionBar['style'];
    else if (style !== 'solid') this.miss(`change-bar-style="${style}"`);
    // 太さと間隔に、相対の長さ (百分率・em) は書けない (§7.30.3・§7.30.6 の注)。書いてあれば、初期値にして報告する
    const abs = (k: string, v: string | undefined) => {
      if (v === undefined) return undefined;
      if (/%|em\b/.test(v)) {
        this.miss(`${k}="${v}"`);
        return undefined;
      }
      return this.len(v, 0);
    };
    const w = inh(el, 'change-bar-width') ?? 'medium';
    const kw = this.borderKeywords;
    rb.width = w === 'thin' || w === 'medium' || w === 'thick' ? kw[w] : (abs('change-bar-width', w) ?? kw.medium);
    rb.offset = abs('change-bar-offset', inh(el, 'change-bar-offset')) ?? 6;
    const pl = inh(el, 'change-bar-placement') ?? 'start';
    if (pl === 'start' || pl === 'end' || pl === 'left' || pl === 'right' || pl === 'inside' || pl === 'outside' || pl === 'alternate') rb.position = pl;
    else this.miss(`change-bar-placement="${pl}"`);
    // 縦書きでは、段の左・右の端はバーを引く端 (行の始め・終わり = 上・下) に当たらない。始め・終わりの端として扱う
    if (rb.position === 'left' || rb.position === 'right') {
      const wm = this.wmOf(inh(el, 'writing-mode') ?? '');
      if (wm && wm !== 'horizontal-tb') this.miss(msg(`change-bar-placement="${pl}" (縦書き)`, `change-bar-placement="${pl}" (vertical writing)`));
    }
    return rb;
  }
  private indexParents(root: XEl) {
    // 再帰でなく、積んだ一覧でたどる (深い入れ子でも呼び出しの深さを使わない)。深すぎる入れ子 (MAX_FO_NEST) は、ここで誤りにする
    // fo:instream-foreign-object の中身 (MathML・SVG) は、FO の要素としては読まないので数えない (それぞれの読み方に深さの上限がある)
    const todo: Array<{ el: XEl; depth: number; foreign: boolean }> = [{ el: root, depth: 0, foreign: false }];
    for (let t = todo.pop(); t; t = todo.pop()) {
      if (t.depth >= nestLimit(MAX_FO_NEST)) throw tooDeep();
      const foreign = t.foreign || (this.isFo(t.el) && this.name(t.el) === 'instream-foreign-object');
      for (const c of this.els(t.el)) {
        this.parents.set(c, t.el);
        if (!this.hasChangeBars && (c.localName === 'change-bar-begin' || c.localName === 'change-bar-end') && this.isFo(c)) this.hasChangeBars = true;
        todo.push({ el: c, depth: foreign ? t.depth : t.depth + 1, foreign });
      }
    }
  }

  /**
   * reference-orientation (反時計回りの度数)。90 の倍数以外は 0 として報告する。
   * inherit は親の要素の計算値 (XSL 1.1 §5.9.10.1: 親の formatting object の、同じ性質の計算値を取る)。
   * reference-orientation は継承しない性質 (§7.21.3 Inherited: no) なので、親に指定が無ければ初期値の 0
   */
  refOrientation(el: XEl): Rotation {
    const v = this.attr(el, 'reference-orientation');
    if (v === 'inherit') {
      const p = this.parents.get(el);
      return p ? this.refOrientation(p) : 0;
    }
    if (!v || v === 'from-page-master-region()') return 0;
    const n = parseInt(v, 10);
    if (!Number.isFinite(n) || n % 90 !== 0) {
      this.miss(`reference-orientation:${v}`);
      return 0;
    }
    return ((((n % 360) + 360) % 360) as Rotation);
  }

  /**
   * <angle> (§5.11: 符号・数・単位 deg / grad / rad。指定の値は 0deg〜360deg の範囲に直す) を、
   * 0・90・180・270 度の最も近い値に丸める (§7.29.2・§7.29.3: 角度は、許された値のうち最も近いものに丸める)。<angle> として読めなければ undefined
   */
  private angle90(v: string): 0 | 90 | 180 | 270 | undefined {
    const m = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+))(deg|grad|rad)$/.exec(trimXml(v));
    if (!m) return undefined;
    const deg = parseFloat(m[1]) * (m[2] === 'grad' ? 0.9 : m[2] === 'rad' ? 180 / Math.PI : 1);
    const n = ((deg % 360) + 360) % 360;
    return ((Math.round(n / 90) % 4) * 90) as 0 | 90 | 180 | 270;
  }

  /**
   * 詰め込み (overflow="condense" と axf:overflow-condense。アンテナハウスの拡張)。アンテナハウスの公開の説明
   * (https://www.antenna.co.jp/AHF/help/ja/ahf-ext.html の overflow (オーバーフローの拡張)・axf:overflow-condense・
   * axf:overflow-condense-limit-font-size・axf:overflow-condense-limit-line-height) のとおり: overflow="condense" のとき、axf:overflow-condense
   * (初期値 auto。継承する。ただし none は継承しない) の方法で、はみ出す中身を領域に詰め込む。値は font-size・font-stretch・line-height・
   * letter-spacing の並び (前のもので収まらなければ次)、auto (ブロックの詰め込みでは font-size)、none。中で絶対の値を書いた字の大きさは変えない。
   * 下限は axf:overflow-condense-limit-font-size (<length>)・-limit-line-height (<number>。字の大きさに対する比) で、初期値の none は 0。
   * どれも継承する (textStyle が ctx.condense に載せる)。下限の後ろの visible・hidden・error-if-overflow・repeat は、下限でも収まらないときの
   * 扱い (次の方法があれば無視)。hidden・error-if-overflow は切り抜く (overflow の hidden・error-if-overflow と同じ。§7.21.2)。repeat は未対応。
   * overflow="condense" は標準の属性に足された値なので、互換モード (--compat antenna) のときだけ読む。読むのは fo:block-container
   * (ブロックの詰め込み) の font-size・line-height だけで、ほか (fo:inline-container の詰め込み・縦書き・font-stretch・letter-spacing) は
   * 未対応として知らせる
   */
  private condenseOf(el: XEl, ctx: Ctx, horizontal: boolean): LBlockContainer['condense'] | undefined {
    if (this.attr(el, 'overflow') !== 'condense') return undefined;
    if (this.spec) {
      this.miss(msg('overflow="condense" (--compat antenna のときだけ解釈する値)', 'overflow="condense" (a value read only with --compat antenna)'));
      return undefined;
    }
    if (this.name(el) !== 'block-container' || !horizontal) {
      this.miss(horizontal ? `overflow:condense (fo:${this.name(el)})` : msg(`overflow:condense (fo:${this.name(el)}、縦書き)`, `overflow:condense (fo:${this.name(el)}, vertical writing)`));
      return undefined;
    }
    const raw = ctx.condense?.methods ?? 'auto';
    if (raw === 'none') return undefined;
    const written = raw === 'auto' ? ['font-size'] : raw.split(/[\t\n\r ]+/);
    const methods: Array<'font-size' | 'line-height'> = [];
    for (const t of written) {
      if (t === 'font-size' || t === 'line-height') methods.push(t);
      else this.miss(`axf:overflow-condense="${t}"`);
    }
    if (!methods.length) return undefined;
    const fs = ctx.fontSize;
    const lf = ctx.condense?.limFs;
    const ll = ctx.condense?.limLh;
    const minFontSize = lf?.v;
    const minLineHeight = ll?.pt ?? (ll?.ratio !== undefined ? ll.ratio * fs : undefined);
    // 下限でも収まらないときの扱いは、最後に試す方法の下限の後ろの語 (次の方法があれば無視する)
    const last = written[written.length - 1];
    const act = last === 'font-size' ? lf?.act : last === 'line-height' ? ll?.act : undefined;
    const mh = trimXmlOpt(this.attrInh(el, 'max-height'));
    const pct = mh ? /^([\d.]+)%$/.exec(mh) : null;
    const maxBlock = mh && !pct && mh !== 'none' && mh !== 'auto' ? this.len(mh, fs, ctx.cbH) : pct && ctx.cbH !== undefined ? (ctx.cbH * parseFloat(pct[1])) / 100 : undefined;
    return {
      methods,
      ...(maxBlock !== undefined ? { maxBlock } : pct ? { maxBlockPct: parseFloat(pct[1]) / 100 } : {}),
      ...(minFontSize ? { minFontSize } : {}),
      ...(minLineHeight ? { minLineHeight } : {}),
      ...(act === 'hidden' || act === 'error-if-overflow' ? { clip: true } : {}),
    };
  }

  /**
   * 詰め込みの性質 (axf:overflow-condense・-limit-font-size・-limit-line-height。どれも継承される) の、この要素での値 (ctx.condense)。
   * 書いていなければ親の値 (axf:overflow-condense の none は受け継がない)。字の大きさの下限は、書いた要素の字の大きさ fs で長さにして受け継ぐ
   */
  /**
   * 圏点の性質 (アンテナハウスの拡張 axf:text-emphasis-style・-position・-skip・-font-size・-color。どれも継承される。どのモードでも読む)。
   * 中身は製品の公開の説明 (AH Formatter のオンラインマニュアル「拡張仕様」の圏点の節、2026-11-29 取得) に合わせる:
   *  - style は CSS Text Decoration 3 §3.1 と同じ値 (filled・open と dot・circle・double-circle・triangle・sesame、または文字列)。形を書かなければ、
   *    横書きは circle、縦書きは sesame。文字列は最初の書記素クラスタだけを使う (HTML の text-emphasis-style と同じ。長い文字列を字ごとに
   *    付けて、組む字の数を膨らませない)
   *  - position は before (初期値)・after。行の並ぶ向きの前・後ろの側
   *  - skip の初期値は spaces (空白だけを除く。CSS の初期値 spaces punctuation と違う)。punctuation・symbols・narrow (幅の広くない字) も読む
   *  - font-size は、数なら親文字の文字の大きさに対する比 (初期値 0.5)、長さ・パーセント値ならその大きさ
   * axf:text-emphasis-offset・-font-family・-font-style・-font-weight・-font-stretch は読まず、未対応の属性として数える
   */
  private emphasisInherited(el: XEl, ctx: Ctx, wm: WritingMode, fs: number): Ctx['emphasis'] {
    const get = (k: string) => trimXmlOpt(this.attrInh(el, `axf:text-emphasis-${k}`));
    const [style, pos, skip, size, color] = ['style', 'position', 'skip', 'font-size', 'color'].map(get);
    if (style === undefined && pos === undefined && skip === undefined && size === undefined && color === undefined) return ctx.emphasis;
    const e = { ...(ctx.emphasis ?? { mark: '', after: false, skip: 'spaces' }) };
    if (style !== undefined) {
      const v = style.toLowerCase();
      if (v === 'none') e.mark = '';
      else if (/^["']/.test(style)) e.mark = graphemeClusters(style.slice(1, -1))[0] ?? '';
      else {
        const shapes: Record<string, [string, string]> = { dot: ['•', '◦'], circle: ['●', '○'], 'double-circle': ['◉', '◎'], triangle: ['▲', '△'], sesame: ['﹅', '﹆'] };
        const ws = v.split(/[\t\n\r ]+/);
        const shape = ws.find((w) => w in shapes);
        const fill = ws.find((w) => w === 'filled' || w === 'open');
        if (ws.some((w) => !(w in shapes) && w !== 'filled' && w !== 'open') || ws.length > 2) this.miss(`axf:text-emphasis-style="${style.slice(0, 30)}"`);
        else e.mark = shapes[shape ?? (wm === 'horizontal-tb' ? 'circle' : 'sesame')][fill === 'open' ? 1 : 0];
      }
    }
    if (pos !== undefined) {
      if (pos === 'before' || pos === 'after') e.after = pos === 'after';
      else this.miss(`axf:text-emphasis-position="${pos.slice(0, 20)}"`);
    }
    if (skip !== undefined) {
      const ws = skip.toLowerCase().split(/[\t\n\r ]+/);
      if (skip === 'none' || ws.every((w) => /^(spaces|punctuation|symbols|narrow)$/.test(w))) e.skip = skip.toLowerCase();
      else this.miss(`axf:text-emphasis-skip="${skip.slice(0, 30)}"`);
    }
    if (size !== undefined) {
      const num = /^[+]?(\d+(?:\.\d*)?|\.\d+)$/.test(size) ? parseFloat(size) : undefined;
      const len = num === undefined ? this.len(size, fs) : undefined;
      const ratio = num ?? (len !== undefined && fs > 0 ? len / fs : undefined);
      if (ratio !== undefined && ratio > 0) e.scale = ratio;
      else this.miss(`axf:text-emphasis-font-size="${size.slice(0, 20)}"`);
    }
    if (color !== undefined) {
      const c = /^currentcolor$/i.test(color) ? undefined : this.color(color);
      if (c) e.color = c;
      else if (!/^currentcolor$/i.test(color)) this.miss(`axf:text-emphasis-color="${color.slice(0, 20)}"`);
      else delete e.color;
    }
    return e;
  }

  /**
   * 自動の縦中横 (アンテナハウスの拡張 axf:text-combine-horizontal。継承される。どのモードでも読む。製品の公開の説明の縦中横の節に合わせる):
   * digits N・alpha N・alphanumeric N は、N 字以下の数字・英字・英数字の続きを縦中横にする (縦書きのときだけ)。none は止める。
   * all (要素の中身の全体) は inlineElement が扱う (継承しない)。emoji は読まずに報告する
   */
  private tcyInherited(el: XEl, parent: Ctx['tcy']): Ctx['tcy'] {
    const v = trimXmlOpt(this.attrInh(el, 'axf:text-combine-horizontal'))?.toLowerCase();
    if (v === undefined || v === 'all') return parent;
    if (v === 'none') return undefined;
    const out: NonNullable<Ctx['tcy']> = {};
    const re = /(digits|alpha|alphanumeric)(?:[\t\n\r ]+(\d+))?|emoji/g;
    if (trimXml(v.replace(re, ''))) {
      this.miss(`axf:text-combine-horizontal="${v.slice(0, 30)}"`);
      return parent;
    }
    for (const m of v.matchAll(re)) {
      if (m[0] === 'emoji') {
        this.miss('axf:text-combine-horizontal="emoji"');
        continue;
      }
      // 字数を省いたときは 2 (CSS Writing Modes の text-combine-upright: digits の省略と同じ)
      const n = Math.min(parseInt(m[2] ?? '2', 10), 4);
      if (m[1] === 'digits') out.digits = n;
      else if (m[1] === 'alpha') out.alpha = n;
      else out.alnum = n;
    }
    return Object.keys(out).length ? out : undefined;
  }

  /**
   * 文字列に、自動の縦中横 (ctx.tcy。縦書きのときだけ) と圏点 (ctx.emphasis) を当てる。圏点は、HTML の text-emphasis と同じく、字ごとのルビにする
   * (CSS Text Decoration 3 §3.4: 字ごとに、記号をルビの注釈として付けたのと同じに置く)
   */
  private textDecor(kids: LInlineLevel[], ctx: Ctx, el: XEl): LInlineLevel[] {
    const em = ctx.emphasis?.mark ? ctx.emphasis : undefined;
    const tcy = ctx.wm !== 'horizontal-tb' ? ctx.tcy : undefined;
    if (!em && !tcy) return kids;
    const out: LInlineLevel[] = [];
    const skipRe = em
      ? new RegExp(
          [
            /\bspaces\b/.test(em.skip) ? '\\s' : '', // Unicode の空白: 圏点を付けない空白の字 (U+3000 も含める)
            /\bpunctuation\b/.test(em.skip) ? '\\p{P}' : '',
            /\bsymbols\b/.test(em.skip) ? '\\p{S}' : '',
            // 幅の広くない字: 東アジアの幅の広い字 (UAX #11 の W・F のおもな範囲) のほか
            /\bnarrow\b/.test(em.skip) ? '[^\\u1100-\\u115F\\u2E80-\\uA4CF\\uAC00-\\uD7A3\\uF900-\\uFAFF\\uFE30-\\uFE4F\\uFF00-\\uFF60\\uFFE0-\\uFFE6\\u{20000}-\\u{3FFFD}]' : '',
          ]
            .filter(Boolean)
            .join('|') || '(?!)',
          'u',
        )
      : undefined;
    const marks: LRuby[] = [];
    const pushText = (t: string) => {
      if (!em) return void out.push(t);
      let buf = '';
      for (const ch of graphemeClusters(t)) {
        if (skipRe!.test(ch)) {
          buf += ch;
          continue;
        }
        if (buf) out.push(buf);
        buf = '';
        const r: LRuby = em.after ? { type: 'ruby', baseText: ch, rubyText: '', rubyTextUnder: em.mark } : { type: 'ruby', baseText: ch, rubyText: em.mark };
        if (em.color) {
          if (em.after) r.rubyColorUnder = em.color;
          else r.rubyColor = em.color;
        }
        if (em.scale !== undefined && Math.abs(em.scale - 0.5) > 1e-6) r.rubyScale = em.scale;
        marks.push(r);
        out.push(r);
      }
      if (buf) out.push(buf);
    };
    for (const k of kids) {
      if (typeof k !== 'string') {
        out.push(k);
        continue;
      }
      if (!tcy) {
        pushText(k);
        continue;
      }
      // 縦中横にする英数字の続き (前後が英数字でない所で切る)
      let last = 0;
      for (const m of k.matchAll(/[0-9A-Za-z]+/g)) {
        const run = m[0];
        const parts: Array<{ s: string; tcy: boolean }> = [];
        if (tcy.alnum && run.length <= tcy.alnum) parts.push({ s: run, tcy: true });
        else
          for (const p of run.match(/[0-9]+|[A-Za-z]+/g) ?? []) {
            const lim = /^[0-9]/.test(p) ? tcy.digits : tcy.alpha;
            // 数字と英字の境目で切った続きは、隣が英数字なので縦中横にしない (英数字の続きの全体を見る alphanumeric の指定だけが当たる)
            parts.push({ s: p, tcy: !!lim && p.length <= lim && p.length === run.length });
          }
        if (!parts.some((p) => p.tcy)) continue;
        pushText(k.slice(last, m.index));
        for (const p of parts) {
          if (p.tcy) out.push({ type: 'tate-chu-yoko', text: p.s, fit: true });
          else pushText(p.s);
        }
        last = m.index! + run.length;
      }
      pushText(k.slice(last));
    }
    // タグ付き PDF: 圏点の親文字は、まわりの構造の字のまま、記号は飾り (Artifact)
    if (this.sb && marks.length) {
      const parent = this.sb.st(el);
      for (const r of marks) this.sb.ruby(r, parent, 0, true);
    }
    return out.filter((x) => x !== '');
  }

  private condenseInherited(el: XEl, parent: Ctx['condense'], fs: number): Ctx['condense'] {
    let out = parent?.methods === 'none' ? { ...parent, methods: undefined } : parent;
    const m = this.attrInh(el, 'axf:overflow-condense');
    if (m !== undefined) out = { ...out, methods: trimXml(m).toLowerCase() };
    /** 値の頭と、後ろの語 (visible・hidden・error-if-overflow・repeat)。知らない語・repeat は知らせる */
    const split = (k: string): { head: string; act?: string } | undefined => {
      const v = this.attrInh(el, k);
      if (v === undefined) return undefined;
      const [head = '', act] = trimXml(v).split(/[\t\n\r ]+/);
      if (act !== undefined && !['visible', 'hidden', 'error-if-overflow'].includes(act)) this.miss(`${k}="${trimXml(v).slice(0, 30)}"`);
      return { head, ...(act === 'hidden' || act === 'error-if-overflow' ? { act } : {}) };
    };
    const f = split('axf:overflow-condense-limit-font-size');
    if (f) {
      const v = f.head === 'none' ? undefined : this.len(f.head, fs);
      if (v === undefined && f.head !== 'none') this.miss(`axf:overflow-condense-limit-font-size="${f.head.slice(0, 20)}"`);
      // 0 未満は 0 (説明のとおり)。0 は none と同じ
      out = { ...out, limFs: { ...(v !== undefined && v > 0 ? { v } : {}), ...(f.act ? { act: f.act } : {}) } };
    }
    const l = split('axf:overflow-condense-limit-line-height');
    if (l) {
      // <number> は字の大きさに対する比 (使う所の字の大きさを掛ける)。長さを書いたときは、その長さ
      const num = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(l.head) ? parseFloat(l.head) : undefined;
      const pt = num === undefined && l.head !== 'none' ? this.len(l.head, fs) : undefined;
      if (num === undefined && pt === undefined && l.head !== 'none') this.miss(`axf:overflow-condense-limit-line-height="${l.head.slice(0, 20)}"`);
      out = { ...out, limLh: { ...(num !== undefined && num > 0 ? { ratio: num } : {}), ...(pt !== undefined && pt > 0 ? { pt } : {}), ...(l.act ? { act: l.act } : {}) } };
    }
    return out;
  }

  // ── 長さ・色 ──
  /** lh の単位の基準 (いま読んでいる要素の行の高さ。互換モードだけ。textStyle が決め、children を抜けると戻る) */
  private lenLh?: number;
  /** gr の長さを報告しない間 (段組の領域の全体を基準にする float の中身。LFloat.spanGr) */
  private grWidthOk = false;

  len(v: string | undefined, fs: number, pct?: number, lh?: number): number | undefined {
    if (!v) return undefined;
    // §5.9 の式 (演算子の優先順位・括弧・数の関数) として評価する。lh (行の高さ。XSL 1.1 §5.9.13 に無い単位で、アンテナハウスが読む) は、
    // 互換モードのときだけ読む (呼び出しが基準を渡さなければ、いまの要素の行の高さ)
    const useLh = this.spec ? undefined : (lh ?? this.lenLh);
    // dcem (アンテナハウスの拡張の単位: ドロップキャップの字の大きさ) も、標準の性質の値では互換モードのときだけ読む。ドロップキャップの
    // 字の大きさは組むときに決まるので、ここでは基準の字の大きさを em にする (製品の公開の説明の、単位の節: 基準の無い所の dcem の扱い)。
    // ドロップキャップを置くブロックの text-indent は、initialLettersOf が、字の大きさの倍数のまま読み直す
    const r = evalLength(trimXml(v), { fs, ...(pct !== undefined ? { pct } : {}), ...(useLh !== undefined ? { lh: useLh } : {}), ...(this.spec ? {} : { dcem: fs }) });
    // 読めない性質の値の関数 (§5.10.4 の from-parent など) は、黙って捨てずに報告する
    if (r === undefined) {
      const fn = /\b(from-parent|inherited-property-value|from-nearest-specified-value|from-table-column|merge-property-values)[\t\n\r ]*\(/.exec(v);
      if (fn) this.miss(`function:${fn[1]}()`);
      // XSL 1.1 §5.9.13 に無い単位 (CSS の rem・ch・vw、アンテナハウスの q・jpt など) の長さも、黙って捨てずに報告する
      const unit = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)([a-z]+)$/i.exec(trimXml(v));
      if (this.spec && /\ddcem\b/i.test(v)) this.miss(msg(`単位 dcem (長さ "${trimXml(v).slice(0, 20)}"。--compat antenna のときだけ解釈する値)`, `unit dcem (length "${trimXml(v).slice(0, 20)}"; a value read only with --compat antenna)`));
      else if (unit && this.spec && unit[1].toLowerCase() === 'lh') this.miss(msg(`単位 lh (長さ "${trimXml(v).slice(0, 20)}"。--compat antenna のときだけ解釈する値)`, `unit lh (length "${trimXml(v).slice(0, 20)}"; a value read only with --compat antenna)`));
      else if (unit && !(this.grWidthOk && unit[1].toLowerCase() === 'gr')) this.miss(msg(`単位 ${unit[1].toLowerCase()} (長さ "${trimXml(v).slice(0, 20)}")`, `unit ${unit[1].toLowerCase()} (length "${trimXml(v).slice(0, 20)}")`));
    }
    return r;
  }

  /**
   * start-indent・end-indent の属性の値。仕様モードでは、値の中の from-parent() と inherited-property-value() を、親の計算値
   * (Ctx の startIndent・endIndent。いまの参照領域の端からの字下げ) に置き換えて、長さの式として読めるようにする
   * (XSL 1.1 §5.10.4: from-parent(NCName) は親の計算値、引数を省くと、その式を書いた性質。inherited-property-value() は、
   * 継承される性質では親の計算値と同じ。start-indent・end-indent は継承される (§7.11.7・§7.11.8))。
   * 互換モードは従来どおり読まない (len() が警告に出す。リストの本体の中の Ctx の字下げが仕様の基準と違うため、読むと位置が変わる)
   */
  private indentAttr(el: XEl, k: 'start-indent' | 'end-indent', parent: Ctx): string | undefined {
    const v = this.attr(el, k);
    if (v === undefined || !this.spec) return v;
    return v.replace(/\b(?:from-parent|inherited-property-value)\([\t\n\r ]*([a-z-]*)[\t\n\r ]*\)/g, (all, name: string) => {
      const prop = name || k;
      if (prop === 'start-indent') return `(${parent.startIndent}pt)`;
      if (prop === 'end-indent') return `(${parent.endIndent}pt)`;
      return all;
    });
  }

  /**
   * 寸法の下限・上限の指定 (属性の値)。絶対の min-height・max-height・min-width・max-width (§7.15.8〜§7.15.11) は、書字方向で
   * block-progression-dimension か inline-progression-dimension の .minimum・.maximum に当たる (XSL 1.1 §5.3.3: block の進む向きが
   * 上下なら height の組が block、width の組が inline。左右なら逆)。絶対の指定があればそれを使い、無ければ相対の成分。
   * max-* の none は上限なし (§5.3.3 の対応の表: max-height が none なら、block-progression-dimension.maximum を auto に戻す)
   */
  private dimLimit(el: XEl, wm: WritingMode, axis: 'inline' | 'block', which: 'minimum' | 'maximum'): string | undefined {
    const abs = this.attrInh(el, `${which === 'minimum' ? 'min' : 'max'}-${(wm === 'horizontal-tb') === (axis === 'block') ? 'height' : 'width'}`);
    if (abs !== undefined) return abs === 'none' || abs === 'auto' ? undefined : abs;
    return this.attr(el, `${axis}-progression-dimension.${which}`);
  }

  /** 包含ブロックの inline 方向の寸法 (百分率の基準) */
  private cbW(ctx: Ctx): number | undefined {
    return ctx.cbW ?? ctx.width;
  }

  /** その要素の行の高さ (pt。lh 単位の基準) */
  private lineHeightOf(ctx: Ctx): number {
    return ctx.inh?.lineHeightPt ?? (ctx.inh?.lineHeight ?? this.defaultLineHeight) * ctx.fontSize;
  }

  color(v: string | undefined): string | undefined {
    if (!v) return undefined;
    const s = trimXml(v);
    if (s === 'transparent' || s === 'none' || s === '') return undefined;
    // inherit は親の値 (値を設定しなければ継承される)。未対応の色として報告しない
    if (s === 'inherit') return undefined;
    // rgb-icc(r,g,b,#profile,成分...): #CMYK プロファイルなら CMYK 値をそのまま使う (印刷向け)。それ以外は代替 RGB を使う
    const icc = /^rgb-icc\(([^)]*)\)$/i.exec(s);
    if (icc) {
      const p = icc[1].split(',').map((x) => trimXml(x));
      // fo:color-profile で宣言したプロファイルの名前 (XSL 1.1 §5.10.2・§6.4.4): 成分をそのプロファイルの色空間の値として、PDF で ICCBased の色空間に書く。
      // プロファイルが使えなければ、始めの 3 つの sRGB の値で描く (§6.4.4)。成分の数がプロファイルの色空間と合うかは、PDF を書くときに確かめる
      const prof = p.length >= 5 ? this.colorProfiles.get(p[3]) : undefined;
      const fallback = rgbOf(p);
      if (prof && fallback) {
        const comps = p.slice(4).map(Number);
        if (comps.every((x) => Number.isFinite(x))) {
          if (!prof.used) {
            prof.used = true;
            if (!prof.src.startsWith('data:')) (this.report.colorProfiles ??= []).push(prof.src);
          }
          return iccColor(prof.src, prof.intent, fallback, comps);
        }
      }
      if (/^#?cmyk$/i.test(p[3] ?? '') && p.length >= 8) return `cmyk(${p.slice(4, 8).join(',')})`;
      // 特色 (アンテナハウスの #Separation): 使う人が渡した特色の値があれば、特色にする
      if (/^#separation$/i.test(p[3] ?? '') && p.length >= 5) {
        const name = p[4].replace(/^["']|["']$/g, '');
        const sp = this.opts.spotColors?.[name];
        const tint = p.length >= 6 ? parseFloat(p[p.length - 1]) : 1;
        // 代わりの RGB は、特色の値が無いときの色 (下の rgb(…)。濃度は掛けない) と同じもの。立体の罫線の明暗の色はこれから作る
        const alt = rgbOf(p);
        if (sp) return spotColor(name, Number.isFinite(tint) ? tint : 1, sp, alt);
      }
      const ch = rgbOf(p);
      if (ch) return `rgb(${ch.map((x) => Math.min(255, Math.max(0, Math.round(x)))).join(',')})`;
    }
    if (/^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgb\(|cmyk\()/i.test(s) || isColorName(s)) return s;
    // hsl()・hsla() (アンテナハウスの拡張。XSL 1.1 §5.10.2 の色の関数には無い): 互換の指定 (--compat antenna。XSL-FO の既定) のときだけ読む
    if (/^hsla?\(/i.test(s)) {
      if (this.spec) {
        this.miss(msg(`color:${s.slice(0, 20)} (--compat antenna のときだけ解釈する値)`, `color:${s.slice(0, 20)} (a value read only with --compat antenna)`));
        return undefined;
      }
      const c = ahHslColor(s);
      if (c) return c;
    }
    this.miss(`color:${s.slice(0, 20)}`);
    return undefined;
  }

  // ───────────────────────── ルート ─────────────────────────

  /**
   * retrieve-marker ごとに、同じ class の marker の中身を、retrieve-marker の位置の文脈 (祖先の性質) で読み直す (§6.13.6 Trait Derivation)。
   * marker 自身とその祖先の性質は引き継がない (§6.13.5 の注)
   */
  private resolveMarkerVariants() {
    // 回す範囲は先に控える (読み直しの途中で retrieves・markerEls が増えても、回す数は変わらない)
    const retrieves = this.retrieves.slice();
    const markers = this.markerEls.slice();
    for (const { r, ctx } of retrieves) {
      const variants: Record<number, Array<LBlockLevel | LInlineLevel>> = {};
      for (const { el, mk } of markers) if (mk.className === r.className && mk.key !== undefined) variants[mk.key] = this.markerChildren(el, ctx);
      if (Object.keys(variants).length) r.variants = variants;
    }
  }
  /**
   * fo:initial-property-set (XSL 1.1 §6.6.4): ブロックの最初の行に入った子を、この要素の書式の fo:inline で包んだものとして組む (Trait Derivation)。
   * ブロックの最初の行内の並び (最初の fo:marker の後ろから、最初のブロックの子の前まで) を、最初の行にだけ書式を当てる inline (LInline.firstLine。
   * CSS の ::first-line と同じ受け皿) で包む。当てるのは、字の書式 (書体・大きさ・太さ・傾き・幅、color、letter-spacing、word-spacing、
   * text-decoration) と background-color。
   * text-transform と font-variant は、読み込みのときに字を置き換えて作るので、最初の行にだけは当てられない。line-height は、行内の要素の
   * line-height を行の高さに数える受け皿が組版に無い。罫線・余白 (行の途中で終わる箱)・相対位置・text-shadow・score-spaces とともに、読まずに報告する。em の長さは、ブロックの字の大きさが基準 (子が自分で持つ em の値は、
   * 最初の行でもブロックの字の大きさが基準のまま)
   */
  private firstLineOf(blk: LBlock, ips: XEl, ctx: Ctx) {
    const kids = blk.children;
    const typeOf = (k: LBlockLevel | LInlineLevel | undefined) => (k === undefined ? undefined : typeof k === 'string' ? 'text' : (k as { type: string }).type);
    let a = 0;
    while (typeOf(kids[a]) === 'marker') a++;
    let b = a;
    const blockish = (k: LBlockLevel | LInlineLevel) => ['block', 'table', 'block-container', 'float', 'marker', 'retrieve-marker', 'retrieve-table-marker'].includes(typeOf(k)!);
    while (b < kids.length && !blockish(kids[b])) b++;
    // 最初の行内の並びが無い (ブロックの子から始まる)
    if (b === a) return;
    // 並びを分けない子 (回り込み・絶対配置の箱) が途中にあると、並びの全体を 1 つの inline で包めない
    const next = kids[b] as { type?: string; absolutePosition?: boolean } | undefined;
    if (next && (next.type === 'float' || next.type === 'marker' || (next.type === 'block-container' && next.absolutePosition))) {
      this.miss(msg('fo:initial-property-set (最初の行の並びの途中に fo:float・絶対配置のボックスがある)', 'fo:initial-property-set (an fo:float or absolutely positioned box within the first line)'));
      return;
    }
    const has = (k: string) => {
      this.markAsked(ips, k);
      return ips.hasAttribute?.(k) ?? this.attr(ips, k) !== undefined;
    };
    for (const k of ['text-transform', 'font-variant', 'line-height', 'text-shadow', 'score-spaces', 'relative-position', 'position']) if (has(k)) this.miss(`${k} (fo:initial-property-set)`);
    const names = Array.from(ips.attributes ?? []).map((x) => x.name);
    // 下で報告する罫線・余白・背景の属性は、読まずに捨てた属性として重ねて報告しない
    for (const k of names) if (/^(border|padding)(-|$)/.test(k) || /^background(-(image|repeat|position|attachment)|$)/.test(k)) this.markAsked(ips, k);
    if (names.some((k) => /^border(-|$)/.test(k))) this.miss('border (fo:initial-property-set)');
    if (names.some((k) => /^padding(-|$)/.test(k))) this.miss('padding (fo:initial-property-set)');
    if (names.some((k) => /^background-(image|repeat|position|attachment)/.test(k) || k === 'background')) this.miss('background-image (fo:initial-property-set)');
    const { style, ctx: c2 } = this.textStyle(ips, { ...ctx, textTransform: undefined, smallCaps: undefined } as Ctx);
    const wrap: LInline = { type: 'inline', firstLine: true, children: kids.slice(a, b) as LInlineLevel[] };
    const st = style as Record<string, unknown>;
    for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'color', 'letterSpacing', 'letterSpacingStretch', 'letterSpacingShrink', 'fixedLetterSpacing', 'xslLetterSpacing', 'wordSpacing', 'textDecoration'])
      if (st[k] !== undefined) (wrap as unknown as Record<string, unknown>)[k] = st[k];
    const bg = c2.hidden ? undefined : this.color(this.attr(ips, 'background-color'));
    if (bg) wrap.backgroundColor = bg;
    kids.splice(a, b - a, wrap);
  }

  /**
   * ドロップキャップの性質 (axf:initial-letters-* の、axf:initial-letters 以外のもの) を、祖先の値に重ねる。アンテナハウスの公開の説明
   * (ahf-ext.html のドロップキャップの節) では、どれも Inherited: yes で、fo:block に書く
   */
  private initialLettersInherited(n: XEl, ctx: Ctx): Record<string, string> | undefined {
    let out = ctx.initialLetters;
    let own = false;
    for (const k of IL_INHERITED) {
      const v = trimXmlOpt(this.attr(n, `axf:initial-letters-${k}`));
      if (v === undefined || v === 'inherit' || v === '') continue;
      if (!own) out = { ...(out ?? {}) };
      own = true;
      out![k] = v;
    }
    return out;
  }

  /**
   * axf:initial-letters の値 (アンテナハウスの拡張。製品の公開の説明の、axf:initial-letters の値の節)。normal か、字の大きさ (数か長さ)・
   * 沈める行の数 (整数か drop・raise)・その後ろの字下げ (adjacent か整数) を並べたもの:
   *  - <number>: 字の大きさを行の数で (1 未満は無効)。<length>: 字の大きさを長さで (dcem は使えない。1 行に満たないかは組むときに見る)
   *  - <integer>: 沈める行の数 (0・省略は、行の数の小数を切り捨てた数: sink 0 で渡す)。drop は省略と同じ、raise は 1
   *  - adjacent: ブロックの終わりまで字下げする (Infinity)。<integer2>: 字の行の後ろの、さらに字下げする行の数
   * 読めない値は undefined
   */
  private parseInitialLetters(v: string, fs: number): { size: number; length?: number; sink: number; adjacent?: number } | undefined {
    if (/dcem/i.test(v)) return undefined;
    const toks = v.split(/[\t\n\r ]+/);
    let i = 0;
    let kw: string | undefined;
    if (toks[i] === 'drop' || toks[i] === 'raise') kw = toks[i++];
    const t = toks[i++];
    if (t === undefined) return undefined;
    let size = 0;
    let length: number | undefined;
    if (/^(\d+(\.\d*)?|\.\d+)$/.test(t)) {
      size = parseFloat(t);
      if (!(size >= 1)) return undefined;
    } else {
      length = this.ilLength(t, fs)?.pt;
      if (length === undefined || !(length > 0)) return undefined;
    }
    if (!kw && (toks[i] === 'drop' || toks[i] === 'raise')) kw = toks[i++];
    let sink = kw === 'raise' ? 1 : 0;
    if (!kw && /^\d+$/.test(toks[i] ?? '')) sink = parseInt(toks[i++], 10);
    let adjacent: number | undefined;
    if (toks[i] === 'adjacent') {
      adjacent = Infinity;
      i++;
    } else if (/^\d+$/.test(toks[i] ?? '')) adjacent = parseInt(toks[i++], 10);
    if (i < toks.length) return undefined;
    return { size, ...(length !== undefined ? { length } : {}), sink, ...(adjacent ? { adjacent } : {}) };
  }

  /** 長さの式を、pt と dcem (ドロップキャップの字の大きさ) の倍数に分けて読む (式は dcem について 1 次なので、dcem を 0 と 1 にして 2 度評価する) */
  private dcemLength(v: string, fs: number, pct?: number): { pt: number; dcem: number } | undefined {
    const o = { fs, ...(pct !== undefined ? { pct } : {}), ...(this.spec ? {} : this.lenLh !== undefined ? { lh: this.lenLh } : {}) };
    const a = evalLength(trimXml(v), { ...o, dcem: 0 });
    const b = evalLength(trimXml(v), { ...o, dcem: 1 });
    return a === undefined || b === undefined ? undefined : { pt: a, dcem: b - a };
  }

  /**
   * ドロップキャップの性質 (axf:initial-letters と axf:initial-letters-*) の長さ。接頭辞の付いた拡張の性質なので、値の中の dcem
   * (字の大きさ) と ic (和文の字の送り。1em とみなす) は、どのモードでも読む。lh は、ほかの長さと同じく互換モードだけ
   */
  private ilLength(v: string, fs: number, pct?: number): { pt: number; dcem: number } | undefined {
    const o = { fs, ic: fs, ...(pct !== undefined ? { pct } : {}), ...(this.spec ? {} : this.lenLh !== undefined ? { lh: this.lenLh } : {}) };
    const a = evalLength(trimXml(v), { ...o, dcem: 0 });
    const b = evalLength(trimXml(v), { ...o, dcem: 1 });
    return a === undefined || b === undefined ? undefined : { pt: a, dcem: b - a };
  }

  /**
   * ドロップキャップ (アンテナハウスの拡張 axf:initial-letters。製品の公開の説明 ahf-ext.html のドロップキャップの節と、サンプル FO 集の
   * axf-initial-letters-1 に合わせる)。ブロックの最初の字 (前後の約物を含む。CSS の ::first-letter と同じ選び方) か、最初の画像を、
   * 数行の高さの字にして、行の頭に置き、続く行をその横に回り込ませる。CSS の initial-letter (CSS Inline 3 §7) と同じ受け皿
   * (LFloat.initialLetter) に写し、組版エンジンの同じ仕組みで組む。CSS と違う所 (製品の説明・見本に合わせる):
   *  - 最初の字は、子を辿って最初の字から選ぶ (中の fo:block にも入る)。その前に、axf:initial-letters を書いた fo:block・fo:block 以外の
   *    ブロックの要素・fo:inline-container・fo:bidi-override・ページ番号などがあれば、何もしない。text-align が start・left・justify 以外でも何もしない
   *  - オランダ語 (xml:lang="nl") の語頭の IJ は、2 字とも最初の字にする (CSS 2.1 §5.12.2 の ::first-letter の注と同じ)
   *  - 最初が画像なら、画像を字の代わりにする (画像の大きさの指定は使わず、高さを字と同じ範囲にする)
   *  - 字の大きさを長さでも書ける。沈める行の数の後ろに adjacent・<integer2> (字の行の後ろも字下げする)
   *  - ブロックの text-indent は、字の箱をずらす量にする (最初の行の字下げにしない)。dcem (字の大きさの単位) で書ける (互換モード)
   *  - axf:initial-letters-end-indent (字の後ろの行ごとの空き)・-first-line-head-height (x-height に合わせる)・-width・-text-align・
   *    -color・-leading-punctuation="hide"・-leading-punctuation-position="hang"
   * 対応していない値 (先行する約物の大きさ・色・食い込ませ・ずらし、axf:initial-letters-start-intrusion="first-line"、ルビの最初の字) は報告する
   */
  private initialLettersOf(n: XEl, blk: LBlock, ctx: Ctx) {
    const raw = trimXmlOpt(this.attr(n, 'axf:initial-letters'));
    if (!raw || raw === 'normal' || raw === 'inherit') return;
    const fs = ctx.fontSize;
    const spec = this.parseInitialLetters(raw, fs);
    if (!spec) {
      this.miss(`axf:initial-letters="${raw.slice(0, 30)}"`);
      return;
    }
    // 揃えが行の頭の側 (start・left) か両端揃え (justify) のブロックだけで働く (製品の公開の説明の、ドロップキャップの節の注意)
    if (blk.textAlign !== undefined && blk.textAlign !== 'start' && blk.textAlign !== 'justify') return;
    // list・i: 字 (画像) のある並びと位置。outer: 字を包む行内の要素 (chain) の、いちばん外のものの、ブロックの子の並びでの位置
    type Pos = { list: Array<LBlockLevel | LInlineLevel>; i: number };
    type Hit = Pos & { host: LBlock; chain: LInline[]; outer: Pos };
    const find = (list: Array<LBlockLevel | LInlineLevel>, host: LBlock, chain: LInline[], outer?: Pos): Hit | 'stop' | undefined => {
      for (let i = 0; i < list.length; i++) {
        const k = list[i];
        if (typeof k === 'string') {
          if (!trimXml(k)) continue;
          return { list, i, host, chain, outer: outer ?? { list, i } };
        }
        if (k.type === 'inline') {
          if (k.unicodeBidi === 'bidi-override') return 'stop';
          const r = find(k.children as Array<LBlockLevel | LInlineLevel>, host, [...chain, k], outer ?? { list, i });
          if (r) return r;
          continue;
        }
        if (k.type === 'image') return { list, i, host, chain, outer: outer ?? { list, i } };
        // 中の fo:block (axf:initial-letters を書いていないもの) にも入る。書いたもの (字を置いた後の float がある) の中では何もしない
        if (k.type === 'block') {
          const r = find(k.children, k, []);
          if (r) return r;
          continue;
        }
        if (k.type === 'marker') continue;
        // 字より前の fo:float は飛ばす (字の前にアンカーのある float は、字の行の頭の側に置かれる)
        if (k.type === 'float' && !k.initialLetter) continue;
        if (k.type === 'ruby') this.miss(msg('axf:initial-letters (最初の文字がルビ)', 'axf:initial-letters (the first letter is ruby)'));
        return 'stop';
      }
      return undefined;
    };
    const hit = find(blk.children, blk, []);
    if (!hit || hit === 'stop') return;
    const il = ctx.initialLetters ?? {};
    const k = hit.list[hit.i];
    let content: LInlineLevel;
    let before = '';
    let lead = '';
    let after: string | undefined;
    let nextSmallCaps = false;
    if (typeof k === 'string') {
      const m = firstLetterOf(k);
      if (!m) return;
      before = m[0];
      let letter = m[1];
      let rest = k.slice(m[0].length + m[1].length);
      // オランダ語の語頭の IJ (CSS 2.1 §5.12.2: 語頭の ij の 2 字は、
      // どちらも :first-letter の中に入れる)
      if (/^nl\b/i.test(ctx.lang ?? '') && /[Ii]$/.test(letter) && /^[Jj]/.test(rest)) {
        letter += rest[0];
        rest = rest.slice(1);
      }
      lead = /^[\p{Ps}\p{Pi}\p{Po}\s]*/u.exec(letter)![0]; // Unicode の空白: 先頭の字の前の約物と空白の字 (U+3000 も含める)
      // 先行する約物 (axf:initial-letters-leading-punctuation): hide は描かない。<length>・<color> (約物の大きさ・色) は対応していない
      const lp = il['leading-punctuation'];
      if (lead && lp === 'hide') {
        letter = letter.slice(lead.length);
        lead = '';
      } else if (lead && lp && lp !== 'normal') this.miss(`axf:initial-letters-leading-punctuation="${lp.slice(0, 30)}"`);
      // 字と続く内容の間の空白は消す (続く行の頭を、字の箱の後ろにそろえる)
      after = rest.replace(/^[ \t\n\r\f]+/, '');
      nextSmallCaps = /^\p{Ll}/u.test(after) && hit.chain.some((c) => c.smallCaps === 'small');
      content = letter;
    } else {
      // 画像: 画像に書いた幅・高さ・拡大縮小の性質は読まず、組むときに、字と同じ範囲の高さに合わせる (製品の公開の説明の、ドロップキャップの節)
      const img = { ...(k as LImage) };
      for (const key of ['width', 'height', 'widthScale', 'heightScale', 'viewport', 'percentSize', 'fit', 'fitPosition', 'fitLimit', 'scaling', 'alignmentBaseline'] as const) delete img[key];
      content = img;
      const nx = hit.list[hit.i + 1];
      if (typeof nx === 'string') {
        const t = nx.replace(/^[ \t\n\r\f]+/, '');
        if (t) hit.list[hit.i + 1] = t;
        else hit.list.splice(hit.i + 1, 1);
      }
    }
    // 字の高さを合わせる位置 (axf:initial-letters-first-line-head-height。初期値 auto): auto は、字の次の字が同じ要素の small-caps の小文字で、
    // 字の大きさ (単位の無い行の数) と沈める行の数が等しいときに x-height、ほかは cap-height
    const hh = il['first-line-head-height'] ?? 'auto';
    const sinkEq = spec.length === undefined && (spec.sink || Math.floor(spec.size)) === spec.size;
    const xHeight = hh === 'x-height' || (hh === 'auto' && nextSmallCaps && sinkEq);
    if (hh !== 'auto' && hh !== 'x-height' && hh !== 'cap-height') this.miss(`axf:initial-letters-first-line-head-height="${hh.slice(0, 30)}"`);
    // 字の箱のずらし: 字を置くブロックの text-indent (dcem は互換モードだけ。仕様モードでは len() が報告して、読まない)
    let shift: { pt: number; dcem: number } | undefined;
    const tiRaw = hit.host === blk ? this.attr(n, 'text-indent') : undefined;
    if (tiRaw && !this.spec && /dcem/i.test(tiRaw)) shift = this.dcemLength(tiRaw, fs, this.cbW(ctx));
    else if (hit.host.textIndent) shift = { pt: hit.host.textIndent, dcem: 0 };
    if (shift || hit.host.textIndent) hit.host.textIndent = 0;
    // 字の後ろの空き (行ごと。dcem はどのモードでも読む: 拡張の性質の値)
    let endIndent: Array<{ pt: number; dcem: number }> | undefined;
    const eiRaw = il['end-indent'];
    if (eiRaw) {
      const parts = splitOutsideParens(eiRaw).map((p) => this.ilLength(p, fs));
      const whole = parts.some((p) => !p) ? this.ilLength(eiRaw, fs) : undefined;
      if (parts.every((p) => p)) endIndent = parts as Array<{ pt: number; dcem: number }>;
      else if (whole) endIndent = [whole];
      else this.miss(`axf:initial-letters-end-indent="${eiRaw.slice(0, 30)}"`);
      if (endIndent && endIndent.every((e) => !e.pt && !e.dcem)) endIndent = undefined;
    }
    // 先行する約物の位置: hang は、約物を行の頭の外へ出す。食い込ませ (intrude)・ずらしの長さは対応していない
    const lpp = il['leading-punctuation-position'];
    const hang = !!lead && lpp === 'hang';
    if (lead && lpp && lpp !== 'normal' && lpp !== 'hang') this.miss(`axf:initial-letters-leading-punctuation-position="${lpp.slice(0, 30)}"`);
    const lps = il['leading-punctuation-shift'];
    if (lead && lps && lps !== 'normal') this.miss(`axf:initial-letters-leading-punctuation-shift="${lps.slice(0, 30)}"`);
    if (il['start-intrusion'] && il['start-intrusion'] !== 'none') this.miss(`axf:initial-letters-start-intrusion="${il['start-intrusion'].slice(0, 30)}"`);
    // 字の箱の幅 (axf:initial-letters-width。auto・長さ・包含する参照領域の幅に対する百分率。dcem・ic も読む) と、
    // その中の字の揃え (axf:initial-letters-text-align。初期値 end。幅が auto なら効かない)。dcem を含む幅は、字の大きさが決まる組版で解く
    const wRaw = il['width'];
    let width: number | undefined;
    let widthDcem: { pt: number; dcem: number } | undefined;
    if (wRaw && wRaw !== 'auto') {
      const w = this.ilLength(wRaw, fs, this.cbW(ctx));
      if (!w || (w.pt < 0 && w.dcem <= 0) || (w.dcem < 0 && w.pt <= 0)) this.miss(`axf:initial-letters-width="${wRaw.slice(0, 30)}"`);
      else if (w.dcem) widthDcem = w;
      else width = w.pt;
    }
    const taRaw = il['text-align'] ?? 'end';
    const left = taRaw === 'left' ? (ctx.rtl ? 'end' : 'start') : taRaw === 'right' ? (ctx.rtl ? 'start' : 'end') : taRaw;
    if (!['start', 'center', 'end'].includes(left)) this.miss(`axf:initial-letters-text-align="${taRaw.slice(0, 30)}"`);
    const color = il['color'] ? this.color(il['color']) : undefined;
    // 字を包む行内の要素 (fo:inline など) の字の書式は、字の箱に写す (箱は、行内の要素の外の、ブロックの子の並びに置く。組版は、
    // 回り込みをブロックの子の並びでだけ置く)
    const fromChain: Record<string, unknown> = {};
    for (const c of hit.chain) for (const key of CHAIN_STYLE) if ((c as unknown as Record<string, unknown>)[key] !== undefined) fromChain[key] = (c as unknown as Record<string, unknown>)[key];
    const inner: LBlock = {
      type: 'block',
      ...fromChain,
      textIndent: 0,
      textAlign: (width !== undefined || widthDcem) && (left === 'center' || left === 'end') ? left : 'start',
      ...(color ? { color } : {}),
      children: [content],
    };
    const f: LFloat = {
      type: 'float',
      // 右から左へ書く横組みでは、行の頭は右 (組版の回り込みは、左右を物理の向きで置くので end にする)
      float: ctx.rtl && ctx.wm === 'horizontal-tb' ? 'end' : 'start',
      cssPlacement: true,
      initialLetter: {
        size: spec.size,
        sink: spec.sink,
        align: 'alphabetic',
        ...(spec.length !== undefined ? { length: spec.length } : {}),
        ...(xHeight ? { xHeight } : {}),
        ...(endIndent ? { endIndent } : {}),
        ...(shift && (shift.pt || shift.dcem) ? { shift } : {}),
        ...(spec.adjacent ? { adjacent: spec.adjacent } : {}),
        ...(hang ? { hangLead: lead } : {}),
        ...(widthDcem ? { width: widthDcem } : {}),
      },
      ...(width !== undefined ? (ctx.wm === 'horizontal-tb' ? { width } : { height: width }) : {}),
      children: [inner],
    };
    if (typeof k === 'string') hit.list.splice(hit.i, 1, ...(before ? [before] : []), ...(after ? [after] : []));
    else hit.list.splice(hit.i, 1);
    const same = hit.outer.list === hit.list && hit.outer.i === hit.i;
    hit.outer.list.splice(hit.outer.i + (same && before ? 1 : 0), 0, f as unknown as LInlineLevel);
  }
  /** fo:marker を読む (読んだ要素は markerEls に控える) */
  private marker(n: XEl, ctx: Ctx): LMarker {
    const { ctx: c2 } = this.textStyle(n, ctx);
    const mk: LMarker = { type: 'marker', className: this.attr(n, 'marker-class-name') ?? '', children: this.markerChildren(n, c2), key: this.scopedNum(this.markerSeq++) };
    this.markerEls.push({ el: n, mk });
    return mk;
  }
  /** fo:marker の中身を読む (中の fo:retrieve-marker・fo:marker は読まない。flowChild の marker・retrieve-marker の所を参照) */
  private markerChildren(el: XEl, ctx: Ctx): Array<LBlockLevel | LInlineLevel> {
    this.inMarker++;
    try {
      return this.children(el, ctx);
    } finally {
      this.inMarker--;
    }
  }

  // ── ページ番号の前後の字 (fo:folio-prefix・fo:folio-suffix。XSL 1.1 §6.6.13・§6.6.14) ──
  /** id → その id の要素を含む fo:page-sequence (最初と最後)。fo:folio-prefix・fo:folio-suffix のある文書でだけ作る */
  private idSeqs?: Map<string, { first: XEl; last: XEl }>;
  /** fo:folio-prefix・fo:folio-suffix を持つ fo:page-sequence (文書の中の順) */
  private folioSeqs: XEl[] = [];
  /** fo:folio-prefix・fo:folio-suffix の中身を読んでいる間の、その要素の名前 */
  private inFolio?: string;
  /** 読み込みの報告に数え終えた fo:folio-prefix・fo:folio-suffix (ページ番号ごとに読み直すので、2 度目からは数えない) */
  private countedFolios = new Set<XEl>();

  /** fo:page-sequence の子の fo:folio-prefix・fo:folio-suffix (それぞれ最初の 1 つ。内容モデルは folio-prefix?,folio-suffix? §6.4.5) */
  private folioEls(seq: XEl): { prefix?: XEl; suffix?: XEl } {
    const of = (name: string) => this.els(seq).find((e) => this.isFo(e) && this.name(e) === name);
    return { prefix: of('folio-prefix'), suffix: of('folio-suffix') };
  }

  /** 文書の id と、それを含む fo:page-sequence の対応を作る (fo:folio-prefix・fo:folio-suffix が 1 つも無ければ作らない) */
  private indexFolios(seqs: XEl[]) {
    this.folioSeqs = seqs.filter((ps) => this.folioEls(ps).prefix || this.folioEls(ps).suffix);
    if (!this.folioSeqs.length) return;
    const map = new Map<string, { first: XEl; last: XEl }>();
    const note = (el: XEl, ps: XEl) => {
      const id = this.attr(el, 'id');
      if (!id) return;
      const e = map.get(id);
      if (e) e.last = ps;
      else map.set(id, { first: ps, last: ps });
    };
    for (const ps of seqs) {
      // fo:page-sequence を包む要素 (fo:root・fo:page-sequence-wrapper) の id は、中の最初・最後の page-sequence
      for (let a = this.parents.get(ps); a; a = this.parents.get(a)) note(a, ps);
      const todo: XEl[] = [ps];
      for (let el = todo.pop(); el; el = todo.pop()) {
        note(el, ps);
        pushAll(todo, this.els(el));
      }
    }
    this.idSeqs = map;
  }

  /**
   * ページ番号の字の前後に、fo:folio-prefix・fo:folio-suffix の中身を付ける (XSL 1.1 §6.6.10: ページ番号の行内の領域の中身は、
   * 基準の page-sequence の子の fo:folio-prefix の中身、番号の文字列の字ごとの fo:character、基準の page-sequence の子の
   * fo:folio-suffix の中身の順)。
   * seq は基準の page-sequence: fo:page-number はそれを含む page-sequence (§6.6.10)、fo:page-number-citation・-last は引いたページを
   * 作った page-sequence (§6.6.11・§6.6.12)。中身は、ページ番号の位置の書式 (ctx) で読む。付けるものが無ければ undefined
   */
  private withFolio(num: LInlineLevel, seq: XEl | undefined, ctx: Ctx): LInlineLevel[] | undefined {
    if (!this.idSeqs || !seq || this.inFolio) return undefined;
    const { prefix, suffix } = this.folioEls(seq);
    if (!prefix && !suffix) return undefined;
    return [...this.readFolio(prefix, ctx), num, ...this.readFolio(suffix, ctx)];
  }

  /** fo:folio-prefix・fo:folio-suffix の中身を、ページ番号の位置の書式 (ctx) で読む (読み込みの報告には、最初の 1 度だけ数える) */
  private readFolio(el: XEl | undefined, ctx: Ctx): LInlineLevel[] {
    if (!el) return [];
    const counted = this.countedFolios.has(el);
    this.countedFolios.add(el);
    const { counts, unsupported, droppedLinks, files } = this.report;
    const kept = counted ? structuredClone({ counts, unsupported, droppedLinks, files }) : undefined;
    this.inFolio = `fo:${this.name(el)}`;
    try {
      // 中身は字と行内の要素 (#PCDATA|%inline;)*。ブロックは element() が読まずに報告する
      return this.children(el, ctx, false) as LInlineLevel[];
    } finally {
      this.inFolio = undefined;
      if (kept) {
        this.report.counts = kept.counts;
        this.report.unsupported = kept.unsupported;
        if (kept.droppedLinks) this.report.droppedLinks = kept.droppedLinks;
        else delete this.report.droppedLinks;
        if (kept.files) this.report.files = kept.files;
        else delete this.report.files;
      }
    }
  }

  // ── 索引 (XSL 1.1 §6.10 Formatting Objects for Indexing・§7.24 Properties for Indexing) ──
  /** 索引の鍵 (index-key) の付いた要素 → その所 (LDocument.indexEntries の 1 つ)。同じ要素を読み直しても (marker の中身など) 1 つ */
  private indexEls = new Map<XEl, LIndexEntry>();
  /** fo:index-range-begin の id → その範囲 (組になる fo:index-range-end を待つ) */
  private indexRanges = new Map<string, LIndexEntry>();
  /** fo:index-range-end → 終わりの印の id (読み直しても同じ id) */
  private indexEnds = new Map<XEl, string>();
  private indexSeq = 0;
  /** fo:index-page-citation-list を読んだか (読んでいれば、鍵の付いた所が無くても LDocument.indexEntries を作る) */
  private indexListSeen = false;
  /** fo:folio-prefix・fo:folio-suffix を持つ fo:page-sequence → 番号 (LPageSequence.folioKey)。索引のページ番号が前後の字を引いたものだけ */
  private folioKeys = new Map<XEl, number>();
  /** layout-master-set の fo:flow-map (flow-map-name → 要素。XSL 1.1 §6.4.21) */
  private flowMaps = new Map<string, XEl>();
  private usedFlowMaps = new Set<XEl>();
  /** いま読む page-sequence の fo:flow-map が、fo:static-content を割り当てた領域の名前 (flowAssignments。無ければ flow-name と同じ名前の領域) */
  private staticRegions?: Map<XEl, string>;
  /** fo:page-sequence → 読んだ結果 */
  private seqNodes = new Map<XEl, LPageSequence>();

  /**
   * index-key (§7.24.2) の付いた要素を、索引の鍵の付いた所として控え、その要素の id (無ければ作る) を返す。
   * id の置かれたページの記録 (ページ番号の参照と同じ仕組み) から、その要素の領域のあるページを引く。
   * index-class (§7.24.1) は、index-key の付いていない要素では読まない (仕様がそう決めている)
   */
  private indexEntryOf(n: XEl, key: string, id: string | undefined): LIndexEntry {
    let e = this.indexEls.get(n);
    if (!e) {
      const cls = this.attr(n, 'index-class');
      e = { key, ...(cls ? { indexClass: cls } : {}), id: id || `kumiori-index-${this.scoped(++this.indexSeq)}` };
      this.indexEls.set(n, e);
    }
    return e;
  }

  /** 継承される性質の値 (その要素か、指定のある最も近い祖先。索引の性質 §7.24.3〜§7.24.6 は Inherited: yes) */
  private inheritedAttr(n: XEl, k: string): string | undefined {
    for (let el: XEl | undefined = n; el; el = this.parents.get(el)) {
      const v = this.attrInh(el, k);
      if (v !== undefined) return v;
    }
    return undefined;
  }

  /** 字と行内の要素だけを中身にできる索引の要素 (内容モデルは (#PCDATA|%inline;)*) の中身。ブロックは読まずに報告する */
  private indexInlineContent(el: XEl, ctx: Ctx): LInlineLevel[] {
    const { style, ctx: c2 } = this.textStyle(el, ctx);
    const kids = this.children(el, c2, false).filter((k) => {
      const block = typeof k !== 'string' && ['block', 'table', 'block-container', 'float', 'marker', 'retrieve-marker'].includes((k as { type: string }).type);
      if (block) this.miss(msg(`fo:${(k as { type: string }).type} (fo:${this.name(el)} の中)`, `fo:${(k as { type: string }).type} (in fo:${this.name(el)})`));
      return !block;
    }) as LInlineLevel[];
    return Object.keys(style).length ? [{ type: 'inline', ...style, children: kids } as LInline] : kids;
  }

  /**
   * fo:index-page-citation-list (§6.10.7): 子の fo:index-key-reference (§6.10.6) が引いたページを集めて、ページ番号の並びにする。
   * ページは組んでみないと分からないので、ここでは引く鍵・書式・区切り・前後の字を控えるだけで、並びは組版が作る
   * (内容モデルは (index-page-citation-list-separator?, index-page-citation-range-separator?, index-key-reference+))
   */
  private indexCitationList(n: XEl, ctx: Ctx): LInlineLevel {
    this.indexListSeen = true;
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    const list: LIndexPageCitationList = { type: 'index-page-citation-list', references: [] };
    // merge-sequential-page-numbers・merge-ranges-across-index-key-references・merge-pages-across-index-key-references (§7.24.4〜§7.24.6):
    // 値は merge | leave-separate、初期値は merge、継承される
    const leave = (k: string) => {
      const v = this.inheritedAttr(n, k);
      if (v !== undefined && v !== 'merge' && v !== 'leave-separate') this.miss(`${k}:${v.slice(0, 20)}`);
      return v === 'leave-separate';
    };
    if (leave('merge-sequential-page-numbers')) list.mergeSequential = false;
    if (leave('merge-ranges-across-index-key-references')) list.mergeRangesAcrossReferences = false;
    if (leave('merge-pages-across-index-key-references')) list.mergePagesAcrossReferences = false;
    for (const c of this.els(n)) {
      const name = this.isFo(c) ? this.name(c) : '';
      // 区切りの字の書式は、区切りの要素から受け継ぐ (§6.10.7: 区切りを包む fo:inline の性質は、
      // fo:index-page-citation-list-separator から受け継ぐ)。2 つ目からは読まない
      if (name === 'index-page-citation-list-separator' && !list.listSeparator) list.listSeparator = this.indexInlineContent(c, c2);
      else if (name === 'index-page-citation-range-separator' && !list.rangeSeparator) list.rangeSeparator = this.indexInlineContent(c, c2);
      else if (name === 'index-key-reference') {
        // ref-index-key (§7.24.7) は “Initial: none, value required”
        const refKey = this.attr(c, 'ref-index-key');
        if (refKey === undefined) {
          this.miss(msg('fo:index-key-reference (ref-index-key が無い)', 'fo:index-key-reference (no ref-index-key)'));
          continue;
        }
        // ページ番号と前後の字の書式は、fo:index-key-reference から受け継ぐ (§6.10.7: 番号を包む fo:inline の性質は、その fo:index-key-reference から受け継ぐ)
        const { style: rs, ctx: cr } = this.textStyle(c, c2);
        const ref: LIndexKeyReference = { refKey };
        // page-number-treatment (§7.24.3): link | no-link。初期値 no-link、継承される
        const pnt = this.inheritedAttr(c, 'page-number-treatment');
        if (pnt === 'link') ref.link = true;
        else if (pnt !== undefined && pnt !== 'no-link') this.miss(`page-number-treatment:${pnt.slice(0, 20)}`);
        if (Object.keys(rs).length) ref.style = rs;
        for (const p of this.els(c)) {
          const pn = this.isFo(p) ? this.name(p) : '';
          if (pn === 'index-page-number-prefix' && !ref.prefix) ref.prefix = this.indexInlineContent(p, cr);
          else if (pn === 'index-page-number-suffix' && !ref.suffix) ref.suffix = this.indexInlineContent(p, cr);
          else this.missElement(p, this.isFo(p) ? msg(`fo:${pn} (fo:index-key-reference の中)`, `fo:${pn} (in fo:index-key-reference)`) : undefined);
        }
        // ページ番号は §6.6.10 の中身 (引いたページを作った page-sequence の fo:folio-prefix・番号・fo:folio-suffix。§6.10.7 の Step C:
        // 項目の引いたページを基準のページに、そのページを作った fo:page-sequence を基準の page-sequence にする)。どの page-sequence のページを引くかは組んでみないと分からないので、
        // 前後の字を持つ page-sequence ごとに、この位置の書式で読んでおく
        for (const ps of this.folioSeqs) {
          const { prefix, suffix } = this.folioEls(ps);
          let key = this.folioKeys.get(ps);
          if (key === undefined) this.folioKeys.set(ps, (key = this.folioKeys.size + 1));
          const pre = this.readFolio(prefix, cr);
          const suf = this.readFolio(suffix, cr);
          (ref.folios ??= {})[key] = { ...(pre.length ? { prefix: pre } : {}), ...(suf.length ? { suffix: suf } : {}) };
        }
        list.references.push(ref);
      } else this.missElement(c, name ? msg(`fo:${name} (fo:index-page-citation-list の中)`, `fo:${name} (in fo:index-page-citation-list)`) : undefined);
    }
    return Object.keys(style).length ? ({ type: 'inline', ...style, children: [list] } as LInline) : list;
  }

  /**
   * 文書を読み終えてから: 鍵の付いた所を文書の中の順に並べて LDocument.indexEntries にする (索引を使わない文書では何もしない)。
   * index-key を書いたのに所として控えられなかった要素 (id を組版へ渡していない要素) と、組になる fo:index-range-end の無い範囲を報告する
   */
  private finishIndex(doc: LDocument, root: XEl) {
    if (!this.indexListSeen && !this.indexEls.size) return;
    const order = new Map<LIndexEntry, number>();
    const todo: XEl[] = [root];
    for (let el = todo.pop(); el; el = todo.pop()) {
      const e = this.indexEls.get(el);
      if (e) order.set(e, order.size);
      else if (this.isFo(el) && el.hasAttribute?.('index-key')) {
        this.miss(`index-key (fo:${this.name(el)})`);
        this.markAsked(el, 'index-key'); // ここで報告したので、読まずに捨てた属性として重ねて数えない
      }
      const kids = this.els(el);
      for (let k = kids.length - 1; k >= 0; k--) todo.push(kids[k]);
    }
    doc.indexEntries = [...order.keys()];
    // 組になる fo:index-range-end が無いのは誤りで、文書の終わりにそれがあるとみなして続ける (§6.10.4)
    for (const e of doc.indexEntries)
      if (e.range && e.endId === undefined) this.note(msg(`fo:index-range-begin id="${e.id}" と組になる fo:index-range-end がありません (文書の終わりまでを範囲にします)`, `fo:index-range-begin id="${e.id}" has no matching fo:index-range-end (the range extends to the end of the document)`));
    for (const [ps, key] of this.folioKeys) {
      const seq = this.seqNodes.get(ps);
      if (seq) seq.folioKey = key;
    }
  }

  /** fo:declarations の fo:color-profile (XSL 1.1 §6.4.4): color-profile-name (§7.18.2) → src (§7.30.16) と rendering-intent (§7.18.3) */
  private colorProfiles = new Map<string, { src: string; intent: IccColor['intent']; used?: boolean }>();
  private readColorProfiles(root: XEl) {
    for (const d of this.els(root).filter((c) => this.isFo(c) && this.name(c) === 'declarations'))
      for (const c of this.els(d)) {
        if (!this.isFo(c) || this.name(c) !== 'color-profile') continue;
        const name = this.attr(c, 'color-profile-name');
        const raw = trimXmlOpt(this.attr(c, 'src'));
        const src = raw ? normalizeSrc(raw) : '';
        const ri = this.attr(c, 'rendering-intent') ?? 'auto';
        const intent = (['auto', 'perceptual', 'relative-colorimetric', 'saturation', 'absolute-colorimetric'] as const).find((v) => v === ri);
        if (!intent) this.miss(`rendering-intent="${ri.slice(0, 30)}"`);
        if (!name || !src) {
          this.note(msg('fo:color-profile に color-profile-name か src が無いので、使いません', 'an fo:color-profile without color-profile-name or src is not used'));
          continue;
        }
        if (!this.colorProfiles.has(name)) this.colorProfiles.set(name, { src, intent: intent ?? 'auto' });
      }
  }

  convert(root: XEl): LDocument {
    const doc: LDocument = { type: 'document', sequences: [], spaceResolution: 'xsl' };
    // 色のプロファイルは、ページマスターの色 (領域の背景など) より先に読む
    this.readColorProfiles(root);
    this.indexParents(root);
    if (this.opts.tagged) this.startStructure(root);
    if (this.hasChangeBars) this.prepareChangeBars(root);
    const lms = this.els(root).find((e) => this.name(e) === 'layout-master-set');
    const masters = new Map<string, MasterInfo>();
    const seqMasters = new Map<string, XEl>();
    const spreads: XEl[] = [];
    for (const m of lms ? this.els(lms) : []) {
      const n = this.name(m);
      if (n === 'simple-page-master') {
        const info = readPageMaster(this, m, root, lms);
        masters.set(info.name, info);
      } else if (n === 'page-sequence-master') {
        seqMasters.set(this.attr(m, 'master-name') ?? '', m);
        this.allSeqMasters.push(m);
      }
      // fo:flow-map (XSL 1.1 §6.4.22): 流れと領域の割り当て。page-sequence の flow-map-reference が引く (pageSequence の flowAssignments)
      else if (n === 'flow-map' && this.isFo(m)) this.flowMaps.set(this.attr(m, 'flow-map-name') ?? '', m);
      // 見開きのページマスター (アンテナハウスの拡張 axf:spread-page-master): 左右のページのマスターを引くので、すべての fo:simple-page-master を読んだ後に読む
      else if (n === 'spread-page-master' && !this.isFo(m)) spreads.push(m);
      // ほかの読まない子は、読み込みの報告に数える
      else this.missElement(m);
    }
    for (const m of spreads) {
      const info = readSpreadMaster(this, m, masters);
      if (info) {
        masters.set(info.name, info);
        for (const k of info.spread!.spreadRegions) this.spreadRegionNames.add(k);
      }
      else {
        const text = msg(
          `axf:spread-page-master "${this.attr(m, 'master-name') ?? ''}" の左右のページのマスター (axf:left-page-master-reference・axf:right-page-master-reference) が、fo:simple-page-master に見つからないので、使いません`,
          `the left or right page master (axf:left-page-master-reference, axf:right-page-master-reference) of axf:spread-page-master "${this.attr(m, 'master-name') ?? ''}" was not found among the fo:simple-page-master elements; it is not used`,
        );
        this.note(text);
        this.missElement(m);
      }
    }
    this.readPunctuationSpacing(root);
    // fo:page-sequence-wrapper (§6.4.6) は、中の page-sequence を順に組む (入れ子もよい)
    // axf:document-info (PDF の文書情報)。name の値は、アンテナハウスの公開の説明 (AH Formatter のオンラインマニュアル「拡張仕様」の
    // axf:document-info。https://www.antenna.co.jp/AHF/help/ja/ahf-ext.html#axf.document-info 、2026-11-20 取得) の一覧による:
    // 文書の題は document-title、ほかに author・subject・keywords。一覧に無い name="title" は、これまで Kumiori が題として読んでいたので、
    // 書いた文書の題を変えないように読み続けるが、説明に無い名前なので、document-title に書き換えるよう知らせる。両方を書いたときは、
    // 説明にある document-title を使う (書いた順によらない)
    let titleFrom: 'document-title' | 'title' | undefined;
    const docInfo = (c: XEl) => {
      const key = this.attr(c, 'name');
      const value = this.attr(c, 'value') ?? '';
      if (key === 'title') this.note(msg('axf:document-info name="title" は、アンテナハウスの説明に無い名前です。文書のタイトルは name="document-title" で書いてください (title も、タイトルとして読みます)', 'axf:document-info name="title" is not a name in the Antenna House documentation; write the document title with name="document-title" (title is still read as the title)'));
      if (key === 'document-title' || (key === 'title' && titleFrom !== 'document-title')) {
        titleFrom = key;
        (doc.info ??= {}).title = value;
        if (value) doc.title = value;
      } else if (key === 'author' || key === 'subject' || key === 'keywords') (doc.info ??= {})[key] = value;
      else if (key) this.viewerInfo(key, trimXml(value), doc);
    };
    const sequencesOf = (el: XEl): XEl[] => this.els(el).flatMap((c) => (this.name(c) === 'page-sequence-wrapper' ? sequencesOf(c) : [c]));
    this.indexFolios(sequencesOf(root).filter((c) => this.name(c) === 'page-sequence'));
    this.startReuse(root);
    let seqOrd = 0;
    for (const c of sequencesOf(root)) {
      const n = this.name(c);
      if (n === 'page-sequence') {
        // 両面印刷 (アンテナハウスの拡張 axf:printer-duplex。製品の説明: 1 は片面、2 は裏面を左右に開く両面、3 は上下に開く両面。プリンターへの
        // 出力の指定なので、PDF の印刷の既定 (ViewerPreferences の Duplex) にする。最初に書いた page-sequence の値)
        const dup = trimXmlOpt(this.attr(c, 'axf:printer-duplex'));
        if (dup !== undefined && !doc.info?.viewer?.duplex) {
          const d = dup === '1' ? 'Simplex' : dup === '2' ? 'DuplexFlipLongEdge' : dup === '3' ? 'DuplexFlipShortEdge' : undefined;
          if (d) ((doc.info ??= {}).viewer ??= {}).duplex = d;
          else this.miss(`axf:printer-duplex="${dup.slice(0, 20)}"`);
        }
        const seq = this.pageSequence(c, ++seqOrd, masters, seqMasters, root);
        if (seq) {
          doc.sequences.push(seq);
          this.seqNodes.set(c, seq);
        }
      } else if (n === 'layout-master-set') {
        /* 上で読んだ */
      } else if (n === 'declarations') {
        // fo:declarations の子: axf:document-info (置き場所は fo:declarations の子) と、約物のアキ (readPunctuationSpacing が読む)。
        // ほかの読まない子は、読み込みの報告に数える
        for (const d of this.els(c)) {
          const dn = this.name(d);
          if (dn === 'document-info' && !this.isFo(d)) docInfo(d);
          else if (!this.isFo(d) && PUNCT_SPACING_ELEMENTS.has(dn)) continue;
          // fo:color-profile は readColorProfiles が読んだ
          else if (this.isFo(d) && dn === 'color-profile') continue;
          else if (!this.isFo(d) && d.nodeName.split(':').pop() === 'hyphenation-info') this.hyphenationInfo(d, doc);
          // axf:font-face: 文書を読む前に、api.ts の importFo が文字列から拾って読み込む (compat.ts の foFontFaceCss)。ここでは属性を読んだ印だけ付ける
          else if (!this.isFo(d) && d.nodeName.split(':').pop() === 'font-face') for (const k of ['src', 'font-family', 'font-style', 'font-weight', 'font-stretch', 'unicode-range', 'size-adjust']) this.attr(d, k);
          else this.missElement(d);
        }
      } else if (n === 'document-info') {
        docInfo(c);
      } else if (n === 'bookmark-tree') {
        doc.bookmarks = [...(doc.bookmarks ?? []), ...this.bookmarks(c)];
      } else if (this.isFo(c)) this.missElement(c, `fo:${n}`);
    }
    // 前の読み込みは、page-sequence を読み終えたら要らない (読み込みを鎖のようにつなげて持ち続けない)
    this.reusePrev = undefined;
    // axf:outline-level のついたブロックから作るしおり (outline-group ごとに別の木)
    if (this.outlines.length) doc.bookmarks = [...(doc.bookmarks ?? []), ...this.outlineTree()];
    this.resolveMarkerVariants();
    this.finishIndex(doc, root);
    this.report.counts.sequences = doc.sequences.length;
    if (!doc.sequences.length) this.note(msg('page-sequence が見つかりませんでした', 'no page-sequence was found'));
    if (this.sb) {
      doc.structure = this.sb.finish(doc);
      const ds = this.sb.limitDiagnostics();
      if (ds.length) this.report.diagnostics = [...(this.report.diagnostics ?? []), ...ds];
    }
    return doc;
  }

  // ───────────────────────── ページマスター (読み取りは foPageMaster.ts の readPageMaster) ─────────────────────────

  /** writing-mode (§7.29.7)。lr / tb は lr-tb / tb-rl の略。下から上へ・行ごとに向きの変わる値は、横・縦で組んで軸を裏返す (flipOf)。
   *  from-page-master-region() (§5.10.4) はリージョンの指定に従う (値を決めない) */
  wmOf(v: string): WritingMode | undefined {
    if (v === 'from-page-master-region()') return undefined;
    if (v === 'tb-rl' || v === 'tb' || v === 'vertical-rl' || v === 'bt-rl') return 'vertical-rl';
    if (v === 'tb-lr' || v === 'vertical-lr' || v === 'bt-lr' || v === 'tb-lr-in-lr-pairs') return 'vertical-lr';
    if (v === 'lr-tb' || v === 'lr' || v === 'horizontal-tb' || v === 'rl-tb' || v === 'rl' || v === 'lr-bt' || v === 'rl-bt' || /^lr-(alternating|inverting)-rl-(bt|tb)$/.test(v)) return 'horizontal-tb';
    if (v && v !== 'inherit') this.miss(`writing-mode:${v}`);
    return undefined;
  }

  // ───────────────────────── page-sequence ─────────────────────────

  /**
   * media-usage (XSL 1.1 §7.27.11) の bounded-in-one-dimension: fo:page-sequence ごとに 1 ページだけを作り、最初に使うページマスターの
   * page-width・page-height のうち、書いていない (indefinite・auto) 一方の大きさを中身で決める。auto (初期値) は、最初のページマスターの
   * 一方が indefinite (§7.27.13・§7.27.15) なら bounded-in-one-dimension、ほかは paginate として扱う。
   * 中身で決める向きは、本文の行を積む向き (横書きは高さ、縦書きは幅) だけ (行の向きの大きさを決めない組版なので)。
   * 大きさは、組版の前に、既定の大きさで組んで測る (LayoutEngine の fitBoundedPages)
   */
  private boundedPage(
    seq: LPageSequence,
    root: XEl,
    def: MasterInfo,
    alts: Array<{ when: PageMasterCondition; info: MasterInfo }>,
    seqItems: Array<{ entries: Array<{ when: PageMasterCondition; info: MasterInfo }> }>,
    wm: WritingMode,
  ) {
    const usage = trimXmlOpt(this.attr(root, 'media-usage')) ?? 'auto';
    if (usage === 'paginate') {
      // paginate では indefinite は使えない (XSL 1.1 §7.27.13・§7.27.15: 誤りとして、既定の大きさで組む)。読まなかったことを知らせる
      const ind = [def, ...alts.map((a) => a.info), ...seqItems.flatMap((x) => x.entries.map((e) => e.info))].find((i) => i.indefinite?.width || i.indefinite?.height)?.indefinite;
      if (ind) this.miss(`${ind.height ? 'page-height' : 'page-width'}="indefinite" (media-usage="paginate")`);
      return;
    }
    if (usage !== 'auto' && usage !== 'bounded-in-one-dimension') {
      if (!this.boundedNoted) this.miss(`media-usage="${usage.slice(0, 30)}"`);
      this.boundedNoted = true;
      return;
    }
    // 最初のページのマスター: 1 ページだけなので、ページの位置が first・only・any (条件なし) のものを選ぶ
    const firstOf = (xs: Array<{ when: PageMasterCondition; info: MasterInfo }>) =>
      xs.find((x) => !x.when.pagePosition || x.when.pagePosition === 'first' || x.when.pagePosition === 'only' || x.when.pagePosition === 'any') ?? xs[0];
    const pick = seqItems.length ? firstOf(seqItems[0].entries) : alts.length ? firstOf(alts) : undefined;
    const info = pick?.info ?? def;
    const ind = info.indefinite;
    const dim: 'width' | 'height' | undefined =
      ind?.width && !ind.height ? 'width' : ind?.height && !ind.width ? 'height' : usage === 'bounded-in-one-dimension' && info.specified.width !== info.specified.height ? (info.specified.width ? 'height' : 'width') : undefined;
    if (!dim) {
      // page-width・page-height の両方が indefinite (§7.27.13・§7.27.15 の誤り。既定の大きさで組む)
      if (ind?.width && ind.height) this.miss('page-width="indefinite" page-height="indefinite"');
      else if (usage === 'bounded-in-one-dimension') this.miss(msg('media-usage="bounded-in-one-dimension" (page-width・page-height の一方だけを書く)', 'media-usage="bounded-in-one-dimension" (exactly one of page-width and page-height must be given)'));
      return;
    }
    if ((dim === 'height') !== (wm === 'horizontal-tb')) {
      this.miss(msg(`media-usage="bounded-in-one-dimension" (行の向きの大きさ ${dim === 'width' ? 'page-width' : 'page-height'})`, `media-usage="bounded-in-one-dimension" (inline-direction ${dim === 'width' ? 'page-width' : 'page-height'})`));
      return;
    }
    if (pick) {
      const m = seq.masterSequence?.[0]?.masters.find((x) => x.when === pick.when) ?? seq.masterAlternatives?.find((x) => x.when === pick.when);
      if (m) {
        seq.master = m.master;
        if (m.staticContent) seq.staticContent = m.staticContent;
      }
    }
    delete seq.masterSequence;
    delete seq.masterAlternatives;
    seq.boundedPage = dim;
  }
  private boundedNoted = false;
  private chainOrientNoted = false;
  /** region-body でない領域へつないだ流れの脚注を知らせたか */
  private chainFootNoted = false;
  /** 回した領域のつなぎを知らせたか */
  private chainRotNoted = false;

  /**
   * fo:page-sequence を読む。通しの番号は、page-sequence ごとに 0 から数える (seqOrd)。
   * 組み直しでの再利用 (ImportOptions.reuse) では、前の読み込みの同じ順の page-sequence が、同じ中身と同じ読み始めの状態なら、
   * 読まずに前の結果を使う (reuseSeq)。読んだときは、次の読み込みのために、読み始めの状態と、読んで変わった状態の差を記録する
   */
  private pageSequence(ps: XEl, ord: number, masters: Map<string, MasterInfo>, seqMasters: Map<string, XEl>, root: XEl): LPageSequence | undefined {
    const recording = this.reuseOn;
    let entry = '';
    let before: ReturnType<Importer['seqBefore']> | undefined;
    if (recording) {
      entry = this.entryKey();
      const hit = this.reuseSeq(ps, ord, entry);
      if (hit) return hit.seq;
      before = this.seqBefore();
      this.reuseCalls.cur = { fonts: new Map(), texts: new Map() };
      this.rangeLog = [];
      this.askedLog = new Set();
      if (this.sb) {
        this.sb.addLog = [];
        this.sb.logBase = this.sb.nodes.length;
      }
    }
    this.seqOrd = ord;
    this.seqFoBase = this.foOrder.get(ps) ?? 0;
    this.pageNumberSeq = this.outlineSeq = this.indexSeq = this.rubyJukugoSeq = this.instream = this.markerSeq = 0;
    let seq: LPageSequence | undefined;
    try {
      seq = this.pageSequence0(ps, masters, seqMasters, root);
    } finally {
      this.seqOrd = 0;
    }
    if (recording) {
      this.records[ord - 1] = this.seqRecord(ps, seq, entry, before!, this.reuseCalls.cur!);
      this.reuseCalls.cur = undefined;
      this.rangeLog = undefined;
      this.askedLog = undefined;
      if (this.sb) this.sb.addLog = undefined;
      if (this.opts.reuse?.stats) this.opts.reuse.stats.read++;
    }
    return seq;
  }

  // ── 組み直しでの再利用 (page-sequence の単位。design/incremental-import.md の案 F) ──
  /** 再利用の記録と再利用をするか (ImportOptions.reuse を渡し、再利用できない文書 (startReuse) でないとき) */
  private reuseOn = false;
  /** 前の読み込み (page-sequence の外の要素と読み込みのオプションが、今と同じときだけ) */
  private reusePrev?: PrevImport;
  /** この読み込みの、page-sequence ごとの記録 (順の番号 − 1 で引く) */
  records: SeqRecord[] = [];
  /** page-sequence の外の要素 (文書の順。fo:root・fo:page-sequence-wrapper・layout-master-set の中など) */
  private outside: XEl[] = [];
  /** 読み込みのオプションのうち、結果を変えるものの値 (前の読み込みと比べる) */
  optsKey = '';
  /** 記録している page-sequence の、書体の対応と文字のファイルの呼び出し (importXslFo が包む mapFont・readText が書く) */
  reuseCalls: { cur?: ReuseCalls } = {};
  /** XML の字数 (FoImportState.size) */
  xmlSize = 0;
  /** 次の読み込みに渡す再利用の元 (記録したときだけ) */
  get reuseState(): FoImportState | undefined {
    if (!this.reuseOn) return undefined;
    // 読み込みの全体 (オプションの関数が指す書体など) は持たずに、再利用に使うものだけを渡す
    const prev: PrevImport = { records: this.records, outsideNodes: this.outsideNodes ?? [], optsKey: this.optsKey, asked: this.asked, skipped: this.skipped, reported: this.reported };
    return { importer: prev, size: this.xmlSize };
  }
  /** 記録している page-sequence の、索引の範囲の始まりと終わり (index-range-begin・index-range-end が書く) */
  private rangeLog?: SeqRecord['rangeOps'];
  /** 記録している page-sequence で尋ねた属性の名前 (askedNames に足したかどうかによらず、尋ねたもの全部) */
  private askedLog?: Set<string>;

  /**
   * 再利用を始める (convert の、page-sequence を読む前)。再利用できない文書では記録しない: 変更バー (範囲が page-sequence をまたぐ)・色のプロファイル (使ったものを 1 度だけ報告する)・fo:folio-prefix と
   * fo:folio-suffix (ページ番号の参照が、引いた所の page-sequence の前後の字を読む)
   */
  private startReuse(root: XEl) {
    if (!this.opts.reuse || this.hasChangeBars || this.colorProfiles.size || this.idSeqs) return;
    this.reuseOn = true;
    // page-sequence の外の節 (深さと一緒に)。page-sequence の中は見ない
    const nodes: Array<[XNode, number]> = [];
    const todo: Array<[XNode, number]> = [[root, 0]];
    while (todo.length) {
      const [n, d] = todo.pop()!;
      if (n.nodeType === 1 && this.name(n) === 'page-sequence' && this.isFo(n)) continue;
      nodes.push([n, d]);
      if (n.nodeType === 1) this.outside.push(n);
      const kids = n.childNodes;
      for (let i = kids.length - 1; i >= 0; i--) todo.push([kids[i], d + 1]);
    }
    const prev = this.opts.reuse.prev?.importer as PrevImport | undefined;
    if (!prev || prev.optsKey !== this.optsKey || !prev.outsideNodes || prev.outsideNodes.length !== nodes.length) {
      this.outsideNodes = nodes;
      return;
    }
    for (let i = 0; i < nodes.length; i++) if (nodes[i][1] !== prev.outsideNodes[i][1] || !sameNode(nodes[i][0], prev.outsideNodes[i][0])) {
      this.outsideNodes = nodes;
      return;
    }
    this.outsideNodes = nodes;
    this.reusePrev = prev;
  }
  /** page-sequence の外の節と深さ (startReuse。次の読み込みが比べる) */
  private outsideNodes?: Array<[XNode, number]>;

  /** page-sequence を読み始めるときの状態のうち、読んだ結果か、読んで変わる状態を変えうるもの (前の回と同じときだけ再利用する) */
  private entryKey(): string {
    const r = this.report;
    return JSON.stringify([
      this.fieldSeq,
      this.boundedNoted,
      this.chainOrientNoted,
      this.chainFootNoted,
      this.chainRotNoted,
      r.notes,
      r.images,
      Object.keys(r.unsupportedAt ?? {}),
      r.files ?? [],
      Object.keys(r.droppedLinks ?? {}),
      [...this.indexRanges].map(([id, e]) => [id, e.endId !== undefined]),
      [...this.usedSeqMasters].map((m) => this.allSeqMasters.indexOf(m)).sort((a, b) => a - b),
      [...this.usedFlowMaps].map((m) => this.attr(m, 'flow-map-name') ?? '').sort(),
      this.outsideStates(),
      // タグ付き PDF: 飾りの節・page-sequence の外の要素の構造の節の番号・表のセルの id (同じ id の 2 つ目は引かない)
      this.sb ? [Object.keys(this.sb.artifacts).sort(), this.outside.map((el) => this.sb!.of.has(el)), [...this.sb.cellById.keys()]] : 0,
    ]);
  }
  private outsideStates(): OutsideState[] {
    return this.outside.map((el) => {
      const a = this.asked.get(el);
      return [a ? [...a].sort() : a, this.skipped.has(el), this.reported.has(el)];
    });
  }
  /** 読む前の状態のうち、読んで変わった差を取るもの */
  private seqBefore() {
    const r = this.report;
    return {
      counts: { ...r.counts },
      unsupported: { ...r.unsupported },
      unsupportedAt: Object.keys(r.unsupportedAt ?? {}).length,
      notes: r.notes.length,
      diagnostics: r.diagnostics?.length ?? 0,
      images: r.images.length,
      files: r.files?.length ?? 0,
      dropped: Object.fromEntries(Object.entries(r.droppedLinks ?? {}).map(([k, v]) => [k, v.count])) as Record<string, number>,
      seqMasters: new Set(this.usedSeqMasters),
      flowMaps: new Set(this.usedFlowMaps),
      outlines: this.outlines.length,
      indexEls: this.indexEls.size,
      indexEnds: this.indexEnds.size,
      retrieves: this.retrieves.length,
      markers: this.markerEls.length,
      struct: this.sb ? { n0: this.sb.nodes.length, artifacts0: { ...this.sb.artifacts }, outsideOf0: this.outside.map((el) => this.sb!.of.get(el)), of: this.sb.of.size, liParts: this.sb.liParts.size, cellById: this.sb.cellById.size, cellHeaders: this.sb.cellHeaders.size, regrouped: this.sb.regrouped.size } : undefined,
    };
  }
  /** この page-sequence で作った構造の木の節と状態 (seqRecord) */
  private seqStruct(ps: XEl, b: NonNullable<ReturnType<Importer['seqBefore']>['struct']>): SeqStruct {
    const sb = this.sb!;
    const outside = new Set(this.outside);
    return {
      n0: b.n0,
      fo0: this.foOrder.get(ps) ?? 0,
      nodes: structuredClone(sb.nodes.slice(b.n0)),
      order: sb.order.slice(b.n0),
      kidsOut: sb.addLog ?? [],
      of: [...sb.of].slice(b.of).filter(([el]) => !outside.has(el)),
      liParts: [...sb.liParts].slice(b.liParts).map(([k, v]) => [k, { ...v }]),
      artifacts0: b.artifacts0,
      outsideOf0: b.outsideOf0,
      artifacts: { ...sb.artifacts },
      outsideOf: this.outside.map((el) => sb.of.get(el)),
      cellById: [...sb.cellById].slice(b.cellById),
      cellHeaders: [...sb.cellHeaders].slice(b.cellHeaders),
      regrouped: [...sb.regrouped].slice(b.regrouped),
    };
  }
  /** 読んだ page-sequence の記録 (読む前の状態 b からの差) */
  private seqRecord(ps: XEl, seq: LPageSequence | undefined, entry: string, b: ReturnType<Importer['seqBefore']>, calls: ReuseCalls): SeqRecord {
    const r = this.report;
    const counts: SeqRecord['counts'] = {};
    for (const k of Object.keys(r.counts) as Array<keyof ImportReport['counts']>) if (r.counts[k] !== b.counts[k]) counts[k] = r.counts[k] - b.counts[k];
    const unsupported: Record<string, number> = {};
    for (const [k, v] of Object.entries(r.unsupported)) if (v !== (b.unsupported[k] ?? 0)) unsupported[k] = v - (b.unsupported[k] ?? 0);
    const dropped: SeqRecord['dropped'] = [];
    for (const [k, v] of Object.entries(r.droppedLinks ?? {})) if (v.count !== (b.dropped[k] ?? 0)) dropped.push([k, v.count - (b.dropped[k] ?? 0), v.sample]);
    return {
      el: ps,
      seq,
      entry,
      counts,
      unsupported,
      unsupportedAt: Object.entries(r.unsupportedAt ?? {}).slice(b.unsupportedAt),
      notes: r.notes.slice(b.notes),
      diagnostics: (r.diagnostics ?? []).slice(b.diagnostics),
      images: r.images.slice(b.images),
      files: (r.files ?? []).slice(b.files),
      dropped,
      askedNames: [...this.askedLog!],
      outside: this.outsideStates(),
      seqMasters: [...this.usedSeqMasters].filter((m) => !b.seqMasters.has(m)).map((m) => this.allSeqMasters.indexOf(m)),
      flowMaps: [...this.usedFlowMaps].filter((m) => !b.flowMaps.has(m)).map((m) => this.attr(m, 'flow-map-name') ?? ''),
      outlines: this.outlines.slice(b.outlines),
      indexEls: [...this.indexEls].slice(b.indexEls).map(([el, e]) => [el, e, { ...(e.endId !== undefined ? { endId: e.endId } : {}), ...(e.range ? { range: true } : {}), ...(e.point ? { point: true } : {}) }]),
      indexEnds: [...this.indexEnds].slice(b.indexEnds),
      rangeOps: this.rangeLog ?? [],
      indexListSeen: this.indexListSeen,
      retrieves: this.retrieves.slice(b.retrieves),
      markers: this.markerEls.slice(b.markers),
      flags: [this.boundedNoted, this.chainOrientNoted, this.chainFootNoted, this.chainRotNoted],
      fieldSeq: this.fieldSeq,
      fonts: calls.fonts,
      texts: calls.texts,
      ...(b.struct ? { struct: this.seqStruct(ps, b.struct) } : {}),
    };
  }

  /**
   * 構造の木の節と状態を再生する (reuseSeq)。構造の節の番号は、前の page-sequence の節の数の差だけずらし、文書の順は、page-sequence の要素の
   * 文書の順の差だけずらす。ずらしたときは、再利用した入力の木 (seq) を写して、写しの節の番号 (tag) をずらす (前の木は、前の文書の組版も持っているので、
   * その場で書き換えない)。次の読み込みのための記録 (今の番号) と、写した木 (ずらさないときは前の木)、写しの対応 (前の物 → 写し) を返す
   */
  /** 番号をずらして写した物 (前の物 → 写し。page-sequence の間で分け合う物 (ページマスターの領域の背景など) は 1 度だけ写す) */
  private tagCopies?: Map<object, object>;
  /** 書き換える物とその祖先だけを写した物 (reuseSeq。前の物 → 写し) */
  private pathCopies?: Map<object, object>;
  private replayStruct(rec: SeqRecord, ps: XEl, elMap: Map<XNode, XNode>): { struct: SeqStruct; seq: LPageSequence | undefined; copies?: Map<object, object> } {
    const sb = this.sb!;
    const st = rec.struct!;
    const n0 = sb.nodes.length;
    const d = n0 - st.n0;
    const fo0 = this.foOrder.get(ps) ?? 0;
    const dOrder = fo0 - st.fo0;
    // 前からある節 (飾りの節・page-sequence の外の要素の節) の、前の番号 → 今の番号
    const pre = new Map<number, number>();
    for (const [k, v] of Object.entries(st.artifacts0) as Array<[ArtifactKind, number]>) pre.set(v, sb.artifacts[k]!);
    const outsideOf0 = this.outside.map((el) => sb.of.get(el));
    st.outsideOf0.forEach((v, i) => {
      if (v !== undefined) pre.set(v, outsideOf0[i]!);
    });
    const artifacts0 = { ...sb.artifacts };
    const id = (k: number) => (k >= st.n0 ? k + d : (pre.get(k) ?? k));
    const ids = (ks: number[]) => ks.map(id);
    const same = !d && [...pre].every(([a, b]) => a === b);
    const nodes = st.nodes.map((n) => {
      const c: StructNode = { ...n, parent: id(n.parent), kids: ids(n.kids) };
      if (n.anchor !== undefined) c.anchor = id(n.anchor);
      if (n.headers) c.headers = ids(n.headers);
      return c;
    });
    const order = dOrder ? st.order.map((o) => (o >= 0 && Number.isFinite(o) ? o + dOrder : o)) : st.order;
    // 構造の木 (finish が並べ替え・書き換えるので、写しを入れる)
    for (let k = 0; k < nodes.length; k++) {
      sb.nodes.push(structuredClone(nodes[k]));
      sb.order.push(order[k]);
    }
    for (const [p, c] of st.kidsOut) sb.nodes[id(p)].kids.push(id(c));
    const of: SeqStruct['of'] = st.of.map(([el, k]) => [elMap.get(el)!, id(k)]);
    for (const [el, k] of of) sb.of.set(el, k);
    st.outsideOf.forEach((k, i) => {
      if (k !== undefined) sb.of.set(this.outside[i], id(k));
    });
    const liParts: SeqStruct['liParts'] = st.liParts.map(([k, v]) => [id(k), { ...(v.lbl !== undefined ? { lbl: id(v.lbl) } : {}), ...(v.lbody !== undefined ? { lbody: id(v.lbody) } : {}) }]);
    for (const [k, v] of liParts) sb.liParts.set(k, { ...v });
    const artifacts: SeqStruct['artifacts'] = {};
    for (const [k, v] of Object.entries(st.artifacts) as Array<[ArtifactKind, number]>) artifacts[k] = id(v);
    sb.artifacts = { ...artifacts };
    const cellById: SeqStruct['cellById'] = st.cellById.map(([k, v]) => [k, id(v)]);
    for (const [k, v] of cellById) sb.cellById.set(k, v);
    const cellHeaders: SeqStruct['cellHeaders'] = st.cellHeaders.map(([k, v]) => [id(k), v]);
    for (const [k, v] of cellHeaders) sb.cellHeaders.set(k, v);
    const regrouped = st.regrouped.map(id);
    for (const k of regrouped) sb.regrouped.add(k);
    // 再利用した入力の節の番号 (tag)。柱・marker の中などの、仕上げ (finish) が付け直す番号もずらすが、仕上げが上書きする。
    // 入力の木は前の文書の組版も持っているので、その場で書き換えずに、ふつうのオブジェクトと配列を写して、写しの番号をずらす
    // (クラスの物 (画像の資源など) と型付きの配列は写さずに分け合う)。入力の場所 (nodeSource) は写しにも付ける
    let seq = rec.seq;
    const copies = !same && seq ? (this.tagCopies ??= new Map<object, object>()) : undefined;
    if (copies && seq) {
      const copy = (v: unknown): unknown => {
        if (!v || typeof v !== 'object') return v;
        const hit = copies.get(v);
        if (hit) return hit;
        if (Array.isArray(v)) {
          const out: unknown[] = [];
          copies.set(v, out);
          for (const x of v) out.push(copy(x));
          return out;
        }
        const proto = Object.getPrototypeOf(v);
        if (proto !== Object.prototype && proto !== null) return v;
        const out: Record<string, unknown> = Object.create(proto);
        copies.set(v, out);
        for (const k of Object.keys(v)) out[k] = copy((v as Record<string, unknown>)[k]);
        if (typeof out.tag === 'number') out.tag = id(out.tag);
        const src = nodeSource(v);
        if (src) tagNodeSource(out, src);
        return out;
      };
      seq = copy(seq) as LPageSequence;
    }
    const struct: SeqStruct = { n0, fo0, nodes, order, kidsOut: st.kidsOut.map(([p, c]) => [id(p), id(c)]), of, liParts, artifacts0, outsideOf0, artifacts, outsideOf: st.outsideOf.map((k) => (k === undefined ? k : id(k))), cellById, cellHeaders, regrouped };
    return { struct, seq, ...(copies ? { copies } : {}) };
  }

  /**
   * 前の読み込みの、同じ順 (ord) の page-sequence の結果を使えるなら、読み込みの状態を、記録した差で進めて、その結果を返す。
   * 使える条件: 読み始めの状態 (entry) が同じ・XML の部分木が同じ (行がずれただけはよい。場所を付け直す)・書体の対応と文字のファイルの答えが同じ
   */
  private reuseSeq(ps: XEl, ord: number, entry: string): { seq: LPageSequence | undefined } | undefined {
    const prev = this.reusePrev;
    const rec = prev?.records[ord - 1];
    if (!prev || !rec || rec.entry !== entry) return undefined;
    const pairs: Array<[XNode, XNode]> = [];
    const dLine = sameSubtree(rec.el, ps, pairs);
    if (dLine === undefined) return undefined;
    const mapFont = this.opts.mapFont;
    for (const { args, result } of rec.fonts.values()) if (mapFont?.(...args) !== result) return undefined;
    for (const [src, t] of rec.texts) if (this.opts.readText?.(src) !== t) return undefined;
    // 読み込みの報告
    const r = this.report;
    for (const [k, v] of Object.entries(rec.counts) as Array<[keyof ImportReport['counts'], number]>) r.counts[k] += v;
    for (const [k, v] of Object.entries(rec.unsupported)) r.unsupported[k] = (r.unsupported[k] ?? 0) + v;
    if (rec.unsupportedAt.length) {
      const at = (r.unsupportedAt ??= Object.create(null) as Record<string, DiagnosticSource>);
      for (const [k, src] of rec.unsupportedAt) at[k] = shiftSource(src, dLine);
    }
    r.notes.push(...rec.notes);
    if (rec.diagnostics.length) (r.diagnostics ??= []).push(...rec.diagnostics.map((d) => (d.source && dLine ? { ...d, source: shiftSource(d.source, dLine) } : d)));
    r.images.push(...rec.images);
    if (rec.files.length) (r.files ??= []).push(...rec.files);
    for (const [k, n, sample] of rec.dropped) ((r.droppedLinks ??= {})[k] ??= { count: 0, sample }).count += n;
    for (const k of rec.askedNames) this.askedNames.add(k);
    // page-sequence の外の要素の状態 (読み始めは前と同じなので、読み終えたときの状態にする)
    rec.outside.forEach(([a, skipped, reported], i) => {
      const el = this.outside[i];
      if (a === undefined) this.asked.delete(el);
      else this.asked.set(el, a && new Set(a));
      if (skipped) this.skipped.add(el);
      if (reported) this.reported.add(el);
    });
    for (const i of rec.seqMasters) this.usedSeqMasters.add(this.allSeqMasters[i]);
    for (const name of rec.flowMaps) {
      const m = this.flowMaps.get(name);
      if (m) this.usedFlowMaps.add(m);
    }
    this.outlines.push(...rec.outlines);
    // 部分木の中の要素の状態は、前の要素から今の要素へ移す
    const map = new Map<XNode, XNode>(pairs);
    for (const [o, n] of pairs) {
      if (o.nodeType !== 1) continue;
      const a = prev.asked.get(o);
      if (a !== undefined) this.asked.set(n, a && new Set(a));
      if (prev.skipped.has(o)) this.skipped.add(n);
      if (prev.reported.has(o)) this.reported.add(n);
    }
    // 構造の木を再生する (番号がずれたら、入力の木を写して、写しの番号をずらす)。後ろの記録が指す入力の節は、写しに付け替える
    if (rec.seq && dLine) shiftNodeSources(rec.seq, dLine);
    const replay = rec.struct && this.sb ? this.replayStruct(rec, ps, map) : undefined;
    const struct = replay?.struct;
    let seq = replay ? replay.seq : rec.seq;
    let copies = replay?.copies;
    // 番号をずらさないときも、この読み込みが書き換える物 (fo:retrieve-marker の variants・索引の項目の endId) とその祖先は写す
    // (前の読み込みの木の物は、前の文書の組版も持っているので、その場で書き換えない)
    const targets = new Set<object>([...rec.retrieves.map((x) => x.r), ...rec.indexEls.map((x) => x[1]), ...rec.rangeOps.flatMap((op) => (op[0] === 'open' ? [op[2]] : []))]);
    if (targets.size) {
      if (!copies) {
        copies = this.pathCopies ??= new Map<object, object>();
        if (seq) seq = copyPaths(seq, targets, copies);
      }
      // 木の中に無い物 (索引の項目は、文書の indexEntries と読み込みの状態から指す) は、それだけを写す
      for (const t of targets) if (!copies.has(t)) copies.set(t, { ...t });
    }
    const cp = <T>(v: T): T => ((copies && v && typeof v === 'object' ? copies.get(v) : undefined) as T | undefined) ?? v;
    const indexEls: SeqRecord['indexEls'] = rec.indexEls.map(([o, e0, st]) => {
      const e = cp(e0);
      // 範囲の終わり (endId) は、後ろの page-sequence が付ける。前の回に後ろで付けたものを、読み終えたときの状態に戻す
      // (同じ値なら書かない。写さなかった項目は前の読み込みの木の物で、前の文書の組版も持っている)
      if (st.endId === undefined) {
        if (e.endId !== undefined) delete e.endId;
      } else if (e.endId !== st.endId) e.endId = st.endId;
      const n = map.get(o)!;
      this.indexEls.set(n, e);
      return [n, e, st];
    });
    const indexEnds: SeqRecord['indexEnds'] = rec.indexEnds.map(([o, id]) => {
      const n = map.get(o)!;
      this.indexEnds.set(n, id);
      return [n, id];
    });
    const rangeOps: SeqRecord['rangeOps'] = copies ? rec.rangeOps.map((op) => (op[0] === 'open' ? ['open', op[1], cp(op[2])] : op)) : rec.rangeOps;
    for (const op of rangeOps) {
      if (op[0] === 'open') this.indexRanges.set(op[1], op[2]);
      else {
        const b = this.indexRanges.get(op[1]);
        const end = b && `${b.id}-kumiori-index-end`;
        if (b && b.endId !== end) b.endId = end;
      }
    }
    if (rec.indexListSeen) this.indexListSeen = true;
    const retrieves = copies ? rec.retrieves.map((x) => ({ ...x, r: cp(x.r) })) : rec.retrieves;
    this.retrieves.push(...retrieves);
    const markers = rec.markers.map(({ el, mk }) => ({ el: map.get(el)!, mk: cp(mk) }));
    this.markerEls.push(...markers);
    [this.boundedNoted, this.chainOrientNoted, this.chainFootNoted, this.chainRotNoted] = rec.flags;
    this.fieldSeq = rec.fieldSeq;
    this.records[ord - 1] = {
      ...rec,
      el: ps,
      seq,
      rangeOps,
      retrieves,
      unsupportedAt: rec.unsupportedAt.map(([k, src]) => [k, shiftSource(src, dLine)]),
      diagnostics: dLine ? rec.diagnostics.map((d) => (d.source ? { ...d, source: shiftSource(d.source, dLine) } : d)) : rec.diagnostics,
      indexEls,
      indexEnds,
      markers,
      ...(struct ? { struct } : {}),
    };
    if (this.opts.reuse?.stats) this.opts.reuse.stats.reused++;
    return { seq };
  }
  private pageSequence0(ps: XEl, masters: Map<string, MasterInfo>, seqMasters: Map<string, XEl>, root: XEl): LPageSequence | undefined {
    const ref = this.attr(ps, 'master-reference') ?? '';
    // 参照先 (simple-page-master か page-sequence-master) から、既定マスターと条件付き候補を決める
    let def = masters.get(ref);
    const alts: { when: ConditionalPageMaster['when']; info: MasterInfo }[] = [];
    const sm = seqMasters.get(ref);
    if (sm) this.usedSeqMasters.add(sm);
    // page-sequence-master の部分列 (§6.4.8-6.4.11): 順序・maximum-repeats・条件 (blank-or-not-blank を含む) をそのまま保つ
    const seqItems: Array<{ kind: 'single' | 'repeatable' | 'alternatives'; maxRepeats?: number; entries: { when: ConditionalPageMaster['when']; info: MasterInfo }[] }> = [];
    if (!def && sm) {
      let k = 0;
      for (const c of this.els(sm)) {
        const n = this.name(c);
        const entries: { when: ConditionalPageMaster['when']; info: MasterInfo }[] = [];
        const push = (r: XEl, when: ConditionalPageMaster['when']) => {
          const info = masters.get(this.attr(r, 'master-reference') ?? '');
          if (info) {
            alts.push({ when, info });
            entries.push({ when, info });
          }
        };
        const mr = this.attr(c, 'maximum-repeats');
        const maxRepeats = mr && mr !== 'no-limit' && Number.isFinite(parseInt(mr, 10)) ? parseInt(mr, 10) : undefined;
        if (n === 'single-page-master-reference') {
          push(c, { pagePosition: k === 0 ? 'first' : 'rest' });
          entries.forEach((e) => (e.when = {}));
          seqItems.push({ kind: 'single', entries });
        } else if (n === 'repeatable-page-master-reference') {
          push(c, {});
          seqItems.push({ kind: 'repeatable', maxRepeats, entries });
        } else if (n === 'repeatable-page-master-alternatives') {
          for (const r of this.els(c)) {
            const pos = this.attr(r, 'page-position');
            const oe = this.attr(r, 'odd-or-even');
            const bn = this.attr(r, 'blank-or-not-blank');
            const when: ConditionalPageMaster['when'] = {};
            if (pos === 'first' || pos === 'last' || pos === 'rest' || pos === 'only') when.pagePosition = pos;
            if (oe === 'odd' || oe === 'even') when.oddOrEven = oe;
            if (bn === 'blank' || bn === 'not-blank') when.blankOrNotBlank = bn;
            push(r, when);
          }
          seqItems.push({ kind: 'alternatives', maxRepeats, entries });
        }
        k++;
      }
      // 既定のマスター (百分率の基準・flow の幅・条件に合う候補が無いときの後備): 白ページ (blank-or-not-blank="blank") の候補は選ばない
      // (白ページ用のマスターを alternatives の先頭に置く書き方が多い)。条件の無い候補 → rest の候補 → 最初の白ページでない候補 → 先頭
      const notBlank = (a: { when: ConditionalPageMaster['when'] }) => a.when.blankOrNotBlank !== 'blank';
      def = (
        alts.find((a) => notBlank(a) && !a.when.pagePosition && !a.when.oddOrEven) ??
        alts.find((a) => notBlank(a) && a.when.pagePosition === 'rest') ??
        alts.find(notBlank) ??
        alts[0]
      )?.info;
    }
    if (!def) {
      // 組むページのマスターが無いので、この page-sequence の中身を組まない (XSL 1.1 §6.4.5: master-reference は、
      // fo:simple-page-master か fo:page-sequence-master の master-name に当たらなければならない)。出力から中身が欠けるので誤り
      const text = msg(`master-reference "${ref}" が見つからないので、この page-sequence を組みません`, `master-reference "${ref}" was not found; this page-sequence is not typeset`);
      this.note(text, diag('fo/master-reference-not-found', text, { name: ref }, this.here(ps)));
      return undefined;
    }
    const seqWm = this.wmOf(this.attr(ps, 'writing-mode') ?? '');
    const wm = seqWm ?? def.bodyWm ?? 'horizontal-tb';
    // XSL-FO の既定値 (font-size=medium=10pt, line-height=normal, text-align=start。互換モードの値。既定では両端揃えにしない) を土台に、fo:root → page-sequence の順で重ねる。
    // Kumiori の既定 (10.5pt・行送り 1.7・両端揃え) をそのまま使うと、FO の文書が想定する文字の大きさ・行送り・字間とずれる。
    const ctxRoot: Ctx = { seqEl: ps, fontSize: this.defaultFontSize, wm, startIndent: 0, endIndent: 0, refOrigin: def.bodyOrigin, refSize: def.bodySize, pageSize: { w: def.pageW, h: def.pageH }, cbH: def.bodySize.h, ws: WS_INITIAL, rtl: !seqWm && !!def.bodyRtl, flip: flipOf(this.attr(ps, 'writing-mode') ?? def.bodyWmAttr ?? '') };
    const rootStyle = this.textStyle(root, ctxRoot, true);
    const style = this.textStyle(ps, rootStyle.ctx, true);
    // fo:page-sequence に書いた継承される特性 (text-transform・font-family・color・xml:lang・relative-align・改訂バーなど) は、
    // fo:root のものに重ねて中へ伝える (XSL 1.1 §5.1.4: 継承される特性はどの要素にも書け、親から子へ伝わる)
    const ctx: Ctx = style.ctx;
    const baseStyle: TextStyle = {
      fontSize: this.defaultFontSize,
      lineHeight: this.defaultLineHeight,
      textAlign: 'start',
      textIndent: 0,
      // 行末の約物のぶら下げは既定で行わない (axf:hanging-punctuation の初期値は none。指定の無い段落は「句読/点」と送ってぶら下げない)
      hangingPunctuation: false,
      // 行番号の字の大きさの既定は medium (互換モードでは本文の大きさによらず 10pt)
      ...(this.spec ? {} : { lineNumber: { fontSize: this.defaultFontSize } }),
      // 行の高さは、書体の上下の高さに line-height を割り振って決める (互換モード)。ブロックと同じ書体の指定の字は、ブロックの nominal-font の
      // 上下で割り振るので、和欧混在の行も行送りは line-height のまま (layoutEngine の nominalDiff・lineMetrics.ts の fontLineMetricsOf)
      fontLineMetrics: !this.spec,
      // 仕様モード: 代わりの書体 (和文の書体で組んだ字) の行の高さ・基線は、最初に使える書体の上下で決める
      // (欧文だけの行と和文を含む行で、表の隣のセルの基線がそろう)
      ...(this.spec ? { primaryFontMetrics: true } : {}),
      // 和欧間アキ・約物の連続の詰め (互換モードの既定。仕様モードでは行わない)
      textAutospace: !this.spec,
      // 和欧間のアキで、全角の空白も和字として扱う (アンテナハウスの axf:text-autospace。見本の「Q1　情報…」「　t」は四分アキ)
      textAutospaceIdeographicSpace: true,
      // 両端揃えで、約物の前後も字間を空ける (互換モード。アンテナハウスの組版結果に合わせる。仕様モードは JLREQ §3.1.11 のとおり空けない)
      ...(this.spec ? {} : { justifyPunctuationAh: true }),
      punctuationSqueeze: !this.spec,
      // 追込みで詰める量 (語間・約物・和欧間のアキの合計) は 1 行に二分 (約物 1 つ分) まで (互換モード。inlineLayout の squeezeCap)
      ...(this.spec ? {} : { lineSqueezeMax: 0.5 }),
      // 追込みで、欧文の語間と和欧間の四分アキを詰めない (互換モード。inlineLayout の noSpaceSqueeze。ブロックの揃えによらない)。
      // アンテナハウスの組版結果 (V6 の見本 151) で確かめたこと: 30 字以上の行で、両端揃えでない段落の欧文の語間 (約 800 か所) は
      // すべて空白の字の幅のまま、和字と欧字の間 (約 470 か所) はすべて四分以上。両端揃えの段落でも、語間 (約 2,900 か所) は
      // すべて空白の字の幅以上、和字と欧字の間 (約 1,500 か所) は、測りの例外の 5 か所を除いて四分以上 (両端揃えの行は、広げる側にだけ
      // 伸びる)。詰めれば入る字・語は次の行へ送っている。行中の約物のアキを詰めた行 (読点・括弧の後ろが全角より狭い行) はあるので、
      // 約物の追込みは止めない
      noSpaceSqueeze: !this.spec,
      // 全角で組むあいまいな字 (≧・① など) の前後で改行してよい (互換モード。lineBreak.ts の aiWide)。見本 table-keep-together-overflow-1
      // で、アンテナハウスは MS 明朝で組んだ「fo:table-body≧fo:table-row」を ≧ の後ろで改行する。仕様モードは UAX #14 の既定 (AL)
      ...(this.spec ? {} : { ambiguousWideBreak: true }),
      // 仕様モード: 追込みで欧文の語間 (空白) を詰めるのは、両端揃えで組む行だけ (inlineLayout の markWordSqueeze)。
      // XSL 1.1 §7.17.8: word-spacing="normal" の語間 (空白の字の前後の space-start・space-end) は .maximum も .minimum も .optimum と同じ
      // で、縮める幅が無い。§7.16.9: 字の並びに手を入れてよいのは justify のとき (箱の位置を変えるほかに、行の中の箱を伸ばしてよい)。
      // start・end・center・inside・outside (left・right) は、行の中身を寄せるだけ。
      // CSS Text 3 §6.1 (justify のときは、字の間を変えて箱を伸び縮みさせてよい)・§6.4.1・
      // §7.1 (word-spacing: normal は語間を足さない) も同じ。
      // 約物のアキの追込みは、揃えによらず行う。
      // 互換モードは、揃えによらず語間・和欧間を詰めない (上の noSpaceSqueeze) ので、この指定は要らない
      ...(this.spec ? { wordSqueezeJustifiedOnly: true } : {}),
      // 仕様モード: 両端揃えで組む行でも、欧文の語間 (空白) は、word-spacing.minimum の指定が無ければ詰めない (inlineLayout の
      // wordSpaceShrinkLimit が 0)。XSL 1.1 §7.17.8: “For "normal": .optimum = …, .maximum = .optimum, .minimum = .optimum”、
      // <length> も “.maximum = .optimum, .minimum = .optimum” で、縮める幅が無い。詰めれば入る語は次の行へ送り、両端揃えの行は
      // 広げる側にだけ伸ばす (§7.16.9 の justify)。word-spacing.minimum があれば、その幅まで縮める (readWordSpacingRange)
      ...(this.spec ? { wordSpaceShrinkLimit: 0 } : {}),
      // 行頭の始め括弧類の前のアキ: axf:punctuation-trim の指定が無ければ、段落の 1 行目の先頭だけ詰める。
      // 段落の途中で折り返した行の先頭は詰めない (互換モードの既定)
      punctuationTrimParagraphStart: !this.spec,
      // 行末の終わり括弧類・句読点の後ろの二分アキは捨てる (互換モードの既定。右寄せ・中央揃えの行は、
      // 行末の 。 の字面が枠の端に来る / 二分の半分だけ右へ寄る)
      punctuationTrimEnd: !this.spec,
      // 小書き仮名・長音記号は行頭に置いてよい (axf:line-break の初期値 normal。
      // 「ドキ／ュメント」「ペ／ージ」「フ／ォーマット」と分けてよい。
      // 繰返し記号は、normal でも行頭禁則 (UAX #14 の NS))
      looseLineStart: !this.spec,
      rubyOverhang: !this.spec,
      // 分綴した行の終わりに出す字: 仕様モードは hyphenation-character の初期値 U+2010 (XSL 1.1 §7.10.5 “Initial: The Unicode hyphen
      // character U+2010”)。互換モードは U+002D (組版の既定) のまま
      ...(this.spec ? { hyphenLimits: { ...SPEC_HYPHEN_LIMITS } } : {}),
      ...(ctxRoot.rtl ? { direction: 'rtl' as const } : {}),
      ...rootStyle.style,
      ...style.style,
    };
    // 行番号の指定は、既定 (字の大きさ) に root・page-sequence の指定を重ねる (丸ごと置き換えない)
    if (!this.spec && (rootStyle.style.lineNumber || style.style.lineNumber))
      baseStyle.lineNumber = { fontSize: this.defaultFontSize, ...rootStyle.style.lineNumber, ...style.style.lineNumber };

    const statics = this.els(ps).filter((e) => this.name(e) === 'static-content');
    // fo:flow を領域へ割り当てる (XSL 1.1 §6.4.1.4・§6.4.22〜§6.4.27): page-sequence の flow-map-reference (§7.27.19) が
    // fo:flow-map を引けば、その fo:flow-assignment の並び。引かなければ、暗黙の割り当て (各 fo:flow を、flow-name と同じ region-name の領域へ)。
    // 1 つの割り当ての流れの並び (fo:flow-source-list) は、つないで 1 つの流れにする (§6.4.24)。本文 (使うページマスターのどれかの region-body)
    // へ割り当てた流れは本文へ、本文でない領域 (region-before など) へ割り当てた流れは、その領域で本文と別にページを送って組む
    // (LPageSequence.regionFlows)。領域の並び (fo:flow-target-list) が 2 つ以上のとき (領域をつないで流す) は未対応で、最初の領域へ流す。
    // 本文へ割り当てた流れが無ければ、仕様ではどの領域にも流れないが、flow-name を省いた・間違えた文書を空にしないよう、
    // 最初の fo:flow を本文へ流して注意に出す (§7.27.5: 名前が空のときは誤りを報告し、処理は続けてよい)
    const flowEls = this.els(ps).filter((e) => this.name(e) === 'flow' && this.isFo(e));
    const usedMasters = [def, ...alts.map((a) => a.info)];
    this.askedNames.add('flow-name');
    for (const e of flowEls) this.markAsked(e, 'flow-name');
    const assignments = this.flowAssignments(ps, flowEls);
    const isBody = (name: string) => usedMasters.some((i) => i.bodyName === name || !!i.bodyRects?.some((r) => r.name === name));
    // 本文でない領域へ流せるのは、使うページマスターのすべてに、その名前の大きさのある領域があるとき
    // 見開きのページマスターのまたがる領域 (axf:spread-region) は、見開きでないページマスターには無くてよい (そのページには置かない)
    const isRegion = (name: string) =>
      !isBody(name) &&
      usedMasters.every((i) => { const r = i.regionRects.get(name); return (!!r && r.w > 0 && r.h > 0) || (!r && !i.spread && usedMasters.some((j) => j.spread?.spreadRegions.has(name))); });
    const bodyFlows: XEl[] = [];
    const regionAssigned: Array<{ region: string; flows: XEl[]; /** つなぐ本文でない領域の名前の並び (2 つ以上のとき) */ chain?: string[] }> = [];
    /** 本文の流れをつなぐ領域の名前の並び (fo:flow-target-list に、region-body を含む 2 つ以上の領域があるとき。PageMaster.bodyChain) */
    let chain: string[] | undefined;
    // region-body でない領域につないだ流れの脚注 (案 a。design/region-chaining.md): その領域には脚注の領域が無い (§6.4.14〜§6.4.18 の領域は
    // region-reference-area だけを作る) ので、仕様に定めが無い。参照を置いた領域の下に置き、知らせる
    const noteChainFootnotes = (names: string[], flows: XEl[]) => {
      if (this.chainFootNoted || !names.some((t) => !isBody(t))) return;
      const hasFoot = (e: XEl): boolean => this.els(e).some((c) => (this.isFo(c) && this.name(c) === 'footnote') || hasFoot(c));
      if (!flows.some(hasFoot)) return;
      this.chainFootNoted = true;
      this.note(msg('region-body でない領域へつないだ流れの脚注は、参照を置いた領域の下に置きました (その領域には脚注の領域が無く、仕様に定めがありません)', 'footnotes in a flow chained into regions other than region-body were placed below the region holding the reference (such regions have no footnote area, and the specification does not define this)'));
    };
    for (const a of assignments) {
      if (!a.flows.length) continue;
      // 2 つ以上の領域をつないで流す (§6.4.26: 領域の並びの順に埋める)。ページマスターに無い領域は飛ばす (どのページマスターにも無い名前は、つなぎに入れない)
      const seenTargets = new Set<string>();
      // 同じ領域の名前を 2 度書いたものは、2 度目を飛ばして知らせる (同じ領域に 2 回流すと、字が重なった)
      const targets = a.targets.filter((t) => {
        if (!(isBody(t) || isRegion(t))) return false;
        if (seenTargets.has(t)) {
          this.miss(msg(`fo:flow-target-list の同じ領域 (${t.slice(0, 40)}) の 2 度目`, `a repeated region (${t.slice(0, 40)}) in fo:flow-target-list`));
          return false;
        }
        seenTargets.add(t);
        return true;
      });
      if (targets.length > 1) {
        // region-body を含むつなぎは、本文の流れにする (本文の流れのつなぎは 1 つだけ)
        if (targets.some(isBody) && !chain) {
          chain = targets;
          bodyFlows.push(...a.flows);
          noteChainFootnotes(targets, a.flows);
          continue;
        }
        // region-body でない領域だけのつなぎ: 最初の領域の仮の page-sequence で、つなぐ領域の矩形を段にして組む (組版の addRegionFlows)
        if (!targets.some(isBody) && !regionAssigned.some((r) => targets.includes(r.region) || r.chain?.some((t) => targets.includes(t)))) {
          regionAssigned.push({ region: targets[0], flows: [...a.flows], chain: targets });
          noteChainFootnotes(targets, a.flows);
          continue;
        }
      }
      const target = a.targets.find(isBody) ?? a.targets.find(isRegion);
      // (どのページマスターにも無い名前は飛ばすので、知らせない)
      if (targets.length > 1) this.note(msg(`fo:flow-target-list の領域の並びが、ほかの流れのつなぎと重なるので、${target ? `"${target}"` : '最初の領域'} だけへ流しました`, `the regions in fo:flow-target-list overlap the chain of another flow; the flow was placed only in ${target ? `"${target}"` : 'the first region'}`));
      if (target === undefined) {
        // 本文へ割り当てた流れが無いときだけ、本文へ流す (下の bodyFlows が空のとき)
        a.fallback = true;
        continue;
      }
      if (isBody(target)) bodyFlows.push(...a.flows);
      else {
        const prev = regionAssigned.find((r) => r.region === target);
        if (prev) prev.flows.push(...a.flows);
        else regionAssigned.push({ region: target, flows: [...a.flows] });
      }
    }
    if (!bodyFlows.length) {
      const fb = assignments.find((a) => a.fallback && a.flows.length);
      if (fb) {
        bodyFlows.push(...fb.flows);
        const t = fb.targets[0] ?? '';
        if (usedMasters.some((i) => i.regionRects.has(t))) this.note(msg(`領域 "${t}" が、使うページマスターのどれかに無い (大きさが 0) ので、流れを本文の領域へ流しました`, `the region "${t}" is missing (or has no size) in one of the page masters used; the flow was placed in the body region`));
        else if (t) this.note(msg(`flow-name "${t}" に合う領域が無いので、本文の領域へ流しました`, `no region matches flow-name "${t}"; its content was flowed into the body region`));
        else this.note(msg('fo:flow に flow-name が無いので、本文の領域へ流しました', 'fo:flow has no flow-name; its content was flowed into the body region'));
      }
    }
    const flowEl = bodyFlows[0];
    const assigned = new Set<XEl>([...bodyFlows, ...regionAssigned.flatMap((r) => r.flows)]);
    // 読まずに捨てる子 (どの領域にも割り当てなかった fo:flow など) は、読み込みの報告に数える。
    // 約物のアキの宣言 (readPunctuationSpacing が読む) は除く。fo:folio-prefix・fo:folio-suffix (最初の 1 つずつ) は、ページ番号の所で読む (withFolio)
    const folio = this.folioEls(ps);
    for (const e of this.els(ps)) {
      const en = this.name(e);
      if (en === 'static-content' || assigned.has(e) || e === folio.prefix || e === folio.suffix) continue;
      if (!this.isFo(e) && PUNCT_SPACING_ELEMENTS.has(en)) continue;
      // fo:title (§6.4.21): page-sequence の題。対話的な処理系が題の窓などに出すためのもので、ページには組まない (組まないのが仕様どおりなので報告しない)
      if (en === 'title' && this.isFo(e)) continue;
      this.missElement(e, en === 'flow' && this.isFo(e) ? `flow:${this.attr(e, 'flow-name') ?? ''}` : undefined);
    }
    // 使用するマスター (既定 + 条件付き) のどれにも無いリージョン名の static-content だけを「未対応」と数える
    const known = new Set<string>();
    for (const info of [def, ...alts.map((a) => a.info)]) for (const k of [...info.regionRects.keys(), ...(info.spread?.rightRegions.keys() ?? [])]) known.add(k);
    let sepEl: XEl | undefined;
    let bfSepEl: XEl | undefined;
    const regionOf = (sc: XEl) => this.staticRegions?.get(sc) ?? this.attr(sc, 'flow-name') ?? '';
    for (const sc of statics) {
      const fname = regionOf(sc);
      if (fname === 'xsl-footnote-separator') sepEl = sc;
      else if (fname === 'xsl-before-float-separator') bfSepEl = sc;
      else if (!known.has(fname)) this.missElement(sc, `static-content:${fname}`);
    }
    // static-content は、リージョンの寸法・向きがマスターごとに違うので、マスターごとに読み直す。
    // 読み込みの報告の数 (counts・unsupported・droppedLinks・files) は文書に書かれた要素の数なので、同じ static-content の 2 度目からは数えない
    const countedStatics = new Set<XEl>();
    const staticChildren = (sc: XEl, c: Ctx): Array<LBlockLevel | LInlineLevel> => {
      if (!countedStatics.has(sc)) {
        countedStatics.add(sc);
        return this.children(sc, c);
      }
      const { counts, unsupported, droppedLinks, files } = this.report;
      const kept = structuredClone({ counts, unsupported, droppedLinks, files });
      try {
        return this.children(sc, c);
      } finally {
        this.report.counts = kept.counts;
        this.report.unsupported = kept.unsupported;
        if (kept.droppedLinks) this.report.droppedLinks = kept.droppedLinks;
        else delete this.report.droppedLinks;
        if (kept.files) this.report.files = kept.files;
        else delete this.report.files;
      }
    };
    const staticFor = (info: MasterInfo): LBlockContainer[] => {
      const out: LBlockContainer[] = info.regionBgs.map((b) => ({
        type: 'block-container' as const,
        absolutePosition: true,
        layer: 'behind' as const,
        left: b.x,
        top: b.y,
        width: b.w,
        height: b.h,
        backgroundColor: b.color,
        ...(b.image ? { backgroundImage: b.image } : {}),
        // リージョンの罫線は、リージョンの矩形の内側に描く
        ...(b.border ? { border: b.border, boxSizing: 'border-box' as const } : {}),
        children: [],
      }));
      // 領域の背景も、罫線 (互換モードだけ) の内側までに塗る (§4.9.4)
      for (const c of out) this.clipBackground(c);
      // 見開きのページマスターは、右のページの領域にも置く (ページ番号は右のページのもの。LBlockContainer.spreadRight)
      for (const [rects, right] of [[info.regionRects, false], ...(info.spread ? [[info.spread.rightRegions, true]] : [])] as Array<[Map<string, RegionRect>, boolean]>)
      for (const sc of statics) {
        const fname = regionOf(sc);
        const r = rects.get(fname);
        if (!r) continue;
        if (r.w <= 0 || r.h <= 0) continue;
        // リージョンは、自身の writing-mode と reference-orientation を持つ (page-sequence の from-page-master-region() = リージョンの指定に従う)。
        // writing-mode の既定は、page-sequence が明示していればその値、無ければ横書き (本文が縦書きでも、ヘッダ等は横書き)。
        const rwm = r.wm ?? seqWm ?? 'horizontal-tb';
        const ro = r.ro ?? 0;
        const odd = ro === 90 || ro === 270;
        const lw = odd ? r.h : r.w; // 回転前の局所の幅・高さ
        const lh = odd ? r.w : r.h;
        // static-content 自身の継承される性質 (font-size など) は、中の要素へ引き継ぐ
        const scs = this.textStyle(sc, { ...ctx, inStatic: true, wm: rwm, refOrigin: { x: r.x, y: r.y }, refSize: { w: lw, h: lh }, width: rwm === 'horizontal-tb' ? lw : lh, cbW: rwm === 'horizontal-tb' ? lw : lh, cbH: lh });
        const c = staticChildren(sc, scs.ctx);
        const cont: LBlockContainer = { type: 'block-container', absolutePosition: true, left: r.x, top: r.y, width: lw, height: lh, ...scs.style, writingMode: rwm, children: c };
        if (ro) cont.rotation = ro;
        if (right) cont.spreadRight = true;
        if (r.clip) cont.overflow = 'hidden';
        if (r.align === 'center') cont.blockAlign = 'center';
        else if (r.align === 'after') cont.blockAlign = 'end';
        // タグ付き PDF: region-before・region-after の柱は、ページの上・下の柱 (Artifact の Pagination の Subtype Header・Footer。ISO 32000-1 §14.8.2.2.2)
        if (this.sb) cont.tag = this.sb.artifact(r.side === 'before' ? 'header' : r.side === 'after' ? 'footer' : 'pagination');
        out.push(cont);
      }
      return out;
    };

    // page-sequence の reference-orientation (数値) は、本文 (region-body) の向きを上書きする。from-page-master-region() は region-body の指定に従う
    // inherit は親 (fo:root など) の計算値を数値として使う (§5.9.10.1)
    const psRo = this.attr(ps, 'reference-orientation');
    const seqRo = psRo && (/^-?\d+$/.test(psRo) || psRo === 'inherit') ? this.refOrientation(ps) : undefined;
    // ページの背景画像 (アンテナハウス拡張: page-sequence の axf:background-image など)
    const seqBg = this.backgroundImage(ps, ctx, 'axf:');
    // 本文でない領域へ流す流れの領域の矩形を、ページマスターに書く (PageMaster.regions。組版の側が、その領域を本文の代わりにしたページで組む)
    // 本文の流れをつなぐ region-body (chain): 本文の領域を、つなぐ領域を囲む矩形にし、領域ごとの矩形と段組を PageMaster.bodyChain に持つ
    // (段の総数を columns.count にして、段組の流れで組む)。ページマスターに無い領域は飛ばす
    const chained = (m: PageMaster, info: MasterInfo): PageMaster => {
      const rs = chainRectsOf(chain ?? [], info);
      if (!rs.length) return m;
      // 見開きのページマスター: 左右のページの region-body を、左から順につなぐ (1 つだけなら、その矩形を本文にする)
      // 向き (writing-mode・reference-orientation) の違う領域をつないだとき: 最初の領域の向きで組み、知らせる
      if (rs.some((r) => r.orient !== rs[0].orient) && !this.chainOrientNoted) {
        this.chainOrientNoted = true;
        this.note(msg('fo:flow-target-list でつないだ region-body の書字方向・reference-orientation が違うので、最初の領域の向きで組みました', 'the region-body elements chained by fo:flow-target-list differ in writing-mode or reference-orientation; they were laid out in the orientation of the first region'));
      }
      const x0 = Math.min(...rs.map((r) => r.x));
      const y0 = Math.min(...rs.map((r) => r.y));
      const x1 = Math.max(...rs.map((r) => r.x + r.w));
      const y1 = Math.max(...rs.map((r) => r.y + r.h));
      const margins = { top: y0 / PT_PER_MM, left: x0 / PT_PER_MM, right: (info.pageW - x1) / PT_PER_MM, bottom: (info.pageH - y1) / PT_PER_MM };
      const total = rs.reduce((t, r) => t + Math.max(1, r.columns), 0);
      // (本文の段組は、最初の領域が region-body でなくても、本文の段の値 (間隔・段罫など) を引き継ぐ)
      const { columns: cols, bodyChain: _bc, ...rest } = m;
      void _bc;
      if (total === 1) return { ...rest, margins };
      return {
        ...rest,
        margins,
        // 脚注は、参照を置いた領域の下 (XSL 1.1 §6.12.3: 参照を置いた region-body の footnote-reference-area)。段ごとに脚注を置く組み方を使う
        columns: { ...(cols ?? {}), count: total, footnotePosition: 'column' as const },
        bodyChain: rs.map((r) => ({ x: (r.x - x0) / PT_PER_MM, y: (r.y - y0) / PT_PER_MM, width: r.w / PT_PER_MM, height: r.h / PT_PER_MM, columns: r.columns, ...(r.gap !== undefined ? { gap: r.gap / PT_PER_MM } : {}) })),
      };
    };
    const withRegions = (m0: PageMaster, info: MasterInfo): PageMaster => {
      const m = chain || info.spread ? chained(m0, info) : m0;
      if (!regionAssigned.length) return m;
      const regions: NonNullable<PageMaster['regions']> = {};
      for (const ra of regionAssigned) {
        // 本文でない領域だけのつなぎ: つなぐ領域を囲む矩形と、領域ごとの矩形 (向きは最初の領域のもの)
        const rs = ra.chain ? chainRectsOf(ra.chain, info) : [];
        if (rs.length > 1) {
          if (rs.some((c) => c.orient !== rs[0].orient) && !this.chainOrientNoted) {
            this.chainOrientNoted = true;
            this.note(msg('fo:flow-target-list でつないだ領域の書字方向・reference-orientation が違うので、最初の領域の向きで組みました', 'the regions chained by fo:flow-target-list differ in writing-mode or reference-orientation; they were laid out in the orientation of the first region'));
          }
          const x0 = Math.min(...rs.map((c) => c.x));
          const y0 = Math.min(...rs.map((c) => c.y));
          const x1 = Math.max(...rs.map((c) => c.x + c.w));
          const y1 = Math.max(...rs.map((c) => c.y + c.h));
          // 回した領域 (reference-orientation が 0 でない) のつなぎは、回さずに組む (段の矩形を回した向きに置き換えないため)
          if (info.regionRects.get(ra.region)?.ro && !this.chainRotNoted) {
            this.chainRotNoted = true;
            this.note(msg('fo:flow-target-list でつないだ、reference-orientation が 0 でない領域は、回さずに組みました', 'regions with a non-zero reference-orientation chained by fo:flow-target-list were laid out without rotation'));
          }
          regions[ra.region] = {
            x: x0 / PT_PER_MM,
            y: y0 / PT_PER_MM,
            width: (x1 - x0) / PT_PER_MM,
            height: (y1 - y0) / PT_PER_MM,
            chain: rs.map((c) => ({ x: (c.x - x0) / PT_PER_MM, y: (c.y - y0) / PT_PER_MM, width: c.w / PT_PER_MM, height: c.h / PT_PER_MM, columns: c.columns })),
          };
          continue;
        }
        const r = info.regionRects.get(ra.region);
        // 見開きのまたがる領域の流れ: 見開きでないページマスターには、その領域が無い (組版の addRegionFlows が、そのページには置かない)
        if (!r) continue;
        // 領域の reference-orientation (§7.21.3): 流れを、回した領域の中に組む (組版の addRegionFlows が、仮の page-sequence の bodyRotation にする)
        regions[ra.region] = { x: r.x / PT_PER_MM, y: r.y / PT_PER_MM, width: r.w / PT_PER_MM, height: r.h / PT_PER_MM, ...(r.ro ? { rotation: r.ro as 90 | 180 | 270 } : {}) };
      }
      return { ...m, regions };
    };
    const rotated = (m0: PageMaster): PageMaster => {
      // fo:simple-page-master に背景の画像があれば (互換モード)、そちらを使う (アンテナハウスの「背景の拡張」の説明: simple-page-master に
      // 背景の指定があれば、page-sequence への背景の指定は使わない)
      const m = seqBg && !m0.backgroundImage ? { ...m0, backgroundImage: seqBg } : m0;
      if (seqRo === undefined) return m;
      const { bodyRotation: _r, ...rest } = m;
      void _r;
      return seqRo ? { ...rest, bodyRotation: seqRo } : rest;
    };
    const seq: LPageSequence = {
      type: 'page-sequence',
      // id (§7.30.8): ページ番号の参照 (§6.6.11・§6.6.12) では、この page-sequence の作った最初・最後のページを指す
      ...this.idOf(ps),
      discardLeadingSpace: true,
      ...baseStyle,
      ...(style.style.writingMode ? { writingMode: style.style.writingMode } : {}),
      master: withRegions(rotated(def.master), def),
      staticContent: staticFor(def),
      flow: { type: 'flow', writingMode: wm, children: [] },
    };
    if (alts.length) {
      seq.masterAlternatives = alts.map((a) => ({ when: a.when, master: withRegions(rotated(a.info.master), a.info), staticContent: staticFor(a.info) }));
    }
    if (seqItems.length) {
      seq.masterSequence = seqItems.map((it) => ({
        kind: it.kind,
        ...(it.maxRepeats !== undefined ? { maxRepeats: it.maxRepeats } : {}),
        masters: it.entries.map((e) => ({ when: e.when, master: withRegions(rotated(e.info.master), e.info), staticContent: staticFor(e.info) })),
      }));
    }
    this.boundedPage(seq, root, def, alts, seqItems, wm);
    const sepBodyW = def.pageW - (def.master.margins.left + def.master.margins.right) * PT_PER_MM;
    if (bfSepEl) seq.beforeFloatSeparator = this.children(bfSepEl, { ...ctx, width: sepBodyW });
    // 脚注の区切り (XSL 1.1 §6.12.1.3「Conditional Sub-Regions」: flow-name が xsl-footnote-separator の
    // fo:static-content があれば、それを組んで返る領域を、順に footnote-reference-area の最初の子として入れる。§6.4.1.4・§6.4.5 も、区切りの領域は、この static-content を組んで返る領域だけ)。
    // 区切りを描くのは、この static-content を組んだ結果だけで、仕様に既定の区切り線は無い:
    //  - static-content が無ければ (組む子が無ければ)、区切りを描かない
    //  - あれば、中身をいつもそのまま組む。罫線・アキ・背景を、どの書き方 (longhand・shorthand・絶対の向き・相対の向き) で書いても、
    //    ほかのブロックと同じく読まれる。中身が空 (空のブロックだけなど) なら、組んだ区切りは高さ 0 で何も描かず、static-content が
    //    無いときと同じ結果になる (書いたとおり空として扱う。Kumiori の既定の区切り線では代用しない。どのモードでも)。
    //    前は属性の名前の並びで「空か」を決めていて、border-after-style などで書いた罫線の区切りを捨てていた
    const sepContent = sepEl ? this.children(sepEl, { ...ctx, width: sepBodyW }) : [];
    // 区切りの領域は、脚注の参照領域 (footnote-reference-area) の最初の子になる (§6.12.1.3)。参照領域の始めの、
    // conditionality が discard の space-before は 0 にする (§4.3.1 の空きの解決: 参照領域・行の領域の
    // 始めにある conditional の空きは 0 にする)。組版の側は区切りを先頭の空きを残して組むので、ここで落とす。
    // 落とすのは、先頭のブロックと、前側に罫線・パディングの無い入れ子の先頭のブロックの space-before だけ
    // (margin-top などから来る space-before と space-before.conditionality="retain" は retainSpaceBefore で、残す)
    {
      const before = this.phys('before', wm, ctx.rtl);
      let n = sepContent[0] as { type?: string; margin?: Record<string, number>; padding?: Record<string, number>; border?: Record<string, { width?: number }>; retainSpaceBefore?: boolean; writingMode?: string; children?: unknown[] } | undefined;
      while (n && (n.type === 'block' || n.type === 'block-container') && !n.writingMode) {
        if (!n.retainSpaceBefore && n.margin?.[before] !== undefined) {
          const { [before]: _s, ...rest } = n.margin;
          void _s;
          if (Object.keys(rest).length) n.margin = rest;
          else delete n.margin;
        }
        // 入れ子の先頭のブロックの空きが参照領域の始めに来るのは、親の前側に罫線もパディングも無いとき (block-container は自身が参照領域で、中は組版の側で落とす)
        if (n.type !== 'block' || (n.padding?.[before] ?? 0) > 0 || (n.border?.[before]?.width ?? 0) > 0) break;
        n = n.children?.[0] as typeof n;
      }
    }
    // leader の点はフォントの字 (.) で、区切りのブロックの行の中に置く
    seq.footnotes = sepContent.length ? { separator: { content: sepContent } } : { separator: false };
    // 脚注どうしの間は、本体の space-before / space-after だけ (FO には Kumiori の既定の 2pt のアキは無い)
    seq.footnotes = { ...seq.footnotes, spacing: 0 };
    // アンテナハウスの自動脚注番号の書式・初期値・振り直し
    let fnFmt = this.attr(ps, 'axf:footnote-number-format');
    // 長すぎる書式は読まない (format と同じ。脚注ごとに写される)
    if (fnFmt && fnFmt.length > MAX_COUNTER_LENGTH && [...fnFmt].length > MAX_COUNTER_LENGTH) {
      this.miss(msg(`axf:footnote-number-format (${MAX_COUNTER_LENGTH} 字より長い書式)`, `axf:footnote-number-format (a format longer than ${MAX_COUNTER_LENGTH} characters)`));
      fnFmt = undefined;
    }
    // 脚注の並べ方 (アンテナハウスの拡張 axf:footnote-stacking。page-sequence、無ければ region-body。block (既定) | inline)。
    // 接頭辞の付いた名前なので、互換の指定に関わらず読む。inline は、アンテナハウスのサンプル FO 集の axf-footnote-1 に合わせる (FootnoteOptions.stacking)
    const stacking = trimXmlOpt(this.attr(ps, 'axf:footnote-stacking')) ?? def.footnoteStacking;
    if (stacking === 'inline') seq.footnotes = { ...seq.footnotes, stacking: 'inline' };
    else if (stacking !== undefined && stacking !== 'block') this.miss(`axf:footnote-stacking="${stacking}"`);
    const fnInit = parseInt(this.attr(ps, 'axf:footnote-number-initial') ?? '', 10);
    const fnReset = this.attr(ps, 'axf:footnote-number-reset');
    if (fnFmt || Number.isFinite(fnInit) || fnReset === 'page') {
      seq.footnotes = { ...seq.footnotes };
      if (fnFmt) seq.footnotes.format = fnFmt;
      if (Number.isFinite(fnInit)) seq.footnotes.startNumber = fnInit;
      if (fnReset === 'page') seq.footnotes.reset = 'page';
    }
    // initial-page-number (§7.27.7) と force-page-count (§7.27.6)
    const ipnAttr = this.attr(ps, 'initial-page-number');
    const ipn = parseInt(ipnAttr ?? '', 10);
    if (Number.isFinite(ipn)) seq.initialPageNumber = ipn;
    else if (ipnAttr === 'auto-odd' || ipnAttr === 'auto-even') seq.initialPageNumber = ipnAttr;
    // ページ番号の書式 (§7.26.1)
    let fmt = this.attr(ps, 'format');
    // 長すぎる書式は読めないもの (初期値の "1") とする。書式トークンの桁 ("0001" の 0) は番号を詰める桁数 (XSLT 1.0 §7.7.1) なので、
    // format="0…(10 万桁)1" は、ページ番号ごとに 10 万字を作り、50 ページ (104KB) でメモリを使い切った。上限は、カウンターの表記の
    // 長さの上限 (Counter Styles 3 §2 の MAX_COUNTER_LENGTH。1000 符号位置) と同じにする (実在の書式は数字か、短い字と区切り)
    if (fmt && fmt.length > MAX_COUNTER_LENGTH && [...fmt].length > MAX_COUNTER_LENGTH) {
      this.miss(msg(`format (${MAX_COUNTER_LENGTH} 字より長い書式)`, `format (a format longer than ${MAX_COUNTER_LENGTH} characters)`));
      fmt = undefined;
    }
    if (fmt && fmt !== '1') seq.pageNumberFormat = fmt;
    // 桁区切り (§7.26.2 grouping-separator・§7.26.3 grouping-size。XSLT 1.0 §7.7.1): 10 進の番号を、後ろから grouping-size 桁ごとに
    // grouping-separator (1 字) で区切る。片方だけの指定は無視する (XSLT 1.0 §7.7.1)
    this.markAsked(ps, 'grouping-separator');
    const gSep = ps.getAttribute?.('grouping-separator') ?? undefined;
    const gSizeAttr = this.attr(ps, 'grouping-size');
    if (gSep !== undefined && gSep !== '' && gSizeAttr !== undefined) {
      const gSize = Number(gSizeAttr);
      if ([...gSep].length !== 1) this.miss(`grouping-separator="${gSep}"`);
      else if (!Number.isInteger(gSize) || gSize < 1) this.miss(`grouping-size="${gSizeAttr}"`);
      else seq.pageNumberFormat = withGrouping(seq.pageNumberFormat, gSep, gSize);
    }
    // letter-value (§7.26.4): 字を使う番号の並びが 2 通りある言語で、どちらかを選ぶ (XSLT 1.0 §7.7.1)。対応している書式トークン
    // (a・A・i・I・一 など) には、同じトークンで 2 通りに読めるものが無いので、どの値でも結果は同じ。値だけを確かめる
    const lv = this.attr(ps, 'letter-value');
    if (lv !== undefined && lv !== 'auto' && lv !== 'alphabetic' && lv !== 'traditional') this.miss(`letter-value="${lv}"`);
    const fpc = this.attr(ps, 'force-page-count');
    if (fpc === 'auto' || fpc === 'even' || fpc === 'odd' || fpc === 'end-on-even' || fpc === 'end-on-odd' || fpc === 'no-force') seq.forcePageCount = fpc;
    // 数値 (アンテナハウスの拡張): そのページ数になるまで、末尾に白ページを足す。XSL 1.1 §7.27.6 の値 (auto・even・odd・end-on-even・
    // end-on-odd・no-force) に無い、標準の属性に足された値なので、互換モードのときだけ読む。仕様モードでは、書かなかったものとして報告する
    else if (fpc && /^\d+$/.test(trimXml(fpc))) {
      if (this.spec) this.miss(msg(`force-page-count="${trimXml(fpc)}" (--compat antenna のときだけ解釈する値)`, `force-page-count="${trimXml(fpc)}" (a value read only with --compat antenna)`));
      else seq.forcePageCount = parseInt(fpc, 10);
    }
    if (flowEl) {
      const bodyW = def.pageW - (def.master.margins.left + def.master.margins.right) * PT_PER_MM;
      // fo:flow の継承される性質 (font-family・axf:line-number-* など)
      const fst = this.textStyle(flowEl, ctx);
      // fo:flow の id は、本文の置かれた最初・最後のページを指す
      Object.assign(seq.flow, this.idOf(flowEl), fst.style, { writingMode: wm });
      // 段組のページ: 中の要素の幅 (百分率の基準) は 1 段の幅 (段は参照領域。段組のページの
      // inline-progression-dimension="50%" は、段の幅の半分)。段をまたぐ (span="all") ブロックは本文の幅
      const cols = def.master.columns;
      // 百分率の基準は、本文の参照領域の行の進む方向の寸法 (start-indent・text-indent などの百分率は
      // inline-progression-dimension に対する割合。§7.11.7・§7.16.11)。縦書きの本文は、本文の高さ。
      // 90 度・270 度回した本文 (reference-orientation。§7.21.3) は、幅と高さが入れ替わる (static-content の側と同じ)
      const bodyRo = seqRo ?? def.master.bodyRotation ?? 0;
      const turned = bodyRo === 90 || bodyRo === 270;
      const bodyH = def.pageH - (def.master.margins.top + def.master.margins.bottom) * PT_PER_MM;
      const bodyIpd = (wm === 'horizontal-tb') !== turned ? bodyW : bodyH;
      const colW = cols && cols.count > 1 && wm === 'horizontal-tb' ? Math.max(0, (bodyW - (cols.gap ?? 12 / PT_PER_MM) * PT_PER_MM * (cols.count - 1)) / cols.count) : bodyIpd;
      // 本文へ割り当てた流れが 2 つ以上なら、つないで 1 つの流れにする (§6.4.24)。2 つ目からの流れの継承される性質は、その流れの中身にだけ効かせる
      const flowKids = bodyFlows.flatMap((f, k) => {
        const c = k === 0 ? fst : this.textStyle(f, ctx);
        const kids = this.children(f, { ...c.ctx, wm, width: colW, cbW: colW, ...(colW !== bodyIpd ? { spanW: bodyW } : {}) }) as LBlockLevel[];
        if (k === 0 || (!Object.keys(c.style).length && !f.getAttribute?.('id'))) return kids;
        const wrap: LBlock = { type: 'block', ...this.idOf(f), ...c.style, children: kids };
        return [wrap];
      });
      // 入れ子のブロックの span="all" を効かせるのは互換モードだけ (仕様では fo:flow の直下のブロックにだけ効く。§7.21.4 の Note)
      seq.flow.children = this.spec ? flowKids : this.hoistSpans(flowKids, wm);
      // fo:flow-target-list でつないだ本文の領域の流れの span="all" は、つないだ領域ごとの段の区切り方がまだ決まっていないので、組まずに知らせる
      // (段の区切りの後の段が、つないだ領域の矩形を無視して、低い領域の下へはみ出していた)
      if (chain)
        for (const c of seq.flow.children)
          if (typeof c !== 'string' && c.type === 'block' && c.span === 'all') {
            delete c.span;
            this.miss(msg('span="all" (fo:flow-target-list でつないだ本文の領域の流れ)', 'span="all" (in a flow chained by fo:flow-target-list)'));
          }
      // span="all" のブロックと、そうでないブロックは、別の span-reference-area に入る (§6.4.14)。段組の本文では、組む側がいつも領域を分ける。
      // 1 段の本文は、仕様では領域が 1 つで足りる (「precisely enough」) ので分けない。互換モードでは、1 段でも span の切り替わりで分ける
      // (アンテナハウスの組み方: span="all" の囲みの後の見出しの space-before が、領域の先頭の余白として捨てられる)
      if (!this.spec && seq.flow.children.some((c) => typeof c !== 'string' && c.type === 'block' && c.span === 'all')) seq.spanAreas = true;
      // 本文の書字方向の裏返し (page-sequence か region-body の writing-mode)
      const sf = flipOf(this.attr(ps, 'writing-mode') ?? def.bodyWmAttr ?? '');
      if (sf) {
        seq.writingFlip = sf;
        if (sf.pairs) seq.flow.children = pairText(seq.flow.children) as LBlockLevel[];
      }
    } else if (!regionAssigned.length) this.note(msg('fo:flow がありません', 'there is no fo:flow'));
    // 本文でない領域へ割り当てた流れ: 領域の大きさ・書字方向で組む (組版の側が、本文と別にページを送る。LPageSequence.regionFlows)
    for (const ra of regionAssigned) {
      // (見開きのまたがる領域は、見開きのページマスターにだけある)
      const mi = usedMasters.find((i) => i.regionRects.has(ra.region))!;
      const r = mi.regionRects.get(ra.region)!;
      const rwm = r.wm ?? seqWm ?? 'horizontal-tb';
      // reference-orientation (§7.21.3) の 90・270 度の領域は、回した後の幅と高さで組む (組版の addRegionFlows が、領域の箱を回す)
      const sw = r.ro === 90 || r.ro === 270;
      const [rw, rh] = sw ? [r.h, r.w] : [r.w, r.h];
      const iw = rwm === 'horizontal-tb' ? rw : rh;
      const rctx: Ctx = { ...ctx, wm: rwm, refOrigin: { x: r.x, y: r.y }, refSize: { w: rw, h: rh }, width: iw, cbW: iw, cbH: rh, ...(mi !== def ? { pageSize: { w: mi.pageW, h: mi.pageH } } : {}) };
      const fst = this.textStyle(ra.flows[0], rctx);
      const children = ra.flows.flatMap((f, k) => {
        const c = k === 0 ? fst : this.textStyle(f, rctx);
        const kids = this.children(f, { ...c.ctx, wm: rwm, width: iw, cbW: iw }) as LBlockLevel[];
        if (k === 0 || (!Object.keys(c.style).length && !f.getAttribute?.('id'))) return kids;
        const wrap: LBlock = { type: 'block', ...this.idOf(f), ...c.style, children: kids };
        return [wrap];
      });
      const flow: LFlow = { type: 'flow', ...this.idOf(ra.flows[0]), ...fst.style, writingMode: rwm, children };
      (seq.regionFlows ??= []).push({ region: ra.region, flow });
    }
    return seq;
  }

  /**
   * page-sequence の流れの割り当て (XSL 1.1 §6.4.1.4)。flow-map-reference (§7.27.19) が fo:flow-map (§6.4.22。flow-map-name は §7.27.18) を引けば、
   * その fo:flow-assignment (§6.4.23) ごとに、fo:flow-source-list (§6.4.24) の fo:flow-name-specifier (§6.4.25。flow-name-reference は §7.27.20) が
   * 名指す fo:flow の並びと、fo:flow-target-list (§6.4.26) の fo:region-name-specifier (§6.4.27。region-name-reference は §7.27.21) の領域の名前の並び。
   * 引かなければ (または引く名前の fo:flow-map が無ければ)、暗黙の割り当て: 各 fo:flow を、flow-name と同じ名前の領域へ
   */
  private flowAssignments(ps: XEl, flowEls: XEl[]): Array<{ flows: XEl[]; targets: string[]; fallback?: boolean }> {
    this.staticRegions = undefined;
    const implicit = () => flowEls.map((e) => ({ flows: [e], targets: [e.getAttribute?.('flow-name') ?? ''] }));
    const ref = this.attr(ps, 'flow-map-reference');
    if (ref === undefined) return implicit();
    const map = this.flowMaps.get(ref);
    if (!map) {
      this.note(msg(`flow-map-reference "${ref}" に合う fo:flow-map が無いので、各 fo:flow を、flow-name と同じ名前の領域へ流しました`, `no fo:flow-map matches flow-map-reference "${ref}"; each fo:flow was placed in the region of the same name as its flow-name`));
      return implicit();
    }
    this.usedFlowMaps.add(map);
    // 流れの並びは、fo:flow か fo:static-content (§6.4.24: どちらか一方だけの並び)
    const byName = new Map<string, XEl>();
    for (const e of [...flowEls, ...this.els(ps).filter((c) => this.isFo(c) && this.name(c) === 'static-content')]) {
      this.markAsked(e, 'flow-name');
      const n = e.getAttribute?.('flow-name') ?? '';
      if (!byName.has(n)) byName.set(n, e);
    }
    const out: Array<{ flows: XEl[]; targets: string[] }> = [];
    const used = new Set<XEl>();
    const kids = (el: XEl, n: string) => this.els(el).filter((c) => this.isFo(c) && this.name(c) === n);
    for (const fa of kids(map, 'flow-assignment')) {
      const flows: XEl[] = [];
      for (const sl of kids(fa, 'flow-source-list'))
        for (const sp of kids(sl, 'flow-name-specifier')) {
          const n = this.attr(sp, 'flow-name-reference') ?? '';
          const f = byName.get(n);
          // 同じ流れを 2 つの割り当てに書いたときは、最初の割り当てにだけ入れる (流れの中身を 2 度組まない)
          if (f && !used.has(f)) {
            used.add(f);
            flows.push(f);
          } else if (!f) this.note(msg(`fo:flow-name-specifier の flow-name-reference "${n}" に合う fo:flow がありません`, `no fo:flow matches flow-name-reference "${n}" of fo:flow-name-specifier`));
        }
      const targets: string[] = [];
      for (const tl of kids(fa, 'flow-target-list')) for (const rp of kids(tl, 'region-name-specifier')) targets.push(this.attr(rp, 'region-name-reference') ?? '');
      // fo:static-content の並び: 柱などを、割り当てた領域 (最初の領域) に置く。fo:flow と混ぜた並びは誤り (§6.4.24) で、fo:flow だけを使う
      const statics = flows.filter((f) => this.name(f) === 'static-content');
      if (statics.length) {
        if (statics.length < flows.length) this.note(msg('fo:flow-source-list に fo:flow と fo:static-content を混ぜることはできないので、fo:static-content を割り当てませんでした', 'fo:flow-source-list cannot mix fo:flow and fo:static-content; the fo:static-content was not assigned'));
        else for (const f of statics) (this.staticRegions ??= new Map()).set(f, targets[0] ?? '');
        out.push({ flows: flows.filter((f) => this.name(f) !== 'static-content'), targets });
      } else out.push({ flows, targets });
    }
    // 見開きのまたがる領域 (axf:spread-region) の名前の fo:flow は、fo:flow-map に書いていなくても、その領域へ流す (アンテナハウスの拡張の動き。
    // 見本 axf-spread-page-1 の 3 つ目の page-sequence: flow-map は本文の流れだけを割り当て、flow-name="spread" の画像は、またがる領域に置かれる)
    for (const e of flowEls) {
      const n = e.getAttribute?.('flow-name') ?? '';
      if (!used.has(e) && this.spreadRegionNames.has(n)) out.push({ flows: [e], targets: [n] });
    }
    return out;
  }
  /** 見開きのページマスター (axf:spread-page-master) のまたがる領域の名前 (すべてのマスターのもの) */
  private spreadRegionNames = new Set<string>();

  // ───────────────────────── スタイル ─────────────────────────

  /** font-size・色・太さなどのテキストスタイルと、子へ渡す Ctx */
  private textStyle(el: XEl, ctx: Ctx, isSeq = false): { style: TextStyle & { writingMode?: WritingMode }; ctx: Ctx } {
    const s: TextStyle & { writingMode?: WritingMode } = {};
    // 右から左の横組み: writing-mode (rl-tb / rl、lr-tb などで解除) と direction
    let rtl = ctx.rtl ?? false;
    const wmAttr = this.attrInh(el, 'writing-mode');
    if (wmAttr === 'rl-tb' || wmAttr === 'rl' || wmAttr === 'rl-bt') rtl = true;
    else if (wmAttr && !wmAttr.startsWith('from-')) rtl = false;
    const dir = this.attr(el, 'direction');
    if (dir === 'rtl' || dir === 'ltr') rtl = dir === 'rtl';
    if (rtl !== (ctx.rtl ?? false)) s.direction = rtl ? 'rtl' : 'ltr';
    // lh の単位の基準 (CSS Values 4 §6.1.1): font-size・line-height に書いた lh は、親の行の高さが基準。この要素の行の高さは、
    // line-height を読んだ後で決める (ほかの性質の lh の基準)。前の兄弟の要素の値を基準にしない
    if (!this.spec) this.lenLh = this.lineHeightOf(ctx);
    let fs = ctx.fontSize;
    const fsAttr = this.attr(el, 'font-size');
    if (fsAttr) {
      // 絶対サイズのキーワード: medium を既定サイズとし、1 段ごとに 1.2 倍 (CSS2 §15.2.4 の推奨)
      const M = this.defaultFontSize;
      const named = { __proto__: null, 'xx-small': M / 1.728, 'x-small': M / 1.44, small: M / 1.2, medium: M, large: M * 1.2, 'x-large': M * 1.44, 'xx-large': M * 1.728 } as unknown as Record<string, number>;
      const v = named[fsAttr] ?? (fsAttr === 'larger' ? ctx.fontSize * 1.2 : fsAttr === 'smaller' ? ctx.fontSize / 1.2 : this.len(fsAttr, ctx.fontSize, ctx.fontSize));
      if (v && v > 0) {
        fs = v;
        s.fontSize = v;
        // 絶対の大きさ (相対の % ・em・ex・lh・larger・smaller でないもの): 詰め込み (overflow="condense") で変えない
        if (!/(%|em|ex|lh)[\t\n\r ]*$/i.test(trimXml(fsAttr)) && fsAttr !== 'larger' && fsAttr !== 'smaller') s.fontSizeFixed = true;
      }
    }
    const ff = this.attr(el, 'font-family');
    const fw = this.attr(el, 'font-weight');
    // 太さ (§7.9.9): inherit と知らない値は親の太さのまま。bolder・lighter は継承した太さから決める (CSS Fonts 4 §2.2.1 の表)
    const inhW = ctx.inh?.fontWeight ?? 400;
    const weightOf = (v: string): number | undefined =>
      v === 'bold' ? 700 : v === 'normal' ? 400 : v === 'bolder' ? (inhW < 350 ? 400 : inhW < 550 ? 700 : 900) : v === 'lighter' ? (inhW < 550 ? 100 : inhW < 750 ? 400 : 700) : /^\d+$/.test(v) ? parseInt(v, 10) : undefined;
    const fwN = fw !== undefined ? weightOf(trimXml(fw)) : undefined;
    if (fwN !== undefined) s.fontWeight = fwN;
    const bold = fwN !== undefined && fwN >= 600;
    let families = ctx.families;
    // 要素の言語 (xml:lang・language。自分に無ければ受け継いだ言語): 書体の組を、言語で選ぶ (mapFont の lang)
    const ownLang = this.attr(el, 'xml:lang') ?? this.attr(el, 'language');
    const elLang = ownLang ?? ctx.lang;
    // 言語の符号は 2 字 (ISO 639-1) と 3 字 (ISO 639-2。§7.10.1 の language は 3 字でもよい) の両方
    const latinLang = (l?: string) => !!l && l !== 'none' && !/^(ja|jpn|zh|zho|chi|ko|kor)\b/i.test(l);
    if (ff) {
      // 引用符の中のカンマ ('A, B' のような名前) では分けない
      const list = splitFontFamily(ff);
      families = list;
      const mapped = this.opts.mapFont?.(list, bold, elLang);
      if (mapped) s.fontFamily = mapped;
    } else if (fw && this.opts.mapFont && (bold || families?.length || latinLang(elLang))) {
      // 太さだけの指定: 祖先の font-family の並びで、その太さの書体を選び直す (MS ゴシックの中の太字は、ゴシックの太字)
      const mapped = this.opts.mapFont(families ?? [], bold, elLang);
      if (mapped) s.fontFamily = mapped;
    } else if (ownLang && this.opts.mapFont && latinLang(ownLang) !== latinLang(ctx.lang)) {
      // font-family を受け継いだ要素でも、言語が欧文と和文で切り替われば、その言語で書体の組を選び直す (HTML の textStyle と同じ。
      // 自分に font-family を書いた要素と、同じ指定を受け継いだ要素とで、結果を同じにする)
      const mapped = this.opts.mapFont(families ?? [], (ctx.inh?.fontWeight ?? 400) >= 600, ownLang, true);
      if (mapped) s.fontFamily = mapped;
    }
    const col = this.color(this.attr(el, 'color'));
    if (col) s.color = col;
    // font-stretch: キーワード (CSS の比率)・百分率・wider / narrower (1 段ずつ)
    const fsr = this.attrInh(el, 'font-stretch');
    if (fsr) {
      // どのモードも CSS の比率 (CSS Fonts 4 §2.3 の表)。互換モードも同じ: アンテナハウスのサンプル FO 集の font-stretch-1 の見本の PDF の
      // 語の幅は、Times New Roman の「World.」が 50・62.5・75・87.5・100・112.5・125・150・200% (wider・narrower も 1 段ずつ同じ比)。
      // 前は互換モードで 1 段ごとに 1.2 倍 (ultra-expanded が 2.07 倍) にしていた。幅を持つ書体 (Arial Narrow) の選び方と拡縮は
      // FontManager.widthMatchAh
      const steps = [0.5, 0.625, 0.75, 0.875, 1, 1.125, 1.25, 1.5, 2];
      const KEYS = ['ultra-condensed', 'extra-condensed', 'condensed', 'semi-condensed', 'normal', 'semi-expanded', 'expanded', 'extra-expanded', 'ultra-expanded'];
      const named: Record<string, number> = Object.assign(Object.create(null), Object.fromEntries(KEYS.map((k, i) => [k, steps[i]])));
      const cur = ctx.inh?.fontStretch ?? 1;
      const at = steps.findIndex((v) => v >= cur - 1e-9);
      const v = named[fsr] ?? (fsr === 'wider' ? steps[Math.min(at + 1, steps.length - 1)] : fsr === 'narrower' ? steps[Math.max(at - 1, 0)] : /%$/.test(fsr) ? parseFloat(fsr) / 100 : undefined);
      if (v !== undefined && v > 0) s.fontStretch = v;
      else this.miss(`font-stretch:${fsr}`);
    }
    const fst = this.attr(el, 'font-style');
    if (fst === 'italic' || fst === 'oblique') s.fontStyle = 'italic';
    // oblique は、可変フォントの slnt の軸では、CSS の oblique の既定の角度 (14deg。CSS Fonts 4 §2.4) にする
    if (fst === 'oblique') s.fontObliqueAngle = 14;
    else if (fst === 'normal') s.fontStyle = 'normal';
    const lh = this.attr(el, 'line-height') ?? this.attr(el, 'line-height.optimum');
    if (lh && lh !== 'normal') {
      // 数値 (比) は比のまま、長さ・百分率は計算済みの長さで継承される (§7.16.4)
      if (/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(lh)) {
        const r = parseFloat(lh);
        if (r > 0) s.lineHeight = r;
      } else if (!this.spec && /(?:\d|\.)[\t\n\r ]*lh\b/i.test(lh)) {
        // lh の単位は、line-height の値には使えない (アンテナハウスの説明 ahf-ext.html の「単位」の lh)。読まずに知らせる
        this.miss(msg(`line-height:${lh.slice(0, 20)} (line-height に lh の単位は使えない)`, `line-height:${lh.slice(0, 20)} (the lh unit cannot be used in line-height)`));
      } else {
        const v = this.len(lh, fs, fs);
        if (v !== undefined && v > 0) s.lineHeightPt = v;
      }
    } else if (lh === 'normal') s.lineHeight = this.defaultLineHeight;
    // line-height.minimum・.maximum (§7.16.4): 行送りは optimum (無ければ normal) を、下限・上限の間に収めた値。
    // 一つの値の line-height の指定があれば、三つとも同じ値なので使わない
    if (this.attr(el, 'line-height') === undefined) {
      const lmin = this.lineHeightComponent(this.attr(el, 'line-height.minimum'), fs);
      const lmax = this.lineHeightComponent(this.attr(el, 'line-height.maximum'), fs);
      if (lmin !== undefined || lmax !== undefined) {
        const opt = s.lineHeightPt ?? (s.lineHeight ?? this.defaultLineHeight) * fs;
        let v = opt;
        if (lmax !== undefined) v = Math.min(v, lmax);
        if (lmin !== undefined) v = Math.max(v, lmin);
        if (v !== opt) {
          delete s.lineHeight;
          s.lineHeightPt = v;
        }
      }
    }
    // ここから後の lh の基準は、この要素の行の高さ (textStyle の終わりに ctx から決める値と同じ)
    if (!this.spec) this.lenLh = s.lineHeightPt ?? (s.lineHeight !== undefined ? s.lineHeight * fs : (ctx.inh?.lineHeightPt ?? (ctx.inh?.lineHeight ?? this.defaultLineHeight) * fs));
    const ta = this.attrInh(el, 'text-align');
    // 仕様モード: left は start、right は end と読む (XSL 1.1 §7.16.9・§7.16.10: “left Interpreted as "text-align='start'".
    // right Interpreted as "text-align='end'".”)。右から左の書字方向でも、left は start (右) に寄る。
    // 互換モード: left / right は物理の向き (左から右の横組み・縦書きでは start / end、右から左では end / start)
    const toEnd = (v: string) => v === 'end' || v === (this.spec || !rtl ? 'right' : 'left');
    // 文字列の値 (§7.16.9 の <string>: 表の列のセルを、その文字列の位置でそろえる) には対応していない。start として組み、報告する
    // (継承した値は、指定した要素で 1 度だけ数える)
    if (ta && /^(['"]).*\1$/.test(ta)) this.miss('text-align:<string>');
    if (ta) s.textAlign = ta === 'center' ? 'center' : ta === 'justify' ? 'justify' : toEnd(ta) ? 'end' : ta === 'inside' || ta === 'outside' ? ta : 'start';
    const tal = this.attrInh(el, 'text-align-last');
    // text-align-last の inside・outside (§7.16.10): 仕様モードでは text-align の inside・outside と同じく、組むページの綴じ側で start か end かを決める
    // (layoutEngine の alignByPage)。互換モードは start にする (従来どおり)
    if (tal && tal !== 'relative')
      s.textAlignLast = tal === 'center' ? 'center' : tal === 'justify' ? 'justify' : toEnd(tal) ? 'end' : this.spec && (tal === 'inside' || tal === 'outside') ? tal : 'start';
    const ti = this.len(this.attr(el, 'text-indent'), fs, this.cbW(ctx));
    if (ti !== undefined) s.textIndent = ti;
    // last-line-end-indent (§7.16.3。継承される。百分率は、いちばん近い祖先のブロックの領域の行の向きの寸法に対する値)
    const lle = this.len(this.attrInh(el, 'last-line-end-indent'), fs, this.cbW(ctx));
    if (lle !== undefined) s.lastLineEndIndent = lle;
    // font-size-adjust (§7.9.6。CSS2 の定義。継承される): 数は、字の大きさに対する x の高さの比 (CSS Fonts 5 §3.4 の ex-height の値と同じ)。none は打ち消す
    const fsa = trimXmlOpt(this.attrInh(el, 'font-size-adjust'));
    if (fsa === 'none') s.fontSizeAdjust = null;
    else if (fsa !== undefined) {
      const v = /^\+?(\d+(?:\.\d*)?|\.\d+)$/.test(fsa) ? parseFloat(fsa) : NaN;
      if (v > 0) s.fontSizeAdjust = { metric: 'ex-height', value: v };
      else this.miss(`font-size-adjust="${fsa.slice(0, 20)}"`);
    }
    // text-shadow (§7.17.5。CSS2 の定義): 色・ずらし (横・縦)・ぼかしの並び。色を書かない影は、その要素の color
    const tsh = trimXmlOpt(this.attrInh(el, 'text-shadow'));
    if (tsh === 'none') s.textShadow = [];
    else if (tsh !== undefined) {
      const shadows = this.textShadows(tsh, s.color ?? ctx.color ?? '#000000', fs);
      if (shadows) s.textShadow = shadows;
      else this.miss(`text-shadow="${tsh.slice(0, 30)}"`);
    }
    // text-altitude・text-depth (§7.29.4・§7.29.5。継承しない。百分率は字の大きさに対する値): 行の高さを決める字の上下を、書体の値に代える
    for (const [k, f] of [['text-altitude', 'textAltitude'], ['text-depth', 'textDepth']] as const) {
      const v = trimXmlOpt(this.attrInh(el, k));
      if (v === undefined || v === 'use-font-metrics') continue;
      const n = this.len(v, fs, fs);
      if (n !== undefined && n >= 0) s[f] = n;
      else this.miss(`${k}="${v.slice(0, 20)}"`);
    }
    // score-spaces (§7.30.15。継承される): false は、空白の字に text-decoration の線を引かない
    const ssp = trimXmlOpt(this.attrInh(el, 'score-spaces'));
    if (ssp === 'true' || ssp === 'false') s.scoreSpaces = ssp === 'true';
    else if (ssp !== undefined) this.miss(`score-spaces="${ssp.slice(0, 20)}"`);
    // font-selection-strategy (§7.9.3。継承される): auto は処理系が選び、character-by-character は字ごとに書体を選ぶ。Kumiori はいつも字ごとに
    // (その字を持つ書体を) 選ぶので、どちらも同じ組み方になる。値だけを確かめる
    const fss = trimXmlOpt(this.attrInh(el, 'font-selection-strategy'));
    if (fss !== undefined && fss !== 'auto' && fss !== 'character-by-character') this.miss(`font-selection-strategy="${fss.slice(0, 30)}"`);
    // intrusion-displace (§7.19.3。継承される): 回り込みが食い込んだときの、行とブロックのずらし方
    const idp = trimXmlOpt(this.attrInh(el, 'intrusion-displace'));
    if (idp === 'auto' || idp === 'none' || idp === 'line' || idp === 'indent' || idp === 'block') s.intrusionDisplace = idp;
    else if (idp !== undefined) this.miss(`intrusion-displace="${idp.slice(0, 20)}"`);
    const lsAttr = this.attr(el, 'letter-spacing') ?? this.attr(el, 'letter-spacing.optimum');
    const ls = this.len(lsAttr, fs);
    if (ls !== undefined) {
      s.letterSpacing = ls;
      s.fixedLetterSpacing = true; // 字間が値で決まっているときは、両端揃えでも字間を伸縮しない (maximum が optimum より大きければ、その差まで広げる)
      const mx = this.len(this.attr(el, 'letter-spacing.maximum'), fs);
      s.letterSpacingStretch = mx !== undefined && mx > ls ? mx - ls : 0;
      // .minimum (§7.17.2): 両端揃えの行で、字間をここまで詰めてよい (inlineLayout の squeezeParts)
      const mn = this.len(this.attr(el, 'letter-spacing.minimum'), fs);
      s.letterSpacingShrink = mn !== undefined && mn < ls ? ls - mn : 0;
    } else if (lsAttr === 'normal') {
      s.fixedLetterSpacing = false;
      s.letterSpacing = 0;
      s.letterSpacingStretch = 0;
      s.letterSpacingShrink = 0;
    }
    const wi = parseInt(this.attr(el, 'widows') ?? '', 10);
    const or = parseInt(this.attr(el, 'orphans') ?? '', 10);
    if (Number.isFinite(wi)) s.widows = wi;
    if (Number.isFinite(or)) s.orphans = or;
    // 欧文の合字 (アンテナハウスの拡張 axf:ligature-mode: none・latin・all)
    const lig = this.attr(el, 'axf:ligature-mode');
    if (lig) s.latinLigatures = lig === 'latin' || lig === 'all';
    const tas = this.attr(el, 'axf:text-autospace');
    if (tas) s.textAutospace = tas !== 'none';
    // 和欧間のアキの幅 (アンテナハウスの拡張 axf:text-autospace-width)。字の大きさに対する比で持つ
    const tasw = this.attr(el, 'axf:text-autospace-width');
    if (tasw) {
      const fs = s.fontSize ?? ctx.fontSize;
      const v = this.len(tasw, fs);
      if (v !== undefined && v >= 0 && fs > 0) s.textAutospaceWidth = v / fs;
    }
    // axf:line-break: strict は小書き仮名・長音記号も行頭禁則にする。normal は行頭に置いてよい
    const lb = this.attr(el, 'axf:line-break');
    if (lb === 'strict' || lb === 'normal') s.looseLineStart = lb === 'normal';
    // 利用者が足す・外す禁則の文字 (アンテナハウスの拡張。製品の公開の説明 ahf-ext.html の axf:append-non-starter-characters・
    // axf:append-non-end-of-line-characters・axf:except-non-starter-characters・axf:except-non-end-of-line-characters。継承される。
    // 値は字の並びで、空白は無視する)。接頭辞の付いた拡張なので、どのモードでも読む
    const kinsoku = kinsokuOf((k) => this.attrInh(el, k), 'axf:');
    if (kinsoku) s.kinsoku = kinsoku;
    // axf:punctuation-spacing: 約物を詰めたときの間隔 (<length>。% は字の大きさに対して)。字の大きさに対する比で持つ
    const psp = this.attr(el, 'axf:punctuation-spacing');
    if (psp) {
      const fs = s.fontSize ?? ctx.fontSize;
      const v = /%$/.test(trimXml(psp)) ? (parseFloat(psp) / 100) * fs : this.len(psp, fs);
      if (v !== undefined && v >= 0 && fs > 0) s.punctuationSpacing = v / fs;
    }
    const pt = this.attrInh(el, 'axf:punctuation-trim');
    if (pt) Object.assign(s, this.punctuationTrim(pt));
    // axf:text-justify-trim (アンテナハウスの拡張。どのモードでも読む。継承する): 追込みで詰めてよいアキ (textJustifyTrim.ts)
    const jtv = this.attrInh(el, 'axf:text-justify-trim');
    if (jtv) {
      const jt = parseTextJustifyTrim(jtv);
      if (jt.invalid) this.miss(`axf:text-justify-trim:${jtv}`);
      else {
        for (const u of jt.unsupported) this.miss(`axf:text-justify-trim:${u}`);
        if (jt.trim) s.textJustifyTrim = jt.trim;
      }
    }
    // axf:avoid-widow-words・axf:avoid-widow-words-cjk-punctuation (アンテナハウスの拡張。名前空間の付いた拡張なので、どのモードでも読む。継承する):
    // 段落の最後の行に 1 語 (和文は 1 文字) だけを残さない。値は true・false・長さ・パーセント値 (最後の行に残す中身の長さ。パーセント値は行の長さに対して)。
    // 約物の扱い: true は閉じ括弧・句読点 (UAX #14 の CL・CP と ’ ”) を字に数えない。true・false 以外の文字列は、その字も数えない。auto は false と同じ
    // (アンテナハウスの公開の見本 axf-avoid-widow-words-1・axf-avoid-widow-words-cjk-punctuation-1 の説明と組んだ結果に合わせる)
    const aw = this.attr(el, 'axf:avoid-widow-words');
    if (aw !== undefined) {
      const v = trimXml(aw);
      const fs = s.fontSize ?? ctx.fontSize;
      if (v === 'false') s.avoidWidowWords = false;
      else if (v === 'true') s.avoidWidowWords = {};
      else if (/^\d+(\.\d+)?%$/.test(v)) s.avoidWidowWords = { minRatio: parseFloat(v) / 100 };
      else {
        const n = this.len(v, fs);
        if (n !== undefined && n >= 0) s.avoidWidowWords = { minLength: n };
        else this.miss(`axf:avoid-widow-words:${v}`);
      }
    }
    const awp = this.attr(el, 'axf:avoid-widow-words-cjk-punctuation');
    if (awp !== undefined) {
      const v = trimXml(awp);
      s.avoidWidowPunctuation = v === 'false' || v === 'auto' ? false : v === 'true' ? {} : { extra: v };
    }
    // line-stacking-strategy (§7.16.6): line-height は行の高さを line-height そのものに。font-height・max-height は従来どおり
    // 分綴 (hyphenate) と言語 (xml:lang・language。分綴の規則を選ぶ)
    const hy = this.attr(el, 'hyphenate');
    if (hy === 'true' || hy === 'false') s.hyphenate = hy === 'true';
    const lang = this.attr(el, 'xml:lang') ?? this.attr(el, 'language');
    if (lang && lang !== 'none') s.language = lang;
    // country (§7.10.1: 言語と組で、分綴などの規則を選ぶ): 地域の付いていない言語に足して、言語の名前にする (language="en" country="GB" → en-GB。
    // 英語の分綴は GB だけ英国式)。xml:lang="en-GB" のように地域まで書いた言語は、そのまま。script (§7.10.3) は、規則の選び分けには使わない。
    // country は ISO 3166 の符号で、3 字 (GBR)・3 桁の数字 (826) でもよいので、言語のタグの地域の 2 字に直す (3 字のまま足すと、拡張の言語と読まれる)
    const countryAttr = this.attrInh(el, 'country');
    const country = countryAttr === undefined ? ctx.country : countryToRegion(countryAttr);
    const langBase = (lang && lang !== 'none' ? lang : undefined) ?? ctx.langBase ?? ctx.lang;
    if (countryAttr !== undefined || (country && lang && lang !== 'none')) {
      if (langBase && !langBase.includes('-')) s.language = country ? `${langBase}-${country}` : langBase;
    }
    // 分綴の特性 (§7.10.5〜§7.10.7・§7.16.1・§7.16.2)。CSS の hyphenate-character・hyphenate-limit-* と同じ受け皿 (hyphenLimits) に写す
    const hyph = this.hyphenLimits(el, ctx.hyph, fs);
    if (hyph) s.hyphenLimits = hyph;
    const lss = this.attr(el, 'line-stacking-strategy');
    if (lss === 'line-height' || lss === 'max-height' || lss === 'font-height') s.lineStackingStrategy = lss;
    // 仕様モード: 行の高さを §4.5 の規則で決める
    if (isSeq && this.spec) s.xslLineStacking = true;
    // 仕様モード: letter-spacing は §7.17.2 の規則 (Alphabetic の字の前後に半分ずつ、行頭・行末では捨てる)。
    // 互換モードは、句読点などを含むすべての字の後ろに空ける
    if (isSeq && this.spec) s.xslLetterSpacing = true;
    // 行の高さを超える画像などの行にも、半行間を上下に空ける (§4.5)
    if (isSeq) s.boxLineHalfLeading = true;
    // アンテナハウス互換: 行に収まらない中身も、text-align の center・end でそろえる (はみ出した分を始めの側へ出す)。仕様モードは、
    // CSS Text 3 §6.1 と同じく、収まらない中身を行の始めにそろえる (XSL 1.1 §7.16.9 には、収まらないときの決まりが無い)
    if (isSeq && !this.spec) s.alignOverflow = true;
    // 互換モード: ブロックの字より大きい字のある行は、§4.5 の max-height の規則 (ブロックの半行間を上下に足す) で行の高さを決める
    if (isSeq && !this.spec) s.blockLeadingMaxHeight = true;
    const lhsa = this.attr(el, 'line-height-shift-adjustment');
    if (lhsa === 'consider-shifts' || lhsa === 'disregard-shifts') s.lineHeightShiftAdjustment = lhsa;
    // line-height.conditionality: line-height を数・長さで指定すると retain (XSL §7.16.4)。conditionality だけの指定は、受け継いだ line-height の conditionality を変える
    const lhc = this.attr(el, 'line-height.conditionality');
    if (lhc === 'discard' || lhc === 'retain') s.lineHeightDiscard = lhc === 'discard';
    else if (this.attr(el, 'line-height') !== undefined) s.lineHeightDiscard = false;
    // line-height.precedence: line-height を数・長さで指定すると force (§7.16.4)
    const lhp = this.attr(el, 'line-height.precedence');
    if (lhp === 'force') s.lineHeightPrecedence = 'force';
    else if (lhp !== undefined && /^-?\d+$/.test(trimXml(lhp))) s.lineHeightPrecedence = parseInt(lhp, 10);
    else if (this.attr(el, 'line-height') !== undefined) s.lineHeightPrecedence = 'force';
    const ro = this.attr(el, 'axf:ruby-overhang');
    if (ro) s.rubyOverhang = ro !== 'none';
    const km = this.attr(el, 'axf:kerning-mode') ?? this.attr(el, 'font-kerning');
    if (km) s.kerning = km !== 'none';
    const ln = this.lineNumbering(el, fs);
    if (ln) s.lineNumber = ln;
    // relative-align (継承される。§7.14.6)。セルとリストの項目で使う
    const raV = this.attr(el, 'relative-align');
    const relAlign = raV === 'before' || raV === 'baseline' ? raV : undefined;
    // 改訂バー (axf:revision-bar-*)。初期値: style は none (引かない)、color は color プロパティの値、
    // width は medium、offset は 0pt、position は start。どれも継承されるので、この要素の指定に祖先の指定を重ねて決める。
    // style (<border-style>) が none・hidden (CSS 2.1 §8.5.3: hidden は表の罫線の解決のほかは none と同じ) 以外のときだけ引く。
    // この要素に指定が無ければ、親のブロックの改訂バーを組版が引き継ぐ
    const rbOwn: NonNullable<Ctx['revBar']> = {};
    for (const k of ['style', 'color', 'width', 'offset', 'position'] as const) {
      const v = this.attrInh(el, `axf:revision-bar-${k}`);
      if (v !== undefined) rbOwn[k] = v;
    }
    const rbAll = Object.keys(rbOwn).length ? { ...ctx.revBar, ...rbOwn } : undefined;
    const rbStyle = rbAll?.style;
    if (rbAll && rbStyle && rbStyle !== 'none' && rbStyle !== 'hidden') {
      const rb: RevisionBar = { color: this.color(rbAll.color) ?? s.color ?? ctx.color ?? '#000000' };
      if (rbStyle !== 'solid') rb.style = rbStyle as RevisionBar['style'];
      const w = rbAll.width;
      const kw = this.borderKeywords;
      const wv = w === 'thin' || w === 'medium' || w === 'thick' ? kw[w] : this.len(w, fs);
      if (wv) rb.width = wv;
      const off = this.len(rbAll.offset, fs);
      if (off !== undefined) rb.offset = off;
      const pos = rbAll.position;
      if (pos === 'start' || pos === 'end' || pos === 'both' || pos === 'alternate') rb.position = pos;
      // 太さの既定: 互換モードは 3pt。線種が溝・山なら、見えるだけの太さにする
      if (!rb.width && (!this.spec || rb.style === 'groove' || rb.style === 'ridge' || rb.style === 'double')) rb.width = 3;
      s.revisionBar = rb;
    }
    // 変更バー (fo:change-bar-begin〜fo:change-bar-end。§6.13.2): この要素の始まりで効いているものを付ける。効いているものが無ければ、
    // 親から引き継いだ分を消す (前の兄弟・祖先の中で終わったもの)
    if (this.barsAt) s.changeBars = this.barsAt.get(el) ?? NO_BARS;
    const hp = this.attr(el, 'axf:hanging-punctuation');
    if (hp) s.hangingPunctuation = hp !== 'none' && hp !== 'false';
    const wmv = this.attrInh(el, 'writing-mode');
    let wm = ctx.wm;
    if (wmv) {
      const w = this.wmOf(wmv);
      if (w && w !== ctx.wm) {
        s.writingMode = w;
        wm = w;
      }
    }
    // 未対応の見た目の属性は数えて報告する
    // text-decoration (§7.17.4): underline / overline / line-through と、打ち消しの no-* (none はすべて打ち消す)
    const td = this.attr(el, 'text-decoration');
    if (td) {
      const d: NonNullable<TextStyle['textDecoration']> = {};
      for (const t of td.split(/[\t\n\r ]+/)) {
        if (t === 'underline') d.underline = true;
        else if (t === 'overline') d.overline = true;
        else if (t === 'line-through') d.lineThrough = true;
        else if (t === 'no-underline') d.underline = false;
        else if (t === 'no-overline') d.overline = false;
        else if (t === 'no-line-through') d.lineThrough = false;
        else if (t === 'none') Object.assign(d, { underline: false, overline: false, lineThrough: false });
        else if (t !== 'blink' && t !== 'no-blink' && t !== 'inherit') this.miss(`text-decoration:${t}`);
      }
      this.decorationLineStyle(el, d, fs, ctx);
      if (Object.keys(d).length) s.textDecoration = d;
    } else for (const k of ['axf:text-line-color', 'axf:text-line-style', 'axf:text-line-width']) if (this.attr(el, k) !== undefined) this.miss(msg(`${k} (text-decoration の無い要素)`, `${k} (element without text-decoration)`));
    // text-transform: 大文字・小文字の変換 (継承される)
    let textTransform = ctx.textTransform;
    const ttAttr = this.attrInh(el, 'text-transform');
    if (ttAttr === 'capitalize' || ttAttr === 'uppercase' || ttAttr === 'lowercase') textTransform = ttAttr;
    else if (ttAttr === 'none') textTransform = undefined;
    else if (ttAttr) this.miss(`text-transform:${ttAttr}`);
    // font-variant (§7.9.8): small-caps は、字の並びに small caps の印を付けて運ぶ (children。字形を使うか、縮めた大文字で代えるかは組むときに
    // 書体を見て決める: 本物の small caps の書体が無ければ、処理系が似せて作る)。継承される
    let smallCaps = ctx.smallCaps;
    const fv = this.attrInh(el, 'font-variant');
    if (fv === 'small-caps') smallCaps = true;
    else if (fv === 'normal') smallCaps = false;
    else if (fv) this.miss(`font-variant:${fv.slice(0, 20)}`);
    // word-spacing (§7.17.8): <length> は、語の間の空白の既定の幅に足す量 (§7.17.8)。
    // <space> (.minimum・.optimum・.maximum) は optimum を足し、.minimum・.maximum は、両端揃えで縮める・広げる限り (仕様モード。
    // 下の wordSpaceShrinkLimit・wordSpaceStretchLimit)。normal は足さない。継承される
    let wordSpacing = ctx.wordSpacing;
    const wsp = this.attrInh(el, 'word-spacing') ?? this.attrInh(el, 'word-spacing.optimum');
    if (wsp !== undefined) {
      const v = wsp === 'normal' ? 0 : this.len(wsp, fs);
      if (v === undefined) this.miss(`word-spacing:${wsp.slice(0, 20)}`);
      else if (v !== (ctx.wordSpacing ?? 0)) {
        s.wordSpacing = v;
        wordSpacing = v;
      }
    }
    this.readWordSpacingRange(el, s, wordSpacing ?? 0, fs);
    // glyph-orientation-vertical (§7.29.3): 縦書きの字の向き。auto は全角の字を立てて、ほかの字を 90 度倒す (組版の mixed)。
    // 0deg はすべての字を立てる (upright)、90deg はすべての字を時計回りに 90 度倒す (sideways)。180deg は立てた字を、270deg は倒した字を、
    // さらに 180 度回す (TextStyle.glyphFlip)。継承される
    let textOrientation = ctx.textOrientation;
    const gov = this.attrInh(el, 'glyph-orientation-vertical');
    if (gov !== undefined) {
      const deg = gov === 'auto' ? undefined : this.angle90(gov);
      const to = gov === 'auto' ? ('mixed' as const) : deg === 0 || deg === 180 ? ('upright' as const) : deg === 90 || deg === 270 ? ('sideways' as const) : undefined;
      if (to) s.glyphFlip = deg === 180 || deg === 270;
      if (!to) this.miss(`glyph-orientation-vertical:${gov.slice(0, 20)}`);
      else if (to !== (ctx.textOrientation ?? 'mixed')) {
        s.textOrientation = to;
        textOrientation = to;
      }
    }
    // axf:text-orientation (アンテナハウスの拡張。製品の説明: CSS Writing Modes の text-orientation と同じ値で、継承される。どのモードでも読む):
    // mixed・upright・sideways (sideways-rl も同じ)。none・auto は mixed とみなす (製品の説明: auto は mixed、none は mixed に近い旧版の動き)。
    // glyph-orientation-vertical と両方あれば、こちらを使う
    const ato = trimXmlOpt(this.attrInh(el, 'axf:text-orientation'))?.toLowerCase();
    if (ato !== undefined) {
      const to = ato === 'upright' ? ('upright' as const) : ato === 'sideways' || ato === 'sideways-rl' ? ('sideways' as const) : /^(mixed|none|auto)$/.test(ato) ? ('mixed' as const) : undefined;
      if (!to) this.miss(`axf:text-orientation="${ato.slice(0, 20)}"`);
      else {
        if (to !== (ctx.textOrientation ?? 'mixed')) s.textOrientation = to;
        else delete s.textOrientation;
        textOrientation = to === 'mixed' && !ctx.textOrientation ? undefined : to;
      }
    }
    // 縁取り (アンテナハウスの拡張 axf:text-stroke・-width・-color。製品の公開の説明: 一括の名前は <length> <color>? | <color>、初期値は 0pt・
    // transparent。どれも継承される。どのモードでも読む)。個別の名前が一括の名前に勝つ。幅が 0 以下か、色が透明なら線なし (null)
    const tsShort = trimXmlOpt(this.attrInh(el, 'axf:text-stroke'));
    const tsW = trimXmlOpt(this.attrInh(el, 'axf:text-stroke-width'));
    const tsC = trimXmlOpt(this.attrInh(el, 'axf:text-stroke-color'));
    if (tsShort !== undefined || tsW !== undefined || tsC !== undefined) {
      const prev = this.strokeOf.get(this.parents.get(el) ?? el);
      let w = prev?.width ?? 0;
      let c = prev?.color;
      if (tsShort !== undefined) {
        const parts = tsShort.split(/[\t\n\r ]+(?![^(]*\))/);
        const l = this.len(parts[0], fs);
        if (l !== undefined) {
          w = l;
          c = parts[1] !== undefined ? this.color(parts.slice(1).join(' ')) : undefined;
        } else c = this.color(tsShort);
        if (l === undefined && c === undefined) this.miss(`axf:text-stroke="${tsShort.slice(0, 30)}"`);
      }
      if (tsW !== undefined) {
        const l = this.len(tsW, fs);
        if (l !== undefined) w = l;
        else this.miss(`axf:text-stroke-width="${tsW.slice(0, 20)}"`);
      }
      if (tsC !== undefined) {
        c = this.color(tsC);
        if (c === undefined && tsC !== 'transparent') this.miss(`axf:text-stroke-color="${tsC.slice(0, 20)}"`);
      }
      const v = w > 0 && c && c !== 'transparent' ? { width: w, color: c } : null;
      this.strokeOf.set(el, { width: w, color: c });
      s.textStroke = v;
    } else {
      const p = this.parents.get(el);
      const inh = p ? this.strokeOf.get(p) : undefined;
      if (inh) this.strokeOf.set(el, inh);
    }
    // glyph-orientation-horizontal (§7.29.2): 横書きの字の向き。角度は 0・90・180・270 度の近いほうに丸め、字ごとに時計回りに回す。継承される
    const goh = this.attrInh(el, 'glyph-orientation-horizontal');
    if (goh !== undefined) {
      const deg = this.angle90(goh);
      if (deg === undefined) this.miss(`glyph-orientation-horizontal:${goh.slice(0, 20)}`);
      else s.glyphOrientationHorizontal = deg;
    }
    // 空白・改行: white-space (略記) → 個別のプロパティの順に上書き
    const ws: WhiteSpace = { ...ctx.ws };
    const wsShort = this.attr(el, 'white-space');
    if (wsShort === 'pre') Object.assign(ws, { linefeed: 'preserve', treatment: 'preserve', collapse: false });
    else if (wsShort === 'normal' || wsShort === 'nowrap') Object.assign(ws, WS_INITIAL);
    const lf = this.attr(el, 'linefeed-treatment');
    if (lf === 'ignore' || lf === 'preserve' || lf === 'treat-as-space' || lf === 'treat-as-zero-width-space') ws.linefeed = lf;
    const wst = this.attr(el, 'white-space-treatment');
    if (wst === 'ignore' || wst === 'preserve' || wst === 'ignore-if-before-linefeed' || wst === 'ignore-if-after-linefeed' || wst === 'ignore-if-surrounding-linefeed') ws.treatment = wst;
    // 行末の空白: preserve・ignore-if-after-linefeed では消さない (§7.16.8)
    if (wst || wsShort) s.keepLineEndSpace = ws.treatment === 'preserve' || ws.treatment === 'ignore-if-after-linefeed';
    const wsc = this.attr(el, 'white-space-collapse');
    if (wsc === 'true' || wsc === 'false') ws.collapse = wsc === 'true';
    // 空白を詰めない (white-space-collapse="false"・white-space="pre") 字の並びは、行の調整で空白を詰めず、行頭の空白 (字下げ) と語を離さない
    if (wsc || wsShort) s.collapseSpaces = ws.collapse !== false;
    // wrap-option (§7.16.13): no-wrap は、強制改行のほかは行を折り返さない
    const wrap = this.attr(el, 'wrap-option') ?? (wsShort === 'pre' || wsShort === 'nowrap' ? 'no-wrap' : wsShort === 'normal' ? 'wrap' : undefined);
    if (wrap === 'no-wrap') s.noWrap = true;
    else if (wrap === 'wrap') s.noWrap = false;
    // keep-together.within-line="always" のブロックは、行を折り返さない
    if (this.attr(el, 'keep-together.within-line') && this.keepOf(el, 'keep-together', ['line']) && this.name(el) !== 'inline') s.noWrap = true;
    // visibility (§7.30.17): 見えない要素は、字の色を transparent にして運ぶ (字・リーダー・画像を描かない。HTML の visibility と同じ受け皿)。
    // 見えない親の中の visible の要素は、見えるときの色に戻す。子へ渡す color (ctx.color) は、見えるときの色のまま
    const shownColor = s.color ?? ctx.color;
    const hidden = this.hiddenOf(el, ctx.hidden);
    if (hidden) s.color = 'transparent';
    else if (ctx.hidden) s.color = shownColor ?? '#000000';
    const inh = { ...ctx.inh };
    for (const k of ['fontFamily', 'fontWeight', 'fontStyle', 'color', 'textAlign', 'lineHeight', 'lineHeightPt', 'fontStretch'] as const) if (s[k] !== undefined) (inh as Record<string, unknown>)[k] = s[k];
    if (s.lineHeight !== undefined && s.lineHeightPt === undefined) delete inh.lineHeightPt;
    // 書字方向の裏返し (bt-lr・lr-bt など): 自分の writing-mode があれば決め直し、無ければ親のまま
    const ownWm = this.attr(el, 'writing-mode');
    const flip = ownWm && !ownWm.startsWith('from-') ? flipOf(ownWm) : ctx.flip;
    const out: { style: TextStyle & { writingMode?: WritingMode }; ctx: Ctx } = { style: s, ctx: { ...ctx, flip, fontSize: fs, wm, ws, inh, rtl, families, lang: s.language ?? ctx.lang, ...(langBase !== ctx.langBase ? { langBase } : {}), ...(country !== ctx.country ? { country } : {}), ...(hyph ? { hyph } : {}), color: shownColor, textTransform, ...(hidden !== !!ctx.hidden ? { hidden } : {}), ...(smallCaps !== ctx.smallCaps ? { smallCaps } : {}), ...(wordSpacing !== ctx.wordSpacing ? { wordSpacing } : {}), ...(textOrientation !== ctx.textOrientation ? { textOrientation } : {}), ...(rbAll ? { revBar: rbAll } : {}), ...(relAlign ? { relAlign } : {}) } };
    // 詰め込みの性質 (アンテナハウスの拡張の axf:overflow-condense・-limit-*。継承される。どのモードでも読む)
    const condense = this.condenseInherited(el, ctx.condense, fs);
    if (condense !== ctx.condense) out.ctx.condense = condense;
    // 圏点と自動の縦中横 (アンテナハウスの拡張 axf:text-emphasis-*・axf:text-combine-horizontal。継承される。どのモードでも読む)
    const emphasis = this.emphasisInherited(el, ctx, wm, fs);
    if (emphasis !== ctx.emphasis) out.ctx.emphasis = emphasis;
    const tcy = this.tcyInherited(el, ctx.tcy);
    if (tcy !== ctx.tcy) out.ctx.tcy = tcy;
    // axf:overflow-condense="none" を書いた要素 (行内の要素にも書ける。受け継がない): その要素とその中身を、外の容器の詰め込みから除く
    // (アンテナハウスの説明 ahf-ext.html の axf:overflow-condense の none。layoutEngine の scaleFonts・scaleLineHeights が飛ばす)
    if (condense?.methods === 'none' && this.attrInh(el, 'axf:overflow-condense') !== undefined) s.condenseNone = true;
    // lh の単位の基準 (この要素の行の高さ)。lh は XSL 1.1 §5.9.13 に無い単位 (CSS Values 4 §6.1.1。アンテナハウスが読む) なので、
    // 互換モードだけ (len が使う。children を抜けると親の値に戻る)
    this.lenLh = this.spec ? undefined : this.lineHeightOf(out.ctx);
    return out;
  }

  /**
   * text-shadow の値 (XSL 1.1 §7.17.5 が引く CSS2 §16.3.1) → 影の並び。影は、色と、横・縦のずらしと、ぼかし (省けば 0) の組を、カンマで並べたもの。
   * 読めない値があれば undefined
   */
  private textShadows(v: string, current: string, fs: number): BoxShadow[] | undefined {
    const out: BoxShadow[] = [];
    let depth = 0;
    let cur = '';
    const parts: string[] = [];
    for (const ch of v) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) (parts.push(cur), (cur = ''));
      else cur += ch;
    }
    parts.push(cur);
    for (const p of parts) {
      const toks = trimXml(p).match(/[a-z-]+\([^)]*\)|[^\t\n\r ]+/gi) ?? [];
      const lens: number[] = [];
      let color: string | undefined;
      for (const t of toks) {
        const n = this.len(t, fs);
        if (n !== undefined && !/^[a-z]/i.test(t)) lens.push(n);
        else if (color === undefined) {
          color = this.color(t);
          if (color === undefined) return undefined;
        } else return undefined;
      }
      if (lens.length < 2 || lens.length > 3) return undefined;
      const clamp = (x: number) => Math.max(-10000, Math.min(10000, x));
      out.push({ dx: clamp(lens[0]), dy: clamp(lens[1]), color: color ?? current, ...(lens[2] ? { blur: Math.min(Math.max(lens[2], 0), 10000) } : {}) });
    }
    return out;
  }

  /**
   * 表の罫線の優先順位 (border-before-precedence・border-after-precedence・border-start-precedence・border-end-precedence。XSL 1.1 §7.28.1・§7.28.2・
   * §7.28.4・§7.28.6。継承しない)。force はどの整数よりも高い (Number.MAX_SAFE_INTEGER)。書いた辺だけを、物理の辺で返す
   */
  private borderPrecedence(el: XEl, wm: WritingMode, rtl?: boolean): BorderPrecedence | undefined {
    let out: BorderPrecedence | undefined;
    for (const rel of ['before', 'after', 'start', 'end'] as const) {
      const v = trimXmlOpt(this.attrInh(el, `border-${rel}-precedence`));
      if (v === undefined) continue;
      const n = v === 'force' ? Number.MAX_SAFE_INTEGER : /^[+-]?\d+$/.test(v) ? Math.max(-Number.MAX_SAFE_INTEGER + 1, Math.min(Number.MAX_SAFE_INTEGER - 1, parseInt(v, 10))) : undefined;
      if (n === undefined) this.miss(`border-${rel}-precedence="${v.slice(0, 20)}"`);
      else (out ??= {})[this.phys(rel, wm, rtl)] = n;
    }
    return out;
  }

  phys(rel: 'before' | 'after' | 'start' | 'end', wm: WritingMode, rtl = false): 'top' | 'right' | 'bottom' | 'left' {
    if (wm === 'horizontal-tb') return rel === 'before' ? 'top' : rel === 'after' ? 'bottom' : (rel === 'start') !== rtl ? 'left' : 'right';
    if (wm === 'vertical-lr') return rel === 'before' ? 'left' : rel === 'after' ? 'right' : rel === 'start' ? 'top' : 'bottom';
    return rel === 'before' ? 'right' : rel === 'after' ? 'left' : rel === 'start' ? 'top' : 'bottom';
  }

  /** 1〜4 値の属性を [top, right, bottom, left] に展開 */
  box4(el: XEl, k: string): string[] | undefined {
    const v = this.attr(el, k);
    if (!v) return undefined;
    // 括弧の中の空白 (rgb(0, 0, 0) など) では分けない
    const p = splitTopLevel(v, ' ');
    if (p.length === 1) return [p[0], p[0], p[0], p[0]];
    if (p.length === 2) return [p[0], p[1], p[0], p[1]];
    if (p.length === 3) return [p[0], p[1], p[2], p[1]];
    return p.slice(0, 4);
  }

  private padding(el: XEl, ctx: Ctx): EdgesInput | undefined {
    const out: Record<string, number> = {};
    const all = this.box4(el, 'padding');
    const sides = ['top', 'right', 'bottom', 'left'] as const;
    sides.forEach((s, i) => {
      if (all) out[s] = this.len(all[i], ctx.fontSize, this.cbW(ctx)) ?? 0;
    });
    for (const rel of ['before', 'after', 'start', 'end'] as const) {
      const p = this.phys(rel, ctx.wm, ctx.rtl);
      // 絶対 (padding-top) と相対 (padding-before) を両方書いたら、絶対が勝つ (§5.3.1)
      const v = this.len(this.attr(el, `padding-${p}`) ?? this.attr(el, `padding-${rel}`), ctx.fontSize, this.cbW(ctx));
      if (v !== undefined) out[p] = v;
    }
    return Object.keys(out).length ? out : undefined;
  }

  /**
   * 罫線の線種の値 (XSL 1.1 §7.8.20 の <border-style> = CSS2 §8.5.3: none・hidden・dotted・dashed・solid・double・groove・ridge・inset・outset)。
   * アンテナハウスの拡張の線種 (dot-dash・dot-dot-dash・wave) は、標準の属性に足された値なので、互換モードのときだけ読む
   * (axf: の付いた属性 (axf:diagonal-border-style など) に書いたものは、どちらのモードでも読む: ah = true)。
   * 読めない値は、書かなかったものとして扱い (undefined)、報告する。inherit は、書かなかったものとして扱う (報告しない)
   */
  private borderStyleValue(v: string | undefined, attr: string, ah = !this.spec): string | undefined {
    if (v === undefined) return undefined;
    const t = trimXml(v);
    if (CSS2_BORDER_STYLE.test(t) || (ah && AH_BORDER_STYLE.test(t))) return t;
    if (t && t !== 'inherit') this.miss(AH_BORDER_STYLE.test(t) ? msg(`${attr}="${t}" (--compat antenna のときだけ解釈する値)`, `${attr}="${t}" (a value read only with --compat antenna)`) : `${attr}="${t.slice(0, 20)}"`);
    return undefined;
  }

  /**
   * 罫線の一括指定 (「1pt solid red」など) を、線種・太さ・色に振り分ける。attr は属性の名前 (報告に使う)。
   * アンテナハウスの拡張の線種 (ah が偽なら読まない。borderStyleValue) を含む値は、仕様モードでは無効の値なので、一括指定ごと
   * 書かなかったものとして扱い、報告する (CSS2 §4.2: 値が不正な宣言は無視する)
   */
  private borderShorthand(s: string | undefined, fs: number, lh?: number, attr = 'border', ah = !this.spec): { style?: string; width?: number; color?: string } {
    const o: { style?: string; width?: number; color?: string } = {};
    for (const t of splitTopLevel(s ?? '', ' ')) {
      if (CSS2_BORDER_STYLE.test(t)) o.style = t;
      else if (AH_BORDER_STYLE.test(t)) {
        if (ah) o.style = t;
        else {
          this.miss(msg(`${attr}="… ${t} …" (--compat antenna のときだけ解釈する値)`, `${attr}="… ${t} …" (a value read only with --compat antenna)`));
          return {};
        }
      } else if (t === 'thin' || t === 'medium' || t === 'thick') o.width = this.borderKeywords[t];
      else if (this.len(t, fs, undefined, lh) !== undefined) o.width = this.len(t, fs, undefined, lh);
      else o.color = t;
    }
    return o;
  }

  border(el: XEl, ctx: Ctx): Partial<Record<'top' | 'right' | 'bottom' | 'left', BorderSide>> | undefined {
    const sides = ['top', 'right', 'bottom', 'left'] as const;
    // (同じ値を 4 辺に配っても、読めない値の報告は 1 回)
    const gSeen = new Map<string, string | undefined>();
    const gStyle = this.box4(el, 'border-style')?.map((v) => (gSeen.has(v) ? gSeen.get(v) : (gSeen.set(v, this.borderStyleValue(v, 'border-style')), gSeen.get(v))));
    const gWidth = this.box4(el, 'border-width');
    const gColor = this.box4(el, 'border-color');
    const shorthand = (k: string) => this.borderShorthand(this.attr(el, k), ctx.fontSize, this.lineHeightOf(ctx), k);
    const all = shorthand('border');
    const styleAttr = (k: string) => this.borderStyleValue(this.attr(el, k), k);
    const out: Partial<Record<(typeof sides)[number], BorderSide>> = {};
    sides.forEach((p, i) => {
      const rel = (['before', 'after', 'start', 'end'] as const).find((r) => this.phys(r, ctx.wm, ctx.rtl) === p) as string;
      const sh = this.attr(el, `border-${p}`) !== undefined ? shorthand(`border-${p}`) : shorthand(`border-${rel}`);
      // 絶対 (border-top-style) と相対 (border-before-style) を両方書いたら、絶対が勝つ (§5.3.1)。一括指定から来た絶対の値は、相対に負ける
      const style = styleAttr(`border-${p}-style`) ?? styleAttr(`border-${rel}-style`) ?? sh.style ?? gStyle?.[i] ?? all.style;
      const kw = this.borderKeywords;
      const named = { __proto__: null, thin: `${kw.thin}pt`, medium: `${kw.medium}pt`, thick: `${kw.thick}pt` } as unknown as Record<string, string>;
      const nw = (v: string | undefined) => (v && named[v] ? named[v] : v);
      const wv = nw(this.attr(el, `border-${p}-width`)) ?? nw(this.attr(el, `border-${rel}-width`));
      const lh = this.lineHeightOf(ctx);
      const width = (wv ? this.len(wv, ctx.fontSize, undefined, lh) : undefined) ?? sh.width ?? (gWidth?.[i] ? this.len(nw(gWidth[i]), ctx.fontSize, undefined, lh) : undefined) ?? all.width;
      const colorAttr = this.attr(el, `border-${p}-color`) ?? this.attr(el, `border-${rel}-color`) ?? sh.color ?? gColor?.[i] ?? all.color;
      // transparent: 罫線の場所は取るが、線は見えない
      // 見えない要素 (visibility。§7.30.17) の罫線も、場所だけ取って描かない
      const color = trimXmlOpt(colorAttr) === 'transparent' || ctx.hidden ? 'transparent' : (this.color(colorAttr) ?? '#000000');
      if (style === 'hidden') {
        // hidden: 線は描かない。表の罫線の重ね合わせ (collapse) では、ほかのすべての罫線に勝って線を消す (§6.7.10)
        out[p] = { width: 0, color, style: 'hidden' };
      } else if (style && style !== 'none') {
        const w = width ?? kw.medium; // 太さの指定が無ければ初期値 medium (§7.8.21)
        if (w > 0) out[p] = { width: w, color, ...(style !== 'solid' ? { style: style as BorderSide['style'] } : {}) };
      }
    });
    return Object.keys(out).length ? out : undefined;
  }

  /**
   * ブロック共通のボックス (margin / padding / border / 背景 / 寸法 / 改ページ)。
   * indents: start-indent / end-indent を margin にする (inline-container では使わない。行内の箱の位置は indent で決まらず、
   * indent は中のブロックのためのもの (XSL 1.1 §6.6.8 は inline の margin だけを持つ))
   */
  /**
   * collapsedBorder: 罫線をつぶした表 (fo:table の border-collapse が collapse)。表の罫線は、外周のグリッド線を中心に描き
   * (§6.7.10)、表の内容の矩形は外周のグリッド線の間 (§6.7.3) なので、start-indent・end-indent から margin を決めるとき (§5.3.2) に、
   * 表の罫線の幅を引かない (引くと、グリッド線が罫線の太さだけ内容の端より外へずれ、外枠が本文の端より外へ出た)
   */
  private boxStyle(el: XEl, ctx: Ctx, inherited: Ctx, indents = true, collapsedBorder = false): Partial<LBlock> & { width?: number; height?: number } {
    const o: Partial<LBlock> & { width?: number; height?: number } = {};
    const fs = ctx.fontSize;
    const m: Record<string, number> = {};
    const add = (side: string, v: number | undefined) => {
      if (v !== undefined && v !== 0) m[side] = (m[side] ?? 0) + v;
    };
    // 絶対の margin-* と相対の space-* / *-indent が同じ側に両方あるとき (§5.3.1・§5.3.2): 個別に書いた margin-* が優先。
    // margin の一括指定 (margin="…") だけなら、相対の指定が優先 (その側の margin は使わない)
    const SIDES = ['top', 'right', 'bottom', 'left'] as const;
    const mAll = this.box4(el, 'margin');
    const explicitM = (s: (typeof SIDES)[number]) => this.attr(el, `margin-${s}`);
    const beforeSide = this.phys('before', ctx.wm, ctx.rtl);
    const afterSide = this.phys('after', ctx.wm, ctx.rtl);
    const startSideP = this.phys('start', ctx.wm, ctx.rtl);
    const endSideP = this.phys('end', ctx.wm, ctx.rtl);
    const relativeOf: Partial<Record<(typeof SIDES)[number], string | undefined>> = {
      [beforeSide]: this.attrOpt(el, 'space-before'),
      [afterSide]: this.attrOpt(el, 'space-after'),
      ...(indents ? { [startSideP]: this.attr(el, 'start-indent'), [endSideP]: this.attr(el, 'end-indent') } : {}),
    };
    /** その側で使う margin の値 (文字列)。相対の指定に負ける一括指定は undefined */
    const marginOf = (s: (typeof SIDES)[number]) => explicitM(s) ?? (relativeOf[s] !== undefined ? undefined : mAll?.[SIDES.indexOf(s)]);
    if (explicitM(beforeSide) === undefined) add(beforeSide, this.len(this.attrOpt(el, 'space-before'), fs));
    if (this.attr(el, 'space-before.conditionality') === 'retain') o.retainSpaceBefore = true;
    if (this.attr(el, 'space-after.conditionality') === 'retain') o.retainSpaceAfter = true;
    // 罫線・余白の conditionality="retain": ページ・段の切れ目でも残す (§7.8.x・§7.7.x。初期値 discard)
    const er: NonNullable<LBlock['edgeRetain']> = {};
    if (this.attr(el, 'border-before-width.conditionality') === 'retain') er.borderBefore = true;
    if (this.attr(el, 'border-after-width.conditionality') === 'retain') er.borderAfter = true;
    if (this.attr(el, 'padding-before.conditionality') === 'retain') er.paddingBefore = true;
    if (this.attr(el, 'padding-after.conditionality') === 'retain') er.paddingAfter = true;
    if (Object.keys(er).length) o.edgeRetain = er;
    // space-before / space-after の優先度 (§4.3.1): force または整数
    const prec = (k: string) => {
      const v = this.attr(el, `${k}.precedence`);
      if (v === 'force') return 'force' as const;
      const n = v !== undefined ? parseInt(v, 10) : NaN;
      return Number.isFinite(n) ? n : undefined;
    };
    const pb = prec('space-before');
    const pa = prec('space-after');
    if (pb !== undefined) o.spaceBeforePrecedence = pb;
    if (pa !== undefined) o.spaceAfterPrecedence = pa;
    // margin-top 等 (block 方向の前側の margin) から決まる space-before は .conditionality = retain (§5.3.2)。
    // ページ・段の先頭に来ても捨てない
    // margin の百分率は、包含ブロックの幅に対する割合 (§7.11.1)
    const mBefore = this.len(marginOf(beforeSide), fs, this.cbW(inherited));
    if (mBefore !== undefined && mBefore !== 0) o.retainSpaceBefore = true;
    // block 方向の後ろ側の margin から決まる space-after も retain (§5.3.2)。段・ページの終わりでも捨てない。
    // 互換モードは従来どおり (後ろ側の margin はページの終わりで捨てる)。ただし、段をまたぐブロック (span="all") の後ろ側の margin は、
    // 互換モードでも残す: 段をまたぐブロックの領域の終わりでは、conditionality="discard" の space-after は捨て、margin から来るものは残す
    // (見本の PDF: サンプル FO 集の space-after-2 は、段組のコンテナの中の span="all" のブロックの space-after を空けず、margin-bottom は空ける)
    if (this.spec || this.attr(el, 'span') === 'all') {
      const mAfter = this.len(marginOf(afterSide), fs, this.cbW(inherited));
      if (mAfter !== undefined && mAfter !== 0) o.retainSpaceAfter = true;
    }
    if (explicitM(afterSide) === undefined) add(afterSide, this.len(this.attrOpt(el, 'space-after'), fs));
    for (const s of SIDES) add(s, this.len(marginOf(s), fs, this.cbW(inherited)));
    // start/end-indent は「内容領域 (border・padding の内側) の端」の、親の内容端からの位置 (継承される絶対位置)。
    // border・padding は indent の外側に付くので、margin は (indent の差分 − border − padding) になる (負にもなる)。
    // 個別に書いた margin-left などがあれば、その側の indent は margin から決まる (指定の indent は使わない)
    const si = indents && explicitM(startSideP) === undefined ? this.len(this.indentAttr(el, 'start-indent', inherited), fs, ctx.width) : undefined;
    const ei = indents && explicitM(endSideP) === undefined ? this.len(this.indentAttr(el, 'end-indent', inherited), fs, ctx.width) : undefined;
    const pad = this.padding(el, ctx);
    const b = this.border(el, ctx);
    const startP = this.phys('start', ctx.wm, ctx.rtl);
    const endP = this.phys('end', ctx.wm, ctx.rtl);
    const edgeOf = (side: 'top' | 'right' | 'bottom' | 'left') => ((pad as Record<string, number> | undefined)?.[side] ?? 0) + (collapsedBorder ? 0 : (b?.[side]?.width ?? 0));
    if (si !== undefined) add(startP, si - inherited.startIndent - edgeOf(startP));
    if (ei !== undefined) add(endP, ei - inherited.endIndent - edgeOf(endP));
    // indent も margin も指定が無いとき: start-indent / end-indent は親の値を受け継ぐので、内容の端は親の内容の端のまま。
    // 罫線・パディングは、その外側へ出る (§5.3.2)
    if (indents && si === undefined && marginOf(startP) === undefined && edgeOf(startP) > 0) add(startP, -edgeOf(startP));
    if (indents && ei === undefined && marginOf(endP) === undefined && edgeOf(endP) > 0) add(endP, -edgeOf(endP));
    if (Object.keys(m).length) o.margin = m;
    if (pad) o.padding = pad;
    if (b) o.border = b;
    const bg = this.color(this.attr(el, 'background-color'));
    if (bg) o.backgroundColor = bg;
    const bgi = this.backgroundImage(el, ctx);
    if (bgi) o.backgroundImage = bgi;
    // 角丸 (axf:border-radius="水平半径 垂直半径") と影 (axf:box-shadow="横 縦 ぼかし 広がり 色")
    const rad = this.borderRadiusAttr(el)?.split(/[\t\n\r ]+/).map((v) => this.len(v, fs));
    if (rad?.[0] !== undefined && rad[0] > 0) o.borderRadius = { rx: rad[0], ry: rad[1] ?? rad[0] };
    // 角ごとの半径 (axf:border-top-left-radius など。最初の値は水平方向、縦書きでは垂直方向の径。省略した二番目は最初と同じ)
    const cornerNames = ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const;
    const cornerVals = cornerNames.map((k) => this.attr(el, `axf:border-${k}-radius`)?.split(/[\t\n\r ]+/).map((v) => this.len(v, fs)));
    if (cornerVals.some((v) => v?.[0] !== undefined)) {
      const base: [number, number] = o.borderRadius ? [o.borderRadius.rx, o.borderRadius.ry] : [0, 0];
      const vert = ctx.wm !== 'horizontal-tb';
      const corners = cornerVals.map((v): [number, number] => {
        if (v?.[0] === undefined) return base;
        const a = Math.max(v[0], 0);
        const b = Math.max(v[1] ?? v[0], 0);
        return vert ? [b, a] : [a, b];
      });
      o.borderRadius = { rx: base[0], ry: base[1], corners };
    }
    // axf:box-shadow (none か、inset・2〜4 個の長さ・色を組にした影をカンマで並べたもの)。括弧の外のカンマで影ごとに分け、
    // それぞれの横・縦のずれ・ぼかし・広がり・色を読む (CSS の box-shadow と同じ並び。ぼかしは半透明の形の重ねで描く)。
    // 影は書いた順に上から重ねる (BoxStyle.boxShadow)。
    // inset は内側の影 (padding の箱の内側に描く)
    const shadow = this.attr(el, 'axf:box-shadow');
    if (shadow && shadow !== 'none') {
      const shadows: BoxShadow[] = [];
      for (const one of splitTopLevel(shadow, ',')) {
        const parts0 = splitTopLevel(one, ' ');
        const inset = parts0.some((v) => v.toLowerCase() === 'inset');
        const parts = parts0.filter((v) => v.toLowerCase() !== 'inset');
        const lens = parts.map((v) => this.len(v, fs));
        // 長さでない部分だけを色として読む (長さを色として数えない)
        const color = parts.map((v, k) => (lens[k] === undefined ? this.color(v) : undefined)).find((c) => c);
        const [dx, dy, blur, spread] = lens.filter((v): v is number => v !== undefined);
        if (dx !== undefined && dy !== undefined)
          shadows.push({ dx, dy, color: color ?? '#808080', ...(blur && blur > 0 ? { blur } : {}), ...(spread ? { spread } : {}), ...(inset ? { inset: true } : {}) });
      }
      if (shadows.length) o.boxShadow = shadows.length === 1 ? shadows[0] : shadows;
    }
    // 対角罫・逆対角罫 (axf:diagonal-border-* / axf:reverse-diagonal-border-*。線種・太さ・色。一括指定も読む)
    for (const [k, key] of [['axf:diagonal-border', 'diagonalBorder'], ['axf:reverse-diagonal-border', 'reverseDiagonalBorder']] as const) {
      // (axf: の付いた属性なので、拡張の線種もどちらのモードでも読む)
      const all = this.borderShorthand(this.attr(el, k), fs, undefined, k, true);
      const style = this.borderStyleValue(this.attr(el, `${k}-style`), `${k}-style`, true) ?? all.style;
      if (!style || style === 'none' || style === 'hidden') continue;
      const kw = this.borderKeywords as Record<string, number>;
      const wv = this.attr(el, `${k}-width`);
      const width = wv !== undefined ? (kw[wv] ?? this.len(wv, fs) ?? kw.medium) : (all.width ?? kw.medium);
      const color = this.color(this.attr(el, `${k}-color`) ?? all.color) ?? '#000000';
      if (width > 0) o[key] = { width, color, ...(style !== 'solid' ? { style: style as BorderSide['style'] } : {}) };
    }
    // 寸法: inline-progression-dimension は inline 方向、block-progression-dimension は block 方向
    const horizontal = ctx.wm === 'horizontal-tb';
    const ipd = this.len(this.attr(el, 'inline-progression-dimension.optimum') ?? this.attr(el, 'inline-progression-dimension'), fs, ctx.width);
    const bpd = this.len(this.attr(el, 'block-progression-dimension.optimum') ?? this.attr(el, 'block-progression-dimension'), fs, ctx.cbH);
    const w = this.len(this.attr(el, 'width'), fs, ctx.width);
    const h = this.len(this.attr(el, 'height'), fs, ctx.cbH);
    // 幅の上限 (inline-progression-dimension.maximum) だけの指定: 領域の幅が上限を超えるときは上限の幅にする
    const ipdMax = this.len(this.dimLimit(el, ctx.wm, 'inline', 'maximum'), fs, ctx.width);
    const ipdCapped = ipd ?? (ipdMax !== undefined && (ctx.width === undefined || ipdMax < ctx.width) ? ipdMax : undefined);
    // 幅の下限 (inline-progression-dimension.minimum) だけの指定: 領域の幅が下限より狭いときは下限の幅にする
    // (段組のページで、minimum="30em" の箱は段の幅より広くても 30em)
    const ipdMin = this.len(this.dimLimit(el, ctx.wm, 'inline', 'minimum'), fs, ctx.width);
    const ipdUsed = ipdCapped ?? (ipdMin !== undefined && ctx.width !== undefined && ipdMin > ctx.width ? ipdMin : undefined);
    const width = w ?? (horizontal ? ipdUsed : bpd);
    const height = h ?? (horizontal ? bpd : ipd);
    if (width !== undefined) o.width = width;
    if (height !== undefined) o.height = height;
    // block 方向の下限・上限 (block-progression-dimension の .minimum・.maximum と、絶対の min-height・max-height (縦書きは min-width・
    // max-width)。§5.3.3): block 方向の寸法を書かない箱だけ。下限は中身が少なくてもその高さを取り、上限は中身が多くてもそこで止める
    // (中身ははみ出す。下限が勝つ)。百分率は、包含ブロックのその向きの寸法
    const bFixed = horizontal ? (h ?? bpd) : (w ?? bpd);
    const bBase = horizontal ? ctx.cbH : this.cbW(ctx);
    const bpdMin = bFixed === undefined ? this.len(this.dimLimit(el, ctx.wm, 'block', 'minimum'), fs, bBase) : undefined;
    if (bpdMin !== undefined && bpdMin > 0) o.minBlockSize = bpdMin;
    // 詰め込み (overflow="condense"。アンテナハウスの拡張の値): 互換モードの fo:block-container だけ。max-height は、詰め込む高さとして読む
    const condense = this.condenseOf(el, ctx, horizontal);
    if (condense) (o as { condense?: LBlockContainer['condense'] }).condense = condense;
    const bpdMax = bFixed === undefined && !condense ? this.len(this.dimLimit(el, ctx.wm, 'block', 'maximum'), fs, bBase) : undefined;
    if (bpdMax !== undefined && bpdMax >= 0) o.blockSizeMax = bpdMax;
    // FO の width・height (inline/block-progression-dimension) は内容の寸法 (§7.15: 枠・パディングは外側)
    // break-before / break-after (§7.20.2): page・column・odd-page・even-page
    const brk = (v: string | undefined) => (v === 'page' || v === 'column' || v === 'odd-page' || v === 'even-page' ? v : undefined);
    const bb = brk(this.attr(el, 'break-before'));
    const ba = brk(this.attr(el, 'break-after'));
    if (bb) o.breakBefore = bb;
    if (ba) o.breakAfter = ba;
    // axf:break-distance (アンテナハウスの拡張。<length> | <percentage>): 区切りは、ページ (段) の残りの高さがこの値より小さいときだけ効かせる
    // (製品の説明と見本 axf-break-distance-1。百分率は本文の高さに対する割合。拡張の名前空間の名前なので、どのモードでも読む)
    const bd = trimXmlOpt(this.attr(el, 'axf:break-distance'));
    if (bd !== undefined && (bb || ba)) {
      const pm = /^(\d+(?:\.\d+)?|\.\d+)%$/.exec(bd);
      const len = pm ? undefined : this.len(bd, ctx.fontSize, undefined);
      if (pm) o.breakDistance = { pct: parseFloat(pm[1]) / 100 };
      else if (len !== undefined && len >= 0) o.breakDistance = { len };
      else this.miss(`axf:break-distance="${bd.slice(0, 20)}"`);
    }
    // keep-* の成分 (§7.20.3〜§7.20.5): within-page・within-column は別々の成分なので、どちらか (または成分を書かない形) が
    // 保つ指定なら保つ (先に見た成分が auto でも、ほかの成分を見る)
    const keepVals = (k: string) => [this.attr(el, `${k}.within-page`), this.attr(el, `${k}.within-column`), this.attr(el, k)];
    const keepInt = (v: string | undefined) => v !== undefined && /^\d+$/.test(v) && parseInt(v, 10) > 0;
    // 仕様モード: keep の強さの整数 (§5.11 の <keep>) も、1 以上なら always と同じに「保つ」とみなす (表の行・リストの項目と同じ。強さの大小は比べない)。
    // 互換モードは always だけ (従来どおり)
    if (keepVals('keep-together').some((kt) => kt === 'always' || (this.spec && keepInt(kt)))) o.keepTogether = true;
    // 互換モード: keep-together="always" のブロックが、ページの先頭から始まる keep-with-next の並びと同じページに入らなければ、
    // 並びの後ろに置いてページの下へはみ出させる (アンテナハウスの見本 page-number-1 など。XSL 1.1 §4.8 は、領域に入らないことを
    // keep を緩める理由に挙げていない)。仕様モードは、ブロックを次のページへ送る (前の並びの keep-with-next を破る)
    if (o.keepTogether && !this.spec) o.keepOverflow = true;
    if (this.attr(el, 'span') === 'all') o.span = 'all';
    const keep = (k: string) => keepVals(k).some((v) => v === 'always' || keepInt(v));
    if (keep('keep-with-next')) o.keepWithNext = true;
    if (keep('keep-with-previous')) o.keepWithPrevious = true;
    // within-page だけの keep (within-column の成分も、成分を書かない形も保たない): 同じページに置けばよく、段組のページの段の区切りは許す
    // (§7.20.3〜§7.20.5: within-column は同じ段、within-page は同じページの領域に置く。§4.8: 段の区切りは within-page の keep を破らない)。
    // 成分を書かない形 (keep-together="always") は、成分のすべてを同じ値にする (§5.11 の複合の値の書き方)
    const pageOnly = (k: string) => {
      const [pg, col, all] = keepVals(k);
      const on = (v: string | undefined) => v === 'always' || keepInt(v);
      return on(pg) && !on(col) && !on(all);
    };
    const po: NonNullable<LBlock['keepPageOnly']> = {};
    if (o.keepTogether && pageOnly('keep-together')) po.together = true;
    if (o.keepWithNext && pageOnly('keep-with-next')) po.next = true;
    if (o.keepWithPrevious && pageOnly('keep-with-previous')) po.previous = true;
    if (po.together || po.next || po.previous) o.keepPageOnly = po;
    // keep の強さ (仕様どおりのモード。§7.20.3〜§7.20.5: 整数は強さで、always はどの整数より強い。成分ごとの値のうち、いちばん強いもの)。
    // 全部を満たせないときに、弱い keep から破るのに使う (§4.8。Flow.keepWithNextBreak・keepTogetherCheck)。互換モードは、強さを比べない (従来どおり)
    if (this.spec) {
      const strength = (k: string) => {
        const vals = keepVals(k);
        if (vals.some((v) => v === 'always')) return undefined;
        const ints = vals.filter((v) => keepInt(v)).map((v) => parseInt(v!, 10));
        return ints.length ? Math.max(...ints) : undefined;
      };
      const ks: NonNullable<LBlock['keepStrength']> = {};
      const t = o.keepTogether ? strength('keep-together') : undefined;
      const nx = o.keepWithNext ? strength('keep-with-next') : undefined;
      const pv = o.keepWithPrevious ? strength('keep-with-previous') : undefined;
      if (t !== undefined) ks.together = t;
      if (nx !== undefined) ks.next = nx;
      if (pv !== undefined) ks.previous = pv;
      if (t !== undefined || nx !== undefined || pv !== undefined) o.keepStrength = ks;
    }
    // overflow (§7.21.2): hidden・scroll・error-if-overflow は、印刷では切り抜きと同じ
    const ov = this.attr(el, 'overflow');
    if (ov === 'hidden' || ov === 'scroll' || ov === 'error-if-overflow') o.overflow = 'hidden';
    else if (ov === 'condense') {
      // 読めた詰め込みは condenseOf が付ける。読まなかったもの (仕様モード・block-container でない要素) は、condenseOf が知らせる
    } else if (ov && ov !== 'auto' && ov !== 'visible') this.miss(`overflow:${ov}`);
    // background-attachment (§7.8.2): 背景の画像を表示の窓に止めるか (fixed)、中身と一緒に動かすか (scroll)。印刷のページは動かさないので、
    // どちらも同じに組む (値だけを確かめる)
    const bat = trimXmlOpt(this.attr(el, 'background-attachment'));
    if (bat !== undefined && bat !== 'scroll' && bat !== 'fixed' && bat !== 'inherit') this.miss(`background-attachment="${bat.slice(0, 20)}"`);
    // clip (§7.21.1。CSS2 §11.1.2 と、その正誤表): overflow が visible でない要素の、切り抜きの矩形。rect(上, 右, 下, 左) の 4 つは、
    // 箱のそれぞれの辺からの距離 (CSS2 の定義。CSS 2.1 の、左・上の端から測る定義とは違う)。auto はその辺のまま。値はカンマでも空白でも区切れる (正誤表)
    const clip = trimXmlOpt(this.attr(el, 'clip'));
    if (clip && clip !== 'auto') {
      const m = /^rect\((.*)\)$/.exec(clip);
      const parts = trimXmlOpt(m?.[1])?.split(/[\t\n\r ]*,[\t\n\r ]*|[\t\n\r ]+/);
      const vals = parts?.length === 4 ? parts.map((t) => (t === 'auto' ? null : this.len(t, ctx.fontSize))) : undefined;
      if (!vals || vals.some((v) => v === undefined)) this.miss(`clip:${clip.slice(0, 20)}`);
      else if (o.overflow === 'hidden') {
        const [top, right, bottom, left] = vals as Array<number | null>;
        o.paintEffect = {
          ...o.paintEffect,
          clip: { ...(top !== null ? { top } : {}), ...(right !== null ? { right } : {}), ...(bottom !== null ? { bottom } : {}), ...(left !== null ? { left } : {}), fromSides: true },
        };
      }
    }
    // 見えない要素 (visibility が hidden・collapse。§7.30.17) は、背景・影・対角罫を描かない (罫線は border() が transparent にする。場所は変えない)
    if (ctx.hidden) {
      delete o.backgroundColor;
      delete o.backgroundImage;
      delete o.boxShadow;
      delete o.diagonalBorder;
      delete o.reverseDiagonalBorder;
    }
    this.clipBackground(o);
    return o;
  }

  /**
   * 背景を塗る範囲 (XSL 1.1 §4.9.4 Border, Padding, and Background: 背景は padding-rectangle に塗る。
   * 罫線は border-rectangle と padding-rectangle の間に描く。§7.8.5・§7.8.6 の背景の位置の百分率も padding-rectangle が基準)。
   * 互換の指定によらない (アンテナハウスの組版結果も padding の矩形まで)。
   * 不透明の、すき間の無い罫線 (実線と、立体の線種 groove・ridge・inset・outset) は下の背景を隠すので、どちらの矩形まで塗っても見た目は同じ:
   * そのときは塗る範囲を付けず、今までどおりに塗る (背景と罫線の境に、描画のすき間を作らない)。罫線の下が見える箱 (すき間のある線種 =
   * 破線・点線・鎖線・二重線・波線か、半透明や透明の色の辺がある) の背景の色に、
   * 塗る範囲 = padding の箱 (backgroundClip) を付ける。背景の画像は、組版がいつも padding の箱に置いて切り抜く (BackgroundImage.clip の既定)
   */
  private clipBackground(o: { backgroundColor?: string; border?: BorderInput; backgroundClip?: 'padding-box' | 'content-box' | 'text' }) {
    if (!o.backgroundColor || !o.border) return;
    const b = normBorder(o.border);
    const seeThrough = (['top', 'right', 'bottom', 'left'] as const).some((k) => {
      const side = b[k];
      if (!side || !(side.width > 0)) return false;
      const gaps = side.style !== undefined && !['solid', 'groove', 'ridge', 'inset', 'outset'].includes(side.style);
      return gaps || side.color === 'transparent' || /^#[0-9a-f]{6}(?!ff)[0-9a-f]{2}$/i.test(side.color);
    });
    if (seeThrough) o.backgroundClip = 'padding-box';
  }

  /**
   * axf:punctuation-trim の値を、空白で区切ったトークンとして読む。読む語: none・auto・all、または
   * start か start-except-first・end か allow-end か end-except-fullstop・adjacent の組み合わせ (と <string>)
   * - none: 詰めない。auto: 指定の無いときと同じ (互換モードは約物の連続の詰め・段落の 1 行目の行頭・行末を詰める。仕様モードは詰めない)
   * - all: 全角の括弧類・中点類・句読点類をすべて半角にする (punctuationTrimAll)
   * - start: どの行の行頭の始め括弧類も半角に。start-except-first: start と同じだが、段落の 1 行目と強制改行の直後の行を除く
   * - end: 行末の終わり括弧類・句読点類を半角に。end-except-fullstop: end と同じだが、句点 (。．) を除く。
   *   allow-end: 行に収まるときは全角のまま、収まらないときは半角にするので、行末で捨てずに、行が溢れるときの追込み
   *   (行末の約物の後ろのアキを詰める) に任せる
   * - adjacent: 隣り合う全角約物と全角文字の間を詰める (punctuationSqueeze)
   * <string> (引用符で囲んだ字の並び) は読まない (半角にする字を選ぶ仕組みが組版に無い)。ほかの語は報告する
   */
  private punctuationTrim(v: string): Partial<TextStyle> {
    const toks = splitTopLevel(v, ' ').filter((t) => !/^["']/.test(t));
    const has = (t: string) => toks.includes(t);
    const known = ['none', 'auto', 'all', 'start', 'start-except-first', 'end', 'allow-end', 'end-except-fullstop', 'adjacent'];
    for (const t of toks) if (!known.includes(t)) this.miss(`axf:punctuation-trim:${t}`);
    const off = { punctuationSqueeze: false, punctuationTrimStart: false, punctuationTrimParagraphStart: false, punctuationTrimStartExceptFirst: false, punctuationTrimEnd: false, punctuationTrimEndExceptFullstop: false, punctuationTrimAll: false };
    if (has('none') || (/^["']/.test(trimXml(v)) && !toks.length)) return off;
    // auto: 指定の無いときの既定 (ページ順序の既定の書式と同じ値)
    if (has('auto')) return { ...off, punctuationSqueeze: !this.spec, punctuationTrimParagraphStart: !this.spec, punctuationTrimEnd: !this.spec };
    if (has('all')) return { ...off, punctuationTrimAll: true };
    const start = has('start') || has('start-except-first');
    const end = has('end') || has('end-except-fullstop');
    return {
      ...off,
      punctuationSqueeze: has('adjacent'),
      punctuationTrimStart: start,
      punctuationTrimStartExceptFirst: !has('start') && has('start-except-first'),
      punctuationTrimEnd: end,
      punctuationTrimEndExceptFullstop: !has('end') && has('end-except-fullstop'),
    };
  }

  /**
   * visibility (§7.30.17): hidden・collapse は、場所を残して描かない (箱は見えない (透明な) まま、
   * 組み方には効く)。継承される (XSL は継承する性質に変えたと書く)。collapse は、表の行・列のほかでは hidden と同じ
   * (同じ節)。表の行・列の collapse は、行・列を取り除く (CSS2 の dynamic row and column effects。collapseRowsColumns)。読めない値は報告する
   */
  private hiddenOf(el: XEl, inherited: boolean | undefined): boolean {
    const v = this.attrInh(el, 'visibility');
    if (v === undefined) return !!inherited;
    if (v === 'visible') return false;
    if (v === 'hidden' || v === 'collapse') {
      return true;
    }
    this.miss(`visibility:${v.slice(0, 20)}`);
    return !!inherited;
  }

  /**
   * relative-position="relative" (§7.13.5) のずらし (pt。右・下が正)。left・top をそのまま使い、left が無く right があれば −right、
   * top が無く bottom があれば −bottom、どちらも無ければ 0 (§5.5.5)。組んだ後の箱を動かし、前後の配置は変えない
   * (§7.13.5: 領域を描くときにだけ、その位置からずらす)。static (初期値) なら undefined
   */
  private relativeOffsetOf(el: XEl, ctx: Ctx): { x: number; y: number } | undefined {
    const rp = this.attr(el, 'relative-position');
    if (rp === undefined || rp === 'static') return undefined;
    if (rp !== 'relative') {
      this.miss(`relative-position:${rp.slice(0, 20)}`);
      return undefined;
    }
    // left・right の百分率は包含ブロックの幅、top・bottom は包含ブロックの高さ (§7.6.2〜§7.6.5)
    const off = (k: string, pct: number | undefined) => {
      const v = this.attr(el, k);
      return v === undefined || v === 'auto' ? undefined : this.len(v, ctx.fontSize, pct);
    };
    const l = off('left', this.cbW(ctx));
    const r = off('right', this.cbW(ctx));
    const t = off('top', ctx.cbH);
    const b = off('bottom', ctx.cbH);
    return { x: l ?? (r !== undefined ? -r : 0), y: t ?? (b !== undefined ? -b : 0) };
  }

  /**
   * z-index (§7.30.18) の、親の値に足した値 (§5.4.5: 精錬した値は、指定の値に、親の formatting object の
   * z-index の精錬した値を足したもの)。auto は足さない
   */
  private zIndexOf(el: XEl): number {
    let z = 0;
    for (let e: XEl | undefined = el; e; e = this.parents.get(e)) {
      const v = this.attr(e, 'z-index');
      if (v !== undefined && /^[-+]?\d+$/.test(v)) z += parseInt(v, 10);
      else if (v !== undefined && v !== 'auto' && e === el) this.miss(`z-index:${v.slice(0, 20)}`);
    }
    return z;
  }

  /**
   * clear (§7.19.1): その側の先の fo:float (side-float) の下まで下げる。left は start、right は end と読む
   * (仕様は、left を clear="start"、right を clear="end" と同じに扱うと決めている)。inside・outside は、組むページの偶奇で
   * 綴じ側・小口側を start・end に読み替える (組版の floatBottom)。fo:block・fo:table・fo:list-block・fo:float は要素の clear に、
   * fo:block-container・fo:table-and-caption は、clear だけの無名のブロックで包む (withClear)
   */
  private clearOf(n: XEl): LBlock['clear'] | undefined {
    const v = trimXmlOpt(this.attr(n, 'clear'));
    if (!v || v === 'none') return undefined;
    const side = v === 'both' || v === 'inside' || v === 'outside' ? v : v === 'start' || v === 'left' ? 'start' : v === 'end' || v === 'right' ? 'end' : undefined;
    if (!side) this.miss(`clear:${v.slice(0, 20)}`);
    return side;
  }

  /** clear の要素 (fo:block-container・fo:table-and-caption) の組んだ節を、clear だけの無名のブロックで包む */
  private withClear(n: XEl, out: Array<{ v: LBlockLevel | LInlineLevel; block: boolean }>): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    const clr = this.clearOf(n);
    if (!clr || !out.length) return out;
    // 絶対配置のコンテナー (absolute・fixed) は流れの外にあり、clear は効かない (CSS2 §9.5.2 は、流れの中のブロックの箱の指定)。
    // 包むと、中身の無い包みのブロックが回り込みの下まで下がり、後ろの本文も下がった
    if (out.every((o) => (o.v as { absolutePosition?: unknown }).absolutePosition)) return out;
    return [{ v: { type: 'block', clear: clr, children: out.map((o) => o.v) } as LBlock, block: true }];
  }

  /** keep-* の値 (§7.20): always と 1 以上の整数を「保つ」とみなす (強さの大小は区別しない) */
  /**
   * 表の行・リストの項目の keep-together (within-page・within-column)。行が次のページ (段) にも入らない高さなら、keep を効かせずに
   * 行を分ける (keepTogetherYields) かどうか:
   * - 仕様どおりのとき: 強さによらず分ける。仕様 (XSL 1.1 §4.8) は、領域に入らないことを keep を緩める理由に挙げていないが、
   *   仕様モードでは、入らない keep は緩めてはみ出させない (ブロックの keep-together も、ページより高ければ分ける。keep-with-next の
   *   並びと keep-together のブロックが入らなければ、ブロックを送って keep-with-next を破る) ので、表の行も同じにする
   * - アンテナハウス互換のとき: 数値の強さ (always でない) だけ分け、always の行は分けずにはみ出させる (アンテナハウスの見本
   *   table-keep-together-overflow-1 の説明と出力)
   */
  private rowKeepTogether(el: XEl, row: LTableRow) {
    if (!this.keepOf(el, 'keep-together', ['page', 'column', ''])) return;
    row.keepTogether = true;
    if (this.spec || !['page', 'column', ''].some((w) => this.attr(el, w ? `keep-together.within-${w}` : 'keep-together') === 'always')) row.keepTogetherYields = true;
    // within-page だけの指定 (within-column の成分も、成分を書かない形も保たない): 段組のページでは、同じページの段に分けてよい
    // (§7.20.3: within-page は同じページの領域に置く。§4.8: 段の区切りは within-page の keep を破らない。ブロックの keepPageOnly と同じ)
    if (this.keepOf(el, 'keep-together', ['page']) && !this.keepOf(el, 'keep-together', ['column', ''])) row.keepPageOnly = true;
  }

  /**
   * 表の行・リストの項目の keep-with-next・keep-with-previous の整数の強さ (仕様どおりのモード。§7.20.4・§7.20.5: always はどの整数より強い。
   * 成分ごとの値のうち、いちばん強いもの)。行のつながりが 1 ページに入らないとき、弱いつながりから切るのに使う (§4.8。Flow.layoutTableRows)。
   * 互換モードは強さを比べない (always と同じに保つ。従来どおり)
   */
  private rowKeepStrength(el: XEl, row: LTableRow) {
    if (!this.spec) return;
    const strength = (k: string) => {
      const vals = ['page', 'column', ''].map((w) => this.attr(el, w ? `${k}.within-${w}` : k));
      if (vals.some((v) => v === 'always')) return undefined;
      const ints = vals.filter((v) => v !== undefined && /^\d+$/.test(v) && parseInt(v, 10) > 0).map((v) => parseInt(v!, 10));
      return ints.length ? Math.max(...ints) : undefined;
    };
    const ks: NonNullable<LTableRow['keepStrength']> = {};
    const nx = row.keepWithNext ? strength('keep-with-next') : undefined;
    const pv = row.keepWithPrevious ? strength('keep-with-previous') : undefined;
    if (nx !== undefined) ks.next = nx;
    if (pv !== undefined) ks.previous = pv;
    if (nx !== undefined || pv !== undefined) row.keepStrength = ks;
  }

  private keepOf(el: XEl, k: string, which: Array<'page' | 'column' | 'line' | ''> = ['page', 'column', '']): boolean {
    // 成分は別々の指定なので、どれかが保つ指定なら保つ (先に見た成分が auto でも、ほかの成分を見る)
    return which.some((w) => {
      const v = this.attr(el, w ? `${k}.within-${w}` : k);
      return v !== undefined && (v === 'always' || (/^\d+$/.test(v) && parseInt(v, 10) > 0));
    });
  }

  /** fo:bookmark-tree / fo:bookmark (§6.12) */
  private bookmarks(el: XEl): LBookmark[] {
    return this.els(el)
      .filter((e) => this.name(e) === 'bookmark')
      .map((b) => {
        const titleEl = this.els(b).find((e) => this.name(e) === 'bookmark-title');
        const bm: LBookmark = { title: trimXml((titleEl?.textContent ?? '').replace(/[\t\n\r ]+/g, ' ')), ref: this.attr(b, 'internal-destination') ?? '' };
        // external-destination (§7.23.6): 文書の外への飛び先。internal-destination もあれば、そちらを使う (§6.11.2)。
        // 外への飛び先は href に入れる (PDF のしおりの動作になる。fo:basic-link の external-destination と同じ扱い)
        const ext = this.attr(b, 'external-destination');
        // 通さない飛び先 (linkPolicy) は、しおりの動作にしない (題だけのしおりになる)
        const href = !bm.ref && ext ? this.allowedExternal(urlFunctionBody(ext, 'any') ?? ext) : undefined;
        if (href !== undefined) bm.href = href;
        if (this.attr(b, 'starting-state') === 'hide') bm.open = false;
        const kids = this.bookmarks(b);
        if (kids.length) bm.children = kids;
        return bm;
      });
  }

  /** axf:outline-level / axf:outline-title / axf:outline-group のついたブロック */
  private outlines: Array<{ level: number; title: string; id: string; group?: string }> = [];
  private outlineSeq = 0;

  private outlineTree(): LBookmark[] {
    const groups = new Map<string | undefined, typeof this.outlines>();
    for (const o of this.outlines) {
      const g = groups.get(o.group) ?? [];
      g.push(o);
      groups.set(o.group, g);
    }
    const tree = (list: typeof this.outlines): LBookmark[] => {
      const root: LBookmark[] = [];
      const stack: Array<{ level: number; node: LBookmark }> = [];
      for (const o of list) {
        const node: LBookmark = { title: o.title, ref: o.id };
        while (stack.length && stack[stack.length - 1].level >= o.level) stack.pop();
        if (stack.length) (stack[stack.length - 1].node.children ??= []).push(node);
        else root.push(node);
        stack.push({ level: o.level, node });
      }
      return root;
    };
    const out: LBookmark[] = [];
    for (const [g, list] of groups) {
      if (g === undefined) pushAll(out, tree(list));
      else out.push({ title: g, ref: '', children: tree(list) });
    }
    return out;
  }

  /**
   * background-image / background-repeat / background-position (§7.8.3-7.8.7) と、大きさの axf:background-content-width/height・axf:background-size。
   * background-image の値は <uri-specification> | none | inherit (XSL 1.1 §7.8.3)。グラデーションの関数 (linear-gradient()・radial-gradient() と
   * repeating- の付いたもの。CSS Images 3 §3) は、接頭辞の無い名前に足された拡張の値 (アンテナハウスの「値の拡張」。
   * https://www.antenna.co.jp/AHF/help/ja/ahf-ext.html の linear-gradient() の項) なので、互換モードのときだけ読んで、HTML と同じ
   * グラデーションの背景 (BackgroundImage.gradient。組版で箱の大きさの画像にする) として渡す。仕様モードでは無効の値として報告する。
   * axf:background-image (prefix が 'axf:') は、名前が拡張なので、どのモードでも読む
   */
  backgroundImage(el: XEl, ctx: Ctx, prefix = ''): BackgroundImage | undefined {
    // prefix: 'axf:' なら、アンテナハウス拡張の名前 (axf:background-image など) を読む
    const at = (k: string) => this.attr(el, prefix + k);
    const v = this.attrInh(el, prefix + 'background-image');
    if (!v || v === 'none') return undefined;
    let bi: BackgroundImage;
    if (isCssGradient(v)) {
      const fn = `${prefix}background-image:${/^[\t\n\r ]*([a-z-]+)\(/i.exec(v)![1].toLowerCase()}()`;
      // 仕様モード・読めない書き方 (試しに 100pt 角の画像にしてみる) は、描かずに報告する
      if ((this.spec && !prefix) || gradientSvg(v, 100, 100, ctx.fontSize) === undefined) {
        this.miss(fn);
        return undefined;
      }
      bi = { src: '', gradient: trimXml(v), gradientFontSize: ctx.fontSize };
    } else {
      // 互換の指定のときのページの範囲は、背景には最初のページだけを敷く (backgroundPdfSrc)
      const src = this.spec ? normalizeSrc(v) : backgroundPdfSrc(normalizeSrc(v));
      if (!src) return undefined;
      this.addImage(src);
      // 画像本来の大きさは、fo:external-graphic と同じく、画像に書かれた解像度で決める (アンテナハウスの見本 axf-spread-page-1 の
      // 100dpi の JPEG の背景は、100dpi の大きさで置かれる)
      bi = { src, intrinsicFromImage: true };
    }
    const rep = at('background-repeat');
    if (rep === 'repeat' || rep === 'no-repeat' || rep === 'repeat-x' || rep === 'repeat-y') bi.repeat = rep;
    // background-position (一括指定。§7.31.2・CSS2 §14.2.1): 長さ・百分率は「横 縦」の順で、1 つだけなら横の位置 (縦は 50%)。
    // キーワードは top・bottom が縦、left・right が横で、順はどちらでもよく、1 つだけならもう一方は center (50%)
    const short = (at('background-position') ?? '').split(/[\t\n\r ]+/).filter(Boolean);
    let sh: string | undefined;
    let sv: string | undefined;
    if (short.length === 1) [sh, sv] = short[0] === 'top' || short[0] === 'bottom' ? ['center', short[0]] : [short[0], 'center'];
    else if (short.length >= 2) [sh, sv] = short[0] === 'top' || short[0] === 'bottom' || short[1] === 'left' || short[1] === 'right' ? [short[1], short[0]] : [short[0], short[1]];
    const ph = at('background-position-horizontal') ?? sh;
    const pv = at('background-position-vertical') ?? sv;
    const posOf = (p: string | undefined, keys: string[]): BackgroundImage['x'] | undefined => {
      if (!p) return undefined;
      if (keys.includes(p)) return p as never;
      if (/^-?(?:\d+(?:\.\d+)?|\.\d+)%$/.test(p)) return p as `${number}%`;
      return this.len(p, ctx.fontSize);
    };
    const x = posOf(ph, ['left', 'center', 'right']);
    const y = posOf(pv, ['top', 'center', 'bottom']) as BackgroundImage['y'] | undefined;
    if (x !== undefined) bi.x = x;
    if (y !== undefined) bi.y = y;
    // 背景の画像の大きさ: axf:background-content-width・-height (アンテナハウスの拡張。どのモードでも読む)。接頭辞の無い
    // background-content-width・-height は XSL 1.1 に無い名前で、アンテナハウス互換のときだけ読み、仕様モードは未対応として報告する
    // (CLAUDE.md: 接頭辞の無い名前の拡張は、互換の指定のときだけ読む)
    const bgContent = (k: 'width' | 'height'): string | undefined => {
      const ext = this.attr(el, `axf:background-content-${k}`);
      if (ext !== undefined) return ext;
      const bare = this.attr(el, `background-content-${k}`);
      if (bare !== undefined && this.spec) {
        this.miss(msg(`background-content-${k} (--compat antenna のときだけ読む名前。axf:background-content-${k} はどのモードでも読む)`, `background-content-${k} (a name read only with --compat antenna; axf:background-content-${k} is read in every mode)`));
        return undefined;
      }
      return bare;
    };
    const w = this.len(bgContent('width'), ctx.fontSize);
    const h = this.len(bgContent('height'), ctx.fontSize);
    if (w !== undefined) bi.width = w;
    if (h !== undefined) bi.height = h;
    this.backgroundSize(el, bi, ctx.fontSize);
    return bi;
  }

  /**
   * axf:background-size (アンテナハウスの拡張。CSS Backgrounds 3 §2.9 の background-size と同じ値:
   * [ <length> | <percentage> | auto ]{1,2} | cover | contain)。axf: の付いた名前なので、どのモードでも読む。
   * 参照: https://www.antenna.co.jp/AHF/help/ja/ahf-ext.html の axf:background-size。読むのは最初の層だけ (複数の背景は未対応)。
   * 百分率は、背景を置く領域 (padding の箱) の幅・高さに対する割合で、組版で箱の大きさが決まってから長さにする
   */
  private backgroundSize(el: XEl, bi: BackgroundImage, fs: number) {
    const v = trimXmlOpt(this.attr(el, 'axf:background-size'));
    if (!v || v === 'auto' || v === 'auto auto') return;
    const bad = () => this.miss(`axf:background-size:${v.slice(0, 20)}`);
    if (v === 'cover' || v === 'contain') {
      bi.size = v;
      return;
    }
    const parts = v.split(/[\t\n\r ]+/);
    if (parts.length > 2 || v.includes(',')) return bad();
    const read = (t: string): { len?: number; pct?: number } | undefined => {
      if (t === 'auto') return {};
      if (/^(?:\d+(?:\.\d+)?|\.\d+)%$/.test(t)) return { pct: parseFloat(t) / 100 };
      const n = this.len(t, fs);
      return n !== undefined && n >= 0 ? { len: n } : undefined;
    };
    const a = read(parts[0]);
    const b = read(parts[1] ?? 'auto');
    if (!a || !b) return bad();
    if (a.len !== undefined) bi.width = a.len;
    if (b.len !== undefined) bi.height = b.len;
    if (a.pct !== undefined) bi.widthPct = a.pct;
    if (b.pct !== undefined) bi.heightPct = b.pct;
    // 幅と高さの両方を書いたもの (auto でない 2 つの値): SVG も、その大きさへ縦横の比を保たずに引き伸ばす (アンテナハウスの見本
    // axf-background-size-1 の「100% 100%」「50% 100%」「100% 50%」は、SVG の背景を箱の大きさに引き伸ばしている。ラスター画像と同じ)
    if ((a.len !== undefined || a.pct !== undefined) && (b.len !== undefined || b.pct !== undefined)) bi.stretch = true;
    // 片方だけが百分率で、もう片方が auto: auto の側は画像の縦横比で決める
    if (a.pct !== undefined && b.len === undefined && b.pct === undefined) bi.pctAuto = 'height';
    else if (b.pct !== undefined && a.len === undefined && a.pct === undefined) bi.pctAuto = 'width';
  }

  private idOf(n: XEl): { id?: string } {
    const id = this.attr(n, 'id');
    // index-key (§7.24.2) の付いた要素は、索引の鍵の付いた所。id が無ければ作る (その id の置かれたページを、索引が引く)
    if (n.hasAttribute?.('index-key')) return { id: this.indexEntryOf(n, this.attr(n, 'index-key') ?? '', id).id };
    return id ? { id } : {};
  }

  // ───────────────────────── 子要素の変換 ─────────────────────────

  /** 子ノードを変換し、FO の空白規則 (連続空白の畳み込み・ブロック境界の除去) を適用する */
  private children(el: XEl, ctx: Ctx, edgeTrim = true): Array<LBlockLevel | LInlineLevel> {
    // 子を読む間に変わった lh の基準を、抜けるときに戻す (子の行の高さが、親の後の長さの基準にならないように)。
    // 入れ子の要素は 1 段ごとにこの関数を通るので、包みの関数を挟まずに、ここで戻す (深い入れ子を、小さいスタックで読む。test/smallStack.test.ts)
    const lh0 = this.lenLh;
    try {
      type Item = { v: LBlockLevel | LInlineLevel; block: boolean };
      const items: Item[] = [];
      for (const n of Array.from(el.childNodes)) {
        if (n.nodeType === 3 || n.nodeType === 4) {
          // capitalize: 互換モードでは、語の残りの字を小文字にする
          let t = applyTextTransform(this.refineText(n.textContent ?? '', ctx.ws), ctx.textTransform, { lowerRest: !this.spec });
          // static-content の文字の中の「{pageNumber}」「{totalPages}」は、ページ番号の印ではなく文字 (組むときに置き換えない印にする)
          if (ctx.inStatic) t = t.replace(/\{(pageNumber|totalPages)\}/g, '\u0000$1\u0000');
          // 変更バー: この文字の所で効いているものが、親の要素の始まりと違えば (親の中で始まった・終わった)、その並びを付けた inline に包む
          const cb = this.barsAt ? (this.barsAt.get(n) ?? NO_BARS) : undefined;
          if (t && cb && cb !== (this.barsAt!.get(el) ?? NO_BARS) && !isXmlSpaceOnly(t)) {
            const kids = this.smallCapsOf(this.textDecor(ctx.ws.treatment !== 'preserve' ? this.punctuationSpacing(t, ctx) : [t], ctx, el), ctx);
            items.push({ v: { type: 'inline', changeBars: cb, children: kids } as LInline, block: false });
          } else if (t) items.push({ v: t, block: false });
        } else if (n.nodeType === 1) {
          // 段をまたぐブロックは、本文の幅で組む。その中の要素は段組の外と同じ
          const span = ctx.spanW !== undefined && this.attr(n as XEl, 'span') === 'all';
          const { spanW, ...rest } = ctx;
          const c = spanW === undefined ? ctx : span ? { ...rest, width: spanW, cbW: spanW } : rest;
          // 子の lh の基準 (子の行の高さ) を、次の兄弟に持ち越さない
          const lh = this.lenLh;
          // element と同じ (入れ子の要素の段ごとに、element の呼び出しの枠を積まないように)
          const prevEl = this.curEl;
          this.curEl = n as XEl;
          let out: Item[];
          try {
            out = this.element0(n as XEl, c as Ctx);
            if (out.length) out = this.afterElement(n as XEl, c as Ctx, out);
          } finally {
            this.curEl = prevEl;
            this.lenLh = lh;
          }
          this.markElementOut(n as XEl, out);
          for (const r of out) items.push(r);
        }
      }
      // 隣り合う文字列を連結
      const merged: Item[] = [];
      for (const it of items) {
        const last = merged[merged.length - 1];
        if (typeof it.v === 'string' && last && typeof last.v === 'string') last.v += it.v;
        else merged.push({ ...it });
      }
      const hasBlock = merged.some((i) => i.block);
      const out: Array<LBlockLevel | LInlineLevel> = [];
      merged.forEach((it, k) => {
        if (typeof it.v === 'string' && ctx.ws.treatment !== 'preserve') {
          let t = it.v;
          const prev = merged[k - 1];
          const next = merged[k + 1];
          if ((edgeTrim && k === 0) || (hasBlock && prev?.block)) t = t.replace(/^ /, '');
          if ((edgeTrim && k === merged.length - 1) || (hasBlock && next?.block)) t = t.replace(/ $/, '');
          // ブロックの隣の、空白だけの文字列は消す (XML の空白だけ。改行しない空白 U+00A0 などは中身として残す)。
          // inline と inline の間の空白は、子にブロックがあっても語の間の空白として残す (§7.16.8・§7.16.12)
          if (hasBlock && isXmlSpaceOnly(t) && (!prev || prev.block || !next || next.block)) t = '';
          if (t) pushAll(out, this.smallCapsOf(this.textDecor(this.punctuationSpacing(t, ctx), ctx, el), ctx));
        } else if (typeof it.v === 'string') pushAll(out, this.smallCapsOf(this.textDecor([it.v], ctx, el), ctx));
        else out.push(it.v);
      });
      // 行の先頭・末尾の空白だけを消す (§7.16.8)。inline の中の空白は、inline の端でも残し、
      // 段落の端に来る inline の中のものだけをここで消す
      if (edgeTrim && ctx.ws.treatment !== 'preserve') {
        this.trimInlineEdge(out, 'start');
        this.trimInlineEdge(out, 'end');
      }
      return out;
    } finally {
      this.lenLh = lh0;
    }
  }

  /** font-variant="small-caps" の中の字の並びを、small caps の印を付けた inline に包む (LInline.smallCaps。HTML の font-variant と同じ受け皿) */
  private smallCapsOf(kids: LInlineLevel[], ctx: Ctx): LInlineLevel[] {
    return ctx.smallCaps ? [{ type: 'inline', smallCaps: 'small', children: kids } as LInline] : kids;
  }

  /** 段落の端 (最初または最後) にある inline の中の、端の空白を消す */
  private trimInlineEdge(list: Array<LBlockLevel | LInlineLevel>, side: 'start' | 'end') {
    let cur: Array<LBlockLevel | LInlineLevel> | undefined = list;
    while (cur && cur.length) {
      const k = side === 'start' ? 0 : cur.length - 1;
      const v = cur[k];
      if (typeof v === 'string') {
        const t = side === 'start' ? v.replace(/^ /, '') : v.replace(/ $/, '');
        if (t) cur[k] = t;
        else {
          cur.splice(k, 1);
          continue;
        }
        return;
      }
      // suppress-at-line-break="retain" の fo:character (§7.17.3) は、行の端でも消さない
      if ((v as { type: string }).type !== 'inline' || (v as LInline).suppressAtBreak === 'retain') return;
      cur = (v as LInline).children as Array<LBlockLevel | LInlineLevel>;
    }
  }

  /**
   * 文字列の空白・改行の整形 (§7.16.7 linefeed-treatment → §7.16.8 white-space-treatment → §7.16.12 white-space-collapse の順)。
   * ブロック境界 (先頭・末尾) の空白の除去は children() が行う。タブは空白 1 つとして扱う (字幅はフォントの空白)
   */
  private refineText(raw: string, ws: WhiteSpace): string {
    let t = raw.replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
    // 改行
    if (ws.linefeed === 'ignore') t = t.replace(/\n/g, '');
    else if (ws.linefeed === 'treat-as-space') t = t.replace(/\n/g, ' ');
    else if (ws.linefeed === 'treat-as-zero-width-space') t = t.replace(/\n/g, '\u200B');
    // 改行の前後の空白 (改行を残す場合に意味がある)
    if (ws.treatment === 'ignore') t = t.replace(/ /g, ''); // XML の空白 (U+0020・タブ・CR) は消す。NBSP は空白ではない
    else if (ws.treatment !== 'preserve') {
      if (ws.treatment === 'ignore-if-before-linefeed' || ws.treatment === 'ignore-if-surrounding-linefeed') t = t.replace(/ +\n/g, '\n');
      if (ws.treatment === 'ignore-if-after-linefeed' || ws.treatment === 'ignore-if-surrounding-linefeed') t = t.replace(/\n +/g, '\n');
    }
    // 連続する空白を 1 つに
    if (ws.collapse) t = t.replace(/ {2,}/g, ' ');
    return t;
  }

  /**
   * element0 の後の、要素の種類によらない処理 (element の呼び出しの枠を小さくするために分けた): 画像・fo:inline-container の行の中の揃えと、
   * fo:block・fo:table-caption のほか (blockElement が読む) の要素の relative-position (§7.13.5)
   */
  private afterElement(n: XEl, ctx: Ctx, out: Array<{ v: LBlockLevel | LInlineLevel; block: boolean }>): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    if (!this.isFo(n)) return out;
    const name = this.name(n);
    if (name === 'external-graphic' || name === 'instream-foreign-object' || name === 'inline-container') out = this.boxBaselineOut(n, ctx, out);
    if (name !== 'block' && name !== 'table-caption' && this.attr(n, 'relative-position') !== undefined) out = this.relativeOut(n, ctx, out);
    return out;
  }

  /**
   * 画像 (fo:external-graphic・fo:instream-foreign-object) と fo:inline-container の、行の中の揃え (alignment-baseline・alignment-adjust・
   * dominant-baseline。XSL 1.1 §7.14.1・§7.14.2・§7.14.5)。字でない領域のそろえる点は、既定で after-edge (箱の下端。§7.14.1 の auto)。
   * - 仕様モード: 箱を、揃えだけの行内の要素 (LInline.baselineAlign) で包む。箱の下端が包む要素の基線に乗るので、alignment-baseline の
   *   基線に箱の下端が来る。alignment-adjust の長さ・百分率は箱を上げ下げする。基線の名前は、画像なら画像の箱から作る基線の表
   *   (上端・中ほど・下端。LInline.baselineAlign.box) の位置を、fo:inline-container なら包む要素の書体の基線の表の位置を、そろえる点にする
   * - 互換モード: alignment-baseline の central・before-edge・after-edge は、箱の中央・上端・下端を字の中央・字面の上端・下端にそろえる
   *   (アンテナハウスの組み方。組版の alignmentBaseline。fo:inline-container は inlineContainer が読む)。alignment-adjust は仕様モードと同じ
   */
  private boxBaselineOut(n: XEl, ctx: Ctx, out: Array<{ v: LBlockLevel | LInlineLevel; block: boolean }>): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    if (out.length !== 1 || out[0].block || typeof out[0].v === 'string') return out;
    const v = out[0].v as LImage | LInlineContainer | LInline;
    const target = v.type === 'inline' && v.children.length === 1 && typeof v.children[0] !== 'string' ? v.children[0] : v;
    if (target.type !== 'image' && target.type !== 'inline-container') return out;
    if (!this.spec) {
      const ab = this.attr(n, 'alignment-baseline');
      if (target.type === 'image') {
        if (ab === 'central' || ab === 'middle') target.alignmentBaseline = 'central';
        else if (ab === 'before-edge' || ab === 'text-before-edge') target.alignmentBaseline = 'before-edge';
        else if (ab === 'after-edge' || ab === 'text-after-edge') target.alignmentBaseline = 'after-edge';
      }
    }
    const ba = this.baselineAlign(n, ctx);
    if (!ba) return out;
    if (!this.spec) {
      // 互換モード: alignment-baseline は箱の揃えで読んだので、alignment-adjust と dominant-baseline だけを包む
      delete ba.alignment;
      if (!Object.keys(ba).length) return out;
    } else {
      if (target.type === 'inline-container') delete target.alignmentBaseline;
      // そろえる点の既定は箱の下端 (§7.14.1 の auto)。包む要素の基線 (alignment-adjust の baseline) に、箱の下端が乗っている
      if (ba.alignment && ba.adjust === undefined) ba.adjust = 0;
    }
    // 画像 (どのモードでも): そろえる点を、画像の箱から作る基線の表で決める (LInline.baselineAlign.box)。alignment-adjust の百分率は、
    // 画像の高さに対する比 (§7.14.1 の <percentage>。行の高さに対する長さで読んだ値は捨てる)
    // 互換モードで、箱の揃え (alignmentBaseline) を付けた画像は、組版がもう画像を動かしているので、画像の箱から作る基線の表を使わない
    // (使うと、箱の下端が基線に乗っている前提で、揃えた分を打ち消す向きにずらしていた)。alignment-adjust・dominant-baseline は、揃えた位置からのずらし
    if (target.type === 'image' && !(!this.spec && (target as LImage).alignmentBaseline)) {
      ba.box = true;
      const aa = trimXmlOpt(this.attrInh(n, 'alignment-adjust'));
      const pm = aa && /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))%$/.exec(aa);
      if (pm && typeof ba.adjust === 'number') {
        delete ba.adjust;
        ba.adjustPct = Number(pm[1]) / 100;
      }
    }
    return [{ v: { type: 'inline', baselineAlign: ba, children: [v as LInlineLevel] } as LInline, block: false }];
  }

  /**
   * relative-position="relative" (XSL 1.1 §7.13.5) の、fo:block 以外の要素: ブロックの節は、組んだ後の箱を動かす (LBlock.relativeOffset。
   * ブロックでない節 (表・コンテナーなど) は、ずらしだけの無名のブロックで包む)。行内の節は、行を組んだ後で字・箱・枠を動かす
   * (TextStyle.relativeShift。行内の要素でないもの (字・画像) は、ずらしだけの行内の要素で包む)。どちらも前後の配置は変えない
   */
  private relativeOut(n: XEl, ctx: Ctx, out: Array<{ v: LBlockLevel | LInlineLevel; block: boolean }>): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    if (this.attr(n, 'relative-position') === undefined) return out;
    const rel = this.relativeOffsetOf(n, ctx);
    if (!rel || (!rel.x && !rel.y)) return out;
    if (this.zIndexOf(n) < 0) this.miss('z-index (relative-position)');
    const add = (o: { x: number; y: number } | undefined) => ({ x: rel.x + (o?.x ?? 0), y: rel.y + (o?.y ?? 0) });
    return out.map((o) => {
      const v = o.v;
      if (o.block) {
        if (typeof v !== 'string' && v.type === 'block') return { v: { ...v, relativeOffset: add((v as LBlock).relativeOffset) } as LBlock, block: true };
        return { v: { type: 'block', relativeOffset: rel, children: [v] } as LBlock, block: true };
      }
      if (typeof v !== 'string' && v.type === 'inline') return { v: { ...v, relativeShift: add((v as LInline).relativeShift) } as LInline, block: false };
      return { v: { type: 'inline', relativeShift: rel, children: [v as LInlineLevel] } as LInline, block: false };
    });
  }

  private element(n: XEl, ctx: Ctx): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    const prevEl = this.curEl;
    this.curEl = n;
    let out: Array<{ v: LBlockLevel | LInlineLevel; block: boolean }>;
    try {
      out = this.element0(n, ctx);
      if (out.length) out = this.afterElement(n, ctx, out);
    } finally {
      this.curEl = prevEl;
    }
    this.markElementOut(n, out);
    return out;
  }

  /** 要素から作った入力の節に、診断の場所とタグ付き PDF の構造の節の番号を付ける (element と、子の要素を読む children) */
  private markElementOut(n: XEl, out: Array<{ v: LBlockLevel | LInlineLevel; block: boolean }>): void {
    // 診断の場所: 要素から作った入力の節に、要素の行・列を結び付ける (中の要素から作った節は、それぞれの要素の場所を先に持つ)
    if (out.length) {
      const src = this.locate(n);
      for (const o of out) tagNodeSource(o.v, src);
    }
    // タグ付き PDF: 要素から作った入力の節に、要素の構造の節の番号を付ける (中の要素から作った節は、それぞれの要素の番号を先に持つ)
    if (this.sb && this.isFo(n)) for (const o of out) this.sb.tag(o.v, n);
  }

  /**
   * fo:block・fo:table-caption (element0)。element0 の case から分けた (入れ子の要素の段ごとに、element0 の大きなスタックフレームに
   * 中の case の分まで積まないように。深い入れ子で、スタックの小さい環境 (ブラウザーの worker など) の限りに早く当たる)
   */
  private blockElement(n: XEl, ctx: Ctx, tag: string): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    const one = (v: LBlockLevel | LInlineLevel, block: boolean) => [{ v, block }];
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    const box = this.boxStyle(n, c2, ctx);
    // 子が継承する indent = この block の内容端 (親の内容端 + margin + border + padding)
    const edge = (side: 'top' | 'right' | 'bottom' | 'left') =>
      ((box.margin as Record<string, number> | undefined)?.[side] ?? 0) + ((box.padding as Record<string, number> | undefined)?.[side] ?? 0) + ((box.border as Record<string, { width: number } | undefined> | undefined)?.[side]?.width ?? 0);
    const c3: Ctx = { ...c2, startIndent: ctx.startIndent + edge(this.phys('start', ctx.wm, ctx.rtl)), endIndent: ctx.endIndent + edge(this.phys('end', ctx.wm, ctx.rtl)) };
    // 子の包含ブロックの幅 = このブロックの内容の幅
    const cbw = box.width ?? (this.cbW(ctx) !== undefined ? Math.max(this.cbW(ctx)! - edge(this.phys('start', ctx.wm, ctx.rtl)) - edge(this.phys('end', ctx.wm, ctx.rtl)), 0) : undefined);
    if (cbw !== undefined) c3.cbW = cbw;
    // 子の包含ブロックの高さ: このブロックの高さの指定があればその値。無ければ百分率は auto
    c3.cbH = box.height;
    if (box.width !== undefined && c3.wm === 'horizontal-tb') c3.width = box.width;
    // ドロップキャップの性質 (axf:initial-letters-*。継承される) を、子へ渡す
    const ilInh = this.initialLettersInherited(n, ctx);
    if (ilInh) c3.initialLetters = ilInh;
    this.report.counts.blocks++;
    const blk: LBlock = { type: 'block', ...this.idOf(n), ...style, ...box, children: this.children(n, c3) };
    // 行グリッド (axf:baseline-grid。HTML の -ah-baseline-grid と同じ受け皿)
    const grid = this.baselineGridOf(n);
    if (grid) blk.baselineGrid = grid;
    // fo:initial-property-set (§6.6.4): 最初の行の書式
    const ips = this.els(n).find((e) => this.isFo(e) && this.name(e) === 'initial-property-set');
    if (ips) this.firstLineOf(blk, ips, c3);
    // ドロップキャップ (アンテナハウスの拡張 axf:initial-letters)
    if (tag === 'block') this.initialLettersOf(n, blk, c3);
    const clr = this.clearOf(n);
    if (clr) blk.clear = clr;
    // relative-position (§7.13.5): 組んだ箱をずらす。縦書きの箱と、負の z-index (背面に置く) は、組版に受け皿が無いので報告する
    // (ずらしは物理の向き (left・top。§7.6.2〜§7.6.5) なので、縦書きでもそのまま動かす。組版の relativeOffset が書字方向に直す)
    const rel = this.relativeOffsetOf(n, c2);
    if (rel) {
      if (rel.x || rel.y) blk.relativeOffset = rel;
      if (this.zIndexOf(n) < 0) this.miss('z-index (relative-position)');
    }
    // 互換モード: 中身の無いブロック (空白だけ。枠・背景・寸法も無い) の space-before は、次のブロックの
    // space-before と重ならずに足し合わさる。その高さの空のブロックにする
    const bAxis = this.phys('before', ctx.wm, ctx.rtl);
    const sb = (box.margin as Record<string, number> | undefined)?.[bAxis];
    if (!this.spec && sb && sb > 0 && !blk.children.length && !box.border && !box.padding && !box.backgroundColor && box.width === undefined && box.height === undefined && !blk.id && ctx.wm === 'horizontal-tb') {
      const { [bAxis]: _drop, ...restM } = box.margin as Record<string, number>;
      void _drop;
      const spacer: LBlock = { type: 'block', ...style, ...box, margin: restM, height: sb, ...(clr ? { clear: clr } : {}), children: [] };
      delete spacer.retainSpaceBefore;
      return one(spacer, true);
    }
    const ban = this.annotation(n, c3);
    if (ban) blk.annotation = ban;
    // axf:outline-level: しおりの項目にする (飛び先の id が無ければ付ける)
    const ol = parseInt(this.attr(n, 'axf:outline-level') ?? '', 10);
    // fo:static-content の中のしおりは作らない (未対応として報告する)。static-content はページのマスターごとに読み直し、
    // 中の id はページに記録しないので、作るとしおりが重なり、どれも飛び先の無いしおりになる。全ページに出る内容の
    // どのページを指すかは、XSL-FO の仕様にもアンテナハウスの公開の説明にも見当たらない
    if (Number.isFinite(ol) && ol > 0 && ctx.inStatic) this.miss(msg('axf:outline-level (fo:static-content の中)', 'axf:outline-level (in fo:static-content)'));
    else if (Number.isFinite(ol) && ol > 0) {
      blk.id ??= `kumiori-outline-${this.scoped(++this.outlineSeq)}`;
      const title = this.attr(n, 'axf:outline-title') ?? trimXml((n.textContent ?? '').replace(/[\t\n\r ]+/g, ' '));
      this.outlines.push({ level: ol, title, id: blk.id, group: this.attr(n, 'axf:outline-group') });
    }
    return one(blk, true);
  }

  /** fo:inline・fo:bidi-override・fo:basic-link・fo:wrapper (element0。blockElement と同じく、element0 の case から分けた) */
  /**
   * fo:multi-properties (XSL 1.1 §6.9.6): 子は fo:multi-property-set の並びと、最後の fo:wrapper。active-state (§7.23.1) の合う
   * fo:multi-property-set のプロパティを、fo:wrapper に重ねて組む。印刷のページで合う状態は link (まだ訪れていないリンクの中) だけ:
   * fo:basic-link の中なら active-state="link" の組を重ねる。visited・active・hover・focus は、画面で操作したときの状態なので重ねない
   */
  private multiProperties(n: XEl, ctx: Ctx): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    const kids = this.els(n).filter((c) => this.isFo(c));
    const sets = kids.filter((c) => this.name(c) === 'multi-property-set');
    const wrapper = kids.find((c) => this.name(c) === 'wrapper');
    let inLink = false;
    for (let p = this.parents.get(n); p && !inLink; p = this.parents.get(p)) inLink = this.isFo(p) && this.name(p) === 'basic-link';
    const chosen = inLink ? sets.filter((c) => trimXml(this.attr(c, 'active-state') ?? '') === 'link') : [];
    for (const c of sets) if (!chosen.includes(c)) this.markAllAsked(c);
    if (!wrapper) return [];
    let c2 = ctx;
    let style: TextStyle = {};
    for (const c of chosen) {
      this.markAsked(c, 'active-state');
      const r = this.textStyle(c, c2);
      style = { ...style, ...r.style };
      c2 = r.ctx;
    }
    const inner = this.element(wrapper, c2);
    if (!Object.keys(style).length) return inner;
    const vs = inner.map((o) => o.v);
    return inner.some((o) => o.block) ? [{ v: { type: 'block', ...style, children: vs } as LBlock, block: true }] : [{ v: { type: 'inline', ...style, children: vs as LInlineLevel[] } as LInline, block: false }];
  }

  private inlineElement(n: XEl, ctx: Ctx, tag: string): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    const one = (v: LBlockLevel | LInlineLevel, block: boolean) => [{ v, block }];
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    // axf:text-combine-horizontal="all" (アンテナハウスの拡張。製品の説明: 字だけから成る要素の全体を縦中横にする。縦書きのときだけ):
    // 中身が字だけなら、その全体を 1 つの縦中横にする (CSS の text-combine-upright: all と同じ受け皿。1em に収める)
    if (trimXmlOpt(this.attr(n, 'axf:text-combine-horizontal'))?.toLowerCase() === 'all' && c2.wm !== 'horizontal-tb' && tag !== 'basic-link' && this.els(n).length === 0) {
      const text = trimXml((n.textContent ?? '').replace(/[\t\n\r ]+/g, ' '));
      if (text) {
        const tcy: LInlineLevel = { type: 'tate-chu-yoko', text, fit: true };
        const id = this.idOf(n);
        return one(Object.keys(style).length || Object.keys(id).length ? ({ type: 'inline', ...id, ...style, children: [tcy] } as LInline) : tcy, false);
      }
    }
    const kids = this.children(n, c2, false);
    const blockish = kids.some((k) => typeof k !== 'string' && ['block', 'table', 'block-container', 'float'].includes((k as { type: string }).type));
    const link = tag === 'basic-link' ? this.linkOf(n) : undefined;
    if (blockish) {
      this.trimInlineEdge(kids, 'start');
      this.trimInlineEdge(kids, 'end');
    }
    // ブロックを含む fo:inline は、割注にしない (割注の 2 行の中にブロックは置けない)。指定を読まなかったことを知らせる
    if (blockish && tag === 'inline' && this.kumioriAttr(n, 'warichu') === 'auto') this.miss(msg('kumiori:warichu (ブロックを含む fo:inline)', 'kumiori:warichu (fo:inline containing blocks)'));
    if (blockish) return one({ type: 'block', ...this.idOf(n), ...style, ...(link ? { link } : {}), children: kids } as LBlock, true);
    const bg = c2.hidden ? undefined : this.color(this.attr(n, 'background-color'));
    const inl: LInline = { type: 'inline', ...this.idOf(n), ...style, children: kids as LInlineLevel[] };
    const wari = tag === 'inline' ? this.warichuOf(n) : undefined;
    if (wari) inl.warichu = wari;
    // 割注の中の字でない箱 (画像・fo:inline-container など) は組まない (warichu.ts の dropWarichuBoxes)。知らせる
    if (wari && dropWarichuBoxes(inl.children)) this.miss(msg('割注の中の文字でないボックス (画像・fo:inline-container など)', 'non-character boxes in warichu (images, fo:inline-container, etc.)'));
    // index-key の付いた行内の要素がページをまたぐとき、領域のあるページすべてを引く (§6.10.6)。行内の id の記録は最初の字の
    // ページだけなので、中身の終わりに目印 (幅の無い行内の箱) を置いて、最後のページを引けるようにする
    // 中身の無いもの (索引の位置だけを示す fo:wrapper) は、領域を作らない目印
    const ie = this.indexEls.get(n);
    if (ie && !kids.length) ie.point = true;
    else if (ie && !ie.range) {
      ie.endId ??= `${ie.id}-kumiori-index-end`;
      inl.children.push({ type: 'inline', id: ie.endId, children: [] });
    }
    if (bg) inl.backgroundColor = bg;
    // unicode-bidi (embed・bidi-override。§7.29.6): 中身の前後に双方向の制御文字を入れたものとして並べる (§5.8)
    const ub = this.attr(n, 'unicode-bidi');
    if (ub === 'embed' || ub === 'bidi-override') inl.unicodeBidi = ub;
    // 文字を囲む罫線・余白
    const ib = this.border(n, c2);
    const ip = this.padding(n, c2);
    if (ib) inl.border = ib;
    if (ip) inl.padding = ip;
    // 背景の色は padding の矩形までに塗る (XSL 1.1 §4.9.4。ブロックの背景と同じく、罫線の下が見える箱だけ)
    this.clipBackground(inl);
    // 角丸 (axf:border-radius="水平半径 垂直半径"。ブロックと同じ書き方)
    const ir = this.borderRadiusAttr(n)?.split(/[\t\n\r ]+/).map((v) => this.len(v, c2.fontSize));
    if (ir?.[0] !== undefined && ir[0] > 0) inl.borderRadius = { rx: ir[0], ry: ir[1] ?? ir[0] };
    // 行の進む方向の外側の空き: space-start・space-end (§7.12.5・§7.12.6)。無ければ、その辺の margin (§7.11.4 の対応)
    {
      const sSide = this.phys('start', c2.wm, c2.rtl);
      const eSide = this.phys('end', c2.wm, c2.rtl);
      const sp = (rel: 'start' | 'end', side: string) =>
        this.len(this.attrOpt(n, `space-${rel}`) ?? this.attr(n, `margin-${side}`), c2.fontSize, this.cbW(ctx));
      const ms = sp('start', sSide);
      const me = sp('end', eSide);
      if (ms || me) inl.inlineMargin = { ...(ms ? { start: ms } : {}), ...(me ? { end: me } : {}) };
    }
    // inline の keep-together (略記を含む) は within-line: 行の途中で分割しない
    if (this.keepOf(n, 'keep-together', ['line', ''])) inl.noBreak = inl.keepWithinLine = true;
    const ipd = this.len(this.attr(n, 'inline-progression-dimension.optimum') ?? this.attr(n, 'inline-progression-dimension'), c2.fontSize, ctx.width);
    if (ipd !== undefined && ipd > 0 && c2.wm === ctx.wm) inl.width = ipd;
    if (link) inl.link = link;
    const an = this.annotation(n, c2);
    if (an) inl.annotation = an;
    const shift = this.baselineShiftOf(n, ctx, c2.fontSize);
    if (shift !== undefined) inl.baselineShift = shift;
    const ba = this.baselineAlign(n, c2);
    if (ba) inl.baselineAlign = ba;
    return one(inl, false);
  }

  /**
   * 行内の要素の基線の揃え (alignment-baseline・alignment-adjust・dominant-baseline。XSL 1.1 §7.14.1・§7.14.2・§7.14.5。どれも継承しない)。
   * 組版は横書きの行で使う (LInline.baselineAlign)。auto・baseline・use-script・no-change は、書かないのと同じ (use-script は、script を読まないので
   * auto と同じ)。alignment-adjust の百分率は、この要素の line-height に対する値
   */
  private baselineAlign(n: XEl, c2: Ctx): LInline['baselineAlign'] {
    const names = new Set(['alphabetic', 'ideographic', 'hanging', 'mathematical', 'central', 'middle', 'text-before-edge', 'text-after-edge', 'before-edge', 'after-edge']);
    const out: NonNullable<LInline['baselineAlign']> = {};
    const ab = trimXmlOpt(this.attrInh(n, 'alignment-baseline'));
    if (ab !== undefined && ab !== 'auto' && ab !== 'baseline') {
      if (names.has(ab)) out.alignment = ab as BaselineName;
      else this.miss(`alignment-baseline="${ab.slice(0, 20)}"`);
    }
    const aa = trimXmlOpt(this.attrInh(n, 'alignment-adjust'));
    if (aa !== undefined && aa !== 'auto') {
      if (aa === 'baseline') out.adjust = 0;
      else if (names.has(aa)) out.adjust = aa as BaselineName;
      else {
        const v = this.len(aa, c2.fontSize, this.lineHeightOf(c2));
        if (v !== undefined) out.adjust = v;
        else this.miss(`alignment-adjust="${aa.slice(0, 20)}"`);
      }
    }
    const db = trimXmlOpt(this.attrInh(n, 'dominant-baseline'));
    // use-script (§7.14.5): 用字 (script。auto は中身の字) の基線を、主な基線にする
    if (db === 'use-script') {
      const sc = trimXmlOpt(this.attrInh(n, 'script'));
      const sb = sc && sc !== 'auto' && sc !== 'none' ? scriptTagBaseline(sc) : scriptBaseline(trimXml(n.textContent ?? ''));
      if (sb !== 'alphabetic') out.dominant = sb;
    } else if (db !== undefined && db !== 'auto' && db !== 'no-change') {
      if (db === 'reset-size' || (names.has(db) && db !== 'before-edge' && db !== 'after-edge')) out.dominant = db as BaselineName | 'reset-size';
      else this.miss(`dominant-baseline="${db.slice(0, 20)}"`);
    }
    // fo:character の alignment-baseline の auto (§7.14.2): 字の用字の基線 (和字・漢字は ideographic、デーヴァナーガリーなどは hanging)。
    // 基線の表を決め直したとき (dominant-baseline) だけ動きが変わる (親の表のままなら、同じ名前の基線どうしで動かない) ので、そのときだけ付ける
    if (out.alignment === undefined && out.dominant !== undefined && this.name(n) === 'character' && (ab === undefined || ab === 'auto')) {
      const sb = scriptBaseline(n.getAttribute?.('character') ?? '');
      if (sb !== 'alphabetic') out.alignment = sb;
    }
    return Object.keys(out).length ? out : undefined;
  }

  private element0(n: XEl, ctx: Ctx): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    // アンテナハウスの自動脚注番号: 参照側の axf:footnote-number は脚注の自動連番 (footnote() で扱う)、本体の citation は番号に置き換わる
    const axf = n.nodeName.startsWith('axf:') ? this.name(n) : '';
    if (axf === 'footnote-number') return [];
    if (axf === 'footnote-number-citation') return [{ v: { type: 'footnote-citation' }, block: false }];
    // フォーム: axf:form は送り先を中の欄へ伝えるだけの入れ物、axf:form-field は行内の欄
    if (axf === 'form') {
      const saved = this.form;
      const url = this.attr(n, 'external-destination');
      // axf:form・axf:form-field の属性は、接頭辞の無い名前でも読む (formField の注を参照)
      const method = this.attr(n, 'axf:field-submit-method') ?? this.attr(n, 'field-submit-method');
      // 送り先の URL も、リンクと同じ決まりでスキームを見る (スキームの無い相対の送り先は、そのまま)
      const dest = url ? this.allowedSubmitUrl(urlFunctionBody(url, 'any') ?? url) : undefined;
      this.form = { ...(dest ? { url: dest } : {}), ...(method === 'get' || method === 'post' ? { method } : {}) };
      const kids = this.children(n, ctx);
      this.form = saved;
      return kids.map((v) => ({ v, block: typeof v !== 'string' && ['block', 'table', 'block-container', 'float'].includes((v as { type: string }).type) }));
    }
    if (axf === 'form-field') return [{ v: this.formField(n, ctx), block: false }];
    if (axf === 'ruby') return this.axfRuby(n, ctx);
    if (!this.isFo(n)) {
      this.missElement(n, `${n.nodeName}`);
      return [];
    }
    const tag = this.name(n);
    const one = (v: LBlockLevel | LInlineLevel, block: boolean) => [{ v, block }];
    // fo:folio-prefix・fo:folio-suffix の中身は字と行内の要素で、ページ番号 (fo:page-number・fo:page-number-citation・-last) は置けない
    // (XSL 1.1 §6.6.13・§6.6.14 の Contents)。ページ番号を読むと、その前後にまた中身を付けることになり終わらないので、読まずに報告する。
    // ブロックの要素は、行内の領域の中に置けないので、同じく読まずに報告する
    if (this.inFolio && /^(page-number|page-number-citation|page-number-citation-last|block|block-container|table|table-and-caption|list-block|float|footnote|marker|retrieve-marker)$/.test(tag)) {
      this.missElement(n, msg(`fo:${tag} (${this.inFolio} の中)`, `fo:${tag} (in ${this.inFolio})`));
      return [];
    }
    // relative-position="relative" (§7.13.5): fo:block は blockElement、ほかの要素は relativeOut がずらす (縦書きも)
    switch (tag) {
      // 表の見出し (table-caption) は、自身の書式 (文字の大きさ・揃え・余白) を持つブロックとして組む
      case 'table-caption':
      case 'block':
        return this.blockElement(n, ctx, tag);
      case 'inline':
      case 'bidi-override':
      case 'basic-link':
      case 'wrapper':
        return this.inlineElement(n, ctx, tag);
      case 'character':
        // (呼び出しの枠を小さくするために、別の関数にする)
        return one(this.character(n, ctx), false);
      case 'inline-container':
        return this.inlineContainer(n, ctx);
      case 'index-page-citation-list':
        return one(this.indexCitationList(n, ctx), false);
      case 'index-range-begin': {
        // fo:index-range-begin には、id と index-key の両方が要る (§6.10.4)
        // 領域を作らない (同じ節) ので、id の位置を記録するだけの、幅の無い目印にする
        const id = this.attr(n, 'id');
        if (!id || !n.hasAttribute?.('index-key')) {
          this.miss(msg('fo:index-range-begin (id と index-key が要る)', 'fo:index-range-begin (id and index-key are required)'));
          return [];
        }
        const e = this.indexEntryOf(n, this.attr(n, 'index-key') ?? '', id);
        e.range = true;
        e.point = true;
        if (!this.indexRanges.has(id)) {
          this.indexRanges.set(id, e);
          this.rangeLog?.push(['open', id, e]);
        }
        return one({ type: 'inline', id: e.id, children: [] } as LInline, false);
      }
      case 'index-range-end': {
        // 組になるのは、ref-id が id と同じ fo:index-range-begin で、文書の中で前にあるもの。無ければ
        // 誤りで、その fo:index-range-end を無視して続ける (§6.10.5)
        let endId = this.indexEnds.get(n);
        if (endId === undefined) {
          const b = this.indexRanges.get(this.attr(n, 'ref-id') ?? '');
          if (!b || b.endId !== undefined) {
            this.note(msg(`fo:index-range-end ref-id="${this.attr(n, 'ref-id') ?? ''}" と組になる fo:index-range-begin がありません (無視します)`, `fo:index-range-end ref-id="${this.attr(n, 'ref-id') ?? ''}" has no matching fo:index-range-begin (ignored)`));
            return [];
          }
          endId = b.endId = `${b.id}-kumiori-index-end`;
          this.rangeLog?.push(['close', this.attr(n, 'ref-id') ?? '']);
          this.indexEnds.set(n, endId);
        }
        return one({ type: 'inline', id: endId, children: [] } as LInline, false);
      }
      case 'leader': {
        const ld = this.leader(n, ctx);
        // baseline-shift (§6.6.9 の性質の一覧にある。§7.14.3): リーダーを、上げ下げする行内の箱で包む
        const shift = this.baselineShiftOf(n, ctx, ld.fontSize ?? ctx.fontSize);
        return one(shift !== undefined ? ({ type: 'inline', baselineShift: shift, children: [ld] } as LInline) : ld, false);
      }
      case 'page-number': {
        // static-content の中は、ページごとに置き換える印。本文の中は、その場所 (印を付けた行内) のページ番号の参照にする (XSL 1.1 §6.6.10:
        // 本文の fo:page-number は、それを含むページの番号)
        // 要素自身の字の書式 (color・font-weight など。§6.6.10 の共通フォント特性) は、page-number-citation と同じく行内の箱で当てる
        // 番号の前後には、この page-sequence の fo:folio-prefix・fo:folio-suffix の中身を付ける (§6.6.10)
        const { style, ctx: c2 } = this.textStyle(n, ctx);
        if (ctx.inStatic) {
          const parts = this.withFolio('{pageNumber}', ctx.seqEl, c2);
          return one(Object.keys(style).length || parts ? ({ type: 'inline', ...style, children: parts ?? ['{pageNumber}'] } as LInline) : '{pageNumber}', false);
        }
        const pid = `kumiori-page-number-${this.scoped(++this.pageNumberSeq)}`;
        const cit: LPageNumberCitation = { type: 'page-number-citation', refId: pid };
        return one({ type: 'inline', id: pid, ...style, children: this.withFolio(cit, ctx.seqEl, c2) ?? [cit] } as LInlineLevel, false);
      }
      case 'page-number-citation':
      case 'page-number-citation-last':
        // 入れ子の深い文書を小さいスタックで組めるように、要素ごとの読みは別の関数にする (この関数の呼び出しの枠を大きくしない)
        return one(this.pageNumberCitation(n, ctx, tag), false);
      case 'scaling-value-citation':
        // 入れ子の深い文書を小さいスタックで組めるように、要素ごとの読みは別の関数にする (この関数の呼び出しの枠を大きくしない)
        return one(this.scalingValueCitation(n, ctx), false);
      case 'external-graphic':
      case 'instream-foreign-object': {
        // 数式 (MathML) は、行内の要素 (上付き・下付き・分数の箱など) に組み替えて、本文と同じ書体で組む
        const fr = tag === 'instream-foreign-object' ? this.foreignRoot(n) : this.externalMath(n);
        const math = fr && this.name(fr) === 'math' ? fr : undefined;
        // visibility (§7.30.17): 画像・数式そのものの指定が親と違うときは、字の色 (見えないときは transparent) を持つ行内の箱で包む
        // (画像は、字の色が transparent なら描かない)
        const hid = this.hiddenOf(n, ctx.hidden);
        const shown = (v: LInlineLevel): LInlineLevel => (hid === !!ctx.hidden ? v : ({ type: 'inline', color: hid ? 'transparent' : (ctx.color ?? '#000000'), children: [v] } as LInline));
        if (math) {
          // 数式の図形は、周りの字の色で描く (mathcolor があれば、その中はその色)
          this.foMath.mathColor = ctx.color ?? '#000000';
          // 字の大きさ・色は、instream-foreign-object・external-graphic の font-size・color も見る
          if (this.opts.mathFont) return one(shown(this.mathFormula(math, this.textStyle(n, ctx).ctx, n)), false);
          return one(shown(this.foMath.mathml(math, ctx.fontSize, ctx.width)), false);
        }
        return one(shown(this.image(n, hid === !!ctx.hidden ? ctx : { ...ctx, hidden: hid }, tag === 'external-graphic')), false);
      }
      case 'block-container':
        return this.withClear(n, one(this.blockContainer(n, ctx), true));
      case 'float': {
        // float="none" (初期値) は、浮動しない普通のブロックにする (§7.19.2 の float の none の説明)。互換モードは start の浮動
        // アンテナハウスのフロートの拡張 (axf:float-x・-y が none でない) で浮かせるものは、float="none" でも浮かせる
        const ahf = this.ahFloatFloats(n);
        if (this.spec && (this.attr(n, 'float') ?? 'none') === 'none' && !ahf) return this.children(n, this.textStyle(n, ctx).ctx).map((v) => ({ v, block: true }));
        return one(this.float(n, ctx), true);
      }
      case 'footnote':
        return one(this.footnote(n, ctx), false);
      case 'marker': {
        // fo:marker の中の fo:marker: fo:marker は fo:flow の子孫で、fo:marker の子孫であってはならない (XSL 1.1 §6.13.5 の Constraints)。
        // 読むと、外の marker を取り出すたびに中の marker が増えるので、読まずに読み込みの報告に数える
        if (this.inMarker) {
          this.missElement(n, msg('fo:marker (fo:marker の中)', 'fo:marker (in fo:marker)'));
          return [];
        }
        return one(this.marker(n, ctx), true);
      }
      case 'retrieve-marker': {
        // fo:marker の中の fo:retrieve-marker: fo:retrieve-marker は fo:static-content の子孫に限られ (XSL 1.1 §6.13.6 の Constraints)、
        // fo:marker は fo:flow の子孫に限られる (§6.13.5) ので、fo:marker の中には置けない。読むと、取り出した中身がまた marker を
        // 取り出すことになり終わらないので、読まずに読み込みの報告に数える
        if (this.inMarker) {
          this.missElement(n, msg('fo:retrieve-marker (fo:marker の中)', 'fo:retrieve-marker (in fo:marker)'));
          return [];
        }
        const pos = this.attr(n, 'retrieve-position') ?? 'first-starting-within-page';
        const bd = this.attr(n, 'retrieve-boundary') ?? 'page-sequence';
        const r: LRetrieveMarker = { type: 'retrieve-marker', className: this.attr(n, 'retrieve-class-name') ?? '' };
        if (pos === 'first-starting-within-page' || pos === 'first-including-carryover' || pos === 'last-starting-within-page' || pos === 'last-ending-within-page') r.position = pos;
        if (bd === 'page' || bd === 'page-sequence' || bd === 'document') r.boundary = bd;
        this.retrieves.push({ r, ctx });
        return one(r, true);
      }
      case 'initial-property-set':
        // fo:block の子は、ブロックを読む所で最初の行の書式にする (firstLineOf)。ほかの所には置けない (§6.6.4: fo:block の最初の行の書式)
        if (this.parents.get(n) && this.isFo(this.parents.get(n)!) && this.name(this.parents.get(n)!) === 'block') return [];
        this.missElement(n, msg('fo:initial-property-set (fo:block の子でない)', 'fo:initial-property-set (not a child of fo:block)'));
        return [];
      case 'change-bar-begin':
      case 'change-bar-end':
        // 変更バーの範囲は、先に文書の順にたどって決めてある (prepareChangeBars)。ここでは何も作らない
        return [];
      case 'retrieve-table-marker': {
        // fo:retrieve-table-marker は fo:table-header・fo:table-footer の子孫に限る (XSL 1.1 §6.13.7 の Constraints)。fo:marker の中にも置けない (§6.13.5)
        if (this.inMarker || !this.inTableHF) {
          this.miss(this.inMarker ? msg('fo:retrieve-table-marker (fo:marker の中)', 'fo:retrieve-table-marker (in fo:marker)') : msg('fo:retrieve-table-marker (fo:table-header・fo:table-footer の外)', 'fo:retrieve-table-marker (outside fo:table-header and fo:table-footer)'));
          return [];
        }
        const pos = this.attr(n, 'retrieve-position-within-table') ?? 'first-starting';
        const bd = this.attr(n, 'retrieve-boundary-within-table') ?? 'table';
        const r: LRetrieveTableMarker = { type: 'retrieve-table-marker', className: this.attr(n, 'retrieve-class-name') ?? '' };
        if (pos === 'first-starting' || pos === 'first-including-carryover' || pos === 'last-starting' || pos === 'last-ending') r.position = pos;
        else this.miss(`retrieve-position-within-table="${pos}"`);
        if (bd === 'table' || bd === 'table-fragment' || bd === 'page') r.boundary = bd;
        else this.miss(`retrieve-boundary-within-table="${bd}"`);
        this.retrieves.push({ r, ctx });
        return one(r, true);
      }
      case 'table-and-caption':
        return this.withClear(n, this.tableAndCaption(n, ctx));
      case 'table':
      case 'list-block': {
        // clear (§7.19.1): 表とリストも、その側の fo:float の下まで下げる (組版の表の clear。LTable.clear)
        const clr = this.clearOf(n);
        const t = tag === 'table' ? this.table(n, ctx) : this.listBlock(n, ctx);
        if (clr) t.clear = clr;
        return one(t, true);
      }
      case 'multi-switch':
        // (呼び出しの枠を小さくするために、別の関数にする)
        return this.multiSwitch(n, ctx);
      case 'multi-toggle':
        // fo:multi-toggle (§6.9.5): 中身のエリアを返す。押して fo:multi-case を切り替えるのは対話的な処理系だけなので、印刷では fo:wrapper と同じ
        // (switch-to は、切り替え先の指定なので読まない)
        this.markAsked(n, 'switch-to');
        return this.inlineElement(n, ctx, 'wrapper');
      case 'multi-properties':
        return this.multiProperties(n, ctx);
      default:
        this.miss(`fo:${tag}`);
        this.reported.add(n);
        return this.children(n, ctx).map((v) => ({ v, block: typeof v !== 'string' && (v as { type: string }).type === 'block' }));
    }
  }

  // ── 数式 (数式用の書体 (MATH 表) で組む。書体が無いときの後備は foMathFallback.ts) ──
  /**
   * 数式を、数式用の書体の MATH 表の値で組み (mathLayout)、字の輪郭の SVG の画像にする。
   * 画像の下端を、数式の基線から下の深さだけ、行の基線より下げる
   */
  private mathFormula(math: XEl, ctx: Ctx, el?: XEl): LInlineLevel {
    const r = layoutMathML(math as unknown as MNode, {
      font: this.opts.mathFont!,
      fallback: this.opts.mathFallback,
      ...(this.opts.mathFamily ? { family: this.opts.mathFamily } : {}),
      compat: this.spec ? 'spec' : 'antenna',
      size: ctx.fontSize,
      lineWidth: ctx.width,
      color: toCss(ctx.color ?? '#000000'),
      parseColor: (v) => {
        const c = this.color(v);
        return c ? toCss(c) : undefined;
      },
    });
    // 1 つの数式で描く字の数の上限 (mathLayout.ts の MAX_MATH_GLYPHS) を超えて、超えた分の字を描かなかったときは、報告する
    if (r.truncated) this.miss(msg('数式の文字の数が上限を超えたので、超えた分の文字を描画しません', 'the number of characters in the formula exceeds the limit; the excess characters are not drawn'));
    const src = `data:image/svg+xml;base64,${utf8Base64(r.svg)}`;
    this.addImage(src);
    const r2 = (v: number) => Math.round(v * 100) / 100;
    // content-width / content-height (§7.15.3・§7.15.4): 数式の図形を、縦横の比を保って (scaling の既定 uniform) その大きさに拡大縮小する。
    // 百分率は数式本来の大きさに対する倍率。auto・scale-to-fit などは本来の大きさのまま
    const s = el ? this.mathScale(el, ctx, r.width, r.ascent + r.descent) : 1;
    const img: LImage = { type: 'image', src, width: r2(r.width * s), height: r2((r.ascent + r.descent) * s) };
    return r.descent > 0 ? { type: 'inline', baselineShift: -r2(r.descent * s), children: [img] } : img;
  }

  /** 数式の図形の拡大縮小の倍率 (content-width を先に見て、無ければ content-height) */
  private mathScale(el: XEl, ctx: Ctx, w: number, h: number): number {
    const one = (v: string | undefined, base: number) => {
      const t = trimXmlOpt(v);
      if (!t || /^(auto|scale-to-fit|scale-down-to-fit|scale-up-to-fit)$/.test(t) || !(base > 0)) return undefined;
      if (/^(?:\d+(?:\.\d+)?|\.\d+)%$/.test(t)) return parseFloat(t) / 100;
      const len = this.len(t, ctx.fontSize, ctx.width);
      return len !== undefined && len > 0 ? len / base : undefined;
    };
    return one(this.attr(el, 'content-width'), w) ?? one(this.attr(el, 'content-height'), h) ?? 1;
  }

  /** いま中にいる axf:form の送り先 */
  private form?: { url?: string; method?: 'get' | 'post' };
  private fieldSeq = 0;

  /**
   * axf:form-field: 罫線・余白・大きさを持つ行内の箱 (中身は空) と、PDF のフォームの欄。
   * 欄の性質は、axf:field-type・axf:field-name など axf: の付いた名前 (アンテナハウスの公開の説明での性質の名前) と、接頭辞の無い名前
   * (field-type・field-name・action-type。説明の書き方の例と V6 の見本は、axf:form・axf:form-field の上にこの形で書く) のどちらでも読む。
   * どちらも axf: の要素の属性 = 作成者が拡張と分かって書いたものなので、互換の指定によらない。両方あれば axf: の付いた方。
   * 参照: https://www.antenna.co.jp/AHF/help/ja/ahf-ext.html の「フォーム」(フォームフィールド・フォームアクション)。
   * スクリプトの動作 (axf:form-field-event・action-type="javascript") は PDF に書かない (読まずに報告する)
   */
  private formField(n: XEl, ctx: Ctx): LInlineContainer {
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    // 行内の箱なので、start-indent・end-indent による余白の調整はしない (罫線・パディングは内容の外に足す)
    const box = this.boxStyle(n, c2, ctx, false);
    const a = (k: string) => this.attr(n, `axf:field-${k}`) ?? this.attr(n, `field-${k}`);
    const bool = (k: string) => a(k) === 'true';
    const type = a('type') ?? 'text';
    const kinds: Record<string, FormField['kind']> = { text: 'text', checkbox: 'checkbox', radio: 'radio', listbox: 'listbox', combobox: 'combobox', button: 'button', signature: 'signature' };
    const kind = kinds[type] ?? 'text';
    if (!kinds[type]) this.miss(`axf:field-type="${type}"`);
    const field: FormField = { kind, name: a('name') ?? `${kind}-${++this.fieldSeq}` };
    // 名前に付けるページ番号の書式 (axf:field-name-suffix-page-number。<string> の format の書式。空の文字列と、axf:field-name の無い欄では効かない。
    // アンテナハウスの公開の説明の「フォーム」と、見本 axf-form-field-2 の欄の名前 (InputText-Page1・InputText-Page2))
    const suffix = a('name-suffix-page-number');
    if (suffix && a('name') !== undefined) field.nameSuffixPageNumber = suffix;
    const desc = a('description');
    if (desc) field.description = desc;
    const def = a('default-text');
    const val = a('value');
    if (kind === 'text' && def) field.value = def;
    if ((kind === 'checkbox' || kind === 'radio') && val) field.value = val;
    if (bool('checked')) field.checked = true;
    if (bool('password')) field.password = true;
    if (bool('multiline')) field.multiline = true;
    // 欄の文字の揃え (axf:field-text-align: left・center・right) と、入りきらない文字を送るか (axf:field-scroll。既定 true)
    const ta = a('text-align');
    if (ta === 'left' || ta === 'center' || ta === 'right') field.textAlign = ta;
    else if (ta === 'start' || ta === 'end') field.textAlign = (ta === 'end') !== !!c2.rtl ? 'right' : 'left';
    else if (ta !== undefined) this.miss(`axf:field-text-align="${ta.slice(0, 20)}"`);
    if (a('scroll') === 'false') field.noScroll = true;
    if (bool('required')) field.required = true;
    if (bool('readonly')) field.readOnly = true;
    if (bool('multiple')) field.multiple = true;
    if (bool('editable')) field.editable = true;
    const ml = parseInt(a('maxlen') ?? '', 10);
    if (ml > 0) field.maxLength = ml;
    const opts = this.els(n).filter((e) => this.name(e) === 'form-field-option');
    if (opts.length) {
      field.options = opts.map((o) => {
        const label = trimXml(o.textContent ?? '');
        const v = this.attr(o, 'axf:field-value') ?? this.attr(o, 'field-value') ?? label;
        return { value: v, label, ...(this.attr(o, 'selected') === 'true' || this.attr(o, 'axf:field-selected') === 'true' ? { selected: true } : {}) };
      });
      // 最初の選択項目 (axf:field-top-index。先頭は 1、範囲の外は 1。axf:field-selected の指定があればそちらが優先)
      if ((kind === 'listbox' || kind === 'combobox') && !field.options.some((o) => o.selected)) {
        const ti = parseInt(a('top-index') ?? '1', 10);
        field.options[ti >= 1 && ti <= field.options.length ? ti - 1 : 0].selected = true;
      }
    }
    if (kind === 'checkbox' || kind === 'radio') {
      const cs = a('checked-style');
      const styles = ['checkmark', 'circle', 'square', 'cross', 'star'] as const;
      if (cs && (styles as readonly string[]).includes(cs)) field.checkStyle = cs as FormField['checkStyle'];
      else if (cs) this.miss(`axf:field-checked-style="${cs}"`);
    }
    // イベントごとの動作 (axf:form-field-event) は、中身がスクリプト。PDF にスクリプトを書かないので、読まずに報告する
    for (const e of this.els(n)) if (this.name(e) === 'form-field-event' && !this.isFo(e)) this.missElement(e, 'axf:form-field-event');
    if (kind === 'button') {
      field.caption = a('button-face') ?? '';
      // アイコン (axf:field-button-icon・-down。<uri-specification>) と並べ方 (axf:field-button-layout)。ロールオーバーの見た目は書かない
      for (const [k, key] of [['button-icon', 'icon'], ['button-icon-down', 'iconDown']] as const) {
        const v = a(k);
        const src = v ? normalizeSrc(v) : undefined;
        if (src) {
          this.addImage(src);
          field[key] = src;
        }
      }
      const lay = a('button-layout');
      const layouts = ['caption', 'icon', 'caption-below-icon', 'caption-above-icon', 'icon-caption', 'caption-icon', 'caption-over-icon'] as const;
      if (lay && (layouts as readonly string[]).includes(lay)) field.buttonLayout = lay as FormField['buttonLayout'];
      else if (lay) this.miss(`axf:field-button-layout="${lay.slice(0, 20)}"`);
      const act = this.attr(n, 'axf:action-type') ?? this.attr(n, 'action-type');
      if (act === 'submit' || act === 'reset') field.action = act;
      // ほかの動作 (javascript・uri・goto・gotor・launch など) は未対応: 欄に動作を付けずに報告する (飛び先の属性は、重ねて報告しない)
      else if (act !== undefined) {
        this.miss(`axf:action-type="${act.slice(0, 20)}" (axf:form-field)`);
        for (const k of ['external-destination', 'internal-destination']) this.markAsked(n, k);
      }
      if (act === 'submit') {
        if (this.form?.url) field.submitUrl = this.form.url;
        if (this.form?.method) field.submitMethod = this.form.method;
      }
    }
    // 欄に表示する文字の大きさ (axf:field-font-size。既定 font-size: font-size の値、auto: 自動、長さ: その大きさ)
    const ffs = a('font-size');
    if (ffs === 'auto') field.fontSize = 'auto';
    else if (ffs && ffs !== 'font-size') {
      const v = this.len(ffs, c2.fontSize, c2.fontSize);
      if (v !== undefined && v > 0) field.fontSize = v;
      else {
        this.miss(`axf:field-font-size="${ffs}"`);
        field.fontSize = c2.fontSize;
      }
    } else field.fontSize = c2.fontSize;
    if (style.color) field.color = style.color;
    // 大きさの指定が無ければ: チェックボックス・ラジオは 1 字角、ボタンは表示の文字の幅、それ以外は 100pt × 1 行
    const fs = c2.fontSize;
    const small = kind === 'checkbox' || kind === 'radio';
    box.width ??= small ? fs : kind === 'button' ? Math.max(fs * 4, (field.caption?.length ?? 0) * fs * 0.6 + fs) : 100;
    box.height ??= small ? fs : kind === 'listbox' ? fs * 1.3 * Math.min(field.options?.length ?? 1, 4) : fs * 1.4;
    return { type: 'inline-container', ...this.idOf(n), ...style, ...(box as object), formField: field, children: [] };
  }

  /** 段罫 (axf:column-rule-style / -width / -color)。線種が none なら無し */
  columnRule(el: XEl, fs: number): BorderSide | undefined {
    const crs = this.attr(el, 'axf:column-rule-style');
    if (!crs || crs === 'none' || crs === 'hidden') return undefined;
    // 入力の値 (axf:column-rule-width="constructor" など) で引くので、原型を持たない表に写す
    const named: Record<string, number> = Object.assign(Object.create(null), this.borderKeywords);
    const crw = this.attr(el, 'axf:column-rule-width');
    return {
      width: (crw ? named[crw] : undefined) ?? this.len(crw, fs) ?? named.medium,
      color: this.color(this.attr(el, 'axf:column-rule-color')) ?? '#000000',
      ...(crs !== 'solid' ? { style: crs as BorderSide['style'] } : {}),
    };
  }

  /**
   * 行グリッド (axf:baseline-grid): new はこの箱の字の大きさと line-height で作る。root は根元の書式で作る。none は解除する。
   * normal (既定) は何もしない。ほかの値は読まずに報告する。axf:baseline-block-snap (箱をグリッドに合わせる) は読まない (報告に出る)
   */
  private baselineGridOf(el: XEl): LBlock['baselineGrid'] | undefined {
    const v = this.attr(el, 'axf:baseline-grid')?.toLowerCase();
    if (v === 'new' || v === 'root' || v === 'none') return v;
    if (v !== undefined && v !== 'normal') this.miss(`axf:baseline-grid:${v.slice(0, 20)}`);
    return undefined;
  }

  /** 行番号 (axf:line-number-*)。この要素で指定されたものだけ (子へは resolveStyle で重ねて引き継ぐ) */
  private lineNumbering(el: XEl, fs: number): LineNumbering | undefined {
    const a = (k: string) => this.attr(el, `axf:line-number${k}`);
    const ln: LineNumbering = {};
    const mode = a('');
    if (mode === 'show' || mode === 'hide' || mode === 'none') ln.mode = mode;
    else if (mode !== undefined && mode !== 'inherit') this.miss(`axf:line-number:${mode.slice(0, 20)}`);
    const int = (k: string) => {
      const v = parseInt(a(k) ?? '', 10);
      return Number.isFinite(v) ? v : undefined;
    };
    const fmt = a('-format');
    if (fmt) ln.format = fmt;
    const initial = int('-initial');
    if (initial !== undefined) ln.initial = initial;
    const interval = int('-interval');
    if (interval !== undefined && interval > 0) ln.interval = interval;
    const start = int('-start');
    if (start !== undefined) ln.start = start;
    const reset = a('-reset');
    if (reset === 'page' || reset === 'column' || reset === 'none') ln.reset = reset;
    else if (reset === 'continue' || reset === 'no-reset') ln.reset = 'none';
    const pos = a('-position');
    if (pos === 'start' || pos === 'end' || pos === 'alternate') ln.position = pos;
    else if (pos === 'left' || pos === 'right') ln.position = pos === 'left' ? 'start' : 'end';
    const fam = a('-font-family');
    if (fam) {
      const mapped = this.opts.mapFont?.(splitFontFamily(fam), false);
      if (mapped) ln.fontFamily = mapped;
    }
    const size = this.len(a('-font-size'), fs, fs);
    if (size) ln.fontSize = size;
    const fw = a('-font-weight');
    if (fw) ln.fontWeight = fw === 'bold' ? 700 : fw === 'normal' ? 400 : parseInt(fw, 10) || 400;
    const fst = a('-font-style');
    if (fst) ln.fontStyle = fst === 'italic' || fst === 'oblique' ? 'italic' : 'normal';
    const col = this.color(a('-color'));
    if (col) ln.color = col;
    const off = this.len(a('-offset'), fs, fs);
    if (off !== undefined) ln.offset = off;
    return Object.keys(ln).length ? ln : undefined;
  }

  /**
   * 文書の外への飛び先を、通してよければ返す (前後の空白・制御文字と、タブ・改行を取り除いた文字列。linkPolicy の judgeExternalLink)。
   * 通さないものは undefined を返し、report.droppedLinks に数える
   */
  private allowedExternal(url: string): string | undefined {
    const j = judgeExternalLink(url, this.opts.links);
    if (j.allowed) return j.url;
    countDroppedLink((this.report.droppedLinks ??= {}), j);
    return undefined;
  }

  /**
   * フォームの送り先の URL。スキームが通さないものなら undefined (数える)。スキームの無い相対の送り先は、そのまま返す。
   * ただし、絶対パス (/…・C:…) と UNC の道 (\\host\…) は、リンクの方針と同じく links.launch のときだけ通す (前はそのまま SubmitForm に
   * 書いていたので、手元の別のファイルや、ほかの機械の共有フォルダへ、フォームの中身を送らせられた)
   */
  private allowedSubmitUrl(url: string): string | undefined {
    const first = judgeExternalLink(url, this.opts.links);
    // 相対の送り先は、相対参照のままの URI として見る (絶対パスは launch のときだけ通る)
    const j = first.kind === 'uri' ? first : judgeExternalLink(url, { ...this.opts.links, relative: 'uri' });
    if (j.allowed) return url;
    countDroppedLink((this.report.droppedLinks ??= {}), j);
    return undefined;
  }

  /** fo:basic-link の飛び先。external-destination は url(...) を外す。通さない飛び先 (linkPolicy) はリンクにしない */
  private linkOf(n: XEl): LinkTarget | undefined {
    const ext = this.attr(n, 'external-destination');
    if (ext) {
      const url = this.allowedExternal(urlFunctionBody(ext, 'any') ?? ext);
      return url !== undefined ? { external: url } : undefined;
    }
    const int = this.attr(n, 'internal-destination');
    return int ? { internal: int } : undefined;
  }

  /** アンテナハウスの注釈 (axf:annotation-type ほか) */
  private annotation(n: XEl, ctx: Ctx): Annotation | undefined {
    const type = this.attr(n, 'axf:annotation-type')?.toLowerCase();
    if (!type) return undefined;
    const kinds: Record<string, Annotation['kind']> = { text: 'text', freetext: 'free-text', stamp: 'stamp', fileattachment: 'file-attachment' };
    const kind = kinds[type];
    if (!kind) {
      this.miss(`axf:annotation-type="${type}"`);
      return undefined;
    }
    const len = (k: string) => this.len(this.attr(n, k), ctx.fontSize);
    const an: Annotation = { kind };
    if (kind === 'file-attachment') {
      // 添付するファイル (uri-specification: url(...) か、そのままの URI) と、PDF の中のファイル名
      const faRaw = trimXmlOpt(this.attr(n, 'axf:annotation-file-attachment'));
      const fa = faRaw === undefined ? undefined : (urlFunctionBody(faRaw, 'any', false) ?? faRaw);
      if (fa) {
        const name = this.attr(n, 'axf:annotation-file-name') || (fa.startsWith('data:') ? undefined : fa.split(/[\\/]/).pop());
        an.file = { src: fa, ...(name ? { name } : {}) };
        if (!fa.startsWith('data:')) {
          const files = (this.report.files ??= []);
          if (!files.includes(fa)) files.push(fa);
        }
      } else this.miss(msg('axf:annotation-type="FileAttachment" (添付するファイルが無いので、テキスト注釈にする)', 'axf:annotation-type="FileAttachment" (no file to attach; a text annotation is written instead)'));
    }
    const contents = this.attr(n, 'axf:annotation-contents');
    if (contents) an.contents = contents;
    const title = this.attr(n, 'axf:annotation-title');
    if (title) an.title = title;
    const color = this.color(this.attr(n, 'axf:annotation-color'));
    if (color) an.color = color;
    const tc = this.color(this.attr(n, 'axf:annotation-text-color'));
    if (tc) an.textColor = tc;
    const fs = len('axf:annotation-font-size');
    if (fs) an.fontSize = fs;
    const icon = this.attr(n, 'axf:annotation-icon-name');
    if (icon) an.icon = icon;
    if (this.attr(n, 'axf:annotation-open') === 'true') an.open = true;
    const dx = len('axf:annotation-position-horizontal');
    const dy = len('axf:annotation-position-vertical');
    const w = len('axf:annotation-width');
    const h = len('axf:annotation-height');
    if (dx !== undefined) an.dx = dx;
    if (dy !== undefined) an.dy = dy;
    if (w) an.width = w;
    if (h) an.height = h;
    // axf:annotation-flags: 空白区切りの名前 (大文字小文字は区別しない) → ISO 32000-2 §12.5.3 Table 167 のビット (1 から数える)
    const flagNames = ['invisible', 'hidden', 'print', 'nozoom', 'norotate', 'noview', 'readonly', 'locked', 'togglenoview', 'lockedcontents'];
    let flags = 0;
    for (const t of trimXml(this.attr(n, 'axf:annotation-flags') ?? '').toLowerCase().split(/[\t\n\r ]+/).filter(Boolean)) {
      const bit = flagNames.indexOf(t);
      if (bit < 0) this.miss(`axf:annotation-flags="${t}"`);
      else flags |= 1 << bit;
    }
    if (flags) an.flags = flags;
    return an;
  }

  /**
   * アンテナハウスの拡張のルビ (axf:ruby・axf:ruby-base・axf:ruby-text)。接頭辞の付いた拡張なので、どのモードでも読む (CLAUDE.md の「仕様の根拠」)。
   * 中身は、製品の公開の説明 (AH Formatter のオンラインマニュアル「ルビ拡張」ahf-ruby.html、2026-11-29 取得) に合わせる:
   *  - axf:ruby の中は、axf:ruby-base と axf:ruby-text の組の並び。N 番目の ruby-text が N 番目の ruby-base の注釈。組 (ルビコンテナー) の中では
   *    行を分けず、組と組の間では分けてよい
   *  - 組が 1 つならグループルビ (親文字の全体に注釈を配る)。2 つ以上なら熟語ルビ (組ごとに置き、はみ出せば隣の親文字に掛ける)。
   *    熟語ルビは、HTML の ruby-merge: auto と同じ受け皿 (LRuby.jukugo。JLREQ §3.3.7・付録 F) に渡す
   *  - 親文字の中に axf:ruby を 1 つだけ入れた形は、両側のルビ (内のルビと外のルビ)。外の注釈を 2 段目 (rubyTextUnder) にする
   * 読む性質 (継承される。axf:ruby か祖先の値): axf:ruby-position (before・over・right は前の側、after・under・left は後ろの側。製品の説明の
   * とおり、over・right を before と、under・left を after と同じに読む)、axf:ruby-align (CSS Ruby 1 §4.3 の値に写す)、axf:ruby-font-size
   * (数は親文字の文字の大きさに対する比で、初期値 0.5。長さ・パーセント値も読む)、axf:ruby-color、axf:ruby-overhang (textStyle が読む)。
   * ほかの axf:ruby-* (間隔・掛ける量の上限・小書きの仮名・注釈のフォント・詰め) は読まず、未対応の属性として名前で数える
   */
  private axfRuby(n: XEl, ctx: Ctx): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    const collapse = (s: string) =>
      trimXml(s.replace(/[\t\n\r ]+/g, ' '))
        // 和字の間の空白は詰める。欧文の語の間の空白は 1 つ残す (inlineContainer の読み替えと同じ)
        .replace(/ (?=[^\x21-\x7e])|(?<=[^\x21-\x7e]) /g, '');
    // 継承される axf:ruby-* (製品の説明の Inherited: yes): axf:ruby から祖先へたどって、最初に書いた値
    // 祖先の値も尋ねる (内側の値で上書きされた祖先の値を、読まなかった属性として数えない)
    const inh = (k: string): string | undefined => {
      let found: string | undefined;
      for (let el: XEl | undefined = n; el; el = this.parents.get(el)) {
        const v = this.attrInh(el, k);
        if (v !== undefined && found === undefined) found = trimXml(v);
      }
      return found;
    };
    const isAxf = (e: XEl, local: string) => e.nodeName === `axf:${local}`;
    const kids = this.els(n);
    const bases = kids.filter((e) => isAxf(e, 'ruby-base'));
    const texts = kids.filter((e) => isAxf(e, 'ruby-text'));
    // 親文字・ルビの要素は読んだ要素として印を付ける (属性は持たないので、書かれていれば未対応の属性として数える: reportUnreadAttributes)
    const seen = (e: XEl) => this.markAsked(e, e.nodeName);
    for (const e of kids) if (isAxf(e, 'ruby-base') || isAxf(e, 'ruby-text')) seen(e);
    for (const e of kids) if (!isAxf(e, 'ruby-base') && !isAxf(e, 'ruby-text')) this.missElement(e, msg(`${e.nodeName} (axf:ruby の中)`, `${e.nodeName} (in axf:ruby)`));
    if (!bases.length) {
      this.miss(msg('axf:ruby (axf:ruby-base が無い)', 'axf:ruby (no axf:ruby-base)'));
      return [];
    }
    const pos = inh('axf:ruby-position')?.toLowerCase();
    const posUnder = (v: string | undefined) => !!v && /\b(after|under|left)\b/.test(v);
    if (pos && !/^(before|after|over|under|right|left)([\t\n\r ]+(over|under|right|left))?$/.test(pos)) this.miss(`axf:ruby-position="${pos.slice(0, 30)}"`);
    // axf:ruby-align: auto (処理系の既定) | [space-between | space-around] || [center | start | end | start-if-vertical]。
    // 受け皿は CSS Ruby 1 §4.3 の 4 つ。space-* に添えた語 (注釈が 1 文字のときの中付き・肩付き) と end は受けられないので、報告して近い値にする
    const alignRaw = inh('axf:ruby-align')?.toLowerCase();
    let align: RubyAlign | undefined;
    if (alignRaw && alignRaw !== 'auto') {
      const ws = alignRaw.split(/[\t\n\r ]+/);
      const vertical = c2.wm !== 'horizontal-tb';
      const space = ws.find((w) => w === 'space-between' || w === 'space-around');
      const side = ws.find((w) => w !== space);
      if (space) align = space as RubyAlign;
      else if (side === 'center' || side === 'start') align = side;
      else if (side === 'start-if-vertical') align = vertical ? 'start' : 'center';
      // 受けられない: end、語の数の誤り、space-* に添えた center 以外 (注釈が 1 文字のときの肩付き。字の間を空けて配る)
      const exact = ws.length === 1 || (ws.length === 2 && !!space && side === 'center');
      if (!align || ws.length > 2 || !exact) this.miss(`axf:ruby-align="${alignRaw.slice(0, 30)}"`);
    }
    // axf:ruby-font-size (初期値 0.5): 数は親文字の文字の大きさに対する比、長さ・パーセント値はその大きさ (パーセント値は親文字の文字の大きさに対する割合)
    let scale: number | undefined;
    const fsRaw = inh('axf:ruby-font-size');
    if (fsRaw !== undefined) {
      const num = /^[+]?(\d+(?:\.\d*)?|\.\d+)$/.test(fsRaw) ? parseFloat(fsRaw) : undefined;
      const len = num === undefined ? this.len(fsRaw, c2.fontSize) : undefined;
      const ratio = num ?? (len !== undefined && c2.fontSize > 0 ? len / c2.fontSize : undefined);
      if (ratio !== undefined && ratio > 0) scale = ratio;
      else this.miss(`axf:ruby-font-size="${fsRaw.slice(0, 20)}"`);
    }
    const colRaw = inh('axf:ruby-color');
    const rubyColor = colRaw ? this.color(colRaw) : undefined;
    if (colRaw && !rubyColor) this.miss(`axf:ruby-color="${colRaw.slice(0, 20)}"`);
    const out: LRuby[] = [];
    const jukugo = bases.length > 1 ? this.scopedNum(++this.rubyJukugoSeq) : undefined;
    bases.forEach((b, k) => {
      const t = texts[k];
      let baseText = collapse(b.textContent ?? '');
      let inner: LRuby | undefined;
      // 親文字の中の axf:ruby (両側のルビ): 中のルビの組が 1 つで、ほかに字が無いときだけ読む
      const nested = this.els(b).filter((e) => isAxf(e, 'ruby'));
      if (nested.length === 1 && this.els(b).length === 1 && !trimXml((b.textContent ?? '').replace(nested[0].textContent ?? '', ''))) {
        const ib = this.els(nested[0]).filter((e) => isAxf(e, 'ruby-base'));
        const it = this.els(nested[0]).filter((e) => isAxf(e, 'ruby-text'));
        if (ib.length === 1 && it.length === 1 && !this.els(ib[0]).length) {
          [nested[0], ib[0], it[0]].forEach(seen);
          baseText = collapse(ib[0].textContent ?? '');
          const ipos = trimXmlOpt(this.attrInh(nested[0], 'axf:ruby-position'))?.toLowerCase() ?? pos;
          inner = { type: 'ruby', baseText, rubyText: collapse(it[0].textContent ?? '') };
          if (posUnder(ipos)) inner.rubyPosition = 'under';
        }
      }
      if (this.els(b).length && !inner) this.miss(msg('axf:ruby-base (中に要素がある。字だけを親文字にした)', 'axf:ruby-base (contains elements; only its text is used as the base)'));
      if (t && this.els(t).length) this.miss(msg('axf:ruby-text (中に要素がある。字だけをルビにした)', 'axf:ruby-text (contains elements; only its text is used)'));
      const rt = t ? collapse(t.textContent ?? '') : '';
      if (!baseText) return;
      let r: LRuby;
      if (inner) {
        // 外のルビは、中のルビの逆の側なら 2 段目。同じ側なら、中のルビの外に重ねる (rubySameSide)
        r = { ...inner };
        if (rt) {
          r.rubyTextUnder = rt;
          if (posUnder(pos) === (inner.rubyPosition === 'under')) r.rubySameSide = true;
        }
      } else {
        r = { type: 'ruby', baseText, rubyText: rt };
        if (posUnder(pos)) r.rubyPosition = 'under';
      }
      if (scale !== undefined && Math.abs(scale - 0.5) > 1e-6) r.rubyScale = scale;
      if (rubyColor) {
        r.rubyColor = rubyColor;
        if (r.rubyTextUnder) r.rubyColorUnder = rubyColor;
      }
      if (align) r.rubyAlign = align;
      if (jukugo) r.jukugo = jukugo;
      this.report.counts.rubies++;
      out.push(r);
    });
    if (texts.length > bases.length) this.miss(msg('axf:ruby-text (対応する axf:ruby-base が無い)', 'axf:ruby-text (no matching axf:ruby-base)'));
    // タグ付き PDF: 親文字とルビの組ごとに Ruby (RB・RT。ISO 32000-1 §14.8.4.3.5)
    if (this.sb) {
      const parent = this.sb.st(n);
      const base = this.foOrder.get(n) ?? 0;
      out.forEach((r, k) => this.sb!.ruby(r, parent, base + (k + 1) * 1e-3));
    }
    if (!out.length) return [];
    const id = this.idOf(n);
    // axf:ruby の字の書式 (色・フォントなど) は、親文字と、色を書かなかったルビに当たる
    if (!Object.keys(style).length && !Object.keys(id).length) return out.map((v) => ({ v, block: false }));
    return [{ v: { type: 'inline', ...id, ...style, children: out } as LInlineLevel, block: false }];
  }
  /**
   * ハイフネーションの例外の語 (アンテナハウスの拡張 axf:hyphenation-info。fo:declarations の子)。製品の公開の説明 (ahf-ext.html の
   * axf:hyphenation-info と、ahf-hyp.html の例外辞書の節。2026-11-29 取得) に合わせる: language (必須) の言語の語を、子の exceptions
   * (例外辞書の名前空間の要素) の字に、空白で区切って書く。語の中の - と hyphen の要素が分け目。読んだ語は文書の hyphenationExceptions に足し、
   * 組版が規則より先に引く (TypesetOptions.hyphenationExceptions と同じ)。後に書いた同じ語が前を上書きする。
   * 読まないもの (報告する): src (外の例外辞書のファイル)、hyphen の pre・no・post (分けたときに綴りの変わる語。分け目としては読む)、
   * hyphen-char・hyphen-min・non-eol-words
   */
  private hyphenationInfo(el: XEl, doc: LDocument) {
    const lang = trimXmlOpt(this.attr(el, 'language'));
    if (this.attr(el, 'src') !== undefined) this.miss(msg('axf:hyphenation-info の src (外の例外辞書)', 'axf:hyphenation-info src (external exception dictionary)'));
    if (!lang) {
      this.miss(msg('axf:hyphenation-info (language が無い)', 'axf:hyphenation-info (no language)'));
      return;
    }
    const words: string[] = [];
    for (const c of this.els(el)) {
      if (c.nodeName.split(':').pop() !== 'exceptions') {
        this.missElement(c, msg(`${c.nodeName} (axf:hyphenation-info の中)`, `${c.nodeName} (in axf:hyphenation-info)`));
        continue;
      }
      let text = '';
      for (const n of Array.from(c.childNodes)) {
        if (n.nodeType === 3 || n.nodeType === 4) text += n.textContent ?? '';
        else if (n.nodeType === 1 && n.nodeName.split(':').pop() === 'hyphen') {
          const he = n as XEl;
          if (['pre', 'no', 'post'].some((k) => he.getAttribute?.(k))) this.miss(msg('axf:hyphenation-info の hyphen の pre・no・post (綴りの変わる分け方。分け目としてだけ読む)', 'axf:hyphenation-info hyphen pre/no/post (spelling changes; read only as a break point)'));
          text += '-';
        } else if (n.nodeType === 1) this.missElement(n as XEl, msg(`${n.nodeName} (exceptions の中)`, `${n.nodeName} (in exceptions)`));
      }
      pushAll(words, text.split(/[\t\n\r ]+/).filter(Boolean));
    }
    if (!words.length) return;
    doc.hyphenationExceptions ??= {};
    pushAll((doc.hyphenationExceptions[lang] ??= []), words);
  }

  /**
   * 飾り線の見た目 (アンテナハウスの拡張。製品の公開の説明 ahf-ext.html の axf:text-line-color・-style・-width・axf:text-underline-position・
   * axf:vertical-underline-side。どのモードでも読む): text-decoration を書いた要素の線 (d で引く線) に当てる (-line-* は継承されない)。
   * CSS Text Decoration の text-decoration-color・-style・-thickness・text-underline-position と同じ受け皿に渡す。
   *  - -style は <border-style> のうち solid・double・dotted・dashed・wave (wavy と同じ)。ほかの線種は報告して実線
   *  - -width は auto (字の大きさから決める) か <border-width> (thin・medium・thick と長さ)
   *  - axf:text-underline-position (継承される) は auto と after-edge (字面の下端の下。CSS の under) を読み、ほかの値 (before-edge・
   *    alphabetic と、ずらす量) は報告する
   *  - axf:vertical-underline-side (継承される) は、縦書きの下線を引く側 (left・right、depend-on-language は日本語・韓国語なら右、ほかは左。auto は既定)
   */
  private decorationLineStyle(el: XEl, d: NonNullable<TextStyle['textDecoration']>, fs: number, ctx: Ctx) {
    const lines = (['underline', 'overline', 'lineThrough'] as const).filter((k) => d[k]);
    const col = trimXmlOpt(this.attr(el, 'axf:text-line-color'));
    if (col !== undefined) {
      const c = this.color(col);
      if (c) d.colors = Object.fromEntries(lines.map((k) => [k, c]));
      else this.miss(`axf:text-line-color="${col.slice(0, 20)}"`);
    }
    const sty = trimXmlOpt(this.attr(el, 'axf:text-line-style'))?.toLowerCase();
    if (sty !== undefined) {
      const v = sty === 'wave' || sty === 'wavy' ? 'wavy' : sty;
      if (/^(solid|double|dotted|dashed|wavy)$/.test(v)) d.styles = Object.fromEntries(lines.map((k) => [k, v as TextDecorationStyle]));
      else this.miss(`axf:text-line-style="${sty.slice(0, 20)}"`);
    }
    const wid = trimXmlOpt(this.attr(el, 'axf:text-line-width'))?.toLowerCase();
    if (wid !== undefined && wid !== 'auto') {
      const kw: Record<string, number> = { thin: 0.5, medium: 1, thick: 2 };
      const v = kw[wid] ?? this.len(wid, fs);
      if (v !== undefined && v > 0) d.thickness = Object.fromEntries(lines.map((k) => [k, v]));
      else this.miss(`axf:text-line-width="${wid.slice(0, 20)}"`);
    }
    if (!d.underline) return;
    const pos = trimXmlOpt(this.attrInhAncestors(el, 'axf:text-underline-position'))?.toLowerCase();
    const side = trimXmlOpt(this.attrInhAncestors(el, 'axf:vertical-underline-side'))?.toLowerCase();
    const up: NonNullable<NonNullable<TextStyle['textDecoration']>['underlinePosition']> = {};
    if (pos !== undefined && pos !== 'auto') {
      if (pos === 'after-edge') up.under = true;
      else this.miss(`axf:text-underline-position="${pos.slice(0, 30)}"`);
    }
    // vertical-underline-side は、text-underline-position が auto のときだけ効く (製品の説明)
    if (side !== undefined && side !== 'auto' && (pos === undefined || pos === 'auto')) {
      const lang = (ctx.lang ?? '').toLowerCase();
      const v = side === 'depend-on-language' ? (/^(ja|jpn|ko|kor)\b/.test(lang) ? 'right' : 'left') : side;
      if (v === 'left' || v === 'right') up.side = v;
      else this.miss(`axf:vertical-underline-side="${side.slice(0, 30)}"`);
    }
    if (Object.keys(up).length) d.underlinePosition = up;
  }

  /** 継承される属性の値: 要素から祖先へたどって最初に書いた値 (祖先の値も尋ねる: 内側の値で上書きされた祖先の値を、読まなかった属性として数えない) */
  private attrInhAncestors(n: XEl, k: string): string | undefined {
    let found: string | undefined;
    for (let el: XEl | undefined = n; el; el = this.parents.get(el)) {
      const v = this.attrInh(el, k);
      if (v !== undefined && found === undefined) found = v;
    }
    return found;
  }

  /**
   * axf:document-info の PDF の開き方の名前 (製品の公開の説明 ahf-ext.html の axf:document-info の表。2026-11-29 取得) を、文書の info.viewer
   * (PdfViewerSettings) に読む: pagemode・pagelayout (PDF の名前のまま)、hidetoolbar・hidemenubar・hidewindowui・fitwindow・centerwindow・
   * displaydoctitle (true・false)、openaction (#Named= の決まった名前 FirstPage・LastPage・NextPage・PrevPage と、ページの番号)。
   * openaction のほかの値 (Print などのビューアーの名前・JavaScript・要素の id) は書かずに報告する (PDF にスクリプトを書かない。
   * 名前の動作は ISO 32000-2 §12.6.4.11 の 4 つだけ)。知らない名前は報告する
   */
  private viewerInfo(key: string, value: string, doc: LDocument) {
    const v = ((doc.info ??= {}).viewer ??= {});
    const k = key.toLowerCase();
    const bool = (name: 'hideToolbar' | 'hideMenubar' | 'hideWindowUI' | 'fitWindow' | 'centerWindow' | 'displayDocTitle') => {
      if (value === 'true' || value === 'false') v[name] = value === 'true';
      else this.miss(`axf:document-info name="${k}" value="${value.slice(0, 20)}"`);
    };
    const layouts = ['SinglePage', 'OneColumn', 'TwoColumnLeft', 'TwoColumnRight', 'TwoPageLeft', 'TwoPageRight'] as const;
    const modes = ['UseNone', 'UseOutlines', 'UseThumbs', 'FullScreen', 'UseOC', 'UseAttachments'] as const;
    if (k === 'pagelayout') {
      const f = layouts.find((x) => x.toLowerCase() === value.toLowerCase());
      if (f) v.pageLayout = f;
      else this.miss(`axf:document-info name="pagelayout" value="${value.slice(0, 20)}"`);
    } else if (k === 'pagemode') {
      const f = modes.find((x) => x.toLowerCase() === value.toLowerCase());
      if (f) v.pageMode = f;
      else this.miss(`axf:document-info name="pagemode" value="${value.slice(0, 20)}"`);
    } else if (k === 'hidetoolbar') bool('hideToolbar');
    else if (k === 'hidemenubar') bool('hideMenubar');
    else if (k === 'hidewindowui') bool('hideWindowUI');
    else if (k === 'fitwindow') bool('fitWindow');
    else if (k === 'centerwindow') bool('centerWindow');
    else if (k === 'displaydoctitle') bool('displayDocTitle');
    else if (k === 'openaction') {
      const named = /^#named=(\w+)$/i.exec(value);
      const page = /^#?(\d+)$/.exec(value);
      const n = named && ['FirstPage', 'LastPage', 'NextPage', 'PrevPage'].find((x) => x.toLowerCase() === named[1].toLowerCase());
      if (n) v.openAction = { named: n as 'FirstPage' };
      else if (page && parseInt(page[1], 10) >= 1) v.openAction = { page: parseInt(page[1], 10) };
      else this.miss(msg(`axf:document-info name="openaction" (${value.slice(0, 30)})`, `axf:document-info name="openaction" (${value.slice(0, 30)})`));
    } else this.miss(`axf:document-info name="${k.slice(0, 30)}"`);
    if (!Object.keys(v).length) delete doc.info!.viewer;
  }

  /** 要素ごとの縁取りの値 (axf:text-stroke の幅と色。個別の名前を祖先の値に重ねるために持つ。textStyle が埋める) */
  private strokeOf = new WeakMap<XEl, { width: number; color: string | undefined }>();

  /** axf:ruby の熟語ルビの通し番号 (LRuby.jukugo) */
  private rubyJukugoSeq = 0;

  private inlineContainer(n: XEl, ctx: Ctx): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    const blocks = this.els(n).filter((e) => this.isFo(e) && this.name(e) === 'block');
    // 空白は詰める。ただし欧文の語の間の空白 (前後がどちらも ASCII の字) は 1 つ残す (「Full Ruby」)
    const text = (e: XEl) =>
      trimXml((e.textContent ?? '').replace(/[\t\n\r ]+/g, ' '))
        .replace(/ (?=[^\x21-\x7e])|(?<=[^\x21-\x7e]) /g, '');
    // ルビとして読む (アンテナハウス互換だけ): XSL-FO にルビの要素は無く、AH Formatter 向けの文書は「小さな字のブロック + 親文字のブロック」を
    // inline-container に積んでルビを表す。これは推測の読み替えで、仕様どおりの組み方 (§6.6.8: 中のブロックを積んだ行内の参照領域。
    // 基線は、中の最初の行の基線) ではないので、仕様モードでは当てずに、下の行内の箱として組む
    if (!this.spec && blocks.length === 2) {
      const fsRel = (e: XEl) => {
        const v = this.attr(e, 'font-size');
        if (!v) return 1;
        return /em$/.test(v) ? parseFloat(v) : /%$/.test(v) ? parseFloat(v) / 100 : (this.len(v, ctx.fontSize) ?? ctx.fontSize) / ctx.fontSize;
      };
      if (fsRel(blocks[0]) < 0.8 && fsRel(blocks[1]) >= 0.8 && text(blocks[0]) && text(blocks[1]) && blocks.every((b) => this.els(b).length === 0)) {
        this.report.counts.rubies++;
        const r: LRuby = { type: 'ruby', baseText: text(blocks[1]), rubyText: text(blocks[0]) };
        if (fsRel(blocks[0]) > 0 && fsRel(blocks[0]) !== 0.5) r.rubyScale = fsRel(blocks[0]);
        // タグ付き PDF: ルビ (Ruby・RB・RT。ISO 32000-1 §14.8.4.3.5)
        if (this.sb) this.sb.ruby(r, this.sb.st(n), (this.foOrder.get(n) ?? 0) + 1e-3);
        return [{ v: r, block: false }];
      }
    }
    // ルビ以外は、行内に置く箱 (中に block を持てる) として変換する
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    const box = this.boxStyle(n, c2, ctx, false);
    const ro = this.refOrientation(n);
    const ic: LInlineContainer = { type: 'inline-container', ...this.idOf(n), ...style, ...(box as object), children: this.children(n, { ...c2, width: box.width ?? ctx.width, cbW: box.width ?? ctx.width }) };
    if (ro) ic.rotation = ro;
    const da = this.attr(n, 'display-align');
    if (da === 'center' || da === 'after') ic.blockAlign = da === 'center' ? 'center' : 'end';
    if (['hidden', 'scroll', 'error-if-overflow'].includes(this.attr(n, 'overflow') ?? '')) ic.overflow = 'hidden';
    // axf:inline-overflow-align (アンテナハウスの拡張。接頭辞の付いた名前なので、どのモードでも読む): 中身が、この箱を含む参照領域の端から
    // はみ出すときに、指定の側の端に収まるようにずらす。normal (既定) はずらさない。製品の公開の説明とサンプルの値は normal・start・end・left・right
    const ioa = trimXmlOpt(this.attr(n, 'axf:inline-overflow-align'));
    if (ioa === 'start' || ioa === 'end' || ioa === 'left' || ioa === 'right') ic.overflowAlign = ioa;
    else if (ioa && ioa !== 'normal') this.miss(`axf:inline-overflow-align="${ioa.slice(0, 20)}"`);
    const ab = this.attr(n, 'alignment-baseline') ?? this.attr(n, 'vertical-align');
    if (ab === 'central' || ab === 'middle') ic.alignmentBaseline = 'central';
    else if (ab === 'before-edge' || ab === 'text-before-edge' || ab === 'top' || ab === 'text-top') ic.alignmentBaseline = 'before-edge';
    else if (ab === 'after-edge' || ab === 'text-after-edge' || ab === 'bottom' || ab === 'text-bottom') ic.alignmentBaseline = 'after-edge';
    // アンテナハウス互換: 横書きの行の中の、縦書きを回した箱 (reference-orientation 90・270) は、箱の中央を字の中央の線にそろえる
    // (部分縦書き。baseline-shift は使わない)
    else if (!ab && !this.spec && (ro === 90 || ro === 270) && ctx.wm === 'horizontal-tb') ic.alignmentBaseline = 'central';
    return [{ v: ic, block: false }];
  }

  /** fo:character (§6.6.3) */
  private character(n: XEl, ctx: Ctx): LInlineLevel {
    // character の値は空白でもよい (前後を削らない)。字の書式 (色・書体など) も当てる (§6.6.3)
    this.markAsked(n, 'character');
    const ch = n.getAttribute?.('character') ?? '';
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    // suppress-at-line-break (§7.17.3)・treat-as-word-space (§7.17.7): fo:character だけ。auto は字による (書かないのと同じ)
    const sab = trimXmlOpt(this.attrInh(n, 'suppress-at-line-break'));
    if (sab === 'suppress' || sab === 'retain') style.suppressAtBreak = sab;
    else if (sab !== undefined && sab !== 'auto') this.miss(`suppress-at-line-break="${sab.slice(0, 20)}"`);
    const taws = trimXmlOpt(this.attrInh(n, 'treat-as-word-space'));
    if (taws === 'true' || taws === 'false') style.treatAsWordSpace = taws === 'true';
    else if (taws !== undefined && taws !== 'auto') this.miss(`treat-as-word-space="${taws.slice(0, 20)}"`);
    const id = this.idOf(n);
    const cba = this.baselineAlign(n, c2);
    return Object.keys(style).length || Object.keys(id).length || c2.smallCaps || cba ? ({ type: 'inline', ...id, ...style, ...(c2.smallCaps ? { smallCaps: 'small' as const } : {}), ...(cba ? { baselineAlign: cba } : {}), children: [ch] } as LInlineLevel) : ch;
  }

  /** fo:multi-switch (§6.9.3) */
  private multiSwitch(n: XEl, ctx: Ctx): Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> {
    // fo:multi-switch は、見えている fo:multi-case のエリアだけを返す (XSL 1.1 §6.9.3)。最初に見えているのは、
    // starting-state が show (初期値。§7.23.10) の最初の fo:multi-case。無ければ何も返さない。
    // PDF では切り替えられないので、その fo:multi-case だけを組み、ほかの fo:multi-case は組まない
    const shown = this.els(n).find((c) => this.isFo(c) && this.name(c) === 'multi-case' && (this.attr(c, 'starting-state') ?? 'show') === 'show');
    const cases = this.els(n).filter((c) => this.isFo(c) && this.name(c) === 'multi-case').length;
    if (!shown && cases) this.note(msg('fo:multi-switch: starting-state が show の fo:multi-case が無いので、何も組みませんでした', 'fo:multi-switch: no fo:multi-case has starting-state="show"; nothing was typeset'));
    // 組まない fo:multi-case の属性は、尋ねたことにする (読まなかった属性として報告しない)
    // 組まない fo:multi-case は、仕様どおりに組まないもの (印刷では切り替えられない) なので、その要素と中の要素を、読まなかった要素としても報告しない
    for (const c of this.els(n))
      if (c !== shown && this.isFo(c) && this.name(c) === 'multi-case') {
        this.markAllAsked(c);
        this.skipped.add(c);
      }
    if (!shown) return [];
    // case-name・case-title (§7.23.3・§7.23.4) は、切り替えと見出しのための名前なので、組版には使わない
    for (const k of ['case-name', 'case-title', 'starting-state']) this.markAsked(shown, k);
    return this.children(shown, ctx).map((v) => ({ v, block: typeof v !== 'string' && (v as { type: string }).type === 'block' }));
  }

  /** fo:page-number-citation・fo:page-number-citation-last (§6.6.11・§6.6.12)。axf:physical-page-number="true" (アンテナハウスの拡張) は、initial-page-number によらない物理的なページ番号 */
  private pageNumberCitation(n: XEl, ctx: Ctx, tag: string): LInlineLevel {
    const cit: LPageNumberCitation = { type: 'page-number-citation', refId: this.attr(n, 'ref-id') ?? '', ...(tag.endsWith('last') ? { last: true } : {}), ...(this.attr(n, 'axf:physical-page-number') === 'true' ? { physical: true } : {}) };
    // 要素自身の字の書式 (color・font-size など。§6.6.11 の共通フォント特性・color) は、行内の箱で包んで当てる
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    // 番号の前後には、引いたページを作った page-sequence の fo:folio-prefix・fo:folio-suffix の中身を付ける (§6.6.11・§6.6.12:
    // 引いたページを基準のページに、そのページを作った fo:page-sequence を基準の page-sequence にする)。
    // 引いた先は、ref-id の要素を含む page-sequence (-last は最後のもの)。物理的なページ番号 (axf:physical-page-number) には付けない
    const cited = this.idSeqs?.get(cit.refId);
    const parts = cit.physical ? undefined : this.withFolio(cit, cit.last ? cited?.last : cited?.first, c2);
    // page-citation-strategy (§7.30.10。継承しない。初期値 all): 引くページに、外に置く領域 (脚注の続き・送った float) のページ
    // (all・non-blank) と、要素が生んだ白ページ (all) を含めるか。最初のページは、どれでも普通の領域のページと同じなので、-last だけ
    const pcs = trimXmlOpt(this.attr(n, 'page-citation-strategy')) ?? 'all';
    if (pcs !== 'all' && pcs !== 'normal' && pcs !== 'non-blank') this.miss(`page-citation-strategy="${pcs.slice(0, 20)}"`);
    else if (cit.last && pcs !== 'normal' && cit.refId) cit.refId += PCS_SEP + pcs;
    return Object.keys(style).length || parts ? ({ type: 'inline', ...style, children: parts ?? [cit] } as LInline) : cit;
  }

  /**
   * fo:scaling-value-citation (XSL 1.1 §6.6.15): ref-id の fo:external-graphic に当てた倍率 (scale-option の向き。§7.30.14) に
   * intrinsic-scale-value (§7.30.9) を掛けた整数のパーセントを、format・grouping-separator・grouping-size (§7.26.1〜§7.26.3) の書式で出す。
   * scale-option と intrinsic-scale-value は継承される。倍率は組版が決める (SCALE_CITATION_KEY)
   */
  private scalingValueCitation(n: XEl, ctx: Ctx): LInlineLevel {
    const opt = this.inheritedAttr(n, 'scale-option');
    if (opt !== undefined && opt !== 'width' && opt !== 'height') this.miss(`scale-option="${opt.slice(0, 20)}"`);
    const isv = this.inheritedAttr(n, 'intrinsic-scale-value');
    const isvN = isv !== undefined && /^(?:\d+(?:\.\d+)?|\.\d+)%$/.test(trimXml(isv)) ? parseFloat(isv) / 100 : undefined;
    if (isv !== undefined && isvN === undefined) this.miss(`intrinsic-scale-value="${isv.slice(0, 20)}"`);
    let fmt = this.attr(n, 'format');
    if (fmt && fmt.length > MAX_COUNTER_LENGTH && [...fmt].length > MAX_COUNTER_LENGTH) {
      this.miss(msg(`format (${MAX_COUNTER_LENGTH} 字より長い書式)`, `format (a format longer than ${MAX_COUNTER_LENGTH} characters)`));
      fmt = undefined;
    }
    this.markAsked(n, 'grouping-separator');
    const gSep = n.getAttribute?.('grouping-separator') ?? undefined;
    const gSize = Number(this.attr(n, 'grouping-size'));
    if (gSep !== undefined && [...gSep].length === 1 && Number.isInteger(gSize) && gSize >= 1) fmt = withGrouping(fmt && fmt !== '1' ? fmt : undefined, gSep, gSize);
    const ref = this.attr(n, 'ref-id') ?? '';
    const cit: LPageNumberCitation = { type: 'page-number-citation', refId: `${SCALE_CITATION_KEY}${opt === 'height' ? 'height' : 'width'}\u0000${isvN ?? 1}\u0000${ref}`, format: fmt ?? '1' };
    const { style } = this.textStyle(n, ctx);
    return Object.keys(style).length ? ({ type: 'inline', ...style, children: [cit] } as LInline) : cit;
  }

  // ── 画像 ──
  private image(n: XEl, ctx: Ctx, external: boolean): LImage {
    const fs = ctx.fontSize;
    const sized = (v: string | undefined) => (v && !/^(auto|scale-to-fit|scale-down-to-fit|scale-up-to-fit)$/.test(v) ? this.len(v, fs, ctx.width) : undefined);
    // content-width / content-height の百分率は、画像本来の大きさに対する倍率 (周りの幅に対する割合ではない)
    const pct = (v: string | undefined) => (v && /^(?:\d+(?:\.\d+)?|\.\d+)%$/.test(trimXml(v)) ? parseFloat(v) / 100 : undefined);
    const cwScale = pct(this.attr(n, 'content-width'));
    const chScale = pct(this.attr(n, 'content-height'));
    // 画像の大きさ: content-* の長さ。scale-to-fit などなら枠の大きさ (枠に合わせる)。auto・百分率は本来の大きさから (組むときに決める)
    const scaleTo = (v: string | undefined) => !!v && /^scale-/.test(v);
    // 枠の大きさを書かず、上限 (max-width・max-height と .maximum。§5.3.3・§7.15.9・§7.15.8) だけを書いた画像: 枠は画像の大きさで、
    // 上限を超えない。content-* が scale-to-fit なら、上限に収まるまで縮める (上限より小さい画像は広げない: 枠が画像の大きさなので、
    // 枠に合わせる倍率は 1)。scale-down-to-fit と同じ組み方
    const wm0 = ctx.wm === 'horizontal-tb';
    const capW = !sized(this.attr(n, 'width')) && !sized(this.attr(n, 'inline-progression-dimension')) ? sized(this.dimLimit(n, ctx.wm, wm0 ? 'inline' : 'block', 'maximum')) : undefined;
    const capH = !sized(this.attr(n, 'height')) && !sized(this.attr(n, 'block-progression-dimension')) ? sized(this.dimLimit(n, ctx.wm, wm0 ? 'block' : 'inline', 'maximum')) : undefined;
    const capFitW = capW !== undefined && scaleTo(this.attr(n, 'content-width'));
    const capFitH = capH !== undefined && scaleTo(this.attr(n, 'content-height'));
    // content-width・content-height のどちらも scale-to-fit でない画像の上限 (枠を上限で止めて、はみ出す中身を overflow で切る) は、まだ組まないので、
    // 読まなかったものとして数える (黙って捨てない)
    const noFit = !scaleTo(this.attr(n, 'content-width')) && !scaleTo(this.attr(n, 'content-height'));
    if (capW !== undefined && noFit) this.miss(msg(`${wm0 ? 'max-width' : 'max-height'} (content-${wm0 ? 'width' : 'height'} が scale-to-fit でない画像)`, `${wm0 ? 'max-width' : 'max-height'} (image whose content-${wm0 ? 'width' : 'height'} is not scale-to-fit)`));
    if (capH !== undefined && noFit) this.miss(msg(`${wm0 ? 'max-height' : 'max-width'} (content-${wm0 ? 'height' : 'width'} が scale-to-fit でない画像)`, `${wm0 ? 'max-height' : 'max-width'} (image whose content-${wm0 ? 'height' : 'width'} is not scale-to-fit)`));
    const w = (cwScale === undefined ? sized(this.attr(n, 'content-width')) : undefined) ?? (scaleTo(this.attr(n, 'content-width')) ? (sized(this.attr(n, 'width')) ?? sized(this.attr(n, 'inline-progression-dimension')) ?? (capFitW ? capW : undefined)) : undefined);
    const h = (chScale === undefined ? sized(this.attr(n, 'content-height')) : undefined) ?? (scaleTo(this.attr(n, 'content-height')) ? (sized(this.attr(n, 'height')) ?? sized(this.attr(n, 'block-progression-dimension')) ?? (capFitH ? capH : undefined)) : undefined);
    let src: string;
    if (external) {
      src = normalizeSrc(this.attr(n, 'src') ?? '');
      if (src) this.addImage(src);
    } else {
      // 埋め込みの SVG は、XML に書き戻して data URI の画像にする (画面はブラウザが描き、PDF はベクタのまま)
      const fr = this.foreignRoot(n);
      const svgEl = fr && this.name(fr).toLowerCase() === 'svg' ? fr : undefined;
      // 中身が EPS の PostScript (文字が %!PS で始まる): data URI の EPS にする
      const ps = !this.els(n).length ? trimXml(n.textContent ?? '') : '';
      if (svgEl) {
        src = `data:image/svg+xml;base64,${utf8Base64(serializeSvg(svgEl))}`;
        this.addImage(src);
      } else if (ps.startsWith('%!PS')) {
        src = `data:application/postscript;base64,${btoa(ps.replace(/[^\x00-\xff]/g, '?'))}`;
        this.addImage(src);
      } else {
        src = `instream-foreign-object:${this.scoped(++this.instream)}`;
        this.miss(msg(`fo:instream-foreign-object (${this.els(n).map((e) => this.name(e)).join(', ') || '空'})`, `fo:instream-foreign-object (${this.els(n).map((e) => this.name(e)).join(', ') || 'empty'})`));
      }
    }
    // 画像本来の大きさは、画像に書かれた解像度 (PNG の pHYs・JPEG の JFIF・BMP・TIFF) で決める。書かれていなければ 96dpi
    // (72dpi の BMP・PNG・JPEG は 72dpi、解像度の無い GIF は 96dpi で置く)
    const img: LImage = { type: 'image', ...this.idOf(n), src, intrinsicFromImage: true };
    if (w !== undefined) img.width = w;
    if (h !== undefined) img.height = h;
    // width / height は画像を置く枠 (viewport)。画像の大きさは content-width / content-height (既定 auto = 画像本来の大きさ)。
    // content-* が scale-to-fit などなら、画像を枠に収まる大きさにする (§7.15.4・§7.15.5)。枠の幅と高さの両方があれば、枠はその大きさのまま
    // (縦横の比を保つと画像が枠より小さくなる方向は、text-align・display-align で寄せる)。片方だけなら、枠 = 画像の大きさ
    const fit = (v: string | undefined) => !!v && /^scale-/.test(v);
    const auto = (v: string | undefined) => v === undefined || v === 'auto';
    // content-* の片方だけが scale-to-fit で、もう片方が auto のとき: 枠は残し、その方向だけ枠に合わせる (もう片方は縦横の比で決まる)
    const fitW = fit(this.attr(n, 'content-width'));
    const fitH = fit(this.attr(n, 'content-height'));
    // (枠の幅と高さの両方があるときだけ。片方だけなら、画像をその大きさにすれば同じ)
    const frameW = sized(this.attr(n, 'width')) ?? sized(this.attr(n, 'inline-progression-dimension'));
    const frameH = sized(this.attr(n, 'height')) ?? sized(this.attr(n, 'block-progression-dimension'));
    const oneFit = frameW !== undefined && frameH !== undefined && ((fitH && !fitW && auto(this.attr(n, 'content-width'))) || (fitW && !fitH && auto(this.attr(n, 'content-height'))));
    const keepAsSize = (fitW || fitH) && !oneFit && (frameW === undefined || frameH === undefined);
    const vw = keepAsSize ? undefined : (sized(this.attr(n, 'width')) ?? sized(this.attr(n, 'inline-progression-dimension')));
    const vh = keepAsSize ? undefined : (sized(this.attr(n, 'height')) ?? sized(this.attr(n, 'block-progression-dimension')));
    if (vw !== undefined || vh !== undefined) {
      if (oneFit) {
        // 枠に合わせる方向の大きさだけを持つ (片方の枠が無ければ、合わせない)
        delete img.width;
        delete img.height;
        if (fitH && vh !== undefined) img.height = vh;
        if (fitW && vw !== undefined) img.width = vw;
      }
      if (this.attr(n, 'content-width') === undefined && vw !== undefined && img.width === vw) delete img.width;
      if (this.attr(n, 'content-height') === undefined && vh !== undefined && img.height === vh) delete img.height;
      // text-align は継承される (§7.16.9)。画像に無ければ親の値で、枠の中の画像を寄せる (例:
      // text-align="center" のブロックの中の画像は、枠の中央に置く)
      const ta = this.attr(n, 'text-align');
      const inhTa = ctx.inh?.textAlign;
      const da = this.attr(n, 'display-align');
      const center = ta ? ta === 'center' : inhTa === 'center';
      const end = ta ? ta === 'end' || ta === (ctx.rtl ? 'left' : 'right') : inhTa === 'end';
      img.viewport = {
        ...(vw !== undefined ? { width: vw } : {}),
        ...(vh !== undefined ? { height: vh } : {}),
        ...(center ? { align: 'center' as const } : end ? { align: 'end' as const } : {}),
        ...(da === 'center' ? { blockAlign: 'center' as const } : da === 'after' ? { blockAlign: 'end' as const } : {}),
      };
    }
    // scale-down-to-fit・scale-up-to-fit: 本来の大きさが枠以下 (以上) なら本来の大きさ (§7.15.4・§7.15.5)
    const lim = (v: string | undefined) => (v === 'scale-down-to-fit' ? ('down' as const) : v === 'scale-up-to-fit' ? ('up' as const) : undefined);
    const lw = lim(this.attr(n, 'content-width')) ?? (capFitW ? ('down' as const) : undefined);
    const lh = lim(this.attr(n, 'content-height')) ?? (capFitH ? ('down' as const) : undefined);
    if (lw || lh) img.fitLimit = { ...(lw ? { w: lw } : {}), ...(lh ? { h: lh } : {}) };
    if (cwScale !== undefined) img.widthScale = cwScale;
    if (chScale !== undefined) img.heightScale = chScale;
    // scaling-method (§7.15.13): ビットマップの画像を拡大・縮小するときの描き方の好み。integer-pixels は画素を補間せずに整数倍で描く
    // (PDF は機器の画素を持たないので、大きさは変えず、補間しない描き方にする: image-rendering の pixelated と同じ受け皿)。
    // resample-any-method は補間して描く (smooth)。auto は描く側に任せる
    const sm = trimXmlOpt(this.attr(n, 'scaling-method'));
    if (sm === 'integer-pixels') img.imageRendering = 'pixelated';
    else if (sm === 'resample-any-method') img.imageRendering = 'smooth';
    else if (sm !== undefined && sm !== 'auto') this.miss(`scaling-method="${sm.slice(0, 20)}"`);
    // 枠に合わせるときに使ってよい倍率 (allowed-width-scale・allowed-height-scale。§7.15.1・§7.15.2。継承される。初期値 any): 
    // 枠に合わせる (content-* が scale-to-fit・scale-down-to-fit・scale-up-to-fit) ときだけ、組版が倍率を並びの値にする
    if (fitW || fitH) {
      const allowed = (k: 'allowed-width-scale' | 'allowed-height-scale') => {
        const v = trimXmlOpt(this.inheritedAttr(n, k));
        if (!v) return undefined;
        const toks = v.split(/[\t\n\r ]+/);
        const values: number[] = [];
        let any = false;
        for (const t of toks) {
          if (t === 'any') any = true;
          else if (/^(?:\d+(?:\.\d+)?|\.\d+)%$/.test(t) && parseFloat(t) > 0) values.push(parseFloat(t) / 100);
          else {
            this.miss(`${k}="${v.slice(0, 30)}"`);
            return undefined;
          }
        }
        return values.length ? { values, any } : undefined;
      };
      const aw = allowed('allowed-width-scale');
      const ah = allowed('allowed-height-scale');
      // 枠に収まる値が無いときに使ってよい最大の値を選ぶのは、アンテナハウスの組み方 (互換モードだけ。layoutEngine.ts の allowedScaleOf)
      if (aw || ah) img.allowedScale = { ...(aw ? { width: aw } : {}), ...(ah ? { height: ah } : {}), ...(this.spec ? {} : { unfitLargest: true }) };
    }
    if (this.attr(n, 'scaling') === 'non-uniform') img.scaling = 'non-uniform';
    // 罫線・余白・背景色 (寸法は上で扱った)
    const box = this.boxStyle(n, ctx, ctx) as { border?: LImage['border']; padding?: LImage['padding']; backgroundColor?: string };
    if (box.border) img.border = box.border;
    if (box.padding) img.padding = box.padding;
    if (box.backgroundColor) img.backgroundColor = box.backgroundColor;
    // 背景の色は padding の矩形までに塗る (XSL 1.1 §4.9.4。ブロックの背景と同じく、罫線の下が見える箱だけ)
    const clip: { backgroundColor?: string; border?: BorderInput; backgroundClip?: 'padding-box' | 'content-box' | 'text' } = { ...(img.backgroundColor ? { backgroundColor: img.backgroundColor } : {}), ...(img.border ? { border: img.border } : {}) };
    this.clipBackground(clip);
    if (clip.backgroundClip === 'padding-box') img.backgroundClip = 'padding-box';
    return img;
  }
  private instream = 0;

  // ── leader ──
  /**
   * baseline-shift (XSL 1.1 §7.14.3。fo:inline・fo:leader などの行内の要素)。fs は要素自身の字の大きさ。無い・baseline なら undefined
   */
  private baselineShiftOf(n: XEl, ctx: Ctx, fs: number): LInline['baselineShift'] {
    const bs = this.attr(n, 'baseline-shift');
    // super の上げ幅 (XSL 1.1 §7.14.3: 書体の上付きの位置。組版は親の字の大きさの 0.35): 互換モードでは、親の字の大きさの 1/3
    // (アンテナハウスの見本 footnote-1・char-attr-1 などの上付きの字の位置。親が 8pt・10pt・12pt のどれも 1/3)
    if (bs === 'super' && !this.spec) return ctx.fontSize / 3;
    if (bs === 'super' || bs === 'sub') return bs;
    if (bs && bs !== 'baseline') {
      // em はこの要素の font-size、百分率は親の line-height が基準 (§7.14.3)
      const v = this.len(bs, fs, this.lineHeightOf(ctx));
      if (v !== undefined) return v;
      this.miss('baseline-shift');
    }
    return undefined;
  }

  private leader(n: XEl, ctx: Ctx): LLeader {
    const { style } = this.textStyle(n, ctx);
    const pat = this.attr(n, 'leader-pattern') ?? 'space';
    const l: LLeader = { type: 'leader', ...style };
    if (pat === 'dots') l.pattern = 'dots';
    else if (pat === 'rule') l.pattern = 'rule';
    else if (pat === 'use-content') {
      l.pattern = 'dots';
      // 中身の文字列 (改行などの空白の並びは空白 1 つに畳む。前後の空白も繰り返しの単位に含める)
      const t = (n.textContent ?? '').replace(/[\t\n\r ]+/g, ' ');
      if (trimXml(t)) l.patternText = t;
    } else l.pattern = 'space';
    // rule-thickness の初期値は 1.0pt (§7.22.6)
    l.ruleThickness = this.len(this.attr(n, 'rule-thickness'), ctx.fontSize) ?? 1;
    const rs = this.attr(n, 'rule-style');
    if (rs === 'dotted' || rs === 'dashed' || rs === 'double' || rs === 'groove' || rs === 'ridge') l.ruleStyle = rs;
    // rule-style は leader-pattern="rule" のときだけ効く (§7.22.5)。none は線を引かない (点・中身の繰り返しは消さない)
    else if (rs === 'none' && pat === 'rule') l.pattern = 'space';
    // leader-pattern-width の百分率は、親の領域の内容の幅に対する割合 (§7.22.3)。字の幅より狭い指定は、組むときに字の幅にする
    const pw = this.len(this.attr(n, 'leader-pattern-width'), ctx.fontSize, this.cbW(ctx));
    if (pw !== undefined) l.patternWidth = pw;
    // leader-length="長さ" (成分を書かない形) は、最小・最適・最大のすべてをその長さにする (§5.11 の短い形)
    // 百分率は親の領域の内容の inline 方向の寸法に対する割合 (§7.22.4)。組むときに決める
    const all = this.attr(n, 'leader-length');
    const length: NonNullable<LLeader['length']> = {};
    const pct: NonNullable<LLeader['lengthPct']> = {};
    for (const k of ['minimum', 'optimum', 'maximum'] as const) {
      const v = trimXmlOpt(this.attr(n, `leader-length.${k}`) ?? all);
      if (v === undefined) continue;
      const p = /^([\d.]+)%$/.exec(v);
      if (p) pct[k] = parseFloat(p[1]) / 100;
      else {
        const x = this.len(v, ctx.fontSize, ctx.width);
        if (x !== undefined) length[k] = x;
      }
    }
    // 指定の無い成分は初期値 (§7.22.4): minimum 0pt・optimum 12pt・maximum 100%
    if (length.minimum === undefined && pct.minimum === undefined) length.minimum = 0;
    if (length.optimum === undefined && pct.optimum === undefined) length.optimum = 12;
    if (length.maximum === undefined && pct.maximum === undefined) pct.maximum = 1;
    if (Object.keys(length).length) l.length = length;
    if (Object.keys(pct).length) l.lengthPct = pct;
    // leader-alignment (§7.22.1。継承される): 点・中身の繰り返しの周期を、参照領域・ページの始めの端からの格子に合わせる
    // (leader-pattern が dot か use-content のリーダーにだけ効く)
    const la = this.inheritedAttr(n, 'leader-alignment');
    if (la === 'reference-area' || la === 'page') {
      if (l.pattern !== 'dots') {
        /* 線・空白には効かない */
      } else if (ctx.rtl) this.miss(msg(`leader-alignment="${la}" (右から左の行)`, `leader-alignment="${la}" (right-to-left line)`));
      else l.alignment = la;
    } else if (la !== undefined && la !== 'none') this.miss(`leader-alignment="${la}"`);
    return l;
  }

  // ── block-container ──
  private blockContainer(n: XEl, ctx: Ctx): LBlockContainer {
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    const box = this.boxStyle(n, c2, ctx);
    // max-width (§7.15.9): 幅の指定が無ければ、使える幅と max-width の小さい方を内容の幅にする (横書きのコンテナは boxStyle が同じ値にしている)
    const maxW = this.len(this.attr(n, 'max-width'), c2.fontSize, ctx.width);
    // (縦書きの流れの中では、max-width は block 方向の上限なので、boxStyle が blockSizeMax にする)
    if (ctx.wm === 'horizontal-tb' && maxW !== undefined && box.width === undefined && ctx.width !== undefined && maxW < ctx.width) box.width = maxW;
    // absolute-position (一括指定の position="absolute" / "fixed" も読む。§7.31.20)
    const posAttr = this.attr(n, 'position');
    const absPos = this.attr(n, 'absolute-position') ?? (posAttr === 'absolute' || posAttr === 'fixed' ? posAttr : undefined);
    const abs = absPos === 'absolute' || absPos === 'fixed';
    let kids: Array<LBlockLevel | LInlineLevel>;
    // 段組のコンテナの中の要素の幅 (百分率の基準) は、1 段の幅 (段は参照領域)
    // 段の数・段の間隔は、fo:region-body の column-count・column-gap と同じ規則で読む (1 以上の最も近い整数に丸める。負の間隔は 0pt。XSL 1.1 §7.27.2・§7.27.3)
    // 接頭辞の無い column-count・column-gap は、fo:region-body のプロパティ (XSL 1.1 §7.27.2・§7.27.3 の Applies to)。fo:block-container に
    // 書いたものはアンテナハウスの拡張の書き方 (標準の名前の意味を変える) なので、互換モードだけで読む (CLAUDE.md の決まり)。仕様どおりのモードでは
    // 読まずに (1 段のまま) 知らせる。axf: の付いた名前は、どのモードでも読む
    const unprefixed = (k: 'column-count' | 'column-gap') => {
      const v = this.attr(n, k);
      if (v === undefined || !this.spec) return v;
      if (this.attr(n, `axf:${k}`) === undefined) this.miss(msg(`${k} (fo:block-container。--compat antenna のときだけ解釈する。axf:${k} はどのモードでも解釈する)`, `${k} (fo:block-container; read only with --compat antenna; axf:${k} is read in every mode)`));
      return undefined;
    };
    const ccIn = this.posInt(this.attr(n, 'axf:column-count') ?? unprefixed('column-count'));
    const fullW = box.width ?? ctx.width;
    // 段の間隔は、段組のときだけ読む (段組でない箱の column-gap は、読まないものとして知らせる。前と同じ)
    const gapOf = () => {
      const g = this.len(this.attr(n, 'axf:column-gap') ?? unprefixed('column-gap'), c2.fontSize, ctx.width);
      return g === undefined ? undefined : Math.max(g, 0);
    };
    const gapIn = ccIn > 1 ? (gapOf() ?? 12) : 0;
    const innerW = ccIn > 1 && fullW !== undefined ? Math.max(0, (fullW - gapIn * (ccIn - 1)) / ccIn) : fullW;
    // 中の絶対配置の基準は、このコンテナの内容の箱 (ブロックコンテナは参照領域を作る。横書きのコンテナだけ)
    if (c2.wm === 'horizontal-tb' && !this.attr(n, 'reference-orientation')) {
      c2.refOrigin = { x: 0, y: 0 };
      c2.refSize = { w: box.width ?? ctx.width, h: box.height };
      c2.inContainer = true;
    } else c2.inContainer = false;
    {
      // §5.3.2: block-container は参照領域を作るので、中の要素の start-indent / end-indent は、コンテナの内容端から測る。
      // 中の要素は、コンテナの start-indent の値 (指定・継承・margin + border + padding) を受け継ぐので、その分だけ内側へ下がる。
      // 互換モードも同じ (前は持ち込まなかった。アンテナハウスの見本 axf-float-x-alternate-1・axf-baseline-grid-1 などで、中の段落が
      // コンテナの start-indent の分だけ下がる)
      const startP = this.phys('start', ctx.wm, ctx.rtl);
      const endP = this.phys('end', ctx.wm, ctx.rtl);
      const edge = (side: 'top' | 'right' | 'bottom' | 'left') =>
        ((box.padding as Record<string, number> | undefined)?.[side] ?? 0) + ((box.border as Record<string, { width: number } | undefined> | undefined)?.[side]?.width ?? 0);
      const ownStart = this.len(this.indentAttr(n, 'start-indent', ctx), c2.fontSize, ctx.width);
      const ownEnd = this.len(this.indentAttr(n, 'end-indent', ctx), c2.fontSize, ctx.width);
      const ml = this.len(this.attr(n, `margin-${startP}`), c2.fontSize, ctx.width);
      const mr = this.len(this.attr(n, `margin-${endP}`), c2.fontSize, ctx.width);
      // margin を書いたときの start-indent・end-indent は、受け継いだ値 + margin + padding + border の幅 (§5.3.2 の式)。
      // 受け継いだ値は親の計算値 (ctx。いまの参照領域の端からの字下げ)。前は受け継いだ値を足していなかった
      const si = ownStart ?? (ml !== undefined ? ctx.startIndent + ml + edge(startP) : ctx.startIndent);
      const ei = ownEnd ?? (mr !== undefined ? ctx.endIndent + mr + edge(endP) : ctx.endIndent);
      const inner = this.children(n, { ...c2, startIndent: si, endIndent: ei, width: innerW, cbW: innerW, cbH: box.height });
      kids = si || ei ? [{ type: 'block', margin: { [startP]: si, [endP]: ei }, children: inner }] : inner;
    }
    if (ccIn > 1) kids = this.liftColumnSpans(kids, c2.wm);
    // 行グリッド (axf:baseline-grid): コンテナの中身は別の流れなので、中身を、その指定を持つブロックで包む (new・root)。
    // コンテナの中へは外の行グリッドが届かないので、none は何もしなくてよい
    const grid = this.baselineGridOf(n);
    if (grid === 'new' || grid === 'root') kids = [{ type: 'block', baselineGrid: grid, children: kids }];
    const c: LBlockContainer = { type: 'block-container', ...this.idOf(n), ...style, ...(box as object), children: kids };
    // intrusion-displace の auto (初期値) は、参照領域 (fo:block-container) では block と同じ (XSL 1.1 §7.19.3)。中の要素へは auto のまま伝える
    // (継承される値を block にせず、このコンテナーの印にする。LBlockContainer.displaceAsBlock)
    if (!abs && (trimXmlOpt(this.inheritedAttr(n, 'intrusion-displace')) ?? 'auto') === 'auto') c.displaceAsBlock = true;
    // 書字方向の裏返し: 自分で writing-mode を決めたコンテナは、裏返さない値でも印 ({}) を付ける (外の裏返しを中へ持ち込まない)。
    // 受け継いだ裏返しも、参照領域ごとに当てる
    const ownWm = this.attr(n, 'writing-mode');
    const wf = ownWm && !ownWm.startsWith('from-') ? (flipOf(ownWm) ?? {}) : c2.flip;
    if (wf) c.writingFlip = wf;
    if (wf?.pairs) c.children = pairText(c.children) as typeof c.children;
    // 親と書字方向が直交するコンテナは、block 方向の寸法の指定が無ければ、親の幅いっぱいに広げる
    if ((c2.wm === 'horizontal-tb') !== (ctx.wm === 'horizontal-tb')) c.fillOrthogonal = true;
    // コンテナの中の段組 (axf:column-count。互換モードでは column-count も)
    const cc = ccIn;
    if (cc > 1) {
      const gap = gapOf();
      const rule = this.columnRule(n, c2.fontSize);
      c.columns = { count: cc, ...(gap !== undefined ? { gap } : {}), ...(rule ? { rule } : {}), ...(this.attr(n, 'axf:column-rule-display') === 'all' ? { ruleDisplay: 'all' as const } : {}) };
    }
    if (abs) {
      c.absolutePosition = true;
      // 祖先のブロックコンテナの中なら、その内容の箱を基準にする (位置は組むときに決める)
      if (ctx.inContainer && absPos === 'absolute') c.positionInContainer = true;
      // z-index (§7.30.18): 親の値に足した値 (§5.4.5) が負の箱は、本文の背面に置く (HTML の負の z-index と同じ受け皿)。コンテナの中の
      // 絶対配置の箱は、コンテナの中身の背面 (コンテナの背景の前)。重なりの順は、値の小さいものから描く (同じ値は文書の順。LBlockContainer.zIndex)
      const z = this.zIndexOf(n);
      if (z < 0) c.layer = 'behind';
      if (z) c.zIndex = z;
      const fs = c2.fontSize;
      // fixed はページを基準にする (§7.6.1: fixed はページに対して固定する)。absolute は最も近い祖先の参照領域
      const fixedPage = absPos === 'fixed' && ctx.pageSize ? ctx.pageSize : undefined;
      const refOrigin = fixedPage ? { x: 0, y: 0 } : ctx.refOrigin;
      const refSize = fixedPage ? { w: fixedPage.w, h: fixedPage.h } : ctx.refSize;
      const inLocal = !!ctx.inContainer && absPos === 'absolute';
      const refW = refSize?.w ?? ctx.width;
      const refH = refSize?.h;
      const t = this.len(this.attr(n, 'top'), fs, refH);
      const l = this.len(this.attr(n, 'left'), fs, refW);
      const r = this.len(this.attr(n, 'right'), fs, refW);
      const b0 = this.len(this.attr(n, 'bottom'), fs, refH);
      // アンテナハウス互換: top だけを指定し、高さも bottom も指定していないときは、bottom を 0 として基準の領域の下端まで伸ばす
      // (仕様 (CSS2 の絶対配置) では中身の高さ)
      // ただし高さの下限 (block-progression-dimension.minimum) があれば伸ばさない
      const b = b0 ?? (!this.spec && t !== undefined && c.height === undefined && c.minBlockSize === undefined && refH !== undefined ? 0 : undefined);
      // 絶対配置の基準は本文領域 (FO) → Kumiori の基準はページ左上なので、本文領域の原点を加える。
      // top・left などは内容の端の位置 (枠・パディングはその外側へ出る) → Kumiori の枠の外の端へ直す
      const edge = (side: 'top' | 'right' | 'bottom' | 'left') =>
        ((box.padding as Record<string, number> | undefined)?.[side] ?? 0) + ((box.border as Record<string, { width: number } | undefined> | undefined)?.[side]?.width ?? 0);
      const ref = refSize;
      // ただし上下 (左右) の両方を指定して寸法を基準の領域から決めるときは、枠の外の端を top・left に合わせる
      // (枠の外の端が本文領域の端と一致する)
      const fillH = ref?.h !== undefined && t !== undefined && b !== undefined && c.height === undefined;
      const fillW = ref?.w !== undefined && l !== undefined && r !== undefined && c.width === undefined;
      if (t !== undefined) c.top = t + refOrigin.y - (fillH ? 0 : edge('top'));
      // 本文の流れの中の箱の top は、最も近い祖先の参照領域から測る (§7.6.1)。本文の領域が span の切り替わりで分かれていれば、
      // 分かれた領域の先頭が基準 (組むときに、その分をずらす)。fixed はページが基準なので、ずらさない
      if (t !== undefined && !inLocal && !fixedPage) c.areaOffset = fillH ? 'fill' : 'top';
      if (l !== undefined) c.left = l + refOrigin.x - (fillW ? 0 : edge('left'));
      // 本文の流れの中の箱の left も、最も近い祖先の参照領域 (段組の本文では、いまの段。§6.4.13 の normal-flow-reference-area) から測る
      // (組むときに、いまの段の始めまでの距離を足す。right は本文の領域の終わりから測るまま)
      if (l !== undefined && !inLocal && !fixedPage) c.areaColumn = true;
      // right・bottom は基準の領域の右端・下端から測る (§7.6.1)。組むときはページの端から測るので、領域の外の余白を足す
      // (コンテナの中の絶対配置は、コンテナの内容の箱がそのまま基準)
      const pg = ctx.pageSize;
      const padR = !inLocal && pg && ref?.w !== undefined ? pg.w - refOrigin.x - ref.w : 0;
      const padB = !inLocal && pg && ref?.h !== undefined ? pg.h - refOrigin.y - ref.h : 0;
      if (r !== undefined && l === undefined) c.right = r + padR - edge('right');
      if (b !== undefined && t === undefined) c.bottom = b + padB - edge('bottom');
      // 仕様どおりのモードの、top だけで高さも bottom も無い箱 (高さは中身で決まる。CSS 2.1 §10.6.4 と同じ): 中の段組の段が取れる高さは、
      // 基準の参照領域 (本文領域) の下端まで (§7.6.1: absolute の基準は、最も近い祖先の参照領域)。前は紙の下端までの高さを段に取り、
      // 本文領域からはみ出す段に、分けない指定のブロックを分けずに入れていた
      if (b === undefined && t !== undefined && c.height === undefined && padB > 0) c.roomBottom = padB;
      // 幅の指定が無く left だけのときは、基準の領域の終端まで (ページの端までは伸ばさない)
      if (l !== undefined && r === undefined && c.width === undefined && !inLocal && padR > 0) c.right = padR;
      // 上下 (左右) の両方を指定し、高さ (幅) の指定が無いときは、基準の領域から寸法を決める
      if (fillH && ref?.h !== undefined && t !== undefined && b !== undefined) c.height = Math.max(ref.h - t - b - edge('top') - edge('bottom'), 0);
      if (fillW && ref?.w !== undefined && l !== undefined && r !== undefined) c.width = Math.max(ref.w - l - r - edge('left') - edge('right'), 0);
      if (c.top === undefined && c.bottom === undefined) c.top = refOrigin.y;
      // アンテナハウス互換: right だけで left も幅も無ければ、左の端を基準の領域の左端に置く (前は紙の左端に置き、幅が紙の左端から
      // right までになっていた。見本 axf-spread-page-1 の 3 つ目の page-sequence: top・bottom・right="-5mm" の背景の画像の箱は、
      // またがる領域の左端から、領域の右端の 5mm 外まで)
      if (!this.spec && r !== undefined && l === undefined && c.width === undefined && !inLocal) c.left = refOrigin.x - edge('left');
      if (c.left === undefined && c.right === undefined) {
        // アンテナハウス互換: left も right も無ければ、内容の端を基準の領域の左端に置き (枠はその外)、幅の指定が無ければ
        // 基準の領域の右端まで (ページの端までは伸ばさない)
        c.left = refOrigin.x - (this.spec ? 0 : edge('left'));
        if (!this.spec && c.width === undefined && !inLocal && padR > 0) c.right = padR - edge('right');
      }
    }
    const ro = this.refOrientation(n);
    if (ro) c.rotation = ro;
    // アンテナハウス互換: 回転した箱をページに分けて組むときは、本文の幅いっぱいの箱にする (270° の中身が右に寄る)
    if ((ro === 90 || ro === 270) && !this.spec) c.rotatedFill = true;
    const da = this.attr(n, 'display-align');
    if (da === 'center') c.blockAlign = 'center';
    else if (da === 'after') c.blockAlign = 'end';
    return c;
  }

  // ── float ──
  /**
   * アンテナハウスのフロートの拡張 (axf:float と axf:float-x・-y・-reference・-move・-wrap。design/ah-float-extensions.md)。
   * 接頭辞の付いた名前なので、どのモードでも読む。一括指定 axf:float の語は、種類で個別の指定に振り分け、個別の指定が勝つ。
   * 物理の値は、before・after・anchor があれば x へ、start・end・alternate・column-outside があれば y へ。どちらも無ければ、
   * left・right・inside・outside は x、top・bottom は y、center は空いている側 (アンテナハウスの公開の説明書のフロートの拡張の頁)
   */
  private ahFloatMemo = new WeakMap<XEl, { x?: string; y?: string; ref?: string; move?: string; wrap?: string } | null>();
  private ahFloat(n: XEl): { x?: string; y?: string; ref?: string; move?: string; wrap?: string } | undefined {
    const hit = this.ahFloatMemo.get(n);
    if (hit !== undefined) return hit ?? undefined;
    const r = this.ahFloatRead(n);
    this.ahFloatMemo.set(n, r ?? null);
    return r;
  }
  private ahFloatRead(n: XEl): { x?: string; y?: string; ref?: string; move?: string; wrap?: string } | undefined {
    const o: { x?: string; y?: string; ref?: string; move?: string; wrap?: string } = {};
    const sh = trimXmlOpt(this.attr(n, 'axf:float'))?.toLowerCase();
    if (sh && sh !== 'none') {
      const ts = sh.split(/[\t\n\r ]+/);
      const abs: string[] = [];
      for (const t of ts) {
        if (/^(before|after|anchor)$/.test(t)) o.y = t;
        else if (/^(start|end|alternate|column-outside)$/.test(t)) o.x = t;
        else if (/^(auto|normal|page|multicol|column)$/.test(t)) o.ref = t;
        else if (/^(next|auto-next|auto-move|keep|keep-float|after-edge|\d+)$/.test(t)) o.move = t;
        else if (/^(wrap|skip)$/.test(t)) o.wrap = t;
        else if (/^(left|right|top|bottom|center|inside|outside)$/.test(t)) abs.push(t);
        else if (t !== 'none') this.miss(`axf:float="${t}"`);
      }
      for (const t of abs) {
        if (o.y !== undefined && o.x === undefined) o.x = t;
        else if (o.x !== undefined && o.y === undefined) o.y = t;
        else if (/^(top|bottom)$/.test(t) && o.y === undefined) o.y = t;
        else if (o.x === undefined) o.x = t;
        else if (o.y === undefined) o.y = t;
      }
    }
    const lx = trimXmlOpt(this.attr(n, 'axf:float-x'))?.toLowerCase();
    const ly = trimXmlOpt(this.attr(n, 'axf:float-y'))?.toLowerCase();
    const lr = trimXmlOpt(this.attr(n, 'axf:float-reference'))?.toLowerCase();
    const lm = trimXmlOpt(this.attr(n, 'axf:float-move'))?.toLowerCase();
    const lw = trimXmlOpt(this.attr(n, 'axf:float-wrap'))?.toLowerCase();
    if (lx) o.x = lx;
    if (ly) o.y = ly;
    if (lr) o.ref = lr;
    if (lm) o.move = lm;
    if (lw) o.wrap = lw;
    return o.x === undefined && o.y === undefined && o.ref === undefined && o.move === undefined && o.wrap === undefined ? undefined : o;
  }

  /** アンテナハウスのフロートの拡張で浮かせるか (axf:float-x か axf:float-y が none でない) */
  private ahFloatFloats(n: XEl): boolean {
    const a = this.ahFloat(n);
    return !!a && ((!!a.x && a.x !== 'none') || (!!a.y && a.y !== 'none'));
  }

  private float(n: XEl, ctx: Ctx): LFloat {
    this.report.counts.floats++;
    const f = this.attr(n, 'float') ?? 'none';
    let side: LFloat['float'] = f === 'before' ? 'before' : f === 'end' || f === 'right' ? 'end' : f === 'inside' || f === 'outside' ? f : 'start';
    const ah = this.ahFloat(n);
    let columnBefore = false;
    let atY: LFloat['atY'];
    let pageTarget: number | undefined;
    let breakY = false;
    const place: NonNullable<LFloat['ahPlace']> = {};
    // axf:float-x・axf:float-y の無い (標準の float で浮かせた) fo:float に書いたフロートの拡張 (axf:float-move・-wrap・-margin-* など) は、
    // まだ組まないので、読まなかったものとして数える (黙って捨てない)
    if (!this.ahFloatFloats(n))
      for (const a of Array.from((n.attributes ?? []) as ArrayLike<{ name: string }>))
        if (/^axf:float-/.test(a.name) && !/^axf:float-[xy]$/.test(a.name)) this.miss(msg(`${a.name} (axf:float-x・axf:float-y の無い fo:float)`, `${a.name} (fo:float without axf:float-x or axf:float-y)`));
    if (ah && ((ah.x && ah.x !== 'none') || (ah.y && ah.y !== 'none'))) {
      // アンテナハウスのフロートの拡張: float-y が none・anchor なら、アンカーの高さの横の回り込み (float-x の側)。
      // float-x が none で float-y が before・top なら段・ページの上、after・bottom なら下 (参照領域が column なら段、page・multicol なら
      // 全段を貫く領域。下端は段の下)。どちらも none 以外の組み合わせ (参照領域の角) は、まだ組まないので、float-x の横の回り込みにして件数に出す
      const x = ah.x ?? 'none';
      const y = ah.y ?? 'none';
      const rtl = ctx.rtl;
      const xSide = (v: string): LFloat['float'] | undefined =>
        v === 'start' || v === 'end' || v === 'inside' || v === 'outside' || v === 'center' || v === 'alternate' || v === 'column-outside'
          ? v
          : v === 'left'
            ? rtl ? 'end' : 'start'
            : v === 'right'
              ? rtl ? 'start' : 'end'
              : undefined;
      if (y === 'none' || y === 'anchor') {
        const xs = xSide(x);
        if (xs) side = xs;
        else if (x !== 'none') this.miss(`axf:float-x="${x}"`);
      } else if (x === 'none' && (y === 'before' || y === 'top' || y === 'after' || y === 'bottom')) {
        side = y === 'before' || y === 'top' ? 'before' : 'after';
        if (ah.ref === 'column' && side === 'before') columnBefore = true;
      } else if (x !== 'none' && /^(before|top|after|bottom|center)$/.test(y) && xSide(x)) {
        // 参照領域の角 (上端・中央・下端の、float-x の側)。段組のページでも、いまの段の角に置く (page・multicol の参照領域の全体の角は組まない)
        side = xSide(x)!;
        atY = y === 'before' || y === 'top' ? 'top' : y === 'center' ? 'center' : 'bottom';
      } else {
        this.miss(`axf:float-y="${y}"${x !== 'none' ? ` (axf:float-x="${x}")` : ''}`);
        const xs = xSide(x);
        if (xs) side = xs;
      }
      // 送り方: auto・auto-next は、入らなければ次の段・ページへ (組版の既定)。auto-move (アンカーと前後の本文も動く) は auto-next と
      // 同じに組む。next は、いつも次へ。keep・keep-float は、入らなければアンカーの前で区切る (アンカーは段落の頭とみなす。keep-float との違いの
      // keep-with-next は付けない)。after-edge・ページ番号は、まだ組まない
      const sideways = side !== 'before' && side !== 'after';
      if (ah.move === 'next' && sideways) place.next = true;
      else if ((ah.move === 'keep' || ah.move === 'keep-float') && sideways) place.keep = true;
      else if (ah.move === 'after-edge' && sideways && (y === 'none' || y === 'anchor')) place.afterEdge = true;
      else if (ah.move && /^\d+$/.test(ah.move)) {
        // ページ番号: そのページまで送る (float-y が none・anchor のときは、説明書のとおり auto と同じ)
        if (y !== 'none' && y !== 'anchor') pageTarget = parseInt(ah.move, 10);
      } else if (ah.move && !/^(auto|auto-next|auto-move)$/.test(ah.move)) this.miss(`axf:float-move="${ah.move}"`);
      if (ah.wrap === 'skip' && sideways) place.skip = true;
      // 本文との間 (1 つか 2 つの値。margin-x は start・end、margin-y は before・after)、寄せる端からのずれ、回り込む幅の下限、中央に置く幅と、
      // 段の角の float の上下に残る本文の高さの下限・中央に置く高さ。長さか百分率 (百分率の基準は組版が決める。LFloat.ahPlace)
      const fs = ctx.fontSize;
      const lens = (k: string): AhLength[] | undefined => {
        const raw = trimXmlOpt(this.attr(n, k));
        if (!raw || raw === 'normal' || raw === 'none') return undefined;
        const vs = raw.split(/[\t\n\r ]+/).map((t): AhLength | undefined => {
          const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))%$/.exec(t);
          return m ? { pct: parseFloat(m[1]) } : this.len(t, fs);
        });
        if (!sideways || vs.length > 2 || vs.some((v) => v === undefined)) {
          this.miss(`${k}="${raw.slice(0, 20)}"`);
          return undefined;
        }
        return vs as AhLength[];
      };
      const nz = (v: AhLength | undefined) => (v === undefined || v === 0 || (typeof v === 'object' && v.pct === 0) ? undefined : v);
      const textStart = side === 'end' || side === 'outside' || side === 'inside';
      const mx = lens('axf:float-margin-x');
      const mxv = nz(mx ? (textStart ? mx[0] : (mx[1] ?? mx[0])) : undefined);
      if (mxv !== undefined) place.marginX = mxv;
      const my = lens('axf:float-margin-y');
      if (my) {
        const b = nz(my[0]);
        const a = nz(my[1] ?? my[0]);
        if (b !== undefined) place.marginB = b;
        if (a !== undefined) place.marginA = a;
      }
      const ofx = nz(lens('axf:float-offset-x')?.[0]);
      if (ofx !== undefined) place.offsetX = ofx;
      const ofy = nz(lens('axf:float-offset-y')?.[0]);
      if (ofy !== undefined) place.offsetY = ofy;
      const mwx = nz(lens('axf:float-min-wrap-x')?.[0]);
      if (mwx !== undefined) place.minWrapX = mwx;
      const cxRaw = trimXmlOpt(this.attr(n, 'axf:float-centering-x'));
      if (cxRaw === 'auto') {
        if (mwx !== undefined) place.centerX = mwx;
      } else {
        const cx = nz(lens('axf:float-centering-x')?.[0]);
        if (cx !== undefined) place.centerX = cx;
      }
      // 上下の本文の高さ (段の角の float だけ。説明書の auto-next・auto-move のアンカーの高さの float の min-wrap-y は、まだ組まない)
      const mwyRaw = trimXmlOpt(this.attr(n, 'axf:float-min-wrap-y'));
      const cyRaw = trimXmlOpt(this.attr(n, 'axf:float-centering-y'));
      if ((mwyRaw && mwyRaw !== 'normal') || (cyRaw && cyRaw !== 'none')) {
        if (!atY) {
          // アンカーの高さの float: min-wrap-y・centering-y は、送り方が auto・auto-next・auto-move のときだけ効く (min-wrap-y の説明書のとおり。
          // min-wrap-y は下の隙間を 0 にし、centering-y は段の上下の中央に置く。centering-y の auto は min-wrap-y と同じ値)
          const mv = ah.move ?? 'auto';
          const movable = /^(auto|auto-next|auto-move)$/.test(mv);
          const mwy = movable && mwyRaw && mwyRaw !== 'normal' ? nz(lens('axf:float-min-wrap-y')?.[0]) : undefined;
          if (mwy !== undefined) place.minWrapY = mwy;
          if (movable && cyRaw && cyRaw !== 'none') {
            const cy = cyRaw === 'auto' ? mwy : nz(lens('axf:float-centering-y')?.[0]);
            if (cy !== undefined) place.centerY = cy;
          }
        } else {
          const mwy = nz(lens('axf:float-min-wrap-y')?.[0]);
          if (mwy !== undefined) place.minWrapY = mwy;
          if (cyRaw === 'auto') {
            if (mwy !== undefined) place.centerY = mwy;
          } else {
            const cy = nz(lens('axf:float-centering-y')?.[0]);
            if (cy !== undefined) place.centerY = cy;
          }
        }
      }
      // float-breaking-y: true は、float-y が before (上端) の float の中身をページで分ける。float-x の無い上端の float と、上端の角の横の float
      // (説明書の float-breaking-y の項: float-y が before で、参照領域が page・multicol・column の float)。アンカーの高さの横の float も分ける
      // (説明書の制限の項: float-y が none の float は、ページ・段で分かれることがある)。中央・下端の角の float は分けない (説明書は before だけ)。
      // false・auto (設定ファイルの値。既定は分けない) は分けない
      const by = trimXmlOpt(this.attr(n, 'axf:float-breaking-y'));
      if (by === 'true' && (side === 'before' || (sideways && (!atY || atY === 'top')))) breakY = true;
      else if (by === 'true') this.miss(`axf:float-breaking-y="${by}"`);
      // float-float-margin-x: 同じ角に横に並べた float どうしの間 (説明書の float-float-margin-x の項。auto は float-margin-x と同じ値で、
      // float-margin-x を超えない)。値は start・end の順で、並べる float は、前の float の行の向きの内側 (start の側の float なら end の側) に
      // 置くので、前の float との間は、start の側の float なら 1 つ目の値、end の側の float なら 2 つ目の値
      if (atY) {
        const ffxRaw = trimXmlOpt(this.attr(n, 'axf:float-float-margin-x'));
        const ffx = ffxRaw && ffxRaw !== 'auto' ? lens('axf:float-float-margin-x') : undefined;
        const v = ffx ? (textStart ? (ffx[1] ?? ffx[0]) : ffx[0]) : undefined;
        if (v !== undefined) place.floatMarginI = v;
      }
      // float-float-margin-y: 同じ側に積んだ、前の float との間 (auto は、本文との間と同じ。1 つ目の値を使う)
      const ffy = trimXmlOpt(this.attr(n, 'axf:float-float-margin-y'));
      if (ffy && ffy !== 'auto' && ffy !== 'none' && ffy !== 'normal') {
        const v = lens('axf:float-float-margin-y')?.[0];
        if (v !== undefined) place.floatMarginB = v;
      }
    } else if (f === 'none') this.note(msg('float="none" は start として扱いました', 'float="none" was treated as start'));
    // 段組の領域の全体を基準にする角の float (axf:float-reference="multicol"・"page"): 中身の block-container の幅が gr (段と段間を交互に数える
    // 長さ) なら、その幅で、またぐ段のそれぞれに置く (組版の LFloat.spanGr。1 つの箱に組む段組の中だけ。ほかは、いまの段の角)
    let spanGr: number | undefined;
    if (atY && ah && (ah.ref === 'multicol' || ah.ref === 'page')) {
      const firstEl = this.els(n).find((e) => this.name(e) === 'block-container' || this.name(e) === 'block');
      const w = firstEl ? /^[\t\n\r ]*([\d.]+)gr[\t\n\r ]*$/i.exec(this.attr(firstEl, 'width') ?? '') : null;
      if (w) spanGr = parseFloat(w[1]);
    }
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    // gr の幅は、組版が段の幅から決めるので、中身の width の gr は報告しない
    const grWas = this.grWidthOk;
    if (spanGr !== undefined) this.grWidthOk = true;
    let kids: ReturnType<typeof this.children>;
    try {
      kids = this.children(n, c2);
    } finally {
      this.grWidthOk = grWas;
    }
    const out: LFloat = { type: 'float', float: side, anchorIsContent: true, ...style, children: kids, ...(columnBefore ? { beforeInColumn: true } : {}), ...(atY ? { atY } : {}), ...(spanGr !== undefined ? { spanGr } : {}), ...(pageTarget !== undefined && pageTarget >= 1 ? { ahPage: pageTarget } : {}), ...(breakY ? { ahBreakY: true as const } : {}), ...(Object.keys(place).length ? { ahPlace: place } : {}) };
    // clear (§7.19.1): fo:float も、その側の先の float の下に置く (組版の FloatBox.clear)
    const clr = this.clearOf(n);
    if (clr) out.clear = clr;
    // アンテナハウス互換: 前方 float の領域の終わりでも、最後の float の内容の space-after を残す (見本の region-2 で、
    // 最後の前方 float と xsl-before-float-separator の間が空く)。仕様どおりのときは捨てる (XSL 1.1 §4.3.1)
    if (side === 'before' && !this.spec) out.keepTrailingSpace = true;
    // 幅は、内容の最初のブロックの寸法から拾う
    const first = kids.find((k) => typeof k !== 'string' && (k.type === 'block' || k.type === 'block-container')) as (LBlock | LBlockContainer) | undefined;
    // 内容のブロックが負の start-indent / end-indent で本文の外へはみ出す形は、余白に置く傍注
    // (indent = margin + 枠 + パディングで判定する。start-indent="0" に枠を付けた形は margin が僅かに負になるが、はみ出しではない)
    const fm = (first?.margin ?? {}) as Record<string, number>;
    const fb = (first?.border ?? {}) as Record<string, { width: number } | undefined>;
    const fp = (first?.padding ?? {}) as Record<string, number>;
    const indentOf = (side: string) => (fm[side] ?? 0) + (fb[side]?.width ?? 0) + (fp[side] ?? 0);
    if (side !== 'before' && indentOf(this.phys('start', ctx.wm, ctx.rtl)) < 0 && indentOf(this.phys('end', ctx.wm, ctx.rtl)) < 0) {
      out.marginal = true;
      return out;
    }
    // 寸法には、内容のブロックの margin + 枠 + パディングを足す (内容のブロックの配置の矩形がフロートに収まるように。0 以下の側は足さない)。
    // 行の進む方向 (start-indent・end-indent) も、ブロックの進む方向 (上下の margin など) も足す: ブロックの進む方向を足さないと、
    // float の箱が中身より低く、後ろの行が中身の下端に重なる (アンテナハウスの見本 axf-float-x-alternate-1 の、margin-top・margin-bottom の付いた中身)
    const extra = (a: string, b: string) => Math.max(indentOf(a), 0) + Math.max(indentOf(b), 0);
    if (first && first.width) out.width = first.width + extra('left', 'right');
    if (first && first.height) out.height = first.height + extra('top', 'bottom');
    return out;
  }

  // ── footnote ──
  private footnote(n: XEl, ctx: Ctx): LFootnote {
    this.report.counts.footnotes++;
    const els = this.els(n);
    const refEl = els.find((e) => this.name(e) !== 'footnote-body');
    const body = els.find((e) => this.name(e) === 'footnote-body');
    const label = trimXml((refEl?.textContent ?? '').replace(/[\t\n\r ]+/g, ''));
    // fo:footnote・fo:footnote-body に書いた継承される特性 (font-weight・color・text-align・line-height など。§5.1.4) は、
    // footnote → footnote-body の順に重ねて、本体へ伝える
    const fnStyle = this.textStyle(n, ctx);
    const bodyStyle = body ? this.textStyle(body, fnStyle.ctx) : fnStyle;
    const c2 = bodyStyle.ctx;
    const out: LFootnote = { type: 'footnote', bodyLabel: false, ...fnStyle.style, ...(body ? bodyStyle.style : {}), ...c2.inh, children: body ? this.children(body, c2) : [] };
    // 数の line-height を書いたら、受け継いだ長さの line-height は残さない
    if (c2.inh?.lineHeightPt === undefined) delete out.lineHeightPt;
    // 脚注本体の文字の大きさは、周りから受け継いだ値 (FO の継承。HTML 向けの既定の 0.8 倍は使わない)
    if (out.fontSize === undefined) out.fontSize = c2.fontSize;
    if (label) out.label = label;
    // タグ付き PDF: 本体 (fo:footnote-body) は注 (Note)、参照の印は、その前の参照 (Reference)。頭の番号は、本体の中に書いたもの
    // (組版は番号を付けない: bodyLabel が false)
    if (this.sb && body) {
      out.tag = this.sb.st(body);
      this.sb.footnote(out, out.tag, false);
    }
    // 参照記号は、FO の参照側 inline の書式 (文字の大きさ・baseline-shift) で組む
    const refInline = refEl && this.name(refEl) === 'inline' ? refEl : refEl ? this.els(refEl).find((e) => this.name(e) === 'inline') : undefined;
    if (refEl) {
      // 大きさと上げ下げのほかの書式 (書体・太さ・斜体・色・飾り線) も、参照側の inline から
      if (refInline) {
        const rs = this.textStyle(refInline, ctx).style;
        const picked: NonNullable<LFootnote['referenceStyle']> = {};
        if (rs.fontFamily !== undefined) picked.fontFamily = rs.fontFamily;
        if (rs.fontWeight !== undefined) picked.fontWeight = rs.fontWeight;
        if (rs.fontStyle !== undefined) picked.fontStyle = rs.fontStyle;
        if (rs.color !== undefined) picked.color = rs.color;
        if (rs.textDecoration !== undefined) picked.textDecoration = rs.textDecoration;
        if (Object.keys(picked).length) out.referenceStyle = picked;
      }
      const fsAttr = refInline ? this.attr(refInline, 'font-size') : undefined;
      if (fsAttr) {
        const v = /%$/.test(fsAttr) ? parseFloat(fsAttr) / 100 : /em$/.test(fsAttr) ? parseFloat(fsAttr) : (this.len(fsAttr, ctx.fontSize) ?? ctx.fontSize) / ctx.fontSize;
        if (v > 0) out.referenceScale = v;
      } else out.referenceScale = 1;
      const bs = refInline ? this.attr(refInline, 'baseline-shift') : undefined;
      // 互換モードの super は、親の字の大きさの 1/3 (上の inline と同じ)
      if (bs === 'super' && !this.spec) out.referenceShift = ctx.fontSize / 3;
      else if (bs === 'super' || bs === 'sub') out.referenceShift = bs;
      else if (bs && bs !== 'baseline') {
        const fsRef = (out.referenceScale ?? 1) * ctx.fontSize;
        const v = this.len(bs, fsRef, this.lineHeightOf(ctx));
        out.referenceShift = v ?? 'none';
      } else out.referenceShift = 'none';
    }
    return out;
  }

  // ───────────────────────── タグ付き PDF の構造 ─────────────────────────

  /** タグ付き PDF の構造の木を作る仕組み (ImportOptions.tagged のときだけ) */
  private sb?: StructureBuilder<XEl>;
  /** FO の要素の文書の順 (前順の番号) */
  private foOrder = new Map<XEl, number>();
  /** 要素の言語 (自分か祖先の xml:lang・language と country。無ければ '') */
  private langMemo = new Map<XEl, string>();

  /**
   * 構造の木を作り始める (根元は文書。ISO 32000-1 §14.8.4.2 の Document)。文書の言語は fo:root の言語、無ければ最初の
   * fo:page-sequence の言語 (XSL 1.1 §7.10.1 の language・country、§7.31.24 の xml:lang)
   */
  private startStructure(root: XEl) {
    // 要素を前順にたどって、文書の順を振る (明示のスタック。入れ子の深さは indexParents が MAX_FO_NEST で抑えている)
    const stack: XEl[] = [root];
    let k = 0;
    while (stack.length) {
      const e = stack.pop()!;
      this.foOrder.set(e, k++);
      const kids = this.els(e);
      for (let j = kids.length - 1; j >= 0; j--) stack.push(kids[j]);
    }
    const firstSeq = (function find(this: Importer, el: XEl): XEl | undefined {
      for (const c of this.els(el)) {
        const n = this.name(c);
        if (n === 'page-sequence') return c;
        if (n === 'page-sequence-wrapper') {
          const f = find.call(this, c);
          if (f) return f;
        }
      }
      return undefined;
    }).call(this, root);
    const lang = this.structLang(root) || (firstSeq ? this.structLang(firstSeq) : '');
    if (lang) this.langMemo.set(root, lang);
    this.sb = new StructureBuilder<XEl>(
      {
        parent: (e) => this.parents.get(e),
        order: (e) => this.foOrder.get(e) ?? this.foOrder.size,
        describe: (e) => this.structDesc(e),
        // fo:list-item の子 (fo:list-item-label・fo:list-item-body) は、自分で記号・本文になる
        liBody: false,
      },
      root,
      lang ? { lang } : {},
    );
  }

  /** 要素の言語 (BCP 47 の形。xml:lang か language、地域の無い言語には country を足す。無ければ '') */
  private structLang(e: XEl | undefined): string {
    if (!e) return '';
    const memo = this.langMemo.get(e);
    if (memo !== undefined) return memo;
    const own = this.ownLang(e);
    const v = own ?? this.structLang(this.parents.get(e));
    this.langMemo.set(e, v);
    return v;
  }

  /** 要素そのものに書いた言語 (書いていなければ undefined。language="none" は '') */
  private ownLang(e: XEl): string | undefined {
    const x = trimXmlOpt(e.getAttribute?.('xml:lang')) || trimXmlOpt(e.getAttribute?.('language'));
    if (!x) return undefined;
    if (x === 'none') return '';
    // country は ISO 3166 の符号 (3 字・3 桁の数字でもよい)。言語のタグの地域の 2 字に直す (RFC 5646 §2.2.4)
    const c = trimXmlOpt(e.getAttribute?.('country'));
    const country = c && c !== 'none' ? countryToRegion(c) : undefined;
    return !x.includes('-') && country ? `${x}-${country}` : x;
  }

  /**
   * FO の要素の構造の型 (XSL 1.1 の各要素の節の意味から、ISO 32000-1 §14.8.4 の標準の型に当てる)。undefined は構造を作らない
   * (中身は親の構造に入る)、'Artifact' は飾り。
   * - role (XSL 1.1 §7.5.2: 代わりの描き方への手がかり) の値が標準の型の名前なら、その型にする
   * - アンテナハウスの拡張 (AH Formatter のオンラインマニュアル「PDF出力」のタグ付きPDF・「拡張仕様」。
   *   https://www.antenna.co.jp/AHF/help/ja/ahf-pdf.html#taggedpdf 、https://www.antenna.co.jp/AHF/help/ja/ahf-ext.html 、2026-11-20 取得):
   *   axf:pdftag は構造の型の名前 (Artifact なら飾り、空 ('' と書いたもの) なら構造を作らない)、axf:alttext は図の代わりの文、
   *   axf:expansion-text は略語の展開。どれも接頭辞の付いた拡張なので、互換の指定に関わらず読む。
   *   標準の型でない名前 (role・axf:pdftag) は、独自の型として書き、RoleMap で既定の型に写す (§14.7.3)
   */
  private structDesc(e: XEl): StructDesc | 'Artifact' | undefined {
    if (!this.isFo(e)) return undefined;
    const name = this.name(e);
    let role: string | undefined;
    switch (name) {
      case 'page-sequence':
        role = 'Part';
        break;
      // 柱 (fo:static-content) は、ページの飾り (組版の木の staticContent。StructureBuilder.finish が Pagination にする)
      case 'static-content':
      case 'leader':
        return 'Artifact';
      case 'block':
        role = this.blockHasLine(e) ? 'P' : 'Div';
        break;
      case 'block-container':
      case 'float':
      case 'table-and-caption':
        role = 'Div';
        break;
      case 'table-caption':
        role = 'Caption';
        break;
      case 'table':
        role = 'Table';
        break;
      case 'table-header':
        role = 'THead';
        break;
      case 'table-body':
        role = 'TBody';
        break;
      case 'table-footer':
        role = 'TFoot';
        break;
      case 'table-row':
        role = 'TR';
        break;
      case 'table-cell':
        // fo:table-header の中のセルは見出しのセル (列の見出し)
        role = this.inTableHeader(e) ? 'TH' : 'TD';
        break;
      case 'list-block':
        role = 'L';
        break;
      case 'list-item':
        role = 'LI';
        break;
      case 'list-item-label':
        role = 'Lbl';
        break;
      case 'list-item-body':
        role = 'LBody';
        break;
      case 'basic-link':
        role = 'Link';
        break;
      // 割注 (kumiori:warichu="auto" の fo:inline。warichuOf) は Warichu (ISO 32000-1 §14.8.4.4)。中身は WT、前後の括弧は WP
      // (割注として組まない fo:inline (ブロックを含むもの・中身の無いもの) は、構造も作らない。isWarichuInline)
      case 'inline':
        if (this.isWarichuInline(e)) role = 'Warichu';
        break;
      case 'footnote-body':
        role = 'Note';
        break;
      case 'external-graphic': {
        // MathML の外部ファイル (externalMath と同じ見分け方。ファイルは読まない) は数式
        const src = this.attr(e, 'src') ?? '';
        role = /mathml/i.test(this.attr(e, 'content-type') ?? '') || /\.mml\W*\)?\W*$/i.test(src) ? 'Formula' : 'Figure';
        break;
      }
      case 'instream-foreign-object': {
        const fr = this.foreignRoot(e);
        role = fr && this.name(fr) === 'math' ? 'Formula' : 'Figure';
        break;
      }
    }
    const node: StructDesc['node'] = { role: role ?? '' };
    // 言語: 要素に書いた言語が、親の要素の言語と違うときだけ (§14.9.2)
    const own = this.ownLang(e);
    if (own && own !== this.structLang(this.parents.get(e))) node.lang = own;
    const expansion = this.attr(e, 'axf:expansion-text');
    if (expansion) node.expansion = expansion;
    // 構造の型の名前の指定: axf:pdftag (拡張)、role (標準の性質。標準の型の名前のときだけ型にし、ほかの名前は独自の型)
    const pdftag = this.attr(e, 'axf:pdftag');
    const named = pdftag !== undefined ? trimXml(pdftag.replace(/^(['"])(.*)\1$/, '$2')) : this.attr(e, 'role');
    if (pdftag !== undefined && named === '') return undefined;
    if (named === 'Artifact') return 'Artifact';
    const inline = /^(inline|wrapper|bidi-override|character|page-number|page-number-citation|page-number-citation-last|inline-container)$/.test(name);
    if (named && STANDARD_STRUCT_TYPES.has(named)) node.role = named;
    // 名前の長さの上限は 127 バイト (ISO 32000-1 付録 C.2 Table C.1・ISO 19005-2 §6.1.13)。PDF の名前は UTF-8 のバイトで書くので、
    // 字の数でなくバイトの数で数える (和字は 1 字 3 バイト)。超える名前は独自の型にせず、標準の型にする
    else if (named && named.length <= 127 && new TextEncoder().encode(named).length <= 127 && /^[^\0\t\n\f\r ()<>[\]{}/%#]+$/.test(named)) {
      node.custom = named;
      node.role ||= inline ? 'Span' : 'Div';
    }
    // 行の中の要素は、言語・展開の違うときだけ Span にする (言語・展開は構造の節に書く)
    if (!node.role) {
      if (!inline || (!node.lang && !node.expansion)) return undefined;
      node.role = 'Span';
    }
    if (node.role === 'Figure' || node.role === 'Formula') {
      const fr = name === 'instream-foreign-object' ? this.foreignRoot(e) : undefined;
      const alt = this.attr(e, 'axf:alttext') || (fr && this.name(fr) === 'math' ? fr.getAttribute?.('alttext') : undefined);
      if (alt) node.alt = alt;
    } else if (node.role === 'Link') {
      const alt = this.attr(e, 'axf:alttext');
      if (alt) node.alt = alt;
    }
    if (node.role === 'TH' || node.role === 'TD') this.cellStruct(e, node);
    // 注 (Note) は ID を持つ (ISO 14289-1 §7.9)。要素 (か fo:footnote) の id、無ければ作る
    if (node.role === 'Note') {
      const fn = this.parents.get(e);
      node.sid = e.getAttribute?.('id') || (fn && this.name(fn) === 'footnote' ? fn.getAttribute?.('id') : undefined) || `note-${this.seqOrd ? `${this.seqOrd}-${(this.foOrder.get(e) ?? 0) - this.seqFoBase}` : (this.foOrder.get(e) ?? 0)}`;
    }
    return { node };
  }

  /** fo:block が行を持つか (子に、空白でない字か行の中の要素がある): 段落 (P)。ブロックだけを持つなら Div */
  private blockHasLine(e: XEl): boolean {
    for (const c of Array.from(e.childNodes)) {
      if ((c.nodeType === 3 || c.nodeType === 4) && !isXmlSpaceOnly(c.textContent ?? '')) return true;
      if (c.nodeType !== 1) continue;
      if (!this.isFo(c)) return true;
      if (!/^(block|block-container|table|table-and-caption|list-block|float|marker|wrapper|change-bar-begin|change-bar-end|initial-property-set)$/.test(this.name(c))) return true;
    }
    return false;
  }

  /** 表のセルが fo:table-header の中か */
  private inTableHeader(e: XEl): boolean {
    for (let a = this.parents.get(e); a; a = this.parents.get(a)) {
      const n = this.name(a);
      if (n === 'table-header') return true;
      if (n === 'table-body' || n === 'table-footer' || n === 'table') return false;
    }
    return false;
  }

  /**
   * 表のセルの構造の属性 (ISO 32000-1 §14.8.5.7): またぐ行・列の数と、見出しのセルの向き。fo:table-header の中のセルは列の見出し。
   * 本体の行の見出しのセル (role・axf:pdftag で TH にしたもの) は、同じ行に見出しでないセルがあれば行の見出し、行のセルがみな見出しなら列の見出し
   * (HTML §4.9.12.2 の auto の決め方と同じ。XSL 1.1 に見出しの向きの性質は無い)
   */
  private cellStruct(e: XEl, n: Omit<StructNode, 'kids' | 'parent'>) {
    const cs = parseInt(e.getAttribute?.('number-columns-spanned') ?? '1', 10);
    const rs = parseInt(e.getAttribute?.('number-rows-spanned') ?? '1', 10);
    if (cs > 1) n.colSpan = Math.min(cs, 1000);
    if (rs > 1) n.rowSpan = Math.min(rs, 65534);
    if (n.role === 'TH') n.scope = this.inTableHeader(e) || !this.rowHasDataCell(e) ? 'Column' : 'Row';
  }

  /** セル e の行に、見出しでないセル (role・axf:pdftag で TH にしていない fo:table-cell) があるか */
  private rowHasDataCell(e: XEl): boolean {
    const row = this.parents.get(e);
    if (!row) return false;
    return this.els(row).some((c) => {
      if (this.name(c) !== 'table-cell') return false;
      const tag = trimXml((c.getAttribute?.('axf:pdftag') ?? c.getAttribute?.('role') ?? '').replace(/^(['"])(.*)\1$/, '$2'));
      return tag !== 'TH';
    });
  }

  // ───────────────────────── 表・リスト ─────────────────────────

  private tableAndCaption(n: XEl, ctx: Ctx) {
    const out: Array<{ v: LBlockLevel | LInlineLevel; block: boolean }> = [];
    // table-and-caption 自身の書式 (文字の大きさ・余白など) は、見出しと表を包むブロックにする
    const { style, ctx: c1 } = this.textStyle(n, ctx);
    const box = this.boxStyle(n, c1, ctx);
    // 子が継承する indent = table-and-caption の内容端 (block と同じ。子の start-indent は参照領域の端から測る値)
    const edge = (side: 'top' | 'right' | 'bottom' | 'left') =>
      ((box.margin as Record<string, number> | undefined)?.[side] ?? 0) + ((box.padding as Record<string, number> | undefined)?.[side] ?? 0) + ((box.border as Record<string, { width: number } | undefined> | undefined)?.[side]?.width ?? 0);
    const es = edge(this.phys('start', ctx.wm, ctx.rtl));
    const ee = edge(this.phys('end', ctx.wm, ctx.rtl));
    const c2: Ctx = { ...c1, startIndent: ctx.startIndent + es, endIndent: ctx.endIndent + ee, ...(ctx.width !== undefined && box.width === undefined ? { width: Math.max(ctx.width - es - ee, 0) } : {}) };
    const caption = this.els(n).find((e) => this.name(e) === 'table-caption');
    const table = this.els(n).find((e) => this.name(e) === 'table');
    const cs = this.attr(n, 'caption-side') ?? 'before';
    // 互換モード: 見出し (table-caption) の space-before・space-after は使わない
    const captionBlocks = () => {
      const cap = this.element(caption!, c2);
      // intrusion-displace の auto (§7.19.3): fo:table-caption は参照領域 (§6.7.5) なので block と同じ (LBlock.displaceAsBlock)
      if ((trimXmlOpt(this.inheritedAttr(caption!, 'intrusion-displace')) ?? 'auto') === 'auto')
        for (const o of cap) if (typeof o.v !== 'string' && o.v.type === 'block') (o.v as LBlock).displaceAsBlock = true;
      if (!this.spec)
        for (const o of cap)
          if (typeof o.v !== 'string' && o.v.type === 'block') {
            const b = o.v as LBlock;
            const m = b.margin as Record<string, number> | undefined;
            if (m) {
              const { top: _t, bottom: _b, ...rest } = m;
              b.margin = rest as LBlock['margin'];
            }
            delete b.spaceBeforePrecedence;
            delete b.spaceAfterPrecedence;
          }
      return cap;
    };
    if (caption && cs !== 'after' && cs !== 'end') out.push(...captionBlocks());
    if (table) {
      // display-align は継承される (§7.14.4): table-and-caption の指定を、表のセルが引き継ぐ
      const prevDA = this.inheritedDisplayAlign;
      this.inheritedDisplayAlign = this.attr(n, 'display-align') ?? prevDA;
      const t = this.element(table, c2);
      this.inheritedDisplayAlign = prevDA;
      // 表は、table-and-caption の text-align (継承される) に従って寄せる (§6.7.2)。寄せ方は組むときに、継承した値で決める
      for (const o of t) if (typeof o.v !== 'string' && o.v.type === 'table') (o.v as LTable).alignByTextAlign = true;
      pushAll(out, t);
    }
    if (caption && (cs === 'after' || cs === 'end')) out.push(...captionBlocks());
    // 書式も id も無ければ包まない (id があれば、ページ番号の参照・リンクの飛び先にするため包む)
    if (!Object.keys(style).length && !Object.keys(box).length && !this.attr(n, 'id')) return out;
    return [{ v: { type: 'block', ...this.idOf(n), ...style, ...(box as object), children: out.map((o) => o.v) } as LBlock, block: true }];
  }

  /** table-cell の column-number (列の番号。1 から) */
  private cellColumn = new WeakMap<LTableCell, number>();
  /** table-cell の幅の指定 (pt) */
  private cellWidth = new WeakMap<LTableCell, number>();

  /**
   * 列の幅の指定が無い列は、その列のセル (列をまたがないもの) の幅の指定の最大を列の幅にする
   * (例: inline-progression-dimension="75mm" のセルの列は 75mm)
   */
  private columnsFromCellWidths(tbl: LTable) {
    const rows = [...(tbl.header?.rows ?? []), ...tbl.body.rows, ...(tbl.footer?.rows ?? [])];
    const widths: number[] = [];
    const occupiedUntil: number[] = [];
    rows.forEach((r, j) => {
      let col = 0;
      for (const cell of r.cells) {
        while ((occupiedUntil[col] ?? -1) >= j) col++;
        const cs = Math.max(cell.colSpan ?? 1, 1);
        const w = this.cellWidth.get(cell);
        if (cs === 1 && w !== undefined) widths[col] = Math.max(widths[col] ?? 0, w);
        const rs = Math.max(cell.rowSpan ?? 1, 1);
        if (rs > 1) for (let k = 0; k < cs; k++) occupiedUntil[col + k] = j + rs - 1;
        col += cs;
      }
    });
    if (!widths.some((w) => w !== undefined)) return;
    const n = Math.max(tbl.columns.length, widths.length);
    for (let k = 0; k < n; k++) {
      const c = tbl.columns[k] ?? (tbl.columns[k] = { type: 'table-column' });
      if (c.width === undefined && widths[k] !== undefined) c.width = widths[k];
    }
    // 列の幅が決まったので、中身に合わせる自動レイアウトをやめる (すべての列の幅が決まったときだけ)
    if (tbl.columns.every((c) => c.width !== undefined)) {
      delete tbl.fitContent;
      delete tbl.fillContent;
    }
  }

  /**
   * fo:table-column の背景の色 (XSL 1.1 §6.7.4: 列は背景だけの領域を作る。§6.7.3 の描く順は CSS2 §17.5.1 の表の層: 列の上に
   * 行のグループ・行・セル) を、背景の無いセルに移す。行・行のグループの背景は、読み込みでセルに移してあるので、セルに背景が無ければ、
   * その上の層は透明。列をまたぐセルは、またぐ列がどれも同じ色のときだけ (違う色の列の部分を塗り分けない)
   */
  private columnBackgrounds(tbl: LTable, colBg: ReadonlyArray<string | undefined>) {
    for (const group of [tbl.header?.rows ?? [], tbl.body.rows, tbl.footer?.rows ?? []]) {
      const occupiedUntil: number[] = [];
      group.forEach((r, j) => {
        let col = 0;
        for (const cell of r.cells) {
          while ((occupiedUntil[col] ?? -1) >= j) col++;
          const cs = Math.max(cell.colSpan ?? 1, 1);
          const bg = colBg[col];
          if (bg && !cell.backgroundColor && !cell.backgroundImage) {
            let same = true;
            for (let k = 1; k < cs; k++) if (colBg[col + k] !== bg) same = false;
            if (same) {
              cell.backgroundColor = bg;
              this.clipBackground(cell);
            }
          }
          const rs = Math.max(cell.rowSpan ?? 1, 1);
          if (rs > 1) for (let k = 0; k < cs; k++) occupiedUntil[col + k] = j + rs - 1;
          col += cs;
        }
      });
    }
  }

  /**
   * column-number を指定したセルを、その列に置く (§7.28.1)。飛ばした列には中身の無いセルを入れる。
   * 行をまたぐセルが占める列は飛ばす (組むときと同じ規則)
   */
  private placeByColumnNumber(rows: LTableRow[], nColumns: number) {
    if (!rows.some((r) => r.cells.some((c) => this.cellColumn.has(c)))) return;
    const occupiedUntil: number[] = [];
    rows.forEach((r, j) => {
      const out: LTableCell[] = [];
      let col = 0;
      const skip = () => {
        while ((occupiedUntil[col] ?? -1) >= j) col++;
      };
      for (const cell of r.cells) {
        skip();
        const want = (this.cellColumn.get(cell) ?? 0) - 1;
        while (want > col && (nColumns === 0 || col < Math.max(nColumns, want + 1))) {
          out.push({ type: 'table-cell', children: [] });
          col++;
          skip();
        }
        out.push(cell);
        const cs = Math.max(cell.colSpan ?? 1, 1);
        const rs = Math.max(cell.rowSpan ?? 1, 1);
        if (rs > 1) for (let k = 0; k < cs; k++) occupiedUntil[col + k] = j + rs - 1;
        col += cs;
      }
      r.cells = out;
    });
  }

  /** 組んでいる表の empty-cells (表・行グループ・行の指定。セルが受け継ぐ) と、罫線を分ける表か */
  private emptyCells?: string;
  private separateTable = false;
  /**
   * 今読んでいる表の列の幅 (pt。決まらない列は undefined) と、セルを置く位置 (行の中の列・行をまたぐセルが埋める列の残りの行数)。
   * セルの中の百分率の基準 (セルの内容の幅) を決めるのに使う
   */
  private grid?: { cols: Array<number | undefined>; spacing: number; collapse: boolean; col: number; busy: number[] };

  /** table-and-caption から表へ引き継ぐ display-align */
  private inheritedDisplayAlign?: string;

  private table(n: XEl, ctx: Ctx): LTable {
    const savedEC = [this.emptyCells, this.separateTable, this.grid] as const;
    this.emptyCells = this.attr(n, 'empty-cells') ?? this.emptyCells;
    // border-collapse は継承する性質 (XSL 1.1 §7.28.3 の Inherited: yes。CSS 2.1 §17.6 も)。表の要素に無ければ、指定のある最も近い祖先の値
    this.separateTable = this.inheritedAttr(n, 'border-collapse') === 'separate';
    this.grid = undefined;
    try {
      return this.tableInner(n, ctx);
    } finally {
      [this.emptyCells, this.separateTable, this.grid] = savedEC;
    }
  }

  private tableInner(n: XEl, ctx: Ctx): LTable {
    this.report.counts.tables++;
    const { style, ctx: c2a } = this.textStyle(n, ctx);
    // 罫線をつぶした表 (border-collapse の初期値 collapse。§7.28.3) は、表の罫線をグリッド線に置く (boxStyle の collapsedBorder)。
    // 互換モードも同じ: アンテナハウスの見本の PDF (サンプル FO 集の table-border-conflict-resolution-1。表の罫線 5pt) では、
    // 外枠が本文の端より罫線の半分だけ外にあり、外周のグリッド線が本文の端にそろう
    const collapsedBorder = !this.separateTable;
    const box = this.boxStyle(n, c2a, ctx, true, collapsedBorder);
    // 仕様モード: 表の start-indent・end-indent の計算値 (§5.3.2: 受け継いだ値 + margin + border + padding、または指定の値) を、
    // 行グループ・行・セルを通して、セルの中のブロックへ受け継ぐ (§7.11.7・§7.11.8 は継承される性質。XSL 1.1 では fo:table は
    // 参照領域ではないので、外の字下げも受け継ぐ)。互換モードは従来どおり (セルの中は、セルの内容の端を 0 にして組む)
    let c2 = c2a;
    if (this.spec) {
      const edge = (side: 'top' | 'right' | 'bottom' | 'left') =>
        ((box.margin as Record<string, number> | undefined)?.[side] ?? 0) + ((box.padding as Record<string, number> | undefined)?.[side] ?? 0) + (collapsedBorder ? 0 : ((box.border as Record<string, { width: number } | undefined> | undefined)?.[side]?.width ?? 0));
      c2 = { ...c2a, startIndent: ctx.startIndent + edge(this.phys('start', ctx.wm, ctx.rtl)), endIndent: ctx.endIndent + edge(this.phys('end', ctx.wm, ctx.rtl)) };
    }
    // 表の幅: 指定が無ければ、親の内容の幅から inline 方向の余白 (start-indent・end-indent から決まる) を引いた幅
    const mg = box.margin as Record<string, number | undefined> | undefined;
    const sideMargins = c2.wm === 'horizontal-tb' ? (mg?.left ?? 0) + (mg?.right ?? 0) : (mg?.top ?? 0) + (mg?.bottom ?? 0);
    const tw = box.width ?? (ctx.width !== undefined ? ctx.width - sideMargins : undefined);
    const els = this.els(n);
    const columns: LTableColumn[] = [];
    // column-width の百分率は、表の幅に対する値 (§7.28.4)。幅の指定の無い表で、列の幅がすべて百分率で合計がほぼ 100% なら、
    // 表の幅を比で分ける (表の幅は組むときに決まる。縦書きの表でも、表の inline 方向の幅に対して決まる)
    const colEls = els.filter((e) => this.name(e) === 'table-column');
    const pcts = colEls.map((c) => this.attr(c, 'column-width') ?? '');
    const allPct = box.width === undefined && pcts.length > 0 && pcts.every((v) => /%$/.test(v));
    const pctSum = allPct ? colEls.reduce((a, c, k) => a + parseFloat(pcts[k]) * (this.colInt(this.attr(c, 'number-columns-repeated'), 'number-columns-repeated') || 1), 0) : 0;
    const pctAsRatio = allPct && Math.abs(pctSum - 100) < 0.5;
    /** visibility="collapse" の列 (§7.30.17。collapseRowsColumns が取り除く) */
    const collapsedCols = new Set<number>();
    /** 列の背景の色 (§6.7.4 の性質の一覧の background-color。columnBackgrounds がセルに移す) */
    const colBg: Array<string | undefined> = [];
    for (const c of colEls) {
      const rep = this.colInt(this.attr(c, 'number-columns-repeated') ?? '1', 'number-columns-repeated') || 1;
      const cw = this.attr(c, 'column-width') ?? '';
      let width: LTableColumn['width'];
      let extra = 0;
      // proportional-column-width() を含む式 (例: proportional-column-width(2)+2pc。§5.10.4)
      const pv = /proportional-column-width/.test(cw) ? evalExpr(cw, { fs: c2.fontSize, pct: tw, proportional: true }) : undefined;
      if (pv && pv.prop > 0) {
        width = `${pv.prop}*` as `${number}*`;
        extra = pv.pt;
      } else if (pv) width = pv.pt;
      else if (/%$/.test(cw)) width = tw && !pctAsRatio ? ((parseFloat(cw) / 100) * tw) : (`${parseFloat(cw)}*` as `${number}*`);
      else width = this.len(cw, c2.fontSize, tw);
      // 列の罫線 (collapse の表でだけ使う。§6.7.4) と、その優先順位 (collapse-with-precedence の表でだけ使う)
      const colBorder = this.border(c, c2);
      const colPrec = this.borderPrecedence(c, c2.wm, c2.rtl);
      // column-number があればその位置に置く (飛ばした列は幅の指定の無い列)
      const num = this.colInt(this.attr(c, 'column-number'), 'column-number');
      let at = num > 0 ? num - 1 : columns.length;
      if (trimXmlOpt(this.attr(c, 'visibility')) === 'collapse') for (let k = 0; k < rep; k++) collapsedCols.add(at + k);
      const bgc = this.color(this.attr(c, 'background-color'));
      if (bgc && bgc !== 'transparent') for (let k = 0; k < rep; k++) colBg[at + k] = bgc;
      for (let k = 0; k < rep; k++, at++) {
        while (columns.length < at) columns.push({ type: 'table-column' });
        columns[at] = { type: 'table-column', ...(width !== undefined ? { width } : {}), ...(extra ? { widthExtra: extra } : {}), ...(colBorder ? { border: colBorder } : {}), ...(colPrec ? { borderPrecedence: colPrec } : {}) };
      }
    }
    const tbl: LTable = { type: 'table', ...this.idOf(n), ...style, ...(box as object), columns, body: { type: 'table-body', rows: [] } };
    // 表の前後のつながりを、行のつながりと強さで比べる (仕様どおりのモード。互換モードは、表を 1 つの箱として扱う。前のとおり)
    if (this.spec) tbl.keepRowsSpec = true;
    // 幅も列の幅も指定の無い自動レイアウトの表 (table-layout の初期値 auto) は、列の幅を中身に合わせる
    if (box.width === undefined && this.attr(n, 'table-layout') !== 'fixed' && columns.every((c) => c.width === undefined)) {
      tbl.fitContent = true;
      tbl.fitContentRule = 'max-ratio';
    } else if (box.width !== undefined && this.attr(n, 'table-layout') !== 'fixed' && columns.every((c) => c.width === undefined)) {
      // 幅の指定があっても、table-layout が auto (初期値) なら自動レイアウト (§6.7.3): 列の幅は中身から決める。
      // 入りきらないときの配り方は、互換モードでは、どの列も最小と最大の長さの間を同じ比で配る (中身の短い列も最大の長さに留めない)。
      // アンテナハウスの見本 axf-justify-rowspan-height-1 (width="80%" の表の 1 列目「Table Header1」を、最小の長さの近くまで狭めて 2 行に折る) と合う
      tbl.fillContent = true;
      tbl.fitContentRule = this.spec ? 'max-ratio' : 'interpolate-all';
    }
    // border-collapse の初期値は collapse (§7.28.3。継承する性質なので、祖先の値を受け継ぐ: table の separateTable)
    tbl.borderCollapse = this.separateTable ? 'separate' : 'collapse';
    // collapse-with-precedence (§7.28.3): 罫線を重ね、線分ごとに優先順位のいちばん高い罫線を選ぶ (tableBorders.ts)
    if (tbl.borderCollapse === 'collapse' && this.inheritedAttr(n, 'border-collapse') === 'collapse-with-precedence') tbl.collapsePrecedence = true;
    const tblPrec = this.borderPrecedence(n, c2.wm, c2.rtl);
    if (tblPrec) tbl.borderPrecedence = tblPrec;
    // 罫線を分ける表のセルの間隔 (border-separation §7.28.5。一括指定 border-spacing は「inline 方向 block 方向」の順)
    if (tbl.borderCollapse === 'separate') {
      const fsT = c2.fontSize;
      const sh = trimXmlOpt(this.attr(n, 'border-separation') ?? this.attr(n, 'border-spacing'))?.split(/[\t\n\r ]+/);
      const si = this.len(this.attr(n, 'border-separation.inline-progression-direction') ?? sh?.[0], fsT) ?? 0;
      const sb = this.len(this.attr(n, 'border-separation.block-progression-direction') ?? sh?.[1] ?? sh?.[0], fsT) ?? 0;
      if (si > 0 || sb > 0) tbl.borderSpacing = { i: si, b: sb };
    }
    // 互換モード: 内側の罫線は後ろのセルが全体の太さで持つ。仕様モードは半分ずつ (§6.7.10)
    if (!this.spec && tbl.borderCollapse === 'collapse') tbl.collapseToAfterCell = true;
    const tAlign = this.attr(n, 'display-align') ?? this.inheritedDisplayAlign;
    // 列の幅が長さで決まる列 (自動レイアウトの表は中身で決まるので使わない)
    if (!tbl.fitContent && !tbl.fillContent) {
      // 比例の列 (proportional-column-width。§5.10.4): 表の幅が分かり、どの列にも幅があれば、長さの列と間隔を引いた残りを比で分けた幅
      // (中の百分率の基準にする。前は、比例の列のセルの中の百分率を、表の幅で解き、width="100%" の表がセルの外へはみ出した)
      const spacing = tbl.borderSpacing?.i ?? 0;
      const props = columns.reduce((a, c) => a + (typeof c.width === 'string' ? parseFloat(c.width) : 0), 0);
      const fixed = columns.reduce((a, c) => a + (typeof c.width === 'number' ? c.width : 0) + (c.widthExtra ?? 0), 0);
      const unit = tw !== undefined && props > 0 && columns.every((c) => c.width !== undefined) ? Math.max(tw - fixed - (tbl.borderCollapse === 'separate' ? spacing * (columns.length + 1) : 0), 0) / props : undefined;
      const colW = (c: LTableColumn) => (typeof c.width === 'number' ? c.width + (c.widthExtra ?? 0) : typeof c.width === 'string' && unit !== undefined ? parseFloat(c.width) * unit + (c.widthExtra ?? 0) : undefined);
      this.grid = { cols: columns.map(colW), spacing, collapse: tbl.borderCollapse === 'collapse', col: 0, busy: [] };
    }
    const headerEl = els.find((e) => this.name(e) === 'table-header');
    const footerEl = els.find((e) => this.name(e) === 'table-footer');
    const bodies = els.filter((e) => this.name(e) === 'table-body');
    const rowsOf = (e: XEl): LTableRow[] => {
      const cs = this.els(e);
      const rows = cs.filter((x) => this.name(x) === 'table-row');
      let out: LTableRow[];
      const gAlign = this.attr(e, 'display-align') ?? tAlign;
      // table-header / body / footer の字の指定 (font-size など) は、その中の行・セルへ引き継ぐ
      const { style: gs, ctx: gc0 } = this.textStyle(e, c2);
      const gc = this.tablePartIndents(e, gc0);
      if (this.grid) this.grid.busy = [];
      if (rows.length) out = rows.map((r) => this.row(r, gc, tw, gAlign));
      else {
        // table-row を省略して table-cell が直接並ぶ形: starts-row="true" のセルの前、ends-row="true" のセルの後ろで行を分ける (§7.28.14・7.28.11)
        const cells = cs.filter((x) => this.name(x) === 'table-cell');
        out = [];
        let cur: LTableCell[] = [];
        const flush = () => {
          if (cur.length) {
            const row: LTableRow = { type: 'table-row', cells: cur };
            // タグ付き PDF: 行の要素が無いので、セルの構造の節を入れる行 (TR) を作る
            if (this.sb) {
              const tr = this.sb.group('TR', cur.map((c) => (c as { tag?: number }).tag ?? -1));
              if (tr !== undefined) row.tag = tr;
            }
            out.push(row);
          }
          cur = [];
        };
        for (const c of cells) {
          if (this.attr(c, 'starts-row') === 'true') flush();
          if (!cur.length) this.gridRowStart();
          cur.push(this.cell(c, gc, tw, gAlign));
          if (this.attr(c, 'ends-row') === 'true') flush();
        }
        flush();
      }
      this.placeByColumnNumber(out, columns.length);
      if (trimXmlOpt(this.attr(e, 'visibility')) === 'collapse') for (const r of out) this.collapsedRows.add(r);
      if (Object.keys(gs).length) out = out.map((r) => {
        const r2 = { ...gs, ...r };
        if (this.collapsedRows.has(r)) this.collapsedRows.add(r2);
        return r2;
      });
      // table-header / body / footer の背景色は、背景の無いセルへ引き継ぐ
      const bg = gc.hidden ? undefined : this.color(this.attr(e, 'background-color'));
      if (bg)
        for (const r of out)
          for (const c of r.cells)
            if (!c.backgroundColor) {
              c.backgroundColor = bg;
              this.clipBackground(c);
            }
      // table-header / body / footer の罫線: 罫線を重ねる表 (collapse。初期値) では、行グループの外周の罫線になる (§6.7.10)。
      // 重ね合わせは組むときに、セル・行・列・表の罫線と合わせて決める
      if (tbl.borderCollapse === 'collapse') {
        const gb = this.boxStyle(e, gc, c2, false).border as BorderInput | undefined;
        const gp = this.borderPrecedence(e, c2.wm, c2.rtl);
        if (gb) out.forEach((r, k) => (r.group = { border: gb, first: k === 0, last: k === out.length - 1, ...(gp ? { precedence: gp } : {}) }));
      }
      return out;
    };
    // fo:retrieve-table-marker は、表の header・footer の中でだけ読む (§6.13.7)
    const hfRows = (e: XEl) => {
      this.inTableHF++;
      try {
        return rowsOf(e);
      } finally {
        this.inTableHF--;
      }
    };
    // fo:table の子の fo:retrieve-table-marker (取り出した fo:marker の中身が fo:table-header・fo:table-footer そのものになる書き方。§6.13.7) は未対応
    if (els.some((e) => this.name(e) === 'retrieve-table-marker')) this.miss(msg('fo:retrieve-table-marker (fo:table の子)', 'fo:retrieve-table-marker (child of fo:table)'));
    if (headerEl) tbl.header = { type: 'table-body', rows: hfRows(headerEl) };
    for (const b of bodies) {
      // 本体の子の fo:marker (§6.7.8 の Contents): 本体の領域に付く。行に持たせて、表の header・footer から取り出せるようにする
      const saved = this.inTableHF;
      this.inTableHF = 0;
      const rows = rowsOf(b);
      const mkEls = this.els(b).filter((x) => this.name(x) === 'marker');
      // fo:marker の中の表の fo:marker は読まない (flowChild の marker の所と同じ)
      if (mkEls.length && this.inMarker) this.miss(msg('fo:marker (fo:marker の中)', 'fo:marker (in fo:marker)'));
      const markers = this.inMarker ? [] : mkEls.map((x) => this.marker(x, c2));
      this.inTableHF = saved;
      if (markers.length) rows.forEach((r, k) => (r.bodyMarkers = { markers, first: k === 0, last: k === rows.length - 1 }));
      pushAll(tbl.body.rows, rows);
    }
    // table-body が無く、table-row が直接ある場合
    for (const r of els.filter((e) => this.name(e) === 'table-row')) tbl.body.rows.push(this.row(r, c2, tw, tAlign));
    // table-footer は各ページの末尾で繰り返す (table-omit-footer-at-break="true" なら表の末尾だけ)
    if (footerEl) tbl.footer = { type: 'table-body', rows: hfRows(footerEl) };
    if (this.attr(n, 'table-omit-header-at-break') === 'true') tbl.omitHeaderAtBreak = true;
    if (this.attr(n, 'table-omit-footer-at-break') === 'true') tbl.omitFooterAtBreak = true;
    if (colBg.length) this.columnBackgrounds(tbl, colBg);
    this.collapseRowsColumns(tbl, collapsedCols);
    this.columnsFromCellWidths(tbl);
    this.liftRowEdgeBreaks(tbl);
    return tbl;
  }

  /** visibility="collapse" の行 (fo:table-row と、collapse の行グループの行) */
  private collapsedRows = new WeakSet<LTableRow>();

  /**
   * visibility="collapse" の表の行・列を取り除く (XSL 1.1 §7.30.17 が引く CSS2 §11.2 と §17.5.5 の dynamic row and column effects:
   * 行・列を、その場所ごと取り除き、空いた場所をほかの行・列が使う)。取り除く行・列から始まるセルは取り除く。ほかの行・列から始まり、
   * 取り除く行・列にまたがるセルは、またぐ数を減らす (取り除いた行・列の分の中身は、残る行・列に組む)
   */
  private collapseRowsColumns(tbl: LTable, cols: Set<number>) {
    const groups = [tbl.header, tbl.body, tbl.footer].filter((g): g is LTableBody => !!g);
    if (!cols.size && !groups.some((g) => g.rows.some((r) => this.collapsedRows.has(r)))) return;
    for (const g of groups) {
      const occupied: number[] = [];
      const gone = g.rows.map((r) => this.collapsedRows.has(r));
      // 取り除く行から始まり、残る行へまたぐセル: 残る最初の行に、またぐ数を減らした空のセルとして置く (CSS2 §17.5.5: 取り除いた行にかかる
      // セルの中身は切り取り、ほかのセルの列は変えない。セルごと取り除くと、またいでいた先の行の後ろのセルが 1 列ずつ左へ詰まった)。行の番号 → 列と空のセル
      const moved = new Map<number, Array<{ col: number; cell: LTableCell }>>();
      g.rows.forEach((r, j) => {
        let col = 0;
        const keep: LTableCell[] = [];
        const here = moved.get(j) ?? [];
        /** 列 upTo より前に置く、移したセルを足す */
        const flush = (upTo: number) => {
          while (here.length && here[0].col < upTo) keep.push(here.shift()!.cell);
        };
        for (const cell of r.cells) {
          while ((occupied[col] ?? -1) >= j) col++;
          flush(col);
          const cs = Math.max(cell.colSpan ?? 1, 1);
          const rs = Math.max(cell.rowSpan ?? 1, 1);
          if (rs > 1) for (let k = 0; k < cs; k++) occupied[col + k] = j + rs - 1;
          let ncs = cs;
          for (let k = col; k < col + cs; k++) if (cols.has(k)) ncs--;
          let nrs = rs;
          for (let k = j + 1; k < j + rs && k < gone.length; k++) if (gone[k]) nrs--;
          if (!gone[j]) {
            if (ncs > 0) {
              if (ncs !== cs) cell.colSpan = ncs;
              if (nrs !== rs) cell.rowSpan = nrs;
              keep.push(cell);
            }
          } else if (ncs > 0 && nrs > 1) {
            // 残る行にかかる分 (nrs − 1 行。この行は取り除く)
            let t = j + 1;
            while (t < gone.length && gone[t]) t++;
            if (t < j + rs && t < gone.length) {
              const empty: LTableCell = { ...cell, children: [], ...(ncs !== cs ? { colSpan: ncs } : {}), rowSpan: nrs - 1 };
              if (nrs - 1 === 1) delete empty.rowSpan;
              const list = moved.get(t) ?? [];
              list.push({ col, cell: empty });
              list.sort((a, b) => a.col - b.col);
              moved.set(t, list);
            }
          }
          col += cs;
        }
        flush(Infinity);
        r.cells = keep;
      });
      const rows = g.rows.filter((_, j) => !gone[j]);
      // 行グループの外周の罫線の印 (first・last) を、残った行に付け直す
      rows.forEach((r, k) => {
        if (r.group) r.group = { ...r.group, first: k === 0, last: k === rows.length - 1 };
      });
      g.rows = rows;
    }
    if (cols.size) tbl.columns = tbl.columns.filter((_, k) => !cols.has(k));
  }

  /**
   * 表 (とリスト) の本体の最初の行の break-before・最後の行の break-after を、表の前・後ろの区切りにする (XSL 1.1 §7.20.2・§7.20.1: その行の
   * 最初の領域をページ (段) の最初に置く、最後の領域を最後に置く。最初の行の前で区切るには、表の始まりの前で区切る (表の見出しも一緒に次のページへ)。
   * 組むときは、本体の最初の行の前では区切らない (見出しだけのページを作らない) ので、ここで移す。HTML の読み込みと同じ)。
   * 表にも区切りがあれば、強いほう (偶数・奇数のページ、ページ、段の順) を使う。前は、最初の行の前・最後の行の後ろの区切りを使わなかった
   */
  private liftRowEdgeBreaks(tbl: LTable) {
    const rows = tbl.body.rows;
    if (!rows.length) return;
    // 行の区切りの true は、ページの区切り (LTableRow.breakBefore)
    const kind = (b: boolean | BreakKind | undefined): BreakKind | undefined => (b === true ? 'page' : b || undefined);
    const rank = (b: BreakKind | undefined) => (b === 'odd-page' || b === 'even-page' ? 3 : b === 'page' ? 2 : b === 'column' ? 1 : 0);
    const first = rows[0];
    const fb = kind(first.breakBefore);
    if (fb) {
      if (rank(fb) > rank(tbl.breakBefore)) tbl.breakBefore = fb;
      delete first.breakBefore;
    }
    const last = rows[rows.length - 1];
    const la = kind(last.breakAfter);
    if (la) {
      if (rank(la) > rank(tbl.breakAfter)) tbl.breakAfter = la;
      delete last.breakAfter;
    }
  }

  /** fo:table-row を読む: セル・行の背景 (セルに背景が無ければ引き継ぐ)・行の罫線・行の高さ */
  private row(r: XEl, ctx: Ctx, tw: number | undefined, inheritedAlign?: string): LTableRow {
    const rAlign = this.attr(r, 'display-align') ?? inheritedAlign;
    const { style, ctx: c2t } = this.textStyle(r, ctx);
    const c2 = this.tablePartIndents(r, c2t);
    const bg = c2.hidden ? undefined : this.color(this.attr(r, 'background-color'));
    this.gridRowStart();
    const cells = this.els(r)
      .filter((c) => this.name(c) === 'table-cell')
      .map((c) => {
        const cell = this.cell(c, c2, tw, rAlign);
        // 行の背景は、セルに背景が無ければ引き継ぐ
        if (bg && !cell.backgroundColor) {
          cell.backgroundColor = bg;
          this.clipBackground(cell);
        }
        return cell;
      });
    const row: LTableRow = { type: 'table-row', ...this.idOf(r), ...style, cells };
    if (trimXmlOpt(this.attr(r, 'visibility')) === 'collapse') this.collapsedRows.add(row);
    this.sb?.tag(row, r);
    // 行の罫線は、罫線を重ねる表 (collapse) でだけ使われる (§6.7.9)。使うかどうかは組むときに決まる
    const rb = this.border(r, c2);
    if (rb) row.border = rb;
    const rp = this.borderPrecedence(r, c2.wm, c2.rtl);
    if (rp) row.borderPrecedence = rp;
    // 行の高さ (height / block-progression-dimension): 互換モードは最小の高さとして扱う (中身が多ければ広がる)
    const fs = c2.fontSize;
    // block 方向の寸法: 横書きは height、縦書きは width (どちらも block-progression-dimension と同じ)
    const hv =
      this.attr(r, ctx.wm === 'horizontal-tb' ? 'height' : 'width') ??
      this.dimLimit(r, ctx.wm, 'block', 'minimum') ??
      this.attr(r, 'block-progression-dimension.optimum') ??
      this.attr(r, 'block-progression-dimension');
    if (this.spec) {
      // 仕様 (§7.15.3): 長さだけを書けば minimum = optimum = maximum。行は optimum の高さを目指し、minimum から maximum の間に収める
      const hAttr = ctx.wm === 'horizontal-tb' ? 'height' : 'width';
      const all = this.attr(r, 'block-progression-dimension') ?? this.attr(r, hAttr);
      // 絶対の min-height・max-height (縦書きは min-width・max-width) は、下限・上限の成分に当たる (§5.3.3)
      const comp = (k: 'minimum' | 'optimum' | 'maximum') => {
        const v = (k === 'optimum' ? this.attr(r, 'block-progression-dimension.optimum') : this.dimLimit(r, ctx.wm, 'block', k)) ?? all;
        return v && v !== 'auto' ? this.len(v, fs) : undefined;
      };
      const mn = comp('minimum');
      const opt = comp('optimum');
      const mx = comp('maximum');
      const lo = Math.max(mn ?? 0, opt ?? 0);
      if (lo > 0) row.minHeight = lo;
      if (mx !== undefined && mx > 0) row.maxHeight = mx;
    } else {
      const mh = hv && hv !== 'auto' ? this.len(hv, fs) : undefined;
      if (mh !== undefined && mh > 0) row.minHeight = mh;
    }
    this.rowKeepTogether(r, row);
    this.rowBreaks(r, row);
    if (this.keepOf(r, 'keep-with-next')) row.keepWithNext = true;
    if (this.keepOf(r, 'keep-with-previous')) row.keepWithPrevious = true;
    this.rowKeepStrength(r, row);
    return row;
  }

  /** 表の新しい行: 行をまたぐセルの残りの行数を 1 つ減らし、行の頭の列から置く */
  private gridRowStart() {
    if (!this.grid) return;
    this.grid.col = 0;
    this.grid.busy = this.grid.busy.map((b) => Math.max(b - 1, 0));
  }

  /**
   * セルを今の行に置き、セルの内容の幅を返す (列の幅が長さで決まらなければ undefined)。
   * 内容の幅は、またぐ列の幅 (罫線を分ける表は列の間隔も) から、inline 方向の padding と罫線 (重ねる表は半分) を引いたもの
   */
  private gridPlace(colNum: number, cs: number, rs: number, box: ReturnType<Importer['boxStyle']>, wm: WritingMode): number | undefined {
    const g = this.grid;
    if (!g) return undefined;
    let col = colNum > 0 ? colNum - 1 : g.col;
    if (colNum <= 0) while ((g.busy[col] ?? 0) > 0) col++;
    g.col = col + cs;
    for (let k = col; k < col + cs; k++) g.busy[k] = Math.max(g.busy[k] ?? 0, rs);
    let w = 0;
    for (let k = col; k < col + cs; k++) {
      const cw = g.cols[k];
      if (cw === undefined) return undefined;
      w += cw;
    }
    if (!g.collapse) w += (cs - 1) * g.spacing;
    const [a, b] = wm === 'horizontal-tb' ? (['left', 'right'] as const) : (['top', 'bottom'] as const);
    const pad = box.padding as Record<string, number> | undefined;
    const bd = box.border as Record<string, { width: number } | undefined> | undefined;
    const bw = ((bd?.[a]?.width ?? 0) + (bd?.[b]?.width ?? 0)) * (g.collapse ? 0.5 : 1);
    return Math.max(w - (pad?.[a] ?? 0) - (pad?.[b] ?? 0) - bw, 0);
  }

  private cell(c: XEl, ctx: Ctx, tw: number | undefined, inheritedAlign?: string): LTableCell {
    const { style, ctx: c2t } = this.textStyle(c, ctx);
    const c2 = this.tablePartIndents(c, c2t);
    const box = this.boxStyle(c, c2, ctx);
    const colNum = this.colInt(this.attr(c, 'column-number'), 'column-number');
    // 空・数でない値は初期値の 1 (§7.28.13・§7.28.14。NaN のままにすると、後ろのセルの列が決まらない)
    const cs = this.colInt(this.attr(c, 'number-columns-spanned') ?? '1', 'number-columns-spanned') || 1;
    const rs = this.colInt(this.attr(c, 'number-rows-spanned') ?? '1', 'number-rows-spanned') || 1;
    // セルは参照領域なので、中の百分率はセルの内容の幅に対する値。列の幅が決まらなければ、表の幅で代える
    const cellW = this.gridPlace(colNum, Math.max(cs, 1), Math.max(rs, 1), box, c2.wm);
    // セルは参照領域 (§6.7.10) なので、中で明示した start-indent・end-indent は、セルの内容の端から測る (§7.11.7・§7.11.8)。
    // 外の字下げを引かない (引くと、外の字下げの分だけセルの外へはみ出す)。
    // 仕様モード: 指定の無いブロックも、セルの start-indent・end-indent の値 (表から受け継いだ値か、表の中の要素に書いた値) を受け継ぐ
    // (§5.3.2・§7.11.7) ので、セルの内容の端からその分だけ下げる (block-container の中と同じ形)。
    // 互換モードは従来どおり、指定の無いブロックをセルの端に置く
    const [si, ei] = this.spec ? [c2.startIndent, c2.endIndent] : [0, 0];
    // 列の幅が読み込みで決まらない (自動の配置の表・幅の無い列) と、セルの幅は組むまで分からない。中の百分率の基準は、表が 1 列のときだけ表の幅で代える
    // (2 列以上の表で表の幅を基準にすると、width="100%" の中の表がセルの外 (ページの外) へはみ出した。XSL 1.1 §5.3.2・§6.7.10)
    const cw0 = cellW ?? (this.grid === undefined || (this.grid?.cols.length ?? 0) > 1 ? undefined : tw);
    const innerW = si || ei ? (cw0 !== undefined ? Math.max(cw0 - si - ei, 0) : undefined) : cw0;
    const inner = this.children(c, { ...c2, startIndent: si, endIndent: ei, width: innerW, cbW: undefined, cbH: undefined });
    const sP = this.phys('start', c2.wm, c2.rtl);
    const eP = this.phys('end', c2.wm, c2.rtl);
    const cellKids: Array<LBlockLevel | LInlineLevel> = si || ei ? [{ type: 'block', margin: { [sP]: si, [eP]: ei }, children: inner }] : inner;
    const cell: LTableCell = { type: 'table-cell', ...this.idOf(c), ...style, children: cellKids as LTableCell['children'] };
    if (box.padding) cell.padding = box.padding;
    // intrusion-displace の auto (§7.19.3): セルは参照領域 (§6.7.10) なので block と同じ (LTableCell.displaceAsBlock。fo:block-container と同じ)。
    // 表 (§6.7.3: 参照領域でない block-area) の auto は line のまま (表のボックスは回り込みを避けない)
    if ((trimXmlOpt(this.inheritedAttr(c, 'intrusion-displace')) ?? 'auto') === 'auto') cell.displaceAsBlock = true;
    const cp = this.borderPrecedence(c, c2.wm, c2.rtl);
    if (cp) cell.borderPrecedence = cp;
    // empty-cells="hide" (継承される。罫線を分ける表で): 中身の無いセルは、罫線と背景を描かない (§7.28.10・CSS2 §17.6.1.1)
    const ec = this.attr(c, 'empty-cells') ?? this.emptyCells;
    const hide = ec === 'hide' && this.separateTable && isEmptyContent(cell.children);
    if (box.border && !hide) cell.border = box.border;
    if (box.backgroundColor && !hide) cell.backgroundColor = box.backgroundColor;
    // 背景の画像 (XSL 1.1 §7.8.3。fo:table-cell にも当たる)。前は写さず、描かなかった
    if (box.backgroundImage && !hide) cell.backgroundImage = box.backgroundImage;
    if (box.backgroundClip && !hide) cell.backgroundClip = box.backgroundClip;
    if (box.diagonalBorder) cell.diagonalBorder = box.diagonalBorder;
    if (box.reverseDiagonalBorder) cell.reverseDiagonalBorder = box.reverseDiagonalBorder;
    // display-align は継承される (表・行グループ・行の指定をセルが引き継ぐ)
    const da = this.attr(c, 'display-align') ?? inheritedAlign;
    if (da === 'center') cell.blockAlign = 'center';
    else if (da === 'after') cell.blockAlign = 'end';
    // display-align が auto (初期値) なら relative-align を使う (§7.14.4)。baseline は、行の中の baseline のセルの 1 行目の基線をそろえる (§7.14.6)
    else if ((da === undefined || da === 'auto') && c2.relAlign === 'baseline') cell.blockAlign = 'baseline';
    if (colNum > 0) this.cellColumn.set(cell, colNum);
    // セルの幅の指定 (inline-progression-dimension / width)。列の幅の指定が無い列の幅に使う
    if (box.width !== undefined) this.cellWidth.set(cell, box.width);
    if (cs > 1) cell.colSpan = cs;
    if (rs > 1) cell.rowSpan = rs;
    this.sb?.tag(cell, c);
    return cell;
  }

  /**
   * 仕様モード: 表の中の要素 (行グループ・行・セル) に書いた start-indent・end-indent を、下へ受け継ぐ値にする
   * (§5.3.2・§7.11.7・§7.11.8: 継承される性質。書いていなければ外の値のまま)。値は、セルの内容の端から測る長さ (セルは参照領域)。
   * 互換モードでは読まない (従来どおり)
   */
  private tablePartIndents(el: XEl, ctx: Ctx): Ctx {
    if (!this.spec) return ctx;
    const si = this.len(this.indentAttr(el, 'start-indent', ctx), ctx.fontSize, ctx.width);
    const ei = this.len(this.indentAttr(el, 'end-indent', ctx), ctx.fontSize, ctx.width);
    return si === undefined && ei === undefined ? ctx : { ...ctx, ...(si !== undefined ? { startIndent: si } : {}), ...(ei !== undefined ? { endIndent: ei } : {}) };
  }

  /**
   * table-row・list-item の break-before・break-after (XSL 1.1 §7.20.1・§7.20.2: fo:list-item・fo:table-row にも当たる)。
   * ブロック (boxStyle) と同じに、区切りの種類 (page・column・odd-page・even-page) を残す: odd-page・even-page は、次の奇数・偶数ページから
   * (間に白ページを挟む)、column は次の段から
   */
  private rowBreaks(el: XEl, row: LTableRow) {
    const brk = (v: string | undefined) => (v === 'page' || v === 'column' || v === 'odd-page' || v === 'even-page' ? v : undefined);
    const bb = brk(this.attr(el, 'break-before'));
    const ba = brk(this.attr(el, 'break-after'));
    if (bb) row.breakBefore = bb;
    if (ba) row.breakAfter = ba;
  }

  /** list-block → 「ラベル列 + 本体列」の枠なし表 (項目ごとに 1 行) */
  private listBlock(n: XEl, ctx: Ctx): LTable {
    const { style, ctx: c2 } = this.textStyle(n, ctx);
    const box = this.boxStyle(n, c2, ctx);
    // ラベル・本体の start-indent / end-indent は、参照領域からの位置 (§5.3.2)。リストの表の内容の端 (list-block 自身の
    // start-indent・end-indent の位置) を基準に直す
    const sP = this.phys('start', c2.wm, c2.rtl);
    const eP = this.phys('end', c2.wm, c2.rtl);
    const edgeOfBox = (side: string) =>
      ((box.margin as Record<string, number> | undefined)?.[side] ?? 0) +
      ((box.padding as Record<string, number> | undefined)?.[side] ?? 0) +
      ((box.border as Record<string, { width: number } | undefined> | undefined)?.[side]?.width ?? 0);
    const listStart = ctx.startIndent + edgeOfBox(sP);
    const listEnd = ctx.endIndent + edgeOfBox(eP);
    // provisional-distance-between-starts・provisional-label-separation は継承される (付録 B の表。入れ子のリストは外のリストの値)
    const pdbs = this.len(this.attr(n, 'provisional-distance-between-starts'), c2.fontSize, ctx.width) ?? ctx.listPdbs ?? 24;
    let dist = pdbs;
    // 本体に start-indent を長さで指定していれば (body-start() でなく)、それが本体の始端 (ラベルの列の幅は、リストの始端からの距離)
    const firstBody = this.els(n)
      .filter((e) => this.name(e) === 'list-item')
      .map((it) => this.els(it).find((e) => this.name(e) === 'list-item-body'))
      .find((b) => b && this.attr(b, 'start-indent'));
    const bsi = firstBody ? this.attr(firstBody, 'start-indent') : undefined;
    if (bsi && !/\(/.test(bsi)) {
      const v = this.len(bsi, this.textStyle(firstBody!, c2).ctx.fontSize, ctx.width);
      if (v !== undefined && v - listStart > 0) dist = v - listStart;
    }
    // ラベル・本体に長さで書いた start-indent / end-indent (リストの始端・終端からの位置)。body-start()・label-end() などの関数は除く
    const lenIndent = (e: XEl | undefined, k: 'start-indent' | 'end-indent', base: number) => {
      const v = e ? this.attr(e, k) : undefined;
      if (!v || /\(/.test(v)) return undefined;
      const x = this.len(v, this.textStyle(e!, c2).ctx.fontSize, ctx.width);
      return x !== undefined && x - base > 0 ? x - base : undefined;
    };
    const items = this.els(n).filter((e) => this.name(e) === 'list-item');
    const firstLabel = items.map((it) => this.els(it).find((e) => this.name(e) === 'list-item-label')).find(Boolean);
    const labelStart0 = lenIndent(firstLabel, 'start-indent', listStart);
    // 互換モード: ラベルに start-indent があると、本体の始端 (body-start()) をその分だけ後ろへずらす
    // (仕様 (§7.30.4) では body-start() はリストの start-indent + 間隔)
    if (!this.spec && labelStart0 !== undefined && !(bsi && !/\(/.test(bsi))) dist += labelStart0;
    // ラベルの終端は、本体の始端から provisional-label-separation (既定 6pt) だけ手前 (label-end() §7.30.11-12)
    const sepL = this.len(this.attr(n, 'provisional-label-separation'), c2.fontSize, ctx.width) ?? ctx.listSep ?? 6;
    const rows: LTableRow[] = [];
    for (const it of items) {
      const { style: s2, ctx: c30 } = this.textStyle(it, c2);
      const c3: Ctx = { ...c30, listPdbs: pdbs, listSep: sepL };
      const label = this.els(it).find((e) => this.name(e) === 'list-item-label');
      const body = this.els(it).find((e) => this.name(e) === 'list-item-body');
      // 本体の start-indent="body-start()" は、いつもその位置に置くので読んだことにする (ほかの値は、最初の項目の本体のものだけを読む)
      if (body && /^[\t\n\r ]*body-start\([\t\n\r ]*\)[\t\n\r ]*$/.test(body.getAttribute?.('start-indent') ?? '')) this.markAsked(body, 'start-indent');
      const itemBox = this.boxStyle(it, c3, c2);
      const endSide = this.phys('end', c3.wm, c3.rtl);
      const startSide = this.phys('start', c3.wm, c3.rtl);
      // ラベルの start-indent は、ラベルの列の中の字下げ。本体の end-indent は、本体の列の終端からの字下げ
      const labelStart = lenIndent(label, 'start-indent', listStart);
      const bodyEnd = lenIndent(body, 'end-indent', listEnd);
      // ラベルに end-indent="label-end()" があるときだけ、ラベルの終端を空ける (指定が無ければ、ラベルは列の幅いっぱい)。
      // label-end() のラベルの終端は、リストの始端から provisional-distance-between-starts − provisional-label-separation
      // (§7.30.11。本体の実際の start-indent ではない)。互換モードは、ラベルの start-indent でずらした本体の始端から測る
      const labelEnd = label ? [label, ...this.els(label)].some((e) => /label-end\(\)/.test(this.attr(e, 'end-indent') ?? '')) : false;
      const labelEndGap = this.spec || !(labelStart0 !== undefined && !(bsi && !/\(/.test(bsi))) ? dist - (pdbs - sepL) : sepL;
      const labelStartPad = labelStart !== undefined ? Math.min(labelStart, dist) : 0;
      let labelEndPad = labelEnd && labelEndGap > 0 ? Math.min(labelEndGap, dist) : 0;
      // label-end() の位置が、ラベルの start-indent の位置より手前になる (ラベルの幅が 0 以下になる) とき: 幅 0 のラベルでは字が
      // 1 字ずつ縦に割れるので、ラベルの終端を、本体の始端から provisional-label-separation だけ手前 (§7.30.12 の間隔) にする。
      // 例: 入れ子のリストのラベルの start-indent を、外の本体の始端から測ったとき (互換モードの読み方)。仕様 (§7.30.11) の
      // label-end() どおりでは組めない形 (内容の幅が負) なので、どちらのモードでも同じにする。AH Formatter がどう組むかは確かめていない
      // (自作の見本 samples/check/fo/indent-inheritance-1.fo のケース 7)
      if (labelEndPad > 0 && labelStartPad + labelEndPad >= dist) labelEndPad = Math.max(Math.min(sepL, dist - labelStartPad), 0);
      // 2 つ目からの本体に長さで書いた start-indent (§7.11.7: 本体の始端の、参照領域の始端からの距離)。本体の列の始端 (dist) と同じなら
      // そのまま、それより大きければ、差をセルの始端の余白にする。小さい値 (列の始端より手前) は置けないので、読まずに報告に出る
      const bsiRaw = body && body !== firstBody ? (body.getAttribute?.('start-indent') ?? '') : '';
      let bodyOver = 0;
      if (body && bsiRaw && !/\(/.test(bsiRaw)) {
        const x = this.len(bsiRaw, this.textStyle(body, c3).ctx.fontSize, ctx.width);
        const over = x === undefined ? NaN : x - listStart - dist;
        if (over > -0.005) {
          this.markAsked(body, 'start-indent');
          if (over > 0.005) bodyOver = over;
        }
      }
      // 仕様モード: ラベル・本体は参照領域ではない (§6.8.4・§6.8.5) ので、中のブロックの start-indent・end-indent は、リストと同じ
      // 参照領域の端から測る値。中の Ctx の字下げを、ラベル・本体の内容の端の位置 (ラベル・本体の start-indent・end-indent の値) にする。
      // 互換モードは従来どおり、リストの外の字下げのまま (中で長さで書いた字下げは、ラベル・本体の端から測ることになる)
      const listW = ctx.width !== undefined ? ctx.width - edgeOfBox(sP) - edgeOfBox(eP) : undefined;
      const indentsOf = (which: 'label' | 'body'): Partial<Ctx> =>
        !this.spec
          ? {}
          : which === 'body'
            ? { startIndent: listStart + dist + bodyOver, endIndent: listEnd + (bodyEnd ?? 0) }
            : { startIndent: listStart + labelStartPad, ...(listW !== undefined ? { endIndent: listEnd + Math.max(listW - dist + labelEndPad, 0) } : {}) };
      // ラベル・本体自身の書式 (継承される性質) と id も、セルに載せる
      const mk = (e: XEl | undefined, which: 'label' | 'body', extra: Partial<LTableCell> = {}): LTableCell => {
        if (!e) return { type: 'table-cell', ...extra, children: [] };
        const { style: es, ctx: ec } = this.textStyle(e, c3);
        // タグ付き PDF: ラベル・本体のセルは、項目の記号 (Lbl)・本文 (LBody)
        const cell: LTableCell = { type: 'table-cell', ...this.idOf(e), ...es, ...extra, children: [] };
        this.sb?.tag(cell, e);
        cell.children = this.children(e, { ...ec, ...indentsOf(which) });
        return cell;
      };
      const labelCell = mk(label, 'label', { textAlign: 'start' });
      if (labelEndPad > 0) labelCell.padding = { [endSide]: labelEndPad };
      if (labelStart !== undefined) labelCell.padding = { ...(labelCell.padding as object), [startSide]: labelStartPad };
      const bodyCell = mk(body, 'body');
      if (bodyEnd !== undefined) bodyCell.padding = { [endSide]: bodyEnd };
      if (bodyOver > 0) bodyCell.padding = { ...(bodyCell.padding as object), [startSide]: bodyOver };
      // relative-align="baseline" の項目 (§7.14.6): ラベルと本体の 1 行目の基線をそろえる
      if (c3.relAlign === 'baseline') labelCell.blockAlign = bodyCell.blockAlign = 'baseline';
      const row: LTableRow = { type: 'table-row', ...this.idOf(it), ...s2, cells: [labelCell, bodyCell] };
      this.sb?.tag(row, it);
      if (itemBox.margin) {
        // 項目の space-before / space-after は、行の前後の余白にする (隣の項目・リストの前後の余白と重ね合わせる。§4.3.1)
        const sb = (itemBox.margin as Record<string, number>)[this.phys('before', c3.wm, c3.rtl)] ?? 0;
        const sa = (itemBox.margin as Record<string, number>)[this.phys('after', c3.wm, c3.rtl)] ?? 0;
        if (sb) row.spaceBefore = sb;
        if (sa) row.spaceAfter = sa;
      }
      if (this.keepOf(it, 'keep-with-next')) row.keepWithNext = true;
      if (this.keepOf(it, 'keep-with-previous')) row.keepWithPrevious = true;
      this.rowKeepStrength(it, row);
      this.rowKeepTogether(it, row);
      this.rowBreaks(it, row);
      rows.push(row);
    }
    this.report.counts.tables++;
    const list: LTable = {
      type: 'table',
      ...this.idOf(n),
      ...style,
      ...(box as object),
      columns: [
        { type: 'table-column', width: dist },
        { type: 'table-column', width: '1*' },
      ],
      body: { type: 'table-body', rows },
      // リストの前後のつながりも、項目のつながりと強さで比べる (表と同じ。仕様どおりのモードだけ)
      ...(this.spec ? { keepRowsSpec: true } : {}),
    };
    // 最初の項目の break-before・最後の項目の break-after は、リストの前・後ろの区切り (表の行と同じ)
    this.liftRowEdgeBreaks(list);
    return list;
  }
}

/** XML 文字列 (FO) を Kumiori の論理ツリーへ変換する。parse には DOMParser / xmldom を包んだ関数を渡す */
/**
 * fo:flow-target-list でつなぐ領域の名前の並びを、ページマスターの領域の矩形 (pt。ページの左上から) にする。region-body は段の数・段の間隔を、
 * region-body でない領域 (region-before など) は 1 段とする。向き (orient) は、書字方向と reference-orientation (向きの違う領域のつなぎを見つける)。
 * ページマスターに無い領域・大きさの無い領域は飛ばす
 */
function chainRectsOf(names: string[], info: MasterInfo): Array<{ x: number; y: number; w: number; h: number; columns: number; gap?: number; orient: string }> {
  const norm = (o: string) => (o.startsWith('|') ? `horizontal-tb${o}` : o);
  const out: Array<{ x: number; y: number; w: number; h: number; columns: number; gap?: number; orient: string }> = [];
  // 見開きのページマスター (axf:spread-page-master): 左のページの領域の並び、右のページの領域の並びの順につなぐ。つなぎの指定 (fo:flow-map) が
  // 無ければ、左右のページの本文の region-body (本文の名前のもの。無ければそのページのすべての region-body)。
  // 見開きのまたがる領域 (axf:spread-region) は、左右のページの両方にまたがる 1 つの領域なので、並びの中の位置で 1 度だけつなぐ
  // (fo:flow-target-list の順に領域を埋める。XSL 1.1 §6.4.26。その前後の、左右のページの領域の並びは、それぞれ左・右の順)
  if (info.spread) {
    const sp = info.spread;
    const rect = (r: RegionRect | undefined) => (r && r.w > 0 && r.h > 0 ? [{ x: r.x, y: r.y, w: r.w, h: r.h, columns: 1, orient: `${r.wm ?? 'horizontal-tb'}|${r.ro ?? 0}` }] : []);
    const pages = (want: string[]) => {
      for (const side of [0, 1] as const) {
        const bodies = (info.bodyRects ?? []).filter((b) => b.side === side);
        const regs = side === 0 ? info.regionRects : sp.rightRegions;
        const list = want.length ? want : bodies.some((b) => b.name === info.bodyName) ? [info.bodyName] : [...new Set(bodies.map((b) => b.name))];
        for (const nm of list) {
          const bs = bodies.filter((b) => b.name === nm);
          for (const b of bs) out.push({ ...b, orient: norm(b.orient) });
          if (!bs.length) out.push(...rect(regs.get(nm)));
        }
      }
    };
    if (!names.length) pages([]);
    // またがる領域で区切り、区切りの間の名前の並びを、左・右のページの順につなぐ
    let run: string[] = [];
    for (const nm of names) {
      if (!sp.spreadRegions.has(nm)) {
        run.push(nm);
        continue;
      }
      if (run.length) pages(run);
      run = [];
      out.push(...rect(info.regionRects.get(nm)));
    }
    if (run.length) pages(run);
    return out;
  }
  for (const nm of names) {
    const b = info.bodyRects?.find((r) => r.name === nm);
    if (b) {
      out.push({ ...b, orient: norm(b.orient) });
      continue;
    }
    const r = info.regionRects.get(nm);
    if (r && r.w > 0 && r.h > 0) out.push({ x: r.x, y: r.y, w: r.w, h: r.h, columns: 1, orient: `${r.wm ?? 'horizontal-tb'}|${r.ro ?? 0}` });
  }
  return out;
}

export function importXslFo(xml: string, parse: (xml: string) => XNode, opts: ImportOptions = {}): ImportResult {
  // 組み直しでの再利用: 書体の対応 (mapFont) と文字のファイル (readText) の呼び出しを、page-sequence ごとに記録する (再利用の前に、
  // 同じ答えになるかを確かめる)。結果を変えるオプションの値は、前の読み込みと比べる (関数を持つリンクの設定は比べられないので、再利用しない)
  const calls: { cur?: ReuseCalls } = {};
  let optsKey = '';
  if (opts.reuse) {
    const { mapFont, readText } = opts;
    opts = {
      ...opts,
      ...(mapFont ? { mapFont: (...a: Parameters<typeof mapFont>) => {
        const result = mapFont(...a);
        calls.cur?.fonts.set(JSON.stringify(a), { args: a, result });
        return result;
      } } : {}),
      ...(readText ? { readText: (src: string) => {
        const t = readText(src);
        calls.cur?.texts.set(src, t);
        return t;
      } } : {}),
    };
    const fn = (_k: string, v: unknown) => (typeof v === 'function' ? NaN : v);
    const { sourceName, tagged, links, spotColors, bleedMm, trimMarks, compat, defaultFontSize, defaultLineHeight, mathFont } = opts;
    // 呼び出しの言語 (警告の文) と上限 (表の列の数など、読み込みで切り詰める値) も結果を変えるので、キーに入れる
    optsKey = JSON.stringify([sourceName, tagged, links, spotColors, bleedMm, trimMarks, compat, defaultFontSize, defaultLineHeight, !!mathFont, messageLang(), limitsKey()], fn);
    if (links && Object.values(links).some((v) => typeof v === 'function')) opts = { ...opts, reuse: undefined };
  }
  const importer = new Importer(opts);
  importer.parseXml = parse;
  importer.optsKey = optsKey;
  importer.reuseCalls = calls;
  importer.xmlSize = xml.length;
  // 先頭の BOM・空白は XML 宣言の前に置けない (サンプルにも存在する) ので取り除く
  const dom = parse(xml.replace(/^[\uFEFF\t\n\r ]+/, ''));
  const root = dom.nodeType === 9 ? (Array.from(dom.childNodes).find((c) => c.nodeType === 1) as XEl) : dom;
  if (!root || (importer.name(root) !== 'root' && !root.nodeName.endsWith('root'))) throw new KumioriInputError('input/not-xsl-fo', msg('fo:root が見つかりません (XSL-FO ではないようです)', 'fo:root was not found (this does not look like XSL-FO)'));
  let document: LDocument;
  try {
    document = importer.convert(root);
    importer.reportUnreadAttributes(root);
  } catch (e) {
    // 深さの上限 (MAX_FO_NEST) の中でも、呼び出しのスタックを使い切ることがありうる (実行環境のスタックが STACK_BUDGET_KB より小さいとき)。
    // そのときも、何が起きたかの分かる誤りにする (api.ts の入口と同じ誤り)
    if (isStackExhausted(e)) throw stackExhaustedError(e);
    throw e;
  }
  return { document, report: importer.report, ...(importer.reuseState ? { reuseState: importer.reuseState } : {}) };
}


/**
 * writing-mode の値の裏返し (XSL 1.1 §7.29.7)。横・縦 (と右から左) で組めるもの (lr-tb・rl-tb・tb-rl・tb-lr と略記) は undefined
 */
export function flipOf(v: string): WritingFlip | undefined {
  switch (v) {
    case 'bt-lr':
    case 'bt-rl':
      return { inline: true };
    case 'lr-bt':
    case 'rl-bt':
      return { block: true };
    case 'lr-alternating-rl-bt':
      return { block: true, alternate: 'reverse' };
    case 'lr-alternating-rl-tb':
      return { alternate: 'reverse' };
    case 'lr-inverting-rl-bt':
      return { block: true, alternate: 'invert' };
    case 'lr-inverting-rl-tb':
      return { alternate: 'invert' };
    case 'tb-lr-in-lr-pairs':
      return { pairs: true };
    default:
      return undefined;
  }
}

/**
 * tb-lr-in-lr-pairs: 文字列を 2 字ずつの縦中横 (横に組んだ組) にする。中の block-container (自分の書字方向を持つ) には入らない。
 * 組の送りは 1em に収める (縦中横のまま。全角の 2 字は縮む)
 */
function pairText(kids: ReadonlyArray<LBlockLevel | LInlineLevel>): Array<LBlockLevel | LInlineLevel> {
  return kids.flatMap((k): Array<LBlockLevel | LInlineLevel> => {
    if (typeof k === 'string') {
      const chars = [...k.replace(/[\t\n\r ]+/g, '')];
      const out: LInlineLevel[] = [];
      for (let i = 0; i < chars.length; i += 2) out.push({ type: 'tate-chu-yoko', text: chars.slice(i, i + 2).join(''), fit: true });
      return out;
    }
    if (k.type === 'block-container') return [k];
    const kk = k as { children?: Array<LBlockLevel | LInlineLevel> };
    return Array.isArray(kk.children) ? [{ ...k, children: pairText(kk.children) } as LBlockLevel | LInlineLevel] : [k];
  });
}

function splitFontFamily(ff: string): string[] {
  return splitTopLevel(ff, ',')
    .map((n) => trimXml(n.replace(/['"]/g, '')))
    .filter(Boolean);
}

/** 区切り (',' か空白 ' ') で分ける。括弧と引用符の中では分けない (axf:box-shadow の rgb(…, …) など) */
function splitTopLevel(s: string, sep: ',' | ' '): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let quote = '';
  for (const ch of s) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (depth === 0 && (sep === ' ' ? /[\t\n\r ]/.test(ch) : ch === sep)) {
      if (trimXml(cur)) out.push(trimXml(cur));
      cur = '';
    } else cur += ch;
  }
  if (trimXml(cur)) out.push(trimXml(cur));
  return out;
}

/** セルの中身が空か (空白だけの文字列と、中身の無いブロックだけ) */
function isEmptyContent(kids: Array<LBlockLevel | LInlineLevel>): boolean {
  return kids.every((k) => (typeof k === 'string' ? isXmlSpaceOnly(k) : (k as { type: string }).type === 'block' && isEmptyContent(((k as LBlock).children ?? []) as Array<LBlockLevel | LInlineLevel>)));
}

/** XML の空白 (スペース・タブ・改行・CR) だけの文字列か。String.prototype.trim と違い、U+00A0 などは空白とみなさない */
/** 効いている変更バーが無い (XSL 1.1 §6.13.2)。要素に付けると、親から引き継いだ変更バーを消す */
const NO_BARS: RevisionBar[] = [];

function isXmlSpaceOnly(t: string): boolean {
  return /^[ \t\n\r]*$/.test(t);
}
