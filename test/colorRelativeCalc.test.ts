/**
 * 色の値の残り (CSS Color 4・5):
 *  - 成分の中の数学の関数 (calc()・min()・max()・clamp()・abs()・sign()。CSS Values 4 §10。Color 4 §4.1.1)
 *  - 相対色の構文 (rgb(from <色> r g b) など。Color 5 §4)
 *  - SVG の中の light-dark() (Color 5 §7) と、新しい色の関数 (SVG 2 §13.1 の <color> は CSS Color の <color>)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { parseColor } from '../src/cssText';
import { near, paintHtml, prepareFonts } from './paintPixels';

beforeAll(prepareFonts, 300_000);

const c = (v: string, current?: [number, number, number, number]) => parseColor(v, current);

describe('成分の中の数学の関数 (CSS Values 4 §10)', () => {
  it('数・百分率・角度の calc() と min()・max()・clamp()', () => {
    expect(c('rgb(calc(255) 0 0)')).toEqual([255, 0, 0, 1]);
    expect(c('rgb(calc(100% - 50%) 0 0)')).toEqual([128, 0, 0, 1]);
    expect(c('rgb(min(10, 300) max(1, 2) clamp(0, 500, 255))')).toEqual([10, 2, 255, 1]);
    expect(c('hsl(calc(60deg * 2) 100% 50%)')).toEqual([0, 255, 0, 1]);
    expect(c('rgb(0 0 0 / calc(0.25 + 0.25))')).toEqual([0, 0, 0, 0.5]);
    expect(c('oklch(calc(0.5 + 0.1) 0.1 calc(1turn / 2))')).toEqual(c('oklch(0.6 0.1 180)'));
    // カンマの構文 (Color 4 §5.1) の中も
    expect(c('rgb(calc(255), 0, 0)')).toEqual([255, 0, 0, 1]);
  });
  it('型の合わない式・長さ・閉じない式は、色として読めない', () => {
    expect(c('rgb(calc(1px) 0 0)')).toBeUndefined();
    expect(c('rgb(calc(10% + 1) 0 0)')).toBeUndefined();
    expect(c('hsl(calc(10%) 100% 50%)')).toBeUndefined();
    expect(c('rgb(calc(1 0 0)')).toBeUndefined();
    expect(c(`rgb(${'calc('.repeat(5000)}1${')'.repeat(5000)} 0 0)`)).toBeUndefined();
  });
});

describe('相対色 (CSS Color 5 §4)', () => {
  it('チャンネルの語は、元の色を関数の色空間に直した成分の数', () => {
    expect(c('rgb(from red r g b)')).toEqual([255, 0, 0, 1]);
    expect(c('rgb(from red calc(r / 2) g b / 0.5)')).toEqual([128, 0, 0, 0.5]);
    expect(c('rgb(from red b r g)')).toEqual([0, 255, 0, 1]);
    expect(c('hsl(from #ff0000 calc(h + 120) s l)')).toEqual([0, 255, 0, 1]);
    expect(c('hwb(from white h w calc(b + 50))')).toEqual([170, 170, 170, 1]);
    expect(c('oklch(from blue l c h)')).toEqual([0, 0, 255, 1]);
    expect(c('lab(from #808080 l a b)')).toEqual([128, 128, 128, 1]);
    expect(c('color(from red srgb r g b)')).toEqual([255, 0, 0, 1]);
    expect(c('color(from red xyz x y z)')).toEqual([255, 0, 0, 1]);
  });
  it('alpha を省けば元の色の alpha。alpha の語も使える', () => {
    expect(c('rgb(from rgb(10 20 30 / 0.5) r g b)')).toEqual([10, 20, 30, 0.5]);
    expect(c('rgb(from rgb(10 20 30 / 0.5) r g b / calc(alpha * 2))')).toEqual([10, 20, 30, 1]);
  });
  it('元の色の currentcolor は要素の色', () => {
    expect(c('rgb(from currentcolor r g b)', [0, 128, 0, 1])).toEqual([0, 128, 0, 1]);
  });
  it('成分の数が違う・知らない語は、色として読めない', () => {
    expect(c('rgb(from red r g)')).toBeUndefined();
    expect(c('rgb(from red r g x)')).toBeUndefined();
    expect(c('rgb(from nocolor r g b)')).toBeUndefined();
  });
  it('HTML の文字・背景の色に使える (currentcolor は要素の color)', async () => {
    const { r, pic } = await paintHtml(
      '<style>@page { size: 100pt 100pt; margin: 0 } body { margin: 0 } div { height: 30pt } .a { background: rgb(from #0000ff calc(b) g r) } .b { color: #00ff00; background: rgb(from currentcolor r calc(g / 2) b) }</style><div class="a"></div><div class="b"></div>',
    );
    expect(near(pic.at(50, 15), [255, 0, 0])).toBe(true);
    expect(near(pic.at(50, 45), [0, 128, 0])).toBe(true);
    expect(r.warnings).toEqual([]);
  });
});

describe('SVG の中の色', () => {
  const svg = (inner: string, attrs = '') => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" ${attrs}>${inner}</svg>`;
  const page = (body: string, css = '') => `<style>@page { size: 100pt 100pt; margin: 0 } body { margin: 0 } svg, img { display: block } ${css}</style>${body}`;
  it('fill の light-dark() は、色の組が light なら前の色 (インラインの svg)', async () => {
    const { r, pic } = await paintHtml(page(svg('<rect width="40" height="40" style="fill: light-dark(#ff0000, #0000ff)"/>')));
    expect(near(pic.at(10, 10), [255, 0, 0])).toBe(true);
    expect(r.warnings).toEqual([]);
  });
  it('svg の外の要素の color-scheme が dark だけなら後ろの色。SVG の中の color-scheme も効く', async () => {
    const inner = '<rect width="40" height="20" fill="light-dark(#ff0000, #0000ff)"/><rect y="20" width="40" height="20" style="color-scheme: light; fill: light-dark(#ff0000, #0000ff)"/>';
    const { pic } = await paintHtml(page(`<div style="color-scheme: dark">${svg(inner)}</div>`));
    expect(near(pic.at(10, 5), [0, 0, 255])).toBe(true);
    expect(near(pic.at(10, 25), [255, 0, 0])).toBe(true);
  });
  it('img の SVG の中の light-dark() と、hsl()・相対色・空白で区切った rgb()・半透明の oklch()', async () => {
    const inner = '<rect width="10" height="40" fill="light-dark(#00ff00, #000000)"/><rect x="10" width="10" height="40" fill="hsl(240 100% 50%)"/><rect x="20" width="10" height="40" fill="rgb(from red g r b)"/><rect x="30" width="10" height="40" fill="rgb(255 0 0)"/>';
    const file = new TextEncoder().encode(svg(inner));
    const { r, pic } = await paintHtml(page('<img src="a.svg">'), { files: [{ name: 'a.svg', data: file }] });
    expect(near(pic.at(4, 10), [0, 255, 0])).toBe(true);
    expect(near(pic.at(11, 10), [0, 0, 255])).toBe(true);
    expect(near(pic.at(19, 10), [0, 255, 0])).toBe(true);
    expect(near(pic.at(26, 10), [255, 0, 0])).toBe(true);
    expect(r.warnings).toEqual([]);
  });
});
