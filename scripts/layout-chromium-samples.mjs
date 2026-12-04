/**
 * 組み方を Chromium の描画と比べる見本 (scripts/layout-chromium.mjs が Chromium で箱を測って test/layout-chromium.json に書き、
 * test/layoutChromium.test.ts が Kumiori で組んだ箱と比べる)。表・flex・画像・フォームの部品など、grid (grid-chromium-samples.mjs) と
 * 描画 (paint-chromium-samples.mjs) の外の組み方を確かめる。
 *
 * どの見本も、本文の幅 W px (余白 0) の中に置き、箱は背景の色で見分ける (色は見本の中で重ならないようにする)。字は sans-serif
 * (Kumiori の既定は Arimo。比べるスクリプトは Chromium にも同じ Arimo のファイルを渡す)、字の大きさ 16px・行の高さ 20px。
 * Kumiori の本の既定のスタイル (表の罫線・余白など) と Chromium の既定の違いを入れないように、見本の css で、比べる性質を書く。
 * relative の見本は、位置を最初の色の最初の箱からの位置で比べる
 * inline の見本は、インラインの span の背景の箱を、横の位置と幅だけで比べる (縦の位置と高さは、フォントの内容の高さの取り方で Chromium と違う)。
 * inline が 'vertical' の見本 (縦書き) は、縦の位置と高さだけで比べる
 */

import zlib from 'node:zlib';

export const W = 480;

/** PNG のファイルの data: URL (ih は IHDR の中身、raw は行ごとに先頭のフィルターの種類の 1 バイトを付けた画素) */
function pngFile(ih, raw) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b) => {
    let x = 0xffffffff;
    for (const v of b) x = table[(x ^ v) & 0xff] ^ (x >>> 8);
    return (x ^ 0xffffffff) >>> 0;
  };
  const chunk = (t, d) => {
    const l = Buffer.alloc(4);
    l.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([l, td, c]);
  };
  return `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64')}`;
}

/** 幅 w・高さ h (px) の灰色の PNG の data: URL (画像の大きさを確かめる見本の画像。ファイルを置かずに見本の中に書く) */
function png(w, h) {
  const ih = Buffer.alloc(13);
  ih.writeUInt32BE(w, 0);
  ih.writeUInt32BE(h, 4);
  ih[8] = 8;
  ih[9] = 0;
  const raw = Buffer.alloc((w + 1) * h, 0x80);
  for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  return pngFile(ih, raw);
}

/** 幅 w・高さ h (px) の、不透明度を alpha(x, y) (0〜255) で決めた黒の PNG の data: URL (回り込みの形の画像) */
export function pngAlpha(w, h, alpha) {
  const ih = Buffer.alloc(13);
  ih.writeUInt32BE(w, 0);
  ih.writeUInt32BE(h, 4);
  ih[8] = 8;
  ih[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h, 0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w * 4 + 1) + 1 + x * 4 + 3] = alpha(x, y);
  return pngFile(ih, raw);
}
/** 背景の色 c の画像 (本来の大きさ w × h px) */
const img = (c, w, h, style = '') => `<img src="${png(w, h)}" style="background:${c};${style}">`;

/** 見本の文書 (Kumiori と Chromium の両方で同じ) */
export function sampleHtml(s) {
  return `<!DOCTYPE html><html><head><style>@page { size: ${W * 0.75}pt 2000pt; margin: 0 } body { margin: 0; font-family: sans-serif; font-size: 16px; line-height: 20px } table { margin: 0 } td, th { padding: 0; border: none; font-weight: normal } ${s.css ?? ''}</style></head><body>${s.body}</body></html>`;
}

/** 背景の色 c のブロック (セルの中身の箱を測る) */
const cb = (c, inner = 'x') => `<div style="background:${c}">${inner}</div>`;

