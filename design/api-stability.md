# 公開の API の「安定」と「実験的」の線引きの案

状態: 決まった (2026-11-26。0.9.0 の束 I1。利用者が要相談の 9 項目をどれも推奨で決め、ほかの行も案のとおり承った (決め D-129))。
印は同じ束で付けた: 型の宣言の `@experimental`、`docs/library.md`・`docs/cli.md` (日英)、CLI のヘルプ (`USAGE_JA`・`USAGE_EN`)、食い違いを見る試験 `test/apiStability.test.ts`。
0.9.0 のリリースの前に見直す (束 I2)。1.0-rc で約束の文にする。
台帳: 決め D-119 (束 A の後に案を作って承ってもらい、リリースの前に見直す (I2))、D-117 (0.9.0 の改ページの説明・検品の報告は初めは実験的)。
1.0 への展望の、1.0 の条件の 1「API の約束を固める」に当たる。同じ案の表のページ (非公開の Artifact): https://claude.ai/artifact/Fz1dJMwny9a1kkWZ8gz6Rg
土台: kumiori-dev の main f0e0f3a (0.8.0 の後、束 A の後)。

## 1. 分け方

| 分け | 1.0 からの約束 | 印 |
| --- | --- | --- |
| 安定 | semver のとおり。名前・引数・返す値の形・意味・既定の値を、major のバージョンの間は保つ。足す (オプション・フィールド・診断の名前・値) のは互換の内 | なし |
| 安定 (効き目は約束しない) | 安定と同じく、名前・型・「何をするか」は保つ。速さ・メモリ・中で何を再利用するかは約束しない (使わない設定にしても結果が同じものに限る) | なし。説明に「効き目は約束しない」と書く |
| 実験的 | 1.0 の後も、minor のバージョンで互換の無い形に変えることがある (変えたら変更履歴に「**互換が変わる (実験的)**」と書く)。patch のバージョンでは変えない。安定にしたら、変更履歴に書いて印を外す | 型の宣言の `@experimental`・説明書の「実験的」・CLI のヘルプの `[実験的]` |
| 別の番号で約束 | `PLUGIN_API_VERSION`・`AREA_TREE_SCHEMA_VERSION` で互換を示す (いまの `docs/library.md` の「2 つのバージョンの番号」) | 番号 |
| 約束の外 | どちらにも入れない (組版の結果・出力の中の作り・文言・出していないモジュール) | なし。説明書の「約束の外」に並べる |

理由の書き方: 作りが新しい・使う人が少ない・仕様 (他の形式) に追随する・使う側 (Tigral・Drupal の印刷プレビュー) が使っている、など。

安定の API で「互換が変わる」とするもの (1.0 の後は major だけ):

- 名前を消す・変える、引数・返す値の型を狭める (受ける側) か広げる (返す側)、意味を変える
- 既定の値を変える (`limits` の既定の値は除く。下の 2.3)
- 診断・エラーの名前 (`code`) を消す・別の意味に使う

互換の内とするもの: オプション・フィールド・関数・診断の名前を足す、受ける値を広げる、`TypesetProgress.phase` の値を足す、エラーの型をより細かい下の型にする (`instanceof` の親は保つ)。

## 2. ライブラリ (`kumiori`・`kumiori/node`・`kumiori/browser`)

### 2.1 入口の関数とタイプセッター

