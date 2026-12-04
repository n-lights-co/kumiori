/**
 * LNode — レイアウト途中の「論理座標ツリー」。
 *
 * レイアウトエンジンは inline/block の論理座標だけを扱い、サイズ確定後に
 * toArea() で一度だけ物理座標 (x, y, width, height) の Area Tree に変換する。
 */
import { opticalSize, splitVariation, variationSuffix, type VariationRequest } from './fontVariation';
import { zeroEdges } from './geometry';
import type { BaseNode, BorderStyle, Edges, HyphenLimits, Rotation, RubyAlign, TextAlign, TextJustifyTrim, WritingMode } from './types';

export type LKind = 'region-body' | 'block' | 'line' | 'inline' | 'glyph' | 'ruby' | 'tcy' | 'table' | 'row' | 'cell' | 'image';

export interface GlyphPayload {
  text: string;
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  color: string;
  baselineX: number;
  baselineY: number;
  rotation: 0 | 90 | 180 | 270;
  scaleX: number;
  advance: number;
  italic?: boolean;
  /** 書体に太字が無いときの擬似太字 (GlyphArea.fakeBold) */
  fakeBold?: boolean;
  /** 字の輪郭に引く線 (GlyphArea.textStroke) */
  textStroke?: { width: number; color: string };
  /** OpenType の機能 (GlyphArea.features) */
  features?: string[];
  /** 色つきの字形のパレット (GlyphArea.fontPalette) */
  fontPalette?: import('./colorGlyph').FontPalette;
  /** 分綴で行末に足した字 (GlyphArea.hyphen) */
  hyphen?: boolean;
  /** 行末で捨てた空白の字 (GlyphArea.breakSpace) */
  breakSpace?: string;
}

