/**
 * HTML の --style ah では、全角の仮名・漢字の字どうしにもフォントのカーニングの組を当てる (アンテナハウスの組版結果。『CSSページ組版入門』
 * 第 4 版の「プロパティ」の「テ」「ィ」を詰める)。既定と XSL-FO の互換モードは、CSS Fonts 4 §6.3 のとおり当てない (字幅の固定の字形)
 */
import { describe, expect, it } from 'vitest';
import { typeset } from '../src/index';
import { loadCachedFont } from './helpers';

/** 字の x 座標 (area tree の字の箱を、行の中の順に) */
async function xs(src: string, opts: Record<string, unknown>): Promise<number[]> {
  const r = await typeset(src, { loadFont: loadCachedFont, ...opts });
  const out: number[] = [];
  const walk = (n: { x?: number; text?: string; children?: unknown[] }, x: number) => {
    const X = x + (n.x ?? 0);
    if (typeof n.text === 'string' && n.text) out.push(Math.round(X * 1000) / 1000);
    for (const c of (n.children ?? []) as never[]) walk(c, X);
  };
  walk(r.areaTree.sheets[0].page.regionBody as never, 0);
  return out;
}

describe('--style ah の、全角の仮名・漢字のカーニング', () => {
  const html = '<!DOCTYPE html><html lang="ja"><body style="margin:0;font-family:sans-serif;font-size:20px"><p style="margin:0">プロパティ</p></body></html>';
  it('--style ah では「テ」と「ィ」の間を詰め、既定 (--style kumiori) では詰めない', async () => {
    const def = await xs(html, { kind: 'html' });
    const ah = await xs(html, { kind: 'html', style: 'ah' });
    expect(def).toHaveLength(5);
    // 既定は全角送り (字の間がどこも同じ)
    const step = def.slice(1).map((x, k) => +(x - def[k]).toFixed(2));
    expect(new Set(step).size).toBe(1);
    // --style ah では「テ」「ィ」の組だけが詰まる (Noto Sans JP の組の表で 0.06em。ほかの組は全角送りのまま)
    const ahStep = ah.slice(1).map((x, k) => +(x - ah[k]).toFixed(2));
    expect(ahStep.slice(0, 3)).toEqual(step.slice(0, 3));
    expect(ahStep[3]).toBeCloseTo(step[3] - 0.9, 1);
  });
  it('XSL-FO の互換モードでは当てない', async () => {
    const fo = (compat: string) => [
      `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xml:lang="ja" font-family="sans-serif" font-size="15pt"><fo:layout-master-set><fo:simple-page-master master-name="m" page-width="200pt" page-height="100pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block>プロパティ</fo:block></fo:flow></fo:page-sequence></fo:root>`,
      { kind: 'fo', compat },
    ] as const;
    expect(await xs(...fo('antenna'))).toEqual(await xs(...fo('spec')));
  });
});
