#!/usr/bin/env node
/**
 * 構成のドキュメント (docs/architecture.md・docs/en/architecture.md と、その構成図の SVG) を Kumiori で組んで PDF にする。
 *   docs/architecture.md     → docs/architecture-out/kumiori-architecture.pdf
 *   docs/en/architecture.md  → docs/architecture-out/kumiori-architecture.en.pdf
 * Markdown を組版用の HTML (A4 横。表紙・柱・ノンブル。構成図は 1 つの図で 1 ページ) にして docs/architecture-out/ に書き、
 * Kumiori のコマンド (dist-cli) で組む。dist-cli が無ければ先に作る (npm run build:cli)。
 * フォントは Kumiori の既定のフォント (コマンドが、フォントのキャッシュか Google Fonts の配信元から読む)。
 * コマンドが警告を出したときは、エラーで終わる (読めない図・取得できないフォントを見逃さない)。
 * 表紙には、組んだ Kumiori のバージョン (package.json の version) と、コミット (短い番号) と、コミットの日付を書く
 * (同じコミットからは同じ表紙になる。git の無い所では、コミットと日付を書かない)。
 *
 * 構成図の SVG は、明るい表示と暗い表示を切り替える CSS (変数と prefers-color-scheme) を持つので、PDF には明るい表示の色に固定した写しを使う。
 * 変換できるのは、docs/architecture.md が使う Markdown の書き方 (見出し・段落・番号付きリスト・表・コードブロック・画像・インラインのコード・
 * リンク・強調) だけ。ほかの書き方を足したら、ここも合わせる (test/architecturePdf.test.ts が、Markdown の記号が HTML に残らないことを確認する)。
 *
 * 使い方: npm run docs:architecture
 *         node scripts/build-architecture-pdf.mjs --html-only [--out <ディレクトリ>]   HTML と SVG だけを作る (組まない。試験で使う)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const cli = path.join(root, 'dist-cli', 'cli.js');
const args = process.argv.slice(2);
const htmlOnly = args.includes('--html-only');
const outArg = args.indexOf('--out');
const out = outArg >= 0 ? path.resolve(args[outArg + 1]) : path.join(root, 'docs', 'architecture-out');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

/** コミットの短い番号と日付 (git の無い所では空) */
function commitInfo() {
  try {
    const [hash, date] = execFileSync('git', ['log', '-1', '--format=%h %cs'], { cwd: root, encoding: 'utf8' }).trim().split(' ');
    return { hash, date };
  } catch {
    return { hash: '', date: '' };
  }
}

const JOBS = [
  { lang: 'ja', md: 'docs/architecture.md', pdf: 'kumiori-architecture.pdf' },
  { lang: 'en', md: 'docs/en/architecture.md', pdf: 'kumiori-architecture.en.pdf' },
];

