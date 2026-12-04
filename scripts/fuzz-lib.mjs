/**
 * fuzz-lib — ファジング (scripts/fuzz.mjs) と性質の試験 (scripts/check-properties.mjs) の部品。
 *  - buildLib: 組版のライブラリを、道具が読めるようにビルドする (scripts/check-relayout.mjs と同じ作り。名前を残し、ソースのファイルごとに分ける)
 *  - WorkerPool: 子のプロセス (scripts/fuzz-worker.mjs) を並べ、1 件ずつ時限つきで組ませる。時限を超えた子は止めて作り直す。
 *    子のヒープの上限 (--max-old-space-size) を超えた子は V8 が止めるので、その終わり方を「メモリ」とする
 *  - classify: 組んだ結果を、ふつう (ok)・入力を拒んだ (rejected。Kumiori の入力・上限・フォント・PDF のエラー)・見つけたもの
 *    (exception (Kumiori のエラーでない例外と internal/… のエラー)・stack (スタックが尽きた)・timeout・memory・crash) に分ける
 *  - 壊し方 (mutateBytes・mutateText) と、その当て方 (applyOps)。壊し方は、位置を 0 以上 1 未満の割合で持つので、
 *    縮めて (reduceOps) 前の壊し方を除いても、残りの壊し方は同じ所を壊す
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { concat, crc32, tools } from './docgen.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '..');

/** 組版のライブラリを outDir にビルドする (index.js・node.js。既にあり rebuild が偽なら作らない) */
export async function buildLib({ srcRoot = root, outDir = path.join(root, '.cache', 'fuzz-build'), rebuild = true } = {}) {
  if (!rebuild && fs.existsSync(path.join(outDir, 'index.js'))) return outDir;
  const { build } = await import('vite');
  await build({
    configFile: false,
    root: srcRoot,
    logLevel: 'warn',
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: true,
      minify: false,
      sourcemap: false,
      ssr: true,
      rolldownOptions: { input: { index: 'src/index.ts', node: 'src/node.ts' }, output: { preserveModules: true, preserveModulesRoot: 'src', entryFileNames: '[name].js' } },
    },
  });
  return outDir;
}

/** 見つけたものの分け (この順に重い) */
export const FINDING_KINDS = ['crash', 'memory', 'timeout', 'stack', 'exception'];
export const isFinding = (status) => FINDING_KINDS.includes(status);

/**
 * 子のプロセスを並べて、仕事 (job) を 1 件ずつ時限つきで渡す。run(job) は結果 ({ status, ms, error?, ... }) を返す
 */
export class WorkerPool {
  constructor({ libDir, size = 1, heapMB = 1536, timeoutMs = 20000, fontDir, env = {} }) {
    Object.assign(this, { libDir, size, heapMB, timeoutMs, fontDir, env });
    this.idle = [];
    this.waiters = [];
    this.all = new Set();
    this.seq = 0;
  }

  spawnWorker() {
    const p = spawn(process.execPath, [`--max-old-space-size=${this.heapMB}`, path.join(here, 'fuzz-worker.mjs'), this.libDir], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, ...this.env, KUMIORI_FUZZ_FONT_DIR: this.fontDir ?? '' },
    });
    const w = { p, stderr: '', pending: undefined };
    p.stderr.on('data', (b) => {
      w.stderr = (w.stderr + b).slice(-8000);
    });
    p.on('message', (m) => {
      const pend = w.pending;
      if (!pend || m.id !== pend.id) return;
      w.pending = undefined;
      clearTimeout(pend.timer);
      pend.resolve(m.result);
    });
    p.on('exit', (code, signal) => {
      this.all.delete(w);
      w.dead = true;
      const pend = w.pending;
      if (!pend) return;
      w.pending = undefined;
      clearTimeout(pend.timer);
      const oom = /heap out of memory|Reached heap limit|Allocation failed/i.test(w.stderr);
      pend.resolve({ status: pend.timedOut ? 'timeout' : oom ? 'memory' : 'crash', ms: Date.now() - pend.t0, error: { name: oom ? 'OOM' : 'exit', message: `終了の番号 ${code ?? '-'}・シグナル ${signal ?? '-'}`, stack: w.stderr.split('\n').slice(-30).join('\n') } });
    });
    this.all.add(w);
    return w;
  }

  async acquire() {
    const w = this.idle.pop();
    if (w && !w.dead) return w;
    if (this.all.size < this.size) return this.spawnWorker();
    return new Promise((resolve) => this.waiters.push(resolve)).then(() => this.acquire());
  }

  release(w) {
    if (!w.dead) this.idle.push(w);
    this.waiters.shift()?.();
  }

  /** 仕事を 1 件渡し、結果を待つ。timeoutMs を超えたら子を止める (結果は timeout) */
  async run(job, { timeoutMs = this.timeoutMs } = {}) {
    const w = await this.acquire();
    const id = ++this.seq;
    const result = await new Promise((resolve) => {
      const pend = { id, resolve, t0: Date.now(), timedOut: false };
      pend.timer = setTimeout(() => {
        pend.timedOut = true;
        w.p.kill('SIGKILL');
      }, timeoutMs);
      w.pending = pend;
      w.p.send({ id, job });
    });
    this.release(w);
    return result;
  }

  close() {
    for (const w of this.all) w.p.kill('SIGKILL');
    this.all.clear();
    this.idle = [];
  }
}

