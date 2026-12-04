/**
 * 表の、行をまたぐセル (rowSpan) の広がりの上限。
 *
 * 行をまたぐセルは、またいだ行ごとに列を 1 つ占める。「<tr><td rowspan="65534">x</td><td>y</td></tr>」を n 行並べた表 (n 行で約 45n バイト) は、
 * どの行のセルも表の終わりまで伸びるので、列が n 本、セルの占めるマスが n² / 2 個になり、2000 行 (90KB) でメモリを使い切った
 * (マスごとに、罫線の重ね合わせ・改ページのときの続きのセルを作る)。
 *
 * そこで、
 *  - rowSpan を、行グループ (header・body・footer) の残りの行数で切る。HTML Living Standard §4.9.12 (Forming a table) の
 *    「algorithm for processing rows」・「algorithm for ending a row group」は、行グループの終わりで、下へ伸びるセルを止める。
 *    XSL 1.1 §7.28.14 number-rows-spanned は、行グループ (table-body・table-header・table-footer) をまたぐかを定めていないが、
 *    見出し・フッターはページごとに繰り返す別のまとまり (§6.7.6・§6.7.7) なので、この実装は元から行グループの中で切っている
 *    (tableBorders.ts の placeCells)。ここで先に切っても、結果は変わらない。
 *  - 1 つの表で、またいだ先のマス ((rowSpan − 1) × colSpan の合計) を、MAX_SPANNED_SLOTS + セルの数 × SPANNED_SLOTS_PER_CELL までにする。
 *    超える分のセルは、残りの分だけまたぐ (0 なら、またがない)。
 */
import { limits } from './limits';
import type { LTable, LTableCell, LTableRow } from './types';
import { copySourceRef } from './sourceRef';

/**
 * またいだ先のマスの数の、表ごとの上限 (定数の分)。実在の表では、またいだ先のマスは、行の数の数倍 (見出しの列のセルが下の行をまたぐ・
 * 区分のセルが数十行をまたぐ) に収まる。2 万マスは、1 万行の表で、どの行も 2 列ぶんが上からまたがれている大きさ (これにセルの数に比例する分を足す)
 */
export const MAX_SPANNED_SLOTS = 20_000;
/** セル 1 つあたりに足す分 (大きな表ほど、またいだ先のマスも多くてよい。入力の大きさに比例する分は増幅にならない) */
export const SPANNED_SLOTS_PER_CELL = 4;

/** 表 → 切った表 (同じ表は 1 度だけ調べる) */
const done = new WeakMap<object, { table: LTable; cut: boolean }>();

/**
 * 表の rowSpan を、行グループの残りの行数と、またいだ先のマスの上限で切った表を返す (cut: 上限で切ったセルがあれば true。呼ぶ側が警告を出す)。
 * 入力の表は書き換えない (読み込みの結果は、組み直しで再利用するので変えずに残す)。切るセルがあれば、そのセルと、それを含む行・行グループ・表を写す
 * (写した物には、入力の場所を引き継ぐ)。切るセルが無ければ、同じ表を返す。同じ表は 1 度だけ調べる
 */
export function limitTableSpans(table: LTable): { table: LTable; cut: boolean } {
  const hit = done.get(table);
  if (hit) return hit;
  const result = limitTableSpans0(table);
  done.set(table, result);
  return result;
}

function limitTableSpans0(table: LTable): { table: LTable; cut: boolean } {
  const keys = ['header', 'body', 'footer'] as const;
  let cells = 0;
  let spanning = false;
  for (const k of keys)
    for (const r of table[k]?.rows ?? []) {
      cells += r.cells.length;
      if (!spanning) for (const c of r.cells) if ((c.rowSpan ?? 1) > 1) spanning = true;
    }
  if (!spanning) return { table, cut: false };
  let budget = limits().tableSpannedCells + cells * SPANNED_SLOTS_PER_CELL;
  let cut = false;
  let out: LTable | undefined;
  for (const k of keys) {
    const group = table[k];
    const rows = group?.rows;
    if (!rows) continue;
    let newRows: LTableRow[] | undefined;
    for (let r = 0; r < rows.length; r++) {
      let newCells: LTableCell[] | undefined;
      const rowCells = rows[r].cells as LTableCell[];
      for (let c = 0; c < rowCells.length; c++) {
        const cell = rowCells[c];
        const rs = cell.rowSpan ?? 1;
        if (!(rs > 1)) continue;
        const cs = Math.max(1, cell.colSpan ?? 1);
        let n = Math.min(rs, rows.length - r);
        if ((n - 1) * cs > budget) {
          n = 1 + Math.floor(budget / cs);
          cut = true;
        }
        budget -= (n - 1) * cs;
        if (n === rs) continue;
        (newCells ??= rowCells.slice())[c] = cellCopy(cell, n);
      }
      if (newCells) (newRows ??= rows.slice())[r] = rowCopy(rows[r], newCells);
    }
    if (newRows) (out ??= withRef(table, { ...table }))[k] = withRef(group, { ...group!, rows: newRows }) as never;
  }
  return { table: out ?? table, cut };
}

const withRef = <T extends object>(from: unknown, to: T): T => (copySourceRef(from, to), to);
/**
 * 写したセルと行は、元の物ごとに覚えて使い回す (組版は、試しの組み (表を写して組むもの) でも同じ表を何度も組むので、そのたびに新しいセルを作ると、
 * セルを鍵にする組版の覚え (段落の行分けなど) が当たらなくなる)
 */
const cellCopies = new WeakMap<LTableCell, LTableCell>();
const rowCopies = new WeakMap<LTableRow, LTableRow>();
function cellCopy(cell: LTableCell, n: number): LTableCell {
  const hit = cellCopies.get(cell);
  if (hit && (hit.rowSpan ?? 1) === n) return hit;
  const copy = withRef(cell, { ...cell } as LTableCell);
  if (n > 1) copy.rowSpan = n;
  else delete copy.rowSpan;
  cellCopies.set(cell, copy);
  return copy;
}
function rowCopy(row: LTableRow, cells: LTableCell[]): LTableRow {
  const hit = rowCopies.get(row);
  if (hit && hit.cells.length === cells.length && hit.cells.every((c, i) => c === cells[i])) return hit;
  const copy = withRef(row, { ...row, cells });
  rowCopies.set(row, copy);
  return copy;
}
