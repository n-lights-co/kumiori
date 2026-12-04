/**
 * 実験的な公開の API の印 (型の宣言の @experimental) と、説明書 (docs/library.md・docs/en/library.md の「実験的なもの」の表) と、
 * コマンドの印 (--help の [実験的]・[experimental]、docs/cli.md・docs/en/cli.md の「(実験的)」) が食い違わないこと。
 * 線引きの決めは design/api-stability.md
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { USAGE_EN, USAGE_JA } from '../src/cli';

const root = path.join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');

function tsFiles(dir: string): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tsFiles(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : [],
  );
}

/** 入口から出す別名 (export { A as B }) */
function exportAliases(): Map<string, string> {
  const m = new Map<string, string>();
  for (const f of ['src/index.ts', 'src/node.ts', 'src/drawio/index.ts']) {
    for (const [, a, b] of read(f).matchAll(/\b([A-Za-z_]\w*) as ([A-Za-z_]\w*)\b/g)) m.set(a, b);
  }
  return m;
}

/** src の @experimental の付いた宣言の名前 (トップレベルは名前、インターフェースの中は「型.名前」) */
function experimentalInSource(): string[] {
  const aliases = exportAliases();
  const names: string[] = [];
  for (const file of tsFiles('src')) {
    const lines = read(file).split('\n');
    let owner: string | undefined;
    let inDoc = false;
    let tagged = false;
    for (const line of lines) {
      const t = line.trim();
      if (t.startsWith('/**')) {
        inDoc = true;
        tagged = false;
      }
      if (inDoc) {
        if (/@experimental\b/.test(t)) tagged = true;
        if (t.endsWith('*/')) inDoc = false;
        continue;
      }
      const top = /^export (?:declare )?(?:async )?(?:function|const|interface|type|class) ([A-Za-z_]\w*)/.exec(line);
      if (top) owner = /^export (?:declare )?(?:interface|class) /.test(line) ? top[1] : undefined;
      if (!tagged || t === '') continue;
      if (top) names.push(aliases.get(top[1]) ?? top[1]);
      else {
        const member = /^\s+(?:readonly )?([A-Za-z_]\w*)\??[:(]/.exec(line);
        if (!member || !owner) throw new Error(`${file}: @experimental の後ろの宣言を読めない: ${line}`);
        names.push(`${owner}.${member[1]}`);
      }
      tagged = false;
    }
  }
  return names.sort();
}

/** 説明書の「実験的なもの」の表の 1 列目の名前 */
function experimentalInDocs(file: string, heading: string): string[] {
  const md = read(file);
  const start = md.indexOf(`\n### ${heading}\n`);
  expect(start, `${file}: ### ${heading}`).toBeGreaterThan(0);
  const rest = md.slice(start + heading.length + 6);
  const section = rest.slice(0, rest.search(/\n##+ /));
  const names: string[] = [];
  for (const row of section.split('\n').filter((l) => l.startsWith('| `'))) {
    const first = row.split(' | ')[0];
    for (const [, n] of first.matchAll(/`([^`]+)`/g)) names.push(n);
  }
  return names.sort();
}

/** 実験的なオプションの名前 (--help の印の付いた行) */
function experimentalInUsage(usage: string, mark: string): string[] {
  return usage
    .split('\n')
    .filter((l) => l.trimEnd().endsWith(mark))
    .map((l) => /^\s+(--[\w-]+)/.exec(l)?.[1])
    .filter((n): n is string => !!n)
    .sort();
}

/** docs/cli.md の表で、説明が「(実験的)」で始まるオプション */
function experimentalInCliDocs(file: string, mark: string): string[] {
  return read(file)
    .split('\n')
    .filter((l) => l.startsWith('| `--') && l.split(' | ')[3]?.startsWith(mark))
    .map((l) => /^\| `(--[\w-]+)`/.exec(l)![1])
    .sort();
}

describe('実験的な API の印', () => {
  const src = experimentalInSource();

  it('src の @experimental は、入口から出す公開の名前だけに付ける', () => {
    expect(src.length).toBeGreaterThan(0);
    const exported = read('src/index.ts') + read('src/node.ts') + read('src/drawio/index.ts');
    for (const n of src) expect(exported, n).toMatch(new RegExp(`\\b${n.split('.')[0]}\\b`));
  });

  it('src の @experimental と docs/library.md・docs/en/library.md の「実験的なもの」の表が同じ', () => {
    expect(experimentalInDocs('docs/library.md', '実験的なもの')).toEqual(src);
    expect(experimentalInDocs('docs/en/library.md', 'Experimental')).toEqual(src);
  });

  it('コマンドの実験的なオプション: --help (日英) と docs/cli.md (日英) と docs/library.md (日英) が同じ', () => {
    const ja = experimentalInUsage(USAGE_JA, '[実験的]');
    expect(ja.length).toBeGreaterThan(0);
    expect(experimentalInUsage(USAGE_EN, '[experimental]')).toEqual(ja);
    expect(experimentalInCliDocs('docs/cli.md', '(実験的)')).toEqual(ja);
    expect(experimentalInCliDocs('docs/en/cli.md', '(experimental)')).toEqual(ja);
    const listed = (file: string, lead: string) =>
      [...(read(file).split('\n').find((l) => l.startsWith(lead)) ?? '').matchAll(/`(--[\w-]+)`/g)].map((m) => m[1]).sort();
    expect(listed('docs/library.md', 'コマンドでは、')).toEqual(ja);
    expect(listed('docs/en/library.md', 'In the command, ')).toEqual(ja);
  });
});
