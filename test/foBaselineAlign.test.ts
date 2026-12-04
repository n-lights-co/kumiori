/**
 * 行内の要素の基線の揃え: alignment-baseline・alignment-adjust・dominant-baseline (XSL 1.1 §7.14.1・§7.14.2・§7.14.5)。
 * 子の auto の inline は親の基線の表 (字の大きさも) を受け継ぐので、alignment-baseline だけでは動かない。dominant-baseline で表を決め直すと、
 * その字の大きさの表の基線を、親の表の同じ名前の基線にそろえる。alignment-adjust の長さの正の値は、箱を上げる。https://www.w3.org/TR/xsl11/
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';
import { makeEngine } from './helpers';
import type { Area } from '../src/types';

let E: Awaited<ReturnType<typeof makeEngine>>;
beforeAll(async () => {
  E = await makeEngine();
});
const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
const fo = (body: string) =>
  `<?xml version="1.0"?><fo:root ${NS} font-size="20pt" line-height="30pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
  `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
/** 字 → 字の箱の上端の y (pt。基線と同じだけ動く) */
const baselines = (src: string) => {
  const r = importXslFo(fo(src), parse, { compat: 'spec' });
  const t = E.engine.layout(r.document);
  const out: Record<string, number> = {};
  const walk = (a: Area, y0: number) => {
    const g = a as unknown as { type: string; y: number; text?: string; baselineY?: number; children?: Area[] };
    const y = y0 + (g.y ?? 0);
    if (g.type === 'glyph' && g.text) out[g.text] = Math.round(y * 1000) / 1000;
    for (const c of g.children ?? []) walk(c, y);
  };
  walk(t.sheets[0].page.regionBody, 0);
  return { out, unsupported: r.report.unsupported };
};
const small = (attrs: string) => baselines(`<fo:block>A<fo:inline font-size="10pt" ${attrs}>b</fo:inline></fo:block>`);

describe('alignment-baseline・dominant-baseline・alignment-adjust', () => {
  it('alignment-baseline だけでは、親の基線の表のままなので動かない (§7.14.5 の auto)', () => {
    const a = small('');
    const b = small('alignment-baseline="central"');
    expect(b.out.b).toBeCloseTo(a.out.b, 3);
    expect(b.unsupported).toEqual({});
  });
  it('dominant-baseline で字の大きさの表に決め直し、alignment-baseline="central" で、小さい字の中央を親の中央の基線にそろえる (字が上がる)', () => {
    const a = small('');
    // dominant-baseline だけでは、そろえる基線は親の主な基線 (alphabetic) のまま
    expect(small('dominant-baseline="central"').out.b).toBeCloseTo(a.out.b, 3);
    const b = small('dominant-baseline="central" alignment-baseline="central"');
    expect(b.out.b).toBeLessThan(a.out.b - 1);
    // 親の主な基線を central にすれば、子は reset-size (字の大きさだけ決め直す) で、中央にそろう
    const c = baselines(`<fo:block>A<fo:inline dominant-baseline="central">x<fo:inline font-size="10pt" dominant-baseline="reset-size">b</fo:inline></fo:inline></fo:block>`);
    expect(c.out.b).toBeCloseTo(b.out.b, 3);
    // reset-size と alignment-baseline="text-before-edge": 上端をそろえる (中央より上)
    expect(small('dominant-baseline="reset-size" alignment-baseline="text-before-edge"').out.b).toBeLessThan(b.out.b);
  });
  it('alignment-adjust の長さの正の値は、箱を上げる。百分率は line-height に対する値', () => {
    const a = small('');
    expect(small('alignment-adjust="3pt"').out.b).toBeCloseTo(a.out.b - 3, 3);
    // 子の line-height は継承した 30pt。10% は 3pt
    expect(small('alignment-adjust="-10%"').out.b).toBeCloseTo(a.out.b + 3, 3);
  });
  it('読めない値は報告する', () => {
    expect(small('alignment-baseline="top" dominant-baseline="before-edge" alignment-adjust="x"').unsupported).toEqual({ 'alignment-baseline="top"': 1, 'dominant-baseline="before-edge"': 1, 'alignment-adjust="x"': 1 });
  });
});

