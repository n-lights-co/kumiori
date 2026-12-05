/**
 * 可変フォントの実体の字形の、輪郭の重なりの除去 (glyfOverlaps.ts。台帳の OUT-125。D-207)。
 * 実体は全部の単純な字形に OVERLAP_SIMPLE の印を付けて書き、PDF に埋め込む部分フォントを作るとき、印の付いた字形 (使う字形だけ) の重なりを取り除く
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import * as fontkit from 'fontkit';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { instantiateFont, readVariationInfo } from '../src/fontInstancer';
import { charStringWithoutOverlaps, compositeWithoutOverlaps, glyphWithoutOverlaps, parseSimple, writeSimple } from '../src/glyfOverlaps';
import { DOC_UNION_BUDGET, raiseMaxp, withUnionBudget } from '../src/pdfFont';
import { runInCall } from '../src/callContext';
import { GLYPH_UNION_BUDGET } from '../src/outlineUnion';
import { expectWithin } from './timing';
import { buildCff2Font, charString } from './cff2TestFont';
import { cffCharStrings, cffGidToCid } from '../src/cff';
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

  it('複合の字形 (部品が重なる Ç・Œ) は、部品を合わせた輪郭から、重なりの無い単純な字形にして埋める。maxp は書き直した字形に合わせる', async () => {
    const inst = instantiateFont(varBuf, readVariationInfo(varBuf)!, [900, 100]).buffer;
    const fk = fontkit.create(new Uint8Array(inst)) as unknown as Fk;
    for (const ch of ['Ç', 'Œ']) {
      const g = fk.glyphForCodePoint(ch.codePointAt(0)!);
      const raw = glyfData(inst, g.id);
      expect(new DataView(raw.buffer, raw.byteOffset).getInt16(0)).toBeLessThan(0);
      const out = compositeWithoutOverlaps(raw, g.path.commands)!;
      expect(out).toBeDefined();
      const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
      expect(dv.getInt16(0)).toBeGreaterThan(0);
      const back = contoursOf((fontkit.create(new Uint8Array(singleGlyphFont(inst, g.id, out))) as unknown as Fk).getGlyph(g.id).path.commands);
      const d = fillDifference(contoursOf(g.path.commands), back, 96);
      expect(d.diff).toBeLessThanOrEqual(Math.max(3, 0.005 * d.filled));
    }
    // 重なりの無い複合の字形 (É: 部品が離れている) は、複合のまま
    const e = fk.glyphForCodePoint('É'.codePointAt(0)!);
    expect(compositeWithoutOverlaps(glyfData(inst, e.id), e.path.commands)).toBeUndefined();
    // PDF の部分フォント: 複合の字形は残らない (Ç・Œ が単純な字形になる)。maxp の点と輪郭の数は、どの字形も超えない
    const r = await typeset(`<!DOCTYPE html><html lang="fr"><head><style>p { font-family: Anybody; font-weight: 900; font-size: 20pt }</style></head><body><p>ÇŒ</p></body></html>`, {
      fonts: [{ name: 'Anybody.ttf', data: new Uint8Array(varBuf) }],
      loadFont: loadCachedFont,
    });
    const pdf = await PDFDocument.load(await r.toPdf());
    let checked = 0;
    for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFDict) || !String(obj.get(PDFName.of('FontName'))).includes('Anybody')) continue;
      const bytes = decodePDFRawStream(pdf.context.lookup(obj.get(PDFName.of('FontFile2'))) as PDFRawStream).decode();
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const sub = fontkit.create(new Uint8Array(buf)) as unknown as { numGlyphs: number; maxp: { maxPoints: number; maxContours: number } };
      let composites = 0;
      let maxPts = 0;
      let maxCont = 0;
      for (let gid = 1; gid < sub.numGlyphs; gid++) {
        const g = glyfData(buf, gid);
        if (g.length < 12) continue;
        const dv = new DataView(g.buffer, g.byteOffset, g.byteLength);
        const c = dv.getInt16(0);
        if (c < 0) composites++;
        else if (c > 0) {
          maxCont = Math.max(maxCont, c);
          maxPts = Math.max(maxPts, dv.getUint16(10 + 2 * (c - 1)) + 1);
        }
      }
      expect(composites).toBe(0);
      expect(sub.maxp.maxPoints).toBeGreaterThanOrEqual(maxPts);
      expect(sub.maxp.maxContours).toBeGreaterThanOrEqual(maxCont);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(1);
  }, 120_000);
  it('maxp の点と輪郭の数を上げ、表の検査合計と head の checkSumAdjustment を直す', () => {
    const font = new Uint8Array(instantiateFont(varBuf, readVariationInfo(varBuf)!, [400, 100]).buffer);
    const up = raiseMaxp(font, 60000, 9000);
    const fk = fontkit.create(up) as unknown as { maxp: { maxPoints: number; maxContours: number } };
    expect([fk.maxp.maxPoints, fk.maxp.maxContours]).toEqual([60000, 9000]);
    // 全体の検査合計は 0xB1B0AFBA (OpenType の 'head' の表)
    const dv = new DataView(up.buffer, up.byteOffset, up.byteLength);
    let sum = 0;
    for (let o = 0; o < up.length; o += 4) sum = (sum + (o + 4 <= up.length ? dv.getUint32(o) : 0)) >>> 0;
    expect(sum).toBe(0xb1b0afba);
    // 上げなくてよいときは、元のまま
    expect(raiseMaxp(font, 1, 1)).toBe(font);
  });
});

describe('CFF2 の可変フォントの実体の、輪郭の重なりの除去', () => {
  // 字 C (GID 3) を、重なる 2 つの正方形にした CFF2 の書体
  const overlapping = charString(0, 0, 'rmoveto', 300, 'hlineto', 300, 'vlineto', -300, 'hlineto', 150, -150, 'rmoveto', 300, 'hlineto', 300, 'vlineto', -300, 'hlineto');
  it('CharString を、重なりの無い輪郭で書き直す (送りの数はそのまま)。重なりの無い字形は元のまま', () => {
    const inst = instantiateFont(buildCff2Font({ glyphs: { 3: overlapping } }), readVariationInfo(buildCff2Font({ glyphs: { 3: overlapping } }))!, [900, 100]).buffer;
    const fk = fontkit.create(new Uint8Array(inst)) as unknown as Fk;
    const cs = cffCharStrings(cffOf(inst));
    const out = charStringWithoutOverlaps(cs[3], fk.getGlyph(3).path.commands)!;
    expect(out).toBeDefined();
    expect(moves(out)).toBe(1);
    expect(moves(cs[3])).toBe(2);
    // 重なりの無い字 (A: 長方形 1 つ) は元のまま
    expect(charStringWithoutOverlaps(cs[1], fk.getGlyph(1).path.commands)).toBeUndefined();
  });
  it('PDF に埋め込む部分フォント (CFF) では、使う字形の重なりを取り除く', async () => {
    const font = buildCff2Font({ glyphs: { 3: overlapping } });
    const r = await typeset('<!DOCTYPE html><html lang="en"><head><style>p { font-family: K2Test; font-size: 20pt }</style></head><body><p>C<b>C</b></p></body></html>', {
      fonts: [{ name: 'K2Test.otf', data: new Uint8Array(font) }],
      loadFont: loadCachedFont,
    });
    const pdf = await PDFDocument.load(await r.toPdf());
    const programs: Uint8Array[] = [];
    for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFDict && obj.get(PDFName.of('FontFile3'))) {
        const st = pdf.context.lookup(obj.get(PDFName.of('FontFile3')));
        if (st instanceof PDFRawStream) programs.push(decodePDFRawStream(st).decode());
      }
    }
    expect(programs).toHaveLength(2);
    // CID 方式の部分フォントは字の番号を詰めるので、字 C (CID 3) の字形は charset で引く
    for (const p of programs) expect(moves(cffCharStrings(p)[[...cffGidToCid(p)!].indexOf(3)])).toBe(1);
    expect(r.warnings).toEqual([]);
  }, 120_000);
});

/** CharString の輪郭の数 (rmoveto・hmoveto・vmoveto の数。数を飛ばして、命令だけを数える) */
function moves(cs: Uint8Array): number {
  let n = 0;
  for (let o = 0; o < cs.length; ) {
    const b = cs[o];
    if (b === 28) o += 3;
    else if (b >= 32 && b <= 246) o += 1;
    else if (b >= 247 && b <= 254) o += 2;
    else if (b === 255) o += 5;
    else {
      if (b === 21 || b === 22 || b === 4) n++;
      o += b === 12 ? 2 : 1;
    }
  }
  return n;
}

