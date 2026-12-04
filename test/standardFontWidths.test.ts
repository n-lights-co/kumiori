/**
 * 標準のフォント (Helvetica・Helvetica-Bold) の送りの表 (src/standardFontWidths.ts) が、pdf-lib の StandardFontEmbedder の
 * 1 字の幅と同じこと (表は pdf-lib の値から写した)。WinAnsiEncoding で書けない字は、どちらも幅が無い
 */
import { describe, expect, it } from 'vitest';
import { StandardFontEmbedder } from 'pdf-lib';
import { helveticaWidth } from '../src/standardFontWidths';

describe('標準のフォントの送りの表', () => {
  for (const [name, bold] of [
    ['Helvetica', false],
    ['Helvetica-Bold', true],
  ] as const)
    it(`${name}: U+0000〜U+1FFF の字の送りが、pdf-lib と同じ`, () => {
      const e = StandardFontEmbedder.for(name as Parameters<typeof StandardFontEmbedder.for>[0]);
      let n = 0;
      for (let cp = 0; cp < 0x2000; cp++) {
        let want: number | undefined;
        try {
          want = e.widthOfTextAtSize(String.fromCodePoint(cp), 1000);
        } catch {
          want = undefined;
        }
        expect(helveticaWidth(cp, bold), `U+${cp.toString(16)}`).toBe(want);
        if (want !== undefined) n++;
      }
      expect(n).toBeGreaterThan(190);
    });
});
