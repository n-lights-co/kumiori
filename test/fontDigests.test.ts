/**
 * 既定のフォントの SHA-256 の表 (src/fontDigests.ts) と、Node のフォントの読み込み (localFont) の照らし合わせ
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FONT_SHA256 } from '../src/fontDigests';
import { FONT_SPECS, LATIN_SPECS } from '../src/fontMapping';
import { localFont } from '../src/nodeFonts';
import { fontDir } from './helpers';

describe('既定のフォントの SHA-256 の表', () => {
  it('fontMapping.ts の取得する URL が、どれも表にあり、表に余分な URL が無い', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/fontMapping.ts'), 'utf8');
    const urls = [...new Set([...src.matchAll(/https:\/\/[^'"` ]+\.(?:ttf|otf|woff2?)/g)].map((m) => m[0]))].sort();
    expect(urls.length).toBeGreaterThan(20);
    expect(Object.keys(FONT_SHA256).sort()).toEqual(urls);
    for (const d of Object.values(FONT_SHA256)) expect(d).toMatch(/^[0-9a-f]{64}$/);
  });
  it('localFont: キャッシュの、フォントらしいが中身の違うファイルは使わずに捨てて取り直す。中身の合うファイルは使う', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kumiori-digest-'));
    const spec = FONT_SPECS.find((x) => x.family === 'Noto Serif JP' && (x.weight ?? 400) === 400)!;
    const name = 'NotoSerifJP-Regular.ttf';
    // 先頭はフォントらしい (TrueType) が、既定のフォントではない中身。直す前は、そのまま既定のフォントとして使った
    fs.writeFileSync(path.join(dir, name), new Uint8Array([0, 1, 0, 0, ...new Array(60).fill(7)]));
    const load = localFont(undefined, dir, () => {}, 1);
    await expect(load(spec)).rejects.toThrow(/フォントを取得できません/);
    expect(fs.existsSync(path.join(dir, name))).toBe(false);
    // 中身の合うファイル (試験の取得したフォント) は使う
    const real = path.join(fontDir, 'Tinos-Regular.ttf');
    if (fs.existsSync(real)) {
      const tinos = LATIN_SPECS.find((x) => x.family === 'Tinos' && (x.weight ?? 400) === 400 && !x.style)!;
      fs.copyFileSync(real, path.join(dir, 'Tinos-Regular.ttf'));
      const buf = await localFont(undefined, dir, () => {}, 1)(tinos);
      expect(buf?.byteLength).toBe(fs.statSync(real).size);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
