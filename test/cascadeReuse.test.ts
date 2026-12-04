import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { parseHTML } from 'linkedom';
import { CASCADE_PROPERTY_NAMES, cascadeStyles, HTML_UA_CSS, type CascadeReuseStats, type CascadeSnapshot, type CascadeStyleSource } from '../src/cssCascade';
import { addSelectorDeps, diffDomShapes, domShape, PSEUDO_CLASS_DEPS, textChanged, type SelectorDeps } from '../src/cascadeReuse';
import { parseSelectorList } from '../src/cssSelector';

// 再組版のカスケードの再利用 (design/incremental-cascade.md): 前の文書の計算値を使ったカスケードの結果が、初めから計算したものと
// 全部の要素・擬似要素・性質で同じことを確かめる

const PSEUDOS = ['::before', '::after', '::marker', '::first-letter', '::first-line'] as const;
/** 性質の表にない、計算値の表に入る名前 (一括指定の値など) */
const EXTRA_PROPS = ['text-decoration', 'font-variant', 'background-position', 'content', '-kumiori-height-percent', '-kumiori-line-height-number', 'display', 'float'];

const parse = (html: string) => parseHTML(html).document as unknown as Document;

/** 要素の文書順の並び */
function elements(doc: Document): Element[] {
  const out: Element[] = [];
  const stack: Element[] = [doc.documentElement];
  while (stack.length) {
    const e = stack.pop()!;
    out.push(e);
    for (let k = e.children.length - 1; k >= 0; k--) stack.push(e.children[k]);
  }
  return out;
}

/** 読み込みと同じく、全部の要素と擬似要素の計算値を読む (読んだものが snapshot に入る) */
function readAll(src: CascadeStyleSource, doc: Document): string[] {
  const out: string[] = [];
  for (const el of elements(doc)) {
    const v = src.style(el);
    const row = [el.localName, ...[...CASCADE_PROPERTY_NAMES, ...EXTRA_PROPS].map((p) => `${p}=${v.getPropertyValue(p)}`)];
    for (const ps of PSEUDOS) {
      row.push(`${ps}?${src.hasPseudo?.(el, ps)}`);
      if (src.hasPseudo?.(el, ps)) {
        const pv = src.style(el, ps);
        row.push(...[...CASCADE_PROPERTY_NAMES, ...EXTRA_PROPS].map((p) => `${ps}${p}=${pv.getPropertyValue(p)}`));
      }
    }
    for (const prop of ['width', 'height', 'top', 'left'] as const) row.push(`auto:${prop}=${src.isAuto?.(el, prop)}`);
    for (const prop of ['width', 'height', 'min-width', 'max-width'] as const) row.push(`pct:${prop}=${src.isPercent?.(el, prop)}`);
    for (const prop of ['width', 'margin-left', 'padding-left', 'text-indent']) row.push(`of:${prop}=${JSON.stringify(src.percentOf?.(el, prop))}`);
    for (const prop of ['width', 'height', 'min-height']) row.push(`origin:${prop}=${src.sizeOrigin?.(el, prop)}`);
    row.push(`cw=${src.contentWidth?.(el)}`);
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') row.push(`svg=${JSON.stringify(src.svgStyle?.(el, el.localName === 'svg'))}`);
    out.push(row.join('|'));
  }
  return out;
}

const KEY = 'test';

/** 前の文書を組んだ後の snapshot */
function snapshotOf(html: string, css: string, uaCss = HTML_UA_CSS): CascadeSnapshot {
  const doc = parse(html);
  const src = cascadeStyles(doc, css, { uaCss, reuse: { key: KEY } });
  readAll(src, doc);
  return src.snapshot()!;
}

/** 前の文書の snapshot を使ったカスケードと、初めから計算したカスケードの結果 */
function both(prev: CascadeSnapshot, html: string, css: string, uaCss = HTML_UA_CSS): { reused: string[]; full: string[]; stats: CascadeReuseStats; next: CascadeSnapshot } {
  const stats: CascadeReuseStats = { reused: 0, computed: 0, dirty: 0 };
  const d1 = parse(html);
  const s1 = cascadeStyles(d1, css, { uaCss, reuse: { key: KEY, prev, stats, verify: true } });
  const reused = readAll(s1, d1);
  const d2 = parse(html);
  const full = readAll(cascadeStyles(d2, css, { uaCss }), d2);
  return { reused, full, stats, next: s1.snapshot()! };
}

