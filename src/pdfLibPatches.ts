/**
 * pdfLibPatches — pdf-lib と @pdf-lib/fontkit の内部に手を入れる所を 1 か所に集めたもの。
 *
 * pdf-lib の版が上がると壊れうる差し替えは、すべてこのファイルにある:
 *  (1・2・4. フォントの埋め込みの差し替え (fontkit の TrueType の部分フォントの字形のそろえ・CFF の OpenType の CIDFontType0C の埋め込み・
 *      encodeText の結果を覚えること) は、フォントの埋め込みを自前にしたので、pdfFont.ts に移した (pdf-lib の embedFont・
 *      CustomFontEmbedder・CustomFontSubsetEmbedder を使わずに、Type 0 のフォントを直に書く。fontkit の部分フォントの字形のそろえは、
 *      fontkit の差し替えとして pdfFont.ts の patchFontkitSubset に残る))
 *  (3. PngEmbedder.prototype の上に作っていた画像の埋め込み部品は、画像の埋め込みを自前にしたので、imageEmbed.ts に移した (pdf-lib の
 *      embedJpg・embedPng・PngEmbedder・PDFImage を使わずに、画像の XObject を直に作る))
 *  (5. 圧縮の関数の差し替え (PDFFlateStream の contentsCache) は、書き出しを自前にしたので、書き手 (pdfWriter.ts の deflate) に移した)
 *  6. PDFPage の内容の流れ (getContentStream) の命令の並び (operators) をじかに読み書きする (pageOperators。描いた命令を Form XObject に移す)
 *  7. 描き終えたページの内容の流れ (PDFPage の contentStream・contentStreamRef) を、圧縮したバイト列の流れに置き換える (sealPageContents)
 *  8. PDFNumber.of: 絶対値が PDF の実数の最も小さい正規の値 (約 1.175e-38) より小さい数を 0 に、有限でない数・最も大きい値 (約 3.403e38) を超える数を抑える (patchSmallNumbers)
 * (fontkit の異体字の並びの字形の引き方 (CmapProcessor.getVariationSelector) の差し替えは、PDF を作らないときの組版・描画にも
 *  要るので、書体を読む fontManager.ts の patchFontkitVariationSelector にある。同じ理由で、CFF の字形の輪郭の読み
 *  (CFFGlyph の _getPath の hflex・hflex1 と、CFFFont の fdForGlyph の FDSelect の範囲) の差し替えは fontkitCffFlex.ts にある)
 *
 * 前提 (差し替えるメソッドの存在) は、このモジュールを読み込んだときに assertPdfLibInternals で確かめる。
 * 「差し替え済み」の印はモジュールの変数でなく、差し替えた原型 (prototype) 自体に付ける (テストで同じ pdf-lib を複数回読み込んでも二重に包まない)
 */
import { PDFContentStream, PDFContext, PDFDict, PDFDocument, PDFNumber, PDFPage, PDFRawStream, PDFRef } from 'pdf-lib';
import type { PDFOperator } from 'pdf-lib';
import { msg } from './messages';
import { KumioriError } from './errors';

/** 差し替え済みの印 (原型に付ける) */
const PATCHED = Symbol.for('kumiori.pdfLibPatched');

/** pdf-lib の中の欄・メソッドが見つからないときの誤り (pdf-lib の版が変わったことをはっきり知らせる) */
const internalsChanged = (what: string) => new KumioriError('internal/patch-mismatch', msg(`pdf-lib の ${what} が見つかりません (pdf-lib のバージョンが変わり、pdfLibPatches.ts の差し替えが合いません)`, `pdf-lib ${what} not found (the pdf-lib version has changed and the patches in pdfLibPatches.ts no longer fit)`));

/** PDF の実数の最も大きい値 (ISO 32000-1 の附属書 C の表 C.1 の 32 ビットの浮動小数の値) */
export const PDF_REAL_MAX = 3.403e38;

/**
 * PDF の数 (PDFNumber.of) で、絶対値が PDF の実数の最も小さい正規の値 (約 1.175e-38。ISO 32000-1 の附属書 C の表 C.1 が示す、
 * 32 ビットの浮動小数の値) より小さい数を 0 にする。pdf-lib の numberToString は、指数の形の数を小数に書き直すとき、10 の 308 乗を
 * 超える桁 (1e-320 などの非正規化数) で Infinity を掛け、「0.000…finity」のような PDF の数でない字を書いていた (ISO 32000-2 §7.3.3 の実数は、
 * 指数を書かない小数)。それより大きい小さな数 (大きな viewBox の SVG を置く倍率 5e-8 など) は、0 にすると絵が消えるので、そのまま書く。
 * 有限でない数も PDF の数でない字 (「Infinity」「NaN」) になり、読み手が構文の誤りで止まる (viewBox 1e300 の SVG を scale(1e10) で置くなど) ので、
 * NaN は 0 に、無限大と、最も大きい値を超える数は、最も大きい値 (符号は残す) にする
 */
export function patchSmallNumbers() {
  const cls = PDFNumber as unknown as Record<symbol, unknown> & { of(n: number): PDFNumber };
  if (cls[PATCHED]) return;
  if (typeof cls.of !== 'function') throw internalsChanged('PDFNumber.of');
  const orig = cls.of.bind(PDFNumber);
  cls.of = (n: number) => orig(Number.isNaN(n) ? 0 : Math.abs(n) < 1.175494e-38 ? 0 : Math.max(-PDF_REAL_MAX, Math.min(PDF_REAL_MAX, n)));
  cls[PATCHED] = true;
}

