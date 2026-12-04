/**
 * 回り込みの形 (CSS Shapes 1): shape-outside の値の読み (src/shapeOutside.ts の parseShapeOutside) と、帯の表 (shapeRows)、
 * 組んだ行の位置 (Chromium との比べは test/layoutChromium.test.ts の shape-outside の見本)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml, childrenOf, type AreaNode } from '../src/index';
import { isShapeOutsideValue, parseShapeMargin, parseShapeOutside, shapeRows, shapeSize, type ShapeGeometry } from '../src/shapeOutside';
import { ensureFonts, loadCachedFont } from './helpers';
import { pngWith } from './pngFixtures';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const pt = (v: number) => ({ pt: v, pct: 0 });
const pc = (v: number) => ({ pt: 0, pct: v });

describe('shape-outside の値を読む (CSS Shapes 1 §4.1・§6.1)', () => {
  it('none と、箱だけ・図形だけ・図形と箱', () => {
    expect(parseShapeOutside('none')).toBeNull();
    expect(parseShapeOutside('content-box')).toEqual({ box: 'content-box' });
    expect(parseShapeOutside('circle()')).toEqual({ shape: { kind: 'circle', r: 'closest-side', at: { x: pc(0.5), y: pc(0.5) } } });
    expect(parseShapeOutside('border-box circle(10px at left 20px top)')).toEqual({ box: 'border-box', shape: { kind: 'circle', r: pt(7.5), at: { x: pt(15), y: pc(0) } } });
  });
  it('inset()・rect()・xywh() は inset にし、round の角を読む', () => {
    expect(parseShapeOutside('inset(10px 20%)')).toEqual({ shape: { kind: 'inset', top: pt(7.5), right: pc(0.2), bottom: pt(7.5), left: pc(0.2) } });
    expect(parseShapeOutside('inset(0 round 8px / 4px)')).toMatchObject({ shape: { radii: [[pt(6), pt(3)], [pt(6), pt(3)], [pt(6), pt(3)], [pt(6), pt(3)]] } });
    // rect(上 右 下 左): 右・下は左・上の端からの位置。auto は 0% か 100%
    expect(parseShapeOutside('rect(10px auto 50% 0)')).toEqual({ shape: { kind: 'inset', top: pt(7.5), right: pc(0), bottom: pc(0.5), left: pt(0) } });
    expect(parseShapeOutside('xywh(10px 0 50% 20px)')).toEqual({ shape: { kind: 'inset', top: pt(0), right: { pt: -7.5, pct: 0.5 }, bottom: { pt: -15, pct: 1 }, left: pt(7.5) } });
  });
  it('ellipse()・polygon()・path() と calc()', () => {
    expect(parseShapeOutside('ellipse(farthest-side 30% at right bottom)')).toEqual({ shape: { kind: 'ellipse', rx: 'farthest-side', ry: pc(0.3), at: { x: pc(1), y: pc(1) } } });
    expect(parseShapeOutside('polygon(evenodd, 0 0, 100% 0, calc(50% + 10px) 100%)')).toEqual({ shape: { kind: 'polygon', points: [[pt(0), pt(0)], [pc(1), pt(0)], [{ pt: 7.5, pct: 0.5 }, pc(1)]] } });
    expect(parseShapeOutside("path('M0 0 L100 0 L0 100 z')")).toEqual({ shape: { kind: 'path', d: 'M0 0 L100 0 L0 100 z' } });
  });
  it('画像 (url() とグラデーション)', () => {
    expect(parseShapeOutside('url("a.png")', (u) => `k:${u}`)).toEqual({ image: { src: 'k:a.png' } });
    expect(parseShapeOutside('linear-gradient(red, transparent)')).toEqual({ image: { gradient: 'linear-gradient(red, transparent)' } });
  });
  it('読めない値', () => {
    for (const v of ['circle(-5px)', 'inset()', 'polygon()', 'margin-box margin-box', 'circle() inset(0)', 'circle(10px at)', 'square()', "path('Q')", 'image-set(url(a.png) 1x)']) expect(isShapeOutsideValue(v), v).toBe(false);
    expect(parseShapeMargin('-1px')).toBeUndefined();
    expect(parseShapeMargin('10%')).toEqual(pc(0.1));
  });
});

const geo = (o: Partial<ShapeGeometry> = {}): ShapeGeometry => ({
  wm: 'horizontal-tb',
  outerI: 100,
  outerB: 100,
  margin: { top: 0, right: 0, bottom: 0, left: 0 },
  border: { top: 0, right: 0, bottom: 0, left: 0 },
  padding: { top: 0, right: 0, bottom: 0, left: 0 },
  cbInline: 400,
  ...o,
});
const none = { bytes: () => undefined };

describe('帯の表 (shapeRows)', () => {
  it('円の帯の範囲は、帯の中の円のいちばん外', () => {
    const t = shapeRows({ shape: { kind: 'circle', r: pc(0.5), at: { x: pc(0.5), y: pc(0.5) } } }, geo(), none)!;
    // 半径 50 の円: 中央の帯は 100、上端の近くは狭い
    expect(shapeSize({ step: t.step, size: t.hi }, 49, 51)!.size).toBeCloseTo(100, 1);
    // 帯 [10, 11) のいちばん外は、円の広がる側の端 (11)
    expect(shapeSize({ step: t.step, size: t.hi }, 10, 11)!.size).toBeCloseTo(50 + Math.sqrt(50 * 50 - 39 * 39), 0);
  });
  it('形の無い帯は、行が float を避けない', () => {
    const t = shapeRows({ shape: { kind: 'inset', top: pt(0), right: pt(0), bottom: pc(0.5), left: pt(0) } }, geo(), none)!;
    expect(shapeSize({ step: t.step, size: t.hi }, 10, 20)!.size).toBeCloseTo(100, 5);
    expect(shapeSize({ step: t.step, size: t.hi }, 60, 70)).toBeUndefined();
  });
  it('shape-margin で広げ、margin box で切り抜く (§3.1・§6.3)', () => {
    const t = shapeRows({ shape: { kind: 'inset', top: pt(0), right: pc(0.5), bottom: pc(0.5), left: pt(0) }, margin: pt(10) }, geo(), none)!;
    expect(shapeSize({ step: t.step, size: t.hi }, 10, 11)!.size).toBeCloseTo(60, 1);
    // 下の角は円で丸く広がる (角から 10pt の円)
    expect(shapeSize({ step: t.step, size: t.hi }, 56, 57)!.size).toBeCloseTo(50 + Math.sqrt(100 - 36), 0);
    expect(shapeSize({ step: t.step, size: t.hi }, 61, 62)).toBeUndefined();
    // margin box の外 (inline の 100 より先) へは広がらない
    const w = shapeRows({ box: 'margin-box', margin: pt(30) }, geo(), none)!;
    expect(Math.max(...w.hi)).toBeCloseTo(100, 5);
  });
  it('margin box の角丸は、半径を margin の分だけ広げる (§6.1。比が 1 未満は 3 次の式)', () => {
    const g = geo({ margin: { top: 0, right: 10, bottom: 10, left: 0 }, radius: { rx: 0, ry: 0, corners: [[0, 0], [0, 0], [40, 40], [0, 0]] } });
    const t = shapeRows({ box: 'margin-box' }, g, none)!;
    // 半径 50 (40 + 10) の 4 分の 1 の円: 下端の近くでは、中心 (50, 50) からの円
    expect(shapeSize({ step: t.step, size: t.hi }, 90, 91)!.size).toBeCloseTo(50 + Math.sqrt(2500 - 40 * 40), 0);
    const small = shapeRows({ box: 'margin-box' }, geo({ margin: { top: 0, right: 10, bottom: 10, left: 0 }, radius: { rx: 5, ry: 5 } }), none)!;
    // 半径 5、margin 10: 比 0.5 → 5 + 10 × (1 − 0.125) = 13.75
    // 角の円の中心は (86.25, 86.25)
    expect(shapeSize({ step: small.step, size: small.hi }, 99.5, 99.75)!.size).toBeCloseTo(86.25 + Math.sqrt(13.75 ** 2 - 13.25 ** 2), 0);
  });
  it('縦書きでは、物理の座標の形を論理の帯にする', () => {
    // vertical-rl: block は右から左。右半分 (block の始めの側) だけの形
    const t = shapeRows({ shape: { kind: 'inset', top: pt(0), right: pt(0), bottom: pt(0), left: pc(0.5) } }, geo({ wm: 'vertical-rl', outerI: 100, outerB: 100 }), none)!;
    expect(shapeSize({ step: t.step, size: t.hi }, 10, 20)!.size).toBeCloseTo(100, 5);
    expect(shapeSize({ step: t.step, size: t.hi }, 60, 70)).toBeUndefined();
  });
  it('画像の形: PNG の tRNS の色の画素は透明 (shape-image-threshold で形の外)。飛び越しの PNG も読む', () => {
    // 20 × 20: 左半分は青、右半分は白 (tRNS で透明。W3C の PNG の仕様 (Second Edition) §11.3.2.1)。灰の PNG も同じ
    const f = (x: number) => (x < 10 ? [0, 0, 255] : [255, 255, 255]);
    for (const [what, bytes] of [
      ['RGB', pngWith(20, 20, 2, (x) => f(x), { trns: [255, 255, 255] })],
      ['RGB の飛び越し', pngWith(20, 20, 2, (x) => f(x), { trns: [255, 255, 255], interlace: true })],
      ['灰', pngWith(20, 20, 0, (x) => [x < 10 ? 0 : 255], { trns: [255] })],
    ] as const) {
      const src = { bytes: () => ({ bytes, mime: 'image/png' }) };
      const t = shapeRows({ image: { src: what } }, geo(), src);
      expect(t, what).toBeDefined();
      // 不透明の左半分だけが形 (CSS Shapes 1 §6.2: 不透明度がしきい値 0 より大きい画素)
      expect(shapeSize({ step: t!.step, size: t!.hi }, 40, 60)!.size, what).toBeCloseTo(50, 0);
    }
  });
  it('点の多い折れ線も、帯の数は上限の内', () => {
    const points = Array.from({ length: 100000 }, (_, k) => [pc(k % 2), pc(k / 100000)] as [ReturnType<typeof pc>, ReturnType<typeof pc>]);
    const t = shapeRows({ shape: { kind: 'polygon', points } }, geo({ outerB: 5000 }), none)!;
    expect(t.lo.length).toBeLessThanOrEqual(2000);
  });
});

/** 段落の行 (line の Area) の x の始まり (pt) */
async function lineStarts(html: string): Promise<number[]> {
  const r = await typesetHtml(html, { loadFont: loadCachedFont });
  const out: number[] = [];
  const rec = (a: AreaNode, ox: number) => {
    const g = a as unknown as { type: string; x?: number; width?: number };
    const x = ox + (g.x ?? 0);
    if (g.type === 'line') out.push(Math.round(x * 100) / 100);
    for (const c of childrenOf(a)) rec(c, x);
  };
  rec(r.areaTree.sheets[0].page as unknown as AreaNode, 0);
  return out;
}

