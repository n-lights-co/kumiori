/**
 * 互換のプロファイル: 他の組版ソフトに合わせる切り替えを、製品ごとに 1 つの表にまとめる (design/compat-profiles.md)。
 * 内部の作りだけ (公開の API にはしない)。compat.ts の関数 (styleCascadeOptions・htmlImportCompatOptions・compatLayoutOptions・compatPdfOptions) は、
 * この表の欄を返す。
 *
 * 決め (design/compat-profiles.md の 4):
 *  - 読み込みが論理ツリーの節に押す印 (LTable の collapseSpillAh など) は、いまのまま節に押し、押すかどうかをこの表から取る (組版の読む所は変えない)
 *  - 切り替えの名前は、いまの名前 (語尾 Ah: アンテナハウス AH Formatter、Wp: WeasyPrint) のまま。2 つ以上の製品で使うものは、製品によらない名前
 *  - 製品ごとに全部の欄を書く (既定との差を重ねない)。欄の一覧は型 (Full) で決め、書き漏らしは型の誤りになる。null・false の欄は、
 *    組む所に渡す前に落とす (profileOptions。渡る設定は、表にまとめる前と同じ)
 *
 * 接頭辞・名前空間の付いた拡張 (CSS の -ah-・XSL-FO の axf:) は、どのプロファイルでも読むので、ここには入れない (CLAUDE.md の「仕様の根拠」)。
 * 接頭辞の無い名前に足された拡張の値 (cmyk() など) を読むかは、カスケードの ahPagedValues などで、互換のプロファイルのときだけ読む。
 */
import { AH_BORDER_KEYWORDS, type CascadeOptions } from './cssCascade';
import type { HtmlImportOptions } from './htmlImport';
import type { LayoutOptions } from './layoutEngine';
import type { PdfRenderOptions } from './pdfRenderer';

/** プロファイルの名前: HTML の既定のスタイル (TypesetOptions.style) の値と、XSL-FO の compat の値 */
export type CompatProfileId = 'kumiori' | 'browser' | 'browser-margin' | 'ah' | 'vivliostyle' | 'weasyprint' | 'fo-spec' | 'fo-antenna';

/** 欄の全部を書かせる型 (使わない欄は null と書く。欄は省けない) */
type Full<T> = { [K in keyof T]-?: NonNullable<T[K]> | null };

/** カスケード (HTML) の切り替えの欄 */
type CascadeKeys = 'noBorderSnap' | 'borderKeywords' | 'ahBorderStyles' | 'ahCounterFlags' | 'ahAttrNumber' | 'ahPagedValues' | 'fontSizeKeywordsWp' | 'noThCenterWp';
/** 読み込み (HTML) の切り替えの欄 */
type HtmlImportKeys =
  | 'normalLineHeightAllFonts'
  | 'pdfRangeFirstPage'
  | 'blankPageName'
  | 'autospaceWidth'
  | 'autospaceLatinOnly'
  | 'footnoteMarkerOutside'
  | 'pageContextFontSize'
  | 'pageBorderKeywords'
  | 'pageGroupFirst'
  | 'pageSidesByNumber'
  | 'columnsDiscardEndMargin'
  | 'columnsDiscardStartMargin'
  | 'tableCollapseSpillAh'
  | 'tableRowspanMiddleAh'
  | 'avoidRowOverflowAh'
  | 'avoidPageColumnsAh'
  | 'primaryFontByLangAh'
  | 'emBoxBaselineAh'
  | 'superShiftAh'
  | 'pseudoInlineBoxAh'
  | 'textAlignInsideOutsideAh'
  | 'lineBreakAutoAh'
  | 'inlineMarginStartAtWrapAh'
  | 'runningFontFromPageContextAh'
  | 'jaDefaultsAh'
  | 'footnoteCallLineHeightFromParent'
  | 'leaderFromStart'
  | 'ahObsoleteListStyles'
  | 'tableAutoWidthAh'
  | 'tableHeaderWithBodyAh'
  | 'ahCounterPagePhysical'
  | 'ahCssExtensions'
  | 'idLinesSeparateMarginsWp'
  | 'cellOrphansSplitWp'
  | 'marginInPaddedBoxWp'
  | 'noCellEdgeAvoidWp'
  | 'unresolvedCitationEmptyWp'
  | 'flexSingleLineFullWp'
  | 'absTableBoxWp'
  | 'superSubShiftWp'
  | 'lineBreakWp'
  | 'tableInterpolateAllWp'
  | 'glyphSizePangoWp'
  | 'kernWithinTextWp'
  | 'lineAlignGrowDownWp';
