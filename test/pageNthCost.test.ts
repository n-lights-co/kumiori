/**
 * @page :nth() (CSS GCPM 3 §3.1) の鍵の多い CSS の手間:
 *  - pageRuleResolver (鍵ごとのマスターで規則を重ねるもの) は、resolvePageRules と同じ結果 (宣言・余白の箱の値と、表の名前の順) を返す
 *    (詳細度と出現順の重なり。CSS Paged Media 3 §4.2。背景の一括指定は、前の個別の性質を消す)
 *  - 鍵の数 K と規則の数 R で、手間が K×R に伸びない (前は鍵ごとに規則の全部を調べ直し、@page :nth(i) {} を 4 万 (780KB) で 87 秒)
 *  - 鍵の数は 1,000 まで (@page の宣言が多ければ、鍵の数 × 宣言の数で、さらに少なく)。超えたら limit/page-nth の警告
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml } from '../src/index';
import { nthKey, pageRuleResolver, resolvePageRules, type PageRule, type PageSelect } from '../src/htmlPaged';
import { ensureFonts, loadCachedFont } from './helpers';
import { expectGrowth, expectWithin } from './timing';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

/** 再現できる乱数 (xorshift) */
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return (n: number) => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) % n;
  };
}

const KEYS = [nthKey(0, 1), nthKey(0, 2), nthKey(2, 1), nthKey(0, 3), nthKey(3, 0), nthKey(0, 1, 'ch'), nthKey(2, 0)];
const PROPS = ['margin', 'margin-top', 'margin-block', 'margin-inline-start', 'size', 'background', 'background-color', 'background-image', 'color', 'border', 'x-a', 'x-b'];
const VALUES = ['1in', '2cm 3cm', '0', '-1cm', 'red', 'url(a.png)', 'blue none', 'a4'];

function randomRules(rand: (n: number) => number, n: number): PageRule[] {
  const rules: PageRule[] = [];
  for (let i = 0; i < n; i++) {
    const pseudos: string[] = [];
    for (const p of ['first', 'left', 'right', 'blank']) if (rand(5) === 0) pseudos.push(p);
    for (let j = rand(3) === 0 ? 2 : rand(2); j > 0; j--) pseudos.push(KEYS[rand(KEYS.length)]);
    const decls: Record<string, string> = {};
    for (let j = rand(4); j > 0; j--) {
      const k = PROPS[rand(PROPS.length)];
      if (k === 'background') for (const n of Object.keys(decls)) if (/^background-/.test(n)) delete decls[n];
      decls[k] = VALUES[rand(VALUES.length)];
    }
    const boxes: Record<string, Record<string, string>> = Object.create(null);
    for (let j = rand(3); j > 0; j--) {
      const b = ['top-center', 'bottom-left', 'footnote'][rand(3)];
      const d: Record<string, string> = {};
      for (let m = rand(3); m > 0; m--) {
        const k = ['content', 'background', 'background-color', 'color'][rand(4)];
        if (k === 'background') for (const n of Object.keys(d)) if (/^background-/.test(n)) delete d[n];
        d[k] = VALUES[rand(VALUES.length)];
      }
      boxes[b] = d;
    }
    rules.push({ ...(rand(4) === 0 ? { name: rand(2) ? 'ch' : 'x' } : {}), pseudos, decls, boxes });
  }
  return rules;
}

/** 表の中身と名前の順 (余白の箱も) */
const shape = (r: { decls: Record<string, string>; boxes: Record<string, Record<string, string>> }) => ({
  decls: Object.entries(r.decls),
  boxes: Object.entries(r.boxes).map(([b, d]) => [b, Object.entries(d)]),
});

