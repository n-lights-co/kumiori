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
 * 4. 字の言語 (組版の側の決め)
 *    内容の言語が分かれば、書体の言語系 (GSUB・GPOS の LangSysRecord。地域別の字形の locl など) を選んで組む (CSS Fonts 4 §6.2)。
 *    組版 (inlineFlatten.ts) が、言語で字形の変わる字の単位の書式に、言語系のタグの印 (languageFeature。'@ZHS' など) を足すので、
 *    測るとき・字形を決めるとき・描くときの layout に、ほかの機能と同じ道で届く。ここで、その印を layout の言語の引数に読み替える。
 *
 * 5. 前後の字の単位の文脈 (組版の側の決め)
 *    書体の文脈の規則 (GSUB の Chained Context など) は、字の単位の外の字を見て字形を決める (ベンガル文字の語の途中の母音記号など)。
 *    組版は字の単位ごとに書体へ渡すので、前後の単位を見て字形の変わる単位の書式に、前後の単位の字の印 (contextFeature) を足す
 *    (inlineFlatten.ts の contextPass。design/cross-boundary-shaping.md)。ここで、前後の字を足して組み、真ん中の字形を切り出す。
 *
 * 6・7. 点線の丸と、新しい字の字の種類 (下の INVALID_CLUSTERS・STAND_IN の説明を見る)
 *
 * ほかに、整形の手間の上限 (fontSanity.ts) と、組めない文字の並びを整形の表を使わずに組み直す所を、ここで包む。
 */

import { featureMap } from './featureValues';
import { IndicShaper } from 'fontkit/shapers/IndicShaper';
import { msg } from './messages';
import { LookupBudgetError, ReadBudgetError, disableLayoutTables, withLayoutBudget, withoutLayoutTables, fontNotice, patchLookupBudget, resetLookupBudget } from './fontSanity';
import { fromCodePoints } from './arrayLoop';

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

/**
 * 字の言語の印 (上の 4)。書体の言語系のタグ (OpenType の Language System Tag。'ZHS'・'KOR' など。用字を当てるときは 'JAN:hani' のように
 * ':' の後に OpenType の用字のタグ) の前に '@' を付けた、機能の名前の代わりの印。書体の機能の名前 (英数字 4 字) とは重ならない
 */
export const LANGUAGE_MARK = '@';
const languageMarks = new Map<string, string[]>();
/** 言語系のタグ tag の印 (機能の並びに足すもの)。同じタグには同じ配列を返す (inlineFlatten.ts の unitStyle は、配列ごとに書式を覚える) */
export function languageFeature(tag: string): string[] {
  let v = languageMarks.get(tag);
  if (!v) languageMarks.set(tag, (v = [LANGUAGE_MARK + tag]));
  return v;
}
/** 機能の名前が、組版が足した印 (NOT_WORD_INITIAL・言語の印) か (書体が持つ機能を選ぶ所では、落とさずに残す) */
export const isLayoutMark = (f: string): boolean => f === NOT_WORD_INITIAL || f.startsWith(LANGUAGE_MARK) || f.startsWith(CONTEXT_MARK);

/** 機能の指定から、言語の印を取り出す (印は除いた指定と、言語系のタグ)。印が無ければ、そのまま */
function takeLanguage(features: unknown): { features: unknown; language?: string } {
  if (Array.isArray(features)) {
    const mark = features.find((f) => typeof f === 'string' && f.startsWith(LANGUAGE_MARK));
    return mark ? { features: features.filter((f) => !(typeof f === 'string' && f.startsWith(LANGUAGE_MARK))), language: mark.slice(1) } : { features };
  }
  if (!features || typeof features !== 'object') return { features };
  let language: string | undefined;
  let rest: Record<string, unknown> | undefined;
  for (const k of Object.keys(features)) {
    if (!k.startsWith(LANGUAGE_MARK)) continue;
    rest ??= { ...(features as Record<string, unknown>) };
    if ((features as Record<string, unknown>)[k]) language = k.slice(1);
    delete rest[k];
  }
  return rest ? { features: rest, language } : { features };
}

/**
 * 前後の字の単位の文脈の印 (上の 5)。'~' の後に、前の単位の字・U+0002・後ろの単位の字を書いた、機能の名前の代わりの印。
 * 組版 (inlineFlatten.ts の contextPass) が、前後の単位を見て字形の変わる字の単位の書式に足す (design/cross-boundary-shaping.md)
 */