/** 組版の切り替えの欄 */
type LayoutKeys = 'kernAh' | 'kanaKernAh' | 'lineFitToleranceAh' | 'fixedColumnBordersAh';
/** PDF の切り替えの欄 */
type PdfKeys = 'svgFontUniqueNames' | 'svgRootOverflowVisible' | 'svgMarkerOverflowVisible';

/** 互換のプロファイル (内部の型) */
export interface CompatProfile {
  id: CompatProfileId;
  /** 合わせる製品と、確かめた所 (根拠)。合わせる製品の無いプロファイル (kumiori・fo-spec) は undefined */
  product: string | undefined;
  /**
   * カスケード (cssCascade.ts の CascadeOptions)。ahRelativeWeight は、bolder・lighter を @font-face の書体の太さから決めるか
   * (文書の CSS と書体のファイルで決まる関数なので、compat.ts の ahCascadeOptions が作る)
   */
  cascade: Full<Pick<CascadeOptions, CascadeKeys>> & { ahRelativeWeight: boolean };
  /** HTML の読み込み (htmlImport.ts の HtmlImportOptions) */
  htmlImport: Full<Pick<HtmlImportOptions, HtmlImportKeys>>;
  /** XSL-FO の読み込み: アンテナハウス互換か (xslfoImport.ts の Importer.spec の裏返し) */
  foAntenna: boolean;
  /** 組版 (layoutEngine.ts の LayoutOptions) */
  layout: Full<Pick<LayoutOptions, LayoutKeys>>;
  /** PDF (pdfRenderer.ts の PdfRenderOptions) */
  pdf: Full<Pick<PdfRenderOptions, PdfKeys>>;
  /** フォントの幅の照合 (FontManager.widthMatchAh): font-stretch で近い幅のフォントを選び、残りを字形の拡縮で埋める */
  widthMatchAh: boolean;
}

/** カスケードの欄の、何もしない値 */
const CASCADE_OFF: CompatProfile['cascade'] = {
  noBorderSnap: null,
  borderKeywords: null,
  ahBorderStyles: null,
  ahCounterFlags: null,
  ahAttrNumber: null,
  ahPagedValues: null,
  fontSizeKeywordsWp: null,
  noThCenterWp: null,
  ahRelativeWeight: false,
};
/** HTML の読み込みの欄の、何もしない値 */
const HTML_IMPORT_OFF: CompatProfile['htmlImport'] = {
  normalLineHeightAllFonts: null,
  pdfRangeFirstPage: null,
  blankPageName: null,
  autospaceWidth: null,
  autospaceLatinOnly: null,
  footnoteMarkerOutside: null,
  pageContextFontSize: null,
  pageBorderKeywords: null,
  pageGroupFirst: null,
  pageSidesByNumber: null,
  columnsDiscardEndMargin: null,
  columnsDiscardStartMargin: null,
  tableCollapseSpillAh: null,
  tableRowspanMiddleAh: null,
  avoidRowOverflowAh: null,
  avoidPageColumnsAh: null,
  primaryFontByLangAh: null,
  emBoxBaselineAh: null,
  superShiftAh: null,
  pseudoInlineBoxAh: null,
  textAlignInsideOutsideAh: null,
  lineBreakAutoAh: null,
  inlineMarginStartAtWrapAh: null,
  runningFontFromPageContextAh: null,
  jaDefaultsAh: null,
  footnoteCallLineHeightFromParent: null,
  leaderFromStart: null,
  ahObsoleteListStyles: null,
  tableAutoWidthAh: null,
  tableHeaderWithBodyAh: null,
  ahCounterPagePhysical: null,
  ahCssExtensions: null,
  idLinesSeparateMarginsWp: null,
  cellOrphansSplitWp: null,
  marginInPaddedBoxWp: null,
  noCellEdgeAvoidWp: null,
  unresolvedCitationEmptyWp: null,
  flexSingleLineFullWp: null,
  absTableBoxWp: null,
  superSubShiftWp: null,
  lineBreakWp: null,
  tableInterpolateAllWp: null,
  glyphSizePangoWp: null,
  kernWithinTextWp: null,
  lineAlignGrowDownWp: null,
};
const LAYOUT_OFF: CompatProfile['layout'] = { kernAh: null, kanaKernAh: null, lineFitToleranceAh: null, fixedColumnBordersAh: null };
const PDF_OFF: CompatProfile['pdf'] = { svgFontUniqueNames: null, svgRootOverflowVisible: null, svgMarkerOverflowVisible: null };