export const SAMPLES = [
  { name: '折り返す flex: 表のセルの中の、項目と文字の折り返す容器の min-content は、項目の寄与のいちばん大きいもの (表の列の幅の配り方)', body: `<div><table style="width:210px;border-collapse:separate"><tbody><tr><td style="background:#000301">x xx x</td><td style="background:#000302"><div style="width:115px"></div></td><td style="background:#000303"><div style="display:flex;flex-wrap:wrap;gap:3px"><div style="background:#ce71ea;height:16px;margin:4px;flex:2 1 40px"></div>xx xxx xx</div></td></tr></tbody></table></div>` },
  { name: '表: 罫線を重ねる表の、上の行にセルの無い列の行の境目の線は、半分だけを行の高さに入れる', body: `<div><table style="background:#b119df;border-collapse:collapse"><tbody><tr><td></td></tr><tr><td></td><td style="border:3px solid #222"></td></tr></tbody></table></div>` },
  { name: '表: 罫線を重ねる表の、下の行にセルの無い列の行の境目の線は、半分だけを行の高さに入れる', body: `<div><table style="background:#b119de;border-collapse:collapse"><tbody><tr><td></td><td style="border:3px solid #222"></td></tr><tr><td></td></tr></tbody></table></div>` },
  { name: '折り返す flex: 縦書きの column-reverse の容器は、元の順で行に分け、行の中を逆に並べる', body: `<div><div style="writing-mode:vertical-lr"><div style="width:113px;display:flex;flex-direction:column-reverse;flex-wrap:wrap"><div style="border:6px solid #888;flex:2 1 40px"></div><div style="background:#d8c297;width:94px;height:48px"></div></div></div></div>` },
  { name: '表: 幅を書いた表の余りは、中身の無いセルだけの列に配らない', body: `<div><table style="width:343px;border-collapse:separate"><tbody><tr><td></td><td><div style="background:#9b5532;border:3px solid #888"></div></td><td></td></tr></tbody></table></div>` },
  { name: '表: 行の方向の罫線のある空のセルの列は、中身のある列とみなし、余りを max-content の比で配る', body: `<div><table style="width:343px;border-collapse:separate"><tbody><tr><td><div style="background:#d21f70;padding:7px"></div></td></tr><tr><td></td><td style="border:3px solid #222"><div style="background:#000011;height:3px"></div></td></tr></tbody></table></div>` },
  { name: '表: 罫線をつぶした表の上端で、表の罫線より太い罫線のセルがあっても、ほかのセルの中身は自分の罫線の半分の下から', body: `<div><table style="border:1px solid #444;border-collapse:collapse"><tbody><tr><td><div style="background:#81910d;width:77px;height:49px"></div></td><td style="border:4px solid #222"><div style="background:#000012;height:5px"></div></td></tr></tbody></table></div>` },
  { name: '折り返す flex: flex: 1 1 0 の表の項目の自動の最小の大きさ (表の min-content。中の fr の列の grid の min-content) で、行に分ける', body: `<div style="width:387px"><div style="display:flex;flex-wrap:wrap"><div style="writing-mode:vertical-rl;display:grid;gap:5px"><div style="width:7px"></div><div style="height:29px;margin:5px">xxxx xx x x</div><div style="padding:6px"><div style="width:19px"></div></div><div style="height:10px">xx x x xxx xx</div></div><table style="flex:1 1 0;border-collapse:separate"><tbody><tr><td><div style="padding:10px;display:grid;grid-template-columns:1fr 2fr 1fr"><div style="background:#edd447;width:111px"></div>xxx xx xxx xxxx x</div></td></tr></tbody></table></div></div>` },
  { name: 'flex: 縦に並べる (縦書きの column-reverse) 容器の縮める比は、項目の内容の大きさ (枠を除く) で取る', body: `<div><div style="writing-mode:vertical-lr"><div style="width:113px;display:flex;flex-direction:column-reverse"><div style="border:6px solid #888;flex:2 1 40px"></div><div style="background:#d8c297;width:94px"></div></div></div></div>` },
  { name: '折り返す flex: 表のセルの中の、flex: 2 1 40px の項目の折り返す容器の min-content (表の列の幅の配り方)', body: `<div><table style="width:210px;border-collapse:separate"><tbody><tr><td>x x</td><td><div style="width:115px"></div></td><td><div style="display:flex;flex-wrap:wrap"><div style="background:#ce71ea;flex:2 1 40px">xxx x xxxx x xx xx</div></div></td></tr></tbody></table></div>` },
  { name: '絶対配置の箱: 縦書き (vertical-rl) のブロックの中の、top だけを書いた箱の横の static position (右の端から)', body: `<div><div style="writing-mode:vertical-rl"><div style="background:#9874e5;width:47px;height:26px;position:absolute;top:34px"></div></div></div>` },
  { name: '絶対配置の箱: rtl の流れの、padding のある relative の基準の中の、left だけを書いた幅が auto の箱の使える幅', body: `<div><div style="direction:rtl"><div style="width:118px"><div style="padding:6px;position:relative"><div style="background:#3ba94f;position:absolute;left:37px">xx xx xxxx xxx</div></div></div></div></div>` },
  { name: '絶対配置の箱: 表のセルの中の縦書きのブロックの中の、bottom だけを書いた箱の横の static position', body: `<div><table style="border-collapse:separate"><tbody><tr><td><div style="writing-mode:vertical-lr"><div style="background:#ba5667;width:40px;height:58px;position:absolute;bottom:13px"></div></div></td></tr></tbody></table></div>` },
  { name: '絶対配置の箱: 縦書きの inline-block の中の、bottom だけを書いた箱 (横の static position・縦はページの下から)', body: `<div><div style="writing-mode:vertical-lr"><div style="display:inline-block"><div style="background:#4a9aa6;width:49px;height:40px;position:absolute;bottom:17px"></div></div></div></div>` },
  { name: '折り返す flex: flex-basis が中身の min-content より狭い伸びない項目は、min-content まで広がる (自動の最小の大きさ)', body: `<div style="width:300px"><div style="display:flex;flex-wrap:wrap"><div style="height:10px;flex:0 1 40px;background:#0000ff">xxxxxxxxxxxxxx</div></div></div>` },
  { name: '折り返す flex: 縦に並べる flex の中の、伸ばさない (align-items: center) 折り返す容器の幅は fit-content (項目の和を使える幅で抑えたもの)', body: `<div style="width:288px"><div style="display:flex;flex-direction:column-reverse;align-items:center"><div style="display:flex;flex-wrap:wrap"><div style="width:66px;margin:5px"></div><div style="width:119px"></div><div style="background:#e67151;width:100px;height:20px"></div></div></div></div>` },
  { name: '折り返す flex: 縦書きの grid (gap のある 1 列) の項目と、span 2 の項目の grid を持つ表の項目の、行の分け方 (幅の見積もり)', body: `<div style="width:387px"><div style="display:flex;flex-wrap:wrap"><div style="writing-mode:vertical-rl;display:grid;gap:5px"><div style="width:7px"></div><div style="height:29px;margin:5px">xxxx xx x x</div><div style="padding:6px"><div style="width:19px"></div></div><div style="height:10px">xx x x xxx xx</div></div><table style="border-collapse:separate"><tbody><tr><td><div style="display:grid"><div style="background:#edd447;width:111px;height:9px;grid-column:span 2"></div>xxx xx xxx xxxx x</div></td></tr></tbody></table></div></div>` },
  { name: '折り返す flex: 幅の狭い表のセルの中の、幅を書いた項目の容器の min-content は、書いた幅 (表を広げる)', body: `<div><table style="background:#30db77;width:219px;border-collapse:separate"><tbody><tr><td><div style="display:flex;flex-wrap:wrap"><div style="width:359px"></div></div></td></tr></tbody></table></div>` },
  { name: '絶対配置の箱: 縦書き (vertical-rl) のブロックの中の、位置の指定の無い箱の static position (右の端から)', body: `<div><div style="writing-mode:vertical-rl"><div style="background:#9874e5;width:47px;height:26px;position:absolute"></div></div></div>` },
  { name: '絶対配置の箱: rtl の流れの relative の基準の中の、左右が auto の箱の static position は右の端', body: `<div><div style="direction:rtl"><div style="position:relative"><div style="background:#3ba94f;position:absolute">x</div></div></div></div>` },
  { name: '絶対配置の箱: 表のセルの中の、bottom だけを書いた箱の横の static position', body: `<div><table style="border-collapse:separate"><tbody><tr><td><div style="background:#ba5667;width:40px;height:58px;position:absolute;bottom:13px"></div></td></tr></tbody></table></div>` },
  { name: '絶対配置の箱: inline-block の中の、bottom だけを書いた箱 (横の static position・縦はページの下から)', body: `<div><div style="display:inline-block"><div style="background:#4a9aa6;width:49px;height:40px;position:absolute;bottom:17px"></div></div></div>` },
  { name: '折り返す flex: 横書きの中の縦書きの折り返す容器の高さは、項目の min-height を下回らない (1 行に並ぶ)', body: `<div><div style="writing-mode:vertical-lr;display:flex;flex-wrap:wrap"><div style="background:#3fdb20;min-height:28px"></div><div style="width:111px"></div></div></div>` },
  { name: 'flex: 表のセルの中の flex: 2 1 40px の項目の容器の min-content は、中身の min-content (表の列の幅の配り方)', body: `<div><table style="width:210px;border-collapse:collapse"><tbody><tr><td style="background:#000031">x x</td><td><div style="width:115px"></div></td><td><div style="display:flex"><div style="background:#ce71ea;flex:2 1 40px">xxx x xxxx x xx xx</div></div></td></tr></tbody></table></div>` },
  { name: '折り返す flex: 横書きの中の縦書きのブロックの中の容器の高さは fit-content (伸び縮みする項目の寄与は中身の大きさ) で、行に分ける', body: `<div><div style="writing-mode:vertical-lr"><div style="width:113px;display:flex;flex-wrap:wrap"><div style="flex:2 1 40px"></div><div style="background:#d8c297;height:48px"></div></div></div></div>` },
  { name: 'flex: 幅の狭い表のセルの中の flex の min-content は、幅を書いた項目の書いた幅 (表を広げる)', body: `<div><table style="background:#30db77;width:219px;border-collapse:collapse"><tbody><tr><td><div style="display:flex"><div style="width:359px"></div></div></td></tr></tbody></table></div>` },
  { name: 'flex: 横書きの flex の中の、幅を書いた中身の無い縦書きの flex の項目は、書いた幅より縮む', body: `<div><div style="width:250px;display:flex"><div style="flex:2 1 40px"><div style="height:44px"></div></div><div style="background:#8ceef1;writing-mode:vertical-rl;width:127px;display:flex;flex:1"></div></div></div>` },
  { name: 'flex: 縦に並べる flex の中の、伸ばさない (align-items: center) 横並びの flex の幅は、項目の書いた幅の和 (はみ出す)', body: `<div style="width:288px"><div style="display:flex;flex-direction:column-reverse;align-items:center"><div style="display:flex"><div style="width:66px;margin:5px"></div><div style="width:119px"></div><div style="background:#e67151;width:100px"></div></div></div></div>` },
  { name: '絶対配置の箱: grid の中の縦書きの grid の、伸ばした relative の項目の右の端から置いた箱', body: `<div><div style="display:grid"><div style="writing-mode:vertical-lr;display:grid"><div style="position:relative"><div style="background:#4273c1;width:18px;height:6px;position:absolute;right:11px"></div></div></div></div></div>` },
  { name: '絶対配置の箱: 縦書き (vertical-rl) の inline-block の中の、right だけを書いたページを基準にする箱', body: `<div><div style="writing-mode:vertical-rl"><div style="display:inline-block"><div style="background:#9874e5;width:47px;height:26px;position:absolute;right:9px"></div></div></div></div>` },
  { name: '絶対配置の箱: 縦書き (vertical-lr) の inline-block の中の、right だけを書いたページを基準にする箱', body: `<div><div style="writing-mode:vertical-lr"><div style="display:inline-block"><div style="background:#4a9aa6;width:49px;height:40px;position:absolute;right:54px"></div></div></div></div>` },
  { name: '絶対配置の箱: rtl の流れの、左右が auto の箱の static position は右の端', body: `<div><div style="direction:rtl"><div style="background:#3ba94f;position:absolute">x</div></div></div>` },
  { name: '絶対配置の箱: 表のセルの中の縦書きのブロックの中の、位置の指定の無い箱の static position', body: `<div><table style="border-collapse:collapse"><tbody><tr><td style="padding:6px"><div style="writing-mode:vertical-lr;padding:3px"><div style="background:#ba5667;width:40px;height:58px;position:absolute"></div></div></td></tr></tbody></table></div>` },
  { name: '折り返す flex: 縦書きの grid の項目と、grid を持つ表の項目の行の分け方', body: `<div style="width:387px"><div style="display:flex;flex-wrap:wrap"><div style="writing-mode:vertical-rl;display:grid;gap:5px"><div style="width:7px"></div><div style="height:29px;margin:5px">xxxx xx x x</div><div style="padding:6px"><div style="width:19px"></div></div><div style="height:10px">xx x x xxx xx</div></div><table style="border-collapse:collapse"><tbody><tr><td><div style="display:grid"><div style="background:#edd447;width:111px;height:9px;grid-column:span 2"></div>xxx xx xxx xxxx x</div></td></tr></tbody></table></div></div>` },
  { name: 'grid: 入れ子の grid の中の段組と、列をまたぐ段組の項目があるときの auto の列の幅 (fr の列をまたぐ項目は、中身による最小の寄与を持たない)', body: `<div><div style="display:grid;grid-template-columns:auto 1fr auto"><div style="display:grid;grid-template-columns:minmax(20px, 1fr)"><div style="background:#2b49ce;column-count:3"><div style="width:95px;height:30px"></div></div></div><div style="background:#2b49cf;column-count:3;grid-column:span 3"><div style="width:68px;height:6px"></div></div></div></div>` },
  { name: '絶対配置の箱: relative の flex の項目の中の、right だけを書いた箱の幅は、含むブロックの左の端までで縮める', body: `<div style="display:flex;width:108px"><div style="padding:20px;position:relative;flex:1"><div style="background:#0000c1;position:absolute;right:29px">xx x x x x x x x x x x x x</div></div></div>` },
  // flex の項目の大きさの見積もり (Flexbox 1 §4.5・§9.2・§9.4・§9.7)
  { name: 'flex: 入れ子の flex の容器の min-content (幅を書いた項目の寄与の和) を下回って縮めない', body: `<div style="width:288px"><div style="display:flex"><div style="display:flex"><div style="width:66px;margin:5px"></div><div style="width:119px"></div><div style="background:#e67151;width:100px"></div></div></div></div>` },
  { name: 'flex: 折り返す縦並びの中の grid の flex: 1 の項目', body: `<div style="display:flex"><div style="height:55px"></div><div style="display:flex;flex-direction:column-reverse;flex-wrap:wrap"><div style="background:#ca687e;display:grid;grid-template-columns:77px 79px 1fr;flex:1"></div></div></div>` },
  { name: 'flex: 折り返す縦並びの容器の、容器より広い縦書きの項目 (行の交差軸の大きさ)', body: `<div style="padding:4px;display:flex;flex-direction:column-reverse;flex-wrap:wrap;align-items:center"><div style="writing-mode:vertical-lr"><div style="width:500px"></div><div style="background:#2852ad;width:52px"></div></div></div>` },
  { name: 'flex: 縦書きの項目の flex-shrink の下限 (直交する項目の自動の最小の大きさ)', body: `<div style="width:237px;display:flex"><div style="margin:5px"></div><div style="background:#cd17e2;writing-mode:vertical-rl;width:331px"></div></div>` },
  // 表のセル・grid の項目の中の、片側だけを書いた絶対配置の箱 (CSS 2.1 §10.1 の含むブロック・§10.3.7)
  { name: '絶対配置の箱: セルの中の inline-block の中の、right だけを書いた箱 (含むブロックはページの領域)', body: `<div><table style="border-spacing:0"><tbody><tr><td><div style="display:inline-block"><div style="background:#ba5667;width:40px;height:58px;position:absolute;right:46px"></div></div></td></tr></tbody></table></div>` },
  { name: '絶対配置の箱: relative の grid の項目の中の、left だけを書いた箱の幅は、含むブロックの右の端までで縮める', body: `<div><div style="display:grid;grid-template-columns:108px"><div style="padding:10px;position:relative"><div style="background:#2dccd8;position:absolute;left:59px">xxxx x</div></div></div></div>` },
  // 絶対配置の箱の静的な位置 (CSS 2.1 §10.3.7・§10.6.4)
  { name: '絶対配置の箱: grid の項目の中で、left だけを書いた箱の上の位置は静的な位置', body: `<div><div style="display:grid"><div style="padding:10px"><div style="background:#2dccd8;position:absolute;left:59px">x</div></div></div></div>` },
  { name: '絶対配置の箱: 横書きの行の中の inline-block の中の、静的な位置の箱 (字の行の下)', body: `<div><div style="display:inline-block">x<div style="background:#4a9aa8;width:49px;height:40px;position:absolute"></div></div></div>` },
  { name: '絶対配置の箱: 縦書き (vertical-lr) の行の中の inline-block の中の、静的な位置の箱', body: `<div style="writing-mode:vertical-lr"><div style="display:inline-block">x<div style="background:#4a9aa6;width:49px;height:40px;position:absolute"></div></div></div>` },
  { name: '絶対配置の箱: 縦書き (vertical-rl) の行の中の inline-block の中の、静的な位置の箱', body: `<div style="writing-mode:vertical-rl"><div style="display:inline-block">x<div style="background:#4a9aa7;width:49px;height:40px;position:absolute"></div></div></div>` },
  // 段組の中の、段より広い項目の、折り返す縦並びの flex の揃え (Flexbox 1 §9.4・CSS Multi-column 1 §2)
  { name: '段組の中の折り返す縦並びの flex: 段より広い項目は、段の始めから (center でも)', body: `<div><div style="width:198px;column-count:3"><div style="display:flex;flex-direction:column-reverse;flex-wrap:wrap;align-items:center"><div style="background:#6ebab2;width:87px;height:24px"></div><div style="background:#6ebab3;width:87px;height:24px"></div><div style="background:#6ebab4;width:87px;height:24px"></div></div></div></div>` },
  // 書いた高さ (縦書きは幅) のある表の float: 行を表の高さまで伸ばす (CSS 2.1 §17.5.3)
  { name: '表の float: 書いた高さまで行を伸ばし、セルの中身は行の中で揃える', body: `<div><table style="float:left;height:117px;background:#00ff00;border-spacing:0"><tbody><tr><td><div style="background:#877f1c;border:2px solid #888"></div></td></tr></tbody></table></div>` },
  { name: '表の float: 罫線のある表の書いた高さは罫線を含む', body: `<div><table style="float:left;height:117px;background:#00ff02;border:5px solid #888;border-spacing:0"><tbody><tr><td><div style="background:#877f1e;border:2px solid #888"></div></td></tr></tbody></table><div style="background:#00ff03">after</div></div>` },
  { name: '表の float (縦書き): 書いた幅まで行を伸ばす', body: `<div style="writing-mode:vertical-rl"><table style="float:left;width:117px;background:#00ff01;border-spacing:0"><tbody><tr><td><div style="background:#877f1d;border:2px solid #888"></div></td></tr></tbody></table></div>` },
  // 折り返す flex の、項目の大きさの見積もり (行の分け方・縦並びの列の幅)。Flexbox 1 §9.2 の 3 (仮の主軸の大きさ = max-content)・§9.3 (行に集める)
  { name: '折り返す flex: grid の項目の max-content の幅で行を分ける', body: `<div style="width:349px"><div style="display:flex;flex-wrap:wrap"><div style="width:72px"></div><div style="display:grid;grid-template-columns:1fr minmax(20px, 1fr) 2fr minmax(20px, 1fr);gap:4px"><div style="background:#316e2b;width:54px;height:56px"></div></div></div></div>` },
  { name: '折り返す flex: 字と、flex: 2 1 40px の枠のある項目', body: `<div style="width:301px"><div style="display:flex;flex-wrap:wrap"><div style="width:55px"></div><div style="width:43px"></div>xxxx x xxxx<div style="border:3px solid #444;flex:2 1 40px"><div style="background:#2bccbc;width:117px;height:49px"></div></div></div></div>` },
  { name: '折り返す flex: 容器より広い子を持つ枠のある項目', body: `<div style="width:318px"><div style="display:flex;flex-wrap:wrap"><div style="height:31px"></div><div style="background:#1490b0;border:4px solid #444"><div style="width:318px"></div></div></div></div>` },
  { name: '折り返す flex: 縦書きの項目', body: `<div><div style="width:226px;display:flex;flex-wrap:wrap;gap:9px"><div style="writing-mode:vertical-lr"><div style="width:36px;border:6px solid #888"></div>x<div style="height:19px">xx xx xxxx</div><div style="width:72px;margin:6px"></div></div><div style="background:#ddb263;padding:7px"></div></div></div>` },
  { name: '縦並びの折り返す flex: 列の幅は項目の max-content の幅', body: `<div><div style="width:104px;display:flex;flex-direction:column;flex-wrap:wrap"><div style="background:#e97142"><div style="width:118px;height:54px"></div></div></div></div>` },
  { name: '縦並びの折り返す flex: align-items: center', body: `<div style="width:337px"><div style="display:flex;flex-direction:column;flex-wrap:wrap;align-items:center"><div><div style="background:#7fd79c;width:83px;height:46px"></div></div><div style="width:370px"></div></div></div>` },
  // 幅のある表の auto の列の幅の配り方 (CSS 2.1 §17.5.2.2・CSS Tables 3 §3.9.3)
  { name: '幅のある表: auto の列に幅を配る (中身の幅の広い列と字の列)', body: `<div><table style="width:210px;border-spacing:0"><tbody><tr><td style="padding:0">x x</td><td style="padding:0"><div style="width:115px"></div></td><td style="padding:0"><div style="background:#191b99">xxx x xxxx x xx xx</div></td></tr></tbody></table></div>` },
  {
    name: '罫線を重ねる表: 幅は外周の罫線の外の縁まで (固定の配置・列をまたぐ 1 行目の太い罫線)',
    css: 'body { padding: 0 40px }',
    body: `<table style="table-layout:fixed;width:400px;border-collapse:collapse"><tr><td colspan=3 style="border:16px solid #888">${cb('#c00000')}</td></tr><tr><td style="border:4px solid">${cb('#00c000', 'a')}</td><td style="border:4px solid">${cb('#0000c0', 'b')}</td><td style="border:4px solid">${cb('#c0c000', 'c')}</td></tr></table><div style="background:#c000c0">after</div>`,
  },
  {
    name: '罫線を重ねる表: 幅の決まらない表は、余白の側へはみ出さない',
    css: 'body { padding: 0 30px }',
    body: `<div style="background:#804000">before</div><table style="border-collapse:collapse"><tr><td style="border:20px solid #888">${cb('#c00000', 'a')}</td><td style="border:20px solid #888">${cb('#00c000', 'bbbb')}</td></tr></table><div style="background:#c000c0">after</div>`,
  },
  {
    name: '罫線を重ねる表: 1 つの見出しのセルの左の罫線だけが太い',
    body: `<table style="border-collapse:collapse;width:300px"><tr><th style="border:1px solid;border-left:6px solid">${cb('#c00000', 'h')}</th><th style="border:1px solid">${cb('#00c000', 'i')}</th></tr><tr><td style="border:1px solid">${cb('#0000c0', 'a')}</td><td style="border:1px solid">${cb('#c0c000', 'b')}</td></tr></table>`,
  },
  {
    name: '罫線を重ねる表: 2 行目のほうが太い罫線は、外へはみ出す',
    css: 'body { padding: 0 30px }',
    body: `<table style="border-collapse:collapse;width:200px"><tr><td style="border:2px solid">${cb('#c00000', 'a')}</td></tr><tr><td style="border:12px solid">${cb('#00c000', 'b')}</td></tr></table>`,
  },
  {
    name: '罫線を重ねる表: 表の罫線と中央寄せ',
    body: `<table style="border-collapse:collapse;border:6px solid;width:250px;margin:0 auto"><tr><td style="border:2px solid">${cb('#c00000', 'a')}</td><td style="border:2px solid">${cb('#00c000', 'b')}</td></tr></table>`,
  },
];
SAMPLES.push(
  { name: '表の列の幅: 罫線の無い表の中身の幅', body: `<table style="border-spacing:0"><tr><td>${cb('#c00000', 'a')}</td><td>${cb('#00c000', 'bbbb')}</td></tr></table>` },
  { name: '表の列の幅: 罫線を分ける表の中身の幅', body: `<table style="border-collapse:separate;border-spacing:0"><tr><td style="border:20px solid #888">${cb('#c00000', 'a')}</td><td style="border:20px solid #888">${cb('#00c000', 'bbbb')}</td></tr></table>` },
  { name: '表の列の幅: 罫線を重ねる表の中身の幅 (細い罫線)', body: `<table style="border-collapse:collapse"><tr><td style="border:2px solid #888">${cb('#c00000', 'a')}</td><td style="border:2px solid #888">${cb('#00c000', 'bbbb')}</td></tr></table>` },
);
SAMPLES.push(
  { name: '表の列の幅: 幅のある表の配り方 (罫線なし)', body: `<table style="border-collapse:separate;border-spacing:0;width:300px"><tr><td>${cb('#c00000', 'h')}</td><td>${cb('#00c000', 'i')}</td></tr></table>` },
  { name: '表の列の幅: 幅のある表の配り方 (罫線を重ねる・同じ太さ)', body: `<table style="border-collapse:collapse;width:300px"><tr><td style="border:1px solid">${cb('#c00000', 'h')}</td><td style="border:1px solid">${cb('#00c000', 'i')}</td></tr></table>` },
  { name: '表の列の幅: 幅のある表の配り方 (罫線を重ねる・左だけ太い)', body: `<table style="border-collapse:collapse;width:300px"><tr><td style="border:1px solid;border-left:21px solid">${cb('#c00000', 'h')}</td><td style="border:1px solid">${cb('#00c000', 'i')}</td></tr></table>` },
);
SAMPLES.push(
  { name: '罫線を重ねる表: 表の罫線と幅の決まらない表', css: 'body { padding: 0 20px }', body: `<table style="border-collapse:collapse;border:8px solid #888"><tr><td style="border:2px solid">${cb('#c00000', 'a')}</td><td style="border:4px solid">${cb('#00c000', 'bb')}</td></tr></table><div style="background:#c000c0">after</div>` },
  { name: '罫線を重ねる表: 見出し (caption) の幅は表の外の縁まで', css: 'body { padding: 0 20px }', body: `<table style="border-collapse:collapse;width:300px"><caption style="background:#0000c0">cap</caption><tr><td style="border:10px solid #888">${cb('#c00000', 'a')}</td><td style="border:10px solid #888">${cb('#00c000', 'b')}</td></tr></table>` },
  { name: '罫線を重ねる表: 余白のある表の上下', body: `<div style="background:#804000">before</div><table style="border-collapse:collapse;margin:10px 0"><tr><td style="border:16px solid #888">${cb('#c00000', 'a')}</td></tr></table><div style="background:#c000c0">after</div>` },
);
const fi = (c, w) => `<div style="background:${c};width:${w}px;height:20px"></div>`;
const FC = ['#c00000', '#00c000', '#0000c0', '#c0c000', '#c000c0', '#00c0c0'];
SAMPLES.push(
  { name: 'flex-wrap: 幅の決まった表のセルの中', body: `<table style="border-collapse:separate;border-spacing:0;width:300px"><tr><td style="width:50%"><div style="display:flex;flex-wrap:wrap">${FC.slice(0, 5).map((c) => fi(c, 60)).join('')}</div></td><td><div style="background:#804000">x</div></td></tr></table>` },
  { name: 'flex-wrap: 幅の決まらない float の中 (中身の幅で決まる)', body: `<div style="width:200px"><div style="float:left"><div style="display:flex;flex-wrap:wrap">${FC.slice(0, 5).map((c) => fi(c, 60)).join('')}</div></div></div>` },
  { name: 'flex-wrap: inline-block の中', body: `<div style="width:250px"><span style="display:inline-block;width:70%"><div style="display:flex;flex-wrap:wrap;gap:4px">${FC.slice(0, 5).map((c) => fi(c, 50)).join('')}</div></span></div>` },
);
SAMPLES.push(
  { name: 'flex: min-width: 0 の 2 つの画像を縮める (基準の大きさの比)', css: 'img { max-width: none }', body: `<div style="display:flex;width:200px">${img('#c00000', 200, 50, 'min-width:0')}${img('#00c000', 400, 50, 'min-width:0')}</div>` },
  { name: 'flex: max-width のある min-width: 0 の 2 つの画像', body: `<div style="display:flex;width:200px">${img('#c00000', 200, 50, 'min-width:0;max-width:300px')}${img('#00c000', 400, 50, 'min-width:0;max-width:none')}</div>` },
);
SAMPLES.push(
  { name: 'flex: 容器より広い 2 つの文の項目を縮める', body: `<div style="display:flex;width:200px"><div style="background:#c00000">aaaa aaaa aaaa aaaa aaaa aaaa</div><div style="background:#00c000">bb bb bb bb bb bb bb bb bb bb bb bb bb bb bb bb bb bb</div></div>` },
);
// フォームの部品: 字の大きさ・書体・罫線・内側の余白は、見本で書く (Chromium と Kumiori の既定のスタイルの違いを入れない)
const FORM_CSS = 'input, select, button, textarea { font: inherit; margin: 0; border: 2px solid #000; padding: 1px 3px; box-sizing: border-box; color: #000; appearance: none; border-radius: 0 }';
SAMPLES.push(
  { name: 'input の値の文字', css: FORM_CSS, body: `<div style="width:300px">A<input value="XYZ" style="width:120px;background:#c00000">B</div>` },
  { name: 'input の値と高さ (幅の指定なし・size)', css: FORM_CSS, body: `<div style="width:400px">A<input value="XYZ" size="5" style="background:#c00000">B</div>` },
  { name: 'input の placeholder', css: FORM_CSS, body: `<div style="width:300px"><input placeholder="名前" style="width:120px;background:#c00000"></div>` },
  { name: 'select は選んだ option だけ', css: FORM_CSS, body: `<div style="width:300px">A<select style="background:#c00000"><option>O1</option><option selected>Option2</option></select>B</div>` },
  { name: 'select は selected が無ければ最初の option', css: FORM_CSS, body: `<div style="width:300px">A<select style="background:#c00000;width:100px"><option>First</option><option>Second</option></select>B</div>` },
);

// 表は float に重ならない (CSS 2.1 §9.5): 横に入れば縮めて横に置き、入らなければ float の下へ下げる
const TD = 'td { padding: 1px; border: 0 } table { margin: 0; border-collapse: separate; border-spacing: 2px }';
SAMPLES.push(
  { name: '表は float の横で縮む (幅が auto)', css: TD, body: `<div style="width:300px"><div style="float:left;width:100px;height:60px;background:#c00000"></div><table style="background:#00c000"><tr><td>aaa bbb ccc ddd eee fff ggg hhh</td></tr></table></div>` },
  { name: '幅の決まった表は、float の横に入れば横に置く', css: TD, body: `<div style="width:300px"><div style="float:left;width:100px;height:60px;background:#c00000"></div><table style="width:150px;background:#00c000"><tr><td>x</td></tr></table></div>` },
  { name: '幅の決まった表は、float の横に入らなければ下へ下げる', css: TD, body: `<div style="width:300px"><div style="float:left;width:100px;height:60px;background:#c00000"></div><table style="width:250px;background:#00c000"><tr><td>x</td></tr></table></div>` },
);

