/**
 * ci-local — CI (.github/workflows/ci.yml) のジョブと、GitHub Pages (.github/workflows/pages.yml) の画面のビルドと同じ手順を、手元で走らせる。
 *
 * 使い方 (リポジトリの直下で):
 *   node scripts/ci-local.mjs                     (npm run ci:local と同じ。build・pages・e2e・relayout・compare・pdf・properties・layout-fuzz のジョブ。node-min は Node の下限に切り替えて、下のように別に走らせる。fuzz は --job fuzz で)
 *   node scripts/ci-local.mjs --job node-min      (Node の下限のジョブ。Node 22.12.x で走らせる)
 *   node scripts/ci-local.mjs --job build --job e2e --no-install --worktree
 *
 *  - --job <名前> (何度でも): 走らせるジョブ (build・pages・node-min・e2e・relayout・compare・pdf・properties・layout-fuzz・fuzz)。無ければ node-min と fuzz のほかの全部。
 *    node-min は、動かせる Node の下限 (package.json の engines) で確かめるジョブなので、Node 22.12.x で走らせたときだけ動く
 *    (このスクリプトは Node を切り替えない。nvm などで切り替えてから走らせる)。
 *    pages は、pages.yml の build のジョブと同じく、アセットの土台 (base) をリポジトリ名にして画面を作る (下の pagesBase)。
 *    続けて、API の説明書を画面の下の api/ に作る (npm run docs:api。TypeDoc を tools/api-docs に入れる npm ci も、そのスクリプトがする)。
 *    出力は一時の場所に出して、終われば消す (build のジョブの dist/ と混ざらず、dist/ も変えない)
 *    relayout は、組み直しの再利用の確かめ (createTypesetter の使い回しと前の組版と繋ぐ所: scripts/check-relayout.mjs、続きから組む作りと遅く戻る試し:
 *    scripts/check-resume.mjs) を、リポジトリの文書の全部 (群 conformance・examples・samples・generated) で走らせる。
 *    compare は、意図した変化の一覧 (test/intended-changes.json) を空にしたコミットと組み比べ (scripts/compare-base.mjs --intended)、
 *    一覧に無い文書・ページの変化があれば落とす (リポジトリの文書の全部。git の履歴と poppler が要る)。
 *    pdf は、リポジトリの文書 (群 conformance・examples・samples) を PDF/UA-1・PDF/A・PDF/X で組み、出来た PDF を qpdf --check・Poppler・veraPDF で検査する
 *    (scripts/check-pdfs.mjs。veraPDF の落ちた規則は test/pdf-checks.json の基準と比べる。qpdf・poppler・Java が要る。veraPDF は .cache/verapdf に無ければ取る)。
 *    properties は、生成した文書で組版の性質を確かめる (scripts/check-properties.mjs。字の保存と順・同じバイト列・差分の再組版の一致・PDF/UA・箱の大きさ)。
 *    layout-fuzz は、文法から作った文書で Chromium と箱の位置を比べる (scripts/layout-chromium-fuzz.mjs。KUMIORI_CHROMIUM の Chromium)。
 *    どちらも、既知の失敗の基準 (test/properties-known.json・test/layout-chromium-fuzz-known.json) に無い失敗で落ちる。
 *    fuzz は、ファジングを決めた時間 (既定 1800 秒。環境変数 KUMIORI_FUZZ_SECONDS で変えられる) 走らせる (scripts/fuzz.mjs)。時間がかかるので、既定の並びに入れず、--job fuzz で走らせる。
 *    この 3 つの出力 (落ちたときに縮めた入力) は、このリポジトリの .cache/ci-local/<ジョブ> に置く
 *  - --no-install: 初めの npm ci (package-lock.json のとおりに依存を入れ直す) をしない
 *  - --worktree: いまのコミット (HEAD) を一時的な場所に取り出して (git worktree)、そこで走らせる。CI と同じく、コミットした中身だけを試す
 *    (まだコミットしていない変更・前のビルドの出力 (dist-*) が混ざらない)。終われば取り出した場所を消す。
 *    テストの書体・Unicode の適合試験・e2e の書体・veraPDF の置き場は、このリポジトリの .cache を使う (取り直さない)
 *
 * ジョブの手順は ci.yml・pages.yml と同じ (actions/checkout・setup-node・cache・upload-pages-artifact・Pages への配置は、手元に当たるものが無いので除く。
 * properties・layout-fuzz・fuzz のジョブは ci.yml に無い)。
 * ci.yml・pages.yml を変えたら、下の JOBS も合わせる。1 つのジョブの中では、失敗した手順で止め、次のジョブへ進む (CI のジョブは互いに別に動くため)。
 * e2e の Chromium は入れない (CI の npx playwright install --with-deps chromium に当たる)。初めは npx playwright install chromium を走らせるか、
 * KUMIORI_CHROMIUM で入っている Chromium を指す (scripts/chromium.mjs)
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { memoryLimitBytes } from './doc-sources.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shellArg } from './shellArg.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/**
 * npm の呼び方。npm run ci:local で走らせたときは、npm が子のプロセスに渡す npm_execpath (npm の本体 npm-cli.js) を、
 * いま動いている Node (process.execPath) で直に動かす (node <npm-cli.js> run build のように、shell を通さない)。
 * OS によらず同じ呼び方になり、Windows でも npm.cmd (バッチファイル) を動かさないので shell が要らず、引数を囲まずにそのまま渡せる
 * (Node 24 からの、shell: true に引数の並びを渡す呼び方の非推奨 (DEP0190) にも当たらない)。npm がこのスクリプトと同じ Node で動くので、
 * node-min のジョブで PATH の先頭に Node の下限を置いたときも、途中で別の版の Node に替わらない。
 * node scripts/ci-local.mjs で直に走らせたとき (npm_execpath が無い) と、npm でない道具 (yarn・pnpm) から走らせたときは、PATH の npm を呼ぶ:
 * Windows の npm は npm.cmd で、Node は .cmd・.bat を shell なしで動かすのを拒む (CVE-2024-27980 への対応) ので shell を通し、
 * 引数は shellArg で囲む (一時の場所のパスに空白が入ることがある。囲み方は scripts/shellArg.mjs)
 */
