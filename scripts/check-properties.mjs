#!/usr/bin/env node
/**
 * check-properties — 組版の性質の試験 (多くの文書。npm run ci:local の properties のジョブ)。
 * scripts/docgen.mjs で、種を決めた乱数の HTML と XSL-FO の文書を作り (形は flow と mixed)、どんな入力でも守るべき性質を確かめる
 * (性質の中身は scripts/properties-lib.mjs。少しの文書での確かめは test/properties.test.ts で、npm test に入っている):
 *   text (字の保存と順)・bytes (並べても繰り返しても同じバイト列)・relayout (差分の再組版と初めからの組版が同じ)・
 *   pdfua (PDF/UA-1 の規則を veraPDF で)・boxes (箱の大きさが負でない・字がページの外に出ない)
 * 落ちた文書は、落ちる限り要素を消して縮め (docgen の reduceTree)、--out (既定 .cache/properties) に、縮めた文書と、問題の文を置く。
 * 落ちた文書があれば、終わりの状態を 1 にする。
 * 既知の失敗 (test/properties-known.json。まだ直していない Kumiori の誤りで落ちる、文書と問題の種類の組) は、縮めずに数えるだけにする
 * (出来た PDF の検査の基準 test/pdf-checks.json と同じ形: 基準に無い失敗で落ち、基準の失敗が出なくなったら知らせる。直したら --update で書き直す。
 * 基準は、種・数・量・入力の種類・形・性質が同じときだけ使う)。
 *
 * 使い方:
 *   node scripts/check-properties.mjs [--seed N] [--count N] [--size N] [--only text,bytes,relayout,pdfua,boxes] [--kinds html,fo] [--profiles flow,mixed]
 *                                     [--jobs N] [--timeout <ミリ秒>] [--out <dir>] [--no-minimize] [--no-build] [--update] [--no-known] [--ids <名前,…>] [--budget N]
 *   --count: 入力の種類と形の組ごとの文書の数 (既定 40。組は html・fo × flow・mixed の 4 つなので、既定で 160 文書)。--size: 文書の量の目安 (既定 8)
 *   --budget: 縮めるときに試す回数 (既定 300。字の縮めはその半分)
 *   --ids: 確かめる文書の名前 (html/flow/6 など。コンマで区切る。既知の失敗を縮めて見るときに --no-known と使う)
 *   --update: 落ちたもの (文書と問題の種類の組) を、縮めずに、既知の失敗の基準に書き直す。--no-known: 基準を使わない
 *   test/properties.test.ts の文書は、--seed 1001 --size 5 の初めの数個 (落ちたら、同じ引数で走らせると、縮めた文書が出る)
 *   pdftotext (Poppler) が要る (text・boxes)。pdfua は、.cache/verapdf (KUMIORI_VERAPDF_DIR) の veraPDF と Java が要る (無ければ飛ばす)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { foDoc, foSkeleton, foText, hasRole, htmlDoc, htmlText, reduceTree, seedOf, textOf } from './docgen.mjs';
import { buildLib, root, WorkerPool } from './fuzz-lib.mjs';
import { ALLOWED_UA_RULES, compareText, firstDifference, negativeBoxes, pdfText, pdfWordBoxes, wordsOutsidePage } from './properties-lib.mjs';
import { runVerapdf, verapdfReady } from './verapdf-lib.mjs';
import { memoryLimitBytes } from './doc-sources.mjs';

const PROPS = ['text', 'bytes', 'relayout', 'pdfua', 'boxes'];
const args = { seed: 1, size: 8, count: 40, only: PROPS, kinds: ['html', 'fo'], profiles: ['flow', 'mixed'], jobs: undefined, timeout: 60000, out: path.join(root, '.cache', 'properties'), minimize: true, build: true, known: path.join(root, 'test', 'properties-known.json'), useKnown: true, update: false };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const v = () => {
    const x = process.argv[++i];
    if (x === undefined) throw new Error(`${a} の値がありません`);
    return x;
  };
  if (a === '--seed') args.seed = Number(v());
  else if (a === '--count') args.count = Number(v());
  else if (a === '--size') args.size = Number(v());
  else if (a === '--only') args.only = v().split(',');
  else if (a === '--kinds') args.kinds = v().split(',');
  else if (a === '--profiles') args.profiles = v().split(',');
  else if (a === '--jobs') args.jobs = Math.max(1, Number(v()));
  else if (a === '--timeout') args.timeout = Number(v());
  else if (a === '--out') args.out = path.resolve(v());
  else if (a === '--no-minimize') args.minimize = false;
  else if (a === '--no-build') args.build = false;
  else if (a === '--known') args.known = path.resolve(v());
  else if (a === '--no-known') args.useKnown = false;
  else if (a === '--update') args.update = true;
  else if (a === '--ids') args.ids = v().split(',');
  else if (a === '--budget') args.budget = Number(v());
  else throw new Error(`知らない引数: ${a}`);
}
for (const p of args.only) if (!PROPS.includes(p)) throw new Error(`知らない性質: ${p} (${PROPS.join('・')})`);
if (args.update && args.ids) throw new Error('--update は --ids と使えない (基準は、すべての文書で書き直す)');
if (args.ids) args.useKnown = false;
if (args.update) args.minimize = false;
/** 既知の失敗の基準の、走らせ方 (同じときだけ基準を使う) */
const runKey = { seed: args.seed, count: args.count, size: args.size, kinds: args.kinds, profiles: args.profiles, only: args.only };
const knownFile = args.useKnown && fs.existsSync(args.known) ? JSON.parse(fs.readFileSync(args.known, 'utf8')) : undefined;
const knownUsable = knownFile && JSON.stringify(knownFile.run) === JSON.stringify(runKey);
if (knownFile && !knownUsable && !args.update) console.log(`既知の失敗の基準 (${path.relative(root, args.known)}) は、走らせ方が違うので使わない`);
/** 既知の失敗 (「文書の名前 問題の種類」→ 最初の問題の文)・出た既知の失敗・落ちたものすべて (基準に書く) */
const known = new Map(knownUsable && !args.update ? Object.entries(knownFile.failures) : []);
const knownHit = new Set();
const seenFailures = {};
args.jobs ??= Math.max(1, Math.min(os.availableParallelism?.() ?? os.cpus().length, Math.floor(memoryLimitBytes() / (3 * 2 ** 30))));

