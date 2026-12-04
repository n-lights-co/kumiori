/**
 * cascadeReuse — 再組版で、前の文書のカスケードの計算値を、直していない要素に再利用するための部品 (design/incremental-cascade.md)。
 *  - DOM の形 (domShape): 要素ごとの名前・属性・親と部分木の範囲・:empty の照合の結果・中の文字で決まる書字の向き。前の文書の DOM そのものは持たない
 *  - 前の文書の要素との対応と、スタイルが変わりうる要素 (汚れた要素) の判定 (diffDomShapes)
 *  - スタイルシートのセレクターが、要素とその祖先のほかに何を読むか (selectorDeps)
 * 判定は大づかみで、漏れの無い側に倒す (汚れた要素が多すぎることはあっても、少なすぎることは無い)。決められないときは全部を計算し直す
 */
import { autoDirection, isAutoDirection, type Selector } from './cssSelector';

/**
 * セレクターが、照合する要素とその祖先 (名前・属性) のほかに読むもの。
 *  - sibling: 兄弟 (兄弟の結合子 + ~ と、構造の擬似クラス :first-child・:nth-child() など)
 *  - empty: 子の要素と文字の有無 (:empty)
 *  - dir: 中の文字で決まる書字の向き (:dir() と、dir="auto"・bdi の要素)
 *  - has: 子孫・後ろの兄弟 (:has())
 */
export interface SelectorDeps {
  sibling: boolean;
  empty: boolean;
  dir: boolean;
  has: boolean;
}

/**
 * 擬似クラスの名前の分け方 (cssSelector.ts の matchPseudo の case の名前の全部。test/cascadeReuse.test.ts が、揃っていることを確かめる)。
 * ここに無い名前 (動的な擬似クラス・知らない擬似クラス) は、matchPseudo がいつも偽にするので、DOM に依らない
 */
export const PSEUDO_CLASS_DEPS: Readonly<Record<string, 'element' | 'sibling' | 'empty' | 'dir' | 'has' | 'nested'>> = {
  // 要素そのものか、その祖先の名前・属性で決まる (:root・:scope は親の有無、:lang() と :heading は祖先の属性)
  root: 'element',
  scope: 'element',
  lang: 'element',
  heading: 'element',
  link: 'element',
  'any-link': 'element',
  checked: 'element',
  disabled: 'element',
  enabled: 'element',
  // 兄弟の並びで決まる
  'first-child': 'sibling',
  'last-child': 'sibling',
  'only-child': 'sibling',
  'first-of-type': 'sibling',
  'last-of-type': 'sibling',
  'only-of-type': 'sibling',
  'nth-child': 'sibling',
  'nth-last-child': 'sibling',
  'nth-of-type': 'sibling',
  'nth-last-of-type': 'sibling',
  empty: 'empty',
  dir: 'dir',
  has: 'has',
  // 中のセレクターの依存 (:not()・:is() など)
  not: 'nested',
  is: 'nested',
  where: 'nested',
  matches: 'nested',
  '-webkit-any': 'nested',
};

/** セレクターの並びの依存を deps に足す */
export function addSelectorDeps(sel: Selector, deps: SelectorDeps): void {
  const stack: Selector[] = [sel];
  while (stack.length) {
    const s = stack.pop()!;
    for (const c of s.combs) if (c !== ' ' && c !== '>') deps.sibling = true;
    for (const comp of s.compounds)
      for (const p of comp.pseudos) {
        const kind = Object.hasOwn(PSEUDO_CLASS_DEPS, p.name) ? PSEUDO_CLASS_DEPS[p.name] : undefined;
        if (kind === 'sibling' || kind === 'empty' || kind === 'dir' || kind === 'has') deps[kind] = true;
        // :nth-child(… of S) の S、:not()・:is() などの中のセレクター
        if (p.of) for (const x of p.of) stack.push(x);
        if (p.sub && kind !== 'has') for (const x of p.sub) stack.push(x);
      }
  }
}

/**
 * DOM の要素の形 (文書順。部分木は [i, end[i]) の連続した範囲)。前の文書の分は、計算値と一緒にタイプセッターが持つ
 */
