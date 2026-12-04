/**
 * pdfDocument — 書き出す PDF の文書とページ (ISO 32000-2 §7.7 の文書の構造)。
 *
 * 文書の catalog (§7.7.2)・ページの木 (§7.7.3.2。1 段)・ページ (§7.7.3.3)・文書の情報の辞書 (§14.3.3) と、ページの中身のストリームを持つ。
 * 前は pdf-lib の PDFDocument・PDFPage を使っていた。番号の取り方・辞書の項目の並び・既定の値は pdf-lib 1.17.1 と同じにしてある
 * (同じ PDF のバイト列になる):
 *  - 作ったとき: ページの木 (1)・catalog (2)・情報の辞書 (3。updateMetadata のとき。Producer・ModDate・Creator・CreationDate の順に入れる)
 *  - ページを足したとき: ページの辞書 (Type・Parent・Resources・MediaBox) の番号を取り、木の Kids に足す。初めて描いたときに、中身のストリームの番号を取り、
 *    Resources に Font・XObject・ExtGState、ページに Annots と Contents を足す
 * ページの中身の命令は、ページが持つ (pushOperators)。描き終えたら seal で、圧縮したバイト列のストリームに置き換える
 * (前は pdfLibPatches.ts の sealPageContents が、pdf-lib のページの中の欄を差し替えていた)。
 */
import { KumioriError } from './errors';
import { msg } from './messages';
import { PDFArray, PDFContentStream, PDFContext, PDFDict, PDFHexString, PDFName, PDFNumber, PDFObject, PDFRawStream, PDFRef, PDFStream, PDFString, type Deflate, type PDFOperator } from './pdfObjects';
import { filledRectangle, type Color } from './pdfOperators';
import { pdfDeflate } from './pdfDeflate';

const N = PDFName.of;

/** ページの木 (§7.7.3.2) */
export class PDFPageTree extends PDFDict {
  static create(context: PDFContext): PDFPageTree {
    const t = new PDFPageTree(new Map(), context);
    t.set(N('Type'), N('Pages'));
    t.set(N('Kids'), context.obj([]));
    t.set(N('Count'), context.obj(0));
    return t;
  }
  Kids(): PDFArray {
    return this.lookup(N('Kids'), PDFArray);
  }
  Count(): PDFNumber {
    return this.lookup(N('Count'), PDFNumber);
  }
  /** 終わりにページを足す (Count を 1 増やす) */
  pushLeaf(ref: PDFRef): void {
    this.set(N('Count'), PDFNumber.of(this.Count().asNumber() + 1));
    this.Kids().push(ref);
  }
}

