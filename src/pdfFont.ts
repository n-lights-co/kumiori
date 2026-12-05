/**
 * pdfFont — フォントを PDF に埋め込む (pdf-lib の embedFont・CustomFontEmbedder・CustomFontSubsetEmbedder を使わずに、
 * Type 0 のフォントの辞書を直に書く)。
 *
 * 書くもの (ISO 32000-2 §9.7。番号の取り方・辞書の鍵の並び・数の書き方は、pdf-lib 1.17.1 の CustomFontEmbedder と同じにして、
 * 前と同じ PDF のバイト列になるようにしている):
 *  - Type 0 のフォントの辞書 (§9.7.6.1): Type・Subtype・BaseFont・Encoding (Identity-H)・DescendantFonts・ToUnicode
 *  - CIDFont の辞書 (§9.7.4): TrueType の字形なら CIDFontType2、CFF の字形なら CIDFontType0。CIDToGIDMap (Identity)・CIDSystemInfo
 *    (Adobe・Identity・0)・FontDescriptor・W (字の送り。§9.7.4.3 の「c [w1 w2 …]」の形)
 *  - フォントの記述子 (§9.8): FontName・Flags (§9.8.2)・FontBBox・ItalicAngle・Ascent・Descent・CapHeight・XHeight・StemV と、
 *    フォントのファイル (§9.9。TrueType は FontFile2、CFF は FontFile3 の CIDFontType0C)
 *  - ToUnicode の CMap (§9.10.3): 符号ごとの字 (bfchar)
 *  - 部分フォントの名前 (§9.9.2): 「大文字 6 字の印 + "+" + PostScript 名」(印は呼ぶ側が付ける)
 *
 * 埋め込み方は 3 つ (前と同じ分け方):
 *  - TrueType の部分フォント: fontkit の createSubset (TTFSubset) で字形を集め、部分フォントの番号を符号にする
 *  - CFF の OpenType (先頭が OTTO): CFF の表だけを入れる。部分フォントにするときは、使った字の字形だけを残した CFF (cff.ts の subsetCff。CID 方式の CFF は字形の番号を詰め、CID は変えない)。
 *    CID 方式の CFF (Top DICT に ROS がある) では、符号・W・ToUnicode を GID でなく CID で書く (CIDFontType0 は CID から charset で GID を引く。§9.7.4.2)
 *  - 部分フォントにしないもの: フォントのファイルをそのまま入れ、W と ToUnicode は、フォントの全部の字 (cmap の字) の字形で書く
 *
 * 埋め込むのは書き出しの前 (flushPdf。pdf-lib の flush の、フォントを埋め込む所と同じ時)。埋め込んだ後に新しい字を符号にしたら、
 * 次の flushPdf で、辞書を作り直す (pdf-lib と同じ)。
 */
import { charStringWithoutOverlaps, compositeWithoutOverlaps, glyphWithoutOverlaps, type PathCommand } from './glyfOverlaps';
import { GLYPH_UNION_BUDGET, type UnionBudget } from './outlineUnion';
import { isCffInstance } from './fontInstancer';
import { featureMap } from './featureValues';
import { type PDFContext, PDFHexString, PDFRef, PDFString } from './pdfObjects';
import { PDFDocument } from './pdfDocument';
import { embedStandardFonts } from './pdfForm';
import * as fontkit from 'fontkit';
import type { FontManager } from './fontManager';
import { cffGidToCid, cffTable, subsetCff } from './cff';
import { msg } from './messages';
import { KumioriError } from './errors';
import { currentCall, rejoin, thisCall } from './callContext';

/** fontkit の字形 (使う所だけ) */
export interface FkGlyph {
  id: number;
  codePoints: number[];
  advanceWidth: number;
}

/** fontkit のフォント (使う所だけ) */
export interface FkFont {
  unitsPerEm: number;
  postscriptName?: string | null;
  ascent: number;
  descent: number;
  capHeight?: number;
  xHeight?: number;
  italicAngle: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  characterSet: number[];
  cff?: unknown;
  directory?: { tables?: Record<string, unknown> };
  'OS/2'?: { sFamilyClass?: number };
  post: { isFixedPitch?: number | boolean };
  head: { macStyle: { italic?: boolean } };
  layout(text: string, features?: unknown): { glyphs: FkGlyph[] };
  getGlyph(id: number, codePoints?: number[]): FkGlyph;
  glyphForCodePoint(cp: number): FkGlyph;
  hasGlyphForCodePoint(cp: number): boolean;
  createSubset(): FkSubset;
}

