# 公開の API の見直し (1.0 で固める前)

状態: 案 (2026-12-02)。0.9.0 の束 I2 (`design/api-stability.md` の「0.9.0 のリリースの前に見直す」) の下調べ。利用者にまだ諮っていない。
土台: kumiori-dev の main 894034c (ブランチ claude/i2-api-review)。`src/` は読むだけで、何も変えていない。

## 1. 範囲と調べ方

範囲は、`src/index.ts`・`src/node.ts` から出すもの (`kumiori/browser` は `index.d.ts` を共有するので同じ) と、その型から届く型。
コマンドのオプションは、API のオプションの名前と対になる所だけを見た。

調べ方:

- 入口のファイル (`src/api.ts`・`src/types.ts`・`src/errors.ts`・`src/diagnostics.ts`・`src/imageFormats.ts`・`src/snapshot.ts`・`src/drawio/index.ts`・`src/drawio/options.ts`・`src/areaTree.ts`・`src/textMeasure.ts`・`src/pdfStandard.ts`・`src/pdfEncrypt.ts`・`src/compat.ts`・`src/nodeFonts.ts`・`src/nodeSystemFonts.ts`) の公開の宣言と、オプションの確認 (`checkOptions`・`checkPdfOnlyOptions`・`resolveLimits`・snapshot の `checkOptions` など) を読んだ。
- `tsc -p tsconfig.lib.json --outDir <作業用のディレクトリ>` で型の宣言を作り、`index`・`node` から出す名前を起点に、宣言の中で参照する型をたどって、「公開の型から届くのに出していない型」を一覧にした (小さなスクリプト。リポジトリには入れていない)。
- `docs/library.md` の表 (「組み方のオプション」「エラーと診断」「API の安定性」) と、`design/api-stability.md` の線引きを、コードと照らした。
- `@experimental` の付いたもの (`docs/library.md` の「実験的なもの」の表) は、1.0 の後も minor で変えてよいので、壊れる直しでも優先度を下げた。

印:

- 壊れるか: **A** = 壊れない (説明・コメントの直し、別名・型・エクスポートの追加、受ける値を広げる、`instanceof` の親を保ったまま細かい型にする)。**B** = 壊れる (名前を変える・消す、既定の値を変える、形を変える、受ける値を狭める)。
- 優先度: **高** = 1.0 の前に直したい (使う人が困る・安全に関わる)、**中** = 1.0 の前に直すのがよい、**低** = いつでもよい。

## 2. 見つけたこと

### 2.1 名前

