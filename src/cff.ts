/**
 * cff — CFF (Compact Font Format。Adobe Technical Note #5176) の書体を読み、PDF に埋め込む部分書体を作る。
 *
 *  - cffTable: OpenType (sfnt) の 'CFF ' の表を取り出す
 *  - cffGidToCid: CID 方式 (Top DICT に ROS がある) の書体の、字の番号 (GID) から CID への対応 (charset)
 *  - subsetCff: 使う字の字形だけを残した CFF を作る。CID 方式の書体は字の番号 (GID) を詰め、CID は変えない。
 *    名前で引く書体は、使わない字の字形を空にし、字の番号を変えない
 *
 * PDF の CIDFontType0 は、CID 方式の CFF では CID から charset で GID を引く (ISO 32000-2 §9.7.4.2)。
 * CID を変えないので、部分書体でも、元の書体と同じ CID で字を選べる。名前で引く書体は CID = GID なので、字の番号を変えない。
 */
import { CFF_STANDARD_STRINGS, STANDARD_ENCODING } from './psEncodings';
import { msg } from './messages';

/** sfnt の表を取り出す (無ければ undefined) */
export function cffTable(otf: Uint8Array): Uint8Array | undefined {
  if (otf.length < 12) return undefined;
  const v = new DataView(otf.buffer, otf.byteOffset, otf.byteLength);
  const n = v.getUint16(4);
  for (let k = 0; k < n; k++) {
    const p = 12 + k * 16;
    if (p + 16 > otf.length) return undefined;
    const tag = String.fromCharCode(otf[p], otf[p + 1], otf[p + 2], otf[p + 3]);
    if (tag !== 'CFF ') continue;
    const off = v.getUint32(p + 8);
    const len = v.getUint32(p + 12);
    if (off + len > otf.length) return undefined;
    return otf.subarray(off, off + len);
  }
  return undefined;
}

/**
 * INDEX (CFF §5) を読んだもの。項目 k は、CFF の中の offsets[k] から offsets[k + 1] まで。
 * 位置は 1 つの型付き配列に持つ (字の多い書体の CharStrings でも、項目ごとの配列を作らない)
 */
export class Index {
  constructor(
    /** INDEX の始まりと終わり (CFF の中の位置) */
    readonly start: number,
    readonly end: number,
    /** 各項目の始まりの位置と、最後の項目の終わり (項目の数 + 1。項目が無ければ空) */
    readonly offsets: Float64Array,
  ) {}
  /** 項目の数 */
  get count(): number {
    return this.offsets.length ? this.offsets.length - 1 : 0;
  }
  /** 項目 k の [始まり, 終わり] (範囲の外は undefined) */
  item(k: number): [number, number] | undefined {
    return k >= 0 && k < this.count ? [this.offsets[k], this.offsets[k + 1]] : undefined;
  }
  /** 各項目の [始まり, 終わり] の並び (読むたびに作る。項目の少ない INDEX と試験のため) */
  get items(): Array<[number, number]> {
    return Array.from({ length: this.count }, (_, k) => [this.offsets[k], this.offsets[k + 1]] as [number, number]);
  }
}

/** INDEX (CFF §5) の項目の数だけを読む (中身の位置は読まない) */
export function indexCount(b: Uint8Array, at: number): number {
  if (at + 2 > b.length) throw new Error(msg('CFF: INDEX が途中で切れています', 'CFF: INDEX is truncated'));
  return (b[at] << 8) | b[at + 1];
}

/**
 * INDEX (CFF §5) を読む。lenient でなければ、途中で切れた INDEX は Error (部分書体を作るときは元の CFF に戻る)。
 * lenient なら (EPS の中の壊れた書体でも読めるところまで読む) 検査をせず、足りないバイトは 0 とみなす
 */
export function readIndex(b: Uint8Array, at: number, lenient = false): Index {
  if (!lenient && at + 2 > b.length) throw new Error(msg('CFF: INDEX が途中で切れています', 'CFF: INDEX is truncated'));
  const count = ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
  if (count === 0) return new Index(at, at + 2, new Float64Array(0));
  const offSize = b[at + 2] ?? 0;
  if (!lenient && !(offSize >= 1 && offSize <= 4)) throw new Error(msg('CFF: INDEX の offSize が読めません', 'CFF: cannot read the offSize of INDEX'));
  const offAt = at + 3;
  // 位置の表が入りきらない (読むと undefined → NaN になり、下の end の検査を通ってしまう) 壊れた INDEX
  if (!lenient && offAt + (count + 1) * offSize > b.length) throw new Error(msg('CFF: INDEX が途中で切れています', 'CFF: INDEX is truncated'));
  const dataBase = offAt + (count + 1) * offSize - 1;
  const offsets = new Float64Array(count + 1);
  for (let k = 0, p = offAt; k <= count; k++) {
    let x = 0;
    for (let q = 0; q < offSize; q++) x = x * 256 + (b[p++] ?? 0);
    offsets[k] = dataBase + x;
  }
  const end = offsets[count];
  if (!lenient && (!Number.isFinite(end) || end > b.length)) throw new Error(msg('CFF: INDEX が途中で切れています', 'CFF: INDEX is truncated'));
  return new Index(at, end, offsets);
}

