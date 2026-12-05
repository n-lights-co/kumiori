import { describe, expect, it } from 'vitest';
import { cffCharStrings, cffGidToCid, cffTable, readDict, readIndex, subsetCff } from '../src/cff';

/** INDEX (Technical Note #5176 §5。offSize 1) */
const index = (items: number[][]) => {
  if (!items.length) return [0, 0];
  const offs = [1];
  for (const it of items) offs.push(offs[offs.length - 1] + it.length);
  return [items.length >> 8, items.length & 0xff, 1, ...offs, ...items.flat()];
};
const int32 = (x: number) => [29, (x >>> 24) & 0xff, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff];
const small = (x: number) => [x + 139];

/**
 * CID 方式の小さな CFF: 字 4 つ (GID 0〜3)、GID 1〜3 の CID は 5・9・2。FD 1 つ、Private DICT に defaultWidthX と局所の Subrs
 */
function makeCidCff() {
  const header = [1, 0, 4, 1];
  const name = index([[...'T'].map((c) => c.charCodeAt(0))]);
  const strings = index([[...'Adobe'].map((c) => c.charCodeAt(0)), [...'Identity'].map((c) => c.charCodeAt(0))]);
  const gsubrs = index([]);
  const glyphs = [0, 1, 2, 3].map((g) => [...small(g), ...small(0), 21, 14]); // rmoveto endchar
  const charset = [0, 0, 5, 0, 9, 0, 2];
  const fdSelect = [0, 0, 0, 0, 0];
  const charStrings = index(glyphs);
  const subrs = index([[11]]);
  const priv = (subrsOff: number) => [248, 136, 20, ...int32(subrsOff), 19]; // defaultWidthX 500, Subrs
  const privLen = priv(0).length;
  // Top DICT: ROS (SID 391 = Adobe, 392 = Identity, 0)、CIDCount、charset、FDSelect、CharStrings、FDArray
  const top = (o: Record<string, number>) => [...int32(391), ...int32(392), ...small(0), 12, 30, ...int32(10), 12, 34, ...int32(o.charset), 15, ...int32(o.fdSelect), 12, 37, ...int32(o.charStrings), 17, ...int32(o.fdArray), 12, 36];
  const fd = (o: Record<string, number>) => [...int32(privLen), ...int32(o.priv), 18];
  const topLen = index([top({ charset: 0, fdSelect: 0, charStrings: 0, fdArray: 0 })]).length;
  let at = header.length + name.length + topLen + strings.length + gsubrs.length;
  const o: Record<string, number> = {};
  o.charset = at;
  at += charset.length;
  o.fdSelect = at;
  at += fdSelect.length;
  o.charStrings = at;
  at += charStrings.length;
  o.fdArray = at;
  at += index([fd({ priv: 0 })]).length;
  o.priv = at;
  return new Uint8Array([...header, ...name, ...index([top(o)]), ...strings, ...gsubrs, ...charset, ...fdSelect, ...charStrings, ...index([fd(o)]), ...priv(privLen), ...subrs]);
}

