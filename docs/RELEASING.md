> English: [en/RELEASING.md](en/RELEASING.md)

# 公開の手順

Kumiori は 3 つの形で公開します。

| 形 | 公開先 | 中身 |
| --- | --- | --- |
| npm のパッケージ `kumiori` | npm (registry.npmjs.org) | ライブラリ (`dist-lib`)、ブラウザー用の 1 ファイル (`dist-browser`)、Node のコマンド (`dist-cli`) |
| ブラウザーの画面と API リファレンス | GitHub Pages | `vite build` (アセットの土台 (base) をリポジトリ名にしたもの) の `dist/` と、その下の API リファレンス (`npm run docs:api` の `dist/api/`) |
| ソース | GitHub | このリポジトリ |

## 1. 最初に 1 度だけ

### npm

1. https://www.npmjs.com/ でアカウントを作り、二段階認証 (2FA) を有効にする (公開には必須)。会社名義の組織 (Organization) は無くても公開できる
2. 手元で `npm login` する (ブラウザーが開いて認証する)

### GitHub Pages

1. リポジトリの **Settings → Pages** で、**Source** を「**GitHub Actions**」にする
2. main に push すると、`.github/workflows/pages.yml` が `dist/` (画面と、その下の `api/` に API リファレンス) を作って置く。URL は `https://<アカウント>.github.io/kumiori/` (API リファレンスは `https://<アカウント>.github.io/kumiori/api/`。Actions の「Pages」の実行結果にも出る)
3. リポジトリが非公開の間は、配置 (deploy) の段階を飛ばす (無料のプランでは非公開のリポジトリの Pages を有効にできないため)。ビルドは毎回走る。公開にして 1 の設定をすれば、次の push から配置される (すぐ置くなら Actions の「Pages」を「Run workflow」で動かす)
4. その URL を README (日本語・英語) の「はじめかた」と `docs/app.md`・`docs/en/app.md` に、API リファレンスの URL を README の「ドキュメント」の表と `docs/library.md`・`docs/en/library.md` に書く

### リポジトリを別のアカウント (組織) へ移したら

`package.json` の `homepage`・`repository`・`bugs` の URL と、README と docs (`docs/app.md`・`docs/library.md` とその英語版) の GitHub Pages の URL を新しいアカウントのものに直す (GitHub のリポジトリの URL は古いものから転送されるが、GitHub Pages の URL は転送されない)。

## 2. バージョンを出すたびに

main はルールセットで守っているので、バージョンの変更も PR で入れる。npm への公開は、タグを push すると GitHub Actions (`.github/workflows/publish.yml`) が行う (Trusted Publishing。下の「Trusted Publishing の設定」)。

1. 作業用のブランチで、`CHANGELOG.md`・`CHANGELOG.en.md` にそのバージョンの項目を書き (見出しは「0.1.1 (公開の日付)」)、`package.json` の `version` を上げる。
   項目の漏れは、`node scripts/changelog-unreleased.mjs` の並べる候補 (src を変えて変更履歴を変えていないコミットなど) で確認する ([`docs/development.md`](development.md) の「読み直しの確認」)。
   `npm version patch|minor|major --no-git-tag-version` を使う (タグはマージした後の main に付けるので、ここでは作らない)。
   ライブラリのドキュメント (`docs/library.md`・`docs/en/library.md`) の、CDN から読む例の URL のバージョン (`kumiori@0.2.0` など) も、出すバージョンに直す。
   README と docs (日本語・英語) で、まだ出していない機能を「次のバージョン (未公開) から」(英語版は "the next (unreleased) version") と書いた文も、そのバージョンの番号 (「0.5.0 から」など) に直す (`grep -rn '未公開' README.md docs/*.md`・`grep -rn 'unreleased' README.en.md docs/en/*.md` で探す)
   そのバージョンの項目で、安定の API ([`docs/library.md`](library.md) の「API の安定性」) を互換の無い形に変えたものには「**互換が変わる**」と書き、変わりうるもの (Area Tree のフィールド・新しいオプションなど) を変えたものも、項目に書く。`PLUGIN_API_VERSION`・`AREA_TREE_SCHEMA_VERSION` を上げたら、上げたことと、何が変わったかを書く (どのバージョンから読めなくなるか。`git diff v<前の版> -- src/imageFormats.ts src/areaTree.ts` で確認する)
