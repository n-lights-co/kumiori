/**
 * PDF へのフォントの埋め込み (src/pdfFont.ts) が、pdf-lib の埋め込み (CustomFontEmbedder・CustomFontSubsetEmbedder) と同じ PDF を書くこと。
 * TrueType の部分フォントと、部分フォントにしないもの (W・ToUnicode にフォントの全部の字を書く) を、同じ字の並びで比べる。
 * CFF の OpenType は、前の差し替え (CIDFontType0C) の書き方なので、pdf-lib の元の埋め込みとは比べられない (形を確かめる。
 * 前と同じバイト列であることは、npm run compare:base の『CSSページ組版入門』の見本で確かめた)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import * as fontkit from 'fontkit';
import { inflateSync } from 'node:zlib';
import * as lib from 'pdf-lib';
import { useOwnDeflateInPdfLib } from './pdfLibOracle';

// pdf-lib の側も、自前の既定の圧縮 (pako 3) で圧縮する (比べるのは圧縮の関数のほか)
useOwnDeflateInPdfLib();
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFOperator, PDFOperatorNames as Ops, PDFRawStream } from '../src/pdfObjects';
import { PDFDocument, type PDFPage } from '../src/pdfDocument';
import { rgb, setFillingColor } from '../src/pdfOperators';
import { writePdf } from '../src/pdfWriter';
import { decomposeLigatures, embedPdfFonts, flushPdf, PdfFont } from '../src/pdfFont';
import { defaultFontBuffer } from './helpers';

let bytes: Uint8Array;
beforeAll(async () => {
  bytes = new Uint8Array(await defaultFontBuffer('NotoSansJP-Regular.ttf'));
}, 300_000);

const TEXTS = ['日本語の本文。', 'Kumiori ffi', '数 123', '本文'];

/**
 * pdf-lib に渡す fontkit (3.0)。pdf-lib の部分フォントの埋め込み (CustomFontSubsetEmbedder) は、fontkit 1.x の流れの書き出し
 * (subset.encodeStream) を呼ぶので、3.0 の encode の結果を 1 度に流す encodeStream を足す
 */
const fontkitForPdfLib = {
  create(b: Uint8Array) {
    const f = fontkit.create(b);
    const createSubset = f.createSubset.bind(f);
    return Object.assign(Object.create(f) as object, {
      createSubset() {
        const sub = createSubset();
        return Object.assign(sub, {
          encodeStream() {
            const handlers: Record<string, (v?: Uint8Array) => void> = {};
            const stream = {
              on(ev: string, fn: (v?: Uint8Array) => void) {
                handlers[ev] = fn;
                return stream;
              },
            };
            queueMicrotask(() => {
              handlers.data?.(sub.encode());
              handlers.end?.();
            });
            return stream;
          },
        });
      },
    });
  },
};

/** pdf-lib の埋め込みで書いた PDF (前の書き方) */
async function withPdfLib(subset: boolean, name?: string) {
  const pdf = await lib.PDFDocument.create({ updateMetadata: false });
  pdf.registerFontkit(fontkitForPdfLib as never);
  const f = await pdf.embedFont(bytes, { subset, ...(name ? { customName: name } : {}) });
  // 前の Kumiori の差し替え (memoEncode) と同じく、ToUnicode の互換用の合字の字を元の字の並びにする
  const fk = (f as unknown as { embedder: { font: { getGlyph(id: number, cps?: number[]): unknown } } }).embedder.font;
  const getGlyph = fk.getGlyph.bind(fk);
  fk.getGlyph = (id, cps) => getGlyph(id, cps && decomposeLigatures(cps));
  const page = pdf.addPage([200, 200]);
  for (const t of TEXTS) page.drawText(t, { font: f, size: 10 });
  return pdf.save({ useObjectStreams: false });
}

/** pdf-lib の page.drawText (フォントと大きさだけを渡したとき) と同じ命令と資源の名前を、ページに書く */
function drawText(page: PDFPage, text: string, f: PdfFont, size: number) {
  const key = page.node.newFontDictionary(f.name, f.ref);
  const lines = text.replace(/\t|\u0085|\u2028|\u2029/g, '    ').replace(/[\b\v]/g, '').split(/[\n\f\r\u000B]/);
  const n = (v: number) => PDFNumber.of(v);
  page.pushOperators(
    PDFOperator.of(Ops.PushGraphicsState),
    PDFOperator.of(Ops.BeginText),
    setFillingColor(rgb(0, 0, 0)),
    PDFOperator.of(Ops.SetFontAndSize, [key, n(size)]),
    PDFOperator.of(Ops.SetTextLineHeight, [n(24)]),
    PDFOperator.of(Ops.SetTextMatrix, [n(1), n(0), n(0), n(1), n(0), n(0)]),
    ...lines.flatMap((l) => [PDFOperator.of(Ops.ShowText, [f.encodeText(l) as PDFHexString]), PDFOperator.of(Ops.NextLine)]),
    PDFOperator.of(Ops.EndText),
    PDFOperator.of(Ops.PopGraphicsState),
  );
}

