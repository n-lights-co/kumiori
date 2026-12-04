/**
 * 字だけの回り込みの ::after (目次のページ番号の a::after { float: right }) と、つながり (break-*: avoid) の組み合わせ
 * (CSS 2.1 §9.5.1・CSS Fragmentation 3 §4.4)。Python の文書を WeasyPrint 70.0 と組み比べて見つけたもの:
 *  - 行の残りに入らない回り込みは、行の中身を折り返さずに行の下へ送る (Chromium・WeasyPrint と同じ。前は空白のリーダーで行の端へ押し、
 *    直前の語も次の行へ送っていた)
 *  - 回り込みのある段落の後ろの break-before: avoid の箱: 段落の最後の行を、その箱と一緒に次のページへ送る (回り込みの無い段落と同じ)
 *  - break-after: avoid の見出しの次の箱の頭に、つながった並び (見出しと段落) があれば、その並びの前の区切りも避ける
 *  - 次の箱の頭は、行のほか、高さのある空の箱 (::before の帯) でもよい
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { childrenOf, DEFAULT_FONTS, typeset, type AreaNode } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** ページの、字ごとの [字, ページの上の x, y] (字の並びの順) */
function glyphs(sheet: AreaNode): Array<{ t: string; x: number; y: number }> {
  const out: Array<{ t: string; x: number; y: number }> = [];
  const rec = (a: AreaNode, x: number, y: number) => {
    const n = a as AreaNode & { text?: string; x?: number; y?: number; border?: { left?: { width: number }; top?: { width: number } }; padding?: { left: number; top: number } };
    const ax = x + (n.x ?? 0);
    const ay = y + (n.y ?? 0);
    if (a.type === 'glyph') out.push({ t: n.text ?? '', x: ax, y: ay });
    const ix = ax + (n.border?.left?.width ?? 0) + (n.padding?.left ?? 0);
    const iy = ay + (n.border?.top?.width ?? 0) + (n.padding?.top ?? 0);
    for (const c of childrenOf(a)) rec(c, ix, iy);
  };
  rec(sheet, 0, 0);
  return out;
}
const textOf = (sheet: AreaNode) => glyphs(sheet).map((g) => g.t).join('');
const set = (html: string, style: string) => typeset(html, { name: 't.html', loadFont: loadCachedFont, style } as never);

describe('字だけの回り込みの ::after', () => {
  it('行の残りに入らなければ、行の中身を折り返さずに、回り込みを行の下へ送る', async () => {
    const page = (w: number, num: string) =>
      `<!doctype html><style>@page{size:400pt 300pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0;width:${w}pt} a::after{content:"${num}";float:right}</style>` +
      `<p><a href="#x">Why do lambdas defined in a loop all return the same?</a></p><p id="x">x</p>`;
    // 回り込みの中身が空のときの、字の右端を測って、字だけなら入り、回り込みの「1248」とは入らない幅にする
    const probe = await set(page(360, ''), 'browser');
    const g0 = glyphs(probe.areaTree.sheets[0]).filter((g) => g.t !== 'x');
    const right = Math.max(...g0.map((g) => g.x)) + 6;
    for (const style of ['browser', 'weasyprint']) {
      const r = await set(page(Math.ceil(right - 20 + 2), '1248'), style);
      const g = glyphs(r.areaTree.sheets[0]);
      const why = g.find((c) => c.t === 'W')!;
      const q = g.find((c) => c.t === '?')!;
      const one = g.find((c) => c.t === '1')!;
      // 文は 1 行のまま (前は「same?」が次の行へ行った)。回り込みは次の行の高さ
      expect(q.y).toBeCloseTo(why.y, 3);
      expect(one.y).toBeGreaterThan(why.y + 6);
    }
  }, 300_000);
});

describe('回り込みのある段落と、つながり', () => {
  it('後ろの箱が break-before: avoid なら、回り込みのある段落の最後の行も、その箱と一緒に次のページへ送る', async () => {
    // 本文の高さ 100pt。高さ 85pt の箱の後ろに 1 行の段落 (入る) と、break-before: avoid のリスト (入らない)
    const html =
      `<!doctype html><style>@page{size:300pt 140pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0} ul{margin:0;padding:0;list-style:none;break-before:avoid}` +
      ` a::after{content:"9";float:right}</style><div style="height:85pt"></div><p><a href="#y">Item</a></p><ul><li id="y">Sub</li></ul>`;
    for (const style of ['browser', 'weasyprint']) {
      const r = await set(html, style);
      expect(textOf(r.areaTree.sheets[0])).not.toContain('Item');
      expect(textOf(r.areaTree.sheets[1])).toContain('Item');
      expect(textOf(r.areaTree.sheets[1])).toContain('Sub');
    }
  }, 300_000);
});

