/**
 * pdfImageEmbed — PDF の画像 (pdfImage.ts で読んだページ) を、組んだ PDF に Form XObject として埋め込む (design/pdf-as-image.md の 2 節)。
 *
 * - pdf-lib の embedPdf・embedPage は使わない (8 節): ページの辞書を丸ごと写すので、注釈の行き先から元の文書の全体が写りうるため。
 *   ここでは、中身の流れ (Contents) と資源 (Resources) と透明のグループ (Group。§11.6.6) だけを、写し手 (pdfImport.ts。pdf-lib の PDFObjectCopier と同じ順) で写す。
 *   写し手は再帰で写すので、写す前に、資源から届くものを繰り返しでたどって、深さ (pdfImageDepth) と数 (pdfImageObjects) を確かめる
 * - Form の流れは、中身の流れを解いてつなぎ (PDFPageEmbedder と同じ)、Flate で詰め直す。BBox は選んだ箱 (§8.10.1 Table 95)、Matrix は単位の行列。
 *   回転 (/Rotate) と、箱の左下を原点に寄せるのは、描く行列で行う (pdfImageMatrix)
 * - 持ち込まないもの (2.2 節): 注釈・しおり・構造の木・名前の付いた行き先・XMP・出力意図・添付。カタログは触らない
 * - 中身の流れの、MCID を持つ BDC を、同じ札の BMC にする (2.3 節。組んだ文書の構造の木を指さない MCID を残さない。
 *   Form の中の MCID は、Form の StructParents と親の木で結び付けるもの: ISO 32000-1 §14.7.4.4。タグ付き PDF でないときも、行き先の無い MCID は
 *   意味を持たないので、いつも外す)。資源の中の入れ子の内容の流れ (Form XObject・タイルの模様・Type3 の字形。§8.10・§8.7.3.2・§9.6.5) の MCID も外し、
 *   XObject の StructParents・StructParent (§14.7.4.4・§14.7.4.3) も消す。写し手が辞書ごと写すので、置き換えた流れを写させる (copierWith)
 * - 圧縮を解くのは、写す前に、縛りの中で (pdfStreamGuard.ts の decodeGuarded)。ページの中身の流れと、資源の中の内容の流れと、ICCBased の色空間の流れ
 *   (PDF/X・PDF/A の検査が解くもの) の合計を pdfImageStreamBytes で縛り、時間を pdfImageLoadMs で縛る。検査 (pdfPageProblems) には、縛りの中で
 *   解けると確かめた流れだけが届く。解いた流れは、解いたバイト列を詰め直したものに置き換えて写す (元の圧縮を、縛りの外の pdf-lib の展開に解かせない)
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, type PDFContext, type PDFObject } from 'pdf-lib';
import { PDFName as OutName, PDFOperator as OutOperator, PDFOperatorNames as Ops, type PDFObject as OutObject, type PDFRef as OutRef } from './pdfObjects';
import { PDFDocument as OutDocument } from './pdfDocument';
import { concatTransformationMatrix, popGraphicsState, pushGraphicsState } from './pdfOperators';
import type { PdfObjectImporter } from './pdfImport';
import { pdfDeflate } from './pdfDeflate';
import { rejoin, thisCall } from './callContext';
import { limits, noteLimitReached } from './limits';
import { msg } from './messages';
import { loadPdfImage, type PdfPageEntry, type PdfRect } from './pdfImage';
import { copierWith, copyDropsKey, copySkips, decodeGuarded } from './pdfStreamGuard';
import { writePdf } from './pdfWriter';

/** 埋め込んだページ */
export interface EmbeddedPdfPage {
  ref: OutRef;
  /** 持ち込まなかった注釈の数 */
  annots: number;
  /** 埋め込んでいない書体の名前 (BaseFont) */
  unembeddedFonts: string[];
}

/** 埋め込む前に読んだページ (中身の流れは解いて MCID を外したもの)。埋め込む前の検査 (pdfPageProblems) と、埋め込み (formInto) に使う */
export interface PreparedPdfPage {
  context: PDFContext;
  resources?: PDFDict;
  group?: PDFObject;
  content: Uint8Array;
  box: PdfRect;
  annots: number;
  unembeddedFonts: string[];
}

/** 埋め込む前の検査で断った理由 (which: どの決まりで断ったか。呼ぶ側が警告にし、仮の枠で描く) */
export interface PdfPageRefusal {
  which: 'pdfx' | 'pdfa' | 'pdfua';
  detail: string;
}
/** 埋め込む前の検査: 断るなら、その理由 */
export type PdfPageGate = (page: PreparedPdfPage) => Promise<PdfPageRefusal | undefined>;

type EmbedResult = EmbeddedPdfPage | { error: string } | { refused: PdfPageRefusal };

/**
 * 文書 1 つ分の、埋め込みの覚え (同じページを 1 つの XObject にし、同じ元の文書の資源 (書体など) を 1 度だけ写す)。
 * forms は、中身の流れ・資源・透明のグループ・箱が同じページを 1 つの XObject にする覚え (違うページが同じ中身の流れを共有するとき、
 * 解き直さず、出力にも 1 度だけ写す)
 */
export interface PdfEmbedCache {
  copiers: Map<PDFContext, PdfObjectImporter>;
  pages: Map<string, Promise<EmbedResult>>;
  forms: Map<string, Promise<EmbedResult>>;
}
export const pdfEmbedCache = (): PdfEmbedCache => ({ copiers: new Map(), pages: new Map(), forms: new Map() });

