/**
 * inspect — 組版の検品の報告 (TypesetOptions.inspect)。組んだ結果 (Area Tree) の行を読み、組版の傷を一覧にする。
 *
 * 読むのは、ページの本文の領域 (regionBody) の行だけ (柱・ノンブルなどの絶対配置の箱は読まない)。
 * 行の位置はシートの座標に直す (x・y は親の content-box の左上から: areaTree.ts の決まり。箱の回転・変換は見ない)。
 * 「続く行」の傷 (行頭・行末の約物・行頭の同じ文字・語間の川・ハイフネーションの連続) は、同じ段落 (行を直に持つブロック) の中の続く行で数える。
 *
 * 基準 (傷の種類ごとの根拠は types.ts の TypesetIssueKind):
 *  - 段落の最後の行: JLREQ §3.5.4 (段落末尾処理)。欧文の段落の最後の行の 1 語 (ウィドウ) は、欧文の組版の慣習
 *  - ページの末の見出し: JLREQ §4.1.7 (行取りした見出しがページ末にきた場合の処理)
 *  - 行頭・行末の約物の続き・行頭の同じ文字の続き・語間の川・ハイフネーションの連続・ページの末のハイフネーション: 欧文・和文の組版の慣習
 *    (JLREQ・JIS X 4051 は 1 行ごとの禁則 (JLREQ §3.1.7・§3.1.8) を決め、何行も続くことの決まりは無い)
 *  - 語間の開きすぎ: 行の悪さ (inlineLayout.ts の stretchBadness。段落全体で行を分ける組み方と同じ式)
 */
import { childrenOf, type AreaNode } from './areaTree';
import type { DiagnosticSource } from './diagnostics';
import { stretchBadness, TF_SPACE_STRETCH } from './inlineLayout';
import type { Area, AreaTree, BlockArea, GlyphArea, LineArea, Rect, TypesetInspection, TypesetIssue, TypesetIssueKind } from './types';
import { maxOf, minOf } from './arrayLoop';

/** 続く行の傷にする行の数 (3 行以上。欧文の慣習のハイフンの連続は 2 行まで) */
const STACK_LINES = 3;
/** 語間の開きすぎとする行の悪さ (TeX の既定の \tolerance と同じ) */
const LOOSE_BADNESS = 200;
/** 語間の川にする語間の幅 (空白の字の幅に対する比。これより広げた語間だけをつなぐ) */
const RIVER_WIDE = 1.25;

/** 傷を探すのに要る、入力の節の情報 (組版エンジンが、Area の sourceRef から引く) */
export interface InspectContext {
  /** 入力の場所 (sourceRef から) */
  source(ref: number): DiagnosticSource | undefined;
  /** 見出しの節か (HTML の h1〜h6、タグ付き PDF の構造の H・H1〜H6、XSL-FO の keep-with-next の付いたブロック) */
  heading(ref: number): boolean;
  /** 空白と改行をそのまま組む節か (HTML の pre・white-space: pre など、XSL-FO の linefeed-treatment="preserve" など)。プログラムの表示などの行は、傷を探さない */
  preformatted(ref: number): boolean;
}

/** 調べる傷の種類 (TypesetOptions.inspect の kinds) */
export const ISSUE_KINDS: readonly TypesetIssueKind[] = ['short-last-line', 'stranded-heading', 'stacked-punctuation', 'stacked-line-start', 'river', 'consecutive-hyphens', 'page-end-hyphen', 'loose-line'];

/** 行の字 (シートの座標の位置と、送りの幅) */
interface Glyph {
  text: string;
  /** 行の向きの位置 (横書きは x、縦書きは y) */
  at: number;
  advance: number;
  width: number;
  fontSize: number;
  hyphen: boolean;
  ref?: number;
}

/** 調べる行 */
interface Line {
  sheet: number;
  rect: Rect;
  glyphs: Glyph[];
  text: string;
  vertical: boolean;
  /** 行を直に持つブロック (段落) */
  block: BlockArea;
  /** 段落の行の中の位置と数 */
  index: number;
  count: number;
  /** 行と祖先のブロックの sourceRef (内から外へ) */
  refs: number[];
}

