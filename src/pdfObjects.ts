/**
 * pdfObjects — PDF のオブジェクトの形 (ISO 32000-2 §7.3) と、描画の命令 (§8.2) の自前の型。
 *
 * 書き出す PDF のオブジェクト (名前・数・文字列・配列・辞書・ストリーム・参照・真偽・null) と、ページの中身のストリームの命令を、
 * pdf-lib 1.17.1 (MIT。THIRD_PARTY_NOTICES.md の 1 節) と同じバイト列で書く。前は pdf-lib の型 (PDFName・PDFDict など) を使っていた。
 * 名前とメソッドは pdf-lib と同じにしてある (使う所の書き換えを、読み込む所だけにするため)。書き方 (sizeInBytes・copyBytesInto) は、
 * pdf-lib の書き方を写したもの:
 *  - 辞書は「<<\n」+ 項目ごとに「鍵 値\n」+「>>」。項目の並びは足した順 (Map の順)
 *  - 配列は「[ 」+ 要素ごとに「要素 」+「]」
 *  - 数は numberToString (指数の形にしない 10 進。下の pdfNumberString)。絶対値が 32 ビットの浮動小数の最も小さい正規の値より小さい数は 0、
 *    有限でない数・最も大きい値を超える数は抑える (前は pdfLibPatches.ts の patchSmallNumbers が pdf-lib の PDFNumber.of を差し替えていた)
 *  - ストリームは「辞書\nstream\n」+ 中身 +「\nendstream」。辞書の Length は書くときに中身の長さにする
 *  - 名前は、! (0x21) から ~ (0x7E) の、区切りの文字・空白・# でない文字のほかを #XX (大文字の 16 進) にする (§7.3.5)
 *
 * PDF を読む所 (貼る PDF の画像・PDF/X・PDF/A の確認。pdfStreamGuard.ts・pdfxVerify.ts・pdfaVerify.ts) は、pdf-lib の読み手と型のままで、
 * 読んだオブジェクトを書き出す文書へ写すとき (pdfImport.ts) に、この型へ写し替える。
 */
import { fromCharCodes, fromCodePoints } from './arrayLoop';
import { KumioriError } from './errors';
import { msg } from './messages';

/** PDF の実数の最も大きい値 (ISO 32000-1 の附属書 C の表 C.1 の 32 ビットの浮動小数の値) */
export const PDF_REAL_MAX = 3.403e38;

const unexpectedType = (want: string, got: unknown) =>
  new KumioriError('internal/pdf-object-type', msg(`PDF のオブジェクトの型が違います (${want} を求めたところに ${got === undefined ? 'undefined' : (got as object)?.constructor?.name ?? typeof got})`, `unexpected PDF object type (expected ${want}, got ${got === undefined ? 'undefined' : (got as object)?.constructor?.name ?? typeof got})`));

/** 文字列の各字の符号 (0〜255 の前提) を、配列の位置から書く。書いた長さを返す */
function copyString(str: string, buffer: Uint8Array, offset: number): number {
  const length = str.length;
  for (let i = 0; i < length; i++) buffer[offset++] = str.charCodeAt(i);
  return length;
}

/**
 * 数を、PDF の数の文字にする (ISO 32000-2 §7.3.3。実数は指数を書かない小数)。pdf-lib の numberToString と同じ文字
 * (JavaScript の String で指数の形になる数を、小数に書き直す)
 */
export function pdfNumberString(num: number): string {
  let numStr = String(num);
  if (Math.abs(num) < 1.0) {
    const e = parseInt(num.toString().split('e-')[1]);
    if (e) {
      const negative = num < 0;
      if (negative) num *= -1;
      num *= Math.pow(10, e - 1);
      numStr = '0.' + new Array(e).join('0') + num.toString().substring(2);
      if (negative) numStr = '-' + numStr;
    }
  } else {
    let e = parseInt(num.toString().split('+')[1]);
    if (e > 20) {
      e -= 20;
      num /= Math.pow(10, e);
      numStr = num.toString() + new Array(e + 1).join('0');
    }
  }
  return numStr;
}

/** PDF のオブジェクト (ISO 32000-2 §7.3) */
export abstract class PDFObject {
  /** 写し (配列・辞書・ストリームは、中の要素を写さない浅い写し。context を渡せば、その文脈のもの) */
  abstract clone(context?: PDFContext): PDFObject;
  abstract toString(): string;
  /** 書いたときのバイト数 */
  abstract sizeInBytes(): number;
  /** buffer の offset から書き、書いたバイト数を返す */
  abstract copyBytesInto(buffer: Uint8Array, offset: number): number;
}

/** null (§7.3.9) */
class PDFNullObject extends PDFObject {
  asNull(): null {
    return null;
  }
  clone(): PDFNullObject {
    return this;
  }
  toString(): string {
    return 'null';
  }
  sizeInBytes(): number {
    return 4;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    return copyString('null', buffer, offset);
  }
}
/** null は 1 つだけ (pdf-lib と同じく値。型は typeof PDFNull) */
export const PDFNull = new PDFNullObject();
export type PDFNull = PDFNullObject;

/** 真偽 (§7.3.2) */
export class PDFBool extends PDFObject {
  static readonly True = new PDFBool(true);
  static readonly False = new PDFBool(false);
  private constructor(private readonly value: boolean) {
    super();
  }
  asBoolean(): boolean {
    return this.value;
  }
  clone(): PDFBool {
    return this;
  }
  toString(): string {
    return String(this.value);
  }
  sizeInBytes(): number {
    return this.value ? 4 : 5;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    return copyString(this.value ? 'true' : 'false', buffer, offset);
  }
}