/**
 * 圧縮を解く大きさと時間の予算。ふつうはページごとに作り、ページの範囲 (横に並べる図) では、範囲の全体で 1 つを分け合う
 * (範囲のページごとに新しく数えると、多くのページが同じ大きな流れを共有する小さな PDF で、手間がページの数の倍になる)。
 * charged: 予算から引いた資源の中の流れ (範囲のページが共有する資源は、1 度だけ引く)
 */
export interface PdfStreamBudget {
  left: number;
  deadline: number;
  charged: Set<PDFRawStream>;
}
export function pdfStreamBudget(): PdfStreamBudget {
  const lim = limits();
  return { left: lim.pdfImageStreamBytes, deadline: Date.now() + lim.pdfImageLoadMs, charged: new Set() };
}

/**
 * PDF の画像のページを埋め込む。読めない・上限を超えたときは { error }、埋め込む前の検査 (gate) が断ったときは { refused }
 * (どちらも、呼ぶ側が警告にし、仮の枠で描く。断ったページは、出力の PDF に何も写さない)
 */
export function embedPdfPage(out: OutDocument, cache: PdfEmbedCache, src: { bytes: Uint8Array; page: number; box: PdfRect }, gate?: PdfPageGate, budget?: PdfStreamBudget): Promise<EmbedResult> {
  // 鍵: 同じバイト列の同じページと箱 (バイト列は、文書ごとの覚えの中で、オブジェクトとして見分ける)
  let ids = byteIds.get(cache);
  if (!ids) byteIds.set(cache, (ids = new Map()));
  let id = ids.get(src.bytes);
  if (id === undefined) ids.set(src.bytes, (id = ids.size));
  const key = `${id}\0${src.page}\0${src.box.join(',')}`;
  let p = cache.pages.get(key);
  if (!p) {
    p = embedOnce(out, cache, src, gate, budget);
    cache.pages.set(key, p);
  }
  return p;
}
const byteIds = new WeakMap<PdfEmbedCache, Map<Uint8Array, number>>();

/**
 * ページの範囲 (横に並べる図) を埋め込む前に、範囲のどのページも読めて、埋め込む前の検査 (gate) を通るかを確かめる (出力には何も写さない)。
 * 範囲の全体で予算 (budget) を分け合う。どれかが読めない・断られたら、その結果を返す (呼ぶ側は範囲の全体を仮の枠にし、どのページも写さない。
 * 先に写すと、どのページからも指されない Form と資源が PDF に残った)。全部が通れば undefined。
 * 確かめの結果は覚えない (分け合った予算で落ちたページを覚えると、後で同じページを 1 ページだけ貼るときも、覚えた誤りで仮の枠になった)
 */
export async function checkPdfPages(srcs: ReadonlyArray<{ bytes: Uint8Array; page: number; box: PdfRect }>, gate: PdfPageGate | undefined, budget: PdfStreamBudget): Promise<{ error: string } | { refused: PdfPageRefusal } | undefined> {
  for (const src of srcs) {
    const prepared = rejoin(thisCall(), await preparePdfPage(src, budget));
    if ('error' in prepared) return prepared;
    const refused = gate && rejoin(thisCall(), await gate(prepared));
    if (refused) return { refused };
  }
  return undefined;
}

async function embedOnce(out: OutDocument, cache: PdfEmbedCache, src: { bytes: Uint8Array; page: number; box: PdfRect }, gate?: PdfPageGate, budget?: PdfStreamBudget): Promise<EmbedResult> {
  // 中身の流れ・資源・透明のグループ・箱が、前に埋め込んだページと同じなら、その XObject を使う (注釈の数だけはページのもの)
  const pdf = rejoin(thisCall(), await loadPdfImage(src.bytes));
  const entry = pdf.ok ? pdf.pages[src.page] : undefined;
  const key = pdf.ok && entry ? formKey(pdf.doc.context, entry, src.box) : undefined;
  const hit = key !== undefined ? cache.forms.get(key) : undefined;
  if (hit) {
    const r = rejoin(thisCall(), await hit);
    return 'ref' in r && entry && pdf.ok ? { ...r, annots: annotsOf(pdf.doc.context, entry.dict) } : r;
  }
  const p = embedPrepared(out, cache, src, gate, budget);
  if (key !== undefined) cache.forms.set(key, p);
  return p;
}

async function embedPrepared(out: OutDocument, cache: PdfEmbedCache, src: { bytes: Uint8Array; page: number; box: PdfRect }, gate?: PdfPageGate, budget?: PdfStreamBudget): Promise<EmbedResult> {
  const prepared = rejoin(thisCall(), await preparePdfPage(src, budget));
  if ('error' in prepared) return prepared;
  const refused = gate && rejoin(thisCall(), await gate(prepared));
  if (refused) return { refused };
  let copier = cache.copiers.get(prepared.context);
  if (!copier) cache.copiers.set(prepared.context, (copier = copierWith(prepared.context, out.context, replaced)));
  return { ref: formInto(out, copier, prepared), annots: prepared.annots, unembeddedFonts: prepared.unembeddedFonts };
}

/**
 * PDF の画像のページを、埋め込む前に用意したもの (preparePdfPlacement。出力の PDF のオブジェクトを作らない)。commitPdfPlacement が、番号を取って写す。
 * form は、中身の流れ・資源・透明のグループ・箱が同じページを 1 つの XObject にする見分け (embedOnce と同じ)
 */
