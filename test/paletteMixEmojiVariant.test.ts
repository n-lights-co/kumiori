/**
 * カラーの絵文字の残り (CSS Fonts 4):
 *  - palette-mix() (§9.1): 2 つのパレットを、色の番号ごとに color-mix() で混ぜる
 *  - font-variant-emoji (§6.12): emoji・text は、絵文字の字に表示の指定 (U+FE0F・U+FE0E) を足して、色つきの書体・色の無い書体を選ぶ
 */
import fs from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import * as fontkit from 'fontkit';
import { typesetHtml, walkAreaTree } from '../src/index';
import { colorFontOf } from '../src/colorGlyph';
import { applyEmojiVariant } from '../src/textTransform';
import type { GlyphArea } from '../src/types';
import { extraTestFont } from './helpers';
import { loadFont, prepareFonts } from './paintPixels';

beforeAll(prepareFonts, 300_000);

describe('palette-mix() (CSS Fonts 4 §9.1)', () => {
  it('両側のパレットを色の番号ごとに混ぜる (100% と 0% は片側のパレットの色、50% は中間)', async () => {
    const b = fs.readFileSync(await extraTestFont('Nabla-v17.ttf'));
    const nabla = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    const cf = colorFontOf({ fk: fontkit.create(new Uint8Array(nabla)), buffer: nabla })!;
    const hex = (c: readonly number[]) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;
    const html = `<style>@font-face { font-family: "N"; src: url("n.ttf") }
      @font-palette-values --one { font-family: "N"; base-palette: 1 }
      p { font-family: "N" }</style>
      <p><span style="font-palette: palette-mix(in srgb, --one 100%, normal 0%)">A</span><span style="font-palette: palette-mix(in srgb, --one, normal)">B</span><span style="font-palette: palette-mix(in srgb, light)">C</span></p>`;
    const r = await typesetHtml(html, { loadFont, files: [{ name: 'n.ttf', data: nabla }] });
    const pal = new Map<string, GlyphArea['fontPalette']>();
    walkAreaTree(r.areaTree, (a) => void (a.type === 'glyph' && pal.set(a.text, a.fontPalette)));
    const one = cf.palette({ base: 1 });
    const zero = cf.palette();
    expect(pal.get('A')?.colors?.map(([, c]) => c)).toEqual(one.map(hex));
    const mid = pal.get('B')!.colors!;
    expect(mid).toHaveLength(one.length);
    // 中間の色 (sRGB で混ぜた成分は、両側の平均。8 ビットの丸めの差は 1 まで)
    const [, c0] = mid[0];
    const avg = one[0].slice(0, 3).map((v, k) => Math.round(((v + zero[0][k]) / 2) * 255));
    [1, 3, 5].forEach((at, k) => expect(Math.abs(parseInt(c0.slice(at, at + 2), 16) - avg[k])).toBeLessThanOrEqual(1));
    // 構文に合わない palette-mix() は normal
    expect(pal.get('C')).toBeUndefined();
    expect(r.warnings.filter((w) => /palette|知らない|未対応/.test(w))).toEqual([]);
  });
});

describe('font-variant-emoji (CSS Fonts 4 §6.12)', () => {
  it('emoji は既定で文字の表示の絵文字の字に U+FE0F、text はどの絵文字の字にも U+FE0E を足す。並び・指定のある字には足さない', () => {
    expect(applyEmojiVariant('a☺b😀', 'emoji')).toBe('a☺️b😀');
    expect(applyEmojiVariant('a☺b😀', 'text')).toBe('a☺︎b😀︎');
    expect(applyEmojiVariant('☺︎ 👍🏽 👨‍👩 #⃣ 1', 'emoji')).toBe('☺︎ 👍🏽 👨‍👩 #⃣ 1');
    expect(applyEmojiVariant('☺😀', 'unicode')).toBe('☺😀');
    expect(applyEmojiVariant('☺😀', 'normal')).toBe('☺😀');
  });
  it('HTML の字に効き、継承する。未対応として知らせない', async () => {
    const r = await typesetHtml('<p style="font-variant-emoji: emoji">☺<span style="font-variant-emoji: text">☺</span></p>', { loadFont });
    const texts: string[] = [];
    walkAreaTree(r.areaTree, (a) => void (a.type === 'glyph' && texts.push(a.text)));
    expect(texts.join('')).toContain('☺️');
    expect(texts.join('')).toContain('☺︎');
    expect(r.warnings.filter((w) => /font-variant-emoji/.test(w))).toEqual([]);
  });
});
