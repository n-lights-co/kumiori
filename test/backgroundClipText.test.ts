/**
 * background-clip: text (CSS Backgrounds 4 §2.1): 背景 (色・画像・グラデーション) を、border の箱と、箱とその子孫の字の形の重なりに描く。
 *  - PDF は、字を文字の描画モード 7 (切り抜きに足す。ISO 32000-1 §9.3.6) で書いて切り抜く (字は取り出せる)
 *  - PNG・SVG・Canvas は、字の輪郭で切り抜く (glyphOutline.ts)
 *  - 行内の要素 (span) の背景も、その要素の字で切り抜く (行内の要素の背景画像も描く)
 *  - -webkit-background-clip (background-clip と同じ) と -webkit-text-fill-color (WHATWG Compatibility Standard。字の塗りの色) も読む
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { typesetToPdf } from '../src/index';
import { loadFont, near, paintHtml, pdfStreams, prepareFonts, type Picture } from './paintPixels';

beforeAll(prepareFonts, 300_000);

const page = (body: string, css = '') =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>t</title><style>@page { size: 300pt 150pt; margin: 0 } body { margin: 0; font: bold 60pt sans-serif } h1 { margin: 0; font-size: 80pt; line-height: 1 } ${css}</style></head><body>${body}</body></html>`;
/** 矩形 (pt) の中の、白でない画素の割合と、色の付いた (灰色でない) 画素の割合 */
function coverage(pic: Picture, x0: number, y0: number, x1: number, y1: number) {
  let ink = 0;
  let colored = 0;
  let n = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const [r, g, b] = pic.at(x, y);
      n++;
      if (r < 240 || g < 240 || b < 240) ink++;
      if (Math.max(r, g, b) - Math.min(r, g, b) > 60) colored++;
    }
  }
  return { ink: ink / n, colored: colored / n };
}

describe('background-clip: text', () => {
  it('グラデーションの背景を、字の形だけに描く (字の間は描かない。字は transparent で描かない)', async () => {
    const { r, pic } = await paintHtml(page('<h1>HIH</h1>', 'h1 { background: linear-gradient(90deg, #ff0000, #0000ff); background-clip: text; color: transparent }'));
    const c = coverage(pic, 0, 0, 300, 80);
    // 字の形の分だけ色が付く (箱いっぱいではない)。黒の字は無い
    expect(c.ink).toBeGreaterThan(0.08);
    expect(c.ink).toBeLessThan(0.6);
    expect(c.colored / c.ink).toBeGreaterThan(0.9);
    // 箱いっぱいのグラデーション (切り抜かないとき) は、ほぼ全部
    const full = await paintHtml(page('<h1>HIH</h1>', 'h1 { background: linear-gradient(90deg, #ff0000, #0000ff); color: transparent }'));
    expect(coverage(full.pic, 0, 0, 300, 80).ink).toBeGreaterThan(0.95);
    expect(r.warnings).toEqual([]);
  });

  it('-webkit-background-clip: text と -webkit-text-fill-color: transparent (広く使われる書き方) も同じ', async () => {
    const a = await paintHtml(page('<h1>HIH</h1>', 'h1 { background: linear-gradient(90deg, #ff0000, #0000ff); background-clip: text; color: transparent }'));
    const b = await paintHtml(page('<h1>HIH</h1>', 'h1 { background: linear-gradient(90deg, #ff0000, #0000ff); -webkit-background-clip: text; -webkit-text-fill-color: transparent; color: #000 }'));
    expect(Buffer.compare(a.pic.png.data, b.pic.png.data)).toBe(0);
    expect(b.r.warnings).toEqual([]);
  });

  it('-webkit-text-fill-color は字の塗りの色 (currentcolor は color の色。継承する)。飾り線は color の色', async () => {
    const { pic } = await paintHtml(page('<p style="margin: 0; color: #0000ff; -webkit-text-fill-color: #ff0000; text-decoration: underline">HHH</p>'));
    // 字の色は塗りの色 (赤)。下線は color (青)
    const cols = new Set<string>();
    for (let y = 0; y < 80; y++) for (let x = 0; x < 300; x += 2) {
      const [rr, g, b] = pic.at(x, y);
      if (near([rr, g, b], [255, 0, 0], 40)) cols.add('red');
      if (near([rr, g, b], [0, 0, 255], 40)) cols.add('blue');
    }
    expect([...cols].sort()).toEqual(['blue', 'red']);
  });

  it('背景の色も、字の形だけに塗る', async () => {
    const { pic } = await paintHtml(page('<h1>HIH</h1>', 'h1 { background-color: #00c000; background-clip: text; color: transparent }'));
    const c = coverage(pic, 0, 0, 300, 80);
    expect(c.ink).toBeGreaterThan(0.08);
    expect(c.ink).toBeLessThan(0.6);
  });

  it('行内の要素 (span) の背景画像を、その要素の字で切り抜く (ほかの字は塗らない)', async () => {
    const { r, pic } = await paintHtml(page('<p style="margin: 0">HH<span style="background: linear-gradient(#00ff00, #00ff00); background-clip: text; color: transparent">HH</span></p>'));
    // 前の 2 字は黒、後ろの 2 字は緑
    const left = coverage(pic, 0, 0, 80, 70);
    const right = coverage(pic, 90, 0, 170, 70);
    expect(left.colored).toBeLessThan(0.01);
    expect(left.ink).toBeGreaterThan(0.05);
    expect(right.colored).toBeGreaterThan(0.05);
    expect(right.ink).toBeLessThan(0.7);
    expect(r.warnings).toEqual([]);
  });

  it('PDF は、字を描画モード 7 で書いて切り抜く (字は取り出せる)。タグ付き PDF では飾り (Artifact) に入れる', async () => {
    const html = page('<h1>Kumiori</h1>', 'h1 { background: linear-gradient(90deg, #ff0000, #0000ff); background-clip: text; color: transparent }');
    const out = await typesetToPdf(html, { kind: 'html', loadFont, tagged: false });
    const s = (await pdfStreams(out.pdf)).join('\n');
    expect(s).toMatch(/q\s+BT\s+7 Tr[\s\S]*?ET/);
    expect(s).not.toContain('/Artifact');
    expect(out.warnings).toEqual([]);
    // タグ付き PDF (既定)
    const tagged = await typesetToPdf(html, { kind: 'html', loadFont });
    expect((await pdfStreams(tagged.pdf)).join('\n')).toMatch(/\/Artifact BMC\s+BT\s+7 Tr/);
  });

  it('SVG の出力は、字の輪郭の clipPath で切り抜く', async () => {
    const { r } = await paintHtml(page('<h1>HIH</h1>', 'h1 { background: linear-gradient(90deg, #ff0000, #0000ff); background-clip: text; color: transparent }'));
    const svg = await r.renderPageToSvg(0);
    expect(svg).toMatch(/<clipPath[^>]*>\s*<path d="M[^"]{200,}/);
  });

  it('背景の一括指定の text は、background-clip だけを text にする (background-origin は変えない)', async () => {
    const a = await paintHtml(page('<h1>HIH</h1>', 'h1 { background: linear-gradient(90deg, #ff0000, #0000ff) text; color: transparent }'));
    const b = await paintHtml(page('<h1>HIH</h1>', 'h1 { background: linear-gradient(90deg, #ff0000, #0000ff); background-clip: text; color: transparent }'));
    expect(Buffer.compare(a.pic.png.data, b.pic.png.data)).toBe(0);
    expect(a.r.warnings).toEqual([]);
  });
});
