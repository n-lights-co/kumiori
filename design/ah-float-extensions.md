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
- 組まないもの (件数に出す) と理由:
  - page・multicol の参照領域の全体の角と、gr の単位の幅: 段の流れの外に置く領域と、複数の段の行が避ける仕組みが要る (段組のページの pageLevel は上端だけ)。
  - float-move の keep・keep-float (アンカーの前で区切る): アンカーの行を置いた後で区切り直す仕組みが要る。after-edge (下端をアンカーにそろえる): 置いた行の組み直しが要る。
    ページ番号: 空のページを足して送る仕組みが要る。
  - float-min-wrap-y・float-centering-y: 前後の本文の高さで float を動かすので、組み直しが要る。float-breaking-y: float の中身をページで分ける仕組みが要る。
  - float-float-margin: 積んだ float の間は、もう float-margin-y が空く (auto と同じ)。本文との間より狭くする値は組まない。
  - 百分率の値: 包含ブロックの大きさ (offset は、それから float の大きさを引いた長さ) を、読み込みでは知らない。