/**
 * カスケードの、罫線の太さを画素に丸めない (noBorderSnap)。CSS Values 4 の丸め (snap as a border width) は機器の画素に合わせるもので、PDF には画素が無い
 * (0.3pt の罫線は 0.3pt で描く。WeasyPrint も同じ)。browser・browser-margin・vivliostyle は、ブラウザ (Chromium) と同じに、1px 未満を 1px に切り上げ、
 * それより太い線は画素に切り捨てる (丸める)
 */
const NO_BORDER_SNAP = true;

/** 既定のスタイル (kumiori): 合わせる製品は無い。罫線を丸めないだけ */
const KUMIORI: CompatProfile = {
  id: 'kumiori',
  product: undefined,
  cascade: { ...CASCADE_OFF, noBorderSnap: NO_BORDER_SNAP },
  htmlImport: { ...HTML_IMPORT_OFF },
  foAntenna: false,
  layout: { ...LAYOUT_OFF },
  pdf: { ...PDF_OFF },
  widthMatchAh: false,
};

/**
 * ブラウザの既定のスタイル (browser・browser-margin。お手本は Chromium): line-height: normal を、既定のフォントでも
 * フォントの値 (hhea の ascent + descent + lineGap) で決め、代わりのフォントとして使われた既定のフォントの上下も行の高さに数える
 * (CSS Inline 3 §5.3・§6.4、CSS 2.1 §10.8.1。normalLineHeightAllFonts)。ほかのスタイルは、既定のフォントの normal を字の大きさの 1.2 倍にする
 */
const BROWSER: CompatProfile = {
  id: 'browser',
  product: 'Chromium (ブラウザの既定のスタイルと行の高さ)',
  cascade: { ...CASCADE_OFF },
  htmlImport: { ...HTML_IMPORT_OFF, normalLineHeightAllFonts: true },
  foAntenna: false,
  layout: { ...LAYOUT_OFF },
  pdf: { ...PDF_OFF },
  widthMatchAh: false,
};

