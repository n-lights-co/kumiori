import { describe, expect, it } from 'vitest';
import { AssetStore, tiffPixels } from '../src/assets';
import { decodeModifiedHuffman } from '../src/ccitt';
import { imageInfo } from '../src/imageInfo';
import { MAX_PIXELS } from '../src/imageLimits';
import { decodeJpeg } from '../src/jpeg';
import { grayTags, tiffOf } from './tiffInputs';
import { cpuMs, scaled } from './timing';

/**
 * 画像の復号器 (JPEG・TIFF・CCITT) が、細工した小さな入力で、止まらない・落ちない・メモリを使い切らない。
 * 止まらないことは、結果と vitest の制限時間で確かめる (時間の差は測らない)
 */

/** 止まる入力のテストの制限時間 (直す前は、どれも分の単位か、プロセスが落ちる) */
const T = { timeout: 30_000 };

describe('JPEG・TIFF・CCITT: 細工した入力 (IMG-09・IMG-10・IMG-14)', () => {
  const be16 = (v: number) => [(v >> 8) & 255, v & 255];
  const seg = (m: number, d: number[]) => [0xff, m, ...be16(d.length + 2), ...d];
  /** 2000 × 2000・1 成分の漸進の JPEG に、データの無い走査 (SOS) を n 個 */
  const jpegWithScans = (n: number, restart = 0) => {
    const head = [0xff, 0xd8, ...seg(0xdb, [0, ...new Array(64).fill(1)]), ...seg(0xc2, [8, ...be16(2000), ...be16(2000), 1, 1, 0x11, 0]), ...seg(0xc4, [0x00, 1, ...new Array(15).fill(0), 0])];
    const sos = [...(restart ? seg(0xdd, be16(restart)) : []), ...seg(0xda, [1, 1, 0x00, 0, 0, 0])];
    return Uint8Array.from([...head, ...Array.from({ length: n }, () => sos).flat(), 0xff, 0xd9]);
  };
  it('JPEG: 走査の数が上限 (500) を超える画像は読まない。データの尽きた走査は、区画をたどらずに打ち切る', T, () => {
    expect(decodeJpeg(jpegWithScans(800))).toBeUndefined();
    expect(decodeJpeg(jpegWithScans(501))).toBeUndefined();
    // 上限の中の数なら読む (データが無いので、係数は 0 = 一面の灰色)
    const px = decodeJpeg(jpegWithScans(500))!;
    expect([px.width, px.height, px.data[0], px.data[px.data.length - 1]]).toEqual([2000, 2000, 128, 128]);
    expect(decodeJpeg(jpegWithScans(300, 1))).toMatchObject({ width: 2000, height: 2000 });
  });

  it('TIFF: IFD の項ごとに 65,536 個の値を読まない (寸法と解像度は先頭の値だけ。位置がファイルの外なら打ち切る)', T, async () => {
    // 同じ所を指す項 (BYTE が 65,536 個) を 20,000 個並べ、その後ろに ImageWidth・ImageLength。直す前は 13 億個の値を読む
    const n = 20_000;
    const b = new Uint8Array(8 + 2 + (n + 3) * 12 + 4);
    const v = new DataView(b.buffer);
    b.set([0x49, 0x49, 42, 0]);
    v.setUint32(4, 8, true);
    v.setUint16(8, n + 3, true);
    const entry = (k: number, tag: number, type: number, cnt: number, value: number) => {
      const e = 10 + k * 12;
      v.setUint16(e, tag, true);
      v.setUint16(e + 2, type, true);
      v.setUint32(e + 4, cnt, true);
      v.setUint32(e + 8, value, true);
    };
    for (let k = 0; k < n; k++) entry(k, 40000, 1, 65536, 0);
    entry(n, 256, 3, 1, 10);
    entry(n + 1, 257, 3, 1, 20);
    entry(n + 2, 40001, 3, 5, 0x7fffffff); // 値の位置がファイルの外
    expect(await imageInfo(b)).toEqual({ mime: 'image/tiff', width: 10, height: 20 });
  });

  it('CCITT の 2 次元の行: 参照行の変わり目 b1 を、行の中で持ち越して探す (結果は T.6 の定義どおり)', T, () => {
    // 1 行目は 1 画素おきの白黒 (水平の符号: 001 + 白 1 個 000111 + 黒 1 個 010)、2 行目からは前の行と同じ (垂直 V0 = 1 を幅の数だけ)。
    // 変わり目が幅と同じ数だけあるので、符号ごとに参照行を頭から探すと、幅の 2 乗の手間になる
    const W = 100_000;
    const rows = 20;
    const first = '001000111010';
    const nbits = (W / 2) * first.length + (rows - 1) * W;
    const data = new Uint8Array(Math.ceil(nbits / 8) + 2);
    let p = 0;
    const put = (bit: number) => {
      if (bit) data[p >> 3] |= 0x80 >> (p & 7);
      p++;
    };
    for (let k = 0; k < W / 2; k++) for (const c of first) put(Number(c));
    for (let k = 0; k < (rows - 1) * W; k++) put(1);
    const out = decodeModifiedHuffman(data, { width: W, rows, compression: 4 })!;
    expect(out).toHaveLength(W * rows);
    // どの行も 白・黒・白・黒…
    let bad = 0;
    for (let i = 0; i < out.length; i++) if (out[i] !== ((i % W) & 1)) bad++;
    expect(bad).toBe(0);
  });
  it('CCITT の 2 次元の行: パス・垂直 (±1〜3)・水平の符号の混ざった行 (b1 の向きの選び方)', () => {
    // 幅 8。1 行目: 水平 (白 2・黒 3)、垂直 V0 (a1 = b1 = 8: 行の終わり) → 00111000
    // 2 行目: 垂直 VR1 (a1 = b1 + 1 = 3)、垂直 VL1 (a1 = b1 − 1 = 4: 白へ)、垂直 V0 (行の終わり) → 00010000
    // 3 行目: パス (b2 = 4 の真下へ。白のまま)、水平 (白 1・黒 2)、V0 → 00000110
    const bits = '001' + '0111' + '10' + '1' + '011' + '010' + '1' + '0001' + '001' + '000111' + '11' + '1';
    const data = new Uint8Array(Math.ceil(bits.length / 8) + 1);
    for (let i = 0; i < bits.length; i++) if (bits[i] === '1') data[i >> 3] |= 0x80 >> (i & 7);
    const out = decodeModifiedHuffman(data, { width: 8, rows: 3, compression: 4 })!;
    expect(Array.from(out).join('')).toBe('00111000' + '00010000' + '00000110');
  });
});

