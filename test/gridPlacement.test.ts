/**
 * grid の項目の配置 (CSS Grid 1 §7.3・§7.5〜§7.7・§8.3〜§8.5) と、grid の性質のカスケード (値の検査・一括指定・計算値)
 */
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { cascadeStyles, isDroppedCssDeclaration, supportsCssDeclaration } from '../src/cssCascade';
import { cssLen } from '../src/cssText';
import { gridTracks } from '../src/gridTracks';
import { expandTrackList, implicitTrackSizes, parseGridAreas, parseGridLine, placeGridItems, type GridPlacementInput } from '../src/gridPlacement';

type It = Partial<GridPlacementInput['items'][number]>;
const place = (o: Partial<GridPlacementInput> & { its: It[] }) =>
  placeGridItems({
    columns: 'none',
    rows: 'none',
    areas: 'none',
    colTimes: 1,
    rowTimes: 1,
    column: false,
    dense: false,
    max: 10000,
    ...o,
    items: o.its.map((x) => ({ rs: 'auto', re: 'auto', cs: 'auto', ce: 'auto', ...x })),
  });
/** 項目ごとの [行の始め, 行の終わり, 列の始め, 列の終わり] (1 から数える線の番号ではなく、暗黙の grid の始めを 0 とする番号) */
const boxes = (p: ReturnType<typeof placeGridItems>) => p.items.map((b) => [b.r0, b.r1, b.c0, b.c1]);

describe('<grid-line> と領域の読み取り', () => {
  it('<grid-line> の文法 (§8.3)', () => {
    expect(parseGridLine('auto')).toEqual({ kind: 'auto' });
    expect(parseGridLine('3')).toEqual({ kind: 'line', n: 3 });
    expect(parseGridLine('-1')).toEqual({ kind: 'line', n: -1 });
    expect(parseGridLine('foo 2')).toEqual({ kind: 'line', n: 2, name: 'foo' });
    expect(parseGridLine('span 2')).toEqual({ kind: 'span', n: 2 });
    expect(parseGridLine('span foo')).toEqual({ kind: 'span', n: 1, name: 'foo' });
    expect(parseGridLine('2 span foo')).toBeUndefined();
    expect(parseGridLine('head')).toEqual({ kind: 'ident', name: 'head' });
    // 0 の整数・0 以下の span・span だけ・名前の span と auto は無効
    for (const bad of ['0', 'span 0', 'span -1', 'span', 'span auto', '1 2', 'a b', '']) expect(parseGridLine(bad)).toBeUndefined();
  });

  it('grid-template-areas (§7.3): 長方形の領域・「.」の並び・誤り', () => {
    const a = parseGridAreas(`"head head" "nav main" "foot ...."`)!;
    expect(a.rows).toBe(3);
    expect(a.cols).toBe(2);
    expect(a.areas.get('head')).toEqual({ r0: 0, r1: 1, c0: 0, c1: 2 });
    expect(a.areas.get('foot')).toEqual({ r0: 2, r1: 3, c0: 0, c1: 1 });
    // 長方形でない・行ごとに数が違う・誤りの字
    expect(parseGridAreas(`"a a" "a b"`)).toBeNull();
    expect(parseGridAreas(`"a b" "c"`)).toBeNull();
    expect(parseGridAreas(`"a # b"`)).toBeNull();
    expect(parseGridAreas('none')).toBeUndefined();
  });

  it('repeat() の線の名前は、繰り返してつなぐ (§7.2.3)', () => {
    const t = expandTrackList('[a] repeat(2, [b] 10px [c]) [d] 1fr', 1, 100);
    expect(t.sizes).toEqual(['10px', '10px', '1fr']);
    expect(t.names).toEqual([['a', 'b'], ['c', 'b'], ['c', 'd'], []]);
    expect(expandTrackList('repeat(auto-fill, 100px) 1fr', 3, 100)).toMatchObject({ sizes: ['100px', '100px', '100px', '1fr'], auto: [0, 3] });
  });

  it('暗黙の列の大きさ (§7.6): 前は並びの後ろから、後ろは前から', () => {
    expect(implicitTrackSizes('10px 20px 30px', 2, ['1fr'], 6)).toEqual(['20px', '30px', '1fr', '10px', '20px', '30px']);
  });
});

