/**
 * 背景の SVG の data: URL (CSS Values 4 §4.5.1・CSS Syntax 3 §4.3.6・RFC 2397):
 * url("data:image/svg+xml,%3Csvg xmlns='…'%3E…") のように、引用符の中にもう一方の引用符を書いた URL を、背景の画像として描く。
 * 前は url() の中身を、もう一方の引用符で終わりとして読み、警告なしに描かなかった
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { firstCssUrl, wholeCssUrl } from '../src/cssUrlScan';
import { near, paintHtml, prepareFonts } from './paintPixels';

beforeAll(prepareFonts, 300_000);

const page = (css: string) =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>t</title><style>@page { size: 200pt 200pt; margin: 0 } body { margin: 0 } div { width: 100pt; height: 40pt; margin: 10pt } ${css}</style></head><body><div class="a"></div><div class="b"></div></body></html>`;

describe('url() の中身の読み方', () => {
  it('引用符の中の、もう一方の引用符・括弧・空白は中身', () => {
    expect(firstCssUrl(`url("a'b (c).svg")`)?.[1]).toBe("a'b (c).svg");
    expect(firstCssUrl(`x url('a"b') y`)?.[1]).toBe('a"b');
    expect(wholeCssUrl(`url( "a b" )`)?.[1]).toBe('a b');
    // 引用符の無い中身は、最初の ) まで (前後の空白は除く。引用符・括弧は書けない)
    expect(firstCssUrl('url( a.png )')?.[1]).toBe('a.png');
    expect(firstCssUrl("url(a'b)")).toBeNull();
    expect(firstCssUrl('url("")')).toBeNull();
    // 読めない url( の後ろの url() は読む
    expect(firstCssUrl('url("a url(b.png)')?.[1]).toBe('b.png');
  });
  it('閉じない url(" を並べた値も、長さに比例した時間で読む', () => {
    const v = 'url("'.repeat(200_000);
    const t = performance.now();
    expect(firstCssUrl(v)).toBeNull();
    expect(firstCssUrl('url('.repeat(200_000))).toBeNull();
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe('背景の SVG の data: URL', () => {
  it('% で書いた SVG の中に \' の属性があっても描く', async () => {
    const svg = "%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10'%3E%3Crect width='10' height='10' fill='red'/%3E%3C/svg%3E";
    const { r, pic } = await paintHtml(page(`.a { background: url("data:image/svg+xml,${svg}") }`));
    expect(near(pic.at(30, 30), [255, 0, 0])).toBe(true);
    expect(r.warnings).toEqual([]);
  });
  it('\' で囲み、中に " の属性を生のまま書いた SVG も描く (計算値は \' で囲む)', async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="blue"/></svg>`;
    const { r, pic } = await paintHtml(page(`.b { background-image: url('data:image/svg+xml;utf8,${svg}') }`));
    expect(near(pic.at(30, 90), [0, 0, 255])).toBe(true);
    expect(r.warnings).toEqual([]);
  });
});
