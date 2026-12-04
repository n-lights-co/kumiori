/**
 * grid の組み方を Chromium の描画と比べる見本 (scripts/grid-chromium.mjs が Chromium で項目の箱を測って test/grid-chromium.json に書き、
 * test/gridChromium.test.ts が Kumiori で組んだ箱と比べる)。
 *
 * どの見本も、本文の幅 W px (既定 480px。余白 0) の中の 1 つの grid で、項目は背景の色で見分ける (色は見本の中で重ならないようにする)。
 * 字は sans-serif (Kumiori の既定は Arimo。比べるスクリプトは、Chromium にも同じ Arimo のファイルを渡す)、字の大きさ 16px・行の高さ 20px。
 * relative の見本は、位置を最初の項目の箱からの位置で比べる。
 * 中身の幅で決まる列を確かめる見本は、字の代わりに、幅の決まった行内のブロック (box()) を並べる (字の幅の差を入れない)
 */

/**
 * 幅 w (px)・高さ 12px の行内のブロック (中身の最小の幅・最大の幅を決める。行の高さ 20px より低くして、行内のブロックの行の高さの差を入れない)。
 * 並べるときは、幅の無い空白 (U+200B) で区切る (空白の字の幅の差を入れない)
 */
const box = (w) => `<i style="display:inline-block;width:${w}px;height:12px;vertical-align:top"></i>`;
const ZW = '\u200b';
/** 幅 w・高さ h (px) のブロック (背の高い中身) */
const blk = (w, h) => `<i style="display:block;width:${w}px;height:${h}px"></i>`;
/** 背景の色 c の項目 */
const item = (c, inner = '', style = '') => `<div style="background:${c};${style}">${inner}</div>`;
const COLORS = ['#c00000', '#00c000', '#0000c0', '#c0c000', '#c000c0', '#00c0c0', '#804000', '#408000', '#004080', '#800040', '#408080', '#808040'];
const items = (n, inner = (k) => `x${k}`, style = () => '') => Array.from({ length: n }, (_, k) => item(COLORS[k], inner(k), style(k))).join('');
const grid = (style, body) => `<div style="display:grid;${style}">${body}</div>`;

/** 表の項目 (Kumiori の既定のスタイルの表の罫線・セルの余白・上下の余白を、ブラウザの既定と同じにする) */
const td = (t) => `<td style="padding:1px;border:0">${t}</td>`;
/** Kumiori の既定のスタイルの表 (border-collapse: collapse・セルの罫線と余白。上下の余白は 0。罫線は Chromium が画素に丸めない 1px (0.75pt)) */
const tdc = (t) => `<td style="border:0.75pt solid #000;padding:0.2em 0.5em">${t}</td>`;
const TABLE_C = `<table style="margin:0;border-collapse:collapse"><tr>${tdc('alpha beta')}${tdc('gamma')}</tr><tr>${tdc('de')}${tdc('epsilon zeta')}</tr></table>`;
const TABLE = `<table style="margin:0;border-collapse:separate;border-spacing:2px"><tr>${td('alpha beta')}${td('gamma')}</tr><tr>${td('de')}${td('epsilon zeta')}</tr></table>`;

