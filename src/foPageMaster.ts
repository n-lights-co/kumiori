/**
 * foPageMaster — XSL-FO の fo:simple-page-master の読み取り: ページの大きさ・余白、リージョン (before・after・start・end・body) の矩形と
 * 背景・罫線・書字方向、段組、アンテナハウス拡張のトンボ (axf:printer-marks など)。
 * 属性・長さ・色・罫線の読み方は Importer (xslfoImport.ts) のものを FoPageHost として借りる。処理は Importer にあったものをそのまま移した
 */
import type { BackgroundImage, BorderInput, BorderSide, PageMaster, Rotation, WritingMode } from './types';
import { PT_PER_MM } from './units';
import { normBorder } from './geometry';
import type { XEl } from './foDom';
import { WS_INITIAL, type Ctx } from './foContext';
import { msg } from './messages';
import { trimXml } from './whitespace';

/** 値が無い (undefined・null) ときは undefined、あれば XML の空白を前後から除く (無いこともある属性・プロパティの値に使う) */
const trimXmlOpt = (s: string | null | undefined): string | undefined => (s == null ? undefined : trimXml(s));

export interface RegionProps {
  wm?: WritingMode;
  ro: Rotation;
  align?: string;
  /** overflow="hidden" 等: リージョンからはみ出した内容を切り抜く */
  clip?: boolean;
}
/** リージョンの矩形。side は、どのリージョンか (before・after・start・end) */
export type RegionRect = { x: number; y: number; w: number; h: number; side?: 'before' | 'after' | 'start' | 'end' } & Partial<RegionProps>;

/** リージョンの背景 (色・画像) */
export interface RegionBg {
  x: number;
  y: number;
  w: number;
  h: number;
  color?: string;
  image?: BackgroundImage;
  border?: BorderInput;
}

export interface MasterInfo {
  name: string;
  regionBgs: RegionBg[];
  master: PageMaster;
  regionRects: Map<string, RegionRect>;
  bodyOrigin: { x: number; y: number };
  bodySize: { w: number; h: number };
  bodyWm?: WritingMode;
  /** region-body (またはページ) の writing-mode の値そのもの (裏返しの値 bt-lr・lr-bt などを見る) */
  bodyWmAttr?: string;
  /** region-body (またはページ) が rl-tb */
  bodyRtl?: boolean;
  bodyName: string;
  /** region-body の axf:footnote-stacking (アンテナハウスの拡張。脚注の並べ方。page-sequence に書いていなければ、これを使う) */
  footnoteStacking?: string;
  pageW: number;
  pageH: number;
  /**
   * すべての fo:region-body の名前・矩形 (pt。ページの左上から)・段の数・段の間隔 (pt)。
   * fo:flow-map で 2 つ以上の領域をつないで流すとき (PageMaster.bodyChain) に使う
   */
  bodyRects?: Array<{ name: string; x: number; y: number; w: number; h: number; columns: number; gap?: number; /** 書字方向と reference-orientation (向きの違う領域のつなぎを見つける) */ orient: string; /** 見開きのページマスターの、左 (0)・右 (1) のページ */ side?: 0 | 1 }>;
  /** page-width・page-height が indefinite (XSL 1.1 §7.27.15・§7.27.13: 大きさを中身で決める)。media-usage が bounded-in-one-dimension のときに使う */
  indefinite?: { width?: true; height?: true };
  /** page-width・page-height を書いた (auto でない) か (§7.27.11 の bounded-in-one-dimension: どちらか一方だけを書く) */
  specified: { width: boolean; height: boolean };
  /**
   * 見開きのページマスター (axf:spread-page-master。readSpreadMaster)。leftW は左のページの幅 (pt)。rightRegions は右のページの柱などの
   * 領域 (region-before など。仮のページの座標)。regionRects は左のページの領域と、またがる領域 (axf:spread-region)。
   * bodyRects の side は、その region-body が左 (0)・右 (1) のどちらのページのものか
   */
  spread?: { leftW: number; rightRegions: Map<string, RegionRect>; spreadRegions: Set<string> };
}

/** ページマスターの読み取りが Importer から借りる読み方 (属性・長さ・色・罫線・背景画像など) と設定 */
export interface FoPageHost {
  /** 仕上がり・塗り足し・トンボ (FO に無い印刷設定) */
  readonly opts: { bleedMm?: number; trimMarks?: boolean };
  /** XSL-FO 1.1 の初期値どおりに組む (アンテナハウス互換の既定を使わない) */
  readonly spec: boolean;
  /** font-size=medium の大きさ (pt) */
  readonly defaultFontSize: number;
  attr(n: XEl, k: string): string | undefined;
  els(n: XEl): XEl[];
  name(n: XEl): string;
  len(v: string | undefined, fs: number, pct?: number, lh?: number): number | undefined;
  color(v: string | undefined): string | undefined;
  miss(what: string, n?: number): void;
  posInt(v: string | undefined): number;
  box4(el: XEl, k: string): string[] | undefined;
  wmOf(v: string): WritingMode | undefined;
  phys(rel: 'before' | 'after' | 'start' | 'end', wm: WritingMode, rtl?: boolean): 'top' | 'right' | 'bottom' | 'left';
  border(el: XEl, ctx: Ctx): Partial<Record<'top' | 'right' | 'bottom' | 'left', BorderSide>> | undefined;
  columnRule(el: XEl, fs: number): BorderSide | undefined;
  backgroundImage(el: XEl, ctx: Ctx, prefix?: string): BackgroundImage | undefined;
  refOrientation(el: XEl): Rotation;
}

