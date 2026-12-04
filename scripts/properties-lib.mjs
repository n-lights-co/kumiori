/**
 * properties-lib — 組版の性質の試験 (メタモルフィックテスト) の部品。答えを用意せずに、どんな入力でも守るべき性質を確かめる。
 * scripts/check-properties.mjs (多くの文書。npm run ci:local の properties のジョブ) と test/properties.test.ts (少しの文書。npm test) で使う。
 * 文書は scripts/docgen.mjs の生成器で作る。
 *
 * 性質:
 *  - text: 本文の字が、ページで分けても失われず、順も変わらない。PDF から Poppler の pdftotext -raw (中身の流れの順) で取り出した字と、
 *    文書の字 (docgen の textOf) を、空白を除いて比べる。取り出した字に足された字 (リストの番号・柱・ページ番号・生成した内容) は許すので、
 *    文書の字が、取り出した字の部分列になっていることを確かめる (順を見ない形 (mixed) では、字ごとの数だけを確かめる)
 *  - bytes: 同じ入力なら、並べて組んでも、何度組んでも、同じバイト列の PDF になる (日付は固定する)
 *  - relayout: 差分の再組版 (createTypesetter の使い回し) と、初めからの組版が同じ (scripts/relayout-check-lib.mjs)
 *  - pdfua: PDF/UA-1 で組んだ PDF が、veraPDF の PDF/UA-1 の規則をどれも落とさない (許す規則は、理由と一緒に ALLOWED_UA_RULES に書く)
 *  - boxes: エリアツリーの箱の幅・高さが負でない。字 (pdftotext -bbox の語の箱) がページの外に出ない (順の形 (flow) の文書だけ。
 *    flow の文書は、ページより広い語・溢れの指定を作らないので、字がページの外に出れば、組版の誤り)
 */
import { spawnSync } from 'node:child_process';

/**
 * PDF/UA-1 の検査で落ちてよい規則 (規則 → 理由)。生成した文書は、題・言語・画像の代わりの文を書くので、どの規則も落ちないはず。
 * 落ちる理由が Kumiori の外 (veraPDF の検査の仕方) にあるものだけを足す
 */
export const ALLOWED_UA_RULES = {};

/**
 * 空白を除き、NFC にした字 (比べる形)。欧文の合字の文字 (U+FB00〜U+FB06。エリアツリーの合字の字形の領域の字) と、数学用の英数字
 * (U+1D400〜U+1D7FF。数式の mi の斜体の字。MathML Core §3.2.1.1) は、元の字に戻す
 */
export const normalizeText = (s) =>
  s
    .replace(/[\uFB00-\uFB06]|[\u{1D400}-\u{1D7FF}]/gu, (c) => c.normalize('NFKC'))
    .normalize('NFC')
    .replace(/[\s\u00ad\u200b]+/g, '');

/** PDF から字を取り出す (pdftotext -raw。中身の流れの順)。Poppler が無ければ undefined */
export function pdfText(file) {
  const r = spawnSync('pdftotext', ['-raw', '-enc', 'UTF-8', file, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.error) return undefined;
  return r.stdout;
}

/** pdftotext -bbox の、ページごとの大きさと語の箱 ([{ width, height, words: [{ x0, y0, x1, y1, text }] }]) */
export function pdfWordBoxes(file) {
  const r = spawnSync('pdftotext', ['-bbox', '-enc', 'UTF-8', file, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.error) return undefined;
  const pages = [];
  for (const m of r.stdout.matchAll(/<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/g)) {
    const words = [...m[3].matchAll(/<word xMin="(-?[\d.]+)" yMin="(-?[\d.]+)" xMax="(-?[\d.]+)" yMax="(-?[\d.]+)">([^<]*)<\/word>/g)].map((w) => ({ x0: +w[1], y0: +w[2], x1: +w[3], y1: +w[4], text: w[5] }));
    pages.push({ width: +m[1], height: +m[2], words });
  }
  return pages;
}

/** 字の前後 (問題の場所を示す) */
const around = (s, i, n = 12) => `${s.slice(Math.max(0, i - n), i)}【${s.slice(i, i + 1)}】${s.slice(i + 1, i + 1 + n)}`;

/**
 * 文書の字 (expected) が、PDF から取り出した字 (got) に、保たれているか。order が真なら部分列か (順も見る)、偽なら字ごとの数か。
 * 問題の文の並びを返す (無ければ空)
 */
export function compareText(expected, got, { order = true } = {}) {
  const e = [...normalizeText(expected)];
  const g = [...normalizeText(got)];
  const problems = [];
  // 字ごとの数
  const count = new Map();
  for (const c of g) count.set(c, (count.get(c) ?? 0) + 1);
  const missing = new Map();
  for (const c of e) {
    const n = count.get(c) ?? 0;
    if (n > 0) count.set(c, n - 1);
    else missing.set(c, (missing.get(c) ?? 0) + 1);
  }
  if (missing.size)
    problems.push(
      `PDF に無い字 ${[...missing.values()].reduce((a, b) => a + b, 0)} 字: ${[...missing]
        .slice(0, 12)
        .map(([c, n]) => `${c} (U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')})×${n}`)
        .join('・')}`,
    );
  if (order && !missing.size) {
    // 部分列か (前から貪欲に合わせる)
    let j = 0;
    for (let i = 0; i < e.length; i++) {
      while (j < g.length && g[j] !== e[i]) j++;
      if (j >= g.length) {
        const es = e.join('');
        problems.push(`字の順が違う: 文書の ${i} 字目 ${around(es, i)} が、PDF でそれより前の字の後に無い`);
        break;
      }
      j++;
    }
  }
  return problems;
}

/** ページの外に出た語 (tol pt の外)。pages は pdfWordBoxes の結果 */
export function wordsOutsidePage(pages, tol = 0.5) {
  const out = [];
  pages.forEach((p, i) => {
    for (const w of p.words) if (w.x0 < -tol || w.y0 < -tol || w.x1 > p.width + tol || w.y1 > p.height + tol) out.push(`${i + 1} ページ目の語「${w.text}」がページの外 ([${w.x0}, ${w.y0}, ${w.x1}, ${w.y1}]・ページ ${p.width}×${p.height})`);
  });
  return out;
}

/** エリアツリー (serializeAreaTree の文字列) の、幅・高さの負の箱 */
export function negativeBoxes(treeJson, eps = 1e-6) {
  const out = [];
  const walk = (n, where) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      n.forEach((c, i) => walk(c, `${where}[${i}]`));
      return;
    }
    if (typeof n.type === 'string') {
      for (const k of ['width', 'height']) if (typeof n[k] === 'number' && n[k] < -eps) out.push(`${where} (${n.type}) の ${k} が負 (${n[k]})`);
      if (typeof n.width === 'number' && !Number.isFinite(n.width)) out.push(`${where} (${n.type}) の width が有限でない (${n.width})`);
      if (typeof n.height === 'number' && !Number.isFinite(n.height)) out.push(`${where} (${n.type}) の height が有限でない (${n.height})`);
    }
    for (const [k, v] of Object.entries(n)) if (v && typeof v === 'object') walk(v, `${where}.${k}`);
  };
  const tree = typeof treeJson === 'string' ? JSON.parse(treeJson) : treeJson;
  walk(tree.sheets ?? tree, 'sheets');
  return out.slice(0, 20);
}

/** 2 つのバイト列の最初に違う所 (同じなら undefined) */
export function firstDifference(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return `${i} バイト目から違う (大きさ ${a.length}・${b.length})`;
  return a.length === b.length ? undefined : `大きさが違う (${a.length}・${b.length})`;
}