/** OpenType の書体の CFF の表 */
function cffOf(buf: ArrayBuffer): Uint8Array {
  const dv = new DataView(buf);
  for (let i = 0; i < dv.getUint16(4); i++)
    if (String.fromCharCode(...new Uint8Array(buf, 12 + i * 16, 4)) === 'CFF ') return new Uint8Array(buf, dv.getUint32(12 + i * 16 + 8), dv.getUint32(12 + i * 16 + 12));
  throw new Error('no CFF');
}

/** 書体の字形 gid の glyf のデータを data に差し替えた書体 (loca は長い形にする。読み直して輪郭を比べるため) */
function singleGlyphFont(buf: ArrayBuffer, gid: number, data: Uint8Array): ArrayBuffer {
  const src = new Uint8Array(buf);
  const dv = new DataView(buf);
  const n = dv.getUint16(4);
  const recs = new Map<string, [number, number]>();
  for (let i = 0; i < n; i++) recs.set(String.fromCharCode(...src.subarray(12 + i * 16, 16 + i * 16)), [dv.getUint32(12 + i * 16 + 8), dv.getUint32(12 + i * 16 + 12)]);
  const numGlyphs = dv.getUint16(recs.get('maxp')![0] + 4);
  const glyphs: Uint8Array[] = [];
  for (let g = 0; g < numGlyphs; g++) glyphs.push(g === gid ? data : glyfData(buf, g));
  const glyf = new Uint8Array(glyphs.reduce((a, g) => a + ((g.length + 3) & ~3), 0));
  const loca = new Uint8Array(4 * (numGlyphs + 1));
  const lv = new DataView(loca.buffer);
  let at = 0;
  glyphs.forEach((g, i) => {
    lv.setUint32(4 * i, at);
    glyf.set(g, at);
    at += (g.length + 3) & ~3;
  });
  lv.setUint32(4 * numGlyphs, at);
  const tables = new Map<string, Uint8Array>();
  for (const [t, [o, l]] of recs) tables.set(t, t === 'glyf' ? glyf : t === 'loca' ? loca : t === 'head' ? src.slice(o, o + l) : src.subarray(o, o + l));
  new DataView(tables.get('head')!.buffer).setInt16(50, 1);
  const tags = [...tables.keys()];
  let size = 12 + 16 * tags.length;
  for (const t of tags) size += (tables.get(t)!.length + 3) & ~3;
  const out = new Uint8Array(size);
  const ov = new DataView(out.buffer);
  out.set(src.subarray(0, 12));
  let off = 12 + 16 * tags.length;
  tags.forEach((t, i) => {
    const d = tables.get(t)!;
    for (let k = 0; k < 4; k++) out[12 + 16 * i + k] = t.charCodeAt(k);
    ov.setUint32(12 + 16 * i + 8, off);
    ov.setUint32(12 + 16 * i + 12, d.length);
    out.set(d, off);
    off += (d.length + 3) & ~3;
  });
  return out.buffer;
}