export const CONTEXT_MARK = '~';
/** 文脈の印の、前の単位と後ろの単位の区切り (印がこれで終わるなら、後ろの単位の文脈は無い) */
export const CONTEXT_SEP = '\u0002';
const contextMarks = new Map<string, string[]>();
/** 前の単位 before・後ろの単位 after の文脈の印 (機能の並びに足すもの)。同じ文脈には同じ配列を返す */
export function contextFeature(before: string, after: string): string[] {
  const k = before + CONTEXT_SEP + after;
  let v = contextMarks.get(k);
  if (!v) {
    if (contextMarks.size > 50000) contextMarks.clear();
    contextMarks.set(k, (v = [CONTEXT_MARK + k]));
  }
  return v;
}
/** 機能の指定から、文脈の印を取り出す (印を除いた指定と、前後の字) */
function takeContext(features: unknown): { features: unknown; context?: [string, string] } {
  const parse = (m: string): [string, string] => {
    const k = m.indexOf(CONTEXT_SEP, 1);
    return k < 0 ? [m.slice(1), ''] : [m.slice(1, k), m.slice(k + 1)];
  };
  if (Array.isArray(features)) {
    const mark = features.find((f) => typeof f === 'string' && f.startsWith(CONTEXT_MARK));
    return mark ? { features: features.filter((f) => f !== mark), context: parse(mark) } : { features };
  }
  if (!features || typeof features !== 'object') return { features };
  const mark = Object.keys(features).find((k) => k.startsWith(CONTEXT_MARK));
  if (!mark) return { features };
  const { [mark]: _m, ...rest } = features as Record<string, unknown>;
  return { features: rest, context: parse(mark) };
}

/**
 * 6. 字の並びの文法の誤りの印 (点線の丸)。インド系などの用字で、ほかの母音字と見分けにくい「独立の母音字 + 母音記号」の並び (Unicode 標準 12 章の
 *    用字ごとの表の「使わない並び」。デーヴァナーガリーの अ + ा (आ と同じ見た目) など) は、書体に点線の丸 (U+25CC) があれば、並びの最後の字の前に
 *    点線の丸を補って組む (誤った並びと分かるように)。並びの表は Microsoft の USE の仕様の IndicShapingInvalidCluster.txt
 *    (2019-11-08 版。HarfBuzz の hb-ot-shaper-vowel-constraints が同じ表から作る) の 103 の並び (符号位置を「-」でつないだもの)。
 *    fontkit 3.0 は、ほかの文法の誤り (単独の母音記号など) には点線の丸を補うが、この表の並びには補わない
 */
const INVALID_CLUSTERS = '905-946 905-93E 930-94D-907 909-941 90F-945 90F-946 90F-947 905-949 906-945 905-94A 906-946 905-94B 906-947 905-94C 906-948 905-945 905-93A 905-93B 906-93A 905-94F 905-956 905-957 985-9BE 98B-9C3 98C-9E2 A05-A3E A72-A3F A72-A40 A73-A41 A73-A42 A72-A47 A05-A48 A73-A4B A05-A4C A85-ABE A85-AC5 A85-AC7 A85-AC8 A85-AC9 A85-ACB A85-ABE-AC5 A85-ACC A85-ABE-AC8 AC5-ABE B05-B3E B0F-B57 B13-B57 B85-BC2 C12-C55 C12-C4C C3F-C55 C46-C55 C4A-C55 C89-CBE C92-CCC C8B-CBE D07-D57 D09-D57 D0E-D46 D12-D3E D12-D57 D85-DCF D85-DD0 D85-DD1 D8B-DDF D8D-DD8 D8F-DDF D91-DCA D91-DD9 D91-DDA D91-DDC D91-DDD D91-DDE D94-DDF 11005-11038 1100B-1103E 1100F-11042 11680-116AD 11686-116B2 11680-116B4 11680-116B5 11200-1122C 11240-1122E 11206-1122C 11200-11231 11200-11233 11200-1122C-11231 1122C-11230 1122C-11231 112B0-112E0 112B0-112E5 112B0-112E6 112B0-112E7 112B0-112E8 11481-114B0 114AA-114B5 114AA-114B6 1148B-114BA 1148D-114BA 11600-11639 11600-1163A 11601-11639 11601-1163A';
let invalidClusters: Map<number, number[][]> | undefined;
/** 表の並びを含みうる字 (インド系の用字と、ブラーフミー・ホージキー・ティルフタなどの用字) */
const INVALID_CLUSTER_TEXT = /[\u0900-\u0DFF\u{11000}-\u{116FF}]/u;
/** text の中の、表の並びの最後の字の前に点線の丸を補った文字列 (並びが無ければ undefined) */
function withInvalidClusterMarks(text: string): string | undefined {
  if (!invalidClusters) {
    invalidClusters = new Map();
    for (const e of INVALID_CLUSTERS.split(' ')) {
      const [first, ...rest] = e.split('-').map((h) => parseInt(h, 16));
      let l = invalidClusters.get(first);
      if (!l) invalidClusters.set(first, (l = []));
      l.push(rest);
    }
  }
  const cps = [...text].map((c) => c.codePointAt(0)!);
  let out: number[] | undefined;
  for (let i = 0; i < cps.length; i++) {
    const rests = invalidClusters.get(cps[i]);
    const hit = rests?.find((r) => r.every((c, k) => cps[i + 1 + k] === c));
    if (!hit) {
      out?.push(cps[i]);
      continue;
    }
    out ??= cps.slice(0, i);
    out.push(cps[i], ...hit.slice(0, -1), 0x25cc, hit[hit.length - 1]);
    i += hit.length;
  }
  return out ? fromCodePoints(out) : undefined;
}

