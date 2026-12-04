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
// 束 S1 の描画 (CSS Text Decoration 3 §4・4 §2.7・§2.10.4、CSS Images 3 §5.1・§5.2)
/** 40 × 20 の JPEG (左半分が赤、右半分が青) に、EXIF の向き 6 (時計回りに 90 度) を入れたもの */
const EXIF6 = 'data:image/jpeg;base64,/9j/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/4AAQSkZJRgABAgAAAQABAAD/2wCEAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgoBAgICAgICBQMDBQoHBgcKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCv/AABEIABQAKAMBIgACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/APiaiiivwY/1oPPfjz/zCv8Atv8A+0688r0P48/8wr/tv/7Trzyv9afoy/8AJkMp/wC4/wD6k1j/ADF+kN/yeHM/+4P/AKj0gooor94PxY+haKKK/wAHj/aM89+PP/MK/wC2/wD7TrzyvQ/jz/zCv+2//tOvPK/1p+jL/wAmQyn/ALj/APqTWP8AMX6Q3/J4cz/7g/8AqPSCiiiv3g/Fj//Z';
/** 4 × 2 の PNG (市松の黒と白)。拡大して描くと、補間の有無が分かる */
const CHECKER = pngDataUrl(4, 2, (x, y) => ((x + y) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
SAMPLES.push(
  {
    name: 'text-shadow (ずらしだけ・複数の影)',
    h: 100,
    body: box('font-size:56px;line-height:80px;margin:10px;color:#202020;text-shadow:4px 4px #e00000, -3px -3px #0000e0', 'Shadow'),
  },
  {
    name: 'text-shadow (ぼかし)',
    h: 100,
    body: box('font-size:56px;line-height:80px;margin:10px;color:#202020;text-shadow:0 0 6px #00a000', 'Blurred'),
  },
  {
    name: 'text-shadow (下線にも付く)',
    h: 100,
    body: box('font-size:48px;line-height:80px;margin:10px;color:#202020;text-decoration:underline 4px;text-shadow:5px 6px #e00000', 'Lined'),
  },
  {
    name: 'text-underline-position: under・from-font と text-decoration-skip-ink: all',
    h: 100,
    body: box(
      'font-size:48px;line-height:80px;margin:10px;color:#202020',
      '<span style="text-decoration:underline #e00000 3px;text-underline-position:under;text-decoration-skip-ink:none">gyp</span> <span style="text-decoration:underline #e00000 3px;text-underline-position:from-font;text-decoration-skip-ink:all">gyp</span>',
    ),
  },
  {
    name: 'text-decoration-skip-ink: auto (初期値。欧文の字の所で切る) と none',
    h: 100,
    body: box(
      'font-size:48px;line-height:80px;margin:10px;color:#202020',
      '<span style="text-decoration:underline #e00000 3px;text-underline-position:from-font">gyp jq</span> <span style="text-decoration:underline #e00000 3px;text-underline-position:from-font;text-decoration-skip-ink:none">gyp</span>',
    ),
  },
  {
    name: 'image-orientation: from-image (EXIF の向き) と none',
    h: 120,
    body: `<img src="${EXIF6}" style="position:absolute;left:20px;top:20px;width:40px;height:80px"><img src="${EXIF6}" style="position:absolute;left:120px;top:20px;width:160px;height:80px;image-orientation:none">`,
  },
  {
    name: 'image-rendering: pixelated (拡大の画素をぼかさない)',
    h: 120,
    body: `<img src="${CHECKER}" style="position:absolute;left:20px;top:10px;width:200px;height:100px;image-rendering:pixelated">`,
  },
  {
    name: 'writing-mode: sideways-lr (行は左から右へ、行の中は下から上へ、字は反時計回りに横倒し)',
    h: 220,
    body: box(
      'writing-mode:sideways-lr;text-align:start;height:200px;margin:10px;font-size:24px;line-height:40px;color:#202020;background:#f0f0d0',
      '<span style="background:#c03030;color:#fff">Hello</span> world <span style="background:#3030c0;color:#fff">line two</span> text',
    ),
  },
  {
    name: 'writing-mode: sideways-rl (行は右から左へ、行の中は上から下へ、字は時計回りに横倒し)',
    h: 220,
    body: box(
      'writing-mode:sideways-rl;text-align:start;height:200px;margin:10px;font-size:24px;line-height:40px;color:#202020;background:#f0f0d0',
      '<span style="background:#c03030;color:#fff">Hello</span> world <span style="background:#3030c0;color:#fff">line two</span> 日本',
    ),
  },
  {
    name: 'text-overflow: 文字列と clip (行の終わりの字を省いて文字列を置く。ellipsis の「…」は書体の選び方が Chromium と違うので test/textOverflow.test.ts)',
    h: 160,
    body:
      box('margin:10px;width:250px;white-space:nowrap;overflow:hidden;text-overflow:\'...\';font-size:20px;line-height:40px;color:#202020;background:#f0f0d0', 'Typesetting with Kumiori engine') +
      box('margin:10px;width:250px;white-space:nowrap;overflow:hidden;text-overflow:"[more]";font-size:20px;line-height:40px;color:#202020;background:#e0f0f0', 'Typesetting with Kumiori engine') +
      box('margin:10px;width:250px;white-space:nowrap;overflow:hidden;text-overflow:clip;font-size:20px;line-height:40px;color:#202020;background:#f0e0f0', 'Typesetting with Kumiori engine'),
  },
  {
    name: 'overflow-x: clip だけ (縦にははみ出す)・overflow-clip-margin・overflow-inline・絶対配置の箱の overflow: hidden',
    h: 360,
    body:
      box('margin:10px;width:120px;height:40px;overflow-x:clip;background:#f0f0d0', '<div style="width:300px;height:100px;background:#c03030"></div>') +
      box('margin:60px 10px 10px 200px;width:80px;height:40px;padding:10px;overflow:clip;overflow-clip-margin:content-box 5px;background:#e0f0f0', '<div style="width:300px;height:100px;background:#3030c0"></div>') +
      box('margin:10px;width:120px;height:20px;overflow-inline:clip;background:#f0e0f0', '<div style="width:300px;height:60px;background:#30a030"></div>') +
      box('position:absolute;left:220px;top:240px;width:100px;height:40px;overflow:hidden;background:#f0f0d0', '<div style="width:300px;height:100px;background:#a0a020"></div>'),
  },
  {
    name: '透視 (親の perspective・perspective-origin と rotateY、perspective() と rotateX、透視の成分を持つ matrix3d): ボックスを画像にして射影する',
    h: 380,
    body:
      box('margin:10px;padding:20px;perspective:300px;perspective-origin:30% 50%;background:#f0f0d0', '<div style="height:60px;transform:rotateY(45deg);background:#3060c0;border:6px solid #202020"></div>') +
      box('margin:10px 40px;height:60px;transform:perspective(250px) rotateX(35deg);background:#c03030;border:6px solid #303030') +
      box('margin:30px 60px;width:200px;height:80px;transform:matrix3d(1,0,0,0.0015,0,1,0,0,0,0,1,0,0,0,0,1);background:#30a030'),
  },
  {
    name: '3D の文脈 (transform-style: preserve-3d) の交わる面: 交わりで切り分けて、奥行きの順に描く',
    h: 300,
    body:
      box('position:absolute;left:40px;top:40px;width:200px;height:200px;perspective:600px', '<div style="position:relative;width:200px;height:200px;transform-style:preserve-3d;transform:rotateX(15deg) rotateY(35deg)"><div style="position:absolute;inset:0;background:#20a020"></div><div style="position:absolute;inset:0;background:#d0a000;transform:rotateY(70deg)"></div></div>') +
      box('position:absolute;left:280px;top:60px;width:100px;height:160px;perspective:400px', '<div style="position:relative;width:100px;height:160px;transform-style:preserve-3d;transform:rotateY(160deg)"><div style="position:absolute;inset:0;background:#c02020;backface-visibility:hidden"></div><div style="position:absolute;inset:0;background:#2040c0;backface-visibility:hidden;transform:rotateY(180deg)"></div></div>'),
  },
  {
    name: 'SVG の光の効果と feConvolveMatrix (図の座標の 2 倍で置く: 差分・核の升目は図の座標の 1 単位。Filter Effects 1 §9.9・§9.10・§9.19)',
    h: 170,
    body: '<svg width="140" height="140" viewBox="0 0 70 70" style="display:block;position:absolute;top:10px;left:10px"><filter id="fs1" filterUnits="userSpaceOnUse" x="0" y="0" width="70" height="70" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="3" result="b"/><feSpecularLighting in="b" surfaceScale="5" specularConstant=".75" specularExponent="20" lighting-color="#bbbbbb" result="s"><fePointLight x="-50" y="-100" z="200"/></feSpecularLighting><feComposite in="s" in2="SourceAlpha" operator="in" result="s2"/><feComposite in="SourceGraphic" in2="s2" operator="arithmetic" k1="0" k2="1" k3="1" k4="0"/></filter><circle cx="35" cy="35" r="22" fill="#c00" filter="url(#fs1)"/></svg><svg width="140" height="140" viewBox="0 0 70 70" style="display:block;position:absolute;top:10px;left:160px"><filter id="fd1" filterUnits="userSpaceOnUse" x="0" y="0" width="70" height="70" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="3" result="b"/><feDiffuseLighting in="b" surfaceScale="4" diffuseConstant="1" lighting-color="#ffffff"><feDistantLight azimuth="45" elevation="35"/></feDiffuseLighting></filter><circle cx="35" cy="35" r="22" fill="#c00" filter="url(#fd1)"/></svg><svg width="140" height="140" viewBox="0 0 70 70" style="display:block;position:absolute;top:10px;left:310px"><filter id="fc1" filterUnits="userSpaceOnUse" x="0" y="0" width="70" height="70" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="3" result="b"/><feConvolveMatrix in="SourceGraphic" order="3" kernelMatrix="1 1 1 1 -7 1 1 1 1" preserveAlpha="true"/></filter><circle cx="35" cy="35" r="22" fill="#c00" filter="url(#fc1)"/></svg>',
  },
);
