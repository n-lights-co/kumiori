/**
 * 透視の入る変換の箱 (画像にして射影する: paint.ts の projected) の中のリンク・注釈と SVG の画像。
 * リンクは、射影した先の 4 つの角を QuadPoints、その外接矩形を Rect にした注釈 (ISO 32000-1 §12.5.6.5)。SVG の画像は、描画先の図形で画素にする
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typeset } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';
import { inflateSync } from 'node:zlib';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const page = (inner: string) =>
  `<!doctype html><html lang="ja"><head><title>t</title><style>@page { size: 300pt 200pt; margin: 10pt } .p { perspective: 300px; padding: 20px } .c { transform: rotateY(40deg); background: #eee; padding: 10px }</style></head><body><div class="p"><div class="c">${inner}</div></div><p id="end">後</p></body></html>`;

/** PDF の中の、圧縮していない辞書と、圧縮した流れを展開したものの字 */
function pdfText(b: Uint8Array): string {
  const s = Buffer.from(b).toString('latin1');
  let out = s;
  for (const m of s.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) {
    try {
      out += inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
    } catch {
      /* 画像などは飛ばす */
    }
  }
  return out;
}

describe('透視の入る変換の箱の中のリンク・注釈と SVG の画像', () => {
  it('リンクは、射影した四角の QuadPoints と外接矩形の Rect の注釈になる', async () => {
    const r = await typeset(page('<p><a href="https://example.com/">リンク</a></p>'), { kind: 'html', loadFont: loadCachedFont });
    const t = pdfText(await r.toPdf());
    const m = /\/Subtype\s*\/Link[\s\S]*?\/QuadPoints\s*\[([^\]]*)\]/.exec(t) ?? /\/QuadPoints\s*\[([^\]]*)\][\s\S]*?\/Subtype\s*\/Link/.exec(t);
    expect(m).not.toBeNull();
    const q = m![1].trim().split(/\s+/).map(Number);
    expect(q).toHaveLength(8);
    // 透視で写した四角は長方形でない (左右の辺の長さが違う)
    const left = Math.abs(q[1] - q[5]);
    const right = Math.abs(q[3] - q[7]);
    expect(Math.abs(left - right)).toBeGreaterThan(0.1);
  });
  it('中の SVG の画像を、プレースホルダーでなく描く', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#e00000"/></svg>';
    const r = await typeset(page('<img src="c.svg" style="width:80px">'), { kind: 'html', loadFont: loadCachedFont, files: [{ name: 'c.svg', data: new TextEncoder().encode(svg) }] });
    const png = await r.renderPageToPng(0, { dpi: 72 });
    const { PNG } = await import('pngjs');
    const img = PNG.sync.read(Buffer.from(png));
    let red = 0;
    for (let i = 0; i < img.data.length; i += 4) if (img.data[i] > 200 && img.data[i + 1] < 60 && img.data[i + 2] < 60) red++;
    expect(red).toBeGreaterThan(1000);
  });
});