describe('配置の手順 (§8.5)', () => {
  it('自動の配置: 行を順に埋め、行は足していく', () => {
    const p = place({ columns: '1fr 1fr 1fr', its: [{}, {}, {}, {}] });
    expect(boxes(p)).toEqual([
      [0, 1, 0, 1],
      [0, 1, 1, 2],
      [0, 1, 2, 3],
      [1, 2, 0, 1],
    ]);
    expect([p.cols, p.rows]).toEqual([3, 2]);
  });

  it('grid-column: 1 / -1 は、明示の grid の全部の列を占める', () => {
    const p = place({ columns: '1fr 1fr 1fr', its: [{}, { cs: '1', ce: '-1' }, {}] });
    expect(boxes(p)).toEqual([
      [0, 1, 0, 1],
      [1, 2, 0, 3],
      [2, 3, 0, 1],
    ]);
  });

  it('名前の付いた領域に置く (grid-area: head は head-start / head-end の線)', () => {
    const p = place({ columns: '1fr 3fr', areas: `"head head" "nav main" "foot foot"`, its: [{ rs: 'foot', re: 'foot', cs: 'foot', ce: 'foot' }, { rs: 'head', re: 'head', cs: 'head', ce: 'head' }, { rs: 'main', re: 'main', cs: 'main', ce: 'main' }, {}] });
    expect(boxes(p)).toEqual([
      [2, 3, 0, 2],
      [0, 1, 0, 2],
      [1, 2, 1, 2],
      // 自動の項目は、空いた nav に入る
      [1, 2, 0, 1],
    ]);
  });

  it('無い名前の領域は、明示の grid の後ろの暗黙の線 (§8.3: 暗黙の線はどれもその名前を持つ)', () => {
    const p = place({ columns: '100px', its: [{ cs: 'nope', ce: 'nope' }] });
    // 列の線 1・2 が明示。nope-start も nope も無いので、「1 nope」= 明示の grid の後ろの最初の線 (3)。end も 3 なので span 1
    expect(boxes(p)).toEqual([[0, 1, 2, 3]]);
    expect(p.cols).toBe(3);
  });

  it('負の線・明示の grid の前の暗黙の列', () => {
    const p = place({ columns: '1fr 1fr', its: [{ cs: '-4', ce: 'span 1' }, {}] });
    // -4 は線 -1 (明示の grid の前に 1 本)。暗黙の grid は、その前の列を足す
    expect(p.colsBefore).toBe(1);
    expect(boxes(p)[0]).toEqual([0, 1, 0, 1]);
  });

  it('行の決まった項目 (§8.5 の 2)・列の決まった項目 (4)', () => {
    const p = place({ columns: 'repeat(3, 1fr)', its: [{ rs: '2' }, {}, { cs: '3' }, {}] });
    expect(boxes(p)).toEqual([
      [1, 2, 0, 1],
      [0, 1, 0, 1],
      [0, 1, 2, 3],
      [1, 2, 1, 2],
    ]);
  });

  it('sparse は前に戻らず、dense は空きを埋める', () => {
    const its: It[] = [{ ce: 'span 2' }, { ce: 'span 2' }, {}];
    expect(boxes(place({ columns: 'repeat(3, 1fr)', its }))).toEqual([
      [0, 1, 0, 2],
      [1, 2, 0, 2],
      [1, 2, 2, 3],
    ]);
    expect(boxes(place({ columns: 'repeat(3, 1fr)', dense: true, its }))).toEqual([
      [0, 1, 0, 2],
      [1, 2, 0, 2],
      [0, 1, 2, 3],
    ]);
  });

  it('grid-auto-flow: column は、列を順に埋める', () => {
    const p = place({ rows: '1fr 1fr', column: true, its: [{}, {}, {}] });
    expect(boxes(p)).toEqual([
      [0, 1, 0, 1],
      [1, 2, 0, 1],
      [0, 1, 1, 2],
    ]);
  });

  it('列の指定の無い grid の、自動の項目の span は、暗黙の列を足す', () => {
    const p = place({ its: [{ ce: 'span 3' }, {}] });
    expect(p.cols).toBe(3);
    expect(boxes(p)).toEqual([
      [0, 1, 0, 3],
      [1, 2, 0, 1],
    ]);
  });

  it('名前の付いた線と span (§8.3 の例: 8 列・A B C の 9 本の線)', () => {
    const columns = '[A] 10px [B] 10px [C] 10px [A] 10px [B] 10px [C] 10px [A] 10px [B] 10px [C]';
    const one = (cs: string, ce: string) => boxes(place({ columns, its: [{ cs, ce }] }))[0].slice(2);
    expect(one('4', 'auto')).toEqual([3, 4]);
    expect(one('auto', '6')).toEqual([4, 5]);
    expect(one('C', 'C -1')).toEqual([2, 8]);
    expect(one('C', 'span C')).toEqual([2, 5]);
    expect(one('span C', 'C -1')).toEqual([5, 8]);
    expect(one('5', 'C -1')).toEqual([4, 8]);
    expect(one('5', 'span C')).toEqual([4, 5]);
    expect(one('8', '8')).toEqual([7, 8]);
    expect(one('B 2', 'span 1')).toEqual([4, 5]);
  });
});

