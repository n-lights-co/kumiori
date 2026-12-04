/**
 * grid の組み方を Chromium の描画と比べる (見本は scripts/grid-chromium-samples.mjs、Chromium で測った箱は test/grid-chromium.json。
 * 見本を直したら node scripts/grid-chromium.mjs で書き直す)。行・領域・暗黙の行・配置・列の大きさの決め方 (CSS Grid 1 §7・§8・§11)。
 * 項目の箱 (背景の色ごとの位置と大きさ) が、Chromium と TOL pt の内で同じ
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS } from '../src/index';
import { ensureFonts } from './helpers';
import { boxDiffs, kumioriBoxes } from './chromiumBoxes';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const TOL = 0.6;
const data = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'grid-chromium.json'), 'utf8')) as { width: number; samples: Array<{ name: string; body: string; relative?: boolean; boxes: Record<string, number[][]> }> };

/** 見本の文書 (scripts/grid-chromium.mjs の sampleHtml と同じ) */
const sampleHtml = (body: string) =>
  `<!DOCTYPE html><html><head><style>@page { size: ${data.width * 0.75}pt 2000pt; margin: 0 } body { margin: 0; font-family: sans-serif; font-size: 16px; line-height: 20px }</style></head><body>${body}</body></html>`;

describe('grid の組み方は Chromium と同じ (test/grid-chromium.json)', () => {
  for (const s of data.samples) {
    it(s.name, async () => {
      const got = await kumioriBoxes(sampleHtml(s.body));
      const bad = boxDiffs(s.boxes, got, TOL, s.relative);
      expect(bad).toEqual([]);
    });
  }
});
