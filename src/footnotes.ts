/**
 * footnotes — 脚注 (fo:footnote) の番号付け・本体レイアウト結果の保持・行単位の分割。
 *
 * 配置規則 (layoutEngine の Flow が使う):
 *  - 脚注領域は本文領域の block 方向の末尾 (横書き=下端 / 縦書き=左端) に、区切り線 + 脚注本体の順で積む。
 *  - 参照を含む行は「行 + その脚注」が現ページに収まる場合だけ置く。収まらなければ参照行ごと次ページへ。
 *  - 脚注 1 つがページに収まらないほど長いときだけ、行単位で分割して続きを次ページの脚注領域の先頭へ回す。
 */
import type { FootnoteOptions, LBlock, LFootnote, LInline, LInlineLevel } from './types';
import { newNode, type LNode } from './lnode';
import { copySourceRef } from './sourceRef';
import { circledNumber, formatPageNumber, kanjiNumber } from './pageNumber';
import { trimXml } from './whitespace';

export interface FootEntry {
  /** 脚注本体 (isize = 本文領域の inline サイズ、bsize = height) */
  node: LNode;
  height: number;
  /** 前ページからの継続部分か */
  cont?: boolean;
  /** 本体の後ろに空ける量 (本体ブロックの space-after)。次の脚注との間隔になる。無ければ FootnoteOptions.spacing */
  after?: number;
  /** 行内に並べる脚注 (footnote-display: inline・compact、axf:footnote-stacking="inline") の本体。後ろの脚注を、同じ段落に続けて組める */
  inl?: FootInline;
  /** 参照を置いた所の祖先のブロックの id (page-citation-strategy の all・non-blank: 続きを置いたページも、その id のページに数える) */
  anchorIds?: string[];
}

/** 行内に並べる脚注の本体 (FootEntry.inl): 1 つの段落に続けて組んだ脚注と、それぞれを行の途中で分けないか */
interface FootInline {
  fns: readonly LFootnote[];
  noBreak: readonly boolean[];
  /** 組んだ幅 (FootnoteCtx.entry の width) と、その覚えの鍵 */
  width: number | undefined;
  key: number;
}

/** 脚注の本体の中身のうち、行内に並べられない (ブロックの) もの */
const BLOCK_TYPES = new Set(['block', 'table', 'block-container', 'marker', 'retrieve-marker', 'retrieve-table-marker', 'float']);
/** 行内の箱にするときに外す、脚注そのものの指定と、段落だけに効く書式 (段落の書式は、つないだ段落の最初の脚注のものを使う) */
const NOT_INLINE_KEYS = [
  'type', 'children', 'label', 'bodyLabel', 'tagParts', 'policy', 'footnoteDisplay', 'inlineBox', 'referenceScale', 'referenceWeight', 'referenceLineHeight',
  'referenceShift', 'referenceAutospace', 'referenceStyle', 'callPrefix', 'callSuffix', 'markerPrefix', 'markerSuffix', 'numberFormat', 'labelPosition',
  'labelGapEm', 'textAlign', 'textAlignLast', 'textIndent', 'lastLineEndIndent', 'margin', 'padding', 'border', 'backgroundColor', 'spaceBefore', 'spaceAfter',
] as const;
/** 包みのブロックをほどいて中身を行内に並べてよいか (罫線・余白・背景・大きさの無い、書式だけの包み) */
const PLAIN_BLOCK_KEYS = ['margin', 'padding', 'border', 'backgroundColor', 'backgroundImage', 'width', 'height', 'spaceBefore', 'spaceAfter', 'breakBefore', 'breakAfter', 'id', 'link', 'annotation'] as const;

function omit<T extends object>(o: T, keys: readonly string[]): Partial<T> {
  const r = { ...o } as Record<string, unknown>;
  for (const k of keys) delete r[k];
  return r as Partial<T>;
}

/**
 * 脚注 fn の本体を行内に並べるときの中身 (行内の並び) と、その包みの書式。本体が行内の並びだけならそのまま、書式だけの包みのブロック 1 つ
 * (XSL-FO の fo:footnote-body の fo:block) なら、ほどいた中身と、そのブロックの書式。ブロックを含む本体は行内に並べられない (undefined)
 */
function inlineContent(fn: LFootnote): { style: Partial<LBlock>; content: LInlineLevel[] } | undefined {
  const kids = fn.children.filter((c) => !(typeof c === 'string' && !trimXml(c)));
  const isBlock = (c: unknown) => typeof c === 'object' && c !== null && BLOCK_TYPES.has((c as { type: string }).type);
  if (!kids.some(isBlock)) return { style: {}, content: fn.children as LInlineLevel[] };
  if (kids.length !== 1 || (kids[0] as { type: string }).type !== 'block') return undefined;
  const b = kids[0] as LBlock;
  if (PLAIN_BLOCK_KEYS.some((k) => b[k as keyof LBlock] !== undefined) || b.children.some(isBlock)) return undefined;
  return { style: omit(b, ['type', 'children']), content: b.children as LInlineLevel[] };
}

