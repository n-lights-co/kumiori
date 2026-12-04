/**
 * 分綴の制限 (台帳 NC-04・NF-12):
 *  - CSS Text 4 §6.3.2〜§6.3.5 の hyphenate-character・hyphenate-limit-chars・hyphenate-limit-lines・hyphenate-limit-last・hyphenate-limit-zone
 *  - XSL 1.1 §7.10.1・§7.10.5〜§7.10.7・§7.16.1・§7.16.2 の country・hyphenation-character・hyphenation-push/remain-character-count・
 *    hyphenation-ladder-count・hyphenation-keep
 * どちらも同じ受け皿 (TextStyle.hyphenLimits) に写す。指定の無い文書の行分けは変えない
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { hyphenPositions, loadHyphenator } from '../src/hyphenation';
import { parseCss } from '../src/htmlPaged';
import { unsupportedCssReport } from '../src/cssUnsupported';
import { FontManager } from '../src/fontManager';
import { Measurer } from '../src/measurer';
import { LayoutEngine } from '../src/layoutEngine';
import { DEFAULT_FONTS, typesetFo, typesetHtml, type FontSpec } from '../src/index';
import type { Area, AreaTree, HyphenLimits } from '../src/types';
import { defaultFontBuffer, doc, ensureFonts, fontDir, walk } from './helpers';

const fileOf = (spec: FontSpec) => path.join(fontDir, path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
const loadFont = async (spec: FontSpec) => {
  const f = fileOf(spec);
  if (!fs.existsSync(f)) return undefined;
  const b = fs.readFileSync(f);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

/** Area Tree の行ごとの字 */
const linesOf = (tree: AreaTree): string[] => {
  const out: string[] = [];
  for (const sheet of tree.sheets)
    walk(sheet.page.regionBody as Area, (a) => {
      if (a.type !== 'line') return;
      let s = '';
      walk(a, (g) => {
        if (g.type === 'glyph') s += (g as unknown as { text: string }).text;
      });
      out.push(s);
    });
  return out;
};
/** 行末が分綴の字 (既定は U+002D) の行の番号 */
const hyphenated = (ls: string[], ch = '-') => ls.flatMap((l, k) => (l.endsWith(ch) ? [k] : []));

const TEXT = 'Typesetting engines must balance typographic considerations such as justification, hyphenation, and internationalization requirements';

let engine: LayoutEngine;
beforeAll(async () => {
  await ensureFonts(DEFAULT_FONTS.base);
  for (const l of ['en', 'en-GB']) await loadHyphenator(l);
  const fonts = new FontManager();
  await fonts.registerBuffer('Arimo', 400, await defaultFontBuffer('Arimo-Regular.ttf'), false);
  engine = new LayoutEngine(fonts, new Measurer(fonts, 'fontkit'), { defaultFontFamily: 'Arimo', hyphenate: hyphenPositions });
}, 300_000);

/** 幅 width pt (字は 10pt の Arimo) の、分綴する英語の段落の行 */
const lay = (text: string | unknown[], width: number, hyphenLimits?: HyphenLimits, extra: object = {}) =>
  linesOf(engine.layout(doc([{ type: 'block', width, hyphenate: true, language: 'en', textAlign: 'start', ...(hyphenLimits ? { hyphenLimits } : {}), ...extra, children: typeof text === 'string' ? [text] : text } as never])));

