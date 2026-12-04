/**
 * psCff の予め決まった文字集合・符号化 (Expert・ExpertSubset・ExpertEncoding) と、CharstringType 1 の書体 (OUT-23)。
 * The Compact Font Format Specification (Adobe TN #5176) §12 の表 16・§13 の表 22・付録 B・C、§9 の表 9 (CharstringType)
 */
import { describe, expect, it } from 'vitest';
import { cffGlyph, parseCff } from '../src/psCff';

const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const dictInt = (n: number) => [29, ...u32(n)];
/** Type 1 の字形の命令の数 (T1 §6.2: 108〜1131 は 247〜250 の 2 バイト。28 の形は無い) */
const num1 = (n: number) => (n >= -107 && n <= 107 ? [n + 139] : n >= 108 && n <= 1131 ? [247 + ((n - 108) >> 8), (n - 108) & 255] : [255, ...u32(n)]);
const nums1 = (...a: number[]) => a.flatMap(num1);
const index = (items: number[][]) => {
  if (!items.length) return [0, 0];
  const offs = [1];
  for (const it of items) offs.push(offs[offs.length - 1] + it.length);
  return [...u16(items.length), 2, ...offs.flatMap(u16), ...items.flat()];
};

/** 字の名前を持つ書体の CFF (charset・encoding は Top DICT の値。csType は CharstringType。subrs は局所の部分の命令) */
function makeCff(o: { glyphs: number[][]; charset?: number; encoding?: number; csType?: number; subrs?: number[][] }): Uint8Array {
  const header = [1, 0, 4, 1];
  const name = index([[...'Test'].map((c) => c.charCodeAt(0))]);
  const strings = index([]);
  const gsubrs = index([]);
  const charStrings = index(o.glyphs);
  const subrs = index(o.subrs ?? []);
  const priv = (subrsOff: number) => (o.subrs ? [...dictInt(subrsOff), 19] : []);
  const privLen = priv(0).length;
  const top = (cs: number, pv: number) => [
    ...(o.charset !== undefined ? [...dictInt(o.charset), 15] : []),
    ...(o.encoding !== undefined ? [...dictInt(o.encoding), 16] : []),
    ...(o.csType !== undefined ? [...dictInt(o.csType), 12, 6] : []),
    ...dictInt(cs),
    17,
    ...dictInt(privLen),
    ...dictInt(pv),
    18,
  ];
  const csAt = header.length + name.length + index([top(0, 0)]).length + strings.length + gsubrs.length;
  const pvAt = csAt + charStrings.length;
  return new Uint8Array([...header, ...name, ...index([top(csAt, pvAt)]), ...strings, ...gsubrs, ...charStrings, ...priv(privLen), ...(o.subrs ? subrs : [])]);
}

const ENDCHAR = 14;

describe('CFF の予め決まった文字集合・符号化', () => {
  it('Expert の文字集合 (charset 1) と ExpertEncoding (encoding 1): 字の名前と符号が付録 B・C のとおり', () => {
    const f = parseCff(makeCff({ glyphs: [[ENDCHAR], [ENDCHAR], [ENDCHAR], [ENDCHAR]], charset: 1, encoding: 1 }))[0];
    // GID 1 = space (SID 1)、GID 2 = exclamsmall (SID 229)、GID 3 = Hungarumlautsmall (SID 230)
    expect(f.byName.get('space')).toBe(1);
    expect(f.byName.get('exclamsmall')).toBe(2);
    expect(f.byName.get('Hungarumlautsmall')).toBe(3);
    // ExpertEncoding: 32 = space、33 = exclamsmall、34 = Hungarumlautsmall
    expect(f.encoding.get(32)).toBe(1);
    expect(f.encoding.get(33)).toBe(2);
    expect(f.encoding.get(34)).toBe(3);
    // StandardEncoding の 65 (A) は、ExpertEncoding では Asmall で、この書体には無い
    expect(f.encoding.get(65)).toBeUndefined();
  });
  it('ExpertSubset の文字集合 (charset 2)', () => {
    const f = parseCff(makeCff({ glyphs: [[ENDCHAR], [ENDCHAR], [ENDCHAR], [ENDCHAR]], charset: 2 }))[0];
    // GID 1 = space、GID 2 = dollaroldstyle (SID 231)、GID 3 = dollarsuperior (SID 232)
    expect(f.byName.get('space')).toBe(1);
    expect(f.byName.get('dollaroldstyle')).toBe(2);
    expect(f.byName.get('dollarsuperior')).toBe(3);
    // 前は、名前を GID と同じ番号の SID (exclam・quotedbl) にしていた
    expect(f.byName.get('exclam')).toBeUndefined();
  });
  it('予め決まった文字集合より字が多い書体: 残りの字は名前を持たない (.notdef)', () => {
    const f = parseCff(makeCff({ glyphs: Array.from({ length: 200 }, () => [ENDCHAR]), charset: 2 }))[0];
    expect(f.charset.length).toBe(200);
    expect(f.charset[150]).toBe(0);
    expect(f.byName.get('commainferior')).toBe(86);
  });
});

describe('CharstringType 1 の CFF', () => {
  const HSBW = 13;
  const RMOVETO = 21;
  const RLINETO = 5;
  const CLOSEPATH = 9;
  const CALLSUBR = 10;
  const RETURN = 11;
  it('字形を Type 1 の字形の命令として実行する (hsbw・rlineto・closepath、Subrs は偏りを足さない)', () => {
    const glyphs = [[...nums1(0, 500), HSBW, ENDCHAR], [...nums1(50, 600), HSBW, ...nums1(10, 0), RMOVETO, ...nums1(0), CALLSUBR, CLOSEPATH, ENDCHAR]];
    const f = parseCff(makeCff({ glyphs, csType: 1, subrs: [[...nums1(0, 200), RLINETO, ...nums1(100, 0), RLINETO, RETURN]] }))[0];
    expect(f.charstringType).toBe(1);
    const g = cffGlyph(f, 1)!;
    expect(g.wx).toBe(600);
    // hsbw の左の余白 (50) から始まる: (60, 0) → (60, 200) → (160, 200) → 閉じる
    const pts = g.segs.filter((s) => s.op !== 'Z').map((s) => [(s as { x: number }).x, (s as { y: number }).y]);
    expect(pts).toEqual([
      [60, 0],
      [60, 200],
      [160, 200],
    ]);
    expect(g.segs.some((s) => s.op === 'Z')).toBe(true);
  });
});