describe('grid の性質のカスケード', () => {
  const styleOf = (css: string) => {
    const doc = new DOMParser().parseFromString(`<html><head></head><body><div id="g"></div></body></html>`, 'text/html') as unknown as Document;
    const s = cascadeStyles(doc, `#g { ${css} }`, { viewport: { width: 600, height: 800 } });
    const st = s.style(doc.getElementsByTagName('div')[0]);
    return (p: string) => st.getPropertyValue(p);
  };

  it('grid-template の領域の書き方を、行・列・領域に分ける (§7.4)', () => {
    const c = styleOf(`grid-template: [top] "a a" 40px [mid] "b c" [bottom] / 1fr 2fr`);
    expect(c('grid-template-areas')).toBe('"a a" "b c"');
    expect(c('grid-template-rows')).toBe('[top] 40px [mid] auto [bottom]');
    expect(c('grid-template-columns')).toBe('1fr 2fr');
  });

  it('grid の一括指定 (§7.8): auto-flow の側が暗黙の大きさ', () => {
    const c = styleOf(`grid: auto-flow dense 50px / 1fr 1fr`);
    expect(c('grid-auto-flow')).toBe('row dense');
    expect(c('grid-auto-rows')).toBe('50px');
    expect(c('grid-template-columns')).toBe('1fr 1fr');
    expect(c('grid-template-rows')).toBe('none');
    const d = styleOf(`grid: 100px 1fr / auto-flow 2em`);
    expect(d('grid-auto-flow')).toBe('column');
    expect(d('grid-auto-columns')).toBe('32px');
    expect(d('grid-template-rows')).toBe('100px 1fr');
  });

  it('grid-area・grid-row の省いた値 (§8.4)', () => {
    const c = styleOf(`grid-area: head`);
    expect([c('grid-row-start'), c('grid-column-start'), c('grid-row-end'), c('grid-column-end')]).toEqual(['head', 'head', 'head', 'head']);
    const d = styleOf(`grid-area: 2 / 1 / span 2`);
    expect([d('grid-row-start'), d('grid-column-start'), d('grid-row-end'), d('grid-column-end')]).toEqual(['2', '1', 'span 2', 'auto']);
    const e = styleOf(`grid-row: a / 3`);
    expect([e('grid-row-start'), e('grid-row-end')]).toEqual(['a', '3']);
  });

  it('無効な値を捨てる: 知らない語・負の fit-content()・0 や小数の repeat()・長方形でない領域・0 の線', () => {
    for (const [p, v] of [
      ['grid-template-columns', 'masonry'],
      ['grid-template-columns', '1fr foo'],
      ['grid-template-columns', 'fit-content(-10px)'],
      ['grid-template-columns', 'repeat(0, 1fr)'],
      ['grid-template-columns', 'repeat(2.5, 1fr)'],
      ['grid-template-columns', 'repeat(-1, 1fr)'],
      ['grid-template-rows', 'repeat(2, repeat(2, 1fr))'],
      ['grid-template-areas', '"a a" "a b"'],
      ['grid-row-start', '0'],
      ['grid-auto-rows', 'repeat(2, 10px)'],
      ['grid-auto-flow', 'row column'],
    ])
      expect(isDroppedCssDeclaration(p, v), `${p}: ${v}`).toBe(true);
    for (const [p, v] of [
      ['grid-template-columns', 'repeat(auto-fill, minmax(100px, 1fr))'],
      ['grid-template-rows', '[a] 10px [b] minmax(min-content, 1fr) fit-content(20%)'],
      ['grid-template-areas', '"a a ." "b b ."'],
      ['grid-column-end', 'span foo 2'],
      ['grid-auto-flow', 'dense column'],
    ])
      expect(isDroppedCssDeclaration(p, v), `${p}: ${v}`).toBe(false);
  });

  it('repeat() の回数の数学の関数は、計算値で整数にする', () => {
    expect(styleOf('grid-template-columns: repeat(calc(1 + 1.4), 10px)')('grid-template-columns')).toBe('repeat(2, 10px)');
  });

  it('長さの指数と + の符号を読み、とても大きい長さは範囲に収める', () => {
    expect(cssLen('-0.0e0px')).toBe(-0);
    expect(cssLen('+5px')).toBe(3.75);
    expect(cssLen('1e3px')).toBe(750);
    expect(cssLen('1.2.3px')).toBeUndefined();
    expect(gridTracks('1e400px 1fr', 300, 0)[0]).toBeLessThan(1e8);
    expect(gridTracks('1e2px 1fr', 300, 0)).toEqual([75, 225]);
  });

  it('@supports: var() でない名前の関数 (-var()) は var() として扱わない', () => {
    expect(supportsCssDeclaration('grid-template-columns', '-var(--y)')).toBe(false);
    expect(supportsCssDeclaration('grid-template-columns', 'var(--y)')).toBe(true);
  });
});