const TEXT = {
  ja: { title: 'Kumiori の構成', sub: '内部の仕組みと、ソースのファイルの役割', commit: 'コミット', sep: '・', figures: /^構成図$/ },
  en: { title: 'Kumiori Architecture', sub: 'How Kumiori works inside, and the role of each source file', commit: 'commit', sep: ' · ', figures: /^Architecture diagrams$/ },
};

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 行の中の書き方: リンク (文字だけを残す)・インラインのコード・強調 */
function inline(s) {
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
  return s
    .split(/(`[^`]+`)/)
    .map((p) => (p.length > 1 && p.startsWith('`') && p.endsWith('`') ? `<code>${esc(p.slice(1, -1))}</code>` : esc(p).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')))
    .join('');
}

/** 構成図の SVG を、明るい表示の色に固定して書く (CSS の変数を値に置き換え、暗い表示の @media を除く)。返すのは viewBox の幅と高さ */
export function printSvg(src) {
  const rootVars = /:root \{([^}]*)\}/.exec(src);
  if (!rootVars) throw new Error('構成図の SVG に :root の色の変数がありません');
  const vars = Object.fromEntries([...rootVars[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  let s = src.replace(/@media \(prefers-color-scheme: dark\) \{[^{}]*\{[^}]*\} \}/, '').replace(/:root \{[^}]*\}/, '');
  s = s.replace(/var\((--[\w-]+)\)/g, (all, v) => {
    if (!(v in vars)) throw new Error(`構成図の SVG の色の変数 ${v} がありません`);
    return vars[v];
  });
  const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(s);
  if (!vb) throw new Error('構成図の SVG に viewBox がありません');
  return { svg: s, W: Number(vb[1]), H: Number(vb[2]) };
}

/** Markdown を、組版用の HTML の本文にする。figure(alt, file) は画像の HTML を返す */
function mdToHtml(md, lang, figure) {
  const lines = md.split('\n');
  const html = [];
  let para = [];
  let sawH2 = false;
  let section = false;
  const flush = () => {
    // 最初の ## の前の段落は、表紙の副題と同じ前書きなので書かない
    if (para.length && sawH2) html.push(`<p>${inline(para.join(lang === 'ja' ? '' : ' '))}</p>`);
    para = [];
  };
  const close = () => {
    if (section) html.push('</section>');
    section = false;
  };
  let m;
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    if (l.startsWith('> ')) {
      // ほかの言語の版へのリンク
      i++;
    } else if (l.startsWith('```')) {
      flush();
      const buf = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) buf.push(lines[i]);
      html.push(`<pre>${esc(buf.join('\n'))}</pre>`);
      i++;
    } else if ((m = /^(#{1,3}) (.*)$/.exec(l))) {
      flush();
      const level = m[1].length;
      if (level === 2) {
        close();
        sawH2 = true;
        html.push(`<h2${TEXT[lang].figures.test(m[2]) ? ' class="figs"' : ''}>${inline(m[2])}</h2>`);
      } else if (level === 3) {
        close();
        html.push(`<section class="fig"><h3>${inline(m[2])}</h3>`);
        section = true;
      }
      // # (文書の題) は表紙に書く
      i++;
    } else if ((m = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(l))) {
      flush();
      html.push(figure(m[1], m[2]));
      i++;
    } else if (l.startsWith('|')) {
      flush();
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]);
      const cells = (r) => r.replace(/^\|\s*/, '').replace(/\s*\|\s*$/, '').split(/\s+\|\s+/);
      const th = cells(rows[0]).map((c) => `<th>${inline(c)}</th>`).join('');
      const tr = rows.slice(2).map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('');
      html.push(`<table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`);
    } else if (/^\d+\. /.test(l)) {
      flush();
      const items = [];
      while (i < lines.length && (m = /^\d+\. (.*)$/.exec(lines[i]))) {
        items.push(`<li>${inline(m[1])}</li>`);
        i++;
      }
      html.push(`<ol>${items.join('')}</ol>`);
    } else if (l.trim() === '') {
      flush();
      i++;
    } else {
      para.push(l.trim());
      i++;
    }
  }
  flush();
  close();
  return html.join('\n');
}

// A4 横 (297mm × 210mm)。版面の幅は 297 − 18 × 2 = 261mm
const CSS = (title) => `
@page { size: A4 landscape; margin: 14mm 18mm 16mm;
  @top-left { content: "${title}"; font-size: 8pt; color: #5a6476; }
  @top-right { content: string(chapter); font-size: 8pt; color: #5a6476; }
  @bottom-center { content: counter(page) " / " counter(pages); font-size: 8pt; color: #5a6476; } }
@page :first { @top-left { content: none } @top-right { content: none } @bottom-center { content: none } }
html { font-family: sans-serif; font-size: 9.5pt; line-height: 1.7; color: #1c2230; }
body { margin: 0; }
.cover { height: 170mm; display: flex; flex-direction: column; justify-content: center; border-left: 3mm solid #2c4c8a; padding-left: 12mm; }
.cover h1 { font-size: 30pt; line-height: 1.3; margin: 0 0 4mm; }
.cover p { text-indent: 0; }
.cover .sub { font-size: 13pt; color: #2c4c8a; margin: 0 0 10mm; }
.cover .meta { font-size: 9pt; color: #5a6476; margin: 0; }
h2 { font-size: 15pt; margin: 0 0 4mm; padding-bottom: 1.5mm; border-bottom: 0.6pt solid #b9c1cf; break-before: page; string-set: chapter content(); }
h2.figs { break-before: auto; margin-top: 8mm; }
h3 { font-size: 12.5pt; margin: 0 0 2mm; color: #2c4c8a; string-set: chapter content(); }
section.fig { break-before: page; }
figure { margin: 0 0 3mm; text-align: center; }
figure img { border: 0.5pt solid #d5dae3; }
p { margin: 0 0 2mm; text-align: justify; }
code { font-family: monospace; font-size: 0.9em; background: #e9edf4; padding: 0 1pt; }
pre { font-family: monospace; font-size: 9pt; line-height: 1.35; background: #f4f6f9; padding: 3mm 5mm; margin: 0 0 3mm; }
ol { margin: 0 0 3mm; padding-left: 6mm; }
table { border-collapse: collapse; width: 100%; font-size: 8pt; line-height: 1.5; margin-bottom: 4mm; }
th, td { border: 0.5pt solid #b9c1cf; padding: 1.2mm 2mm; vertical-align: top; text-align: left; }
th { background: #e3e9f5; }
td:first-child { width: 34%; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
`;

