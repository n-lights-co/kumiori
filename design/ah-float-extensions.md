# アンテナハウスのフロートの拡張 (axf:float-*) の設計の覚え書き

0.9.0 の束 P (台帳 FO-33・FO-35。BACKLOG の I-11)。XSL-FO の `axf:float`・`axf:float-x`・`axf:float-y`・`axf:float-reference`・
`axf:float-move`・`axf:float-wrap`・`axf:float-margin-*`・`axf:float-offset-*` を読み、ページ・段を基準に置く回り込みを組む。
接頭辞の付いた名前なので、互換の指定に関わらず、どのモードでも読む (CLAUDE.md「仕様の根拠」)。中身 (どう組むか) は、
アンテナハウスの公開の説明書 (AH Formatter V7.5 のオンラインマニュアルの「フロートの拡張」の頁、ahf-float.html) と、
アンテナハウスのサンプル FO 集の見本 (axf-float-page-1・axf-float-column-1・axf-float-multicol-1・axf-float-x-alternate-1・
axf-float-x-column-outside-1・axf-float-y-anchor-1・axf-table-float-move-1) に合わせる。説明書の文は写さず、ここには自分の言葉の要約だけを書く。

## 1. いまの作り

- `fo:float` は `float` の値 (before・start・end・left・right・inside・outside) だけを読み、`LFloat.float` にする。`axf:float-*` は未対応として件数に出す。
- 組版 (layoutEngine.ts の anchorFloat) が持つ置き方:
  - `before`: 段 (段組でなければページ) の上に積み、置いた本文を押し下げる。段組のページでは、全段を貫く上端の領域 (pageLevel) にも置ける。
  - `after`: 段の下 (脚注の上) に積む (HTML の `float: bottom` から)。
  - 横の回り込み (start・end・inside・outside・center・alternate): 置いた所 (アンカーの行) の高さで、段の端に置き、後ろの行が避ける。
- 置いた本文を後から組み直す仕組みは無い (`before` は、本文を押し下げるだけで済む。横幅を狭める回り込みは、置いた行を組み直せない)。

## 2. 説明書の要約 (読む値)

- `axf:float-x`: none・start・end・left・right・center・inside・outside・alternate・column-outside (top・bottom は縦書き)。
  alternate は、最初の段なら end・最後の段なら start・段の外なら center。column-outside は、最後の段なら end・ほかは start。
- `axf:float-y`: none・before・after・top・bottom・center・anchor (left・right・inside・outside は縦書き)。anchor はアンカーの高さ。
- `axf:float-reference`: auto・normal (いまの参照領域)・page (region-body の全体)・multicol (段組の領域。段をまたげる)・column (段)。
- `axf:float-move`: auto (float-y が none なら keep、ほかは auto-next)・next (次の段・ページへ)・auto-next (入らなければ次へ)・
  auto-move (auto-next に加え、アンカーと前後の本文も動く)・keep (アンカーと同じ段・ページ。入らなければアンカーの前で区切る)・
  keep-float・after-edge・ページ番号の整数。
- `axf:float-wrap`: auto (float-x が none でなければ wrap、none なら skip)・wrap (回り込む)・skip (float の高さの範囲に本文を置かない)。
- `axf:float`: 上の 5 つの一括指定 (順は自由)。物理の値 (left・top など) を x と y に振り分ける規則は説明書のとおり。
- `axf:float-margin-x`・`-y` (本文との間)・`axf:float-offset-x`・`-y` (揃える端からのずれ。百分率は参照領域から float の大きさを引いた長さに対して)。
- 両方の軸が none なら、浮かせずに、その場に置く。

## 3. 作り (案)

### 3.1 読み込み (xslfoImport.ts)

一括指定と個別の指定を読み、`LFloat.ah = { x, y, ref, move, wrap, marginX, marginY, offsetX, offsetY }` にする (値の名前は説明書の語のまま)。
組版がまだ組まない値 (下の 3.3) は、名前と値で未対応として件数に出す (知らない値と同じ扱いで、黙って捨てない)。

### 3.2 組版の置き方 (layoutEngine.ts)

