/**
 * fontkitShaping — fontkit (3.0) の書体の layout (字の並びを字形の並びにする入口) に、組版の側の決めと、fontkit の整形の補いを足す。
 *
 * layout は、測るとき (measurer.ts)・字形の番号と位置を決めるとき (areaResources.ts)・輪郭で描くとき (canvasRenderer.ts)・
 * PDF の符号にするとき (pdfFont.ts) の、どれもが通る。書体の原型に 1 回だけ差し替える。
 *
 * 1. ベンガル文字の、語の途中の音節の前に置く母音記号が、語頭の形になる (組版の側の決め)
 *    ベンガル文字の書体は、前に置く母音記号 ে (E)・ৈ (AI) に、語頭の形 (前の字とつなぐ横線が左に出ない形) を持ち、機能 init で選ぶ
 *    (Microsoft「Developing OpenType Fonts for Bengali Script」の Features の Initial form の項: 語頭の母音記号 E・AI を、前の側に
 *    つなぎの横線の無い字形に置き換える機能)。
 *    init を当てるのは語頭の音節だけだが、組版は字の単位 (音節) ごとに書体へ渡すので、fontkit は、どの音節も文字列の先頭 = 語頭と見て
 *    init を当て、語の途中の ে・ো などの頭の線が、前の字とつながらない。組版が、語の途中の単位に印 (NOT_WORD_INITIAL) を付けて渡すので、
 *    その印があるときは init を当てない。
 *
 * 2. クメール文字の文脈の合字 clig は、整形に必須の機能 (Microsoft「Developing OpenType Fonts for Khmer Script」の Features の表で
 *    Required。子音と母音記号 AA をつないだ字形「បា」など。HarfBuzz も、合字の指定によらず当てる)。fontkit のインド系の整形も clig を
 *    当てるが、呼び出し側が任意の合字を切る指定 (clig: false) を渡すと当たらないので、その指定を外す。
 *
 * 3. シンハラ文字の整形の設定 (fontkit の整形の補い)
 *    fontkit 3.0 は、シンハラ文字をインド系の整形 (IndicShaper) で組むが、用字ごとの設定の表にシンハラ文字が無く、既定の設定
 *    (レフは「ラ + ヴィラーマ」から暗に作る) で組む。シンハラ文字のレパヤ (ラ + アル・ラクナ + ZWJ。Unicode 標準 13 章 Sinhala) は、
 *    明示の形 (ZWJ の付いたもの) だけがレフになるので、既定の設定では、ZWJ があるためにレフにならず、次の子音との 1 つの字形にならない
 *    (ර්‍ක・ධර්‍ම)。HarfBuzz のインド系の整形のシンハラ文字の設定 (ヴィラーマ U+0DCA・レフは明示の形・レフは基底の字の後ろ) にする。
 *    手元の書体 (Noto Sans Sinhala) と、試験と説明書のシンハラ語 51 語で、HarfBuzz と同じ字形と位置になることを確かめた。
 *
 * fontkit 1.x (@pdf-lib/fontkit) のときに補っていた、音節に分ける処理の落ち (regeneratorRuntime)・タイ文字とラオ文字の SARA AM・
 * 記号を選んで飛ばす指定・前の文脈の並びの順・字形の「表す字」・位置の無い記号の規則・汎用の整形の音節に入らない字形とレフ・
 * 字形を消す規則・字形を増やす規則・読めない Lookup・ミャンマー文字の並べ替え・アラビア文字とヘブライ文字の結合文字の順は、
 * fontkit 3.0 で直っている (補いを 1 つずつ外して、試験と HarfBuzz との照合で同じ結果になることを確かめた。design/pdf-writer.md の 15 節)。
 *
 * ほかに、整形の手間の上限 (fontSanity.ts) と、組めない文字の並びを整形の表を使わずに組み直す所を、ここで包む。
 */

import { IndicShaper } from 'fontkit/shapers/IndicShaper';
import { msg } from './messages';
import { LookupBudgetError, ReadBudgetError, disableLayoutTables, withLayoutBudget, withoutLayoutTables, fontNotice, patchLookupBudget, resetLookupBudget } from './fontSanity';

/** 差し替え済みの印 (fontkit の原型に付ける。pdfFont.ts の patchFontkitSubset と同じ決まり) */
const SHAPING_PATCHED = Symbol.for('kumiori.fontkitShapingPatched');
const SINHALA_PATCHED = Symbol.for('kumiori.fontkitSinhalaPatched');

