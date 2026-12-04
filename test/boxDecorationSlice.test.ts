/**
 * box-decoration-break: slice (CSS Fragmentation 3 §5.4) の、ページで分かれたブロックの断片と、回り込みの横の行で分かれた行内の要素の断片:
 * 背景の画像・グラデーションと罫線の画像を、断片をつないだ 1 つの箱に描いて、断片ごとに切り分ける (Area.slice)
 */
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { typesetFo, typesetHtml, walkAreaTree } from '../src/index';
import { loadCachedFont } from './helpers';

type A = { x: number; y: number; width: number; height: number; backgroundImage?: unknown; borderImage?: unknown; slice?: { x: number; y: number; width: number; height: number } };
const sliced = (tree: Parameters<typeof walkAreaTree>[0]) => {
  const out: A[] = [];
  walkAreaTree(tree, (a) => {
    const b = a as unknown as A;
    if (b.backgroundImage || b.borderImage) out.push(b);
  });
  return out;
};
const page = (body: string, css = '') => `<!doctype html><html><head><style>@page{size:200px 200px;margin:0}body{margin:0;font:16px sans-serif}${css}</style></head><body>${body}</body></html>`;

describe('ページで分かれたブロックの断片', () => {
  it('背景のグラデーションは、断片をつないだ箱に描く: 1 ページ目の終わりと 2 ページ目の初めの色がつながる', async () => {
    const r = await typesetHtml(page('<div class="g"></div>', 'div.g{background:linear-gradient(red, blue);height:300px;margin-top:50px}'), { loadFont: loadCachedFont });
    const a = sliced(r.areaTree);
    expect(a).toHaveLength(2);
    // 断片の高さは 112.5pt ずつ。つないだ箱は 225pt で、2 つ目の断片は 112.5pt 上から
    expect(a.map((x) => [(x.slice?.y ?? NaN) + 0, x.slice?.height])).toEqual([
      [0, 225],
      [-112.5, 225],
    ]);
    const px = async (i: number, y: number) => {
      const png = PNG.sync.read(Buffer.from(await r.renderPageToPng(i, { dpi: 96 })));
      const k = (y * png.width + 100) * 4;
      return [png.data[k], png.data[k + 2]];
    };
    const end = await px(0, 198);
    const start = await px(1, 1);
    // 真ん中の色 (赤と青の半々) が、ページの境目の両側に来る
    for (const c of [end, start]) {
      expect(Math.abs(c[0] - 128)).toBeLessThan(12);
      expect(Math.abs(c[1] - 128)).toBeLessThan(12);
    }
  });

  it('clone と、ページをまたがない箱と、XSL-FO のブロックは、断片ごとに描く (つないだ箱を作らない)', async () => {
    const clone = await typesetHtml(page('<div class="g"></div>', 'div.g{background:linear-gradient(red, blue);height:300px;box-decoration-break:clone}'), { loadFont: loadCachedFont });
    expect(sliced(clone.areaTree).every((x) => !x.slice)).toBe(true);
    const one = await typesetHtml(page('<div class="g"></div>', 'div.g{background:linear-gradient(red, blue);height:100px}'), { loadFont: loadCachedFont });
    expect(sliced(one.areaTree).every((x) => !x.slice)).toBe(true);
    const fo = `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="150pt" page-height="150pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block background-image="url('data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2210%22 height=%2210%22/%3E')"><fo:block-container height="250pt"><fo:block>x</fo:block></fo:block-container></fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const f = await typesetFo(fo, { loadFont: loadCachedFont });
    expect(sliced(f.areaTree).every((x) => !x.slice)).toBe(true);
  });
});

describe('回り込みの横の行で分かれた行内の要素の断片', () => {
  it('行ごとの断片を、断片をつないだ箱 (行の長さの和) に描いて切り分ける', async () => {
    const r = await typesetHtml(
      page('<div class="fl"></div><p><span>aaa bbb ccc ddd eee fff ggg hhh iii jjj kkk lll mmm nnn</span></p>', '@page{size:300px 300px}body{margin:10px}.fl{float:left;width:100px;height:200px}p{margin:0}span{background:linear-gradient(to right, red, blue)}'),
      { loadFont: loadCachedFont },
    );
    const a = sliced(r.areaTree);
    expect(a.length).toBeGreaterThan(1);
    const total = a.reduce((s, x) => s + x.width, 0);
    let before = 0;
    for (const x of a) {
      // つないだ箱の幅は断片の幅の和、断片はつないだ箱の中の前の断片の分だけ右
      expect(x.slice?.width).toBeCloseTo(total, 3);
      expect(-(x.slice?.x ?? 0)).toBeCloseTo(before, 3);
      before += x.width;
    }
  });
});

describe('ページで分かれたブロックの影 (box-shadow。CSS Backgrounds 3 §7.2)', () => {
  // 右へ 20px・下へ 20px ずらした赤い影 (ぼかし無し)。箱は 300px で、2 ページに分かれる
  const html = (css: string) => page('<div class="s"></div>', `div.s{width:100px;height:300px;margin-top:50px;box-shadow:20px 20px 0 red;${css}}`);
  /** ページ i の、影の帯 (箱の右から 10px の所) の赤さ (赤から緑を引いた値) */
  const redAt = async (r: Awaited<ReturnType<typeof typesetHtml>>, i: number, y: number) => {
    const png = PNG.sync.read(Buffer.from(await r.renderPageToPng(i, { dpi: 96 })));
    const k = (y * png.width + 110) * 4;
    return png.data[k] - png.data[k + 1];
  };
  it('slice: 断片をつないだ箱の影を、断片の切れ目で切る (2 ページ目の初めも、1 ページ目から続く影)', async () => {
    const r = await typesetHtml(html(''), { loadFont: loadCachedFont });
    const shadowed: A[] = [];
    walkAreaTree(r.areaTree, (a) => {
      if ((a as unknown as { boxShadow?: unknown }).boxShadow) shadowed.push(a as unknown as A);
    });
    expect(shadowed).toHaveLength(2);
    expect(shadowed.every((a) => a.slice)).toBe(true);
    // 1 ページ目: 影は箱の上端から 20px 下で始まり、ページの終わりまで続く
    expect(await redAt(r, 0, 60)).toBeLessThan(30);
    expect(await redAt(r, 0, 198)).toBeGreaterThan(150);
    // 2 ページ目: 初めから影がある (つないだ箱の影の続き)。箱の終わり (150px) の 20px 下まで
    expect(await redAt(r, 1, 5)).toBeGreaterThan(150);
    expect(await redAt(r, 1, 165)).toBeGreaterThan(150);
    expect(await redAt(r, 1, 175)).toBeLessThan(30);
  });
  it('clone: 断片ごとに影を描く (2 ページ目の影は、断片の上端から 20px 下で始まる)', async () => {
    const r = await typesetHtml(html('box-decoration-break:clone'), { loadFont: loadCachedFont });
    expect(await redAt(r, 1, 5)).toBeLessThan(30);
    expect(await redAt(r, 1, 25)).toBeGreaterThan(150);
  });
});
