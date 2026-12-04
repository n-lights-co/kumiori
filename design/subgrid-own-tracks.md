# 片方の軸だけの subgrid の、subgrid でない軸の列・行 (2 つ以上) の設計の覚え書き

0.9.0 の束 S3 (台帳の CSS-40 の (9) の (c)) の設計です。この覚え書きは、リリースする文書 (`docs/` など) ではありません。

## 1. 何を作るか

`grid-template-rows: subgrid; grid-template-columns: 1fr 2fr` のように、片方の軸だけを subgrid にした grid の項目は、
subgrid の軸では親の grid の列・行をそのまま使い、もう片方の軸では、自分の列・行 (以下「自分の線」) を持つ (CSS Grid 2 §9.1・§9.2)。
中の項目は、subgrid の軸では親の線に、自分の線の軸では subgrid の中の自分の線に置く。

S3 の (b) までの Kumiori は、自分の線の軸の列・行が 1 つ以下のときだけ対応し (中の項目は、その軸で subgrid の領域の全体を占める)、
2 つ以上なら subgrid を none にして、ふつうの grid に組む (未対応として知らせる)。中の項目の配置で暗黙の列・行ができるもの
(1 つの自分の列に 2 つの項目を自動で置くと、2 つ目の暗黙の行ができる) も、領域に押し込んでいる。

## 2. いまの作りとの関係

Kumiori の grid は、読み込み (`htmlImport.ts`・`gridLayout.ts` の `buildGrid`) が項目を親の grid の線に置き、行の帯ごとに 1 行の表
(`LTable.gridTemplate`) にする。列の大きさは、組版が表を置くときに `gridLineColumns` で決める (`gridTracks` に、項目の寄与
`gridItemSizes` を渡す。CSS Grid 1 §11)。subgrid の中の項目は、親の grid の項目として、この表のセルになる (`placeSubgridItems`)。

自分の線は親の grid の線と重ならないので、中の項目を「親の grid の線に置いた、表のセル」にするだけでは表せない。
ただし、自分の線の軸の向きで分けると、どちらも、いまの表のセルの上に、セルの中の位置を決める仕組みを足して作れる。

## 3. 設計

### 3.1 自分の列 (行が subgrid、列が自分の線: カードの中を 2 段組にする形)

- 読み込み: `subgridOf` が、列が 2 つ以上でも受ける。`GridSubgrid` に自分の列 (`own: { axis: 'c', tracks, gap, names }`) を持たせる。
- 配置 (`placeSubgridItems`): 中の項目を、行は今のまま親の行に、列は、自分の列の中で `placeGridItems` で置く (自分の列の軸は暗黙の列を作れる)。
  項目のセルは、親の grid の列では subgrid の領域の全体を占める (いまと同じ)。項目には、自分の列の範囲 (`ownSpan: [c0, c1)`) と、
  subgrid の組 (`SubgridOwnGroup`: 自分の列の値と、中の項目の並び) を付ける (`LTableCell.subgridOwn`)。
- 親の列の大きさ: 中の項目は、親の列に直に寄与しない。subgrid の箱 (中身の無い項目) の寄与を、自分の列を min-content・max-content で
  `gridTracks` で決めた和 (間隔と、subgrid の margin・border・padding を足したもの) にする (`gridItemSizes` が、組の印の付いた箱で、
  中の項目の寄与から求める)。§9.2 の、subgrid でない軸の subgrid は、ふつうの grid の項目として寄与する、に当たる。
- 組むとき: 中の項目のセルを組む所 (`layoutTable` のセルの内容の幅を決める所) で、組の自分の列を、subgrid の内容の幅 (セルの幅から
  subgrid の margin・border・padding を引いた幅) で `gridTracks` で決め (組と幅ごとに 1 度だけ。覚える)、セルの左右の内側の余白に、
  自分の列の前の幅と後ろの幅を足す。項目の揃え (justify-self) は、その自分の列の中で行う。
- 高さ: 項目は親の行に並ぶので、行の高さは、いまと同じに、項目の高さで決まる (自分の列の幅で組んだ高さ)。

### 3.2 自分の行 (列が subgrid、行が自分の線)

