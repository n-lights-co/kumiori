/**
 * pdfImport — 読んだ PDF (pdf-lib の読み手が作ったオブジェクト) を、書き出す文書 (自前の型。pdfObjects.ts) へ写す。
 *
 * PDF を貼る画像 (pdfImageEmbed.ts) で、貼る PDF のページの資源と透明のグループを、組んだ PDF へ写すときに使う。
 * PDF を読む所 (pdfStreamGuard.ts・pdfImage.ts) は pdf-lib の読み手と型のままなので、その境で、ここが型を写し替える。
 * 写す順と番号の取り方は pdf-lib 1.17.1 の PDFObjectCopier と同じ (前と同じ PDF のバイト列になる):
 *  - 辞書・配列・ストリームは、写したものを先に覚えてから、項目を前から順に写す (同じものは 1 度だけ写す。輪になっていても止まる)
 *  - 参照は、初めて見たときに書き出す文書の番号を取り (nextRef)、指す先を写してから、その番号に入れる
 *  - ページの辞書 (Type が Page) は、受け継ぐ項目 (Resources・MediaBox・CropBox・Rotate) を親から足し、Parent を消してから写す
 * 写す前に、ストリームと辞書を替える口 (stream・dict) がある (MCID を外した流れ・CIDSet を外した記述子。pdfStreamGuard.ts の copierWith)
 */
import * as lib from 'pdf-lib';
import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFInvalidObject, PDFName, PDFNull, PDFNumber, PDFRawStream, PDFString, type PDFContext, type PDFObject, type PDFRef } from './pdfObjects';

/** 写す前に替える口 */
export interface ImportHooks {
  /** ストリームを写す前に (替えたものを返す) */
  stream?: (s: lib.PDFStream) => lib.PDFStream;
  /** 辞書を写す前に (替えたものを返す) */
  dict?: (d: lib.PDFDict) => lib.PDFDict;
  /** 写さずに null にする辞書・ストリームか (替える前のもので聞く) */
  drop?: (o: lib.PDFDict | lib.PDFStream) => boolean;
}

const INHERITABLE = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];

/** 読んだ文書 1 つから、書き出す文書 1 つへの写し手 (写したものを覚えるので、同じ組の写しに使い回す) */
export class PdfObjectImporter {
  private readonly traversed = new Map<lib.PDFObject, PDFObject>();
  constructor(
    private readonly src: lib.PDFContext,
    private readonly dest: PDFContext,
    private readonly hooks: ImportHooks = {},
  ) {}

  /** 写す (書き出す文書の型にする) */
  copy(o: lib.PDFObject): PDFObject {
    if (o instanceof lib.PDFPageLeaf) return this.copyPage(o);
    if (o instanceof lib.PDFDict) return this.copyDict(o);
    if (o instanceof lib.PDFArray) return this.copyArray(o);
    if (o instanceof lib.PDFStream) return this.copyStream(o);
    if (o instanceof lib.PDFRef) return this.copyRef(o);
    return primitive(o);
  }

  private copyPage(page: lib.PDFPageLeaf): PDFObject {
    const clone = page.clone();
    for (const k of INHERITABLE) {
      const key = lib.PDFName.of(k);
      const v = clone.getInheritableAttribute(key);
      if (!clone.get(key) && v) clone.set(key, v);
    }
    clone.delete(lib.PDFName.of('Parent'));
    return this.copyDict(clone);
  }

  private copyDict(d0: lib.PDFDict): PDFDict | typeof PDFNull {
    if (this.hooks.drop?.(d0)) return PDFNull;
    const d = this.hooks.dict ? this.hooks.dict(d0) : d0;
    const seen = this.traversed.get(d);
    if (seen) return seen as PDFDict;
    const out = PDFDict.withContext(this.dest);
    this.traversed.set(d, out);
    // pdf-lib の写し手は、写す前の値で辞書の写しを作ってから、項目を前から書き換える (鍵の並びは元のまま)
    for (const [k, v] of d.entries()) out.set(nameOf(k), this.copy(v));
    return out;
  }

  private copyArray(a: lib.PDFArray): PDFArray {
    const seen = this.traversed.get(a);
    if (seen) return seen as PDFArray;
    const out = PDFArray.withContext(this.dest);
    this.traversed.set(a, out);
    const n = a.size();
    // 写す前に、元の要素の数の場所を取っておく (要素の中から同じ配列に戻ってきたときも、写しの長さは同じ)
    for (let i = 0; i < n; i++) out.push(PDFNull);
    for (let i = 0; i < n; i++) out.set(i, this.copy(a.get(i)));
    return out;
  }

  private copyStream(s0: lib.PDFStream): PDFObject {
    if (this.hooks.drop?.(s0)) return PDFNull;
    const s = this.hooks.stream ? this.hooks.stream(s0) : s0;
    const seen = this.traversed.get(s);
    if (seen) return seen;
    if (!(s instanceof lib.PDFRawStream)) throw new Error(`Kumiori: cannot copy a ${s.constructor.name} from a placed PDF`);
    const dict = PDFDict.withContext(this.dest);
    const out = PDFRawStream.of(dict, s.contents.slice());
    this.traversed.set(s, out);
    for (const [k, v] of s.dict.entries()) dict.set(nameOf(k), this.copy(v));
    return out;
  }

  private copyRef(ref: lib.PDFRef): PDFRef {
    const seen = this.traversed.get(ref);
    if (seen) return seen as PDFRef;
    const mine = this.dest.nextRef();
    this.traversed.set(ref, mine);
    const v = this.src.lookup(ref);
    if (v) this.dest.assign(mine, this.copy(v));
    return mine;
  }
}

/** 名前 (pdf-lib の名前の書く形 (/ と #XX) から引く。同じ名前は同じ書く形になる) */
const nameOf = (n: lib.PDFName) => PDFName.of(n.asString().slice(1));

/** 中を持たないオブジェクト (名前・数・文字列・真偽・null・読めなかったもの) を写す */
function primitive(o: lib.PDFObject): PDFObject {
  if (o instanceof lib.PDFName) return nameOf(o);
  if (o instanceof lib.PDFNumber) return PDFNumber.of(o.asNumber());
  if (o instanceof lib.PDFHexString) return PDFHexString.of(o.asString());
  if (o instanceof lib.PDFString) return PDFString.of(o.asString());
  if (o instanceof lib.PDFBool) return o.asBoolean() ? PDFBool.True : PDFBool.False;
  if (o === lib.PDFNull) return PDFNull;
  if (o instanceof lib.PDFInvalidObject) return PDFInvalidObject.of((o as unknown as { data: Uint8Array }).data.slice());
  throw new Error(`Kumiori: cannot copy a ${o?.constructor?.name ?? typeof o} from a placed PDF`);
}