/** 数 (§7.3.3) */
export class PDFNumber extends PDFObject {
  /**
   * 数。絶対値が PDF の実数の最も小さい正規の値 (約 1.175e-38) より小さい数は 0 にする (pdfNumberString は、10 の 308 乗を超える桁の
   * 非正規化数を小数に書き直すとき Infinity を掛け、PDF の数でない字を書く)。それより大きい小さな数 (大きな viewBox の SVG を置く倍率 5e-8 など) は、
   * 0 にすると絵が消えるので、そのまま書く。有限でない数も PDF の数でない字 (「Infinity」「NaN」) になり、読み手が構文の誤りで止まるので、
   * NaN は 0 に、無限大と、最も大きい値を超える数は、最も大きい値 (符号は残す) にする
   */
  static of(n: number): PDFNumber {
    return new PDFNumber(Number.isNaN(n) ? 0 : Math.abs(n) < 1.175494e-38 ? 0 : Math.max(-PDF_REAL_MAX, Math.min(PDF_REAL_MAX, n)));
  }
  private readonly stringValue: string;
  private constructor(private readonly numberValue: number) {
    super();
    this.stringValue = pdfNumberString(numberValue);
  }
  asNumber(): number {
    return this.numberValue;
  }
  value(): number {
    return this.numberValue;
  }
  clone(): PDFNumber {
    return PDFNumber.of(this.numberValue);
  }
  toString(): string {
    return this.stringValue;
  }
  sizeInBytes(): number {
    return this.stringValue.length;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    return copyString(this.stringValue, buffer, offset);
  }
}

/** 名前の中で、そのまま書ける字 (! から ~ の、空白・区切りの文字・# でないもの。§7.3.5) */
const REGULAR = (() => {
  const t = new Uint8Array(256);
  for (let c = 0x21; c <= 0x7e; c++) t[c] = 1;
  for (const ch of '()<>[]{}/%#') t[ch.charCodeAt(0)] = 0;
  return t;
})();
/**
 * 名前のプール (同じ名前を同じオブジェクトにする)。弱い参照で持ち、使われなくなった名前は手放す: 名前には文書の文字列から作るもの
 * (スタンプの名前・特色の名前・独自のタグ・埋め込む PDF の中の名前) があり、強い参照で持つと、1 つのプロセスで文書を続けて組むたびに、
 * その分のメモリが戻らずに増え続けた。生きている間は同じ名前は同じオブジェクトなので、=== で比べられることは変わらない
 */
const namePool = new Map<string, WeakRef<PDFName>>();
const nameGone = new FinalizationRegistry<string>((key) => {
  if (namePool.get(key)?.deref() === undefined) namePool.delete(key);
});

/** 名前 (§7.3.5)。同じ名前は同じもの (=== で比べられる) */
export class PDFName extends PDFObject {
  /** 名前 (#XX の 16 進 (大文字) を解いた名前で引く。pdf-lib の PDFName.of と同じ) */
  static of(name: string): PDFName {
    // 16 進は大文字でも小文字でもよい (ISO 32000-2 §7.3.5)
    return PDFName.ofBytes(name.replace(/#([\dA-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))));
  }
  /**
   * 名前のバイト列 (1 字が 1 バイトの文字列) をそのまま名前にする (# を 16 進のエスケープとして解かない)。文書の文字列から作る名前
   * (特色の名前・スタンプの名前・構造の種類) は、こちらで作る (「#41」を A と読まない)。名前に入れられない NUL (§7.3.5) は除く
   */
  static ofBytes(raw: string): PDFName {
    const decoded = raw.includes('\0') ? raw.split('\0').join('') : raw;
    let n = namePool.get(decoded)?.deref();
    if (!n) {
      n = new PDFName(decoded);
      namePool.set(decoded, new WeakRef(n));
      nameGone.register(n, decoded);
    }
    return n;
  }
  private readonly encodedName: string;
  private constructor(name: string) {
    super();
    let encoded = '/';
    for (let i = 0; i < name.length; i++) {
      const code = name.charCodeAt(i);
      encoded += REGULAR[code] ? name[i] : `#${code.toString(16).padStart(2, '0').toUpperCase()}`;
    }
    this.encodedName = encoded;
  }
  /** 名前のバイト列 (#XX を解いたもの) */
  asBytes(): Uint8Array {
    const s = this.encodedName;
    const out: number[] = [];
    for (let i = 1; i < s.length; i++) {
      const m = s[i] === '#' ? /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 1, i + 3)) : null;
      if (s[i] === '#' && m) {
        out.push(parseInt(m[0], 16));
        i += m[0].length;
      } else if (s[i] !== '#') out.push(s.charCodeAt(i));
    }
    return new Uint8Array(out);
  }
  decodeText(): string {
    return fromCharCodes(this.asBytes());
  }
  /** 書く形 (/ で始まる) */
  asString(): string {
    return this.encodedName;
  }
  value(): string {
    return this.encodedName;
  }
  clone(): PDFName {
    return this;
  }
  toString(): string {
    return this.encodedName;
  }
  sizeInBytes(): number {
    return this.encodedName.length;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    return copyString(this.encodedName, buffer, offset);
  }
}

