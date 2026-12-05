/**
 * inlineLayout — インライン整形
 *   1. flattenInline : 論理インライン木 → Atom 列 (文字 / ルビ / 縦中横)。本体は inlineFlatten.ts (ここから再 export)
 *   2. breakLines    : 禁則 (行頭・行末・分離禁止) + ぶら下げ + 追い出し付きの行分割 (改行の機会は markLineBreaks が UAX #14 で付ける)
 *   3. positionLine  : 行内配置 (均等割付 / 中央 / 末尾揃え)
 *   4. lineMetrics   : 行の高さ (基線の上下・半行間)。本体は lineMetrics.ts (ここから再 export)
 *   5. buildLineNode : 行 → LNode (Line > Inline > Glyph/Ruby/TCY)
 * Atom と、その周りの型 (InlineFrame・BoxSpec・LeaderSpec・FlattenState・RawLine・PositionedLine) はここで定める
 */
import { featureMap } from './featureValues';
import { limits, noteLimitReached } from './limits';
import type { Annotation, LinkTarget, LFootnote, LFootnoteCitation, LImage, LIndexPageCitationList, LInline, LInlineContainer, LLeader, LPageNumberCitation, LRuby, LTateChuYoko, RubyAlign } from './types';
import { featuresOfFont, type GlyphMetrics, type Measurer, type RubyMetrics, type TateChuYokoMetrics } from './measurer';
import { autospaceNonIdeographic, isAutospaceIdeograph, isClosingPunct, isHangable, isLatinAlnum, isLineEndProhibited, isLineHeadProhibited, isMiddlePunct, isOpeningPunct } from './jis';
import { kernablePair } from './orthographicSyllable';
import { complexContextBreaks, lineBreakActions, type LineBreakOptions } from './lineBreak';
import { glyphLeaf, newNode, type GlyphPayload, type LNode, type ResolvedStyle } from './lnode';
import { paletteForFont } from './colorGlyph';
import type { BorderLineStyle, BorderRadius, BorderStyle, Edges, HyphenLimits, WritingMode } from './types';
import { borderToLogicalWidths, toLogical } from './geometry';
import { mirrorChar, resolveLevels, visualOrder } from './bidi';
import { atomAboveBelow, DEFAULT_BASELINE_RATIO, lineMetrics, type LineMetrics } from './lineMetrics';
import { hyphenationLetters, hyphenationMinimums } from './hyphenation';
import { bidiControls, flattenInline, fontBaselineRatio, hyphenAtoms, joiningUnits, ligatureUnits, primaryChar, runStyleOf } from './inlineFlatten';
import { pushAll } from './arrayLoop';
import { packWarichu, type WarichuMark } from './warichu';

// inline の木を atom に平らにする処理 (inlineFlatten.ts) も、ほかのファイルからは従来どおりここから使える
export { bidiControls, flattenInline, joiningUnits, ligatureUnits, primaryChar, runStyleOf };

// 行の高さ (lineMetrics.ts) は、ほかのファイルからは従来どおりここから使える
export { DEFAULT_BASELINE_RATIO, lineMetrics, type LineMetrics };

// LIndexPageCitationList (索引のページ番号の並び) は、組版 (layoutEngine の layoutInlineRun) が、字と行内の箱に置き換えてから平らにする
export type InlineChild = string | LInline | LRuby | LTateChuYoko | LLeader | LFootnote | LPageNumberCitation | LImage | LInlineContainer | LFootnoteCitation | LIndexPageCitationList;

export interface Atom {
  kind: 'glyph' | 'ruby' | 'tcy' | 'leader' | 'box' | 'break';
  /**
   * 行の高さの計算に使う基線の比 (字の大きさの箱の上端から基線まで)。代わりの書体の字のとき、最初に使える書体の値 (primaryFontMetrics)。
   * HTML の行 (fontBaseline) では、どの atom にも、その書式の最初に使える書体の上の高さ・下の深さから決めた値 (inlineFlatten.ts の fontBaselineRatio)
   */
  primaryRatio?: number;
  /** 代わりの書体の字のとき、最初に使える書体の上下 (ascent・descent) と基線の比 (XSL の行の高さに使う: 和文の代わりの書体の字で基線を動かさない) */
  primaryFont?: { ascent?: number; descent?: number; baselineRatio: number };
  /**
   * line-height: normal の字 (st.lineHeightNormal) が代わりの書体 (読み込んだ書体。既定の書体は数えない) で組まれたとき、その書体が
   * 行の高さに求める基線の上・下 (pt。fontManager.ts の normalLineBounds)。CSS の行の高さ (lineMetrics.ts の lineMetricsCss) が、行の上下の下限に入れる (CSS Inline 3 §5.3)
   */
  fallbackNormal?: { above: number; below: number };
  /**
   * 語間 (空白) を追込みで詰めない行の種類 (markWordSqueeze が付ける。ブロックの wordSqueezeJustifiedOnly)。
   * WSQ_BODY = 途中の行 (text-align で組む行)、WSQ_LAST = 最後の行・改行で終わる行 (text-align-last で組む行) では詰めない。無ければどの行でも詰めてよい
   */
  noWordSqueeze?: number;
  /** 中身の無い inline の目印 (id の位置だけを記録する幅 0 の箱) */
  idMark?: boolean;
  /** 割注の 2 行を入れた行内の箱 (warichu.ts の warichuBox。字を含む箱) */
  wariBox?: boolean;
  /**
   * 行の中で見つけた絶対配置の箱の、見つけた所の目印 (idMark の箱。LInline.staticAnchor)。行末の空白を捨てるときは、目印を飛ばして
   * その前の空白も捨てる (目印は行に残す): 目印があっても、行の字の位置を変えない
   */
  staticMark?: boolean;
  /** 行の中に書いた CSS の float の、書いた所の目印の番号 (staticMark の箱。LInline.floatAnchor)。組版は、この目印を含む行を組むときに float を置く */
  floatMark?: number;
  /**
   * 行内の箱の外側の空き (CSS の margin。LInline.inlineMargin の bound) の箱: 箱の始まりの側 (start) か終わりの側 (end)。
   * 改行の機会の計算 (markLineBreaks) では字の並びに入れず、前後の字の間の機会を、箱の margin の端の外に付ける
   * (終わりの側の空きの後ろ・始まりの側の空きの前。CSS Text 3 §5.5)
   */
  edgeGap?: 'start' | 'end';
  /**
   * 行内の箱の始まり・終わりの罫線と内側の空き (padding) の詰め物 (frameOpen・frameClose と一緒に付く。inlineFlatten.ts)。改行の機会を決める
   * 字の並び (markLineBreaks) には入れず、前後の字どうしで決める (moveBreaksOutsideEdgeGaps が、始まりの側の詰め物の前へ機会を移す)
   */
  frameSpacer?: true;
  /** 折り返した行の先頭に来たら捨てる空き (アンテナハウス互換の、行内の箱の始まりの側の margin。LInline.inlineMargin の dropStartAtWrap) */
  dropAtWrap?: boolean;
  /** 最小の幅を測る組み方 (min-content) の字。overflow-wrap: break-word の語の途中を分割点に数えない (Text 3 §5.5) */
  intrinsic?: boolean;
  /**
   * grid の項目の min-content を測る組み方の字 (layoutEngine の FlowInit.gridItemMin)。収まる分綴の位置も、戻れる分割点も無い行は、
   * 最初の分綴の位置で分ける (分綴の位置は折り返しの機会: CSS Text 3 §5.4。min-content は折り返しの機会を全部取った幅: CSS Sizing 3 §5.1)
   */
  hyphenMin?: boolean;
  first: string;
  last: string;
  /**
   * 2 字以上の字の単位 (書記素クラスタ。UAX #29) をまとめた字: 並び全体 (基底の字 + 結合文字、絵文字の並びなど)。
   * first・last は基底の字 (並びの最初の字) で、字の種類で決まる処理 (禁則・約物の詰め・和欧間のアキ) は基底の字で行う
   */
  cluster?: string;
  /** 字ごとに分けて組んだクラスタの 2 つ目以降の字 (どの書体も並び全体を持たないとき)。前の字と同じ字の単位で、前では行を分けない (glue も付く) */
  clusterCont?: boolean;
  /**
   * つながる字の並び (アラビア文字の語など。1 つの atom) を、字ごとの断片に分ける関数 (inlineFlatten.ts の joinedPieces)。
   * 語の途中で折ってよい書式の並びだけが持つ。splitJoinedAtoms が、要るときだけ呼んで置き換える。分けられなければ undefined
   */
  splitJoined?: () => Array<Partial<Atom> & { first: string; last: string; advance: number }> | undefined;
  /** つながる字の並びを分けた断片の、2 つ目以降 (前の断片と同じ語。字の組の詰め (kern) を前の断片との間に入れない) */
  joinPiece?: boolean;
  advance: number;
  isSpace: boolean;
  /**
   * 残したタブ (U+0009。CSS Text 3 §4.1.2): 送り (advance) は、行の中の位置で決まる (tabAdvance)。size はタブ位置の間隔、half は 0.5ch (pt)。
   * 行を分けるとき (breakOne) と、行を置くとき (positionLine) に、その行の始まりからの位置で決める
   */
  tab?: { size: number; half: number };
  runId: number;
  /**
   * 字の atom: 元のテキストの節 (要素の間の字の並び) の通し番号 (FlattenState.textRuns)。WeasyPrint の組み方 (LDocument.kernWithinText) で、
   * 節をまたぐ字の組には字詰め (kern) を当てない
   */
  textRun?: number;
  /** page-number-citation の字 (参照の引数の鍵) */
  cite?: string;
  st: ResolvedStyle;
  bg?: string;
  /** 背景 (bg) を持つ inline の内容の領域 (inlineBoxFontMetrics の文書)。無ければ、字の大きさの箱に塗る */
  bgArea?: InlineContentArea;
  g?: GlyphMetrics;
  r?: RubyMetrics;
  /** ルビの字の色 [上側, 下側] (LRuby.rubyColor・rubyColorUnder。rubyPosition: 'under' なら入れ替えたもの)。無ければ字の色 */
  rubyColors?: [string | undefined, string | undefined];
  /** ルビの字を組む OpenType の機能 (LRuby.rubyFeatures)。無ければ親文字と同じ */
  rubyFeatures?: string[];
  /** 字の配り方 [上側のルビ, 下側のルビ, 親文字] (LRuby.rubyAlign・rubyAlignUnder・rubyAlignBase)。無ければ、これまでの配り方 (distribute) */
  rubyAligns?: [RubyAlign | undefined, RubyAlign | undefined, RubyAlign | undefined];
  t?: TateChuYokoMetrics;
  leader?: LeaderSpec;
  box?: BoxSpec;
  /**
   * 欧文の書体で組む語の字: ギリシャ文字・キリル文字が 2 字以上続く語の字 (inlineFlatten.ts の markLatinWords)。書体・字の組の詰め・
   * 和欧間のアキ・分綴を、ラテン文字の語と同じに扱う
   */
  latinWord?: boolean;
  /** 幅 0 で字形を描かない字 (単独の ZWNJ・LRM・RLM など。Default_Ignorable_Code_Point)。双方向の並べ替え・改行の決まりには加わる */
  hidden?: boolean;
  /** 直前と同じ語の一部 (脚注の参照記号など)。この atom の前では改行しない */
  glue?: boolean;
  /** XSL-FO の keep-together.within-line="always" の行内の要素の 2 つ目以降の atom。収まらないときも前で分けずにはみ出す (§7.20.3) */
  keepGlue?: boolean;
  /** この atom の前で改行してよいか (UAX #14 で段落ごとに決めたもの。markLineBreaks) */
  lbBefore?: boolean;
  /** lbBefore が、辞書で決めた語の境目 (タイ語など、語の間に空白を書かない用字。complexContextBreaks) による */
  lbDict?: boolean;
  /** vertical-align: top・bottom の箱: 行の高さを決めてから、行の箱の上端・下端に揃える (lineMetrics) */
  lineAlign?: 'top' | 'bottom';
  /**
   * vertical-align: top・bottom の行内の要素 (置き換えでない箱) の中身の atom: 同じ要素の atom は同じ印を持ち、行ごとに、その行の中の
   * 同じ印の atom をまとめて 1 つの箱 (aligned subtree。CSS 2.1 §10.8.1) として揃える (lineMetrics)。alignBase は、部分木の中でのずらし
   * (中の上付きなど)。揃えた位置は、部分木のずらし + alignBase
   */
  alignGroup?: object;
  alignBase?: number;
  /** vertical-align: top・bottom の inline-container の箱 (LInlineContainer.ownLineAlign): 囲む top・bottom の行内の要素の部分木に入れない */
  ownLineAlign?: true;
  /** 前で改行してよいが、ほかに改行できる位置が無いときだけ使う (斜線の後ろ。UAX #14 §5.1 SY の推奨。lineBreakActions の soft) */
  lbSoft?: boolean;
  /** 表のセルの最小の幅を測るとき、前後で改行しない画像 (LImage.noWrapInCellMin) */
  noWrapInCellMin?: boolean;
  /** 行頭 (空の行になるとき) では無視する強制改行 (行内の要素のブロックの ::before / ::after。LInline.softBreak) */
  soft?: boolean;
  /** block-start 方向 (横書きは上・縦書きは右) への持ち上げ量 pt */
  shift?: number;
  /** ルビのはみ出し: 前 (ovL)・後ろ (ovR) の字に掛けた長さ。advance からは差し引き済み (行頭・行末では掛けない) */
  ovL?: number;
  ovR?: number;
  /**
   * 韓国語の中点 (U+00B7。KLREQ の中点類 cl-07) を、和文の中点類と同じに、字面を中央に置いた全角の字幅にした字 (adjustJapaneseSpacing の
   * widenKoreanMiddleDot)。約物の詰め・行の調整では中点類として扱う
   */
  koDot?: true;
  /** 熟語ルビ (LRuby.jukugo) の、同じ熟語の組の番号 */
  jukugo?: number;
  /** 熟語ルビの組のルビの字を、ベタ組で置き始める位置 (ルビの箱 (r.advance) の始まりから。placeJukugo が決める) */
  rubyAt?: number;
  /** advance の末尾に足した和欧間アキ。行末に来たら捨てる (行末の字の後ろにアキを残さない) */
  trail?: number;
  /** CSS の text-autospace で、この字と次の字の間に入れたアキ (trail に含む)。placeAutospaceBidi が見た目の境目に置き直す */
  autospaceAfter?: number;
  /** 分綴: この字の後ろで、ハイフン (この atom の並び。hyphenate-character が空の文字列なら空) を付けて行を分けてよい */
  hyphen?: Atom[];
  /** 分綴で行末に足した字 (hyphenAtoms で作ったもの。入力の字ではない)。字の節の GlyphArea.hyphen になる */
  insertedHyphen?: boolean;
  /** この字の後ろにソフトハイフン (U+00AD) がある (その語は自動の分綴をしない。CSS Text 3 §5.3) */
  softHyphen?: boolean;
  /** 字形を inline 方向にずらす量 (始め括弧類の前のアキを詰めたとき、字面を前へ寄せる) */
  dx?: number;
  /** letter-spacing の字の前・後ろの半分 (XSL §7.17.2。advance に含む。行頭・行末に来たら捨てる) */
  lsLead?: number;
  lsTrail?: number;
  /** 段落の 1 行目の先頭の字 (行頭の始め括弧の前のアキを詰めるか決める) */
  paraStart?: boolean;
  /** 強制改行の直後の行の先頭の字 (axf:punctuation-trim の start-except-first で、行頭を詰めない行) */
  afterBreak?: boolean;
  /** 罫線・余白つきの inline の始まり / 終わり (この atom の送りが、始端 / 終端の余白 + 罫線) */
  frameOpen?: InlineFrame;
  frameClose?: InlineFrame;
  /** この atom を囲む枠 (外側から) */
  frames?: InlineFrame[];
  /** 行で分かれた枠の切れ目に、行を切り出した後で足した空き (box-decoration-break: clone の罫線 + 余白。元の atom の並びには無い) */
  frameEdge?: boolean;
  /** この atom (参照記号の先頭) を含む行が置かれたページに、脚注本体も置く */
  fnRef?: LFootnote;
  src?: string;
  /** 双方向の埋め込みの深さ (UAX #9。markBidi で付ける。偶数は左から右、奇数は右から左) */
  bidiLevel?: number;
  /** L1 で段落の深さに戻す字: 1 = 空白 (WS・隔離の制御)、2 = 区切り (S・B) */
  bidiReset?: 1 | 2;
  /** 元の入力の節の通し番号 (sourceRef.ts)。字を含む inline (無ければ block) */
  ref?: number;
  /** ルビ: 親文字の字とルビの字に付ける入力の節の番号 (タグ付き PDF の RB・RT。LRuby.tagParts) */
  rubyRefs?: { base?: number; text?: number };
  /** 割注の字・括弧 (warichu.ts)。行を作るとき (makeLine) に、行の中の同じ割注の atom を 1 つの行内の箱にまとめる */
  wari?: WarichuMark;
  /** この atom の前・後ろに入れる双方向の制御文字 (unicode-bidi の inline の始まり・終わり。Writing Modes 3 §2.4.2) */
  bidiOpen?: number[];
  bidiClose?: number[];
  /** 段落の埋め込みの深さ (markBidi が決めたもの) */
  bidiPara?: number;
}

/**
 * 行内の箱 (inline) の内容の領域 (CSS 2.1 §10.6.1・CSS Inline 3 §6.4): その inline の基線から block 方向の前 (above)・後ろ (below) への長さ。
 * 横書きは最初に使える書体の ascent・descent、縦書きは中央の基線を挟んで半分ずつ。shift は、その inline の基線のずらし (baseline-shift の合計。上向きが正)
 */
export interface InlineContentArea {
  above: number;
  below: number;
  shift: number;
  /** vertical-align: top・bottom の部分木の中の領域: 部分木の中でのずらし (揃えた位置は、部分木のずらし + alignBase。lineMetrics) */
  alignBase?: number;
}

/** 行内に置く箱 (画像・inline-container)。寸法は行の書字方向に対する値 */
/** 罫線・余白つきの inline (文字を囲む枠) */
export interface InlineFrame {
  id: number;
  /** 枠の行内の要素の relative-position のずらし (ResolvedStyle.relShift。物理の向き、右・下が正) */
  relShift?: { x: number; y: number };
  /** 内容の領域 (inlineBoxFontMetrics の文書)。無ければ、中の字の大きさの箱を囲む */
  area?: InlineContentArea;
  /** 物理辺の罫線と余白 */
  border: BorderStyle;
  padding: Edges;
  bg?: string;
  /** 背景の色を塗る範囲 (無ければ border の箱。LInline.backgroundClip) */
  bgClip?: 'padding-box' | 'content-box' | 'text';
  /** 背景画像 (LInline.backgroundImage。行で分かれた断片ごとに、その断片の箱に置く) */
  bgImage?: import('./lnode').LNode['bgImage'];
  /** 罫線の画像 (LInline.borderImage。画像本来の大きさを決めたもの。行で分かれた断片ごとに、その断片の罫線の箱に描く) */
  borderImage?: import('./lnode').LNode['borderImage'];
  /** 背景を字の形で切り抜く枠 (background-clip: text) の番号 (枠の id)。枠の箱と、枠の中の字の並びの箱に付ける (Area.textClip) */
  textClip?: number;
  /** 角丸 (border-radius)。枠の罫線と背景を丸め、中の画像も丸めて切り抜く */
  radius?: BorderRadius;
  /** 描くときだけの効果 (transform・opacity)。枠の Area に印を付け、組み終えてから中身とまとめて付ける (paintEffect.ts) */
  fx?: import('./types').PaintEffect;
  /** 罫線・余白を描く枠か (false ならリンク・注釈の範囲だけを示す) */
  box: boolean;
  /** 輪郭線 (CSS の outline)。行ごとの断片を囲む線を、行の字より後に描く (場所は取らない) */
  outline?: import('./types').Outline;
  /** 輪郭線の箱を、この inline の効果 (opacity) に入れるための、節の番号 (字の背景の fxRef と同じ) */
  outlineRef?: number;
  /** リンク・注釈の範囲の箱の、元の inline の節の番号 (Area の sourceRef。タグ付き PDF で、注釈を Link の構造に結ぶ) */
  linkRef?: number;
  /** 行で分かれた断片のそれぞれを、罫線・余白で包む (box-decoration-break: clone。CSS Fragmentation 3 §5.4) */
  clone?: boolean;
  /**
   * clone の枠の外側の空き (CSS の margin。行の進む向きの始まり・終わり)。行で分かれた断片のそれぞれに付け直す
   * (CSS Fragmentation 3 §5.4: 断片のそれぞれを、border・padding・margin で包む)
   */
  cloneMargin?: { start: number; end: number };
  link?: LinkTarget;
  annot?: Annotation;
  /** 枠の最初の atom (注釈は、これを含む行にだけ付ける) */
  first?: Atom;
}

export interface BoxSpec {
  node: LNode;
  /** inline 方向の送り */
  adv: number;
  /** block 方向の厚み */
  cross: number;
  /** 横書き: 箱の上端から基線まで / 下端までの距離 (縦書きは cross/2 ずつ) */
  above: number;
  below: number;
  /** 中身をずらす向きのある fo:inline-container の箱 (LNode.ovAlign を中に持つ)。行を置くときに見る */
  ovAlign?: true;
}

export interface LeaderSpec {
  pattern: 'dots' | 'rule' | 'space';
  /** dots の 1 文字 */
  g?: GlyphMetrics;
  /** dots の繰り返しの単位が 2 文字以上のとき (use-content の文字列)、その字の並び。pitch はその送りの合計以上 */
  gs?: GlyphMetrics[];
  pitch: number;
  thickness: number;
  /** rule の線種 (solid 以外) */
  ruleStyle?: BorderLineStyle;
  min: number;
  opt: number;
  max: number;
  /** CSS の leader() (前で改行できる。後ろの内容とは同じ行に置く) */
  css?: boolean;
  /** CSS の leader() の字を、リーダーの始めの端から並べる (LLeader.cssLeaderFromStart) */
  fromStart?: boolean;
  /** 周期を合わせる格子の基準 (LLeader.alignment) */
  align?: 'reference-area' | 'page';
}

export interface FlattenState {
  run: number;
  /** テキストの節 (要素の間の字の並び) の通し番号 (Atom.textRun) */
  textRuns?: number;
  /** 段落のブロックの、タブ位置の間隔と 0.5ch (pt)。flattenInline の最初の呼び出し (ブロックの書式) で決める (CSS Text 3 §4.2) */
  tab?: { size: number; half: number };
  /** ギリシャ文字・キリル文字の語を、欧文の書体に替えない (アンテナハウス互換) */
  noLatinWords?: boolean;
  /** 脚注: ラベル取得と参照記号の縮小率。無ければ '*' だけ出して本体は捨てる */
  footnote?: { label(fn: LFootnote): string; scale: number };
  /** ページ番号参照 (fo:page-number-citation) の解決 */
  cite?: (refId: string, last?: boolean, format?: string, physical?: boolean, style?: ResolvedStyle) => string;
  /** 画像 / inline-container を、行内の箱に組む (Flow が与える) */
  image?: (c: LImage, st: ResolvedStyle) => BoxSpec;
  inlineBox?: (c: LInlineContainer, st: ResolvedStyle) => BoxSpec;
  /** 行内の要素の背景画像の、画像本来の大きさを決める (Flow が与える。ブロックの背景と同じ決め方)。描けない画像は undefined */
  bgImage?: (bi: import('./types').BackgroundImage) => import('./lnode').LNode['bgImage'];
  /** 罫線の画像の、画像本来の大きさを決める (読めない画像は undefined: 罫線の線種で描く) */
  borderImage?: (bi: import('./types').BorderImage) => import('./lnode').LNode['borderImage'];
  /** 行を置く領域の inline 方向の寸法 (leader-length の百分率の基準) */
  containerI?: number;
  /** 中身の長さを測っている (表の自動レイアウト)。百分率の長さは決められない */
  intrinsic?: boolean;
  /** 行の中に置けないブロック水準の部品 (行内の箱の子のブロック。type はその種類) を置かずに捨てたときに呼ぶ (知らせるため) */
  dropped?: (type: string) => void;
}

export function isInlineChild(c: unknown): c is InlineChild {
  if (typeof c === 'string') return true;
  const t = (c as { type?: string }).type;
  return t === 'inline' || t === 'ruby' || t === 'tate-chu-yoko' || t === 'leader' || t === 'footnote' || t === 'page-number-citation' || t === 'image' || t === 'inline-container' || t === 'footnote-citation' || t === 'index-page-citation-list';
}

// ───────────────────────── 行分割 ─────────────────────────

/**
 * atom 間で改行してよいか。leader の前後は (目次の見出しと頁番号を離さないため) 不可。
 * 改行の機会は、段落ごとに markLineBreaks (UAX #14) が b.lbBefore に付けたものを使う。lbBefore の無い atom は、中身の無い目印 (idMark。
 * glue で先に弾く) と、目印の後ろに来た段落の最初の字だけで、文頭 (UAX #14 の sot) では改行しない
 */
const LETTER = /^[\p{L}\p{N}\p{M}]$/u;
const COMBINING = /^\p{M}$/u;
function canBreakAtoms(a: Atom, b: Atom): boolean {
  // CSS の leader(): 前の内容の後ろ (空白の後) で改行してよい。leader が入らなければ、leader と後ろの内容を次の行に置く (Content 3 §2.5.3)
  if (b.kind === 'leader' && b.leader?.css && a.kind === 'glyph' && /^\p{Zs}$/u.test(a.last)) return true;
  if (a.kind === 'leader' || b.kind === 'leader' || b.glue) return false;
  // 折り返さない (white-space: nowrap・pre) 字どうしの間では改行しない (Text 3 §3)。はみ出すのが nowrap の外の字 (後ろのバッジや空白) でも、
  // nowrap の中のハイフンなどで折り返さない
  if (a.st.noWrap && b.st.noWrap) return false;
  // word-break (Text 3 §5.2): break-all は字と字の間でも改行してよい。keep-all は字と字の間では改行しない
  const wb = b.st.wordBreak ?? a.st.wordBreak;
  // break-all は字を ID として扱う (Text 3 §5.1)。ID でも、行頭に置けない字 (小書きの仮名・長音記号など) の前では改行しない
  // 結合文字・異体字セレクタ (General_Category が M の字) の前は、字の単位 (基底の字 + 結合文字。UAX #29 GB9・GB9a) の中なので、break-all でも分けない
  // (break-all が ID として扱うのは字の単位。Text 3 §5.1)。UAX #14 の機会 (LB9: 結合文字の前は改行しない) に任せる
  // keep-all でも、辞書で決めた語の境目 (タイ語など) では改行してよい (Text 3 §5.1 の word-break の keep-all: 字と字の間の機会を無くすが、
  // 辞書による改行の機会は残す)。break-all は、SA の字も ID と同じに扱う (字の単位の間で改行してよい)
  if (wb && wb !== 'normal' && !(wb === 'keep-all' && b.lbDict) && a.kind === 'glyph' && b.kind === 'glyph' && !a.isSpace && !b.isSpace && LETTER.test(a.last) && LETTER.test(b.first) && !COMBINING.test(b.first)) {
    // 利用者が足す・外す禁則の文字 (st.kinsoku) も見る (lineBreak.ts の resolveClass と同じ)
    const kb = b.st.kinsoku;
    const ka = a.st.kinsoku;
    const headNo = !!kb?.noStart?.includes(b.first) || (!kb?.allowStart?.includes(b.first) && isLineHeadProhibited(b.first, b.st.looseLineStart));
    const endNo = !!ka?.noEnd?.includes(a.last) || (!ka?.allowEnd?.includes(a.last) && isLineEndProhibited(a.last));
    // line-break で決めた改行の機会 (lineBreak.ts。loose・anywhere の、小書きの仮名・句読点などの前の機会) は、break-all でも残す
    // (break-all は改行の機会を足すだけで、line-break の決まりを強めない: CSS Text 3 §5.2・§5.3)。前は、break-all の字の間を
    // 行頭禁則の字の一覧だけで決め、line-break: loose・anywhere でも小書きの仮名・句読点の前で改行しなかった
    return wb === 'break-all' && ((!headNo && !endNo) || !!b.lbBefore);
  }
  return b.lbBefore ?? false;
}

/** 断片に分けるとき、最初の断片だけに残す印 (並びの始まりの側のもの) と、最後の断片だけに残す印 (終わりの側のもの) */
const PIECE_START_KEYS = ['bidiOpen', 'paraStart', 'frameOpen', 'ovL', 'lsLead', 'dx', 'afterBreak', 'fnRef'] as const;
const PIECE_END_KEYS = ['bidiClose', 'frameClose', 'trail', 'lsTrail', 'ovR', 'hyphen', 'softHyphen'] as const;

/**
 * 語の途中で折るために、つながる字の並び (アラビア文字の語など。inlineFlatten.ts が 1 つの atom にまとめたもの) を、字ごとの断片の atom に分ける。
 * 行に分ける前 (markLineBreaks の前) に呼ぶ。分けるのは:
 *  - word-break: break-all の並び (CSS Text 3 §5.1: 字 (AL の字も) を ID として扱い、字と字の間で折ってよい。行を埋めるように折るので、常に分ける)
 *  - overflow-wrap: anywhere・break-word (XSL-FO は、語の途中の強制分割) の並びのうち、行の幅 L より長いもの (§5.5: ほかに折れる所が無く、
 *    語が行に収まらないときだけ、語の途中で折る。L 以下の語は、次の行へ送れば収まるので分けない)。最小の幅を測るときの break-word は分けない
 *    (§5.5: break-word の語の途中の機会は、最小の幅 (min-content) を決めるときには数えない)
 * 断片の字形は、折らないときと同じつながった形 (§5.1 の注。joinedPieces)
 */
export function splitJoinedAtoms(atoms: Atom[], L: number, intrinsic = false): void {
  for (let i = atoms.length - 1; i >= 0; i--) {
    const a = atoms[i];
    if (!a.splitJoined) continue;
    const ow = a.st.overflowWrap;
    const need = a.st.wordBreak === 'break-all' || (ow !== 'normal' && !(ow === 'break-word' && intrinsic) && a.advance > L + EPS);
    if (!need) continue;
    const pieces = a.splitJoined();
    if (!pieces) continue;
    const { splitJoined: _s, ...rest } = a;
    const made = pieces.map((p, k) => {
      const atom: Atom = { ...rest, ...p };
      if (k > 0) {
        for (const key of PIECE_START_KEYS) delete atom[key];
        atom.joinPiece = true;
      }
      if (k < pieces.length - 1) for (const key of PIECE_END_KEYS) delete atom[key];
      return atom;
    });
    // 字の後ろに足した空き (和欧間のアキなど) は、最後の断片の送りに残す
    const extra = a.advance - (a.g?.advance ?? a.advance);
    if (extra) made[made.length - 1].advance += extra;
    atoms.splice(i, 1, ...made);
  }
}

