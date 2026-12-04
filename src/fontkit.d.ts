/**
 * fontkit (3.0) の読み込みの型の宣言。fontkit の配布物は型の宣言を持たないので、Kumiori が使う所だけを宣言する
 * (書体・字形の型は src/fontkitTypes.ts)。
 *
 * fontkit 3.0 は ES モジュールだけで、既定の書き出しが無い (`import * as fontkit from 'fontkit'` で読む)。
 * create は、TrueType のコレクション (TTC)・DFont を渡すとコレクションを返すが、Kumiori は 1 つの書体を取り出してから渡すので、書体として宣言する。
 */
declare module 'fontkit' {
  export type BoundingBox = import('./fontkitTypes').BoundingBox;
  export type Path = import('./fontkitTypes').Path;
  export type Glyph = import('./fontkitTypes').Glyph;
  export type GlyphPosition = import('./fontkitTypes').GlyphPosition;
  export type GlyphRun = import('./fontkitTypes').GlyphRun;
  export type Subset = import('./fontkitTypes').Subset;
  export type TypeFeatures = import('./fontkitTypes').TypeFeatures;
  export type Font = import('./fontkitTypes').Font;

  export function create(buffer: Uint8Array, postscriptName?: string): Font;
  export function registerFormat(format: unknown): void;
  export function registerShaper(shaper: unknown, scripts?: string[]): void;
  export let logErrors: boolean;
  export function setDefaultLanguage(lang?: string): void;
}

declare module 'fontkit/shapers/IndicShaper' {
  /** fontkit のインド系の整形 (fontkitShaping.ts が、用字の設定を選ぶ planFeatures を包む) */
  export const IndicShaper: { planFeatures(plan: unknown): void };
}