/** INDEX を書く (項目の並びから) */
function writeIndex(items: Uint8Array[]): Uint8Array {
  if (!items.length) return new Uint8Array([0, 0]);
  const total = items.reduce((a, it) => a + it.length, 0) + 1;
  const offSize = total < 0x100 ? 1 : total < 0x10000 ? 2 : total < 0x1000000 ? 3 : 4;
  const out = new Uint8Array(3 + (items.length + 1) * offSize + total - 1);
  out[0] = items.length >> 8;
  out[1] = items.length & 0xff;
  out[2] = offSize;
  let off = 1;
  let p = 3;
  const put = (x: number) => {
    for (let q = offSize - 1; q >= 0; q--) out[p + q] = (x >>> (8 * (offSize - 1 - q))) & 0xff;
    p += offSize;
  };
  put(off);
  for (const it of items) {
    off += it.length;
    put(off);
  }
  for (const it of items) {
    out.set(it, p);
    p += it.length;
  }
  return out;
}

/** DICT の 1 項目: 演算子 (12 x は 1200 + x)、数の並び、数の部分の元のバイト列 */
export interface DictEntry {
  op: number;
  nums: number[];
  raw: Uint8Array;
}

/**
 * DICT (CFF §4) を読む (b の start から end まで)。lenient でなければ、読めないバイトは Error。
 * lenient なら (EPS の中の書体) 読めないバイトは 1 バイト読み飛ばす
 */
export function readDict(b: Uint8Array, start: number, end: number, lenient = false): DictEntry[] {
  const out: DictEntry[] = [];
  let nums: number[] = [];
  let numStart = start;
  let p = start;
  while (p < end) {
    const b0 = b[p];
    if (b0 <= 21) {
      let op = b0;
      const opStart = p;
      p++;
      if (b0 === 12) op = 1200 + b[p++];
      out.push({ op, nums, raw: b.subarray(numStart, opStart) });
      nums = [];
      numStart = p;
    } else if (b0 === 28) {
      nums.push((((b[p + 1] << 8) | b[p + 2]) << 16) >> 16);
      p += 3;
    } else if (b0 === 29) {
      nums.push((b[p + 1] << 24) | (b[p + 2] << 16) | (b[p + 3] << 8) | b[p + 4]);
      p += 5;
    } else if (b0 === 30) {
      // 実数 (表 5 の 4 ビットの組。0xf で終わる)
      let s = '';
      p++;
      const nib = '0123456789.EE?-';
      for (let done = false; !done && p < end; p++) {
        for (const n of [b[p] >> 4, b[p] & 15]) {
          if (n === 15) {
            done = true;
            break;
          }
          s += n === 0xc ? 'E-' : nib[n];
        }
      }
      nums.push(parseFloat(s));
    } else if (b0 >= 32 && b0 <= 246) {
      nums.push(b0 - 139);
      p++;
    } else if (b0 >= 247 && b0 <= 250) {
      nums.push((b0 - 247) * 256 + b[p + 1] + 108);
      p += 2;
    } else if (b0 >= 251 && b0 <= 254) {
      nums.push(-(b0 - 251) * 256 - b[p + 1] - 108);
      p += 2;
    } else if (lenient) p++;
    else throw new Error(msg(`CFF: DICT の値 ${b0} が読めません`, `CFF: cannot read the DICT value ${b0}`));
  }
  return out;
}

/** 4 バイトの整数 (29 の形。値によらず長さが同じなので、位置を後から入れられる) */
const int32 = (x: number) => [29, (x >>> 24) & 0xff, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff];

/** DICT を書く。replace にある演算子は、その数の並び (4 バイトの整数) で書き直す */
function writeDict(entries: DictEntry[], replace: Map<number, number[]>): Uint8Array {
  const out: number[] = [];
  for (const e of entries) {
    const r = replace.get(e.op);
    if (r) for (const x of r) out.push(...int32(x));
    else out.push(...e.raw);
    if (e.op >= 1200) out.push(12, e.op - 1200);
    else out.push(e.op);
  }
  return new Uint8Array(out);
}

const get = (d: DictEntry[], op: number) => d.find((e) => e.op === op)?.nums;

