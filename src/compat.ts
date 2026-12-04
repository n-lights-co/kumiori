/**
 * 互換モード (アンテナハウス互換など) の設定を 1 か所にまとめる。
 * 画面 (main.ts・htmlFrame.ts) と API・CLI (api.ts) は、どちらもここから設定を取り、同じ設定で組む
 */
import { AH_BORDER_KEYWORDS, ALL_AH, fontFaceWeights, relativeWeightCss21, type CascadeOptions } from './cssCascade';
import type { ParsedCss } from './htmlPaged';
import type { HtmlDefaults } from './htmlPrepare';
import type { HtmlImportOptions } from './htmlImport';
import type { LayoutOptions } from './layoutEngine';
import type { PdfRenderOptions } from './pdfRenderer';
import { loadHyphenator } from './hyphenation';
import { countryToRegion } from './languageTag';
import { rejoin, thisCall } from './callContext';

/** 文書の種類 (XSL-FO・HTML) */
export type DocKind = 'fo' | 'html';

/** XSL-FO の既定値の流儀 (TypesetOptions.compat・ImportOptions.compat の値)。spec: XSL-FO 1.1 の初期値、antenna: アンテナハウス互換 (AH Formatter 向けに書かれた文書も組めるようにする) */
export type FoCompat = 'antenna' | 'spec';
/** compat に使える値 (公開 API・CLI の選択肢の検証に使う) */
export const FO_COMPATS: readonly FoCompat[] = ['spec', 'antenna'];
/** HTML の既定のスタイル (TypesetOptions.style) に使える値 (公開 API・CLI の選択肢の検証に使う) */
export const HTML_STYLES: readonly HtmlDefaults[] = ['kumiori', 'browser', 'browser-margin', 'ah', 'vivliostyle', 'weasyprint'];

/**
 * compat の値がアンテナハウス互換か。XSL-FO の読み込み (Importer.spec) と組版・PDF の設定 (isAhCompat) は、どちらもこの 1 つの判定を使う
 * (以前は !== 'antenna' と !== 'spec' の 2 通りの判定があり、知らない値で読み込みと組版が別のモードになった。知らない値は公開 API の入口 (api.ts) で誤りにする)
 */
export function isAntennaCompat(compat: FoCompat | undefined): boolean {
  return compat === 'antenna';
}

/**
 * アンテナハウス互換か: XSL-FO は compat が antenna のとき (compat を省けば互換モード。公開 API は入口で compat を既定の spec に補ってから呼ぶ)、
 * HTML は既定のスタイル (style) が ah のとき
 */
export function isAhCompat(kind: DocKind, mode: { compat?: FoCompat; style?: HtmlDefaults }): boolean {
  return kind === 'fo' ? mode.compat === undefined || isAntennaCompat(mode.compat) : mode.style === 'ah';
}

/**
 * 既定のスタイル (style) ごとの、自前のカスケード (cascadeStyles) の互換の設定 (API (api.ts) と画面 (htmlFrame.ts) で同じものを使う):
 *  - ah: アンテナハウス互換 (ahCascadeOptions)
 *  - kumiori (既定)・weasyprint: 罫線の太さを画素に丸めない。CSS Values 4 の丸め (snap as a border width) は機器の画素に合わせるもので、
 *    PDF には画素が無い (0.3pt の罫線は 0.3pt で描く。WeasyPrint も同じ)
 *  - weasyprint: さらに、font-size のキーワード (絶対の大きさと smaller・larger) を WeasyPrint の表で解き (fontSizeKeywordsWp)、
 *    th を中央にそろえない (WeasyPrint の既定のスタイルに th の text-align は無い。noThCenterWp)
 *  - browser・browser-margin・vivliostyle: ブラウザ (Chromium) と同じに、1px 未満を 1px に切り上げ、それより太い線は画素に切り捨てる
 */
export function styleCascadeOptions(style: HtmlDefaults, css: string | ParsedCss, faceWeights?: Map<string, number[]>): Partial<CascadeOptions> {
  if (style === 'ah') return ahCascadeOptions(css, faceWeights);
  if (style === 'weasyprint') return { noBorderSnap: true, fontSizeKeywordsWp: true, noThCenterWp: true };
  if (style === 'kumiori') return { noBorderSnap: true };
  return {};
}

/**
 * 自前のカスケード (cascadeStyles) のアンテナハウス互換の設定。
 * 罫の太さの丸め無し・thin/medium/thick の太さ・アンテナハウスの線種・counter() の拡張・数の式の中の型の無い attr()・bolder/lighter を @font-face の太さから決める
 */