/** 改行の調整 (CSS の line-break と、アンテナハウス互換の looseLineStart) */
function lineBreakOptionsOf(st: ResolvedStyle): LineBreakOptions {
  const lb = st.lineBreak;
  const strictness = lb === undefined ? 'strict' : lb === 'auto' ? 'normal' : lb;
  // アンテナハウス互換の HTML の line-break: auto: 小書きの仮名・長音記号・繰返し記号の前でも改行する (TextStyle.lineBreakAutoAh)
  const autoAh = lb === 'auto' && !!st.lineBreakAutoAh;
  const cjk = /^(ja|zh)\b/i.test(st.language ?? '');
  // line-break: normal (書いたもの) は、日本語・中国語の文で、小書きの仮名・長音記号 (Line_Break が CJ) の前で改行してよい
  // (CSS Text 3 §5.2: strict だけが止め、normal・loose は許す。loose は lineBreak.ts で言語によらず許す)。
  // 既定の auto は normal と同じに組むが、CJ の前は止めたままにする (§5.2 の auto は UA が決めてよい。line-break を書かない文書の組みを変えない)
  const cjNormal = lb === 'normal' && cjk;
  // 斜線の後ろは、次の改行の機会まで 5 字未満なら改行しない (UAX #14 §5.1 SY の推奨。「and/or」「w/o」を分けない)
  return { strictness, cjk, looseLineStart: !!st.looseLineStart || autoAh || cjNormal, ...(autoAh ? { looseIterationMarks: true } : {}), ...(st.kinsoku ? { kinsoku: st.kinsoku } : {}), symbolBreakMinDistance: st.lineBreakWp ? 0 : 5, ...(st.lineBreakWp ? { noWordInitialHyphenRule: true } : {}) };
}

/**
 * 段落の atom の並びの、atom と atom の間の改行の機会を、UAX #14 で決める (lbBefore)。
 * 字の atom は字そのもの、行内の箱 (画像など) は U+FFFC、leader も U+FFFC、強制改行は LF、ゼロ幅空白は ZW として並べる。
 * 中身の無い目印 (id の位置) は並びに入れない (前後の字の間の機会を、目印の後ろの atom に付ける)
 */
export function markLineBreaks(atoms: Atom[]): void {
  const cps: number[] = [];
  const optsOf: LineBreakOptions[] = [];
  const langOf: Array<string | undefined> = [];
  const firstIdx: number[] = new Array(atoms.length).fill(-1);
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    // 中身の無い目印・行内の箱の外側の空き・罫線と内側の空きの詰め物は、字の並びに入れない (前後の字どうしで機会を決める。
    // 詰め物を U+FFFC (UAX #14 の CB: 前後で改行してよい) として並べると、padding のある <code>/</code> の前 (LB13: SY の前は、空白の後でも
    // 改行しない) や、箱の後ろの「,」の前 (LB13: IS の前) で改行していた)
    if (a.idMark || a.edgeGap || a.frameSpacer) continue;
    let o = lineBreakOptionsOf(a.st);
    // アンテナハウス互換 (ambiguousWideBreak): 字の送りが字の大きさの 9 割以上の字は、全角の字として組む
    // (あいまいな字 (AI) を ID にする目安。lineBreak.ts の aiWide)
    if (a.st.ambiguousWideBreak && a.kind === 'glyph' && o.cjk && a.st.fontSize > 0 && a.advance >= a.st.fontSize * 0.9) o = { ...o, aiWide: true };
    const push = (cp: number) => {
      cps.push(cp);
      optsOf.push(o);
      langOf.push(a.st.language);
    };
    firstIdx[i] = cps.length;
    if (a.kind === 'break') push(0x0a);
    else if (a.kind === 'box' && a.isSpace && a.advance === 0) push(0x200b);
    else if (a.kind === 'box' || a.kind === 'leader') push(0xfffc);
    else {
      const f = a.first.codePointAt(0) ?? 0xfffc;
      // 字の単位 (書記素クラスタ) の atom は、並びの字をすべて並べる (atom の中の機会は使わない)。結合文字・ZWJ は UAX #14 の LB9 で
      // 基底の字の性質になるので、前後の機会は基底の字で決まる。絵文字の並び・国旗の対 (LB30a・LB30b) も、規則どおりの並びで決まる
      if (a.cluster) for (const c of a.cluster) push(c.codePointAt(0)!);
      else push(f);
      // 合字・ルビなど、字の並びの atom は、最初と最後の字 (atom の中では改行しない)
      if (a.last && a.last !== a.first) push(a.last.codePointAt(0) ?? f);
    }
  }
  const soft: boolean[] = [];
  const act = lineBreakActions(cps, (i) => optsOf[i], soft);
  for (let i = 0; i < atoms.length; i++) {
    const k = firstIdx[i];
    if (k > 0) atoms[i].lbBefore = act[k] !== '×';
    if (k > 0 && soft[k]) atoms[i].lbSoft = true;
  }
  // 語の間に空白を書かない用字 (タイ語など。UAX #14 の SA) の並びの中は、UAX #14 の既定 (AL) では改行の機会が無い。
  // 辞書で決めた語の境目を、改行の機会に足す (UAX #14 §5.1 SA・CSS Text 3 §5)。atom の途中 (字の単位の中) の境目は使わない。
  // SA の字が無ければ dict は null で、何もしない
  const dict = complexContextBreaks(cps, (k) => langOf[k]);
  if (dict) {
    const at = new Set(dict);
    for (let i = 0; i < atoms.length; i++) {
      const k = firstIdx[i];
      if (k > 0 && at.has(k) && act[k] === '×' && !atoms[i].lbBefore) {
        atoms[i].lbBefore = true;
        atoms[i].lbDict = true;
      }
    }
  }
  moveBreaksOutsideEdgeGaps(atoms, firstIdx);
}

/**
 * 行内の箱の外側の空き (edgeGap。CSS の margin) の前後の改行の機会を、箱の margin の端の外に付け直す (CSS Text 3 §5.5: 箱の最初の字の前・
 * 最後の字の後ろの改行の機会では、箱のすぐ前・すぐ後ろ (margin の端) で分け、箱の内容の端と内容の間では分けない)。
 * 空きは字の並びに入れていないので、空きを挟む 2 つの字の間の機会は、後ろの字に付いている。終わりの側の空きは、前では分けない
 * (lbBefore が無い) ので、そのままでよい。始まりの側の空きが字のすぐ前に並んでいれば、機会を、並びの最初の空きへ移す
 * (字の前では分けない)。firstIdx: 字の並びに入れた atom の、並びの中の位置 (入れていなければ -1)
 */
function moveBreaksOutsideEdgeGaps(atoms: Atom[], firstIdx: number[]): void {
  // 始まりの側の空き (edgeGap) と、箱の始まりの罫線・内側の空きの詰め物 (frameSpacer の frameOpen) は、どちらも箱の最初の字の前に並ぶ。
  // 字の前の機会を、並びの最初のものへ移す (詰め物と最初の字の間は glue で分けない)
  const lead = (a: Atom) => a.edgeGap === 'start' || (!!a.frameSpacer && !!a.frameOpen);
  for (let i = 1; i < atoms.length; i++) {
    if (firstIdx[i] < 0 || !lead(atoms[i - 1])) continue;
    let j = i - 1;
    while (j > 0 && lead(atoms[j - 1])) j--;
    const [a, g] = [atoms[i], atoms[j]];
    if (a.lbBefore !== undefined) g.lbBefore = a.lbBefore;
    if (a.lbSoft) g.lbSoft = true;
    if (a.lbDict) g.lbDict = true;
    a.lbBefore = false;
    delete a.lbSoft;
    delete a.lbDict;
  }
}

export interface RawLine {
  items: Atom[];
  hang?: Atom;
  /**
   * hang が hanging-punctuation: last (CSS Text 3 §8.2.1) でぶら下げた、段落の最後の行の末尾の字か。行に収まるときも、行の外に置く
   * (ぶら下げた字は、行の長さ・揃え・両端揃えに数えない) ので、settleHang で行の中に戻さない
   */
  hangLast?: true;
  /** 強制改行または最終行 (均等割付しない) */
  last: boolean;
  /** 空行 (強制改行のみ) のメトリクス用 */
  metric?: Atom;
  indent: number;
  /** 分綴の位置 (自動の分綴・ソフトハイフン) で分けた行 */
  hyphenated?: boolean;
  /**
   * 行を分けた所の、行末で捨てた空白の字 (段落の終わりと強制改行の行には付けない)。行の最後の字の節の GlyphArea.breakSpace になる
   * (タグ付き PDF で、構造の順に読む字に、語の区切りの空白を書くため。ISO 32000-1 §14.8.2.5)
   */
  breakSpace?: string;
  /** 行の終わりの端をずらす量 (正で内へ、負で外へ。XSL 1.1 §7.16.3 の last-line-end-indent を当てた最後の行) */
  endIndent?: number;
  /** この行で詰めてよい量の合計 (squeezeCap を超えて追い込んだ行。breakOne の lineSqueezeBeyondMax) */
  squeezeMax?: number;
}

/** breakOne に渡す、その行の分綴の扱い (breakOneLimited が決める) */
export interface HyphenBreak {
  /** この行は分綴しない (ほかに分けられる位置があるとき。無ければ分綴する: CSS Text 4 §6.3.5: 指定どおりにできないこともある) */
  noHyphen?: boolean;
  /** 分綴せずに分けたときの行末の空きがこの長さ以下なら、分綴しない (hyphenate-limit-zone。CSS Text 4 §6.3.3) */
  zone?: number;
}

const EPS = 1e-6;
/** 1 つのリーダーに並べる字の数の上限 (A4 の行に 1pt の間隔で並べても 500 個ほど) */
export const MAX_LEADER_REPEATS = 20_000;
/**
 * 行に入るかの判定の許容差 (pt)。CSS の計算値は px で小数 4 桁に丸めるので、9.5pt の字は 9.500025pt、16em の幅は 152.000025pt になり、
 * ぴったり入るはずの 16 字がわずかに溢れる。1/1000 pt までは入るとみなす
 */
const FIT_EPS = 1e-3;

/** 行末スペースは捨てて RawLine を作る */
/**
 * 残したタブの送り (CSS Text 3 §4.1.2): 次の字の始まりを、次のタブ位置にそろえる。タブ位置は、ブロックの内容の端から、タブ位置の間隔
 * (tab-size) の倍数の所。次のタブ位置までが 0.5ch より短ければ、その次のタブ位置を使う。間隔が 0 なら、タブは描かない (送り 0)。
 * x は、ブロックの内容の端から、タブの始まりまでの距離 (行の字下げを含む)
 */
function tabAdvance(tab: { size: number; half: number }, x: number): number {
  if (!(tab.size > 0)) return 0;
  const TAB_EPS = 1e-6;
  let w = (Math.floor(x / tab.size + TAB_EPS) + 1) * tab.size - x;
  if (w < tab.half - TAB_EPS) w += tab.size;
  return w;
}

/** 行の字 (items) の中のタブの送りを、行の始まり (字下げ indent の後) からの位置で決める */
function resolveLineTabs(items: Atom[], indent: number): void {
  let x = indent;
  for (const a of items) {
    if (a.tab) a.advance = tabAdvance(a.tab, x);
    x += a.advance;
  }
}

function makeLine(items: Atom[], last: boolean, indent: number): RawLine {
  let e = items.length;
  // white-space-treatment="preserve" などの空白は、行末でも残す (XSL §7.16.8)。
  // 絶対配置の箱の目印 (staticMark) は飛ばして、その前の空白も捨てる (目印は、捨てた空白の後ろ = 行の字の終わりに残す)
  const marks: Atom[] = [];
  // suppress-at-line-break="suppress" の字 (§7.17.3) は、行の最後の字なら、残す空白の指定によらず捨てる (描画しない)
  while (e > 0 && ((items[e - 1].isSpace && (!items[e - 1].st.keepLineEndSpace || items[e - 1].st.suppressAtBreak === 'suppress')) || items[e - 1].staticMark)) {
    if (items[e - 1].staticMark) marks.unshift(items[e - 1]);
    e--;
  }
  const kept = marks.length ? [...items.slice(0, e), ...marks] : items.slice(0, e);
  // 割注の字は、行ごとに 2 行に割った箱にする (warichu.ts)
  return { items: packWarichu(kept), last, indent };
}

/**
 * atoms[start..] から 1 行を切り出す (禁則・ぶら下げ・追い出し)。
 * 回り込みで行ごとに使える幅が変わる場合に、行を 1 本ずつ組むために使う。
 * @returns line: 切り出した行 / next: 次の行の開始位置 (atoms.length なら終端)
 */
/**
 * 和文の字間の調整 (JLREQ §3.1・§3.2 の基礎部分)。flattenInline の結果に、その場で手を入れる。
 *  - 約物の連続: 終わり括弧類・句読点の後ろに約物が続くとき、前の字の後ろの二分アキを詰める (」「 → 間は二分、。」 → ベタ)。
 *    始め括弧類が続くとき (（「)、後ろの字の前の二分アキを詰める。
 *  - 和欧間アキ (textAutospace): 和文と欧文・数字の間にアキを入れる (既定は四分。textAutospaceWidth で変える)
 *  - ルビのはみ出し (rubyOverhang): 親文字より長いルビを、前後の仮名・約物にルビ文字 1 字分まで掛ける
 *  - ペアカーニング (kerning): 横書きの欧文の字の組に、フォントのカーニングを足す
 */
/** 全角の仮名・漢字の用字 (kanaKern の並び): 1 平仮名、2 片仮名 (長音符・片仮名の拡張を含む)、3 漢字 (CJK 統合漢字と拡張 A・互換漢字)、ほかは 0 */
function kanaClass(ch: string): number {
  const c = ch.codePointAt(0) ?? 0;
  if (c >= 0x3041 && c <= 0x309f) return 1;
  if ((c >= 0x30a1 && c <= 0x30ff && c !== 0x30fb) || (c >= 0x31f0 && c <= 0x31ff)) return 2;
  if ((c >= 0x3400 && c <= 0x4dbf) || (c >= 0x4e00 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff)) return 3;
  return 0;
}

/**
 * kernAh: アンテナハウス互換。字の組を詰めるのは、同じ inline の中の字どうしだけ (要素の境目では詰めない)
 */
export function adjustJapaneseSpacing(atoms: Atom[], kern?: (a: Atom, b: Atom) => number, kernAh = false, kanaKern = false) {
  for (const a of atoms) widenKoreanMiddleDot(a);
  for (let k = 0; k < atoms.length; k++) {
    const a = atoms[k];
    // 熟語ルビ: 同じ熟語の組の並びをまとめて置く (JLREQ 付録 F)
    if (a.kind === 'ruby' && a.r && a.jukugo !== undefined && a.st.direction !== 'rtl') {
      let e = k + 1;
      while (e < atoms.length && atoms[e].kind === 'ruby' && atoms[e].jukugo === a.jukugo && atoms[e].r) e++;
      if (e - k > 1) {
        placeJukugo(atoms.slice(k, e), sameWarichuText(a, atoms[k - 1]) ? atoms[k - 1] : undefined, sameWarichuText(a, atoms[e]) ? atoms[e] : undefined);
        k = e - 1;
        continue;
      }
    }
    // 割注の括弧・中身の字と、その外の字の間は詰めない (割注の括弧と前後の字の間はベタ。JLREQ §3.4.2)
    if (a.kind === 'ruby' && a.r && a.st.rubyOverhang && a.st.direction !== 'rtl') rubyOverhang(a, sameWarichuText(a, atoms[k - 1]) ? atoms[k - 1] : undefined, sameWarichuText(a, atoms[k + 1]) ? atoms[k + 1] : undefined);
    // axf:punctuation-trim="all":
    // 全角の字幅の約物 1 字を二分にする。始め括弧類は前の二分を、終わり括弧類・句読点類は後ろの二分を、中点類は前後の四分ずつを詰める。
    // 半角にした約物は、後の約物の連続の詰め・行頭行末の詰め (字幅が全角のときだけ詰める) の対象にならない
    if (a.kind === 'glyph' && a.st.punctuationTrimAll && a.first === a.last && a.advance > a.st.fontSize * 0.9) {
      const fs = a.st.fontSize;
      if (closingAt(a, a.first)) a.advance -= fs / 2;
      else if (isOpeningPunct(a.first)) {
        a.advance -= fs / 2;
        a.dx = (a.dx ?? 0) - fs / 2;
      } else if (middleAt(a, a.first)) {
        a.advance -= fs / 2;
        a.dx = (a.dx ?? 0) - fs / 4;
      }
    }
  }
  // kanaKern で詰めた、いまの同じ用字の並びの中の量の合計 (並びの終わりの字で返す)
  let kanaRun = 0;
  for (let k = 0; k + 1 < atoms.length; k++) {
    const a = atoms[k];
    const b = atoms[k + 1];
    if (a.kind !== 'glyph' || b.kind !== 'glyph' || !sameWarichuText(a, b)) {
      if (kanaRun && a.kind === 'glyph') a.advance -= kanaRun;
      kanaRun = 0;
      continue;
    }
    const fa = a.st.fontSize;
    const fb = b.st.fontSize;
    // 字の組の詰め (kern): 書式が同じなら、inline の境目をまたいでも詰める (CSS Text 3 §7.3: 書式の実際の変化が無い境目では、
    // 字形の処理を切ってはならない)。上げ下げ (vertical-align) の違う境目では切る。余白・枠のある境目は間に箱の atom が入るので、隣り合わない
    const sameBox = kernAh ? a.st === b.st : (a.shift ?? 0) === (b.shift ?? 0);
    if (kern && a.st.kerning && b.st.kerning && fa === fb && sameBox && kernablePair(a.last, b.first)) a.advance += kern(a, b);
    else if (kanaKern && kern && a.st.kerning && b.st.kerning && fa === fb && sameBox && kanaClass(a.last) !== 0 && kanaClass(a.last) === kanaClass(b.first)) {
      // 全角の仮名・漢字の組 (アンテナハウス互換の kanaKern): 同じ用字 (片仮名・平仮名・漢字) の並びの中だけ詰め、並びの終わりで詰めた分を
      // 返す (並びの後ろの字は全角の升目の位置のまま。『CSSページ組版入門』第 4 版の見本の「プロパティは」「ページ媒体」と同じ)
      const d = kern(a, b);
      a.advance += d;
      kanaRun += d;
    }
    if (kanaRun && !(b.kind === 'glyph' && kanaClass(b.first) !== 0 && kanaClass(a.last) === kanaClass(b.first) && sameWarichuText(a, b))) {
      a.advance -= kanaRun;
      kanaRun = 0;
    }
    if (a.st.punctuationSqueeze !== false) {
      // 詰めたときの間隔 (axf:punctuation-spacing。既定は二分)
      const sp = a.st.punctuationSpacing;
      if (closingAt(a, a.last) && (isOpeningPunct(b.first) || closingAt(b, b.first) || middleAt(b, b.first)) && a.advance > fa * 0.9) {
        // 既定 (二分) では 」「 の間は二分、。」 などはベタ。axf:punctuation-spacing の指定があれば、終わり括弧類の後ろのアキを
        // 間隔の分にしてから二分詰める (0.75em なら ）、 は 0.25em 空き、0.25em なら 0.25em 重なる)
        a.advance -= sp !== undefined && !middleAt(b, b.first) ? fa - sp * fa : fa / 2;
      } else if ((isOpeningPunct(a.last) || middleAt(a, a.last)) && isOpeningPunct(b.first) && b.advance > fb * 0.9) {
        // 始め括弧類どうし、中点類の後ろの始め括弧類 (JLREQ 3.1.4: 中点類の後ろに始め括弧類が連続する場合は、前の中点類の後ろを四分アキ)
        // は、後ろの始め括弧類の前の二分アキを詰める
        b.advance -= fb / 2;
        b.dx = (b.dx ?? 0) - fb / 2;
      } else if (sp !== undefined && b.st.punctuationSqueeze !== false) {
        // 約物と約物でない字の間 (二分のアキ) を、間隔の分にする
        if (closingAt(a, a.last) && isPlainChar(b, b.first) && a.advance > fa * 0.9) {
          a.advance -= fa / 2 - sp * fa;
        } else if (isPlainChar(a, a.last) && isOpeningPunct(b.first) && b.advance > fb * 0.9) {
          const d = fb / 2 - (b.st.punctuationSpacing ?? 0.5) * fb;
          b.advance -= d;
          b.dx = (b.dx ?? 0) - d;
        }
      }
    }
    if (a.st.textAutospace && b.st.textAutospace && !a.isSpace && !b.isSpace) {
      // 約物・前置省略記号 (＃ ＄)・後置省略記号 (％)・ハイフン類 (～) でない全角形 (全角の英数字・＋ ＝ などの記号。
      // U+FF01〜FF5E) も和字として扱う (JLREQ の cl-22 漢字等。「FrameMaker ＋ SGML」は四分アキ、「3.4％」「1～10」はベタ)。
      // 全角の空白 (U+3000) は、XSL-FO (アンテナハウスの axf:text-autospace。「Q1　情報…」・「　t」は四分アキ) だけ和字として扱う。
      // CSS の text-autospace では扱わない (CSS Text 4 §8.4.1。見本の PDF: CSS-Print 第 4 版の目次「第 1 章　Web」は、空白と W の間を空けない)
      const wa = (ch: string) => isAutospaceIdeograph(ch, !!a.st.textAutospaceIdeographicSpace);
      let pair: boolean;
      if (a.st.textAutospaceUnicode) {
        // CSS の text-autospace (HTML の既定): 相手は CSS Text 4 §8.4.1 の non-ideographic letters・numerals (一般カテゴリ L・M・Nd の字。
        // jis.ts の autospaceNonIdeographic)。字の種類は、字の単位 (書記素クラスタ) の基底の字で決める: 字ごとに分けたクラスタの 2 つ目以降
        // (clusterCont) は前の字と同じ単位なので、その前は空けず、後ろは基底の字で決める
        let ai = k;
        while (ai > 0 && atoms[ai].clusterCont && atoms[ai - 1].kind === 'glyph') ai--;
        const base = atoms[ai];
        // 縦書きで正立にする字 (text-orientation: upright など) は、相手に数えない (§8.4.1)。縦中横は glyph の atom でないので、ここに来ない
        // text-autospace の ideograph-alpha・ideograph-numeric (§8.4): 片方だけなら、その種類の字だけを相手にする。種類は字の側 (和字でない側) の書式で見る
        const other = (x: Atom, ch: string) => {
          if (x.g?.vertical?.mode === 'upright') return false;
          const kind = autospaceNonIdeographic(ch);
          const want = x.st.textAutospaceKinds ?? 'all';
          return kind !== undefined && (want === 'all' || want === kind);
        };
        pair = !b.clusterCont && ((wa(base.last) && other(b, b.first)) || (other(base, base.last) && wa(b.first)));
      } else {
        // XSL-FO (axf:text-autospace) と HTML の互換の指定: ラテン文字・数字 (0〜9) だけ。欧文の書体で組む語 (ギリシャ文字・キリル文字が
        // 2 字以上続く語) の字も、欧文の字と同じに空ける (単独の 1 字は空けない)
        // text-autospace の値で相手の種類を限るとき (§8.4) は、数字 0〜9 と、それ以外の字 (欧文の字) に分ける
        const latin = (x: Atom, ch: string) => {
          if (!isLatinAlnum(ch) && !x.latinWord) return false;
          const want = x.st.textAutospaceKinds ?? 'all';
          return want === 'all' || (want === 'numeric') === /^[0-9]$/.test(ch);
        };
        pair = (wa(a.last) && latin(b, b.first)) || (latin(a, a.last) && wa(b.first));
      }
      if (pair) {
        const s = Math.min(fa, fb) * (a.st.textAutospaceWidth ?? 0.25);
        a.advance += s;
        a.trail = (a.trail ?? 0) + s;
        // 右から左の字との境目は、双方向の深さが決まってから、見た目の境目に置き直す (placeAutospaceBidi)
        if (a.st.textAutospaceUnicode) a.autospaceAfter = s;
      }
    }
  }
  // 終わりまで続いた並びの詰めは、最後の字で返す
  if (kanaRun) {
    const last = atoms[atoms.length - 1];
    if (last?.kind === 'glyph') last.advance -= kanaRun;
  }
  autospaceReplaceAndPunct(atoms);
}

/** フランス語の約物の前後の細い空き (U+202F の幅の目安。字の大きさに対する比) と、: の前の語間の空き (U+00A0 の幅の目安) */
const FR_THIN = 0.2;
const FR_WORD = 0.25;
/** 空白の字 (一般カテゴリ Z) */
const SPACE_Z = /\p{Z}/u;
/** 前の空きを並びの前に 1 つだけ入れる約物 (; ! ? :。続けて書いたときの 2 つ目からの前には入れない) */
const FR_RUN = new Set([';', '!', '?', ':']);
/** フランス語の約物の前の空き (CSS Text 4 §8.4 の punctuation): ; ! ? は細い空き、: は語間の空き、» は細い空き */
const frBefore = (ch: string): number | undefined => (ch === ';' || ch === '!' || ch === '?' || ch === '»' ? FR_THIN : ch === ':' ? FR_WORD : undefined);

/**
 * フランス語の約物の : の前に空きを入れる所か: 前の字が文字 (一般カテゴリ L) か、閉じ括弧・終わりの引用符 (Pe・Pf) で、後ろの字が数字・/ でない所。
 * 時刻 (12:30)・URL (http://a.fr)・数字の比 (3:2) のコロンは、約物でなく区切りの記号なので空けない
 * (CSS Text 4 §8.4 は、どこに空けるかを内容の言語の組版の決まりに任せる。フランス語の決まりでは、語の後ろの句読点の : の前に空ける)
 */
const colonAfterWord = (prev: string, next: string | undefined): boolean => /[\p{L}\p{Pe}\p{Pf}]/u.test(prev) && !(next !== undefined && /[\p{Nd}/]/u.test(next));
/** atoms[k] の次の字 (次の atom の最初の字。字の atom でなければ undefined) */
function nextChar(atoms: readonly Atom[], k: number): string | undefined {
  const n = atoms[k + 1];
  return n && n.kind === 'glyph' ? n.first : undefined;
}

/**
 * text-autospace の punctuation (フランス語の約物の前後の空き) と replace (CSS Text 4 §8.4):
 *  - punctuation: 内容の言語がフランス語の所 (TextStyle.textAutospacePunct) で、; ! ? » の前・« の後ろに細い空き (U+202F の幅)、: の前に語間の空き
 *    (U+00A0 の幅) を入れる (insert: 間に空白の字があれば入れない)。その空きは改行しない空白なので、そこでは行を分けない (glue)。
 *    空きの大きさは、仕様がフランス語の組版の決まりに任せているので、目安の比 (FR_THIN・FR_WORD) にする
 *  - replace (TextStyle.textAutospaceReplace): 空きを入れる所にある U+0020 (空白 1 つ) を取り除いて、その空きにする。和欧間のアキ
 *    (和字と欧文の字・数字の間の U+0020) は、和欧間のアキの大きさに、フランス語の約物の前後の U+0020 は、その空きにして、行を分けない
 */
function autospaceReplaceAndPunct(atoms: Atom[]) {
  const plain = (x: Atom | undefined) => !!x && x.kind === 'glyph' && !x.isSpace;
  const single = (x: Atom | undefined) => !!x && x.kind === 'glyph' && x.isSpace && x.first === ' ' && x.last === ' ' && !x.cluster;
  for (let k = 0; k + 1 < atoms.length; k++) {
    const a = atoms[k];
    const b = atoms[k + 1];
    if (a.kind !== 'glyph' || b.kind !== 'glyph') continue;
    // フランス語の約物の前後
    if (plain(a) && plain(b)) {
      // insert: 間に空白の字 (一般カテゴリ Z。フランス語の文に書いた U+00A0・U+202F など) があれば入れない (CSS Text 4 §8.4)
      if (SPACE_Z.test(a.last) || SPACE_Z.test(b.first)) continue;
      // 続く約物 (!!・?! など) の間には入れない (空きは約物の並びの前に 1 つ)
      const before = b.st.textAutospacePunct && !FR_RUN.has(a.last) && !(b.first === ':' && !colonAfterWord(a.last, nextChar(atoms, k + 1))) ? frBefore(b.first) : undefined;
      const after = a.st.textAutospacePunct && a.last === '«' ? FR_THIN : undefined;
      const r = before ?? after;
      if (r !== undefined && !(before !== undefined && a.last === '«')) {
        const s = (before !== undefined ? b : a).st.fontSize * r;
        a.advance += s;
        a.trail = (a.trail ?? 0) + s;
        b.glue = true;
      }
      continue;
    }
    // replace: 和字・欧文の字の間、フランス語の約物の前後の U+0020 1 つ
    const c = atoms[k + 2];
    if (!plain(a) || !single(b) || !plain(c) || !b.st.textAutospaceReplace) continue;
    let w: number | undefined;
    let keep = false;
    const before = c!.st.textAutospacePunct ? frBefore(c!.first) : undefined;
    if (before !== undefined) w = c!.st.fontSize * before;
    else if (a.st.textAutospacePunct && a.last === '«') w = a.st.fontSize * FR_THIN;
    else if (a.st.textAutospace && c!.st.textAutospace && a.st.textAutospaceUnicode) {
      const ideo = (ch: string) => isAutospaceIdeograph(ch, false);
      const other = (x: Atom, ch: string) => {
        const kind = autospaceNonIdeographic(ch);
        const want = x.st.textAutospaceKinds ?? 'all';
        return kind !== undefined && (want === 'all' || want === kind);
      };
      if ((ideo(a.last) && other(c!, c!.first)) || (other(a, a.last) && ideo(c!.first))) {
        w = Math.min(a.st.fontSize, c!.st.fontSize) * (a.st.textAutospaceWidth ?? 0.25);
        // 和欧間のアキは、和字の前後と同じに行を分けてよい (空白を取り除いても、和字の前後の改行の機会は残る)
        keep = true;
      }
    }
    if (w === undefined) continue;
    b.advance = w;
    if (!keep) {
      b.glue = true;
      c!.glue = true;
    }
  }
}

/**
 * 2 つの atom の間を、和文の字間の調整で扱ってよいか: どちらも割注の外か、どちらも同じ割注の中身の字。割注の括弧の前後と、割注の中身と外の間は
 * 扱わない (括弧は prepareWarichu が詰め、括弧と前後の字の間はベタ。JLREQ §3.4.2)
 */
function sameWarichuText(a: Atom, b: Atom | undefined): boolean {
  if (!b) return true;
  if (!a.wari && !b.wari) return true;
  return !!a.wari && !!b.wari && a.wari.g === b.wari.g && a.wari.part === 'text' && b.wari.part === 'text';
}

/** 句読点 (、。，．) とコロン類 (：；): 字形の墨の位置で、終わり括弧類の仲間か中点類の仲間かが変わる字 (CSS Text 4 §8.5.3 の fullwidth dot punctuation・fullwidth colon punctuation) */
const DOT_PUNCT = new Set([...'、。，．']);
const COLON_PUNCT = new Set([...'：；']);
/** 墨が字の枠の前半に収まっているとみなす余裕・中央にあるとみなす前後の空き (字の枠に対する比) */
const INK_HALF_TOLERANCE = 0.05;
const INK_MIDDLE_MARGIN = 0.2;
/** 書体ごとの、字 (と縦書きの字形の選び方) の墨の範囲 (字の進む方向。字の枠に対する比。null は分からない) */
const inkSpanMemo = new WeakMap<object, Map<string, [number, number] | null>>();

/**
 * 字形の墨 (輪郭の外接枠) が、字の枠 (全角) の中で字の進む方向のどこにあるか: [始まり, 終わり] (0 が枠の前の端、1 が後ろの端)。
 * 横書きと、縦書きで横倒しにする字は、字形の左右。縦書きで正立にする字は、縦書き用の字形 (書体の vert・Unicode の縦書き用字形) の上下
 * (枠の上端は、基線から baselineRatio だけ上)。書体の字形が引けない字・位置をずらして代える字 (verticalTreatment の dx・dy) は undefined
 */
