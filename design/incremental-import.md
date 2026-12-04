# 読み込みの木作りの差分 (再組版で、直していない部分木の LDocument を前の文書から使う)

`docs/BACKLOG.md` の P-02 の残り (台帳の PKG-97。0.9.0 の束 Q) の設計の覚え書き。束 E の `design/incremental-cascade.md` の 3.6 の案 Y と、
XSL-FO の読み込みの差分を扱う。この覚え書きは、リリースする文書ではありません。

## 1. いまの時間 (束 E の後の測り。incremental-cascade.md の 9)

1 段落を直した再組版の、対応仕様説明書の HTML (148 ページ) で、読み込みは 1.5〜1.8 秒。うちカスケードは 0.5 秒ほどで、残りの大きいものは
木作り (`HtmlImporter.run`。計算値を読んで `LDocument` を作る) の 0.8〜1.0 秒。組版の側は約 2 秒、エリアツリーは約 0.9 秒。
XSL-FO の読み込み (`xslfoImport`。性質の継承と木作り) は、XSL-FO 編の対応仕様説明書で 0.7〜0.9 秒で、差分の仕組みは無い。

### 測った結果 (束 Q。main 69968ee7、このクラウドのコンテナ、Node 22)

`scripts/profile-relayout.mjs --doc fo-spec --edit --no-profile --runs 4` (対応仕様説明書の XSL-FO 編。107 ページ、page-sequence 7 つ。2 回目からは 1 段落を直す):
typeset は 1 回目 7,986ms、2〜4 回目 3,937〜4,207ms (うち組版 3,007〜3,387ms)。読み込みは typeset から組版を引いた約 0.8〜0.9 秒。
案 F (page-sequence の単位) で直していない 6 つの page-sequence の読み込みを省けば、読み込みは約 7 分の 1 になる (約 0.7 秒減)。

## 2. 木作りが文書の順に持ち回る状態 (コードを読んで洗ったもの)

### HTML (`src/htmlImport.ts` の HtmlImporter)

- 後ろへ漏れるもの (部分木の「出の状態」): カウンターの入れ子 (`counters`。子の counter-reset は親を owner にして後ろの兄弟にも効く)、
  引用符の深さ (`quoteDepth`)、生成内容の字数の予算 (`generatedLeft`。初めの値は文書全体の字数から決まる)、通しの番号 (`autoId`・`pageAutoId`・
  `jukugoSeq`・`floatAnchorSeq`・`inlineCbKeys`。出力の id・鍵に入る)、しおり (`bookmarks`)、2 回の変換の記録 (`record`)、ページの名前の状態
  (`curPage`・`pageSwitchSeen`・`pageUsed`)、`pageFormat`、`lastPseudoText`、`fixed`、報告 (`report`。最初に出た所の場所)、出力の節を鍵にする横の表
  (`edgeAvoids`・`outOfFlowMarks`・`positionedEl`・`inlineCbEl`・`multicolTop*`・`tableRowSwitches`・`liRows` ほか)、兄弟をまたぐ run-in、
  タグ付き PDF の構造の節の番号 (`sb`)。
- 部分木の中で閉じるもの (入りの文脈): `flowBlockEl`・`floatHome`・`pendingFloats`・`pendingMarkers`・`pendingAbs`・`blockStack`・`inRunning`・
  `runningFamily`・`axisMap`。ただし子孫の `counter(page)` が祖先のブロックに id を書く (`blockStack` の上へ書き込む)。
- 親が子の出力をその場で書き換える: 行をまたぐ空白の畳み込み (`collapseAcrossInlines`・`resolveSegmentBreaks`・`finishSegmentBreaks`)、run-in の
  unshift、祖先の id、余白の削除。子の部分木の出力は、包むブロックを組み終えるまで決まらない。

### XSL-FO (`src/xslfoImport.ts` の Importer)

- 受け継ぐ書式は引数の `Ctx` で渡すので、HTML より関数に近い。後ろへ漏れるもの: 通しの番号 (`pageNumberSeq`・`outlineSeq`・`indexSeq`・`fieldSeq`・
  `rubyJukugoSeq`・`instream`・marker の `key`)、`markerEls`・`retrieves` (読み終えた後に `resolveMarkerVariants` が全部を読み直す)、しおり、索引
  (範囲の終わりが前の項目に書く)、報告、`usedSeqMasters`、横の表 (`cellWidth`・`cellColumn`・`collapsedRows`)、`chainOrientNoted` などの 1 度だけの知らせ。
