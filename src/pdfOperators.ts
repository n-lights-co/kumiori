/**
 * pdfOperators — 描画の命令を作る関数と、色 (ISO 32000-2 §8.4・§8.6・§9.3・§9.4)。
 * pdf-lib 1.17.1 の operators・colors と同じ命令 (引数の数の書き方も同じ) を作る (前は pdf-lib の関数を使っていた)
 */
import { PDFHexString, PDFName, PDFNumber, PDFOperator, PDFOperatorNames as Ops } from './pdfObjects';

const num = (n: number | PDFNumber) => (n instanceof PDFNumber ? n : PDFNumber.of(n));
const name = (n: string | PDFName) => (n instanceof PDFName ? n : PDFName.of(n));

/** 色の種類 */
export enum ColorTypes {
  Grayscale = 'Grayscale',
  RGB = 'RGB',
  CMYK = 'CMYK',
}
export interface Grayscale {
  type: ColorTypes.Grayscale;
  gray: number;
}
export interface RGB {
  type: ColorTypes.RGB;
  red: number;
  green: number;
  blue: number;
}
export interface CMYK {
  type: ColorTypes.CMYK;
  cyan: number;
  magenta: number;
  yellow: number;
  key: number;
}
/** 装置の色 (DeviceGray・DeviceRGB・DeviceCMYK。§8.6.4) */
export type Color = Grayscale | RGB | CMYK;

/** 0〜1 の外の値は誤り (pdf-lib の rgb・cmyk・grayscale と同じ。NaN は通す) */
function inRange(value: number, label: string) {
  if (typeof value !== 'number') throw new Error(`\`${label}\` must be of type \`number\`, but was actually of type \`${typeof value}\``);
  if (value < 0 || value > 1) throw new Error(`\`${label}\` must be at least 0 and at most 1, but was actually ${value}`);
}
export function grayscale(gray: number): Grayscale {
  inRange(gray, 'gray');
  return { type: ColorTypes.Grayscale, gray };
}
export function rgb(red: number, green: number, blue: number): RGB {
  inRange(red, 'red');
  inRange(green, 'green');
  inRange(blue, 'blue');
  return { type: ColorTypes.RGB, red, green, blue };
}
export function cmyk(cyan: number, magenta: number, yellow: number, key: number): CMYK {
  inRange(cyan, 'cyan');
  inRange(magenta, 'magenta');
  inRange(yellow, 'yellow');
  inRange(key, 'key');
  return { type: ColorTypes.CMYK, cyan, magenta, yellow, key };
}

/** 塗りの色 (g・rg・k) */
export function setFillingColor(color: Color): PDFOperator {
  return color.type === ColorTypes.Grayscale
    ? PDFOperator.of(Ops.NonStrokingColorGray, [num(color.gray)])
    : color.type === ColorTypes.RGB
      ? PDFOperator.of(Ops.NonStrokingColorRgb, [num(color.red), num(color.green), num(color.blue)])
      : PDFOperator.of(Ops.NonStrokingColorCmyk, [num(color.cyan), num(color.magenta), num(color.yellow), num(color.key)]);
}
/** 線の色 (G・RG・K) */
export function setStrokingColor(color: Color): PDFOperator {
  return color.type === ColorTypes.Grayscale
    ? PDFOperator.of(Ops.StrokingColorGray, [num(color.gray)])
    : color.type === ColorTypes.RGB
      ? PDFOperator.of(Ops.StrokingColorRgb, [num(color.red), num(color.green), num(color.blue)])
      : PDFOperator.of(Ops.StrokingColorCmyk, [num(color.cyan), num(color.magenta), num(color.yellow), num(color.key)]);
}

export const pushGraphicsState = () => PDFOperator.of(Ops.PushGraphicsState);
export const popGraphicsState = () => PDFOperator.of(Ops.PopGraphicsState);
export const concatTransformationMatrix = (a: number | PDFNumber, b: number | PDFNumber, c: number | PDFNumber, d: number | PDFNumber, e: number | PDFNumber, f: number | PDFNumber) =>
  PDFOperator.of(Ops.ConcatTransformationMatrix, [num(a), num(b), num(c), num(d), num(e), num(f)]);
/** 破線 (d。配列は数を空白で区切った文字で書く。pdf-lib と同じ) */
export const setDashPattern = (dashArray: (number | PDFNumber)[], dashPhase: number | PDFNumber) => PDFOperator.of(Ops.SetLineDashPattern, [`[${dashArray.map(num).join(' ')}]`, num(dashPhase)]);
export const setLineWidth = (width: number | PDFNumber) => PDFOperator.of(Ops.SetLineWidth, [num(width)]);
export const setGraphicsState = (state: string | PDFName) => PDFOperator.of(Ops.SetGraphicsStateParams, [name(state)]);
export const moveTo = (x: number | PDFNumber, y: number | PDFNumber) => PDFOperator.of(Ops.MoveTo, [num(x), num(y)]);
export const lineTo = (x: number | PDFNumber, y: number | PDFNumber) => PDFOperator.of(Ops.LineTo, [num(x), num(y)]);
export const closePath = () => PDFOperator.of(Ops.ClosePath);
export const fill = () => PDFOperator.of(Ops.FillNonZero);
export const stroke = () => PDFOperator.of(Ops.StrokePath);
export const fillAndStroke = () => PDFOperator.of(Ops.FillNonZeroAndStroke);
export const beginText = () => PDFOperator.of(Ops.BeginText);
export const endText = () => PDFOperator.of(Ops.EndText);
export const setFontAndSize = (font: string | PDFName, size: number | PDFNumber) => PDFOperator.of(Ops.SetFontAndSize, [name(font), num(size)]);
export const showText = (text: PDFHexString) => PDFOperator.of(Ops.ShowText, [text]);

/** 字の描画のモード (Tr。§9.3.6 の表 104) */
export enum TextRenderingMode {
  Fill = 0,
  Outline = 1,
  FillAndOutline = 2,
  Invisible = 3,
  FillAndClip = 4,
  OutlineAndClip = 5,
  FillAndOutlineAndClip = 6,
  Clip = 7,
}
export const setTextRenderingMode = (mode: TextRenderingMode) => PDFOperator.of(Ops.SetTextRenderingMode, [num(mode)]);

/**
 * 塗った矩形の命令 (pdf-lib の page.drawRectangle に、塗りの色・線の幅 0・回転とゆがみ 0 を渡したときと同じ命令の並び:
 * q・塗りの色・線の幅・破線なし・位置への移動・回転 0・ゆがみ 0・4 辺の道・塗り・Q)
 */
export function filledRectangle(x: number, y: number, width: number, height: number, color: Color): PDFOperator[] {
  return [
    pushGraphicsState(),
    setFillingColor(color),
    setLineWidth(0),
    setDashPattern([], 0),
    concatTransformationMatrix(1, 0, 0, 1, x, y),
    concatTransformationMatrix(Math.cos(0), Math.sin(0), -Math.sin(0), Math.cos(0), 0, 0),
    concatTransformationMatrix(1, Math.tan(0), Math.tan(0), 1, 0, 0),
    moveTo(0, 0),
    lineTo(0, height),
    lineTo(width, height),
    lineTo(width, 0),
    closePath(),
    fill(),
    popGraphicsState(),
  ];
}
