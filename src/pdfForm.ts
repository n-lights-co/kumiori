/**
 * pdfForm — PDF のフォームの欄 (AcroForm。ISO 32000-2 §12.7) を書く。
 *
 * 文書の AcroForm の辞書 (§12.7.3)・欄の辞書 (§12.7.4)・欄の注釈 (Widget。§12.5.6.19)・欄の見た目のストリーム (§12.5.5) と、
 * 欄の文字を描く標準のフォント (Helvetica・ZapfDingbats。§9.6.2.2) を書く。前は pdf-lib のフォーム (getForm・createTextField など・
 * updateAppearances・embedFont(StandardFonts)) を使っていた。前と同じ PDF のバイト列になるように、pdf-lib 1.17.1 (MIT。THIRD_PARTY_NOTICES.md の 1 節) の
 * 作り方を写した:
 *  - 番号を取る順 (AcroForm の辞書 → 欄 → 欄の注釈 → 見た目のストリーム) と、辞書の項目の並び
 *  - 欄を作ったとき・注釈を置いたときに、pdf-lib の既定の見た目 (枠・背景・チェックの印・ラジオの丸・文字) を作ること。後で Kumiori が見た目を替えても、
 *    前の見た目のストリームは文書に残る (pdf-lib も消さない)
 *  - 欄の文字の大きさ (自動のときは、欄に収まる大きさを 4pt から 1pt ずつ増やして探す)・行の分け方・文字の位置
 *  - 書き出しの前に、見た目を作り直す印の付いた欄の見た目を作り直すこと (updateFieldAppearances。そのとき、既定の Helvetica を 1 つ足す)
 * Kumiori は、欄の名前に、組んだ文書の欄の名前を使う (点で区切った名前は、点の前を親の欄 (非終端の欄) にする。§12.7.4.2)。
 */
import { PDFArray, type PDFContext, PDFDict, PDFHexString, PDFName, PDFNumber, type PDFObject, PDFOperator, PDFOperatorNames as Ops, PDFRef, PDFStream, PDFString } from './pdfObjects';
import { type PDFDocument, type PDFPage } from './pdfDocument';
import { type Color, cmyk, grayscale, rgb, setFillingColor, setStrokingColor } from './pdfOperators';
import { HELVETICA_METRICS, ZAPF_DINGBATS_METRICS, helveticaCodeWidth, helveticaKern, winAnsiCode, zapfDingbatsGlyph } from './standardFontWidths';

const N = (s: string) => PDFName.of(s);
const num = (n: number) => PDFNumber.of(n);

// ---- 欄の文字のフォント ----

/** 欄の見た目の文字を描くフォント (標準のフォント (StandardFont) と、埋め込むフォント (pdfFont.ts の PdfFont)) */
export interface FormFont {
  /** 資源の辞書の名前 */
  readonly name: string;
  /** フォントの辞書の番号 */
  readonly ref: PDFRef;
  encodeText(text: string): PDFHexString;
  widthOfTextAtSize(text: string, size: number): number;
  heightAtSize(size: number, options?: { descender?: boolean }): number;
}

/** 標準のフォントの名前 (Kumiori は、欄の見た目に、この 2 つだけを使う) */
export type StandardFontName = 'Helvetica' | 'ZapfDingbats';

/** 文書ごとの、まだ辞書を書いていない標準のフォント (書き出しの前の flushPdf で書く。pdf-lib の flush と同じ時) */
const docStandardFonts = new WeakMap<PDFDocument, StandardFont[]>();

/**
 * 標準のフォント (埋め込まない Type 1。§9.6.2.2)。作ったときに番号を取り、書き出しの前 (embedStandardFonts) に辞書を書く。
 * Helvetica は WinAnsiEncoding (附属書 D.2)、ZapfDingbats は組み込みの符号化
 */
export class StandardFont implements FormFont {
  readonly ref: PDFRef;
  constructor(
    private readonly pdf: PDFDocument,
    readonly name: StandardFontName,
  ) {
    this.ref = pdf.context.nextRef();
    let list = docStandardFonts.get(pdf);
    if (!list) docStandardFonts.set(pdf, (list = []));
    list.push(this);
  }
  /** 字の [符号, 送り] (符号にできない字は誤り。pdf-lib と同じ文の誤り) */
  private glyphs(text: string): Array<[number, number]> {
    return Array.from(text, (ch) => {
      const cp = ch.codePointAt(0)!;
      if (this.name === 'Helvetica') {
        const code = winAnsiCode(cp);
        if (code !== undefined) return [code, helveticaCodeWidth(code)];
      } else {
        const g = zapfDingbatsGlyph(cp);
        if (g) return [g[0], g[1]];
      }
      throw new Error(`${this.name === 'Helvetica' ? 'WinAnsi' : 'ZapfDingbats'} cannot encode "${String.fromCharCode(cp)}" (0x${cp.toString(16).padStart(4, '0')})`);
    });
  }
  encodeText(text: string): PDFHexString {
    return PDFHexString.of(
      this.glyphs(text)
        .map(([code]) => code.toString(16).padStart(2, '0').toUpperCase())
        .join(''),
    );
  }
  /** 字の送りの和 (Helvetica はカーニングの対を足す) */
  widthOfTextAtSize(text: string, size: number): number {
    const g = this.glyphs(text);
    let total = 0;
    for (let i = 0; i < g.length; i++) total += g[i][1] + (this.name === 'Helvetica' && i + 1 < g.length ? helveticaKern(g[i][0], g[i + 1][0]) : 0);
    return total * (size / 1000);
  }
  /** 字の高さ (Ascender から Descender。無ければ FontBBox。descender: false なら Descender を引く) */
  heightAtSize(size: number, options: { descender?: boolean } = {}): number {
    const m = this.name === 'Helvetica' ? HELVETICA_METRICS : { ...ZAPF_DINGBATS_METRICS, ascender: 0, descender: 0 };
    const top = m.ascender || m.bbox[3];
    const bottom = m.descender || m.bbox[1];
    let h = top - bottom;
    if (options.descender === false) h += m.descender || 0;
    return (h / 1000) * size;
  }
  /** フォントの辞書を書く (同じ番号に、何度書いてもよい) */
  embed(): void {
    this.pdf.context.assign(this.ref, this.pdf.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: this.name, Encoding: this.name === 'Helvetica' ? 'WinAnsiEncoding' : undefined }));
  }
}

/** 文書の標準のフォントの辞書を書く (書き出しの前の flushPdf から) */
export function embedStandardFonts(pdf: PDFDocument): void {
  for (const f of docStandardFonts.get(pdf) ?? []) f.embed();
}

// ---- 描画の命令 (pdf-lib の operators・operations と同じ命令の並び) ----

const op = (name: Ops, ...args: number[]) => PDFOperator.of(name, args.map(num));
const pushGS = () => PDFOperator.of(Ops.PushGraphicsState);
const popGS = () => PDFOperator.of(Ops.PopGraphicsState);
const cm = (a: number, b: number, c: number, d: number, e: number, f: number) => op(Ops.ConcatTransformationMatrix, a, b, c, d, e, f);
const translate = (x: number, y: number) => cm(1, 0, 0, 1, x, y);
const rotateRadians = (a: number) => cm(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0);
const rotateDegrees = (d: number) => rotateRadians((d * Math.PI) / 180);
const skewRadians = (x: number, y: number) => cm(1, Math.tan(x), Math.tan(y), 1, 0, 0);
const moveTo = (x: number, y: number) => op(Ops.MoveTo, x, y);
const lineTo = (x: number, y: number) => op(Ops.LineTo, x, y);
const curveTo = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => op(Ops.AppendBezierCurve, x1, y1, x2, y2, x3, y3);
const closePath = () => PDFOperator.of(Ops.ClosePath);
const setLineWidth = (w: number) => op(Ops.SetLineWidth, w);
const noDash = () => PDFOperator.of(Ops.SetLineDashPattern, ['[]', num(0)]);
const paint = (color: Color | undefined, borderColor: Color | undefined, borderWidth: number) =>
  color && borderWidth ? PDFOperator.of(Ops.FillNonZeroAndStroke) : color ? PDFOperator.of(Ops.FillNonZero) : borderColor ? PDFOperator.of(Ops.StrokePath) : closePath();

/** 矩形 (pdf-lib の drawRectangle の、回転とゆがみ 0 のもの) */
function drawRectangle(o: { x: number; y: number; width: number; height: number; borderWidth: number; color?: Color; borderColor?: Color }): PDFOperator[] {
  return [
    pushGS(),
    ...(o.color ? [setFillingColor(o.color)] : []),
    ...(o.borderColor ? [setStrokingColor(o.borderColor)] : []),
    setLineWidth(o.borderWidth),
    noDash(),
    translate(o.x, o.y),
    rotateRadians(0),
    skewRadians(0, 0),
    moveTo(0, 0),
    lineTo(0, o.height),
    lineTo(o.width, o.height),
    lineTo(o.width, 0),
    closePath(),
    paint(o.color, o.borderColor, o.borderWidth),
    popGS(),
  ];
}