| 番号 | 場所 | いま | 案 | 壊れるか | 優先度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| N1 | `src/api.ts:169` `TypesetOptions.lang` | `lang` は警告・エラーの文の言語。同じ `lang` の名前が、`TextStyle.lang` (`src/textMeasure.ts:36`) と `SystemFontRequest.lang` では文書の言語、文書の言語のオプションは `documentLang`、SVG は `svgLanguages` | 別名 `messageLang` を足し、説明は `messageLang` で書く。`lang` は残す (外すかは 1.0 の論点) | A | 中 | 「lang = 文書の言語」と読み違えやすい。`lang: 'en'` で英語の文書が組めると思う人がいる |
| N2 | `src/compat.ts:20`・`:24` | アンテナハウスに合わせる指定が、XSL-FO の `compat` では `'antenna'`、HTML の `style` では `'ah'` (コマンドも `--compat antenna`・`--style ah`) | `compat` に `'ah'` を別名として足す (コマンドの `--compat ah` も)。説明は `'ah'` にそろえる | A | 中 | 同じ製品を 2 つの名前で呼んでいる。拡張の名前空間 (`axf:`・`-ah-`) とも合う |
| N3 | `src/htmlPrepare.ts:158` `HtmlDefaults` | オプション `style` の値の型の名前が `HtmlDefaults` (`compat` は `FoCompat`) | 型の別名 `HtmlStyle` を足す (`HtmlDefaults` は残す) | A | 低 | オプションの名前から型を探せない |
| N4 | `src/types.ts:3735` `PageBreakInfo.sheet`・`src/types.ts:3916` `TypesetIssue.sheet`・`src/diagnostics.ts:393` `DiagnosticSource.page`・`src/api.ts:368` 他 `pageIndex` | 0 から数えるページの番号が `sheet`・`page`・`pageIndex` の 3 つの名前。1 から数えるものは `PdfOptions.pages`・`viewer.openAction.page` | 0 から数えるものは `pageIndex` にそろえる。実験的な `PageBreakInfo.sheet`・`TypesetIssue.sheet` は改名 (1 リリースは両方を入れる)、安定の `DiagnosticSource.page` には別名 `pageIndex` を足す。1 から数えるものは説明で「ページの番号 (1 から)」と明記する | B | 中 | 0 始まりと 1 始まりが混ざり、名前で見分けられない。実験的なものは安定にする前が直す時 |
| N5 | `src/nodeFonts.ts:154` `FontLoaderOptions.timeoutMs` | 同じ取得の時限が、`TypesetOptions` では `fetchTimeoutMs` | 別名 `fetchTimeoutMs` を足す | A | 低 | 名前をそろえる |
| N6 | `src/api.ts:410` `MemoryUsage` | 組んだ結果のメモリの型が `MemoryUsage`、タイプセッターのものは `TypesetterMemoryUsage` | 別名 `TypesetResultMemoryUsage` を足す | A | 低 | 一般的な名前で、何のメモリか分からない |
| N7 | `src/cli.ts` の `--ignore-warning`・`--svg-lang` | API は `diagnostics.ignore` (info も消せる)・`svgLanguages` | コマンドに別名 `--ignore-diagnostic`・`--svg-languages` を足す | A | 低 | `--ignore-warning` は警告だけに効くように読める |
| N8 | `src/drawio/options.ts:11`・`:19` `DrawioFileData`・`DrawioFile` | `KumioriFileData`・`KumioriFile` と同じ形の別の型 | `type DrawioFile = KumioriFile` のように別名にする | A | 低 | 同じものに 2 つの型があると、渡し合うときに迷う |
| N9 | `src/imageFormats.ts:69` `ImageFormatContext.lang`・`src/drawio/index.ts:30` `createDrawioStencilRegistry` の `options.lang` | `'ja' \| 'en'` を直に書いている | `MessageLang` にする (同じ型) | A | 低 | 言語を足したときに漏れる |

### 2.2 オプションと引数の形

