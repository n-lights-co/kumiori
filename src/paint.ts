/**
 * paint — Area Tree を再帰走査し、描画命令 (Painter) に落とす共通ウォーカー。
 * Canvas / PDF レンダラーは Painter を実装するだけで、座標計算は完全に共有される。
 * 座標はすべて「Sheet 左上原点・y 下向き・pt」。PDF 側で下原点に変換する。
 */
import { inkClip, inkSpans } from './inkSkip';
import { composeOrientation, invertOrientation, NO_ORIENTATION, orientationMatrix, orientationSwapsAxes, sameOrientation, type ImageOrientation } from './exifOrientation';
import { diag, type Diagnostic } from './diagnostics';
import { nestLimit, NESTING_DEPTHS } from './limits';
import { parseColor } from './color';
import { IDENTITY, isIdentity, mul, transformSegs, type Matrix, type Seg } from './matrix';
import type { Area, BorderRadius, BorderSide, GlyphArea, ImageArea, InlineArea, RadiusLength, Rect, SheetArea, TateChuYokoArea } from './types';
import { msg } from './messages';
import { KumioriLimitError } from './errors';

export type { Matrix } from './matrix';

/** 疑似斜体の傾き (tan 12°) */
export const ITALIC_SLANT = 0.2126;
/**
 * 疑似太字で輪郭をなぞる太さ (字の大きさに対する比)。太字の書体の無い字を太らせる量は、仕様に決まりが無い
 * (CSS Fonts 4 §5.2 の font-synthesis は「太らせた字形を作ってよい」とするだけ)。広く使われている組版ソフトの出力
 * (アンテナハウスの組版結果: 塗り + 線で、線の太さは字の大きさの 0.02 倍) にそろえる。0.03 では、見出しが太く見えすぎた
 */
export const FAKE_BOLD = 0.02;

