/**
 * fo:color-profile と rgb-icc()・rendering-intent。
 * XSL 1.1 §6.4.4 (宣言したプロファイルが使えればその色、使えなければ sRGB の代わりの色)・§5.10.2 rgb-icc・§7.18.2 color-profile-name・
 * §7.18.3 rendering-intent。PDF は ICCBased の色空間 (ISO 32000-1 §8.6.5.5) と ri の命令 (§8.6.5.8)。https://www.w3.org/TR/xsl11/
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { PDFDocument, PDFDict, PDFName, PDFArray } from 'pdf-lib';
import { importXslFo } from '../src/xslfoImport';
import { LayoutEngine } from '../src/layoutEngine';
import { AssetStore } from '../src/assets';
import { renderPdf } from '../src/pdfRenderer';
import { srgbProfile } from '../src/srgbIcc';
import { parseColor } from '../src/color';
import { makeEngine, FAMILY, pageOps } from './helpers';

let E: Awaited<ReturnType<typeof makeEngine>>;
beforeAll(async () => {
  E = await makeEngine();
});

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
const fo = (decl: string, body: string) =>
  `<?xml version="1.0"?><fo:root ${NS}><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
  `<fo:declarations>${decl}</fo:declarations><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;

describe('fo:color-profile の読み込み', () => {
  it('宣言したプロファイルの名前の rgb-icc() は、プロファイルの色 (代わりの sRGB を持つ) にする', () => {
    const r = importXslFo(fo('<fo:color-profile color-profile-name="p" src="url(p.icc)" rendering-intent="perceptual"/>', '<fo:block background-color="rgb-icc(255, 0, 0, p, 0.2, 0.4, 0.6)">a</fo:block>'), parse, { compat: 'spec' });
    const bg = (r.document.sequences[0].flow.children[0] as { backgroundColor?: string }).backgroundColor!;
    const c = parseColor(bg);
    expect(c).toMatchObject({ mode: 'rgb', r: 1, g: 0, b: 0, icc: { src: 'p.icc', intent: 'perceptual', comps: [0.2, 0.4, 0.6] } });
    expect(r.report.colorProfiles).toEqual(['p.icc']);
    expect(r.report.unsupported).toEqual({});
  });
  it('宣言していない名前は、これまでどおり代わりの sRGB。知らない rendering-intent は報告する', () => {
    const r = importXslFo(fo('<fo:color-profile color-profile-name="p" src="p.icc" rendering-intent="vivid"/>', '<fo:block color="rgb-icc(0, 0, 255, q, 0.2, 0.4, 0.6)">a</fo:block>'), parse, { compat: 'spec' });
    expect((r.document.sequences[0].flow.children[0] as { color?: string }).color).toBe('rgb(0,0,255)');
    expect(r.report.unsupported).toEqual({ 'rendering-intent="vivid"': 1 });
    expect(r.report.colorProfiles).toBeUndefined();
  });
});

describe('PDF の ICCBased の色空間', () => {
  const pdfOf = async (withProfile: boolean) => {
    const r = importXslFo(fo('<fo:color-profile color-profile-name="p" src="p.icc" rendering-intent="relative-colorimetric"/>', '<fo:block background-color="rgb-icc(255, 0, 0, p, 0.2, 0.4, 0.6)" color="rgb-icc(0, 0, 0, p, 0, 0, 0.5)">a</fo:block>'), parse, { compat: 'spec' });
    const assets = new AssetStore();
    if (withProfile) assets.registerFile('p.icc', srgbProfile());
    const tree = new LayoutEngine(E.fonts, E.measurer, { defaultFontFamily: FAMILY, assets }).layout(r.document);
    const warnings: string[] = [];
    const pdf = await PDFDocument.load(await renderPdf(tree, E.fonts, { assets, warnings }));
    return { pdf, ops: pageOps(pdf), warnings };
  };
  it('プロファイルがあれば、ICCBased の色空間で成分を書き、ri で色の移し方を書く', async () => {
    const { pdf, ops, warnings } = await pdfOf(true);
    expect(ops).toMatch(/\/RelativeColorimetric ri\s+\/KmIcc0 cs\s+0\.2 0\.4 0\.6 scn/);
    expect(ops).toMatch(/\/KmIcc0 cs\s+0 0 0\.5 scn/);
    const cs = pdf.getPage(0).node.Resources()!.lookup(PDFName.of('ColorSpace'), PDFDict).lookup(PDFName.of('KmIcc0'), PDFArray);
    expect(cs.lookup(0)).toBe(PDFName.of('ICCBased'));
    expect(warnings).toEqual([]);
  });
  it('プロファイルが無ければ、代わりの sRGB で描いて知らせる', async () => {
    const { ops, warnings } = await pdfOf(false);
    expect(ops).not.toMatch(/KmIcc/);
    expect(ops).toMatch(/1 0 0 rg/);
    expect(warnings).toEqual(['色のプロファイル p.icc が見つからないので、代わりの sRGB の色で描きます']);
  });
});