/** charset の長さ (バイト) と、GID ごとの SID・CID (GID 0 は 0) */
function readCharset(b: Uint8Array, at: number, nGlyphs: number): { len: number; ids: Uint32Array } {
  const ids = new Uint32Array(nGlyphs);
  const fmt = b[at];
  let p = at + 1;
  let g = 1;
  if (fmt === 0) {
    for (; g < nGlyphs; g++, p += 2) ids[g] = (b[p] << 8) | b[p + 1];
  } else if (fmt === 1 || fmt === 2) {
    while (g < nGlyphs) {
      if (p + (fmt === 1 ? 3 : 4) > b.length) throw new Error(msg('CFF: charset が途中で切れています', 'CFF: charset is truncated'));
      const first = (b[p] << 8) | b[p + 1];
      const nLeft = fmt === 1 ? b[p + 2] : (b[p + 2] << 8) | b[p + 3];
      p += fmt === 1 ? 3 : 4;
      for (let k = 0; k <= nLeft && g < nGlyphs; k++) ids[g++] = first + k;
    }
  } else throw new Error(msg(`CFF: charset の形 ${fmt} が読めません`, `CFF: cannot read charset format ${fmt}`));
  return { len: p - at, ids };
}

/** FDSelect の長さ (バイト) */
function fdSelectLength(b: Uint8Array, at: number, nGlyphs: number): number {
  const fmt = b[at];
  if (fmt === 0) return 1 + nGlyphs;
  if (fmt === 3) return 1 + 2 + 3 * ((b[at + 1] << 8) | b[at + 2]) + 2;
  throw new Error(msg(`CFF: FDSelect の形 ${fmt} が読めません`, `CFF: cannot read FDSelect format ${fmt}`));
}

/**
 * charset (CFF §13) を書く。cids は GID 0 からの CID (GID 0 の .notdef は書かない)。
 * 形 0 (GID ごとに 2 バイト) と形 2 (続く CID の範囲ごとに、最初の CID と続く数で 4 バイト) の短い方 (同じなら形 0)
 */
function writeCharset(cids: number[]): Uint8Array {
  const ranges: Array<[number, number]> = [];
  for (let g = 1; g < cids.length; g++) {
    const last = ranges[ranges.length - 1];
    if (last && cids[g] === last[0] + last[1] + 1 && last[1] < 0xffff) last[1]++;
    else ranges.push([cids[g], 0]);
  }
  if (4 * ranges.length < 2 * (cids.length - 1)) {
    const out = new Uint8Array(1 + 4 * ranges.length);
    out[0] = 2;
    ranges.forEach(([first, nLeft], k) => out.set([first >> 8, first & 0xff, nLeft >> 8, nLeft & 0xff], 1 + 4 * k));
    return out;
  }
  const out = new Uint8Array(1 + 2 * (cids.length - 1));
  for (let g = 1; g < cids.length; g++) out.set([cids[g] >> 8, cids[g] & 0xff], 2 * g - 1);
  return out;
}

/**
 * FDSelect (CFF §19) を書く。fdOf は GID ごとの FD の番号。
 * 形 3 (FD の同じ GID の範囲ごとに、最初の GID (2 バイト) と FD (1 バイト)、終わりに字の数) と形 0 (GID ごとに 1 バイト) の短い方 (同じなら形 3)
 */
function writeFdSelect(fdOf: number[]): Uint8Array {
  const starts: number[] = [];
  for (let g = 0; g < fdOf.length; g++) if (g === 0 || fdOf[g] !== fdOf[g - 1]) starts.push(g);
  if (5 + 3 * starts.length > 1 + fdOf.length) return Uint8Array.of(0, ...fdOf);
  const out = new Uint8Array(5 + 3 * starts.length);
  out.set([3, starts.length >> 8, starts.length & 0xff]);
  starts.forEach((g, k) => out.set([g >> 8, g & 0xff, fdOf[g]], 3 + 3 * k));
  out.set([fdOf.length >> 8, fdOf.length & 0xff], 3 + 3 * starts.length);
  return out;
}

/** Encoding の長さ (バイト。名前の書体の独自の Encoding) */
function encodingLength(b: Uint8Array, at: number): number {
  const fmt = b[at] & 0x7f;
  let len = fmt === 0 ? 2 + b[at + 1] : fmt === 1 ? 2 + 2 * b[at + 1] : NaN;
  if (Number.isNaN(len)) throw new Error(msg(`CFF: Encoding の形 ${fmt} が読めません`, `CFF: cannot read Encoding format ${fmt}`));
  if (b[at] & 0x80) len += 1 + 3 * b[at + len];
  return len;
}

interface Parsed {
  hdrSize: number;
  name: Index;
  top: DictEntry[];
  strings: Index;
  gsubrs: Index;
  charStrings: Index;
  cidKeyed: boolean;
}