const KAPPA = 4.0 * ((Math.sqrt(2) - 1.0) / 3.0);
/** 楕円 (pdf-lib の drawEllipse の、回転を渡さないもの) */
function drawEllipse(o: { x: number; y: number; xScale: number; yScale: number; borderWidth: number; color?: Color; borderColor?: Color }): PDFOperator[] {
  const x = o.x - o.xScale;
  const y = o.y - o.yScale;
  const ox = o.xScale * KAPPA;
  const oy = o.yScale * KAPPA;
  const xe = x + o.xScale * 2;
  const ye = y + o.yScale * 2;
  const xm = x + o.xScale;
  const ym = y + o.yScale;
  return [
    pushGS(),
    ...(o.color ? [setFillingColor(o.color)] : []),
    ...(o.borderColor ? [setStrokingColor(o.borderColor)] : []),
    setLineWidth(o.borderWidth),
    noDash(),
    pushGS(),
    moveTo(x, ym),
    curveTo(x, ym - oy, xm - ox, y, xm, y),
    curveTo(xm + ox, y, xe, ym - oy, xe, ym),
    curveTo(xe, ym + oy, xm + ox, ye, xm, ye),
    curveTo(xm - ox, ye, x, ym + oy, x, ym),
    popGS(),
    paint(o.color, o.borderColor, o.borderWidth),
    popGS(),
  ];
}

/** チェックの印 (3 点の折れ線。pdf-lib の drawCheckMark と同じ点) */
function drawCheckMark(o: { x: number; y: number; size: number; thickness: number; color?: Color }): PDFOperator[] {
  const p2x = -1 + 0.75;
  const p2y = -1 + 0.51;
  const p3y = 1 - 0.525;
  const p3x = 1 - 0.31;
  const p1x = -1 + 0.325;
  const p1y = -((p1x - p2x) * (p3x - p2x)) / (p3y - p2y) + p2y;
  return [
    pushGS(),
    ...(o.color ? [setStrokingColor(o.color)] : []),
    setLineWidth(o.thickness),
    translate(o.x, o.y),
    moveTo(p1x * o.size, p1y * o.size),
    lineTo(p2x * o.size, p2y * o.size),
    lineTo(p3x * o.size, p3y * o.size),
    PDFOperator.of(Ops.StrokePath),
    popGS(),
  ];
}

/** 回転 0 の注釈の、見た目の座標の置き方 (pdf-lib の rotateInPlace の 0 度) */
const rotateNone = () => [translate(0, 0), rotateDegrees(0)];

/** 文字の行 (pdf-lib の TextPosition) */
interface TextLine {
  text: string;
  encoded: PDFHexString;
  x: number;
  y: number;
  width: number;
  height: number;
}

function drawTextLines(lines: TextLine[], color: Color, font: string, size: number): PDFOperator[] {
  const out = [PDFOperator.of(Ops.BeginText), setFillingColor(color), PDFOperator.of(Ops.SetFontAndSize, [N(font), num(size)])];
  for (const l of lines) out.push(op(Ops.SetTextMatrix, Math.cos(0), Math.sin(0) + Math.tan(0), -Math.sin(0) + Math.tan(0), Math.cos(0), l.x, l.y), PDFOperator.of(Ops.ShowText, [l.encoded]));
  out.push(PDFOperator.of(Ops.EndText));
  return out;
}

function clipArea(x: number, y: number, width: number, height: number, borderWidth: number, padding: number): PDFOperator[] {
  const cx = x + borderWidth / 2 + padding;
  const cy = y + borderWidth / 2 + padding;
  const cw = width - (borderWidth / 2 + padding) * 2;
  const ch = height - (borderWidth / 2 + padding) * 2;
  return [moveTo(cx, cy), lineTo(cx, cy + ch), lineTo(cx + cw, cy + ch), lineTo(cx + cw, cy), closePath(), PDFOperator.of(Ops.ClipNonZero), PDFOperator.of(Ops.EndPath)];
}

const markedText = (lines: PDFOperator[]) => [PDFOperator.of(Ops.BeginMarkedContent, [N('Tx')]), pushGS(), ...lines, popGS(), PDFOperator.of(Ops.EndMarkedContent)];

// ---- 文字の置き方 (pdf-lib の layout と同じ) ----

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
const cleanText = (t: string) => t.replace(/\t|\u0085|\u2028|\u2029/g, '    ').replace(/[\b\v]/g, '');
const mergeLines = (t: string) => t.replace(/[\n\f\r\u000B]/g, ' ');
const lineSplit = (t: string) => t.split(/[\n\f\r\u000B]/);

/** 欄に収まる、いちばん大きい文字の大きさ (4pt から 1pt ずつ増やして、収まらなくなる 1 つ前。500pt まで) */
function computeFontSize(lines: string[], font: FormFont, bounds: Bounds, multiline = false): number {
  let size = 4;
  while (size < 500) {
    let used = 0;
    for (const line of lines) {
      used += 1;
      const words = line.split(' ');
      let rest = bounds.width;
      for (let i = 0; i < words.length; i++) {
        const w = font.widthOfTextAtSize(i === words.length - 1 ? words[i] : words[i] + ' ', size);
        rest -= w;
        if (rest <= 0) {
          used += 1;
          rest = bounds.width - w;
        }
      }
    }
    if (!multiline && used > lines.length) return size - 1;
    const h = font.heightAtSize(size);
    if ((h + h * 0.2) * used > Math.abs(bounds.height)) return size - 1;
    size += 1;
  }
  return size;
}

type Alignment = 0 | 1 | 2;
const alignedX = (a: Alignment, b: Bounds, width: number) => (a === 1 ? b.x + b.width / 2 - width / 2 : a === 2 ? b.x + b.width - width : b.x);

function layoutSingleline(text: string, alignment: Alignment, fontSize: number | undefined, font: FormFont, bounds: Bounds): { line: TextLine; fontSize: number } {
  const line = mergeLines(cleanText(text));
  if (fontSize === undefined || fontSize === 0) fontSize = computeFontSize([line], font, bounds);
  const encoded = font.encodeText(line);
  const width = font.widthOfTextAtSize(line, fontSize);
  const height = font.heightAtSize(fontSize, { descender: false });
  return { fontSize, line: { text: line, encoded, width, height, x: alignedX(alignment, bounds, width), y: bounds.y + (bounds.height / 2 - height / 2) } };
}

function lastIndexOfWhitespace(line: string): number | undefined {
  for (let i = line.length; i > 0; i--) if (/\s/.test(line[i])) return i; // Unicode の空白: 折り返せる空白の字 (U+3000 も)
  return undefined;
}

function layoutMultiline(text: string, alignment: Alignment, fontSize: number | undefined, font: FormFont, bounds: Bounds): { lines: TextLine[]; fontSize: number; lineHeight: number } {
  const lines = lineSplit(cleanText(text));
  if (fontSize === undefined || fontSize === 0) fontSize = computeFontSize(lines, font, bounds, true);
  const size = fontSize;
  const height = font.heightAtSize(size);
  const lineHeight = height + height * 0.2;
  const out: TextLine[] = [];
  let y = bounds.y + bounds.height;
  for (const l of lines) {
    let rest: string | undefined = l;
    while (rest !== undefined) {
      const input: string = rest;
      let cut = input.length;
      let piece: { line: string; encoded: PDFHexString; width: number; remainder?: string } | undefined;
      while (cut > 0) {
        const line = input.substring(0, cut);
        const encoded = font.encodeText(line);
        const width = font.widthOfTextAtSize(line, size);
        if (width < bounds.width) {
          piece = { line, encoded, width, remainder: input.substring(cut) || undefined };
          break;
        }
        cut = lastIndexOfWhitespace(line) ?? 0;
      }
      piece ??= { line: input, encoded: font.encodeText(input), width: font.widthOfTextAtSize(input, size), remainder: undefined };
      y -= lineHeight;
      out.push({ text: piece.line, encoded: piece.encoded, width: piece.width, height, x: alignedX(alignment, bounds, piece.width), y });
      rest = piece.remainder?.trim(); // Unicode の空白: 折り返した所の空白 (U+3000 も。lastIndexOfWhitespace と同じ組) を次の行の頭から除く
    }
  }
  return { lines: out, fontSize: size, lineHeight };
}

// ---- 既定の見た目の文字の大きさ・色 (DA。§12.7.4.3) ----

