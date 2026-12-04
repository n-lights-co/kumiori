/**
 * 言語ごとの組み方の確かめ (台帳 CSS-27 の (6)): 韓国語の約物の詰め・中点類と両端揃え (W3C の KLREQ。Requirements for Hangul Text Layout and Typography)、
 * 繁体字中国語の横書きのぶら下げ (CSS Text 3 §8.2)、モンゴル文字の両端揃えと縦書きの数字 (CSS Text 3 §7.3・UAX #50)。
 * 書体は、テストが取得する Noto Sans KR・TC・Mongolian (.cache/fonts)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { typeset, type FontSpec } from '../src/index';
import type { Area, GlyphArea } from '../src/types';
import { cachedFont, defaultFontBuffer, extraTestFont } from './helpers';

const NOTO_SANS_TC = 'https://fonts.gstatic.com/s/notosanstc/v40/-nFuOG829Oofr2wohFbTp9ifNAn722rq0MXz76Cy_Co.ttf';

const loadFont = async (spec: FontSpec) => defaultFontBuffer(path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
let files: Array<{ name: string; data: Uint8Array }>;
beforeAll(async () => {
  files = [
    { name: 'kr.ttf', data: new Uint8Array(fs.readFileSync(await extraTestFont('NotoSansKR-Regular-v40.ttf'))) },
    { name: 'tc.ttf', data: new Uint8Array(fs.readFileSync(await cachedFont('NotoSansTC-Regular-v40.ttf', NOTO_SANS_TC))) },
    { name: 'mn.ttf', data: new Uint8Array(fs.readFileSync(await extraTestFont('NotoSansMongolian-Regular-v23.ttf'))) },
  ];
}, 300_000);

type G = GlyphArea & { left: number; top: number };
async function glyphs(lang: string, body: string, css = ''): Promise<G[]> {
  const html = `<html lang="${lang}"><style>@font-face{font-family:KR;src:url(kr.ttf)}@font-face{font-family:TC;src:url(tc.ttf)}@font-face{font-family:MN;src:url(mn.ttf)} body{margin:0} p{text-indent:0} ${css}</style><body>${body}</body></html>`;
  const r = await typeset(html, { loadFont, fetchImages: false, fetchStyles: false, files });
  const out: G[] = [];
  const visit = (a: Area, ox: number, oy: number) => {
    if (a.type === 'glyph') out.push(Object.assign(a, { left: ox + a.x, top: oy + a.y }));
    for (const c of (a as unknown as { children?: Area[] }).children ?? []) visit(c, ox + a.x, oy + a.y);
  };
  visit(r.areaTree.sheets[0].page.regionBody as never, 0, 0);
  return out;
}
const r2 = (v: number) => Math.round(v * 100) / 100 + 0;

describe('韓国語の約物の詰め (KLREQ の「Principles for Before/After Space Adjustment when Hangul Opening Parentheses, Closing Parentheses or Middle Dots are Consecutive」)', () => {
  // Noto Sans KR の括弧は全角の字幅で、字面は枠の片側 (和文の書体と同じ作り)。字の大きさ 10pt
  it('閉じ括弧 + 開き括弧は二分、閉じ + 閉じは間を空けず後ろに二分、開き + 開きは間を空けず前に二分', async () => {
    const g = await glyphs('ko', '<p style="font:10pt KR;width:300pt">가」「나」」다「「라</p>');
    const at = (k: number) => r2(g[k + 1].left - g[k].left);
    const t = g.map((x) => x.text);
    // 」「: 」は二分 (5pt) に詰め、「 の前の二分のアキが間に残る
    expect(at(t.indexOf('」'))).toBe(5);
    // 」」: 前の 」 を二分に詰める (間を空けない)。後ろの 」 は全角 (後ろの二分のアキ)
    const k2 = t.indexOf('」', t.indexOf('나'));
    expect([at(k2), at(k2 + 1)]).toEqual([5, 10]);
    // 「「: 前の 「 は前の二分のアキを残し、後ろの 「 の前のアキを詰める
    const k3 = t.indexOf('「', t.indexOf('다'));
    expect(at(k3)).toBe(5);
  });
  it('両端揃えで、ハングルの字間に配る。括弧の前後には配らない', async () => {
    const g = await glyphs('ko', '<p style="font:10pt KR;width:100pt;text-align:justify">가나다라마바사아「자차」카타파하가나다라마바사</p>');
    const line1 = g.filter((x) => x.top === g[0].top);
    const gaps = line1.slice(1).map((x, k) => r2(x.left - (line1[k].left + line1[k].advance)));
    // ハングルどうしの間は広がる
    expect(Math.max(...gaps)).toBeGreaterThan(0);
    const t = line1.map((x) => x.text);
    const open = t.indexOf('「');
    if (open > 0) expect(gaps[open - 1]).toBe(0);
  });
});

describe('韓国語の中点類 (KLREQ の cl-07)', () => {
  // Noto Sans KR のハングルの送りは 0.92em (9.2pt)
  it('lang が ko の · (U+00B7) は、和文の中点類と同じに、字面を中央に置いた全角の字幅にし、終わり括弧との間は四分にする', async () => {
    const g = await glyphs('ko', '<p style="font:10pt KR;width:300pt">가·나」·다</p>');
    const t = g.map((x) => x.text);
    const at = (ch: string, from = 0) => g[t.indexOf(ch, from)];
    // 가 + · (10pt)
    expect(r2(at('나').left - at('가').left)).toBe(19.2);
    // · の字面は、全角の枠の中央
    const dot = at('·');
    expect(dot.left - at('가').left).toBeCloseTo(9.2 + (10 - dot.advance) / 2, 1);
    // 」 (後ろの二分を詰めて 5pt) + · (10pt): 」と · の字面の間は四分 (KLREQ・JLREQ §3.1.4)
    expect(r2(at('다').left - at('」').left)).toBe(15);
  });
  it('全角の ： ； は、字形の墨の位置 (枠の中央) で中点類になる。半角の : と、ko でない文の · は、欧文の字幅のまま', async () => {
    const ko = await glyphs('ko', '<p style="font:10pt KR;width:300pt">가：「나」：다:라</p>');
    const t = ko.map((x) => x.text);
    // ： (10pt) + 「 (前の二分を詰めて 5pt): 中点類 + 始め括弧類の間は四分
    expect(r2(ko[t.indexOf('나')].left - ko[t.indexOf('：')].left)).toBe(15);
    expect(r2(ko[t.indexOf('라')].left - ko[t.indexOf(':')].left)).toBeLessThan(5);
    const en = await glyphs('en', '<p style="font:10pt KR;width:300pt">가·나</p>');
    expect(r2(en[2].left - en[0].left)).toBe(14.81);
  });
});

describe('繁体字中国語の横書きのぶら下げ (CSS Text 3 §8.2 の hanging-punctuation: allow-end)', () => {
  it('行に入らない句点 (字面が枠の中央の 。) を、行の外へぶら下げる。ぶら下げない指定では次の行へ送る', async () => {
    const hang = await glyphs('zh-TW', '<p style="font:10pt TC;width:50pt;hanging-punctuation:allow-end">中文中文中。文字</p>');
    const dot = hang.find((x) => x.text === '。')!;
    expect(dot.top).toBe(hang[0].top);
    // 5 字 (50pt) の後ろ、行の外
    expect(r2(dot.left - hang[0].left)).toBe(50);
    const none = await glyphs('zh-TW', '<p style="font:10pt TC;width:50pt;hanging-punctuation:none">中文中文中。文字</p>');
    expect(none.find((x) => x.text === '。')!.top).toBeGreaterThan(none[0].top);
  });
});

describe('モンゴル文字の両端揃えと縦書きの数字', () => {
  it('両端揃えで、語の間 (空白) だけを広げる (つながる字の語の中は広げない。CSS Text 3 §7.3)。数字は横倒し (UAX #50 の R)', async () => {
    const g = await glyphs('mn', '<div style="writing-mode:vertical-lr;height:120pt;font:10pt MN"><p style="text-align:justify">ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ 2026 ᠣᠨ ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ ᠬᠦᠮᠦᠨ ᠡᠷᠬᠡ</p></div>');
    const line1 = g.filter((x) => x.left === g[0].left);
    // 1 行目は、ブロックの長さ (120pt) までそろえる
    const last = line1[line1.length - 1];
    expect(r2(last.top + last.height - line1[0].top)).toBe(120);
    // 語 (つながる字の並び) は 1 つの字で、その送りは字の大きさで測った長さのまま。広がるのは空白の後ろだけ
    for (let k = 0; k + 1 < line1.length; k++) {
      const gap = r2(line1[k + 1].top - (line1[k].top + line1[k].height));
      if (line1[k].text !== ' ') expect(gap).toBe(0);
    }
    expect(line1.filter((x) => /\d/.test(x.text)).every((x) => x.rotation === 90)).toBe(true);
  });
});
