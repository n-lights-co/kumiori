# PDF の書き出しを自前にする・流し書き、の設計の覚え書き

0.7.0 で、PDF の書き出しの層 (オブジェクトを番号の順に並べ、相互参照を書く所。いまは pdf-lib の `PDFDocument.save`) を自前の書き手にし (束 P1)、
その上に、PDF をページごとに書き出し先へ流す口 (束 P2) を作る設計です。あわせて、pdf-lib に頼っている所の全体を調べ、外す順を見積もります。
作る前に、取りまとめ役が見る。この覚え書きは、リリースする文書 (`docs/` など) ではありません。

前提にしたもの:

- 利用者の決め (2026-11-22): 0.7.0 では、書き出しの層だけを自前にし、その上に流し書きを作る。書体・画像の埋め込みと、PDF/X・PDF/A の検査で PDF を読む所は、
  0.7.0 では pdf-lib のまま (見積もりだけして、0.8.0 以降)。
- `design/partial-and-streaming.md` の 1.2・3〜6 節 (流し書きの調べ。0.6.0 では作らず、0.7.0 に送ったもの)。この覚え書きは、その 3.2 の案を見直して、
  P1 (書き手の置き換え) と P2 (流す口) に分けたもの。重なる所は、向こうの節を指す。
- 組版の側を、ページの境目で止めて続きから組める形にする作り替えは、束 T0 の担当が `design/resumable-flow.md` に書く。この覚え書きは、PDF の側の口だけを書く (3.5)。
- 調べた版: pdf-lib 1.17.1 (2021 年。これより新しい版は無い)・@pdf-lib/fontkit 1.1.1 (2022 年)・fontkit (上流の foliojs/fontkit) 2.0.4 と 3.0.0 (2026-11-11)。

## 0. 先に分かったこと (設計の形を決めるもの)

- **pdf-lib の保存は、写せるほど小さい。** `PDFDocument.save` は、前の手順 (ページが無ければ 1 枚足す・フォームの欄の見た目を作り直す・`flush` で書体と画像を埋め込む) の後、
  2 つの書き手のどちらかで書く。ふつうの PDF と PDF/X-4・PDF/A はオブジェクトの流れと相互参照の流れの書き手 (`PDFStreamWriter`。110 行)、
  PDF/X-1a・X-3 (PDF 1.3・1.4) と、PDF の画像の埋め込む前の検査の試しの PDF は、相互参照の表の書き手 (`PDFWriter`。141 行)。
  どちらも、オブジェクトを番号の順に並べ、決まった形 (`n 0 obj\n` + 中身 + `\nendobj\n\n`) で書くだけで、オブジェクトの中身のバイト列は、オブジェクト自身 (`copyBytesInto`) が作る。
  したがって、**書き手だけを写せば、PDF はいまと同じバイト列になる** (オブジェクトの形は pdf-lib のまま使う)。
- **流して書いたときに、いまと同じバイト列にならない所は 2 つだけ。** 先に書けない流れ (最後に辞書に書き足すもの・最後に作るもの) のうち、
  番号の小さいものがあると、ファイルの中の並びが変わる。それは、タグ付き PDF の印を持つ Form XObject (最後に `StructParents` を書き足す) と、
  pdf-lib に任せている α 付きの PNG (16 ビット・色の表の tRNS・飛び越し。保存のときに作る) だけ (2.4)。
- **文書の ID は、書いたバイト列の SHA-256 から作っている。** いまは、書き終えた配列の全体を 1 度に読んで、印の値を書き換える (`finishDocumentId`)。
  流し書きでは、書いた塊を順に足す SHA-256 (いまの `sha256.ts` は 1 度に読むものだけ) が要り、印の値が最後の塊 (相互参照の流れ・trailer・XMP) にだけあることを確かめる (3.3)。
- **組版の側からは、いまも「先にたどってから描く」形でページを受けている。** `renderPdfPages` は、ページを 1 度たどって、使う書体・画像・色つきの字を集めて埋め込み (番号を取り)、
  それから描く (`PdfPageSource` の `scan` と `paint`)。書体の部分集合の名前 (`AAAAAA+…`) と番号は、この順で決まる。
  組版を 1 回だけ流して、確定したページを順に受ける形 (束 T0) にすると、この「先のたどり」ができないので、どちらかを決める (3.5・5 の 5)。
- **上流の fontkit (3.0.0) に移っても、Kumiori の直しの多くは要る。** TrueType の部分書体の字形のそろえ・hflex の読み・COLR の版 1 は、3.0.0 でも直っていない (1.4)。
  インド系の用字が落ちる元 (`regeneratorRuntime`) は、3.0.0 では無くなっている。移るのは 0.7.0 の外 (1.4・1.5)。

## 1. pdf-lib に頼っている所の調べ

### 1.1 使い方ごとの頼り方

src で pdf-lib を読み込むのは 12 ファイル。@pdf-lib/fontkit を読み込むのは 5 ファイルで、fontkit の中に手を入れる・fontkit の結果を読むファイルを合わせると 11 ファイル (下の表の (h))。
下の「数」は、そのファイルの中の、その種類の名前の出る行の数 (`grep` で数えた、おおよその量)。

| 使い方 | 頼っているファイル (数) | pdf-lib の部品 | 0.7.0 での扱い |
|---|---|---|---|
| (a) オブジェクトの形 (辞書・配列・名前・数・参照・流れ・文脈) | pdfRenderer.ts (161)・pdfxVerify.ts (87)・pdfaVerify.ts (78)・pdfImageEmbed.ts (68)・pdfLibPatches.ts (35)・pdfTags.ts (34)・pdfStreamGuard.ts (31)・colorGlyphPdf.ts (24)・pdfImage.ts (23)・pdfStandard.ts (18)・pdfContentStreams.ts (17) | `PDFDict`・`PDFArray`・`PDFName`・`PDFNumber`・`PDFRef`・`PDFHexString`・`PDFString`・`PDFRawStream`・`PDFFlateStream`・`PDFContext` (`obj`・`register`・`stream`・`flateStream`・`lookup`・`assign`・`nextRef`) | pdf-lib のまま |
| (b) ページと描く命令 | pdfRenderer.ts (167)・colorGlyphPdf.ts (11)・pdfLibPatches.ts (5)・pdfTags.ts (4)・pdfxVerify.ts (3)・pdfImageEmbed.ts (2) | `PDFPage` (`addPage`・`pushOperators`・`node`)・`PDFOperator`・`PDFOperatorNames`・命令の関数 (`pushGraphicsState`・`showText` など)・色 (`rgb`・`cmyk`) | pdf-lib のまま |
| (c) 書き出し (保存) | pdfRenderer.ts (`save` 2 か所: 3287・3290 行)・pdfImageEmbed.ts (`save` 1 か所: 192 行)・pdfStandard.ts (`finishDocumentId`・版の書き換えの前提)・pdfLibPatches.ts (`useDeflate`・`sealPageContents`) | `PDFDocument.save`・`flush`・`PDFStreamWriter`・`PDFWriter`・`PDFHeader`・`PDFTrailer`・`PDFCrossRefStream`・`PDFObjectStream`・`PDFCrossRefSection`・`PDFTrailerDict` | **自前にする (P1)** |
| (d) 書体の埋め込み | pdfRenderer.ts (38)・pdfLibPatches.ts (25)・drawio/drawioText.ts (6。標準の書体の字の幅だけ)・fontSanity.ts・fontkitShaping.ts (各 1) | `embedFont`・`PDFFont`・`CustomFontEmbedder`・`CustomFontSubsetEmbedder`・`StandardFontEmbedder`・`StandardFonts` (フォームの欄の Helvetica・ZapfDingbats) | pdf-lib のまま |
| (e) 画像の埋め込み | pdfLibPatches.ts (30)・pdfRenderer.ts (12)・colorGlyphPdf.ts (5) | `embedJpg`・`embedPng`・`PDFImage`・`PngEmbedder` (原型の上に、自前の埋め込みを作る) | pdf-lib のまま (P2 で、先に埋め込む所だけ変える。2.4)。**0.8.0 で自前にした (11 節)** |
| (f) フォームの欄 | pdfRenderer.ts (`addFormFields`・`checkAppearance` など。3860〜4110 行) | `getForm`・`PDFWidgetAnnotation`・欄の `updateAppearances` | pdf-lib のまま |
| (g) PDF を読む | pdfxVerify.ts (10)・pdfStreamGuard.ts (9)・pdfaVerify.ts (6)・pdfImageEmbed.ts (4)・pdfRenderer.ts (2) | `PDFParser`・`decodePDFRawStream`・`PDFObjectCopier` (PDF の画像を写す)・`PDFDocument` の内の作り方 (`loadWithoutCopy`) | pdf-lib のまま |
| (h) 書体を読む・字を並べる (fontkit) | fontManager.ts (32)・fontkitShaping.ts (40)・fontSanity.ts (27)・pdfRenderer.ts (26)・fontkitCffFlex.ts (23)・colorGlyph.ts (17)・fontLoader.ts (9)・fontkitEmptyGlyph.ts (8)・api.ts (7)・webFont.ts (6)・colorGlyphPdf.ts (3) | `@pdf-lib/fontkit` の `create`・`layout`・`getGlyph`・`createSubset`・WOFF2 の Brotli の展開 | @pdf-lib/fontkit のまま (1.4) |

### 1.2 自前にするときの見積もり

行数は、自前のコード (試験を除く) の見込み。測っていない (大づかみ)。

| 使い方 | 行数 | 危うさ | 前と後で同じことの確かめ方 |
|---|---|---|---|
| (c) 書き出し | 250 (2 つの書き手・前の手順・圧縮の差し替えの取り込み) | 低い。写すだけで、出来た PDF を `save` の結果とバイトで比べられる | 同じ文書を `save` と自前の書き手の両方で書き、バイト列が同じ (2.3)。`compare:base` で、組める文書の全部の PDF のバイト列が同じ |
| (e) 画像の埋め込み | 300 (JPEG の頭を読んで DCTDecode の辞書を作る 80・pdf-lib に任せている PNG の形 (16 ビット・色の表・tRNS・飛び越し) の展開と SMask 200。8 ビットの PNG は、もう自前) | 中。PNG の変わった形が多い。pdf-lib の圧縮 (pako) と同じバイトにはならないので、その画像を含む文書は PDF が変わる | 画像の辞書の値 (大きさ・色空間・ビット) と、展開した画素が同じこと (試験)。`compare:base` で変わる文書が、pdf-lib に任せていた PNG を含む文書だけで、ページの絵が同じ (`compare-pdf.mjs` の画素の比べ) |
| (d) 書体の埋め込み | 800〜1,000 (Type0・CIDFontType2・FontDescriptor・W の配列・ToUnicode の CMap・部分書体の印・TrueType の部分書体の書き手 (fontkit の `createSubset` を使い続けるなら要らない)。CFF の部分書体は、もう自前 (`cff.ts`)) | 高い。字のある全部の PDF に効く。見る側 (Acrobat・pdf.js・Poppler) ごとの癖がある | pdf-lib と同じ形 (W の書き方・CMap の文) で書けば、バイト列まで同じにできる (決まった書き方なので)。`compare:base` で全部の文書が同じ。違えば、veraPDF と `pdffonts`・字の取り出し (`pdftotext`) で確かめる |
| (f) フォームの欄 (と標準の書体の字の幅) | 800 (AcroForm・欄の辞書・見た目の流れ・Helvetica と ZapfDingbats の字の幅の表 300) | 高い。欄の種類ごとの見た目。使う文書は少ない | 欄のある見本で、バイト列か、欄の辞書と見た目の絵が同じ |
| (a)(b) オブジェクトの形・描く命令 | 1,500 (オブジェクトの型・文脈・書き方・数の書き方・命令) と、使う所の書き換え (数千行に触る) | 中 (機械的だが量が多い) | バイト列まで同じにできる (書き方を写す)。`compare:base` |
| (g) PDF を読む | 1,500 (字句・相互参照の表と流れ・オブジェクトの流れ・壊れた相互参照の直し・圧縮の方式 (Flate・LZW・ASCII85・ASCIIHex・RunLength)・写し手) | 高い。外から来た PDF (PDF の画像) を読むので、安全に効く。`pdfStreamGuard.ts` が、いまも縛りを外から掛けている | 検査の結果 (PDF/X・PDF/A の誤りの一覧) と、PDF の画像の埋め込みの結果が同じ。壊れた PDF の試験 (いまの試験) が同じに断る |

合わせて 5,000〜5,500 行ほど (台帳の大づかみの 3,000〜5,000 行より少し多い)。(c) だけが小さく、確かめ方も強い (バイトで比べられる)。

### 1.3 `src/pdfLibPatches.ts` の差し替え 8 つの行き先

| # | 差し替え | 層 | 行き先 |
|---|---|---|---|
| 1 | TrueType の部分書体の字形を 4 バイトにそろえる (`patchFontkitSubset`。読めない字形を空にする所・書き出しの例外を受ける所を含む) | (d)(h) | 書体の埋め込みを自前にするとき (0.8.0 以降) に、自前の部分書体の書き手に入れる。fontkit 3.0.0 でも直っていない (1.4) |
| 2 | CFF の OpenType を CIDFontType0C で埋め込む (`patchCffEmbedding`) | (d) | 書体の埋め込みを自前にするとき、その本体になる (CFF の部分書体は、もう `cff.ts` が作っている) |
| 3 | PNG の IDAT をそのまま FlateDecode の画像にする (`embedPngAsIs`。自前の展開の `decodedPngEmbedder`・CMYK の画像も同じ形) | (e) | 画像の埋め込みを自前にするとき、`PngEmbedder` の原型を借りずに、画像の XObject を直に作る形にする。**0.8.0 でそうした (11 節。差し替えは消え、`src/imageEmbed.ts` に移った)** |
| 4 | `encodeText` を覚えるものにし、字形の番号から符号にする (`memoEncode`) | (d) | 書体の埋め込みを自前にするとき、自前の符号の作り方になる |
| 5 | 圧縮の関数を替える (`useDeflate`) | (c) | **P1 で書き手に取り込む**。書き手が、書くときに、圧縮する流れ (`PDFFlateStream`) を渡された関数で圧縮する (いまと同じバイト列。2.2)。差し替えは消す |
| 6 | ページの命令の並びをじかに読み書きする (`pageOperators`) | (b) | ページの形を自前にするまで残す (0.8.0 より後。外さなくてもよい) |
| 7 | 描き終えたページの中身の流れを、圧縮したバイト列に置き換える (`sealPageContents`・`sealContentStream`) | (b)(c) | 0.7.0 では残す。P2 は、ここを「先に書いてよい」所にする (3.2)。ページの形を自前にするとき、その中に入れる |
| 8 | 小さい数・有限でない数を抑える (`patchSmallNumbers`) | (a) | オブジェクトの形が pdf-lib のうちは残す (P1 の書き手は、数の書き方に触らない)。オブジェクトの形を自前にするとき、自前の数の書き方に入れる |

0.7.0 で消えるのは 5 だけ。7 は P2 の土台として使い続ける。

### 1.4 @pdf-lib/fontkit から上流の fontkit へ移れるか (見通し。0.9.0 の束 C で移った: 15 節)

@pdf-lib/fontkit 1.1.1 は、上流の fontkit 1.x を pdf-lib の作者が包み直したもので、2022 年から更新が無い。上流は 2.0.4 (2024-08) と 3.0.0 (2026-11-11) がある。
3.0.0 の配布物 (dist/node) を読んで確かめたこと:

| 点 | 3.0.0 | Kumiori の側 |
|---|---|---|
| 形 | ES モジュールだけ (`type: module`。Node 向けとブラウザ向けの 2 つの配布物)。依存は restructure 3・brotli・fflate・unicode-trie・unicode-properties・dfa | Kumiori も ES モジュール。束ねる道具 (Vite) で読めるかは、作る段で確かめる |
| 部分書体の書き出し | `subset.encode()` がバイト列を返す (`encodeStream` は無い) | pdf-lib の `CustomFontSubsetEmbedder.serializeFont` は `encodeStream` を呼ぶので、そのままでは pdf-lib と組めない。Kumiori は `serializeFont` を差し替えている (差し替え 1) ので、そこで `encode()` を呼べばよい (いまより簡単になる) |
| CFF の部分書体 | `createSubset` が CFF の書体にも部分書体 (`CFFSubset`) を返す | Kumiori は自前の `cff.ts` を使うので、使わない |
| TrueType の部分書体の 4 バイトのそろえ | 直っていない (`_addGlyph` が字形のデータをそろえずに足す) | 差し替え 1 は要る |
| CFF の hflex の読み | 直っていない (hflex の最後の制御点と終点の y を、始点の y に戻さない) | `fontkitCffFlex.ts` の 1 は要る |
| FDSelect の範囲 | 二分探索の作りは同じに見える | `fontkitCffFlex.ts` の 2 が要るかは、その試験で確かめる |
| COLR | 版 0 の表しか読まない | `colorGlyph.ts` の版 1 の読みは要る |
| インド系の用字・タイ文字 | 音節に分ける処理は、変換していないジェネレータになり、`regeneratorRuntime` で落ちる元は無い。タイ・ミャンマー・ヘブライの整形を持つ | `fontkitShaping.ts` の 15 の補いのうち、いくつかは要らなくなる見込み。どれが要るかは、その試験で 1 つずつ確かめる |
| 字のバイト列の型 | ブラウザ向けの配布物に `Buffer` が出ない (`Uint8Array`) | `pdfLibPatches.ts` の、fontkit の `Buffer` の型を借りる所 (空の字形・そろえの詰め物) は、`Uint8Array` で書ける |
| 中の名前 (`_addGlyph`・`_getPath`・`fdForGlyph`・`_getBaseGlyph`・`getVariationSelector`) | ある | 差し替えの前提の確かめ (`internal/patch-mismatch`) は、そのまま働く |

見通し: **移れる。ただし 0.7.0 ではしない。** 理由:

- 字の並べ方 (GSUB・GPOS の処理) が 1.x と変わっていれば、組版の結果が広く変わる (領域の木の指紋・`compare:base` の全部の文書)。確かめの量が、P1・P2 と同じかそれ以上。
- 3.0.0 は出て 12 日で、包みに変更の記録が無い。直しの版 (3.0.x) を待ち、GitHub のリリースの説明を読んでからにする。
- pdf-lib に組ませるには、pdf-lib の埋め込み (`CustomFontEmbedder`) が呼ぶ口との食い違い (`encodeStream`・字形の `codePoints` の扱い・`Buffer`) を合わせる差し替えが増える。
  書体の埋め込みを自前にするとき (0.8.0 以降) に、一緒に移ると、この合わせが要らない。

### 1.5 外す順の案

