/** exifOrientation — 画像の EXIF の向きと、画像を置く向き (CSS の image-orientation。CSS Images 3 §5.1) */

import { trimCss } from './whitespace';

/**
 * 画像の EXIF の向き (TIFF 6.0 Section 8 の Orientation。札 274 = 0x0112。1〜8)。JPEG は APP1 の「Exif\0\0」の後の
 * TIFF の構造 (CIPA DC-008 (Exif) の APP1)、PNG は eXIf の塊 (PNG 第 3 版) の TIFF の構造の、最初の IFD を読む。
 * 画像のデータ (JPEG の SOS・PNG の IDAT) より後ろにある向きは読まない (CSS Images 3 §2.1.2: 画像のデータの始まった後の、配置に関わる
 * メタデータは無視する)。読めない・1〜8 でなければ 1
 */
export function exifOrientation(b: Uint8Array, kind: 'png' | 'jpeg'): number {
  const at = locateOrientation(b, kind);
  return at && at.v >= 1 && at.v <= 8 ? at.v : 1;
}

/** EXIF の向きの値の場所: 値 (v)、値の 2 バイトの位置 (at)、並びの向き (le)、PNG なら eXIf の塊の位置 (中身の始まりと長さ) */
interface OrientationAt {
  v: number;
  at: number;
  le: boolean;
  chunk?: { start: number; len: number };
}
function locateOrientation(b: Uint8Array, kind: 'png' | 'jpeg'): OrientationAt | undefined {
  const tiff = (o: number, end: number): Omit<OrientationAt, 'chunk'> | undefined => {
    if (o + 8 > end) return undefined;
    const le = b[o] === 0x49 && b[o + 1] === 0x49;
    if (!le && !(b[o] === 0x4d && b[o + 1] === 0x4d)) return undefined;
    const u16 = (i: number) => (i + 2 <= end ? (le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1]) : -1);
    const u32 = (i: number) => (i + 4 <= end ? (le ? (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + b[i + 3] * 0x1000000 : b[i] * 0x1000000 + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3])) : -1);
    const ifd = o + u32(o + 4);
    const n = u16(ifd);
    for (let k = 0; k < n && k < 1000; k++) {
      const e = ifd + 2 + k * 12;
      if (e + 12 > end) return undefined;
      if (u16(e) === 0x0112) return { v: u16(e + 8), at: e + 8, le };
    }
    return undefined;
  };
  if (kind === 'jpeg') {
    let p = 2;
    while (p + 4 <= b.length && b[p] === 0xff) {
      // 標識の前の埋め草 (0xFF の続き。ITU-T T.81 B.1.1.2) は読み飛ばす
      if (b[p + 1] === 0xff) {
        p++;
        continue;
      }
      const m = b[p + 1];
      if (m === 0xda || m === 0xd9) break;
      const len = (b[p + 2] << 8) | b[p + 3];
      if (m === 0xe1 && len >= 8 && b[p + 4] === 0x45 && b[p + 5] === 0x78 && b[p + 6] === 0x69 && b[p + 7] === 0x66 && b[p + 8] === 0 && b[p + 9] === 0) return tiff(p + 10, Math.min(b.length, p + 2 + len));
      p += 2 + len;
    }
    return undefined;
  }
  let p = 8;
  while (p + 8 <= b.length) {
    const len = ((b[p] << 24) >>> 0) + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]);
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (type === 'eXIf') {
      const r = tiff(p + 8, Math.min(b.length, p + 8 + len));
      return r && { ...r, chunk: { start: p + 4, len: len + 4 } };
    }
    if (type === 'IDAT' || type === 'IEND') break;
    p += 12 + len;
  }
  return undefined;
}

/**
 * EXIF の向きを 1 (そのまま) に書き換えた写し (画素は変えない)。向きを自分で当てて描く所 (SVG の出力: 見る側が EXIF の向きを当てないように) で使う。
 * PNG は eXIf の塊の CRC を計算し直す。向きの無い画像は、そのまま返す
 */
export function withoutExifOrientation(b: Uint8Array, kind: 'png' | 'jpeg'): Uint8Array {
  const at = locateOrientation(b, kind);
  if (!at || at.v === 1) return b;
  const out = b.slice();
  out[at.at] = at.le ? 1 : 0;
  out[at.at + 1] = at.le ? 0 : 1;
  if (at.chunk) {
    const { start, len } = at.chunk;
    const c = crc32(out.subarray(start, start + len));
    const q = start + len;
    if (q + 4 <= out.length) {
      out[q] = c >>> 24;
      out[q + 1] = (c >>> 16) & 0xff;
      out[q + 2] = (c >>> 8) & 0xff;
      out[q + 3] = c & 0xff;
    }
  }
  return out;
}

