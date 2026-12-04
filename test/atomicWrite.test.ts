import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '../src/atomicWrite';

describe('キャッシュのファイルの書き込み', () => {
  it('乱数の名前の一時ファイルから置き、予測できる名前 (<名前>.<pid>.tmp) のリンクの先へは書かない', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kumiori-atomic-'));
    const victim = path.join(dir, 'victim.txt');
    fs.writeFileSync(victim, 'keep');
    const file = path.join(dir, 'font.ttf');
    try {
      fs.symlinkSync(victim, `${file}.${process.pid}.tmp`);
    } catch {
      // リンクを作れない環境では、書き込みだけ確かめる
    }
    writeFileAtomic(file, new Uint8Array([1, 2, 3]));
    expect([...fs.readFileSync(file)]).toEqual([1, 2, 3]);
    expect(fs.readFileSync(victim, 'utf8')).toBe('keep');
    // 一時ファイルは残らない (置いてあったリンクだけ)
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp') && !f.includes(String(process.pid)))).toEqual([]);
  });
});
