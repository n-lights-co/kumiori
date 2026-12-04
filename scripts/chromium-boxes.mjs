/**
 * chromium-boxes — Chromium と箱の位置を比べる部品 (test/chromiumBoxes.ts と scripts/layout-chromium-fuzz.mjs が使う)。
 *  - kumioriBoxesOf: Kumiori で組んだエリアツリーの 1 ページ目から、背景の色ごとの箱 ([x, y, 幅, 高さ]。pt) を集める
 *  - measureInChromium: Chromium のページで、背景の色ごとの箱を測る (page.evaluate に渡す関数。fragments が真なら、分かれた箱を getClientRects で 1 つずつ)
 *  - boxDiffs: 2 つの箱の集まりを比べ、許す差 (tol pt) を超えた箱を返す
 */

/** Kumiori で組んだ、背景の色ごとの箱 ([x, y, 幅, 高さ]。pt。1 ページ目)。childrenOf はライブラリの関数 */
export function kumioriBoxesOf(areaTree, childrenOf) {
  const out = {};
  const sh = areaTree.sheets[0];
  if (!sh) return out;
  // 180° 回した領域 (sideways-lr の行: Area.orientation) の中の箱は、その領域の中で点対称に置き直す (描画と同じ)
  const rec = (a, ox, oy, sink) => {
    const x = ox + (a.x ?? 0);
    const y = oy + (a.y ?? 0);
    const key = a.backgroundColor && a.backgroundColor !== 'transparent' ? String(a.backgroundColor).toLowerCase() : undefined;
    if (key && a.type !== 'line' && a.type !== 'inline') sink.push({ key, b: [x, y, a.width ?? 0, a.height ?? 0] });
    const inner = a.orientation === 180 ? [] : sink;
    for (const c of childrenOf(a)) rec(c, x + (a.padding?.left ?? 0) + (a.border?.left?.width ?? 0), y + (a.padding?.top ?? 0) + (a.border?.top?.width ?? 0), inner);
    if (a.orientation === 180) for (const k of inner) sink.push({ key: k.key, b: [2 * x + (a.width ?? 0) - k.b[0] - k.b[2], 2 * y + (a.height ?? 0) - k.b[1] - k.b[3], k.b[2], k.b[3]] });
  };
  const all = [];
  rec(sh.page, 0, 0, all);
  for (const { key, b } of all) (out[key] ??= []).push(b.map((v) => Math.round(v * 100) / 100));
  return out;
}

/**
 * Chromium のページの中で動かす関数: 背景の色のある要素の箱 (pt。px × 0.75)。fragments が真なら、要素の分かれた箱 (段・行をまたいだもの) を、
 * getClientRects で 1 つずつ数える (偽なら getBoundingClientRect の 1 つ)
 */
export function measureInChromium(fragments) {
  const r = {};
  for (const el of document.querySelectorAll('[style*="background"]')) {
    const c = getComputedStyle(el).backgroundColor;
    const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c);
    if (!m) continue;
    const hex = '#' + [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, '0')).join('');
    const rects = fragments ? [...el.getClientRects()] : [el.getBoundingClientRect()];
    for (const b of rects) (r[hex] ??= []).push([b.x, b.y, b.width, b.height].map((v) => Math.round(v * 0.75 * 100) / 100));
  }
  return r;
}

/**
 * 見本の箱を、Chromium で測った箱と比べ、TOL pt を超えて違う箱を返す (relative の見本は、最初の色の最初の箱からの位置で比べる)。
 * inlineOnly は、行の中の箱を行の向きの位置と長さだけで比べる (真なら横書きの x と幅、'vertical' なら縦書きの y と高さ)。
 * countMismatch が真なら、色ごとの箱の数の違い (Kumiori にだけある箱) も返す。ignoreEmpty が真なら、幅か高さが 0 の箱 (背景を描かない) を比べない
 */
export function boxDiffs(want, got, tol, relative = false, inlineOnly = false, countMismatch = false, ignoreEmpty = false) {
  if (ignoreEmpty) {
    // 幅か高さが 0 の箱 (背景を描かない。印刷に関わらない) は比べない
    const drop = (m) => Object.fromEntries(Object.entries(m).map(([c, bs]) => [c, bs.filter((b) => b[2] > 0.01 && b[3] > 0.01)]).filter(([, bs]) => bs.length));
    want = drop(want);
    got = drop(got);
  }
  const first = Object.keys(want)[0];
  const shift = (b, o) => (b && relative && o ? [b[0] - o[0], b[1] - o[1], b[2], b[3]] : b);
  const bad = [];
  for (const [c, want0] of Object.entries(want)) {
    const g = got[c] ?? [];
    want0.forEach((w0, k) => {
      const w = shift(w0, want[first][0]);
      const b = shift(g[k], got[first]?.[0]);
      if (!b || b.some((v, i) => (!inlineOnly || i % 2 === (inlineOnly === 'vertical' ? 1 : 0)) && Math.abs(v - w[i]) > tol)) bad.push(`${c}: Chromium ${JSON.stringify(w)} / Kumiori ${JSON.stringify(b)}`);
    });
    if (countMismatch && g.length > want0.length) bad.push(`${c}: Kumiori の箱が多い (Chromium ${want0.length}・Kumiori ${g.length}): ${JSON.stringify(g.slice(want0.length))}`);
  }
  return bad;
}