/** PDFDocEncoding の、Latin-1 と違う所 (ISO 32000-2 の附属書 D の表 D.2) */
const PDF_DOC_DIFF: Record<number, number> = {
  0x16: 0x17, 0x18: 0x2d8, 0x19: 0x2c7, 0x1a: 0x2c6, 0x1b: 0x2d9, 0x1c: 0x2dd, 0x1d: 0x2db, 0x1e: 0x2da, 0x1f: 0x2dc, 0x7f: 0xfffd,
  0x80: 0x2022, 0x81: 0x2020, 0x82: 0x2021, 0x83: 0x2026, 0x84: 0x2014, 0x85: 0x2013, 0x86: 0x192, 0x87: 0x2044, 0x88: 0x2039, 0x89: 0x203a,
  0x8a: 0x2212, 0x8b: 0x2030, 0x8c: 0x201e, 0x8d: 0x201c, 0x8e: 0x201d, 0x8f: 0x2018, 0x90: 0x2019, 0x91: 0x201a, 0x92: 0x2122, 0x93: 0xfb01,
  0x94: 0xfb02, 0x95: 0x141, 0x96: 0x152, 0x97: 0x160, 0x98: 0x178, 0x99: 0x17d, 0x9a: 0x131, 0x9b: 0x142, 0x9c: 0x153, 0x9d: 0x161,
  0x9e: 0x17e, 0x9f: 0xfffd, 0xa0: 0x20ac, 0xad: 0xfffd,
};
/**
 * 文字列のバイト列を、文字にする (§7.9.2.2: 先頭が UTF-16 の BOM なら UTF-16、そうでなければ PDFDocEncoding)。
 * pdf-lib の decodeText と同じ (UTF-16 の、組にならないサロゲートは U+FFFD)
 */
export function decodePdfText(bytes: Uint8Array): string {
  const be = bytes[0] === 0xfe && bytes[1] === 0xff;
  const le = bytes[0] === 0xff && bytes[1] === 0xfe;
  if (!be && !le) return fromCodePoints(Array.from(bytes, (b) => PDF_DOC_DIFF[b] ?? b));
  if (bytes.length <= 1) return '�';
  const at = (i: number) => (le ? (bytes[i + 1] << 8) | bytes[i] : (bytes[i] << 8) | bytes[i + 1]);
  const cps: number[] = [];
  let i = 2;
  while (bytes.length - i >= 2) {
    const first = at(i);
    i += 2;
    if (first >= 0xd800 && first <= 0xdbff) {
      if (bytes.length - i < 2) cps.push(0xfffd);
      else {
        const second = at(i);
        i += 2;
        if (second >= 0xdc00 && second <= 0xdfff) cps.push(first, second);
        else cps.push(0xfffd);
      }
    } else if (first >= 0xdc00 && first <= 0xdfff) {
      i += 2;
      cps.push(0xfffd);
    } else cps.push(first);
  }
  if (i < bytes.length) cps.push(0xfffd);
  return fromCodePoints(cps);
}

/** 文字列 (§7.3.4.2 のリテラル文字列)。中身は、書く形 (括弧の内の、エスケープを含む文字) のまま持つ */
export class PDFString extends PDFObject {
  static of(value: string): PDFString {
    return new PDFString(value);
  }
  /** 日付の文字列 (§7.9.4。協定世界時の「D:YYYYMMDDHHmmSSZ」) */
  static fromDate(date: Date): PDFString {
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    return new PDFString(`D:${p(date.getUTCFullYear(), 4)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`);
  }
  private constructor(private readonly value: string) {
    super();
  }
  /** 中身のバイト列 (エスケープを解いたもの。§7.3.4.2 の表 3) */
  asBytes(): Uint8Array {
    const v = this.value;
    const out: number[] = [];
    let octal = '';
    let escaped = false;
    const push = (b?: number) => {
      if (b !== undefined) out.push(b);
      escaped = false;
    };
    for (let i = 0; i < v.length; i++) {
      const c = v.charCodeAt(i);
      const next = v[i + 1];
      if (!escaped) {
        if (c === 0x5c) escaped = true;
        else push(c);
      } else if (c === 0x0a || c === 0x0d) push();
      else if (c === 0x6e) push(0x0a);
      else if (c === 0x72) push(0x0d);
      else if (c === 0x74) push(0x09);
      else if (c === 0x62) push(0x08);
      else if (c === 0x66) push(0x0c);
      else if (c === 0x28 || c === 0x29) push(c);
      else if (c === 0x08) push(0x5c);
      else if (c >= 0x30 && c <= 0x37) {
        octal += v[i];
        if (octal.length === 3 || !(next >= '0' && next <= '7')) {
          push(parseInt(octal, 8));
          octal = '';
        }
      } else push(c);
    }
    return new Uint8Array(out);
  }
  decodeText(): string {
    return decodePdfText(this.asBytes());
  }
  asString(): string {
    return this.value;
  }
  clone(): PDFString {
    return PDFString.of(this.value);
  }
  toString(): string {
    return `(${this.value})`;
  }
  sizeInBytes(): number {
    return this.value.length + 2;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    buffer[offset++] = 0x28;
    copyString(this.value, buffer, offset);
    buffer[offset + this.value.length] = 0x29;
    return this.value.length + 2;
  }
}

/** 文字の UTF-16BE の 16 進 (BOM の FEFF を先に付ける。大文字。pdf-lib の PDFHexString.fromText と同じ) */
function utf16Hex(text: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return hex;
}