/**
 * 脚注番号の書式 (FootnoteOptions.numberFormat)。字の表は pageNumber.ts と共有し、ここでは範囲だけを決める:
 * 丸数字は ①〜⑳ まで (21 以上は "(21)")、漢数字は 一〜十 まで (11 以上は 10 進数)。
 * もっと広い範囲 (㊿ まで・9999 まで) が要るときは FootnoteOptions.format (ページ番号と同じ書式トークン) を使う
 */
export function formatNumber(n: number, fmt: NonNullable<FootnoteOptions['numberFormat']>): string {
  switch (fmt) {
    case 'circled':
      return (n <= 20 ? circledNumber(n) : undefined) ?? `(${n})`;
    case 'kanji':
      return n >= 1 && n <= 10 ? kanjiNumber(n) : String(n);
    case 'asterisk':
      return '＊'.repeat(n);
    default:
      return String(n);
  }
}

/**
 * 本体の中の footnote-citation を、その脚注のラベルに置き換える。写した節には、元の節の入力の番号 (sourceRef) を引き継ぐ
 * (本体の中のリンク・要素の Area が、元の要素の番号を持つ。タグ付き PDF の構造と、描く効果を引く)
 */
export function withLabel(children: unknown[], label: string): unknown[] {
  return children.map((c) => {
    if (!c || typeof c !== 'object') return c;
    const o = c as { type?: string; children?: unknown[] };
    if (o.type === 'footnote-citation') return label;
    if (!Array.isArray(o.children)) return c;
    const copy = { ...o, children: withLabel(o.children, label) };
    copySourceRef(o, copy);
    return copy;
  });
}

/** 脚注の番号付けの位置 (FootnoteCtx.mark) */
export interface FootnoteMark {
  counter: number;
  assigned: number;
  claimed: number;
  /** 組んだ本体の覚えの数 (entryLog の長さ) と、区切りの内容を組んだか */
  entries: number;
  sep: boolean;
}

export class FootnoteCtx {
  readonly format: NonNullable<FootnoteOptions['numberFormat']>;
  readonly referenceScale: number;
  readonly spacing: number;
  /** 脚注の領域の高さの上限 (FootnoteOptions.maxHeight) */
  readonly maxHeight: number | undefined;
  readonly separator: { length?: number; pattern: 'rule' | 'dots'; thickness: number; color: string; spaceBefore: number; spaceAfter: number } | null;
  private numbers = new WeakMap<LFootnote, number>();
  /** 組んだ本体。脚注領域の幅 (本文領域の inline サイズ) ごとに覚える (幅の違うページマスターへ続いたときは、その幅で組み直す) */
  private entries = new Map<LFootnote, Map<number, FootEntry>>();
  private counter: number;
  /** 番号を振った脚注と番号 (振った順)。続きから組むとき、境目までの番号を新しい ctx に移す (adopt) */
  private assigned: Array<[LFootnote, number]> = [];
  /** 積んだ印を付けた脚注 (claim。付けた順。試し組みの印は入れない) */
  private claimLog: LFootnote[] = [];
  /** 組んだ本体 (entries に入れた順) */
  private entryLog: Array<[LFootnote, number, FootEntry]> = [];
  /** ページごとに番号を振り直すとき: 前回の組版で、その脚注がページの中で何番目だったか (0 始まり) */
  pageOrder?: Map<LFootnote, number>;
  /** 脚注を置いたページを知らせる先 (次の組版で pageOrder を作る) */
  onPlaced?: (fn: LFootnote, page: number) => void;

  constructor(
    private opts: FootnoteOptions = {},
    private layoutBody: (fn: LFootnote, label: string, width?: number) => FootEntry,
    readonly layoutBlocks?: (children: NonNullable<Extract<NonNullable<FootnoteOptions['separator']>, object>['content']>) => FootEntry,
  ) {
    this.format = opts.numberFormat ?? 'decimal';
    this.referenceScale = opts.referenceScale ?? 0.7;
    this.spacing = opts.spacing ?? 2;
    this.counter = (opts.startNumber ?? 1) - 1;
    this.maxHeight = opts.maxHeight;
    const s = opts.separator;
    this.separator =
      s === false
        ? null
        : { length: s?.length, pattern: s?.pattern ?? 'rule', thickness: s?.thickness ?? 0.5, color: s?.color ?? '#000000', spaceBefore: s?.spaceBefore ?? 6, spaceAfter: s?.spaceAfter ?? 4 };
  }