export interface LNode {
  kind: LKind;
  /** 中身の幅を測る組版で、float の横に置いた新しいブロック整形文脈の箱 (max-content に、高さの重なる float の幅を足す) */
  besideFloat?: boolean;
  /** 高さの決まらない縦に並べる flex の容器の justify-content (LBlock.flexJustifyLate)。伸ばされたときに、伸ばした分を子の前・間に配る */
  flexJustifyLate?: 'end' | 'center' | 'space-between' | 'space-around' | 'space-evenly';
  /** 高さの決まらない縦に並べる flex の容器の項目の flex-grow (LBlock.flexGrowLate)。容器が伸ばされたときに、伸ばした分をこの比で配る */
  flexGrowLate?: number;
  /** flexGrowLate の項目の flex-basis が 0 (基準の大きさ 0 から伸ばし、中身の大きさを下回らない) */
  flexBasisZeroLate?: boolean;
  /** CSS の絶対配置の箱で、基準の箱の下の端から置いたもの (top が auto で bottom を書いた)。基準の箱が後で伸びたら一緒に下げる */
  absEndB?: boolean;
  /**
   * CSS の絶対配置の箱で、縦書きの基準の箱の右の端から置いたもの (left が auto で right を書いた。vertical-rl の、左右とも auto の static position の
   * 箱も: 行の頭は右の端)。位置は物理の向き (LNode.phys)。基準の箱の物理の幅が後で伸びたら (flex・grid の項目の stretch)、一緒に右へ動かす
   */
  absEndX?: boolean;
  /** CSS の表の行で、高さを書いたもの (行の height・セルの height)。表の高さの余りを配らない */
  rowFixed?: boolean;
  wm: WritingMode;
  /** 親 content-box 内での inline-start / block-start オフセット (親の書字方向基準) */
  i: number;
  b: number;
  /** 自身の書字方向での border-box サイズ */
  isize: number;
  bsize: number;
  margin: Edges;
  padding: Edges;
  border: BorderStyle;
  bg?: string;
  /** 背景画像 (大きさは解決済み) */
  bgImage?: import('./types').BackgroundImage & { width: number; height: number };
  /** 罫線の画像 (Area.borderImage) */
  borderImage?: import('./types').BorderImage;
  /**
   * 断片をつないだ仮の箱 (Area.slice): 行の進む向きに、この断片の前 (before)・後 (after) の断片の長さ。rtl は、行が右から左へ進む。
   * border は切れ目の無い箱の罫線 (物理の辺)。axis が block なら、ページ・段で分かれたブロックの断片で、長さは block の向き
   */
  slice?: { before: number; after: number; rtl: boolean; border: BorderStyle; axis?: 'block' };
  /** 背景を字の形で切り抜く行内の要素の枠の番号 (Area.textClip) */
  textClip?: number;
  /** 下線・上線の箱: 字の形の所で切る (CSS の text-decoration-skip-ink。toArea が BlockArea の skipInk にする) */
  skipInk?: 'auto' | 'all';
  /** inline: 字の影 (CSS の text-shadow。toArea が InlineArea の textShadow にする) */
  textShadow?: import('./types').BoxShadow[];
  /** 背景の色を塗る範囲 (Area の backgroundClip) */
  bgClip?: 'padding-box' | 'content-box' | 'text';
  children: LNode[];
  src?: string;
  /** page-number-citation の字 (参照の引数の鍵)。2 回目の組版で、番号の幅が同じなら字だけ差し替える */
  cite?: string;
  /** 元の入力の節の通し番号 (sourceRef.ts) */
  ref?: number;
  /** 物理座標を直接指定 (縦中横の内部横組みグリフ用) */
  phys?: { x: number; y: number };
  /** phys.x を、親の内容の箱の右の端から測る (負の値。vertical-rl の親で、組む間は親の幅が決まらないとき。toArea が親の内容の幅を足す) */
  physEnd?: boolean;
  /** 中身の幅を測る組版 (Flow の intrinsic) で、inline 方向の大きさの指定のある箱 (内容による大きさの計測で、箱の幅そのものを数える) */
  fixedI?: boolean;
  /** 行の向きの大きさを書いた箱 (CSS)。直交する項目を交差軸に伸ばすとき (growFilledInline)、中のこの箱は広げない */
  sizedI?: true;
  /**
   * 中身の幅を測る組版で、見積もりから決めた大きさを auto として組んだ箱 (BoxStyle.estimatedSize) の、inline 方向の長さの上限・下限 (border の箱)。
   * 内容による大きさの計測 (maxLineLength) で、中身の幅をこれで抑える (CSS Sizing 3 §5.1)
   */
  intrinsicClamp?: { max?: number; min?: number };
  /** 中身の幅を測る組版の、段組の箱 (CSS): 中身の幅は、段の中身の幅を段の数だけ並べ、段の間を足したもの (maxLineLength) */
  multicol?: { count: number; gap: number };
  /** CSS の絶対配置の箱 (流れの外。CSS 2.1 §9.3.1)。中身の幅の計測 (maxLineLength) では、祖先の中身に数えない */
  outOfFlow?: boolean;
  /**
   * ページを基準にする絶対配置の箱で、上の位置が static position のもの (left・right は書いた): 表のセルの中の流れの根の子として見つけた所に
   * 置いた箱の、ページの上の横の位置 (border の箱の左の端。pt)。ページを領域の木にするとき (buildSheetOf の fixPageX)、この位置に動かす
   */
  pageX?: number;
  /** pageX の縦の向き: left・right の一方は static position で、top か bottom を書いた、ページを基準にする箱の、ページの上の縦の位置 (border の箱の上の端。pt) */
  pageY?: number;
  // fragmentation
  cont?: boolean;
  contNext?: boolean;
  // line
  hasRuby?: boolean;
  contentLength?: number;
  /** 行: 行頭の字下げ (text-indent・start-indent で、行の箱の始めの端に付く空き。負の値は行の箱の外へ出す分)。中身から箱の幅を決めるとき、中身の長さに足す */
  lineIndent?: number;
  // glyph
  glyph?: GlyphPayload;
  // ruby / tcy
  rubyExtent?: number;
  /** ruby: 子のうち先頭 baseCount 個が親文字、残りがルビ */
  baseCount?: number;
  tcyScale?: number;
  tcyFrames?: number;
  /** 回転 (反時計回り)。isize / bsize は回転前の局所寸法 */
  rot?: Rotation;
  /** 書字方向を決め直した参照領域 (block-container)。外の書字方向の裏返し (WritingFlip) は、この中へ持ち込まない */
  flipRoot?: boolean;
  // image
  image?: {
    src: string;
    missing: boolean;
    alt?: string;
    language?: string;
    fit?: 'cover' | 'contain' | 'none' | 'scale-down';
    naturalWidth?: number;
    naturalHeight?: number;
    fitPosition?: import('./types').ObjectPosition;
    stretch?: boolean;
    hidden?: boolean;
    orientation?: import('./exifOrientation').ImageOrientation;
    rendering?: import('./types').ImageRendering;
  };
  /** cell: 表の行の中の揃え (LTableCell の blockAlign・stretchContent・stretchMax)。flex の行の表を後から伸ばすときに当て直す */
  cellAlign?: string;
  cellStretch?: boolean;
  cellStretchMax?: number;
  /** 内容を padding の外端で切り抜く */
  clip?: boolean;
  /** 行内の箱 (fo:inline-container) の中身が、参照領域の端からはみ出すときにずらす向き (LInlineContainer.overflowAlign)。行を置くときに使う */
  ovAlign?: 'start' | 'end' | 'left' | 'right';
  /** 切り抜きの端 (Area.clipEdge) */
  clipEdge?: import('./types').Area['clipEdge'];
  radius?: import('./types').BorderRadius;
  /** 斜めの罫線 (Area の diagonals と同じ) */
  diag?: Array<{ kind: 'tlbr' | 'trbl'; side: import('./types').BorderSide }>;
  shadow?: import('./types').BoxShadow | import('./types').BoxShadow[];
  /** 輪郭線 (CSS の outline。行内の箱の、行ごとの断片に付ける。toArea が Area の outline にする) */
  outline?: import('./types').Outline;
  /** 描くときだけの効果 (transform・opacity)。toArea が Area に印を付け、組み終えてから Area の transform・opacity にする (paintEffect.ts) */
  fx?: import('./types').PaintEffect;
  /** 字の背景の箱: 字を作った入力の節の番号 (効果を付けるときにだけ使う。Area の sourceRef にはしない) */
  fxRef?: number;
  /** 描くときのずらし (物理の向き。右・下が正): CSS の position: relative のセル (LTableCell.relativeOffset)。toArea が位置に足す */
  relShift?: { x: number; y: number };
  /** 行の中で見つけた絶対配置の箱の、見つけた所の目印の箱 (LInline.staticAnchor の番号。幅 0) */
  absAnchor?: number;
  /** line: ページを持たない Flow (セル・コンテナの中) で組んだ行の脚注。親が置いたときに、そのページの脚注領域へ積む */
  fns?: import('./types').LFootnote[];
  /** 段組の段 (0 始まり)。行番号の数え直し・置く側の判定に使う */
  colIndex?: number;
  /** line: 行番号の指定と、行の中での基線の位置 (block 方向。縦書きは字面の中央) */
  lnum?: import('./types').LineNumbering;
  /** line: 中に、格子に合わせ直すリーダー (leaderGrid) がある */
  hasLeaderGrid?: boolean;
  /**
   * リーダーの箱: 点・文字列の繰り返しを、参照領域・ページの始めの端からの格子に合わせ直す (XSL 1.1 §7.22.1 の leader-alignment)。
   * cycle は 1 周期の字 (i は周期の始まりから)。ページに置いた後で、箱の位置から並べ直す (Paginator の addLineMarks)
   */
  leaderGrid?: { align: 'reference-area' | 'page'; pitch: number; cycle: LNode[] };
  /** line: この行に引く改訂バー */
  revs?: import('./types').RevisionBar[];
  baseline?: number;
  /** リンク・注釈の範囲 (描画しない) */
  link?: import('./types').LinkTarget;
  annot?: import('./types').Annotation;
  form?: import('./types').FormField;
  /** 絶対配置を本文の背面に置く */
  behind?: boolean;
  /** 絶対配置の箱の重なりの順 (LBlockContainer.zIndex) */
  z?: number;
  /** CSS の回り込みの箱 (Area.float。描く順を変える) */
  float?: boolean;
  /** 中身の幅を測る組版の float の、包むブロックの行の向きの枠・余白・margin の和 (maxLineLength が float の幅に足す) */
  floatEdgesI?: number;
  // table
  colSizes?: number[];
  /**
   * flex の 1 行の表 (LTable.flexLine) の中身の幅 (max-content): 列の幅の合計。ただし比例の列 (余りを分ける列) は、足す固定の長さ (項目の基準の大きさ) だけを
   * 数える (Flexbox 1 §9.9.1: flex の容器の max-content は項目の max-content の和)。中身の幅を測るとき (maxLineLength) に、置く場所いっぱいの表の幅の代わりに使う
   */
  flexContentI?: number;
  /**
   * 折り返さない flex の 1 行の表 (列が flexItem・flexLate を持つ): 中身の幅 (maxLineLength) は、組んだ箱の幅によらず flexContentI
   * (項目の寄与の和。折り返す行は、読み込みの見積もりの行のままなので、組んだ箱の幅で抑える)
   */
  flexWhole?: boolean;
  /** 高さの決まらない flex の 1 行の表 (LTable.flexLine)。伸ばした項目の中身なら、項目と一緒に伸ばす (stretchCellBlock) */
  flexLineAuto?: boolean;
  /**
   * grid の 1 行の表 (LTable.gridTemplate) の中身の幅 (flexContentI) を、表の幅でなく、表の幅と列の幅の和の大きい方で抑える。
   * 列は下限 (項目の自動の最小の大きさ: CSS Grid 1 §6.6・§12.5) より狭くならないので、min-content を測る狭い所では、表の箱の外まで並ぶ
   * (表の幅で抑えると、入れ子の grid の min-content が 0 になる)
   */
  gridContent?: boolean;
  /**
   * リストの表 (LTable.listTable) の中身の幅 (中身の幅を測る組版で): 記号の列の幅 + 本文のセルの中身の幅 (min-content か max-content)。
   * 本文の列は残りを取る比例の列なので、表の幅は置く場所いっぱい (測る行の長さ) になる。maxLineLength で、その代わりに使う
   */
  listContentI?: number;
  repeated?: boolean;
  /** 表の行の前後の余白 (fo:list-item の space-before / space-after)。前後の余白と重ね合わせる (XSL §4.3.1) */
  rowSpace?: { before: number; after: number };
  /** セル: 中身の最後の行の下の半行間 (行グリッドの中で、ページに入るかの判定に数えない分) */
  trailLead?: number;
  /**
   * セル (CSS。表のセル・flex の項目 (keepEdgeSpace) を除く): 中身の末尾の余白 (リストの項目の本文 (LTableCell.keepTrailingSpace) の最後の子の
   * 下の margin。li の外へ抜ける余白) を除いた、セルのもとの高さ (行の高さにそろえる前)。末尾の余白は、ページの終わりでは区切りに接する余白として捨てられるので、行がページに入るかは、
   * 行の高さでなく、この値の最大で確かめる (CSS Fragmentation 3 §5.2。rowEdgeTrail)
   */
  edgeNeed?: number;
}

