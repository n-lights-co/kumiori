/**
 * 上限 (limits) に当たって、入力を切った・近似したことを、上限の名前ごとに 1 件の診断 limit/reached (警告) で知らせる。
 * 上限を下げた利用者が、何が切られたかを知れるように。既定の上限で、ふつうの文書には出ない
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_FONTS, serializeAreaTree, typesetHtml, typesetToPdf, type FontSpec, type TypesetResult } from '../src/index';
import { ensureFonts, fontDir } from './helpers';
import { expectWithin } from './timing';

const fileOf = (spec: FontSpec) => path.join(fontDir, path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
const loadFont = async (spec: FontSpec) => {
  const f = fileOf(spec);
  if (!fs.existsSync(f)) return undefined;
  const b = fs.readFileSync(f);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
beforeAll(async () => {
  await ensureFonts(DEFAULT_FONTS.base);
}, 300_000);

const page = (css: string, body: string) => `<!DOCTYPE html><html><head><title>t</title><style>${css}</style></head><body>${body}</body></html>`;
const reached = (r: { diagnostics: TypesetResult['diagnostics'] }) => r.diagnostics.filter((d) => d.code === 'limit/reached').map((d) => [d.severity, d.args, d.count ?? 1]);

describe('limit/reached', () => {
  // SVG-29: 画素で計算する filter の予算は、1 つの SVG ごと (svgFilterWork) のほかに、文書の全体 (svgFilterWorkTotal) でも縛る。
  // 使い切った後の SVG の filter は計算せず (1 つの SVG の予算が尽きたときと同じ)、文書の全体の上限に当たったことを知らせる
  it('SVG の filter の計算量の、文書の全体の上限 (svgFilterWorkTotal) に当たったら知らせる', async () => {
    const svg = (k: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><filter id="f${k}"><feTurbulence baseFrequency="0.0${k + 1}" numOctaves="2"/></filter><rect width="60" height="60" filter="url(#f${k})"/></svg>`;
    const html = page('', Array.from({ length: 6 }, (_, k) => svg(k)).join(''));
    const ok = await typesetToPdf(html, { loadFont });
    expect(reached(ok)).toEqual([]);
    // 1 つの SVG の予算はそのままで、全体の上限を小さくすると、後ろの SVG の filter を計算しない
    const r = await typesetToPdf(html, { loadFont, limits: { svgFilterWorkTotal: 500_000 } });
    expect(reached(r)).toEqual([['warning', { limit: 'svgFilterWorkTotal', value: 500_000 }, 1]]);
    expect(r.warnings.some((w) => /svgFilterWorkTotal/.test(w))).toBe(true);
  }, 120_000);

  const grid = page('.g { display: grid; grid-template-columns: repeat(20, 1fr) }', '<div class="g"><div>a</div><div>b</div></div><div class="g"><div>c</div></div>');
  it('grid の列の並びを上限で切ったら、名前ごとに 1 件', async () => {
    const r = await typesetHtml(grid, { loadFont, limits: { gridTracks: 5 } });
    expect(reached(r)).toEqual([['warning', { limit: 'gridTracks', value: 5 }, 1]]);
    expect(r.warnings.some((w) => /gridTracks \(5\)/.test(w))).toBe(true);
  });
  it('既定の上限では出ない', async () => {
    expect(reached(await typesetHtml(grid, { loadFont }))).toEqual([]);
  });
  it('PDF に書く道筋 (typesetToPdf) でも出し、ignore で出さない', async () => {
    expect(reached(await typesetToPdf(grid, { kind: 'html', loadFont, limits: { gridTracks: 5 } }))).toEqual([['warning', { limit: 'gridTracks', value: 5 }, 1]]);
    expect(reached(await typesetHtml(grid, { loadFont, limits: { gridTracks: 5 }, diagnostics: { ignore: ['limit/reached'] } }))).toEqual([]);
  });
  it('入れ子の規則の展開・表の colspan・リーダー', async () => {
    const html = page(
      '.a, .b, .c { & .x, & .y, & .z { color: red } } p.l::after { content: leader(dotted) }',
      '<table><tr><td colspan="8">a</td></tr><tr><td>b</td></tr></table><p class="l">x</p>',
    );
    const r = await typesetHtml(html, { loadFont, limits: { nestedSelectors: 4, tableColumns: 4, leaderRepeats: 2 } });
    expect(reached(r).map((x) => (x[1] as { limit: string }).limit)).toEqual(['leaderRepeats', 'nestedSelectors', 'tableColumns']);
  });
  // SEC-34: var() を 10 倍ずつ 5 段膨らませた calc() (10 万項・1.2MB) を、段落ごとに置き換え直して読む文書 (4KB)。1 つの var() の展開の長さの
  // 上限 (2M 字) には掛からないが、要素の数を掛けた手間に上限が無く、400 段落で 50 秒・1GB を使った。呼び出しの全体の置き換えの文字の合計
  // (varSubstitutionChars) で縛り、超えた後の宣言は計算値の時点で無効 (unset) にして、上限に当たったことを 1 度だけ知らせる
  const varCalc = (levels: number, paragraphs: number) => {
    let css = ':root { --a: 1px;';
    for (let i = 1; i <= levels; i++) css += ` --v${i}: ${Array(10).fill(`var(--${i === 1 ? 'a' : `v${i - 1}`})`).join(' + ')};`;
    css += ` } p { width: calc(var(--v${levels})) }`;
    // 段落ごとに style 属性を付ける: 当たる宣言が同じ兄弟は、前の兄弟の重ねた結果を使う (置き換え直さない) ので、上限に届かない。
    // style 属性の違う要素は、要素ごとに置き換え直すので、上限で止める
    return page(css, Array.from({ length: paragraphs }, (_, k) => `<p style="order: ${k}">a</p>`).join(''));
  };
  it('var() を何段も膨らませた calc() を、要素ごとに置き換え直す文書は、置き換えの文字の合計の上限 (varSubstitutionChars) で止める', async () => {
    const r = await expectWithin(5000, () => typesetHtml(varCalc(5, 400), { loadFont }), { label: 'var() の 5 段 × 400 段落' });
    expect(reached(r)).toEqual([['warning', { limit: 'varSubstitutionChars', value: 64 * 1024 * 1024 }, 1]]);
  }, 300_000);
  it('ふつうの var() は、既定の上限では出ない。上限を下げると、超えた後の var() を含む宣言を unset にする', async () => {
    const vars = page(':root { --w: 100px } p { width: var(--w) }', '<p>a</p><p>b</p><p>c</p>');
    expect(reached(await typesetHtml(vars, { loadFont }))).toEqual([]);
    // 上限 1 字: どの段落の置き換えも上限を超えるので、width は unset (幅の指定の無い段落と同じ)
    const low = await typesetHtml(vars, { loadFont, limits: { varSubstitutionChars: 1 } });
    expect(reached(low)).toEqual([['warning', { limit: 'varSubstitutionChars', value: 1 }, 1]]);
    const unset = await typesetHtml(page('p { width: unset }', '<p>a</p><p>b</p><p>c</p>'), { loadFont });
    const set = await typesetHtml(page('p { width: 100px }', '<p>a</p><p>b</p><p>c</p>'), { loadFont });
    expect(serializeAreaTree(low.areaTree)).toBe(serializeAreaTree(unset.areaTree));
    expect(serializeAreaTree(await typesetHtml(vars, { loadFont }).then((x) => x.areaTree))).toBe(serializeAreaTree(set.areaTree));
  });
});