/** fontkit の部分フォント (TTFSubset・CFFSubset) */
interface FkSubset {
  cff?: unknown;
  includeGlyph(g: FkGlyph | number): number;
  encode(): Uint8Array;
}

/** 差し替え済みの印 (原型に付ける。テストで同じ fontkit を複数回読み込んでも二重に包まない) */
const PATCHED = Symbol.for('kumiori.pdfLibPatched');

const fontkitChanged = (what: string) =>
  new KumioriError('internal/patch-mismatch', msg(`fontkit の ${what} が見つかりません (fontkit のバージョンが変わり、pdfFont.ts の差し替えが合いません)`, `${what} of fontkit not found (the fontkit version has changed and the patches in pdfFont.ts no longer fit)`));

/** 字の符号の 16 進 (4 桁以上。大文字。pdf-lib の toHexStringOfMinLength と同じ) */
const hex4 = (n: number) => n.toString(16).padStart(4, '0').toUpperCase();
/** CFF のフォントの字の符号の 16 進 (4 桁以上。小文字。前の書き方のまま) */
const hex4l = (n: number) => n.toString(16).padStart(4, '0');

/** 符号 (PDFHexString) ごとの、その字の並びの送り (1/1000 em。W に書く値と同じ計算)。同じ基線の字を TJ にまとめるときの字送りに使う */
const hexWidths = new WeakMap<PDFHexString, number>();
/** 符号の並びの送り (1/1000 em)。PdfFont で作った符号でなければ undefined */
export const widthOfHex = (hex: PDFHexString) => hexWidths.get(hex);

/** 埋め込むフォント (ドキュメントごと)。書き出しの前に flushPdf が埋め込む */
const docFonts = new WeakMap<PDFDocument, PdfFont[]>();

/** 埋め込みの方式 */
export interface PdfFontOptions {
  /** TrueType の部分フォントにする (fontkit の createSubset) */
  subset?: boolean;
  /** CFF の部分フォントにする (使った字の字形だけを残した CFF。CFF の OpenType のとき) */
  cffSubset?: boolean;
  /** BaseFont の名前 (無ければ PostScript 名に「-」と 4 桁の数を付ける。pdf-lib と同じ) */
  name?: string;
}

/**
 * PDF に埋め込むフォント。字を符号にし (encodeText・encodeGlyphs)、書き出しの前に、使った字の Type 0 のフォントを書く
 */
export class PdfFont {
  /** Type 0 のフォントの辞書の番号 (作ったときに取る。pdf-lib の embedFont と同じ) */
  readonly ref: PDFRef;
  /** フォントの名前 (ページのリソースの名前の元。PostScript 名、無ければ Font) */
  readonly name: string;
  /** 字形を読む fontkit のフォント (このフォントのためだけに読んだもの) */
  readonly fk: FkFont;
  private readonly scale: number;
  private readonly bytes: Uint8Array;
  private readonly customName: string | undefined;
  /** TrueType の部分フォント (無ければ、フォントのファイルを CFF の表か全体で入れる) */
  private readonly subset: FkSubset | undefined;
  private readonly cffSubset: boolean;
  private readonly isCff: boolean;
  /** 部分フォントの字形 (部分フォントの番号 − 1 の位置) と、元の番号 → 部分フォントの番号 */
  private readonly subsetGlyphs: FkGlyph[] = [];
  private readonly subsetIds = new Map<number, number>();
  /** CFF の字形で、符号にした字形 (元の番号ごと) */
  private readonly used = new Map<number, FkGlyph>();
  /** CID 方式の CFF の GID → CID (CID 方式でなければ null。まだ読んでいなければ undefined) */
  private cidMap: Uint32Array | null | undefined;
  /** フォントの全部の字の字形 (番号の順。部分フォントにしないときの W・ToUnicode) */
  private allGlyphs: FkGlyph[] | undefined;
  /** 前に埋め込んだ後に、新しい字を符号にした (次の flushPdf で作り直す) */
  private modified = true;
  private readonly textCache = new Map<string, PDFHexString>();
  private readonly glyphCache = new Map<string, PDFHexString>();