/** 兄弟の依存の無い既定のスタイルと CSS (既定のスタイルの summary:first-of-type が、兄弟の依存を、いつも有りにするので、それの無い組でも確かめる) */
const UA_NO_SIBLING = 'p, div, section, ul, table, h2 { display: block } li { display: list-item } td { display: table-cell } tr { display: table-row } table { display: table } head, title { display: none } p { margin: 1em 0 }';

const CSS = `
:root { --gap: 4px; font-size: 15px }
body { width: 600px; margin: 0 }
.box { padding: var(--gap); border: 1px solid red }
.box > p { color: blue }
.box p.em { font-weight: bold }
p + p { margin-top: 2em }
h2 ~ p { text-indent: 1em }
li:first-child { color: green }
li:nth-child(2n+1 of .odd) { color: purple }
li:last-of-type::after { content: "!" }
p:empty { display: none }
div:not(.box) span { font-style: italic }
[data-w] { width: attr(data-w px) }
[data-n]::before { content: attr(data-n) ". " }
p:lang(ja) { line-break: strict }
:dir(rtl) { text-align: right }
section .inner { --gap: 9px; width: 50% }
.wide { width: 80%; max-width: 300px }
td.p { padding: 2px }
.anc em { color: red }
[data-k="1"] b { font-weight: 900 }
.big { font-size: 2em }
.big .rem { font-size: 1rem; margin-left: 10% }
svg rect.r { fill: green }
`;

const BASE = `<!doctype html><html lang="ja"><head><title>t</title></head><body>
<h2 id="h">見出し</h2>
<div class="box"><p class="em">一</p><p>二</p><p></p></div>
<section><div class="inner"><p>三<span>四</span></p></div></section>
<section id="s2"><p>九<em>十</em><b>十一</b></p></section>
<ul><li class="odd">a</li><li>b</li><li class="odd">c</li></ul>
<div><span>五</span><bdi>abc</bdi><p dir="auto">שלום</p></div>
<table cellpadding="3"><tr><td>x</td><td data-w="40">y</td></tr></table>
<div class="big"><p class="rem" data-n="7">六</p></div>
<p class="wide">七</p>
<svg width="10" height="10"><rect class="r" width="5" height="5"/></svg>
</body></html>`;