  /** これまでに採番した最後の番号 (次の page-sequence が続きから振るとき) */
  get lastNumber(): number {
    return this.counter;
  }

  /** 参照記号に使うラベル (本体の見出しは markerLabel)。番号は文書順に 1 度だけ採番 (何度呼んでも同じ) */
  label(fn: LFootnote): string {
    if (fn.label !== undefined) return fn.label;
    return `${fn.callPrefix ?? this.opts.labelPrefix ?? ''}${this.numberText(fn)}${fn.callSuffix ?? this.opts.labelSuffix ?? ''}`;
  }

  /** 本体の見出しに使うラベル (FootnoteOptions.markerPrefix・markerSuffix。省略時は参照記号と同じ前後の文字) */
  markerLabel(fn: LFootnote): string {
    if (fn.label !== undefined) return fn.label;
    const pre = fn.markerPrefix ?? fn.callPrefix ?? this.opts.markerPrefix ?? this.opts.labelPrefix ?? '';
    const post = fn.markerSuffix ?? fn.callSuffix ?? this.opts.markerSuffix ?? this.opts.labelSuffix ?? '';
    return `${pre}${this.numberText(fn)}${post}`;
  }

  /** 番号の字 (前後の文字を付ける前)。番号は文書順に 1 度だけ採番 */
  private numberText(fn: LFootnote): string {
    let n = this.numbers.get(fn);
    if (n === undefined) {
      n = ++this.counter;
      // ページごとに振り直す: 前回の組版でのページの中の順番 (まだ分からなければ通し番号のまま。組み直しで確定する)
      const k = this.opts.reset === 'page' ? this.pageOrder?.get(fn) : undefined;
      if (k !== undefined) n = (this.opts.startNumber ?? 1) + k;
      this.numbers.set(fn, n);
      this.assigned.push([fn, n]);
    }
    const f = fn.numberFormat ?? this.opts.format;
    return f ? formatPageNumber(n, f) : formatNumber(n, this.format);
  }

  private claimed = new WeakSet<LFootnote>();
  /** 試し組みの間に積んだ脚注 (試し組みが終われば捨てる)。試し組みでなければ null */
  private trialClaimed: Set<LFootnote> | null = null;
  /**
   * 試し組み (段の釣り合わせなど、結果をページに残さない組版) を f で行う。その間に積んだ脚注は、終われば積んでいないものに戻し、
   * 置いたページも知らせない (本番の組版で、改めて積む)。本体の高さは本番と同じに数えるので、段に入る量は本番と変わらない
   */
  trial<T>(f: () => T): T {
    const saved = this.trialClaimed;
    this.trialClaimed = new Set(saved ?? []);
    try {
      return f();
    } finally {
      this.trialClaimed = saved;
    }
  }

  /** セル・コンテナの中の脚注: まだどのページにも積んでいなければ true (繰り返す表の見出しなどで二重に積まない) */
  claim(fn: LFootnote): boolean {
    if (this.claimed.has(fn) || this.trialClaimed?.has(fn)) return false;
    if (this.trialClaimed) this.trialClaimed.add(fn);
    else {
      this.claimed.add(fn);
      this.claimLog.push(fn);
    }
    return true;
  }

  /** いまの番号付けの位置 (ページの境目の記録に入れる。design/resumable-flow.md の 2.1) */
  mark(): FootnoteMark {
    return { counter: this.counter, assigned: this.assigned.length, claimed: this.claimLog.length, entries: this.entryLog.length, sep: !!this.sepEntry };
  }

  /**
   * from の、印 m の所までの番号付け (振った番号と、積んだ印) と、組んだ本体の覚えを、この ctx に移す (続きから組むとき。この ctx は新しく作ったもの)。
   * 本体の覚えも移すのは、初めから組み直せば、境目より前に組んだ本体を、境目より後ろで使い回すため (移さないと、組む流れの数が変わる)
   */
  adopt(from: FootnoteCtx, m: FootnoteMark) {
    this.counter = m.counter;
    for (let k = 0; k < m.assigned; k++) {
      const [fn, n] = from.assigned[k];
      this.numbers.set(fn, n);
      this.assigned.push([fn, n]);
    }
    for (let k = 0; k < m.claimed; k++) {
      const fn = from.claimLog[k];
      this.claimed.add(fn);
      this.claimLog.push(fn);
    }
    for (let k = 0; k < m.entries; k++) {
      const [fn, key, e] = from.entryLog[k];
      let byWidth = this.entries.get(fn);
      if (!byWidth) this.entries.set(fn, (byWidth = new Map()));
      byWidth.set(key, e);
      this.entryLog.push([fn, key, e]);
    }
    // 区切りの内容も、境目までに組んでいれば移す (後に組んだものは使わない)
    if (m.sep) this.sepEntry = from.sepEntry;
  }