export interface PdfPagePlan {
  prepared: PreparedPdfPage;
  form?: string;
  annots: number;
  unembeddedFonts: string[];
}

/** 用意と埋め込みに分けたときの、文書 1 つ分の覚え (写し手と、埋め込んだ Form XObject。見分けごと) */
export interface PdfPlanCache {
  copiers: Map<PDFContext, PdfObjectImporter>;
  forms: Map<string, OutRef>;
  plans: Map<string, Promise<{ plan: PdfPagePlan } | { error: string } | { refused: PdfPageRefusal }>>;
}
export const pdfPlanCache = (): PdfPlanCache => ({ copiers: new Map(), forms: new Map(), plans: new Map() });

/**
 * PDF の画像のページを、埋め込む前に用意する (読んで、写すものを確かめ、中身の流れを解き、埋め込む前の検査 (gate) にかける。非同期)。
 * 出力の PDF には何も写さない (番号を取らない)。結果は embedPdfPage と同じ形の誤り・断り。同じページと箱は 1 度だけ用意する
 * (ページの範囲で分け合う予算 (budget) を渡したときは覚えない)
 */
export function preparePdfPlacement(cache: PdfPlanCache, src: { bytes: Uint8Array; page: number; box: PdfRect }, gate?: PdfPageGate, budget?: PdfStreamBudget): Promise<{ plan: PdfPagePlan } | { error: string } | { refused: PdfPageRefusal }> {
  let ids = planIds.get(cache);
  if (!ids) planIds.set(cache, (ids = new Map()));
  let id = ids.get(src.bytes);
  if (id === undefined) ids.set(src.bytes, (id = ids.size));
  const key = `${id}\0${src.page}\0${src.box.join(',')}`;
  const hit = budget ? undefined : cache.plans.get(key);
  if (hit) return hit;
  const p = (async () => {
    const pdf = rejoin(thisCall(), await loadPdfImage(src.bytes));
    const entry = pdf.ok ? pdf.pages[src.page] : undefined;
    const form = pdf.ok && entry ? formKey(pdf.doc.context, entry, src.box) : undefined;
    const prepared = rejoin(thisCall(), await preparePdfPage(src, budget));
    if ('error' in prepared) return prepared;
    const refused = gate && rejoin(thisCall(), await gate(prepared));
    if (refused) return { refused };
    return { plan: { prepared, ...(form !== undefined ? { form } : {}), annots: prepared.annots, unembeddedFonts: prepared.unembeddedFonts } };
  })();
  if (!budget) cache.plans.set(key, p);
  return p;
}
const planIds = new WeakMap<PdfPlanCache, Map<Uint8Array, number>>();

/**
 * 用意したページを、出力の PDF に Form XObject として写す (同期。番号を取って入れるだけ)。中身の流れ・資源・透明のグループ・箱が、前に写した
 * ページと同じなら、その XObject を使う (embedPdfPage と同じ)
 */
export function commitPdfPlacement(out: OutDocument, cache: PdfPlanCache, plan: PdfPagePlan): EmbeddedPdfPage {
  const done = plan.form !== undefined ? cache.forms.get(plan.form) : undefined;
  if (done) return { ref: done, annots: plan.annots, unembeddedFonts: plan.unembeddedFonts };
  const prepared = plan.prepared;
  let copier = cache.copiers.get(prepared.context);
  if (!copier) cache.copiers.set(prepared.context, (copier = copierWith(prepared.context, out.context, replaced)));
  const ref = formInto(out, copier, prepared);
  if (plan.form !== undefined) cache.forms.set(plan.form, ref);
  return { ref, annots: plan.annots, unembeddedFonts: plan.unembeddedFonts };
}

/**
 * Form にするものの見分け (中身の流れ (配列なら各要素)・資源・透明のグループのオブジェクトと、箱)。
 * ページに直に書いた小さな辞書 (ページごとの空の資源など) は、書いた中身で見分ける (中の参照は、参照の番号のまま)
 */
function formKey(context: PDFContext, entry: PdfPageEntry, box: PdfRect): string {
  const id = (o: PDFObject | undefined): string => {
    if (o instanceof PDFDict) {
      const text = o.toString();
      if (text.length <= 4096) return `<${text}>`;
    }
    const v = o === undefined ? undefined : o instanceof PDFRef ? context.lookup(o) : o;
    if (v === undefined) return '-';
    let n = objectIds.get(v);
    if (n === undefined) objectIds.set(v, (n = ++objectCount));
    return String(n);
  };
  const raw = entry.dict.get(PDFName.of('Contents'));
  const contents = raw === undefined ? undefined : context.lookup(raw);
  const c = contents instanceof PDFArray ? `[${contents.asArray().map(id).join(' ')}]` : id(contents);
  return `${c}\0${id(entry.inherited.Resources)}\0${id(entry.dict.get(PDFName.of('Group')))}\0${box.join(',')}`;
}
const objectIds = new WeakMap<object, number>();
let objectCount = 0;

/** ページの注釈の数 (持ち込まないもの) */
function annotsOf(context: PDFContext, dict: PDFDict): number {
  const annots = context.lookup(dict.get(PDFName.of('Annots')) ?? PDFArray.withContext(context));
  return annots instanceof PDFArray ? annots.size() : 0;
}

/**
 * ページを読み、写すものの深さと数を確かめ、中身の流れを解いて MCID を外す。
 * budget: 圧縮を解く大きさと時間の予算 (ページの範囲で分け合うもの)。無ければ、このページだけの予算を作る
 */