- 閉じるもの: `lenLh`・`grid`・`form`・`inMarker`・`inTableHF`・`inFolio`・`emptyCells`・`separateTable`・`inheritedDisplayAlign`。

### 読み込みの後の書き換え

- `applyRegionalFonts` (`src/fontMapping.ts`) が、節の `fontFamily` をその場で書き換える (書き換え先は、その組版の FontManager の別名)。
- `tagNodeSource` (`src/sourceRef.ts`) は、1 度付けた場所 (行・桁) を変えない。`indexDocument` は物ごとに番号を上書きする。
- 組版エンジンは入力を写してから変える作り (withRef など) で、入力の物を鍵にする覚え (WeakMap) を持つ。凍結 (Object.freeze) はしていない。

## 3. 案

- 案 Y1 (推奨): **ブロックの単位の再利用 (HTML)**。再利用の単位を「行の空白の処理を済ませた、ブロックの箱 (block・table・list の項目など) の部分木」にする
  (親の書き換えが及ばない単位)。部分木 [i, end) の全部の要素が、カスケードの差分 (`diffDomShapes`) で汚れていず、要素ごとの文字の指紋 (DomShape に足す) が
  同じで、**入りの状態** が前と同じとき、前の文書の出力 (凍結した部分木) を使い、**出の状態** を、前の回に記録した差分 (カウンターの変化・引用符の深さ・
  予算の消費・通しの番号の数・しおり・記録・報告・横の表の項目) で進める。
  - 入りの状態: 部分木の中で読むカウンターの名前の値と入れ子・引用符の深さ・予算 (前の回で尽きていなければ「入りの予算 ≥ 使った量」)・ページの名前の状態・
    親の計算値 (同じオブジェクト)・`flowBlockEl` などの文脈・2 回の変換で引く id の値・`src.rect`。
  - 通しの番号は、出力に入る (id・鍵) ので、**部分木の中で閉じた番号** (要素の前順の番号から作る) に変える。番号が変わるので、初めに 1 度だけ、
    全部の文書で PDF のバイト列が変わる (エリアツリーの形・見た目は同じ)。
  - タグ付き PDF の構造の節は、再利用した部分木も作り直す (番号を振り直す) か、写して番号をずらす。
  - 読み込みの後の書き換え (`applyRegionalFonts`・場所の結び付け) は、再利用する部分木には当てない (前の回で当てた結果を使う) か、組版の側へ移す。
    場所 (行・桁) は、前の文書と行の数が違えば、部分木の節の場所を写して付け直す (`copySourceRef`)。
- 案 Y2: 要素の単位の再利用 (Y1 より細かい)。親の書き換え (空白の畳み込み) が子の出力を変えるので、行の中の要素は使えない。手間が大きく、Y1 の後で測ってから。
- 案 F (XSL-FO): page-sequence の単位の再利用。`Ctx` が引数なので、`fo:page-sequence` の部分木の XML の指紋と、入りの状態 (通しの番号・索引・しおり・
  marker の数・報告) が同じなら、前の文書の `LPageSequence` を使い、出の状態を進める。組版の側の page-sequence の再利用 (`LayoutReuse`) と同じ単位で、
  再利用した page-sequence は物が前と同じになるので、組版の側の覚えも当たる。ブロックの単位 (Y1 と同じ形) は、その後。

## 4. 確かめ方

- 再利用した文書と初めから読み込んだ文書の `LDocument` を、`contentPrint` (組版の側の部分木の指紋) と、場所・構造の番号を含めて比べる試験と、
  確かめのための環境変数 (`KUMIORI_IMPORT_REUSE_CHECK`。カスケードの `KUMIORI_CASCADE_REUSE_CHECK` と同じ形)。
- `scripts/check-relayout.mjs`・`check-resume.mjs` (直しの種に、カウンター・引用符・しおり・脚注の番号・目次のページ番号・id に効く直しを足す)。
- 凍結した木 (Object.freeze) で組む試験 (組版エンジンが入力を書き換えないこと)。
- `compare:base` (270 文書。通しの番号を閉じた形にするコミットは、バイト列だけの変化として意図した変化の一覧に書く)、`perf:compare`・`profile-relayout.mjs --edit`。

## 5. 分かれ目 (取りまとめ役に尋ねること)