| float-y | float-x | 置く所 | いまの仕組みとの対応 |
|---------|---------|--------|----------------------|
| none | start・end・left・right・inside・outside・center | アンカーの行の高さ、参照領域 (column なら段、page・multicol なら region-body) の x の端 | いまの横の回り込み。page・multicol は段の外の位置に置き、回り込むのはアンカーの段だけ (説明書の制限と同じ) |
| none | alternate・column-outside | 同上。段の番号で側を決める | alternate は既にある。column-outside を足す |
| before・top | none | 参照領域の上。本文はその下 | column は `before` (段)、page・multicol は全段を貫く上端 (pageLevel) |
| after・bottom | none | 参照領域の下 (脚注の上) | column は `after`。page・multicol は全段を貫く下端の領域を足す |
| before・after・top・bottom・center | none 以外 | 参照領域の上端・下端・中央の、x の側の角 | **新しい**: 段の中の決まった高さの回り込み (下の 3.2.1) |
| anchor | 何でも | アンカーの高さ | float-y が none と同じ (move の既定だけが違う) |

#### 3.2.1 段の中の決まった高さの回り込み

組版は、置いた行を組み直せないので、float の上端がいまの段の、もう本文を置いた高さより上に来るとき (上端・中央の float が、
段の途中で現れたとき) は、いまの段には置かず、次の段 (段組でなければ次のページ) の頭に送る (auto-next と同じ結果。auto-move の
「前の本文も動く」は組まない)。まだ本文を置いていない高さに来るとき (下端の float・段の頭で現れた上端の float) は、いまの段に置き、
その高さから後ろの行が避ける (横の回り込みと同じ避け方)。page・multicol の上端・下端の float は、重なる段のどれでも避ける。

### 3.3 送り方 (axf:float-move)

- auto・auto-next・auto-move: 入らなければ次の段・ページ (auto-move も auto-next と同じに組み、知らせる)。
- next: いつも次の段・ページ。keep・keep-float: 入らなければアンカーの前で区切り、アンカーと float を次の段・ページへ送る。
- after-edge・整数 (ページ番号): 未対応として件数に出し、auto として組む。

### 3.4 組まないもの (知らせて近い組み方)

- `axf:float-centering-*`・`axf:float-min-wrap-*`・`axf:float-breaking-y`・`axf:float-float-margin-*`: 未対応として件数に出す。
- 段をまたぐ幅 (gr の単位) の multicol の float: 段組の領域の全体の幅として組む。

## 4. 確かめ

- アンテナハウスの見本 7 つ (上) を、`--compat antenna` と見本と同じ書体で組み、`scripts/compare-pdf.mjs` で前と後の画素の差を比べる。
- 試験: 値の読み (一括指定の振り分け)、表 3.2 の各行の置く位置、3.2.1 の次の段への送り、float-move の next・keep。
- `npm run compare:base` で、axf:float-* を書いていない文書が変わらないことを確かめる。

## 5. 分かれ目 (取りまとめ役に尋ねる)

1. 段の途中で現れた上端・中央の float (3.2.1): 次の段・ページへ送る (勧め。組み直しが要らない) か、いまの段の本文を組み直す
   (アンテナハウスに近いが、段の中身を組み直す仕組みが要り、大きい)。
2. 組まない値 (3.4) を未対応として件数に出すか、近い値で組んで知らせだけにするか (勧め: 件数に出す。いまの扱いと同じ)。

## 6. 作ったもの (0.9.0 の束 P)

取りまとめ役の答え (D-183): 1 は送る (勧めのとおり)、2 は、説明書と見本に合わせて組めるものは組み、難しいものは理由を書く。

- 読み込み: 一括指定と個別の指定 (3.1)。`LFloat.atY` (段の角)・`LFloat.ahPlace` (next・skip・margin・offset・min-wrap-x・centering-x)・`LFloat.beforeInColumn`。
- 組版: `Flow.cornerY` が角の高さを決め、もう本文を置いた高さより上なら送る。送られた先 (`placingDeferred`) と、1 つの箱に組む段組の最後の段 (`FlowPages.lastColumn`) では送らない。
- 続きで作ったもの: float-move の keep・keep-float (アンカーを段落の頭とみなし、入らなければ段落の前で区切る)、段落の途中に書いた横の float を
  書いた所の行に置く (CSS の float と同じ lineFloats)、float の高さに中身の上下の margin・枠・パディングを数える、block-container の中の要素が
  コンテナの start-indent を受け継ぐ (互換モードも)。

