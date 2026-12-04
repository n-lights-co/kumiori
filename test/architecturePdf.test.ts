/**
 * 構成のドキュメントの PDF (scripts/build-architecture-pdf.mjs。npm run docs:architecture) の、組む前の HTML を確認する。
 * Markdown の書き方を足したのに変換を足し忘れて、記号が PDF に出ること・図が抜けることを拾う。組むこと (PDF) は、時間がかかるので試験では見ない。
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

describe('構成のドキュメントの PDF の HTML', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'kumiori-architecture-'));
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/build-architecture-pdf.mjs'), '--html-only', '--out', out], { cwd: root, encoding: 'utf8' });

  it('エラーなく作れる', () => {
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  for (const [lang, md] of [['ja', 'docs/architecture.md'], ['en', 'docs/en/architecture.md']] as const) {
    it(`${lang}: 文書の図がすべて入り、Markdown の記号が残らない`, () => {
      const html = fs.readFileSync(path.join(out, `architecture.${lang}.html`), 'utf8');
      const images = [...fs.readFileSync(path.join(root, md), 'utf8').matchAll(/^!\[[^\]]*\]\(([^)]+)\)$/gm)].map((m) => path.basename(m[1]));
      expect(images.length).toBeGreaterThan(0);
      for (const f of images) {
        expect(html).toContain(`src="${lang}/${f}"`);
        // 図は明るい表示の色に固定する (CSS の変数と暗い表示の切り替えを残さない)
        const svg = fs.readFileSync(path.join(out, lang, f), 'utf8');
        expect(svg).not.toMatch(/var\(--|prefers-color-scheme/);
      }
      const text = html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<pre>[\s\S]*?<\/pre>/g, '');
      expect(text).not.toMatch(/\]\(|\*\*|```|^#{1,6} |^\|/m);
      expect(text).not.toContain('`');
    });
  }
});
