#!/usr/bin/env node
/**
 * pdfx-preflight-set — PDF/X の出力を、利用者の手元のプリフライト (Acrobat Pro など) と出力プレビューで確かめるための PDF の一式を作る。
 * Kumiori は書き出した PDF/X を読み直して要件を確かめるが (src/pdfxVerify.ts)、自前の検査なので、外の道具でも確かめる
 * (docs/development.md の「PDF/X の出力をプリフライトで確かめる」)。
 *
 * 確かめの文書 samples/check/pdfx/pdfx-check.html (自作。RGB の色と画像・灰色・小さい黒の文字と細い線・透明・特色・リンク・ボックス) を、
 * PDF/X-1a:2001・PDF/X-1a:2003・PDF/X-3:2003・PDF/X-4 で、トンボと塗り足し (--print) を付けて組み、
 * 出力の場所に PDF と、組んだときの診断 (*.log) と、確かめる項目の一覧 (CHECKLIST.md) を書く。
 *
 * 使い方 (リポジトリの直下で):
 *   node scripts/pdfx-preflight-set.mjs [--out <dir>] [--output-profile <ICC>] [--output-condition <名前>] [--no-build]
 *  - --out: 書く場所 (既定 .cache/pdfx-preflight)。前の中身は消さずに上書きする
 *  - --output-profile: 出力の CMYK の ICC プロファイル (印刷所の指定するもの。Japan Color 2001 Coated など)。X-3・X-4 に埋め込み、
 *    RGB の色・画像をこの表で CMYK にする。X-1a には渡さない (印刷条件の登録名 JC200103 で組む)。
 *    渡さなければ、試験に使う小さな CMYK のプロファイル (test/iccTestProfile.ts。実際の印刷条件の色ではない) を作って使う
 *    (形の確かめにはなるが、色の確かめには実際のプロファイルを渡す)
 *  - --output-condition: 印刷条件の名前 (X-3・X-4。--output-profile と一緒に。ICC のレジストリの名前なら RegistryName も書く)
 *  - --no-build: コマンドのビルド (dist-cli) を作り直さない (無ければ作る)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docDir = path.join(root, 'samples', 'check', 'pdfx');
const args = { out: path.join(root, '.cache', 'pdfx-preflight'), profile: undefined, condition: undefined, build: true };
function usage(m) {
  if (m) console.error(m);
  console.error('使い方: node scripts/pdfx-preflight-set.mjs [--out <dir>] [--output-profile <ICC>] [--output-condition <名前>] [--no-build]');
  process.exit(2);
}
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const v = () => {
    const x = process.argv[++i];
    if (x === undefined) usage(`${a} の値がありません`);
    return x;
  };
  if (a === '--out') args.out = path.resolve(v());
  else if (a === '--output-profile') args.profile = path.resolve(v());
  else if (a === '--output-condition') args.condition = v();
  else if (a === '--no-build') args.build = false;
  else if (a === '-h' || a === '--help') usage();
  else usage(`知らないオプション: ${a}`);
}
if (args.condition !== undefined && !args.profile) usage('--output-condition は --output-profile と一緒に使います');
if (args.profile && !fs.existsSync(args.profile)) usage(`ICC プロファイルがありません: ${args.profile}`);
fs.mkdirSync(args.out, { recursive: true });

// ── コマンドのビルド (npm run build:cli と同じ)
const cli = path.join(root, 'dist-cli', 'cli.js');
if (args.build || !fs.existsSync(cli)) {
  const r = spawnSync('npm', ['run', '--silent', 'build:cli'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(1);
}

// ── 出力の ICC プロファイル (渡されなければ、試験に使う小さなプロファイルを作る)
let profile = args.profile;
if (!profile) {
  const buildDir = path.join(root, '.cache', 'pdfx-preflight-build');
  const { build } = await import('vite');
  await build({
    configFile: false,
    root,
    logLevel: 'error',
    publicDir: false,
    build: { outDir: buildDir, emptyOutDir: true, minify: false, sourcemap: false, ssr: true, rolldownOptions: { input: { icc: 'test/iccTestProfile.ts' }, output: { entryFileNames: '[name].js' } } },
  });
  const { testIccProfile } = await import(pathToFileURL(path.join(buildDir, 'icc.js')).href);
  profile = path.join(args.out, 'kumiori-test-cmyk.icc');
  fs.writeFileSync(profile, testIccProfile());
}

// ── 組む
const VERSIONS = [
  { v: 'x1a', name: 'PDF/X-1a:2001', file: 'check-x1a-2001.pdf', profile: false },
  { v: 'x1a:2003', name: 'PDF/X-1a:2003', file: 'check-x1a-2003.pdf', profile: false },
  { v: 'x3', name: 'PDF/X-3:2003', file: 'check-x3.pdf', profile: true },
  { v: 'x4', name: 'PDF/X-4', file: 'check-x4.pdf', profile: true },
];
const results = [];
for (const x of VERSIONS) {
  const out = path.join(args.out, x.file);
  const cmd = ['pdfx-check.html', '-o', out, '--style', 'ah', '--spot-colors', 'spot-colors.json', '--print', '--pdfx', x.v, '--verbose', '--lang', 'ja'];
  if (x.profile) cmd.push('--output-profile', profile, ...(args.condition !== undefined ? ['--output-condition', args.condition] : []));
  const r = spawnSync(process.execPath, [cli, ...cmd], { cwd: docDir, encoding: 'utf8' });
  const log = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  fs.writeFileSync(out.replace(/\.pdf$/, '.log'), log);
  const ok = r.status === 0 && fs.existsSync(out);
  // Poppler の pdfinfo があれば、PDF/X と読むかも見る (無ければ飛ばす)
  const info = spawnSync('pdfinfo', [out], { encoding: 'utf8' });
  const pdfx = info.status === 0 ? (/^PDF subtype:\s*(.*)$/m.exec(info.stdout)?.[1] ?? '(PDF/X と読まない)') : undefined;
  results.push({ ...x, ok, pdfx, warnings: log.split('\n').filter((l) => /^\s+警告 /.test(l)).map((l) => l.trim()) });
  console.log(`${ok ? '組んだ' : '組めない'}: ${x.file} (${x.name})${pdfx ? ` pdfinfo: ${pdfx}` : ''}`);
  if (!ok) console.log(log);
}

// ── 確かめる項目の一覧
/** Markdown の表のセルに入れる文: \ を先に逃がしてから | を逃がす (逆にすると、文の中の \| が表の区切りに戻る) */
const mdCell = (s) => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
const rel = (p) => path.relative(args.out, p) || '.';
const lines = [
  '# PDF/X の出力のプリフライトの一式',
  '',
  `作った日時: ${new Date().toISOString()}。Kumiori のコミット: ${spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim() || '(不明)'}`,
  `文書: samples/check/pdfx/pdfx-check.html (--style ah --spot-colors spot-colors.json --print)。`,
  `X-3・X-4 の出力の ICC プロファイル: ${args.profile ? rel(args.profile) : `${rel(profile)} (試験に使う小さなプロファイル。実際の印刷条件の色ではない。色は確かめず、形だけを見る)`}${args.condition !== undefined ? `、印刷条件の名前: ${args.condition}` : ''}。X-1a は印刷条件の登録名 JC200103 で組んだ。`,
  '',
  '| ファイル | 規格 | 組めたか | pdfinfo の PDF subtype | 警告 |',
  '| --- | --- | --- | --- | --- |',
  ...results.map((r) => `| ${r.file} | ${r.name} | ${r.ok ? '○' : '×'} | ${r.pdfx ?? '(pdfinfo が無い)'} | ${r.warnings.length ? r.warnings.map(mdCell).join('<br>') : 'なし'} |`),
  '',
  '組んだときの診断は、PDF と同じ名前の .log にある。',
  '',
  '## 1. プリフライト (Acrobat Pro)',
  '',
  'PDF ごとに、その規格の準拠を確かめるプロファイル (PDF/X-1a:2001・PDF/X-1a:2003・PDF/X-3:2003・PDF/X-4 の「準拠を確認」の類) で解析し、',
  'エラーと警告の一覧を、レポート (PDF か XML) にして返す。修正 (フィックスアップ) は掛けない (Kumiori の出力そのものを見るため)。',
  'エラーがあれば、項目の名前と、指している所 (ページ・オブジェクト) を書き留める。',
  '',
  '## 2. 出力プレビュー (Acrobat Pro)',
  '',
  'シミュレーションのプロファイルを、X-3・X-4 では埋め込んだ出力インテント、X-1a では Japan Color 2001 Coated にして、版を 1 つずつ見る。',
  '',
  '| 節 | 見る所 |',
  '| --- | --- |',
  '| 1. RGB の色 | 版は C・M・Y・K (と特色) だけ。RGB の色空間が残らない (オブジェクトのインスペクターで色空間を見る) |',
  '| 2. 灰色 | K の版だけに出る (C・M・Y の版で見えない) |',
  '| 3. 黒の小さい文字と細い線 | オーバープリントのシミュレーションを入れると、10pt・7pt の文字と 0.25pt・1pt の線・表の罫線の下の黄色が抜けない。14pt の文字と 3pt の線の下は抜ける |',
  '| 4. 透明 | X-4 は透明のまま。X-1a・X-3 は透明が無く (透明の分割・統合のプレビューで、透明のある所が無い)、見た目が X-4 と合う |',
  '| 5. 特色 | 「Kumiori Check Orange」の版がある。濃度 100%・50%。3 つ目の重なりの所 (X-1a・X-3 では画像) でも、特色の版に出る |',
  '| 6. RGB の画像 | 画像は CMYK (X-3 は CMYK か ICCBased の CMYK)。解像度は約 300ppi |',
  '| 7. リンクとしおり | ページの中にリンクが無い。しおりは見出しのとおりにあり、動作 (Action) が無い |',
  '| 8. ボックス | 仕上がり (TrimBox) は A4、裁ち落とし (BleedBox) は 3mm 外。ArtBox が無い |',
  '',
  '## 3. 見る道具の確かめ (Ghent PDF Output Suite 5.0)',
  '',
  'Ghent Workgroup の Ghent PDF Output Suite 5.0 (https://gwg.org/resources/ghent-pdf-output-suite/) のパッチを、上と同じ Acrobat の出力プレビュー (と、使うなら印刷所の RIP) で開き、',
  'パッチの説明どおりに表示されるか (透明・オーバープリント・特色・ICC の扱い) を先に確かめる。そこで正しく出ない項目は、上の 2 の判断に使わない。',
  'パッチは他の人の著作物なので、手元に置くだけにし、リポジトリには入れない。',
  '',
];
fs.writeFileSync(path.join(args.out, 'CHECKLIST.md'), lines.join('\n'));
console.log(`書いた: ${path.join(args.out, 'CHECKLIST.md')}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