/** 16 進の文字列 (§7.3.4.3)。中身は 16 進の字のまま持つ */
export class PDFHexString extends PDFObject {
  static of(value: string): PDFHexString {
    return new PDFHexString(value);
  }
  /** 文字を UTF-16BE (BOM 付き) の 16 進の文字列にする (§7.9.2.2) */
  static fromText(value: string): PDFHexString {
    return new PDFHexString(utf16Hex(value));
  }
  constructor(private readonly value: string) {
    super();
  }
  asBytes(): Uint8Array {
    const hex = this.value + (this.value.length % 2 === 1 ? '0' : '');
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
    return out;
  }
  decodeText(): string {
    return decodePdfText(this.asBytes());
  }
  asString(): string {
    return this.value;
  }
  clone(): PDFHexString {
    return PDFHexString.of(this.value);
  }
  toString(): string {
    return `<${this.value}>`;
  }
  sizeInBytes(): number {
    return this.value.length + 2;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    buffer[offset++] = 0x3c;
    copyString(this.value, buffer, offset);
    buffer[offset + this.value.length] = 0x3e;
    return this.value.length + 2;
  }
}

const refPool = new Map<string, PDFRef>();
/** 間接参照 (§7.3.10)。同じ番号は同じもの */
export class PDFRef extends PDFObject {
  static of(objectNumber: number, generationNumber = 0): PDFRef {
    const tag = `${objectNumber} ${generationNumber} R`;
    let r = refPool.get(tag);
    if (!r) refPool.set(tag, (r = new PDFRef(objectNumber, generationNumber, tag)));
    return r;
  }
  private constructor(
    readonly objectNumber: number,
    readonly generationNumber: number,
    readonly tag: string,
  ) {
    super();
  }
  clone(): PDFRef {
    return this;
  }
  toString(): string {
    return this.tag;
  }
  sizeInBytes(): number {
    return this.tag.length;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    return copyString(this.tag, buffer, offset);
  }
}

/** 引く型 (クラスか、PDFNull) */
type ObjectType<T> = { prototype: T } | (T extends PDFNull ? PDFNull : never);
type LookupKey = PDFObject | undefined;

/** 型の一覧に合うか (pdf-lib の lookup と同じ。PDFNull は値で比べる) */
function matchType(result: PDFObject | undefined, types: unknown[]): boolean {
  for (const t of types) if (t === PDFNull ? result === PDFNull : result instanceof (t as abstract new () => unknown)) return true;
  return false;
}
const typeNames = (types: unknown[]) => types.map((t) => (t === PDFNull ? 'PDFNull' : (t as { name: string }).name)).join(' | ');

/** 配列 (§7.3.6) */
export class PDFArray extends PDFObject {
  static withContext(context: PDFContext): PDFArray {
    return new PDFArray(context);
  }
  private readonly array: PDFObject[] = [];
  private constructor(private readonly context: PDFContext) {
    super();
  }
  size(): number {
    return this.array.length;
  }
  push(object: PDFObject): void {
    this.array.push(object);
  }
  insert(index: number, object: PDFObject): void {
    this.array.splice(index, 0, object);
  }
  indexOf(object: PDFObject): number | undefined {
    const i = this.array.indexOf(object);
    return i === -1 ? undefined : i;
  }
  remove(index: number): void {
    this.array.splice(index, 1);
  }
  set(index: number, object: PDFObject): void {
    this.array[index] = object;
  }
  get(index: number): PDFObject {
    return this.array[index];
  }
  lookupMaybe<A extends PDFObject>(index: number, a: ObjectType<A>): A | undefined;
  lookupMaybe<A extends PDFObject, B extends PDFObject>(index: number, a: ObjectType<A>, b: ObjectType<B>): A | B | undefined;
  lookupMaybe<A extends PDFObject, B extends PDFObject, C extends PDFObject>(index: number, a: ObjectType<A>, b: ObjectType<B>, c: ObjectType<C>): A | B | C | undefined;
  lookupMaybe(index: number, ...types: unknown[]): unknown {
    return (this.context.lookupMaybe as (r: LookupKey, ...t: unknown[]) => unknown)(this.get(index), ...types);
  }
  lookup(index: number): PDFObject | undefined;
  lookup<A extends PDFObject>(index: number, a: ObjectType<A>): A;
  lookup<A extends PDFObject, B extends PDFObject>(index: number, a: ObjectType<A>, b: ObjectType<B>): A | B;
  lookup<A extends PDFObject, B extends PDFObject, C extends PDFObject>(index: number, a: ObjectType<A>, b: ObjectType<B>, c: ObjectType<C>): A | B | C;
  lookup(index: number, ...types: unknown[]): unknown {
    return (this.context.lookup as (r: LookupKey, ...t: unknown[]) => unknown)(this.get(index), ...types);
  }
  asArray(): PDFObject[] {
    return this.array.slice();
  }
  clone(context?: PDFContext): PDFArray {
    const c = PDFArray.withContext(context || this.context);
    for (const o of this.array) c.push(o);
    return c;
  }
  toString(): string {
    let s = '[ ';
    for (const o of this.array) s += o.toString() + ' ';
    return s + ']';
  }
  sizeInBytes(): number {
    let size = 3;
    for (const o of this.array) size += o.sizeInBytes() + 1;
    return size;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    const start = offset;
    buffer[offset++] = 0x5b;
    buffer[offset++] = 0x20;
    for (const o of this.array) {
      offset += o.copyBytesInto(buffer, offset);
      buffer[offset++] = 0x20;
    }
    buffer[offset++] = 0x5d;
    return offset - start;
  }
}