  constructor(private readonly pdf: PDFDocument, bytes: Uint8Array, opts: PdfFontOptions = {}) {
    this.fk = fontkit.create(bytes) as unknown as FkFont;
    this.bytes = bytes;
    this.customName = opts.name;
    this.scale = 1000 / this.fk.unitsPerEm;
    this.name = this.fk.postscriptName || 'Font';
    this.subset = opts.subset ? this.fk.createSubset() : undefined;
    this.cffSubset = !this.subset && !!opts.cffSubset;
    this.isCff = this.subset ? !!this.subset.cff : !!(this.fk.cff || this.fk.directory?.tables?.['CFF ']);
    this.ref = pdf.context.nextRef();
    // ToUnicode の字: 互換用の合字の字 (組版で fi を U+FB01 に置き換えたもの) は、元の字の並びにする (ISO 32000-1 §9.10.3 の
    // 1 つの符号から複数の字への対応)。字を取り出したとき・検索したときに「fi」になる。フォントの中の呼び出し (glyphForCodePoint など) も
    // this.getGlyph を通るので、ここで差し替える
    const getGlyph = this.fk.getGlyph.bind(this.fk);
    this.fk.getGlyph = (id: number, cps?: number[]) => getGlyph(id, cps && decomposeLigatures(cps));
    let list = docFonts.get(pdf);
    if (!list) docFonts.set(pdf, (list = []));
    list.push(this);
  }

  /** 字形の並びを符号にする (部分フォントに字形を足す) */
  private encodeList(glyphs: FkGlyph[]): PDFHexString {
    this.modified = true;
    let hex = '';
    if (this.subset) {
      for (const g of glyphs) {
        const id = this.subset.includeGlyph(g);
        // 字形 0 (.notdef) は、部分フォントの番号 0 (W・ToUnicode に入れない)。ToUnicode の字は、その字形を最初に使ったときの空でない字
        // (fontkit 3 は、同じ字形でも字ごとに別の物を返すので、字のある物を後の物で上書きしない。空白と ZWJ が同じ字形の書体で、空白が ZWJ にならない)
        if (id > 0 && !hasText(this.subsetGlyphs[id - 1])) this.subsetGlyphs[id - 1] = g;
        this.subsetIds.set(g.id, id);
        hex += hex4(id);
      }
    } else if (this.isCff) {
      const map = this.cids();
      for (const g of glyphs) {
        if (!hasText(this.used.get(g.id))) this.used.set(g.id, g);
        hex += hex4l(map ? (map[g.id] ?? 0) : g.id);
      }
    } else for (const g of glyphs) hex += hex4(g.id);
    return PDFHexString.of(hex);
  }

  /**
   * 字の並びを符号にする (結果を覚える)。features を渡すと、その OpenType の機能を当てた字形の符号にする
   * (フォントは 1 回だけ埋め込み、機能の違う字形も同じ部分フォントに入れる)
   */
  encodeText(text: string, features?: string[]): PDFHexString {
    const key = text + featureKey(features);
    let v = this.textCache.get(key);
    if (!v) {
      const glyphs = this.fk.layout(text, features?.length ? featureMap(features) : undefined).glyphs;
      v = this.encodeList(glyphs);
      // 送りは、この機能の組で組んだ字形の advanceWidth の合計
      let w = 0;
      for (const g of glyphs) w += g.advanceWidth * this.scale;
      hexWidths.set(v, w);
      this.textCache.set(key, v);
    }
    return v;
  }

  /**
   * 字形の番号 (GlyphArea.glyphIds) を符号にする (結果を覚える)。字 (text) は ToUnicode に使う
   */
  encodeGlyphs(ids: number[], text: string): PDFHexString {
    const key = ids.join(',') + '\u0000' + text;
    let v = this.glyphCache.get(key);
    if (!v) {
      const cps = [...text].map((c) => c.codePointAt(0)!);
      // ToUnicode の符号位置: 字と字形が同じ数なら 1 つずつ、違えば (合字など) 最初の字形に全部。空の符号位置の字形には、
      // 後から分かった符号位置を入れる。合字の字は元の字の並びにする。ToUnicode には、その字形を最初に使ったときの字を書く (encodeList)
      const glyphs = ids.map((id, k) => {
        const own = decomposeLigatures(ids.length === cps.length ? [cps[k]] : k === 0 ? cps : []);
        const g = this.fk.getGlyph(id, own);
        if (own.length && (!g.codePoints?.length || (g.codePoints.length === 1 && LIGATURE_SEQ[g.codePoints[0]]))) g.codePoints = own;
        return g;
      });
      v = this.encodeList(glyphs);
      hexWidths.set(v, (glyphs.reduce((a, g) => a + g.advanceWidth, 0) * 1000) / this.fk.unitsPerEm);
      this.glyphCache.set(key, v);
    }
    return v;
  }

