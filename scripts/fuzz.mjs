#!/usr/bin/env node
/**
 * fuzz — 入力を自動で大量に作って組み、時限・メモリの上限を超えるもの・例外になるもの・スタックが尽きるものを集める (npm run fuzz)。
 *
 * 入力の作り方 (どれも種を決めた乱数で、同じ --seed なら同じ入力になる):
 *  - gen: 文法から作る (scripts/docgen.mjs の HTML・XSL-FO・SVG・MathML・draw.io・CSS。極端な値を混ぜる fuzz の形)
 *  - mut-gen: 文法から作ったものを、字の壊し方 (塊を消す・繰り返す・語を入れる・数を境の数にする) で壊す
 *  - mut-seed: 手元の種 (リポジトリの画像・SVG・draw.io、置き場の書体、組んだ PDF、examples・samples の文書) を壊す
 *    (バイト列は、ビットを裏返す・境の数を書く・塊を消す・繰り返すなど。PNG は壊した後に塊の CRC を書き直したものも作る)
 *  - hostile: 悪い入力の形の種 (scripts/fuzz-seeds.mjs。test/hostileInputs.test.ts と同じ形) を壊す
 * 1 件ずつ子のプロセス (scripts/fuzz-worker.mjs) で組んで PDF にし (5 件に 1 件ほどは 1 ページ目を SVG・PNG にもする)、時限 (--timeout) と
 * ヒープの上限 (--heap) を超えたものも、見つけたものとする。
 *
 * 見つけたものは、同じ誤り (分け・入力の種類・誤りの名前と文・スタックの初めの src の場所) ごとに 1 つにまとめ、初めのものを縮める
 * (壊し方を減らし (ddmin)、字の入力は、さらに行・タグ・字を消す)。結果は --out (既定 .cache/fuzz) に置く:
 *   findings/<番号>-<分け>-<入力の種類>.json (作り方・縮めた入力・誤り) と、縮めた入力そのもの (.html・.fo・.css・.svg・.bin など)
 *   report.json (件数と、見つけたものの一覧)
 * 見つけたものがあれば、終わりの状態を 1 にする (ci:local の fuzz のジョブ)。
 *
 * 使い方:
 *   node scripts/fuzz.mjs [--seed N] [--time <秒> | --cases N] [--targets html,fo,...] [--jobs N] [--timeout <ミリ秒>] [--heap <MB>]
 *                         [--out <dir>] [--no-minimize] [--no-build] [--replay <findings の json>] [--quiet]
 *   --targets: html・fo・css・svg・mathml・drawio・image・font (既定はすべて)
 *   --time: 走らせる時間 (既定 600 秒)。--cases を渡せば、件数で止める (時間は見ない)
 *   --replay: 見つけたもの (findings/*.json) を組み直して、いまも同じ分けになるかを見る (直したかの確かめ)
 *   --shrink <入力のファイル> --target <入力の種類>: 手元の入力を、同じ分け (誤りの鍵) のまま縮め、<入力>.min に書く。時限を超える入力は、
 *     --timeout を短くして (例: 3000) 縮めると速い (字の入力だけ)
 * 縮めた入力を試験の種にするときは、test/fuzz-seeds.json に足す (書き方は docs/development.md の「ファジング」)。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cssSheet, drawioDoc, foDoc, htmlDoc, mathml, seedOf, seededRandom, svgDoc, tools } from './docgen.mjs';
import { reduceOps, reduceText } from './docgen.mjs';
import { applyByteOps, applyTextOps, buildLib, findingKey, isFinding, mutateBytes, mutateText, root, WorkerPool } from './fuzz-lib.mjs';
import { HOSTILE_SEEDS } from './fuzz-seeds.mjs';
import { memoryLimitBytes } from './doc-sources.mjs';

const TARGETS = ['html', 'fo', 'css', 'svg', 'mathml', 'drawio', 'image', 'font'];
const WEIGHTS = { html: 20, fo: 14, css: 10, svg: 10, mathml: 6, drawio: 6, image: 20, font: 10 };

// ── 引数
const args = { seed: 1, time: 600, cases: undefined, targets: TARGETS, jobs: undefined, timeout: 20000, heap: 1536, out: path.join(root, '.cache', 'fuzz'), minimize: true, build: true, replay: undefined, quiet: false };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const v = () => {
    const x = process.argv[++i];
    if (x === undefined) throw new Error(`${a} の値がありません`);
    return x;
  };
  if (a === '--seed') args.seed = Number(v());
  else if (a === '--time') args.time = Number(v());
  else if (a === '--cases') args.cases = Number(v());
  else if (a === '--targets') args.targets = v().split(',');
  else if (a === '--jobs') args.jobs = Math.max(1, Number(v()));
  else if (a === '--timeout') args.timeout = Number(v());
  else if (a === '--heap') args.heap = Number(v());
  else if (a === '--out') args.out = path.resolve(v());
  else if (a === '--no-minimize') args.minimize = false;
  else if (a === '--no-build') args.build = false;
  else if (a === '--replay') args.replay = path.resolve(v());
  else if (a === '--quiet') args.quiet = true;
  else if (a === '--shrink') args.shrink = path.resolve(v());
  else if (a === '--target') args.target = v();
  else throw new Error(`知らない引数: ${a}`);
}
for (const t of args.targets) if (!TARGETS.includes(t)) throw new Error(`知らない入力の種類: ${t} (${TARGETS.join('・')})`);
// 子の数: CPU の数より 1 少なく、ヒープの上限の 1.5 倍ずつのメモリに収まる数
args.jobs ??= Math.max(1, Math.min((os.availableParallelism?.() ?? os.cpus().length) - 1, Math.floor(memoryLimitBytes() / (args.heap * 1.5 * 2 ** 20))));

const libDir = await buildLib({ outDir: path.join(root, '.cache', 'fuzz-build'), rebuild: args.build });
const fontDir = process.env.KUMIORI_FONT_CACHE ? path.resolve(process.env.KUMIORI_FONT_CACHE) : path.join(root, '.cache', 'fonts');

// ── 種
/** 種の名前 → { target, ext?, data (string か Uint8Array) } */
const seeds = new Map();
const addFile = (name, file, target, ext) => {
  if (!fs.existsSync(file)) return;
  const buf = fs.readFileSync(file);
  if (buf.length > 2_000_000) return;
  seeds.set(name, { target, ext, data: target === 'image' || target === 'font' ? new Uint8Array(buf) : buf.toString('utf8') });
};
for (const dir of ['docs/conformance/html/images', 'docs/conformance/fo/images']) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) continue;
  for (const f of fs.readdirSync(abs).sort()) {
    const ext = path.extname(f).slice(1).toLowerCase();
    const name = `${dir}/${f}`;
    if (ext === 'svg') addFile(name, path.join(abs, f), 'svg');
    else if (ext === 'drawio') addFile(name, path.join(abs, f), 'drawio');
    else if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'tif', 'tiff', 'bmp', 'wmf', 'emf', 'cgm', 'eps'].includes(ext)) addFile(name, path.join(abs, f), 'image', ext);
  }
}
addFile('examples/drawio-pages/diagrams.drawio', path.join(root, 'examples/drawio-pages/diagrams.drawio'), 'drawio');
// 置き場の書体 (TrueType・CFF・COLR (v0・v1)・WOFF2・可変・数式の表のあるもの)。リポジトリには入れない (書体は置き場だけ)
for (const f of ['Arimo-Regular.ttf', 'SourceSans3-Regular-3.052R.otf', 'TwemojiMozilla-colr-0.7.0.ttf', 'Nabla-v17-latin.woff2', 'Anybody-v13-latin.woff2', 'STIXTwoMath-Regular.ttf', 'NotoColorEmoji-v50-2.woff2', 'NotoSansHebrew-Regular-v50.ttf'])
  addFile(`fonts/${f}`, path.join(fontDir, f), 'font', path.extname(f).slice(1));
