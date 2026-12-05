/**
 * shapeOutside — 回り込みの形 (CSS Shapes 1)。
 *
 *  - 読み込み (parseShapeOutside): shape-outside の値 (none | [ <basic-shape> || <shape-box> ] | <image>。§6.1) を ShapeOutside にする。
 *    長さは計算値 (px などの絶対の長さ。カスケードが em を px に直したもの) を pt にする
 *  - 組版 (shapeRows): float の margin box の大きさと、形の指定から、行の箱が避ける範囲 (float area。§3.1) を、
 *    block 方向の細かい帯 (step pt ごと) の、inline 方向の範囲 [lo, hi] の表にする。範囲は margin box の inline 始端から。
 *    行の幅を決めるとき (layoutEngine の lineRange) は、行の block 方向の範囲に重なる帯の、いちばん食い込む値を使う
 *
 * 形の計算 (CSS Shapes 1):
 *  - 基本の図形 (§4.1): inset()・rect()・xywh() (inset に直す)・circle()・ellipse()・polygon()・path()。座標は参照の箱 (§6.1 の <shape-box>。
 *    既定 margin-box) の左上から。曲線 (円・楕円・角丸・パスの曲線) は細かい折れ線にする
 *  - 箱だけ (§6.1): 参照の箱の形。角丸 (border-radius) は、border box の半径を、margin box では margin の分だけ広げ (半径が 0 の角は 0 のまま)、
 *    padding box・content box では罫線・内側の余白の分だけ縮める (CSS Backgrounds 3 §4.2)
 *  - 画像 (§6.1・§6.2): 不透明度が shape-image-threshold より大きい画素の集まり。画像は内容の箱に合わせて引き伸ばして置く。
 *    透明度の無い画像 (JPEG) は、画像の矩形の全体。画素にできない画像 (読めない・対応していない形式) は none と同じ (§6.1)
 *  - shape-margin (§6.3): 形を、その幅の円で広げる (形のどの点からも、その距離の内の点を足す)
 *  - 最後に margin box で切り抜く (§3.1)。帯の中に形が無ければ、その帯の行は float を避けない
 *
 * 重さの上限: 帯の数 (SHAPE_MAX_ROWS)・折れ線の辺を帯に割り付ける手間・shape-margin で広げる手間 (SHAPE_WORK) を超えるときは、
 * 帯を太くする (形が粗くなるだけで、組版は止めない)。画像の形は、画像を画素に戻す上限 (1 枚の画像の上限 imagePixels) の内だけ作り、
 * 作った表を画像ごとに覚える
 */
import type { BasicShape, BorderRadius, ShapeLength, ShapeOutside, ShapeRadius, WritingMode } from './types';
import type { Seg } from './matrix';
import { parsePathData, parseSvg, type XmlNode } from './svg';
import { decodeBmp, decodeGif, decodePngForPdfSync, pngWithinLimits } from './pixels';
import { decodeWebp } from './webp';
import { gradientSvg, isCssGradient } from './cssGradient';
import { paintShapesToPixels } from './svgFilterRaster';
import { splitTop } from './cssText';
import { trimCss } from './whitespace';

const PT_PER_PX = 0.75;

/** 帯の太さの下限 (pt) */
export const SHAPE_MIN_STEP = 0.25;
/** 1 つの float の帯の数の上限 */
export const SHAPE_MAX_ROWS = 2000;
/** 1 つの float の形を帯にする手間 (辺 × 帯・帯 × 広げる幅の帯) の上限 */
export const SHAPE_WORK = 4_000_000;
/** 形の折れ線の点の数の上限 (polygon() の点・曲線を折れ線にした点)。超える分は使わない */
export const SHAPE_MAX_POINTS = 100_000;
/**
 * 画像の形を作るとき、画像 (SVG・グラデーション) を画素にする大きさの上限 (1 辺の画素の数)。画素にする大きさは、内容の箱の大きさの CSS の px
 * (画像を内容の箱の大きさで置いたときの画素。Chromium も同じ格子で形を作る)
 */
const VECTOR_MASK_MAX = 2048;

// ───────────── 読み込み ─────────────

const UNIT_PT: Record<string, number> = { px: 0.75, pt: 1, pc: 12, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, q: 72 / 101.6 };

/** <length-percentage> (計算値の絶対の長さ・割合・calc(割合 ± 長さ)) */
function lenPct(t: string, nonNegative = false): ShapeLength | undefined {
  const s = trimCss(t).toLowerCase();
  const one = (u: string): ShapeLength | undefined => {
    const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)([a-z%]*)$/.exec(trimCss(u));
    if (!m) return undefined;
    const n = parseFloat(m[1]);
    if (m[2] === '%') return { pt: 0, pct: n / 100 };
    if (!m[2]) return n === 0 ? { pt: 0, pct: 0 } : undefined;
    const k = UNIT_PT[m[2]];
    return k === undefined ? undefined : { pt: n * k, pct: 0 };
  };
  let v: ShapeLength | undefined;
  const c = /^calc\((.*)\)$/.exec(s);
  if (c) {
    // calc(a ± b) (割合と長さの和だけ)
    const parts = trimCss(c[1]).split(/[\t\n\f\r ]+([+-])[\t\n\f\r ]+/);
    let acc: ShapeLength | undefined = one(parts[0]);
    for (let i = 1; acc && i + 1 < parts.length; i += 2) {
      const b = one(parts[i + 1]);
      if (!b) return undefined;
      const k = parts[i] === '-' ? -1 : 1;
      acc = { pt: acc.pt + k * b.pt, pct: acc.pct + k * b.pct };
    }
    v = parts.length % 2 === 1 ? acc : undefined;
  } else v = one(s);
  if (!v || (nonNegative && v.pt < 0 && v.pct <= 0) || (nonNegative && v.pct < 0)) return undefined;
  return v;
}