1. **0.7.0: 書き出し (c)** (P1)。小さく、バイトで比べられ、流し書き (P2) の土台になる。
2. **0.7.0: 流し書き** (P2)。
3. 0.8.0: 画像の埋め込み (e)。小さく、ほとんどもう自前。先に埋め込む作り (P2 の 2.4) とも合う。**済み (11 節)**。
4. 0.8.0 以降: 書体の埋め込み (d) と、上流の fontkit への移り (h)。一緒にする (1.4)。標準の書体の字の幅も、ここで表を持つ。
5. その後: フォームの欄 (f)。使う文書が少ないので、急がない。
6. 外さなくてもよいもの: オブジェクトの形と描く命令 (a)(b)、PDF を読む所 (g)。(a)(b) は量が多いだけで、困っていることが無い。(g) は、読む所の安全を自前で持つ重さが大きい。
   pdf-lib に直せない誤りが見つかったときは、その部分だけを取り込む (pdf-lib は MIT。`THIRD_PARTY_NOTICES.md` に、もう載っている) か、自前にする。

pdf-lib が持ち続ける pako 1 (`THIRD_PARTY_NOTICES.md` の pako の 2 つの版) は、(a)(b) のうち、`PDFFlateStream`・オブジェクトの流れ・相互参照の流れの圧縮に残る。
P1 の書き手が圧縮を自前の関数 (`deflate`) でするようにすれば減らせるが、バイト列が変わる (0.7.0 ではしない。5 の 2)。

## 2. 束 P1: 自前の書き手

### 2.1 置き場所と形

新しいモジュール `src/pdfWriter.ts`。pdf-lib の書き手を写し、始まりの位置と書き出し先を変えられる形にする (pdf-lib を書き換えない)。

```ts
export interface PdfWriteOptions {
  /** オブジェクトの流れ (ISO 32000-1 §7.5.7) と相互参照の流れ (§7.5.8) で書く (既定)。false なら相互参照の表 (§7.5.4) と trailer (§7.5.5) */
  objectStreams?: boolean;
  /** 見出しの版 (既定 '1.7')。PDF/X-1a は '1.3'、X-3 は '1.4'、X-4 は '1.6' (いまは書いた後に先頭の 8 バイトを書き換えている) */
  version?: string;
  /** 圧縮する流れを、この関数で圧縮する (いまの useDeflate)。オブジェクトの流れと相互参照の流れには当てない (いまと同じ) */
  deflate?: (d: Uint8Array) => Uint8Array;
  /** ページが無ければ 1 枚足す (pdf-lib の save と同じ。既定 true) */
  addDefaultPage?: boolean;
}
/** PDFDocument.save と同じ PDF を書く (前の手順・オブジェクトの並び・バイト列が同じ) */
export async function writePdf(pdf: PDFDocument, opts?: PdfWriteOptions): Promise<Uint8Array>;
```

- 前の手順は `save` と同じ: ページが無ければ足す (`addDefaultPage`)・フォームの欄の見た目を作り直す (`getForm` の覚えがあれば `updateFieldAppearances`。
  pdf-lib の内の覚え (`formCache`) を読まずに済むよう、Kumiori が欄を作ったかを渡す形にしてもよい。作る段で決める)・`flush`。
- 書き方 (`PDFStreamWriter` の写し): 見出し (`PDFHeader.forVersion`。2 進の印の行を含む) + 改行 2 つ → 番号の順に、流れと、圧縮しないもの
  (暗号化の辞書・`PDFInvalidObject`・世代が 0 でないもの) → 流れでないものを、番号の順に 50 個ずつオブジェクトの流れにまとめたもの
  (番号は `largestObjectNumber + 1` から) → 相互参照の流れ (その次の番号。`Size` を入れる) → `startxref` と `%%EOF` (`PDFTrailer`)。
  オブジェクトの流れと相互参照の流れは、pdf-lib の部品 (`PDFObjectStream.withContextAndObjects`・`PDFCrossRefStream.create`) をそのまま使う (圧縮も pdf-lib の pako のまま)。
- 相互参照の表の書き方 (`PDFWriter` の写し): 番号の順に全部 → 相互参照の表 (`PDFCrossRefSection`) + 改行 → trailer の辞書 (`PDFTrailerDict`) + 改行 2 つ → `startxref` と `%%EOF`。
- trailer の辞書の中身と並び (`Size`・`Root`・`Encrypt`・`Info`・`ID`。無いものは書かない) は、pdf-lib の `createTrailerDict` と同じ。
- 50 個ごとに間をあける (pdf-lib の `waitForTick`。`setTimeout(0)`) のは、写さずに、Kumiori の止める合図の間 (`pause`) にする (バイト列には関わらない)。
  間をあけた後は `rejoin(thisCall(), …)` で呼び出しの文脈に戻る (`test/callContextAwait.test.ts`)。
- 書いた配列は、いまと同じに 1 つの `Uint8Array` (大きさを先に数えてから作る)。流すときの形は P2 (3.2)。

### 2.2 いまと同じバイト列になる条件

次のどれもが成り立てば、`writePdf(pdf, o)` は `pdf.save(…)` (+ いまの版の書き換え・`useDeflate`) と同じバイト列になる。試験で確かめる (2.3)。

1. 同じ前の手順を、同じ順で踏む (ページを足す → 欄の見た目 → `flush`)。`flush` を先に呼んである文書 (縦書きの書体・`deflate`・PDF/A で、いまも先に呼んでいる) では、
   2 度目の `flush` は何もしない (pdf-lib の埋め込みは 1 度だけ)。
2. オブジェクトを `enumerateIndirectObjects()` の順 (番号の小さい順) で並べ、流れか否かの分け方・50 個の区切り・新しく取る番号が同じ。
3. オブジェクトの中身は、オブジェクト自身が書く (`sizeInBytes`・`copyBytesInto`。圧縮の覚え (`contentsCache`) も、オブジェクトが持つまま)。
4. 圧縮の差し替え: `useDeflate` は、`flush` の後に文脈にある `PDFFlateStream` (圧縮する印のあるもの) の覚えを差し替えている。書き手が、`flush` の後に、
   同じものに同じ関数を当てれば同じ (書き手が作るオブジェクトの流れ・相互参照の流れは、文脈に無いので当たらない。いまも当たっていない)。
5. 版の書き換え: いまは、書いた後に先頭の `%PDF-1.7` (8 バイト) を同じ長さの版で書き換えている (`pdfRenderer.ts` の 3292 行)。見出しを版で書けば同じ (2 進の印の行は同じ)。
6. 文書の ID: いまのとおり、書き終えた配列に `finishDocumentId` を当てる (P1 では変えない)。

当てはまらないのは、pdf-lib の版が変わったとき (部品の書き方が変わる) だけ。pdf-lib は 1.17.1 に止める (`package.json` の `^1.17.1` を `1.17.1` にするかは、5 の 3)。

### 2.3 試験と確かめ

- `test/pdfWriter.test.ts`: 同じ `PDFDocument` を、自前の書き手と `pdf.save()` の両方で書いて、バイト列が同じ (書き手は文書を変えないので、同じ文書を 2 度書ける。
  先に自前で書き、次に `save`。逆の順でも)。文書は、いまの試験の PDF を作る所を通すもの: ふつう・PDF/X-1a・X-3・X-4・PDF/A-2b・3b・PDF/X-4 と PDF/A・タグ付き PDF・PDF/UA-1・
  `deflate` を渡したもの・縦書き・色つきの字・SVG・JPEG・PNG の各形 (pdf-lib に任せる α 付きを含む)・PDF の画像・リンク・しおり・フォームの欄・添付・ページの無い文書
  (ページが無いときに 1 枚足すこと)・オブジェクトが 50 個ちょうど・51 個 (オブジェクトの流れの区切り)。
  比べるために、`renderPdfPages` に、書く所を取り替える試験用の口 (`PdfRenderOptions` の内の選択肢。公開しない) を置き、両方の書き方で出す。
- `test/reproduciblePdf.test.ts` (同じ入力・同じ日時で同じバイト列) が、そのまま通る。
- `npm run compare:base -- --base <P1 の前の main> --head .`: リポジトリの文書と手元の見本 (アンテナハウスのサンプル FO 集・CSS-Print・WeasyPrint の見本) の
  PDF のバイト列が、どれも同じ (変わった文書が 0)。領域の木の指紋は変わらない (組版に触らない)。
- `npm run perf:compare -- --base <P1 の前の main> --head .`: 書く時間が変わらないこと (写しなので、ほぼ同じ見込み)。
- PDF/X・PDF/A の後の検査 (`verifyStandard`・`verifyStandardA`) は、書いた配列を読み直すので、そのまま働く。
- veraPDF・`pdfinfo` は、バイト列が同じなので要らない (同じことを `compare:base` が確かめる)。

### 2.4 作る段 (コミット) と大きさ

| コミット | 中身 | 大きさ (見込み) |
|---|---|---|
| P1-1 | `src/pdfWriter.ts` (2 つの書き方・前の手順・版・`deflate`)・試験 (2.3 の 1 つ目) | コード 250 行・試験 250 行 |
| P1-2 | `pdfRenderer.ts` の `save` 2 か所と `pdfImageEmbed.ts` の 1 か所を `writePdf` にし、版の書き換えと `useDeflate` (差し替え 5) を消す。`THIRD_PARTY_NOTICES.md` は変えない (pdf-lib を使い続ける)。CHANGELOG (日英) に、PDF は前と同じバイト列であることを書く | コード ±80 行 |

P1 だけで main に入れられる (渡すもの・出る PDF は変わらない)。半日〜1 日。

## 3. 束 P2: 流し書き

### 3.1 API の形

`design/partial-and-streaming.md` の 1.2 の形を使う。見直した所だけを書く。

```ts
/** PDF の書き出し先。WritableStream か、バイト列の塊を受ける関数 (Promise を返したら、次の塊の前に待つ) */
export type PdfOutput = WritableStream<Uint8Array> | ((chunk: Uint8Array) => void | Promise<void>);

export interface TypesetPdfStreamResult extends Omit<TypesetPdfResult, 'pdf'> {
  /** 書き出し先に書いたバイト数 */
  bytes: number;
}

export function typesetToPdfStream(text: string, options: TypesetOptions, output: PdfOutput, pdf?: TypesetPdfOptions): Promise<TypesetPdfStreamResult>;
// 器の版
interface Typesetter { typesetToPdfStream(text: string, options: DocumentOptions | undefined, output: PdfOutput, pdf?: TypesetPdfOptions): Promise<TypesetPdfStreamResult> }
// 組んだ結果から
interface TypesetResult { toPdfStream(output: PdfOutput, options?: PdfOptions): Promise<{ bytes: number }> }
```

- 書き出し先の形: `WritableStream` (WHATWG Streams §5) と、塊を受ける関数の 2 つ (推奨。5 の 4)。Node の `Writable` は、じかには受けない:
  `Writable.toWeb(fs.createWriteStream(p))` (Node 17 から。Kumiori の下限の 22.12 にある) か、`(c) => fs.writeSync(fd, c)` を渡す。
  じかに受けると、公開の型に Node の型 (`@types/node`) が入り、ブラウザ向けの型の宣言が汚れるため。`docs/library.md` に、Node での渡し方の例を 2 つ書く。
- `WritableStream` の扱いは、`pipeTo` の既定 (§4.2.5) に合わせる: 書き終えたら `close()`、誤り・止める合図で終えたら `abort(理由)`、終えたら書き手のロックを放す。
  書くたびに `writer.ready` を待つ (背圧)。
- 塊の大きさ: 64KB までためて書く。ページの終わりと最後にも、たまった分を書く。
- `ReadableStream` が欲しい呼び手は `TransformStream` を挟む (`docs/library.md` に例を書く)。

### 3.2 書き手の流す形 (P1 の上に足すもの)

P1 の `src/pdfWriter.ts` に、流す書き手を足す。中の数え方 (位置・番号・オブジェクトの流れの区切り) は P1 と同じものを使う。

```ts
/** PDF を output へ流して書く (writePdf と同じ書き方。書き終えた流れを先に書いて、文書から除く) */
export class PdfStreamWriter {
  constructor(pdf: PDFDocument, output: PdfSink, opts: PdfWriteOptions);
  /** 書き終えた流れ (中身も辞書も、もう変わらないもの) を書いてよいと知らせる */
  release(ref: PDFRef): void;
  /** たまった塊を書き出し先へ渡す (ページの終わりに呼ぶ。書き出し先が待たせるなら待つ) */
  drain(): Promise<void>;
  /** 残りを書く (writePdf と同じ前の手順の後)。書いたバイト数を返す */
  finish(): Promise<number>;
  abort(reason: unknown): Promise<void>;
}
```

- **先に書くのは、番号の順の切れ目まで。** 先に書いてよいと知らされた流れを、番号の小さいものから、切れ目無く続く所まで書く
  (まだ書いてよいと知らされていない流れ (2.4 の止める流れ) があれば、それより大きい番号の流れは、そこで待たせる。流れでないオブジェクトは、いつも最後)。
  こうすると、保存のときに流れを番号の順に書くのと同じ並びになり、**止める流れが無い文書では、ファイルのバイト列まで同じ**になる (2.4・5 の 1)。
- 先に書くもの (描き手が、書き終えたと分かっている所で `release` を呼ぶ):
  - ページの中身の流れ: `sealPageContents` の後。
  - 画像の XObject: 埋め込んだ直後 (JPEG は `PDFImage.embed()` を先に呼ぶ。新しい番号を取らないので、同じ PDF)。SMask も。
  - Form XObject (SVG の描き置き・色つきの字の Form・模様・不透明度のグループ・PDF の画像の Form と、その写した流れ): 作った直後 (`sealContentStream` を通るもの)。
    タグ付き PDF で、中に印の付いた内容を持つ Form は除く (最後に `StructParents` を書き足す。ISO 32000-1 §14.7.4.4)。
  - 色つきの字の手順 (Type 3 の CharProcs): 作った直後。
- 最後に書くもの: 書体のファイル・ToUnicode (部分書体は全部のページの字を見てから作る)・XMP・注釈とフォームの欄の見た目・流れでないもの全部 (ページの辞書の `Annots`・`StructParents` など、後で書き足すものがある)。
- 書いた流れは、位置を覚えて (`Map<番号, 位置>`)、`context.delete(ref)` で文書から除く (`largestObjectNumber` は戻らないので、後の番号は変わらない)。
  除いた後で引かれたら、`lookup` が `undefined` を返して気付ける。試験用の切り替えで、除いたものを引いたら投げるようにして、全部の機能を使う文書を通す (3.7)。
- `finish`: P1 と同じ前の手順の後、残りの流れを番号の順に → オブジェクトの流れ → 相互参照の流れ (先に書いた流れの位置も、番号の順に入れる) → trailer。
  pdf-lib の `PDFCrossRefStream` は、項目を足した順に書き、続く番号の範囲 (`Index`) を前の項目との差で作るので、先に書いた流れと残りのものを番号の順に並べ直してから足す。
- 圧縮の差し替え (`deflate`): 先に書く流れにも、書く時に同じ関数を当てる (最後に当てるのと同じバイト列)。

### 3.3 文書の ID・見出し・PDF/X・PDF/A

- 見出しは、最初のページを描き終えてから書く (描く前に分かる誤り (タグ付き PDF の組み合わせ・`pdfua/requires-tagged` など) は、書き出し先が空のまま投げる)。
- 文書の ID: 書いた塊を順に足す SHA-256 (`sha256.ts` に、足していく形 (`Sha256` の `update`・`digest`) を足す。40 行。いまの `sha256` は、その上に作り直す) で、
  印の値の入ったバイト列を読み、最後の塊 (残りの流れ・オブジェクトの流れ・相互参照の流れ・trailer) を書く前に、その塊も足して ID を決め、最後の塊の印の値を書き換えてから書く。
  印の値が、先に書いた塊にあったら (圧縮したデータの中に、たまたま同じ 16 バイトの並びがあるなど)、いまの `finishDocumentId` が数の合わない印を誤りにするのと同じに誤りにする
  (先に書いた塊は、もう書き出し先にあり書き換えられないので、書き出し先を止める)。XMP の流れは最後に作るので、最後の塊に入る (試験で見張る)。
- PDF/X・PDF/A は流して書けない (推奨。5 の 3): 後の検査が書いた全体を読み直し、合わなければ PDF を返さない約束を、先に書いてしまうと守れない。
  PDF/X-1a・X-3 の透明を平らにする処理も、文書ごとに集めてから描く。`typesetToPdfStream`・`toPdfStream` に `pdfx`・`pdfa` を渡したら、何も書く前に
  `KumioriOptionError` (`api/invalid-option`。「PDF/X・PDF/A は流して書けません。typesetToPdf を使ってください」)。PDF/UA-1・タグ付き PDF は使える。

### 3.4 止める合図・誤り・上限

`design/partial-and-streaming.md` の 4 節のとおり。要点:

- 止める合図 (`signal`): いまのとおり、ページを描く前と、残りを書く前で確かめる。止めたら、`WritableStream` は `abort(理由)`、関数は何もしない。返す Promise は理由で失敗する。
  書き出し先には途中までのバイト列が残る (PDF として読めない)。`docs/library.md` に「止めたり失敗したりしたら、書き出し先の中身は捨てる」と書く。
- 書き出し先の誤り: 組版と書き出しを止め、その誤りをそのまま投げる (包まない)。誤りになった書き出し先は `abort` しない。
- 上限: 流し書きで足す上限は無い (`limits` の表は変えない)。ためる塊は、関数の書き出し先が値を返さないとき 64KB まで。待たせる書き出し先 (Promise・`WritableStream`) で、
  組版の側がページの間で待てないとき (メモリ節約の決まった回の組み直し。`design/partial-and-streaming.md` の 3.5) は、待てる所まで、圧縮したバイト列をためる
  (いまの PDF の側の持ち方より大きくはならない)。
- 同時に走る呼び出し: 書き手は呼び出しごとに作る。await の後は `rejoin(thisCall(), …)`。

### 3.5 組版とのつなぎ (PDF の側の口)

PDF の側は、**組版の側から、確定したページ (もう変わらない `SheetArea`) を順に受け取る**。いまの `PdfPageSource` (`scan` で 1 度たどってから `paint` で描く) の
`paint` が、その受け口になる。流し書きで足すのは、1 枚を描き終えた所 (`sealPageContents` の後) で `release` と `drain` を呼ぶことだけで、
`paint` の受け方 (ページを 1 枚ずつ渡し、Promise を返せばページの間で待つ) は変えない。

束 T0 (止めて続けられる流れ) とのつなぎで、決めることが 1 つある (5 の 5):

- **いまの形のまま (先にたどってから描く)**: 書体・画像・色つきの字は、先のたどりで集めて、描く前に埋め込む (番号を取る)。流さない PDF と同じバイト列になる。
  先のたどりには、全部のページが要るので、組版を 1 回だけ流す作り (T0) とは、そのままでは合わない。T0 の側で、先のたどりのための回 (ページを捨てながら、使う書体と画像だけを集める回) を
  組むか、組んだページの論理の木を、描く回まで持つことになる (メモリ節約の今の作り (`layoutLowMemory`) は、決まった回を組み直して `scan` と `paint` に渡している)。
