/**
 * メタファイル (WMF・EMF) と CGM の中の画素の画像を、SVG の文に base64 で入れずに、別の画像として持って名前で参照する
 * (図形で描く道 (Node・Worker)。大きな画素の画像で、画素の数倍の文字列を作らない)
 */
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { AssetStore } from '../src/assets';
import { emfToSvg } from '../src/metafile';
import { cgmToSvg } from '../src/cgm';
import { cgmCellRuns, emfRle } from './metafileExpansionInputs';
import { LayoutEngine } from '../src/layoutEngine';
import { FAMILY, doc, makeEngine } from './helpers';

const parse = (s: string) => new DOMParser().parseFromString(s, 'image/svg+xml') as never;

describe('メタファイルの中の画素の画像を名前で参照する', () => {
  it('images を渡すと、SVG の href はその関数の返す名前になり、base64 を含まない (渡さなければ data: の URI)', () => {
    const got: Array<[string, number]> = [];
    const svg = emfToSvg(emfRle(300, 200), undefined, undefined, undefined, (mime, bytes) => (got.push([mime, bytes.length]), `img-${got.length}`))!;
    expect(got).toHaveLength(1);
    expect(got[0][0]).toBe('image/png');
    expect(svg).toContain('href="img-1"');
    expect(svg).not.toContain('base64');
    expect(emfToSvg(emfRle(300, 200))!).toContain('data:image/png;base64,');
    // CGM の CELL ARRAY も同じ
    const cg = cgmToSvg(cgmCellRuns(64, 8), () => 'cell-1');
    expect(cg?.svg).toContain('href="cell-1"');
    expect(cg?.svg).not.toContain('base64');
  });

  it('置き場に読み込んだ EMF は、中の画像を別の画像として登録し、PDF に画像として入れる', async () => {
    const assets = new AssetStore({ parseXml: parse });
    const a = (await assets.addBlob('fig.emf', new Blob([emfRle(300, 200) as BlobPart])))!;
    expect(a.mime).toBe('image/svg+xml');
    const text = new TextDecoder().decode(a.bytes);
    expect(text).not.toContain('base64');
    const href = /href="(kumiori-embedded:[^"]+)"/.exec(text)?.[1];
    expect(href).toBe('kumiori-embedded:fig.emf:1');
    const png = assets.get(href!)!;
    expect([png.mime, png.width, png.height]).toEqual(['image/png', 300, 200]);
    // PDF: 図の中の画像を Image XObject で描く
    const { PDFDocument, PDFName, PDFRawStream } = await import('pdf-lib');
    const { renderPdf } = await import('../src/pdfRenderer');
    const { fonts, measurer } = await makeEngine();
    const engine = new LayoutEngine(fonts, measurer, { defaultFontFamily: FAMILY, assets });
    const tree = engine.layout(doc([{ type: 'block', children: [{ type: 'image', src: 'fig.emf', width: 150, height: 100 }] }] as never));
    const pdf = await PDFDocument.load(await renderPdf(tree, fonts, { subset: false, assets, parseXml: parse }));
    const images = pdf.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
    expect(images.length).toBeGreaterThan(0);
    // SVG の出力: 図の中の画像を、出力の SVG の image に書く (置き場の中だけの名前は、出力に出さない)
    const { renderSheetToSvg } = await import('../src/svgRenderer');
    const out = await renderSheetToSvg(tree.sheets[0], fonts, { assets, parseXml: parse });
    expect(out).toContain('data:image/png;base64,');
    expect(out).not.toContain('kumiori-embedded:');
  });
});
