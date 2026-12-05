/**
 * pdfRenderer — Area Tree → PDF (pdfDocument.ts・pdfObjects.ts の自前の PDF の型 + fontkit)
 *
 * 座標系変換:
 *   Area Tree : 原点 = Sheet 左上, y 下向き, pt
 *   PDF       : 原点 = MediaBox 左下, y 上向き, pt
 *   → pdfY = sheetHeight − y
 *
 * 文字は「局所変換行列」で配置する。GlyphArea の描画原点 P(Sheet座標) と回転 θ (時計回り)・水平拡縮 sx から
 *   cm = [ sx·cosφ, sx·sinφ, −sinφ, cosφ, P.x, H−P.y ]   (φ = −θ : y 上向きでは時計回り = 負の回転)
 * を求め、その内側で原点 (0,0) に drawText する。縦書きの横倒し字・縦中横の圧縮が同じ式で表現できる。
 */
import { trimCss } from './whitespace';
import { featureMap } from './featureValues';
import { limits, type LimitName } from './limits';
import { formatPageNumber } from './pageNumber';
import { primaryLanguage } from './languageTag';
import { fromBase64 } from './base64';
import { gwgWarnings } from './pdfCheck';
import { pageLabelRanges, type PageNumbering } from './pdfPageLabels';
import { PdfWriter, writePdf, writtenXmpRange } from './pdfWriter';
import { PdfEncryption, type PdfEncryptOptions } from './pdfEncrypt';
import type { PdfOutputPort } from './pdfOutput';
import { DOCUMENT_ID_MARK, DocumentIdStream, finishDocumentId, iccSpace, markPdfStandard, pdfAOf, pdfDocumentDate, pdfStandardOf, pdfText, type PdfA, type PdfAOptions, type PdfStandard, type PdfXOptions } from './pdfStandard';
import { verifyPdfA } from './pdfaVerify';
import { LINK_DESCRIPTION_MAX, PdfTagger, sameTag, type PdfTag } from './pdfTags';
import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFOperator, PDFOperatorNames as Ops, PDFRawStream, PDFRef, PDFString } from './pdfObjects';
import { PDFDocument, PDFPage, sealContentStream } from './pdfDocument';
import {
  beginText,
  cmyk,
  grayscale,
  concatTransformationMatrix,
  endText,
  setFontAndSize,
  showText,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingColor,
  setDashPattern,
  setLineWidth,
  setStrokingColor,
  setTextRenderingMode,
  TextRenderingMode,
  type Color,
} from './pdfOperators';
import { inflate } from 'pako';
import type { FontManager } from './fontManager';
import { variationSuffix } from './fontVariation';
import { resolveRef } from './resources';
import { verticalTreatment } from './jis';
import { decodeBmp, decodeGif, encodePng, encodePngStored } from './pixels';
import { rasterFilter } from './svgFilterRaster';
import { decodeWebp } from './webp';
import { alphaOf, parseColor, type IccColor, type SpotColor } from './color';
import { iccProfileProblem } from './iccRegistry';
import { walkAreas, type AreaNode } from './areaTree';
import { MONO_GENERIC, SANS } from './sampleData';
import { FAKE_BOLD, ITALIC_SLANT, paintPlaceholder, paintSheet, type Line, type Matrix, type PaintTag, type Painter, type PathSeg, type ClipGlyph } from './paint';
import { clipGlyphsOutline, glyphAreaOutline } from './glyphOutline';
import { checkPdfPages, commitPdfPlacement, embedPdfPage, pdfEmbedCache, pdfImageMatrix, pdfPageProblems, pdfPlanCache, pdfStreamBudget, preparePdfPlacement, type PdfPageGate, type PdfPagePlan, type PdfPageRefusal } from './pdfImageEmbed';
import type { PdfRect } from './pdfImage';
import { AssetStore, type ImageAsset } from './assets';
import { msg } from './messages';
import { countDroppedLink, decodePath, droppedLinkWarning, judgeExternalLink, referencePath, summarizeDroppedLinks, type DroppedLinks, type LinkPolicy } from './linkPolicy';
import { iccRgbToCmyk, type CmykConverter } from './icc';
import { embedCmykImage, embedJpeg, embedPngChecked, embedPrepared, prepareJpeg, preparePng, prepareRgbaSync, shrinkPng, type PdfImage, type PngEmbedOptions, type PreparedImage } from './imageEmbed';
import { PERSPECTIVE_DPI, projectedForPainter } from './pageRaster';
import { PDF_REAL_MAX } from './pdfObjects';
import { flushPdf, patchFontkitSubset, PdfFont, widthOfHex } from './pdfFont';
import { PdfForm, type FormFont, type RadioGroup, type Widget } from './pdfForm';
import { shrinkJpeg } from './jpeg';
import { PdfColorGlyphs, type PdfColorGlyphOptions, type PreparedGlyphImages } from './colorGlyphPdf';
import { areaGlyphs, boxPath, colorFontOf, COMPOSITE, type ColorFill, type ColorOp } from './colorGlyph';
import { imageDeflater } from './imageDeflate';
import { apply, invert, mul, transformSegs, type Seg } from './matrix';
import { shapesOverlap, segsBox, blendNormal, exactBox, flatColorOf, flatCss, FlatPage, flattenPpi, intersect, meets, openPlainGroups, processCmyk, rasterCmyk, shapeBox, shapeColors, shapesBox, shapeUsesAlpha, coveredPolygon, transformBox, union, type Box, type FlatColor, type FlatItem } from './pdfFlatten';
import { clipRuns, eachSvgShape, flattenGroups, foreignObjectContexts, parseSvg, resolveNonScaling, shapeSegs, systemLanguageKey, transformShape, type SvgClip, type SvgDoc, type SvgGradient, type SvgMask, type SvgPattern, type SvgShape, type TextChars, type TextOutliner, type XmlNode, type ParseSvgOptions } from './svg';
import { diag, type Diagnostic } from './diagnostics';
import type { Annotation, Area, AreaTree, BookmarkArea, FormField, GlyphArea, ImageArea, LinkTarget, Rect, SheetArea, TateChuYokoArea } from './types';
import { KumioriOptionError, KumioriPdfError } from './errors';
import { checkAbort, pacing, pause, rejoin, reportProgress, thisCall } from './callContext';
import { hrefOfTag } from './xmlAttr';
import { maxOf, minOf } from './arrayLoop';

export interface PdfRenderOptions {
  title?: string;
  /** 透視の入る変換の箱を画像にする解像度 (dpi。既定 300。TypesetOptions.perspectiveDpi) */
  perspectiveDpi?: number;
  /**
   * 暗号化 (AES-256。pdfEncrypt.ts。ISO 32000-2 §7.6)。PDF/X・PDF/A とは一緒に使えない (エラー)。PDF/UA (pdfua) では、
   * 支援技術のための抽出の権限 (permissions.accessibility) を外せない (外そうとしたら警告して残す)
   */
  encrypt?: PdfEncryptOptions;
  /**
   * タグ付き PDF にする (ISO 32000-1 §14.8): 領域の木の構造 (AreaTree.structure。HtmlImportOptions.tagged で作る) から、印の付いた内容
   * (BDC・EMC)・構造の木 (StructTreeRoot・ParentTree)・MarkInfo・Lang を書く (pdfTags.ts)。構造の無い木では何もしない。
   * 透明を平らにする出力 (PDF/X-1a・X-3) とは一緒に使えない (true は誤り、'auto' はその出力ではタグを付けない。'auto' は既定で付けるタグ)
   */
  tagged?: boolean | 'auto';
  /**
   * PDF/UA-1 (ISO 14289-1) の印を付ける: tagged と同じ構造の木に加えて、XMP のメタデータの pdfuaid:part (§5)・dc:title と、
   * ViewerPreferences の DisplayDocTitle (§7.1) を書き、字形の無い字 (.notdef。§7.21.8) を描かない。構造の木から分かる足りないもの
   * (文書の題・言語・図と数式の代わりの文・見出しの順) を警告に出す。warnings があればそこに、無ければ PDF を書く途中の警告に足す
   */
  pdfua?: { warnings?: string[] };
  /**
   * SVG の foreignObject の中身 (HTML・MathML。中身の文字のまま) を、幅 width・高さ height (SVG の利用者の単位 = CSS px) のページとして組む関数
   * (api.ts が、本文と同じ HTML の組版で組む)。組んだページを SVG の図形にして、foreignObject の位置に描く。無ければ、HTML の文字だけを近似して描く。
   * content は、SVG の祖先を表す入れ物 (同じ id・class。display: contents) に包み、一番内の入れ物に受け継ぐ書式を付けたもの。
   * context.css は SVG の <style> の規則 (組む文書の作成者のスタイルシートに入れる)。中身は本文の既定のスタイルでなく、ブラウザの既定で組む
   */
  typesetForeign?: (content: string, width: number, height: number, context?: { css?: string }) => Promise<SheetArea | undefined>;
  /** systemLanguage を照らす言語 (画像を置いた所に言語の指定が無いとき。無ければ実行環境の言語) */
  svgLanguages?: string[];
  subset?: boolean;
  /** 画像 (fo:external-graphic) の登録所 */
  assets?: AssetStore;
  /**
   * 画像を埋め込んだら、画像の置き場 (assets) のラスター画像の中身を捨てる (PDF だけを作るとき: typesetToPdf。PDF は埋め込んだ写しを持つ)。
   * 組んだ結果を後で描く (renderPage) ときは付けない
   */
  releaseImageBytes?: boolean;
  /**
   * PDF を流して書く書き出し先 (typesetToPdfStream・toPdfStream。公開しない)。渡すと、書き終えた流れ (画像・ページの中身・Form XObject) を
   * 埋め込んだ・描いた所で書き出し先へ書いて文書から除き、残りを最後に書く (pdfWriter.ts の PdfWriter)。返すバイト列は、最後の塊。
   * PDF/X・PDF/A とは一緒に使えない (後の検査が書いた全体を読み直すため。design/pdf-writer.md の 3.3)
   */
  output?: PdfOutputPort;
  /** SVG などをラスタライズするときの解像度 (dpi)。既定 300 */
  imageDpi?: number;
  /**
   * JPEG の画像の解像度の上限 (dpi)。置かれる大きさに対してこれより細かい JPEG は、この解像度に縮めて符号化し直す
   * (jpeg.ts。PDF が小さくなるときだけ)。既定は指定なし (元の JPEG をそのまま埋め込む)
   */
  imageMaxDpi?: number;
  /**
   * 書くページ (1 から数えるページの番号。PdfOptions.pages)。無ければすべて。選ばないページは描かない。ページラベルは元のページの番号のまま
   */
  pages?: readonly number[];
  /** PDF を開いたときの表示と印刷の設定 (PdfOptions.viewer。文書の info.viewer に欄ごとに重ねる) */
  viewer?: import('./types').PdfViewerSettings;
  /** 広げた字の間の空き (字間・両端揃え・和欧の間の空き・フォントや行内の箱の変わる所) に、置き換えの文字列 (ActualText) を付けるか (PdfOptions.spacingActualText。既定 true) */
  spacingActualText?: boolean;
  /**
   * PDF の作成日・更新日 (Info と XMP) と、添付ファイルの更新日 (PDF/A-3 の Params の ModDate) に書く日時 (秒より下は切り捨てる)。
   * 無ければ、書き出すときの時刻。同じ日時と同じ入力からは、同じバイトの PDF になる
   */
  date?: Date;
  /** SVG をベクタのまま埋め込むための XML パーサ。省略時はブラウザの DOMParser (無ければ SVG もラスタライズ) */
  parseXml?: (xml: string) => XmlNode;
  /**
   * SVG の marker を、overflow の指定が無ければ marker の枠で切り抜かずに描く (アンテナハウス互換。SVG の UA スタイルシートの既定は hidden。
   * refX で枠の外に置いた marker の矢印も描く)
   */
  svgMarkerOverflowVisible?: boolean;
  /** 根の svg の overflow が visible なら、画像の領域で切り抜かない (アンテナハウス互換。svg の ParseOptions.rootOverflowVisible) */
  svgRootOverflowVisible?: boolean;
  /**
   * SVG の字の font-family に書いた名前が、読み込んだ書体の PostScript 名か完全な名前なら、その書体 (とその太さ) で描く (アンテナハウス互換。
   * CSS Fonts 4 では、この名前で探すのは @font-face の src: local() だけ。
   * 例: Illustrator が書き出した font-family="'SourceSansPro-Black'" を Source Sans Pro Black で描く)
   */
  svgFontUniqueNames?: boolean;
  /**
   * 入稿用 (PDF/X) の印: OutputIntent (印刷条件)・GTS_PDFXVersion・Trapped。version は 'X-3' (PDF/X-3:2003。既定)・'X-4' (PDF/X-4)・
   * 'X-1a' (PDF/X-1a:2001)・'X-1a:2003' (PDF/X-1a:2003)。
   * condition は印刷条件の名前 (書かなければ、profile があればその説明 (desc)、無ければ JC200103 = Japan Color 2001 Coated)。ICC の登録簿に載っている
   * 名前のときだけ、出力意図に RegistryName を書く (ISO 15930-1 §6.3.2・ISO 15930-7 §6.4.2.1。profile の説明を名前にしたときは書かない)。
   * 登録簿の名前なら、X-1a・X-3 では ICC プロファイルを省略できる。X-1a・X-3 で登録簿に無い名前なら、profile が要る (無ければ誤りとして投げる。
   * ISO 15930-1 §6.3.2)。profile は、頭とタグの表が ICC.1:2010 の形どおり (説明のタグ desc もある) のものに限る。
   * profile (CMYK の ICC プロファイルのバイト列) を渡せば DestOutputProfile として埋め込み、RGB の色と画像は、そのプロファイルの BToA の表で
   * CMYK にする (src/icc.ts。表が読めなければ warnings に書き、rgbToCmyk の式で変換する)。X-1a のプロファイルは AtoB1 の表 (A2B1) を持つものに限る。
   * X-1a・X-3: 透明を平らにする。X-1a:2001 は PDF 1.3、ほかは PDF 1.4 で、オブジェクトストリームを使わない。
   * X-4: 出力の ICC プロファイルの埋め込みが要るので、profile が無いか、CMYK の出力機器のプロファイル (機器の種類 prtr。ISO 15930-7 §6.4.2.1) でなければ、
   * 誤りとして投げる。透明はそのまま出す。PDF 1.6 で、XMP のメタデータに版の印 (pdfxid:GTS_PDFXVersion) を書く。字形の無い字 (.notdef) は描かない (§6.5.2)。
   * どの版でも、ページには TrimBox だけを書き (ArtBox は書かない)、塗り足しまでの範囲 (BleedBox) に掛かる注釈・リンク・フォームの欄は書かずに
   * warnings に件数を書く (BleedBox はページの絵柄の全体を囲むので、ページの中のものはほぼ全部が無くなる)。動作 (Action) も書かない
   * (ISO 15930-1 §6.20・ISO 15930-7 §6.18): しおりは題と文書の中の飛び先だけを残し、動作を持つ注釈は書かずに、件数を warnings に書く。
   * 書き出した PDF は読み直して決まりに合うかを調べ (pdfxVerify.ts)、合わなければ誤りとして投げる。X-1a:2001・X-4 は、規格の本文を読んで作り、
   * その決まりに適合することを確かめている。X-1a:2003・X-3 は、その本文では確かめておらず、X-1a:2001 と同じ決まりを当てる (pdfStandard.ts の先頭)。
   * 入稿の前には、プリフライト (Acrobat Pro など) で確かめること
   */
  pdfx?: PdfXOptions;
  /**
   * 長期保存用 (PDF/A) の印: version は 'A-2b' (PDF/A-2b。ISO 19005-2) か 'A-3b' (PDF/A-3b。ISO 19005-3)。b の水準 (見た目を保存する) で、
   * 透明はそのまま出す (PDF/A-2 以降は透明を使える。ISO 19005-2 §6.2.10)。
   * 出力意図 (S が GTS_PDFA1) と、XMP のメタデータの pdfaid:part・pdfaid:conformance を書く (pdfStandard.ts の markPdfStandard)。
   * pdfx と合わせないときの出力意図は sRGB (srgbIcc.ts) で、色は RGB で書く。RGB の出力意図では CMYK の色を使えない (§6.2.4.3) ので、
   * CMYK の色 (cmyk()・device-cmyk() など) と特色の代わりの色は RGB に直し (cmykToRgb)、直した数を警告に書く。直せない CMYK の画像
   * (CMYK の JPEG) が残れば、書き出した後の検査で誤りにする (pdfx と CMYK の ICC プロファイルを合わせれば、CMYK のまま出せる)。
   * pdfx と合わせるときは、PDF/X の出力の ICC プロファイル (pdfx.profile) が要る (2 つの出力意図に同じプロファイルを指させる。§6.2.3)。
   * TrueType の書体のファイルには Length1 を書く (addTrueTypeLength1)。
   * 次のものは書かない: ファイルを開く動作 (Launch。§6.5.1。links.launch によらない)、フォームの欄 (欄の動作・既定の書体 (埋め込まない
   * Helvetica・ZapfDingbats)・押した時の見た目が決まりに合わないため。枠の見た目は残す)、字形の無い字 (.notdef。§6.2.11.8)。
   * PDF/A-2b では、添付ファイルの注釈のファイルも埋め込まない (§6.8 は PDF/A のファイルだけを許す。テキストの注釈にする)。
   * 注釈には印刷の印を付け、外観 (AP) を作る (§6.3.2・§6.3.3)。書き出した PDF は読み直して調べ (pdfaVerify.ts)、合わなければ誤りとして投げる。
   * 規格の本文では確かめていない (節の番号は目次と公開の説明による) ので、規格への適合は保証しない
   */
  pdfa?: PdfAOptions;
  /**
   * ページの中身・書体・画像などの圧縮 (Flate) に使う関数。省略時は、画像の流れは imageDeflate.ts の既定 (Node の zlib・CompressionStream)、
   * ほかの流れは pako (JavaScript。pdfDeflate.ts)。Node のコマンドでは、組み込みの zlib (ネイティブで速い) を渡す。展開した中身は同じ
   */
  deflate?: (data: Uint8Array) => Uint8Array;
  /**
   * 文書の外への飛び先 (リンクの注釈・しおり・フォームの送り先) のうち、PDF に動作を書いてよいもの (linkPolicy.ts)。
   * 既定では、http・https・mailto・tel の URL と相対の PDF (GoToR) だけを書く。relative: 'uri' なら、相対参照を URI 動作に書く。ほかは動作を書かない
   */
  links?: LinkPolicy;
  /** 動作を書かなかった飛び先があれば、その警告の文を足す配列 */
  linkWarnings?: string[];
  /**
   * PDF を書く途中の警告 (描けない字・作れないフォームの欄・色つきの字形を色つきで描けないことなど) を足す配列。同じ文は 1 度だけ足す。
   * 省略すれば console.warn に出す
   */
  warnings?: string[];
  /**
   * PDF を書く途中の診断 (diagnostics.ts) を足す配列。warnings・linkWarnings・pdfx・pdfa・pdfua の warnings のどれに出した警告も、
   * ここに同じ出来事の診断を足す (warnings に足さなかった同じ文は足さない)
   */
  diagnostics?: Diagnostic[];
  /** 出さない診断の名前 (TypesetOptions.diagnostics.ignore)。その名前の警告は、どの warnings にも diagnostics にも入れない */
  ignoreDiagnostics?: ReadonlySet<string>;
}

/** PDF/X の知らせ: pdfx.warnings (あれば) に文を足し、診断を opts.diagnostics に足す */
function pdfxWarning(opts: PdfRenderOptions, d: Diagnostic): void {
  if (opts.ignoreDiagnostics?.has(d.code)) return;
  opts.pdfx?.warnings?.push(d.message);
  opts.diagnostics?.push(d);
}

/** 部分書体の名前の印 (大文字 6 字。n 番目の部分書体ごとに違う) */
function subsetTag(n: number): string {
  let s = '';
  let x = n + 1;
  for (let k = 0; k < 6; k++) {
    s = String.fromCharCode(65 + (x % 26)) + s;
    x = Math.floor(x / 26);
  }
  return s;
}

/**
 * RGB を CMYK にする (入稿用 PDF/X の出力。ICC の色の変換はせず、ISO 32000-2 §10.4.2.4 の式で、黒の生成 BG(k) と
 * 下色の除去 UCR(k) を k そのものにしたもの: c = 1 − R、k = min(c, m, y)、C = c − k、K = k)。無彩色 (R = G = B) は K だけになる。
 * 逆の変換 (§10.4.2.3: R = 1 − min(1, C + K)) で元の RGB に戻る
 */
export function rgbToCmyk(r: number, g: number, b: number): [number, number, number, number] {
  const c = 1 - r;
  const m = 1 - g;
  const y = 1 - b;
  const k = Math.min(c, m, y);
  const clip = (v: number) => Math.min(1, Math.max(0, v));
  return [clip(c - k), clip(m - k), clip(y - k), clip(k)];
}

const iccCache = new WeakMap<Uint8Array, CmykConverter | null>();
/**
 * PDF/X の RGB → CMYK の変換: CMYK の ICC プロファイルを渡されたら、その表 (BToA) で変換する (読んだ表はプロファイルごとに覚える)。
 * 読めないプロファイルなら ISO 32000-2 §10.4.2.4 の式 (rgbToCmyk)。規格の方針が CMYK にしないなら (ふつうの PDF も) undefined
 */
function pdfxConverter(opts: PdfRenderOptions, std: PdfStandard | undefined): CmykConverter | undefined {
  const x = opts.pdfx;
  if (!x || !std?.cmyk) return undefined;
  if (!x.profile) return rgbToCmyk;
  let c = iccCache.get(x.profile);
  if (c === undefined) {
    c = iccRgbToCmyk(x.profile) ?? null;
    iccCache.set(x.profile, c);
  }
  return c ?? rgbToCmyk;
}

/**
 * RGB だけで書く出力 (RGB の出力意図の PDF/A。ISO 19005-2 §6.2.4.3: 機器による色空間は、出力意図と同じ色空間のものだけ) の、
 * CMYK の色を RGB に直した数 (知らせに使う)
 */
interface RgbOnly {
  converted: number;
}

/**
 * CMYK の色を RGB に直す (RGB の出力意図の PDF/A)。式は画面のプレビュー (color.ts の toCss) と同じ R = (1 − C)(1 − K) など
 * (ISO 32000-2 §10.4.2.3 の R = 1 − min(1, C + K) と、C・K の片方が 0 なら同じ)
 */
const cmykToRgb = (c: number, m: number, y: number, k: number): [number, number, number] => [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];

/**
 * CSS の色を PDF の色にする。toCmyk なら RGB を CMYK にする (PDF/X。灰色 (R = G = B) は DeviceGray のまま)。
 * rgbOnly なら、CMYK の色を RGB に直す (RGB の出力意図の PDF/A。K だけの灰色は DeviceGray)
 */
function toPdfColor(input: string, toCmyk?: CmykConverter, rgbOnly?: RgbOnly): Color {
  const c = parseColor(input);
  // 成分は 0〜1 に収める (有限でない値は、正の無限大なら 1、ほかは 0)。XSL-FO の rgb(1e999,0,0) のような値が Infinity のまま届くと、
  // 色の検査 (pdfOperators.ts の rgb・cmyk。pdf-lib と同じ) が投げて、文書の全体が PDF にならない
  const u = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : v === Infinity ? 1 : 0);
  if (c.mode === 'rgb') {
    c.r = u(c.r);
    c.g = u(c.g);
    c.b = u(c.b);
    if (!toCmyk) return rgb(c.r, c.g, c.b);
    // PDF/X: 灰色は K だけの CMYK (pdfStandard.ts の PdfStandard.cmyk。GWG 2022-R1 の R0011・R0012)
    if (c.r === c.g && c.g === c.b) return cmyk(0, 0, 0, 1 - c.r);
    const [cc, m, y, k] = toCmyk(c.r, c.g, c.b);
    return cmyk(cc, m, y, k);
  }
  if (c.gray) return toCmyk ? cmyk(0, 0, 0, u(c.k)) : grayscale(1 - u(c.k));
  if (rgbOnly && !toCmyk) {
    rgbOnly.converted++;
    return rgb(...cmykToRgb(u(c.c), u(c.m), u(c.y), u(c.k)));
  }
  return cmyk(u(c.c), u(c.m), u(c.y), u(c.k));
}

/** K だけの黒 (K 100%) になる色か (特色は除く)。PDF/X のノセ (PdfStandard.blackOverprint) に使う。GWG 2022-R1 の D0013 */
function isKBlack(css: string): boolean {
  const c = parseColor(css);
  if (c.mode === 'rgb') return c.r === 0 && c.g === 0 && c.b === 0;
  return !c.spot && c.c === 0 && c.m === 0 && c.y === 0 && c.k === 1;
}

/**
 * 特色 (Separation 色空間) を書くページと、登録した特色の名前。PdfPainter がページごとに 1 つ持つ
 * (モジュールのグローバルにすると、別の文書の描画と混ざり、描き終わってもページを保持し続ける)。
 * 色空間はページの資源 (Resources の ColorSpace) に、特色ごとに 1 つ置く
 */
interface SpotPage {
  page: PDFPage;
  names: Map<string, PDFName>;
  /** RGB の色を CMYK にして書く (PDF/X)。RGB → CMYK の変換 */
  cmyk?: CmykConverter;
  /** CMYK の色を RGB に直して書く (RGB の出力意図の PDF/A)。特色の代わりの色空間も DeviceRGB にする */
  rgbOnly?: RgbOnly;
  /** 使った特色の鍵を集める所 (使い回す SVG の Form XObject を描いている間。ほかのページで置いたときに、そのページで使ったことにする) */
  used?: Set<string>;
  /** ICC プロファイルの色 (IccColor) を ICCBased の色空間で書くための、プロファイルの読み出しと、文書で 1 つの流れの表 */
  icc?: IccProfiles;
  /** このページの ICCBased の色空間の資源 (プロファイルの src → 名前) */
  iccNames?: Map<string, PDFName>;
}

/** ICC プロファイルの色の、プロファイルのバイト列の読み出しと、埋め込んだ流れ (src → 流れ。読めないものは null)。文書で 1 つ */
interface IccProfiles {
  bytes: (src: string) => Uint8Array | undefined;
  streams: Map<string, { ref: PDFRef; n: number } | null>;
  /** 読めなかったプロファイルを知らせる (src ごとに 1 度) */
  warn: (src: string, why: string) => void;
}

/**
 * ICC プロファイルの色 (fo:color-profile と rgb-icc()) の ICCBased の色空間 ([/ICCBased 流れ]。ISO 32000-1 §8.6.5.5) の資源の名前。
 * プロファイルが読めないか、色の成分の数がプロファイルの色空間 (頭の 16〜19 バイト目。ICC.1:2010 §7.2.6) と合わなければ undefined (代わりの sRGB で描く)
 */
function iccColorSpace(c: IccColor, sp: SpotPage | undefined): PDFName | undefined {
  const icc = sp?.icc;
  if (!sp || !icc) return undefined;
  let st = icc.streams.get(c.src);
  if (st === undefined) {
    const bytes = icc.bytes(c.src);
    const why = !bytes ? 'missing' : iccProfileProblem(bytes) ? 'invalid' : undefined;
    if (why) icc.warn(c.src, why);
    const space = bytes && !why ? iccSpace(bytes) : undefined;
    const ctx = sp.page.doc.context;
    st = bytes && space ? { ref: ctx.register(ctx.stream(bytes, { N: space.n })), n: space.n } : null;
    icc.streams.set(c.src, st);
  }
  if (!st || st.n !== c.comps.length) return undefined;
  const names = (sp.iccNames ??= new Map());
  let name = names.get(c.src);
  if (!name) {
    name = PDFName.of(`KmIcc${names.size}`);
    spotColorSpaceDict(sp).set(name, sp.page.doc.context.obj([PDFName.of('ICCBased'), st.ref]));
    names.set(c.src, name);
  }
  return name;
}

/** rendering-intent (XSL 1.1 §7.18.3) の、PDF の色の移し方の名前 (ISO 32000-1 §8.6.5.8 の Table 70) */
const PDF_INTENTS: Record<string, string> = { perceptual: 'Perceptual', 'relative-colorimetric': 'RelativeColorimetric', saturation: 'Saturation', 'absolute-colorimetric': 'AbsoluteColorimetric' };

/** ページの資源の ColorSpace の辞書 (無ければ作る)。タイリングパターンの資源にも同じ辞書を置く (模様の中でも特色の名前が解けるように) */
function spotColorSpaceDict(sp: SpotPage): PDFDict {
  const { Resources } = sp.page.node.normalizedEntries();
  let dict = Resources.lookupMaybe(PDFName.of('ColorSpace'), PDFDict);
  if (!dict) {
    dict = sp.page.doc.context.obj({});
    Resources.set(PDFName.of('ColorSpace'), dict);
  }
  return dict;
}

/**
 * 特色の色空間 ([/Separation /名前 /DeviceCMYK 濃度の変換]) の資源の名前。濃度の変換は 0 から代わりの CMYK への線形 (FunctionType 2)。
 * RGB だけで書く出力 (RGB の出力意図の PDF/A) では、代わりの色空間を DeviceRGB にし、濃度の変換を白から代わりの色 (CMYK を RGB に直したもの)
 * への線形にする (ISO 19005-2 §6.2.4.4: 特色の代わりの色空間も、出力意図の色空間に合わせる)
 */
function spotColorSpace(sp: SpotColor, spotPage: SpotPage | undefined): PDFName | undefined {
  if (!spotPage) return undefined;
  const key = `${sp.name}|${sp.cmyk.join(',')}`;
  spotPage.used?.add(key);
  const hit = spotPage.names.get(key);
  if (hit) return hit;
  const ctx = spotPage.page.doc.context;
  const rgbAlt = spotPage.rgbOnly && !spotPage.cmyk;
  if (rgbAlt) spotPage.rgbOnly!.converted++;
  const fn = ctx.register(ctx.obj(rgbAlt ? { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: cmykToRgb(...(sp.cmyk as [number, number, number, number])), N: 1 } : { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: sp.cmyk, N: 1 }));
  const cs = ctx.register(ctx.obj([PDFName.of('Separation'), textName(sp.name), PDFName.of(rgbAlt ? 'DeviceRGB' : 'DeviceCMYK'), fn]));
  const name = PDFName.of(`KmSp${spotPage.names.size}`);
  spotColorSpaceDict(spotPage).set(name, cs);
  spotPage.names.set(key, name);
  return name;
}

/** 画像にした所に足す特色の版の数の上限 (超えた特色は、これまでどおり代わりの CMYK にする) */
const MAX_RASTER_SPOTS = 8;

/**
 * C・M・Y・K と特色の版の DeviceN の色空間 (ISO 32000-2 §8.6.6.5): [/DeviceN [/Cyan /Magenta /Yellow /Black /特色…] /DeviceCMYK 濃度の変換]。
 * 濃度の変換は PostScript の計算の関数 (FunctionType 4。§7.10.5): 版ごとに、プロセスの版の濃度に、特色の濃度 × 特色の代わりの CMYK を足し、1 で止める
 * (Separation の特色の代わりの色 (濃度に比例) を、重ねたものの近似)
 */
function deviceNSpace(ctx: PDFDocument['context'], spots: readonly SpotColor[]): PDFRef {
  const n = 4 + spots.length;
  const ops: string[] = [];
  for (let j = 0; j < 4; j++) {
    // スタックには入力の n 個と、出した j 個。入力 k は、上から n + j − 1 − k 番目 (index は 0 が一番上)
    ops.push(`${n + j - 1 - j} index`);
    spots.forEach((sp, i) => {
      const c = sp.cmyk[j];
      if (c > 0) ops.push(`${n + j - (4 + i)} index ${num(c)} mul add`);
    });
    ops.push('dup 1 gt {pop 1} if');
  }
  ops.push(`${n + 4} 4 roll`, ...Array.from({ length: n }, () => 'pop'));
  const fn = ctx.register(ctx.stream(`{ ${ops.join(' ')} }`, { FunctionType: 4, Domain: Array.from({ length: n * 2 }, (_, k) => k % 2), Range: [0, 1, 0, 1, 0, 1, 0, 1] }));
  return ctx.register(ctx.obj([PDFName.of('DeviceN'), ctx.obj([PDFName.of('Cyan'), PDFName.of('Magenta'), PDFName.of('Yellow'), PDFName.of('Black'), ...spots.map((sp) => textName(sp.name))]), PDFName.of('DeviceCMYK'), fn]));
}

/**
 * 文字の名前 (特色の名前など) の名前オブジェクト。名前のバイト列は UTF-8 (ISO 32000-2 §7.3.5)。
 * PDFName.ofBytes (pdfObjects.ts) は字の UTF-16 の値の下位バイトを書くので、UTF-8 のバイトを 1 字ずつの文字列にしてから渡す
 * (0x21〜0x7E 以外と区切りの字・# は #xx で書かれる。文字の「#」と 16 進 2 桁は、エスケープとして解かない)
 */
function textName(s: string): PDFName {
  return PDFName.ofBytes(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join(''));
}

/**
 * URI の文字列 (§12.6.4.8 の URI 動作: 7 ビットの ASCII。IRI の ASCII 以外の字は UTF-8 の %xx にする (RFC 3987 §3.1))。
 * 既にある %xx はそのまま。括弧と \ は逃がす
 */
function pdfUri(u: string): PDFString {
  const ascii = Array.from(u, (ch) => {
    const c = ch.codePointAt(0)!;
    if (c > 0x20 && c < 0x7f) return ch;
    return Array.from(new TextEncoder().encode(ch), (b) => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('');
  }).join('');
  return PDFString.of(ascii.replace(/[\\()]/g, (c) => '\\' + c));
}

/**
 * バイト列の文字列 (名前付きの飛び先の名前など、テキスト文字列でないもの)。0x20〜0x7E の字だけなら、括弧と \ を逃がした字句の文字列
 * (ISO 32000-2 §7.3.4.2)、ほかの字があれば、UTF-8 のバイト列を 16 進の文字列 (§7.3.4.3) にする。
 * PDFString.of (pdfObjects.ts。pdf-lib と同じ) は、値をそのまま ( ) で囲み、字の番号の下位 8 ビットだけを書く。文書に書かれた字をそのまま渡すと、括弧で文字列を
 * 閉じて、続きを辞書の項目 (/S /JavaScript /JS (…) など) として書ける。逃がした括弧の代わりに、下位 8 ビットが括弧になる字 (U+0128・U+0129) を
 * 使っても同じ。辞書の同じ名前の項目は、後のものを読む実装が多いので、リンクの動作を、許していない動作 (linkPolicy) に書き換えられる
 */
function pdfByteString(s: string): PDFString | PDFHexString {
  if (/^[\x20-\x7e]*$/.test(s)) return PDFString.of(s.replace(/[\\()]/g, (c) => '\\' + c));
  return PDFHexString.of(Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, '0')).join(''));
}

/** ASCII (0x20〜0x7E) でない字を _ にした名前 (添付ファイルのファイル指定の辞書の F。Unicode の名前は UF に書く) */
const asciiName = (s: string) => s.replace(/[^\x20-\x7e]/g, '_');

/**
 * ファイルの指定 (ISO 32000-2 §7.11)。0x20〜0x7E の字だけの名前は、ファイル指定の文字列 (§7.11.2)。ほかの字 (日本語の名前など) があれば、
 * ファイル指定の辞書 (§7.11.3 Table 43) にして、UF に Unicode のテキスト文字列 (UTF-16BE、BOM 付き) で名前を書く。F は、UF を読まない
 * 実装のための名前で、同じ名前の UTF-8 のバイト列 (16 進の文字列) にする (ファイル指定の文字列はバイト列で、ファイルの名前を UTF-8 で持つ
 * 環境では、そのまま名前に当たる。_ に置き換えた名前では、どの環境でも開けない)。
 * 文字列のままでは、字の番号の下位 8 ビットを書く (pdfByteString)
 */
function pdfFileSpec(file: string): PDFString | PDFHexString | Record<string, unknown> {
  if (/^[\x20-\x7e]*$/.test(file)) return pdfByteString(file);
  return { Type: 'Filespec', F: pdfByteString(file), UF: PDFHexString.fromText(file) };
}

/** URL のスキーム (RFC 3986 §3.1: scheme = ALPHA *( ALPHA / DIGIT / "+" / "-" / "." )) があるか */
export function hasUriScheme(u: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(u);
}

/**
 * 外へのリンクの動作。スキームのある URL と、ネットワークパスの参照 (//host/…) は URI 動作 (ISO 32000-1 §12.6.4.7)。
 * 相対参照 (RFC 3986 §4.2) は、PDF の場所からの相対のファイル (§7.11.2 の相対のファイル指定): PDF なら別の PDF へ飛ぶ動作 (GoToR。§12.6.4.3。
 * #page=N はそのページ、#名前 は名前付きの飛び先、無ければ 1 ページ目)、ほかのファイルは開く動作 (Launch。§12.6.4.5)。
 * links.relative が 'uri' のときは、相対参照も、書かれたままの URI 動作にする (%xx は解かない。URI は 7 ビットの ASCII。§12.6.4.7)。
 * 動作を書いてよいかは linkPolicy の judgeExternalLink が決める (既定では、http・https・mailto・tel の URL と相対の PDF だけ)。
 * 書かない飛び先は undefined を返し、dropped に数える。Area Tree をそのまま渡された (取り込みを通らない) 木も、ここで必ず判定する
 */
function externalAction(raw: string, policy: LinkPolicy | undefined, dropped: DroppedLinks): Record<string, unknown> | undefined {
  const j = judgeExternalLink(raw, policy);
  if (!j.allowed) {
    countDroppedLink(dropped, j);
    return undefined;
  }
  // 判定に使った文字列 (前後の空白・制御文字と、タブ・改行を取り除いたもの) を書く
  const u = j.url;
  if (j.kind === 'uri' || j.kind === 'relative-uri') return { S: 'URI', URI: pdfUri(u) };
  const hash = u.indexOf('#');
  const path = referencePath(u);
  const frag = hash < 0 ? '' : u.slice(hash + 1);
  // ファイルの指定 (§7.11.2): 区切りは /。( ) \ は逃がし、ASCII でない字のある名前は辞書にする (pdfFileSpec)
  const F = pdfFileSpec(decodePath(path));
  if (j.kind === 'gotor') {
    const page = /(?:^|&)page=(\d+)/.exec(frag);
    const D = page ? [Math.max(0, parseInt(page[1], 10) - 1), PDFName.of('Fit')] : frag && !/=/.test(frag) ? pdfByteString(frag) : [0, PDFName.of('Fit')];
    return { S: 'GoToR', F, D };
  }
  return { S: 'Launch', F };
}

/** 命令をページに足す。大量の命令を引数に展開すると JS のスタックを使い切るので、区切って渡す */
function pushOps(page: PDFPage, ops: PDFOperator[]) {
  for (let i = 0; i < ops.length; i += 2000) page.pushOperators(...ops.slice(i, i + 2000));
}

/**
 * トンボ用のレジストレーション色: 色材名 All の Separation (すべての版に出る。ISO 32000-2 §8.6.6.4 の NOTE 6)。
 * All のときは代わりの色空間と濃度の変換は使われないが、正しい値を入れておく (C=M=Y=K=100%)
 */
const REGISTRATION: SpotColor = { name: 'All', cmyk: [1, 1, 1, 1], tint: 1 };

/** 同じ行列で同じ基線に並ぶ字の並び (TJ にまとめる単位)。pen は並びの原点からの、次の字が自然に置かれる位置 (文字空間) */
/** 右から左に組む文字 (ヘブライ文字・アラビア文字・シリア文字など、提示形、補助面の右から左の文字) を含む文字列 */
const RTL_TEXT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
/** 描かない字 (Default_Ignorable_Code_Point) だけの文字列 */
const IGNORABLE_ONLY = /^\p{Default_Ignorable_Code_Point}+$/u;

interface TextSeg {
  a: number;
  b: number;
  c: number;
  d: number;
  x: number;
  y: number;
  size: number;
  parts: string[];
  pen: number;
  /** 送りが分かっていて、後ろの字をつなげられるか */
  join: boolean;
  /**
   * ひと続きの字の並び (同じ親の領域に続けて置かれた字) ごとの区切り。at は parts の中の最初の字の位置、text は元の字の並び
   * (分からない字が混じれば undefined)、wide は字の間を WIDE_GAP より広げた所があるか
   */
  chains: Array<{ at: number; text?: string; wide?: boolean }>;
  /** 最後に足した字の親の領域の原点 (ページの座標) */
  ox: number;
  oy: number;
  /** 縦書きの書体 (WMode 1) の字の並び: 原点 (x, y) は最初の字の縦書きの原点、pen は字の進む向き (文字空間の y の負の向き) の位置 */
  v?: boolean;
  /**
   * 最後の字までの、空白の字でない広い空きでつながった字の並び (joinAcross が、フォントの変わる所をまたいで囲む単位) の始まり:
   * at は parts の中の最初の字の位置、t は並びの原点からの文字空間の位置、(x, y) はその字の原点、text は元の字の並び (分からなければ undefined)、
   * chains・chain は、その字を足す前の chains の数と、最後の chains の写し
   */
  st?: { at: number; t: number; x: number; y: number; text?: string; chains: number; chain?: TextSeg['chains'][number] };
  /** 置き換えの文字列の印の付いた内容 (TextRun.span) の中の字の並び: ひと続きの字の並びごとの置き換えの文字列を付けない (入れ子にしない) */
  inSpan?: boolean;
  /** 最後の字を置いた行の番号 (PdfPainter.line。行の外なら 0) */
  line?: number;
  /** 元の字が空白の字だけの字形の、parts の中の位置 (flushSeg が、ひと続きの字の並びの端の空白の字を、置き換えの文字列の囲みの外に出す) */
  ws?: Set<number>;
}

/** ためている字の並び (同じフォント・大きさ・色・疑似太字。1 つのテキストの区切り BT…ET に書く) */
interface TextRun {
  key: string;
  font: PdfFont;
  size: number;
  color: Color;
  css: string;
  fakeBold: boolean;
  /** 字の輪郭に引く線 (GlyphArea.textStroke。縁取り) */
  stroke?: { width: number; color: string };
  ops: PDFOperator[];
  seg?: TextSeg;
  vertical?: VerticalFont;
  /** 同じテキストの区切りの、前に置く字の並び (フォントの変わる所の空きの両隣に置き換えの文字列を付けるために、まとめたもの) */
  merged?: TextRun[];
  /**
   * フォントの変わる所をまたいで開いている、置き換えの文字列の印の付いた内容 (joinAcross): BDC の引数 (閉じるときに ActualText を書き入れる) と、
   * 囲んだ字の元の字の並び
   */
  span?: { args: string[]; text: string };
}

/**
 * 字の間の空きが、字の大きさのこの割合以上なら「広げた字の並び」とみる。PDF には空白の字が無くても、字を取り出す側は、字の間の
 * 広さから空白を推測する。空白と見なし始める空きを測ると (字の大きさに対する割合。Poppler 24.02 の pdftotext・PDFium 153・MuPDF 1.28)、
 * 欧文は PDFium が 0.10〜0.12、Poppler の -raw と MuPDF が 0.15、和文は Poppler の -raw が 0.15、PDFium が 0.17、Poppler の既定が 0.5
 * (MuPDF は 0.8 で別の行に分ける)。いちばん小さい 0.1 を境にする (ふつうの行の字の間は、これより狭い)
 */
const WIDE_GAP = 0.1;

/**
 * 縦書きの書体 (WMode 1 の Type 0 書体。ISO 32000-1 §9.7.4.3・§9.7.5): 横書きの書体と同じ CIDFont・ToUnicode を指し、Encoding だけが
 * Identity-V の辞書 (ref。中身は finishVerticalFonts が書く)。origins は、全角でない字の、縦書きの原点の横の位置 (CID → 1/1000 em。W2 に書く)
 */
interface VerticalFont {
  ref: PDFRef;
  origins: Map<number, number>;
}
/** 縦書きの原点の縦の位置と、縦の送り (1/1000 em)。DW2 の既定の値 (§9.7.4.3) */
const VERTICAL_ORIGIN_Y = 880;
const VERTICAL_ADVANCE = -1000;
/** 縦書きの字の並び (TJ) の中で、字を詰める向きの調整として書く上限 (1/1000 em)。これより詰める所は、Tm から書き直す */
const VERTICAL_MAX_TIGHTEN = 20;
const round4 = (v: number) => Math.round(v * 10000) / 10000;
/**
 * 数を、指数の表記にならない 10 進の文字列にする (PDF の数に指数の表記は無い。ISO 32000-1 §7.3.3)。
 * PDFNumber.of (pdfObjects.ts) と同じく、有限でない数・PDF の実数の範囲を超える数は抑え、
 * 最も小さい正規の値より小さい数は 0 にする。1e21 以上は、String が指数で書くので、整数として書く
 */
function decimal(v: number): string {
  if (Number.isNaN(v)) return '0';
  v = Math.max(-PDF_REAL_MAX, Math.min(PDF_REAL_MAX, v));
  const a = Math.abs(v);
  if (a < 1.175494e-38) return '0';
  if (a >= 1e21) return BigInt(Math.round(v)).toString();
  if (a < 1e-6) {
    const t = v.toFixed(10).replace(/\.?0+$/, '');
    return t === '-0' || t === '' ? '0' : t;
  }
  return String(v);
}

/**
 * 縦書きの書体の辞書を書く (書体が埋め込まれた後で呼ぶ): 横書きの Type 0 書体の辞書の写しで、Encoding を Identity-V にしたもの。
 * CIDFont には、縦書きの字の送りと原点 (DW2。全角でない字は W2) を足す
 */
function finishVerticalFonts(pdf: PDFDocument, fonts: Map<PdfFont, VerticalFont>) {
  const ctx = pdf.context;
  for (const [font, vf] of fonts) {
    const base = ctx.lookup(font.ref, PDFDict);
    const dict = ctx.obj({ Type: 'Font', Subtype: 'Type0' });
    for (const k of ['BaseFont', 'DescendantFonts', 'ToUnicode']) {
      const v = base.get(PDFName.of(k));
      if (v) dict.set(PDFName.of(k), v);
    }
    dict.set(PDFName.of('Encoding'), PDFName.of('Identity-V'));
    ctx.assign(vf.ref, dict);
    const cid = ctx.lookup(base.lookup(PDFName.of('DescendantFonts'), PDFArray).get(0), PDFDict);
    cid.set(PDFName.of('DW2'), ctx.obj([VERTICAL_ORIGIN_Y, VERTICAL_ADVANCE]));
    // W2: 「c [w1y vx vy …]」(c から続く CID ごとに、縦の送り・原点の位置)
    const w2: Array<number | number[]> = [];
    let last = -2;
    for (const [c, vx] of [...vf.origins].sort((a, b) => a[0] - b[0])) {
      if (c === last + 1) (w2[w2.length - 1] as number[]).push(VERTICAL_ADVANCE, vx, VERTICAL_ORIGIN_Y);
      else w2.push(c, [VERTICAL_ADVANCE, vx, VERTICAL_ORIGIN_Y]);
      last = c;
    }
    if (w2.length) cid.set(PDFName.of('W2'), ctx.obj(w2));
  }
}

/** 透明を平らにするときの、ラスター画像のデータ (画素にするときに描く) */
interface FlatImageData {
  kind: 'png' | 'jpeg';
  bytes: Uint8Array;
  width: number;
  height: number;
}

/** 透明を平らにする出力 (PdfStandard.transparency が 'flatten') の、文書ごとのもの (renderPdfPages が作る) */
interface FlatDoc {
  /** 規格の名前 (誤りと警告の文に書く) */
  label: string;
  fonts: FontManager;
  /** RGB → CMYK (PDF/X の出力の変換) */
  toCmyk: CmykConverter;
  /** 透明度つきのラスター画像 (埋め込まない。画素にするときに、下の物と合わせて描く) */
  alphaImages: Map<string, FlatImageData>;
  /** 埋め込んだ不透明なラスター画像のデータ (下の物として画素にするときに描く) */
  imageData: Map<string, FlatImageData>;
  /** SVG の中の、透明度つきの画像 (SvgShape.image。埋め込まない) */
  alphaShapeImages: Set<object>;
  /** 画素にした所 (ページの番号・字を含むか・解像度) */
  rasters: Array<{ page: number; text: boolean; ppi: number }>;
  /** 画素にした所に掛かった特色の名前 (画像の中では、代わりの CMYK になる) */
  rasterSpots: Set<string>;
  /** 画像にした所の特色のうち、DeviceN の画像の版にしたもの */
  deviceNSpots: Set<string>;
  /** 平らにできなかった透明 (文。あれば、描き終えた後に誤りとして投げる) */
  failures: string[];
}

/** 透明のグループの中身を、描かずに覚えたもの (FlatState.recording) */
interface FlatRec {
  item: FlatItem;
  /** 1 色の物 (塗り・線・字) の色。ほかの物 (画像・SVG・入れ子のグループ) は undefined */
  css?: string;
  /** その物の不透明度 (グループの不透明度を掛ける前) */
  alpha: number;
}

/** 透明を平らにする出力の、ページごとの状態 (PdfPainter.fl) */
interface FlatState {
  doc: FlatDoc;
  page: FlatPage;
  /** ページの番号 (1 から) */
  pageNo: number;
  /** いまの変換 (局所の座標 → ページの座標。y は下向き) */
  M: Matrix;
  /** いまの切り抜き (ページの座標) と、restore で戻す前の切り抜き */
  clips: SvgClip[];
  clipStack: SvgClip[][];
  /** 透明のグループの中身を、描かずに覚えている間の並び (PdfPainter.flatGroup) */
  recording?: FlatRec[];
  /** 平らにして描くグループの不透明度 (グループの中を、子ごとに平らにして描く間) */
  alphaMul: number;
  /** 下の色を探すときに見る、描いた物の数 (グループの中を描く間は、グループの前に描いた物だけを見る) */
  end?: number;
  /** 0 でなければ、平らにした色で描いている (平らにする処理を通さずに描く) */
  direct: number;
  /** 0 でなければ、リンク・注釈を覚えない (グループの中を 2 度目に描く間) */
  noMarks: number;
  /** 画像にする範囲で、まだ描いていないもの (PdfPainter.flatRaster。隣の範囲をまとめる) */
  pending?: { box: Box; glyph: boolean };
}

/**
 * 字の画像にする範囲 b を、ためている字の範囲 p にまとめるか: 同じ行に並ぶ (縦の範囲が重なり、横の隙間が、高さの半分か 3pt 以下)、
 * または同じ列に並ぶ (縦書き。横の範囲が重なり、縦の隙間が、幅の半分か 3pt 以下)。次の行の字は、行の頭へ戻るので離れていて、まとめない
 */
function mergeable(p: Box, b: Box): boolean {
  const overlapY = b.y0 < p.y1 && p.y0 < b.y1;
  const overlapX = b.x0 < p.x1 && p.x0 < b.x1;
  const gapX = Math.max(b.x0 - p.x1, p.x0 - b.x1);
  const gapY = Math.max(b.y0 - p.y1, p.y0 - b.y1);
  // 隙間は、足す字の大きさで測る (ためた範囲は行の全体に広がっているので、その大きさでは次の行もまとまる)
  const h = b.y1 - b.y0;
  const w = b.x1 - b.x0;
  return (overlapY && gapX <= Math.max(3, h / 2)) || (overlapX && gapY <= Math.max(3, w / 2));
}

/** 矩形 box を、切り抜き c の外接矩形で切ったもの */
function clipBox(box: Box, c: SvgClip): Box | undefined {
  const cb = segsBox(c.segs);
  return cb ? intersect(box, cb) : undefined;
}

/** 図形の不透明度に k を掛けたもの */
function scaleOpacity(shapes: SvgShape[], k: number): SvgShape[] {
  return k === 1 ? shapes : shapes.map((sh) => ({ ...sh, fillOpacity: sh.fillOpacity * k, strokeOpacity: sh.strokeOpacity * k }));
}

/**
 * 図形が、座標軸に沿った矩形か角丸の矩形を 1 色で塗るだけ (線・透明・模様が無く、切り抜きも矩形か角丸) なら、必ず覆う矩形の並びと色
 * (平らにする下の色に使う。pdfFlatten.ts の coveredPolygon)。css は塗りの色 (無ければ図形の fill)
 */
function solidOf(shapes: SvgShape[], toCmyk: CmykConverter, css?: string): FlatItem['solid'] {
  if (shapes.length !== 1) return undefined;
  const sh = shapes[0];
  if (sh.fill === undefined || sh.fillPaint || sh.fillPattern || sh.image || sh.group || sh.masks?.length || sh.blend || sh.fillOpacity < 1) return undefined;
  if (sh.stroke !== undefined && sh.strokeWidth > 0) return undefined;
  const color = css ?? sh.fill;
  if (alphaOf(color) < 1 || /^[\t\n\f\r ]*(transparent|none)[\t\n\f\r ]*$/i.test(color)) return undefined;
  // 輪郭の覆う凸の多角形と、切り抜きの覆う凸の多角形 (どれかが凸の形でなければ使わない)。下の色は、そのすべての中にある所
  const regions: number[][] = [];
  for (const segs of [shapeSegs(sh), ...(sh.clips ?? []).map((c) => c.segs)]) {
    const poly = coveredPolygon(segs);
    if (!poly) return undefined;
    regions.push(poly);
  }
  return { regions, color: flatColorOf(color, toCmyk) };
}

class PdfPainter implements Painter {
  /** 字の影 (text-shadow) の形: 字の輪郭 (glyphOutline.ts)。書体の置き場が無ければ描かない */
  glyphOutline(g: GlyphArea, x: number, y: number): PathSeg[] {
    return this.fonts ? glyphAreaOutline(this.fonts, g, x, y) : [];
  }
  private clips = 0;
  /** 透明を平らにする出力 (PDF/X-1a・X-3) の、ページの状態。ふつうの出力では undefined */
  fl?: FlatState;
  /** 描く途中の警告の出し先 (renderPdf の opts.warnings) */
  warn: (d: Diagnostic) => void = (d) => console.warn(d.message);
  /** このページに置いた SVG のリンク (a) の注釈の数 (SVG_MAX_LINKS_PER_PAGE と比べる) */
  private svgLinks = 0;
  /** 描けない字のあった書体 (知らせを書体ごとに 1 度にする。文書の全ページで共有) */
  failedFonts = new Set<string>();
  /** タグ付き PDF: 文書の印の書き手と、このページの番号 (0 始まり)。タグ無しでは undefined */
  tags?: { tagger: PdfTagger; page: number };
  /** paint.ts が決めた、この後に描く物の印 */
  private tagWant?: PdfTag;
  /** 内容の流れに始まり (BDC) を書いた印 (閉じていれば undefined) */
  private tagOpen?: PdfTag;
  /** 字形の無い字 (.notdef) を描かない (PDF/A。ISO 19005-2 §6.2.11.8)。描かなかった字の知らせは、文書ごとに 1 度 (renderPdfPages が持つ印) */
  noNotdef?: { warned: boolean; label: string; warn: (d: Diagnostic) => void };
  constructor(
    private page: PDFPage,
    private H: number,
    private fontOf: (g: GlyphArea) => PdfFont,
    private imageOf: (src: string) => PdfImage | undefined,
    private vectorOf: (src: string) => SvgDoc | undefined = () => undefined,
    /** PDF の文書 (ExtGState・Form・模様などを登録する所)。描き手は、いつも PDF の文書に描く */
    private ctx: PDFDocument,
    /** SVG の中の字の書体 (読み込んだ書体の鍵 → 埋め込んだ書体) */
    private svgFontOf: (key: string) => PdfFont | undefined = () => undefined,
    /** SVG の中の画像 (SvgShape.image) を埋め込んだもの (renderPdf が文書ごとに持つ) */
    private svgImages: ReadonlyMap<object, PdfImage> = new Map(),
  ) {
    this.spots = { page, names: new Map() };
  }
  /** K だけの黒の小さい字・細い線にノセを付ける大きさの上限 (PDF/X の出力。PdfStandard.blackOverprint) */
  blackOverprint?: { text: number; line: number };
  /**
   * K だけの黒の小さい字 (kind 'text') と細い線 (kind 'line') のノセの ExtGState を選ぶ命令 (blackOverprint。ISO 32000-2 §8.6.7・Table 57 の
   * OP・op・OPM)。size はいまの座標での大きさで、いまの変換の倍率を掛けて比べる。当たらなければ何も書かない
   */
  private overprintOps(css: string, size: number, kind: 'text' | 'line'): PDFOperator[] {
    const o = this.blackOverprint;
    if (!o) return [];
    const m = this.ctm;
    if (size * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) >= o[kind] || !isKBlack(css)) return [];
    let name = this.gstates.get('overprint');
    if (!name) {
      name = this.page.node.newExtGState('KmOP', this.ctx.context.obj({ Type: 'ExtGState', OP: true, op: true, OPM: 1 }));
      this.gstates.set('overprint', name);
    }
    return [PDFOperator.of(Ops.SetGraphicsStateParams, [name])];
  }
  /** RGB の色を CMYK にして書く (PDF/X の出力)。RGB → CMYK の変換 (ICC プロファイルの表か、rgbToCmyk) */
  set cmykOutput(v: CmykConverter | undefined) {
    this.spots.cmyk = v;
  }
  /** ICC プロファイルの色を ICCBased の色空間で書くための、プロファイルの表 (文書で 1 つ) */
  set iccProfiles(v: IccProfiles | undefined) {
    this.spots.icc = v;
  }
  /** CMYK の色を RGB に直して書く (RGB の出力意図の PDF/A)。直した数を数える所 (文書で 1 つ) */
  set rgbOnlyOutput(v: RgbOnly | undefined) {
    this.spots.rgbOnly = v;
  }
  /** このページの特色 (Separation) の資源 */
  private spots: SpotPage;
  /** このページで使った特色の名前 (入稿の検査に使う) */
  get spotNames(): string[] {
    const keys = new Set([...this.spots.names.keys(), ...this.reusedSpots]);
    return [...keys].map((k) => k.slice(0, k.lastIndexOf('|')));
  }
  private gstates = new Map<string, PDFName>();

  /** 塗り・線の不透明度 (ExtGState)。1 のときは何もしない */
  /** 透明 (不透明度 < 1) を使ったか (PDF/X の確認用) */
  usedAlpha = false;
  private alphaOps(ca: number, CA: number, blend?: SvgShape['blend']): PDFOperator[] {
    if (ca >= 1 && CA >= 1 && !blend) return [];
    this.usedAlpha = true;
    const key = `${ca.toFixed(3)}/${CA.toFixed(3)}/${blend ?? ''}`;
    let name = this.gstates.get(key);
    if (!name) {
      const ctx = this.ctx.context;
      // 描画モード (BM)。PDF の描画モードの名前 (ISO 32000-2 §11.3.5): color-dodge → ColorDodge
      const BM = blend ? { BM: blend.replace(/(^|-)([a-z])/g, (_, _h, c: string) => c.toUpperCase()) } : {};
      name = this.page.node.newExtGState(`KmA${this.gstates.size}`, ctx.obj({ Type: 'ExtGState', ca, CA, ...BM }));
      this.gstates.set(key, name);
    }
    return [PDFOperator.of(Ops.SetGraphicsStateParams, [name])];
  }

  /**
   * SVG のマスクの ExtGState (中身を描いた Form XObject の輝度のソフトマスク)。同じマスクは使い回す (拡大しない線・大きさの中身は、
   * 置く所の拡大率 k ごと)。k は、マスクの中身の拡大しない線・大きさ (vector-effect) の、SVG を置く拡大率 (shapeOps の k)
   */
  private masks = new Map<SvgMask, Map<number, PDFName>>();
  private maskCount = 0;
  private maskOps(mk: SvgMask, bbox: [number, number, number, number], k: number): PDFOperator[] {
    const nonScaling = hasNonScaling(mk.shapes);
    const kk = nonScaling ? k : 0;
    let byK = this.masks.get(mk);
    if (!byK) this.masks.set(mk, (byK = new Map()));
    let name = byK.get(kk);
    if (!name) {
      const ctx = this.ctx.context;
      // 中身はページの資源 (不透明度・模様) を使うので、Form XObject の資源はページと同じ辞書にする
      // (間接オブジェクトにして参照する。じかに渡すと、保存のとき Form ごとに辞書の写しが書かれ、マスクの数の 2 乗で大きくなる)。
      // 中身はいまの座標 (SVG の座標) で描く。描かれていないところは黒 (輝度 0) なので隠れる
      const ops = this.shapesOps(mk.shapes, [1, 0, 0, 1, 0, 0], bbox, k);
      const form = ctx.register(
        ctx.contentStream(ops, { Type: 'XObject', Subtype: 'Form', BBox: bbox, Group: { S: 'Transparency', CS: this.spots.cmyk ? 'DeviceCMYK' : 'DeviceRGB' }, Resources: this.sharedResources() }),
      );
      this.usedAlpha = true;
      // mask-type: alpha は、中身の不透明度のソフトマスク (ISO 32000-2 §11.6.5.2 の S が Alpha)
      name = this.page.node.newExtGState(`KmM${this.maskCount++}`, ctx.obj({ Type: 'ExtGState', SMask: { Type: 'Mask', S: mk.alpha ? 'Alpha' : 'Luminosity', G: form } }));
      byK.set(kk, name);
    }
    return [PDFOperator.of(Ops.SetGraphicsStateParams, [name])];
  }

  /**
   * SVG の図形の並びを描く命令。続く図形に同じ切り抜きが付いていれば、外側の q 〜 Q で 1 度だけ書く (svg.ts の clipRuns。
   * 点の多い切り抜きを多くの図形に付けた SVG で、切り抜きの形を図形の数だけ書き直さない)。図形そのものは、切り抜きを外して描く
   */
  private shapesOps(shapes: readonly SvgShape[], outer: Matrix, bbox: [number, number, number, number], k?: number): PDFOperator[] {
    const { steps, end } = clipRuns(shapes);
    const out: PDFOperator[] = [];
    shapes.forEach((sh, i) => {
      const st = steps[i];
      for (let k = 0; k < st.close; k++) out.push(popGraphicsState());
      for (const c of st.open) {
        out.push(pushGraphicsState());
        pushClips(out, [c]);
      }
      pushAll(out, this.shapeOps(sh.clips ? { ...sh, clips: undefined } : sh, outer, bbox, k));
    });
    for (let k = 0; k < end; k++) out.push(popGraphicsState());
    return out;
  }

  /**
   * SVG の図形 1 つを描く命令 (q 〜 Q)。outer: SVG の座標 → 模様の座標 (ページ、マスクの中ではマスクの座標)。
   * k: 拡大しない線の、SVG を置く拡大率 (省くと outer の拡大率。描いた結果を使い回す Form XObject の中では、outer は Form の座標への変換なので、
   * 置く所の拡大率を別に渡す。drawVector)
   */
  private shapeOps(sh: SvgShape, outer: Matrix, bbox: [number, number, number, number], k?: number): PDFOperator[] {
    // 拡大しない線 (vector-effect="non-scaling-stroke"): ページの上で CSS px の太さになるよう、SVG を置く拡大率で割る
    if (sh.nonScalingStroke || sh.nonScalingAnchor) {
      // 拡大しない大きさ (vector-effect="non-scaling-size") は、原点の周りに縮める (svg.ts の resolveNonScaling)
      sh = resolveNonScaling(sh, 0.75 / (k ?? (Math.sqrt(Math.abs(outer[0] * outer[3] - outer[1] * outer[2])) || 1)));
    }
    const N = (n: number) => PDFNumber.of(n);
    const op = (o: Ops, ...args: number[]) => PDFOperator.of(o, args.map(N));
    // 入れ子のマスク (外の要素と内の要素の両方の mask): ExtGState のソフトマスクは 1 つしか効かない (後のものに置き換わる) ので、
    // 内側のマスクで描いた図形を透明のグループにして、外側のマスクをそのグループに掛ける (マスクの値が掛け合わさる)
    if (sh.masks && sh.masks.length > 1) {
      const last = sh.masks[sh.masks.length - 1];
      return this.shapeOps({ segs: [], evenOdd: false, strokeWidth: 0, lineCap: 0, lineJoin: 0, fillOpacity: 1, strokeOpacity: 1, masks: sh.masks.slice(0, -1), group: { shapes: [{ ...sh, masks: [last] }] } }, outer, bbox, k);
    }
    if (sh.group) {
      // 透明のグループ: 子を Form XObject (Group の S が Transparency、I が true) に描き、不透明度・描画モードで置く (ISO 32000-2 §11.6.6)。
      // 子の模様・グラデーションの行列は、Form の座標 (いまの SVG の座標) へ写す (§8.7.3.1) ので、外の変換は掛けない
      // 中の拡大しない線・大きさは、置く所の拡大率で描く (Form の中の outer は単位行列なので、外の拡大率を渡す)
      const inner = this.shapesOps(sh.group.shapes, [1, 0, 0, 1, 0, 0], bbox, k ?? (Math.sqrt(Math.abs(outer[0] * outer[3] - outer[1] * outer[2])) || 1));
      if (!inner.length) return [];
      const ctx = this.ctx.context;
      // 資源はページと同じ辞書を間接オブジェクトで参照する (sharedResources)。じかに渡すと、保存のとき Form ごとに
      // 辞書 (全部の Form の /KmG… を並べたもの) の写しが書かれ、グループの数の 2 乗で PDF が大きくなる
      const form = ctx.register(
        ctx.contentStream(inner, { Type: 'XObject', Subtype: 'Form', BBox: bbox, Group: { S: 'Transparency', I: true, CS: this.spots.cmyk ? 'DeviceCMYK' : 'DeviceRGB' }, Resources: this.sharedResources() }),
      );
      const name = this.page.node.newXObject('KmG', form);
      // 透明のグループ (Group の S が Transparency) は、不透明度 1・描画モード無しでも透明の機能 (PDF 1.4。ISO 32000-2 §11.6.6)。
      // 不透明度で置かない (alphaOps が何も書かない) グループも、透明を使ったと数える (透明を使えない規格の判定。PdfStandard.transparency)。
      // 透明を平らにする出力 (PDF/X-1a・X-3) は、描画モードの子の無いグループを、ここに来る前に開いて、子をじかに描く (openPlainGroups)
      this.usedAlpha = true;
      const out: PDFOperator[] = [pushGraphicsState()];
      pushClips(out, sh.clips);
      for (const mk of sh.masks ?? []) out.push(...this.maskOps(mk, bbox, k ?? (Math.sqrt(Math.abs(outer[0] * outer[3] - outer[1] * outer[2])) || 1)));
      out.push(...this.alphaOps(sh.fillOpacity, sh.fillOpacity, sh.blend), PDFOperator.of(Ops.DrawObject, [name]), popGraphicsState());
      return out;
    }
    if (sh.image) {
      // 画像 (前もって埋め込んだもの): 切り抜き・マスク・不透明度のあとで、単位正方形を画像の位置に写して描く
      const img = this.svgImages.get(sh.image);
      if (!img) return [];
      // マスクの付いた画像は、透明のグループに入れて、グループにマスクを掛ける。画像の辞書の SMask (画像の透明。filter を画素で
      // 計算した結果など) は、描く間、グラフィックス状態のソフトマスクに置き換わる (ISO 32000-2 §11.6.5.3) ので、じかに描くとマスクが効かない
      if (sh.masks?.length)
        return this.shapeOps(
          { segs: [], evenOdd: false, strokeWidth: 0, lineCap: 0, lineJoin: 0, fillOpacity: sh.fillOpacity, strokeOpacity: sh.fillOpacity, ...(sh.clips ? { clips: sh.clips } : {}), masks: sh.masks, ...(sh.blend ? { blend: sh.blend } : {}), group: { shapes: [{ ...sh, clips: undefined, masks: undefined, blend: undefined, fillOpacity: 1, strokeOpacity: 1 }] } },
          outer,
          bbox,
          k,
        );
      const out: PDFOperator[] = [pushGraphicsState()];
      pushClips(out, sh.clips);
      for (const mk of sh.masks ?? []) out.push(...this.maskOps(mk, bbox, k ?? (Math.sqrt(Math.abs(outer[0] * outer[3] - outer[1] * outer[2])) || 1)));
      out.push(...this.alphaOps(sh.fillOpacity, 1, sh.blend));
      out.push(concatTransformationMatrix(...sh.image.matrix), PDFOperator.of(Ops.DrawObject, [this.imageName(img)]), popGraphicsState());
      return out;
    }
    const fill0 = sh.fill !== undefined || !!sh.fillPaint;
    const stroke0 = sh.stroke !== undefined && sh.strokeWidth > 0;
    const fillAlpha = fill0 && !!sh.fillPaint?.stops.some((s) => s.opacity !== undefined);
    const strokeAlpha = stroke0 && !!sh.strokePaint?.stops.some((s) => s.opacity !== undefined);
    // 透明度のあるグラデーションのマスクが、塗りと線の片方だけに掛かるように、分けて描く
    if ((fillAlpha || strokeAlpha) && fill0 && stroke0)
      return this.shapesOps(
        [
          { ...sh, stroke: undefined, strokePaint: undefined },
          { ...sh, fill: undefined, fillPaint: undefined, fillPattern: undefined },
        ],
        outer,
        bbox,
        k,
      );
    const out: PDFOperator[] = [pushGraphicsState()];
    // 切り抜き (clipPath): 形を作って W n
    pushClips(out, sh.clips);
    // マスク: ExtGState のソフトマスク (外側のマスクから。重ねると後のものに置き換わるので、内側のマスクだけが効く近似)
    for (const mk of sh.masks ?? []) out.push(...this.maskOps(mk, bbox, k ?? (Math.sqrt(Math.abs(outer[0] * outer[3] - outer[1] * outer[2])) || 1)));
    out.push(...this.alphaOps(sh.fillOpacity, sh.strokeOpacity, sh.blend));
    if (fillAlpha) out.push(...this.gradientAlphaOps(sh.fillPaint!, bbox));
    else if (strokeAlpha) out.push(...this.gradientAlphaOps(sh.strokePaint!, bbox));
    const fill = sh.fill !== undefined || !!sh.fillPaint;
    const stroke = sh.stroke !== undefined && sh.strokeWidth > 0;
    if (sh.fillPattern) out.push(...this.patternFill(sh.fillPattern, outer));
    else if (sh.fillPaint) out.push(...this.gradientFill(sh.fillPaint, outer));
    else if (fill) out.push(...colorOps(sh.fill!, true, this.spots));
    if (stroke) {
      out.push(
        ...(sh.strokePaint ? this.gradientFill(sh.strokePaint, outer, true) : colorOps(sh.stroke!, false, this.spots)),
        op(Ops.SetLineWidth, sh.strokeWidth),
        op(Ops.SetLineCapStyle, sh.lineCap),
        op(Ops.SetLineJoinStyle, sh.lineJoin),
      );
      // 尖ったつなぎの上限: SVG の既定は 4、PDF の既定は 10 なので、つなぎが miter なら書く
      if (sh.lineJoin === 0) out.push(op(Ops.SetLineMiterLimit, sh.miterLimit ?? 4));
      if (sh.dash?.length) out.push(setDashPattern(sh.dash, sh.dashOffset ?? 0));
    }
    // 単色の塗りだけの字は、書体の文字として描く (字の座標は y 下向きなので、文字の行列で上下を返す)
    const textOps = fill && !stroke && !sh.fillPaint && !sh.fillPattern && sh.text ? this.svgTextOps(sh.text) : undefined;
    if (textOps) {
      // 多数の字の text (9.6 万字) で、push(...並び) は呼び出しのスタックが尽きて文書の全体が誤りで終わったので、pushAll で足す
      pushAll(out, textOps);
      out.push(popGraphicsState());
      return out;
    }
    pushAll(out, segOps(shapeSegs(sh)));
    const paint = fill && stroke ? (sh.evenOdd ? Ops.FillEvenOddAndStroke : Ops.FillNonZeroAndStroke) : fill ? (sh.evenOdd ? Ops.FillEvenOdd : Ops.FillNonZero) : stroke ? Ops.StrokePath : Ops.EndPath;
    out.push(PDFOperator.of(paint), popGraphicsState());
    return out;
  }

  /** SVG の字を、埋め込んだ書体の文字として描く命令 (塗りの色は設定済み)。書体が無い・字を符号にできなければ undefined */
  private svgTextOps(t: NonNullable<SvgShape['text']>): PDFOperator[] | undefined {
    const parts: Array<{ name: PDFName; hex: PDFHexString; x: number }> = [];
    for (const c of t.chars) {
      const font = this.svgFontOf(c.font);
      if (!font) return undefined;
      let hex: PDFHexString;
      try {
        hex = font.encodeText(c.ch, c.features);
      } catch {
        return undefined;
      }
      let name = this.fontKeys.get(font);
      if (!name) {
        name = this.page.node.newFontDictionary(font.name, font.ref);
        this.fontKeys.set(font, name);
      }
      parts.push({ name, hex, x: c.x });
    }
    const [a, b, c, d, e, f] = t.matrix;
    const ops: PDFOperator[] = [beginText()];
    let cur: PDFName | undefined;
    for (const p of parts) {
      if (p.name !== cur) {
        ops.push(setFontAndSize(p.name, t.size));
        cur = p.name;
      }
      // 字の原点 (x, 0) を SVG のルートの座標へ写し、y を返す: [a, b, -c, -d, a·x + e, b·x + f]
      ops.push(PDFOperator.of(Ops.SetTextMatrix, [num(a), num(b), num(-c), num(-d), num(a * p.x + e), num(b * p.x + f)] as never), showText(p.hex));
    }
    ops.push(endText());
    return ops;
  }

  /**
   * SVG をベクタ命令として描く。viewBox → 領域は preserveAspectRatio どおり (既定 xMidYMid meet。Canvas の drawImage も同じにそろえてある)。
   * 図形の命令は Form XObject (ISO 32000-2 §8.10) に 1 度だけ書き、同じ SVG を同じ大きさで置く 2 度目からは、その Form を Do で置く (領域の切り抜きは、置くたびにページに書く)
   * (svgForms。置くたびに全部の図形の命令を書き直すと、大きな SVG を何度も置いた文書で時間・メモリ・PDF の大きさが置く数に比例する)。
   * Form は透明のグループにしない (Group を付けない) ので、中身は Do を置いた所にじかに描いたのと同じに重なる (§8.10.1・§11.6.6)
   */
  private drawVector(v: SvgDoc, a: ImageArea, x: number, y: number) {
    const ax = x;
    const ay = y;
    const [vx, vy, vw, vh] = v.viewBox;
    let sx = a.width / vw;
    let sy = a.height / vh;
    // preserveAspectRatio: 縦横比を保って (meet は収める、slice は覆って切り抜く) 揃える。none は引き伸ばす
    const align = a.stretch ? 'none' : (v.aspect?.align ?? 'xMidYMid');
    if (align !== 'none' && Math.abs(sx - sy) > 1e-9) {
      const s = v.aspect?.slice ? Math.max(sx, sy) : Math.min(sx, sy);
      const fx = /xMid/.test(align) ? 0.5 : /xMax/.test(align) ? 1 : 0;
      const fy = /YMid/.test(align) ? 0.5 : /YMax/.test(align) ? 1 : 0;
      x += (a.width - vw * s) * fx;
      y += (a.height - vh * s) * fy;
      sx = sy = s;
    }
    const svgCm: Matrix = [sx, 0, 0, -sy, x - sx * vx, this.H - y + sy * vy];
    // マスクの Form XObject の範囲 (SVG の座標): viewBox の周りを広めに
    const bbox: [number, number, number, number] = [vx - vw * 10, vy - vh * 10, vx + vw * 11, vy + vh * 11];
    const outer = mul(this.patternCtm, svgCm);
    const memo = this.svgForms && svgMemo(this.svgForms, v);
    // 根の overflow が visible で切り抜かない SVG (noClip) は、中身の広がりが決まらず Form の範囲 (BBox) を決められないので、使い回さずにじかに描く
    if (memo && !v.noClip) {
      // 拡大しない線の太さは、置く所の拡大率で決まる (shapeOps)。そういう図形のある SVG だけ、拡大率も鍵にする
      const k = Math.sqrt(Math.abs(outer[0] * outer[3] - outer[1] * outer[2])) || 1;
      // 鍵: 領域の大きさと伸ばすか (これで viewBox → 領域の写し方が決まる)
      const key = `${a.width} ${a.height} ${a.stretch ? 1 : 0}${memo.nonScaling ? ` ${k}` : ''}`;
      let form = memo.forms.get(key);
      // Form の範囲 (BBox。Form の座標): 領域を 1 だけ広げたもの (領域の切り抜きは外のページの命令で掛ける。BBox の縁で縁の画素を 2 度切り抜かない)
      const range: [number, number, number, number] = [ax - svgCm[4] - 1, this.H - ay - a.height - svgCm[5] - 1, ax - svgCm[4] + a.width + 1, this.H - ay - svgCm[5] + 1];
      if (!form) form = this.recordVector(v, sx, sy, range, bbox, k, key, memo);
      else {
        // 使い回した Form の中の透明・特色も、このページで使ったことにする (PDF/X の確認・入稿の検査)
        if (form.alpha) this.usedAlpha = true;
        for (const sp of form.spots) this.reusedSpots.add(sp);
      }
      let name = this.formNames.get(form.ref);
      if (!name) {
        name = this.page.node.newXObject('KmV', form.ref);
        this.formNames.set(form.ref, name);
      }
      // 切り抜きはページの命令で (じかに描くときと同じ)。Form の座標の原点は SVG の座標の原点 (svgCm の平行移動)、中の行列は拡大だけなので、
      // 掛け合わせた変換は svgCm と同じ値になる (平行移動の足し算の丸めで、小さな図形の縁の画素が変わらない)
      const ops: PDFOperator[] = [pushGraphicsState()];
      ops.push(...rectClipOps(ax, this.H - ay - a.height, a.width, a.height));
      ops.push(concatTransformationMatrix(1, 0, 0, 1, svgCm[4], svgCm[5]), PDFOperator.of(Ops.DrawObject, [name]), popGraphicsState());
      this.page.pushOperators(...ops);
    } else {
      const ops: PDFOperator[] = [pushGraphicsState()];
      // 画像の領域 (根の svg の viewport) からはみ出す分は切り抜く。SVG 1.1 §14.3.3: ファイルの SVG は根の overflow を無視して
      // viewport で切り抜く。XSL の中の SVG (instream-foreign-object) は XSL の overflow (既定 auto: 処理系に任せる) に従い、切り抜く
      // (アンテナハウス互換で根の overflow が visible なら切り抜かない。SvgDoc.noClip)
      if (!v.noClip) ops.push(...rectClipOps(ax, this.H - ay - a.height, a.width, a.height));
      ops.push(concatTransformationMatrix(...svgCm));
      pushOps(this.page, ops);
      pushOps(this.page, this.shapesOps(v.shapes, outer, bbox));
      this.page.pushOperators(popGraphicsState());
    }
    // SVG の a のリンク: リンクごとに、図形の外接矩形 (画像の領域の中) をリンクの注釈にする
    const boxes = new Map<string, number[]>();
    const m = mul(this.ctm, svgCm);
    for (const [link, pts] of memo ? (memo.links ??= svgLinkPoints(v.shapes)) : svgLinkPoints(v.shapes)) {
      const b = boxes.get(link) ?? [Infinity, Infinity, -Infinity, -Infinity];
      for (const [px, py] of pts) {
        const [qx, qy] = apply(m, px, py);
        b[0] = Math.min(b[0], qx);
        b[1] = Math.min(b[1], qy);
        b[2] = Math.max(b[2], qx);
        b[3] = Math.max(b[3], qy);
      }
      boxes.set(link, b);
    }
    if (boxes.size) {
      const area = this.pdfRect(ax, ay, a.width, a.height);
      for (const [link, b] of boxes) {
        const r = [Math.max(b[0], area[0]), Math.max(b[1], area[1]), Math.min(b[2], area[2]), Math.min(b[3], area[3])];
        if (!(r[2] > r[0] && r[3] > r[1])) continue;
        // 1 ページの SVG のリンクの数の上限 (SVG_MAX_LINKS_PER_PAGE)。超えた分はリンクにしない (絵はそのまま描く)
        if (++this.svgLinks > limits().svgLinksPerPage) {
          this.warn(diag('pdf/svg-links-capped', msg(`SVG のリンクが 1 ページに ${limits().svgLinksPerPage} 個を超えたので、それより後の SVG の a はリンクにしません`, `More than ${limits().svgLinksPerPage} SVG links on one page; later SVG a elements are not made into links`)));
          break;
        }
        this.marks.push({ rect: r, link: { external: link }, ...(this.tags ? { tag: this.tagOpen ?? this.tagWant, seq: this.tags.tagger.nextSeq() } : {}) });
      }
    }
  }

  /**
   * 文書で使い回す SVG の Form XObject (renderPdf が文書ごとに持つ)。無ければ、置くたびにページにじかに描く
   */
  svgForms?: SvgForms;
  /** このページの資源に置いた、使い回す SVG の Form XObject の名前 */
  private formNames = new Map<PDFRef, PDFName>();
  /** 使い回した SVG の Form XObject の中で使っていた特色 (このページの資源には無い。spotNames に足す) */
  private reusedSpots = new Set<string>();

  /**
   * SVG を描いた Form XObject を作って覚える (drawVector)。中身: SVG の座標への拡大 cm (sx, −sy)、図形の命令。
   * Form の座標は、置く所の座標を SVG の座標の原点へ平行に動かしたもの (置くときの行列は平行移動だけ) なので、中の模様・グラデーションの行列は
   * Form の座標への変換 cm から作る (ISO 32000-2 §8.7.3.1: Form の中で使う模様の行列は、Form の座標へ写す。ページにじかに描くときと同じ所に塗られる)。
   * 資源は、いまのページの資源の辞書を間接オブジェクトで指す (マスク・不透明度・書体・模様・特色の名前がそこで解ける。ほかのページで置いても同じ)
   */
  private recordVector(v: SvgDoc, sx: number, sy: number, range: [number, number, number, number], bbox: [number, number, number, number], k: number, key: string, memo: SvgMemo): SvgForm {
    const ctx = this.ctx.context;
    const alpha0 = this.usedAlpha;
    this.usedAlpha = false;
    const used0 = this.spots.used;
    const used = new Set<string>();
    this.spots.used = used;
    const cm: Matrix = [sx, 0, 0, -sy, 0, 0];
    const body: PDFOperator[] = [concatTransformationMatrix(...cm)];
    try {
      pushAll(body, this.shapesOps(v.shapes, cm, bbox, k));
    } finally {
      this.spots.used = used0;
    }
    const stream = ctx.contentStream(body, { Type: 'XObject', Subtype: 'Form', BBox: range, Resources: this.sharedResources() });
    // 命令を保存まで持たない (ページの内容の流れと同じに、すぐ圧縮したバイト列にする)
    const ref = ctx.register(sealContentStream(stream, this.deflate));
    const form: SvgForm = { ref, alpha: this.usedAlpha, spots: [...used] };
    this.usedAlpha ||= alpha0;
    memo.forms.set(key, form);
    return form;
  }
  /** 内容の流れを圧縮する関数 (renderPdf の opts.deflate。無ければ文脈の圧縮 (pdfDeflate.ts)) */
  deflate?: (data: Uint8Array) => Uint8Array;

  /**
   * 局所 → Sheet (y 下向き) の変換 M を、PDF (y 上向き) の変換 G = F∘M∘F⁻¹ (F: y → H − y) に直して cm で適用する。
   * 以降の描画は Sheet 座標のまま (y → H − y を内部で行う) 書けるので、他のメソッドは変更不要。
   *   G = [a, −b, −c, d, c·H + e, H − d·H − f]
   */
  transform(m: Matrix, draw: () => void) {
    const [a, b, c, d, e, f] = m;
    const H = this.H;
    const G: Matrix = [a, -b, -c, d, c * H + e, H - d * H - f];
    const fl = this.fl;
    const savedM = fl?.M;
    if (fl) fl.M = mul(fl.M, m);
    try {
      // 透明のグループの中身を覚えている間は、命令を書かない (リンクの位置のために、いまの変換だけを追う)
      if (fl?.recording) {
        const saved = this.ctm;
        this.ctm = mul(this.ctm, G);
        try {
          draw();
        } finally {
          this.ctm = saved;
        }
        return;
      }
      this.endTag();
      this.flushText();
      this.page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...G));
      const saved = this.ctm;
      this.ctm = mul(this.ctm, G);
      draw();
      this.endTag();
      this.flushText();
      this.ctm = saved;
      this.page.pushOperators(popGraphicsState());
    } finally {
      if (fl) fl.M = savedM!;
    }
  }

  /**
   * 不透明度の付いた箱 (CSS の opacity。Color 4 §3.3): 中身を、透明のグループ (Group の S が Transparency) の Form XObject に描き、
   * 塗り・線の不透明度 (ExtGState の ca・CA) を掛けて 1 度に置く (ISO 32000-1 §11.4.5・§11.6.6)。グループの中の重なりは、
   * グループの中で不透明に重ねてから全体に不透明度が掛かるので、濃くならない。
   * 中身はいまの座標のまま描く (Form の行列は単位行列)。資源 (書体・画像・ExtGState・模様) はページと同じ辞書を使う
   */
  group(opacity: number, draw: () => void) {
    // 透明を平らにする出力 (PDF/X-1a・X-3): 透明のグループを作らずに、平らにして描く
    if (this.flatGroup(opacity, draw)) return;
    this.endTag();
    this.flushText();
    // タグ付き PDF: グループ (Form) の中の内容にも印を書く。MCID は Form ごとに数え、構造の木からは MCR の Stm で Form を指す
    // (ISO 32000-1 §14.7.4.2。Form に StructParents を付ける)。置く命令 (Do) は印で包まない
    const formTag = this.tags ? this.tags.tagger.pushForm(this.tags.page) : undefined;
    const ops = this.page.operators();
    const start = ops.length;
    // 模様の行列は、Form の中では Form の座標から (ISO 32000-1 §8.7.3.1): いまの変換を、Form の始まりの変換からの分にする
    const savedBase = this.formBase;
    this.formBase = this.ctm;
    try {
      draw();
      // 印の付いた内容は、Form の中で閉じる
      this.endTag();
      this.flushText();
    } catch (e) {
      if (this.tags && formTag !== undefined) this.tags.tagger.popForm(formTag, undefined);
      throw e;
    } finally {
      this.formBase = savedBase;
    }
    const body = ops.splice(start);
    if (!body.length) {
      if (this.tags && formTag !== undefined) this.tags.tagger.popForm(formTag, undefined);
      return;
    }
    const ctx = this.ctx.context;
    // Form の範囲 (BBox): ページの全体を、いまの座標で表した外接矩形 (中身はページの外には描かれない)
    const inv = invert(this.ctm);
    const W = this.page.getWidth();
    const pts = inv ? [apply(inv, 0, 0), apply(inv, W, 0), apply(inv, 0, this.H), apply(inv, W, this.H)] : [[0, 0], [W, this.H]];
    const xs = pts.map((q) => q[0]);
    const ys = pts.map((q) => q[1]);
    const form = ctx.register(
      ctx.contentStream(body, {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [minOf(xs), minOf(ys), maxOf(xs), maxOf(ys)],
        Group: { S: 'Transparency', CS: this.spots.cmyk ? 'DeviceCMYK' : 'DeviceRGB' },
        Resources: this.sharedResources(),
      }),
    );
    if (this.tags && formTag !== undefined) this.tags.tagger.popForm(formTag, form);
    const name = this.page.node.newXObject('KmG', form);
    this.page.pushOperators(pushGraphicsState(), ...this.alphaOps(opacity, opacity), PDFOperator.of(Ops.DrawObject, [name]), popGraphicsState());
  }
  /**
   * ページの資源の辞書を、間接オブジェクトにして返す (ページと、不透明度のグループの Form XObject が同じ辞書を参照する。
   * グループの数だけ辞書の写しを書かない)
   */
  private sharedResources(): PDFRef {
    const node = this.page.node;
    node.normalize();
    const cur = node.get(PDFName.of('Resources'));
    if (cur instanceof PDFRef) return cur;
    const ref = this.ctx.context.register(node.Resources()!);
    node.set(PDFName.of('Resources'), ref);
    return ref;
  }
  /** いま描いている Form XObject (group) の始まりの変換 (ページの既定の座標へ)。ページにじかに描いているときは undefined */
  private formBase?: Matrix;
  /** 模様 (pattern) の行列の基準へのいまの変換: ページにじかに描くときは ctm、Form の中では Form の座標への変換 */
  private get patternCtm(): Matrix {
    const inv = this.formBase && invert(this.formBase);
    return inv ? mul(inv, this.ctm) : this.ctm;
  }

  /** Sheet 座標 (y 下向き) の輪郭を、PDF の座標 (y → H − y) の経路の命令にする */
  private pathOps(path: PathSeg[]): PDFOperator[] {
    return segOps(path, this.H);
  }
  fillPath(path: PathSeg[], color: string, evenOdd?: boolean, opacity = 1) {
    this.syncTag();
    if (this.fl && this.flatPaint((css, k) => this.flatItem((p) => p.fillPath(path, css, evenOdd, k), css), color, opacity, (css) => this.fillPath(path, css, evenOdd, 1))) return;
    this.flushText();
    // 色の透明度 (#rrggbbaa など) も不透明度に掛ける
    this.page.pushOperators(pushGraphicsState(), ...this.alphaOps(opacity * alphaOf(color), 1), ...colorOps(color, true, this.spots), ...this.pathOps(path), PDFOperator.of(evenOdd ? Ops.FillEvenOdd : Ops.FillNonZero), popGraphicsState());
  }
  /**
   * 同じ図形を、ずらしと不透明度を変えて何度も塗る (Painter.fillPathRepeated。字の影のぼかしの近似): 図形を色ごと 1 つの Form XObject に書き
   * (ISO 32000-1 §8.10)、置くたびに、不透明度の ExtGState (§11.6.4.4 の ca) とずらしの行列 (cm) を付けて Do で置く。
   * 透明を平らにする出力 (PDF/X-1a・X-3) は、Form を作らずに fillPath で塗る (false)
   */
  fillPathRepeated(path: PathSeg[], color: string, places: ReadonlyArray<readonly [dx: number, dy: number, opacity: number]>): boolean {
    if (this.fl || !path.length) return false;
    this.syncTag();
    this.flushText();
    const body = [...colorOps(color, true, this.spots), ...this.pathOps(path), PDFOperator.of(Ops.FillNonZero)];
    // Form の範囲 (BBox): 図形の外接矩形 (PDF の座標)。曲線の制御点を含めるので、図形を必ず囲む
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const at = (x: number, y: number) => ((x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (y0 = Math.min(y0, this.H - y)), (y1 = Math.max(y1, this.H - y)));
    for (const g of path) if (g.op !== 'Z') (at(g.x, g.y), g.op === 'C' && (at(g.x1, g.y1), at(g.x2, g.y2)));
    if (!(x1 >= x0 && y1 >= y0)) return false;
    const form = this.ctx.context.register(this.ctx.context.contentStream(body, { Type: 'XObject', Subtype: 'Form', BBox: [x0 - 1, y0 - 1, x1 + 1, y1 + 1], Resources: this.sharedResources() }));
    const name = this.page.node.newXObject('KmS', form);
    const ca = alphaOf(color);
    for (const [dx, dy, op] of places)
      this.page.pushOperators(pushGraphicsState(), ...this.alphaOps(op * ca, 1), PDFOperator.of(Ops.ConcatTransformationMatrix, [1, 0, 0, 1, dx, -dy].map((v) => PDFNumber.of(v))), PDFOperator.of(Ops.DrawObject, [name]), popGraphicsState());
    return true;
  }
  strokePath(path: PathSeg[], width: number, color: string, dash?: [number, number]) {
    this.syncTag();
    if (this.fl && this.flatPaint((css, k) => this.scaledItem(this.flatItem((p) => p.strokePath(path, width, css, dash)), k), color, 1, (css) => this.strokePath(path, width, css, dash))) return;
    this.flushText();
    this.page.pushOperators(
      pushGraphicsState(),
      ...this.alphaOps(1, alphaOf(color)),
      ...this.overprintOps(color, width, 'line'),
      ...colorOps(color, false, this.spots),
      PDFOperator.of(Ops.SetLineWidth, [PDFNumber.of(width)]),
      ...(dash ? [setDashPattern(dash, 0)] : []),
      ...this.pathOps(path),
      PDFOperator.of(Ops.StrokePath),
      popGraphicsState(),
    );
  }

  /** リンク・注釈 (PDF 座標の矩形 [x1, y1, x2, y2])。全ページを作った後で注釈の辞書にする */
  /** tag・seq: タグ付き PDF の、注釈を置いた所の印と描いた順の番号 (リンクの注釈を構造の木に入れる) */
  marks: Array<{ rect: number[]; quad?: number[]; popup?: number[]; link?: LinkTarget; annot?: Annotation; form?: FormField; tag?: PdfTag; seq?: number }> = [];

  /** Sheet 座標の矩形を、いまの変換を掛けた PDF 座標の外接矩形にする */
  private pdfRect(x: number, y: number, w: number, h: number): number[] {
    const m = this.ctm;
    const pts = [
      [x, y],
      [x + w, y],
      [x, y + h],
      [x + w, y + h],
    ].map(([px, py]) => {
      const qy = this.H - py;
      return [m[0] * px + m[2] * qy + m[4], m[1] * px + m[3] * qy + m[5]];
    });
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return [minOf(xs), minOf(ys), maxOf(xs), maxOf(ys)];
  }

  /** 描いている行の番号 (入れ子の行の、いちばん内側。行の外なら 0) */
  private lineStack: number[] = [];
  private lineCount = 0;
  private get curLine(): number {
    return this.lineStack.length ? this.lineStack[this.lineStack.length - 1] : 0;
  }
  /** 行の領域を描き始める・描き終える (Painter.line)。同じ行の字は、行内の箱の境をまたいで、広げた字の並びをつなげる (chain・joinAcross) */
  line(open: boolean) {
    if (open) this.lineStack.push(++this.lineCount);
    else this.lineStack.pop();
  }

  tag(t: PaintTag) {
    if (this.tags) this.tagWant = this.tags.tagger.resolve(t);
  }

  /**
   * 構造の節の読む順の置き場所 (Painter.place): いまの中身の印の付いた内容をここで閉じ (後ろの字は、新しい MCID になる)、
   * t の構造の節を、親の中身の項目の間のこの所に置く (PdfTagger.place)
   */
  place(t: PaintTag) {
    if (!this.tags || t === 'decor') return;
    const tag = this.tags.tagger.resolve(t);
    if (tag.art) return;
    this.endTag();
    this.tags.tagger.place(tag.id);
  }

  /** 描く前に、内容の流れの印を、いまの印 (tagWant) に合わせる (字の並び BT〜ET の中では印を変えない) */
  private syncTag() {
    if (!this.tags || sameTag(this.tagWant, this.tagOpen)) return;
    this.endTag();
    if (!this.tagWant) return;
    this.page.pushOperators(this.tags.tagger.begin(this.tagWant, this.tags.page));
    this.tagOpen = this.tagWant;
  }

  /** 開いている印の付いた内容を閉じる (EMC)。q・Q の前でも閉じて、印の付いた内容と描く状態の入れ子を、ずれないようにする */
  endTag() {
    if (!this.tagOpen) {
      // 印の外で置いておいた字の並びは、新しい印の前に書く (印をまたいでまとめない)
      const prev = this.prevRun;
      this.prevRun = undefined;
      if (prev) this.emitRun(prev);
      return;
    }
    this.flushText();
    this.page.pushOperators(PDFOperator.of('EMC' as never));
    this.tagOpen = undefined;
  }

  /** 透視の入る変換の箱の中のリンク・注釈 (Painter.markQuad): 4 つの角を PDF の座標にして、外接矩形を Rect、角を QuadPoints にする */
  markQuad(a: Area, quad: ReadonlyArray<readonly [number, number]>) {
    if (this.fl?.noMarks) return;
    const m = this.ctm;
    const pts = quad.map(([px, py]) => {
      const qy = this.H - py;
      return [m[0] * px + m[2] * qy + m[4], m[1] * px + m[3] * qy + m[5]];
    });
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const tagged = this.tags ? { tag: this.tagWant, seq: this.tags.tagger.nextSeq() } : {};
    // QuadPoints の角の順は、左上・右上・左下・右下 (ISO 32000-1 §12.5.6.10 の注の、ビューアーの実際の読み方)
    if (a.link) this.marks.push({ rect, quad: pts.flat(), link: a.link, ...tagged });
    const an = a.annotation;
    if (an) this.marks.push({ rect, ...(an.kind === 'text' || an.kind === 'file-attachment' ? { popup: rect } : {}), annot: an, ...tagged });
  }

  mark(a: Area, x: number, y: number) {
    // 透明のグループの中を 2 度目に描く間は、1 度目に覚えたので覚えない
    if (this.fl?.noMarks) return;
    const tagged = this.tags ? { tag: this.tagWant, seq: this.tags.tagger.nextSeq() } : {};
    if (a.link) this.marks.push({ rect: this.pdfRect(x, y, a.width, a.height), link: a.link, ...tagged });
    if (a.formField) {
      // 欄は罫線の内側 (罫線は Kumiori が描く)
      const bl = a.border.left?.width ?? 0;
      const bt = a.border.top?.width ?? 0;
      const w = a.width - bl - (a.border.right?.width ?? 0);
      const h = a.height - bt - (a.border.bottom?.width ?? 0);
      this.marks.push({ rect: this.pdfRect(x + bl, y + bt, w, h), form: a.formField, ...tagged });
    }
    const an = a.annotation;
    if (an) {
      const ax = x + (an.dx ?? 0);
      const ay = y + (an.dy ?? 0);
      const w = an.width ?? 100;
      const h = an.height ?? 60;
      if (an.kind === 'text' || an.kind === 'file-attachment') {
        // アイコンは 20pt 角、開いたときの窓は width × height
        this.marks.push({ rect: this.pdfRect(ax, ay, 20, 20), popup: this.pdfRect(ax, ay, w, h), annot: an, ...tagged });
      } else this.marks.push({ rect: this.pdfRect(ax, ay, w, h), annot: an, ...tagged });
    }
  }

  /** いまの座標変換 (ページの既定の座標へ)。グラデーションの pattern は CTM の影響を受けないので、自分で掛ける */
  private ctm: Matrix = [1, 0, 0, 1, 0, 0];
  private patterns = 0;

  /** SVG のグラデーション → PDF の shading pattern (axial / radial)。塗り色に設定する命令を返す */
  /** 模様 (pattern) をタイリングパターンにして、塗りの色にする */
  private patternFill(pt: SvgPattern, outer: Matrix): PDFOperator[] {
    const ctx = this.ctx.context;
    // タイルの中身は、ページの SVG の図形と同じに描く (グラデーション・不透明度・切り抜き・描画モード・入れ子の模様)。
    // 中身の模様・グラデーションの行列は、タイルの座標への変換 (ISO 32000-2 §8.7.3.1: 模様の中で使う模様の行列は、外の模様の座標へ写す)
    const ops: PDFOperator[] = this.shapesOps(pt.shapes, [1, 0, 0, 1, 0, 0], [0, 0, pt.width, pt.height]);
    // タイルの中身は SVG のルート座標ではなくタイルの座標で描いてあるので、タイル → ルートの変換を前に掛ける。
    // 資源: パターンの内容ストリームの中では、ページの資源は解けない (ISO 32000-2 §7.8.3) ので、ページと同じ資源の辞書を指す
    // (特色の色空間・ExtGState・模様・書体)
    const stream = ctx.contentStream(ops, {
      Type: 'Pattern',
      PatternType: 1,
      PaintType: 1,
      TilingType: 1,
      BBox: [0, 0, pt.width, pt.height],
      XStep: pt.width,
      YStep: pt.height,
      Matrix: mul(outer, pt.matrix),
      Resources: this.sharedResources(),
    });
    const ref = ctx.register(stream);
    const name = this.addPattern(ref);
    return [PDFOperator.of(Ops.NonStrokingColorspace, [PDFName.of('Pattern')]), PDFOperator.of(Ops.NonStrokingColorN, [name])];
  }

  /** ページの /Pattern に登録して名前を返す */
  private addPattern(ref: PDFRef): PDFName {
    const ctx = this.ctx.context;
    const res = this.page.node.Resources()!;
    let dict = res.lookupMaybe(PDFName.of('Pattern'), PDFDict);
    if (!dict) {
      dict = ctx.obj({});
      res.set(PDFName.of('Pattern'), dict);
    }
    const name = PDFName.of(`KmP${this.patterns++}`);
    dict.set(name, ref);
    return name;
  }

  private gradientFill(g: SvgGradient, outer: Matrix, stroke = false): PDFOperator[] {
    const ctx = this.ctx.context;
    const rgb = (css: string) => {
      const c = parseColor(css);
      if (c.mode === 'rgb') return [c.r, c.g, c.b];
      return [(1 - c.c) * (1 - c.k), (1 - c.m) * (1 - c.k), (1 - c.y) * (1 - c.k)];
    };
    // PDF/X: グラデーションも CMYK で (CMYK で指定した止まり点はそのまま)
    const toCmyk = (css: string) => {
      const c = parseColor(css);
      return c.mode === 'rgb' ? (c.r === c.g && c.g === c.b ? [0, 0, 0, 1 - c.r] : this.spots.cmyk!(c.r, c.g, c.b)) : [c.c, c.m, c.y, c.k];
    };
    const shading = this.spots.cmyk ? this.shading(g, 'DeviceCMYK', (s) => toCmyk(s.color)) : this.shading(g, 'DeviceRGB', (s) => rgb(s.color));
    const pattern = ctx.register(ctx.obj({ PatternType: 2, Shading: shading, Matrix: mul(outer, g.matrix) }));
    const name = this.addPattern(pattern);
    return stroke
      ? [PDFOperator.of(Ops.StrokingColorspace, [PDFName.of('Pattern')]), PDFOperator.of(Ops.StrokingColorN, [name])]
      : [PDFOperator.of(Ops.NonStrokingColorspace, [PDFName.of('Pattern')]), PDFOperator.of(Ops.NonStrokingColorN, [name])];
  }

  /** グラデーションのシェーディング (止まり点の値は value で。0 と 1 の端まで伸ばす) */
  private shading(g: SvgGradient, colorSpace: string, value: (s: SvgGradient['stops'][number]) => number[]) {
    const ctx = this.ctx.context;
    const stops = [...g.stops];
    // Bounds は「増加の順」(ISO 32000-1 §7.10.4) なので、同じ offset の止まり点 (SVG の色の段差) は後ろをわずかに進める
    // (段差は長さ 0 に近い区間として残る)。1 を超えるなら、前の止まり点を後ろの色で置き換えて 1 つにする
    for (let k = 1; k < stops.length; k++) {
      if (stops[k].offset > stops[k - 1].offset) continue;
      const next = stops[k - 1].offset + 1e-5;
      if (next <= 1) stops[k] = { ...stops[k], offset: next };
      else stops.splice(--k, 1);
    }
    if (stops[0].offset > 0) stops.unshift({ ...stops[0], offset: 0 });
    if (stops[stops.length - 1].offset < 1) stops.push({ ...stops[stops.length - 1], offset: 1 });
    const seg = (a: SvgGradient['stops'][number], b: SvgGradient['stops'][number]) => ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: value(a), C1: value(b), N: 1 });
    const fn =
      stops.length === 2
        ? seg(stops[0], stops[1])
        : ctx.obj({
            FunctionType: 3,
            Domain: [0, 1],
            Functions: stops.slice(1).map((s, k) => seg(stops[k], s)),
            Bounds: stops.slice(1, -1).map((s) => s.offset),
            Encode: stops.slice(1).flatMap(() => [0, 1]),
          });
    return ctx.obj({ ShadingType: g.kind === 'linear' ? 2 : 3, ColorSpace: colorSpace, Coords: g.coords, Function: fn, Extend: [true, true] });
  }

  /**
   * グラデーションの止まり点の不透明度 (stop-opacity): 不透明度をグレーにした同じグラデーションを Form XObject に描き、
   * 輝度のソフトマスク (ExtGState の SMask) にする。Form XObject はいまの座標 (SVG の座標) で描く
   */
  private gradientAlphaOps(g: SvgGradient, bbox: [number, number, number, number]): PDFOperator[] {
    const ctx = this.ctx.context;
    const sh = this.shading(g, 'DeviceGray', (s) => [s.opacity ?? 1]);
    const form = ctx.register(
      ctx.contentStream([pushGraphicsState(), concatTransformationMatrix(...g.matrix), PDFOperator.of(Ops.ShadingFill, [PDFName.of('KmS')]), popGraphicsState()], {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: bbox,
        Group: { S: 'Transparency', CS: 'DeviceGray' },
        Resources: { Shading: { KmS: sh } },
      }),
    );
    this.usedAlpha = true;
    const name = this.page.node.newExtGState(`KmG${this.gradientMasks++}`, ctx.obj({ Type: 'ExtGState', SMask: { Type: 'Mask', S: 'Luminosity', G: form } }));
    return [PDFOperator.of(Ops.SetGraphicsStateParams, [name])];
  }
  private gradientMasks = 0;

  /** 画像を描く所の image-rendering を、画像の辞書に書く (/Interpolate。renderPdf が渡す。PDF/A・PDF/X では無い) */
  imageRendering?: (img: PdfImage, r: ImageArea['rendering']) => void;
  /** ページの資源の画像 (XObject) の名前 (画像ごとに 1 つ。pdf-lib の page.drawImage は描くたびに新しい名前を登録するので使わない) */
  private imageKeys = new Map<PdfImage, PDFName>();
  /**
   * PDF の画像を埋め込んだ Form XObject (src ごと。embedImages が作る)。null は、埋め込めなかった PDF の画像 (仮の枠で描く)
   */
  pdfForms?: ReadonlyMap<string, PdfFormPlacement | null>;
  /** ページの資源の、PDF の画像の Form の名前 (Form ごとに 1 つ) */
  private pdfFormNames = new Map<PDFRef, PDFName>();
  /** PDF の画像を置く: 箱の左下を原点に寄せ、/Rotate の分を回し、領域の大きさに伸ばして Do する (pdfImageMatrix) */
  private drawPdfForm(f: PdfFormPlacement, a: ImageArea, x: number, y: number) {
    let name = this.pdfFormNames.get(f.ref);
    if (!name) {
      name = this.page.node.newXObject('KmP', f.ref);
      this.pdfFormNames.set(f.ref, name);
    }
    if (f.row && f.W && f.H) {
      // ページの範囲: 領域の大きさに合わせて全体を伸ばし、各ページを左から並べ、下端をそろえる
      const sx = a.width / f.W;
      const sy = a.height / f.H;
      let px = x;
      for (const p of f.row) {
        let n = this.pdfFormNames.get(p.ref);
        if (!n) {
          n = this.page.node.newXObject('KmP', p.ref);
          this.pdfFormNames.set(p.ref, n);
        }
        const m = pdfImageMatrix(p.box, p.rotate, px, this.H - y - a.height, p.width * sx, p.height * sy);
        this.page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m), PDFOperator.of(Ops.DrawObject, [n]), popGraphicsState());
        px += p.width * sx;
      }
      return;
    }
    const m = pdfImageMatrix(f.box, f.rotate, x, this.H - y - a.height, a.width, a.height);
    this.page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m), PDFOperator.of(Ops.DrawObject, [name]), popGraphicsState());
  }
  private imageName(img: PdfImage): PDFName {
    let name = this.imageKeys.get(img);
    if (!name) {
      name = this.page.node.newXObject('KmI', img.ref);
      this.imageKeys.set(img, name);
    }
    return name;
  }

  /**
   * 透視の入る変換の箱 (Painter.projected): 画素にして射影した画像 (RGB と α の SMask) を、その場で埋め込んで描く。
   * 透明を平らにする出力 (PDF/X の一部) と、CMYK だけの出力では描かない (paint が 2D の変換で近似する)
   */
  perspective?: { dpi: number; assets?: AssetStore; parseXml?: (xml: string) => XmlNode; budget: { used: number; limit: number; warned?: boolean } };
  projected(a: Area, x: number, y: number, h: readonly number[]): boolean {
    const o = this.perspective;
    if (!o || this.fl || !this.fonts) return false;
    const r = projectedForPainter(a, x, y, h, this.fonts, { dpi: o.dpi, ...(o.assets ? { assets: o.assets } : {}), ...(o.parseXml ? { parseXml: o.parseXml } : {}), warn: this.warn, budget: o.budget, svgDoc: (src, lang) => (lang ? this.vectorOf(`${src}\0${lang}`) : undefined) ?? this.vectorOf(src) });
    if (!r) return false;
    this.syncTag();
    this.flushText();
    const img = embedPrepared(this.ctx, prepareRgbaSync(r.px.width, r.px.height, r.px.rgba));
    this.page.pushOperators(pushGraphicsState(), concatTransformationMatrix(r.width, 0, 0, r.height, r.x, this.H - r.y - r.height), PDFOperator.of(Ops.DrawObject, [this.imageName(img)]), popGraphicsState());
    return true;
  }

  drawImage(a: ImageArea, x: number, y: number) {
    this.syncTag();
    if (this.flatImage(a, x, y)) return;
    this.flushText();
    // 置いた所の言語で図形にした SVG があればそれ (systemLanguage を照らしたもの)
    const vec = (a.language && this.vectorOf(`${a.src}\0${a.language}`)) || this.vectorOf(a.src);
    if (vec) return this.drawVector(vec, a, x, y);
    // PDF の画像 (Form XObject)。埋め込めなかったものは仮の枠
    const form = this.pdfForms?.get(a.src);
    if (form !== undefined) return form ? this.drawPdfForm(form, a, x, y) : paintPlaceholder(a, x, y, this);
    const img = this.imageOf(a.src);
    if (img) this.imageRendering?.(img, a.rendering);
    // 単位正方形の画像を (幅, 高さ) に伸ばして左下 (x, H − y − 高さ) に置く: q w 0 0 h x y cm /KmI Do Q
    if (img) this.page.pushOperators(pushGraphicsState(), concatTransformationMatrix(a.width, 0, 0, a.height, x, this.H - y - a.height), PDFOperator.of(Ops.DrawObject, [this.imageName(img)]), popGraphicsState());
  }

  /**
   * 背景画像の繰り返し: 1 枚の画像を描くタイリングパターン (PatternType 1、XStep・YStep = タイルの大きさ) を作り、
   * 範囲 region をそのパターンで塗る。タイルの数だけ Do と資源名を出さない (1×1px の背景でも命令は数個)。
   * ベクタ (SVG) の画像は扱わない (false を返し、呼び手が 1 枚ずつ描く)
   */
  drawImageTiled(a: ImageArea, x: number, y: number, region: Rect): boolean {
    this.syncTag();
    if (this.vectorOf(a.src) || this.pdfForms?.has(a.src)) return false;
    const fl = this.fl;
    // 平らにする出力: 透明のグループの中・透明度つきの画像は、1 枚ずつ描く (drawImage で平らにする)
    if (fl && !fl.direct && (fl.recording || fl.alphaMul < 1 || fl.doc.alphaImages.has(a.src))) return false;
    if (fl && !fl.direct) {
      const data = fl.doc.imageData.get(a.src);
      const { M, clips } = fl;
      const rc: SvgClip = { segs: transformSegs([{ op: 'M', x: region.x, y: region.y }, { op: 'L', x: region.x + region.width, y: region.y }, { op: 'L', x: region.x + region.width, y: region.y + region.height }, { op: 'L', x: region.x, y: region.y + region.height }, { op: 'Z' }], M), evenOdd: false };
      let box: Box | undefined = transformBox(M, { x0: region.x, y0: region.y, x1: region.x + region.width, y1: region.y + region.height });
      for (const c of clips) box = box && clipBox(box, c);
      if (box && data && a.width > 0 && a.height > 0) {
        const i0 = Math.floor((region.x - x) / a.width);
        const i1 = Math.ceil((region.x + region.width - x) / a.width);
        const j0 = Math.floor((region.y - y) / a.height);
        const j1 = Math.ceil((region.y + region.height - y) / a.height);
        const n = (i1 - i0) * (j1 - j0);
        const scale = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])) || 1;
        const tiles = () => {
          const out: SvgShape[] = [];
          for (let j = j0; j < j1; j++)
            for (let i = i0; i < i1; i++) {
              const tx = x + i * a.width;
              const ty = y + j * a.height;
              out.push({ segs: [], evenOdd: false, strokeWidth: 0, lineCap: 0, lineJoin: 0, fillOpacity: 1, strokeOpacity: 1, clips: [...clips, rc], image: { kind: data.kind, bytes: data.bytes, matrix: mul(M, [a.width, 0, 0, -a.height, tx, ty + a.height]) as [number, number, number, number, number, number] } });
            }
          return out;
        };
        fl.page.items.push({ box, shapes: tiles, ppi: data.width / Math.max(1e-6, (a.width * scale) / 72), ...(n > 4096 ? { opaqueOnly: msg('透明な物の下に、繰り返しの多い背景画像があるので、画像にできません', 'a transparent object lies over a background image with too many repetitions to rasterize') } : {}) });
      }
    }
    this.flushText();
    const img = this.imageOf(a.src);
    if (img) this.imageRendering?.(img, a.rendering);
    if (!img) return true;
    const ctx = this.ctx.context;
    // パターンの行列はページの既定の座標からなので (ISO 32000-2 §8.7.3.1)、いまの変換 (transform の cm) を前に掛ける
    const stream = ctx.contentStream([concatTransformationMatrix(a.width, 0, 0, a.height, 0, 0), PDFOperator.of(Ops.DrawObject, [PDFName.of('KmI')])], {
      Type: 'Pattern',
      PatternType: 1,
      PaintType: 1,
      TilingType: 1,
      BBox: [0, 0, a.width, a.height],
      XStep: a.width,
      YStep: a.height,
      Matrix: mul(this.patternCtm, [1, 0, 0, 1, x, this.H - y - a.height]),
      Resources: { XObject: { KmI: img.ref } },
    });
    const name = this.addPattern(ctx.register(stream));
    const N = (v: number) => PDFNumber.of(v);
    this.page.pushOperators(
      pushGraphicsState(),
      PDFOperator.of(Ops.NonStrokingColorspace, [PDFName.of('Pattern')]),
      PDFOperator.of(Ops.NonStrokingColorN, [name]),
      PDFOperator.of(Ops.AppendRectangle, [N(region.x), N(this.H - region.y - region.height), N(region.width), N(region.height)]),
      PDFOperator.of(Ops.FillNonZero),
      popGraphicsState(),
    );
    return true;
  }

  fillRect(x: number, y: number, w: number, h: number, color: string) {
    this.syncTag();
    if (this.fl && this.flatPaint((css, k) => this.scaledItem(this.flatItem((p) => p.fillRect(x, y, w, h, css), css), k), color, 1, (css) => this.fillRect(x, y, w, h, css))) return;
    this.flushText();
    if (/^(?:spot|icc)\(/i.test(color)) {
      this.page.pushOperators(pushGraphicsState(), ...colorOps(color, true, this.spots), PDFOperator.of(Ops.AppendRectangle, [PDFNumber.of(x), PDFNumber.of(this.H - y - h), PDFNumber.of(w), PDFNumber.of(h)]), PDFOperator.of(Ops.FillNonZero), popGraphicsState());
      return;
    }
    // 細い長方形 (罫線) の黒は、線と同じにノセを付ける (GWG 2022-R1 の I00004: 細い長方形の実際の線の太さ)
    // 半透明の色 (#rrggbbaa。半透明の字の色の下線など): その濃さで重ねる
    const op = [...this.alphaOps(alphaOf(color), 1), ...this.overprintOps(color, Math.min(w, h), 'line')];
    if (op.length) this.page.pushOperators(pushGraphicsState(), ...op);
    this.page.drawRectangle({ x, y: this.H - y - h, width: w, height: h, color: toPdfColor(color, this.spots.cmyk, this.spots.rgbOnly), borderWidth: 0 });
    if (op.length) this.page.pushOperators(popGraphicsState());
  }

  /**
   * 続けて描く字をためておき、同じ書体・大きさ・色・描き方の字を 1 つのテキストの区切り (BT…ET) にまとめて書く。
   * 字ごとの位置と向きは、テキストの行列 (Tm) で与える (これまでの cm と同じ行列)。字以外を描く前には書き出す
   */
  private run?: TextRun;
  /**
   * フォントなどが変わって閉じた字の並びのうち、まだ書き出していないもの (次の字の並びの最初の字との間に、空白の字でない広い空きが
   * あれば、同じテキストの区切りにまとめて、空きの両隣の 2 字に置き換えの文字列を付ける。placeGlyph の joinAcross)
   */
  private prevRun?: TextRun;
  /** ページの資源の書体の名前 (書体ごとに 1 つ) */
  private fontKeys = new Map<PdfFont, PDFName>();
  /** ページの資源の、縦書きの書体 (WMode 1 の Type 0 書体) の名前 */
  private verticalFontKeys = new Map<PdfFont, PDFName>();
  /**
   * 広げた字の間の空きに、置き換えの文字列 (ActualText) を付けるか (PdfOptions.spacingActualText)。false なら、字の並びごとの囲み (flushSeg) も、
   * フォントの変わる所をまたぐ囲み (joinAcross) も付けない (字の単位・縦中横・分綴のハイフンの ActualText は付ける)
   */
  spacingActualText = true;
  /** 文書の、縦書きの書体 (renderPdf が文書ごとに持つ)。無ければ、縦書きの字も横書きの書体で 1 字ずつ置く */
  verticalFonts?: Map<PdfFont, VerticalFont>;

  /** 色つきの字形を持つ書体の字の描き手 (colorGlyphPdf.ts)。色つきの書体を使わない文書では undefined */
  colorGlyphs?: PdfColorGlyphs;

  drawGlyph(g: GlyphArea, x: number, y: number) {
    // 見えない書式の字 (ゼロ幅の空白・非接合子・接合子・語の結合子・BOM。Unicode の Default_Ignorable_Code_Point) だけの字形は書かない:
    // 書体は空白の字形 (送りを 0 に戻して) で描くことが多く、字を取り出す側 (MuPDF) が空白として読み、「U+22C0」の字の間に空白が入った。
    // 描いても何も見えない (Unicode 15.0 §5.21 の既定の無視できる字は、描かない)
    if (INVISIBLE_ONLY.test(g.text) && !g.hyphen && g.breakSpace === undefined) return;
    this.syncTag();
    const want = this.tagWant;
    if (g.hyphen && this.tags && want && !want.art) {
      // 分綴で行末に足したハイフン (GlyphArea.hyphen): タグ付き PDF では、置き換えの文字列 (ActualText。ISO 32000-1 §14.9.4) を
      // ソフトハイフン (U+00AD) にする。行を分けるために足したハイフンはソフトハイフンで表し、語の一部のハイフン (U+002D) と区別する (§14.8.2.5)。
      // 構造の順に読む字では、語が「inter-national」でなく、見えない区切りの付いた 1 つの語になる。
      // 印の付いた内容を入れ子にせず、構造の節の印の付いた内容 (MCID の BDC) を、ハイフンの所で分けて、その辞書に ActualText を書く
      // (入れ子の印の付いた内容 (/Span の BDC) の後ろの字を、構造の節の字として読まない読み手 (Poppler 24 の pdfinfo -struct-text) がある)
      this.endTag();
      this.page.pushOperators(this.tags.tagger.begin(want, this.tags.page, '\u00AD'));
      this.tagOpen = want;
      this.drawGlyphText(g, x, y);
      this.endTag();
      return;
    }
    this.drawGlyphText(g, x, y);
    // 行末で捨てた空白 (GlyphArea.breakSpace): タグ付き PDF では、行の最後の字の後ろに、その空白を字として書く。構造の順に読む字では
    // 行の区切りが見えないので、空白が無いと、前の行の終わりの語と次の行の初めの語がつながる。語の区切りは空白の字で表す (ISO 32000-1 §14.8.2.5)。
    // 空白の字形は描いても何も見えず、置く位置は字の送りの後ろ (縦書きは下)。書体に空白の字形が無ければ (PDF/A などの .notdef)、書かない
    if (g.breakSpace !== undefined && this.tags) {
      const horizontal = g.writingMode === 'horizontal-tb';
      this.drawGlyphText(
        { ...g, text: g.breakSpace, glyphIds: undefined, glyphPositions: undefined, hyphen: undefined, breakSpace: undefined, baselineX: g.baselineX + (horizontal ? g.advance : 0), baselineY: g.baselineY + (horizontal ? 0 : g.advance) },
        x,
        y,
      );
    }
  }

  /**
   * 字の形で切り抜く字の並びを書いている間の、テキストの区切りの中身 (clipGlyphs)。字の並び (emitRun) は、ここに書体と字の命令だけを足す
   * (色・不透明度・印の付いた内容は書かない)
   */
  private clipOps?: PDFOperator[];
  /** 文書の書体 (字の輪郭で切り抜くとき。clipGlyphs) */
  fonts?: FontManager;

  /**
   * 字の形で切り抜く (CSS の background-clip: text): 字を、文字の描画モード 7 (塗らずに切り抜きの経路に足す。ISO 32000-1 §9.3.6・
   * Table 106) で 1 つのテキストの区切り (BT…ET) に書く。切り抜きは ET で決まり (§9.3.6)、restore (Q) まで続く。
   * 字は描画されないが、字として取り出せる。タグ付き PDF では、飾り (Artifact。§14.8.2.2) の印の付いた内容に入れる (背景の一部)。
   * 透明を平らにする出力・変換の中の字・色つきの字形 (Type 3 の書体の字形は描画モードに依らない) は、字の輪郭で切り抜く (glyphOutline.ts)
   */
  clipGlyphs(glyphs: readonly ClipGlyph[]) {
    if (!glyphs.length || this.fl || glyphs.some((c) => c.m || this.colorGlyphs?.handles(c.g))) {
      // 字の無い切り抜きは、大きさの無い矩形 (何も見えない)
      this.clipPath(glyphs.length && this.fonts ? clipGlyphsOutline(this.fonts, glyphs) : [{ op: 'M', x: 0, y: 0 }, { op: 'L', x: 0, y: 0 }, { op: 'Z' }]);
      return;
    }
    this.endTag();
    this.flushText();
    const ops: PDFOperator[] = [];
    this.clipOps = ops;
    try {
      for (const c of glyphs) this.drawGlyphText(c.g, c.x, c.y);
      this.flushText();
    } finally {
      this.clipOps = undefined;
    }
    const art = this.tags ? [PDFOperator.of('BMC' as never, ['/Artifact'] as never)] : [];
    this.page.pushOperators(pushGraphicsState(), ...art, beginText(), setTextRenderingMode(TextRenderingMode.Clip));
    pushOps(this.page, ops);
    this.page.pushOperators(endText(), ...(art.length ? [PDFOperator.of('EMC' as never)] : []));
    this.clips++;
  }

  private drawGlyphText(g: GlyphArea, x: number, y: number) {
    if (!this.clipOps) {
      this.syncTag();
      if (this.tagOpen && this.tags) this.tags.tagger.text(this.tagOpen, g.text);
    }
    const fl = this.fl;
    if (fl && !fl.direct) {
      if (this.colorGlyphs?.handles(g)) {
        // 色つきの字形: 絵を図形にできれば (SvgShapePainter.colorGlyph)、ほかの物と同じに画素にできる。絵は 1 色でないので、
        // 透明なら (グループの不透明度・文字の色の透明度) いつも画素にする (下の色と合成した 1 色では描けない)
        const drawable = new SvgShapePainter(fl.M, fl.doc.fonts).colorGlyph(g, x, y);
        const it = this.glyphItem(g, x, y, fl.recording ? 1 : fl.alphaMul);
        if (it) {
          if (!drawable) it.opaqueOnly = msg('色つきの字形 (扇形のグラデーション・特別な重ね方などを使うもの) に重なる透明な物は、フラット化できません', 'transparent objects overlapping a color glyph (using sweep gradients, special compositing and so on) cannot be flattened');
          if (fl.recording) {
            fl.recording.push({ item: it, alpha: 1 });
            return;
          }
          if (drawable && (fl.alphaMul < 1 || alphaOf(g.color) < 1)) {
            this.flatRaster(it);
            return;
          }
          fl.page.items.push(it);
        }
        if (!drawable && (fl.alphaMul < 1 || alphaOf(g.color) < 1)) fl.doc.failures.push(msg(`${fl.pageNo} ページ目: 色つきの字形 (扇形のグラデーション・特別な重ね方などを使うもの) の透明は、フラット化できません`, `page ${fl.pageNo}: transparency of a color glyph (using sweep gradients, special compositing and so on) cannot be flattened`));
      } else if (this.flatPaint((css, k) => this.glyphItem({ ...g, color: css }, x, y, k), g.color, 1, (css) => this.drawGlyph({ ...g, color: css }, x, y))) return;
    }
    // 色つきの表 (COLR・CBDT・sbix・SVG) を持つ書体の字は、Type 3 書体の字として描く
    const colored = this.colorGlyphs?.draw(g, x, y, this.page, this.H, (css) => colorOps(css, true, this.spots));
    if (colored) {
      this.flushText();
      pushOps(this.page, colored);
      return;
    }
    const font = this.fontOf(g);
    // 改行しない空白 (U+00A0) は、通常の空白の字形で描く (Arimo の U+00A0 の字形は、fontkit が読めない壊れたデータ)
    const text = g.text.replace(/\u00A0/g, ' ');
    // 字形の並びが、字の並びと 1 対 1 に対応しない字の単位 (書体が並べ替え・合成・分解をしたもの: デーヴァナーガリーの前に置く母音記号・
    // 結合子音、タイ文字の SARA AM など) は、字形ごとの ToUnicode では元の字に戻せないので、/ActualText で元の字の並びを付ける
    // インド系の用字・タイ文字の字の単位は、字形が並べ替えられることがあり、1 対 1 に対応していても付ける (基底の字の送りの中へ戻して置く
    // 記号を、字を取り出す側が別の語と見て、空白を挟んだり順を入れ替えたりするのを防ぐ)。ほかの用字の字の単位は、字と字形の数が違うときだけ付ける
    // (数が同じなら、字形 i は字 i を置き換えたもの (縦書き用の字形など) として、これまでどおり字形ごとの ToUnicode にする)
    // 右から左の文字 (アラビア文字・ヘブライ文字など) の 2 つ以上の字形の並びにも、いつも付ける: 字形は描く順 (左から右。字の順の逆) に並び、
    // 字と字形が同じ数でも対応しない (アラビア文字の語、ヘブライ文字の字 + 母音記号)
    const rtl = RTL_TEXT.test(text);
    const own = g.glyphIds && g.glyphIds.length > 1 ? (rtl ? rtlGlyphChars(font, g.glyphIds, text, g.features) : reorderedGlyphChars(font, g.glyphIds, text, /^[\u0900-\u0E7F]/.test(text) || ACTUAL_TEXT_SEA.test(text))) : undefined;
    // ActualText に書く字の並びは、どの用字でも読む順 (論理の順。text のまま)。ISO 32000-2 §14.9.4 (Replacement text。ISO 32000-1 でも同じ節):
    // ActualText は、見る人が見るものと等しい文字による、内容の置き換え (character substitution)。描く順 (左から右) に並べた字形の並びではなく、
    // 文字列としての置き換えなので、読む順で書く (描く順の文字列だと知らせるには、別の仕組み §14.8.2.5.3 ReversedChars がある)。
    // 読む側の違い (2026-11-11 に測ったもの): PDFium (Chrome・Edge のビューア) は ActualText の字をそのまま返すので、読む順なら正しい語に
    // なる。poppler の pdftotext と MuPDF は、ActualText の字にも右から左の並べ替えを掛けるので、読む順で書くと語が逆順になる (描く順で書いた
    // これまでは、その逆で PDFium が逆順だった)。規格に合わせ、利用者の多いビューアで正しく読める読む順にする。
    // ActualText を読まない取り出し方 (pdfminer.six) は、どちらでも字形ごとの ToUnicode を描く順で返す
    const actual = text;
    let hex: PDFHexString;
    try {
      // 木に字形の番号があれば、それを書く (組版で測った字形と同じ)。無ければ、字を書体で組み直す
      hex = own ? font.encodeGlyphs(g.glyphIds!, '') : g.glyphIds?.length ? font.encodeGlyphs(g.glyphIds, text) : font.encodeText(text, g.features);
    } catch (e) {
      // 字形のデータが壊れている書体 (fontkit が読めない字) は、その字を描かずに続ける (PDF の書き出し全体を止めない)
      // 知らせは書体ごとに 1 度 (壊れた書体では、多くの字が描けない)。初めの字を例に書く
      if (!this.failedFonts.has(g.fontFamily)) {
        this.failedFonts.add(g.fontFamily);
        const cp = (g.text.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
        this.warn(diag('pdf/glyph-not-drawn', msg(`PDF: ${g.fontFamily} に描画できない文字があります (「${g.text}」U+${cp} など: ${errorText(e)})。その文字は描画しません`, `PDF: some characters cannot be drawn in ${g.fontFamily} (such as "${g.text}" U+${cp}: ${errorText(e)}); they are not drawn`), { font: g.fontFamily }));
      }
      return;
    }
    // PDF/A は字形の無い字 (.notdef。CID 0) を指してはいけない (ISO 19005-2 §6.2.11.8)。その字は描かない (Type 0 の書体は、字を 2 バイトの CID で書く)
    if (this.noNotdef && /^(?:[0-9A-Fa-f]{4})*?0000/.test(hex.asString())) {
      if (!this.noNotdef.warned) {
        this.noNotdef.warned = true;
        const cp = (g.text.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
        this.noNotdef.warn(diag('pdf/notdef-not-drawn', msg(`${this.noNotdef.label} では字形の無い文字 (.notdef) を描画できないので、フォント ${g.fontFamily} に字形の無い文字 (U+${cp} など) を描画しません`, `${this.noNotdef.label} does not allow the .notdef glyph, so characters with no glyph in the font ${g.fontFamily} (such as U+${cp}) are not drawn`), { font: g.fontFamily }));
      }
      return;
    }
    const fakeBold = !!g.fakeBold;
    const pos = g.glyphPositions;
    const placedEach = (pos && g.glyphIds && pos.length === g.glyphIds.length) || !!own;
    // 縦書きの行の正立の字 (1 つの字形) は、縦書きの書体 (WMode 1。ISO 32000-1 §9.7.4.3・§9.7.5) の字として書く
    const vertical = this.verticalFor(g, font, hex, rtl || placedEach);
    // 縦書きの書体の字は、OpenType の機能 (vert など。字形の番号を決めるだけ) が違っても同じ並びに続ける: 縦書きの行は、縦書き用の字形に
    // 替わる字 (かな・約物) と替わらない字 (漢字) が交じるので、分けると 1 行が細切れになる
    const stroke = g.textStroke && g.textStroke.width > 0 && alphaOf(g.textStroke.color) > 0 ? g.textStroke : undefined;
    const key = `${g.fontFamily}|${g.fontWeight}|${vertical ? 'V' : (g.features ?? []).join(',')}|${g.fontSize}|${g.color}|${fakeBold}|${stroke ? `${stroke.width}/${stroke.color}` : ''}`;
    if (this.run && this.run.key !== key) {
      // 横書きの字の並びは、すぐに書き出さずに置いておく (次の字の並びの最初の字との間の空きを見てから書く。placeGlyph の joinAcross)
      if (this.chainable(this.run)) {
        if (this.prevRun) this.emitRun(this.prevRun);
        this.prevRun = this.run;
        this.run = undefined;
      } else this.flushText();
    }
    if (!this.run) this.run = { key, font, size: g.fontSize, color: toPdfColor(g.color, this.spots.cmyk, this.spots.rgbOnly), css: g.color, fakeBold, ...(stroke ? { stroke } : {}), ops: [], vertical };
    const phi = (-g.rotation * Math.PI) / 180;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const m = [g.scaleX * cos, g.scaleX * sin, (g.italic ? g.scaleX * cos * ITALIC_SLANT : 0) - sin, (g.italic ? g.scaleX * sin * ITALIC_SLANT : 0) + cos, x + g.baselineX, this.H - (y + g.baselineY)];
    const r = this.run;
    if (placedEach) {
      // GPOS の位置: 字形ごとに、送りの合計とずらし (書体の単位) の位置に置く。字 (text) は最初の字形の ToUnicode に使う
      const fk = font.fk;
      const k = g.fontSize / fk.unitsPerEm;
      // ToUnicode の字: 字と字形が同じ数なら字形ごとに 1 字、違えば最初の字形に全部 (encodeGlyphs と同じ)。
      // ActualText を付けた単位は、書体の cmap でその字形になる字だけ (own)
      const chars = [...text];
      const textOf = (i: number) => (own ? own[i] : chars.length === g.glyphIds!.length ? chars[i] : i === 0 ? text : '');
      let pen = 0;
      const placed = g.glyphIds!.map((id, i) => {
        const [adv, dx, dy] = pos && pos.length === g.glyphIds!.length ? pos[i] : [fk.getGlyph(id).advanceWidth, 0, 0];
        const at = { id, i, adv, u: pen + dx, v: dy };
        pen += adv;
        return at;
      });
      const put = (list: typeof placed) => {
        // ActualText を付ける単位 (own) の字は、広げた字の並びの ActualText (flushSeg) に入れない (ActualText は入れ子にできない)
        for (const at of list) {
          // 見えない書式の字 (ゼロ幅接合子など) の、送りの無い字形は書かない (drawGlyph の INVISIBLE_ONLY と同じ。書体の空白の字形のことが多く、
          // 字を取り出す側 (MuPDF) が空白として読む: 「U‍+‍22C0」が「U + 22C0」になった)
          if (!own && !(at.adv > 0) && INVISIBLE_ONLY.test(textOf(at.i))) continue;
          this.placeGlyph(m, g.fontSize, font.encodeGlyphs([at.id], textOf(at.i)), at.u * k, at.v * k, x - g.x, y - g.y, own ? undefined : textOf(at.i));
        }
      };
      if (own) {
        // 置き換えの文字列 (ISO 32000-1 §14.9.4 Replacement Text): 印の付いた内容 (/Span) の ActualText に、元の字の並びを UTF-16BE で書く。
        // 印の付いた内容はテキストの区切り (BT…ET) の中に置ける (§14.6.1)。前の字の並び (TJ) は、ここで切る。
        // 送りのある字形 (基底の字など) に元の字の並びの全体を付け、送りの無い字形 (基底の字の送りの中へ戻して置く記号) には空の文字列を付ける:
        // 字を取り出す側 (poppler など) は、単位の幅を「最初の字形の始まり〜最後に書いた字形の終わり」と見るので、記号を同じ印の中に書くと、
        // 前後の字との間が空いて見え、空白を挟んでしまう。字形は位置を決めて置くので、書く順で見た目は変わらない
        const span = (list: typeof placed, actual: string) => {
          if (!list.length) return;
          this.closeSpan(r);
          this.flushSeg(r);
          r.ops.push(PDFOperator.of('BDC' as never, ['/Span', `<</ActualText <${utf16Hex(actual)}>>>`] as never));
          put(list);
          this.flushSeg(r);
          r.ops.push(PDFOperator.of('EMC' as never));
        };
        const spacing = placed.filter((p) => p.adv > 0);
        if (spacing.length) {
          span(spacing, actual);
          span(placed.filter((p) => !(p.adv > 0)), '');
        } else span(placed, actual);
      } else put(placed);
      return;
    }
    // 右から左の文字の、1 つの字形: 字形に登録された字 (ToUnicode。書体の字形ごとに 1 つ。最初に使ったときの字) と違う字のとき
    // (同じ字形を別の字に使う書体: ی の単独形と ى など) と、2 字以上を 1 つの字形で表すとき (ヘブライ文字の合字など) は、ActualText で字を与える
    if (rtl && g.glyphIds?.length === 1) {
      const multi = text.length > (text.codePointAt(0)! > 0xffff ? 2 : 1);
      if (multi || font.glyphText(g.glyphIds[0]) !== text) {
        this.flushSeg(r);
        r.ops.push(PDFOperator.of('BDC' as never, ['/Span', `<</ActualText <${utf16Hex(actual)}>>>`] as never));
        this.placeGlyph(m, g.fontSize, hex, 0, 0, x - g.x, y - g.y);
        this.flushSeg(r);
        r.ops.push(PDFOperator.of('EMC' as never));
        return;
      }
    }
    // 右から左の文字は、字形の並ぶ順が字の順と違うので、広げた字の並びの ActualText の対象にしない
    if (this.cell && !this.cell.single && vertical) {
      // 縦中横の枠: 最初の字の前で印の付いた内容を始める。枠の字は横に並ぶので、1 字ずつ Tm から書く (前の字の並びにも続けない)
      this.flushSeg(r);
      if (this.cell.text !== undefined) {
        r.ops.push(PDFOperator.of('BDC' as never, ['/Span', `<</ActualText <${utf16Hex(this.cell.text)}>>>`] as never));
        this.cell.text = undefined;
        this.cell.open = true;
      }
      this.placeGlyph(m, g.fontSize, hex, 0, 0, x - g.x, y - g.y, undefined, vertical);
      return;
    }
    this.placeGlyph(m, g.fontSize, hex, 0, 0, x - g.x, y - g.y, rtl ? undefined : text, vertical);
  }

  /**
   * 最後に書いた字の命令が、縦書きの書体の字の並びの全体 (並びの始まりからの TJ) なら、その命令の引数 (args[0] が TJ の配列)・中身・始まりの位置。
   * 次の字の並びが、すぐ左の、上端のそろった行なら、この命令を 2 つに分ける (flushSeg)
   */
  private lastColumn?: { args: string[]; parts: string[]; x: number; y: number; size: number };

  /**
   * 縦中横の枠の字を描いている間の印。text は、枠の最初の字の前に書く ActualText (書いたら undefined)、open は BDC を書いたか。
   * single は 1 字だけの枠 (ふつうの縦書きの字と同じに、行の字の並びに続ける)
   */
  private cell?: { text?: string; open: boolean; single: boolean };

  /**
   * 縦中横 (縦書きの行の 1 字分の枠に、横に並べた字): 字を縦書きの書体の字として 1 つずつ置き、2 字以上の枠は 1 つの印の付いた内容にして、
   * 字の並びを書き添える (ISO 32000-1 §14.9.4)。字を取り出す側は、枠を縦書きの行の中の 1 つの単位として読む (横書きの書体の字の並びの
   * ままだと、行の向きの違う別の行として、行の外へ出す・行を分ける)。字の位置は変えない。
   * 1 つの字形で書ける字が、同じ書体・大きさ・色で並ぶときだけ (ほかは false を返し、これまでどおり横書きの書体の字として描く)
   */
  drawTateChuYoko(a: TateChuYokoArea, x: number, y: number): boolean {
    this.syncTag();
    const gs = a.glyphs;
    const g0 = gs[0];
    if (!this.verticalFonts || a.writingMode === 'horizontal-tb' || !gs.length) return false;
    // 平らにする出力の、透明な字・グループの中の字は、1 字ずつ描く (drawGlyph で平らにする)
    const fl = this.fl;
    if (fl && !fl.direct && (fl.recording || fl.alphaMul < 1 || gs.some((g) => alphaOf(g.color) < 1))) return false;
    const simple = (g: GlyphArea) =>
      g.rotation === 0 && g.color !== 'transparent' && g.glyphIds?.length === 1 && !RTL_TEXT.test(g.text) && !this.colorGlyphs?.handles(g) &&
      !g.transform && g.opacity === undefined && !g.orientation &&
      g.fontFamily === g0.fontFamily && g.fontWeight === g0.fontWeight && g.fontSize === g0.fontSize && g.color === g0.color && !g.fakeBold === !g0.fakeBold && !g.textStroke && !g0.textStroke;
    if (!gs.every(simple)) return false;
    this.cell = { text: gs.map((g) => g.text).join(''), open: false, single: gs.length === 1 };
    try {
      for (const g of gs) this.drawGlyph(g, x + g.x, y + g.y);
    } finally {
      // 枠の字は同じ並び (run) に入る (書体・大きさ・色が同じ) ので、印の付いた内容は 1 つのテキストの区切り (BT…ET) の中で閉じる (§14.6.1)
      if (this.cell.open && this.run) {
        this.flushSeg(this.run);
        this.run.ops.push(PDFOperator.of('EMC' as never));
      }
      this.cell = undefined;
    }
    return true;
  }

  /**
   * 字 g を縦書きの書体 (WMode 1) の字として書くなら、その書体。書かないなら undefined (これまでどおり、横書きの書体の字として置く)。
   * 縦書きの行の正立の字で、1 つの字形のものだけ: 横倒しの字 (rotation 90) は、回したテキストの行列の横書きの字のままで、上から下へ並ぶ
   */
  private verticalFor(g: GlyphArea, font: PdfFont, hex: PDFHexString, complex: boolean): VerticalFont | undefined {
    if (!this.verticalFonts || complex || (g.writingMode === 'horizontal-tb' && !this.cell) || g.rotation !== 0) return undefined;
    const w = widthOfHex(hex);
    const code = hex.asString();
    if (w === undefined || code.length !== 4) return undefined;
    let vf = this.verticalFonts.get(font);
    if (!vf) this.verticalFonts.set(font, (vf = { ref: this.ctx.context.nextRef(), origins: new Map() }));
    // 縦書きの原点の横の位置 (位置のベクトル v の x。1/1000 em): 全角の字 (送り 1000) は既定の「送りの半分」(§9.7.4.3 の DW2 の既定)。
    // ほかの字は、整数に丸めた値を W2 に書く (送りを整数に切り捨てて読む読み手 (PDFium) でも、字の位置が変わらないように)
    if (w !== 1000) vf.origins.set(parseInt(code, 16), Math.round(w / 2));
    return vf;
  }

  /**
   * 字を、ためている並び (run) に置く。同じ行列で同じ基線に並ぶ字は 1 つの文字列 (TJ。字の間隔は字送りの調整で表す) にまとめ、
   * 字ごとに Tm と Tj を書かない (PDF の内容が数分の 1 になる)。基線の違う字 (ずらした字形・横書きの書体で置く縦書きの字) は Tm から書き直す。
   * (u, v) は行列 m の文字空間での字の原点 (GPOS のずらし)。(ox, oy) は字の親の領域の原点、text は元の字 (分からなければ undefined)。
   * vertical があれば、縦書きの書体 (WMode 1) の字: 同じ行 (横の位置が同じ) に上から下へ並ぶ字を、1 つの文字列にまとめる。
   * 字を取り出す側は、横書きの書体の字が 1 字ずつ縦に並ぶものを別々の行と見るが、縦書きの書体の字の並びは 1 つの行として読む
   */
  private placeGlyph(m: number[], size: number, hex: PDFHexString, u: number, v: number, ox: number, oy: number, text?: string, vertical?: VerticalFont) {
    const r = this.run!;
    let px = m[4] + m[0] * u + m[2] * v;
    let py = m[5] + m[1] * u + m[3] * v;
    const prev = this.prevRun;
    if (prev) {
      this.prevRun = undefined;
      if (vertical || r.ops.length || r.seg || !this.joinAcross(prev, r, m, size, px, py, text)) this.emitRun(prev);
    }
    this.placeOne(r, m, size, hex, ox, oy, text, px, py, vertical);
  }

  /** フォントの変わる所をまたいで開いている、置き換えの文字列の印の付いた内容を閉じる (ためている字を書いてから) */
  private closeSpan(r: TextRun) {
    const sp = r.span;
    if (!sp) return;
    this.flushSeg(r);
    sp.args[1] = `<</ActualText <${utf16Hex(sp.text)}>>>`;
    r.ops.push(PDFOperator.of('EMC' as never));
    r.span = undefined;
  }

  /** 字の並び r を、閉じずに置いておけるか (次の字の並びと、1 つのテキストの区切りにまとめられる形か) */
  private chainable(r: TextRun): boolean {
    // 描く状態 (不透明度・ノセ・疑似太字の線) をテキストの区切りの中で変えない字の並びだけ (q・Q はテキストの区切りの中に置けない。
    // ISO 32000-1 §9.4.1 の図 9)。透明を平らにする出力・縦中横などの枠の字・縦書きの書体の字も、まとめない
    return this.spacingActualText && !r.vertical && !r.fakeBold && !r.stroke && !this.fl && !this.cell && !this.blackOverprint && alphaOf(r.css) >= 1 && !!r.seg && !r.seg.v;
  }

  /**
   * 前の字の並び prev の最後の字と、次の字の並び r の最初の字 (原点 (px, py)、元の字 text) の間が、同じ基線の上の、空白の字でない広い空き
   * (字間・和欧の間の空き) なら、2 つの字の並びを 1 つのテキストの区切りにまとめ (r.merged)、空きでつながった字の並び (前の字の並びの、
   * 広い空きでつながった字の始まりから。TextSeg.st) を、置き換えの文字列 (ISO 32000-1 §14.9.4。/Span の ActualText に、元の字の並び) の
   * 印の付いた内容で囲み始める (囲みは、次の字の並びの、空きの無い所・空白の字・字の並びの終わりまで。placeOne・closeSpan)。
   * 字を取り出す側は、フォントの変わる所の空きと、隣り合う囲みの間の空きから、空白を推測する。印の付いた内容は、テキストの区切りの中で始めたら
   * 同じ区切りの中で閉じる (§14.6.1) ので、区切りをまとめる。タグ付き PDF の印 (MCID) は、区切りの外で変わる (印が変われば、ここに来る前に
   * 書き出す) ので、交わらない。まとめたら true
   */
  private joinAcross(prev: TextRun, r: TextRun, m: number[], size: number, px: number, py: number, text: string | undefined): boolean {
    const s = prev.seg;
    const st = s?.st;
    if (!s || !st || s.v || !s.join || !this.chainable(prev) || r.fakeBold || r.stroke || alphaOf(r.css) < 1) return false;
    // 同じ行の字だけ (表の別のセル・ルビの字は、別の行)
    if (!this.curLine || s.line !== this.curLine) return false;
    if (text === undefined || st.text === undefined || !text || /^\s/.test(text) || endsWs(st)) return false; // Unicode の空白: 空白の字 (U+3000 も) で始まる並びはつなげない
    if (s.a !== m[0] || s.b !== m[1] || s.c !== m[2] || s.d !== m[3]) return false;
    const det = s.a * s.d - s.b * s.c;
    if (Math.abs(det) < 1e-9) return false;
    const dx = px - s.x;
    const dy = py - s.y;
    const t = (dx * s.d - dy * s.c) / det;
    const n = (s.a * dy - s.b * dx) / det;
    // 空き (字の大きさに対する割合。小さいほうの字の大きさで): WIDE_GAP 以上で、2 em まで (それより離れた字は、別の段・表の欄などの字)
    const gap = (t - s.pen) / Math.min(size, s.size);
    if (Math.abs(n) >= 1e-4 || gap < WIDE_GAP - 5e-4 || gap > 2) return false;
    if (prev.span) {
      // 前の字の並びで開いた囲みを、そのまま続ける
      this.flushSeg(prev);
      r.span = prev.span;
      prev.span = undefined;
    } else {
      // 前の字の並びを、空きでつながった字の始まりで分け、前を書いてから、後ろを囲みの中に書き直す
      const tail = s.parts.slice(st.at);
      if (st.at > 0) {
        s.parts.length = st.at;
        // 始まりの字の前の字送りの調整 (空き) は、分けた後ろの字の並びの原点で表すので、書かない
        if (s.parts.length && !s.parts[s.parts.length - 1].startsWith('<')) s.parts.length--;
        s.chains.length = st.chains;
        if (st.chain) s.chains[st.chains - 1] = st.chain;
        this.flushSeg(prev);
      } else prev.seg = undefined;
      const args = ['/Span', ''];
      prev.ops.push(PDFOperator.of('BDC' as never, args as never));
      prev.seg = { a: s.a, b: s.b, c: s.c, d: s.d, x: st.x, y: st.y, size: s.size, parts: tail, pen: s.pen - st.t, join: true, chains: [{ at: 0, text: st.text }], ox: s.ox, oy: s.oy, inSpan: true, line: s.line };
      this.flushSeg(prev);
      r.span = { args, text: st.text };
    }
    r.span.text += text;
    r.merged = [...(prev.merged ?? []), prev];
    prev.merged = undefined;
    return true;
  }

  /** 字を、字の並び r に置く (placeGlyph。原点 (px, py) は、ずらしを足した字の原点) */
  private placeOne(r: TextRun, m: number[], size: number, hex: PDFHexString, ox: number, oy: number, text: string | undefined, px: number, py: number, vertical?: VerticalFont) {
    // 文字列の送り (1/1000 em。PDF の W と同じ値)。分からなければまとめない
    const w = widthOfHex(hex);
    const s = r.seg;
    if (vertical) {
      // 縦書きの書体の字は、縦書きの原点 (横書きの原点 + 位置のベクトル v) をテキストの位置に合わせて描かれる (ISO 32000-1 §9.7.4.3)。
      // 字形の位置を変えないよう、テキストの位置を v だけずらす: v = (送りの半分, 880)/1000 em (DW2 の既定。全角でない字は W2 に書く値)。
      // 読む側が計算する字形の位置 (テキストの位置 − v) を、横書きの書体の字として Tm に書いていた値 (1/10000 に丸めた原点) に合わせる:
      // 字形を画素の何分の 1 かの位置に丸めて描く描き手 (Poppler は 1/4 画素) では、1/10000 pt に満たない差でも、丸めの境をまたいだ字が
      // 動いて見える。行列も Tm に書く値 (丸めた値) で計算する。字ごとに丸めた位置に合わせるので、行の中の字の間に、小さな数
      // (丸めの差。0.01/1000 em ほど) が入る
      const vx = ((w === 1000 ? 500 : Math.round(w! / 2)) * size) / 1000;
      const vy = (VERTICAL_ORIGIN_Y * size) / 1000;
      px = round4(px) + round4(m[0]) * vx + round4(m[2]) * vy;
      py = round4(py) + round4(m[1]) * vx + round4(m[3]) * vy;
      // 縦書きの書体の並び: 字は文字空間の y の負の向きへ進む (送り −1000。§9.7.4.3)。横の位置が同じなら同じ行 (回していない・傾けていない字だけ)。
      // TJ の数は、縦書きでは縦の位置から引く (§9.4.4): 正なら下 (先) へ進める。pen は、読む側が計算する位置 (書いた数で進めたもの)
      if (s && s.v && s.join && s.a === m[0] && m[1] === 0 && m[2] === 0 && m[3] === 1 && s.b === 0 && s.c === 0 && s.d === 1 && Math.abs(px - s.x) < 1e-7) {
        const n = py - s.y;
        const adj = Math.round(((s.pen - n) * 1000 * 1e5) / size) / 1e5;
        // 字を詰める向き (負の数) の大きな調整はしない (Tm から書き直す): TJ の数を横書きの向きで読む読み手 (PDFium) が、
        // 詰めた所 (続く約物の間など) を広い空きと見て、空白を挟む
        if (adj >= -VERTICAL_MAX_TIGHTEN) {
          if (adj !== 0) s.parts.push(decimal(adj));
          this.chain(s, ox, oy, text, adj >= WIDE_GAP * 1000 - 0.5, !!this.curLine && s.line === this.curLine);
          s.line = this.curLine;
          s.parts.push(`<${hex.asString()}>`);
          s.pen -= (adj * size) / 1000 + size;
          return;
        }
      }
      this.flushSeg(r);
      r.seg = { a: m[0], b: m[1], c: m[2], d: m[3], x: px, y: py, size, parts: [`<${hex.asString()}>`], pen: -size, join: true, chains: [{ at: 0, text }], ox, oy, v: true, line: this.curLine };
      return;
    }
    if (s && w !== undefined && s.join && !s.v && s.a === m[0] && s.b === m[1] && s.c === m[2] && s.d === m[3]) {
      // この字の原点を、並びの原点からの文字空間の座標 (t, n) で表す。n (基線と直交する向き) が 0 なら同じ基線
      const dx = px - s.x;
      const dy = py - s.y;
      const det = s.a * s.d - s.b * s.c;
      if (Math.abs(det) > 1e-9) {
        const t = (dx * s.d - dy * s.c) / det;
        const n = (s.a * dy - s.b * dx) / det;
        if (Math.abs(n) < 1e-4) {
          // TJ の数は 1/1000 文字空間単位 (字の大きさ倍される前) で、正なら左 (前) へ戻す
          const adj = ((s.pen - t) * 1000) / size;
          const wide = adj <= -(WIDE_GAP * 1000 - 0.5);
          // 前の字と、空白の字でない広い空きでつながるか (TextSeg.st)
          const st = s.st;
          const sameLine = !!this.curLine && s.line === this.curLine;
          const connect = sameLine && wide && !!text && !/^\s/.test(text) && st?.text !== undefined && !endsWs(st); // Unicode の空白: 取り出す字の空白 (U+3000 も)
          // フォントの変わる所をまたいだ囲み (joinAcross) は、つながらない字の前で閉じる (この字は新しい字の並びに置く)
          if (r.span && !connect) this.closeSpan(r);
          else {
            if (Math.abs(adj) >= 5e-5) s.parts.push(num(adj));
            if (connect) appendText(st!, text);
            else s.st = { at: s.parts.length, t, x: px, y: py, text, chains: s.chains.length, chain: { ...s.chains[s.chains.length - 1] } };
            if (r.span) r.span.text += text;
            this.chain(s, ox, oy, text, wide, sameLine);
            s.line = this.curLine;
            if (text && isWsText(text)) (s.ws ??= new Set()).add(s.parts.length);
            s.parts.push(`<${hex.asString()}>`);
            s.pen = t + (w * size) / 1000;
            return;
          }
        }
      }
    }
    // 囲み (joinAcross) の中の字の並びを、ここで続けられなければ、囲みを閉じる (囲みを始めた直後の最初の字は、囲みの中に置く)
    if (r.span && s) this.closeSpan(r);
    this.flushSeg(r);
    r.seg = { a: m[0], b: m[1], c: m[2], d: m[3], x: px, y: py, size, parts: [`<${hex.asString()}>`], pen: w === undefined ? 0 : (w * size) / 1000, join: w !== undefined, chains: [{ at: 0, text }], ox, oy, st: { at: 0, t: 0, x: px, y: py, text, chains: 0 }, line: this.curLine, ...(r.span ? { inSpan: true } : {}), ...(text && isWsText(text) ? { ws: new Set([0]) } : {}) };
  }

  /**
   * 字の並び s に、次の字 (親の領域の原点 (ox, oy)、元の字 text) を続けるときの、ひと続きの字の並び (chains) の更新。
   * wide は、前の字との間を WIDE_GAP より広げたか
   */
  private chain(s: TextSeg, ox: number, oy: number, text: string | undefined, wide: boolean, sameLine: boolean) {
    // 同じ親の領域に続けて置かれた字は、ひと続きの字の並び (字の間の空きは、字間・行の両端揃えで広げたもの)。親が変われば
    // (別のセル・ルビなど)、並びを分ける: 間の空きは、字の並びの切れ目 (読む側が空白を推測してよい所)。ただし、同じ行の中の
    // 行内の箱の境で、空白の字でない広い空きでつながる字 (字間を広げた行の <b>・両端揃えの最後の行の <span>) は、同じ並びに続ける
    const c = s.chains[s.chains.length - 1];
    if (Math.abs(ox - s.ox) > 1e-6 || Math.abs(oy - s.oy) > 1e-6) {
      s.ox = ox;
      s.oy = oy;
      if (!(sameLine && wide && text && c.text !== undefined && !endsWs(c) && !/^\s/.test(text))) { // Unicode の空白: 取り出す字の空白 (U+3000 も)
        s.chains.push({ at: s.parts.length, text });
        return;
      }
    }
    // ほんものの空白の字の前後の空き (語の間を広げた両端揃え) は数えない: 空白の字が、そのまま取り出される
    if (wide && c.text !== undefined && text !== undefined && !endsWs(c) && !/^\s/.test(text)) c.wide = true; // Unicode の空白: 取り出す字の空白 (U+3000 も)
    if (c.text === undefined || text === undefined) c.text = undefined;
    else appendText(c, text);
  }

  /** ためている文字列を、Tm と Tj (字送りの調整があれば TJ) として run の命令に移す。数値は文字列にして渡す (pdf-lib の PDFNumber を作らない。1/10000 に丸める) */
  private flushSeg(r: { ops: PDFOperator[]; seg?: TextSeg }) {
    const s = r.seg;
    if (!s) return;
    r.seg = undefined;
    // 縦書きの書体の並びの位置は、1/100000000 まで書く (placeGlyph: 読む側が位置のベクトルを引いた字形の位置を、丸めた横書きの原点に合わせる)
    const at = s.v ? (v: number) => decimal(Math.round(v * 1e8) / 1e8) : num;
    r.ops.push(PDFOperator.of(Ops.SetTextMatrix, [num(s.a), num(s.b), num(s.c), num(s.d), at(s.x), at(s.y)] as never));
    // 字を取り出す側の PDFium は、字を書く命令 (Tj・TJ) ごとの始まりの位置を比べ、前の命令と高さがほぼ同じで、左にある命令を、同じ横書きの
    // 行の前の語とみて順を入れ替える。縦書きの行 (右から左へ並ぶ) を 1 行 1 命令で書くと、上端のそろった隣の行と順が入れ替わるので、
    // そうなる前の行の命令を、途中で 2 つの命令に分ける (後ろの命令の始まりが下になる。続きの TJ なので、字の位置は変わらない)
    const prev = this.lastColumn;
    this.lastColumn = undefined;
    if (prev && s.x < prev.x && Math.abs(s.y - prev.y) <= 0.6 * Math.max(s.size, prev.size)) {
      const strings = prev.parts.flatMap((part, k) => (part.startsWith('<') ? [k] : []));
      // 後ろの命令は 2 字 (並びが 3 字以下なら 1 字): 1 字だけの命令は、読む側が向きを決められないことがある
      const at = strings[Math.max(strings.length - 2, 1)];
      prev.args[0] = `[${prev.parts.slice(0, at).join('')}] TJ\n[${prev.parts.slice(at).join('')}]`;
    }
    const show = (parts: string[], first: boolean) => {
      const args = [parts.length === 1 ? parts[0] : `[${parts.join('')}]`];
      r.ops.push(PDFOperator.of(parts.length === 1 ? Ops.ShowText : Ops.ShowTextAdjusted, args as never));
      // 縦書きの書体の、2 字以上の並びの最後の命令で、並びの始まりから書いたもの (後で分けることがある)
      if (s.v && first && parts.filter((part) => part.startsWith('<')).length > 1) this.lastColumn = { args, parts, x: s.x, y: s.y, size: s.size };
      else this.lastColumn = undefined;
    };
    if (s.inSpan || !this.spacingActualText || !s.chains.some((c) => c.wide && c.text !== undefined)) {
      show(s.parts, true);
      return;
    }
    // 字の間を広げた字の並び: 置き換えの文字列 (ISO 32000-1 §14.9.4) で、元の字の並びを書き添える。字を取り出す側は、印の付いた
    // 内容 (/Span … BDC 〜 EMC。§14.6) の中の字を、この文字列に置き換えるので、字の間の広さから空白を推測しない。印の付いた内容は
    // テキストの区切り (BT…ET) の中に置ける (§14.6.1)。字の位置 (TJ の字送りの調整) は変えない: 並びの切れ目で TJ を分けるだけで、
    // 切れ目の空きは、前の TJ の終わりの調整量になる。広げていない並びには付けない
    s.chains.forEach((c, i) => {
      const end = s.chains[i + 1]?.at ?? s.parts.length;
      const span = c.wide && c.text !== undefined;
      if (!span) {
        show(s.parts.slice(c.at, end), i === 0);
        return;
      }
      // 並びの端の空白の字 (字間を広げた行の、語の間の空白の字の後ろで、フォント・行内の箱が変わる所など) は、囲みの外に書く:
      // 囲みの中に入れると、読む側は、置き換えの文字列の端の空白に加えて、囲みの外の空き (空白の字の後ろの字間) からも空白を推測し、
      // 空白が 2 つになる。囲みの外の空白の字は、字形の ToUnicode のまま取り出され、続く空きから空白を足さない (語の間を広げた行と同じ)
      const isWs = (k: number) => !!s.ws?.has(k);
      const isGlyph = (k: number) => s.parts[k].startsWith('<');
      let from = c.at;
      while (from < end && (!isGlyph(from) || isWs(from))) from++;
      let to = end;
      while (to > from && (!isGlyph(to - 1) || isWs(to - 1))) to--;
      let text = c.text!;
      if (from > c.at) text = text.replace(/^\s+/, ''); // Unicode の空白: 囲みの外に出す空白の字 (U+3000 も)
      if (to < end) text = text.replace(/\s+$/, ''); // Unicode の空白: 囲みの外に出す空白の字 (U+3000 も)
      if (from >= to || !text) {
        show(s.parts.slice(c.at, end), i === 0);
        return;
      }
      if (from > c.at) show(s.parts.slice(c.at, from), i === 0);
      r.ops.push(PDFOperator.of('BDC' as never, ['/Span', `<</ActualText <${utf16Hex(text)}>>>`] as never));
      show(s.parts.slice(from, to), i === 0 && from === c.at);
      r.ops.push(PDFOperator.of('EMC' as never));
      if (to < end) show(s.parts.slice(to, end), false);
    });
  }

  /** ためた字を書き出す (透明を平らにする出力では、先に、ためた画像にする範囲を描く: そちらが先に描いた物なので) */
  flushText() {
    this.flushPendingRaster();
    this.flushRun();
  }

  /** ためた字 (run) を書き出す */
  private flushRun() {
    const prev = this.prevRun;
    this.prevRun = undefined;
    if (prev) this.emitRun(prev);
    const r = this.run;
    if (!r) return;
    this.run = undefined;
    this.emitRun(r);
  }

  /** ページの資源の、字の並び r のフォントの名前 */
  private fontKey(r: TextRun): PDFName {
    const keys = r.vertical ? this.verticalFontKeys : this.fontKeys;
    let name = keys.get(r.font);
    if (!name) {
      name = r.vertical ? this.page.node.newFontDictionary(`${r.font.name}-V`, r.vertical.ref) : this.page.node.newFontDictionary(r.font.name, r.font.ref);
      keys.set(r.font, name);
    }
    return name;
  }

  /** 字の並び r (と、r にまとめた前の字の並び) を、1 つのテキストの区切りとしてページに書く */
  private emitRun(r: TextRun) {
    this.closeSpan(r);
    this.flushSeg(r);
    const runs = r.merged ? [...r.merged, r] : [r];
    const first = runs[0];
    // フォントの名前は、書く順に取る (まとめた字の並びの、前のものから)
    const names = runs.map((x) => this.fontKey(x));
    // 字の形で切り抜く字の並び (clipGlyphs): 書体と字の命令だけ
    if (this.clipOps) {
      runs.forEach((x, i) => {
        this.clipOps!.push(setFontAndSize(names[i], x.size));
        for (const o of x.ops) this.clipOps!.push(o);
      });
      return;
    }
    r = first;
    this.page.pushOperators(
      pushGraphicsState(),
      // 半透明の字の色 (#rrggbbaa。CSS の color: rgba()): その濃さで重ねる (塗りと、疑似太字の輪郭)
      ...this.alphaOps(alphaOf(r.css), r.stroke ? alphaOf(r.stroke.color) : alphaOf(r.css)),
      ...this.overprintOps(r.css, r.size, 'text'),
      // 縁取り (GlyphArea.textStroke): 塗りと輪郭のなぞり (文字の描画モード 2。ISO 32000-2 §9.3.6 の Table 104) で、輪郭に指定の幅と色の線を引く。
      // 線は輪郭の中心に沿う (継ぎ目は丸)。疑似太字の線より優先する
      ...(r.stroke ? [setTextRenderingMode(TextRenderingMode.FillAndOutline), setLineWidth(r.stroke.width), PDFOperator.of(Ops.SetLineJoinStyle, [PDFNumber.of(1)]), ...colorOps(r.stroke.color, false, this.spots)] : []),
      // 疑似太字: 塗りと輪郭のなぞり (文字の描画モード 2) で字を太らせる
      // 疑似太字: 塗りと輪郭。継ぎ目は丸 (Canvas の strokeText と同じ lineJoin = 'round')
      ...(r.fakeBold && !r.stroke ? [setTextRenderingMode(TextRenderingMode.FillAndOutline), setLineWidth(r.size * FAKE_BOLD), PDFOperator.of(Ops.SetLineJoinStyle, [PDFNumber.of(1)]), ...colorOps(r.css, false, this.spots)] : []),
      beginText(),
    );
    runs.forEach((x, i) => {
      this.page.pushOperators(...colorOps(x.css, true, this.spots), setFontAndSize(names[i], x.size));
      pushOps(this.page, x.ops);
    });
    this.page.pushOperators(endText(), popGraphicsState());
  }

  /** 線を引く。色が無ければトンボ (レジストレーション色)。色があれば、その色 (画像の代わりの枠・案内の線) */
  strokeLine(l: Line, width: number, color?: string) {
    this.syncTag();
    const fl = this.fl;
    if (fl && !fl.direct) {
      if (color === undefined) {
        // トンボ (レジストレーション色): 下の物として、黒の線で覚える
        const it = this.flatItem((p) => p.strokeLine(l, width, '#000000'));
        if (fl.recording) {
          if (it) fl.recording.push({ item: it, alpha: 1 });
          return;
        }
        if (it) fl.page.items.push(it);
      } else if (this.flatPaint((css, k) => this.scaledItem(this.flatItem((p) => p.strokeLine(l, width, css)), k), color, 1, (css) => this.strokeLine(l, width, css))) return;
    }
    this.flushText();
    const cs = color === undefined ? spotColorSpace(REGISTRATION, this.spots) : undefined;
    const colorSet = cs ? [PDFOperator.of(Ops.StrokingColorspace, [cs]), PDFOperator.of(Ops.StrokingColorN, [PDFNumber.of(1)])] : colorOps(color ?? '#000', false, this.spots);
    this.page.pushOperators(
      pushGraphicsState(),
      ...(color === undefined ? [] : [...this.alphaOps(1, alphaOf(color)), ...this.overprintOps(color, width, 'line')]),
      setLineWidth(width),
      ...colorSet,
      PDFOperator.of(Ops.MoveTo, [PDFNumber.of(l.x1), PDFNumber.of(this.H - l.y1)]),
      PDFOperator.of(Ops.LineTo, [PDFNumber.of(l.x2), PDFNumber.of(this.H - l.y2)]),
      PDFOperator.of(Ops.StrokePath),
      popGraphicsState(),
    );
  }

  clipPath(path: PathSeg[], evenOdd?: boolean) {
    if (this.flatClip(path, evenOdd)) return;
    this.endTag();
    this.flushText();
    this.page.pushOperators(pushGraphicsState(), ...this.pathOps(path), PDFOperator.of(evenOdd ? Ops.ClipEvenOdd : Ops.ClipNonZero), PDFOperator.of(Ops.EndPath));
    this.clips++;
  }

  clipRect(r: Rect) {
    if (this.flatClip([{ op: 'M', x: r.x, y: r.y }, { op: 'L', x: r.x + r.width, y: r.y }, { op: 'L', x: r.x + r.width, y: r.y + r.height }, { op: 'L', x: r.x, y: r.y + r.height }, { op: 'Z' }])) return;
    this.endTag();
    this.flushText();
    const { page, H } = this;
    const x = r.x;
    const y = H - r.y - r.height;
    page.pushOperators(pushGraphicsState());
    // re W n  : 矩形をクリップパスにする
    page.pushOperators(...rectClipOps(x, y, r.width, r.height));
    this.clips++;
  }

  restore() {
    const f = this.fl;
    if (f) {
      f.clips = f.clipStack.pop() ?? [];
      if (f.recording) return;
    }
    this.endTag();
    this.flushText();
    this.page.pushOperators(popGraphicsState());
    this.clips--;
  }

  // ───────────── 透明を平らにする (PDF/X-1a・X-3。pdfFlatten.ts) ─────────────

  /** 切り抜きを、平らにする処理の状態にも積む。透明のグループの中身を覚えている間は命令を書かない (true を返す) */
  private flatClip(path: PathSeg[], evenOdd?: boolean): boolean {
    const f = this.fl;
    if (!f) return false;
    f.clipStack.push(f.clips);
    f.clips = [...f.clips, { segs: transformSegs(path, f.M), evenOdd: !!evenOdd }];
    return !!f.recording;
  }

  /** 描いた物の図形の不透明度に k を掛ける */
  private scaledItem(it: FlatItem | undefined, k: number): FlatItem | undefined {
    if (!it || k === 1) return it;
    const shapes = scaleOpacity(it.shapes(), k);
    return { ...it, shapes: () => shapes, solid: undefined };
  }

  /** いまの変換・切り抜きで、SvgShapePainter に描かせた図形を、描いた物にする (描く範囲が無ければ undefined) */
  private flatItem(draw: (p: SvgShapePainter) => void, css?: string): FlatItem | undefined {
    const f = this.fl!;
    const p = new SvgShapePainter(f.M, f.doc.fonts, undefined, undefined, f.clips);
    draw(p);
    const shapes = p.shapes;
    const box = shapesBox(shapes);
    if (!box) return undefined;
    // K だけの黒の細い長方形 (罫線) にはノセを付けることがあるので、下の色には使わない
    const solid = css && !(this.blackOverprint && isKBlack(css)) ? solidOf(shapes, f.doc.toCmyk, css) : undefined;
    return { box, shapes: () => shapes, ...(solid ? { solid } : {}) };
  }

  /**
   * 字の描いた物。外接矩形は、字の枠を字の大きさの 2 倍ずつ広げた大まかなもの (字の輪郭は、要るときに作る)。
   * k は不透明度に掛けるもの
   */
  private glyphItem(g: GlyphArea, x: number, y: number, k: number): FlatItem | undefined {
    const f = this.fl!;
    const { M, clips } = f;
    const fonts = f.doc.fonts;
    const fs = g.fontSize;
    const ext = Math.max(g.width, g.height) / Math.max(0.05, Math.abs(g.scaleX || 1)) + 2 * fs;
    // 字の座標 (基線の上の原点。SvgShapePainter.drawGlyph の行列) の大まかな範囲を、ページの座標へ写す
    const phi = (-g.rotation * Math.PI) / 180;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const a = g.scaleX * cos;
    const b = g.scaleX * sin;
    const c = (g.italic ? g.scaleX * cos * ITALIC_SLANT : 0) - sin;
    const d = (g.italic ? g.scaleX * sin * ITALIC_SLANT : 0) + cos;
    let box: Box | undefined = transformBox(mul(M, [a, -b, -c, d, x + g.baselineX, y + g.baselineY]), { x0: -ext, y0: -ext, x1: ext, y1: ext });
    for (const cl of clips) box = box && clipBox(box, cl);
    if (!box) return undefined;
    let shapes: SvgShape[] | undefined;
    const make = () => {
      if (!shapes) {
        const p = new SvgShapePainter(M, fonts, undefined, undefined, clips);
        p.drawGlyph(g, x, y);
        shapes = scaleOpacity(p.shapes, k);
      }
      return shapes;
    };
    const scale = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2]));
    return { box, exact: () => shapesBox(make()), shapes: make, text: fs * scale, glyph: true };
  }

  /**
   * 平らにする出力で、1 色の物 (塗り・線・字) を描く前に呼ぶ。描いた物を覚え、透明なら平らにして描く。
   * make(css, k) は、色 css・不透明度 k (呼び手の不透明度の代わり) の描いた物を作る。emit(css) は、不透明な色 css で描く。
   * true を返したら、呼び手は描かない (平らにして描いた・画素にした・グループの中を覚えている)
   */
  private flatPaint(make: (css: string, k: number) => FlatItem | undefined, css: string, opacity: number, emit: (css: string) => void): boolean {
    const f = this.fl;
    if (!f || f.direct) return false;
    if (/^[\t\n\f\r ]*(transparent|none)[\t\n\f\r ]*$/i.test(css)) return false;
    const own = opacity * alphaOf(css);
    if (f.recording) {
      const it = make(css, opacity);
      if (it) f.recording.push({ item: it, css, alpha: own });
      return true;
    }
    const a = own * f.alphaMul;
    if (a >= 1) {
      const it = make(css, opacity);
      if (it) f.page.items.push(it);
      return false;
    }
    if (a <= 0) return true;
    const it = make(css, opacity * f.alphaMul);
    if (!it) return true;
    const box = exactBox(it);
    if (!box) return true;
    // 1. 下が 1 色の塗りかページの白なら、合成した不透明な色で描く
    const bd = f.page.backdrop(box, f.end, it.shapes);
    const out = bd && blendNormal(flatColorOf(css, f.doc.toCmyk), a, bd);
    if (out) {
      const c = flatCss(out);
      f.direct++;
      try {
        emit(c);
      } finally {
        f.direct--;
      }
      const done = make(c, 1);
      if (done) f.page.items.push(done);
      return true;
    }
    // 2. 画素にする
    this.flatRaster(it);
    return true;
  }

  /**
   * 透明な物 it と、その下の物を、CMYK の画像にして置く (pdfFlatten.ts の rasterCmyk)。すぐには描かずに、画像にする範囲として
   * ためておき (FlatState.pending)、続けて画像にする物が隣にあれば、範囲をまとめる (グラデーションや写真の上の半透明の字を、
   * 字ごとの小さな画像にせず、行ごとの 1 つの画像にする)。ためた範囲は、ほかの物を描く前・描く状態を変える前に描く (flushText)。
   * it は、すぐに描いた物の並びに足す (続く物の下の色を探すとき、画像にするときの、下の物になる)
   */
  private flatRaster(it: FlatItem) {
    const f = this.fl!;
    this.flushRun();
    const page: Box = { x0: 0, y0: 0, x1: f.page.width, y1: f.page.height };
    const region = intersect(exactBox(it) ?? it.box, page);
    if (!region) return;
    if (it.opaqueOnly) return this.flatFail(it.opaqueOnly);
    // まとめるのは字だけ (画像・SVG・グループは、それぞれの範囲で描く)
    const p = f.pending;
    if (p && p.glyph && it.glyph && mergeable(p.box, region)) p.box = union(p.box, region)!;
    else {
      this.flushPendingRaster();
      f.pending = { box: region, glyph: !!it.glyph };
    }
    f.page.items.push(it);
  }

  /** 平らにできなかった透明を覚える (描き終えた後に、誤りとして投げる) */
  private flatFail(why: string) {
    const f = this.fl!;
    f.doc.failures.push(msg(`${f.pageNo} ページ目: ${why}`, `page ${f.pageNo}: ${why}`));
  }

  /** ためた画像にする範囲 (FlatState.pending) を、その範囲に掛かる物 (ためた透明な物も) を描いた CMYK の画像にして置く */
  private flushPendingRaster() {
    const f = this.fl;
    const region = f?.pending?.box;
    if (!f || !region) return;
    f.pending = undefined;
    const under0 = f.page.under(region);
    if (typeof under0 === 'string') return this.flatFail(under0);
    const ppi = flattenPpi(under0, region);
    if (!(ppi >= 1)) return this.flatFail(msg('透明な物の範囲が広すぎて、画像にできません', 'a transparent object covers too large an area to rasterize'));
    // 画素の格子に合わせて少し広がる範囲で、掛かる物を選び直す
    const s = ppi / 72;
    const box: Box = { x0: region.x0, y0: region.y0, x1: region.x0 + Math.ceil((region.x1 - region.x0) * s - 1e-6) / s, y1: region.y0 + Math.ceil((region.y1 - region.y0) * s - 1e-6) / s };
    const under = f.page.under(box);
    if (typeof under === 'string') return this.flatFail(under);
    const toCmyk = f.doc.toCmyk;
    let r: ReturnType<typeof rasterCmyk>;
    const shapes = under.flatMap((u) => u.shapes());
    // 範囲に掛かる特色: 画像に特色の版を足し、DeviceN の画像にする (ISO 32000-2 §8.6.6.5。PDF/X-1a・X-3 は、代わりの色空間が DeviceCMYK の
    // DeviceN を使える)。特色を代わりの CMYK にして画像にすると、その所だけ特色の版から抜ける
    const spots: SpotColor[] = [];
    const spotAt = new Map<string, number>();
    if (!this.spots.rgbOnly) {
      for (const css of shapeColors(shapes)) {
        let c: FlatColor;
        try {
          c = flatColorOf(css, toCmyk);
        } catch {
          continue;
        }
        if ('spot' in c && !spotAt.has(c.spot.name) && spots.length < MAX_RASTER_SPOTS) {
          spotAt.set(c.spot.name, spots.length);
          spots.push(c.spot);
        }
      }
    }
    try {
      r = rasterCmyk(
        shapes,
        box,
        ppi,
        (css) => {
          const c = flatColorOf(css, toCmyk);
          const out = [0, 0, 0, 0, ...spots.map(() => 0)];
          if ('spot' in c) {
            const k = spotAt.get(c.spot.name);
            if (k !== undefined) {
              out[4 + k] = c.tint;
              return out;
            }
            f.doc.rasterSpots.add(c.spot.name);
          }
          processCmyk(c).forEach((v, k) => (out[k] = v));
          return out;
        },
        (red, green, blue) => (red === green && green === blue ? [0, 0, 0, 1 - red] : (toCmyk(red, green, blue).map((v) => Math.min(1, Math.max(0, v))) as [number, number, number, number])),
        4 + spots.length,
      );
    } catch (e) {
      return this.flatFail(msg(`透明な物を画像にできません (${errorText(e)})`, `cannot rasterize a transparent object (${errorText(e)})`));
    }
    const ctx = this.ctx.context;
    const ref = ctx.register(ctx.flateStream(r.data, { Type: 'XObject', Subtype: 'Image', Width: r.width, Height: r.height, BitsPerComponent: 8, ColorSpace: spots.length ? deviceNSpace(ctx, spots) : 'DeviceCMYK' }));
    if (spots.length) for (const sp of spots) f.doc.deviceNSpots.add(sp.name);
    const name = this.page.node.newXObject('KmF', ref);
    // 画像はページの座標で置く (いまの変換を戻してから。ためている間に変換・切り抜きは変わらない: 変える前に描くので)
    const inv = invert(this.ctm) ?? [1, 0, 0, 1, 0, 0];
    const bw = r.box.x1 - r.box.x0;
    const bh = r.box.y1 - r.box.y0;
    this.page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...inv), concatTransformationMatrix(bw, 0, 0, bh, r.box.x0, this.H - r.box.y1), PDFOperator.of(Ops.DrawObject, [name]), popGraphicsState());
    f.doc.rasters.push({ page: f.pageNo, text: under.some((u) => u.text !== undefined), ppi });
  }

  /**
   * 平らにする出力の透明のグループ (CSS の opacity): 中身を描かずに覚え (recording)、中の物が 1 色の物だけで、透明な子が前の子と重ならず、
   * どの子の下も 1 色の塗りなら、中身をもう 1 度、子ごとに不透明度を掛けて平らにして描く。そうでなければ、グループの全体を画素にする。
   * true を返したら、呼び手は描かない
   */
  private flatGroup(opacity: number, draw: () => void): boolean {
    const f = this.fl;
    if (!f || f.direct) return false;
    const groupItem = (rec: FlatRec[], k: number): FlatItem | undefined => {
      let box: Box | undefined;
      for (const r of rec) box = union(box, r.item.box);
      if (!box) return undefined;
      const texts = rec.map((r) => r.item.text).filter((t): t is number => t !== undefined);
      const ppis = rec.map((r) => r.item.ppi ?? 0);
      const opaqueOnly = rec.find((r) => r.item.opaqueOnly)?.item.opaqueOnly;
      let shapes: SvgShape[] | undefined;
      return {
        box,
        exact: () => {
          let b: Box | undefined;
          for (const r of rec) b = union(b, exactBox(r.item));
          return b;
        },
        shapes: () => (shapes ??= [{ segs: [], evenOdd: false, strokeWidth: 0, lineCap: 0, lineJoin: 0, fillOpacity: k, strokeOpacity: k, group: { shapes: rec.flatMap((r) => r.item.shapes()) } }]),
        ...(texts.length ? { text: Math.min(...texts) } : {}),
        ...(Math.max(0, ...ppis) > 0 ? { ppi: Math.max(...ppis) } : {}),
        ...(opaqueOnly ? { opaqueOnly } : {}),
      };
    };
    if (f.recording) {
      // 入れ子のグループ: 中身を覚えて、1 つの物 (1 色の物ではない) にする
      const outer = f.recording;
      f.recording = [];
      let inner: FlatRec[];
      try {
        draw();
      } finally {
        inner = f.recording;
        f.recording = outer;
      }
      const it = groupItem(inner, opacity);
      if (it) outer.push({ item: it, alpha: opacity });
      return true;
    }
    this.flushText();
    f.recording = [];
    let rec: FlatRec[];
    try {
      draw();
    } finally {
      rec = f.recording;
      f.recording = undefined;
    }
    const k = opacity * f.alphaMul;
    const g = groupItem(rec, k);
    if (!g) return true;
    const toCmyk = f.doc.toCmyk;
    const vector = rec.every((r, i) => {
      if (r.css === undefined) return false;
      const b = exactBox(r.item);
      if (!b) return true;
      if (r.alpha < 1 && rec.slice(0, i).some((q) => meets(q.item.box, b) && !!exactBox(q.item) && meets(exactBox(q.item)!, b) && shapesOverlap(q.item.shapes(), r.item.shapes()))) return false;
      const bd = f.page.backdrop(b, f.end, r.item.shapes);
      return !!bd && !!blendNormal(flatColorOf(r.css, toCmyk), r.alpha * k, bd);
    });
    if (vector) {
      const saved = { alphaMul: f.alphaMul, end: f.end };
      f.alphaMul = k;
      f.end = f.page.items.length;
      f.noMarks++;
      try {
        draw();
        this.flushText();
      } finally {
        f.alphaMul = saved.alphaMul;
        f.end = saved.end;
        f.noMarks--;
      }
      return true;
    }
    this.flatRaster(g);
    return true;
  }

  /** SVG を置く位置: viewBox の原点の位置と拡大率 (preserveAspectRatio。drawVector と同じ) */
  private placeVector(v: SvgDoc, a: ImageArea, x: number, y: number): { x: number; y: number; sx: number; sy: number } {
    const [, , vw, vh] = v.viewBox;
    let sx = a.width / vw;
    let sy = a.height / vh;
    const align = a.stretch ? 'none' : (v.aspect?.align ?? 'xMidYMid');
    if (align !== 'none' && Math.abs(sx - sy) > 1e-9) {
      const s = v.aspect?.slice ? Math.max(sx, sy) : Math.min(sx, sy);
      const fx = /xMid/.test(align) ? 0.5 : /xMax/.test(align) ? 1 : 0;
      const fy = /YMid/.test(align) ? 0.5 : /YMax/.test(align) ? 1 : 0;
      x += (a.width - vw * s) * fx;
      y += (a.height - vh * s) * fy;
      sx = sy = s;
    }
    return { x, y, sx, sy };
  }

  /** 平らにする出力で、画像を描く前に呼ぶ。true を返したら、呼び手は描かない */
  private flatImage(a: ImageArea, x: number, y: number): boolean {
    const f = this.fl;
    if (!f || f.direct) return false;
    const vec = (a.language && this.vectorOf(`${a.src}\0${a.language}`)) || this.vectorOf(a.src);
    if (vec) return this.flatVector(vec, a, x, y);
    const alphaImg = f.doc.alphaImages.get(a.src);
    const data = alphaImg ?? f.doc.imageData.get(a.src);
    if (!data) return false;
    const shape: SvgShape = { segs: [], evenOdd: false, strokeWidth: 0, lineCap: 0, lineJoin: 0, fillOpacity: f.alphaMul, strokeOpacity: 1, ...(f.clips.length ? { clips: f.clips } : {}), image: { kind: data.kind, bytes: data.bytes, matrix: mul(f.M, [a.width, 0, 0, -a.height, x, y + a.height]) as [number, number, number, number, number, number] } };
    const box = shapeBox(shape);
    if (!box) return true;
    const scale = Math.sqrt(Math.abs(f.M[0] * f.M[3] - f.M[1] * f.M[2])) || 1;
    const item: FlatItem = { box, shapes: () => [shape], ppi: data.width / Math.max(1e-6, (a.width * scale) / 72) };
    if (f.recording) {
      f.recording.push({ item, alpha: 1 });
      return true;
    }
    if (!alphaImg && f.alphaMul >= 1) {
      f.page.items.push(item);
      return false;
    }
    this.flatRaster(item);
    return true;
  }

  /**
   * 平らにする出力の SVG: 透明が無ければそのまま描く。透明な図形が、どれも 1 色の塗り・線で、下が 1 色の塗りなら、色を平らにして描く。
   * そうでなければ、SVG の全体を画素にする。true を返したら、呼び手は描かない
   */
  private flatVector(v: SvgDoc, a: ImageArea, x: number, y: number): boolean {
    const f = this.fl!;
    const pl = this.placeVector(v, a, x, y);
    const [vx, vy] = v.viewBox;
    const t = mul(f.M, [pl.sx, 0, 0, pl.sy, pl.x - pl.sx * vx, pl.y - pl.sy * vy]);
    const rect = (x0: number, y0: number, w: number, h: number): SvgClip => ({ segs: transformSegs([{ op: 'M', x: x0, y: y0 }, { op: 'L', x: x0 + w, y: y0 }, { op: 'L', x: x0 + w, y: y0 + h }, { op: 'L', x: x0, y: y0 + h }, { op: 'Z' }], f.M), evenOdd: false });
    const clips = v.noClip ? f.clips : [...f.clips, rect(x, y, a.width, a.height)];
    const shapes0 = openPlainGroups(v.shapes);
    const opened = shapes0.length !== v.shapes.length || shapes0.some((sh, i) => sh !== v.shapes[i]);
    const memo = new Map<SvgClip, SvgClip>();
    const pageShapes = shapes0.map((sh) => {
      const s = transformShape(sh, t, f.alphaMul, memo);
      return clips.length ? { ...s, clips: [...clips, ...(s.clips ?? [])] } : s;
    });
    const box = shapesBox(pageShapes);
    if (!box) return true;
    const scale = Math.sqrt(Math.abs(t[0] * t[3] - t[1] * t[2])) || 1;
    const texts: number[] = [];
    eachSvgShape(pageShapes, (sh) => {
      if (sh.text) texts.push(sh.text.size * Math.sqrt(Math.abs(sh.text.matrix[0] * sh.text.matrix[3] - sh.text.matrix[1] * sh.text.matrix[2])));
    });
    const item: FlatItem = { box, shapes: () => pageShapes, ...(texts.length ? { text: Math.min(...texts) } : {}) };
    if (f.recording) {
      f.recording.push({ item, alpha: 1 });
      return true;
    }
    const alphaImg = (img: object) => f.doc.alphaShapeImages.has(img);
    const drawDoc = (shapes: SvgShape[]) => {
      f.direct++;
      try {
        this.drawVector({ ...v, shapes }, a, x, y);
      } finally {
        f.direct--;
      }
    };
    const itemOf = (sh: SvgShape): FlatItem | undefined => {
      const b = shapeBox(sh);
      if (!b) return undefined;
      const solid = solidOf([sh], f.doc.toCmyk);
      return { box: b, shapes: () => [sh], ...(solid ? { solid } : {}), ...(sh.text ? { text: sh.text.size * scale } : {}) };
    };
    if (f.alphaMul >= 1 && !shapes0.some((sh) => shapeUsesAlpha(sh, alphaImg))) {
      // 透明が無い: そのまま描く (開いたグループがあれば、開いたもので)
      f.page.items.push(...pageShapes.map(itemOf).filter((it): it is FlatItem => !!it));
      if (!opened) return false;
      drawDoc(shapes0);
      return true;
    }
    // 図形ごとに、1 色の塗り・線の透明を平らにする。下の色は、ページに描いた物と、この SVG の前の図形から探す
    const view = new FlatPage(f.page.width, f.page.height);
    view.items = f.page.items.slice(0, f.end ?? f.page.items.length);
    const out: SvgShape[] = [];
    const added: FlatItem[] = [];
    const toCmyk = f.doc.toCmyk;
    for (let i = 0; i < shapes0.length; i++) {
      const sh = shapes0[i];
      const pg = pageShapes[i];
      let flat: SvgShape | undefined = sh;
      let flatPg: SvgShape = pg;
      if (f.alphaMul < 1 || shapeUsesAlpha(sh, alphaImg)) {
        flat = undefined;
        const fill = pg.fill !== undefined;
        const stroke = pg.stroke !== undefined && pg.strokeWidth > 0;
        const simple = !pg.masks?.length && !pg.blend && !pg.group && !pg.image && !pg.fillPaint && !pg.fillPattern && !pg.strokePaint && (fill || stroke);
        // 線が半透明で塗りもあると、線の内側の半分の下は塗り、外側の半分の下は外の物なので、1 色にならない
        const b = shapeBox(pg);
        const bd = simple && b && !(fill && stroke && pg.strokeOpacity < 1) ? view.backdrop(b, undefined, () => [pg]) : undefined;
        if (bd) {
          const fc = fill ? (pg.fillOpacity < 1 ? blendNormal(flatColorOf(pg.fill!, toCmyk), pg.fillOpacity, bd) : flatColorOf(pg.fill!, toCmyk)) : undefined;
          const sc = stroke ? (pg.strokeOpacity < 1 ? blendNormal(flatColorOf(pg.stroke!, toCmyk), pg.strokeOpacity, bd) : flatColorOf(pg.stroke!, toCmyk)) : undefined;
          if ((!fill || fc) && (!stroke || sc)) {
            const colors = { ...(fc ? { fill: flatCss(fc) } : {}), ...(sc ? { stroke: flatCss(sc) } : {}), fillOpacity: 1, strokeOpacity: 1 };
            flat = { ...sh, ...colors };
            flatPg = { ...pg, ...colors };
          }
        }
      }
      if (!flat) {
        // 3. 平らにできない図形がある: SVG の全体を画素にする
        this.flatRaster(item);
        return true;
      }
      out.push(flat);
      const it = itemOf(flatPg);
      if (it) {
        view.items.push(it);
        added.push(it);
      }
    }
    drawDoc(out);
    f.page.items.push(...added);
    return true;
  }
}

/** PDF の文字列 (UTF-16BE。先頭に BOM) の 16 進の表記 */
function utf16Hex(text: string): string {
  let out = 'FEFF';
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return out;
}

/**
 * 2 つ以上の字形の並び ids が、字の並び text と字形ごとに対応するなら undefined (字形ごとの ToUnicode で元の字に戻せる)。
 * 対応しなければ (書体が合成・分解・並べ替えをした)、字形ごとの ToUnicode の字 (書体の cmap でその字形になる字。無ければ空) の並びを返す。
 * 対応するとみるのは、字と字形の数が同じとき (字形 i は字 i を置き換えたもの)。reorders (字形を並べ替えることのある用字) なら、いつも対応しないとみる
 */
function reorderedGlyphChars(font: PdfFont, ids: number[], text: string, reorders: boolean): string[] | undefined {
  const fk = font.fk;
  const chars = [...text];
  if (!reorders && ids.length === chars.length) return undefined;
  let nominal: number[];
  try {
    nominal = chars.map((c) => fk.glyphForCodePoint(c.codePointAt(0)!).id);
  } catch {
    return undefined;
  }
  const used = new Set<number>();
  return ids.map((id) => {
    const k = nominal.findIndex((n, j) => n === id && !used.has(j));
    if (k < 0) return '';
    used.add(k);
    return chars[k];
  });
}

/**
 * 右から左の文字 (アラビア文字・ヘブライ文字など) の字形の並び ids (描く順 = 左から右) の、字形ごとの ToUnicode の字。
 * 書体は字の位置で字形を替え (語頭・語中・語尾形)、1 字を 2 つの字形に分ける (胴と点) ので、書体の cmap からは字を引けない。
 * 埋め込む書体で text を組み直し、fontkit が置き換えの後の字形を作るときに付ける字 (font.getGlyph(番号, 符号位置)。合字は成分の字すべて、
 * 1 字を分けた字形は最初の字形だけ) を写し取る (fontkit は字形のオブジェクトを番号ごとに使い回すので、後から字形に聞いても分からない)。
 * 描かない字 (ZWNJ など。fontkit は空白の字形に替える) だけの字形は、空にする (空白の字形の字が ZWNJ になってしまう)。
 * 字形の番号の並びが ids と合わなければ (組むときの機能の違いなど)、reorderedGlyphChars の決め方 (書体の cmap でその字形になる字) にする。
 * ここで決めるのは字形ごとの ToUnicode だけ (ActualText を読まない取り出し方のため。同じ字形を別の字に使う書体では、最初に使った字になる)
 */
function rtlGlyphChars(font: PdfFont, ids: number[], text: string, features?: string[]): string[] {
  const fk = font.fk;
  const calls: Array<{ id: number; cps: number[] }> = [];
  const orig = fk.getGlyph;
  const hadOwn = Object.prototype.hasOwnProperty.call(fk, 'getGlyph');
  fk.getGlyph = function (this: unknown, id: number, cps?: number[]) {
    calls.push({ id, cps: cps ? [...cps] : [] });
    return orig.call(this, id, cps);
  };
  let run: { glyphs: Array<{ id: number }>; direction?: string } | undefined;
  try {
    run = fk.layout(text, { kern: false, liga: false, clig: false, ...featureMap((features ?? [])) });
  } catch {
    run = undefined;
  } finally {
    if (hadOwn) fk.getGlyph = orig;
    else delete (fk as { getGlyph?: unknown }).getGlyph;
  }
  const n = ids.length;
  if (run && run.direction === 'rtl' && run.glyphs.length === n && run.glyphs.every((x, k) => x.id === ids[k])) {
    // 置き換えの後の字形を作る n 回の呼び出し (字の順。描く順はその逆) を、後ろから探す (その後ろに、空白の字形を引く呼び出しなどが続く)。
    // 描かない字の字形は、fontkit が後で空白の字形に替えるので、番号が違ってよい
    const ignorable = (c: { cps: number[] }) => c.cps.length > 0 && c.cps.every((cp) => IGNORABLE_ONLY.test(String.fromCodePoint(cp)));
    for (let end = calls.length; end >= n; end--) {
      const win = calls.slice(end - n, end).reverse();
      if (win.every((c, k) => c.id === ids[k] || ignorable(c))) return win.map((c) => (ignorable(c) ? '' : String.fromCodePoint(...c.cps)));
    }
  }
  return reorderedGlyphChars(font, ids, text, true) ?? ids.map(() => '');
}

/** 色を設定する命令。spots: 特色 (Separation) を登録するページ (無ければ特色は代わりの CMYK で描く) */
function colorOps(css: string, fill: boolean, spots?: SpotPage): PDFOperator[] {
  // 特色: Separation 色空間を選び、濃度を与える
  const pc = parseColor(css);
  if (pc.mode === 'cmyk' && pc.spot) {
    const cs = spotColorSpace(pc.spot, spots);
    if (cs) return [PDFOperator.of(fill ? Ops.NonStrokingColorspace : Ops.StrokingColorspace, [cs]), PDFOperator.of(fill ? Ops.NonStrokingColorN : Ops.StrokingColorN, [PDFNumber.of(pc.spot.tint)])];
  }
  // ICC プロファイルの色: ICCBased の色空間で成分を書き、色の移し方 (rendering-intent) があれば ri で書く (ISO 32000-1 §8.6.5.8)。
  // RGB を CMYK にして書く出力 (PDF/X)・RGB だけで書く出力 (PDF/A) は、機器によらない色を使わず、代わりの sRGB から作った色で書く
  if (pc.mode === 'rgb' && pc.icc && !spots?.cmyk && !spots?.rgbOnly) {
    const cs = iccColorSpace(pc.icc, spots);
    if (cs) {
      const ri = PDF_INTENTS[pc.icc.intent];
      return [...(ri ? [PDFOperator.of(Ops.SetRenderingIntent, [PDFName.of(ri)])] : []), PDFOperator.of(fill ? Ops.NonStrokingColorspace : Ops.StrokingColorspace, [cs]), PDFOperator.of(fill ? Ops.NonStrokingColorN : Ops.StrokingColorN, pc.icc.comps.map((v) => PDFNumber.of(v)))];
    }
  }
  const c = toPdfColor(css, spots?.cmyk, spots?.rgbOnly);
  return [fill ? setFillingColor(c) : setStrokingColor(c)];
}

/**
 * 輪郭 (M・L・C・Z) を経路の命令 (m・l・c・h) にする。flipH を渡すと y を flipH − y にする (Sheet 座標 → PDF 座標)。
 * SVG の座標・模様の座標 (y 下向きのまま cm で写す) では渡さない
 */
/**
 * 配列 to の末尾に from の要素を足す。to.push(...from) は、要素を 1 つずつ引数として積むので、長いパス (数十万の点) では
 * 「Maximum call stack size exceeded」になり、図形 1 つのせいで文書の全体が PDF にならない
 */
function pushAll<T>(to: T[], from: readonly T[]) {
  for (let i = 0; i < from.length; i++) to.push(from[i]);
}

/** 切り抜きの形を作って W n (偶奇なら W* n) にする命令を、out に足す */
function pushClips(out: PDFOperator[], clips: readonly SvgClip[] | undefined) {
  for (const c of clips ?? []) (pushAll(out, segOps(c.segs)), out.push(PDFOperator.of(c.evenOdd ? Ops.ClipEvenOdd : Ops.ClipNonZero), PDFOperator.of(Ops.EndPath)));
}

function segOps(segs: readonly Seg[], flipH?: number): PDFOperator[] {
  const N = (v: number) => PDFNumber.of(v);
  const Y = flipH === undefined ? (y: number) => y : (y: number) => flipH - y;
  return segs.map((g) =>
    g.op === 'M'
      ? PDFOperator.of(Ops.MoveTo, [N(g.x), N(Y(g.y))])
      : g.op === 'L'
        ? PDFOperator.of(Ops.LineTo, [N(g.x), N(Y(g.y))])
        : g.op === 'C'
          ? PDFOperator.of(Ops.AppendBezierCurve, [N(g.x1), N(Y(g.y1)), N(g.x2), N(Y(g.y2)), N(g.x), N(Y(g.y))])
          : PDFOperator.of(Ops.ClosePath),
  );
}

/** 描いた SVG の Form XObject (PdfPainter.drawVector)。alpha・spots: 中で透明・特色を使ったか (使い回したページでも使ったことにする) */
interface SvgForm {
  ref: PDFRef;
  alpha: boolean;
  spots: string[];
}
/** SVG ごとに覚えるもの: 置く大きさごとの Form XObject、拡大しない線があるか、リンクの図形の点 */
interface SvgMemo {
  forms: Map<string, SvgForm>;
  nonScaling: boolean;
  links?: Array<[string, number[][]]>;
}
/** 文書の SVG ごとの SvgMemo (SVG の図形にしたもの → 覚えたもの) */
export type SvgForms = WeakMap<SvgDoc, SvgMemo>;
function svgMemo(all: SvgForms, v: SvgDoc): SvgMemo {
  let m = all.get(v);
  if (!m) {
    // 拡大しない線・大きさは、置く所の拡大率で描く (根の図形の並びも、グループ・マスクの中も。shapeOps に倍率を渡す)。
    // そういう図形がどこかにある SVG だけ、Form の使い回しの鍵に拡大率を入れる
    m = { forms: new Map(), nonScaling: hasNonScaling(v.shapes) };
    all.set(v, m);
  }
  return m;
}
/** 図形の並び (グループ・マスクの中も) に、拡大しない線・大きさ (vector-effect) の図形があるか */
function hasNonScaling(shapes: readonly SvgShape[], seen = new Set<object>()): boolean {
  for (const sh of shapes) {
    if (sh.nonScalingStroke || sh.nonScalingAnchor) return true;
    if (sh.group && !seen.has(sh.group)) {
      seen.add(sh.group);
      if (hasNonScaling(sh.group.shapes, seen)) return true;
    }
    for (const mk of sh.masks ?? []) {
      if (seen.has(mk)) continue;
      seen.add(mk);
      if (hasNonScaling(mk.shapes, seen)) return true;
    }
  }
  return false;
}

/** SVG の a のリンクの図形ごとの、リンクの先と外接矩形を求める点 (SVG の座標) */
function svgLinkPoints(shapes: SvgShape[]): Array<[string, number[][]]> {
  const out: Array<[string, number[][]]> = [];
  for (const sh of flattenGroups(shapes)) {
    if (!sh.link) continue;
    const pts: number[][] = sh.image
      ? [[0, 0], [1, 0], [0, 1], [1, 1]].map(([px, py]) => apply(sh.image!.matrix, px, py))
      : shapeSegs(sh).flatMap((g) => (g.op === 'Z' ? [] : g.op === 'C' ? [[g.x1, g.y1], [g.x2, g.y2], [g.x, g.y]] : [[g.x, g.y]]));
    out.push([sh.link, pts]);
  }
  return out;
}

function rectClipOps(x: number, y: number, w: number, h: number): PDFOperator[] {
  return [
    PDFOperator.of(Ops.AppendRectangle, [PDFNumber.of(x), PDFNumber.of(y), PDFNumber.of(w), PDFNumber.of(h)]),
    PDFOperator.of(Ops.ClipNonZero),
    PDFOperator.of(Ops.EndPath),
  ];
}

/** 文書の情報 (Info 辞書: 題名・著者・主題・キーワード・作成したソフト) */
function setDocumentInfo(pdf: PDFDocument, tree: Pick<AreaTree, 'title' | 'info'>, opts: PdfRenderOptions, date: Date) {
  // 作った日時と変えた日時 (PDFDocument.create は、pdf-lib と同じく、いまの時刻を書く。PDF/X・PDF/A でも、markPdfStandard が同じ値を書く)
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  if (tree.title ?? opts.title) pdf.setTitle(tree.title ?? opts.title ?? '');
  if (tree.info?.author) pdf.setAuthor(tree.info.author);
  if (tree.info?.subject) pdf.setSubject(tree.info.subject);
  // 区切りだけ (",") のキーワードは、空の Keywords を書かない (pdf-lib が空の文字列を書くと、XMP の pdf:Keywords が無いので、PDF/A・X-4 の
  // Info と XMP の一致の検査に落ちる)
  const keywords = tree.info?.keywords?.split(/[,、][\t\n\f\r ]*/).filter(Boolean);
  if (keywords?.length) pdf.setKeywords(keywords);
  pdf.setProducer('Kumiori (組み織り) typesetting engine');
  pdf.setCreator('Kumiori');
}

/** PDF の画像を埋め込んだ Form XObject と、置き方 (箱と回転。pdfImageMatrix) */
interface PdfFormPlacement {
  ref: PDFRef;
  box: PdfRect;
  rotate: 0 | 90 | 180 | 270;
  /**
   * ページの範囲を 1 行に横に並べるとき (assets の pdfSource.row): 各ページの Form と、並べた全体の中の大きさ (CSS px)。
   * 全体の大きさは W × H (幅の和と高さの最大)。各ページは、間を空けずに左から並べ、下端をそろえる
   */
  row?: Array<{ ref: PDFRef; box: PdfRect; rotate: 0 | 90 | 180 | 270; width: number; height: number }>;
  W?: number;
  H?: number;
}

/** 木で使われている画像を集めるもの (embedImages の前に、領域を順にたどって visit に渡す): src ごとの、置かれる大きさ (最大) と言語 */
function imageScanner() {
  const sizes = new Map<string, number>();
  const heights = new Map<string, number>();
  /** 画像を置いた所の言語 (src ごと。SVG の systemLanguage を照らす) */
  const langs = new Map<string, Set<string>>();
  const use = (src: string, w: number, h: number) => {
    sizes.set(src, Math.max(sizes.get(src) ?? 0, w));
    heights.set(src, Math.max(heights.get(src) ?? 0, h));
  };
  const visit = (a: AreaNode) => {
    if (a.type === 'image') {
      if (!a.missing) use(a.src, a.width, a.height);
      if (!a.missing && a.language) {
        const set = langs.get(a.src) ?? new Set<string>();
        set.add(a.language);
        langs.set(a.src, set);
      }
      return;
    }
    // 背景画像も埋め込む
    const bgi = a.backgroundImage;
    if (bgi) use(bgi.src, bgi.width, bgi.height);
    // 後ろに重ねる背景の画像 (複数の背景) も
    for (const l of bgi?.under ?? []) use(l.src, l.width ?? 0, l.height ?? 0);
    // 罫線の画像 (border-image) も
    const bdi = a.borderImage;
    if (bdi?.src) use(bdi.src, bdi.width ?? 0, bdi.height ?? 0);
    // フォームのボタンのアイコンも (欄の大きさで)
    const ff = (a as { formField?: FormField }).formField;
    if (ff?.icon) use(ff.icon, a.width, a.height);
  };
  const reset = () => {
    sizes.clear();
    heights.clear();
    langs.clear();
  };
  return { visit, reset, sizes, heights, langs };
}
type ImageScan = ReturnType<typeof imageScanner>;

/**
 * PNG の埋め込み方 (imageEmbed.ts の embedPngChecked): 展開した画素は、PDF の圧縮の関数 (opts.deflate。無ければ Node の zlib・CompressionStream。
 * imageDeflate.ts) で圧縮する。16 ビットの PNG は、PDF 1.5 からの BitsPerComponent 16 (PDF Reference の PDF 1.5 版 §4.8.4) なので、
 * 版が 1.5 より前の規格 (PDF/X-1a は 1.3、PDF/X-3 は 1.4。pdfStandard.ts の header) では、展開して 8 ビットにする。
 * PDF/A-2・3 は PDF 1.7 が元 (ISO 19005-2 §6.1.2) で、画像の BitsPerComponent に 16 を許す (ISO 19005-2 §6.2.8) ので、そのまま入れる
 */
function pngEmbedOptions(opts: PdfRenderOptions, std: PdfStandard | undefined): PngEmbedOptions {
  return { deflate: imageDeflater(opts.deflate), bits16: !std || std.header >= '%PDF-1.5' };
}

/**
 * 木で使われている画像 (fo:external-graphic・背景画像) を埋め込む (imageScanner で集めたもの)。src ごとに、置かれる大きさ (最大) から必要な解像度を決める。
 * SVG は (XML パーサがあれば) ベクタのまま (vectors)、その中の data: の画像は svgImages に埋め込む。ラスタは images に
 */
async function embedImages(
  pdf: PDFDocument,
  scan: ImageScan,
  fonts: FontManager,
  opts: PdfRenderOptions,
  warn: (d: Diagnostic) => void = (d) => console.warn(d.message),
  /** ラスター画像を 1 つ埋め込むたびに呼ぶ (流して書くときに、埋め込んだ画像を書き出し先へ書いて除く。待たせるなら Promise) */
  afterEmbed?: () => void | Promise<void>,
): Promise<{
  images: Map<string, PdfImage>;
  vectors: Map<string, SvgDoc>;
  svgImages: Map<object, PdfImage>;
  placed: Map<string, { width: number; height: number }>;
  /** PDF の画像を埋め込んだ Form XObject (src ごと。null は埋め込めなかったもの) */
  pdfForms: Map<string, PdfFormPlacement | null>;
  /** 透明を平らにする出力のときだけ: 透明度つきの画像 (埋め込まない)・埋め込んだ画像のデータ・SVG の中の透明度つきの画像 */
  flat?: Pick<FlatDoc, 'alphaImages' | 'imageData' | 'alphaShapeImages'>;
}> {
  const { sizes, heights, langs } = scan;
  const images = new Map<string, PdfImage>();
  const pdfForms = new Map<string, PdfFormPlacement | null>();
  const pdfCache = pdfEmbedCache();
  const vectors = new Map<string, SvgDoc>();
  /** SVG の中の画像 (SvgShape.image) を埋め込んだもの (この文書のもの) */
  const svgImages = new Map<object, PdfImage>();
  const xml = opts.parseXml ?? (typeof DOMParser !== 'undefined' ? (t: string) => new DOMParser().parseFromString(t, 'image/svg+xml') as unknown as XmlNode : undefined);
  const dpi = opts.imageDpi ?? 300;
  /**
   * 画像を埋め込む。入稿用 (PDF/X) なら、色のある RGB の画像を CMYK にして埋め込む (透明度があれば警告)。
   * それ以外 (PDF/X でない・灰色・CMYK の JPEG・読めない画像) は、ふつうに埋め込む
   */
  let alphaWarned = false;
  /**
   * PDF/X の RGB → CMYK: CMYK の ICC プロファイルを渡されたら、その表 (BToA) で変換する。読めないプロファイルなら警告して、
   * ISO 32000-2 §10.4.2.4 の式 (rgbToCmyk) で変換する
   */
  const std = pdfStandardOf(opts.pdfx);
  /**
   * PDF の画像の、埋め込む前の検査 (design/pdf-as-image.md の 2.4 節)。PDF/X・PDF/A では、そのページだけを描いた PDF を、書き出した PDF と同じ検査に
   * かけ (pdfPageProblems)、合わなければ埋め込まずに仮の枠にする (文書の全体を誤りにしない)。PDF/UA-1 では、埋め込んでいない書体のあるページを断る
   * (ISO 14289-1 §7.21.4.1)。埋め込んだページの色を CMYK に直すことはしない (中身の流れの色を書き直すことになるため)
   */
  const pdfaStd = pdfAOf(opts.pdfa);
  const pdfGate: PdfPageGate | undefined =
    std?.verify || pdfaStd || opts.pdfua
      ? async (p) => {
          // 透明を平らにする出力 (PDF/X-1a・X-3) は、置いた物を重なりごとに画素にする。PDF の画像は画素にする描き手が無い (3 節) ので、重なりに入れられない。
          // 順を崩して描かないように、貼らずに仮の枠にする
          if (std?.transparency === 'flatten')
            return { which: 'pdfx', detail: msg(`${std.label} (透明をフラット化する出力) では、PDF の画像を貼れません。PDF/X-4 を使ってください`, `PDF images cannot be placed in ${std.label} (output that flattens transparency); use PDF/X-4`) };
          if (opts.pdfua && p.unembeddedFonts.length) return { which: 'pdfua', detail: msg(`埋め込まれていないフォントがあります (${p.unembeddedFonts.join('・')})`, `there are fonts that are not embedded (${p.unembeddedFonts.join(', ')})`) };
          const first = (problems: string[]) => problems.slice(0, 3).join(' / ') + (problems.length > 3 ? msg(` ほか ${problems.length - 3} 件`, ` and ${problems.length - 3} more`) : '');
          if (std?.verify) {
            const problems = rejoin(thisCall(), await pdfPageProblems(p, std.verify, { s: 'GTS_PDFX', space: 'CMYK' }));
            if (problems.length) return { which: 'pdfx', detail: first(problems) };
          }
          if (pdfaStd) {
            const problems = rejoin(thisCall(), await pdfPageProblems(p, (b) => verifyPdfA(b, pdfaStd.part), { s: 'GTS_PDFA1', space: std ? 'CMYK' : 'RGB' }));
            if (problems.length) return { which: 'pdfa', detail: first(problems) };
          }
          return undefined;
        }
      : undefined;
  const cmykOf = pdfxConverter(opts, std);
  const pngOpts = pngEmbedOptions(opts, std);
  // 透明を平らにする出力 (PDF/X-1a・X-3): 透明度つきの画像は埋め込まない (ソフトマスクは透明)。画像は、置くときに下の物と合わせて画素にする
  const flat = std?.transparency === 'flatten' ? { alphaImages: new Map<string, FlatImageData>(), imageData: new Map<string, FlatImageData>(), alphaShapeImages: new Set<object>() } : undefined;
  /** 画像を埋め込む。透明を平らにする出力で、透明度つきの画像なら、埋め込まずに大きさだけを返す (image が undefined) */
  const embedAny = async (bytes: Uint8Array, kind: 'png' | 'jpg'): Promise<{ image?: PdfImage; width: number; height: number }> => {
    if (opts.pdfx && cmykOf) {
      const r = rejoin(thisCall(), await embedCmykImage(pdf, bytes, kind, cmykOf, flat ? 'skip' : 'smask', pngOpts));
      if (r && !r.image) return { width: r.width, height: r.height };
      if (r) {
        if (r.hasAlpha && !alphaWarned && std?.transparency === 'warn') {
          alphaWarned = true;
          pdfxWarning(opts, diag('pdfx/transparency', msg(`${std.label} では透明 (画像の透明度) を使えません`, `${std.label} does not allow transparency (image transparency)`)));
        }
        return { image: r.image, width: r.image.width, height: r.image.height };
      }
    }
    const image = kind === 'png' ? rejoin(thisCall(), await embedPngChecked(pdf, bytes, pngOpts)) : embedJpeg(pdf, bytes);
    return { image, width: image.width, height: image.height };
  };
  /**
   * 埋め込んだ画像を、埋め込みに渡したバイト列 (と形式) ごとに覚えて使い回す。同じ画像を別の書き方で指す参照 (a.png と A.PNG・sub/a.png・
   * ./a.png#x・CSS の url(../a.png)、SVG の中からの参照など。画像の置き場は、ファイル名で引いて同じ中身を返す) は、1 つの XObject にする
   * (画像の XObject は、いくつのページ・所からでも Do で描ける: ISO 32000-2 §8.8・§8.9.5)。
   * 埋め込みの結果は、渡したバイト列と形式と、文書ごとの設定 (PDF/X の色の変換、透明を平らにする出力で透明度つきの画像を埋め込まないこと)
   * だけで決まるので、同じバイト列なら同じ結果になる (埋め込まなかった透明度つきの画像は、大きさだけの結果を使い回す)。
   * 縮めた画像 (imageMaxDpi)・ラスタライズした画像・filter を画素で計算した画像は、そのたびに作る新しいバイト列なので、ここでは当たらない
   * (参照ごとの大きさで結果が変わるものは、使い回さない)。弱い表で持つ (画像の置き場が中身を捨てたら、ここでは引き留めない)
   */
  const embeddedBytes = new WeakMap<Uint8Array, Partial<Record<'png' | 'jpg', Awaited<ReturnType<typeof embedAny>>>>>();
  const embedOnce = async (bytes: Uint8Array, kind: 'png' | 'jpg'): Promise<Awaited<ReturnType<typeof embedAny>>> => {
    const got = embeddedBytes.get(bytes) ?? {};
    let r = got[kind];
    if (!r) {
      r = rejoin(thisCall(), await embedAny(bytes, kind));
      got[kind] = r;
      embeddedBytes.set(bytes, got);
    }
    return r;
  };
  /**
   * ラスター画像 src を埋め込み (同じバイト列は使い回す: embedOnce)、透明を平らにする出力では、画素にするときのデータも覚える
   * (同じバイト列を 2 度目に引いた参照も、src ごとに覚える。描くときは src で引くので)
   */
  const embedRaster = async (src: string, bytes: Uint8Array, kind: 'png' | 'jpg') => {
    const r = rejoin(thisCall(), await embedOnce(bytes, kind));
    if (r.image) images.set(src, r.image);
    if (flat) (r.image ? flat.imageData : flat.alphaImages).set(src, { kind: kind === 'png' ? 'png' : 'jpeg', bytes, width: r.width, height: r.height });
  };
  /** SVG の中の画像 (data: の PNG・JPEG) を埋め込んでおく */
  const embedSvgImages = async (doc: SvgDoc) => {
    // グループの子・模様の中身・マスクの中身の画像も
    const all: SvgShape[] = [];
    eachSvgShape(doc.shapes, (sh) => all.push(sh));
    for (const sh of all) {
      if (!sh.image || svgImages.has(sh.image)) continue;
      try {
        // filter を画素で計算した画像は、圧縮した PNG にして埋め込む
        const bytes = sh.image.pixels ? rejoin(thisCall(), await encodePng(sh.image.pixels)) : sh.image.bytes;
        const r = rejoin(thisCall(), await embedOnce(bytes, sh.image.kind === 'png' ? 'png' : 'jpg'));
        if (r.image) svgImages.set(sh.image, r.image);
        else flat?.alphaShapeImages.add(sh.image);
      } catch {
        /* 埋め込めない画像は描かない */
      }
    }
  };
  // PDF だけを作るとき (releaseImageBytes) は、ラスター画像を埋め込むごとに、画像の置き場の元の中身を捨てる (全部を埋め込み終えるまで元を持つと、
  // 元と埋め込んだ写しの両方を同時に持つ)。ただし、SVG が中から参照する画像は、その SVG を埋め込むまで元が要るので残す (中身で見分ける:
  // 同じ中身を別の名前で登録したものも捨てるため)。foreignObject (中身の HTML が参照する画像は前もって分からない) や、外の SVG を指す use の
  // ある SVG があれば、元はすべて最後まで残す (renderPdfPages が、埋め込み終えてから捨てる)
  const keepBytes = new Set<Uint8Array>();
  let keepAll = !opts.releaseImageBytes;
  if (!keepAll)
    for (const src of sizes.keys()) {
      const a = opts.assets?.get(src);
      if (!a?.bytes || a.mime !== 'image/svg+xml') continue;
      const text = new TextDecoder().decode(a.bytes);
      if (/foreignObject/i.test(text) || /<(?:[\w-]+:)?use\b[^>]*[\t\n\r ]href[\t\n\r ]*=[\t\n\r ]*["'][^#"']/i.test(text) || /<(?:[\w-]+:)?use\b[^>]*xlink:href[\t\n\r ]*=[\t\n\r ]*["'][^#"']/i.test(text)) {
        keepAll = true;
        break;
      }
      for (const m of text.matchAll(/<(?:[\w-]+:)?image\b[^>]*>/gi)) {
        // 属性の文字参照は戻して引く (描く所と同じ名前。xmlAttr.ts)
        const href = hrefOfTag(m[0]);
        const r = href && !/^data:/i.test(href) ? opts.assets?.get(resolveRef(href, /^data:/i.test(src) ? undefined : src)) : undefined;
        if (r?.bytes) keepBytes.add(r.bytes);
      }
    }
  // 同じ中身を指す参照 (別の書き方で同じ画像を指すもの) の、まだ埋め込んでいない数 (中身ごと)。releaseImageBytes は同じ中身の登録を
  // まとめて捨てるので、最後の参照を埋め込むまで捨てない (先に捨てると、後の参照の中身が無く、黙って描かれない)
  const pending = new Map<Uint8Array, number>();
  if (!keepAll)
    for (const src of sizes.keys()) {
      const b = opts.assets?.get(src)?.bytes;
      if (b) pending.set(b, (pending.get(b) ?? 0) + 1);
    }
  /** SVG の画像の中の、描かなかった画像の警告 (svgImageError。同じものは 1 度) */
  const imageErrorsSeen = new Set<string>();
  const releaseEmbedded = (src: string) => {
    const b = opts.assets?.get(src)?.bytes;
    if (!keepAll && b && !keepBytes.has(b) && !pending.has(b)) opts.assets?.releaseImageBytes([src]);
  };
  for (const [src, wPt] of sizes) {
    const asset = opts.assets?.get(src);
    // 数え終えた中身は表から除く (表が中身を引き留めると、捨てても空かない)
    const left = asset?.bytes && pending.get(asset.bytes);
    if (left) {
      if (left > 1) pending.set(asset.bytes!, left - 1);
      else pending.delete(asset.bytes!);
    }
    // PDF の画像: ページを Form XObject として埋め込む (pdfImageEmbed.ts。design/pdf-as-image.md の 2 節)
    if (asset?.pdfSource) {
      const shown = src.slice(0, 200);
      const ps = asset.pdfSource;
      // ページの範囲 (ps.row) は、各ページを埋め込む。どれかが埋め込めなければ、全体を仮の枠にする (知らせはそのページのもの)。
      // 圧縮を解く大きさ (pdfImageStreamBytes) と時間 (pdfImageLoadMs) は、範囲の全体で分け合う (並べるページの数は、読むときに pdfImageRangePages で縛る)
      // 範囲は、まず全部のページを確かめ (分け合った予算で、出力には写さない)、全部が通ったときだけ、ページごとの予算で埋め込む
      // (途中のページで落ちたとき、先に埋め込んだページの Form と資源を PDF に残さない。分け合った予算の誤りを、ページの覚えに残さない)
      const pages = ps.row ?? [ps];
      const got: Array<{ ref: PDFRef; annots: number; unembeddedFonts: string[] }> = [];
      let r: Awaited<ReturnType<typeof embedPdfPage>> | undefined = ps.row ? rejoin(thisCall(), await checkPdfPages(pages.map((pg) => ({ bytes: ps.bytes, page: pg.page, box: pg.box })), pdfGate, pdfStreamBudget())) : undefined;
      if (!r)
        for (const pg of pages) {
          r = rejoin(thisCall(), await embedPdfPage(pdf, pdfCache, { bytes: ps.bytes, page: pg.page, box: pg.box }, pdfGate));
          if ('refused' in r || 'error' in r) break;
          got.push(r);
        }
      if (r && got.length === pages.length) {
        const annots = got.reduce((a, g) => a + g.annots, 0);
        r = { ref: got[0].ref, annots, unembeddedFonts: [...new Set(got.flatMap((g) => g.unembeddedFonts))] };
      }
      if (!r) continue;
      if ('refused' in r) {
        const { which, detail } = r.refused;
        const label = which === 'pdfx' ? std?.label : which === 'pdfa' ? pdfaStd?.label : 'PDF/UA-1';
        const m = msg(`PDF の画像 ${shown} は ${label} の要件に合わないので、埋め込まずにプレースホルダーで描画します: ${detail}`, `PDF image ${shown} does not meet the ${label} requirements, so it is not embedded and a placeholder frame is drawn: ${detail}`);
        if (which === 'pdfx') pdfxWarning(opts, diag('pdfx/embedded-pdf', m, { src: shown, detail }));
        else {
          const d = which === 'pdfa' ? diag('pdfa/embedded-pdf', m, { src: shown, detail }) : diag('pdfua/embedded-pdf', m, { src: shown, detail });
          const sink = which === 'pdfa' ? opts.pdfa?.warnings : opts.pdfua?.warnings;
          if (!opts.ignoreDiagnostics?.has(d.code)) {
            if (sink) {
              sink.push(d.message);
              opts.diagnostics?.push(d);
            } else warn(d);
          }
        }
        pdfForms.set(src, null);
        continue;
      }
      if ('error' in r) {
        const detail = r.error;
        warn(diag('image/pdf-invalid', msg(`PDF の画像 ${shown} を埋め込めません (${detail})。プレースホルダーで描画します`, `PDF image ${shown} cannot be embedded (${detail}); a placeholder frame is drawn`), { src: shown, detail }));
        pdfForms.set(src, null);
        continue;
      }
      const row = ps.row?.map((pg, k) => ({ ref: got[k].ref, box: pg.box, rotate: pg.rotate, width: pg.width, height: pg.height }));
      pdfForms.set(src, { ref: r.ref, box: ps.box, rotate: ps.rotate, ...(row ? { row, W: row.reduce((a, p) => a + p.width, 0), H: Math.max(...row.map((p) => p.height)) } : {}) });
      if (r.annots) {
        const detail = msg(`注釈 ${r.annots} 個`, `${r.annots} annotation(s)`);
        warn(diag('image/pdf-dropped', msg(`PDF の画像 ${shown} の注釈 (リンク・注記・フォームフィールドなど) ${r.annots} 個は持ち込みません`, `the ${r.annots} annotation(s) (links, notes, form fields and so on) of PDF image ${shown} are not carried over`), { src: shown, detail }));
      }
      for (const font of r.unembeddedFonts)
        warn(diag('image/pdf-font', msg(`PDF の画像 ${shown} のフォント ${font} は埋め込まれていません (ビューアーが代わりのフォントで描画します)`, `the font ${font} in PDF image ${shown} is not embedded (viewers draw it with a substitute font)`), { src: shown, font }));
      continue;
    }
    // SVG の image の外のファイル: SVG の場所を基準に、登録した画像を引く (文書の中の SVG (data: の URI) は、文書の場所が基準)
    const image = (href: string) => {
      const a = opts.assets?.get(resolveRef(href, /^data:/i.test(src) ? undefined : src));
      if (!a?.bytes) return undefined;
      if (a.mime === 'image/png' || a.mime === 'image/jpeg') return { kind: a.mime === 'image/png' ? ('png' as const) : ('jpeg' as const), bytes: a.bytes };
      // GIF・BMP・WebP は画素に戻して PNG にする (GIF は最初の絵)
      const px = a.mime === 'image/gif' ? decodeGif(a.bytes) : a.mime === 'image/bmp' ? decodeBmp(a.bytes) : a.mime === 'image/webp' ? decodeWebp(a.bytes) : undefined;
      return px ? { kind: 'png' as const, bytes: encodePngStored(px) } : undefined;
    };
    // use の外のファイル (file.svg#id): 同じく SVG の場所を基準に引いた、登録した SVG の中身
    const resource = (href: string) => {
      const a = opts.assets?.get(resolveRef(href, /^data:/i.test(src) ? undefined : src));
      return a?.bytes && a.mime === 'image/svg+xml' ? new TextDecoder().decode(a.bytes) : undefined;
    };
    const svgText = xml && asset?.bytes && asset.mime === 'image/svg+xml' ? new TextDecoder().decode(asset.bytes) : undefined;
    /**
     * SVG を図形にする。systemLanguage (SVG 2 §5.6.5) は、画像を置いた所の言語 (文書の lang・xml:lang・language) で照らす。
     * 言語の違う所に置いた SVG は、言語ごとに図形にする (vectors の鍵は src と言語)。言語の指定が無ければ、実行環境の言語で照らす
     */
    let why = '';
    const toVectors = async (approximateFilters: boolean): Promise<boolean> => {
      const parseAt = (lang?: string) =>
        parseSvg(svgText!, xml!, {
          onUnsupported: (w) => (why = w),
          outline: svgOutliner(fonts, !!opts.svgFontUniqueNames),
          image,
          resource,
          onImageError: (href: string, w: string) => svgImageError(warn, imageErrorsSeen, src, href, w),
          ...(foreign.length ? { foreignShapes: (i: number) => foreign[i] } : {}),
          ...(lang ? { languages: [svgLanguageTag(lang)] } : opts.svgLanguages?.length ? { languages: opts.svgLanguages.map(svgLanguageTag) } : {}),
          // 近似できない filter は画素で計算する。解像度は、置く大きさの dpi (SVG の 1 単位を、画像の大きさの 1 px とみなす)
          ...(approximateFilters ? { approximateFilters: true, rasterFilter, filterResolution: Math.max(1, Math.min(8, ((wPt / 72) * dpi) / Math.max(1, asset?.width ?? wPt))) } : {}),
          ...(opts.svgMarkerOverflowVisible ? { markerOverflowVisible: true } : {}),
          ...(opts.svgRootOverflowVisible ? { rootOverflowVisible: true } : {}),
        });
      const doc = parseAt();
      if (!doc) return false;
      rejoin(thisCall(), await embedSvgImages(doc));
      vectors.set(src, doc);
      if (/systemLanguage/.test(svgText!)) {
        // systemLanguage の照らし方の結果が同じ言語は、組んだものを使い回す (systemLanguageKey の説明)。鍵が無ければ、言語ごとに組む
        const baseKey = systemLanguageKey(svgText!, opts.svgLanguages?.length ? opts.svgLanguages.map(svgLanguageTag) : undefined);
        const byKey = new Map<string, SvgDoc | null>();
        if (baseKey !== undefined) byKey.set(baseKey, doc);
        for (const lang of langs.get(src) ?? []) {
          const key = baseKey === undefined ? undefined : systemLanguageKey(svgText!, [svgLanguageTag(lang)]);
          let d = key !== undefined ? byKey.get(key) : undefined;
          if (d === undefined) {
            d = parseAt(lang);
            if (d) rejoin(thisCall(), await embedSvgImages(d));
            if (key !== undefined) byKey.set(key, d);
          }
          if (d) vectors.set(`${src}\0${lang}`, d);
        }
      }
      return true;
    };
    // foreignObject の中身を、本文と同じ組版で組んでおく (文書の順の番号で引く。parseSvg は同期なので、先に組む)
    const foreign: Array<SvgShape[] | undefined> =
      svgText && xml && opts.typesetForeign
        ? rejoin(thisCall(), await typesetForeignObjects(
            svgText,
            xml,
            opts.typesetForeign,
            fonts,
            opts.assets,
            (b) => parseSvg(new TextDecoder().decode(b), xml, { outline: svgOutliner(fonts, !!opts.svgFontUniqueNames), approximateFilters: true, rasterFilter }),
            warn,
            { resource, ...(opts.svgLanguages?.length ? { languages: opts.svgLanguages.map(svgLanguageTag) } : {}) },
          ))
        : [];
    if (svgText) {
      rejoin(thisCall(), await registerSvgFonts(fonts, svgText));
      if (rejoin(thisCall(), await toVectors(false))) continue;
    }
    const data = rejoin(thisCall(), await opts.assets?.forPdf(src, (wPt / 72) * dpi));
    if (!data) {
      // ラスタライズできない (Node): filter を近似して図形にする (影・ぼかし)。近似しても図形にできなければ、警告して描画しない
      if (svgText && !rejoin(thisCall(), await toVectors(true))) svgUndrawable(warn, src, why, asset);
      continue;
    }
    try {
      // 置かれる大きさに対して解像度の高すぎる画像は、縮めて符号化し直す (imageMaxDpi を指定したときだけ。JPEG は JPEG に、ほかのラスター画像
      // (PNG に直したもの) は可逆の PNG に)
      const jpg = data.type === 'jpg' && opts.imageMaxDpi ? (shrinkJpeg(data.bytes, wPt, heights.get(src) ?? 0, opts.imageMaxDpi) ?? data.bytes) : data.bytes;
      const png = data.type === 'png' && opts.imageMaxDpi ? (rejoin(thisCall(), await shrinkPng(data.bytes, wPt, heights.get(src) ?? 0, opts.imageMaxDpi)) ?? data.bytes) : data.bytes;
      rejoin(thisCall(), await embedRaster(src, data.type === 'png' ? png : jpg, data.type === 'png' ? 'png' : 'jpg'));
    } catch {
      // 埋め込めない JPEG (CMYK 等) は PNG に変換して再試行
      const a = opts.assets?.get(src);
      const r = a && rejoin(thisCall(), await opts.assets?.rasterize(a, (wPt / 72) * dpi));
      if (r) rejoin(thisCall(), await embedRaster(src, r.bytes, 'png'));
    }
    if (images.has(src) || flat?.alphaImages.has(src)) releaseEmbedded(src);
    const wait = afterEmbed?.();
    if (wait) rejoin(thisCall(), await wait);
  }
  /** 画像ごとの、いちばん大きく置かれた大きさ (入稿の検査の解像度に使う) */
  const placed = new Map([...sizes].map(([src, w]) => [src, { width: w, height: heights.get(src) ?? 0 }]));
  return { images, vectors, svgImages, placed, pdfForms, ...(flat ? { flat } : {}) };
}

/**
 * 組む前の確かめ (assets.ts の svgDrawableInPdf) では図形にでき、PDF に描画するときに図形にできなかった SVG の画像の警告。
 * foreignObject の中身を組んだ図形は描画するときにだけ渡すので、それを写して線分の上限を超える SVG などがこうなる。その画像は描画しない
 */
/**
 * SVG の画像の中の image で、描かなかった画像 (指す SVG の画像を組めない・SVG の画像の数の上限。parseSvg の onImageError) の警告。
 * 同じ SVG の同じ参照は 1 度だけ (言語ごと・近似の組み直しで、何度も組むため)。外の SVG のほかの所は描く
 */
function svgImageError(warn: (d: Diagnostic) => void, seen: Set<string>, src: string, href: string, why: string) {
  const shown = src.length > 200 ? src.slice(0, 200) + '…' : src;
  const h = href.length > 200 ? href.slice(0, 200) + '…' : href;
  const key = `${shown}\u0000${h}`;
  if (seen.has(key)) return;
  seen.add(key);
  warn(diag('image/partial', msg(`画像 ${shown} の一部を描画できません: 中の画像 ${h} を描画しません (${why})`, `part of image ${shown} cannot be drawn: image ${h} in it is not drawn (${why})`), { src: shown, detail: `${h}: ${why}` }));
}

function svgUndrawable(warn: (d: Diagnostic) => void, src: string, why: string, asset: ImageAsset | undefined) {
  // 組む前の確かめで図形にできなかった画像は、組むときに警告して仮の枠で描いてある (layoutEngine.ts の image/unsupported)
  if (asset?.drawable === false) return;
  const shown = src.length > 200 ? src.slice(0, 200) + '…' : src;
  warn(diag('image/unsupported', msg(`SVG の画像 ${shown} は図形にできないため、描画しません (${why})`, `SVG image ${shown} cannot be converted to shapes, so it is not drawn (${why})`), { src: shown, detail: why }));
}

/**
 * 画像を「用意」してから、初めて使うページの直前で「埋め込む」もの (design/pdf-writer.md の 13)。組みながらページを描画するとき
 * (PdfPageSource.layout) は、組版の中では待てないので、組む前に画像の格納先の画像を全部用意し、ページを描画する直前に、そのページで初めて使う画像を
 * 同期で埋め込む (番号を取って PDF に入れるだけ)。組み終えてから描画するとき (typeset の後の toPdf など) も、同じ所で埋め込む
 * (番号の並びは、ページの順だけで決まるので、組みながら描画しても、しなくても、同じバイト列になる)。
 * 用意 (非同期) は、PDF のオブジェクトを作らない: ラスター画像 (PNG・JPEG) は、画像の流れの中身を作り (imageEmbed.ts の preparePng・prepareJpeg)、
 * SVG は、図形にして (embedImages の toVectors と同じ選択肢)、中の画像を用意し、@font-face と foreignObject を読む。
 * PDF の画像は、元の PDF を読んで検査し、写すものを確かめる (pdfImageEmbed.ts の preparePdfPlacement)。埋め込みで Form XObject に写す (commitPdfPlacement)。
 * 置く大きさ・置いた所の言語で中身が変わる画像 (imageMaxDpi で縮めるラスター画像・PNG に直してから入れる画像・filter を画素で計算する SVG・systemLanguage のある SVG)
 * は、文書の全部の置き方を見てから用意する (prepareLate。組みながら描画するときは、その画像を初めて使うページを断り、そこから後ろを組み終えてから)。
 * 組みながら描画するときに組む前に用意するのは、文書が参照する画像だけ (使わないファイルを用意しない)。どの画像も、初めて使うページの直前で埋め込む
 * (design/pdf-writer.md の 17)
 */
function lazyImages(pdf: PDFDocument, fonts: FontManager, opts: PdfRenderOptions, warn: (d: Diagnostic) => void) {
  const assets = opts.assets;
  const xml = opts.parseXml ?? (typeof DOMParser !== 'undefined' ? (t: string) => new DOMParser().parseFromString(t, 'image/svg+xml') as unknown as XmlNode : undefined);
  const pngOpts = pngEmbedOptions(opts, undefined);
  const images = new Map<string, PdfImage>();
  const vectors = new Map<string, SvgDoc>();
  const svgImages = new Map<object, PdfImage>();
  /** 用意した画像の流れ (中身ごと。同じ中身の画像は 1 つの XObject にする: embedImages の embedOnce と同じ) と、埋め込んだもの */
  type Raster = { prepared?: PreparedImage; image?: PdfImage };
  const rasters = new WeakMap<Uint8Array, Partial<Record<'png' | 'jpg', Raster>>>();
  type Inner = Array<{ shape: object; raster: Raster }>;
  type Prep =
    | { kind: 'raster'; raster: Raster }
    | { kind: 'svg'; doc: SvgDoc; inner: Inner; uses: string[]; variants?: Array<{ lang: string; doc: SvgDoc; inner: Inner }> }
    | { kind: 'pdf'; ps: NonNullable<ImageAsset['pdfSource']>; result: { plans: PdfPagePlan[] } | { error: string } | { refused: PdfPageRefusal } }
    | { kind: 'none' };
  /** 画像の格納先の画像ごとの用意 */
  const preps = new Map<ImageAsset, Prep>();
  /** 組み終えてから用意した、置く大きさ・置いた所の言語で中身が変わる画像の用意 (src ごと。embedImages と同じく、参照ごとに作る) */
  const late = new Map<string, Prep>();
  /** 埋め込んだ参照 (src ごと。2 度目からは何もしない) */
  const committed = new Set<string>();
  /** PDF の画像の、用意と埋め込みの覚え (同じページを 1 つの Form XObject にする) */
  const pdfPlans = pdfPlanCache();
  const pdfForms = new Map<string, PdfFormPlacement | null>();
  /** PDF の画像の、埋め込む前の検査 (PDF/UA-1 では、埋め込んでいないフォントのあるページを断る。ISO 14289-1 §7.21.4.1。embedImages の pdfGate と同じ) */
  const pdfGate: PdfPageGate | undefined = opts.pdfua
    ? async (p) => (p.unembeddedFonts.length ? { which: 'pdfua', detail: msg(`埋め込まれていないフォントがあります (${p.unembeddedFonts.join('・')})`, `there are fonts that are not embedded (${p.unembeddedFonts.join(', ')})`) } : undefined)
    : undefined;
  /**
   * 組む前には用意できない (置く大きさ・置いた所の言語で中身が変わる) 画像か (用意する前に分かるもの)。組み終えて、全部の置き方を見てから用意する
   * (prepareLate。組みながら描画するときは、その画像を初めて使うページを断る)
   */
  const unpreparable = (a: ImageAsset): boolean => {
    if (a.pdfSource) return false;
    // imageMaxDpi では、ラスター画像 (JPEG・PNG と、PNG に直して入れる GIF・TIFF・WebP・BMP など) を置く大きさに合わせて縮めるので、置き方を見てから用意する
    if (a.bytes && opts.imageMaxDpi && /^image\//.test(a.mime ?? '') && a.mime !== 'image/svg+xml') return true;
    if (a.bytes && a.mime === 'image/jpeg') return false;
    if (a.bytes && a.mime === 'image/png') return false;
    if (a.bytes && a.mime === 'image/svg+xml') return !xml || /systemLanguage/.test(new TextDecoder().decode(a.bytes));
    // PNG・JPEG でないラスター画像は、ブラウザーの画像を置く大きさで PNG に直してから入れる (AssetStore.forPdf)。ブラウザーの画像の無いものは入れない
    return (!!a.element || !!a.deferred) && !a.released;
  };
  const rasterOf = (bytes: Uint8Array, kind: 'png' | 'jpg'): Raster => {
    const got = rasters.get(bytes) ?? {};
    let r = got[kind];
    if (!r) {
      r = {};
      got[kind] = r;
      rasters.set(bytes, got);
    }
    return r;
  };
  /** ラスター画像を用意する (埋め込めない画像は prepared を持たない: 描画しない)。用意できなければ false (ブラウザーで、PNG に直して入れ直す画像) */
  const prepareRaster = async (r: Raster, bytes: Uint8Array, kind: 'png' | 'jpg', retry: boolean): Promise<boolean> => {
    if (r.prepared) return true;
    try {
      r.prepared = kind === 'png' ? rejoin(thisCall(), await preparePng(bytes, pngOpts)) : prepareJpeg(bytes);
    } catch {
      // 埋め込めない JPEG・PNG は、ブラウザーの画像があれば、置く大きさで PNG に直して入れ直す (embedImages と同じ)。それは置く大きさで変わるので、用意できない
      if (retry) return false;
    }
    return true;
  };
  /** SVG の中の画像の参照を、SVG の場所 (src) を基準に引く (embedImages の toVectors と同じ。数えるのは埋め込むとき) */
  /** SVG の画像の中の、描かなかった画像の警告 (svgImageError。同じものは 1 度) */
  const imageErrorsSeen = new Set<string>();
  const svgParts = (src: string, uses: string[]) => {
    const base = /^data:/i.test(src) ? undefined : src;
    const image = (href: string) => {
      const ref = resolveRef(href, base);
      const a = assets?.peek(ref);
      uses.push(ref);
      if (!a?.bytes) return undefined;
      if (a.mime === 'image/png' || a.mime === 'image/jpeg') return { kind: a.mime === 'image/png' ? ('png' as const) : ('jpeg' as const), bytes: a.bytes };
      const px = a.mime === 'image/gif' ? decodeGif(a.bytes) : a.mime === 'image/bmp' ? decodeBmp(a.bytes) : a.mime === 'image/webp' ? decodeWebp(a.bytes) : undefined;
      return px ? { kind: 'png' as const, bytes: encodePngStored(px) } : undefined;
    };
    const resource = (href: string) => {
      const ref = resolveRef(href, base);
      const a = assets?.peek(ref);
      uses.push(ref);
      return a?.bytes && a.mime === 'image/svg+xml' ? new TextDecoder().decode(a.bytes) : undefined;
    };
    const onImageError = (href: string, why: string) => svgImageError(warn, imageErrorsSeen, src, href, why);
    return { image, resource, onImageError };
  };
  const parseOptions = (image: ReturnType<typeof svgParts>['image'], resource: ReturnType<typeof svgParts>['resource'], foreign: Array<SvgShape[] | undefined>, onImageError?: ParseSvgOptions['onImageError']): ParseSvgOptions => ({
    outline: svgOutliner(fonts, !!opts.svgFontUniqueNames),
    image,
    resource,
    ...(onImageError ? { onImageError } : {}),
    ...(foreign.length ? { foreignShapes: (i: number) => foreign[i] } : {}),
    ...(opts.svgLanguages?.length ? { languages: opts.svgLanguages.map(svgLanguageTag) } : {}),
    ...(opts.svgMarkerOverflowVisible ? { markerOverflowVisible: true } : {}),
    ...(opts.svgRootOverflowVisible ? { rootOverflowVisible: true } : {}),
  });
  /** SVG の中の画像 (data: の PNG・JPEG と、外の画像のファイル) の並び (embedImages の embedSvgImages と同じ順) */
  const innerOf = (doc: SvgDoc) => {
    const all: SvgShape[] = [];
    eachSvgShape(doc.shapes, (sh) => all.push(sh));
    return all.filter((sh) => sh.image);
  };
  /** SVG を用意する。図形にできなければ false (置く大きさの解像度で filter を計算することになる。embedImages の toVectors(true)) */
  const prepareSvg = async (a: ImageAsset): Promise<Prep | false> => {
    const text = new TextDecoder().decode(a.bytes!);
    const uses: string[] = [];
    const { image, resource, onImageError } = svgParts(a.key, uses);
    const foreign: Array<SvgShape[] | undefined> =
      xml && opts.typesetForeign
        ? rejoin(thisCall(), await typesetForeignObjects(text, xml, opts.typesetForeign, fonts, assets, (b) => parseSvg(new TextDecoder().decode(b), xml, { outline: svgOutliner(fonts, !!opts.svgFontUniqueNames), approximateFilters: true, rasterFilter }), warn, { resource, ...(opts.svgLanguages?.length ? { languages: opts.svgLanguages.map(svgLanguageTag) } : {}) }))
        : [];
    rejoin(thisCall(), await registerSvgFonts(fonts, text));
    let doc = parseSvg(text, xml!, parseOptions(image, resource, foreign, onImageError));
    // 図形にできない SVG: ブラウザーの画像があれば、置く大きさで PNG に直して入れる (用意できない)。無ければ filter を近似して図形にする
    // (embedImages の toVectors(true))。画素で計算する filter を使うと、置く大きさの解像度で計算するので、用意できない
    if (!doc) {
      if (a.element) return false;
      let raster = false;
      let why = '';
      doc = parseSvg(text, xml!, { ...parseOptions(image, resource, foreign, onImageError), approximateFilters: true, rasterFilter: (...args: Parameters<typeof rasterFilter>) => ((raster = true), rasterFilter(...args)), filterResolution: 1, onUnsupported: (w) => (why = w) });
      if (raster) return false;
      // 近似しても図形にできない SVG は、警告して描画しない (embedImages と同じ)
      if (!doc) {
        svgUndrawable(warn, a.key, why, a);
        return { kind: 'none' };
      }
    }
    return { kind: 'svg', doc, inner: rejoin(thisCall(), await prepareInner(doc)), uses };
  };
  /** SVG の中の画像 (data: の PNG・JPEG と、外の画像のファイル。filter を画素で計算した画像も) を用意する */
  const prepareInner = async (doc: SvgDoc): Promise<Inner> => {
    const inner: Inner = [];
    for (const sh of innerOf(doc)) {
      const im = sh.image!;
      try {
        // filter を画素で計算した画像は、圧縮した PNG にして埋め込む (embedImages の embedSvgImages と同じ)
        const bytes = im.pixels ? rejoin(thisCall(), await encodePng(im.pixels)) : im.bytes;
        const kind = im.kind === 'png' ? 'png' : 'jpg';
        const r = rasterOf(bytes, kind);
        rejoin(thisCall(), await prepareRaster(r, bytes, kind, false));
        inner.push({ shape: im, raster: r });
      } catch {
        /* 埋め込めない画像は描画しない */
      }
    }
    return inner;
  };
  /**
   * 組み終えてから、置く大きさ・置いた所の言語で中身が変わる画像を用意する (src ごと。embedImages の 1 つの画像の作り方と同じ選び方: SVG は図形にし、
   * systemLanguage は置いた所の言語ごとに図形にする。図形にできなければ、置く大きさで PNG に直すか、filter を置く大きさの解像度で計算する。
   * JPEG は imageMaxDpi で縮める。埋め込めない JPEG・PNG は PNG に直して入れ直す)。scan は、文書の全部の置き方 (組みながら描画するときは、
   * この画像を初めて使うページを断るので、残りのページの置き方が全部の置き方)
   */
  const prepareLate = async (src: string, a: ImageAsset, scan: ImageScan): Promise<Prep> => {
    const wPt = scan.sizes.get(src) ?? 0;
    const dpi = opts.imageDpi ?? 300;
    const svgText = xml && a.bytes && a.mime === 'image/svg+xml' ? new TextDecoder().decode(a.bytes) : undefined;
    const uses: string[] = [];
    const { image, resource, onImageError } = svgParts(src, uses);
    const foreign: Array<SvgShape[] | undefined> =
      svgText && opts.typesetForeign
        ? rejoin(thisCall(), await typesetForeignObjects(svgText, xml!, opts.typesetForeign, fonts, assets, (b) => parseSvg(new TextDecoder().decode(b), xml!, { outline: svgOutliner(fonts, !!opts.svgFontUniqueNames), approximateFilters: true, rasterFilter }), warn, { resource, ...(opts.svgLanguages?.length ? { languages: opts.svgLanguages.map(svgLanguageTag) } : {}) }))
        : [];
    let why = '';
    const toVectors = async (approximateFilters: boolean): Promise<Prep | undefined> => {
      const parseAt = (lang?: string) =>
        parseSvg(svgText!, xml!, {
          ...parseOptions(image, resource, foreign, onImageError),
          onUnsupported: (w) => (why = w),
          ...(lang ? { languages: [svgLanguageTag(lang)] } : {}),
          ...(approximateFilters ? { approximateFilters: true, rasterFilter, filterResolution: Math.max(1, Math.min(8, ((wPt / 72) * dpi) / Math.max(1, a.width ?? wPt))) } : {}),
        });
      const doc = parseAt();
      if (!doc) return undefined;
      const inner = rejoin(thisCall(), await prepareInner(doc));
      const variants: Array<{ lang: string; doc: SvgDoc; inner: Inner }> = [];
      if (/systemLanguage/.test(svgText!)) {
        // systemLanguage の照らし方の結果が同じ言語は、組んだものを使い回す (embedImages と同じ)
        const baseKey = systemLanguageKey(svgText!, opts.svgLanguages?.length ? opts.svgLanguages.map(svgLanguageTag) : undefined);
        const byKey = new Map<string, { doc: SvgDoc; inner: Inner } | null>();
        if (baseKey !== undefined) byKey.set(baseKey, { doc, inner });
        for (const lang of scan.langs.get(src) ?? []) {
          const key = baseKey === undefined ? undefined : systemLanguageKey(svgText!, [svgLanguageTag(lang)]);
          let d = key !== undefined ? byKey.get(key) : undefined;
          if (d === undefined) {
            const pd = parseAt(lang);
            d = pd ? { doc: pd, inner: rejoin(thisCall(), await prepareInner(pd)) } : null;
            if (key !== undefined) byKey.set(key, d);
          }
          if (d) variants.push({ lang, ...d });
        }
      }
      return { kind: 'svg', doc, inner, uses, ...(variants.length ? { variants } : {}) };
    };
    if (svgText) {
      rejoin(thisCall(), await registerSvgFonts(fonts, svgText));
      const v = rejoin(thisCall(), await toVectors(false));
      if (v) return v;
    }
    const data = rejoin(thisCall(), await assets?.forPdf(src, (wPt / 72) * dpi));
    if (!data) {
      // 近似しても図形にできない SVG は、警告して描画しない (embedImages と同じ)
      const v = svgText && rejoin(thisCall(), await toVectors(true));
      if (v) return v;
      if (svgText) svgUndrawable(warn, src, why, a);
      return { kind: 'none' };
    }
    const raster = async (bytes: Uint8Array, kind: 'png' | 'jpg'): Promise<Prep> => {
      const r = rasterOf(bytes, kind);
      if (!r.prepared && !r.image) r.prepared = kind === 'png' ? rejoin(thisCall(), await preparePng(bytes, pngOpts)) : prepareJpeg(bytes);
      return { kind: 'raster', raster: r };
    };
    try {
      // 置かれる大きさに対して解像度の高すぎる画像は、縮めて符号化し直す (imageMaxDpi を指定したときだけ。JPEG は JPEG に、ほかのラスター画像
      // (PNG に直したもの) は可逆の PNG に)
      const jpg = data.type === 'jpg' && opts.imageMaxDpi ? (shrinkJpeg(data.bytes, wPt, scan.heights.get(src) ?? 0, opts.imageMaxDpi) ?? data.bytes) : data.bytes;
      const png = data.type === 'png' && opts.imageMaxDpi ? (rejoin(thisCall(), await shrinkPng(data.bytes, wPt, scan.heights.get(src) ?? 0, opts.imageMaxDpi)) ?? data.bytes) : data.bytes;
      return rejoin(thisCall(), await raster(data.type === 'png' ? png : jpg, data.type === 'png' ? 'png' : 'jpg'));
    } catch {
      // 埋め込めない JPEG (CMYK 等) は PNG に変換して再試行
      const r = rejoin(thisCall(), await assets?.rasterize(a, (wPt / 72) * dpi));
      if (r)
        try {
          return rejoin(thisCall(), await raster(r.bytes, 'png'));
        } catch {
          /* 埋め込めない画像は描画しない */
        }
      return { kind: 'none' };
    }
  };
  /** PDF の画像を、初めて使うページの直前で埋め込む (Form XObject を写す。知らせは embedImages と同じもの) */
  const commitPdf = (src: string, p: Extract<Prep, { kind: 'pdf' }>) => {
    const shown = src.slice(0, 200);
    const r = p.result;
    if ('refused' in r) {
      const { detail } = r.refused;
      const d = diag('pdfua/embedded-pdf', msg(`PDF の画像 ${shown} は PDF/UA-1 の要件に合わないので、埋め込まずにプレースホルダーで描画します: ${detail}`, `PDF image ${shown} does not meet the PDF/UA-1 requirements, so it is not embedded and a placeholder frame is drawn: ${detail}`), { src: shown, detail });
      if (!opts.ignoreDiagnostics?.has(d.code)) {
        if (opts.pdfua?.warnings) {
          opts.pdfua.warnings.push(d.message);
          opts.diagnostics?.push(d);
        } else warn(d);
      }
      pdfForms.set(src, null);
      return;
    }
    if ('error' in r) {
      const detail = r.error;
      warn(diag('image/pdf-invalid', msg(`PDF の画像 ${shown} を埋め込めません (${detail})。プレースホルダーで描画します`, `PDF image ${shown} cannot be embedded (${detail}); a placeholder frame is drawn`), { src: shown, detail }));
      pdfForms.set(src, null);
      return;
    }
    const ps = p.ps;
    const got = r.plans.map((plan) => commitPdfPlacement(pdf, pdfPlans, plan));
    const annots = got.reduce((n, g) => n + g.annots, 0);
    const unembeddedFonts = [...new Set(got.flatMap((g) => g.unembeddedFonts))];
    const row = ps.row?.map((pg, k) => ({ ref: got[k].ref, box: pg.box, rotate: pg.rotate, width: pg.width, height: pg.height }));
    pdfForms.set(src, { ref: got[0].ref, box: ps.box, rotate: ps.rotate, ...(row ? { row, W: row.reduce((n, q) => n + q.width, 0), H: Math.max(...row.map((q) => q.height)) } : {}) });
    if (annots) {
      const detail = msg(`注釈 ${annots} 個`, `${annots} annotation(s)`);
      warn(diag('image/pdf-dropped', msg(`PDF の画像 ${shown} の注釈 (リンク・注記・フォームフィールドなど) ${annots} 個は持ち込みません`, `the ${annots} annotation(s) (links, notes, form fields and so on) of PDF image ${shown} are not carried over`), { src: shown, detail }));
    }
    for (const font of unembeddedFonts)
      warn(diag('image/pdf-font', msg(`PDF の画像 ${shown} のフォント ${font} は埋め込まれていません (ビューアーが代わりのフォントで描画します)`, `the font ${font} in PDF image ${shown} is not embedded (viewers draw it with a substitute font)`), { src: shown, font }));
  };
  /** 待たずに用意できる SVG (@font-face・foreignObject・中の画像の無いもの。組版の途中で足す背景のグラデーションの SVG など) なら用意する */
  const prepareSvgSync = (a: ImageAsset): Prep | undefined => {
    if (!xml || !a.bytes) return undefined;
    const text = new TextDecoder().decode(a.bytes);
    if (/@font-face|foreignObject|systemLanguage/i.test(text)) return undefined;
    const uses: string[] = [];
    const { image, resource, onImageError } = svgParts(a.key, uses);
    const doc = parseSvg(text, xml, parseOptions(image, resource, [], onImageError));
    if (!doc || innerOf(doc).length) return undefined;
    return { kind: 'svg', doc, inner: [], uses };
  };
  /** 用意しようとして、組む前には用意できないと分かった画像 (prepareLate で用意する) */
  const deferred = new Set<ImageAsset>();
  /**
   * PDF の画像を用意する (embedImages と同じ選び方: ページの範囲は、まず全部のページを、分け合った予算で確かめ、通ったら、ページごとの予算で用意する)。
   * 出力の PDF には何も写さない
   */
  const preparePdf = async (ps: NonNullable<ImageAsset['pdfSource']>): Promise<Prep> => {
    const pages = ps.row ?? [ps];
    const checked = ps.row ? rejoin(thisCall(), await checkPdfPages(pages.map((pg) => ({ bytes: ps.bytes, page: pg.page, box: pg.box })), pdfGate, pdfStreamBudget())) : undefined;
    if (checked) return { kind: 'pdf', ps, result: checked };
    const plans: PdfPagePlan[] = [];
    for (const pg of pages) {
      const r = rejoin(thisCall(), await preparePdfPlacement(pdfPlans, { bytes: ps.bytes, page: pg.page, box: pg.box }, pdfGate));
      if (!('plan' in r)) return { kind: 'pdf', ps, result: r };
      plans.push(r.plan);
    }
    return { kind: 'pdf', ps, result: { plans } };
  };
  const prepare = async (a: ImageAsset): Promise<void> => {
    if (preps.has(a) || deferred.has(a)) return;
    if (a.pdfSource) {
      preps.set(a, rejoin(thisCall(), await preparePdf(a.pdfSource)));
      return;
    }
    if (unpreparable(a)) {
      deferred.add(a);
      return;
    }
    if (a.bytes && (a.mime === 'image/png' || a.mime === 'image/jpeg')) {
      const kind = a.mime === 'image/png' ? 'png' : 'jpg';
      const r = rasterOf(a.bytes, kind);
      if (!rejoin(thisCall(), await prepareRaster(r, a.bytes, kind, !!a.element || !!a.deferred))) deferred.add(a);
      else preps.set(a, { kind: 'raster', raster: r });
      return;
    }
    if (a.bytes && a.mime === 'image/svg+xml') {
      const p = rejoin(thisCall(), await prepareSvg(a));
      if (p) preps.set(a, p);
      else deferred.add(a);
      return;
    }
    // 入れない画像 (大きさだけの画像・読めない形式・グラデーションの無い画像など)
    preps.set(a, { kind: 'none' });
  };
  /** src の画像を、待たずに埋め込めるか (用意してあるか、待たずに用意できるか) */
  const ready = (src: string): boolean => {
    if (committed.has(src)) return true;
    const a = assets?.peek(src);
    if (!a || preps.has(a) || late.has(src)) return true;
    const p = a.mime === 'image/svg+xml' ? prepareSvgSync(a) : undefined;
    if (p) preps.set(a, p);
    return !!p || (!unpreparable(a) && !a.bytes && !a.pdfSource);
  };
  const embedRaster = (r: Raster): PdfImage | undefined => {
    if (!r.image && r.prepared) {
      r.image = embedPrepared(pdf, r.prepared);
      // 埋め込んだら、用意した中身は PDF が持つ (ここでは引き留めない)
      r.prepared = undefined;
    }
    return r.image;
  };
  /** 領域の木のページで使う画像の参照 (imageScanner と同じ順) */
  const srcsOf = (sheet: SheetArea): string[] => {
    const out: string[] = [];
    walkAreas(sheet, (a) => {
      if (a.type === 'image') {
        if (!a.missing) out.push(a.src);
        return;
      }
      const bgi = a.backgroundImage;
      if (bgi) out.push(bgi.src);
      for (const l of bgi?.under ?? []) out.push(l.src);
      if (a.borderImage?.src) out.push(a.borderImage.src);
      // フォームのボタンのアイコン (欄の注釈の見た目に使う。imageScanner と同じ)
      const ff = (a as { formField?: FormField }).formField;
      if (ff?.icon) out.push(ff.icon);
    });
    return out;
  };
  return {
    images,
    vectors,
    svgImages,
    pdfForms,
    /**
     * 組む前に、文書が参照する画像 (used。無ければ画像の格納先の全部) を用意する (PDF だけを作るときは、用意したラスター画像の、格納先の中身を手放す)。
     * 組む前には用意できない画像と、参照を見つけられなかった画像は、組み終えてから用意する (prepareSrcs)
     */
    async prepareAll(used?: (a: ImageAsset) => boolean): Promise<void> {
      if (!assets) return;
      // SVG を先に用意する (中から参照する画像のファイルの中身を読む)
      const list = [...new Set(assets.values())].filter((a) => !used || used(a));
      // 画像ごとに、止める合図を確かめる (止める合図・進み具合を渡した呼び出しでは、間をあけて、待つ間に来た合図も見る)
      const paced = pacing();
      for (const svg of [true, false])
        for (const a of list) {
          if ((a.mime === 'image/svg+xml') !== svg) continue;
          checkAbort();
          if (paced) rejoin(thisCall(), await pause());
          prepareProbe.each?.(a.key);
          rejoin(thisCall(), await prepare(a));
        }
      if (opts.releaseImageBytes) assets.releaseImageBytes(list.filter((a) => preps.get(a)?.kind === 'raster').map((a) => a.key));
    },
    /**
     * 組み終えてから描画するページで使う画像 (scan。そのページの置き方) のうち、まだ用意していないもの (組版の途中で足した画像・組む前に参照を見つけられなかった画像・
     * 組む前には用意できない画像) を用意する。どれも、初めて使うページの直前で埋め込む (commit)
     */
    async prepareSrcs(scan: ImageScan): Promise<void> {
      const done: string[] = [];
      for (const src of scan.sizes.keys()) {
        if (committed.has(src) || late.has(src)) continue;
        const a = assets?.peek(src);
        if (!a) continue;
        checkAbort();
        if (!preps.has(a)) rejoin(thisCall(), await prepare(a));
        if (!preps.has(a) && deferred.has(a)) late.set(src, rejoin(thisCall(), await prepareLate(src, a, scan)));
        else if (preps.get(a)?.kind === 'raster') done.push(a.key);
      }
      if (opts.releaseImageBytes && done.length) assets?.releaseImageBytes(done);
    },
    /** ページの画像を、待たずに埋め込めるか (組みながら描画するページ) */
    ready: (sheet: SheetArea) => srcsOf(sheet).every(ready),
    /** ページで初めて使う画像を埋め込む (ページを描画する直前)。埋め込んだ SVG を返す (その中の文字のフォントを、呼ぶ側が埋め込む) */
    commit(sheet: SheetArea): SvgDoc[] {
      const docs: SvgDoc[] = [];
      for (const src of srcsOf(sheet)) {
        if (committed.has(src)) continue;
        committed.add(src);
        // 引いたことを数える (コマンドが、使った画像を知る)
        const a = assets?.get(src);
        if (!a) continue;
        let p = late.get(src) ?? preps.get(a);
        if (!p && a.mime === 'image/svg+xml') p = prepareSvgSync(a);
        if (!p || p.kind === 'none') continue;
        if (p.kind === 'raster') {
          const im = embedRaster(p.raster);
          if (im) images.set(src, im);
          continue;
        }
        if (p.kind === 'pdf') {
          commitPdf(src, p);
          continue;
        }
        for (const u of p.uses) assets?.get(u);
        for (const { shape, raster } of p.inner) {
          const im = embedRaster(raster);
          if (im) svgImages.set(shape, im);
        }
        vectors.set(src, p.doc);
        docs.push(p.doc);
        // 置いた所の言語ごとに図形にした SVG (systemLanguage。描き手は src と言語で引く)
        for (const v of p.variants ?? []) {
          for (const { shape, raster } of v.inner) {
            const im = embedRaster(raster);
            if (im) svgImages.set(shape, im);
          }
          vectors.set(`${src}\0${v.lang}`, v.doc);
          docs.push(v.doc);
        }
      }
      return docs;
    },
  };
}
type LazyImages = ReturnType<typeof lazyImages>;

/** 試しの口: 組む前の画像の用意 (lazyImages の prepareAll) で、画像を 1 つ用意する前に呼ぶ */
export const prepareProbe: { each?: (key: string) => void } = {};

/**
 * PDF に書くページの出どころ (renderPdfPages): ページを 1 枚ずつ作るもの (LayoutEngine.layoutSheets・layoutLowMemory) か、文書全体の領域の木 (renderPdf)。
 * PDF を書くときは、ページを 2 度たどる: 先に、使う書体・色つきの字・画像を集めるために作ってはたどり (scan。書体と画像を埋め込む順と、
 * 画像の解像度に要る)、次に、作って描く (paint)。どちらも、出どころがページを順に作って渡す (渡し終えたページは、出どころが手放してよい)
 */
export interface PdfPageSource {
  readonly title?: string;
  readonly info?: AreaTree['info'];
  /** タグ付き PDF の構造の木 (AreaTree.structure。PdfRenderOptions.tagged のときに使う) */
  readonly structure?: AreaTree['structure'];
  /** ページを順に visit に渡す。初めから渡し直すときは、先に restart を呼ぶ (それまでに集めたものを捨てる) */
  scan(visit: (sheet: SheetArea) => void, restart: () => void): void;
  /**
   * ページを順に paint に渡す (scan で渡したのと同じページ)。止める合図・進み具合を渡した呼び出しでは、ページの間で間をあけてよい
   * (Promise を返す。callContext.ts の pause)。paint が Promise を返したら (流して書くとき、書き出し先が待たせる)、待てる出どころは
   * 次のページを渡す前に待つ (待てない出どころは、待たずに渡してよい。書き手が、渡せなかった分をためる)
   */
  paint(paint: (sheet: SheetArea) => void | Promise<void>): void | Promise<void>;
  /** ページの数 (進み具合の total。分からなければ無し) */
  readonly count?: number;
  finish(): Pick<AreaTree, 'bookmarks' | 'destinations'>;
  /** 先のたどり (書体・色つきの字・画像を集めるもの) を終えたとき */
  scanned?(): void;
  /**
   * 組みながら確定したページを渡す出どころ (api.ts の typesetToPdf・typesetToPdfStream。design/pdf-writer.md の 12)。renderPdfPages は、
   * 先のたどりの前に、ページを描画する関数 (early) を渡して呼ぶ。出どころは、組み終えるまで、確定したページを順に early に渡し
   * (early は同期で描画し、描画できないページ (画像・色つきの文字のあるページ) なら false を返す。そのページから後ろは渡さない)、組み終えたら返る。
   * 後の scan・paint は、渡さなかった残りのページのもの (count は文書の全部のページの数)。構造の木 (structure) は、呼ぶ前に分かっていること。
   * 組みながら描画しない文書 (カラーフォント・PDF/X・PDF/A) では、early を渡さずに、先のたどりの前に呼ぶ (出どころは組むだけ)
   */
  layout?(early?: EarlyPainter): void | Promise<void>;
  /**
   * 文書が参照する画像か (組みながら描画するとき、組む前に用意する画像を選ぶ。無ければ、画像の格納先の全部)。参照を見落とした画像は、
   * それを初めて使うページを組みながらは描画せず、組み終えてから用意する (結果は同じ)
   */
  readonly usedImages?: (a: ImageAsset) => boolean;
}

/**
 * 組みながら確定したページを描画するもの (PdfPageSource.layout に渡す。layoutEngine.ts の PageEmitter に当たる)。
 * paint は同期でページを描画し、描画できないページなら false。ready は、いま描画してよいか (流して書く書き出し先が待たせている量が
 * STREAM_QUEUE_LIMIT を超えていれば false。出どころは、そのページから後ろを並べたまま組み続ける)。wait は、書き出し先が追いつくのを待つ
 * (出どころが待てる所で呼ぶ)
 */
export interface EarlyPainter {
  paint(sheet: SheetArea): boolean;
  ready?(): boolean;
  wait?(): void | Promise<void>;
}

/**
 * 組みながら描画するとき、流して書く書き出し先が待たせている (受け終えていない) バイト数の上限 (試しが小さくする)。組版は 1 つの page-sequence の中で
 * 待てないので、それまでは描画したページの塊をため、超えたら組みながらの描画を休み (組版の途中の木のまま持つ)、組版の待てる所で書き出し先を待つ
 */
export const streamQueueLimit = { bytes: 4 << 20 };

export async function renderPdf(tree: AreaTree, fonts: FontManager, opts: PdfRenderOptions = {}): Promise<Uint8Array> {
  const each = (visit: (sheet: SheetArea) => void) => tree.sheets.forEach((s) => visit(s));
  // 止める合図・進み具合を渡した呼び出しでは、ページを描く間で間をあける (渡さなければ、前と同じく同期で描く)。
  // 流して書くときは、書き出し先が待たせたら、次のページの前に待つ
  const paced = pacing();
  const paint =
    paced || opts.output
      ? async (visit: (sheet: SheetArea) => void | Promise<void>) => {
          for (const s of tree.sheets) {
            const wait = visit(s);
            if (wait) rejoin(thisCall(), await wait);
            if (paced) rejoin(thisCall(), await pause());
          }
        }
      : each;
  return renderPdfPages({ title: tree.title, info: tree.info, structure: tree.structure, scan: each, paint, finish: () => tree, count: tree.sheets.length }, fonts, opts);
}

/** 暗号化と PDF/X・PDF/A を一緒に頼まれたときのエラー (どちらの規格も暗号化を許さない) */
export function encryptIncompatible(label: string): KumioriPdfError {
  return new KumioriPdfError('pdf/encrypt-incompatible', msg(`${label} は暗号化を許さないので、暗号化 (encrypt) と一緒に使えません`, `${label} does not allow encryption, so it cannot be combined with encrypt`), { args: { standard: label } });
}

/** ページを 1 枚ずつ作りながら PDF を書く (renderPdf と同じ PDF。文書全体の領域の木を、1 度に持たなくてよい) */
export async function renderPdfPages(src: PdfPageSource, fonts: FontManager, opts: PdfRenderOptions = {}): Promise<Uint8Array> {
  // PDF の出力の規格 (PDF/X-1a・X-3・X-4) の方針。指定が無ければ undefined (ふつうの PDF)
  const std = pdfStandardOf(opts.pdfx);
  if (std && opts.pdfx) std.check(opts.pdfx);
  // 長期保存用 (PDF/A) の版と水準。PDF/X と合わせるなら、2 つの出力意図に同じ ICC プロファイルを指させるので、プロファイルが要る (ISO 19005-2 §6.2.3)
  const pdfa = pdfAOf(opts.pdfa);
  const date = pdfDocumentDate(opts.date);
  if (pdfa && std && !opts.pdfx?.profile) throw new KumioriPdfError('pdfx/profile-required', msg(`${std.label} と ${pdfa.label} を合わせるときは、出力の ICC プロファイル (pdfx.profile。CMYK のもの) が要ります (2 つの出力インテントに同じプロファイルを指させるため)`, `Combining ${std.label} with ${pdfa.label} requires an output ICC profile (pdfx.profile, CMYK), because both output intents must refer to the same profile`));
  if (opts.subset ?? true) patchFontkitSubset(fonts);
  // 流して書く (opts.output): PDF/X・PDF/A は、後の検査が書いた全体を読み直し、合わなければ PDF を返さないので、流せない (api.ts が先に断る)
  if (opts.output && (std || pdfa)) throw new KumioriOptionError(msg('PDF/X・PDF/A はストリームで書き出せません (typesetToPdf を使ってください)', 'PDF/X and PDF/A cannot be written as a stream (use typesetToPdf)'), opts.pdfx ? 'pdfx' : 'pdfa');
  // 暗号化は、PDF/X・PDF/A と一緒に使えない (どちらも暗号化を禁じる。ISO 15930-1 §6.1.11・ISO 15930-7 §6.1.13 (PDF/X)・ISO 19005-2 §6.1.3 (PDF/A) の Encrypt の決まり)
  if (opts.encrypt && (std || pdfa)) throw encryptIncompatible(std ? std.label : pdfa!.label);
  // 書くページの選び (pages): 1 以上の整数の並び。タグ付き PDF (PDF/UA) とは一緒に使えない (構造の木が、書かないページの内容を指すことになる)
  if (opts.pages !== undefined) {
    if (!Array.isArray(opts.pages) || !opts.pages.length || opts.pages.some((n) => !Number.isInteger(n) || n < 1)) throw new KumioriOptionError(msg('pages は、1 以上の整数 (ページの番号) の並びにしてください', 'pages must be an array of integers of 1 or more (page numbers)'), 'pages');
    if (opts.tagged === true || opts.pdfua) throw new KumioriOptionError(msg('pages (書くページの選び) は、タグ付き PDF・PDF/UA と一緒に使えません', 'pages (choosing the pages to write) cannot be used with a tagged PDF or PDF/UA'), 'pages');
  }
  if (opts.spacingActualText !== undefined && typeof opts.spacingActualText !== 'boolean') throw new KumioriOptionError(msg('spacingActualText は真偽値にしてください', 'spacingActualText must be a boolean'), 'spacingActualText');
  const pdf = rejoin(thisCall(), await PDFDocument.create());
  setDocumentInfo(pdf, src, opts, date);
  // PDF を書く途中の警告: opts.warnings があればそこに足す (同じ文は 1 度だけ)。無ければ console.warn
  const warned = new Set<string>();
  const warn = (d: Diagnostic) => {
    if (warned.has(d.message) || opts.ignoreDiagnostics?.has(d.code)) return;
    warned.add(d.message);
    if (opts.warnings) opts.warnings.push(d.message);
    else console.warn(d.message);
    opts.diagnostics?.push(d);
  };
  // ICC プロファイルの色 (fo:color-profile と rgb-icc()) のプロファイル: 文書のファイル (AssetStore のファイル) から読み、ICCBased の色空間にする
  const iccProfiles: IccProfiles = {
    bytes: (s) => opts.assets?.getFile(s),
    streams: new Map(),
    warn: (s, why) =>
      warn(
        diag(
          'pdf/color-profile-unavailable',
          why === 'missing' ? msg(`色のプロファイル ${s} が見つからないので、代わりの sRGB の色で描きます`, `the color profile ${s} was not found, so the sRGB fallback colors are drawn`) : msg(`色のプロファイル ${s} を ICC プロファイルとして読めないので、代わりの sRGB の色で描きます`, `the color profile ${s} cannot be read as an ICC profile, so the sRGB fallback colors are drawn`),
          { src: s },
        ),
      ),
  };
  // 暗号化: 鍵と暗号化の辞書を、書き始める前に作る (鍵を作る計算は、ブラウザーでは WebCrypto で非同期)。
  // 文書の ID は、暗号化した PDF は毎回違うバイト列になるので、中身のハッシュ (finishDocumentId) でなく乱数 (PdfEncryption.documentId) にする
  let encryption: PdfEncryption | undefined;
  if (opts.encrypt) {
    let encrypt = opts.encrypt;
    // PDF/UA-1 (ISO 14289-1 §7.16): 暗号化した文書でも、支援技術が中身を読めるように、P の bit 10 (ISO 32000-2 §7.6.4.2 の Table 22) を 1 にする
    if (opts.pdfua && encrypt.permissions?.accessibility === false) {
      const d = diag('pdfua/encrypt-accessibility-kept', msg('PDF/UA-1 では、支援技術のための抽出の権限 (permissions.accessibility) を外せないので、許したままにします', 'PDF/UA-1 does not allow removing the permission to extract content for accessibility (permissions.accessibility), so it is kept'));
      if (!opts.ignoreDiagnostics?.has(d.code)) (opts.pdfua.warnings ? (opts.pdfua.warnings.push(d.message), opts.diagnostics?.push(d)) : warn(d));
      encrypt = { ...encrypt, permissions: { ...encrypt.permissions, accessibility: true } };
    }
    encryption = rejoin(thisCall(), await PdfEncryption.create(encrypt));
    pdf.context.trailerInfo.ID = pdf.context.obj([PDFHexString.of(encryption.documentId), PDFHexString.of(encryption.documentId)]);
  }
  // 流して書く書き手 (書き終えた流れを、埋め込んだ・描いた所で書き出し先へ書く。最後に残りを書く。文書の ID は、流した塊を順に足して作る)
  // 暗号化するとき、読めなかったオブジェクト (PDF の画像の写しに入りうる) は暗号化できないので null にする (pdfWriter.ts の seal)。その数を数えて知らせる
  let droppedInvalid = 0;
  const writerEncryption = encryption ? { encryption, onInvalidObjectDropped: () => void droppedInvalid++ } : {};
  const warnDroppedInvalid = () => {
    if (droppedInvalid)
      warn(diag('pdf/invalid-object-dropped', msg(
        `暗号化した PDF に、貼った PDF の図の読めなかったオブジェクト ${droppedInvalid} 個を暗号化できないので、空 (null) にしました (図の一部が欠けることがあります)`,
        `${droppedInvalid} object(s) of a placed PDF image could not be read, so they could not be encrypted and were written as null in the encrypted PDF (part of the image may be missing)`,
      ), { objects: droppedInvalid }));
  };
  const streamWriter = opts.output
    ? new PdfWriter(pdf, { ...(opts.deflate ? { deflate: opts.deflate } : {}), ...writerEncryption }, { output: opts.output, ...(encryption ? {} : { documentId: new DocumentIdStream() }) })
    : undefined;
  /** PDF/A の知らせ (opts.pdfa.warnings があればそこに、無ければ PDF を書く途中の警告に) */
  const pdfaWarn = (d: Diagnostic) => (opts.ignoreDiagnostics?.has(d.code) ? undefined : opts.pdfa?.warnings ? (opts.pdfa.warnings.push(d.message), opts.diagnostics?.push(d)) : warn(d));
  // PDF/A はファイルを開く動作 (Launch) を許さない (ISO 19005-2 §6.5.1)。links.launch で許していても書かない
  if (pdfa && opts.links?.launch) pdfaWarn(diag('pdfa/launch-dropped', msg(`${pdfa.label} ではファイルを開く動作 (Launch) を書けないので、links.launch (--link-launch) を使いません`, `${pdfa.label} does not allow Launch actions, so links.launch (--link-launch) is ignored`)));
  const links: LinkPolicy | undefined = pdfa ? { ...opts.links, launch: false } : opts.links;
  /** PDF/UA-1 の知らせ */
  const pdfuaWarn = (d: Diagnostic) => (opts.ignoreDiagnostics?.has(d.code) ? undefined : opts.pdfua?.warnings ? (opts.pdfua.warnings.push(d.message), opts.diagnostics?.push(d)) : warn(d));
  // 字形の無い字 (.notdef) は、PDF/A でも PDF/UA-1 でも PDF/X-4 でも描けない (ISO 19005-2 §6.2.11.8・ISO 14289-1 §7.21.8・ISO 15930-7 §6.5.2)
  const noNotdef = pdfa
    ? { warned: false, label: pdfa.label, warn: pdfaWarn }
    : opts.pdfua
      ? { warned: false, label: 'PDF/UA-1', warn: pdfuaWarn }
      : std?.noNotdef && opts.pdfx
        ? { warned: false, label: std.label, warn: (d: Diagnostic) => pdfxWarning(opts, d) }
        : undefined;
  // PDF/A だけ (出力意図は sRGB) なら、CMYK の色を RGB に直して書く (ISO 19005-2 §6.2.4.3。CMYK のまま書くには、PDF/X と CMYK の ICC プロファイルを合わせる)
  const rgbOnly: RgbOnly | undefined = pdfa && !std ? { converted: 0 } : undefined;

  // 使用フォントだけを埋め込む (サブセット)。OpenType の機能 (onum・vert など) を使う字も、同じ埋め込みの字形として書く
  // 色つきの表を持つ書体の字は、別に Type 3 書体として書く (ふつうの埋め込みを通さない)。色つきの書体を使わない文書では undefined
  // 色つきの字・使う書体・画像は、ページを 1 度たどって集める (ページを作り直すときに、何度も作らない)
  const used = new Set<string>();
  // image-rendering (CSS Images 3 §5.2) の smooth・high-quality: 画像の辞書の /Interpolate を true にする (ISO 32000-2 §8.9.5.3。表示する側が
  // 拡大のときに補間する)。画像の XObject は同じ中身の画像で 1 つなので、その画像を初めて描く所の指定で決める。PDF/A (ISO 19005-2 §6.2.8)・
  // PDF/X (ISO 15930-7 §6.10.3 など) は /Interpolate を true にできないので、付けない
  const interpolated = new Set<PDFRef>();
  const imageRendering = pdfa || std ? undefined : (img: PdfImage, r: ImageArea['rendering']) => {
    if (interpolated.has(img.ref)) return;
    interpolated.add(img.ref);
    if (r !== 'smooth' && r !== 'high-quality') return;
    const o = pdf.context.lookup(img.ref);
    if (o instanceof PDFRawStream) o.dict.set(PDFName.of('Interpolate'), PDFBool.True);
  };
  const imageScan = imageScanner();
  let scanned = false;
  const scan = (colorVisit?: (a: AreaNode) => void, colorRestart?: () => void) => {
    scanned = true;
    src.scan(
      (sheet) =>
        walkAreas(sheet, (a) => {
          colorVisit?.(a);
          // 色つきの字を描き手が描く字のほかの書体を埋め込む (描き手の handles と同じ判定)
          if (a.type === 'glyph' && !PdfColorGlyphs.drawsInColor(fonts, a)) used.add(fonts.get(a.fontFamily, a.fontWeight).key);
          imageScan.visit(a);
        }),
      () => {
        colorRestart?.();
        used.clear();
        imageScan.reset();
      },
    );
    src.scanned?.();
  };
  // 組みながら描画する (src.layout): 出どころが組みながら渡すページを、先のたどりの前に描画する。PDF/X・PDF/A では描画しない
  // (後の検査が文書の全体を見る)。渡すページの画像・色つきの文字は early が断る
  // 画像は、用意してから初めて使うページの直前で埋め込む (lazyImages。design/pdf-writer.md の 13・17)。PDF/X・PDF/A は、いまのまま先に全部を埋め込む
  // (画像の色を変換し、後の検査が文書の全体を見る)。組みながら描画するときは、文書が参照する画像を組む前に用意し、組む前に用意できない画像を
  // 初めて使うページから後ろは、組み終えてから用意して描画する。組み終えてから描画するときは、先のたどりの後に、使う画像を用意する
  // 色つきの文字 (カラーフォント) も同じ形: 字形の画像を用意し、色つきの字を初めて描くページの直前で描き手を作り、字形の画像は初めて描く所で埋め込む
  const plan: LazyImages | undefined = !std && !pdfa && opts.assets ? lazyImages(pdf, fonts, opts, warn) : undefined;
  const early = !!src.layout && !!plan;
  // 組みながら描画するときは、組む前に、文書が参照する画像を用意する (組版の中では待てない)。組み終えてから描画するときは、先のたどりの後に、
  // 使う画像だけを用意する (prepareSrcs)
  if (early) rejoin(thisCall(), await plan!.prepareAll(src.usedImages));
  if (src.layout && !early) rejoin(thisCall(), await src.layout());
  const colorOptions: PdfColorGlyphOptions = { cmyk: pdfxConverter(opts, std), alphaWarning: std?.transparency === 'warn' ? std.label : undefined, pdfxWarn: (d) => pdfxWarning(opts, d), warn, parseXml: opts.parseXml, png: pngEmbedOptions(opts, std) };
  /** 色つきの字形の画像 (初めて描く所で埋め込む形のとき。先のたどりで集め、描画する前に用意する) */
  const glyphImages: PreparedGlyphImages = new Map();
  const glyphCollector = plan ? PdfColorGlyphs.imageCollector(fonts, opts.parseXml) : undefined;
  let colorGlyphs = plan ? undefined : rejoin(thisCall(), await PdfColorGlyphs.create(pdf, scan, fonts, colorOptions));
  // 色つきの書体を使わない文書では、描き手を作らない (たどらない) ので、ここでたどる
  if (!scanned && !early) scan(glyphCollector?.visit, glyphCollector?.restart);
  if (plan && !early) rejoin(thisCall(), await plan.prepareSrcs(imageScan));
  if (glyphCollector && !early) rejoin(thisCall(), await PdfColorGlyphs.prepareGlyphImages(glyphImages, glyphCollector.images, colorOptions.png));
  const embedded = new Map<string, PdfFont>();
  /**
   * 書体を埋め込む (書体の key で覚える)。CFF の OpenType (先頭が OTTO) は、fontkit のサブセットが壊れた字形を出すので、
   * 自前の部分書体 (cff.ts。字の番号を変えない) にする。部分書体の名前は「大文字 6 字の印 + "+" + PostScript 名」(ISO 32000-2 §9.6.4)。
   * 印は埋め込む順の番号から作る
   */
  const embedFont = (f: ReturnType<FontManager['all']>[number]) => {
    const cff = new Uint8Array(f.buffer, 0, 4).every((b, i) => b === 'OTTO'.charCodeAt(i));
    const wantSubset = opts.subset ?? true;
    // 可変フォントの実体は、軸の値の入った名前 (fontManager.ts の instance)。実体ごとに、静的な書体として埋める
    // (PDF の書体の種類に可変フォントは無い。ISO 32000-2 §9.6・§9.7)
    const ps = String((f.instanceOf ? f.postscriptName : undefined) ?? (f.fk as { postscriptName?: string }).postscriptName ?? f.family).replace(/[^!-~]|[()<>[\]{}/%#]/g, '');
    const customName = wantSubset ? `${subsetTag(embedded.size)}+${ps}` : undefined;
    embedded.set(f.key, new PdfFont(pdf, new Uint8Array(f.buffer), { subset: !cff && wantSubset, cffSubset: cff && wantSubset, name: customName }));
  };
  // 画像・色つきの文字の無い文書 (先のたどりで見つからない文書と、組みながら描画する文書) は、フォントを、初めて使うページを描画する前に埋め込む
  // (pageFonts。組みながら描画するときは、組み終えるまで使うフォントが分からないので。どちらの道でも同じ番号と並びにする)。
  // それ以外の文書は、描画する前に、使うフォントを fonts.all() の順に埋め込む
  // 画像も、初めて使うページの直前で埋め込むか (色つきの文字のある文書は、いまのまま先に埋め込む)
  const lazyFonts = !!plan || (!colorGlyphs && imageScan.sizes.size === 0);
  if (!lazyFonts) for (const f of fonts.all()) if (used.has(f.key)) embedFont(f);
  /** ページで初めて使うフォントを埋め込む (同じページで初めて使うフォントどうしは、fonts.all() の順。全部を 1 ページ目で使う文書は、先に埋め込むのと同じ並び) */
  const pageFonts = (sheet: SheetArea) => {
    let fresh: Set<string> | undefined;
    walkAreas(sheet, (a) => {
      if (a.type !== 'glyph' || PdfColorGlyphs.drawsInColor(fonts, a)) return;
      const key = fonts.get(a.fontFamily, a.fontWeight).key;
      if (!embedded.has(key)) (fresh ??= new Set()).add(key);
    });
    if (fresh) for (const f of fonts.all()) if (fresh.has(f.key)) embedFont(f);
  };
  const fontOf = (g: GlyphArea) => embedded.get(fonts.get(g.fontFamily, g.fontWeight).key)!;
  /** ページに、色つきの描き手が描く字があるか */
  const hasColorGlyph = (sheet: SheetArea) => {
    if (!fonts.all().some((f) => colorFontOf(f))) return false;
    let hit = false;
    walkAreas(sheet, (a) => {
      if (!hit && a.type === 'glyph' && PdfColorGlyphs.drawsInColor(fonts, a)) hit = true;
      return !hit;
    });
    return hit;
  };

  // 既定で付けるタグ ('auto') は、透明を平らにする出力 (PDF/X-1a・X-3) では付けない
  // 既定で付けるタグ ('auto') は、透明を平らにする出力と、書くページを選んだ出力 (pages) では付けない
  const tagsOn = opts.tagged === true || !!opts.pdfua || (opts.tagged === 'auto' && std?.transparency !== 'flatten' && !opts.pages);
  // 流して書くとき、描く前に分かる誤りは、画像を埋め込む (書き出し先へ書く) 前に投げる (書き出し先は空のまま。流さないときは、下の所で同じ誤り)
  if (streamWriter && opts.pdfua && !(tagsOn && src.structure)) throw new KumioriPdfError('pdfua/requires-tagged', msg('PDF/UA-1 には、構造ツリー (タグ付き PDF。tagged) が要ります', 'PDF/UA-1 requires a structure tree (tagged PDF; tagged)'));
  // 流して書くとき: 埋め込んだ画像を、すぐ書き出し先へ書いて除く (書体の番号は、まだ中身が無いので最後に書く)
  const afterEmbed = streamWriter && (() => (streamWriter.releaseAll(), streamWriter.drain()));
  let { images, vectors, svgImages, placed, pdfForms, flat } = plan
    ? { images: plan.images, vectors: plan.vectors, svgImages: plan.svgImages, placed: new Map<string, { width: number; height: number }>(), pdfForms: plan.pdfForms, flat: undefined }
    : rejoin(thisCall(), await embedImages(pdf, imageScan, fonts, opts, warn, afterEmbed));
  // PDF だけを作るときは、埋め込んだラスター画像の、画像の置き場の中身を捨てる (同じ画像を、置き場と PDF の両方に持たない)
  if (opts.releaseImageBytes && !plan) opts.assets?.releaseImageBytes(images.keys());

  // SVG の中の字の書体 (PDF の文字として描く)。本文で使っていない書体も埋め込む。画像を初めて使うページで埋め込むときは、そのページで
  const svgFonts = (docs: Iterable<SvgDoc>) => {
    const svgKeys = new Set<string>();
    for (const v of docs)
      eachSvgShape(v.shapes, (sh) => {
        for (const c of sh.text?.chars ?? []) svgKeys.add(c.font);
      });
    for (const key of svgKeys) {
      if (embedded.has(key)) continue;
      const f = fonts.all().find((x) => x.key === key);
      if (f) embedFont(f);
    }
  };
  if (!plan) svgFonts(vectors.values());
  const svgFontOf = (key: string) => embedded.get(key);

  const cmykOf = pdfxConverter(opts, std);
  // 透明を平らにする出力 (PDF/X-1a・X-3。pdfFlatten.ts): 文書ごとのもの
  const flatDoc: FlatDoc | undefined = flat && cmykOf && std ? { label: std.label, fonts, toCmyk: cmykOf, ...flat, rasters: [], rasterSpots: new Set(), deviceNSpots: new Set(), failures: [] } : undefined;
  if (opts.pdfx?.profile && cmykOf === rgbToCmyk) pdfxWarning(opts, diag('pdfx/icc-fallback', msg('ICC プロファイルの CMYK への表 (BToA) が読めないので、RGB の色は簡単な式で CMYK にします', 'the CMYK table (BToA) of the ICC profile cannot be read, so RGB colors are converted to CMYK with a simple formula')));
  const painters: PdfPainter[] = [];
  // タグ付き PDF の印と構造の木の書き手 (pdfTags.ts)。透明を平らにする出力 (PDF/X-1a・X-3) は、平らにした所を後でまとめて描くので、印を付けられない
  if (opts.tagged === true && flatDoc) throw new KumioriPdfError('pdf/tagged-incompatible', msg(`タグ付き PDF は ${flatDoc.label} と一緒に使えません (PDF/X-4 は使えます)`, `tagged PDF cannot be combined with ${flatDoc.label} (PDF/X-4 can)`));
  if (opts.pdfua && flatDoc) throw new KumioriPdfError('pdf/tagged-incompatible', msg(`PDF/UA-1 は ${flatDoc.label} と一緒に使えません (PDF/X-4 は使えます)`, `PDF/UA-1 cannot be combined with ${flatDoc.label} (PDF/X-4 can)`));
  const tagger = tagsOn && src.structure ? new PdfTagger(pdf, src.structure) : undefined;
  if (opts.pdfua && !tagger) throw new KumioriPdfError('pdfua/requires-tagged', msg('PDF/UA-1 には、構造ツリー (タグ付き PDF。tagged) が要ります', 'PDF/UA-1 requires a structure tree (tagged PDF; tagged)'));
  // 同じ SVG を同じ大きさで置く 2 度目からは、1 度目に描いた Form XObject を使い回す (PdfPainter.drawVector)
  const svgForms: SvgForms = new WeakMap();
  const failedFonts = new Set<string>();
  const verticalFonts = new Map<PdfFont, VerticalFont>();
  const trimSizes: Array<{ width: number; height: number }> = [];
  /** ページの番号と書式 (ページラベルを作る) */
  const numbering: PageNumbering[] = [];
  /** 組みながら描画している (src.layout の間) */
  let emitting = false;
  /**
   * 書くページの選び (PdfRenderOptions.pages。1 から数えるページの番号)。選ばないページは描かず、文書のページの番号 (0 から) → PDF のページの番号
   * (0 から。書かないページは -1) を pageMap に覚えて、飛び先・しおりのページを付け直す
   */
  const keep = opts.pages ? new Set(opts.pages.map((n) => n - 1)) : undefined;
  const pageMap: number[] = [];
  /** ページを 1 枚描画する (書き出し先が待たせるなら、その Promise を返す) */
  const paintPage = (sheet: SheetArea) => {
    // 止める合図 (ページを描く前に確かめる)
    checkAbort();
    if (keep) {
      const no = pageMap.length;
      pageMap.push(keep.has(no) ? painters.length : -1);
      if (!keep.has(no)) return;
    }
    if (lazyFonts) pageFonts(sheet);
    // そのページで初めて使う画像を埋め込み、その中の文字のフォントを埋め込む
    if (plan) svgFonts(plan.commit(sheet));
    // 色つきの字を初めて描くページで、描き手を作る (字形の画像は、描き手が初めて描く所で埋め込む)
    if (plan && !colorGlyphs && hasColorGlyph(sheet)) colorGlyphs = PdfColorGlyphs.lazy(pdf, fonts, glyphImages, colorOptions);
    trimSizes.push({ width: sheet.trimBox.width, height: sheet.trimBox.height });
    numbering.push({ number: sheet.page.pageNumber, ...(sheet.page.pageNumberFormat ? { format: sheet.page.pageNumberFormat } : {}) });
    const page = pdf.addPage([sheet.width, sheet.height]);
    setBoxes(page, sheet, std?.artBox ?? true);
    const painter = new PdfPainter(page, sheet.height, fontOf, (src) => images.get(src), (src) => vectors.get(src), pdf, svgFontOf, svgImages);
    painter.svgForms = svgForms;
    painter.pdfForms = pdfForms;
    painter.imageRendering = imageRendering;
    painter.fonts = fonts;
    painter.deflate = opts.deflate;
    painter.spacingActualText = opts.spacingActualText !== false;
    if (cmykOf) painter.cmykOutput = cmykOf;
    painter.iccProfiles = iccProfiles;
    if (std?.blackOverprint) painter.blackOverprint = std.blackOverprint;
    painter.colorGlyphs = colorGlyphs;
    // 描いているページの番号 (0 から) を、診断の場所にする
    const pageIndex = painters.length;
    painter.warn = (d) => warn(d.source?.page !== undefined ? d : { ...d, source: { ...d.source, page: pageIndex } });
    painter.failedFonts = failedFonts;
    painter.noNotdef = noNotdef;
    if (rgbOnly) painter.rgbOnlyOutput = rgbOnly;
    // 透視の入る変換の箱の画像 (CMYK だけの出力・透明を平らにする出力では、2D の変換で近似する)
    if (!cmykOf && !flatDoc) painter.perspective = { dpi: opts.perspectiveDpi ?? PERSPECTIVE_DPI, assets: opts.assets, ...(opts.parseXml ? { parseXml: opts.parseXml } : {}), budget: { used: 0, limit: limits().perspectivePagePixels } };
    painter.verticalFonts = verticalFonts;
    if (tagger) {
      tagger.addPage(painters.length, page.ref);
      painter.tags = { tagger, page: painters.length };
    }
    if (flatDoc) painter.fl = { doc: flatDoc, page: new FlatPage(sheet.width, sheet.height), pageNo: painters.length + 1, M: [1, 0, 0, 1, 0, 0], clips: [], clipStack: [], alphaMul: 1, direct: 0, noMarks: 0 };
    paintSheet(sheet, painter);
    painter.flushText();
    painter.endTag();
    // 描き終えたページの、描いた物の並びは要らない
    painter.fl = undefined;
    painters.push(painter);
    // 描き終えたページの命令を、保存のときと同じに圧縮したバイト列にして手放す (命令を保存まで持たない)
    page.seal(opts.deflate);
    // 流して書くとき: 描き終えたページまでの流れ (ページの中身・Form XObject・色つきの字の手順) を書き出し先へ書いて除く。
    // 中に印を持つ Form は、最後に StructParents を書き足すので、最後に書く
    if (streamWriter) streamWriter.releaseAll(tagger?.markedForms);
    // 進み具合 (書いたページの数)
    // 組みながら描画する間は知らせない (組版の進み具合と混ぜない。組み終えた所で、描画したページの数を 1 度知らせる)
    if (!emitting) reportProgress({ phase: 'pdf', pages: painters.length, ...(src.count !== undefined ? { total: src.count } : {}) });
    // 書き出し先が待たせるなら、次のページの前に待つ (出どころが待てるとき。待てない出どころ (メモリ節約の組み直し) では、ためて次に待てる所で渡す)。
    // 待たない出どころでも、書き出し先の誤りを見ないまま残さない (誤りは覚えてあり、次に書くときに投げる)
    const wait = streamWriter?.drain();
    wait?.catch(() => undefined);
    return wait;
  };
  if (early) {
    // 組みながら描画する: 出どころが組み終えるまで、確定したページを描画する。画像 (背景の画像も)・色つきの文字のあるページは描画せずに断る
    // (画像の埋め込みは非同期で、組版は待てない。そのページから後ろは、組み終えてから、先にたどって描画する)。
    // 描画する間のフォントの知らせは、PDF を書く途中の知らせに入れる (出どころの scanned が切り替える先)。組版の間の知らせは、組版のもの
    const layoutNotice = fonts.onNotice;
    src.scanned?.();
    const pdfNotice = fonts.onNotice;
    fonts.onNotice = layoutNotice;
    // 画像は、用意してあるか、待たずに用意できれば描画する (組版の途中で足した、まだ用意していない画像のあるページは断る)。
    // 色つきの字形の画像 (ビットマップの字形など) は、組む前には分からないので、そのある字のページは断る (組み終えてから用意する)
    const heavy = (sheet: SheetArea) => {
      let waits = false;
      walkAreas(sheet, (a) => {
        if (!waits && a.type === 'glyph' && colorFontOf(fonts.get(a.fontFamily, a.fontWeight)) && !PdfColorGlyphs.ready(fonts, a, glyphImages, opts.parseXml)) waits = true;
      });
      return waits || !plan!.ready(sheet);
    };
    emitting = true;
    try {
      rejoin(thisCall(), await src.layout!({
        paint: earlyPaint,
        ...(streamWriter
          ? {
              ready: () => streamWriter.queuedBytes <= streamQueueLimit.bytes,
              wait: () => {
                checkAbort();
                return streamWriter.drain();
              },
            }
          : {}),
      }));
    } finally {
      emitting = false;
    }
    function earlyPaint(sheet: SheetArea): boolean {
      if (heavy(sheet)) return false;
      const back = fonts.onNotice;
      fonts.onNotice = pdfNotice;
      try {
        paintPage(sheet);
      } finally {
        fonts.onNotice = back;
      }
      return true;
    }
    // 残りのページ (組み終えてから描画するもの) をたどる。組版の間にカラーフォントを読んだ・画像のあるページが残ったときは、ここで用意する
    // (組みながら描画したページの後に埋め込むので、組みながら描画しないときと番号の並びが違う。PDF の中身は同じ)
    if (!scanned) scan(glyphCollector!.visit, glyphCollector!.restart);
    // 残りのページで使う画像のうち、まだ用意していないもの (組版の途中で足した画像) と、色つきの字形の画像を用意する
    if (imageScan.sizes.size) rejoin(thisCall(), await plan!.prepareSrcs(imageScan));
    rejoin(thisCall(), await PdfColorGlyphs.prepareGlyphImages(glyphImages, glyphCollector!.images, colorOptions.png));
    if (painters.length) reportProgress({ phase: 'pdf', pages: painters.length, ...(src.count !== undefined ? { total: src.count } : {}) });
  }
  rejoin(thisCall(), await src.paint(paintPage));
  // 書くページを選んで、どのページも文書に無ければ、ページの無い PDF にせずにエラー
  if (keep && !painters.length) throw new KumioriOptionError(msg(`pages のページが文書にありません (文書は ${pageMap.length} ページ)`, `no page of pages is in the document (it has ${pageMap.length} page${pageMap.length === 1 ? '' : 's'})`), 'pages');
  // 保存 (書体の部分集合・圧縮) の前に、止める合図を確かめる
  checkAbort();
  writePageLabels(pdf, numbering);
  const tree0 = src.finish();
  // 選んだページだけを書いたとき: 飛び先 (id → ページ) としおりのページを、PDF のページの番号に付け直す (書かないページを指すものは、飛び先の無いものにする)
  const remap = (n: number) => (n >= 0 && n < pageMap.length ? pageMap[n] : -1);
  const remapMarks = (bs: BookmarkArea[]): BookmarkArea[] => bs.map((b) => ({ ...b, sheet: remap(b.sheet), ...(b.children ? { children: remapMarks(b.children) } : {}) }));
  const tree = keep
    ? {
        ...tree0,
        ...(tree0.destinations ? { destinations: Object.fromEntries(Object.entries(tree0.destinations).filter(([, v]) => remap(v) >= 0).map(([k, v]) => [k, remap(v)])) } : {}),
        ...(tree0.bookmarks ? { bookmarks: remapMarks(tree0.bookmarks) } : {}),
      }
    : tree0;
  if (flatDoc) {
    // 平らにできなかった透明が残ったら、PDF/X-1a の PDF にしない
    if (flatDoc.failures.length) {
      const list = [...new Set(flatDoc.failures)];
      const shown = list.slice(0, 10).map((p) => `  - ${p}`).join('\n');
      const more = list.length > 10 ? msg(`\n  ほか ${list.length - 10} 件`, `\n  and ${list.length - 10} more`) : '';
      throw new KumioriPdfError('pdfx/flatten-failed', msg(`${flatDoc.label} では透明を使えないのでフラット化しますが、フラット化できない透明が残りました:\n${shown}${more}\nPDF/X-4 を使ってください`, `${flatDoc.label} does not allow transparency, so it is flattened, but some transparency could not be flattened:\n${shown}${more}\nUse PDF/X-4`));
    }
    if (flatDoc.rasters.length) {
      const pages = [...new Set(flatDoc.rasters.map((r) => r.page))];
      const ppi = Math.min(...flatDoc.rasters.map((r) => r.ppi));
      const at = pages.slice(0, 10).join(', ') + (pages.length > 10 ? ', …' : '');
      pdfxWarning(opts, diag('pdfx/rasterized', msg(`${flatDoc.label}: 透明をフラット化するため、${flatDoc.rasters.length} か所 (${at} ページ目) を画像 (${ppi}ppi 以上) にしました`, `${flatDoc.label}: to flatten transparency, ${flatDoc.rasters.length} area(s) (page ${at}) were rasterized (${ppi} ppi or more)`)));
      const textPages = [...new Set(flatDoc.rasters.filter((r) => r.text).map((r) => r.page))];
      if (flatDoc.rasterSpots.size) {
        const names = [...flatDoc.rasterSpots].slice(0, 5).join('、');
        pdfxWarning(opts, diag('pdfx/spot-in-raster', msg(`${flatDoc.label}: 画像にした所に特色 (${names}) が掛かっています。画像の中では、特色の代わりの CMYK になります`, `${flatDoc.label}: spot colors (${names}) lie within rasterized areas; inside the image they become their alternate CMYK`)));
      }
      if (textPages.length) pdfxWarning(opts, diag('pdfx/text-in-raster', msg(`${flatDoc.label}: 画像にした所に文字が掛かっています (${textPages.slice(0, 10).join(', ')} ページ目)。その文字は画像になるので、文字の質が落ち、文字として選べません`, `${flatDoc.label}: text lies within rasterized areas (page ${textPages.slice(0, 10).join(', ')}); that text becomes part of the image, so its quality is lower and it cannot be selected as text`)));
    }
  }
  // FreeText の表示 (appearance stream) に使う書体: 注釈の文字をすべて持つ、埋め込み済みの書体
  const textFont = (text: string): PdfFont | undefined => {
    const cps = [...text.replace(/\s/g, '')].map((c) => c.codePointAt(0)!); // Unicode の空白: 空白の字 (U+3000 も) は、書体に字形が無くてもよい
    for (const f of fonts.all()) {
      const e = embedded.get(f.key);
      if (e && cps.every((cp) => f.fk.hasGlyphForCodePoint(cp))) return e;
    }
    return undefined;
  };
  colorGlyphs?.finish();
  if ((std && opts.pdfx) || pdfa || opts.pdfua) markPdfStandard(pdf, std, opts.pdfx, pdfa, !!opts.pdfua, date, encryption?.documentId);
  if (std && opts.pdfx) {
    if (std.transparency === 'warn' && painters.some((p) => p.usedAlpha)) pdfxWarning(opts, diag('pdfx/transparency', msg(`${std.label} では透明 (不透明度) を使えません`, `${std.label} does not allow transparency (opacity)`)));
    // 入稿の仕様 (GWG 2022-R1) の検査: 仕上がりの大きさ・特色・画像の解像度 (出力は変えずに、合わないものを警告に書く)
    if (std.gwg) {
      const checked = gwgWarnings(
        {
          trimSizes,
          images: [...images].map(([src, im]) => ({ src, pixels: { width: im.width, height: im.height }, placed: placed.get(src) ?? { width: 0, height: 0 } })),
          spots: painters.flatMap((p) => p.spotNames),
        },
        std.gwg,
      );
      for (const m of checked) pdfxWarning(opts, diag('pdfx/check', m));
    }
  }
  // ファイルの識別子 (trailer の ID)。PDF 2.0 では必須、それより前の版では任意 (ISO 32000-2 §7.5.5 の Table 15・§14.4)。
  // 印の値を書いておき、書き出した後に中身から作った ID に書き換える (pdfStandard.ts の finishDocumentId)
  if (!pdf.context.trailerInfo.ID) {
    const id = PDFHexString.of(DOCUMENT_ID_MARK);
    pdf.context.trailerInfo.ID = pdf.context.obj([id, id]);
  }
  if (std?.marksInBleed === 'drop') dropMarksInBleed(pdf, painters, (d) => pdfxWarning(opts, d));
  // PDF/X は動作 (Action) を書けない (ISO 15930-1 §6.20・ISO 15930-7 §6.18)。塗り足しまでの範囲の外に残った、動作を持つ注釈も書かない
  const noActions = !!std && !!opts.pdfx && !std.actions;
  const droppedActions = noActions ? dropActionMarks(painters) : 0;
  const droppedLinks: DroppedLinks = {};
  const linkAction = (u: string) => externalAction(u, links, droppedLinks);
  let droppedBookmarks = 0;
  /** しおりの外への飛び先の動作。PDF/X では書かずに数える (題と、文書の中の飛び先 Dest だけのしおりになる) */
  const bookmarkAction: LinkAction = noActions ? () => (droppedBookmarks++, undefined) : linkAction;
  addAnnotations(pdf, painters, tree.destinations ?? {}, textFont, (src) => (opts.assets ?? new AssetStore()).getFile(src), linkAction, tagger, pdfa && { pdfa, cmyk: cmykOf, rgbOnly, warn: pdfaWarn, modDate: date });
  if (pdfa && rgbOnly?.converted)
    pdfaWarn(diag('pdfa/cmyk-converted', msg(`${pdfa.label} (出力インテントは sRGB) では CMYK の色を使えないので、CMYK の色・特色の代わりの色 (${rgbOnly.converted} か所) を RGB に直しました。CMYK のまま書くには、PDF/X と CMYK の ICC プロファイルを合わせてください (コマンドなら --pdfx x4 --output-profile <ICC>)`, `${pdfa.label} (sRGB output intent) does not allow CMYK colors, so ${rgbOnly.converted} CMYK color(s) and spot color alternates were converted to RGB. To keep CMYK, combine it with PDF/X and a CMYK ICC profile (on the command line: --pdfx x4 --output-profile <ICC>)`)));
  if (pdfa) {
    // PDF/A では、フォームの欄を作らない (欄の見た目の書体を埋め込まず、押した時の見た目 (AP の R・D) と送信・取り消しの動作を持つため。
    // ISO 19005-2 §6.3.3・§6.4・§6.5.1)。欄の枠は Kumiori がページに描いたものが残る
    const forms = painters.reduce((n, p) => n + p.marks.filter((m) => m.form).length, 0);
    if (forms) pdfaWarn(diag('pdfa/forms-dropped', msg(`${pdfa.label} では、フォームフィールド (${forms} 件) を書きません (枠の見た目は残ります)`, `${pdfa.label}: form fields (${forms}) are not written (their drawn frames remain)`)));
  } else
    rejoin(thisCall(), await addFormFields(pdf, painters, textFont, (u) => {
      // 送り先の URL も、リンクと同じ決まりでスキームを見る (スキームの無い相対の送り先は、そのまま書く)
      const j = judgeExternalLink(u, links);
      if (j.kind === 'uri' && !j.allowed) countDroppedLink(droppedLinks, j);
      return j.kind !== 'uri' || j.allowed;
    }, warn, tagger, !!opts.pdfua, (src) => images.get(src), (k) => numbering[k]?.number));
  if (tree.bookmarks?.length) addOutline(pdf, tree.bookmarks, bookmarkAction);
  // 開いたときの表示と印刷の設定 (文書の設定に、PdfOptions.viewer を欄ごとに重ねる)
  const viewer = { ...src.info?.viewer, ...opts.viewer };
  if (Object.keys(viewer).length) applyViewerSettings(pdf, viewer, { pageCount: pdf.getPageCount(), noActions: !!std, pdfua: !!opts.pdfua, warn });
  if (std && (droppedActions || droppedBookmarks)) {
    const ja = [droppedBookmarks && `しおりの外へのリンク先 ${droppedBookmarks} 件`, droppedActions && `動作を持つ注釈 ${droppedActions} 件`].filter(Boolean);
    const en = [droppedBookmarks && `${droppedBookmarks} external bookmark destination(s)`, droppedActions && `${droppedActions} annotation(s) with actions`].filter(Boolean);
    pdfxWarning(opts, diag('pdfx/actions-dropped', msg(`${std.label} では動作 (Action) を書けないので、書きません (${ja.join('・')})。しおりはタイトルと文書の中のリンク先だけを残します`, `${std.label} does not allow actions, so these are not written (${en.join(', ')}); bookmarks keep only their titles and destinations within the document`)));
  }
  const lacks = tagger?.finish();
  if (lacks?.cutLinks)
    warn(diag('limit/link-description', msg(`タグ付き PDF のリンク ${lacks.cutLinks} 個の注釈の説明 (Contents) を、${LINK_DESCRIPTION_MAX} 字で切りました`, `the descriptions (Contents) of the annotations of ${lacks.cutLinks} link(s) in the tagged PDF were cut at ${LINK_DESCRIPTION_MAX} characters`), { links: lacks.cutLinks }));
  if (opts.pdfua && lacks) {
    // PDF/UA-1 で足りないもの (ISO 14289-1 §7.1 の題・§7.2 の言語・§7.3 の図・§7.4 の見出し・§7.7 の数式)。PDF は書く (足りないものは文書の側で足す)
    if (!pdf.getTitle()) pdfuaWarn(diag('pdfua/missing-title', msg('PDF/UA-1: 文書のタイトルがありません (HTML の title、XSL-FO の axf:document-info の document-title で付けてください)', 'PDF/UA-1: the document has no title (set it with the HTML title or the XSL-FO axf:document-info document-title)')));
    if (lacks.noLang) pdfuaWarn(diag('pdfua/missing-lang', msg('PDF/UA-1: 文書の言語がありません (HTML の lang、XSL-FO の xml:lang・language、または --document-lang で付けてください)', 'PDF/UA-1: the document has no language (set it with the HTML lang, the XSL-FO xml:lang or language, or --document-lang)')));
    if (lacks.figures) pdfuaWarn(diag('pdfua/missing-figure-alt', msg(`PDF/UA-1: 代替テキストの無い図が ${lacks.figures} 個あります (HTML の alt・aria-label、XSL-FO の axf:alttext。飾りの画像は alt="" か axf:pdftag="Artifact")`, `PDF/UA-1: ${lacks.figures} figure(s) have no alternate text (HTML alt or aria-label, XSL-FO axf:alttext; mark decorative images with alt="" or axf:pdftag="Artifact")`)));
    if (lacks.formulas) pdfuaWarn(diag('pdfua/missing-formula-alt', msg(`PDF/UA-1: 代替テキストの無い数式が ${lacks.formulas} 個あります (MathML の alttext、XSL-FO の axf:alttext)`, `PDF/UA-1: ${lacks.formulas} formula(s) have no alternate text (MathML alttext, XSL-FO axf:alttext)`)));
    if (lacks.skipped) pdfuaWarn(diag('pdfua/heading-skipped', msg(`PDF/UA-1: 見出しの段が ${lacks.skipped} か所で飛んでいます (最初の見出しは H1、深くなるときは 1 段ずつ)`, `PDF/UA-1: heading levels are skipped in ${lacks.skipped} place(s) (the first heading must be H1, and levels must deepen one at a time)`)));
  }
  const droppedSummary = summarizeDroppedLinks(droppedLinks);
  if (droppedSummary && !opts.ignoreDiagnostics?.has('link/action-dropped')) {
    const d = diag('link/action-dropped', droppedLinkWarning(droppedSummary));
    opts.linkWarnings?.push(d.message);
    opts.diagnostics?.push(d);
  }
  // 縦書きの書体の辞書は、書体の辞書 (flush で作られる) から作る
  if (verticalFonts.size) {
    rejoin(thisCall(), await flushPdf(pdf));
    finishVerticalFonts(pdf, verticalFonts);
  }
  if (pdfa) {
    rejoin(thisCall(), await flushPdf(pdf));
    addTrueTypeLength1(pdf);
  }
  // 書く (pdfWriter.ts。前の pdf-lib の save と同じ PDF)。書体のストリーム (FontFile・ToUnicode) は書き手の前の手順の flush で作られ、
  // 圧縮の関数 (opts.deflate) は、その後で全部の圧縮する流れに当てる (しないと、いちばん大きい書体のストリームが pako のまま圧縮される)。
  // 規格の版で書く: PDF/X-4 は PDF 1.6 が元 (オブジェクトストリームは PDF 1.5 の機能 (PDF Reference の PDF 1.6 版 §3.4.6) なので使える)。PDF/X-3 (PDF 1.4) では使わない。
  // PDF/A-2・3 は PDF 1.7 が元 (ISO 19005-2 §6.1.2 は版 1.0〜1.7 を許す) なので、PDF/A だけなら 1.7・オブジェクトストリーム
  if (streamWriter) {
    const done = rejoin(thisCall(), await streamWriter.finish());
    warnDroppedInvalid();
    return done;
  }
  const bytes = rejoin(thisCall(), await writePdf(pdf, { objectStreams: std?.objectStreams ?? true, version: std ? std.header.slice(5) : '1.7', ...(opts.deflate ? { deflate: opts.deflate } : {}), ...writerEncryption }));
  warnDroppedInvalid();
  // 印を探すのは、Kumiori が書いた所 (最後の相互参照の所と、XMP の流れ) だけ (画像のバイト列などの中の同じ字の並びは数えない)。
  // 暗号化した PDF は、ID を初めから書いてある (XMP は暗号化するので、後から書き換えられない)
  if (!encryption) finishDocumentId(bytes, { xmp: writtenXmpRange(bytes) });
  if (!std && !pdfa) return bytes;
  if (std) rejoin(thisCall(), await verifyStandard(bytes, std));
  if (pdfa) rejoin(thisCall(), await verifyStandardA(bytes, pdfa, !!std));
  return bytes;
}

/**
 * ページラベル (カタログの PageLabels。ISO 32000-1 §12.4.2 の数の木。§7.9.7) を書く。範囲は pdfPageLabels.ts の pageLabelRanges で作り、
 * 数の木は葉に分けず、根の Nums に [ページの順の番号 ラベルの辞書 …] を並べる。ビューアの既定と同じ (1 からの 10 進の通し) なら書かない
 */
function writePageLabels(pdf: PDFDocument, pages: readonly PageNumbering[]) {
  const ranges = pageLabelRanges(pages);
  if (!ranges) return;
  const ctx = pdf.context;
  const nums = ranges.flatMap((r) => {
    const d = ctx.obj({});
    if (r.style) d.set(PDFName.of('S'), PDFName.of(r.style));
    if (r.prefix) d.set(PDFName.of('P'), pdfText(r.prefix));
    if (r.first !== undefined) d.set(PDFName.of('St'), PDFNumber.of(r.first));
    return [PDFNumber.of(r.start), d];
  });
  pdf.catalog.set(PDFName.of('PageLabels'), ctx.obj({ Nums: ctx.obj(nums) }));
}

/**
 * TrueType の書体のファイル (FontFile2) の流れに、展開した長さ (Length1) を書く (ISO 32000-1 §9.9 Table 127: TrueType では要る。
 * pdf-lib は書かない)。PDF/A の出力だけで書く (ほかの出力は、これまでの PDF のまま)
 */
function addTrueTypeLength1(pdf: PDFDocument) {
  const ctx = pdf.context;
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || String(obj.get(PDFName.of('Type'))) !== '/FontDescriptor') continue;
    const file = obj.lookup(PDFName.of('FontFile2'));
    if (!(file instanceof PDFRawStream) || file.dict.get(PDFName.of('Length1'))) continue;
    file.dict.set(PDFName.of('Length1'), PDFNumber.of(inflate(file.contents).length));
  }
}

/** 書き出した PDF を読み直して、PDF/X の決まりに合うかを調べる (PDF/X-1a・X-3・X-4)。合わなければ、規格の印の付いた PDF を返さずに誤りとして投げる */
async function verifyStandard(bytes: Uint8Array, std: PdfStandard) {
  const problems = rejoin(thisCall(), await std.verify?.(bytes)) ?? [];
  if (problems.length) {
    const shown = problems.slice(0, 10).map((p) => `  - ${p}`).join('\n');
    const more = problems.length > 10 ? msg(`\n  ほか ${problems.length - 10} 件`, `\n  and ${problems.length - 10} more`) : '';
    const transparent = problems.some((p) => /透明|transparen/.test(p));
    const hint = !transparent
      ? ''
      : std.transparency === 'flatten'
        ? msg(`\nフラット化できない透明が残りました。PDF/X-4 を使ってください`, `\nSome transparency could not be flattened. Use PDF/X-4`)
        : std.transparency === 'forbid'
          ? msg(`\n透明を使う文書は、${std.label} では出せません (透明をフラット化する処理が無いため)。PDF/X-4 を使ってください`, `\nDocuments that use transparency cannot be written as ${std.label} (transparency flattening is not supported). Use PDF/X-4`)
          : '';
    const reached = limitHint(true);
    throw new KumioriPdfError('pdfx/not-conforming', msg(`${std.label} の要件に合わないので、${std.label} の PDF にできません:\n${shown}${more}${hint}${reached}`, `The output does not meet the ${std.label} requirements, so it cannot be written as ${std.label}:\n${shown}${more}${hint}${reached}`));
  }
}

/**
 * 要件に合わないエラーに添える、この呼び出しで当たった上限 (CallContext.limitsReached)。上限に当たると、エラーで止まるので
 * 上限の診断 (limit/reached) が出ない。PDF/X では、上限 (imagePixelsTotal など) で画素に戻せず CMYK に直せなかった画像は、
 * ふつうの埋め込み (DeviceRGB) になり、要件のエラーは「使えない色空間 DeviceRGB」としか出ないので、上限と上げ方をここに書く (pdfx: PDF/X のエラーか。
 * そのときは DeviceRGB になる訳も書く)。PDF/A のエラーにも、当たった上限を書く
 */
function limitHint(pdfx: boolean): string {
  const names = [...(thisCall()?.limitsReached ?? [])].sort() as LimitName[];
  if (!names.length) return '';
  return names
    .map((name) => {
      const value = limits()[name];
      return msg(
        `\nこの呼び出しで上限 ${name} (${value}) に当たりました。上限のために要件に合わない所が残ったかもしれません${pdfx ? ' (上限で CMYK に直せなかった画像は DeviceRGB で埋め込まれます)' : ''}。上げるには、API の limits.${name}、コマンドの --limit ${name}=<値>`,
        `\nThis call reached the limit ${name} (${value}); some of the problems may be caused by the limit${pdfx ? ' (images that could not be converted to CMYK because of the limit are embedded as DeviceRGB)' : ''}. To raise it, use limits.${name} in the API or --limit ${name}=<value> on the command line`,
      );
    })
    .join('');
}

/**
 * 書き出した PDF を読み直して、PDF/A の決まりに合うかを調べる (pdfaVerify.ts)。合わなければ、規格の印の付いた PDF を返さずに誤りとして投げる。
 * withX は PDF/X と合わせたか (CMYK の出力意図)
 */
async function verifyStandardA(bytes: Uint8Array, pdfa: PdfA, withX: boolean) {
  const problems = rejoin(thisCall(), await verifyPdfA(bytes, pdfa.part));
  if (!problems.length) return;
  const shown = problems.slice(0, 10).map((p) => `  - ${p}`).join('\n');
  const more = problems.length > 10 ? msg(`\n  ほか ${problems.length - 10} 件`, `\n  and ${problems.length - 10} more`) : '';
  // RGB の出力意図 (PDF/A だけ) で、RGB に直せない CMYK (CMYK の JPEG など) が残ったとき: PDF/X と CMYK の ICC プロファイルを合わせれば、CMYK のまま出せる
  const cmyk = !withX && problems.some((p) => /DeviceCMYK|\(k\)|\(K\)/.test(p));
  const hint = cmyk
    ? msg(
        `\nRGB の出力インテント (sRGB) の ${pdfa.label} では、CMYK の画像 (CMYK の JPEG など) を使えません (色の値・特色は RGB に直しますが、CMYK の画像は直せません)。PDF/X と合わせ、CMYK の ICC プロファイルを渡してください (コマンドなら --pdfx x4 --output-profile <ICC>)`,
        `\n${pdfa.label} with an RGB (sRGB) output intent cannot use CMYK images (such as CMYK JPEGs; color values and spot colors are converted to RGB, but CMYK images are not). Combine it with PDF/X and pass a CMYK ICC profile (on the command line: --pdfx x4 --output-profile <ICC>)`,
      )
    : '';
  const reached = limitHint(false);
  throw new KumioriPdfError('pdfa/not-conforming', msg(`${pdfa.label} の要件に合わないので、${pdfa.label} の PDF にできません:\n${shown}${more}${hint}${reached}`, `The output does not meet the ${pdfa.label} requirements, so it cannot be written as ${pdfa.label}:\n${shown}${more}${hint}${reached}`));
}

/**
 * SVG の text を、読み込み済みの書体の字形の輪郭にする (書体を埋め込まずにベクタで描ける)。
 * font-family は並びの最初の読み込み済みのもの (無ければ既定の書体)。字ごとに、字形を持つ書体へ切り替える
 */
/**
 * SVG の style の @font-face に埋め込んだ書体 (src が data: の URI の TrueType・OpenType) を、その font-family の名前で読み込む。
 * SVG の text は、この書体の輪郭で描く (無ければ読み込み済みの書体で描く)
 */
/** SVG の @font-face で登録した書体の、ファミリー名と太さ・傾き (同じ書体を 2 度登録しない。文書の書体と同じ名前は、文書の書体を使う) */
const SVG_FACES = new WeakMap<FontManager, Set<string>>();
export async function registerSvgFonts(fonts: FontManager, svg: string) {
  let done = SVG_FACES.get(fonts);
  if (!done) SVG_FACES.set(fonts, (done = new Set()));
  for (const m of svg.matchAll(/@font-face[\t\n\f\r ]*\{([^{}]*)\}/gi)) {
    // CSS の文字列の中の「\ + 改行」は、行の続き (改行を取り除く)
    const body = m[1].replace(/\\\r?\n/g, '');
    const fam = trimCss(/font-family[\t\n\f\r ]*:[\t\n\f\r ]*(['"]?)([^;'"]+)\1/i.exec(body)?.[2] ?? '') || undefined;
    const data = /url\([\t\n\f\r ]*(['"]?)data:[^;,]*(?:;[^;,]*)*;base64,([A-Za-z0-9+/=\t\n\f\r ]+)\1[\t\n\f\r ]*\)/i.exec(body)?.[2];
    if (!fam || !data) continue;
    // font-weight・font-style の記述子 (CSS Fonts 4 §4.4・§4.3): 太さ (bold は 700。範囲は最初の値) と、斜体・斜めの書体
    const fw = trimCss(/font-weight[\t\n\f\r ]*:[\t\n\f\r ]*([^;]+)/i.exec(body)?.[1] ?? '').split(/[\t\n\f\r ]+/)[0];
    const weight = fw === 'bold' ? 700 : fw && /^\d+$/.test(fw) ? Math.min(1000, Math.max(1, parseInt(fw, 10))) : 400;
    const fs = trimCss(/font-style[\t\n\f\r ]*:[\t\n\f\r ]*([^;]+)/i.exec(body)?.[1] ?? '');
    const style = fs === 'italic' ? ('italic' as const) : fs && /^oblique\b/.test(fs) ? ('oblique' as const) : undefined;
    const key = `${fam}\0${weight}\0${style ?? ''}`;
    if (done.has(key) || (fonts.has(fam) && ![...done].some((k) => k.startsWith(`${fam}\0`)))) continue;
    done.add(key);
    try {
      const bytes = fromBase64(data);
      rejoin(thisCall(), await fonts.registerBuffer(fam, weight, bytes.buffer, false, undefined, style ? { style } : undefined));
    } catch {
      // 読めない書体は使わない (読み込み済みの書体で描く)
    }
  }
}

/**
 * 文書の言語の符号を、SVG の systemLanguage と照らす言語タグ (BCP 47。RFC 5646 §2.2.1: 2 字の符号のある言語は 2 字) にする。
 * XSL-FO の language は ISO 639-2 の 3 字でもよいので、3 字の符号を 2 字に直す (languageTag.ts の primaryLanguage)
 */
export function svgLanguageTag(lang: string): string {
  const [base, ...rest] = trimCss(lang).replace(/_/g, '-').split('-');
  return [primaryLanguage(base), ...rest].join('-');
}

/** SVG の祖先の要素の名前を、組む文書の入れ物の名前にする。HTML の構文で特別に読まれる名前 (svg・a・image など) は div にする */
const FOREIGN_WRAPPERS = new Set(['g', 'switch', 'symbol', 'marker', 'pattern', 'mask', 'clippath', 'foreignobject']);

/**
 * SVG の foreignObject の中身 (文書の順) を、typeset で組んで、SVG の図形 (foreignObject の中の座標。CSS px) にする。組めなかったものは undefined。
 * 中身は、解析した SVG の木から取り (svg.ts の foreignObjectContexts。字の上で探すと、注釈の中の字や入れ子で食い違う)、
 * SVG の <style> の規則と、SVG の祖先から受け継ぐ書式を付けて組む (SVG 2 §23.2: 中身は SVG の文書の中の要素としてスタイルが当たり、
 * 祖先から受け継ぐ。CSS 2.1 §6.2)。祖先は同じ id・class・style の入れ物にし (「#id p」の形の選択子が中身に合うように)、
 * display: contents (CSS Display 3 §2.5。箱を作らず、受け継ぐだけ) にする。
 * 中身が foreignObject の枠の外に全部出て何も描かれないときは、警告して、文字だけの近似 (svg.ts の foreignText) にする。
 * 入れ子の foreignObject (組んだ foreignObject の中のもの) は組まない: 外側を組んだ図形を置くと、parseSvg は中を訪ねない
 * (中の SVG は、外側の組版が描く)。入れ子も組むと、64 段の入れ子 (中に表 1000 個。48KB) で、同じ中身を 64 回組んで 50 秒かかった
 */
async function typesetForeignObjects(
  svg: string,
  xml: (text: string) => XmlNode,
  typeset: NonNullable<PdfRenderOptions['typesetForeign']>,
  fonts: FontManager,
  assets: AssetStore | undefined,
  svgDoc: ((bytes: Uint8Array) => SvgDoc | null) | undefined,
  warn: (d: Diagnostic) => void,
  parseOpts: { languages?: string[]; resource?: (href: string) => string | undefined },
): Promise<Array<SvgShape[] | undefined>> {
  const out: Array<SvgShape[] | undefined> = [];
  // foreignObject の無い SVG は、解析し直さない (foreignObjectContexts は SVG をもう 1 度解析して訪ねる)
  if (!/foreignObject/i.test(svg)) return out;
  const attr = (t: string) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const contexts = foreignObjectContexts(svg, xml, parseOpts);
  for (let i = 0; i < Math.min(contexts.length, 64); i++) {
    const c = contexts[i];
    if (!c) {
      out.push(undefined);
      continue;
    }
    // 祖先の入れ物 (外から順。最後が foreignObject。受け継ぐ書式は、foreignObject の入れ物に書く)
    let open = '';
    let close = '';
    c.ancestors.forEach((a, k) => {
      const name = FOREIGN_WRAPPERS.has(a.name) ? a.name : 'div';
      const last = k === c.ancestors.length - 1;
      const style = [(a.style === undefined ? undefined : trimCss(a.style).replace(/;?[\t\n\f\r ]*$/, '')), last ? c.inherited : '', 'display:contents!important'].filter(Boolean).join(';');
      open += `<${name}${a.id ? ` id="${attr(a.id)}"` : ''}${a.className ? ` class="${attr(a.className)}"` : ''} style="${attr(style)}">`;
      close = `</${name}>${close}`;
    });
    try {
      const sheet = rejoin(thisCall(), await typeset(open + c.content + close, c.width, c.height, { css: c.css.replace(/<\/(style)/gi, '<\\/$1') }));
      const shapes = sheet ? sheetToSvgShapes(sheet, fonts, assets, svgDoc) : undefined;
      // 中身に字があるのに、組んだ結果が枠の中に何も描かない (枠の外に出た・組めずに落ちた) ときは、黙って消さずに知らせて、
      // 文字だけの近似にする (Mermaid のラベルの <span><p>…</p></span> の形など)。
      // 下のタグを外す置き換えは、空白でない文字が残るかを見るだけで、結果を HTML として出さない (サニタイズではない)
      if (shapes && !shapesMeet(shapes, c.width, c.height) && /[^\t\n\f\r ]/.test(stripTagsForTextCheck(c.content))) {
        warn(
          diag('pdf/foreign-object-approximated', msg(
            `SVG の foreignObject の中身を組んだものが、枠 (幅 ${+c.width.toFixed(2)}・高さ ${+c.height.toFixed(2)}) の中に何も描画されないので、文字だけを近似して描画します`,
            `The typeset content of an SVG foreignObject draws nothing inside its box (width ${+c.width.toFixed(2)}, height ${+c.height.toFixed(2)}); only its text is drawn, approximately`,
          )),
        );
        out.push(undefined);
        continue;
      }
      out.push(shapes);
    } catch {
      out.push(undefined);
    }
  }
  return out;
}

/**
 * ページの SVG・PNG の書き出し (svgRenderer.ts・pageRaster.ts) の、SVG の画像の foreignObject の中身を組んだ図形 (文書の順)。
 * PDF の toVectors と同じ組み方 (typesetForeignObjects)。中身の画像の SVG も、PDF と同じく図形にする
 */
export function foreignObjectShapes(
  svg: string,
  xml: (text: string) => XmlNode,
  typeset: NonNullable<PdfRenderOptions['typesetForeign']>,
  fonts: FontManager,
  assets: AssetStore | undefined,
  warn: (d: Diagnostic) => void,
  parseOpts: { languages?: string[]; resource?: (href: string) => string | undefined },
): Promise<Array<SvgShape[] | undefined>> {
  const svgDoc = (b: Uint8Array) =>
    parseSvg(new TextDecoder().decode(b), xml, { outline: svgOutliner(fonts, false), approximateFilters: true, rasterFilter });
  return typesetForeignObjects(svg, xml, typeset, fonts, assets, svgDoc, warn, parseOpts);
}

/** 図形の並び (グループの中も) の外接矩形が、(0, 0)〜(w, h) の枠と重なるか */
function shapesMeet(shapes: SvgShape[], w: number, h: number): boolean {
  let hit = false;
  eachSvgShape(shapes, (sh) => {
    if (hit) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const pt = (x: number, y: number) => {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    };
    for (const g of shapeSegs(sh)) if (g.op !== 'Z') pt(g.x, g.y);
    if (sh.image) {
      const m = sh.image.matrix;
      for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) pt(m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]);
    }
    if (x0 < w && x1 > 0 && y0 < h && y1 > 0) hit = true;
  });
  return hit;
}

/** 組んだページを、SVG の図形 (CSS px の座標。y は下向き) にする (paint.ts の描き手として描く) */
export function sheetToSvgShapes(sheet: SheetArea, fonts: FontManager, assets?: AssetStore, svgDoc?: (bytes: Uint8Array) => SvgDoc | null): SvgShape[] {
  const p = new SvgShapePainter([4 / 3, 0, 0, 4 / 3, 0, 0], fonts, assets, svgDoc);
  paintSheet(sheet, p);
  return p.shapes;
}

/**
 * paint.ts の描き手の決まりで、描くものを SVG の図形の並びにする (foreignObject の中身を、組版の結果のとおりに描くため)。
 * 座標は、ページの座標 (pt) に base を掛けたもの。字は書体の字形の輪郭 (斜体の傾き・太字の重ね・回転も)、画像は PNG・JPEG
 */
class SvgShapePainter implements Painter {
  /** 字の影 (text-shadow) の形: 字の輪郭 (glyphOutline.ts) */
  glyphOutline(g: GlyphArea, x: number, y: number): PathSeg[] {
    return glyphAreaOutline(this.fonts, g, x, y);
  }
  shapes: SvgShape[] = [];
  private m: Matrix;
  private clips: SvgShape['clips'] = [];
  private saved: Array<NonNullable<SvgShape['clips']>> = [];
  constructor(
    base: Matrix,
    private fonts: FontManager,
    private assets?: AssetStore,
    /** SVG の画像を図形にする (数式を描いた SVG など)。無ければ SVG の画像は描かない */
    private svgDoc?: (bytes: Uint8Array) => SvgDoc | null,
    /** 初めから掛かっている切り抜き (ページの座標。透明を平らにする処理が、描いた物を図形にするとき) */
    clips?: SvgShape['clips'],
  ) {
    this.m = base;
    if (clips?.length) this.clips = [...clips];
  }
  private base(): Omit<SvgShape, 'segs'> {
    return { evenOdd: false, strokeWidth: 0, lineCap: 0, lineJoin: 0, fillOpacity: 1, strokeOpacity: 1, ...(this.clips?.length ? { clips: [...this.clips] } : {}) };
  }
  private color(css: string): string | undefined {
    if (!css || css === 'transparent' || css === 'none') return undefined;
    try {
      const c = parseColor(css);
      if (c.mode !== 'rgb') return css;
      const h = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0');
      return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
    } catch {
      return undefined;
    }
  }
  private scale() {
    return Math.sqrt(Math.abs(this.m[0] * this.m[3] - this.m[1] * this.m[2]));
  }
  fillRect(x: number, y: number, w: number, h: number, color: string) {
    this.fillPath([{ op: 'M', x, y }, { op: 'L', x: x + w, y }, { op: 'L', x: x + w, y: y + h }, { op: 'L', x, y: y + h }, { op: 'Z' }], color);
  }
  fillPath(path: PathSeg[], color: string, evenOdd?: boolean, opacity = 1) {
    const fill = this.color(color);
    if (!fill) return;
    this.shapes.push({ ...this.base(), segs: transformSegs(path, this.m), fill, evenOdd: !!evenOdd, fillOpacity: opacity * alphaOf(color) });
  }
  strokePath(path: PathSeg[], width: number, color: string, dash?: [number, number]) {
    const stroke = this.color(color);
    if (!stroke) return;
    const k = this.scale();
    this.shapes.push({ ...this.base(), segs: transformSegs(path, this.m), stroke, strokeWidth: width * k, strokeOpacity: alphaOf(color), ...(dash ? { dash: dash.map((d) => d * k) } : {}) });
  }
  strokeLine(l: Line, width: number, color = '#000000') {
    this.strokePath([{ op: 'M', x: l.x1, y: l.y1 }, { op: 'L', x: l.x2, y: l.y2 }], width, color);
  }
  /**
   * 色つきの字形の字 (COLR・SVG・CBDT・sbix の表の絵のある字) を、絵の図形にする (透明を平らにする出力が、画素にするため)。
   * 図形にできない命令 (扇形のグラデーション・repeat と reflect の延ばし方・src-over でない重ね方・線のグラデーション) を含む字は false
   * (図形を足さない)。色つきの表を持たない書体・絵の無い字形だけの字も false
   */
  colorGlyph(g: GlyphArea, x: number, y: number): boolean {
    const font = this.fonts.get(g.fontFamily, g.fontWeight);
    const cf = font && colorFontOf(font);
    if (!cf || !PdfColorGlyphs.drawsInColor(this.fonts, g)) return false;
    const glyphs = areaGlyphs(g, font);
    const pc = parseColor(g.color);
    const fg: [number, number, number] = pc.mode === 'rgb' ? [pc.r, pc.g, pc.b] : [(1 - pc.c) * (1 - pc.k), (1 - pc.m) * (1 - pc.k), (1 - pc.y) * (1 - pc.k)];
    const fgA = alphaOf(g.color);
    const phi = (-g.rotation * Math.PI) / 180;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const t = mul(this.m, [g.scaleX * cos, -g.scaleX * sin, -((g.italic ? g.scaleX * cos * ITALIC_SLANT : 0) - sin), (g.italic ? g.scaleX * sin * ITALIC_SLANT : 0) + cos, x + g.baselineX, y + g.baselineY]);
    const k = g.fontSize / cf.unitsPerEm;
    const hex = (c: [number, number, number]) => `#${c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
    const ref = (c: { rgb: [number, number, number] | null; a: number }) => ({ color: hex(c.rgb ?? fg), opacity: c.a * (c.rgb ? 1 : fgA) });
    const out: SvgShape[] = [];
    const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    const gradient = (fill: ColorFill, m: Matrix): SvgShape['fillPaint'] | null => {
      if (fill.kind === 'solid' || fill.kind === 'sweep' || fill.extend !== 0) return null;
      const stops = fill.stops.map((st) => {
        const r = ref(st.color);
        return { offset: st.offset, color: r.color, ...(r.opacity < 1 ? { opacity: r.opacity } : {}) };
      });
      return fill.kind === 'linear'
        ? { kind: 'linear', coords: [fill.x0, fill.y0, fill.x1, fill.y1], stops, matrix: m as [number, number, number, number, number, number] }
        : { kind: 'radial', coords: [fill.x0, fill.y0, fill.r0, fill.x1, fill.y1, fill.r1], stops, matrix: m as [number, number, number, number, number, number] };
    };
    /** 塗りの図形を足す (塗りが図形にできなければ false) */
    const fillShape = (segs: Seg[], fill: ColorFill, m: Matrix, clips: SvgClip[], evenOdd: boolean): boolean => {
      const sh: SvgShape = { ...this.base(), segs: transformSegs(segs, m), evenOdd, ...(clips.length ? { clips: [...(this.clips ?? []), ...clips] } : {}) };
      if (fill.kind === 'solid') {
        const r = ref(fill.color);
        sh.fill = r.color;
        sh.fillOpacity = r.opacity;
      } else {
        const gp = gradient(fill, m);
        if (!gp) return false;
        sh.fillPaint = gp;
        sh.fill = '#000000';
      }
      out.push(sh);
      return true;
    };
    const run = (ops: readonly ColorOp[], m: Matrix, clips: SvgClip[], box: Seg[]): boolean => {
      for (const op of ops) {
        switch (op.op) {
          case 'fill':
            if (!fillShape(op.path, op.fill, m, clips, !!op.evenOdd)) return false;
            break;
          case 'paint':
            if (!fillShape(box, op.fill, m, clips, false)) return false;
            break;
          case 'clip':
            if (!run(op.ops, m, [...clips, { segs: transformSegs(op.path, m), evenOdd: !!op.evenOdd }], box)) return false;
            break;
          case 'transform': {
            const inv = invert(op.m);
            if (!inv || !run(op.ops, mul(m, op.m), clips, transformSegs(box, inv))) return false;
            break;
          }
          case 'composite':
            // src-over だけ (後ろの物の上に、ふつうに重ねる)。ほかの重ね方は、図形の重ね方で表せない
            if (op.mode !== COMPOSITE.SRC_OVER || !run(op.backdrop, m, clips, box) || !run(op.source, m, clips, box)) return false;
            break;
          case 'image':
            out.push({ ...this.base(), ...(clips.length ? { clips: [...(this.clips ?? []), ...clips] } : {}), segs: [], image: { kind: op.kind === 'png' ? 'png' : 'jpeg', bytes: op.data, matrix: mul(m, [op.w, 0, 0, op.h, op.x, op.y]) as [number, number, number, number, number, number] } });
            break;
          case 'stroke': {
            if (op.fill.kind !== 'solid') return false;
            const r = ref(op.fill.color);
            const s = scaleOf(m);
            out.push({ ...this.base(), ...(clips.length ? { clips: [...(this.clips ?? []), ...clips] } : {}), segs: transformSegs(op.path, m), stroke: r.color, strokeOpacity: r.opacity, strokeWidth: op.width * s, lineCap: op.cap, lineJoin: op.join, miterLimit: op.miter, ...(op.dash ? { dash: op.dash.map((d) => d * s), dashOffset: (op.dashOffset ?? 0) * s } : {}) });
            break;
          }
        }
      }
      return true;
    };
    for (const gl of glyphs) {
      // 字形の単位 (y 上向き、原点は字形の原点) → ページの座標
      const m = mul(t, [k, 0, 0, -k, gl.u * k, -gl.v * k]);
      const cg = cf.glyph(gl.id, g.fontPalette);
      if (!cg) {
        // 絵の無い字形: 輪郭を文字の色で塗る (colorGlyphPdf.ts の codeOf と同じ)
        const ol = cf.outline(gl.id);
        if (ol.length) out.push({ ...this.base(), segs: transformSegs(ol, m), fill: hex(fg), fillOpacity: fgA });
        continue;
      }
      const box = boxPath(cg.bbox);
      const clips: SvgClip[] = cg.clip ? [{ segs: transformSegs(box, m), evenOdd: false }] : [];
      if (!run(cg.ops, m, clips, box)) return false;
    }
    this.shapes.push(...out);
    return true;
  }
  drawGlyph(g: GlyphArea, x: number, y: number) {
    if (this.colorGlyph(g, x, y)) return;
    const fill = this.color(g.color);
    if (!fill) return;
    const ol = outlineText(this.fonts, g.text.replace(/\u00A0/g, ' '), g.fontFamily, g.fontWeight, g.fontSize, false, undefined, undefined, g.features);
    if (!ol) return;
    // pdfRenderer の drawGlyph の行列 (y 上向き) を、y 下向きの字の座標 → ページの座標に直したもの
    const phi = (-g.rotation * Math.PI) / 180;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const a = g.scaleX * cos;
    const b = g.scaleX * sin;
    const c = (g.italic ? g.scaleX * cos * ITALIC_SLANT : 0) - sin;
    const d = (g.italic ? g.scaleX * sin * ITALIC_SLANT : 0) + cos;
    const t = mul(this.m, [a, -b, -c, d, x + g.baselineX, y + g.baselineY]);
    const sh: SvgShape = { ...this.base(), segs: transformSegs(ol.segs, t), fill, fillOpacity: alphaOf(g.color), strokeOpacity: alphaOf(g.color) };
    // 疑似の太字は、字の色の線を重ねる (paint.ts の FAKE_BOLD)
    if (g.fakeBold) Object.assign(sh, { stroke: fill, strokeWidth: g.fontSize * FAKE_BOLD * this.scale(), lineJoin: 1 });
    // 縁取り (GlyphArea.textStroke): 指定の色と幅の線
    if (g.textStroke && g.textStroke.width > 0) Object.assign(sh, { stroke: this.color(g.textStroke.color) ?? fill, strokeWidth: g.textStroke.width * this.scale(), strokeOpacity: alphaOf(g.textStroke.color), lineJoin: 1 });
    this.shapes.push(sh);
  }
  drawImage(a: ImageArea, x: number, y: number) {
    const asset = this.assets?.get(a.src);
    if (asset?.bytes && asset.mime === 'image/svg+xml' && this.svgDoc) {
      // SVG の画像: viewBox を画像の枠に、縦横の比を保って中央に合わせる (preserveAspectRatio の既定。stretch なら引き伸ばす)
      const doc = this.svgDoc(asset.bytes);
      if (!doc) return;
      const [vx, vy, vw, vh] = doc.viewBox;
      let sx = a.width / vw;
      let sy = a.height / vh;
      let ox = x;
      let oy = y;
      if (!a.stretch && (doc.aspect?.align ?? 'xMidYMid') !== 'none') {
        const k = Math.min(sx, sy);
        ox += (a.width - vw * k) / 2;
        oy += (a.height - vh * k) / 2;
        sx = sy = k;
      }
      const t = mul(this.m, [sx, 0, 0, sy, ox - vx * sx, oy - vy * sy]);
      // 同じ切り抜きは同じ 1 つに写す (描くときに、続く図形の切り抜きを 1 度だけ書けるように。svg.ts の clipRuns)
      const memo = new Map<SvgClip, SvgClip>();
      for (const sh of doc.shapes) {
        const x = transformShape(sh, t, 1, memo);
        this.shapes.push(this.clips?.length ? { ...x, clips: [...this.clips, ...(x.clips ?? [])] } : x);
      }
      return;
    }
    if (!asset?.bytes || (asset.mime !== 'image/png' && asset.mime !== 'image/jpeg')) return;
    this.shapes.push({ ...this.base(), segs: [], image: { kind: asset.mime === 'image/png' ? 'png' : 'jpeg', bytes: asset.bytes, matrix: mul(this.m, [a.width, 0, 0, -a.height, x, y + a.height]) as [number, number, number, number, number, number] } });
  }
  transform(m: Matrix, draw: () => void) {
    const saved = this.m;
    this.m = mul(this.m, m);
    try {
      draw();
    } finally {
      this.m = saved;
    }
  }
  group(opacity: number, draw: () => void) {
    const saved = this.shapes;
    this.shapes = [];
    try {
      draw();
    } finally {
      const inner = this.shapes;
      this.shapes = saved;
      if (inner.length) this.shapes.push({ ...this.base(), segs: [], fillOpacity: opacity, strokeOpacity: opacity, group: { shapes: inner } });
    }
  }
  clipRect(r: Rect) {
    this.clipPath([{ op: 'M', x: r.x, y: r.y }, { op: 'L', x: r.x + r.width, y: r.y }, { op: 'L', x: r.x + r.width, y: r.y + r.height }, { op: 'L', x: r.x, y: r.y + r.height }, { op: 'Z' }]);
  }
  /** 字の形で切り抜く (background-clip: text): 字の輪郭で切り抜く (glyphOutline.ts) */
  clipGlyphs(glyphs: readonly ClipGlyph[]) {
    this.clipPath(clipGlyphsOutline(this.fonts, glyphs));
  }
  clipPath(path: PathSeg[], evenOdd?: boolean) {
    this.saved.push(this.clips ?? []);
    this.clips = [...(this.clips ?? []), { segs: transformSegs(path, this.m), evenOdd: !!evenOdd }];
  }
  restore() {
    this.clips = this.saved.pop() ?? [];
  }
}

/**
 * 縦書きの 1 字の輪郭 (SVG の writing-mode が縦のとき)。原点は字の枠の上端の中央 (中央の基線の上。CSS Writing Modes 3 §4.2: 縦書きの字は central の
 * 基線にそろう) で、y は下向き、advance は縦の送り。字を立てるか寝かせるか・縦書き用の字形は、本文の縦書きと同じ決め方 (jis.ts の verticalTreatment:
 * UAX #50 の Vertical_Orientation と text-orientation、書体の vert、Unicode の縦書き用字形)。立てる字の送りは 1em、寝かせる字は横の送り。
 * 書体の上の高さ・下の深さは、合わせて 1em になるように割り振る (CSS Inline 3 の付録 A.1)。字は輪郭で描く (PDF の文字にしない)
 */
function outlineVertical(fonts: FontManager, text: string, family: string | undefined, weight: number, size: number, uniqueNames: boolean, style: 'italic' | 'oblique' | undefined, orientation: 'mixed' | 'upright' | 'sideways', lazy = false) {
  const segs: Seg[] = [];
  let y = 0;
  let ascent: number | undefined;
  let descent: number | undefined;
  const drawn = [...text].filter((ch) => !SVG_IGNORABLE.test(ch));
  // 1 字だけのとき (svg.ts の縦書きの text は 1 字ずつ渡す) は、その字を PDF の文字として描けるように、字の並び (chars) と、
  // 字の座標 (基線の上の原点) → この字の枠の座標の行列 (glyphMatrix) を返し、輪郭は要るときに作る (横書きの字と同じ。SVG の text の多い文書で、
  // 輪郭の線分にメモリと時間を使い切らない)
  let one: { chars: TextChars; outline?: () => Seg[]; glyphMatrix: Matrix } | undefined;
  for (const ch of drawn) {
    const font = fonts.getForChar(family === undefined ? undefined : trimCss(family.split(',')[0].replace(/['"]/g, '')), weight, ch);
    const has = (c: string) => {
      try {
        return font.fk.hasGlyphForCodePoint(c.codePointAt(0)!);
      } catch {
        return false;
      }
    };
    const fontHasVert = ((font.fk as unknown as { availableFeatures?: string[] }).availableFeatures ?? []).includes('vert');
    const vt = verticalTreatment(ch, has, orientation, (c) => hasVertGlyph(font, c), fontHasVert);
    // 縦書き用の字形 (vert) は、字の並びに機能 (features) を付けて、PDF の文字にする所で同じ機能の字形を引く
    const asText = lazy && drawn.length === 1;
    const h = outlineText(fonts, vt.glyph, family, weight, size, uniqueNames, style, undefined, vt.features, asText);
    if (!h) return null;
    const a0 = font.ascent ?? 0.88;
    const d0 = font.descent ?? 0.12;
    const asc = a0 / (a0 + d0 || 1);
    const desc = 1 - asc;
    ascent ??= asc;
    descent ??= desc;
    let m: Matrix;
    let adv: number;
    if (vt.mode === 'upright') {
      // 立てる字: 横の送りの中央を中央の線に、字の枠の上端を y に
      m = [1, 0, 0, 1, -h.advance / 2 + vt.dx * size, y + asc * size + vt.dy * size];
      adv = size;
    } else {
      // 寝かせる字: 時計回りに 90 度回し、上の高さと下の深さの中ほどを中央の線に
      m = [0, 1, -1, 0, -((asc - desc) / 2) * size, y];
      adv = h.advance;
    }
    if (asText && h.chars?.length) {
      const mm = m;
      const glyphs = h.outline ?? (() => h.segs);
      one = { chars: h.chars, glyphMatrix: mm, outline: () => glyphs().map((g) => transformSeg(g, mm)) };
    } else for (const g of outlineSegsOf(h)) segs.push(transformSeg(g, m));
    y += adv;
  }
  const metrics = ascent !== undefined ? { ascent, descent } : {};
  if (one) {
    let made: Seg[] | undefined;
    const outline = one.outline!;
    return { segs: [], advance: y, chars: one.chars, glyphMatrix: one.glyphMatrix, outline: () => (made ??= outline()), ...metrics };
  }
  return { segs, advance: y, ...metrics };
}

/** 字の輪郭 (outlineText の返したもの。輪郭を後で作るものは、作って返す) */
const outlineSegsOf = (h: { segs: Seg[]; outline?: () => Seg[] }): Seg[] => (h.outline ? h.outline() : h.segs);
/** 線分 1 つを行列で写す */
function transformSeg(g: Seg, m: Matrix): Seg {
  if (g.op === 'Z') return g;
  const [x, y] = apply(m, g.x, g.y);
  if (g.op === 'C') {
    const [x1, y1] = apply(m, g.x1, g.y1);
    const [x2, y2] = apply(m, g.x2, g.y2);
    return { ...g, x1, y1, x2, y2, x, y };
  }
  return { ...g, x, y };
}

/**
 * 字に縦書き用の字形 (書体の vert) があるか (字を立てるとき、縦書き用の字形で描くか)。書体と字ごとに覚える
 * (字ごとに書体の組みを 2 回していたので、縦書きの SVG の text の多い文書で、時間の大半になった)
 */
const VERT_GLYPH = new WeakMap<object, Map<string, boolean>>();
function hasVertGlyph(font: ReturnType<FontManager['get']>, c: string): boolean {
  let m = VERT_GLYPH.get(font);
  if (!m) VERT_GLYPH.set(font, (m = new Map()));
  let v = m.get(c);
  if (v === undefined) {
    try {
      const plain = layoutOne(font.fk as never, c, false).glyphs as Array<{ id: number }>;
      const vert = layoutOne(font.fk as never, c, true).glyphs as Array<{ id: number }>;
      v = plain.length === 1 && vert.length === 1 && plain[0].id !== vert[0].id && vert[0].id !== 0;
    } catch {
      v = false;
    }
    m.set(c, v);
  }
  return v;
}

/** SVG の字のペアカーニング (字の大きさ 1em = unitsPerEm の座標で、a の後ろに b が続くときに足す量)。書体ごとに覚えておく */
/**
 * SVG の字で描かない字 (Default_Ignorable_Code_Point。ソフトハイフン U+00AD・ZWSP・ZWJ・異体字セレクタなど)。Unicode 標準 §5.21 (見える字形を
 * 出さず、送りも持たない)・CSS Text 3 §6.1 (改行しない所のソフトハイフンは見えない)。SVG の字は 1 字ずつ組むので、前後の字にかかる働きも無い。
 * 書体の組む処理 (fontkit の layout) にも渡さない: fontkit は字形を番号で覚え、最初に作ったときの符号位置を持ち続けるので、ハイフンと字形を
 * 分け合うソフトハイフンを先に組むと、その後の「-」も描かない字 (空白の字形・送り 0) と見なされて、同じ書体の「-」が消える
 */
const SVG_IGNORABLE = /^\p{Default_Ignorable_Code_Point}$/u;
const SVG_KERN = new WeakMap<object, Map<string, number>>();
function svgKern(font: ReturnType<FontManager['get']>, a: string, b: string): number {
  let m = SVG_KERN.get(font);
  if (!m) SVG_KERN.set(font, (m = new Map()));
  const key = a + '\u0000' + b;
  let v = m.get(key);
  if (v === undefined) {
    v = 0;
    try {
      const run = font.fk.layout(a + b, { kern: true, liga: false, clig: false } as never);
      if (run.glyphs.length === 2) v = run.positions[0].xAdvance - run.glyphs[0].advanceWidth;
    } catch {
      v = 0;
    }
    m.set(key, v);
  }
  return v;
}

/**
 * PDF に描く SVG の字の輪郭 (outlineText)。PDF の文字として描ける字は、輪郭を後で作る (lazy。SvgShape.text の outline)
 */
function svgOutliner(fonts: FontManager, uniqueNames: boolean): TextOutliner {
  return (t, fam, w, size, style, vertical) => outlineText(fonts, t, fam, w, size, uniqueNames, style, vertical, undefined, true);
}

/**
 * SVG の文字 (font-family・太さ・大きさ) を描くときの送りの幅 (px)。SVG の文字を描く outlineText と同じ書体の選び方で測る
 * (本体の外の画像の形式が、文字の折り返しなどを描く書体に合わせる: imageFormats.ts の measureText)
 */
export function svgTextWidth(fonts: FontManager, text: string, family: string | undefined, weight: number, size: number, uniqueNames = false): number | undefined {
  // 送りの幅だけを使うので、輪郭は作らない (lazy。PDF の文字にできない字は、輪郭を作る)
  return outlineText(fonts, text, family, weight, size, uniqueNames, undefined, undefined, undefined, true)?.advance;
}

/**
 * SVG の字の輪郭。style (font-style の italic・oblique) は、斜体・斜めの書体があればその書体で (CSS Fonts 4 §5.2 の照合。書体の名前に傾きの印を付けて引く)、
 * 無ければ立体を傾けて描く (§2.4。傾きは本文の字と同じ ITALIC_SLANT)。傾けた字は、PDF の文字ではなく輪郭で描く (chars を返さない)。
 * 返す ascent・descent は、字の大きさに対する書体の上の高さ・下の深さ (dominant-baseline の基線を求めるため。最初の字の書体)
 */
export function outlineText(
  fonts: FontManager,
  text: string,
  family: string | undefined,
  weight: number,
  size: number,
  uniqueNames = false,
  style?: 'italic' | 'oblique',
  vertical?: 'mixed' | 'upright' | 'sideways',
  features?: string[],
  lazy = false,
): { segs: Seg[]; advance: number; chars?: TextChars; glyphMatrix?: Matrix; outline?: () => Seg[]; ascent?: number; descent?: number } | null {
  if (vertical) return outlineVertical(fonts, text, family, weight, size, uniqueNames, style, vertical, lazy);
  const names = family?.split(',').map((f) => trimCss(f.replace(/['"]/g, ''))) ?? [];
  // アンテナハウス互換: ファミリー名の前に、PostScript 名・完全な名前で探す (見つかれば、その書体の太さで描く)
  const unique = uniqueNames ? names.map((f) => (fonts.has(f) ? undefined : fonts.uniqueName(f))).find(Boolean) : undefined;
  if (unique && !names.some((f) => fonts.has(f))) return outlineText(fonts, text, unique.family, unique.weight, size, false, style, undefined, features, lazy);
  // 読み込んでいない書体の名前なら、ゴシック系 (gothic・sans など) は和文のゴシック、それ以外は既定の書体 (明朝) で描く
  // Courier・等幅の名前は、字幅が Courier New と同じ Cousine (読み込んであれば)。等幅の総称の書体を差し替えたとき (genericFonts の monospace) は、
  // monospace の名前はその書体
  const monoLatin = fonts.latinFallbackOf(MONO_GENERIC);
  const fam =
    names.find((f) => fonts.has(f)) ??
    (monoLatin && names.some((f) => /monospace/i.test(f)) && fonts.has(monoLatin) ? monoLatin : undefined) ??
    (names.some((f) => /courier|monospace/i.test(f)) && fonts.has('Cousine') ? 'Cousine' : undefined) ??
    (names.some((f) => /gothic|ゴシック|sans|arial|helvetica|meiryo|メイリオ/i.test(f)) && fonts.has(SANS) ? SANS : undefined);
  // 読み込んでいない書体の名前が太字を表すなら (CourierNewPS-BoldMT など)、代わりの書体も太字にする
  if (!names.some((f) => fonts.has(f)) && weight < 700 && names.some((f) => /bold|black|heavy/i.test(f))) weight = 700;
  // 字形と置く所 (輪郭は、全部の字を見てから作る。PDF の文字として描けて、輪郭を後で作ってよい (lazy) ときは、読まれたときに作る)
  const placed: Array<{ glyph: unknown; ox: number; oy: number; k: number; skew: number }> = [];
  // PDF の文字として描くための字の並び (1 字が 1 つの字形になるときだけ)
  let chars: TextChars | undefined = [];
  let x = 0;
  let prev: { ch: string; font: ReturnType<FontManager['get']> } | undefined;
  // 斜体: italic は ital、oblique は slnt (CSS Fonts 4 §2.4 の oblique の既定の角度 14deg) の印を名前に付けて引く
  const styled = style && fam !== undefined ? fam + variationSuffix(style === 'italic' ? { ital: true } : { slnt: 14 }) : fam;
  let synth = false;
  let ascent: number | undefined;
  let descent: number | undefined;
  for (const ch of text) {
    if (SVG_IGNORABLE.test(ch)) continue;
    const font = fonts.getForChar(styled, weight, ch);
    if (ascent === undefined && font.ascent !== undefined && font.descent !== undefined) {
      ascent = font.ascent;
      descent = font.descent;
    }
    // 書体そのものが傾いていない (斜体の書体が無い) なら、立体を傾ける
    const slanted = !!(font.instanceOf?.slanted || (font.instanceOf?.master ?? font).style);
    const skew = style && !slanted ? ITALIC_SLANT : 0;
    if (skew) synth = true;
    const run = layoutOne(font.fk as never, ch, !!features?.includes('vert'));
    const k = size / font.unitsPerEm;
    // 同じ書体の字が続くときは、書体のペアカーニングを前の字の送りに足す (font-kerning の既定 auto。ブラウザと同じく欧文にかける)
    if (prev && prev.font === font) x += svgKern(font, prev.ch, ch) * k;
    prev = { ch, font };
    if (run.glyphs.length === 1 && chars && !run.positions[0].xOffset && !run.positions[0].yOffset) chars.push({ ch, font: font.key, x, ...(features?.includes('vert') ? { features: ['vert'] } : {}) });
    else chars = undefined;
    for (let g = 0; g < run.glyphs.length; g++) {
      placed.push({ glyph: run.glyphs[g], ox: x + run.positions[g].xOffset * k, oy: -run.positions[g].yOffset * k, k, skew });
      x += run.positions[g].xAdvance * k;
    }
  }
  const metrics = ascent !== undefined ? { ascent, descent } : {};
  // PDF の文字として描ける字 (chars) は、輪郭を読まれたときに作る (lazy のとき。SVG の text の多い文書で、使わない輪郭の線分にメモリを使い切っていた)
  if (lazy && chars?.length && !synth) {
    let made: Seg[] | undefined;
    return { segs: [], advance: x, chars, outline: () => (made ??= glyphSegs(placed)), ...metrics };
  }
  return { segs: glyphSegs(placed), advance: x, ...(chars?.length && !synth ? { chars } : {}), ...metrics };
}

/**
 * 1 字を組んだ字形と位置 (カーニング・合字なし。vert は縦書きの字形)。書体と字ごとに覚える: SVG の text の字は 1 字ずつ組むので、
 * 同じ字を何度も組み直していた (fontkit の組みの下ごしらえは 1 回ごとに重い。5 万行のラベルの図で、時間の大半)
 */
type OneRun = { glyphs: unknown[]; positions: Array<{ xAdvance: number; xOffset: number; yOffset: number }> };
const oneRuns = new WeakMap<object, Map<string, OneRun>>();
function layoutOne(fk: { layout(text: string, features?: never): OneRun }, ch: string, vert: boolean): OneRun {
  let m = oneRuns.get(fk);
  if (!m) oneRuns.set(fk, (m = new Map()));
  const key = vert ? `v${ch}` : ch;
  let r = m.get(key);
  if (!r) {
    const run = fk.layout(ch, { kern: false, liga: false, ...(vert ? { vert: true } : {}) } as never);
    m.set(key, (r = { glyphs: run.glyphs, positions: run.positions.map((p) => ({ xAdvance: p.xAdvance, xOffset: p.xOffset, yOffset: p.yOffset })) }));
  }
  return r;
}

/** 置いた字形の輪郭 (outlineText の字の座標: 原点は基線の始点、y は下向き)。skew は、斜体を作るときの傾き */
function glyphSegs(placed: ReadonlyArray<{ glyph: unknown; ox: number; oy: number; k: number; skew: number }>): Seg[] {
  const segs: Seg[] = [];
  for (const { glyph, ox, oy, k, skew } of placed) {
    // 傾けるときは、基線からの高さに比例して右へずらす (y は下向きなので、上の点ほど y が負)
    const P = (px: number, py: number) => [ox + px * k + (py * k - oy) * skew, oy - py * k] as const;
    let cx = 0;
    let cy = 0;
    for (const c of (glyph as { path: { commands: Array<{ command: string; args: number[] }> } }).path.commands) {
      const a = c.args;
      if (c.command === 'moveTo' || c.command === 'lineTo') {
        const [px, py] = P(a[0], a[1]);
        segs.push({ op: c.command === 'moveTo' ? 'M' : 'L', x: px, y: py });
        [cx, cy] = [a[0], a[1]];
      } else if (c.command === 'quadraticCurveTo') {
        // 2 次ベジェを 3 次に
        const [qx, qy, ex, ey] = a;
        const [x1, y1] = P(cx + ((qx - cx) * 2) / 3, cy + ((qy - cy) * 2) / 3);
        const [x2, y2] = P(ex + ((qx - ex) * 2) / 3, ey + ((qy - ey) * 2) / 3);
        const [x3, y3] = P(ex, ey);
        segs.push({ op: 'C', x1, y1, x2, y2, x: x3, y: y3 });
        [cx, cy] = [ex, ey];
      } else if (c.command === 'bezierCurveTo') {
        const [x1, y1] = P(a[0], a[1]);
        const [x2, y2] = P(a[2], a[3]);
        const [x3, y3] = P(a[4], a[5]);
        segs.push({ op: 'C', x1, y1, x2, y2, x: x3, y: y3 });
        [cx, cy] = [a[4], a[5]];
      } else if (c.command === 'closePath') segs.push({ op: 'Z' });
    }
  }
  return segs;
}

/**
 * フォームの欄 (axf:form-field) を、PDF の AcroForm の欄にする (pdfForm.ts)。
 * 欄の背景・枠は Kumiori が描くので、欄自身は透明・枠なし。表示の書体は、欧文だけなら Helvetica、それ以外は埋め込み済みの書体
 */
/**
 * フォームの欄 (AcroForm) を作る。タグ付き PDF では、欄の注釈 (Widget) を Form の構造の節に入れ、欄に説明 (TU) を付ける
 * (ISO 32000-1 §14.8.4.5 の Form・§12.7.3.1 の TU、ISO 14289-1 §7.18.4・§7.18.1)。embedded なら、欄の文字の見た目を
 * 埋め込んだ書体で描く (PDF/UA-1 は、埋め込んでいない書体 (Helvetica) を使えない。§7.21.4.1)
 */
async function addFormFields(pdf: PDFDocument, painters: PdfPainter[], textFont: (text: string) => PdfFont | undefined, submitAllowed: (url: string) => boolean = () => true, warn: (d: Diagnostic) => void = (d) => console.warn(d.message), tagger?: PdfTagger, embedded = false, imageOf: (src: string) => PdfImage | undefined = () => undefined, pageNumberOf: (k: number) => number | undefined = (k) => k + 1) {
  const all = painters.flatMap((p, k) => p.marks.filter((m) => m.form).map((m) => ({ ...m, page: k })));
  if (!all.length) return;
  const form = PdfForm.of(pdf);
  const pages = pdf.getPages();
  const helv = form.embedStandardFont('Helvetica');
  let dingbats: FormFont | undefined;
  const latin = (t: string) => /^[\x20-\x7e]*$/.test(t);
  const used = new Set<string>();
  const unique = (name: string) => {
    let n = name;
    for (let k = 2; used.has(n); k++) n = `${name}_${k}`;
    used.add(n);
    return n;
  };
  const radios = new Map<string, RadioGroup>();
  for (const m of all) {
    // 名前にページ番号を付ける欄 (axf:field-name-suffix-page-number): 置かれたページのページ番号を、その書式で書いて付ける
    const pn = m.form!.nameSuffixPageNumber ? pageNumberOf(m.page) : undefined;
    const f = pn !== undefined ? { ...m.form!, name: m.form!.name + formatPageNumber(pn, m.form!.nameSuffixPageNumber) } : m.form!;
    const [x1, y1, x2, y2] = m.rect;
    const page = pages[m.page];
    const text = f.kind === 'button' ? (f.caption ?? '') : f.kind === 'text' ? (f.value ?? '') : (f.options ?? []).map((o) => o.label).join('');
    const font: FormFont = latin(text) && !embedded ? helv : (textFont(text) ?? helv);
    const tc = parseColor(f.color ?? '#000000');
    const opts = {
      x: x1,
      y: y1,
      width: x2 - x1,
      height: y2 - y1,
      borderWidth: 0,
      // 欄の背景・罫線は Kumiori がページに描くので、欄 (ウィジェット) の見た目には描かない
      backgroundColor: undefined,
      borderColor: undefined,
      textColor: tc.mode === 'rgb' ? rgb(tc.r, tc.g, tc.b) : tc.gray ? grayscale(1 - tc.k) : cmyk(tc.c, tc.m, tc.y, tc.k),
      font,
    };
    /** 作った欄 (タグ付き PDF の構造に入れる。radio は組) */
    let created: { acroField: { dict: PDFDict } } | undefined;
    try {
      if (f.kind === 'text') {
        const t = (created = form.createTextField(unique(f.name)));
        if (f.multiline) t.enableMultiline();
        if (f.password) t.enablePassword();
        if (f.noScroll) t.disableScrolling();
        if (f.textAlign && f.textAlign !== 'left') t.setAlignment(f.textAlign === 'center' ? 1 : 2);
        if (f.maxLength) t.setMaxLength(f.maxLength);
        if (f.value) t.setText(f.value);
        if (f.required) t.enableRequired();
        if (f.readOnly) t.enableReadOnly();
        t.addToPage(page, opts);
        if (typeof f.fontSize === 'number') t.setFontSize(f.fontSize);
        t.updateAppearances(font);
        if (f.fontSize === 'auto') autoFontSize(t.acroField);
      } else if (f.kind === 'checkbox') {
        const c = (created = form.createCheckBox(unique(f.name)));
        c.addToPage(page, opts);
        if (f.checked) c.check();
        if (!embedded) dingbats ??= form.embedStandardFont('ZapfDingbats');
        for (const w of c.acroField.getWidgets()) checkAppearance(pdf, w, f, dingbats, opts.textColor);
      } else if (f.kind === 'radio') {
        // 同じ名前の radio は 1 つの組
        let g = radios.get(f.name);
        if (!g) radios.set(f.name, (g = form.createRadioGroup(unique(f.name))));
        created = g;
        const value = f.value ?? `option${g.getOptions().length + 1}`;
        g.addOptionToPage(value, page, opts);
        if (f.checked) g.select(value);
        if (!embedded) dingbats ??= form.embedStandardFont('ZapfDingbats');
        const ws = g.acroField.getWidgets();
        checkAppearance(pdf, ws[ws.length - 1], f, dingbats, opts.textColor);
      } else if (f.kind === 'signature') {
        const sg = (created = form.createSignature(unique(f.name)));
        if (f.required) sg.enableRequired();
        if (f.readOnly) sg.enableReadOnly();
        sg.addToPage(page, opts);
      } else if (f.kind === 'listbox' || f.kind === 'combobox') {
        const labels = (f.options ?? []).map((o) => o.label);
        const sel = (f.options ?? []).filter((o) => o.selected).map((o) => o.label);
        if (f.kind === 'listbox') {
          const l = (created = form.createOptionList(unique(f.name)));
          l.addOptions(labels);
          if (f.multiple) l.enableMultiselect();
          if (sel.length) l.select(f.multiple ? sel : sel[0]);
          l.addToPage(page, opts);
          if (typeof f.fontSize === 'number') l.setFontSize(f.fontSize);
          l.updateAppearances(font);
          if (f.fontSize === 'auto') autoFontSize(l.acroField);
          exportValues(l.acroField.dict, f);
        } else {
          const d = (created = form.createDropdown(unique(f.name)));
          d.addOptions(labels);
          if (f.editable) d.enableEditing();
          d.select(sel[0] ?? labels[0] ?? '');
          d.addToPage(page, opts);
          if (typeof f.fontSize === 'number') d.setFontSize(f.fontSize);
          d.updateAppearances(font);
          if (f.fontSize === 'auto') autoFontSize(d.acroField);
          exportValues(d.acroField.dict, f);
        }
      } else {
        const b = (created = form.createButton(unique(f.name)));
        b.addToPage(f.caption ?? '', page, opts);
        // ボタンの注釈の既定の見た目 (pdf-lib と同じ) は灰色の背景を付けるので外す (背景は Kumiori がページに描く)
        for (const w of b.acroField.getWidgets()) w.getAppearanceCharacteristics()?.dict.delete(PDFName.of('BG'));
        if (typeof f.fontSize === 'number') b.setFontSize(f.fontSize);
        b.updateAppearances(font);
        if (f.fontSize === 'auto') autoFontSize(b.acroField);
        // 送信・取り消しの動作
        const action =
          f.action === 'submit' && f.submitUrl && submitAllowed(f.submitUrl)
            ? { S: 'SubmitForm', F: pdfUri(f.submitUrl), Flags: f.submitMethod === 'get' ? 12 : 4 } // 4: HTML の書式で送る、8: GET
            : f.action === 'reset'
              ? { S: 'ResetForm' }
              : undefined;
        if (action) for (const w of b.acroField.getWidgets()) w.dict.set(PDFName.of('A'), pdf.context.obj(action));
        const icon = f.icon ? imageOf(f.icon) : undefined;
        for (const w of b.acroField.getWidgets()) {
          if (icon) buttonIcon(pdf, w.dict, icon, f.buttonLayout ?? 'caption', typeof f.fontSize === 'number' ? f.fontSize : 12);
          buttonStates(pdf, w.dict);
        }
        // 書き出しの前に見た目を作り直して R・D を消さないように、作り直し済みの印を付ける
        form.markFieldAsClean(b.ref);
      }
      if (tagger && created) tagFormField(pdf, page, created.acroField.dict, m, tagger, f);
    } catch (e) {
      // 欄を作れない (書体に字が無いなど) ときは、見た目 (Kumiori が描いた枠) だけ残す
      warn(diag('pdf/form-field-failed', msg(`PDF: フォームフィールド「${f.name}」を作れません (${errorText(e)})。枠の見た目だけを残します`, `PDF: cannot create the form field "${f.name}" (${errorText(e)}); only its drawn frame is kept`), { field: f.name }));
    }
  }
}

/**
 * タグ付き PDF: 欄の説明 (TU。ISO 32000-1 §12.7.3.1。欄の説明か名前) を付け、このページに足した欄の注釈 (Widget) を、Form の構造の節に入れる
 * (§14.8.4.5 の Table 340。ISO 14289-1 §7.18.4)。注釈は、まだ構造に入れていない、このページの Widget のうち、欄の辞書を親 (か自分) に持つもの
 */
function tagFormField(pdf: PDFDocument, page: PDFPage, field: PDFDict, m: { tag?: PdfTag; seq?: number; page: number }, tagger: PdfTagger, f: FormField) {
  const ctx = pdf.context;
  if (!field.get(PDFName.of('TU'))) field.set(PDFName.of('TU'), PDFHexString.fromText(f.description || f.name));
  const annots = page.node.lookup(PDFName.of('Annots'));
  if (!(annots instanceof PDFArray)) return;
  for (const r of annots.asArray()) {
    if (!(r instanceof PDFRef) || tagger.hasAnnotation(r)) continue;
    const d = ctx.lookup(r);
    if (!(d instanceof PDFDict) || String(d.get(PDFName.of('Subtype'))) !== '/Widget') continue;
    const parent = d.get(PDFName.of('Parent'));
    if (d !== field && (!(parent instanceof PDFRef) || ctx.lookup(parent) !== field)) continue;
    tagger.annotation(m.tag, m.seq ?? 0, m.page, r, undefined, 'Form');
  }
}

/**
 * プッシュボタンの、指を乗せた時 (R) と押した時 (D) の見た目 (ISO 32000-2 §12.5.5: 外観の辞書 AP の N・R・D)。
 * 通常の見た目 (N) を下地の上に描く Form XObject にする: R は薄い灰色の下地、D は濃い灰色の下地で中身を右下へ 0.75pt ずらす
 * (押し込んだように見せる)。押した時の効果 H は P (Push。§12.5.6.19 Table 191)
 */
/**
 * ボタンのアイコン (axf:field-button-icon): 欄の注釈の MK に、アイコンの Form XObject (I) と並べ方 (TP) を書き (ISO 32000-2 §12.5.6.19 の表 192)、
 * 通常の見た目 (N) を、アイコンと、前のキャプションの見た目 (並べ方に合わせてずらす) を重ねたものにする。アイコンは、置き場に縦横の比を保って収め、中央に置く。
 * caption だけの並べ方では、アイコンを描かない (I と TP は書く)
 */
function buttonIcon(pdf: PDFDocument, widget: PDFDict, icon: PdfImage, layout: NonNullable<FormField['buttonLayout']>, fs: number) {
  const ctx = pdf.context;
  const ap = widget.lookup(PDFName.of('AP'));
  if (!(ap instanceof PDFDict)) return;
  const nRef = ap.get(PDFName.of('N'));
  const n = nRef instanceof PDFRef ? ctx.lookup(nRef) : undefined;
  const bbox = n && 'dict' in (n as object) ? ((n as unknown as { dict: PDFDict }).dict.lookup(PDFName.of('BBox')) as PDFArray | undefined) : undefined;
  if (!(nRef instanceof PDFRef) || !bbox) return;
  const [x0, y0, x1, y1] = bbox.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : 0));
  const W = x1 - x0;
  const H = y1 - y0;
  const iconForm = ctx.register(
    ctx.formXObject([PDFOperator.of(Ops.ConcatTransformationMatrix, [icon.width, 0, 0, icon.height, 0, 0].map((v) => PDFNumber.of(v))), PDFOperator.of(Ops.DrawObject, [PDFName.of('Im')])], {
      BBox: [0, 0, icon.width, icon.height],
      Resources: { XObject: { Im: icon.ref } },
    }),
  );
  const tp = { caption: 0, icon: 1, 'caption-below-icon': 2, 'caption-above-icon': 3, 'icon-caption': 4, 'caption-icon': 5, 'caption-over-icon': 6 }[layout];
  const mk = widget.lookup(PDFName.of('MK'));
  if (mk instanceof PDFDict) {
    mk.set(PDFName.of('I'), iconForm);
    mk.set(PDFName.of('TP'), PDFNumber.of(tp));
  }
  if (tp === 0) return;
  // アイコンの置き場と、キャプションをずらす量 (キャプションの見た目は、欄の中央にある)
  const band = Math.min(H / 2, fs * 1.5);
  const iw = Math.min(W / 2, H);
  const place: Record<number, { r: [number, number, number, number]; dx: number; dy: number } | undefined> = {
    1: { r: [0, 0, W, H], dx: 0, dy: 0 },
    2: { r: [0, band, W, H - band], dx: 0, dy: band / 2 - H / 2 },
    3: { r: [0, 0, W, H - band], dx: 0, dy: H - band / 2 - H / 2 },
    4: { r: [0, 0, iw, H], dx: iw / 2, dy: 0 },
    5: { r: [W - iw, 0, iw, H], dx: -iw / 2, dy: 0 },
    6: { r: [0, 0, W, H], dx: 0, dy: 0 },
  };
  const pl = place[tp]!;
  const k = Math.min(pl.r[2] / icon.width, pl.r[3] / icon.height);
  const w = icon.width * k;
  const h = icon.height * k;
  const N = (v: number) => PDFNumber.of(v);
  const ops = [
    pushGraphicsState(),
    PDFOperator.of(Ops.ConcatTransformationMatrix, [N(k), N(0), N(0), N(k), N(x0 + pl.r[0] + (pl.r[2] - w) / 2), N(y0 + pl.r[1] + (pl.r[3] - h) / 2)]),
    PDFOperator.of(Ops.DrawObject, [PDFName.of('Ic')]),
    popGraphicsState(),
    ...(tp === 1 ? [] : [pushGraphicsState(), PDFOperator.of(Ops.ConcatTransformationMatrix, [N(1), N(0), N(0), N(1), N(pl.dx), N(pl.dy)]), PDFOperator.of(Ops.DrawObject, [PDFName.of('Cap')]), popGraphicsState()]),
  ];
  const nn = ctx.register(ctx.formXObject(ops, { BBox: [x0, y0, x1, y1], Resources: { XObject: { Ic: iconForm, Cap: nRef } } }));
  ap.set(PDFName.of('N'), nn);
}

function buttonStates(pdf: PDFDocument, widget: PDFDict) {
  const ctx = pdf.context;
  const ap = widget.lookup(PDFName.of('AP'));
  if (!(ap instanceof PDFDict)) return;
  const nRef = ap.get(PDFName.of('N'));
  const n = nRef instanceof PDFRef ? ctx.lookup(nRef) : undefined;
  const bbox = n && 'dict' in (n as object) ? ((n as unknown as { dict: PDFDict }).dict.lookup(PDFName.of("BBox")) as PDFArray | undefined) : undefined;
  if (!(nRef instanceof PDFRef) || !bbox) return;
  const [x0, y0, x1, y1] = bbox.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : 0));
  const N = (v: number) => PDFNumber.of(v);
  const state = (gray: number, dx: number, dy: number) =>
    ctx.register(
      ctx.formXObject(
        [
          pushGraphicsState(),
          PDFOperator.of(Ops.NonStrokingColorGray, [N(gray)]),
          PDFOperator.of(Ops.AppendRectangle, [N(x0), N(y0), N(x1 - x0), N(y1 - y0)]),
          PDFOperator.of(Ops.FillNonZero),
          popGraphicsState(),
          pushGraphicsState(),
          PDFOperator.of(Ops.ConcatTransformationMatrix, [N(1), N(0), N(0), N(1), N(dx), N(dy)]),
          PDFOperator.of(Ops.DrawObject, [PDFName.of('N0')]),
          popGraphicsState(),
        ],
        { BBox: [x0, y0, x1, y1], Resources: { XObject: { N0: nRef } } },
      ),
    );
  ap.set(PDFName.of('R'), state(0.92, 0, 0));
  ap.set(PDFName.of('D'), state(0.78, 0.75, -0.75));
  widget.set(PDFName.of('H'), PDFName.of('P'));
}

/**
 * 欄の文字の大きさを自動にする: DA の Tf の大きさを 0 にする (ISO 32000-2 §12.7.4.3: 0 は自動の大きさ)。
 * 見た目 (AP) は、欄を作ったときに欄に収まる大きさで作ったもの (pdfForm.ts) を使う
 */
function autoFontSize(field: { dict: PDFDict; getWidgets(): Array<{ dict: PDFDict }> }) {
  for (const d of [field.dict, ...field.getWidgets().map((w) => w.dict)]) {
    const da = d.lookup(PDFName.of('DA'));
    if (!(da instanceof PDFString) && !(da instanceof PDFHexString)) continue;
    d.set(PDFName.of('DA'), PDFString.of(da.decodeText().replace(/(\/[^\0\t\n\f\r /]+[\0\t\n\f\r ]+)[\d.]+([\0\t\n\f\r ]+Tf)/g, '$10$2')));
  }
}

/** チェックの形 (axf:field-checked-style) と、ZapfDingbats のその字 (ZapfDingbats の符号化で Unicode から引く。standardFontWidths.ts) */
const CHECK_CHARS: Record<NonNullable<FormField['checkStyle']>, string> = { checkmark: '\u2714', circle: '\u25cf', square: '\u25a0', cross: '\u2716', star: '\u2605' };

/**
 * チェックボックス・ラジオボタンの見た目 (ISO 32000-2 §12.7.5.2.3: 外観の辞書 N の、オンの名前とオフの名前の 2 つ)。
 * オンは ZapfDingbats のチェックの字を欄の中央に描き、オフは何も描かない (枠と背景は Kumiori がページに描く)。
 * MK の CA (§12.5.6.19 Table 192) にもその字を書き、背景・罫線の色 (BG・BC) は消す
 */
function checkAppearance(pdf: PDFDocument, w: Widget, f: FormField, font: FormFont | undefined, color: Color) {
  const ctx = pdf.context;
  const { width, height } = w.getRectangle();
  const ch = CHECK_CHARS[f.checkStyle ?? 'checkmark'];
  if (!font) return checkVectorAppearance(pdf, w, f, color, ch);
  // 字の幅・高さが欄の 8 割に収まる大きさ
  const size = Math.max(Math.min((width * 0.8) / Math.max(font.widthOfTextAtSize(ch, 1), 1e-6), (height * 0.8) / Math.max(font.heightAtSize(1), 1e-6)), 0.1);
  const tx = (width - font.widthOfTextAtSize(ch, size)) / 2;
  const ty = (height - font.heightAtSize(size)) / 2 + (font.heightAtSize(size) - font.heightAtSize(size, { descender: false }));
  const fill = setFillingColor(color).toString();
  const code = font.encodeText(ch).toString();
  const on = ctx.stream(`q ${fill} BT /${font.name} ${size} Tf ${tx} ${ty} Td ${code} Tj ET Q`, {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 0, width, height],
    Resources: { Font: { [font.name]: font.ref } },
  });
  const off = ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height] });
  const onName = w.getOnValue() ?? PDFName.of('Yes');
  const n = ctx.obj({});
  n.set(onName, ctx.register(on));
  n.set(PDFName.of('Off'), ctx.register(off));
  w.dict.set(PDFName.of('AP'), ctx.obj({ N: n }));
  const mk = w.getOrCreateAppearanceCharacteristics();
  mk.dict.delete(PDFName.of('BG'));
  mk.dict.delete(PDFName.of('BC'));
  mk.dict.set(PDFName.of('CA'), PDFString.of(String.fromCharCode(font.encodeText(ch).asBytes()[0])));
}

/**
 * チェックボックス・ラジオボタンの印を、書体を使わずに図形で描く見た目 (PDF/UA-1。埋め込まない書体 (ZapfDingbats) は使えない。
 * ISO 14289-1 §7.21.4.1)。印の形 (checkStyle) は、欄の 8 割の正方形に描く。ch は、ビューアが見た目を作り直すときの印の字 (MK の CA)
 */
function checkVectorAppearance(pdf: PDFDocument, w: Widget, f: FormField, color: Color, ch: string) {
  const ctx = pdf.context;
  const { width, height } = w.getRectangle();
  const d = Math.min(width, height) * 0.8;
  const x0 = (width - d) / 2;
  const y0 = (height - d) / 2;
  const P = (x: number, y: number) => `${(x0 + x * d).toFixed(3)} ${(y0 + y * d).toFixed(3)}`;
  const k = 0.5523 / 2;
  const fill = setFillingColor(color).toString();
  const stroke = setStrokingColor(color).toString();
  const lw = (d * 0.15).toFixed(3);
  let ops: string;
  switch (f.checkStyle ?? 'checkmark') {
    case 'square':
      ops = `${fill} ${P(0.1, 0.1)} ${(d * 0.8).toFixed(3)} ${(d * 0.8).toFixed(3)} re f`;
      break;
    case 'circle':
      ops = `${fill} ${P(1, 0.5)} m ${P(1, 0.5 + k)} ${P(0.5 + k, 1)} ${P(0.5, 1)} c ${P(0.5 - k, 1)} ${P(0, 0.5 + k)} ${P(0, 0.5)} c ${P(0, 0.5 - k)} ${P(0.5 - k, 0)} ${P(0.5, 0)} c ${P(0.5 + k, 0)} ${P(1, 0.5 - k)} ${P(1, 0.5)} c f`;
      break;
    case 'cross':
      ops = `${stroke} ${lw} w 1 J ${P(0.1, 0.1)} m ${P(0.9, 0.9)} l ${P(0.1, 0.9)} m ${P(0.9, 0.1)} l S`;
      break;
    case 'star': {
      const pts = Array.from({ length: 10 }, (_, j) => {
        const r = j % 2 ? 0.2 : 0.5;
        const a = Math.PI / 2 + (j * Math.PI) / 5;
        return P(0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a));
      });
      ops = `${fill} ${pts[0]} m ${pts.slice(1).map((q) => `${q} l`).join(' ')} h f`;
      break;
    }
    default:
      ops = `${stroke} ${lw} w 1 J 1 j ${P(0.1, 0.5)} m ${P(0.4, 0.15)} l ${P(0.9, 0.85)} l S`;
  }
  const on = ctx.stream(`q ${ops} Q`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height] });
  const off = ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height] });
  const onName = w.getOnValue() ?? PDFName.of('Yes');
  const n = ctx.obj({});
  n.set(onName, ctx.register(on));
  n.set(PDFName.of('Off'), ctx.register(off));
  w.dict.set(PDFName.of('AP'), ctx.obj({ N: n }));
  const mk = w.getOrCreateAppearanceCharacteristics();
  mk.dict.delete(PDFName.of('BG'));
  mk.dict.delete(PDFName.of('BC'));
  mk.dict.set(PDFName.of('CA'), PDFHexString.fromText(ch));
}

/**
 * リストボックス・コンボボックスの選択肢を、送る値と表示する文字の組 [送る値, 表示] にする (ISO 32000-2 §12.7.5.4 の Opt)。
 * 選んだ値 (V) と選んだ番号 (I) も送る値で書く。見た目は、欄を作ったときに表示の文字で作ったもの (pdfForm.ts) を使う
 */
function exportValues(dict: PDFDict, f: FormField) {
  const opts = f.options ?? [];
  if (!opts.some((o) => o.value !== o.label)) return;
  const ctx = dict.context;
  dict.set(PDFName.of('Opt'), ctx.obj(opts.map((o) => ctx.obj([pdfText(o.value), pdfText(o.label)]))));
  const sel = opts.map((o, k) => (o.selected ? k : -1)).filter((k) => k >= 0);
  if (f.kind === 'combobox' && !sel.length && opts.length) sel.push(0);
  if (!sel.length) return;
  dict.set(PDFName.of('V'), sel.length > 1 ? ctx.obj(sel.map((k) => pdfText(opts[k].value))) : pdfText(opts[sel[0]].value));
  dict.set(PDFName.of('I'), ctx.obj(sel));
}

/**
 * PDF/X: 塗り足しまでの範囲 (BleedBox) に少しでも掛かる注釈・リンク・フォームの欄を書かない (ISO 15930-1 §6.19・ISO 15930-7 §6.17。
 * TrapNet と、X-4 の PrinterMark のほかの注釈は、BleedBox の外に置く)。BleedBox はページの絵柄の全体を囲むので、ページの中のものはほぼ全部が外れる (しおりは注釈でないので残る)。
 * 外したものの件数を warnings に書く
 */
function dropMarksInBleed(pdf: PDFDocument, painters: PdfPainter[], warn: (d: Diagnostic) => void) {
  const pages = pdf.getPages();
  let links = 0;
  let annots = 0;
  let forms = 0;
  painters.forEach((painter, k) => {
    const b = pages[k].getBleedBox();
    const hits = (r: number[]) => Math.min(r[0], r[2]) < b.x + b.width && Math.max(r[0], r[2]) > b.x && Math.min(r[1], r[3]) < b.y + b.height && Math.max(r[1], r[3]) > b.y;
    painter.marks = painter.marks.filter((m) => {
      if (!hits(m.rect)) return true;
      if (m.form) forms++;
      else if (m.link) links++;
      else annots++;
      return false;
    });
  });
  const ja = [links && `リンク ${links} 件`, annots && `注釈 ${annots} 件`, forms && `フォームフィールド ${forms} 件`].filter(Boolean);
  const en = [links && `${links} link(s)`, annots && `${annots} annotation(s)`, forms && `${forms} form field(s)`].filter(Boolean);
  if (ja.length) {
    warn(
      diag('pdfx/annotations-dropped', msg(
        `PDF/X では、ページの中 (塗り足しまでの範囲 BleedBox に掛かる所) の注釈・リンク・フォームフィールドを書きません (${ja.join('・')})`,
        `PDF/X: annotations, links and form fields on the pages (anything overlapping the area up to the bleed, BleedBox) are not written (${en.join(', ')})`,
      )),
    );
  }
}

/**
 * PDF/X: 動作 (Action) を持つ注釈を書かない (ISO 15930-1 §6.20・ISO 15930-7 §6.18)。塗り足しまでの範囲 (BleedBox) の外に残った、外へのリンク
 * (URI・GoToR・Launch の動作) と、送信・取り消しのボタン (SubmitForm・ResetForm の動作) を外す。文書の中へのリンク (Dest) は動作ではないので残す。
 * 外したものの件数を返す
 */
function dropActionMarks(painters: PdfPainter[]): number {
  let dropped = 0;
  for (const painter of painters) {
    painter.marks = painter.marks.filter((m) => {
      const action = (!m.form && m.link?.external !== undefined) || (m.form?.kind === 'button' && !!m.form.action);
      if (action) dropped++;
      return !action;
    });
  }
  return dropped;
}

/**
 * 1 ページに置く SVG のリンク (a の注釈) の数の上限。PDF (ISO 32000-2 §12.5) に数は無い。2 万個の a の SVG を 20 回置いた 1 ページで、
 * 注釈が 40 万個・PDF が 13MB・1.9GB になった。押せるリンクは数 mm 角はあるので、A4 の 1 ページに並ぶのは 3mm 角で 7000 個ほど
 * (210 × 297 / 9)。5000 個は、実在の図 (地図・系統図のリンク) の届かない数
 */
export const SVG_MAX_LINKS_PER_PAGE = 5000;

/** PDF の注釈の色 (C は RGB の配列) */
function annotColor(css: string): number[] {
  const c = parseColor(css);
  return c.mode === 'rgb' ? [c.r, c.g, c.b] : [(1 - c.c) * (1 - c.k), (1 - c.m) * (1 - c.k), (1 - c.y) * (1 - c.k)];
}

/** 外への飛び先を PDF の動作にする。書かないものは undefined (externalAction) */
type LinkAction = (url: string) => Record<string, unknown> | undefined;

/** 埋め込むファイルの MIME の型 (PDF/A-3 の埋め込みのファイルの Subtype。ISO 19005-3 §6.8)。拡張子から決め、知らなければ application/octet-stream */
function mimeOf(name: string): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1].toLowerCase() ?? '';
  const types: Record<string, string> = {
    pdf: 'application/pdf',
    xml: 'application/xml',
    json: 'application/json',
    txt: 'text/plain',
    csv: 'text/csv',
    html: 'text/html',
    htm: 'text/html',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    zip: 'application/zip',
  };
  return types[ext] ?? 'application/octet-stream';
}

/** PDF の日付の文字列 (D:YYYYMMDDHHmmSSZ。ISO 32000-1 §7.9.4) */
const pdfDateString = (d: Date) => `D:${d.toISOString().replace(/[-:T]/g, '').replace(/\.\d{3}Z$/, '')}Z`;

/** PDF/A の注釈の扱い (addAnnotations) */
interface PdfAAnnotations {
  pdfa: PdfA;
  /** CMYK の出力 (PDF/X と合わせたとき) の色の変換。外観の色をこれで CMYK にする */
  cmyk?: CmykConverter;
  /** RGB だけで書く出力 (PDF/A だけのとき)。外観の CMYK の色を RGB に直す */
  rgbOnly?: RgbOnly;
  warn: (d: Diagnostic) => void;
  /** 埋め込むファイルの変えた日時 (Params の ModDate。文書の作成日と同じ値) */
  modDate: Date;
}

/**
 * PDF/A の注釈の外観 (AP の N だけ。ISO 19005-2 §6.3.3) の命令: Text・FileAttachment の注釈の印 (紙の形)、Stamp の注釈の枠と名前。
 * 色は、CMYK の出力なら CMYK にする (出力意図の色空間の色だけを使う。§6.2.4.3)
 */
function pdfaAppearance(kind: 'text' | 'file' | 'stamp', w: number, h: number, css: string, cmyk: CmykConverter | undefined, rgbOnly: RgbOnly | undefined, label?: { font: PdfFont; text: string }): PDFOperator[] {
  const N = (v: number) => PDFNumber.of(v);
  const op = (o: Ops, ...a: number[]) => PDFOperator.of(o, a.map(N));
  const c = toPdfColor(css, cmyk, rgbOnly);
  const ops: PDFOperator[] = [op(Ops.SetLineWidth, 1), setStrokingColor(c)];
  if (kind === 'stamp') {
    ops.push(op(Ops.AppendRectangle, 1, 1, Math.max(0, w - 2), Math.max(0, h - 2)), PDFOperator.of(Ops.StrokePath));
    if (label) {
      const fs = Math.max(4, Math.min(h * 0.5, (w - 6) / Math.max(1, label.font.widthOfTextAtSize(label.text, 1))));
      const tw = label.font.widthOfTextAtSize(label.text, fs);
      ops.push(PDFOperator.of(Ops.BeginText), PDFOperator.of(Ops.SetFontAndSize, [PDFName.of('F0'), N(fs)]), setFillingColor(c));
      ops.push(op(Ops.SetTextMatrix, 1, 0, 0, 1, (w - tw) / 2, (h - fs * 0.7) / 2), PDFOperator.of(Ops.ShowText, [label.font.encodeText(label.text)]), PDFOperator.of(Ops.EndText));
    }
    return ops;
  }
  // 紙の形 (右上の角を折ったもの) と、中の 3 本の線 (Text) か、留め具の線 (FileAttachment)
  const fold = Math.min(w, h) * 0.3;
  ops.push(setFillingColor(toPdfColor('#ffffff', cmyk, rgbOnly)));
  ops.push(op(Ops.MoveTo, 1, 1), op(Ops.LineTo, w - 1 - fold, 1), op(Ops.LineTo, w - 1, 1 + fold), op(Ops.LineTo, w - 1, h - 1), op(Ops.LineTo, 1, h - 1), PDFOperator.of(Ops.ClosePath), PDFOperator.of(Ops.FillNonZeroAndStroke));
  if (kind === 'text') for (let k = 1; k <= 3; k++) ops.push(op(Ops.MoveTo, w * 0.2, h - 1 - (h * k) / 4.5), op(Ops.LineTo, w * 0.8, h - 1 - (h * k) / 4.5));
  else ops.push(op(Ops.MoveTo, w * 0.4, h * 0.25), op(Ops.LineTo, w * 0.4, h * 0.85), op(Ops.LineTo, w * 0.6, h * 0.85), op(Ops.LineTo, w * 0.6, h * 0.35));
  ops.push(PDFOperator.of(Ops.StrokePath));
  return ops;
}

/** リンク (fo:basic-link) と注釈 (axf:annotation-*) を、各ページの /Annots に足す。a は PDF/A の扱い (PDF/A でなければ無い) */
function addAnnotations(
  pdf: PDFDocument,
  painters: PdfPainter[],
  destinations: Record<string, number>,
  textFont: (text: string) => PdfFont | undefined,
  fileOf: (src: string) => Uint8Array | undefined = () => undefined,
  linkAction: LinkAction = () => undefined,
  tagger?: PdfTagger,
  a?: PdfAAnnotations,
) {
  const ctx = pdf.context;
  const pages = pdf.getPages();
  /**
   * 外への飛び先ごとの動作の辞書 (間接の物)。行・ページをまたぐリンクは、行ごとの注釈になるので、注釈ごとに動作を書くと、
   * URL の全文が注釈の数だけ書かれ、長い URL のリンクでは PDF とメモリが入力の 2 乗で膨らむ。同じ飛び先の注釈は、1 つの動作を指す
   * (注釈の A は動作の辞書。間接の物でよい: ISO 32000-1 §12.5.6.5 Table 173・§7.3.10)
   */
  const actionRefs = new Map<string, PDFRef>();
  /** PDF/A-3 の、カタログの AF (埋め込みのファイルの指定の並び。ISO 19005-3 §6.8) */
  const af: PDFRef[] = [];
  /**
   * 埋め込んだファイルの流れ (添付するファイルと、PDF/A-3 の MIME の型ごと)。同じファイルを指す注釈は、同じ流れを指す
   * (ISO 32000-2 §7.11.4: 埋め込みのファイルの流れは、ファイル指定の EF から参照する間接の物)。注釈ごとに中身を埋め込むと、
   * 1 つの大きなファイルを何度も指す文書で、PDF が「ファイルの大きさ × 注釈の数」になっていた
   */
  const embedded = new Map<string, PDFRef>();
  let droppedFiles = 0;
  let noFont = 0;
  /** PDF/A の注釈の色 (C)。CMYK の出力なら CMYK の 4 つの値 (ISO 32000-1 §12.5.2 Table 164: C は 1・3・4 個の値) */
  const colorOf = (css: string) => {
    if (!a?.cmyk) return annotColor(css);
    const c = toPdfColor(css, a.cmyk);
    return 'cyan' in c ? [c.cyan, c.magenta, c.yellow, c.key] : 'gray' in c ? [c.gray] : annotColor(css);
  };
  painters.forEach((painter, k) => {
    if (!painter.marks.length) return;
    const refs: PDFRef[] = [];
    for (const m of painter.marks) {
      if (m.form) continue; // フォームの欄は addFormFields で作る
      const base = { Type: 'Annot', Rect: m.rect, P: pages[k].ref };
      if (m.link) {
        // PDF/A: 注釈には印刷の印 (F の 3 ビット目 = 4) が要る (ISO 19005-2 §6.3.2)
        const dict: Record<string, unknown> = { ...base, Subtype: 'Link', Border: [0, 0, 0], ...(m.quad ? { QuadPoints: m.quad } : {}), ...(a ? { F: 4 } : {}) };
        if (m.link.external) {
          // 書いてよくない動作 (linkPolicy) のリンクは、注釈を作らない (字はそのまま)
          let ar = actionRefs.get(m.link.external);
          if (!ar) {
            const action = linkAction(m.link.external);
            if (!action) continue;
            ar = ctx.register(ctx.obj(action as never));
            actionRefs.set(m.link.external, ar);
          }
          dict.A = ar;
        } else if (m.link.internal !== undefined) {
          const page = pages[destinations[m.link.internal] ?? -1];
          if (!page) continue;
          dict.Dest = ctx.obj([page.ref, PDFName.of('XYZ'), null, page.getHeight(), null]);
        } else continue;
        // タグ付き PDF: リンクの注釈を、Link の構造の節に入れる (ISO 32000-1 §14.7.4.3 の OBJR。代わりの説明 Contents も付ける)
        const ref = ctx.nextRef();
        // 字の無いリンク (柱の中のリンクなど) の代わりの説明は、飛び先 (外への飛び先は URI、文書の中は飛び先の id)
        if (tagger) tagger.linkAnnotation(m.tag, m.seq ?? 0, k, ref, dict, m.link.external ?? (m.link.internal !== undefined ? `#${m.link.internal}` : undefined));
        ctx.assign(ref, ctx.obj(dict as never));
        refs.push(ref);
        continue;
      }
      const an = m.annot!;
      // 注釈のフラグ (F)。指定が無ければ書かない (既定値 0。ISO 32000-2 §12.5.2 Table 166)。
      // PDF/A では、印刷の印 (Print = 4) を付け、隠す印 (Invisible = 1・Hidden = 2・NoView = 32・ToggleNoView = 256) を外す (ISO 19005-2 §6.3.2)
      const flags = a ? ((an.flags ?? 0) | 4) & ~(1 | 2 | 32 | 256) : an.flags;
      const dict: Record<string, unknown> = { ...base, ...(flags ? { F: flags } : {}) };
      if (an.contents) dict.Contents = PDFHexString.fromText(an.contents);
      if (an.title) dict.T = PDFHexString.fromText(an.title);
      if (an.color) dict.C = colorOf(an.color);
      const [rx1, ry1, rx2, ry2] = m.rect;
      /** PDF/A の外観 (AP の N だけ)。res は外観の資源 */
      const appearance = (ops: PDFOperator[], res: Record<string, unknown> = {}) => ({ N: ctx.register(ctx.formXObject(ops, { BBox: [0, 0, rx2 - rx1, ry2 - ry1], Resources: res as never })) });
      if (an.kind === 'free-text') {
        const tc = annotColor(an.textColor ?? '#000');
        dict.Subtype = 'FreeText';
        const fs = an.fontSize ?? 10;
        dict.DA = PDFString.of(`/Helv ${fs} Tf ${tc.map((v) => v.toFixed(3)).join(' ')} rg`);
        // 表示 (AP): 背景 (注釈の色) と中身の文字。ビューアの既定の書体では和文が出ないので、埋め込み済みの書体で描く
        const font = textFont(an.contents ?? '');
        if (font) {
          const [x1, y1, x2, y2] = m.rect;
          const w = x2 - x1;
          const h = y2 - y1;
          const N = (v: number) => PDFNumber.of(v);
          const ops: PDFOperator[] = [];
          // 表示の Form XObject の資源には特色の色空間を置かないので、特色は代わりの CMYK (濃度を掛けた値) で塗る
          // (ページの資源の色空間の名前は、この XObject の中では引けない。ISO 32000-2 §7.8.3)
          const fillOf = (css: string) => setFillingColor(toPdfColor(css, a?.cmyk, a?.rgbOnly));
          if (an.color) ops.push(fillOf(an.color), PDFOperator.of(Ops.AppendRectangle, [N(0), N(0), N(w), N(h)]), PDFOperator.of(Ops.FillNonZero));
          ops.push(PDFOperator.of(Ops.BeginText), PDFOperator.of(Ops.SetFontAndSize, [PDFName.of('F0'), N(fs)]), fillOf(an.textColor ?? '#000'));
          (an.contents ?? '').split(/\r?\n/).forEach((t, k) => {
            ops.push(PDFOperator.of(Ops.SetTextMatrix, [N(1), N(0), N(0), N(1), N(2), N(h - 2 - fs * 0.88 - k * fs * 1.2)]));
            ops.push(PDFOperator.of(Ops.ShowText, [font.encodeText(t)]));
          });
          ops.push(PDFOperator.of(Ops.EndText));
          const ap = ctx.formXObject(ops, { BBox: [0, 0, w, h], Resources: { Font: { F0: font.ref } } });
          dict.AP = { N: ctx.register(ap) };
        } else if (a) {
          // PDF/A は外観が要る (ISO 19005-2 §6.3.3)。文字を描ける埋め込みの書体が無ければ、背景だけの外観にする
          noFont++;
          dict.AP = appearance(an.color ? [setFillingColor(toPdfColor(an.color, a.cmyk, a.rgbOnly)), PDFOperator.of(Ops.AppendRectangle, [0, 0, rx2 - rx1, ry2 - ry1].map((v) => PDFNumber.of(v))), PDFOperator.of(Ops.FillNonZero)] : []);
        }
      } else if (an.kind === 'stamp') {
        dict.Subtype = 'Stamp';
        dict.Name = textName(an.icon ?? 'Draft');
        if (a) {
          const label = an.icon ?? 'Draft';
          const font = textFont(label);
          dict.AP = appearance(pdfaAppearance('stamp', rx2 - rx1, ry2 - ry1, an.color ?? '#c00000', a.cmyk, a.rgbOnly, font ? { font, text: label } : undefined), font ? { Font: { F0: font.ref } } : {});
        }
      } else if (an.kind === 'file-attachment' && an.file && fileOf(an.file.src) && a?.pdfa.part !== 2) {
        // 添付ファイルの注釈 (ISO 32000-2 §12.5.6.15 Table 187): FS はファイル指定の辞書 (Table 43。F・UF と、埋め込みの EF)、
        // 中身は埋め込みファイルの流れ (§7.11.4 Table 44・45: Type EmbeddedFile、Params の Size)
        // PDF/A-3 では、埋め込みのファイルの流れに MIME の型 (Subtype) と変えた日時 (Params の ModDate)、ファイル指定に AFRelationship を書き、
        // ファイル指定を間接の物にしてカタログの AF から指す (ISO 19005-3 §6.8)
        const bytes = fileOf(an.file.src)!;
        const name = an.file.name ?? 'attachment';
        const key = `${an.file.src}\u0000${a ? mimeOf(name) : ''}`;
        let ef = embedded.get(key);
        if (!ef) {
          ef = ctx.register(
            ctx.flateStream(bytes, { Type: 'EmbeddedFile', ...(a ? { Subtype: PDFName.of(mimeOf(name)), Params: { Size: bytes.length, ModDate: PDFString.of(pdfDateString(a.modDate)) } } : { Params: { Size: bytes.length } }) }),
          );
          embedded.set(key, ef);
        }
        dict.Subtype = 'FileAttachment';
        const spec = { Type: 'Filespec', F: pdfByteString(asciiName(name)), UF: PDFHexString.fromText(name), EF: { F: ef }, ...(a ? { AFRelationship: 'Unspecified' } : {}) };
        if (a) {
          const ref = ctx.register(ctx.obj(spec as never));
          af.push(ref);
          dict.FS = ref;
          dict.AP = appearance(pdfaAppearance('file', rx2 - rx1, ry2 - ry1, an.color ?? '#404040', a.cmyk, a.rgbOnly));
        } else dict.FS = spec;
        const icons = ['Graph', 'PushPin', 'Paperclip', 'Tag'];
        dict.Name = PDFName.of(icons.find((i) => i.toLowerCase() === (an.icon ?? '').toLowerCase()) ?? 'PushPin');
      } else {
        // 添付するファイルが無い (見つからない) FileAttachment は、テキスト注釈にする。
        // PDF/A-2 は PDF/A のファイルのほかを埋め込めない (ISO 19005-2 §6.8) ので、添付するファイルもテキスト注釈にする
        if (a && an.kind === 'file-attachment' && an.file && fileOf(an.file.src)) droppedFiles++;
        dict.Subtype = 'Text';
        dict.Name = textName(an.kind === 'text' ? (an.icon ?? 'Note') : 'Note');
        dict.Open = !!an.open;
        // PDF/A: テキストの注釈は、拡大・回転しない印 (NoZoom = 8・NoRotate = 16) を付け (ISO 32000-1 §12.5.6.4 の既定の振る舞いと同じ)、外観を作る
        if (a) {
          dict.F = ((dict.F as number | undefined) ?? 4) | 8 | 16;
          dict.AP = appearance(pdfaAppearance('text', rx2 - rx1, ry2 - ry1, an.color ?? '#404040', a.cmyk, a.rgbOnly));
        }
      }
      const ref = ctx.register(ctx.obj(dict as never));
      refs.push(ref);
      // タグ付き PDF: 注釈を Annot の構造の節に入れる (ISO 32000-1 §14.7.4.3 の OBJR。Contents の無い注釈は、題を構造の節の Alt にする)
      if (tagger) tagger.annotation(m.tag, m.seq ?? 0, k, ref, an.contents ? undefined : (an.title ?? an.file?.name));
      if (m.popup) {
        const popup = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: m.popup, Parent: ref, Open: !!an.open } as never));
        (ctx.lookup(ref) as PDFDict).set(PDFName.of('Popup'), popup);
        refs.push(popup);
        // ポップアップも注釈なので、Annot の構造の節に入れ、親の注釈の中身を代わりの説明にする (ISO 14289-1 §7.18.1)
        if (tagger) tagger.annotation(m.tag, m.seq ?? 0, k, popup, an.contents ?? an.title ?? 'popup');
      }
    }
    if (refs.length) pages[k].node.set(PDFName.of('Annots'), ctx.obj(refs));
  });
  if (af.length) pdf.catalog.set(PDFName.of('AF'), ctx.obj(af));
  if (a && droppedFiles) a.warn(diag('pdfa/attachments-dropped', msg(`${a.pdfa.label} では、PDF/A でないファイルを埋め込めないので、添付ファイル (${droppedFiles} 件) を埋め込まずにテキストの注釈にします (ファイルを添付するなら PDF/A-3b を使ってください)`, `${a.pdfa.label} cannot embed files that are not PDF/A, so ${droppedFiles} attachment(s) are written as text annotations without the file (use PDF/A-3b to attach files)`)));
  if (a && noFont) a.warn(diag('pdfa/freetext-appearance', msg(`${a.pdfa.label}: 文字を描画できる埋め込みのフォントが無いので、FreeText の注釈 (${noFont} 件) の外観は背景だけです`, `${a.pdfa.label}: no embedded font can draw the text, so the appearance of ${noFont} FreeText annotation(s) is the background only`)));
}

/** しおり (PDF のアウトライン)。飛び先はシートの上端 (見つからないしおりは飛び先なし) */
function addOutline(pdf: PDFDocument, items: BookmarkArea[], linkAction: LinkAction = () => undefined) {
  const ctx = pdf.context;
  const pages = pdf.getPages();
  const rootRef = ctx.nextRef();
  /** items を parent の子として作り、[first, last, 開いている子孫の数] を返す */
  const build = (list: BookmarkArea[], parent: PDFRef): [PDFRef, PDFRef, number] | null => {
    if (!list.length) return null;
    const refs = list.map(() => ctx.nextRef());
    let visible = 0;
    list.forEach((b, k) => {
      const dict: Record<string, unknown> = {
        Title: PDFHexString.fromText(b.title),
        Parent: parent,
      };
      if (k > 0) dict.Prev = refs[k - 1];
      if (k + 1 < list.length) dict.Next = refs[k + 1];
      const page = b.sheet >= 0 ? pages[b.sheet] : undefined;
      if (page) dict.Dest = ctx.obj([page.ref, PDFName.of('XYZ'), null, page.getHeight(), null]);
      // 文書の外への飛び先 (fo:bookmark の external-destination。XSL 1.1 §6.11.2・§7.23.6): しおりの動作 (A。ISO 32000-1 §12.3.3。
      // Dest とは同時に書かない)。URL は URI 動作、相対の PDF は GoToR、と、リンクの注釈の外への飛び先と同じ決まり (externalAction)
      // 書いてよくない動作 (linkPolicy) は書かない (題だけのしおりになる)
      else if (b.external) {
        const action = linkAction(b.external);
        if (action) dict.A = ctx.obj(action as never);
      }
      const kids = build(b.children, refs[k]);
      if (kids) {
        dict.First = kids[0];
        dict.Last = kids[1];
        // 正の数: 開いた状態で表示する子孫の数 / 負の数: 閉じた状態
        dict.Count = b.open ? kids[2] : -kids[2];
        if (b.open) visible += kids[2];
      }
      visible++;
      ctx.assign(refs[k], ctx.obj(dict as never));
    });
    return [refs[0], refs[refs.length - 1], visible];
  };
  const top = build(items, rootRef);
  if (!top) return;
  ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: top[0], Last: top[1], Count: top[2] }));
  pdf.catalog.set(PDFName.of('Outlines'), rootRef);
  pdf.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
}

/**
 * PDF を開いたときの表示と印刷の設定 (PdfViewerSettings) を、Catalog の PageLayout・PageMode・OpenAction と ViewerPreferences (ISO 32000-2 §7.7.2
 * の Table 29・§12.2 の Table 147) に書く。PDF/X (noActions) では開いたときの動作 (OpenAction) を書かず、警告に出す (動作を許さない。ISO 15930-7 §6.6)。
 * PDF/UA では DisplayDocTitle を false にしない (ISO 14289-1 §7.1。markPdfStandard が true にしている)。ページの番号が範囲の外の OpenAction は書かない
 */
function applyViewerSettings(pdf: PDFDocument, v: import('./types').PdfViewerSettings, o: { pageCount: number; noActions: boolean; pdfua: boolean; warn: (d: Diagnostic) => void }) {
  const ctx = pdf.context;
  if (v.pageLayout) pdf.catalog.set(PDFName.of('PageLayout'), PDFName.of(v.pageLayout));
  if (v.pageMode) pdf.catalog.set(PDFName.of('PageMode'), PDFName.of(v.pageMode));
  if (v.openAction) {
    if (o.noActions) o.warn(diag('pdfx/actions-dropped', msg('PDF/X では開いたときの動作 (openAction) を書けないので、書きません', 'PDF/X does not allow an open action (openAction), so it is not written')));
    else if ('named' in v.openAction) pdf.catalog.set(PDFName.of('OpenAction'), ctx.obj({ Type: 'Action', S: 'Named', N: v.openAction.named }));
    else {
      const n = Math.round(v.openAction.page);
      if (n >= 1 && n <= o.pageCount) pdf.catalog.set(PDFName.of('OpenAction'), ctx.obj([pdf.getPages()[n - 1].ref, PDFName.of('Fit')]));
      else o.warn(diag('pdf/open-action-page', msg(`開いたときのページ (${n}) がページの範囲 (1〜${o.pageCount}) の外なので、書きません`, `the open-action page (${n}) is outside the page range (1–${o.pageCount}), so it is not written`), { page: n }));
    }
  }
  const prefs: Record<string, unknown> = {};
  const keys = [['hideToolbar', 'HideToolbar'], ['hideMenubar', 'HideMenubar'], ['hideWindowUI', 'HideWindowUI'], ['fitWindow', 'FitWindow'], ['centerWindow', 'CenterWindow'], ['displayDocTitle', 'DisplayDocTitle']] as const;
  for (const [k, name] of keys) if (v[k] !== undefined) prefs[name] = v[k];
  if (o.pdfua) prefs.DisplayDocTitle = true;
  if (v.duplex) prefs.Duplex = PDFName.of(v.duplex);
  if (!Object.keys(prefs).length) return;
  // 既にある ViewerPreferences は PDF/UA の DisplayDocTitle だけ (markPdfStandard)。それは上で入れたので、置き換えてよい
  pdf.catalog.set(PDFName.of('ViewerPreferences'), ctx.obj(prefs as never));
}

/** MediaBox = Sheet 全体。TrimBox = 仕上がり、BleedBox = 塗り足し込み (PDF 座標: 左下原点) */
/**
 * ページの範囲 (MediaBox・BleedBox・TrimBox・ArtBox・CropBox。ISO 32000-2 §14.11.2)。
 * artBox が false なら ArtBox を書かない (PDF/X のページは TrimBox か ArtBox のどちらか一方を持ち、両方は持たない。ISO 15930-1 §6.14・ISO 15930-7 §6.12)
 */
function setBoxes(page: PDFPage, sheet: SheetArea, artBox = true) {
  const H = sheet.height;
  const conv = (r: Rect) => [r.x, H - r.y - r.height, r.width, r.height] as const;
  page.setMediaBox(0, 0, sheet.width, sheet.height);
  page.setBleedBox(...conv(sheet.bleedBox));
  page.setTrimBox(...conv(sheet.trimBox));
  if (artBox) page.setArtBox(...conv(sheet.trimBox));
  // CropBox は MediaBox のまま (トンボまで含めて表示)
  page.setCropBox(0, 0, sheet.width, sheet.height);
  // page-orientation (CSS Paged Media 3 §7.1.2): 表示と印刷のときに時計回りに回す角度 (/Rotate。ISO 32000-1 §7.7.3.3 Table 30)
  if (sheet.rotation) page.node.set(PDFName.of('Rotate'), PDFNumber.of(sheet.rotation));
}
/** PDF の中身に書く数値 (1/10000 に丸める。指数の表記にせず、PDF の実数の範囲に抑える: decimal) */
function num(v: number): string {
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? '0' : decimal(r);
}
/**
 * 字の単位に、いつも元の字の並び (ActualText) を付ける用字 (drawGlyph。インド系の用字・タイ文字と同じ扱い): ラオ文字・チベット文字
 * (U+0E80〜U+0FFF)・ミャンマー文字 (U+1000〜U+109F と拡張)・クメール文字 (U+1780〜U+17FF)。前に置く母音記号・メディアルの RA などで、
 * 字形の並びが字の並びと違う順になる
 */
const ACTUAL_TEXT_SEA = /^[\u0E80-\u0FFF\u1000-\u109F\u1780-\u17FF\uA9E0-\uA9FF\uAA60-\uAA7F]/;

/** 例外の文 (警告に書く) */
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 字の並びの元の字 (text) が空白の字で終わるか。字を 1 つ足すたびに /\s$/ で長い字の並びを調べると、足した字の並び (V8 の連結の文字列) を
 * 毎回平らにし直すので、1 行の字の数の 2 乗の手間になっていた (pre の中のタブ 40 万個で 80 秒)。足した字で覚えておく (appendText)
 */
const wsEnd = new WeakMap<object, boolean>();
/** 見えない書式の字だけの字形 (drawGlyph が書かない。U+200B〜200D・U+2060・U+FEFF) */
const INVISIBLE_ONLY = /^[\u200B-\u200D\u2060\uFEFF]+$/;
/** 空白の字だけの字か (字形の位置を、置き換えの文字列の囲みの外に出す空白。flushSeg) */
function isWsText(text: string): boolean {
  return /^\s+$/.test(text); // Unicode の空白: 字形の無い空白の字 (U+3000 も)
}
function endsWs(o: { text?: string }): boolean {
  let v = wsEnd.get(o);
  if (v === undefined) wsEnd.set(o, (v = o.text !== undefined && /\s$/.test(o.text))); // Unicode の空白: 取り出す字の空白 (U+3000 も)
  return v;
}
/** o.text に add を足す (空白の字で終わるかも覚える) */
function appendText(o: { text?: string }, add: string): void {
  const ws = add ? /\s$/.test(add) : endsWs(o); // Unicode の空白: 取り出す字の空白 (U+3000 も)
  o.text = (o.text ?? '') + add;
  wsEnd.set(o, ws);
}

/**
 * 字が残るかを見るために、HTML の文字列から style・script の要素とタグを外したもの (結果は HTML として出さない。サニタイズではない)。
 * 外した後にタグの形が新しくできることがある (<scr<script></script>ipt> など) ので、変わらなくなるまで繰り返す
 */
function stripTagsForTextCheck(html: string): string {
  let prev: string;
  let s = html;
  do {
    prev = s;
    s = s.replace(/<style[^>]*>[\s\S]*?<\/style>|<script[^>]*>[\s\S]*?<\/script>|<[^>]*>/gi, '');
  } while (s !== prev);
  return s;
}
