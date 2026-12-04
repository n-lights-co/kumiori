# AH Formatter の拡張・オプションと Kumiori の差 (TODO-43・D-173)

アンテナハウスの AH Formatter の公開のオンラインマニュアル (https://www.antenna.co.jp/AHF/help/ja/ の「拡張仕様」「フロート」「見開き」「オプション設定ファイル」
「コマンドラインインターフェース」「PDF 出力」「フォント」「ハイフネーション」。2026-11-29 に取得) と、Kumiori の main 26d785a を照らした結果。
Kumiori に無く、0.9.0 の計画 (台帳の束の並び) にも `docs/BACKLOG.md` にも無いものを、機能ごとにまとめた。
中身は自分の言葉で書き、マニュアルの文は引用しない。どれに対応するかは、利用者が選ぶ (選ぶまで作らない)。

## 1. 調べ方

- 名前の照らし合わせ: マニュアルの拡張の節から `axf:` の名前 364・`-ah-` の名前 324 を抜き出し、`src` に出る名前と比べた。
- 試し組み (裏付け): `axf:` の属性 329 個を、`fo:simple-page-master`・`fo:region-body`・`fo:page-sequence`・`fo:block`・`fo:inline`・`fo:table`・`fo:table-cell`・
  `fo:block-container`・`fo:basic-link` に書いた FO を `--compat antenna` で組み、`fo/unsupported` の警告に名前だけで出るもの (どの要素でも 1 度も尋ねないもの) を集めた
  (260 個。そのうち、注釈・フォームの欄・しおり・斜めの罫線・背景の大きさなど、別の属性の値が正しいときだけ尋ねるものは、文書 (`docs/xslfoImport.md`) と src で確かめて「ある」に戻した)。
  `-ah-` は、CSS の読み込みが接頭辞の付いた知らないプロパティを警告に出さない (下の 3.8) ので、src の名前と、標準の CSS の同じ働きのプロパティを読むかで確かめた。
