# 見開きのページマスター (axf:spread-page-master・axf:spread-region)

台帳の FO-51 の残り。この覚え書きは、リリースする文書ではありません。
束 R の調べ (design/ah-formatter-gaps.md) は「勧め: 1.0 の後」だったが、利用者の決定の番号は無いので、D-147 (後回しにしない) により 0.9.0 で作る (取りまとめ役の指示)。

## 1. 何をするか (アンテナハウスの公開の説明 ahf-spread.html と、見本 axf-spread-page-1・-2 で確かめたこと。自分の言葉で書く)

- `axf:spread-page-master` は、左右 2 ページを 1 組で作るページマスター。`master-name` と、左右のページの大きさと見開きでない領域を決める
  `axf:left-page-master-reference`・`axf:right-page-master-reference` (どちらも fo:simple-page-master の名前。高さと上下の余白は同じでなければならない) を持つ。
  fo:simple-page-master と同じに、page-sequence の `master-reference` や、fo:page-sequence-master の参照から選ぶ。いつも 2 ページの倍数を作る。
- `axf:spread-region` (0 個以上) は、2 ページにまたがる 1 つの領域。`region-name` に流すフロー (fo:flow の flow-name) の中身を置く。大きさと位置は、
  見開きの全体 (左右の幅の和 × 高さ) に対する margin (と width・height・絶対配置の性質)。罫線・余白・背景、reference-orientation・writing-mode を持つ。
- またがる領域が、左右のページの region-body を横切るときは、region-body を覆われない矩形に小さくし、覆い尽くすときは region-body を外す。
- `axf:spread-page-master` 自身の背景 (background-image など) は、見開きの全体に 1 つ (見本の 2 つ目: 見開きの全体のひまわりの画像)。
- 見本の使い方: (1) またがる領域 `spread` に表・見出しを、`xsl-region-body` に本文を流す (initial-page-number="2"・force-page-count="end-on-odd")、
  (2) またがる領域の無い見開きに背景だけ、(3) page-sequence-master の頭に見開きを 2 回置き、その後に 2 段組のページ (flow-map で、またがる領域と 2 つの region-body をつなぐ)、
  (4) 回した (reference-orientation="90") またがる領域。

## 2. 作り方の案

見開きを「幅が左右の和の、1 枚の仮のページ」として組み、組んだ後で左右の 2 枚のシートに分ける。

1. 読み込み (xslfoImport.ts・foPageMaster.ts): `axf:spread-page-master` を、左右のマスターを並べた 1 つのページマスターにする。
   - 大きさ: 幅 = 左の幅 + 右の幅、高さ = 左の高さ。
   - 領域: 左のマスターの領域はそのまま、右のマスターの領域は x を左の幅だけずらす。region-before・after・start・end (柱) は、左右のものを別の名前の領域として持つ
     (同じ名前なら、左右で同じ static-content を、それぞれの位置に置く)。
   - region-body: 左右の 2 つを、つないで流す 2 つの本文の矩形 (いまの MasterInfo.bodyRects。NF-14 の 2 つ以上の region-body のつなぎ) にする。
     またがる領域が横切る・覆う region-body は、覆われない矩形に小さくする・外す。
   - またがる領域: 本文と別の名前の領域 (flow-name で引く)。別のフローを置く仕組みは、flow-map (NF-14) と同じ。
2. 組版 (layoutEngine.ts): 仮のページは 1 ページとして組む。ただし、ページ番号は 2 つ分進め、左右の柱の static-content は、左は n、右は n+1 のページ番号で組む。
   force-page-count・initial-page-number・odd-or-even の決まり (左は偶数、右は奇数) は、見開きを 2 ページとして数える。
3. 分ける (組んだ後。areaTree を作る所): 仮のページのシートを、左右の 2 枚のシートにする。どちらも仮のページの全部の物を持ち、左右の範囲で切り抜く
   (右は左の幅だけ左へずらす)。またがる物 (またがる領域の表・見開きの背景) は、両方のシートに切れて出る。トンボ・塗り足しは、左右のそれぞれに付ける
   (塗り足しには、反対のページの見開きの一部が入る。アンテナハウスの説明と同じ)。PDF・SVG・PNG・画面・タグ付き PDF は、2 枚のシートとして描く。

## 3. 分かれ目 (取りまとめ役に尋ねること。推奨を先に書く)

1. **左右に分ける所**:
   - **(推奨) 組んだ後、エリアツリーの段で分ける**。組版は 1 枚の仮のページのまま (layoutEngine.ts の変更は、ページ番号を 2 つ進めることと、左右の柱を別のページ番号で組むことだけ)。
     描く側 (PDF・SVG・PNG・画面) は、ふつうの 2 枚のシートを描く (切り抜きの矩形を 1 つ足すだけ)。
   - 組版の段で、左右の 2 ページを別々に作り、またがる領域だけを 2 つに切って置く。エリアツリーは素直だが、またがる中身 (表・画像) を切る所が組版の中に要る。
