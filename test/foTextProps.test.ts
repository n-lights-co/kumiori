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
  it('letter-spacing を長さで書いた両端揃えの段落も、語間を広げて行の右端を揃える (最後の行を除く。§7.17.2・§7.17.8)', () => {
    const t = E.engine.layout(imp(`<fo:block-container width="120pt"><fo:block text-align="justify" letter-spacing="1pt">aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii</fo:block></fo:block-container>`).document);
    // 行ごとの最後の字の右端
    const rights: number[] = [];
    const walk = (a: Area, x0: number, line: { r: number } | undefined) => {
      const g = a as unknown as { type: string; x?: number; width?: number; children?: Area[] };
      const x = x0 + (g.x ?? 0);
      if (g.type === 'line') {
        const l = { r: 0 };
        for (const c of g.children ?? []) walk(c, x, l);
        rights.push(l.r);
        return;
      }
      if (g.type === 'glyph' && line) line.r = Math.max(line.r, x + (g.width ?? 0));
      for (const c of g.children ?? []) walk(c, x, line);
    };
    walk(t.sheets[0].page.regionBody, 0, undefined);
    expect(rights.length).toBeGreaterThan(2);
    // 最後の行を除く行は、同じ右端にそろう (字間の 1pt の分を除けば、ほぼ 120pt)
    const body = rights.slice(0, -1);
    expect(Math.max(...body) - Math.min(...body)).toBeLessThan(1.5);
  });
  it('suppress-at-line-break="suppress" の fo:character は、段落の最初の行の始めと、行の終わりでも捨てる (§7.17.3)', () => {
    const x = '<fo:character character="x" suppress-at-line-break="suppress"/>';
    const t = E.engine.layout(imp(`<fo:block-container width="60pt"><fo:block>${x}aaaa${x}</fo:block><fo:block>aaaaaaa ${x} bbbbbbb</fo:block></fo:block-container>`).document);
    const lines: string[] = [];
    const walk = (a: Area, l: { s: string } | undefined) => {
      const g = a as unknown as { type: string; text?: string; children?: Area[] };
      if (g.type === 'line') {
        const o = { s: '' };
        for (const c of g.children ?? []) walk(c, o);
        lines.push(o.s);
        return;
      }
      if (g.type === 'glyph' && l) l.s += g.text ?? '';
      for (const c of g.children ?? []) walk(c, l);
    };
    walk(t.sheets[0].page.regionBody, undefined);
    // 直す前は、段落の最初の行の始めの x が残った
    expect(lines[0]).toBe('aaaa');
    expect(lines.join('|')).not.toMatch(/x(\||$)/);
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

describe('keep-together.within-line の行内の要素', () => {
  it('幅の狭い fo:inline-container の中でも、字の途中で分けずにはみ出す (§7.20.3)', () => {
    const t = E.engine.layout(
      imp(`<fo:block>test<fo:inline-container width="0pt" height="0pt"><fo:block><fo:inline keep-together.within-line="always">(#10000)</fo:inline></fo:block></fo:inline-container> after</fo:block>`).document,
    );
    // 直す前は、幅 0 の中で 1 字ずつの行に崩れた (8 行)
    const inner = JSON.stringify(t.sheets[0].page.regionBody).split('"type":"line"').length - 1;
    expect(inner).toBe(2);
  });
});

describe('axf:inline-overflow-align (fo:inline-container の中身のはみ出し)', () => {
  const AXF = 'xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions"';
  const doc = (body: string, compat: 'spec' | 'antenna') => importXslFo(fo(body).replace(`<fo:root ${NS}`, `<fo:root ${NS} ${AXF}`), parse, { compat }).document;
  // 字の葉の、ページの上の x の範囲
  const glyphRange = (body: string, compat: 'spec' | 'antenna' = 'spec') => {
    const t = E.engine.layout(doc(body, compat));
    let lo = Infinity;
    let hi = -Infinity;
    const walk = (a: Area, x: number) => {
      const ax = x + a.x;
      if (a.type === 'glyph') {
        lo = Math.min(lo, ax);
        hi = Math.max(hi, ax + a.width);
      }
      const inner = ax + (a.border.left?.width ?? 0) + a.padding.left;
      for (const c of (a as { children?: Area[] }).children ?? []) walk(c, inner);
    };
    const rb = t.sheets[0].page.regionBody as Area;
    walk(rb, 0);
    return { lo, hi };
  };
  // 本文の領域: 10mm から 90mm (28.35pt から 255.12pt)
  const L = 28.3465;
  const R = 255.1181;
  const box = (attr: string, align: string) =>
    `<fo:inline-container width="0pt" height="0pt"${attr}><fo:block text-align="${align}"><fo:inline keep-together.within-line="always">(#10000)</fo:inline></fo:block></fo:inline-container>`;
  it('end: 参照領域の終わりの端からはみ出す中身を、端に収まるようにずらす。指定が無ければはみ出す', () => {
    const body = (attr: string) => `<fo:block text-align="end">test${box(attr, 'start')}</fo:block>`;
    expect(glyphRange(body('')).hi).toBeGreaterThan(R + 10);
    expect(glyphRange(body(' axf:inline-overflow-align="end"')).hi).toBeCloseTo(R, 1);
    expect(glyphRange(body(' axf:inline-overflow-align="right"')).hi).toBeCloseTo(R, 1);
    // normal はずらさない。はみ出さなければずらさない
    expect(glyphRange(body(' axf:inline-overflow-align="normal"')).hi).toBeGreaterThan(R + 10);
    expect(glyphRange(`<fo:block>a${box(' axf:inline-overflow-align="end"', 'start')}</fo:block>`).lo).toBeLessThan(L + 20);
  });
  it('start: 参照領域の始めの端からはみ出す中身 (互換モードの、終わりにそろえた収まらない行) を、端に収まるようにずらす', () => {
    const body = (attr: string) => `<fo:block>${box(attr, 'end')} test</fo:block>`;
    // 互換モード: 収まらない行も終わりにそろえるので、幅 0 の箱の中身は始めの側 (左) へはみ出す
    expect(glyphRange(body(''), 'antenna').lo).toBeLessThan(L - 10);
    expect(glyphRange(body(' axf:inline-overflow-align="start"'), 'antenna').lo).toBeCloseTo(L, 1);
    expect(glyphRange(body(' axf:inline-overflow-align="left"'), 'antenna').lo).toBeCloseTo(L, 1);
    // 仕様モード: 収まらない行は始めにそろえる (CSS Text 3 §6.1 と同じ) ので、はみ出さない
    expect(glyphRange(body(''), 'spec').lo).toBeGreaterThanOrEqual(L - 0.01);
  });
});
