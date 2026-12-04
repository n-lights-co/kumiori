/**
 * 試験だけで使う: 自前の型で作った文書 (src/pdfDocument.ts・src/pdfObjects.ts) を、pdf-lib 1.17.1 のオブジェクトに写し、
 * pdf-lib の書き手 (PDFStreamWriter・PDFWriter) で書く。自前の書き手 (src/pdfWriter.ts) と自前のオブジェクトの書き方が、
 * 前に使っていた pdf-lib の書き方と同じバイト列になることを比べるための、もう 1 つの書き方 (前の pdf-lib の save と同じ前の手順を踏む)。
 * ページの中身などの命令の並びのストリームは、pdf-lib の命令 (PDFOperator) と pdf-lib のストリーム (PDFContentStream) に写す。
 * 圧縮は、自前の既定の圧縮 (pdfDeflate.ts の pako 3) にそろえる: このファイルを読み込むと、pdf-lib の圧縮するストリーム
 * (PDFFlateStream。命令の並び・オブジェクトの流れ・相互参照の流れ) が、pdf-lib の中の pako 1 の代わりに pdfDeflate で圧縮する
 * (useOwnDeflateInPdfLib。圧縮の関数のほかは、pdf-lib の書き方と比べる)
 */
import * as lib from 'pdf-lib';
import * as own from '../src/pdfObjects';
import type { PDFDocument } from '../src/pdfDocument';
import type { PdfWriteOptions } from '../src/pdfWriter';
import { flushPdf } from '../src/pdfFont';
import { PdfForm } from '../src/pdfForm';
import { pdfDeflate } from '../src/pdfDeflate';

/** pdf-lib の圧縮するストリームの圧縮を、自前の既定の圧縮 (pdfDeflate) に替える (何度呼んでもよい) */
export function useOwnDeflateInPdfLib(): void {
  type Own = { encode: boolean; getUnencodedContents(): Uint8Array; contentsCache: { populate: () => Uint8Array; own?: true } };
  const proto = lib.PDFFlateStream.prototype as unknown as { getContents(this: Own): Uint8Array; getContentsSize(this: Own): number; own?: true };
  if (proto.own) return;
  proto.own = true;
  const { getContents, getContentsSize } = proto;
  // 中身の cache (pdf-lib の Cache) の作り方だけを替える (作り直し (invalidate) は pdf-lib のまま)
  const own = (s: Own) => {
    if (!s.contentsCache.own) {
      s.contentsCache.populate = () => (s.encode ? pdfDeflate(s.getUnencodedContents()) : s.getUnencodedContents());
      s.contentsCache.own = true;
    }
    return s;
  };
  proto.getContents = function () {
    return getContents.call(own(this));
  };
  proto.getContentsSize = function () {
    return getContentsSize.call(own(this));
  };
  // 文脈の flateStream (フォントの埋め込みなどが使う。pdf-lib は pako 1 で圧縮した中身の PDFRawStream にする)
  // 文字列は、pdf-lib の typedArrayFor と同じく、文字の番号の下の 8 ビットを並べる
  const bytes = (t: string) => Uint8Array.from(t, (c) => c.charCodeAt(0));
  lib.PDFContext.prototype.flateStream = function (this: lib.PDFContext, contents: string | Uint8Array, dict: Record<string, unknown> = {}) {
    return this.stream(pdfDeflate(typeof contents === 'string' ? bytes(contents) : contents), { ...dict, Filter: 'FlateDecode' } as never);
  } as never;
}
useOwnDeflateInPdfLib();