/** 文字列の中で、最後に合う所 (pdf-lib の findLastMatch) */
function findLastMatch(value: string, regex: RegExp): { match?: RegExpMatchArray; pos: number } {
  let pos = 0;
  let last: RegExpMatchArray | undefined;
  while (pos < value.length) {
    const m = value.substring(pos).match(regex);
    if (!m) return { match: last, pos };
    last = m;
    pos += (m.index ?? 0) + m[0].length;
  }
  return { match: last, pos };
}

const TF = /\/([^\0\t\n\f\r ]+)[\0\t\n\f\r ]+(\d*\.\d+|\d+)[\0\t\n\f\r ]+Tf/;
const TF_SET = /\/([^\0\t\n\f\r ]+)[\0\t\n\f\r ]*(\d*\.\d+|\d+)?[\0\t\n\f\r ]+Tf/;
const COLOR = /(\d*\.\d+|\d+)[\0\t\n\f\r ]*(\d*\.\d+|\d+)?[\0\t\n\f\r ]*(\d*\.\d+|\d+)?[\0\t\n\f\r ]*(\d*\.\d+|\d+)?[\0\t\n\f\r ]+(g|rg|k)/;

/** 辞書の DA (文字列) */
function daOf(dict: PDFDict): string | undefined {
  const da = dict.lookup(N('DA'));
  return da instanceof PDFHexString ? da.decodeText() : da instanceof PDFString ? da.asString() : undefined;
}
const setDa = (dict: PDFDict, da: string) => dict.set(N('DA'), PDFString.of(da));
function daFontSize(dict: PDFDict): number | undefined {
  const m = findLastMatch(daOf(dict) ?? '', TF).match ?? [];
  const n = Number(m[2]);
  return isFinite(n) ? n : undefined;
}
function daColor(dict: PDFDict): Color | undefined {
  const [, c1, c2, c3, c4, space] = findLastMatch(daOf(dict) ?? '', COLOR).match ?? [];
  if (space === 'g' && c1) return grayscale(Number(c1));
  if (space === 'rg' && c1 && c2 && c3) return rgb(Number(c1), Number(c2), Number(c3));
  if (space === 'k' && c1 && c2 && c3 && c4) return cmyk(Number(c1), Number(c2), Number(c3), Number(c4));
  return undefined;
}
function updateDa(dict: PDFDict, color: Color, font?: FormFont, fontSize = 0) {
  setDa(dict, [setFillingColor(color).toString(), PDFOperator.of(Ops.SetFontAndSize, [N(font?.name ?? 'dummy__noop'), num(fontSize)]).toString()].join('\n'));
}
const componentsOf = (c: Color): number[] => (c.type === 'Grayscale' ? [c.gray] : c.type === 'RGB' ? [c.red, c.green, c.blue] : [c.cyan, c.magenta, c.yellow, c.key]);
function colorOf(comps: number[] | undefined, scale = 1): Color | undefined {
  return comps?.length === 1 ? grayscale(comps[0] * scale) : comps?.length === 3 ? rgb(comps[0] * scale, comps[1] * scale, comps[2] * scale) : comps?.length === 4 ? cmyk(comps[0] * scale, comps[1] * scale, comps[2] * scale, comps[3] * scale) : undefined;
}

// ---- 欄の注釈 (Widget) ----

/** 欄の注釈 (§12.5.6.19) */
export class Widget {
  constructor(readonly dict: PDFDict) {}
  /** Rect の矩形 (x・y・幅・高さ) */
  getRectangle(): Bounds {
    const r = this.dict.lookup(N('Rect'), PDFArray);
    if (!r) return { x: 0, y: 0, width: 0, height: 0 };
    const [x0, y0, x1, y1] = [0, 1, 2, 3].map((i) => r.lookup(i, PDFNumber).asNumber());
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }
  private mkDict(): PDFDict | undefined {
    const mk = this.dict.lookup(N('MK'));
    return mk instanceof PDFDict ? mk : undefined;
  }
  /** 見た目の特徴の辞書 (MK。§12.5.6.19 の表 192) */
  getAppearanceCharacteristics(): { dict: PDFDict } | undefined {
    const mk = this.mkDict();
    return mk ? { dict: mk } : undefined;
  }
  getOrCreateAppearanceCharacteristics(): { dict: PDFDict } {
    let mk = this.mkDict();
    if (!mk) this.dict.set(N('MK'), (mk = this.dict.context.obj({})));
    return { dict: mk };
  }
  private numbers(key: string): number[] | undefined {
    const a = this.mkDict()?.lookup(N(key));
    if (!(a instanceof PDFArray)) return undefined;
    return a.asArray().flatMap((v) => (v instanceof PDFNumber ? [v.asNumber()] : []));
  }
  private borderWidth(): number {
    const bs = this.dict.lookup(N('BS'));
    if (!(bs instanceof PDFDict)) return 0;
    const w = bs.lookup(N('W'));
    return w instanceof PDFNumber ? w.asNumber() : 1;
  }
  private rotation(): 0 | 90 | 180 | 270 {
    const r = this.mkDict()?.lookup(N('R'));
    const q = ((r instanceof PDFNumber ? r.asNumber() : 0) / 90) % 4;
    return q === 1 ? 90 : q === 2 ? 180 : q === 3 ? 270 : 0;
  }
  /** 見た目を作るのに使う値 (枠の幅・回転・枠と背景の色・ラベル) */
  appearanceInputs() {
    const rect = this.getRectangle();
    const rotation = this.rotation();
    const turned = rotation === 90 || rotation === 270;
    const mk = this.mkDict();
    const ca = mk?.lookup(N('CA'));
    const ac = mk?.lookup(N('AC'));
    const text = (v: PDFObject | undefined) => (v instanceof PDFHexString || v instanceof PDFString ? v.decodeText() : undefined);
    return {
      rect,
      borderWidth: this.borderWidth(),
      width: turned ? rect.height : rect.width,
      height: turned ? rect.width : rect.height,
      rotate: rotation === 0 ? rotateNone() : rotation === 90 ? [translate(rect.width, 0), rotateDegrees(90)] : rotation === 180 ? [translate(rect.width, rect.height), rotateDegrees(180)] : [translate(0, rect.height), rotateDegrees(270)],
      borderColor: colorOf(this.numbers('BC')),
      background: colorOf(this.numbers('BG')),
      downBackground: colorOf(this.numbers('BG'), 0.8),
      caption: text(ca),
      downCaption: text(ac),
    };
  }
  /** 見た目の辞書 (AP。無ければ作る) */
  private ensureAP(): PDFDict {
    let ap = this.dict.lookupMaybe(N('AP'), PDFDict);
    if (!ap) this.dict.set(N('AP'), (ap = this.dict.context.obj({})));
    return ap;
  }
  /** 通常の見た目 (N) のストリームか辞書 */
  normal(): PDFObject | undefined {
    const ap = this.dict.lookupMaybe(N('AP'), PDFDict);
    return ap?.lookup(N('N'));
  }
  /** オンの見た目の名前 (N の辞書の、Off でない最初の鍵) */
  getOnValue(): PDFName | undefined {
    const n = this.normal();
    if (n instanceof PDFDict) for (const k of n.keys()) if (k !== N('Off')) return k;
    return undefined;
  }
  getAppearanceState(): PDFName | undefined {
    const s = this.dict.lookup(N('AS'));
    return s instanceof PDFName ? s : undefined;
  }
  setAppearanceState(state: PDFName): void {
    this.dict.set(N('AS'), state);
  }
  /** 通常・押した時の見た目を入れる (R は消す。押した時が無ければ D も消す) */
  setAppearances(normal: PDFRef | PDFDict, down?: PDFRef | PDFDict): void {
    this.ensureAP().set(N('N'), normal);
    this.dict.lookupMaybe(N('AP'), PDFDict)?.delete(N('R'));
    if (down) this.ensureAP().set(N('D'), down);
    else this.dict.lookupMaybe(N('AP'), PDFDict)?.delete(N('D'));
  }
}

// ---- 欄 ----

/** 欄の旗 (Ff。§12.7.4.1 の表 227・§12.7.5.2.1 の表 229・§12.7.5.3 の表 231・§12.7.5.4 の表 233) */
const FF = { DoNotScroll: 1 << 23, ReadOnly: 1 << 0, Required: 1 << 1, Multiline: 1 << 12, Password: 1 << 13, RichText: 1 << 25, Radio: 1 << 15, PushButton: 1 << 16, RadiosInUnison: 1 << 25, Combo: 1 << 17, Edit: 1 << 18, MultiSelect: 1 << 21, Sort: 1 << 19, Comb: 1 << 24, FileSelect: 1 << 20 } as const;

