/**
 * ページで分けたリストの最後の項目の、末尾の余白 (CSS 2.1 §8.3.1・CSS Fragmentation 3 §5.2)。
 * リストは記号の列と本文の列の表として組む。分けない項目は、本文のセルの最後の子の下の余白をセルの高さに数えず、表の外へ出して、
 * 表の後ろの余白と畳む (cellNode の trailingSpaceOut)。ページで分けた項目 (splitRow) は、最後の断片の高さにその余白を入れたうえ、
 * 表の後ろの余白とも重ねていたので、項目の後ろの段落との間が、余白 1 つ分広かった (Python の文書の、ページをまたぐ項目の中の pre の後ろ)。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { childrenOf, DEFAULT_FONTS, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 最後のページの、行の字と、ページの上端からの行の上端の位置 */
function lastPageLines(sheets: AreaNode[]): Array<{ text: string; y: number }> {
  const out: Array<{ text: string; y: number }> = [];
  const rec = (a: AreaNode, oy: number, line?: { text: string; y: number }) => {
    const n = a as AreaNode & { y?: number; text?: string };
    const y = oy + (n.y ?? 0);
    let cur = line;
    if (a.type === 'line') {
      cur = { text: '', y };
      out.push(cur);
    }
    if (a.type === 'glyph' && cur) cur.text += n.text ?? '';
    for (const c of childrenOf(a)) rec(c, y, cur);
  };
  rec(sheets[sheets.length - 1], 0);
  return out.filter((l) => l.text);
}

const pre = Array.from({ length: 12 }, (_, i) => `code ${i}`).join('\n');
/** 本文の 15 行の後ろに、pre の入った項目 (ページをまたぐ) と段落。項目の中身の余白・段落の余白は 10pt */
const doc = (list: string) =>
  `<!doctype html><style>@page{size:300pt 300pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:10pt 0} ul{margin:10pt 0} pre{margin:10pt 0;padding:0;font:10pt/12pt monospace}</style>` +
  `${Array.from({ length: 15 }, (_, i) => `<p style="margin:0">fill ${i}</p>`).join('')}${list}<p>After</p>`;

describe('ページで分けたリストの最後の項目の末尾の余白', () => {
  it('項目の中の最後の子の下の余白は、リストの後ろの段落の上の余白と畳む (分けない項目と同じ)', async () => {
    const gap = async (list: string, opts: object = {}) => {
      const r = await typeset(doc(list), { name: 't.html', loadFont: loadCachedFont, style: 'browser', ...opts } as never);
      expect(r.areaTree.sheets.length).toBe(2);
      const ls = lastPageLines(r.areaTree.sheets);
      const code = ls.find((l) => l.text.includes('code 11'))!;
      const after = ls.find((l) => l.text.startsWith('After'))!;
      return after.y - code.y;
    };
    // 分けた項目: pre の下の余白 (10pt) が、ul・p の余白 (10pt) と畳まれ、行の送り 12pt + 10pt
    expect(await gap(`<ul><li><pre>${pre}</pre></li></ul>`)).toBeCloseTo(22, 1);
    expect(await gap(`<ul><li><p>item</p><pre>${pre}</pre></li></ul>`)).toBeCloseTo(22, 1);
    // ul の余白が 0 でも、pre の下の余白と段落の上の余白は畳む
    expect(await gap(`<ul style="margin:0"><li><pre>${pre}</pre></li></ul>`)).toBeCloseTo(22, 1);
    // 比べ: リストでない div の中の pre
    expect(await gap(`<div><pre>${pre}</pre></div>`)).toBeCloseTo(22, 1);
  }, 300_000);

  it('項目の中身がページに入り、末尾の余白だけが入らなければ、項目を次のページへ送らない (余白はページの終わりで捨てる。CSS Fragmentation 3 §5.2)', async () => {
    // 本文の高さ 260pt に、本文 19 行 (228pt) の後ろ、残り 32pt。項目の中身 2 行 (24pt) は入り、段落の下の余白 10pt を足すと入らない
    const html =
      `<!doctype html><style>@page{size:300pt 300pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0 0 10pt} ul{margin:0}</style>` +
      `${Array.from({ length: 19 }, (_, i) => `<p style="margin:0">fill ${i}</p>`).join('')}<ul><li><p>item one<br>item two</p></li><li><p>next</p></li></ul>`;
    const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
    const first = lastPageLines([r.areaTree.sheets[0]]).map((l) => l.text);
    expect(first).toContain('item two');
    expect(r.areaTree.sheets.length).toBe(2);
    // 次のページは、次の項目だけ (記号の「•」は別の行)
    expect(lastPageLines(r.areaTree.sheets).map((l) => l.text).filter((t) => t !== '•')).toEqual(['next']);
  }, 300_000);
});

describe('入れ子のリストの、末尾の余白を除いて入る項目', () => {
  it('入れ子の項目が末尾の余白を除いてページに入れば、外側の項目を次のページへ送らずに分ける', async () => {
    // 外側の項目の中の段落と入れ子のリスト。入れ子の項目の段落は下の margin 10pt。ページの終わりで、入れ子の 3 つ目の項目が
    // 末尾の margin を除いてちょうど入る。外側の項目を分けた最初の断片の高さに、その margin を数えない
    const items = Array.from({ length: 6 }, (_, i) => `<li><p>n${i + 1}</p></li>`).join('');
    const html = (h: number) =>
      `<!doctype html><style>@page{size:300pt 300pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0 0 10pt} ul,ol{margin:0}</style>` +
      `<p style="margin:0">x</p><div style="height:${h}pt"></div><ol><li><p>head</p><ul>${items}</ul></li></ol>`;
    // 本文の高さ 260pt。x (12) + h + head (12 + 10) + 項目 2 つ (22 × 2) + 3 つ目の行 (12) = h + 90。h = 170 で 260 にちょうど入る
    const r = await typeset(html(170), { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
    const first = lastPageLines([r.areaTree.sheets[0]]).map((l) => l.text);
    expect(first).toContain('n3');
    expect(first).not.toContain('n4');
  }, 300_000);
});