const npmCli = process.env.npm_execpath && /(?:^|[\\/])npm-cli\.[cm]?js$/.test(process.env.npm_execpath) ? process.env.npm_execpath : undefined;
const npm = (args, opts) =>
  npmCli
    ? spawnSync(process.execPath, [npmCli, ...args], opts)
    : spawnSync('npm', args.map((a) => shellArg(a)), { ...opts, shell: process.platform === 'win32' });

/**
 * pages.yml の Build と同じ土台 (base)。pages.yml は github.event.repository.name (動いたリポジトリの名前) から
 * /<リポジトリ名>/ を作る (<アカウント>.github.io という名前のリポジトリなら /)。
 * 手元にはそれに当たるものが無いので、package.json の repository.url (無ければ homepage) の GitHub のリポジトリ名から作る。
 * 画面が実際に置かれるのは公開のリポジトリ (kumiori) の Pages で、package.json はそのリポジトリを指しているため
 * (開発用のリポジトリの名前や、取り出した場所のディレクトリの名前は、置かれる URL と関わりが無い)
 */
function pagesBase(dir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const urls = [typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url, pkg.homepage];
  for (const u of urls) {
    const m = typeof u === 'string' && /github\.com[/:][^/]+\/([^/#?]+?)(?:\.git)?(?:[/#?]|$)/.exec(u);
    if (m) return m[1].endsWith('.github.io') ? '/' : `/${m[1]}/`;
  }
  throw new Error('package.json の repository.url・homepage から GitHub のリポジトリ名が取れません');
}

/** pages のジョブの出力の場所 (一時の場所。ジョブを走らせるときに作り、終われば消す) */
let pagesOut;

/**
 * pages のジョブで作った index.html の、アセットの参照 (src・href) のうち、絶対のパス (/ で始まるもの) が土台で始まることを確かめる
 * (土台が効いていない・絶対の /assets/… で書いたものが残っている、という誤りを見つける)。
 * 相対の参照 (画面から API の説明書へのリンクの api/ など) は、置いた場所 (土台) から解決されるので確かめない。
 * 確かめるのは index.html の参照だけで、JS の中で組み立てるパス (分かれたチャンク・worker・fetch で読むファイル) は確かめない
 */
function checkPagesBase(base) {
  const html = fs.readFileSync(path.join(pagesOut, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]).filter((r) => r.startsWith('/') && !r.startsWith('//'));
  const bad = refs.filter((r) => !r.startsWith(base));
  if (bad.length) console.error(`土台 ${base} で始まらない参照: ${bad.join(' ')}`);
  if (!refs.some((r) => r.startsWith(`${base}assets/`))) {
    console.error(`${base}assets/ を指す参照がありません`);
    return false;
  }
  console.log(`index.html の絶対のパスの参照 ${refs.length} 個は、どれも ${base} で始まる`);
  return !bad.length;
}

/**
 * pages のジョブで作った API の説明書 (api/) に、一覧の頁 (index.html) と、主な API (typeset・TypesetOptions) の頁があることを確かめる
 */
function checkApiDocs() {
  const need = ['index.html', 'functions/kumiori.typeset.html', 'interfaces/kumiori.TypesetOptions.html'];
  const missing = need.filter((f) => !fs.existsSync(path.join(pagesOut, 'api', f)));
  if (missing.length) {
    console.error(`API の説明書に無い頁: ${missing.join(' ')}`);
    return false;
  }
  console.log(`API の説明書の頁 ${need.join('・')} がある`);
  return true;
}

/**
 * 組み直しの再利用の確かめと組み比べで、同時に組む数。CPU の数と、メモリ 5GB に 1 つの小さい方
 * (check-relayout.mjs は、1 つのプロセスで基準と比べる対象の組版を並べて持つので、大きな文書 (対応仕様説明書の HTML) で 4GB ほどになる)
 */
const cpus = String(Math.max(1, Math.min(os.availableParallelism?.() ?? os.cpus().length, Math.floor(memoryLimitBytes() / 5 / 2 ** 30))));
/**
 * 組み直しの再利用の確かめ (check-relayout.mjs・check-resume.mjs) で同時に組む数は、CPU の数。check-relayout.mjs が、同時に組む文書のメモリの見積もりの合計を
 * 機械のメモリの 8 割までに抑える (重い文書を重ねない。scripts/doc-sources.mjs の docMemoryGB) ので、メモリで数を減らさない
 */
const relayoutJobs = String(Math.max(1, os.availableParallelism?.() ?? os.cpus().length));
/** リポジトリの文書の群 (scripts/check-relayout.mjs・compare-base.mjs の --only) */
const REPO_GROUPS = 'conformance,examples,samples,generated';
/** 出来た PDF の検査をするリポジトリの文書の群 (scripts/check-pdfs.mjs の --only) */
const PDF_GROUPS = 'conformance,examples,samples';
/** 組み直しの再利用の確かめの 3 つの手順 (群と、足す引数) */
const relayoutSteps = (groups, extra = () => []) => [
  // createTypesetter の使い回しと、前の組版と繋ぐ所の確かめ (種を決めた乱数の所で直しながら組む)
  { label: `check-relayout (reuse・splice-verify。${groups})`, node: () => ['scripts/check-relayout.mjs', '--only', groups, '--subjects', 'reuse,splice-verify', '--jobs', relayoutJobs, ...extra()] },
  // 続きから組む作り (境目のすべてで 1 ページ先まで組んでから戻る)
  { label: `check-resume (resume。${groups})`, node: () => ['scripts/check-resume.mjs', '--only', groups, '--jobs', relayoutJobs, '--no-build', ...extra()] },
  // 遅く戻る試し (page-sequence を終わりまで組んだ後、前の境目から終わりまで組み直す)
  { label: `check-resume --late 4 (resume-late。${groups})`, node: () => ['scripts/check-resume.mjs', '--late', '4', '--only', groups, '--jobs', relayoutJobs, '--no-build', ...extra()] },
];
/** 組み比べの手順 (意図した変化の一覧と照らす。出力は一時の場所に出して、終われば消す) */
const compareStep = (groups, extra = () => []) => ({
  label: `compare-base --intended (${groups})`,
  node: () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'kumiori-ci-compare-'));
    compareOuts.push(out);
    return ['scripts/compare-base.mjs', '--intended', '--only', groups, '--jobs', cpus, '--out', out, ...extra()];
  },
});

