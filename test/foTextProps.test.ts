/**
 * XSL-FO の字の性質: text-shadow (§7.17.5)・font-size-adjust (§7.9.6)・font-selection-strategy (§7.9.3)・score-spaces (§7.30.15)・
 * text-altitude・text-depth (§7.29.4・§7.29.5)・fo:character の suppress-at-line-break (§7.17.3)・treat-as-word-space (§7.17.7)・
 * glyph-orientation-horizontal (§7.29.2)・clip (§7.21.1)。https://www.w3.org/TR/xsl11/
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';
import { makeEngine } from './helpers';
import type { Area, LBlock } from '../src/types';

let E: Awaited<ReturnType<typeof makeEngine>>;
beforeAll(async () => {
  E = await makeEngine();
});
const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root ${NS} font-size="10pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
  `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
const imp = (body: string) => importXslFo(fo(body), parse, { compat: 'spec' });
const first = (body: string) => imp(body).document.sequences[0].flow.children[0] as LBlock;

describe('読み込み', () => {
  it('text-shadow は影の並び。色を書かない影は要素の色', () => {
    expect(first('<fo:block color="#ff0000" text-shadow="1pt 2pt 3pt, #0000ff -1pt 0pt">a</fo:block>').textShadow).toEqual([
      { dx: 1, dy: 2, color: '#ff0000', blur: 3 },
      { dx: -1, dy: 0, color: '#0000ff' },
    ]);
    expect(first('<fo:block text-shadow="none">a</fo:block>').textShadow).toEqual([]);
    expect(imp('<fo:block text-shadow="1pt">a</fo:block>').report.unsupported).toEqual({ 'text-shadow="1pt"': 1 });
  });
  it('font-size-adjust の数は x の高さの比', () => {
    expect(first('<fo:block font-size-adjust="0.5">a</fo:block>').fontSizeAdjust).toEqual({ metric: 'ex-height', value: 0.5 });
    expect(first('<fo:block font-size-adjust="none">a</fo:block>').fontSizeAdjust).toBeNull();
  });
  it('font-selection-strategy は値だけを確かめる (どちらも字ごとに選ぶ)', () => {
    expect(imp('<fo:block font-selection-strategy="character-by-character">a</fo:block>').report.unsupported).toEqual({});
    expect(imp('<fo:block font-selection-strategy="x">a</fo:block>').report.unsupported).toEqual({ 'font-selection-strategy="x"': 1 });
  });
  it('font の略記のシステムのフォントの語は、sans-serif の medium (small-caption は smaller)', () => {
    // 書体は font="12pt sans-serif" と書いたときと同じ
    const b = first('<fo:block font-size="8pt"><fo:block font="caption">a</fo:block></fo:block>');
    expect(JSON.stringify(b)).toBe(JSON.stringify(first('<fo:block font-size="8pt"><fo:block font="12pt sans-serif">a</fo:block></fo:block>')));
    expect(imp('<fo:block font="status-bar">a</fo:block>').report.unsupported).toEqual({});
  });
  it('text-altitude・text-depth の長さとパーセント (字の大きさに対する値)', () => {
    const b = first('<fo:block text-altitude="12pt" text-depth="50%">a</fo:block>');
    expect([b.textAltitude, b.textDepth]).toEqual([12, 5]);
  });
});

describe('組版', () => {
  /** 1 行目の字の箱の上端 (pt。本文の領域の上から) */
  const glyphTop = (attrs: string) => {
    const t = E.engine.layout(imp(`<fo:block line-height="20pt" ${attrs}>a</fo:block>`).document);
    let top: number | undefined;
    const walk = (a: Area, y0: number) => {
      const g = a as unknown as { type: string; y: number; children?: Area[] };
      const y = y0 + (g.y ?? 0);
      if (g.type === 'glyph' && top === undefined) top = y;
      for (const c of g.children ?? []) walk(c, y);
    };
    const rb = t.sheets[0].page.regionBody;
    walk(rb, -rb.y);
    return top!;
  };
  it('text-altitude・text-depth は、行の矩形の字の上下になり、行の中の基線の位置を変える (§4.5: 半行間は line-height − (上 + 下) の半分)', () => {
    // 上 16pt・下 0pt: 半行間 (20 − 16) / 2 = 2pt、基線は行の上から 18pt。上 4pt・下 12pt: 基線は 2 + 4 = 6pt
    const hi = glyphTop('text-altitude="16pt" text-depth="0pt"');
    const lo = glyphTop('text-altitude="4pt" text-depth="12pt"');
    expect(hi - lo).toBeCloseTo(12, 3);
  });
  it('score-spaces="false" は空白の字に下線を引かない', () => {
    const lines = (attrs: string) => {
      const t = E.engine.layout(imp(`<fo:block text-decoration="underline" ${attrs}>ab cd</fo:block>`).document);
      return JSON.stringify(t.sheets[0].page.regionBody).split('"backgroundColor"').length;
    };
    expect(lines('score-spaces="false"')).toBeGreaterThan(lines(''));
  });
  /** 字の箱の x (pt) の並び */
  const glyphXs = (body: string, width = '80mm') => {
    const t = E.engine.layout(imp(`<fo:block-container width="${width}">${body}</fo:block-container>`).document);
    const xs: { x: number; y: number }[] = [];
    const walk = (a: Area, x0: number, y0: number) => {
      const g = a as unknown as { type: string; x: number; y: number; children?: Area[] };
      const x = x0 + (g.x ?? 0);
      const y = y0 + (g.y ?? 0);
      if (g.type === 'glyph') xs.push({ x, y });
      for (const c of g.children ?? []) walk(c, x, y);
    };
    walk(t.sheets[0].page.regionBody, 0, 0);
    return xs;
  };
  it('treat-as-word-space="true" の字に word-spacing を足し、"false" の空白には足さない', () => {
    const w = (attrs: string) => {
      const g = glyphXs(`<fo:block word-spacing="10pt">a<fo:character character="-" ${attrs}/>b</fo:block>`);
      return g[g.length - 1].x - g[0].x;
    };
    expect(w('treat-as-word-space="true"') - w('')).toBeCloseTo(10, 3);
    const s = (attrs: string) => {
      const g = glyphXs(`<fo:block word-spacing="10pt">a<fo:character character=" " ${attrs}/>b</fo:block>`);
      return g[g.length - 1].x - g[0].x;
    };
    expect(s('') - s('treat-as-word-space="false"')).toBeCloseTo(10, 3);
  });
  it('suppress-at-line-break="suppress" の字は行の始めで捨て、"retain" の空白は行の終わりでも捨てない', () => {
    // 幅に aaaa だけが入る: 2 行目の始めの x は、suppress なら捨てる (字の箱が 1 つ減る)
    const n = (attrs: string) => glyphXs(`<fo:block>aaaa <fo:character character="x" ${attrs}/>bbbb</fo:block>`, '12mm').length;
    expect(n('suppress-at-line-break="suppress"')).toBe(n('') - 1);
    // 行の終わりの空白の字: retain なら残る (text-align="end" で、前の字が空白の幅だけ左に寄る)
    const last = (attrs: string) => {
      const g = glyphXs(`<fo:block text-align="end">aaaa<fo:character character=" " ${attrs}/></fo:block>`);
      return g.filter((p) => p.y === g[0].y).map((p) => p.x);
    };
    const kept = last('suppress-at-line-break="retain"');
    const cut = last('');
    expect(kept[3]).toBeLessThan(cut[3]);
  });
  it('suppress-at-line-break・treat-as-word-space の値の誤りを報告する', () => {
    expect(imp('<fo:block><fo:character character="a" suppress-at-line-break="x" treat-as-word-space="y"/></fo:block>').report.unsupported).toEqual({
      'suppress-at-line-break="x"': 1,
      'treat-as-word-space="y"': 1,
    });
  });
  it('glyph-orientation-horizontal は字を回し、90・270 度の字の送りを 1 em にする', () => {
    const glyphs = (attrs: string) => {
      const t = E.engine.layout(imp(`<fo:block font-size="10pt" ${attrs}>WiW</fo:block>`).document);
      const out: { x: number; rotation: number; width: number }[] = [];
      const walk = (a: Area, x0: number) => {
        const g = a as unknown as { type: string; x: number; rotation: number; width: number; children?: Area[] };
        const x = x0 + (g.x ?? 0);
        if (g.type === 'glyph') out.push({ x, rotation: g.rotation, width: g.width });
        for (const c of g.children ?? []) walk(c, x);
      };
      walk(t.sheets[0].page.regionBody, 0);
      return out;
    };
    const plain = glyphs('');
    expect(plain.map((g) => g.rotation)).toEqual([0, 0, 0]);
    const r90 = glyphs('glyph-orientation-horizontal="90deg"');
    expect(r90.map((g) => g.rotation)).toEqual([90, 90, 90]);
    expect(r90[1].x - r90[0].x).toBeCloseTo(10, 3);
    expect(r90[2].x - r90[1].x).toBeCloseTo(10, 3);
    // 180 度は送りを変えない。-90deg は 270 度に丸める
    const r180 = glyphs('glyph-orientation-horizontal="180deg"');
    expect(r180.map((g) => g.rotation)).toEqual([180, 180, 180]);
    expect(r180[1].x - r180[0].x).toBeCloseTo(plain[1].x - plain[0].x, 3);
    expect(glyphs('glyph-orientation-horizontal="-90deg"').map((g) => g.rotation)).toEqual([270, 270, 270]);
    expect(imp('<fo:block glyph-orientation-horizontal="x">a</fo:block>').report.unsupported).toEqual({ 'glyph-orientation-horizontal:x': 1 });
  });
  it('clip は overflow が visible でない箱を、それぞれの辺から測った矩形で切り抜く (CSS2 §11.1.2)', () => {
    const rect = (attrs: string) => {
      const t = E.engine.layout(imp(`<fo:block-container width="50pt" height="40pt" ${attrs}><fo:block>a</fo:block></fo:block-container>`).document);
      let r: unknown;
      const walk = (a: Area) => {
        const g = a as unknown as { clipRect?: unknown; children?: Area[] };
        if (g.clipRect && r === undefined) r = g.clipRect;
        for (const c of g.children ?? []) walk(c);
      };
      walk(t.sheets[0].page.regionBody);
      return r;
    };
    expect(rect('overflow="hidden" clip="rect(1pt, 2pt, 3pt, 4pt)"')).toEqual({ x: 4, y: 1, width: 44, height: 36 });
    expect(rect('overflow="hidden" clip="rect(1pt auto auto 4pt)"')).toEqual({ x: 4, y: 1, width: 46, height: 39 });
    // overflow="visible" では効かない
    expect(rect('clip="rect(1pt, 2pt, 3pt, 4pt)"')).toBeUndefined();
    expect(imp('<fo:block-container overflow="hidden" clip="rect(1pt)"><fo:block/></fo:block-container>').report.unsupported).toEqual({ 'clip:rect(1pt)': 1 });
  });
  it('letter-spacing.minimum: 両端揃えの行では、字間を .optimum − .minimum まで詰めて、語を行に収める (§7.17.2)', () => {
    const lines = (attrs: string, width: string) => {
      const t = E.engine.layout(imp(`<fo:block-container width="${width}"><fo:block text-align="justify" letter-spacing="2pt" ${attrs}>aaaa bbbb cccc dddd eeee ffff gggg hhhh</fo:block></fo:block-container>`).document);
      return JSON.stringify(t.sheets[0].page.regionBody).split('"type":"line"').length - 1;
    };
    // 幅を少しずつ変え、詰めると行の数が減る幅があることを確かめる (詰めないときより多くはならない)
    let fewer = false;
    for (let w = 40; w <= 90; w += 2) {
      const a = lines('', `${w}mm`);
      const b = lines('letter-spacing.minimum="0pt"', `${w}mm`);
      expect(b).toBeLessThanOrEqual(a);
      if (b < a) fewer = true;
    }
    expect(fewer).toBe(true);
    expect(imp('<fo:block letter-spacing="1pt" letter-spacing.minimum="0pt">a</fo:block>').report.unsupported).toEqual({});
  });
  it('glyph-orientation-vertical の 180deg は立てた字を、270deg は倒した字を、さらに 180 度回す (§7.29.3)', () => {
    const rots = (deg: string) => {
      const t = E.engine.layout(imp(`<fo:block-container writing-mode="tb-rl" height="60pt"><fo:block glyph-orientation-vertical="${deg}">あA</fo:block></fo:block-container>`).document);
      const out: number[] = [];
      const walk = (a: Area) => {
        const g = a as unknown as { type: string; rotation: number; children?: Area[] };
        if (g.type === 'glyph') out.push(g.rotation);
        for (const c of g.children ?? []) walk(c);
      };
      walk(t.sheets[0].page.regionBody);
      return out;
    };
    expect(rots('0deg')).toEqual([0, 0]);
    expect(rots('180deg')).toEqual([180, 180]);
    expect(rots('90deg')).toEqual([90, 90]);
    expect(rots('270deg')).toEqual([270, 270]);
    expect(imp('<fo:block glyph-orientation-vertical="180deg">a</fo:block>').report.unsupported).toEqual({});
  });
});