## 7. 残りを作る設計 (D-147: 送らずに 0.9.0 で作る)

7.2 は案 b (D-187: 空のページを足す。ContinuationGuard に、足すページの数 (1,000 ページまで) を数える)、7.4 は案 a (段落を組む前に、float を置かずに測ったアンカーの行の下端に、float の下端をそろえて先に置く) で作った。7.5 は、空の段・ページにも入らない上端の float を、段・ページを改めてから中身を本文と同じに組む形で作った (Flow.placeFloat の ahBreakY)。7.1 と 7.3 (段の角の float) も作った (`ahLength`・`Flow.cornerY`・`anchorFloat` の min-wrap-y の帯)。7.6 は、1 つの箱に組む段組 (段組のコンテナー) の中を作った
(`LFloat.spanGr`・`FlowInit.columnGeom`・`Flow.placeSpanFloat`・`Flow.spanBands`。HTM-192 の CSS の float: multicol top も同じ)。ページの段組 (region-body の段) も、段の流れに columnGeom (ページごとの段の数と段間) を渡して作った (帯はページの番号ごと)。

まだ組まないものを、作る順に並べる。どれも件数に出すのをやめるのは、作ったときだけ。

### 7.1 百分率の値 (小)

読み込みでは、float-margin・float-offset・float-min-wrap-x・float-centering-x の百分率を `{ pct }` のまま `LFloat.ahPlace` に持ち、
組版 (`anchorFloat`) で解く: margin・min-wrap・centering は包含ブロック (段) の行の進む方向の長さ (`rootI`) に対して、
offset は「包含ブロックの長さ − float の大きさ (`outerI`)」に対して (説明書のとおり)。y の側 (float-offset-y・margin-y) は、段の高さ
(`limit − footReserve − beforeUsed`) に対して。

### 7.2 float-move のページ番号 (小)

`LFloat.ahPlace.page = n` (論理のページ番号)。`anchorFloat` で、いまのページの番号 (page-sequence の中の番号。`pages.pageNumber`) が n より
小さければ送り (`deferredFloats`)、送られた先 (新しいページの頭) でも番号が n に届かなければ、また送る。文書の終わりまで届かなければ、
最後のページに置く (説明書は空のページを足すとするが、足すのは「空のページを足して送る」仕組みが要るので、最後のページに置いて知らせる。
分かれ目: 下の 8 の 1)。float-y が none のときと、n がアンカーのページより小さいときは auto と同じ (説明書のとおり)。

### 7.3 float-min-wrap-y・float-centering-y (中)

段の角の float (atY) で、float の上か下に残る本文の高さを見る。
- 下: 段の下端 − float の下端 (margin-y を含む) が min-wrap-y より小さければ、float の下に本文を置かない (回り込みの帯を段の下端まで伸ばす)。
- 上: float の上端 − いまの位置 (もう本文を置いた所) が min-wrap-y より小さければ、その間に本文を置かない (帯を、いまの位置から始める)。
- centering-y: 上か下の残りが centering-y (auto なら min-wrap-y) より小さければ、float を段の上下の中央に置く (中央がもう本文を置いた所より上なら、
  上の規則どおり次の段へ送る)。
組み直しが要らないのは、本文を置く前に (float を置くときに) 帯を決めるため。アンカーの高さの float (float-y が none) の min-wrap-y は、
説明書のとおり auto-next・auto-move のときだけ効くので、残りが小さければ次の段へ送る形で作る。

### 7.4 float-move の after-edge (中)

float-y が none のとき、float の下端をアンカーの行の下端にそろえる。組版は置いた行を組み直さないので、float を置くとき
(アンカーの行の前) に、float の高さの分だけ前の行が残っている所 (同じ段の中で、アンカーより上に float の高さ以上の行がある) なら、
段落の行を、float の上端から組み直す仕組みが要る。作り: アンカーを含む段落を、float の上端の位置から組み直す (段落の頭の位置を
覚えておき、`Flow` の「段落を組み直す」口 (行の分け直し。keep の試し組みと同じ写しを使う) で組み直す)。段落の頭より上へは動かさない
(段落より前の中身は動かさない。それより高い float は、段落の頭に置く)。

### 7.5 float-breaking-y (大)