/** クメール文字 (U+1780〜U+17FF) を含む */
const KHMER_TEXT = /[\u1780-\u17FF]/;

/**
 * 「語頭の形にしない」ことを表す、機能の名前の代わりの印 (上の 1)。組版 (inlineFlatten.ts) が、語の途中のベンガル文字の字の単位の書式に足し、
 * 測るとき・字形を決めるとき・描くときの layout に、ほかの機能と同じ道で届く。書体の機能の名前 (英数字 4 字) とは重ならない
 */
export const NOT_WORD_INITIAL = '-init';

/** 機能の指定に NOT_WORD_INITIAL があれば、それを「init を当てない」に読み替えたもの (無ければ、そのまま) */
function resolveWordInitial(features: unknown): unknown {
  if (Array.isArray(features)) {
    if (!features.includes(NOT_WORD_INITIAL)) return features;
    return { ...Object.fromEntries(features.filter((f) => f !== NOT_WORD_INITIAL).map((f) => [f, true])), init: false };
  }
  if (!features || typeof features !== 'object' || !(NOT_WORD_INITIAL in features)) return features;
  const { [NOT_WORD_INITIAL]: _, ...rest } = features as Record<string, boolean>;
  return { ...rest, init: false };
}

/**
 * 上の 3: インド系の整形の計画 (planFeatures) が用字の設定を選んだ後、シンハラ文字なら HarfBuzz の設定にする
 * (hb-ot-shaper-indic の設定の表のシンハラ文字の行: virama U+0DCA・REPH_POS_AFTER_MAIN・REPH_MODE_EXPLICIT・BLWF_MODE_PRE_AND_POST)。
 * レフの位置の値は、fontkit の中の表 (POSITIONS) が外から読めないので、その After_Main の値 (32) を書く。値が変われば、試験 (indicScripts.test.ts) が落ちる
 */
function patchSinhalaConfig() {
  type Plan = { unicodeScript?: string; indicConfig?: Record<string, unknown> };
  const shaper = IndicShaper as unknown as { planFeatures?: (plan: Plan) => void; [SINHALA_PATCHED]?: boolean };
  if (shaper[SINHALA_PATCHED] || typeof shaper.planFeatures !== 'function') return;
  const planFeatures = shaper.planFeatures;
  shaper.planFeatures = function (this: unknown, plan: Plan) {
    planFeatures.call(this, plan);
    if (plan.unicodeScript === 'Sinhala' && plan.indicConfig) plan.indicConfig = { ...plan.indicConfig, virama: 0x0dca, rephPos: 32, rephMode: 'Explicit', blwfMode: 'Pre_And_Post' };
  };
  shaper[SINHALA_PATCHED] = true;
}

/** 結合文字 (一般カテゴリ M) と ZWNJ・ZWJ だけの文字列 (基底の字の無い並び) */
const MARKS_ONLY = /^[\p{M}\u200c\u200d]+$/u;