- **初めて使う所で埋め込む形 (1 回のたどり)**: ページを描くときに、まだ埋め込んでいない書体・画像・色つきの字を、その場で埋め込む。T0 の 1 回の流れと、そのまま合う。
  ただし、埋め込む順と番号が変わるので、流さない PDF も含めて、全部の文書の PDF が 1 度変わる (オブジェクトの中身は同じで、番号と並びと部分書体の印が変わる)。
  確かめは、バイト列の比べでなく、オブジェクトを中身で突き合わせる道具 (作る) と、ページの絵の比べ (`compare-pdf.mjs`) になる。

PDF の側の口は、どちらにしても同じ形 (確定したページを 1 枚ずつ受ける) にしておく。

```ts
/** 組版の側が PDF の側へページを渡す口 (いまの PdfPageSource の paint と同じ受け方) */
interface PdfPageSink {
  /** 確定したページを 1 枚渡す。Promise を返したら、次のページを渡す前に待つ (書き出し先の背圧と止める合図) */
  page(sheet: SheetArea): void | Promise<void>;
  /** 全部のページを渡し終えた (しおり・飛び先は、ここで渡す) */
  end(final: Pick<AreaTree, 'bookmarks' | 'destinations'>): Promise<void>;
}
```

### 3.6 コマンド

- `--pdfx`・`--pdfa` の無い PDF の書き出しは、選択肢を足さずに、いつも流して書く (推奨。5 の 6)。書き出し先は、出力のファイルと同じディレクトリの一時のファイル
  (`<出力>.part-<乱数>`) で、書き終えたら名前を替える。途中で失敗・中断したら一時のファイルを消す (壊れた PDF を残さない。`--watch` で書きかけを開かせない)。
- `--pdfx`・`--pdfa` のときは、いまのとおり全体を作ってから書く。
- 流して書いた PDF は、止める流れの無い文書では、いまと同じバイト列 (2.4・3.2)。

### 3.7 試験

`design/partial-and-streaming.md` の 5 の 3 のとおり。変える所:

- 流した PDF と流さない PDF (日時を止める) の比べ: 止める流れの無い文書は、バイト列が同じ。止める流れのある文書 (タグ付き PDF で SVG に字があるもの・pdf-lib に任せる α 付きの PNG) は、
  オブジェクトの番号ごとに中身のバイト列が同じで、相互参照の位置だけが違う (5 の 1 の推奨のとき)。
- 先に書いて除いたものを後で引かないこと (除いたものを引いたら投げる試験用の切り替え)。
- 書き出し先の 3 つの形 (`WritableStream`・Promise を返す関数・値を返さない関数) と、メモリ節約の有り無しで、同じバイト列。
- 文書の ID: 流した PDF の ID が、同じ PDF を流さずに書いたときの ID と同じ (同じバイト列なら)。印の値が先の塊にある (作った文書) と誤り。
- 止める合図・書き出し先の誤り・PDF/X・PDF/A の誤り・背圧 (遅い `WritableStream` で、ためる塊がページ 1 枚ほどを超えない)。
- 渡さないときに変わらないこと: `compare:base` で、全部の文書の PDF のバイト列が同じ (コマンドは流して書くようになるので、ここで流した PDF も比べることになる)。
- タグ付き PDF: 流した PDF を veraPDF (`node scripts/verapdf.mjs`) にかけ、落ちる規則が流さない PDF と同じ。`pdfinfo -struct-text` で構造の木を見る。

### 3.8 メモリの測り

`scripts/measure-memory.mjs` を足す (`design/partial-and-streaming.md` の 3.4 の測り方)。文書: 対応仕様説明書の 2 つ・文だけの 1,600 ページの文書 (作る)・
画像の多い文書 (pngjs で作る、圧縮の効かない画像 200 枚)・手元の CSS-Print。それぞれを `typesetToPdf` と `typesetToPdfStream` (書き出し先は `fs.writeSync`) で、
メモリ節約の有り無しで組み、`--expose-gc` で始めに片付けてから、JS のヒープ・外のバイト列 (`arrayBuffers`)・RSS の山と、PDF を書く間の山と、時間を出す。
`npm run perf:compare` と同じ形の出力 (文書ごとの表) にし、`docs/development.md` の「組版の時間の比べ」の隣に使い方を書く。

見込み (0.6.0 の覚え書きの測った値から): 文の多い文書では、PDF の側は山の 1% 未満なので、流しても山はほとんど変わらない (山は組版の途中の木。T0 の側で下げる)。
画像の多い文書 (PDF が数百 MB) では、PDF の側が「PDF の大きさの 2 倍ほど」から「いちばん大きい画像 1 つ + 書体 + 辞書 + 64KB」になる。
ただし、いまは画像を描く前に全部埋め込むので、画像を初めて使う所で埋め込む形 (3.5 の 2 つ目) にしない限り、埋め込んだ画像は描く前に全部そろう。
先に書くのは埋め込んだ直後なので、持つのは 1 つずつになる (埋め込む → 書く → 除く、を画像ごとに繰り返す)。

### 3.9 作る段 (コミット) と大きさ

| コミット | 中身 | 大きさ (見込み) |
|---|---|---|
| P2-1 | 流す書き手 (`PdfStreamWriter`: 番号の順の切れ目まで先に書く・塊・3 つの書き出し先・止める・誤り)・足していく SHA-256 と、流すときの文書の ID・試験 | コード 250 行・試験 250 行 |
| P2-2 | `renderPdfPages` に入れる (先に書く所で `release`・ページの終わりで `drain`。流さないときは P1 の `writePdf` のまま)・JPEG と画像の先の埋め込み・試験 (流した PDF と流さない PDF の比べ) | コード 100 行・試験 200 行 |
| P2-3 | 口: `typesetToPdfStream`・器の版・`toPdfStream`・PDF/X・PDF/A の誤り・コマンドの一時のファイルへの流し書き・文書 (`docs/library.md`・`docs/cli.md`・CHANGELOG の日英) | コード 150 行・試験 150 行・文書 150 行 |
| P2-4 | `scripts/measure-memory.mjs` と測った値 (この覚え書きに書く)・`docs/development.md` (日英) | 道具 150 行・文書 50 行 |

合わせて、コード 500 行・試験 600 行・道具 150 行・文書 200 行ほど (0.6.0 の覚え書きの見積もりより小さいのは、書き方の写しを P1 に移したため)。1〜2 日。
3.5 の 2 つ目 (初めて使う所で埋め込む形) を選んだときは、もう 1 段 (コード 200 行・オブジェクトを中身で突き合わせる道具 200 行) と、全部の文書の確かめが増える。

## 4. どのコミットでも守ること

- 渡さないときの組版の結果と PDF は変えない (P1-1〜P2-4 のどれも)。`compare:base` で、全部の文書の PDF のバイト列が同じことを、P1-2・P2-2・P2-3 で確かめ、結果をコミットの文に書く。
- 組版の時間を変えない (`perf:compare`。P1-2・P2-2 で)。
- pdf-lib の中に手を入れる所は、`pdfLibPatches.ts` か `pdfWriter.ts` にだけ置き、前提 (使う部品・欄の名前) を読み込んだときに確かめる (いまの `assertPdfLibInternals` と同じ)。
  `pdfWriter.ts` が使う pdf-lib の部品 (`PDFHeader`・`PDFTrailer`・`PDFCrossRefStream`・`PDFObjectStream`・`PDFCrossRefSection`・`PDFTrailerDict`・`PDFInvalidObject`) は、どれも公開されている。

## 5. 利用者が決めること (推奨を最初に)

言葉: 「止める流れ」は、先に書けず最後まで持つ流れ (タグ付き PDF の、中に印を持つ Form と、pdf-lib に任せている α 付きの PNG) のこと。
「同じバイト列」は、ファイルの中身が 1 バイトも違わないこと。「同じオブジェクト」は、番号ごとのオブジェクトの中身は同じで、ファイルの中の並びと位置の数だけが違うこと。

1. **流した PDF と流さない PDF の同じさ** (タグ付き PDF の、SVG に字がある文書などで違いが出る)
   - (推奨) 止める流れが無い文書は同じバイト列、ある文書は同じオブジェクトとする。止める流れより大きい番号の流れも先に書く (メモリが下がる)
   - いつも同じバイト列にする。止める流れより大きい番号の流れは、先に書かずに持つ (その文書では、メモリがほとんど下がらない。タグ付き PDF は既定で付くので、SVG に字のある文書の多くが当たる)
   - いつも同じバイト列にし、流さないときも、流すときと同じ並び (止める流れを後ろに回す) で書く。流さない PDF が、止める流れのある文書で 1 度だけ変わる (オブジェクトは同じ)
2. **圧縮を pdf-lib の pako のままにするか** (オブジェクトの流れ・相互参照の流れ・`deflate` を渡さないときの流れ)
   - (推奨) 0.7.0 では pako のまま (PDF が前と同じバイト列。pako 1 は pdf-lib の中に残る)
   - 書き手が Kumiori の圧縮 (Node の zlib など) を使う。pako 1 への頼りが減るが、全部の文書の PDF のバイト列が 1 度変わる (中身は同じ)
3. **pdf-lib の版を止めるか** (P1 の書き手は、pdf-lib の部品の書き方と同じであることを前提にする)
   - (推奨) `package.json` の `^1.17.1` を `1.17.1` にする (新しい版は 2021 年から出ていないが、出たときに黙って変わらないように。上げるときは P1 の試験で確かめる)
   - `^1.17.1` のまま (P1 の試験が、版が変わったら落ちるので気付ける)
4. **流し書きの書き出し先の形**
   - (推奨) `WritableStream` と、塊を受ける関数の 2 つ。Node の `Writable` は `Writable.toWeb` で渡す (公開の型に Node の型を入れない)
   - Node の `Writable` も、じかに受ける (`write`・`drain`・`end` を見て見分ける。型に Node の型が入る)
5. **組版とのつなぎ (束 T0 との境目)**
   - (推奨) 0.7.0 では、いまの形 (先にたどってから描く) のまま。PDF は前と同じバイト列。T0 の側が、先のたどりのページを渡す (たどるための回を組む、か、描く回まで木を持つ)
   - 初めて使う所で埋め込む形にする (1 回のたどり。T0 の 1 回の流れとそのまま合う)。全部の文書の PDF が 1 度変わる (オブジェクトの中身は同じで、番号・並び・部分書体の印が変わる)。確かめの道具が要る
6. **PDF/X・PDF/A と流し書き**
   - (推奨) 使えない (何も書く前に `KumioriOptionError`)。コマンドは `--pdfx`・`--pdfa` のとき流さずに書く
   - 全体を作ってから書き出し先へ流す (使えるが、メモリは下がらない。info の診断で知らせる)
7. **コマンドの流し書き**
   - (推奨) 選択肢を足さずに、PDF (`--pdfx`・`--pdfa` のほか) はいつも流して書く。一時のファイルに書き、書き終えたら名前を替える
   - `--stream` を足し、付けたときだけ流す
   - コマンドは流さない (API だけ)
8. **上流の fontkit へ移る時期**
   - (推奨) 0.7.0 ではしない。書体の埋め込みを自前にするとき (0.8.0 以降) に一緒に移る。それまでに 3.0.x の直しの版と変更の記録を待つ
   - 0.7.0 に別の束として入れる (組版の結果が広く変わりうるので、確かめが大きい)
9. **0.8.0 以降に外す順** (1.5)
   - (推奨) 画像の埋め込み → 書体の埋め込みと fontkit の移り → フォームの欄。オブジェクトの形・描く命令・PDF を読む所は、困るまで pdf-lib のまま
   - 全部を外す (pdf-lib への頼りを無くす。5,000 行ほど。PDF を読む所の安全を自前で持つ)
   - pdf-lib を取り込んで (MIT)、中を直接直す (差し替えが要らなくなるが、2021 年の作りと pako 1 を持ち続ける)

## 6. 決めたこと (2026-11-23)

利用者が、5 の 9 つをすべて推奨の案で決めた。

1. 止める流れの無い文書は、流した PDF も流さない PDF と同じバイト列。止める流れのある文書は、同じオブジェクト (並びだけが違いうる)。
2. 圧縮は、0.7.0 では pdf-lib の pako のまま (画像の流れは、7 のとおり D-069 で改めた)。
3. pdf-lib の版は 1.17.1 に止める。
4. 書き出し先は、WritableStream と、塊を受ける関数 (Node は `Writable.toWeb` で渡す)。
5. 組版とのつなぎは、0.7.0 では先にたどってから描く形のまま (PDF は同じバイト列。組版の側が先のたどりのページを渡す)。
6. PDF/X・PDF/A では流せない (`KumioriOptionError`)。
7. コマンドは、いつも一時のファイルに流して書き、終わったら名前を替える。
8. 上流の fontkit への移りは、0.8.0 以降に書体の埋め込みと一緒に。
9. 0.8.0 以降に外す順は、画像の埋め込み → 書体の埋め込みと fontkit → フォームの欄。ほかは困るまで pdf-lib のまま。

## 7. 後で変えたこと (2026-11-23。PNG の埋め込みを速くする束 I1)

利用者の決め (D-069) で、6 の 2 (圧縮は pako のまま) を、画像の流れについて改めた。P1・P2 の作りに関わるのは、次のこと。

- 画像の流れは、埋め込むとき (`embedPngChecked`・`embedCmykImage`) に、もう圧縮の済んだ流れ (`PDFRawStream`。`context.stream` に圧縮したバイト列を渡す) にしてある。
  圧縮の関数は `src/imageDeflate.ts` の `imageDeflater` (選択肢の `deflate` → Node の zlib → `CompressionStream` → pako の順)。
  `PDFFlateStream` ではないので、`useDeflate` (差し替え 5) は画像の流れに当たらない。P1 の書き手が `deflate` を取り込むときも、画像の流れはそのまま書けばよい。
- pdf-lib に任せていた α 付きの PNG (16 ビット・色の表・tRNS・飛び越し) は、pdf-lib の展開 (`PngEmbedder.for`) で画素にするだけにして、
  `pdf.embedPng` (保存のときに埋め込む) は使わない。埋め込んですぐ番号と流れがそろうので、P2 の「止める流れ」から、pdf-lib に任せる α 付きの PNG が無くなる
  (残るのは、色つきの字形の JPEG (`pdf.embedJpg`。もともと先に埋め込める) と、タグ付き PDF の中に印を持つ Form)。
- 1.5 の表の (e) 画像の埋め込みの見積もりのうち、「pdf-lib に任せている PNG の形の展開と SMask」は、展開 (UPNG) だけが pdf-lib に残った。
- `design/pdf-writer.md` の 2.3 の比べ (`save` と自前の書き手が同じバイト列) は、画像の流れのバイト列が環境 (Node の zlib・ブラウザの `CompressionStream`) で違いうるので、
  同じ環境の中で比べる。

## 8. 束 P1 で作ったもの (2026-11-23)

`src/pdfWriter.ts` に、自前の書き手を作り、`pdfRenderer.ts` の `save` の 2 か所と `pdfImageEmbed.ts` の 1 か所を `writePdf` にした。
版の書き換え (先頭の 8 バイト) と `useDeflate` (差し替え 5) は消した。出る PDF は前と 1 バイトも違わない (2.3 の確かめ)。
設計で決めていなかったことは、次のように決めた (推奨の案で進めた)。

- **先に書く口 (`release`) は P1 に入れた。** 2.4 の表では P2-1 だったが、番号の順の切れ目まで書く数え方 (3.2) は書き手の中の数え方と分けられないので、
  P1 の `PdfWriter` に持たせた。`release(ref)` は、書いてよい流れを知らせ、番号の小さいほうから切れ目無く続く所までを、いま書いて `context.delete` で除く。
  待たせるのは、まだ書いてよいと知らされていない流れ・まだ中身の無い番号 (`nextRef` で取って後で入れるもの)・まとめないもの (暗号化の辞書・`PDFInvalidObject`) と、
  相互参照の表で書くときの流れでないもの全部。先に書いたバイト列は、P1 では `early` に持ち (書き出し先へ流すのは P2 の `drain`)、`finish` で 1 つの配列にまとめる。
  P2 は、この `early` を書き出し先へ渡す形 (`PdfStreamWriter`) を足せばよい。
  流れでないと見て進めた番号に、後で `assign` で流れが入ったときは、その流れだけが後ろに回る (保存の並びと違う。いまの Kumiori では起きない。P2 の試験で見張る)。
- **圧縮の関数を当てる所**: 書き手の前の手順の中で、`flush` の後、ページを足す・フォームの欄の見た目を作り直す前 (前の `useDeflate` と同じ所)。
  前は PDF/A の `addTrueTypeLength1` の前に当てていたが、それは書体のファイル (圧縮の済んだ流れ) の辞書に `Length1` を足すだけなので、順が入れ替わっても同じバイト列。
  先に書く流れには、書くときに同じ関数を当てる。
- **フォームの欄**: pdf-lib の `save` と同じく、`getForm` で作ったフォームの覚え (`formCache`。pdf-lib の中の欄) があれば `updateFieldAppearances` を呼ぶ。中の欄が無ければ `internal/patch-mismatch`。
- **save と比べる試験の口**: `PdfRenderOptions` の内の選択肢でなく、`pdfWriter.ts` の試験用の関数 `__setPdfWriterForTest` で `writePdf` を取り替える形にした
  (`pdfRenderer.ts` と `pdfImageEmbed.ts` の両方の書き出しが、選択肢を通さずに替わる)。試験 (`test/pdfWriter.test.ts`) が、前の書き方 (`save`・`useDeflate` の写し・版の書き換え) を持つ。
- **間をあける所**: pdf-lib の 50 個ごとの `waitForTick` を、止める合図か進み具合の呼び返しを渡した呼び出しのときだけ `pause` にした (渡さない呼び出しは間をあけない)。
- **数えた大きさと書いた大きさ**: 違えば `internal/patch-mismatch` (pdf-lib の部品の書き方が変わった)。
- **pdf-lib の版**: 6 の 3 のとおり、`package.json` を `1.17.1` に止めた。

## 9. 束 P2 で作ったもの (2026-11-23)

`typesetToPdfStream`・器の `typesetToPdfStream`・`TypesetResult.toPdfStream` と、コマンドの一時のファイルへの流し書きを作った。
書き手は P1 の `PdfWriter` に書き出し先 (3 つ目の引数 `PdfStreamTarget`) を足したもので、別のクラス (`PdfStreamWriter`) は作らなかった。
設計で決めていなかったこと・設計と変えたことは、次のように決めた (推奨の案で進めた)。

- **組版の側の口 (PageSink) は作らない。** 6 の 5 (先にたどってから描く形のまま) で、組版の側は、いまの `SheetSource` (収束した後のページを 1 枚ずつ作り、描いたら `release` で手放す) と
  `LowMemorySheets` のままで足りる。PDF の側の口は、いまの `PdfPageSource` の `paint` のまま (渡したページの描き手が `Promise` を返したら、待てる出どころは次のページの前に待つ)。
  `layoutEngine.ts` には触らない (束 T3 とぶつからない)。`design/resumable-flow.md` の 8 の口は、0.8.0 以降に「初めて使う所で埋め込む形」と一緒に作る。
