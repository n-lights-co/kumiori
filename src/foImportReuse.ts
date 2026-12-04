/**
 * XSL-FO の読み込みの、組み直しでの再利用 (page-sequence の単位。design/incremental-import.md の案 F) の下回り:
 * 前の文書と今の文書の、XML の部分木が同じかを比べ、要素の対 (前 → 今) を作る。
 * 再利用の本体 (読み込みの状態を進める所) は xslfoImport.ts の Importer にある
 */
import type { XNode } from './foDom';
import { nodeSource } from './sourceRef';

type Located = XNode & { lineNumber?: number; columnNumber?: number; nodeValue?: string | null };

/**
 * 2 つの部分木 a (前の文書)・b (今の文書) が、同じ XML か (要素の名前・名前空間・属性の名前と値の並び・文字・CDATA・コメント・処理命令)。
 * 同じなら、要素の対 (文書の順) を pairs に入れ、行の差 (b の行 − a の行。どの要素も同じ差でなければ、同じとしない) を返す。
 * 違えば undefined。列は同じでなければならない (行の中の位置が変わると、場所の付け直しが要るので、同じとしない)
 */
export function sameSubtree(a: XNode, b: XNode, pairs: Array<[XNode, XNode]>): number | undefined {
  let delta: number | undefined;
  const todo: Array<[XNode, XNode]> = [[a, b]];
  while (todo.length) {
    const [x, y] = todo.pop()!;
    if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName) return undefined;
    if (x.nodeType !== 1) {
      if ((x as Located).nodeValue !== (y as Located).nodeValue) return undefined;
      continue;
    }
    if ((x.namespaceURI ?? null) !== (y.namespaceURI ?? null)) return undefined;
    const lx = (x as Located).lineNumber;
    const ly = (y as Located).lineNumber;
    if (typeof lx === 'number' && typeof ly === 'number') {
      if (delta === undefined) delta = ly - lx;
      else if (ly - lx !== delta) return undefined;
      if ((x as Located).columnNumber !== (y as Located).columnNumber) return undefined;
    } else if (lx !== ly) return undefined;
    const ax = x.attributes;
    const ay = y.attributes;
    const na = ax?.length ?? 0;
    if (na !== (ay?.length ?? 0)) return undefined;
    for (let i = 0; i < na; i++) {
      const p = ax![i] as { name: string; value: string; namespaceURI?: string | null };
      const q = ay![i] as { name: string; value: string; namespaceURI?: string | null };
      if (p.name !== q.name || p.value !== q.value || (p.namespaceURI ?? null) !== (q.namespaceURI ?? null)) return undefined;
    }
    const cx = x.childNodes;
    const cy = y.childNodes;
    if (cx.length !== cy.length) return undefined;
    pairs.push([x, y]);
    // 文書の順に対を作るため、後ろの子から積む
    for (let i = cx.length - 1; i >= 0; i--) todo.push([cx[i], cy[i]]);
  }
  return delta ?? 0;
}

/** 2 つの節が、子を見ずに同じか (種類・名前・名前空間・属性の名前と値の並び・文字。行・列は見ない) */
export function sameNode(x: XNode, y: XNode): boolean {
  if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName) return false;
  if (x.nodeType !== 1) return (x as Located).nodeValue === (y as Located).nodeValue;
  if ((x.namespaceURI ?? null) !== (y.namespaceURI ?? null)) return false;
  const ax = x.attributes;
  const ay = y.attributes;
  const na = ax?.length ?? 0;
  if (na !== (ay?.length ?? 0)) return false;
  for (let i = 0; i < na; i++) {
    const p = ax![i] as { name: string; value: string; namespaceURI?: string | null };
    const q = ay![i] as { name: string; value: string; namespaceURI?: string | null };
    if (p.name !== q.name || p.value !== q.value || (p.namespaceURI ?? null) !== (q.namespaceURI ?? null)) return false;
  }
  return true;
}

/**
 * 読み込みの結果 (文書の木・入力の場所・読み込みの報告) の、比べられる文字列 (確かめの道具: KUMIORI_IMPORT_REUSE_CHECK と試験)。
 * 物の性質は名前の順。分け合う物 (page-sequence のページマスターなど) は、それぞれの所で書き出す
 * (再利用した物と、読み直した物とで、分け合い方が違ってよい)
 */
export function importPrint(r: { document: unknown; report: { unsupported: Record<string, number>; unsupportedAt?: Record<string, unknown> } }): string {
  const path = new Set<object>();
  const walk = (v: unknown): unknown => {
    if (!v || typeof v !== 'object') return v;
    if (path.has(v)) return '#cycle';
    path.add(v);
    let out: unknown;
    if (Array.isArray(v)) out = v.map(walk);
    else {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) o[k] = walk((v as Record<string, unknown>)[k]);
      const src = nodeSource(v);
      if (src) o['@src'] = src;
      out = o;
    }
    path.delete(v);
    return out;
  };
  const rep = { ...r.report, unsupported: Object.fromEntries(Object.entries(r.report.unsupported).sort()), unsupportedAt: Object.fromEntries(Object.entries(r.report.unsupportedAt ?? {}).sort()) };
  return JSON.stringify({ doc: walk(r.document), report: walk(rep) });
}

/** 2 つの読み込みの結果の、最初に違う所 (前後の字。同じなら undefined) */
export function firstImportDifference(a: Parameters<typeof importPrint>[0], b: Parameters<typeof importPrint>[0]): string | undefined {
  const x = importPrint(a);
  const y = importPrint(b);
  if (x === y) return undefined;
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return `${x.slice(Math.max(0, i - 200), i + 100)} ≠ ${y.slice(Math.max(0, i - 200), i + 100)}`;
}
