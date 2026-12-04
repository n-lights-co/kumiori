/**
 * 試験用の小さな TIFF の作り手 (TIFF 6.0 Section 2: リトルエンディアンの頭・IFD 1 つ)。細工した入力 (タイルの幅 0・巨大なタイル・
 * 展開の比の大きい Deflate・重なるストリップ・大きな SamplesPerPixel) を作る。
 */

/** IFD の項。値が 1 つなら number、複数なら number[]。type は 3 (SHORT) か 4 (LONG) */
export type TiffTag = [tag: number, type: 3 | 4, value: number | number[]];

/**
 * tags の IFD と、data (ストリップ・タイルのデータ。offsetTag の値の中の -1 - k は data[k] の位置に置き換える) の TIFF。
 * offsetTag は 273 (StripOffsets) か 324 (TileOffsets)
 */
export function tiffOf(tags: TiffTag[], data: Uint8Array[], offsetTag: 273 | 324 = 273): Uint8Array {
  const sorted = [...tags].sort((a, b) => a[0] - b[0]);
  const ifdLen = 2 + sorted.length * 12 + 4;
  // 4 バイトに収まらない値の置き場
  let extra = 8 + ifdLen;
  const extraAt = new Map<number, number>();
  for (const [t, ty, v] of sorted) {
    const n = Array.isArray(v) ? v.length : 1;
    const bytes = (ty === 3 ? 2 : 4) * n;
    if (bytes > 4) {
      extraAt.set(t, extra);
      extra += bytes;
    }
  }
  const dataAt: number[] = [];
  let at = extra;
  for (const d of data) {
    dataAt.push(at);
    at += d.length;
  }
  const b = new Uint8Array(at);
  const v = new DataView(b.buffer);
  b.set([0x49, 0x49, 42, 0]);
  v.setUint32(4, 8, true);
  v.setUint16(8, sorted.length, true);
  sorted.forEach(([t, ty, val], k) => {
    const vals = (Array.isArray(val) ? val : [val]).map((x) => (t === offsetTag && x < 0 ? dataAt[-1 - x] : x));
    const o = 10 + k * 12;
    v.setUint16(o, t, true);
    v.setUint16(o + 2, ty, true);
    v.setUint32(o + 4, vals.length, true);
    const put = (p: number, x: number) => (ty === 3 ? v.setUint16(p, x, true) : v.setUint32(p, x >>> 0, true));
    const base = extraAt.get(t);
    if (base === undefined) vals.forEach((x, i) => put(o + 8 + i * (ty === 3 ? 2 : 4), x));
    else {
      v.setUint32(o + 8, base, true);
      vals.forEach((x, i) => put(base + i * (ty === 3 ? 2 : 4), x));
    }
  });
  v.setUint32(10 + sorted.length * 12, 0, true);
  data.forEach((d, k) => b.set(d, dataAt[k]));
  return b;
}

/** 8 ビットの灰色 (PhotometricInterpretation=1) の W × H の基本の項 (ImageWidth・ImageLength・BitsPerSample・PhotometricInterpretation) */
export const grayTags = (W: number, H: number, compression = 1): TiffTag[] => [
  [256, 4, W],
  [257, 4, H],
  [258, 3, 8],
  [259, 3, compression],
  [262, 3, 1],
];
