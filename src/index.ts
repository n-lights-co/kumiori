/**
 * Kumiori (組み織り) — 日本語組版のためのライブラリの入口。
 *
 * ```ts
 * import { typeset } from 'kumiori';
 * const result = await typeset(html, { files: [{ name: 'style.css', data: css }] });
 * const pdf = await result.toPdf();          // Uint8Array
 * const { pdf: bytes } = await typesetToPdf(html); // PDF だけが要るとき (組んだ結果を持たないので、大きな文書で使うメモリが少ない)
 * await result.renderPage(canvas, 0);        // 1 ページ目を canvas に描画する (ブラウザー)
 * walkAreaTree(result.areaTree, (a) => { … }); // 組んだ結果 (Area Tree) をたどる
 * ```
 *
 * ブラウザー向けの 1 ファイル (kumiori/browser) は、Web Worker の中でも使える (renderPage には OffscreenCanvas を渡す。TypesetResult.renderPage)。
 * Node でファイルシステムからフォント・リソースを読むモジュールは kumiori/node にある。
 *
 * ここから出すものだけが公開 API (ほかのモジュールの関数・型は、バージョンの間で変わることがある)。
 *
 * @module kumiori
 */

export { typeset, typesetHtml, typesetFo, typesetToPdf, typesetToPdfStream, createTypesetter, decodeDocumentText } from './api';
export type { TypesetOptions, TypesetResult, TypesetPdfResult, TypesetPdfOptions, TypesetPdfStreamResult, PdfOutput, PdfOptions, RenderPageOptions, RenderPageSvgOptions, RenderPagePngOptions, Typesetter, TypesetterOptions, DocumentOptions, KumioriFile, KumioriFileData, HtmlDefaults, FontSpec, LinkPolicy, KumioriLimits, ResourceContext, TypesetProgress, MemoryUsage, TypesetterMemoryUsage, TypesetterCacheDetail, ReleaseCacheKinds } from './api';
export type { SystemFontSource, SystemFontRequest, SystemFontMatch, SystemFontKind } from './types';
export type { PageBreakInfo, PageBreakRule, TypesetInspection, TypesetIssue, TypesetIssueKind } from './types';
// オプションの値の型 (TypesetOptions の compat・lang、PdfOptions の pdfx・pdfa)
export type { FoCompat } from './compat';
// TypesetOptions.genericFonts の鍵
export type { GenericFontKey } from './fontMapping';
export type { MessageLang } from './messages';
export type { PdfXOptions, PdfAOptions } from './pdfStandard';
export type { PdfEncryptOptions, PdfPermissions } from './pdfEncrypt';
export type { PdfViewerSettings } from './types';
// 文書を作らずに文字列を測る (Typesetter.measureText・breakLines。textMeasure.ts)
export type { TextStyle, MeasuredText, MeasuredLine } from './textMeasure';

// 診断 (TypesetResult.diagnostics。名前・重大度・文に埋めた値・入力の場所) と、Kumiori が投げるエラーの型 (どれも code を持つ)。名前の一覧は docs/diagnostics.md
export { DIAGNOSTIC_CODES, ERROR_CODES } from './diagnostics';
export type { Diagnostic, DiagnosticCode, DiagnosticSeverity, DiagnosticSource, DiagnosticArgs, ErrorCode } from './diagnostics';
export { KumioriError, KumioriInputError, KumioriLimitError, KumioriFontError, KumioriPdfError, KumioriOptionError, KumioriRangeError, isKumioriError } from './errors';
export type { KumioriErrorDetails } from './errors';

// プラグイン (TypesetOptions.plugins。いまは画像の形式を追加するものだけ。imageFormats.ts)
export { PLUGIN_API_VERSION } from './imageFormats';
export type { KumioriPlugin, ImageFormat, ImageFormatContext, ImageFormatResult, MeasureFont } from './imageFormats';

// ブラウザーの画面で、JS が組み上げた後の文書を、typeset に渡せる形にする (snapshot.ts。DOM のある所だけで使える)
export { snapshotDocument } from './snapshot';
export type { SnapshotOptions, DocumentSnapshot } from './snapshot';

// draw.io の図 (TypesetOptions.drawio。drawio/index.ts)
export { DRAWIO_MIME, isDrawio, createDrawioStencilRegistry } from './drawio/index';
export type { DrawioOptions, DrawioFile, DrawioFileData, DrawioStencilFetcher, DrawioStencilRegistry } from './drawio/index';

