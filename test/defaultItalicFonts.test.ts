/**
 * 既定の欧文のフォントの斜体と、アンテナハウス互換の幅の照合:
 *  - 斜体の文字 (font-style: italic) があれば、Tinos・Arimo (と等幅の指定があれば Cousine) の Italic・Bold Italic を読み込み、
 *    斜体のフォントで組む (前は立体を傾けて描いた)。使う太さだけ読む。読めなければ、知らせずに立体を傾けて描く
 *  - 互換の指定の幅の照合 (FontManager.widthMatchAh): 求める幅にいちばん近い幅の書体。同じだけ離れていれば標準の幅に近い方 (nearestWidth)
 *  - XSL-FO の font-stretch のキーワードと wider・narrower は、どのモードでも CSS の比率 (CSS Fonts 4 §2.3)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { DEFAULT_FONTS, childrenOf, typesetHtml, type AreaNode, type FontSpec } from '../src/index';
import { nearestWidth, matchWidth } from '../src/fontManager';
import { usedItalicWeights } from '../src/fontMapping';
import { importXslFo } from '../src/xslfoImport';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base, ...DEFAULT_FONTS.italic]);
}, 300_000);

/** 文字ごとの、組んだフォント (fontId) と、立体を傾けて描く印 (italic) */
async function glyphs(body: string, loadFont: (spec: FontSpec) => Promise<ArrayBuffer | undefined> = loadCachedFont) {
  const r = await typesetHtml(`<html><body>${body}</body></html>`, { loadFont: loadFont as never });
  const out = new Map<string, { fontId?: string; italic?: boolean }>();
  const rec = (a: AreaNode) => {
    const g = a as unknown as { text?: string; fontId?: string; italic?: boolean };
    if (a.type === 'glyph' && g.text && !out.has(g.text)) out.set(g.text, { fontId: g.fontId, italic: g.italic });
    for (const c of childrenOf(a)) rec(c);
  };
  rec(r.areaTree.sheets[0].page as unknown as AreaNode);
  return { out, warnings: r.warnings, specs: [] as string[] };
}

describe('既定のフォントの斜体', () => {
  it('em・i の文字は、Tinos の Italic・Bold Italic で組む (立体を傾けない)', async () => {
    const { out, warnings } = await glyphs('<p>ab <em>cd</em> <b><i>ef</i></b> <span style="font-family:sans-serif"><i>gh</i></span></p>');
    expect(out.get('a')).toEqual({ fontId: 'Tinos@400', italic: undefined });
    expect(out.get('c')).toEqual({ fontId: 'Tinos{ital=1}@400', italic: undefined });
    expect(out.get('e')).toEqual({ fontId: 'Tinos{ital=1}@700', italic: undefined });
    expect(out.get('g')?.fontId).toBe('Arimo{ital=1}@400');
    expect(warnings).toEqual([]);
  });
  it('等幅の斜体は Cousine の Italic', async () => {
    const { out } = await glyphs('<p><code><i>xy</i></code></p>');
    expect(out.get('x')?.fontId).toBe('Cousine{ital=1}@400');
  });
  it('斜体のフォントを読めなければ、知らせずに立体を傾けて描く', async () => {
    const asked: string[] = [];
    const load = async (spec: FontSpec) => {
      if (spec.style) {
        asked.push(`${spec.family} ${spec.weight}`);
        throw new Error('offline');
      }
      return loadCachedFont(spec);
    };
    const { out, warnings } = await glyphs('<p><em>cd</em></p>', load as never);
    expect(out.get('c')).toEqual({ fontId: 'Tinos@400', italic: true });
    expect(warnings).toEqual([]);
    // 使う太さ (400) だけを読みに行く。等幅の指定が無いので Cousine は読まない
    expect(asked.sort()).toEqual(['Arimo 400', 'Tinos 400']);
  });
  it('斜体の文字の無い文書は、斜体のフォントを読まない', async () => {
    const asked: string[] = [];
    await glyphs('<p>ab <b>cd</b></p>', (async (spec: FontSpec) => (spec.style && asked.push(spec.family), loadCachedFont(spec))) as never);
    expect(asked).toEqual([]);
  });
  it('usedItalicWeights: 斜体の文字の太さ (受け継いだ指定も見る)', () => {
    const doc = { type: 'document', sequences: [{ type: 'page-sequence', flow: { type: 'flow', children: [{ type: 'block', fontStyle: 'italic', children: ['a', { type: 'inline', fontWeight: 700, children: ['b'] }, { type: 'inline', fontStyle: 'normal', fontWeight: 400, children: ['c'] }] }] } }] };
    expect([...usedItalicWeights(doc as never)].sort()).toEqual([400, 700]);
    expect(usedItalicWeights({ type: 'document', sequences: [{ type: 'page-sequence', flow: { type: 'flow', children: [{ type: 'block', children: ['a'] }] } }] } as never).size).toBe(0);
  });
});

describe('アンテナハウス互換の幅の照合', () => {
  // Arial (100%) と Arial Narrow (75%) を持つファミリー
  const ranges: Array<[number, number]> = [[100, 100], [75, 75]];
  it('いちばん近い幅。同じだけ離れていれば標準の幅に近い方 (仕様は 100% 以下なら狭い方から)', () => {
    expect(nearestWidth(ranges, 50)).toBe(75);
    expect(nearestWidth(ranges, 62.5)).toBe(75);
    expect(nearestWidth(ranges, 87.5)).toBe(100);
    expect(nearestWidth(ranges, 125)).toBe(100);
    expect(matchWidth(ranges, 87.5)).toBe(75);
  });
});

describe('XSL-FO の font-stretch のキーワード', () => {
  const fo = (attr: string) =>
    `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="m"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block font-stretch="${attr}">x</fo:block></fo:flow></fo:page-sequence></fo:root>`;
  const stretch = (attr: string, compat: boolean) => {
    const parse = (x: string) => new DOMParser().parseFromString(x, 'text/xml') as never;
    const r = importXslFo(fo(attr), parse, { compat: compat ? 'antenna' : 'spec' });
    let v: number | undefined;
    JSON.stringify(r.document, (_k, x) => (x && typeof x === 'object' && typeof x.fontStretch === 'number' && v === undefined && (v = x.fontStretch), x));
    return v;
  };
  it('どのモードも CSS の比率 (アンテナハウスの font-stretch-1 の見本と同じ)', () => {
    for (const compat of [false, true]) {
      expect(stretch('ultra-condensed', compat)).toBe(0.5);
      expect(stretch('semi-expanded', compat)).toBe(1.125);
      expect(stretch('ultra-expanded', compat)).toBe(2);
    }
  });
});
