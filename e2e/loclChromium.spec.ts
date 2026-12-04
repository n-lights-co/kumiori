/**
 * 字の言語による字形 (OpenType の locl) を、Chromium と比べる結合テスト。同じフォントを @font-face で読んだ同じ文を、Chromium で組んだ字ごとの幅
 * (Range の幅) と、Kumiori で組んだ字の送りで比べる。引用符・ダッシュのような共通の字 (Unicode の Script が Common) にも、前後の字の用字と
 * 言語の字形を当てる (Chromium の HarfBuzz と同じ。UAX #24 の用字の区切り)。
 * 言語の無い文は比べない (Chromium は、言語が無くても共通の字に前後の字の用字を当てて組むので、用字ごとの既定の言語系の字形が違うフォントでは、
 * 字形が違うことがある。Kumiori は、言語の無い文の共通の字を、フォントの既定の用字で組む)。
 * 字間の詰め (text-spacing-trim) は止め、フォントの字の送りそのものを比べる。フォントは、テストが取得する Noto Serif JP・Noto Serif SC (.cache/fonts)
 */
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { typesetHtml, type FontSpec } from '../src/index';
import { defaultFontBuffer } from '../test/helpers';

const loadFont = async (spec: FontSpec) => defaultFontBuffer(path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));

const CASES = [
  { name: '日本語の文の中の引用符・ダッシュ (Noto Serif JP の JAN)', file: 'NotoSerifJP-Regular.ttf', lang: 'ja', text: '和文“引用”と‘語’—ダッシュ‼' },
  { name: '中国語の —— と引用符 (Noto Serif SC の ZHS)', file: 'NotoSerifSC-Regular.ttf', lang: 'zh-CN', text: '中文——破折号“引号”' },
];

const css = 'body{margin:0;font:20px/1 F;text-spacing-trim:space-all;font-kerning:none;white-space:nowrap}';

for (const c of CASES) {
  test(`locl: ${c.name} の字の幅が Chromium と同じ`, async ({ page }) => {
    const buf = Buffer.from(await defaultFontBuffer(c.file));
    const lang = c.lang ? ` lang="${c.lang}"` : '';
    // Kumiori: 字の送り (px に直す)
    const r = await typesetHtml(`<html${lang}><style>@font-face{font-family:F;src:url(f.ttf)} ${css}</style><body><p>${c.text}</p></body></html>`, {
      loadFont,
      fetchImages: false,
      fetchStyles: false,
      files: [{ name: 'f.ttf', data: new Uint8Array(buf) }],
    });
    const ours: Array<[string, number]> = [];
    const visit = (a: { type: string; text?: string; advance?: number; children?: unknown[] }) => {
      if (a.type === 'glyph') ours.push([a.text!, Math.round((a.advance! / 0.75) * 10) / 10]);
      for (const ch of a.children ?? []) visit(ch as never);
    };
    visit(r.areaTree.sheets[0].page.regionBody as never);
    // Chromium: 字ごとの Range の幅
    await page.goto('/');
    const theirs = await page.evaluate(
      async ({ b64, lang, text, css }) => {
        const data = Uint8Array.from(atob(b64), (x) => x.charCodeAt(0));
        const face = new FontFace('F', data);
        await face.load();
        document.fonts.add(face);
        const frame = document.createElement('iframe');
        frame.style.width = '2000px';
        document.body.appendChild(frame);
        const doc = frame.contentDocument!;
        doc.open();
        doc.write(`<!DOCTYPE html><html${lang ? ` lang="${lang}"` : ''}><head><style>${css}</style></head><body><p>${text}</p></body></html>`);
        doc.close();
        doc.fonts.add(face);
        await doc.fonts.ready;
        const t = doc.querySelector('p')!.firstChild!;
        const out: Array<[string, number]> = [];
        let i = 0;
        for (const ch of text) {
          const range = doc.createRange();
          range.setStart(t, i);
          range.setEnd(t, i + ch.length);
          out.push([ch, Math.round(range.getBoundingClientRect().width * 10) / 10]);
          i += ch.length;
        }
        return out;
      },
      { b64: buf.toString('base64'), lang: c.lang, text: c.text, css },
    );
    expect(ours).toEqual(theirs);
  });
}