export function ahCascadeOptions(
  css: string | ParsedCss,
  faceWeights?: Map<string, number[]>,
): Pick<CascadeOptions, 'noBorderSnap' | 'borderKeywords' | 'ahBorderStyles' | 'ahCounterFlags' | 'ahAttrNumber' | 'ahPagedValues' | 'relativeWeight'> {
  return { noBorderSnap: true, borderKeywords: AH_BORDER_KEYWORDS, ...ALL_AH, relativeWeight: ahRelativeWeight(faceWeights ?? fontFaceWeights(css)) };
}

/**
 * アンテナハウス互換: bolder・lighter を CSS 2.1 §15.6 のとおり、@font-face で定義した書体の太さから決める
 * (例: @font-face で Semibold (600) を定義した書体の th・b の太字は 600)。@font-face で定義していない書体は undefined (Fonts 4 の表)。
 * faces: ファミリー (小文字) ごとの face の太さ。font-weight の記述子の無い face は、書体のファイルの太さ (fontMapping.ts の faceFileWeights。
 * 書体の登録 (loadFontFaces の ahFaceWeight) と同じ太さ。見本の PDF: CSS-Print 第 4 版の、記述子なしで Regular・Bold・Heavy を並べた
 * source-han-sans の b・strong は Bold のファイルで組まれる)。ファイルを渡さないときは記述子の太さ (無ければ 400)
 */