describe('break-after: avoid の見出しと、次の箱の頭', () => {
  it('次の箱の頭のつながった並び (見出しと段落) の前で区切られるなら、見出しも一緒に次のページへ送る', async () => {
    // 本文の高さ 100pt。高さ 64pt の箱の後ろに h4 (12pt) と、section の中の h5 (12pt)・段落 (2 行)。h4・h5 は break-after: avoid、段落は orphans: 2。
    // h4・h5 は入るが、段落の 2 行は入らない。前は h4 だけを残し、section の頭 (h5 の前) で区切った
    const html =
      `<!doctype html><style>@page{size:300pt 140pt;margin:20pt} body{margin:0;font:10pt/12pt serif} h4,h5{margin:0;font-size:10pt;break-after:avoid} p{margin:0;orphans:2}</style>` +
      `<div style="height:76pt"></div><h4>Modules</h4><section><h5>How do I</h5><p>line one<br>line two<br>line three</p></section>`;
    for (const style of ['weasyprint', 'browser']) {
      const r = await set(html, style);
      expect(textOf(r.areaTree.sheets[0])).not.toContain('Modules');
      expect(textOf(r.areaTree.sheets[1])).toContain('Modules');
    }
  }, 300_000);

  it('次の箱の頭が高さのある空の箱 (::before の帯) なら、その箱が入れば見出しを送らない', async () => {
    // 本文の高さ 100pt。高さ 70pt の箱の後ろに h3 (12pt・break-after: avoid) と、nav の中の項目 (::before の 3pt の帯・段落・break-before: avoid の
    // リスト)。帯と段落は入るが、リストは入らない。帯の後ろは兄弟の箱の間の区切りで、避けない
    const html =
      `<!doctype html><style>@page{size:300pt 140pt;margin:20pt} body{margin:0;font:10pt/12pt serif} h3{margin:0;font-size:10pt;break-after:avoid} p{margin:0}` +
      ` ul{margin:0;padding:0;list-style:none} li ul{break-before:avoid} nav li::before{content:"";display:block;height:3pt;background:red} a::after{content:"9";float:right}</style>` +
      `<div style="height:70pt"></div><h3>Library FAQ</h3><nav><ul><li><p><a href="#z">General</a></p><ul><li id="z">How do I</li></ul></li></ul></nav>`;
    for (const style of ['weasyprint', 'browser']) {
      const r = await set(html, style);
      // 見出しは帯と一緒にこのページに残る (前は、段落の行が入らないので見出しも次のページへ送った)。
      // 段落と後ろのリストの間は、WeasyPrint 70.0 と同じく、段落をこのページに置いてリストの前で分ける
      expect(textOf(r.areaTree.sheets[0])).toContain('Library');
      expect(textOf(r.areaTree.sheets[0])).toContain('General');
      expect(textOf(r.areaTree.sheets[1])).toContain('How do I');
    }
  }, 300_000);
});

describe('中身の無い目印 (<span id></span>) の id のページ', () => {
  it('後ろの見出しが次のページへ送られたら、目印の id も、それを含む section の id も、見出しのページを指す', async () => {
    // 本文の高さ 160pt。目次の行 (12pt) と高さ 124pt の箱の後ろに、section の頭の空の span・見出し (break-after: avoid)・3 行の段落。
    // 段落は 2 行より少なく分けられないので、見出しと一緒に次のページへ行く。前は、目印の id を 1 ページと数えていた
    const html =
      `<!doctype html><style>@page{size:300pt 200pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0} h5{margin:0;font-size:10pt;line-height:12pt;break-after:avoid}` +
      ` .toc a::after{content:" p." target-counter(attr(href url), page)}</style>` +
      `<p class="toc"><a href="#sec">S</a> <a href="#h">H</a> <a href="#faq">F</a></p><div style="height:124pt"></div>` +
      `<section id="sec"><span id="faq"></span><h5 id="h">Heading</h5><p>line one<br>line two<br>line three</p></section>`;
    for (const style of ['weasyprint', 'browser']) {
      const r = await set(html, style);
      expect(textOf(r.areaTree.sheets[1])).toContain('Heading');
      expect(textOf(r.areaTree.sheets[0])).toContain('S p.2 H p.2 F p.2');
    }
  }, 300_000);
});