/** 頭・Name INDEX・Top DICT・String INDEX・Global Subrs INDEX と、CharStrings INDEX の位置 (CFF §6〜§9・§16) */
function parseHead(b: Uint8Array): Omit<Parsed, 'charStrings'> & { charStringsAt: number } {
  if (b.length < 4 || b[0] !== 1) throw new Error(msg('CFF: バージョン 1 の CFF ではありません', 'CFF: not a version 1 CFF'));
  const hdrSize = b[2];
  const name = readIndex(b, hdrSize);
  const topIdx = readIndex(b, name.end);
  if (name.count !== 1 || topIdx.count !== 1) throw new Error(msg('CFF: フォントが 1 つではありません', 'CFF: the font set does not hold exactly one font'));
  const top = readDict(b, topIdx.offsets[0], topIdx.offsets[1]);
  const strings = readIndex(b, topIdx.end);
  const gsubrs = readIndex(b, strings.end);
  const cs = get(top, 17);
  if (!cs) throw new Error(msg('CFF: CharStrings がありません', 'CFF: no CharStrings'));
  return { hdrSize, name, top, strings, gsubrs, charStringsAt: cs[0], cidKeyed: !!get(top, 1230) };
}

function parse(b: Uint8Array): Parsed {
  const h = parseHead(b);
  return { ...h, charStrings: readIndex(b, h.charStringsAt) };
}

/** 字形 (CharStrings INDEX の各項目) の並び (試験・点検用) */
export function cffCharStrings(cff: Uint8Array): Uint8Array[] {
  const cs = parse(cff).charStrings;
  return Array.from({ length: cs.count }, (_, k) => cff.slice(cs.offsets[k], cs.offsets[k + 1]));
}

/** CID 方式の CFF の、GID から CID への対応。CID 方式でなければ undefined (CID = GID。ISO 32000-2 §9.7.4.2) */
export function cffGidToCid(cff: Uint8Array): Uint32Array | undefined {
  // 字の数 (CharStrings INDEX の項目の数) だけが要るので、項目の位置は読まない
  const p = parseHead(cff);
  if (!p.cidKeyed) return undefined;
  const cs = get(p.top, 15)?.[0] ?? 0;
  const n = indexCount(cff, p.charStringsAt);
  // CID 方式の書体の charset は、定義済みの charset (0〜2) ではなく、書体の中の表
  if (cs <= 2) return Uint32Array.from({ length: n }, (_, g) => g);
  return readCharset(cff, cs, n).ids;
}

/**
 * 字形の命令 (Type 2) の endchar が 4 引数 (seac: 標準の符号で部品の字を合成する。Type 2 付録 C) なら、その [bchar, achar] を返す。
 * 数と hintmask の長さだけを追い、callsubr・callgsubr は追わない (スタックを空にして続ける。部品を subr から渡す字は見つけない)
 */
function seacComponents(cs: Uint8Array): number[] {
  const st: number[] = [];
  let stems = 0;
  for (let i = 0; i < cs.length; ) {
    const b0 = cs[i++];
    if (b0 >= 32 || b0 === 28) {
      if (b0 === 28) {
        st.push(((cs[i] << 24) | (cs[i + 1] << 16)) >> 16);
        i += 2;
      } else if (b0 <= 246) st.push(b0 - 139);
      else if (b0 <= 250) st.push((b0 - 247) * 256 + cs[i++] + 108);
      else if (b0 <= 254) st.push(-(b0 - 251) * 256 - cs[i++] - 108);
      else {
        st.push(((cs[i] << 24) | (cs[i + 1] << 16) | (cs[i + 2] << 8) | cs[i + 3]) / 65536);
        i += 4;
      }
      continue;
    }
    switch (b0) {
      case 1: // hstem
      case 3: // vstem
      case 18: // hstemhm
      case 23: // vstemhm
        stems += st.length >> 1;
        st.length = 0;
        break;
      case 19: // hintmask
      case 20: // cntrmask
        stems += st.length >> 1;
        st.length = 0;
        i += (stems + 7) >> 3;
        break;
      case 14: // endchar
        return st.length >= 4 ? st.slice(-2).map((v) => Math.round(v)) : [];
      case 12: // escape
        i++;
        st.length = 0;
        break;
      default:
        st.length = 0;
    }
  }
  return [];
}

