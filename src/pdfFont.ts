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
 *  - CFF の OpenType (先頭が OTTO): CFF の表だけを入れる。部分フォントにするときは、使った字のほかの字形を空にした CFF (cff.ts の subsetCff)。
 *    CID 方式の CFF (Top DICT に ROS がある) では、符号・W・ToUnicode を GID でなく CID で書く (CIDFontType0 は CID から charset で GID を引く。§9.7.4.2)
 *  - 部分フォントにしないもの: フォントのファイルをそのまま入れ、W と ToUnicode は、フォントの全部の字 (cmap の字) の字形で書く
 *
 * 埋め込むのは書き出しの前 (flushPdf。pdf-lib の flush の、フォントを埋め込む所と同じ時)。埋め込んだ後に新しい字を符号にしたら、
 * 次の flushPdf で、辞書を作り直す (pdf-lib と同じ)。
 */
import { PDFDocument, PDFFont, PDFHexString, PDFRef, PDFString, type PDFContext } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { FontManager } from './fontManager';
import { cffGidToCid, cffTable, subsetCff } from './cff';
import { msg } from './messages';
import { KumioriError } from './errors';
import { rejoin, thisCall } from './callContext';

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
  encode(s: EncodeStreamLike): void;
  encodeStream(): EncodeStreamLike;
}

type EncodeStreamLike = { on(ev: string, fn: (v: never) => void): EncodeStreamLike; end(): void };

/** 差し替え済みの印 (原型に付ける。テストで同じ fontkit を複数回読み込んでも二重に包まない) */
const PATCHED = Symbol.for('kumiori.pdfLibPatched');

