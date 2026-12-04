/**
 * pdfStreamGuard — 外から来た PDF (PDF の画像) の流れの圧縮を、大きさと時間を縛って解く (design/pdf-as-image.md の 4 節・8 節の 5)。
 *
 * - 流れの方式 (Filter。ISO 32000-1 §7.4 Table 6) を 1 段ずつ解き、どの段の出力も、残りのバイト (left) を超えたら止める。
 *   二重の Flate・DecodeParms 付き・LZW も、解く前・解く間に縛る (中の段が膨らむのを、外の段の出力だけ見て見逃さない)。
 *   Flate は、展開した長さを先に数えてから展開する (inflateFast)。ほかの方式は pdf-lib の復号器から少しずつ取り、取るたびに長さを見る。
 *   DecodeParms の予測 (Predictor) は、pdf-lib と同じに当てない (いままでの読み方と変えない)
 * - 締め切り (deadline。Date.now() の値) を過ぎたら止める。解く間はイベントループが止まるので、時限の setTimeout は効かない
 * - pdf-lib の読み手は、読み込みのときに、オブジェクトの流れ (ObjStm。§7.5.7) と相互参照の流れ (XRef。§7.5.8) を縛り無しに解く
 *   (core/parser/PDFParser.js の parseIndirectObject)。loadPdfGuarded は、読み手が読んだ流れを、解く前に、この縛りで解いた流れに替える。
 *   ObjStm の中のオブジェクトの数 (N) も、解く前に数に入れる (読む前の obj の語の数の見積もりには、ObjStm の中のオブジェクトが入らないため)
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFParser, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFContext, type PDFObject } from 'pdf-lib';
import { rejoin, thisCall } from './callContext';
import { useWeakPdfLibPools } from './pdfLibPools';
import { PdfObjectImporter } from './pdfImport';
import type { PDFContext as OutContext } from './pdfObjects';
import { inflateFast, inflatedLength } from './inflateFast';

/** 解いた結果: バイト列、上限を超えた ('limit')、締め切りを過ぎた ('time')、解けない (undefined) */
export type GuardedDecode = Uint8Array | 'limit' | 'time' | undefined;

/** pdf-lib の復号器から 1 度に取るバイトの数 (取るたびに、長さと締め切りを見る) */
const CHUNK = 1 << 16;

/** 流れの圧縮を解く (どの段の出力も left バイトまで。deadline を過ぎたら 'time') */
export function decodeGuarded(dict: PDFDict, contents: Uint8Array, left: number, deadline = Infinity): GuardedDecode {
  try {
    const filter = dict.lookup(PDFName.of('Filter'));
    const parms = dict.lookup(PDFName.of('DecodeParms'));
    const filters = filter === undefined ? [] : filter instanceof PDFArray ? filter.asArray().map((f) => dict.context.lookup(f)) : [filter];
    let b = contents;
    if (b.length > left) return 'limit';
    for (let i = 0; i < filters.length; i++) {
      if (Date.now() > deadline) return 'time';
      const f = filters[i];
      if (!(f instanceof PDFName)) return undefined;
      if (f.asString() === '/FlateDecode') {
        // deflate は、展開した長さを先に数える (展開したバイト列を持たない)
        if (inflatedLength(b, left + 1) > left) return 'limit';
        b = inflateFast(b, left + 1);
        continue;
      }
      // ほかの方式 (LZW・ASCII85・ASCIIHex・RunLength。§7.4.4〜§7.4.6): pdf-lib の復号器から少しずつ取る
      const p = filter instanceof PDFArray ? (parms instanceof PDFArray ? dict.context.lookup(parms.get(i)) : undefined) : parms;
      const one = PDFDict.withContext(dict.context);
      one.set(PDFName.of('Filter'), f);
      if (p instanceof PDFDict) one.set(PDFName.of('DecodeParms'), p);
      const stream = decodePDFRawStream(PDFRawStream.of(one, b));
      const parts: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const got = stream.getBytes(CHUNK);
        if (!got.length) break;
        total += got.length;
        if (total > left) return 'limit';
        parts.push(new Uint8Array(got));
        if (Date.now() > deadline) return 'time';
      }
      b = concatBytes(parts, total);
    }
    return b;
  } catch {
    return undefined;
  }
}