/** ページの辞書 (§7.7.3.3) */
export class PDFPageLeaf extends PDFDict {
  static create(context: PDFContext, parent: PDFRef): PDFPageLeaf {
    const p = new PDFPageLeaf(new Map(), context);
    p.set(N('Type'), N('Page'));
    p.set(N('Parent'), parent);
    p.set(N('Resources'), context.obj({}));
    p.set(N('MediaBox'), context.obj([0, 0, 612, 792]));
    return p;
  }
  private normalized = false;
  Contents(): PDFStream | PDFArray | undefined {
    return this.lookup(N('Contents')) as PDFStream | PDFArray | undefined;
  }
  Annots(): PDFArray | undefined {
    return this.lookupMaybe(N('Annots'), PDFArray);
  }
  Resources(): PDFDict | undefined {
    return this.lookupMaybe(N('Resources'), PDFDict);
  }
  MediaBox(): PDFArray {
    return this.lookup(N('MediaBox'), PDFArray);
  }
  setParent(ref: PDFRef): void {
    this.set(N('Parent'), ref);
  }
  /** 資源の辞書に Font・XObject・ExtGState を、ページに Annots を入れる (無ければ空のもの。pdf-lib の normalize と同じ順) */
  normalize(): void {
    this.normalizedEntries();
  }
  normalizedEntries() {
    if (!this.normalized) {
      const ctx = this.context;
      const res = this.Resources() ?? ctx.obj({});
      this.set(N('Resources'), res);
      for (const k of ['Font', 'XObject', 'ExtGState']) res.set(N(k), res.lookupMaybe(N(k), PDFDict) ?? ctx.obj({}));
      this.set(N('Annots'), this.Annots() ?? ctx.obj([]));
      this.normalized = true;
    }
    const Resources = this.Resources()!;
    return {
      Annots: this.Annots()!,
      Resources,
      Contents: this.Contents() as PDFArray | undefined,
      Font: Resources.lookup(N('Font'), PDFDict),
      XObject: Resources.lookup(N('XObject'), PDFDict),
      ExtGState: Resources.lookup(N('ExtGState'), PDFDict),
    };
  }
  addContentStream(ref: PDFRef): void {
    const Contents = this.normalizedEntries().Contents ?? this.context.obj([]);
    this.set(N('Contents'), Contents);
    Contents.push(ref);
  }
  addAnnot(ref: PDFRef): void {
    this.normalizedEntries().Annots.push(ref);
  }
  /** 資源の名前を、tag-数 の形で新しく取って入れる (pdf-lib の newFontDictionary・newXObject・newExtGState と同じ名前の取り方) */
  private newResource(kind: 'Font' | 'XObject' | 'ExtGState', tag: string, value: PDFRef | PDFDict): PDFName {
    const dict = this.normalizedEntries()[kind];
    const key = dict.uniqueKey(tag);
    dict.set(key, value);
    return key;
  }
  newFontDictionary(tag: string, ref: PDFRef): PDFName {
    return this.newResource('Font', tag, ref);
  }
  newXObject(tag: string, ref: PDFRef): PDFName {
    return this.newResource('XObject', tag, ref);
  }
  newExtGState(tag: string, value: PDFRef | PDFDict): PDFName {
    return this.newResource('ExtGState', tag, value);
  }
}

/** 文書の catalog (§7.7.2) */
export class PDFCatalog extends PDFDict {
  static create(context: PDFContext, pages: PDFRef): PDFCatalog {
    const c = new PDFCatalog(new Map(), context);
    c.set(N('Type'), N('Catalog'));
    c.set(N('Pages'), pages);
    return c;
  }
  Pages(): PDFPageTree {
    return this.lookup(N('Pages'), PDFDict) as PDFPageTree;
  }
}

const sealed = () => {
  throw new KumioriError('internal/page-sealed', msg('PDF: 描画し終えたページに命令を追加しようとしました (seal の後)', 'PDF: tried to add operators to a page that was already finished (after seal)'));
};