const CJK = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}　-〿＀-￯]/u;
/** 段落の最後の行で数えない字 (句読点・閉じ括弧・中点・空白。JLREQ の附属書 A の終わり括弧類・句点類・読点類・中点類に当たるもの) */
const TRAILING = /[\s、。，．・：；！？!?.,;:」』】〕〉》）〗〙〟)\]}’”…‥]/u; // Unicode の空白: 行末の字形の無い空白 (U+3000 も含める) は数えない
/** 約物 (Unicode の句読点の類と、和文の括弧類) */
const PUNCT = /[\p{P}]/u;
/** リーダー (目次の点線など) の字の並び */
const LEADER = /[.\u2026\u00b7\u30fb\u2025]{6,}/u;
/** 語を空白で区切る文字 (ラテン・ギリシャ・キリル文字)。ほかの文字 (タイ文字など) の段落は、語の数を空白で数えられないので、最後の行の語を数えない */
const SPACED = /[\p{scx=Latin}\p{scx=Greek}\p{scx=Cyrillic}]/u;

/** 組んだ結果から、組版の傷を探す */
export function inspectAreaTree(tree: AreaTree, ctx: InspectContext, kinds: readonly TypesetIssueKind[] = ISSUE_KINDS): TypesetInspection {
  const want = new Set(kinds);
  const issues: TypesetIssue[] = [];
  const last = tree.sheets.length - 1;
  tree.sheets.forEach((sheet, si) => {
    const all = sheetLines(sheet.page.regionBody, si, sheet.trimOrigin.x + sheet.page.x, sheet.trimOrigin.y + sheet.page.y);
    // プログラムの表示などの、空白と改行をそのまま組む行と、リーダーで埋めた行 (目次など) は見ない
    const lines = all.filter((l) => !l.refs.some((r) => ctx.preformatted(r)) && !LEADER.test(l.text));
    const push = (kind: TypesetIssueKind, ls: Line[], extra: Partial<TypesetIssue> = {}, ref?: number) => {
      if (!want.has(kind)) return;
      const r = ref ?? blockRef(ls[0]);
      const src = r !== undefined ? { ...ctx.source(r), sourceRef: r } : undefined;
      issues.push({ kind, pageIndex: si, sheet: si, rect: union(ls.map((l) => l.rect)), text: ls.map((l) => l.text).join('\n'), ...(ls.length > 1 ? { lines: ls.length } : {}), ...extra, ...(src ? { source: src } : {}) });
    };
    // ページの最後の行 (見出しの残り・ハイフネーション): 最後のページでは見ない
    const end = all[all.length - 1] === lines[lines.length - 1] ? lines[lines.length - 1] : undefined;
    if (end && si < last) {
      const h = end.refs.find((r) => ctx.heading(r));
      if (h !== undefined && end.index === end.count - 1 && !end.block.continuesOnNext) push('stranded-heading', [end], {}, h);
      if (endsHyphen(end)) push('page-end-hyphen', [end]);
    }
    // 段落ごと
    for (let k = 0; k < lines.length; ) {
      let e = k + 1;
      while (e < lines.length && lines[e].block === lines[k].block) e++;
      const para = lines.slice(k, e);
      k = e;
      const tail = para[para.length - 1];
      // 段落の最後の行 (2 行以上の段落で、次のページへ続かない断片の最後の行)
      if (tail.count >= 2 && tail.index === tail.count - 1 && !tail.block.continuesOnNext && !tail.refs.some((r) => ctx.heading(r)) && shortLast(tail)) push('short-last-line', [tail]);
      runs(para, (l) => edgeChar(l, 'start'), (ls) => push('stacked-punctuation', ls, { edge: 'start' }));
      runs(para, (l) => edgeChar(l, 'end'), (ls) => push('stacked-punctuation', ls, { edge: 'end' }));
      runs(para, lineStart, (ls) => push('stacked-line-start', ls), true);
      runs(para, (l) => (endsHyphen(l) ? 'h' : undefined), (ls) => push('consecutive-hyphens', ls));
      for (const l of para) {
        const b = l.index < l.count - 1 ? looseness(l) : undefined;
        if (b !== undefined && b > LOOSE_BADNESS) push('loose-line', [l], { badness: Math.round(b) });
      }
      for (const ls of rivers(para)) push('river', ls);
    }
  });
  return { issues };
}

