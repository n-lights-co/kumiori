/**
 * 画面の「CSS の解釈: ブラウザ」で、見えない iframe の srcdoc に入れる前に、能動的な中身 (イベントハンドラーの属性 on…・javascript: の URL など) を
 * 取り除く守り (src/htmlFrame.ts の stripActiveContent)。iframe は allow-scripts を付けない sandbox なので実行はされないが、守りを重ねる
 */
import { describe, expect, it } from 'vitest';
import { DOMParser as HtmlDomParser } from 'linkedom';
import { restoreLinkTargets, stripActiveContent } from '../src/htmlFrame';

const parse = (html: string) => new HtmlDomParser().parseFromString(html, 'text/html') as unknown as Document;

describe('iframe に入れる前の能動的な中身の取り除き', () => {
  it('on… の属性を、大文字・小文字によらず取り除く (SVG の要素も)', () => {
    const doc = parse(
      '<!doctype html><body onload="x()"><p ONCLICK="x()" class="a">t</p><img src="a.png" onerror="x()"><svg><rect onmouseover="x()" width="1"/></svg></body>',
    );
    stripActiveContent(doc);
    const html = doc.documentElement.outerHTML;
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(doc.querySelector('p')!.getAttribute('class')).toBe('a');
    expect(doc.querySelector('img')!.getAttribute('src')).toBe('a.png');
    expect(doc.querySelector('rect')!.getAttribute('width')).toBe('1');
  });

  it('javascript:・vbscript: の URL を取り除く (前の空白・途中のタブと改行・大文字も)。ふつうの URL は残す', () => {
    const doc = parse(
      '<!doctype html><body>' +
        '<a id="a1" href="javascript:alert(1)">x</a>' +
        '<a id="a2" href="  JaVa\tScRiPt:alert(1)">x</a>' +
        '<a id="a3" href="https://example.com/">x</a>' +
        '<form id="f" action="javascript:x()"><button id="b" formaction="vbscript:x">b</button></form>' +
        '<iframe id="i" src="javascript:x()" srcdoc="&lt;script&gt;x()&lt;/script&gt;"></iframe>' +
        '<svg><a id="s" xlink:href="javascript:x()"><text>t</text></a><set attributeName="href" to="javascript:x()"/></svg>' +
        '<meta http-equiv="refresh" content="0;url=javascript:x()">' +
        '</body>',
    );
    stripActiveContent(doc);
    const html = doc.documentElement.outerHTML;
    expect(doc.getElementById('a1')!.hasAttribute('href')).toBe(false);
    expect(doc.getElementById('a2')!.hasAttribute('href')).toBe(false);
    expect(doc.getElementById('a3')!.getAttribute('href')).toBe('https://example.com/');
    expect(doc.getElementById('f')!.hasAttribute('action')).toBe(false);
    expect(doc.getElementById('b')!.hasAttribute('formaction')).toBe(false);
    expect(doc.getElementById('i')!.hasAttribute('src')).toBe(false);
    expect(doc.getElementById('i')!.hasAttribute('srcdoc')).toBe(false);
    expect(doc.getElementById('s')!.hasAttribute('xlink:href')).toBe(false);
    expect(doc.querySelector('set')!.hasAttribute('to')).toBe(false);
    expect(doc.querySelector('meta[http-equiv]')).toBeNull();
    // data- の属性に控えた値のほかに、javascript: の URL が残らない
    expect(html.replace(/data-kumiori-js-href="[^"]*"/g, '')).not.toMatch(/(java|vb)script:/i);
  });

  it('a・area の href は控えて、iframe の文書で戻せる (リンクを落とした警告を、Kumiori の解釈と同じく出すため)', () => {
    const doc = parse('<!doctype html><body><a id="a1" href="javascript:alert(1)">x</a><img id="m" src="javascript:x()"></body>');
    stripActiveContent(doc);
    expect(doc.getElementById('a1')!.getAttribute('data-kumiori-js-href')).toBe('javascript:alert(1)');
    // iframe に読み込んだ後の文書 (ここでは、直列化して読み直したもの) で戻す
    const loaded = parse('<!doctype html>' + doc.documentElement.outerHTML);
    restoreLinkTargets(loaded);
    expect(loaded.getElementById('a1')!.getAttribute('href')).toBe('javascript:alert(1)');
    expect(loaded.getElementById('a1')!.hasAttribute('data-kumiori-js-href')).toBe(false);
    expect(loaded.getElementById('m')!.hasAttribute('src')).toBe(false);
  });
});