describe('分綴の制限 (組版)', () => {
  it('指定が無いとき: 行末の字は U+002D、語は 5 字以上、切れ目の前後は 2 字以上 (これまでと同じ)。空の組 (初期値に戻す指定) も同じ', () => {
    const base = lay(TEXT, 80);
    expect(base).toEqual(['Typesetting en-', 'gines must bal-', 'ance typographic', 'considerations', 'such as justifica-', 'tion, hyphenation,', 'and international-', 'ization require-', 'ments']);
    expect(lay(TEXT, 80, {})).toEqual(base);
    // CSS Text 4 §6.3.4 の注が auto に勧める値 (語 5・前 2・後 2) を指定しても同じ
    expect(lay(TEXT, 80, { minWord: 5, minBefore: 2, minAfter: 2 })).toEqual(base);
    // 4 字の語は分綴しない
    expect(lay('also into', 14).join('|')).not.toContain('-');
  });

  it('hyphenate-character: 行末に出す字を替える。2 字以上の文字列・空の文字列 (何も出さずに分ける) も', () => {
    const base = lay(TEXT, 80);
    const u2010 = lay(TEXT, 80, { character: '\u2010' });
    expect(u2010).toEqual(base.map((l) => l.replace(/-$/, '\u2010')));
    expect(hyphenated(u2010, '\u2010')).toEqual([0, 1, 4, 6, 7]);
    const two = lay(TEXT, 100, { character: '=>' });
    expect(two.filter((l) => l.endsWith('=>')).length).toBeGreaterThan(0);
    expect(two.join('').replace(/=>| /g, '')).toBe(TEXT.replace(/ /g, ''));
    // 空の文字列: 語の途中で分かれるが、字は足されない
    const none = lay(TEXT, 80, { character: '' });
    expect(none.join('|')).not.toContain('-');
    expect(none[0]).toBe('Typesetting en');
    expect(none[1].startsWith('gines')).toBe(true);
  });

  it('hyphenate-limit-chars: 語の最小の字数・切れ目の前後の最小の字数', () => {
    // 語 12 字以上: typographic (11 字) は分けない。considerations (14 字) は分ける
    const w12 = lay(TEXT, 80, { minWord: 12 });
    expect(w12).toContain('typographic con-');
    expect(w12.join('|')).not.toMatch(/Typesetting en-|typo-/);
    // 前後 4 字以上: en-gines (前 2 字)・bal-ance (前 3 字)・re-quirements は使わない
    const b4 = lay(TEXT, 80, { minBefore: 4, minAfter: 4 });
    for (const l of b4.filter((x) => x.endsWith('-'))) expect(l.split(' ').pop()!.length - 1).toBeGreaterThanOrEqual(4);
    expect(b4.slice(0, 3)).toEqual(['Typesetting', 'engines must', 'balance typo-']);
    // 後ろ 9 字以上: justifica-tion (後ろ 4 字)・international-ization (後ろ 7 字) は使わない
    const a9 = lay(TEXT, 80, { minAfter: 9 });
    expect(a9.join('|')).not.toMatch(/justifica-|international-/);
    // 語 4 字以上に下げると、4 字の語も分ける (規則が許す位置で。前後は規則の決まりで 2 字以上)
    expect(lay('also into', 14, { minWord: 4 })).toEqual(['al-', 'so', 'in-', 'to']);
  });

  it('hyphenate-limit-lines・hyphenation-ladder-count: 続けて分綴する行の数の上限。超える行は、語を次の行へ送る', () => {
    // 制限なし: 1・2 行目、7・8 行目が続けて分綴される
    expect(hyphenated(lay(TEXT, 80))).toEqual([0, 1, 4, 6, 7]);
    const one = lay(TEXT, 80, { maxLines: 1 });
    expect(one).toEqual(['Typesetting en-', 'gines must', 'balance typo-', 'graphic', 'considerations', 'such as justifica-', 'tion, hyphenation,', 'and international-', 'ization', 'requirements']);
    const hs = hyphenated(one);
    for (let k = 1; k < hs.length; k++) expect(hs[k] - hs[k - 1]).toBeGreaterThan(1);
    // 2 行まで: 続けて 3 行は分綴しない
    const narrow = lay(TEXT, 60, { maxLines: 2 });
    const h2 = hyphenated(narrow);
    for (let k = 2; k < h2.length; k++) expect(h2[k] - h2[k - 2]).toBeGreaterThan(2);
    // 0: 分綴しない (どの語も 1 行に収まる幅)
    expect(hyphenated(lay(TEXT, 100))).toEqual([1, 4, 5]);
    expect(hyphenated(lay(TEXT, 100, { maxLines: 0 }))).toEqual([]);
    // 上限が大きければ、制限なしと同じ
    expect(lay(TEXT, 80, { maxLines: 5 })).toEqual(lay(TEXT, 80));
  });

  it('ほかに分けられる位置の無い行 (1 語だけの行) は、制限があっても分綴する (CSS Text 4 §6.3.5: 守れないことがある)', () => {
    const ls = lay('internationalization', 50, { maxLines: 0 });
    expect(ls.length).toBeGreaterThan(1);
    expect(ls[0].endsWith('-')).toBe(true);
  });

  it('hyphenate-limit-last: always は、段落の最後の行の 1 つ前の行を分綴しない (CSS Text 4 §6.3.5 の例)', () => {
    const base = lay(TEXT, 80);
    expect(base.slice(-2)).toEqual(['ization require-', 'ments']);
    const last = lay(TEXT, 80, { noLast: true });
    expect(last.slice(-2)).toEqual(['ization', 'requirements']);
    // ほかの行は変わらない
    expect(last.slice(0, 7)).toEqual(base.slice(0, 7));
    // 仕様の例: 「to show Antarc-/tica.」は「to show/Antarctica.」になる
    // (例文は CSS Text Module Level 4 §6.3.5 の例の 1 文。仕様の例と照らすため、そのまま使う)
    const ex = 'This is just a simple example to show Antarctica.';
    const w = 72;
    expect(lay(ex, w).slice(-2)).toEqual(['to show Antarc-', 'tica.']);
    expect(lay(ex, w, { noLast: true }).slice(-2)).toEqual(['to show', 'Antarctica.']);
  });

  it('hyphenate-limit-zone: 語を次の行へ送ったときの行末の空きが、この幅以下なら分綴しない。百分率は行の長さに対する割合', () => {
    const base = lay(TEXT, 80);
    // 1 行目「Typesetting」だけにすると空きは約 28pt、2 行目「gines must」→ …。空きが大きい行だけ分綴が残る
    // 1 行目を「Typesetting」だけにしたときの空きは約 28pt: 20pt の幅では分綴し、30pt の幅では分綴しない
    expect(lay(TEXT, 80, { zone: 20 })).toEqual(base);
    const z = lay(TEXT, 80, { zone: 30 });
    expect(z.slice(0, 4)).toEqual(['Typesetting', 'engines must', 'balance typo-', 'graphic consider-']);
    expect(lay(TEXT, 80, { zoneRatio: 0.375 })).toEqual(z);
    // 行の長さと同じ幅: どの行も分綴しない
    expect(hyphenated(lay(TEXT, 100, { zone: 100 }))).toEqual([]);
    // ごく小さい幅: 変わらない
    expect(lay(TEXT, 80, { zone: 0.5 })).toEqual(base);
  });

  it('ソフトハイフン (U+00AD) で分けた行にも、行末の字・行の数の上限・最後の行の扱いが効く。字数の制限は、指定したときだけ効く', () => {
    const soft = 'inter\u00ADnational\u00ADization';
    expect(lay(soft, 50, undefined, { hyphenate: false })[0]).toBe('inter-');
    expect(lay(soft, 50, { character: '\u2010' }, { hyphenate: false })[0]).toBe('inter\u2010');
    // 字数の制限の指定が無ければ、短い語のソフトハイフンも使う (これまでと同じ)
    expect(lay('xx ab\u00ADcd', 20, undefined, { hyphenate: false })).toEqual(['xx', 'ab-', 'cd']);
    // 指定すれば、足りない位置は使わない。結合文字 (Mn) は字数に数えない (§6.3.4): 「ré」(r・e・U+0301) は 2 字
    const word = 'xx re\u0301\u00ADsume\u0301s';
    expect(lay(word, 22, undefined, { hyphenate: false })[1].normalize('NFD')).toBe('re\u0301-');
    expect(lay(word, 22, { minBefore: 2 }, { hyphenate: false })[1].normalize('NFD')).toBe('re\u0301-');
    expect(lay(word, 22, { minBefore: 3 }, { hyphenate: false }).join('|')).not.toContain('-');
    expect(lay(word, 22, { minWord: 8 }, { hyphenate: false }).join('|')).not.toContain('-');
    expect(lay(word, 22, { minAfter: 6 }, { hyphenate: false }).join('|')).not.toContain('-');
    // 行の数の上限・最後の行
    const many = 'aa bbbb\u00ADcccc dd eeee\u00ADffff gg hhhh\u00ADiiii jj kkkk\u00ADllll mm';
    expect(lay(many, 44, undefined, { hyphenate: false })).toEqual(['aa bbbb-', 'cccc dd', 'eeeeffff', 'gg hhhh-', 'iiii jj kkkk-', 'llll mm']);
    expect(lay(many, 44, { noLast: true }, { hyphenate: false })).toEqual(['aa bbbb-', 'cccc dd', 'eeeeffff', 'gg hhhh-', 'iiii jj', 'kkkkllll', 'mm']);
    expect(hyphenated(lay(many, 44, { maxLines: 0 }, { hyphenate: false }))).toEqual([]);
  });

  it('最後の行の終わりの端をずらす指定 (last-line-end-indent。XSL 1.1 §7.16.3) と一緒に指定しても、両方が効く', () => {
    const base = lay(TEXT, 80);
    expect(base.slice(-2)).toEqual(['ization require-', 'ments']);
    // 最後の行を 30pt 短く (50pt に) する。「ments」は入るので、端をずらすだけなら行分けは変わらない
    expect(lay(TEXT, 80, undefined, { lastLineEndIndent: 30 })).toEqual(base);
    // 続けて分綴する行は 1 行まで: 「ization require-」をやめて語を送る。送った「requirements」は、ずらした幅 (50pt) に入らず、
    // ほかに分けられる位置も無いので、分綴して最後の行へ送る (最後の行は、ずらした端を越えない)
    const one = lay(TEXT, 80, { maxLines: 1 }, { lastLineEndIndent: 30 });
    expect(one).toEqual(['Typesetting en-', 'gines must', 'balance typo-', 'graphic', 'considerations', 'such as justifica-', 'tion, hyphenation,', 'and international-', 'ization', 'require-', 'ments']);
    // 最後の行を 40pt 長く (120pt に) する: 端をずらすだけなら「ization requirements」が最後の行に入る
    const wide = lay(TEXT, 80, undefined, { lastLineEndIndent: -40 });
    expect(wide.slice(-2)).toEqual(['and international-', 'ization requirements']);
    // そこへ hyphenate-limit-last: always: 「残りが最後の 1 行に収まるか」を、ずらした幅 (120pt) で確かめるので、
    // 最後の行の 1 つ前になる「and international-」は分綴しない
    const last = lay(TEXT, 80, { noLast: true }, { lastLineEndIndent: -40 });
    expect(last.slice(-3)).toEqual(['and', 'internationaliza-', 'tion requirements']);
    expect(last.slice(0, 6)).toEqual(wide.slice(0, 6));
    // どちらの指定も無い段落は変わらない
    expect(lay(TEXT, 80, {}, {})).toEqual(base);
  });
  it('box-decoration-break: clone の行内の枠 (CSS Fragmentation 3 §5.4) と一緒に指定しても、枠の空き・分綴の制限・最後の行の端のどれも効く', () => {
    // 左右に罫線 2pt + 余白 3pt の枠。clone なら、行ごとの断片の両端に 5pt ずつの空きが入る
    const box = (clone: boolean) => [{ type: 'inline', border: { left: { width: 2, color: '#000000' }, right: { width: 2, color: '#000000' } }, padding: { left: 3, right: 3 }, ...(clone ? { boxDecorationBreak: 'clone' } : {}), children: [TEXT] }];
    // 枠だけ: 行に入る字が 10pt ずつ減る (分綴した行の終わりにも、枠の空きが入る)
    const framed = lay(box(true), 80);
    expect(framed).toEqual(['Typesetting en-', 'gines must bal-', 'ance typo-', 'graphic consid-', 'erations such', 'as justification,', 'hyphenation,', 'and internation-', 'alization re-', 'quirements']);
    // 続けて分綴する行は 1 行まで + 最後の行を 30pt 短く (50pt に): 分綴した行が続かず、最後の行「ments」(字 27pt + 枠の空き 10pt) は 50pt に入る。
    // 「requirements」(字 58pt + 空き 10pt) は 50pt に入らないので、分綴して最後の行へ送る
    const all = lay(box(true), 80, { maxLines: 1 }, { lastLineEndIndent: 30 });
    expect(all).toEqual(['Typesetting en-', 'gines must', 'balance typo-', 'graphic', 'considerations', 'such as justifi-', 'cation,', 'hyphenation,', 'and internation-', 'alization', 'require-', 'ments']);
    const hy = hyphenated(all);
    expect(hy.every((k, i) => i === 0 || k - hy[i - 1] > 1)).toBe(true);
    // 切り直しで試した行は、続けて分綴した行の数に数えない: 分綴の制限だけの結果は、枠の空きの分を除けば同じ決まりで切れている
    expect(lay(box(true), 80, { maxLines: 1 })).toEqual([...all.slice(0, 10), 'requirements']);
    // clone でない枠 (slice) は、枠の無い段落と同じ行分け (始まりと終わりの 5pt だけ)
    expect(lay(box(false), 80, { maxLines: 1 }, { lastLineEndIndent: 30 }).slice(1, 8)).toEqual(lay(TEXT, 80, { maxLines: 1 }, { lastLineEndIndent: 30 }).slice(1, 8));
  });

  it('縦書きでも同じに効く', () => {
    const v = (lim?: HyphenLimits) => linesOf(engine.layout(doc([{ type: 'block', height: 100, hyphenate: true, language: 'en', textAlign: 'start', ...(lim ? { hyphenLimits: lim } : {}), children: [TEXT] } as never], 'vertical-rl')));
    const base = v();
    expect(hyphenated(base).length).toBeGreaterThan(0);
    expect(hyphenated(v({ maxLines: 0 }))).toEqual([]);
    expect(v({ character: '\u2010' }).some((l) => l.endsWith('\u2010'))).toBe(true);
  });
});