  /** 字形の番号に登録されている字 (ToUnicode に書かれる字。最初に使ったときの字)。無ければ空の文字列 */
  glyphText(id: number): string {
    const g = this.fk.getGlyph(id);
    return g.codePoints?.length ? String.fromCodePoint(...g.codePoints) : '';
  }

  /** 字の並びの幅 (size の大きさで) */
  widthOfTextAtSize(text: string, size: number): number {
    const glyphs = this.fk.layout(text).glyphs;
    let w = 0;
    for (const g of glyphs) w += g.advanceWidth * this.scale;
    return w * (size / 1000);
  }

  /** フォントの高さ (ascent − descent。descender が false なら descent を引かない) */
  heightAtSize(size: number, options: { descender?: boolean } = {}): number {
    const { ascent, descent, bbox } = this.fk;
    let height = (ascent || bbox.maxY) * this.scale - (descent || bbox.minY) * this.scale;
    if (options.descender === false) height -= Math.abs(descent) || 0;
    return (height / 1000) * size;
  }

  /** 高さが height になる大きさ */
  sizeAtHeight(height: number): number {
    const { ascent, descent, bbox } = this.fk;
    return (1000 * height) / ((ascent || bbox.maxY) * this.scale - (descent || bbox.minY) * this.scale);
  }

  /** CID 方式の CFF の GID → CID (CID 方式でなければ null) */
  private cids(): Uint32Array | null {
    if (this.cidMap === undefined) {
      try {
        const t = cffTable(this.bytes);
        this.cidMap = t ? (cffGidToCid(t) ?? null) : null;
      } catch {
        this.cidMap = null;
      }
    }
    return this.cidMap;
  }

  /** W・ToUnicode に書く符号 (部分フォントの番号・CID・GID) */
  private codeOf(g: FkGlyph | undefined): number {
    if (this.subset) return g ? this.subsetIds.get(g.id)! : -1;
    const map = this.isCff ? this.cids() : null;
    return g && map ? (map[g.id] ?? 0) : g ? g.id : -1;
  }

  /** W・ToUnicode に書く字形 (符号の順) */
  private glyphs(): FkGlyph[] {
    if (this.subset) return this.subsetGlyphs;
    if (this.cffSubset) return [...this.used.values()].sort((a, b) => this.codeOf(a) - this.codeOf(b));
    if (!this.allGlyphs) {
      // フォントの全部の字 (cmap の字) の字形を、字形の番号の順に、同じ番号を 1 つにして
      const all = this.fk.characterSet.map((cp) => this.fk.glyphForCodePoint(cp)).sort((a, b) => a.id - b.id);
      this.allGlyphs = all.filter((g, i) => i === 0 || g.id !== all[i - 1].id);
    }
    return this.allGlyphs;
  }

  /** 字の送りの配列 W (ISO 32000-2 §9.7.4.3。符号の続く所を「c [w1 w2 …]」にまとめる) */
  private widthArray(): Array<number | number[]> {
    const glyphs = this.glyphs();
    const widths: Array<number | number[]> = [];
    let section: number[] = [];
    for (let i = 0; i < glyphs.length; i++) {
      const id = this.codeOf(glyphs[i]);
      if (i === 0) widths.push(id);
      else if (id - this.codeOf(glyphs[i - 1]) !== 1) {
        widths.push(section, id);
        section = [];
      }
      section.push(glyphs[i].advanceWidth * this.scale);
    }
    widths.push(section);
    return widths;
  }

  /** フォントのファイル (FontFile2・FontFile3) の流れ */
  private async fontFile(ctx: PDFContext): Promise<PDFRef> {
    if (this.subset) return ctx.register(ctx.flateStream(rejoin(thisCall(), await serializeSubset(this.subset)), { Subtype: this.isCff ? 'CIDFontType0C' : undefined }));
    if (this.isCff) {
      // CFF の表だけを入れる (CIDFontType0C)。部分フォントなら、使った字の字形だけを残す (CID 方式の CFF は字形の番号を詰める。
      // 符号・W・ToUnicode は、元のフォントの charset で引いた CID で書くので、詰めても変わらない。ISO 32000-1 §9.7.4.2)
      const t = cffTable(this.bytes);
      if (t) {
        let bare = t;
        if (this.cffSubset) {
          try {
            // CFF2 の可変フォントの実体は、使う字形の輪郭の重なりを取り除く (CFF には重なりの印が無い。glyfOverlaps.ts)
            const rewrite = isCffInstance(this.bytes.buffer)
              ? (g: number, cs: Uint8Array) => {
                  try {
                    return withUnionBudget(this, (budget) => charStringWithoutOverlaps(cs, (this.fk.getGlyph(g) as unknown as { path: { commands: PathCommand[] } }).path.commands, budget));
                  } catch {
                    return undefined;
                  }
                }
              : undefined;
            bare = subsetCff(t, new Set(this.used.keys()), rewrite);
          } catch {
            bare = t;
          }
        }
        return ctx.register(ctx.flateStream(bare, { Subtype: 'CIDFontType0C' }));
      }
      return ctx.register(ctx.flateStream(this.bytes, { Subtype: 'OpenType' }));
    }
    return ctx.register(ctx.flateStream(this.bytes, { Subtype: undefined }));
  }