/** 出来た PDF の検査の手順 (scripts/check-pdfs.mjs。PDF/UA-1・PDF/A・PDF/X で組み、qpdf・Poppler・veraPDF で検査する) */
const pdfCheckStep = (groups, extra = () => []) => ({ label: `check-pdfs (${groups})`, node: () => ['scripts/check-pdfs.mjs', '--only', groups, '--jobs', cpus, ...extra()] });

/** compare のジョブの組み比べの出力の場所 (一時の場所。終われば消す) */
const compareOuts = [];
/**
 * properties・layout-fuzz・fuzz のジョブの出力の場所。落ちたときに縮めた入力を見られるように、このリポジトリの .cache/ci-local/<ジョブ> に置く
 * (--worktree でも、取り出した場所でなく、このリポジトリに置く。走らせるたびに書き直す)
 */
const tmpOut = (job) => path.join(root, '.cache', 'ci-local', job);

/**
 * ci.yml・pages.yml のジョブ (npm ci の後の手順)。
 * 手順は npm の引数の配列か、それを返す関数 (走らせる場所 dir を受け取る)、または { label, fn } (このスクリプトの中で確かめるもの。真を返せば通った)、
 * { label, node } (node の引数の並びを返す関数。いまの Node で、走らせる場所のスクリプトを動かす)。
 */
