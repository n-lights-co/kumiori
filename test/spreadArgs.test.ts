/**
 * 入力の長さで決まる並びを関数の引数に広げない (src/arrayLoop.ts)。広げると、並びが約 12 万を超えるとスタックを使い切り、
 * 文書の全体が「呼び出しのスタックが尽きた」のエラーで組めなかった (右から左の字の長い行・min() の多い引数・タイ文字の長い並び・多くの option)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { visualOrder, resolveLevels, lineLevels } from '../src/bidi';
import { fromCharCodes, fromCodePoints } from '../src/arrayLoop';
import { complexContextBreaks } from '../src/lineBreak';
import { DEFAULT_FONTS, typesetFo, typesetHtml } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

describe('引数に広げない', () => {
  it('右から左の字が 1 行に 15 万字並んでも、表示の順を作れる', () => {
    const n = 150_000;
    const cps = new Array(n).fill(0x5d0);
    const p = resolveLevels(cps, 'ltr');
    const order = visualOrder(lineLevels(p, 0, n));
    expect(order[0]).toBe(n - 1);
    expect(order[n - 1]).toBe(0);
  });
  it('字の番号の並びの文字列を、塊ごとに作る', () => {
    const cps = Array.from({ length: 300_000 }, (_, k) => 0x41 + (k % 26));
    expect(fromCodePoints(cps)).toBe(cps.map((c) => String.fromCharCode(c)).join(''));
    expect(fromCharCodes(Uint8Array.from(cps))).toHaveLength(300_000);
    // タイ文字の長い並び
    expect(complexContextBreaks(new Array(150_000).fill(0xe01), () => 'th')).not.toBeNull();
  });
  it('min()・max() の引数が 15 万個でも、文書の全体を止めない', async () => {
    const args = Array.from({ length: 150_000 }, () => '1px').join(',');
    const r = await typesetHtml(`<!doctype html><html lang="en"><head><title>t</title><style>p{margin-left:max(${args})}</style></head><body><p style="width:min(${args})">x</p></body></html>`, { loadFont: loadCachedFont });
    expect(r.pageCount).toBe(1);
  }, 120_000);
  it('グリッドの線の名前が 15 万個でも、文書の全体を止めない', async () => {
    const names = Array.from({ length: 150_000 }, (_, k) => `n${k}`).join(' ');
    const r = await typesetHtml(`<!doctype html><html lang="en"><head><title>t</title></head><body><div style="display:grid;grid-template-columns:[${names}] 10px;grid-template-areas:'a' [${names}]"><p>x</p></div></body></html>`, { loadFont: loadCachedFont });
    expect(r.pageCount).toBe(1);
  }, 120_000);
  it('フォームの欄の文字が 20 万字でも、文書の全体を止めない (PDF の文字列を文字にするとき)', async () => {
    const v = 'a'.repeat(200_000);
    const fo = `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="210mm" page-height="297mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block><axf:form-field field-type="text" field-name="t" field-default-text="${v}" width="100pt" height="12pt"/></fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const r = await typesetFo(fo, { loadFont: loadCachedFont });
    expect(r.pageCount).toBe(1);
    expect((await r.toPdf()).length).toBeGreaterThan(0);
  }, 120_000);
});