/** アンテナハウス AH Formatter の HTML + CSS の組み方 (--style ah)。根拠は欄ごとのコメントと、見本の PDF (『CSSページ組版入門』第 4 版など) */
const AH: CompatProfile = {
  id: 'ah',
  product: 'アンテナハウス AH Formatter (HTML + CSS。見本: 『CSSページ組版入門』第 4 版・アンテナハウスのサンプル)',
  cascade: {
    ...CASCADE_OFF,
    noBorderSnap: NO_BORDER_SNAP,
    // thin・medium・thick の太さ (px)
    borderKeywords: AH_BORDER_KEYWORDS,
    // アンテナハウスの線種・counter() の拡張・数の式の中の型の無い attr()・接頭辞の無い名前に足された印刷の値 (cmyk() など)
    ahBorderStyles: true,
    ahCounterFlags: true,
    ahAttrNumber: true,
    ahPagedValues: true,
    // bolder・lighter を @font-face で定義した書体の太さから決める (CSS 2.1 §15.6。compat.ts の ahCascadeOptions)
    ahRelativeWeight: true,
  },
  htmlImport: {
    ...HTML_IMPORT_OFF,
    // 背景の画像の、PDF のページの範囲は、最初のページだけを敷く (見本の PDF の並べ方。assets.ts の backgroundPdfSrc)
    pdfRangeFirstPage: true,
    // 白ページは前のページの名前のページにする
    blankPageName: 'previous',
    autospaceWidth: 0.25,
    // 和欧間のアキの相手は、ラテン文字・数字だけ (これまでの範囲)。見本の PDF (CSS-Print 第 4 版) には、和字とギリシャ文字・キリル文字などが
    // 本文で隣り合う所が無く、AH Formatter が CSS Text 4 §8.4.1 の範囲まで空けるかを確かめられないため
    autospaceLatinOnly: true,
    footnoteMarkerOutside: true,
    pageContextFontSize: 10,
    // @page・余白の箱の罫線の thin・medium・thick も、文書の要素の罫線 (cascade の borderKeywords。px) と同じ太さ (pt)
    pageBorderKeywords: { thin: AH_BORDER_KEYWORDS.thin * 0.75, medium: AH_BORDER_KEYWORDS.medium * 0.75, thick: AH_BORDER_KEYWORDS.thick * 0.75 },
    pageGroupFirst: true,
    // ページの左右をページ番号の偶奇で決め、ページ番号を振り直す組の前に、偶奇を合わせる白ページを入れる: AH Formatter がそう組むかを確かめられていないので、
    // これまでの動きのまま
    pageSidesByNumber: true,
    columnsDiscardEndMargin: true,
    columnsDiscardStartMargin: true,
    tableCollapseSpillAh: true,
    tableRowspanMiddleAh: true,
    avoidRowOverflowAh: true,
    avoidPageColumnsAh: true,
    primaryFontByLangAh: true,
    emBoxBaselineAh: true,
    superShiftAh: true,
    pseudoInlineBoxAh: true,
    textAlignInsideOutsideAh: true,
    lineBreakAutoAh: true,
    inlineMarginStartAtWrapAh: true,
    runningFontFromPageContextAh: true,
    jaDefaultsAh: true,
    footnoteCallLineHeightFromParent: true,
    leaderFromStart: true,
    ahObsoleteListStyles: true,
    tableAutoWidthAh: true,
    tableHeaderWithBodyAh: true,
    ahCounterPagePhysical: true,
    ahCssExtensions: true,
  },
  foAntenna: false,
  // 字の組の詰め方 (kernAh)、全角の仮名・漢字にもフォントのカーニングを当てる (kanaKernAh。XSL-FO の互換モードでは当てない)、
  // 行がページに入るかの判定の許容 (lineFitToleranceAh)、列の幅の指定の無い固定の列幅の表の列の配り方 (fixedColumnBordersAh)
  layout: { kernAh: true, kanaKernAh: true, lineFitToleranceAh: true, fixedColumnBordersAh: true },
  // SVG の font-family に書いた PostScript 名・完全な名前でもフォントを選び、SVG の根元の overflow を visible にする
  pdf: { ...PDF_OFF, svgFontUniqueNames: true, svgRootOverflowVisible: true },
  widthMatchAh: true,
};

/**
 * Vivliostyle の既定のスタイル (--style vivliostyle): 和欧間のアキの相手は、ラテン文字・数字だけ (これまでの範囲)。和字とギリシャ文字などが
 * 隣り合う所を、見本で確かめられていないため。ページの左右はページ番号の偶奇 (Vivliostyle がそう組むかを確かめられていないので、これまでの動きのまま)
 */
const VIVLIOSTYLE: CompatProfile = {
  id: 'vivliostyle',
  product: 'Vivliostyle (既定のスタイル)',
  cascade: { ...CASCADE_OFF },
  htmlImport: { ...HTML_IMPORT_OFF, autospaceLatinOnly: true, pageSidesByNumber: true },
  foAntenna: false,
  layout: { ...LAYOUT_OFF },
  pdf: { ...PDF_OFF },
  widthMatchAh: false,
};