/** page-width・page-height が auto (初期値) のときの用紙の大きさ (pt。A4 縦) */
export const DEFAULT_PAGE_WIDTH = 595.28;
export const DEFAULT_PAGE_HEIGHT = 841.89;

/** fo:simple-page-master を読む。root・lms (fo:root・fo:layout-master-set) は、継承される font-size (em の基準) のため */
export function readPageMaster(fo: FoPageHost, m: XEl, root?: XEl, lms?: XEl): MasterInfo {
  const name = fo.attr(m, 'master-name') ?? 'master';
  // em の基準: font-size は継承される (fo:root → layout-master-set → simple-page-master)
  const fsOf = (el: XEl | null | undefined, base: number): number => {
    const v = el ? fo.attr(el, 'font-size') : undefined;
    if (!v) return base;
    const pct = /^([\d.]+)%$/.exec(trimXml(v));
    return pct ? (base * parseFloat(pct[1])) / 100 : (fo.len(v, base) ?? base);
  };
  const fs = fsOf(m, fsOf(lms, fsOf(root, fo.defaultFontSize)));
  // page-width・page-height (XSL 1.1 §7.27.15・§7.27.13) は用紙の大きさなので、1pt 未満の長さは組めない。読めない値と同じく、
  // 既定の大きさ (auto: §7.27.13 の「UA が決める」大きさ) にして知らせる (前は、負の幅のまま組み、SVG・PNG の書き出しが負の大きさになっていた)
  const indefinite: { width?: true; height?: true } = {};
  const pageLen = (k: 'page-width' | 'page-height', dflt: number) => {
    // indefinite: 中身で決める (bounded-in-one-dimension のときだけ。組版の前に、既定の大きさで組んで測る: LayoutEngine の fitBoundedPages)
    if (trimXmlOpt(fo.attr(m, k)) === 'indefinite') {
      indefinite[k === 'page-width' ? 'width' : 'height'] = true;
      return dflt;
    }
    const v = fo.len(fo.attr(m, k), fs);
    if (v === undefined) return dflt;
    if (v >= 1 && Number.isFinite(v)) return v;
    fo.miss(`${k}:${(fo.attr(m, k) ?? '').slice(0, 20)}`);
    return dflt;
  };
  const isSet = (k: string) => {
    const v = trimXmlOpt(fo.attr(m, k));
    return v !== undefined && v !== 'auto' && v !== 'indefinite';
  };
  const W = pageLen('page-width', DEFAULT_PAGE_WIDTH);
  const H = pageLen('page-height', DEFAULT_PAGE_HEIGHT);
  // margin の略記は 1〜4 値 (上 右 下 左)
  const side4 = (el: XEl, p: string) => fo.box4(el, 'margin')?.[['top', 'right', 'bottom', 'left'].indexOf(p)];
  // margin の百分率は、包含ブロックの幅に対する割合 (simple-page-master はページの幅)
  const box = (p: string, rel: string) => fo.len(fo.attr(m, `margin-${p}`) ?? fo.attr(m, `margin-${rel}`) ?? side4(m, p), fs, W) ?? 0;
  const mt = box('top', 'before');
  const mb = box('bottom', 'after');
  const ml = box('left', 'start');
  const mr = box('right', 'end');
  const regions: Record<string, { name: string; extent: number }> = {};
  const regionBg: Record<string, string | undefined> = {};
  const regionBorder: Record<string, BorderInput | undefined> = {};
  const regionImg: Record<string, BackgroundImage | undefined> = {};
  const regionProps: Record<string, RegionProps> = {};
  let body = { top: 0, right: 0, bottom: 0, left: 0 };
  let bodyWm: WritingMode | undefined;
  let bodyRtl = false;
  let bodyWmAttr: string | undefined;
  let columns = 1;
  let sideNotes = false;
  let footStacking: string | undefined;
  let columnGapPt: number | undefined;
  let footPos: 'page' | 'column' = 'page';
  let colFill = false;
  let colRule: BorderSide | undefined;
  let bodyRo: Rotation = 0;
  let bodyName = 'xsl-region-body';
  /** すべての fo:region-body (XSL 1.1 §6.4.13 は 1 つ以上と書く。region-name で分ける) の矩形 (pt。ページの左上から) と段組 */
  const bodyRects: NonNullable<MasterInfo['bodyRects']> = [];
  const bodyBgs: RegionBg[] = [];
  for (const r of fo.els(m)) {
    const n = fo.name(r);
    if (n === 'region-body') {
      // region-body の margin の百分率は、ページの余白の内側 (page-reference-area) の幅に対する割合
      const p = (s: string, rel: string) => fo.len(fo.attr(r, `margin-${s}`) ?? fo.attr(r, `margin-${rel}`) ?? side4(r, s), fs, W - ml - mr) ?? 0;
      body = { top: p('top', 'before'), right: p('right', 'end'), bottom: p('bottom', 'after'), left: p('left', 'start') };
      const wm = fo.attr(r, 'writing-mode') ?? fo.attr(m, 'writing-mode');
      // 2 つ目からの region-body の書字方向・回転は、本文の向きにしない (つないだ領域は、最初の領域の向きで組む。design/region-chaining.md)
      const firstBody = !bodyRects.length;
      if (firstBody) {
        if (wm) bodyWm = fo.wmOf(wm);
        bodyWmAttr = wm;
        bodyRtl = wm === 'rl-tb' || wm === 'rl' || wm === 'rl-bt';
      }
      columns = fo.posInt(fo.attr(r, 'column-count')) || 1;
      // column-gap は符号の無い長さ。負の値は 0pt にする (XSL 1.1 §7.27.3)
      const gapR = fo.len(fo.attr(r, 'column-gap'), fs);
      columnGapPt = gapR === undefined ? undefined : Math.max(gapR, 0);
      if (fo.attr(r, 'axf:footnote-position') === 'column') footPos = 'column';
      if (fo.attr(r, 'axf:footnote-position') === 'outside') sideNotes = true;
      footStacking = trimXmlOpt(fo.attr(r, 'axf:footnote-stacking'));
      // 末尾の段の釣り合わせ (アンテナハウスの拡張 axf:column-fill。値は CSS Multi-column 1 §7.1 の column-fill と同じ)。
      // 接頭辞の無い column-fill は XSL 1.1 に無い名前だが、互換の指定に関わらず読む (CLAUDE.md の「接頭辞の無い名前の拡張は互換の指定のときだけ」の例外)。
      // 最初の公開から対応仕様説明書 (docs/conformance/fo の region-body の段組) と開発の計画の表に、どのモードでも効く書き方として書いてきたため
      if ((fo.attr(r, 'axf:column-fill') ?? fo.attr(r, 'column-fill')) === 'balance') colFill = true;
      colRule = fo.columnRule(r, fs);
      // 互換モード: 段罫が段の間隔より太ければ、段の間隔に段罫の太さを足す (例: 段罫 0.25in なら、
      // 段の間は column-gap の既定 12pt と段罫の太さの和。column-gap="20mm" と段罫 thick なら、段の間は 20mm のまま)
      if (!fo.spec && colRule && columns > 1 && colRule.width > (columnGapPt ?? 12)) columnGapPt = (columnGapPt ?? 12) + colRule.width;
      bodyName = fo.attr(r, 'region-name') ?? bodyName;
      regionBg.body = fo.color(fo.attr(r, 'background-color') ?? fo.attr(r, 'axf:background-color'));
      regionBorder.body = regionBorderOf(fo, r, fs);
      regionImg.body = fo.backgroundImage(r, { fontSize: fs } as Ctx);
      const ro = fo.refOrientation(r);
      if (firstBody) bodyRo = ro;
      // region-body の背景 (2 つ以上の region-body なら、それぞれの矩形に)
      const rbBg = fo.color(fo.attr(r, 'background-color') ?? fo.attr(r, 'axf:background-color'));
      const rbImg = fo.backgroundImage(r, { fontSize: fs } as Ctx);
      const rbBorder = regionBorderOf(fo, r, fs);
      if (rbBg || rbImg || rbBorder) bodyBgs.push({ x: ml + body.left, y: mt + body.top, w: W - ml - mr - body.left - body.right, h: H - mt - mb - body.top - body.bottom, color: rbBg, image: rbImg, border: rbBorder });
      bodyRects.push({
        name: fo.attr(r, 'region-name') ?? 'xsl-region-body',
        x: ml + body.left,
        y: mt + body.top,
        w: Math.max(W - ml - mr - body.left - body.right, 0),
        h: Math.max(H - mt - mb - body.top - body.bottom, 0),
        columns,
        ...(columnGapPt !== undefined ? { gap: columnGapPt } : {}),
        orient: `${wm ? (fo.wmOf(wm) ?? '') : ''}|${ro}`,
      });
    } else if (n.startsWith('region-')) {
      const rn = n.slice('region-'.length);
      // extent の百分率は、ページの block 方向 (before・after) または inline 方向 (start・end) の寸法に対する割合。負の値は 0 (§7.27.4)
      const pageWmR = fo.wmOf(fo.attr(m, 'writing-mode') ?? '') ?? 'horizontal-tb';
      const blockSide = rn === 'before' || rn === 'after';
      const extBase = (pageWmR === 'horizontal-tb') === blockSide ? H : W;
      regions[rn] = { name: fo.attr(r, 'region-name') ?? `xsl-region-${rn}`, extent: Math.max(fo.len(fo.attr(r, 'extent'), fs, extBase) ?? 0, 0) };
      regionBg[rn] = fo.color(fo.attr(r, 'background-color') ?? fo.attr(r, 'axf:background-color'));
      regionBorder[rn] = regionBorderOf(fo, r, fs);
      regionImg[rn] = fo.backgroundImage(r, { fontSize: fs } as Ctx);
      regionProps[rn] = { wm: fo.wmOf(fo.attr(r, 'writing-mode') ?? ''), ro: fo.refOrientation(r), align: fo.attr(r, 'display-align'), clip: ['hidden', 'scroll', 'error-if-overflow'].includes(fo.attr(r, 'overflow') ?? '') };
    }
  }
  // アンテナハウス互換: リージョンの枠線 (regionBorderOf。互換モードだけ) は、リージョンの内側に描き、中身はその内側に置く
  // (thin の枠なら中身が 1pt、medium の枠なら中身が 3pt 内側)
  const bwOf = (k: string) => {
    const b = normBorder(regionBorder[k]);
    const w = (s: BorderSide | undefined) => (s && s.width > 0 ? s.width : 0);
    return { top: w(b.top), right: w(b.right), bottom: w(b.bottom), left: w(b.left) };
  };
  const bb = bwOf('body');
  const pmBg = fo.spec ? undefined : fo.backgroundImage(m, { fontSize: fs } as Ctx);
  const pm: PageMaster = {
    width: W / PT_PER_MM,
    height: H / PT_PER_MM,
    bleed: fo.opts.bleedMm ?? 0,
    trimMarks: fo.opts.trimMarks ?? false,
    trimMarkMargin: 10,
    ...printerMarks(fo, m, fs),
    ...(bodyRo ? { bodyRotation: bodyRo } : {}),
    ...(columns > 1 ? { columns: { count: columns, ...(columnGapPt !== undefined ? { gap: columnGapPt / PT_PER_MM } : {}), ...(footPos === 'column' ? { footnotePosition: 'column' as const } : {}), ...(colRule ? { rule: colRule } : {}), ...(colFill ? { fill: 'balance' as const } : {}) } } : {}),
    // fo:simple-page-master の背景 (background-color・background-image・-repeat・-position): 背景の性質は fo:simple-page-master には
    // 当たらない (XSL 1.1 §6.4.13 の性質の一覧に無い)。アンテナハウスの拡張 (ページの背景。https://www.antenna.co.jp/AHF/help/ja/ahf-ext.html の
    // 「背景の拡張」) で、接頭辞の無い名前なので、互換モードのときだけ読む。仕様モードでは読まず、読み込みの報告に出る (読まなかった属性)。
    // 名前に接頭辞の付いた axf:background-color は、作成者が拡張と分かって書いたものなので、どのモードでも読む
    backgroundColor: fo.color(fo.attr(m, 'axf:background-color') ?? (fo.spec ? undefined : fo.attr(m, 'background-color'))),
    ...(!fo.spec && pmBg ? { backgroundImage: pmBg } : {}),
    margins: {
      top: (mt + body.top + bb.top) / PT_PER_MM,
      right: (mr + body.right + bb.right) / PT_PER_MM,
      bottom: (mb + body.bottom + bb.bottom) / PT_PER_MM,
      left: (ml + body.left + bb.left) / PT_PER_MM,
    },
  };
  // 各リージョンの矩形 (ページ原点基準 pt)。
  // precedence (before / after の属性、既定 false): false のとき before / after は start / end の間に収まり、
  // start / end が上下端まで通る。true なら before / after が全幅になり、start / end はその間に収まる。
  const ext = (k: 'before' | 'after' | 'start' | 'end') => regions[k]?.extent ?? 0;
  const prec = (k: 'before' | 'after') => {
    const el = fo.els(m).find((r) => fo.name(r) === `region-${k}`);
    return !!el && fo.attr(el, 'precedence') === 'true';
  };
  // リージョンは、ページ (simple-page-master) の書字方向で決まる before / after / start / end の辺に置く (§6.4.15-18)。
  // lr-tb なら before = 上・start = 左、tb-rl なら before = 右・start = 上、tb-lr なら before = 左・start = 上
  const pageWm = fo.wmOf(fo.attr(m, 'writing-mode') ?? '') ?? 'horizontal-tb';
  const pageWmAttr = fo.attr(m, 'writing-mode');
  const edgeOf = (k: 'before' | 'after' | 'start' | 'end') => fo.phys(k, pageWm, pageWmAttr === 'rl-tb' || pageWmAttr === 'rl');
  const regionOn = (side: 'top' | 'right' | 'bottom' | 'left') => (['before', 'after', 'start', 'end'] as const).find((k) => edgeOf(k) === side)!;
  const inner = { x: ml, y: mt, w: W - ml - mr, h: H - mt - mb };
  /** 隣の辺のリージョンが、この角を取るか (before / after は precedence=true のとき角を取る。start / end はその逆) */
  const cut = (k: 'before' | 'after' | 'start' | 'end', side: 'top' | 'right' | 'bottom' | 'left') => {
    const other = regionOn(side);
    const otherIsBA = other === 'before' || other === 'after';
    const meIsBA = k === 'before' || k === 'after';
    if (meIsBA === otherIsBA) return 0;
    if (meIsBA) return prec(k as 'before' | 'after') ? 0 : ext(other);
    return prec(other as 'before' | 'after') ? ext(other) : 0;
  };
  const rectOf = (k: 'before' | 'after' | 'start' | 'end') => {
    const side = edgeOf(k);
    const t = ext(k);
    if (side === 'top' || side === 'bottom') {
      const l = cut(k, 'left');
      const r = cut(k, 'right');
      return { x: inner.x + l, y: side === 'top' ? inner.y : inner.y + inner.h - t, w: inner.w - l - r, h: t };
    }
    const tp = cut(k, 'top');
    const bt = cut(k, 'bottom');
    return { x: side === 'left' ? inner.x : inner.x + inner.w - t, y: inner.y + tp, w: t, h: inner.h - tp - bt };
  };
  const rect = { before: rectOf('before'), after: rectOf('after'), start: rectOf('start'), end: rectOf('end') };
  // 傍注 (axf:footnote-position="outside"): 横書きのページの region-start (左)・region-end (右) を、傍注の領域にする
  // (奇数ページは region-end、偶数ページは region-start の幅いっぱいに、参照する行の高さから置く)
  if (sideNotes && pageWm === 'horizontal-tb') {
    const bodyX = ml + body.left + bb.left;
    const side = (k: 'start' | 'end') => (regions[k] && rect[k].w > 0 ? { x: (rect[k].x - bodyX) / PT_PER_MM, width: rect[k].w / PT_PER_MM } : undefined);
    const st = side('start');
    const en = side('end');
    if (st || en) pm.sideNotes = { ...(st ? { start: st } : {}), ...(en ? { end: en } : {}) };
  }
  // リージョンの書字方向の既定は、ページの書字方向 (writing-mode は継承される)
  for (const k of ['before', 'after', 'start', 'end'] as const) if (regionProps[k] && !regionProps[k].wm && pageWm !== 'horizontal-tb') regionProps[k].wm = pageWm;
  const byName = new Map<string, RegionRect>();
  for (const k of ['before', 'after', 'start', 'end'] as const) {
    const nm = regions[k]?.name ?? `xsl-region-${k}`;
    const w = bwOf(k);
    const r = rect[k];
    const inset = { x: r.x + w.left, y: r.y + w.top, w: Math.max(0, r.w - w.left - w.right), h: Math.max(0, r.h - w.top - w.bottom) };
    byName.set(nm, { ...inset, side: k, ...(regionProps[k] ?? { ro: 0 as Rotation }) });
  }
  // 背景色を持つリージョン (本文の背面に敷く)
  const bgs: RegionBg[] = [];
  for (const k of ['before', 'after', 'start', 'end'] as const) {
    if ((regionBg[k] || regionImg[k] || regionBorder[k]) && rect[k].w > 0 && rect[k].h > 0) bgs.push({ ...rect[k], color: regionBg[k], image: regionImg[k], border: regionBorder[k] });
  }
  if (bodyRects.length > 1) bgs.push(...bodyBgs);
  else if (regionBg.body || regionImg.body || regionBorder.body) {
    bgs.push({ x: ml + body.left, y: mt + body.top, w: W - ml - mr - body.left - body.right, h: H - mt - mb - body.top - body.bottom, color: regionBg.body, image: regionImg.body, border: regionBorder.body });
  }
  return {
    name,
    master: pm,
    regionBgs: bgs,
    regionRects: byName,
    bodyOrigin: { x: ml + body.left + bb.left, y: mt + body.top + bb.top },
    bodySize: { w: W - ml - mr - body.left - body.right - bb.left - bb.right, h: H - mt - mb - body.top - body.bottom - bb.top - bb.bottom },
    bodyWm,
    bodyWmAttr,
    bodyRtl,
    bodyName,
    ...(bodyRects.length ? { bodyRects } : {}),
    ...(footStacking ? { footnoteStacking: footStacking } : {}),
    pageW: W,
    pageH: H,
    ...(indefinite.width || indefinite.height ? { indefinite } : {}),
    specified: { width: isSet('page-width'), height: isSet('page-height') },
  };
}