| もの | 案 | 理由 |
| --- | --- | --- |
| `typeset`・`typesetHtml`・`typesetFo`・`typesetToPdf` | 安定 | 0.1 からの入口。いまも安定 |
| `createTypesetter`・`Typesetter.typeset`・`Typesetter.typesetToPdf` | 安定 | 画面・CLI・使う側が毎回使う。いまも安定 |
| PDF のストリームの書き出し (`typesetToPdfStream`・`Typesetter.typesetToPdfStream`・`TypesetResult.toPdfStream`・`PdfOutput`・`TypesetPdfStreamResult`) | 安定 (Q1) | 0.7.0 から。CLI の PDF の既定の書き出し方で毎回使うが、いまは「変わりうる」 |
| `Typesetter.measureText`・`breakLines`・`TextStyle`・`MeasuredText`・`MeasuredLine` | 実験的 (Q3) | 0.8.0 で追加 (1.0 の機能 API-30)。0.9.0 の束 A でも値の確かめを直したばかり |
| メモリの見積もりと手放す API (`TypesetResult.memoryUsage`・`dispose`・`disposed`・`Typesetter.memoryUsage`・`releaseCaches`・`MemoryUsage`・`TypesetterMemoryUsage`・`TypesetterCacheDetail`・`ReleaseCacheKinds`) | 形は安定。`memoryUsage` の数え方と係数は約束の外 (Q2) | 0.8.0 で追加。Tigral・Drupal の印刷プレビューが使い始めた |
| `decodeDocumentText` | 安定 | 小さく、意味が決まっている (BOM・meta charset・XML 宣言) |
| `snapshotDocument`・`SnapshotOptions`・`DocumentSnapshot` | 実験的 | ブラウザーの DOM・シャドウツリー・CSSOM の挙動に追随する。使う人が少ない。診断 `snapshot/*` も持つ |
| 改ページの説明・組版の検品の報告 (0.9.0 の束 F で追加: `TypesetOptions.explainBreaks`・`AreaTree.pageBreaks`・`PageBreakInfo`・`PageBreakRule`・`TypesetOptions.inspect`・`TypesetResult.inspection`・`TypesetInspection`・`TypesetIssue`・`TypesetIssueKind`) | 実験的 | 決め D-117 (初めは実験的)。作りが新しい。`AreaTree.pageBreaks` は無くてもよい欄なので、`AREA_TREE_SCHEMA_VERSION` は上げない (`diagnostics`・`structure` と同じ扱い) |

### 2.2 組んだ結果 (`TypesetResult`・`TypesetPdfResult`)

| もの | 案 | 理由 |
| --- | --- | --- |
| `areaTree`・`pageCount`・`warnings`・`diagnostics`・`layoutMs`・`truncated` | 安定 | いまも安定。`warnings` は配列であることを約束し、文は約束の外 |
| `toPdf`・`renderPage`・`renderPageToSvg`・`renderPageToPng` の呼び方 | 安定 | いまも安定 |
| `RenderPageOptions.scale`・`devicePixelRatio`、`RenderPagePngOptions.dpi`・`signal`、`RenderPageSvgOptions.signal`・`idPrefix` | 安定 | 値の意味が単純 (`idPrefix` はいまどちらにも挙げていないので、安定と明記する) |
| `guides` (`RenderPageOptions`・`RenderPageSvgOptions`・`RenderPagePngOptions`) | 安定 (いまの説明書から変える) | 真偽値 1 つで意味は「仕上がり・塗り足しの線を描画する」。線の色・太さは約束の外にする。いまは「変わりうる」だが、変える理由が見当たらない |
| `RenderPageSvgOptions.pageHref` と、ページの SVG のリンクの書き方 | 実験的 | SVG の中の作りと一緒に変わりうる。使う人が少ない |
| `TypesetterCacheDetail.styles` (`releaseCaches({ styles: true })` の種類の名前も) | 実験的 | 0.9.0 の束 E で追加 (決め D-140)。前の文書の HTML のカスケードの結果の見積もり。カスケードの再利用の作り (何を持つか) と一緒に変わりうる |
| `TypesetPdfResult` の `pdf`・`pageCount`・`warnings`・`diagnostics`・`layoutMs`・`truncated` | 安定 | いまも安定 |

### 2.3 組み方のオプション (`TypesetOptions`・`TypesetterOptions`・`DocumentOptions`)