- **先に書く流れは、一覧で知らせずに、ページの終わりに「いまある流れを全部」知らせる (`releaseAll`)。** 3.2 の案は、描き手が書き終えた所ごとに `release` を呼ぶ形だったが、
  流れを作る所が 20 か所ほどあり (Form XObject・模様・シェーディングの関数・色つきの字の手順・ICC など)、1 つでも漏れると、それより大きい番号の流れが全部最後まで待たされる。
  ページを描き終えた所では、描いたページまでの流れは、もう変わらない (後で辞書を書き足すのは、タグ付き PDF の中に印を持つ Form の `StructParents` だけ。`PdfTagger.markedForms` で除いて最後に書く)。
  まだ中身の無い番号 (書体の辞書・縦書きの書体・Type 3 の書体・注釈。どれも後で流れでないものが入る) は、最後に書くと決めて飛ばす (`defer`)。
  後で辞書を書き足す流れを見落とすと、先に書いたバイト列が流さない PDF と違うので、試験 (`test/pdfStream.test.ts` のバイトの比べ) と `compare:base` (コマンドは流して書く) が見つける。
  また、先に書いて除いた流れを後で引いたら投げる試験用の切り替え (`__setReleasedLookupCheckForTest`) で、流しの試験の全部の文書を通す。
- **画像は、埋め込むたびに書いて除く** (`embedImages` の `afterEmbed`)。JPEG は、`embedJpg` の後すぐ `embed()` を呼ぶ (`embedJpgNow`。新しい番号を取らないので、流さないときも同じ PDF)。
  pdf-lib の遅い埋め込みのまま残ると、その番号の流れが最後に回り、並びが変わるため。
- **止める流れの無い文書が同じバイト列になる理由**: ページの終わりごとに、それまでに作った流れを番号の順に書くので、ファイルの中の流れの並びは、保存のときの番号の順と同じ。
  最後に書くのは、流れでないもの (オブジェクトの流れにまとめる) と、最後に作る流れ (書体のファイル・ToUnicode・XMP・注釈とフォームの欄の見た目) で、どれも先に書いた流れより大きい番号。
  中に印を持つ Form がある文書は、その Form だけが後ろに回る (6 の 1 の「同じオブジェクト」。試験で、番号ごとの中身が同じことを確かめる)。
- **見出しは、最初の流れと一緒に書く。** 3.3 の「最初のページを描き終えてから」ではなく、最初の画像を埋め込んだ所で書くことがある。描く前に分かる誤りのうち、流して書くときに起きうるもの
  (`pdfua/requires-tagged`) は、画像を埋め込む前に確かめる (流さないときは、前と同じ所で同じ誤り)。`pdf/tagged-incompatible` は PDF/X-1a・X-3 だけなので、流すときには起きない。
- **文書の ID**: `DocumentIdStream` (`pdfStandard.ts`) が、先に書いたオブジェクトを 1 つずつハッシュに足し、最後の塊の印を書き換える。`finishDocumentId` と同じ ID
  (trailer の印はファイルの終わりの 2 つを使うので、先の塊に同じ字の並びがあっても同じ)。XMP の包みの中の印が先の塊にあれば誤り (書き換えられない)。
  足していく SHA-256 は、Node では crypto の `createHash`、ほかは自前 (`Sha256Js`。`sha256Js` もこの上に作り直した)。
- **書き出し先の口 (`src/pdfOutput.ts` の `PdfOutputPort`)**: 塊を順に渡し、待たせる書き出し先 (Promise・`WritableStream`) は、渡す順に繋いで、ページの終わりの `drain` で待つ。
  書き出し先の誤りは覚えておき、次に書くときに投げる (待たない出どころ (メモリ節約の組み直し) が、返した Promise を見なくても、誤りを見落とさない)。
  `WritableStream` は書くたびに `ready` と `write` を待つ (並ぶ塊は 1 つまで)。誤り・止める合図で終えたら `abort(理由)`、書き出し先の誤りなら `abort` せずにロックだけを放す。
- **最後の塊**: 最後に書く分 (書体のファイルなど) は、P1 と同じ数え方で 1 つの配列に作り、印を書き換えてから 64KB ずつ渡す。書体の多い文書では、ここが PDF の側のいちばん大きな配列になる。
- **コマンド**: 標準出力 (`-o -`) と、出力がシンボリックリンク (`-o /dev/stdout` も) か、ふつうのファイルでないものは、流さずに全体を作ってから書く (名前を替えると、リンクそのものや、
  開いたファイルの外の名前を置き換えるため)。前の出力の許可の印 (mode) は、一時のファイルに写してから名前を替える。出力が読むファイルでないかの確かめ (`checkOutputFiles`) は、名前を替える前にする。
- **作る段**: 3.9 の P2-1〜P2-3 は、書き手の試験 (P2-1) のほかは API を通して確かめるので、P2-1 (書き手・書き出し先の口・SHA-256・文書の ID) と、P2-2・P2-3 (描き手へのつなぎ・API・コマンド・文書) の 2 つのコミットにした。

### 9.1 測った値 (scripts/measure-memory.mjs。Node 22・4 CPU の機械)

PDF を書く間の生きている量は、PDF を書き始めた所と、書く間に 20 回ほど、片付けてから見た量の山。「外」は `arrayBuffers`。

| 文書 | ページ | PDF | 形 | ヒープの山 | PDF を書く間の生きているヒープ | 外の山 | PDF を書く間の外の山 (段 pdf) | RSS の山 | 時間 |
|---|---|---|---|---|---|---|---|---|---|
| 文だけ (11,200 節) | 1,600 | 2.2MB | 流さない / 流す | 1,132 / 1,109MB | 522 / 522MB | 78 / 77MB | 78 / 77MB | 1,455 / 1,450MB | 26.7 / 29.1 秒 |
| 同 (メモリ節約) | 1,600 | 2.2MB | 流さない / 流す | 1,082 / 1,085MB | 536 / 536MB | 78 / 77MB | 78 / 77MB | 1,598 / 1,912MB | 51.8 / 53.0 秒 |
| 画像 200 枚 | 200 | 196MB | 流さない / 流す | 68 / 66MB | 53 / 52MB | 793 / 780MB | 661 / 266MB | 1,176 / 961MB | 3.2 / 3.5 秒 |
| 同 (メモリ節約) | 200 | 196MB | 流さない / 流す | 70 / 69MB | 55 / 55MB | 942 / 793MB | 942 / 554MB | 1,186 / 996MB | 3.9 / 3.9 秒 |
| 対応仕様説明書 (HTML) | 147 | 1.7MB | 流さない / 流す | 398 / 559MB | 211 / 212MB | 198 / 200MB | — | 759 / 925MB | 30.6 / 29.5 秒 |
| 対応仕様説明書 (XSL-FO) | 100 | 1.1MB | 流さない / 流す | 419 / 457MB | 166 / 166MB | 176 / 175MB | — | 747 / 833MB | 15.0 / 14.5 秒 |
| CSS-Print | 142 | 4.4MB | 流さない / 流す | 626 / 370MB | 230 / 230MB | 199 / 195MB | — | 1,037 / 971MB | 21.1 / 20.6 秒 |

- 文の多い文書は、見込みどおり変わらない (生きているヒープが同じ)。ヒープの山・RSS の山の違いは、片付けの時機の揺れ (同じ形を 2 度測って、html-spec の流さない形で 414MB と 398MB、流す形で 581MB と 559MB)。
- 画像の多い文書は、PDF を書く間の外の山が 4 割ほどになる。全体の山 (約 780MB) は、組む前に画像を読み込む段 (resources・import) にあり、変わらない (道具が作った画像のバイト列 (196MB) を、道具が持ち続けることも入る)。
  画像を読み込む所の山は、画像の置き場 (`AssetStore`) が組む前に全部を読むことによる (3.4 の後の課題のまま)。
- 0.6.0 の覚え書きの「文だけの 1,600 ページで山 1,548MB」は、`typesetToPdf` の 20ms ごとの山。この測りでは 1,132MB (同じ道具ではないので、比べない)。

### 9.2 読み直し (4a) の後の直し (2026-11-23)

- 書き始める前の誤り (選択肢・PDF/X・PDF/A・前に止めた合図・書体の読み込み) でも、`WritableStream` を `abort(理由)` する (`pipeTo` の既定に合わせた)。
  書き出し先を確かめたら、すぐ口を作り (ロックする)、その後の誤りはどれも `streamTo` の中で受ける。書き出し先そのものの形の誤りでは触らない。
- `pdfx: null`・`pdfa: null` は、`typesetToPdf` と同じく無しとして通す。
- コマンド: 一時のファイルは最初に書く所で作り、書いている間だけ SIGINT・SIGTERM・SIGHUP の受け手を置く (一時のファイルを消してから、受け手を外して同じ合図で終わる)。
  同期で書き続けると受け手が動かないので、書き出し先の関数が 50ms ごとに `setImmediate` の Promise を返して間をあける (`--low-memory` では、待たせると塊がたまるので、間をあけない)。

## 10. 0.8.0 以降に送ったもの

`docs/BACKLOG.md` にも書いた。

- 画像・書体の埋め込みの置き換え (6 の 9 の順。画像の埋め込み → 書体の埋め込みと上流の fontkit (6 の 8) → フォームの欄)。
- 組版の側の口 (`design/resumable-flow.md` の 8。初めて使う所で埋め込む形) と、画像の置き場が組む前に全部を読む作りの見直し (9.1 の、画像の多い文書の山)。
- 文の多い文書のメモリの山 (9.1。山は組版の途中の木にあり、流しても変わらない)。組版の木を途中で手放す作りが要る。

### 9.3 読み直し (3B) の後の直し (2026-11-23。利用者の就寝中、おすすめで決めた (D-075))

- 読めなかったオブジェクト (`PDFInvalidObject`。PDF の画像の写しに入りうる) は、save でも流れと同じに番号の順にそのまま書くので、先に書く数え方でも、
  知らせを待たずに、いま書く (前は、そこで待って、後ろの流れが全部、最後まで先に書かれなかった)。`releaseAll` は、前になめた所の続きからなめる。
  先に書く 1 つのオブジェクトも、数えた大きさと書いた大きさを比べる。
- コマンド: 読み取り専用の前の出力は、名前を替えて置き換えずに、前のとおり直に書いて書けない誤りにする (おすすめの案。誤って上書きしないよう読み取り専用にした出力を黙って置き換えない)。
  合図を自分に送り直せない (Windows の SIGHUP) ときは、`process.exit(128 + 合図の番号)` で終わる。

### 9.4 合図で止めたときに一時のファイルが残る窓 (2026-11-23。利用者の就寝中、おすすめで決めた (D-075))

- 流せるかの確かめ (`streamTarget`) は、前の 1 度目の直しで、ファイルを作らず (ディレクトリの access の W_OK と名前の長さで) 見るようにしたが、
  ACL・短い NAME_MAX のファイルシステムなどで、作れるかと食い違った (API-69。読み直し 5)。いまは、実際に作って消し、その間も合図の受け手を置く
  (前は、作って消す間に受け手が無く、合図で終わると確かめのファイルが残った。全体の試験の重いときに 1 度だけ出た揺れは、試験がこのファイルを見つけて合図を送った形と合う)。
- 受け手は、書いている一時のファイルが無くなっても、次の回り (`setImmediate`) まで外さない (すぐ外すと、同期の処理の間に届いて、まだ受け手に渡っていない合図が落ち、合図で終わらなくなる)。
- 一時のファイルを作る前に、合図の受け手を置く (前は作った後に置いていて、その間に来た合図で残りえた)。

## 11. 画像の埋め込みを自前にした (2026-11-24。0.8.0)

利用者の決め (D-099) で、1.2 の (e) を 0.8.0 に入れた。ブラウザ・Web Worker で α 付きの PNG を PDF に入れる時間を縮める直し (OUT-111) と同じ束。

- 置き場: `src/imageEmbed.ts` (新しいファイル)。`pdfLibPatches.ts` の差し替え 3 (`PngEmbedder` の原型の上の部品 `streamEmbedder`・`embedNow`) と、
  PNG・JPEG の埋め込みの関数 (`embedPngChecked`・`embedPngAsIs`・`embedCmykImage`・`embedJpgNow`) を移し、pdf-lib の `embedJpg`・`embedPng`・`PngEmbedder`・
  `JpegEmbedder`・`PDFImage` を使わない形にした。埋め込んだ画像は `PdfImage` (`ref`・`width`・`height` だけ) で、描く側 (`pdfRenderer.ts`・`colorGlyphPdf.ts`) は
  `PDFImage` の代わりにこれを持つ。番号の取り方は pdf-lib と同じ (画像の番号を先に取り、SMask は後)。辞書の鍵と並びも同じ。
- JPEG (`embedJpeg`): SOF (ITU-T T.81 §B.2.2) から幅・高さ・精度・成分の数を読み、ファイルをそのまま DCTDecode の流れにする。辞書は pdf-lib の `JpegEmbedder` と同じ
  (CMYK は Decode [1 0 1 0 1 0 1 0])。pdf-lib との違いは、印の読み方を規格に合わせたこと: 詰め物の 0xFF・長さの無い印 (TEM・RST) を飛ばす、DAC (0xFFCC) を SOF と
  取り違えない、バイト列の途中を指す JPEG (`subarray`) を初めから読む (pdf-lib は `imageData.buffer` の頭から読んでいた)。
- PNG の展開 (`pixels.ts` の `decodePngForPdf`。非同期にした): どの形 (色の型 0・2・3・4・6、深さ 1〜16、tRNS、Adam7 の飛び越し) も自前で 8 ビットの RGB と α にする。
  値は pdf-lib の展開 (UPNG の `toRGBA8` と `embedPng` の分け方) と同じ (16 ビットは上位の 8 ビット、色の表に無い番号は黒、α が全部 255 なら α は無し)。
  UPNG の誤りは引き継がない: 1・2・4 ビットの飛び越しの PNG の走査線の大きさを少なく見積もって終わりの画素を落とす (画像の大きさによる)、
  2 つ目からのパスの最初の行の平均のフィルタを違う位置に当てる、16 ビットの灰の tRNS を違う位置の 2 バイトと比べる。これらに当たる PNG を含む文書は、絵が仕様どおりに変わる。
  動く PNG は、コマが 2 つ以上なら断り (pdf-lib も断っていた)、1 つなら IDAT の画像を入れる。壊れた画素のデータは、前と同じく「PNG: 画素のデータが壊れています」。
  UPNG の止まらない展開を避けるための前の確かめ (`pngDataComplete`) は要らなくなったので消した。
- 展開 (`imageDeflate.ts` の `inflateZlib`): Node は zlib (前と同じ)、Node でなく `DecompressionStream` があれば (ブラウザ・Web Worker) それ (出たバイト数が
  走査線の大きさに届いたら読むのを止める)、どちらも断ったら自前の展開 (`inflateFast`。壊れた所まで)。展開せずに入れる PNG の確かめ (`idatComplete`) も同じ関数にした。
- フィルタを戻す・RGB と α に分けるのは、行ごとに 1 度の走査にした。8 ビットの RGBA (画面の写しの形) は、行を 4 バイト境界の作業の行に写し、
  Sub・Up・Average を 1 画素 (32 ビットの数) ずつまとめて戻す (バイトをまたぐ桁の上がりを出さない足し算と平均)。
- 画素の圧縮 (`imageDeflater` の `CompressionStream` の道): Blob と Response を通さずに、書き手に 1 度に書き、読み手で集める (同じバイト列。1.5 倍ほど速い)。
- pdf-lib に残る画像まわり: なし (`PDFHexString` などのオブジェクトの形 (a) は使う)。`@pdf-lib/upng` は pdf-lib の依存として入るが、Kumiori は呼ばない。

### 11.1 測った値 (scripts/measure-png-embed.mjs。4 CPU の機械)

197 ページ・1600×1000 の 8 ビット RGBA の PNG 333 枚 (計 55MB) の試しの文書を、利用者と同じ流れ (`createTypesetter` → `typeset` → `toPdf({ title, date, onProgress })`) で組んだ。
秒。(a)〜(c) は画像ごとの処理を足した時間、(d) は toPdf から (a)〜(c) を引いたもの。

| 所 | | (a) 展開 | (b) フィルタを戻す・α を分ける | (c) 画素の圧縮 | (d) そのほか | toPdf | 最初の onProgress まで | 全体 |
|---|---|---|---|---|---|---|---|---|
| Worker (Chromium) | 前 | 12.14 | 7.84 | 17.56 | −1.22 | 36.33 | 40.01 | 41.05 |
| Worker (Chromium) | 後 | 3.46 | 5.69 | 10.28 | 0.96 | 20.39 | 24.89 | 25.71 |
| Node | 前 | 2.30 | 6.12 | 11.62 | 1.88 | 21.92 | 22.49 | 22.97 |
| Node | 後 | 1.82 | 4.64 | 11.28 | 0.98 | 18.72 | 19.61 | 20.15 |

(d) は、別に測った (a)〜(c) を toPdf から引いた見積もりなので、揺れて負にもなる (前の Worker)。組版 (typeset) は Node 1.0〜1.4 秒・Worker 4.7〜5.3 秒で、変わらない。
PDF は、前と後、Node と Worker のどれも同じバイト列 (同じ SHA-1)。リポジトリの文書と手元の見本の 270 文書 (`npm run compare:base`) も、どれも前と同じバイト列。

残った時間の大半は、(c) の画素の圧縮 (Worker の `CompressionStream`、Node の zlib。どちらも圧縮の強さ 6 で、Node と Worker で同じバイト列を出す)。
強さを下げる・画像ごとに別の Worker で圧縮するのは、PDF のバイト列が変わるか、Kumiori の外の作り (Worker の数) に関わるので、しない。
速さの要る利用者は、`toPdf` の `deflate` に速い圧縮の関数を渡せる (画像の画素にも使う)。

## 12. 文の多い文書のメモリの山を下げる (BACKLOG の P-01。設計の覚え書き 2026-11-24)

### 12.1 測って分かったこと (文だけの 1,600 ページ。`scripts/measure-memory.mjs --doc text:11200 --mode stream`。このコンテナ、Node 22)

- いま: ヒープの山 982MB・PDF を書く間の生きているヒープ 524MB・RSS の山 1,297MB・33.2 秒。
- 組み終えた所 (`endSheets` の初め) で片付けた後のヒープは 520MB。全部のページの組版の途中の木 (`PageBuild` の `root`・`abs`) を手放すと 107MB。
  **山の 410MB (8 割) は、全ページの組版の途中の木**で、残り (入力の木・スタイル・フォント・行分けのキャッシュ) は 107MB。
- 同じ全ページを領域の木 (`SheetArea`) にして持つと 548MB (組版の途中の木より大きい)。JSON にすると 786MB。
  中間の形にして持つのでは下がらない。下げるには、**確定したページを、組んでいる間に PDF の命令 (圧縮した中身の流れ。この文書で全部で 2.2MB) にして、木を手放す**しかない。

