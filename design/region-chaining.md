# 流れを 2 つ以上の領域へつなぐ組み方の覚え書き (束 X2、台帳 NF-14 の残り)

Kumiori 0.9.0 の束 X2 で作るもの。この覚え書きは、リリースする文書 (`docs/` など) ではありません。

## 0. いまの形 (束 X1 の後)

- `fo:flow-map` (XSL 1.1 §6.4.22〜§6.4.29) は読む。流れ (`fo:flow`) と領域の割り当ては `xslfoImport.ts` の `flowAssignments`。
- 割り当て先が region-body (1 つ) なら、いままでどおりの本文の流れ (`LPageSequence.flow`)。
- 割り当て先が region-body でない領域 (region-before など) なら、その領域の矩形を余白にした仮の page-sequence で組み、
  ページの `abs` に重ねる (`LPageSequence.regionFlows`・`LayoutEngine.addRegionFlows`)。
- 割り当て先が **2 つ以上の領域** (`fo:flow-target-list` に `fo:region-name-specifier` が 2 つ以上) のときは、最初の領域だけに流し、報告する。
- `fo:simple-page-master` の **2 つ目以降の `fo:region-body`** (XSL 1.1 §6.4.13 は region-body を 1 つ以上と書く。`region-name` で分ける) は読まない。
- **回した領域** (`reference-orientation` が 0 でない region-before・region-after・region-start・region-end を流れの行き先にしたもの) は回さずに組む。

アンテナハウスの見本 `axf-spread-page-1` の `PageMaster-TwoRegion` (region-body が `column1`・`column2` の 2 つ) と、
`flow-map` の `xsl-region-body` → `column1`・`column2` が、この形の例。

## 1. 仕様の要点

- §6.4.22 flow-map: 流れの並び (`fo:flow-source-list`) を、領域の並び (`fo:flow-target-list`) に割り当てる。
  1 ページの中で、行き先の並びの順に領域を埋め、埋まったら次のページの最初の領域へ進む
  (段組の段を順に埋めるのと同じ形)。
- §6.4.13 simple-page-master: region-body は 1 つ以上。それぞれ `region-name` で名前を持つ (無ければ `xsl-region-body`)。
- §6.12.3 (footnote): 脚注の本文は、参照を置いた region-body の領域の footnote-reference-area に置く。
- §7.21.4 span: `span="all"` は、その領域の段をまたぐ (領域をまたがない)。

## 2. 作り (案 A: 段を領域ごとの矩形に広げる)

段組の本文の流れ (`sequenceRun` の `colRoot`・`nextPage`・`geoAt`) は、ページの中で「段」を順に埋め、埋まったら次のページへ進む。
段の矩形は、いまは 1 つの region-body の中の同じ幅の帯 (`col * (colI + gap)`)。これを **段ごとの矩形の並び** に広げる。

- `geoAt(abs)` に `cols: Array<{ i, b, isize, limit }>` を足す。並びは、行き先の領域の順に、各領域の段 (column-count) をつないだもの。
  1 つの region-body だけのページは、いまと同じ値 (同じ幅の帯) になる。
- ページの region-body の節 (`root`) は、行き先の領域をすべて囲む矩形にし (PageMaster の margins をその矩形にする)、段の節を、その中の
  領域の位置に置く。段の幅が前の段と違えば、段落の行を組み直す (いまのページの幅が変わるときと同じ `relayoutIfWidthChanged`)。
- 段罫 (column-rule) は、同じ領域の中の段の間だけに引く。
- span="all" は、いまの領域の段だけをまたぐ (§7.21.4)。
- 脚注は、参照を置いた領域の下に置く (§6.12.3)。いまの段組の脚注 (ページの本文の下に 1 つ) を、領域ごとの脚注の領域に分ける。
- 前方の float (`float="before"`) は、ページの最初の領域の上に置く。