  /**
   * adopt と同じく、from の印 m の所までの番号付けと本体の覚えを移すが、脚注の節を map で、いまの文書の節に替える (前の文書の境目から、
   * いまの文書の続きを組むとき。前を飛ばす)。替えられない節があれば false (何も移さない)
   */
  adoptMapped(from: FootnoteCtx, m: FootnoteMark, map: (fn: LFootnote) => LFootnote | undefined): boolean {
    const assigned = from.assigned.slice(0, m.assigned).map(([fn, n]) => [map(fn), n] as const);
    const claimed = from.claimLog.slice(0, m.claimed).map(map);
    const entries = from.entryLog.slice(0, m.entries).map(([fn, key, e]) => [map(fn), key, e] as const);
    if (assigned.some(([fn]) => !fn) || claimed.some((fn) => !fn) || entries.some(([fn]) => !fn)) return false;
    this.counter = m.counter;
    for (const [fn, n] of assigned) {
      this.numbers.set(fn!, n);
      this.assigned.push([fn!, n]);
    }
    for (const fn of claimed) {
      this.claimed.add(fn!);
      this.claimLog.push(fn!);
    }
    for (const [fn, key, e] of entries) {
      let byWidth = this.entries.get(fn!);
      if (!byWidth) this.entries.set(fn!, (byWidth = new Map()));
      byWidth.set(key, e);
      this.entryLog.push([fn!, key, e]);
    }
    if (m.sep) this.sepEntry = from.sepEntry;
    return true;
  }

  /** 印 m までに振った番号と、積んだ印 (境目の状態を、前の組版の境目と比べる) */
  marked(m: FootnoteMark): { assigned: Array<[LFootnote, number]>; claimed: LFootnote[] } {
    return { assigned: this.assigned.slice(0, m.assigned), claimed: this.claimLog.slice(0, m.claimed) };
  }

  /** 振った最後の番号を n にする (境目から先のページを前の組版から繋いだとき、そのページで振った番号の続き。lastNumber だけが読む) */
  continueAt(n: number) {
    this.counter = n;
  }

  /** 試し組みの中か (試し組みの中の境目からは、続きから組まない) */
  get inTrial(): boolean {
    return this.trialClaimed !== null;
  }

  /** まだどのページにも積んでいない脚注か (claim と違い、印は付けない) */
  unclaimed(fn: LFootnote): boolean {
    return !this.claimed.has(fn) && !this.trialClaimed?.has(fn);
  }

  /** 脚注を page に置いた (ページごとの番号の確定に使う) */
  placed(fn: LFootnote, page: number) {
    if (this.trialClaimed) return;
    this.onPlaced?.(fn, page);
  }

  /** 脚注本体 (組んだ結果は覚える)。width は脚注領域の幅 (省略時は最初のページの本文領域の幅) */
  entry(fn: LFootnote, width?: number): FootEntry {
    const key = width === undefined ? -1 : Math.round(width * 1000);
    let byWidth = this.entries.get(fn);
    if (!byWidth) this.entries.set(fn, (byWidth = new Map()));
    let e = byWidth.get(key);
    if (!e) {
      const label = this.markerLabel(fn);
      const body: LFootnote = { ...fn, children: withLabel(fn.children, label) as LFootnote['children'] };
      // 写しに元の節の番号を引き継ぐ (本体の箱の Area が、脚注の節の番号を持つ。タグ付き PDF では、本体を脚注の構造 (Note) に入れる)
      copySourceRef(fn, body);
      e = this.layoutBody(body, label, width);
      // 行内に並べる脚注: compact は、1 行に収まるものだけ (CSS GCPM 3 §2.3)。compact と axf:footnote-stacking="inline" の、1 行に収まる脚注は、
      // 後ろにつないでも行の途中で分けない (収まらなければ次の行から置く。アンテナハウスのサンプル FO 集の axf-footnote-1 の脚注 (3))
      const mode = fn.footnoteDisplay ?? (this.opts.stacking === 'inline' ? 'stack' : undefined);
      if (mode && inlineContent(fn)) {
        const one = nodeUnits(e.node) === 1;
        if (mode !== 'compact' || one) e.inl = { fns: [fn], noBreak: [mode !== 'inline' && one], width, key };
      }
      byWidth.set(key, e);
      this.entryLog.push([fn, key, e]);
    }
    return e;
  }

  /** つないだ本体 (join の覚え。前の本体 → 後ろの本体 → つないだもの。つなげなければ null) */
  private joins = new WeakMap<FootEntry, WeakMap<FootEntry, FootEntry | null>>();