export async function preparePdfPage(src: { bytes: Uint8Array; page: number; box: PdfRect }, shared?: PdfStreamBudget): Promise<PreparedPdfPage | { error: string }> {
  const pdf = rejoin(thisCall(), await loadPdfImage(src.bytes));
  if (!pdf.ok) return { error: pdf.detail };
  const entry = pdf.pages[src.page];
  if (!entry) return { error: msg('ページがありません', 'no such page') };
  const context = pdf.doc.context;
  const lim = limits();
  const res = entry.inherited.Resources !== undefined ? context.lookup(entry.inherited.Resources) : undefined;
  const resources = res instanceof PDFDict ? res : undefined;
  const group = entry.dict.get(PDFName.of('Group'));
  // 写す前に、届くものの深さと数を確かめる (写し手は再帰)。書体の埋め込みも、ここで見る
  const reach = walk(context, [resources, group].filter((o): o is PDFObject => o !== undefined), lim.pdfImageDepth, lim.pdfImageObjects);
  if ('limit' in reach) {
    noteLimitReached(reach.limit);
    return { error: msg(`リソースの${reach.limit === 'pdfImageDepth' ? '入れ子の深さ' : 'オブジェクトの数'}が上限 ${reach.limit} (${lim[reach.limit]}) を超えます`, `the ${reach.limit === 'pdfImageDepth' ? 'nesting depth' : 'number of objects'} of the resources exceeds the limit ${reach.limit} (${lim[reach.limit]})`) };
  }
  // 中身の流れを解いてつなぐ (大きさは、資源の中の流れと合わせて pdfImageStreamBytes まで。時間は pdfImageLoadMs まで。
  // ページの範囲では、範囲の全体で分け合う)
  const budget = shared ?? pdfStreamBudget();
  const deadline = budget.deadline;
  const failed = (r: 'limit' | 'time' | undefined, what: [string, string]) => {
    if (r === 'limit') {
      noteLimitReached('pdfImageStreamBytes');
      return { error: msg(`${what[0]}の大きさが上限 pdfImageStreamBytes (${lim.pdfImageStreamBytes}) を超えます`, `the ${what[1]} exceed the limit pdfImageStreamBytes (${lim.pdfImageStreamBytes})`) };
    }
    if (r === 'time') {
      noteLimitReached('pdfImageLoadMs');
      return { error: msg(`${what[0]}の圧縮を解く時間が上限 pdfImageLoadMs (${lim.pdfImageLoadMs}) を超えます`, `decompressing the ${what[1]} exceeds the limit pdfImageLoadMs (${lim.pdfImageLoadMs})`) };
    }
    return { error: msg(`${what[0]}の圧縮を解けません`, `cannot decompress the ${what[1]}`) };
  };
  const PAGE: [string, string] = ['中身のストリーム', 'content streams'];
  if (Date.now() > deadline) return failed('time', PAGE);
  const contents = context.lookup(entry.dict.get(PDFName.of('Contents')) ?? PDFArray.withContext(context));
  const streams = contents instanceof PDFArray ? contents.asArray().map((o) => context.lookup(o)) : [contents];
  const parts: Uint8Array[] = [];
  for (const s of streams) {
    if (!(s instanceof PDFStream)) continue;
    const decoded = decodeStream(s, budget.left, deadline);
    if (!(decoded instanceof Uint8Array)) return failed(decoded, PAGE);
    parts.push(decoded, NEWLINE);
    budget.left -= decoded.length + 1;
  }
  // 中身の流れの MCID は、元の文書の構造の木を指すもので、組んだ文書では行き先が無い。タグ付き PDF でないときも意味を持たないので、いつも外す
  const content: Uint8Array = withoutMcids(concat(parts), resources);
  // 資源の中の内容の流れ: 解いて (縛りの中で) MCID を外し、StructParents を消したものに置き換える。ICCBased の流れは、解けることだけを確かめる
  const NESTED: [string, string] = ['リソースの中のストリーム', 'streams in the resources'];
  for (const c of reach.contents) {
    const r = nestedContent(c.stream, c.resources ?? resources, budget, deadline);
    if (r !== true) return failed(r, NESTED);
  }
  for (const icc of reach.icc) {
    const r = checkedLength(icc, budget, deadline);
    if (r !== true) return failed(r, NESTED);
  }
  for (const x of reach.structItems) if (!replaced.has(x)) replaced.set(x, withoutStructKeys(x, x.contents));
  return { context, ...(resources ? { resources } : {}), ...(group !== undefined ? { group } : {}), content, box: src.box, annots: annotsOf(context, entry.dict), unembeddedFonts: reach.unembeddedFonts };
}

/** 読んだページを、doc に Form XObject として写す (資源と透明のグループは copier で写す) */
function formInto(doc: OutDocument, copier: PdfObjectImporter, p: PreparedPdfPage): OutRef {
  const dict: Record<string, OutObject | string | number | number[]> = {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [...p.box],
    Matrix: [1, 0, 0, 1, 0, 0],
    Resources: p.resources ? copier.copy(p.resources) : doc.context.obj({}),
  };
  if (p.group !== undefined) dict.Group = copier.copy(p.group);
  return doc.context.register(doc.context.flateStream(p.content, dict as never));
}

