/**
 * @namespace と名前空間の付いたセレクタ (CSS Namespaces 3 §2・Selectors 4 §5.3・§6.4)
 *  - 接頭辞の付いた型セレクタ (svg|rect・svg|*・*|rect・|rect) と属性のセレクタ ([xlink|href]・[*|href]・[|href])
 *  - 既定の名前空間: 型セレクタ・全称セレクタと、型セレクタの無い複合セレクタに当たり、属性のセレクタには当たらない
 *  - 宣言の無い接頭辞のセレクタは読めない (規則ごと捨てる)。ほかの規則の後の @namespace は無効
 */
import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { DOMParser } from '@xmldom/xmldom';
import { cascadeStyles, HTML_UA_CSS } from '../src/cssCascade';
import { parseCss } from '../src/htmlPaged';
import { matches, parseSelectorList } from '../src/cssSelector';
import { parseCss as parseSvgCss } from '../src/svg';

const XHTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';
const html = '<!doctype html><html><head></head><body><p id="p">a</p><svg id="s"><rect id="r" class="c"/><a id="sa" xlink:href="#x"/></svg><a id="ha" href="#y">b</a></body></html>';
const colorOf = (css: string, id: string) => {
  const { document: d } = parseHTML(html);
  const src = cascadeStyles(d as never, css, { uaCss: HTML_UA_CSS });
  return src.style(d.getElementById(id) as never).getPropertyValue('color');
};
const RED = 'rgb(255, 0, 0)';

describe('セレクタの名前空間 (Selectors 4 §5.3・§6.4)', () => {
  const ns = { prefixes: new Map([['svg', SVG], ['h', XHTML]]) };
  const { document: d } = parseHTML(html);
  const el = (id: string) => d.getElementById(id) as unknown as Element;
  const hit = (sel: string, id: string, map: Parameters<typeof parseSelectorList>[2] = ns) => {
    const [s] = parseSelectorList(sel, false, map);
    return !!s && matches(el(id), s);
  };
  it('ns|E・ns|*・*|E・|E', () => {
    expect(hit('svg|rect', 'r')).toBe(true);
    expect(hit('h|rect', 'r')).toBe(false);
    expect(hit('svg|*', 'r')).toBe(true);
    expect(hit('svg|*', 'p')).toBe(false);
    expect(hit('h|p', 'p')).toBe(true);
    expect(hit('*|rect', 'r')).toBe(true);
    // 名前空間の無い要素は、この文書には無い
    expect(hit('|rect', 'r')).toBe(false);
    expect(hit('svg|rect.c', 'r')).toBe(true);
    expect(hit('h|body svg|rect', 'r')).toBe(true);
    expect(hit(':is(svg|rect)', 'r')).toBe(true);
    expect(hit(':not(svg|*)', 'p')).toBe(true);
  });
  it('宣言の無い接頭辞は読めない', () => {
    expect(parseSelectorList('x|rect', false, ns)).toEqual([]);
    expect(parseSelectorList('svg|rect')).toEqual([]);
    expect(parseSelectorList('[x|href]', false, ns)).toEqual([]);
  });
  it('既定の名前空間: 型セレクタ・*・型の無い複合セレクタに当たる', () => {
    const def = { default: SVG, prefixes: new Map([['h', XHTML]]) };
    expect(hit('rect', 'r', def)).toBe(true);
    expect(hit('p', 'p', def)).toBe(false);
    expect(hit('*', 'p', def)).toBe(false);
    expect(hit('#p', 'p', def)).toBe(false);
    expect(hit('.c', 'r', def)).toBe(true);
    expect(hit('h|p', 'p', def)).toBe(true);
    expect(hit('*|p', 'p', def)).toBe(true);
  });
  it('属性の名前空間: [ns|att]・[*|att]・[|att] (既定の名前空間は属性に当たらない)', () => {
    const map = { default: SVG, prefixes: new Map([['xlink', 'http://www.w3.org/1999/xlink']]) };
    expect(hit('[xlink|href]', 'sa', map)).toBe(true);
    expect(hit('[*|href]', 'sa', map)).toBe(true);
    expect(hit('[|href]', 'sa', map)).toBe(false);
    expect(hit('*|a[|href]', 'ha', map)).toBe(true);
    expect(hit('*|a[xlink|href]', 'ha', map)).toBe(false);
  });
});

describe('@namespace の規則 (CSS Namespaces 3 §2)', () => {
  it('接頭辞の付いたセレクタで、SVG と HTML の要素を選び分ける', () => {
    const css = '@namespace svg url(http://www.w3.org/2000/svg); @namespace "http://www.w3.org/1999/xhtml"; svg|rect { color: red } a { color: red }';
    expect(colorOf(css, 'r')).toBe(RED);
    expect(colorOf(css, 'ha')).toBe(RED);
    // 既定の名前空間は XHTML なので、SVG の a には当たらない
    expect(colorOf(css, 'sa')).not.toBe(RED);
  });
  it('宣言の無い接頭辞の規則は捨てる (ほかの規則は読む)', () => {
    expect(colorOf('x|rect { color: red }', 'r')).not.toBe(RED);
    expect(colorOf('x|rect, p { color: red } rect { color: red }', 'r')).toBe(RED);
    expect(colorOf('x|rect, p { color: red }', 'p')).not.toBe(RED);
  });
  it('ほかの規則の後の @namespace は無効。@charset・@import の後なら読む', () => {
    expect(parseCss('p { color: red } @namespace svg url(x); svg|rect { color: red }').rules.map((r) => r.selector)).toEqual(['p']);
    expect(parseCss('@charset "utf-8"; @import url(a.css); @namespace svg url(x); svg|rect { color: red }').rules.map((r) => r.selector)).toEqual(['svg|rect']);
    expect(colorOf('@charset "utf-8"; @namespace svg url(http://www.w3.org/2000/svg); svg|rect { color: red }', 'r')).toBe(RED);
  });
  it('入れ子の規則と @media の中の規則にも、シートの宣言が当たる', () => {
    expect(colorOf('@namespace s url(http://www.w3.org/2000/svg); @media print { s|rect { color: red } }', 'r')).toBe(RED);
    expect(colorOf('@namespace s url(http://www.w3.org/2000/svg); body { & s|rect { color: red } }', 'r')).toBe(RED);
  });
  it('XHTML の文書 (XML として読んだもの) でも選び分ける', () => {
    const x = new DOMParser().parseFromString(`<html xmlns="${XHTML}"><body><p id="p">a</p><svg xmlns="${SVG}"><rect id="r"/></svg></body></html>`, 'application/xhtml+xml');
    const src = cascadeStyles(x as never, `@namespace svg url(${SVG}); @namespace url(${XHTML}); svg|rect { color: red } p { color: red } rect { color: blue }`, { uaCss: HTML_UA_CSS });
    expect(src.style(x.getElementById('r') as never).getPropertyValue('color')).toBe(RED);
    expect(src.style(x.getElementById('p') as never).getPropertyValue('color')).toBe(RED);
  });
  it('SVG の style の中の @namespace も読む', () => {
    const rules = parseSvgCss(`@namespace s url(${SVG}); s|rect { fill: red }`);
    expect(rules).toHaveLength(1);
    expect(rules[0].complex).toBeDefined();
  });
});