| もの | 案 | 理由 |
| --- | --- | --- |
| `name`・`kind`・`files`・`fonts`・`genericFonts`・`loadFont`・`style`・`pageSize`・`compat`・`print`・`lang`・`fetchImages`・`fetchStyles`・`fetchTimeoutMs`・`resolveResource`・`links`・`tagged`・`pdfua`・`documentLang`・`signal`・`onProgress`・`maxPages` | 安定 | いまも安定 |
| `limits` (`KumioriLimits`) | 安定 (名前)。既定の値は変わりうる | いまと同じ。既定の値は安全のために下げることがある。名前を足すのは互換の内 |
| `style` の値の名前 (`kumiori`・`browser`・`browser-margin`・`ah`・`vivliostyle`・`weasyprint`)・`compat` の値の名前 | 安定 (名前)。他の組版ソフトに合わせた組み方は約束の外 | 互換の指定の中身は、他の製品の動きに合わせて直し続ける |
| `unreferencedCss`・`diagnostics` (`ignore`)・`svgLanguages`・`spotColors` | 安定 (いまの説明書から変える) | どれも値の形が単純で、意味が仕様・CLI のオプションと結び付いている (`spotColors` は `--spot-colors`、`svgLanguages` は SVG 2 §5.6.5)。いまは「新しいオプション」として「変わりうる」にある |
| `deflate` | 安定 (効き目は約束しない) | `(data: Uint8Array) => Uint8Array` の形で、どのストリームに使うかは約束しない (束 M で PDF の書き出しを自前にしても形は変わらない) |
| `reuse` (`TypesetterOptions`) | 安定 (効き目は約束しない) | 既定 true の打ち消しのスイッチ。false で「前の文書の結果を持たない」意味だけを約束し、何を再利用するかは約束しない (1.0 の条件の 2 で、使っても結果が同じことを確かめる) |
| `imageCache` (`TypesetterOptions`) | 安定 (Q2) | `maxBytes` だけの形。Tigral・Drupal が使う |
| `systemFonts`・`SystemFontSource` とその下の型 | 使う側 (`systemFonts: createSystemFonts()`) は安定、受け口 (`SystemFontSource`・`SystemFontRequest`・`SystemFontMatch`・`SystemFontKind`) は実験的 (Q5) | `kumiori/node` の `createSystemFonts` はいま安定なのに、渡すオプションは「変わりうる」で食い違う |
| `plugins`・`PLUGIN_API_VERSION`・`KumioriPlugin`・`ImageFormat`・`ImageFormatContext`・`ImageFormatResult`・`MeasureFont` | 実験的 (Q6) | いまは `PLUGIN_API_VERSION` で別に約束している |
| `drawio`・`DrawioOptions`・`DrawioFile`・`DrawioFileData`・`DrawioStencilFetcher`・`DrawioStencilRegistry`・`createDrawioStencilRegistry`・`DRAWIO_MIME`・`isDrawio` | 実験的 | draw.io の形式と配布物 (図形ライブラリの版) に追随する。使う人が少ない。0.9.0 の束 L でも重い図を直す |

### 2.4 PDF の設定 (`PdfOptions`・`TypesetPdfOptions`)

| もの | 案 | 理由 |
| --- | --- | --- |
| `title`・`pdfx` (`PdfXOptions`)・`pdfa` (`PdfAOptions`)・`imageMaxDpi`・`date`・`signal`・`onProgress` | 安定 | いまも安定。PDF/X・PDF/A は ISO の規格の名前で決まる |
| `encrypt`・`PdfEncryptOptions`・`PdfPermissions` | 安定 (Q4) | 0.8.0 で追加 (1.0 の機能 OUT-98)。いまは「1.0 までに形を変えることがある」 |
| `TypesetPdfOptions.lowMemory` | 安定 (効き目は約束しない、いまの説明書から変える) | 真偽値 1 つで、出す PDF は同じ。束 D (組みながら描画する残り) で中の作りは変わるが、形は変わらない |

### 2.5 エラーと診断

