/**
 * スタックの小さい環境 (ブラウザーの worker など) で、深い入れ子の文書を組めること (OUT-18。limits.ts の NESTING_DEPTHS・STACK_BUDGET_KB):
 *  - 入れ子の深さの上限いっぱいの文書を、どの形でも、STACK_BUDGET_KB (512KB) の呼び出しのスタックで組め、PDF にでき、描画できる
 *  - それより小さいスタックで尽きたときは、生の RangeError でなく KumioriLimitError (limit/nesting-depth) になり、
 *    入れ子の深さの上限 (limits.nestingDepth) を下げれば組める
 * スタックの大きさは、子のプロセスを node --stack-size で動かして決める。子は、配る形のビルド (vite.lib.config.ts) を読む
 * (test/smallStackChild.mjs)。上限いっぱいの入れ子に要るスタックは、形によって 220KB〜510KB (前は 223KB〜859KB)。
 * 再帰の道に呼び出しの枠を足す直しで、この試験が落ちたら、枠を積まない形 (layoutEngine.ts の layoutBlock・layoutTable の分け方など) にする
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { FONT_SPECS, LATIN_SPECS, MATH_SPEC, MONO_SPECS } from '../src/fontMapping';
import { NESTING_DEPTHS, STACK_BUDGET_KB } from '../src/limits';
import { ensureFonts, fontDir } from './helpers';

const root = path.resolve(import.meta.dirname, '..');
const build = path.join(root, '.cache', 'small-stack-build');
const child = path.join(root, 'test', 'smallStackChild.mjs');

interface Outcome {
  shape: string;
  ok: boolean;
  pages?: number;
  name?: string;
  code?: string;
  message?: string;
}

/** 子のプロセスを、スタック stackKb で動かし、形ごとの結果を返す */
function runChild(stackKb: number, shapes?: string[], nestingDepth?: number): Outcome[] {
  const out = execFileSync(process.execPath, [`--stack-size=${stackKb}`, child, build, fontDir, ...(shapes ? [shapes.join(',')] : nestingDepth ? [''] : []), ...(nestingDepth ? [String(nestingDepth)] : [])], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return out
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Outcome);
}

beforeAll(async () => {
  // 配る形のビルド (依存は取り込まない。リポジトリの node_modules から読む)。ほかの試験のビルドと置き場を分ける
  fs.rmSync(build, { recursive: true, force: true });
  execFileSync(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', 'vite.lib.config.ts', '--outDir', build, '--logLevel', 'error'], { cwd: root, stdio: 'ignore' });
  // 子が書体を取りに行かないように、置き場に置いておく (数式の書体も)
  await ensureFonts([...FONT_SPECS, ...LATIN_SPECS, ...MONO_SPECS, MATH_SPEC]);
}, 300_000);

describe('小さいスタックでの深い入れ子', () => {
  it('上限は 1 か所 (NESTING_DEPTHS) にあり、スタックの目安は 512KB', () => {
    expect(NESTING_DEPTHS).toEqual({ html: 128, fo: 250, svg: 250, math: 300, transform: 300, drawio: 256 });
    expect(STACK_BUDGET_KB).toBe(512);
  });

  it(`上限いっぱいの入れ子を、どの形でも ${STACK_BUDGET_KB}KB のスタックで組め、PDF にでき、描画できる`, () => {
    const results = runChild(STACK_BUDGET_KB);
    expect(results.length).toBeGreaterThanOrEqual(27);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    for (const r of results) expect(r.pages, r.shape).toBeGreaterThan(0);
  }, 300_000);

  it('もっと小さいスタックで尽きたときは、KumioriLimitError (limit/nesting-depth) になり、上限を下げれば組める', () => {
    const shapes = ['div', 'table', 'grid', 'foBlock', 'foBlockContainer'];
    const small = runChild(160, shapes);
    expect(small.map((r) => r.shape)).toEqual(shapes);
    for (const r of small) {
      expect(r.ok, r.shape).toBe(false);
      expect([r.shape, r.name, r.code]).toEqual([r.shape, 'KumioriLimitError', 'limit/nesting-depth']);
      expect(r.message).toContain('nestingDepth');
    }
    // HTML は、上限より深い要素を平らにして組む (XSL-FO は、上限より深い入れ子をエラーにする)
    const lowered = runChild(160, ['div', 'table', 'grid'], 24);
    expect(lowered.map((r) => [r.shape, r.ok])).toEqual([
      ['div', true],
      ['table', true],
      ['grid', true],
    ]);
  }, 300_000);
});
