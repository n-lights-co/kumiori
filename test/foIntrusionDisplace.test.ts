/**
 * intrusion-displace (XSL 1.1 §7.19.3): 回り込み (fo:float の start・end) が食い込んだときの、行とブロックのずらし方。
 * none: ずらさない・line: 行の端を食い込みに重ならないだけずらす・indent: line のずらしに加えて、値を書いたブロックの中の行どうしの端の違いを保つ・
 * block: ブロックの始めに重なる食い込みに、ブロックの端が重ならないだけずらす (ブロックのすべての行が、その幅になる)。
 * https://www.w3.org/TR/xsl11/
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
  `<?xml version="1.0"?><fo:root ${NS} font-size="10pt" line-height="12pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>` +
  `<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
/** 行の左端 (pt、本文の領域の左から) を、上から順に */
const lineXs = (a: Area, x0 = 0, out: number[] = []): number[] => {
  const g = a as unknown as { type: string; x: number; children?: Area[] };
  const x = x0 + (g.x ?? 0);
  if (g.type === 'line') out.push(Math.round(x * 100) / 100);
  for (const c of g.children ?? []) lineXs(c, x, out);
  return out;
};
const float = '<fo:float float="start"><fo:block-container width="20mm" height="30pt"><fo:block>F</fo:block></fo:block-container></fo:float>';
const text = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'.repeat(2);
const run = (attrs: string, inner = `<fo:block>${text}</fo:block>`) => {
  const r = importXslFo(fo(`${float}<fo:block ${attrs}>${inner}</fo:block>`), parse, { compat: 'spec' });
  const t = E.engine.layout(r.document);
  const rb = t.sheets[0].page.regionBody;
  return { xs: lineXs(rb, -rb.x).filter((_, k) => k > 0), unsupported: r.report.unsupported };
};
const W = (20 * 72) / 25.4;

describe('intrusion-displace', () => {
  it('line (初期値): 回り込みの横の行だけずらし、下の行はずらさない', () => {
    const { xs } = run('');
    expect(xs[0]).toBeCloseTo(W, 1);
    expect(xs[xs.length - 1]).toBeCloseTo(0, 1);
  });
  it('none: 行をずらさない', () => {
    const { xs, unsupported } = run('intrusion-displace="none"');
    expect(xs.every((x) => Math.abs(x) < 0.01)).toBe(true);
    expect(unsupported).toEqual({});
  });
  it('block: ブロックのすべての行を、回り込みの幅だけずらす', () => {
    const { xs } = run('intrusion-displace="block"');
    expect(xs.length).toBeGreaterThan(3);
    for (const x of xs) expect(x).toBeCloseTo(W, 1);
  });
  it('indent: 入れ子のブロックの字下げを、ずらした行の端からも保つ', () => {
    const inner = `<fo:block>${text.slice(0, 10)}</fo:block><fo:block start-indent="10mm">${text.slice(0, 10)}</fo:block>`;
    const line = run('', inner).xs;
    const ind = run('intrusion-displace="indent"', inner).xs;
    // line: 字下げした行 (10mm) も、回り込みの端 (20mm) にそろう。indent: 回り込みの端から 10mm 字下げする
    expect(line[1]).toBeCloseTo(W, 1);
    expect(ind[0]).toBeCloseTo(W, 1);
    expect(ind[1]).toBeCloseTo(W + (10 * 72) / 25.4, 1);
  });
  it('読めない値は報告する', () => {
    expect(run('intrusion-displace="sideways"').unsupported).toEqual({ 'intrusion-displace="sideways"': 1 });
  });
});

