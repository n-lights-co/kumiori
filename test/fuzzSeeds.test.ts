/**
 * ファジング (scripts/fuzz.mjs) で見つけた入力を、縮めて試験の種にしたもの (test/fuzz-seeds.json)。
 * どの種も、組んで PDF にでき (Kumiori のエラーで入力を拒むのはよい)、Kumiori のエラーでない例外・スタックの尽きが出ず、
 * CPU の時間の上限 (maxCpuMs。既定 15 秒) の内で終わることを確かめる。直す前は、例外になるか、止まらなかった。
 *
 * 種の書き方 (docs/development.md の「ファジング」):
 *  - 字の入力: { name, target, text, note }
 *  - バイト列の入力: { name, target, ext, base, ops, fixPng?, note }。base は元のファイル (リポジトリのファイルは root からのパス、
 *    書体は test/helpers.ts の EXTRA_TEST_FONTS の名前。書体はリポジトリに入れないので、元の書体と壊し方 (ops) で持つ)
 *  - render: 真なら、1 ページ目を SVG と PNG にもする。maxCpuMs: CPU の時間の上限 (ミリ秒)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_FONTS, isKumioriError, typeset } from '../src/index';
import { ensureFonts, extraTestFont, loadCachedFont } from './helpers';
import { cpuMs, scaled } from './timing';
import { classifyError, fuzzInput, type FuzzJob } from '../scripts/fuzz-input.mjs';
import { applyByteOps, type ByteOp } from '../scripts/fuzz-lib.mjs';

const root = path.resolve(import.meta.dirname, '..');
type Seed = { name: string; target: FuzzJob['target']; note: string; text?: string; ext?: string; base?: string; ops?: ByteOp[]; fixPng?: boolean; render?: boolean; maxCpuMs?: number };
const seeds = (JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fuzz-seeds.json'), 'utf8')) as { seeds: Seed[] }).seeds;

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base, ...DEFAULT_FONTS.mono]);
}, 300_000);

/** 種の入力 (字かバイト列) */
async function dataOf(s: Seed): Promise<string | Uint8Array> {
  if (s.text !== undefined) return s.text;
  if (!s.base || !s.ops) throw new Error(`${s.name}: text か base と ops が要る`);
  const file = fs.existsSync(path.join(root, s.base)) ? path.join(root, s.base) : await extraTestFont(s.base as never);
  return applyByteOps(new Uint8Array(fs.readFileSync(file)), s.ops, { fixPng: s.fixPng });
}

describe('ファジングで見つけた入力 (test/fuzz-seeds.json)', () => {
  for (const s of seeds) {
    it(`${s.name}: ${s.note}`, async () => {
      const { text, options } = fuzzInput({ target: s.target, ext: s.ext, data: await dataOf(s) });
      const { ms, value: status } = await cpuMs(async () => {
        try {
          const r = await typeset(text, { loadFont: loadCachedFont, ...options });
          await r.toPdf({ date: new Date('2026-01-01T00:00:00Z') });
          if (s.render && r.areaTree.sheets.length) {
            await r.renderPageToSvg(0);
            await r.renderPageToPng(0, { dpi: 36 });
          }
          return 'ok';
        } catch (e) {
          const c = classifyError(e, isKumioriError);
          return c.status === 'rejected' ? 'rejected' : `${c.status}: ${c.error.name}: ${c.error.message}`;
        }
      });
      expect(status).toMatch(/^(ok|rejected)$/);
      expect(ms).toBeLessThan(scaled(s.maxCpuMs ?? 15_000));
    });
  }
});