describe('TIFF: 寸法だけが大きい小さなファイル (IMG-18)', () => {
  /** 8 ビットのグレー・PackBits (TIFF 6.0 Section 9) の W × H の TIFF。ストリップは 1 つで、データは「0 を 128 個」の 2 バイトだけ */
  const packBitsTiff = (W: number, H: number) => {
    const tags: Array<[number, number, number]> = [
      [256, 4, W],
      [257, 4, H],
      [258, 3, 8],
      [259, 3, 32773],
      [262, 3, 1],
      [273, 4, 0],
      [277, 3, 1],
      [278, 4, H],
      [279, 4, 2],
    ];
    const dataOff = 8 + 2 + tags.length * 12 + 4;
    tags[5][2] = dataOff;
    const b = new Uint8Array(dataOff + 2);
    const v = new DataView(b.buffer);
    b.set([0x49, 0x49, 42, 0]);
    v.setUint32(4, 8, true);
    v.setUint16(8, tags.length, true);
    tags.forEach(([t, ty, val], k) => {
      const o = 10 + k * 12;
      v.setUint16(o, t, true);
      v.setUint16(o + 2, ty, true);
      v.setUint32(o + 4, 1, true);
      if (ty === 3) v.setUint16(o + 8, val, true);
      else v.setUint32(o + 8, val, true);
    });
    b.set([0x81, 0x00], dataOff);
    return b;
  };
  it('1 枚の画像の画素の数の上限 (1 億画素) を超える TIFF は、画素を確保せずに、描けない画像として扱う', { timeout: 300_000 }, async () => {
    // 10,001 × 10,000 画素 (124 バイト)。直す前は、復号のライブラリが寸法どおりに 1 億バイトを確保し、RGBA (4 億バイト) にして PNG にしていた
    // (寸法がもっと大きければ、その分だけ確保する。20,000 × 20,000 なら RGBA で 16 億バイト)
    const big = packBitsTiff(10_001, 10_000);
    expect(big.length).toBeLessThan(200);
    expect(10_001 * 10_000).toBeGreaterThan(MAX_PIXELS);
    const a = await new AssetStore().addBlob('big.tif', new Blob([big]));
    expect(a).toMatchObject({ mime: 'image/tiff', drawable: false });
    const huge = await new AssetStore().addBlob('huge.tif', new Blob([packBitsTiff(60_000, 60_000)]));
    expect(huge).toMatchObject({ mime: 'image/tiff', drawable: false });
    // 上限の中の画像は、これまでどおり読む (PNG にして持つ)
    const ok = await new AssetStore().addBlob('ok.tif', new Blob([packBitsTiff(100, 50)]));
    expect(ok).toMatchObject({ mime: 'image/png', width: 100, height: 50 });
    expect(ok!.drawable).toBeUndefined();
  });
});

