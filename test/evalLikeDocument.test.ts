/**
 * 通しの試験: 外の評価で組んだ文書に似せて作った文書 (samples/check/eval/mixed-ja.html。画像・SVG も自作) を、
 * フォントのコレクション (Noto Sans CJK・Noto Serif CJK の TTC。samples/check/eval/fonts.json の URL から取得する) で組み、
 * 0.9.1 で直した所がまとめて効いていることを確かめる。
 *  - 表のセルの中の max-width: 100% の大きな画像 (PNG・SVG) が、包含ブロック (セル) の幅に縮み、表が版面の外に出ない
 *  - SVG の中の image が指す SVG の画像を描画する (SVG 2 §12.3)
 *  - 全角空白 (U+3000) を詰めずに残す (CSS Text 3 §4.1)
 *  - line-break: normal は小書きの仮名の前で改行し、strict は改行しない (CSS Text 3 §5.2)。行頭に句読点・閉じ括弧を置かない
 *  - TTC から使った字形だけを埋め込み、PDF が小さい (TTC は 1 つ約 20MB)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { childrenOf, DEFAULT_FONTS, typeset, type TypesetResult } from '../src/index';
import { cachedFont, ensureFonts, loadCachedFont } from './helpers';

const dir = path.join(import.meta.dirname, '..', 'samples', 'check', 'eval');
const docName = 'mixed-ja.html';

let result: TypesetResult;
let pdf: Uint8Array;

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
  const { fonts: urls, docs } = JSON.parse(fs.readFileSync(path.join(dir, 'fonts.json'), 'utf8')) as { fonts: Record<string, string>; docs: Record<string, string[]> };
  const fonts = await Promise.all(docs[docName].map(async (n) => ({ name: n, data: new Uint8Array(fs.readFileSync(await cachedFont(n, urls[n]))) })));
  const files = fs
    .readdirSync(dir)
    .filter((f) => /\.(png|svg)$/.test(f))
    .map((f) => ({ name: f, data: new Uint8Array(fs.readFileSync(path.join(dir, f))) }));
  result = await typeset(fs.readFileSync(path.join(dir, docName), 'utf8'), { name: docName, loadFont: loadCachedFont, fonts, files });
  pdf = await result.toPdf();
}, 600_000);

/** PDF の中の内容のストリームを全部ほどいて連ねた文字列 (Flate だけ) */
const streams = (bytes: Uint8Array): string => {
  const s = Buffer.from(bytes).toString('latin1');
  let out = '';
  for (const m of s.matchAll(/\/FlateDecode[^]*?stream\r?\n/g)) {
    const start = m.index! + m[0].length;
    const end = s.indexOf('endstream', start);
    try {
      out += zlib.inflateSync(Buffer.from(s.slice(start, end), 'latin1')).toString('latin1') + '\n';
    } catch {
      // 字形のデータなど、ほどけないものは見ない
    }
  }
  return out;
};

type Box = { type: string; x: number; y: number; width: number; height: number; text: string; src?: string };
/** ページの上の箱 (左上を原点とする絶対の位置。行は字を連ねた text を持つ。画像は行の中のインラインの箱の中にもある) */
const boxes = (): Box[][] =>
  result.areaTree.sheets.map((sh) => {
    const out: Box[] = [];
    const text = (a: any): string => (a.type === 'glyph' ? (a.text ?? '') : childrenOf(a).map(text).join(''));
    const rec = (a: any, ox: number, oy: number) => {
      const x = ox + (a.x ?? 0);
      const y = oy + (a.y ?? 0);
      out.push({ type: a.type, x, y, width: a.width ?? 0, height: a.height ?? 0, text: a.type === 'line' ? text(a) : '', ...(a.src ? { src: a.src } : {}) });
      for (const c of childrenOf(a)) rec(c, x, y);
    };
    rec(sh.page, 0, 0);
    return out;
  });

describe('外の評価に似せた文書の通しの試験', () => {
  it('組めて、画像・参照・入力の警告が無い', () => {
    expect(result.areaTree.sheets.length).toBeGreaterThan(0);
    const codes = result.diagnostics.map((d) => d.code);
    // 画像の警告 (image/…) と、読めなかった参照・入力の警告 (resource/…・input/…) が無い
    expect(codes.filter((c) => /^(image|resource|input)\//.test(c))).toEqual([]);
  });

  it('表と表のセルの中の画像が、版面 (A5・余白 15mm) の外に出ない', () => {
    const mm = 72 / 25.4;
    const right = (148 - 15) * mm;
    const all = boxes().flat();
    const imgs = all.filter((b) => b.src === 'wide.png' || b.src === 'wide.svg');
    expect(imgs.map((b) => b.src).sort()).toEqual(['wide.png', 'wide.svg']);
    // ページとページの領域の箱は除く (本文の領域 region-body の中の箱を見る)
    for (const b of all.filter((b) => b.type !== 'page' && !b.type.startsWith('region'))) expect(b.x + b.width, `${b.type} ${b.src ?? b.text.slice(0, 10)}`).toBeLessThanOrEqual(right + 0.01);
    // 画像は縦横比を保って縮む (2400×400 → 6 : 1、1600×300 → 16 : 3)
    const png = imgs.find((b) => b.src === 'wide.png')!;
    const svg = imgs.find((b) => b.src === 'wide.svg')!;
    // 本来の幅 (2400px = 1800pt・1600px = 1200pt) から、同じ列のセルの中身の幅に縮む (2 つの幅は同じ)
    expect(png.width).toBeLessThan(right - 15 * mm);
    expect(svg.width).toBeCloseTo(png.width, 3);
    expect(png.width / png.height).toBeCloseTo(6, 1);
    expect(svg.width / svg.height).toBeCloseTo(16 / 3, 1);
  });

  it('SVG の中の image が指す SVG の画像を描画する (目印の色 #12ab34 の四角が PDF にある)', () => {
    // 指す SVG を描画できないと image/reference-not-found・image/partial の警告が出る (前は SVG の画像を指す image を描画しなかった)
    expect(result.diagnostics.filter((d) => d.code === 'image/reference-not-found' || d.code === 'image/partial')).toEqual([]);
    // 目印の色 #12ab34 (RGB 18・171・52) で塗る命令が PDF の内容のストリームにある
    const ops = streams(pdf);
    expect(/0\.0705\d* 0\.6705\d* 0\.2039\d* rg/.test(ops)).toBe(true);
  });

  it('全角空白を詰めずに残す', () => {
    const lines = boxes().flat().filter((b) => b.type === 'line').map((b) => b.text);
    expect(lines.some((t) => t.includes('段落:　ここに'))).toBe(true);
    expect(lines.some((t) => t.includes('、　ここにも') || t.startsWith('　ここにも'))).toBe(true);
  });

  it('line-break: normal は小書きの仮名の前で改行し、strict は改行しない。行頭に句読点・閉じ括弧を置かない', () => {
    const lines = boxes().flat().filter((b) => b.type === 'line').map((b) => b.text);
    const i = lines.indexOf('あいうえおかきくけこ');
    expect(i).toBeGreaterThanOrEqual(0);
    expect(lines[i + 1]).toBe('っさしすせそ');
    expect(lines).toContain('あいうえおかきくけ');
    expect(lines).toContain('こっさしすせそ');
    for (const t of lines) expect(t, t).not.toMatch(/^[、。，．）」』]/);
  });

  it('TTC から使った字形だけを埋め込み、PDF が小さい', () => {
    // TTC は 2 つで約 46MB。使う字形は数百
    expect(pdf.length).toBeLessThan(1_500_000);
  });
});
