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
    const r = floatOf('axf:float-x="right" axf:float-move="keep" axf:float-breaking-y="true" axf:float-margin-x="10%"');
    expect(r.f.float).toBe('end');
    expect(r.unsupported).toEqual(expect.arrayContaining(['axf:float-move="keep"', 'axf:float-breaking-y="true"', 'axf:float-margin-x="10%"']));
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
  it('float-move="next" は次のページへ送る。float-offset は端から内側へずらす', async () => {
    const f = (a: string) => `<fo:float axf:float-x="right" ${a}><fo:block-container width="50pt" height="40pt" background-color="red"><fo:block>F</fo:block></fo:block-container></fo:float>`;
    expect(await boxes(doc(`<fo:block>a${f('axf:float-move="next"')}</fo:block>${para(300)}`))).toEqual([{ page: 1, x: 230, y: 20 }]);
    expect(await boxes(doc(`<fo:block>a${f('axf:float-y="top" axf:float-offset-x="10pt" axf:float-offset-y="5pt"')}</fo:block>`))).toEqual([{ page: 0, x: 220, y: 25 }]);
    // 回り込む幅の下限より狭ければ、横に本文を置かず、centering-x なら段の中央に置く
    expect(await boxes(doc(`<fo:block>a${f('axf:float-min-wrap-x="300pt" axf:float-centering-x="auto"')}b</fo:block>`))).toEqual([{ page: 0, x: 125, y: 20 }]);
  }, 300_000);
});
