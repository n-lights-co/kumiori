/**
 * ページで分けた表のセルの、切れ目の余白 (CSS Fragmentation 3 §5.4 の box-decoration-break: slice)。
 * 切れ目では、セルの後ろ側の padding を付けないので、1 つ目の断片は、ページの下端まで中身を入れる (Chromium・WeasyPrint と同じ)。
 * 以前は、後ろ側の padding の分を空けてから分けていたので、ページに入る行が 1 行少なかった。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { childrenOf, DEFAULT_FONTS, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

function texts(sheet: AreaNode): string {
  let t = '';
  const rec = (a: AreaNode) => {
    const n = a as AreaNode & { text?: string };
    if (a.type === 'glyph') t += n.text ?? '';
    if (a.type === 'line') t += ' ';
    for (const c of childrenOf(a)) rec(c);
  };
  rec(sheet);
  return t;
}

describe('ページで分けた表のセルの切れ目の padding', () => {
  it('1 つ目の断片は、後ろ側の padding を空けずにページの下端まで入れる', async () => {
    // 本文の高さ 160pt。上の padding 9pt の後ろに、12pt の行が 12 行 (144pt) 入る (後ろの padding 9pt も空けると 11 行)
    const lines = Array.from({ length: 16 }, (_, i) => `l${i + 1}`).join('<br>');
    const html =
      `<!doctype html><style>@page{size:300pt 200pt;margin:20pt} body{margin:0;font:10pt/12pt serif} table{width:100%;border-spacing:0} td{padding:9pt;vertical-align:top}</style>` +
      `<table><tr><td>a</td><td>${lines}</td></tr></table>`;
    for (const style of ['browser', 'weasyprint']) {
      const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style } as never);
      const first = texts(r.areaTree.sheets[0]);
      expect(first).toContain('l12');
      expect(first).not.toContain('l13');
      expect(texts(r.areaTree.sheets[1])).toContain('l16');
    }
  }, 300_000);

  it('WeasyPrint: orphans で 1 つのセルの段落が次の断片へ移っても、ほかのセルの中身が入れば行を分ける。仕様の側 (browser): 行ごと次のページへ送る (Chromium と同じ)', async () => {
    // 本文の高さ 160pt。前の段落 (12pt) と高さ 120pt の箱の後ろ、残り 28pt。上の padding 9pt を除くと 19pt (1 行だけ入る)。
    // 1 つ目のセルの段落 (4 行) は orphans (2) を守れないので次の断片へ移り、2 つ目のセルの 1 行の段落は最初の断片に入る
    const html =
      `<!doctype html><style>@page{size:300pt 200pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0} table{width:100%;border-spacing:0} td{padding:9pt;vertical-align:top}</style>` +
      `<p>before</p><div style="height:120pt"></div><table><tr><td><p>a1<br>a2<br>a3<br>a4</p></td><td><p>b1</p></td></tr></table>`;
    const w = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style: 'weasyprint' } as never);
    const first = texts(w.areaTree.sheets[0]);
    expect(first).toContain('b1');
    expect(first).not.toContain('a1');
    expect(texts(w.areaTree.sheets[1])).toContain('a4');
    const g = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
    expect(texts(g.areaTree.sheets[0])).not.toContain('b1');
    expect(texts(g.areaTree.sheets[1])).toContain('a1');
  }, 300_000);

  it('中身は最初の断片に入っても後ろ側の padding まで入らなければ、padding を空けて中身を分ける (行ごと次のページへ送らない)。WeasyPrint の組み方は、行ごと送る', async () => {
    // 残り 48pt。セルの中身 3 行 (36pt) は上の padding 9pt と入るが、下の padding 9pt を足すと入らない。下の padding を空けて 2 行で分ける
    const html =
      `<!doctype html><style>@page{size:300pt 200pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0;orphans:1;widows:1} table{width:100%;border-spacing:0} td{padding:9pt;vertical-align:top}</style>` +
      `<p>before</p><div style="height:100pt"></div><table><tr><td><p>l1<br>l2<br>l3</p></td></tr></table>`;
    const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
    const first = texts(r.areaTree.sheets[0]);
    expect(first).toContain('l2');
    expect(first).not.toContain('l3');
    expect(texts(r.areaTree.sheets[1])).toContain('l3');
    // WeasyPrint 70.0 (layout/table.py) は、セルの中身が入っても行の高さがあふれれば、行を分け直さずに次のページへ送る
    const w = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style: 'weasyprint' } as never);
    expect(texts(w.areaTree.sheets[0])).not.toContain('l1');
  }, 300_000);

  it('WeasyPrint: padding のあるセルの直下の段落は、margin-bottom までページに入るときだけ置く (入らなければ段落ごと次の断片へ)', async () => {
    // 本文の高さ 260pt。段落 3 行の下端は 253pt で入るが、margin-bottom 10pt を足すと入らない
    const html =
      `<!doctype html><style>@page{size:300pt 300pt;margin:20pt} body{margin:0;font:10pt/12pt serif} table{border-spacing:0;width:100%} td{padding:5pt;vertical-align:top} p{margin:0 0 10pt}</style>` +
      `<p style="margin:0">x</p><div style="height:200pt"></div><table><tr><td>a</td><td><p>p1<br>p2<br>p3</p><div><p>d1<br>d2</p></div></td></tr></table>`;
    const w = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style: 'weasyprint' } as never);
    expect(texts(w.areaTree.sheets[0])).not.toContain('p1');
    const g = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
    expect(texts(g.areaTree.sheets[0])).toContain('p3');
  }, 300_000);
});