function inkSpan(g: GlyphMetrics): [number, number] | undefined {
  const font = g.font;
  const v = g.vertical;
  if (!font?.fk || (v && (v.dx !== 0 || v.dy !== 0))) return undefined;
  const upright = !!v && v.mode === 'upright';
  const key = `${upright ? (v!.features?.length ? 'v:' : 'u:') + v!.glyph : 'h:' + g.ch}`;
  let memo = inkSpanMemo.get(font);
  if (!memo) inkSpanMemo.set(font, (memo = new Map()));
  let hit = memo.get(key);
  if (hit === undefined) {
    hit = null;
    try {
      const run = font.fk.layout(upright ? v!.glyph : g.ch, { kern: false, liga: false, clig: false, ...(upright && v!.features?.length ? featureMap(v!.features) : {}) } as never);
      const gl = run.glyphs.length === 1 ? run.glyphs[0] : undefined;
      const b = gl && gl.id !== 0 ? gl.bbox : undefined;
      const upm = font.unitsPerEm;
      if (b && Number.isFinite(b.minX) && b.maxX > b.minX && b.maxY > b.minY) {
        if (!upright) {
          // 全角の送りの字形だけ (プロポーショナルの字形は、詰める・空けるの対象でない。CSS Text 4 §8.5.1)
          if (Math.abs(gl!.advanceWidth - upm) <= upm * 0.01) hit = [b.minX / upm, b.maxX / upm];
        } else {
          const top = font.baselineRatio * upm;
          hit = [(top - b.maxY) / upm, (top - b.minY) / upm];
        }
      }
    } catch {
      hit = null;
    }
    memo.set(key, hit);
  }
  return hit ?? undefined;
}

/**
 * 約物の詰めの字の種類: 始め括弧類 (前に二分のアキ)・終わり括弧類と句読点 (後ろに二分のアキ)・中点類 (前後に四分のアキ)・どれでもない。
 * 句読点 (、。，．) とコロン類 (：；) は、字形の墨が字の枠のどこにあるかで決める (CSS Text 4 §8.5.3: 中央にあれば中点類、
 * 片側に寄っていて残りの半分が空いていれば終わり括弧類として詰める。UA は書体の情報で決めてよい)。
 *  - 句読点: 日本語・簡体字の書体は枠の前半 (横書きは左下、縦書きは右上) にあり、終わり括弧類と同じに詰める。繁体字の書体は枠の中央にあり、
 *    後ろの二分を詰めると次の字と重なるので、中点類として扱う (clreq §5.1・§6.3.2.1: 台湾・香港の句読点は字の枠の中央)
 *  - コロン類: 日本語・繁体字の書体は枠の中央 (中点類)。簡体字の書体は枠の前半にあり、終わり括弧類として扱う
 *  - 墨が枠の前半にも中央にも収まらない字形 (簡体字の書体の縦書きのコロンなど。clreq §6.3.2.1 の「固定」の約物) は、詰めない (字形が欠ける・重なる
 *    詰めはしなくてよい。CSS Text 4 §8.5.1)
 * 字形の分からない字 (書体を引いていない atom・全角でない字形) は、字で決まる既定 (日本語の約物の種類。jis.ts) のまま
 */
type PunctKind = 'open' | 'close' | 'middle' | 'none';
function punctKind(a: Atom, ch: string): PunctKind {
  if (a.koDot) return 'middle';
  if (isOpeningPunct(ch)) return 'open';
  const dflt: PunctKind = isClosingPunct(ch) ? 'close' : isMiddlePunct(ch) ? 'middle' : 'none';
  const dot = DOT_PUNCT.has(ch);
  if ((!dot && !COLON_PUNCT.has(ch)) || a.kind !== 'glyph' || !a.g || a.g.ch !== ch) return dflt;
  const span = inkSpan(a.g);
  if (!span) return dflt;
  const [s, e] = span;
  if (e <= 0.5 + INK_HALF_TOLERANCE) return 'close';
  if (s >= INK_MIDDLE_MARGIN && e <= 1 - INK_MIDDLE_MARGIN) return 'middle';
  return 'none';
}
/** 終わり括弧類・句読点として詰める字か (後ろの二分のアキ) */
const closingAt = (a: Atom, ch: string) => punctKind(a, ch) === 'close';
/** 中点類として詰める字か (前後の四分のアキ) */
const middleAt = (a: Atom, ch: string) => punctKind(a, ch) === 'middle';

/** 約物でない字 (空白・枠の端は除く) */
function isPlainChar(a: Atom, ch: string): boolean {
  if (a.kind !== 'glyph' || a.isSpace || a.frameOpen || a.frameClose) return false;
  return !!ch && !a.koDot && !isClosingPunct(ch) && !isOpeningPunct(ch) && !isMiddlePunct(ch);
}

/**
 * 韓国語の中点 (가운뎃점 U+00B7): KLREQ (W3C の Requirements for Hangul Text Layout and Typography) は、中点類 (cl-07) の前後に四分のアキを置く。
 * lang が ko の文の U+00B7 を、和文の中点類 (・。JLREQ の cl-05) と同じに、字面を中央に置いた全角の字幅にし、前後の四分のアキを
 * 行頭・行末・括弧の隣で詰める。KLREQ の cl-07 の半角の : ; は、韓国語でも後ろに空白を置いて欧文と同じに使うことが多いので変えない
 * (全角の ： ； は、字形の墨の位置で中点類になる: punctKind)。横書きの字だけ (縦書きの字形の向きは書体による)
 */
function widenKoreanMiddleDot(a: Atom) {
  if (a.koDot || a.kind !== 'glyph' || a.first !== '\u00b7' || a.last !== '\u00b7' || a.cluster || a.g?.vertical || !/^ko(-|$)/i.test(a.st.language ?? '')) return;
  const fs = a.st.fontSize;
  const ls = (a.lsLead ?? 0) + (a.lsTrail ?? 0);
  const w = a.advance - ls;
  if (w >= fs * 0.9) return;
  a.dx = (a.dx ?? 0) + (fs - w) / 2;
  a.advance = fs + ls;
  a.koDot = true;
}

/** ルビが掛けられる字 (仮名と約物。漢字・欧文には掛けない) */
const HANGUL = /^\p{Script=Hangul}$/u;
/**
 * ハングルとハングルの間の空白 (U+0020) の送りを、書体が文脈で決める幅にする (Measurer.contextSpaceDelta)。
 * ハングルの書体は、ハングルの語の間の空白を広い字形に置き換える (OpenType の calt)。空白は描かないので、送りだけを合わせる。
 * 字の単位 (書記素クラスタ) の atom は、基底の字 (first・last) で引く
 */
export function adjustHangulWordSpaces(atoms: Atom[], delta: (prev: string, next: string, st: ResolvedStyle) => number) {
  for (let k = 1; k + 1 < atoms.length; k++) {
    const a = atoms[k];
    if (a.kind !== 'glyph' || !a.isSpace || a.first !== ' ' || a.cluster) continue;
    const p = atoms[k - 1];
    const n = atoms[k + 1];
    if (p.kind !== 'glyph' || n.kind !== 'glyph' || !HANGUL.test(p.last) || !HANGUL.test(n.first)) continue;
    if (p.st.fontFamily !== a.st.fontFamily || n.st.fontFamily !== a.st.fontFamily || p.st.fontWeight !== a.st.fontWeight || n.st.fontWeight !== a.st.fontWeight || p.st.fontSize !== a.st.fontSize || n.st.fontSize !== a.st.fontSize) continue;
    a.advance += delta(p.last, n.first, a.st) * a.st.fontSize;
  }
}

function overhangable(a: Atom | undefined, ch: string | undefined): boolean {
  if (!a || a.kind !== 'glyph' || a.isSpace || a.frameOpen || a.frameClose || !ch) return false;
  return /[\u3041-\u309F\u30A1-\u30FA\u30FD-\u30FF]/u.test(ch) || isClosingPunct(ch) || isOpeningPunct(ch) || isMiddlePunct(ch);
}


function rubyOverhang(a: Atom, prev: Atom | undefined, next: Atom | undefined) {
  const r = a.r!;
  // 下側のルビ (ruby-position: under・2 段目) も、親文字より長ければ掛ける
  const excess = Math.max(r.rubyAdvance, r.underAdvance ?? 0) - r.baseAdvance;
  if (excess <= EPS) return;
  const lim = Math.min(excess / 2, r.rubySize);
  const ovL = overhangable(prev, prev?.last) ? Math.min(lim, prev!.advance / 2) : 0;
  const ovR = overhangable(next, next?.first) ? Math.min(lim, next!.advance / 2) : 0;
  if (ovL + ovR <= EPS) return;
  a.ovL = ovL;
  a.ovR = ovR;
  a.advance -= ovL + ovR;
}

/**
 * 熟語ルビの組の並び g (同じ熟語の親文字ごとの組。JLREQ §3.3.7) を、JLREQ 付録 F の「熟語ルビの配置方法の原則その 2」で置く
 * (縦組の肩付きの説明を、行の進む向きに読み替える)。
 *  - どのルビも親文字に収まれば、親文字ごと (モノルビと同じ。ルビは親文字の中央)。
 *  - 親文字より長いルビは、まず同じ熟語のほかの親文字に、ルビ文字の大きさで全角まで掛ける。後ろの親文字に掛けることを優先し、
 *    掛けられなければ前の親文字に掛ける (ルビどうしは重ねない)。
 *  - それで収まらなければ、熟語の前・後ろの字に掛ける (後ろを優先)。掛けてよい字と量は、モノルビのはみ出しと同じ (ruby-overhang の指定のとき。
 *    仮名・約物に、ルビ文字の全角かその字の半分まで。rubyOverhang)。
 *  - それでも収まらなければ、ルビが 2 字を超える親文字 (ルビが親文字より長い親文字) の前後を空ける。空きの合計は、収まるのに要るだけ
 *    とし、その親文字のルビの長さに応じて配り、親文字の前と後ろに半分ずつ空ける。
 * 結果は、組ごとのルビの箱 (r の写しの advance)、前後の字に掛けた長さ (ovL・ovR)、ルビの字を置き始める位置 (rubyAt)、
 * 親文字の前後の空き (advance に足し、親文字は中央に置く)
 */
function placeJukugo(g: Atom[], prev: Atom | undefined, next: Atom | undefined): void {
  const n = g.length;
  const w = g.map((a) => a.r!.baseAdvance);
  const rr = g.map((a) => a.r!.rubyAdvance);
  if (rr.every((r, i) => r <= w[i] + EPS)) return;
  const E = g.map((a) => a.r!.rubySize);
  const ovOK = !!g[0].st.rubyOverhang;
  const ob = ovOK && overhangable(prev, prev?.last) ? Math.min(E[0], prev!.advance / 2) : 0;
  const oa = ovOK && overhangable(next, next?.first) ? Math.min(E[n - 1], next!.advance / 2) : 0;
  const long = rr.map((r, i) => r > w[i] + EPS);
  const longSum = rr.reduce((a, r, i) => a + (long[i] ? r : 0), 0);
  /** 親文字の前後の空きの合計 S で置く。置けなければ undefined */
  const place = (S: number): { B: number[]; W: number[]; x: number[] } | undefined => {
    const W = w.map((x, i) => x + (long[i] ? (S * rr[i]) / longSum : 0));
    const B: number[] = [];
    let b = 0;
    for (const x of W) {
      B.push(b);
      b += x;
    }
    const lower = B.map((v, i) => v - (i > 0 ? E[i] : ob));
    const upper = B.map((v, i) => v + W[i] + (i < n - 1 ? E[i] : oa));
    // 置きたい位置: 収まるルビは親文字の中央、はみ出すルビは親文字の始まり (はみ出しは後ろの親文字へ)
    const x = rr.map((r, i) => (r <= W[i] + EPS ? B[i] + (W[i] - r) / 2 : B[i]));
    for (let i = 0; i < n; i++) x[i] = Math.max(x[i], lower[i], i > 0 ? x[i - 1] + rr[i - 1] : -Infinity);
    for (let i = n - 1; i >= 0; i--) x[i] = Math.min(x[i], upper[i] - rr[i], i < n - 1 ? x[i + 1] - rr[i] : Infinity);
    for (let i = 0; i < n; i++) if (x[i] < lower[i] - EPS || (i > 0 && x[i] < x[i - 1] + rr[i - 1] - EPS)) return undefined;
    return { B, W, x };
  };
  let res = place(0);
  if (!res) {
    // 空きの合計を、置けるいちばん小さい値に (2 分探し。はみ出しの合計だけ空ければ、どのルビも自分の親文字に収まる)
    let lo = 0;
    let hi = rr.reduce((a, r, i) => a + Math.max(0, r - w[i]), 0) + EPS;
    for (let it = 0; it < 40; it++) {
      const mid = (lo + hi) / 2;
      if (place(mid)) hi = mid;
      else lo = mid;
    }
    res = place(hi);
  }
  if (!res) return;
  const { B, W, x } = res;
  g.forEach((a, i) => {
    const x0 = Math.min(B[i], x[i]);
    const end = Math.max(B[i] + W[i], x[i] + rr[i]);
    a.r = { ...a.r!, advance: end - x0 };
    const ovL = B[i] - x0;
    const ovR = end - (B[i] + W[i]);
    if (ovL > EPS) a.ovL = ovL;
    else delete a.ovL;
    if (ovR > EPS) a.ovR = ovR;
    else delete a.ovR;
    a.advance = W[i];
    a.rubyAt = x[i] - x0;
    // 空けた親文字は、空きの中央に置く
    if (W[i] > w[i] + EPS) a.rubyAligns = [a.rubyAligns?.[0], a.rubyAligns?.[1], 'center'];
  });
}

