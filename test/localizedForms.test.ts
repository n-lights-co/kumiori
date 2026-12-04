/**
 * 字の言語による地域別の字形 (台帳 NC-24 の (1))。CSS Fonts 4 §6.2: 内容の言語が分かれば、その言語から OpenType の言語系を決めて、
 * 字形を選び・置くのに使う (GSUB の locl など)。HTML の lang・XSL-FO の xml:lang と language・country が字の言語になる。
 * 書体は、汎 CJK の Noto Sans CJK SC (1 つの書体に日本・中国・韓国の字形を持つ。test/helpers.ts の EXTRA_TEST_FONTS)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { typesetFo, typesetHtml, type FontSpec } from '../src/index';
import { openTypeLanguages } from '../src/languageTag';
import type { Area, GlyphArea } from '../src/types';
import { defaultFontBuffer, extraTestFont } from './helpers';

const loadFont = async (spec: FontSpec) => defaultFontBuffer(path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
let cjk: Uint8Array;
beforeAll(async () => {
  cjk = new Uint8Array(fs.readFileSync(await extraTestFont('NotoSansCJKsc-Regular-2.004.otf')));
}, 600_000);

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
  const r = await typesetHtml(`<html${lang ? ` lang="${lang}"` : ''}><style>@font-face{font-family:CJK;src:url(cjk.otf)} body{margin:0;font:10pt CJK} ${css}</style><body>${body}</body></html>`, { loadFont, fetchImages: false, fetchStyles: false, files: [{ name: 'cjk.otf', data: cjk }] });
  return glyphsOf(r.areaTree);
};
/** 字 ch の字形の番号 */
const idOf = (gs: GlyphArea[], ch: string) => gs.find((g) => g.text === ch)!.glyphIds![0];

describe('言語のタグから OpenType の言語系のタグ (languageTag.ts の openTypeLanguages)', () => {
  it('中国語は文字と地域で分ける。ほかの言語は登録の表のタグ。XSL-FO の 3 字の符号も読む。言語の無いもの・und・none は空', () => {
    expect(openTypeLanguages('zh')).toEqual(['ZHS']);
    expect(openTypeLanguages('zh-CN')).toEqual(['ZHS']);
    expect(openTypeLanguages('zh-Hans-HK')).toEqual(['ZHS']);
    expect(openTypeLanguages('zh-TW')).toEqual(['ZHT']);
    expect(openTypeLanguages('zh-Hant')).toEqual(['ZHT']);
    expect(openTypeLanguages('zh-HK')).toEqual(['ZHH', 'ZHT']);
    expect(openTypeLanguages('zh-MO')).toEqual(['ZHTM', 'ZHH', 'ZHT']);
    expect(openTypeLanguages('yue')).toEqual(['ZHH', 'ZHT']);
    expect(openTypeLanguages('ja')).toEqual(['JAN']);
    expect(openTypeLanguages('jpn')).toEqual(['JAN']);
    expect(openTypeLanguages('ko-KR')).toEqual(['KOR']);
    expect(openTypeLanguages('tr')).toEqual(['TRK']);
    expect(openTypeLanguages('sr-Latn')).toEqual(['SRB']);
    for (const t of [undefined, '', 'und', 'none', 'x-private']) expect(openTypeLanguages(t)).toEqual([]);
  });
});

