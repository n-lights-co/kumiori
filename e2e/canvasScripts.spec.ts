/**
 * 画面 (Canvas) の、書体をブラウザに登録して描く道 (FontFace に登録して fillText する。canvasRenderer.ts の drawGlyph) を、用字ごとに確かめる結合テスト。
 * 同じ組版の結果を、fillText の道と、書体の輪郭から描く道 (glyphOutlines。PDF と同じ fontkit の字形) で描き、字の画素がほぼ同じになることを見る
 * (ブラウザの整形 (Chromium の HarfBuzz) が、字の単位ごとに、組版 (fontkit) と同じ字形を選んでいるか)。
 * 組版が言語・前後の文脈の印を付けた字 (locl・ベンガル文字の語の途中の母音記号など) は、ブラウザの fillText では選べないので、どちらの道も輪郭で描く。
 * 書体は、テストが取得する Noto などの書体 (test/helpers.ts の extraTestFont・既定の書体。.cache/fonts)
 */
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { defaultFontBuffer, extraTestFont, fontDir } from '../test/helpers';

type Case = { name: string; file: string; text: string; lang?: string; vertical?: boolean };
const CASES: Case[] = [
  { name: 'ラテン文字', file: 'Tinos-Regular.ttf', text: 'Typesetting affine office' },
  { name: '和文 (横書き)', file: 'NotoSerifJP-Regular.ttf', text: '日本語の組版、「括弧」。', lang: 'ja' },
  { name: '和文 (縦書き)', file: 'NotoSerifJP-Regular.ttf', text: '縦書きの「括弧」ー。', lang: 'ja', vertical: true },
  { name: 'アラビア文字', file: 'NotoSansArabic-Regular-v33.ttf', text: 'السلام عليكم' },
  { name: 'ヘブライ文字', file: 'NotoSansHebrew-Regular-v50.ttf', text: 'שָׁלוֹם עוֹלָם' },
  { name: 'デーヴァナーガリー', file: 'NotoSansDevanagari-Regular-v33.ttf', text: 'हिन्दी भाषा' },
  { name: 'タイ文字', file: 'NotoSansThai-Regular-v29.ttf', text: 'ภาษาไทย น้ำ' },
  { name: 'ベンガル文字 (前後の文脈で字形が変わる)', file: 'NotoSerifBengali-Regular-v31.ttf', text: 'মনোভাব অধিকার', lang: 'bn' },
];

for (const c of CASES) {
  test(`Canvas: ${c.name} を、fillText の道と輪郭から描く道で、ほぼ同じ画素に描く`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const file = /^Noto(Serif|Sans)JP|^Tinos/.test(c.file) ? (await defaultFontBuffer(c.file), path.join(fontDir, c.file)) : await extraTestFont(c.file as never);
    const b64 = fs.readFileSync(file).toString('base64');
    await page.goto('/');
    const r = await page.evaluate(
      async ({ b64, c }) => {
        const buf = Uint8Array.from(atob(b64), (x) => x.charCodeAt(0)).buffer;
        const src = (p: string) => import(/* @vite-ignore */ p);
        const { FontManager } = (await src('/src/fontManager.ts')) as typeof import('../src/fontManager');
        const { Measurer } = (await src('/src/measurer.ts')) as typeof import('../src/measurer');
        const { LayoutEngine } = (await src('/src/layoutEngine.ts')) as typeof import('../src/layoutEngine');
        const { renderSheetToCanvas } = (await src('/src/canvasRenderer.ts')) as typeof import('../src/canvasRenderer');
        const fonts = new FontManager();
        await fonts.registerBuffer('KumioriScriptTest', 400, buf, true);
        await document.fonts.ready;
        const engine = new LayoutEngine(fonts, new Measurer(fonts, 'fontkit'), { defaultFontFamily: 'KumioriScriptTest' });
        const wm = c.vertical ? 'vertical-rl' : 'horizontal-tb';
        const tree = engine.layout({
          type: 'document',
          sequences: [
            {
              type: 'page-sequence',
              master: { width: c.vertical ? 60 : 300, height: c.vertical ? 300 : 60, bleed: 0, trimMarks: false, margins: { top: 5, right: 5, bottom: 5, left: 5 } },
              flow: { type: 'flow', writingMode: wm, fontSize: 20, children: [{ type: 'block', textAlign: 'start', ...(c.lang ? { language: c.lang } : {}), children: [c.text] }] },
            },
          ],
        } as never);
        const sheet = tree.sheets[0];
        const scale = 3;
        const ink = (outlines: boolean) => {
          const canvas = document.createElement('canvas');
          renderSheetToCanvas(sheet, canvas, fonts, { scale, devicePixelRatio: 1, glyphOutlines: outlines });
          const ctx = canvas.getContext('2d')!;
          const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const out = new Uint8Array(data.length / 4);
          for (let i = 0; i < out.length; i++) out[i] = data[i * 4] < 128 && data[i * 4 + 3] > 0 ? 1 : 0;
          return { out, width: canvas.width };
        };
        const a = ink(false);
        const b = ink(true);
        let both = 0;
        let either = 0;
        for (let i = 0; i < a.out.length; i++) {
          if (a.out[i] || b.out[i]) either++;
          if (a.out[i] && b.out[i]) both++;
        }
        return { both, either };
      },
      { b64, c },
    );
    if (process.env.KUMIORI_E2E_PRINT) console.log(c.name, (r.both / r.either).toFixed(4));
    expect(errors).toEqual([]);
    expect(r.either).toBeGreaterThan(100);
    // 字の画素の重なり (どちらかの道で塗った画素のうち、両方で塗った画素の割合)。縁のぼかし (アンチエイリアス) の違いの分だけ違ってよい
    expect(r.both / r.either).toBeGreaterThan(0.85);
  });
}