/** 1 つの言語の HTML と、図の SVG (明るい表示の色に固定したもの) を out に書く。返すのは HTML のパス */
function writeHtml(job, info) {
  const t = TEXT[job.lang];
  const mdFile = path.join(root, job.md);
  const dir = path.join(out, job.lang);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const figure = (alt, src) => {
    const file = path.basename(src);
    const { svg, W, H } = printSvg(fs.readFileSync(path.join(path.dirname(mdFile), src), 'utf8'));
    fs.writeFileSync(path.join(dir, file), svg);
    // 版面の幅 (261mm) と、見出しと説明の文を残した高さ (118mm) に入る大きさ。原寸 (1px = 0.75pt) より大きくしない
    const k = Math.min(0.75, (261 * 72) / 25.4 / W, (118 * 72) / 25.4 / H);
    return `<figure><img src="${job.lang}/${file}" alt="${esc(alt)}" style="width:${(W * k).toFixed(1)}pt;height:${(H * k).toFixed(1)}pt"></figure>`;
  };
  const body = mdToHtml(fs.readFileSync(mdFile, 'utf8'), job.lang, figure);
  const meta = [`Kumiori ${version}`, info.hash && `${t.commit} ${info.hash}`, info.date].filter(Boolean).join(t.sep);
  const html = `<!doctype html>
<html lang="${job.lang}"><head><meta charset="utf-8"><title>${esc(t.title)}</title><style>${CSS(t.title)}</style></head>
<body>
<div class="cover"><h1>${esc(t.title)}</h1><p class="sub">${esc(t.sub)}</p><p class="meta">${esc(meta)}</p></div>
${body}
</body></html>
`;
  const file = path.join(out, `architecture.${job.lang}.html`);
  fs.writeFileSync(file, html);
  return file;
}

const info = commitInfo();
fs.mkdirSync(out, { recursive: true });
const pages = JOBS.map((j) => [j, writeHtml(j, info)]);
if (htmlOnly) {
  console.log(`HTML を ${path.relative(root, out) || '.'} に書きました`);
} else {
  if (!fs.existsSync(cli)) execFileSync('npm', ['run', 'build:cli'], { cwd: root, stdio: 'inherit' });
  for (const [j, html] of pages) {
    const pdf = path.join(out, j.pdf);
    // コマンドの報告 (ページ数と、あれば診断) をそのまま出し、警告かエラーの診断 (「警告 [名前]」「エラー [名前]」の行) があればエラーにする
    const r = spawnSync(process.execPath, [cli, html, '-o', pdf, '--lang', j.lang], { cwd: root, encoding: 'utf8' });
    process.stdout.write(r.stdout);
    process.stderr.write(r.stderr);
    if (r.status !== 0) throw new Error(`${j.md}: 組めませんでした`);
    if (/^\s*(警告|エラー|warning|error) \[/m.test(r.stderr)) throw new Error(`${j.md}: 警告かエラーが出ました`);
  }
}