  /** Type 0 のフォントの辞書を書く (番号は、フォントのファイル・記述子・CIDFont・ToUnicode の順に取る) */
  async embed(): Promise<void> {
    if (!this.modified) return;
    const ctx = this.pdf.context;
    const baseFont = this.customName || ctx.addRandomSuffix(this.name);
    const fileRef = rejoin(thisCall(), await this.fontFile(ctx));
    const { italicAngle, ascent, descent, capHeight, xHeight, bbox } = this.fk;
    const s = this.scale;
    const descriptor = ctx.register(
      ctx.obj({
        Type: 'FontDescriptor',
        FontName: baseFont,
        Flags: fontFlags(this.fk),
        FontBBox: [bbox.minX * s, bbox.minY * s, bbox.maxX * s, bbox.maxY * s],
        ItalicAngle: italicAngle,
        Ascent: ascent * s,
        Descent: descent * s,
        CapHeight: (capHeight || ascent) * s,
        XHeight: (xHeight || 0) * s,
        // TrueType・CFF のフォントに、縦の線の太さの値は無い (0 は「分からない」)
        StemV: 0,
        [this.isCff ? 'FontFile3' : 'FontFile2']: fileRef,
      }),
    );
    const cidFont = ctx.register(
      ctx.obj({
        Type: 'Font',
        Subtype: this.isCff ? 'CIDFontType0' : 'CIDFontType2',
        CIDToGIDMap: 'Identity',
        BaseFont: baseFont,
        CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
        FontDescriptor: descriptor,
        W: this.widthArray(),
      }),
    );
    const toUnicode = ctx.register(ctx.flateStream(toUnicodeCmap(this.glyphs(), (g) => this.codeOf(g))));
    ctx.assign(this.ref, ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: baseFont, Encoding: 'Identity-H', DescendantFonts: [cidFont], ToUnicode: toUnicode }));
    this.modified = false;
  }
}

/**
 * 書き出しの前に、ドキュメントのフォントと、フォームの欄の標準のフォント (Helvetica・ZapfDingbats。pdfForm.ts) の辞書を書く
 * (前の pdf-lib の flush と同じ時)
 */
export async function flushPdf(pdf: PDFDocument): Promise<void> {
  rejoin(thisCall(), await embedPdfFonts(pdf));
  embedStandardFonts(pdf);
}

/** ドキュメントのフォントのうち、前に埋め込んだ後に新しい字を符号にしたもの (と、まだ埋め込んでいないもの) を埋め込む (作った順) */
export async function embedPdfFonts(pdf: PDFDocument): Promise<void> {
  for (const f of docFonts.get(pdf) ?? []) rejoin(thisCall(), await f.embed());
}

/** フォントの記述子の Flags (ISO 32000-2 §9.8.2 の表 121。字の幅が同じ・セリフ・記号・筆記体・イタリック) */
function fontFlags(f: FkFont): number {
  const familyClass = f['OS/2'] ? (f['OS/2'].sFamilyClass ?? 0) : 0;
  let flags = 0;
  if (f.post.isFixedPitch) flags |= 1 << 0;
  if (1 <= familyClass && familyClass <= 7) flags |= 1 << 1;
  // 記号のフォント (Symbolic)。字の符号を標準の符号化で読まない (Identity-H の CIDFont)
  flags |= 1 << 2;
  if (familyClass === 10) flags |= 1 << 3;
  if (f.head.macStyle.italic) flags |= 1 << 6;
  return flags;
}

