/**
 * 組み方 (表・flex・画像・フォームの部品など) を Chromium の描画と比べる (見本は scripts/layout-chromium-samples.mjs、Chromium で測った箱は
 * test/layout-chromium.json。見本を直したら node scripts/layout-chromium.mjs で書き直す)。背景の色ごとの箱が、Chromium と TOL pt の内で同じ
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
const data = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'layout-chromium.json'), 'utf8')) as {
  width: number;
  samples: Array<{ name: string; body: string; css?: string; relative?: boolean; inline?: boolean | 'vertical'; boxes: Record<string, number[][]> }>;
};

/** 見本の文書 (scripts/layout-chromium-samples.mjs の sampleHtml と同じ) */
const sampleHtml = (s: { body: string; css?: string }) =>
  `<!DOCTYPE html><html><head><style>@page { size: ${data.width * 0.75}pt 2000pt; margin: 0 } body { margin: 0; font-family: sans-serif; font-size: 16px; line-height: 20px } table { margin: 0 } td, th { padding: 0; border: none; font-weight: normal } ${s.css ?? ''}</style></head><body>${s.body}</body></html>`;

describe('組み方は Chromium と同じ (test/layout-chromium.json)', () => {
  for (const s of data.samples) {
    it(s.name, async () => {
      expect(boxDiffs(s.boxes, await kumioriBoxes(sampleHtml(s)), TOL, s.relative, s.inline)).toEqual([]);
    });
  }
});