/** FDSelect (CFF §19。形 0・3) から、GID → FD の番号を引く関数 */
function fdSelectReader(fs: Uint8Array, nGlyphs: number): (gid: number) => number {
  if (fs[0] === 0) return (g) => fs[1 + g] ?? 0;
  const nRanges = (fs[1] << 8) | fs[2];
  const firsts: number[] = [];
  const fdOf: number[] = [];
  for (let k = 0; k < nRanges; k++) {
    firsts.push((fs[3 + k * 3] << 8) | fs[4 + k * 3]);
    fdOf.push(fs[5 + k * 3]);
  }
  return (g) => {
    if (g >= nGlyphs) return 0;
    // 範囲の始まりの GID は昇順 (§19)。g 以下で最も大きい始まりの範囲
    let lo = 0;
    let hi = firsts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (firsts[mid] <= g) lo = mid;
      else hi = mid - 1;
    }
    return fdOf[lo] ?? 0;
  };
}

/** 字形の部品のバイアス (Type 2 §4.7: 部品の数が 1240 未満は 107、33900 未満は 1131、ほかは 32768) */
const subrBias = (count: number) => (count < 1240 ? 107 : count < 33900 ? 1131 : 32768);
/** 字形の部品の呼び出しの入れ子の上限 (Type 2 付録 B の subr nesting, max: 10) */
const SUBR_NEST = 10;
/** 部品を追うときに読む命令のバイトの合計の上限 (これを超える書体は、追わずに全部の部品を写す) */
const SUBR_TRACE_BYTES = 64 * 1024 * 1024;

/**
 * 字形 (glyphs。Type 2 の charstring) から呼ばれる字形の部品の番号 (大域の Subrs と、FD ごとの局所の Subrs)。
 * 命令を前から読み、callsubr (10)・callgsubr (29) の番号 (スタックの上の数 + バイアス) の部品を、その場で読み進める
 * (hintmask・cntrmask の後ろのバイトの数は、それまでの stem の数で決まり、stem は部品の中でも宣言できるので、呼んだ所で続けて読む。Type 2 §4.3)。
 * 部品の番号が追えない字形 (算術・保存の命令 (12 の後ろの 3〜30) を使う・スタックが空の呼び出し・範囲の外の番号・入れ子が深すぎる・
 * 読む量が多すぎる) があれば undefined (呼ぶ側は全部の部品を写す)。根拠: Adobe TN 5177 (Type 2 Charstring Format) §3.2・§4.3・§4.7
 */
