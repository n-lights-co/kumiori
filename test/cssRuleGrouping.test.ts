/**
 * カスケードで、同じセレクタの規則をまとめて 1 度だけ照合すること (cssCascade の RuleEntry.same):
 *  - 同じセレクタの規則が多い文書 (p { … } を 2 万個) で、規則の数 × 要素の数 の照合をしない (CPU 時間の上限)
 *  - まとめても、宣言の順・詳細度・出どころ・層 (CSS Cascade 5 §6) で決まる値が変わらない。乱数の規則と木で、
 *    セレクタの字を 1 つずつ違えた (:where(*, .zN) を足した。詳細度も当たる要素も同じ。Selectors 4 §4.6) スタイルシートと照らす
 */
import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { cpuClock, scaled } from './timing';
import { cascadeStyles, HTML_UA_CSS } from '../src/cssCascade';
import type { PseudoSel } from '../src/htmlImport';

const lk = (h: string) => parseHTML(h).document as unknown as Document;
const page = (body: string, css = '') => `<!doctype html><html><head><title>t</title><style>${css}</style></head><body>${body}</body></html>`;
const style = (doc: Document, css: string) => cascadeStyles(doc, css, { uaCss: HTML_UA_CSS, viewport: { width: 600, height: 800 } });

/** 再現できる乱数 (mulberry32) */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const SELECTORS = [
  'p', 'div', 'span', '*', '.a', '.b', '#x', 'div p', 'div > p', '.a p', 'p.a', 'p:first-child', 'p + p', 'p ~ span', 'div *', 'body *',
  ':is(p, span)', ':not(.a)', 'span.b', 'div.a > span', '.b .a', '#x span', 'p::before', '.a::before', 'div > *::before', 'span::after',
];
const PROPS: Array<(r: () => number) => string> = [
  (r) => `color: ${['red', 'blue', 'green', 'black', 'teal'][Math.floor(r() * 5)]}`,
  (r) => `margin-left: ${Math.floor(r() * 9)}px`,
  (r) => `padding-top: ${Math.floor(r() * 9)}px`,
  (r) => `font-size: ${10 + Math.floor(r() * 6)}px`,
  (r) => `margin-right: ${Math.floor(r() * 4)}em`,
  (r) => `content: "c${Math.floor(r() * 9)}"`,
];

/** 乱数の規則 (同じセレクタが何度も出る)。unique のときは、セレクタの 1 つずつに :where(*, .zN) を足して、字を違える */
function genCss(r: () => number, n: number): { css: string; unique: string } {
  const rules: Array<{ sels: string[]; decls: string; layer?: string }> = [];
  for (let i = 0; i < n; i++) {
    const k = 1 + Math.floor(r() * 3);
    const sels = Array.from({ length: k }, () => SELECTORS[Math.floor(r() * SELECTORS.length)]);
    const decls = Array.from({ length: 1 + Math.floor(r() * 3) }, () => PROPS[Math.floor(r() * PROPS.length)](r) + (r() < 0.15 ? ' !important' : '')).join('; ');
    const lr = r();
    rules.push({ sels, decls, ...(lr < 0.15 ? { layer: 'l1' } : lr < 0.3 ? { layer: 'l2' } : {}) });
  }
  let z = 0;
  const uniq = (s: string) => {
    const at = s.indexOf('::');
    const w = `:where(*, .z${z++})`;
    return at < 0 ? s + w : s.slice(0, at) + w + s.slice(at);
  };
  const write = (mk: (s: string) => string) =>
    '@layer l1, l2;\n' + rules.map((x) => {
      const body = `${x.sels.map(mk).join(', ')} { ${x.decls} }`;
      return x.layer ? `@layer ${x.layer} { ${body} }` : body;
    }).join('\n');
  return { css: write((s) => s), unique: write(uniq) };
}

/** 乱数の木 (div・p・span。クラス a・b と id x を時々付ける) */
function genTree(r: () => number, depth: number): string {
  let out = '';
  const n = 2 + Math.floor(r() * 5);
  for (let i = 0; i < n; i++) {
    const tag = ['div', 'p', 'span'][Math.floor(r() * 3)];
    const cls = [r() < 0.3 ? 'a' : '', r() < 0.3 ? 'b' : ''].filter(Boolean).join(' ');
    const id = r() < 0.05 ? ' id="x"' : '';
    const inner = depth > 0 && tag === 'div' ? genTree(r, depth - 1) : 't';
    out += `<${tag}${cls ? ` class="${cls}"` : ''}${id}>${inner}</${tag}>`;
  }
  return out;
}

const PROP_NAMES = ['color', 'margin-left', 'padding-top', 'font-size', 'margin-right', 'content'];
const PSEUDOS: PseudoSel[] = ['::before', '::after'];

function snapshot(body: string, css: string): string[] {
  const doc = lk(page(body));
  const s = style(doc, css);
  const out: string[] = [];
  for (const el of Array.from(doc.querySelectorAll('body, body *'))) {
    out.push(PROP_NAMES.map((p) => s.style(el).getPropertyValue(p)).join('|'));
    for (const ps of PSEUDOS) out.push(`${ps} ${s.hasPseudo?.(el, ps)} ${PROP_NAMES.map((p) => s.style(el, ps).getPropertyValue(p)).join('|')}`);
  }
  return out;
}

describe('同じセレクタの規則をまとめて照合する', () => {
  it('乱数の規則と木で、セレクタの字を 1 つずつ違えたスタイルシートと同じ計算値になる', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed);
      const { css, unique } = genCss(r, 40 + Math.floor(r() * 60));
      const body = genTree(r, 3);
      const a = snapshot(body, css);
      const b = snapshot(body, unique);
      expect(a, `seed ${seed}`).toEqual(b);
    }
  });

  it('並び (h1, p) の中のセレクタと、1 つだけのセレクタ (p) の規則も、宣言の順で重なる', () => {
    const css = 'p { color: red } h1, p { color: blue } p { margin-left: 3px } div, p, span { margin-left: 5px } .q, p { color: green }';
    const doc = lk(page('<p>a</p><h1>b</h1><span>c</span>'));
    const s = style(doc, css);
    const [p, h1, span] = ['p', 'h1', 'span'].map((t) => doc.querySelector(t)!);
    expect(s.style(p).getPropertyValue('color')).toBe('rgb(0, 128, 0)');
    expect(s.style(p).getPropertyValue('margin-left')).toBe('5px');
    expect(s.style(h1).getPropertyValue('color')).toBe('rgb(0, 0, 255)');
    expect(s.style(span).getPropertyValue('margin-left')).toBe('5px');
  });

  it('同じセレクタの規則 2 万個 × 段落 3000 個を、規則の数 × 要素の数 で照合しない', () => {
    // 半分は p だけ、半分は並び (h1, p) の中の p
    const css = Array.from({ length: 20000 }, (_, i) => `${i % 2 ? 'h1, p' : 'p'} { margin-left: ${i % 7}px }`).join('\n');
    const doc = lk(page('<p>a</p>'.repeat(3000)));
    const t0 = cpuClock();
    const s = style(doc, css);
    const got = new Set(Array.from(doc.getElementsByTagName('p')).map((p) => s.style(p).getPropertyValue('margin-left')));
    // 直す前は CPU 10 秒ほど、直した後は 1 秒ほど
    expect(cpuClock() - t0).toBeLessThan(scaled(4000));
    // 後の規則 (19999 番) が勝つ
    expect([...got]).toEqual([`${19999 % 7}px`]);
  });
});