const ZERO: ShapeLength = { pt: 0, pct: 0 };
const pct = (p: number): ShapeLength => ({ pt: 0, pct: p });
/** 符号を変える (0 は 0 のまま。-0 を作らない) */
const neg = (v: number) => (v === 0 ? 0 : -v);

/** 空白で区切った語 (関数の括弧の中は区切らない) */
function words(s: string): string[] {
  return splitTop(trimCss(s), ' ').map((w) => trimCss(w)).filter(Boolean);
}

/** <position> (CSS Values 4 §9.1) を、参照の箱の左上からの長さにする */
function position(ws: string[]): { x: ShapeLength; y: ShapeLength } | undefined {
  const kw = (w: string) => /^(left|right|top|bottom|center)$/.test(w);
  const edge = (w: string, off: ShapeLength): [ 'x' | 'y', ShapeLength ] | undefined => {
    if (w === 'left') return ['x', off];
    if (w === 'top') return ['y', off];
    if (w === 'right') return ['x', { pt: neg(off.pt), pct: 1 - off.pct }];
    if (w === 'bottom') return ['y', { pt: neg(off.pt), pct: 1 - off.pct }];
    return undefined;
  };
  if (ws.length === 0) return { x: pct(0.5), y: pct(0.5) };
  if (ws.length === 1) {
    const w = ws[0];
    if (w === 'center') return { x: pct(0.5), y: pct(0.5) };
    if (w === 'top' || w === 'bottom') return { x: pct(0.5), y: edge(w, ZERO)![1] };
    if (w === 'left' || w === 'right') return { x: edge(w, ZERO)![1], y: pct(0.5) };
    const l = lenPct(w);
    return l ? { x: l, y: pct(0.5) } : undefined;
  }
  if (ws.length === 2) {
    let [a, b] = ws;
    // 縦の語が先、横の語が後なら入れ替える (top left・bottom 10px は不可: 横の後に縦の順だけ長さを取れる)
    if (/^(top|bottom)$/.test(a) || /^(left|right)$/.test(b)) {
      if (!kw(b)) return undefined;
      [a, b] = [b, a];
    }
    const x = a === 'center' ? pct(0.5) : /^(left|right)$/.test(a) ? edge(a, ZERO)![1] : lenPct(a);
    const y = b === 'center' ? pct(0.5) : /^(top|bottom)$/.test(b) ? edge(b, ZERO)![1] : lenPct(b);
    if (!x || !y || /^(top|bottom)$/.test(a) || /^(left|right)$/.test(b)) return undefined;
    return { x, y };
  }
  // 3・4 語: 端の語と、その端からの長さ (right 10px bottom 20px・left top 10px など)
  let x: ShapeLength | undefined;
  let y: ShapeLength | undefined;
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    if (!kw(w)) return undefined;
    const off = i + 1 < ws.length && !kw(ws[i + 1]) ? lenPct(ws[++i]) : ZERO;
    if (!off) return undefined;
    if (w === 'center') {
      if (off !== ZERO) return undefined;
      if (!x) x = pct(0.5);
      else if (!y) y = pct(0.5);
      continue;
    }
    const e = edge(w, off)!;
    if (e[0] === 'x') {
      if (x) return undefined;
      x = e[1];
    } else {
      if (y) return undefined;
      y = e[1];
    }
  }
  return x && y ? { x, y } : x ? { x, y: pct(0.5) } : y ? { x: pct(0.5), y } : undefined;
}

/** border-radius の構文 (1〜4 の値 [ / 1〜4 の値 ])。左上・右上・右下・左下の [水平, 垂直] */
function radii(s: string): Array<[ShapeLength, ShapeLength]> | undefined {
  const [hs, vs] = s.split('/').map((p) => words(p));
  if (!hs?.length || hs.length > 4 || (vs && (!vs.length || vs.length > 4))) return undefined;
  const four = (ws: string[]) => {
    const l = ws.map((w) => lenPct(w, true));
    if (l.some((v) => !v)) return undefined;
    const [a, b = a, c = a, d = b] = l as ShapeLength[];
    return [a, b, c, d];
  };
  const h = four(hs);
  const v = vs ? four(vs) : h;
  if (!h || !v) return undefined;
  return h.map((x, i) => [x, v[i]] as [ShapeLength, ShapeLength]);
}

/** <shape-radius> */
function shapeRadius(w: string): ShapeRadius | undefined {
  return w === 'closest-side' || w === 'farthest-side' ? w : lenPct(w, true);
}

