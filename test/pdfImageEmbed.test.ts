/**
 * PDF の画像を、組んだ PDF に Form XObject として埋め込む (design/pdf-as-image.md の 2 節):
 * 箱を BBox にした Form、回転の行列、持ち込まないもの (注釈と、注釈から届く元の文書のページ)、MCID を外すこと、
 * 同じページは 1 つの Form、埋め込んでいない書体の知らせ、画面・SVG・PNG の仮の枠。試験の PDF は pdf-lib で作る (pdfImageFixtures.ts)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFOperator, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';
import { DEFAULT_FONTS, typeset, typesetToPdf } from '../src/index';
import { pdfImageMatrix, withoutMcids } from '../src/pdfImageEmbed';
import { ensureFonts, loadCachedFont, pageOps } from './helpers';
import { makePdf, rawPdf } from './pdfImageFixtures';
import { expectWithin } from './timing';

beforeAll(async () => {
  await ensureFonts(DEFAULT_FONTS.base);
}, 300_000);
const loadFont = loadCachedFont;
const html = (body: string) => `<!doctype html><html lang="ja"><head><title>t</title></head><body><p>${body}</p></body></html>`;
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

/** 出力の PDF の、ページの資源の Form XObject (名前 KmP…) */
function forms(pdf: PDFDocument, page = 0): PDFRawStream[] {
  const res = pdf.getPage(page).node.Resources();
  const xo = res?.lookup(PDFName.of('XObject'));
  if (!(xo instanceof PDFDict)) return [];
  return xo
    .entries()
    .filter(([k]) => k.asString().startsWith('/KmP'))
    .map(([, v]) => pdf.context.lookup(v as PDFRef) as PDFRawStream);
}

