/**
 * 色と描画 (background-clip: text・border-image・3D の変換・相対色・SVG の light-dark() など) を Chromium の描画と比べる見本
 * (scripts/paint-chromium.mjs が Chromium で描いた画素を test/paint-chromium.json に書き、test/paintChromium.test.ts が Kumiori で描いた画素と比べる)。
 *
 * どの見本も、幅 W px (400px)・高さ h px の 1 ページ (余白 0) に描く。字は sans-serif (Kumiori の既定は Arimo。比べるスクリプトは、
 * Chromium にも同じ Arimo のファイルを渡す)。罫線の画像は、見本の中で作る小さな PNG (data: URL) を使う
 */
import { deflateSync } from 'node:zlib';

export const W = 400;

/** 幅 w・高さ h の PNG (RGBA。px(x, y) が [r, g, b, a] を返す) の data: URL */
function pngDataUrl(w, h, px) {
  const crcTable = Array.from({ length: 256 }, (_v, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) Buffer.from(px(x, y)).copy(raw, y * (w * 4 + 1) + 1 + x * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** 30 × 30 の罫線の画像: 角 (10px 四方) は赤、辺は緑 (辺の中に、並べ方が分かる濃い縞)、中は青 */
const FRAME = pngDataUrl(30, 30, (x, y) => {
  const cx = x < 10 || x >= 20;
  const cy = y < 10 || y >= 20;
  if (cx && cy) return [220, 0, 0, 255];
  if (cx || cy) return (cx ? y : x) === 14 || (cx ? y : x) === 15 ? [0, 80, 0, 255] : [0, 170, 0, 255];
  return [0, 0, 220, 255];
});

// style の値の「"」は &quot; にする (属性の値を二重引用符で囲むので、値の中の二重引用符 (url("…") など) で属性が切れないように)
const box = (style, inner = '') => `<div style="${style.replace(/"/g, '&quot;')}">${inner}</div>`;

export const SAMPLES = [
  {
    name: 'background-clip: text (グラデーション。color: transparent)',
    h: 100,
    body: box('font-size:64px;line-height:80px;margin:10px;background:linear-gradient(90deg,#e00000,#0000e0);background-clip:text;color:transparent', 'Kumiori'),
  },
  {
    name: '-webkit-background-clip: text と -webkit-text-fill-color',
    h: 100,
    body: box('font-size:64px;line-height:80px;margin:10px;background:linear-gradient(#00a000,#e0a000);-webkit-background-clip:text;-webkit-text-fill-color:transparent;color:#000', 'Shape'),
  },
  {
    name: '行の中の要素 (span) の background-clip: text',
    h: 80,
    body: box('font-size:40px;line-height:60px;margin:10px', `ab <span style="background:linear-gradient(90deg,#e00000,#0000e0);background-clip:text;color:transparent">gradient</span> cd`),
  },
  {
    name: 'border-image: stretch (罫線の線種の代わりに描く)',
    h: 140,
    body: box(`width:200px;height:60px;margin:20px;border:20px solid #000;border-image:url(${FRAME}) 10`),
  },
  {
    name: 'border-image: round と fill',
    h: 140,
    body: box(`width:200px;height:60px;margin:20px;border:20px solid #000;border-image:url(${FRAME}) 10 fill round`),
  },
  {
    name: 'border-image: space・width・outset',
    h: 160,
    body: box(`width:200px;height:60px;margin:30px;border:20px solid #000;border-image-source:url(${FRAME});border-image-slice:10;border-image-width:12px;border-image-outset:8px;border-image-repeat:space`),
  },
  {
    name: 'border-image: グラデーション',
    h: 140,
    body: box('width:200px;height:60px;margin:20px;border:16px solid #000;border-image:linear-gradient(45deg,#e00000,#0000e0) 1'),
  },
  {
    name: '3D の変換 (rotateX・rotateY・rotate3d・matrix3d。透視なし)',
    h: 200,
    body:
      box('position:absolute;left:20px;top:20px;width:150px;height:60px;background:#c00000;transform:rotateX(60deg)') +
      box('position:absolute;left:220px;top:20px;width:150px;height:60px;background:#00a000;transform:rotateY(50deg)') +
      box('position:absolute;left:20px;top:110px;width:150px;height:60px;background:#0000c0;transform:rotate3d(1,1,0,50deg)') +
      box('position:absolute;left:220px;top:110px;width:150px;height:60px;background:#c0a000;transform:matrix3d(1,0,0,0,0.3,1,0,0,0,0,1,0,10,5,0,1)'),
  },
  {
    name: '色の calc()・相対色',
    h: 60,
    body:
      box('position:absolute;left:0;top:0;width:100px;height:60px;background:rgb(calc(255 / 2) 0 calc(100% - 20%))') +
      box('position:absolute;left:100px;top:0;width:100px;height:60px;background:rgb(from #3080c0 b g r)') +
      box('position:absolute;left:200px;top:0;width:100px;height:60px;background:hsl(from #e04000 calc(h + 120) s l)') +
      box('position:absolute;left:300px;top:0;width:100px;height:60px;background:oklch(from #40a040 calc(l - 0.2) c h)'),
  },
  {
    name: 'SVG の中の light-dark() と新しい色の関数',
    h: 60,
    body:
      '<div style="position:absolute;left:0;top:0;color-scheme:dark"><svg width="100" height="60" style="display:block"><rect width="100" height="60" fill="light-dark(#e00000, #0000e0)"/></svg></div>' +
      '<div style="position:absolute;left:100px;top:0"><svg width="100" height="60" style="display:block"><rect width="100" height="60" style="fill:light-dark(#e00000, #0000e0)"/></svg></div>' +
      '<div style="position:absolute;left:200px;top:0"><svg width="100" height="60" style="display:block"><rect width="100" height="60" fill="hsl(120 80% 40%)"/></svg></div>' +
      '<div style="position:absolute;left:300px;top:0"><svg width="100" height="60" style="display:block"><rect width="100" height="60" fill="rgb(from #2060e0 r calc(g + 100) b)"/></svg></div>',
  },
  {
    name: '背景の SVG の data: URL (引用符の中の別の引用符)',
    h: 60,
    body: box(
      `height:60px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20'%3E%3Ccircle cx='10' cy='10' r='8' fill='%23c00000'/%3E%3C/svg%3E")`,
    ),
  },
];

// 行の中の要素 (span) の border-image (CSS Backgrounds 3 §6): 行で分かれた断片ごとに、断片の罫線の箱に描く (切れ目の側は罫線が無い)
SAMPLES.push(
  {
    name: '行の中の要素 (span) の border-image',
    h: 80,
    body: box('font-size:20px;line-height:40px;margin:10px', `ab <span style="border:10px solid #000;border-image:url(${FRAME}) 10 round">inline</span> cd`),
  },
  {
    name: '行で分かれた span の border-image (slice)',
    h: 140,
    body: box('font-size:20px;line-height:50px;margin:10px;width:200px;text-align:left', `aaaa bbbb <span style="border:10px solid #000;border-image:url(${FRAME}) 10">cccc dddd eeee ffff</span> gg`),
  },
);
// 行で分かれた span の背景のグラデーション (box-decoration-break: slice): 断片をつないだ仮の箱に描いてから切り分ける (CSS Fragmentation 3 §5.4)
SAMPLES.push({
  name: '行で分かれた span の背景のグラデーション (slice)',
  h: 120,
  body: box('font-size:20px;line-height:50px;margin:10px;width:200px;text-align:left', `aaaa bbbb <span style="background:linear-gradient(90deg,#e00000,#0000e0);color:#fff">cccc dddd eeee ffff</span> gg`),
});
// 変換のある箱 (と、その子孫) の background-attachment: fixed は scroll として扱う (CSS Transforms 1 §3)。変換の無い箱はページ (画面) に固定
SAMPLES.push({
  name: '変換のある箱の background-attachment: fixed は scroll',
  h: 160,
  body:
    box('position:absolute;left:40px;top:30px;width:120px;height:100px;transform:translateX(0);background:linear-gradient(#e00000,#0000e0) 0 0 / 60px 60px no-repeat fixed') +
    box('position:absolute;left:220px;top:30px;width:120px;height:100px;transform:translateX(0)', box('width:120px;height:100px;background:linear-gradient(#00a000,#e0a000) 0 0 / 60px 60px no-repeat fixed')) +
    box('position:absolute;left:0;top:0;width:30px;height:30px;background:linear-gradient(#000,#888) 0 0 / 60px 60px no-repeat fixed'),
});
// 段をまたぐブロックの影 (box-decoration-break: slice。既定): 断片をつないだ仮の箱の影を描いてから、切れ目で切り分ける (CSS Backgrounds 3 §7.2・
// CSS Fragmentation 3 §5.4)。1 段目は下の切れ目で、2 段目は上の切れ目で、影を切る
SAMPLES.push({
  name: '段をまたぐブロックの影 (slice)',
  h: 140,
  body: box('columns:2;column-gap:40px;column-fill:auto;height:100px;width:360px;margin:10px', box('height:160px;background:#c0d0e0;box-shadow:10px 10px 0 #e00000')),
});
