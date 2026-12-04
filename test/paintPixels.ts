/**
 * 描画の結果を画素で確かめる試験の助け: HTML を組み、ページを PNG に描いて (renderPageToPng)、pt の位置の画素の色を返す。
 * 束 H (色と描画: 背景の SVG の data: URL・background-clip: text・border-image・3D の変換など) の試験が使う
 */
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { DEFAULT_FONTS, typeset, type FontSpec, type TypesetOptions } from '../src/index';
import { ensureFonts, fontDir } from './helpers';

export const loadFont = async (spec: FontSpec) => {
  const f = path.join(fontDir, path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
  if (!fs.existsSync(f)) return undefined;
  const b = fs.readFileSync(f);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
export const prepareFonts = () => ensureFonts(DEFAULT_FONTS.base);

export interface Picture {
  png: PNG;
  /** 72dpi の pt の位置 (ページの左上から) の画素の色 [r, g, b] */
  at(xPt: number, yPt: number): number[];
}

/** HTML を組み、page ページ目を dpi で PNG に描く。警告・診断も返す */
export async function paintHtml(html: string, opts: TypesetOptions & { dpi?: number; page?: number } = {}) {
  const { dpi = 72, page = 0, ...rest } = opts;
  const r = await typeset(html, { kind: 'html', loadFont, ...rest });
  const png = PNG.sync.read(Buffer.from(await r.renderPageToPng(page, { dpi })));
  const k = dpi / 72;
  const pic: Picture = {
    png,
    at: (x, y) => {
      const i = (Math.floor(y * k) * png.width + Math.floor(x * k)) * 4;
      return Array.from(png.data.subarray(i, i + 3));
    },
  };
  return { r, pic };
}

/** 色が近いか (各成分の差が tol 以内) */
export const near = (a: readonly number[], b: readonly number[], tol = 8) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

/** PDF の中の流れ (圧縮を解いたもの) の文字列 */
export async function pdfStreams(bytes: Uint8Array): Promise<string[]> {
  const { PDFDocument } = await import('pdf-lib');
  const { inflateSync } = await import('node:zlib');
  const pdf = await PDFDocument.load(bytes);
  const out: string[] = [];
  for (const [, o] of pdf.context.enumerateIndirectObjects()) {
    const raw = (o as unknown as { contents?: Uint8Array }).contents;
    if (!raw) continue;
    try {
      out.push(inflateSync(Buffer.from(raw)).toString('latin1'));
    } catch {
      out.push(Buffer.from(raw).toString('latin1'));
    }
  }
  return out;
}