describe('pdfImageMatrix', () => {
  const apply = (m: number[], x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  it('箱の左下を原点に寄せ、時計回りに回し、枠に伸ばす (ISO 32000-1 Table 30 の Rotate)', () => {
    const box: [number, number, number, number] = [10, 20, 110, 70]; // 100 × 50
    // 回さない: 箱の左下 → 枠の左下、右上 → 枠の右上 (枠は 200 × 100 を (5, 5) に)
    expect(apply(pdfImageMatrix(box, 0, 5, 5, 200, 100), 10, 20)).toEqual([5, 5]);
    expect(apply(pdfImageMatrix(box, 0, 5, 5, 200, 100), 110, 70)).toEqual([205, 105]);
    // 90 度: 回した後は 50 × 100。元の左下は、回した後の左上 (0, 100) に、元の左上は右上に
    const m90 = pdfImageMatrix(box, 90, 0, 0, 50, 100);
    expect(apply(m90, 10, 20)).toEqual([0, 100]);
    expect(apply(m90, 10, 70)).toEqual([50, 100]);
    const m270 = pdfImageMatrix(box, 270, 0, 0, 50, 100);
    expect(apply(m270, 10, 20)).toEqual([50, 0]);
    const m180 = pdfImageMatrix(box, 180, 0, 0, 100, 50);
    expect(apply(m180, 10, 20)).toEqual([100, 50]);
  });
});

describe('withoutMcids', () => {
  it('MCID を持つ BDC を BMC にし、ほかは変えない (文字列・内容の流れの中の画像の中は読まない)', () => {
    const src = '/P <</MCID 0>> BDC (a BDC) Tj EMC /Span <</ActualText (x)>> BDC EMC BI /W 1 /H 1 /BPC 8 /CS /G ID \x00/P <</MCID 9>> BDC EI /P /mc1 BDC EMC';
    expect(dec(withoutMcids(enc(src), undefined))).toBe('/P BMC (a BDC) Tj EMC /Span <</ActualText (x)>> BDC EMC BI /W 1 /H 1 /BPC 8 /CS /G ID \x00/P <</MCID 9>> BDC EI /P /mc1 BDC EMC');
    const none = enc('0 0 m 1 1 l S');
    expect(withoutMcids(none, undefined)).toBe(none);
  });
});

describe('PDF の出力に埋め込む', () => {
  it('ページを Form XObject にする (BBox は箱、Do で置く)。注釈と、注釈が指す別のページは持ち込まない', async () => {
    const src = await makePdf([{ media: [0, 0, 200, 100], crop: [0, 0, 150, 100], linkToPage: 1 }, { media: [0, 0, 300, 300], text: 'page two' }]);
    const r = await typesetToPdf(html('<img src="a.pdf">'), { name: 'd.html', files: [{ name: 'a.pdf', data: src }], loadFont });
    expect(r.diagnostics.map((d) => d.code).filter((c) => c.startsWith('image/'))).toEqual(['image/pdf-dropped']);
    const out = await PDFDocument.load(r.pdf);
    expect(out.getPageCount()).toBe(1);
    const fs = forms(out);
    expect(fs).toHaveLength(1);
    expect(fs[0].dict.lookup(PDFName.of('Subtype'))).toBe(PDFName.of('Form'));
    expect((fs[0].dict.lookup(PDFName.of('BBox')) as PDFArray).asArray().map(String)).toEqual(['0', '0', '150', '100']);
    expect(pageOps(out)).toMatch(/\/KmP[-\d]* Do/);
    // 元の 2 ページ目 (注釈の行き先) の字の書体 Helvetica は、写っていない
    expect(dec(r.pdf)).not.toMatch(/Helvetica/);
    expect(out.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
  });
  it('資源からたどれる、外のファイルを指す項目・添付・XMP・私用のデータ・元の文書のカタログと動作は写さない', async () => {
    const enc2 = (t: string) => new TextEncoder().encode(t);
    const src = rawPdf(
      [
        [4, '<< >>', enc2('/Fm0 Do /Im0 Do /Ps0 Do')],
        [5, '<< /Type /XObject /Subtype /Form /BBox [0 0 10 10] /Ref << /F << /Type /Filespec /FS /URL /F (http://evil.example/x.pdf) >> /Page 0 >> /OPI << /2.0 << /F (\\\\evil\\hi.tif) >> >> /AF [7 0 R] /PieceInfo << /App << /Private (private-data-xyz) /JS << /S /JavaScript /JS (MARKER_JS) >> >> >> /Metadata 8 0 R >>', enc2('0 0 m 1 1 l S')],
        [6, '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /F << /FS /URL /F (http://evil.example/track.bin) >> >>', Uint8Array.of(0)],
        [7, '<< /Type /Filespec /F (evil.exe) /EF << /F 9 0 R >> >>'],
        [8, '<< /Type /Metadata /Subtype /XML >>', enc2('MARKER_XMP')],
        [9, '<< /Type /EmbeddedFile >>', enc2('MZ MARKER_EMBEDDED')],
        [10, '<< /Type /XObject /Subtype /PS >>', enc2('MARKER_PS showpage')],
        [11, '<< /Type /ExtGState /CA 1 /KmEvil 1 0 R >>'],
      ],
      '/Contents 4 0 R /Resources << /XObject << /Fm0 5 0 R /Im0 6 0 R /Ps0 10 0 R >> /ExtGState << /E0 11 0 R >> >>',
    ).slice();
    // 元のカタログに、開いたときの JavaScript を足す
    const withJs = new TextDecoder('latin1').decode(src).replace('<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (MARKER_OPEN) >> >>');
    const r = await typesetToPdf(html('<img src="a.pdf">'), { name: 'd.html', files: [{ name: 'a.pdf', data: Uint8Array.from(withJs, (c) => c.charCodeAt(0)) }], loadFont });
    expect(r.diagnostics.filter((d) => d.code.startsWith('image/')).map((d) => d.code)).toEqual([]);
    const out = await PDFDocument.load(r.pdf);
    // 出力の全部のオブジェクト (ストリームは解いて) に、写さないものが無い
    const text = out.context
      .enumerateIndirectObjects()
      .map(([, o]) => (o instanceof PDFRawStream ? o.dict.toString() + dec(decodePDFRawStream(o).decode()) : o.toString()))
      .join('\n');
    for (const bad of ['evil.example', 'evil', '/Ref', '/OPI', '/AF', 'PieceInfo', 'private-data-xyz', 'MARKER_JS', 'MARKER_XMP', 'MARKER_EMBEDDED', 'MARKER_PS', 'MARKER_OPEN', '/OpenAction', '/EmbeddedFile', '/Subtype /PS'])
      expect(text, bad).not.toContain(bad);
    // 描くもの (Form・画像) は写る
    const f = forms(out)[0];
    const xo = (f.dict.lookup(PDFName.of('Resources')) as PDFDict).lookup(PDFName.of('XObject')) as PDFDict;
    expect(xo.lookup(PDFName.of('Fm0'))).toBeInstanceOf(PDFRawStream);
    expect(xo.lookup(PDFName.of('Im0'))).toBeInstanceOf(PDFRawStream);
  });
  it('平らな配列に並べた長い鎖の資源も、写し手の再帰の深さで pdfImageDepth を確かめ、文書の全体を止めずに仮の枠にする', async () => {
    const n = 3000;
    const objs: Array<[number, string, Uint8Array?]> = [[4, '<< >>', new TextEncoder().encode('0 0 m 1 1 l S')]];
    for (let k = 0; k < n; k++) objs.push([5 + k, k + 1 < n ? `<< /Next ${6 + k} 0 R >>` : '<< >>']);
    const refs = Array.from({ length: n }, (_, k) => `${5 + k} 0 R`).join(' ');
    const src = rawPdf(objs, `/Contents 4 0 R /Resources << /Zz [${refs}] >>`);
    const r = await typesetToPdf(html('<img src="a.pdf">'), { name: 'd.html', files: [{ name: 'a.pdf', data: src }], loadFont, limits: { pdfImageObjects: 100_000 } });
    expect(r.pdf.length).toBeGreaterThan(0);
    expect(r.diagnostics.map((d) => d.message).join('\n')).toMatch(/pdfImageDepth/);
  });
  it('同じページを 2 度貼ると 1 つの Form。違うページは別の Form。透明のグループを写し、MCID を外す', async () => {
    const src = await makePdf([{ group: true, mcid: true }, { color: [0, 0, 1] }]);
    const r = await typesetToPdf(html('<img src="a.pdf"><img src="a.pdf"><img src="a.pdf#page=2">'), { name: 'd.html', files: [{ name: 'a.pdf', data: src }], loadFont });
    const out = await PDFDocument.load(r.pdf);
    const fs = forms(out);
    expect(fs).toHaveLength(2);
    expect(pageOps(out).match(/\/KmP[-\d]* Do/g)).toHaveLength(3);
    const first = fs.find((f) => f.dict.get(PDFName.of('Group')));
    expect(first).toBeDefined();
    expect(dec(decodePDFRawStream(first!).decode())).not.toMatch(/MCID/);
  });
  it('ページの範囲 (互換の指定): 範囲のページを、それぞれの Form にして、間を空けずに左から並べ、下端をそろえる', async () => {
    const src = await makePdf([{ media: [0, 0, 100, 100] }, { media: [0, 0, 100, 50] }, { media: [0, 0, 200, 100], color: [0, 0, 1] }]);
    const fo =
      '<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="400pt" page-height="300pt" margin="0"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>' +
      '<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block><fo:external-graphic src="a.pdf#page=2-3" content-height="50pt"/></fo:block></fo:flow></fo:page-sequence></fo:root>';
    const r = await typesetToPdf(fo, { kind: 'fo', compat: 'antenna', files: [{ name: 'a.pdf', data: src }], loadFont });
    expect(r.diagnostics.map((d) => d.code).filter((c) => c.startsWith('image/'))).toEqual([]);
    const out = await PDFDocument.load(r.pdf);
    expect(forms(out)).toHaveLength(2);
    // 全体 (300 × 100) を高さ 50pt に縮める (0.5 倍): 2 ページ目は 50 × 25 を左に、3 ページ目は 100 × 50 をその右に。下端はそろう
    const cms = [...pageOps(out).matchAll(/\n([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) cm\n\/KmP[-\d]* Do/g)].map((m) => m.slice(1).map(Number));
    expect(cms).toHaveLength(2);
    const [a, b] = cms;
    expect(a[0]).toBeCloseTo(0.5, 3);
    expect(b[0]).toBeCloseTo(0.5, 3);
    expect(b[4] - a[4]).toBeCloseTo(50, 3);
    expect(b[5]).toBeCloseTo(a[5], 3);
  });
  /** n ページの PDF。shared なら、全部のページが 1 つの中身の流れ (解くと bytes バイトほど) を共有する。でなければページごとに別の流れ */
  async function rangePdf(n: number, bytes: number, shared: boolean): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const line = '0 0 m 10 10 l S\n';
    const body = line.repeat(Math.ceil(bytes / line.length));
    const one = shared ? doc.context.register(doc.context.flateStream(body)) : undefined;
    for (let i = 0; i < n; i++) {
      const page = doc.addPage([100, 100]);
      page.node.set(PDFName.of('Contents'), one ?? doc.context.register(doc.context.flateStream(`${i} w\n${body}`)));
    }
    return doc.save({ useObjectStreams: false });
  }
  const rangeFo = (src: string) =>
    '<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="400pt" page-height="300pt" margin="0"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>' +
    `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block><fo:external-graphic src="${src}" content-width="300pt"/></fo:block></fo:flow></fo:page-sequence></fo:root>`;
  it('ページの範囲は、並べるページの数を上限 pdfImageRangePages までにし、同じ中身の流れを共有するページは 1 つの Form にする', async () => {
    // 3,000 ページが、解くと 1MB の中身の流れを共有する小さな PDF (前は、範囲のページごとに解いて写したので、時間と出力がページの数の倍になった)
    const src = await rangePdf(3000, 1_000_000, true);
    // 時間は、止まらないことだけを見る (CPU の時間。ふだん 16 秒ほど。負荷に耐える幅にする)。範囲のページごとに解いて写す戻りは、
    // 下の Form の数 (1 つ) と出力の大きさが捕まえる (範囲を 64 ページで止めるので、時間はページの数の倍にはならない)
    const r = await expectWithin(60_000, () => typesetToPdf(rangeFo('a.pdf#page=1-'), { kind: 'fo', compat: 'antenna', files: [{ name: 'a.pdf', data: src }], loadFont }), { label: '3,000 ページの範囲の PDF' });
    const reached = r.diagnostics.filter((d) => d.code === 'limit/reached').map((d) => d.args?.limit);
    expect(reached).toEqual(['pdfImageRangePages']);
    expect(r.diagnostics.filter((d) => d.code === 'image/pdf-page-range')).toHaveLength(1);
    const out = await PDFDocument.load(r.pdf);
    expect(forms(out)).toHaveLength(1);
    expect(pageOps(out).match(/\/KmP[-\d]* Do/g)).toHaveLength(64);
    expect(r.pdf.length).toBeLessThan(200_000);
    // 上限は limits で変えられる
    const r3 = await typesetToPdf(rangeFo('a.pdf#page=all'), { kind: 'fo', compat: 'antenna', files: [{ name: 'a.pdf', data: src }], loadFont, limits: { pdfImageRangePages: 3 } });
    expect(pageOps(await PDFDocument.load(r3.pdf)).match(/\/KmP[-\d]* Do/g)).toHaveLength(3);
    // 上限以下の範囲は知らせない
    const r2 = await typesetToPdf(rangeFo('a.pdf#page=2-3'), { kind: 'fo', compat: 'antenna', files: [{ name: 'a.pdf', data: src }], loadFont, limits: { pdfImageRangePages: 3 } });
    expect(r2.diagnostics.map((d) => d.code).filter((c) => c === 'limit/reached' || c.startsWith('image/'))).toEqual([]);
  }, 120_000);
  it('ページの範囲は、圧縮を解く大きさ (pdfImageStreamBytes) を範囲の全体で分け合う', async () => {
    // ページごとに別の流れ (解くと 40 万バイトほど) の 3 ページ。1 ページずつなら 100 万バイトに収まるが、範囲の全体では超える
    const src = await rangePdf(3, 400_000, false);
    const limits = { pdfImageStreamBytes: 1_000_000 };
    const one = await typesetToPdf(rangeFo('a.pdf#page=3'), { kind: 'fo', compat: 'antenna', files: [{ name: 'a.pdf', data: src }], loadFont, limits });
    expect(one.diagnostics.map((d) => d.code).filter((c) => c === 'limit/reached' || c.startsWith('image/'))).toEqual([]);
    const r = await typesetToPdf(rangeFo('a.pdf#page=1-3'), { kind: 'fo', compat: 'antenna', files: [{ name: 'a.pdf', data: src }], loadFont, limits });
    expect(r.diagnostics.filter((d) => d.code === 'limit/reached').map((d) => d.args?.limit)).toEqual(['pdfImageStreamBytes']);
    expect(r.diagnostics.filter((d) => d.code === 'image/pdf-invalid')).toHaveLength(1);
    expect(forms(await PDFDocument.load(r.pdf))).toHaveLength(0);
    // 2 ページなら収まる
    const two = await typesetToPdf(rangeFo('a.pdf#page=1-2'), { kind: 'fo', compat: 'antenna', files: [{ name: 'a.pdf', data: src }], loadFont, limits });
    expect(forms(await PDFDocument.load(two.pdf))).toHaveLength(2);
  }, 120_000);
  it('埋め込んでいない書体は image/pdf-font (書体の名前)', async () => {
    const src = await makePdf([{ text: 'Hello' }]);
    const r = await typesetToPdf(html('<img src="a.pdf">'), { name: 'd.html', files: [{ name: 'a.pdf', data: src }], loadFont });
    const d = r.diagnostics.filter((x) => x.code === 'image/pdf-font');
    expect(d.map((x) => x.args)).toEqual([{ src: 'a.pdf', font: 'Helvetica' }]);
  });
  for (const typed of [true, false])
  it(`貼った PDF の書体の記述子の CIDSet は写さない (ISO 32000-2 §9.8.1 では任意。ほかの項目と書体のプログラムは写す)${typed ? '' : '。/Type の無い記述子 (書体の辞書の FontDescriptor から指すもの) も'}`, async () => {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const page = pdf.addPage([200, 100]);
    const ctx = pdf.context;
    const file = ctx.register(ctx.stream(new Uint8Array(16), { Length1: 16 }));
    const cidSet = ctx.register(ctx.stream(Uint8Array.of(0x80, 0x00, 0x0f)));
    const desc = ctx.register(ctx.obj({ ...(typed ? { Type: 'FontDescriptor' } : {}), FontName: 'ABCDEF+Test', Flags: 4, FontBBox: [0, 0, 1000, 1000], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile2: file, CIDSet: cidSet }));
    const cid = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'ABCDEF+Test', CIDSystemInfo: { Registry: PDFHexString.fromText('Adobe'), Ordering: PDFHexString.fromText('Identity'), Supplement: 0 }, FontDescriptor: desc, CIDToGIDMap: 'Identity' }));
    const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'ABCDEF+Test', Encoding: 'Identity-H', DescendantFonts: [cid] }));
    page.node.Resources()!.set(PDFName.of('Font'), ctx.obj({ F1: font }));
    page.pushOperators(PDFOperator.of('BT' as never), PDFOperator.of('Tf' as never, [PDFName.of('F1'), ctx.obj(12)]), PDFOperator.of('ET' as never));
    const src = await pdf.save({ useObjectStreams: false });
    const r = await typesetToPdf(html('<img src="a.pdf">'), { name: 'd.html', files: [{ name: 'a.pdf', data: src }], loadFont });
    const out = await PDFDocument.load(r.pdf);
    const descs = out.context.enumerateIndirectObjects().map(([, o]) => o).filter((o): o is PDFDict => o instanceof PDFDict && o.lookup(PDFName.of('FontName')) === PDFName.of('ABCDEF+Test'));
    expect(descs).toHaveLength(1);
    expect(descs[0].get(PDFName.of('CIDSet'))).toBeUndefined();
    expect(descs[0].get(PDFName.of('FontFile2'))).toBeDefined();
    // CIDSet の流れ (3 バイト 80 00 0F) も写っていない
    const cidSets = out.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.contents.length === 3 && o.contents[0] === 0x80 && o.contents[2] === 0x0f);
    expect(cidSets).toHaveLength(0);
  });
  it('回したページは、回した大きさで組み、回す行列で置く', async () => {
    const src = await makePdf([{ media: [0, 0, 200, 100], rotate: 90 }]);
    const r = await typesetToPdf(html('<img src="a.pdf">'), { name: 'd.html', files: [{ name: 'a.pdf', data: src }], loadFont });
    const ops = pageOps(await PDFDocument.load(r.pdf));
    // 90 度の回転の行列 (a = 0, b < 0, c > 0, d = 0)
    expect(ops).toMatch(/\n0 -[\d.]+ [\d.]+ 0 [-\d.]+ [-\d.]+ cm\n\/KmP[-\d]* Do/);
  });
  it('同じ入力から同じバイトの PDF', async () => {
    const src = await makePdf([{ text: 'x' }, {}]);
    const o = { name: 'd.html', files: [{ name: 'a.pdf', data: src }], loadFont };
    // 日付を固定する (渡さなければ書き出す時刻になり、秒の境をまたぐと作成日が違う。PdfOptions.date)
    const date = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
    const a = await typesetToPdf(html('<img src="a.pdf"><img src="a.pdf#page=2">'), o, { date });
    const b = await typesetToPdf(html('<img src="a.pdf"><img src="a.pdf#page=2">'), o, { date });
    expect(Buffer.from(a.pdf).equals(Buffer.from(b.pdf))).toBe(true);
  });
});

