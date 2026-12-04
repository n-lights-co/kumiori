# 互換のプロファイル (他の組版ソフトに合わせる切り替えを、製品ごとにまとめる)

台帳の PKG-98 (0.9.0 の束 I2。D-190) の設計の覚え書き。この覚え書きは、リリースする文書ではありません。
実装は、`src/layoutEngine.ts` を直している束 T2 が終わってから行う (取りまとめ役の指示)。

## 1. 目的と、変えないこと

- 他の組版ソフトに合わせる動き (`--style ah|weasyprint|vivliostyle|browser|browser-margin`・`--compat antenna`) の切り替えを、
  製品ごとの **互換のプロファイル** (1 つの型付きのオブジェクト) にまとめ、どの切り替えがどの製品のどの動きかを、根拠と一緒に 1 か所で読めるようにする。
- 内部の作りだけ。公開の API (プラグイン) にはしない (公開にするかは 1.0 の後、使う人の声で決める。開けるなら既定のスタイルと拡張の名前の読み取りから)。
- 組版の結果は変えない: `compare:base` で 270 文書と外の見本のバイト列が同じ、`perf:compare` で時間が同じほど。
- CLAUDE.md の「仕様の根拠」の決まりはそのまま: 接頭辞・名前空間の付いた拡張 (`-ah-`・`axf:`) は、どのモードでも読む (プロファイルに入れない)。
  接頭辞の無い名前に足された拡張の値は、互換の指定のときだけ読む (プロファイルに入れる)。

## 2. いまの作り (main 3dccc756 で数えたもの)

入口は `src/compat.ts` (274 行)。切り替えは、組む段ごとに 3 つの形で散らばっている。

| 段 | 入口 (compat.ts) | 渡し方 | 読む所 |
| --- | --- | --- | --- |
| カスケード (HTML) | `styleCascadeOptions`・`ahCascadeOptions` | `CascadeOptions` の印 (`noBorderSnap`・`borderKeywords`・`ahBorderStyles`・`ahCounterFlags`・`ahAttrNumber`・`ahPagedValues`・`relativeWeight`・`fontSizeKeywordsWp`・`noThCenterWp`) | cssCascade.ts |
| 読み込み (HTML) | `AH_HTML_IMPORT_OPTIONS` (35 の印)・`BROWSER_…` (1)・`VIVLIOSTYLE_…` (2)・`WEASYPRINT_…` (15)・`htmlImportCompatOptions` | `HtmlImportOptions` の印 | htmlImport.ts・htmlPaged.ts。うち 5 つは、読み込みが論理ツリーの節 (`LTable`・`LBlock` の `collapseSpillAh`・`rowspanMiddleAh`・`keepHeaderWithBodyAh`・`lineBreakAutoAh`・`lineBreakWp`・`lineAlignGrowDownWp`・`justifyPunctuationAh` など) に印を押し、組版が読む (lnode.ts の resolveStyle で受け継ぐものもある) |
| 読み込み (XSL-FO) | `isAntennaCompat`・`isAhCompat` | `ImportOptions.compat` → `Importer.spec` (xslfoImport.ts で 91 か所) | xslfoImport.ts・foPageMaster.ts ほか |
| 組版 | `compatLayoutOptions` | `LayoutOptions` の `kernAh`・`kanaKernAh`・`lineFitToleranceAh`・`fixedColumnBordersAh` | layoutEngine.ts・inlineLayout.ts |
| PDF | `compatPdfOptions` | `PdfRenderOptions` の `svgFontUniqueNames`・`svgRootOverflowVisible`・`svgMarkerOverflowVisible` | pdfRenderer.ts・svg.ts |
| 書体 | (api.ts の中) | `widthMatchAh` (書体の幅の合わせ) | api.ts・fontManager.ts・measurer.ts・xslfoImport.ts |
| 画面 | main.ts・htmlFrame.ts が compat.ts の関数を呼ぶ | 同上 | — |