describe('fo:table・fo:list-block の clear (XSL 1.1 §7.19.1)', () => {
  const tableY = (clear: string) => {
    const tbl = `<fo:table ${clear} table-layout="fixed" width="30mm"><fo:table-column column-width="30mm"/><fo:table-body><fo:table-row><fo:table-cell><fo:block>T</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table>`;
    const r = importXslFo(fo(`${float}${tbl}`), parse, { compat: 'spec' });
    const t = E.engine.layout(r.document);
    const find = (a: Area, y0: number): number | undefined => {
      const g = a as unknown as { type: string; y: number; children?: Area[] };
      const y = y0 + (g.y ?? 0);
      if (g.type === 'table') return y;
      for (const c of g.children ?? []) {
        const v = find(c, y);
        if (v !== undefined) return v;
      }
      return undefined;
    };
    const rb = t.sheets[0].page.regionBody;
    return { y: find(rb, -rb.y)!, unsupported: r.report.unsupported };
  };
  it('clear="start" の表は、回り込みの下に置く。読み込みの報告に出さない', () => {
    expect(tableY('').y).toBeLessThan(1);
    const c = tableY('clear="start"');
    expect(c.y).toBeGreaterThanOrEqual(30 - 0.01);
    expect(c.unsupported).toEqual({});
  });
});

describe('intrusion-displace の auto と参照領域 (XSL 1.1 §7.19.3)', () => {
  const box = (attrs: string) => {
    const r = importXslFo(fo(`${float}<fo:block-container ${attrs}><fo:block>${text}</fo:block></fo:block-container>`), parse, { compat: 'spec' });
    const t = E.engine.layout(r.document);
    const rb = t.sheets[0].page.regionBody;
    return lineXs(rb, -rb.x).filter((_, k) => k > 0);
  };
  it('fo:block-container の auto は block と同じ: 回り込みの下の行も、コンテナーごとずれる', () => {
    const xs = box('');
    expect(xs.length).toBeGreaterThan(3);
    for (const x of xs) expect(x).toBeCloseTo(W, 1);
  });
  it('line を書けば、行だけをずらす', () => {
    const xs = box('intrusion-displace="line"');
    expect(xs[0]).toBeCloseTo(W, 1);
    expect(xs[xs.length - 1]).toBeCloseTo(0, 1);
  });
});

describe('表とセルの intrusion-displace (XSL 1.1 §7.19.3・§6.7.3・§6.7.10)', () => {
  // 2 列 (30mm ずつ) の表。最初のセルの中身は、回り込み (20mm) の横の 3 行より長い
  const cellText = 'あいうえおかきくけこさしすせそたちつてと';
  const table = (cellAttrs: string, compat: 'spec' | 'antenna' = 'spec') => {
    const tbl = `<fo:table width="60mm" table-layout="fixed"><fo:table-column column-width="30mm"/><fo:table-column column-width="30mm"/><fo:table-body><fo:table-row>` +
      `<fo:table-cell ${cellAttrs}><fo:block>${cellText}</fo:block></fo:table-cell><fo:table-cell><fo:block>${cellText.slice(0, 4)}</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table>`;
    const r = importXslFo(fo(`${float}${tbl}`), parse, { compat });
    const t = E.engine.layout(r.document);
    const rb = t.sheets[0].page.regionBody;
    const out: { tableX?: number; lines: Array<{ x: number; w: number }> } = { lines: [] };
    const walk = (a: Area, x0: number) => {
      const g = a as unknown as { type: string; x: number; width: number; children?: Area[] };
      const x = x0 + (g.x ?? 0);
      if (g.type === 'table') out.tableX = x;
      if (g.type === 'line' && out.tableX !== undefined) out.lines.push({ x: Math.round(x * 100) / 100, w: g.width });
      for (const c of g.children ?? []) walk(c, x);
    };
    walk(rb, -rb.x);
    return out;
  };
  const CW = (30 * 72) / 25.4;
  it('表のボックス (参照領域でない block-area) は動かさない。auto のセル (参照領域) は block: 内容のすべての行を、回り込みに重ならない幅にする', () => {
    const r = table('');
    expect(r.tableX).toBeCloseTo(0, 1);
    const first = r.lines.filter((l) => l.x < CW);
    expect(first.length).toBeGreaterThan(3);
    for (const l of first) {
      expect(l.x).toBeCloseTo(W, 1);
      expect(l.w).toBeCloseTo(CW - W, 1);
    }
    // 回り込みに重ならない 2 つ目のセルは、そのまま
    expect(r.lines.find((l) => l.x >= CW)!.x).toBeCloseTo(CW, 1);
    // 互換モードも同じ
    expect(table('', 'antenna').lines[0].x).toBeCloseTo(W, 1);
  });
  it('line を書いたセル: 回り込みの横の行だけずらし、下の行はずらさない', () => {
    const first = table('intrusion-displace="line"').lines.filter((l) => l.x < CW || Math.abs(l.x - W) < 0.01);
    expect(first[0].x).toBeCloseTo(W, 1);
    expect(first[first.length - 1].x).toBeCloseTo(0, 1);
  });
  it('fo:table-caption (参照領域: §6.7.5) の auto は block: 見出しのすべての行を、回り込みに重ならない幅にする', () => {
    const cap = (attrs: string) => {
      const tac = `<fo:table-and-caption><fo:table-caption ${attrs}><fo:block>${text}</fo:block></fo:table-caption><fo:table width="30mm" table-layout="fixed"><fo:table-column column-width="30mm"/><fo:table-body><fo:table-row><fo:table-cell><fo:block>T</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table></fo:table-and-caption>`;
      const r = importXslFo(fo(`${float}${tac}`), parse, { compat: 'spec' });
      const t = E.engine.layout(r.document);
      const rb = t.sheets[0].page.regionBody;
      return lineXs(rb, -rb.x).filter((_, k) => k > 0);
    };
    const xs = cap('');
    expect(xs.length).toBeGreaterThan(3);
    // 見出しの行 (表の T の行を除く) は、どれも回り込みの右
    for (const x of xs.slice(0, -1)) expect(x).toBeCloseTo(W, 1);
    // line を書けば、回り込みの下の行はずらさない
    const ln = cap('intrusion-displace="line"');
    expect(ln[0]).toBeCloseTo(W, 1);
    expect(ln[ln.length - 2]).toBeCloseTo(0, 1);
  });
  it('none を書いたセル: 回り込みに重ねたまま組む', () => {
    for (const l of table('intrusion-displace="none"').lines.filter((l) => l.x < CW)) expect(l.x).toBeCloseTo(0, 1);
  });
});