/**
 * 7. fontkit 3.0 の、インド系の整形の字の種類の表 (Unicode 12 ごろのもの) に無い、後の版で足された・種類の変わった字。整形の字の種類を、
 *    同じ種類の字 (Indic_Syllabic_Category が同じ字) として扱う (字形の番号は元の字のまま)。表に無い字は、fontkit が文法の誤りとみなして
 *    点線の丸を補う (テルグ文字の ౝ + ヴィラーマ、カンナダ文字の ೱ) か、文法の誤りの単独の記号に補わない (カンナダ文字の ೳ、シンハラ文字の ඁ)。
 *    種類は Unicode 15.1 の IndicSyllabicCategory.txt: U+0C5D・U+0CDD は Consonant_Dead (同じ用字の NA の字として扱う)、
 *    U+0CF1・U+0CF2 は Consonant_With_Stacker (同じ用字の KA)、U+0CF3・U+0D81 は Bindu (同じ用字の ANUSVARA)。HarfBuzz と同じ字形になることを確かめた
 */
const STAND_IN: Record<number, number> = { 0x0c5d: 0x0c28, 0x0cdd: 0x0ca8, 0x0cf1: 0x0c95, 0x0cf2: 0x0c95, 0x0cf3: 0x0c82, 0x0d81: 0x0d82 };
const STAND_IN_TEXT = /[\u0C5D\u0CDD\u0CF1-\u0CF3\u0D81]/;