  /**
   * 脚注の領域で、本体 prev の後ろに e を置くとき、2 つを 1 つの段落に続けて組んだ本体 (行内に並べる脚注どうしのとき。CSS GCPM 3 §2.3 の
   * footnote-display: inline・compact、アンテナハウスの axf:footnote-stacking="inline")。つながないなら undefined。
   * prev の代わりに置き、増える高さは、つないだものと prev の高さの差 (間隔は空けない)。分けた残り (cont) にはつながない
   */
  join(prev: FootEntry | undefined, e: FootEntry): FootEntry | undefined {
    const a = prev?.inl;
    const b = e.inl;
    if (!prev || !a || !b || prev.cont || e.cont || a.key !== b.key) return undefined;
    let byNext = this.joins.get(prev);
    if (!byNext) this.joins.set(prev, (byNext = new WeakMap()));
    const had = byNext.get(e);
    if (had !== undefined) return had ?? undefined;
    const inl: FootInline = { fns: [...a.fns, ...b.fns], noBreak: [...a.noBreak, ...b.noBreak], width: a.width, key: a.key };
    const m = this.layoutBody(this.inlineBody(inl), '', inl.width);
    m.inl = inl;
    if (e.after !== undefined) m.after = e.after;
    else delete m.after;
    byNext.set(e, m);
    return m;
  }

  /**
   * 行内に並べる脚注 inl.fns を、1 つの段落にした本体。段落の書式は最初の脚注 (と、その包みのブロック) のもの。脚注ごとに行内の箱にし、
   * その脚注の字の書式と箱の書式 (inlineBox) を付け、頭に番号を置く。ブロックの本体と同じく、番号の後ろの空きは、置き方の指定が無ければ全角の空き
   * (outside は、行内の箱には外側が無いので inside と同じ)
   */
  private inlineBody(inl: FootInline): LFootnote {
    const parts = inl.fns.map((fn) => inlineContent(fn)!);
    const kids: LInline[] = inl.fns.map((fn, k) => {
      const label = this.markerLabel(fn);
      let lab: string | LInline = label;
      if (fn.tagParts) {
        lab = { type: 'inline', children: [label] };
        copySourceRef(fn.tagParts.label, lab);
      }
      const head: LInlineLevel[] = fn.bodyLabel === false ? [] : (fn.labelPosition ?? this.opts.labelPosition) ? [lab] : [lab, '\u3000'];
      const w: LInline = {
        ...(omit(fn, NOT_INLINE_KEYS) as object),
        ...(omit(parts[k].style, NOT_INLINE_KEYS) as object),
        ...fn.inlineBox,
        ...(inl.noBreak[k] ? { noBreak: true } : {}),
        type: 'inline',
        children: [...head, ...(withLabel(parts[k].content, label) as LInlineLevel[])],
      };
      // 行内の箱に、脚注の節の番号を引き継ぐ (箱の Area が脚注の節の番号を持つ。タグ付き PDF では、それぞれの本体を、その脚注の構造 (Note) に入れる)
      copySourceRef(fn, w);
      return w;
    });
    // 脚注どうしの間は、改行してよい所にする (幅の無い空白。UAX #14 の LB8。前の脚注の終わりの句点と、後ろの脚注の頭の全角の空きの間のように、
    // 字の並びだけでは改行の機会の無い所でも、後ろの脚注を次の行から置けるように)
    const children: LInlineLevel[] = [];
    kids.forEach((w, k) => {
      if (k > 0) children.push('\u200B');
      children.push(w);
    });
    const first = inl.fns[0];
    // 段落は、どの脚注の節の番号も持たない (番号・リンクの飛び先・構造の節は、脚注ごとの行内の箱に付ける)
    return { ...(omit(first, ['id', 'tag', 'tagParts', 'label']) as LFootnote), ...(omit(parts[0].style, ['id', 'tag']) as object), type: 'footnote', bodyLabel: false, children };
  }

  private sepEntry?: FootEntry;
  private get sepContent(): FootEntry | undefined {
    const c = typeof this.opts.separator === 'object' ? this.opts.separator.content : undefined;
    if (!c?.length || !this.layoutBlocks) return undefined;
    return (this.sepEntry ??= this.layoutBlocks(c));
  }

  /** 区切り以外の内容 (前方 float の区切りなど) を、脚注領域と同じ幅で組む */
  layoutBlocksPublic(children: Parameters<NonNullable<FootnoteCtx['layoutBlocks']>>[0]): FootEntry | undefined {
    return this.layoutBlocks?.(children);
  }

  /** 前の脚注 (無ければ区切り) と次の脚注との間隔 */
  gapAfter(prev: FootEntry | undefined): number {
    return prev ? (prev.after ?? this.spacing) : this.sepHeight;
  }