/** 傷の段落の sourceRef (行を持つブロックか、その祖先の最も近いもの。無ければ字の) */
function blockRef(l: Line): number | undefined {
  return l.refs.length ? l.refs[l.refs.length > 1 ? 1 : 0] : undefined;
}

function union(rs: Rect[]): Rect {
  const x0 = minOf(rs.map((r) => r.x));
  const y0 = minOf(rs.map((r) => r.y));
  const x1 = maxOf(rs.map((r) => r.x + r.width));
  const y1 = maxOf(rs.map((r) => r.y + r.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * 本文の領域の行を、描く順 (読む順) に集める。明示のスタックでたどる (深い木でスタックを使い切らない。walkAreas と同じ)。
 * 箱の位置は、親の content-box の左上 (border と padding の内) からの位置
 */
function sheetLines(body: Area, sheet: number, ox: number, oy: number): Line[] {
  const out: Line[] = [];
  type Item = { a: AreaNode; x: number; y: number; block?: BlockArea; refs: number[] };
  const stack: Item[] = [{ a: body, x: ox, y: oy, refs: [] }];
  const lineCounts = new Map<BlockArea, { n: number; k: number }>();
  while (stack.length) {
    const it = stack.pop()!;
    const a = it.a;
    const x = it.x + a.x;
    const y = it.y + a.y;
    if (a.type === 'line') {
      const blk = it.block;
      if (!blk) continue;
      let c = lineCounts.get(blk);
      if (!c) lineCounts.set(blk, (c = { n: blk.children.filter((ch) => ch.type === 'line').length, k: 0 }));
      const vertical = a.writingMode !== 'horizontal-tb';
      const glyphs = lineGlyphs(a, x, y, vertical);
      const text = glyphs.map((g) => g.text).join('').trim(); // Unicode の空白: 字形の無い空白 (U+3000 も含める) だけの行は読まず、行頭・行末の空白も除く
      if (text) {
        const ref = glyphs.find((g) => g.ref !== undefined)?.ref;
        out.push({ sheet, rect: { x, y, width: a.width, height: a.height }, glyphs, text, vertical, block: blk, index: c.k, count: c.n, refs: ref !== undefined && ref !== it.refs[0] ? [ref, ...it.refs] : it.refs });
      }
      c.k++;
      continue;
    }
    if (a.type === 'glyph' || a.type === 'image' || a.type === 'sheet' || a.type === 'page') continue;
    const inner = contentOrigin(a, x, y);
    const block = a.type === 'block' ? (a as BlockArea) : it.block;
    const refs = a.sourceRef !== undefined && a.sourceRef !== it.refs[0] ? [a.sourceRef, ...it.refs] : it.refs;
    const kids = childrenOf(a);
    for (let k = kids.length - 1; k >= 0; k--) stack.push({ a: kids[k], x: inner.x, y: inner.y, block, refs });
  }
  return out;
}

/** 箱の content-box の左上 (border と padding の内) */
function contentOrigin(a: Area, x: number, y: number): { x: number; y: number } {
  const bw = (s: { width?: number } | undefined) => s?.width ?? 0;
  return { x: x + bw(a.border?.left) + (a.padding?.left ?? 0), y: y + bw(a.border?.top) + (a.padding?.top ?? 0) };
}

/** 行の字を、行の向きの位置の順に集める (行内の箱・ルビの親文字・縦中横の中も) */
function lineGlyphs(line: LineArea, lx: number, ly: number, vertical: boolean): Glyph[] {
  const out: Glyph[] = [];
  type Item = { a: AreaNode; x: number; y: number };
  const stack: Item[] = [];
  const inner = contentOrigin(line, lx, ly);
  for (let k = line.children.length - 1; k >= 0; k--) stack.push({ a: line.children[k], x: inner.x, y: inner.y });
  while (stack.length) {
    const { a, x: px, y: py } = stack.pop()!;
    const x = px + a.x;
    const y = py + a.y;
    if (a.type === 'glyph') {
      const g = a as GlyphArea;
      out.push({ text: g.text, at: vertical ? y : x, advance: g.advance, width: vertical ? g.height : g.width, fontSize: g.fontSize, hyphen: !!g.hyphen, ...(g.sourceRef !== undefined ? { ref: g.sourceRef } : {}) });
      continue;
    }
    if (a.type === 'ruby') {
      // ルビの字は読まない (親文字だけ)
      for (let k = a.base.length - 1; k >= 0; k--) stack.push({ a: a.base[k], x, y });
      continue;
    }
    if (a.type === 'image') continue;
    const kids = childrenOf(a);
    const o = contentOrigin(a as Area, x, y);
    for (let k = kids.length - 1; k >= 0; k--) stack.push({ a: kids[k], x: o.x, y: o.y });
  }
  out.sort((p, q) => p.at - q.at);
  return out;
}

function endsHyphen(l: Line): boolean {
  for (let k = l.glyphs.length - 1; k >= 0; k--) {
    const g = l.glyphs[k];
    if (!g.text.trim()) continue; // Unicode の空白: 字形の無い空白 (U+3000 も含める) の字は飛ばす
    return g.hyphen;
  }
  return false;
}

/** 段落の最後の行が短いか: 和文は句読点・閉じ括弧を除いて 1 文字、欧文は 1 語 */
function shortLast(l: Line): boolean {
  const t = l.text;
  if (CJK.test(t)) {
    const chars = [...t].filter((ch) => !TRAILING.test(ch));
    return chars.length === 1;
  }
  if (!SPACED.test(t)) return false;
  const words = t.split(/[\t\n\r ]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words.length === 1 && !/[\t\n\r ]/.test(t);
}

/** 行頭・行末の約物 (無ければ undefined)。行末のハイフネーションの字は、約物に数えない (consecutive-hyphens が見る) */
function edgeChar(l: Line, edge: 'start' | 'end'): string | undefined {
  const gs = l.glyphs.filter((g) => g.text.trim()); // Unicode の空白: 字形の無い空白 (U+3000 も含める) の字は約物に数えない
  const g = edge === 'start' ? gs[0] : gs[gs.length - 1];
  if (!g || g.hyphen) return undefined;
  const chars = [...g.text.trim()]; // Unicode の空白: 字形の無い空白 (U+3000 も含める) を除いて端の字を見る
  const ch = edge === 'start' ? chars[0] : chars[chars.length - 1];
  return ch && PUNCT.test(ch) ? 'p' : undefined;
}

/** 行頭の同じ文字 (和文) か、同じ語 (欧文)。約物は edgeChar が見るので数えない */
function lineStart(l: Line): string | undefined {
  const t = l.text;
  const first = [...t][0];
  if (!first || PUNCT.test(first)) return undefined;
  if (CJK.test(first)) return first;
  const w = /^[\p{scx=Latin}\p{scx=Greek}\p{scx=Cyrillic}\p{N}]+/u.exec(t)?.[0];
  return w ? w.toLowerCase() : undefined;
}

/** 段落の続く行のうち、key が同じ (undefined でない) 行が STACK_LINES 行以上続く所を報告する */
function runs(para: Line[], key: (l: Line) => string | undefined, report: (ls: Line[]) => void, same = false) {
  let from = 0;
  let cur: string | undefined;
  const flush = (to: number) => {
    if (cur !== undefined && to - from >= STACK_LINES) report(para.slice(from, to));
  };
  para.forEach((l, k) => {
    const v = key(l);
    if (v === undefined || (same ? v !== cur : cur === undefined)) {
      flush(k);
      from = k;
      cur = v;
    }
  });
  flush(para.length);
}

/** 行の語間 (空白の字ごとの、行の向きの範囲と、空白の字の幅に対する広さの比) */
function wordSpaces(l: Line): Array<{ from: number; to: number; ratio: number; natural: number; gap: number }> {
  const out: Array<{ from: number; to: number; ratio: number; natural: number; gap: number }> = [];
  const gs = l.glyphs;
  for (let k = 0; k + 1 < gs.length; k++) {
    const g = gs[k];
    if (g.text !== ' ' && g.text !== ' ') continue;
    // 行頭の空白・行末の空白は語間でない
    if (k === 0 || !gs.slice(k + 1).some((h) => h.text.trim())) continue; // Unicode の空白: 後ろが字形の無い空白 (U+3000 も含める) だけなら行末の空白
    const next = gs.slice(k + 1).find((h) => h.text.trim()); // Unicode の空白: 次の字形のある字 (U+3000 などの空白は飛ばす)
    if (!next) continue;
    // 空白の自然な送り (両端揃えで広げた分は、次の字の位置との差に出る)
    const natural = g.advance > 0 ? g.advance : g.fontSize / 4;
    const gap = next.at - g.at;
    out.push({ from: g.at, to: next.at, ratio: gap / natural, natural, gap });
  }
  return out;
}

/** 欧文の行 (ラテン・ギリシャ・キリル文字の行) の語間の悪さ (和字を含む行・語間の無い行は undefined) */
function looseness(l: Line): number | undefined {
  if (l.vertical || CJK.test(l.text) || !SPACED.test(l.text)) return undefined;
  const sp = wordSpaces(l);
  if (!sp.length) return undefined;
  const free = sp.reduce((a, s) => a + Math.max(0, s.gap - s.natural), 0);
  if (free <= 0.01) return undefined;
  const stretch = sp.reduce((a, s) => a + s.natural * TF_SPACE_STRETCH, 0);
  return stretchBadness(free, stretch);
}

/** 語間の川: 広げた語間が、続く STACK_LINES 行以上で、行の向きに重なってつながる所 (同じ行の語間は 1 つの川に 1 つだけ) */
function rivers(para: Line[]): Line[][] {
  const out: Line[][] = [];
  type Chain = { from: number; to: number; start: number; n: number };
  let chains: Chain[] = [];
  const done: Chain[] = [];
  para.forEach((l, k) => {
    const sp = l.vertical || CJK.test(l.text) || !SPACED.test(l.text) ? [] : wordSpaces(l).filter((s) => s.ratio >= RIVER_WIDE);
    const next: Chain[] = [];
    const used = new Set<number>();
    for (const c of chains) {
      const j = sp.findIndex((s, idx) => !used.has(idx) && s.from < c.to && s.to > c.from);
      if (j >= 0) {
        used.add(j);
        next.push({ from: sp[j].from, to: sp[j].to, start: c.start, n: c.n + 1 });
      } else done.push(c);
    }
    sp.forEach((s, idx) => {
      if (!used.has(idx)) next.push({ from: s.from, to: s.to, start: k, n: 1 });
    });
    chains = next;
  });
  done.push(...chains);
  // 重なる川 (同じ行の範囲) は 1 つにまとめる
  const taken: Array<[number, number]> = [];
  for (const c of done.filter((c) => c.n >= STACK_LINES).sort((a, b) => b.n - a.n)) {
    const e = c.start + c.n;
    if (taken.some(([s, t]) => c.start < t && e > s)) continue;
    taken.push([c.start, e]);
    out.push(para.slice(c.start, e));
  }
  return out.sort((a, b) => para.indexOf(a[0]) - para.indexOf(b[0]));
}