| 番号 | 場所 | いま | 案 | 壊れるか | 優先度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | `src/api.ts:1088` `typesetToPdfStream`・`src/api.ts:1139` `Typesetter.typesetToPdfStream` | `(text, options = {}, output, pdf)`。省ける引数の後に要る引数があり、タイプセッターでは `options` に `undefined` を書くことになる | `(text, output, options?, pdf?)` にする | B | 中 | 1.0 で安定にする (Q1)。固めた後は直せない |
| S2 | `src/api.ts:1158` `Typesetter.breakLines` | `(text, style \| undefined, width)` | `(text, width, style?)` (`measureText(text, style?)` に width を前に足した形) | B | 低 | S1 と同じ形の問題。実験的なので minor でも直せる |
| S3 | `src/api.ts:106` `pdfua.warnings`・`src/pdfStandard.ts:56` `PdfXOptions.warnings`・`:64` `PdfAOptions.warnings` | 警告を足す配列をオプションで渡す。渡すと、その警告は `result.warnings` に入らず (診断には入る)、配列のほうに入る | 非推奨にする。`result.diagnostics` の `pdfua/*`・`pdfx/*`・`pdfa/*` で見分けるように説明する | B | 中 | 結果に `warnings`・`diagnostics` がある今は役目が重なり、渡すと `warnings` から消えるのが分かりにくい。オプションのオブジェクトを書き換える API は、使い回すと前の文書の警告が混ざる |
| S4 | `src/api.ts:100`〜`111` と `:913`〜 | PDF/UA・タグ・文書の言語は組む設定 (`TypesetOptions`)、PDF/X・PDF/A・タイトルは PDF の設定 (`PdfOptions`) | 分けた理由 (PDF/UA は字形の無い文字を描かないことと構造の木を読み込みで作るので組むときに要る) を `PdfOptions` の説明と `docs/library.md` に書く | A | 低 | なぜ `pdfua` だけ組む側にあるのかが説明に無い |
| S5 | `src/api.ts:1130` `DocumentOptions`・`:1464` | 型は `fetchTimeoutMs`・`deflate` を文書ごとの設定から除く。`docs/library.md` もタイプセッターの設定とする。実行では、文書ごとに渡せば設定の値を上書きして使う (`SETUP_ONLY_OPTIONS` に入っていないので警告も出ない) | 文書ごとに渡せることを型 (`DocumentOptions`) と説明に足す | A | 中 | 型・説明・動きが食い違う。逆 (警告にする) は今の動きを変えるので選ばない |
| S6 | `src/api.ts:506` `RenderPageOptions`・`:2392` | `renderPageToSvg`・`renderPageToPng` は `signal` を受けるが、`renderPage` は受けない。`renderPage` だけ `optionsObject` を通さない (`null` で生の TypeError) | `RenderPageOptions.signal` を足し、ほかと同じく確認する | A | 中 | 画像のデコードを待つ間に止められない。3 つの描画の形をそろえる |
| S7 | `src/api.ts:508` `RenderPageOptions.scale` | Canvas は「1pt あたりの CSS px」、PNG は `dpi` | `RenderPageOptions` にも `dpi` を足す (`scale` と同時は不可) | A | 低 | 単位が違い、同じ大きさで描くのに換算が要る |
| S8 | `src/api.ts:209`・`:238` `fetchImages`・`fetchStyles` | 関数は `(url) => boolean` の同期だけ。説明は「関数は URL の文字列しか見ないので、内部のアドレスに解決されるホスト名は防げない」 | `boolean \| Promise<boolean>` を返してもよいようにする | A | 中 | 非同期にできれば、使う側が名前を解決して内部のアドレスを断れる (説明に書いた弱点を、使う側で埋められる) |
| S9 | `src/api.ts:160` `loadFont` | `Promise` を返す関数だけ (`resolveResource` は同期でも非同期でもよい) | 同期の値も受ける | A | 低 | 2 つの読み込みの関数の形をそろえる |
| S10 | `src/drawio/options.ts:59`・`:61` | 取り先の URL を、`fetchStencils` の文字列と `stencilsUrl` の 2 通りで書ける | `fetchStencils` の文字列を非推奨にし、`stencilsUrl` に寄せる | B | 低 | 同じことに 2 つの書き方。実験的 |
| S11 | `src/callContext.ts:22` `TypesetProgress` | `phase` と、省ける `pass`・`pages`・`loaded`・`total` の 1 つの形 | `phase` で分かれる共用体の型にする (値は同じ) | A | 低 | `phase` ごとにどの欄があるかを型で分かるようにする |

### 2.3 既定の値