/** WeasyPrint の組み方 (--style weasyprint。WeasyPrint 70.0 の既定のスタイルと計算で確かめた。欄ごとの根拠は htmlImport.ts の HtmlImportOptions) */
const WEASYPRINT: CompatProfile = {
  id: 'weasyprint',
  product: 'WeasyPrint 70.0 (既定のスタイルと組み方。WeasyPrint の見本)',
  cascade: {
    ...CASCADE_OFF,
    noBorderSnap: NO_BORDER_SNAP,
    // font-size のキーワード (絶対の大きさと smaller・larger) を WeasyPrint の表で解く
    fontSizeKeywordsWp: true,
    // th を中央にそろえない (WeasyPrint の既定のスタイルに th の text-align は無い)
    noThCenterWp: true,
  },
  htmlImport: {
    ...HTML_IMPORT_OFF,
    autospaceLatinOnly: true,
    // 中身の無い目印だけの行でマージンを相殺しない
    idLinesSeparateMarginsWp: true,
    // 表の行のセルの段落を orphans・widows で次の断片へ送って行を分ける
    cellOrphansSplitWp: true,
    // 下に padding・罫線のある箱の中の段落の margin-bottom もページに入れる
    marginInPaddedBoxWp: true,
    // セルの中身の避ける値を行へ伝えない
    noCellEdgeAvoidWp: true,
    // 見つからないページ番号の参照を空にする
    unresolvedCitationEmptyWp: true,
    // 折り返しの flex の容器の 1 つだけの行を容器の高さにする
    flexSingleLineFullWp: true,
    // 幅の指定のある絶対配置の表の外枠の罫線を、まるごと表を包む箱の内側に置く
    absTableBoxWp: true,
    // vertical-align: super・sub をその要素の字の大きさの半分にする
    superSubShiftWp: true,
    // 斜線の後ろの改行の機会を、次の機会までの字の数によらず使い、語頭のハイフンの後ろでも改行する (Pango 1.52 の行分け)
    lineBreakWp: true,
    // 入りきらない表の列の幅を、どの列も最小と最大の長さの間を同じ比で配る
    tableInterpolateAllWp: true,
    // 字形の大きさを 1/1024 px に切り捨てて測る (Pango に渡す大きさ)
    glyphSizePangoWp: true,
    // 字詰めを要素の境目をまたいで当てない (テキストの箱ごとに Pango で並べる)
    kernWithinTextWp: true,
    // vertical-align の top・bottom の高い箱は行の箱を下へだけ伸ばす
    lineAlignGrowDownWp: true,
    // ページの左右をページ番号の偶奇で決める (WeasyPrint がそう組むかを確かめられていないので、これまでの動きのまま)
    pageSidesByNumber: true,
  },
  foAntenna: false,
  layout: { ...LAYOUT_OFF },
  pdf: { ...PDF_OFF },
  widthMatchAh: false,
};

/** XSL-FO 1.1 の初期値で組む (compat: spec)。合わせる製品は無い */
const FO_SPEC: CompatProfile = {
  id: 'fo-spec',
  product: undefined,
  cascade: { ...CASCADE_OFF },
  htmlImport: { ...HTML_IMPORT_OFF },
  foAntenna: false,
  layout: { ...LAYOUT_OFF },
  pdf: { ...PDF_OFF },
  widthMatchAh: false,
};

/** アンテナハウス AH Formatter の XSL-FO の組み方 (compat: antenna。見本: アンテナハウスのサンプル FO 集) */
const FO_ANTENNA: CompatProfile = {
  id: 'fo-antenna',
  product: 'アンテナハウス AH Formatter (XSL-FO。見本: アンテナハウスのサンプル FO 集)',
  cascade: { ...CASCADE_OFF },
  htmlImport: { ...HTML_IMPORT_OFF },
  foAntenna: true,
  // HTML の ah と同じ。ただし全角の仮名・漢字にはカーニングを当てない (kanaKernAh)
  layout: { kernAh: true, kanaKernAh: null, lineFitToleranceAh: true, fixedColumnBordersAh: true },
  // HTML の ah に加えて、矢印の先 (marker) の overflow も visible
  pdf: { svgFontUniqueNames: true, svgRootOverflowVisible: true, svgMarkerOverflowVisible: true },
  widthMatchAh: true,
};

/** 互換のプロファイルの表 */
export const COMPAT_PROFILES: Readonly<Record<CompatProfileId, CompatProfile>> = {
  kumiori: KUMIORI,
  browser: BROWSER,
  'browser-margin': { ...BROWSER, id: 'browser-margin' },
  ah: AH,
  vivliostyle: VIVLIOSTYLE,
  weasyprint: WEASYPRINT,
  'fo-spec': FO_SPEC,
  'fo-antenna': FO_ANTENNA,
};

/** 欄のうち、値のあるもの (null・false を落とす)。組む所に渡す設定は、表にまとめる前と同じ形になる */
export function profileOptions<T extends object>(fields: T): { [K in keyof T]?: NonNullable<T[K]> } {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) if (v !== null && v !== undefined && v !== false) out[k] = v;
  return out as { [K in keyof T]?: NonNullable<T[K]> };
}
