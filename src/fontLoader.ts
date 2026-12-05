/**
 * fontLoader — ユーザーが選んだフォントファイル (TTF / OTF / TTC) を、1 書体ずつの sfnt に分けて名前を読む。
 *
 * MS 明朝・MS ゴシックのような TTC (複数書体が 1 ファイル) は、Canvas の FontFace も PDF の埋め込みも
 * そのままでは扱えないので、選んだ書体のテーブルだけを集めて単独の sfnt に組み直す。
 * フォントは利用者の PC からだけ読み込み、リポジトリや配布物には含めない。
 */
import { limits } from './limits';
import { toSfnt } from './webFont';
import { msg } from './messages';
import * as fontkit from 'fontkit';
import { KumioriFontError } from './errors';

export interface UserFont {
  /** 英語のファミリ名 (例: "MS Mincho") */
  family: string;
  /** 日本語のファミリ名など、FO から指定され得る別名 */
  names: string[];
  weight: number;
  buffer: ArrayBuffer;
  /** 書体の usWeightClass (OS/2)。以前の版 (weight を 400・700 の 2 段にしていた) との互換のために残す。今は weight と同じ */
  weightClass?: number;
  /** 書体そのものの傾き (斜体・斜めの書体。立体は無い)。font-style の指定で選ぶ (CSS Fonts 4 §5.2・XSL 1.1 §7.9.7) */
  style?: 'italic' | 'oblique';
  /** 書体そのものの幅 (百分率。OS/2 の usWidthClass を CSS Fonts 4 §2.3 の表で読み替えた値。標準の幅は無い)。font-stretch の指定で選ぶ (CSS Fonts 4 §5.2) */
  width?: number;
  /**
   * 幅の違う書体が 1 つのファミリーにまとまっている書体 (Arial Narrow: nameID 16 は "Arial"、nameID 1 は "Arial Narrow"、幅は condensed) の、
   * その書体だけを指す元の名前 (nameID 1) と、その別名 (各言語の nameID 1)。family は nameID 16 のファミリー
   */
  alias?: { family: string; names: string[] };
}

/** 利用者の書体 u の、書体そのものの傾き・幅 (FontManager.registerBuffer の shape。立体・標準の幅なら undefined) */
export function userFontShape(u: UserFont): { style?: 'italic' | 'oblique'; width?: number } | undefined {
  return u.style || u.width !== undefined ? { ...(u.style ? { style: u.style } : {}), ...(u.width !== undefined ? { width: u.width } : {}) } : undefined;
}

/** 利用者の書体 a・b が、同じファミリー・太さ・傾き・幅の書体か (同じものは、先に渡したものを使う) */
export function sameUserFace(a: UserFont, b: UserFont): boolean {
  return a.family === b.family && a.weight === b.weight && a.style === b.style && a.width === b.width;
}

/** fontkit で読んだ書体の、形を読むのに使う表 */
export interface FaceTables {
  'OS/2'?: { usWeightClass?: number; usWidthClass?: number; fsSelection?: { italic?: boolean; oblique?: boolean } };
  head?: { macStyle?: { italic?: boolean } };
  italicAngle?: number;
}

/**
 * 書体そのものの傾きと幅 (fontkit で読んだ書体から。fontManager.ts の fontFileStyle と同じ決め方)。
 *  - 傾き: OS/2 の fsSelection の OBLIQUE (ビット 9) があれば oblique、ITALIC (ビット 0) があれば italic。OS/2 の無い書体は、
 *    head の macStyle の斜体の印か、post の italicAngle が 0 でないとき italic
 *  - 幅: OS/2 の usWidthClass (1〜9) を、CSS Fonts 4 §2.3 の表の百分率に読み替える (標準の幅 5 = 100% は undefined)
 */
export function faceShapeOf(fk: FaceTables): { style?: 'italic' | 'oblique'; width?: number } {
  const os2 = fk['OS/2'];
  const style = os2 ? (os2.fsSelection?.oblique ? 'oblique' : os2.fsSelection?.italic ? 'italic' : undefined) : fk.head?.macStyle?.italic || (fk.italicAngle ?? 0) !== 0 ? 'italic' : undefined;
  const wc = os2?.usWidthClass ?? 5;
  const width = wc >= 1 && wc <= 9 && wc !== 5 ? [50, 62.5, 75, 87.5, 100, 112.5, 125, 150, 200][wc - 1] : undefined;
  return { ...(style ? { style } : {}), ...(width !== undefined ? { width } : {}) };
}

const tagOf = (v: DataView, o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));

/** 壊れた書体ファイル (短い・表の位置が範囲外) の誤り。呼ぶ側は読めない書体として扱う */
export class FontFileError extends KumioriFontError {
  constructor(message: string) {
    super('font/broken-file', message);
  }
}