| もの | 案 | 理由 |
| --- | --- | --- |
| `KumioriError`・`KumioriInputError`・`KumioriLimitError`・`KumioriFontError`・`KumioriPdfError`・`KumioriOptionError`・`isKumioriError`・`KumioriErrorDetails` | 安定 | いまも安定 |
| `ERROR_CODES`・`DIAGNOSTIC_CODES` とその名前、`Diagnostic` の形 (`code`・`severity`・`message`・`args`・`source`・`count`)・`DiagnosticSource` のフィールド | 安定 | `docs/diagnostics.md` の「約束」どおり (名前を変えない・別の意味に使わない)。`args` の名前は表に書いたものを保つ |
| 診断の `message`・`warnings` の文 | 約束の外 | 言い回しは直す。見分けるには `code` |
| 診断ごとの重大度 (`severity`) | minor で変えうる (Q8) | `--fail-on` の結果が変わる |
| `internal/*` の診断 | 約束の外 (名前は残す) | 中の誤りを知らせるもので、出る条件は約束しない |
| 実験的な機能の診断 (`snapshot/*`・draw.io の図の診断など) | 名前は安定 (`docs/diagnostics.md` の約束のとおり)。出る条件は機能と一緒に変わりうる | 名前の約束は機能によらず同じにする方が分かりやすい |

### 2.6 エリアツリー

| もの | 案 | 理由 |
| --- | --- | --- |
| `walkAreaTree`・`walkAreas`・`childrenOf`・`documentNodes`・`serializeAreaTree`・`parseAreaTree`・`AreaTreeFormatError`・`AreaNode`・`AREA_TREE_SCHEMA_VERSION` | 安定 | いまも安定 |
| `AreaTree` の下の型 (`SheetArea`・`PageArea`・`BlockArea`・`LineArea`・`GlyphArea`・`ImageArea` など、`AreaTree` を除く 36 の型) | 主な形 (`AreaTree.sheets` の並び・`type`・`x`・`y`・`width`・`height`・子の持ち方・`GlyphArea.text`) は安定、ほかは `AREA_TREE_SCHEMA_VERSION` (Q7) | いまは「フィールドの細部は変わりうる (`AREA_TREE_SCHEMA_VERSION` を上げる)」 |
| `AreaStructure`・`StructNode`・`ArtifactKind` (タグ付き PDF の構造) | 実験的 | PDF/UA の直しと一緒に、構造の持ち方を変えることがある |
| `AreaTree.pageBreaks`・`PageBreakInfo`・`PageBreakRule` (改ページの説明。`explainBreaks` のときだけある) | 実験的 | 0.9.0 の束 F で追加 (決め D-117・D-141)。無くてもよい欄なので `AREA_TREE_SCHEMA_VERSION` は 3 のまま (`diagnostics`・`structure` と同じ扱い) |

### 2.7 フォントと Node のモジュール

| もの | 案 | 理由 |
| --- | --- | --- |
| `DEFAULT_FONTS` の形・`FontSpec` | 安定 (形)。どのフォントを使うかは変わりうる | いまと同じ |
| `kumiori/node` の `createFontLoader`・`createFileResolver`・`defaultFontCacheDir`・`looksLikeFont`・`FontLoaderOptions` | 安定 | いまも安定。CLI が使う |
| `kumiori/node` の `createSystemFonts`・`systemFontDirs`・`SystemFontOptions` | 安定 (Q5) | 使う側 |
| 型 `KumioriFile`・`KumioriFileData`・`HtmlDefaults`・`LinkPolicy`・`ResourceContext`・`TypesetProgress`・`FoCompat`・`MessageLang`・`Typesetter`・`TypesetterOptions`・`DocumentOptions` | 安定 (それぞれの持ち主の分けに従う) | |

### 2.8 パッケージの形

| もの | 案 | 理由 |
| --- | --- | --- |
| `exports` の 3 つの入口 (`.`・`./node`・`./browser`)・ES モジュールであること・`bin` の `kumiori` | 安定 | |
| `kumiori/browser` の中の別ファイル (`chunks/` の名前と分け方)・大きさ | 約束の外 | ビルドで変わる |
| `src/index.ts`・`src/node.ts` から出していないもの (`dist-lib` の中の別のモジュールを直に読むものを含む) | 約束の外 | いまと同じ |
| 動く Node の下限 (22.12.0) | 保守の終わった版は minor で外す (Q9) | 0.7.0 で Node 20 を外した |

## 3. コマンド (CLI)