// 絶対配置の置換要素 (CSS 2.1 §10.3.8): 文書に直に書いた svg も、img と同じに画像の箱として置く (字下げを掛けない)
const SV = (c, w, h, style) => `<svg width="${w}" height="${h}" style="background:${c};${style}"><rect width="${w}" height="${h}" fill="#888"/></svg>`;
SAMPLES.push(
  { name: '絶対配置の svg (段落の中・字下げのある段落)', body: `<div style="position:relative;width:400px;height:120px;background:#c0c000"><p style="margin:0;text-indent:2em">x ${SV('#c00000', 40, 30, 'position:absolute;left:10px;top:20px')} y</p>${SV('#00c000', 30, 40, 'position:absolute;right:20px;bottom:10px;display:block')}</div>` },
  { name: '絶対配置の svg の viewBox と幅だけの指定', body: `<div style="position:relative;width:400px;height:120px;background:#c0c000"><svg viewBox="0 0 20 10" style="position:absolute;left:30px;top:10px;width:100px;background:#c00000"><rect width="20" height="10" fill="#888"/></svg></div>` },
);
// 幅の決まらない所の flex-wrap: 組むときの幅で行を分ける (Flexbox 1 §9.3)
SAMPLES.push(
  { name: 'flex-wrap: 幅が auto の表のセルの中 (表は容器の幅に収まる)', css: 'td { padding: 0 }', body: `<div style="width:200px"><table style="border-collapse:separate;border-spacing:0"><tr><td><div style="display:flex;flex-wrap:wrap">${FC.slice(0, 5).map((c) => fi(c, 60)).join('')}</div></td></tr></table></div>` },
  { name: 'flex-wrap: 幅が auto の表のセルの中 (隣のセルと分ける)', css: 'td { padding: 0 }', body: `<div style="width:300px"><table style="border-collapse:separate;border-spacing:0;width:100%"><tr><td style="width:100px;background:#808080">x</td><td><div style="display:flex;flex-wrap:wrap">${FC.slice(0, 5).map((c) => fi(c, 60)).join('')}</div></td></tr></table></div>` },
  { name: 'flex-wrap: 幅の決まらない inline-block の中 (max-width)', body: `<div style="width:300px"><span style="display:inline-block;max-width:150px"><div style="display:flex;flex-wrap:wrap">${FC.slice(0, 5).map((c) => fi(c, 60)).join('')}</div></span></div>` },
  { name: 'flex-wrap: 絶対配置の箱 (幅の指定なし) の中', body: `<div style="position:relative;width:200px;height:100px"><div style="position:absolute;left:0;top:0;right:30px"><div style="display:flex;flex-wrap:wrap">${FC.slice(0, 5).map((c) => fi(c, 60)).join('')}</div></div></div>` },
);

// 段組の段の中の、罫線・padding のある段組 (入れ子): 中の段組は、外の段をまたいで分かれ、外の段ごとに段を釣り合わせる (CSS Multi-column 1 §8.1・
// CSS Fragmentation 3 §5.4。外の段組は高さを決め、column-fill: auto で順に埋める)。行ごとに色を変えて、行の位置を比べる
const mcColor = (k) => `#${(0x40 + ((k * 37) % 160)).toString(16)}${(0x30 + ((k * 71) % 190)).toString(16)}${(0x20 + ((k * 53) % 200)).toString(16)}`;
const mcLines = (from, n) => Array.from({ length: n }, (_, k) => `<div style="background:${mcColor(from + k)}">${from + k}</div>`).join('');
SAMPLES.push(
  {
    name: '段組の入れ子: 罫線・padding のある中の段組が、外の段をまたいで分かれる',
    body: `<div style="columns:2;column-gap:20px;height:240px;column-fill:auto">${mcLines(0, 2)}<div style="columns:2;column-gap:10px;padding:6px 0;border-top:2px solid;border-bottom:2px solid">${mcLines(2, 34)}</div>${mcLines(36, 2)}</div>`,
  },
  {
    name: '段組の入れ子: 罫線・padding のある外の段組の中の、padding のある段組',
    body: `<div style="columns:2;column-gap:20px;height:260px;column-fill:auto;padding:4px 0;border:3px solid">${mcLines(50, 3)}<div style="columns:3;column-gap:6px;padding:8px 0">${mcLines(53, 45)}</div></div>`,
  },
);

// 段組の中の break-inside: avoid-page は、段の区切りを避けない (CSS Fragmentation 3 §3.2: avoid-page はページの区切りだけを避ける)。
// avoid は避ける (段の境目にかかるブロックを次の段へ送る)
SAMPLES.push(
  { name: '段組の中の break-inside: avoid-page は、段を区切る', body: `<div style="columns:2;column-gap:20px">${mcLines(100, 7)}<div style="break-inside:avoid-page">${mcLines(107, 6)}</div>${mcLines(113, 9)}</div>` },
  { name: '段組の中の break-inside: avoid は、段を区切らない', body: `<div style="columns:2;column-gap:20px">${mcLines(130, 7)}<div style="break-inside:avoid">${mcLines(137, 6)}</div>${mcLines(143, 9)}</div>` },
  { name: '段組の中の break-after: avoid-page は、段を区切る', body: `<div style="columns:2;column-gap:20px">${mcLines(160, 10)}<div style="break-after:avoid-page;background:#103070">h</div>${mcLines(171, 10)}</div>` },
);

// keep どうしのぶつかり: break-after: avoid の見出しと、後ろの表の行の break-inside: avoid-page (段組の中)。行は同じページの段に分けてよいので、
// 見出しを次の段へ送らずに、見出しの後ろで行を段の区切りで分ける (どちらの指定も守れる。CSS Fragmentation 3 §3.1・§3.2・§4.4)
SAMPLES.push({
  name: '段組の中の break-after: avoid の見出しと、break-inside: avoid-page の表の行',
  css: 'td { padding: 0 }',
  body: `<div style="columns:2;column-gap:20px">${mcLines(200, 7)}<div style="break-after:avoid;background:#204060">head</div><table style="border-collapse:collapse;width:100%"><tr style="break-inside:avoid-page"><td>${mcLines(210, 10)}</td></tr></table>${mcLines(220, 4)}</div>`,
});

// 段 (ページ) の残りに、表の最初の行の 1 行目も入らないとき: 行を次の段へ送り、送った先でも入らない高さなら、そこで行の中を区切る
// (CSS Fragmentation 3 §4.4: 行の中で区切ってよい)。前は送った先で分けずにはみ出した。前の中身が、ブロックのときとリストのとき
SAMPLES.push(
  {
    name: '段の下端近くまで中身があるときの、表の最初の行 (前はブロック)',
    css: 'td { padding: 3px 0 }',
    body: `<div style="columns:3;column-gap:20px;height:240px;column-fill:auto">${mcLines(300, 11)}<table style="border-collapse:collapse;width:100%"><tr><td>${mcLines(311, 20)}</td></tr></table></div>`,
  },
  {
    name: '段の下端近くまで中身があるときの、表の最初の行 (前はリスト)',
    css: 'td { padding: 3px 0 } ul { margin: 0; padding-left: 20px }',
    body: `<div style="columns:3;column-gap:20px;height:240px;column-fill:auto"><ul><li>${mcLines(340, 11)}</li></ul><table style="border-collapse:collapse;width:100%"><tr><td>${mcLines(351, 20)}</td></tr></table></div>`,
  },
);

// text-justify (CSS Text 3 §6.4) と font-size-adjust (CSS Fonts 5 §3.4)。語ごとの span の背景の箱の横の位置と幅で比べる
/** 語ごとに背景の色を変えた span の並び (色の番号は base から) */
const words = (base, list) => list.map((w, k) => `<span style="background:#${(base + k).toString(16).padStart(2, '0')}4080">${w}</span>`).join(' ');
const JUSTIFY_TEXT = ['Lorem', 'ipsum', 'dolor', 'sit', 'amet', 'consectetur', 'adipiscing', 'elit', 'sed', 'do'];
SAMPLES.push(
  {
    name: 'text-justify: inter-word (語の間だけを広げる)',
    css: '',
    inline: true,
    body: `<div style="width:300px;text-align:justify;text-justify:inter-word">${words(0x10, JUSTIFY_TEXT)}</div>`,
  },
  {
    name: 'text-justify: inter-character (字の間も広げる)',
    css: '',
    inline: true,
    body: `<div style="width:300px;text-align:justify;text-justify:inter-character">${words(0x30, JUSTIFY_TEXT)}</div>`,
  },
  {
    name: 'text-justify: none (両端をそろえない)',
    css: '',
    inline: true,
    body: `<div style="width:300px;text-align:justify;text-justify:none">${words(0x50, JUSTIFY_TEXT)}</div>`,
  },
  {
    name: 'font-size-adjust (x の高さの比で字の大きさを変える)',
    css: '',
    inline: true,
    body: `<div style="width:400px">${words(0x70, ['plain'])} <span style="font-size-adjust:0.7">${words(0x78, ['adjusted', 'text'])}</span> <span style="font-size-adjust:ex-height 0.4">${words(0x7c, ['small'])}</span></div>`,
  },
);

// 回り込みの形 (CSS Shapes 1 §6)。float の横の行の、語ごとの span の背景の箱の横の位置と幅で比べる
const SHAPE_TEXT = 'Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua Ut enim ad minim veniam quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur'.split(' ');
/** 語ごとに背景の色を変えた span の並び (色は #a0XXYY。語の番号で変える) */
const shapeWords = (n = SHAPE_TEXT.length) =>
  SHAPE_TEXT.slice(0, n)
    .map((w, k) => `<span style="background:#a0${(k * 3).toString(16).padStart(2, '0')}${(255 - k).toString(16).padStart(2, '0')}">${w}</span>`)
    .join(' ');
SAMPLES.push(
  {
    name: 'shape-outside: circle() (左の float の円に沿って行を始める)',
    css: '',
    inline: true,
    body: `<div style="width:420px;text-align:left"><div style="float:left;width:160px;height:160px;shape-outside:circle(50%)"></div>${shapeWords()}</div>`,
  },
  {
    name: 'shape-outside: polygon() (右の float の三角に沿って行を終える)',
    css: '',
    inline: true,
    body: `<div style="width:420px;text-align:left"><div style="float:right;width:180px;height:200px;shape-outside:polygon(100% 0, 100% 100%, 0 100%)"></div>${shapeWords()}</div>`,
  },
  {
    name: 'shape-outside: ellipse() と shape-margin・margin・content-box',
    css: '',
    inline: true,
    body: `<div style="width:420px;text-align:left"><div style="float:left;width:120px;height:160px;margin:10px 20px 10px 6px;padding:8px;shape-outside:ellipse(45% 50%) content-box;shape-margin:12px"></div>${shapeWords()}</div>`,
  },
  {
    name: 'shape-outside: inset() の round と border-box',
    css: '',
    inline: true,
    body: `<div style="width:420px;text-align:left"><div style="float:left;width:150px;height:150px;border:10px solid #888;margin:0 10px 10px 0;shape-outside:inset(20px 30px 10px 0 round 0 60px 60px 0) border-box"></div>${shapeWords()}</div>`,
  },
  {
    name: 'shape-outside: margin-box と border-radius (角丸の箱に沿う)',
    css: '',
    inline: true,
    body: `<div style="width:420px;text-align:left"><div style="float:left;width:140px;height:140px;margin:12px 0 0 12px;border-radius:0 0 140px 0;shape-outside:margin-box"></div>${shapeWords()}</div>`,
  },
  {
    name: 'shape-outside: 画像の不透明な所 (PNG のアルファ) と shape-image-threshold',
    css: '',
    inline: true,
    body: `<div style="width:420px;text-align:left"><img style="float:left;width:160px;height:160px;shape-outside:url(${pngAlpha(40, 40, (x, y) => Math.max(0, Math.min(255, Math.round(255 * (1 - (x + y) / 40)))))});shape-image-threshold:0.4" src="${pngAlpha(40, 40, () => 0)}">${shapeWords()}</div>`,
  },
  {
    name: 'shape-outside: グラデーションの不透明な所と shape-image-threshold',
    css: '',
    inline: true,
    body: `<div style="width:420px;text-align:left"><div style="float:left;width:200px;height:120px;shape-outside:linear-gradient(to bottom right, black, transparent);shape-image-threshold:0.4"></div>${shapeWords()}</div>`,
  },
  {
    name: 'shape-outside: 縦書きの float の円 (行は上から、形は物理の座標)',
    css: '',
    inline: 'vertical',
    body: `<div style="writing-mode:vertical-rl;height:300px;text-align:left"><div style="float:left;width:120px;height:120px;shape-outside:circle(50% at 50% 50%)"></div>${shapeWords(30)}</div>`,
  },
);