  /** 脚注の領域の、最初の脚注の前と最後の脚注の後ろの高さ (区切りと、その前後の空き。領域の終わりの空き endSpace を含む) */
  get sepHeight(): number {
    return this.headHeight + this.endSpace;
  }

  /** 最初の脚注の前の高さ (区切りと、その前後の空き) */
  get headHeight(): number {
    if (this.sepContent) return this.sepContent.height;
    return this.separator ? this.separator.spaceBefore + this.separator.thickness + this.separator.spaceAfter : 0;
  }

  /** 脚注の領域の終わりの空き (FootnoteOptions.endSpace)。sepHeight に含めて数え、置くときは最後の脚注の後ろに空ける */
  get endSpace(): number {
    return this.opts.endSpace ?? 0;
  }

  /**
   * 脚注の領域の背景 (FootnoteOptions.areaBackground) の箱: 区切りの前の空き (spaceBefore) の後ろから、領域の終わり (高さ bsize の領域) まで。
   * 区切りと脚注より先に置く (背面に描く)。背景の指定が無ければ null
   */
  makeBackground(wm: LNode['wm'], inlineSize: number, bsize: number): LNode | null {
    const bg = this.opts.areaBackground;
    const border = this.opts.areaBorder;
    if (!bg && !border) return null;
    const s0 = this.separator && !this.sepContent ? this.separator.spaceBefore : 0;
    // 区切り以外の罫線 (@footnote の border-right・border-bottom・border-left など) も、この箱に描く
    return newNode('block', wm, { i: 0, b: s0, isize: inlineSize, bsize: Math.max(bsize - s0, 0), ...(bg ? { bg } : {}), ...(border ? { border } : {}) });
  }

  makeSeparator(wm: LNode['wm'], inlineSize: number): LNode | null {
    const s = this.separator;
    if (!s) return null;
    const sc = this.sepContent;
    if (sc) return { ...structuredClone(sc.node), i: 0, b: 0 };
    const isize = Math.min(s.length ?? inlineSize / 3, inlineSize);
    const node = newNode('block', wm, { i: 0, b: s.spaceBefore, isize, bsize: s.thickness, ...(s.pattern === 'rule' ? { bg: s.color } : {}) });
    // 点線: 幅 thickness の正方形の点を、thickness の 3 倍ピッチで並べる (欧文ピリオド・リーダ相当)。太さ 0 は描かない (ピッチ 0 で止まらなくなる)
    if (s.pattern === 'dots' && s.thickness > 0) {
      const d = s.thickness;
      const pitch = d * 3;
      for (let x = 0; x + d <= isize + 0.01; x += pitch) {
        node.children.push(newNode('block', wm, { i: x, b: 0, isize: d, bsize: d, bg: s.color }));
      }
    }
    return node;
  }
}

/**
 * 脚注を行単位で分割する。budget に収まる行を head、残りを rest にする。入れ子のブロックは中まで降りて、その中の行で分ける
 * (分けたブロックは、head 側の終端・rest 側の始端の罫線と余白を落とす)。
 * 先頭の 1 行は budget に収まらなくても head に入れる (前進を保証)。分けられなければ null。
 *
 * 手間は、head に置く分 (と、降りる入れ子の深さ) に比例する: rest は子を写さずに、元の子の並びと始まりの位置で持ち (SplitView)、
 * rest.node を読んだときに初めて箱にする。1 ページに 1 行ずつしか置けない長い脚注を、続くページへ何度も分けても、
 * 全体の手間は脚注の大きさに比例する (分けるたびに残りの子を全部写すと、行の数の 2 乗になった)
 */
export function splitEntry(e: FootEntry, budget: number): { head: FootEntry; rest: FootEntry } | null {
  const r = splitView(views.get(e) ?? viewOf(e.node), budget, true);
  if (!r) return null;
  const rest = restEntry(r.rest, e.after);
  if (e.anchorIds) rest.anchorIds = e.anchorIds;
  return {
    head: { node: r.head, height: r.head.bsize, ...(e.anchorIds ? { anchorIds: e.anchorIds } : {}) },
    rest,
  };
}

/**
 * 脚注 (分けた残りを含む) の、それ以上分けられない単位 (行と、子の無い箱) の数。splitEntry は 1 回に少なくとも 1 つを head に置き、
 * head と rest で単位を分け合う (前進の保証) ので、1 つの脚注の続きのページの数は、白ページを除いて、これを超えない。
 * 手間は入れ子の深さほど (子の並びごとの数は覚えておく)
 */
export function footUnits(e: FootEntry): number {
  const v = views.get(e);
  return v ? viewUnits(v) : nodeUnits(e.node);
}