function usedSubrs(cff: Uint8Array, glyphs: Uint8Array[], gsubrs: Index, locals: Array<Index | undefined>, fdOf: (gid: number) => number): { global: Set<number>; local: Array<Set<number>> } | undefined {
  const global = new Set<number>();
  const local = locals.map(() => new Set<number>());
  const gBias = subrBias(gsubrs.count);
  let budget = SUBR_TRACE_BYTES;
  class Untraceable extends Error {}
  for (let g = 0; g < glyphs.length; g++) {
    const cs = glyphs[g];
    // 空にした字形 (endchar だけ) は読まない
    if (cs.length === 1 && cs[0] === 14) continue;
    const fd = locals.length > 1 ? fdOf(g) : 0;
    const lsub = locals[fd];
    const lBias = lsub ? subrBias(lsub.count) : 0;
    const st: number[] = [];
    let stems = 0;
    let ended = false;
    const run = (b: Uint8Array, from: number, to: number, depth: number) => {
      if (depth > SUBR_NEST) throw new Untraceable();
      if ((budget -= to - from) < 0) throw new Untraceable();
      for (let i = from; i < to && !ended; ) {
        const b0 = b[i++];
        if (b0 >= 32 || b0 === 28) {
          if (b0 === 28) {
            st.push(((b[i] << 24) | (b[i + 1] << 16)) >> 16);
            i += 2;
          } else if (b0 <= 246) st.push(b0 - 139);
          else if (b0 <= 250) st.push((b0 - 247) * 256 + b[i++] + 108);
          else if (b0 <= 254) st.push(-(b0 - 251) * 256 - b[i++] - 108);
          else {
            // 16.16 の固定小数点 (部品の番号には使わない)
            st.push(((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) / 65536);
            i += 4;
          }
          continue;
        }
        switch (b0) {
          case 1: // hstem
          case 3: // vstem
          case 18: // hstemhm
          case 23: // vstemhm
            stems += st.length >> 1;
            st.length = 0;
            break;
          case 19: // hintmask
          case 20: // cntrmask
            // 前に数があれば、vstem を省いた形 (§4.3)
            stems += st.length >> 1;
            st.length = 0;
            i += (stems + 7) >> 3;
            break;
          case 10: // callsubr
          case 29: {
            // callgsubr
            const idx = st.pop();
            const sub = b0 === 10 ? lsub : gsubrs;
            if (idx === undefined || !sub || !Number.isInteger(idx)) throw new Untraceable();
            const k = idx + (b0 === 10 ? lBias : gBias);
            if (!(k >= 0 && k < sub.count)) throw new Untraceable();
            (b0 === 10 ? local[fd] : global).add(k);
            run(cff, sub.offsets[k], sub.offsets[k + 1], depth + 1);
            break;
          }
          case 11: // return
            return;
          case 14: // endchar
            ended = true;
            return;
          case 12: {
            const b1 = b[i++];
            // flex (34〜37) のほかの 12 の命令は、算術・保存の命令 (部品の番号を作れる) と、使われない予約
            if (b1 < 34 || b1 > 37) throw new Untraceable();
            st.length = 0;
            break;
          }
          default:
            st.length = 0;
        }
      }
    };
    try {
      run(cs, 0, cs.length, 0);
    } catch (e) {
      if (e instanceof Untraceable) return undefined;
      throw e;
    }
  }
  return { global, local };
}

/** return (11) だけの字形の部品 (使わない部品に、どれも同じものを置く) */
const RETURN_ONLY = new Uint8Array([11]);
/** endchar (14) だけの字形 (使わない字形に、どれも同じものを置く) */
const ENDCHAR_ONLY = new Uint8Array([14]);

/** 字形の部品の INDEX を、使う部品 (used) のほかを return (11) だけにして書き直す (数と番号はそのまま) */
function pruneSubrs(cff: Uint8Array, ix: Index, used: Set<number>): Uint8Array {
  return writeIndex(Array.from({ length: ix.count }, (_, k) => (used.has(k) ? cff.subarray(ix.offsets[k], ix.offsets[k + 1]) : RETURN_ONLY)));
}

/** 非 CID の書体の、字の名前 → GID (charset の SID から。ISOAdobe (0) は GID = SID) */
function glyphNames(p: Parsed, cff: Uint8Array): Map<string, number> {
  const out = new Map<string, number>();
  const n = p.charStrings.count;
  const cs = get(p.top, 15)?.[0] ?? 0;
  if (cs === 1 || cs === 2) return out; // Expert の charset は持たない
  const sids = cs === 0 ? Uint32Array.from({ length: n }, (_, g) => g) : readCharset(cff, cs, n).ids;
  const name = (sid: number) => (sid < CFF_STANDARD_STRINGS.length ? CFF_STANDARD_STRINGS[sid] : new TextDecoder('latin1').decode(cff.subarray(...(p.strings.item(sid - CFF_STANDARD_STRINGS.length) ?? [0, 0]))));
  for (let g = 0; g < n; g++) if (!out.has(name(sids[g]))) out.set(name(sids[g]), g);
  return out;
}

/**
 * 使う字 (元の書体の GID の集合) の字形だけを残した CFF を作る。GID 0 (.notdef) は残す。
 *  - CID 方式の書体: CharStrings を .notdef と残す字形だけにし (元の GID の順)、charset (新しい GID → 元の CID) と FDSelect を書き直し、
 *    残す字形の使わない FD (FDArray の項目と、その Private DICT・局所の Subrs) を除く。CID は元の書体と同じ。
 *  - 名前で引く書体 (と、charset・FDSelect を書き直せない CID 方式の書体): 使わない字の字形を空 (endchar だけ) にし、字の番号・charset・
 *    FDSelect・Encoding はそのまま写す。字の番号と CID は元の書体と同じ。
 * 字形の部品 (Subrs) は、残す字形から呼ばれるものだけを残し、ほかは return だけにする (部品の数と番号は同じ。usedSubrs)。
 * endchar の 4 引数 (seac: 標準の符号で部品の字を合成する) で参照される字も残す (非 CID の書体。部品を subr から渡す字は除く)。
 * rewrite を渡すと、残す字形 (0 のほか) の CharString を、その返す値に置き換える (undefined なら元のまま。可変フォントの実体の、輪郭の重なりの除去)
 */
export function subsetCff(cff: Uint8Array, keep: Set<number>, rewrite?: (gid: number, cs: Uint8Array) => Uint8Array | undefined): Uint8Array {
  const p = parse(cff);
  if ((get(p.top, 1206)?.[0] ?? 2) !== 2) throw new Error(msg('CFF: Type 2 の字形ではありません', 'CFF: not Type 2 charstrings'));
  if (get(p.top, 1220)) throw new Error(msg('CFF: SyntheticBase のフォントは扱いません', 'CFF: SyntheticBase fonts are not supported'));
  const n = p.charStrings.count;
  const raw = (a: number, z: number) => cff.subarray(a, z);
  const csOff = p.charStrings.offsets;
  const keepAll = new Set(keep);
  if (!p.cidKeyed) {
    const names = glyphNames(p, cff);
    const queue = [...keep];
    while (queue.length) {
      const g = queue.pop()!;
      if (!(g >= 0 && g < n)) continue;
      for (const code of seacComponents(raw(csOff[g], csOff[g + 1]))) {
        const gid = names.get(STANDARD_ENCODING[code] ?? '');
        if (gid !== undefined && !keepAll.has(gid)) {
          keepAll.add(gid);
          queue.push(gid);
        }
      }
    }
  }
  // 写すだけの表 (元の位置と長さ)
  const charsetAt = get(p.top, 15)?.[0] ?? 0;
  let charset = charsetAt > 2 ? raw(charsetAt, charsetAt + readCharset(cff, charsetAt, n).len) : undefined;
  const encAt = get(p.top, 16)?.[0] ?? 0;
  const encoding = encAt > 1 ? raw(encAt, encAt + encodingLength(cff, encAt)) : undefined;
  const fdSelAt = get(p.top, 1237)?.[0];
  let fdSelect = fdSelAt !== undefined ? raw(fdSelAt, fdSelAt + fdSelectLength(cff, fdSelAt, n)) : undefined;

  // Private DICT と、その局所の Subrs (Private DICT の始まりからの位置)
  type Priv = { dict: DictEntry[]; subrs?: Uint8Array; subrIndex?: Index };
  const readPrivate = (d: DictEntry[]): Priv | undefined => {
    const pr = get(d, 18);
    if (!pr) return undefined;
    const [size, at] = pr;
    const dict = readDict(cff, at, at + size);
    const so = get(dict, 19)?.[0];
    if (so === undefined) return { dict };
    const ix = readIndex(cff, at + so);
    return { dict, subrs: raw(ix.start, ix.end), subrIndex: ix };
  };
  const fdArrayAt = get(p.top, 1236)?.[0];
  let fds = fdArrayAt !== undefined ? readIndex(cff, fdArrayAt).items.map(([a, z]) => readDict(cff, a, z)) : undefined;
  let fdPrivs = fds?.map(readPrivate);
  const topPriv = fds ? undefined : readPrivate(p.top);
  let gsubrs = raw(p.gsubrs.start, p.gsubrs.end);
  const fdOfOrig = fds && fdSelect ? fdSelectReader(fdSelect, n) : () => 0;

  // CID 方式の書体は、字の番号 (GID) を詰める: CharStrings には .notdef と残す字形だけを、元の GID の順に置き、
  // charset (CFF §13) に新しい GID → 元の CID を書き、FDSelect (§19) も新しい GID で書き直す。PDF の CIDFontType0 は、
  // CID 方式の CFF の字形を CID から charset で引く (ISO 32000-1 §9.7.4.2。CIDToGIDMap は CIDFontType2 だけ) ので、
  // 本文の符号・W・ToUnicode (CID で書く) は変えなくてよい。名前で引く書体 (CID は GID と同じ) は、GID を変えない。
  // charset が書体の中の表でない・FDArray か FDSelect が無い・FDSelect が FDArray の外を指す書体は、詰めない
  let gids: number[] | undefined;
  if (p.cidKeyed && charsetAt > 2 && fds && fdSelect) {
    const kept = [0, ...[...keepAll].filter((g) => Number.isInteger(g) && g > 0 && g < n).sort((x, y) => x - y)];
    if (kept.every((g) => fdOfOrig(g) < fds!.length)) gids = kept;
  }
  const glyphOf = (g: number) => {
    const cs = raw(csOff[g], csOff[g + 1]);
    return g === 0 ? cs : ((rewrite && rewrite(g, cs)) ?? cs);
  };
  const glyphs = gids ? gids.map(glyphOf) : Array.from({ length: n }, (_, g) => (g !== 0 && !keepAll.has(g) ? ENDCHAR_ONLY : glyphOf(g)));

  // 字形の部品 (Subrs) は、残す字形から呼ばれるものだけを残し、ほかは return だけにする (番号を変えないので、字形の命令の
  // callsubr・callgsubr の番号とバイアスはそのまま。Type 2 §4.7 のバイアスは部品の数で決まる)。呼ばれる部品が追えない字形
  // (部品の番号を算術の命令で作るなど) があれば、前のとおり全部写す
  const fdOfGlyph = gids ? (k: number) => fdOfOrig(gids![k]) : fdOfOrig;
  const used = usedSubrs(cff, glyphs, p.gsubrs, fds ? fdPrivs!.map((pv) => pv?.subrIndex) : [topPriv?.subrIndex], fdOfGlyph);
  if (used) {
    gsubrs = pruneSubrs(cff, p.gsubrs, used.global);
    for (const [k, pv] of (fds ? fdPrivs! : [topPriv]).entries()) {
      if (!pv?.subrIndex) continue;
      // 残す字形から 1 つも呼ばれない局所の Subrs (残す字形の無い FD と、字形はあるが局所の部品を呼ばない FD) は、INDEX ごと書かず、
      // Private DICT の Subrs (演算子 19) も外す (Subrs は無くてよい: Adobe TN 5176 §15・Type 2 §4.7。呼ばれないので描画は同じ)。
      // 前は、項目を全部 return だけにした INDEX を写し、項目の数ぶんの位置の表が残った (CID の書体は FD が多く、1 つの書体で 75KB ほど)
      if (!used.local[k]?.size) {
        pv.dict = pv.dict.filter((e) => e.op !== 19);
        delete pv.subrs;
        delete pv.subrIndex;
      } else pv.subrs = pruneSubrs(cff, pv.subrIndex, used.local[k]);
    }
  }

  if (gids) {
    // 残す字形の使う FD だけを、元の順に残し (FDArray と、その Private DICT・局所の Subrs)、FDSelect の FD の番号を付け直す
    const fdOld = gids.map(fdOfOrig);
    const keptFds = [...new Set(fdOld)].sort((x, y) => x - y);
    const fdNew = new Map(keptFds.map((f, k) => [f, k]));
    fds = keptFds.map((f) => fds![f]);
    fdPrivs = keptFds.map((f) => fdPrivs![f]);
    const ids = readCharset(cff, charsetAt, n).ids;
    charset = writeCharset(gids.map((g) => ids[g]));
    fdSelect = writeFdSelect(fdOld.map((f) => fdNew.get(f)!));
  }

  const privBytes = (pv: Priv) => writeDict(pv.dict, pv.subrs ? new Map([[19, [0]]]) : new Map());
  const charStrings = writeIndex(glyphs);
  const head = raw(0, p.hdrSize);
  const nameIdx = raw(p.name.start, p.name.end);
  const strings = raw(p.strings.start, p.strings.end);

  // 位置を決める: Top DICT の長さは、位置を 4 バイトの整数で書くので、値によらず決まる
  const topReplace = (pos: Record<string, number>) => {
    const m = new Map<number, number[]>();
    if (charset) m.set(15, [pos.charset]);
    if (encoding) m.set(16, [pos.encoding]);
    m.set(17, [pos.charStrings]);
    if (fdSelect) m.set(1237, [pos.fdSelect]);
    if (fds) m.set(1236, [pos.fdArray]);
    if (topPriv) m.set(18, [privBytes(topPriv).length, pos.priv0]);
    return m;
  };
  const topLen = writeIndex([writeDict(p.top, topReplace({ charset: 0, encoding: 0, charStrings: 0, fdSelect: 0, fdArray: 0, priv0: 0 }))]).length;
  let at = head.length + nameIdx.length + topLen + strings.length + gsubrs.length;
  const pos: Record<string, number> = {};
  const place = (key: string, len: number) => {
    pos[key] = at;
    at += len;
  };
  if (encoding) place('encoding', encoding.length);
  if (charset) place('charset', charset.length);
  if (fdSelect) place('fdSelect', fdSelect.length);
  place('charStrings', charStrings.length);
  // FDArray: 各 FD の Private の位置が決まってから書く (FD DICT の長さは位置によらない)
  const privs = fds ? fdPrivs! : topPriv ? [topPriv] : [];
  const fdArrayLen = fds ? writeIndex(fds.map((d, k) => writeDict(d, fdPrivs![k] ? new Map([[18, [0, 0]]]) : new Map()))).length : 0;
  if (fds) place('fdArray', fdArrayLen);
  const privPos: number[] = [];
  for (const pv of privs) {
    if (!pv) {
      privPos.push(0);
      continue;
    }
    privPos.push(at);
    at += privBytes(pv).length + (pv.subrs?.length ?? 0);
  }
  pos.priv0 = privPos[0] ?? 0;

  const parts: Uint8Array[] = [head, nameIdx, writeIndex([writeDict(p.top, topReplace(pos))]), strings, gsubrs];
  if (encoding) parts.push(encoding);
  if (charset) parts.push(charset);
  if (fdSelect) parts.push(fdSelect);
  parts.push(charStrings);
  if (fds) parts.push(writeIndex(fds.map((d, k) => (fdPrivs![k] ? writeDict(d, new Map([[18, [privBytes(fdPrivs![k]!).length, privPos[k]]]])) : writeDict(d, new Map())))));
  for (const pv of privs) {
    if (!pv) continue;
    const pb = pv.subrs ? writeDict(pv.dict, new Map([[19, [privBytes(pv).length]]])) : privBytes(pv);
    parts.push(pb);
    if (pv.subrs) parts.push(pv.subrs);
  }
  const out = new Uint8Array(parts.reduce((a, x) => a + x.length, 0));
  let q = 0;
  for (const x of parts) {
    out.set(x, q);
    q += x.length;
  }
  if (q !== at) throw new Error(msg('CFF: サブセットフォントの長さが合いません', 'CFF: the length of the subset font does not match'));
  return out;
}