/** 欄の置き方 (pdf-lib の FieldAppearanceOptions のうち、Kumiori が渡すもの。項目があるか (in) で既定の値が変わる所も同じ) */
export interface FieldPlacement {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  textColor?: Color;
  backgroundColor?: Color;
  borderColor?: Color;
  borderWidth?: number;
  font?: FormFont;
}

/** 欄の辞書 (§12.7.4)。非終端の欄 (子の欄を持つもの) も、この形 */
class AcroField {
  constructor(
    readonly dict: PDFDict,
    readonly ref: PDFRef,
  ) {}
  partialName(): string | undefined {
    const t = this.dict.lookup(N('T'));
    return t instanceof PDFString || t instanceof PDFHexString ? t.decodeText() : undefined;
  }
  setPartialName(name: string): void {
    if (!name) this.dict.delete(N('T'));
    else this.dict.set(N('T'), PDFHexString.fromText(name));
  }
  private parent(): AcroField | undefined {
    const p = this.dict.get(N('Parent'));
    return p instanceof PDFRef ? new AcroField(this.dict.lookup(N('Parent'), PDFDict), p) : undefined;
  }
  fullName(): string | undefined {
    const p = this.parent();
    return p ? `${p.fullName()}.${this.partialName()}` : this.partialName();
  }
  setParent(ref: PDFRef | undefined): void {
    if (!ref) this.dict.delete(N('Parent'));
    else this.dict.set(N('Parent'), ref);
  }
  /** 親をたどって引く値 (§12.7.4.1 の受け継ぐ項目) */
  inherited(key: string): PDFObject | undefined {
    for (let f: AcroField | undefined = this; f; f = f.parent()) {
      const v = f.dict.get(N(key));
      if (v) return v;
    }
    return undefined;
  }
  flags(): number {
    const ff = this.dict.context.lookupMaybe(this.inherited('Ff'), PDFNumber);
    return ff?.asNumber() ?? 0;
  }
  hasFlag(flag: number): boolean {
    return (this.flags() & flag) !== 0;
  }
  setFlagTo(flag: number, on: boolean): void {
    const f = this.flags();
    this.dict.set(N('Ff'), num(on ? f | flag : f & ~flag));
  }
  kids(): PDFArray | undefined {
    return this.dict.lookupMaybe(N('Kids'), PDFArray);
  }
  /** 子 (Kids。無ければ作る) */
  normalizedKids(initial: PDFObject[]): PDFArray {
    let k = this.kids();
    if (!k) this.dict.set(N('Kids'), (k = this.dict.context.obj(initial)));
    return k;
  }
  /** 子の欄の注釈 (Kids が無ければ、欄の辞書そのもの) */
  getWidgets(): Widget[] {
    const k = this.kids();
    if (!k) return [new Widget(this.dict)];
    return k.asArray().map((_, i) => new Widget(k.lookup(i, PDFDict)));
  }
  /** 子の欄 (T のある辞書。非終端の欄か終端の欄か (§12.7.4.1)) */
  childFields(): AcroField[] {
    return fieldsIn(this.kids());
  }
  /** 子に欄があるか (非終端の欄) */
  isNonTerminal(): boolean {
    const k = this.kids();
    return !!k && k.asArray().some((_, i) => {
      const d = k.lookup(i);
      return d instanceof PDFDict && d.has(N('T'));
    });
  }
  /** 既定の見た目 (DA) の文字の大きさを替える (Tf の大きさだけを書き換える) */
  setFontSize(size: number): void {
    const name = this.fullName() ?? '';
    const da = daOf(this.dict);
    if (!da) throw new Error(`No /DA (default appearance) entry found for field: ${name}`);
    const m = findLastMatch(da, TF_SET);
    if (!m.match) throw new Error(`No Tf operator found for DA of field: ${name}`);
    const start = da.slice(0, m.pos - m.match[0].length);
    const end = m.pos <= da.length ? da.slice(m.pos) : '';
    setDa(this.dict, `${start} /${m.match[1]} ${size} Tf ${end}`);
  }
}

/** 配列の中の、参照で指す欄の辞書 */
function fieldsIn(arr: PDFArray | undefined): AcroField[] {
  if (!arr) return [];
  const out: AcroField[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const ref = arr.get(i);
    const d = arr.lookup(i);
    if (ref instanceof PDFRef && d instanceof PDFDict) out.push(new AcroField(d, ref));
  }
  return out;
}

const positive = (n: number, label: string) => {
  if (![1, 0].includes(Math.sign(n))) throw new Error(`\`${label}\` must be a positive number or 0, but was actually ${n}`);
};
const valueErrorMsg = (value: string, label: string, values: string[]) => `\`${label}\` must be one of ${values.map((v) => `'${v}'`).join(' or ')}, but was actually '${value}'`;

/** 欄 (種類ごとの形の元) */
abstract class FormField {
  readonly acroField: AcroField;
  constructor(
    protected readonly form: PdfForm,
    dict: PDFDict,
    readonly ref: PDFRef,
  ) {
    this.acroField = new AcroField(dict, ref);
  }
  get context(): PDFContext {
    return this.acroField.dict.context;
  }
  getName(): string {
    return this.acroField.fullName() ?? '';
  }
  enableReadOnly(): void {
    this.acroField.setFlagTo(FF.ReadOnly, true);
  }
  enableRequired(): void {
    this.acroField.setFlagTo(FF.Required, true);
  }
  protected markAsDirty(): void {
    this.form.markFieldAsDirty(this.ref);
  }
  protected markAsClean(): void {
    this.form.markFieldAsClean(this.ref);
  }
  /** 書き出しの前に、見た目を作り直すか */
  abstract needsAppearancesUpdate(): boolean;
  /** 書き出しの前に、既定のフォントで見た目を作り直す */
  abstract defaultUpdateAppearances(font: FormFont): void;
  /** 見た目のストリームがどの注釈にもあるか (無い注釈があれば作り直す) */
  protected hasStreamAppearances(): boolean {
    return this.acroField.getWidgets().every((w) => w.normal() instanceof PDFStream);
  }
  /** オンとオフの見た目の辞書がどの注釈にもあるか */
  protected hasOnOffAppearances(): boolean {
    return this.acroField.getWidgets().every((w) => {
      const n = w.normal();
      const state = w.getAppearanceState();
      return n instanceof PDFDict && !(state && !n.has(state));
    });
  }
  /** 欄の注釈を作る (pdf-lib の createWidget と同じ項目と並び。番号はまだ取らない) */
  protected createWidget(o: { x: number; y: number; width: number; height: number; textColor?: Color; backgroundColor?: Color; borderColor?: Color; borderWidth: number; caption?: string; page: PDFRef }): Widget {
    const ctx = this.context;
    const widget = new Widget(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [0, 0, 0, 0], Parent: this.ref }));
    const b = o.borderWidth / 2;
    const w = o.width + o.borderWidth;
    const h = o.height + o.borderWidth;
    widget.dict.set(N('Rect'), ctx.obj([o.x - b, o.y - b, o.x - b + w, o.y - b + h]));
    widget.dict.set(N('P'), o.page);
    const mk = widget.getOrCreateAppearanceCharacteristics().dict;
    if (o.backgroundColor) mk.set(N('BG'), ctx.obj(componentsOf(o.backgroundColor)));
    mk.set(N('R'), ctx.obj(0));
    if (o.caption) {
      mk.set(N('CA'), PDFHexString.fromText(o.caption));
      mk.delete(N('RC'));
      mk.delete(N('AC'));
    }
    if (o.borderColor) mk.set(N('BC'), ctx.obj(componentsOf(o.borderColor)));
    const bs = ctx.obj({});
    widget.dict.set(N('BS'), bs);
    bs.set(N('W'), ctx.obj(o.borderWidth));
    // 注釈の旗 (§12.5.3 の表 167): Print を立て、Hidden・Invisible を下ろす (pdf-lib と同じく、1 つずつ書く)
    const flags = () => (widget.dict.lookup(N('F')) as PDFNumber | undefined)?.asNumber() ?? 0;
    widget.dict.set(N('F'), num(flags() | (1 << 2)));
    widget.dict.set(N('F'), num(flags() & ~(1 << 1)));
    widget.dict.set(N('F'), num(flags() & ~(1 << 0)));
    if (o.textColor) setDa(this.acroField.dict, (daOf(this.acroField.dict) ?? '') + '\n' + setFillingColor(o.textColor).toString());
    return widget;
  }
  /** 注釈の番号を取り、欄の子にする */
  protected registerWidget(widget: Widget): PDFRef {
    const ref = this.context.register(widget.dict);
    this.acroField.normalizedKids([this.ref]).push(ref);
    return ref;
  }
  /** 見た目のストリーム (Form XObject) の番号を取る */
  protected appearanceStream(widget: Widget, ops: PDFOperator[], font?: FormFont): PDFRef {
    const ctx = this.context;
    const { width, height } = widget.getRectangle();
    return ctx.register(ctx.formXObject(ops, { Resources: font && { Font: { [font.name]: font.ref } }, BBox: ctx.obj([0, 0, width, height]), Matrix: ctx.obj([1, 0, 0, 1, 0, 0]) }));
  }
  /** オンとオフの見た目の辞書 */
  protected onOffAppearance(widget: Widget, ops: { on: PDFOperator[]; off: PDFOperator[] }, onValue: PDFName): PDFDict {
    const on = this.appearanceStream(widget, ops.on);
    const off = this.appearanceStream(widget, ops.off);
    const d = this.context.obj({});
    d.set(onValue, on);
    d.set(N('Off'), off);
    return d;
  }
  /** 文字のある欄 (テキスト・リスト・ドロップダウン・ボタン) の、文字の大きさと色を決めて DA を書く */
  protected textStyle(widget: Widget, font: FormFont, layout: (fontSize: number | undefined) => number): { color: Color; fontSize: number } {
    const widgetColor = daColor(widget.dict);
    const fieldColor = daColor(this.acroField.dict);
    const widgetFontSize = daFontSize(widget.dict);
    const fontSize = layout(widgetFontSize ?? daFontSize(this.acroField.dict));
    const color = widgetColor ?? fieldColor ?? rgb(0, 0, 0);
    updateDa(widgetColor || widgetFontSize !== undefined ? widget.dict : this.acroField.dict, color, font, fontSize);
    return { color, fontSize };
  }
}