| もの | 案 | 理由 |
| --- | --- | --- |
| 入力と出力: 入力のファイル・`-`・`-o`・`--format`・`--pages`・`--dpi`・`--fo`・`--xhtml`・`--base`・出力の名前の決め方 (`a-2.svg`・`a.html.pdf`・`.2`) | 安定 | スクリプトから呼ぶ人が頼る |
| スタイルとフォント: `--css`・`--style`・`--compat`・`--page-size`・`--print`・`--font`・`--font-dir`・`--font-cache`・`--no-font-cache`・`--generic-font`・`--spot-colors`・`--svg-lang` | 安定 | ライブラリの安定のオプションに対応する |
| PDF: `--pdfx`・`--pdfa`・`--output-profile`・`--output-condition`・`--tagged`・`--no-tagged`・`--pdfua`・`--document-lang`・`--image-max-dpi` | 安定 | |
| 取得と安全: `--no-fetch-images`・`--no-fetch-styles`・`--no-outside-files`・`--link-schemes`・`--link-launch`・`--link-relative`・`--max-pages`・`--limit` | 安定 | |
| 診断: `--diagnostics json` の 1 行の JSON のキー (`input`・`code`・`severity`・`message`・`args`・`source`・`count`・`name`)・`--ignore-warning`・`--fail-on`・`--verbose` | 安定 | 機械で読む形 |
| 終了コード (0・1・2) | 安定 | |
| 環境変数 `KUMIORI_LANG`・`KUMIORI_FONT_CACHE`・`SOURCE_DATE_EPOCH` | 安定 | |
| `--help`・`--version`・`--lang`・`--watch`・`--low-memory` | 安定 (`--low-memory` は効き目は約束しない) | |
| `--encrypt`・`--user-password`・`--owner-password`・`--deny` | 安定 (Q4) | |
| `--system-fonts` | 安定 (Q5) | 使う側 |
| `--plugin`・`--plugin-option` | 実験的 (Q6) | |
| `--no-drawio`・`--drawio-stencils`・`--drawio-stencils-url`・`--fetch-drawio-stencils` | 実験的 | ライブラリの `drawio` と同じ |
| 0.9.0 で追加した改ページの説明・検品の報告の JSON の書き出し (`--explain-breaks`・`--inspect`。`.breaks.json`・`.inspect.json`) | 実験的 | 決め D-117 |
| 変換の報告の文 (`a.pdf: 3 ページ …`)・`--list-limits`・`--help` の文の書き方 | 約束の外 | 人が読む文 |

## 4. 約束の外 (いまの「変わりうるもの」から引き継ぐもの)

- 組版の結果そのもの (文字・線・画像の位置や形)。変わるバージョンでは、変更履歴に「**組版の結果が変わる**」と書く (いまと同じ)
- 書き出した PDF・SVG・PNG の中の作り (オブジェクトの並び・要素の組み方・圧縮)。同じ入力・同じバージョンでの再現 (`SOURCE_DATE_EPOCH`・`PdfOptions.date`) は約束する
- 警告と診断の文、変換の報告の文、エラーの `message`
- 上限 (`limits`) の既定の値、メモリの見積もりの数え方と係数
- 出していないモジュール

## 5. 要相談の項目 (D-129 で、どれも推奨に決まった)