### 12.2 いまの作りで、組みながら手放せない理由

- PDF の側 (`renderPdfPages`) は、先に全部のページをたどって (scan) 使うフォント・画像・色つきの文字を集め、`fonts.all()` の順でフォントを埋め込み、画像を埋め込んでから、
  ページを描画する (paint)。フォントの資源の名前・部分フォントの印 (`subsetTag(埋め込んだ順)`)・オブジェクトの番号 (フォントと画像が先、ページの流れが後) は、全部のページを見てから決まる。
  そのため、ページを描画するには全部のページが組み終わっている必要があり、組み終えるまで全部の木を持つ (いまの 520MB)。
- フォント・画像の番号を後で決める (取っておく) こともできない (いくつ要るかが、組み終えるまで分からない)。
  **組みながら描画すると、PDF のバイト列 (オブジェクトの番号と並び・部分フォントの印・資源の名前) は、どうしても変わる** (ページの中身の命令・見た目は同じ)。
  (12.4 では、画像・色つきの文字の無い文書だけを組みながら描画し、そうした文書は、どの書き出しでもフォントを初めて使うページの前で埋め込む形にして、
  変わる文書を、2 ページ目から後で初めて使うフォントのある文書に減らした)
- 画像の埋め込み (展開・圧縮) と色つきの文字の用意は非同期で、組版は 1 つの page-sequence の中では同期 (Flow の再帰の中) なので、
  画像・色つきの文字の要るページは、組版が待てる所 (page-sequence の境目・組み終わり) まで描画できない。フォントの埋め込みは同期にできる (fontkit は同期)。

### 12.3 案 (利用者の決めを取りまとめ役に尋ねた。推奨を最初に)

1. (推奨。これで作った。下の 12.4) PDF の書き出しを「初めて使う所で埋め込む」形にし、組みながら確定したページを描画して手放す。
2. 流し書き (`typesetToPdfStream`・コマンド) だけ「初めて使う所で埋め込む」(流した PDF と流さない PDF のバイト列が違うようになる)。
3. PDF のバイト列を変えない: メモリ節約 (`lowMemory`) の組版で、page-sequence の中でもページごとに手放す (2 回組むので、時間は約 2 倍)。

利用者が 1 を選んだ (D-106。問 2 の Typesetter の扱いは、前の文書の組版のキャッシュがあるときは再利用して手放さない、無いときは手放す)。1 は、尋ねた後で、バイト列の変わる文書がずっと少ない形に詰め (12.4 の「PDF の側」)、取りまとめ役が 1 の範囲の中として承った。

### 12.4 作ったもの

**組版の側** (`layoutEngine.ts` の `PageEmitter`・`emitPages`・`emitOne`):

- `layoutSheets`・`layoutSheetsPaced` に渡す先 (`PageEmitter`。内部の口で、公開の API には出さない) を渡すと、1 段の page-sequence で次のページを作った所 (`mkPage`) で、
  前のページを確定したページとして、柱を組んで領域の木にして渡し、受けたら組版の途中の木を手放す (`releasePage`。マーカー・番号・マスターは残す。後ろのページの柱が引く)。
  page-sequence を組み終えたら、残りのページを渡す。`SheetSource.emitted` が渡したページの数で、`sheet`・`release` は、その後ろのページだけを作る。
- 渡せるのは、組み直しの 1 回目で、そのページまでの本文が、まだ置いていない参照先 (前向きのページ番号の参照・page-number-citation-last・物理的なページ番号・総ページ数) を
  引いていないとき (`host.cite` が、引いたページを `unsafeAt` にする)。柱を組む間に、まだ置いていない参照先か総ページ数を引いたら、そのページを渡さない。
  ページごとの脚注番号・段組・最後のページのマスター (last・only・rest) の page-sequence に来たら、そこから後ろは渡さない (ページの順を保つ)。
  索引・先頭から N ページで止める組版・組み直しの確認 (resumeCheck・遅く戻る試し) の文書と、前の文書の組版を再利用できるとき (Typesetter が `typeset` でキャッシュした文書) は、渡さない。
- 組み直しの 2 回目からの回は、1 回目に渡したページを組み直したもの (同じ値で組むので同じページ) を、渡さずに手放す。回の終わりの柱は、渡したページを飛ばし
  (渡すときに組んだ柱の警告を、柱の警告の初めに足す)、行番号の数えは、渡した最後のページの後から続ける (1 回目に、柱を組んでから断ったページがあれば、その後から)。
- 確認の切り替え (`emitProbe.keep`): 渡したページの組版の途中の木を手放さずに持ち、組み終えた所で、渡したときの領域の木と、組み終えたページから作り直した領域の木を、
  JSON で比べる (`test/pdfEmit.test.ts`。違えば、確定の決まりに漏れがある)。

**PDF の側** (`pdfRenderer.ts` の `PdfPageSource.layout`・`pageFonts`・`embedFontSync`):

- 画像 (背景の画像を含む)・色つきの文字の無い文書 (先のたどりで見つからない文書) は、フォントを、初めて使うページを描画する前に埋め込む
  (同じページで初めて使うフォントどうしは `fonts.all()` の順)。組みながら描画するかどうかに関わらず、どの書き出し (`typesetToPdf`・`typesetToPdfStream`・
  Typesetter の版・`toPdf`・`toPdfStream`・メモリ節約) でも同じにするので、`typesetToPdf` と `typeset` の後の `toPdf` と流し書きのバイト列は、いまのまま同じ。
  それ以外の文書 (画像・色つきの文字のある文書) は、いまのまま、描画する前に使うフォントを全部埋め込む。
- バイト列が変わるのは、画像・色つきの文字の無い文書のうち、2 ページ目から後で初めて使うフォントのある文書だけ (フォントの番号と部分フォントの印の並び。ページの中身・見た目は同じ)。
- 出どころが `layout` を持つと、先のたどりの前に、ページを描画する関数を渡して呼ぶ (出どころは組みながら確定したページを渡す)。描画する関数は同期で
  (組版は 1 つの page-sequence の中では待てない)、フォントの埋め込みも同期で作る (`embedFontSync`。pdf-lib の `embedFont` と同じ物・同じ番号の取り方)。
  画像・色つきの文字のあるページは断る (画像の埋め込みは非同期)。カラーフォントのある文書・PDF/X・PDF/A では、組みながら描画しない
  (`layout` を、描画する関数を渡さずに呼ぶ)。組み終えたら、残りのページを、いまのとおり先にたどってから描画する。
- 流し書きでは、描画したページの流れを、描画し終えた所で書き出し先へ書く (いまと同じ)。組版の間は書き出し先を待てないので、待たせる書き出し先 (`Promise`・`WritableStream`) では、
  圧縮した塊をためる (メモリ節約の組み直しと同じ)。組みながら描画する間は、PDF の進み具合を知らせず、組み終えた所で、描画したページの数を 1 度知らせる。

**API の側** (`api.ts`): `typesetToPdf`・`typesetToPdfStream` (関数と Typesetter の版) は、画像の格納先が空で、文書に背景の画像 (url の画像・グラデーション) が無く、
OS のフォント (`systemFonts`) を使わない文書で、組みながら描画する (画像のあるページが後ろにあると、そのページから後ろを組み終えてから描画することになり、
フォントと画像の番号の並びが、組み終えてから描画するとき (`toPdf`) と変わるため。OS のフォントは、組版の途中でカラーフォントを読みうるため)。
構造の木は、組む前に、入力の節の並びから作る。`TypesetResult.toPdfStream` は、組んだ結果が全部の領域の木を持つので、メモリは変わらない。


### 12.5 測った値 (`scripts/measure-memory.mjs`。このコンテナ、Node 22・4 CPU)

前は 875f85a (束 D の後)、後はこの変更。「組版の間の生きているヒープ」は、組み直しの回の 100 ページごとに片付けてから見た量の山 (この変更で道具に足した)。
「PDF を書く間」は 9.1 と同じ。時間は、組み始めから PDF を書き終えるまで (片付けの時間を含む)。

| 文書 | 形 | 組版の間の生きているヒープ | PDF を書く間の生きているヒープ | ヒープの山 | RSS の山 | 時間 |
|---|---|---|---|---|---|---|
| 文だけ (1,600 ページ・PDF 2.2MB) | `typesetToPdf` | 525 → 127MB | 523 → 121MB | 627 → 373MB | 1,054 → 564MB | 37.4 → 30.2 秒 |
| 同 | 流し書き | 525 → 126MB | 523 → 121MB | 617 → 358MB | 1,043 → 555MB | 37.5 → 28.1 秒 |
| 対応仕様説明書 (HTML。147 ページ。画像があるので組みながら描画しない) | `typesetToPdf` | 184 → 184MB | 209 → 211MB | 342 → 433MB | 735 → 796MB | 28.5 → 25.2 秒 |
| 同 | 流し書き | 184 → 184MB | 211 → 209MB | 352 → 331MB | 757 → 732MB | 27.5 → 26.6 秒 |
| 画像 200 枚 (PDF 196MB。組みながら描画しない) | `typesetToPdf` | 49 → 49MB | 53 → 53MB | 68 → 68MB | 1,155 → 1,160MB | 3.8 → 3.5 秒 |
| 同 | 流し書き | 49 → 49MB | 53 → 53MB | 68 → 67MB | 975 → 966MB | 3.7 → 3.8 秒 |

- 文だけの文書は、全部のページを組みながら描画し、生きているヒープは、ページの木の無い 107MB (12.1) に近くなった。時間が短くなったのは、組みながら描画したページの
  領域の木を 1 度だけ作るため (前は、先のたどりと描画で 2 度作っていた)。
- 対応仕様説明書と画像の多い文書は、組みながら描画しないので、生きている量は変わらない (ヒープの山・RSS の山・時間の違いは、片付けの時機と機械の揺れ)。
  画像のある文書の山を下げるのは P-05 (画像の格納先が組む前に全部を読む作りの見直し) と一緒に、画像を初めて使う所で埋め込む形を作るとき。
- `npm run perf:compare -- --base 875f85a --head .` (組版の `typeset` の CPU の時間。5 組) は、遅い文書なし (比 html-spec 0.961・fo-spec 1.019・gen:table 1.076・gen:rules 0.881・gen:para 0.985・gen:fonest 0.957)。
- `npm run compare:base -- --base 875f85a --head .` (270 文書。ah・css-print は既定のフォント) は、変わった文書 0・バイトも同じ 257・見た目は同じでバイトの違う文書 13
  (アンテナハウスのサンプル 12 と WeasyPrint の book-classical。2 ページ目から後で初めて使うフォントの番号と部分フォントの印が、後ろに回った。`test/intended-changes.json` に足した)。
  13 文書は、どのページも `pdftoppm -r 150` の画素が前とまったく同じ (前と後の PPM のバイト列を比べた)。

### 12.6 残したもの

- 画像・色つきの文字のある文書を組みながら描画すること。画像・色つきの文字の埋め込み (展開・圧縮) は非同期で、組版は 1 つの page-sequence の中では待てないので、
  いまは、そうした文書のメモリは下がらない (12.5 の対応仕様説明書・画像 200 枚の文書)。下げるには、画像を組む前に非同期で用意しておき (展開・圧縮。画像の格納先が
  組む前に全部を読むいまの作りに乗る)、組版の中では番号を取って書くだけにする形 (コード 300 行・試し 200 行ほど。用意した画像の圧縮したデータを書くまで持つので、
  画像の多い文書の山 (約 780MB) は、それだけでは下がらない) と、P-05 の、画像を初めて使う所で読み、埋め込んだら手放す作りを合わせる (合わせて 2〜3 日の見込み)。
- 前向きの参照 (目次など) のある文書の、参照のあるページから後ろ。組み直しの 2 回目からの回で、値の決まったページから渡す作りが要る (resumable-flow の 8.1 の (a))。
- 段組・最後のページのマスターの page-sequence (組み終えるまでページが決まらない)。
- Typesetter が前の文書の組版を再利用するとき (再利用するページは前の文書の木。再利用した後のページを渡す決まりが要る)。

## 13. 画像と色つきの文字のある文書のメモリ (束 E2。BACKLOG の P-01 の残りと P-05。設計の覚え書き 2026-11-25)

### 13.1 測って分かったこと (画像 200 枚の文書。`scripts/measure-memory.mjs --doc images`。前は 3fe6117)

- 外のバイト列の山は、読み込み (resources) の所で 787MB。うち 533MB は測る側が組む前から持つもの (渡した画像のファイル 216MB と、既定のフォントなど)。
  Kumiori が足すのは 254MB で、その大半は、画像の格納先 (`AssetStore`) が、渡されたファイルの中身を写して持つ分 (216MB)。
  画像のピクセルは、Node では持たない (PNG は、展開せずにそのまま入れるか、埋め込むときに 1 枚ずつ展開する)。
- ブラウザー (画面・Web Worker) では、読み込みのときに、どの画像も `createImageBitmap` (SVG は `<img>`) で画素にして、結果ごとに持つ。
  使う側の測りでは、197 ページの本の結果の見積もり 328MB の大半が、この画素。

### 13.2 案 (取りまとめ役に尋ねた。推奨を最初に。利用者が 3 つとも推奨 (A) を選んだ: D-111)

**PDF の側**

- (a) 画像を「用意」と「埋め込み」に分ける。用意 (非同期) は、PDF のオブジェクトを作らずに、画像の流れの中身を作る (PNG は、そのまま入れる形かを確かめるか、
  展開して RGB と α を圧縮する。JPEG は頭を読む。SVG は、図形にして、中の画像を用意し、`@font-face`・foreignObject を読む)。
  埋め込み (同期) は、用意したものを、番号を取って PDF に入れるだけ。
- (b) 埋め込みは、どの書き出しでも、画像を初めて使うページを描画する直前にする (フォントも、初めて使うページの前。12.4 の文だけの文書と同じ決まりを、
  画像のある文書に広げる)。組みながら描画するときは、組む前に用意しておく。組みながら描画しないとき (`typeset` の後の `toPdf` など) は、描画の前に用意する。
  番号の並びは、ページの順だけで決まるので、組みながら描画しても、しなくても、同じバイト列になる。組版の途中で増える画像 (背景のグラデーションを SVG にしたもの)
  は、同期で用意できるので、そのページで用意して埋め込む。
- (c) 画像のある文書の PDF は、どれもバイト列が 1 度変わる (オブジェクトの番号の並び。フォントと画像が、文書の初めでなく、初めて使うページの前に回る。見た目は同じ)。
- (d) 用意できない画像 (置く大きさで中身が変わるもの: `imageMaxDpi` で縮める JPEG、ブラウザーで PNG に直す GIF・BMP・WebP・TIFF、filter を画素で計算する SVG、
  `systemLanguage` のある SVG、PDF の画像 (ページを写すので、作るのが重い)) が 1 つでもある文書と、PDF/X・PDF/A は、いまのまま
  (組み終えてから、先に全部を埋め込む)。どの書き出しでも同じ決まりにする (画像の格納先にある画像で決める)。
- (e) P-05: 画像の格納先は、値で渡された中身 (`files` の `Uint8Array`・`ArrayBuffer`、`resolveResource` の返したもの) を写さずに、そのまま持つ (呼ぶ側も持っているので、
  Kumiori の分は 0 になる。結果の `memoryUsage()` の `images` にも数えない)。PDF だけを作るとき (`typesetToPdf`・`typesetToPdfStream`) は、用意し終えた画像の中身を、
  画像の格納先から手放す (いまは全部を埋め込み終えてから)。関数で渡されたファイルは、いまのとおり 1 度だけ読む
  (組版には画像の大きさが要るので、組む前に読む。読み直して 2 度読むことはしない)。
  - 別の案: 関数で渡されたファイルは、大きさを読んだら手放し、埋め込むときに読み直す (呼ぶ側が持たない形で渡せば Kumiori の分は 0 になるが、読みが 2 度になる)。
- (f) 色つきの文字 (カラーフォント): いまは、先に文書の全部をたどって、使う字形の画像 (CBDT・sbix・SVG の中の画像) を埋め込む。
  案: 色つきの文字の描き手を、文書の初めに作り (番号を取らない。初めて描く字で取る)、字形の画像は、初めて描く所で同期で埋め込む
  (そのまま入れられない PNG の圧縮は、同期の圧縮 (`deflate` の指定、無ければ pako) にする。Node と Worker で同じバイト列)。
  カラーフォントを使う文書の PDF のバイト列も 1 度変わる (字形の画像の圧縮の結果も変わることがある。見た目は同じ)。

**描画の側** (D-109・API-74)

- (g) `renderPage` を `Promise<void>` にする (推奨)。描画する前に、そのページの画像を、Typesetter 全体の画像のキャッシュから引き、無ければデコードして入れ
  (非同期)、そろってから同期で 1 度に描画する (Canvas が途中まで描かれた形で見えない)。読み込みのときには画素を作らず、大きさは画像の頭から読む。
  - 別の案: `renderPage` は同期のまま、読み込みのときに画素を作り (いまのとおり)、そのキャッシュを Typesetter 全体で 1 つにして中身ごとに分け合うだけにする
    (上限で捨てた画像は、描けなくなる (同期では作り直せない) ので、上限を置けない)。
- (h) キャッシュは Typesetter 全体で 1 つ (鍵は画像の中身)。上限は `createTypesetter({ imageCache: { maxBytes } })` (既定 256MB)。
  捨てる順は、使っている結果 (dispose していない結果) が無くなった画像を先に、残りは LRU。描画の途中の画像は捨てない (閉じた `ImageBitmap` を引かない)。
  Typesetter を使わない `typeset` の結果は、結果ごとのキャッシュ (同じ既定の上限) を持ち、`dispose` で手放す。
- (i) `Typesetter.memoryUsage()` の `caches` に数え、内訳の欄 `cacheDetail: { images, lines, pages, fontPrep }` を足す。`releaseCaches(kinds?)` の `kinds` は
  `{ images?, lines?, pages?, fontPrep? }` (引数なしは全部)。結果の `memoryUsage().images` からは、このキャッシュの分を外す。

### 13.3 作ったもの

**PDF の側** (`imageEmbed.ts`・`pdfRenderer.ts` の `lazyImages`・`colorGlyphPdf.ts`・`api.ts`):

- `imageEmbed.ts`: 埋め込みを、用意 (`preparePng`・`prepareJpeg`。PNG の確かめ・展開・圧縮をここでする。PDF のオブジェクトを作らない) と、
  埋め込み (`embedPrepared`。番号を取って流れを入れるだけ。同期) に分けた。`embedPngChecked`・`embedJpeg` は、この 2 つをつないだもの (番号の取り方は前と同じ)。
  そのまま入れる PNG の IDAT は、埋め込むときにつなぐ (用意した画像が、元のファイルの写しを持たない。中身は元のファイルの部分の配列)。
