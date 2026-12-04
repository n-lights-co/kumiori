/**
 * タイプセッターを作るときに出た警告 (フォントの読み込みなど) も、文書を組む呼び出しの言語 (lang) の文で出す (docs/library.md の lang)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createTypesetter, DEFAULT_FONTS } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

describe('タイプセッターを作るときの警告の言語', () => {
  it('呼び出しごとの lang の文になる (code と args は同じ)', async () => {
    const ts = await createTypesetter({ loadFont: loadCachedFont, genericFonts: { serif: 'NoSuchFont' } });
    const en = await ts.typeset('<p>x</p>', { lang: 'en' });
    const ja = await ts.typeset('<p>x</p>', { lang: 'ja' });
    const pick = (r: typeof en) => r.diagnostics.find((d) => d.code === 'font/generic-not-loaded')!;
    expect(pick(en).message).toBe('the genericFonts font "NoSuchFont" is not loaded (pass its font file in fonts)');
    expect(pick(ja).message).toBe('genericFonts のフォント "NoSuchFont" が読み込まれていません (fonts でフォントファイルを渡してください)');
    expect(pick(en).args).toEqual(pick(ja).args);
    expect(en.warnings.join('\n')).toContain('is not loaded');
  });
});