/** テキストの欄 (§12.7.5.3) */
export class TextField extends FormField {
  getText(): string | undefined {
    const v = this.context.lookup(this.acroField.inherited('V'));
    if (!(v instanceof PDFString || v instanceof PDFHexString) && this.acroField.hasFlag(FF.RichText)) throw new Error(`Reading rich text fields is not supported: Attempted to read rich text field: ${this.getName()}`);
    return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined;
  }
  getMaxLength(): number | undefined {
    const m = this.acroField.dict.lookup(N('MaxLen'));
    return m instanceof PDFNumber ? m.asNumber() : undefined;
  }
  setText(text: string | undefined): void {
    const max = this.getMaxLength();
    if (max !== undefined && text && text.length > max) throw new Error(`Attempted to set text with length=${text.length} for TextField with maxLength=${max} and name=${this.getName()}`);
    this.markAsDirty();
    this.acroField.setFlagTo(FF.RichText, false);
    if (text) this.acroField.dict.set(N('V'), PDFHexString.fromText(text));
    else this.acroField.dict.delete(N('V'));
  }
  setMaxLength(max: number): void {
    if (typeof max !== 'number' || max < 0 || max > Number.MAX_SAFE_INTEGER) throw new Error(`\`maxLength\` must be at least 0 and at most ${Number.MAX_SAFE_INTEGER}, but was actually ${max}`);
    this.markAsDirty();
    const text = this.getText();
    if (text && text.length > max) throw new Error(`Attempted to set maxLength=${max}, which is less than ${text.length}, the length of this field's current value (name=${this.getName()})`);
    this.acroField.dict.set(N('MaxLen'), num(max));
  }
  enableMultiline(): void {
    this.markAsDirty();
    this.acroField.setFlagTo(FF.Multiline, true);
  }
  enablePassword(): void {
    this.acroField.setFlagTo(FF.Password, true);
  }
  /** 欄に入りきらない文字を入れられないようにする (DoNotScroll。§12.7.5.3 の表 231) */
  disableScrolling(): void {
    this.acroField.setFlagTo(FF.DoNotScroll, true);
  }
  /** 文字の揃え (Q。§12.7.4.3 の表 228: 0 は左、1 は中央、2 は右) */
  setAlignment(q: Alignment): void {
    this.acroField.dict.set(N('Q'), num(q));
    this.markAsDirty();
  }
  setFontSize(size: number): void {
    positive(size, 'fontSize');
    this.acroField.setFontSize(size);
    this.markAsDirty();
  }
  private alignment(): Alignment {
    const q = this.acroField.dict.lookup(N('Q'));
    const n = q instanceof PDFNumber ? q.asNumber() : 0;
    return n === 1 ? 1 : n === 2 ? 2 : 0;
  }
  private combed(): boolean {
    return this.acroField.hasFlag(FF.Comb) && !this.acroField.hasFlag(FF.Multiline) && !this.acroField.hasFlag(FF.Password) && !this.acroField.hasFlag(FF.FileSelect) && this.getMaxLength() !== undefined;
  }
  addToPage(page: PDFPage, o: FieldPlacement = {}): void {
    if (!('textColor' in o)) o.textColor = rgb(0, 0, 0);
    if (!('backgroundColor' in o)) o.backgroundColor = rgb(1, 1, 1);
    if (!('borderColor' in o)) o.borderColor = rgb(0, 0, 0);
    if (!('borderWidth' in o)) o.borderWidth = 1;
    const widget = this.createWidget({ x: o.x ?? 0, y: o.y ?? 0, width: o.width ?? 200, height: o.height ?? 50, textColor: o.textColor, backgroundColor: o.backgroundColor, borderColor: o.borderColor, borderWidth: o.borderWidth ?? 0, page: page.ref });
    const ref = this.registerWidget(widget);
    this.updateWidget(widget, o.font ?? this.form.getDefaultFont());
    page.node.addAnnot(ref);
  }
  needsAppearancesUpdate(): boolean {
    return this.form.fieldIsDirty(this.ref) || !this.hasStreamAppearances();
  }
  defaultUpdateAppearances(font: FormFont): void {
    this.updateAppearances(font);
  }
  updateAppearances(font: FormFont): void {
    for (const w of this.acroField.getWidgets()) this.updateWidget(w, font);
    this.markAsClean();
  }
  private updateWidget(widget: Widget, font: FormFont): void {
    const a = widget.appearanceInputs();
    const text = this.getText() ?? '';
    // 櫛の目の欄 (Comb) は、Kumiori は作らない
    if (this.combed()) throw new Error('Kumiori: combed text fields are not supported');
    const padding = 1;
    const bounds = { x: a.borderWidth + padding, y: a.borderWidth + padding, width: a.width - (a.borderWidth + padding) * 2, height: a.height - (a.borderWidth + padding) * 2 };
    let lines: TextLine[] = [];
    const { color, fontSize } = this.textStyle(widget, font, (size) => {
      if (this.acroField.hasFlag(FF.Multiline)) {
        const l = layoutMultiline(text, this.alignment(), size, font, bounds);
        lines = l.lines;
        return l.fontSize;
      }
      const l = layoutSingleline(text, this.alignment(), size, font, bounds);
      lines = [l.line];
      return l.fontSize;
    });
    const x = a.borderWidth / 2;
    const width = a.width - a.borderWidth;
    const height = a.height - a.borderWidth;
    const ops = [
      ...a.rotate,
      pushGS(),
      ...drawRectangle({ x, y: x, width, height, borderWidth: a.borderWidth, color: a.background, borderColor: a.borderColor }),
      ...clipArea(x, x, width, height, a.borderWidth, padding),
      ...markedText(drawTextLines(lines, color, font.name, fontSize)),
      popGS(),
    ];
    widget.setAppearances(this.appearanceStream(widget, ops, font));
  }
}

/** オンとオフの見た目 (チェックボックス・ラジオボタンの既定の見た目。通常と押した時) */
function onOffOps(draw: (color: Color | undefined, filled: boolean) => PDFOperator[], rotate: PDFOperator[], normal: Color | undefined, down: Color | undefined) {
  return {
    normal: { on: [...rotate, ...draw(normal, true)], off: [...rotate, ...draw(normal, false)] },
    down: { on: [...rotate, ...draw(down, true)], off: [...rotate, ...draw(down, false)] },
  };
}

/** チェックボックスとラジオボタンの、印の色を決めて DA を書く */
function markStyle(widget: Widget, field: AcroField): Color {
  const widgetColor = daColor(widget.dict);
  const color = widgetColor ?? daColor(field.dict) ?? rgb(0, 0, 0);
  updateDa(widgetColor ? widget.dict : field.dict, color);
  return color;
}

