/**
 * pdfFileParts — PDF のファイルの構造の部品 (ISO 32000-2 §7.5): 見出し・相互参照の表・相互参照のストリーム・オブジェクトのストリーム・trailer。
 * pdf-lib 1.17.1 (MIT。THIRD_PARTY_NOTICES.md の 1 節) の PDFHeader・PDFCrossRefSection・PDFCrossRefStream・PDFObjectStream・
 * PDFTrailer・PDFTrailerDict と同じバイト列を書く (前は pdf-lib の部品を使っていた)。書き手は pdfWriter.ts
 */
import { PDFDict, PDFFlateStream, PDFName, PDFNumber, PDFRef, type PDFContext, type PDFObject } from './pdfObjects';

function put(s: string, buf: Uint8Array, at: number): number {
  for (let i = 0; i < s.length; i++) buf[at + i] = s.charCodeAt(i);
  return s.length;
}

/** 見出し (§7.5.2。版の行と、2 進のファイルの印の行 (0x81 の 4 バイト)) */
export class PDFHeader {
  static forVersion(major: number, minor: number): PDFHeader {
    return new PDFHeader(String(major), String(minor));
  }
  private constructor(
    private readonly major: string,
    private readonly minor: string,
  ) {}
  sizeInBytes(): number {
    return 12 + this.major.length + this.minor.length;
  }
  copyBytesInto(buf: Uint8Array, at: number): number {
    const start = at;
    at += put(`%PDF-${this.major}.${this.minor}\n%`, buf, at);
    for (let i = 0; i < 4; i++) buf[at++] = 129;
    return at - start;
  }
}

/** ファイルの終わり (§7.5.5: startxref・相互参照の位置・%%EOF) */
export class PDFTrailer {
  static forLastCrossRefSectionOffset(offset: number): PDFTrailer {
    return new PDFTrailer(String(offset));
  }
  private constructor(private readonly offset: string) {}
  sizeInBytes(): number {
    return 16 + this.offset.length;
  }
  copyBytesInto(buf: Uint8Array, at: number): number {
    return put(`startxref\n${this.offset}\n%%EOF`, buf, at);
  }
}

/** trailer の辞書 (§7.5.5) */
export class PDFTrailerDict {
  static of(dict: PDFDict): PDFTrailerDict {
    return new PDFTrailerDict(dict);
  }
  private constructor(readonly dict: PDFDict) {}
  sizeInBytes(): number {
    return 8 + this.dict.sizeInBytes();
  }
  copyBytesInto(buf: Uint8Array, at: number): number {
    const start = at;
    at += put('trailer\n', buf, at);
    at += this.dict.copyBytesInto(buf, at);
    return at - start;
  }
}

interface XrefEntry {
  ref: PDFRef;
  offset: number;
  deleted: boolean;
}

/** 相互参照の表 (§7.5.4)。番号の続く所ごとの小節に分ける */
export class PDFCrossRefSection {
  static create(): PDFCrossRefSection {
    return new PDFCrossRefSection({ ref: PDFRef.of(0, 65535), offset: 0, deleted: true });
  }
  private readonly subsections: XrefEntry[][];
  private constructor(first: XrefEntry) {
    this.subsections = [[first]];
  }
  addEntry(ref: PDFRef, offset: number): void {
    const chunk = this.subsections[this.subsections.length - 1];
    const prev = chunk[chunk.length - 1];
    const e = { ref, offset, deleted: false };
    if (ref.objectNumber - prev.ref.objectNumber > 1) this.subsections.push([e]);
    else chunk.push(e);
  }
  sizeInBytes(): number {
    let size = 5;
    for (const s of this.subsections) size += 2 + String(s[0].ref.objectNumber).length + String(s.length).length + 20 * s.length;
    return size;
  }
  copyBytesInto(buf: Uint8Array, at: number): number {
    let text = 'xref\n';
    for (const s of this.subsections) {
      text += `${s[0].ref.objectNumber} ${s.length}\n`;
      for (const e of s) text += `${String(e.offset).padStart(10, '0')} ${String(e.ref.generationNumber).padStart(5, '0')} ${e.deleted ? 'f' : 'n'} \n`;
    }
    return put(text, buf, at);
  }
}