/** 位置と長さがファイルの中に収まっているか。収まっていなければ FontFileError (DataView の RangeError を外に出さない) */
const check = (buf: ArrayBuffer, offset: number, length: number) => {
  if (!(offset >= 0 && length >= 0 && offset + length <= buf.byteLength)) throw new FontFileError(msg('フォントファイルが壊れています (表の位置が範囲外)', 'the font file is broken (table offset out of range)'));
};

/** TTC 内の index 番目の書体を、単独の sfnt として取り出す。壊れたファイルは FontFileError */
export function extractFromCollection(buf: ArrayBuffer, index: number): ArrayBuffer {
  const v = new DataView(buf);
  if (countFonts(buf) <= index) throw new FontFileError(msg('TTC に該当のフォントがありません', 'the TTC has no such font'));
  check(buf, 12 + index * 4, 4);
  const off = v.getUint32(12 + index * 4);
  check(buf, off, 12);
  const numTables = v.getUint16(off + 4);
  check(buf, off + 12, numTables * 16);
  const recs: { tag: string; sum: number; offset: number; length: number }[] = [];
  for (let i = 0; i < numTables; i++) {
    const r = off + 12 + i * 16;
    recs.push({ tag: tagOf(v, r), sum: v.getUint32(r + 4), offset: v.getUint32(r + 8), length: v.getUint32(r + 12) });
  }
  for (const r of recs) check(buf, r.offset, r.length);
  const headLen = 12 + numTables * 16;
  let total = headLen;
  for (const r of recs) total += (r.length + 3) & ~3;
  // 1 つの書体の表の合計は、ファイルの大きさより大きくならない (表が重なっているのは壊れた・細工したファイル。同じ場所を指す表を並べて、写しを増やせる)
  if (total - headLen > buf.byteLength + numTables * 3) throw new FontFileError(msg('TTC のフォントの表が重なっています', 'tables of a font in the TTC overlap'));
  const out = new Uint8Array(total);
  const ov = new DataView(out.buffer);
  out.set(new Uint8Array(buf, off, 12));
  let pos = headLen;
  recs.forEach((r, i) => {
    const d = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[d + k] = r.tag.charCodeAt(k);
    ov.setUint32(d + 4, r.sum);
    ov.setUint32(d + 8, pos);
    ov.setUint32(d + 12, r.length);
    out.set(new Uint8Array(buf, r.offset, r.length), pos);
    pos += (r.length + 3) & ~3;
  });
  return out.buffer;
}

/** TTC 内の index 番目の書体を取り出したときの大きさ (extractFromCollection と同じ数え方。目録が範囲の外なら FontFileError) */
function faceSize(buf: ArrayBuffer, index: number): number {
  const v = new DataView(buf);
  check(buf, 12 + index * 4, 4);
  const off = v.getUint32(12 + index * 4);
  check(buf, off, 12);
  const numTables = v.getUint16(off + 4);
  check(buf, off + 12, numTables * 16);
  let total = 12 + numTables * 16;
  for (let i = 0; i < numTables; i++) total += (v.getUint32(off + 12 + i * 16 + 12) + 3) & ~3;
  return total;
}

/** TTC (書体の集まり) のファイルか */
export function isCollection(buf: ArrayBuffer): boolean {
  return buf.byteLength >= 12 && tagOf(new DataView(buf), 0) === 'ttcf';
}

/** ファイル内の書体の数 (TTF / OTF は 1)。sfnt の頭 (12 バイト) も無いファイルは FontFileError */
export function countFonts(buf: ArrayBuffer): number {
  if (buf.byteLength < 12) throw new FontFileError(msg('フォントファイルが短すぎます', 'the font file is too short'));
  if (!isCollection(buf)) return 1;
  const n = new DataView(buf).getUint32(8);
  // 書体の位置の表 (4 バイトずつ) がファイルに収まらない数は壊れている
  check(buf, 12, n * 4);
  return n;
}

/**
 * 書体の集まりから取り出す書体の、合計の大きさの上限の既定 (1GB。実在の大きな集まり: 100MB ほどの和文の書体 × 数個までは入る)。
 * 呼び出しの上限 (limits.fontCollectionBytes) で変えられる
 */
export const COLLECTION_MAX_BYTES = 1024 * 1024 * 1024;

/**
 * ファイルの中の書体を 1 つずつの sfnt にする (TTF・OTF はそのまま 1 つ、TTC は中の書体をすべて取り出す)。
 * 壊れたファイルは FontFileError (書体の中身の解釈はしない)
 */
export function collectionFaces(buf: ArrayBuffer): ArrayBuffer[] {
  const { sfnt, count } = checkedCollection(buf);
  if (!isCollection(sfnt)) return [sfnt];
  const faces: ArrayBuffer[] = [];
  for (let i = 0; i < count; i++) faces.push(extractFromCollection(sfnt, i));
  return faces;
}