// examples と samples の小さな文書
for (const dir of ['examples', 'samples']) {
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(html|fo)$/.test(e.name) && fs.statSync(p).size < 40_000) addFile(path.relative(root, p), p, e.name.endsWith('.fo') ? 'fo' : 'html');
    }
  };
  if (fs.existsSync(path.join(root, dir))) walk(path.join(root, dir));
}
// 組んだ PDF (画像として埋め込む PDF の種)。日時を決めて組むので、いつも同じバイト列
{
  const lib = await import(pathToFileURL(path.join(libDir, 'index.js')).href);
  const loadFont = async (spec) => {
    const f = path.join(fontDir, path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
    if (!fs.existsSync(f)) return undefined;
  const b = fs.readFileSync(f);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  };
  const r = await lib.typeset('<!doctype html><html lang="en"><body><h1>PDF</h1><p style="background:#cde">page <b>one</b></p><svg width="40" height="40"><circle cx="20" cy="20" r="15" fill="red"/></svg></body></html>', { loadFont });
  seeds.set('generated/page.pdf', { target: 'image', ext: 'pdf', data: await r.toPdf({ date: new Date('2026-01-01T00:00:00Z') }) });
}
const seedNames = [...seeds.keys()];

// ── 入力の作り方 (recipe) と、それから入力を作る (materialize)

const GEN = {
  html: (s) => htmlDoc(s, { profile: 'fuzz', size: 6 }).text,
  fo: (s) => foDoc(s, { profile: 'fuzz', size: 6 }).text,
  css: (s) => cssSheet(s),
  svg: (s) => svgDoc(s, { extreme: true }),
  mathml: (s) => mathml(s, { depth: 6 }),
  drawio: (s) => drawioDoc(s, { extreme: true }),
};

/** i 番目の入力の作り方 */
function recipeOf(seed, i) {
  const t = tools(seededRandom(seedOf('fuzz', seed, i)));
  const total = args.targets.reduce((s, k) => s + WEIGHTS[k], 0);
  let u = t.r() * total;
  const target = args.targets.find((k) => (u -= WEIGHTS[k]) < 0) ?? args.targets[0];
  const render = t.chance(0.2);
  const rng = seededRandom(seedOf('ops', seed, i));
  if (target === 'image' || target === 'font') {
    const names = seedNames.filter((n) => seeds.get(n).target === target);
    const base = t.pick(names);
    const ops = mutateBytes(rng, t.pick([1, 1, 2, 4, 8, 16]));
    return { target, ext: seeds.get(base).ext, source: 'mut-seed', base, ops, fixPng: seeds.get(base).ext === 'png' && t.chance(0.6), render };
  }
  const textSeeds = seedNames.filter((n) => seeds.get(n).target === target);
  const hostile = Object.keys(HOSTILE_SEEDS).filter((k) => HOSTILE_SEEDS[k](4).target === target);
  const u2 = t.r();
  const mut = (k) => mutateText(rng, k, target);
  if (target in GEN && u2 < 0.35) return { target, source: 'gen', genSeed: t.int(1, 2 ** 31), ops: [], render };
  if (target in GEN && u2 < 0.7) return { target, source: 'mut-gen', genSeed: t.int(1, 2 ** 31), ops: mut(t.int(1, 6)), render };
  if (hostile.length && u2 < 0.88) return { target, source: 'hostile', base: t.pick(hostile), n: t.pick([4, 16, 64]), ops: mut(t.int(0, 4)), render };
  if (textSeeds.length) return { target, source: 'mut-seed', base: t.pick(textSeeds), ops: mut(t.int(1, 8)), render };
  return { target, source: 'gen', genSeed: t.int(1, 2 ** 31), ops: mut(t.int(0, 3)), render };
}

/** 作り方から入力 (字かバイト列) を作る */
function materialize(rec) {
  if (rec.text !== undefined) return rec.text;
  if (rec.source === 'gen' || rec.source === 'mut-gen') return applyTextOps(GEN[rec.target](rec.genSeed), rec.ops);
  if (rec.source === 'hostile') {
    const h = HOSTILE_SEEDS[rec.base](rec.n);
    return applyTextOps(h.text, rec.ops);
  }
  const s = seeds.get(rec.base);
  if (!s) throw new Error(`種が無い: ${rec.base}`);
  return typeof s.data === 'string' ? applyTextOps(s.data, rec.ops) : applyByteOps(s.data, rec.ops, { fixPng: rec.fixPng });
}

/** 入力を子に渡す仕事にする */
function jobOf(rec, data = materialize(rec)) {
  const files = rec.target === 'html' && (rec.source === 'gen' || rec.source === 'mut-gen') ? htmlDoc(rec.genSeed, { profile: 'fuzz', size: 6 }).files : [];
  return {
    target: rec.target,
    ext: rec.ext,
    data: typeof data === 'string' ? data : { b64: Buffer.from(data).toString('base64') },
    files: files.map((f) => ({ name: f.name, data: typeof f.data === 'string' ? f.data : { b64: Buffer.from(f.data).toString('base64') } })),
    render: rec.render,
  };
}

// ── 走らせる
const pool = new WorkerPool({ libDir, size: args.jobs, heapMB: args.heap, timeoutMs: args.timeout, fontDir });
const findingsDir = path.join(args.out, 'findings');
fs.mkdirSync(findingsDir, { recursive: true });
const log = (m) => !args.quiet && console.log(m);

if (args.replay) {
  // 見つけたものを組み直す
  const files = fs.statSync(args.replay).isDirectory() ? fs.readdirSync(args.replay).filter((f) => f.endsWith('.json')).map((f) => path.join(args.replay, f)) : [args.replay];
  let still = 0;
  for (const f of files.sort()) {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const res = await pool.run(jobOf(j.minimized ?? j.recipe));
    const same = findingKey(j.recipe.target, res) === j.key;
    if (isFinding(res.status)) still++;
    console.log(`${path.basename(f)}: ${res.status}${same ? ' (同じ)' : ''} ${res.ms}ms ${res.error ? `${res.error.name}: ${res.error.message.split('\n')[0].slice(0, 160)}` : ''}`);
  }
  pool.close();
  process.exit(still ? 1 : 0);
}

if (args.shrink) {
  const target = args.target ?? { '.fo': 'fo', '.css': 'css', '.svg': 'svg', '.mml': 'mathml', '.drawio': 'drawio' }[path.extname(args.shrink)] ?? 'html';
  const text = fs.readFileSync(args.shrink, 'utf8');
  const first = await pool.run(jobOf({ target, text }));
  const key = findingKey(target, first);
  console.log(`初め: ${first.status} (${first.ms}ms) ${key}`);
  if (!isFinding(first.status)) {
    pool.close();
    process.exit(1);
  }
  const { text: small } = await reduceText(text, async (s) => findingKey(target, await pool.run(jobOf({ target, text: s }))) === key, { budget: 3000 });
  fs.writeFileSync(`${args.shrink}.min`, small);
  console.log(`${text.length} 字 → ${small.length} 字: ${args.shrink}.min`);
  pool.close();
  process.exit(0);
}

const t0 = Date.now();
const counts = {};
const found = new Map();
/** 入力を拒んだ誤りの名前ごとの数 (壊した入力が、読む所まで届いているかの目安) */
const rejected = {};
let next = 0;
let done = 0;
const stop = () => (args.cases !== undefined ? next >= args.cases : Date.now() - t0 > args.time * 1000);

/** 見つけたものを縮める (同じ鍵のまま落ちる限り) */
async function minimize(rec, key) {
  const slow = key.startsWith('timeout') || key.startsWith('memory');
  const same = async (r) => {
    const res = await pool.run(jobOf(r));
    return findingKey(r.target, res) === key;
  };
  let cur = { ...rec };
  if (cur.ops?.length > 1) {
    const { ops } = await reduceOps(cur.ops, (ops) => same({ ...cur, ops }), { budget: slow ? 12 : 120 });
    cur = { ...cur, ops };
  }
  const data = materialize(cur);
  if (typeof data === 'string') {
    if (data.length < 200_000) {
      const { text } = await reduceText(data, (s) => same({ ...cur, text: s }), { budget: slow ? 20 : 600 });
      if (text.length < data.length) cur = { ...cur, text };
    }
  }
  return cur;
}

const extOf = (rec) => (rec.target === 'image' || rec.target === 'font' ? rec.ext : { html: 'html', fo: 'fo', css: 'css', svg: 'svg', mathml: 'mml', drawio: 'drawio' }[rec.target]);

async function worker() {
  while (!stop()) {
    const i = next++;
    const rec = recipeOf(args.seed, i);
    let res;
    try {
      res = await pool.run(jobOf(rec));
    } catch (e) {
      res = { status: 'exception', error: { name: 'fuzz', message: String(e?.message ?? e) } };
    }
    done++;
    counts[res.status] = (counts[res.status] ?? 0) + 1;
    if (res.status === 'rejected') rejected[res.error?.code ?? '?'] = (rejected[res.error?.code ?? '?'] ?? 0) + 1;
    if (!isFinding(res.status)) continue;
    const key = findingKey(rec.target, res);
    if (found.has(key)) {
      found.get(key).count++;
      continue;
    }
    const entry = { key, index: i, count: 1, recipe: rec, result: res };
    found.set(key, entry);
    log(`[${i}] 見つけた: ${key}\n    ${res.error?.message?.split('\n')[0]?.slice(0, 200) ?? ''}`);
    if (args.minimize) {
      entry.minimized = await minimize(rec, key);
      log(`[${i}] 縮めた: ${typeof materialize(entry.minimized) === 'string' ? `${materialize(entry.minimized).length} 字` : `壊し方 ${entry.minimized.ops.length} 個`}`);
    }
    const n = String(found.size).padStart(3, '0');
    const base = path.join(findingsDir, `${n}-${res.status}-${rec.target}`);
    const data = materialize(entry.minimized ?? rec);
    fs.writeFileSync(`${base}.${extOf(rec)}`, data);
    fs.writeFileSync(`${base}.json`, JSON.stringify({ ...entry, seed: args.seed }, null, 1));
  }
}

const progress = setInterval(() => log(`… ${done} 件 (${Math.round((Date.now() - t0) / 1000)} 秒) ${JSON.stringify(counts)} 見つけたもの ${found.size}`), 30000);
await Promise.all(Array.from({ length: args.jobs }, worker));
clearInterval(progress);
pool.close();

const report = { seed: args.seed, cases: done, seconds: Math.round((Date.now() - t0) / 1000), counts, rejected, findings: [...found.values()].map((f) => ({ key: f.key, index: f.index, count: f.count, message: f.result.error?.message?.split('\n')[0] })) };
fs.writeFileSync(path.join(args.out, 'report.json'), JSON.stringify(report, null, 1));
console.log(`\n${done} 件を組んだ (${report.seconds} 秒。種 ${args.seed})。分け: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join('・')}`);
if (Object.keys(rejected).length) console.log(`拒んだ誤り: ${Object.entries(rejected).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('・')}`);
if (found.size) {
  console.log(`見つけたもの ${found.size} 種 (${findingsDir}):`);
  for (const f of report.findings) console.log(`  ${f.key} (${f.count} 件。初めは ${f.index} 番目)\n    ${f.message?.slice(0, 200) ?? ''}`);
}
process.exit(found.size ? 1 : 0);
