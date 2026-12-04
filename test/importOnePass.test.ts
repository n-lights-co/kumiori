import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { cascadeStyles, HTML_UA_CSS } from '../src/cssCascade';
import { importHtml, onePassTargets } from '../src/htmlImport';

// target-counter(…, page) だけを引く文書は、2 回の変換の 1 回目の結果を使わないので、1 回の変換で 2 回目と同じ論理ツリーを作る (importHtml の onePassTargets)

const parse = (html: string) => parseHTML(html).document as unknown as Document;

describe('1 回目の変換を省けるか (onePassTargets)', () => {
  const doc = parse('<!doctype html><html><head></head><body><p><a href="#a">a</a></p><h2 id="a">A</h2></body></html>');
  it('page のカウンターだけを引く', () => {
    expect(onePassTargets(doc, 'a::after { content: target-counter(attr(href url), page) }')).toBe(true);
    expect(onePassTargets(doc, 'a::after { content: leader(dotted) target-counter(attr(href), page, lower-roman) } b::after { content: target-counters(attr(href), page, ".") }')).toBe(true);
    expect(onePassTargets(doc, 'a::after { content: TARGET-COUNTER(attr(href), page) }')).toBe(true);
  });
  it('page でないカウンター・target-text()・変数の名前は、2 回変換する', () => {
    expect(onePassTargets(doc, 'a::after { content: target-counter(attr(href), chapter) }')).toBe(false);
    expect(onePassTargets(doc, 'a::after { content: target-counter(attr(href), page) } b::after { content: target-counters(attr(href), section, ".") }')).toBe(false);
    expect(onePassTargets(doc, 'a::after { content: target-text(attr(href)) }')).toBe(false);
    expect(onePassTargets(doc, 'a::after { content: target-counter(attr(href), var(--c)) }')).toBe(false);
    expect(onePassTargets(doc, 'a::after { content: target-counter(attr(href), Page) }')).toBe(false);
  });
  it('style 属性の target- の関数と、% で符号化した飛び先があれば、2 回変換する', () => {
    const css = 'a::after { content: target-counter(attr(href), page) }';
    expect(onePassTargets(parse('<html><body><p style="--x: target-counter(attr(href), chapter)">x</p></body></html>'), css)).toBe(false);
    expect(onePassTargets(parse('<html><body><a href="#%E7%AB%A0">x</a><h2 id="章">x</h2></body></html>'), css)).toBe(false);
    expect(onePassTargets(parse('<html><body><a href="#a">50%</a></body></html>'), css)).toBe(true);
  });
});

describe('1 回の変換が、2 回の変換の 2 回目と同じ論理ツリーを作る', () => {
  const CSS = `
    h1 { bookmark-level: 1 } h2 { bookmark-level: 2 } h3 { bookmark-level: 3; bookmark-label: content(text) }
    nav a::after { content: leader(dotted) target-counter(attr(href url), page) }
    .here::after { content: " (p. " counter(page) ")" }
    h2 { counter-increment: sec } h2::before { content: counter(sec) ". " }
    .hidden { position: absolute; visibility: hidden }`;
  const HTML = `<!doctype html><html lang="ja"><head><title>t</title></head><body>
    <nav><p><a href="#s1">一</a></p><p><a href="#s2">二</a></p><p><a href="#x">三</a></p></nav>
    <h1>表題</h1><h2 id="s1">一の節</h2><p class="here">ここ</p><h3>小見出し</h3>
    <h1 class="hidden">隠れた表題</h1><h2 id="s2">二の節</h2><ul><li><h3>項目の見出し</h3></li></ul><p class="here">もう一度</p>
    <table><tr><td><h2>表の中の見出し</h2></td></tr></table><h3 id="x">id のある見出し</h3></body></html>`;
  const run = (css: string) => {
    const doc = parse(HTML);
    const styles = cascadeStyles(doc, css, { uaCss: HTML_UA_CSS });
    return JSON.stringify(importHtml(doc, styles, { css }));
  };
  it('しおりの id・本文の中のページ番号の印の id・目次の参照が同じ', () => {
    expect(onePassTargets(parse(HTML), CSS)).toBe(true);
    // 注釈の中の target-text( で、2 回の変換にする (規則は同じ)
    const two = run(`${CSS} /* target-text( */`);
    const one = run(CSS);
    expect(one).toContain('kumiori-bookmark-');
    expect(one).toContain('kumiori-page-');
    expect(one).toBe(two);
  });
});