- 名前付きの切り替え (語尾 `Ah`・`Wp` のもの) は 42 種、出てくるファイルは 13 ほど。layoutEngine.ts で互換を見る所は約 63 か所 (語尾の付いた印のほか、`xslSpace` のような XSL-FO と CSS の違い、アンテナハウスの拡張の値 `ahPlace` を含む)。
- 製品の判定は 2 通り: HTML は既定のスタイル (`style`)、XSL-FO は `compat`。どちらも「アンテナハウス互換か」を `isAhCompat` で 1 つにしている。
- 根拠のコメントは、切り替えを定義した所 (compat.ts の印の上・htmlImport.ts の `HtmlImportOptions` の欄) と、読む所の両方に散らばっている。

## 3. 案

```ts
/** 互換のプロファイル (内部の型。公開しない) */
interface CompatProfile {
  /** 名前 (HTML の既定のスタイルの値と、XSL-FO の compat の値) */
  id: 'kumiori' | 'browser' | 'browser-margin' | 'ah' | 'vivliostyle' | 'weasyprint' | 'fo-spec' | 'fo-antenna';
  /** 合わせる製品と、確かめた版・見本 (根拠) */
  product?: { name: string; version?: string; evidence: string };
  cascade: Partial<CascadeOptions>;
  htmlImport: Partial<HtmlImportOptions>;
  foImport: { antenna: boolean };
  layout: Partial<Pick<LayoutOptions, 'kernAh' | 'kanaKernAh' | 'lineFitToleranceAh' | 'fixedColumnBordersAh'>>;
  pdf: Partial<Pick<PdfRenderOptions, 'svgFontUniqueNames' | 'svgRootOverflowVisible' | 'svgMarkerOverflowVisible'>>;
  fonts: { widthMatch: boolean };
}
```

- `src/compatProfiles.ts` に、8 つのプロファイルを表として並べる (`PROFILES: Record<id, CompatProfile>`)。切り替えの 1 つずつに、
  何の動きか・どの製品のどの版で確かめたか (見本の名前・製品の公開の説明の場所) をコメントで書く。
- `profileFor(kind, { style, compat })` が、文書の種類とオプションからプロファイルを選ぶ。compat.ts の
  `styleCascadeOptions`・`htmlImportCompatOptions`・`compatLayoutOptions`・`compatPdfOptions`・`isAhCompat` は、プロファイルの欄を返す薄い関数にする
  (呼ぶ側の api.ts・main.ts・htmlFrame.ts は、1 つずつプロファイルを渡す形に変える)。
- 表を読む試験 (`test/compatProfiles.test.ts`): どの切り替えも、どれか 1 つ以上のプロファイルで使われ、コメントに根拠があること。
  いまの compat.ts の関数の返す値と、プロファイルの値が同じこと (入れ替えの前後で、組版の結果が変わらないことの手前の確かめ)。

## 4. 分かれ目 (取りまとめ役に尋ねること。推奨を先に書く)

1. **節に押す印 (`collapseSpillAh` など 7 つ) の扱い**:
   - **(推奨) 印はいまのまま節に押し、押す値をプロファイルから取る**。layoutEngine.ts の読む所は変えない (束 T2 とぶつかる所が少なく、組み直しの再利用の鍵 (`LayoutReuse` の指紋) も変わらない)。
   - 文書に 1 つのプロファイルを持たせ (`LDocument.compat`)、組版が節でなく文書から読む。印の名前が 1 か所になるが、layoutEngine.ts の約 63 か所を直し、
     節ごとに違う値を持てなくなる (いまは、HTML の中の SVG など、節ごとに違う所がある)。