/**
 * 改行の厳しさ (line-break) の既定値。CSS の初期値 auto (normal 相当) ではなく strict にしている (JLREQ §3.1.7 の原則どおり、小書きの仮名・長音記号・
 * 繰返し記号を行頭に置かない)。HTML の入力も同じ既定で組む (CSS の line-break: auto を指定した要素だけ normal になる)。
 * 文書の根の ResolvedStyle (LayoutEngine.baseStyle) に入り、子へ受け継がれる
 */
export const DEFAULT_LINE_BREAK: NonNullable<ResolvedStyle['lineBreak']> = 'strict';

export interface ResolvedStyle {
  /**
   * 書体の名前。可変フォントを読み込んだ文書 (varAxes) では、軸の値の指定 (幅・傾き・光学サイズ・font-variation-settings) の印
   * (fontManager.ts の variationSuffix) を後ろに付けた名前 (FontManager が、その実体を返す)
   */
  fontFamily: string;
  fontWeight: number;
  italic: boolean;
  /** 読み込んだ可変フォントの軸の札 (根のスタイルから引き継ぐ。可変フォントの無い文書は undefined で、下の 4 つも使わない) */
  varAxes?: ReadonlySet<string>;
  /** 印を付ける前の書体の名前 */
  fontFamilyBase?: string;
  /**
   * 傾き・幅の印のうち、斜体の書体・幅の違う書体 (静的な書体) のためだけに付けるもの (FontManager.staticShapeMarks。根のスタイルから引き継ぐ)。
   * あるときは、その印を外した書体の名前 fontFamilySpec も作る
   */
  shapeMarks?: { ital: boolean; wdth: boolean };
  /**
   * 「同じ書体の指定か」を比べるための書体の名前: fontFamily から、静的な書体のためだけの傾き・幅の印を外したもの
   * (斜体の書体・幅の違う書体を読み込んでいない文書の fontFamily と同じ)。無ければ fontFamily で比べる
   */
  fontFamilySpec?: string;
  /** font-style: oblique の角度 (italic のときは undefined) */
  obliqueAngle?: number;
  fontVariationSettings?: Record<string, number>;
  fontOpticalSizing?: 'auto' | 'none';
  fontOpticalSizeUnit?: 'pt' | 'px';
  textAutospace?: boolean;
  textAutospaceWidth?: number;
  textAutospaceKinds?: 'all' | 'alpha' | 'numeric';
  textAutospacePunct?: boolean;
  textAutospaceReplace?: boolean;
  textAutospaceIdeographicSpace?: boolean;
  textAutospaceUnicode?: boolean;
  justifyPunctuationAh?: boolean;
  punctuationSqueeze?: boolean;
  lineSqueezeMax?: number;
  lineSqueezeBeyondMax?: boolean;
  noSpaceSqueeze?: boolean;
  ambiguousWideBreak?: boolean;
  textJustifyTrim?: TextJustifyTrim;
  lineAdjust?: 'push-in' | 'push-out';
  wordSqueezeJustifiedOnly?: boolean;
  wordSpaceShrinkLimit?: number;
  wordSpaceStretchLimit?: number | 'none';
  punctuationTrimStart?: boolean;
  hangFirst?: boolean;
  hangLast?: boolean;
  punctuationTrimEnd?: boolean;
  punctuationSpaceEnd?: boolean;
  punctuationTrimParagraphStart?: boolean;
  punctuationTrimStartExceptFirst?: boolean;
  punctuationTrimEndExceptFullstop?: boolean;
  punctuationTrimAll?: boolean;
  latinLigatures?: boolean;
  forcedLigatures?: string[];
  looseLineStart?: boolean;
  kinsoku?: import('./types').TextStyle['kinsoku'];
  lineBreakAutoAh?: boolean;
  lineBreakWp?: boolean;
  lineAlignGrowDownWp?: boolean;
  punctuationSpacing?: number;
  lineStackingStrategy?: 'max-height' | 'line-height' | 'font-height';
  xslLineStacking?: boolean;
  xslLetterSpacing?: boolean;
  keepLineEndSpace?: boolean;
  collapseSpaces?: boolean;
  boxLineHalfLeading?: boolean;
  primaryFontMetrics?: boolean;
  inlineBoxFontMetrics?: boolean;
  fontBaseline?: boolean;
  /** line-height: normal の行で、既定の書体の上下も数える (TextStyle.normalLineHeightAllFonts。ブラウザの既定のスタイル) */
  normalLineHeightAllFonts?: boolean;
  primaryFontByLang?: boolean;
  noStrut?: boolean;
  lineHeightQuirk?: boolean;
  blockLeadingMaxHeight?: boolean;
  lineHeightShiftAdjustment?: 'consider-shifts' | 'disregard-shifts';
  lineHeightDiscard?: boolean;
  lineHeightPrecedence?: number | 'force';
  fontLineMetrics?: boolean;
  hyphenate?: boolean;
  language?: string;
  hyphenLimits?: HyphenLimits;
  rubyOverhang?: boolean;
  rubyAlign?: RubyAlign;
  kerning?: boolean;
  synthesizeWeight?: boolean;
  synthesizeStyle?: boolean;
  synthesizeSmallCaps?: boolean;
  fontFeatures?: string[];
  fontPalette?: import('./colorGlyph').FontPaletteStyle;
  textOrientation?: 'mixed' | 'upright' | 'sideways';
  /** 横書きの字の向き (TextStyle.glyphOrientationHorizontal) */
  glyphOrientationHorizontal?: 0 | 90 | 180 | 270;
  glyphFlip?: boolean;
  /** 行内の要素の relative-position のずらしを、祖先の行内の要素の分まで足したもの (TextStyle.relativeShift) */
  relShift?: { x: number; y: number };
  /**
   * 子に relShift を受け継がせない (行内のコンテナー fo:inline-container。コンテナーは行の中の 1 つの箱として relShift でずれるので、
   * 中の行の並びがもう 1 度ずれないように。受け継がない)
   */
  relShiftStop?: true;
  /** 行の中を逆の向きに進める (TextStyle.inlineReverse。writing-mode: sideways-lr) */
  inlineReverse?: boolean;
  /** 行の終わりではみ出した字の描き方 (TextStyle.textOverflow) */
  textOverflow?: import('./types').TextStyle['textOverflow'];
  wordSpaceShrink?: boolean;
  lineNumber?: import('./types').LineNumbering;
  revisionBar?: import('./types').RevisionBar;
  changeBars?: import('./types').RevisionBar[];
  direction?: 'ltr' | 'rtl';
  /** unicode-bidi (引き継がない) */
  unicodeBidi?: import('./types').TextStyle['unicodeBidi'];
  fontStretch?: number;
  textDecoration?: import('./types').TextStyle['textDecoration'];
  fontSize: number;
  lineHeight: number;
  /** lineHeight が line-height: normal から決めた値か (TextStyle.lineHeightNormal) */
  lineHeightNormal?: boolean;
  /** 長さで指定された行送り (継承される)。lineHeight より優先 */
  lineHeightPt?: number;
  color: string;
  textAlign: TextAlign;
  textAlignLast?: TextAlign;
  textJustify?: import('./types').TextStyle['textJustify'];
  textStroke?: import('./types').TextStyle['textStroke'];
  textShadow?: import('./types').BoxShadow[];
  fontLanguageOverride?: string;
  fontSizeAdjust?: import('./types').FontSizeAdjust | null;
  noWrap?: boolean;
  /** 行の並べ方の選び方 (TextStyle.textWrapStyle) */
  textWrapStyle?: 'auto' | 'balance' | 'pretty';
  /** 段落の最後の行の 1 語を避ける (TextStyle.avoidWidowWords) */
  avoidWidowWords?: { minLength?: number; minRatio?: number } | false;
  /** 段落の最後の行の字に数えない約物 (TextStyle.avoidWidowPunctuation) */
  avoidWidowPunctuation?: { extra?: string } | false;
  alignOverflow?: boolean;
  overflowWrap?: 'normal' | 'break-word' | 'anywhere';
  wordBreak?: 'normal' | 'break-all' | 'keep-all';
  lineBreak?: 'auto' | 'strict' | 'normal' | 'loose' | 'anywhere';
  breakClear?: 'start' | 'end' | 'both';
  textIndent: number;
  textIndentHanging?: boolean;
  lastLineEndIndent?: number;
  /** 基線の表 (XSL-FO の scaled-baseline-table。主な基線の名前と、表の字の大きさ・書体の書式)。無ければ、行の書式の alphabetic の表 */
  baselineTable?: { dom: import('./types').BaselineName; st: ResolvedStyle };
  /** XSL-FO の fo:character の suppress-at-line-break・treat-as-word-space (TextStyle の同じ名前。継承しない) */
  suppressAtBreak?: 'suppress' | 'retain';
  treatAsWordSpace?: boolean;
  /** 字の上の高さ・下の深さ (pt。TextStyle.textAltitude・textDepth。継承しない) */
  textAltitude?: number;
  textDepth?: number;
  /** 空白の字に飾りの線を引かない (TextStyle.scoreSpaces) */
  scoreSpaces?: false;
  /** 回り込みの食い込みのずらし方 (TextStyle.intrusionDisplace) */
  intrusionDisplace?: 'auto' | 'none' | 'line' | 'indent' | 'block';
  textIndentEachLine?: boolean;
  letterSpacing: number;
  wordSpacing?: number;
  /** タブ位置の間隔 (TextStyle.tabSize。CSS の tab-size) */
  tabSize?: number | { length: number };
  fixedLetterSpacing?: boolean;
  letterSpacingStretch?: number;
  letterSpacingShrink?: number;
  rubyScale: number;
  hanging: boolean;
  orphans: number;
  widows: number;
  wm: WritingMode;
}