/** チェックボックス (§12.7.5.2.3) */
export class CheckBox extends FormField {
  private onValue(): PDFName | undefined {
    return this.acroField.getWidgets()[0]?.getOnValue();
  }
  check(): void {
    const on = this.onValue() ?? N('Yes');
    this.markAsDirty();
    this.setValue(on);
  }
  private setValue(value: PDFName): void {
    if (value !== (this.onValue() ?? N('Yes')) && value !== N('Off')) throw new Error('Attempted to set invalid field value');
    this.acroField.dict.set(N('V'), value);
    for (const w of this.acroField.getWidgets()) w.setAppearanceState(w.getOnValue() === value ? value : N('Off'));
  }
  addToPage(page: PDFPage, o: FieldPlacement = {}): void {
    if (!('textColor' in o)) o.textColor = rgb(0, 0, 0);
    if (!('backgroundColor' in o)) o.backgroundColor = rgb(1, 1, 1);
    if (!('borderColor' in o)) o.borderColor = rgb(0, 0, 0);
    if (!('borderWidth' in o)) o.borderWidth = 1;
    const widget = this.createWidget({ x: o.x ?? 0, y: o.y ?? 0, width: o.width ?? 50, height: o.height ?? 50, textColor: o.textColor, backgroundColor: o.backgroundColor, borderColor: o.borderColor, borderWidth: o.borderWidth ?? 0, page: page.ref });
    const ref = this.registerWidget(widget);
    widget.setAppearanceState(N('Off'));
    this.updateWidget(widget, N('Yes'));
    page.node.addAnnot(ref);
  }
  needsAppearancesUpdate(): boolean {
    return !this.hasOnOffAppearances();
  }
  defaultUpdateAppearances(): void {
    for (const w of this.acroField.getWidgets()) this.updateWidget(w, w.getOnValue() ?? N('Yes'));
    this.markAsClean();
  }
  private updateWidget(widget: Widget, onValue: PDFName): void {
    const a = widget.appearanceInputs();
    const color = markStyle(widget, this.acroField);
    const b = a.borderWidth;
    const draw = (bg: Color | undefined, filled: boolean) => {
      const outline = drawRectangle({ x: b / 2, y: b / 2, width: a.width - b, height: a.height - b, borderWidth: b, color: bg, borderColor: a.borderColor ?? rgb(0, 0, 0) });
      if (!filled) return outline;
      const w = a.width - b;
      const h = a.height - b;
      return [pushGS(), ...outline, ...drawCheckMark({ x: w / 2, y: h / 2, size: Math.min(w, h) / 2, thickness: 1.5, color }), popGS()];
    };
    const ops = onOffOps(draw, a.rotate, a.background, a.downBackground);
    widget.setAppearances(this.onOffAppearance(widget, ops.normal, onValue), this.onOffAppearance(widget, ops.down, onValue));
  }
}

/** ラジオボタンの組 (§12.7.5.2.4) */
export class RadioGroup extends FormField {
  /** 送る値 (Opt) */
  private exportValues(): Array<PDFString | PDFHexString> | undefined {
    const opt = this.acroField.dict.lookupMaybe(N('Opt'), PDFString, PDFHexString, PDFArray);
    if (!opt) return undefined;
    if (!(opt instanceof PDFArray)) return [opt];
    return opt.asArray().flatMap((_, i) => {
      const v = opt.lookup(i);
      return v instanceof PDFString || v instanceof PDFHexString ? [v] : [];
    });
  }
  private onValues(): PDFName[] {
    return this.acroField.getWidgets().flatMap((w) => w.getOnValue() ?? []);
  }
  getOptions(): string[] {
    return (this.exportValues() ?? this.onValues()).map((v) => v.decodeText());
  }
  select(option: string): void {
    const valid = this.getOptions();
    if (!valid.includes(option)) throw new TypeError(valueErrorMsg(option, 'option', valid));
    this.markAsDirty();
    const on = this.onValues();
    const ex = this.exportValues();
    if (ex) ex.forEach((v, i) => v.decodeText() === option && this.setValue(on[i]));
    else on.forEach((v) => v.decodeText() === option && this.setValue(v));
  }
  private setValue(value: PDFName): void {
    if (!this.onValues().includes(value) && value !== N('Off')) throw new Error('Attempted to set invalid field value');
    this.acroField.dict.set(N('V'), value);
    for (const w of this.acroField.getWidgets()) w.setAppearanceState(w.getOnValue() === value ? value : N('Off'));
  }
  /** 選択肢を 1 つ足して、その注釈を置く (オンの見た目の名前は、送る値の並びの番号) */
  addOptionToPage(option: string, page: PDFPage, o?: FieldPlacement): void {
    const widget = this.createWidget({ x: o?.x ?? 0, y: o?.y ?? 0, width: o?.width ?? 50, height: o?.height ?? 50, textColor: o?.textColor ?? rgb(0, 0, 0), backgroundColor: o?.backgroundColor ?? rgb(1, 1, 1), borderColor: o?.borderColor ?? rgb(0, 0, 0), borderWidth: o?.borderWidth ?? 1, page: page.ref });
    const ref = this.context.register(widget.dict);
    // 送る値の並び (Opt) を、いまある注釈の数にそろえてから足す (pdf-lib の addWidgetWithOpt。組で同時に入切しない (RadiosInUnison でない) ので、同じ値でも新しい番号)
    const ex = this.exportValues() ?? [];
    const opt = this.acroField.getWidgets().map((w, i) => ex[i] ?? PDFHexString.fromText(w.getOnValue()?.decodeText() ?? ''));
    this.acroField.dict.set(N('Opt'), this.context.obj(opt));
    const arr = this.acroField.dict.lookup(N('Opt'), PDFArray);
    let index: number | undefined;
    if (this.acroField.hasFlag(FF.RadiosInUnison)) (this.exportValues() ?? []).forEach((v, i) => v.decodeText() === option && (index = i));
    arr.push(PDFHexString.fromText(option));
    const state = N(String(index ?? arr.size() - 1));
    this.acroField.normalizedKids([this.ref]).push(ref);
    widget.setAppearanceState(N('Off'));
    this.updateWidget(widget, state);
    page.node.addAnnot(ref);
  }
  needsAppearancesUpdate(): boolean {
    return !this.hasOnOffAppearances();
  }
  defaultUpdateAppearances(): void {
    for (const w of this.acroField.getWidgets()) {
      const on = w.getOnValue();
      if (on) this.updateWidget(w, on);
    }
  }
  private updateWidget(widget: Widget, onValue: PDFName): void {
    const a = widget.appearanceInputs();
    const color = markStyle(widget, this.acroField);
    const b = a.borderWidth;
    const draw = (bg: Color | undefined, filled: boolean) => {
      const s = Math.min(a.width - b, a.height - b) / 2;
      const outline = drawEllipse({ x: a.width / 2, y: a.height / 2, xScale: s, yScale: s, color: bg, borderColor: a.borderColor ?? rgb(0, 0, 0), borderWidth: b });
      if (!filled) return outline;
      return [pushGS(), ...outline, ...drawEllipse({ x: a.width / 2, y: a.height / 2, xScale: s * 0.45, yScale: s * 0.45, color, borderWidth: 0 }), popGS()];
    };
    const ops = onOffOps(draw, a.rotate, a.background, a.downBackground);
    widget.setAppearances(this.onOffAppearance(widget, ops.normal, onValue), this.onOffAppearance(widget, ops.down, onValue));
  }
}