export const SAMPLES = [
  {
    name: '行の大きさ: 決まった長さ・minmax()・auto',
    body: grid('grid-template-columns:100px 1fr;grid-template-rows:50px minmax(30px, auto) auto;gap:4px 8px', items(6, (k) => (k === 3 ? blk(40, 60) : `x${k}`))),
  },
  {
    name: '名前の付いた領域 (grid-template-areas・grid-area)',
    body: grid(
      'grid-template-columns:120px 1fr 80px;grid-template-areas:\'head head head\' \'nav main side\' \'foot foot foot\';gap:6px',
      [item(COLORS[0], 'H', 'grid-area:head'), item(COLORS[1], 'F', 'grid-area:foot'), item(COLORS[2], blk(30, 80), 'grid-area:main'), item(COLORS[3], 'N', 'grid-area:nav'), item(COLORS[4], 'S', 'grid-area:side')].join(''),
    ),
  },
  {
    name: '暗黙の行 (grid-auto-rows) と、行をまたぐ項目',
    body: grid('grid-template-columns:repeat(3, 1fr);grid-auto-rows:40px;gap:5px', items(7, (k) => `x${k}`, (k) => (k === 1 ? 'grid-row:span 2' : k === 4 ? 'grid-column:span 2' : ''))),
  },
  {
    name: '線の番号での配置 (1 / -1、負の線、span)',
    body: grid('grid-template-columns:repeat(4, 60px);gap:4px', items(5, (k) => `x${k}`, (k) => ['grid-column:1 / -1', 'grid-column:-2 / -1;grid-row:2', 'grid-column:2 / span 2', '', 'grid-row:3;grid-column:1 / 3'][k])),
  },
  {
    name: 'auto 1fr: auto の列は項目の max-content',
    body: grid('grid-template-columns:auto 1fr;gap:10px', items(4, (k) => (k % 2 === 0 ? box(k === 0 ? 130 : 70) : 'x'))),
  },
  {
    name: 'auto auto: 余りを auto の列に等しく配る',
    body: grid('grid-template-columns:auto auto', items(2, (k) => box(k === 0 ? 50 : 150))),
  },
  {
    name: 'min-content・max-content・fit-content() の列',
    body: grid('grid-template-columns:min-content max-content fit-content(100px) 1fr', items(4, () => `${box(40)}${ZW}${box(50)}${ZW}${box(60)}`)),
  },
  {
    name: 'auto-fit は項目の無い列を畳む',
    body: grid('grid-template-columns:repeat(auto-fit, minmax(100px, 1fr));gap:10px', items(2)),
  },
  {
    name: 'auto-fill は項目の無い列も残す',
    body: grid('grid-template-columns:repeat(auto-fill, minmax(100px, 1fr));gap:10px', items(2)),
  },
  {
    name: '狭い容器の中の auto-fill (回数を減らす)',
    body: `<div style="display:flex"><div style="width:300px;flex:none;background:#eee">s</div><div style="flex:1;min-width:0">${grid('grid-template-columns:repeat(auto-fill, minmax(70px, 1fr));gap:4px', items(5))}</div></div>`,
  },
  {
    name: '高さの決まった容器の fr の行',
    body: grid('height:300px;grid-template-rows:1fr 2fr;grid-template-columns:1fr 1fr;gap:6px', items(4)),
  },
  {
    name: '高さの決まらない容器の fr の行 (同じ高さの行)',
    body: grid('grid-auto-rows:1fr;grid-template-columns:1fr 1fr', items(4, (k) => (k === 1 ? blk(20, 70) : `x${k}`))),
  },
  {
    name: '高さの決まった容器の auto の行を伸ばす',
    body: grid('height:200px;grid-template-columns:1fr 1fr;row-gap:10px', items(3)),
  },
  {
    name: 'dense の配置',
    body: grid('grid-template-columns:repeat(3, 80px);grid-auto-flow:row dense;gap:4px', items(5, (k) => `x${k}`, (k) => (k === 0 ? 'grid-column:span 2' : k === 1 ? 'grid-column:span 2' : ''))),
  },
  {
    name: 'grid-auto-flow: column',
    body: grid('grid-template-rows:40px 40px;grid-auto-columns:90px;grid-auto-flow:column;gap:4px', items(5)),
  },
  {
    name: '名前の付いた線',
    body: grid('grid-template-columns:[a] 70px [b] 70px [c] 70px [d];gap:2px', items(3, (k) => `x${k}`, (k) => ['grid-column:b / d', 'grid-column:a', 'grid-column:c / span 1;grid-row:1'][k])),
  },
  {
    name: '列をまたぐ width: 250px の項目 (縮む容器の中)',
    body: `<div style="float:left">${grid('grid-template-columns:1fr 1fr', items(3, (k) => `x${k}`, (k) => (k === 0 ? 'grid-column:span 2;width:250px' : '')))}</div>`,
  },
  {
    name: '高さの決まった容器の align-content: center',
    body: grid('height:200px;align-content:center;grid-template-columns:1fr 1fr;grid-auto-rows:30px', items(3)),
  },
  {
    name: 'grid-template の一括指定',
    body: grid("grid-template:'a b' 40px 'c c' 60px / 150px 1fr;gap:3px", [item(COLORS[0], '', 'grid-area:a'), item(COLORS[1], '', 'grid-area:b'), item(COLORS[2], '', 'grid-area:c')].join('')),
  },
  {
    name: '明示の grid の前の暗黙の列',
    body: grid('grid-template-columns:100px 100px;grid-auto-columns:50px', items(3, (k) => `x${k}`, (k) => (k === 0 ? 'grid-column:-4 / -3' : ''))),
  },
  {
    name: 'min-content の列の中の入れ子の grid',
    body: grid('grid-template-columns:min-content 1fr', [item(COLORS[0], grid('grid-template-columns:1fr 1fr', [item(COLORS[2], box(40)), item(COLORS[3], box(50))].join(''))), item(COLORS[1], 'y')].join('')),
  },
  {
    name: 'repeat(auto-fill, calc(100px - 200px)): 幅 0 の列 (回数は 1px で数える)',
    body: grid('grid-template-columns:repeat(auto-fill, calc(100px - 200px)) 1fr', items(4)),
  },
  {
    name: 'min-content の列の min-width: 0 の項目',
    body: grid('grid-template-columns:min-content 1fr', items(2, (k) => (k === 0 ? `${box(40)}${ZW}${box(50)}` : 'y'), (k) => (k === 0 ? 'min-width:0' : ''))),
  },
  {
    name: '列をまたぐ項目と auto の列 (§11.5.1)',
    body: grid('grid-template-columns:auto auto 1fr', items(4, (k) => box([300, 50, 70, 20][k]), (k) => (k === 0 ? 'grid-column:span 2' : ''))),
  },
  {
    name: '0.5fr 0.25fr と、列をまたぐ項目',
    body: grid('grid-template-columns:0.5fr 0.25fr', items(3, (k) => box([200, 30, 30][k]), (k) => (k === 0 ? 'grid-column:span 2' : ''))),
  },
  {
    name: '幅 80px の表のセルの中の grid の、width: 250px の項目',
    // (表のセルの位置は、grid と関わらない表の組み方の差があるので、最初の箱からの位置で比べる)
    relative: true,
    body: `<table style="border-spacing:0"><tr><td style="width:80px;padding:0">${grid('', item(COLORS[0], 'x', 'width:250px'))}</td><td style="padding:0">y</td></tr></table>`,
  },
  {
    name: '高さの決まった容器の fr の行と、背の高い中身',
    body: grid('height:200px;grid-template-rows:1fr 1fr 1fr;grid-template-columns:1fr', items(3, (k) => (k === 0 ? blk(20, 120) : `x${k}`))),
  },
  {
    name: 'fit-content() の列と、それより広い中身',
    body: grid('grid-template-columns:fit-content(80px) fit-content(300px) 1fr', items(3, (k) => `${box(60)}${ZW}${box(60)}`)),
  },
  {
    name: 'minmax(auto, 100px) の列の、中身の最小の大きさ',
    body: grid('grid-template-columns:minmax(auto, 100px) 1fr', items(2, (k) => (k === 0 ? box(150) : 'y'))),
  },
  {
    name: 'max-content の列の float の中の grid (縮む容器)',
    body: `<div style="float:left">${grid('grid-template-columns:max-content 1fr auto;gap:4px', items(3, (k) => box([80, 40, 60][k])))}</div>`,
  },
  {
    name: '項目の無い行 (決まった高さと間隔は残る)',
    body: grid('grid-template-rows:30px 40px 30px 20px;grid-template-columns:1fr 1fr;row-gap:5px', items(2, (k) => `x${k}`, (k) => (k === 0 ? 'grid-row:1' : 'grid-row:3;grid-column:2'))),
  },
  {
    name: '同じ領域の項目は重なる (後の項目が上)',
    body: grid('grid-template-columns:100px 100px;align-items:start', items(3, (k) => (k === 0 ? blk(60, 60) : k === 1 ? box(30) : 'z'), (k) => (k < 2 ? 'grid-area:1 / 1' : ''))),
  },
  {
    name: 'justify-self: start・center・end (中身の幅にして寄せる)',
    body: grid('grid-template-columns:150px 150px 150px', items(3, (k) => box(40), (k) => `justify-self:${['start', 'center', 'end'][k]}`)),
  },
  {
    name: 'justify-items: center と、項目の justify-self: stretch',
    body: grid('grid-template-columns:150px 150px;justify-items:center', items(2, (k) => box(40), (k) => (k === 1 ? 'justify-self:stretch' : ''))),
  },
  {
    name: 'place-items: end (縦と横)',
    body: grid('grid-template-columns:120px 120px;grid-template-rows:60px;place-items:end', items(2, (k) => box(30))),
  },
  {
    name: 'justify-content: center (列の幅の和が容器より狭い)',
    body: grid('grid-template-columns:100px 100px;justify-content:center;column-gap:10px', items(2, (k) => `x${k}`)),
  },
  {
    name: 'justify-content: space-between・space-evenly',
    body: `${grid('grid-template-columns:80px 80px 80px;justify-content:space-between', items(3, (k) => `a${k}`))}${grid('grid-template-columns:80px 80px;justify-content:space-evenly', items(2, (k) => `b${k}`, (k) => `background:${COLORS[k + 3]}`))}`,
  },
  {
    name: 'justify-content: end と、列をまたぐ項目',
    body: grid('grid-template-columns:60px 60px 60px;justify-content:end;column-gap:6px', items(2, (k) => `x${k}`, (k) => (k === 0 ? 'grid-column:span 2' : ''))),
  },
  {
    name: '行の fr と、行をまたぐ背の高い項目 (行の高さを fr の比で分ける)',
    body: grid('grid-template-columns:100px 100px;grid-template-rows:1fr 2fr', items(3, (k) => (k === 0 ? blk(40, 90) : `x${k}`), (k) => (k === 0 ? 'grid-row:span 2' : ''))),
  },
  {
    name: '高さの決まった grid の行の fr と、行をまたぐ項目',
    body: grid('grid-template-columns:100px 100px;grid-template-rows:1fr 1fr 2fr;height:200px', items(4, (k) => (k === 0 ? blk(40, 50) : `x${k}`), (k) => (k === 0 ? 'grid-row:span 2' : ''))),
  },
  {
    name: 'min-content の列の表の項目',
    body: grid('grid-template-columns:min-content 1fr', items(2, (k) => (k === 0 ? TABLE : 'y'))),
  },
  {
    name: 'min-content の列の字の項目 (幅の端数)',
    body: grid('grid-template-columns:min-content min-content min-content min-content 1fr', items(5, (k) => ['abc defg', 'Wij klm', 'nopqrs', 'tu vw xyz', 'y'][k])),
  },
  {
    name: 'min-content の列の border-collapse: collapse の表の項目',
    body: grid('grid-template-columns:min-content 1fr', items(2, (k) => (k === 0 ? TABLE_C : 'y'))),
  },
  {
    name: '右から左の grid の justify-content: center・end・space-between',
    body: `${grid('direction:rtl;grid-template-columns:100px 100px;justify-content:center;column-gap:10px', items(2, (k) => `x${k}`))}${grid('direction:rtl;grid-template-columns:80px 80px;justify-content:end', items(2, (k) => `e${k}`, (k) => `background:${COLORS[k + 2]}`))}${grid('direction:rtl;grid-template-columns:80px 80px 80px;justify-content:space-between', items(3, (k) => `s${k}`, (k) => `background:${COLORS[k + 4]}`))}`,
  },
  {
    name: '一部だけ重なる項目 (列が重なる。同じ行に重ねて置き、行の高さはいちばん高い項目)',
    body: grid('grid-template-columns:100px 100px 100px', items(3, (k) => (k === 1 ? blk(30, 60) : `x${k}`), (k) => ['grid-column:1 / 3;grid-row:1', 'grid-column:2 / 4;grid-row:1', 'grid-column:1;grid-row:2'][k])),
  },
  {
    name: '一部だけ重なる項目 (行をまたぐ項目と重なる)',
    body: grid('grid-template-columns:100px 100px', items(3, (k) => (k === 0 ? blk(40, 70) : `x${k}`), (k) => ['grid-column:1;grid-row:1 / 3', 'grid-column:1 / 3;grid-row:2', 'grid-column:2;grid-row:1'][k])),
  },
  {
    name: '行をまたぐ背の高い項目の余りを、またぐ auto の行に等しく配る',
    body: grid('grid-template-columns:100px 100px;row-gap:5px', items(3, (k) => (k === 0 ? blk(40, 70) : `x${k}`), (k) => ['grid-column:1;grid-row:1 / 3', 'grid-column:2;grid-row:2', 'grid-column:2;grid-row:1'][k])),
  },
];