/** 辞書 (§7.3.7)。項目は足した順に書く */
export class PDFDict extends PDFObject {
  static withContext(context: PDFContext): PDFDict {
    return new PDFDict(new Map(), context);
  }
  static fromMapWithContext(map: Map<PDFName, PDFObject>, context: PDFContext): PDFDict {
    return new PDFDict(map, context);
  }
  protected constructor(
    private readonly dict: Map<PDFName, PDFObject>,
    readonly context: PDFContext,
  ) {
    super();
  }
  keys(): PDFName[] {
    return Array.from(this.dict.keys());
  }
  values(): PDFObject[] {
    return Array.from(this.dict.values());
  }
  entries(): [PDFName, PDFObject][] {
    return Array.from(this.dict.entries());
  }
  set(key: PDFName, value: PDFObject): void {
    this.dict.set(key, value);
  }
  /** 値 (null の値は、preservePDFNull でなければ undefined) */
  get(key: PDFName, preservePDFNull = false): PDFObject | undefined {
    const v = this.dict.get(key);
    return v === PDFNull && !preservePDFNull ? undefined : v;
  }
  has(key: PDFName): boolean {
    const v = this.dict.get(key);
    return v !== undefined && v !== PDFNull;
  }
  lookupMaybe<A extends PDFObject>(key: PDFName, a: ObjectType<A>): A | undefined;
  lookupMaybe<A extends PDFObject, B extends PDFObject>(key: PDFName, a: ObjectType<A>, b: ObjectType<B>): A | B | undefined;
  lookupMaybe<A extends PDFObject, B extends PDFObject, C extends PDFObject>(key: PDFName, a: ObjectType<A>, b: ObjectType<B>, c: ObjectType<C>): A | B | C | undefined;
  lookupMaybe(key: PDFName, ...types: unknown[]): unknown {
    const keepNull = types.includes(PDFNull);
    const v = (this.context.lookupMaybe as (r: LookupKey, ...t: unknown[]) => unknown)(this.get(key, keepNull), ...types);
    return v === PDFNull && !keepNull ? undefined : v;
  }
  lookup(key: PDFName): PDFObject | undefined;
  lookup<A extends PDFObject>(key: PDFName, a: ObjectType<A>): A;
  lookup<A extends PDFObject, B extends PDFObject>(key: PDFName, a: ObjectType<A>, b: ObjectType<B>): A | B;
  lookup<A extends PDFObject, B extends PDFObject, C extends PDFObject>(key: PDFName, a: ObjectType<A>, b: ObjectType<B>, c: ObjectType<C>): A | B | C;
  lookup(key: PDFName, ...types: unknown[]): unknown {
    const keepNull = types.includes(PDFNull);
    const v = (this.context.lookup as (r: LookupKey, ...t: unknown[]) => unknown)(this.get(key, keepNull), ...types);
    return v === PDFNull && !keepNull ? undefined : v;
  }
  delete(key: PDFName): boolean {
    return this.dict.delete(key);
  }
  asMap(): Map<PDFName, PDFObject> {
    return new Map(this.dict);
  }
  /** この辞書に無い、tag-数 の形の名前 (文脈の乱数で付ける。pdf-lib の uniqueKey と同じ) */
  uniqueKey(tag = ''): PDFName {
    const existing = this.keys();
    let key = PDFName.of(this.context.addRandomSuffix(tag, 10));
    while (existing.includes(key)) key = PDFName.of(this.context.addRandomSuffix(tag, 10));
    return key;
  }
  clone(context?: PDFContext): PDFDict {
    const c = PDFDict.withContext(context || this.context);
    for (const [k, v] of this.dict) c.set(k, v);
    return c;
  }
  toString(): string {
    let s = '<<\n';
    for (const [k, v] of this.dict) s += k.toString() + ' ' + v.toString() + '\n';
    return s + '>>';
  }
  sizeInBytes(): number {
    let size = 5;
    for (const [k, v] of this.dict) size += k.sizeInBytes() + v.sizeInBytes() + 2;
    return size;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    const start = offset;
    buffer[offset++] = 0x3c;
    buffer[offset++] = 0x3c;
    buffer[offset++] = 0x0a;
    for (const [k, v] of this.dict) {
      offset += k.copyBytesInto(buffer, offset);
      buffer[offset++] = 0x20;
      offset += v.copyBytesInto(buffer, offset);
      buffer[offset++] = 0x0a;
    }
    buffer[offset++] = 0x3e;
    buffer[offset++] = 0x3e;
    return offset - start;
  }
}

const LENGTH = PDFName.of('Length');
const STREAM = '\nstream\n';
const ENDSTREAM = '\nendstream';