2. 公開前の確認:

   ```bash
   npm publish --dry-run
   ```

   `prepublishOnly` が型検査・テスト・3 つのビルド (`build:dist`) を走らせ、tarball に入るファイルの一覧が出る。`dist-lib`・`dist-cli`・`dist-browser`・README・LICENSE などが入っていること、`src` やテスト・sourcemap (`.map`) が入っていないことを見る (sourcemap は配らない。`npm test` の `test/package.test.ts` も、`.map` と `//# sourceMappingURL=` の行が無いことを見る)。
   前のバージョンから依存パッケージ (`package-lock.json`) や、ソースにコピーした仕様書・データが変わっていれば、`THIRD_PARTY_NOTICES.md` を合わせる。`npm ls --omit=dev --all` のバージョンが 2 節と、ブラウザー向けのビルドと画面のビルドに取り込まれたパッケージ (`npx vite build --config vite.browser.config.ts --sourcemap` と `npx vite build --sourcemap --outDir <別の場所>` の `.map` の `sources` の `node_modules/…`) が 1 節と合っていることを見る。バンドラー (vite・rolldown) のバージョンが変わったら、1.6 節のバージョンと転記した本文も合わせる。実行時の依存と 1.6 節のバンドラーのバージョン・license と、転記したライセンスの本文が node_modules のファイルと同じことは、`npm test` の `test/thirdPartyNotices.test.ts` も見る (食い違うと落ちる)。
   API リファレンスを作るツール (`tools/api-docs/package-lock.json`。TypeDoc) のバージョンが変わっていれば、`THIRD_PARTY_NOTICES.md` の 14 節 (ドキュメントの頁に入る TypeDoc と lunr) を合わせる (同じテストが、バージョン・license と、`npm run docs:api` の後なら転記した本文も見る)。
   API リファレンスが作れること (`npm run docs:api`。TypeDoc の警告 (コメントの中の知らないタグ・公開の型が参照しているのに `src/index.ts` から出していない型など) はエラーになる) も見る。
   組版の速さが前のバージョンから落ちていないことを、`npm run perf:compare -- --base v<前の版>` (前のバージョンのタグと、いまの HEAD の組版の時間を交互に測り比べる。4 つの CPU で 15 分ほど) で確認する。
   遅いと出た文書があれば、どのコミットで遅くなったかと、その理由を確認してから出す ([`docs/development.md`](development.md) の「組版の時間の比べ」)
3. PR を作り、CI が通ったらマージする
4. マージした後の main にタグを付けて push する:

   ```bash
   git switch main && git pull
   git tag -a v0.1.1 -m "v0.1.1"
   git push origin v0.1.1
   ```

   publish.yml が、タグと `package.json` のバージョンが同じで、タグのコミットが main に入っていることを確認し、型検査・テスト・3 つのビルドをして tarball を作る (build ジョブ)。その tarball を、別のジョブ (publish) が `npm publish` する。npm へ公開する権限 (OIDC) を持つのは publish ジョブだけで、そこではプロジェクトの依存を入れず (Trusted Publishing に要る npm 11.5.1 以上だけを入れる)、スクリプトも走らせない。Actions の「Publish」の実行で結果を見る。
   一度公開したバージョンは取り消せても同じ番号を使い直せない
5. GitHub の Releases で、そのタグのリリースを作り、CHANGELOG の項目 (日本語と英語) を本文にする。
   リリースを公開すると、`.github/workflows/conformance-pdf.yml` がそのタグのコミットで対応仕様説明書と構成のドキュメント (`docs/architecture.md`) を組み、PDF 6 冊 (v0.1.1 なら `kumiori-xsl-fo-v0.1.1.pdf`・`kumiori-html-css-v0.1.1.pdf`・`kumiori-architecture-v0.1.1.pdf` と、それぞれの `.en.pdf`) をリリースに付ける。Actions の「Conformance PDF」の実行で結果を見る。
   失敗したときや付け直すときは、「Conformance PDF」を「Run workflow」で動かし、タグを入れる (同じ名前のファイルは置き換える)