/** CRC-32 (PNG 第 3 版 §5.5・付録 D の多項式) */
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) {
    c ^= b[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** 画像の EXIF の向きが、縦横を入れ替える値 (5〜8) か */
export function exifSwapsAxes(b: Uint8Array, kind: 'png' | 'jpeg'): boolean {
  return exifOrientation(b, kind) >= 5;
}

/**
 * 画像を置くときの向き: 画像の元のピクセルを、時計回りに rot × 90 度回してから、flip なら左右を裏返す (CSS Images 3 §5.1 の image-orientation:
 * <angle> は時計回りに回し、flip は回した後で左右に裏返す)
 */
export interface ImageOrientation {
  rot: 0 | 1 | 2 | 3;
  flip?: true;
}
/** 向きを変えない */
export const NO_ORIENTATION: ImageOrientation = { rot: 0 };
/**
 * EXIF の向きの値 (1〜8。TIFF 6.0 Section 8: 0 番目の行・列が、見る画像のどの辺か) を、画像を正しく見せるための向きにする:
 * 1 そのまま、2 左右を裏返す、3 180 度、4 上下を裏返す (180 度 + 左右)、5 転置 (90 度 + 左右)、6 時計回りに 90 度、7 逆の転置 (270 度 + 左右)、
 * 8 時計回りに 270 度
 */
export function exifToOrientation(v: number | undefined): ImageOrientation {
  switch (v) {
    case 2:
      return { rot: 0, flip: true };
    case 3:
      return { rot: 2 };
    case 4:
      return { rot: 2, flip: true };
    case 5:
      return { rot: 1, flip: true };
    case 6:
      return { rot: 1 };
    case 7:
      return { rot: 3, flip: true };
    case 8:
      return { rot: 3 };
    default:
      return NO_ORIENTATION;
  }
}
/** 向きが縦横を入れ替えるか (90 度・270 度) */
export const orientationSwapsAxes = (o: ImageOrientation | undefined): boolean => !!o && o.rot % 2 === 1;
export const sameOrientation = (a: ImageOrientation | undefined, b: ImageOrientation | undefined): boolean => (a?.rot ?? 0) === (b?.rot ?? 0) && !!a?.flip === !!b?.flip;

/** 向きの、原点を中心にした 2 次の行列 [a, b, c, d] (x' = a·x + c·y、y' = b·x + d·y。y は下向き。時計回りの 90 度は (x, y) → (−y, x)) */
function linear(o: ImageOrientation): [number, number, number, number] {
  const R: Array<[number, number, number, number]> = [
    [1, 0, 0, 1],
    [0, 1, -1, 0],
    [-1, 0, 0, -1],
    [0, -1, 1, 0],
  ];
  const [a, b, c, d] = R[o.rot];
  return o.flip ? [-a, b, -c, d] : [a, b, c, d];
}
function fromLinear(m: [number, number, number, number]): ImageOrientation {
  for (const rot of [0, 1, 2, 3] as const)
    for (const flip of [false, true]) {
      const o: ImageOrientation = flip ? { rot, flip: true } : { rot };
      const l = linear(o);
      if (l.every((v, k) => v === m[k])) return o;
    }
  return NO_ORIENTATION;
}
/** 向き a を当ててから b を当てる向き */
export function composeOrientation(a: ImageOrientation, b: ImageOrientation): ImageOrientation {
  const [a1, b1, c1, d1] = linear(a);
  const [a2, b2, c2, d2] = linear(b);
  return fromLinear([a2 * a1 + c2 * b1, b2 * a1 + d2 * b1, a2 * c1 + c2 * d1, b2 * c1 + d2 * d1]);
}
/** 逆の向き */
export function invertOrientation(o: ImageOrientation): ImageOrientation {
  for (const rot of [0, 1, 2, 3] as const)
    for (const flip of [false, true]) {
      const r: ImageOrientation = flip ? { rot, flip: true } : { rot };
      if (sameOrientation(composeOrientation(o, r), NO_ORIENTATION)) return r;
    }
  return NO_ORIENTATION;
}
/**
 * 向き o で置く画像の、元の画像の箱 (0, 0)〜(sw, sh) → 置いた画像の箱 (0, 0)〜(W, H) の行列 [a, b, c, d, e, f]
 * (x' = a·x + c·y + e、y' = b·x + d·y + f。W・H は、縦横を入れ替える向きなら sh・sw)
 */
export function orientationMatrix(o: ImageOrientation, sw: number, sh: number): [number, number, number, number, number, number] {
  const [a, b, c, d] = linear(o);
  // 箱の 4 隅を移した先の最小の座標を、原点に寄せる
  const xs = [0, a * sw, c * sh, a * sw + c * sh];
  const ys = [0, b * sw, d * sh, b * sw + d * sh];
  return [a, b, c, d, -Math.min(...xs), -Math.min(...ys)];
}

/**
 * CSS の image-orientation (CSS Images 3 §5.1: from-image | none | [ <angle> || flip ]) の値を読む。from-image は undefined (画像の
 * メタデータの向き)、none と角度は、元の画素からの向き。角度は 90 度の倍数に丸め (同じだけ離れていれば大きい方。正は時計回り)、
 * 0〜360 度に収める。読めなければ null
 */
export function parseImageOrientation(v: string): ImageOrientation | undefined | null {
  const w = trimCss(v).toLowerCase().split(/[\t\n\f\r ]+/).filter(Boolean);
  if (w.length === 1 && w[0] === 'from-image') return undefined;
  if (w.length === 1 && w[0] === 'none') return NO_ORIENTATION;
  if (!w.length || w.length > 2) return null;
  const flip = w.includes('flip');
  const ang = w.filter((x) => x !== 'flip');
  if (ang.length > 1 || (flip && w.filter((x) => x === 'flip').length > 1)) return null;
  let deg = 0;
  if (ang.length) {
    const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(deg|grad|rad|turn)$/.exec(ang[0]);
    if (!m && ang[0] !== '0') return null;
    const n = m ? parseFloat(m[1]) : 0;
    deg = !m ? 0 : m[2] === 'deg' ? n : m[2] === 'grad' ? n * 0.9 : m[2] === 'rad' ? (n * 180) / Math.PI : n * 360;
    if (!Number.isFinite(deg)) return null;
  }
  const q = (((Math.floor(deg / 90 + 0.5) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  return flip ? { rot: q, flip: true } : { rot: q };
}
