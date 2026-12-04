/**
 * fontkit (3.0) の書体・字形・字の並びの型 (Kumiori が使う所だけ)。fontkit の配布物は型の宣言を持たないので、ここで宣言し、
 * fontkit の読み込み (src/fontkit.d.ts の `declare module 'fontkit'`) と、書体を持つ型 (fontManager.ts の LoadedFont など) が使う。
 * 配る型の宣言 (dist-lib/types) は、fontkit の型の宣言の無い利用者の環境でも読めるよう、'fontkit' でなく、このファイルを参照する。
 * 中の名前 (_layoutEngine・_getPath など) は、使う所で、その所の型に変えて読む。
 */
export interface BoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface Path {
  commands: Array<{ command: string; args: number[] }>;
  bbox: BoundingBox;
  cbox: BoundingBox;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  closePath(): void;
  toFunction(): (ctx: unknown) => void;
  toSVG(): string;
}

export interface Glyph {
  id: number;
  codePoints: number[];
  path: Path;
  bbox: BoundingBox;
  cbox: BoundingBox;
  advanceWidth: number;
  render(context: unknown, size: number): void;
  getImageForSize(size: number): unknown;
  layers: unknown[];
}

export interface GlyphPosition {
  xAdvance: number;
  yAdvance: number;
  xOffset: number;
  yOffset: number;
}

export interface GlyphRun {
  glyphs: Glyph[];
  positions: GlyphPosition[];
  script: string;
  language: string | null;
  direction: 'ltr' | 'rtl' | null;
  features: Record<string, boolean>;
  advanceWidth: number;
  advanceHeight: number;
  bbox: BoundingBox;
}

export interface Subset {
  includeGlyph(glyph: number | Glyph): number;
  /** 部分書体のバイト列 (fontkit 2.0 から。1.x の encodeStream の代わり) */
  encode(): Uint8Array;
}

export type TypeFeatures = Record<string, boolean | undefined>;

export interface Font {
  postscriptName: string | null;
  fullName: string | null;
  familyName: string | null;
  subfamilyName: string | null;
  copyright: string | null;
  version: string | null;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  lineGap: number;
  underlinePosition: number;
  underlineThickness: number;
  italicAngle: number;
  capHeight: number;
  xHeight: number;
  bbox: BoundingBox;
  numGlyphs: number;
  characterSet: number[];
  availableFeatures: string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cff: any;
  'OS/2': { sFamilyClass: number; usWidthClass?: number; usWeightClass?: number; [key: string]: unknown };
  head: { macStyle: { italic: boolean; bold?: boolean }; [key: string]: unknown };
  post: { isFixedPitch: boolean; [key: string]: unknown };
  glyphForCodePoint(codePoint: number): Glyph;
  hasGlyphForCodePoint(codePoint: number): boolean;
  glyphsForString(string: string): Glyph[];
  widthOfGlyph(glyphId: number): number;
  layout(string: string, features?: TypeFeatures | string[], script?: string, language?: string, direction?: string): GlyphRun;
  getGlyph(glyphId: number, codePoints?: number[]): Glyph;
  createSubset(): Subset;
}
