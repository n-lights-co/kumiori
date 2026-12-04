/**
 * XSL-FO のアンテナハウスのフロートの拡張 (axf:float・axf:float-x・-y・-reference・-move・-wrap。design/ah-float-extensions.md)。
 * 接頭辞の付いた名前なので、どのモードでも読む
 */
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';
import type { LFloat } from '../src/types';

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const fo = (attrs: string) =>
  `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions"><fo:layout-master-set><fo:simple-page-master master-name="m"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block>a<fo:float ${attrs}><fo:block>f</fo:block></fo:float>b</fo:block></fo:flow></fo:page-sequence></fo:root>`;

function floatOf(attrs: string, compat: 'spec' | 'antenna' = 'spec') {
  const r = importXslFo(fo(attrs), parse, { compat } as never);
  let f: LFloat | undefined;
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    if ((n as LFloat).type === 'float') f = n as LFloat;
    for (const v of Object.values(n)) if (v && typeof v === 'object') walk(v);
  };
  walk(r.document);
  return { f: f!, unsupported: Object.keys(r.report.unsupported) };
}

describe('axf:float-*', () => {
  it('axf:float-x・-y の無い標準の float に書いた axf:float-move などは、黙って捨てずに読まなかったものとして数える', () => {
    expect(floatOf('float="start" axf:float-move="next"').unsupported.join()).toContain('axf:float-move');
    expect(floatOf('float="end" axf:float-wrap="skip"').unsupported.join()).toContain('axf:float-wrap');
    // float-x のあるものは組む (数えない)
    expect(floatOf('axf:float-x="end" axf:float-move="keep"').unsupported.join()).not.toContain('axf:float-move');
  });
  it('float-x の値を、アンカーの高さの横の回り込みの側にする (float-y が none のとき)', () => {
    for (const [x, side] of [['start', 'start'], ['end', 'end'], ['left', 'start'], ['right', 'end'], ['inside', 'inside'], ['outside', 'outside'], ['center', 'center'], ['alternate', 'alternate'], ['column-outside', 'column-outside']]) {
      for (const compat of ['spec', 'antenna'] as const) {
        const r = floatOf(`axf:float-x="${x}"`, compat);
        expect(r.f.float, `${x} ${compat}`).toBe(side);
        expect(r.unsupported.filter((u) => u.includes('float')), x).toEqual([]);
      }
    }
  });
  it('一括指定 axf:float を振り分ける: 参照領域の column と上端は段の上の前方 float、個別の指定が勝つ', () => {
    expect(floatOf('axf:float="column top"').f).toMatchObject({ float: 'before', beforeInColumn: true });
    expect(floatOf('axf:float="page top"').f.float).toBe('before');
    expect(floatOf('axf:float="page top"').f.beforeInColumn).toBeUndefined();
    expect(floatOf('axf:float="before column auto-move"').f).toMatchObject({ float: 'before', beforeInColumn: true });
    expect(floatOf('axf:float="bottom"').f.float).toBe('after');
    expect(floatOf('axf:float="multicol left top" axf:float-y="none"').f.float).toBe('start');
  });
  it('参照領域の角 (float-y が top・center・bottom で float-x がある) は、横の回り込みを段の上端・中央・下端に置く', () => {
    for (const [y, at] of [['top', 'top'], ['before', 'top'], ['center', 'center'], ['bottom', 'bottom'], ['after', 'bottom']]) {
      const r = floatOf(`axf:float-x="right" axf:float-y="${y}"`);
      expect(r.f, y).toMatchObject({ float: 'end', atY: at });
      expect(r.unsupported.filter((u) => u.includes('float')), y).toEqual([]);
    }
    expect(floatOf('axf:float="page inside center"').f).toMatchObject({ float: 'inside', atY: 'center' });
  });
  it('送り方・回り込みの細かい指定を読む。まだ組まない送り方と指定は、名前と値で件数に出す', () => {
    expect(floatOf('axf:float-x="right" axf:float-move="next" axf:float-wrap="skip"').f.ahPlace).toEqual({ next: true, skip: true });
    expect(floatOf('axf:float-x="right" axf:float-move="auto-move"').unsupported.filter((u) => u.includes('float'))).toEqual([]);
    // margin-x は本文の側 (right の float は start の値)、margin-y は前・後
    expect(floatOf('axf:float-x="right" axf:float-margin-x="3pt 5pt" axf:float-margin-y="2pt" axf:float-offset-x="4pt" axf:float-min-wrap-x="20pt" axf:float-centering-x="auto"').f.ahPlace).toEqual({
      marginX: 3,
      marginB: 2,
      marginA: 2,
      offsetX: 4,
      minWrapX: 20,
      centerX: 20,
    });
    expect(floatOf('axf:float-x="right" axf:float-move="keep"').f.ahPlace).toEqual({ keep: true });
    // 百分率は { pct } のまま (基準は組版が決める)。段の角の float の min-wrap-y・centering-y (auto は min-wrap-y と同じ)
    expect(floatOf('axf:float-x="right" axf:float-margin-x="10%" axf:float-offset-x="50%"').f.ahPlace).toEqual({ marginX: { pct: 10 }, offsetX: { pct: 50 } });
    expect(floatOf('axf:float-x="right" axf:float-y="top" axf:float-min-wrap-y="20pt" axf:float-centering-y="auto"').f.ahPlace).toEqual({ minWrapY: 20, centerY: 20 });
    expect(floatOf('axf:float-x="right" axf:float-y="top" axf:float-move="3"').f.ahPage).toBe(3);
    // float-y が none のページ番号は auto と同じ (説明書のとおり)
    expect(floatOf('axf:float-x="right" axf:float-move="3"').f.ahPage).toBeUndefined();
    expect(floatOf('axf:float-x="right" axf:float-move="after-edge"').f.ahPlace).toEqual({ afterEdge: true });
    // アンカーの高さの float の min-wrap-y は、送り方が auto・auto-next・auto-move のときだけ読む
    expect(floatOf('axf:float-x="right" axf:float-min-wrap-y="20pt"').f.ahPlace).toEqual({ minWrapY: 20 });
    expect(floatOf('axf:float-x="right" axf:float-move="next" axf:float-min-wrap-y="20pt"').f.ahPlace).toEqual({ next: true });
    // アンカーの高さの float の centering-y も、送り方が auto・auto-next・auto-move のときだけ読む (auto は min-wrap-y と同じ値)
    expect(floatOf('axf:float-x="right" axf:float-min-wrap-y="20pt" axf:float-centering-y="auto"').f.ahPlace).toEqual({ minWrapY: 20, centerY: 20 });
    expect(floatOf('axf:float-x="right" axf:float-centering-y="30pt"').unsupported.filter((u) => u.includes('centering'))).toEqual([]);
    // float-float-margin-x は、横に並べる段の角の float だけが使う (アンカーの高さの float は読まない)
    expect(floatOf('axf:float-x="right" axf:float-float-margin-y="3pt" axf:float-float-margin-x="4pt"').f.ahPlace).toEqual({ floatMarginB: 3 });
    // 右の角の float は、前の float との間が end の側 (2 つ目の値)
    expect(floatOf('axf:float-x="right" axf:float-y="top" axf:float-float-margin-x="4pt 6pt"').f.ahPlace).toEqual({ floatMarginI: 6 });
    expect(floatOf('axf:float-x="left" axf:float-y="top" axf:float-float-margin-x="4pt 6pt"').f.ahPlace).toEqual({ floatMarginI: 4 });
    expect(floatOf('axf:float-x="left" axf:float-y="top" axf:float-float-margin-x="auto"').f.ahPlace).toBeUndefined();
    expect(floatOf('axf:float-x="right" axf:float-float-margin-y="3pt"').unsupported.filter((u) => u.includes('float'))).toEqual([]);
    // アンカーの高さの横の float と、上端 (before・top) の角の横の float の breaking-y は読む。中央・下端の角は分けない (説明書は before だけ)
    const r = floatOf('axf:float-x="right" axf:float-breaking-y="true"');
    expect(r.f).toMatchObject({ float: 'end', ahBreakY: true });
    expect(r.unsupported.filter((u) => u.includes('breaking'))).toEqual([]);
    for (const y of ['top', 'before']) {
      const c = floatOf(`axf:float-x="right" axf:float-y="${y}" axf:float-breaking-y="true"`);
      expect(c.f, y).toMatchObject({ float: 'end', atY: 'top', ahBreakY: true });
      expect(c.unsupported.filter((u) => u.includes('breaking')), y).toEqual([]);
    }
    expect(floatOf('axf:float-x="right" axf:float-y="bottom" axf:float-breaking-y="true"').unsupported).toEqual(expect.arrayContaining(['axf:float-breaking-y="true"']));
  });
});