describe('組版: 形は行の箱だけに効く (§3.1)', () => {
  const H = (float: string, body: string) => `<!doctype html><html><head><style>@page { size: 300pt 400pt; margin: 0 } body { margin: 0; font: 12px/15px sans-serif; text-align: left }</style></head><body><div style="float:left;width:100px;height:100px;${float}"></div>${body}</div></body></html>`;
  it('ブロック整形文脈の箱は、形でなく margin box を避ける', async () => {
    const r = await typesetHtml(H('shape-outside:polygon(0 0, 10% 0, 10% 100%, 0 100%)', '<div style="overflow:hidden;background:#123456">x</div>'), { loadFont: loadCachedFont });
    const boxes: number[] = [];
    const rec = (a: AreaNode, ox: number) => {
      const g = a as unknown as { x?: number; backgroundColor?: string };
      const x = ox + (g.x ?? 0);
      if (g.backgroundColor === '#123456') boxes.push(x);
      for (const c of childrenOf(a)) rec(c, x);
    };
    rec(r.areaTree.sheets[0].page as unknown as AreaNode, 0);
    expect(boxes[0]).toBeCloseTo(75, 1);
  });
  it('行は形に沿い、形の無い所では float を避けない', async () => {
    const starts = await lineStarts(H('shape-outside:inset(0 50% 50% 0)', '<p style="margin:0">' + 'aa bb cc dd ee ff gg hh '.repeat(12) + '</p>'));
    expect(starts[0]).toBeCloseTo(37.5, 0);
    // 50px (37.5pt) より下の行は、左の端から
    expect(starts.slice(4).every((x) => x < 1)).toBe(true);
  });
});
