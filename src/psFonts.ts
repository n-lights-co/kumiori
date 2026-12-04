/**
 * psFonts — PostScript の書体の字の形 (埋め込まれた書体)。
 *
 *  - Type 1 の字形の命令 (charstring): Adobe Type 1 Font Format (以下 T1) の第 6 章の命令、第 7 章の暗号化、
 *    第 8 章の flex (OtherSubrs 0〜2) と字形の切り替え (OtherSubrs 3)。OtherSubrs は T1 §6.4 callothersubr にある
 *    「同じ働きをする組み込みの機能」として持つ (書体の中の OtherSubrs の PostScript は実行しない)。字形の切り替えは常に行える扱い
 *  - eexec の暗号を解くフィルタ (T1 §7.2・PLRM §8.2 eexec)
 *  - CIDFontType 0 の字形の位置の表 (PLRM §5.11.3 Type 0 CIDFonts: CIDMapOffset・FDBytes・GDBytes・SubrMapOffset など)
 *  - CMap (PLRM §5.11.4): 符号の範囲と CID の対応
 * ヒント (hstem・vstem など) は字の形を変えないので読み捨てる。
 */
import type { ByteSource } from './psFilters';

// ───────────────────────── 暗号 (T1 第 7 章) ─────────────────────────

const C1 = 52845;
const C2 = 22719;

/** 字形の命令の暗号を解く (鍵 4330。先頭の lenIV バイトを捨てる。lenIV が負なら暗号なし。T1 §7.3) */
export function decryptCharstring(b: Uint8Array, lenIV: number): Uint8Array {
  if (lenIV < 0) return b;
  let r = 4330;
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    out[i] = c ^ (r >> 8);
    r = ((c + r) * C1 + C2) & 0xffff;
  }
  return out.subarray(Math.min(lenIV, out.length));
}

const isHex = (c: number) => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
const hexVal = (c: number) => (c <= 0x39 ? c - 0x30 : c <= 0x46 ? c - 55 : c - 87);

/**
 * eexec の暗号を解くデータの元 (鍵 55665、先頭の 4 バイトを捨てる。T1 §7.2)。
 * 最初の 4 バイトがすべて 16 進の字なら 16 進の形として読む (空白は読み飛ばす)
 */
export function eexecSource(src: ByteSource): ByteSource {
  let r = 55665;
  let hex: boolean | undefined;
  const head: number[] = [];
  let skipped = 0;
  const raw = (): number => {
    if (hex === undefined) {
      // 先頭の空白は読み飛ばす (T1 §7.2: 最初の暗号のバイトは空白ではない)
      let c = src.read();
      while (c === 32 || c === 9 || c === 10 || c === 13) c = src.read();
      head.push(c);
      for (let k = 0; k < 3; k++) head.push(src.read());
      hex = head.every((x) => x >= 0 && isHex(x));
    }
    if (!hex) return head.length ? head.shift()! : src.read();
    // 16 進: 2 字で 1 バイト。空白は読み飛ばす
    const nib = (): number => {
      for (;;) {
        const c = head.length ? head.shift()! : src.read();
        if (c < 0) return -1;
        if (isHex(c)) return hexVal(c);
        if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 0) continue;
        return -1;
      }
    };
    const a = nib();
    if (a < 0) return -1;
    const b2 = nib();
    if (b2 < 0) return -1;
    return a * 16 + b2;
  };
  const dec = (): number => {
    const c = raw();
    if (c < 0) return -1;
    const p = c ^ (r >> 8);
    r = ((c + r) * C1 + C2) & 0xffff;
    return p;
  };
  return {
    read() {
      while (skipped < 4) {
        if (dec() < 0) return -1;
        skipped++;
      }
      return dec();
    },
  };
}

// Type 1 の字形の命令 (T1 第 6 章) は type1Charstring.ts (CFF の CharstringType 1 の字形にも使うので、EPS の処理と分けて静的に読めるようにした)
export { runType1Charstring, type CharstringContext, type Glyph } from './type1Charstring';

// ───────────────────────── CMap (PLRM §5.11.4) ─────────────────────────

export interface CMapData {
  /** 符号の範囲 (バイト数ごと) */
  space: Array<{ lo: number[]; hi: number[] }>;
  /** 範囲の対応: 符号 lo〜hi (同じバイト数) → cid + (符号 − lo) */
  ranges: Array<{ n: number; lo: number; hi: number; cid: number }>;
  /** 1 字の対応 */
  chars: Map<string, number>;
  wmode: number;
}

export function newCMap(): CMapData {
  return { space: [], ranges: [], chars: new Map(), wmode: 0 };
}

/** Identity-H・Identity-V (2 バイトの符号をそのまま CID にする) */
export function identityCMap(wmode = 0): CMapData {
  return { space: [{ lo: [0, 0], hi: [255, 255] }], ranges: [{ n: 2, lo: 0, hi: 0xffff, cid: 0 }], chars: new Map(), wmode };
}

/** 文字列を符号に区切り、CID にする (符号の範囲に合う一番短いバイト数で区切る) */
export function decodeCMap(cm: CMapData, b: Uint8Array): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < b.length) {
    let n = 0;
    for (let len = 1; len <= 4 && !n; len++) {
      if (i + len > b.length) break;
      for (const r of cm.space) {
        if (r.lo.length !== len) continue;
        let ok = true;
        for (let k = 0; k < len && ok; k++) ok = b[i + k] >= r.lo[k] && b[i + k] <= r.hi[k];
        if (ok) {
          n = len;
          break;
        }
      }
    }
    // 範囲に当たらないとき: 最初の codespacerange の長さ (空なら 1 バイト) で進む。0 だと止まらなくなる
    if (!n) n = Math.max(1, Math.min(cm.space[0]?.lo.length || 1, b.length - i));
    let code = 0;
    for (let k = 0; k < n; k++) code = code * 256 + b[i + k];
    const key = `${n}:${code}`;
    let cid = cm.chars.get(key);
    if (cid === undefined) {
      for (const r of cm.ranges)
        if (r.n === n && code >= r.lo && code <= r.hi) {
          cid = r.cid + code - r.lo;
          break;
        }
    }
    out.push(cid ?? 0);
    i += n;
  }
  return out;
}