/** ページ */
export class PDFPage {
  /** 中身のストリーム (初めて描いたときに作る。seal の後は null) */
  private contentStream?: PDFContentStream | null;
  private contentStreamRef?: PDFRef;
  constructor(
    readonly node: PDFPageLeaf,
    readonly ref: PDFRef,
    readonly doc: PDFDocument,
  ) {}
  /** 中身のストリーム (無ければ作って番号を取り、ページの Contents に足す) */
  private stream(): PDFContentStream {
    if (this.contentStream === null) return sealed();
    if (this.contentStream) return this.contentStream;
    const ctx = this.doc.context;
    this.contentStream = PDFContentStream.of(ctx.obj({}), []);
    this.contentStreamRef = ctx.register(this.contentStream);
    this.node.addContentStream(this.contentStreamRef);
    return this.contentStream;
  }
  /** 命令を足す */
  pushOperators(...operators: PDFOperator[]): void {
    this.stream().push(...operators);
  }
  /**
   * 中身の命令の並び (pushOperators が足していく配列そのもの)。後ろを切り取れば、描いた命令を取り出せる
   * (PdfPainter.group が、不透明度のグループの中身を Form XObject に移すのに使う)
   */
  operators(): PDFOperator[] {
    return this.stream().operators;
  }
  /**
   * 描き終えた中身のストリームを、保存のときと同じに圧縮したバイト列のストリーム (PDFRawStream) に、同じ番号のまま置き換える
   * (命令を保存まで持たない。数千ページの文書では、命令だけで数百 MB になる)。圧縮は deflate を渡せば deflate、無ければ文脈の圧縮の関数。
   * 辞書は、中身のストリームの辞書をそのまま使う (Filter は作ったときに入っていて、Length は書くときに入る) ので、書き出す PDF は同じ。
   * 置き換えた後で命令を足そうとしたら誤りにする (黙って捨てない)。何も描いていないページは、置き換えるものが無い
   */
  seal(deflate?: Deflate): void {
    const s = this.contentStream;
    if (!s) return;
    this.doc.context.assign(this.contentStreamRef!, sealContentStream(s, deflate));
    this.contentStream = null;
  }
  setMediaBox(x: number, y: number, width: number, height: number): void {
    this.node.set(N('MediaBox'), this.doc.context.obj([x, y, x + width, y + height]));
  }
  setCropBox(x: number, y: number, width: number, height: number): void {
    this.node.set(N('CropBox'), this.doc.context.obj([x, y, x + width, y + height]));
  }
  setBleedBox(x: number, y: number, width: number, height: number): void {
    this.node.set(N('BleedBox'), this.doc.context.obj([x, y, x + width, y + height]));
  }
  setTrimBox(x: number, y: number, width: number, height: number): void {
    this.node.set(N('TrimBox'), this.doc.context.obj([x, y, x + width, y + height]));
  }
  setArtBox(x: number, y: number, width: number, height: number): void {
    this.node.set(N('ArtBox'), this.doc.context.obj([x, y, x + width, y + height]));
  }
  private box(name: string): { x: number; y: number; width: number; height: number } | undefined {
    const a = this.node.lookupMaybe(N(name), PDFArray);
    if (!a) return undefined;
    const [x0, y0, x1, y1] = [0, 1, 2, 3].map((i) => a.lookup(i, PDFNumber).asNumber());
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }
  getMediaBox(): { x: number; y: number; width: number; height: number } {
    return this.box('MediaBox')!;
  }
  /** CropBox (無ければ MediaBox) */
  getCropBox(): { x: number; y: number; width: number; height: number } {
    return this.box('CropBox') ?? this.getMediaBox();
  }
  /** BleedBox (無ければ CropBox) */
  getBleedBox(): { x: number; y: number; width: number; height: number } {
    return this.box('BleedBox') ?? this.getCropBox();
  }
  /** MediaBox の大きさ */
  getSize(): { width: number; height: number } {
    const { width, height } = this.getMediaBox();
    return { width, height };
  }
  getWidth(): number {
    return this.getSize().width;
  }
  getHeight(): number {
    return this.getSize().height;
  }
  /** 塗った矩形 (pdf-lib の drawRectangle の、塗りの色だけ・線の幅 0 のときと同じ命令) */
  drawRectangle(o: { x: number; y: number; width: number; height: number; color: Color; borderWidth?: 0 }): void {
    this.pushOperators(...filledRectangle(o.x, o.y, o.width, o.height, o.color));
  }
}

/** 命令の並びのストリーム (Form XObject など) を、圧縮したバイト列のストリームにする (PDFPage.seal と同じ圧縮) */
export function sealContentStream(s: PDFContentStream, deflate?: Deflate): PDFRawStream {
  const contents = !s.encode ? s.getUnencodedContents() : deflate ? deflate(s.getUnencodedContents()) : s.getContents();
  return PDFRawStream.of(s.dict, contents);
}

/** 文書を作るときの指定 */
export interface PDFDocumentOptions {
  /** 圧縮するストリームを圧縮する関数 (既定は pdfDeflate.ts の pdfDeflate) */
  deflate?: Deflate;
  /** 情報の辞書に、作った日時・変えた日時・作ったソフトを入れる (既定 true。pdf-lib の updateMetadata と同じ値を入れる) */
  updateMetadata?: boolean;
}