const JOBS = {
  // Node 22。画面・ライブラリ・ブラウザ用の 1 ファイルを作り、単体テスト (中で Node のコマンドも作る) を走らせる
  build: [['run', 'build'], ['run', 'build:lib'], ['run', 'build:browser'], ['test']],
  // pages.yml の build のジョブ。土台をリポジトリ名にした画面のビルド (npx vite build --base=… に当たる) と、その土台が効いていることの確かめ、
  // API の説明書のビルド
  pages: [
    (dir) => {
      pagesOut = fs.mkdtempSync(path.join(os.tmpdir(), 'kumiori-ci-pages-'));
      return ['exec', '--', 'vite', 'build', `--base=${pagesBase(dir)}`, '--outDir', pagesOut, '--emptyOutDir'];
    },
    { label: '土台の確かめ (index.html のアセットの参照)', fn: (dir) => checkPagesBase(pagesBase(dir)) },
    // pages.yml の API docs。API の説明書を、画面の下の api/ に作る
    () => ['run', 'docs:api', '--', '--out', path.join(pagesOut, 'api')],
    { label: 'API の説明書の確かめ (api/index.html)', fn: () => checkApiDocs() },
  ],
  // Node の下限 (22.12.0)。型の検査と単体テスト (require('kumiori') の確かめは dist-lib を読む)
  'node-min': [['run', 'typecheck'], ['run', 'build:lib'], ['run', 'build:browser'], ['test']],
  // ブラウザでの結合テスト (dist-browser も読んで試す)
  e2e: [['run', 'build:browser'], ['run', 'e2e']],
  // 組み直しの再利用の確かめ (リポジトリの文書の全部)。速い組は npm test (test/relayoutAlways.test.ts など) に入っている
  relayout: relayoutSteps(REPO_GROUPS),
  // 意図した変化の一覧と照らす組み比べ (リポジトリの文書の全部)
  compare: [compareStep(REPO_GROUPS)],
  // 出来た PDF の検査 (リポジトリの文書。対応仕様説明書・examples・samples)。軽い組は npm test (test/pdfChecks.test.ts) に入っている
  pdf: [pdfCheckStep(PDF_GROUPS)],
  // 組版の性質の試験 (生成した文書で、字の保存と順・同じバイト列・差分の再組版の一致・PDF/UA・箱の大きさ)。少しの文書の組は npm test (test/properties.test.ts) に入っている
  properties: [{ label: 'check-properties', node: () => ['scripts/check-properties.mjs', '--out', tmpOut('properties')] }],
  // Chromium との箱の位置の組み比べ (文法から作った文書)。許す一覧は test/layout-chromium-fuzz-allow.json
  'layout-fuzz': [{ label: 'layout-chromium-fuzz', node: () => ['scripts/layout-chromium-fuzz.mjs', '--out', tmpOut('layout-fuzz')] }],
  // ファジング (時間を決めて走らせる。既定 30 分)。見つけたものは test/fuzz-seeds.json に縮めて足す
  fuzz: [{ label: 'fuzz (1800 秒)', node: () => ['scripts/fuzz.mjs', '--time', process.env.KUMIORI_FUZZ_SECONDS ?? '1800', '--quiet', '--out', tmpOut('fuzz')] }],
};

function usage(message) {
  if (message) console.error(message);
  console.error('使い方: node scripts/ci-local.mjs [--job build|pages|node-min|e2e|relayout|compare|pdf|properties|layout-fuzz|fuzz]... [--no-install] [--worktree]');
  process.exit(2);
}

const jobs = [];
let install = true;
let worktree = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--job') {
    const v = argv[++i];
    if (!v || !Object.hasOwn(JOBS, v)) usage(`--job は ${Object.keys(JOBS).join('・')} のどれか: ${v ?? '(無い)'}`);
    if (!jobs.includes(v)) jobs.push(v);
  } else if (a === '--no-install') install = false;
  else if (a === '--worktree') worktree = true;
  else if (a === '--help' || a === '-h') usage();
  else usage(`知らない選択肢: ${a}`);
}
if (!jobs.length) jobs.push('build', 'pages', 'e2e', 'relayout', 'compare', 'pdf', 'properties', 'layout-fuzz');

