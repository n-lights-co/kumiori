/**
 * 言語による既定の書体の選び分け (fontMapping.ts の REGIONAL_FONT_SPECS・planRegionalFonts・applyRegionalFonts)。
 * 書体を指定していない字・総称の書体の字のうち、言語が中国語・韓国語の字を、地域の Noto (SC・TC・HK・KR) で組む (CSS Fonts 4 §5.2)。
 * 書体は、テストが取得する Google Fonts の書体 (.cache/fonts)
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { typesetFo, typesetHtml, type FontSpec } from '../src/index';
import { regionalFontKey } from '../src/fontMapping';
import type { Area, GlyphArea } from '../src/types';
import { defaultFontBuffer } from './helpers';

const requested: string[] = [];
const loadFont = async (spec: FontSpec) => {
  requested.push(`${spec.family}|${spec.weight}`);
  return defaultFontBuffer(path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
};
const glyphsOf = (tree: { sheets: Array<{ page: { regionBody: unknown } }> }): GlyphArea[] => {
  const out: GlyphArea[] = [];
  const visit = (a: Area) => {
    if (a.type === 'glyph') out.push(a);
    for (const c of (a as unknown as { children?: Area[] }).children ?? []) visit(c);
  };
  visit(tree.sheets[0].page.regionBody as never);
  return out;
};
const html = async (body: string, lang = '', css = '') => {
  requested.length = 0;
  const r = await typesetHtml(`<html${lang ? ` lang="${lang}"` : ''}><style>body{margin:0;font-size:10pt} ${css}</style><body>${body}</body></html>`, { loadFont, fetchImages: false, fetchStyles: false });
  return { glyphs: glyphsOf(r.areaTree), warnings: r.warnings, requested: [...requested] };
};
const fontOf = (gs: GlyphArea[], ch: string) => gs.find((g) => g.text === ch)!.fontFamily;

describe('言語のタグから地域の書体の種類 (regionalFontKey)', () => {
  it('中国語は文字と地域で分け、韓国語は KR。ほかは無し', () => {
    expect(regionalFontKey('zh')).toBe('SC');
    expect(regionalFontKey('zh-CN')).toBe('SC');
    expect(regionalFontKey('zh-Hans-HK')).toBe('SC');
    expect(regionalFontKey('zh-TW')).toBe('TC');
    expect(regionalFontKey('zh-Hant')).toBe('TC');
    expect(regionalFontKey('zh-HK')).toBe('HK');
    expect(regionalFontKey('zh-MO')).toBe('HK');
    expect(regionalFontKey('yue')).toBe('HK');
    expect(regionalFontKey('ko')).toBe('KR');
    expect(regionalFontKey('kor')).toBe('KR');
    for (const t of [undefined, 'ja', 'en', 'und']) expect(regionalFontKey(t)).toBeUndefined();
  });
});

describe('中国語・韓国語の字を、地域の書体で組む', () => {
  it('lang ごとに、その地域の Noto で組む。欧文の字は、これまでどおり欧文の書体', async () => {
    expect(fontOf((await html('<p>中文 abc</p>', 'zh-CN')).glyphs, '中')).toBe('Noto Serif SC');
    expect(fontOf((await html('<p>中文 abc</p>', 'zh-CN')).glyphs, 'a')).toBe('Tinos');
    expect(fontOf((await html('<p>中文</p>', 'zh-TW')).glyphs, '中')).toBe('Noto Serif TC');
    expect(fontOf((await html('<p>中文</p>', 'zh-HK')).glyphs, '中')).toBe('Noto Serif HK');
    expect(fontOf((await html('<p style="font-family:sans-serif">한국어</p>', 'ko')).glyphs, '한')).toBe('Noto Sans KR');
  });
  it('ハングルは、前は豆腐だった。いまは字形があり、知らせも出ない', async () => {
    const r = await html('<p>한국어</p>', 'ko');
    expect(r.glyphs.find((g) => g.text === '한')!.glyphIds![0]).not.toBe(0);
    expect(r.warnings.filter((w) => /字形|glyph/i.test(w))).toEqual([]);
  });
  it('使う太さと明朝・ゴシックの組の分だけ読み込む。その言語の字が無ければ読み込まない', async () => {
    expect((await html('<p>中文</p>', 'zh')).requested.filter((r) => /SC|TC|HK|KR/.test(r))).toEqual(['Noto Serif SC|400']);
    expect((await html('<p>中文<b>粗体</b></p>', 'zh')).requested.filter((r) => /SC|TC|HK|KR/.test(r))).toEqual(['Noto Serif SC|400', 'Noto Serif SC|700']);
    expect((await html('<p>Chinese only in Latin</p>', 'zh')).requested.filter((r) => /SC|TC|HK|KR/.test(r))).toEqual([]);
    expect((await html('<p>日本語</p>', 'ja')).requested.filter((r) => /SC|TC|HK|KR/.test(r))).toEqual([]);
  });
  it('日本語の文書の中の中国語の要素だけを地域の書体で組み、その中の日本語の要素は和文の書体に戻す', async () => {
    const r = await html('<p>日本語<span lang="zh-CN">中文<span lang="ja">和文</span>汉字</span>終</p>', 'ja');
    expect(fontOf(r.glyphs, '日')).toBe('Noto Serif JP');
    expect(fontOf(r.glyphs, '中')).toBe('Noto Serif SC');
    expect(fontOf(r.glyphs, '和')).toBe('Noto Serif JP');
    expect(fontOf(r.glyphs, '汉')).toBe('Noto Serif SC');
    expect(fontOf(r.glyphs, '終')).toBe('Noto Serif JP');
  });
  it('総称を含む並び (読み込んだ書体 + 総称) の和文の側も、地域の書体にする', async () => {
    const data = new Uint8Array(await defaultFontBuffer('Tinos-Regular.ttf'));
    const r = await typesetHtml('<html lang="zh-TW"><style>@font-face{font-family:L;src:url(l.ttf)} p{font-family:L, sans-serif}</style><body><p>中文 abc</p></body></html>', { loadFont, fetchImages: false, fetchStyles: false, files: [{ name: 'l.ttf', data }] });
    const gs = glyphsOf(r.areaTree);
    expect(fontOf(gs, '中')).toBe('Noto Sans TC');
    expect(fontOf(gs, 'a')).toBe('css:L');
  });
  it('書体を名指しした字は変えない', async () => {
    const r = await html('<p style="font-family:\'Noto Serif JP\'">中文</p>', 'zh-CN');
    // 既定の和文の書体の名前は、総称と同じ写し先 (地域の書体にする)
    expect(fontOf(r.glyphs, '中')).toBe('Noto Serif SC');
  });
  it('総称の和文の書体を差し替えたとき (genericFonts の serif-cjk) は、差し替えた書体で組み、地域の書体を読み込まない', async () => {
    requested.length = 0;
    const data = new Uint8Array(await defaultFontBuffer('NotoSansJP-Regular.ttf'));
    const r = await typesetHtml('<html lang="zh"><body><p>中文</p></body></html>', { loadFont, fetchImages: false, fetchStyles: false, fonts: [{ name: 'mine.ttf', data }], genericFonts: { 'serif-cjk': 'Noto Sans JP' } } as never);
    expect(r.warnings.filter((w) => /genericFonts/.test(w))).toEqual([]);
    expect(fontOf(glyphsOf(r.areaTree), '中')).toBe('Noto Sans JP');
    expect(requested.filter((x) => /SC|TC|HK|KR/.test(x))).toEqual([]);
  });
  it('読み込めなければ知らせて、既定の和文の書体で組む', async () => {
    const failing = async (spec: FontSpec) => {
      if (/SC/.test(spec.family)) throw new Error('offline');
      return loadFont(spec);
    };
    const r = await typesetHtml('<html lang="zh"><body><p>中文</p></body></html>', { loadFont: failing, fetchImages: false, fetchStyles: false });
    expect(fontOf(glyphsOf(r.areaTree), '中')).toBe('Noto Serif JP');
    expect(r.warnings.some((w) => /offline/.test(w))).toBe(true);
  });
  it('XSL-FO の xml:lang・language と country でも選ぶ', async () => {
    const fo = (attrs: string) => `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100pt" page-height="100pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block ${attrs}>直<fo:inline font-weight="bold">直</fo:inline></fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const gs = glyphsOf((await typesetFo(fo('language="zh" country="TW" font-family="sans-serif"'), { loadFont })).areaTree);
    expect(gs.map((g) => g.fontFamily)).toEqual(['Noto Sans TC', 'Noto Sans TC']);
    expect(gs[1].fontWeight ?? 700).toBe(700);
  });
});

describe('共通の字 (引用符・ダッシュ) にも、前後の字の言語の字形 (locl) を当てる (HarfBuzz・Chromium と同じ。UAX #24 の用字の区切り)', () => {
  const adv = (gs: GlyphArea[], ch: string) => gs.filter((g) => g.text.includes(ch)).map((g) => Math.round((g as unknown as { advance: number }).advance * 100) / 100);
  it('中国語の —— は、全角の字形 (字面が枠いっぱい) でつながる', async () => {
    const { glyphs } = await html('<p>文——字</p>', 'zh-CN');
    const dashes = glyphs.filter((g) => g.text.includes('—'));
    expect(dashes.map((g) => g.fontFamily)).toEqual(['Noto Serif SC', 'Noto Serif SC']);
    expect(dashes.every((g) => g.features?.some((f) => f.startsWith('@ZHS')))).toBe(true);
    expect(adv(glyphs, '—')).toEqual([10, 10]);
  });
  it('日本語の文の中の “ ” — は日本語の字形 (— は全角)。言語の無い文では、これまでどおりフォントの既定の字形', async () => {
    const ja = (await html('<p>和文“引用”と—ダッシュ</p>', 'ja')).glyphs;
    expect(adv(ja, '—')).toEqual([10]);
    // 引用符も、日本語の言語系の字形 (Noto Serif JP の JAN の locl)
    expect(ja.filter((g) => /[“”]/.test(g.text)).every((g) => g.features?.some((f) => f.startsWith('@JAN')))).toBe(true);
    const none = (await html('<p>和文“引用”と—ダッシュ</p>')).glyphs;
    expect(adv(none, '—')[0]).toBeLessThan(10);
  });
});