export interface Line {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 図形の輪郭 (Sheet 座標)。C は 3 次ベジェ (matrix.ts の Seg と同じ形) */
export type PathSeg = Seg;

/** 角を楕円 (半径 rx・ry) で丸めた矩形 */
export function roundRectPath(x: number, y: number, w: number, h: number, rx: number, ry: number): PathSeg[] {
  rx = Math.max(0, Math.min(rx, w / 2));
  ry = Math.max(0, Math.min(ry, h / 2));
  const k = 0.5523; // 1/4 円をベジェで近似する係数
  const cx = rx * k;
  const cy = ry * k;
  return [
    { op: 'M', x: x + rx, y },
    { op: 'L', x: x + w - rx, y },
    { op: 'C', x1: x + w - rx + cx, y1: y, x2: x + w, y2: y + ry - cy, x: x + w, y: y + ry },
    { op: 'L', x: x + w, y: y + h - ry },
    { op: 'C', x1: x + w, y1: y + h - ry + cy, x2: x + w - rx + cx, y2: y + h, x: x + w - rx, y: y + h },
    { op: 'L', x: x + rx, y: y + h },
    { op: 'C', x1: x + rx - cx, y1: y + h, x2: x, y2: y + h - ry + cy, x, y: y + h - ry },
    { op: 'L', x, y: y + ry },
    { op: 'C', x1: x, y1: y + ry - cy, x2: x + rx - cx, y2: y, x: x + rx, y },
    { op: 'Z' },
  ];
}

/** 角ごとの半径の角丸の輪郭 (radii: 左上・右上・右下・左下の [水平, 垂直])。半径の和が辺より長ければ、すべてを同じ比で縮める (CSS) */
export function roundRectPathCorners(x: number, y: number, w: number, h: number, radii: Array<[number, number]>): PathSeg[] {
  const r = radii.map(([a, b]) => [Math.max(a, 0), Math.max(b, 0)] as [number, number]);
  // 隣り合う半径の和が辺の長さを超えれば、すべての半径を同じ比で縮める (CSS Backgrounds 3 §4.5)。和が 0 の辺は制限しない
  const fit = (len: number, sum: number) => (sum > 0 ? len / sum : Infinity);
  const f = Math.min(1, fit(w, r[0][0] + r[1][0]), fit(w, r[3][0] + r[2][0]), fit(h, r[0][1] + r[3][1]), fit(h, r[1][1] + r[2][1]));
  const [tl, tr, br, bl] = r.map(([a, b]) => [a * f, b * f]);
  const k = 0.5523;
  return [
    { op: 'M', x: x + tl[0], y },
    { op: 'L', x: x + w - tr[0], y },
    { op: 'C', x1: x + w - tr[0] + tr[0] * k, y1: y, x2: x + w, y2: y + tr[1] - tr[1] * k, x: x + w, y: y + tr[1] },
    { op: 'L', x: x + w, y: y + h - br[1] },
    { op: 'C', x1: x + w, y1: y + h - br[1] + br[1] * k, x2: x + w - br[0] + br[0] * k, y2: y + h, x: x + w - br[0], y: y + h },
    { op: 'L', x: x + bl[0], y: y + h },
    { op: 'C', x1: x + bl[0] - bl[0] * k, y1: y + h, x2: x, y2: y + h - bl[1] + bl[1] * k, x, y: y + h - bl[1] },
    { op: 'L', x, y: y + tl[1] },
    { op: 'C', x1: x, y1: y + tl[1] - tl[1] * k, x2: x + tl[0] - tl[0] * k, y2: y, x: x + tl[0], y },
    { op: 'Z' },
  ];
}

/** 画像を描く向き (領域の向き) と、描画先の画素の向きの違い。違わなければ undefined */
function turnOf(p: Painter, a: ImageArea): ImageOrientation | undefined {
  const want = a.imageOrientation ?? NO_ORIENTATION;
  const have = p.imageSourceOrientation?.(a) ?? NO_ORIENTATION;
  if (sameOrientation(want, have)) return undefined;
  return composeOrientation(invertOrientation(have), want);
}
const needsTurn = (p: Painter, a: ImageArea) => !!turnOf(p, a);

/**
 * 画像を、領域の向き (ImageArea.imageOrientation。CSS Images 3 §5.1 の image-orientation と EXIF の向き) で描く。描画先の画素の向き
 * (Painter.imageSourceOrientation) との違いだけを回す: 元の画素の向きの箱 (縦横を入れ替える向きなら幅と高さを入れ替えた箱) に描き、
 * 座標変換で領域の箱に移す
 */
export function drawImageOriented(p: Painter, a: ImageArea, x: number, y: number): void {
  const t = turnOf(p, a);
  if (!t) return p.drawImage(a, x, y);
  const swap = orientationSwapsAxes(t);
  const sw = swap ? a.height : a.width;
  const sh = swap ? a.width : a.height;
  const m = orientationMatrix(t, sw, sh);
  // 元の画素の向きで描く画像には、領域の向きを付けない (描画先が、もう一度回さないように)
  const raw: ImageArea = { ...a, width: sw, height: sh, x: 0, y: 0 };
  delete raw.imageOrientation;
  p.transform([m[0], m[1], m[2], m[3], m[4] + x, m[5] + y], () => p.drawImage(raw, 0, 0));
}

export interface Painter {
  fillRect(x: number, y: number, w: number, h: number, color: string): void;
  /** x, y: GlyphArea 左上の Sheet 座標 */
  drawGlyph(g: GlyphArea, x: number, y: number): void;
  /** 画像 (画像データがある場合のみ。無い場合は paint が灰色のプレースホルダを描く) */
  /**
   * 画像の一部 (src は、画像の幅・高さに対する割合の矩形) を、範囲 dst に伸縮して描く。src の外の画素を混ぜない (罫線の画像の切り分けた部分。
   * 拡大すると、補間で隣の部分の色がにじむため。CSS Backgrounds 3 §6.7)。描けなければ (画素の画像でない・この描画先に無い) false
   */
  drawImagePart?(a: ImageArea, src: Rect, dst: Rect): boolean;
  drawImage(a: ImageArea, x: number, y: number): void;
  /**
   * 描画先が画像を描くときの、画素の向き (画像の元の画素から見た向き)。ブラウザーの Canvas の画像 (EXIF の向きを当ててデコードしたもの) と、
   * 見る側が EXIF の向きを当てる SVG は、EXIF の向き。実装しなければ、元の画素のまま描く (PDF・PNG)。
   * paint は、画像の領域の向き (ImageArea.imageOrientation) との違いだけを、座標変換で回して描く (drawImageOriented)
   */
  imageSourceOrientation?(a: ImageArea): ImageOrientation | undefined;
  /**
   * 画像 a を (x, y) から a.width・a.height の間隔で縦横に繰り返して region を埋める (背景画像の repeat)。
   * 描画先がタイルを 1 つの模様 (PDF のタイリングパターンなど) にできるときに実装する。扱えなければ false を返し、呼び手が 1 枚ずつ描く
   */
  drawImageTiled?(a: ImageArea, x: number, y: number, region: Rect): boolean;
  /**
   * 縦中横 (縦書きの行の 1 字分の枠に、横に並べた字) a の字を、まとめて描く。x, y: 枠の中身の左上の Sheet 座標 (字の座標の原点)。
   * 描画先が、枠をひとまとまりの字として書けるとき (PDF: 縦書きの行の中の 1 つの単位にして、字の並びを書き添える) に実装する。
   * 扱えなければ false を返し、呼び手が 1 字ずつ drawGlyph で描く
   */
  drawTateChuYoko?(a: TateChuYokoArea, x: number, y: number): boolean;
  /**
   * 透視の入る変換の箱 (Area.projective。CSS Transforms 2 §6) を、画素にしてから射影して、画像として描く。x・y は箱の左上の Sheet 座標
   * (射影の原点)。h は射影の行列。描けたら true。実装しない描画先と、描けないとき (上限を超えた・座標変換の中など) は false で、
   * paint は、箱の 3 つの角を合わせた 2D の変換で近似して描く
   */
  projected?(a: Area, x: number, y: number, h: readonly number[]): boolean;
  /**
   * 画像にして描いた透視の入る変換の箱 (projected) の中の、リンク・注釈の領域 a。quad は、その箱を射影した先の 4 つの角 (Sheet 座標。左上・右上・
   * 左下・右下の順)。PDF は、四角の外接矩形を Rect、4 つの角を QuadPoints にした注釈を作る (ISO 32000-1 §12.5.6.5)
   */
  markQuad?(a: Area, quad: ReadonlyArray<readonly [number, number]>): void;
  /** 座標変換 m = [a,b,c,d,e,f] (局所 → Sheet 座標, x' = a·x + c·y + e, y' = b·x + d·y + f) の中で draw を実行する */
  transform(m: Matrix, draw: () => void): void;
  /**
   * draw で描くものをまとめて 1 枚の絵にしてから、不透明度 opacity で重ねる (CSS の opacity。Color 4 §3.3: 中の重なりは濃くならない)。
   * 実装しない描画先では、paint は draw をそのまま (不透明のまま) 描く
   */
  group?(opacity: number, draw: () => void): void;
  strokeLine(l: Line, width: number, color?: string): void;
  clipRect(r: Rect): void;
  restore(): void;
  /**
   * 閉じた図形を塗る (角丸・影・罫線の角の台形)。evenOdd: 偶奇規則で塗る (重なった部分は抜ける)。opacity: 塗りの不透明度 (影)。
   * fillPath・clipPath・strokePath は Canvas・PDF のどちらも実装する (必須)
   */
  fillPath(path: PathSeg[], color: string, evenOdd?: boolean, opacity?: number): void;
  /** 図形で切り抜く (restore で戻す)。evenOdd: 偶奇規則 */
  clipPath(path: PathSeg[], evenOdd?: boolean): void;
  /**
   * 字の形で切り抜く (restore で戻す。CSS の background-clip: text。CSS Backgrounds 4 §2.1)。字の並びが空なら、何も見えない切り抜き。
   * PDF は、字を描画モード 7 (切り抜きに足す。ISO 32000-1 §9.3.6) で書き、ほかの描画先は字の輪郭 (glyphOutline.ts) で切り抜く。
   * 実装しない描画先では、字の形で切り抜く背景を描かない
   */
  clipGlyphs?(glyphs: readonly ClipGlyph[]): void;
  /**
   * 字の領域 g (左上 x・y) の字形の輪郭 (Sheet の座標の図形。glyphOutline.ts)。字の影 (CSS の text-shadow) を描くのに使う。
   * 実装しない描画先では、字の影を描かない
   */
  glyphOutline?(g: GlyphArea, x: number, y: number): PathSeg[];
  /**
   * 図形を、標準偏差 std (いまの座標の長さ) のガウスぼかしで塗る (字の影のぼかし。CSS Text Decoration 3 §4・CSS Backgrounds 3 §6.1 の σ = ぼかしの幅 / 2)。
   * 描けたら true。実装しない描画先 (PDF) では、paint が、ずらした形の重ねで近似する
   */
  fillPathBlurred?(path: PathSeg[], color: string, opacity: number, std: number): boolean;
  /**
   * 同じ図形を、ずらし (dx, dy。いまの座標の長さ) と不透明度を変えて、何度も塗る (fillPathBlurred の無い描画先の、字の影のぼかしの近似)。
   * 描画先が図形を 1 度だけ書いて使い回せるとき (PDF: Form XObject。ISO 32000-1 §8.10) に実装する。描けたら true。
   * 実装しなければ、paint が置くたびに fillPath で塗る
   */
  fillPathRepeated?(path: PathSeg[], color: string, places: ReadonlyArray<readonly [dx: number, dy: number, opacity: number]>): boolean;
  /** 図形を線で描く (角丸の罫線・波線・細い線)。dash は [線の長さ, 間隔] */
  strokePath(path: PathSeg[], width: number, color: string, dash?: [number, number]): void;
  /** リンク・注釈・フォームの欄 (a.link / a.annotation / a.formField を持つ領域)。PDF は注釈・欄を作り、Canvas は目印・欄の見本を描く */
  mark?(a: Area, x: number, y: number): void;
  /**
   * タグ付き PDF の印: この後に描くものが、飾り ('decor'。背景・罫線・影・輪郭線・トンボ) か、中身 (字・画像) か。中身は、それを含む
   * 最も近い Area の入力の節の番号 (ref。sourceRef) と、繰り返した表の見出し・脚の中か (pagination)。描画先は、印の変わる所で、
   * 内容を印の付いた内容 (ISO 32000-1 §14.6) に分ける。実装しない描画先 (Canvas・SVG) には呼ばない
   */
  tag?(t: PaintTag): void;
  /**
   * タグ付き PDF: 構造の節の、読む順の置き場所の目印 (行の中の、絶対配置の箱を書いた所の、幅も高さも中身も無い箱)。描画先は、
   * ここで中身の印の付いた内容を分け、t の構造の節を、親の中身の項目の間のこの所に置く。実装しない描画先には呼ばない
   */
  place?(t: PaintTag): void;
  /**
   * 行の領域 (LineArea) を描き始める (open が true) ・描き終える (false)。行は入れ子になる (ルビの字・行の中のブロックの箱の行)。
   * PDF は、同じ行の中で、行内の箱の境をまたいで広げた字の並びに、元の字の並びを書き添える。実装しない描画先には呼ばない
   */
  line?(open: boolean): void;
}

/** 背景を切り抜く字 (Painter.clipGlyphs): 字の領域と、その左上の座標 (x, y)。m は、その座標から描く座標への、箱の中の変換 (transform など。無ければ恒等) */
export interface ClipGlyph {
  g: GlyphArea;
  x: number;
  y: number;
  m?: Matrix;
}

/** 字を集めている間か (collectClipGlyphs。見えない色の字も集め、字の形で切り抜く背景の入れ子を集め直さない) */
let collecting = false;

/**
 * 背景を字の形で切り抜く箱の字を集める (CSS Backgrounds 4 §2.1: 箱とその流れの中・回り込みの子孫の字)。roots を、描くのと同じ座標の計算で
 * たどり、字の領域と位置を返す (変換の中の字は、その変換を m に持つ)
 */
function collectClipGlyphs(roots: readonly Area[], ox: number, oy: number): ClipGlyph[] {
  const out: ClipGlyph[] = [];
  let cur: Matrix = IDENTITY;
  const noop = () => undefined;
  const c: Painter = {
    fillRect: noop,
    drawGlyph: (g, x, y) => {
      out.push(isIdentity(cur) ? { g, x, y } : { g, x, y, m: cur });
    },
    drawImage: noop,
    transform: (m, draw) => {
      const prev = cur;
      cur = mul(cur, m);
      try {
        draw();
      } finally {
        cur = prev;
      }
    },
    strokeLine: noop,
    clipRect: noop,
    restore: noop,
    fillPath: noop,
    clipPath: noop,
    strokePath: noop,
  };
  const prev = collecting;
  collecting = true;
  try {
    for (const r of roots) paintArea(r, ox, oy, c);
  } finally {
    collecting = prev;
  }
  return out;
}

/** 箱の背景のどれか (色・画像の層) を、字の形で切り抜くか */
const clipsToText = (a: Area) => a.backgroundClip === 'text' || (!!a.backgroundImage && [a.backgroundImage, ...(a.backgroundImage.under ?? [])].some((l) => l.clip === 'text'));

/** タグ付き PDF の印 (Painter.tag) */
export type PaintTag = 'decor' | TagCtx;
/** 中身の印: 入力の節の番号 (無ければ文書)、繰り返した表の見出し・脚の中か */
export interface TagCtx {
  readonly ref?: number;
  readonly pagination?: boolean;
  /** 飾り (Area.artifact の付いた Area とその子孫) */
  readonly artifact?: boolean;
}

/** 領域 a の中身の印 (a の sourceRef。無ければ親の印を受け継ぐ。繰り返した表の見出し・脚の行の中は pagination) */
function tagCtxOf(a: Area, up: TagCtx | undefined): TagCtx {
  // 飾りの Area (見開きの右のページの、またがる物の写し) の中は、すべて飾り
  if (up?.artifact) return up;
  if (a.artifact) return { artifact: true };
  const pagination = !!up?.pagination || (a.type === 'table-row' && a.isRepeatedHeader);
  const ref = a.sourceRef ?? up?.ref;
  if (up && ref === up.ref && pagination === !!up.pagination) return up;
  return pagination ? { ref, pagination } : { ref };
}

/**
 * 紙の端にぴったり接する辺を、端の外へ少し伸ばす量 (pt)。低い解像度で描いたとき (比較の画像・画面の表示)、紙の幅が画素の整数倍でないと
 * 端の画素は部分的にしか覆われず、紙の端まで塗った箱や画像の端が薄い線に見える。紙の外にはみ出した分は描かれないので、見た目は変わらない。
 * トンボを付けるとき (塗り足しの外にトンボの領域がある) は伸ばさない
 */
const EDGE_SNAP = 2;
let edgeSnap: Rect | undefined;
/** 描いている用紙のページボックス (仕上がりの領域。Sheet の座標)。ページに固定する背景 (background-attachment: fixed) の基準 */
let fixedBox: Rect | undefined;
/** 矩形の、紙の端に接する辺を EDGE_SNAP だけ外へ伸ばす (edgeSnap が無ければそのまま) */
function snapToEdge(r: Rect): Rect {
  const s = edgeSnap;
  if (!s) return r;
  const eps = 0.02;
  let x0 = r.x;
  let y0 = r.y;
  let x1 = r.x + r.width;
  let y1 = r.y + r.height;
  if (Math.abs(x0 - s.x) < eps) x0 -= EDGE_SNAP;
  if (Math.abs(y0 - s.y) < eps) y0 -= EDGE_SNAP;
  if (Math.abs(x1 - (s.x + s.width)) < eps) x1 += EDGE_SNAP;
  if (Math.abs(y1 - (s.y + s.height)) < eps) y1 += EDGE_SNAP;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function paintSheet(sheet: SheetArea, p: Painter, opts: { guides?: boolean } = {}) {
  // 紙の端まで塗る箱・画像の辺を、端の外へ少し伸ばす (塗り足し (bleedBox) が用紙そのものの (トンボの無い) ときだけ)
  const bb = sheet.bleedBox;
  fixedBox = sheet.trimBox;
  edgeSnap = !sheet.trimMarks && Math.abs(bb.x) < 0.02 && Math.abs(bb.y) < 0.02 && Math.abs(bb.width - sheet.width) < 0.02 && Math.abs(bb.height - sheet.height) < 0.02 ? bb : undefined;
  // 用紙の背景・トンボは飾り
  p.tag?.('decor');
  // 1) 塗り足しを含む領域に用紙全体の背景
  if (sheet.backgroundColor) {
    const b = snapToEdge(sheet.backgroundBox ?? sheet.bleedBox);
    p.fillRect(b.x, b.y, b.width, b.height, sheet.backgroundColor);
  }
  // 1') 用紙全体の背景画像 (塗り足しを含む範囲。本文の下)
  if (sheet.backgroundImage) {
    const b = sheet.backgroundBox ?? sheet.bleedBox;
    // 位置の基準の領域 (backgroundOriginBox) があれば、描く範囲 b の中のその領域を、仮の箱の内容の箱にして、位置・繰り返しの並べ始めを
    // そこで決める (background-origin: content-box)。描く範囲は b の全体 (仮の箱の padding の箱 = b。罫線は無い)
    const o = sheet.backgroundBox ? undefined : sheet.backgroundOriginBox;
    const padding = o ? { left: o.x - b.x, top: o.y - b.y, right: b.x + b.width - (o.x + o.width), bottom: b.y + b.height - (o.y + o.height) } : sheet.padding;
    const image = o ? { ...sheet.backgroundImage, origin: 'content-box' as const } : sheet.backgroundImage;
    paintBackgroundImage({ ...sheet, width: b.width, height: b.height, border: {}, padding, backgroundImage: image } as unknown as Area, b.x, b.y, p);
  }
  // 1'') ページ領域に重ねる背景 (@page の背景の上の、根元の要素の背景。CSS Paged Media 3 §3.1)
  const rb = sheet.rootBackground;
  if (rb?.backgroundColor) p.fillRect(rb.box.x, rb.box.y, rb.box.width, rb.box.height, rb.backgroundColor);
  if (rb?.backgroundImage) paintBackgroundImage({ ...sheet, width: rb.box.width, height: rb.box.height, border: {}, padding: { top: 0, right: 0, bottom: 0, left: 0 }, backgroundImage: rb.backgroundImage } as unknown as Area, rb.box.x, rb.box.y, p);
  // 2) 内容は塗り足し領域までで裁ち落とす (トンボ領域には描かない)
  // 仕上がりの外を表示する指定 (axf:crop-area-visibility="visible") では、切らない
  if (!sheet.cropAreaVisible) p.clipRect(snapToEdge(sheet.bleedBox));
  paintArea(sheet.page, 0, 0, p);
  p.restore();
  edgeSnap = undefined;
  fixedBox = undefined;
  p.tag?.('decor');
  // 3) トンボ
  if (sheet.trimMarks) for (const l of trimMarkLines(sheet)) p.strokeLine(l, sheet.trimMarkLineWidth ?? TRIM_MARK_WIDTH, ...(sheet.trimMarkColor ? [sheet.trimMarkColor] : []));
  if (opts.guides) {
    const t = sheet.trimBox;
    const b = sheet.bleedBox;
    for (const r of [t, b]) {
      const c = r === t ? '#e0006a' : '#00a0e9';
      for (const l of rectLines(r)) p.strokeLine(l, 0.3, c);
    }
  }
}

export const TRIM_MARK_WIDTH = 0.3; // pt ≒ 0.1mm

/** 角の半径 (長さ・百分率・百分率と長さの和) を、基準の大きさ base (pt) で長さにする (負にはしない。CSS Backgrounds 3 §4.1) */
export function radiusLen(v: RadiusLength, base: number): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return (parseFloat(v) * base) / 100;
  return Math.max((v.pct * base) / 100 + v.len, 0);
}

/**
 * 角丸の箱の形を作る関数 (rad が無ければ角の無い矩形)。boxW × boxH は百分率の基準 (border の箱の大きさ)。
 * inset は内側の形 (padding の箱など) にするときに角の半径から引く量 (CSS Backgrounds 3 §4.2: 内側の半径 = 外側の半径 − 罫線の太さ)
 */
export function radiusShape(rad: BorderRadius | undefined, boxW: number, boxH: number) {
  const corners = rad?.corners?.map(([h, v]) => [radiusLen(h, boxW), radiusLen(v, boxH)] as [number, number]);
  return (sx: number, sy: number, sw: number, sh: number, inset = 0) =>
    corners
      ? roundRectPathCorners(sx, sy, sw, sh, corners.map(([h, v]) => [Math.max(h - inset, 0), Math.max(v - inset, 0)]))
      : roundRectPath(sx, sy, sw, sh, Math.max((rad?.rx ?? 0) - inset, 0), Math.max((rad?.ry ?? 0) - inset, 0));
}

function rectLines(r: Rect): Line[] {
  return [
    { x1: r.x, y1: r.y, x2: r.x + r.width, y2: r.y },
    { x1: r.x + r.width, y1: r.y, x2: r.x + r.width, y2: r.y + r.height },
    { x1: r.x + r.width, y1: r.y + r.height, x2: r.x, y2: r.y + r.height },
    { x1: r.x, y1: r.y + r.height, x2: r.x, y2: r.y },
  ];
}

/** 画像データが無いとき: 薄い灰色の枠に対角線 */
/** 描けない画像の仮の枠 (灰色の矩形と、縁・対角の線) */
export function paintPlaceholder(a: ImageArea, x: number, y: number, p: Painter) {
  p.fillRect(x, y, a.width, a.height, '#f0f0f0');
  const c = '#b0b0b0';
  const corners = [
    { x1: x, y1: y, x2: x + a.width, y2: y },
    { x1: x + a.width, y1: y, x2: x + a.width, y2: y + a.height },
    { x1: x + a.width, y1: y + a.height, x2: x, y2: y + a.height },
    { x1: x, y1: y + a.height, x2: x, y2: y },
    { x1: x, y1: y, x2: x + a.width, y2: y + a.height },
    { x1: x + a.width, y1: y, x2: x, y2: y + a.height },
  ];
  for (const l of corners) p.strokeLine(l, 0.4, c);
}

/**
 * 回転した箱 (反時計回り θ) の、局所座標 → Sheet 座標の変換。
 * (x, y) は回転後の外接矩形の左上、w × h は回転前の局所サイズ。
 *   90°  : 局所の右 → 上、下 → 右        x' = x + v,     y' = y + w − u
 *   270° : 局所の右 → 下、下 → 左        x' = x + h − v, y' = y + u
 *   180° : 両方反転                      x' = x + w − u, y' = y + h − v
 */
export function rotationMatrix(rot: 90 | 180 | 270, x: number, y: number, w: number, h: number): Matrix {
  if (rot === 90) return [0, -1, 1, 0, x, y + w];
  if (rot === 270) return [0, 1, -1, 0, x + h, y];
  return [-1, 0, 0, -1, x + w, y + h];
}

/**
 * 描く段 (CSS 2.1 §9.9.1 の、重ね合わせの文脈の中で描く層の順)。回り込み (float) を子に持つ箱では、
 * 流れの中のブロックの背景・罫線 ('bg') → 回り込み ('all') → 流れの中の行内の中身 ('fg') の順に描く
 * (§9.5: 回り込みは、位置指定の無い流れの中のブロックより手前、行内の中身より奥に描く)。
 * 'all' は箱をまるごと描く
 */
export type PaintPhase = 'all' | 'bg' | 'fg';

/**
 * 描いている途中の箱 (子を持つ領域)。Area Tree の入れ子は、呼び出しの入れ子 (再帰) ではなく、この物の並び (明示のスタック) でたどる。
 * 再帰でたどると、入れ子の 1 段ごとに、局所変数の多い paintArea と paintChildren の 2 つの枠を積み、Node の既定の
 * スタック (984KB) では、領域の入れ子が約 1000 段 (flex・grid の入れ子は要素の 1 段で領域が 4 段になるので、要素の約 250 段) で
 * スタックを使い切った。描く順 (Painter の呼び出しの並び) は、再帰でたどっていたときと同じ
 */
interface OpenBox {
  a: Area;
  /** 箱の border-box の左上 (Sheet 座標) */
  x: number;
  y: number;
  /** 箱の影・背景・罫線を描くか (中身の段 'fg' では描かない) */
  box: boolean;
  /** 子の原点 (content-box の左上) */
  cx: number;
  cy: number;
  /** 子を描く順に並べたもの。phases は子ごとの描く段 (無ければ、どの子も 'all') */
  kids: Area[];
  phases: PaintPhase[] | undefined;
  /** 次に描く子の位置 */
  i: number;
  /** 輪郭線 (outline) を描くか (背景の段 'bg' では描かない: 中身より後に描く) */
  over?: boolean;
  /** 字の形の所で切る線の切り抜き (text-decoration-skip-ink) を掛けたか (描き終えたら戻す) */
  inkClip?: true;
  /** 中身の印 (タグ付き PDF。Painter.tag の無い描画先では undefined) */
  tc?: TagCtx;
}

/**
 * 回転した箱 (orientation) の入れ子の上限。回転した箱だけは、Painter.transform(m, draw) が「draw の中で描く」形なので、
 * 再帰でたどる (1 つの回転で、paintArea・openArea・transform・draw の 4 枠と、Painter の中の枠)。組版が回転した領域を作るのは
 * 回転した箱 1 つにつき 1 つで、XSL-FO の入れ子は 250 段 (xslfoImport.ts の MAX_FO_NEST)、HTML の入れ子は MAX_TREE_DEPTH
 * までなので、読み込んだ文書はここに届かない。外から渡された Area Tree (parseAreaTree で読んだ木) がこれより深く回転を重ねていたら、
 * スタックを使い切る前に誤りで止める (Node の既定のスタック (984KB) で、PDF の描画は 900 段まで通り、1000 段で切れると測った。その 1/3)
 */
export const MAX_NESTED_ORIENTATIONS = NESTING_DEPTHS.transform;
let orientationDepth = 0;

/** 子を、描く順に並べる。回り込みの子があれば、上の段の順に分けて描く */
function childOrder(kids: Area[], phase: PaintPhase): { kids: Area[]; phases: PaintPhase[] | undefined } {
  if (phase === 'all' && !kids.some((c) => c.float)) return { kids, phases: undefined };
  const order: Area[] = [];
  const phases: PaintPhase[] = [];
  if (phase !== 'fg') {
    for (const c of kids)
      if (!c.float) {
        order.push(c);
        phases.push('bg');
      }
    for (const c of kids)
      if (c.float) {
        order.push(c);
        phases.push('all');
      }
  }
  if (phase !== 'bg')
    for (const c of kids)
      if (!c.float) {
        order.push(c);
        phases.push('fg');
      }
  return { kids: order, phases };
}

/** 領域 a (とその子孫) を描く。(ox, oy) は a の親の content-box の左上 (Sheet 座標) */
export function paintArea(a: Area, ox: number, oy: number, p: Painter, phase: PaintPhase = 'all', up?: TagCtx) {
  const first = openArea(a, ox, oy, p, phase, up);
  if (!first) return;
  if (first.a.type === 'line') p.line?.(true);
  const stack: OpenBox[] = [first];
  while (stack.length) {
    const top = stack[stack.length - 1];
    if (top.i >= top.kids.length) {
      stack.pop();
      if (top.a.type === 'line') p.line?.(false);
      closeArea(top, p);
      if (top.inkClip) p.restore();
      if (top.over && top.a.outline) {
        p.tag?.('decor');
        paintOutline(top.a, top.x, top.y, p);
      }
      // 切り抜きの矩形 (clipRect) の終わり: 輪郭線も切り抜く (CSS 2.1 §11.1.2)
      if (top.a.clipRect) p.restore();
      continue;
    }
    const k = top.i++;
    const child = openArea(top.kids[k], top.cx, top.cy, p, top.phases ? top.phases[k] : 'all', top.tc, top.kids);
    if (child) {
      if (child.a.type === 'line') p.line?.(true);
      stack.push(child);
    }
  }
}

/**
 * 領域の、子より前に描くもの (影・背景・切り抜きの始まり) を描く。子を持つ領域なら、続き (子と、子より後に描く罫線) のための
 * OpenBox を返す。子の無い領域 (字・画像) と、この段では描かない領域は、ここで描き終えて undefined を返す
 */
function openArea(a: Area, ox: number, oy: number, p: Painter, phase: PaintPhase, up?: TagCtx, siblings?: readonly Area[]): OpenBox | undefined {
  // 字の形の所で切る下線・上線 (text-decoration-skip-ink): 行内の領域を開いたときに作った切り抜き (paintSkipInk) を掛けて描く
  const ink = a.type === 'block' && a.skipInk ? inkClips.get(a) : undefined;
  if (!ink) return openArea1(a, ox, oy, p, phase, up, siblings);
  p.clipPath(ink, true);
  const r = openArea1(a, ox, oy, p, phase, up, siblings);
  if (r) r.inkClip = true;
  else p.restore();
  return r;
}

/** 下線・上線の箱 → 字の形の所を抜いた切り抜き (行内の領域を開いたときに作る: skipInkClips) */
const inkClips = new WeakMap<Area, PathSeg[]>();
/** text-decoration-skip-ink: auto で切らない字 (和字。CSS Text Decoration 4 §2.10.4: CJK の表意文字などでは切らないのがよい) */
const NO_SKIP_INK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f\uff00-\uffef]/u;

/**
 * 行内の領域 a (中身の左上 cx・cy) の、字の形の所で切る下線・上線 (BlockArea.skipInk) ごとに、字の輪郭と線の帯の重なる所を抜いた切り抜きを作る
 * (inkSkip.ts)。帯は線の箱の太さの範囲で、抜く区間は、線の太さ (0.3pt 以上) の半分ずつ広げる
 */
/**
 * 字ごとの、下線を抜く区間 (字の原点からの長さ) の使い回し (skipInkClips)。描画先 (ページ) ごと (書体の名前の指す書体は、文書ごとに違いうるので)。
 * 鍵は、字形・大きさ・帯の位置。数が上限を超えたら空にする
 */
