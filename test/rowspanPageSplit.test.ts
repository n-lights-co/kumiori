/**
 * 行をまたぐセルを含む行の塊がページに入らないとき、行の境目で分け、またぐセルの中身もページの終わりで分けて、次のページへ続ける
 * (CSS Fragmentation 3 §2・CSS 2.1 §17.5.3・XSL 1.1 §7.20.3)。前は、またぐセルを行ごとに分けて中身を最初の行に置いた
 */
import { describe, expect, it } from 'vitest';
import { typeset } from '../src/index';
import { loadCachedFont } from './helpers';

/** ページごとの字 (終わりのページ番号は除く) */
async function pagesText(html: string): Promise<string[]> {
  const r = await typeset(html, { kind: 'html', loadFont: loadCachedFont });
  return r.areaTree.sheets.map((sh) => (JSON.stringify(sh).match(/"text":"[^"]*"/g) ?? []).map((x) => x.slice(8, -1)).join('')).map((t, k) => (t.endsWith(String(k + 1)) ? t.slice(0, -String(k + 1).length) : t));
}

const doc = (collapse: boolean, rows: number, lines: number) => {
  const long = Array.from({ length: lines }, (_, k) => `L${k}`).join('<br>');
  const body = Array.from({ length: rows }, (_, k) => (k === 0 ? `<tr><td rowspan="${rows}" style="background:#eee">${long}</td><td>a${k}</td></tr>` : `<tr><td>a${k}</td></tr>`)).join('');
  return `<!DOCTYPE html><html><head><style>@page{size:300pt 300pt;margin:20pt} body{margin:0;font:10pt/12pt sans-serif} td{border:1px solid #000;vertical-align:top}</style></head><body><p>before</p><table style="border-collapse:${collapse ? 'collapse' : 'separate'};width:100%">${body}<tr><td>z</td><td>z2</td></tr></table><p>after</p></body></html>`;
};

describe('行をまたぐセルの中身を、ページの途中で分けて続ける', () => {
  for (const collapse of [true, false]) {
    it(`全部の行が 1 ページ目に入り、またぐセルの中身だけが続く (${collapse ? 'collapse' : 'separate'})`, async () => {
      const p = await pagesText(doc(collapse, 4, 60));
      // 1 ページ目に、中身の前の部分と、行の a0〜a3。続きは 2・3 ページ目、最後の行 z は中身の後ろ
      expect(p[0]).toMatch(/^beforeL0.*L1[0-9]a0a1a2a3/);
      expect(p[1]).toMatch(/^L(19|2\d)/);
      expect(p.join('|')).toMatch(/L59(\|)?zz2(\|)?after/);
      // 中身は 1 度ずつ
      expect(p.join('').match(/L59/g)).toHaveLength(1);
      expect(p.join('').match(/L0(?!\d)/g)).toHaveLength(1);
    });
  }
  it('行もページをまたぐときは、行の境目で分け、またぐセルの続きは次のページの行の横に置く', async () => {
    const p = await pagesText(doc(true, 30, 60));
    // 1 ページ目に入る行まで (a0〜) と、中身の前の部分。2 ページ目は、続きの行と中身の続き
    expect(p[0]).toMatch(/^beforeL0/);
    expect(p[0]).toMatch(/a0a1/);
    const first = Number(/L(\d+)a0/.exec(p[0])![1]);
    expect(p[1]).toMatch(new RegExp(`^L${first + 1}(?!\\d)`));
    // 行も中身も、どれも 1 度ずつ
    const all = p.join('');
    for (let k = 0; k < 30; k++) expect(all.match(new RegExp(`a${k}(?!\\d)`, 'g')), `a${k}`).toHaveLength(1);
    for (let k = 0; k < 60; k++) expect(all.match(new RegExp(`L${k}(?!\\d)`, 'g')), `L${k}`).toHaveLength(1);
  });
});