const libDir = await buildLib({ outDir: path.join(root, '.cache', 'fuzz-build'), rebuild: args.build });
const fontDir = process.env.KUMIORI_FONT_CACHE ? path.resolve(process.env.KUMIORI_FONT_CACHE) : path.join(root, '.cache', 'fonts');
const verapdfDir = process.env.KUMIORI_VERAPDF_DIR ?? path.join(root, '.cache', 'verapdf');
const hasPoppler = pdfText(os.devNull) !== undefined;
const hasVerapdf = verapdfReady(verapdfDir);
const pool = new WorkerPool({ libDir, size: args.jobs, heapMB: 2048, timeoutMs: args.timeout, fontDir });
fs.rmSync(args.out, { recursive: true, force: true });
const tmp = path.join(args.out, 'pdf');
fs.mkdirSync(tmp, { recursive: true });
const want = (p) => args.only.includes(p);
const skipped = [];
if (!hasPoppler && (want('text') || want('boxes'))) skipped.push('text・boxes の字の確かめ (pdftotext が無い)');
if (!hasVerapdf && want('pdfua')) skipped.push('pdfua (veraPDF が無い。NODE_USE_ENV_PROXY=1 node scripts/verapdf.mjs --fetch-only で取る)');

/** 文書を作る */
function makeDoc(kind, profile, i) {
  const seed = seedOf('properties', args.seed, kind, profile, i);
  const d = kind === 'html' ? htmlDoc(seed, { profile, size: args.size }) : foDoc(seed, { profile, size: args.size });
  return { id: `${kind}/${profile}/${i}`, seed, kind, profile, ...d };
}
/** 木から文書の字を作り直す (縮めるとき) */
const docOf = (d, tree) => ({ ...d, tree, text: d.kind === 'html' ? htmlText(tree, d.css) : foText(tree) });
const jobOf = (d, extra = {}) => ({ target: d.kind, data: d.text, files: (d.files ?? []).map((f) => ({ name: f.name, data: typeof f.data === 'string' ? f.data : { b64: Buffer.from(f.data).toString('base64') } })), ...extra });
let fileSeq = 0;
const writePdf = (b64) => {
  const f = path.join(tmp, `${++fileSeq}.pdf`);
  fs.writeFileSync(f, Buffer.from(b64, 'base64'));
  return f;
};

