> English: [en/xslfo-import.md](en/xslfo-import.md)

# XSL-FO インポート

`src/xslfoImport.ts` は XSL-FO (1.0 / 1.1) を Kumiori の論理ツリー (JSON) へ変換する。
画面の「開く」から FO ファイルを選ぶと、変換 → 組版 → プレビューまでを行い、
「設定」の「論理ツリーを JSON で保存」で変換結果の JSON を、「PDF を保存」で PDF を取り出せる。
変換できなかった要素・属性は **黙って捨てず**、種類ごとの件数を「変換レポート」に出す。

```ts
import { importXslFo, browserParse } from './xslfoImport';
const { document, report } = importXslFo(foText, browserParse, { bleedMm: 3, trimMarks: true });
// Node では @xmldom/xmldom の DOMParser を包んだ関数を第 2 引数に渡す (テストを参照)
```

## 変換表

| XSL-FO | Kumiori |
| --- | --- |
| `simple-page-master` | `PageMaster` (ページ余白 + `region-body` 余白を本文領域の余白に合算) |
| `region-before/after/start/end` + `static-content` | リージョンの矩形に置く絶対配置コンテナー (`staticContent`)。`region-name` に対応。`precedence` (before / after、既定 false) に従い、既定では start / end が上下端まで通り、before / after はその間に収まる (true なら逆) |
| `page-sequence-master` (single / repeatable / alternatives) | `masterAlternatives` (`page-position`, `odd-or-even`) と、マスターごとの `staticContent` |
| `page-sequence` / `flow` | `LPageSequence` / `LFlow` (`initial-page-number`, `writing-mode`) |
| `block`, `inline`, `wrapper`, `basic-link`, `character` | `LBlock`, `LInline`, 文字 |
| `inline-container` (小さい block + 親文字 block)。互換モード (`antenna`) だけ | `LRuby` (inline-container で書いたルビ。仕様モードでは、下の行内のボックスとして組む) |
| 上記以外の `inline-container` (仕様モードでは、すべての `inline-container`) | `LInlineContainer` (行内のボックス。中に block を持てる。shrink-to-fit、最初の行の基線揃え、`writing-mode` の違いも可) |
| `external-graphic` | `LImage` (`url()` の囲みを外す、`content-width/height`、`scale-to-fit` は `width/height` を枠に縦横比を保つ)。画像データは `AssetStore` から |
| `instream-foreign-object` | SVG は単独の SVG 文書に書き戻して data URI の画像 (`LImage`) にする (画面はブラウザーが描画し、PDF はベクタのまま)。MathML は、数式のフォント (STIX Two Math。MathML のある文書のときだけ読み込む) があれば、そのフォントの OpenType の MATH 表の値で組み、文字のアウトラインの図形 (SVG) の画像にして、数式の基線を行の基線に合わせて置く (`src/mathLayout.ts`)。組み方は MathML Core の算法 (mo の伸ばし方・大きな演算子、mrow の字間のアキ、mfrac・msqrt・mroot・msub・msup・msubsup・munder・mover・munderover・mmultiscripts、添え字の文字の大きさ) に従い、演算子のプロパティは MathML Core の演算子辞書 (`src/mathOperators.ts`) で決める。MathML Core に無い要素 (mtable の属性・mlabeledtr・maligngroup・malignmark・mfenced・menclose・mstack・mlongdiv) と Content MathML (apply など。見た目の記法に置き換える) にも対応する。`<mo>-</mo>` はマイナス記号 (−) で組む。数式は 1 つの画像なので、行の途中では折り返さない。数式のフォントを読めないときは、行内の要素 (上付き・下付き・分数や上下の添え字のボックス・根号・mtable の行の積み重ね) に組み替えて本文のフォントで組む。伸縮する括弧 (stretchy="false" 以外の ( ) [ ] { } | など) は、中身の高さを見積もって図形 (SVG) で伸ばす。アクセントの矢印 (→ など) は下の文字の幅の細い図形、根号は上と左に罫線のあるボックスと左下のはねの図形、⎴ ⎵ は図形で描画する。負の rowspacing は行を詰める。CDATA に入った MathML・SVG も読む。それ以外は指定サイズの灰色のプレースホルダ |
| `background-color` (block / inline / inline-container / table / row / cell / table-header・body・footer / block-container) | `backgroundColor` (ヘッダー・本体・フッターの背景は、背景の無いセルへ引き継ぐ) |
| `region-body` / `region-before・after・start・end` の `background-color` | 本文の背面に敷く絶対配置 (`layer: 'behind'`) |
| `reference-orientation` (block-container / inline-container / region-start・end・before・after / region-body) | ボックスの回転 (`rotation`、反時計回り 0/90/180/270。`-90` などは正規化)。region-body は `PageMaster.bodyRotation` (本文を回転前の寸法で組み、描画時に回す) |
| `writing-mode` (block / block-container / inline-container / table / region-body / **各リージョン**) | `writingMode`。リージョンは自身の指定に従い (page-sequence の `from-page-master-region()` = リージョン側の指定)、指定が無ければ横書き。`display-align` (center / after) はリージョンの内容の block 方向の配置 (`blockAlign`) |
| `simple-page-master` の `axf:background-color` (ページ全体の背景) | `PageMaster.backgroundColor` (塗り足しまで届く) |
| `table-and-caption`, `table`, `table-header/body/footer`, `table-row/cell` | `LTable` (列幅の固定・比例・%、`number-columns/rows-spanned`、列定義が足りない場合は補う)。表の幅も列の幅も指定が無く `table-layout` が fixed でなければ、列の幅を中身に合わせる (`fitContent`)。入りきらなければ、中身の短い列は最大の長さのまま、残りの列には各列の最大の長さ (行幅で頭打ち) の比で配る (`fitContentRule: 'max-ratio'`。HTML は最小と最大の間を比例で配るブラウザーの方式) |
| `list-block` / `list-item` | 「ラベル列 + 本体列」の枠なし表 (`provisional-distance-between-starts`) |
| `float` (start/end/left/right/before/inside/outside) | `LFloat`。置いた位置 (アンカー) は中身として扱い、回り込みだけを含むブロックの space-before と space-after を相殺しない (`anchorIsContent`) |
| `footnote` / `footnote-body` | `LFootnote` (参照記号のテキストをラベルに、本体は自前のラベルを持つとして `bodyLabel: false`) |
| `leader` | `LLeader` (dots / rule / space / use-content、`leader-length.*`) |
| `marker` / `retrieve-marker` | `LMarker` / `LRetrieveMarker` (`retrieve-position`, `retrieve-boundary`) |
| `change-bar-begin` / `change-bar-end` | 範囲の中の要素・文字の `changeBars` (`RevisionBar` の並び。`changeBar: true`) |
| `retrieve-table-marker` (表の header・footer の中) | `LRetrieveTableMarker` (`retrieve-position-within-table`, `retrieve-boundary-within-table`)。`fo:table-body` の子の `marker` は `LTableRow.bodyMarkers` |
| `page-number` / `page-number-citation` | `{pageNumber}` トークン / `LPageNumberCitation` (組版を繰り返して収束) |
| `index-key` / `index-range-begin`〜`-end` / `index-page-citation-list` | `LDocument.indexEntries` (`LIndexEntry`) / `LIndexPageCitationList` (索引のページ番号の並び。組版を繰り返して収束) |
| `block-container` | `LBlockContainer` (`absolute-position`, `top/left/right/bottom`。本文領域の原点を足してページ基準に変換)。`width`・`height`・`inline/block-progression-dimension` は内容の寸法 (枠・パディングは外側)、`top`・`left` などは内容の端の位置 (枠はその外へ出る)。`inline-progression-dimension.maximum` だけの指定は、領域の幅が上限を超えるとき上限の幅。高さの指定の無いコンテナー (回転・段組・クリッピング・直交する書字方向を除く) は、あふれたらページをまたいで続く。親と直交する書字方向のコンテナーで、行の向きの大きさ (`inline-progression-dimension`。横書きの中の縦書きなら高さ) の指定が無いものは、行の長さをページの残りの高さ (次のページからはページの高さ) にし、親の幅まで行を積み、入りきらない行は次のページへ続ける (XSL 1.1 §6.5.3 は、この大きさを auto にしてはならないとし、組み方を決めていない。1 ページに収まるボックスは、これまでどおり親の幅いっぱい)。90°・270° 回したコンテナー (寸法の指定の無いもの) は、枠 (罫線・padding) が付いていても、回す前の局所の block の向きに本文の幅まで積み、続きは次のページへ送る |
| `space-before/after`, `margin-*`, `start/end-indent` | `margin` (indent は継承される絶対位置なので、親との差分を margin にする) |
| `padding*`, `border*` (shorthand と before/after/start/end を書字方向で物理辺へ) | `padding`, `border` (`thin/medium/thick` 対応) |
| `font-size` (em/% は継承値基準), `line-height` (長さは比へ), `font-weight`, `color`, `background-color`, `text-align`, `text-indent`, `letter-spacing`, `orphans/widows`, `keep-together`, `break-before/after` | 同名のスタイル |
| `rgb-icc(r,g,b,#CMYK,c,m,y,k)` | `cmyk(c,m,y,k)` (PDF では DeviceCMYK のまま) |
| `rgb-icc(r,g,b,#Separation,'名前',濃度)` | 特色の値 (`spotColors`、コマンドの `--spot-colors`) に名前があれば `spot(濃度,c,m,y,k,名前)` (PDF では Separation)。無ければ `rgb(r,g,b)` |
| `hsl(H,S,L)`・`hsla(H,S,L,A)` (アンテナハウスの拡張) | 互換モード (`--compat antenna`) のときだけ `rgb(r,g,b)` (透明度が 1 未満なら `#rrggbbaa`)。色相は単位の無い数 (度) だけを読み、単位の付いた値 (`deg`・`turn`・`rad`・`grad`) は読めない色として通知する。彩度・輝度・透明度は 0%〜100% か 0.0〜1.0 (範囲の外は切り詰める)。仕様モードでは無効の値として警告に出す |
| `fo:block-container` の `overflow="condense"` と `axf:overflow-condense` (アンテナハウスの拡張) | 互換モードのときだけ `LBlockContainer.condense`。中身が収める高さを超えるなら、文字の大きさ (`font-size`。既定の `auto`) か行の高さ (`line-height`) を詰めて収める。収める高さは、`height`・`max-height` を決めたコンテナーならその高さ (表のセル・リストの本体・`fo:static-content` の中や、絶対配置のコンテナーでも。`max-height` が `min-height` より小さければ `min-height`)。高さの決まらないコンテナーは、ページに流す本文の keep-together のコンテナーなら本文の領域 (1 ページ)、ほかは詰めずに警告に出す。中で絶対の値を書いた文字の大きさは変えない (コンテナーそのものに書いた文字の大きさは詰める)。入れ子の内側の詰め込みのコンテナーは、外の詰め込みで変えない。`axf:overflow-condense="none"` を書いた要素 (`fo:inline`・`fo:block` など) とその中身の文字の大きさ・行の高さも、外の詰め込みで変えない。下限は `axf:overflow-condense-limit-font-size` (長さ)・`-limit-line-height` (文字の大きさに対する比) で、初期値は 0。下限を書いた方法は下限まで縮め、最後まで収まらなければはみ出したまま警告に出す (下限の後ろに `hidden`・`error-if-overflow` を書けば、ボックスの高さを `height` (無ければ収める高さ。`min-height` より小さくはしない) にしてクリッピングする。`repeat` は未対応として通知する)。下限の無い方法でどうしても収まらなければ、文字の大きさはその方法では縮めず、行の高さは文字の大きさ (行送りを文字の大きさにした、行間 0 の組み) まで縮めて打ち切る (どの方法でも収まらなければ、はみ出したまま警告に出す。行の高さを打ち切ったことも警告に書く)。`axf:overflow-condense` (`none` を除く)・`-limit-*` は受け継ぐ。入れ子の詰め込みでは、同じコンテナーを同じ条件で詰めた結果を再利用し、中のコンテナーのために中身を測る回数に、いちばん外の詰め込みのコンテナーごとの上限 (`LayoutOptions.maxCondenseMeasures`。既定は 10000 と、そのコンテナーの中の節の数の 40 倍の、大きい方。ふつうの 2〜3 段の入れ子は、中のコンテナーが多くても当たらない) を置く。上限に当たれば、そのコンテナーの中の、以後のコンテナーを詰めずに組み、ページに置いた結果に、そうして詰めなかったために収まらないコンテナーが残るときだけ、警告を 1 度出す (毎ページ組む柱の詰め込みのコンテナーは、ページごとに数え直す)。縦書き・`font-stretch`・`letter-spacing` と `fo:inline-container` の詰め込みは未対応として通知する |
| `fo:block` の `axf:initial-letters` と `axf:initial-letters-*` (アンテナハウスの拡張のドロップキャップ。どのモードでも) | 最初の文字 (前後の約物を含む) か最初の画像を、`LFloat.initialLetter` (HTML の `initial-letter` と同じ受け皿) の回り込みのボックスにする。文字の大きさは、最初の行の大文字の高さ (small-caps の小文字が続けば x-height) から N 行目の基線までに合わせる (`<length>` ならその大きさ)。読む値: 行の数・長さ・沈める行の数・`drop`・`raise`・`adjacent`・`<integer2>`、`-end-indent` (行ごと)・`-first-line-head-height`・`-width`・`-text-align`・`-color`・`-leading-punctuation="hide"`・`-leading-punctuation-position="hang"`。これらの長さの中の `dcem` と `ic` (1em とみなす) は、どのモードでも読む (`axf:initial-letters` の長さには `dcem` を使えない)。ブロックの `text-indent` は文字のボックスのずらし (`dcem` は互換モードだけ)。文字のボックスの行の数より短いブロックの後ろのブロックも、文字のボックスの横に字下げする (`adjacent` でも、文字のボックスの範囲まで)。ただし、前のブロックとの間に空き (`space-before`・`space-after` など) があるブロックと `clear` のブロックは、文字のボックスの下へ送る。先行する約物の大きさ・色・`intrude`・`-leading-punctuation-shift`・`axf:initial-letters-start-intrusion="first-line"`・ルビの最初の文字は、未対応として件数に出す |
| `fo:inline-container` の `axf:inline-overflow-align` (アンテナハウスの拡張。どのモードでも) | `LInlineContainer.overflowAlign`。中身 (中の文字・画像) が、ボックスを含む参照領域の inline 方向の端からはみ出すとき、`start`・`end`・`left`・`right` の側の端に収まるように中身をずらす (ボックスそのものの位置と行の中の送りは変えない)。`normal` (既定) はずらさない。横書きの行の中の、横書きの回していないボックスだけ |
| `axf:ruby`・`axf:ruby-base`・`axf:ruby-text` (アンテナハウスの拡張のルビ。どのモードでも) | `LRuby`。組が 1 つならグループルビ、2 つ以上なら熟語ルビ (HTML の `ruby-merge: auto` と同じ組み方)。親文字の中に `axf:ruby` を 1 つ入れた形は両側のルビ。`axf:ruby-position` (before・over・right は前の側、after・under・left は後ろの側)・`axf:ruby-align` (CSS Ruby 1 の値に写す。`end` と、`space-*` に添えた `start` は報告)・`axf:ruby-font-size` (比・長さ・パーセント値)・`axf:ruby-color` を読む (継承)。ほかの `axf:ruby-*` は未対応として件数に出す |
| `axf:text-emphasis-*`・`axf:text-combine-horizontal`・`axf:text-orientation` (アンテナハウスの拡張。どのモードでも。継承) | 圏点は HTML の `text-emphasis` と同じく字ごとのルビ (`-style`・`-position` の before・after・`-skip` (初期値 spaces)・`-font-size`・`-color`。`-offset`・`-font-*` は未対応)。縦中横は、縦書きの `digits N`・`alpha N`・`alphanumeric N` の英数字の続きと、字だけの要素の `all` を `tate-chu-yoko` (`emoji` は未対応)。字の向きは `mixed`・`upright`・`sideways` (`none`・`auto` は mixed) |
| `axf:append-non-starter-characters`・`axf:except-non-starter-characters`・`axf:append-non-end-of-line-characters`・`axf:except-non-end-of-line-characters` (アンテナハウスの拡張。どのモードでも。名前ごとに継承) | `TextStyle.kinsoku`。足した行頭禁則の字は UAX #14 の NS、行末禁則の字は OP とみなし、外した字は元の種類の禁則だけを外して ID とみなす |
| `fo:declarations` の `axf:hyphenation-info` と、`axf:hyphenation-zone`・`axf:hyphenation-minimum-character-count`・`axf:hyphenate-caps-word`・`axf:hyphenate-hyphenated-word` (アンテナハウスの拡張。どのモードでも) | 例外辞書の名前空間の `exceptions` の語 (- と `hyphen` の要素が分け目) を、文書の `hyphenationExceptions` に足す (`TypesetOptions.hyphenationExceptions` と合わせて、規則より先に使う。`src`・`hyphen` の `pre`・`no`・`post`・`hyphen-char`・`hyphen-min`・`non-eol-words` は報告)。ほかの 4 つはハイフネーションの制限 (`hyphenLimits` の `zone`・`zoneRatio`・`minWord`・`noCapsWords`・`noHyphenatedWords`) |
| `fo:declarations` の `axf:font-face` (アンテナハウスの拡張。どのモードでも) | CSS の `@font-face` にして、文書を読む前に、渡したファイル (`files`) から読み込む (`src`・`font-family`・`font-style`・`font-weight`・`font-stretch`・`unicode-range`・`size-adjust`)。当たるファイルが無ければ警告 `font/face-not-found` |
| `axf:text-stroke`・`-width`・`-color` と、`axf:text-line-color`・`-style`・`-width`・`axf:text-underline-position`・`axf:vertical-underline-side` (アンテナハウスの拡張。どのモードでも) | 縁取りは `TextStyle.textStroke` (継承。幅が 0 以下・透明は線なし)。飾り線の見た目は、`text-decoration` を書いた要素の線の `textDecoration` の `colors`・`styles` (wave は wavy)・`thickness` と、下線の位置 (`after-edge` は字面の下端の下、縦書きの側)。ほかの位置の値は報告 |