/** 検査の土台に置く出力意図 (PDF/X は GTS_PDFX、PDF/A は GTS_PDFA1。色空間は組んだ PDF の出力意図と同じにする) */
export interface ProbeIntent {
  s: 'GTS_PDFX' | 'GTS_PDFA1';
  space: 'RGB' | 'CMYK';
}

/**
 * 埋め込む前の、ページ 1 つの検査 (design/pdf-as-image.md の 2.4 節)。そのページだけを描いた試しの PDF と、何も描かない土台の PDF を作り、
 * 同じ検査 (書き出した PDF の全体を調べる verify: pdfxVerify.ts・pdfaVerify.ts) にかけて、土台に無い問題だけを返す
 * (文書の全体の決まり (Info・XMP・出力意図など) の問題は、両方に同じに出るので打ち消し合う)
 */
export async function pdfPageProblems(p: PreparedPdfPage, verify: (bytes: Uint8Array) => Promise<string[]>, intent: ProbeIntent): Promise<string[]> {
  const make = async (withPage: boolean) => {
    const doc = OutDocument.create({ updateMetadata: false });
    const page = doc.addPage([Math.max(1, p.box[2] - p.box[0]), Math.max(1, p.box[3] - p.box[1])]);
    // 出力意図 (検査が色空間を決めるのに読む ICC の頭だけを持つ、試しのもの)
    const icc = new Uint8Array(128);
    const put = (o: number, t: string) => [...t].forEach((c, i) => (icc[o + i] = c.charCodeAt(0)));
    icc[8] = 2;
    put(12, intent.s === 'GTS_PDFX' ? 'prtr' : 'mntr');
    put(16, intent.space === 'CMYK' ? 'CMYK' : 'RGB ');
    put(36, 'acsp');
    const profile = doc.context.register(doc.context.stream(icc, { N: intent.space === 'CMYK' ? 4 : 3 }));
    doc.catalog.set(OutName.of('OutputIntents'), doc.context.obj([doc.context.obj({ Type: 'OutputIntent', S: intent.s, OutputConditionIdentifier: 'Custom', DestOutputProfile: profile })]));
    if (withPage) {
      const ref = formInto(doc, copierWith(p.context, doc.context, replaced), p);
      const name = page.node.newXObject('KmP', ref);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, -p.box[0], -p.box[1]), OutOperator.of(Ops.DrawObject, [name]), popGraphicsState());
    }
    return rejoin(thisCall(), await writePdf(doc, { objectStreams: false, addDefaultPage: false }));
  };
  const base = new Set(rejoin(thisCall(), await verify(rejoin(thisCall(), await make(false)))));
  return rejoin(thisCall(), await verify(rejoin(thisCall(), await make(true)))).filter((m) => !base.has(m));
}

const NEWLINE = Uint8Array.of(0x0a);
const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** 流れの圧縮を解く (left バイトまで。deadline を過ぎたら 'time'、解けなければ undefined) */
function decodeStream(s: PDFStream, left: number, deadline: number): ReturnType<typeof decodeGuarded> {
  if (s instanceof PDFRawStream) return decodeGuarded(s.dict, s.contents, left, deadline);
  try {
    const b = (s as unknown as { getUnencodedContents?: () => Uint8Array }).getUnencodedContents?.();
    return b && b.length > left ? 'limit' : b;
  } catch {
    return undefined;
  }
}

/**
 * 置き換えた流れ (元の文書の流れ → MCID を外し、StructParents・StructParent を消した流れ)。元の文書は読んだバイト列ごとに 1 度だけ読む (pdfImage.ts) ので、
 * 流れのオブジェクトで覚える。写し手 (copierWith) が、写すときに置き換える
 */
const replaced = new WeakMap<PDFStream, PDFStream>();
/** 解いた長さ (置き換えなかった流れも。同じ流れを 2 度解かない。上限の違う呼び出しでも、長さは同じ) */
const decodedLengths = new WeakMap<PDFStream, number>();

/**
 * 流れの辞書から、構造の木と結び付ける項目 (StructParents・StructParent。ISO 32000-1 §14.7.4.3・§14.7.4.4) を消した流れ。
 * decoded なら、contents は縛りの中で解いたバイト列で、Flate で詰め直す。予測 (Predictor。§7.4.4.4) は、縛りの展開も当てないので、
 * 終わりの段の DecodeParms を残す (詰め直したものを読み手が解いて予測を当てれば、元と同じになる)
 */
function withoutStructKeys(s: PDFRawStream, contents: Uint8Array, decoded = false): PDFRawStream {
  const dict = s.dict.clone();
  dict.delete(PDFName.of('StructParents'));
  dict.delete(PDFName.of('StructParent'));
  if (!decoded) return PDFRawStream.of(dict, contents);
  const parms = s.dict.lookup(PDFName.of('DecodeParms'));
  const last = parms instanceof PDFArray ? (parms.size() ? s.dict.context.lookup(parms.get(parms.size() - 1)) : undefined) : parms;
  for (const k of ['Filter', 'DecodeParms', 'Length', 'DL']) dict.delete(PDFName.of(k));
  // 詰め直しは、書き出す PDF のほかのストリームと同じ圧縮 (pdfDeflate.ts) で行う (読み手の pdf-lib の圧縮 (pako 1) は使わない)
  const out = PDFRawStream.of(s.dict.context.obj({ Filter: 'FlateDecode' }), pdfDeflate(contents));
  for (const [k, v] of dict.entries()) out.dict.set(k, v);
  if (last instanceof PDFDict && last.get(PDFName.of('Predictor')) !== undefined) out.dict.set(PDFName.of('DecodeParms'), last);
  return out;
}

