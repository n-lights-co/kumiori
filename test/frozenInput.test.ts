/**
 * 組版が入力 (読み込んだ文書の木) を書き換えないこと (台帳の PKG-97。design/incremental-import.md の案 Y1 の下ごしらえ)。
 * 読み込みの結果を、組み直しで再利用する (XSL-FO の page-sequence の単位) ので、組版は入力を写してから変える。
 * 開発用の環境変数 KUMIORI_FREEZE_INPUT で、読み込んだ木を Object.freeze してから組み、書き換えれば TypeError で落ちることを使う
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { DEFAULT_FONTS, typeset } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';
// @ts-expect-error JavaScript のモジュール
import { extractSamples } from '../scripts/conformance-lib.mjs';

let saved: string | undefined;
beforeAll(async () => {
  saved = process.env.KUMIORI_FREEZE_INPUT;
  process.env.KUMIORI_FREEZE_INPUT = '1';
  await ensureFonts([...DEFAULT_FONTS.base, ...DEFAULT_FONTS.mono]);
}, 300_000);
afterAll(() => {
  if (saved === undefined) delete process.env.KUMIORI_FREEZE_INPUT;
  else process.env.KUMIORI_FREEZE_INPUT = saved;
});

/** 見本を page-sequence (XSL-FO)・section (HTML) に分けて並べた 1 つの文書 */
function samplesDoc(kind: 'fo' | 'html'): string {
  const file = kind === 'fo' ? 'docs/conformance/fo/kumiori-xsl-fo.fo' : 'docs/conformance/html/kumiori-html-css.html';
  const samples = extractSamples(fs.readFileSync(file, 'utf8'), kind) as Array<{ raw: string }>;
  const groups: string[] = [];
  for (let i = 0; i < samples.length; i += 10) groups.push(samples.slice(i, i + 10).map((x) => (kind === 'fo' ? `<fo:block>${x.raw}</fo:block>` : `<div>${x.raw}</div>`)).join('\n'));
  if (kind === 'html') return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"></head><body>${groups.map((g) => `<section>${g}</section>`).join('\n')}</body></html>`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" xml:lang="ja">` +
    `<fo:layout-master-set><fo:simple-page-master master-name="p" page-width="148mm" page-height="210mm" margin="12mm"><fo:region-body margin-top="8mm"/><fo:region-before extent="6mm"/></fo:simple-page-master></fo:layout-master-set>\n` +
    groups.map((g) => `<fo:page-sequence master-reference="p"><fo:static-content flow-name="xsl-region-before"><fo:block><fo:retrieve-marker retrieve-class-name="h" retrieve-boundary="document"/> <fo:page-number/></fo:block></fo:static-content><fo:flow flow-name="xsl-region-body">${g}</fo:flow></fo:page-sequence>`).join('\n') +
    `</fo:root>`
  );
}

describe('組版は、凍結した入力の木を書き換えずに組める', () => {
  it('XSL-FO: 対応仕様説明書の見本を page-sequence に分けた文書', async () => {
    const r = await typeset(samplesDoc('fo'), { kind: 'fo', loadFont: loadCachedFont });
    expect(r.pageCount).toBeGreaterThanOrEqual(5);
  }, 300_000);

  it('HTML: 対応仕様説明書の見本を並べた文書', async () => {
    const r = await typeset(samplesDoc('html'), { kind: 'html', loadFont: loadCachedFont });
    expect(r.pageCount).toBeGreaterThanOrEqual(5);
  }, 300_000);

  it('行グループの終わりを越える rowspan の表 (切ったセルは、写した表で組む)', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `<tr><td rowspan="${i % 3 ? 1 : 65534}">${i}</td><td>行</td></tr>`).join('');
    const r = await typeset(`<table><thead><tr><th rowspan="5">見出し</th><th>x</th></tr></thead><tbody>${rows}</tbody></table>`, { kind: 'html', loadFont: loadCachedFont });
    expect(r.pageCount).toBeGreaterThan(0);
  }, 120_000);
});