案 B (領域ごとに別の仮の page-sequence を組み、残りを次の領域へ渡す) は、keep・widows/orphans・脚注・ページ番号の参照の組み直しを
領域の境目で渡す必要があり、段組の流れの仕組みを使えないので採らない。

## 3. 回した領域

- 流れの行き先が 1 つの、region-body でない領域 (いまの `regionFlows`) は、仮の page-sequence の PageMaster に `bodyRotation` を付けて組む
  (region-body の reference-orientation と同じ組み方。§7.21.3)。
- つないだ領域の中で、向き (reference-orientation・writing-mode) が違う領域が混じるときは、最初の領域の向きで組み、報告する (案)。

## 4. 調整役に尋ねる点

1. 作り: 案 A (段を領域ごとの矩形に広げる) でよいか。(推す: 案 A)
2. 脚注: 参照を置いた領域の下 (§6.12.3 の読み) か、ページの最後の領域の下にまとめるか。(推す: 参照を置いた領域)
3. 向きの違う領域をつないだとき: 最初の領域の向きで組んで報告するか、領域ごとに向きを変えて組むか。(推す: 最初の領域の向き + 報告)
4. `axf-spread-page-1` の見開きのページ (`axf:spread-page-master`) は、束 R の axf: の拡張なので、この束では触らない。

## 5. 作ったもの (調整役の返事を待つ間に、推す案で作った)

- 案 A のとおり: `foPageMaster.ts` の `MasterInfo.bodyRects` (すべての region-body)、`xslfoImport.ts` の `chained` (つなぐ region-body を
  囲む矩形を本文の領域にし、`PageMaster.bodyChain` と段の総数の `columns.count` を付ける)、`layoutEngine.ts` の `chainRects` と `colRoot`
  (段の節を領域の矩形に置く。上の予約は上端の領域、脚注の予約は下端が本文の下端に届く領域が引く)。
- 行き先が 1 つの回した領域は、仮の page-sequence の bodyRotation で回す。
- 試験: `test/foRegionChain.test.ts`・`test/foFlowMap.test.ts` の「回した領域への流れ」。

## 6. 決まったこと (D-179。利用者の答え。どれも推す案)

1. 作り: 案 A。
2. 脚注: 参照を置いた領域の下 (§6.12.3)。つないだページマスターは `columns.footnotePosition` を `column` にし、段ごとに脚注を置く組み方を使う
   (領域に段組があれば、段の下。段組の無い領域では、領域の下と同じ)。
3. 向きの違う領域をつないだとき: 最初の領域の向きで組み、知らせる (`fo/note`)。2 つ目からの region-body の書字方向・reference-orientation は、
   本文の向きにしない (`foPageMaster.ts`)。行き先が 1 つの回した領域は、回して組む。
4. `axf:spread-page-master` は束 R の範囲なので触らない。

## 7. region-body でない領域へのつなぎ (D-147 の残した簡略。束 X2 の続き)

- region-body を含むつなぎ: `chainRectsOf` (`xslfoImport.ts`) が、region-body (段の数・間隔) と region-before など (1 段) の矩形を並べ、
  案 A のとおり囲む矩形を本文の領域にする。本文の流れのつなぎは 1 つだけ。
- region-body でない領域だけのつなぎ: `PageMaster.regions` の最初の領域に `chain` (領域ごとの矩形) を付け、`addRegionFlows` の仮のページマスターを、
  囲む矩形を本文にした `bodyChain` にする。
- 脚注 (調整役に尋ねた点。案 a で作った): region-body でない領域には脚注の領域が無い (§6.4.14〜§6.4.18) ので、仕様に定めが無い。
  参照を置いた領域の下に置き (段ごとの脚注の組み方のまま)、知らせる (`fo/note`)。
- 回した (reference-orientation が 0 でない) region-body でない領域のつなぎは、回さずに組み、知らせる (段の矩形を回した向きに置き換えないため)。
- 試験: `test/foRegionChain.test.ts` の「region-body でない領域へのつなぎ」。
