/**
 * fuzz-worker — ファジング (scripts/fuzz.mjs) と性質の試験 (scripts/check-properties.mjs) の子のプロセス。
 * 親 (scripts/fuzz-lib.mjs の WorkerPool) から IPC で仕事を受け、ビルドした組版のライブラリ (引数のディレクトリ) で組んで、結果を返す。
 *
 *   node --max-old-space-size=<MB> scripts/fuzz-worker.mjs <ビルドの場所>
 *
 * 仕事 (job): { target, data, ext?, files?, options?, render?, pdf?, want?, relayout? }
 *  - target・data・ext・files: 入力 (scripts/fuzz-input.mjs の fuzzInput が、組む文書と設定にする)
 *  - options: TypesetOptions に足すもの。pdf: PdfOptions に足すもの (date は固定する)。render: 真なら 1 ページ目を SVG と PNG にもする
 * 結果: { status ('ok'・'rejected'・'exception'・'stack'。分け方は fuzz-input.mjs の classifyError), ms, pages, warnings (数), error?: { name, code?, message, stack } }。
 *   性質の試験のために、job.want に 'pdf' があれば PDF (b64)、'tree' があればエリアツリーの文字列も返す
 * 書体は KUMIORI_FUZZ_FONT_DIR (無ければ .cache/fonts) から読み、ネットワークから取らない
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { classifyError, fuzzInput as input } from './fuzz-input.mjs';

const libDir = process.argv[2];
const lib = await import(pathToFileURL(path.join(libDir, 'index.js')).href);
const fontDir = process.env.KUMIORI_FUZZ_FONT_DIR || path.resolve(import.meta.dirname, '..', '.cache', 'fonts');

/** 置き場の既定の書体を読む (ネットワークは使わない) */
const loadFont = async (spec) => {
  const name = path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]);
  const f = path.join(fontDir, name);
  if (!fs.existsSync(f)) return undefined;
  const b = fs.readFileSync(f);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};

/** 組み直しの確かめ (job.relayout: { seed, edits })。差分の再組版と初めからの組版を比べ、違った版を返す */
async function relayout(job) {
  const { checkRelayout, editSequence } = await import('./relayout-check-lib.mjs');
  const { text, options } = input(job);
  const versions = editSequence(text, { seed: job.relayout.seed, edits: job.relayout.edits ?? 2, blockRate: 0.2, attrRate: 0.2, styleRate: options.kind === 'html' ? 0.3 : 0 });
  const r = await checkRelayout({ lib, setup: { loadFont }, options: { ...options, ...(job.options ?? {}) }, versions, pdf: job.pdf !== false });
  const diffs = r.versions.flatMap((v) => v.subjects.filter((s) => s.diff).map((s) => ({ index: v.index, label: v.label, edit: v.edit, diff: s.diff })));
  return { status: 'ok', versions: r.versions.length, diffs };
}

process.on('message', async ({ id, job }) => {
  const t0 = performance.now();
  let result;
  try {
    if (job.relayout) {
      result = await relayout(job);
      result.ms = Math.round(performance.now() - t0);
      process.send({ id, result });
      return;
    }
    const { text, options } = input(job);
    const r = await lib.typeset(text, { loadFont, ...options, ...(job.options ?? {}) });
    const out = { pages: r.areaTree.sheets.length, warnings: r.warnings.length };
    if (job.pdf !== false) {
      const pdf = await r.toPdf({ date: new Date('2026-01-01T00:00:00Z'), ...(job.pdfOptions ?? {}) });
      if (job.want?.includes('pdf')) out.pdf = Buffer.from(pdf).toString('base64');
    }
    if (job.want?.includes('tree')) out.tree = lib.serializeAreaTree(r.areaTree);
    // エリアツリーの字 (字の領域の文字を、木の順に。性質の試験で、組版で失われた字と、PDF に書かれなかった字を分ける)
    if (job.want?.includes('glyphs')) {
      const g = [];
      lib.walkAreaTree(r.areaTree, (a) => {
        if (a.type === 'glyph') g.push(a.text);
      });
      out.glyphs = g.join('');
    }
    if (job.render && out.pages) {
      await r.renderPageToSvg(0);
      await r.renderPageToPng(0, { dpi: 36 });
    }
    result = { status: 'ok', ...out };
  } catch (e) {
    result = classifyError(e, lib.isKumioriError);
  }
  result.ms = Math.round(performance.now() - t0);
  process.send({ id, result });
});