describe('画面・SVG・PNG は仮の枠', () => {
  it('SVG と PNG の書き出しで、PDF の画像を仮の枠で描く', async () => {
    const src = await makePdf([{ color: [0, 0, 1] }]);
    const r = await typeset(html('<img src="a.pdf">'), { name: 'd.html', files: [{ name: 'a.pdf', data: src }], loadFont });
    const svg = await r.renderPageToSvg(0);
    // 仮の枠の地の色 (paint.ts の paintPlaceholder)
    expect(svg.toLowerCase()).toMatch(/#f0f0f0|rgb\(240,\s*240,\s*240\)/);
    const png = await r.renderPageToPng(0);
    expect(png.length).toBeGreaterThan(100);
    // 描いた出力ごとに 1 度、image/pdf-placeholder (PDF だけを作るときは出さない)
    expect(r.diagnostics.filter((d) => d.code === 'image/pdf-placeholder').map((d) => d.args)).toEqual([
      { src: 'a.pdf', output: 'SVG' },
      { src: 'a.pdf', output: 'PNG' },
    ]);
    const only = await typesetToPdf(html('<img src="a.pdf">'), { name: 'd.html', files: [{ name: 'a.pdf', data: src }], loadFont });
    expect(only.diagnostics.map((d) => d.code)).not.toContain('image/pdf-placeholder');
  });
});