describe('画像・fo:inline-container の揃え', () => {
  const SVG = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="10pt" height="10pt"/>')}`;
  /** 画像の上端の y と、字 A の上端の y */
  const imgTop = (attrs: string, compat: 'spec' | 'antenna' = 'spec', tag = 'graphic') => {
    const box = tag === 'graphic' ? `<fo:external-graphic src="${SVG}" content-width="10pt" content-height="10pt" ${attrs}/>` : `<fo:inline-container width="10pt" height="10pt" ${attrs}><fo:block/></fo:inline-container>`;
    const r = importXslFo(fo(`<fo:block>A${box}</fo:block>`), parse, { compat });
    const t = E.engine.layout(r.document);
    let img: number | undefined;
    let a: number | undefined;
    const walk = (x: Area, y0: number) => {
      const g = x as unknown as { type: string; y: number; text?: string; width?: number; children?: Area[] };
      const y = y0 + (g.y ?? 0);
      if (g.type === 'glyph' && g.text === 'A') a = y;
      if ((g.type === 'image' || (g.type === 'block' && Math.abs((g.width ?? 0) - 10) < 0.01)) && img === undefined) img = y;
      for (const c of g.children ?? []) walk(c, y);
    };
    walk(t.sheets[0].page.regionBody, 0);
    return { y: img!, a: a!, unsupported: r.report.unsupported };
  };
  it('alignment-adjust の長さは、画像・fo:inline-container を上げる (正の値)', () => {
    for (const tag of ['graphic', 'container']) {
      const base = imgTop('', 'spec', tag);
      const up = imgTop('alignment-adjust="3pt"', 'spec', tag);
      expect(up.unsupported).toEqual({});
      expect(base.y - up.y).toBeCloseTo(3, 3);
    }
  });
  it('仕様モードの alignment-baseline="central": 画像の下端 (そろえる点 after-edge) を、字の中央の基線にそろえる。互換モードは画像の中央', () => {
    const base = imgTop('');
    const spec = imgTop('alignment-baseline="central"');
    const ah = imgTop('alignment-baseline="central"', 'antenna');
    expect(spec.unsupported).toEqual({});
    // 仕様モード: 基線から中央の基線まで上がる (画像の高さによらない)。互換モード: 画像の中央を字の中央にそろえるので、上がる量が
    // 画像の高さの半分 (5pt) ほど少ない (字の中央の位置の決め方が違うので、ちょうど 5pt にはならない)
    expect(base.y - spec.y).toBeGreaterThan(3);
    expect(ah.y - spec.y).toBeGreaterThan(3);
    expect(ah.y - spec.y).toBeLessThan(7);
  });
  it('画像の alignment-adjust の基線の名前は、画像の箱から作る基線の表 (上端・中ほど・下端) の位置をそろえる点にする', () => {
    const base = imgTop('');
    const edge = (v: string) => imgTop(`alignment-adjust="${v}"`);
    // 上端 (before-edge・hanging) をいまの基線にそろえると、画像は高さ (10pt) だけ下がる。中ほど (central・middle・mathematical) は半分 (5pt)
    for (const v of ['before-edge', 'text-before-edge', 'hanging']) expect(edge(v).y - base.y).toBeCloseTo(10, 3);
    for (const v of ['central', 'middle', 'mathematical']) expect(edge(v).y - base.y).toBeCloseTo(5, 3);
    for (const v of ['after-edge', 'text-after-edge', 'ideographic', 'alphabetic', 'baseline']) expect(edge(v).y - base.y).toBeCloseTo(0, 3);
    // 互換モードも同じ
    expect(imgTop('alignment-adjust="central"', 'antenna').y - imgTop('', 'antenna').y).toBeCloseTo(5, 3);
  });
  it('画像の alignment-adjust の百分率は、画像の高さに対する比 (§7.14.1)', () => {
    const base = imgTop('');
    const r = imgTop('alignment-adjust="50%"');
    expect(r.unsupported).toEqual({});
    expect(base.y - r.y).toBeCloseTo(5, 3);
    expect(imgTop('alignment-adjust="-20%"').y - base.y).toBeCloseTo(2, 3);
  });
  it('alignment-baseline="central" と alignment-adjust="central": 画像の中ほどを、字の中央の基線にそろえる', () => {
    const a = imgTop('alignment-baseline="central"');
    const b = imgTop('alignment-baseline="central" alignment-adjust="central"');
    expect(b.y - a.y).toBeCloseTo(5, 3);
  });
});

describe('書体の BASE の表', () => {
  it('BASE の表の基線 (romn からの距離。em に対する比) を読む。表の無い書体は undefined', async () => {
    const fs = await import('node:fs');
    const fontkit = await import('fontkit');
    const { baseTableBaselines } = await import('../src/inlineFlatten');
    const file = ['.cache/fonts/NotoSansJP-Regular.ttf', '.cache/e2e-fonts/NotoSansJP-Regular.ttf'].find((f) => fs.existsSync(f));
    if (!file) return;
    const fk = (fontkit as unknown as { openSync: (p: string) => { unitsPerEm: number } }).openSync(file);
    expect(baseTableBaselines({ fk, unitsPerEm: fk.unitsPerEm }, 'horizontal-tb')).toEqual({ ideo: -0.12 });
    const arimo = ['.cache/fonts/Arimo-Regular.ttf'].find((f) => fs.existsSync(f));
    if (arimo) {
      const a = (fontkit as unknown as { openSync: (p: string) => { unitsPerEm: number } }).openSync(arimo);
      expect(baseTableBaselines({ fk: a, unitsPerEm: a.unitsPerEm }, 'horizontal-tb')).toBeUndefined();
    }
  });
});

