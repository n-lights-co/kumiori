/**
 * 互換のプロファイルの表 (src/compatProfiles.ts。台帳の PKG-98。design/compat-profiles.md)。
 * 表の形 (どの切り替えもどれかのプロファイルで使う・文書の種類に合わない欄は使わない) と、compat.ts の関数が表の欄を返すことを確かめる
 */
import { describe, expect, it } from 'vitest';
import { COMPAT_PROFILES, profileOptions, type CompatProfile } from '../src/compatProfiles';
import { AH_HTML_IMPORT_OPTIONS, WEASYPRINT_HTML_IMPORT_OPTIONS, compatLayoutOptions, compatPdfOptions, compatWidthMatch, htmlImportCompatOptions, styleCascadeOptions } from '../src/compat';

const profiles = Object.values(COMPAT_PROFILES);
const HTML = ['kumiori', 'browser', 'browser-margin', 'ah', 'vivliostyle', 'weasyprint'] as const;
const sections = ['cascade', 'htmlImport', 'layout', 'pdf'] as const;
const on = (v: unknown) => v !== null && v !== undefined && v !== false;

describe('互換のプロファイルの表', () => {
  it('どの切り替えも、どれか 1 つ以上のプロファイルで使う (使わない切り替えを表に残さない)', () => {
    for (const s of sections) {
      const keys = Object.keys(profiles[0][s]);
      for (const k of keys) expect(profiles.some((p) => on((p[s] as Record<string, unknown>)[k])), `${s}.${k}`).toBe(true);
      // どのプロファイルも、同じ欄を全部書く (重ねない)
      for (const p of profiles) expect(Object.keys(p[s]).sort(), `${p.id}.${s}`).toEqual([...keys].sort());
    }
  });

  it('文書の種類に合わない欄は使わない: XSL-FO のプロファイルはカスケード・HTML の読み込みの欄、HTML のプロファイルは foAntenna を使わない', () => {
    for (const id of ['fo-spec', 'fo-antenna'] as const) {
      const p = COMPAT_PROFILES[id];
      expect(Object.keys(profileOptions(p.htmlImport))).toEqual([]);
      expect(Object.values(p.cascade).filter(on)).toEqual([]);
    }
    for (const id of HTML) expect(COMPAT_PROFILES[id].foAntenna).toBe(false);
    expect(COMPAT_PROFILES['fo-antenna'].foAntenna).toBe(true);
  });

  it('合わせる製品のあるプロファイルは、製品と根拠を書く', () => {
    for (const p of profiles) if (p.id !== 'kumiori' && p.id !== 'fo-spec') expect((p as CompatProfile).product, p.id).toBeTruthy();
  });

  it('compat.ts の関数は、表の欄 (値のあるものだけ) を返す', () => {
    for (const id of HTML) {
      expect(htmlImportCompatOptions(id)).toEqual(profileOptions(COMPAT_PROFILES[id].htmlImport));
      if (id !== 'ah') {
        const { ahRelativeWeight: _rw, ...c } = COMPAT_PROFILES[id].cascade;
        expect(styleCascadeOptions(id, '')).toEqual(profileOptions(c));
      }
    }
    expect(htmlImportCompatOptions('ah')).toBe(AH_HTML_IMPORT_OPTIONS);
    expect(htmlImportCompatOptions('weasyprint')).toBe(WEASYPRINT_HTML_IMPORT_OPTIONS);
    // ah のカスケードは、表の欄に bolder・lighter の関数を足したもの
    expect(typeof styleCascadeOptions('ah', '').relativeWeight).toBe('function');
    expect(compatLayoutOptions(true, 'html')).toEqual({ kernAh: true, kanaKernAh: true, lineFitToleranceAh: true, fixedColumnBordersAh: true });
    expect(compatLayoutOptions(true, 'fo')).toEqual({ kernAh: true, lineFitToleranceAh: true, fixedColumnBordersAh: true });
    expect(compatLayoutOptions(false, 'html')).toEqual({});
    expect(compatPdfOptions('fo', true)).toEqual({ svgFontUniqueNames: true, svgRootOverflowVisible: true, svgMarkerOverflowVisible: true });
    expect(compatPdfOptions('html', true)).toEqual({ svgFontUniqueNames: true, svgRootOverflowVisible: true });
    expect(compatPdfOptions('html', false)).toEqual({});
    expect([compatWidthMatch('fo', true), compatWidthMatch('html', true), compatWidthMatch('fo', false), compatWidthMatch('html', false)]).toEqual([true, true, false, false]);
  });
});