/** ToUnicode の CMap (ISO 32000-2 §9.10.3。Adobe Technical Note #5411 の形) */
function toUnicodeCmap(glyphs: FkGlyph[], code: (g: FkGlyph) => number): string {
  const lines = glyphs.map((g) => `<${hex4(code(g))}> <${g.codePoints.map(utf16Hex).join('')}>`);
  return (
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo <<\n  /Registry (Adobe)\n  /Ordering (UCS)\n  /Supplement 0\n>> def\n' +
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000><ffff>\nendcodespacerange\n' +
    `${lines.length} beginbfchar\n${lines.join('\n')}\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`
  );
}

/** 字形の物が、ToUnicode に書く字を持つか */
const hasText = (g: FkGlyph | undefined) => !!g?.codePoints?.length;

/** 符号位置の UTF-16BE の 16 進 (BMP の外はサロゲートの対) */
function utf16Hex(cp: number): string {
  if (cp >= 0 && cp <= 0xffff) return hex4(cp);
  if (cp >= 0x10000 && cp <= 0x10ffff) return hex4(Math.floor((cp - 0x10000) / 0x400) + 0xd800) + hex4(((cp - 0x10000) % 0x400) + 0xdc00);
  throw new Error(`0x${cp.toString(16).padStart(2, "0").toUpperCase()} is not a valid UTF-8 or UTF-16 codepoint.`);
}

/** 埋め込むフォントの区別 (フォントの key に付ける、OpenType の機能の組) */
export const featureKey = (f: string[] | undefined) => (f?.length ? '|' + [...f].sort().join(',') : '');

/** 互換用の欧文の合字 (U+FB00〜U+FB06) を、元の字の並びにする (Unicode の互換分解) */
const LIGATURE_SEQ: Record<number, string> = { 0xfb00: 'ff', 0xfb01: 'fi', 0xfb02: 'fl', 0xfb03: 'ffi', 0xfb04: 'ffl', 0xfb05: 'ſt', 0xfb06: 'st' };
export function decomposeLigatures(cps: number[]): number[] {
  return cps.some((c) => LIGATURE_SEQ[c]) ? cps.flatMap((c) => (LIGATURE_SEQ[c] ? [...LIGATURE_SEQ[c]].map((x) => x.codePointAt(0)!) : [c])) : cps;
}

/**
 * 部分フォントを書き出す (fontkit 2.0 から、encode が部分フォントのバイト列を返す)。壊れたフォント (glyf・loca・head の位置が範囲の外など) で
 * encode が投げた例外は、Promise の拒否にする (書き出しの全体は、呼ぶ側の埋め込みのエラーとして扱う)
 */
/**
 * 輪郭の重なりの除去 (glyfOverlaps.ts) にかける手間の、文書 (1 回の呼び出し) ごとの合計の予算 (outlineUnion.ts の UnionBudget の単位。
 * 1 単位はおよそ 0.3 マイクロ秒で、全部で数秒)。字形ごとの予算 (GLYPH_UNION_BUDGET) と合わせて、重なりの印の付いた字形の多いフォントでも、
 * 書き出しの時間が字の数に比例して伸び続けないようにする。使い切った後の字形は、重なりを取り除かずに元の字形のまま入れる
 * (重なりのある輪郭も、非ゼロの規則で正しく塗られる。取り除くのは見た目のため)。ふつうの可変フォントの字形は 1 字形で数千〜数万単位なので、
 * 使う字形が千を超えるほどの文書でなければ当たらない
 */
export const DOC_UNION_BUDGET = 20_000_000;
/** 呼び出しの文脈 (無ければ部分フォント) ごとの、重なりの除去の予算の残り */
const unionBudgets = new WeakMap<object, UnionBudget>();

/** 字形 1 つの重なりの除去を、字形ごとの予算と、文書ごとの予算の残りの小さい方で走らせ、使った手間を文書の予算から引く (使い切った後は f を呼ばずに undefined。export は試験のため) */
export function withUnionBudget<T>(owner: object, f: (budget: UnionBudget) => T): T | undefined {
  const key = currentCall() ?? owner;
  let doc = unionBudgets.get(key);
  if (!doc) unionBudgets.set(key, (doc = { left: DOC_UNION_BUDGET }));
  if (doc.left <= 0) return undefined;
  const start = Math.min(GLYPH_UNION_BUDGET, doc.left);
  const budget = { left: start };
  try {
    return f(budget);
  } finally {
    doc.left -= start - Math.max(budget.left, 0);
  }
}

/** 部分フォントに、重なりを取り除いて書き直した字形の点と輪郭の数の最大を持たせる鍵 (patchFontkitSubset の _addGlyph) */
const MAXP = Symbol('kumiori.subsetMaxp');