const EPS = 0.01;

/** 箱の block 方向の始端・終端の罫線 + 余白 */
function edges(n: LNode): { s: number; e: number; sSide: keyof LNode['padding']; eSide: keyof LNode['padding'] } {
  const sSide = n.wm === 'horizontal-tb' ? 'top' : n.wm === 'vertical-lr' ? 'left' : 'right';
  const eSide = n.wm === 'horizontal-tb' ? 'bottom' : n.wm === 'vertical-lr' ? 'right' : 'left';
  return { s: n.padding[sSide] + (n.border[sSide]?.width ?? 0), e: n.padding[eSide] + (n.border[eSide]?.width ?? 0), sSide, eSide };
}

/**
 * 分けた残りの箱 (または、まだ分けていない箱)。子の並びは写さずに持つ: 子は first (前に分けた子の残り。あれば先頭) と、
 * kids[start..] (位置は b - off)。kids は block 方向の位置の順に並べた子 (sortedKids。元の箱の子の配列そのものか、1 度だけ並べた写し)
 */
interface SplitView {
  /** 子を除く箱の値 (children は使わない。b は親の箱の中での位置) */
  tpl: LNode;
  first?: SplitView;
  kids: readonly LNode[];
  start: number;
  off: number;
  /** kids の子を置くとき、位置を直した写しにするか (分けた残りの子は写す。まだ分けていない箱の子は、そのまま置く) */
  copy: boolean;
}

/** 分けた残りの脚注の SplitView (rest.node を箱にしないまま、続けて分けるため) */
const views = new WeakMap<FootEntry, SplitView>();

/** 子の配列ごとに、block 方向の位置の順に並べた子と、i 番目から後ろの子の終わり (b + bsize) の最大 (1 度だけ求めて覚える) */
const sortedCache = new WeakMap<readonly LNode[], { kids: readonly LNode[]; sufEnd: Float64Array }>();
function sorted(children: readonly LNode[]): { kids: readonly LNode[]; sufEnd: Float64Array } {
  let c = sortedCache.get(children);
  if (!c) {
    // ふつうは並んでいる (行・ブロックを順に積む) ので写さない。並んでいなければ、1 度だけ並べる (安定な並べ替え。前と同じ順)
    let inOrder = true;
    for (let k = 1; k < children.length && inOrder; k++) if (children[k].b < children[k - 1].b) inOrder = false;
    const kids = inOrder ? children : [...children].sort((x, y) => x.b - y.b);
    const sufEnd = new Float64Array(kids.length + 1);
    sufEnd[kids.length] = -Infinity;
    for (let k = kids.length - 1; k >= 0; k--) sufEnd[k] = Math.max(sufEnd[k + 1], kids[k].b + kids[k].bsize);
    c = { kids, sufEnd };
    sortedCache.set(children, c);
    if (kids !== children) sortedCache.set(kids, c);
  }
  return c;
}

const viewOf = (n: LNode): SplitView => ({ tpl: n, kids: sorted(n.children).kids, start: 0, off: 0, copy: false });

const childCount = (v: SplitView) => (v.first ? 1 : 0) + v.kids.length - v.start;

/** SplitView を箱にする (子を写すのは、ここで 1 度だけ) */
function materialize(v: SplitView): LNode {
  const children: LNode[] = v.first ? [materialize(v.first)] : [];
  for (let k = v.start; k < v.kids.length; k++) children.push(v.copy ? { ...v.kids[k], b: v.kids[k].b - v.off } : v.kids[k]);
  return { ...v.tpl, children };
}

function restEntry(v: SplitView, after: number | undefined): FootEntry {
  let node: LNode | undefined;
  const e: FootEntry = {
    get node() {
      return (node ??= materialize(v));
    },
    set node(n: LNode) {
      node = n;
      views.delete(e);
    },
    height: v.tpl.bsize,
    cont: true,
    after,
  };
  views.set(e, v);
  return e;
}

/**
 * 単位の数は、子の並びごとに 1 度だけ数えて覚える (unitsCache・unitsSuffix。分けた残りの子は位置を直した写しだが、その子の並びは元のまま)。
 * 守り (ContinuationGuard) が、続きのページを足すたびに送る脚注の単位を数えても、ページごとの手間は脚注の大きさに比例しない
 */
const unitsCache = new WeakMap<readonly LNode[], number>();
function nodeUnits(n: LNode): number {
  if (n.kind === 'line' || !n.children?.length) return 1;
  let u = unitsCache.get(n.children);
  if (u === undefined) {
    u = 0;
    for (const c of n.children) u += nodeUnits(c);
    unitsCache.set(n.children, u);
  }
  return u;
}

