/**
 * 記号・絵文字の書体にも無い数学の記号・矢印があるときだけ、数学の記号の書体 (Noto Sans Math。DEFAULT_FONTS.mathSymbol) を読み込む。
 * 前は既定の書体に、⋮ (U+22EE VERTICAL ELLIPSIS)・↵・⟳ などを持つ書体が無く、字形の無い字の形 (豆腐) で組まれ、警告が出ていた。
 * Noto Sans Math にも無い字 (⎋・⌃ など) は、数式の書体 (STIX Two Math。DEFAULT_FONTS.math) を後備に読んで組む。
 * どの書体にも無い字を処理系の後備の書体で組むのは CSS Fonts 4 §5.2
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';
import { DEFAULT_FONTS, typesetFo, typesetHtml, walkAreaTree, type FontSpec, type GlyphArea } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(() => ensureFonts([...DEFAULT_FONTS.base, DEFAULT_FONTS.symbol, DEFAULT_FONTS.emoji, DEFAULT_FONTS.mathSymbol, DEFAULT_FONTS.math]), 300_000);

const TOFU = /^読み込んだどのフォントにも字形の無い文字があります/;
// 本文の書体の並びは、Drupal のサイトの CSS によくあるもの (前の 5 つは読み込んでいない書体の名前。sans-serif で組む)
const page = (body: string) =>
  `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>t</title><style>body { font-family: "Noto Sans CJK JP", "Noto Sans JP", "Yu Gothic", "游ゴシック体", "Hiragino Sans", system-ui, sans-serif }</style></head><body><p>${body}</p></body></html>`;
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block>${body}</fo:block></fo:flow></fo:page-sequence></fo:root>`;

/** 読み込みを頼まれた書体の名前を控える loadFont */
function recorder() {
  const asked: string[] = [];
  const loadFont = async (spec: FontSpec) => {
    asked.push(spec.family);
    return loadCachedFont(spec);
  };
  return { asked, loadFont };
}

/** 組んだ結果の字ごとの書体 (字 → 書体の名前) */
function fontsOf(tree: Parameters<typeof walkAreaTree>[0]): Map<string, string> {
  const m = new Map<string, string>();
  walkAreaTree(tree, (a) => void (a.type === 'glyph' && m.set((a as GlyphArea).text, (a as GlyphArea).fontFamily)));
  return m;
}

const streamText = (pdf: PDFDocument, ref: unknown) => new TextDecoder('latin1').decode(decodePDFRawStream(pdf.context.lookup(ref as PDFRef) as PDFRawStream).decode());

