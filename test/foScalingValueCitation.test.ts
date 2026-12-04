/**
 * fo:scaling-value-citation と、倍率のプロパティ (scale-option・intrinsic-scale-value・allowed-width-scale・allowed-height-scale)。
 * XSL 1.1 §6.6.15 (画像に当てた倍率に intrinsic-scale-value を掛け、整数のパーセントにして、数の書式で出す)・§7.30.14 scale-option・
 * §7.30.9 intrinsic-scale-value・§7.15.1 allowed-height-scale・§7.15.2 allowed-width-scale・§7.15.5 content-width (scale-to-fit は、
 * 使ってよい倍率のうち、枠に収まる最大のもの)。https://www.w3.org/TR/xsl11/
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';
import { LayoutEngine } from '../src/layoutEngine';
import { AssetStore } from '../src/assets';
import { makeEngine, FAMILY } from './helpers';
import type { Area } from '../src/types';

let engine: LayoutEngine;
beforeAll(async () => {
  const E = await makeEngine();
  const assets = new AssetStore();
  // 400 × 200 px (96dpi で 300pt × 150pt) の画像
  assets.register('pic.png', { mime: 'image/png', bytes: new Uint8Array([0]), width: 400, height: 200 });
  engine = new LayoutEngine(E.fonts, E.measurer, { defaultFontFamily: FAMILY, assets });
});

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root ${NS} font-size="10pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="200mm" page-height="200mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
  `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
const texts = (a: Area): string => {
  const g = a as unknown as { type: string; text?: string; children?: Area[] };
  return g.type === 'glyph' ? (g.text ?? '') : (g.children ?? []).map(texts).join('');
};
const images = (a: Area): Array<{ width: number; height: number }> => {
  const g = a as unknown as { type: string; width: number; height: number; children?: Area[] };
  return g.type === 'image' ? [{ width: g.width, height: g.height }] : (g.children ?? []).flatMap(images);
};
const run = (body: string) => {
  const r = importXslFo(fo(body), parse, { compat: 'spec' });
  const t = engine.layout(r.document);
  const page = t.sheets[0].page.regionBody;
  return { text: texts(page), images: images(page), unsupported: r.report.unsupported, warnings: t.warnings ?? [], codes: (t.diagnostics ?? []).map((d) => d.code) };
};
const pic = (attrs: string) => `<fo:block><fo:external-graphic id="g" src="pic.png" ${attrs}/></fo:block>`;

describe('fo:scaling-value-citation', () => {
  it('画像に当てた倍率を、整数のパーセントで出す (後ろの画像も引く)', () => {
    const r = run(`<fo:block>[<fo:scaling-value-citation ref-id="g"/>]</fo:block>` + pic('content-width="75pt"'));
    expect(r.text).toContain('[25]');
    expect(r.unsupported).toEqual({});
    expect(r.warnings).toEqual([]);
  });

  it('scale-option="height" は高さの倍率、intrinsic-scale-value を掛ける。format の書式で出す', () => {
    const r = run(pic('width="150pt" height="30pt" content-width="scale-to-fit" content-height="scale-to-fit" scaling="non-uniform"') + `<fo:block>[<fo:scaling-value-citation ref-id="g"/>|<fo:scaling-value-citation ref-id="g" scale-option="height"/>|<fo:scaling-value-citation ref-id="g" intrinsic-scale-value="200%" format="i"/>]</fo:block>`);
    // 幅 150/300 = 50%、高さ 30/150 = 20%、50% × 200% = 100 (i の書式で c)
    expect(r.text).toContain('[50|20|c]');
  });

  it('引く画像が無ければ、警告を出して ? で組む', () => {
    const r = run(`<fo:block>[<fo:scaling-value-citation ref-id="none"/>]</fo:block>`);
    expect(r.text).toContain('[?]');
    expect(r.codes).toEqual(['layout/missing-id']);
  });
});

describe('allowed-width-scale・allowed-height-scale', () => {
  it('scale-to-fit は、使ってよい倍率のうち、枠に収まる最大のものにする', () => {
    // 枠 120pt の幅に収める倍率は 40%。使ってよいのは 25%・50%: 25%
    const r = run(pic('width="120pt" content-width="scale-to-fit" allowed-width-scale="50% 25%"') + `<fo:block><fo:scaling-value-citation ref-id="g"/></fo:block>`);
    expect(r.images[0].width).toBeCloseTo(75, 3);
    expect(r.text).toContain('25');
  });
  it('any は、ほかの値で収まらないときだけ使う。初期値 (any) と、枠に合わせない画像には効かない', () => {
    expect(run(pic('width="120pt" content-width="scale-to-fit" allowed-width-scale="60% any"')).images[0].width).toBeCloseTo(120, 3);
    expect(run(pic('width="120pt" content-width="scale-to-fit"')).images[0].width).toBeCloseTo(120, 3);
    expect(run(pic('content-width="120pt" allowed-width-scale="25%"')).images[0].width).toBeCloseTo(120, 3);
  });
  it('縦横の比を保つときは、幅と高さの両方の並びで使ってよい倍率', () => {
    const r = run(pic('width="200pt" height="100pt" content-width="scale-to-fit" content-height="scale-to-fit" allowed-width-scale="60% 30% 10%" allowed-height-scale="30% 10%"'));
    expect(r.images[0].width).toBeCloseTo(90, 3);
    expect(r.images[0].height).toBeCloseTo(45, 3);
  });
});

describe('枠に収まる使ってよい倍率が無いとき', () => {
  it('仕様モードは使ってよい最小の値、互換モードは最大の値 (アンテナハウスの組み方)', () => {
    const body = pic('width="40pt" content-width="scale-to-fit" allowed-width-scale="100% 75%"');
    expect(run(body).images[0].width).toBeCloseTo(225, 3);
    const r = importXslFo(fo(body), parse, { compat: 'antenna' });
    const t = engine.layout(r.document);
    expect(images(t.sheets[0].page.regionBody)[0].width).toBeCloseTo(300, 3);
  });
});