const concatBytes = (parts: Uint8Array[], total: number) => {
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** 読み込みの縛り (loadPdfGuarded が、読みながら減らす) */
export interface LoadGuard {
  /** ObjStm の中のオブジェクトの数の残り (pdfImageObjects) */
  objects: number;
  /** ObjStm・XRef の流れを解いた大きさの残り (バイト) */
  streamBytes: number;
  /** 締め切り (Date.now() の値。pdfImageLoadMs) */
  deadline: number;
  /** 時限が切れた (読み手を止める) */
  aborted?: boolean;
}

/** 読み込みの縛りに当たった (limit: 当たった上限の名前) */
export class PdfLoadLimitError extends Error {
  constructor(readonly limit: 'pdfImageObjects' | 'pdfImageStreamBytes' | 'pdfImageLoadMs') {
    super(limit);
  }
}

/**
 * 縛りを付けて PDF を読む (pdfxVerify の loadWithoutCopy と同じに、元のバイト列を写さずに読む)。
 * 縛りに当たったら PdfLoadLimitError を投げる (読み手は、オブジェクトを読むときの誤りを握りつぶして読み続けるので、当たった後のオブジェクトは
 * 読まずに飛ばさせ、読み終えてから投げる)
 */
export async function loadPdfGuarded(bytes: Uint8Array, guard: LoadGuard): Promise<PDFDocument> {
  // 読んだ名前と参照を、pdf-lib の大域のプールに残さない (pdfLibPools.ts)
  useWeakPdfLibPools();
  const parser = PDFParser.forBytesWithOptions(bytes, 100);
  const raw = parser as unknown as { bytes?: { slice?: (start: number, end: number) => Uint8Array }; parseObject: () => PDFObject };
  if (raw.bytes && typeof raw.bytes.slice === 'function') raw.bytes.slice = (start: number, end: number) => bytes.subarray(start, end);
  let hit: PdfLoadLimitError | undefined;
  const parseObject = raw.parseObject.bind(parser);
  raw.parseObject = () => {
    if (!hit && (guard.aborted || Date.now() > guard.deadline)) hit = new PdfLoadLimitError('pdfImageLoadMs');
    if (hit) throw hit;
    const o = parseObject();
    if (!(o instanceof PDFRawStream)) return o;
    const type = o.dict.lookup(PDFName.of('Type'));
    const objStm = type === PDFName.of('ObjStm');
    if (!objStm && type !== PDFName.of('XRef')) return o;
    const r = guardedStream(o, objStm, guard);
    if (r instanceof PdfLoadLimitError) throw (hit = r);
    return r;
  };
  const context = rejoin(thisCall(), await parser.parseDocument());
  if (hit) throw hit;
  // PDFDocument.load と同じに、読んだ文脈から文書を作る (作り方の関数は公開されていない)
  const Doc = PDFDocument as unknown as new (context: unknown, ignoreEncryption: boolean, updateMetadata: boolean) => PDFDocument;
  return new Doc(context, true, false);
}

/** 読み手が読んだ ObjStm・XRef の流れを、縛りの中で解いた流れ (Filter の無いもの) に替える。解けないものは、中身の無い流れにする */
function guardedStream(o: PDFRawStream, objStm: boolean, guard: LoadGuard): PDFRawStream | PdfLoadLimitError {
  const num = (k: string) => {
    const v = o.dict.lookup(PDFName.of(k));
    return v instanceof PDFNumber ? v.asNumber() : 0;
  };
  if (objStm) {
    guard.objects -= Math.max(0, num('N'));
    if (guard.objects < 0) return new PdfLoadLimitError('pdfImageObjects');
  }
  const decoded = decodeGuarded(o.dict, o.contents, guard.streamBytes, guard.deadline);
  if (decoded === 'limit') return new PdfLoadLimitError('pdfImageStreamBytes');
  if (decoded === 'time') return new PdfLoadLimitError('pdfImageLoadMs');
  const dict = o.dict.clone();
  dict.delete(PDFName.of('Filter'));
  dict.delete(PDFName.of('DecodeParms'));
  const body = decoded ?? new Uint8Array(0);
  guard.streamBytes -= body.length;
  if (objStm) {
    if (!decoded) dict.set(PDFName.of('N'), PDFNumber.of(0));
  } else {
    // 相互参照の流れの項の数 × 1 項のバイトの数 (W の和) が、解いた長さに収まらなければ、項を読まない (読み手は、尽きたバイト列を項の数だけ回って読む)
    const w = o.dict.lookup(PDFName.of('W'));
    const width = w instanceof PDFArray ? w.asArray().reduce((s: number, x) => s + (x instanceof PDFNumber ? Math.max(0, x.asNumber()) : 0), 0) : 0;
    const index = o.dict.lookup(PDFName.of('Index'));
    let entries = 0;
    if (index instanceof PDFArray) for (let i = 1; i < index.size(); i += 2) entries += Math.max(0, (index.lookup(i) as PDFNumber | undefined)?.asNumber?.() ?? 0);
    else entries = Math.max(0, num('Size'));
    if (!decoded || !(entries * Math.max(1, width) <= body.length)) dict.set(PDFName.of('Index'), PDFArray.withContext(o.dict.context));
  }
  return PDFRawStream.of(dict, body);
}

/**
 * pdf-lib の読み手の名前 (PDFName.of) は、16 進のエスケープを大文字 (#2F) だけ解き、小文字 (#2f) は「#」の字のまま持つ。ISO 32000-2 §7.3.5 は
 * 大文字と小文字を区別しないので、渡す前に小文字の 16 進を大文字にする (qpdf で書き直した PDF や、名前を小文字の 16 進で書く作成ソフトの PDF を
 * 貼ると、資源の鍵・BaseFont が別の名前になり、中身のストリームの名前と合わなくなっていた)。読み手が名前を作る所はこの 1 つなので、1 度だけ包む
 */
{
  const lib = PDFName as unknown as { of: (name: string) => PDFName; kumioriHex?: true };
  if (!lib.kumioriHex) {
    const orig = lib.of.bind(PDFName);
    lib.of = (name: string) => orig(name.includes('#') ? name.replace(/#([\dA-Fa-f]{2})/g, (_, h: string) => `#${h.toUpperCase()}`) : name);
    lib.kumioriHex = true;
  }
}

/**
 * 写し手を作る (pdfImport.ts の PdfObjectImporter。読んだ文書から書き出す文書へ。写すときに、置き換えの表 (replaced) にある流れを、置き換えたものにする。
 * 入れ子の Form などの、MCID を外した流れと、StructParent・StructParents を消した流れ (pdfImageEmbed.ts))
 */
export function copierWith(src: PDFContext, dest: OutContext, replaced: WeakMap<PDFStream, PDFStream>): PdfObjectImporter {
  // 書体の辞書 (Font・CIDFont) の FontDescriptor が指す辞書は、/Type が無くても書体の記述子として扱う (ISO 32000-2 Table 120 では /Type は
  // 要るが、書かない作成元がある)。写し手は、辞書の項目を写す前に辞書そのものを写しに来るので、書体の辞書を写す所で、指す記述子を控える
  const descriptors = new WeakSet<PDFDict>();
  return new PdfObjectImporter(src, dest, {
    stream: (s) => withoutForeignStreamKeys(replaced.get(s) ?? s),
    dict: (d) => {
      const fd = d.get(PDFName.of('FontDescriptor'));
      const desc = fd instanceof PDFRef ? src.lookup(fd) : fd;
      if (desc instanceof PDFDict) descriptors.add(desc);
      return withoutForeignKeys(withoutCidSet(d, descriptors.has(d)));
    },
    drop: copySkips,
  });
}

/** 写し手が写さずに null にする辞書・ストリームか (DROPPED_TYPES の種類と、PostScript の XObject) */
export function copySkips(o: PDFDict | PDFStream): boolean {
  const d = o instanceof PDFStream ? o.dict : o;
  const t = d.get(PDFName.of('Type'));
  if (t instanceof PDFName && DROPPED_TYPES.has(t.asString().slice(1))) return true;
  // PostScript の XObject (ISO 32000-1 §8.8.2。PDF 2.0 では使わない。ビューアーは描かず、印刷の機械だけが実行する)
  const st = d.get(PDFName.of('Subtype'));
  return o instanceof PDFStream && st instanceof PDFName && st.asString() === '/PS';
}

/** 写し手が辞書 (stream ならストリームの辞書) から外す鍵か (FOREIGN_KEYS・FOREIGN_STREAM_KEYS) */
export const copyDropsKey = (key: string, stream: boolean): boolean => (stream ? FOREIGN_STREAM_KEYS : FOREIGN_KEYS).includes(key);

/**
 * 貼る PDF の資源からたどれても、写さない (null にする) 辞書の種類 (/Type)。資源の辞書の知らない鍵 1 つから、元の文書のカタログ
 * (OpenAction の JavaScript・AcroForm・しおり)・ページ・注釈・動作・添付が届くので、種類で止める (design/pdf-as-image.md の 2.2 節の持ち込まないもの)
 */
const DROPPED_TYPES = new Set(['Catalog', 'Pages', 'Page', 'Annot', 'Action', 'Filespec', 'EmbeddedFile', 'Outlines', 'StructTreeRoot', 'StructElem', 'MCR', 'OBJR', 'Metadata', 'Sig', 'Border']);

/**
 * 貼る PDF の資源の辞書から外す鍵 (design/pdf-as-image.md の 2.2 節):
 *  - Ref (参照の XObject。ISO 32000-1 §8.10.4: 外の PDF のページを読み込んで描く)・OPI (§14.11.7: 外の高解像度の画像)
 *  - AF (PDF 2.0 の Associated Files。添付)・Metadata (XMP)・PieceInfo (作成ソフトの私用のデータ。§14.5)
 *  - A・AA・OpenAction (動作)・Annots・AcroForm・Outlines・Names・Dests (文書の部品。種類 (/Type) を書かない辞書から届くもの)
 */
const FOREIGN_KEYS = ['Ref', 'OPI', 'AF', 'Metadata', 'PieceInfo', 'A', 'AA', 'OpenAction', 'Annots', 'AcroForm', 'Outlines', 'Names', 'Dests'];
/** ストリームの辞書から、さらに外す鍵 (§7.3.8.2 Table 5: F・FFilter・FDecodeParms は、中身を外のファイルから読む指定) */
const FOREIGN_STREAM_KEYS = [...FOREIGN_KEYS, 'F', 'FFilter', 'FDecodeParms'];
const cleanedDicts = new WeakMap<PDFDict, PDFDict>();
const cleanedStreams = new WeakMap<PDFStream, PDFStream>();

/** FOREIGN_KEYS を外した辞書 (無ければ元のまま。同じ辞書には同じ写しを返す) */
function withoutForeignKeys(d: PDFDict): PDFDict {
  if (!FOREIGN_KEYS.some((k) => d.get(PDFName.of(k)) !== undefined)) return d;
  let c = cleanedDicts.get(d);
  if (!c) {
    c = d.clone(d.context);
    for (const k of FOREIGN_KEYS) c.delete(PDFName.of(k));
    cleanedDicts.set(d, c);
  }
  return c;
}

/** FOREIGN_STREAM_KEYS を外したストリーム (無ければ元のまま。同じストリームには同じ写しを返す) */
function withoutForeignStreamKeys(s: PDFStream): PDFStream {
  if (!(s instanceof PDFRawStream) || !FOREIGN_STREAM_KEYS.some((k) => s.dict.get(PDFName.of(k)) !== undefined)) return s;
  let c = cleanedStreams.get(s);
  if (!c) {
    const dict = s.dict.clone(s.dict.context);
    for (const k of FOREIGN_STREAM_KEYS) dict.delete(PDFName.of(k));
    c = PDFRawStream.of(dict, s.contents);
    cleanedStreams.set(s, c);
  }
  return c;
}

/**
 * 書体の記述子 (FontDescriptor) の CIDSet を外したもの (無ければ元のまま)。CIDSet は、ISO 32000-2 §9.8.1 (Table 120) では任意の項目で、
 * PDF 2.0 では使わない項目 (deprecated)。PDF/A-2・PDF/A-3 (ISO 19005-2 §6.2.11.4.2) と PDF/UA-1 (ISO 14289-1 §7.21.4.2) は、CIDSet を
 * 書くなら書体のプログラムの CID をすべて示すことを求める。貼った PDF の書体の CIDSet は、元の文書が書いたもので、書体のプログラムと合わないことがある
 * (中身のある字形だけを示し、空の字形の枠を示さないもの) ので、写さない。CIDSet を要るのは PDF/A-1 (ISO 19005-1 §6.3.5) だけで、
 * Kumiori は PDF/A-1 を書かない (PDF/A-2b・A-3b だけ。pdfStandard.ts の pdfAOf)。PDF/A-1 を足すときは、そのときだけ元のまま写す。
 * 記述子は、/Type が /FontDescriptor の辞書と、書体の辞書の FontDescriptor が指す辞書 (isDescriptor。/Type を書かない作成元のもの)
 */
function withoutCidSet(d: PDFDict, isDescriptor = false): PDFDict {
  if (d.get(PDFName.of('CIDSet')) === undefined) return d;
  const t = d.get(PDFName.of('Type'));
  if (!isDescriptor && (!(t instanceof PDFName) || t.asString() !== '/FontDescriptor')) return d;
  let s = strippedDescriptors.get(d);
  if (!s) {
    s = d.clone(d.context);
    s.delete(PDFName.of('CIDSet'));
    strippedDescriptors.set(d, s);
  }
  return s;
}
const strippedDescriptors = new WeakMap<PDFDict, PDFDict>();