- `lazyImages`: 画像の格納先の画像を全部用意する (`prepareAll`。SVG を先に: 中の画像のファイルの中身を読むため)。ページを描画する直前に、そのページで初めて使う画像
  (画像の領域と背景の画像。`imageScanner` と同じ順) を埋め込み (`commit`)、埋め込んだ SVG の中の文字のフォントを埋め込む。同じ中身の画像は 1 つの XObject (embedImages と同じ)。
  使ったことの数え (`AssetStore` の `onUse`。コマンドの、使った画像の一覧) は、用意では数えず (`AssetStore.peek`)、埋め込むときに数える。
  組版の途中で足す背景のグラデーションの SVG (`@font-face`・foreignObject・中の画像の無いもの) は、待たずに用意する。
  - 用意できない画像 (`ok` が false): PDF の画像、`imageMaxDpi` の JPEG、ブラウザーで PNG に直してから入れる画像 (PNG・JPEG でないラスター画像と、埋め込めない PNG・JPEG)、
    `systemLanguage` のある SVG、filter を画素で計算する SVG (近似しても画素の計算の要る SVG)。
- `renderPdfPages`: PDF/X・PDF/A でなければ、まず `prepareAll` し、用意できない画像が無ければ、どの書き出しでも、フォントと画像を初めて使うページの直前で埋め込む。
  組みながら描画するときは、画像の用意できていないページ (組版の途中で足した、待たずに用意できない画像のあるページ) を断る (そのページから後ろは、組み終えてから用意して描画する)。
- 色つきの文字: 描き手 (`PdfColorGlyphs`) を、色つきの字を初めて描くページの直前で作り (`PdfColorGlyphs.lazy`。Type 3 書体の資源の番号を、そこで取る)、
  字形の画像は、先のたどりで集めて用意し (`imageCollector`・`prepareGlyphImages`)、初めて描く所で埋め込む (圧縮は前と同じ関数なので、字形の画像の中身は前と同じ)。
  組みながら描画するときは、組む前には使う字形が分からないので、画像のある色つきの字形 (CBDT・sbix・SVG の中の画像) のページを断る (COLR の字形・SVG の図形の字形は描画する)。
- `api.ts`: 組みながら描画するかを `renderPdfPages` が決めるので、`typesetToPdf`・`typesetToPdfStream` は、OS のフォントを使う文書のほかは、どれも渡す
  (前は画像・背景の画像のある文書を渡さなかった)。
- P-05: 画像の格納先は、渡された中身 (`files`・`resolveResource`) を写さずに持つ (`AssetStore.addBytes`)。PDF だけを作るとき (`releaseImageBytes`) は、用意し終えたラスター画像の中身を、
  格納先から手放す (呼ぶ側が持つ中身は、呼ぶ側が持ち続ける)。関数で渡されたファイルは、いまのとおり 1 度だけ読む (読み直さない)。

**描画の側** (`imageCache.ts`・`assets.ts`・`canvasRenderer.ts`・`api.ts`):

- `AssetStore` の `deferDecode` (api.ts の組んだ結果だけ。画面 (`main.ts`) は今のまま): ブラウザーの PNG・JPEG・GIF・WebP・BMP は、読み込みのときに 1 度デコードして
  読めるかと大きさ (EXIF の向きを当てた大きさ) を確かめ、すぐ閉じる (`ImageAsset.deferred`)。読めない画像の扱いと大きさは、前と同じ (頭から読むだけにすると、壊れた画像の知らせが出なくなり、
  EXIF の向きの読み違えで大きさが変わりうる)。読み込みのデコードの時間は前と同じで、描画するときに、もう 1 度デコードする。
- `ImageCache`: 鍵は画像の中身 (長さ・FNV-1a の 2 つの散らし値・種類)。`lease(持ち主, 画像)` で、そろえてから返し、`done` まで捨てない。上限を超えたら、持ち主の無い画像を古いものから、
  次に残りを古いものから捨てて `close()` する。`release(持ち主)` は持ち主を外すだけ (閉じない)。`clear()` は、引いていない画像を全部捨てる。
- `renderPage` は `Promise<void>`。`deferredImagesOf` (ページの画像の領域・背景の画像・SVG の中の外の画像のファイル) をキャッシュから引き、そろってから `renderSheetToCanvas` で
  同期で描画する (`CanvasRenderOptions.deferredImage`)。SVG の中の画像は、キャッシュの画像から読んだ画素を覚えない (キャッシュの画像は後で閉じることがある)。
- キャッシュは `createTypesetter` が 1 つ作る (`TypesetterOptions.imageCache.maxBytes`。既定 256MB)。関数の `typeset` などは、結果ごとに作り (`buildTypesetter` の privateImages)、
  `dispose` で全部捨てる。`Typesetter.memoryUsage()` に `cacheDetail` (`images`・`lines`・`pages`・`fontPrep`)、`releaseCaches(kinds?)` (`SharedLineMemo` の `clearLines`・`clearPages`)。

### 13.4 測った値

`scripts/measure-memory.mjs` (Node 22.23.5・4 CPU) と `scripts/measure-render-memory.mjs` (Chromium 158 の Web Worker) の前 (3fe6117) と後の値は、`docs/development.md` の
「メモリの山の測り」と「描画のメモリと時間の測り」の表にある。要点:

- 画像の多い文書 (PNG 200 枚): 外のバイト列の山 787 → 565MB、RSS の山 1,170 → 925MB (ストリームは 962 → 744MB)、時間 3.7 → 2.4 秒。下がったのは、主に画像をコピーしなくなったため。
- 画像の多い本 (197 ページ・α 付きの PNG 333 枚): `typesetToPdf` の RSS の山 537 → 485MB、時間 21.5 → 18.9 秒。ストリームでは、組む前に用意した画像を持つので、外のバイト列の山が 188 → 221MB に上がる
  (組版の途中の木は 56MB ほどで、もともと小さい)。
- 対応仕様説明書 (HTML): 先頭の目次 (前向きのページ番号の参照) で、2 ページ目から後ろは組み終えてから描画するので、変わらない (12.6 の残り)。
- 描画 (結果 2 件・全部のページ): Chromium の RSS の山 5,634 → 1,598MB (上限 64MB で 1,475MB)。全部のページの描画は 1.2 → 7.1 秒 (上限に収まらない画像をデコードし直す)。
- `npm run compare:base -- --base 3fe6117 --head .` (270 文書): 変わった文書 0・見た目は同じでバイトの違う文書 17 (対応仕様説明書 4・アンテナハウスのサンプル 9・examples の draw.io の図・
  『CSSページ組版入門』・WeasyPrint の book と report)。17 文書は、どのページも `pdftoppm -r 150` の画素が前とまったく同じ (前と後の PPM のバイト列を比べた)。`test/intended-changes.json` に足した。
- `npm run perf:compare -- --base 3fe6117 --head .` (組版の `typeset` の CPU の時間。5 組): 遅い文書なし (比 html-spec 0.960・fo-spec 0.970・gen:table 1.031・gen:rules 0.979・gen:para 0.884・gen:fonest 0.982)。

### 13.5 残したもの

- 組む前に用意した画像を、初めて使うページまで持つこと (13.4 の本のストリーム)。組版は page-sequence の中で待てないので、用意を組版と並べて進めるには、組版の途中で待てる所が要る。
- 置く大きさで中身が変わる画像・PDF の画像のある文書 (13.3 の `ok` が false の文書)。PDF の画像は、ページを写す所 (`pdfImageEmbed.ts`) を、用意と埋め込みに分ければ入れられる。
- ビットマップの色つきの字形のある字のページから後ろ (組み終えるまで、使う字形が分からない)。
- 前向きの参照のある文書の、参照のあるページから後ろ (12.6 のまま)。

## 14. フォントの埋め込みを自前にした (2026-11-26。0.9.0 の束 B。BACKLOG の P-04・台帳の PKG-72。決め D-099・D-115)

1.2 の (d) と、1.3 の差し替え 1・2・4 を、新しいモジュール `src/pdfFont.ts` にした。pdf-lib の `embedFont`・`PDFFont`・`CustomFontEmbedder`・
`CustomFontSubsetEmbedder`・`StandardFontEmbedder` (draw.io の字の幅の見積もり) を、本文の字には使わない。fontkit は @pdf-lib/fontkit 1.1.1 のまま (上流の fontkit 3 は次の束 C)。

- **`PdfFont`** (ドキュメントごとに作る): 作ったときに Type 0 のフォントの番号を 1 つ取り (`nextRef`。前の `embedFont` と同じ時)、fontkit でフォントを読む (前と同じく、
  組版のフォントとは別に、このフォントのためだけに読む)。字を符号にする `encodeText(text, features)`・`encodeGlyphs(ids, text)` (前の `memoEncode` の 2 つ。結果を覚える)、
  `glyphText`・`widthOfTextAtSize`・`heightAtSize`・`sizeAtHeight`、送りの表 `widthOfHex` (前の `pdfLibPatches.ts` のもの) を持つ。描画の側 (`pdfRenderer.ts`) は、
  前の `PDFFont`・`FeatureFont` と、pdf-lib の中の `embedder.font` を読む所 (3 か所) の代わりに、これを持つ。
- **埋め込む時**: 書き出しの前の `flushPdf(pdf)` (`embedPdfFonts` → `pdf.flush`)。前の pdf-lib の `flush` が `pdf.fonts` の順に埋め込んでいた所と同じ時・同じ順
  (フォームの欄の標準のフォント (Helvetica・ZapfDingbats) は、作るときに番号を取り、`flush` では番号を取らないので、前に埋めても番号は変わらない)。
  `pdfWriter.ts` の前の手順の 2 つの `flush` と、`pdfRenderer.ts` の縦書き・PDF/A の前の `flush` を、どれも `flushPdf` にした。
  埋め込んだ後に新しい字を符号にしたら、次の `flushPdf` で辞書を作り直す (pdf-lib の `modified` と同じ。前の `flush` で書いた辞書は、番号を残して書かれる)。
- **書くもの・番号の順・鍵の並び**: pdf-lib 1.17.1 の `CustomFontEmbedder` と同じ。フォントのファイル (`FontFile2`、CFF は `FontFile3` の `CIDFontType0C`) →
  フォントの記述子 → CIDFont (`CIDToGIDMap Identity`・`CIDSystemInfo (Adobe Identity 0)`・`W`) → ToUnicode の CMap の順に番号を取り、最後に Type 0 の辞書を
  作ったときの番号に入れる。部分フォントにしないフォントの名前は、前と同じく pdf-lib の文脈の乱数 (`addRandomSuffix`) で付ける。
  数は pdf-lib の `context.obj` で書く (`PDFNumber` の書き方と、小さい数の差し替え (差し替え 8) は前のまま)。圧縮は前と同じく pdf-lib の `flateStream` (pako) で、
  フォントのファイルと ToUnicode には `deflate` を当てない (前も当たっていなかった)。
- **3 つの埋め込み方** (前の分け方のまま): TrueType の部分フォント (fontkit の `createSubset`。符号は部分フォントの番号)、CFF の OpenType (CFF の表だけ。部分フォントは
  `cff.ts` の `subsetCff`。CID 方式の CFF は符号・W・ToUnicode を CID で書く)、部分フォントにしないもの (`subset: false`。W と ToUnicode は cmap の全部の字の字形)。
- **前と同じバイト列にするために写したもの**: 符号の 16 進は、TrueType は大文字 (pdf-lib の `toHexStringOfMinLength`)、CFF は小文字 (前の差し替え 2 の書き方)。
  ToUnicode は大文字。部分フォントの字形 0 (.notdef) は W・ToUnicode に入れない (pdf-lib は配列の −1 の位置に置いていた)。
  先頭が OTTO で CFF の表の無いフォント (CFF2) は、前と同じく CIDFontType2 とフォントのファイルの全体で入れる。
- **残した fontkit の差し替え**: TrueType の部分フォントの字形を 4 バイト境界にそろえる・読めない字形を空にする (`patchFontkitSubset`) と、部分フォントの書き出しの例外を
  Promise の拒否にする所 (`serializeSubset`。前は `CustomFontSubsetEmbedder.serializeFont` の差し替え) は、`pdfFont.ts` に移した。`pdfLibPatches.ts` には、ページの命令・
  ページの中身の流れの置き換え・小さい数の差し替え (6・7・8) が残る。
- **フォームの欄** (後の束 M): pdf-lib のフォームは `PDFFont` を受けるので、`PdfFont.forPdfLib()` が、`PDFFont` の原型の上に、符号・幅・高さをこのフォントで測る形を作って渡す
  (pdf-lib の `fonts` には入れないので、pdf-lib はこれを埋め込まない)。標準のフォント (Helvetica・ZapfDingbats) の欄の見た目は、まだ pdf-lib の `embedFont`。
- **標準のフォントの字の幅**: draw.io の図の字の幅の見積もり (`drawio/drawioText.ts`) が使っていた `StandardFontEmbedder` の代わりに、`src/standardFontWidths.ts` に
  Helvetica・Helvetica-Bold の WinAnsiEncoding の字の送りの表を持つ (pdf-lib の値と同じことを `test/standardFontWidths.test.ts` が確かめる。AFM の配布条件による変更の記載は、
  ファイルの先頭と `THIRD_PARTY_NOTICES.md` の 1.3)。
- **確かめ**: `test/pdfWriter.test.ts` (前の書き方の `save` と比べる。pdf-lib の `flush` の前にフォントを埋め込むようにした) と `npm test` が通る。
  `npm run compare:base -- --base e0ec856 --head .` の 270 文書の結果は、下の 14.1。

### 14.1 確かめた結果

- `npm run compare:base -- --base e0ec856 --head .` (リポジトリの文書と、手元の見本 (アンテナハウスのサンプル FO 集・『CSSページ組版入門』第 4 版・WeasyPrint の見本)。MS のフォントと特色の値で組む):
  **270 文書のどれも、前と同じバイト列** (変わった文書 0・見た目は同じでバイトの違う文書 0)。CFF の OpenType の部分フォントは『CSSページ組版入門』(源ノ角ゴシック・源ノ明朝の日本語版)、
  TrueType の部分フォントと縦書きの書体は、ほかの文書が通る。
- 部分フォントにしない埋め込み (`subset: false`) は、270 文書が使わないので、`test/pdfFont.test.ts` で pdf-lib の `CustomFontEmbedder` (前と同じく合字の字を元の字にする差し替えを当てたもの) と
  バイト列を比べた (TrueType の部分フォントも)。
- `npm test`: 6,599 件が通る (この時の 1 件の失敗は、同じ時に書いていた別の直し (OUT-17) の試験)。
- `npm run perf:compare -- --base e0ec856 --head eb59a42` (組版の CPU の時間。5 組): 遅い文書なし (比 html-spec 0.983・fo-spec 0.975・gen:table 0.955・gen:rules 1.053・gen:para 1.046・gen:fonest 1.043)。
- PDF を書く時間とメモリ (`scripts/measure-memory.mjs` を、前 (e0ec856) と後 (eb59a42) の作業の場所で。このコンテナ、Node 22): 時間 (組み始めから PDF を書き終えるまで) は
  html-spec 22.7→22.9 秒・fo-spec 9.8→10.5 秒・css-print 19.7→19.5 秒・text 12.9→12.4 秒 (typesetToPdf。流す形も同じほど)。PDF を書く間の生きているヒープの山は
  どの文書も同じ (html-spec 210.5→210.4MB・fo-spec 167.5→167.5MB・css-print 231.8→232.8MB・text 92.1→92.1MB)。ヒープの山は片付けの時機で揺れ、
  text は前 213〜265MB・後 215〜260MB (3 回ずつ) で、違いは揺れの中。

## 15. 上流の fontkit 3 へ移った (2026-11-26。0.9.0 の束 C。BACKLOG の P-04・台帳の PKG-72。決め D-099・D-115)

@pdf-lib/fontkit 1.1.1 を、上流の fontkit 3.0.0 (npm で 3.0.0 が最新。直しの版は無い) に替えた。取りかかる前に、GitHub のリリースの説明と変更の記録を読んだ:
主な版をまたぐ変更は、2.0.0 の `Buffer` → `Uint8Array`・部分フォントの書き出しが流れでなく `subset.encode()` (バイト列を返す)・`open` が Promise、
3.0.0 の ES モジュールだけ (Node 向けとブラウザ向けの 2 つの配布物。既定の書き出しが無い)・Node 22 以上・字の並べ方の直し (ミャンマー文字の整形・
HarfBuzz と同じ記号の位置・結合文字の並べ替え・Lookup が同じ字形に当たり直さない・USE の直しなど)。hflex の直しは次の版 (未公開) で、3.0.0 には無い。

### 15.1 読み込みと型

- `import * as fontkit from 'fontkit'` (既定の書き出しが無い)。Node は `dist/node` (zlib で Brotli・Deflate を展開)、ブラウザ向けのビルド (Vite) は `dist/browser` (brotli・fflate) を読む。
  ライブラリのビルド (`vite.lib.config.ts`) は、`fontkit` と `fontkit/` で始まるものを取り込まない (前は `@pdf-lib/` で外していた)。Node の下限 22.12 は fontkit の Node 22 以上に入る。
- fontkit は型の宣言を持たないので、使う所だけを `src/fontkitTypes.ts` (書体・字形の型) と `src/fontkit.d.ts` (`declare module 'fontkit'` と `fontkit/shapers/IndicShaper`) に書いた。
  配る型の宣言は `fontkitTypes` を参照し、'fontkit' を参照しない (fontkit の型の無い利用者の環境で、`skipLibCheck: false` でも読める。`test/package.test.ts`)。
- 部分フォントの書き出し (`pdfFont.ts` の `serializeSubset`) は `subset.encode()` を呼び、例外は Promise の拒否にする。字形の 4 バイトのそろえと、読めない字形を空にする差し替え
  (`patchFontkitSubset`) は残る (3.0.0 の `TTFSubset._addGlyph` も、字形をそろえず、元のフォントの loca の形で書く)。空の字形・詰め物は `Uint8Array` で作る。
- 3.0.0 の部分フォントは、loca の形を元のフォントのまま書く (1.x は short)。字形の輪郭・送り・hmtx は前と同じ (fontTools で表ごとに比べた)。そのため、TrueType の部分フォントを
  埋め込む PDF のほとんどは、見た目が同じでバイトが変わる。
- 3.0 は、同じ字形の番号でも、字ごとに別の字形の物を返す (1.x は字形の番号ごとに 1 つの物で、最初に作ったときの字を覚えていた)。`pdfFont.ts` の ToUnicode は、
  その字形を最初に使ったときの字にする (後の物で上書きしない。空白と ZWJ・ZWNJ が同じ字形のフォント (MS 明朝など) で、空白が ZWJ にならない)。
- 3.0 の `ascent`・`descent` は、OS/2 の `USE_TYPO_METRICS` の印があれば typo の値を返す (1.x は hhea)。`fontManager.ts` の説明 (「USE_TYPO_METRICS の書体では typo の値と同じ。Chromium が使う値」) に合う。

### 15.2 補いを 1 つずつ確かめた結果