/**
 * 字のノードは余白・罫線・子を持たないので、変更できない共有の空のものを使う (字ごとに作らない。
 * 書き換えようとすれば例外になる)
 */
const NO_EDGES = Object.freeze(zeroEdges()) as Edges;
const NO_BORDER = Object.freeze({}) as BorderStyle;
const NO_CHILDREN = Object.freeze([]) as unknown as LNode[];

type Decoration = NonNullable<import('./types').TextStyle['textDecoration']>;
/**
 * 飾りの線の指定を、親の指定に重ねる。線の種類・太さ・下線のずらしは、線を指定した要素のもの (CSS Text Decoration 3 §2.2・同 4 §2.4・§2.8:
 * その要素から出た線にだけ効く) なので、子が指定し直した線には、子の値だけを使う (親の値を残さない)
 */
function mergeDecoration(p: Decoration | undefined, n: Decoration): Decoration {
  const out: Decoration = { ...p, ...n, ...(p?.colors || n.colors ? { colors: { ...p?.colors, ...n.colors } } : {}) };
  for (const key of ['styles', 'thickness'] as const) {
    if (!p?.[key] && !n[key]) continue;
    const m: Record<string, unknown> = { ...p?.[key] };
    for (const k of ['underline', 'overline', 'lineThrough'] as const) {
      if (n[k] === undefined) continue;
      if (n[key]?.[k] !== undefined) m[k] = n[key]![k];
      else delete m[k];
    }
    if (Object.keys(m).length) out[key] = m as never;
    else delete out[key];
  }
  if (n.underline !== undefined && n.underlineOffset === undefined) delete out.underlineOffset;
  if (n.underline !== undefined && n.underlinePosition === undefined) delete out.underlinePosition;
  if ((n.underline !== undefined || n.overline !== undefined) && n.skipInk === undefined) delete out.skipInk;
  return out;
}