// ── 壊し方

/** 壊すときに入れる、境の数 (符号付き・符号無しの境、大きな数) */
const INTERESTING = [0, 1, 0x7f, 0x80, 0xff, 0x100, 0x7fff, 0x8000, 0xffff, 0x10000, 0x7fffffff, 0x80000000, 0xffffffff, -1, 2, 16, 64];

/**
 * バイト列の壊し方を n 個作る。壊し方は { t, p (位置の割合), ... }:
 *  flip (1 ビットを裏返す)・set (1 バイトを置く)・int (w バイトの境の数を書く)・del・dup (塊を消す・繰り返す)・ins (乱れたバイトを入れる)・trunc (後ろを切る)・
 *  splice (同じ種の別の所の塊を写す)
 */
export function mutateBytes(rng, n) {
  const { r, int, pick } = tools(rng);
  const ops = [];
  for (let k = 0; k < n; k++) {
    const t = pick(['flip', 'flip', 'set', 'int', 'int', 'del', 'dup', 'ins', 'splice', 'trunc']);
    const op = { t, p: r() };
    if (t === 'flip') op.bit = int(0, 7);
    else if (t === 'set') op.v = int(0, 255);
    else if (t === 'int') {
      op.w = pick([1, 2, 4]);
      op.v = pick(INTERESTING);
      op.le = r() < 0.3;
    } else if (t === 'del' || t === 'dup') op.len = pick([1, 2, 4, 8, int(1, 256)]);
    else if (t === 'ins') op.bytes = Array.from({ length: int(1, 16) }, () => int(0, 255));
    else if (t === 'splice') {
      op.from = r();
      op.len = int(1, 128);
    } else if (t === 'trunc') op.p = 0.5 + r() * 0.5;
    ops.push(op);
  }
  return ops;
}

/** 字の壊し方に入れる語 (入力の種類ごと) */
const TOKENS = {
  html: ['<div>', '</div>', '<table><tr><td>', '<ul><li>', '<span>', '<ruby>', '<rt>', '<svg>', '<math>', '<p>', '<br>', '<img src=a.png>', '<col span=999>', '<td colspan=1000>', '<pre>\t\t\t', '&#x301;', '&#xFFFF;', '&#0;', '‮', '‍', '<!--', ']]>', '<style>', '</style>', '<![CDATA['],
  css: ['{', '}', ';', ':', '(', ')', 'calc(', 'var(--x)', '--x:', 'counter(page)', '@page {', '@media print {', '@font-face {', '@import url(a.css);', ':nth-child(2n+1)', ' ~ ', ' + ', '::before', 'content: "x"', '!important', '1e9px', '-1e9px', '0', 'NaN', 'infinity', 'repeat(1000, 1fr)', 'span 999', 'float: footnote', 'column-count: 999', 'position: running(x)', 'writing-mode: vertical-rl', 'display: grid', 'display: flex', 'shape-outside: polygon(0 0, 10px 10px)'],
  fo: ['<fo:block>', '</fo:block>', '<fo:inline>', '</fo:inline>', '<fo:block-container>', '<fo:footnote>', '<fo:page-number-citation ref-id="x"/>', '<fo:table>', 'number-columns-spanned="999"', 'font-size="0pt"', 'space-before="1e9pt"', 'keep-together="always"', 'break-before="page"', 'writing-mode="tb-rl"', 'column-count="999"', 'from-parent()', 'inherited-property-value()', 'label-end()', '&#x0;'],
  svg: ['<g>', '</g>', '<use href="#u"/>', '<svg>', 'transform="scale(0)"', 'd="M0 0', 'A1e9 1e9 0 1 1', '<text>', 'viewBox="0 0 0 0"', 'stroke-width="1e9"', 'url(#g)', '<pattern id="p" width="0">', 'NaN', '1e308', '-1e308', '<filter>', 'stdDeviation="1e6"'],
  mathml: ['<mrow>', '</mrow>', '<mfrac>', '<msqrt>', '<mtable><mtr><mtd>', '<mo stretchy="true">', '<mspace width="1e9em"/>', 'mathsize="1e6"', '<mn>99999999999999999999</mn>', '<munderover>'],
  drawio: ['<mxCell>', 'shape=', 'rotation=1e9;', 'fontSize=0;', 'width="1e9"', 'html=1;', '&lt;b&gt;', 'edgeStyle=orthogonalEdgeStyle;', '<mxPoint x="NaN" y="0"/>', 'parent="0"'],
};

/**
 * 字の壊し方を n 個作る。{ t, p, ... }: del・dup (塊を消す・繰り返す)・rep (塊を何度も繰り返す: 入れ子の深さを増やす)・ins (語を入れる)・
 * num (数を境の数にする)・swap (2 つの塊を入れ替える)
 */