/** 1 つの文書の、PDF から確かめる性質 (text・boxes)。問題の文の並び */
async function checkOne(d) {
  const res = await pool.run(jobOf(d, { want: ['pdf', 'tree', 'glyphs'] }));
  if (res.status !== 'ok') return { problems: [`組めなかった (${res.status}: ${res.error?.name}: ${res.error?.message?.split('\n')[0]})`], res };
  const problems = [];
  const file = writePdf(res.pdf);
  if (want('text') && hasPoppler) {
    // すべての字の数と、並べ替えうる要素 (role 'aside') の外の字の順
    const { all, flow } = textOf(d.tree);
    const got = pdfText(file);
    // 組版で失われた字 (エリアツリーにも無い字) と、エリアツリーにはあるが PDF に無い字 (ページの外へ溢れた字か、PDF に書かなかった字) を分ける
    const inTree = compareText(all, res.glyphs ?? '', { order: false });
    problems.push(...inTree.map((p) => `text: エリアツリーに無い字: ${p}`));
    const lost = inTree.length ? [] : compareText(all, got, { order: false });
    problems.push(...lost.map((p) => `text: ${p}`));
    if (!inTree.length && !lost.length) problems.push(...compareText(flow, got, { order: true }).map((p) => `text: ${p}`));
  }
  if (want('boxes')) {
    problems.push(...negativeBoxes(res.tree).map((p) => `boxes: ${p}`));
    // 字がページの外に出ないことは、溢れうる要素 (role 'overflow') の無い flow の文書だけで確かめる
    if (hasPoppler && d.profile === 'flow' && !hasRole(d.tree, 'overflow')) problems.push(...wordsOutsidePage(pdfWordBoxes(file)).slice(0, 5).map((p) => `boxes: ${p}`));
  }
  fs.rmSync(file, { force: true });
  return { problems, res };
}

/** 問題の種類 (性質と、問題の文の初めの句。数は N にする。例: 「text: PDF に無い字 N 字」「boxes: N ページ目の語「…」がページの外」は性質と句) */
const kindOf = (p) => {
  const [prop, rest = ''] = p.split(/:\s*(.*)/s);
  // PDF/UA の規則は、規則ごとに分ける (規則の番号は残す)
  if (prop === 'pdfua') return `${prop}: ${rest.split(' ')[0]}`;
  return `${prop}: ${rest.split(/[:「(]/)[0].replace(/\d+/g, 'N').trim()}`;
};

/** 文書を縮める (同じ種類の問題が出る限り)。check は文書から問題の文の並びを返す */
async function shrink(d, check, kind) {
  if (!args.minimize) return d;
  const keep = (n) => n.tag === 'body' || foSkeleton(n);
  const fails = async (t) => (await check(docOf(d, t))).some((p) => kindOf(p) === kind);
  const { tree } = await reduceTree(d.tree, fails, { keep, budget: args.budget ?? 300 });
  return docOf(d, await shrinkTexts(tree, fails, Math.round((args.budget ?? 300) / 2)));
}

/** 木の字の節を、落ちる限り短くする (後ろの半分・前の半分を除く。budget は試す回数) */
async function shrinkTexts(tree, fails, budget) {
  let cur = tree;
  let tries = 0;
  const texts = (n, p = [], out = []) => {
    if (typeof n?.text === 'string' && n.text.length > 1) out.push(p);
    (n?.children ?? []).forEach((c, i) => texts(c, [...p, i], out));
    return out;
  };
  const withText = (t, p, s) => {
    const copy = structuredClone(t);
    let n = copy;
    for (const i of p) n = n.children[i];
    n.text = s;
    return copy;
  };
  for (const p of texts(cur)) {
    for (;;) {
      let n = cur;
      for (const i of p) n = n.children[i];
      const s = n.text;
      if (s.length <= 1 || tries >= budget) break;
      const half = Math.ceil(s.length / 2);
      let ok = false;
      for (const cand of [s.slice(0, half), s.slice(half)]) {
        tries++;
        const t = withText(cur, p, cand);
        if (await fails(t)) {
          cur = t;
          ok = true;
          break;
        }
      }
      if (!ok) break;
    }
  }
  return cur;
}