describe('TIFF: 展開の手間を寸法とデータの大きさで縛る', () => {
  /** 1 つの入力を読む CPU の時間の上限 (ミリ秒。直す前は、どれも数十秒か止まらない) */
  const LIMIT = 3000;
  const read = async (name: string, b: Uint8Array) => {
    const { ms, value } = await cpuMs(() => tiffPixels(b));
    expect(ms, `${name}: CPU ${ms.toFixed(0)}ms`).toBeLessThan(scaled(LIMIT));
    return value;
  };
  const same = (n: number, k: number) => new Array<number>(n).fill(-1 - k);
  it('タイルの幅・高さが 0 のものは読まない (直す前は、タイルの数が無限になり止まらない)', T, async () => {
    const t = tiffOf([...grayTags(16, 16), [322, 3, 0], [323, 3, 16], [324, 4, -1], [325, 4, 256]], [new Uint8Array(256)], 324);
    expect(await read('TileWidth=0', t)).toBeUndefined();
    const t2 = tiffOf([...grayTags(16, 16), [322, 3, 16], [323, 3, 0], [324, 4, -1], [325, 4, 256]], [new Uint8Array(256)], 324);
    expect(await read('TileLength=0', t2)).toBeUndefined();
  });
  it('画像より極端に大きいタイル・位置の足りないタイルの並びは読まない', T, async () => {
    // 1 × 10000 の画像に 2^30 × 1 のタイル (直す前は、1GB の配列を 1 万回 0 で埋め直した)
    const big = tiffOf([...grayTags(1, 10_000), [322, 4, 2 ** 30], [323, 4, 1], [324, 4, -1], [325, 4, 16]], [new Uint8Array(16)], 324);
    expect(await read('TileWidth=2^30', big)).toBeUndefined();
    // 10000 × 10000 の画像に 1 × 1 のタイル、位置は 1 つ (直す前は、1 億個のタイルを回り、20 秒・1.5GB)
    const tiny = tiffOf([...grayTags(10_000, 10_000), [322, 3, 1], [323, 3, 1], [324, 4, -1], [325, 4, 16]], [new Uint8Array(16)], 324);
    expect(await read('1×1 のタイル', tiny)).toBeUndefined();
  });
  it('Deflate のストリップは、ストリップの画素の分までしか展開しない', T, async () => {
    const { deflateSync } = await import('node:zlib');
    // 8 × 8 の画像のストリップ 16 個が、同じ 64MB の 0 の圧縮 (64KB) を指す (直す前は、ストリップごとに 64MB を展開した)
    const bomb = deflateSync(new Uint8Array(64 * 1024 * 1024));
    const t = tiffOf([...grayTags(8, 8, 8), [273, 4, same(8, 0)], [278, 4, 1], [279, 4, new Array(8).fill(bomb.length)]], [bomb]);
    const px = await read('Deflate の爆弾', t);
    expect(px && [px.width, px.height]).toEqual([8, 8]);
  });
  it('ストリップの数は、寸法と RowsPerStrip から決まる数まで。SamplesPerPixel は BitsPerSample の数と合わなければ読まない', T, async () => {
    // 64 × 64・SamplesPerPixel=65535・Predictor=2・ストリップ 4096 個が同じ 64 バイトを指す (直す前は、ストリップごとに 65535 × 64 × 64 回の後処理)
    const spp = tiffOf([...grayTags(64, 64), [273, 4, same(4096, 0)], [277, 3, 65535], [278, 4, 64], [279, 4, new Array(4096).fill(64)], [317, 3, 2]], [new Uint8Array(64)]);
    expect(await read('SamplesPerPixel=65535', spp)).toBeUndefined();
    // SamplesPerPixel が正しくても、RowsPerStrip=64 の 64 行の画像のストリップは 1 つ (残りの 4095 個は回らない)
    const many = tiffOf([...grayTags(64, 64), [273, 4, same(4096, 0)], [277, 3, 1], [278, 4, 64], [279, 4, new Array(4096).fill(4096)], [317, 3, 2]], [new Uint8Array(4096).fill(1)]);
    const px = await read('ストリップ 4096 個', many);
    // 水平の差分 (Predictor=2。TIFF 6.0 Section 14): 行の中で 1 ずつ増える
    expect(px && [px.width, px.height, px.rgba[0], px.rgba[4], px.rgba[63 * 4]]).toEqual([64, 64, 1, 2, 64]);
  });
  it('寸法の大きさに見合うデータの無い TIFF (圧縮なし・PackBits・Deflate) は読まない', T, async () => {
    const { deflateSync } = await import('node:zlib');
    for (const [comp, data] of [
      [1, new Uint8Array(16)],
      [32773, Uint8Array.from([0x81, 0, 0x81, 0, 0x81, 0, 0x81, 0])],
      [8, deflateSync(new Uint8Array(1000))],
    ] as const) {
      const t = tiffOf([...grayTags(10_000, 10_000, comp), [273, 4, -1], [278, 4, 10_000], [279, 4, data.length]], [data]);
      expect(t.length).toBeLessThan(200);
      expect(await read(`10000×10000 の Compression=${comp}`, t), `Compression=${comp}`).toBeUndefined();
    }
  });
  it('正しいタイルの TIFF・Deflate と差分の TIFF は、これまでどおり読む', T, async () => {
    const { deflateSync } = await import('node:zlib');
    // 40 × 40 の画像を 16 × 16 のタイル 9 個で (右と下のタイルは画像の外にはみ出す。TIFF 6.0 Section 15)。タイル k は値 k + 1 で塗る
    const tiles = Array.from({ length: 9 }, (_, k) => new Uint8Array(256).fill(k + 1));
    const t = tiffOf([...grayTags(40, 40), [322, 3, 16], [323, 3, 16], [324, 4, tiles.map((_, k) => -1 - k)], [325, 4, new Array(9).fill(256)]], tiles, 324);
    const px = (await read('タイル 9 個', t))!;
    expect([px.width, px.height, px.rgba[0], px.rgba[(39 * 40 + 39) * 4], px.rgba[(20 * 40 + 20) * 4]]).toEqual([40, 40, 1, 9, 5]);
    // Deflate のタイルに水平の差分 (タイルの幅で差分を戻す)
    const row = new Uint8Array(256).fill(0);
    for (let y = 0; y < 16; y++) row[y * 16] = 10;
    for (let y = 0; y < 16; y++) for (let x = 1; x < 16; x++) row[y * 16 + x] = 1;
    const z = deflateSync(row);
    const dt = tiffOf([...grayTags(16, 16, 8), [317, 3, 2], [322, 3, 16], [323, 3, 16], [324, 4, -1], [325, 4, z.length]], [z], 324);
    const dp = (await read('Deflate のタイル', dt))!;
    expect([dp.rgba[0], dp.rgba[15 * 4], dp.rgba[(15 * 16 + 15) * 4]]).toEqual([10, 25, 25]);
  });
});