describe('縦書きの行', () => {
  it('alignment-adjust の正の長さは、縦書き (tb-rl) では字を右 (行の上の側) へ動かす', () => {
    const xs = (attrs: string) => {
      const r = importXslFo(
        `<?xml version="1.0"?><fo:root ${NS} font-size="20pt" line-height="30pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body writing-mode="tb-rl"/></fo:simple-page-master></fo:layout-master-set>` +
          `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block>あ<fo:inline ${attrs}>い</fo:inline></fo:block></fo:flow></fo:page-sequence></fo:root>`,
        parse,
        { compat: 'spec' },
      );
      const t = E.engine.layout(r.document);
      const out: Record<string, number> = {};
      const walk = (a: Area, x0: number) => {
        const g = a as unknown as { type: string; x: number; text?: string; children?: Area[] };
        const x = x0 + (g.x ?? 0);
        if (g.type === 'glyph' && g.text) out[g.text] = x;
        for (const c of g.children ?? []) walk(c, x);
      };
      walk(t.sheets[0].page.regionBody, 0);
      return out;
    };
    const a = xs('');
    const b = xs('alignment-adjust="3pt"');
    // (行の上の側が広がるので、行ごと動くことがある。あ との差で見る)
    expect(b['い'] - b['あ'] - (a['い'] - a['あ'])).toBeCloseTo(3, 3);
    // 字の大きさの違う子: 縦書きの行は字を中央 (central) でそろえて置くので、central にそろえると、何も書かないときと同じ所。
    // alphabetic にそろえると、子の欧文の基線が親の欧文の基線に乗る (中央どうしの差は、親と子の central と alphabetic の差の違いの分)
    const small = (al: string) => {
      const g = xs(`font-size="8pt" dominant-baseline="alphabetic"${al ? ` alignment-baseline="${al}"` : ''}`);
      return g['い'] - g['あ'];
    };
    // central: 子の em の箱の中央が、親の中央に合う (字の左端の差は、em の箱の幅の差の半分)。直す前は、親と子の central の差の分だけ右へずれた
    expect(small('central')).toBeCloseTo((20 - 8) / 2, 3);
    // alphabetic (何も書かないときの baseline と同じ): 子の欧文の基線が、親の欧文の基線に乗る
    expect(small('alphabetic')).toBeCloseTo(small(''), 3);
    expect(small('central') - small('alphabetic')).toBeGreaterThan(1);
  });
});

describe('use-script と fo:character の auto', () => {
  it('dominant-baseline="use-script" は、中身の字の用字の基線を主な基線にする (和字は ideographic)', () => {
    const a = baselines('<fo:block>A<fo:inline font-size="10pt" dominant-baseline="ideographic">あ</fo:inline></fo:block>');
    const b = baselines('<fo:block>A<fo:inline font-size="10pt" dominant-baseline="use-script">あ</fo:inline></fo:block>');
    expect(b.out['あ']).toBeCloseTo(a.out['あ'], 3);
    expect(b.unsupported).toEqual({});
    // 欧字は alphabetic (書かないのと同じ)
    const c = baselines('<fo:block>A<fo:inline font-size="10pt" dominant-baseline="use-script">b</fo:inline></fo:block>');
    expect(c.out.b).toBeCloseTo(small('').out.b, 3);
  });
});

describe('互換モードの画像の箱の揃え', () => {
  it('alignment-baseline (central) に dominant-baseline・alignment-adjust を併せて書いても、箱の揃えを打ち消さない', () => {
    const bottom = (a: string) => {
      const src = `<?xml version="1.0"?><fo:root ${NS} font-size="10pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block>x<fo:instream-foreign-object ${a}><svg xmlns="http://www.w3.org/2000/svg" width="20pt" height="20pt"><rect width="20" height="20"/></svg></fo:instream-foreign-object>y</fo:block></fo:flow></fo:page-sequence></fo:root>`;
      const t = E.engine.layout(importXslFo(src, parse, { compat: 'antenna' }).document);
      let img = 0;
      let x = 0;
      const walk = (n: Area, y0: number) => {
        const g = n as unknown as { type: string; y?: number; height: number; text?: string; children?: Area[] };
        const y = y0 + (g.y ?? 0);
        if (g.type === 'image') img = y + g.height;
        if (g.type === 'glyph' && g.text === 'x') x = y;
        for (const c of g.children ?? []) walk(c, y);
      };
      walk(t.sheets[0].page.regionBody, 0);
      // 画像の下端の、字 x からの位置 (行の高さが変わっても比べられるように)
      return img - x;
    };
    const central = bottom('alignment-baseline="central"');
    expect(bottom('alignment-baseline="central" dominant-baseline="central"')).toBeCloseTo(central, 3);
    // alignment-adjust は、揃えた位置からのずらし (5pt 上げる)
    expect(bottom('alignment-baseline="central" alignment-adjust="5pt"')).toBeCloseTo(central - 5, 3);
  });
});