/** 解いた長さを確かめる (覚えた長さがあれば、それで)。予算から引く */
function checkedLength(s: PDFRawStream, budget: PdfStreamBudget, deadline: number): true | 'limit' | 'time' {
  if (budget.charged.has(s)) return true;
  let n = decodedLengths.get(s);
  if (n === undefined) {
    const d = decodeGuarded(s.dict, s.contents, budget.left, deadline);
    // 解けない流れ (方式の分からないものなど) は、検査も解けないので、そのまま写す
    if (d === undefined) n = 0;
    else if (!(d instanceof Uint8Array)) return d;
    else {
      n = d.length;
      // 解いたものに置き換えて写す (縛りの展開と pdf-lib の展開は、壊れたデータで食い違いうる。検査が元の圧縮を縛り無しに解かないように)
      replaced.set(s, withoutStructKeys(s, d, true));
    }
    decodedLengths.set(s, n);
  }
  if (n > budget.left) return 'limit';
  budget.left -= n;
  budget.charged.add(s);
  return true;
}

/** 資源の中の内容の流れ: 縛りの中で解き、MCID を外す。変わったか StructParents があれば、置き換えた流れを覚える */
function nestedContent(s: PDFRawStream, resources: PDFDict | undefined, budget: PdfStreamBudget, deadline: number): true | 'limit' | 'time' | undefined {
  if (budget.charged.has(s)) return true;
  const n = decodedLengths.get(s);
  if (n !== undefined) {
    if (n > budget.left) return 'limit';
    budget.left -= n;
    budget.charged.add(s);
    return true;
  }
  const d = decodeGuarded(s.dict, s.contents, budget.left, deadline);
  if (d === undefined) {
    // 解けない流れ (方式の分からないものなど) は、そのまま写す (描けないのは元の文書でも同じ)。構造の木と結び付ける項目だけは消す
    if (hasStructKeys(s.dict)) replaced.set(s, withoutStructKeys(s, s.contents));
    decodedLengths.set(s, 0);
    return true;
  }
  if (!(d instanceof Uint8Array)) return d;
  decodedLengths.set(s, d.length);
  budget.left -= d.length;
  budget.charged.add(s);
  // MCID を外し、いつも解いたものに置き換えて写す。縛りの展開 (inflateFast) は壊れたデータ (出力の始まりより前を指す距離など) で止めるが、
  // pdf-lib の展開は止まらずに続けうるので、元の圧縮のまま写すと、写した後の検査 (pdfPageProblems の PDF/X・PDF/A の検査) や読み手が、縛り無しに解く
  replaced.set(s, withoutStructKeys(s, withoutMcids(d, resources), true));
  return true;
}

const hasStructKeys = (d: PDFDict) => d.get(PDFName.of('StructParents')) !== undefined || d.get(PDFName.of('StructParent')) !== undefined;

/** 資源から届くもの (walk の結果) */
interface Reach {
  unembeddedFonts: string[];
  /** 内容の流れ (Form XObject・タイルの模様・Type3 の字形) と、その中の名前を引く資源 (無ければ、ページの資源) */
  contents: Array<{ stream: PDFRawStream; resources?: PDFDict }>;
  /** ICCBased の色空間の流れ (§8.6.5.5) */
  icc: PDFRawStream[];
  /** 内容の流れでない XObject (画像など) で、StructParent・StructParents を持つもの */
  structItems: PDFRawStream[];
}

/**
 * 資源から届くものを繰り返しでたどる (深さと数を縛る)。書体の辞書 (Type Font) で、Type3 でなく、FontDescriptor に FontFile・FontFile2・FontFile3 の無いもの
 * (Type0 は子の書体の FontDescriptor) の名前も集める (埋め込んでいない書体。ISO 32000-1 §9.8)。
 * 内容の流れ (Form XObject (§8.10)・タイルの模様 (PatternType 1。§8.7.3.2)・Type3 の書体の字形 (CharProcs。§9.6.5)。pdfContentStreams.ts と同じ見分け方) と、
 * ICCBased の色空間の流れと、構造の木と結び付ける項目を持つほかの流れも集める
 */