| 番号 | 場所 | いま | 案 | 壊れるか | 優先度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| D1 | `src/api.ts:1332` (`loadFont` の後の `fetchFont`) | 既定のフォントは、`loadFont` が `undefined` を返すとネットワーク (Google Fonts) から取得する。止めるオプションが無い (`fetchImages`・`fetchStyles` は止められる) | 止める道を足す: `loadFont` が `null` を返したら取得しない、か、`fetchDefaultFonts: false` のオプション。どちらかに決める (案は前者: 型を広げるだけで済む) | A | 高 | ネットワークに出ないサーバーで組みたい人が、出ないことを API で保証できない。「ネットワークは loadFont で差し替えられる」の説明と合わない |
| D2 | `src/nodeFonts.ts:152` `FontLoaderOptions.log` | 既定は `console.error` (ライブラリが標準エラーに書く) | 既定を「書かない」にする (コマンドは自分の `log` を渡す) | B | 低 | ライブラリが既定で出力するのは珍しい。サーバーのログに混ざる |
| D3 | `src/nodeFonts.ts:225` `createFileResolver` | `root` を省けば、どの `file:` のファイルも読む | 今は説明 (`docs/library.md` の表と型のコメント) に「`root` を省くと、機械のどのファイルも読む。他人の書いた文書には `root` を渡す」と書く。`root` を要るものにするかは 1.0 の論点 | A | 中 | 既定が広い。`fetchImages` の説明にあるような注意が、こちらの表には無い |
| D4 | `src/api.ts:163`〜`169` `lang`・`docs/library.md` の `lang` の行 | 「省略すれば、呼び出しを始めたときの設定 (既定は日本語)」。その設定を変える `setMessageLang` は公開していない (`SnapshotOptions.lang` の説明も同じ) | 説明を「省略すれば日本語」に直す。既定を英語にするか・実行環境のロケールから決めるかは 1.0 の論点 | A | 中 | 公開の API から変えられない「設定」を指している |
| D5 | `src/pdfStandard.ts:41`・`:62` | `PdfXOptions.version` は省けて既定は `'X-3'` (透明をフラット化しタグも外す)、`PdfAOptions.version` は省けない | 説明で既定の X-3 の影響 (透明のフラット化・タグなし) を目立つ所に書く。既定を変えるかは 1.0 の論点 | A | 低 | `pdfx: {}` で X-3 になり、タグが黙って外れる |
| D6 | `src/index.ts:59` `DEFAULT_FONTS` | 配列は写しだが、中の `FontSpec` のオブジェクトは内部の表 (`FONT_SPECS`・`MATH_SPEC` など) と同じもので、凍結していない | 深く写すか凍結して出す | A | 中 | 使う側が `DEFAULT_FONTS.math.urls.push(…)` とすると、内部の既定のフォントが変わる (型の `readonly` は配列だけ) |

### 2.4 エラー

| 番号 | 場所 | いま | 案 | 壊れるか | 優先度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| E1 | `src/api.ts:666` `checkOptions`・`:794` `checkPdfOnlyOptions`・`:821` `checkPdfViewer`・`links`・`drawio` | 知らないオプションの名前 (`fetchImage` など) は何も言わずに無視する。`limits` (`src/limits.ts:384`)・`encrypt` (`src/pdfEncrypt.ts:91`)・`snapshotDocument` (`src/snapshot.ts:95`) は知らない名前をエラーにする | 知らない名前を警告の診断 `api/unknown-option` (新設) に出す (`TypesetOptions`・`PdfOptions`・`DocumentOptions`・`TypesetterOptions`・`RenderPage*Options`・`links`・`viewer`・`drawio`)。エラーにするかは 1.0 の論点 | A | 高 | 書き間違いが黙って効かないのは、安全に関わるオプション (`fetchImages: false` の書き違いなど) で危ない。オプションごとに扱いが違う |
| E2 | `src/api.ts:2429` (`pageHref`)・`src/nodeSystemFonts.ts:629`〜`640` (`createSystemFonts`)・`src/drawio/load.ts:71` (`createDrawioStencilRegistry`) | 生の `TypeError`・`Error` を投げる (`code` が無く、`isKumioriError` で見分けられない) | `KumioriOptionError` (`TypeError` を継ぐ)・`KumioriInputError` (`Error` を継ぐ) にする | A | 中 | 親の型は保つので壊れない。ほかのオプションのエラーとそろう |
| E3 | `src/api.ts:2395`・`:2428`・`:2452` (無いページ)・`src/pageRaster.ts:2142` (`dpi`)・`:2146` (PNG のピクセルの上限)・`src/svgRenderer.ts:1014` (`idPrefix`) | 生の `RangeError`。PNG のピクセルの上限は `limits.pngPixels` の上限なのに `KumioriLimitError` でない | `RangeError` を継ぎ `code` を持つ型 (例: `KumioriRangeError`。`code` は `api/invalid-option`・`api/page-out-of-range`・`limit/png-pixels` など) にして、`isKumioriError` で見分けられるようにする | A | 中 | `instanceof RangeError` を保てば壊れない。上限に当たったことが `code` で分かる |
| E4 | `KumioriOptionError.option` (`src/errors.ts:61`) の値 | `typesetToPdf` の PDF の設定で、`'pdf.spacingActualText'`・`'pdf.encrypt'` のように頭に `pdf.` が付くものと、`'pages'` (`src/pdfRenderer.ts:4051`)・`'pdfa'`・`'pdfx.version'` (`src/pdfStandard.ts`) のように付かないものがある。`toPdf` では付かない | どの入口でも同じ書き方 (引数の中のパス。`typesetToPdf` は `pdf.` を付ける) にそろえる | B | 低 | `option` で場所を見分ける使い方が、オプションごとに変わる。値が変わるので B |
| E5 | `src/api.ts:794` `checkPdfOnlyOptions` | `PdfOptions.pages` は PDF を書く時に確認する (文書を全部組んだ後にエラー)。`imageMaxDpi`・`title` は確認しない (負の数・文字列は黙って無視) | `pages`・`imageMaxDpi`・`title` を組む前に確認する (`toPdf` でも) | A | 中 | `date` は組む前に確認しているのに、ほかは後か確認なし。型に合わない値だけを断るので A |
| E6 | `docs/library.md` の「投げるエラー」の表・`src/api.ts:91`〜`92` のコメント | 「`renderPage` の無いページ番号は `RangeError`」(実は失敗する Promise で、ほかの 2 つと同じ)。「知らない値は TypeError で拒否する」(実は `KumioriOptionError`) | 説明を実際の動きに直す (日英) | A | 低 | 説明の誤り |