// flex・grid・回り込み・段組の中の絶対配置の箱 (CSS Flexbox 1 §4.1・CSS Grid 2 §9・CSS Position 3 §2.1・CSS Multi-column 1)
SAMPLES.push(
  {
    name: '絶対配置: flex の容器の中の静的な位置 (唯一の項目として justify-content・align-items で揃える)',
    body: '<div style="position:relative;display:flex;justify-content:center;align-items:flex-end;width:300px;height:120px;padding:10px;background:#c0c0c0"><div style="width:40px;height:30px;background:#c00000"></div><div style="position:absolute;width:50px;height:20px;background:#00c000"></div></div><div style="background:#0000c0">after</div>',
  },
  {
    name: '絶対配置: flex の容器を基準にした位置 (right・bottom) と、縦並びの flex の静的な位置',
    body: '<div style="position:relative;display:flex;flex-direction:column;justify-content:center;width:300px;height:120px;background:#c0c0c0"><div style="position:absolute;right:10px;bottom:5px;width:30px;height:30px;background:#c00000"></div><div style="position:absolute;width:60px;height:20px;background:#00c000"></div><div style="width:100px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '絶対配置: grid の容器の中の静的な位置 (唯一の項目として justify-self・align-self で揃える)',
    body: '<div style="position:relative;display:grid;grid-template-columns:100px 100px;justify-items:end;align-items:center;width:300px;height:100px;background:#c0c0c0"><div style="background:#0000c0">a</div><div style="position:absolute;width:50px;height:20px;background:#c00000"></div></div>',
  },
  {
    name: '絶対配置: grid の容器を基準にした、grid-column・grid-row の領域 (CSS Grid 2 §9.1)',
    body: '<div style="position:relative;display:grid;grid-template-columns:100px 150px;grid-template-rows:40px 60px;column-gap:8px;row-gap:6px;padding:10px 12px;width:300px;background:#c0c0c0"><div style="background:#0000c0">a</div><div style="position:absolute;grid-column:2;grid-row:2;top:5px;left:10px;right:20px;bottom:5px;background:#c00000"></div><div style="position:absolute;grid-column:1 / 3;grid-row:1;inset:0;background:#00c000"></div><div style="position:absolute;grid-column:2 / auto;grid-row:auto / 2;top:0;right:0;width:30px;height:20px;background:#c0c000"></div></div>',
  },
  {
    name: '絶対配置: 高さの決まった grid の容器の領域と、justify-content の余り (CSS Grid 2 §9.1)',
    body: '<div style="position:relative;display:grid;grid-template-columns:80px 80px;grid-template-rows:30px 50px;justify-content:center;height:150px;width:300px;background:#c0c0c0"><div style="background:#0000c0">a</div><div style="position:absolute;grid-column:2;grid-row:2;inset:4px;background:#c00000"></div><div style="position:absolute;grid-area:1 / 1 / 3 / 2;left:0;bottom:0;width:20px;height:20px;background:#00c000"></div></div>',
  },
  {
    name: '縦並びの flex: 幅の決まった項目の align-items・align-self (center・flex-end。高さの決まった容器も)',
    body: '<div style="display:flex;flex-direction:column;align-items:center;width:300px;background:#c0c0c0"><div style="width:100px;height:20px;background:#c00000"></div><div style="width:60px;height:20px;align-self:flex-end;background:#00c000"></div></div><div style="display:flex;flex-direction:column;align-items:flex-end;height:80px;width:300px;background:#c0c0c1"><div style="width:100px;height:20px;background:#c00001"></div></div>',
  },
  {
    name: '段組: 中身の無い高さだけの箱を釣り合わせる (段の終わりから始まる箱は次の段へ。高い箱は段をまたいで分ける)',
    body: '<div style="columns:3;column-gap:0;width:300px;background:#c0c0c0"><div style="height:30px;background:#c00000"></div><div style="height:30px;background:#00c000"></div><div style="height:30px;background:#0000c0"></div></div><div style="columns:2;column-gap:0;width:300px;margin-top:10px;background:#c0c0c1"><div style="height:50px;background:#c00001"></div><div style="height:50px;background:#00c001"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 00: row (既定)',
    body: '<div style="writing-mode:vertical-rl;display:flex;width:150px;height:200px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 01: justify-content:center',
    body: '<div style="writing-mode:vertical-rl;display:flex;justify-content:center;width:150px;height:200px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 02: justify-content:space-between',
    body: '<div style="writing-mode:vertical-rl;display:flex;justify-content:space-between;width:150px;height:200px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 03: align-items:center',
    body: '<div style="writing-mode:vertical-rl;display:flex;align-items:center;width:150px;height:200px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 04: align-items:flex-end',
    body: '<div style="writing-mode:vertical-rl;display:flex;align-items:flex-end;width:150px;height:200px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 05: align-items:stretch (幅の無い項目)',
    body: '<div style="writing-mode:vertical-rl;display:flex;width:150px;height:200px;background:#c0c0c0"><div style="height:40px;background:#c00000"></div><div style="height:30px;background:#00c000"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 06: column',
    body: '<div style="writing-mode:vertical-rl;display:flex;flex-direction:column;width:200px;height:150px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 07: column と align-items:center',
    body: '<div style="writing-mode:vertical-rl;display:flex;flex-direction:column;align-items:center;width:200px;height:150px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 08: wrap',
    body: '<div style="writing-mode:vertical-rl;display:flex;flex-wrap:wrap;width:150px;height:70px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 09: gap',
    body: '<div style="writing-mode:vertical-rl;display:flex;gap:10px;width:150px;height:200px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 10: flex-grow',
    body: '<div style="writing-mode:vertical-rl;display:flex;width:150px;height:200px;background:#c0c0c0"><div style="width:30px;height:40px;flex-grow:1;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 11: 幅の指定の無い容器',
    body: '<div style="writing-mode:vertical-rl;display:flex;height:200px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 12: row-reverse',
    body: '<div style="writing-mode:vertical-rl;display:flex;flex-direction:row-reverse;width:150px;height:200px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: '横書きの中の縦書きの flex 13: vertical-lr',
    body: '<div style="writing-mode:vertical-lr;display:flex;width:150px;height:200px;background:#c0c0c0"><div style="width:30px;height:40px;background:#c00000"></div><div style="width:20px;height:30px;background:#00c000"></div><div style="width:40px;height:20px;background:#0000c0"></div></div>',
  },
  {
    name: 'sideways-lr・sideways-rl: 行の中の inline-block と画像は、欧文の基線にそろえる',
    body: '<div style="writing-mode:sideways-lr;height:200px;font:20px/40px sans-serif;background:#c0c0c0">ab<span style="display:inline-block;width:12px;height:16px;background:#c00000"></span>cd</div><div style="writing-mode:sideways-rl;height:200px;font:20px/40px sans-serif;background:#c0c0c1">ab<span style="display:inline-block;width:12px;height:16px;background:#00c000"></span>cd</div>',
  },
  {
    name: '絶対配置: 位置を指定しない回り込みを間に挟む (基準は外の relative の箱。位置の指定の無い向きは回り込みの中の見つけた所)',
    body: '<div style="position:relative;width:300px;height:120px;background:#c0c0c0"><div style="float:left;width:100px;height:60px;margin:10px;background:#0000c0"><div style="height:20px"></div><div style="position:absolute;width:20px;height:10px;right:5px;bottom:5px;background:#c00000"></div><div style="position:absolute;width:20px;height:10px;left:30px;background:#00c000"></div></div></div>',
  },
  {
    name: '絶対配置: 位置を指定しない段組・高さの決まった flex を間に挟む (基準は外の relative の箱)',
    body: '<div style="position:relative;width:300px;height:200px;background:#c0c0c0"><div style="columns:2;column-gap:0;height:60px;background:#0000c0"><div style="height:80px"></div><div style="position:absolute;width:20px;height:10px;right:0;top:0;background:#c00000"></div></div><div style="display:flex;height:50px;margin-top:10px;background:#c0c000"><div style="width:50px;height:20px;background:#00c0c0"></div><div style="position:absolute;width:20px;height:10px;left:5px;bottom:5px;background:#00c000"></div></div></div>',
  },
  {
    name: '絶対配置: 位置を指定しない inline-block・inline-table を間に挟む (基準は外の relative の箱)',
    body: '<div style="position:relative;width:300px;height:100px;background:#c0c0c0">ab <span style="display:inline-block;width:60px;height:30px;background:#0000c0"><span style="position:absolute;width:20px;height:10px;right:10px;top:10px;background:#c00000"></span></span> <span style="display:inline-table;width:60px;height:30px"><span style="display:table-cell"><span style="position:absolute;width:20px;height:10px;left:10px;bottom:10px;background:#00c000"></span></span></span></div>',
  },
  {
    name: 'subgrid: 両方の軸の subgrid の中の項目は、親の列・行に置き、subgrid の padding・border を端の項目の余白にする (CSS Grid 2 §9)',
    body: '<div style="display:grid;grid-template-columns:80px 1fr 60px;grid-template-rows:30px auto;gap:6px;width:300px;background:#c0c0c0"><div style="background:#0000c0">a</div><div style="grid-column:2 / 4;grid-row:1 / 3;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;padding:4px 8px;border:2px solid #000;background:#c0c000"><div style="background:#c00000;height:20px"></div><div style="background:#00c000;grid-row:2;grid-column:1 / 3;height:40px"></div><div style="background:#00c0c0;height:10px"></div></div><div style="background:#c000c0;grid-column:1;grid-row:2;height:25px"></div></div>',
  },
  {
    name: 'subgrid: 行だけの subgrid (カードの見出し・本文・足を、隣のカードと同じ行の高さにそろえる)',
    body: '<div style="display:grid;grid-template-columns:1fr 1fr;grid-template-rows:auto;grid-auto-rows:auto;column-gap:10px;width:300px;background:#c0c0c0"><div style="grid-row:span 3;display:grid;grid-template-rows:subgrid;row-gap:0;background:#c0c000;padding:3px"><div style="background:#c00000;height:15px"></div><div style="background:#00c000;height:50px"></div><div style="background:#0000c0;height:10px"></div></div><div style="grid-row:span 3;display:grid;grid-template-rows:subgrid;background:#c0c0c1;padding:3px"><div style="background:#c00001;height:30px"></div><div style="background:#00c001;height:20px"></div><div style="background:#0000c1;height:12px"></div></div></div>',
  },
  {
    name: 'subgrid: 入れ子の subgrid と、subgrid の線の名前',
    body: '<div style="display:grid;grid-template-columns:repeat(4, 50px);grid-template-rows:20px 20px 20px;width:300px;background:#c0c0c0"><div style="grid-column:1 / 5;grid-row:1 / 4;display:grid;grid-template-columns:subgrid [a] [b] [c] [d] [e];grid-template-rows:subgrid;background:#c0c000"><div style="grid-column:b / d;background:#c00000"></div><div style="grid-column:2 / 5;grid-row:2 / 4;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;padding-left:5px;background:#00c0c0"><div style="grid-column:2;grid-row:2;background:#00c000"></div><div style="background:#0000c0"></div></div></div></div>',
  },
  {
    name: '絶対配置: 位置を指定した回り込みを基準にする (CSS Position 3 §2.1)',
    body: '<div style="width:400px"><div style="float:left;position:relative;width:150px;height:80px;margin:5px;background:#c0c0c0"><div style="position:absolute;right:5px;bottom:5px;width:30px;height:20px;background:#c00000"></div></div><div style="background:#0000c0">text beside the float</div></div>',
  },
  {
    name: '絶対配置: 位置を指定した段組の容器を基準にする (静的な位置は、見つけた段の中)',
    body: '<div style="position:relative;column-count:2;column-gap:20px;width:300px;background:#c0c0c0"><div style="background:#0000c0">aaa</div><div style="background:#00c000">bbb</div><div style="position:absolute;top:0;right:0;width:20px;height:20px;background:#c00000"></div><div style="position:absolute;width:20px;height:20px;background:#c0c000"></div></div>',
  },
  {
    name: '絶対配置: 縦書きの flex の容器を基準にする',
    body: '<div style="height:50px"></div><div style="position:relative;writing-mode:vertical-rl;display:flex;width:200px;height:100px;margin-left:40px;background:#c0c0c0"><div style="position:absolute;bottom:10px;left:10px;width:30px;height:20px;background:#c00000"></div><div style="position:absolute;top:5px;right:15px;width:20px;height:20px;background:#00c000"></div></div>',
  },
  {
    name: '絶対配置: 幅を指定しない縦書きの flex の容器を基準にする (幅は中身で決まる)',
    body: '<div style="height:30px"></div><div style="position:relative;writing-mode:vertical-rl;display:flex;height:100px;margin-left:40px;background:#c0c0c0"><div style="width:60px;background:#0000c0"></div><div style="width:40px;background:#00c0c0"></div><div style="position:absolute;bottom:10px;left:10px;width:30px;height:20px;background:#c00000"></div><div style="position:absolute;top:5px;right:15px;width:20px;height:20px;background:#00c000"></div><div style="position:absolute;width:10px;height:10px;background:#c0c000"></div></div>',
  },
  {
    name: '絶対配置: 幅を指定しない縦書きの grid の容器を基準にする',
    body: '<div style="position:relative;writing-mode:vertical-rl;display:grid;grid-template-columns:50px 30px;height:120px;background:#c0c0c0"><div style="background:#0000c0"></div><div style="background:#00c0c0"></div><div style="position:absolute;left:0;bottom:0;width:20px;height:30px;background:#c00000"></div><div style="position:absolute;inset:5px auto auto 5px;width:10px;height:10px;background:#00c000"></div></div>',
  },
  {
    name: '絶対配置: sideways-rl・sideways-lr の箱を基準にする (sideways-lr の中のブロックの inline の向きの寄せは別の課題なので、inline の大きさを埋める箱だけ)',
    body: '<div style="position:relative;writing-mode:sideways-rl;width:120px;height:100px;background:#c0c0c0"><div style="width:30px;background:#0000c0;height:40px"></div><div style="position:absolute;left:10px;bottom:10px;width:20px;height:20px;background:#c00000"></div><div style="position:absolute;width:10px;height:10px;background:#00c000"></div></div><div style="position:relative;writing-mode:sideways-lr;width:120px;height:100px;background:#c0c0c1"><div style="width:30px;background:#0000c1"></div><div style="position:absolute;right:10px;top:10px;width:20px;height:20px;background:#c00001"></div></div>',
  },
  {
    name: 'subgrid: 親の grid の線の名前と、親の領域の名前を、subgrid の中で使う (CSS Grid 2 §9)',
    body: '<div style="display:grid;grid-template-columns:[a] 50px [b] 60px [c] 70px [d] 40px [e];grid-template-rows:20px 30px;grid-template-areas:\'. x x .\' \'. y y y\';width:300px;background:#c0c0c0"><div style="grid-column:1 / 5;grid-row:1 / 3;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;background:#c0c000"><div style="grid-column:c / e;grid-row:1;background:#c00000"></div><div style="grid-area:y;background:#00c000"></div><div style="grid-column:x;grid-row:1;height:10px;background:#0000c0"></div></div></div>',
  },
  {
    name: 'subgrid: subgrid の column-gap・row-gap (親の間隔との差の半分を、中の境の項目の余白にする)',
    body: '<div style="display:grid;grid-template-columns:repeat(4, 60px);grid-template-rows:30px 30px;column-gap:10px;row-gap:4px;width:300px;background:#c0c0c0"><div style="grid-column:1 / 4;grid-row:1 / 3;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;column-gap:20px;row-gap:12px;background:#c0c000"><div style="background:#c00000"></div><div style="background:#00c000"></div><div style="background:#0000c0"></div><div style="background:#00c0c0"></div><div style="background:#c000c0"></div><div style="background:#c0c0c1"></div></div><div style="background:#800000"></div></div>',
  },
  {
    name: 'subgrid: 縦書きの grid の中の、同じ縦書きの subgrid',
    body: '<div style="writing-mode:vertical-rl;display:grid;grid-template-columns:40px 50px 30px;grid-template-rows:60px 80px;column-gap:6px;height:250px;background:#c0c0c0"><div style="background:#0000c0"></div><div style="grid-column:1 / 4;grid-row:2;display:grid;grid-template-columns:subgrid;padding:4px 8px;border-right:3px solid #000;background:#c0c000"><div style="background:#c00000"></div><div style="background:#00c000;grid-column:3"></div></div></div>',
  },
  {
    name: 'subgrid: 左から右の grid の中の、右から左 (direction: rtl) の subgrid (線の番号を裏返す)',
    body: '<div style="display:grid;grid-template-columns:[a] 40px [b] 60px [c] 80px [d] 50px [e];grid-template-rows:30px;width:300px;background:#c0c0c0"><div style="grid-column:1 / 5;display:grid;grid-template-columns:subgrid;direction:rtl;padding-left:4px;padding-right:10px;background:#c0c000"><div style="background:#c00000"></div><div style="grid-column:3;background:#00c000"></div><div style="grid-column:c / d;grid-row:1;background:#0000c0;height:10px"></div></div></div>',
  },
  {
    name: 'subgrid: 横書きの grid の中の、縦書きの subgrid (subgrid の列は親の行、行は親の列を右から)',
    body: '<div style="display:grid;grid-template-columns:50px 70px 60px;grid-template-rows:30px 40px 25px;column-gap:4px;row-gap:3px;width:300px;background:#c0c0c0"><div style="grid-column:1 / 4;grid-row:1 / 4;writing-mode:vertical-rl;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;padding-top:5px;padding-right:7px;background:#c0c000"><div style="background:#c00000"></div><div style="background:#00c000;grid-column:2;grid-row:3"></div><div style="background:#0000c0;grid-column:3;grid-row:1 / 3"></div></div></div>',
  },
  {
    name: 'subgrid: 縦書きの grid の中の、横書きの subgrid (行だけ。縦書きの grid の、直交する項目の伸ばしは別の課題なので、高さを決めた項目)',
    body: '<div style="writing-mode:vertical-rl;display:grid;grid-template-columns:40px 50px 30px;grid-template-rows:60px 80px;height:200px;background:#c0c0c0"><div style="background:#0000c0"></div><div style="grid-column:1 / 4;grid-row:2;writing-mode:horizontal-tb;display:grid;grid-template-rows:subgrid;padding-top:6px"><div style="background:#c00000;height:15px"></div><div style="background:#00c000;grid-row:3;height:10px"></div></div></div>',
  },
  {
    name: 'grid: 縦書きの grid の、項目の無い行 (block の向きの空き)',
    body: '<div style="writing-mode:vertical-rl;display:grid;grid-template-columns:40px 50px 30px;grid-template-rows:60px 80px 30px;row-gap:5px;height:200px;background:#c0c0c0"><div style="grid-column:1 / 4;grid-row:2;background:#c0c000"></div></div><div style="writing-mode:vertical-lr;display:grid;grid-template-columns:40px;grid-template-rows:20px 30px 25px;height:60px;background:#c0c0c1"><div style="grid-row:2;background:#c0c001"></div></div>',
  },
  {
    name: 'subgrid: position: relative の subgrid (ずらしは subgrid の箱と中の項目に掛かる)',
    body: '<div style="display:grid;grid-template-columns:60px 80px 50px;grid-template-rows:30px 40px;width:300px;background:#c0c0c0"><div style="background:#0000c0"></div><div style="grid-column:2 / 4;grid-row:1 / 3;position:relative;top:6px;left:10px;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;background:#c0c000"><div style="background:#c00000"></div><div style="grid-row:2;grid-column:2;position:relative;left:-5px;background:#00c000"></div></div></div>',
  },
  {
    name: 'subgrid: 位置を指定した subgrid を基準にする絶対配置の箱 (subgrid の線・auto は subgrid の padding の箱)',
    body: '<div style="display:grid;grid-template-columns:60px 80px 50px 40px;grid-template-rows:30px 40px 20px;column-gap:4px;width:300px;background:#c0c0c0"><div style="background:#0000c0"></div><div style="grid-column:2 / 5;grid-row:1 / 4;position:relative;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;margin:3px;border:2px solid #000;padding:5px 7px;background:#c0c000"><div style="background:#c00000"></div><div style="position:absolute;right:4px;bottom:6px;width:20px;height:10px;background:#00c000"></div><div style="position:absolute;grid-column:2 / 3;grid-row:2;inset:0;background:#00c0c0"></div><div style="position:absolute;grid-column:3;top:2px;left:3px;width:10px;height:10px;background:#c000c0"></div></div></div>',
  },
  {
    name: '絶対配置: 行をまたぐ項目のある、位置を指定した grid の容器の、grid-row・grid-column の領域',
    body: '<div style="position:relative;display:grid;grid-template-columns:80px 100px;grid-template-rows:30px 40px;width:300px;background:#c0c0c0"><div style="grid-row:1 / 3;background:#0000c0"></div><div style="position:absolute;grid-column:2;grid-row:2;inset:3px;background:#c00000"></div></div>',
  },
  {
    name: 'subgrid: 行だけの subgrid の、自分の列 (fr と長さ。カードの中を 2 段に分ける)',
    body: '<div style="display:grid;grid-template-columns:1fr 1fr;grid-template-rows:auto auto;column-gap:10px;width:300px;background:#c0c0c0"><div style="grid-row:span 2;display:grid;grid-template-rows:subgrid;grid-template-columns:40px 1fr;column-gap:4px;padding:3px;background:#c0c000"><div style="background:#c00000;height:20px"></div><div style="background:#00c000;height:30px"></div><div style="grid-column:1 / 3;background:#0000c0;height:15px"></div></div><div style="grid-row:span 2;display:grid;grid-template-rows:subgrid;background:#c0c0c1"><div style="background:#c00001;height:45px"></div><div style="background:#00c001;height:10px"></div></div></div>',
  },
  {
    name: 'subgrid: 行だけの subgrid の、自分の列 (auto の列と、暗黙の列)',
    body: '<div style="display:grid;grid-template-columns:auto 1fr;width:300px;background:#c0c0c0"><div style="background:#c000c0;height:10px">ab</div><div style="grid-column:1 / 3;display:grid;grid-template-rows:subgrid;grid-template-columns:auto auto;justify-content:start;background:#c0c000"><div style="background:#c00000">abc</div><div style="background:#00c000">defgh</div><div style="background:#0000c0">ij</div></div></div>',
  },
  {
    name: 'subgrid: 列だけの subgrid の、自分の行 (2 つ以上。列は親の列、行は subgrid の中で積む)',
    body: '<div style="display:grid;grid-template-columns:60px 1fr 80px;column-gap:6px;width:300px;background:#c0c0c0"><div style="background:#0000c0;height:20px"></div><div style="grid-column:1 / 4;display:grid;grid-template-columns:subgrid;grid-template-rows:auto 30px auto;row-gap:4px;padding:3px 5px;background:#c0c000"><div style="background:#c00000;height:15px"></div><div style="grid-column:2 / 4;background:#00c000"></div><div style="grid-row:3;grid-column:3;background:#00c0c0;height:12px"></div><div style="grid-row:2;background:#c000c0"></div></div></div>',
  },
  {
    name: 'grid: 縦書きの grid の中の、直交する (横書きの) 項目を、行の向きに伸ばす',
    body: '<div style="writing-mode:vertical-rl;display:grid;grid-template-columns:40px 50px 30px;grid-template-rows:60px 80px;height:200px;background:#c0c0c0"><div style="background:#0000c0"></div><div style="grid-column:1 / 4;grid-row:2;writing-mode:horizontal-tb;background:#c0c000"></div><div style="grid-column:2;grid-row:1;writing-mode:horizontal-tb;background:#c00000">ab</div></div>',
  },
  {
    name: 'subgrid: 親より狭い subgrid の row-gap (伸ばす中身の無い項目は、負の余白の分だけ高くなる)',
    body: '<div style="display:grid;grid-template-columns:repeat(4, 60px);grid-template-rows:30px 30px;column-gap:10px;row-gap:8px;width:300px;background:#c0c0c0"><div style="grid-column:1 / 4;grid-row:1 / 3;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;column-gap:4px;row-gap:0;background:#c0c000"><div style="background:#c00000"></div><div style="background:#00c000"></div><div style="background:#0000c0"></div><div style="background:#00c0c0"></div><div style="background:#c000c0"></div><div style="background:#c0c0c1"></div></div><div style="background:#800000"></div></div>',
  },
  { name: '縦書きの rtl のブロックの、inline の大きさの決まった子は、行の始め (下) に寄せる (CSS 2.1 §10.3.3)', body: '<div style="writing-mode:vertical-lr;direction:rtl;width:120px;height:100px;background:#c0c0c0"><div style="width:30px;height:40px;background:#0000c0"></div><div style="width:20px;background:#c00000">ab</div></div>' },
  { name: 'sideways-lr のブロックの子の寄せと、絶対配置の箱の静的な位置 (行の始めは下。CSS Writing Modes 4 §3.2)', body: '<div style="writing-mode:sideways-lr;width:120px;height:100px;background:#c0c0c0"><div style="width:30px;height:40px;background:#0000c0"></div><div style="width:20px;background:#c00000">ab</div><div style="position:relative;width:20px;height:30px;background:#00c000"><div style="position:absolute;width:5px;height:5px;background:#c0c000"></div></div></div>' },
  {
    name: 'subgrid: 自分の行・自分の列の線で指定した、subgrid の中の絶対配置の箱',
    body: '<div style="display:grid;grid-template-columns:60px 1fr 80px;column-gap:6px;width:300px;background:#c0c0c0"><div style="grid-column:1 / 4;position:relative;display:grid;grid-template-columns:subgrid;grid-template-rows:20px 30px;padding:3px;background:#c0c000"><div style="background:#c00000"></div><div style="position:absolute;grid-column:2;grid-row:2;inset:2px;background:#00c000"></div></div></div><div style="display:grid;grid-template-columns:1fr 1fr;grid-template-rows:auto auto;width:300px;background:#c0c0c1"><div style="grid-row:span 2;position:relative;display:grid;grid-template-rows:subgrid;grid-template-columns:40px 1fr 30px;column-gap:4px;padding:3px;background:#c0c001"><div style="height:20px;background:#c00001"></div><div style="grid-row:span 2;height:30px;background:#00c001"></div><div style="position:absolute;grid-column:2 / 3;grid-row:1;top:0;bottom:0;left:2px;right:2px;background:#0000c1"></div><div style="position:absolute;grid-column:3;top:5px;width:5px;height:5px;background:#c000c1"></div></div></div>',
  },
  {
    name: 'subgrid: 項目の無い端の行・列にも、subgrid の padding・border を数える (CSS Grid 2 §9 の subgrid-edge-placeholders)',
    body: '<div style="display:grid;grid-template-columns:auto auto 40px;grid-template-rows:24px auto;justify-content:start;width:300px;background:#c0c0c0"><div style="grid-column:1 / 3;grid-row:1 / 3;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;padding:4px 9px 6px 3px;border-bottom:2px solid #000;background:#c0c000"><div style="background:#c00000;height:20px;width:30px"></div></div><div style="grid-column:3;grid-row:2;background:#0000c0;height:5px"></div><div style="grid-column:3;grid-row:1;background:#00c000;height:12px"></div></div>',
  },
  {
    name: 'subgrid: 項目の無い始めの側の行・列にも、subgrid の padding・border を数える (CSS Grid 2 §9 の subgrid-edge-placeholders)',
    body: '<div style="display:grid;grid-template-columns:auto auto 40px;grid-template-rows:auto 24px;justify-content:start;width:300px;background:#c0c0c0"><div style="grid-column:1 / 3;grid-row:1 / 3;display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;padding:7px 4px 4px 10px;border-top:3px solid #000;background:#c0c000"><div style="grid-column:2;grid-row:2;background:#c00000;height:20px;width:30px"></div></div><div style="grid-column:3;grid-row:1;background:#0000c0;height:5px"></div></div>',
  },
  { name: '書字方向: 横書きの中の、中身の無い縦書きのブロックの高さは、枠の太さだけ (CSS Writing Modes 3 §7.3 の fit-content)', body: '<div style="writing-mode:vertical-rl;border:2px solid #888;background:#c00000"></div><div style="background:#00c000">after</div>' },
  {
    name: 'inline-block の vertical-align: top・bottom は、行の箱の上端・下端に揃える (CSS 2.1 §10.8.1)',
    css: 'div { line-height: 40px }',
    body: '<div><span style="display:inline-block;vertical-align:top;width:120px;height:10px;background:#c00000"></span>x<span style="display:inline-block;vertical-align:bottom;width:50px;height:10px;background:#00c000"></span></div>',
  },
  { name: '中身の無いブロックの左右の padding は、float の中身の幅に入る (CSS Sizing 3 §5.1)', body: '<div style="float:left"><div style="padding:5px;background:#c00000"></div></div>' },
  { name: 'flex の項目は独立した整形文脈: 中身の無い項目の上下の margin は重ならない (Flexbox 1 §4)', body: '<div style="display:flex;background:#c00000"><div style="margin:9px"></div></div><div style="background:#00c000">after</div>' },
  {
    name: '縦に並べる flex の交差軸の揃え: flex-start は中身の幅、rtl の flex-end は左、center は中身の幅で中央 (Flexbox 1 §9.4・§2.1)',
    body: '<div style="display:flex;flex-direction:column;align-items:flex-start"><div style="background:#c00000">x</div></div><div style="direction:rtl;display:flex;flex-direction:column;align-items:flex-end"><div style="background:#00c000;width:25px;height:43px"></div></div><div style="display:flex;flex-direction:column;align-items:center"><div style="background:#0000c0">xx</div></div>',
  },
  { name: 'grid: 最小が決まった長さの fr の列 (minmax(20px, 1fr)) は、項目の幅まで広げない (CSS Grid 2 §11.5 の 4)', body: '<div style="width:157px;display:grid;grid-template-columns:minmax(20px, 1fr) 2fr"><div style="width:77px;background:#c00000;height:5px"></div><div style="background:#00c000;height:39px"></div></div>' },
  { name: '書字方向: 大きさの決まった箱だけを持つ縦書きのブロックの高さは、その箱の高さ (CSS Writing Modes 3 §7.3 の fit-content)', body: '<div style="background:#c00000;writing-mode:vertical-rl"><div style="width:37px;height:28px"></div></div>' },
  { name: '書字方向: 右から左の包含ブロックの中の、縦書きのブロックは右の端に寄せる (CSS 2.1 §10.3.3)', body: '<div style="direction:rtl"><div style="writing-mode:vertical-lr"><div style="background:#c00000;width:111px;height:29px"></div></div></div>' },
  { name: '縦に並べる flex の容器は独立した整形文脈: 中身の無い項目の margin は、容器の外へ重ならない (Flexbox 1 §3)', body: '<div style="background:#c00000;display:flex;flex-direction:column"><div style="margin:9px"></div></div>' },
  {
    name: '中身の幅: 幅を書いた空のブロック・padding だけの空のブロックも、float・inline-block・flex の項目の幅に数える (CSS Sizing 3 §5.1)',
    body: '<div style="float:left;background:#c00000"><div style="width:119px"></div></div><div style="clear:both"></div><div style="display:inline-block;background:#00c000"><div style="width:60px"></div></div><div style="display:flex"><div style="background:#0000c0"><div style="width:80px;height:0"></div><div style="padding-left:20px"></div></div><div style="background:#c0c000;padding:6px"></div></div>',
  },
  {
    name: '表: 罫線を重ねる表の 1 行目の、罫線の無いセルも、辺のいちばん太い罫線の半分の内側から始まる (CSS 2.1 §17.6.2)',
    body: '<table style="border-collapse:collapse"><tr><td style="border:4px solid #222"></td><td><div style="background:#c00000;width:100px;height:57px"></div></td></tr></table>',
  },
  { name: '表: 行の無い表の高さに、border-spacing を足さない (CSS Tables 3)', body: '<div style="background:#c00000"><table style="padding:6px;border-collapse:separate"></table></div>' },
  {
    name: '中身の幅: 段組の中身の幅は、段の数 × 段の中身の幅 + 段の間 (CSS Multi-column 1)',
    body: '<div style="float:left;background:#c00000"><div style="column-count:2">xx</div></div><div style="clear:both"></div><div style="display:inline-block;background:#00c000"><div style="column-count:3;column-gap:5px">xx yy</div></div>',
  },
  {
    name: 'flex の中身の幅: 縮められる項目の寄与は、flex-basis より狭い中身の幅か、書いた width (Flexbox 1 §9.9.1)',
    body: '<div style="float:left"><div style="background:#c00000;display:flex"><div style="margin:4px;flex:2 1 40px"></div></div></div><div style="clear:both"></div><div style="float:left"><div style="background:#00c000;display:flex"><div style="flex:0 1 100px">xx</div></div></div><div style="float:left"><div style="background:#0000c0;display:flex"><div style="flex:1 1 10px;width:80px">xx</div></div></div>',
  },
  {
    name: '行の高さ: vertical-align: top の高い箱と bottom の箱のある行は、高い箱の高さ (CSS 2.1 §10.8)',
    body: '<div style="line-height:0"><div style="background:#c00000;padding:1px;display:inline-block;vertical-align:bottom"></div><div style="height:16px;display:inline-block;vertical-align:top"></div></div>',
  },
  {
    name: '書字方向: 直交する箱の中の float は箱の中に置き、行の向きの大きさに数える (CSS Writing Modes 3 §7.3・CSS 2.1 §9.4.1)',
    body: '<div style="border:3px solid #444;writing-mode:vertical-lr"><div style="background:#c00000;width:43px;height:49px;float:right"></div></div><div style="background:#00c000;padding:3px;writing-mode:vertical-lr"><div style="float:left;width:32px"></div></div>',
  },
  {
    name: '書字方向: 横書きの中の、width を書いた縦書きの flex・grid の行の向きの大きさは fit-content (CSS Writing Modes 3 §7.3)',
    body: '<div style="background:#c00000;writing-mode:vertical-lr;width:100px;display:grid;grid-template-columns:32px 20px"><div>x</div></div><div style="background:#00c000;writing-mode:vertical-lr;width:100px;display:flex"><div>xx</div></div>',
  },
  {
    name: 'flex: 高さの決まらない縦に並べる flex の項目は、flex-basis を下限にし、中身の高さを下回らない (Flexbox 1 §4.5・§9.2)',
    body: '<div style="display:flex;flex-direction:column"><div style="background:#c00000;flex:1 1 40px">x</div><div style="background:#00c000;flex:1 1 0">y<br>z<br>w</div></div>',
  },
  { name: '絶対配置: 中身の無い箱の shrink-to-fit の幅は、枠と余白だけ (CSS 2.1 §10.3.7)', body: '<div style="background:#c00000;border:4px solid #888;position:absolute"></div>' },
  {
    name: 'flex: 伸ばした項目の中の flex の容器は、伸ばした高さで組み、align-items で揃える (Flexbox 1 §9.4 の 11・§9.8)',
    body: '<div style="display:grid;grid-template-columns:100px 100px"><div style="height:43px"></div><div style="display:flex;align-items:center"><div style="background:#c00000;height:18px;width:10px"></div></div></div><div style="display:flex"><div style="height:43px;width:10px"></div><div style="display:flex;align-items:flex-end"><div style="background:#00c000;height:18px;width:10px"></div></div></div>',
  },
  {
    name: 'flex: flex の項目には float が効かず、display: inline-block の項目はブロックにする (Flexbox 1 §3・CSS Display 3 §2.7)',
    body: '<div style="display:flex;flex-direction:column"><div style="margin:7px;float:right"></div><div style="background:#c00000;padding:8px"></div></div><div style="display:flex"><div style="background:#00c000;border:2px solid #444;display:inline-block"></div></div>',
  },
  {
    name: '中身の幅: 枠のあるブロックの中の float、高さの重なる 2 つの float (CSS Sizing 3 §5.1・CSS 2.1 §9.5.1)',
    body: '<div style="float:left"><div style="background:#c00000;border:3px solid #444"><div style="width:150px;height:5px;float:left"></div></div></div><div style="clear:both"></div><div style="display:inline-block"><div style="background:#00c000;padding:1px;float:right"></div><div style="float:left;width:89px;height:3px"></div></div>',
  },
  {
    name: '表: 幅を決めた自動の配置の表の float は、余りを列の中身の幅の比で配る (CSS 2.1 §17.5.2.2)',
    body: '<table style="float:right;width:123px;border-spacing:0"><tbody><tr><td></td><td><div style="background:#c00000;border:6px solid #888"></div></td></tr></tbody></table>',
  },
  { name: '書字方向: flex の項目の、大きさの決まった箱だけを持つ縦書きの箱 (CSS Writing Modes 3 §7.3)', body: '<div style="display:flex"><div style="background:#c00000;writing-mode:vertical-rl"><div style="width:60px;height:27px"></div></div></div>' },
  {
    name: '表: 罫線をつぶす表には padding が無い (CSS 2.1 §17.6.2)',
    body: '<div style="background:#c00000"><table style="padding:6px;border-collapse:collapse"><tbody><tr><td style="background:#00c000;padding:0">x</td></tr></tbody></table></div>',
  },
  { name: '表: 行の無い空の表には、セルの間隔を数えない (CSS 2.1 §17.6.1)', body: '<div><table style="background:#c00000;border:5px solid #444;border-collapse:separate;border-spacing:10px"></table></div>' },
  {
    name: 'flex: 縦に並べる flex の容器より広い項目の align-items: flex-end・center は、揃えた位置を保って始めの側へもはみ出す (CSS Box Alignment 3 §4.4)',
    body: '<div style="width:104px;display:flex;flex-direction:column;align-items:flex-end"><div style="background:#c00000;width:118px;height:54px"></div></div><div style="width:104px;display:flex;flex-direction:column;align-items:center;margin-left:40px"><div style="background:#00c000;width:118px;height:20px"></div></div>',
  },
  {
    name: '段組: 中身の幅は、段の数 × 段の中身の幅 + 段の間。段の中の、幅を書いた箱はその幅で数える (CSS Multi-column 1 §3.4)',
    body: '<div style="display:flex"><div style="background:#c00000;column-count:3"><div style="width:22px;border:6px solid #888"></div></div></div>',
  },
  {
    name: 'grid: 項目の無い grid の列は、決まった大きさ・minmax() の最小の大きさ・fr で決まる (CSS Grid 1 §11.7.1)',
    body: '<div style="display:flex"><div style="min-height:40px"></div><div style="background:#c00000;display:grid;grid-template-columns:1fr minmax(20px, 1fr) 2fr minmax(20px, 1fr)"></div></div><div style="display:flex"><div style="display:grid;grid-template-columns:minmax(20px, 1fr) auto minmax(20px, 1fr)"></div><div style="background:#00c000;border:4px solid #888"></div></div>',
  },
  {
    name: 'flex: 伸ばす項目 (flex: 1) も、自動の最小の大きさ (中身の min-content) より狭くしない (Flexbox 1 §4.5・§9.7 の 4)',
    body: '<div style="width:212px"><div style="display:flex"><div style="flex:1;background:#c00000">xxxxxxxxxxx</div><div style="background:#00c000;flex:2 1 40px">x</div></div><div style="display:flex"><div style="flex:1;background:#0000c0"><div style="width:54px;padding:5px"></div></div><div style="background:#c0c000;flex:2 1 40px">x</div></div></div>',
  },
  {
    name: 'flex: 高さの決まらない縦に並べる flex の百分率の flex-basis (flex: 1) は content。書いた高さは使わない (Flexbox 1 §7.2.3・§9.2 の 3 の E)',
    body: '<div style="display:flex;flex-direction:column"><div style="background:#c00000;height:5px;flex:1">x</div></div>',
  },
  {
    name: 'flex: justify-content: center の入りきらない項目は、両側へはみ出す。space-around は始めにそろえる (CSS Box Alignment 3 §4.4・§5.3)',
    body: '<div style="width:64px;display:flex;justify-content:center"><div style="background:#c00000;flex:0 0 auto;width:120px">x</div></div><div style="width:64px;display:flex;justify-content:space-around"><div style="background:#00c000;flex:0 0 auto;width:120px">x</div></div>',
  },
  { name: 'inline-block: min-height は高さの下限 (CSS 2.1 §10.7)', body: '<div style="background:#c00000"><div style="min-height:81px;display:inline-block;background:#00c000;width:20px">x</div></div>' },
  {
    name: 'flex: 中身の幅を測るとき、折り返す flex の項目の寄与は、項目の中身の幅 (Flexbox 1 §9.9.1)',
    body: '<table style="border-spacing:0"><tbody><tr><td><div style="display:flex;flex-wrap:wrap"><div style="background:#c00000;flex:1 1 0">x</div></div></td></tr></tbody></table><table style="border-spacing:0"><tbody><tr><td><div style="background:#00c000;display:flex;flex-wrap:wrap"><div style="margin:4px;flex:2 1 40px"></div></div></td></tr></tbody></table>',
  },
  {
    name: '書字方向: 横書きの中の、中身の行の長さが 0 の縦書きの箱の高さは 0 (fit-content。CSS Writing Modes 3 §7.3.2)',
    body: '<div style="background:#c00000"><div style="height:36px"></div><div style="writing-mode:vertical-rl"><div></div></div></div>',
  },
  {
    name: '書字方向: 縦に並べる flex の、縦書きの伸ばす項目は、容器の幅いっぱい (Flexbox 1 §9.4 の 11)',
    body: '<div style="display:flex;flex-direction:column"><div style="background:#c00000;border:3px solid #444;writing-mode:vertical-lr"></div><div style="writing-mode:vertical-rl"><div style="background:#00c000;width:60px;height:27px"></div></div></div>',
  },
  {
    name: 'flex: justify-content: space-between の行の中身の幅に、項目の間の gap を数える (CSS Box Alignment 3 §8)',
    body: '<div style="writing-mode:vertical-lr;width:294px"><div style="display:grid;grid-template-columns:auto auto"><div style="background:#c00000;padding:10px;display:flex;justify-content:space-between;gap:8px"><div style="width:51px;height:60px;flex:0 0 auto"></div><div style="background:#00c000;width:68px;height:34px;flex:0 0 auto"></div></div></div></div>',
  },
  {
    name: '書字方向: 横書きの中の縦書きの段組の高さは fit-content (段の数 × 段の中身の大きさ + 段の間。CSS Writing Modes 3 §7.3.2)',
    body: '<div style="background:#c00000"><div style="writing-mode:vertical-rl;column-count:3"></div></div><div style="background:#00c000;margin-top:10px"><div style="writing-mode:vertical-lr;column-count:2"></div></div>',
  },
  {
    name: 'flex: 縦に並べる flex の、背景・枠の無い項目も、align-items で箱ごと寄せる (Flexbox 1 §8.3・§9.4 の 11)',
    body: '<div style="display:flex;flex-direction:column;align-items:flex-end"><div><div style="background:#c00000;width:60px;height:27px"></div></div></div><div style="display:flex;flex-direction:column;align-items:center"><div><div style="background:#00c000;width:40px;height:10px"></div></div></div>',
  },
  {
    name: '書字方向: 横書きの中の、width を書いた縦書きの箱は、親より広くても書いた幅 (CSS 2.1 §10.3.3・CSS Writing Modes 3 §7.3)',
    body: '<div style="width:260px"><div style="background:#c00000;border:3px solid #444;writing-mode:vertical-lr;width:339px"></div></div>',
  },
  {
    name: 'flex: flex の中の flex の min-content は、width を書いた項目の幅の和を下回らない (CSS Sizing 3 §5.1・Flexbox 1 §9.9.1)',
    body: '<div style="width:250px;display:flex"><div style="display:flex;background:#c00000"><div style="width:38px;height:5px"></div><div style="width:119px;height:5px;background:#00c000"></div></div><div style="background:#0000c0;width:95px;padding:6px"></div></div>',
  },
  {
    name: 'grid: 縦書きの段組の項目も、grid の容器の行の向きに伸ばす (CSS Grid 1 §6.2・CSS Writing Modes 3 §7.3)',
    body: '<div style="display:grid"><div style="background:#c00000;writing-mode:vertical-rl;column-count:2"></div></div>',
  },
  {
    name: '書字方向: 縦書きの流れの、独立した整形文脈の箱 (flow-root) は、float に重ならない (CSS 2.1 §9.5・CSS Writing Modes 3 §7.1)',
    body: '<div style="writing-mode:vertical-rl;height:200px"><div style="float:left;width:30px;height:50px;background:#c00000"></div><div style="display:flow-root;background:#00c000">あいう</div></div>',
  },
  {
    name: '書字方向: 縦に並べる flex で伸ばした縦書きの flex の容器は、伸ばした大きさで align-items を当てる (Flexbox 1 §9.4 の 11・§9.8)',
    body: '<div style="display:flex;flex-direction:column-reverse"><div style="writing-mode:vertical-lr;display:flex;align-items:flex-end"><div style="background:#c00000;width:92px;height:10px"></div></div></div>',
  },
  {
    name: 'flex: float だけを持つ項目も、行の高さまで伸ばす (Flexbox 1 §9.4 の 11)',
    body: '<div style="display:flex"><div style="height:30px"></div><div style="background:#c00000"><div style="width:40px;height:10px;float:left;background:#00c000"></div></div></div>',
  },
  {
    name: '絶対配置: flex・grid の項目の中の、位置を書かない箱は、項目の padding の内側の static position (CSS 2.1 §10.3.7・§10.6.4)',
    body: '<div style="display:flex"><div style="padding:10px"><div style="background:#c00000;position:absolute">x</div></div></div><div style="display:grid;margin-top:40px"><div style="padding:10px"><div style="background:#00c000;position:absolute">x</div></div></div>',
  },
  {
    name: '書字方向: 横書きの中の縦書きの箱は float に重ならない。横に入れば横に、入らなければ下に (CSS 2.1 §9.5・CSS Writing Modes 3 §7.3)',
    body: '<div style="width:300px"><div style="float:left;width:100px;height:30px;background:#c00000"></div><div style="writing-mode:vertical-lr"><div style="background:#00c000;width:50px;height:34px"></div></div></div><div style="clear:both"></div><div><div style="width:399px;float:right"><div style="height:30px"></div></div><div style="writing-mode:vertical-lr"><div style="background:#0000c0;width:99px;height:34px"></div></div></div>',
  },
  {
    name: '書字方向: 縦書きの表の width は block の向きの大きさで、行の向きの大きさ (高さ) は中身で決まる (CSS Writing Modes 3 §6.2・CSS 2.1 §17.5.2)',
    body: '<div style="width:207px"><table style="writing-mode:vertical-lr;width:150px;background:#c00000;border-collapse:collapse"><tr><td style="padding:0">xx</td></tr></table></div>',
  },
  {
    name: '書字方向: 縦書きの中の、width (block の向きの大きさ) を書いた grid の容器の高さは、中身で決まる (CSS Writing Modes 3 §7.3・CSS Sizing 3 §5.1)',
    body: '<div style="width:300px"><div style="writing-mode:vertical-lr;background:#c00000"><div style="width:120px;display:grid;background:#00c000">xx</div></div></div>',
  },
  {
    name: 'grid: 高さを書いた grid・flex の容器の項目も、書いた幅のまま。justify-items で寄せる (CSS Grid 1 §10.3・§6.2)',
    body: '<div style="display:grid"><div style="display:grid;width:100px;height:50px;background:#c00000"></div></div><div style="display:grid;justify-items:center"><div style="display:flex;width:100px;height:50px;background:#00c000"></div></div>',
  },
  {
    name: '書字方向: grid・flex の項目の、width を書いた縦書きの grid の容器の高さは fit-content (CSS Writing Modes 3 §7.3・CSS Grid 1 §11)',
    body: '<div style="display:grid"><div style="background:#c00000;writing-mode:vertical-lr;width:200px;display:grid;grid-template-columns:32px minmax(20px, 1fr) auto"></div></div><div style="display:flex"><div style="background:#00c000;writing-mode:vertical-lr;width:150px;display:grid;grid-template-columns:32px 1fr"></div></div>',
  },
  {
    name: '書字方向: width を書いた縦書きの grid の auto の行は、容器の幅まで伸びる (CSS Grid 1 §11.8・CSS Writing Modes 3 §7.3)',
    body: '<div style="writing-mode:vertical-rl;width:167px;display:grid"><div style="background:#c00000"><div style="height:43px"></div></div></div>',
  },
  {
    name: 'float: 中身の幅は、float と、その横の新しいブロック整形文脈の箱を並べた幅。幅が auto の箱は、狭い空きでも横に置く (CSS 2.1 §9.5・CSS Sizing 3 §5.1)',
    body: '<div style="float:left;background:#0000c0"><div style="padding:8px;float:left;background:#c00000"></div><div style="display:flow-root;background:#00c000"><div style="padding:4px"></div></div></div><div style="clear:both;writing-mode:vertical-rl"><div style="padding:8px;float:left;background:#c0c000"></div><div style="display:grid;background:#00c0c0"><div style="padding:4px"></div></div></div>',
  },
  {
    name: 'flex: 高さの決まらない、折り返す縦並びの flex の列は、容器より広い項目の幅まで広がり、伸ばす項目もその幅 (Flexbox 1 §9.4 の 8・11・15)',
    body: '<div style="width:73px;display:flex;flex-direction:column;flex-wrap:wrap"><div style="width:104px;height:5px"></div><div style="background:#c00000">x</div></div>',
  },
  {
    name: 'flex: row-reverse の折り返しは、元の順で行に分け、行の中を逆に並べる (Flexbox 1 §9.3)。折り返す縦並びの列の中の center は、列の幅の中で寄せる (§8.3)',
    body: '<div style="width:288px;display:flex;flex-direction:row-reverse;flex-wrap:wrap"><div style="width:66px;margin:5px;background:#0000c0;height:5px"></div><div style="width:119px;height:5px;background:#00c000"></div><div style="background:#c00000;width:100px;height:20px"></div></div><div style="width:200px;display:flex;flex-direction:column;flex-wrap:wrap;align-items:center"><div style="background:#c0c000;width:50px;height:5px"></div><div style="width:300px"></div></div>',
  },
  {
    name: 'grid: 表の項目は、領域の幅まで伸ばし (justify-self: normal)、center・end で寄せる。空の表の項目も伸ばす (CSS Grid 1 §10.3・CSS Tables 3 §3.2)',
    body: '<div style="display:grid;grid-template-columns:100px 1fr"><table style="background:#c00000;border-spacing:0"><tr><td style="padding:0">x</td></tr></table><table style="background:#00c000;justify-self:center;border-spacing:0"><tr><td style="padding:0">x</td></tr></table><table style="background:#0000c0;justify-self:end;border-spacing:0"><tr><td style="padding:0">x</td></tr></table></div><div style="display:grid;grid-auto-rows:minmax(10px, auto)"><table style="background:#c0c000"></table></div>',
  },
  {
    name: 'ブロック: 幅が auto で枠が置く場所より太い箱は、内容の幅 0 で、rtl では右に寄る (CSS 2.1 §10.3.3)。セルの最小の幅は、float を包む箱の両側の枠を数える (CSS Sizing 3 §5.1)',
    body: '<div style="width:10px"><div style="background:#c00000;border:3px solid #444;margin:0 4px">x</div></div><div style="width:10px;direction:rtl"><div style="background:#00c000;border:3px solid #444;margin:0 4px">x</div></div><table style="width:140px;border-spacing:0"><tr><td style="padding:0"><div style="background:#0000c0;border:3px solid #444"><div style="width:329px;float:left"></div></div></td></tr></table>',
  },
  {
    name: 'float: float で短くした行は、中身が入らないときだけ float の下へ下げる (箱の上端はそのまま)。中身に合わせた箱の中の float の横の字 (CSS 2.1 §9.5)',
    body: '<div style="width:16px;background:#c00000"><div style="width:8px;height:8px;float:left"></div>x</div><div style="width:15px;background:#00c000"><div style="width:8px;height:8px;float:left"></div>x</div><div style="display:flex"><div style="background:#0000c0"><div style="border:4px solid #888;float:left"></div>xx</div></div>',
  },
  {
    name: 'float: float の高さは、最後の子の下の margin も含む (CSS 2.1 §10.6.7)',
    body: '<div style="float:left;background:#c00000"><div style="margin:3px">x</div></div><div style="float:left;background:#00c000"><div style="margin:3px"></div></div>',
  },
  {
    name: 'grid・flex: 大きさを決めた grid の行の伸ばす項目は行の高さ (中身ははみ出す)。min-height・flex-basis で伸びた flex の容器の項目も伸ばす (CSS Grid 1 §6.6・Flexbox 1 §9.8)',
    body: '<div style="display:grid;grid-auto-rows:30px"><div style="background:#c00000"><div style="height:44px"></div></div></div><div style="display:flex;min-height:40px"><div style="background:#00c000">x</div></div><div style="display:flex;flex-direction:column"><div style="display:flex;flex:0 0 40px"><div style="background:#0000c0">x</div></div></div>',
  },
  {
    name: 'rtl: flex・grid の、はみ出す行・列は右にそろえて左へ出す。rtl の表のセルの縦書きの箱は右に寄る (Flexbox 1 §8.2・CSS Grid 1 §10.5・CSS 2.1 §10.3.3)',
    body: '<div style="direction:rtl;width:100px;display:flex"><div style="background:#c00000;width:150px;height:5px;flex-shrink:0"></div></div><div style="direction:rtl;width:131px;display:grid;grid-template-columns:auto 2fr"><div style="width:54px;background:#00c000;height:5px"></div><div style="background:#0000c0;width:75px;border:6px solid #888"></div></div><table style="direction:rtl;border-spacing:0"><tr><td style="padding:0"><div style="background:#c0c000;writing-mode:vertical-rl;width:100px;min-height:43px"></div></td></tr><tr><td style="padding:0"><div style="width:312px"></div></td></tr></table>',
  },
  {
    name: '書字方向: 縦書きの rtl は、行・grid の列・表のセルが下から上へ並ぶ (CSS Writing Modes 3 §2.1)',
    body: '<div style="writing-mode:vertical-rl;direction:rtl;height:100px"><div style="display:inline-block;width:10px;height:20px;background:#c00000"></div><div style="display:inline-block;width:5px;height:30px;background:#0000c0"></div></div><div style="direction:rtl"><div style="writing-mode:vertical-lr;display:grid;grid-template-columns:minmax(20px, 1fr) 43px 2fr"><div style="background:#00c000;border:1px solid #888"></div></div></div>',
  },
  {
    name: '書字方向: 縦書きの流れの float の行の向きの上限・下限は min-height・max-height。書いた大きさの箱 (inline-block も) からはみ出す中身・float は vertical-rl では左へ出る (CSS Writing Modes 3 §7.2・CSS 2.1 §10.6)',
    body: '<div style="writing-mode:vertical-lr"><div style="background:#c00000;min-height:31px;float:left;width:122px"></div></div><div style="writing-mode:vertical-rl;width:94px;display:inline-block"><div style="width:62px"></div><div style="background:#00c000;width:68px;height:4px"></div></div><div style="writing-mode:vertical-rl"><div style="width:82px;display:flow-root"><div style="background:#0000c0;padding:10px;float:right;width:71px"></div></div></div>',
  },
  {
    name: '書字方向: 横書きの中の、幅を書いた縦書きの縦並びの flex の最初の項目の margin は箱の中 (CSS 2.1 §8.3.1・Flexbox 1 §4)',
    body: '<div style="writing-mode:vertical-lr;width:76px;display:flex;flex-direction:column"><div style="background:#c00000;margin:8px 8px 8px 20px;border:3px solid #888"></div></div>',
  },
  {
    name: '表: flex の項目の表は主軸の大きさまで広がる。float の表は、書いた幅より広がった表を包む (Flexbox 1 §9.7・CSS 2.1 §17.5.2.2)',
    body: '<div style="display:flex"><table style="background:#c00000;flex:1 1 0;border-spacing:0"><tr><td style="padding:0">x</td></tr></table></div><table style="float:right;width:123px;background:#00c000;border-spacing:0"><tr><td style="padding:0"><div style="width:29px;height:4px"></div></td><td style="padding:0"><div style="width:108px"></div></td></tr></table>',
  },
  {
    name: 'grid: 伸ばされた grid・flex の項目の grid の auto の行も伸び、中の align-items を当て直す (CSS Grid 1 §11.8・§10.4)',
    body: '<div style="display:grid;grid-template-columns:auto auto"><div style="height:40px"></div><div style="display:grid;align-items:center"><div style="background:#c00000;width:54px;height:17px"></div></div></div><div style="display:flex"><div style="height:40px"></div><div style="display:grid"><div style="background:#00c000;width:54px">x</div></div></div>',
  },
  {
    name: 'flex: 縦並びの flex の表の項目は交差軸に伸び、center で寄る。折り返す flex の容器の項目も flex-grow で伸びる。折り返す縦並びの列の start の項目の fit-content は列の幅で (Flexbox 1 §9.4・§9.7)',
    body: '<div style="display:flex;flex-direction:column"><table style="background:#c00000;border-spacing:0"><tr><td style="padding:0">x</td></tr></table></div><div style="display:flex;flex-direction:column;align-items:center"><table style="background:#00c000;border-spacing:0"><tr><td style="padding:0">x</td></tr></table></div><div style="display:flex"><div style="background:#0000c0;width:277px;display:flex;flex-wrap:wrap;flex:2 1 40px"><div style="height:14px;width:5px"></div></div></div><div style="width:73px;display:flex;flex-direction:column;flex-wrap:wrap;align-items:flex-start"><div style="width:104px"></div><div style="background:#c0c000">x xx xxx xxxx xxxx</div></div>',
  },
  {
    name: '絶対配置: 字の後ろの、元の display がブロックの箱の static position は次の行の頭 (行内の箱は行の中)。left が auto の箱の使える幅は包含ブロックの padding の箱の右の端まで (CSS 2.1 §10.3.7・§10.6.4)',
    body: '<div style="width:108px;padding:10px;position:relative">ab<div style="background:#c00000;position:absolute">xx</div></div><div style="width:108px;padding:10px;position:relative">ab<span style="background:#00c000;position:absolute">xx</span></div><div style="display:grid;grid-template-columns:108px"><div style="padding:10px;position:relative"><div style="background:#0000c0;position:absolute">xxxx xxx xxx</div></div></div>',
  },
  {
    name: 'flex: flex-end ではみ出す行は左へ出る。項目の min-height は flex-basis より強い。伸ばした項目の中の、bottom で置く絶対配置の箱は伸ばした下端から (Flexbox 1 §8.2・CSS 2.1 §10.7・§10.6.4)',
    body: '<div style="width:104px;display:flex;justify-content:flex-end"><div><div style="background:#c00000;width:118px;height:54px"></div></div></div><div style="display:flex;flex-direction:column-reverse"><div style="background:#00c000;min-height:50px;flex:2 1 40px"></div></div><div style="display:flex;margin-top:60px"><div style="position:relative"><div style="background:#0000c0;width:106px;height:58px;position:absolute;bottom:40px"></div></div><div style="height:49px"></div></div>',
  },
  {
    name: '表: 高さを書いた表の余りは、高さを書いていない行に配り、セルの中身を中央に揃え直す。縦書きの表も (CSS 2.1 §17.5.3)',
    body: '<table style="height:100px;background:#0000c0;border-spacing:0"><tr><td style="background:#c00000;padding:0">x</td></tr><tr><td style="background:#00c000;height:30px;padding:0">y</td></tr></table><table style="writing-mode:vertical-rl;width:63px;background:#c0c000;border-spacing:0"><tbody><tr><td style="padding:0"><div style="background:#00c0c0;border:1px solid #888"></div></td></tr></tbody></table>',
  },
  {
    name: 'flex: 縦並びの flex の、縦書きの (直交する) 項目も align-items で寄せる (Flexbox 1 §8.3)',
    body: '<div style="display:flex;flex-direction:column;align-items:flex-end"><div style="writing-mode:vertical-rl"><div style="background:#c00000;width:60px;height:27px"></div></div></div><div style="display:flex;flex-direction:column;align-items:center"><div style="writing-mode:vertical-lr"><div style="background:#00c000;width:60px;height:27px"></div></div></div>',
  },
  {
    name: 'inline-block の min-width・max-width (縦書きは min-height) は幅の下限・上限。縦並びの flex の縦書きの項目の flex-basis は項目の行の向きの大きさ (CSS 2.1 §10.4・Flexbox 1 §9.2)',
    body: '<div style="background:#c00000;min-width:80px;height:10px;display:inline-block"></div><div style="background:#00c000;max-width:30px;display:inline-block">xxx xxx xxx</div><div style="writing-mode:vertical-lr"><div style="background:#0000c0;width:94px;min-height:71px;display:inline-block"></div></div><div style="background:#c0c000;display:flex;flex-direction:column-reverse"><div style="writing-mode:vertical-lr;flex:2 1 40px"></div></div>',
  },
  {
    name: 'flex: 高さの決まった 1 行の flex の行は容器の高さ。大きい項目の center ははみ出して揃え、伸ばす項目は行の高さ (Flexbox 1 §9.4 の 15・CSS Box Alignment 3 §4.4)',
    body: '<div style="height:79px;display:flex;align-items:center;margin-top:20px"><div style="background:#c00000;width:29px;height:85px"></div></div><div style="height:30px;display:flex;margin-top:20px"><div style="background:#00c000;width:29px">x<br>y<br>z</div></div><div style="writing-mode:vertical-lr;width:79px;display:flex;align-items:center"><div style="background:#0000c0;width:85px;height:29px"></div></div>',
  },
  {
    name: '書字方向: 縦書きの流れの float の横の表は float を避け、表の最小の幅が入れば横に置く (CSS 2.1 §9.5)',
    body: '<div style="writing-mode:vertical-rl;height:200px"><div style="width:50px;height:29px;float:left;background:#c00000"></div><table style="background:#00c000;border-spacing:0"><tr><td style="padding:0">x</td></tr></table></div>',
  },
  {
    name: '段組の inline-block: 段組に組み、幅は段の数 × 段の中身の幅 + 段の間。grid の項目の幅を書いた表は書いた幅 (CSS Multi-column 1 §2・§3.4・CSS Grid 1 §10.3)',
    body: '<div style="background:#c00000;column-count:2;display:inline-block">xx</div><div style="width:200px"><div style="background:#00c000;column-count:2;display:inline-block">xx xx xx xx xx xx xx xx xx xx xx xx xx xx xx</div></div><div style="display:grid"><table style="width:186px;border-spacing:0"><tr><td style="padding:0"><div style="background:#0000c0;height:22px"></div></td></tr></table></div>',
  },
  {
    name: 'flex: 折り返す行で伸ばした項目は、中身による最小の大きさを下回らず、残りをほかの項目で分け直す (Flexbox 1 §9.7 の 4)',
    body: '<div style="width:212px"><div style="display:flex;flex-wrap:wrap"><div style="flex:1;background:#c00000"><div style="width:54px;padding:5px"></div></div><div style="background:#00c000;flex:2 1 40px;height:5px"></div></div></div>',
  },
  {
    name: '表: 表の高さ (縦書きは幅) は下限で、中身が多ければ伸びる。flex の項目の幅を書いた表の列は中身の比で広げる (CSS 2.1 §17.5.3・§17.5.2.2)',
    body: '<table style="height:20px;background:#c00000;border-spacing:0"><tr><td style="padding:0"><div style="height:50px;width:5px"></div></td></tr></table><div style="writing-mode:vertical-rl"><table style="width:65px;border-spacing:0"><tr><td style="padding:0"><div style="background:#00c000;width:90px;height:27px"></div></td></tr></table></div><div style="display:flex"><table style="width:343px;border-spacing:0"><tr><td style="padding:0"></td><td style="padding:0"><div style="background:#0000c0;padding:8px"></div></td></tr></table></div>',
  },
  {
    name: '書字方向: 横書きの中の、幅を書いた縦書きの縦並びの flex の justify-content (Flexbox 1 §9.5)',
    body: '<div style="writing-mode:vertical-lr;width:76px;display:flex;flex-direction:column;justify-content:flex-end"><div style="background:#c00000;border:3px solid #888"></div></div>',
  },
  {
    name: '書字方向: 横書きの中の縦書きの箱の中身が親の幅を超えても、箱を分けずに横へはみ出す (CSS Fragmentation 3 §2・CSS Writing Modes 3 §7.3)',
    body: '<div style="width:100px"><div style="writing-mode:vertical-lr"><div style="width:80px;height:10px;background:#0000c0"></div><div style="background:#c00000;width:60px;height:10px"></div></div></div>',
  },
  {
    name: 'float: 並びの頭の float は、後ろの子の上の margin が親の上の端を越えて相殺した後の位置に置く (CSS 2.1 §8.3.1・§9.5.1)',
    body: '<div><div style="background:#d622b5;width:114px;height:29px;float:right"></div><div style="margin-top:20px;background:#00a000">x</div></div><div style="margin-top:30px"><div style="background:#0000c0;width:60px;height:20px;float:left"></div><div style="margin-top:10px"><div style="margin-top:-5px;background:#c00000">x</div></div></div>',
  },
  {
    name: 'float: 親に上の罫線か先の内容があれば、float は後ろの子の margin を待たずに置く (CSS 2.1 §8.3.1・§9.5.1)',
    body: '<div style="border-top:1px solid #444"><div style="background:#d622b5;width:114px;height:29px;float:left"></div><div style="margin-top:20px;background:#00a000">x</div></div><div><div style="height:10px;margin-bottom:10px;background:#0000c0"></div><div style="background:#c00000;width:60px;height:20px;float:right"></div><div style="margin-top:20px;background:#808000">x</div></div>',
  },
  {
    name: '段組: 釣り合わせた段の高さは、収まる最小の高さ (中身の端) にし、次の箱の細い断片を段の終わりに残さない (CSS Multi-column 1 §7.1)',
    body: '<div style="column-count:2"><div style="height:28px;background:#c00000"></div>x<div style="background:#0000c0;height:32px"></div></div><div style="column-count:2"><div style="height:50px;break-inside:avoid;background:#00a000"></div><div style="background:#808000;height:7px"></div></div>',
  },
  {
    name: '段組: 入れ子の段組の中の分けない指定のブロックを、外の段組の釣り合わせで分けない (CSS Fragmentation 3 §3.3・CSS Multi-column 1 §7.1)',
    body: '<div style="column-count:2"><div style="column-count:2"><div style="background:#00a000;height:20px;break-inside:avoid"></div></div></div>',
  },
  {
    name: '段組: 段の中の縦書きの箱の行の長さは、試し組みの段の高さではなく、初期包含ブロックの大きさで決める (CSS Writing Modes 3 §7.3.1)',
    body: '<div style="column-count:3"><div style="background:#408a12;writing-mode:vertical-lr">xxxx xxx xx x</div></div><div style="background:#86a92d;column-count:2"><div style="writing-mode:vertical-rl">x xxxx xxx xxxx</div></div>',
  },
  {
    name: '段組: 右から左へ書く縦書きの段組は 1 段目を下に置き、右から左へ書く横書きの親の中では右に寄せる (CSS Writing Modes 3 §6.1・CSS 2.1 §10.3.3)',
    body: '<div style="direction:rtl"><div style="writing-mode:vertical-lr;column-count:3;background:#00a000;margin-right:10px"><div style="background:#8484c7">x</div></div></div>',
  },
  {
    name: 'flex: 縦書きの段組の項目の大きさは、中身 (罫線だけ) から測り、flex-basis と flex-grow で決めた幅にする (Flexbox 1 §9.2・§9.7)',
    body: '<div style="display:flex"><div style="background:#c196e0;border:2px solid #444;writing-mode:vertical-rl;column-count:3"></div></div><div style="display:flex"><div style="background:#d0dd19;writing-mode:vertical-lr;width:391px;column-count:3;flex:2 1 40px"></div></div>',
  },
  {
    name: 'grid: 右から左へ書く grid の、縦書きの項目も区画いっぱいに伸ばす (CSS Grid 1 §10.4)',
    body: '<div style="direction:rtl;display:grid;grid-auto-rows:30px"><div style="background:#c66cc8;writing-mode:vertical-rl"></div><div style="background:#0000c0;writing-mode:vertical-rl;margin-left:10px;margin-right:20px">x</div></div>',
  },
  {
    name: '表: 横書きの中の縦書きの border-collapse の表の箱は、外周の罫線の半分を含み、上下にはみ出さない (CSS 2.1 §17.6.2)',
    body: '<table style="background:#ed64f2;writing-mode:vertical-lr;border-collapse:collapse"><tbody><tr><td style="border:4px solid #222"></td></tr></tbody></table><table style="background:#0000c0;writing-mode:vertical-lr;border-collapse:collapse;border:6px solid #000"><tbody><tr><td style="border:4px solid #222">xx</td></tr><tr><td>x</td></tr></tbody></table>',
  },
  {
    name: '表: border-collapse の表の、セルの無い行の高さは 0 で、上のセルの罫線は半分だけを入れる (CSS 2.1 §17.5.3・§17.6.2)',
    body: '<table style="background:#d61fca;border-collapse:collapse"><tbody><tr><td style="border:3px solid #222"></td></tr><tr></tr></tbody></table><table style="background:#0000c0;border-collapse:collapse"><tbody><tr><td style="border:3px solid #222">x</td></tr><tr></tr><tr><td>y</td></tr></tbody></table>',
  },
  {
    name: '絶対配置: flex の項目の中の、位置の指定の無い箱の静的な位置は、項目の罫線・padding の後ろ (CSS 2.1 §10.3.7・§10.6.4)',
    body: '<div style="display:flex"><div style="padding:10px;border-top:3px solid #444"><div style="background:#2dccd8;position:absolute">x</div></div></div>',
  },
  {
    name: '書字方向: vertical-rl の中の vertical-lr の箱 (直交しない) の行の向きの大きさは、親いっぱい (CSS 2.1 §10.3.3)',
    body: '<div style="writing-mode:vertical-rl"><div style="height:57px"></div><div style="writing-mode:vertical-lr;margin-top:5px;padding-bottom:4px;background:#c00000"><div style="background:#70aad1;width:23px"></div></div></div>',
  },
  {
    name: 'flex: 高さの決まらない縦並びの flex の容器が項目として伸ばされたら、justify-content を当てる (Flexbox 1 §9.5)',
    body: '<div style="display:grid;grid-template-columns:auto 1fr auto"><div style="height:35px"></div><div style="display:flex;flex-direction:column;justify-content:space-between"><div></div><div style="background:#3ba01c">x</div></div></div><div style="display:flex"><div style="height:60px"></div><div style="display:flex;flex-direction:column;justify-content:space-around"><div style="background:#c00000">x</div><div style="background:#00a000">x</div></div><div style="display:flex;flex-direction:column;justify-content:center"><div style="background:#0000c0">x</div></div></div>',
  },
  {
    name: 'flex: 右から左へ書く、折り返す縦並びの flex の、容器より広い列は左へはみ出す (Flexbox 1 §9.4)',
    body: '<div style="direction:rtl;width:73px;display:flex;flex-direction:column;flex-wrap:wrap"><div style="width:104px;background:#00a000;height:5px"></div><div style="background:#2170e7">x</div></div>',
  },
  {
    name: 'grid: 項目の無い grid の中身の幅にも、明示の格子の固定の列を入れる (CSS Grid 1 §7.1・§12)',
    body: '<div style="width:317px"><table style="border-spacing:0"><tbody><tr><td style="padding:0"><div style="width:320px"></div></td><td style="padding:0"><div style="background:#d92b3a;border:5px solid #444;display:grid;grid-template-columns:auto auto 87px 2fr"></div></td></tr></tbody></table></div>',
  },
  {
    name: 'flex: 項目の min-content の寄与は、中身の min-content と書いた幅の大きい方 (Flexbox 1 §9.9.3)',
    body: '<div style="width:min-content;background:#00a000;height:5px"><div style="display:flex"><div style="width:38px"></div><div style="width:119px;flex:1 1 0"></div></div></div><div style="width:250px;display:flex"><div style="display:flex"><div style="width:38px"></div><div style="width:119px;flex:1 1 0"></div></div><div style="background:#8bd59e;width:95px;padding:6px"></div></div>',
  },
  {
    name: 'flex・grid: 伸ばす項目の表は、行の高さまで伸ばし、余りを行に配ってセルの中身を揃え直す (CSS Tables 3 §3.9.4・Flexbox 1 §9.4)',
    body: '<div style="display:flex"><div style="height:29px;margin:5px"></div><table style="background:#00a000;border-spacing:0"><tbody><tr><td style="padding:0"><div style="background:#edd447;height:9px"></div>x</td></tr></tbody></table></div><div style="display:grid;grid-template-columns:auto auto"><div style="height:60px"></div><table style="background:#808000;border-spacing:0"><tbody><tr><td style="padding:0;background:#c00000">x</td></tr><tr><td style="padding:0;vertical-align:bottom;background:#0000c0">y</td></tr></tbody></table></div>',
  },
  {
    name: 'grid: 中身の幅に、項目の後ろの列 (minmax の最小・固定の大きさ) も入れる (CSS Grid 1 §7.1・§12)',
    body: '<div style="width:min-content"><div style="background:#68277c;display:grid;grid-template-columns:auto 1fr auto minmax(20px, 1fr)">x</div></div><div style="display:grid;grid-template-columns:50px 1fr 30px"><div style="background:#c00000">x</div></div>',
  },
  {
    name: 'grid: 伸ばした縦書きの grid の項目は、行も伸ばして align-items で揃え直す (CSS Grid 1 §10.4・§11.8)',
    body: '<div style="display:grid"><div style="writing-mode:vertical-lr;display:grid;align-items:end"><div style="background:#b9e33d;width:6px;height:54px"></div></div></div><div style="display:grid"><div style="writing-mode:vertical-lr;display:grid;align-items:center;background:#c00000"><div style="background:#00a000;width:6px;height:54px"></div></div></div>',
  },
  {
    name: 'flex: 右から左へ書く縦並びの flex の、容器より広い項目の交差軸の揃え (center は両側、flex-end は左の端から右へはみ出す。CSS Box Alignment 3 §4.4)',
    body: '<div style="width:352px"><div style="direction:rtl;display:flex;flex-direction:column;align-items:center"><div style="background:#42b244;width:388px;min-height:22px"></div></div><div style="direction:rtl;display:flex;flex-direction:column;align-items:flex-end"><div style="background:#c00000;width:388px;min-height:22px"></div></div></div>',
  },
  {
    name: 'grid: 決まった大きさの列より大きい縦書きの項目は、列の大きさに縮め、中身ははみ出す (vertical-rl は左へ。CSS Grid 1 §10.4・§6.6)',
    body: '<div style="display:grid;grid-template-columns:36px"><div style="writing-mode:vertical-rl;background:#c00000"><div style="background:#588f1e;height:28px">xx xx</div></div></div><div style="display:grid;grid-template-columns:36px"><div style="writing-mode:vertical-lr;background:#0000c0"><div style="background:#00a000;height:28px">xx xx</div></div></div>',
  },
  {
    name: 'flex: 高さの決まらない縦並びの flex の容器が伸ばされたら、伸ばした分を項目の flex-grow で配る (flex-basis 0 の項目は 0 から。Flexbox 1 §9.7)',
    body: '<div style="display:flex"><div style="height:80px"></div><div style="display:flex;flex-direction:column"><div style="background:#c00000">x</div><div style="background:#00a000;flex:2">x</div><div style="background:#0000c0;flex:0.25">x</div></div><div style="display:flex;flex-direction:column"><div style="background:#808000">x</div><div style="background:#008080;flex-grow:2">x</div><div style="background:#800080;flex-grow:1">x</div></div><div style="display:flex;flex-direction:column-reverse"><div style="background:#ca687e;display:grid;grid-template-columns:77px 79px 1fr;flex:1"></div></div></div>',
  },
  {
    name: '縦書き: 行の中の inline-block の vertical-align: top・bottom は、行の箱の右 (over)・左 (under) に揃える (CSS 2.1 §10.8.1・CSS Writing Modes 3 §4.2)',
    body: '<div style="writing-mode:vertical-lr"><div style="width:81px;display:inline-block"></div><div style="background:#e4785d;width:70px;height:38px;display:inline-block;vertical-align:top"></div></div><div style="writing-mode:vertical-rl"><div style="width:81px;display:inline-block"></div><div style="background:#0000c0;width:70px;height:38px;display:inline-block;vertical-align:bottom"></div></div>',
  },
  {
    name: 'flex: 高さの決まらない縦並びの flex の、min-height を書いた項目は、flex-basis を min-height で抑えた高さにし、中身ははみ出す (Flexbox 1 §4.5・§9.2)',
    body: '<div style="display:flex;flex-direction:column-reverse"><div style="background:#742c2e;min-height:118px;flex:2 1 40px"><div style="height:33px;padding:2px"></div><div style="height:33px;border:3px solid #888"></div><div style="height:46px"></div></div></div><div style="display:flex;flex-direction:column"><div style="background:#c00000;min-height:0;flex:1 1 20px">x<br>x<br>x</div><div style="background:#0000c0;min-height:50px;flex:1 1 20px">x</div></div>',
  },
  {
    name: 'flex: 横書きの中の、幅を書いた縦書きの、折り返す縦並びの flex の justify-content (Flexbox 1 §9.5)',
    body: '<div style="writing-mode:vertical-lr;width:76px;display:flex;flex-direction:column;flex-wrap:wrap;justify-content:flex-end"><div style="background:#548b3c;border:3px solid #888"></div></div><div style="writing-mode:vertical-lr;width:76px;display:flex;flex-direction:column;flex-wrap:wrap;justify-content:center"><div style="background:#0000c0;border:3px solid #888;width:10px"></div></div>',
  },
  {
    name: '段組: 段の数が 1 の段組の容器も、新しいブロック整形文脈を作り、中の子の margin を相殺させない (CSS Multi-column 1 §2)',
    body: '<div style="column-count:1;background:#00a000"><div style="height:43px;margin:5px"></div></div><div style="column-width:500px;background:#0000c0"><div style="height:43px;margin:5px"></div></div>',
  },
  {
    name: '段組: 高さを書いた段組の column-fill: balance は、書いた高さの中で釣り合わせる (auto は順に埋める。CSS Multi-column 1 §7.1)',
    body: '<div style="column-count:2;height:100px;background:#00a000"><div style="background:#9f3050;width:43px;height:35px"></div><div style="background:#808000;width:43px;height:35px"></div></div><div style="column-count:2;height:100px;column-fill:auto"><div style="background:#0000c0;width:43px;height:35px"></div><div style="background:#008080;width:43px;height:35px"></div></div><div style="writing-mode:vertical-rl"><div style="column-count:2;width:232px"><div style="background:#c00000;width:43px;height:35px"></div><div style="background:#800080;width:43px;height:35px"></div></div></div>',
  },
  {
    name: '絶対配置: 縦書きの行の中の inline-block の中の、位置の指定の無い絶対配置の箱を消さない (CSS 2.1 §10.3.7・§10.6.4)',
    body: '<div style="writing-mode:vertical-lr"><div style="display:inline-block"><div style="background:#4a9aa6;width:49px;height:40px;position:absolute"></div></div></div>',
  },
  {
    name: '書字方向: 中身の幅を測るとき、vertical-rl の中の vertical-lr の箱の行の向きの大きさを数える (CSS Sizing 3 §5.1)',
    body: '<table style="background:#822b21;writing-mode:vertical-rl;border-spacing:0"><tbody><tr><td style="padding:0"><div style="writing-mode:vertical-lr"><div style="height:42px"></div></div></td></tr></tbody></table><div style="writing-mode:vertical-rl"><div style="display:inline-block;background:#0000c0"><div style="writing-mode:vertical-lr"><div style="height:42px;width:5px"></div></div></div></div>',
  },
  {
    name: 'float: 向きだけ逆の縦書きの float は、その書字方向の block の始めから中身を積み、高さを書いた grid の float は行を伸ばす (CSS Writing Modes 3 §2.1・CSS Grid 1 §11.8)',
    body: '<div style="writing-mode:vertical-lr"><div style="writing-mode:vertical-rl;width:227px;float:right"><div style="background:#e02d20;width:80px;height:38px"></div></div></div><div style="clear:both"></div><div><div style="height:362px;display:grid;float:left;width:100px"><div style="background:#afbb5f;width:24px"></div></div></div>',
  },
  {
    name: 'flex: 縦並びの flex の、伸ばす縦書きの表の項目は、表の幅を容器いっぱいにし、余りを行に配る (Flexbox 1 §9.4・CSS 2.1 §17.5.3)',
    body: '<div style="display:flex;flex-direction:column"><table style="writing-mode:vertical-lr;border-spacing:0"><tbody><tr><td style="padding:0"><div style="background:#a33eb1;padding:1px"></div></td></tr></tbody></table></div><div style="display:flex;flex-direction:column"><table style="writing-mode:vertical-lr;background:#00a000;border-spacing:0"><tbody><tr><td style="padding:0;background:#c00000">x</td><td style="padding:0">y</td></tr></tbody></table></div>',
  },
  {
    name: 'flex: 縦並びの flex の、高さを書いた flex・grid の項目の align-items: flex-start・center は、項目の幅を中身に合わせる (Flexbox 1 §9.4)',
    body: '<div style="display:flex;flex-direction:column;align-items:flex-start"><div style="background:#ba2979;height:342px;display:flex"><div style="margin:4px"></div></div></div><div style="display:flex;flex-direction:column;align-items:center"><div style="background:#0000c0;height:30px;display:grid"><div style="width:40px"></div></div></div>',
  },
  {
    name: '段組: 高さを書いた段組に入りきらない中身は、段を行の向きに足して置く (overflow columns。CSS Multi-column 1 §8.2)',
    body: '<div style="column-count:2;height:20px"><div style="background:#9f3050;width:43px;height:20px"></div><div style="background:#00a000;width:43px;height:20px"></div><div style="background:#0000c0;width:43px;height:20px"></div></div>',
  },
  {
    name: '行内: inline-block の vertical-align: middle は、箱の中央を、親の基線から x の高さの半分だけ上 (縦書きは中央の基線から over の側) に置く (CSS 2.1 §10.8.1)',
    body: '<div style="font-size:40px">x<div style="background:#cf8882;width:10px;height:10px;display:inline-block;vertical-align:middle"></div></div><div style="writing-mode:vertical-rl;font-size:40px"><div style="width:82px;display:inline-block"></div>x<div style="background:#0000c0;width:10px;height:10px;display:inline-block;vertical-align:middle"></div></div><div style="writing-mode:vertical-lr;font-size:40px"><div style="width:82px;display:inline-block"></div>x<div style="background:#00a000;width:10px;height:10px;display:inline-block;vertical-align:middle"></div></div>',
  },
  {
    name: '行内: 縦書きの行の高さ (行の向きの大きさ) は、字の行内の箱 (line-height) と inline-block の箱を中央の基線でそろえて囲み、字の大きさでは広げない (CSS 2.1 §10.8.1・CSS Writing Modes 3 §4.2)',
    body: '<div style="writing-mode:vertical-rl;font-size:40px;background:#ccc">x<div style="background:#0000c0;width:10px;height:10px;display:inline-block"></div></div><div style="writing-mode:vertical-lr;font-size:40px;background:#00a000">x<div style="width:10px;height:10px;display:inline-block;vertical-align:middle"></div></div>',
  },
  {
    name: 'flex: 縦並びの flex の項目の margin は、隣の項目の margin とも、中身の無い項目の上下の margin どうしとも畳まない (CSS Flexbox 1 §4.2)',
    body: '<div style="display:flex;flex-direction:column"><div style="margin:4px"></div><div style="background:#ea4de5;width:47px;height:35px;margin:8px"></div><div style="background:#0000c0;margin:6px;height:10px"></div></div>',
  },
  {
    name: 'flex: 交差軸に伸ばす縦書きの項目は、中の行の向きに広がるブロックも広げ、伸びる縦書きの項目は伸びた大きさで包む (Flexbox 1 §9.4 の 11・§9.7)',
    body: '<div style="display:flex"><div style="height:20px"></div><div style="writing-mode:vertical-rl"><div style="background:#8c7bc3"><div style="width:19px"></div></div></div></div><div style="display:flex;height:44px"><div style="background:#8ceef1;writing-mode:vertical-rl;width:127px;flex:1"></div></div>',
  },
  {
    name: 'grid: 決まった高さの行の、縦書きの項目は、行の高さまで縮める (中身ははみ出す)。縦書きの grid の項目を伸ばすと、auto の行に等しく配る (CSS Grid 1 §10.4・§11.8)',
    body: '<div style="display:grid;grid-auto-rows:30px"><div style="background:#c66cc8;writing-mode:vertical-rl"><div style="height:44px"></div></div></div><div style="display:grid"><div style="writing-mode:vertical-lr;display:grid"><div></div><div style="background:#4273c1;height:6px"></div></div></div>',
  },
  {
    name: 'flex: row-reverse の容器の min-content は、項目の前の空きを数えない。表の項目の flex-basis は表の大きさの下限 (Flexbox 1 §9.9.1・§4.5)',
    body: '<div style="display:inline-block;width:1px"><div style="display:inline-block"><div style="background:#191b99;display:flex;flex-direction:row-reverse">xxx x xxxx x xx xx</div></div></div><div style="writing-mode:vertical-rl;display:flex;flex-direction:column-reverse"><table style="flex:2 1 40px;border-spacing:0"><tbody><tr><td style="padding:0"><div style="background:#3fc18b;width:54px;height:41px"></div></td></tr></tbody></table></div>',
  },
  {
    name: '段組・flex: 縦書きの分けられない箱の下の端で段を区切る。縦書きの箱の中の折り返す flex は、中身の幅を測るときに列を伸ばさない (Multicol 1 §7.1・Flexbox 1 §9.9.1)',
    body: '<div style="column-count:2"><div style="writing-mode:vertical-rl;min-height:120px"></div><div style="background:#4e6cae;height:54px"></div></div><div style="writing-mode:vertical-lr"><div style="width:113px;display:flex;flex-direction:column;flex-wrap:wrap"><div style="height:36px"></div><div style="background:#df1e34;flex:1 1 0"></div></div></div>',
  },
  {
    name: '幅: float を含む fit-content の箱の中身の幅は、箱の右の空きを数えない。rtl の grid の決まった行の縦書きの項目は、中身を下の端にそろえて上へはみ出す (CSS Sizing 3 §5.1・CSS Writing Modes 4 §3.2)',
    body: '<div style="display:inline-block;background:#158739"><div style="width:fit-content">z<span style="float:left">a</span></div></div><div style="direction:rtl;display:grid;grid-auto-rows:30px;margin-top:20px"><div style="writing-mode:vertical-rl"><div style="background:#cb4c6a;width:7px;height:44px"></div></div></div>',
  },
  {
    name: 'flex: 伸びた flex の項目が flex の容器なら、その中の行も伸ばして項目を揃える (縦書きの伸びる容器も、高さの決まった縦並びの中の flex: 1 の容器も。Flexbox 1 §9.4 の 11・§9.8)',
    body: '<div style="display:flex"><div style="writing-mode:vertical-rl;display:flex;flex:1"><div style="background:#4d6aef;border:3px solid #888"></div></div></div><div style="display:flex;flex-direction:column;height:100px"><div style="display:flex;flex:1"><div style="background:#0000c0;border:3px solid #888"></div></div><div style="display:flex;flex-direction:column;flex:1;justify-content:flex-end"><div style="background:#00a000;height:10px"></div></div></div>',
  },
  {
    name: 'flex: 折り返す縦並びの flex の列の幅に、縦書きの項目の中の字の行の高さを数え、隣り合うブロックの margin は畳む (Flexbox 1 §9.4 の 8・CSS 2.1 §8.3.1)',
    body: '<div style="padding:4px;display:flex;flex-direction:column-reverse;flex-wrap:wrap;align-items:center"><div style="writing-mode:vertical-lr"><div style="width:241px"></div><div style="padding:3px">x<div style="margin:6px">x</div><div style="width:111px;margin:5px"></div><div style="background:#2852ad;width:52px"></div></div></div></div>',
  },
  {
    name: 'flex: 折り返す容器の、flex-basis で決めた縮められる項目の max-content の寄与は、基準の大きさと中身の小さい方。項目が 1 つの行では、行より大きい項目を縮める (Flexbox 1 §9.9.1・§9.3・§9.7)',
    body: '<div style="display:inline-block;vertical-align:top;background:#ccc"><div style="display:flex;flex-wrap:wrap"><div style="height:10px;flex:0 1 40px;background:#00f"></div><div style="background:#d8c297;width:48px;height:10px"></div></div></div><div style="writing-mode:vertical-rl;display:flex;flex-wrap:wrap"><div style="background:#4d6aef;border:3px solid #888;flex:2 1 40px"></div></div>',
  },
  {
    name: 'flex: 縦書きの根の中の折り返す容器は、根の fit-content (項目の寄与の和) で行に分ける。縦書きの項目の幅の見積もりに、列を書いていない grid の中の箱を数える (CSS Writing Modes 3 §7.3・Flexbox 1 §9.9.1)',
    body: '<div style="writing-mode:vertical-lr"><div style="width:113px;display:flex;flex-wrap:wrap"><div style="width:44px;flex:2 1 40px;background:#cccccc"></div><div style="background:#d8c297;height:48px"></div></div></div><div style="width:373px;margin-top:20px"><div style="padding:4px;display:flex;flex-direction:column-reverse;flex-wrap:wrap;align-items:center"><div style="writing-mode:vertical-lr"><div style="display:grid"><div style="width:241px"></div></div><div style="padding:3px">x<div style="width:111px"></div><div style="background:#2852ad;width:52px"></div></div></div></div></div>',
  },
  {
    name: 'flex: 縦書きの根の中の折り返す容器の項目の寄与は、主軸の min・max の大きさで挟む。直交する段組みの項目の自動の最小の大きさは、書いた幅と、中身を段の数で割った大きさの小さい方 (Flexbox 1 §9.9.1・§4.5・Multicol 1 §7.1)',
    body: '<div><div style="writing-mode:vertical-lr;display:flex;flex-wrap:wrap"><div style="min-height:28px"></div><div style="background:#a31135;border:4px solid #888"></div></div></div><div style="width:235px"><div style="display:flex;flex-wrap:wrap"><div style="background:#d0dd19;writing-mode:vertical-lr;width:391px;column-count:3;flex:2 1 40px"><div></div></div></div></div><div style="width:235px"><div style="display:flex"><div style="background:#2a7fd0;writing-mode:vertical-lr;width:391px;column-count:3"><div style="width:20px"></div><div style="width:116px"></div><div style="width:117px"></div></div></div></div>',
  },
  {
    name: 'flex: 縦書きの根の中の折り返す容器の行の向きの大きさは、折り返した行でなく項目の寄与の和。横に並べる flex の中の、伸びた縦書きの縦並びの容器の項目は、伸ばした大きさの中で flex-grow で伸びる (Flexbox 1 §9.9.1・§9.7・§9.8)',
    body: '<div><div style="writing-mode:vertical-lr"><div style="display:flex;flex-wrap:wrap;background:#123456"><div style="background:#911785;border:6px solid #888;flex:2 1 40px"></div><div style="margin:5px"></div></div></div></div><div><div style="writing-mode:vertical-lr"><div style="width:113px;display:flex;flex-wrap:wrap;background:#5a3e8c"><div style="background:#2d8c5a;border:6px solid #888;flex:2 1 40px"></div><div style="margin:1px"></div></div></div></div><div style="display:flex"><div style="writing-mode:vertical-lr;display:flex;flex-direction:column;flex:1;background:#8c7a2d"><div style="background:#4d6aef;border:3px solid #888;flex:1 1 40px"></div><div style="background:#aa0000;width:20px;flex:1"></div></div></div>',
  },
  {
    name: 'flex: 高さの決まらない折り返す縦並びの容器の、容器より広い直交する項目は、寄せずに列の始めに置く。横に並べる flex の中の、伸びる縦書きの容器の行は、伸ばした大きさまで伸びる (Flexbox 1 §9.4 の 8・§8.4・§9.8)',
    body: '<div style="width:373px"><div style="padding:4px;border:2px solid #444;display:flex;flex-direction:column-reverse;flex-wrap:wrap;align-items:center"><div style="writing-mode:vertical-lr;background:#7a1f5c"><div style="width:380px;height:20px"></div></div></div></div><div style="display:flex"><div style="writing-mode:vertical-rl;width:127px;display:flex;flex:1;background:#1f7a5c"><div style="background:#4d6aef;border:3px solid #888"></div></div></div><div style="display:flex"><div style="writing-mode:vertical-rl;width:127px;display:flex;align-items:center;flex:1;background:#5c1f7a"><div style="background:#ef6a4d;border:3px solid #888"></div></div></div>',
  },
  {
    name: 'flex: 伸びる直交する項目の自動の最小の大きさは、書いた block の大きさを除いた中身の大きさ。縦書きの根の中の折り返す容器の寄与に文字の項目を数え、1 行でも容器の大きさは寄与の和 (Flexbox 1 §4.5・§4・§9.9.1)',
    body: '<div style="width:250px;display:flex"><div style="flex:2 1 40px;background:#00aa00;height:5px"></div><div style="writing-mode:vertical-rl;width:127px;display:flex;flex-wrap:wrap;flex:1;background:#123456"><div style="background:#4d6aef;border:3px solid #888"></div></div></div><div><div style="background:#8ceef1;writing-mode:vertical-rl;display:flex;flex-wrap:wrap"><div style="border:3px solid #888"></div>x</div></div><div><div style="background:#c08a2e;writing-mode:vertical-rl;width:127px;display:flex;flex-wrap:wrap"><div style="border:3px solid #888;flex:2 1 40px"></div>x</div></div>',
  },
  {
    name: '絶対配置: inline-block の中の、ページを基準にする位置の決まった箱を落とさない。位置を指定した縦書きの inline-block を基準にし、vertical-rl の行内の基準の箱は右の端から置く (CSS 2.1 §10.1・§10.3.7・CSS Writing Modes 3 §7)',
    body: '<div><div style="display:inline-block"><div style="background:#9874e5;width:47px;height:26px;position:absolute;top:34px;left:9px"></div></div></div><div><table style="border-spacing:0"><tbody><tr><td style="padding:0"><div style="writing-mode:vertical-lr;position:relative;display:inline-block"><div style="background:#ba5667;width:40px;height:58px;position:absolute"></div></div></td></tr></tbody></table></div><div><div style="writing-mode:vertical-lr"><div style="position:relative;display:inline-block"><div style="background:#4a9aa6;width:49px;height:40px;position:absolute"></div></div></div></div><div style="writing-mode:vertical-rl;width:200px;background:#eeeeee">aa<span style="position:relative">bb<span style="background:#2e8a5c;width:20px;height:20px;position:absolute;left:0;top:0"></span></span></div><div style="writing-mode:vertical-rl;width:200px"><div style="position:relative;display:inline-block;background:#00aa00;width:10px;height:10px"><div style="background:#a05c2e;width:20px;height:20px;position:absolute"></div></div></div>',
  },
  {
    name: 'flex: 縦並びの容器の、直下の文字の項目の揃えを容器そのものの揃えにしない。折り返す縦並びの列の幅に、中身で広くなる縦書きの項目を数える。縦書きの grid の幅は行ごとの最大の和。幅を書いた縦書きの折り返す縦並びの flex は折り返し、容器の大きさは列の和 (Flexbox 1 §4・§9.4 の 8・15・§9.3・CSS Grid 1 §11)',
    body: '<div style="display:flex;flex-direction:column"><div style="background:#d71f19;display:flex;flex-direction:column;align-items:center"><span style="background:#22aa22">xx</span>yy</div></div><div style="width:373px"><div style="padding:4px;border:2px solid #444;display:flex;flex-direction:column-reverse;flex-wrap:wrap;align-items:center"><div style="writing-mode:vertical-lr"><div style="padding:3px">xx<div style="margin:6px">xx</div><div style="width:111px;margin:5px"></div><div style="width:252px"></div></div></div><div style="background:#2271a8">xx</div></div></div><div style="width:373px"><div style="border:2px solid #444;display:flex;flex-wrap:wrap"><div style="writing-mode:vertical-lr;background:#111111"><div style="display:grid;grid-template-columns:2fr 55px"><div style="width:101px"></div><div style="width:118px"></div></div><div style="width:111px"></div></div><div style="background:#9f127c;flex:2 1 40px;min-height:1px"></div></div></div><div><div style="background:#8ceef1;writing-mode:vertical-rl;width:127px;display:flex;flex-direction:column;flex-wrap:wrap"><div style="border:3px solid #888"></div><div style="background:#aa3333;height:15px;padding:8px">xxx x xx xx xx xx</div></div></div>',
  },
  {
    name: 'flex: 縦書きの根の中の折り返す容器の、伸びる項目の寄与は基準の大きさで抑えない。縦書きの根の中の、幅を書いた折り返す縦並びの flex の大きさは列の幅の和 (Flexbox 1 §9.9.1・§9.4 の 8)',
    body: '<div><div style="writing-mode:vertical-rl;display:flex;flex-wrap:wrap;background:#111111"><div style="flex:1;background:#2222aa">x</div><div style="background:#345a81;padding:8px"></div></div></div><div><div style="writing-mode:vertical-lr"><div style="background:#5430a3;width:113px;display:flex;flex-direction:column-reverse;flex-wrap:wrap"><div style="border:6px solid #888;flex:2 1 40px"></div><div style="width:94px;margin:1px"></div></div></div></div>',
  },
);