/** 選択肢の欄 (リストボックス・コンボボックス。§12.7.5.4) */
abstract class ChoiceField extends FormField {
  /** 選択肢 ([送る値, 表示] の Opt。§12.7.5.4 の表 234) */
  protected options(): Array<{ value: PDFString | PDFHexString; display: PDFString | PDFHexString }> {
    const opt = this.acroField.dict.lookupMaybe(N('Opt'), PDFString, PDFHexString, PDFArray);
    if (!opt) return [];
    if (!(opt instanceof PDFArray)) return [{ value: opt, display: opt }];
    const out: Array<{ value: PDFString | PDFHexString; display: PDFString | PDFHexString }> = [];
    for (let i = 0; i < opt.size(); i++) {
      const item = opt.lookup(i);
      if (item instanceof PDFString || item instanceof PDFHexString) out.push({ value: item, display: item });
      if (item instanceof PDFArray && item.size() > 0) {
        const first = item.lookup(0, PDFString, PDFHexString);
        const second = item.lookupMaybe(1, PDFString, PDFHexString);
        out.push({ value: first, display: second || first });
      }
    }
    return out;
  }
  getOptions(): string[] {
    return this.options().map((o) => (o.display ?? o.value).decodeText());
  }
  getSelected(): string[] {
    const v = this.context.lookup(this.acroField.inherited('V'));
    if (v instanceof PDFString || v instanceof PDFHexString) return [v.decodeText()];
    if (v instanceof PDFArray) return v.asArray().flatMap((_, i) => {
      const x = v.lookup(i);
      return x instanceof PDFString || x instanceof PDFHexString ? [x.decodeText()] : [];
    });
    return [];
  }
  addOptions(labels: string[]): void {
    const all = [...this.options(), ...labels.map((l) => ({ value: PDFHexString.fromText(l) }))] as Array<{ value: PDFString | PDFHexString; display?: PDFString | PDFHexString }>;
    this.acroField.dict.set(N('Opt'), this.context.obj(all.map((o) => this.context.obj([o.value, o.display || o.value]))));
  }
  enableMultiselect(): void {
    this.acroField.setFlagTo(FF.MultiSelect, true);
  }
  setFontSize(size: number): void {
    positive(size, 'fontSize');
    this.acroField.setFontSize(size);
    this.markAsDirty();
  }
  /** 選んだ値 (V) と、2 つ以上なら選んだ番号 (I) */
  protected setValues(values: PDFHexString[]): void {
    const combo = this.acroField.hasFlag(FF.Combo);
    if (combo && !this.acroField.hasFlag(FF.Edit)) {
      const opts = this.options();
      if (!values.every((v) => opts.find((o) => v.decodeText() === (o.display || o.value).decodeText()))) throw new Error('Attempted to set invalid field value');
    }
    if (values.length === 0) this.acroField.dict.delete(N('V'));
    if (values.length === 1) this.acroField.dict.set(N('V'), values[0]);
    if (values.length > 1) {
      if (!this.acroField.hasFlag(FF.MultiSelect)) throw new Error('Attempted to select multiple values for single-select field');
      this.acroField.dict.set(N('V'), this.context.obj(values));
    }
    if (values.length > 1) {
      const opts = this.options();
      const indices = values.map((v) => opts.findIndex((o) => v.decodeText() === (o.display || o.value).decodeText()));
      this.acroField.dict.set(N('I'), this.context.obj(indices.sort()));
    } else this.acroField.dict.delete(N('I'));
  }
  addToPage(page: PDFPage, o: FieldPlacement = {}, defaultHeight: number): void {
    if (!('textColor' in o)) o.textColor = rgb(0, 0, 0);
    if (!('backgroundColor' in o)) o.backgroundColor = rgb(1, 1, 1);
    if (!('borderColor' in o)) o.borderColor = rgb(0, 0, 0);
    if (!('borderWidth' in o)) o.borderWidth = 1;
    const widget = this.createWidget({ x: o.x ?? 0, y: o.y ?? 0, width: o.width ?? 200, height: o.height ?? defaultHeight, textColor: o.textColor, backgroundColor: o.backgroundColor, borderColor: o.borderColor, borderWidth: o.borderWidth ?? 0, page: page.ref });
    const ref = this.registerWidget(widget);
    this.updateWidget(widget, o.font ?? this.form.getDefaultFont());
    page.node.addAnnot(ref);
  }
  needsAppearancesUpdate(): boolean {
    return this.form.fieldIsDirty(this.ref) || !this.hasStreamAppearances();
  }
  defaultUpdateAppearances(font: FormFont): void {
    this.updateAppearances(font);
  }
  updateAppearances(font: FormFont): void {
    for (const w of this.acroField.getWidgets()) this.updateWidget(w, font);
    this.markAsClean();
  }
  protected abstract updateWidget(widget: Widget, font: FormFont): void;
}

/** リストボックス */
export class OptionList extends ChoiceField {
  select(options: string | string[]): void {
    const arr = Array.isArray(options) ? options : [options];
    const valid = this.getOptions();
    for (const v of arr) if (!valid.includes(v)) throw new TypeError(valueErrorMsg(v, 'option', valid));
    this.markAsDirty();
    if (arr.length > 1) this.enableMultiselect();
    this.setValues(arr.map((v) => PDFHexString.fromText(v)));
  }
  addOptions(labels: string[]): void {
    this.markAsDirty();
    super.addOptions(labels);
  }
  override addToPage(page: PDFPage, o: FieldPlacement = {}): void {
    super.addToPage(page, o, 100);
  }
  protected updateWidget(widget: Widget, font: FormFont): void {
    const a = widget.appearanceInputs();
    const options = this.getOptions();
    const selected = this.getSelected();
    if (this.acroField.hasFlag(FF.Sort)) options.sort();
    const text = options.join('\n');
    const padding = 1;
    const bounds = { x: a.borderWidth + padding, y: a.borderWidth + padding, width: a.width - (a.borderWidth + padding) * 2, height: a.height - (a.borderWidth + padding) * 2 };
    let layout!: ReturnType<typeof layoutMultiline>;
    const { color, fontSize } = this.textStyle(widget, font, (size) => (layout = layoutMultiline(text, 0, size, font, bounds)).fontSize);
    const x = a.borderWidth / 2;
    const width = a.width - a.borderWidth;
    const height = a.height - a.borderWidth;
    const blue = rgb(153 / 255, 193 / 255, 218 / 255);
    const highlights = layout.lines.flatMap((line) =>
      selected.includes(line.text) ? drawRectangle({ x: line.x - padding, y: line.y - (layout.lineHeight - line.height) / 2, width: width - a.borderWidth, height: line.height + (layout.lineHeight - line.height) / 2, borderWidth: 0, color: blue }) : [],
    );
    const ops = [
      ...a.rotate,
      pushGS(),
      ...drawRectangle({ x, y: x, width, height, borderWidth: a.borderWidth, color: a.background, borderColor: a.borderColor }),
      ...highlights,
      ...clipArea(x, x, width, height, a.borderWidth, padding),
      ...markedText(drawTextLines(layout.lines, color, font.name, fontSize)),
      popGS(),
    ];
    widget.setAppearances(this.appearanceStream(widget, ops, font));
  }
}

/** コンボボックス (ドロップダウン) */
export class Dropdown extends ChoiceField {
  enableEditing(): void {
    this.acroField.setFlagTo(FF.Edit, true);
  }
  select(option: string): void {
    // 選択肢の外の値なら編集できる欄にする (pdf-lib と同じく、空の文字は選択肢の外でも編集できる欄にしない)
    const valid = this.getOptions();
    if ([option].find((o) => !valid.includes(o))) this.enableEditing();
    this.markAsDirty();
    this.setValues([PDFHexString.fromText(option)]);
  }
  override addToPage(page: PDFPage, o: FieldPlacement = {}): void {
    super.addToPage(page, o, 50);
  }
  protected updateWidget(widget: Widget, font: FormFont): void {
    const a = widget.appearanceInputs();
    const text = this.getSelected()[0] ?? '';
    const padding = 1;
    const bounds = { x: a.borderWidth + padding, y: a.borderWidth + padding, width: a.width - (a.borderWidth + padding) * 2, height: a.height - (a.borderWidth + padding) * 2 };
    let line!: TextLine;
    const { color, fontSize } = this.textStyle(widget, font, (size) => {
      const l = layoutSingleline(text, 0, size, font, bounds);
      line = l.line;
      return l.fontSize;
    });
    const x = a.borderWidth / 2;
    const width = a.width - a.borderWidth;
    const height = a.height - a.borderWidth;
    const ops = [
      ...a.rotate,
      pushGS(),
      ...drawRectangle({ x, y: x, width, height, borderWidth: a.borderWidth, color: a.background, borderColor: a.borderColor }),
      ...clipArea(x, x, width, height, a.borderWidth, padding),
      ...markedText(drawTextLines([line], color, font.name, fontSize)),
      popGS(),
    ];
    widget.setAppearances(this.appearanceStream(widget, ops, font));
  }
}

/** プッシュボタン (§12.7.5.2.2) */
/**
 * 署名の欄 (§12.7.5.5。FT が Sig)。値 (V の署名の辞書) を持たない、まだ署名していない欄だけを作る (見る人がビューアーで署名する所)。
 * 欄の見た目は空 (背景・罫線は Kumiori がページに描く)。PDF/A などの、注釈に見た目のストリームを求める規格のため、空の見た目を書く
 */
export class SignatureField extends FormField {
  addToPage(page: PDFPage, o: FieldPlacement = {}): void {
    const widget = this.createWidget({ x: o.x ?? 0, y: o.y ?? 0, width: o.width ?? 100, height: o.height ?? 30, borderWidth: o.borderWidth ?? 0, page: page.ref });
    const ref = this.registerWidget(widget);
    widget.dict.set(N('AP'), this.context.obj({ N: this.appearanceStream(widget, []) }));
    page.node.addAnnot(ref);
  }
  needsAppearancesUpdate(): boolean {
    return false;
  }
  defaultUpdateAppearances(): void {}
}