### 2.5 公開の範囲 (出しすぎ・出し漏れ)

| 番号 | 場所 | いま | 案 | 壊れるか | 優先度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| X1 | `src/fontMapping.ts:462` `GenericFontKey` | `TypesetOptions.genericFonts` の型の鍵なのに、出していない | `index.ts` から出す | A | 中 | 使う側が `genericFonts` を組み立てる変数に型を付けられない |
| X2 | `src/types.ts:3249` `AreaType`・`:3264` `AreaBase`・`:3375` `BlockLikeArea` | 公開の Area の型が継ぐ・参照する型を出していない | 出す (少なくとも `AreaType`) | A | 中 | `switch (a.type)` の網羅や、Area を受ける関数の型に要る |
| X3 | `src/areaTree.ts:19` → `src/sourceRef.ts:14` `documentNodes(doc: LDocument)` | 公開の関数が内部の入力の木 `LDocument` を受ける。`LDocument` から 60 ほどの内部の型 (`LBlock`・`LTable` など) に届き、どれも出していない。公開の API から `LDocument` を手に入れる道も無い | 公開から外す (0.9 で `@deprecated`、1.0 で外す)。`sourceRef` は「同じ文書の Area と診断を結ぶ番号」とだけ説明する | B | 中 | 使えない関数を安定の約束に入れると、内部の木の形まで縛られる |
| X4 | `src/drawio/index.ts:24` `DrawioStencilRegistry` | 内部のクラス `StencilRegistry` をそのまま出す (内部の型 `DrawioImage`・`XEl` に届く。説明は「`add`・`addImage` 以外のメソッドは変わることがある」) | `add`・`addImage` だけの公開のインターフェースにする | B | 低 | 型が約束より広い。実験的なので minor でも直せる |
| X5 | `src/imageFormats.ts:74` `ImageFormatContext.limits` | 内部の型 `Limits` (出していない) | `Readonly<Required<KumioriLimits>>` で書く (同じ形) | A | 低 | プラグインの作者が型を参照できない |
| X6 | `src/nodeFonts.ts:165` `createFontLoader`・`:225` `createFileResolver` | `createFontLoader` の返す関数は `(spec)` だけで、2 つ目の引数 (`ResourceContext` の `signal`) を受けず、止めても取得を続ける。`createFileResolver` の設定は直書きの型で、名前が無い | 返す関数が `context.signal` を受けて取得に渡す。`FileResolverOptions` を出す | A | 中 | 止めるシグナルが既定のフォントの取得に届かない。型の名前が無いと設定を変数に置けない |
| X7 | `docs/library.md` の「安定のもの」の表 | 出している型のうち `ResourceContext`・`KumioriFile`・`KumioriFileData`・`HtmlDefaults`・`LinkPolicy`・`TypesetProgress`・`RenderPage*Options`・`DocumentOptions`・`Typesetter`・`FoCompat`・`MessageLang`・`PdfXOptions`・`PdfAOptions`・`KumioriErrorDetails`・`DiagnosticSource` などが表に無い (`design/api-stability.md` の 2.7 には書いた) | 表に足す (日英) | A | 低 | 説明書から約束の範囲が読めない |
| X8 | `src/types.ts:3816` `SystemFontSource.find` | 止めるシグナルを受けない | 2 つ目の引数に `ResourceContext` を足す | A | 低 | ほかの受け口 (`loadFont`・`resolveResource`) とそろえる。実験的 |