6. 確認: 別のディレクトリで `npx kumiori@<版> --version` が動くこと、`https://cdn.jsdelivr.net/npm/kumiori@<版>/dist-browser/kumiori.js` が開けること、GitHub Pages の画面と API リファレンス (`/api/`) が新しくなっていること
7. 意図した変化の一覧 (`test/intended-changes.json`) を空にする (`"changes": []` にするだけのコミットを main に入れる)。次のバージョンの組み比べ (CI の compare のジョブ。kumiori-dev では `npm run ci:local` の compare のジョブ) は、そのコミットからの変化を一覧と比較する

### Trusted Publishing の設定 (最初に 1 度だけ)

npm の Trusted Publishing では、GitHub Actions が OIDC で npm に認証する。npm のトークンを GitHub に保管しない。来歴 (provenance) も自動で付く。

1. npm の `kumiori` のパッケージの **Settings** で、**Trusted Publisher** に GitHub Actions を追加し、次を入れる:
   - Organization or user: `n-lights-co`
   - Repository: `kumiori`
   - Workflow filename: `publish.yml` (拡張子まで同じに)
   - Environment name: `npm`
2. 登録した設定は、48 時間のうちに 1 度公開に使われないと切れる。次のバージョンを出す直前に登録する (切れたら登録し直す)
3. 公開の前に人の承認を挟むなら、GitHub のリポジトリの **Settings → Environments → npm** で **Required reviewers** を付ける (環境 `npm` は publish.yml が初めて動いたときにできる。先に作っておいてもよい)
4. Trusted Publishing で公開できたら、npm のパッケージの **Settings → Publishing access** で、トークンでの公開を禁じる設定 (「Require two-factor authentication and disallow tokens」) にする
5. タグを勝手に消したり付け替えたりできないよう、GitHub の **Settings → Rules** でタグのルールセット (対象 `v*`、Restrict deletions・Restrict updates) を作っておく

手元からの公開 (`npm login` してから `npm publish`) もできる。Trusted Publishing が使えないときの代わりにする (4 でトークンを禁じても、2FA での手元からの公開はできる)

## 補足

- API リファレンス (`npm run docs:api`。`scripts/build-api-docs.mjs`) は、公開の API の型定義のコメントから TypeDoc で作る。コメントが日本語なので、ドキュメントも日本語だけにし、英語はライブラリのドキュメント (`docs/en/library.md`) で主な関数とオプションを補う。TypeDoc 0.28 は TypeScript 6.0 までにしか対応していないので、TypeDoc とそれが使う TypeScript は、直下の依存 (TypeScript 7) と分けて `tools/api-docs` の `package.json`・`package-lock.json` で入れる (スクリプトが、そこで `npm ci` をする。npm のパッケージには入らない)。`tools/api-docs` の `npm audit` は、TypeDoc 0.28.20 の使う minimatch 10.2.6 に moderate (GHSA-g3hv-75wg-m249) を出す。直った minimatch は 11.0.1 以降で、TypeDoc の求める範囲 (`^10.2.5`) の外なので、TypeDoc が上げるのを待つ (ドキュメントを作るツールだけで、配るものには入らない。直下の `npm audit` は 0 件)
- フォントは npm のパッケージにも Pages にも入れていない。初回の実行時に Google Fonts から取得する (Node のコマンドはキャッシュに保存する)
- ライブラリは ES モジュールだけ。`require()` でも読める (ES モジュールを、フラグ無しで `require()` で読める Node 22.12.0 以降。`exports` の条件は `types` と `default`)。動かせる Node は 22.12.0 以降 (`engines` は `>=22.12.0`。`require()` で ES モジュールを読めるバージョン。Node 20 はサポートが終わったので 0.7.0 で外した。CI は下限の 22.12.0 と、22 の新しいバージョンで確認する)
- Trusted Publishing の仕組みと条件 (npm 11.5.1 以上・Node 22.14.0 以上・GitHub のホストのランナー) は npm の説明 ([Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers)) にある
- ワークフローの Action は、コミットの SHA で固定している (`uses: actions/checkout@<SHA> # v7.0.1`)。バージョンを上げるのは Dependabot の PR (`.github/dependabot.yml`)。手で上げるときは、`git ls-remote --tags https://github.com/actions/<名前>` でタグの指すコミットを確認し、SHA とバージョンのコメントを一緒に書き換える
