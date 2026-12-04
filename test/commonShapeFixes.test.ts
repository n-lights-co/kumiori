/**
 * HTML・CSS のよくある形の誤りの回帰テスト:
 *  - display: contents の要素の中の回り込み・絶対配置の子は、流れの外の箱なので、行を分けない (CSS Display 3 §2.5・CSS 2.1 §9.5・§9.6)
 *  - white-space: pre・break-spaces の行末の空白は字として残る。break-spaces は、行頭の空白も残す (CSS Text 3 §3・§4.1.3)
 *  - pre の中の white-space: normal の行内の要素は、その要素の境目をまたいで空白を詰める (§4.1.1)
 *  - style 属性の読めない値の宣言は捨て、規則の印刷の色を残す (CSS 2.1 §4.2)
 *  - string-set の content(before) の「\A」は、white-space: normal とみなして作る (CSS GCPM 3 §1.1.1.1)
 *  - --style ah の脚注の本体は、頭の空白を残す (アンテナハウスの組み方。ほかのスタイルでは消える)
 *  - 既定のスタイルの、行内の等幅の要素の line-height: 1 は、display でブロックにした code には当てない
 *  - @supports が、値の文法に合わない値に偽を返す
 *  - 表のセル・行・caption の回り込み・脚注・絶対配置は、表の部分でなくなり、無名のセルに包まれる (CSS 2.1 §9.7・§17.2.1)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { typeset, childrenOf, DEFAULT_FONTS, type FontSpec } from '../src/index';
import type { Area } from '../src/types';
import { importHtml } from '../src/htmlImport';
import { cascadeStyles, HTML_UA_CSS } from '../src/cssCascade';
import { matchSupports } from '../src/htmlPaged';
import { defaultFontBuffer, ensureFonts } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const loadFont = async (spec: FontSpec) => defaultFontBuffer(path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
type L = { text: string; x: number; y: number; h: number };

/** 1 ページ目の行 (字の並び・位置・高さ) */
async function lines(body: string, css = '', opts: Record<string, unknown> = {}): Promise<L[]> {
  const r = await typeset(`<html lang="ja"><head><style>${css}</style></head><body>${body}</body></html>`, { loadFont, fetchImages: false, fetchStyles: false, ...opts } as never);
  const out: L[] = [];
  const text = (a: Area): string => (a.type === 'glyph' ? ((a as { text?: string }).text ?? '') : childrenOf(a).map((c) => text(c as Area)).join(''));
  const rec = (a: Area, ox: number, oy: number) => {
    const b = a as unknown as { border?: { left?: { width?: number }; top?: { width?: number } }; padding?: { left?: number; top?: number }; height?: number };
    const x = ox + (a.x ?? 0);
    const y = oy + (a.y ?? 0);
    if (a.type === 'line') out.push({ text: text(a), x, y, h: b.height ?? 0 });
    else for (const c of childrenOf(a)) rec(c as Area, x + (b.border?.left?.width ?? 0) + (b.padding?.left ?? 0), y + (b.border?.top?.width ?? 0) + (b.padding?.top ?? 0));
  };
  rec(r.areaTree.sheets[0].page as unknown as Area, 0, 0);
  return out;
}
const texts = (ls: L[]) => ls.map((l) => l.text);

describe('display: contents と流れの外の子', () => {
  it('回り込みの子を持つ display: contents の要素は、行を分けない (直す前は「a」「bc」「d」の 3 行)', async () => {
    const ls = await lines('<p>a <span style="display:contents">b<span style="float:left;width:20pt">F</span>c</span> d</p>');
    expect(texts(ls)).toContain('a bc d');
    // 回り込みの箱は、行の左に置かれる
    const f = ls.find((l) => l.text === 'F')!;
    const main = ls.find((l) => l.text === 'a bc d')!;
    expect(f.y).toBeCloseTo(main.y, 1);
    expect(main.x).toBeGreaterThan(f.x + 19);
  });
  it('行内の要素の中の display: contents の絶対配置の子も同じ', async () => {
    expect(texts(await lines('<p>a <span><span style="display:contents">b<span style="position:absolute">P</span>c</span></span> d</p>'))).toContain('a bc d');
  });
});