function walk(context: PDFContext, roots: PDFObject[], maxDepth: number, maxObjects: number): Reach | { limit: 'pdfImageDepth' | 'pdfImageObjects' } {
  const seen = new Set<PDFObject>();
  const fonts = new Set<string>();
  const contents = new Map<PDFRawStream, PDFDict | undefined>();
  const icc = new Set<PDFRawStream>();
  const structItems = new Set<PDFRawStream>();
  const resourcesOf = (d: PDFDict) => {
    const r = d.lookup(PDFName.of('Resources'));
    return r instanceof PDFDict ? r : undefined;
  };
  // 写し手 (pdfImport.ts) と同じ順 (項目を前から、初めて見たものの中へ先に入る) でたどり、写し手の再帰の深さを、そのまま深さとして数える
  // (後ろから取り出す積み方では、平らな配列に並べた長い鎖の節を、どれも浅い所で見たことになり、写し手の再帰がスタックを使い切っていた)。
  // 写し手が写さないもの (copySkips) の中へは入らない
  const frames: Array<{ kids: PDFObject[]; i: number; depth: number }> = [{ kids: roots, i: 0, depth: 0 }];
  while (frames.length) {
    const top = frames[frames.length - 1];
    if (top.i >= top.kids.length) {
      frames.pop();
      continue;
    }
    const raw = top.kids[top.i++];
    const depth = top.depth + 1;
    const o = raw instanceof PDFRef ? context.lookup(raw) : raw;
    if (o === undefined || seen.has(o)) continue;
    seen.add(o);
    if (seen.size > maxObjects) return { limit: 'pdfImageObjects' };
    if (depth > maxDepth) return { limit: 'pdfImageDepth' };
    if ((o instanceof PDFDict || o instanceof PDFStream) && copySkips(o)) continue;
    const dict = o instanceof PDFDict ? o : o instanceof PDFStream ? o.dict : undefined;
    if (o instanceof PDFRawStream) {
      const pt = o.dict.lookup(PDFName.of('PatternType'));
      if (nameOf(o.dict.lookup(PDFName.of('Subtype'))) === 'Form' || (pt instanceof PDFNumber && pt.asNumber() === 1)) {
        if (!contents.has(o)) contents.set(o, resourcesOf(o.dict));
      } else if (hasStructKeys(o.dict)) structItems.add(o);
    }
    if (dict) {
      if (isUnembeddedFont(dict)) fonts.add(nameOf(dict.lookup(PDFName.of('BaseFont'))) ?? '?');
      if (nameOf(dict.lookup(PDFName.of('Subtype'))) === 'Type3') {
        const procs = dict.lookup(PDFName.of('CharProcs'));
        if (procs instanceof PDFDict)
          for (const v of procs.values()) {
            const g = v instanceof PDFRef ? context.lookup(v) : v;
            if (g instanceof PDFRawStream && !contents.has(g)) contents.set(g, resourcesOf(dict));
          }
      }
      const stream = o instanceof PDFStream;
      frames.push({ kids: dict.entries().filter(([k]) => !copyDropsKey(k.asString().slice(1), stream)).map(([, v]) => v), i: 0, depth });
    } else if (o instanceof PDFArray) {
      if (o.size() >= 2 && nameOf(o.lookup(0)) === 'ICCBased') {
        const p = o.lookup(1);
        if (p instanceof PDFRawStream) icc.add(p);
      }
      frames.push({ kids: o.asArray(), i: 0, depth });
    }
  }
  for (const s of contents.keys()) structItems.delete(s);
  return { unembeddedFonts: [...fonts].sort(), contents: [...contents].map(([stream, resources]) => ({ stream, ...(resources ? { resources } : {}) })), icc: [...icc], structItems: [...structItems] };
}

const nameOf = (o: PDFObject | undefined) => (o instanceof PDFName ? o.asString().slice(1) : undefined);

function isUnembeddedFont(d: PDFDict): boolean {
  if (nameOf(d.lookup(PDFName.of('Type'))) !== 'Font') return false;
  const sub = nameOf(d.lookup(PDFName.of('Subtype')));
  if (sub === 'Type3' || sub === 'Type0') return false;
  const desc = d.lookup(PDFName.of('FontDescriptor'));
  if (!(desc instanceof PDFDict)) return true;
  return !['FontFile', 'FontFile2', 'FontFile3'].some((k) => desc.get(PDFName.of(k)) !== undefined);
}

/**
 * 中身の流れの、MCID を持つ BDC (札と、MCID を持つ属性の辞書。じかに書いた辞書か、資源の Properties の名前) を、同じ札の BMC にする
 * (ISO 32000-1 §14.6: BDC は札と属性、BMC は札だけ。EMC との釣り合いは変わらない)。命令の区切りは §7.8.2・§7.3 の字の決まりで読む
 * (文字列・16 進の文字列・注釈・辞書・内容の流れの中の画像 (BI … ID … EI) の中は、命令として読まない)
 */