function ahRelativeWeight(faces: Map<string, number[]>): (family: string, parentWeight: number, kind: 'bolder' | 'lighter') => number | undefined {
  return (family, pw, kind) => {
    const first = family.split(',')[0]?.trim().replace(/^["']|["']$/g, '').toLowerCase();
    const ws = first ? faces.get(first) : undefined;
    return ws?.length ? relativeWeightCss21(ws, pw, kind) : undefined;
  };
}

/** HTML の読み込み (importHtml) のアンテナハウス互換の設定。白ページは前のページの名前のページにする など */
export const AH_HTML_IMPORT_OPTIONS: Readonly<Partial<HtmlImportOptions>> = {
  // 背景の画像の、PDF のページの範囲は、最初のページだけを敷く (見本の PDF の並べ方。assets.ts の backgroundPdfSrc)
  pdfRangeFirstPage: true,
  blankPageName: 'previous',
  autospaceWidth: 0.25,
  // 和欧間のアキの相手は、ラテン文字・数字だけ (これまでの範囲)。見本の PDF (CSS-Print 第 4 版) には、和字とギリシャ文字・キリル文字などが
  // 本文で隣り合う所が無く、AH Formatter が CSS Text 4 §8.4.1 の範囲まで空けるかを確かめられないため
  autospaceLatinOnly: true,
  footnoteMarkerOutside: true,
  pageContextFontSize: 10,
  // @page・余白の箱の罫線の thin・medium・thick も、文書の要素の罫線 (ahCascadeOptions の borderKeywords。px) と同じ太さ (pt)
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
};

/**
 * HTML の読み込み (importHtml) の、ブラウザの既定のスタイル (--style browser・browser-margin) の設定: line-height: normal を、既定の書体でも
 * 書体の値 (hhea の ascent + descent + lineGap) で決め、代わりの書体として使われた既定の書体の上下も行の高さに数える
 * (CSS Inline 3 §5.3・§6.4、CSS 2.1 §10.8.1。お手本の Chromium と同じ)。ほかのスタイルは、既定の書体の normal を字の大きさの 1.2 倍にする
 */
export const BROWSER_HTML_IMPORT_OPTIONS: Readonly<Partial<HtmlImportOptions>> = {
  normalLineHeightAllFonts: true,
};

/**
 * HTML の読み込み (importHtml) の、Vivliostyle・WeasyPrint の既定のスタイル (--style vivliostyle・weasyprint) の設定:
 * 和欧間のアキの相手は、ラテン文字・数字だけ (これまでの範囲)。和字とギリシャ文字などが隣り合う所を、それぞれの見本で確かめられていないため
 */
export const VIVLIOSTYLE_HTML_IMPORT_OPTIONS: Readonly<Partial<HtmlImportOptions>> = {
  autospaceLatinOnly: true,
  // ページの左右をページ番号の偶奇で決め、ページ番号を振り直す組の前に、偶奇を合わせる白ページを入れる: Vivliostyle がそう組むかを確かめられていないので、
  // これまでの動きのまま
  pageSidesByNumber: true,
};
/**
 * WeasyPrint の既定のスタイルでは、さらに WeasyPrint の組み方に合わせる: 中身の無い目印だけの行でマージンを相殺しない (idLinesSeparateMarginsWp)、
 * 見つからないページ番号の参照を空にする (unresolvedCitationEmptyWp)、折り返しの flex の容器の 1 つだけの行を容器の高さにする (flexSingleLineFullWp)、
 * 幅の指定のある絶対配置の表の外枠の罫線を、まるごと表を包む箱の内側に置く (absTableBoxWp)、vertical-align: super・sub をその要素の字の大きさの半分にする (superSubShiftWp)、
 * 表の行のセルの段落を orphans・widows で次の断片へ送って行を分け (cellOrphansSplitWp)、下に padding・罫線のある箱の中の段落の margin-bottom もページに入れ (marginInPaddedBoxWp)、セルの中身の避ける値を行へ伝えず (noCellEdgeAvoidWp)、斜線の後ろの改行の機会を、次の機会までの字の数によらず使い、語頭のハイフンの後ろでも改行する (Pango 1.52 の行分け。lineBreakWp)、
 * 入りきらない表の列の幅を、どの列も最小と最大の長さの間を同じ比で配る (tableInterpolateAllWp)、字形の大きさを 1/1024 px に切り捨てて測る (Pango に渡す大きさ。glyphSizePangoWp)、
 * 字詰めを要素の境目をまたいで当てない (テキストの箱ごとに Pango で並べる。kernWithinTextWp)、
 * vertical-align の top・bottom の高い箱は行の箱を下へだけ伸ばす (lineAlignGrowDownWp)
 */
export const WEASYPRINT_HTML_IMPORT_OPTIONS: Readonly<Partial<HtmlImportOptions>> = {
  autospaceLatinOnly: true,
  idLinesSeparateMarginsWp: true,
  cellOrphansSplitWp: true,
  marginInPaddedBoxWp: true,
  noCellEdgeAvoidWp: true,
  unresolvedCitationEmptyWp: true,
  flexSingleLineFullWp: true,
  absTableBoxWp: true,
  superSubShiftWp: true,
  lineBreakWp: true,
  tableInterpolateAllWp: true,
  glyphSizePangoWp: true,
  kernWithinTextWp: true,
  lineAlignGrowDownWp: true,
  // ページの左右をページ番号の偶奇で決め、ページ番号を振り直す組の前に、偶奇を合わせる白ページを入れる: WeasyPrint がそう組むかを確かめられていないので、
  // これまでの動きのまま
  pageSidesByNumber: true,
};

/** 既定のスタイル (style) ごとの、HTML の読み込みの互換の設定 (画面 (main.ts) と API (api.ts) で同じものを使う) */
export function htmlImportCompatOptions(style: HtmlDefaults): Readonly<Partial<HtmlImportOptions>> {
  switch (style) {
    case 'ah':
      return AH_HTML_IMPORT_OPTIONS;
    case 'browser':
    case 'browser-margin':
      return BROWSER_HTML_IMPORT_OPTIONS;
    case 'vivliostyle':
      return VIVLIOSTYLE_HTML_IMPORT_OPTIONS;
    case 'weasyprint':
      return WEASYPRINT_HTML_IMPORT_OPTIONS;
    default:
      return {};
  }
}

/**
 * 組版 (LayoutEngine) の互換の設定: アンテナハウス互換では、字の組の詰め方 (kernAh) と、行がページに入るかの判定の許容 (lineFitToleranceAh) と、
 * 列の幅の指定の無い固定の列幅の表の列の配り方 (fixedColumnBordersAh。XSL-FO はモードに関わらずこの配り方なので、効くのは HTML の --style ah)
 */
export function compatLayoutOptions(ah: boolean, kind?: 'fo' | 'html'): Pick<LayoutOptions, 'kernAh' | 'kanaKernAh' | 'lineFitToleranceAh' | 'fixedColumnBordersAh'> {
  // HTML の --style ah では、全角の仮名・漢字にもフォントのカーニングを当てる (kanaKernAh。XSL-FO の互換モードでは当てない)
  return ah ? { kernAh: true, ...(kind === 'html' ? { kanaKernAh: true } : {}), lineFitToleranceAh: true, fixedColumnBordersAh: true } : {};
}

/**
 * PDF (renderPdf) の互換の設定: アンテナハウス互換では、SVG の font-family に書いた PostScript 名・完全な名前でも書体を選び、
 * SVG の根元の overflow を visible にする。XSL-FO ではさらに、矢印の先 (marker) の overflow も visible
 */
export function compatPdfOptions(kind: DocKind, ah: boolean): Pick<PdfRenderOptions, 'svgFontUniqueNames' | 'svgRootOverflowVisible' | 'svgMarkerOverflowVisible'> {
  return ah ? { svgFontUniqueNames: true, svgRootOverflowVisible: true, ...(kind === 'fo' ? { svgMarkerOverflowVisible: true } : {}) } : {};
}

/** XSL-FO の文書に出てくる言語 (xml:lang・language 属性。none は除く) */
export function foLanguages(text: string): string[] {
  const langs = new Set<string>();
  for (const m of text.matchAll(/(?:xml:lang|\blanguage)\s*=\s*["']([^"']+)["']/gi)) {
    const v = m[1].trim();
    if (v && v.toLowerCase() !== 'none') langs.add(v);
  }
  return [...langs];
}

/**
 * 分綴 (hyphenate="true") を使う XSL-FO の文書なら、文書に出てくる言語の分綴の規則を先に読み込む (組版は同期で行うため)。
 * 言語の指定の無い所は英語 (en) で分綴するので、en は常に読み込む。対応していない言語は読み飛ばす
 */
export async function loadFoHyphenators(text: string): Promise<void> {
  if (!/hyphenate\s*=\s*["']true/.test(text)) return;
  const langs = ['en', ...foLanguages(text)];
  // country (XSL 1.1 §7.10.1) を足した言語 (language="en" country="GB" → en-GB) の規則も読み込む
  const countries = new Set<string>();
  // (取り込みと同じく、ISO 3166 の 3 字・3 桁の数字の符号は 2 字に直す)
  for (const m of text.matchAll(/\bcountry\s*=\s*["']\s*([A-Za-z]{2,3}|\d{3})\s*["']/g)) {
    const c = countryToRegion(m[1]);
    if (c) countries.add(c);
  }
  for (const l of langs) {
    rejoin(thisCall(), await loadHyphenator(l));
    if (!l.includes('-')) for (const c of countries) rejoin(thisCall(), await loadHyphenator(`${l}-${c}`));
  }
}

/**
 * FO の文字列から、フォントの宣言 (アンテナハウスの拡張 axf:font-face。fo:declarations の子) を拾い、同じ意味の CSS の @font-face の並びにする
 * (無ければ undefined)。製品の公開の説明 (ahf-ext.html の axf:font-face、2026-11-29 取得) のとおり、属性は src (必須)・font-family (必須)・
 * font-style・font-weight・font-stretch・unicode-range (初期値 all)・size-adjust で、値は CSS Fonts 4 の @font-face の記述子と同じ書き方。
 * src にはファイルの名前を url() 無しで書いてもよい。文書を読む前にフォントを登録するために、要素を文字列から拾う
 * (名前空間の接頭辞は axf と決め打ち。属性の値の文字参照と、XML の決まった実体参照は戻す)
 */
export function foFontFaceCss(text: string): string | undefined {
  if (!text.includes('axf:font-face')) return undefined;
  const unescape = (v: string) =>
    v.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e: string) => {
      const k = e.toLowerCase();
      if (k[0] === '#') return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[k]!;
    });
  const out: string[] = [];
  for (const m of text.matchAll(/<axf:font-face\b([^>]*?)\/?>/g)) {
    const attrs = new Map<string, string>();
    for (const a of m[1].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs.set(a[1], unescape(a[2] ?? a[3] ?? ''));
    const family = attrs.get('font-family')?.trim();
    let src = attrs.get('src')?.trim();
    if (!family || !src) continue;
    // url()・local() の無いファイルの名前は url() に包む (製品の説明: <uri-specification> はファイルの名前でもよい)
    src = src
      .split(/,(?![^(]*\))/)
      .map((s) => s.trim())
      .map((s) => (/^(url|local)\(/i.test(s) ? s : `url(${JSON.stringify(s.replace(/\s+format\(.*\)$/i, ''))})${(/\s+(format\(.*\))$/i.exec(s) ?? [])[1] ? ' ' + /\s+(format\(.*\))$/i.exec(s)![1] : ''}`))
      .join(', ');
    const decl = [`font-family: ${JSON.stringify(family.replace(/^["']|["']$/g, ''))}`, `src: ${src}`];
    for (const k of ['font-style', 'font-weight', 'font-stretch', 'size-adjust']) {
      const v = attrs.get(k)?.trim();
      if (v) decl.push(`${k}: ${v}`);
    }
    const ur = attrs.get('unicode-range')?.trim();
    if (ur && ur.toLowerCase() !== 'all') decl.push(`unicode-range: ${ur}`);
    out.push(`@font-face { ${decl.join('; ')} }`);
  }
  return out.length ? out.join('\n') : undefined;
}
