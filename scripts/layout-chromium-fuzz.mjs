#!/usr/bin/env node
/**
 * layout-chromium-fuzz — Chromium との箱の位置の組み比べを、文法から作った文書に広げる (scripts/layout-chromium.mjs の手で作った見本の外)。
 * scripts/docgen.mjs の layoutCase で、flex・grid・float・段組・表・絶対配置・inline-block を入れ子にし、書字方向 (縦書き)・方向 (rtl) を混ぜた
 * 箱の木を作り、Chromium (KUMIORI_CHROMIUM。scripts/chromium.mjs) と Kumiori で組んで、背景の色ごとの箱 (位置と大きさ) を比べる
 * (比べ方は scripts/chromium-boxes.mjs。字は Arimo の x の並びで、Chromium にも同じ書体を渡す。Kumiori は、ブラウザの既定のスタイル (style: 'browser') で組む)。
 *
 * 違った文書は、違う限り要素・スタイルを消して縮め (docgen の reduceTree)、縮めた木の組み方の名前 (features) で分ける。
 * 許す一覧 (test/layout-chromium-fuzz-allow.json) の項 ({ match: [組み方の名前…], pattern?, reason, spec }) の名前をすべて含み、
 * pattern (正規表現) があれば縮めた文書の本文がそれに当たる違いは、
 * 仕様どおりで Chromium が違う (か、印刷に関わらない) ものとして数えるだけにし、それ以外の新しい違いがあれば、終わりの状態を 1 にする。
 * 新しい違いは、人が見て、仕様どおりか (許す一覧に理由と足す) か、Kumiori の誤りか (直す) を決める。
 * 既知の違い (test/layout-chromium-fuzz-known.json。まだ直していない Kumiori の違いのある文書の番号) は、縮めずに数えるだけにする
 * (出来た PDF の検査の基準 test/pdf-checks.json と同じ形: 基準に無い文書が違ったら落ち、基準の文書が合うようになったら知らせる。
 * 直したら --update で基準を書き直す。基準は、種・数・深さ・許す差が同じときだけ使う。許す一覧の違いのある文書も、基準に入る)。
 *
 * 使い方:
 *   node scripts/layout-chromium-fuzz.mjs [--seed N] [--count N] [--depth N] [--tol <pt>] [--out <dir>] [--no-minimize] [--no-build] [--case <番号>] [--update [--classify]] [--no-known]
 *   --count: 文書の数 (既定 300)。--depth: 入れ子の深さ (既定 2)。--tol: 許す差 (既定 1pt)
 *   --case: 1 つの文書だけを組み、両方の箱を出す (違いを見るとき)
 *   --update: 違った文書を、縮めずに、既知の違いの基準に書き直す。--no-known: 基準を使わない (どの違いも新しい違いとして縮める)
 *   --classify (--update と一緒に): 違った文書をそれぞれ縮め、当たる許す一覧の項 (仕様の節) を、基準の reasons に文書ごとに書く。
 *     許す一覧に当たらない文書は reasons に書かず、名前を出して、終わりの状態を 1 にする (残してよいのは、根拠つきの許す一覧に当たる違いだけ)。
 *     --classify の無い --update は、まだ違う文書の reasons を残す
 * 結果は --out (既定 .cache/layout-chromium-fuzz) に、違いごとの縮めた文書 (.html) と report.json を置く。
 * 字の書体 .cache/fonts/Arimo-Regular.ttf が要る (無ければ npm test を 1 度走らせると取る)
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { chromiumLaunchOptions } from './chromium.mjs';
import { caseFeatures, layoutCase, reduceTree, seedOf, serialize, treeSize } from './docgen.mjs';
import { buildLib, root } from './fuzz-lib.mjs';
import { boxDiffs, kumioriBoxesOf, measureInChromium } from './chromium-boxes.mjs';
import { sampleHtml, W } from './layout-chromium-samples.mjs';

const args = { seed: 1, count: 300, depth: 2, tol: 1, out: path.join(root, '.cache', 'layout-chromium-fuzz'), minimize: true, build: true, case: undefined, allow: path.join(root, 'test', 'layout-chromium-fuzz-allow.json'), known: path.join(root, 'test', 'layout-chromium-fuzz-known.json'), useKnown: true, update: false };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const v = () => {
    const x = process.argv[++i];
    if (x === undefined) throw new Error(`${a} の値がありません`);
    return x;
  };
  if (a === '--seed') args.seed = Number(v());
  else if (a === '--count') args.count = Number(v());
  else if (a === '--depth') args.depth = Number(v());
  else if (a === '--tol') args.tol = Number(v());
  else if (a === '--out') args.out = path.resolve(v());
  else if (a === '--no-minimize') args.minimize = false;
  else if (a === '--no-build') args.build = false;
  else if (a === '--case') args.case = Number(v());
  else if (a === '--allow') args.allow = path.resolve(v());
  else if (a === '--known') args.known = path.resolve(v());
  else if (a === '--no-known') args.useKnown = false;
  else if (a === '--update') args.update = true;
  else if (a === '--classify') args.classify = true;
  else throw new Error(`知らない引数: ${a}`);
}

const allow = JSON.parse(fs.readFileSync(args.allow, 'utf8')).allow;
/** 既知の違いの基準 ({ seed, count, depth, tol, cases: { 文書の番号: 最初の違い } })。種・数・深さ・許す差が同じときだけ使う */
const knownFile = args.useKnown && fs.existsSync(args.known) ? JSON.parse(fs.readFileSync(args.known, 'utf8')) : undefined;
const knownUsable = knownFile && knownFile.seed === args.seed && knownFile.count === args.count && knownFile.depth === args.depth && knownFile.tol === args.tol;
if (knownFile && !knownUsable && !args.update) console.log(`既知の違いの基準 (${path.relative(root, args.known)}) は、種・数・深さ・許す差が違うので使わない`);
const known = new Set(knownUsable && !args.update ? Object.keys(knownFile.cases).map(Number) : []);
const libDir = await buildLib({ outDir: path.join(root, '.cache', 'fuzz-build'), rebuild: args.build });
const lib = await import(pathToFileURL(path.join(libDir, 'index.js')).href);
const fontDir = process.env.KUMIORI_FONT_CACHE ? path.resolve(process.env.KUMIORI_FONT_CACHE) : path.join(root, '.cache', 'fonts');
const arimo = path.join(fontDir, 'Arimo-Regular.ttf');
if (!fs.existsSync(arimo)) throw new Error(`${arimo} が無い (npm test を 1 度走らせると取る)`);
const fontData = fs.readFileSync(arimo).toString('base64');
const loadFont = async (spec) => {
  const f = path.join(fontDir, path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
  if (!fs.existsSync(f)) return undefined;
  const b = fs.readFileSync(f);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};

const browser = await chromium.launch(chromiumLaunchOptions());
// 画面の高さは、Kumiori の見本のページの高さ (sampleHtml の @page の 2000pt = 2000 / 0.75 px) にそろえる (初期の包含ブロックの大きさ:
// bottom で置く絶対配置の箱・百分率の高さ。CSS 2.1 §10.1)
const page = await browser.newPage({ viewport: { width: W, height: Math.round(2000 / 0.75) } });

/** 木を両方で組み、違う箱を返す */
async function compare(tree) {
  const html = sampleHtml({ body: serialize(tree) });
  // 字の書体は data: の URL で渡す (setContent の文書 (about:blank) からは file: の URL を読めない)
  await page.setContent(html.replace('<style>', `<style>@font-face { font-family: KArimo; src: url("data:font/ttf;base64,${fontData}") } body, body * { font-family: KArimo !important }`), { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const want = await page.evaluate(measureInChromium, true);
  let got;
  try {
    // 既定のスタイルは、ブラウザの既定 (style: 'browser')。Kumiori の既定 (本の組版向け。表の罫線を重ね、セルに罫線と余白を付ける) は、
    // Chromium の既定と違う (scripts/layout-chromium-samples.mjs の見本は、比べる性質を見本の CSS に書いてそろえる)
    const r = await lib.typesetHtml(html, { loadFont, style: 'browser' });
    got = kumioriBoxesOf(r.areaTree, lib.childrenOf);
  } catch (e) {
    return { html, want, got: {}, diffs: [`Kumiori で組めなかった: ${e?.message ?? e}`] };
  }
  return { html, want, got, diffs: boxDiffs(want, got, args.tol, false, false, true, true) };
}

/** 許す一覧の項 (縮めた木の組み方の名前が、項の match をすべて含むもの) */
const allowedBy = (features, html) => allow.find((a) => a.match.every((m) => features.includes(m)) && (!a.pattern || new RegExp(a.pattern).test(html)));

if (args.case !== undefined) {
  const { tree, features } = layoutCase(seedOf('layout', args.seed, args.case), { depth: args.depth });
  const r = await compare(tree);
  console.log(`${features.join('・')}\n${r.html}\nChromium ${JSON.stringify(r.want)}\nKumiori  ${JSON.stringify(r.got)}\n違い:\n  ${r.diffs.join('\n  ') || 'なし'}`);
  await browser.close();
  process.exit(0);
}

fs.rmSync(args.out, { recursive: true, force: true });
fs.mkdirSync(args.out, { recursive: true });
const t0 = Date.now();
/** 縮めた木の組み方の名前の並び → { features, cases, allowed, sample } */
const groups = new Map();
let differing = 0;
/** 既知の違いのまま違った文書・合うようになった文書・違った文書 (基準に書く。番号 → 最初の違い) */
let stillKnown = 0;
const fixed = [];
const seen = {};
/** --classify: 文書の番号 → 当たった許す一覧の項 (当たらなければ undefined) */
const docAllowed = {};
for (let i = 0; i < args.count; i++) {
  const { tree } = layoutCase(seedOf('layout', args.seed, i), { depth: args.depth });
  const r = await compare(tree);
  if (!r.diffs.length) {
    if (known.has(i)) fixed.push(i);
    continue;
  }
  differing++;
  seen[i] = r.diffs[0];
  // 基準を書き直すときは、縮めない (違った文書をすべて基準に書く)
  if (known.has(i) || (args.update && !args.classify)) {
    stillKnown++;
    continue;
  }
  if (args.update) stillKnown++;
  let small = tree;
  if (args.minimize) small = (await reduceTree(tree, async (t) => (await compare(t)).diffs.length > 0, { keep: (n) => n.feature === 'root', budget: 250 })).tree;
  const features = caseFeatures(small);
  const key = features.join(' ') || '(組み方の名前なし)';
  const g = groups.get(key);
  // 縮めた文書ごとに、許す一覧の項を当てる (同じ組み方の名前でも、pattern に当たるかは文書ごとに違う)
  if (args.classify) docAllowed[i] = allowedBy(features, serialize(small));
  if (g && args.classify && !docAllowed[i] !== !g.allowed) {
    console.log(`[${i}] ${docAllowed[i] ? '許す違い' : '新しい違い'} (組み方の名前は ${g.file} と同じ): ${key}\n    ${r.diffs[0] ?? ''}`);
    if (!docAllowed[i]) {
      g.unallowedCases = [...(g.unallowedCases ?? []), i];
      // 縮めた文書を残す (同じ組み方の名前の最初の文書とは違い、許す一覧に当たらない)
      fs.writeFileSync(path.join(args.out, `case-${i}.html`), (await compare(small)).html);
    }
  }
  if (g) {
    g.cases.push(i);
    continue;
  }
  const sr = await compare(small);
  const allowed = allowedBy(features, serialize(small));
  groups.set(key, { features, cases: [i], allowed: allowed?.reason, size: treeSize(small), diffs: sr.diffs.slice(0, 6), file: undefined });
  const file = path.join(args.out, `${String(groups.size).padStart(3, '0')}${allowed ? '-allowed' : ''}.html`);
  fs.writeFileSync(file, sr.html);
  groups.get(key).file = path.relative(root, file);
  console.log(`[${i}] ${allowed ? '許す違い' : '新しい違い'}: ${key}\n    ${sr.diffs[0] ?? ''}\n    ${path.relative(root, file)}`);
}
await browser.close();

const all = [...groups.values()];
const fresh = all.filter((g) => !g.allowed || g.unallowedCases?.length);
fs.writeFileSync(path.join(args.out, 'report.json'), JSON.stringify({ seed: args.seed, count: args.count, differing, known: stillKnown, fixed, groups: all }, null, 1));
console.log(
  `\n${args.count} 文書を比べた (${Math.round((Date.now() - t0) / 1000)} 秒。種 ${args.seed})。違った文書 ${differing} (既知の違い ${stillKnown})・` +
    `縮めた違いの種類 ${all.length} (許す一覧のもの ${all.length - fresh.length}・新しいもの ${fresh.length})`,
);
for (const g of fresh) console.log(`  新しい違い: ${g.features.join(' ')} (${g.cases.length} 文書。${g.file})\n    ${g.diffs[0]}`);
if (fixed.length) console.log(`既知の違いの文書 ${fixed.length} が Chromium と合うようになった (${fixed.join('・')})。--update で基準を書き直す`);
if (args.update) {
  const out = {
    description:
      'scripts/layout-chromium-fuzz.mjs の既知の違いの基準。Chromium と箱の位置が違う文書 (まだ直していない Kumiori の違いと、許す一覧の違いのあるもの) の番号と、その最初の違い。' +
      'この文書は縮めずに数えるだけにし、基準に無い文書が違ったら落とす。直したら --update で書き直す。' +
      'reasons は、文書ごとに当たる許す一覧の項 (仕様の節。--update --classify で書く)。残してよいのは、根拠つきの許す一覧に当たる違いだけ',
    seed: args.seed,
    count: args.count,
    depth: args.depth,
    tol: args.tol,
    cases: seen,
  };
  // 文書ごとの理由 (当たった許す一覧の項の仕様の節と理由の頭)。--classify の無い --update は、まだ違う文書の理由を残す
  const reasons = args.classify
    ? Object.fromEntries(Object.keys(seen).filter((i) => docAllowed[i]).map((i) => [i, `許す一覧: ${docAllowed[i].spec} (${docAllowed[i].reason.split(/[:：]/)[0]})`]))
    : Object.fromEntries(Object.entries(knownFile?.reasons ?? {}).filter(([i]) => i in seen));
  if (Object.keys(reasons).length) out.reasons = reasons;
  const missing = Object.keys(seen).filter((i) => !(i in reasons));
  if (missing.length) console.log(`理由 (reasons) の無い既知の違いの文書 ${missing.length}: ${missing.join('・')} (--update --classify で許す一覧の項を当てる。当たらなければ直すか、根拠つきで許す一覧に足す)`);
  fs.writeFileSync(args.known, `${JSON.stringify(out, null, 1)}\n`);
  console.log(`${path.relative(root, args.known)} に、既知の違い ${Object.keys(seen).length} 文書を書いた`);
}
process.exit(fresh.length ? 1 : 0);