### 2.6 寿命と非同期

| 番号 | 場所 | いま | 案 | 壊れるか | 優先度 | 理由 |
| --- | --- | --- | --- | --- | --- | --- |
| L1 | `src/api.ts:1133` `Typesetter` | `releaseCaches` はキャッシュだけを手放し、読み込んだフォントは手放さない。`dispose` が無い (参照を捨てて GC を待つだけ) | `Typesetter.dispose()` を足す (フォント・キャッシュを手放し、後の呼び出しは `api/result-disposed` と同じ形のエラー) | A | 中 | 結果には `dispose` があるのに、より大きなもの (フォント) を持つタイプセッターに無い。エディターでフォントの組を替えるときに要る |
| L2 | `TypesetResult`・`Typesetter` | `Symbol.asyncDispose` を持たない | `[Symbol.asyncDispose]` を足す (`dispose` を呼ぶ。シンボルの無い実行環境では足さない) | A | 低 | `await using r = await typeset(…)` で手放し忘れを防げる |
| L3 | `src/areaTree.ts:195` `parseAreaTree` のコメント | 「読んだ木は、描く処理 (paintSheet・renderPdf) にそのまま渡せる」と、公開していない関数を指す | 公開の説明では「たどる・調べるためのもの (読み直した木から PDF を作る公開の API は無い)」と書く | A | 低 | 型の宣言のコメントは配る。無い API を約束しているように読める |

## 3. 壊れない直し (すぐ進めてよいもの)

優先度の順。どれも型の宣言・説明 (日英)・試験 (`test/apiStability.test.ts`・`test/docsTables.test.ts` など) を一緒に直す。

1. **D1** 既定のフォントの取得を止める道 (`loadFont` が `null` を返したら取得しない)。
2. **E1** 知らないオプションの名前を警告 `api/unknown-option` に出す (診断の名前を `docs/diagnostics.md` に足す)。
3. **S5** `DocumentOptions` に `fetchTimeoutMs`・`deflate` を足す (動きに型と説明を合わせる)。
4. **X1・X2** `GenericFontKey`・`AreaType`・`AreaBase`・`BlockLikeArea` を出す。
5. **S6** `RenderPageOptions.signal` と、`renderPage` のオプションの確認。
6. **E2・E3** 生の `TypeError`・`Error`・`RangeError` を、親を保ったまま `code` を持つ型にする。
7. **E5** `pages`・`imageMaxDpi`・`title` を組む前に確認する。
8. **X6** `createFontLoader` の関数が `signal` を受ける・`FileResolverOptions` を出す。
9. **D6** `DEFAULT_FONTS` を写して凍結する。
10. **S8** `fetchImages`・`fetchStyles` の関数が `Promise<boolean>` を返してもよいようにする。
11. **L1** `Typesetter.dispose()`。
12. **N1・N2** 別名 `messageLang`、`compat: 'ah'` (コマンドの `--compat ah` も)。
13. **D3・D4** `createFileResolver` の既定の範囲と、`lang` の既定の説明。
14. 低のもの: N3・N5〜N9 (別名と型の付け方)、S4・S7・S9・S11、D5、E6、X5・X7・X8、L2・L3。

