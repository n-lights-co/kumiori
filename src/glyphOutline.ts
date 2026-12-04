/**
 * glyphOutline — 字の領域 (GlyphArea) の字形の輪郭を、Sheet の座標の図形 (3 次ベジェの輪郭) にする。
 * 背景を字の形で切り抜くとき (CSS の background-clip: text。CSS Backgrounds 4 §2.1) に、字を描く命令で切り抜けない描画先
 * (Canvas・SVG・PNG。PDF は、透明を平らにする出力などで、字の描画モード 7 を使えないとき) が使う。
 * 字の描く原点への変換は、字を描くときと同じ順 (位置 → 回転 → 横の伸縮 → 疑似斜体。pageRaster.ts の drawGlyph)。
 * 疑似太字のなぞりの太さは足さない (切り抜きの形は字の輪郭)
 */
import type { FontManager } from './fontManager';
import { ITALIC_SLANT, type ClipGlyph, type PathSeg } from './paint';
import { areaGlyphs, colorFontOf } from './colorGlyph';
import { IDENTITY, mul, transformSegs, type Matrix } from './matrix';
import type { GlyphArea } from './types';

type GlyphCommand = { command: string; args: number[] };

/** 書体の字形の輪郭 (書体の単位。y 上向き) */
function glyphSegs(fk: unknown, id: number): PathSeg[] {
  let cmds: GlyphCommand[];
  try {
    cmds = (fk as { getGlyph(id: number): { path: { commands: GlyphCommand[] } } }).getGlyph(id).path.commands;
  } catch {
    return [];
  }
  const out: PathSeg[] = [];
  let ux = 0;
  let uy = 0;
  for (const c of cmds) {
    const a = c.args;
    if (c.command === 'moveTo') {
      out.push({ op: 'M', x: a[0], y: a[1] });
      [ux, uy] = [a[0], a[1]];
    } else if (c.command === 'lineTo') {
      out.push({ op: 'L', x: a[0], y: a[1] });
      [ux, uy] = [a[0], a[1]];
    } else if (c.command === 'quadraticCurveTo') {
      // 2 次ベジェ → 3 次ベジェ (制御点を 2/3 の所に)
      out.push({ op: 'C', x1: ux + ((a[0] - ux) * 2) / 3, y1: uy + ((a[1] - uy) * 2) / 3, x2: a[2] + ((a[0] - a[2]) * 2) / 3, y2: a[3] + ((a[1] - a[3]) * 2) / 3, x: a[2], y: a[3] });
      [ux, uy] = [a[2], a[3]];
    } else if (c.command === 'bezierCurveTo') {
      out.push({ op: 'C', x1: a[0], y1: a[1], x2: a[2], y2: a[3], x: a[4], y: a[5] });
      [ux, uy] = [a[4], a[5]];
    } else if (c.command === 'closePath') out.push({ op: 'Z' });
  }
  return out;
}

/** 字の領域 g (左上が Sheet の座標 (x, y)) の字形の輪郭。m は、さらに外の座標の変換 (箱の transform など) */
export function glyphAreaOutline(fonts: FontManager, g: GlyphArea, x: number, y: number, m: Matrix = IDENTITY): PathSeg[] {
  let f: ReturnType<FontManager['get']>;
  try {
    f = fonts.get(g.fontFamily, g.fontWeight);
  } catch {
    return [];
  }
  let t = mul(m, [1, 0, 0, 1, x + g.baselineX, y + g.baselineY]);
  if (g.rotation) {
    const r = (g.rotation * Math.PI) / 180;
    t = mul(t, [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]);
  }
  if (g.scaleX !== 1) t = mul(t, [g.scaleX, 0, 0, 1, 0, 0]);
  if (g.italic) t = mul(t, [1, 0, -ITALIC_SLANT, 1, 0, 0]);
  const k = g.fontSize / f.unitsPerEm;
  const cf = colorFontOf(f);
  const out: PathSeg[] = [];
  for (const gl of areaGlyphs(g, f)) {
    let segs = glyphSegs(f.fk, gl.id);
    // 色つきの字形の書体で、字形の番号に輪郭の無いもの (COLR の層だけの字など): 色つきの字形の外形
    if (!segs.length && cf) segs = cf.outline(gl.id);
    if (segs.length) out.push(...transformSegs(segs, mul(t, [k, 0, 0, -k, gl.u * k, -gl.v * k])));
  }
  return out;
}

/** 切り抜きの字の並びの輪郭 (Painter.clipGlyphs の、輪郭で切り抜く描画先が使う) */
export function clipGlyphsOutline(fonts: FontManager, glyphs: readonly ClipGlyph[]): PathSeg[] {
  const out: PathSeg[] = [];
  for (const c of glyphs) out.push(...glyphAreaOutline(fonts, c.g, c.x, c.y, c.m));
  return out;
}