const inkSpanCaches = new WeakMap<Painter, Map<string, Array<[number, number]>>>();
const INK_SPAN_CACHE_MAX = 20_000;
function skipInkClips(a: Area, cx: number, cy: number, p: Painter): void {
  const kids = a.type === 'inline' ? a.children : [];
  const bars = kids.filter((c): c is Area & { type: 'block' } => c.type === 'block' && !!c.skipInk);
  if (!bars.length) return;
  const glyphs: Array<{ g: GlyphArea; x: number; y: number }> = [];
  const add = (c: Area, x: number, y: number) => {
    if (c.type === 'glyph') glyphs.push({ g: c, x: x + c.x, y: y + c.y });
    else if (c.type === 'ruby') for (const g of [...c.base, ...c.ruby]) add(g, x + c.x, y + c.y);
    else if (c.type === 'tate-chu-yoko') for (const g of c.glyphs) add(g, x + c.x, y + c.y);
  };
  for (const c of kids) add(c, cx, cy);
  if (!glyphs.length) return;
  const outlines = new Map<GlyphArea, PathSeg[]>();
  let inkSpanCache = inkSpanCaches.get(p);
  if (!inkSpanCache) inkSpanCaches.set(p, (inkSpanCache = new Map()));
  for (const b of bars) {
    const x = cx + b.x;
    const y = cy + b.y;
    const horizontal = b.width >= b.height;
    const thick = Math.max(horizontal ? b.height : b.width, 0.3);
    const lo = horizontal ? y : x;
    const hi = horizontal ? y + b.height : x + b.width;
    const spans: Array<[number, number]> = [];
    for (const { g, x: gx, y: gy } of glyphs) {
      if (b.skipInk === 'auto' && NO_SKIP_INK.test(g.text)) continue;
      // 帯にかからない字は、輪郭を作らない
      const c0 = horizontal ? gy : gx;
      const c1 = horizontal ? gy + g.height : gx + g.width;
      if (c1 < lo - g.fontSize || c0 > hi + g.fontSize) continue;
      // 同じ字形・大きさ・帯の位置 (字の原点から) の字は、抜く区間を使い回す (下線の行の字ごとに、輪郭を作り直さない)
      const ox = horizontal ? gx : gy;
      const oc = horizontal ? gy : gx;
      const key = `${g.fontFamily}\u0000${g.fontWeight}\u0000${g.fontSize}\u0000${g.text}\u0000${g.glyphIds?.join(',') ?? ''}\u0000${g.features?.join(',') ?? ''}\u0000${g.italic ? 1 : 0}\u0000${g.scaleX}\u0000${g.rotation ?? 0}\u0000${g.baselineX}\u0000${g.baselineY}\u0000${horizontal ? 1 : 0}\u0000${lo - oc}\u0000${hi - oc}`;
      let rel = inkSpanCache.get(key);
      if (!rel) {
        let ol = outlines.get(g);
        if (!ol) outlines.set(g, (ol = p.glyphOutline!(g, gx, gy)));
        rel = inkSpans(ol, horizontal, lo, hi).map(([s0, s1]) => [s0 - ox, s1 - ox] as [number, number]);
        if (inkSpanCache.size >= INK_SPAN_CACHE_MAX) inkSpanCache.clear();
        inkSpanCache.set(key, rel);
      }
      for (const [s0, s1] of rel) spans.push([s0 + ox, s1 + ox]);
    }
    const clip = inkClip(x, y, b.width, b.height, horizontal, spans, thick / 2);
    if (clip) inkClips.set(b, clip);
  }
}

/**
 * 画像にした透視の入る変換の箱 a (左上の Sheet 座標 X・Y、射影 h) の中の、リンク・注釈の領域を、射影した先の四角として描画先に渡す
 * (Painter.markQuad)。タグ付き PDF の印は、その領域の入力の節のもの
 */
function projectedMarks(a: Area, X: number, Y: number, h: readonly number[], p: Painter, up: TagCtx | undefined) {
  const at = (x: number, y: number): [number, number] | undefined => {
    const w = h[6] * x + h[7] * y + h[8];
    return w > 1e-9 ? [X + (h[0] * x + h[1] * y + h[2]) / w, Y + (h[3] * x + h[4] * y + h[5]) / w] : undefined;
  };
  const stack: Array<{ n: Area; x: number; y: number; d: number }> = [{ n: a, x: 0, y: 0, d: 0 }];
  while (stack.length) {
    const { n, x, y, d } = stack.pop()!;
    if (n.link || n.annotation) {
      const an = n.annotation;
      const bx = x + (n.link ? 0 : (an?.dx ?? 0));
      const by = y + (n.link ? 0 : (an?.dy ?? 0));
      const bw = n.link ? n.width : (an?.width ?? 100);
      const bh = n.link ? n.height : (an?.height ?? 60);
      const q = [at(bx, by), at(bx + bw, by), at(bx, by + bh), at(bx + bw, by + bh)];
      if (q.every(Boolean)) {
        if (p.tag) p.tag(tagCtxOf(n, up));
        p.markQuad!(n, q as Array<[number, number]>);
      }
    }
    if (d > 256 || n.type === 'glyph' || n.type === 'image' || n.type === 'ruby' || n.type === 'tate-chu-yoko' || n.type === 'page') continue;
    const cx = x + (n.border.left?.width ?? 0) + n.padding.left;
    const cy = y + (n.border.top?.width ?? 0) + n.padding.top;
    for (const k of (n as { children?: Area[] }).children ?? []) stack.push({ n: k, x: cx + k.x, y: cy + k.y, d: d + 1 });
  }
}

/** 3D の文脈の根 (paintScene) が描く箱 (中の箱を、根の木をたどる描画では描かない) */
const sceneSkip = new Set<Area>();

/** 射影 h が 2D の変換 (アフィン) なら、その行列 */
function affineOfH(h: readonly number[]): Matrix | undefined {
  const w = h[8];
  if (!(Math.abs(w) > 1e-12) || Math.abs(h[6]) > 1e-9 * Math.abs(w) || Math.abs(h[7]) > 1e-9 * Math.abs(w)) return undefined;
  return [h[0] / w, h[3] / w, h[1] / w, h[4] / w, h[2] / w, h[5] / w];
}

/**
 * 3D の文脈の根の箱 a (Area.sceneRoot。CSS Transforms 2 §6.2): 中の平らな面の箱 (Area.scene3d。根も) を、奥行き (z) の遠い順に、
 * 箱ごとに、その箱の射影で描く (画家の順。交わる面は切り分けない)。それぞれの箱の絵には、中のほかの面の箱を描かない。
 * 裏向きの backface-visibility: hidden の箱は描かない (CSS Transforms 2 §9)。同じ奥行きは文書の順
 */
function paintScene(a: Area, ox: number, oy: number, p: Painter, up: TagCtx | undefined) {
  const list: Array<{ n: Area; X: number; Y: number; up: TagCtx | undefined; k: number }> = [];
  const walk = (n: Area, X: number, Y: number, u: TagCtx | undefined, d: number) => {
    if (n.scene3d) list.push({ n, X, Y, up: u, k: list.length });
    if (d > 256 || n.type === 'glyph' || n.type === 'image' || n.type === 'ruby' || n.type === 'tate-chu-yoko' || n.type === 'page') return;
    if (n !== a && n.sceneRoot) return;
    const tu = p.tag ? tagCtxOf(n, u) : u;
    const cx = X + (n.border.left?.width ?? 0) + n.padding.left;
    const cy = Y + (n.border.top?.width ?? 0) + n.padding.top;
    for (const k of (n as { children?: Area[] }).children ?? []) walk(k, cx + k.x, cy + k.y, tu, d + 1);
  };
  walk(a, ox + a.x, oy + a.y, up, 0);
  // 交わりで切り分けた面の部分 (scene3d.parts) があれば、その描く順 (BSP。design/preserve-3d-split.md)、無ければ面の中央の奥行きの順
  const split = list.length > 0 && list.every((e) => e.n.scene3d!.parts);
  const items = split
    ? list.flatMap((e) => e.n.scene3d!.parts!.map((pt) => ({ ...e, k: pt.k, poly: pt.poly })))
    : list.sort((s, t) => s.n.scene3d!.z - t.n.scene3d!.z || s.k - t.k).map((e) => ({ ...e, poly: undefined as number[] | undefined }));
  if (split) items.sort((s, t) => s.k - t.k);
  for (const e of list) sceneSkip.add(e.n);
  try {
    for (const e of items) {
      const s = e.n.scene3d!;
      if (s.hidden) continue;
      // 切り分けた部分: 箱の中の多角形を、面の射影で写した先で切り抜いて描く
      let clipped = false;
      if (e.poly && e.poly.length >= 6) {
        const h = s.h;
        const path: PathSeg[] = [];
        let ok = true;
        for (let i = 0; i < e.poly.length; i += 2) {
          const u = e.poly[i];
          const v = e.poly[i + 1];
          const w = h[6] * u + h[7] * v + h[8];
          if (!(w > 1e-9)) ok = false;
          path.push({ op: i === 0 ? 'M' : 'L', x: e.X + (h[0] * u + h[1] * v + h[2]) / w, y: e.Y + (h[3] * u + h[4] * v + h[5]) / w });
        }
        if (!ok) continue;
        path.push({ op: 'Z' });
        p.clipPath(path);
        clipped = true;
      }
      const { scene3d: _s, sceneRoot: _r, projective: _p, transform: _t, ...rest } = e.n;
      const aff = affineOfH(s.h);
      const copy = { ...rest, x: e.X, y: e.Y, ...(aff ? (Math.abs(aff[0] - 1) + Math.abs(aff[1]) + Math.abs(aff[2]) + Math.abs(aff[3] - 1) + Math.abs(aff[4]) + Math.abs(aff[5]) > 1e-12 ? { transform: aff } : {}) : { projective: s.h }) } as Area;
      // 根の箱は、親のタグの文脈で描く (中の箱は、その箱の親の文脈)
      paintArea(copy, 0, 0, p, 'all', e.n === a ? up : e.up);
      if (clipped) p.restore();
    }
  } finally {
    for (const e of list) sceneSkip.delete(e.n);
  }
}