| 番号 | 項目 | 選択肢 | 推奨 |
| --- | --- | --- | --- |
| Q1 | PDF のストリームの書き出し (`typesetToPdfStream` ほか) | (a) 安定 (呼び方・`PdfOutput` の形 (`WritableStream<Uint8Array>` か、塊を受ける関数。返した Promise を待つ)・結果の `bytes`。塊の大きさと書く順は約束の外) / (b) 実験的のまま | (a)。CLI が 0.7.0 から毎回使い、形は 2 つのバージョンで変わっていない。束 D の「待たない」の直し (OUT-121) は意味を正す直しで、形は変えない |
| Q2 | メモリの API (`memoryUsage`・`dispose`・`disposed`・`releaseCaches`・`imageCache`) | (a) 手放す API (`dispose`・`disposed`・`releaseCaches` と種類の名前・`imageCache.maxBytes`) は安定、見積もりの数 (`memoryUsage` の値と内訳) は形だけ安定で、数え方と係数は約束の外 / (b) 全部安定 / (c) 全部実験的 | (a)。Tigral・Drupal の印刷プレビューが使い始めたので、呼び方は保つ。見積もりの数は、作りを直すたびに変わる |
| Q3 | 文字列を測る API (`measureText`・`breakLines`) | (a) 安定 (1.0 の機能として入れたので) / (b) 実験的 (出たばかりで、使う人の声がまだ無い。`TextStyle` に足すものが見えない) | (b)。`TextStyle` の形 (CSS の名前の部分集合) は 1.0 の後にも足したいものが出そうで、足すだけなら互換の内だが、値の読み方 (束 A で厳しくした) をまた変えうる。利用者が 1.0 の機能として約束したいなら (a) |
| Q4 | PDF の暗号化 (`encrypt`・`--encrypt` ほか) | (a) 安定 (`userPassword`・`ownerPassword`・`permissions` の名前。暗号の方式 (AES-256・R 6) は約束の外) / (b) 実験的 | (a)。形は ISO 32000-2 §7.6 の権限に沿った小さなもので、変える理由が見当たらない。電子署名 (OUT-99) は 1.0 の後に足すが、別のオプションにできる |
| Q5 | OS のフォント (`systemFonts`・`SystemFontSource`・`createSystemFonts`・`systemFontDirs`・`--system-fonts`) | (a) 使う側 (`systemFonts: createSystemFonts()`・`--system-fonts`) は安定、自分で作る受け口 (`SystemFontSource`・`SystemFontRequest`・`SystemFontMatch`・`SystemFontKind`) は実験的 / (b) 全部安定 / (c) 全部実験的 (`createSystemFonts` も) | (a)。結果が機械で変わる機能で、選び方は直し続けるが、呼び方は単純。受け口は fontconfig 以外の探し方を足すと変わりうる |
| Q6 | プラグイン (`plugins`・`--plugin`) | (a) いまのまま `PLUGIN_API_VERSION` で約束する (受け口を変えたら番号を上げ、合わないプラグインを拒否する。semver の外) / (b) 実験的と印を付け、番号も残す / (c) 安定 | (b)。いまは画像の形式だけで、ほかの種類 (1.0 の後) を足すときに受け口の形が変わりうる。番号があるので、壊れたときに黙って動かないことは保てる |
| Q7 | エリアツリーの型 (`AreaTree` の下) | (a) いまのまま (細部は変わりうる。`AREA_TREE_SCHEMA_VERSION` を上げる) / (b) 主な形 (`kind`・位置と大きさ (`x`・`y`・`width`・`height`)・子の持ち方・ページとシートの並び・`GlyphArea` の文字) は安定、ほかのフィールドは (a) のまま / (c) 全部安定 | (b)。読む人が頼るのは主な形で、細部 (罫線・背景・注釈・フォームの欄など) は CSS の対応を広げるたびに変わる |
| Q8 | 診断の重大度 | (a) 重大度を変えるのは互換が変わる (安定) / (b) 重大度は minor で変えうる (変えたら変更履歴に書く) | (b)。誤って warning にしたものを error に直すことがある (`--fail-on` の結果が変わるので、変更履歴に名前を書く) |
| Q9 | 動く Node の下限 | (a) 下限を上げるのは major だけ / (b) Node の保守が終わった版は minor で外す (変更履歴に「**互換が変わる**」と書く。0.7.0 と同じ) | (b)。Node 22 の保守は 2027 年 4 月に終わる。major を上げずに 24 へ移れる |

## 6. 印の付け方 (束 I1 で付けた)

### 6.1 型の宣言

- 実験的なものの宣言 (関数・型・インターフェースのフィールド) のコメントに、TSDoc の `@experimental` を付ける。
  説明の終わりに 1 段落「実験的: 1.0 の後も minor のバージョンで変わることがあります。」と書く (`@experimental` を表に出さないエディターでも見えるように。初めの行に書くと、API リファレンスの一覧の要約が全部同じ文になるので、終わりにした)。
  英語のコメントは無いので、日本語の文だけにする (API リファレンスは日本語)。