describe('汎 CJK の書体の地域別の字形 (locl)', () => {
  it('lang ごとに、その地域の字形で組む (骨・直)', async () => {
    const ids = async (lang: string) => {
      const gs = await html('<p>骨直</p>', lang);
      return [idOf(gs, '骨'), idOf(gs, '直')];
    };
    const cn = await ids('zh-CN');
    const tw = await ids('zh-TW');
    const hk = await ids('zh-HK');
    const ja = await ids('ja');
    const ko = await ids('ko');
    // 書体の既定 (簡体字) と、言語の無い文書は同じ字形
    expect(await ids('')).toEqual(cn);
    expect(new Set([cn, tw, hk, ja].map((x) => x.join(','))).size).toBe(4);
    expect(ko[0]).toBe(ja[0]);
  });
  it('1 つの文書に言語を混ぜても、字の言語ごとの字形になる (整形と測りのキャッシュの鍵に言語が入る)', async () => {
    const one = async (lang: string) => idOf(await html('<p>骨</p>', lang), '骨');
    const gs = await html('<p><span lang="zh-CN">骨</span><span lang="zh-TW">骨</span><span lang="ja">骨</span><span lang="zh-CN">骨</span><span lang="zh-TW">骨</span></p>');
    expect(gs.map((g) => g.glyphIds![0])).toEqual([await one('zh-CN'), await one('zh-TW'), await one('ja'), await one('zh-CN'), await one('zh-TW')]);
    expect(new Set(gs.map((g) => g.glyphIds![0])).size).toBe(3);
  });
  it('言語で字形の変わる字だけに、言語の印 (@ZHT など) を付ける (エリアツリーの字の機能。言語で変わらない字は印を付けない)', async () => {
    const gs = await html('<p>骨中</p>', 'zh-TW');
    expect(gs.find((g) => g.text === '骨')!.features).toEqual(['@ZHT']);
    expect(gs.find((g) => g.text === '中')!.features).toBeUndefined();
  });
  it('縦書きでも、縦書き用の字形と一緒に地域別の字形を選ぶ', async () => {
    const h = await html('<p>直</p>', 'zh-HK');
    const v = await html('<div style="writing-mode:vertical-rl"><p>直</p></div>', 'zh-HK');
    expect(idOf(v, '直')).toBe(idOf(h, '直'));
  });
  it('XSL-FO の xml:lang と language・country も字の言語になる', async () => {
    const fo = (attrs: string) => `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100pt" page-height="100pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block font-family="Noto Sans CJK SC" ${attrs}>直</fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const of = async (attrs: string) => idOf(glyphsOf((await typesetFo(fo(attrs), { loadFont, fonts: [{ name: 'cjk.otf', data: cjk }] })).areaTree), '直');
    const tw = (await html('<p>直</p>', 'zh-TW')).find((g) => g.text === '直')!.glyphIds![0];
    expect(await of('xml:lang="zh-TW"')).toBe(tw);
    expect(await of('language="zh" country="TW"')).toBe(tw);
    expect(await of('language="zho" country="TWN"')).toBe(tw);
  });
});

describe('地域の書体 (Noto Serif JP など、自分の言語系の locl が空の書体) の文書は変わらない', () => {
  it('lang="ja" の和文の漢字・仮名には、言語の印を付けない', async () => {
    const r = await typesetHtml('<html lang="ja"><body><p>日本語の文章です。漢字と仮名。</p></body></html>', { loadFont, fetchImages: false, fetchStyles: false });
    expect(glyphsOf(r.areaTree).filter((g) => /\p{Script=Han}|\p{Script=Hiragana}/u.test(g.text)).every((g) => !g.features?.some((f) => f.startsWith('@')))).toBe(true);
  });
});

describe('font-language-override (CSS Fonts 4 §6.13)', () => {
  it('札の言語系で字形を選ぶ (字の言語によらない)。normal は字の言語のまま。書体の選び分けは字の言語のまま', async () => {
    const ids = async (lang: string, css: string) => {
      const gs = await html('<p>骨直</p>', lang, css);
      return [idOf(gs, '骨'), idOf(gs, '直')];
    };
    const ja = await ids('ja', '');
    const zh = await ids('zh-CN', '');
    expect(ja).not.toEqual(zh);
    // 日本語の文を、簡体字中国語の言語系で組む
    expect(await ids('ja', 'p { font-language-override: "ZHS" }')).toEqual(zh);
    // 中国語の文を、日本語の言語系で組む
    expect(await ids('zh-CN', 'p { font-language-override: "JAN" }')).toEqual(ja);
    // 受け継いだ札を normal で戻す
    expect(await ids('ja', 'body { font-language-override: "ZHS" } p { font-language-override: normal }')).toEqual(ja);
    // 読めない札 (5 字以上) は normal
    expect(await ids('ja', 'p { font-language-override: "ZHSXX" }')).toEqual(ja);
  });
});

describe('言語の無い文の共通の字に、前後の字の用字を当てる (CSS-27 の残り。UAX #24・HarfBuzz と同じ)', () => {
  it('欧文の後の … は欧文の用字 (latn) の字形、漢字の後の … は漢字の用字の字形で組む', async () => {
    const fk = (await import('fontkit')).create(cjk) as unknown as { layout(t: string, f?: unknown, s?: string): { glyphs: Array<{ id: number }> } };
    const latn = fk.layout('…', [], 'latn').glyphs[0].id;
    const hani = fk.layout('…', [], 'hani').glyphs[0].id;
    expect(latn).not.toBe(hani);
    const gs = await html('<p>abc…</p><p>漢字…</p>', '', 'p { font-family: CJK }');
    const dots = gs.filter((g) => g.text === '…').map((g) => g.glyphIds![0]);
    expect(dots).toEqual([latn, hani]);
  });
  it('書体に字の言語の言語系が無いときも、用字は当てる', async () => {
    const fk = (await import('fontkit')).create(cjk) as unknown as { layout(t: string, f?: unknown, s?: string): { glyphs: Array<{ id: number }> } };
    const latn = fk.layout('…', [], 'latn').glyphs[0].id;
    // 汎 CJK の書体に、ドイツ語の言語系 (DEU) は無い
    const gs = await html('<p>abc…</p>', 'de', 'p { font-family: CJK }');
    expect(gs.find((g) => g.text === '…')!.glyphIds![0]).toBe(latn);
  });
});