const failures = [];
const record = async (d, problems, check) => {
  // 問題の種類 (性質と、問題の文の初めの句。数は除く) ごとに縮める
  const byProp = new Map();
  for (const p of problems) {
    const prop = kindOf(p);
    if (!byProp.has(prop)) byProp.set(prop, []);
    byProp.get(prop).push(p);
  }
  for (const [prop, ps] of byProp) {
    const key = `${d.id} ${prop}`;
    seenFailures[key] = ps[0].slice(0, 200);
    if (known.has(key) || args.update) {
      knownHit.add(key);
      continue;
    }
    const small = check ? await shrink(d, check, prop) : d;
    // 縮めた文書の問題 (縮める前の問題とは、数や場所が違う)
    const smallProblems = check && small !== d ? (await check(small)).filter((p) => kindOf(p) === prop) : [];
    const base = path.join(args.out, `${d.id.replace(/\//g, '-')}-${prop.split(':')[0]}-${(fileSeq++).toString(36)}`);
    fs.writeFileSync(`${base}.${d.kind}`, small.text);
    fs.writeFileSync(`${base}.txt`, `${d.id} (種 ${d.seed}。組み方 ${d.features.join('・')})\n${ps.join('\n')}\n${smallProblems.length ? `\n縮めた文書:\n${smallProblems.join('\n')}\n` : ''}`);
    failures.push({ id: d.id, prop, problems: ps, file: `${base}.${d.kind}` });
    console.log(`× ${d.id} ${prop}: ${ps[0].slice(0, 300)}${ps.length > 1 ? ` (ほか ${ps.length - 1})` : ''}`);
  }
};

const docs = [];
for (const kind of args.kinds) for (const profile of args.profiles) for (let i = 0; i < args.count; i++) if (!args.ids || args.ids.includes(`${kind}/${profile}/${i}`)) docs.push(makeDoc(kind, profile, i));
console.log(`${docs.length} 文書 (種 ${args.seed}・子 ${args.jobs})。確かめる性質: ${args.only.join('・')}${skipped.length ? `\n飛ばすもの: ${skipped.join('・')}` : ''}`);
const t0 = Date.now();
const uaFiles = [];
let done = 0;

await Promise.all(
  Array.from({ length: args.jobs }, async (_, w) => {
    for (let k = w; k < docs.length; k += args.jobs) {
      const d = docs[k];
      // text・boxes
      if (want('text') || want('boxes')) {
        const { problems } = await checkOne(d);
        if (problems.length) await record(d, problems, async (x) => (await checkOne(x)).problems);
      }
      // bytes: 2 つの子で同時に組んだ PDF と、同じ子でもう 1 度組んだ PDF が同じか (2 文書に 1 つ)
      if (want('bytes') && k % 2 === 0) {
        const job = jobOf(d, { want: ['pdf'] });
        const [a, b] = await Promise.all([pool.run(job), pool.run(job)]);
        const c = await pool.run(job);
        if (a.status === 'ok' && b.status === 'ok' && c.status === 'ok') {
          const pa = Buffer.from(a.pdf, 'base64');
          const diff = firstDifference(pa, Buffer.from(b.pdf, 'base64')) ?? firstDifference(pa, Buffer.from(c.pdf, 'base64'));
          if (diff) await record(d, [`bytes: 同じ入力の PDF が違う: ${diff}`]);
        }
      }
      // relayout (4 文書に 1 つ。直しを 2 つ重ねる)
      if (want('relayout') && k % 4 === 1) {
        const r = await pool.run(jobOf(d, { relayout: { seed: d.seed, edits: 2 } }));
        if (r.status === 'ok' && r.diffs.length) await record(d, r.diffs.map((x) => `relayout: ${x.index} 番目の版 (${x.label}): ${JSON.stringify(x.diff)}`));
        else if (r.status !== 'ok' && r.status !== 'rejected') await record(d, [`relayout: 組めなかった (${r.status}: ${r.error?.message?.split('\n')[0]})`]);
      }
      // pdfua: PDF/UA-1 で組む (veraPDF は終わりにまとめて動かす)
      if (want('pdfua') && hasVerapdf) {
        const r = await pool.run(jobOf(d, { want: ['pdf'], options: { pdfua: true } }));
        if (r.status === 'ok') uaFiles.push({ d, file: writePdf(r.pdf) });
        else await record(d, [`pdfua: 組めなかった (${r.status}: ${r.error?.message?.split('\n')[0]})`]);
      }
      if (++done % 20 === 0) console.log(`… ${done}/${docs.length} 文書 (${Math.round((Date.now() - t0) / 1000)} 秒)`);
    }
  }),
);