/** fontkit の書体の layout を差し替える (上の 1・2。fontkit の書体の原型に 1 回だけ)。上の 3 も、ここで 1 回だけ当てる */
export function patchFontkitShaping(fk: unknown) {
  patchSinhalaConfig();
  type Proto = { layout?: (this: unknown, text: unknown, ...rest: unknown[]) => unknown; [SHAPING_PATCHED]?: boolean };
  // layout を持つ原型 (TTFFont。WOFF・WOFF2 の書体はそれを継ぐ)
  let proto = Object.getPrototypeOf(fk ?? null) as Proto | null;
  while (proto && !Object.prototype.hasOwnProperty.call(proto, 'layout')) proto = Object.getPrototypeOf(proto) as Proto | null;
  if (!proto || proto[SHAPING_PATCHED] || typeof proto.layout !== 'function') return;
  const layout = proto.layout;
  const shaped = function (this: unknown, text: unknown, ...rest: unknown[]) {
    if (typeof text === 'string' && KHMER_TEXT.test(text)) {
      // 2: クメール文字の文脈の合字は、任意の合字を切る指定 (clig: false) で止めない
      const f = rest[0];
      if (f && typeof f === 'object' && !Array.isArray(f) && (f as { clig?: boolean }).clig === false) {
        const { clig: _clig, ...others } = f as Record<string, boolean>;
        rest[0] = others;
      }
    }
    // 1: 語の途中の印は、init を当てない指定にする (組版は、印をベンガル文字の字の単位にだけ付ける)
    rest[0] = resolveWordInitial(rest[0]);
    return layout.call(this, text, ...rest);
  };
  let depth = 0;
  proto.layout = function (text0, ...rest) {
    // 文脈の Lookup の呼び出しの数を、1 回の整形ごとに数える (fontSanity.ts の patchLookupBudget。入れ子の layout は外の数のまま)
    if (depth === 0) {
      patchLookupBudget(this);
      resetLookupBudget();
    }
    depth++;
    try {
      // 整形の表の遅れて読む部分 (Lookup・部分表) の読みに上限を置く (fontSanity.ts の withLayoutBudget)
      return depth === 1 ? withLayoutBudget(this, () => shaped.call(this, text0, ...rest)) : shaped.call(this, text0, ...rest);
    } catch (e) {
      // 整形の表 (GSUB・GPOS・morx) の手間が上限を超えた書体 (呼び出しの多すぎる Lookup、読みの大きすぎる表) は、
      // 文書の全体を失敗にせず、整形の表を使わずに組み直す (字は cmap の字形、送りは hmtx)。知らせは書体ごとに 1 度。
      // ほかの例外 (壊れた表の参照の先が、特定の字の並びのときだけ引かれる書体など) は、書体の整形は止めずに (止めると、正当な書体の
      // 組み方が変わる: Noto Sans Sinhala は、ある字の並びで fontkit が「reading 'syllable'」の例外を出し、整形を止めると、ほかの行の合字も
      // 外れた)、その 1 回の呼び出しだけを、整形の表を使わずに組み直す (字は cmap の字形、送りは hmtx)。前は例外を呼ぶ側に返していたので、
      // 字形の番号の付かない字が PDF で黙って抜け (areaResources.ts)、PDF の符号にする所 (pdf-lib の encodeText) では文書の全体が失敗した。
      // 知らせは書体ごとに 1 度。組み直しも失敗すれば (cmap・hmtx も読めない)、元の例外を返す
      const budget = e instanceof LookupBudgetError || e instanceof ReadBudgetError;
      if (depth === 1 && !budget) {
        let plain: unknown;
        try {
          resetLookupBudget();
          plain = withLayoutBudget(this, () => withoutLayoutTables(this, () => layout.call(this, text0, ...rest)));
        } catch {
          throw e;
        }
        // 基底の字の無い記号だけの並び (書体を選ぶときに 1 字ずつ測る、単独のヴィラーマなど) は、正当な書体でも、fontkit の汎用の整形が
        // 音節に分けられずに落ちる (Noto Sans Sinhala の U+0DCA だけの並び: 「reading 'syllable'」)。書体の壊れではなく、組み直した結果は
        // 前と同じ (測る所が例外を受けて使っていた hmtx の送り) なので、知らせない
        if (typeof text0 === 'string' && MARKS_ONLY.test(text0)) return plain;
        const why = e instanceof Error ? e.message : String(e);
        fontNotice(this, 'layout-run', () => msg(`整形の表 (GSUB・GPOS・morx) で組めない文字の並びがあります (${why})。その並びは、合字・カーニングなどの機能を使わずに組みます`, `some text cannot be shaped with the layout tables (GSUB, GPOS, morx) (${why}); that text is set without ligatures, kerning or other features`));
        return plain;
      }
      if (depth !== 1 || !budget || !disableLayoutTables(this)) throw e;
      const why = e instanceof LookupBudgetError ? msg('Lookup の呼び出しが多すぎる', 'too many lookup calls') : msg('表の読みが大きすぎる', 'the tables take too much to read');
      fontNotice(this, 'layout', () => msg(`整形の表 (GSUB・GPOS・morx) で文字を組めません (${why})。このフォントは、合字・カーニングなどの機能を使わずに組みます`, `cannot shape text with the layout tables (GSUB, GPOS, morx) (${why}); this font is set without ligatures, kerning or other features`));
      resetLookupBudget();
      return withLayoutBudget(this, () => shaped.call(this, text0, ...rest), true);
    } finally {
      depth--;
    }
  };
  proto[SHAPING_PATCHED] = true;
}
