/**
 * src の正規表現に \s・\S を書かない (src/whitespace.ts の空白の定義のどれかの字の組を書く)。
 * \s は Unicode の空白 (U+3000・U+00A0 など) も含むので、XML・CSS・HTML・PDF の構文の空白や、文書の文字の空白と違う。
 * Unicode の空白を含めて見るのが正しい所は、同じ行のコメントに「Unicode の空白」と理由を書いて残す
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CSS_SPACE_CHARS, DOCUMENT_SPACE_CHARS, PDF_SPACE_CHARS, XML_SPACE_CHARS, trimCss, trimCssEnd, trimCssStart, trimPdf, trimXml, trimXmlEnd, trimXmlStart } from '../src/whitespace';

const root = path.resolve(import.meta.dirname, '..');
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.ts$/.test(e.name) ? [path.join(dir, e.name)] : []));

/** 行のコードの部分 (行の終わりの // のコメントと、コメントだけの行を除く。文字列の中の // は、正規表現の中の \/\/ と同じに扱う) */
function codeOf(line: string): string {
  if (/^\s*(\/\/|\*|\/\*)/.test(line)) return '';
  // 正規表現・文字列の中の // は、\/\/ か '//' の形なので、空白の後ろの // だけをコメントの始まりとみなす
  const i = line.search(/(^|[ \t])\/\/ /);
  return i < 0 ? line : line.slice(0, i);
}

describe('空白の定義 (src/whitespace.ts)', () => {
  it('字の組は、それぞれの仕様の空白の字', () => {
    expect([...XML_SPACE_CHARS].map((c) => c.codePointAt(0))).toEqual([0x09, 0x0a, 0x0d, 0x20]);
    expect([...CSS_SPACE_CHARS].map((c) => c.codePointAt(0))).toEqual([0x09, 0x0a, 0x0c, 0x0d, 0x20]);
    expect([...DOCUMENT_SPACE_CHARS].map((c) => c.codePointAt(0))).toEqual([0x09, 0x0a, 0x0d, 0x20]);
    expect([...PDF_SPACE_CHARS].map((c) => c.codePointAt(0))).toEqual([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
  });

  it('src に \\s・\\S を書かない (Unicode の空白を含めて見る所は、理由をコメントに書いて残す)', () => {
    const bad: string[] = [];
    for (const f of walk(path.join(root, 'src'))) {
      fs.readFileSync(f, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          // [\s\S] (どの字にも当たる) は空白の意味で使っていないので許す
          const code = codeOf(line).replace(/\[\\{1,2}s\\{1,2}S\]/g, '');
          // \s (正規表現のリテラル・String.raw) と \\s (RegExp に渡す文字列) のどちらも、\ の後ろの s・S で見つかる
          if (/\\[sS]/.test(code) && !/Unicode の空白/.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}: ${line.trim().slice(0, 120)}`);
        });
    }
    expect(bad).toEqual([]);
  });

  it('前後の空白を除く関数は、それぞれの空白の字だけを除く (Unicode の空白は残す)', () => {
    const u = '\u3000\u00a0';
    expect(trimCss(` \t\n\f\r${u}a${u}\r\f\n\t `)).toBe(`${u}a${u}`);
    expect(trimCssStart(' \fa ')).toBe('a ');
    expect(trimCssEnd(' a\f ')).toBe(' a');
    expect(trimXml(` \t\n\r${u}a${u}\r\n\t `)).toBe(`${u}a${u}`);
    // XML の空白に FF は入らない
    expect(trimXml('\fa\f')).toBe('\fa\f');
    expect(trimXmlStart(' a ')).toBe('a ');
    expect(trimXmlEnd(' a ')).toBe(' a');
    expect(trimPdf('\0\f a \0')).toBe('a');
    expect(trimCss('')).toBe('');
    expect(trimCss(' \t ')).toBe('');
  });

  it('src で String の trim()・trimStart()・trimEnd() を使わない (Unicode の空白も除くので。Unicode の空白を除く所は、理由をコメントに書いて残す)', () => {
    const bad: string[] = [];
    for (const f of walk(path.join(root, 'src'))) {
      fs.readFileSync(f, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/\.trim(Start|End|Left|Right)?\(\)/.test(codeOf(line)) && !/Unicode の空白/.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}: ${line.trim().slice(0, 120)}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
