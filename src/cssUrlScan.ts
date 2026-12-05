/**
 * cssUrlScan — CSS の値の中の url(…) を、入力の長さに比例した手間で探す。
 *
 * 読み方 (CSS Values 4 §4.5.1・CSS Syntax 3 §4.3.6): url( の後ろの空白を飛ばし、引用符 (" か ') で始まれば、同じ引用符までが中身
 * (中身には、もう一方の引用符・括弧・空白を書ける。data:image/svg+xml,<svg xmlns='…'> のような SVG の data: の URL)。
 * 引用符で始まらなければ、最初の ) までが中身 (引用符・括弧を含まない。前後の空白を除く)。中身が空なら url() と見なさない。
 * 前は正規表現 /url\(\s*["']?([^"')]+)["']?\s*\)/ で、引用符の中のもう一方の引用符で中身が終わり、背景の SVG の data: の URL が、
 * 警告なしに描かれなかった。
 *
 * 細工した値 (閉じない url(" を 20 万回並べた 800KB など) で、開始の位置ごとに値の終わりまで読んで長さの 2 乗の手間にならないように、
 * 引用符と ) を探した結果を覚えておく (開始の位置は前へしか進まないので、前に探した位置より手前から探すときは、前の結果がそのまま答え)
 */

import { trimCss } from './whitespace';

type UrlMatch = RegExpExecArray;

const isSpace = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x0b || c === 0xa0 || c === 0xfeff || (c >= 0x2000 && c <= 0x200a) || c === 0x1680 || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;

/** v の中の、位置 from から先の最初の字 ch の位置 (無ければ -1)。前の結果を覚え、手前から探し直さない */
function finder(v: string): (ch: string, from: number) => number {
  const memo = new Map<string, { from: number; at: number }>();
  return (ch, from) => {
    const m = memo.get(ch);
    if (m && from >= m.from && (m.at < 0 || from <= m.at)) return m.at;
    const at = v.indexOf(ch, from);
    memo.set(ch, { from, at });
    return at;
  };
}

/** 位置 i の url( から、url(…) を読む。読めなければ null */
function matchAt(v: string, i: number, find: (ch: string, from: number) => number): UrlMatch | null {
  let j = i + 4;
  while (j < v.length && isSpace(v.charCodeAt(j))) j++;
  let body: string;
  let end: number;
  const q = v[j];
  if (q === '"' || q === "'") {
    const close = find(q, j + 1);
    if (close < 0) return null;
    body = v.slice(j + 1, close);
    let k = close + 1;
    while (k < v.length && isSpace(v.charCodeAt(k))) k++;
    if (v[k] !== ')') return null;
    end = k + 1;
  } else {
    const close = find(')', j);
    if (close < 0) return null;
    body = trimCss(v.slice(j, close));
    if (/["'(]/.test(body)) return null;
    end = close + 1;
  }
  if (!body) return null;
  const m = [v.slice(i, end), body] as unknown as UrlMatch;
  m.index = i;
  m.input = v;
  return m;
}

/** v の中の最初の url(…)。[0] は url(…) の全体、[1] は中身 (引用符を外したもの)。無ければ null */
export function firstCssUrl(v: string): UrlMatch | null {
  const find = finder(v);
  for (let i = v.indexOf('url('); i >= 0; i = v.indexOf('url(', i + 1)) {
    const m = matchAt(v, i, find);
    if (m) return m;
  }
  return null;
}

/** v の全体が url(…) 1 つか。そうなら一致を返す */
export function wholeCssUrl(v: string): UrlMatch | null {
  if (!v.startsWith('url(')) return null;
  const m = matchAt(v, 0, finder(v));
  return m && m[0].length === v.length ? m : null;
}