作ったときに、帯の表の層 (同じ親の領域に重なる項目を分けた表) をまたいで自分の行の高さをそろえる必要があると分かったので、
次の形にした (帯の表の中で行の高さを決める案はやめた)。

- 読み込み: 列だけの subgrid で行が 2 つ以上のもの (`ownRowsSubgrid`) は、ふつうの grid の項目として組み、親の grid の配置が決まった後に
  (`gridOwnRows`)、列を「親の項目の列の範囲の数の auto」にして組み直す (中の項目の grid-column は subgrid の線。列の間隔は親の間隔)。
  組み直した grid の表には、親の grid の表を指す `gridTemplate.inherit` を付ける。
- 組版: `gridLineColumns` が、`inherit` のある表の列の幅を、親の grid の組んだ列 (`gridGeom`) の幅にする (始めと終わりの列から、
  subgrid の margin・border・padding を引く: CSS Grid 2 §9.4)。中身の幅を測るときと、親の列がまだ組まれていないときは、ふつうに決める。
- 自分の行は、ふつうの grid の行なので、行の高さ・間隔・項目の伸ばしは、ふつうの grid と同じ。subgrid の高さは、行をまたぐ親の項目として、親の行を伸ばす。
- 親の列の大きさ: 中の項目を、親の列の範囲で、親の項目の寄与 (`gridTemplate.items`) に足す (端の項目には subgrid の端の余白を足す)。

### 3.3 subgrid の軸ではない方の、絶対配置の箱

- 自分の行の subgrid (3.2) は、ふつうの grid として組むので、中の絶対配置の箱は、ふつうの grid の絶対配置の箱と同じに置く。
- 自分の列の subgrid (3.1) の中の、自分の列の線で指定した箱は、読み込みが線の番号を渡し (`gridArea.own`)、組版の `ownColumnArea` が、
  組むときの自分の列の幅 (`ownTracks`) から位置を求める (始めの線は列の始め、終わりの線は列の終わり、auto の側は subgrid の padding の端)。
- subgrid の端の線 (subgrid の軸でも自分の線でも) は、subgrid の内容の端 (margin・border・padding の内) にする (Chromium と同じ)。

## 4. 組み直しの再利用と時間への影響の見込み

- 自分の列 (3.1): `gridTracks` を、組と幅ごとに 1 度だけ呼ぶ (自分の列の数は小さい)。中の項目の min-content・max-content は、
  いまも親の列の大きさのために測っている (`gridItemSizes`) ので、測る回数は増えない (寄与の行き先が、親の列から組の自分の列に変わる)。
  セルの左右の余白は、組と幅だけで決まるので、同じ幅で組み直せば同じになる。測りの覚え (`measureMemo`) の鍵はセルの内容の幅を含むので、
  覚えが古くなることは無い。
- 自分の行 (3.2): 親の配置の後に、subgrid を 1 度だけ組み直す (読み込みの手間は、中の項目の数に比例)。組むときは、列の幅を親の列から引くだけで、
  ふつうの grid と同じ手間。親の列の幅は組むたびに引くので、再利用の組み直しで古い値が残ることは無い。
- subgrid の無い文書は、どちらの所も通らない (組の印の無いセルは、いまのまま)。組み比べ (`compare:base`) で、リポジトリの文書と外の見本が
  バイトも同じであることを確かめる。時間は `perf:compare` で確かめる。

## 5. 作らないもの

- 自分の線の軸の、`grid-template-areas` (subgrid の中の領域の名前)。いまも subgrid は `grid-template-areas` の無いものだけを受ける。
- 縦書きの親の grid の中の、自分の線を持つ subgrid の絶対配置の箱 (縦書きの grid の絶対配置の領域は、もともと未対応)。

## 6. 確かめ

- Chromium との比べ (`scripts/layout-chromium-samples.mjs`) に、自分の列・自分の行のある subgrid (fr・auto・長さの列、暗黙の行ができるもの、
  stretch の項目、入れ子) を足す。
- 細工した入力の試し (`test/hostileInputs.test.ts`) に、自分の列の多い subgrid と、項目の多い自分の行の subgrid の、伸び方の試しを足す。