export function mutateText(rng, n, kind = 'html') {
  const { r, int, pick } = tools(rng);
  const toks = [...(TOKENS[kind] ?? []), ...(kind === 'html' ? TOKENS.css : [])];
  const ops = [];
  for (let k = 0; k < n; k++) {
    const t = pick(['del', 'dup', 'rep', 'ins', 'ins', 'num', 'swap']);
    const op = { t, p: r() };
    if (t === 'del' || t === 'dup') op.len = pick([1, 3, 10, int(1, 200)]);
    else if (t === 'rep') {
      op.len = int(1, 60);
      op.n = pick([4, 30, 200, 1500]);
    } else if (t === 'ins') op.s = pick(toks);
    else if (t === 'num') op.v = pick(['0', '-1', '1e9', '-1e9', '99999999', '0.0001', 'NaN', '1e400', '2147483648']);
    else if (t === 'swap') {
      op.q = r();
      op.len = int(1, 80);
    }
    ops.push(op);
  }
  return ops;
}

/** 壊し方をバイト列に当てる (元は変えない。fixPng が真なら、終わりに PNG の塊の CRC を書き直す) */
export function applyByteOps(base, ops, { fixPng = false } = {}) {
  let b = Uint8Array.from(base);
  const pos = (p) => Math.min(b.length, Math.floor(p * b.length));
  for (const op of ops) {
    const i = pos(op.p);
    switch (op.t) {
      case 'flip':
        if (i < b.length) b[i] ^= 1 << op.bit;
        break;
      case 'set':
        if (i < b.length) b[i] = op.v;
        break;
      case 'int': {
        const v = op.v >>> 0;
        for (let k = 0; k < op.w && i + k < b.length; k++) b[i + k] = op.le ? (v >>> (8 * k)) & 0xff : (v >>> (8 * (op.w - 1 - k))) & 0xff;
        break;
      }
      case 'del':
        b = concat([b.subarray(0, i), b.subarray(i + op.len)]);
        break;
      case 'dup': {
        const part = b.subarray(i, i + op.len);
        b = concat([b.subarray(0, i), part, b.subarray(i)]);
        break;
      }
      case 'ins':
        b = concat([b.subarray(0, i), Uint8Array.from(op.bytes), b.subarray(i)]);
        break;
      case 'splice': {
        const j = pos(op.from);
        const part = b.slice(j, j + op.len);
        b.set(part.subarray(0, Math.max(0, b.length - i)), i);
        break;
      }
      case 'trunc':
        b = b.slice(0, i);
        break;
    }
  }
  if (fixPng) fixPngCrc(b);
  return b;
}

/** PNG の塊の CRC を書き直す (壊したバイトが、CRC の確かめで止まらずに、読む所まで届くように) */
export function fixPngCrc(b) {
  if (b.length < 8 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 8;
  while (o + 12 <= b.length) {
    const len = dv.getUint32(o);
    if (o + 12 + len > b.length) break;
    dv.setUint32(o + 8 + len, crc32(b.subarray(o + 4, o + 8 + len)));
    o += 12 + len;
  }
}

/** 壊し方を字に当てる */
export function applyTextOps(base, ops) {
  let s = base;
  const pos = (p) => Math.min(s.length, Math.floor(p * s.length));
  for (const op of ops) {
    const i = pos(op.p);
    switch (op.t) {
      case 'del':
        s = s.slice(0, i) + s.slice(i + op.len);
        break;
      case 'dup':
        s = s.slice(0, i) + s.slice(i, i + op.len) + s.slice(i);
        break;
      case 'rep':
        s = s.slice(0, i) + s.slice(i, i + op.len).repeat(op.n) + s.slice(i);
        break;
      case 'ins':
        s = s.slice(0, i) + op.s + s.slice(i);
        break;
      case 'num': {
        const m = /-?\d+(?:\.\d+)?(?:e\d+)?/.exec(s.slice(i));
        if (m) s = s.slice(0, i + m.index) + op.v + s.slice(i + m.index + m[0].length);
        break;
      }
      case 'swap': {
        const j = pos(op.q);
        const [a, b] = i < j ? [i, j] : [j, i];
        const len = Math.min(op.len, Math.max(0, b - a));
        s = s.slice(0, a) + s.slice(b, b + len) + s.slice(a + len, b) + s.slice(a, a + len) + s.slice(b + len);
        break;
      }
    }
  }
  return s;
}

/** 見つけたものの鍵 (同じ誤りを 1 つにまとめる): 分け・誤りの名前・誤りの文の数を除いた頭・スタックの初めの src の場所 */
export function findingKey(target, result) {
  const msg = String(result.error?.message ?? '')
    .replace(/\d+(\.\d+)?/g, 'N')
    .slice(0, 80);
  const at = /(?:src|fuzz-build)[/\\]([\w/\\.-]+\.(?:js|ts)):(\d+)/.exec(result.error?.stack ?? '');
  return `${result.status}:${target}:${result.error?.name ?? ''}:${result.status === 'timeout' || result.status === 'memory' ? '' : msg}${at ? `@${at[1]}:${at[2]}` : ''}`;
}