/**
 * TrueType の書体のバイト列 (sfnt) の 'maxp' の maxPoints・maxContours (version 1.0。OpenType の 'maxp' の表) を、points・contours 以上にする。
 * 表の検査合計と 'head' の checkSumAdjustment も直す (OpenType の 'head' の表: 全体の検査合計を 0xB1B0AFBA から引いた値)
 */
export function raiseMaxp(font: Uint8Array, points: number, contours: number): Uint8Array {
  const dv = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const n = dv.getUint16(4);
  const rec = (tag: string) => {
    for (let i = 0; i < n; i++) {
      const at = 12 + 16 * i;
      if (String.fromCharCode(font[at], font[at + 1], font[at + 2], font[at + 3]) === tag) return at;
    }
    return -1;
  };
  const mr = rec('maxp');
  if (mr < 0) return font;
  const mo = dv.getUint32(mr + 8);
  if (dv.getUint32(mr + 12) < 10 || dv.getUint32(mo) !== 0x00010000) return font;
  const oldP = dv.getUint16(mo + 6);
  const oldC = dv.getUint16(mo + 8);
  if (oldP >= points && oldC >= contours) return font;
  const out = font.slice();
  const ov = new DataView(out.buffer, out.byteOffset, out.byteLength);
  ov.setUint16(mo + 6, Math.min(0xffff, Math.max(oldP, points)));
  ov.setUint16(mo + 8, Math.min(0xffff, Math.max(oldC, contours)));
  const sum = (at: number, len: number) => {
    let s = 0;
    for (let o = at; o < at + len; o += 4) {
      let w = 0;
      for (let k = 0; k < 4; k++) w = (w << 8) | (o + k < out.length && o + k < at + len ? out[o + k] : 0);
      s = (s + (w >>> 0)) >>> 0;
    }
    return s;
  };
  ov.setUint32(mr + 4, sum(mo, ov.getUint32(mr + 12)));
  const hr = rec('head');
  if (hr >= 0) {
    const ho = ov.getUint32(hr + 8);
    ov.setUint32(ho + 8, 0);
    ov.setUint32(hr + 4, sum(ho, ov.getUint32(hr + 12)));
    ov.setUint32(ho + 8, (0xb1b0afba - sum(0, out.length)) >>> 0);
  }
  return out;
}

function serializeSubset(subset: FkSubset): Promise<Uint8Array> {
  if (typeof subset.encode !== 'function') throw fontkitChanged('Subset.encode');
  try {
    const out = subset.encode();
    const m = (subset as unknown as { [MAXP]?: { points: number; contours: number } })[MAXP];
    return Promise.resolve(m ? raiseMaxp(out, m.points, m.contours) : out);
  } catch (e) {
    return Promise.reject(e);
  }
}

/**
 * fontkit の TTF サブセット (3.0.0 でも同じ) は、グリフデータを 4 バイト境界に揃えずに、元のフォントの loca の形式 (short を含む) で
 * 出力するため、short 形式では奇数長のグリフ以降が全て化ける (Noto CJK 等で再現。OpenType の 'loca' の表: short 形式の位置は 2 で割った値)。サブセット生成クラスの _addGlyph を差し替え、
 * 各グリフを 4 バイト境界にパディングして loca オフセットの整合を保つ。
 */