describe('表のセルの intrusion-displace: 行を置く位置の回り込み', () => {
  // ページの本文は 80mm × 80mm。回り込みは 20mm × 60mm
  const tall = '<fo:float float="start"><fo:block-container width="20mm" height="60mm"><fo:block>F</fo:block></fo:block-container></fo:float>';
  const cellText = 'あいうえおかきくけこさしすせそたちつてと';
  /** ページごとの、表の行の左端 (pt、本文の領域の左から) */
  const run = (rowAttrs: string, cellBody: string, before = '') => {
    const tbl = `<fo:table width="60mm" table-layout="fixed"><fo:table-column column-width="60mm"/><fo:table-body><fo:table-row ${rowAttrs}><fo:table-cell><fo:block>${cellBody}</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table>`;
    const r = importXslFo(fo(`${tall}${before}${tbl}`), parse, { compat: 'spec' });
    const t = E.engine.layout(r.document);
    return t.sheets.map((sh) => {
      const out: number[] = [];
      let inTable = false;
      const walk = (a: Area, x0: number) => {
        const g = a as unknown as { type: string; x: number; children?: Area[] };
        const x = x0 + (g.x ?? 0);
        const was = inTable;
        if (g.type === 'table') inTable = true;
        if (g.type === 'line' && inTable) out.push(Math.round(x * 100) / 100);
        for (const c of g.children ?? []) walk(c, x);
        inTable = was;
      };
      const rb = sh.page.regionBody;
      walk(rb, -rb.x);
      return out;
    });
  };
  it('次のページへ送った行は、送った先のページ (回り込みの無いページ) の幅で組む', () => {
    // 前のブロック (10 行 = 120pt) の後ろは、回り込み (上から 170pt) の横。keep-together の行 (10 行 = 120pt) は残り (106pt) に入らないので、次のページへ送る
    const before = Array.from({ length: 10 }, () => `<fo:block>前</fo:block>`).join('');
    const pages = run('keep-together.within-page="always"', Array.from({ length: 10 }, (_, k) => `<fo:block>行${k}</fo:block>`).join(''), before);
    expect(pages.length).toBe(2);
    expect(pages[0]).toEqual([]);
    expect(pages[1].length).toBeGreaterThan(0);
    for (const x of pages[1]) expect(x).toBeCloseTo(0, 1);
  });
  it('ページをまたいで分けた行: 最初の断片は回り込みを避け (auto は block)、続きの断片はセルの幅で組む', () => {
    const pages = run('', cellText.repeat(12));
    expect(pages.length).toBe(2);
    expect(pages[0].length).toBeGreaterThan(3);
    for (const x of pages[0]) expect(x).toBeCloseTo(W, 1);
    for (const x of pages[1]) expect(x).toBeCloseTo(0, 1);
  });
});

