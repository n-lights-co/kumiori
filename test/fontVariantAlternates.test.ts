/**
 * font-variant-alternates と @font-feature-values (CSS Fonts 4 §6.8・§6.9): 名前の付いた別の字形を、書体のファミリーごとの定義で引き、
 * OpenType の機能にする。値は別の字形の番号 (fontkit の GSUB の LookupType 3 の、何番目か)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { cascadeStyles, HTML_UA_CSS } from '../src/cssCascade';
import { importHtml } from '../src/htmlImport';
import { parseCss } from '../src/htmlPaged';
import { unsupportedCssReport } from '../src/cssUnsupported';
import { featureMap } from '../src/featureValues';
import { typesetHtml, type FontSpec, type GlyphArea, type Area } from '../src/index';
import { defaultFontBuffer, extraTestFont } from './helpers';

/** 読み込んだ段落の書式の機能の並び */
const featuresOf = (css: string, body = '<p>x</p>') => {
  const { document: d } = parseHTML(`<!doctype html><html><head></head><body>${body}</body></html>`);
  const r = importHtml(d as never, cascadeStyles(d as never, css, { uaCss: HTML_UA_CSS }), { css });
  const out: string[][] = [];
  const visit = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    const o = n as { fontFeatures?: string[]; children?: unknown[] };
    if (o.fontFeatures) out.push(o.fontFeatures);
    for (const c of o.children ?? []) visit(c);
  };
  for (const b of r.document.sequences[0].flow?.children ?? (r.document.sequences[0] as unknown as { children: unknown[] }).children ?? []) visit(b);
  return out.at(-1) ?? [];
};

const FFV = '@font-feature-values Foo, "Bar Baz" { @stylistic { alt-a: 2; one: 1 } @styleset { pair: 3 5; big: 21 } @character-variant { cv-x: 4 2; cv-y: 7 } @swash { fancy: 3 } @ornaments { orn: 1 } @annotation { circ: 2 } }';

describe('@font-feature-values と font-variant-alternates', () => {
  it('名前を、要素の font-family の書体の定義で引き、機能にする', () => {
    expect(featuresOf(`${FFV} p { font-family: Foo, serif; font-variant-alternates: stylistic(alt-a) historical-forms }`)).toEqual(['salt=2', 'hist']);
    expect(featuresOf(`${FFV} p { font-family: "Bar Baz"; font-variant-alternates: styleset(pair, big) character-variant(cv-x, cv-y) }`)).toEqual(['ss03', 'ss05', 'cv04=2', 'cv07']);
    expect(featuresOf(`${FFV} p { font-family: Foo; font-variant-alternates: swash(fancy) ornaments(orn) annotation(circ) }`)).toEqual(['swsh=3', 'cswh=3', 'ornm', 'nalt=2']);
  });
  it('定義の無いファミリー・名前は無視する。後に書いた規則が勝つ', () => {
    expect(featuresOf(`${FFV} p { font-family: Other; font-variant-alternates: stylistic(alt-a) }`)).toEqual([]);
    expect(featuresOf(`${FFV} p { font-family: Foo; font-variant-alternates: stylistic(nope) }`)).toEqual([]);
    expect(featuresOf(`${FFV} @font-feature-values Foo { @stylistic { alt-a: 5 } } p { font-family: Foo; font-variant-alternates: stylistic(alt-a) }`)).toEqual(['salt=5']);
  });
  it('font-variant の一括指定でも書ける。font-feature-settings が後から値を上書き・止める', () => {
    expect(featuresOf(`${FFV} p { font-family: Foo; font-variant: small-caps stylistic(alt-a) }`)).toEqual(['salt=2']);
    expect(featuresOf(`${FFV} p { font-family: Foo; font-variant-alternates: stylistic(alt-a); font-feature-settings: "salt" 4 }`)).toEqual(['salt=4']);
    expect(featuresOf(`${FFV} p { font-family: Foo; font-variant-alternates: historical-forms; font-feature-settings: "hist" off }`)).toEqual([]);
  });
  it('定義の値の数の範囲 (stylistic は 1 つ・character-variant は 2 つまで) に合わない宣言は無視する', () => {
    const r = parseCss('@font-feature-values F { @stylistic { a: 1 2; b: 3 } @character-variant { c: 1 2 3; d: 2 } @nope { e: 1 } }').fontFeatureValues![0];
    expect(r.families).toEqual(['f']);
    expect(r.values.stylistic).toEqual({ b: [3] });
    expect(r.values['character-variant']).toEqual({ d: [2] });
  });
  it('書き方の確かめ', () => {
    expect(unsupportedCssReport(parseCss('p { font-variant-alternates: stylistic(a) styleset(b, c) historical-forms }'))).toEqual({ unsupported: {}, unknown: {}, invalid: {} });
    for (const bad of ['stylistic(a, b)', 'historical-forms historical-forms', 'styleset()', 'foo(a)', 'stylistic(1a)'])
      expect(Object.keys(unsupportedCssReport(parseCss(`p { font-variant-alternates: ${bad} }`)).invalid)).toHaveLength(1);
  });
  it('値の付いた機能を、整形に渡す形にする (featureMap)', () => {
    expect(featureMap(['salt=2', 'hist', 'cv04=1', 'ss01=0'])).toEqual({ salt: 2, hist: true, cv04: true, ss01: false });
  });
});

describe('別の字形で組む (書体の機能)', () => {
  let cjk: Uint8Array;
  beforeAll(async () => {
    cjk = new Uint8Array(fs.readFileSync(await extraTestFont('NotoSansCJKsc-Regular-2.004.otf')));
  }, 600_000);
  const loadFont = async (spec: FontSpec) => defaultFontBuffer(path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
  const ids = async (css: string, text: string) => {
    const r = await typesetHtml(`<html><style>@font-face{font-family:CJK;src:url(cjk.otf)} body{margin:0;font:10pt CJK} ${css}</style><body><p>${text}</p></body></html>`, { loadFont, fetchImages: false, fetchStyles: false, files: [{ name: 'cjk.otf', data: cjk }] });
    const out: number[] = [];
    const visit = (a: Area) => {
      if (a.type === 'glyph') out.push(...((a as GlyphArea).glyphIds ?? []));
      for (const c of (a as unknown as { children?: Area[] }).children ?? []) visit(c);
    };
    visit(r.areaTree.sheets[0].page.regionBody as never);
    return out;
  };
  it('historical-forms は hist の字形で組む (書体に機能がある字だけ変わる)', async () => {
    // 汎 CJK の書体の hist の対象の字 (注音字母の ㄧ U+3127)
    const text = 'ㄧ';
    const plain = await ids('', text);
    const hist = await ids('p { font-variant-alternates: historical-forms }', text);
    expect(plain.length).toBe(hist.length);
    expect(hist).not.toEqual(plain);
  });
});