/** 自前の埋め込みで書いた PDF (pdf-lib の drawText と同じ命令をページに書く) */
async function withPdfFont(subset: boolean, name?: string) {
  const pdf = PDFDocument.create({ updateMetadata: false });
  const f = new PdfFont(pdf, bytes, { subset, ...(name ? { name } : {}) });
  const page = pdf.addPage([200, 200]);
  for (const t of TEXTS) drawText(page, t, f, 10);
  return writePdf(pdf, { objectStreams: false });
}

describe('自前のフォントの埋め込み (pdfFont.ts)', () => {
  it('TrueType の部分フォントは、pdf-lib の CustomFontSubsetEmbedder と同じバイト列', async () => {
    const [a, b] = [await withPdfLib(true, 'AAAAAA+NotoSansJP'), await withPdfFont(true, 'AAAAAA+NotoSansJP')];
    expect(Buffer.from(b).equals(Buffer.from(a))).toBe(true);
  }, 60_000);

  it('部分フォントにしないものは、pdf-lib の CustomFontEmbedder と同じバイト列 (名前は文脈の乱数で付ける)', async () => {
    const [a, b] = [await withPdfLib(false), await withPdfFont(false)];
    expect(Buffer.from(b).equals(Buffer.from(a))).toBe(true);
  }, 120_000);

  it('Type 0 の辞書・CIDFontType2・記述子・ToUnicode を書き、埋め込んだ後に足した字は次の flush で辞書を作り直す', async () => {
    const pdf = PDFDocument.create();
    const f = new PdfFont(pdf, bytes, { subset: true, name: 'BAAAAA+NotoSansJP' });
    const a = f.encodeText('あい');
    expect(f.encodeText('あい')).toBe(a);
    await flushPdf(pdf);
    const ctx = pdf.context;
    const type0 = ctx.lookup(f.ref, PDFDict);
    expect(String(type0.get(PDFName.of('Subtype')))).toBe('/Type0');
    expect(String(type0.get(PDFName.of('Encoding')))).toBe('/Identity-H');
    const cid = ctx.lookup(type0.lookup(PDFName.of('DescendantFonts'), PDFArray).get(0), PDFDict);
    expect(String(cid.get(PDFName.of('Subtype')))).toBe('/CIDFontType2');
    expect(String(cid.get(PDFName.of('W')))).toBe('[ 1 [ 1000 1000 ] ]');
    const cmap = new TextDecoder().decode(inflateSync((ctx.lookup(type0.get(PDFName.of('ToUnicode'))) as PDFRawStream).contents));
    expect(cmap).toContain('2 beginbfchar\n<0001> <3042>\n<0002> <3044>\nendbfchar');
    // 何も足さなければ作り直さない
    const n = ctx.largestObjectNumber;
    await embedPdfFonts(pdf);
    expect(ctx.largestObjectNumber).toBe(n);
    // 足せば、新しい番号で作り直す (前の flush で書いた物は、番号を残す。pdf-lib の modified と同じ)
    f.encodeText('う');
    await embedPdfFonts(pdf);
    expect(ctx.largestObjectNumber).toBe(n + 4);
    const cid2 = ctx.lookup(ctx.lookup(f.ref, PDFDict).lookup(PDFName.of('DescendantFonts'), PDFArray).get(0), PDFDict);
    expect(String(cid2.get(PDFName.of('W')))).toBe('[ 1 [ 1000 1000 1000 ] ]');
  }, 60_000);

  it('送りの表と字の並びの符号 (字形の番号から符号にするときも、ToUnicode に字を書く)', async () => {
    const pdf = PDFDocument.create();
    const f = new PdfFont(pdf, bytes, { subset: true, name: 'CAAAAA+NotoSansJP' });
    const id = f.fk.glyphForCodePoint(0x672c).id;
    const hex = f.encodeGlyphs([id], '本');
    expect(hex.asString()).toBe('0001');
    expect(f.glyphText(id)).toBe('本');
    expect(f.widthOfTextAtSize('本', 10)).toBeCloseTo(10, 6);
    expect(f.heightAtSize(10)).toBeGreaterThan(10);
  }, 60_000);

  it('ToUnicode の字は、その字形を最初に使ったときの空でない字 (同じ字形を別の字の並びで使っても、後の字で上書きしない)', async () => {
    const pdf = PDFDocument.create();
    const f = new PdfFont(pdf, bytes, { subset: true, name: 'DAAAAA+NotoSansJP' });
    const id = f.fk.glyphForCodePoint(0x672c).id;
    const id2 = f.fk.glyphForCodePoint(0x6587).id;
    // 字形の数と字の数が違うとき、2 つ目からの字形は空の字で使われる (合字・結合子音の後ろの字形など)
    f.encodeGlyphs([id, id2], '本');
    f.encodeGlyphs([id2], '文');
    f.encodeGlyphs([id], 'X');
    await flushPdf(pdf);
    const ctx = pdf.context;
    const cmap = new TextDecoder().decode(inflateSync((ctx.lookup(ctx.lookup(f.ref, PDFDict).get(PDFName.of('ToUnicode'))) as PDFRawStream).contents));
    expect(cmap).toContain('<0001> <672C>');
    expect(cmap).toContain('<0002> <6587>');
  }, 60_000);
});