// node-min は Node 22.12.x で走らせたときだけ (ほかの版で走らせても、下限で確かめたことにならない)
const [major, minor] = process.versions.node.split('.').map(Number);
if (jobs.includes('node-min') && !(major === 22 && minor === 12)) {
  console.error(`node-min のジョブは Node 22.12.x で走らせてください (いまは ${process.version})。例: nvm install 22.12.0 && nvm use 22.12.0`);
  process.exit(2);
}

const git = (args, cwd = root) => spawnSync('git', args, { cwd, encoding: 'utf8' });

let cwd = root;
const env = { ...process.env };
// e2e の書体を覚えておく場所 (ci.yml の e2e の KUMIORI_E2E_FONT_CACHE と同じ)
env.KUMIORI_E2E_FONT_CACHE ??= path.join(root, '.cache', 'e2e-fonts');
if (worktree) {
  const dirty = git(['status', '--porcelain']).stdout.trim();
  if (dirty) console.log('注意: まだコミットしていない変更は試しません (--worktree は HEAD を取り出して試す)');
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kumiori-ci-'));
  const r = git(['worktree', 'add', '--detach', cwd, 'HEAD']);
  if (r.status !== 0) {
    console.error(r.stderr);
    process.exit(1);
  }
  // 書体・Unicode の適合試験は、このリポジトリの .cache を使う (取り出した場所で取り直さない。KUMIORI_FONT_CACHE は、組み直しの確かめと組み比べの書体の置き場)
  env.KUMIORI_FONT_DIR ??= path.join(root, '.cache', 'fonts');
  env.KUMIORI_FONT_CACHE ??= path.join(root, '.cache', 'fonts');
  env.KUMIORI_UCD_DIR ??= path.join(root, '.cache', 'unicode');
  // veraPDF (npm test の test/pdfChecks.test.ts と、pdf のジョブの scripts/check-pdfs.mjs) も、このリポジトリの .cache/verapdf を使う
  env.KUMIORI_VERAPDF_DIR ??= path.join(root, '.cache', 'verapdf');
  console.log(`HEAD (${git(['rev-parse', '--short', 'HEAD']).stdout.trim()}) を ${cwd} に取り出して試します`);
}

/** 走らせた手順の結果 (最後に並べる) */
const results = [];
const run = (job, step) => {
  const t0 = Date.now();
  let label = typeof step === 'object' && !Array.isArray(step) ? step.label : '';
  let ok;
  try {
    if (label && step.node) {
      const args = step.node(cwd);
      console.log(`\n▶ [${job}] ${label}\n  node ${args.join(' ')}`);
      ok = spawnSync(process.execPath, args, { cwd, env, stdio: 'inherit' }).status === 0;
    } else if (label) {
      console.log(`\n▶ [${job}] ${label}`);
      ok = step.fn(cwd) === true;
    } else {
      const args = typeof step === 'function' ? step(cwd) : step;
      label = `npm ${args.join(' ')}`;
      console.log(`\n▶ [${job}] ${label}`);
      ok = npm(args, { cwd, env, stdio: 'inherit' }).status === 0;
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    label ||= '(手順の準備)';
    ok = false;
  }
  results.push({ job, label, ok, sec: Math.round((Date.now() - t0) / 1000) });
  return ok;
};

let failed = false;
try {
  if (install && !run('install', ['ci'])) failed = true;
  else
    for (const job of jobs) {
      for (const step of JOBS[job])
        if (!run(job, step)) {
          failed = true;
          break;
        }
    }
} finally {
  if (pagesOut) fs.rmSync(pagesOut, { recursive: true, force: true });
  for (const d of compareOuts) fs.rmSync(d, { recursive: true, force: true });
  if (worktree) {
    git(['worktree', 'remove', '--force', cwd]);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

console.log('\n結果:');
for (const r of results) console.log(`  ${r.ok ? '○' : '×'} [${r.job}] ${r.label} (${r.sec} 秒)`);
const skipped = jobs.filter((j) => !results.some((r) => r.job === j));
if (skipped.length) console.log(`  (走らせなかったジョブ: ${skipped.join('・')})`);
console.log(failed ? '失敗した手順があります' : 'すべて通りました');
process.exit(failed ? 1 : 0);
