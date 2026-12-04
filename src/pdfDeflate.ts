/**
 * pdfDeflate — PDF のストリームの圧縮 (FlateDecode。ISO 32000-2 §7.4.4) の既定の関数。
 *
 * pako (直下の依存の pako 3。zlib の形式 (RFC 1950) の deflate。既定の圧縮の度合い) で圧縮する。
 * 同じ度合いの Node の zlib と同じバイト列になる (前は pdf-lib 1.17.1 が持ち込む pako 1 で圧縮していて、同じ中身でもバイト列が違った)。
 * 書き出しのオプションの deflate (Node のコマンドは zlib) を渡したときは、それがページの中身などの圧縮するストリームに当たる (pdfWriter.ts)
 */
import { deflate } from 'pako';

/** 既定の圧縮 */
export function pdfDeflate(data: Uint8Array): Uint8Array {
  return deflate(data);
}