/**
 * 見開きのページマスター (アンテナハウスの拡張 axf:spread-page-master と、子の axf:spread-region) を、左右のページを並べた 1 枚の仮のページの
 * マスターにする。製品の公開の説明 (ahf-spread.html) と見本 (axf-spread-page-1・-2) で確かめた動き (自分の言葉で):
 * - axf:left-page-master-reference・axf:right-page-master-reference は、左右のページの fo:simple-page-master の名前。仮のページの幅は左右の和、
 *   高さは左のページのもの。左右のページの領域 (region-body・region-before など) は、それぞれのページの位置に置く (右は左の幅だけ右へずらす)。
 * - axf:spread-region は、左右のページにまたがる 1 つの領域。margin (と width・height) は見開きの全体に対する位置で、region-name の流れを置く。
 *   罫線・padding・背景・reference-orientation・writing-mode を持つ。
 * - またがる領域が region-body に重なるときは、region-body を、重ならない所のいちばん広い矩形に縮め、覆い尽くすときは外す。
 * - axf:spread-page-master 自身の背景 (background-color・background-image など) は、見開きの全体に 1 つ。
 * left・right が見つからなければ undefined (呼ぶ側が知らせる)
 */
export function readSpreadMaster(fo: FoPageHost, m: XEl, masters: ReadonlyMap<string, MasterInfo>): MasterInfo | undefined {
  const name = fo.attr(m, 'master-name') ?? 'master';
  const L = masters.get(fo.attr(m, 'axf:left-page-master-reference') ?? '');
  const R = masters.get(fo.attr(m, 'axf:right-page-master-reference') ?? '');
  if (!L || !R || L.spread || R.spread) return undefined;
  const fs = fo.defaultFontSize;
  const W = L.pageW + R.pageW;
  const H = L.pageH;
  const dx = L.pageW;
  // またがる領域 (pt。仮のページの左上から)。margin の百分率は、見開きの全体の幅に対する割合
  const spreadRegions = new Map<string, RegionRect>();
  const spreadBoxes: Array<{ x: number; y: number; w: number; h: number }> = [];
  const bgs: RegionBg[] = [];
  for (const r of fo.els(m)) {
    if (fo.name(r) !== 'spread-region') continue;
    const side4 = (k: string, i: number) => fo.box4(r, k)?.[i];
    const mg = (p: string, rel: string, i: number) => fo.len(fo.attr(r, `margin-${p}`) ?? fo.attr(r, `margin-${rel}`) ?? side4('margin', i), fs, W) ?? 0;
    const top = mg('top', 'before', 0);
    const right = mg('right', 'end', 1);
    const bottom = mg('bottom', 'after', 2);
    const left = mg('left', 'start', 3);
    const wv = fo.len(fo.attr(r, 'width'), fs, W);
    const hv = fo.len(fo.attr(r, 'height'), fs, H);
    const box = { x: left, y: top, w: Math.max(wv ?? W - left - right, 0), h: Math.max(hv ?? H - top - bottom, 0) };
    const rn = fo.attr(r, 'region-name') ?? 'xsl-region-body';
    // 罫線と padding の内側に中身を置く (罫線は領域の矩形の内側に描く。ふつうの領域の互換モードの描き方と同じ)
    const border = fo.border(r, { fontSize: fs, wm: 'horizontal-tb', startIndent: 0, endIndent: 0, refOrigin: { x: 0, y: 0 }, ws: WS_INITIAL } as Ctx);
    const nb = normBorder(border);
    const bw = (k: 'top' | 'right' | 'bottom' | 'left') => (nb[k] && nb[k]!.width > 0 ? nb[k]!.width : 0);
    const pd = (p: string, rel: string, i: number) => Math.max(fo.len(fo.attr(r, `padding-${p}`) ?? fo.attr(r, `padding-${rel}`) ?? side4('padding', i), fs, box.w) ?? 0, 0);
    const it = bw('top') + pd('top', 'before', 0);
    const ir = bw('right') + pd('right', 'end', 1);
    const ib = bw('bottom') + pd('bottom', 'after', 2);
    const il = bw('left') + pd('left', 'start', 3);
    const color = fo.color(fo.attr(r, 'background-color'));
    const image = fo.backgroundImage(r, { fontSize: fs } as Ctx);
    const hasBorder = !!border && Object.values(border).some((v) => v && v.width > 0);
    if (color || image || hasBorder) bgs.push({ ...box, color, image, ...(hasBorder ? { border } : {}) });
    spreadBoxes.push(box);
    spreadRegions.set(rn, {
      x: box.x + il,
      y: box.y + it,
      w: Math.max(box.w - il - ir, 0),
      h: Math.max(box.h - it - ib, 0),
      wm: fo.wmOf(fo.attr(r, 'writing-mode') ?? ''),
      ro: fo.refOrientation(r),
      align: fo.attr(r, 'display-align'),
      clip: ['hidden', 'scroll', 'error-if-overflow'].includes(fo.attr(r, 'overflow') ?? ''),
    });
  }
  // region-body: 左右のページのもの (右はずらす)。またがる領域に重なれば、重ならない所のいちばん広い矩形に縮め、覆い尽くされれば外す
  const bodies: NonNullable<MasterInfo['bodyRects']> = [];
  const sides: Array<[MasterInfo, number, 0 | 1]> = [[L, 0, 0], [R, dx, 1]];
  for (const [info, ox, side] of sides) {
    const rs = info.bodyRects?.length ? info.bodyRects : [{ name: info.bodyName, x: info.bodyOrigin.x, y: info.bodyOrigin.y, w: info.bodySize.w, h: info.bodySize.h, columns: info.master.columns?.count ?? 1, orient: '' }];
    for (const b of rs) {
      let rect: { x: number; y: number; w: number; h: number } | undefined = { x: b.x + ox, y: b.y, w: b.w, h: b.h };
      for (const s of spreadBoxes) if (rect) rect = uncovered(rect, s);
      if (rect) bodies.push({ ...b, ...rect, side });
    }
  }
  const shift = (rects: Map<string, RegionRect>) => new Map([...rects].map(([k, r]) => [k, { ...r, x: r.x + dx }] as const));
  const regionRects = new Map(L.regionRects);
  for (const [k, r] of spreadRegions) regionRects.set(k, r);
  // 見開きの全体の背景 (axf:spread-page-master の background-color・background-image。アンテナハウスの拡張の要素なので、どのモードでも読む)
  const ownColor = fo.color(fo.attr(m, 'background-color'));
  const ownImage = fo.backgroundImage(m, { fontSize: fs } as Ctx);
  const ownBg: RegionBg[] = ownColor || ownImage ? [{ x: 0, y: 0, w: W, h: H, color: ownColor, image: ownImage }] : [];
  const first = bodies[0];
  const master: PageMaster = {
    ...L.master,
    width: W / PT_PER_MM,
    height: H / PT_PER_MM,
    // 仮のページは塗り足し・トンボを持たない (分けた後の左右のシートが、それぞれのマスターのものを持つ)
    bleed: 0,
    trimMarks: false,
    spread: { left: L.master, right: R.master, leftWidth: dx / PT_PER_MM },
    margins: first ? { top: first.y / PT_PER_MM, left: first.x / PT_PER_MM, right: (W - first.x - first.w) / PT_PER_MM, bottom: (H - first.y - first.h) / PT_PER_MM } : L.master.margins,
  };
  for (const k of ['bleedSides', 'trimMarkMargin', 'trimMarkMargins', 'cornerMarks', 'centerMarks', 'cornerMarksTrimOnly', 'centerMarkCircle', 'trimMarkLineWidth', 'trimMarkColor', 'trimMarkLength', 'trimMarkBleedExtend', 'trimMarkSpineWidth', 'trimMarkZeroMargin', 'cropAreaVisible', 'backgroundColor', 'backgroundImage', 'sideNotes', 'rotation'] as const) delete master[k];
  return {
    name,
    master,
    regionBgs: [...ownBg, ...L.regionBgs, ...R.regionBgs.map((b) => ({ ...b, x: b.x + dx })), ...bgs],
    regionRects,
    bodyOrigin: first ? { x: first.x, y: first.y } : L.bodyOrigin,
    bodySize: first ? { w: first.w, h: first.h } : L.bodySize,
    ...(L.bodyWm ? { bodyWm: L.bodyWm } : {}),
    ...(L.bodyWmAttr ? { bodyWmAttr: L.bodyWmAttr } : {}),
    ...(L.bodyRtl ? { bodyRtl: true } : {}),
    bodyName: L.bodyName,
    bodyRects: bodies,
    ...(L.footnoteStacking ? { footnoteStacking: L.footnoteStacking } : {}),
    pageW: W,
    pageH: H,
    specified: { width: true, height: true },
    spread: { leftW: dx, rightRegions: shift(R.regionRects), spreadRegions: new Set(spreadRegions.keys()) },
  };
}