describe('white-space の空白', () => {
  it('pre・break-spaces の行末の空白を残す。pre-wrap はぶら下げる', async () => {
    expect(texts(await lines('<div style="white-space:pre"> text </div>'))).toContain(' text ');
    expect(texts(await lines('<div style="white-space:break-spaces">  text  </div>'))).toContain('  text  ');
    expect(texts(await lines('<div style="white-space:pre-wrap"> text </div>'))).toContain(' text');
  });
  it('inline-block の break-spaces の頭の空白を残す (直す前は「atextb」)', async () => {
    expect(texts(await lines('<p>a<span style="display:inline-block;white-space:break-spaces">  text  </span>b</p>'))).toContain('a  text  b');
  });
  it('右揃えの pre の行は、行末の空白の分だけ左に寄る', async () => {
    const [kept] = await lines('<div style="white-space:pre;text-align:right;width:100pt">ab   </div>');
    const [none] = await lines('<div style="text-align:right;width:100pt">ab   </div>');
    expect(kept.text).toBe('ab   ');
    expect(none.text).toBe('ab');
  });
  it('break-spaces の空白は、行に残り、その後ろで折り返す', async () => {
    expect(texts(await lines('<div style="white-space:break-spaces;width:40pt">aaa bbb ccc      ddd</div>')).slice(0, 3)).toEqual(['aaa bbb ', 'ccc      ', 'ddd']);
  });
  it('pre の中の white-space: normal の要素は、境目をまたいで空白を詰める (直す前は「a b  c」)', async () => {
    expect(texts(await lines('<pre>x <span style="white-space:normal">a <b>b </b> c</span> y</pre>'))).toContain('x a b c y');
  });
});

describe('style 属性の読めない値', () => {
  it('style 属性の color: bogus は捨て、規則の印刷の色 (device-cmyk) が残る', () => {
    const css = '.x{color:device-cmyk(0 1 0 0)}';
    const colorOf = (b: string) => {
      const doc = new DOMParser().parseFromString(`<html><head><style>${css}</style></head><body>${b}</body></html>`, 'text/html') as unknown as Document;
      const r = importHtml(doc, cascadeStyles(doc, css, { uaCss: HTML_UA_CSS, viewport: { width: 600, height: 800 } }), { css });
      const out: string[] = [];
      JSON.stringify(r.document.sequences[0].flow, (_k, v) => (v && v.type === 'block' && v.children?.length === 1 && /^[A-Z]$/.test(v.children[0]) && out.push(`${v.children[0]}:${v.color ?? ''}`), v));
      return out;
    };
    expect(colorOf('<p class=x style="color: bogus">A</p>')).toEqual(['A:cmyk(0,1,0,0)']);
    // 読める値の宣言は、これまでどおり規則の色に勝つ
    expect(colorOf('<p class=x style="color: #00f">B</p>')).toEqual(['B:#0000ff']);
  });
});

describe('string-set と脚注', () => {
  it('content(before) の「\\A」は、柱でも改行にしない (前後が和文なら消す)', async () => {
    const css = '.q::before{content:"第\\A章"} .q{string-set:t content(before)} @page{@top-center{content:string(t)}}';
    const ls = await lines('<h1 class=q>見出し</h1><p>x</p>', css);
    expect(texts(ls)).toContain('第章');
    expect(texts(ls)).not.toContain('第');
  });
  it('欧文の「\\A」は空白になる', async () => {
    const css = '.q::before{content:"Ch\\A 1 "} .q{string-set:t content(before) content()} @page{@top-center{content:string(t)}}';
    expect(texts(await lines('<h1 class=q>見出し</h1>', css))).toContain('Ch 1 見出し');
  });
  it('--style ah の脚注の本体は頭の空白を残し、ほかのスタイルでは消す', async () => {
    const body = '<p>本文<span style="float:footnote"> AH 注</span></p>';
    expect(texts(await lines(body))).toContain('1AH 注');
    expect(texts(await lines(body, '', { style: 'ah' }))).toContain('1 AH 注');
  });
});