export class Button extends FormField {
  setFontSize(size: number): void {
    positive(size, 'fontSize');
    this.acroField.setFontSize(size);
    this.markAsDirty();
  }
  addToPage(caption: string, page: PDFPage, o?: FieldPlacement): void {
    const widget = this.createWidget({
      x: (o?.x ?? 0) - (o?.borderWidth ?? 0) / 2,
      y: (o?.y ?? 0) - (o?.borderWidth ?? 0) / 2,
      width: o?.width ?? 100,
      height: o?.height ?? 50,
      textColor: o?.textColor ?? rgb(0, 0, 0),
      backgroundColor: o?.backgroundColor ?? rgb(0.75, 0.75, 0.75),
      borderColor: o?.borderColor,
      borderWidth: o?.borderWidth ?? 0,
      caption,
      page: page.ref,
    });
    const ref = this.registerWidget(widget);
    this.updateWidget(widget, o?.font ?? this.form.getDefaultFont());
    page.node.addAnnot(ref);
  }
  needsAppearancesUpdate(): boolean {
    return this.form.fieldIsDirty(this.ref) || !this.hasStreamAppearances();
  }
  defaultUpdateAppearances(font: FormFont): void {
    this.updateAppearances(font);
  }
  updateAppearances(font: FormFont): void {
    for (const w of this.acroField.getWidgets()) this.updateWidget(w, font);
  }
  private updateWidget(widget: Widget, font: FormFont): void {
    const a = widget.appearanceInputs();
    const normalText = a.caption ?? '';
    const downText = a.downCaption ?? normalText ?? '';
    const bounds = { x: a.borderWidth, y: a.borderWidth, width: a.width - a.borderWidth * 2, height: a.height - a.borderWidth * 2 };
    let normal!: TextLine;
    let down!: TextLine;
    const { color, fontSize } = this.textStyle(widget, font, (size) => {
      const n = layoutSingleline(normalText, 1, size, font, bounds);
      const d = layoutSingleline(downText, 1, size, font, bounds);
      normal = n.line;
      down = d.line;
      return Math.min(n.fontSize, d.fontSize);
    });
    const x = a.borderWidth / 2;
    const width = a.width - a.borderWidth;
    const height = a.height - a.borderWidth;
    const draw = (bg: Color | undefined, line: TextLine) => [...a.rotate, pushGS(), ...drawRectangle({ x, y: x, width, height, borderWidth: a.borderWidth, color: bg, borderColor: a.borderColor }), ...drawTextLines([line], color, font.name, fontSize), popGS()];
    const n = this.appearanceStream(widget, draw(a.background, normal), font);
    const d = this.appearanceStream(widget, draw(a.downBackground, down), font);
    widget.setAppearances(n, d);
  }
}

// ---- 文書のフォーム ----

/** 文書ごとのフォーム (書き出しの前に、見た目を作り直す印の付いた欄を作り直すため) */
const forms = new WeakMap<PDFDocument, PdfForm>();

/** 文書のフォーム (AcroForm。§12.7.3) */
export class PdfForm {
  /** 文書のフォーム (無ければ作り、AcroForm の辞書の番号を取る) */
  static of(pdf: PDFDocument): PdfForm {
    let f = forms.get(pdf);
    if (!f) forms.set(pdf, (f = new PdfForm(pdf)));
    return f;
  }
  /** 作ったフォーム (無ければ undefined) */
  static get(pdf: PDFDocument): PdfForm | undefined {
    return forms.get(pdf);
  }
  private readonly acroForm: PDFDict;
  private readonly fields: FormField[] = [];
  private readonly dirty = new Set<PDFRef>();
  private defaultFont?: StandardFont;
  private constructor(private readonly pdf: PDFDocument) {
    const ctx = pdf.context;
    this.acroForm = ctx.obj({ Fields: [] });
    pdf.catalog.set(N('AcroForm'), ctx.register(this.acroForm));
  }
  markFieldAsDirty(ref: PDFRef): void {
    this.dirty.add(ref);
  }
  markFieldAsClean(ref: PDFRef): void {
    this.dirty.delete(ref);
  }
  fieldIsDirty(ref: PDFRef): boolean {
    return this.dirty.has(ref);
  }
  /** 既定のフォント (Helvetica。初めて使うときに番号を取る) */
  getDefaultFont(): StandardFont {
    return (this.defaultFont ??= new StandardFont(this.pdf, 'Helvetica'));
  }
  /** 標準のフォント (番号を取り、書き出しの前に辞書を書く) */
  embedStandardFont(name: StandardFontName): StandardFont {
    return new StandardFont(this.pdf, name);
  }
  /**
   * 書き出しの前に、見た目を作り直す印の付いた欄 (と、見た目の無い注釈のある欄) の見た目を、既定のフォントで作り直す
   * (pdf-lib の save の updateFieldAppearances と同じ。既定のフォントの番号を、ここで取る)
   */
  updateFieldAppearances(): void {
    const font = this.getDefaultFont();
    // 欄の木の順 (Fields の順に、非終端の欄は子の欄をその後に。pdf-lib の getFields と同じ順)
    const byRef = new Map(this.fields.map((f) => [f.ref, f]));
    const walk = (arr: PDFArray | undefined) => {
      for (const af of fieldsIn(arr)) {
        if (af.isNonTerminal()) walk(af.kids());
        else {
          const f = byRef.get(af.ref);
          if (f?.needsAppearancesUpdate()) f.defaultUpdateAppearances(font);
        }
      }
    };
    walk(this.acroForm.lookup(N('Fields'), PDFArray));
  }
  /** 点で区切った名前の、点の前の部分の非終端の欄 (無ければ作る。§12.7.4.2) */
  private parentFor(parts: string[]): AcroField | undefined {
    let parent: AcroField | undefined;
    for (const part of parts) {
      if (!part) throw new Error(`Field name contains invalid component: "${part}"`);
      const siblings = parent ? parent.childFields() : fieldsIn(this.acroForm.lookup(N('Fields'), PDFArray));
      const found = siblings.find((s) => s.partialName() === part);
      if (found) {
        if (!found.isNonTerminal()) throw new Error(`A field already exists with the specified name: "${part}"`);
        parent = found;
        continue;
      }
      const ctx = this.pdf.context;
      const dict = ctx.obj({});
      const node = new AcroField(dict, ctx.register(dict));
      node.setPartialName(part);
      node.setParent(parent?.ref);
      (parent ? parent.normalizedKids([]) : this.acroForm.lookup(N('Fields'), PDFArray)).push(node.ref);
      parent = node;
    }
    return parent;
  }
  /** 欄を作る (名前を確かめ、辞書の番号を取り、親の子にする) */
  private create<T extends FormField>(name: string, literal: Record<string, unknown>, make: (dict: PDFDict, ref: PDFRef) => T): T {
    if (name.length === 0) throw new Error('PDF field names must not be empty strings');
    const parts = name.split('.');
    if (parts.some((p) => p === '')) throw new Error(`Periods in PDF field names must be separated by at least one character: "${name}"`);
    const terminal = parts[parts.length - 1];
    const parent = this.parentFor(parts.slice(0, -1));
    const ctx = this.pdf.context;
    const dict = ctx.obj(literal as never) as unknown as PDFDict;
    const field = make(dict, ctx.register(dict));
    field.acroField.setPartialName(terminal);
    const siblings = parent ? fieldsIn(parent.normalizedKids([])) : fieldsIn(this.acroForm.lookup(N('Fields'), PDFArray));
    if (siblings.some((s) => s.partialName() === terminal)) throw new Error(`A field already exists with the specified name: "${terminal}"`);
    (parent ? parent.normalizedKids([]) : this.acroForm.lookup(N('Fields'), PDFArray)).push(field.ref);
    field.acroField.setParent(parent?.ref);
    this.fields.push(field);
    return field;
  }
  createTextField(name: string): TextField {
    return this.create(name, { FT: 'Tx', Kids: [] }, (d, r) => new TextField(this, d, r));
  }
  createCheckBox(name: string): CheckBox {
    return this.create(name, { FT: 'Btn', Kids: [] }, (d, r) => new CheckBox(this, d, r));
  }
  createRadioGroup(name: string): RadioGroup {
    return this.create(name, { FT: 'Btn', Ff: FF.Radio, Kids: [] }, (d, r) => new RadioGroup(this, d, r));
  }
  createOptionList(name: string): OptionList {
    return this.create(name, { FT: 'Ch', Kids: [] }, (d, r) => new OptionList(this, d, r));
  }
  createDropdown(name: string): Dropdown {
    return this.create(name, { FT: 'Ch', Ff: FF.Combo, Kids: [] }, (d, r) => new Dropdown(this, d, r));
  }
  createSignature(name: string): SignatureField {
    return this.create(name, { FT: 'Sig', Kids: [] }, (d, r) => new SignatureField(this, d, r));
  }
  createButton(name: string): Button {
    return this.create(name, { FT: 'Btn', Ff: FF.PushButton, Kids: [] }, (d, r) => new Button(this, d, r));
  }
}

export type { RadioGroup as PdfRadioGroup };