2. **区切りの単位**: 見開きは 2 ページの組なので、id のページ・ページ番号の参照・しおりの飛び先は、どちらのページを指すかを決める。
   - **(推奨) 物の置かれた位置で、左右のどちらかに決める** (またがる物は、頭のある側。左)。
3. **大きさ**: 2〜3 日ほど。layoutEngine.ts を触る所 (ページ番号を 2 つ進める・左右の柱) は短いコミットにし、束 T2 とぶつからない所から入れる。

## 4. 確かめ

- 見本 axf-spread-page-1・-2 を組み、アンテナハウスの PDF とページの数・またがる領域の位置を比べる (compare-pdf)。
- 試験: 見開きの 2 ページ・またがる領域の中身の左右への分かれ・region-body の小さくなり方・ページ番号と odd-or-even・背景・回した領域。
- compare:base (ほかの文書が変わらない)・perf:compare。

## 5. 決定 (D-216。2026-12-02 利用者の答え)

3 の 2 つとも推奨どおり:

1. 見開きを、幅が左右の和の 1 枚の仮のページとして組み、エリアツリーの段で左右 2 枚のシートに分ける。
2. id のページ・ページ番号の参照・しおりの飛び先は、物の置かれた位置で左右を決める (またがる物は頭のある側)。

## 6. 作ったもの (2026-12-02)

- 読み込み (`src/foPageMaster.ts` の `readSpreadMaster`、`src/xslfoImport.ts`): 左右のマスターを並べた仮のマスター (`PageMaster.spread`)。
  左右の region-body は `bodyRects` (side 0・1) にし、`chainRectsOf` が左のページの並び、右のページの並びの順につなぐ (`fo:flow-map` が無ければ本文の名前の region-body)。
  またがる領域は `regionRects` の 1 つ (本文でない領域の流れ。`isRegion` は、見開きでないマスターに無くてよい)。右のページの柱は `spread.rightRegions` から作り、
  `LBlockContainer.spreadRight` を付ける。またがる領域の名前の fo:flow は、fo:flow-map に無くても流す (見本 1 の 3 つ目の page-sequence)。
- 組版 (`src/layoutEngine.ts`): page-sequence の中で、見開きのページを 2 ページと数える (`layoutColumnPass` の `numAt`・`sequenceRun` の `mkPage`・`addRegionFlows` の `regionOnlyPage`)。
  右のページの段 (つないだ region-body の矩形が左のページの幅より右) に置いた id は、番号を + 1 にして記録し (`noteIdPage` が `spreadRightIds` に入れる)、
  page-sequence を組んだ後 (`addSpreadPages`) に、右のページ (`spreadOf`) を足し、その id の飛び先を右のページにする。
  柱は、仮のページで左右の分を組む (`sheetStatics`。右のページの柱は番号 + 1)。`buildSheet` が、仮のページの領域の木から、左右の半分を切り出す (`spreadPart`)。
  見開きのある page-sequence は、境目から続けて組む仕組み (sequenceRun の再開) と、組みながらページを渡す仕組みを使わない (page-sequence を組み終えてから渡す)。
- 見本との比べ (compare は `.cache` の見本の PDF と目で): axf-spread-page-1 は 7 ページでアンテナハウスと同じ。見開き 3 つのまたがる領域・背景・本文の縮み方が合う。
  axf-spread-page-2 は、page-sequence を fo:flow の中に入れ子にした文書 (XSL-FO として正しくない) で、Kumiori は入れ子の page-sequence を読まない。
  入れ子を外に出した写しでは、表が左右のページに分かれて組める (アンテナハウスより表が 1 つの見開きに多く入る)。

### 残したもの (2026-12-02 の取りまとめ役の指示で、すべて 0.9.0 で直した)

- タグ付き PDF: 左右をまたぐ物は、左のページで中身、右のページの写しは飾り (`Area.artifact`。Artifact の Layout)。写しのリンク・注釈・フォームの欄・id は外す。
  sample 1 の `--tagged` の PDF: veraPDF (ua1) の落ちる規則は前と同じ 7.1-8 (メタデータ。--pdfua でないため) だけ。`pdfinfo -struct-text` で、右のページの見出しの写し「ル（サンプル）」と本文の写しが構造から消えた。
- 本文が 1 つの region-body だけで、それが右のページにある見開き (`spreadBodyRight`): 本文の id・ページ番号は右のページ。本文でない領域が右のページだけにあるときも同じ。
- force-page-count の白ページに見開きのマスターが選ばれたら、右のページも足す (`addSpreadTwin`)。
- `axf:printer-marks` の `crop-trim` (仕上がりの位置だけの角のトンボ)・`cross-circle`・`cross-registration` (十字に円を重ねる。円の半径は棒の長さの 1/8) を読む。
- 見開きの背景の画像の位置のずれ: 原因は、背景の画像を 96dpi で置いていたこと (見本の JPEG は 100dpi。アンテナハウスは 100dpi の大きさで置く)。
  fo:external-graphic と同じく、画像に書かれた解像度で背景の画像の大きさを決める (`BackgroundImage.intrinsicFromImage`)。