/** オブジェクトのストリーム (§7.5.7)。中身は「番号 位置 …」の頭と、オブジェクトごとに「中身\n」 */
export class PDFObjectStream extends PDFFlateStream {
  static withContextAndObjects(context: PDFContext, objects: Array<[PDFRef, PDFObject]>, encode = true): PDFObjectStream {
    return new PDFObjectStream(context, objects, encode);
  }
  private readonly offsetsString: string;
  private constructor(
    context: PDFContext,
    private readonly objects: Array<[PDFRef, PDFObject]>,
    encode: boolean,
  ) {
    super(context.obj({}), encode);
    let offset = 0;
    let head = '';
    for (const [ref, obj] of objects) {
      head += `${ref.objectNumber} ${offset} `;
      offset += obj.sizeInBytes() + 1;
    }
    this.offsetsString = head;
    this.dict.set(PDFName.of('Type'), PDFName.of('ObjStm'));
    this.dict.set(PDFName.of('N'), PDFNumber.of(objects.length));
    this.dict.set(PDFName.of('First'), PDFNumber.of(head.length));
  }
  getObjectsCount(): number {
    return this.objects.length;
  }
  clone(context?: PDFContext): PDFObjectStream {
    return PDFObjectStream.withContextAndObjects(context || this.dict.context, this.objects.slice(), this.encode);
  }
  getUnencodedContents(): Uint8Array {
    let size = this.offsetsString.length;
    for (const [, o] of this.objects) size += o.sizeInBytes() + 1;
    const buf = new Uint8Array(size);
    let at = put(this.offsetsString, buf, 0);
    for (const [, o] of this.objects) {
      at += o.copyBytesInto(buf, at);
      buf[at++] = 0x0a;
    }
    return buf;
  }
}

type XrefStreamEntry = { type: 0; ref: PDFRef; next: number } | { type: 1; ref: PDFRef; offset: number } | { type: 2; ref: PDFRef; stream: PDFRef; index: number };

const bytesOfNumber = (n: number) => Math.ceil(n.toString(2).length / 8);

/** 相互参照のストリーム (§7.5.8)。W は、欄ごとのいちばん大きい数のバイト数。Index は、番号の続く所ごとの [初めの番号, 数] */
export class PDFCrossRefStream extends PDFFlateStream {
  static create(dict: PDFDict, encode = true): PDFCrossRefStream {
    const s = new PDFCrossRefStream(dict, encode);
    s.entries.push({ type: 0, ref: PDFRef.of(0, 65535), next: 0 });
    return s;
  }
  private readonly entries: XrefStreamEntry[] = [];
  private constructor(dict: PDFDict, encode: boolean) {
    super(dict, encode);
    dict.set(PDFName.of('Type'), PDFName.of('XRef'));
  }
  addUncompressedEntry(ref: PDFRef, offset: number): void {
    this.entries.push({ type: 1, ref, offset });
    this.changed();
  }
  addCompressedEntry(ref: PDFRef, stream: PDFRef, index: number): void {
    this.entries.push({ type: 2, ref, stream, index });
    this.changed();
  }
  private changed(): void {
    this.resetContents();
  }
  clone(): PDFCrossRefStream {
    throw new Error('Kumiori: PDFCrossRefStream.clone');
  }
  private tuples(): Array<[number, number, number]> {
    return this.entries.map((e) => (e.type === 0 ? [0, e.next, e.ref.generationNumber] : e.type === 1 ? [1, e.offset, e.ref.generationNumber] : [2, e.stream.objectNumber, e.index]));
  }
  private widths(): [number, number, number] {
    const w: [number, number, number] = [0, 0, 0];
    for (const t of this.tuples()) for (let i = 0; i < 3; i++) w[i] = Math.max(w[i], bytesOfNumber(t[i]));
    return w;
  }
  private index(): number[] {
    const out: number[] = [];
    let len = 0;
    this.entries.forEach((e, i) => {
      if (i === 0) out.push(e.ref.objectNumber);
      else if (e.ref.objectNumber - this.entries[i - 1].ref.objectNumber > 1) {
        out.push(len, e.ref.objectNumber);
        len = 0;
      }
      len += 1;
    });
    out.push(len);
    return out;
  }
  getUnencodedContents(): Uint8Array {
    const w = this.widths();
    const tuples = this.tuples();
    const buf = new Uint8Array((w[0] + w[1] + w[2]) * this.entries.length);
    let at = 0;
    for (const t of tuples)
      for (let i = 0; i < 3; i++)
        // 大きい桁から (各欄は w[i] バイト。pdf-lib の bytesFor と同じく、数の 2 進の長さのバイトに収めた値)
        for (let k = w[i] - 1; k >= 0; k--) buf[at++] = k < bytesOfNumber(t[i]) ? (t[i] >> (k * 8)) & 0xff : 0;
    return buf;
  }
  updateDict(): void {
    super.updateDict();
    this.dict.set(PDFName.of('W'), this.dict.context.obj(this.widths()));
    this.dict.set(PDFName.of('Index'), this.dict.context.obj(this.index()));
  }
}