describe('CFF の部分書体 (cff.ts)', () => {
  it('CID 方式の CFF の GID → CID は charset から (ISO 32000-2 §9.7.4.2)', () => {
    expect(Array.from(cffGidToCid(makeCidCff())!)).toEqual([0, 5, 9, 2]);
  });
  it('CID 方式: 使う字の字形だけを、字の番号を詰めて残し、CID (charset)・Private DICT は保つ。残す字形が局所の部品を呼ばなければ、局所の Subrs は書かない', () => {
    const src = makeCidCff();
    const out = subsetCff(src, new Set([2]));
    // 新しい GID 1 は、元の GID 2 (CID 9)
    expect(Array.from(cffGidToCid(out)!)).toEqual([0, 9]);
    const before = cffCharStrings(src);
    const after = cffCharStrings(out);
    expect(after.length).toBe(2);
    expect(Array.from(after[0])).toEqual(Array.from(before[0])); // .notdef は残す
    expect(Array.from(after[1])).toEqual(Array.from(before[2]));
    // 残す字形 (GID 2) は局所の部品を呼ばないので、Private DICT (defaultWidthX 500) だけで終わり、Subrs (演算子 19) と局所の Subrs の INDEX は無い
    // (前は、項目を return だけにした局所の Subrs を写していた。Subrs は無くてよい: Adobe TN 5176 §15)
    expect(Array.from(out.slice(-3))).toEqual([248, 136, 20]);
    // 部分書体を、全部の字で、もう一度部分書体にしても同じ
    expect(Array.from(subsetCff(out, new Set([1])))).toEqual(Array.from(out));
  });
  it('OpenType (sfnt) の表の一覧から CFF の表を取り出す', () => {
    const cff = makeCidCff();
    const sfnt = new Uint8Array(12 + 16 + cff.length);
    const v = new DataView(sfnt.buffer);
    sfnt.set([0x4f, 0x54, 0x54, 0x4f]); // OTTO
    v.setUint16(4, 1);
    sfnt.set([0x43, 0x46, 0x46, 0x20], 12); // 'CFF '
    v.setUint32(20, 28);
    v.setUint32(24, cff.length);
    sfnt.set(cff, 28);
    expect(Array.from(cffTable(sfnt)!)).toEqual(Array.from(cff));
  });
});

/**
 * CID 方式の CFF (FD 1 つ) を、字形・大域の Subrs・局所の Subrs を渡して作る (charset は CID = GID)
 */
function makeCffWith(glyphs: number[][], gsubrItems: number[][], subrItems: number[][]) {
  const header = [1, 0, 4, 1];
  const name = index([[...'T'].map((c) => c.charCodeAt(0))]);
  const strings = index([[...'Adobe'].map((c) => c.charCodeAt(0)), [...'Identity'].map((c) => c.charCodeAt(0))]);
  const gsubrs = index(gsubrItems);
  const charset = [2, 0, 1, 0, glyphs.length - 2];
  const fdSelect = [0, ...glyphs.map(() => 0)];
  const charStrings = index(glyphs);
  const subrs = index(subrItems);
  const priv = (subrsOff: number) => [...int32(subrsOff), 19];
  const privLen = priv(0).length;
  const top = (o: Record<string, number>) => [...int32(391), ...int32(392), ...small(0), 12, 30, ...int32(glyphs.length), 12, 34, ...int32(o.charset), 15, ...int32(o.fdSelect), 12, 37, ...int32(o.charStrings), 17, ...int32(o.fdArray), 12, 36];
  const fd = (o: Record<string, number>) => [...int32(privLen), ...int32(o.priv), 18];
  const topLen = index([top({ charset: 0, fdSelect: 0, charStrings: 0, fdArray: 0 })]).length;
  let at = header.length + name.length + topLen + strings.length + gsubrs.length;
  const o: Record<string, number> = {};
  o.charset = at;
  at += charset.length;
  o.fdSelect = at;
  at += fdSelect.length;
  o.charStrings = at;
  at += charStrings.length;
  o.fdArray = at;
  at += index([fd({ priv: 0 })]).length;
  o.priv = at;
  return new Uint8Array([...header, ...name, ...index([top(o)]), ...strings, ...gsubrs, ...charset, ...fdSelect, ...charStrings, ...index([fd(o)]), ...priv(privLen), ...subrs]);
}

