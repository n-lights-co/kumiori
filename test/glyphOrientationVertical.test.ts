/** SVG 1.1 の glyph-orientation-vertical を、HTML の CSS で text-orientation の一括指定として読む (CSS Writing Modes 4 §5.1.3) */
import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { cascadeStyles, HTML_UA_CSS } from '../src/cssCascade';
import { unsupportedCssReport } from '../src/cssUnsupported';
import { parseCss } from '../src/htmlPaged';

const orientationOf = (decl: string) => {
  const { document: d } = parseHTML(`<html><body><div style="text-orientation: sideways"><p id="a" style="writing-mode: vertical-rl; ${decl}">x</p></div></body></html>`);
  return cascadeStyles(d as never, '', { uaCss: HTML_UA_CSS }).style(d.getElementById('a') as never).getPropertyValue('text-orientation');
};

describe('glyph-orientation-vertical', () => {
  it('auto は mixed、0deg・0 は upright、90deg・90 は sideways', () => {
    expect(orientationOf('glyph-orientation-vertical: auto')).toBe('mixed');
    expect(orientationOf('glyph-orientation-vertical: 0deg')).toBe('upright');
    expect(orientationOf('glyph-orientation-vertical: 0')).toBe('upright');
    expect(orientationOf('glyph-orientation-vertical: 90deg')).toBe('sideways');
    expect(orientationOf('glyph-orientation-vertical: 90')).toBe('sideways');
  });
  it('ほかの値は無効 (受け継いだ値のまま)。inherit は text-orientation の inherit', () => {
    expect(orientationOf('glyph-orientation-vertical: 45deg')).toBe('sideways');
    expect(orientationOf('glyph-orientation-vertical: 180deg')).toBe('sideways');
    expect(orientationOf('text-orientation: upright; glyph-orientation-vertical: inherit')).toBe('sideways');
  });
  it('後に書いた text-orientation が勝つ (一括指定と個別の指定)', () => {
    expect(orientationOf('glyph-orientation-vertical: 0deg; text-orientation: mixed')).toBe('mixed');
  });
  it('未対応・知らないプロパティに数えない', () => {
    const r = unsupportedCssReport(parseCss('p { glyph-orientation-vertical: 0deg }'));
    expect(r.unsupported).toEqual({});
    expect(r.unknown).toEqual({});
  });
});