/** 矩形 a から、重なる矩形 c を除いた所のうち、いちばん広い矩形 (重ならなければ a、覆い尽くされれば undefined) */
function uncovered(a: { x: number; y: number; w: number; h: number }, c: { x: number; y: number; w: number; h: number }) {
  const ax1 = a.x + a.w;
  const ay1 = a.y + a.h;
  const cx1 = c.x + c.w;
  const cy1 = c.y + c.h;
  const eps = 0.01;
  if (c.x >= ax1 - eps || cx1 <= a.x + eps || c.y >= ay1 - eps || cy1 <= a.y + eps) return a;
  const parts = [
    { x: a.x, y: a.y, w: a.w, h: c.y - a.y },
    { x: a.x, y: cy1, w: a.w, h: ay1 - cy1 },
    { x: a.x, y: a.y, w: c.x - a.x, h: a.h },
    { x: cx1, y: a.y, w: ax1 - cx1, h: a.h },
  ].filter((r) => r.w > eps && r.h > eps);
  if (!parts.length) return undefined;
  return parts.reduce((best, r) => (r.w * r.h > best.w * best.h ? r : best));
}

/**
 * アンテナハウス拡張のトンボの指定 (simple-page-master の axf:printer-marks・axf:crop-offset・axf:bleed と、その辺ごとの名前・
 * axf:printer-marks-line-width・-line-color・-line-length・-zero-margin・-over-content・-spine-width・axf:crop-area-visibility)。
 * printer-marks の crop は角のトンボ、cross はセンタートンボ。crop-offset は紙の端から仕上がり位置まで (1〜4 値。上・右・下・左)。
 * 辺ごとの名前 (axf:bleed-top・axf:crop-offset-top など) は、まとめた名前より優先する (製品の公開の説明 ahf-ext.html のトンボの節)。
 * line-length の 2 つ目の値は、仕上がりの線のトンボを塗り足しの中へはみ出させる長さ (塗り足しの幅まで。省けば 0)、spine-width は見開きの
 * 背表紙の幅 (0 より大きければ、上下のセンタートンボを背幅トンボにする。どちらも ahf-ext.html の同じ名前の項)。カラーバーなどの画像 (url(...)) は描かずに報告する。
 * over-content (トンボを内容の上に描く) は読むが、トンボは塗り足しの外に描き、内容は塗り足しの端で切るので、どちらでも同じに見える
 */