describe('分綴の制限 (CSS)', () => {
  const html = (style: string, body = TEXT, width = '80pt') =>
    `<!DOCTYPE html><html lang="en"><head><title>t</title><style>@page { size: 300pt 400pt; margin: 20pt } body { margin: 0; font: 10pt Arimo, sans-serif } p { margin: 0; width: ${width}; hyphens: auto; ${style} }</style></head><body><p>${body}</p></body></html>`;
  const run = async (style: string, body?: string, width?: string) => {
    const r = await typesetHtml(html(style, body, width), { name: 't.html', loadFont });
    return { lines: linesOf(r.areaTree), warnings: r.warnings, tree: r.areaTree };
  };

  it('指定の無い文書の行分けは、初期値を書いたときと同じ', async () => {
    const base = await run('');
    expect(hyphenated(base.lines).length).toBeGreaterThan(1);
    const init = await run('hyphenate-character: auto; hyphenate-limit-chars: auto; hyphenate-limit-lines: no-limit; hyphenate-limit-last: none; hyphenate-limit-zone: 0');
    expect(init.lines).toEqual(base.lines);
    expect(init.warnings.join('\n')).not.toMatch(/hyphenate/);
  });

  it('hyphenate-character・hyphenate-limit-chars・hyphenate-limit-lines・hyphenate-limit-last: always・hyphenate-limit-zone が効き、警告は出ない', async () => {
    const base = await run('');
    const ch = await run('hyphenate-character: "\\2010"');
    expect(ch.lines).toEqual(base.lines.map((l) => l.replace(/-$/, '\u2010')));
    expect(ch.warnings.join('\n')).not.toMatch(/hyphenate/);
    expect((await run('hyphenate-character: ""')).lines.join('|')).not.toContain('-');
    // 語 12 字以上・前後 4 字以上
    const cs = await run('hyphenate-limit-chars: 12 4');
    for (const l of cs.lines.filter((x) => x.endsWith('-'))) {
      const w = l.split(' ').pop()!;
      expect(w.length - 1).toBeGreaterThanOrEqual(4);
    }
    expect(cs.lines.join('|')).not.toMatch(/typo-|Typesetting en-/);
    // auto 3 (仕様の例): 語は UA の決めた 5 字、前後は 3 字
    const a3 = await run('hyphenate-limit-chars: auto 3');
    expect(a3.lines.join('|')).not.toMatch(/\ben-|\bre-/);
    const one = hyphenated((await run('hyphenate-limit-lines: 1')).lines);
    expect(one.length).toBeGreaterThan(0);
    for (let k = 1; k < one.length; k++) expect(one[k] - one[k - 1]).toBeGreaterThan(1);
    expect(hyphenated((await run('hyphenate-limit-lines: 0', TEXT, '100pt')).lines)).toEqual([]);
    // 仕様の例 (§6.3.5): 「to show Antarc-/tica.」が「to show/Antarctica.」になる
    // (例文は CSS Text Module Level 4 §6.3.5 の例の 1 文。仕様の例と照らすため、そのまま使う)
    const ex = 'This is just a simple example to show Antarctica.';
    expect((await run('', ex, '72pt')).lines.slice(-2)[0]).toMatch(/^to show Antarc(ti)?-$/);
    expect((await run('hyphenate-limit-last: always', ex, '72pt')).lines.slice(-2)).toEqual(['to show', 'Antarctica.']);
    expect(hyphenated((await run('hyphenate-limit-zone: 100%', TEXT, '100pt')).lines)).toEqual([]);
    expect(hyphenated((await run('hyphenate-limit-zone: 10em', TEXT, '100pt')).lines)).toEqual([]);
    const z = await run('hyphenate-limit-zone: 37.5%');
    expect(z.lines[0]).toBe('Typesetting');
    expect((await run('hyphenate-limit-zone: 3em')).lines).toEqual(z.lines);
    expect(z.warnings.join('\n')).not.toMatch(/hyphenate/);
  });

  it('受け継ぐ。子の指定で初期値に戻せる。読めない値の宣言は捨てる', async () => {
    const r = await typesetHtml(
      `<!DOCTYPE html><html lang="en"><head><title>t</title><style>body { margin: 0; font: 10pt Arimo, sans-serif; hyphens: auto; hyphenate-character: "="; hyphenate-limit-lines: 0 } p { margin: 0; width: 80pt } .b { hyphenate-limit-lines: no-limit } .c { hyphenate-limit-lines: no-limit; hyphenate-character: auto } .d { hyphenate-limit-lines: no-limit; hyphenate-limit-chars: 1 2 3 4; hyphenate-limit-lines: -1; hyphenate-character: x }</style></head><body><p class="a">${TEXT}</p><p class="b">${TEXT}</p><p class="c">${TEXT}</p><p class="d">${TEXT}</p></body></html>`,
      { name: 't.html', loadFont },
    );
    const ls = linesOf(r.areaTree);
    const cut = ls.flatMap((l, k) => (l.startsWith('Typesetting') ? [k] : []));
    expect(cut.length).toBe(4);
    const [a, b, c, d] = cut.map((s, k) => ls.slice(s, cut[k + 1]));
    expect(a.some((l) => /[=-]$/.test(l))).toBe(false);
    expect(hyphenated(b, '=').length).toBeGreaterThan(1);
    expect(hyphenated(c, '-').length).toBeGreaterThan(1);
    expect(d).toEqual(b);
  });

  it('ソフトハイフンで分けた行にも hyphenate-character の字が出る (hyphens: manual。§6.3.2 の注)', async () => {
    const r = await run('hyphens: manual; hyphenate-character: "\\2010"', 'inter&shy;national&shy;ization', '50pt');
    expect(r.lines[0]).toBe('inter\u2010');
  });

  it('hyphenate-limit-last の column・page・spread は、未対応の値として警告に出さない (段落の最後の 1 つ前の行は制限しない)', async () => {
    const rep = unsupportedCssReport(parseCss('p { hyphenate-limit-last: page } div { hyphenate-limit-last: column; hyphenate-limit-last: spread }'));
    expect(rep.unsupported).toEqual({});
    expect(rep.unknown).toEqual({});
    const page = await run('hyphenate-limit-last: page');
    expect(page.lines).toEqual((await run('')).lines);
    expect(page.warnings.join('\n')).not.toMatch(/hyphenate-limit-last/);
  });

  it('行末の字は、ほかの字と同じ字形の箱 (glyph) として Area Tree に入る (PDF と Canvas は同じ箱を描く)', async () => {
    const r = await run('hyphenate-character: "\\2010"');
    const glyphs: Array<{ text: string; width: number }> = [];
    walk(r.tree.sheets[0].page.regionBody as Area, (g) => {
      if (g.type === 'glyph') glyphs.push(g as unknown as { text: string; width: number });
    });
    const hy = glyphs.filter((g) => g.text === '\u2010');
    expect(hy.length).toBeGreaterThan(1);
    for (const g of hy) expect(g.width).toBeGreaterThan(0);
  });
});