export function withoutMcids(content: Uint8Array, resources: PDFDict | undefined): Uint8Array {
  const props = resources?.lookup(PDFName.of('Properties'));
  const hasMcid = (name: string) => {
    const p = props instanceof PDFDict ? props.lookup(PDFName.of(name)) : undefined;
    return p instanceof PDFDict && p.get(PDFName.of('MCID')) !== undefined;
  };
  const out: Uint8Array[] = [];
  let copied = 0;
  // 命令の前の値の並び (始まりの位置と、種類・中身)
  let operands: Array<{ start: number; end: number; kind: 'name' | 'dict' | 'other'; text: string }> = [];
  const n = content.length;
  const isWs = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;
  const isDelim = (c: number) => c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;
  const latin1 = (a: number, b: number) => String.fromCharCode(...content.subarray(a, Math.min(b, a + 4096)));
  let i = 0;
  // 直前に ID を探した位置と、見つけた位置 (無ければ n)。idFrom から idAt までの所から探しても、結果は idAt
  let idFrom = Infinity;
  let idAt = -1;
  const skipString = () => {
    let depth = 0;
    for (; i < n; i++) {
      const c = content[i];
      if (c === 0x5c) i++;
      else if (c === 0x28) depth++;
      else if (c === 0x29 && --depth === 0) {
        i++;
        return;
      }
    }
  };
  /** 辞書 (<< … >>) を読み飛ばす (入れ子の辞書・文字列も) */
  const skipDict = () => {
    let depth = 0;
    while (i < n) {
      if (content[i] === 0x3c && content[i + 1] === 0x3c) {
        depth++;
        i += 2;
      } else if (content[i] === 0x3e && content[i + 1] === 0x3e) {
        depth--;
        i += 2;
        if (depth === 0) return;
      } else if (content[i] === 0x28) skipString();
      else if (content[i] === 0x25) while (i < n && content[i] !== 0x0a && content[i] !== 0x0d) i++;
      else i++;
    }
  };
  while (i < n) {
    const c = content[i];
    if (isWs(c)) {
      i++;
      continue;
    }
    const start = i;
    if (c === 0x25) {
      while (i < n && content[i] !== 0x0a && content[i] !== 0x0d) i++;
      continue;
    }
    if (c === 0x28) {
      skipString();
      operands.push({ start, end: i, kind: 'other', text: '' });
      continue;
    }
    if (c === 0x3c && content[i + 1] === 0x3c) {
      skipDict();
      operands.push({ start, end: i, kind: 'dict', text: latin1(start, i) });
      continue;
    }
    if (c === 0x3c) {
      while (i < n && content[i] !== 0x3e) i++;
      i++;
      operands.push({ start, end: i, kind: 'other', text: '' });
      continue;
    }
    if (c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d) {
      i++;
      operands.push({ start, end: i, kind: 'other', text: '' });
      continue;
    }
    if (c === 0x2f) {
      i++;
      while (i < n && !isWs(content[i]) && !isDelim(content[i])) i++;
      operands.push({ start, end: i, kind: 'name', text: latin1(start + 1, i) });
      continue;
    }
    while (i < n && !isWs(content[i]) && !isDelim(content[i])) i++;
    if (i === start) {
      i++;
      continue;
    }
    const word = latin1(start, i);
    if (/^[+-]?(\d+(?:\.\d*)?|\.\d+)$/.test(word) || word === 'true' || word === 'false' || word === 'null') {
      operands.push({ start, end: i, kind: 'other', text: word });
      continue;
    }
    // 命令
    if (word === 'BDC' && operands.length >= 2) {
      const tag = operands[operands.length - 2];
      const prop = operands[operands.length - 1];
      const mcid = prop.kind === 'dict' ? /\/MCID(?![A-Za-z0-9#])/.test(prop.text) : prop.kind === 'name' && hasMcid(decodeName(prop.text));
      if (tag.kind === 'name' && mcid) {
        out.push(content.subarray(copied, prop.start), BMC);
        copied = i;
      }
    } else if (word === 'BI') {
      // 内容の流れの中の画像: ID の後ろの画素は、EI (前後が空白) まで読み飛ばす (§8.9.7)。
      // 探した結果を覚えて、ID の無い BI を並べた流れで、BI ごとに終わりまで探し直さない (探す手間が BI の数 × 流れの長さになっていた)
      if (!(idFrom <= i && i <= idAt)) {
        idFrom = i;
        idAt = findToken(content, i, 'ID');
        if (idAt < 0) idAt = n;
      }
      const id = idAt < n ? idAt : -1;
      if (id >= 0) {
        let j = id + 3;
        while (j + 2 < n && !(isWs(content[j - 1]) && content[j] === 0x45 && content[j + 1] === 0x49 && (j + 2 >= n || isWs(content[j + 2]) || isDelim(content[j + 2])))) j++;
        i = Math.min(n, j + 2);
      }
    }
    operands = [];
  }
  if (!copied) return content;
  out.push(content.subarray(copied));
  return concat(out);
}

const BMC = new TextEncoder().encode('BMC');

/** 名前の #xx を戻す (§7.3.5) */
const decodeName = (s: string) => s.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/** from から後ろで、前後が空白・区切りの語 word の位置 (無ければ -1) */
function findToken(b: Uint8Array, from: number, word: string): number {
  const w = [...word].map((c) => c.charCodeAt(0));
  const ws = (c: number | undefined) => c === undefined || c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;
  for (let i = from; i + w.length <= b.length; i++) if (w.every((c, k) => b[i + k] === c) && ws(b[i - 1]) && ws(b[i + w.length])) return i;
  return -1;
}

/**
 * 埋め込んだページを置く行列 (PDF の座標。左下が (x, y)、大きさ width × height (pt) の枠に置く)。
 * 箱の左下を原点に寄せ、/Rotate の分を時計回りに回し (ISO 32000-1 Table 30)、枠の大きさに伸ばす
 */
export function pdfImageMatrix(box: PdfRect, rotate: 0 | 90 | 180 | 270, x: number, y: number, width: number, height: number): [number, number, number, number, number, number] {
  const w0 = box[2] - box[0];
  const h0 = box[3] - box[1];
  // 回す行列 (箱を原点に寄せた座標から、回した後の座標へ)。回した後の大きさは dw × dh
  const r: [number, number, number, number, number, number] =
    rotate === 90 ? [0, -1, 1, 0, 0, w0] : rotate === 180 ? [-1, 0, 0, -1, w0, h0] : rotate === 270 ? [0, 1, -1, 0, h0, 0] : [1, 0, 0, 1, 0, 0];
  const [dw, dh] = rotate === 90 || rotate === 270 ? [h0, w0] : [w0, h0];
  const sx = width / dw;
  const sy = height / dh;
  // T(x, y) · S(sx, sy) · R · T(−x0, −y0)
  const [a, b, c, d, e, f] = r;
  const e2 = e - a * box[0] - c * box[1];
  const f2 = f - b * box[0] - d * box[1];
  return [sx * a, sy * b, sx * c, sy * d, sx * e2 + x, sy * f2 + y];
}