describe('カスケードの再利用', () => {
  it('擬似クラスの分け方の一覧が、照合の関数の case の名前と揃っている', () => {
    const src = fs.readFileSync(new URL('../src/cssSelector.ts', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('function matchPseudo('), src.indexOf('function langMatches('));
    const names = [...body.matchAll(/case '([^']+)':/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(20);
    for (const n of names) expect(PSEUDO_CLASS_DEPS[n], n).toBeDefined();
  });

  it('セレクターの依存を集める', () => {
    const deps = (t: string) => {
      const d: SelectorDeps = { sibling: false, empty: false, dir: false, has: false };
      for (const s of parseSelectorList(t)) addSelectorDeps(s, d);
      return d;
    };
    expect(deps('.a > p span[x]:lang(ja)')).toEqual({ sibling: false, empty: false, dir: false, has: false });
    expect(deps('h2 + p').sibling).toBe(true);
    expect(deps('p ~ p').sibling).toBe(true);
    expect(deps(':is(.a li:nth-child(2))').sibling).toBe(true);
    expect(deps('li:not(:first-child)').sibling).toBe(true);
    expect(deps('p:empty').empty).toBe(true);
    expect(deps(':dir(rtl)').dir).toBe(true);
    expect(deps('section:has(> h2)').has).toBe(true);
    expect(deps('li:nth-child(odd of .x)').sibling).toBe(true);
  });

  it('文字だけを直すと、汚れた要素は無い (:empty・dir="auto" に効く直しを除く)', () => {
    const prev = snapshotOf(BASE, CSS);
    const r = both(prev, BASE.replace('三', '三三三'), CSS);
    expect(r.reused).toEqual(r.full);
    expect(r.stats.full).toBeUndefined();
    expect(r.stats.dirty).toBe(0);
    expect(r.stats.computed).toBe(0);
  });

  const EDITS: Array<[string, (t: string) => string]> = [
    ['文字', (t) => t.replace('七', '七十七')],
    ['空の段落に文字 (:empty)', (t) => t.replace('<p></p>', '<p>八</p>')],
    ['dir="auto" の中の文字 (:dir())', (t) => t.replace('שלום', 'hello')],
    ['bdi の中の文字', (t) => t.replace('abc', 'אבג')],
    ['class を足す', (t) => t.replace('<p>二</p>', '<p class="em">二</p>')],
    ['class を消す (子孫の結合子)', (t) => t.replace('<div class="box">', '<div>')],
    ['style 属性', (t) => t.replace('<p class="wide">', '<p class="wide" style="color: red; --gap: 1px">')],
    ['attr() の値', (t) => t.replace('data-w="40"', 'data-w="55"')],
    ['attr() の生成内容', (t) => t.replace('data-n="7"', 'data-n="8"')],
    ['lang (:lang())', (t) => t.replace('<section>', '<section lang="en">')],
    ['dir 属性', (t) => t.replace('<section>', '<section dir="rtl">')],
    ['表の属性 (セルの padding)', (t) => t.replace('cellpadding="3"', 'cellpadding="5"')],
    ['子孫の結合子の左だけに効く class', (t) => t.replace('<section id="s2">', '<section id="s2" class="anc">')],
    ['子孫の結合子の左だけに効く属性', (t) => t.replace('<section id="s2">', '<section id="s2" data-k="1">')],
    ['表の border 属性 (セルの罫線)', (t) => t.replace('cellpadding="3"', 'cellpadding="3" border="1"')],
    ['段落を足す (兄弟の結合子)', (t) => t.replace('<p class="em">一</p>', '<p class="em">一</p><p>新</p>')],
    ['段落を消す', (t) => t.replace('<p>二</p>', '')],
    ['リストの項目を足す (:nth-child(of S)・:first-child・:last-of-type)', (t) => t.replace('<ul>', '<ul><li class="odd">z</li>')],
    ['リストの項目の class を変える (of S)', (t) => t.replace('<li>b</li>', '<li class="odd">b</li>')],
    ['見出しを段落に (h2 ~ p)', (t) => t.replace('<h2 id="h">見出し</h2>', '<p>見出し</p>')],
    ['要素で包む', (t) => t.replace('<p class="wide">七</p>', '<div class="box"><p class="wide">七</p></div>')],
    ['font-size の変わる class (rem・em・パーセント値の子)', (t) => t.replace('<div class="big">', '<div class="big wide">')],
    ['SVG の class', (t) => t.replace('class="r"', 'class="q"')],
    ['根元の属性 (全部)', (t) => t.replace('<html lang="ja">', '<html lang="en">')],
    ['body の属性 (全部)', (t) => t.replace('<body>', '<body class="x">')],
  ];
  for (const [name, edit] of EDITS)
    it(`直し: ${name}`, () => {
      const prev = snapshotOf(BASE, CSS);
      const r = both(prev, edit(BASE), CSS);
      expect(r.reused).toEqual(r.full);
      // 続けて直す (直した文書の snapshot から、元に戻す)
      const back = both(r.next, BASE, CSS);
      expect(back.reused).toEqual(back.full);
    });

  const noSibCss = CSS.split('\n').filter((l) => !/[+~]|:first-child|:nth-|:last-of-type/.test(l)).join('\n');
  for (const [name, edit] of EDITS)
    it(`直し (兄弟の依存の無い CSS): ${name}`, () => {
      const prev = snapshotOf(BASE, noSibCss, UA_NO_SIBLING);
      const r = both(prev, edit(BASE), noSibCss, UA_NO_SIBLING);
      expect(r.reused).toEqual(r.full);
      const back = both(r.next, BASE, noSibCss, UA_NO_SIBLING);
      expect(back.reused).toEqual(back.full);
    });

  // :empty・:dir() を兄弟の結合子の左に書いた規則: 中の文字だけの直しで、後ろの兄弟 (とその子孫) の計算値が変わる
  const SIB_CSS = 'div:empty + p { color: red; font-size: 30px } div:empty ~ p.t { font-weight: bold } div:empty + section span { font-style: italic } div:not(:empty) + p { margin-left: 3px } :dir(rtl) + p { text-align: right } div:dir(rtl) ~ p.t { letter-spacing: 2px }';
  const SIB = (a: string, b: string) => `<!doctype html><html lang="ja"><head><title>t</title></head><body><div>${a}</div><p class="t">target</p><div>${a}</div><section><span>s</span></section><div dir="auto">${b}</div><p class="t">x</p><p>y</p></body></html>`;
  for (const [name, from, to] of [
    ['空 → 空でない (:empty + p)', SIB('', 'hello'), SIB('text', 'hello')],
    ['空でない → 空', SIB('text', 'hello'), SIB('', 'hello')],
    ['注釈だけ → 空白 → 文字', SIB('<!-- c -->', 'hello'), SIB(' ', 'hello')],
    ['書字の向きが変わる (:dir(rtl) + p)', SIB('x', 'hello'), SIB('x', 'שלום')],
  ] as const)
    it(`直し: 兄弟の結合子の左の :empty・:dir() (${name})`, () => {
      const prev = snapshotOf(from, SIB_CSS);
      const r = both(prev, to, SIB_CSS);
      expect(r.reused).toEqual(r.full);
      const third = both(r.next, SIB('x', 'hello'), SIB_CSS);
      expect(third.reused).toEqual(third.full);
    });

  it('CSS が違えば、全部を計算し直す', () => {
    const prev = snapshotOf(BASE, CSS);
    const r = both(prev, BASE, `${CSS} p { color: red }`);
    expect(r.reused).toEqual(r.full);
    expect(r.stats.full).toBe('style sheets or options');
  });

  it(':has() のある CSS では、全部を計算し直す', () => {
    const css = `${CSS} div:has(> p.em) { color: red }`;
    const prev = snapshotOf(BASE, css);
    const r = both(prev, BASE.replace('<p class="em">一</p>', '<p>一</p>'), css);
    expect(r.reused).toEqual(r.full);
    expect(r.stats.full).toBe(':has()');
  });

  it('互換モードでは、全部を計算し直す', () => {
    const html = BASE.replace('<!doctype html>', '');
    const doc = parse(html);
    const src = cascadeStyles(doc, CSS, { uaCss: HTML_UA_CSS, quirksMode: 'quirks', reuse: { key: KEY } });
    readAll(src, doc);
    const stats: CascadeReuseStats = { reused: 0, computed: 0, dirty: 0 };
    const d1 = parse(html);
    cascadeStyles(d1, CSS, { uaCss: HTML_UA_CSS, quirksMode: 'quirks', reuse: { key: KEY, prev: src.snapshot(), stats } });
    expect(stats.full).toBe('quirks mode');
  });

  it('要素の対応: 子の並びの初めと終わりの同じ所', () => {
    const a = domShape(parse('<html><head></head><body><p>1</p><p>2</p><div>3</div></body></html>').documentElement).shape;
    const b = domShape(parse('<html><head></head><body><p>1</p><h2>x</h2><p>2</p><div>3</div></body></html>').documentElement).shape;
    const d = diffDomShapes(a, b, { sibling: false, empty: false, dir: false, has: false }, 2);
    expect(d.full).toBe(false);
    if (d.full) return;
    // html・head・body・p(1)・h2(新)・p(2)・div
    expect([...d.corr]).toEqual([0, 1, 2, 3, -1, 4, 5]);
    expect([...d.dirty]).toEqual([0, 0, 0, 0, 1, 0, 0]);
  });

  it('要素の文字の指紋 (読み込みの木作りの再利用の下ごしらえ): 部分木の文字が違う要素と、対応の無い要素の祖先に印', () => {
    const a = domShape(parse('<html><head></head><body><p>1<b>x</b></p><p>2</p><div><span>3</span></div></body></html>').documentElement).shape;
    const b = domShape(parse('<html><head></head><body><p>1<b>y</b></p><p>2</p><div><span>3</span><i></i></div></body></html>').documentElement).shape;
    const d = diffDomShapes(a, b, { sibling: false, empty: false, dir: false, has: false }, 2);
    if (d.full) throw new Error('full');
    // html・head・body・p・b・p・div・span・i: b の字を直し、div に i を足した
    expect([...textChanged(a, b, d.corr)]).toEqual([1, 0, 1, 1, 1, 0, 1, 0, 1]);
    // 文字の節の境目も指紋に入る (同じ字の並びでも、節の分け方が違えば違う)
    const x = parse('<html><body><p>ab</p></body></html>');
    const y = parse('<html><body><p>ab</p></body></html>');
    const py = y.querySelector('p')!;
    py.firstChild!.nodeValue = 'a';
    py.appendChild(y.createTextNode('b'));
    expect(domShape(x.documentElement).shape.text[2]).not.toBe(domShape(y.documentElement).shape.text[2]);
  });

  // 種を決めた乱数の文書と直し
  const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
  const TAGS = ['p', 'div', 'span', 'li', 'section', 'em', 'b', 'h2', 'h3'];
  const CLASSES = ['a', 'b', 'box', 'em', 'odd', 'inner', 'big', 'wide', 'rem'];
  const FUZZ_CSS = `${CSS}
.a .b { color: teal } .a > .b + .b { margin: 3px } .b ~ .a { padding: 1em } h3 + * { font-size: 90% }
div:nth-of-type(2) { border-left: 2px solid } span:only-child { color: navy } section > :last-child { margin-bottom: 0 }
.odd:nth-last-child(odd) { background: yellow } em:empty::before { content: "∅" } :lang(en) b { font-weight: 300 }
.wide .wide { width: 50% } [title] { text-decoration: underline } [title^="x"] em { color: maroon }`;
  const gen = (r: () => number, depth = 0): string => {
    const n = 1 + Math.floor(r() * (depth > 2 ? 2 : 4));
    let s = '';
    for (let k = 0; k < n; k++) {
      const t = TAGS[Math.floor(r() * TAGS.length)];
      const attrs = [r() < 0.5 ? `class="${CLASSES[Math.floor(r() * CLASSES.length)]}"` : '', r() < 0.15 ? `title="x${k}"` : '', r() < 0.1 ? 'lang="en"' : '', r() < 0.05 ? 'dir="auto"' : ''].filter(Boolean).join(' ');
      const inner = depth < 4 && r() < 0.5 ? gen(r, depth + 1) : r() < 0.2 ? '' : `字${k}`;
      s += `<${t}${attrs ? ' ' + attrs : ''}>${inner}</${t}>`;
    }
    return s;
  };
  const mutate = (html: string, r: () => number): string => {
    const tags = [...html.matchAll(/<([a-z0-9]+)([^>]*)>/g)].filter((m) => !/^(html|head|body|title)$/.test(m[1]));
    if (!tags.length) return html;
    const m = tags[Math.floor(r() * tags.length)];
    const at = m.index!;
    const kind = Math.floor(r() * 6);
    if (kind === 0) return html.slice(0, at + m[0].length) + 'א' + html.slice(at + m[0].length);
    if (kind === 1) return html.slice(0, at) + `<${m[1]} class="${CLASSES[Math.floor(r() * CLASSES.length)]}">` + html.slice(at + m[0].length);
    if (kind === 2) return html.slice(0, at) + `<${m[1]}${m[2]} title="x">` + html.slice(at + m[0].length);
    if (kind === 3) return html.slice(0, at) + `<p class="b">足</p>` + html.slice(at);
    if (kind === 4) return html.slice(0, at) + `<${m[1]}${m[2]} style="color: red">` + html.slice(at + m[0].length);
    // 開きタグの後の文字を消す (空の要素にする)
    return html.slice(0, at + m[0].length) + html.slice(at + m[0].length).replace(/^[^<]+/, '');
  };
  const fuzzNoSib = FUZZ_CSS.split('\n').map((l) => l.split(/(?<=\})\s*/).filter((r) => !/[+~]|:first-child|:nth-|:last-|:only-/.test(r.replace(/\{[^}]*\}/, ''))).join(' ')).join('\n');
  for (const [label, css, ua] of [['', FUZZ_CSS, HTML_UA_CSS], ['兄弟の依存の無い CSS・', fuzzNoSib, UA_NO_SIBLING]] as const)
    it(`乱数の文書と直し (${label}種 1〜40)`, () => {
      for (let seed = 1; seed <= 40; seed++) {
        const r = rng(seed);
        let html = `<!doctype html><html><head></head><body>${gen(r)}</body></html>`;
        let prev = snapshotOf(html, css, ua);
        for (let k = 0; k < 4; k++) {
          html = mutate(html, r);
          const res = both(prev, html, css, ua);
          expect(res.reused, `種 ${seed} の ${k + 1} 回目`).toEqual(res.full);
          prev = res.next;
        }
      }
    });
});