/** 書き出す PDF の文書 */
export class PDFDocument {
  static create(opts: PDFDocumentOptions = {}): PDFDocument {
    const context = PDFContext.create(opts.deflate ?? pdfDeflate);
    const pagesRef = context.register(PDFPageTree.create(context));
    context.trailerInfo.Root = context.register(PDFCatalog.create(context, pagesRef));
    return new PDFDocument(context, opts.updateMetadata ?? true);
  }
  readonly catalog: PDFCatalog;
  private readonly pages: PDFPage[] = [];
  private constructor(
    readonly context: PDFContext,
    updateMetadata: boolean,
  ) {
    this.catalog = context.lookup(context.trailerInfo.Root) as PDFCatalog;
    if (updateMetadata) {
      // pdf-lib の PDFDocument.create と同じ値と順 (Kumiori は、後でどれも書き直す)
      const lib = 'pdf-lib (https://github.com/Hopding/pdf-lib)';
      const now = new Date();
      this.setProducer(lib);
      this.setModificationDate(now);
      const info = this.infoDict();
      if (!info.get(N('Creator'))) this.setCreator(lib);
      if (!info.get(N('CreationDate'))) this.setCreationDate(now);
    }
  }
  /** 情報の辞書 (無ければ作って番号を取る) */
  private infoDict(): PDFDict {
    const existing = this.context.lookup(this.context.trailerInfo.Info);
    if (existing instanceof PDFDict) return existing;
    const info = this.context.obj({});
    this.context.trailerInfo.Info = this.context.register(info);
    return info;
  }
  private infoText(key: string): string | undefined {
    const v = this.infoDict().lookup(N(key));
    if (v === undefined) return undefined;
    if (!(v instanceof PDFString) && !(v instanceof PDFHexString)) throw new KumioriError('internal/pdf-object-type', msg(`PDF: 文書の情報の ${key} が文字列でありません`, `PDF: the document information ${key} is not a string`));
    return v.decodeText();
  }
  getTitle = () => this.infoText('Title');
  getAuthor = () => this.infoText('Author');
  getSubject = () => this.infoText('Subject');
  getKeywords = () => this.infoText('Keywords');
  getCreator = () => this.infoText('Creator');
  getProducer = () => this.infoText('Producer');
  setTitle(v: string): void {
    this.infoDict().set(N('Title'), PDFHexString.fromText(v));
  }
  setAuthor(v: string): void {
    this.infoDict().set(N('Author'), PDFHexString.fromText(v));
  }
  setSubject(v: string): void {
    this.infoDict().set(N('Subject'), PDFHexString.fromText(v));
  }
  /** キーワード (空白で区切って 1 つの文字列にする) */
  setKeywords(v: string[]): void {
    this.infoDict().set(N('Keywords'), PDFHexString.fromText(v.join(' ')));
  }
  setCreator(v: string): void {
    this.infoDict().set(N('Creator'), PDFHexString.fromText(v));
  }
  setProducer(v: string): void {
    this.infoDict().set(N('Producer'), PDFHexString.fromText(v));
  }
  setCreationDate(d: Date): void {
    this.infoDict().set(N('CreationDate'), PDFString.fromDate(d));
  }
  setModificationDate(d: Date): void {
    this.infoDict().set(N('ModDate'), PDFString.fromDate(d));
  }
  getPages(): PDFPage[] {
    return this.pages.slice();
  }
  getPageCount(): number {
    return this.pages.length;
  }
  /** 終わりにページを足す (大きさは pt。既定は A4) */
  addPage(size: [number, number] = [595.28, 841.89]): PDFPage {
    const ctx = this.context;
    const leaf = PDFPageLeaf.create(ctx, PDFRef.of(-1));
    const page = new PDFPage(leaf, ctx.register(leaf), this);
    page.setMediaBox(0, 0, size[0], size[1]);
    const pagesRef = this.catalog.get(N('Pages')) as PDFRef;
    this.catalog.Pages().pushLeaf(page.ref);
    leaf.setParent(pagesRef);
    this.pages.push(page);
    return page;
  }
}

export type { PDFObject };