/** ストリーム (§7.3.8)。中身はそれぞれの形が持つ */
export abstract class PDFStream extends PDFObject {
  constructor(readonly dict: PDFDict) {
    super();
  }
  abstract getContents(): Uint8Array;
  getContentsSize(): number {
    return this.getContents().length;
  }
  getContentsString(): string {
    return latin1(this.getContents());
  }
  /** 辞書の Length を、中身の長さにする */
  updateDict(): void {
    this.dict.set(LENGTH, PDFNumber.of(this.getContentsSize()));
  }
  sizeInBytes(): number {
    this.updateDict();
    return this.dict.sizeInBytes() + this.getContentsSize() + 18;
  }
  toString(): string {
    this.updateDict();
    return this.dict.toString() + STREAM + this.getContentsString() + ENDSTREAM;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    this.updateDict();
    const start = offset;
    offset += this.dict.copyBytesInto(buffer, offset);
    offset += copyString(STREAM, buffer, offset);
    const contents = this.getContents();
    buffer.set(contents, offset);
    offset += contents.length;
    offset += copyString(ENDSTREAM, buffer, offset);
    return offset - start;
  }
}

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/** 中身をバイト列で持つストリーム (圧縮の済んだもの・圧縮しないもの) */
export class PDFRawStream extends PDFStream {
  static of(dict: PDFDict, contents: Uint8Array): PDFRawStream {
    return new PDFRawStream(dict, contents);
  }
  private constructor(
    dict: PDFDict,
    readonly contents: Uint8Array,
  ) {
    super(dict);
  }
  asUint8Array(): Uint8Array {
    return this.contents.slice();
  }
  clone(context?: PDFContext): PDFRawStream {
    return PDFRawStream.of(this.dict.clone(context), this.contents.slice());
  }
  getContents(): Uint8Array {
    return this.contents;
  }
  getContentsSize(): number {
    return this.contents.length;
  }
}

/** 圧縮の関数 (FlateDecode。§7.4.4) */
export type Deflate = (data: Uint8Array) => Uint8Array;

/**
 * 書くときに圧縮するストリーム (中身を圧縮前の形で持ち、初めて読んだときに圧縮して覚える)。encode が false なら圧縮しない。
 * 圧縮の関数は、文脈の deflate (書き手が、書く前に useDeflate で替える)
 */
export abstract class PDFFlateStream extends PDFStream {
  private cached?: Uint8Array;
  private deflater?: Deflate;
  constructor(
    dict: PDFDict,
    readonly encode: boolean,
  ) {
    super(dict);
    if (encode) dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
  }
  /** 圧縮前の中身 */
  abstract getUnencodedContents(): Uint8Array;
  /** 中身が変わった (覚えた圧縮の結果を捨てる) */
  protected resetContents(): void {
    this.cached = undefined;
  }
  /** 圧縮の関数を替える (覚えた圧縮の結果は捨てる) */
  useDeflate(deflate: Deflate): void {
    if (!this.encode) return;
    this.deflater = deflate;
    this.cached = undefined;
  }
  getContents(): Uint8Array {
    return (this.cached ??= this.encode ? (this.deflater ?? this.dict.context.deflate)(this.getUnencodedContents()) : this.getUnencodedContents());
  }
  getContentsSize(): number {
    return this.getContents().length;
  }
}

/** 描画の命令の名前 (ISO 32000-2 の附属書 A の表 A.1。pdf-lib の PDFOperatorNames と同じ名前) */
export enum PDFOperatorNames {
  NonStrokingColor = 'sc',
  NonStrokingColorN = 'scn',
  NonStrokingColorRgb = 'rg',
  NonStrokingColorGray = 'g',
  NonStrokingColorCmyk = 'k',
  NonStrokingColorspace = 'cs',
  StrokingColor = 'SC',
  StrokingColorN = 'SCN',
  StrokingColorRgb = 'RG',
  StrokingColorGray = 'G',
  StrokingColorCmyk = 'K',
  StrokingColorspace = 'CS',
  BeginMarkedContentSequence = 'BDC',
  BeginMarkedContent = 'BMC',
  EndMarkedContent = 'EMC',
  MarkedContentPointWithProps = 'DP',
  MarkedContentPoint = 'MP',
  DrawObject = 'Do',
  ConcatTransformationMatrix = 'cm',
  PopGraphicsState = 'Q',
  PushGraphicsState = 'q',
  SetFlatness = 'i',
  SetGraphicsStateParams = 'gs',
  SetLineCapStyle = 'J',
  SetLineDashPattern = 'd',
  SetLineJoinStyle = 'j',
  SetLineMiterLimit = 'M',
  SetLineWidth = 'w',
  SetTextMatrix = 'Tm',
  SetRenderingIntent = 'ri',
  AppendRectangle = 're',
  BeginInlineImage = 'BI',
  BeginInlineImageData = 'ID',
  EndInlineImage = 'EI',
  ClipEvenOdd = 'W*',
  ClipNonZero = 'W',
  CloseAndStroke = 's',
  CloseFillEvenOddAndStroke = 'b*',
  CloseFillNonZeroAndStroke = 'b',
  ClosePath = 'h',
  AppendBezierCurve = 'c',
  CurveToReplicateFinalPoint = 'y',
  CurveToReplicateInitialPoint = 'v',
  EndPath = 'n',
  FillEvenOddAndStroke = 'B*',
  FillEvenOdd = 'f*',
  FillNonZeroAndStroke = 'B',
  FillNonZero = 'f',
  LegacyFillNonZero = 'F',
  LineTo = 'l',
  MoveTo = 'm',
  ShadingFill = 'sh',
  StrokePath = 'S',
  BeginText = 'BT',
  EndText = 'ET',
  MoveText = 'Td',
  MoveTextSetLeading = 'TD',
  NextLine = 'T*',
  SetCharacterSpacing = 'Tc',
  SetFontAndSize = 'Tf',
  SetTextHorizontalScaling = 'Tz',
  SetTextLineHeight = 'TL',
  SetTextRenderingMode = 'Tr',
  SetTextRise = 'Ts',
  SetWordSpacing = 'Tw',
  ShowText = 'Tj',
  ShowTextAdjusted = 'TJ',
  ShowTextLine = "'",
  ShowTextLineAndSpace = '"',
  Type3D0 = 'd0',
  Type3D1 = 'd1',
  BeginCompatibilitySection = 'BX',
  EndCompatibilitySection = 'EX',
}