補いを外せる仕掛け (一時的。コミットしていない) で 1 つずつ外し、試験 (`indicScripts`・`complexScripts`・`seaScripts`・`rtlScripts` ほか) と、
試験と説明書から集めた 17 の用字の語を、手元の 19 のフォントで組んだ 814 語の HarfBuzz (uharfbuzz 0.57) との照合 (字形の番号と位置) で、結果が変わらないことを確かめた。
最後の形で 788 語が HarfBuzz と同じ。違う 26 語は、ベンガル文字の語の全体を 1 度に渡したときの語の途中の語頭の形 (24 語。組版は字の単位ごとに渡し、語の途中の単位に印を付けるので、
組んだ結果では起きない。下の 9) と、ミャンマー文字の 2 語の記号の横の位置 (11〜18 単位。字形は同じ)。

| 補い | 3.0 で | どうした |
|---|---|---|
| `fontkitShaping.ts` の 1 (音節に分ける処理の regeneratorRuntime) | 変換していないジェネレータになり、落ちない | 外した |
| 2・2' (タイ文字・ラオ文字の SARA AM) | ThaiShaper が分けて並べ替える | 外した |
| 3 (記号を選んで飛ばす指定)・4 (前の文脈の並びの順) | 直っている (4 は、補いを当てると 2 重に逆になり、Tinos のヘブライ文字の記号の位置が崩れた) | 外した。3.0 は、どの用字にも当てる (CSS-27 の (10) の「補いの広げ」は、これで済んだ) |
| 5 (字形の「表す字」) | 字ごとに字形の物を作る | 外した |
| 6 (位置の無い記号の規則)・7・8 (汎用の整形の音節に入らない字形・レフ)・10 (字形を消す規則)・11 (字形を増やす規則)・12 (読めない Lookup) | 直っている | 外した (12 は、GSUB の種類 8 を読んで当てるので、モンゴル文字の字形が HarfBuzz と同じになった) |
| 13 (ミャンマー文字の並べ替えと機能) | MyanmarShaper がある (補いを当てると 2 重に並べ替える) | 外した |
| 15 (アラビア文字・ヘブライ文字の結合文字の順) | HarfBuzz と同じく並べ替える | 外した (`arabicMarks.ts`・`hebrewMarks.ts` を消した) |
| 9 (ベンガル文字の語の途中の印)・14 (クメール文字の clig) | 組版の側の決め・呼ぶ側の指定の扱い | 残した (fontkitShaping.ts の 1・2) |
| (新) シンハラ文字の設定 | 3.0 は、シンハラ文字をインド系の整形に回すが、設定の表にシンハラ文字が無く、レパヤ (ラ + アル・ラクナ + ZWJ) がレフにならない | HarfBuzz の設定 (ヴィラーマ U+0DCA・レフは明示の形・基底の字の後ろ) を `IndicShaper.planFeatures` の後に当てる (fontkitShaping.ts の 3)。51 語とも HarfBuzz と同じ |
| `fontkitEmptyGlyph.ts` (輪郭の無い字形の外枠) | `_getCBox` が直っている | 外した (ファイルを消した) |
| `fontManager.ts` の異体字の並びの引き方 | `getVariationSelector` が直っている | 外した (表の読み直しは、引くたびに 0.03ms ほど) |
| `fontkitCffFlex.ts` の 1 (hflex・hflex1) | 直っていない (直しは次の版) | 残した |
| `fontkitCffFlex.ts` の 2 (FDSelect の範囲) | 二分探索が直っている | 外した |
| COLR の版 1 の読み (`colorGlyph.ts`)・ビットマップだけの色つきのフォント | 版 0 だけ・輪郭の表が無ければ null | 残した |
| WOFF2 の Brotli の展開 (`webFont.ts`) | `_decompress` がある | そのまま使う |

3.0.0 の新しい誤り: CFF の字形の算術の命令 (`sub`・`div`・`neg`・`put` など。`and` を先に実行しない字形) で、`switch` の中の `let` の一時的な死角のため
「Cannot access 'a' before initialization」の例外になる。1.x からある引数の順の誤り (sub・div・put・ifelse・exch・index・roll) と、seac の重ねる字を描かない誤り (台帳の OUT-23 の (1)(2)) と一緒に、
`fontkitCffFlex.ts` で、これらの命令を実行した字形は自前の読み (`psCff.ts`) の輪郭を返す (fontkit の読みが例外でも)。PDF の字は、字形の命令のバイト列を写すので変わらない。

### 15.3 文書と一緒に渡すフォントの幅 (台帳の NC-32 の (2))

XSL-FO の `files`・画面で読み込むフォントの登録 (`fontLoader.ts` の `splitFontFile`) は、傾きだけを渡し、幅と nameID 16 を見ていなかったので、Arial Narrow が
別のファミリー「Arial Narrow」になり、`font-stretch` で選べなかった。公開の API の `fonts` (api.ts) と同じく、幅の違うフォントを nameID 16 のファミリーの幅の違うフォントとして登録し、
nameID 1 の名前を、そのフォントだけを指す別名にした (`UserFont.width`・`alias`)。NC-32 の (1) (既定の総称のフォントに斜体・幅の狭いフォントが無い) は、取りまとめ役に尋ねた。

### 15.4 確かめた結果

- `npm run compare:base -- --base 8c99e21 --head .` (外の見本を含む 270 文書。MS のフォントと特色の値で組む): 変わった文書 6 (8 ページ)、見た目は同じでバイトの違う文書 264。
  - バイトの違いは、TrueType の部分フォントの loca の形と head (fontTools で表ごとに比べた。字形の輪郭・送り・hmtx は同じ)。
  - 対応仕様説明書 (日英の HTML・XSL-FO) のモンゴル文字の見本のページ (HTML 59・61 ページ、XSL-FO 42・45 ページ): 1 語の字形 (GSUB の種類 8 を 3.0 が当てる。35 語とも HarfBuzz と同じ)。
    エリアツリーのフィンガープリントも、この 4 文書と、モンゴル文字の見本 (lang-mongolian) の 4 つだけが変わった。
  - アンテナハウスの language-1 の 3 ページ (ウルドゥー語の 4 語の、ئ の上のハムザの位置。Times New Roman。前は 4 語とも HarfBuzz と違い、後は 35 語とも同じ) と
    5 ページ (ラオ文字の字の無い Times New Roman で、SARA AM を 2 つの字形に分けない。豆腐が 2 つ減る。HarfBuzz は分ける。字のある Noto Sans Lao では 26 語とも HarfBuzz と同じ)。
  - WeasyPrint の report の 8 ページ (`diagonal-fractions` の「421/42」が分数の字形になる。HarfBuzz と同じ。前は frac が当たらなかった)。
  - 途中で見つけて直したもの: 3.0 は同じ字形でも字ごとに別の物を返すので、ToUnicode に後の字を書いていた (アンテナハウスの見本で、空白が ZWJ・ZWNJ として取り出された)。
    最初の空でない字にした (1.x と同じ。15.1)。
- `npm run perf:compare -- --base 8c99e21 --head aabdc7f` (組版の CPU の時間。5 組): 遅い文書なし (比 html-spec 1.013・fo-spec 0.913・gen:table 0.951・gen:rules 0.990・gen:para 0.955・gen:fonest 1.073)。
- `npm test` (6,605 件)・`npm run e2e`・`npm run ci:local -- --worktree` (node-min のほか) が通った (結果は束 C の報告)。

## 16. フォームの欄と、PDF のオブジェクトの形・描画の命令を自前にした (2026-11-26。0.9.0 の束 M1。台帳の PKG-72。決め D-099・D-115・D-125・D-134)

D-125 (書き出す PDF に pdf-lib を使わず、pdf-lib は PDF を読む所だけに残す) を、D-134 (先にフォームの欄を pdf-lib のオブジェクトの層の上で自前にし、
続けてオブジェクトの形と命令を自前の型に替える) の順で行った。どの段も、前と同じ PDF のバイト列を保ち、圧縮の関数を替える段だけを分けた。

### 16.1 段 1: フォームの欄 (6a288b3)

- `src/pdfForm.ts`: pdf-lib 1.17.1 の `PDFForm`・`PDFAcroForm`・欄の型 (テキスト・チェックボックス・ラジオボタン・リストボックス・コンボボックス・ボタン)・
  `PDFWidgetAnnotation`・既定の見た目の作り方 (`appearances.ts`・`layout.ts` の文字の大きさの自動の決め方・1 行と複数行の分け方・文字の位置)・
  `StandardFontEmbedder` (Helvetica・ZapfDingbats。WinAnsiEncoding) と同じ順と番号の取り方で、AcroForm・欄の辞書・欄の注釈・見た目のストリームを直に書く。
  保存の前の見た目の作り直し (pdf-lib の `updateFieldAppearances`。欄の木の順、汚れた欄だけ、既定の Helvetica を埋める所も) も写した。
- `src/standardFontWidths.ts`: Helvetica の字の送り (符号ごと)・カーニングの対 (1,220。字形の名前で引く @pdf-lib/standard-fonts のデータから作った)・
  ZapfDingbats のチェックの印の 5 つの字の送りと、FontBBox・上の高さ・下の深さ。
- `test/pdfForm.test.ts`: 同じ欄を pdf-lib のフォームと `PdfForm` で作り、同じバイト列であることを確かめる (欄の種類ごと・埋め込むフォント・作れない欄の例外)。
- 写すときに見つけた pdf-lib の振る舞い (前と同じにした): コンボボックスの `select('')` は、空の文字列を「選択肢の外の値」と見ず、編集できるようにしない
  (`find` の偽の値)。

### 16.2 段 2: オブジェクトの形・描画の命令・文書とページ (913cdef)