/**
 * 字のノード (newNode('glyph', …) と同じ中身)。欄を 1 つのリテラルに並べて作る: newNode の、既定の欄のリテラルに後から欄を足す作り方では、
 * 欄の数がオブジェクトの中に取った枠を超え、字ごとに、外に欄の置き場 (約 40 バイト) を持っていた (字は文書のノードの大半を占める)
 */
export function glyphLeaf(wm: WritingMode, isize: number, bsize: number, glyph: GlyphPayload, src: string | undefined, cite?: string): LNode {
  const n: LNode = { kind: 'glyph', wm, i: 0, b: 0, isize, bsize, margin: NO_EDGES, padding: NO_EDGES, border: NO_BORDER, children: NO_CHILDREN, src, glyph };
  if (cite) n.cite = cite;
  return n;
}

export function newNode(kind: LKind, wm: WritingMode, extra: Partial<LNode> = {}): LNode {
  const leaf = kind === 'glyph';
  return {
    kind,
    wm,
    i: 0,
    b: 0,
    isize: 0,
    bsize: 0,
    margin: leaf ? NO_EDGES : zeroEdges(),
    padding: leaf ? NO_EDGES : zeroEdges(),
    border: leaf ? NO_BORDER : {},
    children: leaf ? NO_CHILDREN : [],
    ...extra,
  };
}

