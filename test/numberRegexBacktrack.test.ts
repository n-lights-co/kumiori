/**
 * 数の正規表現の後戻り: `\d+\.?\d*` の形は、数の続きの後で合わない値 (数字 10 万字の後に `!` など) で、
 * \d+ と \d* の分け方を全部試すので、値の長さの 2 乗の時間がかかった (shape-image-threshold で 60 秒・グリッドの fr で 22 秒)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';
import { cpuMs, scaled } from './timing';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

describe('数の正規表現の後戻り', () => {
  it('数字 10 万字の後に合わない字のある値を、値の長さに比例する時間で読み飛ばす', async () => {
    const bad = '1'.repeat(100_000) + '!';
    const html = `<!doctype html><html lang="en"><head><title>t</title><style>
      div { shape-image-threshold: ${bad}; grid-template-columns: ${bad}fr; grid-auto-rows: ${bad}fr; width: ${bad}px }
    </style></head><body><div style="display:grid">x</div></body></html>`;
    const { ms, value } = await cpuMs(() => typesetHtml(html, { loadFont: loadCachedFont }));
    expect(value.pageCount).toBe(1);
    expect(ms).toBeLessThan(scaled(5000));
  }, 120_000);
});
