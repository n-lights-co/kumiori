/**
 * EPS の解釈系で JavaScript の呼び出しのスタックが尽きたときに、PostScript のエラー (execstackoverflow) にして、例外を外へ漏らさない。
 * スタックの尽きた所で初めて正規表現を使うと、正規表現のコンパイルが失敗して SyntaxError になり、それが epsToSvg の外まで漏れていた。
 * 正規表現は、モジュールを読み込んでから初めて使うときにコンパイルされるので、この試験は (他の試験がスタックを尽かせる前に走るように) ファイルを分ける
 */
import { describe, expect, it } from 'vitest';
import { epsToSvg } from '../src/eps';
import { latin1 } from '../src/psInterp';

const eps = (body: string) => latin1(`%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 100 100\n${body}\nshowpage\n`);

/** 自分を塗る模様 (PaintProc の中で、同じ模様を setcolor して rectfill する) */
const selfPattern =
  '/P << /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10\n' +
  ' /PaintProc { pop /Pattern setcolorspace Q setcolor 0 0 10 10 rectfill } >> matrix makepattern def\n' +
  '/Q P def\n/Pattern setcolorspace P setcolor 0 0 100 100 rectfill';

/** 模様の中に模様を 6 段入れ子にする (段ごとに細かいタイル) */
const nestedPattern =
  '/mk { /inner exch def << /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 100 100] /XStep 1 /YStep 1\n' +
  ' /PaintProc { pop /Pattern setcolorspace inner setcolor 0 0 100 100 rectfill } >> matrix makepattern } def\n' +
  '/p0 << /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 1 1] /XStep 1 /YStep 1 /PaintProc { pop 0 0 1 1 rectfill } >> matrix makepattern def\n' +
  '/cur p0 def 1 1 6 { pop cur mk /cur exch def } for\n' +
  '/Pattern setcolorspace cur setcolor 0 0 100 100 rectfill';

describe('JavaScript のスタックが尽きたとき', () => {
  it('入れ子の模様でスタックが尽きても、epsToSvg は例外を投げずに execstackoverflow のエラーを返す', { timeout: 120_000 }, async () => {
    for (const body of [selfPattern, nestedPattern]) {
      const r = await epsToSvg(eps(body));
      expect(r?.error ?? '').toMatch(/^execstackoverflow/);
    }
  });
});