export function resolveStyle(parent: ResolvedStyle, n: BaseNode): ResolvedStyle {
  const st = resolveStyleBase(parent, n);
  // 可変フォントのある文書だけ: 書体の名前に、軸の値の指定の印を付ける
  if (parent.varAxes) applyVariation(st, parent, n);
  return st;
}

/**
 * 可変フォントの軸の値の指定を、書体の名前に付ける (CSS Fonts 4 §7.2 の、性質から決まる値)。読み込んだ書体が持つ軸のものだけを付ける:
 *  - wdth: font-stretch (font-width。§2.3) の百分率
 *  - ital・slnt: font-style の italic・oblique <角度> (§2.4)
 *  - opsz: font-optical-sizing が auto のときの、字の大きさ (§8.1。単位は fontOpticalSizeUnit: 既定は pt、HTML + CSS の文書は CSS px)
 *  - font-variation-settings (§8.2)
 * 太さ (wght) は、書体を引くときの太さで渡る
 */
function applyVariation(st: ResolvedStyle, parent: ResolvedStyle, n: BaseNode) {
  const axes = parent.varAxes!;
  st.varAxes = axes;
  const base = n.fontFamily ?? parent.fontFamilyBase ?? parent.fontFamily;
  st.fontFamilyBase = splitVariation(base)[0];
  st.obliqueAngle = n.fontStyle ? (n.fontStyle === 'italic' ? n.fontObliqueAngle : undefined) : parent.obliqueAngle;
  st.fontVariationSettings = n.fontVariationSettings ?? parent.fontVariationSettings;
  st.fontOpticalSizing = n.fontOpticalSizing ?? parent.fontOpticalSizing;
  st.fontOpticalSizeUnit = n.fontOpticalSizeUnit ?? parent.fontOpticalSizeUnit;
  const req: VariationRequest = {};
  if (st.fontStretch !== undefined && st.fontStretch !== 1 && axes.has('wdth')) req.wdth = st.fontStretch * 100;
  if (st.italic && (axes.has('ital') || axes.has('slnt'))) {
    if (st.obliqueAngle !== undefined) req.slnt = st.obliqueAngle;
    else req.ital = true;
  }
  if (st.fontOpticalSizing !== 'none' && axes.has('opsz')) req.opsz = opticalSize(st.fontSize, st.fontOpticalSizeUnit);
  if (st.fontVariationSettings) {
    for (const [tag, v] of Object.entries(st.fontVariationSettings)) if (axes.has(tag)) (req.settings ??= {})[tag] = v;
  }
  st.fontFamily = st.fontFamilyBase + variationSuffix(req);
  const marks = parent.shapeMarks;
  if (marks) {
    st.shapeMarks = marks;
    const spec: VariationRequest = { ...req };
    if (marks.wdth) delete spec.wdth;
    if (marks.ital) {
      delete spec.ital;
      delete spec.slnt;
    }
    st.fontFamilySpec = st.fontFamilyBase + variationSuffix(spec);
  }
}