## 4. 壊れる直し (利用者に相談するもの) と移り方の案

移り方の基本: 0.9.x (と 0.10 を出すならそれ) で新しい形を足して古い形を `@deprecated` にし、使ったときは警告の診断 (例: `api/deprecated-option`) を 1 件出す。1.0 で古い形を外す。
実験的なもの (S2・S10・X4、N4 の `PageBreakInfo`・`TypesetIssue`) は 1.0 の後も minor で変えてよいが、安定にする前に直すほうが手間が少ない。

| 番号 | 変えること | 移り方の案 | 優先度 |
| --- | --- | --- | --- |
| S1 | `typesetToPdfStream(text, output, options?, pdf?)` (タイプセッターも) | 0.9 で 2 つ目の引数の形を見て、`WritableStream` か関数なら新しい並び、オブジェクトか `undefined` なら古い並びとして受ける (どちらも実行時に見分けられる)。型は新しい並びと古い並びの多重定義にし、古い方を `@deprecated`。1.0 で古い並びを外す | 中 |
| X3 | `documentNodes` を公開から外す | 0.9 で `@deprecated` と説明の削除、1.0 で `index.ts` から外す (中の関数は残す)。使っている人がいないかを Tigral・Drupal の側で確認する | 中 |
| S3 | `pdfua.warnings`・`pdfx.warnings`・`pdfa.warnings` を非推奨にする | 0.9 で `@deprecated`、渡したら `api/deprecated-option`。1.0 で受けない (`pdfua` は `boolean` だけ)。それまでは今の動き | 中 |
| N4 | 0 から数えるページの番号を `pageIndex` にそろえる | 実験的な `PageBreakInfo.sheet`・`TypesetIssue.sheet` は 0.9 で `pageIndex` を足して両方を入れ、次の minor で `sheet` を外す。安定の `DiagnosticSource.page` は別名 `pageIndex` を足すだけにして、`page` は 1.0 でも残す (外すなら 2.0) | 中 |
| E4 | `KumioriOptionError.option` のパスの書き方をそろえる | 1.0 で一度にそろえ、変更履歴に「互換が変わる」と書く (移る間の二重の値は持てない)。`docs/library.md` に書き方の決まりを書く | 低 |
| D2 | `createFontLoader` の `log` の既定を「書かない」に | 1.0 で変える。変更履歴に書き、前と同じにするには `log: console.error` と書く | 低 |
| S2 | `breakLines(text, width, style?)` | 実験的。2 つ目の引数が数なら新しい並び、と見分けて両方を受け、次の minor で古い並びを外す | 低 |
| S10 | `drawio.fetchStencils` の文字列を非推奨に | 実験的。`stencilsUrl` と `fetchStencils: true` に書き換える。次の minor で外す | 低 |
| X4 | `DrawioStencilRegistry` を `add`・`addImage` だけのインターフェースに | 実験的。型だけを狭め、実体は今のクラスのまま (実行時は壊れない) | 低 |

## 5. 1.0 で固める前の論点

どれも、今の形を保つか変えるかを 1.0 の前に決めておきたいもの。変えるなら B。

