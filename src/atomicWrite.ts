/**
 * atomicWrite — キャッシュのファイルを、隣の一時ファイルに書いてから名前を替えて置く (Node だけ)。
 * 一時ファイルの名前は乱数で決め、既にあれば作らない ('wx'。シンボリックリンクもたどらない)。名前を予測できる一時ファイル (<名前>.<pid>.tmp) に
 * リンクをたどって書くと、ほかの利用者も書けるキャッシュのディレクトリ (/tmp の下など) で、先に置かれたリンクの先へ書かされうる
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';

/** file に data を置く (隣の一時ファイルから名前を替える)。書けなければ例外 (一時ファイルは消す) */
export function writeFileAtomic(file: string, data: Uint8Array): void {
  const tmp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // 消せなければ残す
    }
    throw e;
  }
}
