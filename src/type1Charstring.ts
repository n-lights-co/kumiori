/**
 * type1Charstring — Type 1 の字形の命令 (charstring) を実行して、字の輪郭と送りを作る。
 * Adobe Type 1 Font Format (以下 T1) の第 6 章の命令と、第 8 章の flex (OtherSubrs 0〜2)・字形の切り替え (OtherSubrs 3)。
 * PostScript の書体 (psFonts.ts) と、CharstringType が 1 の CFF の書体 (psCff.ts) が使う。
 * ヒント (hstem・vstem など) は字の形を変えないので読み捨てる。
 */
import type { Seg } from './matrix';

export interface Glyph {
  /** 字の空間の輪郭 */
  segs: Seg[];
  /** 送り (字の空間) */
  wx: number;
  wy: number;
}

export interface CharstringContext {
  /** Subrs の i 番目 (暗号を解いたもの) */
  subr(i: number): Uint8Array | undefined;
  /** seac: StandardEncoding の符号 code の字の命令 (暗号を解いたもの) */
  standardGlyph?(code: number): Uint8Array | undefined;
}

/** Type 1 の字形の命令を実行して、字の輪郭と送りを返す。seacDepth: seac の部品として呼ばれた深さ (自分を参照する字形で再帰が止まらなくならない) */
export function runType1Charstring(cs: Uint8Array, ctx: CharstringContext, seacDepth = 0): Glyph | undefined {
  const segs: Seg[] = [];
  let x = 0;
  let y = 0;
  let wx = 0;
  let wy = 0;
  let sbx = 0;
  let sby = 0;
  let open = false;
  // flex (T1 §8.3): OtherSubrs 1 で始め、2 で rmoveto の点を集め、0 で 2 本の曲線にする
  let flex: Array<[number, number]> | undefined;
  const ps: number[] = []; // PostScript のオペランドスタックの代わり (callothersubr と pop)
  let done = false;
  let calls = 0;
  const moveTo = (nx: number, ny: number) => {
    x = nx;
    y = ny;
    if (flex) {
      flex.push([x, y]);
      return;
    }
    if (open) segs.push({ op: 'Z' });
    segs.push({ op: 'M', x, y });
    open = true;
  };
  const lineTo = (nx: number, ny: number) => {
    x = nx;
    y = ny;
    if (!open) {
      segs.push({ op: 'M', x, y });
      open = true;
      return;
    }
    segs.push({ op: 'L', x, y });
  };
  const curveTo = (dx1: number, dy1: number, dx2: number, dy2: number, dx3: number, dy3: number) => {
    const x1 = x + dx1;
    const y1 = y + dy1;
    const x2 = x1 + dx2;
    const y2 = y1 + dy2;
    x = x2 + dx3;
    y = y2 + dy3;
    if (!open) {
      segs.push({ op: 'M', x: x1, y: y1 });
      open = true;
    }
    segs.push({ op: 'C', x1, y1, x2, y2, x, y });
  };
  // オペランドスタック (部分の命令と共有する。T1 §6.4 callsubr)
  const st: number[] = [];
  const exec = (b: Uint8Array, depth: number): boolean => {
    let i = 0;
    while (i < b.length && !done) {
      if (++calls > 100000) return false;
      const v = b[i++];
      if (v >= 32) {
        if (v <= 246) st.push(v - 139);
        else if (v <= 250) st.push((v - 247) * 256 + b[i++] + 108);
        else if (v <= 254) st.push(-(v - 251) * 256 - b[i++] - 108);
        else {
          st.push((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
          i += 4;
        }
        continue;
      }
      switch (v) {
        case 13: // hsbw
          sbx = st[0];
          wx = st[1];
          wy = 0;
          x = sbx;
          y = 0;
          st.length = 0;
          break;
        case 14: // endchar
          done = true;
          break;
        case 9: // closepath (現在の点は動かさない)
          if (open) {
            segs.push({ op: 'Z' });
            open = false;
          }
          st.length = 0;
          break;
        case 6: // hlineto
          lineTo(x + st[0], y);
          st.length = 0;
          break;
        case 7: // vlineto
          lineTo(x, y + st[0]);
          st.length = 0;
          break;
        case 5: // rlineto
          lineTo(x + st[0], y + st[1]);
          st.length = 0;
          break;
        case 21: // rmoveto
          moveTo(x + st[0], y + st[1]);
          st.length = 0;
          break;
        case 22: // hmoveto
          moveTo(x + st[0], y);
          st.length = 0;
          break;
        case 4: // vmoveto
          moveTo(x, y + st[0]);
          st.length = 0;
          break;
        case 8: // rrcurveto
          curveTo(st[0], st[1], st[2], st[3], st[4], st[5]);
          st.length = 0;
          break;
        case 30: // vhcurveto
          curveTo(0, st[0], st[1], st[2], st[3], 0);
          st.length = 0;
          break;
        case 31: // hvcurveto
          curveTo(st[0], 0, st[1], st[2], 0, st[3]);
          st.length = 0;
          break;
        case 1: // hstem
        case 3: // vstem
          st.length = 0;
          break;
        case 10: {
          // callsubr (入れ子は 10 段まで。T1 §6.4)
          const n = st.pop()!;
          const sb = ctx.subr(n);
          if (!sb || depth >= 10) return false;
          if (!exec(sb, depth + 1)) return false;
          break;
        }
        case 11: // return
          return true;
        case 12: {
          const e = b[i++];
          switch (e) {
            case 0: // dotsection
            case 1: // vstem3
            case 2: // hstem3
              st.length = 0;
              break;
            case 6: {
              // seac (T1 §6.4): アクセントの字を (adx, ady) にずらして重ねる
              const [asb, adx, ady, bchar, achar] = st;
              st.length = 0;
              // 部品の字がさらに seac を使う入れ子は 1 段まで (T1 §6.4 では部品は単純な字。psCff.ts の Type 2 と同じ)
              const base = seacDepth < 1 ? ctx.standardGlyph?.(bchar) : undefined;
              const acc = seacDepth < 1 ? ctx.standardGlyph?.(achar) : undefined;
              if (base) {
                const g = runType1Charstring(base, ctx, seacDepth + 1);
                if (g) segs.push(...g.segs);
              }
              if (acc) {
                const g = runType1Charstring(acc, ctx, seacDepth + 1);
                // アクセントの字の原点は、本体の字の原点から (adx, ady) の位置 (T1 §6.4 seac)
                void asb;
                const ox = adx;
                const oy = ady;
                if (g)
                  for (const s of g.segs) {
                    if (s.op === 'Z') segs.push(s);
                    else if (s.op === 'C') segs.push({ op: 'C', x1: s.x1 + ox, y1: s.y1 + oy, x2: s.x2 + ox, y2: s.y2 + oy, x: s.x + ox, y: s.y + oy });
                    else segs.push({ op: s.op, x: s.x + ox, y: s.y + oy });
                  }
              }
              done = true;
              break;
            }
            case 7: // sbw
              sbx = st[0];
              sby = st[1];
              wx = st[2];
              wy = st[3];
              x = sbx;
              y = sby;
              st.length = 0;
              break;
            case 12: {
              // div
              const d = st.pop()!;
              const n = st.pop()!;
              st.push(n / d);
              break;
            }
            case 16: {
              // callothersubr: arg1 … argn n othersubr#
              const which = st.pop()!;
              const n = st.pop()!;
              const args = st.splice(st.length - n, n);
              if (which === 1) flex = [];
              else if (which === 2) {
                /* rmoveto で点を集めている */
              } else if (which === 0 && flex) {
                // 7 つの点: 基準の点と、2 本の曲線の制御点・終点 (T1 §8.3)
                const p = flex;
                flex = undefined;
                if (p.length >= 7) {
                  if (!open) {
                    segs.push({ op: 'M', x, y });
                    open = true;
                  }
                  segs.push({ op: 'C', x1: p[1][0], y1: p[1][1], x2: p[2][0], y2: p[2][1], x: p[3][0], y: p[3][1] });
                  segs.push({ op: 'C', x1: p[4][0], y1: p[4][1], x2: p[5][0], y2: p[5][1], x: p[6][0], y: p[6][1] });
                }
                // 終わりの点 (絶対の座標) を返す: pop pop setcurrentpoint
                ps.push(args[2], args[1]);
                break;
              } else if (which === 3) {
                // 字形の切り替え: 新しいヒントの Subrs の番号をそのまま返す (T1 §8.1)
                ps.push(args[0]);
                break;
              }
              // それ以外: 引数をそのまま返す
              for (const a of args) ps.push(a);
              break;
            }
            case 17: // pop
              st.push(ps.length ? ps.pop()! : 0);
              break;
            case 33: // setcurrentpoint
              x = st[0];
              y = st[1];
              st.length = 0;
              break;
            default:
              st.length = 0;
          }
          break;
        }
        default:
          st.length = 0;
      }
    }
    return true;
  };
  if (!exec(cs, 0)) return undefined;
  if (open) segs.push({ op: 'Z' });
  void sby;
  return { segs, wx, wy };
}