/** CFF の大域の Subrs と、最初の FD の局所の Subrs の項目 (バイトの並び) */
function subrsOf(cff: Uint8Array): { global: number[][]; local: number[][] | null } {
  const name = readIndex(cff, cff[2]);
  const topIdx = readIndex(cff, name.end);
  const top = readDict(cff, topIdx.items[0][0], topIdx.items[0][1]);
  const strings = readIndex(cff, topIdx.end);
  const g = readIndex(cff, strings.end);
  const fdArray = readIndex(cff, top.find((e) => e.op === 1236)!.nums[0]);
  const fd = readDict(cff, fdArray.items[0][0], fdArray.items[0][1]);
  const [size, off] = fd.find((e) => e.op === 18)!.nums;
  const pv = readDict(cff, off, off + size);
  const items = (ix: ReturnType<typeof readIndex>) => ix.items.map(([a, z]) => Array.from(cff.slice(a, z)));
  // 局所の部品を 1 つも呼ばない FD は、Private DICT に Subrs が無い (null)
  const so = pv.find((e) => e.op === 19);
  return { global: items(g), local: so ? items(readIndex(cff, off + so.nums[0])) : null };
}

describe('CFF の部分書体の字形の部品 (Subrs)', () => {
  // バイアスは 107 (部品の数が 1240 未満。Type 2 §4.7)
  const call = (k: number, op: 10 | 29) => [...small(k - 107), op];
  const L = [
    [...call(2, 10), 11], // 局所 0: 局所 2 を呼ぶ
    [...small(0), ...small(0), 21, 11], // 局所 1
    [...small(5), ...small(5), 21, 11], // 局所 2
  ];
  const G = [
    [...small(1), ...small(1), 21, 11], // 大域 0
    [...small(3), ...small(3), 21, 11], // 大域 1
  ];
  const notdef = [...small(0), 14];
  const glyphs = [
    notdef,
    [...small(0), ...small(0), 21, ...call(0, 10), 14], // GID 1: 局所 0 (→ 局所 2)
    [...call(1, 29), 14], // GID 2: 大域 1
    [...call(1, 10), 14], // GID 3: 局所 1
    // GID 4: stem 3 つ (hstemhm) の後の hintmask の 1 バイト (0x0a。callsubr と同じ値) を命令と読まずに、大域 0 を呼ぶ
    [...small(0), ...small(10), ...small(20), ...small(10), ...small(40), ...small(10), 18, 19, 0x0a, ...call(0, 29), 14],
    // GID 5: 算術の命令 (add) で番号を作る字形 (部品を追えない)
    [...small(-100), ...small(-7), 12, 10, 10, 14],
  ];
  const src = makeCffWith(glyphs, G, L);
  it('残す字形から呼ばれる部品 (入れ子で呼ぶものも) だけを残し、ほかは return だけにする (数と番号はそのまま)', () => {
    const a = subrsOf(subsetCff(src, new Set([1])));
    expect(a.local).toEqual([L[0], [11], L[2]]);
    expect(a.global).toEqual([[11], [11]]);
    const b = subrsOf(subsetCff(src, new Set([2, 3])));
    expect(b.local).toEqual([[11], L[1], [11]]);
    expect(b.global).toEqual([[11], G[1]]);
  });
  it('hintmask の後ろのバイトの数を stem の数で読む (Type 2 §4.3)', () => {
    const a = subrsOf(subsetCff(src, new Set([4])));
    expect(a.global).toEqual([G[0], [11]]);
    // 局所の部品は 1 つも呼ばないので、局所の Subrs は書かない
    expect(a.local).toBeNull();
  });
  it('部品の番号を追えない字形があれば、部品を全部写す (前と同じ)', () => {
    const a = subrsOf(subsetCff(src, new Set([1, 5])));
    expect(a.local).toEqual(L);
    expect(a.global).toEqual(G);
  });
  it('CID 方式: 字の番号を詰め、charset で元の CID を引く', () => {
    const out = subsetCff(src, new Set([1, 3]));
    expect(cffCharStrings(out).length).toBe(3);
    const cids = Array.from(cffGidToCid(src)!);
    expect(Array.from(cffGidToCid(out)!)).toEqual([0, cids[1], cids[3]]);
  });
});

/**
 * CID 方式の CFF (FD 3 つ): 字 8 つ (GID 0〜7)、CID は 0・10・11・12・20・21・30・31。
 * FDSelect は形 3 (GID 0〜2 は FD 0、3〜5 は FD 1、6〜7 は FD 2)。FD ごとの Private DICT の defaultWidthX は 100・200・300 で、
 * FD 1 と FD 2 は局所の Subrs を持つ。GID 4 は FD 1 の局所の部品 0 を呼ぶ
 */