/** 並べた子 kids の、i 番目から後ろの子の単位の数の和 */
const unitsSuffixCache = new WeakMap<readonly LNode[], Float64Array>();
function unitsSuffix(kids: readonly LNode[]): Float64Array {
  let a = unitsSuffixCache.get(kids);
  if (!a) {
    a = new Float64Array(kids.length + 1);
    for (let k = kids.length - 1; k >= 0; k--) a[k] = a[k + 1] + nodeUnits(kids[k]);
    unitsSuffixCache.set(kids, a);
  }
  return a;
}

function viewUnits(v: SplitView): number {
  if (v.tpl.kind === 'line' || !childCount(v)) return 1;
  return (v.first ? viewUnits(v.first) : 0) + unitsSuffix(v.kids)[v.start];
}

/** 箱 v を、始端から budget のところで 2 つに分ける。行は分けず、入れ子の箱は中で分ける */
function splitView(v: SplitView, budget: number, force: boolean): { head: LNode; rest: SplitView } | null {
  const ed = edges(v.tpl);
  const head: LNode[] = [];
  let headEnd = -Infinity;
  const push = (c: LNode) => {
    head.push(c);
    headEnd = Math.max(headEnd, c.b + c.bsize);
  };
  /** kids[k] を、この箱の中の位置にして返す */
  const kid = (k: number): LNode => (v.copy ? { ...v.kids[k], b: v.kids[k].b - v.off } : v.kids[k]);
  // 残り: restFirst (分けた子の残り、または置かなかった first) と kids[restStart..]
  let restFirst: SplitView | undefined;
  let restStart = v.kids.length;
  /** restFirst が kids[frontKid] を分けた残りなら、その番号 */
  let frontKid = -1;
  let k = v.start;
  if (v.first) {
    const f = v.first;
    const top = ed.s + f.tpl.b;
    if (top + f.tpl.bsize <= budget + EPS) push(materialize(f));
    else {
      const r = top >= budget - EPS || f.tpl.kind === 'line' || !childCount(f) ? null : splitView(f, budget - top, force);
      if (r) {
        push(r.head);
        restFirst = r.rest;
      } else restFirst = f;
      restStart = k;
      k = v.kids.length;
    }
  }
  for (; k < v.kids.length; k++) {
    const o = v.kids[k];
    const top = ed.s + (o.b - v.off);
    if (top + o.bsize <= budget + EPS) {
      push(kid(k));
      continue;
    }
    restStart = k;
    if (!(top >= budget - EPS || o.kind === 'line' || !o.children.length)) {
      const c = kid(k);
      const r = splitView(viewOf(c), budget - top, force && !head.length);
      if (r) {
        push(r.head);
        restFirst = r.rest;
        frontKid = k;
        restStart = k + 1;
      }
    }
    break;
  }
  // 先頭の行すら入らないときは、最初の子 (行・画像などの箱) を 1 つだけ head に入れる (前進を保証)
  if (!head.length && force) {
    if (restFirst) {
      push(materialize(restFirst));
      restFirst = undefined;
    } else if (restStart < v.kids.length) push(kid(restStart++));
  }
  if (!head.length || (!restFirst && restStart >= v.kids.length)) return null;
  // 残りの子は、先頭の子の位置を 0 にする (子は位置の順に並ぶので、先頭の子の位置が最小)
  // 残りの子の位置は、元の子の位置から、先頭の子の元の位置を 1 度だけ引いて求める (先頭の子は丸めずに 0。分けるたびに引き直した前の形と、
  // 位置は浮動小数点の丸めの差 (1e-13 ほど) まで同じ)
  const off = restFirst ? restFirst.tpl.b : v.kids[restStart].b - v.off;
  const first = restFirst && { ...restFirst, tpl: { ...restFirst.tpl, b: restFirst.tpl.b - off } };
  const restOff = restFirst ? (frontKid >= 0 ? v.kids[frontKid].b : v.off) : v.kids[restStart].b;
  const restEnd = Math.max(first ? first.tpl.b + first.tpl.bsize : -Infinity, sorted(v.kids).sufEnd[restStart] - restOff);
  const headNode: LNode = { ...v.tpl, children: head, bsize: ed.s + headEnd, padding: { ...v.tpl.padding, [ed.eSide]: 0 }, border: { ...v.tpl.border } };
  delete headNode.border[ed.eSide];
  const restTpl: LNode = { ...v.tpl, children: [], bsize: restEnd + ed.e, padding: { ...v.tpl.padding, [ed.sSide]: 0 }, border: { ...v.tpl.border }, cont: true };
  delete restTpl.border[ed.sSide];
  return { head: headNode, rest: { tpl: restTpl, first, kids: v.kids, start: restStart, off: restOff, copy: true } };
}