/** 行頭の全角の始め括弧類の前の二分アキを詰める量 (punctuationTrimStart。全角の字面のときだけ) */
function startTrimOf(a: Atom | undefined): number {
  if (!a || a.kind !== 'glyph' || a.wari) return 0;
  // hanging-punctuation: first (CSS Text 3 §8.2.1): 要素の 1 行目の行頭の始め括弧類・引用符 (Ps・Pi・Pf と ' ")・全角空白は、
  // 字全体を行の外へぶら下げる (字下げがあれば、その中に置く)
  if (a.paraStart && a.st.hangFirst && /^[\p{Ps}\p{Pi}\p{Pf}'"\u3000]$/u.test(a.first)) return a.advance;
  if (!isOpeningPunct(a.first)) return 0;
  // axf:punctuation-trim="start-except-first": 段落の 1 行目と、強制改行の直後の行の先頭は詰めない
  if (a.st.punctuationTrimStartExceptFirst && (a.paraStart || a.afterBreak)) return 0;
  // axf:punctuation-trim="start" などの指定か、段落の 1 行目の先頭 (互換モードの既定。段落の途中で折り返した行の先頭は詰めない)
  if (!a.st.punctuationTrimStart && !(a.paraStart && a.st.punctuationTrimParagraphStart)) return 0;
  const fs = a.st.fontSize;
  return a.advance > fs * 0.9 ? fs / 2 : 0;
}

/** 行末の全角の終わり括弧類・句読点の後ろのアキを捨てる量 (punctuationTrimEnd。字面の外に残っているアキの分、最大で二分) */
function endTrimOf(a: Atom | undefined): number {
  if (!a || a.kind !== 'glyph' || a.wari || !a.st.punctuationTrimEnd || !closingAt(a, a.last)) return 0;
  // axf:punctuation-trim="end-except-fullstop": 句点 (。．) は除く
  if (a.st.punctuationTrimEndExceptFullstop && isFullStop(a.last)) return 0;
  const fs = a.st.fontSize;
  return a.advance > fs / 2 + EPS ? Math.min(fs / 2, a.advance - fs / 2) : 0;
}

/** 負の幅の箱 (行内の箱の負の margin の空き) の位置 (昇順) と、その位置から後ろの負の幅の合計 (絶対値)。並びごとに 1 度だけ数える */
const negativeBoxes = new WeakMap<Atom[], { n: number; idx: number[]; rest: number[] }>();
function negativeAhead(atoms: Atom[], k: number): number {
  let c = negativeBoxes.get(atoms);
  if (!c || c.n !== atoms.length) {
    const idx: number[] = [];
    atoms.forEach((a, i) => {
      if (a.kind === 'box' && a.advance < 0) idx.push(i);
    });
    const rest = idx.map(() => 0);
    for (let i = idx.length - 1, sum = 0; i >= 0; i--) rest[i] = sum -= atoms[idx[i]].advance;
    c = { n: atoms.length, idx, rest };
    negativeBoxes.set(atoms, c);
  }
  for (let i = 0; i < c.idx.length; i++) if (c.idx[i] >= k) return c.rest[i];
  return 0;
}

/**
 * atoms[k] が行からあふれるとき、その先の負の幅の箱 (行内の箱の負の margin) まで数えれば行に収まる、いちばん手前の分割点を返す
 * (無ければ undefined)。行内の箱の左右の margin は、負の値も、行の箱の幅の計算に入る (CSS 2.1 §8.3: margin は負にできる。
 * §9.4.2: 行の箱に入る行内の箱の幅の合計が、行の箱の幅より大きいときに箱を分ける。§10.3.1: 行内の箱の左右の margin の計算値は
 * 指定の値)。字を順に足してあふれた所で行を分けるだけでは、後ろの負の margin で戻る分を数え落とす。
 * x は atoms[start..k) の長さ。先に負の幅の箱が無い行 (ふつうの行) では、何もしない
 */
function fitWithNegativeMargin(atoms: Atom[], k: number, x: number, avail: number): number | undefined {
  let neg = negativeAhead(atoms, k);
  if (neg <= 0) return undefined;
  const n = atoms.length;
  let x2 = x;
  for (let e = k; e < n; e++) {
    const a = atoms[e];
    if (a.kind === 'break' || a.kind === 'leader') return undefined;
    x2 += a.advance;
    if (a.kind === 'box' && a.advance < 0) neg += a.advance;
    // 行末で捨てるアキ (和欧間・letter-spacing・行末の約物の後ろ) を除いた長さ
    const tail = (a.trail ?? 0) + (a.lsTrail ?? 0) + endTrimOf(a) - (a.ovR ?? 0);
    if (x2 - tail <= avail + FIT_EPS) {
      const end = e + 1;
      if (end >= n || atoms[end].kind === 'break' || (atoms[end].isSpace && !atoms[end].glue) || canBreakAtoms(a, atoms[end])) return end;
    }
    // 残りの負の幅をすべて引いても収まらなければ、やめる
    else if (x2 - tail - neg > avail + FIT_EPS) return undefined;
  }
  return undefined;
}

export function breakOne(atoms: Atom[], start: number, L: number, indent: number, hangingDefault: boolean, hb?: HyphenBreak): { line: RawLine; next: number } {
  let r = breakOneAt(atoms, start, L, indent, hangingDefault, hb);
  if (atoms[start]?.st.lineBreakWp) r = frameBreakWp(atoms, start, L, indent, hangingDefault, hb, r);
  markBreakSpace(atoms, start, r);
  return r;
}

/**
 * WeasyPrint の組み方 (TextStyle.lineBreakWp): 行内の箱の中の改行の位置は、その行で始まった箱の始端の余白・罫線・margin を数えずに選び、
 * 選んだ位置で始端を数えるとあふれれば、箱の中では改行せず、箱の前の改行の機会で改行する
 * (WeasyPrint 70.0 の layout/inline.py の split_inline_box: 子は始端を除いた位置で組んでから始端の分だけずらし、親の側であふれを見つけると、
 * 前の子の改行の機会 (_break_waiting_children) に戻る)。始端を除けば箱が丸ごと入るときも同じ (箱は分けずに組まれ、親の側であふれる):
 * 行の途中で始まった箱なら、箱の前で改行し、行の頭で始まった箱なら、前に戻る機会が無いので、箱を丸ごと置いてあふれさせる。
 * 仕様の組み方 (CSS Text 3 §5) では、始端を数えて収まる、箱の中の手前の機会で改行する
 */
function frameBreakWp(atoms: Atom[], start: number, L: number, indent: number, hangingDefault: boolean, hb: HyphenBreak | undefined, r: { line: RawLine; next: number }): { line: RawLine; next: number } {
  if (r.line.last || r.next >= atoms.length) return r;
  let e = r.next - 1;
  while (e > start && atoms[e].isSpace) e--;
  const frames = atoms[e]?.frames;
  if (!frames?.length) return r;
  /** 改行の位置 b で、まだ閉じていない (b より手前で閉じない) 枠か */
  const openAt = (f: InlineFrame, b: number) => {
    for (let j = start; j < b; j++) if (atoms[j].frameClose === f) return false;
    return true;
  };
  // この行で始まり (行の頭も含む)、改行の位置で開いている、始端の空きのある枠 (外側から)
  let outer = -1;
  let edges = 0;
  for (const f of frames) {
    let o = -1;
    for (let j = e; j >= start; j--) if (atoms[j].frameOpen === f) { o = j; break; }
    if (o < start || !(atoms[o].advance > 0) || !openAt(f, r.next)) continue;
    if (outer < 0) outer = o;
    edges += atoms[o].advance;
    // 終端の空き: WeasyPrint は、箱の最後の子を終端の分を引いた幅で組み直すが、最後の子の中で改行できなければ、そのまま置く
    // (split_inline_box の end_spacing)。始端と同じく、箱の中の改行の位置を選ぶときには数えない
    for (let j = o + 1; j < atoms.length; j++)
      if (atoms[j].frameClose === f) {
        edges += atoms[j].advance;
        break;
      }
  }
  if (outer < 0) return r;
  const wide = breakOneAt(atoms, start, L + edges, indent, hangingDefault, hb);
  if (!wide.line.last && wide.next <= r.next) return r;
  const f0 = atoms[outer].frameOpen!;
  // 始端・終端を数えなければ段落の残りが全部入る: 行の頭の箱は丸ごと置き (あふれる)、行の途中の箱は箱の前で改行する
  if (wide.line.last) return outer <= start ? wide : backOffBefore(atoms, start, outer, indent, r);
  // 行の頭で始まった箱: 前に戻る機会が無い。箱の中で改行するなら、始端を数えない位置で。箱が丸ごと入るなら、箱の終わりまで置く (あふれる)
  if (outer <= start) {
    if (openAt(f0, wide.next)) return wide;
    let c = start;
    while (c < atoms.length && atoms[c].frameClose !== f0) c++;
    if (c >= atoms.length - 1) return wide;
    let n = c + 1;
    // 箱の後ろが改行の機会でなければ、始端を数えない位置 (wide) のまま
    if (!(atoms[n].isSpace && !atoms[n].glue) && !canBreakAtoms(atoms[c], atoms[n])) return wide;
    while (n < atoms.length && atoms[n].kind === 'glyph' && atoms[n].isSpace && !atoms[n].glue) n++;
    return n >= atoms.length ? wide : { line: makeLine(atoms.slice(start, c + 1), false, indent), next: n };
  }
  return backOffBefore(atoms, start, outer, indent, r);
}

/** frameBreakWp: 箱 (outer の位置で始まる) の前の、改行してよい空白まで戻って改行する。戻れなければ r のまま */
function backOffBefore(atoms: Atom[], start: number, outer: number, indent: number, r: { line: RawLine; next: number }): { line: RawLine; next: number } {
  for (let q = outer; q > start; q--) {
    const a = atoms[q - 1];
    if (a.kind === 'glyph' && a.isSpace && !a.glue && !a.st.noWrap) {
      let s0 = q - 1;
      while (s0 > start && atoms[s0 - 1].kind === 'glyph' && atoms[s0 - 1].isSpace) s0--;
      if (s0 <= start) return r;
      return { line: makeLine(atoms.slice(start, s0), false, indent), next: q };
    }
  }
  return r;
}

/**
 * 切り出した行 r が、空白の所で分けた行なら (次の行の始まりの直前の atom が、行末で捨てる空白なら)、その空白の字を RawLine.breakSpace に書く。
 * 行末に残す空白 (keepLineEndSpace) は行の中にあるので付けない。段落の終わり・強制改行の行 (last) と、分綴した行にも付けない
 */
function markBreakSpace(atoms: Atom[], start: number, r: { line: RawLine; next: number }) {
  if (r.line.last || r.line.hyphenated || r.next >= atoms.length) return;
  let p = r.next - 1;
  while (p > start && atoms[p].staticMark) p--;
  const a = atoms[p];
  if (p > start && a?.kind === 'glyph' && a.isSpace && !a.st.keepLineEndSpace) r.line.breakSpace = a.first;
}

/**
 * hanging-punctuation: last (CSS Text 3 §8.2.1) でぶら下げる、段落の最後の字の位置。最後の字 (後ろの捨てる空白は除く) が、終わり括弧・引用符
 * (一般区分 Pe・Pf・Pi と ' ") で、その字の書式が last を指定していれば、その位置。start より後ろでなければ (行にほかの字が無ければ) undefined
 */
function lastHangIndex(atoms: Atom[], start: number): number | undefined {
  let p = atoms.length - 1;
  while (p > start && atoms[p].kind === 'glyph' && atoms[p].isSpace && atoms[p].st.collapseSpaces !== false) p--;
  const a = atoms[p];
  if (p <= start || !a || a.kind !== 'glyph' || a.wari || !a.st.hangLast) return undefined;
  return /^[\p{Pe}\p{Pf}\p{Pi}'"]$/u.test(a.last) && a.first === a.last ? p : undefined;
}

function breakOneAt(atoms: Atom[], start: number, L: number, indent: number, hangingDefault: boolean, hb?: HyphenBreak): { line: RawLine; next: number } {
  const n = atoms.length;
  const avail = Math.max(L - indent, 0);
  // 段落の最初の行の始めの、suppress-at-line-break="suppress" の字 (XSL 1.1 §7.17.3: 行の領域の最初の字なら捨てる)。折り返した後の行の始めの字は、
  // 前の行を切ったところ (下) で飛ばしている
  if (start === 0) while (start < n - 1 && atoms[start].st.suppressAtBreak === 'suppress') start++;
  // 折り返した行 (強制改行の後でない行) の先頭に来た、捨てる空き (dropAtWrap。アンテナハウス互換) は、行に入れない
  if (start > 0 && atoms[start]?.dropAtWrap && atoms[start - 1].kind !== 'break') while (start < n - 1 && atoms[start].dropAtWrap) start++;
  // 強制改行の直後の行の先頭の字に印を付ける (afterForcedBreak が飛ばす空白の手前に、改行がある)
  if (start > 0 && atoms[start]) {
    let p = start - 1;
    while (p >= 0 && atoms[p].kind === 'glyph' && atoms[p].isSpace && atoms[p].st.collapseSpaces) p--;
    if (p >= 0 && atoms[p].kind === 'break') atoms[start].afterBreak = true;
  }
  // 残す空白 (pre・pre-wrap・white-space-collapse="false") で始まる行: その空白 (字下げ) と続く語の間では折り返さない
  // (空白だけの行を作らない。コードの表示の字下げ)
  let lead = start;
  while (lead < n && atoms[lead].kind === 'glyph' && atoms[lead].isSpace && atoms[lead].st.collapseSpaces === false) lead++;
  if (lead >= n || atoms[lead].kind === 'break') lead = start;
  // 行頭のルビは前の字に掛けられないので、はみ出し分を戻して測る。行末になりうるルビも、後ろ側を戻して測る。
  // 行頭の始め括弧類の前のアキを詰めるなら、その分を差し引いて測る
  // 行頭の字の前の letter-spacing (XSL) も捨てる
  let x = (atoms[start]?.ovL ?? 0) - startTrimOf(atoms[start]) - (atoms[start]?.lsLead ?? 0);
  let k = start;
  // 後ろの負の幅の箱 (行内の箱の負の margin) まで数えれば収まると分かった範囲の終わり (この手前の字は、あふれても行に入れる)
  let fitUntil = start;
  // 行の始まりからの位置 (ブロックの内容の端から。タブの送りを決める。行頭・行末で捨てる空きは数えない)
  let tabX = indent;
  let tabAt = start;
  // 折り返さない字があふれたときに、折り返してよい位置が無いと確かめた範囲の終わり (lead より後ろ、ここまでには無い)。
  // 折り返さない長い 1 行 (white-space: nowrap・pre の 100KB の行) では、あふれた字ごとに行頭まで戻って探すと、字数の 2 乗の手間になる。
  // 位置の良し悪しは前後の字だけで決まるので、1 度確かめた範囲は探し直さない (見つかる位置は変わらない)
  let noBreakUntil = lead;
  while (k < n && atoms[k].kind !== 'break') {
    // 残したタブ: この行での送りを決めてから測る (CSS Text 3 §4.1.2)
    if (k >= tabAt) {
      if (atoms[k].tab) atoms[k].advance = tabAdvance(atoms[k].tab!, tabX);
      tabX += atoms[k].advance;
      tabAt = k + 1;
    }
    // XSL-FO の fo:leader は、行に収まるかを最小の長さ (leader-length.minimum) で数える (XSL 1.1 §7.22.4: 行を作るときの長さは
    // minimum〜maximum の間。置くとき (positionLine の fillLeaders) に、行の余りで最適の長さへ伸ばし、溢れれば最小まで縮める)。
    // CSS の leader() は、これまでどおり送り幅で数える
    const ld = atoms[k].kind === 'leader' && !atoms[k].leader?.css ? atoms[k].leader : undefined;
    const w = ld ? Math.min(ld.min, atoms[k].advance) : atoms[k].advance;
    // 和欧間アキ・字の後ろの letter-spacing は行末なら捨てるので、それを除いて収まれば行に入れる
    // 行末の終わり括弧類・句読点の後ろのアキも、行末なら捨てる
    if (k >= fitUntil && x + w - (atoms[k].trail ?? 0) - (atoms[k].lsTrail ?? 0) - endTrimOf(atoms[k]) + (atoms[k].ovR ?? 0) > avail + FIT_EPS && k > start) {
      const fit = fitWithNegativeMargin(atoms, k, x, avail);
      if (fit !== undefined) {
        fitUntil = fit;
        continue;
      }
      if (!atoms[k].st.noWrap) break;
      // 折り返さない (nowrap・pre) 字があふれる: その前の、折り返してよい位置 (white-space が折り返す側の空白・和文の字の間など。
      // 両側が折り返さない字の間は除く) まで戻って改行する (Text 3 §3・§5)。無ければ、折り返さずにはみ出す
      let q = k - 1;
      while (q > noBreakUntil && !(atoms[q].isSpace && !atoms[q].st.noWrap && !atoms[q].glue) && !(!(atoms[q].st.noWrap && atoms[q - 1].st.noWrap) && canBreakAtoms(atoms[q - 1], atoms[q]))) q--;
      if (q > noBreakUntil) {
        let j = q;
        while (j < n && atoms[j].isSpace) j++;
        return { line: makeLine(atoms.slice(start, q), false, indent), next: j };
      }
      noBreakUntil = Math.max(noBreakUntil, k - 1);
    }
    x += w;
    k++;
  }
  if (k >= n) {
    // hanging-punctuation: last (CSS Text 3 §8.2.1): 段落の最後の行の末尾の終わり括弧類・引用符は、行に収まっても、行の外へぶら下げる
    // (行の長さ・揃え・両端揃えに数えない)
    const lastAt = lastHangIndex(atoms, start);
    if (lastAt !== undefined) {
      const line = makeLine(atoms.slice(start, lastAt), true, indent);
      line.hang = atoms[lastAt];
      line.hangLast = true;
      return { line, next: n };
    }
    return { line: makeLine(atoms.slice(start, n), true, indent), next: n };
  }
  if (atoms[k].kind === 'break') {
    const line = makeLine(atoms.slice(start, k), true, indent);
    if (line.items.length === 0) line.metric = atoms[k];
    // 強制改行の後の行頭の、詰める空白 (white-space: normal など) は取り除く (CSS Text 3 §4.1.2。「<br> 文字」の空白)
    return { line, next: afterForcedBreak(atoms, k) };
  }
  // atoms[k] が溢れる。atoms[start..k) は収まっている。
  const cand = atoms[k];
  // スペースは行末にぶら下げて吸収し、続くスペースも読み飛ばす。ただし、空白の後が前で改行しない画像 (互換モードのセルの最小の幅を
  // 測るときの img。Quirks Mode Standard §3.8) なら、空白で改行しない
  const afterSpaces = (() => {
    let j = k;
    while (j < n && atoms[j].isSpace) j++;
    return j;
  })();
  // つなぐ空白 (glue。keep-together の inline の中の語間など) では分けない
  if (cand.isSpace && !cand.glue && !(atoms[afterSpaces]?.noWrapInCellMin && atoms[afterSpaces].lbBefore === false)) return { line: makeLine(atoms.slice(start, k), false, indent), next: afterSpaces };
  // 欧文の語が僅かに溢れるときは、行の中の語間を詰めて語を行に収める (詰める順の最初の段階。JLREQ §3.8.3)
  const pushed = pushBySpaces(atoms, start, k, x, avail);
  if (pushed !== undefined) {
    // 改行の手前まで収めた: 改行で終わる行 (最後の行と同じ揃え) にして、改行を読み飛ばす。pushBySpaces は、この行を最後の行として
    // 詰めてよい量を決めている。改行を次の行へ残すと、行の種類が食い違い、空の行が 1 つ余分にできる
    if (pushed < n && atoms[pushed].kind === 'break') return { line: makeLine(atoms.slice(start, pushed), true, indent), next: afterForcedBreak(atoms, pushed) };
    let j = pushed;
    while (j < n && atoms[j].isSpace) j++;
    return { line: makeLine(atoms.slice(start, pushed), j >= n, indent), next: j };
  }
  // hanging-punctuation: last: 段落の最後の字があふれるとき、それが終わり括弧類・引用符なら、ぶら下げて最後の行に入れる
  if (k > start && x <= avail + FIT_EPS && lastHangIndex(atoms, start) === k) {
    const ln = makeLine(atoms.slice(start, k), true, indent);
    ln.hang = cand;
    ln.hangLast = true;
    return { line: ln, next: n };
  }
  if (
    cand.kind === 'glyph' &&
    !cand.wari &&
    isHangable(cand.first) &&
    cand.st.hanging &&
    hangingDefault &&
    k > start &&
    // 句読点の前で改行できるとき (line-break: anywhere。CSS Text 3 §5.2: 禁則を掛けない) は、ぶら下げずに次の行へ送る。
    // ぶら下げは、行頭に置けない句読点を行に入れる組み方 (JLREQ §3.8.1 の 2 の a・CSS Text 3 §8.2.1 の allow-end: ほかに収まらないときだけ)。
    // 前は、anywhere でも行末の 、。 をぶら下げ、句読点の前で改行しなかった
    !canBreakAtoms(atoms[k - 1], cand) &&
    // 前の字の後ろの letter-spacing まで行に収まるときだけ (字間を空けた行では、約物が版面の外へ大きくはみ出すので、ぶら下げずに追い出す)
    x <= avail + FIT_EPS &&
    (k + 1 >= n || atoms[k + 1].kind === 'break' || canBreakAtoms(cand, atoms[k + 1]))
  ) {
    // ぶら下げ組み: 行末の 、。 を版面外へ出して配置
    const ln = makeLine(atoms.slice(start, k), false, indent);
    ln.hang = cand;
    return { line: ln, next: k + 1 };
  }
  // 追込み (JLREQ §3.8.2: 詰める処理を空ける処理より優先する): 次の分割点までを、詰めてよい箇所 (§3.8.3 の順と限界) を詰めて
  // 行に収められるなら収める。収まらなければ追い出す
  {
    let x2 = x;
    for (let e = k; e < Math.min(n, k + 40); e++) {
      const a = atoms[e];
      if (a.kind === 'break' || a.kind === 'leader') break;
      x2 += a.advance;
      const end = e + 1;
      if (end < n && atoms[end].kind !== 'break' && !(atoms[end].isSpace && !atoms[end].glue) && !canBreakAtoms(a, atoms[end])) continue;
      const items = atoms.slice(start, end);
      // 行末で捨てるアキ (和欧間・letter-spacing・行末の約物の後ろ) を除いた長さ
      const w = x2 - (a.trail ?? 0) - (a.lsTrail ?? 0) - endTrimOf(a) + (a.ovR ?? 0);
      // この行が最後の行 (改行で終わる行も) になるか: 語間を詰めてよいかが、行の揃え (text-align か text-align-last か) で変わる
      let j2 = end;
      const forced = j2 < n && atoms[j2].kind === 'break';
      if (!forced) while (j2 < n && atoms[j2].isSpace) j2++;
      const last = forced || j2 >= n;
      if (w - lineSqueezable(items, last) <= avail + FIT_EPS) {
        if (forced) return { line: makeLine(items, true, indent), next: afterForcedBreak(atoms, j2) };
        return { line: makeLine(items, last, indent), next: j2 };
      }
      // アンテナハウス互換 (HTML+CSS。lineSqueezeBeyondMax): 上限 (squeezeCap) を超えて詰めれば収まり、詰める量が、追い出したときに
      // 行に残る空き以下なら、追い込む (小さいほうの調整を選ぶ。等しければ、詰める処理を優先する: JLREQ §3.8.2)。
      // 見本の PDF (CSS-Print 第 4 版) で、二分を超えて詰めれば収まる行 (見本と行頭のそろう 232 か所) を調べると、見本が追い込んだ
      // 22 か所のうち 17 か所 (17.9 の縦書きの例の「『行人』『こ」は全角。ほかに 0.5〜1 em) がこの条件に当たり、追い出した
      // 210 か所のうち 205 か所が当たらない。アンテナハウスの公開の説明には、この規則の記述が見当たらない (見本から見当を立てた)
      const need = w - avail;
      if (a.st.lineSqueezeBeyondMax && need <= lineSqueezable(items, last, false) + FIT_EPS && need <= pushOutFree(atoms, lead, k, x, avail) + FIT_EPS) {
        const line = makeLine(items, forced || last, indent);
        line.squeezeMax = need + FIT_EPS;
        return { line, next: forced ? afterForcedBreak(atoms, j2) : j2 };
      }
      break;
    }
  }
  // 追い出し: 禁則に抵触しない最も後ろの分割点まで戻る
  let j = k;
  while (j > lead && !canBreakAtoms(atoms[j - 1], atoms[j])) j--;
  // 分綴: 戻った分割点より後ろに、ハイフンを付けて収まる分綴の位置があれば、そこで分ける。
  // 分綴の制限 (hb) で分綴しない行は、戻った分割点で分ける (語を次の行へ送る)。戻れる分割点が無い行 (j <= lead) は、制限があっても分綴する
  if (!(hb && j > lead && (hb.noHyphen || (hb.zone !== undefined && unfilledAt(atoms, start, j, k, x, avail) <= hb.zone + FIT_EPS)))) {
    let xj = x;
    for (let h = k; h > Math.max(j, start); h--) {
      if (h < k) xj -= atoms[h].advance;
      const hy = atoms[h - 1].hyphen;
      // xj = atoms[start..h) の長さ
      if (hy && h < n && xj + hy.reduce((w, a) => w + a.advance, 0) <= avail + FIT_EPS && h - 1 > start) {
        const line = makeLine(atoms.slice(start, h), false, indent);
        pushAll(line.items, hy);
        line.hyphenated = true;
        return { line, next: h };
      }
    }
    // grid の項目の min-content を測るとき (Atom.hyphenMin): 戻れる分割点が無ければ、収まらなくても、次の分割点より前の、
    // 最初の分綴の位置で分ける
    if (j <= lead && atoms[start]?.hyphenMin)
      for (let h = start + 2; h < n && atoms[h - 1].kind !== 'break'; h++) {
        const hy = atoms[h - 1].hyphen;
        if (!hy) {
          if (canBreakAtoms(atoms[h - 1], atoms[h])) break;
          continue;
        }
        const line = makeLine(atoms.slice(start, h), false, indent);
        pushAll(line.items, hy);
        line.hyphenated = true;
        return { line, next: h };
      }
  }
  if (j <= lead) {
    // 戻れない (行頭に置けない約物などが長く続く): 先の分割点までを、行内の約物のアキを詰めて押し込めるなら押し込む (追い込み)。
    // 詰めきれなければ、違反を承知で強制分割する
    let x2 = x;
    for (let j2 = k; j2 < Math.min(n, k + 12); j2++) {
      if (atoms[j2].kind === 'break') break;
      x2 += atoms[j2].advance;
      const end = j2 + 1;
      if (end < n && atoms[end].kind !== 'break' && !canBreakAtoms(atoms[j2], atoms[end])) continue;
      const items = atoms.slice(start, end);
      if (x2 - lineSqueezable(items, end >= n) <= avail + FIT_EPS) return { line: makeLine(items, end >= n, indent), next: end };
      break;
    }
    // 控えた斜線の後ろの改行の機会 (lbSoft): ほかに改行できる位置が無ければ使う (表の列の最小の幅の「PDF/A-1a」など)
    for (let q = k; q > lead; q--) if (atoms[q].lbSoft) return { line: makeLine(atoms.slice(start, q), false, indent), next: q };
    // CSS の overflow-wrap: normal: 語の途中では分けず、次の分割点まではみ出す (Text 3 §5.5)。
    // break-word と、XSL-FO の、語が収まらないときに語の途中で分ける組み方 (overflowWrap を持たない) は、中身の最小の幅を測るときは分けない
    // (Text 3 §5.5: break-word で生まれる分割点は、min-content の大きさに数えない)
    // XSL-FO の keep-together.within-line="always" の行内の要素の中 (keepGlue。§7.20.3: 行の中で分けない) も、分けずにはみ出す
    // (幅の狭い fo:inline-container の中の合印が、1 字ずつの行に崩れていた。アンテナハウスの見本 axf-inline-overflow-align-1)
    if (cand.st.overflowWrap === 'normal' || ((cand.st.overflowWrap === 'break-word' || cand.st.overflowWrap === undefined) && cand.intrinsic) || (k < n && atoms[k].keepGlue)) {
      // はみ出すときも、控えた斜線の後ろ (lbSoft) が先にあれば、そこまでにする
      let e = k + 1;
      while (e < n && atoms[e].kind !== 'break' && !canBreakAtoms(atoms[e - 1], atoms[e]) && !atoms[e].lbSoft) e++;
      let j2 = e;
      while (j2 < n && atoms[j2].isSpace) j2++;
      if (j2 < n && atoms[j2].kind === 'break') return { line: makeLine(atoms.slice(start, e), true, indent), next: afterForcedBreak(atoms, j2) };
      return { line: makeLine(atoms.slice(start, e), j2 >= n, indent), next: j2 };
    }
    j = k;
    // 語の途中で分けるときも、字の単位 (書記素クラスタ) の途中では分けない (overflow-wrap が分けるのは字の単位の間。Text 3 §5.5)。
    // 字ごとに分けて組んだクラスタの途中なら、クラスタの始めまで戻る (戻れなければ、クラスタの終わりまで進む)
    while (j > lead && atoms[j].clusterCont) j--;
    if (j <= lead) for (j = k; j < n && atoms[j].clusterCont; ) j++;
  }
  // 行の始めの、suppress-at-line-break="suppress" の字 (XSL 1.1 §7.17.3) は捨てる (分割点の後ろに残るもの。空白の字は、分割点の前に残って行末で捨てる)
  let next = j;
  while (next < n && atoms[next].st.suppressAtBreak === 'suppress') next++;
  return { line: makeLine(atoms.slice(start, j), false, indent), next };
}

/** 行を切り出した後で足す枠の空きの、並びの番号 (flattenInline の番号と重ならないよう、負の数) */
let edgeRunSeq = 0;

/** 行の切れ目で、枠 f の始端 (start) / 終端の側に付け直す「余白 + 罫線」の長さ (行の進む向き) */
function frameEdgeSize(f: InlineFrame, wm: WritingMode, start: boolean): number {
  const pl = toLogical(f.padding, wm);
  const bl = borderToLogicalWidths(f.border, wm);
  return start ? pl.is + bl.is : pl.ie + bl.ie;
}
/** 行の切れ目で、枠 f の外に付け直す margin (clone の枠だけ。CSS Fragmentation 3 §5.4) */
const frameEdgeMargin = (f: InlineFrame, start: boolean): number => (start ? f.cloneMargin?.start : f.cloneMargin?.end) ?? 0;

/**
 * breakOne に、box-decoration-break: clone の inline の枠 (InlineFrame.clone) の扱いを足したもの (CSS Fragmentation 3 §5.4:
 * 行で分かれた断片のそれぞれを、罫線と内側の余白で包む)。
 *  - 前の行から続く枠があれば、行頭に「余白 + 罫線」の空きを置き、その分だけ行に入る字を減らす
 *  - 次の行へ続く枠があれば、行末に同じ空きを置き、その分を空けて行を切り直す
 * 空きは、枠の始まり・終わりの空き (frameOpen・frameClose) と同じ形の atom (frameEdge の印付き) で、行の中身 (RawLine.items) にだけ足す。
 * clone の枠が無い行は、breakOne と同じ結果
 */
export function breakOneBoxed(
  atoms: Atom[],
  start: number,
  L: number,
  indent: number,
  hangingDefault: boolean,
  wm: WritingMode,
  /**
   * 行の長さ・ぶら下げの可否を与えて 1 行を切り出す関数 (分綴の制限・最後の行の端のずらしを当てた切り出し。省略時は breakOne)。
   * 切り直すときに何度か呼ぶので、呼ぶたびに同じ状態から切り出すこと (採るのは、最後に呼んだときの結果)
   */
  brk: (L: number, hanging: boolean) => { line: RawLine; next: number } = (w, hang) => breakOne(atoms, start, w, indent, hang),
): { line: RawLine; next: number } {
  const head = atoms[start];
  // 前の行から続く clone の枠 (この行で始まる枠は除く)
  const startFrames = (head?.frames ?? []).filter((f) => f.clone && head.frameOpen !== f);
  const S = startFrames.reduce((t, f) => t + frameEdgeSize(f, wm, true) + frameEdgeMargin(f, true), 0);
  let res = brk(L - S, hangingDefault);
  /** 行末の字 (分綴した行では、行末に足したハイフンの字の前の、語の字) */
  const tailOf = (line: RawLine): Atom | undefined => {
    let k = line.items.length - 1;
    if (line.hyphenated) while (k > 0 && !line.items[k].hyphen) k--;
    return line.items[k];
  };
  /** 行末の字を囲み、次の行へ続く clone の枠 */
  const endFramesOf = (r: { line: RawLine; next: number }): InlineFrame[] => {
    const tail = r.line.hang ?? tailOf(r.line);
    const nextFrames = atoms[r.next]?.frames;
    if (!tail?.frames || !nextFrames) return [];
    return tail.frames.filter((f) => f.clone && tail.frameClose !== f && nextFrames.includes(f));
  };
  let endFrames = endFramesOf(res);
  if (!S && !endFrames.length) return res;
  let E = endFrames.reduce((t, f) => t + frameEdgeSize(f, wm, false) + frameEdgeMargin(f, false), 0);
  // 行末の空きの分を空けて切り直す。切る位置が変わって、続く枠が増えたら、もう一度 (多くて数回)。
  // 枠の中の行末の句読点は、ぶら下げない (ぶら下げた字が、枠の終端の罫線の外へ出てしまう)
  for (let guard = 0; E > 0 && guard < 4; guard++) {
    res = brk(L - S - E, false);
    endFrames = endFramesOf(res);
    const e2 = endFrames.reduce((t, f) => t + frameEdgeSize(f, wm, false) + frameEdgeMargin(f, false), 0);
    if (e2 <= E + EPS) break;
    E = e2;
  }
  const items = res.line.items;
  if (!items.length) return res;
  const edge = (f: InlineFrame, startSide: boolean, like: Atom): Atom => {
    const adv = frameEdgeSize(f, wm, startSide);
    const frames = like.frames!.slice(0, like.frames!.indexOf(f) + 1);
    return {
      kind: 'box',
      first: '\uFFFC',
      last: '\uFFFC',
      advance: adv,
      isSpace: false,
      // 字の並びとは別の並びにする (字の背景を、この空きまで延ばさない)
      runId: --edgeRunSeq,
      st: like.st,
      ...(like.primaryRatio !== undefined ? { primaryRatio: like.primaryRatio } : {}),
      box: { node: newNode('block', wm, { isize: adv, bsize: 0 }), adv, cross: 0, above: 0, below: 0 },
      frames,
      frameEdge: true,
      ...(startSide ? { frameOpen: f } : { frameClose: f }),
      ...(like.bidiLevel !== undefined ? { bidiLevel: like.bidiLevel } : {}),
    };
  };
  // 枠の外の margin の空き (枠 f より外側の枠の中にある。字の並びとは別の並び)
  const marginGap = (f: InlineFrame, startSide: boolean, like: Atom): Atom[] => {
    const adv = frameEdgeMargin(f, startSide);
    if (!adv) return [];
    const frames = like.frames!.slice(0, like.frames!.indexOf(f));
    return [{ kind: 'box', first: '\uFFFC', last: '\uFFFC', advance: adv, isSpace: false, runId: --edgeRunSeq, st: like.st, box: { node: newNode('block', wm, { isize: adv, bsize: 0 }), adv, cross: 0, above: 0, below: 0 }, ...(frames.length ? { frames } : {}), ...(like.bidiLevel !== undefined ? { bidiLevel: like.bidiLevel } : {}) }];
  };
  // 行頭は外側の枠から、行末は内側の枠から並べる (margin は、その枠のすぐ外)
  const first = items[0];
  const last = tailOf(res.line)!;
  const lead = startFrames.flatMap((f) => [...marginGap(f, true, first), edge(f, true, first)]);
  const trail = endFrames
    .filter((f) => last.frames?.includes(f))
    .reverse()
    .flatMap((f) => [edge(f, false, last), ...marginGap(f, false, last)]);
  res.line.items = [...lead, ...items, ...trail];
  return res;
}

/**
 * atoms[start..j) で行を分けたときの、行末の空き (揃える前。hyphenate-limit-zone の “unfilled space (before justification)”。CSS Text 4 §6.3.3)。
 * x は atoms[start..k) の長さ (行頭で捨てる分を引いたもの)。行末の空白と、行末で捨てるアキは行の長さに数えない
 */
function unfilledAt(atoms: Atom[], start: number, j: number, k: number, x: number, avail: number): number {
  let w = x;
  for (let i = j; i < k; i++) w -= atoms[i].advance;
  let e = j;
  while (e > start && ((atoms[e - 1].isSpace && !atoms[e - 1].st.keepLineEndSpace) || atoms[e - 1].staticMark)) w -= atoms[--e].advance;
  const last = e > start ? atoms[e - 1] : undefined;
  if (last) w -= (last.trail ?? 0) + (last.lsTrail ?? 0) + endTrimOf(last) - (last.ovR ?? 0);
  return avail - w;
}

/**
 * 分綴の制限のうち、行の並びで決まるもの (ブロックの hyphenLimits の maxLines・noLast・zone) を当てて、1 行を切り出す。
 *  - hyphenate-limit-lines・hyphenation-ladder-count (CSS Text 4 §6.3.5・XSL 1.1 §7.16.2): 分綴した行が上限まで続いたら、次の行は分綴しない
 *  - hyphenate-limit-last: always (CSS Text 4 §6.3.5): 残りが 1 行に収まる (= この行が、最後の行の 1 つ前の行になる) なら、分綴しない
 *  - hyphenate-limit-zone (CSS Text 4 §6.3.3): 百分率は行の長さ L に対する割合
 * 分綴をやめた行は、語を次の行へ送る (breakOne の HyphenBreak)。state.run は、直前まで続けて分綴した行の数 (呼ぶたびに更新する)。
 * nextIndent は、次の行の字下げ (noLast の判定で、残りを 1 行に組んでみるのに使う)。nextL は、そのときの行の幅 (最後の行の端をずらす last-line-end-indent があるとき。無ければ L)。制限が無ければ breakOne と同じ
 */
export function breakOneLimited(atoms: Atom[], start: number, L: number, indent: number, hangingDefault: boolean, lim: HyphenLimits | undefined, state: { run: number }, nextIndent = 0, nextL = L): { line: RawLine; next: number } {
  if (!lim || (lim.maxLines === undefined && !lim.noLast && !lim.zone && !lim.zoneRatio)) return breakOne(atoms, start, L, indent, hangingDefault);
  const zone = (lim.zone ?? 0) + (lim.zoneRatio ?? 0) * L;
  const hb: HyphenBreak | undefined = zone > 0 ? { zone } : undefined;
  let r = breakOne(atoms, start, L, indent, hangingDefault, hb);
  if (r.line.hyphenated) {
    let no = lim.maxLines !== undefined && state.run >= lim.maxLines;
    if (!no && lim.noLast) no = breakOne(atoms, r.next, nextL, nextIndent, hangingDefault).next >= atoms.length;
    if (no) r = breakOne(atoms, start, L, indent, hangingDefault, { ...hb, noHyphen: true });
  }
  state.run = r.line.hyphenated ? state.run + 1 : 0;
  return r;
}

// 合字の字 (U+FB00〜U+FB04、または liga でまとめた字の並び) は、元の字の並びとして語に数える
const HYPHEN_LIG: Record<string, string> = { '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl' };
const hyphenTextOf = (a: Atom) => (a.g?.draw && a.g.draw.length > 1 ? a.g.draw : (HYPHEN_LIG[a.first] ?? a.first));
/**
 * hyphenate-limit-chars の字の数え方 (CSS Text 4 §6.3.4): 結合文字 (General Category Mn) と語の中の約物 (P*) は数えない
 */
const limitCharCount = (t: string) => [...t.replace(/[\p{Mn}\p{P}]/gu, '')].length;

/**
 * ソフトハイフン (U+00AD) の分綴の位置に、字数の制限 (hyphenLimits の minWord・minBefore・minAfter。CSS Text 4 §6.3.4・XSL 1.1 §7.10.6・§7.10.7) を当てる:
 * 語 (字・結合文字・数字の連なり。inline の境目では切らない) が制限に足りない位置の、分綴の印を外す。
 * 制限を指定していない (auto・既定) ときは、ソフトハイフンの位置をそのまま使う (何もしない)
 */
export function limitSoftHyphens(atoms: Atom[]) {
  const inWord = (a: Atom | undefined) => !!a && a.kind === 'glyph' && !!a.g && !a.isSpace && /^[\p{L}\p{M}\p{N}]+$/u.test(hyphenTextOf(a));
  for (let i = 0; i < atoms.length; i++) {
    const lim = atoms[i].softHyphen && atoms[i].hyphen ? atoms[i].st.hyphenLimits : undefined;
    if (!lim || (lim.minWord === undefined && lim.minBefore === undefined && lim.minAfter === undefined) || !inWord(atoms[i])) continue;
    let s = i;
    while (s > 0 && inWord(atoms[s - 1])) s--;
    let e = i + 1;
    while (e < atoms.length && inWord(atoms[e])) e++;
    const count = (from: number, to: number) => atoms.slice(from, to).reduce((n, a) => n + limitCharCount(hyphenTextOf(a)), 0);
    const before = count(s, i + 1);
    const after = count(i + 1, e);
    if (before + after < (lim.minWord ?? 0) || before < (lim.minBefore ?? 0) || after < (lim.minAfter ?? 0)) delete atoms[i].hyphen;
  }
}

/**
 * 分綴の位置に印を付ける: hyphenate を指定した欧文の語 (字の連なり) ごとに、hyphenate(語, 言語) が返す位置の字へ、
 * 行末に付けるハイフンの atom を持たせる
 */
export function markHyphenation(atoms: Atom[], hyphenate: (word: string, lang: string | undefined, minWordLength?: number) => number[] | undefined, m: Measurer, wm: WritingMode) {
  const textOf = hyphenTextOf;
  // 語の字: ラテン文字。キリル文字の言語の文ではキリル文字、現代ギリシャ語の文ではギリシャ文字なども (その言語の規則があるときだけ。hyphenationLetters。
  // CSS Text 3 §5.3: 自動の分綴は、文の言語が分かり、その言語に合う分綴の資源があるときだけ行う)
  const isLetter = (a: Atom | undefined) => {
    if (!a || a.kind !== 'glyph' || !a.g || a.st.hyphenate !== true) return false;
    const t = textOf(a);
    return /^[A-Za-zÀ-ɏ]+$/u.test(t) || !!hyphenationLetters(a.st.language)?.test(t);
  };
  for (let i = 0; i < atoms.length; ) {
    if (!isLetter(atoms[i])) {
      i++;
      continue;
    }
    let e = i;
    // 語は字の連なりで決める (inline の境目では切らない。CSS Text 3 §5.3)。言語が変わるところまで
    while (e < atoms.length && isLetter(atoms[e]) && atoms[e].st.language === atoms[i].st.language) e++;
    // 語の前後が字・数字に続く (語の途中の一部) なら分けない
    const word = atoms.slice(i, e);
    // ソフトハイフンを含む語は、自動の分綴をしない (CSS Text 3 §5.3)
    if (word.some((a) => a.softHyphen)) {
      i = e;
      continue;
    }
    // 大文字の語・ハイフンでつないだ語を分けない指定 (アンテナハウスの拡張 axf:hyphenate-caps-word・axf:hyphenate-hyphenated-word。
    // 製品の公開の説明: ハイフンは U+002D・U+2010・U+2011。小型大文字の字は元の字で見る)
    const hl = word[0].st.hyphenLimits;
    if (hl?.noCapsWords || hl?.noHyphenatedWords) {
      const w = word.map(textOf).join('');
      const first = w[0] ?? '';
      const isUpper = (s: string) => s === s.toUpperCase() && s !== s.toLowerCase();
      const caps = hl.noCapsWords === 'capitalized' ? isUpper(first) : hl.noCapsWords === 'all-caps' ? isUpper(w) : false;
      const hyph = (a: Atom | undefined) => !!a && a.kind === 'glyph' && /^[-\u2010\u2011]$/.test(textOf(a));
      if (caps || (hl.noHyphenatedWords && (hyph(atoms[i - 1]) || hyph(atoms[e])))) {
        i = e;
        continue;
      }
    }
    // 字の数と位置は、分綴の規則 (hyphenPositions) と同じくコードポイントで数える (UTF-16 の長さではない)
    const cpLen = (t: string) => [...t].length;
    // 字数の制限 (hyphenate-limit-chars。CSS Text 4 §6.3.4。XSL の hyphenation-push/remain-character-count は §7.10.6・§7.10.7):
    // 語の最小の字数・切れ目の前後の最小の字数。指定が無い (auto) ときは、語は 5 字以上、前後は分綴の規則の決まり (2 字以上) のまま
    // (§6.3.4 の注が auto に勧める 5・2・2 と同じ)。指定したときの字数は、結合文字 (Mn) と約物 (P*) を除いて数える
    const lim = word[0].st.hyphenLimits;
    const limited = lim && (lim.minWord !== undefined || lim.minBefore !== undefined || lim.minAfter !== undefined) ? lim : undefined;
    const texts = word.map(textOf);
    if (limited ? limitCharCount(texts.join('')) >= (limited.minWord ?? 5) : word.reduce((n, a) => n + cpLen(textOf(a)), 0) >= 5) {
      const st = word[0].st;
      const all = texts.join('');
      let pos = (limited?.minWord !== undefined ? hyphenate(all, st.language, limited.minWord) : hyphenate(all, st.language)) ?? [];
      if (limited && pos.length) {
        const cps = [...all];
        pos = pos.filter((p) => limitCharCount(cps.slice(0, p + 1).join('')) >= (limited.minBefore ?? 0) && limitCharCount(cps.slice(p + 1).join('')) >= (limited.minAfter ?? 0));
      }
      // 切れ目の前後の字数を指定しない (auto) ときは、その言語の規則の hyphenmins (上流の値。2・2 と違う言語だけ) を守る
      const mins = pos.length ? hyphenationMinimums(st.language) : undefined;
      if (mins) {
        const n = [...all].length;
        pos = pos.filter((p) => (limited?.minBefore !== undefined || p + 1 >= mins[0]) && (limited?.minAfter !== undefined || n - p - 1 >= mins[1]));
      }
      if (pos.length) {
        // 字の位置 → その字で終わる atom (合字の途中の位置では分けない)
        const endAt = new Map<number, number>();
        let c = 0;
        texts.forEach((t, k) => endAt.set((c += cpLen(t)) - 1, k));
        let hy: Atom[] | undefined;
        for (const p of pos) {
          const k = endAt.get(p);
          const a = k === undefined ? undefined : word[k];
          if (a && k! < word.length - 1) {
            // 行末に出す字 (hyphenate-character。既定は U+002D) は、語ごとに 1 度だけ測る
            hy ??= hyphenAtoms(st, (ch) => m.glyph(ch, { fontFamily: st.fontFamily, fontWeight: st.fontWeight, fontSize: st.fontSize, stretch: st.fontStretch, latinWord: true }, wm), a.runId, a.bg, fontBaselineRatio(st, m, wm));
            a.hyphen = hy.map((h) => ({ ...h, runId: a.runId, bg: a.bg, ...(a.bgArea ? { bgArea: a.bgArea } : {}) }));
          }
        }
      }
    }
    i = e;
  }
}

/**
 * atoms[k] から次の分割点までを、行の中の語間 (空白) を詰めて収められれば、その分割点を返す (和欧間のアキは詰めない)。
 * 語間を詰めてよい量は、その分割点で切った行が途中の行か、最後の行 (段落の終わり・改行で終わる行) かで変わる (noWordSqueeze)
 */
function pushBySpaces(atoms: Atom[], start: number, k: number, x: number, avail: number): number | undefined {
  let body = 0;
  let last = 0;
  for (let i = start; i < k; i++) {
    body += wordSpaceSqueeze(atoms[i], false);
    last += wordSpaceSqueeze(atoms[i], true);
  }
  const most = Math.max(body, last);
  if (most <= EPS) return undefined;
  const n = atoms.length;
  /** j で切った行に使える詰めの量: 後ろが改行か、空白を除いて何も残らなければ、最後の行 */
  const room = (j: number): number => {
    if (body === last) return body;
    if (j < n && atoms[j].kind === 'break') return last;
    let e = j;
    while (e < n && atoms[e].isSpace) e++;
    return e >= n ? last : body;
  };
  let x2 = x;
  for (let j = k; j < Math.min(n, k + 40); j++) {
    const a = atoms[j];
    if (a.kind === 'break' || (a.isSpace && !a.glue)) return x2 - room(j) <= avail + FIT_EPS ? j : undefined;
    x2 += a.advance;
    if (x2 - most > avail + FIT_EPS) return undefined;
    if (j + 1 >= n || canBreakAtoms(a, atoms[j + 1])) return x2 - room(j + 1) <= avail + FIT_EPS ? j + 1 : undefined;
  }
  return undefined;
}

/**
 * 追込みで、欧文の語間と和欧間の四分アキを詰めない字か (noSpaceSqueeze: アンテナハウス互換。ブロックの揃えによらない)。
 * 根拠は見本の組版結果 (xslfoImport.ts の noSpaceSqueeze の所)。約物のアキの追込み (squeezeParts の 1〜4) は止めない
 */
function noSpaceSqueeze(a: Atom): boolean {
  return !!a.st.noSpaceSqueeze;
}

/** 語間を詰めない行の種類 (Atom.noWordSqueeze): 途中の行 (text-align で組む行) */
const WSQ_BODY = 1;
/** 語間を詰めない行の種類 (Atom.noWordSqueeze): 最後の行・改行で終わる行 (text-align-last で組む行) */
const WSQ_LAST = 2;

/**
 * 段落の字の並びの空白に、語間を追込みで詰めない行の種類の印を付ける (ブロックの wordSqueezeJustifiedOnly: XSL-FO の仕様モード)。
 * 語間を詰めるのは、両端揃えで組む行だけ:
 *  - XSL 1.1 §7.17.8: word-spacing="normal" の語間は .maximum も .minimum も .optimum と同じ (縮める幅も伸ばす幅も無い)
 *  - XSL 1.1 §7.16.9: justify のときは、箱の位置を変えるほかに、行の中の箱を伸ばしてもよい。
 *    start・end・center・inside・outside は、行の中身を寄せるだけ
 *  - CSS Text 3 §6.1: justify のときは、字の間を変えて行の中の箱を伸び縮みさせてよい。
 *    §6.4.1: 字の間に手を入れるのは両端揃えのとき、§7.1: word-spacing: normal は語間を足さない
 * どの行が両端揃えで組まれるかは、positionLine と同じ: 途中の行は text-align が justify のとき、最後の行と改行 (U+000A) で終わる行は
 * text-align-last が justify のとき (XSL 1.1 §7.16.10。relative は、text-align が justify でも start)。
 * 揃えは、行を持つブロック (st) の値で決める (行内の要素に書いた text-align は、中のブロックへ継承するための値で、この行の揃えではない)。
 * 互換モードの「揃えによらず語間・和欧間を詰めない」(noSpaceSqueeze) とは別の指定 (こちらは語間だけ・両端揃えで組まない行だけ)
 */
export function markWordSqueeze(atoms: Atom[], st: { wordSqueezeJustifiedOnly?: boolean; textAlign?: string; textAlignLast?: string }): void {
  if (!st.wordSqueezeJustifiedOnly) return;
  const no = (st.textAlign === 'justify' ? 0 : WSQ_BODY) | (st.textAlignLast === 'justify' ? 0 : WSQ_LAST);
  if (!no) return;
  for (const a of atoms) if (a.kind === 'glyph' && a.first === ' ') a.noWordSqueeze = no;
}

/**
 * 欧文の語間で詰めてよい量: 空白の字そのものの幅の 1/3 (letter-spacing の分は詰めない)。
 * 上限の指定 (wordSpaceShrinkLimit) があれば、その量まで (空白の字の幅を超えない)。XSL-FO の仕様モードは既定で 0 (詰めない。
 * XSL 1.1 §7.17.8: word-spacing="normal" は .minimum = .optimum)、word-spacing.minimum があれば .optimum − .minimum。
 * last は、その行が最後の行 (段落の終わり・改行で終わる行。RawLine.last) かどうか
 */
function wordSpaceSqueeze(a: Atom, last: boolean): number {
  // 残す空白 (pre・pre-wrap・white-space-collapse="false") は詰めない (コードの表示の字下げが縮まない)
  // アンテナハウス互換 (noSpaceSqueeze) でも、-ah-text-justify-trim の inter-word の指定があれば詰める
  // (互換モードでも、word-spacing.minimum を書いた語間は、その幅まで詰める: wordSpaceShrinkLimit が正)
  if (a.kind !== 'glyph' || a.first !== ' ' || a.st.wordSpaceShrink === false || a.st.collapseSpaces === false || (noSpaceSqueeze(a) && !a.st.textJustifyTrim?.interWord && !((a.st.wordSpaceShrinkLimit ?? 0) > 0))) return 0;
  // 両端揃えで組まない行の語間は詰めない (markWordSqueeze)
  if (a.noWordSqueeze && a.noWordSqueeze & (last ? WSQ_LAST : WSQ_BODY)) return 0;
  const room = Math.max(a.advance - (a.lsLead ?? 0) - (a.lsTrail ?? 0), 0);
  const lim = a.st.wordSpaceShrinkLimit;
  // axf:text-justify-trim・-ah-text-justify-trim の inter-word (アンテナハウスの拡張。どのモードでも読む) は、語間を詰める指定なので、
  // 仕様モードの上限 (0) によらず 1/3 まで詰める (word-spacing.minimum がそれより広ければ、その幅まで)
  const base = lim === undefined || a.st.textJustifyTrim?.interWord ? room / 3 : 0;
  return lim === undefined ? base : Math.max(base, Math.min(Math.max(lim, 0), room));
}

/** 全角の約物の字面の外のアキ (終わり括弧類・句読点は後ろの二分、始め括弧類は前の二分、中点類は前後の四分ずつ)。axf:punctuation-spacing で狭めたものは残っている分だけ */
function punctAki(a: Atom): number {
  const fs = a.st.fontSize;
  return a.advance > fs / 2 + EPS ? Math.min(fs / 2, a.advance - fs / 2) : 0;
}

/**
 * 追込み (行の調整処理で詰める処理) で、atom を詰めてよい量を、詰める順の段階ごとに返す (JLREQ §3.8.3「詰める処理の優先順位」)。
 *  0. 欧文間隔 (語間)
 *  1. 行末の終わり括弧類・読点類・句点類の後ろの二分アキ (ベタ組まで)
 *  2. 行末の中点類の前後の四分アキ (ベタ組まで)
 *  3. 行中の中点類の前後の四分アキ (ベタ組まで)
 *  4. 行中の始め括弧類の前、終わり括弧類・読点類の後ろの二分アキ (ベタ組まで)。行中の句点類の後ろは詰めない
 *  5. 和字と欧字・数字の間の四分アキ (八分アキまで)
 * 語間の限界は、欧文の行の調整と同じ空白の 1/3 のまま (JLREQ の「最小で四分アキまで」は、和文に混ぜた欧文の語間の目安)。
 * tail は行末の atom、head は行頭の atom (行頭の始め括弧類の前のアキは「行中」ではないので詰めない。捨てるかどうかは startTrimOf)。
 * 行末で捨てたアキ (endTrimOf・和欧間・letter-spacing) は、もう詰められないので数えない。
 * アンテナハウス互換 (noSpaceSqueeze) では、0 (語間) と 5 (和欧間) は詰めない。
 * -kumiori-line-adjust: push-out (lineAdjust) では、1 (行末の終わり括弧類。text-spacing-trim の allow-end) のほかは詰めない (追出し)。
 * text-spacing-trim の space-end・space-all (punctuationSpaceEnd) では、1・2 (行末) は詰めない (行末の約物は全角のまま。CSS Text 4 §8.5・§7 の no-compress の項)。
 * XSL-FO の仕様モード (wordSqueezeJustifiedOnly) では、両端揃えで組まない行の 0 (語間) は詰めない (markWordSqueeze。last = 最後の行か)
 */
const SQUEEZE_LEVELS = 6;
function squeezeParts(a: Atom, tail: boolean, head: boolean, last: boolean): number[] {
  const out = new Array<number>(SQUEEZE_LEVELS).fill(0);
  // 割注の字の送りは、2 行に割ったときの見積もり (prepareWarichu) なので、詰めない
  if (a.kind !== 'glyph' || a.wari) return out;
  // -kumiori-line-adjust: push-out (追出し。Kumiori の拡張): 行に収まらない字は、行の中の空きを詰めて入れずに、次の行へ送る。
  // JLREQ §3.8.2 は、行の調整を、詰める追込み処理と、行末の字を次の行へ送って行の中を空ける追出し処理に分け、§3.8.3 の詰める順
  // (欧文間隔・約物のアキ・和欧間のアキ) は、どれも追込み処理のもの。追出し処理では、どれも詰めない。
  // -ah-text-justify-trim の指定より強い (push-out の所は、-ah-text-justify-trim によらず詰めない)
  // ただし、text-spacing-trim の allow-end (行末の終わり括弧類を、ほかに収まらないときだけ半角にする。CSS Text 4 §8.6。初期値 normal に含まれる) は、
  // 追込みの段階ではなく標準の text-spacing-trim の指定なので、push-out でも効かせる (行末の約物も詰めないときは、space-end・space-all を一緒に書く)
  // -ah-text-justify-trim の約物のアキを詰めない指定 (none など) を一緒に書いたときは、行末の約物も詰めない
  // (push-out は push-in より詰めない。push-in と -ah-text-justify-trim: none の組では、行末の約物を詰めない)
  if (a.st.lineAdjust === 'push-out') {
    const jt = a.st.textJustifyTrim;
    if (tail && !a.st.punctuationSpaceEnd && !(jt && !jt.punctuation) && closingAt(a, a.last)) out[1] = Math.max(punctAki(a) - endTrimOf(a), 0);
    return out;
  }
  out[0] = wordSpaceSqueeze(a, last);
  // letter-spacing.minimum (XSL 1.1 §7.17.2): 両端揃えの行では、字間を .optimum − .minimum まで詰めてよい (語間と同じ段階)。
  // 行末の字の後ろの字間は捨てるので数えない
  const lss = a.st.letterSpacingShrink;
  if (lss && !tail && (a.lsTrail || a.lsLead) && (last ? a.st.textAlignLast === 'justify' : a.st.textAlign === 'justify')) out[0] += lss;
  const fs = a.st.fontSize;
  // -ah-text-justify-trim (アンテナハウスの拡張。textJustifyTrim.ts): 約物のアキを詰めない指定 (none など) と、句点類・中点類を除く指定
  const jt = a.st.textJustifyTrim;
  if (jt && !jt.punctuation) {
    // 約物のアキは詰めない
  } else if (closingAt(a, a.last)) {
    const aki = punctAki(a);
    // text-spacing-trim の space-end・space-all (punctuationSpaceEnd): 行末の約物は全角のまま (詰めない)
    if (tail) out[1] = a.st.punctuationSpaceEnd ? 0 : Math.max(aki - endTrimOf(a), 0);
    // 行中の句点類の後ろは詰めない (JLREQ §3.8.3 の注)。-ah-text-justify-trim: punctuation は句点類も詰める (fullStop。見本の PDF)
    else if (!isFullStop(a.last) || jt?.fullStop) out[4] = aki;
  } else if (isOpeningPunct(a.first)) out[4] = head ? 0 : punctAki(a);
  else if (middleAt(a, a.first) && jt?.middleDot !== false && !(tail && a.st.punctuationSpaceEnd)) out[tail ? 2 : 3] = punctAki(a);
  if (a.trail && !tail && !noSpaceSqueeze(a)) out[5] = Math.max(a.trail - fs / 8, 0);
  return out;
}

/** 句点類 (行中では後ろのアキを詰めない) */
function isFullStop(ch: string): boolean {
  return ch === '。' || ch === '．';
}

/**
 * 追込みで、行 (items) の中で詰めてよい量の合計 (capped なら squeezeCap まで)。last は、その行が最後の行 (RawLine.last) になるか
 */
function lineSqueezable(items: Atom[], last: boolean, capped = true): number {
  let t = 0;
  items.forEach((a, k) => {
    for (const v of squeezeParts(a, k === items.length - 1, k === 0, last)) t += v;
  });
  return capped ? Math.min(t, squeezeCap(items)) : t;
}

/**
 * atoms[k] が溢れる行 (atoms[start..k) の長さが x) を追い出したとき (禁則に抵触しない最も後ろの分割点まで戻ったとき)、行に残る空き。
 * 戻れる分割点が無ければ -Infinity (breakOne の lineSqueezeBeyondMax)
 */
function pushOutFree(atoms: Atom[], lead: number, k: number, x: number, avail: number): number {
  let j = k;
  while (j > lead && !canBreakAtoms(atoms[j - 1], atoms[j])) j--;
  if (j <= lead) return -Infinity;
  let xj = x;
  for (let q = j; q < k; q++) xj -= atoms[q].advance;
  // 行末で捨てるアキ (和欧間・letter-spacing・行末の約物の後ろ) を除いた長さ
  const p = atoms[j - 1];
  return avail - (xj - (p.trail ?? 0) - (p.lsTrail ?? 0) - endTrimOf(p) + (p.ovR ?? 0));
}
/**
 * 1 行の中で追込みで詰めてよい量 (語間・約物のアキ・和欧間のアキのすべて) の合計の上限。
 * lineSqueezeMax (字の大きさに対する比) が無ければ無制限 (JLREQ §3.8.3 は量を限らない)。
 * アンテナハウス互換は 0.5 (二分 = 約物 1 つ分): 読点 2 つを詰めれば入る 1 字や、和欧間のアキを何か所も
 * 少しずつ詰めれば入る 1 字は追い込まず次の行へ送り、読点 1 つで足りる分は追い込む
 */
function squeezeCap(items: Atom[]): number {
  const g = items.find((a) => a.kind === 'glyph');
  const r = g?.st.lineSqueezeMax;
  return g && r !== undefined ? r * g.st.fontSize : Infinity;
}

/**
 * 行の字下げの量 (CSS Text 3 §8.1)。ふだんは要素の最初の行 (first) だけを字下げする。
 * each-line なら強制改行の後の行 (afterForced) も最初の行と同じに扱い、hanging なら字下げを掛ける行を逆にする
 */
export function lineIndent(st: { textIndent: number; textIndentHanging?: boolean; textIndentEachLine?: boolean }, first: boolean, afterForced: boolean): number {
  const head = first || (!!st.textIndentEachLine && afterForced);
  return head !== !!st.textIndentHanging ? st.textIndent : 0;
}

/**
 * breakOne に、最後の行の終わりの端の字下げ (XSL 1.1 §7.16.3 の last-line-end-indent。lle) を足したもの。
 * 残りの中身がすべて、終わりの端をずらした幅 (L − lle) の 1 行に入れば、その行が最後の行 (RawLine.endIndent を付ける)。
 * 入らなければ、普通の幅で折り返す。ただし、普通の幅なら残りがすべて入る (最後の行になる) のに、ずらした幅 (狭い) には入らないときは、
 * ずらした幅で折り返して、残りを次の行 (最後の行) に送る (最後の行が、ずらした端を越えないように)。
 * hy を渡すと、それぞれの幅の行を、分綴の制限 (breakOneLimited) を当てて切り出す (外が最後の行の端、内が分綴の制限)。
 * 試しに切り出した行では hy.state を進めず、採った行の分だけ進める。「残りが 1 行に収まるか」(hyphenate-limit-last: always) は、
 * 最後の行の幅 (L − lle) で確かめる。lle も hy も無ければ breakOne と同じ
 */
export function breakOneLast(
  atoms: Atom[],
  start: number,
  L: number,
  indent: number,
  hangingDefault: boolean,
  lle: number | undefined,
  hy?: { lim: HyphenLimits | undefined; state: { run: number }; nextIndent: number },
): { line: RawLine; next: number } {
  if (!hy?.lim) {
    if (!lle) return breakOne(atoms, start, L, indent, hangingDefault);
    const shifted = breakOne(atoms, start, L - lle, indent, hangingDefault);
    if (shifted.next >= atoms.length) {
      shifted.line.endIndent = lle;
      return shifted;
    }
    const normal = breakOne(atoms, start, L, indent, hangingDefault);
    return normal.next >= atoms.length ? shifted : normal;
  }
  if (!lle) return breakOneLimited(atoms, start, L, indent, hangingDefault, hy.lim, hy.state, hy.nextIndent);
  const one = (w: number) => {
    const state = { run: hy.state.run };
    return { r: breakOneLimited(atoms, start, w, indent, hangingDefault, hy.lim, state, hy.nextIndent, L - lle), run: state.run };
  };
  const shifted = one(L - lle);
  if (shifted.r.next >= atoms.length) {
    shifted.r.line.endIndent = lle;
    hy.state.run = shifted.run;
    return shifted.r;
  }
  const normal = one(L);
  const took = normal.r.next >= atoms.length ? shifted : normal;
  hy.state.run = took.run;
  return took.r;
}

/** 行を切り出し始めるときの状態 (breakRun が行ごとに記録し、途中の行から切り直すのに使う) */
interface BreakState {
  /** 行の始まりの atom の番号 */
  start: number;
  /** 要素の最初の行か (字下げを決める) */
  first: boolean;
  /** 強制改行の直後の行か (each-line の字下げを決める) */
  afterForced: boolean;
  /** 直前まで続けて分綴した行の数 (hyphenate-limit-lines) */
  run: number;
}

/** breakLines・breakRun の、行の並びによらない引数 */
interface BreakContext {
  atoms: Atom[];
  firstIndent: number;
  hangingDefault: boolean;
  indentOf?: { st: Parameters<typeof lineIndent>[0] & { lastLineEndIndent?: number }; first: boolean };
  lim?: HyphenLimits;
  wm?: WritingMode;
}

/**
 * s0 の状態から、atoms[stop] (の手前) まで行を切り出す。width(i) は i 行目 (s0 から数えて 0 から) の行の長さ。
 * states を渡すと、行ごとの切り出し始めの状態を足す (states[i] が i 行目)。maxLines 行まで切り出したら止める。
 * after を渡すと、切り出し終えた所 (次の行の切り出し始め) の状態を書く
 */
function breakRun(ctx: BreakContext, s0: BreakState, width: (i: number) => number, stop: number, states?: BreakState[], maxLines = Infinity, after?: BreakState): RawLine[] {
  const { atoms, firstIndent, hangingDefault, indentOf, lim, wm } = ctx;
  const lines: RawLine[] = [];
  const hyState = { run: s0.run };
  let start = s0.start;
  let first = s0.first;
  let afterForced = s0.afterForced;
  while (start < stop && lines.length < maxLines) {
    // 行頭の控えめな改行 (soft。行内の要素のブロックの ::before / ::after): 空の行を作らない
    if (atoms[start].kind === 'break' && atoms[start].soft) {
      start = afterForcedBreak(atoms, start);
      continue;
    }
    states?.push({ start, first, afterForced, run: hyState.run });
    const L = width(lines.length);
    const indent: number = indentOf ? lineIndent(indentOf.st, first && indentOf.first, afterForced) : first ? firstIndent : 0;
    // 分綴の制限 (行の数の上限・最後の行・行末の幅) は、段落のブロックの値で決める (CSS Text 4 §6.3.3・§6.3.5 の Applies to: block containers)
    // box-decoration-break: clone の枠 (breakOneBoxed) が外、最後の行の端のずらし (breakOneLast)・分綴の制限 (breakOneLimited) が内。
    // 枠の空きの分だけ切り直すことがあるので、試しに切り出す行では分綴の続きの数 (hyState) を進めず、採った行の分だけ進める
    let run = hyState.run;
    const brk = (w: number, hang: boolean): { line: RawLine; next: number } => {
      const state = { run: hyState.run };
      const r = breakOneLast(atoms, start, w, indent, hang, indentOf?.st.lastLineEndIndent, lim ? { lim, state, nextIndent: indentOf ? lineIndent(indentOf.st, false, false) : 0 } : undefined);
      run = state.run;
      return r;
    };
    const { line, next }: { line: RawLine; next: number } = wm ? breakOneBoxed(atoms, start, L, indent, hangingDefault, wm, brk) : brk(L, hangingDefault);
    hyState.run = run;
    first = false;
    // 強制改行で終わった行 (段落の最後の行は次が無いので問わない)
    afterForced = line.last;
    lines.push(line);
    start = next;
  }
  if (after) Object.assign(after, { start, first, afterForced, run: hyState.run });
  return lines;
}

/**
 * 行の並べ方の選び方 (CSS Text 4 §5.4 の text-wrap-style。W3C Working Draft 2026-08-14 の節の番号)。
 * auto・stable は、1 行ずつ先から決める (breakLines の既定。stable は「後ろの行の中身を見ない」なので、auto と同じ組み方)。
 * st は、行を持つブロックの書式 (行の長さを測るのに使う)
 */
export interface WrapStyle {
  /** 行の並べ方 (無ければ 1 行ずつ先から決める。avoidWidow だけを使うとき) */
  style?: 'balance' | 'pretty';
  st: ResolvedStyle;
  /** 段落の最後の行の 1 語を避ける (ResolvedStyle.avoidWidowWords。avoidWidowLines) */
  avoidWidow?: boolean;
}

/** balance で行の長さをそろえる、行の数の上限 (§5.4: 釣り合わせる行が 10 を超えるなら、auto として扱ってよい) */
const BALANCE_MAX_LINES = 10;
/** pretty で切り直す、段落 (強制改行で区切った組) の終わりの行の数 */
const PRETTY_TAIL_LINES = 4;
/** pretty: 最後の行がこの割合 (行の長さに対する) より短ければ、短すぎるとみなして切り直す */
const PRETTY_SHORT_RATIO = 1 / 4;
/** pretty: 切り直すときに、行の長さを狭める限り (行の長さに対する割合。これより狭くはしない) */
const PRETTY_MIN_WIDTH_RATIO = 3 / 4;
/**
 * pretty: 切り直すときに試す行の長さの数の上限 (組ごと)。ふだんは字の大きさの 1/4 ずつ狭めるが、上限を超える長い行では
 * (行の長さが字の大きさの 200 倍を超える所。字が 1pt より小さいときは 200pt。幅 16000pt に 1pt の字など)、試す数が行の長さに比例して増え、1 回ごとに終わりの行を切り直すので、手間が行の長さの 2 乗になっていた
 * (49KB の文書で 56 秒)。上限を超える組は、狭める幅を広げて、この数で 3/4 まで試す
 */
const PRETTY_MAX_TRIALS = 200;

/**
 * 行を切り出したときの中身の長さ (行の長さ W に収めたとき。追込みで詰めた分は引き、揃えで空けた分は数えない)。
 * 行の長さ W に収まらなければ undefined
 */
function lineFitLength(raw: RawLine, W: number, st: ResolvedStyle): number | undefined {
  const pl = positionLine(raw, W, { ...st, textAlign: 'start', textAlignLast: 'start' });
  const avail = Math.max(W - raw.indent - (raw.endIndent ?? 0), 0);
  const used = pl.widths.reduce((a, b) => a + b, 0);
  return used <= avail + FIT_EPS ? raw.indent + used : undefined;
}

/**
 * 長さ L より短い長さで切った行を、長さ L の行として置くときの、行末のぶら下げの扱い。ぶら下げは、行に収まらない句読点を
 * 行の外へ出す組み方 (JLREQ §3.8.1 の 2 の a。CSS Text 3 §9.2 の hanging-punctuation: allow-end も、ぶら下げないと収まらないときだけ)
 * なので、ぶら下げた字まで長さ L に収まるなら、ぶら下げずに行の中に入れる。前は、短い長さで切ったときのぶら下げを残したまま
 * 長さ L に置いたので、行の字間を空けて両端を揃えたうえで、句読点を行の外へ出した。
 * atEnd: 段落 (強制改行で区切った組) の終わりの行。ぶら下げを入れた行は、最後の行 (両端を揃えない行) にする
 * (breakOne は、ぶら下げた行を段落の終わりでも最後の行にしない。長さ L の行では、ぶら下げた行は満ちているので、揃えても空かない)
 */
function settleHang(raw: RawLine, L: number, st: ResolvedStyle, atEnd: boolean): RawLine {
  if (!raw.hang || raw.hangLast) return raw;
  const merged: RawLine = { ...raw, items: [...raw.items, raw.hang], last: raw.last || atEnd };
  delete merged.hang;
  return lineFitLength(merged, L, st) !== undefined ? merged : raw;
}

/** 組の行 ls (長さ L より短い長さで切った行) を、長さ L の行として置く形にする (settleHang。組の終わりの行は last) */
const settleGroup = (ls: RawLine[], L: number, st: ResolvedStyle, last: boolean): RawLine[] => ls.map((l, k) => settleHang(l, L, st, last && k === ls.length - 1));

/**
 * text-wrap-style の balance・pretty で、段落の行を切り直す (CSS Text 4 §5.4)。lines・states は、行の長さ L で 1 行ずつ先から切り出した結果。
 * 強制改行で区切った組ごとに扱う (§5.4 の balance: 強制改行で区切った組ごとに、別々に釣り合わせる)。
 *  - balance: 組の行の数を変えずに、行の長さを狭めて切り直し、行の数の変わらない最も狭い長さで切った行にする (どの行も同じ長さで
 *    切るので、行末の空きがそろう。§5.4: 行ごとの残りの空きがそろうように改行の位置を選ぶ)。
 *    行の数は変えない (5 行以下は変えてはならない)。行が 10 を超える組は auto のまま
 *  - pretty (avoid-short-last-line も): ふつうは段落全体で行を分ける (totalFit)。行が PRETTY_TOTAL_FIT_MAX_LINES を超える段落だけ、
 *    ここで、組の最後の行が短すぎる (行の長さの 1/4 未満) なら、終わりの 4 行を、行の長さを少しずつ狭めて切り直し、
 *    行の数を変えずに最後の行が 1/4 以上になる最も広い長さで切った行にする (§5.4 は方法を決めず、
 *    処理系に任せている。狭めるのは 3/4 まで。見つからなければ auto のまま)
 * 切り直した行も、行の長さ L の行として置く (揃え・両端揃えは L で行う。§5.4: 残りの空きは、両端揃えで調整する前の空き)。
 * 字の改行の機会・禁則・追込み・ぶら下げ・分綴は、どの行も breakOne の決まりのまま (切る長さが変わるだけ)。ただし、短い長さで切って
 * ぶら下げた字が長さ L に収まる行は、ぶら下げずに行の中に入れる (settleHang)
 */
function rewrap(ctx: BreakContext, L: number, lines: RawLine[], states: BreakState[], wrap: WrapStyle): RawLine[] {
  const out: RawLine[] = [];
  const st = wrap.st;
  // 組 (強制改行で終わる行・段落の最後の行で区切る) の、最初の行の番号
  let g = 0;
  while (g < lines.length) {
    let e = g;
    while (e < lines.length - 1 && !lines[e].last) e++;
    // 組は lines[g..e]。組の次の行の始まり (組の切り出しを止める所)
    const stop = e + 1 < states.length ? states[e + 1].start : ctx.atoms.length;
    const group = lines.slice(g, e + 1);
    const n = group.length;
    let chosen: RawLine[] | undefined;
    // 行の長さ L で収まらない行 (長い語のはみ出し) のある組は、切り直さない
    const fitsAll = (ls: RawLine[], W: number) => ls.every((l) => lineFitLength(l, W, st) !== undefined);
    // リーダーのある行 (目次など) は、リーダーが空きを埋めるので、切り直さない
    const plain = (ls: RawLine[]) => !ls.some((l) => l.items.some((a) => a.kind === 'leader'));
    if (n >= 2) {
      if (wrap.style === 'balance' && n <= BALANCE_MAX_LINES && plain(group) && fitsAll(group, L)) {
        const tryW = (W: number) => {
          const ls = breakRun(ctx, states[g], () => W, stop);
          return ls.length === n && fitsAll(ls, W) ? ls : undefined;
        };
        let lo = 0;
        let hi = L;
        let best: RawLine[] | undefined;
        // 行の長さの二分探し (0.25pt まで)。行の数が変わる (または行に収まらない) 長さは、狭すぎる
        for (let it = 0; it < 24 && hi - lo > 0.25; it++) {
          const mid = (lo + hi) / 2;
          const ls = tryW(mid);
          if (ls) {
            hi = mid;
            best = ls;
          } else lo = mid;
        }
        chosen = best && settleGroup(best, L, st, group[n - 1].last);
      } else if (wrap.style === 'pretty') {
        const tailLen = (ls: RawLine[]) => lineFitLength(ls[ls.length - 1], L, st) ?? L;
        const k = Math.min(PRETTY_TAIL_LINES, n);
        const tail = group.slice(n - k);
        if (tailLen(group) < L * PRETTY_SHORT_RATIO && plain(tail) && fitsAll(tail, L)) {
          const s = states[g + n - k];
          const step = Math.max(st.fontSize / 4, 0.25, (L * (1 - PRETTY_MIN_WIDTH_RATIO)) / PRETTY_MAX_TRIALS);
          // 3/4 の長さちょうども試す (step を足し引きした誤差で、ちょうどの所がわずかに下回って試されないことがある)
          for (let W = L - step; W >= L * PRETTY_MIN_WIDTH_RATIO - step * 1e-6; W -= step) {
            const ls = breakRun(ctx, s, () => W, stop);
            if (ls.length !== k || !fitsAll(ls, W)) continue;
            if (tailLen(ls) >= L * PRETTY_SHORT_RATIO) {
              chosen = [...group.slice(0, n - k), ...settleGroup(ls, L, st, group[n - 1].last)];
              break;
            }
          }
        }
      }
    }
    pushAll(out, chosen ?? group);
    g = e + 1;
  }
  return out;
}

/** pretty を段落全体で行を分ける方式 (totalFit) で組む、段落の行の数の上限 (1 行ずつ先から決めたときの数。超えたら rewrap の終わりの数行の切り直し) */
const PRETTY_TOTAL_FIT_MAX_LINES = 100;
/** totalFit: 両端揃え・行末の空きを広げてよい量 (和字などの字間 1 か所あたり、字の大きさに対する比) */
const TF_CJK_STRETCH = 0.25;
/** totalFit: 欧文の語間を広げてよい量 (空白の幅に対する比。TeX の語間の伸びと同じ 1/2) */
export const TF_SPACE_STRETCH = 0.5;
/** totalFit: 追い出す側の候補の数 */
const TF_SHORTER = 2;
/** totalFit: 行ごとの重み・分綴した行の重み・続けて分綴した行の重み (TeX の \linepenalty・\hyphenpenalty・\doublehyphendemerits の考え方) */
const TF_LINE_PENALTY = 10;
const TF_HYPHEN_PENALTY = 50;
const TF_DOUBLE_HYPHEN = 3000;
/** totalFit: 悪さの上限 (はみ出す行・広げられない行) */
const TF_MAX_BADNESS = 10000;

/**
 * 行の空きの悪さ (totalFit と組版の検品の報告で同じ式): 100 × (空き / 広げてよい量)^3 (TeX の badness の考え方)。
 * 広げてよい量が無いのに空きがあれば、上限に近い値 (比 10)
 */
export function stretchBadness(free: number, stretch: number): number {
  const r = stretch > 0 ? free / stretch : free > FIT_EPS ? 10 : 0;
  return Math.min(100 * r * r * r, TF_MAX_BADNESS);
}
/**
 * totalFit: 行の番号ごとに残す行頭の数。調べる行頭の数は、行の番号 (1 行ずつ先から決めた行の数の 2 倍まで) × この数で抑えられ、
 * totalFit に入る段落 (PRETTY_TOTAL_FIT_MAX_LINES 行まで) では、2 × 100 × 6 = 1,200 個まで (行頭ごとに切り出す候補は 5 本まで)
 */
const TF_BEAM = 6;

/** 行の字の自然な長さ (詰めも広げもしない。字下げを含む) */
function lineNatural(raw: RawLine, st: ResolvedStyle): number {
  const pl = positionLine(raw, 1e7, { ...st, textAlign: 'start', textAlignLast: 'start' });
  return raw.indent + (raw.endIndent ?? 0) + pl.widths.reduce((a, b) => a + b, 0);
}

/** 行の空きを広げてよい量の合計 (字間ごとに、欧文の語間は空白の幅の 1/2、ほかの広げられる字間は字の大きさの 1/4) */
function lineStretch(raw: RawLine): number {
  const items = raw.items;
  let t = 0;
  for (let k = 0; k + 1 < items.length; k++) {
    const a = items[k];
    if (!stretchable(a, items[k + 1])) continue;
    t += a.isSpace ? a.advance * TF_SPACE_STRETCH : a.st.fontSize * TF_CJK_STRETCH;
  }
  return t;
}

/**
 * 段落全体で行を分ける (text-wrap-style: pretty。CSS Text 4 §5.4: 速さより組みの良さを重んじ、
 * 改行の位置は幾つもの行を見て決める)。Knuth–Plass の型: 行ごとの悪さ (badness) から決めた重み (demerits) の和が
 * 小さい分け方を、行の番号ごとに軽い行頭を TF_BEAM 個残して探す (行頭ごとに最も軽い道を残す動的計画法を、幅を限って行う)。
 * 行の候補は、breakOne が長さを変えて切った行 (禁則・追込みの段階・ぶら下げ・分綴・枠の空き・最後の行の端のずらしは breakOne の決まりのまま):
 *  - 長さ L の行 (1 行ずつ先から決める型と同じ行)
 *  - その行の字を詰めきっても入らない長さで切った行 (追い出した行。TF_SHORTER 個まで)
 *  - 1 行の詰めの上限 (squeezeCap。アンテナハウス互換の二分) を超えれば入る行 (追い込んだ行。上限のある書式だけ。超えた分の詰めは squeezeMax で許す)
 * 悪さは 100 × 比の 3 乗 (比 = 収まらない分 / 詰めてよい量、または空き / 広げてよい量 (lineStretch))。重みは (行の重み + 悪さ)^2 に、
 * 分綴した行と、続けて分綴した行の重みを足す。最後の行 (強制改行で終わる行も) の空きは悪さに数えないが、行の長さの 1/4 より短い行は
 * 悪さ 100 とする (avoid-short-last-line: “avoid excessively short last lines”)。両端揃えで組まない行も、行末の空きを同じに測る (行の長さのそろい)。
 * 行の数は、1 行ずつ先から決めた行の数を超えない分け方から選ぶ
 * 調べる行頭の数は、TF_BEAM の幅で抑える (段落の行の数に比例する)
 */
function totalFit(ctx: BreakContext, L: number, lines: RawLine[], st: ResolvedStyle): RawLine[] {
  const n = ctx.atoms.length;
  if (lines.length < 2) return lines;
  type Node = { s: BreakState; cost: number; prev?: Node; line?: RawLine };
  const one = (s: BreakState, W: number) => {
    const after = { ...s };
    const ls = breakRun(ctx, s, () => W, n, undefined, 1, after);
    return ls.length ? { line: ls[0], after } : undefined;
  };
  const badness = (raw: RawLine): number | undefined => {
    if (raw.items.some((a) => a.kind === 'leader')) return 0;
    const nat = lineNatural(raw, st);
    if (nat > L + FIT_EPS) {
      const need = nat - L;
      // 詰めの上限を超えて詰める (squeezeMax の無い) 行は、収まらない
      if (raw.squeezeMax === undefined && need > lineSqueezable(raw.items, raw.last, true) + FIT_EPS) return undefined;
      const cap = lineSqueezable(raw.items, raw.last, false);
      if (need > cap + FIT_EPS) return undefined;
      const r = cap > 0 ? need / cap : 1;
      return Math.min(100 * r * r * r, TF_MAX_BADNESS);
    }
    const free = L - nat;
    if (raw.last) return nat - raw.indent < L * PRETTY_SHORT_RATIO ? 100 : 0;
    return stretchBadness(free, lineStretch(raw));
  };
  // 行の番号ごとに、行頭を広げる。次の行の行頭は、重みの軽いものから TF_BEAM 個だけ残す (和文は字ごとに行頭がありうるので、
  // 残さないと行頭の数が行の数の何倍にも膨らむ)。同じ行頭に来た道は、軽いほうだけ残す
  let layer: Node[] = [{ s: { start: 0, first: true, afterForced: false, run: 0 }, cost: 0 }];
  const finals: Node[] = [];
  for (let depth = 0; layer.length && depth <= lines.length * 2; depth++) {
    const next = new Map<number, Node>();
    for (const node of layer) {
      const at = node.s.start;
      if (at >= n) {
        finals.push(node);
        continue;
      }
      const g = one(node.s, L);
      if (!g) continue;
      const cands = [g];
      // 追い出した候補: 前の候補の字を詰めきっても入らない長さで切る。ぶら下げた字が長さ L に収まる行は、ぶら下げずに入れる (settleHang)。
      // それでもぶら下げる行 (短く切って字間を空けたうえで、句読点を行の外へ出す行) は、候補にしない (ぶら下げは、ベタで満ちた行で
      // 収まらない句読点に使う: JLREQ §3.8.1。前は、その行を多く選んだ)
      let prev = g;
      for (let k = 0; k < TF_SHORTER; k++) {
        const minLen = lineNatural(prev.line, st) - lineSqueezable(prev.line.items, prev.line.last, true);
        if (!(minLen > st.fontSize * 2)) break;
        const c = one(node.s, minLen - 0.01);
        if (!c || c.after.start >= prev.after.start || c.after.start <= at) break;
        prev = c;
        c.line = settleHang(c.line, L, st, c.after.start >= n);
        if (!c.line.hang) cands.push(c);
      }
      // 追い込んだ候補: 1 行の詰めの上限を超えれば入る行 (上限のある書式だけ)
      if (Number.isFinite(squeezeCap(g.line.items)))
        for (const extra of [0.5, 1]) {
          const c = one(node.s, L + extra * st.fontSize);
          if (!c || c.line.hang || c.after.start <= g.after.start || cands.some((x) => x.after.start === c.after.start)) continue;
          const need = lineNatural(c.line, st) - L;
          if (need > lineSqueezable(c.line.items, c.line.last, false) + FIT_EPS) continue;
          c.line.squeezeMax = need + FIT_EPS;
          cands.push(c);
        }
      for (const c of cands) {
        // 長さ L の行 (g) は、ほかに手が無いときの行として、はみ出しても採れる (長い語・折り返さない字)
        const b = badness(c.line) ?? (c === g ? TF_MAX_BADNESS : undefined);
        if (b === undefined) continue;
        let d = (TF_LINE_PENALTY + b) ** 2;
        if (c.line.hyphenated) d += TF_HYPHEN_PENALTY ** 2 + (node.line?.hyphenated ? TF_DOUBLE_HYPHEN : 0);
        const to = c.after.start;
        const cur = next.get(to);
        if (!cur || node.cost + d < cur.cost) next.set(to, { s: c.after, cost: node.cost + d, prev: node, line: c.line });
      }
    }
    layer = [...next.values()].sort((a, b) => a.cost - b.cost || b.s.start - a.s.start).slice(0, TF_BEAM);
  }
  // 行の数は、1 行ずつ先から決めた行の数 (lines) を超えない分け方から選ぶ (超えるものしか無ければ、1 行ずつの結果のまま)。
  // CSS Text 4 §5.4 の pretty は、行の分け方の良さを優先してよいとするだけで、行を増やしてよいかは決めていない。
  // 和文の段落は、追込み (句読点のアキを詰めて行に収める。JLREQ §3.8.2) の行の悪さが、行 1 本の重みより重いので、
  // 追込みを避けて行を 1 本足す分け方を選び、段落ごとに 1 行ほど長くなった。組んだ分量が増えないことを優先する
  const linesOf = (x: Node) => {
    let k = 0;
    for (let y: Node | undefined = x; y?.line; y = y.prev) k++;
    return k;
  };
  const end = finals.filter((v) => linesOf(v) <= lines.length).reduce<Node | undefined>((m, v) => (!m || v.cost < m.cost ? v : m), undefined);
  if (!end) return lines;
  const out: RawLine[] = [];
  for (let x: Node | undefined = end; x?.line; x = x.prev) out.push(x.line);
  return out.reverse();
}

/**
 * 行に切り分ける。firstIndent は 1 行目の字下げ。st を渡すと、行ごとの字下げを lineIndent で決める
 * (first: この並びの 1 行目が要素の最初の行か)。wrap を渡すと、text-wrap-style の balance・pretty で切り直す (rewrap・totalFit)
 */
export function breakLines(atoms: Atom[], L: number, firstIndent: number, hangingDefault: boolean, indentOf?: BreakContext['indentOf'], lim?: HyphenLimits, wm?: WritingMode, wrap?: WrapStyle): RawLine[] {
  if (atoms[0]) atoms[0].paraStart = true;
  const ctx: BreakContext = { atoms, firstIndent, hangingDefault, indentOf, lim, wm };
  const states: BreakState[] | undefined = wrap ? [] : undefined;
  const lines = breakRun(ctx, { start: 0, first: true, afterForced: false, run: 0 }, () => L, atoms.length, states);
  // pretty: 行の数が上限までの段落は、段落全体で行を分ける (totalFit)。超える段落は、終わりの数行だけ切り直す (rewrap)
  if (wrap?.style === 'pretty' && lines.length <= PRETTY_TOTAL_FIT_MAX_LINES) return totalFit(ctx, L, lines, wrap.st);
  const out = wrap?.style ? rewrap(ctx, L, lines, states!, wrap) : lines;
  // 段落の最後の行の 1 語を避ける (pretty は、上で最後の行の短さを避けている)。balance で切り直した組は、そのまま
  return wrap?.avoidWidow && wrap.style !== 'pretty' && out === lines ? avoidWidowLines(ctx, L, lines, states!, wrap.st) : out;
}

/** 閉じ括弧・句読点 (UAX #14 の CL・CP に当たる字と、’ ”)。和文の最後の行の字に数えない (axf:avoid-widow-words-cjk-punctuation) */
const WIDOW_PUNCT = /[\p{Pe}\u3001\u3002\uff0c\uff0e\uff61\uff64\u2019\u201d]/u;
const WIDOW_CJK = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\u3000-\u303f\uff00-\uffef]/u;

/**
 * 段落の最後の行が短すぎるか (avoidWidowWords): 長さの指定があれば、最後の行の中身がその長さに満たない。無ければ、欧文の行は 1 語、
 * 和文の行 (和字を含む行) は 1 文字 (avoidWidowPunctuation のときは、閉じ括弧・句読点と指定の字を数えない)
 */
function widowLine(raw: RawLine, L: number, st: ResolvedStyle, byLength = true): boolean {
  const aw = st.avoidWidowWords;
  if (!aw) return false;
  const min = byLength ? (aw.minLength ?? (aw.minRatio !== undefined ? aw.minRatio * L : undefined)) : undefined;
  if (min !== undefined) {
    const len = lineFitLength(raw, L, st);
    return len !== undefined && len - raw.indent < min - FIT_EPS;
  }
  const items = raw.items.filter((a) => a.kind !== 'break' && !a.idMark && !a.staticMark);
  const text = items.map((a) => (a.isSpace ? ' ' : (a.cluster ?? a.first))).join('');
  if (WIDOW_CJK.test(text)) {
    const p = st.avoidWidowPunctuation;
    const skip = (a: Atom) => a.isSpace || (!!p && (WIDOW_PUNCT.test(a.first) || (!!p.extra && p.extra.includes(a.first))));
    return items.filter((a) => !skip(a)).length === 1;
  }
  // 欧文: 空白で区切った語の数 (語の途中で分けた atom は、空白の無い並びで 1 語)
  let words = 0;
  let inWord = false;
  for (const a of items) {
    if (a.isSpace) inWord = false;
    else if (!inWord) {
      inWord = true;
      words++;
    }
  }
  return words === 1;
}

/**
 * 段落の最後の行の 1 語を避ける (アンテナハウスの拡張 axf:avoid-widow-words。lines・states は、行の長さ L で 1 行ずつ先から切り出した結果)。
 * 強制改行で区切った組ごとに、最後の行が短すぎれば (widowLine):
 *  1. 追い込み: 最後の 2 行を 1 行に切り直し、詰めてよい量 (追込みの約物のアキ・語間) で長さ L に収まれば、それにする
 *     (アンテナハウスの見本の説明: 1 語だけにならないように追い込む)
 *  2. 入らなければ、追い出し: 組の終わりの 4 行を、行の長さを少しずつ狭めて (3/4 まで) 切り直し、行の数を変えずに最後の行が短すぎない
 *     最も広い長さで切った行にする (pretty の切り直しと同じ形)
 * 長さ・パーセント値の指定は、組の全部の行を狭め、行を 1 本まで増やしてよいとして 2 を試し、届かなければ 1 語・1 文字の決まりで 1・2 を行う
 * (アンテナハウスの説明では、長さの指定は段落全体で行を分ける組み方 (axf:line-break="bpil") のときだけ効く。Kumiori はその組み方を持たない)。
 * どれも見つからなければ、そのまま
 */
function avoidWidowLines(ctx: BreakContext, L: number, lines: RawLine[], states: BreakState[], st: ResolvedStyle): RawLine[] {
  const out: RawLine[] = [];
  let g = 0;
  while (g < lines.length) {
    let e = g;
    while (e < lines.length - 1 && !lines[e].last) e++;
    const stop = e + 1 < states.length ? states[e + 1].start : ctx.atoms.length;
    const group = lines.slice(g, e + 1);
    const n = group.length;
    const fitsAll = (ls: RawLine[], W: number) => ls.every((l) => lineFitLength(l, W, st) !== undefined);
    const plain = !group.some((l) => l.items.some((a) => a.kind === 'leader'));
    const aw = st.avoidWidowWords || {};
    const hasLength = aw.minLength !== undefined || aw.minRatio !== undefined;
    /** 最後の行が短すぎなければ切り直す (byLength: 長さの指定で見るか。false なら 1 語・1 文字の決まり) */
    const fix = (byLength: boolean): RawLine[] | undefined => {
      if (!(n >= 2 && plain && widowLine(group[n - 1], L, st, byLength) && fitsAll(group, L))) return undefined;
      // 1. 追い込み (長さで見ないとき): 最後の 2 行を、長さを広げて 1 行に切り出し、詰めて L に収まるか
      if (!byLength) {
        const s = states[g + n - 2];
        for (const extra of [0.25, 0.5, 1, 2]) {
          const after = { ...s };
          const ls = breakRun(ctx, s, () => L + extra * st.fontSize, stop, undefined, 1, after);
          if (ls.length !== 1 || after.start < stop || ls[0].hang) continue;
          const need = lineNatural(ls[0], st) - L;
          if (need > lineSqueezable(ls[0].items, true, false) + FIT_EPS) break;
          const line: RawLine = { ...ls[0], last: group[n - 1].last };
          if (need > FIT_EPS) line.squeezeMax = need + FIT_EPS;
          if (lineFitLength(line, L, st) === undefined) break;
          return [...group.slice(0, n - 2), line];
        }
      }
      // 2. 追い出し: 終わりの数行を狭めて切り直す。長さで見るときは、終わりの数行だけでは届かないことが多いので、組の全部の行を狭め
      // (行の数の上限は pretty の段落全体の組み方と同じ)、行を 1 本まで増やしてよい (最後の行に、指定の長さの中身を残す)
      const k = byLength && n <= PRETTY_TOTAL_FIT_MAX_LINES ? n : Math.min(PRETTY_TAIL_LINES, n);
      const grow = byLength ? 1 : 0;
      const s = states[g + n - k];
      const step = Math.max(st.fontSize / 4, 0.25, (L * (1 - PRETTY_MIN_WIDTH_RATIO)) / PRETTY_MAX_TRIALS);
      for (let W = L - step; W >= L * PRETTY_MIN_WIDTH_RATIO - step * 1e-6; W -= step) {
        const ls = breakRun(ctx, s, () => W, stop);
        if (ls.length < k || ls.length > k + grow || !fitsAll(ls, W)) continue;
        if (!widowLine(ls[ls.length - 1], L, st, byLength)) return [...group.slice(0, n - k), ...settleGroup(ls, L, st, group[n - 1].last)];
      }
      return undefined;
    };
    // 長さの指定が届かなければ (アンテナハウスの説明では、長さの指定は段落全体で行を分ける組み方 (bpil) のときだけ効く)、1 語・1 文字の決まりで直す
    const chosen = (hasLength ? fix(true) : undefined) ?? fix(false);
    pushAll(out, chosen ?? group);
    g = e + 1;
  }
  return out;
}

// ───────────────────────── 行内配置 ─────────────────────────

export interface PositionedLine {
  raw: RawLine;
  offsets: number[];
  /** 各 atom の実際の送り長さ (leader は行の余白を吸収して伸縮する) */
  widths: number[];
  hangOffset?: number;
  contentLength: number;
  /** ルビの atom ごとの、実際に前後の字へ掛けた長さ [前, 後ろ] */
  overhang?: Array<number[] | undefined>;
  /** 右から左へ並べた行 (mirrorLine 済み) */
  rtl?: boolean;
  /** 追い込みで字面をずらす量 (始め括弧類を前へ) */
  shrinkDx?: number[];
}

/** 右から左の字・双方向の制御を含みうる字 (これが無い左から右の段落は、並べ替えない) */
const MAYBE_BIDI = /[\u0590-\u08FF\u200F\u202A-\u202E\u2066-\u2069\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

/**
 * 段落の atom に、双方向の埋め込みの深さを付ける (UAX #9 の段落の処理。段落の向きは direction)。
 * 字の atom は先頭の字の性質、空白はその字、箱・ルビ・縦中横・リーダーは U+FFFC (ON)、強制改行は U+2028 (WS) として扱う。
 * 右から左の深さの、鏡像のある字 (括弧など) は鏡像の字にする (L4)。
 * 左から右の段落で右から左の字が無ければ、何もしない (false)
 */
export function markBidi(atoms: Atom[], rtl: boolean, m: Measurer, wm: WritingMode, unicodeBidi?: Atom['st']['unicodeBidi']): boolean {
  const override = unicodeBidi === 'bidi-override' || unicodeBidi === 'isolate-override';
  const plaintext = unicodeBidi === 'plaintext';
  if (!rtl && !override && !plaintext && !atoms.some((a) => a.bidiOpen || (a.kind === 'glyph' && MAYBE_BIDI.test(a.first)))) return false;
  // 字の並び: atom ごとに、前の制御文字・字 (先頭の字)・後ろの制御文字。block の上書きは、全体を LRO/RLO … PDF で囲む
  const cps: number[] = [];
  const at: number[] = [];
  if (override) cps.push(rtl ? 0x202e : 0x202d);
  for (const a of atoms) {
    if (a.bidiOpen) cps.push(...a.bidiOpen);
    at.push(cps.length);
    cps.push(a.kind === 'glyph' ? (a.first.codePointAt(0) ?? 0xfffc) : a.kind === 'break' ? 0x2028 : 0xfffc);
    if (a.bidiClose) cps.push(...a.bidiClose);
  }
  if (override) cps.push(0x202c);
  // plaintext の段落の向きは、最初の強い字で決める (P2・P3。Writing Modes 3 §2.2)
  const p = resolveLevels(cps, plaintext ? 'auto' : rtl ? 'rtl' : 'ltr');
  atoms.forEach((a, k0) => {
    const k = at[k0];
    a.bidiLevel = p.levels[k];
    a.bidiPara = p.level;
    const c = p.types[k];
    if (c === 'S' || c === 'B') a.bidiReset = 2;
    else if (c === 'WS' || c === 'LRI' || c === 'RLI' || c === 'FSI' || c === 'PDI' || c === 'BN' || c === 'LRE' || c === 'RLE' || c === 'LRO' || c === 'RLO' || c === 'PDF') a.bidiReset = 1;
    // L4: 右から左の深さでは、鏡像の字の形を使う
    if (a.kind === 'glyph' && p.levels[k] % 2 && a.g && [...a.first].length === 1) {
      const mc = mirrorChar(cps[k]);
      if (mc !== undefined) {
        const ch = String.fromCodePoint(mc);
        const st = a.st;
        const rs = { fontFamily: st.fontFamily, fontWeight: st.fontWeight, fontSize: st.fontSize, stretch: st.fontStretch, features: st.fontFeatures, orientation: st.textOrientation };
        // 字の単位 (基底の字 + 結合文字) は、基底の字だけを鏡像の字に替える (結合文字は残す)
        if (a.cluster) a.cluster = ch + a.cluster.slice(a.first.length);
        const g = a.cluster ? m.clusterGlyph(a.cluster, rs, wm) : m.glyph(ch, rs, wm);
        // 字間・語間 (letter-spacing・word-spacing) は元の字の送りに足してあるので、鏡像の字にも同じだけ足す (送りの差は字形の分だけ)
        const spacing = a.g.spacing ?? 0;
        if (spacing) {
          g.advance += spacing;
          g.spacing = spacing;
        }
        a.advance += g.advance - a.g.advance;
        a.g = g;
        a.first = ch;
        a.last = ch;
      }
    }
  });
  return true;
}

/**
 * 行の字を、双方向の深さ (markBidi) に従って左から右へ並べ直す (UAX #9 の L1・L2)。
 * 右から左の段落 (rtl) は、左から右で求めた位置を行の幅 L の中で左右反転してから並べる。
 * 並べ直しでは、論理の順で隣り合う字の間の空き (両端揃えの空きなど) を、そのまま保つ
 */
/**
 * CSS の text-autospace のアキを、双方向の並べ替えの後の見た目の境目に置く (CSS Text 4 §8.4.2: アキは並べ替えの後に入れる)。
 * adjustJapaneseSpacing は論理の順の前の字 a の後ろ (送りの右) に足すが、右から左の字 (ヘブライ文字・アラビア文字など。§8.4.1 の
 * non-ideographic letters) との境目では、そこは見た目の境目でない。深さの違う 2 つの字の並びの境目は、深さの低い側の字の端にあるので
 * (高い側の並びは、低い側の並びの中に 1 つの塊として置かれる)、アキを深さの低い側の字に移す (同じ深さなら a のまま):
 *  - a に置くとき: a の論理の後ろ。左から右の字は右、右から左の字は左 (字形を右へずらす)
 *  - b に置くとき: b の論理の前。左から右の字は左 (字形を右へずらす)、右から左の字は右。行頭に来たら捨てる (lsLead と同じ扱い)
 * markBidi の後に呼ぶ。双方向の深さの無い段落 (左から右の字だけ) では何もしない
 */
export function placeAutospaceBidi(atoms: Atom[]): void {
  for (let k = 0; k + 1 < atoms.length; k++) {
    const a = atoms[k];
    const s = a.autospaceAfter;
    if (!s) continue;
    const b = atoms[k + 1];
    const la = a.bidiLevel ?? 0;
    const lb = b.bidiLevel ?? la;
    if (la % 2 === 0 && lb >= la) continue;
    if (lb < la) {
      // b に移す (b の論理の前)
      a.advance -= s;
      a.trail = (a.trail ?? 0) - s;
      delete a.autospaceAfter;
      b.advance += s;
      if (lb % 2 === 0) b.dx = (b.dx ?? 0) + s;
      b.lsLead = (b.lsLead ?? 0) + s;
    } else {
      // a のまま (右から左の字の論理の後ろ = 見た目の左)
      a.dx = (a.dx ?? 0) + s;
    }
  }
}

export function reorderLine(pl: PositionedLine, L: number, rtl: boolean, paraLevel?: number) {
  const items = pl.raw.items;
  const n = items.length;
  if (!rtl && !items.some((a) => (a.bidiLevel ?? 0) > 0)) return;
  // 段落の深さ (plaintext の段落は最初の強い字で決めたもの。並べる位置の反転は direction で決める)
  const para = paraLevel ?? items.find((a) => a.bidiPara !== undefined)?.bidiPara ?? (rtl ? 1 : 0);
  const o = pl.offsets;
  const w = pl.widths;
  // 字ごとの深さ (L1: 区切りの字・その前の空白・行末の空白は段落の深さ)。深さの無い atom (分綴のハイフンなど) は前の字の深さ
  const lv: number[] = new Array(n);
  for (let k = 0; k < n; k++) lv[k] = items[k].bidiLevel ?? (k > 0 ? lv[k - 1] : para);
  let trailing = true;
  for (let k = n - 1; k >= 0; k--) {
    const r = items[k].bidiReset ?? (items[k].isSpace ? 1 : undefined);
    if (r === 2) {
      lv[k] = para;
      trailing = true;
    } else if (trailing && r === 1) lv[k] = para;
    else trailing = false;
  }
  const off = rtl ? o.map((x, k) => L - x - w[k]) : o.slice();
  // 最小・最大はループで取る (Math.min(...配列) は、要素を 1 つずつ引数に積むので、1 行に 12 万を超える字があるとスタックを使い切る)
  let x = n ? off.reduce((m, v) => (v < m ? v : m), Infinity) : 0;
  const order = visualOrder(lv);
  // 並びが変わらない左から右の行は、位置もそのまま
  if (!rtl && order.every((v, k) => v === k)) return;
  // 論理の順で k と k + 1 の間の空き
  const gap = (k: number) => (k + 1 < n ? o[k + 1] - (o[k] + w[k]) : 0);
  for (let v = 0; v < n; v++) {
    const a = order[v];
    off[a] = x;
    const b = order[v + 1];
    x += w[a] + (b === undefined ? 0 : Math.abs(a - b) === 1 ? gap(Math.min(a, b)) : gap(a));
  }
  pl.offsets = off;
  if (rtl) {
    if (pl.hangOffset !== undefined && pl.raw.hang) pl.hangOffset = L - pl.hangOffset - pl.raw.hang.advance;
    pl.rtl = true;
  }
}

/**
 * 両端揃えで配った字間の空き (gaps[k] は items[k] と items[k + 1] の間) のうち、広げる上限 (wordSpaceStretchLimit) のある語間 (空白の後ろ) を
 * 上限までにし、超えた分を、上限の無い (まだ上限に届かない) 空きのある字間に、今の空きに比べて配り直す。
 * XSL 1.1 §7.17.8: word-spacing の <space> は、.minimum と .maximum が調整してよい範囲の両端
 * 配る先が無くなったら、残りは配らない (行の終わりに残る。§7.16.9 の justify は詰め物で埋めることを求めない)
 */
function capWordStretch(items: Atom[], gaps: number[]): number[] {
  const out = gaps.slice();
  const cap = (k: number): number | undefined => {
    const a = items[k];
    const l = a.kind === 'glyph' && a.first === ' ' ? a.st.wordSpaceStretchLimit : undefined;
    return typeof l === 'number' ? Math.max(l, 0) : undefined;
  };
  const capped = new Set<number>();
  for (let round = 0; round < out.length + 1; round++) {
    let over = 0;
    out.forEach((g, k) => {
      const c = cap(k);
      if (c !== undefined && g > c + EPS) {
        over += g - c;
        out[k] = c;
        capped.add(k);
      }
    });
    if (over <= EPS) break;
    const open = out.map((g, k) => (g > EPS && !capped.has(k) ? k : -1)).filter((k) => k >= 0);
    const total = open.reduce((t, k) => t + out[k], 0);
    if (total <= EPS) break;
    for (const k of open) out[k] += (over * out[k]) / total;
  }
  return out;
}

function stretchable(a: Atom, b: Atom): boolean {
  if (a.isSpace) return true;
  // 同じ熟語の熟語ルビの親文字の間は、行の調整で空けない (JLREQ §3.3.7)
  if (a.jukugo !== undefined && a.jukugo === b.jukugo) return false;
  // 欧文どうしの間は、分割できても (ハイフン・スラッシュの後ろなど) 広げない。CSS Text 3 §7.1: 欧文の両端揃えで広げるのは
  // 語の区切り (空白) だけ。字間を広げるのは、和字 (漢字・仮名・ハングルと和文の約物) の前後
  if (!isCjkJustify(a.last) && !isCjkJustify(b.first)) return false;
  // アンテナハウス互換: 約物の前後も空ける (改行できない字間でも。見本の PDF: CSS-Print 第 4 版は「き、」「す。」・括弧の前後も空ける)。
  // 分離禁止の字の並び (…… ‥‥ ―― —— の同じ字の間。JLREQ §3.1.10) は空けない
  if (a.st.justifyPunctuationAh) return !(a.last === b.first && INSEPARABLE_REPEAT.has(a.last));
  // JLREQ §3.1.11: 括弧類・句読点・中点類・区切り約物・ハイフン類・和字間隔 (全角の空白) の前後は、行の調整で字間を空けない
  if (noExpandPunct(a.last) || noExpandPunct(b.first) || a.koDot || b.koDot) return false;
  return canBreakAtoms(a, b);
}

/**
 * text-justify: inter-character (CSS Text 3 §6.4) で空きを配る字間: 隣り合う字の単位 (typographic character unit) の間のすべて。
 * ただし、つなげて書く用字 (アラビア文字・シリア文字・モンゴル文字・ンコ文字など) どうしの間は空けない (§6.4・§8.2: 字間を空けると、
 * 字のつながりが切れる。つながる用字の字は letter-spacing でも空けない)。同じ熟語の熟語ルビの親文字の間も空けない (JLREQ §3.3.7)
 */
function interCharacter(a: Atom, b: Atom): boolean {
  if (a.jukugo !== undefined && a.jukugo === b.jukugo) return false;
  return !(CURSIVE.test(a.last) && CURSIVE.test(b.first));
}
/** つなげて書く用字の字 (Arabic・Syriac・Thaana の一部・NKo・Mandaic・Mongolian・Arabic Supplement/Extended・表示形) */
const CURSIVE = /^[\u0600-\u06ff\u0700-\u074f\u0750-\u077f\u07c0-\u07ff\u0840-\u085f\u0860-\u08ff\u1800-\u18af\ufb50-\ufdff\ufe70-\ufeff]$/;

/** 分離禁止で、同じ字が続く間を空けない字 (JLREQ §3.1.10: 二倍ダーシ ――・二点リーダー ‥‥・三点リーダー ……) */
const INSEPARABLE_REPEAT = new Set(['\u2014', '\u2015', '\u2025', '\u2026']);

/**
 * JLREQ §3.1.11 で、行の調整で前後の字間を空けない字: 始め括弧類 (cl-01)・終わり括弧類 (cl-02)・ハイフン類 (cl-03)・区切り約物 (cl-04)・
 * 中点類 (cl-05)・句点類 (cl-06)・読点類 (cl-07)・和字間隔 (全角の空白)
 */
function noExpandPunct(ch: string): boolean {
  return isOpeningPunct(ch) || isClosingPunct(ch) || isMiddlePunct(ch) || /^[\u2010\u2013\u301c\u30a0？！‼⁇⁈⁉\u3000]$/u.test(ch);
}
/**
 * 空ける処理 (JLREQ §3.8.4 の優先順位): 行の余り free を、字間ごとに配る。
 *  a. 欧文間隔を、二分アキまで均等に空ける
 *  b. 和字と欧字・数字の間の四分アキ (和欧間) を、二分アキまで均等に空ける
 *  c. ほかの空けてよい字間 (分割してよい、和字の前後の字間) を、四分アキまで均等に空ける
 *  d. それでも余れば、a〜c の字間を均等に空ける
 * 「均等に」は文字サイズ比 (字の大きさに比例して配る)
 */
function expandGaps(items: Atom[], free: number): number[] {
  const n = items.length;
  const gaps = new Array<number>(n).fill(0);
  type Slot = { k: number; cap: number; level: 0 | 1 | 2; fs: number };
  const slots: Slot[] = [];
  for (let k = 0; k + 1 < n; k++) {
    const a = items[k];
    if (!stretchable(a, items[k + 1])) continue;
    const fs = a.st.fontSize;
    if (a.isSpace) slots.push({ k, level: 0, fs, cap: Math.max(fs / 2 - (a.advance - (a.lsLead ?? 0) - (a.lsTrail ?? 0)), 0) });
    else if (a.trail) slots.push({ k, level: 1, fs, cap: Math.max(fs / 2 - a.trail, 0) });
    else slots.push({ k, level: 2, fs, cap: fs / 4 });
  }
  let rest = free;
  for (const lv of [0, 1, 2] as const) {
    if (rest <= EPS) break;
    // 限界まで、字の大きさに比例して配る (限界に届いた字間を除いて、残りを配り直す)
    let active = slots.filter((s) => s.level === lv && s.cap > EPS);
    for (let pass = 0; pass < 8 && active.length && rest > EPS; pass++) {
      const sum = active.reduce((t, s) => t + s.fs, 0);
      const unit = rest / sum;
      const next: Slot[] = [];
      for (const s of active) {
        const room = s.cap - gaps[s.k];
        const add = Math.min(unit * s.fs, room);
        gaps[s.k] += add;
        rest -= add;
        if (room - add > EPS) next.push(s);
      }
      active = next;
    }
  }
  if (rest > EPS && slots.length) {
    const sum = slots.reduce((t, s) => t + s.fs, 0);
    for (const s of slots) gaps[s.k] += (rest * s.fs) / sum;
  }
  return gaps;
}

/** 字間で両端揃えする字 (漢字・仮名・ハングルと、和文の約物・全角形) */
function isCjkJustify(ch: string): boolean {
  return isCjkLetter(ch) || /[\u3000-\u303f\uff00-\uffef\u30fb\u2e80-\u2fff]/u.test(ch);
}
function isCjkLetter(ch: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(ch);
}

/** leader に余白 free を等分配する (各 leader の min/max でクランプし、残りを再配分) */
function fillLeaders(items: Atom[], widths: number[], free: number) {
  const idx = items.map((a, k) => (a.kind === 'leader' ? k : -1)).filter((k) => k >= 0);
  let remaining = free;
  let active = idx.slice();
  for (let pass = 0; pass < 4 && active.length && Math.abs(remaining) > EPS; pass++) {
    const share = remaining / active.length;
    const next: number[] = [];
    for (const k of active) {
      const ld = items[k].leader!;
      const want = widths[k] + share;
      const w = Math.min(Math.max(want, ld.min), ld.max);
      remaining -= w - widths[k];
      widths[k] = w;
      if (w > ld.min + EPS && w < ld.max - EPS) next.push(k);
    }
    active = next;
  }
}

/** measureNoJustify: 中身の幅を測る組版の行を、両端揃えで広げない (CSS の文書。XSL-FO の文書は、これまでどおり広げる) */
export function positionLine(raw: RawLine, L: number, style: ResolvedStyle, measureNoJustify = true): PositionedLine {
  const items = raw.items;
  // 残したタブの送りを、この行の始まりからの位置で決め直す (行を分けた後の試し組みで、別の行として測った値が残らないように)
  if (items.some((t) => t.tab)) resolveLineTabs(items, raw.indent);
  const avail = Math.max(L - raw.indent - (raw.endIndent ?? 0), 0);
  const widths = items.map((t) => t.advance);
  // 行頭・行末のルビは、行の外の字には掛けない (はみ出し分を送りへ戻す)
  // 行頭・行末の字 (絶対配置の箱の目印 staticMark は、幅 0 で行の字の位置に関わらないので飛ばす)
  let head = 0;
  while (head < items.length - 1 && items[head].staticMark) head++;
  let tail = items.length - 1;
  while (tail > 0 && items[tail].staticMark) tail--;
  const ov = items.map((t, k) => (t.ovL || t.ovR ? [k === head ? 0 : (t.ovL ?? 0), k === tail ? 0 : (t.ovR ?? 0)] : undefined));
  ov.forEach((o, k) => {
    if (o) widths[k] += (items[k].ovL ?? 0) - o[0] + (items[k].ovR ?? 0) - o[1];
  });
  // 行末の字の後ろの和欧間アキは捨てる
  if (tail >= 0 && items[tail].trail) widths[tail] -= items[tail].trail!;
  // letter-spacing の行頭・行末の分は捨てる (XSL §7.17.2: conditionality = discard)
  if (tail >= 0 && items[tail].lsTrail) widths[tail] -= items[tail].lsTrail!;
  // 行末の終わり括弧類・句読点の後ろのアキを捨てる (ぶら下げた行は、ぶら下げた字が行の外なので対象外)
  const endTrim = tail >= 0 && !raw.hang ? endTrimOf(items[tail]) : 0;
  if (endTrim) widths[tail] -= endTrim;
  const lsHead = items[head]?.lsLead ?? 0;
  if (lsHead) widths[head] -= lsHead;
  // 行頭の始め括弧類の前の二分アキを詰める (字面を前へ寄せる)
  const startTrim = startTrimOf(items[head]);
  if (startTrim) widths[head] -= startTrim;
  const hasLeader = items.some((t) => t.kind === 'leader');
  if (hasLeader) fillLeaders(items, widths, avail - widths.reduce((a, b) => a + b, 0));
  // 追込み: 行が溢れるときは、詰めてよい箇所を JLREQ §3.8.3 の順に、段階ごとに文字サイズ比で均等に詰める
  // (始め括弧類は字面を前へ寄せる)。ぶら下げた行は、ぶら下げた字が行の外なので、行末の約物として扱わない
  let shrinkDx: number[] | undefined;
  let over = widths.reduce((a, b) => a + b, 0) - avail;
  if (over > EPS) {
    const parts = items.map((a, k) => squeezeParts(a, k === tail && !raw.hang, k === head, raw.last));
    // 詰める量の合計は squeezeCap まで (アンテナハウス互換。上限を超えて追い込んだ行は、その量 (squeezeMax) まで)
    let left = Math.max(squeezeCap(items), raw.squeezeMax ?? 0);
    for (let lv = 0; lv < SQUEEZE_LEVELS && over > EPS && left > EPS; lv++) {
      const total = parts.reduce((t, p) => t + p[lv], 0);
      if (total <= EPS) continue;
      const r = Math.min(1, over / total, left / total);
      left -= total * r;
      items.forEach((a, k) => {
        const c = parts[k][lv] * r;
        if (!c) return;
        widths[k] -= c;
        if (lv === 4 && isOpeningPunct(a.first)) (shrinkDx ??= items.map(() => 0))[k] -= c;
        // 中点類は前後の四分アキを同じだけ詰めるので、字面を詰めた量の半分だけ前へ寄せる (字面を詰めた幅の中央に置く)
        else if ((lv === 2 || lv === 3) && middleAt(a, a.first)) (shrinkDx ??= items.map(() => 0))[k] -= c / 2;
      });
      over -= total * r;
    }
  }
  const width = widths.reduce((a, b) => a + b, 0);
  const offsets: number[] = [];
  let startOff = raw.indent;
  let gap = 0;
  /** 字間ごとの空き (JLREQ §3.8.4 で配ったとき)。gaps[k] は items[k] と items[k + 1] の間 */
  let gaps: number[] | undefined;
  const free = avail - width;
  // leader を含む行は leader が余白を吸収するので均等割付しない
  // 最終行は textAlignLast があればそれに従う (無ければ通常行と同じ揃え。ただし両端揃えは行わない)
  const align = raw.last && style.textAlignLast ? style.textAlignLast : style.textAlign;
  // 中身の幅を測る組版 (Atom.intrinsic) の行は、両端揃えで広げない: 揃え方は中身の幅に関わらない (CSS Sizing 3 §5.1・CSS Text 3 §7。
  // 測る行の長さ (max-content では非常に長い) まで広げると、text-align-last: justify・text-align: justify-all の行の長さが、
  // 置く場所いっぱいと数えられる)。中央・末尾の揃えは、もとから中身の長さ (contentLength) に入らない
  const measuring = measureNoJustify && items.some((a) => a.intrinsic);
  // text-justify (CSS Text 3 §6.4): none は両端揃えをしない (始めにそろえる)。inter-word は語間だけ、inter-character は字と字の間のすべてに、
  // 等しく配る。auto は下の決まり (欧文は語間、和字を含む行は JLREQ §3.8.4 の順)
  const tj = style.textJustify ?? 'auto';
  // 字間を長さで決めた (letter-spacing の .maximum が .optimum を超えない) 段落は、字間を広げず、語間 (空白の字) だけを広げて両端を揃える
  // (XSL 1.1 §7.17.2・§7.17.8: 両端揃えでは word-spacing を広げてよい。前は、両端揃えそのものをやめていた)
  const wordsOnly = !!style.fixedLetterSpacing && !((style.letterSpacingStretch ?? 0) > 0);
  const canStretch = tj === 'inter-word' || wordsOnly ? (a: Atom) => a.isSpace : tj === 'inter-character' ? interCharacter : stretchable;
  if (align === 'justify' && tj !== 'none' && !measuring && (!raw.last || style.textAlignLast === 'justify') && free > EPS && !hasLeader) {
    let slots = 0;
    for (let k = 0; k + 1 < items.length; k++) if (canStretch(items[k], items[k + 1])) slots++;
    if (slots > 0) gap = style.fixedLetterSpacing && !wordsOnly ? Math.min(free / slots, style.letterSpacingStretch ?? 0) : free / slots;
    // 和字を含む行は、空ける処理の順と限界 (JLREQ §3.8.4) で字間ごとに空ける。欧文だけの行は、語間に等しく配る (CSS Text 3 §7.1)
    if (tj === 'auto' && slots > 0 && !style.fixedLetterSpacing && items.some((a) => a.kind === 'glyph' && (isCjkJustify(a.first) || isCjkJustify(a.last)))) {
      gaps = expandGaps(items, free);
      gap = 0;
    }
  } else if (align === 'center' && (free > 0 || style.alignOverflow)) {
    // 収まらない中身は行の始めにそろえる (CSS Text 3 §6.1)
    startOff += free / 2;
  } else if (align === 'end' && (free > 0 || style.alignOverflow)) {
    startOff += free;
  }
  // 語間を広げる上限 (wordSpaceStretchLimit: XSL-FO の word-spacing.maximum) があれば、その語間は上限までにし、超えた分は
  // 上限の無い字間に配り直す (配る先が無ければ、行の終わりに残す)
  if ((gap || gaps) && items.some((a) => typeof a.st.wordSpaceStretchLimit === 'number')) gaps = capWordStretch(items, gaps ?? items.map((a, k) => (k + 1 < items.length && canStretch(a, items[k + 1]) ? gap : 0)));
  if (gaps) gap = 0;
  let x = startOff;
  for (let k = 0; k < items.length; k++) {
    offsets.push(x);
    x += widths[k];
    if (gap && k + 1 < items.length && canStretch(items[k], items[k + 1])) x += gap;
    if (gaps) x += gaps[k] ?? 0;
  }
  // 中身の長さ (中央・末尾揃えで寄せた分は含めない。inline-container の shrink-to-fit に使う)
  const out: PositionedLine = { raw, offsets, widths, contentLength: x - startOff };
  if (ov.some((o) => o)) out.overhang = ov;
  if (startTrim || lsHead) {
    shrinkDx ??= items.map(() => 0);
    shrinkDx[head] -= startTrim + lsHead;
  }
  if (shrinkDx?.some((d) => d)) out.shrinkDx = shrinkDx;
  // ぶら下げた字は、行の最後の字のすぐ後ろに置く (両端揃えの行では版面端ちょうど。揃えない行で版面端に置くと、最後の字との間が空く)
  if (raw.hang) out.hangOffset = x;
  return out;
}

// ───────────────────────── 行 → LNode ─────────────────────────

/**
 * ルビの字を組む書式: ルビの字の機能 (LRuby.rubyFeatures。rt の font-variant-east-asian: ruby など) のうち、字の書体が持つものだけを付ける
 * (書体に無い機能は字形を変えない。CSS Fonts 4 §7.2。持たない書体の字に機能の名前を付けて、エリアツリーを変えないように)
 */
function rubyGlyphStyle(a: Atom, g: GlyphMetrics): ResolvedStyle {
  if (!a.rubyFeatures) return a.st;
  const av = featuresOfFont(g.font);
  const f = a.rubyFeatures.filter((x) => av.has(x));
  if (!f.length && !a.st.fontFeatures?.length) return a.st;
  return { ...a.st, fontFeatures: f.length ? f : undefined };
}

/** OpenType の機能による字の位置のずれ (書体の単位)。書体・字・機能の組ごとに覚える */
const featureOffsets = new WeakMap<GlyphMetrics['font'], Map<string, { x: number; y: number } | null>>();
function featureOffset(font: GlyphMetrics['font'], text: string, features: string[]): { x: number; y: number } | null {
  let byKey = featureOffsets.get(font);
  if (!byKey) featureOffsets.set(font, (byKey = new Map()));
  const key = text + '\u0000' + features.join(',');
  let v = byKey.get(key);
  if (v === undefined) {
    const p = font.fk.layout(text, featureMap(features) as never).positions[0];
    v = p ? { x: p.xOffset, y: p.yOffset } : null;
    byKey.set(key, v);
  }
  return v;
}

export function glyphNode(
  g: GlyphMetrics,
  st: ResolvedStyle,
  wm: WritingMode,
  ch: string,
  fontSize: number,
  color: string,
  src?: string,
  cite?: string,
): LNode {
  const br = g.font.baselineRatio;
  // 描く字の大きさ: font-size-adjust (CSS Fonts 5 §3.4) で、使う書体ごとに変えた大きさ (Measurer.glyph の g.fontSize)。字の枠 (行の em の箱) と
  // 基線は、要素の字の大きさ (fontSize) のまま
  const size = g.fontSize > 0 && Math.abs(g.fontSize - fontSize) > 1e-9 ? g.fontSize : fontSize;
  let baselineX = 0;
  let baselineY = br * fontSize;
  let rotation: 0 | 90 | 180 | 270 = 0;
  let text = g.vertical?.glyph ?? g.draw ?? ch;
  const goh = wm === 'horizontal-tb' ? st.glyphOrientationHorizontal : undefined;
  if (goh) {
    // glyph-orientation-horizontal (XSL 1.1 §7.29.2): 字を時計回りに回す。字の領域 (送り × 字の大きさの em の箱) の中に、回した字を置く。
    // 180 度: 字の右端・em の箱の上から (1 − 上の比) の所が原点。90・270 度: 送りは 1 em (inlineFlatten.ts が決める) で、回した字を
    // 箱の縦の中央に置く (字の基線と直角の字を、行の中央の線にそろえる。§7.29.2 の、回した字の縦の基準の点を基線にそろえる決まりの簡略)
    const w = g.naturalWidth;
    rotation = goh;
    if (goh === 180) {
      baselineX = w;
      baselineY = (1 - br) * size + (fontSize - size) / 2;
    } else if (goh === 90) {
      baselineX = (g.advance - (g.spacing ?? 0) - size) / 2 + (1 - br) * size;
      baselineY = (fontSize - w) / 2;
    } else {
      baselineX = (g.advance - (g.spacing ?? 0) - size) / 2 + br * size;
      baselineY = (fontSize + w) / 2;
    }
  }
  if (wm !== 'horizontal-tb' && g.vertical) {
    const v = g.vertical;
    if (v.mode === 'rotate') {
      // 90° 時計回り: 字の上端が右を向く。em ボックスが [0, fs] に収まる原点 (描く字が小さければ、その字の em を行の中央に置く)
      rotation = 90;
      baselineX = (fontSize - size) / 2 + (1 - br) * size;
      // 送りに足した字間 (g.spacing) は字の後ろの空きなので、字を中央に寄せる分には数えない
      baselineY = (g.advance - (g.spacing ?? 0) - g.naturalWidth) / 2;
    } else {
      baselineX = (fontSize - g.naturalWidth) / 2 + v.dx * size;
      baselineY = br * size + v.dy * size;
    }
    // glyph-orientation-vertical の 180deg・270deg (XSL 1.1 §7.29.3): 字の箱 (字の大きさ × 送り) の中心のまわりに、さらに 180 度回す
    if (st.glyphFlip) {
      rotation = rotation === 90 ? 270 : 180;
      baselineX = fontSize - baselineX;
      baselineY = g.advance - (g.spacing ?? 0) - baselineY;
    }
  }
  // OpenType の機能による字の位置のずれ (palt など。送りは計測で済んでいる)。描く原点に入れる
  if (wm === 'horizontal-tb' && !goh && st.fontFeatures?.length) {
    const off = featureOffset(g.font, text, st.fontFeatures);
    if (off) {
      baselineX += (off.x * size) / g.font.unitsPerEm;
      baselineY -= (off.y * size) / g.font.unitsPerEm;
    }
  }
  // 省略できる値は、指定があるときだけ代入する (字ごとに小さなオブジェクトを作らない)
  const glyph: GlyphPayload = {
    text,
    fontFamily: g.font.family,
    fontWeight: g.font.weight,
    fontSize: size,
    color,
    baselineX,
    baselineY,
    rotation,
    scaleX: g.scaleX ?? 1,
    advance: g.advance,
  };
  // 可変フォントの傾きの軸 (slnt・ital) で傾けた実体と、斜体・斜めの書体 (書体そのものが傾いている。CSS Fonts 4 §5.2 の font-style の照合で
  // 選ばれたもの) は、描くときに傾けない。傾けるのは、立体の書体しか無いときだけ (§2.4: 斜体・斜めの書体の無いファミリーは、立体を傾けてよい)
  // font-synthesis-style: none (CSS Fonts 4 §2.8.2) なら傾けない。font-synthesis-weight: none (§2.8.1) なら太らせない
  if (st.italic && !g.font.instanceOf?.slanted && !(g.font.instanceOf?.master ?? g.font).style && st.synthesizeStyle !== false) glyph.italic = true;
  if (st.fontWeight >= 600 && g.font.weight < 600 && st.synthesizeWeight !== false) glyph.fakeBold = true;
  // 縁取り (TextStyle.textStroke): 幅が 0 より大きく、色のあるときだけ
  if (st.textStroke && st.textStroke.width > 0) glyph.textStroke = st.textStroke;
  if (st.fontFeatures?.length && wm === 'horizontal-tb') glyph.features = st.fontFeatures;
  // 縦書き: 書体の縦書き用の字形 (vert) で描く
  else if (wm !== 'horizontal-tb' && g.vertical?.features) glyph.features = g.vertical.features;
  // font-palette: その書体 (色つきの表とパレットを持つ書体) に当てたときのパレット。既定のパレットなら付かない
  if (st.fontPalette && st.fontPalette !== 'normal') {
    const pal = paletteForFont(st.fontPalette, g.font);
    if (pal) glyph.fontPalette = pal;
  }
  return glyphLeaf(wm, g.advance, fontSize, internGlyph(glyph), src, cite);
}

/**
 * 字の描き方 (GlyphPayload) を、同じ中身のもので 1 つにまとめる (字ごとに作らない。数千ページの文書では、字の節の 4 割ほどを占めていた)。
 * 字の描き方は、作った後で書き換えない (ページ番号の参照の字を差し替えるときは、写してから書き換える: layoutEngine.ts の reuseCites)。
 * 覚える数には上限があり、超えたら初めから覚え直す (同じ中身でも別のオブジェクトになるだけで、組版の結果は変わらない)
 */
const glyphPool = new Map<string, GlyphPayload>();
const GLYPH_POOL_MAX = 1 << 16;
function internGlyph(p: GlyphPayload): GlyphPayload {
  // パレットは、書体ごとに作るオブジェクトなので、まとめない (色つきの書体の字だけ)
  if (p.fontPalette) return p;
  // 数は文字列にしても区別が付く (違う double は違う文字列になる)
  const key = `${p.text}\u0000${p.fontFamily}\u0000${p.fontWeight}\u0000${p.fontSize}\u0000${p.color}\u0000${p.baselineX}\u0000${p.baselineY}\u0000${p.rotation}\u0000${p.scaleX}\u0000${p.advance}\u0000${p.italic ? 1 : 0}${p.fakeBold ? 1 : 0}\u0000${p.features?.join(',') ?? '-'}\u0000${p.textStroke ? `${p.textStroke.width}/${p.textStroke.color}` : ''}`;
  const hit = glyphPool.get(key);
  if (hit) return hit;
  if (glyphPool.size >= GLYPH_POOL_MAX) glyphPool.clear();
  glyphPool.set(key, p);
  return p;
}

/**
 * 親文字・ルビを均等割り (space-around) で配置する。
 * joined[k] が真なら、k 番目の字は前の字とひとまとまり (間を空けない)。まとまりを 1 つの単位として割る
 */
function distribute(advances: number[], total: number, joined?: boolean[]): number[] {
  const sum = advances.reduce((a, b) => a + b, 0);
  const n = advances.reduce((c, _a, k) => c + (k > 0 && joined?.[k] ? 0 : 1), 0);
  const gap = n > 0 ? (total - sum) / n : 0;
  const out: number[] = [];
  let x = gap / 2;
  advances.forEach((a, k) => {
    if (k > 0 && joined?.[k]) x -= gap;
    out.push(x);
    x += a + gap;
  });
  return out;
}

/** ルビの字の間を空けてよい字 (和文の字: 漢字・仮名。CSS Ruby 1 §4.3 の text-justify: ruby の「CJK の字」。注音字母・欧文は含めない) */
const isRubyJustifyChar = (ch: string): boolean => /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC\u3005\u3007]/u.test(ch);

/**
 * 親文字・ルビの字を、長さ total の箱の中に置く位置 (CSS Ruby 1 §4.3 ruby-align)。
 *  - 指定が無ければ、これまでの配り方 (distribute: どの字にも、前後に同じアキを付ける)
 *  - start: 始めの端から詰めて置く。center: 中央に詰めて置く
 *  - space-between: 字の間 (和文の字どうしの間だけ。§4.3 の例: 欧文・注音字母の字の間は空けない) を均等に空ける。空ける所が無ければ中央
 *  - space-around: space-between の空ける所に、もう 1 つ分を足し、その半分ずつを前後に付ける
 * 中身が箱より長いとき (余りが無いとき) は、どの値でも詰めて置く
 */
/** 字を start からベタ組で並べた位置 */
function solidOffsets(glyphs: GlyphMetrics[], start: number): number[] {
  let x = start;
  return glyphs.map((g) => {
    const v = x;
    x += g.advance;
    return v;
  });
}

function rubyOffsets(glyphs: GlyphMetrics[], total: number, align: RubyAlign | undefined): number[] {
  const advances = glyphs.map((g) => g.advance);
  if (!align) return distribute(advances, total);
  const extra = Math.max(total - advances.reduce((x, y) => x + y, 0), 0);
  const opp = glyphs.map((g, k) => k > 0 && isRubyJustifyChar(glyphs[k - 1].ch) && isRubyJustifyChar(g.ch));
  const n = opp.filter(Boolean).length;
  let gap = 0;
  let x = extra / 2;
  if (align === 'start') x = 0;
  else if (align === 'space-between' && n > 0) {
    gap = extra / n;
    x = 0;
  } else if (align === 'space-around') {
    gap = extra / (n + 1);
    x = gap / 2;
  }
  const out: number[] = [];
  advances.forEach((adv, k) => {
    if (opp[k]) x += gap;
    out.push(x);
    x += adv;
  });
  return out;
}

/**
 * leader の描画ノード。
 *   dots: 行頭 (= インライン座標 0) 基準で pitch の倍数位置に点を置く → 複数行で点が縦に揃う
 *   rule: 太さ thickness の帯 (背景色つき BlockArea)。中心は、横書きは基線、縦書きは字面の中央
 */
function leaderNode(a: Atom, off: number, gStart: number, w: number, bOff: number, wm: WritingMode, lineEnd?: number): LNode {
  const ld = a.leader!;
  const fs = a.st.fontSize;
  // 元のリーダーの節の番号 (ref) を付ける (タグ付き PDF で、リーダーを飾りにする)
  // 上げ下げした行内の箱の中のリーダー (baseline-shift) は、字と同じに、ずらした分だけ動かす
  const node = newNode('block', wm, { i: off - gStart, b: bOff - (a.shift ?? 0), isize: w, bsize: fs, src: a.src, ...(a.ref !== undefined ? { ref: a.ref } : {}) });
  // 繰り返しの数が上限を超えるリーダー (極端に小さな字・極端に長い行。0.001px の字で 1 行に何千万個) は、字を並べない (空きだけにする)
  const tooMany = ld.pattern === 'dots' && ld.g && ld.pitch > 0 && w / ld.pitch > limits().leaderRepeats;
  if (tooMany) noteLimitReached('leaderRepeats');
  if (ld.pattern === 'dots' && ld.g && ld.pitch > 0 && !tooMany) {
    // 置く位置: 行頭からピッチの倍数の位置 (複数行で縦に揃う)。CSS の leader() は、終わり側の端から始め側へ並べる (Content 3 §2.5.3。
    // 終わり側が揃う行どうしで縦に揃う)
    const xs: number[] = [];
    // CSS: 行の終わりの端を基準に並べ (Content 3 §5.3)、リーダーの範囲 (前後の中身に重ならない所) に収まる字だけを描く
    if (ld.css && ld.fromStart) {
      for (let x = off; x + ld.pitch <= off + w + EPS; x += ld.pitch) xs.push(x);
    } else if (ld.css) {
      const end = lineEnd ?? off + w;
      const first = end - Math.ceil((end - (off + w)) / ld.pitch - EPS) * ld.pitch;
      for (let x = first - ld.pitch; x >= off - EPS; x -= ld.pitch) xs.unshift(x);
    }
    else for (let m = Math.ceil((off - EPS) / ld.pitch); m * ld.pitch + ld.pitch <= off + w + EPS; m++) xs.push(m * ld.pitch);
    // leader-alignment (XSL 1.1 §7.22.1): 1 周期の字を控えておき、ページに置いた後で、参照領域・ページの端からの格子に並べ直す
    if (ld.align && !ld.css) {
      const cycle: LNode[] = [];
      let dx = ld.gs ? 0 : (ld.pitch - ld.g.advance) / 2;
      for (const g of ld.gs ?? [ld.g]) {
        const gn = glyphNode(g, a.st, wm, g.ch, fs, a.st.color);
        gn.i = dx;
        gn.b = 0;
        cycle.push(gn);
        dx += g.advance;
      }
      node.leaderGrid = { align: ld.align, pitch: ld.pitch, cycle };
    }
    for (const x of xs) {
      if (ld.gs) {
        // 文字列の繰り返し: 単位の中に字を順に並べる
        let dx = 0;
        for (const g of ld.gs) {
          const gn = glyphNode(g, a.st, wm, g.ch, fs, a.st.color);
          gn.i = x - off + dx;
          gn.b = 0;
          node.children.push(gn);
          dx += g.advance;
        }
        continue;
      }
      const gn = glyphNode(ld.g, a.st, wm, ld.g.ch, fs, a.st.color);
      gn.i = x - off + (ld.pitch - ld.g.advance) / 2;
      gn.b = 0;
      node.children.push(gn);
    }
  } else if (ld.pattern === 'rule' && w > 0) {
    // 線の中心は基線 (横書き)・字面の中央 (縦書き)。太さはその上下に等しく付ける (§7.22.6: 線の位置の上下に、等しく
    // 太らせる)
    const br = DEFAULT_BASELINE_RATIO;
    const center = wm !== 'horizontal-tb' ? fs / 2 : br * fs;
    // 線種 (dotted・dashed・double など) は、太さ = 線の幅の罫線で描く
    const rule = ld.ruleStyle
      ? newNode('block', wm, { i: 0, b: center - ld.thickness / 2, isize: w, bsize: ld.thickness, border: { [wm === 'horizontal-tb' ? 'top' : wm === 'vertical-lr' ? 'left' : 'right']: { width: ld.thickness, color: a.st.color, style: ld.ruleStyle } } })
      : newNode('block', wm, { i: 0, b: center - ld.thickness / 2, isize: w, bsize: ld.thickness, bg: a.st.color });
    node.children.push(rule);
  }
  return node;
}

/**
 * 下線・上線・取り消し線を、inline の範囲いっぱいに引く (inline の子として、文字の上に描く)。
 * 横書き: 下線は基線の少し下、上線は字面の上端、取り消し線は x ハイト付近。
 * 縦書き: 下線は行の左 (block 方向の後ろ)、上線は右、取り消し線は字面の中央。
 * 線の種類・太さ・下線のずらし (CSS の text-decoration-style・text-decoration-thickness・text-underline-offset) の指定が無ければ、
 * 字の大きさの 6% (0.5pt 以上) の実線。font は、書体の下線の太さ (from-font) を引く書体
 */
function addDecorations(inline: LNode, st: ResolvedStyle, lm: LineMetrics, span: number, wm: WritingMode, font?: import('./fontManager').LoadedFont) {
  const d = st.textDecoration;
  if (!d || !(d.underline || d.overline || d.lineThrough) || span <= 0) return;
  const fs = st.fontSize;
  const t = Math.max(fs * 0.06, 0.5);
  const vertical = wm !== 'horizontal-tb';
  const base = lm.above; // inline の中での基線 (縦書きは字面の中央)
  const sign = wm === 'vertical-lr' ? -1 : 1; // vertical-lr は block 方向が左→右なので、下線 (左) は block の前側
  // 線の色: 線を指定した要素の色 (colors)。無ければ字の色
  const lines: Array<[number, string, 'underline' | 'overline' | 'lineThrough']> = [];
  // text-underline-position の right (Text Decoration 4 §2.7): 縦書きの下線を行の右 (上線の側) に引く。left と auto は左
  const up = d.underlinePosition;
  const ulRight = vertical && up?.side === 'right';
  if (d.underline) lines.push([vertical ? base + (ulRight ? -1 : 1) * sign * fs * 0.58 : base + fs * 0.12, d.colors?.underline ?? st.color, 'underline']);
  if (d.overline) lines.push([vertical ? base - sign * fs * 0.58 : base - fs * 0.9, d.colors?.overline ?? st.color, 'overline']);
  if (d.lineThrough) lines.push([vertical ? base : base - fs * 0.3, d.colors?.lineThrough ?? st.color, 'lineThrough']);
  // text-decoration-skip-ink (Text Decoration 4 §2.10.4): 下線・上線の箱に、字の形の所で切る印を付ける (描く所で切る: paint.ts)。
  // 取り消し線は切らない。auto の切り方は処理系に任せられている (§2.10.4): Chromium と同じく字の形の所で切り、CJK の表意文字・仮名・ハングルの所は
  // 切らない (paint.ts の NO_SKIP_INK)。指定の無いもの (XSL-FO の text-decoration) は切らない
  const ink = d.skipInk === 'all' ? ('all' as const) : d.skipInk === 'auto' ? ('auto' as const) : undefined;
  const inkOf = (kind: 'underline' | 'overline' | 'lineThrough') => (ink && kind !== 'lineThrough' ? { skipInk: ink } : {});
  if (!d.styles && !d.thickness && d.underlineOffset === undefined && !(up && (up.under || up.fromFont || ulRight) && d.underline)) {
    for (const [y, color, kind] of lines) inline.children.push(newNode('block', wm, { i: 0, b: y - t / 2, isize: span, bsize: t, bg: color, ...inkOf(kind) }));
    return;
  }
  // 罫線で描く線 (点線・破線・波線) の辺: 行の進む向きに沿う辺 (リーダーの罫線と同じ)
  const side = wm === 'horizontal-tb' ? 'top' : wm === 'vertical-lr' ? 'left' : 'right';
  for (const [y, color, kind] of lines) {
    // 太さ (Text Decoration 4 §2.4): 長さ・百分率は指定の値 (装置の 1 画素を下限にする。印刷では画素が決まらないので、300dpi の 1 画素 = 0.24pt)。
    // from-font は書体の下線の太さ (post の表の underlineThickness)。書体に無ければ auto と同じ
    const th = d.thickness?.[kind];
    const fromFont = th === 'from-font' && font ? ((font.fk as { underlineThickness?: number }).underlineThickness ?? 0) / font.unitsPerEm : 0;
    const w = typeof th === 'number' ? Math.max(th, 0.24) : fromFont > 0 ? fromFont * fs : t;
    // 字から離れる向き (block 方向の符号)。取り消し線は 0 (中心を保つ)。縦書きの右の下線は、上線と同じ向き
    const out = kind === 'lineThrough' ? 0 : kind === 'underline' ? (vertical ? (ulRight ? -sign : sign) : 1) : vertical ? -sign : -1;
    // 太さを変えても、字に近い側の端は動かさない (下線・上線は外へ太る)。取り消し線は中心を保つ
    let centre = y + (out * (w - t)) / 2;
    // 横書きの下線の基準の位置 (Text Decoration 4 §2.8.1 の表): under は字面の下端 (text-under の端。書体のディセンダー)、from-font は
    // 書体の下線の位置 (post の表の underlinePosition: 下線の上端の、基線からの高さ。書体に無ければ auto)。線は、その位置から外へ引く
    const fk = font?.fk as { descent?: number; underlinePosition?: number } | undefined;
    const fromFontAt = up?.fromFont && fk?.underlinePosition ? base - (fk.underlinePosition / font!.unitsPerEm) * fs : undefined;
    const underAt = up?.under ? base + (fk?.descent ? (-fk.descent / font!.unitsPerEm) * fs : (1 - DEFAULT_BASELINE_RATIO) * fs) : undefined;
    const zeroH = !vertical && kind === 'underline' ? (fromFontAt ?? underAt) : undefined;
    if (zeroH !== undefined) centre = zeroH + (d.underlineOffset ?? 0) + w / 2;
    else if (kind === 'underline' && d.underlineOffset !== undefined) {
      // 下線のずらし (Text Decoration 4 §2.8.1): text-underline-position が auto のときの基準は欧文の基線で、正の値は字から離れる向き。
      // 線は、その位置から外へ太さの分だけ引く。縦書きの欧文の基線は、字面の中央から下線の側へ (基線の比 − 0.5) em の所
      const zero = vertical ? base + (ulRight ? -1 : 1) * sign * (DEFAULT_BASELINE_RATIO - 0.5) * fs : base;
      centre = zero + out * (d.underlineOffset + w / 2);
    }
    const style = d.styles?.[kind] ?? 'solid';
    const bar = (c: number) => inline.children.push(newNode('block', wm, { i: 0, b: c - w / 2, isize: span, bsize: w, bg: color, ...inkOf(kind) }));
    if (style === 'double') {
      // 二重線 (border-style の double と同じ意味。Backgrounds 3 §3.2: 2 本の線と、その間の空き)。同じ太さの線 2 本を、太さと同じだけ空けて引く。
      // 2 本目は外側 (取り消し線は中心の両側)
      if (out === 0) (bar(centre - w), bar(centre + w));
      else (bar(centre), bar(centre + out * 2 * w));
    } else if (style === 'dotted' || style === 'dashed') {
      inline.children.push(newNode('block', wm, { i: 0, b: centre - w / 2, isize: span, bsize: w, border: { [side]: { width: w, color, style } }, ...inkOf(kind) }));
    } else if (style === 'wavy') {
      // 波線: 太さ w の線が、実線の位置を中心に上下へ w ずつ振れる (幅 3w の帯)。周期は太さの 6 倍
      inline.children.push(newNode('block', wm, { i: 0, b: centre - 1.5 * w, isize: span, bsize: 3 * w, border: { [side]: { width: 3 * w, color, style: 'wave', waveStroke: w, waveLength: 6 * w } }, ...inkOf(kind) }));
    } else bar(centre);
  }
}

/** 回した行 (sideways-lr) の中の箱の、元の回転 (buildLineNode が向きを戻すときに、組み直しで重ねないため) */
const boxRot0 = new WeakMap<LNode, number>();

export function buildLineNode(
  pl: PositionedLine,
  lm: LineMetrics,
  extraBefore: number,
  wm: WritingMode,
  L: number,
  /** 行で分かれた行内の要素の枠の、この行の断片の前と後の断片の長さ (frameSlices。box-decoration-break: slice の仮の箱) */
  slices?: Map<number, { before: number; after: number }>,
  /**
   * 行を 1 行ずつ置く経路 (回り込みの横の行) で、断片の長さが後で決まるとき: 行で分かれた枠 (slice で、背景の画像か罫線の画像のあるもの) の
   * 仮の箱 (LNode.slice) を、前後の長さ 0 で作って渡す (呼ぶ側が、段落の行を置き終えてから長さを書く)
   */
  sliceSink?: (id: number, slice: NonNullable<LNode['slice']>) => void,
): LNode {
  const emTop = extraBefore + lm.leading / 2;
  const line = newNode('line', wm, {
    isize: L,
    bsize: extraBefore + lm.base,
    hasRuby: lm.rubyExtent > 0,
    contentLength: pl.contentLength,
    // 負の字下げも記録する (中身の幅から行の箱を決めるとき、行の長さから引く。Chromium も負の text-indent の分だけ inline-block を狭める)
    ...(pl.raw.indent !== 0 ? { lineIndent: pl.raw.indent } : {}),
    baseline: emTop + lm.above,
  });
  // writing-mode: sideways-lr (Writing Modes 4 §3.2): 行を 180° 回して描く (vertical-lr の横倒しの字の行を、下から上へ進む行にする)
  const reverse = pl.raw.items.some((a) => a.st.inlineReverse);
  if (reverse) line.rot = 180;
  // 改訂バー: この行の文字に付いたもの (同じ指定は 1 本)
  const revs = new Set(pl.raw.items.map((a) => a.st.revisionBar).filter((r) => r !== undefined));
  // 変更バー (fo:change-bar-begin。入れ子・重なりで、1 つの字にいくつも付く)
  for (const a of pl.raw.items) if (a.st.changeBars?.length) for (const r of a.st.changeBars) revs.add(r);
  if (revs.size) line.revs = [...revs];

  const entries: { a: Atom; off: number; w: number; ov?: number[]; dx?: number }[] = pl.raw.items.map((a, k) => ({ a, off: pl.offsets[k], w: pl.widths[k], ov: pl.overhang?.[k], dx: pl.shrinkDx?.[k] }));
  if (pl.raw.hang && pl.hangOffset !== undefined) entries.push({ a: pl.raw.hang, off: pl.hangOffset, w: pl.raw.hang.advance });

  // 行末で捨てた空白 (RawLine.breakSpace) を書き添える字: 行の最後 (読む順。ぶら下げた字があればそれ) の atom が、描く字のときだけ
  // (箱・ルビ・描かない字で終わる行には付けない)
  let tailAtom = pl.raw.hang;
  for (let t = pl.raw.items.length - 1; !tailAtom && t >= 0; t--) if (!pl.raw.items[t].staticMark) tailAtom = pl.raw.items[t];
  const breakSpaceAt = pl.raw.breakSpace !== undefined && tailAtom?.kind === 'glyph' && tailAtom.g && !tailAtom.hidden ? tailAtom : undefined;
  let k = 0;
  while (k < entries.length) {
    // 同一 run の連続する atom を 1 つの InlineArea にまとめる
    let e = k + 1;
    // score-spaces="false" (XSL 1.1 §7.30.15): 空白の字には飾りの線を引かないので、空白の並びで区切る
    const noScore = entries[k].a.st.scoreSpaces === false;
    while (e < entries.length && entries[e].a.runId === entries[k].a.runId && (!noScore || entries[e].a.isSpace === entries[k].a.isSpace)) e++;
    const group = entries.slice(k, e);
    // 右から左の行では、続く atom ほど左にある。範囲は位置の最小・最大で取る
    // 最小・最大はループで取る (Math.min(...配列) は、要素を 1 つずつ引数に積むので、1 行に 12 万を超える字があるとスタックを使い切る)
    let gStart = Infinity;
    let gEnd = -Infinity;
    for (const g of group) {
      if (g.off < gStart) gStart = g.off;
      if (g.off + g.w > gEnd) gEnd = g.off + g.w;
    }
    const span = gEnd - gStart;
    // 字の背景は、字の大きさの箱 (em の箱) に塗る (行送りの高さには塗らない)。字の並びの箱は動かさず、背景は別の箱で描く
    const bg = group[0].a.bg;
    if (bg) {
      const ext = areaExtent(group[0].a.bgArea, lm, emTop) ?? emExtent(group.map((g) => g.a), lm, emTop, wm);
      // (fxRef: 字の背景も、字と同じ節の効果 (opacity) に入れるための番号。Area の sourceRef にはしない)
      line.children.unshift(newNode('block', wm, { i: gStart, b: ext.top, isize: span, bsize: ext.size, bg, ...(group[0].a.ref !== undefined ? { fxRef: group[0].a.ref } : {}) }));
    }
    const inline = newNode('inline', wm, { i: gStart, b: emTop, isize: span, bsize: lm.em });
    // 字の影 (text-shadow): この並びの字と飾りの線に、影を付ける (描く所で、字の輪郭から作る: paint.ts の paintTextShadows)
    const shadows = group[0].a.st.textShadow;
    if (shadows?.length) inline.textShadow = shadows;
    // 背景を字の形で切り抜く枠 (background-clip: text) の中の字の並び: いちばん内側の枠の番号を付ける (枠の箱が、この並びの字で切り抜く)
    const clipFrames = group[0].a.frames?.filter((f) => f.textClip !== undefined);
    if (clipFrames?.length) inline.textClip = clipFrames[clipFrames.length - 1].textClip;
    for (const { a, off, w, ov, dx } of group) {
      // 字は、その字の書体の基線の位置で置く (代わりの書体の字も、行の基線にそろえる)
      const ab = atomAboveBelow(a.primaryRatio === undefined ? a : { ...a, primaryRatio: undefined }, wm);
      const bOff = lm.above - ab.above; // 行の em ボックス内でのこの atom の block 方向位置
      if (a.kind === 'glyph' && a.g && a.hidden) {
        // 描かない字 (単独の ZWNJ・LRM など): 字形を置かない
      } else if (a.kind === 'glyph' && a.g) {
        const gn = glyphNode(a.g, a.st, wm, a.first, a.st.fontSize, a.st.color, a.src, a.cite);
        if (a.ref !== undefined) gn.ref = a.ref;
        // 分綴で足した字と、行末で捨てた空白の前の字 (行の最後の字) の印。字の描き方 (glyph) はまとめて使い回すので、写してから書く
        if (a.insertedHyphen) gn.glyph = { ...gn.glyph!, hyphen: true };
        if (a === breakSpaceAt) gn.glyph = { ...gn.glyph!, breakSpace: pl.raw.breakSpace };
        gn.i = off - gStart + (a.dx ?? 0) + (dx ?? 0);
        gn.b = bOff - (a.shift ?? 0);
        inline.children.push(gn);
      } else if (a.kind === 'box' && a.box) {
        a.box.node.i = off - gStart;
        a.box.node.b = bOff - (a.shift ?? 0);
        // 回した行の中の画像・行内のブロックは、向きを戻す (行の 180° に、もう 180° を重ねる)。元の回転を覚えて、組み直しで重ねない
        if (reverse) {
          const r0 = boxRot0.get(a.box.node) ?? a.box.node.rot ?? 0;
          boxRot0.set(a.box.node, r0);
          const r = ((r0 + 180) % 360) as 0 | 90 | 180 | 270;
          if (r) a.box.node.rot = r;
          else delete a.box.node.rot;
        }
        // 箱の atom に付いた id (中身の無い inline・先頭が画像の inline など) も、置いたページで記録する
        if (a.src && !a.box.node.src) a.box.node.src = a.src;
        inline.children.push(a.box.node);
      } else if (a.kind === 'leader' && a.leader) {
        const ln = leaderNode(a, off, gStart, w, bOff, wm, L);
        if (ln.leaderGrid) line.hasLeaderGrid = true;
        inline.children.push(ln);
      } else if (a.kind === 'ruby' && a.r) {
        const r = a.r;
        const [ovL, ovR] = ov ?? [0, 0];
        const rn = newNode('ruby', wm, {
          i: off - gStart - ovL,
          b: bOff - r.rubyExtent,
          isize: r.advance,
          bsize: a.st.fontSize + r.rubyExtent + (r.underExtent ?? 0),
          rubyExtent: r.rubyExtent,
          baseCount: r.baseGlyphs.length,
          src: a.src,
          ref: a.ref,
        });
        // 前後の字に掛けた分は、親文字を置かない (親文字はルビの範囲の内側 [ovL, advance - ovR] に均等に置く)
        const baseOff = rubyOffsets(r.baseGlyphs, r.advance - ovL - ovR, a.rubyAligns?.[2]).map((x) => x + ovL);
        r.baseGlyphs.forEach((g, idx) => {
          const gn = glyphNode(g, a.st, wm, g.ch, a.st.fontSize, a.st.color);
          gn.i = baseOff[idx];
          gn.b = r.rubyExtent;
          // タグ付き PDF: 親文字の字は RB の構造の節 (LRuby.tagParts)
          if (a.rubyRefs?.base !== undefined) gn.ref = a.rubyRefs.base;
          rn.children.push(gn);
        });
        if (r.interCharacter) {
          // 横書きの inter-character (CSS Ruby 1 §4.1): 親文字は始めから詰めて置き (上の baseOff を使わない)、注釈は親文字の右の列に、
          // 親文字の字面の中央にそろえて縦に並べる。注音符号の声調の記号 (ˊ ˇ ˋ) は列の右の、最後の記号の高さに、軽声の記号 (˙) は列の上に置く
          let bx = 0;
          r.baseGlyphs.forEach((g, idx) => {
            (rn.children[idx] as LNode).i = bx;
            bx += g.advance;
          });
          const rs = r.rubySize;
          const fs = a.st.fontSize;
          const isTone = (ch: string) => /^[\u02CA\u02C7\u02CB]$/.test(ch);
          const isLight = (ch: string) => ch === '\u02D9';
          const symbols = r.rubyGlyphs.filter((g) => !isTone(g.ch) && !isLight(g.ch));
          const top = (fs - symbols.length * rs) / 2;
          let k = 0;
          r.rubyGlyphs.forEach((g) => {
            const gn = glyphNode(g, rubyGlyphStyle(a, g), wm, g.ch, rs, a.rubyColors?.[0] ?? a.st.color);
            if (isTone(g.ch)) {
              gn.i = r.baseAdvance + rs * 0.6;
              gn.b = r.rubyExtent + top + Math.max(symbols.length - 1, 0) * rs - rs * 0.15;
            } else if (isLight(g.ch)) {
              gn.i = r.baseAdvance;
              gn.b = r.rubyExtent + top - rs * 0.6;
            } else {
              gn.i = r.baseAdvance + (rs - g.advance) / 2;
              gn.b = r.rubyExtent + top + k++ * rs;
            }
            if (a.rubyRefs?.text !== undefined) gn.ref = a.rubyRefs.text;
            rn.children.push(gn);
          });
          inline.children.push(rn);
          continue;
        }
        // 熟語ルビの組 (placeJukugo) は、決めた位置からベタ組
        const rubyOff = a.rubyAt !== undefined ? solidOffsets(r.rubyGlyphs, a.rubyAt) : rubyOffsets(r.rubyGlyphs, r.advance, a.rubyAligns?.[0]);
        // 上側のルビ (1 段目): 親文字のすぐ上。同じ側に重ねる 2 段目 (outerGlyphs) が上にあれば、その下 (親文字に近い側)
        const overOuter = r.outerGlyphs && !r.outerUnder ? r.rubySize : 0;
        r.rubyGlyphs.forEach((g, idx) => {
          const gn = glyphNode(g, rubyGlyphStyle(a, g), wm, g.ch, r.rubySize, a.rubyColors?.[0] ?? a.st.color);
          gn.i = rubyOff[idx];
          gn.b = overOuter;
          if (a.rubyRefs?.text !== undefined) gn.ref = a.rubyRefs.text;
          rn.children.push(gn);
        });
        // 下側のルビ (2 段目): 親文字の下に置く
        if (r.underGlyphs) {
          const underOff = rubyOffsets(r.underGlyphs, r.advance, a.rubyAligns?.[r.outerGlyphs ? 0 : 1]);
          r.underGlyphs.forEach((g, idx) => {
            const gn = glyphNode(g, rubyGlyphStyle(a, g), wm, g.ch, r.rubySize, a.rubyColors?.[r.outerGlyphs ? 0 : 1] ?? a.st.color);
            gn.i = underOff[idx];
            gn.b = r.rubyExtent + a.st.fontSize;
            if (a.rubyRefs?.text !== undefined) gn.ref = a.rubyRefs.text;
            rn.children.push(gn);
          });
        }
        // 同じ側に重ねる 2 段目 (CSS Ruby 1 §4.1): 上側なら 1 段目の上 (ルビの箱の上端)、下側なら 1 段目の下
        if (r.outerGlyphs) {
          const outerOff = rubyOffsets(r.outerGlyphs, r.advance, a.rubyAligns?.[1]);
          r.outerGlyphs.forEach((g, idx) => {
            const gn = glyphNode(g, rubyGlyphStyle(a, g), wm, g.ch, r.rubySize, a.rubyColors?.[1] ?? a.st.color);
            gn.i = outerOff[idx];
            gn.b = r.outerUnder ? r.rubyExtent + a.st.fontSize + r.rubySize : 0;
            if (a.rubyRefs?.text !== undefined) gn.ref = a.rubyRefs.text;
            rn.children.push(gn);
          });
        }
        inline.children.push(rn);
      } else if (a.kind === 'tcy' && a.t) {
        const t = a.t;
        const fs = a.st.fontSize;
        const tn = newNode('tcy', wm, {
          i: off - gStart,
          b: bOff,
          isize: t.advance,
          bsize: fs,
          tcyScale: t.scale,
          tcyFrames: t.frames,
          src: a.src,
          ref: a.ref,
        });
        // 内部は横組み。物理座標 (x: 水平, y: 垂直) を直接指定する
        const total = t.naturalWidth * t.scale;
        let cx = (fs - total) / 2;
        const top = (t.advance - fs) / 2;
        const br = t.font.baselineRatio;
        for (const c of t.chars) {
          const w = c.width * t.scale;
          const gn = newNode('glyph', 'horizontal-tb', {
            isize: w,
            bsize: fs,
            phys: { x: cx, y: top },
            glyph: {
              text: c.ch,
              // 幅を測った書体で描く (先頭の字の書体に無い字は、代替の書体)
              fontFamily: c.font.family,
              fontWeight: c.font.weight,
              fontSize: fs,
              color: a.st.color,
              baselineX: 0,
              baselineY: br * fs,
              rotation: 0,
              scaleX: t.scale,
              advance: w,
            },
          });
          cx += w;
          tn.children.push(gn);
        }
        inline.children.push(tn);
      }
    }
    const deco = group[0].a.st.textDecoration;
    if (!(noScore && group[0].a.isSpace)) addDecorations(inline, group[0].a.st, lm, span, wm, deco?.thickness || deco?.underlinePosition ? group.find((g) => g.a.g)?.a.g?.font : undefined);
    // relative-position の行内の要素 (ResolvedStyle.relShift): 字の並びの箱と、字の背景の箱を動かす
    const rs = group[0].a.st.relShift;
    if (rs) {
      shiftLogical(inline, rs, wm);
      if (bg) shiftLogical(line.children[0], rs, wm);
    }
    line.children.push(inline);
    k = e;
  }
  drawInlineFrames(line, entries, lm, emTop, wm, !!pl.rtl, slices, sliceSink);
  return line;
}

/**
 * 罫線・余白つきの inline の枠 (背景 + 罫線) を、行の文字の下に描く。
 * 行の中で始まって終わる枠はそのまま、行をまたぐ枠は、切れ目の側の罫線・余白を描かない (box-decoration-break: slice 相当)
 */
/**
 * 字の並びの、字の大きさの箱 (em の箱) の上端と高さ。横書きは、字ごとの基準線より上と下の最大 (基準線は行の emTop + above)。
 * 縦書き・字の無い並びは、行の em の箱
 */
/**
 * 内容の領域 (InlineContentArea) の、行の中での上端と高さ。行の基線 (縦書きは中央の基線) は emTop + lm.above で、ずらした inline は、その分だけ動く
 */
function areaExtent(area: InlineContentArea | undefined, lm: LineMetrics, emTop: number): { top: number; size: number } | undefined {
  if (!area) return undefined;
  return { top: emTop + lm.above - area.shift - area.above, size: area.above + area.below };
}

function emExtent(atoms: Atom[], lm: LineMetrics, emTop: number, wm: WritingMode): { top: number; size: number } {
  const glyphs = atoms.filter((a) => a.kind === 'glyph' && !a.frameOpen && !a.frameClose && !a.shift);
  if (wm !== 'horizontal-tb' || !glyphs.length || glyphs.length !== atoms.filter((a) => !a.frameOpen && !a.frameClose).length) return { top: emTop, size: lm.em };
  let A = 0;
  let B = 0;
  for (const a of glyphs) {
    const ab = atomAboveBelow(a, wm);
    A = Math.max(A, ab.above);
    B = Math.max(B, ab.below);
  }
  return { top: emTop + lm.above - A, size: A + B };
}

/**
 * 行で分かれた行内の要素の枠 (box-decoration-break: slice。clone の枠は断片ごとに包むので除く) の、行ごとの断片の前と後の断片の長さ。
 * 断片の長さは、行の中で枠に入っている atom の範囲 (drawInlineFrames と同じ)。CSS Fragmentation 3 §5.4 の slice: 断片をつないだ仮の箱に
 * 描いてから切り分ける。返す配列は、行ごとの、枠の番号 → 前と後の長さ (2 つ以上の行に分かれた枠だけ)
 */
export function frameSlices(pls: PositionedLine[]): Array<Map<number, { before: number; after: number }>> {
  const frags = new Map<number, Array<{ line: number; len: number }>>();
  pls.forEach((pl, k) => {
    const ext = new Map<number, { lo: number; hi: number }>();
    const add = (a: Atom, off: number, w: number) => {
      for (const f of a.frames ?? []) {
        if (f.clone || !f.box) continue;
        const e = ext.get(f.id);
        if (e) {
          e.lo = Math.min(e.lo, off);
          e.hi = Math.max(e.hi, off + w);
        } else ext.set(f.id, { lo: off, hi: off + w });
      }
    };
    pl.raw.items.forEach((a, j) => add(a, pl.offsets[j], pl.widths[j]));
    if (pl.raw.hang && pl.hangOffset !== undefined) add(pl.raw.hang, pl.hangOffset, pl.raw.hang.advance);
    for (const [id, e] of ext) {
      let l = frags.get(id);
      if (!l) frags.set(id, (l = []));
      l.push({ line: k, len: Math.max(e.hi - e.lo, 0) });
    }
  });
  const out = pls.map(() => new Map<number, { before: number; after: number }>());
  for (const [id, l] of frags) {
    if (l.length < 2) continue;
    const total = l.reduce((s, x) => s + x.len, 0);
    let before = 0;
    for (const x of l) {
      out[x.line].set(id, { before, after: total - before - x.len });
      before += x.len;
    }
  }
  return out;
}

/** 節を、物理の向きのずらし (右・下が正) だけ動かす (行の中の節は、論理の向きの i・b で置く) */
function shiftLogical(n: LNode, s: { x: number; y: number }, wm: WritingMode) {
  if (wm === 'horizontal-tb') {
    n.i += s.x;
    n.b += s.y;
  } else {
    n.i += s.y;
    n.b += wm === 'vertical-rl' ? -s.x : s.x;
  }
}

function drawInlineFrames(line: LNode, entries: { a: Atom; off: number; w: number }[], lm: LineMetrics, emTop: number, wm: WritingMode, rtl: boolean, slices?: Map<number, { before: number; after: number }>, sliceSink?: (id: number, slice: NonNullable<LNode['slice']>) => void) {
  if (!entries.some((e) => e.a.frames?.length)) return;
  // この行に現れる枠ごとに、この行で枠に入っている atom (始端・終端の余白を含む) の範囲と、行の切れ目で切れた側を求める
  const spans = new Map<number, { frame: InlineFrame; cutStart: boolean; cutEnd: boolean; depth: number; first: boolean; lo: number; hi: number; atoms: Atom[] }>();
  for (const e of entries) {
    (e.a.frames ?? []).forEach((f, depth) => {
      let sp = spans.get(f.id);
      if (!sp) spans.set(f.id, (sp = { frame: f, cutStart: true, cutEnd: true, depth, first: false, lo: Infinity, hi: -Infinity, atoms: [] }));
      sp.atoms.push(e.a);
      sp.lo = Math.min(sp.lo, e.off);
      sp.hi = Math.max(sp.hi, e.off + e.w);
      if (e.a === f.first) sp.first = true;
      if (e.a.frameOpen === f) sp.cutStart = false;
      if (e.a.frameClose === f) sp.cutEnd = false;
    });
  }
  // 内側の枠ほど後 (手前) に描く。どれも文字より奥 (行の先頭) に入れる
  const list = [...spans.values()].sort((x, y) => y.depth - x.depth);
  for (const sp of list) {
    const f = sp.frame;
    // relative-position の行内の要素の枠: この枠で足した節 (リンクの範囲・輪郭線・罫線と背景) を、組んだ後で動かす
    const before = f.relShift ? new Set(line.children) : undefined;
    drawOneFrame(line, sp, lm, emTop, wm, rtl, slices, sliceSink);
    if (before) for (const c of line.children) if (!before.has(c)) shiftLogical(c, f.relShift!, wm);
  }
}

function drawOneFrame(
  line: LNode,
  sp: { frame: InlineFrame; cutStart: boolean; cutEnd: boolean; first: boolean; lo: number; hi: number; atoms: Atom[] },
  lm: LineMetrics,
  emTop: number,
  wm: WritingMode,
  rtl: boolean,
  slices?: Map<number, { before: number; after: number }>,
  sliceSink?: (id: number, slice: NonNullable<LNode['slice']>) => void,
) {
  {
    const f = sp.frame;
    // 内容の領域が決まっている枠 (CSS の inline) は、その領域。無ければ、枠は中の字の大きさの箱 (em の箱) を囲み、リンク・注釈の範囲は行の em の箱
    const area = areaExtent(f.area, lm, emTop);
    if (f.link || (f.annot && sp.first)) {
      // リンク・注釈の範囲 (描画しない箱)
      line.children.push(newNode('block', wm, { i: sp.lo, b: area?.top ?? emTop, isize: Math.max(sp.hi - sp.lo, 0), bsize: area?.size ?? lm.em, link: f.link, annot: sp.first ? f.annot : undefined, ...(f.linkRef !== undefined ? { ref: f.linkRef } : {}) }));
    }
    if (f.outline) {
      // 輪郭線 (CSS UI 4 §3.1): 行ごとの断片のそれぞれを、閉じた線で囲む。箱は、罫線の箱 (内容の領域に余白と罫線を足したもの。
      // 行で切れた側には足さない)。描くだけの箱で、行の字より後 (行の子の末尾) に置く
      const pl = toLogical(f.padding, wm);
      const bl = borderToLogicalWidths(f.border, wm);
      const ext = area ?? emExtent(sp.atoms, lm, emTop, wm);
      const clone = !!f.clone;
      // 行の向きの両端: 枠の始まり・終わりの空き (余白と罫線) は、sp.lo・sp.hi に入っている
      line.children.push(
        newNode('block', wm, {
          i: sp.lo,
          b: ext.top - (f.box ? pl.bs + bl.bs : 0),
          isize: Math.max(sp.hi - sp.lo, 0),
          bsize: ext.size + (f.box ? pl.bs + pl.be + bl.bs + bl.be : 0),
          outline: f.outline,
          ...(f.outlineRef !== undefined ? { fxRef: f.outlineRef } : {}),
          ...(f.radius && (clone || (!sp.cutStart && !sp.cutEnd)) ? { radius: f.radius } : {}),
        }),
      );
    }
    if (!f.box) return;
    const pl = toLogical(f.padding, wm);
    const bl = borderToLogicalWidths(f.border, wm);
    const border: BorderStyle = { ...f.border };
    const phys = (k: 'is' | 'ie') => (wm === 'horizontal-tb' ? ((k === 'is') !== rtl ? 'left' : 'right') : k === 'is' ? 'top' : 'bottom');
    if (sp.cutStart) delete border[phys('is')];
    if (sp.cutEnd) delete border[phys('ie')];
    // 枠は、中の字の大きさの箱 (em の箱) を囲む (行送りの高さでは囲まない)
    const ext = area ?? emExtent(sp.atoms, lm, emTop, wm);
    // 行で分かれた枠 (slice): 断片をつないだ仮の箱に、背景の画像と罫線の画像を描いてから切り分ける (CSS Fragmentation 3 §5.4)
    let slice: LNode['slice'];
    if ((sp.cutStart || sp.cutEnd) && !f.clone && (f.bgImage || f.borderImage)) {
      const known = slices?.get(f.id);
      if (known) slice = { ...known, rtl, border: f.border };
      else if (sliceSink) sliceSink(f.id, (slice = { before: 0, after: 0, rtl, border: f.border }));
    }
    line.children.unshift(
      newNode('block', wm, {
        i: sp.lo,
        b: ext.top - pl.bs - bl.bs,
        isize: Math.max(sp.hi - sp.lo, 0),
        bsize: ext.size + pl.bs + pl.be + bl.bs + bl.be,
        border,
        bg: f.bg,
        ...(f.bgClip ? { bgClip: f.bgClip } : {}),
        ...(f.bgImage ? { bgImage: f.bgImage } : {}),
        ...(f.borderImage ? { borderImage: f.borderImage } : {}),
        ...(slice ? { slice } : {}),
        ...(f.textClip !== undefined ? { textClip: f.textClip } : {}),
        ...(f.radius ? { radius: f.radius } : {}),
        ...(f.fx ? { fx: f.fx } : {}),
      }),
    );
  }
}

/**
 * CSS の leader() は 1 行にだけ現れる (Content 3 §2.5.2: 前の内容と後ろの内容が別の行になっても)。
 * leader の後ろ (強制改行まで) の字の前では改行しないようにする
 */
export function glueAfterCssLeaders(atoms: Atom[]): void {
  let on = false;
  for (const a of atoms) {
    if (a.kind === 'break') on = false;
    else if (on) a.glue = true;
    if (a.kind === 'leader' && a.leader?.css) on = true;
  }
}

/** 強制改行 (atoms[k]) の次の行の始まり。行頭の、詰める空白 (white-space: normal など) は取り除く (CSS Text 3 §4.1.2) */
/** atoms[start] から始まる行が、強制改行の後の行か (afterForcedBreak で飛ばした空白をさかのぼって、改行の atom を探す) */
export function startsAfterForcedBreak(atoms: Atom[], start: number): boolean {
  let k = start - 1;
  while (k >= 0 && atoms[k].kind === 'glyph' && atoms[k].isSpace && atoms[k].st.collapseSpaces) k--;
  return k >= 0 && atoms[k].kind === 'break';
}

function afterForcedBreak(atoms: Atom[], k: number): number {
  let next = k + 1;
  while (next < atoms.length && atoms[next].kind === 'glyph' && atoms[next].isSpace && atoms[next].st.collapseSpaces) next++;
  return next;
}