/** 命令の引数 (オブジェクトか、そのまま書く文字) */
export type PDFOperatorArg = string | PDFName | PDFArray | PDFNumber | PDFString | PDFHexString | PDFDict;

/** 描画の命令 (§8.2: 引数を空白で区切って並べ、最後に命令の名前) */
export class PDFOperator {
  static of(name: PDFOperatorNames | string, args?: PDFOperatorArg[]): PDFOperator {
    return new PDFOperator(name, args ?? []);
  }
  private constructor(
    private readonly name: string,
    private readonly args: PDFOperatorArg[],
  ) {}
  clone(context?: PDFContext): PDFOperator {
    return PDFOperator.of(
      this.name,
      this.args.map((a) => (a instanceof PDFObject ? (a.clone(context) as PDFOperatorArg) : a)),
    );
  }
  toString(): string {
    let s = '';
    for (const a of this.args) s += String(a) + ' ';
    return s + this.name;
  }
  sizeInBytes(): number {
    let size = 0;
    for (const a of this.args) size += (a instanceof PDFObject ? a.sizeInBytes() : a.length) + 1;
    return size + this.name.length;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    const start = offset;
    for (const a of this.args) {
      offset += a instanceof PDFObject ? a.copyBytesInto(buffer, offset) : copyString(a, buffer, offset);
      buffer[offset++] = 0x20;
    }
    offset += copyString(this.name, buffer, offset);
    return offset - start;
  }
}

/** 命令の並びのストリーム (ページの中身・Form XObject。§7.8.2)。命令ごとに改行で区切る */
export class PDFContentStream extends PDFFlateStream {
  static of(dict: PDFDict, operators: PDFOperator[], encode = true): PDFContentStream {
    return new PDFContentStream(dict, operators, encode);
  }
  private constructor(
    dict: PDFDict,
    /** 命令の並び (push が足していく配列そのもの) */
    readonly operators: PDFOperator[],
    encode: boolean,
  ) {
    super(dict, encode);
  }
  push(...operators: PDFOperator[]): void {
    for (const o of operators) this.operators.push(o);
  }
  clone(context?: PDFContext): PDFContentStream {
    return PDFContentStream.of(
      this.dict.clone(context),
      this.operators.map((o) => o.clone(context)),
      this.encode,
    );
  }
  getContentsString(): string {
    let s = '';
    for (const o of this.operators) s += `${o}\n`;
    return s;
  }
  getUnencodedContents(): Uint8Array {
    let size = 0;
    for (const o of this.operators) size += o.sizeInBytes() + 1;
    const buffer = new Uint8Array(size);
    let offset = 0;
    for (const o of this.operators) {
      offset += o.copyBytesInto(buffer, offset);
      buffer[offset++] = 0x0a;
    }
    return buffer;
  }
}

/** 読めなかったオブジェクト (貼る PDF の写しに入りうる。バイト列のまま書く) */
export class PDFInvalidObject extends PDFObject {
  static of(data: Uint8Array): PDFInvalidObject {
    return new PDFInvalidObject(data);
  }
  private constructor(private readonly data: Uint8Array) {
    super();
  }
  clone(): PDFInvalidObject {
    return PDFInvalidObject.of(this.data.slice());
  }
  toString(): string {
    return `PDFInvalidObject(${this.data.length} bytes)`;
  }
  sizeInBytes(): number {
    return this.data.length;
  }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    buffer.set(this.data, offset);
    return this.data.length;
  }
}

/** オブジェクトを作る書き方 (pdf-lib の context.obj と同じ: 文字は名前、数は数、配列・オブジェクトは配列・辞書。undefined の項目は書かない) */
export type Literal = LiteralObject | LiteralArray | string | number | boolean | null | undefined | PDFObject;
export interface LiteralObject {
  [name: string]: Literal;
}
export type LiteralArray = Literal[];

/**
 * 文書のオブジェクトの文脈: 間接オブジェクトの表 (§7.3.10)・trailer に書くもの・名前の乱数。
 * 番号は、取った順に 1 から (pdf-lib の PDFContext と同じ)
 */
