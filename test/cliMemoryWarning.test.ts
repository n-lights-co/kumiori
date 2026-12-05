/**
 * コマンドのメモリの警告 (src/cli.ts の createMemoryCheck・watchMemory)。
 * ヒープ (Node のヒープの上限に対する使っている量) と、プロセスのメモリ (RSS。使えるメモリに対する量) のそれぞれで、
 * 85% を超えたら 1 度だけ警告を書き、超えなければ書かない。--diagnostics json のときは、行の形を変えないために見ない。
 * 測る値は MemoryProbe で差し替える (いまのプロセスのメモリによらずに試す)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryCheck, watchMemory, type MemoryProbe } from '../src/cli';
import { setMessageLang } from '../src/messages';

const MB = 1024 * 1024;

/** 値を後から変えられる MemoryProbe と、書いた警告の一覧 */
const probe = (heapUsed: number, heapLimit: number, rss: number, available: number) => {
  const v = { heapUsed, heapLimit, rss };
  const written: string[] = [];
  const p: MemoryProbe = {
    heap: () => ({ used: v.heapUsed * MB, limit: v.heapLimit * MB }),
    rss: () => v.rss * MB,
    available: available * MB,
    write: (t) => void written.push(t),
  };
  return { p, v, written };
};

afterEach(() => setMessageLang('ja'));

describe('メモリの警告', () => {
  it('85% を超えなければ書かない', () => {
    const { p, written } = probe(800, 1000, 1600, 2000);
    const m = createMemoryCheck(p);
    m.check();
    m.check();
    expect(written).toEqual([]);
    expect(m.done()).toBe(false);
  });

  it('ヒープが上限の 85% を超えたら、1 度だけ書く (2 度目は書かない)', () => {
    setMessageLang('ja');
    const { p, v, written } = probe(100, 1000, 100, 2000);
    const m = createMemoryCheck(p);
    m.check();
    expect(written).toEqual([]);
    v.heapUsed = 900;
    m.check();
    m.check();
    v.heapUsed = 990;
    m.check();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/^警告: メモリの使用が Node のヒープの上限に近づいています \(900MB \/ 1000MB\)/);
    expect(written[0]).toMatch(/--max-old-space-size/);
    expect(written[0].endsWith('\n')).toBe(true);
    expect(m.done()).toBe(false);
  });

  it('RSS が使えるメモリの 85% を超えたら、1 度だけ書く', () => {
    setMessageLang('en');
    const { p, v, written } = probe(100, 1000, 1000, 2000);
    const m = createMemoryCheck(p);
    m.check();
    v.rss = 1800;
    m.check();
    m.check();
    expect(written).toEqual([
      'warning: the process memory (1800MB) exceeds 85% of the available memory (2000MB). If it runs out, the OS may stop the process without a message (exit status 137 and so on) (see "Limits and memory" in docs/en/cli.md)\n',
    ]);
  });

  it('両方を超えたら、それぞれ 1 度ずつ書き、それ以上は見ない (done)', () => {
    const { p, written } = probe(950, 1000, 1900, 2000);
    const m = createMemoryCheck(p);
    m.check();
    expect(written).toHaveLength(2);
    expect(m.done()).toBe(true);
    m.check();
    expect(written).toHaveLength(2);
  });

  it('85% ちょうどは超えていないので書かない', () => {
    const { p, written } = probe(850, 1000, 1700, 2000);
    createMemoryCheck(p).check();
    expect(written).toEqual([]);
  });

  it('--diagnostics json のときは見ない (行の形を変えない)。text と既定では見る', () => {
    const json = probe(950, 1000, 1900, 2000);
    expect(watchMemory('json', json.p)).toBeUndefined();
    expect(json.written).toEqual([]);
    for (const d of ['text', undefined]) {
      const t = probe(950, 1000, 1900, 2000);
      const check = watchMemory(d, t.p);
      expect(check).toBeTypeOf('function');
      check!();
      expect(t.written).toHaveLength(2);
    }
  });
});