function printerMarks(fo: FoPageHost, m: XEl, fs: number): Partial<PageMaster> {
  const marks = fo.attr(m, 'axf:printer-marks');
  const off = fo.attr(m, 'axf:crop-offset');
  const bl = fo.attr(m, 'axf:bleed');
  const lw = fo.attr(m, 'axf:printer-marks-line-width');
  const out: Partial<PageMaster> = {};
  const lenMm = (v: string | undefined) => {
    const pt = v !== undefined ? fo.len(trimXml(v), fs) : undefined;
    return pt !== undefined && pt >= 0 ? pt / PT_PER_MM : undefined;
  };
  const SIDES = ['top', 'right', 'bottom', 'left'] as const;
  const bleedPt = bl !== undefined ? fo.len(bl, fs) : undefined;
  if (bleedPt !== undefined) out.bleed = bleedPt / PT_PER_MM;
  // 辺ごとの塗り足し (axf:bleed-top など)。どれかがあれば、ほかの辺は axf:bleed (無ければ既定) の幅
  const bleedSide = SIDES.map((k) => lenMm(fo.attr(m, `axf:bleed-${k}`)));
  if (bleedSide.some((x) => x !== undefined)) {
    const d = out.bleed ?? fo.opts.bleedMm ?? 0;
    out.bleedSides = { top: bleedSide[0] ?? d, right: bleedSide[1] ?? d, bottom: bleedSide[2] ?? d, left: bleedSide[3] ?? d };
  }
  if (marks && marks !== 'none') {
    // 値の形 (製品の公開の説明 ahf-ext.html の axf:printer-marks): [crop | crop-trim] || [cross | cross-circle | cross-registration] || <uri>+。
    // crop は仕上がりと塗り足しの位置の角のトンボ (日本式の内トンボと外トンボ)、crop-trim は仕上がりの位置だけ。cross はセンタートンボ、
    // cross-circle はそれに円を重ねたもの、cross-registration は西洋式のレジスターマーク (十字に円を重ねた形で描く)
    const toks = marks.replace(/url\([^)]*(?:\)|$)/g, ' ').split(/[\t\n\r ]+/).filter(Boolean);
    const crop = toks.includes('crop') || toks.includes('crop-trim');
    const cross = toks.includes('cross') || toks.includes('cross-circle') || toks.includes('cross-registration');
    if (crop || cross) {
      out.trimMarks = true;
      if (!crop) out.cornerMarks = false;
      if (!cross) out.centerMarks = false;
      if (toks.includes('crop-trim') && !toks.includes('crop')) out.cornerMarksTrimOnly = true;
      if (toks.includes('cross-circle') || toks.includes('cross-registration')) out.centerMarkCircle = true;
    }
    for (const t of toks) if (!['crop', 'crop-trim', 'cross', 'cross-circle', 'cross-registration'].includes(t)) fo.miss(`axf:printer-marks="${t.slice(0, 20)}"`);
    if (/url\(/.test(marks)) fo.miss(msg('axf:printer-marks の画像 (url)', 'axf:printer-marks images (url)'));
  }
  // 紙の端から仕上がりまで (axf:crop-offset と辺ごとの axf:crop-offset-top など。辺ごとの名前が優先)
  let offs: Array<number | undefined> = [undefined, undefined, undefined, undefined];
  if (off) {
    const v = trimXml(off).split(/[\t\n\r ]+/).map((t) => fo.len(t, fs));
    if (v.every((x) => x !== undefined)) {
      const [t, r = t, b = t, l = r] = v as number[];
      offs = [t, r, b, l];
    }
  }
  const offSide = SIDES.map((k) => {
    const v = fo.attr(m, `axf:crop-offset-${k}`);
    return v !== undefined ? fo.len(trimXml(v), fs) : undefined;
  });
  offs = offs.map((x, i) => offSide[i] ?? x);
  if (offs.some((x) => x !== undefined)) {
    const bleedMm = out.bleed ?? fo.opts.bleedMm ?? 0;
    const bsd = out.bleedSides;
    const bOf = (i: number) => (bsd ? [bsd.top, bsd.right, bsd.bottom, bsd.left][i] : bleedMm);
    // 書いていない辺は、既定のトンボの領域 (トンボを描くとき) か 0
    const dflt = out.trimMarks ? 10 + bleedMm : 0;
    const side = (i: number) => Math.max((offs[i] !== undefined ? offs[i]! / PT_PER_MM : dflt) - bOf(i), 0);
    out.trimMarkMargins = { top: side(0), right: side(1), bottom: side(2), left: side(3) };
    // crop-offset があれば、トンボを描かなくても紙は大きくする (仕上がりの外側に余白を取る)
    if (!out.trimMarks) {
      out.trimMarks = true;
      out.cornerMarks = false;
      out.centerMarks = false;
    }
  }
  if (lw) {
    const w = fo.len(lw, fs);
    if (w !== undefined && w > 0) out.trimMarkLineWidth = w;
  }
  // トンボの線の色 (auto はレジストレーションの色 = 既定の黒)
  const lc = trimXmlOpt(fo.attr(m, 'axf:printer-marks-line-color'));
  if (lc && lc !== 'auto') {
    const c = fo.color(lc);
    if (c) out.trimMarkColor = c;
    else fo.miss(`axf:printer-marks-line-color="${lc.slice(0, 20)}"`);
  }
  // トンボの線の長さ (auto は既定の 10mm)。2 つ目の値は、仕上がりの線のトンボを塗り足しの中へはみ出させる長さ (製品の公開の説明 ahf-ext.html の
  // axf:printer-marks-line-length: 塗り足しの幅を超える値はその幅に切り詰め、省けば 0。見本 axf-printer-marks-over-content-1 の
  // 35mm 40mm (塗り足し 5mm) では、角とセンタートンボの仕上がりの線が、塗り足しの端から仕上がりの位置まで伸びる)
  const ll = trimXmlOpt(fo.attr(m, 'axf:printer-marks-line-length'));
  if (ll && ll !== 'auto') {
    const parts = ll.split(/[\t\n\r ]+/);
    const v = lenMm(parts[0]);
    if (v !== undefined && v > 0) out.trimMarkLength = v;
    else fo.miss(`axf:printer-marks-line-length="${ll.slice(0, 20)}"`);
    if (parts.length > 1) {
      const e = lenMm(parts[1]);
      if (e !== undefined) {
        if (e > 0) out.trimMarkBleedExtend = e;
      } else fo.miss(`axf:printer-marks-line-length="${ll.slice(0, 20)}"`);
    }
  }
  // 塗り足しの無い辺の、仕上がりとトンボの間のマージン (auto は既定)
  const zm = trimXmlOpt(fo.attr(m, 'axf:printer-marks-zero-margin'));
  if (zm && zm !== 'auto') {
    const v = lenMm(zm);
    if (v !== undefined) out.trimMarkZeroMargin = v;
    else fo.miss(`axf:printer-marks-zero-margin="${zm.slice(0, 20)}"`);
  }
  // トンボを内容の上に描くか: トンボは塗り足しの外に描くので、どちらでも同じ (読んだ印だけ)
  fo.attr(m, 'axf:printer-marks-over-content');
  // 見開きの背表紙の幅 (製品の公開の説明 ahf-ext.html の axf:printer-marks-spine-width: 0pt より大きければ、版面を左右の見開きと見て、
  // 背表紙の部分のセンタートンボを背幅トンボとして出す)。上下のセンタートンボを、背の両端 (中央 ± 幅の半分) の 2 本にする (paint.ts)
  const sw = trimXmlOpt(fo.attr(m, 'axf:printer-marks-spine-width'));
  if (sw) {
    const v = lenMm(sw);
    if (v === undefined) fo.miss(`axf:printer-marks-spine-width="${sw.slice(0, 20)}"`);
    else if (v > 0) out.trimMarkSpineWidth = v;
  }
  // 仕上がり (塗り足し) の外にはみ出した内容を描く (visible)。hidden (初期値) は塗り足しの端で切る
  const cav = trimXmlOpt(fo.attr(m, 'axf:crop-area-visibility'));
  if (cav === 'visible') out.cropAreaVisible = true;
  else if (cav && cav !== 'hidden') fo.miss(`axf:crop-area-visibility="${cav.slice(0, 20)}"`);
  return out;
}

/**
 * リージョンの罫線。仕様 (§6.4.13 など) ではリージョンの border・padding は 0 でなければならないが、
 * 互換モードでは 0 以外も受け付けて描く
 */
function regionBorderOf(fo: FoPageHost, r: XEl, fs: number): BorderInput | undefined {
  if (fo.spec) return undefined;
  const b = fo.border(r, { fontSize: fs, wm: 'horizontal-tb', startIndent: 0, endIndent: 0, refOrigin: { x: 0, y: 0 }, ws: WS_INITIAL } as Ctx);
  if (!b || !Object.values(b).some((v) => v && v.width > 0)) return undefined;
  return b;
}
