/**
 * 中身の無い箱も、高さがあればページの中身として数える (CSS Fragmentation 3 §4.4)。空の div の後ろの段落は、ページの始めの段落ではないので、
 * orphans を守る (Chromium の印刷と同じ)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const linesPerPage = async (lead: string) => {
  const html = `<!doctype html><html lang="en"><head><title>t</title><style>@page{size:300px 300px;margin:20px} body{margin:0;font-size:16px;line-height:20px} p{margin:0;orphans:2;widows:2}</style></head><body>${lead}<p>${'word '.repeat(80)}</p></body></html>`;
  const r = await typesetHtml(html, { loadFont: loadCachedFont });
  return r.areaTree.sheets.map((s) => JSON.stringify(s.page.regionBody).split('"type":"line"').length - 1);
};

describe('高さだけの空の箱の後ろの orphans', () => {
  it('空の div の後ろに 1 行しか入らなければ、段落を次のページへ送る', async () => {
    // 1 ページ目の残りは 1 行分 (260px − 240px)。直す前は、空の div をページの中身と数えず、1 行だけを残して分けた
    expect((await linesPerPage('<div style="height:240px"></div>'))[0]).toBe(0);
    // 中身のある箱の後ろと同じ
    expect((await linesPerPage('<div style="height:240px">x</div>'))[0]).toBe(1);
  });
});