function openArea1(a: Area, ox: number, oy: number, p: Painter, phase: PaintPhase, up?: TagCtx, siblings?: readonly Area[]): OpenBox | undefined {
  // 3D の文脈の中の面の箱: 文脈の根が、奥行きの順に描く
  if (a.scene3d && sceneSkip.has(a)) return undefined;
  if (a.sceneRoot) {
    if (phase === 'bg') return undefined;
    paintScene(a, ox, oy, p, up);
    return undefined;
  }
  const tc = p.tag ? tagCtxOf(a, up) : undefined;
  if (a.projective) {
    // 透視の入る変換の箱: 重ね合わせの文脈を作る (Transforms 2 §6.1)。中身の段でまるごと描く
    if (phase === 'bg') return undefined;
    const h = a.projective;
    const { projective: _h, ...rest } = a;
    const X = ox + a.x;
    const Y = oy + a.y;
    if (tc) p.tag!(tc);
    if (p.projected?.(rest as Area, X, Y, h)) {
      if (p.markQuad) projectedMarks(rest as Area, X, Y, h, p, tc ?? up);
      return undefined;
    }
    // 近似: 箱の左上・右上・左下の角を射影の先に合わせる 2D の変換
    const at = (x: number, y: number) => {
      const w = h[6] * x + h[7] * y + h[8];
      return w > 1e-9 ? [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w] : undefined;
    };
    const p0 = at(0, 0);
    const p1 = at(a.width, 0);
    const p2 = at(0, a.height);
    if (!p0 || !p1 || !p2 || !(a.width > 0) || !(a.height > 0)) return undefined;
    const t: Matrix = [(p1[0] - p0[0]) / a.width, (p1[1] - p0[1]) / a.width, (p2[0] - p0[0]) / a.height, (p2[1] - p0[1]) / a.height, p0[0], p0[1]];
    return openArea1({ ...rest, transform: t } as Area, ox, oy, p, phase, up, siblings);
  }
  if (a.transform || a.opacity !== undefined) {
    // 変換・不透明度の付いた箱 (CSS の transform・opacity) は、重ね合わせの文脈を作る (Transforms 1 §3・Color 4 §3.3):
    // 背景の段と中身の段に分けず、中身の段でまるごと描く (位置指定の箱と同じく、回り込みと行内の中身より後)
    if (phase === 'bg') return undefined;
    const { transform: t, opacity, ...rest } = a;
    const plain = rest as Area;
    // 逆行列の無い変換 (scale(0) など) の箱と中身は描かない (Transforms 1 §10)。不透明度 0 の箱も見えない
    if ((t && Math.abs(t[0] * t[3] - t[1] * t[2]) < 1e-12) || (opacity !== undefined && opacity <= 0)) return undefined;
    // 不透明度のグループ (Form XObject) は、まるごと、この箱の中身の印で包む (描画先が、グループの中を印で分けないとき)
    if (tc) p.tag!(tc);
    const body = () => (opacity !== undefined && opacity < 1 && p.group ? p.group(opacity, () => paintArea(plain, ox, oy, p, 'all', up)) : paintArea(plain, ox, oy, p, 'all', up));
    if (orientationDepth >= nestLimit(MAX_NESTED_ORIENTATIONS)) throw new KumioriLimitError('limit/transform-nesting', msg(`変換・回転した領域 (transform・opacity・orientation) の入れ子が深すぎます (${nestLimit(MAX_NESTED_ORIENTATIONS)} 段まで)`, `transformed or rotated areas (transform, opacity, orientation) are nested too deeply (up to ${nestLimit(MAX_NESTED_ORIENTATIONS)} levels)`));
    orientationDepth++;
    try {
      if (t) {
        // 行列の原点は箱の左上 (X, Y): Sheet の座標では T(X, Y)·t·T(−X, −Y)
        const X = ox + a.x;
        const Y = oy + a.y;
        p.transform([t[0], t[1], t[2], t[3], t[4] + X - t[0] * X - t[2] * Y, t[5] + Y - t[1] * X - t[3] * Y], body);
      } else body();
    } finally {
      orientationDepth--;
    }
    return undefined;
  }
  if (a.orientation) {
    // 局所座標系 (原点 = 箱の左上) へ移って、回転なしの箱として描く
    const m = rotationMatrix(a.orientation as 90 | 180 | 270, ox + a.x, oy + a.y, a.width, a.height);
    if (orientationDepth >= nestLimit(MAX_NESTED_ORIENTATIONS)) throw new KumioriLimitError('limit/transform-nesting', msg(`回転した領域 (orientation) の入れ子が深すぎます (${nestLimit(MAX_NESTED_ORIENTATIONS)} 段まで)`, `rotated areas (orientation) are nested too deeply (up to ${nestLimit(MAX_NESTED_ORIENTATIONS)} levels)`));
    orientationDepth++;
    try {
      p.transform(m, () => paintArea({ ...a, x: 0, y: 0, orientation: undefined } as Area, 0, 0, p, phase, up));
    } finally {
      orientationDepth--;
    }
    return undefined;
  }
  const x = ox + a.x;
  const y = oy + a.y;
  // 行と行内の中身 (字・画像・ルビ・縦中横) は、背景の段では描かず、中身の段でまるごと描く
  const inlineLevel = a.type === 'glyph' || a.type === 'image' || a.type === 'line' || a.type === 'inline' || a.type === 'ruby' || a.type === 'tate-chu-yoko';
  if (inlineLevel && phase === 'bg') return undefined;
  if (inlineLevel) phase = 'all';
  // 中身の段では、箱の影・背景・罫線は描かない (背景の段で描いた)
  const box = phase !== 'fg';
  if (a.type === 'glyph') {
    // 見えない字 (CSS の visibility: hidden。色が transparent) は描かない。背景を切り抜く字を集めるときは、見えない色の字も集める
    // (background-clip: text の箱の字は、ふつう color: transparent)
    if (a.color !== 'transparent' || collecting) {
      if (tc) p.tag!(tc);
      p.drawGlyph(a, x, y);
    }
    return undefined;
  }
  if (a.type === 'image' && a.hidden) return undefined;
  // 切り抜きの矩形 (CSS の clip。CSS 2.1 §11.1.2): 箱の影・背景・罫線・輪郭線と中身を、border-box の左上からの矩形で切り抜く。
  // 幅か高さが 0 の矩形 (clip: rect(0 0 0 0) など) では、何も描かない (§11.1.2: left と right が同じ値なら、1 画素も見えないようにする)
  if (a.clipRect && !(a.clipRect.width > 0 && a.clipRect.height > 0)) return undefined;
  if (a.clipRect) p.clipRect({ x: x + a.clipRect.x, y: y + a.clipRect.y, width: a.clipRect.width, height: a.clipRect.height });
  if (a.type === 'image') {
    if (tc) p.tag!(tc);
    // 角丸 (border-radius): 画像 (置換要素の中身) も角丸で切り抜く (CSS Backgrounds 3 §4.3)
    const round = a.borderRadius && !a.missing;
    if (round) p.clipPath(radiusShape(a.borderRadius, a.width, a.height)(x, y, a.width, a.height));
    if (a.missing) paintPlaceholder(a, x, y, p);
    else if (a.fit && a.naturalWidth && a.naturalHeight) {
      // object-fit (CSS Images 3 §4.5): 縦横比を保って、枠を覆う (cover) / 枠に収める (contain) 大きさ、画像本来の大きさ (none)、
      // none と contain の小さいほう (scale-down) で置き、枠で切り抜く。位置は object-position (§4.6。無ければ中央)
      const contain = Math.min(a.width / a.naturalWidth, a.height / a.naturalHeight);
      const s = a.fit === 'cover' ? Math.max(a.width / a.naturalWidth, a.height / a.naturalHeight) : a.fit === 'none' ? 1 : a.fit === 'scale-down' ? Math.min(1, contain) : contain;
      const w = a.naturalWidth * s;
      const h = a.naturalHeight * s;
      // 位置: 百分率は (枠 − 画像) に対する割合、長さは左・上の端 (FromEnd なら右・下の端) からの距離
      const fp = a.fitPosition;
      const at = (v: number | string, room: number, fromEnd?: boolean) => (typeof v === 'number' ? (fromEnd ? room - v : v) : (room * parseFloat(v)) / 100);
      const dx = fp ? at(fp.x, a.width - w, fp.xFromEnd) + (fp.xOffset ?? 0) : (a.width - w) / 2;
      const dy = fp ? at(fp.y, a.height - h, fp.yFromEnd) + (fp.yOffset ?? 0) : (a.height - h) / 2;
      p.clipRect({ x, y, width: a.width, height: a.height });
      drawImageOriented(p, { ...a, width: w, height: h }, x + dx, y + dy);
      p.restore();
    } else drawImageOriented(p, a, x, y);
    if (round) p.restore();
    if (a.outline) {
      p.tag?.('decor');
      paintOutline(a, x, y, p);
    }
    if (a.clipRect) p.restore();
    return undefined;
  }
  // 行の中の目印の箱 (幅も高さも中身も無く、入力の節の番号の付いた箱。inlineFlatten.ts の目印): 構造の節の読む順の置き場所
  if (tc && a.type === 'block' && a.width === 0 && a.height === 0 && a.sourceRef !== undefined && !a.children.length) {
    p.place?.(tc);
    return undefined;
  }
  if (box && (a.link || a.annotation || a.formField)) {
    // 注釈を、この箱の中身の構造に結ぶ (リンクの注釈は Link の構造の節の子。ISO 32000-1 §14.7.4.3)
    if (tc) p.tag!(tc);
    p.mark?.(a, x, y);
  }
  // 箱の影・背景・罫線は飾り (ISO 32000-1 §14.8.2.2 の Layout の Artifact)
  if (tc) p.tag!('decor');
  // 角丸 (axf:border-radius)
  const rad = a.borderRadius;
  // 角ごとの半径 (百分率は箱の大きさに対して)
  const shape = radiusShape(rad, a.width, a.height);
  // 影 (axf:box-shadow): 箱の形をずらしたもの。箱の内側には出さない (背景が透明でも、影は箱の外だけに見える)
  // CSS の box-shadow: 広がり (spread) だけ太らせ、ぼかし (blur。σ = blur / 2) は 0・0.5σ・σ・1.5σ・2σ 太らせた半透明の形の重ねで表す
  // (縁で約半分、2σ でほぼ 0 の濃さ)。複数なら、後のものから描く (先のものが上) (paintOuterShadows)。
  // 断片をつないだ箱 (box-decoration-break: slice の断片。Area.slice) は、つないだ箱の影を描いて、この断片の分で切り分ける
  // (CSS Backgrounds 3 §7.2・CSS Fragmentation 3 §5.4。shadowSlice)
  if (box && a.boxShadow && a.slice) shadowSlice(a, x, y, p, (w, wx, wy) => paintOuterShadows(w, wx, wy, p, radiusShape(w.borderRadius, w.width, w.height), w.borderRadius));
  else if (box && a.boxShadow) paintOuterShadows(a, x, y, p, shape, rad);
  // 半透明の背景 (#rrggbbaa): 下の色と重ねて塗る
  const bgA = a.backgroundColor && /^#[0-9a-f]{8}$/i.test(a.backgroundColor) ? parseInt(a.backgroundColor.slice(7), 16) / 255 : undefined;
  // 字の形で切り抜く背景 (background-clip: text。CSS Backgrounds 4 §2.1): 箱とその子孫の字 (行内の要素の枠の箱は、同じ番号 textClip の
  // 兄弟の中の字) を集める。字を集めている途中 (入れ子の箱) では、背景を描かないので集めない
  const textGlyphs = box && !collecting && clipsToText(a) ? (a.textClip !== undefined ? collectClipGlyphs((siblings ?? []).filter((k) => k !== a && k.textClip === a.textClip), ox, oy) : collectClipGlyphs([{ ...a, backgroundColor: undefined, backgroundImage: undefined, boxShadow: undefined, outline: undefined, link: undefined, annotation: undefined, formField: undefined, clipRect: undefined } as Area], ox, oy)) : undefined;
  if (box && a.backgroundClip === 'text') {
    // 背景の色: border の箱 (角丸の箱はその形) と字の形の重なりに塗る
    if (!collecting && a.backgroundColor && a.backgroundColor !== 'transparent' && textGlyphs?.length && p.clipGlyphs) {
      p.clipGlyphs(textGlyphs);
      p.fillPath(shape(x, y, a.width, a.height), bgA !== undefined ? a.backgroundColor.slice(0, 7) : a.backgroundColor, false, bgA ?? 1);
      p.restore();
    }
  } else if (box && a.backgroundColor && a.backgroundClip && a.backgroundColor !== 'transparent') {
    // 背景の色を塗る範囲 (background-clip。CSS Backgrounds 3 §2.2・§2.7): padding の箱か内容の箱。角丸は、その箱の角丸 (§4.2)
    const k = a.backgroundClip === 'content-box' ? 1 : 0;
    const l = (a.border.left?.width ?? 0) + k * a.padding.left;
    const t = (a.border.top?.width ?? 0) + k * a.padding.top;
    const w = a.width - l - (a.border.right?.width ?? 0) - k * a.padding.right;
    const h = a.height - t - (a.border.bottom?.width ?? 0) - k * a.padding.bottom;
    if (w > 0 && h > 0) {
      if (rad || bgA !== undefined) p.fillPath(shape(x + l, y + t, w, h, t), bgA !== undefined ? a.backgroundColor.slice(0, 7) : a.backgroundColor, false, bgA ?? 1);
      else p.fillRect(x + l, y + t, w, h, a.backgroundColor);
    }
  } else if (box && a.backgroundColor && bgA !== undefined) {
    const g = insetBox(a, x, y);
    p.fillPath(shape(g.x, g.y, g.width, g.height), a.backgroundColor.slice(0, 7), false, bgA);
  } else if (box && a.backgroundColor && a.backgroundColor !== 'transparent') {
    if (rad) p.fillPath(shape(x, y, a.width, a.height), a.backgroundColor);
    else {
      const r = snapToEdge(insetBox(a, x, y));
      p.fillRect(r.x, r.y, r.width, r.height, a.backgroundColor);
    }
  }
  if (box && a.type === 'table') paintCollapsedEdgeCellBackgrounds(a, x, y, p);
  if (box && a.backgroundImage) {
    if (a.slice) {
      // 断片をつないだ仮の箱 (box-decoration-break: slice。CSS Fragmentation 3 §5.4) に描いて、この断片の箱で切り分ける
      p.clipRect({ x, y, width: a.width, height: a.height });
      paintBackgroundImage(sliceWhole(a), x + a.slice.x, y + a.slice.y, p, textGlyphs);
      p.restore();
    } else paintBackgroundImage(a, x, y, p, textGlyphs);
  }
  const bt = a.border.top?.width ?? 0;
  const br = a.border.right?.width ?? 0;
  const bb = a.border.bottom?.width ?? 0;
  const bl = a.border.left?.width ?? 0;
  // 内側の影 (box-shadow: inset。CSS Backgrounds 3 §6.1): 背景の上・中身の下に、padding の箱の内側だけに描く。
  // 影の形 = padding の箱を dx・dy だけずらし、広がり (spread) とぼかしの層の分だけ縮めた矩形。その外側 (padding の箱との間) を塗る。
  // ぼかしは外側の影と同じく、0・0.5σ・σ・1.5σ・2σ 縮めた層の重ねで表す (縁がいちばん濃い)
  if (box && a.boxShadow && a.slice) {
    // 断片をつないだ箱 (slice) は、つないだ箱の padding の箱に描いて、この断片の箱で切り分ける (CSS Backgrounds 3 §7.2)
    p.clipRect({ x, y, width: a.width, height: a.height });
    const w = sliceWhole(a);
    paintInsetShadows(w, x + a.slice.x, y + a.slice.y, p, radiusShape(w.borderRadius, w.width, w.height));
    p.restore();
  } else if (box && a.boxShadow) paintInsetShadows(a, x, y, p, shape);
  // 子の原点 = border + padding の内側 (content-box 左上)
  const cx = x + bl + a.padding.left;
  const cy = y + bt + a.padding.top;
  // overflow="hidden": 子を padding の外端 (border の内側) で切り抜く
  // 角丸の箱は、padding の箱の角丸 (外側の半径 − 罫線の太さ) で切り抜く (CSS Backgrounds 3 §4.3)
  // overflow: clip の切り抜きの端 (clipEdge。CSS Overflow 4 §3.2 の overflow-clip-margin): padding の箱を辺ごとに広げた矩形。片方の向きだけを
  // 切り抜くときは、もう一方の向きを十分に広げる (切り抜かない)
  const ce = a.clip ? a.clipEdge : undefined;
  if (ce) {
    const far = 1e7;
    const l = ce.axis === 'y' ? far : ce.left;
    const r = ce.axis === 'y' ? far : ce.right;
    const t = ce.axis === 'x' ? far : ce.top;
    const b = ce.axis === 'x' ? far : ce.bottom;
    p.clipRect({ x: x + bl - l, y: y + bt - t, width: Math.max(a.width - bl - br + l + r, 0), height: Math.max(a.height - bt - bb + t + b, 0) });
  } else if (a.clip && rad) p.clipPath(shape(x + bl, y + bt, Math.max(a.width - bl - br, 0), Math.max(a.height - bt - bb, 0), bt));
  else if (a.clip) p.clipRect({ x: x + bl, y: y + bt, width: Math.max(a.width - bl - br, 0), height: Math.max(a.height - bt - bb, 0) });
  // 字の影 (CSS の text-shadow。CSS Text Decoration 3 §4・§5.1): 行内の領域の字と飾りの線の下に、先に描く
  if (a.type === 'inline' && a.textShadow?.length && phase !== 'bg' && p.glyphOutline) paintTextShadows(a, cx, cy, p);
  // 字の形の所で切る下線・上線 (text-decoration-skip-ink。CSS Text Decoration 4 §2.10.4) の切り抜きを作る (線の箱を描くときに掛ける)
  if (a.type === 'inline' && phase !== 'bg' && p.glyphOutline) skipInkClips(a, cx, cy, p);
  // 子は、paintArea の繰り返しが描く (描く順は areaTree.ts の childrenOf と同じ)
  let order: { kids: Area[]; phases: PaintPhase[] | undefined };
  switch (a.type) {
    case 'page':
      order = { kids: [...a.behindAreas, a.regionBody, ...a.absoluteAreas], phases: undefined };
      break;
    case 'ruby':
      order = { kids: [...a.base, ...a.ruby], phases: undefined };
      break;
    case 'tate-chu-yoko':
      if (tc) p.tag!(tc);
      order = { kids: p.drawTateChuYoko?.(a, cx, cy) ? [] : a.glyphs, phases: undefined };
      break;
    case 'sheet':
      order = { kids: [], phases: undefined };
      break;
    default:
      order = childOrder(a.children, phase);
  }
  return { a, x, y, box, cx, cy, kids: order.kids, phases: order.phases, i: 0, over: phase !== 'bg', ...(tc ? { tc } : {}) };
}

const NO_EDGES = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * 輪郭線 (CSS の outline。CSS UI 4 §3) を描く。(x, y) は領域 a の border-box の左上。
 *  - 罫線の箱の外側に、outline-offset だけ離して描く (§3.5)。場所は取らない (§3.1)。4 辺とも同じ線 (§3.1 の注記)
 *  - 負の outline-offset は箱の内側へ縮めるが、輪郭線の外形の幅・高さは、太さの 2 倍より小さくしない (向きごとに当てる。§3.5)
 *  - 角丸の箱では、輪郭線も角を丸める (§3.1: 罫線の端に沿う所では border-radius の曲線に沿う)。外形の角の半径は、
 *    箱の角の半径に、離した距離と太さを足したもの (半径 0 の角は丸めない)
 * 線は、輪郭線の外形を border の箱とする、4 辺が同じ罫線として描く (線種・半透明・角丸の描き方は罫線と同じ。closeArea)
 */
function paintOutline(a: Area, x: number, y: number, p: Painter) {
  const o = a.outline!;
  const w = o.width;
  if (!(w > 0) || o.color === 'transparent') return;
  const ex = Math.max(o.offset ?? 0, -a.width / 2) + w;
  const ey = Math.max(o.offset ?? 0, -a.height / 2) + w;
  const side: BorderSide = { width: w, color: o.color, ...(o.style && o.style !== 'solid' ? { style: o.style, symmetric: true } : {}) };
  let radius: BorderRadius | undefined;
  if (a.borderRadius) {
    const r = a.borderRadius;
    // 角ごとの半径 (百分率は箱の大きさに対して)。隣り合う半径の和が辺より長ければ、同じ比で縮める (CSS Backgrounds 3 §4.5)
    const cs = (r.corners ?? [[r.rx, r.ry], [r.rx, r.ry], [r.rx, r.ry], [r.rx, r.ry]]).map(([h, v]) => [radiusLen(h, a.width), radiusLen(v, a.height)] as [number, number]);
    const f = Math.min(1, a.width / Math.max(cs[0][0] + cs[1][0], cs[3][0] + cs[2][0], 1e-9), a.height / Math.max(cs[0][1] + cs[3][1], cs[1][1] + cs[2][1], 1e-9));
    const corners = cs.map(([h, v]) => (h > 0 && v > 0 ? [Math.max(h * f + ex, 0), Math.max(v * f + ey, 0)] : [0, 0]) as [number, number]);
    if (corners.some(([h, v]) => h > 0 && v > 0)) radius = { rx: 0, ry: 0, corners };
  }
  const box: Area = {
    type: 'block',
    x: 0,
    y: 0,
    width: a.width + 2 * ex,
    height: a.height + 2 * ey,
    margin: NO_EDGES,
    padding: NO_EDGES,
    border: { top: side, right: side, bottom: side, left: side },
    writingMode: a.writingMode,
    children: [],
    isContinuation: false,
    continuesOnNext: false,
    ...(radius ? { borderRadius: radius } : {}),
  };
  closeArea({ a: box, x: x - ex, y: y - ey, box: true, cx: 0, cy: 0, kids: [], phases: undefined, i: 0 }, p);
}