describe('重なりの除去の手間の予算', () => {
  /** 同じ位置の円 (線の点と曲線の点を交互に 16 点) を count 個重ねた、OVERLAP_SIMPLE の印の付いた単純な字形 */
  const stackedCircles = (count: number): Uint8Array => {
    const xs: number[] = [];
    const ys: number[] = [];
    const fl: number[] = [];
    const endPts: number[] = [];
    for (let k = 0; k < count; k++) {
      for (let i = 0; i < 16; i++) {
        const a = (Math.PI * 2 * i) / 16;
        const r = i % 2 ? 400 / Math.cos(Math.PI / 8) : 400;
        xs.push(Math.round(600 + r * Math.cos(a)));
        ys.push(Math.round(600 + r * Math.sin(a)));
        fl.push(i % 2 ? 0 : 1);
      }
      endPts.push(xs.length - 1);
    }
    const g = { endPts, instructions: new Uint8Array(0), flags: Uint8Array.from(fl), xs: new Float64Array(xs), ys: new Float64Array(ys) };
    return writeSimple(g, Int32Array.from(xs), Int32Array.from(ys), [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
  };
  it('重なった曲線の組の多い字形 (同じ円 125 個・2000 点) は、字形ごとの予算で止めて元のまま使う (字形 1 つで数秒かかっていた)', async () => {
    const raw = stackedCircles(125);
    expect(raw[10 + 125 * 2 + 2] & 0x40).toBe(0x40);
    await expectWithin(600, () => expect(glyphWithoutOverlaps(raw)).toBeUndefined(), { label: '同じ円 125 個の字形' });
  });
  it('文書 (呼び出し) ごとの予算: 使い切った後の字形は、取り除かずに元のまま。別の呼び出しは、別の予算', () => {
    const owner = {};
    const spendAll = () => {
      let calls = 0;
      while (withUnionBudget(owner, (b) => {
        calls++;
        expect(b.left).toBeLessThanOrEqual(GLYPH_UNION_BUDGET);
        b.left = -1;
        return true;
      }) && calls < 10_000);
      return calls;
    };
    const n = runInCall({ lang: 'ja' }, spendAll);
    expect(n).toBe(Math.ceil(DOC_UNION_BUDGET / GLYPH_UNION_BUDGET));
    expect(runInCall({ lang: 'ja' }, spendAll)).toBe(n);
    // 使わなかった分は、文書の予算に残る
    runInCall({ lang: 'ja' }, () => {
      for (let i = 0; i < 1000; i++) expect(withUnionBudget(owner, (b) => b.left === GLYPH_UNION_BUDGET || b.left)).toBe(true);
    });
  });
});