/**
 * 差し替えるメソッドが pdf-lib にあることを確かめる (無ければ、版が変わったことをはっきり知らせる)
 */
function assertPdfLibInternals() {
  const need = (o: object, names: string[], what: string) => {
    for (const n of names) if (typeof (o as Record<string, unknown>)[n] !== 'function') throw internalsChanged(`${what}.${n}`);
  };
  need(PDFRawStream, ['of'], 'PDFRawStream');
  // 描き終えたページの内容の流れを置き換える所 (sealPageContents)。ページの欄 (contentStream・contentStreamRef) と、内容の流れの欄
  // (encode・dict) は、作ったものにしか無いので、sealPageContents の中で確かめる
  need(PDFPage.prototype, ['getContentStream'], 'PDFPage.prototype');
  need(PDFContentStream.prototype, ['getUnencodedContents', 'getContents'], 'PDFContentStream.prototype');
  need(PDFContext.prototype, ['assign', 'lookup'], 'PDFContext.prototype');
}
assertPdfLibInternals();

/**
 * ページの内容の流れの、命令の並び (page.pushOperators が足していく配列そのもの)。後ろを切り取れば、描いた命令を取り出せる
 * (PdfPainter.group が、不透明度のグループの中身を Form XObject に移すのに使う)
 */
export function pageOperators(page: PDFPage): PDFOperator[] {
  const p = page as unknown as { getContentStream?: () => { operators?: PDFOperator[] } };
  const ops = typeof p.getContentStream === 'function' ? p.getContentStream().operators : undefined;
  if (!Array.isArray(ops)) throw new KumioriError('internal/patch-mismatch', msg('pdf-lib の PDFPage.getContentStream().operators が見つかりません (pdf-lib のバージョンが変わり、pdfLibPatches.ts の差し替えが合いません)', 'pdf-lib PDFPage.getContentStream().operators not found (the pdf-lib version has changed and the patches in pdfLibPatches.ts no longer fit)'));
  return ops;
}

/**
 * 描き終えたページの内容の流れを、保存のときと同じに圧縮したバイト列の流れ (PDFRawStream) に、同じ番号のまま置き換える。
 * pdf-lib は、ページの命令 (PDFOperator) を保存まで持つので、数千ページの文書では、命令だけで数百 MB になっていた。
 * 圧縮は、保存のときと同じ: deflate を渡せば deflate (書き手 (pdfWriter.ts) が圧縮する流れに当てるもの)、無ければ pdf-lib の圧縮 (pako)。
 * 辞書は、内容の流れの辞書をそのまま使う (圧縮の印 Filter は作ったときに入っていて、長さ Length は保存のときに入る) ので、書き出す PDF は同じ。
 * 置き換えた後で、そのページに命令を足そうとしたら誤りにする (黙って捨てない)
 */
export function sealPageContents(pdf: PDFDocument, page: PDFPage, deflate?: (data: Uint8Array) => Uint8Array): void {
  const p = page as unknown as { contentStream?: unknown; contentStreamRef?: PDFRef; getContentStream(): unknown };
  const s = p.contentStream;
  const ref = p.contentStreamRef;
  // 何も描いていないページ (pdf-lib が内容の流れを作っていない) は、置き換えるものが無い。内容の流れがページにあるのに欄が無ければ、
  // pdf-lib の形が変わっている (黙って置き換えずにいると、命令を保存まで持ち続ける)
  if (s === undefined && ref === undefined && page.node.Contents() === undefined) return;
  if (!(s instanceof PDFContentStream) || !(ref instanceof PDFRef)) throw internalsChanged('PDFPage.contentStream・contentStreamRef');
  pdf.context.assign(ref, sealContentStream(s, deflate));
  p.contentStream = SEALED_CONTENTS;
  // pdf-lib がページの内容の流れを、この欄から引いていること (引いていなければ、置き換えた後の命令が黙って捨てられる)
  if (p.getContentStream() !== SEALED_CONTENTS) throw internalsChanged('PDFPage.getContentStream (contentStream)');
}
/**
 * 内容の流れ (Form XObject など) を、圧縮したバイト列の流れにする (sealPageContents と同じ圧縮。命令を保存まで持たない)
 */
export function sealContentStream(s: PDFContentStream, deflate?: (data: Uint8Array) => Uint8Array): PDFRawStream {
  const f = s as unknown as { encode: unknown; getUnencodedContents(): Uint8Array; dict: unknown };
  if (typeof f.encode !== 'boolean' || !(f.dict instanceof PDFDict)) throw internalsChanged('PDFContentStream.encode・dict');
  const contents = !f.encode ? f.getUnencodedContents() : deflate ? deflate(f.getUnencodedContents()) : s.getContents();
  return PDFRawStream.of(f.dict, contents);
}
const sealed = () => {
  throw new KumioriError('internal/page-sealed', msg('PDF: 描画し終えたページに命令を追加しようとしました (sealPageContents の後)', 'PDF: tried to add operators to a page that was already finished (after sealPageContents)'));
};
/** 置き換えた後のページの内容の流れの印 (命令を足す・読むと誤り) */
const SEALED_CONTENTS = {
  push: sealed,
  get operators(): never {
    return sealed();
  },
};
