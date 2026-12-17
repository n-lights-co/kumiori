> English: [en/fonts.md](en/fonts.md)

# フォント

組版用のフォントは、このリポジトリにも npm のパッケージにも入っていません。実行時に、Google Fonts の配信元 (`fonts.gstatic.com`) から取得します。

## 既定のフォント

| フォント | 用途 | ライセンス |
| --- | --- | --- |
| Noto Serif JP・Noto Sans JP (それぞれ Regular と Bold) | 和文 (明朝・ゴシック) | SIL Open Font License 1.1 |
| Tinos・Arimo (それぞれ Regular と Bold) | 欧文 (セリフ・サンセリフ) | Apache License 2.0 |
| Cousine | 等幅の指定があるとき | Apache License 2.0 |
| Tinos・Arimo・Cousine の Italic と Bold Italic | 斜体の文字 (`font-style: italic`・`oblique`) があるとき (Cousine は等幅の指定もあるとき)。取得できなければ、立体を傾けて描画します | Apache License 2.0 |
| STIX Two Math | 数式 (MathML) があるとき。MathML を、このフォントの MATH 表の値で組む。また、Noto Sans Math にも無い記号・矢印 (⎋・⌃・⌄・⎘・⎙・⎆・⎇・⎈・⌁・⏍・⎌・⛭ など。その他の技術用の記号・その他の記号) が文書にあるときにも読み、その文字を組む (約 1.09MB) | SIL Open Font License 1.1 |
| Noto Sans Symbols 2 | 読み込んだどのフォントにも無い記号 (✈ など) が文書にあるとき | SIL Open Font License 1.1 |
| Noto Emoji | 記号のフォントにも無い絵文字 (😀・国旗など) が文書にあるとき。単色のアウトラインの絵文字 (色つきにするには、Noto Color Emoji などのフォントを `--font`・`@font-face` で渡します) | SIL Open Font License 1.1 |
| Noto Sans Math | 記号・絵文字のフォントにも無い数学の記号・矢印など (⋮ U+22EE・↵・⇥・⟳ など。数学の演算子・矢印・その他の技術用の記号の多く) が文書にあるとき (約 780KB)。サンセリフのデザインで、ゴシックの本文と合います。それにも無い文字は STIX Two Math で組みます | SIL Open Font License 1.1 |
| Noto Serif・Noto Sans の SC・TC・HK・KR (それぞれ Regular と Bold) | フォントを指定していない (総称だけを指定した) 文字のうち、言語 (`lang`・`xml:lang`) が中国語・韓国語の文字があるとき。和文のフォントの代わりに、その地域のフォントで組む (簡体字は SC、台湾などの繁体字は TC、香港・マカオの繁体字と広東語は HK、韓国語は KR)。使う太さと明朝・ゴシックの分だけを読む (1 つ 7〜20MB)。取得できなければ、通知を出して和文のフォントで組む | SIL Open Font License 1.1 |

- どの文書でも読むのは、上の 2 行の 8 つのファイル (和文 4 つ・欧文 4 つ) です。合わせて約 29MB で、うち Noto Serif JP が 8.0MB ずつ、Noto Sans JP が 5.7MB ずつです。ほかは、文書に必要なときだけ読みます。
- 太字の指定の文字は、同じフォントの Bold で組みます (明朝の文の太字は Noto Serif JP の Bold)。斜体の欧文は、同じフォントの Italic・Bold Italic で組みます (和文のフォントには斜体が無いので、和文の斜体は立体を傾けて描画します)。
- 既定で使うフォントは、ライブラリの `DEFAULT_FONTS` でも分かります。
- アラビア文字・タイ文字・デーヴァナーガリー・カラーの絵文字などのフォントは、既定のフォントには無いので、`--font` や `fonts` で渡します ([`docs/features.md`](features.md) の「多言語」)。

## 文書からフォントを指す

既定のフォントのほかに、文書の側からフォントを指せます。

| 書き方 | フォントの取得方法 |
| --- | --- |
| `@font-face { src: url(https://…/a.ttf) }` | ネットワークから取得する (`fetchStyles` が許しているとき。既定で許している) |
| `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+Thai">` | Google Fonts などの CSS を、拡張子が `.css` でなくても CSS として読み、中の `@font-face` のフォントを取得する |
| `@font-face { src: url(fonts/a.ttf) }` (相対の参照) | `files`・`resolveResource`・入力のディレクトリから読む (ネットワークには行かない) |
| `font-family: "Noto Sans Thai"` (名前だけ) | 取得しない。`files` や `--font`・`fonts` で渡したフォントの中から、名前で探す |

- `unicode-range` が文書の文字と重ならない `@font-face` のフォントは、取得しません (CSS Fonts 4 §4.5)。文字の範囲ごとに分けて配る CSS (Google Fonts など) からは、文書に要る分だけを取得します。
- ネットワークへ取得しに行くのは、`--no-fetch-styles`・`fetchStyles: false` で止められます。許す URL だけにすることもできます ([`docs/library.md`](library.md) の「ファイルと外部のリソース」)。
- `@font-face` の `src` のどのファイルも見つからないときは、警告に出します。
- XSL-FO には `@font-face` が無いので、フォントは `--font`・`fonts` で渡します。

## 取得したフォントの格納先とオフライン

| 使い方 | 格納先・オフラインでの使い方 |
| --- | --- |
| Node のコマンド | 取得したフォントを OS のキャッシュ (`~/.cache/kumiori/fonts` など。`--font-cache` で変えられる) に保存し、2 回目からはネットワークに行かない。オフラインで使うときは、一度オンラインで動かしてキャッシュに入れるか、`--font-dir` で読むディレクトリを指定する。キャッシュのファイルと取得したフォントは、既定のフォントの中身の SHA-256 と照合し、違えば使わない (キャッシュのファイルは捨てて取り直す。`--font-dir` のファイルは照合しない) |
| 画面 (ブラウザー) | 同じ名前の TTF を `public/fonts/` に置けば、フォールバックとして使われる (git 管理外) |
| ライブラリ (`typeset`) | 既定の取得は `https:` の URL しか試さないので、手元のフォントは `loadFont` で渡す。Node では `kumiori/node` の `createFontLoader()` が、コマンドと同じ読み方をする ([`docs/library.md`](library.md)) |

`public/fonts/` に置いたフォントは、Web アプリのビルドの出力 (`dist/fonts/`) にもコピーされます。配布物に含めない場合は、ビルドの前に取り除いてください。
npm で配る出力 (`dist-cli/`・`dist-lib/`・`dist-browser/`) には、`public/` の中身をコピーしません。Node のコマンドは、`--font-dir` で渡したディレクトリだけを見ます。

## PDF への埋め込みとライセンス

使ったフォントは、使った文字だけを取り出して PDF に埋め込みます。フォントのライセンスの条件は、各フォントの配布元で確認してください。