- 新しいモジュール:
  - `src/pdfObjects.ts`: PDFName (#XX と名前のプール)・PDFNumber (`numberToString`。指数の形にしない。小さい数・有限でない数の抑え (前の差し替え 8) を `of` に入れた)・
    PDFString・PDFHexString・PDFBool・PDFNull・PDFRef (プール)・PDFArray・PDFDict・PDFStream・PDFRawStream・PDFFlateStream・PDFContentStream・PDFInvalidObject・
    PDFOperator・PDFContext (番号の取り方・`addRandomSuffix` の乱数・`obj`・`flateStream`・`formXObject` ほか)。名前とメソッドは pdf-lib と同じにして、
    使う所の書き換えを読み込みだけにした。`lookup` の型の誤りは `internal/pdf-object-type`。
  - `src/pdfOperators.ts`: 描画の命令を作る関数と色。
  - `src/pdfDocument.ts`: PDFDocument (作るときの情報の辞書の項目の順)・ページの木・ページ (正規化で足す Font・XObject・ExtGState・Annots の順)・catalog。
    ページの命令の並び (`operators`) と、描き終えたページの中身を圧縮したバイト列にする所 (`seal`) を、ページの型に入れた (前の差し替え 6・7)。
  - `src/pdfFileParts.ts`: 見出し・相互参照の表と流れ・オブジェクトの流れ・trailer。
  - `src/pdfImport.ts`: PDF を貼る画像で、pdf-lib が読んだオブジェクトを書き出す文書の型へ写す境。pdf-lib の `PDFObjectCopier` と同じ順
    (参照は番号を先に取ってから指す先を写す・辞書は鍵の順・ページは受け継ぐ項目を足して Parent を消す)。`pdfStreamGuard.ts` の `copierWith` の替える口
    (MCID を外した流れ・CIDSet を外した記述子) は、写す前の口 (`stream`・`dict`) にした。
- `src/pdfLibPatches.ts` を消した。残っていた 3 つ (6・7・8) は上の型の中に入った。差し替えの前提の確かめ (`assertPdfLibInternals`) も要らなくなった。
- 試験: `test/pdfLibOracle.ts` が、自前の文書を pdf-lib のオブジェクトに写し、pdf-lib の書き手 (PDFStreamWriter・PDFWriter) で書く。`test/pdfWriter.test.ts` は、
  組んだ文書 (PDF/X・PDF/A・タグ付き・PDF/UA・圧縮の関数・縦書き・SVG・画像・PDF の画像・リンク・しおり・フォームの欄・添付) と直に作った文書を、
  自前の書き手 (流し書き・オブジェクトの流れの有り無し・壊れたオブジェクトを含む) と pdf-lib の書き手で書いて比べる。

### 16.3 段 3: 既定の圧縮を pako 3 に (db763a9)

- `src/pdfDeflate.ts` を、pdf-lib の文脈の `flateStream` (pdf-lib の中の pako 1) から、直下の依存の pako 3 の `deflate` にした (同じ度合いの Node の zlib と同じバイト列。
  pako 1 とは違う)。貼った PDF の図の、構造の印を外して詰め直すストリーム (`pdfImageEmbed.ts` の `withoutStructKeys`) も、読み手の pdf-lib の `flateStream` をやめた。
- 書き出す PDF は pako 1 を使わない。**pako 1 は依存に残る**: PDF を読む pdf-lib (`PDFParser` の展開と、pdf-lib の中の圧縮)・@pdf-lib/standard-fonts
  (pdf-lib の依存)・@pdf-lib/upng・utif が `^1.0.11` を読むため (ブラウザー向けの配布物では 1 つにまとめる。`vite.config.ts` の寄せ)。pdf-lib を読む所から外すまでは外せない。
- `test/pdfLibOracle.ts` の `useOwnDeflateInPdfLib` が、比べる側の pdf-lib の圧縮も pdfDeflate にそろえる。

### 16.4 pdf-lib に残る所

PDF を読む所だけ: `pdfImage.ts` (貼る PDF の読み込み)・`pdfStreamGuard.ts` (流れの展開の上限)・`pdfContentStreams.ts`・`pdfImageEmbed.ts` の読む側・
`pdfxVerify.ts`・`pdfaVerify.ts` (出来た PDF を読み直す確かめ) と、読んだオブジェクトを写す境の `pdfImport.ts`。`standardFontWidths.ts` は、注釈で pdf-lib の名前を挙げるだけ。

### 16.5 確かめた結果

- `npm run compare:base -- --base a347d59 --head .` (リポジトリの文書と、手元の見本 (アンテナハウスのサンプル FO 集・『CSSページ組版入門』第 4 版・WeasyPrint の見本) の 270 文書。
  MS のフォントと特色の値で組む):
  - 段 1 の後・段 2 の後: **270 文書のどれも、前と同じバイト列** (変わった文書 0・見た目は同じでバイトの違う文書 0)。
  - 段 3 の後: 変わった文書 0、見た目は同じでバイトの違う文書 270 (ページ数・字・絵の画素は同じ)。270 文書の PDF を前と後で読み、オブジェクトごとに、ストリームは圧縮を解いて
    比べると、違いは 0 (Length のほか)。`test/intended-changes.json` に、全部の文書の `kind: "bytes"` の項を足した。
- `npm test`: 6,612 件が通る (どの段も)。
- `npm run perf:compare -- --base a347d59 --head .` (組版の CPU の時間。5 組): 遅い文書なし (比 html-spec 1.028・fo-spec 1.011・gen:table 1.036・gen:rules 0.986・gen:para 1.095・gen:fonest 1.021。
  gen:para は 170ms ほどの文書で、組ごとの比が 0.76〜1.20 と揺れる)。
- PDF を書く時間とメモリ (`scripts/measure-memory.mjs --mode pdf --mode stream` を、前 (a347d59) と後 (段 3 の後) の作業の場所で。このコンテナ、Node 22):
  時間 (組み始めから PDF を書き終えるまで。typesetToPdf) は html-spec 24.9→24.1 秒・fo-spec 10.5→11.2 秒・css-print 20.2→21.6 秒・text 13.7→13.3 秒 (流す形は 25.3→24.5・11.0→10.8・20.6→20.1・14.2→12.9 秒)。
  PDF を書く間の生きているヒープの山はどの文書も同じ (typesetToPdf で html-spec 202.6→202.8MB・fo-spec 160.8→161.2MB・css-print 227.6→227.8MB・text 87.0→87.1MB。流す形も 0.4MB の中)。
  PDF を書く間の生きている外のバイト列も同じ (65.6→66.2・57.8→58.4・75.3→75.4・29.4→29.4MB)。ヒープの山・外のバイト列の山は片付けの時機で揺れる (css-print の外のバイト列の山 94.7→112.2MB は、生きている量が同じなので揺れ)。

## 17. 組みながら描画する残り (2026-11-26。0.9.0 の束 D。12.6・13.5 の残り。台帳の OUT-115・OUT-121。決め D-106・D-135)

### 17.1 前向きの参照のある文書 (resumable-flow の 8.1 の (a) を広げたもの)

- **渡す決まり** (`layoutEngine.ts` の `tryEmit`・`noteEmitCite`・`emitSettledAt`): どの回でも、組み終えたページを、文書の初めからの番号の順に並べ (`EmitState.queue`)、
  まだ渡していない最初のページ (done) から m までが「閉じた」ら、前から渡す。閉じるのは、done〜m のページの本文が引いたページ番号の参照 (最初のページの参照) が、
  どれも「引いた値 = この回の参照先の値」(組み直しの 1 回目に置き済みの参照先を引くときと同じ求め方) で、参照先が m までの、組み終えたページにあるとき。
  - 理由: 次の回は、この回の参照先の値で引くので、m までのページで引く値は、この回と同じ。入力も同じなので、m までのページを同じに組み、参照先も同じページに置く。
    その後の回も同じ (参照先が m までにあるので、値が変わらない)。収束した回のページも、この回のページと同じになる。
  - 引いたページは、引いたときに組んでいたページ (先の中身を測るために引いた参照も、そのページの記録に入る)。前の回のページを使う page-sequence (SeqMemo) は、
    参照の記録 (この回の値で引き直したもの) を、まだ渡していない最初のページが引いたものとし、前の回の組みと繋ぐページ (Typesetter の再利用) は、
    ページごとの記録の参照を、この回の値で引いたものとする。どちらも、閉じるのを遅くはするが早くはしない。
  - その回では渡さないもの (`unsafeAt`。回の初めに戻す): 最後のページ (`page-number-citation-last`)・物理的なページ番号・総ページ数を引いたページ
    (最後の断片・ページの順・ページの数は、回の終わりまで決まらない)、値の違う参照を引いたページ、索引の並びを引いたページ (並びは、文書の全部の鍵の付いた所で決まる)、
    ページごとの脚注番号を使い始めた所、柱が総ページ数・この回で決まらない参照を引いたページ (柱の引いた参照先も、閉じた前の部分に要る)。
    受け手 (PDF の側) が断ったページ (画像・色つきの字形が用意できていない) から後ろは、どの回でも渡さない (`stopped`。ページの順を保つ)。
  - 段組の page-sequence と最後のページのマスター (last・only・rest) の page-sequence は、組み終えるまでページが決まらないので、組み終えた所で並べる (前は、そこから後ろを渡さなかった)。
    段組の page-sequence は、別の組み方でページを作るので、中で引いた参照は、その最初のページが引いたものとする (`citeAt`)。
  - 索引のある文書も渡す (前は文書の全体を渡さなかった)。索引の並びを引いたページから後ろは、その回では渡さない。
  - 前の回までに渡したページ (g < done) を組み直したものは、渡さずに手放す (前の部分が閉じていたので、同じページ)。行番号の数えは、回の初めに、渡した最後のページの柱を組んだ後の数えに戻す。
- **確かめ**: `test/pdfEmit.test.ts` で、目次のある HTML・XSL-FO (目次の値の桁が 1 回目と 2 回目で変わる)、途中の前向きの参照、最後のページ・総ページ数 (本文・柱)・索引・段組・最後のページのマスター、
  Typesetter の再利用の経路 (前の回の組みと繋ぐ。`spliceAdopt` の within を数える) で、渡したページの領域の木が、組み終えた後に作り直したものと同じ (`emitProbe.keep` の食い違い 0) こと、
  PDF のバイト列が typeset → toPdf・流し書き・メモリ節約と同じことを確かめる。
- **閉じない文書** (決まりとして避けられないもの): fo-spec (対応仕様説明書の XSL-FO) は、19 ページ目に索引の並びの例があり、初めの目次がそれより後ろの節を指すので、目次から先が、どの回でも閉じない。
  css-print (『CSSページ組版入門』第 4 版) は、本文の 4 ページ目で総ページ数 (「この文書の総ページ数 ＝ counter(pages)」) を引くので、回の終わりまで決まらない。
  索引の並びを参照と同じ決まりで扱う (並びを引いた値と、この回の鍵の付いた所の値を比べる) には、範囲の終わり (最後の断片) まで決まる必要があり、残した。

### 17.2 全部の画像を、初めて使うページの直前で埋め込む (D-135。13.5 の残り)

- 前は、画像の格納先に「用意できない画像」(PDF の画像・`imageMaxDpi` で縮める JPEG・ブラウザーで PNG に直す画像・filter を画素で計算する SVG・systemLanguage のある SVG) が
  1 つでもある文書は、フォントと画像を全部、描画の前に埋め込んでいた (`embedImages`。組みながら描画しない)。いまは、どの画像も初めて使うページの直前で埋め込む (`lazyImages`)。
  PDF/X・PDF/A は、いまのまま先に全部を埋め込む (画像の色を変換し、後の検査が文書の全体を見る)。
- PDF の画像: `pdfImageEmbed.ts` を、用意 (`preparePdfPlacement`。元の PDF を読み、写すものの深さと数・圧縮を解く大きさと時間を確かめ、埋め込む前の検査 (PDF/UA-1) にかける。
  出力の PDF のオブジェクトを作らない) と、埋め込み (`commitPdfPlacement`。番号を取って Form XObject と資源を写す。同期) に分けた。ページの範囲 (横に並べる図) は、
  前と同じく、まず全部のページを分け合った予算で確かめてから、ページごとの予算で用意する。知らせ (埋め込めない・注釈を持ち込まない・埋め込まれていないフォント) は、
  埋め込むときに、参照ごとに出す。
- 置く大きさ・置いた所の言語で中身が変わる画像は、文書の全部の置き方 (いちばん大きく置いた大きさ・置いた所の言語) を見てから用意する (`prepareLate`。`embedImages` の 1 つの画像の作り方と同じ選び方)。
  組みながら描画するときは、その画像を初めて使うページを断り (用意していない画像のあるページは、`ready` が false)、そこから後ろを組み終えてから、残りのページの置き方で用意する
  (断ったページから後ろに、その画像の置き方が全部ある)。組み終えてから描画するときも、先のたどりの後に、同じ所で用意して埋め込むので、どちらも同じバイト列。
- OUT-115: 組みながら描画するときに組む前に用意するのは、文書 (論理の木) が参照する画像だけ (`api.ts` の `referencedImages`。木の中の文字の値で、画像の格納先で引けるもの)。
  使わない画像に用意できないものがあっても、文書の全体を戻さない。参照を見落とした画像は、それを初めて使うページを断り、組み終えてから用意する (結果は同じ)。
  組み終えてから描画するときは、先のたどりで集めた、使う画像だけを用意する (`prepareSrcs`)。用意の途中 (画像ごと) で、止める合図を確かめ、止める合図・進み具合を渡した呼び出しでは間をあける。
- バイト列が変わるのは、用意できない画像を持つ文書 (オブジェクトの番号の並び。フォントと画像が、文書の初めでなく、初めて使うページの前に回る。中身と見た目は同じ)。

### 17.3 背圧 (OUT-121)

- 組版は 1 つの page-sequence の中では待てないので、前は、組みながら描画したページの塊を、非同期の書き出し先 (`WritableStream`・Promise を返す関数) が待たせても、
  組み終えるまでためていた (1 つの page-sequence の文書では、PDF のほぼ全部)。
- いまは、流して書くとき、組版を `layoutSheetsPaced` で組み (止める合図・進み具合を渡さないときも)、組み直しの回と page-sequence の境目ごとに、書き出し先が追いつくのを待つ (`PageEmitter.wait`)。
  page-sequence の中では、書き出し先が受け終えていない量 (`PdfOutputPort.queued` と、まだ渡していない先のバイト列) が上限 (`streamQueueLimit`。4MB) を超えたら、組みながらの描画を休み
  (`PageEmitter.ready` が false。閉じたページを並べたまま組み続ける)、次の境目で待ってから続ける。描画の順と PDF のバイト列は変わらない。
- 上限を小さくした試験 (`test/pdfStream.test.ts`) で、1 つの page-sequence の HTML の、ページを描画する間に待たせた量の山が 22,529 → 1,878 バイト、章ごとの page-sequence の XSL-FO で 4,507 → 654 バイト。

### 17.4 確かめた結果

- `npm run compare:base -- --base 0ab0e02 --head .` (270 文書。MS のフォントと特色の値で組む): 変わった文書 0、見た目は同じでバイトの違う文書 2
  (`ah/import-annotation-types-1`・`ah/pdf-embedding-1`。どちらも PDF の画像を貼る文書で、17.2 のとおりオブジェクトの番号の並びが変わった)。2 文書は、どのページも
  `pdftoppm -r 150` の画素が前とまったく同じ。`test/intended-changes.json` に `kind: "bytes"` の項を足した。前向きの参照のある文書 (対応仕様説明書など) は、バイト列も前と同じ。
- `npm run perf:compare -- --base 0ab0e02 --head .` (組版の `typeset` の CPU の時間。5 組): 遅い文書なし (比 html-spec 0.967・fo-spec 1.008・gen:table 0.993・gen:rules 1.014・gen:para 1.036・gen:fonest 0.954)。
- `scripts/measure-memory.mjs --mode pdf --mode stream` (前は 0ab0e02、後はこの変更。このコンテナ、Node 22・4 CPU。MB と秒。形は typesetToPdf / 流し書き):

| 文書 | PDF を書く間の生きているヒープ | 組版の間の生きているヒープ | ヒープの山 | RSS の山 | 時間 |
|---|---|---|---|---|---|
| 対応仕様説明書の HTML (148 ページ) | 203.9 → 158.5 / 204.2 → 158.2 | 181.2 → 180.6 / 181.4 → 180.4 | 425.5 → 460.2 / 389.6 → 461.1 | 682.1 → 713.4 / 632.7 → 712.1 | 24.8 → 20.5 / 23.6 → 22.0 |
| 対応仕様説明書の XSL-FO (101 ページ) | 161.3 → 161.1 / 161.3 → 161.2 | 146.3 → 148.0 / 146.3 → 148.1 | 360.2 → 360.4 / 355.0 → 361.0 | 586.2 → 592.6 / 591.1 → 590.5 | 11.0 → 12.3 / 11.0 → 11.0 |
| 『CSSページ組版入門』(142 ページ) | 227.8 → 227.7 / 228.0 → 227.9 | 211.5 → 211.6 / 211.7 → 211.6 | 689.1 → 694.3 / 706.0 → 706.6 | 952.6 → 953.2 / 949.8 → 950.0 | 20.8 → 20.5 / 20.4 → 22.2 |
| 文だけ (858 ページ) | 87.1 → 87.3 / 86.9 → 87.1 | 92.8 → 93.0 / 92.7 → 92.9 | 241.3 → 241.5 / 244.7 → 241.8 | 425.1 → 422.6 / 427.9 → 420.6 | 13.9 → 13.1 / 13.9 → 14.2 |
| 画像 200 枚 | 48.6 → 48.7 / 48.5 → 48.6 | 48.7 → 48.8 / 48.6 → 48.7 | 67.2 → 67.4 / 62.6 → 62.8 | 696.6 → 694.7 / 701.1 → 720.8 | 2.1 → 2.4 / 2.1 → 2.2 |

- 対応仕様説明書の HTML は、組み直しの 2 回目の回で、目次の参照先が全部置かれた所で前の部分が閉じ、全部のページを組みながら描画する。PDF を書く間 (組み終えた後) の生きているヒープは 45MB 下がった。
  組版の間の生きているヒープは変わらない (前の回のページを、組み直しに使うので持つ)。ヒープの山・RSS の山が 35MB ほど上がったのは、描画するページの PDF のオブジェクトを、
  組版の途中の木 (2 回目の回と、使い回す 1 回目のページ) と同じ時に持つため (前は、組み終えて木を手放しながら描画した)。
- XSL-FO の対応仕様説明書と『CSSページ組版入門』は、17.1 の「閉じない文書」なので変わらない。文だけの文書・画像の多い文書は、前から全部のページを組みながら描画していた。
- 背圧は 17.3。止める合図は、組む前の画像の用意の途中で、画像ごとに確かめる (`test/pdfEmit.test.ts`)。

### 17.5 残したもの

- 索引の並びを、参照と同じ決まりで閉じる (17.1)。fo-spec が組みながら描画できるようになる。
- 総ページ数を本文で引く文書 (css-print)。総ページ数は回の終わりまで決まらない。
- 組版の途中で待てる所はページ・sequence の境目だけなので、1 つの page-sequence の中では、背圧はためる量の上限 (休む) で守る (17.3)。

## 18. SVG の字と数式の字を PDF の文字で描く・画像の重さの残り (2026-11-26。0.9.0 の束 L2。台帳の SVG-30・FO-32・IMG-33・IMG-48・IMG-23・SVG-29・OUT-32・IMG-27。決め D-122・D-123・D-124・D-137)

### 18.1 SVG の text の字 (SVG-30・IMG-33)

前から、塗りだけの単色の字 (`SvgShape.text` の `chars`) は、PDF に書くときに埋め込んだ書体の文字 (Tj。ToUnicode 付き) として描いていた (`svgTextOps`)。
ただ、svg.ts は字ごとに輪郭の線分も作り、`transformSegs` で何度も写していたので、使わない線分にメモリと時間を使っていた
(和字 9.6 万字の 1 つの text で 17.5 秒・RSS 5.1GB。PDF は文字で描くので、輪郭は捨てるだけ)。

- PDF の書き出しが SVG を読むとき (`svgOutliner`) は、`outlineText` が、PDF の文字として描ける字 (1 字が 1 つの字形で、位置のずれが無く、斜体を作らない字) の輪郭を作らずに、
  輪郭を作る関数 (`outline`) を返す。svg.ts は、その字が PDF の文字として描ける図形 (塗りだけの単色。線・模様・グラデーション・拡大しない大きさ・`use` での描き直しが無い) なら、
  輪郭を作らずに `segs` を空にして、`SvgShape.text.outline` に関数を持たせる。そうでなければ、その場で輪郭を作る (前と同じ)。
- 図形の形を読む所 (外接矩形・filter の写し・透明の平らにする所・リンクの範囲・`svgTextOps` が書体を引けずに輪郭で描くとき・SVG と色つき字形の書き出し) は、
  `sh.segs` でなく `shapeSegs(sh)` を使う。輪郭を作る関数は 1 度作ったものを覚え、`transformShape` は写す行列を重ねた関数にする。
- `outlineText` は、1 字を組んだ結果 (字形と位置) を、書体と字ごとに覚える (`layoutOne`。fontkit の組みの下ごしらえが 1 回ごとに重く、draw.io の 5 万行のラベルで時間の大半)。
- 画面 (Canvas)・SVG・PNG の描き手は、前と同じに輪郭で描く (輪郭を作る関数を渡さない)。

輪郭に残したもの: 線のある字・グラデーション・模様で塗る字 (`paint-order` で線と塗りを分けた字の線)、`use` で置き直した text (参照で増える分を、輪郭の線分で数える予算のため)、
縦書きの字・textPath の上でも位置のずれる字・合字・斜体を作る字 (`outlineText` が chars を返さない字)、SVG フォント (font 要素) の字、filter で画素にする字、切り抜き (clipPath) の中の字 (前から描かない)。

### 18.2 数式の字 (FO-32)

数式 (`mathLayout.ts`) は、字形ごとに輪郭を SVG の path にして、data: の URI の画像にしていた (4 万桁の mn で 7.2 秒・995MB・PDF 5.5MB。PDF から文字を取り出せない)。

- 字形が書体の字そのもの (cmap でその字形に写る字を、`outlineText` と同じ組み方 (カーニング・合字なし) で 1 字だけ組むと同じ字形になるもの) なら、
  SVG の文字 (`<text>`) として書く (`MathLayouter.charOf`)。font-family は、数式の書体か本文の明朝の名前のうち、SVG の文字を描くときと同じ引き方 (太さ 400) で、
  その字がその書体に引けるもの (`MathOptions.mathFamily`)。引けない字・空白・制御の字・XML に書けない字は、輪郭の path のまま。
- SVG の文字は 18.1 の道を通るので、PDF では数式の書体 (STIX Two Math) と本文の明朝の文字として描き、pdftotext で取り出せる (例: 式𝑥=、−𝑏 ± √𝑏2 − 4𝑎𝑐)。
  画面・PNG・SVG は、前と同じ書体の輪郭で描く。
- 輪郭に残したもの: 伸ばした記号の異体と組み立ての部品 (大きな括弧・根号・矢印など、cmap に無い字形)、添え字の形 (ssty) の字形、罫 (分数の線・根号の上の線) と線 (menclose)。
- data: の URI の往復 (btoa・atob) は残した (SVG が短くなったので、重さの元ではなくなった)。

### 18.3 画像の重さの残り

- IMG-48: CCITT の符号の TIFF は、画像を描けない環境 (Node) で、1 ビットの画素を RGBA にせずに、1 ビットの灰色の PNG に直接書く (`ccittPng`。PDF には展開せずに入る)。
  EPS を SVG にして描いたときの、描けなかったもの (解釈系の warnings) と途中で止まった理由 (error) を、画像の notes (警告 `image/partial`) にする (前は捨てていた)。
  WOFF・WOFF2 を戻した書体を、中身 (ArrayBuffer) ごとに覚える (読み込み・書体の形の読み取り・登録で 3 回戻していた)。新しい上限は足していない (取りまとめ役に尋ねた。質問 2)。
  メタファイルの画素を参照で持つ設計は、残した。
- IMG-23: CGM の COPY SEGMENT は、同じ状態 (写す時の状態から受け継ぐ属性の値) で写すセグメントの SVG を覚え、要素を読み直さない
  (描く要素と属性だけのセグメント。切り抜き・図形の区切り・CONNECTING EDGE・タイルのあるセグメントは、読み直すたびに状態が変わりうるので覚えない)。
  SVG の長さの勘定は、読み直したときと同じに数える。WMF・EMF の切り抜きの層は、同じ中身なら 1 度だけ clipPath に書き、組を開き直すときは id を参照する。
  写したセグメントを `<use>` で参照する形は採らなかった: svg.ts の参照で増える線分の予算 (`MAX_EXPANDED_SEGS`) を超えると、SVG の全体を描けなくなる (いまは途中まで描く)。
- OUT-32: 字形の多い SVG の表の文書は、文書ごとに 1 度だけ字形の要素の範囲を調べ (`glyphElementRanges`)、字形ごとに、ほかの字形の要素を中身ごと除いた短い文書を解析する
  (`glyphOnlyText`)。ほかの字形の要素の中の id を参照する文書・style のある文書・入れ子の字形などは、前と同じに文書の全体を解析する。

### 18.4 確かめた結果 (前は 16ed5c8)

- 組み比べ (`npm run compare:base -- --base 16ed5c8`。270 文書。見本と同じ書体・特色): 変わったのは、数式のある 8 文書のページだけ
  (対応仕様説明書 4 冊の数式の見本のページ・ah/color-CMYK-1・ah/mathml-encloseCircle-pseudoScripts-1・ah/mathml3-1・css-print/CSS-Print-ja の 3 ページ)。
  字は足した語だけ (数式の字が取り出せるようになった。動いた語・消した語は 0)、絵の差は字の縁の滑らかさ (0.05〜1.6%)。ほかの 262 文書は PDF のバイト列も同じ
  (SVG の text のある文書も、PDF の描き方は前と同じなので、バイト列は同じ)。
- 組版の時間 (`npm run perf:compare -- --base 16ed5c8`): 6 文書とも「同じほど」(比 0.98〜1.12。遅いと見るものは無い)。
- メモリの山 (`scripts/measure-memory.mjs --mode pdf`):

  | 文書 | ヒープの山 (前 → 後) | RSS の山 (前 → 後) | 時間 (前 → 後) | PDF (前 → 後) |
  |---|---|---|---|---|
  | `svg-text` (1 つの text に和字 9.6 万字) | 3,807MB → 143MB | 4,139MB → 268MB | 9.5 秒 → 0.8 秒 | 0.3MB → 0.3MB |
  | `math` (4 万桁の mn) | 560MB → 178MB | 808MB → 317MB | 6.3 秒 → 2.0 秒 | 5.3MB → 0.1MB |

- タグ付き PDF (数式の文書・PDF/UA-1): veraPDF の落ちた規則は前と同じ (7.7-1。代替テキストの無い数式)。`pdfinfo -struct-text` の構造の木は同じで、
  Formula の中に数式の字が入るようになった (伸ばした括弧などの図形の字形は入らない)。
- draw.io の見本 (IMG-27): draw.io v24.7.5 の webapp の書き出し (export3.html) を Chromium で動かして、手元で作った図 7 つ (形・線の経路・ラベル・影・手書き風など) の
  SVG・PDF を書き出し、Kumiori で組んだものと並べた。残った差は、台帳の IMG-27 の覚え書き (直交の線の曲げる向き・ER と isometric の線・表の図形・影のぼかし・
  手書き風の外接矩形・Courier New の書体・overflow の切り抜き)。

### 18.5 残したもの

- 輪郭で描く字 (18.1 の「輪郭に残したもの」)。特に線のある字と縦書きの字は、多いと前と同じに重い。
- 数式の伸ばした記号・組み立ての部品は輪郭のまま (cmap に無い字形は、Unicode の字として書き添えられない)。数式の画像の data: の URI の往復。
- メタファイルの画素を参照で持つ設計 (IMG-48 の残り)。CGM の写したセグメントを、PDF で 1 度だけ書く形 (Form XObject。svg.ts の use を展開しない形が要る)。