describe('分綴の特性 (XSL-FO)', () => {
  const fo = (attrs: string, text = TEXT, width = '80pt') =>
    `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="400pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body" font-family="Arimo" font-size="10pt"><fo:block width="${width}" xml:lang="en" hyphenate="true" text-align="start" ${attrs}>${text}</fo:block></fo:flow></fo:page-sequence></fo:root>`;
  const run = async (attrs: string, text?: string, width?: string, compat?: 'spec' | 'antenna') => {
    const r = await typesetFo(fo(attrs, text, width), { name: 't.fo', loadFont, ...(compat ? { compat } : {}) });
    return { lines: linesOf(r.areaTree), warnings: r.warnings };
  };
  // 仕様モード (既定) の行末の字は U+2010 (hyphenation-character の初期値。§7.10.5)
  const HY = '\u2010';
  const hyphenated = (ls: string[], ch = HY) => ls.flatMap((l, k) => (l.endsWith(ch) ? [k] : []));

  it('行末に出す字: 仕様モードは U+2010 (§7.10.5 の初期値)、アンテナハウス互換は U+002D。hyphenation-character の指定が勝つ', async () => {
    const spec = (await run('')).lines;
    expect(hyphenated(spec).length).toBeGreaterThan(1);
    expect(spec.join('|')).not.toContain('-');
    expect((await run('', TEXT, '80pt', 'spec')).lines).toEqual(spec);
    const ah = (await run('', TEXT, '80pt', 'antenna')).lines;
    expect(hyphenated(ah, '-').length).toBeGreaterThan(1);
    expect(ah.join('|')).not.toContain(HY);
    // 明示した値: どちらの流儀でも、その字
    for (const compat of ['spec', 'antenna'] as const) {
      const eq = (await run('hyphenation-character="="', TEXT, '80pt', compat)).lines;
      expect(hyphenated(eq, '=').length).toBeGreaterThan(1);
      expect(eq.join('|')).not.toMatch(/[-\u2010]/);
      expect(hyphenated((await run('hyphenation-character="-"', TEXT, '80pt', compat)).lines, '-').length).toBeGreaterThan(1);
      expect(hyphenated((await run('hyphenation-character="&#x2010;"', TEXT, '80pt', compat)).lines, HY).length).toBeGreaterThan(1);
    }
    // ほかの分綴の特性だけを指定しても、行末の字は初期値のまま
    const ladder = (await run('hyphenation-ladder-count="1"')).lines;
    expect(hyphenated(ladder).length).toBeGreaterThan(0);
    expect(ladder.join('|')).not.toContain('-');
    // ソフトハイフン (U+00AD) で分けた行も同じ字 (hyphenate="false" でも)
    const soft = await typesetFo(fo('', 'inter&#xAD;national&#xAD;ization', '50pt').replace('hyphenate="true"', 'hyphenate="false"'), { name: 't.fo', loadFont });
    expect(linesOf(soft.areaTree)[0]).toBe('inter' + HY);
    // 行末の字の幅も、その字で測る: 行の字の箱は、行の幅 (80pt) を越えない。総称の書体 (和欧の混植の組) で確かめる
    const r = await typesetFo(fo('font-family="serif"'), { name: 't.fo', loadFont });
    let seen = 0;
    walk(r.areaTree.sheets[0].page.regionBody as Area, (a) => {
      if (a.type !== 'line') return;
      let end = 0;
      let text = '';
      const fams: string[] = [];
      let hyWidth = 0;
      walk(a, (g) => {
        if (g.type !== 'glyph') return;
        const gl = g as unknown as { text: string; fontFamily: string };
        text += gl.text;
        fams.push(gl.fontFamily);
        hyWidth = g.width;
        end = Math.max(end, g.x + g.width);
      });
      if (!text.endsWith(HY)) return;
      seen++;
      // 字形は、語の字と同じ欧文の書体から取る (和文の書体の全角のハイフンにしない)
      expect(fams[fams.length - 1]).toBe(fams[fams.length - 2]);
      expect(hyWidth).toBeLessThan(5);
      expect(end - a.x).toBeLessThanOrEqual(80 + 0.01);
    });
    expect(seen).toBeGreaterThan(1);
  });

  it('指定が無いときと、初期値 (push・remain = 2、ladder = no-limit、keep = auto) を書いたときは、同じ行分け', async () => {
    const base = await run('');
    expect(hyphenated(base.lines).length).toBeGreaterThan(1);
    const init = await run('hyphenation-push-character-count="2" hyphenation-remain-character-count="2" hyphenation-ladder-count="no-limit" hyphenation-keep="auto"');
    expect(init.lines).toEqual(base.lines);
    expect(init.warnings.join('\n')).not.toMatch(/hyphenation/);
  });

  it('hyphenation-character (§7.10.5)・push/remain-character-count (§7.10.6・§7.10.7)・ladder-count (§7.16.2)', async () => {
    const base = await run('');
    const ch = (await run('hyphenation-character="="')).lines;
    expect(hyphenated(base.lines).length).toBeGreaterThan(1);
    expect(hyphenated(ch, '=').length).toBeGreaterThan(1);
    expect(hyphenated(ch)).toEqual([]);
    // remain = 切れ目の前 (行に残す側)、push = 切れ目の後 (次の行へ送る側)
    const remain = (await run('hyphenation-remain-character-count="4"')).lines;
    for (const l of remain.filter((x) => x.endsWith(HY))) expect(l.split(' ').pop()!.length - 1).toBeGreaterThanOrEqual(4);
    expect(remain.join('|')).not.toMatch(/\ben\u2010|\bbal\u2010/);
    const push = (await run('hyphenation-push-character-count="9"')).lines;
    expect(push.join('|')).not.toMatch(/justifica\u2010|international\u2010/);
    const one = hyphenated((await run('hyphenation-ladder-count="1"')).lines);
    expect(one.length).toBeGreaterThan(0);
    for (let k = 1; k < one.length; k++) expect(one[k] - one[k - 1]).toBeGreaterThan(1);
    // 1 より小さい数・整数でない数は、1 以上の整数に丸める (§7.16.2)
    expect((await run('hyphenation-ladder-count="0.2"')).lines).toEqual((await run('hyphenation-ladder-count="1"')).lines);
  });

  it('継承される。子の fo:block で no-limit に戻せる', async () => {
    const r = await typesetFo(
      `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="300pt" page-height="400pt" margin="20pt"><fo:region-body/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body" font-family="Arimo" font-size="10pt" xml:lang="en" hyphenate="true" hyphenation-ladder-count="1" hyphenation-character="="><fo:block width="80pt" text-align="start">${TEXT}</fo:block><fo:block width="80pt" text-align="start" hyphenation-ladder-count="no-limit">${TEXT}</fo:block></fo:flow></fo:page-sequence></fo:root>`,
      { name: 't.fo', loadFont },
    );
    const ls = linesOf(r.areaTree);
    const at = ls.map((l) => l.startsWith('Typesetting')).lastIndexOf(true);
    expect(at).toBeGreaterThan(0);
    const a = hyphenated(ls.slice(0, at), '=');
    for (let k = 1; k < a.length; k++) expect(a[k] - a[k - 1]).toBeGreaterThan(1);
    // 上限を外した段落には、続けて分綴する行がある
    const b = hyphenated(ls.slice(at), '=');
    expect(b.some((x, k) => k > 0 && x - b[k - 1] === 1)).toBe(true);
  });

  it('hyphenation-keep の値の誤りだけを警告に出す', async () => {
    expect((await run('hyphenation-keep="page"')).warnings.join('\n')).not.toMatch(/hyphenation-keep/);
    expect((await run('hyphenation-keep="x"')).warnings.join('\n')).toMatch(/hyphenation-keep:x/);
  });

  it('country (§7.10.1): language と組で規則を選ぶ (language="en" country="GB" は英国式)', async () => {
    // 米国式と英国式で分かれ方の違う語
    const word = ['organization', 'characterization', 'philosophy', 'democracy', 'analysis', 'photography'].find((w) => JSON.stringify(hyphenPositions(w, 'en')) !== JSON.stringify(hyphenPositions(w, 'en-GB')))!;
    expect(word).toBeDefined();
    const text = Array(6).fill(word).join(' ');
    const lang = (attrs: string) => typesetFo(fo(attrs, text, '70pt').replace('xml:lang="en" ', ''), { name: 't.fo', loadFont }).then((r) => linesOf(r.areaTree));
    const us = await lang('language="en"');
    const gb = await lang('xml:lang="en-GB"');
    expect(await lang('language="en" country="GB"')).toEqual(gb);
    expect(await lang('language="en" country="US"')).toEqual(us);
    expect(await lang('language="en" country="none"')).toEqual(us);
    // ISO 3166 の 3 字・3 桁の数字の符号も、2 字の地域として読む (3 字のまま足すと、言語のタグの拡張の言語と読まれ、地域が外れた)
    expect(await lang('language="en" country="GBR"')).toEqual(gb);
    expect(await lang('language="en" country="gbr"')).toEqual(gb);
    expect(await lang('language="en" country="826"')).toEqual(gb);
    expect(await lang('language="eng" country="GBR"')).toEqual(gb);
    expect(await lang('language="en" country="USA"')).toEqual(us);
    expect(gb).not.toEqual(us);
  });
});