export class PDFContext {
  static create(deflate: Deflate): PDFContext {
    return new PDFContext(deflate);
  }
  /** いちばん大きい番号 */
  largestObjectNumber = 0;
  /** trailer に書くもの (§7.5.5) */
  trailerInfo: { Root?: PDFObject; Encrypt?: PDFObject; Info?: PDFObject; ID?: PDFObject } = {};
  private readonly indirectObjects = new Map<PDFRef, PDFObject>();
  /** 名前の乱数の種 (pdf-lib の SimpleRNG.withSeed(1) と同じ数の並び) */
  private seed = 1;
  private constructor(
    /** 圧縮するストリーム (PDFFlateStream・flateStream) を圧縮する関数 */
    readonly deflate: Deflate,
  ) {}
  assign(ref: PDFRef, object: PDFObject): void {
    this.indirectObjects.set(ref, object);
    if (ref.objectNumber > this.largestObjectNumber) this.largestObjectNumber = ref.objectNumber;
  }
  nextRef(): PDFRef {
    this.largestObjectNumber += 1;
    return PDFRef.of(this.largestObjectNumber);
  }
  register(object: PDFObject): PDFRef {
    const ref = this.nextRef();
    this.assign(ref, object);
    return ref;
  }
  delete(ref: PDFRef): boolean {
    return this.indirectObjects.delete(ref);
  }
  /** 参照なら引き、そうでなければそのもの。型を渡せば、合わないときは誤り (null・無いものは undefined) */
  lookupMaybe<A extends PDFObject>(ref: LookupKey, a: ObjectType<A>): A | undefined;
  lookupMaybe<A extends PDFObject, B extends PDFObject>(ref: LookupKey, a: ObjectType<A>, b: ObjectType<B>): A | B | undefined;
  lookupMaybe<A extends PDFObject, B extends PDFObject, C extends PDFObject>(ref: LookupKey, a: ObjectType<A>, b: ObjectType<B>, c: ObjectType<C>): A | B | C | undefined;
  lookupMaybe(ref: LookupKey, ...types: unknown[]): unknown {
    types = types.filter((t) => t !== undefined);
    const keepNull = types.includes(PDFNull);
    const result = ref instanceof PDFRef ? this.indirectObjects.get(ref) : ref;
    if (!result || (result === PDFNull && !keepNull)) return undefined;
    if (matchType(result, types)) return result;
    throw unexpectedType(typeNames(types), result);
  }
  /** 参照なら引き、そうでなければそのもの。型を渡せば、合わないときは誤り */
  lookup(ref: LookupKey): PDFObject | undefined;
  lookup<A extends PDFObject>(ref: LookupKey, a: ObjectType<A>): A;
  lookup<A extends PDFObject, B extends PDFObject>(ref: LookupKey, a: ObjectType<A>, b: ObjectType<B>): A | B;
  lookup<A extends PDFObject, B extends PDFObject, C extends PDFObject>(ref: LookupKey, a: ObjectType<A>, b: ObjectType<B>, c: ObjectType<C>): A | B | C;
  lookup(ref: LookupKey, ...types: unknown[]): unknown {
    types = types.filter((t) => t !== undefined);
    const result = ref instanceof PDFRef ? this.indirectObjects.get(ref) : ref;
    if (types.length === 0) return result;
    if (matchType(result, types)) return result;
    throw unexpectedType(typeNames(types), result);
  }
  /** オブジェクトの番号 (表に無ければ undefined) */
  getObjectRef(object: PDFObject): PDFRef | undefined {
    for (const [ref, o] of this.indirectObjects) if (o === object) return ref;
    return undefined;
  }
  /** 間接オブジェクトを番号の小さい順に */
  enumerateIndirectObjects(): [PDFRef, PDFObject][] {
    return Array.from(this.indirectObjects.entries()).sort(([a], [b]) => a.objectNumber - b.objectNumber);
  }
  /** 間接オブジェクトの数 */
  objectCount(): number {
    return this.indirectObjects.size;
  }
  obj(literal: null | undefined): PDFNull;
  obj(literal: string): PDFName;
  obj(literal: number): PDFNumber;
  obj(literal: boolean): PDFBool;
  obj(literal: LiteralArray): PDFArray;
  obj<T extends PDFObject>(literal: T): T;
  obj(literal: LiteralObject): PDFDict;
  obj(literal: Literal): PDFObject;
  obj(literal: Literal): PDFObject {
    if (literal instanceof PDFObject) return literal;
    if (literal === null || literal === undefined) return PDFNull;
    if (typeof literal === 'string') return PDFName.of(literal);
    if (typeof literal === 'number') return PDFNumber.of(literal);
    if (typeof literal === 'boolean') return literal ? PDFBool.True : PDFBool.False;
    if (Array.isArray(literal)) {
      const a = PDFArray.withContext(this);
      for (const v of literal) a.push(this.obj(v));
      return a;
    }
    const d = PDFDict.withContext(this);
    for (const key of Object.keys(literal)) {
      const v = literal[key];
      if (v !== undefined) d.set(PDFName.of(key), this.obj(v));
    }
    return d;
  }
  /** 中身をそのまま持つストリーム (文字は 1 字 1 バイト) */
  stream(contents: string | Uint8Array, dict: LiteralObject = {}): PDFRawStream {
    return PDFRawStream.of(this.obj(dict), bytesOf(contents));
  }
  /** いま圧縮したストリーム (FlateDecode) */
  flateStream(contents: string | Uint8Array, dict: LiteralObject = {}): PDFRawStream {
    return this.stream(this.deflate(bytesOf(contents)), { ...dict, Filter: 'FlateDecode' });
  }
  /** 命令の並びのストリーム */
  contentStream(operators: PDFOperator[], dict: LiteralObject = {}): PDFContentStream {
    return PDFContentStream.of(this.obj(dict), operators);
  }
  /** Form XObject (§8.10。BBox・Matrix の既定は pdf-lib の formXObject と同じ) */
  formXObject(operators: PDFOperator[], dict: LiteralObject = {}): PDFContentStream {
    return this.contentStream(operators, { BBox: this.obj([0, 0, 0, 0]), Matrix: this.obj([1, 0, 0, 1, 0, 0]), ...dict, Type: 'XObject', Subtype: 'Form' });
  }
  /** 「prefix-数」の名前 (文脈の乱数。pdf-lib の addRandomSuffix と同じ数の並び) */
  addRandomSuffix(prefix: string, suffixLength = 4): string {
    const x = Math.sin(this.seed++) * 10000;
    return `${prefix}-${Math.floor((x - Math.floor(x)) * 10 ** suffixLength)}`;
  }
}

/** 文字 (1 字 1 バイト) かバイト列を、バイト列にする */
export function bytesOf(value: string | Uint8Array): Uint8Array {
  if (value instanceof Uint8Array) return value;
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i);
  return out;
}
