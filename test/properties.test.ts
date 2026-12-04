/**
 * 組版の性質の試験 (少しの文書。多くの文書は scripts/check-properties.mjs で、npm run ci:local の properties のジョブで確かめる)。
 * scripts/docgen.mjs の生成器で、種を決めた乱数の HTML と XSL-FO の文書を作り、答えを用意せずに、どんな入力でも守るべき性質を確かめる
 * (性質の中身は scripts/properties-lib.mjs):
 *  - text: 本文の字が、ページで分けても失われず、順も変わらない (PDF から pdftotext で取り出した字と比べる。Poppler が無ければ飛ばす)
 *  - boxes: エリアツリーの箱の幅・高さが負でない。flow の文書の字がページの外に出ない
 *  - bytes: 同じ入力を、並べて組んでも、続けて組んでも、同じバイト列の PDF になる (日付は固定する)
 *  - relayout: 差分の再組版 (createTypesetter の使い回し) と、初めからの組版が同じ
 *  - pdfua: PDF/UA-1 で組んだ PDF が、veraPDF の PDF/UA-1 の規則を落とさない (.cache/verapdf の veraPDF と Java が無ければ飛ばす)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTypesetter, DEFAULT_FONTS, serializeAreaTree, typeset, walkAreaTree, type TypesetOptions } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';
import { foDoc, hasRole, htmlDoc, seedOf, textOf, type GeneratedDoc } from '../scripts/docgen.mjs';
import { ALLOWED_UA_RULES, compareText, firstDifference, negativeBoxes, pdfText, pdfWordBoxes, wordsOutsidePage } from '../scripts/properties-lib.mjs';
import { checkRelayout, editSequence } from '../scripts/relayout-check-lib.mjs';
import { runVerapdf, verapdfReady } from '../scripts/verapdf-lib.mjs';

const root = path.resolve(import.meta.dirname, '..');
const hasPoppler = pdfText(os.devNull) !== undefined;
const verapdfDir = process.env.KUMIORI_VERAPDF_DIR ?? path.join(root, '.cache', 'verapdf');
const hasVerapdf = verapdfReady(verapdfDir);
const date = new Date('2026-01-01T00:00:00Z');
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kumiori-properties-'));

/**
 * 確かめる文書 (種は決めてある。check-properties.mjs の --seed 1001 --size 5 の初めの数個と同じ文書。落ちたら、
 * node scripts/check-properties.mjs --seed 1001 --size 5 --count 3 で、縮めた文書が .cache/properties に出る)
 */
const DOCS: Array<GeneratedDoc & { id: string }> = [];
for (const [kind, profile, n] of [
  ['html', 'flow', 3],
  ['fo', 'flow', 3],
  ['html', 'mixed', 2],
  ['fo', 'mixed', 2],
] as const)
  for (let i = 0; i < n; i++) {
    const seed = seedOf('properties', 1001, kind, profile, i);
    DOCS.push({ id: `${kind}/${profile}/${i}`, ...(kind === 'html' ? htmlDoc(seed, { profile, size: 5 }) : foDoc(seed, { profile, size: 5 })) });
  }
const optionsOf = (d: GeneratedDoc): TypesetOptions => ({ loadFont: loadCachedFont, kind: d.kind, files: d.files ?? [] });

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base, ...DEFAULT_FONTS.mono]);
  return () => fs.rmSync(outDir, { recursive: true, force: true });
}, 300_000);

/**
 * まだ直していない誤りで落ちる文書 (文書 → 理由)。it.fails にするので、直れば落ちて知らせる (そのときは、ここから消す)
 */
const KNOWN: Record<string, string> = {};

describe('組版の性質 (生成した文書)', () => {
  for (const d of DOCS)
    (KNOWN[d.id] ? it.fails : it)(`${d.id}: 字の保存と順・箱の大きさ (${d.features.slice(0, 6).join('・')}…)${KNOWN[d.id] ? ` [既知: ${KNOWN[d.id]}]` : ''}`, async () => {
      const r = await typeset(d.text, optionsOf(d));
      const file = path.join(outDir, `${d.id.replace(/\//g, '-')}.pdf`);
      fs.writeFileSync(file, await r.toPdf({ date }));
      const problems = negativeBoxes(serializeAreaTree(r.areaTree));
      if (hasPoppler) {
        const { all, flow } = textOf(d.tree);
        const got = pdfText(file)!;
        // 組版で失われた字 (エリアツリーにも無い字) と、PDF に無い字を分ける
        const glyphs: string[] = [];
        walkAreaTree(r.areaTree, (a) => {
          if (a.type === 'glyph') glyphs.push(a.text);
        });
        const inTree = compareText(all, glyphs.join(''), { order: false }).map((p) => `エリアツリーに無い字: ${p}`);
        const lost = inTree.length ? [] : compareText(all, got, { order: false });
        problems.push(...inTree, ...lost, ...(inTree.length || lost.length ? [] : compareText(flow, got, { order: true })));
        if (d.profile === 'flow' && !hasRole(d.tree, 'overflow')) problems.push(...wordsOutsidePage(pdfWordBoxes(file)!));
      }
      expect(problems).toEqual([]);
    });

  it('同じ入力を、並べて組んでも、続けて組んでも、同じバイト列の PDF になる', async () => {
    for (const d of [DOCS[0], DOCS[3], DOCS[6], DOCS[8]]) {
      const once = async () => (await typeset(d.text, optionsOf(d))).toPdf({ date });
      const [a, b] = await Promise.all([once(), once()]);
      const c = await once();
      expect(firstDifference(a, b) ?? firstDifference(a, c), d.id).toBeUndefined();
    }
  });

  it('差分の再組版と、初めからの組版が同じ (直しを 2 つ重ねる)', async () => {
    for (const d of [DOCS[1], DOCS[4], DOCS[7]]) {
      const versions = editSequence(d.text, { seed: 7, edits: 2, blockRate: 0.2, attrRate: 0.2, styleRate: d.kind === 'html' ? 0.3 : 0 });
      const r = await checkRelayout({ lib: { createTypesetter, serializeAreaTree } as never, setup: { loadFont: loadCachedFont }, options: { kind: d.kind, files: d.files ?? [] }, versions });
      expect(r.versions.flatMap((v) => v.subjects.filter((s) => s.diff).map((s) => `${d.id} ${v.label}: ${JSON.stringify(s.diff)}`))).toEqual([]);
    }
  });

  it.skipIf(!hasVerapdf)('PDF/UA-1 で組んだ PDF が、veraPDF の PDF/UA-1 の規則を落とさない', async () => {
    const files: string[] = [];
    for (const d of DOCS) {
      const r = await typeset(d.text, { ...optionsOf(d), pdfua: true });
      const file = path.join(outDir, `${d.id.replace(/\//g, '-')}.ua.pdf`);
      fs.writeFileSync(file, await r.toPdf({ date }));
      files.push(file);
    }
    const bad = runVerapdf(verapdfDir, 'ua1', files).flatMap((x) => (x.error ? [`${x.name}: ${x.error}`] : x.rules.filter((v) => !(`${v.clause}-${v.test}` in ALLOWED_UA_RULES)).map((v) => `${path.basename(x.name)}: ${v.clause}-${v.test} ${v.description}`)));
    expect(bad).toEqual([]);
  }, 300_000);
});
