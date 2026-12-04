/**
 * 組版の性質の試験 (scripts/check-properties.mjs の字の保存) で見つけた、字がページの外に出て失われる組み方。
 *  - セルの中の表の、いまのページの残りに 1 行も入らない高い行: 次のページの頭から分ける (CSS Fragmentation 3 §4.4・XSL 1.1 §7.20.3)
 *  - XSL-FO の、列の幅が読み込みで決まらないセルの中の width="100%" の表: 基準はセルの幅 (XSL 1.1 §5.3.2・§6.7.10)。表の幅ではない
 *  - 縦書きの段組の中の、縦に並べる flex の寄せる項目: 行の向きの大きさは段の中の fit-content (Flexbox 1 §9.4 の 11)
 *  - 表のセル・リストの項目の中のページより高い float: 断片の高さはページの使える長さまで、float だけのページの後ろの行は次のページへ
 *  - 縦書きの、ページをまたぐリストの項目: 記号の行の基線にそろえる最初の行の伸ばしは横書きだけ (縦書きでは最初の断片が長すぎて分けられなかった)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_FONTS, typeset } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';
import { pdfText, pdfWordBoxes, wordsOutsidePage } from '../scripts/properties-lib.mjs';

const hasPoppler = pdfText(os.devNull) !== undefined;

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const LONG = 'あいうえおかきくけこさしすせそ'.repeat(25);

/** ページの外の語 (pdftotext -bbox) と、溢れの警告 */
async function outside(text: string, kind: 'html' | 'fo') {
  const r = await typeset(text, { loadFont: loadCachedFont, kind });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kumiori-loss-')), 'a.pdf');
  fs.writeFileSync(file, await r.toPdf());
  const out = wordsOutsidePage(pdfWordBoxes(file) ?? []);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  return { out, warnings: r.warnings.filter((w) => /溢れ/.test(w)) };
}

const fo = (body: string, h = '100mm') =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xml:lang="ja"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="158mm" page-height="${h}" margin="19mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body" font-size="9pt">${body}</fo:flow></fo:page-sequence></fo:root>`;

describe.skipIf(!hasPoppler)('生成した文書で見つけた、字がページの外に出る組み方', () => {
  it('セルの中の表の、ページより高い 2 つの行を、どちらも分ける', async () => {
    const inner = `<fo:table><fo:table-column column-width="75pt"/><fo:table-body><fo:table-row><fo:table-cell><fo:block>${LONG}</fo:block></fo:table-cell></fo:table-row><fo:table-row><fo:table-cell><fo:block>${LONG}末</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table>`;
    const r = await outside(fo(`<fo:table><fo:table-column/><fo:table-body><fo:table-row><fo:table-cell>${inner}</fo:table-cell></fo:table-row></fo:table-body></fo:table>`), 'fo');
    expect(r.warnings).toEqual([]);
    expect(r.out).toEqual([]);
  });

  it('XSL-FO の自動の列のセルの中の width="100%" の表は、セルの外へはみ出さない', async () => {
    const r = await outside(
      fo(
        `<fo:table><fo:table-column/><fo:table-column/><fo:table-column column-width="proportional-column-width(1)"/><fo:table-body><fo:table-row><fo:table-cell/><fo:table-cell><fo:table width="100%"><fo:table-column/><fo:table-body><fo:table-row><fo:table-cell><fo:block>書入えにレセるなねイ lorem 子んメう lorem ク</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table></fo:table-cell><fo:table-cell><fo:block>右</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table>`,
      ),
      'fo',
    );
    expect(r.out).toEqual([]);
  });

  it('縦書きの、ページをまたぐリストの項目を分ける (記号のある項目)', async () => {
    const html = `<!doctype html><html lang="ja"><head><style>@page { size: 300pt 400pt; margin: 14mm } body { font-size: 11pt; line-height: 1.4; writing-mode: vertical-rl }</style></head><body><ul><li>${'あいうえおかきくけこさしすせそ'.repeat(40)}末</li></ul></body></html>`;
    const r = await outside(html, 'html');
    expect(r.warnings).toEqual([]);
    expect(r.out).toEqual([]);
  });

  for (const [name, body] of [
    ['表のセル', (f: string) => `<table><tr><td>${f}x</td></tr></table>`],
    ['リストの項目', (f: string) => `<ul><li>${f}x</li></ul>`],
  ] as const)
    it(`${name}の中のページより高い float を分け、後ろの行も次のページへ送る`, async () => {
      const f = `<div style="float:right">${'あいうえおかきくけこさしすせそ'.repeat(12)}</div>`;
      const html = `<!doctype html><html lang="ja"><head><style>@page { size: 200pt 300pt; margin: 19mm } body { font-size: 11pt; line-height: 1.5 }</style></head><body>${body(f)}</body></html>`;
      const r = await outside(html, 'html');
      expect(r.warnings).toEqual([]);
      expect(r.out).toEqual([]);
    });

  it('縦書きの段組の中の、縦に並べる flex の中央に寄せる項目は、段の中に収まる', async () => {
    const html = `<!doctype html><html lang="ja"><head><style>@page { size: A5 landscape; margin: 20mm } body { font-size: 11pt; line-height: 1.4; writing-mode: vertical-rl; text-align: justify; column-count: 2; column-gap: 1em }</style></head><body>頁<div style="display:flex;flex-direction:column-reverse;align-items:center"><div style="background-color:#2ba422">横見画 lorem つりや typesetting むとはうなテ</div></div></body></html>`;
    const r = await outside(html, 'html');
    expect(r.out).toEqual([]);
  });
});
