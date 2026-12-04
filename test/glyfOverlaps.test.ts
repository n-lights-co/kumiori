/**
 * 可変フォントの実体の字形の、輪郭の重なりの除去 (glyfOverlaps.ts。台帳の OUT-125。D-207)。
 * 実体は全部の単純な字形に OVERLAP_SIMPLE の印を付けて書き、PDF に埋め込む部分フォントを作るとき、印の付いた字形 (使う字形だけ) の重なりを取り除く
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import * as fontkit from 'fontkit';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { instantiateFont, readVariationInfo } from '../src/fontInstancer';
import { glyphWithoutOverlaps, parseSimple } from '../src/glyfOverlaps';
import { fillDifference, type Contour, type Pt } from '../src/outlineUnion';
import { DEFAULT_FONTS, typeset } from '../src/index';
import { ensureFonts, extraTestFont, loadCachedFont } from './helpers';

type Fk = { glyphForCodePoint(cp: number): { id: number; path: { commands: Array<{ command: string; args: number[] }> } }; getGlyph(id: number): { path: { commands: Array<{ command: string; args: number[] }> } } };
let varBuf: ArrayBuffer;
beforeAll(async () => {
  const b = fs.readFileSync(await extraTestFont('Anybody-wdth-wght-5bb2873.ttf'));
  varBuf = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  await ensureFonts(DEFAULT_FONTS.base);
}, 300_000);

/** 字の輪郭 (fontkit の path) を、outlineUnion.ts の輪郭にする */
const contoursOf = (commands: Array<{ command: string; args: number[] }>): Contour[] => {
  const out: Contour[] = [];
  let c: Contour = [];
  let cur: Pt = [0, 0];
  let start: Pt = [0, 0];
  for (const { command, args: a } of commands) {
    if (command === 'moveTo') {
      if (c.length) out.push(c);
      c = [];
      cur = start = [a[0], a[1]];
    } else if (command === 'lineTo') {
      c.push([cur, [a[0], a[1]]]);
      cur = [a[0], a[1]];
    } else if (command === 'quadraticCurveTo') {
      c.push([cur, [a[0], a[1]], [a[2], a[3]]]);
      cur = [a[2], a[3]];
    } else if (command === 'bezierCurveTo') {
      c.push([cur, [a[0], a[1]], [a[2], a[3]], [a[4], a[5]]]);
      cur = [a[4], a[5]];
    } else if (command === 'closePath') {
      if (cur[0] !== start[0] || cur[1] !== start[1]) c.push([cur, start]);
      cur = start;
    }
  }
  if (c.length) out.push(c);
  return out;
};

/** 書体のファイルの、字形 gid の glyf のデータ */
function glyfData(buf: ArrayBuffer, gid: number): Uint8Array {
  const dv = new DataView(buf);
  const n = dv.getUint16(4);
  const tables = new Map<string, number>();
  for (let i = 0; i < n; i++) tables.set(String.fromCharCode(...new Uint8Array(buf, 12 + i * 16, 4)), dv.getUint32(12 + i * 16 + 8));
  const head = tables.get('head')!;
  const long = dv.getInt16(head + 50) === 1;
  const loca = tables.get('loca')!;
  const at = (k: number) => (long ? dv.getUint32(loca + k * 4) : dv.getUint16(loca + k * 2) * 2);
  return new Uint8Array(buf, tables.get('glyf')! + at(gid), at(gid + 1) - at(gid));
}

describe('可変フォントの実体の、輪郭の重なりの除去', () => {
  it('重なりのある字 (B・&) は、塗りが同じで輪郭の重ならない字形になる。重なりの無い字 (I) は元のまま', () => {
    const info = readVariationInfo(varBuf)!;
    const inst = instantiateFont(varBuf, info, info.axes.map((a) => (a.tag === 'wght' ? 900 : a.default))).buffer;
    const f = fontkit.create(new Uint8Array(inst)) as unknown as Fk;
    let merged = 0;
    for (const ch of 'B&@8I') {
      const g = f.glyphForCodePoint(ch.codePointAt(0)!);
      const raw = glyfData(inst, g.id);
      const out = glyphWithoutOverlaps(raw);
      if (ch === 'I') {
        expect(out).toBeUndefined();
        continue;
      }
      if (!out) continue;
      merged++;
      const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
      const sg = parseSimple(out, dv, 0, dv.getInt16(0));
      // 重なりの印は下ろす
      expect(sg.flags[0] & 0x40).toBe(0);
      // 塗りが同じ: 元の輪郭と、書き直した点の輪郭 (TrueType の 2 次の曲線)
      const back: Contour[] = [];
      let s = 0;
      for (const e of sg.endPts) {
        const c: Contour = [];
        const n = e - s + 1;
        for (let k = 0; k < n; k++) {
          const i = s + k;
          if (!(sg.flags[i] & 1)) continue;
          const j = s + ((k + 1) % n);
          if (sg.flags[j] & 1) c.push([[sg.xs[i], sg.ys[i]], [sg.xs[j], sg.ys[j]]]);
          else c.push([[sg.xs[i], sg.ys[i]], [sg.xs[j], sg.ys[j]], [sg.xs[s + ((k + 2) % n)], sg.ys[s + ((k + 2) % n)]]]);
        }
        back.push(c);
        s = e + 1;
      }
      const d = fillDifference(contoursOf(g.path.commands), back, 96);
      expect(d.diff).toBeLessThanOrEqual(Math.max(3, 0.005 * d.filled));
    }
    expect(merged).toBeGreaterThanOrEqual(2);
  });
  it('PDF に埋め込む部分フォントでは、重なりを取り除いた字形を使う (使う字形だけ)', async () => {
    const r = await typeset(`<!DOCTYPE html><html lang="en"><head><style>p { font-family: Anybody; font-weight: 900; font-size: 20pt }</style></head><body><p>B&amp;I</p></body></html>`, {
      fonts: [{ name: 'Anybody.ttf', data: new Uint8Array(varBuf) }],
      loadFont: loadCachedFont,
    });
    const pdf = await PDFDocument.load(await r.toPdf());
    let checked = 0;
    for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFDict) || !String(obj.get(PDFName.of('FontName'))).includes('Anybody')) continue;
      const ff = pdf.context.lookup(obj.get(PDFName.of('FontFile2'))) as PDFRawStream;
      const bytes = decodePDFRawStream(ff).decode();
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const sub = fontkit.create(new Uint8Array(buf)) as unknown as { numGlyphs: number };
      // どの単純な字形も、重なりの印が無いか、重なりの無いもの (取り除けた字形は印を下ろす)
      let unflagged = 0;
      for (let gid = 1; gid < sub.numGlyphs; gid++) {
        const g = glyfData(buf, gid);
        if (g.length < 12 || new DataView(g.buffer, g.byteOffset).getInt16(0) <= 0) continue;
        const dv = new DataView(g.buffer, g.byteOffset, g.byteLength);
        const sg = parseSimple(g, dv, 0, dv.getInt16(0));
        if (!(sg.flags[0] & 0x40)) unflagged++;
        // 印の残る字形は、取り除いても変わらない (重なりが無い) もの
        else expect(glyphWithoutOverlaps(g)).toBeUndefined();
      }
      expect(unflagged).toBeGreaterThanOrEqual(1);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(1);
  }, 120_000);
});