import { EMOJI_SPEC, FONT_SPECS, LATIN_ITALIC_SPECS, LATIN_SPECS, MATH_SPEC, MATH_SYMBOL_SPEC, MONO_ITALIC_SPECS, MONO_SPECS, REGIONAL_FONT_SPECS, SYMBOL_SPEC } from './fontMapping';
import type { FontSpec } from './types';
/** 内部の表のフォントの指定の、凍結した写し (使う側が DEFAULT_FONTS を書き換えても、内部の既定のフォントは変わらない) */
function frozenSpec(spec: FontSpec): FontSpec {
  return Object.freeze({ ...spec, urls: Object.freeze([...spec.urls]) as string[] });
}
const frozenSpecs = (specs: readonly FontSpec[]): readonly FontSpec[] => Object.freeze(specs.map(frozenSpec));
/**
 * 既定で使うフォント (TypesetOptions.loadFont に渡される spec)。base は毎回使う本文のフォント、ほかは文書に必要なときだけ読む
 * (math: MathML と、数学の記号のフォントにも無い記号 (⎋ など) の後備、mono: 等幅の指定、italic: 斜体の文字 (mono の斜体は、等幅の指定もあるとき)、symbol: 本文のフォントに無い記号、emoji: 記号のフォントにも無い絵文字、
 * mathSymbol: 記号・絵文字のフォントにも無い数学の記号・矢印、
 * regional: フォントを指定していない (総称だけの) 中国語・韓国語の文字)。どれも凍結したコピー (書き換えても、組版の既定のフォントは変わらない)
 */
export const DEFAULT_FONTS: {
  /** 本文のフォント (和文と欧文。毎回使う) */
  base: readonly FontSpec[];
  /** 数式 (MathML) のフォント。数学の記号のフォント (mathSymbol) にも無い記号・矢印 (⎋・⌃ など) の後備にも使う */
  math: FontSpec;
  /** 等幅のフォント */
  mono: readonly FontSpec[];
  /** 欧文と等幅のフォントの斜体 (Italic・Bold Italic。斜体の文字があるときだけ読む。読めなければ立体を傾けて描画する) */
  italic: readonly FontSpec[];
  /** 本文のフォントに無い記号のフォント */
  symbol: FontSpec;
  /** 記号のフォントにも無い絵文字のフォント */
  emoji: FontSpec;
  /** 記号・絵文字のフォントにも無い数学の記号・矢印 (⋮ など) のフォント */
  mathSymbol: FontSpec;
  /**
   * 地域のフォント (Noto Serif・Noto Sans の SC・TC・HK・KR の Regular と Bold)。フォントを指定していない (総称だけを指定した) 文字のうち、
   * 言語 (lang・xml:lang) が中国語・韓国語の文字を、和文のフォントの代わりに、その地域のフォントで組む。その言語の文字があるときだけ、使う太さと
   * 明朝・ゴシックの分を読む。読めなければ、和文のフォントで組む
   */
  regional: readonly FontSpec[];
} = Object.freeze({
  base: frozenSpecs([...FONT_SPECS, ...LATIN_SPECS]),
  math: frozenSpec(MATH_SPEC),
  mono: frozenSpecs(MONO_SPECS),
  italic: frozenSpecs([...LATIN_ITALIC_SPECS, ...MONO_ITALIC_SPECS]),
  symbol: frozenSpec(SYMBOL_SPEC),
  emoji: frozenSpec(EMOJI_SPEC),
  mathSymbol: frozenSpec(MATH_SYMBOL_SPEC),
  regional: frozenSpecs(Object.values(REGIONAL_FONT_SPECS).flatMap((r) => [...r.serif, ...r.sans])),
});

// Area Tree (組んだ結果) をたどる・読み書きする
export { AREA_TREE_SCHEMA_VERSION, childrenOf, walkAreas, walkAreaTree, serializeAreaTree, parseAreaTree, AreaTreeFormatError, documentNodes } from './areaTree';
export type { AreaNode } from './areaTree';
export type {
  AreaTree,
  Area,
  AreaType,
  AreaBase,
  BlockLikeArea,
  SheetArea,
  PageArea,
  RegionBodyArea,
  BlockArea,
  LineArea,
  InlineArea,
  GlyphArea,
  ImageArea,
  RubyArea,
  TateChuYokoArea,
  TableArea,
  TableRowArea,
  TableCellArea,
  BookmarkArea,
  DocumentInfo,
  Annotation,
  LinkTarget,
  FormField,
  BackgroundImage,
  BorderImage,
  BorderStyle,
  BorderSide,
  BorderLineStyle,
  CollapsedSide,
  BorderRadius,
  RadiusLength,
  BoxShadow,
  Outline,
  Edges,
  ObjectPosition,
  ImageRendering,
  WritingMode,
  Rotation,
  AreaResources,
  FontResource,
  ImageResource,
  Rect,
} from './types';
export type { AreaStructure, StructNode, ArtifactKind } from './structure';
export type { ImageOrientation } from './exifOrientation';
