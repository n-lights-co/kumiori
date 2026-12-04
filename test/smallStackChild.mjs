/**
 * test/smallStack.test.ts が、スタックを小さくした子のプロセス (node --stack-size=…) で動かすもの。
 * 使い方: node --stack-size=<KB> test/smallStackChild.mjs <ビルドの置き場> <書体の置き場> [<形の名前>,…] [nestingDepth]
 * 形ごとに、深い入れ子の文書を組み、PDF にし、全部のページを SVG と PNG に描画して、結果を 1 行の JSON で書く
 * ({ shape, ok, pages, code, name, message })。形の一覧は SHAPES (深さは、入れ子の深さの上限いっぱい: limits.ts の NESTING_DEPTHS)
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [build, fontDir, only, depthArg] = process.argv.slice(2);
const lib = await import(pathToFileURL(path.join(build, 'index.js')).href);
const { createFontLoader } = await import(pathToFileURL(path.join(build, 'node.js')).href);
const loadFont = createFontLoader({ cacheDir: fontDir, log: () => {} });

const H = (b) => `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>${b}</body></html>`;
const FO = (b) =>
  `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="p"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${b}</fo:flow></fo:page-sequence></fo:root>`;
const open = (tag, n) => tag.repeat(n);
// HTML は上限 (128 段) を超える 130 段を開く (超えた分は平らにする)。XSL-FO は上限 (250 段) の内いっぱい (fo:root・page-sequence・flow の 3 段を除く)。
// SVG・MathML は上限 (250・300 段) を超える深さ
const HTML_N = 130;
export const SHAPES = {
  div: () => H(open('<div>', HTML_N) + 'x'),
  span: () => H(open('<span>', HTML_N) + 'x'),
  li: () => H(open('<ul><li>x', HTML_N)),
  ol: () => H(open('<ol><li>', HTML_N) + 'x'),
  td: () => H(open('<table><tr><td>x', HTML_N)),
  table: () => H(open('<table>', HTML_N)),
  blockquote: () => H(open('<blockquote>', HTML_N) + 'x'),
  flexColumn: () => H(open('<div style="display:flex;flex-direction:column">', HTML_N) + 'x'),
  flexRow: () => H(open('<div style="display:flex">', HTML_N) + 'x'),
  flexTable: () => H(open('<div style="display:flex"><table><tr><td>', HTML_N) + 'x'),
  grid: () => H(open('<div style="display:grid">', HTML_N) + 'x'),
  inlineBlock: () => H(open('<span style="display:inline-block">', HTML_N) + 'x'),
  float: () => H(open('<div style="float:left">', HTML_N) + 'x'),
  relative: () => H(open('<div style="position:relative">', HTML_N) + 'x'),
  columns: () => H(open('<div style="columns:2">', HTML_N) + 'x'),
  transform: () => H(open('<div style="transform:rotate(1deg)">', HTML_N) + 'x'),
  opacity: () => H(open('<div style="opacity:.99">', HTML_N) + 'x'),
  vertical: () => H(open('<div style="writing-mode:vertical-rl">', HTML_N) + 'x'),
  svgG: () => H(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">${open('<g>', 260)}<rect width="10" height="10"/>${'</g>'.repeat(260)}</svg>`),
  svgSvg: () => H(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">${open('<svg>', 260)}<rect width="10" height="10"/>${'</svg>'.repeat(260)}</svg>`),
  mathRow: () => H(`<math>${open('<mrow>', 310)}<mi>x</mi>${'</mrow>'.repeat(310)}</math>`),
  mathFrac: () => H(`<math>${open('<mfrac><mi>a</mi>', 310)}<mi>x</mi>${'</mfrac>'.repeat(310)}</math>`),
  foBlock: () => FO(`${open('<fo:block>', 244)}x${'</fo:block>'.repeat(244)}`),
  foBlockContainer: () => FO(`${open('<fo:block-container>', 244)}<fo:block>x</fo:block>${'</fo:block-container>'.repeat(244)}`),
  foInline: () => FO(`<fo:block>${open('<fo:inline>', 244)}x${'</fo:inline>'.repeat(244)}</fo:block>`),
  foTable: () => FO(`${open('<fo:table><fo:table-body><fo:table-row><fo:table-cell>', 60)}<fo:block>x</fo:block>${'</fo:table-cell></fo:table-row></fo:table-body></fo:table>'.repeat(60)}`),
  foList: () =>
    FO(`${open('<fo:list-block><fo:list-item><fo:list-item-label><fo:block>-</fo:block></fo:list-item-label><fo:list-item-body>', 48)}<fo:block>x</fo:block>${'</fo:list-item-body></fo:list-item></fo:list-block>'.repeat(48)}`),
};

const names = only ? only.split(',') : Object.keys(SHAPES);
for (const shape of names) {
  const text = SHAPES[shape]();
  const o = { loadFont, ...(shape.startsWith('fo') ? { kind: 'fo' } : {}), ...(depthArg ? { limits: { nestingDepth: Number(depthArg) } } : {}) };
  try {
    const r = await lib.typeset(text, o);
    await r.toPdf();
    for (let k = 0; k < r.pageCount; k++) {
      await r.renderPageToSvg(k);
      await r.renderPageToPng(k, { dpi: 24 });
    }
    console.log(JSON.stringify({ shape, ok: true, pages: r.pageCount }));
  } catch (e) {
    console.log(JSON.stringify({ shape, ok: false, name: e?.name, code: e?.code, message: String(e?.message ?? e).slice(0, 300) }));
  }
}