describe('表のセルの intrusion-displace: 組み直しの後の確かめ', () => {
  // ページの本文は 80mm × 80mm (226.8pt)
  const H = (80 * 72) / 25.4;
  type L = { page: number; x: number; y: number; text: string };
  const layout = (body: string) => {
    const r = importXslFo(fo(body), parse, { compat: 'spec' });
    const t = E.engine.layout(r.document);
    const lines: L[] = [];
    const absTexts: string[] = [];
    const textOf = (a: Area): string => {
      const g = a as unknown as { type: string; text?: string; children?: Area[] };
      return g.type === 'glyph' ? (g.text ?? '') : (g.children ?? []).map(textOf).join('');
    };
    t.sheets.forEach((sh, page) => {
      let inTable = false;
      const walk = (a: Area, x0: number, y0: number) => {
        const g = a as unknown as { type: string; x: number; y: number; children?: Area[] };
        const x = x0 + (g.x ?? 0);
        const y = y0 + (g.y ?? 0);
        const was = inTable;
        if (g.type === 'table') inTable = true;
        if (g.type === 'line' && inTable) lines.push({ page, x, y, text: textOf(a) });
        for (const c of g.children ?? []) walk(c, x, y);
        inTable = was;
      };
      const rb = sh.page.regionBody;
      walk(rb, -rb.x, -rb.y);
      for (const ab of sh.page.absoluteAreas) absTexts.push(textOf(ab));
    });
    return { lines, absTexts, warnings: t.warnings ?? [], pages: t.sheets.length };
  };
  const row = (cell: string) =>
    `<fo:table width="60mm" table-layout="fixed"><fo:table-column column-width="60mm"/><fo:table-body><fo:table-row keep-together.within-page="always"><fo:table-cell>${cell}</fo:table-cell></fo:table-row></fo:table-body></fo:table>`;
  it('組み直して入らなくなった行は、次のページへ送る (はみ出さない)', () => {
    // 1 ページ目: 10 行 (120pt) の後ろの 2 つ目の回り込み (60mm) は入らないので、2 ページ目の頭へ送る。
    // 行 (60mm 幅で 10 行 = 120pt) は 1 ページ目の残りに入らないので 2 ページ目へ送る。2 ページ目の回り込みの横 (40mm 幅) では 20 行 (240pt) になり、
    // ページに入らないので、さらに次のページへ送る
    const before = Array.from({ length: 10 }, () => '<fo:block>前</fo:block>').join('');
    const fl = '<fo:float float="start"><fo:block-container width="20mm" height="60mm"><fo:block>F</fo:block></fo:block-container></fo:float>';
    const cell = Array.from({ length: 10 }, (_, k) => `<fo:block>${'あいうえおかきくけこさしすせそ'.slice(0, 14)}${k % 10}</fo:block>`).join('');
    // 1 ページ目の頭には短い回り込み (10mm) を置く (行を組む見込みの位置は、その下なので、行はセルの幅で組む)
    const short = '<fo:float float="start"><fo:block-container width="20mm" height="10mm"><fo:block>S</fo:block></fo:block-container></fo:float>';
    const r = layout(`${short}${before}<fo:block>${fl}後</fo:block>${row(cell)}`);
    expect(r.lines.length).toBeGreaterThan(0);
    for (const l of r.lines) expect(l.y + 12).toBeLessThanOrEqual(H + 0.5);
    expect(r.warnings.filter((w) => JSON.stringify(w).includes('table-row-overflow'))).toEqual([]);
  });
  it('組み直した行のセルの中の絶対配置のボックスは、1 つだけ置く', () => {
    const tall = '<fo:float float="start"><fo:block-container width="20mm" height="60mm"><fo:block>F</fo:block></fo:block-container></fo:float>';
    const before = Array.from({ length: 10 }, () => '<fo:block>前</fo:block>').join('');
    const abs = '<fo:block-container absolute-position="absolute" top="5mm" left="5mm" width="10mm" height="10mm"><fo:block>ABS</fo:block></fo:block-container>';
    const cell = abs + Array.from({ length: 10 }, (_, k) => `<fo:block>行${k}</fo:block>`).join('');
    const r = layout(`${tall}${before}${row(cell)}`);
    expect(r.absTexts.filter((t) => t.includes('ABS')).length).toBe(1);
  });
});