- コマンドの選択肢 (`-pdfver`・`-peb`・`-pidc` など約 110)、オプション設定ファイルの組版・フォント・PDF の設定 (約 250 の属性) は、`docs/cli.md`・`src/api.ts` の `PdfOptions`・`TypesetOptions` と照らした。
- 「計画にある」は、0.9.0 の計画 (https://claude.ai/artifact/MRbm7LYDz86yiiPHPmaJAk) の束と、`docs/BACKLOG.md` の行。

## 2. 依頼で名指しされた 6 つ

| 機能 | Kumiori の今 | 標準 | 大きさ | 勧め |
| --- | --- | --- | --- | --- |
| PDF の画像の解像度を下げる・再圧縮する | 一部ある。`imageMaxDpi` (`--image-max-dpi`) は JPEG だけを、置かれる大きさに対して縮めて符号化し直す (PDF が小さくなるときだけ)。PNG・GIF・TIFF・WebP などは縮めず、可逆の圧縮のまま。JPEG の画質の指定、写真の PNG を JPEG にする指定、カラー・グレー・白黒で分けた指定は無い | 無い (PDF の作り方の設定) | 中 | **0.9.0 で作る**: `imageMaxDpi` を JPEG 以外のラスター画像にも当てる (縮めて可逆の圧縮のまま。小〜中)。**1.0 の後**: JPEG の画質・可逆の画像を JPEG にする・色の種類で分ける設定 (見た目が変わる選択なので、使う声を待つ) |
| 利用者が禁則の文字を足す・外す | 無い。`axf:append-non-starter-characters`・`axf:append-non-end-of-line-characters`・`axf:except-non-starter-characters`・`axf:except-non-end-of-line-characters` (と `-ah-` の同じ名前) は読まない。行頭禁則の緩め方は `axf:line-break`・CSS の `line-break` の段階だけ | CSS は `line-break` の段階だけ (文字を名指しする仕組みは無い) | 小〜中 | **0.9.0 で作る**: 接頭辞の付いた拡張なので、どのモードでも読む (CLAUDE.md)。XSL-FO の `axf:` と CSS の `-ah-` の両方。和文の組版に直に効く |
| ハイフネーションの例外の語の登録 | 無い。パターンだけで分ける。文書の中の SOFT HYPHEN (`&shy;`) は効く | 無い (CSS Text 4 にも例外の一覧は無い) | 中 | **0.9.0 で作る**: ライブラリのオプション (言語ごとの語と分け方) と、`--hyphenation-exceptions <ファイル>` の CLI。FO の `axf:hyphenation-info` (文書の中の例外の宣言) もあわせて読む。マニュアルの例外辞書のファイルの形をそのまま読むかは、作るときに決める |
| フォント名の置き換え表 | 無い。総称のファミリーだけ `--generic-font` で選べる。`font-family="MS Mincho"` のように、手元に無いフォントの名前は既定のフォントに落ちる | CSS では `@font-face` の `src: local()` で名前を付け替えられる (HTML だけ) | 小 | **0.9.0 で作る**: `--font-alias "MS Mincho=Noto Serif JP"` とライブラリのオプション。XSL-FO にはフォントの宣言が無いので、AH Formatter 向けの FO を別の環境で組むときに効く |
| フォントの埋め込みの制御 | いつも、使った字形だけの部分のフォントを埋め込む (標準の 14 フォントも埋め込む)。埋め込まない・全部を埋め込む・使った割合で切り替える指定は無い | 無い | 小〜中 | **作らない** (埋め込まない指定は PDF/X・PDF/A・PDF/UA に合わない。受け取った側で直す用の全部の埋め込みは、声があれば 1.0 の後) |
| PDF のバージョンの指定 | 1.7 に決め打ち (PDF/X-1a は 1.3、X-3 は 1.4、X-4 は 1.6)。選ぶ指定は無い | — | 小 | **作らない** (1.3〜1.6 を選ぶ利点が小さい。PDF 2.0 は計画にある: OUT-127) |

## 3. 無いもの (機能ごと)

列: 印刷 = 印刷・組版の結果に効くか (◎ 強く効く・○ 効く・△ 画面や操作だけ)、標準 = CSS・XSL-FO・PDF に同じ働きのものがあるか、大きさ = 小 (半日まで)・中 (1 日ほど)・大 (数日)。

### 3.1 和文の組版 (XSL-FO)

| 機能 | 何をするか | 印刷 | 標準 | 大きさ | 勧め |
| --- | --- | --- | --- | --- | --- |
| ルビの要素 (`axf:ruby`・`axf:ruby-base`・`axf:ruby-text`) | 親文字とルビの文字を要素で書く。いまは要素ごと捨てる (互換モードの「小さな字のブロック + 親文字のブロック」の読み替えだけがある) | ◎ | XSL-FO 1.1 に無い (CSS には ruby がある。組版の受け皿はすでにある) | 中 | **0.9.0 で作る**: 和文の FO で使われる。受け皿 (`LRuby`) に渡す |
| 圏点 (`axf:text-emphasis-style`・`-color`・`-position`・`-skip`・`-offset`・`-font-*`) | 文字の上 (縦書きは右) に点を打つ | ◎ | XSL-FO に無い (CSS の `text-emphasis` は HTML で読む) | 小 | **0.9.0 で作る**: HTML の受け皿に渡す。`-offset`・`-font-*` (点の位置と点の字の形) は CSS に無い分で、受け皿を少し広げる |
| 縦中横 (`axf:text-combine-horizontal`) と文字の向き (`axf:text-orientation`) | 縦書きの中で数字などを横に並べて 1 文字分に収める / 縦書きの文字を立てるか寝かせるか | ◎ | XSL-FO に無い (CSS の `text-combine-upright`・`text-orientation` は HTML で読む) | 小 | **0.9.0 で作る**: HTML の受け皿に渡す |
| 漢数字 (`axf:number-transform`・`axf:number-type`・`axf:kansuji-*`) | 本文の数字の並びを漢数字にする (「123」→「百二十三」「一二三」) | ○ | 無い (CSS は番号の書式の `@counter-style` だけ) | 中 | 1.0 の後 |
| 約物と数字の間 (`axf:abbreviation-character-count`・`axf:intrude-into-punctuation`・`axf:letter-spacing-side`・`axf:auto-letter-spacing`・`axf:justify-nbsp`) | 略語の後ろで改行しない字数、約物への食い込み、字間を足す側、行に合わせて字間を自動で広げる、NBSP を両端揃えで伸ばすか | ○ | 一部 CSS Text 4 にある (`text-spacing` など) | 小〜中 | 1.0 の後 |

### 3.2 行・段落・揃え (XSL-FO)

| 機能 | 何をするか | 印刷 | 標準 | 大きさ | 勧め |
| --- | --- | --- | --- | --- | --- |
| 下線・取り消し線の色・線種・太さ (`axf:text-line-color`・`-style`・`-width`)、下線の位置 (`axf:text-underline-position`・`axf:vertical-underline-side`) | 飾り線の見た目と位置を指定する | ○ | XSL-FO に無い (CSS の `text-decoration-*`・`text-underline-position` は HTML で読む。CSS の `-ah-text-line-width` などは読む) | 小 | **0.9.0 で作る**: CSS の側はすでに読むので、FO の名前を同じ受け皿に渡す |
| 文字の縁取り (`axf:text-stroke`・`-color`・`-width`。CSS の `-ah-text-stroke`・`-webkit-text-stroke`) | 文字の輪郭に線を引く (白抜き文字・見出しの飾り) | ◎ | 標準の CSS には無い (`-webkit-text-stroke` は互換の仕様 Compat Standard にある) | 小〜中 | **0.9.0 で作る**: PDF の文字の描画のモード (塗りと線) で描ける |
| 最初の行の揃え (`axf:text-align-first`)、文字列での揃え (`axf:text-align-string`・XSL-FO の `text-align` の `<string>`)、行の長さをそろえる (`axf:balanced-text-align`)、最後の行の行間の調整 (`axf:adjust-last-line-spacing`)、詰めた最後の行の揃え (`axf:condensed-text-align-last`) | 段落の揃えの細かい指定 | ○ | 文字列の揃えは XSL-FO 1.1 §7.16.9・CSS Text 4 にある (いまは start として組む)。行の長さをそろえるのは CSS の `text-wrap: balance` (HTML で読む) | 小〜中 | 1.0 の後 (`axf:balanced-text-align` は HTML の受け皿に渡すだけなら小) |
| タブ (`axf:tab`・`axf:tab-stops`・`axf:tab-align`・`axf:tab-treatment`・`axf:tab-overlap-treatment`) | 行の中に位置を決めたタブを置き、そこに揃える | ○ | 無い (CSS は `tab-size` だけ) | 中 | 1.0 の後 |
| ハイフネーションの細かい指定 (`axf:hyphenation-zone`・`axf:hyphenate-caps-word`・`axf:hyphenate-hyphenated-word`・`axf:hyphenation-minimum-character-count`・`axf:double-hyphen-translineation`・`axf:soft-hyphen-treatment`) | 行末のどれだけの空きでハイフネーションするか、大文字の語・ハイフンを含む語を分けるか、ポルトガル語などの行頭のハイフンの繰り返し | ○ | `hyphenate-limit-zone` は CSS Text 4 にある (HTML で読む)。ほかは無い | 小 | **0.9.0 で作る** (2 の例外の語と一緒に。`axf:hyphenation-zone` は HTML の受け皿に渡す) |
| 改行の細かい指定 (`axf:word-break`・`axf:word-wrap`・`axf:url-break`・`axf:text-overflow`) | 語の中の改行・URL の改行の位置・はみ出した行の省略記号 | ○ | CSS の `word-break`・`overflow-wrap`・`text-overflow` (HTML で読む) | 小 | 1.0 の後 (FO の名前を受け皿に渡すだけ。声があれば 0.9.0 の小さな束に入れられる) |
| 文字列の置き換え (`axf:text-replace`・`axf:quotetype`・`axf:normalize`・`axf:text-treat-as`) | 組む前に文字を置き換える・引用符の形・Unicode の正規化 | ○ | `quotes` は CSS にある。ほかは無い | 中 | 1.0 の後 |
| ページの先頭の段落 (`axf:text-indent-if-first-on-page`・`axf:suppress-if-first-on-page`)、ここで字下げ (`axf:indent-here`)、ぶら下がりの範囲 (`axf:flush-zone`)、リーダーの伸ばし方 (`axf:leader-expansion`) | ページの先頭に来たときだけ字下げを変える・消す、ぶら下げ字下げの位置を行の中で決める | ○ | 無い | 小 | 1.0 の後 |
| アラビア語のカシーダ (`axf:text-kashida-space`) | 両端揃えをカシーダで伸ばす割合 | ○ | CSS の `text-justify` にカシーダの指定は無い | 中 | 1.0 の後 |

### 3.3 ページ・ページ番号・脚注・表 (XSL-FO)

| 機能 | 何をするか | 印刷 | 標準 | 大きさ | 勧め |
| --- | --- | --- | --- | --- | --- |
| 見開きのページマスター (`axf:spread-page-master`・`axf:spread-region`) | 2 ページをまたぐ 1 つのリージョンに組む (見開きの表・図) | ◎ | 無い | 大 | 1.0 の後 |
| ページの並びの細かい指定 (`axf:assumed-page-number`・`axf:repeat-page-sequence-master`・`axf:reverse-page`・`axf:reverse-page-number`) | 組む前に仮のページ番号を置く、ページマスターの並びを繰り返す、ページを逆の順に出す | ○ | 無い | 小〜中 | 1.0 の後 |
| ページ番号の前後 (`axf:page-number-prefix`・`axf:suppress-folio-prefix`・`axf:suppress-folio-suffix`) と、索引の拡張 (`axf:merge-sequential-page-numbers`・`axf:suppress-duplicate-page-number`・`axf:index-page-citation-range-f-suffix`・`-ff-suffix`) | ページ番号の頭の文字、索引で続くページをまとめる・重なりを消す・「f.」「ff.」を付ける | ○ | XSL-FO 1.1 の索引の要素はある (Kumiori も読む)。この拡張は無い | 中 | 1.0 の後 |
| 多分冊の PDF (`axf:output-volume-info`・`axf:output-volume-break`・`axf:output-volume-filename`・`axf:initial-volume-number`) | 1 つの FO から、分冊ごとの PDF を書き出す | ○ | 無い | 中 | 1.0 の後 (API の形を決める必要がある。台帳の API-29 (複数の文書をつなぐ) と一緒に考える) |
| 脚注の細かい指定 (`axf:footnote-max-height`・`axf:footnote-align`・`axf:footnote-keep`・`axf:suppress-duplicate-footnote`、表のヘッダー・フッターの中の脚注を繰り返す `axf:repeat-footnote-in-table-header`・`-footer`) | 脚注の領域の高さの上限、脚注の揃え、参照と同じページに置く強さ、同じ脚注を 1 度だけにする | ○ | 無い (CSS の `footnote-policy` は HTML で読む) | 中 | 1.0 の後 |
| 表の細かい指定 (`axf:table-row-orphans`・`axf:table-row-widows`・`axf:repeat-cell-content-at-break`・`axf:table-cell-repeated-marker`・`axf:retrieve-table-rows`・`axf:table-auto-layout-limit`) | ページの末・頭に残す行の数、分けたセルの中身を次のページでも繰り返す | ○ | 無い | 中 | 1.0 の後 |
| 大きさで決める keep (`axf:keep-together-within-dimension`・`-within-inline-dimension`) | 決めた大きさより小さいときだけ分けない | ○ | 無い | 小 | 1.0 の後 |
| 段の番号 (`axf:column-number-format`)、FO の段罫の長さ・位置 (`axf:column-rule-length`・`axf:column-rule-align`・`axf:column-rule-display`。CSS の `-ah-` は読む) | 段罫の細かい指定 | ○ | 無い | 小 | 1.0 の後 |

### 3.4 ボックス・罫線・背景・画像 (XSL-FO)

| 機能 | 何をするか | 印刷 | 標準 | 大きさ | 勧め |
| --- | --- | --- | --- | --- | --- |
| ブロックの変形 (`axf:transform`・`axf:transform-origin`) | ブロックを回す・傾ける・伸ばす | ○ | CSS の `transform` (HTML で読む)。XSL-FO は `reference-orientation` (90 度ずつ) だけ | 中 | 1.0 の後 |
| 罫線の形 (`axf:border-wave-form`・`axf:border-connection-form`・`axf:border-double-thickness`・`axf:border-triple-thickness`) | 波線の形、角のつなぎ方、二重線・三重線の線の太さの割合 | ○ | 無い | 小〜中 | 1.0 の後 |
| 背景の範囲 (`axf:background-clip`・`axf:background-origin`)、背景の画像の解像度・種類 (`axf:background-image-resolution`・`axf:background-content-type`) | 背景を塗る範囲と、置く基準のボックス | ○ | CSS の `background-clip`・`background-origin` (HTML で読む) | 小 | 1.0 の後 (受け皿に渡すだけ) |
| 画像の指定 (`axf:image-resolution`・`axf:image-orientation`・`axf:image-smoothing`) | 画像の解像度、Exif の向き、拡大したときのなめらかさ | ○ | CSS の `image-resolution`・`image-orientation`・`image-rendering` (HTML で読む) | 小 | 1.0 の後 (受け皿に渡すだけ) |
| はみ出しの処理 (`axf:overflow-replace`・`axf:overflow-limit`・`-limit-block`・`-limit-inline`・`axf:overflow-align`・`axf:inline-overflow-align`)、詰め込みの字間・字幅 (`axf:overflow-condense-limit-letter-spacing`・`-limit-font-stretch`) | はみ出した中身を決めた文字に替える、はみ出しを許す量、詰め込みで字間・字幅も縮める | ○ | 無い | 中 | 1.0 の後 (詰め込みの字間・字幅は、すでに未対応として警告に出している) |

### 3.5 PDF の機能 (XSL-FO の拡張とコマンドの選択肢)

| 機能 | 何をするか | 印刷 | 標準 | 大きさ | 勧め |
| --- | --- | --- | --- | --- | --- |
| トンボの細かい指定 (辺ごとの塗り足し `axf:bleed-top` など、辺ごとのトンボの位置 `axf:crop-offset-top` など、`axf:printer-marks-line-color`・`-line-length`・`-over-content`・`-spine-width`・`-zero-margin`、`axf:crop-area-visibility`) | 辺ごとに違う塗り足し・トンボの位置、トンボの線の色・長さ、背の幅 (表紙の背のトンボ)、仕上がりの外を見せるか | ◎ | CSS の `@page` の `bleed`・`marks` は 4 辺共通 | 小 | **0.9.0 で作る**: 入稿の PDF に直に効く。今の `axf:printer-marks`・`axf:bleed`・`axf:crop-offset` の受け皿を広げる |
| オーバープリントの指定 (`axf:overprint`) | 要素ごとに、下の色を抜かずに重ねて刷る | ◎ | 無い (Kumiori は PDF/X のとき、K だけの黒の小さい字と細い線に自動でノセを付ける) | 小〜中 | 1.0 の後 (入稿で使う人の声を待つ。作るなら、今のノセの仕組みに要素ごとの指定を足す) |
| PDF の開き方の設定 (`axf:document-info` の pagemode・pagelayout・openaction・displaydoctitle・hidetoolbar・fitwindow など) と、印刷の設定 (`axf:printer-duplex`) | ビューアーで開いたときのページの並べ方 (見開き)・しおりのパネル・最初のページ、両面印刷の既定 | △ (両面は ○) | PDF の Catalog の PageLayout・PageMode・OpenAction、ViewerPreferences (ISO 32000-2 §7.7.2・§12.2) | 小 | **0.9.0 で作る**: FO の `axf:document-info` の名前と、ライブラリ・CLI のオプション。HTML には `<meta>` で渡す形を作るときに決める |
| 文書情報の追加 (`axf:custom-property`、`axf:document-info` の作成日・更新日・XMP・著作権の情報) | PDF の文書情報に独自の項目・日付・XMP を書く | △ | PDF の Info 辞書・XMP | 小 | 1.0 の後 (日付はライブラリの `date` にある。2 つを分ける指定が無いだけ) |
| しおりの見た目 (`axf:outline-color`・`axf:outline-font-style`・`axf:outline-font-weight`・`axf:outline-expand`)、しおりの行き先 (`axf:outline-external-destination`・`axf:outline-internal-destination`・`axf:destination-type`)、しおりを書かない (`-psbkm`) | しおりの色・太字・斜体、開いた状態、外のリンク、行き先の表示の仕方 | △ | PDF の Outline の C・F (ISO 32000-2 §12.3.3)。CSS の `bookmark-state` は HTML で読む | 小 | 1.0 の後 |
| レイヤー (`axf:layer`・`axf:layer-settings`) | 中身を PDF のレイヤー (Optional Content) に分け、表示・印刷の別を付ける | ○ | PDF の Optional Content (ISO 32000-2 §8.11) | 中 | 1.0 の後 |
| 注釈・フォームの欄の残り (`axf:annotation-author`・`-border-*`・`-createdate`・`-modifydate`・`-font-*`・`-text-align`、`axf:field-button-icon*`・`axf:field-format*`・`axf:field-flags`・`axf:field-lock-document` など) | 注釈の作者・枠・日付・字、ボタンの絵・入力の書式 | △ | PDF の注釈・AcroForm | 中 | 1.0 の後 (書式はスクリプトが要るものが多く、PDF にスクリプトを書かない今の方針と合わない) |
| PDF を書くページを選ぶ (`-start`・`-end`) | ページの一部だけの PDF にする | ○ | — | 小 | **0.9.0 で作る**: `--pages` は SVG・PNG だけなので、PDF にも当てる (相互の参照・しおりの扱いを決める) |
| 作成日の CLI の指定 (`-createdate`・`-modifydate`) | 再現できる PDF のための日時 | △ | — | 小 | **0.9.0 で作る**: ライブラリの `date` はあるが、CLI に無い (`--date`) |
| 色の置き換え (`-prc`・`-pcics`。RGB をグレー・CMYK に) | すべての RGB をグレーにする・PDF/A の RGB の画像を CMYK にする | ○ | — | 中 | 1.0 の後 (CMYK は PDF/X のプロファイルですでにできる。グレーにする指定が無い) |
| PDF のページの拡大縮小 (`-pdfscale`・`-pdfwidth`・`-pdfheight`) | 組んだ結果を縮めた・広げた PDF にする | ○ | — | 小〜中 | 1.0 の後 |
| PDF/A・PDF/X の版の残り (PDF/A-1b、A-2u・A-3u、A-2a・A-3a、PDF/X-4p) | 長期保存・入稿の規格の別の水準 | ○ | ISO 19005・ISO 15930 | 中 | 1.0 の後 (PDF/A は本文での検証が PDFX-29 で 1.0 の後。その時に一緒に決める) |
| 古い暗号 (40 ビット・128 ビットの RC4・AES-128)、メタデータを暗号化しない (`-nemd`) | 古いビューアー向けの暗号 | △ | ISO 32000-1 §7.6 | 小 | **作らない** (弱い暗号。AES-256 だけで足りる) |

### 3.6 フォント (XSL-FO・オプション設定ファイル)

| 機能 | 何をするか | 印刷 | 標準 | 大きさ | 勧め |
| --- | --- | --- | --- | --- | --- |
| FO の中のフォントの宣言 (`axf:font-face`) と、用字ごとのフォント (`axf:script-font`) | FO の中で、フォントのファイルと Unicode の範囲・大きさの調整を宣言する。用字ごとに使うフォントを決める | ◎ | CSS の `@font-face` (HTML で読む)。XSL-FO には無い | 中 | **0.9.0 で作る** (`axf:font-face`。アンテナハウスのサンプル FO 集にも使う例がある。HTML の `@font-face` の受け皿に渡す)。`axf:script-font` は 1.0 の後 |
| フォントの機能の指定 (`axf:font-feature-settings`) | OpenType の機能を FO で指定する | ○ | CSS の `font-feature-settings` (HTML で読む) | 小 | 1.0 の後 (受け皿に渡すだけ) |
| 太字の無いフォントを太らせる割合・斜体の傾き・小型大文字の大きさ (オプション設定ファイルの bold-ratio・oblique-skew・small-caps-emulation-*) | 足りない字形の作り方の調整 | ○ | 無い | 小 | 1.0 の後 |
| 外字 (Windows の外字のフォント) | 利用者の作った字を使う | ○ | 無い | — | **作らない** (Windows に限るもの。私用領域の字は、`--font` でフォントを渡せば組める) |

### 3.7 設定ファイル・コマンド・出力の形式

| 機能 | 何をするか | 印刷 | 標準 | 大きさ | 勧め |
| --- | --- | --- | --- | --- | --- |
| オプション設定ファイル (`-i`) と、文書の中の設定 (`axf:formatter-config`・HTML の `<link>`) | 組版・フォント・PDF の既定を 1 つの XML にまとめて渡す | ○ | 無い | 中 | 1.0 の後 (Kumiori の設定は CLI とライブラリのオプション。設定ファイルの形 (JSON など) を決めるときに、文書の中の設定を許すかも一緒に決める) |
| 透かしの文字 (オプション設定ファイルの watermark-*) | すべてのページに文字の透かしを重ねる | ○ | CSS の `@page` の背景・余白の箱で書ける | 小 | 1.0 の後 |
| 組版の既定の細かい切り替え (normal-line-height・pxpi・default-font-family・latin-ligature・pair-kerning・punctuation-spacing・text-autospace の既定、list-style-type の記号の文字 ほか、約 80 の属性) | AH Formatter の版ごとの動きの違いや既定を切り替える | ○ | 多くは CSS・XSL-FO の性質で文書に書ける | — | **作らない** (互換の指定 `--compat antenna`・`--style ah` と文書の指定で足りる。要るものが出たら 1 つずつ足す) |
| XSLT (`-d`・`-param`・`-s`) | XML に XSLT を当ててから組む | — | XSLT 1.0 | 大 | **作らない** (変換は外の道具で行い、出来た FO・HTML を渡す) |
| ほかの出力 (Word・XPS・PostScript・テキスト・印刷機への出力、`-copies`・`-collate`・`-printer`・`axf:printer-bin-selection`)、SVG の出力の細かい選択肢 (`-svgsingle`・`-svggzip`・`-svgip` など) | PDF 以外への書き出しと、印刷機への送り | △ | — | 大 | **作らない** (PDF・SVG・PNG で足りる。SVG の細かい選択肢は声があれば 1.0 の後) |
| 画像の前処理 (`axf:image-preproc`。Office の文書などを外のプログラムで画像にする) | 外のプログラムを呼ぶ | — | — | — | **作らない** (外のプログラムを呼ぶのは、安全の方針と合わない) |
| PDF の差分 (`-diff`) | 2 つの PDF の違いを見せる | △ | — | 中 | 1.0 の後 (開発用の `scripts/compare-pdf.mjs` がある。公開の機能にするかは声を待つ) |
| マルチメディア・リッチメディア (`axf:media-*`・`axf:poster-*`・`axf:multimedia-treatment`)、`axf:show-controls`、3D (`-p3da`) | 動画・音・3D を PDF に入れる | △ | — | 中 | **作らない** (印刷に効かない。計画の X と同じ線引き) |

### 3.8 HTML (CSS の `-ah-`)

| 機能 | 何をするか | 印刷 | 標準 | 大きさ | 勧め |
| --- | --- | --- | --- | --- | --- |
| 未対応の `-ah-` のプロパティを警告に出す | いまは、CSS の接頭辞の付いた知らないプロパティを数えずに捨てるので、`-ah-line-number` などを書いても何も出ない (FO の `axf:` は名前で警告に出す) | — | — | 小 | **0.9.0 で作る**: `-ah-` は「どのモードでも読む拡張」なので、読まないものは FO と同じく警告に出す。`-webkit-` などは今のまま数えない |
| 行番号・改訂バー・注釈・PDF のフォームの欄・詰め込み (`-ah-line-number*`・`-ah-revision-bar-*`・`-ah-annotation-*`・`-ah-field-*`・`-ah-overflow-condense*`) | XSL-FO で読む拡張の、HTML の側 | ○ | 無い (HTML の `<input>` は見た目を描画するが、PDF のフォームの欄にはしない) | 中〜大 (それぞれ、組版の受け皿は FO と同じものを使える) | 1.0 の後 (FO の側で受け皿があるので、作るなら行番号と詰め込みから。HTML で使う人の声を待つ) |
| ほかの `-ah-` の名前 (`-ah-keep-*`・`-ah-border-before` などの XSL の名前を CSS に持ち込んだもの、`-ah-pdftag`・`-ah-alttext`、`-ah-outline-*` など) | XSL-FO の性質を CSS で書く | ○ | 多くは標準の CSS に同じ働きの名前がある (`break-*`・`border-block-start`・`bookmark-*` など) | 小〜中 | 1.0 の後 (標準の名前で書ける。上の警告で、書いた人に知らせる) |

## 4. すでにあるもの (照らして確かめたもの)

マニュアルの機能のうち、Kumiori にあるもの (名前や形は違ってもよい):
PDF/X-1a:2001・X-1a:2003・X-3・X-4、PDF/A-2b・A-3b、PDF/UA-1、タグ付き PDF (`--tagged`)、暗号化 (AES-256) と権限 (`--deny`)、ページラベル、
JPEG の解像度の上限 (`--image-max-dpi`)、作成日 (ライブラリの `date`)、文書の言語 (`--document-lang`)、総称のフォント (`--generic-font`)、
組版の結果の検品 (`inspect`・`--inspect`。AH の `-analyze` に当たる)、エラーで止める水準 (`--fail-on`。`-x` に当たる)、外部の取得の制限 (`--deny`・`--no-outside-files`)、
文書の情報 (`axf:document-info` の document-title・author・subject・keywords)、しおり (`axf:outline-level`・`-title`・`-group`)、注釈 (Text・FreeText・Stamp・FileAttachment)、
フォームの欄 (text・checkbox・radio・listbox・combobox・button の submit・reset)、行番号と改訂バー (FO)、ドロップキャップ (`axf:initial-letters`)、詰め込み (`axf:overflow-condense`)、
角丸・影・斜めの罫線、トンボ (`axf:printer-marks`・`axf:crop-offset`・`axf:bleed`・`axf:printer-marks-line-width`)、自動の脚注番号・脚注の並べ方・傍注、段罫・段組のコンテナー、
約物の詰め・和欧間・ぶら下げ・行頭禁則の段階 (`axf:punctuation-trim`・`axf:text-autospace`・`axf:hanging-punctuation`・`axf:line-break`・`axf:text-justify-trim`・`axf:punctuation-spacing`)、
段落の最後の行の 1 語を避ける (`axf:avoid-widow-words`)、行グリッド (`axf:baseline-grid`)、改ページの距離 (`axf:break-distance`)、合字・カーニング (`axf:ligature-mode`・`axf:kerning-mode`)、
CSS の `-ah-` のうち、論理の余白・角丸・揃え・飾り線・段罫・行グリッド・約物の詰め・フロート (`-ah-float`)・トンボのオフセット・画像の大きさと解像度。

## 5. 計画にあるもの (この一覧に入れない)

- ページ・段を基準に置くフロート (`axf:float-x`・`-y`・`-reference`・`-move`・`-wrap` ほか): 束 P (D-174)・BACKLOG I-11
- XSL-FO の `hyphenation-keep`・`intrusion-displace`・`text-shadow`・`score-spaces`・`font-selection-strategy`・`text-altitude` など: 束 X
- `axf:baseline-block-snap`: BACKLOG の行グリッドの行 (未対応として記録済み)
- バーコード・QR コード: OUT-126 (1.0 の後の候補)、リニアライズ (`-lpdf`): OUT-99 (1.0 の後)、PDF 2.0・PDF/UA-2・PDF/A-4: OUT-127 (1.0 の後の候補)

## 6. 勧めのまとめ (0.9.0 で作る案)

| # | 中身 | 大きさ |
| --- | --- | --- |
| 1 | FO のルビの要素 (`axf:ruby`) | 中 |
| 2 | FO の圏点・縦中横・文字の向き (`axf:text-emphasis-*`・`axf:text-combine-horizontal`・`axf:text-orientation`) | 小 |
| 3 | 禁則の文字を足す・外す (`axf:append-*`・`axf:except-*` と `-ah-` の同じ名前) | 小〜中 |
| 4 | ハイフネーションの例外の語 (オプション・CLI・`axf:hyphenation-info`) と細かい指定 (`axf:hyphenation-zone` ほか) | 中 |
| 5 | フォント名の置き換え表 (`--font-alias`) と FO の `axf:font-face` | 中 |
| 6 | 画像の解像度の上限を JPEG 以外のラスター画像にも | 小〜中 |
| 7 | 文字の縁取り (`axf:text-stroke`・`-webkit-text-stroke`) と FO の飾り線の色・線種・太さ・位置 | 小〜中 |
| 8 | トンボ・塗り足しの辺ごとの指定と線の色・長さ・背の幅 | 小 |
| 9 | PDF の開き方・両面印刷の設定 (`axf:document-info` の名前・オプション) | 小 |
| 10 | CLI の `--pages` を PDF にも、`--date` | 小 |
| 11 | CSS の未対応の `-ah-` を警告に出す | 小 |

合わせて 6〜9 日分ほどの見込み (1 つずつ順に進めたとき)。0.9.0 の時期を守るなら、和文の組版 (1〜3)・入稿 (8)・警告 (11) を先に、残りを 1.0 の後へ送る分け方もある。