- 安定のインターフェースの中の実験的なフィールド (`TypesetOptions.drawio`・`RenderPageSvgOptions.pageHref` など) は、フィールドに付ける。
- 実験的なものだけを返す・受ける型 (`DrawioOptions` など) は、型にも付ける。
- TypeDoc (`tools/api-docs`) は、`@experimental` を既定の modifier tag として読み、API リファレンスに「Experimental」の印を出す (`npm run docs:api` で確かめた)。
- 試験 `test/apiStability.test.ts`: src の `@experimental` の付いた宣言 (トップレベルは名前、インターフェースの中は「型.名前」。入口の別名 `A as B` は B) と、`docs/library.md`・`docs/en/library.md` の「実験的なもの」の表の 1 列目が同じこと、`--help` の `[実験的]`・`[experimental]` の行と、`docs/cli.md`・`docs/en/cli.md` の表の説明が「(実験的)」で始まる行と、`docs/library.md` (日英) の「コマンドでは、」の行のオプションが同じこと。

### 6.2 説明書 (`docs/library.md`・`docs/en/library.md`・`docs/cli.md`・`docs/en/cli.md`)

- 「API の安定性」の節を、安定・実験的・別の番号・約束の外の 4 つに書き直した (1.0-rc で確定。束 I2 で見直す)。
- 実験的な機能の節 (draw.io の図・プラグイン・文字列を測る・snapshotDocument) の初めに 1 行「(実験的) 1.0 の後も minor のバージョンで変わることがあります。」を書く (見出しは変えない。ほかの文書からのリンクの名前が変わるため)。英語版は「(Experimental) may change in a minor version even after 1.0.」。
  いまの「1.0 までに形を変えることがあります」は、暗号化は「暗号の方式は約束の外」、メモリの見積もりは「数え方と係数は約束の外」にした。
- オプションの表 (組み方のオプションの節) の、実験的なオプション (`drawio`・`plugins`・`pageHref`) の説明の初めに「(実験的)」を付け、`systemFonts` の行に受け口が実験的なことを書く。
- `docs/cli.md` のオプションの表の、実験的なオプションの説明の初めに「(実験的)」を付け、「オプション一覧」の初めと、draw.io の図・プラグインの節の初めに書く。

### 6.3 CLI のヘルプ (`--help`)

- `USAGE_JA`・`USAGE_EN` (`src/cli.ts`) の、実験的なオプションの行の終わりに `[実験的]`・`[experimental]` を付ける。
- 実行の時に警告は出さない (毎回出ると、スクリプトの出力が汚れる。`--fail-on warning` にも当たる)。

### 6.4 変更履歴

- 実験的なものを互換の無い形に変えたら「**互換が変わる (実験的)**」、安定にしたら「実験的の印を外した」と書く。

## 7. 0.8.0 の説明書から変えた所 (`docs/library.md` の「API の安定性」)

- 「変わりうる」から安定へ: `guides`・`idPrefix` (明記)・`unreferencedCss`・`diagnostics`・`svgLanguages`・`spotColors`・`deflate`・`reuse`・`lowMemory` (`deflate`・`reuse`・`lowMemory` は効き目は約束しない)。
- 要相談の結果 (D-129): Q1 ストリームの書き出しは安定、Q2 メモリの API は形を安定 (数え方と係数は約束の外)、Q3 文字列を測る API は実験的、Q4 暗号化は安定 (方式は約束の外)、Q5 OS のフォントは使う側が安定で受け口が実験的、Q6 プラグインは実験的 (`PLUGIN_API_VERSION` も残す)、Q7 エリアツリーは主な形を安定、Q8 診断の重大度は minor で変えうる、Q9 Node の下限は保守の終わった版を minor で外す。
- 新しく実験的と明記したもの: `snapshotDocument`・draw.io・`pageHref`・タグ付き PDF の構造の型 (`AreaTree.structure`・`AreaStructure` ほか)。0.9.0 の改ページの説明と検品の報告は、束 F で足すときに `@experimental` を付け、「実験的なもの」の表に足す (試験が照らす)。