function makeMultiFdCff() {
  const header = [1, 0, 4, 1];
  const name = index([[...'T'].map((c) => c.charCodeAt(0))]);
  const strings = index([[...'Adobe'].map((c) => c.charCodeAt(0)), [...'Identity'].map((c) => c.charCodeAt(0))]);
  const gsubrs = index([]);
  const cids = [0, 10, 11, 12, 20, 21, 30, 31];
  const glyphs = cids.map((_, g) => (g === 4 ? [...small(0 - 107), 10, 14] : [...small(g), ...small(0), 21, 14]));
  const charset = [0, ...cids.slice(1).flatMap((c) => [c >> 8, c & 0xff])];
  const fdSelect = [3, 0, 3, 0, 0, 0, 0, 3, 1, 0, 6, 2, 0, 8];
  const charStrings = index(glyphs);
  const subrs = [null, index([[...small(5), ...small(5), 21, 11]]), index([[...small(7), ...small(7), 21, 11]])];
  const widths = [100, 200, 300];
  const priv = (k: number, subrsOff: number) => [...int32(widths[k]), 20, ...(subrs[k] ? [...int32(subrsOff), 19] : [])];
  const top = (o: Record<string, number>) => [...int32(391), ...int32(392), ...small(0), 12, 30, ...int32(40), 12, 34, ...int32(o.charset), 15, ...int32(o.fdSelect), 12, 37, ...int32(o.charStrings), 17, ...int32(o.fdArray), 12, 36];
  const fd = (len: number, at: number) => [...int32(len), ...int32(at), 18];
  const topLen = index([top({ charset: 0, fdSelect: 0, charStrings: 0, fdArray: 0 })]).length;
  let at = header.length + name.length + topLen + strings.length + gsubrs.length;
  const o: Record<string, number> = {};
  o.charset = at;
  at += charset.length;
  o.fdSelect = at;
  at += fdSelect.length;
  o.charStrings = at;
  at += charStrings.length;
  o.fdArray = at;
  at += index(widths.map(() => fd(0, 0))).length;
  const privAt: number[] = [];
  const privBytes: number[] = [];
  for (let k = 0; k < 3; k++) {
    const len = priv(k, 0).length;
    privAt.push(at);
    privBytes.push(...priv(k, len), ...(subrs[k] ?? []));
    at += len + (subrs[k]?.length ?? 0);
  }
  const fdArray = index(widths.map((_, k) => fd(priv(k, 0).length, privAt[k])));
  return new Uint8Array([...header, ...name, ...index([top(o)]), ...strings, ...gsubrs, ...charset, ...fdSelect, ...charStrings, ...fdArray, ...privBytes]);
}

/** CID 方式の CFF の charset・FDSelect の形、GID ごとの FD、FD ごとの defaultWidthX と局所の Subrs の数 */
function cidPartsOf(cff: Uint8Array) {
  const name = readIndex(cff, cff[2]);
  const topIdx = readIndex(cff, name.end);
  const top = readDict(cff, topIdx.items[0][0], topIdx.items[0][1]);
  const op = (k: number) => top.find((e) => e.op === k)!.nums;
  const n = readIndex(cff, op(17)[0]).count;
  const fs = op(1237)[0];
  const fdOf: number[] = [];
  if (cff[fs] === 0) for (let g = 0; g < n; g++) fdOf.push(cff[fs + 1 + g]);
  else {
    const nr = (cff[fs + 1] << 8) | cff[fs + 2];
    for (let r = 0; r < nr; r++) {
      const first = (cff[fs + 3 + 3 * r] << 8) | cff[fs + 4 + 3 * r];
      const next = (cff[fs + 6 + 3 * r] << 8) | cff[fs + 7 + 3 * r];
      for (let g = first; g < next; g++) fdOf.push(cff[fs + 5 + 3 * r]);
    }
  }
  const fds = readIndex(cff, op(1236)[0]).items.map(([a, z]) => {
    const [size, off] = readDict(cff, a, z).find((e) => e.op === 18)!.nums;
    const pv = readDict(cff, off, off + size);
    const so = pv.find((e) => e.op === 19);
    return { width: pv.find((e) => e.op === 20)!.nums[0], subrs: so ? readIndex(cff, off + so.nums[0]).count : 0 };
  });
  return { charsetFormat: cff[op(15)[0]], fdSelectFormat: cff[fs], fdOf, fds };
}

