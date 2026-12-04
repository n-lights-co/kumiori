/**
 * 試験の PNG を組み立てる (W3C の PNG の仕様 (Second Edition))。色の型 0・2 の 8 ビット、tRNS・Adam7 の飛び越しの有無を選べる
 */
import { crc32, deflateSync } from 'node:zlib';

/** PNG のチャンク */
export const pngChunk = (type: string, body: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  dv.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
};
/**
 * w × h の PNG (色の型 ct、8 ビット)。px(x, y) は画素の標本の並び。interlace なら Adam7 の飛び越し (W3C の PNG の仕様 §8.2) で、パスごとに行を並べる。
 * どの行もフィルタ 0
 */
export const pngWith = (w: number, h: number, ct: 0 | 2, px: (x: number, y: number) => number[], o: { trns?: number[]; interlace?: boolean } = {}): Uint8Array => {
  const rows: number[] = [];
  const passes = o.interlace
    ? [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ]
    : [[0, 0, 1, 1]];
  for (const [x0, y0, dx, dy] of passes) {
    if (x0 >= w || y0 >= h) continue;
    for (let y = y0; y < h; y += dy) {
      rows.push(0);
      for (let x = x0; x < w; x += dx) rows.push(...px(x, y));
    }
  }
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, w);
  new DataView(ihdr.buffer).setUint32(4, h);
  ihdr.set([8, ct, 0, 0, o.interlace ? 1 : 0], 8);
  // tRNS は、成分ごとに 2 バイト (§11.3.2.1)
  const trns = o.trns ? [pngChunk('tRNS', Uint8Array.from(o.trns.flatMap((v) => [0, v])))] : [];
  const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), ...trns, pngChunk('IDAT', deflateSync(Uint8Array.from(rows))), pngChunk('IEND', new Uint8Array(0))];
  return Uint8Array.from(parts.flatMap((p) => [...p]));
};