1. **知らないオプションをエラーにするか** (E1 の続き)。警告で 1 リリース様子を見て、1.0 でエラー (`KumioriOptionError`) にするか。`limits`・`encrypt`・`snapshotDocument` はもうエラーなので、そろえるならエラー。設定のオブジェクトに別のものを混ぜて渡す使い方 (CLI の設定を広げて渡すなど) を壊す。
2. **`warnings` と `diagnostics` の二本立て**。`warnings` (文の配列) は `diagnostics` と同じ出来事で、文は約束の外。1.0 でも両方を持つか、`warnings` を `diagnostics` から作る読み取り専用の値にするか。あわせて、`toPdf`・`renderPageTo*` が後から `result.warnings`・`result.diagnostics` の配列に足す今の動き (組んだ後に配列が変わる) を約束に入れるか、呼び出しごとの結果に返すか。
3. **既定でネットワークに出ること**。`fetchImages`・`fetchStyles` は既定 `true`、既定のフォントは Google Fonts から取得する (D1)。ライブラリとして他人の文書を組む使い方が増えるなら、既定を「取得しない」にする手もあるが、ブラウザーで手軽に使う人には大きな変化。
4. **文の言語の既定** (D4)。いまは日本語に決め打ち。英語を既定にするか、実行環境のロケール (Node は `Intl`、ブラウザーは `navigator.language`) から決めるか。
5. **`createFileResolver` の `root`** (D3)。省くと機械のどのファイルも読む。1.0 で `root` を要るものにするか (`root: '/'` と書けば今と同じ)。
6. **`KumioriOptionError` が `KumioriError` の下でないこと**。`TypeError` を継ぐために別の系統にしている (`src/errors.ts` の冒頭)。1.0 で `instanceof KumioriError` 一本で見分けられるようにするなら、`TypeError` を継ぐのをやめる (B)。続けるなら、`args`・`source` を持たないことも含めて説明に書く。
7. **`pdfua` を組む設定に置くこと** (S4)。PDF/UA は組み方に効くので組む側に置いているが、PDF/X・PDF/A と並べて `PdfOptions` で指定したい人は多い。今の置き場を約束にするなら、理由を説明に書く。
8. **`compat` と `style` の 2 つの互換の指定**。XSL-FO は `compat`、HTML は `style` と分かれている。1.0 で 1 つの指定 (例: `compat: 'ah' | 'weasyprint' | 'vivliostyle' | 'spec'`) にまとめるか、今の 2 つを約束にするか (N2 の別名は、どちらに決めても使える)。
9. **API と コマンドの既定の違い**。`unreferencedCss` は API が `'user-stylesheet'`、コマンドが `'ignore'`。説明には書いてあるので今のままでよいか。
10. **PDF/X の既定の版** (D5)。`pdfx: {}` が X-3 (透明のフラット化・タグなし) になる。X-4 はプロファイルが要るので既定にしにくいが、`version` を要るものにする手もある (B)。
11. **Area Tree を読み直した後の使い道** (L3)。`serializeAreaTree`・`parseAreaTree` は安定にするが、読み直した木から PDF・SVG を作る公開の API は無い (フォントと画像は `resources` の SHA-256 だけ)。1.0 で「読み直した木は調べるためのもの」と約束に書くか、描画の API を足す予定を書くか。

## 6. 決定 (D-211・D-212。2026-12-02 利用者の答え)

- D-211: 壊れる直し 9 件は、移り方つきで 0.9 に入れる (新しい形を足し、古い形は @deprecated と警告。1.0 で外す)。実験的なもの (S2・S10・X4) も移り方つきにした。
  壊れない直し (D1・E1・S6・E2・E3・E5・S8・D6・L1・N1・N2) は全部入れた。1.0 で外す・変えるものは台帳の API-83〜88。
- D-212: 5 の論点 11 件は、全部推奨どおり。
  - 1 (知らないオプション): 0.9 は警告 `api/unknown-option`、1.0 で `KumioriOptionError` (台帳の API-89)。
  - 4 (文の言語の既定): 0.9 から実行環境のロケールで決める (`environmentMessageLang`。ja で始まれば日本語、ほかは英語)。画面は日本語に決める (`main.ts` の `setMessageLang('ja')`)。
    コマンドの決め方 (`detectMessageLang`。未設定・C は日本語) は変えていない。試験は `test/setupLang.ts` で日本語に決める。
  - 5 (`createFileResolver` の `root`): 0.9 は省いたら 1 度だけ `DeprecationWarning` (`KUMIORI_FILE_RESOLVER_ROOT`)。コマンドは非推奨の知らせを出さない中身 (`fileResolver`) を使う。1.0 で必須 (台帳の API-90)。
  - 2・3・6・7・8・9・10・11: 保つ。理由と約束を `docs/library.md` の「API の安定性」の「1.0 に向けて決めたこと」に書いた。3 は「ネットワークに出ずに組む」の節、8 は別名 `compat: 'ah'` (N2)。