function resolveStyleBase(parent: ResolvedStyle, n: BaseNode): ResolvedStyle {
  return {
    fontFamily: n.fontFamily ?? parent.fontFamily,
    fontWeight: n.fontWeight ?? parent.fontWeight,
    italic: n.fontStyle ? n.fontStyle === 'italic' : parent.italic,
    textAutospace: n.textAutospace ?? parent.textAutospace,
    textAutospaceWidth: n.textAutospaceWidth ?? parent.textAutospaceWidth,
    textAutospaceKinds: n.textAutospaceKinds ?? parent.textAutospaceKinds,
    textAutospacePunct: n.textAutospacePunct ?? parent.textAutospacePunct,
    textAutospaceReplace: n.textAutospaceReplace ?? parent.textAutospaceReplace,
    textAutospaceIdeographicSpace: n.textAutospaceIdeographicSpace ?? parent.textAutospaceIdeographicSpace,
    textAutospaceUnicode: n.textAutospaceUnicode ?? parent.textAutospaceUnicode,
    justifyPunctuationAh: n.justifyPunctuationAh ?? parent.justifyPunctuationAh,
    punctuationSqueeze: n.punctuationSqueeze ?? parent.punctuationSqueeze,
    lineSqueezeMax: n.lineSqueezeMax ?? parent.lineSqueezeMax,
    lineSqueezeBeyondMax: n.lineSqueezeBeyondMax ?? parent.lineSqueezeBeyondMax,
    noSpaceSqueeze: n.noSpaceSqueeze ?? parent.noSpaceSqueeze,
    ambiguousWideBreak: n.ambiguousWideBreak ?? parent.ambiguousWideBreak,
    textJustifyTrim: n.textJustifyTrim ?? parent.textJustifyTrim,
    lineAdjust: n.lineAdjust ?? parent.lineAdjust,
    wordSqueezeJustifiedOnly: n.wordSqueezeJustifiedOnly ?? parent.wordSqueezeJustifiedOnly,
    wordSpaceShrinkLimit: n.wordSpaceShrinkLimit ?? parent.wordSpaceShrinkLimit,
    wordSpaceStretchLimit: n.wordSpaceStretchLimit ?? parent.wordSpaceStretchLimit,
    punctuationTrimStart: n.punctuationTrimStart ?? parent.punctuationTrimStart,
    hangFirst: n.hangFirst ?? parent.hangFirst,
    hangLast: n.hangLast ?? parent.hangLast,
    punctuationTrimEnd: n.punctuationTrimEnd ?? parent.punctuationTrimEnd,
    punctuationSpaceEnd: n.punctuationSpaceEnd ?? parent.punctuationSpaceEnd,
    punctuationTrimParagraphStart: n.punctuationTrimParagraphStart ?? parent.punctuationTrimParagraphStart,
    punctuationTrimStartExceptFirst: n.punctuationTrimStartExceptFirst ?? parent.punctuationTrimStartExceptFirst,
    punctuationTrimEndExceptFullstop: n.punctuationTrimEndExceptFullstop ?? parent.punctuationTrimEndExceptFullstop,
    punctuationTrimAll: n.punctuationTrimAll ?? parent.punctuationTrimAll,
    latinLigatures: n.latinLigatures ?? parent.latinLigatures,
    forcedLigatures: n.forcedLigatures ?? parent.forcedLigatures,
    looseLineStart: n.looseLineStart ?? parent.looseLineStart,
    // 禁則の文字の 4 つの名前は、それぞれ継承され、書いた名前だけを上書きする
    kinsoku: n.kinsoku ? { ...parent.kinsoku, ...n.kinsoku } : parent.kinsoku,
    lineBreakAutoAh: n.lineBreakAutoAh ?? parent.lineBreakAutoAh,
    lineBreakWp: n.lineBreakWp ?? parent.lineBreakWp,
    lineAlignGrowDownWp: n.lineAlignGrowDownWp ?? parent.lineAlignGrowDownWp,
    punctuationSpacing: n.punctuationSpacing ?? parent.punctuationSpacing,
    lineStackingStrategy: n.lineStackingStrategy ?? parent.lineStackingStrategy,
    xslLineStacking: n.xslLineStacking ?? parent.xslLineStacking,
    xslLetterSpacing: n.xslLetterSpacing ?? parent.xslLetterSpacing,
    keepLineEndSpace: n.keepLineEndSpace ?? parent.keepLineEndSpace,
    collapseSpaces: n.collapseSpaces ?? parent.collapseSpaces,
    boxLineHalfLeading: n.boxLineHalfLeading ?? parent.boxLineHalfLeading,
    primaryFontMetrics: n.primaryFontMetrics ?? parent.primaryFontMetrics,
    inlineBoxFontMetrics: n.inlineBoxFontMetrics ?? parent.inlineBoxFontMetrics,
    fontBaseline: n.fontBaseline ?? parent.fontBaseline,
    normalLineHeightAllFonts: n.normalLineHeightAllFonts ?? parent.normalLineHeightAllFonts,
    primaryFontByLang: n.primaryFontByLang ?? parent.primaryFontByLang,
    noStrut: n.noStrut ?? parent.noStrut,
    lineHeightQuirk: n.lineHeightQuirk ?? parent.lineHeightQuirk,
    blockLeadingMaxHeight: n.blockLeadingMaxHeight ?? parent.blockLeadingMaxHeight,
    lineHeightShiftAdjustment: n.lineHeightShiftAdjustment ?? parent.lineHeightShiftAdjustment,
    lineHeightDiscard: n.lineHeightDiscard ?? parent.lineHeightDiscard,
    lineHeightPrecedence: n.lineHeightPrecedence ?? parent.lineHeightPrecedence,
    fontLineMetrics: n.fontLineMetrics ?? parent.fontLineMetrics,
    hyphenate: n.hyphenate ?? parent.hyphenate,
    language: n.language ?? parent.language,
    hyphenLimits: n.hyphenLimits ?? parent.hyphenLimits,
    rubyOverhang: n.rubyOverhang ?? parent.rubyOverhang,
    rubyAlign: n.rubyAlign ?? parent.rubyAlign,
    kerning: n.kerning ?? parent.kerning,
    synthesizeWeight: n.synthesizeWeight ?? parent.synthesizeWeight,
    synthesizeStyle: n.synthesizeStyle ?? parent.synthesizeStyle,
    synthesizeSmallCaps: n.synthesizeSmallCaps ?? parent.synthesizeSmallCaps,
    fontFeatures: n.fontFeatures ?? parent.fontFeatures,
    fontPalette: n.fontPalette ?? parent.fontPalette,
    textOrientation: n.textOrientation ?? parent.textOrientation,
    glyphOrientationHorizontal: n.glyphOrientationHorizontal ?? parent.glyphOrientationHorizontal,
    glyphFlip: n.glyphFlip ?? parent.glyphFlip,
    relShift: n.relativeShift
      ? { x: n.relativeShift.x + (parent.relShiftStop ? 0 : (parent.relShift?.x ?? 0)), y: n.relativeShift.y + (parent.relShiftStop ? 0 : (parent.relShift?.y ?? 0)) }
      : parent.relShiftStop
        ? undefined
        : parent.relShift,
    // relative-position のずらしは、行内のコンテナーの中の行の並びには受け継がない (XSL 1.1 §7.13.5・CSS2 §9.4.3: ずらすのはその箱だけ)
    ...((n as { type?: string }).type === 'inline-container' ? { relShiftStop: true as const } : {}),
    ...((n.inlineReverse ?? parent.inlineReverse) ? { inlineReverse: true } : {}),
    ...((n.textOverflow ?? parent.textOverflow) ? { textOverflow: n.textOverflow ?? parent.textOverflow } : {}),
    wordSpaceShrink: n.wordSpaceShrink ?? parent.wordSpaceShrink,
    lineNumber: n.lineNumber ? { ...parent.lineNumber, ...n.lineNumber } : parent.lineNumber,
    revisionBar: n.revisionBar ?? parent.revisionBar,
    changeBars: n.changeBars ?? parent.changeBars,
    direction: n.direction ?? parent.direction,
    unicodeBidi: n.unicodeBidi,
    fontStretch: n.fontStretch ?? parent.fontStretch,
    // text-decoration は子の文字にも引き継がれる (§7.17.4)。子の指定は親の指定に重ねる
    textDecoration: n.textDecoration ? mergeDecoration(parent.textDecoration, n.textDecoration) : parent.textDecoration,
    fontSize: n.fontSize ?? parent.fontSize,
    lineHeight: n.lineHeight ?? parent.lineHeight,
    // normal の印: 行送りを指定し直したら (比でも長さでも)、指定の側に従う
    lineHeightNormal: n.lineHeightNormal ?? (n.lineHeight !== undefined || n.lineHeightPt !== undefined ? undefined : parent.lineHeightNormal),
    // 比で指定し直されたら長さの指定は解除、長さで指定されたらそれを継承
    lineHeightPt: n.lineHeightPt ?? (n.lineHeight !== undefined ? undefined : parent.lineHeightPt),
    color: n.color ?? parent.color,
    textAlign: n.textAlign ?? parent.textAlign,
    textAlignLast: n.textAlignLast ?? parent.textAlignLast,
    textJustify: n.textJustify ?? parent.textJustify,
    textShadow: n.textShadow ?? parent.textShadow,
    textStroke: n.textStroke !== undefined ? n.textStroke : parent.textStroke,
    fontLanguageOverride: n.fontLanguageOverride ?? parent.fontLanguageOverride,
    fontSizeAdjust: n.fontSizeAdjust !== undefined ? n.fontSizeAdjust : parent.fontSizeAdjust,
    noWrap: n.noWrap ?? parent.noWrap,
    textWrapStyle: n.textWrapStyle ?? parent.textWrapStyle,
    avoidWidowWords: n.avoidWidowWords ?? parent.avoidWidowWords,
    avoidWidowPunctuation: n.avoidWidowPunctuation ?? parent.avoidWidowPunctuation,
    alignOverflow: n.alignOverflow ?? parent.alignOverflow,
    overflowWrap: n.overflowWrap ?? parent.overflowWrap,
    wordBreak: n.wordBreak ?? parent.wordBreak,
    lineBreak: n.lineBreak ?? parent.lineBreak,
    breakClear: n.breakClear,
    suppressAtBreak: n.suppressAtBreak,
    treatAsWordSpace: n.treatAsWordSpace,
    textAltitude: n.textAltitude,
    textDepth: n.textDepth,
    // 基線の表 (XSL 1.1 §7.14.5): 子の auto の要素へ伝わる (inlineFlatten.ts の flattenInlineElement が、決め直した inline で書く)
    baselineTable: parent.baselineTable,
    textIndent: n.textIndent ?? parent.textIndent,
    textIndentHanging: n.textIndentHanging ?? parent.textIndentHanging,
    lastLineEndIndent: n.lastLineEndIndent ?? parent.lastLineEndIndent,
    intrusionDisplace: n.intrusionDisplace ?? parent.intrusionDisplace,
    scoreSpaces: n.scoreSpaces === undefined ? parent.scoreSpaces : n.scoreSpaces ? undefined : false,
    textIndentEachLine: n.textIndentEachLine ?? parent.textIndentEachLine,
    letterSpacing: n.letterSpacing ?? parent.letterSpacing,
    wordSpacing: n.wordSpacing ?? parent.wordSpacing,
    tabSize: n.tabSize ?? parent.tabSize,
    fixedLetterSpacing: n.fixedLetterSpacing ?? parent.fixedLetterSpacing,
    letterSpacingStretch: n.letterSpacingStretch ?? parent.letterSpacingStretch,
    letterSpacingShrink: n.letterSpacingShrink ?? parent.letterSpacingShrink,
    rubyScale: n.rubyScale ?? parent.rubyScale,
    hanging: n.hangingPunctuation ?? parent.hanging,
    orphans: n.orphans ?? parent.orphans,
    widows: n.widows ?? parent.widows,
    wm: n.writingMode ?? parent.wm,
  };
}

/** 1 行の行送り (pt)。長さの指定があればそれ、無ければ文字サイズ × 比 */
export function lineHeightOf(st: ResolvedStyle): number {
  return st.lineHeightPt ?? st.fontSize * st.lineHeight;
}