段の上端・下端の float (float-x が none、float-y が before・after) が段に入らないとき、float の中身をページで分ける。
前方 float (before) の中身を、表のセルの行の分け方 (`splitRow` と同じ、組んだ箱を高さで分ける) で分け、続きを次のページの頭の前方 float にする。
centering-y は none とみなす。作る順の最後。
アンカーの高さの横の float (作った): float の箱と中身を、float の幅のブロックとして段・ページの高さで分けて組み (段組の paginated な流れ)、断片ごとに横の float にする。
最初の断片はいまの位置 (残りが 1 行に満たなければ次の頭)、続きは前の断片を置いた次の段・ページの頭 (FloatBox.chain)。
上端の角の横の float (作った): 同じ仕組みで、最初の断片を段の上端の角 (もう本文を置いた段なら次の段・ページの上端) に、続きを次の段・ページの上端の同じ角に置く。
分けた断片の centering-y は none (説明書の float-breaking-y の項)。中央・下端の角の float は、説明書が float-y の before だけを分けるとしているので、分けない (件数に出す)。

### 7.7 同じ角の float を横に並べる (作った)

説明書は float-float-margin-x を「横に隣り合う float との間」としていて、同じ角の float が横に並ぶことがあると読めるが、並べる条件と向きは書いていない
(見本にも横に並ぶ例は無い)。CSS の float の並べ方 (CSS 2.1 §9.5.1 の規則 2・3・7) に合わせ、同じ側・同じ角 (上端・中央・下端) の float で、
箱の高さの範囲が重なるものがあり、その内側の端から float-float-margin-x (auto は float-margin-x。float-margin-x を超えない) を空けて段の幅に入るなら、
前の float の内側 (start の側なら end の側) に並べる (`Flow.placeBeside`)。もう本文を置いた高さより上に来るとき (置いた行を組み直さない) と、
段の幅に入らないときは、いままでどおり前の float の下へ積む (cornerY)。アンカーの高さの float は、いままでどおり縦に積む
(アンカーの高さの float の float-float-margin-x は読まない)。

### 7.6 page・multicol の参照領域の全体の角と gr の単位 (大。HTM-192 と同じ仕組み)

段組のページ・段組のコンテナで、float を段の外 (全段の領域) の角に置き、重なる段のどれでも本文が避ける。
- 置く所: 全段の領域の上端・中央・下端と、x の側の端。幅の gr は、段と段間を交互に数える単位 (1gr = 1 段、2gr = 1 段 + 段間、
  3gr = 2 段 + 段間。見本 axf-float-multicol-1 の「3gr で 2 段抜き」「5gr で 3 段抜き」と合う)。
- 避け方: 段ごとに「段の上端から始まる回り込みの帯」を持たせる (いまの段の Flow の `floats` に、ページを組み始めるときに入れる。
  段の Flow はページの頭で作り直すので、ページの段組の器 (`layoutColumnPass`) が、ページに置く全段の float を覚え、段を開くたびに帯を渡す)。
- HTM-192 (CSS の、一部の段をまたぐ float。段ごとに始まりの高さが違う段組) も同じ帯で作れる: またぐ段にだけ、上端の帯を入れる
  (いまは全段をまたぐブロックに置き換えている)。
- 段の途中に現れた float は、7.3 と同じく、もう本文を置いた段に重なるなら次のページへ送る。

## 8. 分かれ目 (取りまとめ役に尋ねる。勧めは a)

1. 7.2 の、ページ番号が文書のページの数より大きいとき: (a) 最後のページに置いて知らせる (勧め。空のページを足す仕組みが要らない)、
   (b) 説明書のとおり空のページを足す。
2. 7.4 の after-edge: (a) アンカーを含む段落だけを組み直す (勧め)、(b) 組み直さず、アンカーの行の下に置く (近似)。

- 組まないもの (件数に出す) と理由 (7 を作るまで):
  - page・multicol の参照領域の全体の角と、gr の単位の幅: 段の流れの外に置く領域と、複数の段の行が避ける仕組みが要る (段組のページの pageLevel は上端だけ)。
  - float-float-margin: y は作った (同じ側に積む float は、前の float の箱の下端から、この間を空ける)。x は、同じ角に横に並べる float の間 (7.7)。
