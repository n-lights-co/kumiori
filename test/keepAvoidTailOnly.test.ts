/**
 * break-before: avoid (・break-after: avoid) は、その箱の前 (後ろ) の区切りだけを避け、前の箱の中の区切りは避けない
 * (CSS Fragmentation 3 §3.2・§4.4)。複数行の段落の後ろに break-before: avoid のリストが続くとき、段落の中で分けてよく、
 * 段落の最後の行とリストの最初の行が同じページに載ればよい (Chromium・WeasyPrint と同じ)。以前は、段落の先頭とリストの先頭を
 * 同じページに置こうとして、段落ごと次のページへ送っていた。XSL-FO の keep-with-next は従来どおり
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

describe('break-before: avoid の箱の前の段落', () => {
  it('段落の中で分け、段落の最後の 2 行とリストを次のページに置く', async () => {
    // 本文の高さ 160pt。前の段落と高さ 112pt の箱の後ろ、残り 36pt (3 行)。段落は 4 行、後ろのリストは break-before: avoid。
    // 段落の 2 行を残し、最後の 2 行 (widows) とリストを次のページへ送る
    const html =
      `<!doctype html><style>@page{size:300pt 200pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0} ul{margin:0;break-before:avoid}</style>` +
      `<p>before</p><div style="height:112pt"></div><p>p1<br>p2<br>p3<br>p4</p><ul><li>item</li></ul>`;
    for (const style of ['browser', 'weasyprint']) {
      const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style } as never);
      const first = texts(r.areaTree.sheets[0]);
      expect(first).toContain('p2');
      expect(first).not.toContain('p3');
      const second = texts(r.areaTree.sheets[1]);
      expect(second).toContain('p4');
      expect(second).toContain('item');
    }
  }, 300_000);

  it('段落は全部ページに入っても次の箱の最初の行が入らなければ、段落の最後の 2 行 (widows) を次の箱と一緒に次のページへ送る', async () => {
    // 残り 60pt (5 行)。段落 4 行 (48pt) は入るが、後ろのリストの最初の行 (高さ 30pt の inline-block) は残り 12pt に入らない
    const html =
      `<!doctype html><style>@page{size:300pt 200pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0} ul{margin:0;break-before:avoid}</style>` +
      `<p>before</p><div style="height:88pt"></div><p>p1<br>p2<br>p3<br>p4</p><ul><li><span style="display:inline-block;height:30pt">item</span></li></ul>`;
    for (const style of ['browser', 'weasyprint']) {
      const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style } as never);
      const first = texts(r.areaTree.sheets[0]);
      expect(first).toContain('p2');
      expect(first).not.toContain('p3');
      const second = texts(r.areaTree.sheets[1]);
      expect(second).toContain('p3');
      expect(second).toContain('item');
    }
  }, 300_000);

  it('3 つ以上つながった並びは、途中のつながりも守る (見出しだけをページの終わりに残さない)', async () => {
    // 見出し (break-after: avoid)・段落 (break-after: avoid)・段落。見出しだけが入る位置
    for (const h of [225, 236]) {
      const html =
        `<!doctype html><style>@page{size:300pt 300pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p,h2{margin:0} h2{break-after:avoid;font-size:10pt} p.props{break-after:avoid}</style>` +
        `<p>x</p><div style="height:${h}pt"></div><h2>Head</h2><p class="props">props</p><p>vals</p>`;
      const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
      expect(texts(r.areaTree.sheets[0])).not.toContain('Head');
      expect(texts(r.areaTree.sheets[1])).toContain('Head');
    }
  }, 300_000);

  it('並びの途中の分けない箱 (break-inside: avoid) がページに入らなければ、前の段落も一緒に送る', async () => {
    // 段落 → 枠 (break-before・break-after・break-inside: avoid。高さ 60pt) → コード。枠は残り (約 40pt) に入らない
    const html =
      `<!doctype html><style>@page{size:300pt 300pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0} .r{break-before:avoid;break-after:avoid;break-inside:avoid} .r p{line-height:20pt}</style>` +
      `<p>x</p><div style="height:208pt"></div><p>Intro:</p><div class="r"><p>b1</p><p>b2</p><p>b3</p></div><pre>code</pre>`;
    const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style: 'browser' } as never);
    expect(texts(r.areaTree.sheets[0])).not.toContain('Intro');
    expect(texts(r.areaTree.sheets[1])).toContain('Intro');
  }, 300_000);
});

describe('break-before: avoid の箱の前の、1 つずつの子の入れ子の中の段落', () => {
  it('div の中の div の中の pre でも、pre の中で分け、最後の 2 行とリストを次のページに置く (Chromium と同じ)', async () => {
    // 本文の高さ 260pt (行 14pt)。4 つの段落と 14 行の pre で 18 行 (252pt)。後ろのリストは break-before: avoid で入らない。
    // 前は、入れ子の中の pre を段落とみなさず、pre を丸ごと次のページへ送った
    const pre = Array.from({ length: 14 }, (_, i) => `code ${i + 1}`).join('\n');
    const html =
      `<!doctype html><style>@page{size:300pt 300pt;margin:20pt} body{margin:0;font:10pt/14pt serif} p{margin:0} pre{margin:0;font:10pt/14pt monospace} ul{margin:0;break-before:avoid}</style>` +
      `${Array.from({ length: 4 }, (_, i) => `<p>para ${i}</p>`).join('')}<div><div><pre>${pre}</pre></div></div><ul><li>item</li></ul>`;
    for (const style of ['browser', 'weasyprint']) {
      const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style } as never);
      const first = texts(r.areaTree.sheets[0]);
      expect(first).toContain('code 12');
      expect(first).not.toContain('code 13');
      expect(texts(r.areaTree.sheets[1])).toContain('item');
    }
  }, 300_000);
});
