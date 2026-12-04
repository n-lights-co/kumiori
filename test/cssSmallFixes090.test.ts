/**
 * 0.8.0 で足した CSS の対応の小さな残り:
 *  - marks の構文 (none | [ crop || cross ]。CSS Paged Media 3 §7.2) を確かめる (cropx でトンボの余白だけ足さない。合わない値は読まない)
 *  - column-fill: balance-all (CSS Multicol 1 §7.1) を読む (balance と同じに組む)
 *  - :nth() と :nth-child() の An+B の空白は、B の符号の前後だけに書ける (CSS Syntax 3 §6.2)
 *  - footnote-display・footnote-policy の読めない値は、知らないプロパティでなく読めない値として警告する
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml } from '../src/index';
import { parseNth } from '../src/cssSelector';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const run = (css: string, body = '<p>本文</p>') => typesetHtml(`<!DOCTYPE html><html lang="ja"><head><style>${css}</style></head><body>${body}</body></html>`, { loadFont: loadCachedFont });
const codes = (r: { diagnostics: ReadonlyArray<{ code: string; message: string }> }) => r.diagnostics.filter((d) => d.code.startsWith('css/')).map((d) => `${d.code} ${d.message}`);

describe('CSS の小さな残り (0.9.0)', () => {
  // @page の宣言の読めない値は、警告には数えない (cssUnsupported.ts の決まり。規則と style 属性の宣言だけを数える)
  it('marks: 構文に合わない値 (cropx・crop crop・none crop) は読まない (トンボも余白も付けない)', async () => {
    const plain = await run('@page { size: 100mm 100mm; bleed: auto }');
    const crop = await run('@page { size: 100mm 100mm; marks: crop cross; bleed: auto }');
    expect(crop.areaTree.sheets[0].width).toBeGreaterThan(plain.areaTree.sheets[0].width);
    for (const bad of ['cropx', 'crop crop', 'none crop', 'cross,crop']) {
      const r = await run(`@page { size: 100mm 100mm; marks: ${bad}; bleed: auto }`);
      expect(r.areaTree.sheets[0].width, bad).toBe(plain.areaTree.sheets[0].width);
    }
    // キーワードは大文字・小文字を区別しない
    const upper = await run('@page { size: 100mm 100mm; marks: CROP; bleed: auto }');
    expect(upper.areaTree.sheets[0].width).toBe(crop.areaTree.sheets[0].width);
  });

  it('column-fill: balance-all を読む (警告しない。balance と同じに組む)', async () => {
    const body = `<div style="column-count: 2; height: 200pt">${'<p>行です。</p>'.repeat(6)}</div>`;
    const a = await run('div { column-fill: balance }', body);
    const b = await run('div { column-fill: balance-all }', body);
    expect(codes(b)).toEqual([]);
    expect(JSON.stringify(b.areaTree.sheets[0])).toBe(JSON.stringify(a.areaTree.sheets[0]));
  });

  it('An+B の空白は、B の符号の前後だけに書ける', () => {
    expect(parseNth(' 2n + 1 ')).toEqual([2, 1]);
    expect(parseNth('2n- 1')).toEqual([2, -1]);
    expect(parseNth('2n -1')).toEqual([2, -1]);
    expect(parseNth('-n+ 3')).toEqual([-1, 3]);
    expect(parseNth('2 n+1')).toBeUndefined();
    expect(parseNth('- n+1')).toBeUndefined();
    expect(parseNth('+ 5')).toBeUndefined();
    expect(parseNth('2n+ +1')).toBeUndefined();
  });

  it('footnote-display・footnote-policy の読めない値は、読めない値として警告する (知らないプロパティにしない)', async () => {
    const r = await run('.f { float: footnote; footnote-display: blok; footnote-policy: lines }', '<p>本文<span class="f">注</span></p>');
    const c = codes(r);
    expect(c.some((x) => x.startsWith('css/unknown-property'))).toBe(false);
    expect(c.filter((x) => x.startsWith('css/invalid-value')).join('\n')).toMatch(/footnote-display: blok[\s\S]*footnote-policy: lines|footnote-policy: lines[\s\S]*footnote-display: blok/);
  });
});