describe('ブロックにした code の行の高さ', () => {
  it('display: block の code は、本文の line-height を受け継ぐ (直す前は既定のスタイルの line-height: 1)', async () => {
    const ls = await lines('<code style="display:block">a<br>b</code>');
    expect(ls[1].y - ls[0].y).toBeCloseTo(17.5, 1);
    // 作成者の line-height は勝つ
    const own = await lines('<code style="display:block;line-height:1">a<br>b</code>');
    expect(own[1].y - own[0].y).toBeCloseTo(10, 1);
  });
});

describe('@supports の値の検査', () => {
  const sup = (d: string) => matchSupports(d);
  it.each([
    'background-image: url(a.png), linear-gradient(red, blue)',
    'background-repeat: no-repeat, repeat-x',
    'background-position-x: right 10px, center',
    'object-position: right 10px bottom 20px',
    'transform-origin: left top 10px',
    'translate: 10px 20%',
    'scale: 1.5 2',
    'rotate: x 90deg',
    'box-shadow: 0 0 4px rgba(0,0,0,.5), inset 1px 2px red',
    'filter: blur(2px) drop-shadow(1px 1px 2px #000)',
    'font-feature-settings: "liga" 0, "smcp"',
    'font-palette: --x',
    '-webkit-text-fill-color: transparent',
    'list-style-image: url(x.png)',
    'content: "a" counter(x) open-quote',
    'string-set: t content(before) " — " content()',
    'bookmark-label: "章 " counter(ch) ". " content()',
    'image-resolution: from-image snap',
    'line-height-shift-adjustment: disregard-shifts',
  ])('真: %s', (d) => expect(sup(d)).toBe(true));
  it.each([
    'background-image: zzz',
    'background-repeat: repeat repeat repeat',
    'background-position-x: top',
    'object-position: left right',
    'transform-origin: 10% 20% 30%',
    'translate: 1px 2px 3px 4px',
    'scale: a',
    'rotate: 45',
    'box-shadow: 1px',
    'box-shadow: 1px 1px -2px',
    'filter: foo(1)',
    'font-feature-settings: "lig" 1',
    'font-palette: zzz',
    '-webkit-text-fill-color: zzz',
    'list-style-image: zzz',
    'content: "a" zzz',
    'string-set: t zzz',
    'bookmark-label: zzz',
    'image-resolution: zzz',
    'line-height-shift-adjustment: zz',
  ])('偽: %s', (d) => expect(sup(d)).toBe(false));
});

describe('表のセル・行・caption の流れの外の箱', () => {
  it('回り込みのセルは、無名のセルの中の回り込みになる (直す前はセルのまま)', async () => {
    const ls = await lines('<table><tr><td>A</td><td style="float:left;width:30pt">F</td><td>B</td></tr></table>');
    const [a, f, b] = ['A', 'F', 'B'].map((t) => ls.find((l) => l.text === t)!);
    expect(f.x).toBeGreaterThan(a.x);
    expect(b.x).toBeGreaterThan(f.x);
  });
  it('脚注のセルは、脚注の領域へ移る', async () => {
    const ls = await lines('<p>x</p><table><tr><td>A</td><td style="float:footnote">注</td><td>B</td></tr></table>');
    expect(texts(ls)).toContain('1注');
  });
  it('絶対配置のセルは、包含ブロック (位置を決めた表) を基準に置く', async () => {
    const ls = await lines('<table style="position:relative"><tr><td>A</td><td style="position:absolute;left:100pt;top:50pt">P</td><td>B</td></tr></table>');
    const a = ls.find((l) => l.text === 'A')!;
    const p = ls.find((l) => l.text === 'P')!;
    expect(p.x - a.x).toBeGreaterThan(95);
    expect(p.y - a.y).toBeGreaterThan(45);
  });
});