## 既定値とフォント

FO で指定が無いときの値は、Kumiori の HTML の既定 (10pt・行送り 1.75・両端揃え・ぶら下げ組み) ではなく **XSL-FO の既定** を使う。既定値の流儀は `compat` (コマンドの `--compat`) で選ぶ。

- 仕様モード `spec` (既定): XSL-FO 1.1 の初期値どおり (`font-size` = medium = 12pt・行送り 1.2・start・ぶら下げ無し)。
- 互換モード `antenna`: AH Formatter 向けに書かれた文書も組めるようにするための既定値。`fo:root` → `fo:page-sequence` の順に重ねる。
  - `font-size` = 10pt (medium。XSL-FO の仕様では処理系依存)。
  - `line-height` = 1.2 (normal の代用。10pt の行は 12pt、12pt の行は 14.4pt の行送り。`defaultLineHeight` で変えられる)。和欧混在の行も、行送りは line-height のまま。
    行の中の文字の基線は、ブロックの nominal-font (§5.5.7。日本語の文書の `serif`・`sans-serif` は和文のフォント) の上下の高さに line-height を割り振った位置で、和文だけ・欧文だけ・混在の行で変わらない。
  - `text-align` = start (XSL-FO の初期値と同じ。指定の無い段落は両端揃えにしない)。
  - 行末の 、。 はぶら下げない (`axf:hanging-punctuation` の初期値 none。`end` などで有効)。

### 行の調整 (追込み)