describe('数学の記号の書体', () => {
  it('HTML: ⋮ (U+22EE) を数学の記号の書体で組み、字形の無い字の警告を出さない。PDF にその書体を埋め込み、字を取り出せる', async () => {
    const { asked, loadFont } = recorder();
    const r = await typesetHtml(page('右上の「⋮」を押して、メニューを開きます。'), { name: 't.html', loadFont });
    expect(asked).toContain('Noto Sans Math');
    expect(r.warnings.filter((w) => TOFU.test(w))).toEqual([]);
    const f = fontsOf(r.areaTree);
    expect(f.get('⋮')).toBe('Noto Sans Math');
    expect(f.get('メ')).toBe('Noto Sans JP');
    // PDF: 部分書体として埋め込み (BaseFont は「6 字の印 + NotoSansMath-Regular」)、その書体の ToUnicode に U+22EE がある
    const pdf = await PDFDocument.load(await r.toPdf());
    const maps: string[] = [];
    for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFDict)) continue;
      const base = obj.get(PDFName.of('BaseFont'));
      const tu = obj.get(PDFName.of('ToUnicode'));
      if (base instanceof PDFName && /^[A-Z]{6}\+NotoSansMath/.test(base.decodeText()) && tu) maps.push(streamText(pdf, tu));
    }
    expect(maps.length).toBeGreaterThan(0);
    expect(maps.join('\n')).toMatch(/<22EE>/i);
  });

  it('手順書・画面の説明に出る、記号・絵文字の書体に無い記号 (↵ ⇥ ⟳ ↻ ⌀ ⤶ ⇞) も組む', async () => {
    const { loadFont } = recorder();
    const chars = ['↵', '⇥', '⟳', '↻', '⌀', '⤶', '⇞'];
    const r = await typesetHtml(page(chars.join(' ')), { name: 't.html', loadFont });
    expect(r.warnings.filter((w) => TOFU.test(w))).toEqual([]);
    const f = fontsOf(r.areaTree);
    for (const ch of chars) expect(f.get(ch), ch).toBe('Noto Sans Math');
  });

  it('記号・絵文字の書体が持つ字は、これまでどおりその書体で組む (数学の記号の書体は、それらの後に読む)', async () => {
    const { asked, loadFont } = recorder();
    const r = await typesetHtml(page('⋮ ✈ ⌫ ☑ 😀 ↩'), { name: 't.html', loadFont });
    expect(asked.indexOf('Noto Sans Math')).toBeGreaterThan(asked.indexOf('Noto Emoji'));
    const f = fontsOf(r.areaTree);
    expect(f.get('⋮')).toBe('Noto Sans Math');
    expect(f.get('✈')).toBe('Noto Sans Symbols 2');
    expect(f.get('⌫')).toBe('Noto Sans Symbols 2');
    expect(f.get('☑')).toBe('Noto Sans Symbols 2');
    expect(f.get('😀')).toBe('Noto Emoji');
    expect(f.get('↩')).toBe('Noto Emoji'); // 数学の記号の書体も持つが、先に読んだ絵文字の書体で組む (前と同じ)
  });

  it('Noto Sans Math にも無い記号 (⎋ ⌃ など) は STIX Two Math で組む。Noto Sans Math が持つ字は Noto Sans Math のまま', async () => {
    const { asked, loadFont } = recorder();
    const stix = ['⎋', '⌃', '⌄', '⎘', '⎙', '⎆', '⎇', '⎈', '⌁', '⏍', '⎌', '⛭'];
    const r = await typesetHtml(page(['⋮', '↵', '⟳', ...stix].join(' ')), { name: 't.html', loadFont });
    expect(r.warnings.filter((w) => TOFU.test(w))).toEqual([]);
    expect(asked.indexOf('STIX Two Math')).toBeGreaterThan(asked.indexOf('Noto Sans Math'));
    const f = fontsOf(r.areaTree);
    for (const ch of stix) expect(f.get(ch), ch).toBe('STIX Two Math');
    for (const ch of ['⋮', '↵', '⟳']) expect(f.get(ch), ch).toBe('Noto Sans Math');
  });

  it('Noto Sans Math で足りる文書では STIX Two Math を読まない。MathML の文書で読んだ STIX Two Math は、二重に読まない', async () => {
    const a = recorder();
    await typesetHtml(page('⋮ ↵'), { name: 't.html', loadFont: a.loadFont });
    expect(a.asked).not.toContain('STIX Two Math');
    const b = recorder();
    const r = await typesetHtml(page('⎋ <math><mi>x</mi><mo>+</mo><mn>1</mn></math>'), { name: 't.html', loadFont: b.loadFont });
    expect(b.asked.filter((n) => n === 'STIX Two Math')).toHaveLength(1);
    expect(r.warnings.filter((w) => TOFU.test(w))).toEqual([]);
    expect(fontsOf(r.areaTree).get('⎋')).toBe('STIX Two Math');
  });

  it('XSL-FO: 同じ経路で読み込む', async () => {
    const { asked, loadFont } = recorder();
    const r = await typesetFo(fo('メニュー⋮'), { name: 't.fo', loadFont });
    expect(asked).toContain('Noto Sans Math');
    expect(r.warnings.filter((w) => TOFU.test(w))).toEqual([]);
    expect(fontsOf(r.areaTree).get('⋮')).toBe('Noto Sans Math');
  });

  it('本文の書体・記号の書体・絵文字の書体が持つ字だけの文書と、範囲の外の字形の無い字 (私用領域) だけの文書では読み込まない', async () => {
    for (const body of ['あいう abc ⋯ → ≠ ∑', '✈ ⌫ ☑', '😀', '', String.fromCodePoint(0xf0101)]) {
      const { asked, loadFont } = recorder();
      await typesetHtml(page(body), { name: 't.html', loadFont });
      expect(asked, body).not.toContain('Noto Sans Math');
      expect(asked, body).not.toContain('STIX Two Math');
    }
  });

  it('数学の記号の書体が取れなければ、STIX Two Math で組む。どちらも取れなければ、これまでどおり警告を出して組む', async () => {
    const noNsm = async (spec: FontSpec) => (spec.family === 'Noto Sans Math' ? undefined : loadCachedFont(spec));
    const r1 = await typesetHtml(page('⋮'), { name: 't.html', loadFont: noNsm, fetchTimeoutMs: 1 });
    expect(r1.warnings.filter((w) => TOFU.test(w))).toEqual([]);
    expect(fontsOf(r1.areaTree).get('⋮')).toBe('STIX Two Math');
    const loadFont = async (spec: FontSpec) => (spec.family === 'Noto Sans Math' || spec.family === 'STIX Two Math' ? undefined : loadCachedFont(spec));
    const r = await typesetHtml(page('⋮'), { name: 't.html', loadFont, fetchTimeoutMs: 1 });
    expect(r.warnings.find((w) => TOFU.test(w))).toMatch(/⋮ \(U\+22EE\)/);
  });
});