/** <basic-shape> の関数 (名前と、括弧の中) */
function basicShape(name: string, body: string): BasicShape | undefined {
  const b = trimCss(body);
  switch (name) {
    case 'inset':
    case 'rect':
    case 'xywh': {
      const k = b.search(/[\t\n\f\r ]round[\t\n\f\r ]/);
      const head = k < 0 ? b : b.slice(0, k);
      const rr = k < 0 ? undefined : radii(b.slice(k + 7));
      if (k >= 0 && !rr) return undefined;
      const ws = words(head);
      let t: ShapeLength;
      let r: ShapeLength;
      let bt: ShapeLength;
      let l: ShapeLength;
      if (name === 'inset') {
        if (!ws.length || ws.length > 4) return undefined;
        const l4 = ws.map((w) => lenPct(w));
        if (l4.some((v) => !v)) return undefined;
        const v4 = l4 as ShapeLength[];
        t = v4[0];
        r = v4[1] ?? t;
        bt = v4[2] ?? t;
        l = v4[3] ?? r;
      } else if (name === 'rect') {
        // rect(top right bottom left): 上・左の端からの位置。auto は上・左なら 0%、下・右なら 100% (CSS Shapes 1 §4.1)
        if (ws.length !== 4) return undefined;
        const at = (w: string, far: boolean) => (w === 'auto' ? pct(far ? 1 : 0) : lenPct(w));
        const p = [at(ws[0], false), at(ws[1], true), at(ws[2], true), at(ws[3], false)];
        if (p.some((v) => !v)) return undefined;
        t = p[0]!;
        l = p[3]!;
        r = { pt: neg(p[1]!.pt), pct: 1 - p[1]!.pct };
        bt = { pt: neg(p[2]!.pt), pct: 1 - p[2]!.pct };
      } else {
        // xywh(x y w h)
        if (ws.length !== 4) return undefined;
        const p = [lenPct(ws[0]), lenPct(ws[1]), lenPct(ws[2], true), lenPct(ws[3], true)];
        if (p.some((v) => !v)) return undefined;
        const [x, y, w, h] = p as ShapeLength[];
        t = y;
        l = x;
        r = { pt: neg(x.pt + w.pt), pct: 1 - x.pct - w.pct };
        bt = { pt: neg(y.pt + h.pt), pct: 1 - y.pct - h.pct };
      }
      return { kind: 'inset', top: t, right: r, bottom: bt, left: l, ...(rr ? { radii: rr } : {}) };
    }
    case 'circle':
    case 'ellipse': {
      const ws = words(b);
      const at = ws.indexOf('at');
      const size = at < 0 ? ws : ws.slice(0, at);
      const pos = position(at < 0 ? [] : ws.slice(at + 1));
      if (!pos || (at >= 0 && at === ws.length - 1)) return undefined;
      if (name === 'circle') {
        if (size.length > 1) return undefined;
        const r = size.length ? shapeRadius(size[0]) : 'closest-side';
        return r ? { kind: 'circle', r, at: pos } : undefined;
      }
      if (size.length !== 0 && size.length !== 2) return undefined;
      const rx = size.length ? shapeRadius(size[0]) : 'closest-side';
      const ry = size.length ? shapeRadius(size[1]) : 'closest-side';
      return rx && ry ? { kind: 'ellipse', rx, ry, at: pos } : undefined;
    }
    case 'polygon': {
      const parts = splitTop(b, ',').map((p) => trimCss(p));
      // 先頭の塗りの規則 (nonzero・evenodd) と round <length> は、外側の範囲に関わらないので、読んで捨てる
      if (parts.length && /^(nonzero|evenodd)?([\t\n\f\r ]*round[\t\n\f\r ]+[^\t\n\f\r ]+)?$/.test(parts[0]) && /^(nonzero|evenodd|round)/.test(parts[0])) parts.shift();
      if (!parts.length) return undefined;
      const points: Array<[ShapeLength, ShapeLength]> = [];
      for (const p of parts) {
        const ws = words(p);
        if (ws.length !== 2) return undefined;
        const x = lenPct(ws[0]);
        const y = lenPct(ws[1]);
        if (!x || !y) return undefined;
        if (points.length < SHAPE_MAX_POINTS) points.push([x, y]);
      }
      return { kind: 'polygon', points };
    }
    case 'path': {
      const parts = splitTop(b, ',').map((p) => trimCss(p));
      if (parts.length === 2 && /^(nonzero|evenodd)$/.test(parts[0])) parts.shift();
      const m = parts.length === 1 ? /^(["'])([\s\S]*)\1$/.exec(parts[0]) : null;
      if (!m || !parsePathData(m[2])) return undefined;
      return { kind: 'path', d: m[2] };
    }
  }
  return undefined;
}

const BOXES = new Set(['margin-box', 'border-box', 'padding-box', 'content-box']);

/**
 * shape-outside の値 (計算値) を読む。none なら null、読めない値なら undefined。
 * url() の画像の鍵は src で作る (htmlImport の背景の画像と同じ鍵)
 */
export function parseShapeOutside(v: string, src: (url: string) => string = (u) => u): Omit<ShapeOutside, 'margin' | 'threshold'> | null | undefined {
  const s = trimCss(v);
  if (/^none$/i.test(s)) return null;
  const u = /^url\([\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^)\t\n\f\r ]*))[\t\n\f\r ]*\)$/i.exec(s);
  if (u) return { image: { src: src(u[1] ?? u[2] ?? u[3] ?? '') } };
  if (isCssGradient(s) && !/\)[\t\n\f\r ]*[^\t\n\f\r ]/.test(s.replace(/^[^(]*\(/, '').replace(/\([^()]*\)/g, ''))) {
    return /^(repeating-)?(linear|radial|conic)-gradient\(/i.test(s) ? { image: { gradient: s } } : undefined;
  }
  let box: ShapeOutside['box'];
  let shape: BasicShape | undefined;
  for (const w of words(s)) {
    const lw = w.toLowerCase();
    if (BOXES.has(lw)) {
      if (box) return undefined;
      box = lw as ShapeOutside['box'];
      continue;
    }
    const f = /^([a-z]+)\(([\s\S]*)\)$/i.exec(w);
    if (!f || shape) return undefined;
    shape = basicShape(f[1].toLowerCase(), f[2]);
    if (!shape) return undefined;
  }
  if (!box && !shape) return undefined;
  return { ...(box ? { box } : {}), ...(shape ? { shape } : {}) };
}

/** shape-outside の値が正しいか (カスケードの値の検査。url() と画像の関数は形だけを見る) */
export function isShapeOutsideValue(v: string): boolean {
  if (/^[\t\n\f\r ]*(image-set|cross-fade|element|image)\(/i.test(v)) return false;
  return parseShapeOutside(v) !== undefined;
}

/** shape-margin の値 (<length-percentage [0,∞]>) */
export function parseShapeMargin(v: string): ShapeLength | undefined {
  return lenPct(v, true);
}

// ───────────── 組版: 形を帯の表にする ─────────────

/** 帯の表: 帯 k (block 方向の [k·step, (k+1)·step)。margin box の block 始端から) の inline 方向の範囲。形の無い帯は NaN */
export interface ShapeRows {
  step: number;
  lo: Float32Array;
  hi: Float32Array;
}

/** 物理の辺 (上・右・下・左) */
interface Sides {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** shapeRows に渡す、float の箱の大きさ */
export interface ShapeGeometry {
  /** 書字方向 (形は物理の座標で決まり、行は論理の block 方向に並ぶ) */
  wm: WritingMode;
  /** margin box の論理の大きさ (inline・block) */
  outerI: number;
  outerB: number;
  /** 物理の margin・罫線の太さ・内側の余白 */
  margin: Sides;
  border: Sides;
  padding: Sides;
  /** border box の角丸 */
  radius?: BorderRadius;
  /** shape-margin の割合の基準 (包含ブロックの inline の大きさ) */
  cbInline: number;
}

/** 画像の形の画素の表 (画像の不透明度。1 画素 1 バイト) */
export interface AlphaMask {
  width: number;
  height: number;
  alpha: Uint8Array;
  /** 透明度を持たない画像 (どの画素も不透明) */
  opaque?: boolean;
}

/** 画像の形を作るのに使うもの (layoutEngine の float から渡す) */
export interface ShapeImageSource {
  /** 画像の登録所の鍵 → バイト列と MIME (無ければ undefined) */
  bytes(src: string): { bytes: Uint8Array; mime: string } | undefined;
  parseXml?: (xml: string) => XmlNode;
  /** 警告 (src は画像の鍵。グラデーションなら、その値) */
  warn?: (text: { ja: string; en: string }, src: string) => void;
}

type Pt = [number, number];

const pick = (l: ShapeLength, base: number) => l.pt + l.pct * base;

/** 曲線を含むパスを折れ線の輪にする (3 次ベジェは 16 に分ける) */
function segsToRings(segs: readonly Seg[], ox: number, oy: number, k = 1): Pt[][] {
  const rings: Pt[][] = [];
  let cur: Pt[] = [];
  let x = 0;
  let y = 0;
  let n = 0;
  for (const s of segs) {
    if (s.op === 'M') {
      if (cur.length > 2) rings.push(cur);
      cur = [[ox + s.x * k, oy + s.y * k]];
      x = s.x;
      y = s.y;
    } else if (s.op === 'L') {
      cur.push([ox + s.x * k, oy + s.y * k]);
      x = s.x;
      y = s.y;
    } else if (s.op === 'C') {
      for (let i = 1; i <= 16; i++) {
        const t = i / 16;
        const u = 1 - t;
        const px = u * u * u * x + 3 * u * u * t * s.x1 + 3 * u * t * t * s.x2 + t * t * t * s.x;
        const py = u * u * u * y + 3 * u * u * t * s.y1 + 3 * u * t * t * s.y2 + t * t * t * s.y;
        cur.push([ox + px * k, oy + py * k]);
      }
      x = s.x;
      y = s.y;
    } else {
      if (cur.length > 2) rings.push(cur);
      cur = [];
    }
    if ((n += cur.length) > SHAPE_MAX_POINTS) break;
  }
  if (cur.length > 2) rings.push(cur);
  return rings;
}

/** 楕円の折れ線 (中心 cx・cy、半径 rx・ry) */
function ellipseRing(cx: number, cy: number, rx: number, ry: number): Pt[] {
  const N = 128;
  const out: Pt[] = [];
  for (let i = 0; i < N; i++) {
    const a = (2 * Math.PI * i) / N;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

/** 角丸の矩形の折れ線 (半径は左上・右上・右下・左下の [水平, 垂直]。和が辺より長ければ同じ比で縮める。CSS Backgrounds 3 §4.5) */
function roundRectRing(x: number, y: number, w: number, h: number, r?: Array<[number, number]>): Pt[] {
  if (w < 0 || h < 0) return [];
  if (!r || r.every(([a, b]) => a <= 0 || b <= 0)) return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const rr = r.map(([a, b]) => (a > 0 && b > 0 ? [a, b] : [0, 0]));
  const f = Math.min(1, w / (rr[0][0] + rr[1][0] || 1), w / (rr[3][0] + rr[2][0] || 1), h / (rr[0][1] + rr[3][1] || 1), h / (rr[1][1] + rr[2][1] || 1));
  const q = rr.map(([a, b]) => [a * f, b * f]);
  const out: Pt[] = [];
  const arc = (cx: number, cy: number, rx: number, ry: number, a0: number) => {
    if (rx <= 0 || ry <= 0) {
      out.push([cx, cy]);
      return;
    }
    for (let i = 0; i <= 16; i++) {
      const a = a0 + (Math.PI / 2) * (i / 16);
      out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
  };
  arc(x + q[0][0], y + q[0][1], q[0][0], q[0][1], Math.PI);
  arc(x + w - q[1][0], y + q[1][1], q[1][0], q[1][1], 1.5 * Math.PI);
  arc(x + w - q[2][0], y + h - q[2][1], q[2][0], q[2][1], 0);
  arc(x + q[3][0], y + h - q[3][1], q[3][0], q[3][1], 0.5 * Math.PI);
  return out;
}

/** margin box の角の半径 (CSS Shapes 1 §6.1): 半径 r を margin m だけ外へ広げる */
function outsetRadius(r: number, m: number): number {
  if (r <= 0 || m <= 0) return Math.max(r, 0);
  const ratio = r / m;
  return ratio >= 1 ? r + m : r + m * (1 + (ratio - 1) ** 3);
}

/** 角の半径 (長さ・百分率) を pt にする */
function cornerLen(v: number | string | { pct: number; len: number }, base: number): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return (parseFloat(v) * base) / 100;
  return Math.max((v.pct * base) / 100 + v.len, 0);
}

/** 基本の図形を、参照の箱 (x, y, w, h) の中の折れ線の輪にする */
function basicRings(sh: BasicShape, x: number, y: number, w: number, h: number): Pt[][] {
  switch (sh.kind) {
    case 'inset': {
      let t = pick(sh.top, h);
      let b = pick(sh.bottom, h);
      let l = pick(sh.left, w);
      let r = pick(sh.right, w);
      // 向かい合う 2 辺の和が箱の大きさを超えれば、和が大きさになるように同じ比で縮める (§4.1)
      if (l + r > w && l + r > 0) {
        const k = w / (l + r);
        l *= k;
        r *= k;
      }
      if (t + b > h && t + b > 0) {
        const k = h / (t + b);
        t *= k;
        b *= k;
      }
      const iw = Math.max(w - l - r, 0);
      const ih = Math.max(h - t - b, 0);
      const rr = sh.radii?.map(([a, c]) => [Math.max(pick(a, iw), 0), Math.max(pick(c, ih), 0)] as [number, number]);
      return [roundRectRing(x + l, y + t, iw, ih, rr)];
    }
    case 'circle':
    case 'ellipse': {
      const cx = pick(sh.at.x, w);
      const cy = pick(sh.at.y, h);
      const side = (r: ShapeRadius, d0: number, d1: number, base: number) =>
        r === 'closest-side' ? Math.min(Math.abs(d0), Math.abs(d1)) : r === 'farthest-side' ? Math.max(Math.abs(d0), Math.abs(d1)) : Math.max(pick(r, base), 0);
      if (sh.kind === 'circle') {
        const r =
          sh.r === 'closest-side'
            ? Math.min(Math.abs(cx), Math.abs(w - cx), Math.abs(cy), Math.abs(h - cy))
            : sh.r === 'farthest-side'
              ? Math.max(Math.abs(cx), Math.abs(w - cx), Math.abs(cy), Math.abs(h - cy))
              : Math.max(pick(sh.r, Math.hypot(w, h) / Math.SQRT2), 0);
        return r > 0 ? [ellipseRing(x + cx, y + cy, r, r)] : [];
      }
      const rx = side(sh.rx, cx, w - cx, w);
      const ry = side(sh.ry, cy, h - cy, h);
      return rx > 0 && ry > 0 ? [ellipseRing(x + cx, y + cy, rx, ry)] : [];
    }
    case 'polygon':
      return [sh.points.map(([px, py]) => [x + pick(px, w), y + pick(py, h)] as Pt)];
    case 'path': {
      // path() の座標は参照の箱の左上からの CSS の px (CSS Shapes 1 §4.1)
      const segs = parsePathData(sh.d);
      return segs ? segsToRings(segs, x, y, PT_PER_PX) : [];
    }
  }
}

/** 画像の不透明度の表を覚える (画像のバイト列 → 表)。同じ画像を何度も画素に戻さない */
const maskCache = new WeakMap<Uint8Array, Map<string, AlphaMask | null>>();

/** 画像のバイト列を不透明度の表にする (SVG は w × h の画素に)。読めなければ null */
function decodeMask(bytes: Uint8Array, mime: string, parseXml: ((xml: string) => XmlNode) | undefined, w: number, h: number): AlphaMask | null {
  const b = bytes;
  // JPEG は透明度を持たない (どの画素も不透明)
  if (b[0] === 0xff && b[1] === 0xd8) return { width: 1, height: 1, alpha: new Uint8Array([255]), opaque: true };
  const fromRgba = (p: { width: number; height: number; data?: ArrayLike<number>; rgba?: ArrayLike<number> } | undefined): AlphaMask | null => {
    if (!p || p.width <= 0 || p.height <= 0) return null;
    const src = (p.rgba ?? p.data)!;
    const a = new Uint8Array(p.width * p.height);
    for (let i = 0; i < a.length; i++) a[i] = src[i * 4 + 3];
    return { width: p.width, height: p.height, alpha: a };
  };
  if (b[0] === 0x89 && b[1] === 0x50) {
    // PDF に入れるときと同じ復号 (pixels.ts の decodePngForPdfSync) で、描かれる画像と同じ透明度にする: 灰・RGB の tRNS の色の画素は透明
    // (W3C の PNG の仕様 (Second Edition) §11.3.2.1)、Adam7 の飛び越し (§8.2) も読む。上限は文書の画像と同じ (pngWithinLimits)。
    // α の無い (透明な画素の無い) PNG は、全部の画素を 255 にする (前と同じ形で、shape-image-threshold (CSS Shapes 1 §6.2) と比べる)
    if (!pngWithinLimits(b)) return null;
    const p = decodePngForPdfSync(b);
    if (!p || p === 'broken' || p.width <= 0 || p.height <= 0) return null;
    return { width: p.width, height: p.height, alpha: p.alpha ?? new Uint8Array(p.width * p.height).fill(255) };
  }
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return fromRgba(decodeGif(b));
  if (b[0] === 0x42 && b[1] === 0x4d) return fromRgba(decodeBmp(b));
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57) return fromRgba(decodeWebp(b));
  if (/svg/.test(mime) && parseXml) return svgMask(new TextDecoder().decode(b), parseXml, w, h);
  return null;
}

/** SVG の文字列を、w × h の画素の不透明度の表にする (viewBox の全体を引き伸ばす) */
function svgMask(text: string, parseXml: (xml: string) => XmlNode, w: number, h: number): AlphaMask | null {
  let doc;
  try {
    doc = parseSvg(text, parseXml);
  } catch {
    return null;
  }
  if (!doc) return null;
  const [vx, vy, vw, vh] = doc.viewBox;
  if (!(vw > 0) || !(vh > 0)) return null;
  // 画像は内容の箱に合わせて置く (置換要素の幅と高さに内容の箱の大きさを指定したのと同じ)。preserveAspectRatio は使わず、viewBox の全体を引き伸ばす
  const px = paintShapesToPixels(doc.shapes, [w / vw, 0, 0, h / vh, -vx * (w / vw), -vy * (h / vh)], w, h);
  const a = new Uint8Array(w * h);
  for (let i = 0; i < a.length; i++) a[i] = Math.round(Math.min(Math.max(px[i * 4 + 3], 0), 1) * 255);
  return { width: w, height: h, alpha: a };
}

/** 画像の不透明度の表 (覚えたものを使う)。作れなければ null */
function imageMask(spec: NonNullable<ShapeOutside['image']>, cw: number, ch: number, img: ShapeImageSource): AlphaMask | null {
  // ベクターの画像を画素にする大きさ: 内容の箱の CSS の px (上限 VECTOR_MASK_MAX)
  const w = Math.max(1, Math.min(VECTOR_MASK_MAX, Math.round(cw / PT_PER_PX)));
  const h = Math.max(1, Math.min(VECTOR_MASK_MAX, Math.round(ch / PT_PER_PX)));
  if ('gradient' in spec) {
    if (!img.parseXml || cw <= 0 || ch <= 0) return null;
    const svg = gradientSvg(spec.gradient, cw, ch, spec.fontSize ?? 12);
    return svg ? svgMask(svg, img.parseXml, w, h) : null;
  }
  const got = img.bytes(spec.src);
  if (!got) return null;
  let per = maskCache.get(got.bytes);
  if (!per) maskCache.set(got.bytes, (per = new Map()));
  const key = /svg/.test(got.mime) ? `${got.mime} ${w}x${h}` : got.mime;
  if (!per.has(key)) per.set(key, decodeMask(got.bytes, got.mime, img.parseXml, w, h));
  return per.get(key)!;
}

/** 物理の点 (margin box の左上から) → 論理の点 [inline, block] */
function toLogical(wm: WritingMode, W: number): (x: number, y: number) => Pt {
  if (wm === 'horizontal-tb') return (x, y) => [x, y];
  if (wm === 'vertical-lr') return (x, y) => [y, x];
  return (x, y) => [y, W - x];
}

/**
 * 回り込みの形を帯の表にする。形が無い (none と同じ: 画像を読めないなど) なら undefined。
 * 表の帯は margin box の block 始端から、範囲は margin box の inline 始端から、margin box で切り抜いたもの
 */
export function shapeRows(spec: ShapeOutside, g: ShapeGeometry, img: ShapeImageSource): ShapeRows | undefined {
  const horizontal = g.wm === 'horizontal-tb';
  const W = horizontal ? g.outerI : g.outerB;
  const H = horizontal ? g.outerB : g.outerI;
  if (!(g.outerB > 0) || !(W >= 0) || !(H >= 0)) return undefined;
  const { margin: m, border: bw, padding: p } = g;
  const bx = { x: m.left, y: m.top, w: W - m.left - m.right, h: H - m.top - m.bottom };
  const px = { x: bx.x + bw.left, y: bx.y + bw.top, w: bx.w - bw.left - bw.right, h: bx.h - bw.top - bw.bottom };
  const cx = { x: px.x + p.left, y: px.y + p.top, w: px.w - p.left - p.right, h: px.h - p.top - p.bottom };
  const box = spec.box ?? 'margin-box';
  const ref = box === 'margin-box' ? { x: 0, y: 0, w: W, h: H } : box === 'border-box' ? bx : box === 'padding-box' ? px : cx;
  const marginPt = spec.margin ? Math.max(pick(spec.margin, g.cbInline), 0) : 0;
  const map = toLogical(g.wm, W);

  // 帯の太さ: 下限・帯の数の上限・shape-margin で広げる手間の上限から決める
  const span = g.outerB + 2 * marginPt;
  let step = Math.max(SHAPE_MIN_STEP, span / SHAPE_MAX_ROWS, Math.sqrt((2 * marginPt * span) / SHAPE_WORK));

  // 形 (折れ線の輪、または block 方向の細片の並び)
  let rings: Pt[][] | undefined;
  let strips: Array<[number, number, number, number]> | undefined; // [b0, b1, i0, i1] (論理)
  if (spec.image) {
    const mask = imageMask(spec.image, Math.max(cx.w, 0), Math.max(cx.h, 0), img);
    if (!mask) {
      img.warn?.({ ja: '回り込みの形の画像 (shape-outside) を画素にできないため、形を使いません (none と同じ)', en: 'the shape-outside image cannot be decoded into pixels; the float uses no shape (same as none)' }, 'src' in spec.image ? spec.image.src : spec.image.gradient);
      return undefined;
    }
    if (cx.w <= 0 || cx.h <= 0) return undefined;
    // 不透明度がしきい値より大きい画素 (§6.2)。しきい値は丸めずに比べる (0.5 は 127.5: 128 以上の画素)
    const thr = Math.min(Math.max(spec.threshold ?? 0, 0), 1) * 255;
    if (mask.opaque) rings = [[[cx.x, cx.y], [cx.x + cx.w, cx.y], [cx.x + cx.w, cx.y + cx.h], [cx.x, cx.y + cx.h]]];
    else {
      strips = [];
      const { width: mw, height: mh, alpha } = mask;
      const sx = cx.w / mw;
      const sy = cx.h / mh;
      // 帯の向き: 横書きは画素の行、縦書きは画素の列が block 方向の細片になる
      if (horizontal) {
        for (let j = 0; j < mh; j++) {
          let a = -1;
          let z = -1;
          const row = j * mw;
          for (let i = 0; i < mw; i++) if (alpha[row + i] > thr) (a < 0 && (a = i), (z = i));
          if (a >= 0) strips.push([cx.y + j * sy, cx.y + (j + 1) * sy, cx.x + a * sx, cx.x + (z + 1) * sx]);
        }
      } else {
        for (let i = 0; i < mw; i++) {
          let a = -1;
          let z = -1;
          for (let j = 0; j < mh; j++) if (alpha[j * mw + i] > thr) (a < 0 && (a = j), (z = j));
          if (a < 0) continue;
          const x0 = cx.x + i * sx;
          const x1 = x0 + sx;
          const b0 = g.wm === 'vertical-lr' ? x0 : W - x1;
          strips.push([b0, b0 + sx, cx.y + a * sy, cx.y + (z + 1) * sy]);
        }
      }
    }
  } else if (spec.shape) {
    rings = basicRings(spec.shape, ref.x, ref.y, ref.w, ref.h);
  } else {
    // 箱の形: border box の角丸を、参照の箱に合わせて広げる・縮める (§6.1・CSS Backgrounds 3 §4.2)
    const r = g.radius;
    const corners: Array<[number, number]> | undefined = r?.corners
      ? r.corners.map(([h, v]) => [cornerLen(h, bx.w), cornerLen(v, bx.h)])
      : r && (r.rx > 0 || r.ry > 0)
        ? [0, 1, 2, 3].map(() => [r.rx, r.ry] as [number, number])
        : undefined;
    const adj = corners?.map(([h, v], k) => {
      // 角ごとの横の辺 (左上・左下は左、右上・右下は右) と縦の辺 (左上・右上は上)
      const hs = k === 0 || k === 3 ? 'left' : 'right';
      const vs = k === 0 || k === 1 ? 'top' : 'bottom';
      if (h <= 0 || v <= 0) return [0, 0] as [number, number];
      // margin box: 半径と margin の比が 1 以上なら半径 + margin、1 未満なら半径 + margin × (1 + (比 − 1)³) (CSS Shapes 1 §6.1 の margin-box。
      // CSS Backgrounds 3 §7.2 の影の広げと同じ式)。Chromium は半径を広げず、border box の半径のままにする (仕様と違う)
      if (box === 'margin-box') return [outsetRadius(h, m[hs]), outsetRadius(v, m[vs])] as [number, number];
      if (box === 'border-box') return [h, v] as [number, number];
      const dh = bw[hs] + (box === 'content-box' ? p[hs] : 0);
      const dv = bw[vs] + (box === 'content-box' ? p[vs] : 0);
      return [Math.max(h - dh, 0), Math.max(v - dv, 0)] as [number, number];
    });
    rings = [roundRectRing(ref.x, ref.y, ref.w, ref.h, adj)];
  }

  // 帯の表 (shape-margin の分だけ上下に広げた範囲で作り、広げた後に margin box の block の範囲を取り出す)
  const pad = Math.ceil(marginPt / step);
  const lrings = rings?.map((ring) => ring.map(([x, y]) => map(x, y)));
  // 折れ線の辺を帯に割り付ける手間が上限を超えるなら、帯を太くする
  if (lrings) {
    let work = 0;
    for (const ring of lrings) for (let k = 0; k < ring.length; k++) work += Math.abs(ring[k][1] - ring[(k + 1) % ring.length][1]) / step + 1;
    if (work > SHAPE_WORK) step *= work / SHAPE_WORK;
  }
  const base = -pad * step;
  const n = Math.ceil(g.outerB / step) + 2 * pad;
  const lo = new Float64Array(n).fill(Infinity);
  const hi = new Float64Array(n).fill(-Infinity);
  const put = (r: number, a: number, b: number) => {
    if (r < 0 || r >= n) return;
    if (a < lo[r]) lo[r] = a;
    if (b > hi[r]) hi[r] = b;
  };
  if (lrings) {
    for (const ring of lrings) {
      for (let k = 0; k < ring.length; k++) {
        const [i1, b1] = ring[k];
        const [i2, b2] = ring[(k + 1) % ring.length];
        const bMin = Math.min(b1, b2);
        const bMax = Math.max(b1, b2);
        const r0 = Math.max(0, Math.floor((bMin - base) / step));
        const r1 = Math.min(n - 1, Math.floor((bMax - base) / step));
        for (let r = r0; r <= r1; r++) {
          // 帯 r の範囲に辺を切り詰め、その両端の inline の位置で範囲を広げる
          const y0 = base + r * step;
          const y1 = y0 + step;
          let a: number;
          let b: number;
          if (bMax - bMin < 1e-9) {
            a = Math.min(i1, i2);
            b = Math.max(i1, i2);
          } else {
            const t0 = (Math.max(y0, bMin) - b1) / (b2 - b1);
            const t1 = (Math.min(y1, bMax) - b1) / (b2 - b1);
            const ia = i1 + (i2 - i1) * t0;
            const ib = i1 + (i2 - i1) * t1;
            a = Math.min(ia, ib);
            b = Math.max(ia, ib);
          }
          put(r, a, b);
        }
      }
    }
  }
  if (strips) {
    for (const [b0, b1, i0, i1] of strips) {
      const r0 = Math.max(0, Math.floor((b0 - base) / step));
      const r1 = Math.min(n - 1, Math.ceil((b1 - base) / step) - 1);
      for (let r = r0; r <= r1; r++) put(r, i0, i1);
    }
  }
  // shape-margin: 帯 j の範囲を、ほかの帯 k の範囲を半径 marginPt の円で広げたもので広げる (帯の間の距離は、帯の端どうしの最短)
  let LO = lo;
  let HI = hi;
  if (marginPt > 0) {
    LO = new Float64Array(n).fill(Infinity);
    HI = new Float64Array(n).fill(-Infinity);
    const w = Math.ceil(marginPt / step);
    for (let k = 0; k < n; k++) {
      if (!(hi[k] >= lo[k])) continue;
      for (let j = Math.max(0, k - w); j <= Math.min(n - 1, k + w); j++) {
        const d = Math.max(0, Math.abs(j - k) - 1) * step;
        if (d > marginPt) continue;
        const e = Math.sqrt(marginPt * marginPt - d * d);
        if (lo[k] - e < LO[j]) LO[j] = lo[k] - e;
        if (hi[k] + e > HI[j]) HI[j] = hi[k] + e;
      }
    }
  }
  // margin box で切り抜く (inline は [0, outerI]、block は表の範囲)
  const rows = Math.ceil(g.outerB / step);
  const outLo = new Float32Array(rows);
  const outHi = new Float32Array(rows);
  let any = false;
  for (let r = 0; r < rows; r++) {
    const a = Math.max(LO[r + pad], 0);
    const b = Math.min(HI[r + pad], g.outerI);
    if (b >= a && Number.isFinite(a) && Number.isFinite(b)) {
      outLo[r] = a;
      outHi[r] = b;
      any = true;
    } else outLo[r] = outHi[r] = NaN;
  }
  // 形がまったく無くても、表は返す (どの行も float を避けない)
  void any;
  return { step, lo: outLo, hi: outHi };
}

/**
 * 帯の表から、行の block 方向の範囲 [y0, y1) (margin box の block 始端から) に重なる帯の、いちばん外の範囲。
 * 重なる帯に形が無ければ undefined (行は float を避けない)
 */
export function shapeExtent(t: ShapeRows, y0: number, y1: number): { lo: number; hi: number } | undefined {
  const n = t.lo.length;
  const r0 = Math.max(0, Math.floor(y0 / t.step + 1e-6));
  const r1 = Math.min(n - 1, Math.ceil(y1 / t.step - 1e-6) - 1);
  let lo = Infinity;
  let hi = -Infinity;
  for (let r = r0; r <= r1; r++) {
    const a = t.lo[r];
    if (a !== a) continue;
    if (a < lo) lo = a;
    if (t.hi[r] > hi) hi = t.hi[r];
  }
  return hi >= lo ? { lo, hi } : undefined;
}

/**
 * 置いた float の形 (region の端からの占有量の帯。layoutEngine の PlacedFloat.shape) の、行の範囲 [y0, y1) (float の b0 から) での占有量。
 * 重なる帯に形が無ければ undefined。next は、y0 の帯より後で、占有量が今の値より小さくなる最初の帯の始まり (無ければ表の終わり)
 */
export function shapeSize(t: { step: number; size: Float32Array }, y0: number, y1: number): { size: number; next: number } | undefined {
  const n = t.size.length;
  const r0 = Math.max(0, Math.floor(y0 / t.step + 1e-6));
  const r1 = Math.min(n - 1, Math.ceil(y1 / t.step - 1e-6) - 1);
  let size = -Infinity;
  for (let r = r0; r <= r1; r++) {
    const v = t.size[r];
    if (v === v && v > size) size = v;
  }
  if (!(size > -Infinity)) return undefined;
  let k = r0 + 1;
  while (k < n && t.size[k] === t.size[k] && t.size[k] >= size - 1e-6) k++;
  return { size, next: k * t.step };
}
