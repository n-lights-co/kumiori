/**
 * 文書の中にじかに書いた <svg> の、属性名の大文字小文字と大きさ (Python の文書を WeasyPrint 70.0・Chromium と組み比べて見つけたもの)
 *  - HTML の構文では属性名が小文字になり、SVG の要素では「adjust SVG attributes」の表で戻す (viewbox → viewBox)。XML の文書は書いたとおり
 *  - width の属性も CSS の幅も無く、viewBox のある <svg> は、包含ブロックの幅いっぱい、高さは viewBox の縦横比 (CSS Sizing 3 §5.3)。
 *    viewBox も無ければ、既定の 300 × 150 (CSS 2.1 §10.3.2・§10.6.2)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser, parseHTML } from 'linkedom';
import { childrenOf, DEFAULT_FONTS, typeset, type AreaNode } from '../src/index';
import { serializeInlineSvg } from '../src/htmlSvg';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

describe('属性名の大文字小文字', () => {
  it('HTML の構文の文書では、小文字の viewbox・preserveaspectratio を viewBox・preserveAspectRatio にして書き出す', () => {
    const { document } = parseHTML('<!DOCTYPE html><html><body><svg viewbox="1 1 439 446" preserveaspectratio="none" width="22cm"><rect width="1" height="1"/></svg></body></html>');
    const s = serializeInlineSvg(document.querySelector('svg') as unknown as Element);
    expect(s).toContain('viewBox="1 1 439 446"');
    expect(s).toContain('preserveAspectRatio="none"');
    expect(s).not.toContain('viewbox=');
  });
  it('XML として読んだ文書 (XHTML) では、書いたとおりの綴りのまま', () => {
    const doc: Document = (new DOMParser() as unknown as { parseFromString(s: string, t: string): Document }).parseFromString(
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><svg xmlns="http://www.w3.org/2000/svg" viewbox="0 0 1 1" viewBox="0 0 2 2"/></body></html>',
      'application/xhtml+xml',
    );
    const s = serializeInlineSvg(doc.querySelector('svg') as unknown as Element);
    expect(s).toContain('viewbox="0 0 1 1"');
    expect(s).toContain('viewBox="0 0 2 2"');
  });
});

describe('大きさ', () => {
  /** 最初の図の箱の幅と高さ */
  const measure = async (svgAttrs: string, style: string) => {
    const html =
      `<!doctype html><style>@page{size:400pt 600pt;margin:20pt} body{margin:0;font:10pt/12pt serif} p{margin:0}</style>` +
      `<p>before</p><svg ${svgAttrs} xmlns="http://www.w3.org/2000/svg"><rect x="1" y="1" width="439" height="446" fill="red"/></svg><p>after</p>`;
    const r = await typeset(html, { name: 't.html', loadFont: loadCachedFont, style } as never);
    let img: { w: number; h: number } | undefined;
    const rec = (a: AreaNode, y: number) => {
      const n = a as AreaNode & { y?: number; height?: number; width?: number; text?: string };
      const ay = y + (n.y ?? 0);
      if (a.type === 'image' && !img) img = { w: n.width ?? 0, h: n.height ?? 0 };
      for (const c of childrenOf(a)) rec(c, ay);
    };
    for (const sh of r.areaTree.sheets) rec(sh, 0);
    return img!;
  };
  for (const style of ['weasyprint', 'browser']) {
    it(`${style}: width の無い <svg> は幅いっぱい (360pt)。高さは viewBox の比。viewBox も無ければ 300 × 150 (px)`, async () => {
      const a = await measure('viewBox="1 1 439 446"', style);
      expect(a.w).toBeCloseTo(360, 1);
      expect(a.h).toBeCloseTo((360 * 446) / 439, 1);
      const b = await measure('', style);
      expect(b.w).toBeCloseTo(225, 1);
      expect(b.h).toBeCloseTo(112.5, 1);
      // 小文字の viewbox も同じ (HTML の構文で viewBox に戻す)
      const c = await measure('viewbox="1 1 439 446"', style);
      expect(c.h).toBeCloseTo((360 * 446) / 439, 1);
      // 長さの width・height はそのまま (22cm × 23cm は本文の幅より広くても、そのまま)
      const d = await measure('width="22cm" height="23cm" viewbox="1 1 439 446"', style);
      expect(d.w).toBeCloseTo((22 * 72) / 2.54, 1);
      expect(d.h).toBeCloseTo((23 * 72) / 2.54, 1);
    }, 300_000);
  }
});