行の調整は、日本語組版処理の要件 (JLREQ。https://www.w3.org/TR/jlreq/) §3.8 に従う (互換モード・仕様モードとも)。

- 行があふれるときは、追い出す前に、次の分割点までを詰めて行に収められるか試す (追込みを優先する。§3.8.2)。
- 詰める順と限界は §3.8.3 のとおり。
  1. 欧文の語間 (空白の 1/3 まで)
  2. 行末の終わり括弧類・読点類・句点類の後ろの二分アキ
  3. 行末の中点類の前後の四分アキ
  4. 行中の中点類の前後の四分アキ
  5. 行中の始め括弧類の前・終わり括弧類と読点類の後ろの二分アキ
  6. 和字と欧字・数字の間の四分アキ (八分まで)
- 行中の句点類の後ろのアキと、行頭の始め括弧類の前のアキは詰めない。和字どうしの字間 (ベタ組) は詰めない。
- 互換モードでは、次の 2 つの限りを置く。
  - 追込みで詰める量の合計 (語間・約物のアキ・和欧間のアキ) を、1 行に二分 (約物 1 つ分) までに限る (`lineSqueezeMax` = 0.5)。
    たとえば、読点 2 つを詰めれば入る 1 字や、和欧間のアキを多くの所で少しずつ詰めれば入る 1 字は、追い込まずに次の行へ送り、読点 1 つで足りる分は追い込む (仕様モードでは JLREQ のとおり限らない)。
  - 欧文の語間と、和字と欧字・数字の間の四分アキを詰めない (`noSpaceSqueeze`)。ブロックの揃えによらず、両端揃えの行も同じで、語間・和欧間のアキは本来の幅より狭くせず、詰めれば入る文字・語は次の行へ送る。
    アンテナハウスの組版結果に合わせたもので、約物のアキの追込みは行う。
- 仕様モードでは、欧文の語間を詰めるのは、両端揃えで組む行だけにする (`wordSqueezeJustifiedOnly`。`text-align` が `justify` のブロックの途中の行と、`text-align-last` が `justify` のブロックの最後の行・改行で終わる行)。
  - 両端揃えで組まない行 (`start`・`end`・`center`・`inside`・`outside`・`left`・`right` のブロックの行、両端揃えのブロックの最後の行) の語間は、空白の文字の幅のままにし、詰めれば入る文字・語は次の行へ送る。
  - 根拠: XSL 1.1 §7.17.8 (`word-spacing="normal"` の語間は optimum = maximum = minimum で、縮める幅が無い)・§7.16.9 (文字の並びを伸ばしてよいのは `justify` のとき)。CSS Text 3 §6.1・§6.4.1 も、字間を伸び縮みさせるのは両端揃えのとき。
  - 約物のアキと和欧間のアキは、揃えによらず上の順のとおり詰める。

### フォント

フォントは、画面側で `mapFont` に与える規則で決める: ゴシック系・sans-serif は Noto Sans JP (Regular / Bold)、それ以外 (明朝・serif・未指定) は Noto Serif JP (Regular / Bold)。太字は、同じフォントの Bold で組む (明朝の太字を、ゴシックに替えない。XSL 1.1 §7.9.9・CSS Fonts 4 §5.2)。
FO が指定する MS 明朝・MS ゴシックなどのフォントは同梱できない (Microsoft のフォント)。画面の「フォントを読み込む」から、お使いの PC のフォントファイルを選ぶと使える (次節)。読み込まない場合は、欧文の字幅などが元の組版結果と少しずれる。

## 未対応 (レポートに件数を出す)

知らない要素 (`fo:*`・MathML・`instream-foreign-object` の中身)・知らないリージョン名、`reference-orientation` の 90 の倍数以外の値 (0 として組む)、長さの式の知らない関数、読めない色、`font-variant`・`word-spacing`・`font-stretch` の読めない値、`text-decoration`・`text-transform`・`baseline-shift` の読めない値、`overflow` の読めない値 (auto・visible・hidden・scroll・error-if-overflow と、互換モードの condense 以外)、`axf:punctuation-trim`・`axf:field-type`・`axf:field-checked-style`・`axf:field-font-size`・`axf:annotation-type`・`axf:annotation-flags` の知らない値、`axf:printer-marks` の画像、添付するファイルの無い FileAttachment の注釈 (テキスト注釈にする)。
アンテナハウスのフロートの拡張 (`axf:float`・`axf:float-x`・`axf:float-y`・`axf:float-reference`・`axf:float-move`・`axf:float-wrap` など。ページ・段を基準に置く回り込み) は、どのモードでも読む。アンカーの高さの横の回り込み、段・ページの上と下、段の角 (上端・中央・下端の左右) に置き、段の途中に現れた上端・中央の float は、次の段・ページの同じ位置へ送る。まだ組まない値 (中央・下端の角の横の float の `axf:float-breaking-y="true"` など) は、名前と値で件数に出す (`BACKLOG.md` の「アンテナハウスのフロートの拡張」の項)。
数式のフォントが読めないときのフォールバックの組み方では、数式の細部 (Content MathML・maligngroup・mlabeledtr) は、件数には出さずに描画できないまま (`BACKLOG.md` の「`fo:instream-foreign-object`」の項。数式のフォントで組むときは対応する)。

未対応の一覧と優先度は [BACKLOG.md](BACKLOG.md) に記録している。

読まずに捨てた属性・要素も、件数に出す (黙って捨てない)。読み込みは、要素ごとに値を尋ねた属性を記録し、読み終えた後で、1 度も尋ねなかった属性を数える: どの要素でも読まない性質 (未対応の `axf:` の拡張・スペルミス) は「属性の名前」、ほかの要素では読む性質は「属性の名前 (要素の名前)」。中の要素ごと読まなかった要素は「要素の名前 (親の要素の名前 の中)」で 1 度だけ数える。要素ごと捨てて報告済みのものの中、ページマスターに領域が無くて組まれない `fo:static-content` (XSL 1.1 §6.4.1.4)、組版に効かない `role`・`source-document` (§7.5) は数えない (`role` は、タグ付き PDF の構造の型に使う)。`text-align` の文字列の値 (§7.16.9 の `<string>`。表の列のセルを文字列の位置でそろえる) は未対応で、`start` として組み、`text-align:<string>` として数える。

読み込んだどのフォントにも字形の無い文字 (字形の無い文字の形 = 豆腐で出る) は、警告に文字と数を出す (多い順。20 種を超える分は数だけ。HTML も同じ)。空白・制御文字・書式の文字 (ゼロ幅の文字・双方向の制御・異体字セレクター) は数えない。

## 画像の読み込み

画面の「開く」で、**FO ファイルと画像ファイルを一緒に (複数選択で)** 選ぶ (「フォルダーを開く」でフォルダーごと選んでもよい)。FO 中の `src="url('img/a.png')"` は、ファイル名 (`a.png`) で突き合わせる。
`data:` URI と絶対 URL (CORS が許す場合) は自動で読み込む。見つからない画像は灰色の枠で表示し、変換レポートに一覧する。後から画像だけを選んで追加すると、再組版される。
対応形式は PNG / JPEG / GIF / BMP / SVG / WebP と、下の TIFF・WMF・EMF・EPS・CGM。PDF には PNG・JPEG をそのまま、GIF・BMP・WebP・TIFF はピクセルを復号して PNG に変換して埋め込む (ブラウザーが開ける画像は、出力サイズ × 300dpi に描画し直す)。SVG は図形のまま入れ、filter など図形にできないものは、ブラウザーではラスタライズし、Node では影・ぼかしを近似する。

ブラウザーが開けない形式も読む:

- **TIFF**: utif (MIT) でピクセルを読む (非圧縮・PackBits・LZW、RGB・CMYK・YCbCr・パレット)。読み取りの処理は、TIFF を読むときだけ読み込む。
  - CCITT の符号 (Compression=2 の Modified Huffman、Compression=3 の T.4 の 1 次元・2 次元、Compression=4 の T.6) は、`src/ccitt.ts` で読む。
    TIFF 6.0 Specification の Section 10・11 と ITU-T T.4 (07/96) の 4.1・4.2 から書いた。1 次元の符号表は TIFF 6.0 の Section 10 の表をコピーしたもので、T.4 の表と同じことを確認した。
  - FillOrder=2 と、PhotometricInterpretation が BlackIsZero のときの白黒の入れ替えにも対応する。
  - 非圧縮の形 (T4Options・T6Options の bit 1。T.4 の Table 5/T.4) と、タイルに分けた画像 (TIFF 6.0 Section 15) にも対応する。
- **WMF・EMF**: 描画命令 (`src/metafile.ts`) を SVG にして描画する。PDF にはベクタのまま入る。
  - 描画するもの: ペン・ブラシ・フォント、線・多角形・矩形・楕円・弧・弦・扇形・パス・文字、座標系 (window。EMF の世界変換)、領域の塗り、ピクセル。
  - クリッピング: 矩形・領域・パス。RegionMode の組み合わせはすべて。パスを含む OR・XOR は、多角形の演算 (`src/regionBool.ts`) で 1 つの形にする。SAVEDC・RESTOREDC で戻る。
  - 画像: DIB (RLE4・RLE8・JPEG・PNG。論理パレットの番号の DIB_PAL_COLORS・DIB_PAL_INDICES を含む) と、EMR_ALPHABLEND (不透明度で重ねる)。
  - パターンのブラシ: DIB のパターン。装置の 1 ピクセルの大きさのタイルの pattern にする (EMF はヘッダーの Device と Millimeters、WMF は写像モードから決める)。
  - ハッチのブラシ (BS_HATCHED): 仕様書はパターンの向きだけを決め、線の間隔の規定が無い。利用者の指定により、装置の 8 ピクセルごとに太さ 1 ピクセルの線を引く
    (パターンのブラシと同じく、装置のピクセルの大きさが決まるときだけ。線の間は、背景のモードが OPAQUE で背景色があればその色、そうでなければ塗らない)。
  - ラスター演算: 描画先に依らないものは、色を計算して描画する。描画先に依るもの (SRCAND・SRCPAINT・SRCINVERT・DSTINVERT など) は、元と型の色の成分が 0 か 255 なら、
    乗算・スクリーン・差の描画モード (SVG の mix-blend-mode、PDF の BM) のレイヤーで同じ結果にする。SRCAND のマスクと同じ所への SRCINVERT の組は、透明の部分を持つ画像 1 枚にする。
  - 描画しないもの: 色の成分が 0・255 以外の元を描画先と混ぜる演算 (ビット演算は重ね方で表せない)、Bitmap16 のパターンのブラシ (装置に依る形式で、ピクセルの色の規定が無い)、
    写像モードから装置のピクセルの大きさが決まらない WMF のパターンのブラシ、DEFAULT_PALETTE (装置に依る) の番号の DIB、EMF+。
  - 仕様書 ([MS-WMF]・[MS-EMF]) に値の規定が無いので、推し量らないもの: PS_DASH などの破線の長さ、背景色の初期値 (SETBKCOLOR が無いとき)、SETTEXTJUSTIFICATION の区切りの文字。
- **EPS**: PostScript を実行して描画する (`src/psInterp.ts`・`src/psFilters.ts`・`src/psGraphics.ts`・`src/eps.ts`。PostScript Language Reference 第 3 版と EPSF 3.0 の仕様から書いた)。
  塗り・線・クリップ・色空間 (DeviceGray・DeviceRGB・DeviceCMYK・Indexed・Separation・DeviceN。CIE ベースは成分をそのまま使う)・画像 (image・colorimage・imagemask・type 3・4)・フィルター (ASCIIHex・ASCII85・RunLength・LZW・Flate・SubFile・ReusableStream。DCT は JPEG のまま) に対応。CCITTFaxDecode (ファクシミリの符号) のフィルターは未対応で、使うと PostScript の undefined のエラーになる (そこまでに描画したものは描画する)。
  描画したものは SVG にし、PDF には図形のまま入れる。DeviceCMYK で決まる色は、PDF にも DeviceCMYK で入れる。
  文字は、埋め込まれたフォントの文字の形で描画する (`src/psFonts.ts`。Adobe Type 1 Font Format から書いた): Type 1 のフォント (eexec・字形の命令の暗号・flex・seac)、
  Type 3 のフォント (BuildGlyph・BuildChar)、CMap と CIDFontType 0 による複合フォント (composefont・StartData・GlyphDirectory)、
  CFF のフォント (FontSetInit の StartData。FontType 2 と CID の CFF。`src/psCff.ts`。CFF と Type 2 の字形の仕様から書いた)。
  文字の形を持たないフォント (埋め込まれていないフォント) は、フォントの名前から手持ちのフォントの系統 (ゴシック・明朝・等幅) を選んで描画する。
  シェーディング (shfill と、PatternType 2 のパターン。ShadingType 1〜7、関数は FunctionType 0・2・3 と手続き) は、塗る範囲をピクセルに分けた画像にして描画する。並べるパターン (PatternType 1) は、PaintProc の絵を 1 度描画してキャッシュし、XStep・YStep ずつずらしたコピーを塗るパスでクリッピングして並べる (PaintType 2 は塗るときの色で)。パターンの線 (Pattern の色空間で stroke) は、線のアウトライン (太さ・端の形・つなぎ・破線を反映した形) を求めて、その形をパターンで塗る。描画できないものがあって、DOS 形式のプレビュー (TIFF・WMF) を持つ EPS は、プレビューで描画する。
  `fo:instream-foreign-object` の中に直接書いた EPS (%!PS で始まる文字) も描画する。
- **CGM** (2 進符号化): 要素を読んで SVG にする (`src/cgm.ts`。ISO/IEC 8632-1:1999 の機能仕様と 8632-3:1999 の 2 進符号化から書いた)。
  精度の要素 (整数・実数・VDC・色・番号)、METAFILE DEFAULTS REPLACEMENT、VDC EXTENT・SCALING MODE (metric なら mm の大きさ、abstract なら幅 400px)、
  色 (色番号と色表・直接色・COLOUR VALUE EXTENT・CMYK)、線・辺・塗り (hollow・solid・hatch・empty・INTERPOLATED INTERIOR の平行と楕円)、
  POLYLINE・DISJOINT POLYLINE・POLYMARKER・POLYGON・POLYGON SET・RECTANGLE・CIRCLE・円弧 (3 点・中心)・ELLIPSE・楕円弧・POLYBEZIER、
  TEXT・RESTRICTED TEXT・APPEND TEXT (フォントは FONT LIST の PostScript の名前から系統を選ぶ)、CLIP RECTANGLE を描画する。
  仕様が表示装置・処理系しだいとする値は次のとおり: 背景色は白、前景色は黒。scaled の線の太さの基準は 0.192pt。
  文字の大文字の高さは 0.72em とする。線種 2〜5 の線と隙間の長さは線の太さの倍数。RESTRICTED TEXT (basic) は、文字の高さをボックスの高さまでに縮め、幅を超えるときだけ横に縮める。
  scaled・mm の線・辺の太さと印の大きさは、表示装置の上の大きさとして、絵を拡大縮小しても変えない (`vector-effect="non-scaling-stroke"`・`"non-scaling-size"`。PDF の描画で、絵を置く拡大率の逆数を掛ける。scaled の印の大きさの基準は 1.34pt)。fractional (表示面に対する割合) は絵と一緒に拡大縮小する。
  閉じた図形 (BEGIN FIGURE 〜 END FIGURE・NEW REGION) は、中の線・塗りの要素をつないで領域にし、END FIGURE で内側の塗り方に従って 1 つの塗りとして描画し、辺は辺の属性で描画する。
  CELL ARRAY・パターン (pattern)・ESCAPE 22・45 (透明度)・三角形の色の補間・TEXT PATH (left・up・down) も描画する (`BACKLOG.md` の「CGM 画像のまだ描画しない要素」の項)。まだ描画しないもの: GDP・POLYSYMBOL・ほかの ESCAPE (登録された中身が無い)・最初より後の絵。
- **.svgz** (gzip の SVG) は展開して SVG として読む。

言語ごとの約物のアキ: `fo:declarations` の `axf:space-before-punctuation`・`axf:space-after-punctuation`・`axf:space-between-punctuation-and-digit`・`axf:space-between-digit-and-punctuation` (code・space・language) を読み、言語 (`xml:lang` / `language`) が合う文字列で、記号の前後に行内の余白でアキを入れる。space のパーセント値は文字の大きさに対する割合、`thin` は 1/6em。記号の隣が空白なら入れない。

ハイフネーション: `hyphenate="true"` の欧文の語は、ハイフネーションの位置で行末にハイフンを付けて分ける。ハイフネーションの規則は hyphen (ISC、TeX のパターン) で、規則のある言語は、英語 (`xml:lang` / `language` が en・en-US・en-GB、指定が無ければ英語)・ラテン語 (la)・ロシア語 (ru)・ウクライナ語 (uk)・現代ギリシャ語 (el。単調の綴り)・ドイツ語 (de。旧正書法の de-1901・スイスの旧正書法の de-CH-1901 も)・フランス語 (fr)・スペイン語 (es)・イタリア語 (it)・ポルトガル語 (pt)・オランダ語 (nl)・ポーランド語 (pl)・デンマーク語 (da)・スウェーデン語 (sv)・ノルウェー語 (nb・nn・no)・フィンランド語 (fi)・ハンガリー語 (hu)・スロバキア語 (sk)・スロベニア語 (sl)・クロアチア語 (hr)・セルビア語 (sr。ラテン文字とキリル文字)・ブルガリア語 (bg)・エストニア語 (et)・リトアニア語 (lt)・アイルランド語 (ga)・ウェールズ語 (cy)・カタルーニャ語 (ca)・ガリシア語 (gl)・バスク語 (eu)・アイスランド語 (is)・トルコ語 (tr) (キリル文字の言語の文ではキリル文字、現代ギリシャ語の文ではギリシャ文字の語も分ける)。チェコ語 (cs)・ラトビア語 (lv)・ルーマニア語 (ro)・インドネシア語 (id)・マケドニア語 (mk) は、使える規則のライセンスが Kumiori と合わない (GPL・LGPL だけか、ライセンスの表示が無い) ので、ハイフネーションしません。`language` は ISO 639-2 の 3 字の符号 (`eng`・`deu` など) でもよい。規則はハイフネーションを使う文書を開いたときだけ読み込む。5 字未満の語は分けない。 `country` を指定すると、`language` と合わせて規則を選ぶ (`language="en" country="GB"` は en-GB。XSL 1.1 §7.10.1)。`script` は規則の選び分けに使わない。ハイフネーションの制限: `hyphenation-character` (行末に出す文字。指定が無ければ、仕様モードは初期値の U+2010 (§7.10.5)、互換モードは U+002D。U+2010 の字形は、語の文字と同じ欧文のフォントのものを使う。ソフトハイフンで分けた行にも出す)、`hyphenation-remain-character-count`・`hyphenation-push-character-count` (分け目の前・後の最小の字数。§7.10.6・§7.10.7)、`hyphenation-ladder-count` (ハイフネーションした行が続く数の上限。§7.16.2。超える行は語を次の行へ送る。ほかに折り返せる位置の無い行は、上限を超えても分ける) を読む。CSS の `hyphenate-character`・`hyphenate-limit-*` と同じ受け皿 (`hyphenLimits`) にコピーする。`hyphenation-keep` の `column`・`page` (§7.16.1) は読まず、未対応として報告する (行を分けた後のページ分けで、行を分け直さないため)。

描画できない形式でも、大きさはファイルの先頭から読む (`src/imageInfo.ts`) ので、プレースホルダーは正しい寸法になる。`fo:external-graphic` の `border`・`padding`・`background-color` は、画像 (width / height の枠があれば枠) の外側に描画する。

## 公開されているサンプルの FO での結果

公開されている XSL-FO のサンプルの `.fo` (サンプルそのものは同梱していない) を変換して組版した結果。
下の箇条書きは XSL-FO の読み込みを作った初期 (2026-10 末) の記録で、挙げた未対応・崩れはその後の PR で対応した (`BACKLOG.md` の完了の項)。組んだ結果は、`scripts/compare-pdf.mjs` (`--ref` にサンプルの PDF のディレクトリ) でサンプルの PDF と見比べて確認している (手順は [`docs/development.md`](development.md) の「サンプルの PDF との比較」)。

初期の記録:

- **すべてのサンプルで変換・組版とも成功** (例外なし)。
- 出現数が多い未対応: 実線以外の罫線、画像、`text-align-last`、`keep-with-next`、
  ルビ以外の `inline-container`、`font-style`、`baseline-shift`、段組。
- 目次 (`page-number-citation` + `leader`)、脚注、`float` (side / before)、`page-sequence-master` の左右切り替え、`marker` の見出し、
  表 (`rowspan` / `colspan`)、縦書き (`tb-rl`)、ルビは、サンプルどおりの構成で組めることを確認。
- 見た目が崩れる例: マージン領域へ張り出す `float` (`marginal-notes-*`)、`reference-orientation` による回転、段組。

## ラテン文字のフォールバック

Noto Serif/Sans JP のラテン字幅は Times/Arial より広く、Times/Arial の字幅を前提に作られた文書と改行位置がずれる。
そこで `FontManager.setLatinFallback()` により、ラテン文字 (U+0020–007E・U+00A0–024F (§ ¨ ° ± ´ ¶ × ÷ を除く)・U+1E00–1EFF・欧文の合字 U+FB00–FB06。`isLatinForFallback`) を
Tinos (明朝系) / Arimo (ゴシック系) で計測・描画・PDF 埋め込みする。和文は従来どおり Noto JP。
FO が指定する MS 明朝 / MS ゴシック自体は未搭載のため、完全一致ではなく Times/Arial 互換幅となる。

## 脚注の区切り線

`xsl-footnote-separator` の `fo:static-content` の中身 (`fo:leader`・文字・画像・背景色や罫線のあるブロック) を、
そのまま脚注領域の幅で組んで区切りにする。`fo:leader` は本文の中と同じに組む: `leader-pattern="dots"` はフォントの点の文字を並べ、
`rule` は実線 (`rule-thickness` 反映)、`leader-length` のパーセント値は脚注領域の幅に対する割合。
`xsl-footnote-separator` の `fo:static-content` が無ければ、区切りを描画しない。
あっても中身が空 (文字・`fo:leader`・画像・背景・罫線のどれも無い。空のブロックだけなど) のときも、同じく描画しない (どのモードでも。通知も出さない)。
XSL 1.1 §6.12.1.3 で、区切りは、この `fo:static-content` を組んで返る領域で、仕様に既定の区切り線は無い。

## 段組

`fo:region-body` の `column-count` / `column-gap` は `PageMaster.columns` に、`fo:block` の `span="all"` は `LBlock.span` に変換する
(フロー直下のブロックだけ有効)。段は inline 方向に並び (縦書きでは上下)、段が埋まると次の段、最後の段が埋まると次のページへ流れる。
`span="all"` の直前の段は、最後のページの段の高さを二分探索で縮めながら試し組みして釣り合わせる。ただし span のブロックが改ページで始まる (または直前のブロックが改ページで終わる) ときは、直前のページの段は釣り合わせない。入れ子のブロックの `span="all"` を flow の直下へ出して効かせるのは互換モードだけ (仕様では flow の直下のブロックにだけ効く。§7.21.4)。
フローの末尾 (span の後ろが無いとき) の段は、既定では釣り合わせない (region-body に `axf:column-fill="balance"` があれば釣り合わせる)。ブロックコンテナー内の段組 (`axf:column-count` / `axf:column-gap` / `axf:column-rule-*` / `axf:column-rule-display`) にも対応 (高さの指定があれば段を順に埋め、無ければ釣り合わせる)。高さの指定の無い段組のコンテナーは、ページに収まらなければ、ページをまたいで段を続ける。block 方向の罫線・padding のあるものも、罫線・padding・背景を持つブロックと中の段組に分けて組み、ブロックの断片ごとに、そのページの段を入れる (切れ目の罫線・padding は `conditionality` で決める。XSL 1.1 §4.3.1)。段組の段の中の段組 (入れ子) も、外の段をまたいで分ける (罫線・padding のあるものは、段組の入れ子の深さ 2 まで。制限: それより深いものは 1 つのボックスに組むので、ページより長ければページの下へはみ出し、警告「ボックスがページより大きいため溢れます」を出す)。接頭辞の無い `column-count`・`column-gap` を `fo:block-container` に書いたものは、互換モードだけで読む (`fo:region-body` のプロパティなので、仕様どおりのモードでは読まずに 1 段で組み、警告を出す。XSL 1.1 §7.27.2・§7.27.3)。
ブロックコンテナー内の段組 (アンテナハウスの拡張。XSL 1.1 には無い) の中の `break-before` / `break-after` の `page`・`even-page`・`odd-page` も、ページの区切り (残りの段を空けて、次のページ (偶奇が合わなければ白ページを挟む) の最初の段から続ける。区切りの前の段の組は釣り合わせない)。段組の最初の子の `break-before`・最後の子の `break-after` のページの区切りは、段組の前・後ろの区切りにする。高さの指定のある段組 (ページをまたげない) の中では、段の区切りにする。
`span="all"` のブロックは、入れ子のブロックの中のものも (どのモードでも。製品のサンプルに合わせる)、コンテナーの幅に置き、その前後で段の組を分ける (ページをまたぐ段組でも)。分けた外側のブロックとコンテナーの断片は、同じ FO の続きの領域として扱う: `id` はどの断片にも付き (`fo:page-number-citation-last` は最後の断片のページ。§6.6.12)、`text-indent` は最初の断片の最初の行だけに当てる (§7.16.11)。段の組の最初の段の先頭の `break-before="column"` では、段を空けない (§4.8: 区切りの条件が、もう満たされている)。
ブロックコンテナー内の段組の段と、`span="all"` のブロックの領域は、それぞれ参照領域として扱う (コンテナーは §6.5.3 の参照領域。region-body の段と span の領域 (§6.4.13・§6.4.14) と同じ): 領域の先頭と終わりの `conditionality="discard"` の余白 (`space-before`・`space-after`) は捨て、`retain` の余白 (`margin-top`・`margin-bottom` から来るものを含む。§5.3.2) は残す (§4.3.1)。段の組の最初の段の先頭の `space-before` も捨てるので、1 段目と 2 段目の最初の行は同じ高さに並ぶ。`span="all"` のブロックの `margin-bottom` は、互換モードでも残す (製品のサンプルに合わせる。region-body の段組の `span="all"` のブロックも同じ)。
段の釣り合わせでは、`keep-together.within-column="always"` (`within-page`・`keep-together="always"` も) のブロック・ブロックコンテナー・表を、段を低くして 2 つの段に分けない (§7.20.3)。分けずに収まる最小の段の高さにする。1 段に収まらない高さのもの (分けずに組むと、段組のボックスが置く場所に入らないもの。置く場所の高さは、ページの残りから、前の余白 (先頭で捨てるものは除く)・コンテナーの padding と罫線・前の `span="all"` のブロック・中の脚注の分を除いたもの。絶対配置のコンテナーの中では、包含ブロックの残り (位置の指定とコンテナーの padding・罫線を除く。仕様どおりのモードの、`top` だけで高さの無いコンテナーは、本文領域の下端まで)、高さを決めたコンテナーの中では、その高さの残り、`fo:float` の中では、版面の高さ。90°・270° 回したコンテナーの中では、段の block の向きの版面の大きさ) は、これまでどおり 2 つの段に分けて、ページに収める (keep は、満たせなければ破る)。
段の先頭の行が入るかを確認するときは、段の先頭で捨てる余白 (`discard` の `space-before`) を数えない (§4.3.1。釣り合わせで、その余白の分だけ段を高くしない)。ページの残りが少ないために、段組のコンテナーを次のページの先頭へ送るときは、コンテナーの `discard` の `space-before` も、ページの先頭で捨てる。

`span="all"` の切り替わりは、参照領域の境: `span="all"` のブロックと、そうでないブロックは、別の span-reference-area の中の normal-flow-reference-area に入る (XSL 1.1 §6.4.14)。参照領域は余白の並びを断つ (§4.2.5) ので、切り替わりの前後の `space-after`・`space-before` は相殺せず、`conditionality="discard"` (既定) のものは捨て、`retain` のものだけが残る (§4.3.1)。続く `span="all"` のブロックどうしは同じ領域に入り、ふつうに相殺する。絶対配置の `fo:block-container` の `top` は、最も近い祖先の参照領域から測る (§7.6.1) ので、span の後のボックスは、span の後の領域の上端が基準 (`LBlockContainer.areaOffset`。行の進む方向の位置と幅は、段ではなく本文の領域が基準のまま)。
1 段の本文 (`column-count` が 1) は、仕様では領域が 1 つで足りる (§6.4.14 の「precisely enough」) ので、仕様モードは領域を分けない (前後のアキは相殺する)。互換モードは、アンテナハウスと同じく、1 段でも span の切り替わりで領域を分ける (`LPageSequence.spanAreas`)。

border-collapse: collapse の表 (隣り合うセルが境界線を共有する表。`border-collapse="collapse"`) の外側の罫線は、半分だけが表の幅・高さに入り、残りの半分は余白の領域にある (CSS2 §17.6.2)。前後のアキが罫線の半分より小さくても、外の半分はそのまま外へ出る (参照領域の先頭でも)。

行グリッド: `axf:baseline-grid` の `new`・`root`・`none` を、HTML の `-ah-baseline-grid` と同じ受け皿 (`LBlock.baselineGrid`) に読む (`fo:block-container` は、`new`・`root` のとき中身をその指定のブロックで包む)。`axf:baseline-block-snap` は未対応。

## SVG

`fo:external-graphic` の SVG は、PDF ではベクタ命令のまま埋め込む (path・基本図形・transform・塗り/線・不透明度・破線)。
transform は CSS の書き方 (単位の付いた値・style と `<style>` の transform・transform-origin・transform-box) も読む。opacity の要素・mix-blend-mode の付いた g など・isolation: isolate の要素は、子をまとめた透明のグループ (Group の付いた Form XObject) で描画する。visibility は受け継ぎ、visible に戻した子は描画する。
線形・円形グラデーション (塗り・線。spreadMethod の repeat・reflect、焦点の円の半径 fr も。stop-opacity は、不透明度をグレーにした同じグラデーションの輝度のソフトマスク)、clipPath (clipPathUnits の objectBoundingBox も。要素の外接矩形の 0〜1。clip-path の CSS の基本図形 (inset()・circle()・ellipse()・polygon()・path()・xywh()・rect()) と参照のボックスも)、use / symbol (外のファイルの要素 (icons.svg#a) も。SVG の場所を基準に、文書のファイルを引く)、pattern (タイリングパターン。中身はほかの図形と同じに描画する。マスクを含む中身は除く)、`<style>` の規則 (要素名・.class・#id のほか、結合子・属性・疑似クラスの選択子。Selectors 4。:hover などの動的な疑似クラスと疑似要素は当たらない。@media は印刷の画面として照合する。var()・calc() も読む)、text (読み込み済みのフォントの字形のアウトラインにする。PDF では、単色の塗りだけの文字 (線・グラデーション・パターンが無く、傾けて描画しないもの) を、そのフォントを埋め込んだ PDF の文字として描画する。ビューアーの文字の描画の仕方 (ヒンティング) が本文と同じになり、文字として選べる。x / y・dx / dy・rotate の文字ごとの並び (em も)・tspan・text-anchor・font-size / family / weight / style (斜体のフォントが無ければ立体を傾ける)・baseline-shift・dominant-baseline・alignment-baseline (基線は CSS Inline 3 の付録 A.2 のとおりにフォントの上下の高さから作る)・letter-spacing・word-spacing・text-decoration (tspan でも)・paint-order。縦書きの writing-mode・text-orientation は、文字を立てるか寝かせるか・縦書き用の字形を本文の縦書きと同じに決める)、
入れ子の svg と viewBox のある symbol (枠に viewBox を preserveAspectRatio で合わせ、overflow が visible でなければ枠でクリッピングする)、
switch (条件を満たす最初の子。requiredExtensions の付いた子は満たさない。systemLanguage は、画像を置いた所の言語 (xml:lang・language。3 字の符号も読む。無ければ実行環境の言語) に合うか。switch の外の要素も、条件が満たされなければ描画しない)、
marker (始点・途中・終点の頂点に置く。orient の auto・auto-start-reverse・角度、markerUnits、viewBox と refX / refY。overflow が visible・auto でなければ marker の枠でクリッピングする。ただしコマンドの互換モード (`--compat antenna`) の XSL-FO では、overflow の指定が無い marker はクリッピングしない)、
textPath (パスに沿って 1 字ずつ置き、その場所の向きに回す。startOffset・text-anchor・side・baseline-shift)、
mask (中身を、マスクを使う要素の座標で図形にし、PDF では Form XObject の輝度 (mask-type: alpha なら不透明度) のソフトマスクにする。maskContentUnits の objectBoundingBox も。マスクの領域 x・y・width・height の外は隠す。入れ子のマスクは、内側のマスクで描画した図形をグループにして外側を掛ける)、context-fill・context-stroke (marker・use)、a のリンク (http(s) などの URL を、PDF のリンクにする)、image (PNG・JPEG・GIF・BMP・WebP・SVG。data: の URI か、SVG の場所を基準にした、文書のファイルの画像。preserveAspectRatio の meet・slice・none。SVG の画像は別の文書として組み (SVG 2 §12.3)、その中の参照はその SVG の場所を基準に引く。SVG の画像の中の SVG の画像は 8 段まで、自分を指す画像は描画しない。1 つの SVG で組む SVG の画像は 256 個まで。組めない SVG の画像は、その image だけを描画せずに警告 (`image/partial`) に出す。width・height を書かない (auto の) image は、画像の本来の大きさで、片方だけなら縦横比から決める (SVG 2 §12.3。本来の大きさの無い向きは、いまの viewport の大きさ)。引けない画像の image は描画せずに、警告に出す)、mix-blend-mode (normal のほかの 15 通り) もベクタのまま出力する。
`<style>` の @font-face・@import・@charset・@namespace は読み飛ばし、SVG でない名前空間の要素 (Visio の v:・Illustrator の i: など) は描画しない。
filter・マスクを含むパターン・読めない CSS セレクターを含む SVG は、従来どおり 300dpi でラスタライズする。
Node のコマンド (`dist-cli/cli.js`) ではラスタライズできないので、filter は、要素の結果 (in・in2・result) をたどって、元の図形・影 (SourceAlpha から作った 1 色の形)・塗りつぶしのレイヤーの並びとして求め、図形で近似する
(feDropShadow・feGaussianBlur・feOffset・feFlood・feColorMatrix・feComponentTransfer・feComposite の over・in・out・atop・feBlend (16 通りの描画モード)・feMerge。結果は filter の領域でクリッピングする。
feColorMatrix・feComponentTransfer は図形の色を変える (color-interpolation-filters の linearRGB・sRGB。画像・パターンの塗りの色は図形では変えられないので、下のピクセルの計算に回す)。Figma の書き出す影もこの形。
ぼかしは、0・0.5σ・σ・1.5σ・2σ 太らせた半透明のコピーの重ね。ぼかしだけのものは元の図形のまま)。図形で近似できない filter (feTurbulence・feMorphology・feDiffuseLighting・feSpecularLighting・feDisplacementMap・feConvolveMatrix・feImage・feTile・feComposite の arithmetic など) は、要素の図形を filter の領域のピクセルに描画してから、Filter Effects 1 のとおりにピクセルで計算し、結果を画像として置く (src/svgFilterRaster.ts)。
どちらの方法でも、filter の元の図形には、その要素と祖先の clip-path・mask・opacity を掛けず、filter の結果をクリッピングし、マスクで隠し、不透明度で薄める (Filter Effects 1 §5・CSS Masking 1 §2 の順)。
foreignObject の中身 (HTML・MathML) は、API・コマンドでは本文と同じ HTML の組版で、foreignObject の幅のページとして組み、組んだページを SVG の図形にして描画する (背景・罫線・表・画像・数式も。枠の外は切る)。組む仕組みの無いとき (renderPdf を直に使うときなど) は、HTML の文字だけを近似して描画し、HTML でない中身はプレースホルダーで描画して警告する。

## 区切り領域・斜体・上付き

- `xsl-footnote-separator` に文字や背景色つきのブロックがあれば、線ではなくその内容を、脚注領域の幅いっぱいに組んで区切りにする。
- `xsl-before-float-separator` は、`float="before"` のある段・ページだけ、前方 float と本文の間に置く (`LPageSequence.beforeFloatSeparator`)。
- 脚注本体のブロックの `space-after` は、次の脚注との間隔になる。脚注本体は、参照元のブロックのフォント・揃え・色を引き継ぐ。
- `font-style="italic|oblique"` は、斜体・斜めのフォント (一緒に渡したフォント・`--font` / `fonts` で追加したフォントの、OS/2 の fsSelection に ITALIC・OBLIQUE の印のあるもの) があればそのフォントで組む (CSS Fonts 4 §5.2 の照合: 幅 → 傾き → 太さ。XSL 1.1 §7.9.7)。無ければ疑似斜体 (12° の傾斜。Canvas・PDF とも同じ式)。`fo:inline` の `baseline-shift` (super / sub / 長さ) はグリフの持ち上げで表す。ずらした文字のある行は、その文字の行の高さの領域 (半行間を含む) をずらした分だけ広がる (`line-height-shift-adjustment="disregard-shifts"` なら広げない)。
- 画像などのボックスのある行 (文字の無い行を含む) の、ブロックの文字の矩形 (nominal-requested-line-rectangle。XSL §4.5) は、ブロックの nominal-font (§5.5.7: font-family などで選ぶフォント) の上下で決める。総称ファミリー名 (serif など) は和文と欧文のフォントの組に当てているので、日本語・中国語・韓国語の文書 (言語の指定が無いときも) は組の和文のフォント、それ以外の言語の文書は欧文のフォントを nominal-font とする。
- `line-height.conditionality="discard"` は、参照領域 (ページ・段・ブロックコンテナー・インラインコンテナー・表のセル。XSL §6.5.3・§6.6.8・§6.7.10) の最初の行の上の半行間と、最後の行の下の半行間を捨てる (XSL §7.16.4・§4.3.1)。行と参照領域の端の間に、罫線・余白 (padding) のあるブロックの端があれば捨てない (§4.3.1)。`line-stacking-strategy="line-height"` では、半行間は行の矩形に含まれるので捨てない (§4.5 の Note)。line-height を数・長さで指定すると retain に戻り、conditionality だけの指定は受け継いだ値を変える。`line-height.precedence` (§4.3.1): force (既定。line-height を一つの値で指定したときも force) は続く行の上下の半行間を足し、数なら同じ段落の続く行の半行間は大きい方だけを残す (`line-stacking-strategy="line-height"` では重ね合わせない)。`line-height.minimum`・`.maximum` は、行送り (optimum、無ければ normal) を下限・上限の間に収める (余白の伸び縮みで行を調整することはしないので、行送りは常にその値)。
- `axf:ligature-mode="latin"` (欧文の合字) は、フォントが合字の文字 (U+FB00〜U+FB04) を持てばその文字に置き換え、Unicode に合字の文字の無い並び (fft・ffk など) も、フォントの合字の表 (OpenType の liga) で 1 つの字形になるなら合字にする (横書きで、letter-spacing の無いとき)。フォントが合字を持たなければ (Tinos の ff など) 合字にならない。
- 回転した (reference-orientation="90"・"270") ブロックコンテナーを中身の大きさでページごとに置くときも、中の先頭の余白 (space-before) は捨てる (参照領域の先頭)。

段組での脚注・前方 float・区切り: 既定では、前方 float とその区切りは本文領域の上端、脚注とその区切りは下端に、
全段を貫く幅で置き、段はその間に組む。領域の高さは組んでみないと分からないので、再組版して決める。脚注の領域の高さ (ページごとの予約) は、組版の中で、ページの始まりごとに決める: 前の回の組版の脚注の参照の、本文の並びの位置から、そのページに入る脚注と要る高さを見積もって、収まる最小の予約にし、同じ所から始まるページは、前の回に収まった予約に固め、収まらなかったら上げる (ふつうは 2〜4 回で収まる)。本文のあるページの予約は、本文の 1 行半の高さを残す。前方 float の領域の高さは、前のページから順に固める。再組版は最大 16 回で、上限で終わっても、脚注は本文が使った高さの下に置き、入らない分は次のページへ続ける (本文と重ねない)。
`axf:footnote-position="column"` を `fo:region-body` に指定したときだけ、脚注を段ごとに置く (`PageMaster.columns.footnotePosition`)。
`axf:footnote-stacking="inline"` (`fo:page-sequence`、無ければ `fo:region-body`) は、脚注を行の進む方向に並べる (`FootnoteOptions.stacking`)。同じページ (段組のページでは同じ脚注の領域) の脚注を 1 つの段落に続けて組み、1 行に収まる脚注は行の途中で分けずに、前の脚注の行の残りに入らなければ次の行から置く (アンテナハウスのサンプル FO 集の axf-footnote-1 に合わせた)。脚注どうしの間の空きは、脚注の本体に書く。本体が書式だけの `fo:block` 1 つなら、その中身を並べ、それより複雑な本体の脚注はブロックとして置く。`block` (既定) は、これまでどおり。
`axf:footnote-position="outside"` (横書きのページ・段組でない本文) は傍注にする (`PageMaster.sideNotes`)。奇数ページは region-end、偶数ページは region-start の領域の幅で脚注の本体を組み、参照する行の上端の高さから置く。前の傍注に重なるときは、その下へ送る。そのページに領域が無ければ、ふだんの脚注にする。
段組でないフローでも、ページの先頭に来るフローの最初のブロックの `space-before` (`conditionality="discard"`) はそこで捨てるので、行がページに入るかの判定でも数えない (§4.3.1)。
`space-before.conditionality="retain"` は、段・ページの先頭でも余白を残す (`BoxStyle.retainSpaceBefore`)。段組の先頭のブロックにあるときは、続く段の先頭も同じ量だけ下げる。

## フォントの読み込み (MS 明朝・MS ゴシックなど)

画面の「フォントを読み込む」で、お使いの PC にある TTF / OTF / TTC を選ぶ (Windows なら `C:\Windows\Fonts` の `msmincho.ttc`、`msgothic.ttc`)。
TTC はフォントごとに単独のフォントに分け (`src/fontLoader.ts`)、英語のファミリ名と別名 (和名) を読む。読み込んだフォントは IndexedDB に保存し、次回も使える。外部へは送らない。

FO の `font-family` は、並び全体で解釈する (和名・全角・空白の違いは吸収: `ＭＳ 明朝` = `MS Mincho`)。
- 先頭が読み込んだフォント: 欧文も含めてそのフォントで組む。
- `Times New Roman, ＭＳ 明朝` のように欧文用のフォントが先にある: 欧文は Tinos (ゴシック系なら Arimo)、和文は読み込んだフォントで組む。
- 一致するフォントが無い: 従来どおり (ゴシック系は Noto Sans JP、それ以外は Noto Serif JP。太字は、同じフォントの Bold)。

PDF には、使ったフォントだけをサブセットで埋め込む。フォントのライセンスは、読み込む方の責任で確認すること。

## keep-with-next・text-align-last・罫線の線種

- `keep-with-next` / `keep-with-previous` (`always` または 1 以上の整数) は、`LBlock.keepWithNext` / `keepWithPrevious` へ。つなげた並びと、その次のブロックの先頭が同じページに載るかを試し組みで調べ、載らず、改ページすれば載る場合に限り、並びの前で改ページする。
- `text-align-last` は `textAlignLast` へ (継承される)。`relative` は未指定と同じ (両端揃えの最終行は先頭詰め)。
- `border-style` は dotted / dashed / double / groove / ridge / inset / outset を `BorderSide.style` に保持し、Canvas・PDF とも矩形の組み合わせで描画する。
  パターンと角は次のとおり:
  - 辺を時計回り (上は左から右、右は上から下、下は右から左、左は下から上) に描画する。破線は、太さ w に対して [線 4w・空き 2w] を、半分の長さ (2w) の線から始める。点線は、線の中心を通るパス (両端から w/2 内側) に、2.5w ごとの丸い点を置く。どちらも端でパターンを均さず、反対の端は余りのまま終わる。時計回りで前の辺が同じ種類・太さ・色なら、パターンは角をまたいで続く。
  - groove / ridge / inset / outset の明るい側は白と半々に混ぜた色、暗い側は元の色の 2/3。角は、外の角と内の角を結ぶ線で斜めに突き合わせる (実線は、隣の辺と色か種類が違うときだけ)。表のセルは表の外の角だけを突き合わせ、中の罫線との交わりでは、横の線を切らずに通す。帯が 0.5pt より細いときは、線 (stroke) で描画する (表示で 1 ピクセル以上の太さになる)。
- 段組のブロックコンテナー (`column-count`) の中の要素の幅とパーセント値の基準は、1 段の幅 (例: `width="80%"` の画像は 1 段の幅の 80%)。
- 段組で、段をまたぐ (`span="all"`) ブロックの後の強制の段区切り (`break-before="column"`) では、次の段の先頭の retain の余白を、見出しの space-after と二重に空けない (1 段目の先頭とそろう)。
- 回り込み (float) の横に並ぶ行がページをまたぐときも、`widows` / `orphans` を守る (次のページへ行く行が widows に満たなければ、このページの行を送る)。
- 段組のページ (region-body の `column-count`) でも、flow の中の要素の幅とパーセント値の基準は 1 段の幅 (例: 段組のページの `inline-progression-dimension="50%"`)。段をまたぐ (`span="all"`) ブロックは本文の幅。
- `inline-progression-dimension.minimum` だけの指定: 領域の幅が下限より狭ければ下限の幅にする。`block-progression-dimension.minimum` だけの指定: 中身が少なくても、その高さを取る (`BoxStyle.minBlockSize`)。
- 互換モードの絶対配置のブロックコンテナーで、`left`・`right` のどちらも無いときは、内容の端を基準の領域の左端に置き (枠はその外)、幅の指定が無ければ基準の領域の右端までにする。`top` だけのときに下端まで伸ばすのは、`block-progression-dimension.minimum` の無いときだけ。

## text-align の inside / outside

綴じ側を基準にした揃え。奇数ページでは inside = start (左)・outside = end (右)、偶数ページでは逆。組むページの偶奇は行を置く時点で決まるので、
ページをまたぐ段落でも、ページごとに寄せ方が変わる。ブロックコンテナー・表のセルの中では、そのコンテナーが置かれるページで決まる (`FlowHost.pageNumber`)。
縦書きの行では、綴じ側 (左右) が行の向き (上下) に無いので、どのページでも inside = start・outside = end (XSL 1.1 §7.16.9 の「どちらでもなければ」)。

## start-indent / end-indent と border・padding

`start-indent` / `end-indent` は、border・padding の**内側** (内容領域) の端が、親の内容端から何 mm かを表す。border・padding はその外側に付くので、
`margin = indent の差分 − border − padding` (負になることもあり、親の枠からはみ出す)。`margin-left` などを指定した場合も、子が継承する indent は
親の内容端 + margin + border + padding として数える。

罫線の描画順: ブロックの罫線は、子の描画のあとに (最前面に) 描画する。`start-indent` などで子が親の枠の外へはみ出したとき、親の罫線が子の背景・罫線に隠れない。

letter-spacing: 値 (長さ) で指定した行は字間が固定なので、`text-align="justify"` でも字間を伸縮せず、行を左 (start) に詰める (`fixedLetterSpacing`)。`letter-spacing="normal"` で解除する。

根拠 (XSL-FO 1.1 §7.17.2): `letter-spacing` が `normal` のときだけ、処理系は両端揃えのために字間を調整してよい。`<length>` では、両端揃えのために字間をそれ以上広げも縮めもしてはならないので、`.minimum` = `.optimum` = `.maximum` となる。
`<space>` 形式 (`letter-spacing.minimum` / `.maximum`) は、その範囲内で調整できる。ここでは `.maximum − .optimum` を、1 字間あたりの広げる上限 (`letterSpacingStretch`) として扱う (縮める側の `.minimum` は、下の「`letter-spacing.minimum`」の項)。
単語間の空白との調整順序は処理系依存 (仕様)。Kumiori は、字間を長さで指定した行では空白も伸ばさない。

`fo:inline` の `inline-progression-dimension` (固定の長さ) は `LInline.width` になる。内容が短いときは、余りを空白で埋め、inline の背景色をその空白にも付ける
(例: `<fo:inline inline-progression-dimension="2em" background-color="yellow"/>` は 2em 幅の黄色いボックス)。

keep-with-next が連なる並び: 並びの先頭ブロックと、並びの次のブロックの先頭が、同じページ (段組では同じ段) に載ることを試し組みで確認する。載らず、新しいページ (段) なら載るときだけ、並びの前で改ページ (改段) する。

`fo:external-graphic` の `content-width` / `content-height` のパーセント値 (`60%` など) は、画像本来の大きさ (px × 0.75 = pt) に対する倍率として扱う (`LImage.widthScale` / `heightScale`)。
周りの幅に対する割合ではない。`width` / `height` のパーセント値は、これまでどおり周りの幅に対する割合。

長さの式: `space-before="20mm+18pt+30pt"` のような、長さの足し算・引き算 (`+` / `-` でつないだ項。単位は pt・mm・cm・in・px・pc・em・%) を解釈する。掛け算・割り算・括弧・数の関数 (`floor()`・`round()`・`min()` など) も解釈する (後述の §5.9)。性質の値を参照する関数 (`from-parent()`・`inherited-property-value()` など) は、仕様モードの start-indent・end-indent の値の中の `from-parent()`・`inherited-property-value()` (親の計算値に置き換える。§5.10.4) を除いて未対応で、警告に出す。

## XSL 1.1 仕様に合わせた変更 (仕様レビュー)

- 表の `border-collapse` は初期値 `collapse` (§7.28.3)。隣り合うセルの罫線は、太い方 (同じなら線種 double > solid > dashed > dotted …) を 1 本だけ描画する。
  collapse の表の幅の指定は、外枠の罫線の中心から中心までの幅で、外枠の罫線の外の半分は表の外 (余白の側) へ出る (CSS 2.1 §17.6.2)。
  互換モードでは、行の高さの指定も罫線の中心から中心までとして測る (表が持つ外枠の罫線に接する行は、その罫線の半分だけ低く、行間の罫線は、その半分ずつを上下の行が持つ)。
- `table-cell` の `display-align` (継承される) に対応。
- `line-height` を長さ・パーセント値で指定したときは、計算済みの長さのまま継承する (§7.16.4)。数値は比のまま。
- margin-top などの block 方向の前側の margin から決まる space は、ページ・段の先頭でも残す (§5.3.2 の conditionality=retain)。
- 空白・改行: `linefeed-treatment` / `white-space-treatment` / `white-space-collapse` / `wrap-option` と略記 `white-space` を、それぞれの初期値どおりに扱う。タブは空白 1 つ。
- `font-size` のキーワードは medium (仕様モード 12pt・互換モード 10pt) から 1 段ごとに 1.2 倍。線種だけ指定した罫線の太さは medium。罫線の `thin` / `medium` / `thick` は、仕様モードでは CSS の値 (0.75pt / 2.25pt / 3.75pt)、互換モードでは 1pt / 3pt / 5pt。
- 改ページ: `break-before` / `break-after` の `column` (段組なら次の段)・`odd-page`・`even-page` (偶奇が合わなければ白ページを挟む) に対応 (§7.20.2)。段組 (region-body の `column-count` と、ブロックコンテナー内の段組) で `page` は、残りの段を空けて次のページへ。段の組の最初の段の先頭の `column` では段を空けない。表の `break-before/after` も効く。アンテナハウスの拡張の `axf:break-distance` (長さかパーセント値) があれば、ページ (段) の残りの高さがその値より小さいときだけ区切る (パーセント値は本文の高さに対する割合。どのモードでも読む)。表の本体の最初の行の `break-before`・最後の行の `break-after` は、表の前・後ろの区切りにする (見出しも一緒に次のページへ。リストの最初・最後の項目も同じ。§7.20.1・§7.20.2)。表のセル・リストの項目の本体の中のブロックの `break-before/after` は、その所で行 (項目) を分ける (§4.8: 区切りの条件は必ず満たす。同じ行のほかのセルの中身は動かさない)。
- `initial-page-number` の `auto-odd` / `auto-even`、`force-page-count` (既定 auto: 次の page-sequence の initial-page-number が数値なら、それに続くよう最後のページの偶奇を合わせる) に対応 (§7.27.6-7)。
- `id` を inline・wrapper・表の行・セル・リスト項目・ブロックコンテナー・画像・inline-container からも取り込み、page-number-citation の参照先にする。
- writing-mode: `tb-lr` は行を左から右へ積む縦書き (`vertical-lr`)。`lr` / `tb` は `lr-tb` / `tb-rl` の略。`rl-tb` (`rl`) と `direction="rtl"` は右から左の横組み (`direction: 'rtl'`): 行は右から並べ、start / end は右 / 左、`text-align` の left / right は end / start、表 (リスト) の列も右から。文字の並べ方は UAX #9 (Unicode Bidirectional Algorithm、Unicode 18.0.0) で決める (下の「双方向のテキスト」)。アラビア文字などのつながる文字 (Joining_Type が D・R・L・C の文字と、その後ろの結合記号) は、並びを 1 単位にまとめてフォントの字形の置き換えで測り、描画する (語頭・語中・語尾・独立形と、ラーム・アリフなどの必須の合字。横書き)。単位の中の記号の位置などの GPOS の調整も、測る幅と PDF の文字の位置に入れる。ルビのはみ出しは扱わない。下から上へ・行ごとに向きの変わる値 (§7.29.7) は、横・縦で組んだ後に軸を裏返して表す: `bt-lr`・`bt-rl` は縦書きの行の中を下から上へ (横向きに組む欧文の文字の向きは上から下のまま)、`lr-bt`・`rl-bt` は行とブロックを下から上へ積む、`lr-alternating-*` は偶数行を逆の向きに並べ、`lr-inverting-*` は偶数行を 180 度回す (逆さの文字で右から左)、`tb-lr-in-lr-pairs` は 2 字ずつの縦中横を縦に積む (1em に収める)。block-container と、page-sequence・region-body の writing-mode に効く。裏返すコンテナーは、高さの指定が無くてもページをまたがずに 1 つのボックスにする。
- リージョンの枠線 (互換モードだけ描画する) は、リージョンの内側に描画し、中身 (static-content・本文) はその内側に置く (中身は枠の太さの分だけ内側に入る。thin の枠なら 1pt、medium の枠なら 3pt)。
- リージョンの配置は、`simple-page-master` の書字方向で決まる辺に置く (§6.4.15-18)。tb-rl のページなら region-before は右端、region-start は上端。リージョンと本文の書字方向の既定は、ページの書字方向。
- keep: 表の行・リスト項目の `keep-with-next` / `keep-with-previous` (つながった行はまとめて次ページへ。1 ページに入らない長さなら分ける)、表の `keep-together` と `keep-with-next`、inline の `keep-together` (within-line: 行の途中で分割しない)。強さの整数は、仕様どおりのモードで比べる (全部を満たせないときは、弱い keep から緩める。XSL 1.1 §4.8: keep-with-next の並び (表の行・リスト項目の並びと、表・リストとその前後のブロックのつながりも。表を 1 つのボックスとして扱わない) が新しいページにも入らなければ、ページに入る範囲のいちばん弱いつながり (同じ強さなら最後のもの) で区切り、前とのつながりより弱い keep-together のブロックは送らずに分ける)。`within-page` だけの keep は、表の行・段組のコンテナーの中でも、同じページの段の区切りを許す。

## 既定値の流儀 (互換モード / 仕様どおり)

`ImportOptions.compat` (画面では「仕様どおりの既定値で組む」) で切り替える。
- `spec` (既定): XSL-FO 1.1 の初期値どおり。font-size medium = 12pt (CSS2 の推奨)、line-height normal = 1.2 (推奨範囲 1.0〜1.2 の上限)、text-align start、ぶら下げ無し
- `antenna`: 10pt・行送り 1.2・行末の句読点を詰めて収める・語間と和欧間のアキを詰めない (AH Formatter 向けに書かれた文書を組むための値)

### 仕様どおりに組み、互換モードでだけ変えるもの

仕様 (XSL 1.1) どおりに作り、公開されているサンプルの PDF と見比べて組み方を変える必要が分かったものだけを、互換モード (`antenna`) で変えている。

| 項目 | 仕様モード (`spec`) | 互換モード (`antenna`) | 根拠 |
|---|---|---|---|
| 標準の属性に書いたアンテナハウスの拡張の値 (罫線の線種 `dot-dash`・`dot-dot-dash`・`wave`、`force-page-count` の数) | XSL 1.1 に無い値 (§7.8.20・§7.27.6) なので、書かなかったものとして扱い、警告に出す。`axf:` の付いた属性 (`axf:diagonal-border` など) に書いた線種は読む | 読む | XSL 1.1 の値の定義 (標準の属性の意味を変える拡張の値は、互換モードのときだけ読む) |
| 表の罫線を重ねるとき (collapse) の内側の線 | 隣り合うセルが半分ずつ持つ (§6.7.10) | 後ろ (右・下) のセルが全体の太さで持つ | サンプルの PDF との比較 (文字の位置) |
| letter-spacing | Alphabetic の文字の前後に半分ずつ。行頭・行末の分は捨てる (§7.17.2) | 句読点を含むすべての文字の後ろ | サンプルの PDF との比較 (行の分かれ方) |
| 行の高さ (max-height・line-height) | §4.5 の規則。文字の上下はフォントの ascent・descent | 従来の決め方 (フォントの上下の高さと em のボックスを使い分ける)。同じ大きさの文字の行は、ブロックの nominal-font の上下の高さに line-height を割り振る (和文と欧文の混じる行も行送りは line-height。欧文だけの行の基線も和文の行と同じ) | サンプルの PDF との比較 (§4.5 の規則にフォントの ascent・descent を使うと差が増えた。同じ大きさの文字の行の行送りと基線は、公開のサンプル 151 点の行の基線の位置との比較) |
| 表の行の height | minimum = optimum = maximum (§7.15.3) | 最小の高さ (中身が多ければ広がる) | 従来の比較 |
| capitalize | 語の残りの文字を変えない (§7.17.6) | 語の残りの文字を小文字にする | サンプルの PDF との比較 |
| ブロックの文字より大きい文字のある行 (max-height) | §4.5 の規則 | 文字の大きさのボックスを囲み、ブロックの半行間を上下に足す (§4.5 と同じ考え方) | サンプルの PDF との比較 |
| top だけを指定した絶対配置のコンテナー | 中身の高さ (CSS2 の絶対配置) | bottom を 0 として基準の領域の下端まで伸ばす | サンプルの PDF との比較 |
| 横書きの行の中の、縦書きを回した inline-container | 基線にそろえる | ボックスの中央を文字の中央の線にそろえる | サンプルの PDF との比較 |
| inline-container の中に block が 2 つだけあり、1 つ目の文字がまわりの文字の 0.8 倍より小さく、2 つ目が 0.8 倍以上で、どちらも文字だけのとき | 行内のボックスとして組む: 2 つの block を積み、1 つ目の block の行の基線を、まわりの行の基線にそろえる (§6.6.8)。2 つ目の block はその下の行になる | ルビとして組む (1 つ目の block がルビ、2 つ目が親文字) | AH Formatter 向けの文書のルビの書き方 (XSL-FO にルビの要素は無い)。推測の読み替えなので、互換モードだけにした |
| ハイフネーションした行の終わりの文字 (`hyphenation-character` の指定が無いとき) | U+2010 (§7.10.5 の初期値) | U+002D | 従来のまま (サンプルの PDF との比較はしていない) |
| 回転した block-container (90°・270°) がページをまたぐとき | 横幅は中身の大きさ | 本文の幅いっぱい (270° は右に寄る) | サンプルの PDF との比較 |
| 行がページ (段) に入るかの判定 | はみ出しは計算の誤差 (0.01pt) まで | 0.038pt までのはみ出しを許して、その行を置く (HTML の `--style ah` も同じ) | サンプルの PDF (CSS-Print 第 4 版の 75 ページ: 脚注の分を引いた本文の下端を 0.037pt 越える図のキャプションを、そのページに置く。サンプル FO 集の region-2: 1 段目の終わりで脚注の領域の上端を 0.039pt 越える行は、次の段へ送る) |
| 行に収まらない中身の、`text-align` の `center`・`end` | 行の始めにそろえる (XSL 1.1 §7.16.9 には収まらないときの規則が無いので、CSS Text 3 §6.1 と同じにする) | `center`・`end` のとおりにそろえ、はみ出す分を始めの側へ出す | サンプルの PDF との比較 (サンプル FO 集の axf-inline-overflow-align-1: 幅 0 の inline-container の中の、終わりにそろえた合印が左へはみ出す) |

### 仕様どおりにしたもの (両方のモード)

- 長さの式 (§5.9): 掛け算・割り算は足し算・引き算より強く結びつく。括弧・`mod`・`floor()`・`ceiling()`・`round()`・`min()`・`max()`・`abs()`。`proportional-column-width(N)+長さ` の列幅 (§5.10.4)。`lh` 単位 (行の高さ。XSL 1.1 に無い単位) は、互換モードのときだけ、どの長さでも、その要素の行の高さを基準に読む (`font-size` は親の行の高さが基準。`line-height` には使えず、読まずに通知する。仕様モードでは警告に出す)
- 表の罫線の重ね合わせ (§6.7.10): セル・行・行グループ・列・表の罫線から線分ごとに 1 本を選ぶ (table-footer も含む)。`hidden` はすべてに勝って線を消す。太さ・線種が同じで色だけ違えば、セル > 行 > 行グループ > 列 > 表。`transparent` の罫線は場所だけ取って描画しない
- `border-separation` / `border-spacing` (§7.28.5・§7.31.9)、`empty-cells="hide"` (§7.28.10)、table-row の無い表の `starts-row` / `ends-row`、セルの `column-number`
- 幅の指定がある `table-layout="auto"` の表も自動レイアウト (§6.7.3)。足りない幅は伸びる leader の列に配る
- リスト: ラベル・本体の start-indent は参照領域からの位置 (list-block 自身の字下げを二重に足さない)。本体の列の始端は、最初に start-indent を書いた本体の値 (`body-start()` なら provisional-distance-between-starts) で決める。ほかの項目の本体に長さで書いた start-indent は、それより大きい分をセルの始端の余白にする (小さい値は置けないので、読まずに報告する)。`label-end()` のラベルの終端は provisional-distance-between-starts − provisional-label-separation (§7.30.11)。list-item の space-before / space-after は行の前後の余白にして、隣の項目と重ね合わせる
- 余白 (§4.3.1): 同じ優先度の余白は、符号も含めて最も大きい値。強制改ページの後のページ先頭の conditional な余白は捨てる。retain の余白より後ろの conditional な余白は残す。ブロックコンテナーは参照領域なので、中の先頭・末尾の余白を外の余白と重ねない (§4.2.5)
- パーセント値の基準: margin・padding・text-indent は包含ブロック (親の内容) の幅 (§7.11.1)、height・block-progression-dimension は高さの決まった包含ブロックの高さ (§7.15.6)、ページ・region-body の margin はページ (page-reference-area) の幅、region の extent はページの寸法 (§7.27.4。負の値は 0)、baseline-shift は親の line-height (em はその inline の font-size。§7.14.3)、leader-length は置く領域の寸法 (§7.22.4)
- 罫線・余白の `.conditionality="retain"`: ページ・段で分かれた断片の切れ目でも残す
- 絶対配置 (§7.6.1): `right`・`bottom` は基準の領域 (本文領域・リージョン) の端から測る。`absolute-position="fixed"` はページが基準。一括指定 `position` も読む (§7.31.20)
- 一括指定 (§5.2・§7.31): `font`・`background`・`page-break-before`・`page-break-after`・`page-break-inside`・`size` を個別の性質に分けて読む (個別に書いた性質が勝つ)。`page-break-*` は §7.31.16〜§7.31.18 の表のとおり (`always` → `break-*="page"`、`left` → `even-page`、`right` → `odd-page`、`avoid` → `keep-with-previous`・`keep-with-next`・`keep-together` の `always`)。`font` のシステムのフォントの語 (`caption` など) は読まずに報告する。`size` の `landscape`・`portrait` は、用紙 (A4) の向き
- 寸法の上限・下限 (§7.15.8〜§7.15.11・§5.3.3): `min-height`・`max-height`・`min-width`・`max-width` は、書字方向で block / inline の `.minimum`・`.maximum` に当てる。横書きのボックスの `min-height` (高さの下限)・`max-width`・`min-width` (幅の上限・下限) と、表の行の block 方向の下限・上限を読む。横書きのボックスの `max-height` と、縦書きのボックスの上限・下限は、下の「block 方向の上限」の項 (そこに無いものは、組版に受け皿が無いので読まずに報告する)
- `clear` (§7.19.1): `fo:block`・`fo:table`・`fo:list-block` の `start`・`end`・`both` (`left` は `start`、`right` は `end`) は、その側の先の float の下から始める (`LBlock.clear`・`LTable.clear`)。`inside`・`outside` と、ほかの要素 (`fo:block-container`・`fo:float`・`fo:table-and-caption`) の `clear` は、下の「`clear` (§7.19.1) の `inside`・`outside`」の項
- `fo:folio-prefix`・`fo:folio-suffix` (§6.6.13・§6.6.14): 中身 (文字と行内の要素) を、ページ番号の前後に付ける。`fo:page-number` はそれを含む `fo:page-sequence` のもの (§6.6.10)、`fo:page-number-citation`・`-last` は `ref-id` の要素を含む `fo:page-sequence` (引いたページを作ったもの) のもの (§6.6.11・§6.6.12)。`axf:physical-page-number="true"` の参照には付けない。中の `fo:page-number`・ブロックの要素は読まずに報告する
- 索引 (§6.10・§7.24): `index-key` (と `index-class`) の付いた要素と、`fo:index-range-begin`〜`fo:index-range-end` の範囲を、キーの付いた所 (`LDocument.indexEntries`) として控え、`fo:index-page-citation-list` を、引くキー (`fo:index-key-reference` の `ref-index-key`)・番号の文字の書式・前後の文字 (`fo:index-page-number-prefix`・`-suffix`)・区切り (`fo:index-page-citation-list-separator`・`-range-separator`) を持つ行内の節 (`LIndexPageCitationList`) にする。ページ番号の並びは、組版が、id のページの記録 (リンク先・しおり・`page-number-citation` と同じ仕組み) から、§6.10.6・§6.10.7 の手順 (`src/indexCitation.ts`) で作る
  - キーの付いた所: id を組版へ渡す要素 (block・inline・wrapper・basic-link・bidi-override・character・表・行・セル・リストの項目・block-container・inline-container・画像・page-sequence・flow)。id が無ければ `kumiori-index-N` を付ける。その要素の領域のあるページすべて (最初のページ〜最後のページ) を引く (§6.10.6)。行内の要素は、中身の終わりに幅の無い目印を置いて最後のページを引く。中身の無い `fo:wrapper` と `fo:index-range-begin` は領域を作らない目印で、ブロックの間 (行を作らない所) にあるときは、次に置かれる中身のページを引く (後ろに中身が無ければ前の中身のページ)。それ以外の要素 (leader・page-number-citation・footnote など) の `index-key` は、読まずに報告する (`index-key (fo:名前)`)
  - 並びの作り方: 1 つの `fo:index-key-reference` の中で同じページの項目を 1 つにし (範囲の項目を先に残す)、すべての項目をページの順に並べ、`merge-pages-across-index-key-references` が `merge` (初期値) なら同じページは文書の中で先の `fo:index-key-reference` のものだけを残す。`merge-sequential-page-numbers` が `merge` (初期値) なら、続いた 3 つ以上のページを範囲にする (`index-class` の違うページと、`merge-ranges-across-index-key-references="leave-separate"` のときの別の `fo:index-key-reference` のページは、同じ範囲にしない)。3 つの性質と `page-number-treatment` は継承される (祖先に書いた値も読む)
  - 文字にするとき: ページ番号は、引いたページを作った `fo:page-sequence` の `format` と `fo:folio-prefix`・`fo:folio-suffix` (§6.6.10)。書式は引いた `fo:index-key-reference` のもの。前後の文字は番号と同じ行に置く。範囲の区切りの既定は U+2013、並びの区切りの既定は「, 」(カンマは前の番号と同じ行に置く)。`page-number-treatment="link"` は、引いた所の id (その所がそのページに無いとき = 範囲の途中のページ・ページをまたぐ所の続きのページは、ページそのものを指すリンク先 `kumiori-index-page-N`。N は文書の先頭からの通し番号) への文書内リンク
  - 収束: ページ番号の参照と同じ再組版に乗せる (最初の 1 回と、再組版 4 回まで)。1 回目は、組んでいる途中のページから並びを作る (索引が本文の後ろにあれば 1 回で決まる)。組み終えたページで作り直した並びが、組んだときの並びと同じなら終わり。索引の無い page-sequence は再組版しない。決まらなければ、上限で止めて「索引のページ番号の並びが収束しませんでした」と警告する
  - エラーの回復: 存在しないキーの `fo:index-key-reference` は無視して警告 (§6.10.6)。組になる `fo:index-range-end` の無い範囲は文書の終わりまで (§6.10.4)、組になる `fo:index-range-begin` の無い `fo:index-range-end` は無視 (§6.10.5。どちらも読み込みの注意に出す)。`id` か `index-key` の無い `fo:index-range-begin`、`ref-index-key` の無い `fo:index-key-reference` は、読まずに報告する
  - アンテナハウスの索引の拡張 (`axf:suppress-duplicate-page-number`・`axf:index-page-citation-range-f-suffix`・`axf:index-page-citation-range-ff-suffix`) は読まない
- `font-variant="small-caps"` (§7.9.8): 文字の並びを small caps の印の付いた行内のボックスにする (`LInline.smallCaps`。フォントに smcp があればその字形、無ければ 0.7 倍の大文字)。`word-spacing` (§7.17.8): 長さ (`<space>` は `.optimum`) を `wordSpacing` にして、語の間の空白に足す。仕様モードでは、`.minimum`・`.maximum` を、両端揃えで組む行で語間を縮める・広げる限り (`wordSpaceShrinkLimit` = `.optimum − .minimum`、`wordSpaceStretchLimit` = `.maximum − .optimum`) にする。書かなければ縮めず (`normal`・長さは `.minimum = .optimum`)、広げる限りは無い
- `glyph-orientation-vertical` (§7.29.3): `auto` は `textOrientation` の `mixed`、`0deg` は `upright`、`90deg` は `sideways` (角度は 90 度の倍数の近い方に丸める。単位は `deg`・`grad`・`rad`)。180・270 度と、`glyph-orientation-horizontal` (§7.29.2) は、下の「`glyph-orientation-horizontal`」の項
- `relative-position="relative"` (§7.13.5・§5.5.5。一括指定 `position="relative"` も): `fo:block` を、`left`・`top` (無ければ `right`・`bottom` の逆) だけずらす (`LBlock.relativeOffset`)。ほかの要素と縦書きは、下の「`relative-position`」の項
- `visibility` (§7.30.17): `hidden`・`collapse` は、文字の色を `transparent` にして運び、背景・影を外し、罫線を `transparent` にする (場所は残す。継承され、`visible` で戻る)。表の行・行グループ・列の `collapse` は、下の「表の行・行グループ・列の `visibility="collapse"`」の項
- `z-index` (§7.30.18・§5.4.5): 絶対配置の `fo:block-container` で、親の値に足した値が負なら本文の背面 (`layer: 'behind'`)。relative の要素の負の値は報告する。重なりの順と、コンテナーの中の負の値は、下の「`z-index` (§7.30.18)」の項
- ページマスターの em は fo:root から受け継いだ font-size が基準。ページ番号の書式は XSLT 1.0 §7.7.1 どおり (最初のトークンだけを使い、知らないトークンは 1)
- `line-stacking-strategy="font-height"` (行送りはいつも line-height。§4.5)
- leader の初期値: `rule-thickness` 1pt、`leader-length` 0pt / 12pt / 100%。`leader-pattern-width` は文字の幅より狭くしない (§7.22)。rule の線は中心を基線に置き、太さを上下に等しく付ける (§7.22.6)
- `white-space-treatment="preserve"`・`ignore-if-after-linefeed` の行末の空白は消さない (§7.16.8)
- ページ番号の桁区切り (§7.26.2 `grouping-separator`・§7.26.3 `grouping-size`。XSLT 1.0 §7.7.1): `fo:page-sequence` に両方を書くと、10 進の書式の番号 (`fo:page-number`・ページ番号の参照・索引のページ番号) を、後ろから `grouping-size` 桁ごとに `grouping-separator` (1 字) で区切る。片方だけなら無視。1 字でない区切り・正の整数でない桁数は報告する。`letter-value` (§7.26.4) は値だけを確認する (対応している書式トークンに、2 通りに読めるものが無い)
- `last-line-end-indent` (§7.16.3。継承される): 行内の並びの最後の行 (ブロックの最後の行と、子のブロックの前で終わる行) の終わりの端をずらす (`lastLineEndIndent`)。残りの中身が、ずらした幅の 1 行に入ればその行が最後の行。ふだんの幅には入るが、ずらした幅 (狭い) に入らないときは、ずらした幅で折り返して残りを最後の行に送る。`text-align-last` の揃え・リーダーの伸びは、ずらした端まで。強制改行で終わる行には当てない。目次の行 (`text-align-last="justify"` + `end-indent` + 負の `last-line-end-indent`) で、ページ番号だけを端に出せる
- `leader-alignment` (§7.22.1。継承される): `reference-area`・`page` のとき、点・中身の繰り返しの周期の始まりを、参照領域 (本文の領域・段・表のセル) の内容の始めの端・ページの始めの端からの `leader-pattern-width` ごとの格子に合わせる (`LLeader.alignment`。ページに置いた後で並べ直す)。`none` (初期値) は、いままでどおり行の始めからの格子。右から左の行は読まずに報告する。回した `fo:block-container` の中・`fo:static-content` の中では `none` と同じ。`fo:block-container` は参照領域に数えない (外の参照領域が基準)
- `fo:initial-property-set` (§6.6.4): `fo:block` の最初の行内の並び (最初の `fo:marker` の後ろから、最初のブロックの子の前まで) を、最初の行にだけ書式を当てる inline (`LInline.firstLine`。CSS の `::first-line` と同じ受け皿) で包む。当てるのは、フォントの性質・`color`・`letter-spacing`・`word-spacing`・`text-decoration`・`background-color`。em の長さの基準はブロックの文字の大きさ。`text-transform`・`font-variant` (読み込みのときに文字を置き換えるので、行ごとには当てられない)、`line-height` (行内の要素の line-height を行の高さに数える受け皿が無い)、罫線・`padding`・`relative-position`・`text-shadow`・`score-spaces` は読まずに報告する。並びの途中に `fo:float`・絶対配置のボックスがあるとき、`fo:block` の子でないときも、読まずに報告する
- 変更バー (`fo:change-bar-begin`・`fo:change-bar-end`。§6.13.2・§6.13.3・§6.4.5): 読み込みの最初に文書の順にたどって範囲を決め (同じ `change-bar-class` の、入れ子の深さの合うものが組。終わりの無い始まりは文書の終わりまで、始まりの無い終わりは無視して報告)、範囲の中の要素と文字に、効いている線の並びを付ける (`changeBars`。組版は、その文字を含む行の横に引く。axf の改訂バーと同じ受け皿 `RevisionBar` に `changeBar: true`)。線の値は始まりの要素でのもの (`change-bar-color`・`-offset`・`-placement`・`-style`・`-width`。§7.30.2〜§7.30.6。どれも継承される)。`change-bar-offset` は段の端からバーの中心まで。`change-bar-placement` の `inside`・`outside` は、奇数ページの綴じる側を始めの端、偶数ページを終わりの端とする (§6.4.5 の注)。`alternate` は 2 段のとき 1 段めの始めと 2 段めの終わり、ほかは `outside`。縦書きの `left`・`right` は `start`・`end` として扱い報告する。`fo:static-content`・脚注の本体・前方の float・`fo:marker` の中には付けない。行を持たない領域には引かない。`z-index` は読まない (報告)
- `fo:retrieve-table-marker` (§6.13.7): 表の header・footer のセルの中のものを、その表の断片 (ページ・段ごとの表のボックス) の中のマーカーの中身に置き換える。マーカーは、本体のセルの子・セルの中のブロックの子・`fo:table-body` の子 (本体の領域に付く)。`retrieve-position-within-table` (§7.25.6) の 4 つの値と `retrieve-boundary-within-table` (§7.25.2) の `table`・`table-fragment`・`page` (同じページの前の段の断片まで)。is-first・is-last は、ページをまたいで分かれた行・本体の、最初・最後の断片で付く。header・footer は断片ごとに組む: 行の塊を 1 つ置くたびに、その塊までを入れたときの header と footer の高さで入るかを確認し、入れば header をその中身に差し替える (高さが変われば、置いた行をずらす)。断片に入る行は前から順に決まるので、再組版はしない。`fo:table` の子として書く形 (中身が `fo:table-header`・`fo:table-footer` になる書き方)、header・footer の外に置いたものは、読まずに報告する。入れ子の表の header の中のものは、入れ子の表のマーカーを取り出す。ページの `fo:retrieve-marker` は、`fo:table-body` の子のマーカーを取り出さない

- `fo:scaling-value-citation` (§6.6.15): `ref-id` の `fo:external-graphic` に当てた倍率 (`scale-option` の幅か高さ。§7.30.14) に `intrinsic-scale-value` (§7.30.9) を掛け、整数のパーセントにして、`format`・`grouping-separator`・`grouping-size` の書式で出す (ページ番号の参照と同じく、収束するまで再組版する。引く画像が無ければ `?` にして警告)。`allowed-width-scale`・`allowed-height-scale` (§7.15.1・§7.15.2): 枠に合わせる画像 (`content-width`・`content-height` の `scale-to-fit` など) の倍率を、並びの中の、枠に収まる最大の値にする (§7.15.5。`any` は、ほかの値で収まらないときだけ。縦横の比を保つときは、両方の並びで使える値)
- `fo:color-profile` (§6.4.4) と `rgb-icc()` (§5.10.2): 宣言したプロファイルの名前の `rgb-icc(r, g, b, 名前, 成分…)` は、PDF では、そのプロファイル (`src`。入力のファイルと一緒に渡したもの) の ICCBased の色空間で成分を書き、`rendering-intent` (§7.18.3) を `ri` で書く。プロファイルが見つからないか読めない・成分の数がプロファイルの色空間と合わないときと、画面・SVG・PNG・PDF/X・PDF/A の出力では、始めの 3 つの sRGB の色で描画する
- `border-collapse="collapse-with-precedence"` と `border-before-precedence`・`border-after-precedence`・`border-start-precedence`・`border-end-precedence` (§7.28.1・§7.28.2・§7.28.4・§7.28.6・§6.7.10): 罫線を重ねる表で、線分ごとに優先順位 (`force` か整数。初期値は表 6・セル 5・列 4・行 3・本体 2・ヘッダー 1・フッター 0) のいちばん高い罫線を選ぶ。同じ順位なら collapse の規則で選ぶ。罫線の無い要素は数えない
- `intrusion-displace` (§7.19.3。継承される): `none` は回り込みの横でも行をずらさない。`line` (と `auto`) は行の端を回り込みに重ならないだけずらす (参照領域の `fo:block-container`・`fo:table-cell`・`fo:table-caption` の `auto` は `block` と同じ。参照領域でない `fo:table` の `auto` は `line` なので、表のボックスは回り込みを避けない)。`indent` は、さらに、値を書いたブロックの中の行どうしの端の違い (入れ子のブロックの字下げ) を保つ。`block` は、ブロックの始めに重なる回り込みに重ならないだけ、ブロックの端をずらす (ブロックのすべての行がその幅になる)
- `media-usage` (§7.27.11) の `bounded-in-one-dimension` と、`page-height`・`page-width` の `indefinite` (§7.27.13・§7.27.15): page-sequence ごとに 1 ページを作り、行を積む向きの大きさ (横書きは高さ、縦書きは幅) を中身で決める。組版の前に、仮の大きなページでその page-sequence だけを組んで測る (脚注は中身の後ろに詰めた大きさで数える)。`media-usage` が `auto` のときは、最初のページマスターの一方が `indefinite` なら、この組み方にする。行の向きの大きさを中身で決めるものと `unbounded` は、報告して `paginate` で組む
- `page-citation-strategy` (§7.30.10): `fo:page-number-citation-last` が数えるページ。`all` (初期値) は、要素が生んだ白ページ (要素と最後の子孫の `break-after`、次の兄弟の `break-before` の偶奇合わせ) と、外に置く領域 (脚注の続き・次のページへ送った float) のページも数える。`non-blank` は白ページを数えない。`normal` は普通の領域のページだけ
- `fo:character` の `suppress-at-line-break` (§7.17.3。`suppress` は行の始め・終わりで捨て、`retain` は空白でも捨てない) と `treat-as-word-space` (§7.17.7。`true` は `word-spacing` を足し、`false` は足さない)
- `glyph-orientation-horizontal` (§7.29.2): 角度を 0・90・180・270 度に丸め、字ごとに時計回りに回す (90・270 度の字の送りは 1 em)。`glyph-orientation-vertical` (§7.29.3) の 180deg・270deg は、立てた字・倒した字をさらに 180 度回す
- `clip` (§7.21.1): `overflow` が `visible` でないボックスを `rect(上, 右, 下, 左)` で切り抜く。4 つの値はボックスのそれぞれの辺から測る (CSS2 §11.1.2 の定義)
- `letter-spacing.minimum` (§7.17.2): 両端揃えの行で、字間を `.optimum − .minimum` まで詰める
- `font` の略記のシステムのフォントの語 (`caption`・`icon`・`menu`・`message-box`・`small-caption`・`status-bar`。CSS2 §15.2.5): `sans-serif` の `medium` (`small-caption` は `smaller`)
- `hyphenation-keep` (§7.16.1) の `column`・`page`: 段・ページを分ける直前の行がハイフネーションした行なら、その行を次の段・ページへ送る (行は分け直さない)
- `fo:multi-switch`・`fo:multi-case`・`fo:multi-toggle`・`fo:multi-properties`・`fo:multi-property-set` (§6.9): 印刷のページでの見え方 (最初に見える `fo:multi-case`、`fo:basic-link` の中の `active-state="link"`) で組む。`fo:title` (§6.4.21) は組まず、報告もしない
- `relative-position` (§7.13.5): `fo:block` のほかの要素 (行内の要素・`fo:block-container`・表など) と縦書きのブロックも動かす。行内の要素は、行を組んだ後で字・ボックス・枠を動かす
- `z-index` (§7.30.18): 絶対配置のボックスを、値の小さいものから描画する。コンテナーの中の負の値のボックスは、コンテナーの中身の背面
- 表の行・行グループ・列の `visibility="collapse"` (§7.30.17・CSS2 §17.5.5): 行・列を場所ごと取り除く
- `clear` (§7.19.1) の `inside`・`outside` (ページの偶奇で綴じ側・小口側を読み替える) と、`fo:float`・`fo:block-container`・`fo:table-and-caption` の `clear`
- block 方向の上限 (横書きの `max-height`、縦書きの `max-width`、`block-progression-dimension.maximum`) と縦書きの `min-width`: 中身が多くてもボックスは上限で止まる。枠を書かず上限だけを書いた画像は、`scale-to-fit` で上限に収まるまで縮める
- `scaling-method` (§7.15.13): `integer-pixels` は補間しない描画、`resample-any-method` は補間する描画。`background-attachment` (§7.8.2) は値だけを確認する (印刷のページは動かない)
- 画像・`fo:inline-container` の `alignment-baseline`・`alignment-adjust`、縦書きの行の基線の揃え、フォントの BASE の表 (OpenType) の基線の位置、`dominant-baseline="use-script"`
- `alignment-baseline`・`alignment-adjust`・`dominant-baseline` (§7.14.1・§7.14.2・§7.14.5): 横書きの行の中の `fo:inline` などで、そろえる点 (`alignment-adjust` の基線の名前か長さ。長さ・パーセント (`line-height` に対する値) の正の値はボックスを上げる) を、親の基線の表の `alignment-baseline` の基線にそろえる。`dominant-baseline` の基線の名前と `reset-size` は、その要素の字の大きさで基線の表を決め直す (決め直さない auto の要素は、親の表 (字の大きさも) を受け継ぐので、`alignment-baseline` だけでは動かない)。基線の位置は CSS Inline 3 の付録 A.2 のとおり、フォントの上下の高さから決める。画像 (`fo:external-graphic`・`fo:instream-foreign-object`) には基線の表が無いので (§7.14.1)、画像のボックスから基線の表を作る: `alignment-adjust` の `before-edge`・`text-before-edge`・`hanging` はボックスの上端、`central`・`middle`・`mathematical` は上下の中ほど、ほかの名前と `auto` は下端をそろえる点にし、パーセント値は画像の高さに対する比にする (どのモードでも)

### まだ仕様どおりでないもの

- `intrusion-displace` の `block` は、ブロックの始めに置いてある回り込みだけを見る (ブロックの中で後から置いた回り込みには、ブロックの端をずらさない)。表のセルは、行を置く位置の回り込みを見る (行が次のページへ送られたときは、置く位置で再組版する。ページをまたいで分けた行は、最初の断片だけが回り込みを避ける)
- `fo:inline-container` の `alignment-adjust` の基線の名前は、包む行内の要素のフォントの基線の表の位置をそろえる点にする (`fo:inline-container` そのものの基線の表は作らない)
- `fo:flow-map` でつないだ領域の脚注は、参照を置いた領域の下に置く (領域に段組があれば段の下)。region-body でない領域 (region-before など) には脚注の領域が無く、仕様に定めが無いので、その領域の下に置いて警告に出す。向きの違う領域をつないだときは、最初の領域の向きで組んで警告に出す。`reference-orientation` が 0 でない region-body でない領域をつないだときは、回さずに組んで警告に出す (1 つの領域へ流すときは回す)。本文の流れのつなぎ (region-body を含むもの) は 1 つだけ読む
- 回転・縦書きのブロックコンテナーの中の絶対配置の基準 (コンテナーに切り替えない)
- `simple-page-master` の `reference-orientation`

## その他の仕様対応

- ページ番号の書式 `format` (§7.26.1): `1` `01` `i` `I` `a` `A` `１` `一` と前後の文字 (XSLT 1.0 §7.7.1 どおり、最初のトークンだけを使う)。page-number・page-number-citation とも、参照先のページの書式で出す。
- `page-number-citation-last`: 参照先が置かれた最後のページ。
- `page-sequence-master` (§6.4.8-11): single・repeatable (maximum-repeats)・alternatives を順に使う。`blank-or-not-blank` は、偶奇合わせ・force-page-count で追加した白ページを blank として扱う (段組のページも同じ)。
- `overflow` (§7.21.2): `hidden`・`scroll`・`error-if-overflow` はクリッピング (block-container・リージョン)。アンテナハウスの拡張の値 `condense` は、互換モードのときだけ、`fo:block-container` の詰め込みとして読む (上の表。縦書き・`fo:inline-container` の詰め込みは未対応として報告)。仕様モードの `condense` と、ほかの知らない値は、未対応として報告。
- リスト: ラベルに `end-indent="label-end()"` があるときは、`provisional-label-separation` (既定 6pt) をラベルの後ろに空ける。
- 余白の優先度 (§4.3.1): `space-before/after.precedence` の force (合計) と整数 (高い方だけ残す)。
- 脚注の参照記号は、FO の参照側 inline の文字の大きさ・baseline-shift で組む。

## 文字の装飾・表のフッター・行の分割

- `text-decoration`: underline・overline・line-through と、打ち消しの `no-underline` など (`none` はすべて打ち消す)。子の inline に引き継がれ、inline の範囲いっぱいに線を引く。
- `font-stretch`: キーワード・パーセント値・wider / narrower (1 段ずつ)。文字を横方向に伸縮する。`--font` / `fonts` で追加したフォントに、同じファミリーの幅の違うフォント (OS/2 の usWidthClass。Arial Narrow など) があれば、伸縮せずに、求める幅に最も近いフォントを選ぶ (CSS Fonts 4 §5.2)。キーワードの比率は、仕様モードでは CSS の値 (ultra-condensed 50% 〜 ultra-expanded 200%)、互換モードでは normal から 1 段ごとに 1.2 倍 (expanded が 1.44 倍、ultra-expanded が約 2.07 倍)。幅の軸 (wdth) を持つ可変フォントでは、文字を伸縮せずに、軸の値 (比率 × 100) にする。
- 可変フォント (OpenType Font Variations。TrueType のアウトラインと、CFF2 のアウトライン): `font-weight` を太さの軸 (wght)、`font-stretch` を幅の軸 (wdth)、`font-style` の italic・oblique を ital・slnt の軸 (あれば)、文字の大きさ (pt) を光学サイズの軸 (opsz) の値にして、その形の静的なフォント (インスタンス) を作って組む (`src/fontInstancer.ts`。PDF にはインスタンスごとに埋め込む)。フォントの範囲の外の値は近い端。ファミリー名は name 表の nameID 16。CFF2 の可変フォントは、既定の形も含めて、静的な CFF のフォントに作り直す (`src/cff2Instancer.ts`。ヒントは引き継がない)。アウトラインの差分を持たない可変フォントと、字形を読めない CFF2 の可変フォントは、警告を出して既定の形。
- `text-transform`: uppercase・lowercase・capitalize (継承される。`none` で止める)。capitalize は語の最初の文字を大文字にする (「Oliver's」のアポストロフィの後ろは語の続き)。互換モード (`--compat antenna`) では語の残りの文字を小文字にし、仕様モードでは残りの文字を変えない (XSL 1.1 §7.17.6)。オランダ語の「ij」を 1 文字として大文字にする処理は未対応
- `table-footer` は、改ページのたびに各ページの末尾で繰り返す (その高さを空けて本体の行を置く)。`table-omit-footer-at-break="true"` なら表の末尾だけ。`table-omit-header-at-break` も対応。
- ページに入らない表の行は、セルの中身を行単位で次のページへ分ける (keep-together の既定 auto)。`keep-together` を指定した行は分けずに次ページへ送る。rowSpan を含む行の塊は、1 ページに入れば分けずに送り、入らなければ、またぐセルを行ごとに分けて行の境界でページをまたぐ。
- inline の `border` / `padding` (文字を囲む枠)。行をまたぐときは、切れ目の側の罫線・余白を描画しない。
- 和文の字間: 約物の連続 (」「 は間を二分、。」 はベタ、（「 は後ろの括弧の前を詰める) と、和文と欧文・数字の間の四分アキ (全角の空白 U+3000 も和字として扱う)。互換モードでオン、仕様モード (既定) ではオフ。`axf:punctuation-trim="none"` / `axf:text-autospace="none"` で止める。
  行頭の全角の始め括弧類 (（「『【 など) の前の二分アキも詰める (互換モードの既定。`axf:punctuation-trim` に start か start-except-first を含む指定で詰め、none と、end だけの指定では詰めない。値は空白で区切って組み合わせる (`start end` など。both という語は無い))。
  行末の全角の終わり括弧類・句読点 (」。、 など) の後ろの二分アキは捨てる (互換モードの既定。右寄せ・中央揃えの行では、行末の 。 の字面が行の端に来る。`axf:punctuation-trim` に end か end-except-fullstop を含む指定で捨て、none と、start だけの指定では捨てない。仕様モードでは捨てない)。
- 約物の詰めの間隔: `axf:punctuation-spacing` (初期値 0.5em)。終わり括弧類 (句読点を含む) の後ろ・始め括弧類の前のアキをこの値にする。終わり括弧類が続くとき (）、 など) は、そのアキからさらに二分詰める (0.5em ならベタ、0.25em なら 0.25em 重なる)。行に収めるときは、残っているアキを、字面の外のアキが無くなるまで (二分まで) 詰める。
- 追込みで詰めてよいアキ: `axf:text-justify-trim` (アンテナハウスの拡張。どのモードでも読む。継承する)。`punctuation` は行中の句点類の後ろも詰め (既定 `auto` は JLREQ §3.8.3 のとおり詰めない)、`punctuation-except-fullstop`・`punctuation-except-middledot` は句点類・中点類を除き、`none` は約物のアキを詰めない。`inter-word` は互換モードでも欧文の語間を詰める (詰める量は語間の 1/3 まで)。`kana`・`ideograph` (仮名・漢字の字間を詰める) は未対応 (警告を出す)。
- 双方向のテキスト: 横書きの段落の文字の並べ方は、UAX #9 (Unicode Bidirectional Algorithm、Unicode 18.0.0) の規則 (P2〜P3・X1〜X10・W1〜W7・N0〜N2・I1〜I2・L1・L2・L4) で決める (`src/bidi.ts`。Unicode の適合試験 BidiTest.txt・BidiCharacterTest.txt のすべての件と一致)。段落の向きは `direction` (rtl・ltr)。
  左から右の段落の中のヘブライ語・アラビア語の語も右から左に並べ、右から左の深さの括弧などは鏡像の文字にする (L4)。文字の中の制御文字 (U+202A〜U+202E・U+2066〜U+2069) も効く。`fo:inline`・`fo:bidi-override` などの `unicode-bidi` (embed・bidi-override) と `direction` は、中身の前後に制御文字を入れたものとして並べる (§5.8)。HTML の `unicode-bidi` (embed・isolate・bidi-override・isolate-override・plaintext) も同じ (Writing Modes 3 §2.4.2。block の bidi-override は中身の全体を上書きし、plaintext は段落の向きを最初の強い文字で決める)。縦書きの行でも、行の中の右から左の文字の並びを並べ替える (段落の向きは上から下として扱い、`direction` の rtl の縦書きの配置は扱わない)。
- 文字の単位は、UAX #29 (Unicode Text Segmentation、Unicode 18.0.0) の拡張書記素クラスタ (規則 GB1〜GB13) で決める (`src/grapheme.ts`。Unicode の適合試験 GraphemeBreakTest.txt と一致)。基底の文字 + 結合文字 (e + U+0301、か + U+3099)・異体字セレクター、絵文字の並び (肌の色・ZWJ・国旗・キーキャップ・タグ) は 1 つの文字で、途中に改行 (`word-break: break-all`・`overflow-wrap: anywhere` を含む)・字間・両端揃えの空きは入らない (CSS Text 3 §1.3)。
  クラスタは 1 つのフォントでまとめて組み (CSS Fonts 4 §5.3)、フォントの字形の置き換え (GSUB) と位置合わせ (GPOS) で、結合文字を基底の文字に載せる。禁則・約物の詰め・和欧間のアキ・縦書きの向きなど、文字の種類で決まる処理は基底の文字で決める。
  どのフォントも並び全体を持たないときは、合成済みの 1 字 (é など) を持つフォントがあればその文字で、無ければ文字ごとのフォントで組む (その並びの途中でも、改行・字間・両端揃えの空きは入らない)。空白の後ろの結合文字は、空白にまとめない (UAX #14 LB10)。別の inline にまたがる並び (`e<span>&#x301;</span>`) は、まとめて組まない (UAX #14 LB9 により、その間に改行の機会は無い)。
- 改行の機会は、UAX #14 (Unicode Line Breaking Algorithm、Unicode 18.0.0) の規則 LB1〜LB31 で、段落の文字の並び全体から決める (`src/lineBreak.ts`。文字のプロパティの表は `src/unicodeData.ts`。Unicode の適合試験 LineBreakTest.txt の 19,346 件と一致)。
  例: 斜線 (/) の後ろは欧文字の前なら改行してよい。コロン (:) の後ろは欧文字・斜線の前では改行しない (URL を「http:」と「//」の間で切らない)。数と後置記号 (14％) の間、結合文字の前では改行しない。
  向きの決まらない引用符 (ASCII の `"`) の前後は、和文の文字との間でも改行しない (LB19)。
  CSS の `line-break` (strict・normal・loose・anywhere) は CSS Text 3 §5.2 のとおり調整する (normal・loose の、日本語・中国語だけの規則は、言語が ja・zh のとき)。
  語の間に空白を書かない用字 (UAX #14 の SA。タイ語など) の文字の並びは、UAX #14 の既定 (LB1) では AL として扱い、並びの中に改行の機会が無い。タイ・ラオ・クメール・ミャンマーの文字の並びには、実行環境の `Intl.Segmenter` の辞書で求めた語の境界を、改行の機会として追加する (UAX #14 §5.1 SA。`complexContextBreaks`)。語の境界は ICU のバージョンで変わりうる。`Intl.Segmenter` の無い環境では、文字の単位 (書記素クラスタ) の間を改行の機会として追加する。確認してあるのはタイ語だけ。
- 行頭禁則: `axf:line-break` の normal (互換モードの既定) では、小書き仮名・長音記号 (ー) を行頭に置いてよい (JLREQ §3.1.7 の注にある緩め方のうち、小書きの仮名・長音記号だけ。繰返し記号の「々」は緩めない)。繰返し記号 (ゝゞヽヾ々) は行頭禁則のまま (UAX #14 の NS の文字)。strict (仕様モードの既定) では小書き仮名・長音記号も行頭禁則にする。数と全角の単位記号 (㎏ など) の間では改行しない (JLREQ §3.1.10)。閉じ括弧・句読点・中点などは、どちらでも行頭に置かない。
- 縦書きの文字の向きは、UAX #50 の Vertical_Orientation で決める (U・Tu は正立、R は横倒し、Tr は縦書き用の字形があれば正立、無ければ横倒し)。CSS の `text-orientation` (upright・sideways) も使う。
  縦書き用の字形は、フォントの OpenType の vert (縦書きで既定で使う機能) を先に使い、無ければ Unicode の縦書き用字形 (U+FE10〜FE48) か位置の補正で代える。
- ルビのはみ出し: 親文字より長いルビは、前後の仮名・約物にルビ文字 1 字分まで掛ける (漢字・欧文・行頭・行末には掛けない)。互換モードでオン、仕様モードではオフ。`axf:ruby-overhang="none"` で止める。
- ペアカーニング: `axf:kerning-mode` (または `font-kerning`) が none 以外なら、横書きの欧文にフォントのカーニングを掛ける。既定はオフ。
- 傍注 (marginal-notes のサンプルの書き方): float の中身が負の `start-indent` / `end-indent` で本文の外へはみ出すときは、本文の行幅を変えずに余白へ置く。`float="inside" / "outside"` は組むページの偶奇で start / end を決める。
- `simple-page-master` と `region-body` の `margin` の略記 (2〜4 値) を、上・右・下・左に展開する (これまでは 1 値しか読めなかった)。
- `axf:document-info` (document-title・author・subject・keywords) を PDF の文書情報に入れる。name の値は、アンテナハウスの説明の一覧による (タイトルは document-title)。説明に無い title もタイトルとして読むが、document-title に書き換えるよう通知する (両方あれば document-title)。PDF の開き方の名前 (pagelayout・pagemode・hidetoolbar・hidemenubar・hidewindowui・fitwindow・centerwindow・displaydoctitle・openaction) は、文書の `info.viewer` に読み、PDF の Catalog と ViewerPreferences に書く (`PdfOptions.viewer` がフィールドごとに優先)。openaction は `#Named=` の FirstPage・LastPage・NextPage・PrevPage とページの番号だけで、JavaScript などは報告する。ほかの名前も報告する。`fo:page-sequence` の `axf:printer-duplex` (1・2・3) は、印刷の両面の既定 (ViewerPreferences の Duplex) にする。
- トンボ: `axf:printer-marks` の値は `crop` (仕上がりと塗り足しの位置の角のトンボ)・`crop-trim` (仕上がりの位置だけの角のトンボ)・`cross` (センタートンボ)・`cross-circle`・`cross-registration` (センタートンボの十字に円を重ねる) を読む。`fo:simple-page-master` の辺ごとの塗り足し (`axf:bleed-top`・`-right`・`-bottom`・`-left`) と、辺ごとの紙の端から仕上がりまで (`axf:crop-offset-top` など。まとめた名前より優先)、トンボの線の色・長さ・塗り足しの無い辺のマージン (`axf:printer-marks-line-color`・`-line-length`・`-zero-margin`)、仕上がりの外の表示 (`axf:crop-area-visibility="visible"`) を読む。`-line-length` の 2 つ目の値で、仕上がりの線のトンボ (角とセンタートンボ) を塗り足しの中へその長さだけ伸ばす (その辺の塗り足しの幅まで)。`axf:printer-marks-spine-width` が 0 より大きければ、ページを見開きと見て、上下のセンタートンボを背幅トンボ (中央 ± 幅の半分の 2 本) にする。
- 見開きのページマスター: `axf:spread-page-master` (`axf:left-page-master-reference`・`axf:right-page-master-reference` で左右のページの `fo:simple-page-master` を引く) と、左右のページにまたがる領域 `axf:spread-region` (`region-name`・`margin`・`width`・`height`・罫線・`padding`・背景・`reference-orientation`・`writing-mode`) を組む。見開きは、いつも左右の 2 ページになり、ページ番号・`fo:page-sequence-master` の並びの位置・`force-page-count` と `odd-or-even` の数え方では 2 ページと数える (右のページの柱は、次のページ番号で組む)。左右の `region-body` は左から順につないで流し、またがる領域に重なる `region-body` は、重ならない所のいちばん広い矩形に縮める (覆われれば外す)。またがる領域の中身と、`axf:spread-page-master` の背景 (見開きの全体に 1 つ) は、左右のページに分けて置く (左右をまたぐ物は、両方のページに置いて、用紙の塗り足しの端で切って描画する)。リンク・しおりのリンク先とページ番号の参照は、物の置かれたページ (またがる領域の中のものは左のページ)。またがる領域の名前の `fo:flow` は、`fo:flow-map` に書いていなくても、その領域へ流す。`fo:flow-map` でまたがる領域をつないだ流れ (ほかのまたがる領域や、左右のページの領域と) は、並びの順に埋める (またがる領域は見開きの 1 つの領域として、その前後に並べた左右のページの領域は、左・右のページの順)。収まらない中身は、見開きでないページには置かずに後ろの見開きへ続け、見開きがもう来なければ捨てて診断に出す (`layout/region-flow-overflow`。`fo:flow-map` で、またがる領域をほかの領域とつないだ流れも同じ)。左右をまたぐ物は、タグ付き PDF では左のページで中身にし、右のページのコピーは飾り (Artifact) にする (読む順に 1 度だけ出る。右のページのコピーのリンク・フォームフィールドは外す)。本文の領域が右のページだけにある見開きの物は、右のページ。`force-page-count` の白ページに見開きのマスターを選んだときも、左右の 2 ページを足す (数値の `force-page-count`)。見開きの白ページでページ数の偶奇を合わせられないとき (`even`・`odd`・`end-on-even`・`end-on-odd`・`auto`) は、白ページを足さずに警告に出す (`layout/force-page-count-unmet`)。
- しおり: `fo:bookmark-tree` (`internal-destination`・`starting-state`) と、拡張 (`axf:*`) の `axf:outline-level` / `axf:outline-title` / `axf:outline-group` から、PDF のアウトラインを作る (リンク先は、その id が最初に置かれたページ)。
- 背景画像: `background-image`・`background-repeat`・`background-position(-horizontal/-vertical)`、大きさは `axf:background-content-width/height` か `axf:background-size` (長さ・パーセント値・`auto`・`cover`・`contain`。最初のレイヤーだけ。無ければ画像本来の大きさ。画像本来の大きさは、`fo:external-graphic` と同じく、画像に書かれた解像度 (PNG の pHYs・JPEG の JFIF・BMP。無ければ 96dpi) で決める)。ブロック・セル・ブロックコンテナー・リージョン (`fo:region-body`・`fo:region-before` など。XSL 1.1 §6.4.14〜§6.4.18) に対応。PDF にも埋め込む (SVG はベクタのまま)。
- 背景を塗る範囲: 背景の色・画像は padding の矩形まで (XSL 1.1 §4.9.4: 背景は padding-rectangle に塗る。罫線の下には塗らない。`--compat` によらない)。破線・点線・二重線などの罫線のすき間や、透明の色の罫線の下には、背景が見えない。不透明の実線と立体の線種 (`groove`・`ridge`・`inset`・`outset`) の罫線は下の背景を隠して見た目が同じなので、塗り方は今までどおり (罫線のボックスまで)。行内のボックス (`fo:inline`) の背景の色と、collapse の表 (`border-collapse="collapse"`) の外枠の罫線に重なるセルの背景は、まだ罫線の下まで塗る。
- `background-image` のグラデーション (`linear-gradient()`・`radial-gradient()`・`repeating-` の付いたもの): XSL 1.1 §7.8.3 の値 (`<uri-specification> | none`) ではなく、アンテナハウスの追加した値なので、互換モード (`--compat antenna`) のときだけ読んで、HTML と同じグラデーションの背景として描画する。仕様モードでは描画せずに報告する (`background-image:linear-gradient()`)。
- `fo:simple-page-master` の `background-color`・`background-image`・`background-repeat`・`background-position(-horizontal/-vertical)`: 背景の性質は `fo:simple-page-master` に当たらない (§6.4.13) ので、互換モードのときだけ、ページの背景の色・画像として読む (`axf:background-color` はどのモードでも読む) (`fo:page-sequence` の `axf:background-image` より優先)。仕様モードでは読まずに報告する。
- 段罫: `region-body` の `axf:column-rule-width/style/color`。
- リンク: `fo:basic-link` の `external-destination` (URI) と `internal-destination` (その id が置かれたページ) を、PDF のリンク注釈にする。行をまたぐリンクは行ごとの範囲。外へのリンク先は、既定では、スキームが `http`・`https`・`mailto`・`tel` の URL と相対参照の PDF だけをリンクにする (`src/linkPolicy.ts`。ほかは文字だけを組み、警告に出す。`links` の設定で選べる)。
- 注釈: `axf:annotation-type` (Text・FreeText・Stamp。FileAttachment は `axf:annotation-file-attachment` のファイルを添付する。添付するのは、`files` に渡したファイル (コマンドでは入力のディレクトリの中のファイル。`.` で始まるファイル・ディレクトリと `node_modules` は除く) と `data:` の URI だけで、ファイルはパスの全体で探し (`./`・`//`・`sub/./` の書き方の揺れは整えて比べる)、名前だけで当てるのは、ディレクトリ無しの名前で渡したファイルだけ (文書の場所の外を指す参照 (`file:` などのスキームのある URL・`/` か `\` で始まるパス・`..` で上へ出るパス。上へ出てから入力のディレクトリの中へ戻る `../doc/note.txt` も) は、名前でも当てず、外を指すので添付しないと警告に出す)。`file:` の URL・ネットワークの URL のファイルは添付しない。ファイルが無ければテキスト注釈にする) と `axf:annotation-contents/title/color/text-color/font-size/icon-name/open/position-horizontal/position-vertical/width/height`。inline は最初の行、block は最初の断片の左上が基準。FreeText は埋め込み済みのフォントで表示 (appearance) を作る。画面には注釈の目印を描画する。
- 行番号: `axf:line-number` (show / hide / none) と `axf:line-number-format/initial/interval/start/reset/position/offset/font-family/font-size/font-weight/font-style/color`。page-sequence・flow・ブロックのどこに書いても子へ引き継ぐ。番号は段の端の外側に、行の基線をそろえて置く (縦書きは、本文の欧文と同じく時計回りに 90° 寝かせて、行の中央をそろえて段の上に)。段の端から番号までの間隔 (`offset`) の既定は 0。最初に出す番号 (`start`) の既定は数え始めの番号 (`initial`) で、`interval="2"` なら 1, 3, 5…と出す。番号の文字の大きさの既定は、互換モードでは 10pt (本文の大きさによらない)。
- 角丸と影: `axf:border-radius` (水平半径・垂直半径。四隅共通) と角ごとの `axf:border-top-left-radius` など、`axf:box-shadow` (横・縦のずれ・ぼかし・広がり・色・inset。カンマで並べた複数の影)。角丸の罫線は、4 辺が同じ太さ・線種・色のときだけ丸めて描画する。
- 斜めの罫線: `axf:diagonal-border-style/width/color` (対角罫。before-start の角から after-end の角へ) と `axf:reverse-diagonal-border-*` (逆対角罫。before-end の角から after-start の角へ)。一括指定 (`axf:diagonal-border="1pt solid black"`) も読む。表のセル・ブロック・ブロックコンテナーに引く。
- 表の行の `height` / `block-progression-dimension`: 互換モードは行の高さの最小値 (中身が多ければ広がる)。仕様モードは minimum = optimum = maximum (§7.15.3)。
- フォーム: `axf:form` (`external-destination`・`axf:field-submit-method`) の中の `axf:form-field` を、PDF の AcroForm のフィールドにする。`axf:field-type` は text (password・multiline・maxlen・required・`axf:field-text-align`・`axf:field-scroll`)・checkbox・radio (同じ名前が 1 組)・listbox・combobox (`axf:form-field-option`)・button (`axf:action-type` の submit / reset、`axf:field-button-face`、アイコンの `axf:field-button-icon` と並べ方の `axf:field-button-layout`。押した時・ロールオーバーの別のアイコンとキャプションは読まない)・signature (まだ署名していない署名フィールド)。`axf:field-name-suffix-page-number` (format と同じ書式) は、フィールドの名前の後ろに、置かれたページのページ番号をその書式で付ける (`fo:static-content` のフォームを、ページごとに別のフィールドにする。`axf:field-name` の無いフィールド・空の値では付けない)。フィールドの性質は、`axf:` の付いた名前 (`axf:field-type` など) でも、`axf:form`・`axf:form-field`・`axf:form-field-option` の上に接頭辞なしで書いた名前 (`field-type`・`field-name`・`action-type` など。アンテナハウスの説明の例とサンプルの書き方) でも読む (`--compat` によらない。両方あれば `axf:` の付いた方)。`axf:form-field-event` (スクリプト) と、ボタンの `action-type` の submit・reset 以外 (javascript・uri など) は読まずに報告する (PDF にスクリプトを書かない)。罫線・余白・大きさは FO の指定で Kumiori が描画し、フィールド自身は透明。画面にはフィールドの見た目を描画する。
- 改訂バー: `axf:revision-bar-style/color/width/offset/position` (start / end / both / alternate)。inline に付けたものはその文字を含む行、block に付けたものは中の行に、段の端の外側へ線を引く (続く行はつなげる)。段の端から線までの間隔 (`offset`) の既定は 0 (線が段の端に接する)。
- 自動脚注番号: 参照側の `axf:footnote-number` は脚注の自動連番、本体の `axf:footnote-number-citation` はその番号に置き換わる。page-sequence の `axf:footnote-number-format` (ページ番号と同じ書式。`Ⅰ`・`①`・`*1` なども)・`-initial`・`-reset="page"` (ページごとに振り直す)。
- 画像の枠: `external-graphic` / `instream-foreign-object` の `width` / `height` は画像を置く枠、`content-width` / `content-height` は画像の大きさ (既定 auto = 画像本来の大きさ。scale-to-fit などなら枠に合わせる)。枠の中は `text-align` / `display-align` で揃える (`text-align` は継承されるので、画像に無ければ親のブロックの値)。
- `fo:flow` に書いた継承されるプロパティ (font-size・font-family など) を取り込む。
- `fo:flow` の割り当て (XSL 1.1 §6.4.1.4・§6.4.22〜§6.4.27): `fo:page-sequence` の `flow-map-reference` が `fo:flow-map` を指せば、その `fo:flow-assignment` ごとに、`fo:flow-source-list` の流れを並びの順につないで 1 つの流れにし、`fo:flow-target-list` の領域へ流す。指さなければ、各 `fo:flow` を `flow-name` と同じ名前の領域へ流す。本文の領域 (`fo:region-body`。`region-name` があればその名前、無ければ `xsl-region-body`) へ割り当てた流れは本文に、本文でない領域 (`fo:region-before`・`fo:region-start` など) へ割り当てた流れは、その領域を本文のように使って本文と別にページを送って組み、同じ順のページの、その領域の位置に置く (本文より多くのページが要れば、本文の無いページを足す。使うページマスターのすべてに、大きさのある、その名前の領域があるときだけ。回した領域 (`reference-orientation`) は回して組む)。`fo:static-content` の並びの割り当ては、柱などを割り当てた領域に置く。領域の並びが 2 つ以上の割り当ては、領域をつないで流す (1 ページの中で並びの順に領域と、その段を埋め、埋まったら次のページの最初の領域へ進む。つなぐ領域を囲む矩形を本文にし、領域の矩形を段にする)。region-body を含む並びは本文の流れに (本文の流れのつなぎは 1 つだけ)、region-body でない領域だけの並びは、最初の領域の流れにして本文と別にページを送って組む。ほかの割り当てのつなぎと領域が重なる並びは、最初の使える領域へ流して、警告に出す。本文へ割り当てた流れが無いとき (どの領域とも名前の合わない `fo:flow`・`flow-name` の無い `fo:flow`) は、最初の `fo:flow` を本文に流して、警告に出す (仕様ではどの領域にも流れないが、文書を空にしない)。どの領域にも割り当てなかった `fo:flow` は、読まずに報告する。引かれない `fo:flow-map` は、報告しない
- `fo:block-container` の中の indent (§5.3.2): 仕様モードでは、中の要素がコンテナーの start-indent / end-indent の値を、コンテナーの内容端から受け継ぐ (内側へ下がる)。仕様モードでは、表のセルの中とリストのラベル・本体の中も、外の字下げを受け継ぎ、同じ参照領域の端から測る (§6.7.10・§6.8.4・§6.8.5・§7.30.4。サンプルは `samples/check/fo/indent-inheritance-1.fo`)。互換モード (`--compat antenna`) は、サンプルの PDF との比較が済むまで従来どおり (外の indent を中へ持ち込まない。indent の付いたブロックの中のコンテナーの組み方は、まだ確認できていない)。