/**
 * ファイルを sfnt に戻し (WOFF・WOFF2)、書体の集まり (TTC) なら、取り出す書体の合計の大きさを上限 (limits.fontCollectionBytes) と
 * 比べて確かめる (取り出さない)。書体の数を返す (集まりでなければ 1)。壊れたファイル・大きすぎる集まりは FontFileError
 */
export function checkedCollection(buf: ArrayBuffer): { sfnt: ArrayBuffer; count: number } {
  // WOFF・WOFF2 は、ふつうの書体のファイルに戻してから読む (webFont.ts)
  buf = toSfnt(buf);
  const n = countFonts(buf);
  if (!isCollection(buf)) return { sfnt: buf, count: 1 };
  // 取り出す書体の合計の大きさに上限を置く。集まりの書体は表を共有でき (同じ glyf を指す書体が並ぶのがふつう)、取り出しは書体ごとに表を写すので、
  // 「書体の数 × 表の数 × 表の長さ」だけ使う。同じ場所を指す表を並べた 3KB の WOFF2 (戻した集まり) で、3GB を使えた
  // 合計は、取り出す前に、表の目録の長さから数える (取り出してから数えると、上限の誤りになるまでに、上限近くまでの写しを持った)
  let total = 0;
  for (let i = 0; i < n; i++) {
    total += faceSize(buf, i);
    if (total > limits().fontCollectionBytes) throw new FontFileError(msg('TTC のフォントの合計が大きすぎます', 'the fonts in the TTC are too large in total'));
  }
  return { sfnt: buf, count: n };
}

/** ファイルから使える書体をすべて取り出す。読めない書体 (壊れたファイルを含む) は黙って飛ばす */
export function splitFontFile(buf: ArrayBuffer): UserFont[] {
  const out: UserFont[] = [];
  let faces: ArrayBuffer[];
  try {
    faces = collectionFaces(buf);
  } catch {
    return out;
  }
  for (const single of faces) {
    try {
      const fk = fontkit.create(new Uint8Array(single)) as unknown as {
        familyName?: string;
        name?: { records?: { fontFamily?: Record<string, string>; preferredFamily?: Record<string, string> } };
        directory?: { tables?: Record<string, unknown> };
      } & FaceTables;
      // 可変フォント (fvar を持つ) は、太さ・幅をまとめたファミリー名 (nameID 16。無ければ nameID 1) で登録する
      // (nameID 1 は、既定の形の名前 (「Anybody Thin」など) のことがある。太さ・幅は、軸の値で選ぶ)
      const variable = !!fk.directory?.tables?.fvar;
      // 斜体・斜めの書体は、同じファミリーの傾きの違う書体として取り出す (font-style の指定で選ぶ。立体の書体の代わりにはしない)。
      // 幅の狭い・広い書体も、同じファミリーの幅の違う書体として取り出す (font-stretch の指定で選ぶ)
      const { style, width } = faceShapeOf(fk);
      const preferred = fk.name?.records?.preferredFamily;
      const legacy = fk.familyName;
      // 幅の違う書体で、nameID 16 (幅をまとめたファミリー名) が nameID 1 と違うもの (Arial Narrow): ファミリーは nameID 16、
      // nameID 1 は、その書体だけを指す別名 (公開 API の fonts で渡す書体と同じ扱い。CSS Fonts 4 §5.2: ファミリー名は、入っている書体から探す)
      const widthFace = !variable && width !== undefined && !!preferred?.en && !!legacy && normalizeFamily(preferred.en) !== normalizeFamily(legacy);
      const typographic = variable || widthFace ? preferred : undefined;
      const fam = typographic?.en ?? legacy;
      if (!fam) continue;
      const names = new Set<string>([fam]);
      for (const v of Object.values(typographic ?? {})) if (typeof v === 'string' && v) names.add(v);
      const legacyNames = new Set<string>(widthFace ? [legacy!] : []);
      for (const v of Object.values(fk.name?.records?.fontFamily ?? {})) if (typeof v === 'string' && v) (widthFace ? legacyNames : names).add(v);
      // 太さは OS/2 の usWeightClass そのまま (公開 API の fonts・CLI の --font と同じ持ち方。Medium (500) は 500 で登録する)。無ければ 400
      const wc = fk['OS/2']?.usWeightClass;
      out.push({
        family: fam,
        names: [...names],
        weight: wc || 400,
        buffer: single,
        ...(wc ? { weightClass: wc } : {}),
        ...(style ? { style } : {}),
        ...(width !== undefined && !variable ? { width } : {}),
        ...(widthFace ? { alias: { family: legacy!, names: [...legacyNames] } } : {}),
      });
    } catch {
      /* 読めない書体は無視 */
    }
  }
  return out;
}

/** FO の font-family 名 / フォントの名前の照合用: 全角→半角・小文字・空白除去、和名を英名へ */
export function normalizeFamily(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/['"]/g, '')
    .toLowerCase()
    .replace(/明朝/g, 'mincho')
    .replace(/ゴシック/g, 'gothic')
    .replace(/[\t\n\f\r ]+/g, '');
}