/** 機能の指定に NOT_WORD_INITIAL があれば、それを「init を当てない」に読み替えたもの (無ければ、そのまま) */
function resolveWordInitial(features: unknown): unknown {
  if (Array.isArray(features)) {
    if (!features.includes(NOT_WORD_INITIAL)) return features;
    return { ...featureMap(features.filter((f) => f !== NOT_WORD_INITIAL)), init: false };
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
    // 4: 言語の印は、layout の言語の引数にする (layout(text, features, script, language, direction)。呼ぶ側が言語を渡していれば、それを使う)
    const lang = takeLanguage(rest[0]);
    if (lang.features !== rest[0]) {
      rest[0] = lang.features;
      if (lang.language && rest[2] == null) {
        // 印は「言語系のタグ」か「言語系のタグ:用字のタグ」(共通の字に当てる前後の字の用字。inlineFlatten.ts の contextScripts)。
        // 言語系のタグの無い印 (「:用字のタグ」) は、用字だけを渡す (言語の無い文・書体にその言語系の無い文の共通の字)
        const [language, script] = lang.language.split(':');
        if (language) rest[2] = language;
        if (script && rest[1] == null) rest[1] = script;
      }
    }
    // 6: 文法の誤りの並びに点線の丸を補う (書体に点線の丸があるときだけ)
    if (typeof text === 'string' && INVALID_CLUSTER_TEXT.test(text) && (this as { hasGlyphForCodePoint(c: number): boolean }).hasGlyphForCodePoint(0x25cc)) text = withInvalidClusterMarks(text) ?? text;
    // 7: 新しい字の整形の字の種類 (字形の並びを作ってから、その字の字形の「表す字」を同じ種類の字にして組む)
    const lay = (t: unknown): unknown => {
      if (typeof t !== 'string' || !STAND_IN_TEXT.test(t)) return layout.call(this, t, ...rest);
      const f = this as { glyphsForString(s: string): Array<{ id: number; codePoints: number[] }> };
      return layout.call(this, f.glyphsForString(t).map((g) => (g.codePoints.length === 1 && STAND_IN[g.codePoints[0]] ? { id: g.id, codePoints: [STAND_IN[g.codePoints[0]]] } : g)), ...rest);
    };
    // 5: 文脈の印は、前後の単位を足して組み、真ん中の字形を切り出す
    const ctx = takeContext(rest[0]);
    if (ctx.context && typeof text === 'string') {
      rest[0] = ctx.features;
      const [before, after] = ctx.context;
      type Run = { glyphs: unknown[]; positions: unknown[] };
      const own = lay(text) as Run;
      const full = lay(before + text + after) as Run;
      const beforeRun = before ? (lay(before) as Run) : undefined;
      const nb = beforeRun ? beforeRun.glyphs.length : 0;
      const na = after ? (lay(after) as Run).glyphs.length : 0;
      // 前の単位・後ろの単位の字形の数は、それぞれを単独で組んだ数とし、その間を、この単位の字形とする。真ん中の字形の数は、文脈で
      // 変わってよい (ミャンマー文字の ၌ の前に、書体が空きの字形を足す)。単位の境目に書体が足した字形は、境目の後ろの単位のものとする
      // (この単位の字形の数は、前の単位と続けて組んだ並びから決める)。前・真ん中の字形の表す字が、それぞれを単独で組んだ字形の表す字と
      // 同じときだけ、真ん中を使う (ほかは、単位だけで組んだもの)。表す字は、字の集まりで比べる (書体の整形が字を分けると (ベンガル文字の
      // ো → ে + া、ミャンマー文字の ၌ → 空き + ၌)、fontkit は分けた字形のそれぞれに元の字を付ける)
      const cps = (gs: unknown[]) => [...new Set((gs as Array<{ codePoints?: number[] }>).flatMap((g) => g.codePoints ?? []))].sort((x, y) => x - y).join(',');
      const nt = own.glyphs.length;
      let count = nt;
      if (full.glyphs.length !== nb + nt + na && before) count = (lay(before + text) as Run).glyphs.length - nb;
      const end = nb + count;
      if (count <= 0 || end > full.glyphs.length - na) return own;
      const mid = full.glyphs.slice(nb, end);
      if (cps(mid) !== cps(own.glyphs) || (beforeRun && cps(full.glyphs.slice(0, nb)) !== cps(beforeRun.glyphs))) return own;
      full.glyphs = mid;
      full.positions = full.positions.slice(nb, end);
      return full;
    }
    return lay(text);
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
      if (depth !== 1 || !budget) throw e;
      if (disableLayoutTables(this)) {
        const why = e instanceof LookupBudgetError ? msg('Lookup の呼び出しが多すぎる', 'too many lookup calls') : msg('表の読みが大きすぎる', 'the tables take too much to read');
        fontNotice(this, 'layout', () => msg(`整形の表 (GSUB・GPOS・morx) で文字を組めません (${why})。このフォントは、合字・カーニングなどの機能を使わずに組みます`, `cannot shape text with the layout tables (GSUB, GPOS, morx) (${why}); this font is set without ligatures, kerning or other features`));
      }
      resetLookupBudget();
      try {
        return withLayoutBudget(this, () => shaped.call(this, text0, ...rest), true);
      } catch (e2) {
        if (!(e2 instanceof LookupBudgetError || e2 instanceof ReadBudgetError)) throw e2;
        // 整形の表を止めた後も読みの予算を超えた: 呼び出しのフォントの表の読みの合計の上限 (fontReadsTotal) に当たった後は、残りが 0 なので、
        // 書体ごとの予算を戻しても、どの読みも超える。前は、この誤り (Kumiori の誤りでない Error) が呼び出しの外へ出て、文書の全体が失敗した
        // (上限の知らせは「残りのフォントの整形の表を使わずに組む」)。整形の表を使わない組み方は、字ごとに cmap と hmtx を引くだけで、
        // 読みは字の数に比例する (表の構造を展開しない) ので、予算の外で組む
        return withoutLayoutTables(this, () => layout.call(this, text0, ...rest));
      }
    } finally {
      depth--;
    }
  };
  proto[SHAPING_PATCHED] = true;
}