export interface DomShape {
  n: number;
  /** 名前空間と要素の名前 */
  names: string[];
  /** 属性の並び (名前と値を書いた順に並べた文字列) */
  attrs: string[];
  /** 親の要素の番号 (根元は -1) */
  parent: Int32Array;
  /** 部分木の終わり (最後の子孫の番号 + 1) */
  end: Int32Array;
  /** :empty の照合の結果 (子の要素も、空でない文字の節も無い。cssSelector.ts の matchPseudo と同じ) */
  empty: Uint8Array;
  /** 中の文字で決まる書字の向き (dir="auto" か dir の無い bdi の要素だけ。0: そうでない要素・1: ltr・2: rtl) */
  autoDir: Uint8Array;
  /**
   * 要素の文字の指紋 (要素の直下の文字の節・CDATA の中身の FNV-1a。子の要素の中は入らない)。カスケードは使わない (文字の直しで計算値が
   * 変わりうるのは :empty と書字の向きで、上の 2 つで見る)。読み込みの木作りの再利用 (design/incremental-import.md の案 Y1) が、
   * 部分木の文字が前と同じかを見るのに使う (textChanged)
   */
  text: Uint32Array;
}

/** 要素の直下の文字の節・CDATA の中身の指紋 (FNV-1a 32 ビット。節の境目も入れる) */
function ownTextPrint(el: Element): number {
  let h = 0x811c9dc5;
  for (let c = el.firstChild; c; c = c.nextSibling) {
    if (c.nodeType !== 3 && c.nodeType !== 4) continue;
    const t = c.nodeValue ?? '';
    for (let k = 0; k < t.length; k++) h = Math.imul(h ^ t.charCodeAt(k), 0x01000193);
    h = Math.imul(h ^ 0xffff, 0x01000193);
  }
  return h >>> 0;
}

const attrsOf = (el: Element): string => {
  const a = el.attributes;
  if (!a || !a.length) return '';
  let s = '';
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    s += `${x.name}\u0001${x.value}\u0002`;
  }
  return s;
};

/** 根元の要素から下の DOM の形と、文書順の要素の並び (再帰を使わない) */
export function domShape(root: Element): { shape: DomShape; els: Element[] } {
  const els: Element[] = [];
  const parents: number[] = [];
  const stack: Array<[Element, number]> = [[root, -1]];
  while (stack.length) {
    const [el, p] = stack.pop()!;
    els.push(el);
    parents.push(p);
    const i = els.length - 1;
    const kids: Element[] = [];
    for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) kids.push(c as Element);
    for (let k = kids.length - 1; k >= 0; k--) stack.push([kids[k], i]);
  }
  const n = els.length;
  const shape: DomShape = { n, names: new Array(n), attrs: new Array(n), parent: Int32Array.from(parents), end: new Int32Array(n), empty: new Uint8Array(n), autoDir: new Uint8Array(n), text: new Uint32Array(n) };
  for (let i = 0; i < n; i++) {
    const el = els[i];
    shape.names[i] = `${el.namespaceURI ?? ''}|${el.localName ?? el.nodeName}`;
    shape.attrs[i] = attrsOf(el);
    let empty = 1;
    for (let c = el.firstChild; c && empty; c = c.nextSibling) if (c.nodeType === 1 || (c.nodeType === 3 && (c.nodeValue ?? '') !== '')) empty = 0;
    shape.empty[i] = empty;
    if (isAutoDirection(el)) shape.autoDir[i] = autoDirection(el) === 'rtl' ? 2 : 1;
    shape.text[i] = ownTextPrint(el);
    shape.end[i] = i + 1;
  }
  for (let i = n - 1; i > 0; i--) {
    const p = shape.parent[i];
    if (shape.end[i] > shape.end[p]) shape.end[p] = shape.end[i];
  }
  return { shape, els };
}

/**
 * 部分木の文字が前の文書と違う要素の印 (design/incremental-import.md の案 Y1 の下ごしらえ): この文書の要素 i の部分木 [i, end[i]) のどこかに、
 * 前の文書に対応の無い要素か、直下の文字の指紋 (DomShape.text) の違う要素があれば 1。corr は diffDomShapes の要素の対応
 */
export function textChanged(a: DomShape, b: DomShape, corr: Int32Array): Uint8Array {
  const out = new Uint8Array(b.n);
  for (let i = b.n - 1; i >= 0; i--) {
    const o = corr[i];
    if (o < 0 || a.text[o] !== b.text[i]) out[i] = 1;
    if (out[i] && i > 0) out[b.parent[i]] = 1;
  }
  return out;
}