1. 範囲: **案 F (XSL-FO の page-sequence の単位) と、案 Y1 の下ごしらえ (通しの番号を閉じた形にする・文字の指紋・凍結の試験) まで (推奨。0.9.0)** /
   Y1 まで全部 / F だけ
   - 理由: F は単位が大きく、入りと出の状態が少なく、組版の側の再利用と単位がそろうので、確かめやすい。Y1 は状態の数が多く (上の 2)、漏れると見えにくい誤り
     になるので、下ごしらえ (番号を閉じた形にする・凍結して組めることの確かめ) を先に main に入れ、測ってから作る。
2. 通しの番号を閉じた形に変えることで、全部の文書の PDF のバイト列が 1 度変わること (見た目は同じ): **受け入れる (推奨)** / 番号を変えずに、再利用した部分木の
   出力を付け替える (写しが要り、メモリと時間が増える)
3. 読み込みの後の書き換え (`applyRegionalFonts`): **組版の側へ移す (推奨。読み込みの結果を凍結できる)** / 再利用した部分木には当てない (前の回の結果を使う)

## 6. 作ったもの (束 Q。D-206 の答え: 案 F と、案 Y1 の下ごしらえ)

### 案 F (XSL-FO の page-sequence の単位の再利用)

- `src/xslfoImport.ts` の `Importer.pageSequence`: 前の読み込みの同じ順の page-sequence が、次の 3 つを満たせば、読まずに前の `LPageSequence` を使う (`reuseSeq`)。
  - 読み始めの状態が同じ (`entryKey`): `fieldSeq`・1 度だけの知らせの印・報告の重ねない項目 (notes・images・unsupportedAt の鍵・files・droppedLinks の鍵)・
    索引の範囲の開き閉じ・使った page-sequence-master と flow-map・page-sequence の外の要素の asked / skipped / reported・タグ付き PDF では飾りの節の種類・
    外の要素の構造の節の有無・表のセルの id。尋ねた属性の名前 (askedNames) は、記録の間に尋ねたものを全部控えて足すので、鍵に入れない。
  - XML の部分木が同じ (`foImportReuse.ts` の `sameSubtree`。要素の名前・名前空間・属性の並び・文字・列。行は、どの要素も同じ差なら、場所をずらして使う (`shiftNodeSources`))。
  - 書体の対応 (`mapFont`) と文字のファイル (`readText`) の答えが同じ (記録した呼び出しを、もう一度呼んで比べる。呼び出しの副作用 (等幅の書体を読む印など) も、これで起きる)。
- 読んだときは、読み始めの状態と、読んで変わった状態の差 (報告の数・項目、しおり、索引の所と範囲、marker と retrieve-marker、外の要素の状態) を記録する (`seqRecord`)。
  再利用では、その差で状態を進める。部分木の中の要素の状態 (asked・skipped・reported・索引の所・構造の節) は、前の要素から今の要素へ、対 (`sameSubtree` の pairs) で移す。
- 前の読み込みの全体は持たない (`reuseState` は、記録と、外の要素の形と、asked などの表だけ。オプションの関数が指す書体の組は持たない)。読み終えたら、前の記録は手放す (鎖にしない)。
- 再利用しない文書: 変更バー (`fo:change-bar-begin`。範囲が page-sequence をまたぐ)・色のプロファイル (使ったものを 1 度だけ報告する)・`fo:folio-prefix` と
  `fo:folio-suffix` (ページ番号の参照が、引いた所の page-sequence の前後の字を読む)・関数を持つリンクの設定。page-sequence の外 (レイアウトマスター・宣言・`fo:root` の属性) か、
  結果を変えるオプションが違えば、全部を読む。
- `fo:retrieve-marker` の中身の候補 (`resolveMarkerVariants`) は、これまでどおり読み終えてから全部の marker で作り直す (`retrieve-boundary="document"` は、前の page-sequence の marker も引く)。
  再利用した retrieve-marker の節も書き換える (読み込みの結果のうち、ここと、索引の範囲の終わり (`endId`)・構造の番号 (`tag`) だけは、再利用した節を書き換える)。
- タグ付き PDF (既定): 構造の木の節 (`StructureBuilder`) も page-sequence ごとに記録し、再生する (`replayStruct`)。前の page-sequence の節の数が変わったときは、
  構造の節の番号を差だけずらし、前からある節 (飾り・外の要素の節) は今の番号に引き直す。文書の順 (`foOrder`) は page-sequence の要素の差だけずらす。
  ずらしたときは、再利用した入力の節の番号 (`tag`) もずらす (仕上げ `finish` が付け直す柱・marker の中の番号は、仕上げが上書きする)。