2. **切り替えの名前**:
   - **(推奨) いまの名前 (語尾 `Ah`・`Wp`) を残す**。どの製品の動きかが名前で分かり、読む所 (13 ファイル) を変えずに済む。プロファイルの表で、名前の意味を説明する。
   - 製品によらない名前 (`tableCollapseSpill` など) にして、プロファイルが製品ごとに値を入れる。ほかの製品も同じ動きのとき (例: `pageSidesByNumber` は ah・vivliostyle・weasyprint で同じ) は、
     こちらが自然。名前を変える手間と、差分の大きさ (13 ファイル) がかかる。
   - (折衷) 2 つ以上の製品で使う切り替えだけ、製品によらない名前にする (いまも `autospaceLatinOnly`・`pageSidesByNumber`・`noBorderSnap` はそうなっている)。
3. **プロファイルの重ね方**:
   - **(推奨) 製品ごとに、全部の欄を書いた表にする** (重ねない)。どのプロファイルで何が有効かが、1 か所を見れば分かる。
   - 既定 (kumiori) との差だけを書き、重ねて作る。表は短いが、どれが効くかを読むのに 2 か所を見る。

## 5. 手順 (束 T2 の後)

1. `compatProfiles.ts` と表の試験を足す (compat.ts の関数はそのまま。表の値と関数の値が同じことを試験で確かめる)。
2. compat.ts の関数をプロファイルから返す形にし、api.ts・main.ts・htmlFrame.ts の呼び方を変える。根拠のコメントをプロファイルへ移す (読む所のコメントは、何をするかだけにする)。
3. XSL-FO の `Importer.spec` を、プロファイルの `foImport.antenna` から決める (91 か所の読み方は変えない)。
4. 確かめ: `npm test`・`compare:base` (270 文書と外の見本のバイトが同じ)・`perf:compare`・`npm run e2e` (画面が compat.ts を使うので)。

## 6. 決定 (D-210。2026-12-02 利用者の答え)

4 の 3 つとも推奨どおり:

1. 節に押す印は、いまのまま節に押し、押す値をプロファイルの表から取る (layoutEngine.ts の読む所は変えない)。
2. 切り替えの名前は、いまの名前 (語尾 `Ah`・`Wp`) を残す。
3. 製品ごとに全部の欄を書いた表にする (重ねない)。

1 で layoutEngine.ts を触らないので、束 T2 の終わりを待たずに実装した (layoutEngine.ts を触る所が出たら、その部分だけ T2 の後)。

## 7. 作ったもの (束 I2)

- `src/compatProfiles.ts`: `CompatProfile` と、8 つのプロファイルの表 `COMPAT_PROFILES`。欄は段ごと (`cascade`・`htmlImport`・`foAntenna`・`layout`・`pdf`・`widthMatchAh`)。
  欄の一覧は型 (`Full<…>`) で決め、どのプロファイルも全部の欄を書く (使わない欄は `null`)。書き漏らしは型の誤りになる。
  組む所に渡すときは `profileOptions` が `null`・`false` の欄を落とすので、渡る設定は表にまとめる前と同じ形 (オブジェクトの欄の並びも同じ)。
  根拠のコメントは、compat.ts の定数の上にあったものを、表の欄へ移した。
- `src/compat.ts`: `styleCascadeOptions`・`ahCascadeOptions`・`htmlImportCompatOptions`・`compatLayoutOptions`・`compatPdfOptions`・`isAntennaCompat` を、表の欄を返す形にした。
  `AH_HTML_IMPORT_OPTIONS` などの定数は、表から作る (試験が読むので名前は残す)。フォントの幅の照合 (`widthMatchAh`) も表の欄にし、api.ts は `compatWidthMatch` で読む。
  呼ぶ側 (api.ts・main.ts・htmlFrame.ts・xslfoImport.ts) の呼び方は変えていない。
- `test/compatProfiles.test.ts`: どの切り替えもどれかのプロファイルで使う・どのプロファイルも同じ欄を全部書く・文書の種類に合わない欄は使わない・製品のあるプロファイルは根拠を書く・
  compat.ts の関数が表の欄を返す。入れ替えの前の compat.ts と、全部のスタイル・文書の種類で返す値が同じことも確かめた (入れ替えのときだけの試し)。