/** 領域の、子より後に描くもの (切り抜きの終わり・罫線・斜めの罫線) を描く */
function closeArea(o: OpenBox, p: Painter) {
  const { a, x, y, box } = o;
  if (a.clip) p.restore();
  if (!box) return;
  p.tag?.('decor');
  // 罫線の画像 (border-image。CSS Backgrounds 3 §6): 描けるときは、罫線の線種の代わりに描く (§6: 罫線の線種は描かない)
  if (a.borderImage?.src && a.borderImage.width && a.borderImage.height) {
    if (a.slice) {
      // 断片をつないだ仮の箱に描いて、この断片で切り分ける (CSS Fragmentation 3 §5.4)。切るのは行の進む向きの切れ目だけ
      // (切れ目でない側は、border-image-outset ではみ出す分も描く)
      const s = a.slice;
      const BIG = 1e5;
      const horiz = s.height === a.height && s.y === 0;
      const lo = horiz ? (s.x < 0 ? x : x - BIG) : s.y < 0 ? y : y - BIG;
      const hi = horiz ? (s.x + s.width > a.width + 1e-6 ? x + a.width : x + a.width + BIG) : s.y + s.height > a.height + 1e-6 ? y + a.height : y + a.height + BIG;
      p.clipRect(horiz ? { x: lo, y: y - BIG, width: hi - lo, height: 2 * BIG + a.height } : { x: x - BIG, y: lo, width: 2 * BIG + a.width, height: hi - lo });
      paintBorderImage(sliceWhole(a), x + s.x, y + s.y, p);
      p.restore();
    } else paintBorderImage(a, x, y, p);
    paintDiagonals(a, x, y, p);
    return;
  }
  // 半透明の罫線 (色が #rrggbbaa。CSS の rgba() の border-color): 同じ濃さの辺をまとめて、不透明の色で描いたものを、その濃さで重ねる
  // (Painter.group。角で辺が重なっても濃くならない)。濃さごとに、ほかの辺は描かない辺 (transparent) にして描く
  const alphaOf = (sd: BorderSide | undefined) => (sd && /^#[0-9a-f]{8}$/i.test(sd.color) ? parseInt(sd.color.slice(7), 16) / 255 : 1);
  const SIDES = ['top', 'right', 'bottom', 'left'] as const;
  if (SIDES.some((k) => alphaOf(a.border[k]) < 1)) {
    for (const alpha of [...new Set(SIDES.map((k) => alphaOf(a.border[k])))].sort((m, n) => n - m)) {
      const border: Area['border'] = {};
      for (const k of SIDES) {
        const sd = a.border[k];
        if (sd) {
          if (alphaOf(sd) === alpha) border[k] = { ...sd, color: sd.color.slice(0, alpha < 1 ? 7 : undefined) };
          else {
            // ほかの濃さの辺は描かないが、角の突き合わせの形 (斜めの境) は残す (残さないと、この辺が角まで四角く伸び、ほかの辺の台形と
            // 重なって濃くなる。CSS Backgrounds 3 §4.4: 色・線種の違う辺の角は、斜めに分ける)
            const ghost = { ...sd, color: 'transparent' };
            ghostSides.add(ghost);
            border[k] = ghost;
          }
        }
      }
      const draw = () => closeArea({ ...o, a: { ...a, clip: false, border, diagonals: undefined } as Area }, p);
      if (alpha < 1 && p.group) p.group(alpha, draw);
      else draw();
    }
    paintDiagonals(a, x, y, p);
    return;
  }
  const rad = a.borderRadius;
  const shape = radiusShape(rad, a.width, a.height);
  const bt = a.border.top?.width ?? 0;
  const br = a.border.right?.width ?? 0;
  const bb = a.border.bottom?.width ?? 0;
  const bl = a.border.left?.width ?? 0;
  // 角丸の罫線は、4 辺が同じ (太さ・線種・色) ときだけ輪郭として描く。辺ごとに違えば角を丸めない
  const sides = [a.border.top, a.border.right, a.border.bottom, a.border.left];
  const roundBorder = rad && bt > 0 && sides.every((b) => b && b.width === bt && (b.style ?? 'solid') === (a.border.top!.style ?? 'solid') && b.color === a.border.top!.color);
  // 罫線は子 (負の margin ではみ出した子の背景・罫線を含む) より前面に描く
  if (roundBorder && a.border.top!.color === 'transparent') {
    // 透明の罫線は描かない
    paintDiagonals(a, x, y, p);
    return;
  }
  if (roundBorder) {
    const b = a.border.top!;
    const style = b.style ?? 'solid';
    if (style === 'double' && bt >= 2.4) {
      p.strokePath(shape(x + bt / 6, y + bt / 6, a.width - bt / 3, a.height - bt / 3, bt / 6), bt / 3, b.color);
      p.strokePath(shape(x + (5 * bt) / 6, y + (5 * bt) / 6, a.width - (5 * bt) / 3, a.height - (5 * bt) / 3, (5 * bt) / 6), bt / 3, b.color);
    } else {
      p.strokePath(shape(x + bt / 2, y + bt / 2, a.width - bt, a.height - bt, bt / 2), bt, b.color, dashOf(style, bt));
    }
    paintDiagonals(a, x, y, p);
    return;
  }
  // 表の罫線の重ね合わせで半分ずつ持つ辺 (BorderSide.collapse): noPaint は描かない。paintWidth は、その太さで箱の外へはみ出して描く
  const B = a.border;
  const pw = (s: BorderSide | undefined, w: number) => (s?.collapse?.noPaint ? 0 : (s?.collapse?.paintWidth ?? w));
  const pt = pw(B.top, bt);
  const pb = pw(B.bottom, bb);
  const pl = pw(B.left, bl);
  const pr = pw(B.right, br);
  // ごく細い実線 (0.25pt 未満) の辺は、辺ごとに中心線を線 (stroke) として描く (台形で切り抜いた線にする)。
  // 台形を塗ると、表示では細くかすれるが、線で描けば表示でも 1 画素以上の太さになる
  const plain = (sd: BorderSide | undefined, w: number) => !!sd && w > 0 && w < 0.25 && !sd.collapse?.noPaint && sd.collapse?.paintWidth === undefined && (sd.style ?? 'solid') === 'solid';
  const W = a.width;
  const H = a.height;
  const kt = plain(B.top, bt) ? bt : 0;
  const kb = plain(B.bottom, bb) ? bb : 0;
  const kl = plain(B.left, bl) ? bl : 0;
  const kr = plain(B.right, br) ? br : 0;
  const trap = (sd: BorderSide, x1: number, y1: number, x2: number, y2: number, w: number) => {
    if (sd.color === 'transparent') return;
    p.strokePath([{ op: 'M', x: x1, y: y1 }, { op: 'L', x: x2, y: y2 }], w, sd.color);
  };

  // 表とセルの罫線は対象にしない (表の罫線は線として描くので、細くても表示では 1 画素以上の太さになる)
  const traps = a.type !== 'table' && a.type !== 'table-cell';
  const ph = dashPhases([B.top, B.right, B.bottom, B.left], [pt, pr, pb, pl], [W, H, W, H]);
  // 角を斜めに突き合わせる (台形で描く) ときの、隣の辺の太さ (始めの端・終わりの端)。突き合わせないなら 0
  // 表のセルは、表の外の角 (両方の辺が表の外周) だけを突き合わせる。中の罫線との交わりは、線を切らずに通す
  const cell = a.type === 'table-cell';
  const ok = (sd: BorderSide | undefined, adj: BorderSide | undefined) => mitreWith(sd, adj) && (!cell || (!!sd?.collapse?.tableEdge && !!adj?.collapse?.tableEdge));
  const mi = (sd: BorderSide | undefined, a1: BorderSide | undefined, w1: number, a2: BorderSide | undefined, w2: number): [number, number] => [ok(sd, a1) ? w1 : 0, ok(sd, a2) ? w2 : 0];
  const mT = mi(B.top, B.left, pl, B.right, pr);
  const mB = mi(B.bottom, B.left, pl, B.right, pr);
  const mL = mi(B.left, B.top, pt, B.bottom, pb);
  const mR = mi(B.right, B.top, pt, B.bottom, pb);
  // 線を箱の縁から内へずらして描く辺 (paintWidth が場所より細い。表の外周や互換の組み方の内側で、太さの違う線の中心をそろえる)。
  // 表の外周の辺のずれは、隣の辺の線の端も同じだけ縮める (表の外の角が、ずらした線どうしで合う)
  const inset = (sd: BorderSide | undefined, w: number, pw: number) => (sd && pw > 0 && pw < w ? w - pw : 0);
  const dT = inset(B.top, bt, pt);
  const dB = inset(B.bottom, bb, pb);
  const dL = inset(B.left, bl, pl);
  const dR = inset(B.right, br, pr);
  const edgeIn = (sd: BorderSide | undefined, d: number) => (sd?.collapse?.tableEdge ? d : 0);
  // 始めの側の縦の線がグリッド線を中心に箱の外へはみ出すとき (仕様の組み方の内側の線)、横の線もその分だけ始めの側へ伸ばして、
  // 線の交わり (角) を埋める (前のセルの横の線が細いと、交わりに欠けができる。角の描き方は CSS 2.1 §17.6.2.1 で決まっていない)
  const hx0 = edgeIn(B.left, dL) - (cell && B.left && !B.left.collapse?.tableEdge && pl > bl ? pl - bl : 0);
  const hx1 = edgeIn(B.right, dR);
  if (traps && kt) trap(B.top!, x, y + bt / 2, x + W, y + bt / 2, bt);
  else if (pt) paintBorderSide(p, B.top!, 'top', x + hx0, y - (pt - bt), W - hx0 - hx1, pt, ph[0], mT);
  if (traps && kb) trap(B.bottom!, x, y + H - bb / 2, x + W, y + H - bb / 2, bb);
  else if (pb) paintBorderSide(p, B.bottom!, 'bottom', x + hx0, y + H - bb, W - hx0 - hx1, pb, ph[2], mB);
  // 表のセルの縦の辺は、突き合わせない角では、横の辺の帯の分だけ短くする (横の線を切らずに通す)
  const cut = (sd: BorderSide | undefined, adj: BorderSide | undefined, w: number) => (cell && w > 0 && mitreWith(sd, adj) && !ok(sd, adj) ? w : 0);
  // 横の辺を内へずらしたとき: 表の外周なら、縦の線はずらした横の線の外の縁から (切るなら内の縁から)。
  // 外周でない (互換の組み方の内側の線) なら、縦の線は箱の縁から切らずに通す (上・下のセルの縦の線とつなぐ)
  const vcut = (c: number, sd: BorderSide | undefined, d: number) => (d > 0 ? (sd?.collapse?.tableEdge ? d + c : 0) : c);
  const lt = vcut(cut(B.left, B.top, pt), B.top, dT);
  const lb = vcut(cut(B.left, B.bottom, pb), B.bottom, dB);
  const rt = vcut(cut(B.right, B.top, pt), B.top, dT);
  const rb = vcut(cut(B.right, B.bottom, pb), B.bottom, dB);
  if (traps && kl) trap(B.left!, x + bl / 2, y, x + bl / 2, y + H, bl);
  else if (pl) paintBorderSide(p, B.left!, 'left', x - (pl - bl), y + lt, pl, H - lt - lb, ph[3], mL);
  if (traps && kr) trap(B.right!, x + W - br / 2, y, x + W - br / 2, y + H, br);
  else if (pr) paintBorderSide(p, B.right!, 'right', x + W - br, y + rt, pr, H - rt - rb, ph[1], mR);
  paintDiagonals(a, x, y, p);
}

/**
 * 背景を塗る箱 (border-box)。表の罫線の重ね合わせで、線を箱の縁から内へずらして描く辺 (collapse.paintWidth が width より小さい) は、
 * 線の外の縁から塗る (箱の縁から塗ると、ずらした線の外に背景がはみ出す)
 */
function insetBox(a: Area, x: number, y: number): { x: number; y: number; width: number; height: number } {
  const d = (s: BorderSide | undefined) => (s?.collapse?.paintWidth !== undefined && s.collapse.paintWidth < s.width ? s.width - s.collapse.paintWidth : 0);
  const B = a.border;
  const l = d(B.left);
  const t = d(B.top);
  return { x: x + l, y: y + t, width: Math.max(a.width - l - d(B.right), 0), height: Math.max(a.height - t - d(B.bottom), 0) };
}

/** 線で描く破線・点線の、線と隙間の長さ (実線は undefined) */
function dashOf(style: string, w: number): [number, number] | undefined {
  return style === 'dashed' ? [Math.max(w * 4, 2), Math.max(w * 2, 1)] : style === 'dotted' ? [Math.max(w, 0.6), Math.max(w * 1.5, 0.9)] : undefined;
}

/**
 * 斜めの罫線 (対角罫・逆対角罫): 外枠の内側 (padding-box) の角どうしを結ぶ線。線の中心が角を通り、外枠の内側で切り抜く
 * (太い罫でも外枠に重ならず、罫の中心が内側の角に来る)
 */
function paintDiagonals(a: Area, x0: number, y0: number, p: Painter) {
  if (!a.diagonals?.length) return;
  const bl = a.border.left?.width ?? 0;
  const br = a.border.right?.width ?? 0;
  const bt = a.border.top?.width ?? 0;
  const bb = a.border.bottom?.width ?? 0;
  const x = x0 + bl;
  const y = y0 + bt;
  const W = Math.max(a.width - bl - br, 0);
  const H = Math.max(a.height - bt - bb, 0);
  p.clipRect({ x, y, width: W, height: H });
  for (const { kind, side } of a.diagonals) {
    const path: PathSeg[] = kind === 'tlbr' ? [{ op: 'M', x, y }, { op: 'L', x: x + W, y: y + H }] : [{ op: 'M', x: x + W, y }, { op: 'L', x, y: y + H }];
    p.strokePath(path, side.width, side.color, dashOf(side.style ?? 'solid', side.width));
  }
  p.restore();
}

/**
 * トンボ (日本式二重トンボ) とセンタートンボ。
 *   コーナー: 仕上がり線と塗り足し線を、塗り足しの端から外へ 10mm (紙の端まで) 伸ばす。塗り足し線は、内側の仕上がり線の位置まで
 *   伸ばして、仕上がり線と L 字につなぐ。
 *   センター: 各辺中央に、塗り足しの端から外へ 10mm の中心線と、塗り足しの幅だけ外に、中心線の長さの 2 倍 (20mm) の十字の棒。
 */
export function trimMarkLines(sheet: SheetArea): Line[] {
  const t = sheet.trimBox;
  const MM = 72 / 25.4;
  // 辺ごとの塗り足しの幅 (axf:bleed-top など)。塗り足しの無い辺は、トンボを仕上がりから trimMarkZeroMargin だけ離す (axf:printer-marks-zero-margin)
  const B = sheet.bleedSides ?? { top: sheet.bleed, right: sheet.bleed, bottom: sheet.bleed, left: sheet.bleed };
  const z = (v: number) => (v > 0 ? v : (sheet.trimMarkZeroMargin ?? 0));
  const bx = (sx: number) => z(sx < 0 ? B.left : B.right);
  const by = (sy: number) => z(sy < 0 ? B.top : B.bottom);
  // 塗り足しの端から紙の端までの長さ (辺ごと)
  const M = sheet.trimMarkMargins ?? { top: sheet.trimMarkMargin, right: sheet.trimMarkMargin, bottom: sheet.trimMarkMargin, left: sheet.trimMarkMargin };
  // 外へ伸ばす長さ: 10mm (axf:printer-marks-line-length で変えられる。紙の端まで)
  const len = sheet.trimMarkLength ?? 10 * MM;
  const Lx = (sx: number) => Math.min(len, sx < 0 ? M.left : M.right);
  const Ly = (sy: number) => Math.min(len, sy < 0 ? M.top : M.bottom);
  // 仕上がりの線のトンボを、塗り足しの端から仕上がりの側へはみ出させる長さ (axf:printer-marks-line-length の 2 つ目の値。その辺の塗り足しの幅まで)
  const ex = (bleedSide: number) => Math.min(sheet.trimMarkBleedExtend ?? 0, Math.max(bleedSide, 0));
  const lines: Line[] = [];
  if (sheet.cornerMarks !== false) {
    const corners: [number, number, number, number][] = [
      [t.x, t.y, -1, -1],
      [t.x + t.width, t.y, 1, -1],
      [t.x, t.y + t.height, -1, 1],
      [t.x + t.width, t.y + t.height, 1, 1],
    ];
    for (const [cx, cy, sx, sy] of corners) {
      const x0 = cx + sx * bx(sx);
      const x1 = cx + sx * (bx(sx) + Lx(sx));
      const y0 = cy + sy * by(sy);
      const y1 = cy + sy * (by(sy) + Ly(sy));
      // 水平線: 仕上がり線 (塗り足しの端まで。axf:printer-marks-line-length の 2 つ目の値があれば、塗り足しの中へその長さだけ) /
      // 塗り足し線 (仕上がりの位置まで伸ばして、仕上がりの縦線とつなぐ)
      // 仕上がりの線だけの角のトンボ (cornerMarksTrimOnly。axf:printer-marks="crop-trim") は、塗り足しの線を描かない
      lines.push({ x1: x0 - sx * ex(sx < 0 ? B.left : B.right), y1: cy, x2: x1, y2: cy });
      if (!sheet.cornerMarksTrimOnly) lines.push({ x1: cx, y1: y0, x2: x1, y2: y0 });
      // 垂直線: 仕上がり線 (同じく塗り足しの中へ) / 塗り足し線 (仕上がりの位置まで)
      lines.push({ x1: cx, y1: y0 - sy * ex(sy < 0 ? B.top : B.bottom), x2: cx, y2: y1 });
      if (!sheet.cornerMarksTrimOnly) lines.push({ x1: x0, y1: cy, x2: x0, y2: y1 });
    }
  }
  if (sheet.centerMarks === false) return lines;
  // センタートンボ: 十字の棒は塗り足しの幅だけ外 (塗り足しが無ければ 3mm。塗り足しの無い辺のマージンを指定したときは、その位置)。
  // 棒の長さは、その辺の外へ伸ばす線の長さ (axf:printer-marks-line-length。紙の端までに収めたもの) の 2 倍 (既定 10mm で 20mm)。
  // アンテナハウスの見本 (axf-printer-marks-1 は 10mm で 20mm、axf-printer-marks-over-content-1 は 35mm を紙の端の 25mm に収めて 50mm、
  // axf-printer-marks-2 の上下は紙の端までの 7mm で 14mm) と合う。CSS の marks (CSS Paged Media 3 §7.2) は、トンボの形を決めていない
  const barOff = (raw: number) => (raw > 0 ? raw : sheet.trimMarkZeroMargin !== undefined ? 0 : 3 * MM);
  const mx = t.x + t.width / 2;
  const my = t.y + t.height / 2;
  // 上下。背表紙の幅 (axf:printer-marks-spine-width) があれば、背幅トンボ: 中央の縦線を、背の両端 (中央 ± 幅の半分) の 2 本にし、
  // 十字の棒は 2 本の外まで伸ばす (見開きの版面の、背表紙の部分のセンタートンボ)
  const spine = sheet.trimMarkSpineWidth && sheet.trimMarkSpineWidth > 0 ? Math.min(sheet.trimMarkSpineWidth, t.width) : 0;
  for (const sy of [-1, 1]) {
    const L = Ly(sy);
    const yEdge = sy < 0 ? t.y - by(sy) : t.y + t.height + by(sy);
    const yIn = yEdge - sy * ex(sy < 0 ? B.top : B.bottom);
    for (const x of spine ? [mx - spine / 2, mx + spine / 2] : [mx]) lines.push({ x1: x, y1: yIn, x2: x, y2: yEdge + sy * L });
    const yb = yEdge + sy * Math.min(barOff(sy < 0 ? B.top : B.bottom), L);
    lines.push({ x1: mx - L - spine / 2, y1: yb, x2: mx + L + spine / 2, y2: yb });
    if (sheet.centerMarkCircle) for (const x of spine ? [mx - spine / 2, mx + spine / 2] : [mx]) circleLines(lines, x, yb, L / 4);
  }
  // 左右
  for (const sx of [-1, 1]) {
    const L = Lx(sx);
    const xEdge = sx < 0 ? t.x - bx(sx) : t.x + t.width + bx(sx);
    lines.push({ x1: xEdge - sx * ex(sx < 0 ? B.left : B.right), y1: my, x2: xEdge + sx * L, y2: my });
    const xb = xEdge + sx * Math.min(barOff(sx < 0 ? B.left : B.right), L);
    lines.push({ x1: xb, y1: my - L, x2: xb, y2: my + L });
    if (sheet.centerMarkCircle) circleLines(lines, xb, my, L / 4);
  }
  return lines;
}

/**
 * センタートンボの十字に重ねる円 (axf:printer-marks="cross-circle"・"cross-registration")。半径は十字の棒の長さの 1/8
 * (既定の 20mm の棒で 2.5mm)。製品の説明は円の大きさを書いていないので、見本 axf-spread-page-1 の 3 つ目の見開きのトンボに近い大きさにした。
 * 線の並びで描くので、48 の辺の多角形で近づける
 */
function circleLines(lines: Line[], cx: number, cy: number, r: number) {
  const n = 48;
  for (let k = 0; k < n; k++) {
    const a0 = (2 * Math.PI * k) / n;
    const a1 = (2 * Math.PI * (k + 1)) / n;
    lines.push({ x1: cx + r * Math.cos(a0), y1: cy + r * Math.sin(a0), x2: cx + r * Math.cos(a1), y2: cy + r * Math.sin(a1) });
  }
}

// ───────────────────────── 罫線の線種 ─────────────────────────

/** 色を明るく (f>0, 白へ) / 暗く (f<0, 黒へ) する。CMYK は K と CMY で近似 */
function shade(css: string, f: number): string {
  const c = parseColor(css);
  const k = (v: number) => Math.max(0, Math.min(1, v));
  if (c.mode === 'rgb') {
    const m = (v: number) => Math.round(255 * k(f >= 0 ? v + (1 - v) * f : v * (1 + f)));
    return `#${[c.r, c.g, c.b].map((v) => m(v).toString(16).padStart(2, '0')).join('')}`;
  }
  // CMYK の色は、RGB (R = (1 − C)(1 − K) など) に直してから RGB で明るく・暗くする (たとえば cmyk(1,1,0,0) の groove は、
  // 暗い側が RGB (0, 0, 0.667)、明るい側が (0.502, 0.502, 1)。CSS Backgrounds 3 §3.2 は立体の罫線の色の作り方を決めていない)
  // 特色で、作成者が代わりの RGB を書いていれば (rgb-icc(r, g, b, #Separation, …))、その RGB から同じ式で作る。特色の値を渡さないときの
  // 罫線の色 (その RGB) と同じ明暗になり、アンテナハウスの見本 (『CSSページ組版入門』第 4 版の 26 ページの .BorderSample。
  // rgb-icc(0, 61, 25, #Separation, 'PANTONE 627 PC') の groove などの明暗が RGB (0, 40, 16)・(128, 158, 140)) とも、明るい側は同じ値、
  // 暗い側は 1/255 以内で合う (暗い側は 61 × 2/3 = 40.7 を四捨五入して 41。見本は 40)。明暗の色そのものは、見本と同じく RGB で塗る。
  // 代わりの RGB の無い特色 (rgb-icc(#Separation, '名前') のように r, g, b を省いたもの) は、これまでどおり代わりの CMYK から作る
  if (c.mode === 'cmyk' && c.spot?.rgb) {
    const hex = `#${c.spot.rgb.map((v) => Math.round(255 * k(v)).toString(16).padStart(2, '0')).join('')}`;
    return shade(hex, f);
  }
  if (c.mode === 'cmyk') {
    const rgb = [c.c, c.m, c.y].map((v) => (1 - k(v)) * (1 - k(c.k)));
    const hex = `#${rgb.map((v) => Math.round(255 * v).toString(16).padStart(2, '0')).join('')}`;
    return shade(hex, f);
  }
  return css;
}

/** 長さ len の線を、dash 長の線分と gap 以上の隙間で、端まできっちり並べる位置 (開始, 長さ) */
/**
 * 破線・点線の模様の始めの位相 (上・右・下・左の順)。辺を時計回り (上は左から右、右は上から下、下は右から左、左は下から上) に描き、
 * 破線は [線 4w・空き 2w] を位相 2w (半分の長さの線) から、点線は [0・空き 2.5w] の丸い点を位相 0 から始める。
 * 時計回りで前の辺が同じ種類・太さ・色なら、模様は角をまたいで続く (位相が前の辺の長さ − w だけ進む)
 */
function dashPhases(sides: Array<BorderSide | undefined>, widths: number[], lens: number[]): number[] {
  const kind = (k: number) => {
    const sd = sides[k];
    const st = sd?.style ?? 'solid';
    return sd && widths[k] > 0 && !sd.collapse?.noPaint && sd.color !== 'transparent' && (st === 'dashed' || st === 'dotted') ? `${st} ${widths[k]} ${sd.color}` : '';
  };
  const kinds = [0, 1, 2, 3].map(kind);
  return kinds.map((kd, k) => {
    if (!kd) return 0;
    const w = widths[k];
    let phase = kd.startsWith('dashed') ? 2 * Math.max(w, 0.5) : 0;
    // 時計回りで前へたどれるだけたどる (4 辺とも同じなら上から)
    let j = k;
    let n = 0;
    while (j !== 0 && n < 3 && kinds[(j + 3) % 4] === kd) {
      j = (j + 3) % 4;
      n++;
    }
    for (let i = j; i !== k; i = (i + 1) % 4) phase += lens[i] - w;
    return phase;
  });
}

const THREE_D = new Set(['groove', 'ridge', 'inset', 'outset']);
/**
 * 立体の罫線の暗い側・明るい側の色。明るい側は白と半々に混ぜた色 (green なら #80C080)、暗い側は元の色の 2/3 (#005500)。
 * 黒の罫線は、明るい側が #808080、暗い側が黒
 */
const DARK = -1 / 3;
/**
 * 辺の角を、隣の辺と斜めに突き合わせるか。立体の罫線 (groove・ridge・inset・outset) は辺ごとに色が違うので、
 * 角を外の角と内の角を結ぶ線で分ける。実線は隣の辺と色か種類が違うときだけ
 * (同じ色の実線を台形に分けると、継ぎ目に細い隙間が見えることがある)
 */
/**
 * 罫線をつぶした表 (border-collapse: collapse) の外周のセルの背景を、表の外枠の内側の半分にも塗る (CSS 2.1 §17.6.2: つぶした罫線の
 * 組み方では、セルの border の箱は罫線の中央まで広がり、背景はそこまで塗る。表の外枠は、表が子の後に描くので、背景の上に重なる)。
 * Kumiori の表は外枠の罫線を表の箱が持ち、セルはその内側に置くので、表を描くとき (子より前) に、外周のセルの背景を外枠の帯へ延ばして塗る
 * (外枠が半透明・破線のときに、Chromium と同じに下のセルの背景が見える)
 */
function paintCollapsedEdgeCellBackgrounds(a: Area, x: number, y: number, p: Painter) {
  const B = a.border;
  const bt = B.top?.width ?? 0;
  const br = B.right?.width ?? 0;
  const bb = B.bottom?.width ?? 0;
  const bl = B.left?.width ?? 0;
  if (!(bt || br || bb || bl)) return;
  const kids = (n: Area) => ((n as { children?: Area[] }).children ?? []) as Area[];
  const rows: Array<{ r: Area; dx: number; dy: number }> = [];
  const walkRows = (n: Area, dx: number, dy: number, d: number) => {
    for (const k of kids(n)) {
      const t = k.type as string;
      if (t === 'table-row') rows.push({ r: k, dx: dx + k.x, dy: dy + k.y });
      else if (d < 3 && (t === 'block' || t === 'table-row-group' || t === 'table-body')) walkRows(k, dx + k.x, dy + k.y, d + 1);
    }
  };
  walkRows(a, 0, 0, 0);
  const cells = rows.flatMap(({ r, dx, dy }) => kids(r).filter((c) => c.type === 'table-cell').map((c) => ({ c, X: dx + c.x, Y: dy + c.y })));
  // つぶした罫線の表か (セルの辺に、重ね合わせの印がある)
  if (!cells.some(({ c }) => Object.values(c.border).some((sd) => !!(sd as BorderSide | undefined)?.collapse))) return;
  const cx = x + bl + a.padding.left;
  const cy = y + bt + a.padding.top;
  const cw = a.width - bl - br - a.padding.left - a.padding.right;
  const ch = a.height - bt - bb - a.padding.top - a.padding.bottom;
  const E = 0.01;
  for (const { c, X, Y } of cells) {
    const color = c.backgroundColor;
    if (!color || color === 'transparent') continue;
    const left = X <= E ? bl / 2 : 0;
    const top = Y <= E ? bt / 2 : 0;
    const right = X + c.width >= cw - E ? br / 2 : 0;
    const bottom = Y + c.height >= ch - E ? bb / 2 : 0;
    if (!(left || top || right || bottom)) continue;
    const rx = cx + X - left;
    const ry = cy + Y - top;
    const rw = c.width + left + right;
    const rh = c.height + top + bottom;
    // セルの箱の中は、セルが自分で塗るので、外枠の帯の部分だけ (セルの箱を除いた部分) を塗る
    const path: PathSeg[] = [
      { op: 'M', x: rx, y: ry },
      { op: 'L', x: rx + rw, y: ry },
      { op: 'L', x: rx + rw, y: ry + rh },
      { op: 'L', x: rx, y: ry + rh },
      { op: 'Z' },
      { op: 'M', x: cx + X, y: cy + Y },
      { op: 'L', x: cx + X, y: cy + Y + c.height },
      { op: 'L', x: cx + X + c.width, y: cy + Y + c.height },
      { op: 'L', x: cx + X + c.width, y: cy + Y },
      { op: 'Z' },
    ];
    const alpha = /^#[0-9a-f]{8}$/i.test(color) ? parseInt(color.slice(7), 16) / 255 : undefined;
    p.fillPath(path, alpha !== undefined ? color.slice(0, 7) : color, true, alpha ?? 1);
  }
}

/** 半透明の罫線を濃さごとに描くときの、描かない辺 (角の突き合わせの形だけに使う。closeArea) */
const ghostSides = new WeakSet<BorderSide>();

function mitreWith(sd: BorderSide | undefined, adj: BorderSide | undefined): boolean {
  if (!sd || !adj || adj.collapse?.noPaint || (adj.color === 'transparent' && !ghostSides.has(adj))) return false;
  if (ghostSides.has(adj) && (sd.style ?? 'solid') === 'solid') return true;
  const st = sd.style ?? 'solid';
  const at = adj.style ?? 'solid';
  // 波線は、隣の辺の中心線との交わりから描く (隣の辺の太さを使う)
  if (THREE_D.has(st) || st === 'wave') return true;
  // 対称に置く破線は、角 (隣の辺の太さの部分) を線にするので、隣の辺の太さを使う
  if (sd.symmetric && st === 'dashed') return true;
  // 二重線は、角で外の線どうし・内の線どうしがつながるように斜めに突き合わせる
  // (突き合わせないと、縦の辺の 2 本の線が横の辺の線を横切る)
  if (st === 'double') return true;
  return st === 'solid' && (adj.color !== sd.color || at !== 'solid');
}

/**
 * 罫線の 1 辺に、1 つずつ図形にして描く模様 (点線の点・破線の線・鎖線・波線の波) の数の上限。超える辺は、破線の指定を付けた 1 本の線で描く
 * (paintBorderSide)。点線のいちばん短い周期は 1.5pt (太さ 0.6pt 以下) なので、2 万個は 30000pt (約 10.5m) 以上の辺に当たる。
 * PDF のページの大きさの上限 (14400pt。ISO 32000-1 附属書 C.2) の 2 倍を超え、ページに収まる辺は届かない
 */
const MAX_BORDER_MARKS = 20_000;

function dashes(len: number, dash: number, gap: number): Array<[number, number]> {
  if (len <= dash * 1.5) return [[0, len]];
  const n = Math.max(2, Math.round((len + gap) / (dash + gap)));
  const g = (len - n * dash) / (n - 1);
  return Array.from({ length: n }, (_, i) => [i * (dash + g), dash] as [number, number]);
}

/** 罫線 1 辺。x, y, w, h は辺の矩形。線の太さは短い方の寸法 */
function paintBorderSide(
  p: Painter,
  s: BorderSide,
  edge: 'top' | 'bottom' | 'left' | 'right',
  x: number,
  y: number,
  w: number,
  h: number,
  phase?: number,
  mitre: [number, number] = [0, 0],
) {
  // 透明の罫線は場所だけ取り、描かない
  if (s.color === 'transparent') return;
  const horizontal = edge === 'top' || edge === 'bottom';
  const t = horizontal ? h : w;
  const len = horizontal ? w : h;
  const outerFirst0 = edge === 'top' || edge === 'left';
  const [m0, m1] = mitre;
  const bar = (off: number, thick: number, color: string, from = 0, to = len) => {
    // 立体の罫線の細い帯 (0.5pt 未満) は、帯の中心線を線 (stroke) で描く (表示では 1 画素以上の太さになる)。
    // 端は、角の突き合わせの線の上 (帯の中ほどの深さ)
    if (THREE_D.has(s.style ?? 'solid') && thick < 0.5 && from === 0 && to === len && t > 0) {
      const dm = (outerFirst0 ? off : t - off - thick) + thick / 2;
      const across = outerFirst0 ? dm : t - dm;
      const a0 = (m0 * dm) / t;
      const a1 = len - (m1 * dm) / t;
      const P = (along: number) => (horizontal ? { x: x + along, y: y + across } : { x: x + across, y: y + along });
      p.strokePath([{ op: 'M', ...P(a0) }, { op: 'L', ...P(a1) }], thick, color);
      return;
    }
    if ((m0 || m1) && from === 0 && to === len && t > 0) {
      // 台形: 外側からの深さ d で、始めの端は m0・終わりの端は m1 の割合で内へ寄る (外の角と内の角を結ぶ線)
      const d0 = outerFirst0 ? off : t - off - thick;
      const d1 = d0 + thick;
      const at = (d: number, along: number): { x: number; y: number } => {
        const across = outerFirst0 ? d : t - d;
        return horizontal ? { x: x + along, y: y + across } : { x: x + across, y: y + along };
      };
      const poly = (q: Array<{ x: number; y: number }>) => p.fillPath([{ op: 'M', ...q[0] }, ...q.slice(1).map((v) => ({ op: 'L' as const, ...v })), { op: 'Z' }], color);
      // 長い真ん中は矩形で描き (表示で画素の境に合う)、角の斜めの部分だけを図形にする
      const s0 = (m0 * d1) / t;
      const s1 = len - (m1 * d1) / t;
      if (s1 > s0) {
        if (horizontal) p.fillRect(x + s0, y + (outerFirst0 ? d0 : t - d1), s1 - s0, thick, color);
        else p.fillRect(x + (outerFirst0 ? d0 : t - d1), y + s0, thick, s1 - s0, color);
        if (m0) poly([at(d0, (m0 * d0) / t), at(d0, s0), at(d1, s0)]);
        if (m1) poly([at(d0, len - (m1 * d0) / t), at(d0, s1), at(d1, s1)]);
      } else poly([at(d0, (m0 * d0) / t), at(d0, len - (m1 * d0) / t), at(d1, len - (m1 * d1) / t), at(d1, (m0 * d1) / t)]);
      return;
    }
    if (horizontal) p.fillRect(x + from, y + off, to - from, thick, color);
    else p.fillRect(x + off, y + from, thick, to - from, color);
  };
  const style = s.style ?? 'solid';
  const outerFirst = edge === 'top' || edge === 'left'; // 辺の外側が先頭側 (top/left) か
  // 模様 (点・線・波) の数が多すぎる辺は、模様を 1 つずつ図形にせず、破線の指定を付けた 1 本の線で描く。
  // 「border: 1px dotted; width: 1e7px」(129 バイト) で、1 辺に 300 万個の点の図形を作り、メモリを使い切った
  {
    const u = Math.max(t, 0.5);
    // 模様の 1 周期の長さ (下の各分岐の、いちばん短い周期)
    const period =
      style === 'dotted' ? Math.max(t, 0.6) + Math.max(t * 1.5, 0.9)
      : style === 'dashed' ? 6 * u
      : style === 'dot-dash' ? 5.8 * u
      : style === 'dot-dot-dash' ? 9.2 * u
      : style === 'wave' ? Math.min(s.waveLength ? s.waveLength / 2 : 3 * u, 3 * u)
      : 0;
    if (period > 0 && !(len / period <= MAX_BORDER_MARKS)) {
      if (!(len > 0) || !Number.isFinite(len) || !(t > 0)) return;
      const c = t / 2;
      const P = (along: number) => (horizontal ? { x: x + along, y: y + c } : { x: x + c, y: y + along });
      const dash: [number, number] | undefined = style === 'wave' ? undefined : style === 'dotted' ? [Math.max(t, 0.6), Math.max(t * 1.5, 0.9)] : [4 * u, 2 * u];
      p.strokePath([{ op: 'M', ...P(0) }, { op: 'L', ...P(len) }], style === 'wave' ? (s.waveStroke ?? Math.max(t / 8, 0.25)) : t, s.color, dash);
      return;
    }
  }
  // 辺の中央に対して対称に置く模様 (BorderSide.symmetric)。模様の 1 周期の中の線 (始め, 長さ) と周期、辺の中央に来る位置。
  // 破線: 両端の角 (隣の辺の太さの部分) は線。その間の長さ L' を「半分の線 (2) ・(間 (2) ・線 (4)) × k・間 (2)・半分の線 (2)」で割り付け、
  // k は L' に合う整数 (L' を 6(k + 1) 等分した長さが太さに近くなる数)。短い辺 (k = 0) は、L' を線・間・線に 3 等分する
  if (s.symmetric && style === 'dashed') {
    const u = Math.max(t, 0.5);
    const inner = Math.max(len - m0 - m1, 0);
    const k = Math.max(0, Math.round(inner / (6 * u) - 1));
    const un = inner / (6 * (k + 1));
    bar(0, t, s.color, 0, Math.min(m0 + 2 * un, len));
    for (let j = 0; j < k; j++) {
      const a0 = m0 + 4 * un + j * 6 * un;
      bar(0, t, s.color, a0, a0 + 4 * un);
    }
    bar(0, t, s.color, Math.max(len - m1 - 2 * un, 0), len);
    return;
  }
  // 鎖線: 一点鎖線は点の中央、二点鎖線は線の中央が辺の中央に来る。一点鎖線は線・間・点・間が 4:1:1:1、二点鎖線は線・間・点・間・点・間が 5:1:1:1:1:1
  if (s.symmetric && (style === 'dot-dash' || style === 'dot-dot-dash')) {
    const u = Math.max(t, 0.5);
    const [unit, period, centre]: [Array<[number, number]>, number, number] =
      style === 'dot-dash' ? [[[0, 4 * u], [5 * u, u]], 7 * u, 5.5 * u] : [[[0, 5 * u], [6 * u, u], [8 * u, u]], 10 * u, 2.5 * u];
    // 1 周期に満たない短い辺は、模様にせず実線
    if (len < period) {
      bar(0, t, s.color);
      return;
    }
    const q0 = len / 2 - centre;
    for (let q = q0 - Math.ceil(q0 / period) * period; q < len; q += period)
      for (const [o, l] of unit) {
        const a0 = Math.max(q + o, 0);
        const a1 = Math.min(q + o + l, len);
        if (a1 > a0) bar(0, t, s.color, a0, a1);
      }
    return;
  }
  // 点線は、両端の角に点を置き、間を等分する (対称)
  if (s.symmetric && style === 'dotted') phase = undefined;
  switch (style) {
    // 破線は太さの 4 倍の線と 2 倍の間隔、点線は太さの点と 1.5 倍の間隔。
    // 位相を渡されたら、時計回りの向きに、その位相から模様を当てる (dashPhases)。下と左の辺は終わりの端から描く
    case 'dashed': {
      const u = Math.max(t, 0.5);
      if (phase !== undefined) {
        const rev = edge === 'bottom' || edge === 'left';
        // 道の上の位置 q (0〜len) で、模様の位置 phase + q が [0, 4u) (周期 6u) に入るところが線
        for (let q = -((phase % (6 * u)) + 6 * u) % (6 * u); q < len; q += 6 * u) {
          const a0 = Math.max(q, 0);
          const a1 = Math.min(q + 4 * u, len);
          if (a1 > a0) rev ? bar(0, t, s.color, len - a1, len - a0) : bar(0, t, s.color, a0, a1);
        }
        return;
      }
      for (const [a, l] of dashes(len, Math.max(t * 4, 2), Math.max(t * 2, 1))) bar(0, t, s.color, a, a + l);
      return;
    }
    case 'dotted': {
      const d = Math.max(t, 0.6);
      // 位相を渡されたら: 線の中心を通る道 (両端から太さの半分だけ内側) に、時計回りに、位相から 2.5 倍ごとに丸い点
      if (phase !== undefined) {
        const rev = edge === 'bottom' || edge === 'left';
        const g = 2.5 * d;
        const lc = len - t;
        const path: PathSeg[] = [];
        for (let q = (g - (phase % g)) % g; q <= lc + 1e-6; q += g) {
          const c = t / 2 + (rev ? lc - q : q);
          path.push(...(horizontal ? roundRectPath(x + c - t / 2, y, t, t, t / 2, t / 2) : roundRectPath(x, y + c - t / 2, t, t, t / 2, t / 2)));
        }
        if (path.length) p.fillPath(path, s.color);
        return;
      }
      // 点は丸く描く (四角い点は面積が大きく、線が太く見える)
      {
        const path: PathSeg[] = [];
        for (const [a, l] of dashes(len, d, Math.max(t * 1.5, 0.9))) {
          const w = Math.min(l, t);
          path.push(...(horizontal ? roundRectPath(x + a, y, w, t, w / 2, t / 2) : roundRectPath(x, y + a, t, w, t / 2, w / 2)));
        }
        if (path.length) p.fillPath(path, s.color);
        return;
      }
    }
    case 'dot-dash':
    case 'dot-dot-dash': {
      // 鎖線 (アンテナハウスの拡張): 線 (一点鎖線は太さの 3.8 倍、二点鎖線は 5.2 倍) と、太さと同じ間隔・点の繰り返し
      const u = Math.max(t, 0.5);
      const dots = style === 'dot-dash' ? 1 : 2;
      const dash = (dots === 1 ? 3.8 : 5.2) * u;
      const unit: Array<[number, number]> = [[0, dash]];
      for (let k = 0; k < dots; k++) unit.push([dash + u + 2 * k * u, u]);
      const period = dash + 2 * dots * u;
      const rev = edge === 'bottom' || edge === 'left';
      const start = phase !== undefined ? -((phase % period) + period) % period : 0;
      for (let q = start; q < len; q += period)
        for (const [o, l] of unit) {
          const a0 = Math.max(q + o, 0);
          const a1 = Math.min(q + o + l, len);
          if (a1 > a0) rev ? bar(0, t, s.color, len - a1, len - a0) : bar(0, t, s.color, a0, a1);
        }
      return;
    }
    case 'wave': {
      // 波線 (アンテナハウスの拡張): 太さの 1/8 の細い線が、罫線の幅の中で上下する。周期は太さの約 6 倍。
      // 角では、隣の辺の中心線との交わり (罫線の幅の中ほど) から、波の中ほどの高さで始まる。辺の長さに半波がちょうど収まるように
      // 周期を伸び縮みさせ、横の辺は上へ、縦の辺は内側へ振れて始まる (上下の辺は同じ形、左右の辺は鏡に映した形)
      // 線の太さ・周期の指定 (BorderSide.waveStroke・waveLength。飾りの線の波線) があれば、それを使う
      const sw = s.waveStroke ?? Math.max(t / 8, 0.25);
      const amp = Math.max((t - sw) / 2, 0);
      const a0 = m0 / 2;
      const a1 = Math.max(len - m1 / 2, a0);
      const span = a1 - a0;
      const half = Math.max(1, Math.round(span / (s.waveLength ? s.waveLength / 2 : 3 * Math.max(t, 0.5))));
      // 振れの向き: +1 で座標の増える向き (下・右)
      const dir = horizontal ? -1 : edge === 'left' ? 1 : -1;
      const steps = Math.max(8, half * 16);
      const path: PathSeg[] = [];
      for (let k = 0; k <= steps; k++) {
        const along = a0 + (span * k) / steps;
        const across = t / 2 + dir * amp * Math.sin((Math.PI * half * k) / steps);
        const pt = horizontal ? { x: x + along, y: y + across } : { x: x + across, y: y + along };
        path.push({ op: k ? 'L' : 'M', ...pt });
      }
      p.strokePath(path, sw, s.color);
      return;
    }
    case 'double':
      if (t < 2.4) bar(0, t, s.color);
      else {
        // 外の線は辺の全長、内の線は隣の辺の内の線の位置 (隣の辺の太さの 2/3) から。角は直角につなぐ
        const rect = (off: number, from: number, to: number) => {
          if (to <= from) return;
          if (horizontal) p.fillRect(x + from, y + off, to - from, t / 3, s.color);
          else p.fillRect(x + off, y + from, t / 3, to - from, s.color);
        };
        rect(outerFirst ? 0 : (2 * t) / 3, 0, len);
        rect(outerFirst ? (2 * t) / 3 : 0, (2 * m0) / 3, len - (2 * m1) / 3);
      }
      return;
    case 'groove':
    case 'ridge': {
      const dark = shade(s.color, DARK);
      const light = shade(s.color, 0.5);
      // groove: 外側が暗く内側が明るい (top/left)。bottom/right は逆。ridge はその反対
      const first = (style === 'groove') === outerFirst ? dark : light;
      const second = first === dark ? light : dark;
      bar(0, t / 2, outerFirst ? first : second);
      bar(t / 2, t / 2, outerFirst ? second : first);
      return;
    }
    case 'inset':
    case 'outset': {
      const darkSide = (style === 'inset') === outerFirst;
      bar(0, t, darkSide ? shade(s.color, DARK) : shade(s.color, 0.5));
      return;
    }
    default:
      bar(0, t, s.color);
  }
}

/**
 * 罫線の画像 (CSS Backgrounds 3 §6) を描く。(x, y) は border の箱の左上。
 *  - 罫線の画像の領域 (§6.4): border の箱を outset だけ外へ広げたもの
 *  - 切り分け (§6.2): 画像を上・右・下・左の slice の線で 9 つに分ける。slice は画像の大きさを超えない
 *  - 幅 (§6.3): 罫線の太さの倍数・長さ・領域の割合・auto (切り分けた画像の大きさ)。向かい合う幅の和が領域より大きければ、すべてを同じ比で縮める
 *  - 描き方 (§6.7): 角は角の領域にそのまま伸縮して描く。辺は、辺の幅 (罫線の画像の幅) に合わせて縦横の比を保って伸縮した画像を、
 *    border-image-repeat (§6.5) で並べる: stretch は辺いっぱいに伸ばす、repeat は中央からそのまま並べる (端は切る)、
 *    round は整数個に収まるよう伸縮する、space は整数個を、すき間を均等にして並べる。中 (fill のとき) は、上 (無ければ下) の辺と
 *    同じ比で横を、左 (無ければ右) の辺と同じ比で縦を伸縮して並べる
 * 画像の一部を描く命令は、描く範囲で切り抜き、画像の全体を、その一部が範囲に重なる位置と大きさで描く
 */
function paintBorderImage(a: Area, x: number, y: number, p: Painter) {
  const bi = a.borderImage!;
  const W = bi.width!;
  const H = bi.height!;
  const bw = [a.border.top?.width ?? 0, a.border.right?.width ?? 0, a.border.bottom?.width ?? 0, a.border.left?.width ?? 0];
  // 画像の座標は pt (画像本来の大きさ W × H)。slice の数は画像の画素 (CSS px) なので 0.75 倍
  const sl = bi.slice.map((v, k) => {
    const ref = k % 2 === 0 ? H : W;
    return Math.min(ref, Math.max(0, typeof v === 'number' ? v * 0.75 : (parseFloat(v) / 100) * ref));
  });
  const out = bi.outset.map((o, k) => Math.max(0, typeof o === 'number' ? o : o.mul * bw[k]));
  const ax = x - out[3];
  const ay = y - out[0];
  const aw = a.width + out[1] + out[3];
  const ah = a.height + out[0] + out[2];
  if (!(aw > 0) || !(ah > 0)) return;
  let w = bi.widths.map((v, k) => {
    const ref = k % 2 === 0 ? ah : aw;
    if (v === 'auto') return sl[k];
    if (typeof v === 'number') return Math.max(0, v);
    if (typeof v === 'string') return Math.max(0, (parseFloat(v) / 100) * ref);
    return Math.max(0, v.mul * bw[k]);
  });
  // 向かい合う幅の和が領域より大きければ、すべての幅を同じ比で縮める (§6.3)
  const f = Math.min(1, w[1] + w[3] > 0 ? aw / (w[1] + w[3]) : 1, w[0] + w[2] > 0 ? ah / (w[0] + w[2]) : 1);
  if (f < 1) w = w.map((v) => v * f);
  const [wt, wr, wb, wl] = w;
  const [st, sr, sb, sL] = sl;
  // SVG の画像も、切り分けた部分を縦と横で違う比で伸ばす (画像を本来の大きさで描いてから切り分けて伸ばすのと同じ。preserveAspectRatio で
  // 縦横の比を保たない: stretch)
  const tile = { type: 'image', src: bi.src, missing: false, x: 0, y: 0, width: W, height: H, margin: a.margin, padding: a.padding, border: {}, writingMode: a.writingMode, stretch: true } as ImageArea;
  /** 画像の一部 (sx, sy, sw, sh) を、範囲 (dx, dy, dw, dh) に伸縮して描く */
  const part = (sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) => {
    if (!(sw > 0 && sh > 0 && dw > 0 && dh > 0)) return;
    // 描画先が画像の一部を描けるなら、それで描く (部分の外の画素を混ぜない)
    if (p.drawImagePart?.({ ...tile }, { x: sx / W, y: sy / H, width: sw / W, height: sh / H }, { x: dx, y: dy, width: dw, height: dh })) return;
    const kx = dw / sw;
    const ky = dh / sh;
    p.clipRect({ x: dx, y: dy, width: dw, height: dh });
    p.drawImage({ ...tile, width: W * kx, height: H * ky }, dx - sx * kx, dy - sy * ky);
    p.restore();
  };
  /** 長さ len の範囲に、大きさ size の片を mode で並べたときの、片の大きさと始まりの位置 (§6.5) */
  const tiles = (mode: string, len: number, size: number): { size: number; at: number[] } => {
    if (!(len > 0) || !(size > 0) || mode === 'stretch') return { size: len, at: len > 0 ? [0] : [] };
    if (mode === 'round') {
      const n = Math.max(1, Math.round(len / size));
      return { size: len / n, at: Array.from({ length: n }, (_v, i) => (i * len) / n) };
    }
    if (mode === 'space') {
      const n = Math.floor(len / size + 1e-9);
      if (!n) return { size, at: [] };
      const gap = (len - n * size) / (n + 1);
      return { size, at: Array.from({ length: n }, (_v, i) => gap + i * (size + gap)) };
    }
    // repeat: 中央に 1 枚を置き、両側へ並べる (端の片は切る)
    const start = (len - size) / 2 - Math.ceil((len - size) / 2 / size) * size;
    const at: number[] = [];
    for (let t = start; t < len - 1e-9 && at.length < 10000; t += size) at.push(t);
    return { size, at };
  };
  /** 辺 (または中) を描く: 画像の部分 (sx, sy, sw, sh) を、範囲 (dx, dy, dw, dh) に、片の大きさ (tw, th) で並べる */
  // 横の並べ方は上・中・下に、縦の並べ方は左・中・右に当てる (§6.5)
  const edge = (sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number, tw: number, th: number, hm: string, vm: string) => {
    if (!(sw > 0 && sh > 0 && dw > 0 && dh > 0)) return;
    const hx = tiles(hm, dw, tw);
    const vy = tiles(vm, dh, th);
    if (!hx.at.length || !vy.at.length) return;
    p.clipRect({ x: dx, y: dy, width: dw, height: dh });
    for (const ty of vy.at) for (const tx of hx.at) part(sx, sy, sw, sh, dx + tx, dy + ty, hx.size, vy.size);
    p.restore();
  };
  const mw = W - sL - sr;
  const mh = H - st - sb;
  const iw = aw - wl - wr;
  const ih = ah - wt - wb;
  // 角
  part(0, 0, sL, st, ax, ay, wl, wt);
  part(W - sr, 0, sr, st, ax + aw - wr, ay, wr, wt);
  part(W - sr, H - sb, sr, sb, ax + aw - wr, ay + ah - wb, wr, wb);
  part(0, H - sb, sL, sb, ax, ay + ah - wb, wl, wb);
  // 辺: 辺の幅に合わせて、縦横の比を保って伸縮した片の大きさ
  const kTop = st > 0 ? wt / st : 0;
  const kBottom = sb > 0 ? wb / sb : 0;
  const kLeft = sL > 0 ? wl / sL : 0;
  const kRight = sr > 0 ? wr / sr : 0;
  const [rx, ry] = bi.repeat;
  edge(sL, 0, mw, st, ax + wl, ay, iw, wt, mw * kTop, wt, rx, 'stretch');
  edge(sL, H - sb, mw, sb, ax + wl, ay + ah - wb, iw, wb, mw * kBottom, wb, rx, 'stretch');
  edge(0, st, sL, mh, ax, ay + wt, wl, ih, wl, mh * kLeft, 'stretch', ry);
  edge(W - sr, st, sr, mh, ax + aw - wr, ay + wt, wr, ih, wr, mh * kRight, 'stretch', ry);
  // 中 (fill)。横は上 (無ければ下) の辺の比、縦は左 (無ければ右) の辺の比。どちらも無ければ伸縮しない
  if (bi.fill) {
    const kx = kTop || kBottom || 1;
    const ky = kLeft || kRight || 1;
    edge(sL, st, mw, mh, ax + wl, ay + wt, iw, ih, mw * kx, mh * ky, rx, ry);
  }
}

/** 内側の影 (box-shadow: inset) を、箱 a (左上 x・y、形 shape) の padding の箱の内側に描く */
function paintInsetShadows(a: Area, x: number, y: number, p: Painter, shape: ReturnType<typeof radiusShape>): void {
  const bt = a.border.top?.width ?? 0;
  const br = a.border.right?.width ?? 0;
  const bb = a.border.bottom?.width ?? 0;
  const bl = a.border.left?.width ?? 0;
  const pbx = x + bl;
  const pby = y + bt;
  const pbw = Math.max(a.width - bl - br, 0);
  const pbh = Math.max(a.height - bt - bb, 0);
  if (!a.boxShadow) return;
  for (const sh of [a.boxShadow].flat().reverse()) {
    if (!sh.inset || pbw <= 0 || pbh <= 0) continue;
    const std = (sh.blur ?? 0) / 2;
    const spread = sh.spread ?? 0;
    const op = sh.opacity ?? 1;
    const grows = std > 0 ? [2, 1.5, 1, 0.5, 0].map((k) => k * std) : [0];
    const cum = std > 0 ? [0.03, 0.08, 0.17, 0.32, 0.6].map((c) => c * op) : [op];
    const padBox = shape(pbx, pby, pbw, pbh, bt);
    p.clipPath(padBox);
    grows.forEach((g, k) => {
      const e = spread + g;
      const alpha = 1 - (1 - cum[k]) / (1 - (k ? cum[k - 1] : 0));
      const iw = pbw - 2 * e;
      const ih = pbh - 2 * e;
      if (iw <= 0 || ih <= 0) p.fillPath(padBox, sh.color, false, alpha);
      else p.fillPath([...padBox, ...shape(pbx + sh.dx + e, pby + sh.dy + e, iw, ih, bt + e)], sh.color, true, alpha);
    });
    p.restore();
  }
}

/** 字の影のぼかしを近似する、影の形を重ねる数 (ぼかしの無い影は 1 つ) */
const TEXT_SHADOW_SAMPLES = 24;
/** 黄金角 (ずらしの向きを、重ならないように回す) */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * 字の影 (CSS の text-shadow。CSS Text Decoration 3 §4): 行内の領域 a (中身の左上 cx・cy) の字の輪郭と、飾りの線 (背景の色で塗った細い箱) の形を、
 * 影ごとにずらして塗る。並びの先の影ほど上 (後に描く)。影は字の形で切り取らない (§4: 半透明の字の下に、影が透けて見える)。
 * ぼかし (box-shadow と同じく σ = ぼかしの幅 / 2。CSS Backgrounds 3 §6.1) は、影の形を、2 次の正規分布の位置 (原点からの距離はレイリー分布の
 * 等分の点、向きは黄金角で回す) に TEXT_SHADOW_SAMPLES 個ずらして、薄く重ねて近似する (重なった所が影の不透明度になる濃さ)。
 * 描画先によらず同じ図形で描くので、PDF にもベクターのまま入る
 */
function paintTextShadows(a: Area, cx: number, cy: number, p: Painter): void {
  const shapes: PathSeg[] = [];
  const add = (c: Area, x: number, y: number) => {
    if (c.type === 'glyph') {
      if (c.color !== 'transparent') shapes.push(...p.glyphOutline!(c, x + c.x, y + c.y));
    } else if (c.type === 'ruby') for (const g of [...c.base, ...c.ruby]) add(g, x + c.x, y + c.y);
    else if (c.type === 'tate-chu-yoko') for (const g of c.glyphs) add(g, x + c.x, y + c.y);
    else if (c.type === 'block' && c.backgroundColor && !c.children.length && c.width > 0 && c.height > 0) shapes.push(...roundRectPath(x + c.x, y + c.y, c.width, c.height, 0, 0));
  };
  for (const c of a.type === 'inline' ? a.children : []) add(c, cx, cy);
  if (!shapes.length) return;
  p.tag?.('decor');
  for (const sh of [...(a as InlineArea).textShadow!].reverse()) {
    const op = sh.opacity ?? 1;
    const std = (sh.blur ?? 0) / 2;
    if (!(std > 0)) {
      p.fillPath(transformSegs(shapes, [1, 0, 0, 1, sh.dx, sh.dy]), sh.color, false, op);
      continue;
    }
    // 描画先がガウスぼかしを持てば、それで塗る (PNG・Canvas・SVG)
    if (p.fillPathBlurred?.(transformSegs(shapes, [1, 0, 0, 1, sh.dx, sh.dy]), sh.color, op, std)) continue;
    // 重ねた数だけ塗った所 (広い字の中) の不透明度が op の 9 割になる、1 つの濃さ (細い字の線の影が、濃くなりすぎないように)
    const alpha = 1 - Math.pow(1 - 0.9 * Math.min(op, 1), 1 / TEXT_SHADOW_SAMPLES);
    const places = Array.from({ length: TEXT_SHADOW_SAMPLES }, (_, k) => {
      const r = std * Math.sqrt(-2 * Math.log(1 - (k + 0.5) / TEXT_SHADOW_SAMPLES));
      const t = k * GOLDEN_ANGLE;
      return [sh.dx + r * Math.cos(t), sh.dy + r * Math.sin(t), alpha] as const;
    });
    // 図形を 1 度だけ書いて置き直せる描画先 (PDF) は、そうする (字の多い段落で、輪郭を置く数だけ書かない)
    if (p.fillPathRepeated?.(shapes, sh.color, places)) continue;
    for (const [dx, dy] of places) p.fillPath(transformSegs(shapes, [1, 0, 0, 1, dx, dy]), sh.color, false, alpha);
  }
}

/** 外側の影 (box-shadow。inset でないもの) を、箱 a (左上 x・y、形 shape、角丸 rad) に描く */
function paintOuterShadows(a: Area, x: number, y: number, p: Painter, shape: ReturnType<typeof radiusShape>, rad: Area['borderRadius']): void {
  for (const sh of a.boxShadow ? [a.boxShadow].flat().reverse() : []) {
    if (sh.inset) continue; // 内側の影は背景の上に描く (下)
    {
      const std = (sh.blur ?? 0) / 2;
      const spread = sh.spread ?? 0;
      const op = sh.opacity ?? 1;
      const grows = std > 0 ? [2, 1.5, 1, 0.5, 0].map((k) => k * std) : [0];
      const cum = std > 0 ? [0.03, 0.08, 0.17, 0.32, 0.6].map((c) => c * op) : [op];
      grows.forEach((g, k) => {
        const e = spread + g;
        const alpha = 1 - (1 - cum[k]) / (1 - (k ? cum[k - 1] : 0));
        if (a.width + 2 * e <= 0 || a.height + 2 * e <= 0) return;
        // 角丸の無い箱の広がりは角を丸めない (CSS と同じ)。ぼかしの層は太らせた分だけ丸める
        const round = rad ? -e : -g;
        // 箱の内側には出さない。背景があれば隠れるので、くり抜かない (くり抜きの縁と箱の縁が重なって、細い線に見えるのを避ける)
        const outer = shape(x + sh.dx - e, y + sh.dy - e, a.width + 2 * e, a.height + 2 * e, round);
        if (a.backgroundColor && !/^#[0-9a-f]{8}$/i.test(a.backgroundColor)) p.fillPath(outer, sh.color, false, alpha);
        else {
          // 箱の外だけに塗る (CSS Backgrounds 3 §6.1: 外側の影は、箱の境界の箱の内側では切り取る): 影と箱を囲む矩形から箱を抜いた形で切り抜く
          const bx = Math.min(x, x + sh.dx - e) - 1;
          const by = Math.min(y, y + sh.dy - e) - 1;
          const bw = Math.max(x + a.width, x + sh.dx + a.width + e) + 1 - bx;
          const bh = Math.max(y + a.height, y + sh.dy + a.height + e) + 1 - by;
          p.clipPath([...roundRectPath(bx, by, bw, bh, 0, 0), ...shape(x, y, a.width, a.height)], true);
          p.fillPath(outer, sh.color, false, alpha);
          p.restore();
        }
      });
    }
  }
}

/**
 * 断片 a (左上 x・y) の影を、断片をつないだ箱 (a.slice) の影の、この断片の分として描く (CSS Backgrounds 3 §7.2: box-decoration-break: slice の
 * 箱の影は、分かれる前の箱に描いた影を、断片ごとに切り分けたもの)。切り分ける所は、断片の切れ目の側 (つないだ箱がその向きに続く側) だけ。
 * ほかの側は、影が箱の外に出る分 (ずらし・広がり・ぼかし) を含めて描く。draw は、つないだ箱の領域と左上を受けて影を描く
 */
function shadowSlice(a: Area, x: number, y: number, p: Painter, draw: (whole: Area, x: number, y: number) => void): void {
  const s = a.slice!;
  const reach = [a.boxShadow!].flat().reduce((m, sh) => Math.max(m, Math.abs(sh.dx) + Math.abs(sh.dy) + Math.abs(sh.spread ?? 0) + 2 * (sh.blur ?? 0)), 0) + 1;
  const cutL = s.x < -1e-6;
  const cutT = s.y < -1e-6;
  const cutR = s.x + s.width > a.width + 1e-6;
  const cutB = s.y + s.height > a.height + 1e-6;
  const x0 = cutL ? x : x - reach;
  const y0 = cutT ? y : y - reach;
  const x1 = cutR ? x + a.width : x + a.width + reach;
  const y1 = cutB ? y + a.height : y + a.height + reach;
  p.clipRect({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  draw(sliceWhole(a), x + s.x, y + s.y);
  p.restore();
}

/** 断片をつないだ仮の箱 (Area.slice) を、描くための領域にする (大きさと罫線を仮の箱のものにする) */
function sliceWhole(a: Area): Area {
  const s = a.slice!;
  return { ...a, width: s.width, height: s.height, border: s.border, slice: undefined } as Area;
}

/**
 * 背景画像。複数の背景 (CSS Backgrounds 3 §2.1) は、後ろの層 (under の後ろのもの) から順に描く (最初の画像がいちばん手前)
 */
function paintBackgroundImage(a: Area, x: number, y: number, p: Painter, textGlyphs?: readonly ClipGlyph[]) {
  const top = a.backgroundImage!;
  if (top.under) for (let k = top.under.length - 1; k >= 0; k--) paintBackgroundLayer(a, top.under[k] as NonNullable<Area['backgroundImage']>, x, y, p, textGlyphs);
  paintBackgroundLayer(a, top, x, y, p, textGlyphs);
}

/**
 * 背景画像 1 枚: 位置の基準の領域 (background-origin。無ければ padding の箱) に、位置と繰り返しの指定どおりに並べ、
 * 描く範囲 (background-clip。無ければ padding の箱) で切り抜く (CSS Backgrounds 3 §2.7・§2.8)。
 * 描く範囲が text なら、border の箱と、字の形 (textGlyphs) の重なりで切り抜く (CSS Backgrounds 4 §2.1)
 */
function paintBackgroundLayer(a: Area, layer: NonNullable<Area['backgroundImage']>, x: number, y: number, p: Painter, textGlyphs?: readonly ClipGlyph[]) {
  const bi = { ...layer };
  const toText = bi.clip === 'text';
  if (toText && (collecting || !textGlyphs?.length || !p.clipGlyphs)) return;
  const bl = a.border.left?.width ?? 0;
  const br = a.border.right?.width ?? 0;
  const bt = a.border.top?.width ?? 0;
  const bb = a.border.bottom?.width ?? 0;
  /** 箱の領域: border の箱 (0)・padding の箱 (1)・内容の箱 (2) */
  const boxOf = (k: 0 | 1 | 2): Rect => {
    const l = (k >= 1 ? bl : 0) + (k >= 2 ? a.padding.left : 0);
    const t = (k >= 1 ? bt : 0) + (k >= 2 ? a.padding.top : 0);
    const r = (k >= 1 ? br : 0) + (k >= 2 ? a.padding.right : 0);
    const b = (k >= 1 ? bb : 0) + (k >= 2 ? a.padding.bottom : 0);
    return { x: x + l, y: y + t, width: Math.max(a.width - l - r, 0), height: Math.max(a.height - t - b, 0) };
  };
  const posK = bi.origin === 'border-box' ? 0 : bi.origin === 'content-box' ? 2 : 1;
  const clipK = bi.clip === 'border-box' || bi.clip === 'text' ? 0 : bi.clip === 'content-box' ? 2 : 1;
  // ページに固定する背景 (background-attachment: fixed。CSS Backgrounds 3 §2.5: ページの媒体では、背景をページボックスに固定する):
  // 位置と大きさの基準の領域を、いま描いている用紙のページボックス (仕上がりの領域。@page の背景の fixed と同じ基準。CSS Paged Media 3 §3.1)
  // にし、描く範囲 (background-clip) は箱のまま。ページをまたぐ箱は、ページごとに、そのページのボックスに対して置く
  const fixed = bi.attachment === 'fixed' && !!fixedBox;
  const posR = fixed ? fixedBox! : boxOf(posK);
  if (fixed && (bi.widthPct !== undefined || bi.heightPct !== undefined)) {
    // 百分率の大きさは、ページボックスに対して (組版は、箱に対して決めずに残している。layoutEngine.ts の areaBackground)
    const ar = bi.aspect && bi.aspect > 0 ? bi.aspect : bi.width / bi.height || 1;
    let w = bi.widthPct !== undefined ? posR.width * bi.widthPct + (bi.widthOffset ?? 0) : bi.width;
    let h = bi.heightPct !== undefined ? posR.height * bi.heightPct + (bi.heightOffset ?? 0) : bi.height;
    if (bi.pctAuto === 'height') h = w / ar;
    else if (bi.pctAuto === 'width') w = h * ar;
    bi.width = Math.max(w, 0);
    bi.height = Math.max(h, 0);
  }
  const clip0 = boxOf(clipK);
  const W0 = posR.width;
  const H0 = posR.height;
  if (W0 <= 0 || H0 <= 0 || clip0.width <= 0 || clip0.height <= 0) return;
  // 紙の端に接する箱は、切り抜きと繰り返しの範囲を端の外へ少し伸ばす (端の画素が薄く見えないように)。
  // cover の画像は、伸ばした範囲を覆う大きさ・位置にする
  const clipR = snapToEdge(clip0);
  const cover = bi.size === 'cover';
  const posS = cover ? snapToEdge(posR) : posR;
  const bx = posS.x;
  const by = posS.y;
  const W = posS.width;
  const H = posS.height;
  const pos = (v: unknown, room: number) => {
    if (typeof v === 'number') return v;
    if (v === 'center') return room / 2;
    if (v === 'right' || v === 'bottom') return room;
    if (typeof v === 'string' && v.endsWith('%')) return (room * parseFloat(v)) / 100;
    return 0;
  };
  // background-size: cover / contain は、箱の大きさに合わせて縮尺する (画像本来の縦横比を保つ)
  if (bi.size) {
    const s = (bi.size === 'cover' ? Math.max : Math.min)(W / bi.width, H / bi.height);
    bi.width *= s;
    bi.height *= s;
  }
  // 大きさの無い (0・NaN・Infinity) タイルは描けない (壊れた画像で 0 除算のループにしない)
  if (!(bi.width > 0) || !(bi.height > 0) || !Number.isFinite(bi.width) || !Number.isFinite(bi.height)) return;
  // 百分率と長さの和 (calc(50% + 10px)) は、百分率の位置に長さ (xOffset・yOffset) を足す
  const ox = bi.xFromEnd && typeof bi.x === 'number' ? W - bi.width - bi.x : pos(bi.x, W - bi.width) + (bi.xOffset ?? 0);
  const oy = bi.yFromEnd && typeof bi.y === 'number' ? H - bi.height - bi.y : pos(bi.y, H - bi.height) + (bi.yOffset ?? 0);
  const rx = bi.repeat === undefined || bi.repeat === 'repeat' || bi.repeat === 'repeat-x';
  const ry = bi.repeat === undefined || bi.repeat === 'repeat' || bi.repeat === 'repeat-y';
  // 並べる範囲 (位置の基準の領域の左上から): 描く範囲が基準の領域と違うとき (origin・clip の指定) は、描く範囲を覆うまで並べる
  const same = posK === 1 && clipK === 1 && !fixed;
  const minX = same ? 0 : clip0.x - bx;
  const minY = same ? 0 : clip0.y - by;
  const maxX = same ? W : clip0.x + clip0.width - bx;
  const maxY = same ? H : clip0.y + clip0.height - by;
  // (1e-9: 描く範囲と基準の領域の端が同じとき、丸めの誤差で 1 枚余分に手前から並べない)
  const startX = rx ? ox - Math.ceil((ox - minX) / bi.width - 1e-9) * bi.width : ox;
  const startY = ry ? oy - Math.ceil((oy - minY) / bi.height - 1e-9) * bi.height : oy;
  const tile = {
    type: 'image',
    src: bi.src,
    missing: false,
    x: 0,
    y: 0,
    width: bi.width,
    height: bi.height,
    margin: a.margin,
    padding: a.padding,
    border: {},
    writingMode: a.writingMode,
    ...(bi.rendering ? { rendering: bi.rendering } : {}),
    ...(bi.imageOrientation ? { imageOrientation: bi.imageOrientation } : {}),
    ...(bi.stretch ? { stretch: true } : {}),
  } as ImageArea;
  // 角丸の箱の背景画像は、描く範囲の箱の角丸 (padding の箱なら、外側の半径 − 罫線の太さ) で切り抜く (CSS Backgrounds 3 §4.2・§4.3)
  if (a.borderRadius) p.clipPath(radiusShape(a.borderRadius, a.width, a.height)(clipR.x, clipR.y, clipR.width, clipR.height, clipK === 0 ? 0 : clipK === 1 ? bt : bt + a.padding.top));
  else p.clipRect(clipR);
  if (toText) p.clipGlyphs!(textGlyphs!);
  const done = () => {
    if (toText) p.restore();
    p.restore();
  };
  // 繰り返す方向だけ箱いっぱいに、繰り返さない方向は 1 枚の幅だけの範囲を、1 つの模様で埋める (タイルの数だけ命令を出さない)
  const region: Rect = { x: rx ? clipR.x : bx + startX, y: ry ? clipR.y : by + startY, width: rx ? clipR.width : bi.width, height: ry ? clipR.height : bi.height };
  // 向きを変えて描く画像 (EXIF の向きのある画像) は、1 枚ずつ回して描く (描画先の模様は、画像を元の画素のまま繰り返す)
  if ((rx || ry) && !needsTurn(p, tile) && p.drawImageTiled?.(tile, bx + startX, by + startY, region)) {
    done();
    return;
  }
  for (let ty = startY; ty < maxY - 1e-6; ty += bi.height) {
    for (let tx = startX; tx < maxX - 1e-6; tx += bi.width) {
      drawImageOriented(p, tile, bx + tx, by + ty);
      if (!rx) break;
    }
    if (!ry) break;
  }
  done();
}

/**
 * PDF の画像を仮の枠で描いた知らせ (画面・SVG・PNG。PDF の画像は PDF の出力だけが描く: design/pdf-as-image.md の 3 節)。
 * output は描いた出力 (screen・SVG・PNG)
 */
export const pdfPlaceholderDiagnostic = (src: string, output: 'screen' | 'SVG' | 'PNG'): Diagnostic =>
  diag(
    'image/pdf-placeholder',
    msg(
      `PDF の画像 ${src.slice(0, 200)} は PDF の出力でだけ描画できるので、この出力 (${output === 'screen' ? '画面' : output}) ではプレースホルダーで描画します`,
      `PDF image ${src.slice(0, 200)} can be drawn only in PDF output, so a placeholder frame is drawn in this output (${output})`,
    ),
    { src: src.slice(0, 200), output },
  );