- `src/api.ts`: タイプセッターの reuse (`SharedLineMemo` ごとに `FoImportMemo`)。メモリは `memoryUsage()` の `cacheDetail.styles` に入れる (XML の字数の 12 倍とみる)。
  `releaseCaches({ styles: true })` で手放す。読み込みが途中で止まったら、前の結果を捨てる。
- 確かめ: `test/foImportReuse.test.ts` (対応仕様説明書の XSL-FO 編で、どの page-sequence を直しても・行を足しても・要素を足しても、初めから読んだものと、
  文書の木・入力の場所・報告が同じ。見本を page-sequence に分けた文書・索引の範囲・marker・報告・書体の対応・外の直し)、
  `test/relayoutCheck.test.ts` (page-sequence の多い XSL-FO を足し、使い回しの有無で PDF のバイト列まで同じ)。開発用の環境変数 `KUMIORI_IMPORT_REUSE_CHECK`
  (再利用したら、初めから読み直して比べ、違えば例外)・`KUMIORI_IMPORT_REUSE_STATS` (再利用の数を出す)。

### 案 Y1 の下ごしらえ

- 通しの番号を page-sequence ごとに閉じた形にした (`seqOrd`・`scoped`・`scopedNum`): ページ番号の id (`kumiori-page-number-<seq>-<n>`)・しおりの id・索引の所の id・
  `instream-foreign-object` の鍵・熟語ルビの組・`fo:marker` の鍵 (`LMarker.key` = page-sequence の番号 × 2^24 + n)・タグ付き PDF の注の ID (`note-<seq>-<n>`)。
  全部の XSL-FO の文書で、PDF のバイト列が 1 度変わる (D-206 の 2 で受け入れたもの)。HTML の通しの番号は、まだ変えていない (Y1 の本体で、部分木の単位にする)。
- 要素ごとの文字の指紋: `cascadeReuse.ts` の `DomShape.text` (要素の直下の文字の節の FNV-1a) と `textChanged` (部分木の文字が前と違う要素の印)。
- 凍結した木で組む確かめ: 開発用の環境変数 `KUMIORI_FREEZE_INPUT` (`api.ts`。読み込んだ文書の木を `Object.freeze` してから組む)。
  全部の試験をこれで走らせて見つけた、組版が入力を書き換える所は、表の行をまたぐセルの数を切る `limitTableSpans` (`tableLimits.ts`) の 1 か所だけで、
  切るセルとその行・行グループ・表を写す形にした (組版の結果は同じ)。ほかに落ちたのは、試験が自分で木を書き換えるもの・時間の上限・ビルドの試験。
  `test/frozenInput.test.ts` が、見本を並べた XSL-FO・HTML の文書と rowspan の表を、凍結した木で組む。
- 読み込みの後の書き換え (`applyRegionalFonts`): D-206 の 3 は「組版の側へ移す」だったが、組版の側の書体の引き当ての全部 (行内の字・ルビ・リストの記号・SVG の字など) に
  地域の書体の名前の引き直しを入れることになり、漏れると見えにくい誤りになるので、**書き換える節とその祖先だけを写す形** (`walkRegional` の copy) にした。
  読み込みの結果は変えずに残る (凍結できる) ので、目的 (読み込みの結果の再利用) は同じに果たせる。中国語・韓国語の字のある page-sequence だけ、組むたびに写しができる。
  HTML は、これまでどおりその場で書き換える (HTML の読み込みの再利用は、まだ無い。grid の項目の並び (`setGridItems`) が写しのセルを指さなくなるので、写す形にするのは Y1 の本体で)。

### 測った結果 (束 Q。main 51425707 と比べて)

- `scripts/profile-relayout.mjs --doc fo-spec --edit --no-profile --runs 5`: 1 段落を直した再組版の読み込み (typeset − layoutMs) は 758〜867ms → 545〜645ms。
- `npm run perf:compare` (初めから組む。7 組): fo-spec 0.899・gen:fonest 0.675・gen:table 0.914 (5 組の初めの回では gen:table が 1.16 と出たが、
  組み直しても再現せず、プロファイルでも段階ごとの差は無かった)。
- `npm run compare:base -- --base origin/main` (270 文書): 見た目の変化は 0、XSL-FO の 32 文書がバイトだけ変わった (閉じた番号)。