const fontkitChanged = (what: string) =>
  new KumioriError('internal/patch-mismatch', msg(`@pdf-lib/fontkit の ${what} が見つかりません (fontkit のバージョンが変わり、pdfFont.ts の差し替えが合いません)`, `${what} of @pdf-lib/fontkit not found (the fontkit version has changed and the patches in pdfFont.ts no longer fit)`));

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
  /** CFF の部分フォントにする (使った字のほかの字形を空にした CFF。CFF の OpenType のとき) */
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
  private formView: PDFFont | undefined;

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
    // 1 つの符号から複数の字への対応)。字を取り出したとき・検索したときに「fi」になる。fontkit は字形を最初に作ったときの字で覚え、
    // フォントの中の呼び出し (glyphForCodePoint など) も this.getGlyph を通るので、ここで差し替える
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
        // 字形 0 (.notdef) は、部分フォントの番号 0 (W・ToUnicode に入れない)
        if (id > 0) this.subsetGlyphs[id - 1] = g;
        this.subsetIds.set(g.id, id);
        hex += hex4(id);
      }
    } else if (this.isCff) {
      const map = this.cids();
      for (const g of glyphs) {
        this.used.set(g.id, g);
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
      const glyphs = this.fk.layout(text, features?.length ? Object.fromEntries(features.map((x) => [x, true])) : undefined).glyphs;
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
      // ToUnicode の符号位置: 字と字形が同じ数なら 1 つずつ、違えば (合字など) 最初の字形に全部。fontkit は字形を番号で記憶し、
      // 符号位置は最初に作ったときの値で固定されるので、空で作られた字形には後から分かった符号位置を入れる。合字の字は元の字の並びにする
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

  /**
   * pdf-lib のフォームの欄 (updateAppearances など) に渡す形 (pdf-lib の PDFFont として見えるもの)。
   * 欄の見た目は、このフォントで符号にし、幅と高さを測る (埋め込みは flushPdf がする)
   */
  forPdfLib(): PDFFont {
    if (!this.formView) {
      const view = Object.create(PDFFont.prototype) as PDFFont & Record<string, unknown>;
      Object.assign(view, {
        ref: this.ref,
        doc: this.pdf,
        name: this.name,
        modified: false,
        encodeText: (t: string) => this.encodeText(t),
        widthOfTextAtSize: (t: string, s: number) => this.widthOfTextAtSize(t, s),
        heightAtSize: (s: number, o?: { descender?: boolean }) => this.heightAtSize(s, o),
        sizeAtHeight: (h: number) => this.sizeAtHeight(h),
        embed: async () => {},
      });
      this.formView = view;
    }
    return this.formView;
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
      // CFF の表だけを入れる (CIDFontType0C)。部分フォントなら、使った字のほかの字形を空にする
      const t = cffTable(this.bytes);
      if (t) {
        let bare = t;
        if (this.cffSubset) {
          try {
            bare = subsetCff(t, new Set(this.used.keys()));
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
 * 書き出しの前に、ドキュメントのフォントを埋め込み、pdf-lib の flush (フォームの欄の標準のフォント・添付のファイルなど) を呼ぶ
 */
export async function flushPdf(pdf: PDFDocument): Promise<void> {
  rejoin(thisCall(), await embedPdfFonts(pdf));
  rejoin(thisCall(), await pdf.flush());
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
 * 部分フォントを書き出す。fontkit の encodeStream は、書き出し (encode) を次の周回 (nextTick) のコールバックの中で走らせるので、
 * 壊れたフォント (glyf・loca・head の位置が範囲の外など) で encode が投げると、その例外は、どの Promise にも届かず、プロセスの
 * uncaughtException になる。同じ流れ (EncodeStream) を自分で作り、encode を try の中で呼んで、例外は Promise の拒否にする
 */
function serializeSubset(subset: FkSubset): Promise<Uint8Array> {
  if (typeof subset.encodeStream !== 'function' || typeof subset.encode !== 'function') throw fontkitChanged('Subset.encodeStream');
  // 流れの型 (restructure の EncodeStream) は、fontkit の外からは見えないので、何も書かない encode で 1 つ作らせて、その型を取る
  const Stream = subset.encodeStream.call({ encode() {} } as unknown as FkSubset).constructor as new () => EncodeStreamLike;
  return new Promise<Uint8Array>((resolve, reject) => {
    const parts: Uint8Array[] = [];
    const s = new Stream();
    s.on('data', ((bytes: Uint8Array) => void parts.push(bytes)) as never)
      .on('end', (() => {
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) {
          out.set(p, at);
          at += p.length;
        }
        resolve(out);
      }) as never)
      .on('error', ((err: unknown) => reject(err)) as never);
    try {
      subset.encode(s);
      s.end();
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * @pdf-lib/fontkit の TTF サブセットは、グリフデータを 4 バイト境界に揃えずに short 形式の loca を出力するため、
 * 奇数長のグリフ以降が全て化ける (Noto CJK 等で再現)。サブセット生成クラスの _addGlyph を差し替え、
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
    const last = this.glyf[this.glyf.length - 1];
    const pad = (4 - (last.length % 4)) % 4;
    if (pad) {
      const B = last.constructor as unknown as { alloc?: (n: number) => Uint8Array; new (n: number): Uint8Array };
      const padded = B.alloc ? B.alloc(last.length + pad) : new B(last.length + pad);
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
    // 書き出しの流れ (restructure の EncodeStream) は、fontkit の中の Buffer の型だけを受けるので、fontkit の読みで長さ 0 のものを作る
    const empty = emptyFontkitBuffer(s);
    if (!empty) throw new KumioriError('internal/patch-mismatch', msg('fontkit のサブセットフォントの字形のデータの型が分かりません', 'unknown type of glyph data in the fontkit subset'));
    s.glyf.push(empty);
    s.loca.offsets.push(s.offset);
    s.hmtx.metrics.push({ advance, bearing: 0 });
    return s.glyf.length - 1;
  }
}

/** fontkit の中の Buffer の型の、長さ 0 のもの (フォントの glyf の流れから読む。読めなければ、足した字形のデータの型から作る) */
function emptyFontkitBuffer(s: SubsetGlyphs): Uint8Array | undefined {
  try {
    const b = s.font._getTableStream?.('glyf')?.readBuffer(0);
    if (b) return b;
  } catch {
    // 下の代わりへ
  }
  const B = s.glyf[0]?.constructor as unknown as { alloc?: (n: number) => Uint8Array } | undefined;
  return B?.alloc?.(0);
}