export function patchFontkitSubset(font: FontManager) {
  // TrueType のフォント (CFF の表の無いもの) のサブセットの型を差し替える。CFF のフォントの createSubset は使わない
  const tt = font.all().find((f) => !new Uint8Array(f.buffer, 0, 4).every((b, i) => b === 'OTTO'.charCodeAt(i)));
  const any = tt?.fk as unknown as { createSubset(): object } | undefined;
  if (!any) return;
  const proto = Object.getPrototypeOf(any.createSubset()) as {
    _addGlyph(this: { glyf: Uint8Array[]; offset: number }, gid: number): number;
    [PATCHED]?: boolean;
  };
  if (proto[PATCHED]) return;
  if (typeof proto._addGlyph !== 'function') throw fontkitChanged('TTFSubset._addGlyph');
  const orig = proto._addGlyph;
  proto._addGlyph = function (gid: number) {
    const r = addGlyphOrEmpty(this as unknown as SubsetGlyphs, gid, orig);
    // 重なりのありうる印 (OVERLAP_SIMPLE) の付いた単純な字形は、輪郭の重なりを取り除いて入れる (可変フォントの実体の字形。glyfOverlaps.ts)。
    // 部分フォントに入る字形 (使う字形) だけなので、手間は使う字の数に比例する。字形ごとと文書ごとの手間の予算 (withUnionBudget) を超えたら、元の字形のまま
    const raw = this.glyf[this.glyf.length - 1];
    let merged = raw.length ? withUnionBudget(this, (budget) => glyphWithoutOverlaps(raw, budget)) : undefined;
    // 部品の輪郭の重なりがありうる印 (OVERLAP_COMPOUND) の付いた複合の字形は、部品を合わせた輪郭から、重なりを取り除いた単純な字形にする
    if (!merged && raw.length >= 14 && raw[0] & 0x80) {
      try {
        const font = (this as unknown as { font: { getGlyph(g: number): { path: { commands: PathCommand[] } } } }).font;
        merged = withUnionBudget(this, (budget) => compositeWithoutOverlaps(raw, font.getGlyph(gid).path.commands, budget));
      } catch {
        merged = undefined;
      }
    }
    if (merged) {
      this.glyf[this.glyf.length - 1] = merged;
      this.offset += merged.length - raw.length;
      // 部分フォントの maxp の点と輪郭の数の上限を、書き直した字形に合わせる (serializeSubset。'maxp' の maxPoints・maxContours)
      const dv = new DataView(merged.buffer, merged.byteOffset, merged.byteLength);
      const contours = dv.getInt16(0);
      const points = contours > 0 ? dv.getUint16(10 + 2 * (contours - 1)) + 1 : 0;
      const sub = this as unknown as { [MAXP]?: { points: number; contours: number } };
      const m = (sub[MAXP] ??= { points: 0, contours: 0 });
      m.points = Math.max(m.points, points);
      m.contours = Math.max(m.contours, contours);
    }
    const last = this.glyf[this.glyf.length - 1];
    const pad = (4 - (last.length % 4)) % 4;
    if (pad) {
      const padded = new Uint8Array(last.length + pad);
      padded.set(last, 0);
      this.glyf[this.glyf.length - 1] = padded;
      this.offset += pad;
    }
    return r;
  };
  proto[PATCHED] = true;
}

/** fontkit の TrueType の部分フォント (TTFSubset) の、書き出しの途中の表 (_addGlyph が 1 字形ずつ足す) */
type SubsetGlyphs = {
  font: { hmtx?: { metrics?: { length: number; get(i: number): { advance?: number } | undefined } }; _getTableStream?(tag: string): { readBuffer(n: number): Uint8Array } | null };
  glyf: Uint8Array[];
  offset: number;
  loca: { offsets: number[] };
  hmtx: { metrics: Array<{ advance: number; bearing: number }> };
};

/**
 * 部分フォントに字形 gid を足す (fontkit の _addGlyph = orig)。字形のデータが読めない字形 (loca の位置がずれて、glyf の中の別の所を指すなど。
 * 点の座標の読みが glyf の外へ出る・複合の字形の部品の番号を書く位置がデータの外になる) は、orig が例外になり、部分フォントの全体が
 * 書けず、PDF の全体が失敗していた。その字形は、輪郭の無い字形 (長さ 0 のデータ。OpenType の 'loca' の表: 次の字形と位置が同じ字形は
 * 輪郭を持たない) にし、送りは hmtx の値のままにする (組版で測った送りと同じ)。足しかけた表は、呼ぶ前の長さに戻す
 * (部品として includeGlyph が並びに足した字形は残るが、それぞれ自分の番に足すので、表は食い違わない)
 */
function addGlyphOrEmpty(s: SubsetGlyphs, gid: number, orig: (this: SubsetGlyphs, gid: number) => number): number {
  const n = s.glyf.length;
  const [locaN, hmtxN, offset] = [s.loca.offsets.length, s.hmtx.metrics.length, s.offset];
  try {
    return orig.call(s, gid);
  } catch {
    s.glyf.length = n;
    s.loca.offsets.length = locaN;
    s.hmtx.metrics.length = hmtxN;
    s.offset = offset;
    let advance = 0;
    try {
      // hmtx の送り (hMetrics の数より後ろの字形は、最後の送り。OpenType の 'hmtx' の表)
      const m = s.font.hmtx?.metrics;
      if (m && m.length) advance = m.get(Math.min(gid, m.length - 1))?.advance ?? 0;
    } catch {
      advance = 0;
    }
    const empty = new Uint8Array(0);
    s.glyf.push(empty);
    s.loca.offsets.push(s.offset);
    s.hmtx.metrics.push({ advance, bearing: 0 });
    return s.glyf.length - 1;
  }
}
