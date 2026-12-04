/**
 * 字の単位と行内要素の境目をまたぐ整形 (design/cross-boundary-shaping.md。CSS Text 3 §1.4・§7.3) と、点線の丸・新しい字の字の種類
 * (fontkitShaping.ts の 5〜7)。
 *  - 前後の字の単位を見て字形を決める書体の規則 (ベンガル文字の語の途中の母音記号・チベット文字の上の母音記号・ミャンマー文字の ၌ の前の空き)
 *  - 単位をまたぐ合字 (タイ文字の ฤๅ)
 *  - 要素の境目の後ろの結合文字 (e<span>&#x301;</span>)・ギリシャ文字とキリル文字の語・ベンガル文字の語の途中の印
 *  - 文法に合わない並びの点線の丸 (Microsoft の USE の仕様の IndicShapingInvalidCluster.txt の並び) と、Unicode 13〜15 の字
 * 字形の番号は、同じ書体を HarfBuzz 8.3.0 で組んだ結果 (hb-shape --features=-kern。手元で照らしたもの)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { cachedFont, defaultFontBuffer, doc, extraTestFont, fontBuffer, FAMILY } from './helpers';
import { FontManager } from '../src/fontManager';
import { Measurer } from '../src/measurer';
import { LayoutEngine } from '../src/layoutEngine';
import { typeset, type FontSpec } from '../src/index';
import type { Area, GlyphArea } from '../src/types';

const TELUGU = 'https://fonts.gstatic.com/s/notosanstelugu/v30/0FlxVOGZlE2Rrtr-HmgkMWJNjJ5_RyT8o8c7fHkeg-esVC5dzHkHIJQqrEntezbqQQ.ttf';
const toAB = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
let fonts: FontManager;
let engine: LayoutEngine;
beforeAll(async () => {
  fonts = new FontManager();
  await fonts.registerBuffer(FAMILY, 400, await fontBuffer(), false);
  const reg = async (fam: string, file: string) => fonts.registerBuffer(fam, 400, toAB(fs.readFileSync(file)), false);
  await reg('BengSerif', await extraTestFont('NotoSerifBengali-Regular-v31.ttf'));
  await reg('Tibt', await extraTestFont('NotoSerifTibetan-Regular-v24.ttf'));
  await reg('Mymr', await extraTestFont('NotoSansMyanmar-Regular-v27.ttf'));
  await reg('Thai', await extraTestFont('NotoSansThai-Regular-v29.ttf'));
  await reg('Deva', await extraTestFont('NotoSansDevanagari-Regular-v33.ttf'));
  await reg('Knda', await extraTestFont('NotoSansKannada-Regular-v32.ttf'));
  await reg('Sinh', await extraTestFont('NotoSansSinhala-Regular-v36.ttf'));
  await reg('Telu', await cachedFont('NotoSansTelugu-Regular-v30.ttf', TELUGU));
  engine = new LayoutEngine(fonts, new Measurer(fonts, 'fontkit'), { defaultFontFamily: FAMILY });
}, 300_000);

const glyphsOf = (children: unknown[], family: string, extra: object = {}): GlyphArea[] => {
  const out: GlyphArea[] = [];
  const visit = (a: Area) => {
    if (a.type === 'glyph') out.push(a);
    for (const c of (a as unknown as { children?: Area[] }).children ?? []) visit(c);
  };
  for (const c of engine.layout(doc([{ type: 'block', textAlign: 'start', fontFamily: family, latinLigatures: true, children, ...extra }] as never)).sheets[0].page.regionBody.children) visit(c);
  return out;
};
const ids = (text: string | unknown[], family: string) => glyphsOf(typeof text === 'string' ? [text] : text, family).flatMap((g) => g.glyphIds ?? []);

describe('前後の字の単位を文脈にして組む (書体の文脈の規則)', () => {
  it('ベンガル文字: 語の途中の母音記号 া・ে の字形が、後ろに字が続く形になる (HarfBuzz と同じ)', () => {
    expect(ids('মনোভাব', 'BengSerif')).toEqual([49, 66, 44, 59, 48, 59, 47]);
    expect(ids('স্বাধীনভাবে', 'BengSerif')).toEqual([434, 59, 43, 61, 44, 48, 59, 66, 47]);
    expect(ids('অধিকার', 'BengSerif')).toEqual([13, 60, 43, 25, 59, 51]);
    // 語末の া は語末の形のまま
    expect(ids('ভালো', 'BengSerif')).toEqual([48, 59, 66, 52, 478]);
  });
  it('チベット文字: 区切りの点 (ツェク) を挟んだ次の音節を見る、上の母音記号の形', () => {
    expect(ids('མཐོ་ཞིང', 'Tibt')).toEqual([29, 21, 1409, 1261, 35, 1403, 10]);
  });
  it('ミャンマー文字: ၌ の前に書体が足す空きの字形は、၌ の単位の字形になる (2 つの単位で数えない)', () => {
    expect(ids('ထိုသူတို့၌', 'Mymr')).toEqual([21, 369, 209, 34, 360, 20, 369, 398, 595, 62]);
    expect(ids('သို့သွား', 'Mymr').filter((g) => g === 592)).toHaveLength(1);
  });
  it('タイ文字の ฤๅ (単位をまたぐ標準の合字) は 1 つの単位にまとめて組む。合字を止めた書式では、まとめない', () => {
    const gs = glyphsOf(['ฤๅษี'], 'Thai');
    expect(gs.flatMap((g) => g.glyphIds ?? [])).toEqual([76, 99, 86]);
    expect(gs[0].text).toBe('ฤๅ');
    expect(glyphsOf(['ฤๅษี'], 'Thai', { latinLigatures: false }).flatMap((g) => g.glyphIds ?? [])).toEqual([74, 30, 99, 86]);
  });
  it('文脈の印は、エリアツリーの字の機能に残る (PDF・Canvas・SVG で同じ字形を描く)', () => {
    const g = glyphsOf(['মনোভাব'], 'BengSerif').find((x) => x.text === 'নো')!;
    expect(g.features?.some((f) => f.startsWith('~'))).toBe(true);
  });
  it('要素の境目をまたいでも文脈にする。罫線・余白の枠と、上げ下げのある境目では切る (CSS Text 3 §7.3)', () => {
    expect(ids(['ম', { type: 'inline', color: '#ff0000', children: ['নো'] }, 'ভাব'], 'BengSerif')).toEqual([49, 66, 44, 59, 48, 59, 47]);
    // 上げ下げのある境目 (vertical-align) では文脈を切る: নো の া は、単独の語末の形
    expect(ids(['ম', { type: 'inline', baselineShift: 2, children: ['নো'] }, 'ভাব'], 'BengSerif')).toEqual([49, 66, 44, 478, 48, 59, 47]);
  });
});

describe('要素の境目の後ろの字 (CSS Text 3 §1.4)', () => {
  const loadFont = async (spec: FontSpec) => defaultFontBuffer(path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
  const glyphs = async (body: string, lang = 'en') => {
    const r = await typeset(`<html lang="${lang}"><style>body{margin:0;font-size:10pt}</style><p>${body}</p></html>`, { loadFont, fetchImages: false, fetchStyles: false });
    const out: GlyphArea[] = [];
    const visit = (a: Area) => {
      if (a.type === 'glyph') out.push(a);
      for (const c of (a as unknown as { children?: Area[] }).children ?? []) visit(c);
    };
    visit(r.areaTree.sheets[0].page.regionBody as never);
    return out;
  };
  it('結合文字を、前の要素の基底の字とまとめて組む (書体が 1 つの字形に合成するときは、前の字の書式で描く)', async () => {
    const gs = await glyphs('e<span style="color:red">&#x301;</span>x');
    expect(gs.map((g) => g.text.normalize('NFC'))).toEqual(['é', 'x']);
    expect(gs[0].glyphIds).toHaveLength(1);
  });
  it('ギリシャ文字・キリル文字の語の見分けを、要素の境目をまたいでする (1 字の部分も欧文の書体)', async () => {
    const gs = await glyphs('日本<b>Р</b>оссия', 'ja');
    expect(gs.find((g) => g.text === 'Р')!.fontFamily).toBe('Tinos');
  });
  it('ベンガル文字: 要素の先頭の音節も、前の要素の字に続く語の途中なら、語頭の形にしない', () => {
    expect(ids(['ক', { type: 'inline', fontWeight: 400, color: '#ff0000', children: ['রে'] }], 'BengSerif')).toEqual([25, 66, 51]);
  });
});

describe('点線の丸と、新しい字の字の種類 (fontkitShaping.ts の 6・7)', () => {
  it('独立の母音字 + 母音記号の使わない並び (デーヴァナーガリーの अ + ा) に、点線の丸を補う', () => {
    expect(ids('अा', 'Deva')).toEqual([5, 762, 31]);
    // 正しい並び (आ) と、子音 + 母音記号には補わない
    expect(ids('आ', 'Deva')).not.toContain(762);
    expect(ids('का', 'Deva')).not.toContain(762);
  });
  it('Unicode 13〜15 の字: 単独の記号には点線の丸を補い、字には補わない (HarfBuzz と同じ)', () => {
    expect(ids('ೳ', 'Knda')).toEqual([481, 95]);
    expect(ids('ೱ', 'Knda')).toEqual([91]);
    expect(ids('ඁ', 'Sinh')).toEqual([631, 627]);
    expect(ids('ౝ్', 'Telu')).toEqual([102, 73]);
  });
});