if (uaFiles.length) {
  // veraPDF は 1 度に多くの PDF を検査する (Java を起こす回数を減らす)
  for (let i = 0; i < uaFiles.length; i += 40) {
    const part = uaFiles.slice(i, i + 40);
    const rep = runVerapdf(verapdfDir, 'ua1', part.map((x) => x.file));
    for (const { d, file } of part) {
      const r = rep.find((x) => x.name === file || path.basename(x.name) === path.basename(file));
      if (!r) continue;
      const bad = r.error ? [`検査できなかった: ${r.error}`] : r.rules.filter((x) => !ALLOWED_UA_RULES[`${x.clause}-${x.test}`]).map((x) => `${x.clause}-${x.test} (${x.failed} 件): ${x.description}`);
      if (bad.length) await record(d, bad.map((b) => `pdfua: ${b}`));
    }
  }
}
pool.close();
fs.rmSync(tmp, { recursive: true, force: true });
fs.writeFileSync(path.join(args.out, 'report.json'), JSON.stringify({ seed: args.seed, docs: docs.length, failures }, null, 1));
console.log(
  `\n${docs.length} 文書を確かめた (${Math.round((Date.now() - t0) / 1000)} 秒)。${failures.length ? `落ちたもの ${failures.length} (${args.out})` : '新しく落ちたものは無い'}` +
    (knownHit.size && !args.update ? `。既知の失敗 ${knownHit.size}` : ''),
);
for (const s of skipped) console.log(`飛ばした: ${s}`);
// 飛ばした性質 (Poppler・veraPDF が無い) の既知の失敗は、出なくても直ったとは言わない
const fixed = [...known.keys()].filter((k) => !knownHit.has(k) && !skipped.some((s) => s.split(' ')[0].split('・').includes(k.split(' ')[1].replace(':', ''))));
if (fixed.length) console.log(`既知の失敗 ${fixed.length} が出なくなった (${fixed.join('・')})。--update で基準を書き直す`);
if (args.update) {
  const out = {
    description:
      'scripts/check-properties.mjs の既知の失敗の基準。まだ直していない Kumiori の誤りで落ちる、文書と問題の種類の組と、その最初の問題の文。' +
      'この失敗は縮めずに数えるだけにし、基準に無い失敗で落とす。直したら --update で書き直す。' +
      'reasons は、直さずに残す失敗の理由 (生成器の誤検出: 仕様どおりのはみ出しで、Chromium でも字がページの外へ出るものなど)。手で書き、--update はまだ落ちる組の理由を残す',
    run: runKey,
    failures: Object.fromEntries(Object.entries(seenFailures).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))),
  };
  const reasons = Object.entries(knownFile?.reasons ?? {}).filter(([k]) => k in seenFailures);
  if (reasons.length) out.reasons = Object.fromEntries(reasons);
  fs.writeFileSync(args.known, `${JSON.stringify(out, null, 1)}\n`);
  console.log(`${path.relative(root, args.known)} に、既知の失敗 ${Object.keys(seenFailures).length} を書いた`);
}
process.exit(failures.length ? 1 : 0);