describe('pageRuleResolver', () => {
  it('resolvePageRules と同じ結果 (値と名前の順) を返す (乱数の規則と、名前・:first・左右・白・鍵の組)', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const rand = rng(seed);
      const rules = randomRules(rand, 4 + rand(40));
      const wm = rand(2) ? 'horizontal-tb' : 'vertical-rl';
      const resolve = pageRuleResolver(rules, wm, 'ltr');
      for (let q = 0; q < 40; q++) {
        const nth = KEYS.filter(() => rand(3) === 0);
        const sel: PageSelect = {
          ...(rand(3) ? { name: rand(2) ? 'ch' : 'x' } : {}),
          first: !!rand(2),
          ...(rand(3) ? { side: rand(2) ? 'left' : 'right' } : {}),
          blank: rand(3) === 0,
          firstSequence: !!rand(2),
          ...(nth.length || rand(2) ? { nth } : {}),
        };
        expect(shape(resolve(sel)), `seed ${seed}: ${JSON.stringify(sel)}`).toEqual(shape(resolvePageRules(rules, sel, wm, 'ltr')));
      }
    }
  });

  it('鍵の規則と同じ詳細度の :nth() の無い規則が前後にあるとき、出現順で重ねる', () => {
    const rule = (pseudos: string[], decls: Record<string, string>): PageRule => ({ pseudos, decls, boxes: Object.create(null) });
    const rules = [rule(['first'], { 'margin-top': '1cm' }), rule([nthKey(0, 1)], { 'margin-top': '2cm', color: 'red' }), rule(['first'], { color: 'blue' }), rule([], { 'margin-top': '9cm', color: 'green' })];
    const sel: PageSelect = { first: true, nth: [nthKey(0, 1)] };
    const r = pageRuleResolver(rules)(sel);
    expect(shape(r)).toEqual(shape(resolvePageRules(rules, sel)));
    expect({ ...r.decls }).toEqual({ 'margin-top': '2cm', color: 'blue' });
  });

  it('鍵ごとのページを引く手間が、鍵の数 × 規則の数に伸びない', async () => {
    const make = (n: number) => {
      const rules: PageRule[] = [];
      for (let i = 0; i < n; i++) {
        rules.push({ pseudos: [], decls: { [`x-${i}`]: '1' }, boxes: Object.create(null) });
        rules.push({ pseudos: ['first'], decls: { color: 'red' }, boxes: Object.create(null) });
        rules.push({ pseudos: [nthKey(0, i + 1)], decls: { 'margin-top': '1cm' }, boxes: Object.create(null) });
      }
      return rules;
    };
    // :nth() の無い規則の表の大きさは、結果にそのまま入るので、ここでは名前の少ない規則で測る
    await expectGrowth(
      8,
      (n) => {
        const rules = make(n).map((r) => (r.pseudos.length ? r : { ...r, decls: { 'margin-left': '1cm' } }));
        const resolve = pageRuleResolver(rules);
        for (let i = 0; i < n; i++) for (const first of [true, false]) resolve({ first, nth: [nthKey(0, i + 1)] });
      },
      1500,
      { label: '鍵 n 個・規則 3n 個' },
    );
  });
});

const page2 = (r: number, extra = '') => {
  let c = extra;
  for (let i = 0; i < r; i++) c += `@page :nth(${i + 1}){}\n`;
  return `<html><head><style>${c}</style></head><body><p>x</p></body></html>`;
};

describe('@page :nth() の鍵の多い文書', () => {
  it('@page :nth(i) {} を 4 万 (780KB) 並べても、数秒で組み、limit/page-nth を 1 件出す', async () => {
    const html = page2(40_000);
    const r = await expectWithin(20_000, () => typesetHtml(html, { loadFont: loadCachedFont }), { label: ':nth() 4 万' });
    const ds = r.diagnostics.filter((d) => d.code === 'limit/page-nth');
    expect(ds.length).toBe(1);
    expect(ds[0].args).toEqual({ limit: 1000 });
  }, 300_000);

  it('宣言の多い @page では、鍵の数を宣言の数に応じて減らす (鍵の数 × 宣言の数で手間が伸びない)', async () => {
    let extra = '';
    for (let i = 0; i < 5000; i++) extra += `@page { x-${i}: 1 }\n`;
    const html = page2(5000, extra);
    const r = await expectWithin(20_000, () => typesetHtml(html, { loadFont: loadCachedFont }), { label: '宣言 5,000・:nth() 5,000' });
    const ds = r.diagnostics.filter((d) => d.code === 'limit/page-nth');
    expect(ds.length).toBe(1);
    expect(Number(ds[0].args?.limit)).toBeLessThan(1000);
  }, 300_000);

  it('上限より少ない鍵は、全部の規則を当てる (警告を出さない)', async () => {
    const body = Array.from({ length: 8 }, (_, i) => `<p style="${i ? 'break-before: page' : ''}">${i + 1}</p>`).join('');
    const css = '@page { size: 200pt 200pt; margin: 20pt } ' + Array.from({ length: 8 }, (_, i) => `@page :nth(${i + 1}) { margin-left: ${30 + i}pt }`).join(' ');
    const r = await typesetHtml(`<html><head><style>${css}</style></head><body>${body}</body></html>`, { loadFont: loadCachedFont });
    expect(r.diagnostics.some((d) => d.code === 'limit/page-nth')).toBe(false);
    expect(r.areaTree.sheets.length).toBe(8);
  }, 60_000);
});