/** 自前のオブジェクトを、pdf-lib のオブジェクトに写す */
function toLib(o: own.PDFObject, ctx: lib.PDFContext): lib.PDFObject {
  if (o instanceof own.PDFName) return lib.PDFName.of(o.asString().slice(1));
  if (o instanceof own.PDFNumber) return lib.PDFNumber.of(o.asNumber());
  if (o instanceof own.PDFHexString) return lib.PDFHexString.of(o.asString());
  if (o instanceof own.PDFString) return lib.PDFString.of(o.asString());
  if (o instanceof own.PDFBool) return o.asBoolean() ? lib.PDFBool.True : lib.PDFBool.False;
  if (o === own.PDFNull) return lib.PDFNull;
  if (o instanceof own.PDFRef) return lib.PDFRef.of(o.objectNumber, o.generationNumber);
  if (o instanceof own.PDFInvalidObject) return lib.PDFInvalidObject.of((o as unknown as { data: Uint8Array }).data);
  if (o instanceof own.PDFArray) {
    const a = lib.PDFArray.withContext(ctx);
    for (const v of o.asArray()) a.push(toLib(v, ctx));
    return a;
  }
  if (o instanceof own.PDFDict) {
    const d = lib.PDFDict.withContext(ctx);
    for (const [k, v] of o.entries()) d.set(lib.PDFName.of(k.asString().slice(1)), toLib(v, ctx));
    return d;
  }
  if (o instanceof own.PDFContentStream) {
    const dict = toLib(o.dict, ctx) as lib.PDFDict;
    const ops = o.operators.map((op) => {
      const { name, args } = op as unknown as { name: string; args: own.PDFOperatorArg[] };
      return lib.PDFOperator.of(name as lib.PDFOperatorNames, args.map((a) => (typeof a === 'string' ? a : toLib(a, ctx))) as never);
    });
    // pdf-lib の PDFContentStream は、作るときに Filter を入れる (自前のものも作るときに入れたので、辞書の同じ所にある)
    return lib.PDFContentStream.of(dict, ops, o.encode);
  }
  if (o instanceof own.PDFRawStream) return lib.PDFRawStream.of(toLib(o.dict, ctx) as lib.PDFDict, o.contents);
  if (o instanceof own.PDFFlateStream) {
    // ほかの圧縮するストリーム: 自前で圧縮した中身のまま写す
    return lib.PDFRawStream.of(toLib(o.dict, ctx) as lib.PDFDict, o.getContents());
  }
  throw new Error(`toLib: ${o?.constructor?.name}`);
}

/**
 * 自前の書き手の前の手順 (フォントの埋め込み・ページを足す・フォームの欄の見た目) を踏んだ後、文書を pdf-lib の文脈に写して、pdf-lib の書き手で書く
 * (前の pdf-lib の save と、版の書き換え・圧縮の関数の差し替え (useDeflate) と同じ)。暗号化は扱わない
 */
export async function libSave(pdf: PDFDocument, o: PdfWriteOptions = {}): Promise<Uint8Array> {
  if (o.encryption) throw new Error('libSave: encryption is not supported');
  if (o.deflate) await flushPdf(pdf);
  if ((o.addDefaultPage ?? true) && pdf.getPageCount() === 0) pdf.addPage();
  PdfForm.get(pdf)?.updateFieldAppearances();
  await flushPdf(pdf);
  const src = pdf.context;
  const ctx = lib.PDFContext.create();
  for (const [ref, obj] of src.enumerateIndirectObjects()) {
    let x = toLib(obj, ctx);
    // 圧縮の関数を渡したとき: 前の useDeflate と同じく、圧縮する流れを、その関数で圧縮する
    if (o.deflate && x instanceof lib.PDFContentStream && (obj as own.PDFContentStream).encode) x = lib.PDFRawStream.of(x.dict, o.deflate(x.getUnencodedContents()));
    ctx.assign(lib.PDFRef.of(ref.objectNumber, ref.generationNumber), x);
  }
  ctx.largestObjectNumber = src.largestObjectNumber;
  const t = src.trailerInfo;
  ctx.trailerInfo = {
    ...(t.Root ? { Root: toLib(t.Root, ctx) } : {}),
    ...(t.Encrypt ? { Encrypt: toLib(t.Encrypt, ctx) } : {}),
    ...(t.Info ? { Info: toLib(t.Info, ctx) } : {}),
    ...(t.ID ? { ID: toLib(t.ID, ctx) } : {}),
  };
  const Writer = (o.objectStreams ?? true) ? lib.PDFStreamWriter : lib.PDFWriter;
  const bytes = await Writer.forContext(ctx, 50).serializeToBuffer();
  if (o.version && o.version !== '1.7') bytes.set(new TextEncoder().encode(`%PDF-${o.version}`), 0);
  return bytes;
}