describe('表のセルをほとんど覆う回り込み', () => {
  it('狭めた幅が字 2 つ分に満たないセルは、字を 1 つずつの行に崩さず、回り込みの下から組む', () => {
    const big = '<fo:block>HEAD<fo:float float="start"><fo:block-container width="60mm" height="30mm"><fo:block>F</fo:block></fo:block-container></fo:float></fo:block>';
    const table = '<fo:table table-layout="fixed" width="80mm"><fo:table-column column-width="40mm"/><fo:table-column column-width="40mm"/><fo:table-body><fo:table-row><fo:table-cell><fo:block>QRS</fo:block></fo:table-cell><fo:table-cell><fo:block>UVW</fo:block></fo:table-cell></fo:table-row></fo:table-body></fo:table>';
    const r = importXslFo(fo(big + table), parse, { compat: 'spec' });
    const t = E.engine.layout(r.document);
    expect(t.sheets).toHaveLength(1);
    const ys: Record<string, number[]> = {};
    const walk = (a: Area, y0: number) => {
      const g = a as unknown as { type: string; y: number; text?: string; children?: Area[] };
      const y = y0 + (g.y ?? 0);
      if (g.type === 'glyph' && g.text) (ys[g.text] ??= []).push(y);
      for (const c of g.children ?? []) walk(c, y);
    };
    walk(t.sheets[0].page.regionBody, 0);
    // 1 列目のセルの字は同じ行にある (直す前は、幅 0 で組み、1 字ずつの行になった)
    const cell = ['Q', 'R', 'S'].map((k) => ys[k]?.[0]);
    expect(new Set(cell.map((v) => v?.toFixed(2))).size).toBe(1);
  });
});


describe('絶対配置のコンテナーの clear', () => {
  it('絶対配置の fo:block-container に書いた clear は、後ろのブロックを回り込みの下へ下げない', () => {
    const zY = (clr: string) => {
      const body = `<fo:block><fo:float float="start"><fo:block-container width="30pt" height="50pt"><fo:block>F</fo:block></fo:block-container></fo:float>x</fo:block><fo:block-container ${clr} absolute-position="absolute" top="0pt" left="100pt"><fo:block>ABS</fo:block></fo:block-container><fo:block>z</fo:block>`;
      const t = E.engine.layout(importXslFo(fo(body), parse, { compat: 'spec' }).document);
      let y: number | undefined;
      const walk = (a: Area, y0: number) => {
        const g = a as unknown as { type: string; y: number; text?: string; children?: Area[] };
        const yy = y0 + (g.y ?? 0);
        if (g.type === 'glyph' && g.text === 'z') y = yy;
        for (const c of g.children ?? []) walk(c, yy);
      };
      walk(t.sheets[0].page.regionBody, 0);
      return y!;
    };
    expect(zY('clear="both"')).toBeCloseTo(zY(''), 3);
  });
});