/** 子の要素の番号の並び */
function kids(s: DomShape, i: number): number[] {
  const out: number[] = [];
  for (let j = i + 1; j < s.end[i]; j = s.end[j]) out.push(j);
  return out;
}

/** diffDomShapes の結果: この文書の要素ごとの、前の文書の対応する要素の番号 (無ければ -1) と、汚れた要素の印 */
export type ShapeDiff = { full: false; corr: Int32Array; dirty: Uint8Array; dirtyCount: number } | { full: true; reason: string };

/**
 * 前の文書の形 a と、この文書の形 b から、要素の対応と汚れた要素を求める (design/incremental-cascade.md の 3.2・3.3)。
 * body はこの文書の body の要素の番号 (無ければ -1)。根元・body の属性が違うとき・body が対応しないときは全部 (根元の百分率の高さの基準が
 * 根元と body の page で決まる)
 */
export function diffDomShapes(a: DomShape, b: DomShape, deps: SelectorDeps, body: number): ShapeDiff {
  if (!a.n || !b.n || a.names[0] !== b.names[0]) return { full: true, reason: 'root' };
  if (deps.has) return { full: true, reason: ':has()' };
  const n = b.n;
  const corr = new Int32Array(n).fill(-1);
  const attrDiff = new Uint8Array(n);
  const kidsDiff = new Uint8Array(n);
  const stack: Array<[number, number]> = [[0, 0]];
  while (stack.length) {
    const [o, m] = stack.pop()!;
    corr[m] = o;
    if (a.attrs[o] !== b.attrs[m]) attrDiff[m] = 1;
    const A = kids(a, o);
    const B = kids(b, m);
    let p = 0;
    while (p < A.length && p < B.length && a.names[A[p]] === b.names[B[p]]) p++;
    let s = 0;
    while (s < A.length - p && s < B.length - p && a.names[A[A.length - 1 - s]] === b.names[B[B.length - 1 - s]]) s++;
    if (A.length !== B.length || p + s !== A.length) kidsDiff[m] = 1;
    for (let k = 0; k < p; k++) stack.push([A[k], B[k]]);
    for (let k = 0; k < s; k++) stack.push([A[A.length - 1 - k], B[B.length - 1 - k]]);
  }
  if (attrDiff[0]) return { full: true, reason: 'root attributes' };
  if (body >= 0 && (corr[body] < 0 || attrDiff[body])) return { full: true, reason: 'body' };
  // 汚す範囲を差の配列で数える (部分木は連続した範囲)
  const d = new Int32Array(n + 1);
  const markSub = (i: number) => {
    d[i]++;
    d[b.end[i]]--;
  };
  const mark = (i: number) => {
    d[i]++;
    d[i + 1]--;
  };
  /** 子の全部の部分木を汚す親 (兄弟の依存。親ごとに 1 度だけ) */
  const allKids = new Uint8Array(n);
  for (let m = 0; m < n; m++) {
    const o = corr[m];
    if (o < 0) {
      mark(m);
      continue;
    }
    if (attrDiff[m]) {
      markSub(m);
      if (deps.sibling && b.parent[m] >= 0) allKids[b.parent[m]] = 1;
    }
    if (kidsDiff[m] && deps.sibling) allKids[m] = 1;
    // :empty・:dir() の結果が変わった要素は、兄弟の結合子 (+ ~) の左に書いたセレクターで、後ろの兄弟 (とその子孫) の計算値も変える
    // (Selectors 4 §16.1・§16.2)。兄弟に依る規則があれば、親の子を全部汚す (属性の違いと同じ)
    if (deps.empty && a.empty[o] !== b.empty[m]) {
      mark(m);
      if (deps.sibling && b.parent[m] >= 0) allKids[b.parent[m]] = 1;
    }
    if (deps.dir && a.autoDir[o] !== b.autoDir[m]) {
      markSub(m);
      if (deps.sibling && b.parent[m] >= 0) allKids[b.parent[m]] = 1;
    }
  }
  for (let m = 0; m < n; m++) if (allKids[m]) for (const c of kids(b, m)) markSub(c);
  const dirty = new Uint8Array(n);
  let run = 0;
  let dirtyCount = 0;
  for (let m = 0; m < n; m++) {
    run += d[m];
    if (run > 0) {
      dirty[m] = 1;
      dirtyCount++;
    }
  }
  if (dirtyCount * 2 > n) return { full: true, reason: 'too many' };
  return { full: false, corr, dirty, dirtyCount };
}