/** 組んだ位置: ページは 300pt 四方、余白 20pt (本文の高さは 260pt) */
describe('axf:float-y の角の組版', () => {
  const doc = (body: string) =>
    `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" font-family="serif" font-size="10pt" line-height="12pt" xml:lang="en"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="300pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`;
  const fl = (y: string, x = 'right') => `<fo:float axf:float-x="${x}" axf:float-y="${y}"><fo:block-container width="50pt" height="40pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
  /** 赤い背景の箱の位置 (ページの番号・ページの左上からの x・y) */
  async function boxes(text: string) {
    const { typeset, childrenOf, DEFAULT_FONTS } = await import('../src/index');
    const { ensureFonts, loadCachedFont } = await import('./helpers');
    await ensureFonts([...DEFAULT_FONTS.base]);
    const r = await typeset(text, { name: 't.fo', loadFont: loadCachedFont } as never);
    const out: Array<{ page: number; x: number; y: number }> = [];
    r.areaTree.sheets.forEach((sh, page) => {
      const rec = (a: unknown, ox: number, oy: number) => {
        const n = a as { x?: number; y?: number; background?: { color?: string } | string; backgroundColor?: unknown };
        const x = ox + (n.x ?? 0);
        const y = oy + (n.y ?? 0);
        if (JSON.stringify(n.backgroundColor ?? n.background ?? '').match(/"r":1,"g":0,"b":0|#f00|red|255,0,0/i)) out.push({ page, x: Math.round(x), y: Math.round(y) });
        for (const c of childrenOf(a as never)) rec(c, x, y);
      };
      rec(sh.page, 0, 0);
    });
    return out;
  }
  const para = (n: number) => `<fo:block>${Array.from({ length: n }, (_, k) => `w${k}`).join(' ')}</fo:block>`;
  it('段の頭に現れた右上の float は、ページの上端の右に置く。下端の float は、本文の途中に現れても、ページの下端に置く', async () => {
    const b = await boxes(doc(`<fo:block>${fl('top')}a</fo:block>${para(30)}<fo:block>b${fl('bottom', 'left')}</fo:block>`));
    expect(b).toEqual([
      { page: 0, x: 230, y: 20 },
      { page: 0, x: 20, y: 240 },
    ]);
  }, 300_000);
  it('もう本文を置いた高さより上に来る (段の途中に現れた) 上端・中央の float は、次のページの同じ位置へ送る。まだ本文の無い高さなら、いまのページに置く', async () => {
    // 上端の float は送り、中央の float (ページの中央はまだ空いている) は、いまのページに置く
    const a = await boxes(doc(`${para(30)}<fo:block>a${fl('top')}${fl('center', 'left')}</fo:block>${para(200)}`));
    expect(a).toEqual([
      { page: 0, x: 20, y: 130 },
      { page: 1, x: 230, y: 20 },
    ]);
    // 本文がページの中央より下まで進んでから現れた中央の float も、次のページへ送る
    const b = await boxes(doc(`${para(160)}<fo:block>a${fl('center', 'left')}</fo:block>${para(200)}`));
    expect(b).toEqual([{ page: 1, x: 20, y: 130 }]);
  }, 300_000);
  it('段落の途中に書いた fo:float (start・end) は、段落の頭でなく、書いた所の行か、その次の行の上端に置く (XSL 1.1 §6.12.2・CSS 2.1 §9.5.1 の規則 6)', async () => {
    const f = `<fo:float float="start"><fo:block-container width="50pt" height="30pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    // 1 行目に入りきらない語の並びの後に書いた float: 1 行目 (上端 20pt) の後の、2 行目以降に置く
    const words = (n: number) => Array.from({ length: n }, (_, k) => `w${k}`).join(' ');
    const b = await boxes(doc(`<fo:block>${words(40)}${f} ${words(40)}</fo:block>`));
    expect(b).toHaveLength(1);
    expect(b[0].x).toBe(20);
    expect(b[0].y).toBeGreaterThanOrEqual(32);
    // 段落の頭に書いた float は、これまでどおり段落の頭に置く
    expect(await boxes(doc(`<fo:block>${f}${words(40)}</fo:block>`))).toEqual([{ page: 0, x: 20, y: 20 }]);
  }, 300_000);
  it('float の高さに、中身の block-container の上下の margin を数え、後ろの行が中身に重ならない (段組でない箱の中の alternate。中央に置く)', async () => {
    const { typeset, childrenOf } = await import('../src/index');
    const { loadCachedFont } = await import('./helpers');
    const words = (n: number, w: string) => Array.from({ length: n }, () => w).join(' ');
    const r = await typeset(doc(`<fo:block-container height="200pt" border="solid gray 1pt" padding="10pt"><fo:block>${words(30, 'aaa')} BBB<fo:float axf:float-x="alternate"><fo:block-container width="80pt" height="40pt" margin-top="6pt" margin-bottom="6pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float> ${words(40, 'ddd')}</fo:block></fo:block-container>`), { name: 't.fo', loadFont: loadCachedFont, compat: 'antenna' } as never);
    let redBottom = 0;
    let lineAfter = Infinity;
    const rec = (a: any, ox: number, oy: number) => {
      const x = ox + (a.x ?? 0);
      const y = oy + (a.y ?? 0);
      if (JSON.stringify(a.backgroundColor ?? a.background ?? '').match(/"r":1,"g":0,"b":0|#f00|red|255,0,0/i)) redBottom = Math.max(redBottom, y + (a.height ?? 0));
      if (a.type === 'line') {
        const t = (b: any): string => (b.type === 'glyph' ? (b.text ?? '') : childrenOf(b).map(t).join(''));
        if (/^ddd/.test(t(a).trim()) && y > 30) lineAfter = Math.min(lineAfter, y);
        return;
      }
      for (const c of childrenOf(a)) rec(c, x, y);
    };
    rec(r.areaTree.sheets[0].page, 0, 0);
    expect(redBottom).toBeGreaterThan(0);
    // 中身の下端 + margin-bottom (6pt) より下から、後ろの行が始まる
    expect(lineAfter).toBeGreaterThanOrEqual(redBottom + 6 - 0.01);
  }, 300_000);
  it('百分率の float-offset は、段の長さ − float の大きさに対して。min-wrap-y より狭い下の残りには本文を置かず、centering-y なら段の上下の中央に置く', async () => {
    const f = (a: string) => `<fo:float axf:float-x="right" ${a}><fo:block-container width="50pt" height="40pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    // 段の幅 260pt − 50pt = 210pt の 50% = 105pt 内側: x = 280 − 50 − 105 = 125
    expect(await boxes(doc(`<fo:block>${f('axf:float-y="top" axf:float-offset-x="50%"')}a</fo:block>`))).toEqual([{ page: 0, x: 125, y: 20 }]);
    // 上端から 200pt 下げた float (下の残り 260 − 200 − 40 = 20pt) と centering-y 30pt: 残りが狭いので中央 (20 + (260 − 40) / 2 = 130) に置く
    expect(await boxes(doc(`<fo:block>${f('axf:float-y="top" axf:float-offset-y="200pt" axf:float-centering-y="30pt"')}a</fo:block>`))).toEqual([{ page: 0, x: 230, y: 130 }]);
    // min-wrap-y 30pt: 下の残り 20pt には本文を置かない (後ろの段落は 2 ページ目へ)
    const { typeset, childrenOf } = await import('../src/index');
    const { loadCachedFont } = await import('./helpers');
    const lastPageOf = async (a: string) => {
      const r = await typeset(doc(`<fo:block>${f(`axf:float-y="top" axf:float-offset-y="200pt" ${a}`)}${para(220)}</fo:block>`), { name: 't.fo', loadFont: loadCachedFont } as never);
      const ys: number[] = [];
      const rec = (n: any, oy: number) => {
        const y = oy + (n.y ?? 0);
        if (n.type === 'line') ys.push(y);
        else for (const c of childrenOf(n)) rec(c, y);
      };
      rec(r.areaTree.sheets[0].page, 0);
      return Math.max(...ys);
    };
    // min-wrap-y が無ければ、1 ページ目の float の下 (y 260 から 280) にも行を置く (行の上端 260)。min-wrap-y 30pt なら置かない
    expect(await lastPageOf('')).toBeGreaterThanOrEqual(260 - 0.01);
    expect(await lastPageOf('axf:float-min-wrap-y="30pt"')).toBeLessThan(259);
  }, 300_000);
  it('段組の領域の角の float (axf:float-reference="multicol"・幅 3gr) は、またぐ 2 段だけを押し下げ、3 段目は段の上端から組む', async () => {
    const { typeset, childrenOf } = await import('../src/index');
    const { loadCachedFont } = await import('./helpers');
    const words = Array.from({ length: 150 }, (_, k) => `w${k}`).join(' ');
    const text = doc(
      `<fo:block-container axf:column-count="3" axf:column-gap="10pt" height="200pt"><fo:block><fo:float axf:float-reference="multicol" axf:float-x="left" axf:float-y="top"><fo:block-container width="3gr" height="40pt" background-color="red"><fo:block>${'F '.repeat(80)}</fo:block></fo:block-container></fo:float>${words}</fo:block></fo:block-container>`,
    );
    const r = await typeset(text, { name: 't.fo', loadFont: loadCachedFont } as never);
    expect(r.warnings.filter((w) => /gr/.test(String(w)))).toEqual([]);
    const lines: Array<{ x: number; y: number }> = [];
    let red: { x: number; y: number; w: number } | undefined;
    const rec = (a: any, ox: number, oy: number) => {
      const x = ox + (a.x ?? 0);
      const y = oy + (a.y ?? 0);
      if (a.type !== 'glyph' && (a.width ?? 0) > (red?.w ?? 0) && JSON.stringify(a.backgroundColor ?? a.background ?? '').match(/"r":1,"g":0,"b":0|#f00|red|255,0,0/i)) red = { x, y, w: a.width };
      if (a.type === 'line') {
        lines.push({ x, y });
        return;
      }
      for (const c of childrenOf(a)) rec(c, x, y);
    };
    rec(r.areaTree.sheets[0].page, 0, 0);
    // 段の幅 (260 − 20) / 3 = 80pt。3gr = 2 段 + 段間 = 170pt
    expect(red!.w).toBeCloseTo(170, 1);
    // 本文の行 (float の中の行を除く) の、段ごとのいちばん上
    const body = lines.filter((l) => !(l.y >= red!.y - 0.01 && l.y < red!.y + 40 && l.x >= red!.x - 0.01 && l.x < red!.x + red!.w));
    const top = (x0: number, x1: number) => Math.min(...body.filter((l) => l.x >= x0 && l.x < x1).map((l) => l.y));
    expect(top(20, 100)).toBeGreaterThanOrEqual(60 - 0.01);
    expect(top(110, 190)).toBeGreaterThanOrEqual(60 - 0.01);
    expect(top(200, 280)).toBeLessThan(25);
  }, 300_000);
  it('float-move のページ番号は、そのページまで送る。文書の終わりまでに届かなければ、空のページを足してそのページに置き、fo/note で知らせる', async () => {
    const { typeset } = await import('../src/index');
    const { loadCachedFont } = await import('./helpers');
    const f = (n: number) => `<fo:float axf:float-x="right" axf:float-y="top" axf:float-move="${n}"><fo:block-container width="50pt" height="40pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    // 本文が 3 ページの文書の 2 ページ目
    expect(await boxes(doc(`<fo:block>${f(2)}a</fo:block>${para(500)}`))).toEqual([{ page: 1, x: 230, y: 20 }]);
    // 本文が 1 ページの文書の 3 ページ目: 空のページを足す
    const text = doc(`<fo:block>${f(3)}a</fo:block>`);
    expect(await boxes(text)).toEqual([{ page: 2, x: 230, y: 20 }]);
    const r = await typeset(text, { name: 't.fo', loadFont: loadCachedFont } as never);
    expect(r.areaTree.sheets).toHaveLength(3);
    expect(r.diagnostics.some((d: { code: string }) => d.code === 'fo/note')).toBe(true);
  }, 300_000);
  it('float-move="after-edge" は、float の下端を、アンカーを含む行の下端にそろえる (段落を組む前に置き、段落の行が避ける)', async () => {
    const f = `<fo:float axf:float-x="right" axf:float-move="after-edge"><fo:block-container width="50pt" height="30pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    const w = (n: number, p: string) => Array.from({ length: n }, (_, k) => `${p}${k}`).join(' ');
    // 1 行におよそ 10 語。アンカーは 4 行目のあたり (35 語の後)。float の下端は、その行の下端 (行の高さ 12pt)
    const b = await boxes(doc(`<fo:block>${w(35, 'a')}${f} ${w(40, 'b')}</fo:block>`));
    expect(b).toHaveLength(1);
    expect(b[0].x).toBe(230);
    // 上端は段落の頭 (20) より下で、アンカーの行の下端 − 30pt (行の下端は 20 + 12 × 行の数)
    expect(b[0].y).toBeGreaterThan(20);
    expect((b[0].y + 30 - 20) % 12).toBeCloseTo(0, 0);
    // 段落の頭に書いた after-edge の float は、ふつうの float と同じ (段落の頭)
    expect(await boxes(doc(`<fo:block>${f}${w(40, 'b')}</fo:block>`))).toEqual([{ page: 0, x: 230, y: 20 }]);
  }, 300_000);
  it('float-breaking-y="true" の上端の float は、空のページにも入らなければ、中身をページで分ける (ページを改めてから本文と同じに組む)', async () => {
    const { typeset, childrenOf } = await import('../src/index');
    const { loadCachedFont } = await import('./helpers');
    const big = Array.from({ length: 40 }, (_, k) => `<fo:block>L${k}</fo:block>`).join('');
    const text = (by: string) => doc(`<fo:block>before</fo:block><fo:block>a<fo:float axf:float-x="none" axf:float-y="before" axf:float-reference="column" ${by}>${big}</fo:float> after</fo:block>`);
    const pagesOf = async (by: string) => {
      const r = await typeset(text(by), { name: 't.fo', loadFont: loadCachedFont } as never);
      const t = (a: any): string => (a.type === 'glyph' ? (a.text ?? '') : a.type === 'line' ? childrenOf(a).map(t).join('') + ' ' : childrenOf(a).map(t).join(''));
      return { texts: r.areaTree.sheets.map((sh) => t(sh.page)), warn: r.diagnostics.map((d: { code: string }) => d.code) };
    };
    const yes = await pagesOf('axf:float-breaking-y="true"');
    // 40 行 (480pt) は 260pt のページに入らない: 2 ページ目から分けて組み、全部の行がある
    const all = yes.texts.join(' ');
    for (const k of [0, 20, 39]) expect(all).toContain(`L${k}`);
    expect(yes.texts.length).toBeGreaterThanOrEqual(3);
    expect(yes.warn).not.toContain('layout/float-overflow');
    expect(yes.texts[0]).toContain('before');
    expect(yes.texts[0]).not.toContain('L0');
  }, 300_000);
  it('ページの段組 (region-body の段) でも、multicol の角の float (幅 3gr) は、またぐ 2 段だけを押し下げる', async () => {
    const { typeset, childrenOf } = await import('../src/index');
    const { loadCachedFont } = await import('./helpers');
    const words = Array.from({ length: 250 }, (_, k) => `w${k}`).join(' ');
    const text = `<?xml version="1.0"?><fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" font-family="serif" font-size="10pt" line-height="12pt" xml:lang="en"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="300pt" margin="20pt"><fo:region-body column-count="3" column-gap="10pt"/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block><fo:float axf:float-reference="multicol" axf:float-x="left" axf:float-y="top"><fo:block-container width="3gr" height="40pt" background-color="red"><fo:block>${'F '.repeat(80)}</fo:block></fo:block-container></fo:float>${words}</fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const r = await typeset(text, { name: 't.fo', loadFont: loadCachedFont } as never);
    const lines: Array<{ x: number; y: number }> = [];
    let red: { x: number; y: number; w: number } | undefined;
    const rec = (a: any, ox: number, oy: number) => {
      const x = ox + (a.x ?? 0);
      const y = oy + (a.y ?? 0);
      if (a.type !== 'glyph' && (a.width ?? 0) > (red?.w ?? 0) && JSON.stringify(a.backgroundColor ?? a.background ?? '').match(/"r":1,"g":0,"b":0|#f00|red|255,0,0/i)) red = { x, y, w: a.width };
      if (a.type === 'line') {
        lines.push({ x, y });
        return;
      }
      for (const c of childrenOf(a)) rec(c, x, y);
    };
    rec(r.areaTree.sheets[0].page, 0, 0);
    expect(red!.w).toBeCloseTo(170, 1);
    const body = lines.filter((l) => !(l.y >= red!.y - 0.01 && l.y < red!.y + 40 && l.x >= red!.x - 0.01 && l.x < red!.x + red!.w));
    const top = (x0: number, x1: number) => Math.min(...body.filter((l) => l.x >= x0 && l.x < x1).map((l) => l.y));
    expect(top(20, 100)).toBeGreaterThanOrEqual(60 - 0.01);
    expect(top(110, 190)).toBeGreaterThanOrEqual(60 - 0.01);
    expect(top(200, 280)).toBeLessThan(25);
  }, 300_000);
  it('アンカーの高さの float の min-wrap-y: float の下に残る本文が下限より狭ければ、float を段の下端にそろえる', async () => {
    const f = (a: string) => `<fo:float axf:float-x="right" ${a}><fo:block-container width="50pt" height="40pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    // 前の本文で、float の上端が 200pt あたり (下の残りは 260 + 20 − 200 − 40 = 40pt より少し狭い)
    const at = (a: string) => boxes(doc(`${para(170)}<fo:block>${f(a)}a ${para(40)}</fo:block>`));
    const plain = await at('');
    const mw = await at('axf:float-min-wrap-y="60pt"');
    expect(plain).toHaveLength(1);
    expect(plain[0].y + 40).toBeLessThan(280 - 1);
    // 下の残りが 60pt より狭いので、段の下端 (280) にそろえる
    expect(mw).toEqual([{ page: 0, x: 230, y: 240 }]);
  }, 300_000);
  it('float-float-margin-y: 同じ側に積む float は、前の float の箱の下端から、その間を空ける (本文との間 float-margin-y の代わり)', async () => {
    const f = (a: string) => `<fo:float axf:float-x="right" axf:float-margin-y="10pt" ${a}><fo:block-container width="50pt" height="40pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    const at = (a: string) => boxes(doc(`<fo:block>${f(a)}${f(a)}a ${para(40)}</fo:block>`));
    const plain = await at('');
    const ff = await at('axf:float-float-margin-y="2pt"');
    expect(plain).toHaveLength(2);
    // 指定が無ければ、前の float の後ろの本文との間 (10pt) が空く
    expect(plain[1].y - plain[0].y).toBe(50);
    expect(ff[1].y - ff[0].y).toBe(42);
    expect(ff[0]).toEqual(plain[0]);
  }, 300_000);
  it('アンカーの高さの横の float の float-breaking-y="true": 空のページにも入らなければ、中身をページで分け、続きを次のページの頭の同じ側に置く', async () => {
    // 幅 80pt の右の float に、赤い背景の字 (40 行ほど。本文の高さは 260pt)
    const lines = Array.from({ length: 200 }, (_, k) => `L${k}`).join(" ");
    const f = (a: string) => `<fo:float axf:float-x="right" ${a}><fo:block-container width="80pt"><fo:block background-color="red">${lines}</fo:block></fo:block-container></fo:float>`;
    const body = (a: string) => doc(`${para(20)}<fo:block>${f(a)}${para(300)}</fo:block>`);
    const split = await boxes(body('axf:float-breaking-y="true"'));
    const pages = [...new Set(split.map((b) => b.page))];
    // 3 ページにまたがる (前の本文の後ろの残り・2 ページ目の全部・3 ページ目の頭)
    expect(pages.length).toBeGreaterThanOrEqual(2);
    // 続きの断片は、ページの頭 (上の余白 20pt) の右に置く
    const next = split.find((b) => b.page === pages[1])!;
    expect(next.y).toBe(20);
    expect(next.x).toBe(200);
    // 分けない float は、1 つの箱のまま (ページからはみ出す)
    const whole = await boxes(body(''));
    expect(new Set(whole.map((b) => b.page)).size).toBe(1);
  }, 300_000);
  it('アンカーの高さの float の centering-y: 下に残る本文が値より狭ければ、段の上下の中央に置く (中央が置いた本文より上なら動かさない)', async () => {
    const f = (a: string) => `<fo:float axf:float-x="right" ${a}><fo:block-container width="50pt" height="200pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    // 前の本文 2 行 (上端 20pt + 24pt)。float の下の残りは 280 − (44 + 200) = 36pt
    const at = (a: string, n = 2) => boxes(doc(`<fo:block>${Array.from({ length: n }, (_, k) => `line${k}`).join(' ')}</fo:block>`.replace(/(line\d+) /g, '$1<fo:block/>') + `<fo:block>${f(a)}a ${para(40)}</fo:block>`));
    const plain = await at('');
    const cy = await at('axf:float-centering-y="50pt"');
    expect(plain).toHaveLength(1);
    // 段の中央 (20 + 280 − 200) / 2 = 50
    expect(cy).toEqual([{ page: 0, x: 230, y: 50 }]);
    expect(plain[0].y).toBeLessThan(50);
    // 下の残りが値より広ければ動かさない
    expect(await at('axf:float-centering-y="30pt"')).toEqual(plain);
  }, 300_000);
  it('float-move="keep" は、入らなければアンカー (段落の頭) の前で区切り、段落と一緒に次のページへ送る', async () => {
    const f = (m: string) => `<fo:float axf:float-x="right" axf:float-move="${m}"><fo:block-container width="50pt" height="40pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    // 前の本文で 1 ページ目の残りが float より低いとき
    const body = (m: string) => doc(`${para(210)}<fo:block>${f(m)}KEEP ${Array.from({ length: 20 }, (_, k) => `x${k}`).join(' ')}</fo:block>`);
    const { typeset, childrenOf } = await import('../src/index');
    const { loadCachedFont } = await import('./helpers');
    const pageOf = async (m: string) => {
      const r = await typeset(body(m), { name: 't.fo', loadFont: loadCachedFont } as never);
      const txt = (a: any): string => (a.type === 'glyph' ? (a.text ?? '') : childrenOf(a).map(txt).join(''));
      return r.areaTree.sheets.findIndex((sh) => txt(sh.page).includes('KEEP'));
    };
    const auto = await boxes(body('auto'));
    const keep = await boxes(body('keep'));
    expect(auto).toEqual([{ page: 1, x: 230, y: 20 }]);
    expect(keep).toEqual([{ page: 1, x: 230, y: 20 }]);
    // auto は段落の頭を 1 ページ目に残し、keep は段落ごと 2 ページ目へ送る
    expect(await pageOf('auto')).toBe(0);
    expect(await pageOf('keep')).toBe(1);
  }, 300_000);
  it('float-move="next" は次のページへ送る。float-offset は端から内側へずらす', async () => {
    const f = (a: string) => `<fo:float axf:float-x="right" ${a}><fo:block-container width="50pt" height="40pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    expect(await boxes(doc(`<fo:block>a${f('axf:float-move="next"')}</fo:block>${para(300)}`))).toEqual([{ page: 1, x: 230, y: 20 }]);
    expect(await boxes(doc(`<fo:block>a${f('axf:float-y="top" axf:float-offset-x="10pt" axf:float-offset-y="5pt"')}</fo:block>`))).toEqual([{ page: 0, x: 220, y: 25 }]);
    // 回り込む幅の下限より狭ければ、横に本文を置かず、centering-x なら段の中央に置く
    expect(await boxes(doc(`<fo:block>a${f('axf:float-min-wrap-x="300pt" axf:float-centering-x="auto"')}b</fo:block>`))).toEqual([{ page: 0, x: 125, y: 20 }]);
  }, 300_000);
  it('同じ角の float は、段の幅に入れば、前の float の内側に横に並べる (間は float-float-margin-x)。入らなければ下へ積む', async () => {
    const f = (w: number, a = '') => `<fo:float axf:float-x="right" axf:float-y="top" axf:float-margin-x="8pt" ${a}><fo:block-container width="${w}pt" height="40pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    // 右上に 50pt の float を 2 つ: 2 つ目は 1 つ目の左に、float-margin-x (auto の float-float-margin-x) の 8pt を空けて並べる
    expect(await boxes(doc(`<fo:block>${f(50)}${f(50)}a ${para(40)}</fo:block>`))).toEqual([
      { page: 0, x: 230, y: 20 },
      { page: 0, x: 172, y: 20 },
    ]);
    // float-float-margin-x で間を狭める (float-margin-x を超える値は float-margin-x まで)
    expect((await boxes(doc(`<fo:block>${f(50)}${f(50, 'axf:float-float-margin-x="3pt"')}a</fo:block>`)))[1]).toEqual({ page: 0, x: 177, y: 20 });
    expect((await boxes(doc(`<fo:block>${f(50)}${f(50, 'axf:float-float-margin-x="30pt"')}a</fo:block>`)))[1]).toEqual({ page: 0, x: 172, y: 20 });
    // 段の幅 (260pt) に入らない 2 つ目は、1 つ目の下へ積む
    expect(await boxes(doc(`<fo:block>${f(150)}${f(150)}a</fo:block>`))).toEqual([
      { page: 0, x: 130, y: 20 },
      { page: 0, x: 130, y: 60 },
    ]);
    // 下端の角も、同じ高さに並べる
    const g = (x: string) => `<fo:float axf:float-x="${x}" axf:float-y="bottom"><fo:block-container width="50pt" height="40pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    expect(await boxes(doc(`<fo:block>a${g('left')}${g('left')}b</fo:block>`))).toEqual([
      { page: 0, x: 20, y: 240 },
      { page: 0, x: 70, y: 240 },
    ]);
  }, 300_000);
  it('上端の角の float の float-breaking-y="true": 空のページにも入らなければ、中身をページで分け、続きを次のページの上端の同じ角に置く', async () => {
    const lines = Array.from({ length: 200 }, (_, k) => `L${k}`).join(' ');
    const f = (a: string) => `<fo:float axf:float-x="right" axf:float-y="top" ${a}><fo:block-container width="80pt"><fo:block background-color="red">${lines}</fo:block></fo:block-container></fo:float>`;
    const split = await boxes(doc(`<fo:block>${f('axf:float-breaking-y="true"')}a ${para(300)}</fo:block>`));
    const pages = [...new Set(split.map((b) => b.page))];
    expect(pages.length).toBeGreaterThanOrEqual(2);
    // 最初の断片はページの上端の右、続きも次のページの上端の右
    expect(split[0]).toEqual({ page: 0, x: 200, y: 20 });
    expect(split.find((b) => b.page === pages[1])).toEqual({ page: pages[1], x: 200, y: 20 });
    // 分けない float は、1 つの箱のまま
    const whole = await boxes(doc(`<fo:block>${f('')}a ${para(300)}</fo:block>`));
    expect(new Set(whole.map((b) => b.page)).size).toBe(1);
  }, 300_000);
});
