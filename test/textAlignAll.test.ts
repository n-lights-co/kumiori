/** text-align-all (CSS Text 3 §6.2): text-align の一括指定の個別の性質。text-align-last は変えない */
import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { cascadeStyles, HTML_UA_CSS } from '../src/cssCascade';
import { unsupportedCssReport } from '../src/cssUnsupported';
import { parseCss } from '../src/htmlPaged';

const alignOf = (style: string) => {
  const { document: d } = parseHTML(`<html><body><p id="a" style="${style}">x</p></body></html>`);
  const st = cascadeStyles(d as never, '', { uaCss: HTML_UA_CSS }).style(d.getElementById('a') as never);
  return [st.getPropertyValue('text-align'), st.getPropertyValue('text-align-last')];
};

describe('text-align-all', () => {
  it('ほかの行のそろえ方だけを変える', () => {
    expect(alignOf('text-align: justify-all; text-align-all: center')).toEqual(['center', 'justify']);
    expect(alignOf('text-align-last: right; text-align-all: justify')).toEqual(['justify', 'right']);
  });
  it('justify-all と知らない値は無効', () => {
    expect(alignOf('text-align-all: justify-all')).toEqual(['start', 'auto']);
    expect(alignOf('text-align: right; text-align-all: middle')).toEqual(['right', 'auto']);
  });
  it('後に書いた text-align は、text-align-all と text-align-last の両方を決める', () => {
    expect(alignOf('text-align-all: center; text-align-last: left; text-align: right')).toEqual(['right', 'auto']);
  });
  it('未対応に数えない', () => {
    expect(unsupportedCssReport(parseCss('p { text-align-all: center }'))).toEqual({ unsupported: {}, unknown: {}, invalid: {} });
  });
});
