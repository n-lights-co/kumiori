/**
 * fuzz-seeds — ファジング (scripts/fuzz.mjs) の、壊す前の種のうち、悪い入力の形のもの。
 * test/hostileInputs.test.ts (小さな入力で時間を使い切らせる入力の試験) の入力と同じ形を、小さな大きさ n で作る
 * (壊し方の rep (塊の繰り返し) で大きくなる)。どれも { target, text } を返す関数。
 */

const H = (body, css = '') => `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`;
const fo = (body, master = '') =>
  `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="100mm" page-height="140mm" margin="10mm"><fo:region-body${master}/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;

export const HOSTILE_SEEDS = {
  'pre-tabs': (n) => ({ target: 'html', text: H(`<pre>${'\t'.repeat(n)}x</pre>`) }),
  headings: (n) => ({ target: 'html', text: H('<h2>見出し</h2>'.repeat(n)) }),
  'unclosed-li': (n) => ({ target: 'html', text: H('<ul><li>x'.repeat(n)) }),
  'unclosed-td': (n) => ({ target: 'html', text: H('<table><tr><td>x'.repeat(n)) }),
  'open-table': (n) => ({ target: 'html', text: H('<table>'.repeat(n) + 'x') }),
  'nested-list-long': (n) => ({ target: 'html', text: H('<ul><li>'.repeat(20) + 'x '.repeat(n)) }),
  'sibling-combinator': (n) => ({ target: 'html', text: H('<p>x</p>'.repeat(n), Array.from({ length: n }, (_, k) => `p ~ p ~ p.c${k} { color: red }`).join('')) }),
  'gradient-stops': (n) => ({ target: 'html', text: H('<div style="height:200px"></div>', `div { background: repeating-linear-gradient(red 0, blue ${0.01}px, ${Array.from({ length: n }, (_, k) => `hsl(${k} 50% 50%) ${k * 0.01}px`).join(',')}) }`) }),
  'col-span': (n) => ({ target: 'html', text: H(`<table><col span="${n * 100}"><tr><td colspan="${n * 100}">x</td></tr></table>`) }),
  'deep-div': (n) => ({ target: 'html', text: H('<div>'.repeat(n) + '<span>'.repeat(n) + 'x') }),
  'deep-calc': (n) => ({ target: 'html', text: H('<p>x</p>', `p { width: ${'calc(1px + '.repeat(n)}1px${')'.repeat(n)} }`) }),
  'footnote-call': (n) => ({ target: 'html', text: H('<p>x<span class="f">note</span></p>'.repeat(4), `.f { float: footnote } ${Array.from({ length: n }, () => 'p ~ ').join('')}p::footnote-call { color: red }`) }),
  'svg-text': (n) => ({ target: 'svg', text: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><text x="0" y="20">${'字'.repeat(n)}</text><text x="20" y="0" writing-mode="tb">${'縦'.repeat(n)}</text></svg>` }),
  'math-number': (n) => ({ target: 'mathml', text: `<math xmlns="http://www.w3.org/1998/Math/MathML"><mn>${'9'.repeat(n)}</mn></math>` }),
  'drawio-lines': (n) => ({ target: 'drawio', text: `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="${'line&lt;br&gt;'.repeat(n)}" style="html=1;whiteSpace=wrap;" vertex="1" parent="1"><mxGeometry width="100" height="40" as="geometry"/></mxCell></root></mxGraphModel>` }),
  'combining-spans': (n) => ({ target: 'html', text: H('<p>' + 'e<span>&#x301;</span>'.repeat(n) + '</p>') }),
  'jukugo-ruby': (n) => ({ target: 'html', text: H(`<p><ruby>${'漢'.repeat(n)}<rt>${'かん'.repeat(n)}</rt></ruby></p>`, 'ruby { ruby-merge: merge }') }),
  'nested-columns': (n) => ({ target: 'html', text: H(`<div class="c"><div class="c">${'<p>段落の字 text</p>'.repeat(n)}</div></div>`, '.c { column-count: 2 }') }),
  'abs-columns': (n) => ({ target: 'html', text: H('<div style="column-count:2"><div style="position:absolute">'.repeat(n) + 'x') }),
  'keep-chain': (n) => ({ target: 'fo', text: fo('<fo:block keep-with-next.within-page="5">x</fo:block>'.repeat(n)) }),
  'keep-table-rows': (n) => ({ target: 'fo', text: fo(`<fo:table><fo:table-body>${'<fo:table-row keep-with-next="5"><fo:table-cell><fo:block>x</fo:block></fo:table-cell></fo:table-row>'.repeat(n)}</fo:table-body></fo:table>`) }),
  'column-padding-nest': (n) => ({ target: 'html', text: H('<div class="c">'.repeat(n) + 'x', '.c { column-count: 2; padding: 2px; border: 1px solid }') }),
  'blur-shadow': (n) => ({ target: 'html', text: H('<p>影のある段落</p>'.repeat(n), 'p { text-shadow: 1px 1px 30px red; box-shadow: 0 0 500px 100px blue }') }),
  'skip-ink': (n) => ({ target: 'html', text: H(`<p>${'gjpqy '.repeat(n)}</p>`, 'p { text-decoration: underline; text-decoration-skip-ink: all }') }),
  'feature-values': (n) => ({ target: 'html', text: H('<p>x</p>', Array.from({ length: n }, (_, k) => `@font-feature-values F${k} { @styleset { a: ${k}; } }`).join('')) }),
  'font-size-adjust': () => ({ target: 'html', text: H('<p>x 字</p>', 'p { font-size-adjust: 1e9 } p + p { font-size-adjust: 0.0001 }') }),
  namespaces: (n) => ({ target: 'html', text: H('<p>x</p>', Array.from({ length: n }, (_, k) => `@namespace n${k} url(urn:${k});`).join('')) }),
  'shape-polygon': (n) => ({ target: 'html', text: H(`<div style="float:left;width:100px;height:100px;shape-outside:polygon(${Array.from({ length: n }, (_, k) => `${(k * 7) % 100}px ${(k * 13) % 100}px`).join(',')})"></div><p>${'回り込み '.repeat(40)}</p>`) }),
  'shape-margin': () => ({ target: 'html', text: H(`<div style="float:left;width:50px;height:50px;shape-outside:circle();shape-margin:1e9px"></div><p>x</p>`) }),
  subgrid: (n) => ({ target: 'html', text: H('<div style="display:grid;grid-template-columns:subgrid;grid-column:1/3">'.repeat(n) + 'x') }),
  perspective: (n) => ({ target: 'html', text: H('<div style="perspective:1px"><div style="transform:rotateY(89deg) translateZ(1e6px)">x</div></div>'.repeat(n)) }),
  'preserve-3d': (n) => ({ target: 'html', text: H(`<div style="transform-style:preserve-3d">${Array.from({ length: n }, (_, k) => `<div style="position:absolute;transform:rotateX(${k * 7}deg) rotateY(${k * 13}deg);width:50px;height:50px;background:red"></div>`).join('')}</div>`) }),
  'counter-huge': () => ({ target: 'html', text: H('<ol start="2147483647"><li>x</li><li>y</li></ol><p class="c">x</p>', '.c::before { content: counter(c, lower-roman) counter(c, cjk-ideographic); counter-reset: c 999999999999 }') }),
  'fo-deep-inline': (n) => ({ target: 'fo', text: fo('<fo:block>' + '<fo:inline>'.repeat(n) + 'x' + '</fo:inline>'.repeat(n) + '</fo:block>') }),
  'fo-columns': (n) => ({ target: 'fo', text: fo(`<fo:block span="all">x</fo:block>${'<fo:block>段の字</fo:block>'.repeat(n)}`, ` column-count="${n}"`) }),
  'fo-markers': (n) => ({ target: 'fo', text: fo('<fo:block><fo:marker marker-class-name="m">x</fo:marker>y</fo:block>'.repeat(n)) }),
  'css-import-self': () => ({ target: 'css', text: '@import url(style.css); @import url(style.css); p { color: red }' }),
  'css-var-chain': (n) => ({ target: 'css', text: `:root { ${Array.from({ length: n }, (_, k) => `--v${k + 1}: var(--v${k}) var(--v${k});`).join('')} --v0: 1px } p { margin: var(--v${n}) }` }),
};