describe('分綴した語を段・ページで分けない (XSL 1.1 §7.16.1 の hyphenation-keep・CSS Text 4 §6.3.5 の hyphenate-limit-last)', () => {
  const LONG = Array.from({ length: 6 }, () => TEXT).join(' ');
  /** ページごとの行 */
  const pagesOf = (tree: AreaTree) => tree.sheets.map((sh) => linesOf({ ...tree, sheets: [sh] }));
  const fo = (h: number, attrs: string, cols = '') =>
    `<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set><fo:simple-page-master master-name="p" page-width="${cols ? 300 : 140}pt" page-height="${h}pt" margin="20pt"><fo:region-body ${cols}/></fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body" font-family="Arimo" font-size="10pt"><fo:block xml:lang="en" hyphenate="true" text-align="start" widows="1" orphans="1" hyphenation-character="-" ${attrs}>${LONG}</fo:block></fo:flow></fo:page-sequence></fo:root>`;
  const runFo = async (h: number, attrs: string, cols = '') => pagesOf((await typesetFo(fo(h, attrs, cols), { name: 't.fo', loadFont })).areaTree);
  /** ページの最後の行が分綴した行になる、ページの高さ (既定の組み方で) */
  const hyphenAtPageEnd = async (cols = '') => {
    for (let h = 100; h < 300; h += 3) {
      const ps = await runFo(h, '', cols);
      if (ps.length > 1 && ps[0][ps[0].length - 1].endsWith('-')) return { h, ps };
    }
    throw new Error('ページの終わりで分綴する高さが見つからない');
  };

  it('hyphenation-keep="page": ページの最後の行を分綴した行にしない (その行を次のページへ送る)', async () => {
    const { h, ps } = await hyphenAtPageEnd();
    const kept = await runFo(h, 'hyphenation-keep="page"');
    for (const p of kept.slice(0, -1)) expect(p[p.length - 1].endsWith('-')).toBe(false);
    // 行は分け直さない: 全体の行は同じで、最初のページの行が 1 つ以上減る
    expect(kept.flat()).toEqual(ps.flat());
    expect(kept[0].length).toBeLessThan(ps[0].length);
  });

  it('hyphenation-keep="page" は段の区切りでは送らず、"column" は送る', async () => {
    const cols = 'column-count="2" column-gap="20pt"';
    /** 1 ページ目の最初の段の行 (段の箱の x で分ける) と、次の段があるか */
    const firstColumn = async (h: number, attrs: string) => {
      const tree = (await typesetFo(fo(h, attrs, cols), { name: 't.fo', loadFont })).areaTree;
      const xs: Array<{ x: number; s: string }> = [];
      const walkX = (a: Area, x0: number) => {
        const g = a as unknown as { type: string; x: number; children?: Area[] };
        const x = x0 + (g.x ?? 0);
        if (g.type === 'line') {
          let s = '';
          walk(a, (c) => {
            if (c.type === 'glyph') s += (c as unknown as { text: string }).text;
          });
          xs.push({ x, s });
          return;
        }
        for (const c of g.children ?? []) walkX(c, x);
      };
      walkX(tree.sheets[0].page.regionBody as Area, 0);
      return { col0: xs.filter((l) => l.x < 100).map((l) => l.s), more: xs.some((l) => l.x >= 100) };
    };
    let found: { h: number; col0: string[] } | undefined;
    for (let h = 100; h < 300 && !found; h += 3) {
      const { col0, more } = await firstColumn(h, '');
      if (col0.length && col0[col0.length - 1].endsWith('-') && more) found = { h, col0 };
    }
    expect(found).toBeDefined();
    expect((await firstColumn(found!.h, 'hyphenation-keep="page"')).col0).toEqual(found!.col0);
    const col = (await firstColumn(found!.h, 'hyphenation-keep="column"')).col0;
    expect(col).toEqual(found!.col0.slice(0, col.length));
    expect(col.length).toBeLessThan(found!.col0.length);
    expect(col[col.length - 1].endsWith('-')).toBe(false);
  });

  it('CSS の hyphenate-limit-last: page・always も、ページの最後の行を分綴した行にしない', async () => {
    const html = (h: number, style: string) =>
      `<!DOCTYPE html><html lang="en"><head><title>t</title><style>@page { size: 140pt ${h}pt; margin: 20pt } body { margin: 0; font: 10pt Arimo, sans-serif } p { margin: 0; hyphens: auto; widows: 1; orphans: 1; hyphenate-character: "-"; ${style} }</style></head><body><p>${LONG}</p></body></html>`;
    const runH = async (h: number, style: string) => pagesOf((await typesetHtml(html(h, style), { name: 't.html', loadFont })).areaTree);
    let h = 100;
    for (; h < 300; h += 3) {
      const ps = await runH(h, '');
      if (ps.length > 1 && ps[0][ps[0].length - 1].endsWith('-')) break;
    }
    expect(h).toBeLessThan(300);
    for (const v of ['page', 'always']) {
      const kept = await runH(h, `hyphenate-limit-last: ${v}`);
      for (const p of kept.slice(0, -1)) expect(p[p.length - 1].endsWith('-')).toBe(false);
    }
  });
});
