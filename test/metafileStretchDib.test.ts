import { inflate } from 'pako';
import { describe, expect, it } from 'vitest';
import { emfToSvg, wmfToSvg } from '../src/metafile';

/**
 * StretchDIBits の記録 (EMR_STRETCHDIBITS・META_STRETCHDIB) の元の矩形の y: 下から上の DIB (高さが正) は、原点が左下の隅なので、
 * y を下から数える (Win32 の StretchDIBits の説明。Wine の nulldrv_StretchDIBits も同じ)。上から下の DIB は上から数える
 */

const cat = (...a: Uint8Array[]) => {
  const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
  let p = 0;
  for (const x of a) {
    o.set(x, p);
    p += x.length;
  }
  return o;
};

/** SVG の中の最初の PNG (data: の URI) の 1 つ目の画素の色 (encodePngStored の RGBA・フィルターなし) */
function firstPixel(svg: string): number[] {
  const m = /base64,([A-Za-z0-9+/=]+)/.exec(svg);
  expect(m).toBeTruthy();
  const b = Uint8Array.from(atob(m![1]), (c) => c.charCodeAt(0));
  const v = new DataView(b.buffer);
  const chunks: Uint8Array[] = [];
  for (let p = 8; p + 8 <= b.length; ) {
    const n = v.getUint32(p);
    const t = String.fromCharCode(...b.subarray(p + 4, p + 8));
    if (t === 'IDAT') chunks.push(b.subarray(p + 8, p + 8 + n));
    p += 12 + n;
  }
  const raw = inflate(cat(...chunks));
  return [...raw.subarray(1, 5)];
}

/** 幅 1・高さ 2 の 24 ビットの DIB の頭と画素。並びの 1 行目は赤、2 行目は青 (行は 4 バイトに揃える) */
function dib(height: number) {
  const bmi = new Uint8Array(40);
  const v = new DataView(bmi.buffer);
  v.setUint32(0, 40, true);
  v.setInt32(4, 1, true);
  v.setInt32(8, height, true);
  v.setUint16(12, 1, true);
  v.setUint16(14, 24, true);
  // BGR の順
  const bits = new Uint8Array([0, 0, 255, 0, 255, 0, 0, 0]);
  return { bmi, bits };
}

/** EMF: 頭と、元の矩形 (0, 0, 1, 1) を 100×100 に描く EMR_STRETCHDIBITS */
function emf(height: number) {
  const h = new Uint8Array(88);
  const hv = new DataView(h.buffer);
  hv.setUint32(0, 1, true);
  hv.setUint32(4, 88, true);
  hv.setInt32(16, 100, true);
  hv.setInt32(20, 100, true);
  hv.setInt32(32, 1000, true);
  hv.setInt32(36, 1000, true);
  hv.setUint32(40, 0x464d4520, true);
  hv.setInt32(72, 1000, true);
  hv.setInt32(76, 1000, true);
  hv.setInt32(80, 300, true);
  hv.setInt32(84, 300, true);
  const { bmi, bits } = dib(height);
  const size = 80 + bmi.length + bits.length;
  const r = new Uint8Array(size);
  const v = new DataView(r.buffer);
  v.setUint32(0, 81, true);
  v.setUint32(4, size, true);
  v.setInt32(8 + 24, 0, true); // xSrc
  v.setInt32(8 + 28, 0, true); // ySrc
  v.setInt32(8 + 32, 1, true); // cxSrc
  v.setInt32(8 + 36, 1, true); // cySrc
  v.setUint32(8 + 40, 80, true);
  v.setUint32(8 + 44, bmi.length, true);
  v.setUint32(8 + 48, 80 + bmi.length, true);
  v.setUint32(8 + 52, bits.length, true);
  v.setUint32(8 + 60, 0x00cc0020, true);
  v.setInt32(8 + 64, 100, true);
  v.setInt32(8 + 68, 100, true);
  r.set(bmi, 80);
  r.set(bits, 80 + bmi.length);
  const eof = new Uint8Array(20);
  new DataView(eof.buffer).setUint32(0, 14, true);
  new DataView(eof.buffer).setUint32(4, 20, true);
  return cat(h, r, eof);
}

/** WMF: META_STRETCHDIB (元の矩形 (0, 0, 1, 1) を (0, 0)-(100, 100) に SRCCOPY) */
function wmf(height: number) {
  const { bmi, bits } = dib(height);
  const words = [0x0020, 0x00cc, 0, 1, 1, 0, 0, 100, 100, 0, 0];
  const body = new Uint8Array(words.length * 2 + bmi.length + bits.length);
  const bv = new DataView(body.buffer);
  words.forEach((w, k) => bv.setUint16(2 * k, w, true));
  body.set(bmi, words.length * 2);
  body.set(bits, words.length * 2 + bmi.length);
  const rec = new Uint8Array(6 + body.length);
  const rv = new DataView(rec.buffer);
  rv.setUint32(0, rec.length / 2, true);
  rv.setUint16(4, 0x0f43, true);
  rec.set(body, 6);
  const h = new Uint8Array(18);
  const hv = new DataView(h.buffer);
  hv.setUint16(0, 1, true);
  hv.setUint16(2, 9, true);
  hv.setUint16(4, 0x0300, true);
  return cat(h, rec, new Uint8Array([3, 0, 0, 0, 0, 0]));
}

describe('StretchDIBits の元の矩形 (下から上の DIB)', () => {
  it('EMR_STRETCHDIBITS: 下から上の DIB は y を下から数える (並びの 1 行目 = 下の行の赤)', () => {
    expect(firstPixel(emfToSvg(emf(2))!)).toEqual([255, 0, 0, 255]);
  });
  it('EMR_STRETCHDIBITS: 上から下の DIB は y を上から数える (並びの 1 行目 = 上の行の赤)', () => {
    expect(firstPixel(emfToSvg(emf(-2))!)).toEqual([255, 0, 0, 255]);
  });
  it('EMR_STRETCHDIBITS: 下から上の DIB の y = 1 は上の行 (青)', () => {
    const b = emf(2);
    // 記録の ySrc (記録の頭 88 + 8 + 28)
    new DataView(b.buffer).setInt32(88 + 8 + 28, 1, true);
    expect(firstPixel(emfToSvg(b)!)).toEqual([0, 0, 255, 255]);
  });
  it('META_STRETCHDIB: 下から上の DIB は y を下から数える', () => {
    expect(firstPixel(wmfToSvg(wmf(2), 100, 100)!)).toEqual([255, 0, 0, 255]);
  });
});