describe('CID 方式の CFF の部分書体: 字の番号 (GID) を詰める', () => {
  const src = makeMultiFdCff();
  it('元の書体の FDSelect・FDArray を読める (試験の書体の確かめ)', () => {
    const p = cidPartsOf(src);
    expect(p.fdOf).toEqual([0, 0, 0, 1, 1, 1, 2, 2]);
    expect(p.fds).toEqual([{ width: 100, subrs: 0 }, { width: 200, subrs: 1 }, { width: 300, subrs: 1 }]);
  });
  it('CharStrings は .notdef と残す字形だけ (元の GID の順)。charset は新しい GID → 元の CID', () => {
    const out = subsetCff(src, new Set([7, 2]));
    const before = cffCharStrings(src);
    const after = cffCharStrings(out);
    expect(after.length).toBe(3);
    expect(after.map((x) => Array.from(x))).toEqual([0, 2, 7].map((g) => Array.from(before[g])));
    expect(Array.from(cffGidToCid(out)!)).toEqual([0, 11, 31]);
  });
  it('残す字形の使わない FD を除き、FDSelect の FD の番号を付け直す (Private DICT と局所の Subrs は、その FD と一緒に)', () => {
    const out = subsetCff(src, new Set([6, 7]));
    const p = cidPartsOf(out);
    // FD 1 は使わない。FD 2 は新しい FD 1 になる。FD 2 の字形は局所の部品を呼ばないので、局所の Subrs は書かない
    expect(p.fdOf).toEqual([0, 1, 1]);
    expect(p.fds).toEqual([{ width: 100, subrs: 0 }, { width: 300, subrs: 0 }]);
    // GID 4 (FD 1) は局所の部品を呼ぶので、FD 1 の局所の Subrs を残す
    const q = cidPartsOf(subsetCff(src, new Set([4])));
    expect(q.fdOf).toEqual([0, 1]);
    expect(q.fds).toEqual([{ width: 100, subrs: 0 }, { width: 200, subrs: 1 }]);
  });
  it('charset・FDSelect は短い方の形で書く (続く CID は charset の形 2。字の少ない書体の FDSelect は形 0)', () => {
    const p = cidPartsOf(subsetCff(src, new Set([1, 2, 3])));
    expect(p.charsetFormat).toBe(2);
    // 形 3 (範囲 2 つで 11 バイト) より、形 0 (字ごとに 1 バイトで 5 バイト) が短い
    expect(p.fdSelectFormat).toBe(0);
    expect(p.fdOf).toEqual([0, 0, 0, 1]);
    // CID の続かない字 (11・20・31) は、charset の形 0 (字ごとに 2 バイト) の方が短い
    expect(cidPartsOf(subsetCff(src, new Set([2, 4, 7]))).charsetFormat).toBe(0);
  });
  it('部分書体を、全部の字で、もう一度部分書体にしても同じバイト', () => {
    for (const keep of [[7, 2], [6, 7], [4], [1, 2, 3], [1, 2, 3, 4, 5, 6, 7]]) {
      const out = subsetCff(src, new Set(keep));
      const n = cffCharStrings(out).length;
      expect(Array.from(subsetCff(out, new Set(Array.from({ length: n - 1 }, (_, k) => k + 1))))).toEqual(Array.from(out));
    }
  });
});
