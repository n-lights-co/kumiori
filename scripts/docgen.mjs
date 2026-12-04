/**
 * docgen — 確かめの道具が共に使う、文書の生成器 (種を決めた乱数で、いつも同じ文書を作る)。
 *  - scripts/fuzz.mjs (npm run fuzz): 壊す種と、文法から作る入力
 *  - scripts/check-properties.mjs・test/properties.test.ts: 性質の試験 (字の保存と順・同じバイト列・再組版の一致・PDF/UA・箱の大きさ)
 *  - scripts/layout-chromium-fuzz.mjs: Chromium との箱の位置の組み比べ
 * 配る包みには入れない (scripts/ に置く)。
 *
 * 文書は要素の木 (Node) で作り、文字列にして組む。木のままにしておくのは、反例を小さく縮める (reduceTree) ため:
 * 要素を消す・要素を外して子だけ残す・属性やスタイルを 1 つ消す、を落ちる限り繰り返す。
 *
 *   Node = { tag, attrs?: {名前: 値}, style?: {性質: 値}, children?: Node[], text?: string, raw?: string, role?: 'flow' | 'aside' }
 *   text は字の葉 (書き出すときに & < > をエスケープする)。raw はそのまま書く葉 (SVG・MathML などの断片)。
 *   role: 'aside' の付いた要素の字は、性質の試験の「字の順」から除く (脚注・回り込み・絶対配置・表など、描く順が文書の順と違いうるもの。
 *   表は、行がページをまたぐと、行の中のセルの前半を並べた後に、次のページでセルの後半を並べる)。
 *   role: 'overflow' の付いた要素の字は、性質の試験の字の確かめから除く (ページの外へ溢れうるもの: 書字方向の違うブロック
 *   (CSS Writing Modes 3 §7.3 の直交するフロー。ブロックの向きの大きさは中身で決まり、ページの幅を超えうる) と、大きさを決めた XSL-FO の
 *   block-container (中身が溢れても、XSL 1.1 §7.21.2 の overflow の既定 auto は、溢れた中身を見せるか切るかを処理系に任せる) と、
 *   XSL-FO の fo:float (ページより高い float を分けることを、XSL 1.1 §6.10.2 は定めない) と、CSS の絶対配置の箱 (流れの外の箱で、
 *   包含ブロックの位置によってはページの外に出る。CSS 2.1 §9.6・CSS Position 3))。
 */
import { seededRandom, seedOf } from './relayout-check-lib.mjs';

export { seededRandom, seedOf };

const KANA = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん';
const KATA = 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワン';
const KANJI = '組版文字行段落表画像規則入子速度試験頁脚注見出本文図版余白書体数式縦横';
const LATIN = ['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'typesetting', 'kumiori', 'paragraph', 'layout', 'engine', 'page', 'line', 'Wave', 'AVATAR', 'office', 'fjord'];

/** 乱数の便利な関数。int(a, b) は a 以上 b 以下の整数、pick は 1 つ選ぶ、chance(p) は確率 p で真 */
export function tools(seed) {
  const r = typeof seed === 'function' ? seed : seededRandom(seed);
  const int = (a, b) => a + Math.floor(r() * (b - a + 1));
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const chance = (p) => r() < p;
  /** 1 語 (和文はかなと漢字、欧文は語) */
  const word = (lang = 'mix') => {
    const u = r();
    if (lang === 'latin' || (lang === 'mix' && u < 0.3)) return pick(LATIN);
    if (u < 0.75) return Array.from({ length: int(2, 6) }, () => pick(chance(0.2) ? KATA : KANA)).join('');
    return Array.from({ length: int(1, 3) }, () => pick(KANJI)).join('');
  };
  /** およそ n 語の文 (和文の語の間に空白を入れない) */
  const sentence = (n, lang = 'mix') => {
    let s = '';
    for (let k = 0; k < n; k++) {
      const w = word(lang);
      s += /^[a-zA-Z]/.test(w) ? ` ${w} ` : w;
      if (chance(0.08)) s += lang === 'latin' ? '.' : '。';
    }
    return s.replace(/\s+/g, ' ').trim() || 'x';
  };
  let hue = int(0, 359);
  /** 毎回違う色 (#rrggbb。Chromium との組み比べで箱を見分ける) */
  const used = new Set();
  const color = () => {
    for (;;) {
      hue = (hue + 47) % 360;
      const c = hsl(hue, 0.35 + r() * 0.5, 0.3 + r() * 0.45);
      if (!used.has(c)) {
        used.add(c);
        return c;
      }
    }
  };
  return { r, int, pick, chance, word, sentence, color };
}

function hsl(h, s, l) {
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

// ── 木と書き出し

const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** HTML の空の要素 (閉じタグを書かない) */
const VOID = new Set(['br', 'img', 'hr', 'col', 'wbr', 'input']);

/** 木を文字列にする (xml が真なら、空の要素を <x/> で書く) */
export function serialize(node, { xml = false } = {}) {
  if (node.text !== undefined) return escText(node.text);
  if (node.raw !== undefined) return node.raw;
  const attrs = { ...(node.attrs ?? {}) };
  if (node.style && Object.keys(node.style).length) {
    if (xml) Object.assign(attrs, node.style);
    else attrs.style = Object.entries(node.style).map(([k, v]) => `${k}:${v}`).join(';');
  }
  const a = Object.entries(attrs)
    .map(([k, v]) => ` ${k}="${escAttr(v)}"`)
    .join('');
  const kids = (node.children ?? []).map((c) => serialize(c, { xml })).join('');
  if (!xml && VOID.has(node.tag)) return `<${node.tag}${a}>`;
  if (xml && !kids) return `<${node.tag}${a}/>`;
  return `<${node.tag}${a}>${kids}</${node.tag}>`;
}

/** 木の字 (text の葉) を文書の順に集める。{ all: role 'overflow' の中を除いた字, flow: さらに role 'aside' の中を除いた字 } */
export function textOf(node) {
  const all = [];
  const flow = [];
  const walk = (n, aside) => {
    if (n.role === 'overflow') return;
    if (n.text !== undefined) {
      all.push(n.text);
      if (!aside) flow.push(n.text);
      return;
    }
    for (const c of n.children ?? []) walk(c, aside || n.role === 'aside');
  };
  walk(node, false);
  return { all: all.join(''), flow: flow.join('') };
}

/** 木に role の要素があるか */
export function hasRole(node, role) {
  return node.role === role || (node.children ?? []).some((c) => hasRole(c, role));
}

/** 木を深く写す */
export const cloneTree = (n) => structuredClone(n);

/** 木の要素の数 */
export function treeSize(n) {
  return 1 + (n.children ?? []).reduce((s, c) => s + treeSize(c), 0);
}

/** 縮めるときに外さない (子だけを残さない) 要素 */
const STRUCTURAL = /^(table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col|ul|ol|li|dl|dt|dd|ruby|rt|rp|axf:.*|fo:(?!block$|inline$|block-container$|wrapper$|basic-link$).*)$/;

/**
 * 反例を小さく縮める (木の上の delta debugging)。fails(木) が真を返す (まだ落ちる) 限り、
 * (1) 子を消す (2) 要素を外して子だけを親に残す (3) 属性・スタイルを 1 つ消す (4) 字を短くする、を、変わらなくなるまで繰り返す。
 * keep(node) が真の要素は、消さず外さない (文書の根など)。fails は非同期でよい。試した回数の上限は budget
 */
export async function reduceTree(tree, fails, { keep = () => false, budget = 2000 } = {}) {
  let cur = cloneTree(tree);
  let tries = 0;
  const attempt = async (cand) => {
    if (tries++ >= budget) return false;
    if (await fails(cand)) {
      cur = cand;
      return true;
    }
    return false;
  };
  /** 木の中の要素への道 (子の番号の並び) を、前から順に並べる */
  const paths = (n, p = [], out = []) => {
    (n.children ?? []).forEach((c, i) => {
      out.push([...p, i]);
      paths(c, [...p, i], out);
    });
    return out;
  };
  const at = (root, p) => p.reduce((n, i) => n.children[i], root);
  let changed = true;
  while (changed && tries < budget) {
    changed = false;
    // (1) 子を消す (大きな塊から: 後ろの道から試すと、番号がずれない)
    for (const p of paths(cur).reverse()) {
      if (tries >= budget) break;
      const n = at(cur, p);
      // 列の宣言は消さない (消すと、行のセルが列の外に出て、縮める前と違う表になる)
      if (!n || keep(n) || /^(col|colgroup|fo:table-column)$/.test(n.tag ?? '')) continue;
      const cand = cloneTree(cur);
      at(cand, p.slice(0, -1)).children.splice(p[p.length - 1], 1);
      if (await attempt(cand)) changed = true;
    }
    // (2) 要素を外して子を残す (構造の要素は外さない: 表の部分・リストの項目・ルビ・XSL-FO の組の要素。外すと、文書の構文として
    // ありえない形になり、読む側の直し (HTML の表の中の素の字を表の前へ移すなど) で、縮める前と違う文書になる)
    for (const p of paths(cur).reverse()) {
      if (tries >= budget) break;
      const n = at(cur, p);
      if (!n || keep(n) || !n.children?.length || STRUCTURAL.test(n.tag ?? '')) continue;
      const cand = cloneTree(cur);
      const parent = at(cand, p.slice(0, -1));
      parent.children.splice(p[p.length - 1], 1, ...at(cur, p).children.map(cloneTree));
      if (await attempt(cand)) changed = true;
    }
    // (3) 属性・スタイルを消す (根も)
    for (const p of [[], ...paths(cur)]) {
      for (const field of ['style', 'attrs']) {
        const n = at(cur, p);
        for (const k of Object.keys(n?.[field] ?? {})) {
          if (tries >= budget) break;
          if (field === 'attrs' && keep(n) && /^(xmlns|master-name|master-reference|flow-name)/.test(k)) continue;
          const cand = cloneTree(cur);
          delete at(cand, p)[field][k];
          if (await attempt(cand)) changed = true;
        }
      }
    }
    // (4) 字を短くする (半分に)
    for (const p of paths(cur)) {
      if (tries >= budget) break;
      const n = at(cur, p);
      if (n?.text === undefined || n.text.length < 2) continue;
      const cand = cloneTree(cur);
      at(cand, p).text = n.text.slice(0, Math.ceil(n.text.length / 2));
      if (await attempt(cand)) changed = true;
    }
  }
  return { tree: cur, tries };
}

/**
 * 文字列の反例を小さく縮める (ddmin。行で分けてから、字で分ける)。fails(文字列) が真の限り、塊を消していく
 */
export async function reduceText(text, fails, { budget = 1500 } = {}) {
  let tries = 0;
  const ddmin = async (parts, join) => {
    let n = 2;
    while (parts.length >= 2 && tries < budget) {
      const size = Math.ceil(parts.length / n);
      let reduced = false;
      for (let i = 0; i < parts.length && tries < budget; i += size) {
        const cand = [...parts.slice(0, i), ...parts.slice(i + size)];
        tries++;
        if (cand.length && (await fails(join(cand)))) {
          parts = cand;
          n = Math.max(n - 1, 2);
          reduced = true;
          break;
        }
      }
      if (!reduced) {
        if (n >= parts.length) break;
        n = Math.min(parts.length, n * 2);
      }
    }
    return parts;
  };
  let cur = text;
  const lines = cur.split(/(?<=\n)/);
  if (lines.length > 1) cur = (await ddmin(lines, (p) => p.join(''))).join('');
  // タグの境で分けて縮める (< の前で切る)
  const tags = cur.split(/(?=<)/);
  if (tags.length > 1) cur = (await ddmin(tags, (p) => p.join(''))).join('');
  if (cur.length <= 4000) cur = (await ddmin([...cur], (p) => p.join(''))).join('');
  return { text: cur, tries };
}

/**
 * バイト列の反例を小さく縮める (ddmin。塊を消すのではなく、元に戻す: 壊したバイトの並びのうち、落ちるのに要るものだけを残す)。
 * ops は壊し方の並び (applyOps で元のバイト列に当てる)。fails(ops) が真の限り、ops を減らす
 */
export async function reduceOps(ops, fails, { budget = 400 } = {}) {
  let parts = ops;
  let n = 2;
  let tries = 0;
  while (parts.length >= 2 && tries < budget) {
    const size = Math.ceil(parts.length / n);
    let reduced = false;
    for (let i = 0; i < parts.length && tries < budget; i += size) {
      const cand = [...parts.slice(0, i), ...parts.slice(i + size)];
      tries++;
      if (await fails(cand)) {
        parts = cand;
        n = Math.max(n - 1, 2);
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      if (n >= parts.length) break;
      n = Math.min(parts.length, n * 2);
    }
  }
  return { ops: parts, tries };
}

// ── HTML の文書

/**
 * 文書の形 (profile):
 *  - 'flow': 字の順が文書の順と同じになるはずの組み方だけ (ブロック・行内・リスト・表・段組・改ページ・縦書き・両端揃え・字間)
 *  - 'mixed': flow に加えて、回り込み・flex (順の入れ替え)・grid・相対と絶対の配置・ルビ・脚注・::before の生成した字・SVG・MathML・画像
 *    (字の順は確かめず、字の数だけを確かめる。並べ替える要素は role 'aside')
 *  - 'fuzz': mixed に加えて、極端な値 (大きな・負の・0 の長さ、深い入れ子、長い語、ページより大きな箱) を混ぜる
 */
export const HTML_PROFILES = ['flow', 'mixed', 'fuzz'];

/**
 * 種を決めた乱数の HTML の文書。{ kind: 'html', tree (body の木), css, text (文書の文字列), files, features (使った組み方の名前) } を返す。
 * size は文書の量のおよその目安 (ブロックの数)
 */
export function htmlDoc(seed, { profile = 'flow', size = 12 } = {}) {
  const t = tools(seed);
  const { int, pick, chance, sentence, color } = t;
  const features = new Set();
  const extreme = profile === 'fuzz';
  const mixed = profile !== 'flow';
  const len = () => (extreme && chance(0.15) ? pick(['0', '-5px', '1e6px', '200%', 'calc(100% - 3em)', '0.1px', '-1em', '99999pt', 'auto']) : pick([`${int(0, 24)}px`, `${int(0, 3)}em`, `${int(0, 30)}%`, '0', 'auto']));
  const pad = () => (extreme && chance(0.1) ? pick(['-4px', '1e5px', '0']) : `${int(0, 12)}px`);
  const doc = { vertical: chance(profile === 'flow' ? 0.12 : 0.18), columns: chance(0.18), justify: chance(0.4) };
  if (doc.vertical) features.add('vertical-rl');
  if (doc.columns) features.add('columns');

  /** 行内の中身 (字と行内の要素) */
  // 表のセルの中 (inCell) には、極端な値を混ぜる形 (fuzz) のほか、折り返せない箱 (inline-block・SVG・数式) と長い親文字のルビを作らない (セルの最小の幅の和が
  // 本文より広い表は、ページの外へはみ出してよい: CSS 2.1 §17.5.2。その字は PDF から失われる)
  const inline = (depth) => {
    const out = [];
    const n = int(1, 4);
    for (let k = 0; k < n; k++) {
      const u = t.r();
      if (u < 0.55 || depth > 3) out.push({ text: sentence(int(2, extreme && chance(0.1) ? 60 : 14)) });
      else if (u < 0.75) {
        const tag = pick(['span', 'em', 'strong', 'b', 'i', 'code', 'small', 'sub', 'sup', 'a', 'mark']);
        const el = { tag, children: inline(depth + 1) };
        if (tag === 'a') el.attrs = { href: '#h1' };
        if (chance(0.4)) el.style = { ...(chance(0.5) ? { 'background-color': color() } : {}), ...(chance(0.4) ? { 'letter-spacing': pick(['0.1em', '2px', '-0.05em']) } : {}), ...(chance(0.3) ? { 'font-size': pick(['80%', '120%', '1.5em']) } : {}) };
        if (chance(0.2)) el.style = { ...el.style, border: `${int(1, 3)}px solid ${color()}`, padding: `0 ${int(0, 4)}px` };
        out.push(el);
        features.add(`inline:${tag}`);
      } else if (u < 0.82) {
        out.push({ tag: 'br' });
      } else if (mixed && u < 0.88) {
        // ルビ (字の順は確かめない)。表のセルの中 (極端な値を混ぜる形のほか) は、親文字を 2 字までにする (グループルビは行の中で分けない
        // (JLREQ 3.3)。長い親文字はセルの最小の幅を広げ、狭いページで表がページの外へはみ出す)
        const base = t.word('ja');
        out.push({ tag: 'ruby', role: 'aside', children: [{ text: inCell && !extreme ? [...base].slice(0, 2).join('') : base }, { tag: 'rt', children: [{ text: t.word('ja') }] }] });
        features.add('ruby');
      } else if (mixed && (extreme || !inCell) && u < 0.92) {
        out.push({ tag: 'span', style: { display: 'inline-block', width: `${int(10, 80)}px`, height: `${int(8, 40)}px`, 'background-color': color(), 'vertical-align': pick(['baseline', 'middle', 'top', 'text-bottom']) } });
        features.add('inline-block');
      } else if (mixed && (extreme || !inCell) && u < 0.95) {
        out.push({ raw: inlineSvg(t, int(16, 60), int(12, 40)) });
        features.add('svg');
      } else if (mixed && (extreme || !inCell) && u < 0.97) {
        out.push({ raw: mathml(t.int(1, 1e9), { depth: 3 }) });
        features.add('mathml');
      } else out.push({ text: sentence(int(1, 4)) });
    }
    return out;
  };

  // 要素の数の目安 (入れ子と大きな表で、文書が大きくなりすぎないように。超えたら、段落だけにする)
  let budget = size * 25;
  let sawH2 = false;
  /** 表のセルの中を作っている深さ */
  let inCell = 0;
  /** 段組の区分の中の深さ */
  let inColumns = 0;
  /** ブロックの中身 */
  const block = (depth) => {
    const u = t.r();
    const deepLimit = extreme ? 10 : 4;
    if (depth >= deepLimit || u < 0.35 || --budget < 0) {
      let tag = pick(['p', 'p', 'p', 'div', 'h2', 'h3', 'blockquote']);
      // 見出しの段を飛ばさない (h1 の後に h2 より前の h3 を置かない。PDF/UA-1 §7.4.2 の見出しの並び)
      if (tag === 'h3' && !sawH2) tag = 'h2';
      if (tag === 'h2') sawH2 = true;
      const el = { tag, children: inline(0) };
      if (chance(0.3)) el.style = blockStyle();
      return el;
    }
    if (u < 0.45) {
      features.add('list');
      const tag = pick(['ul', 'ol']);
      return { tag, ...(chance(0.3) ? { style: { 'list-style-type': pick(['disc', 'decimal', 'lower-roman', 'cjk-ideographic', 'none', 'square']), 'list-style-position': pick(['inside', 'outside']) } } : {}), children: Array.from({ length: int(1, 5) }, () => ({ tag: 'li', children: chance(0.25) ? [block(depth + 1)] : inline(1) })) };
    }
    // 段組の本文には、表を作らない (極端な値を混ぜる形 (fuzz) は作る)。表の最小の幅が段より広いと、表は段の外へはみ出してよく (CSS 2.1 §17.5.2・
    // CSS Multi-column 1 §8.1)、最後の段の外の字はページの外に出て、PDF から失われる。組版の誤りではない
    if (u < 0.55 && (extreme || !doc.columns)) {
      features.add('table');
      return table(depth);
    }
    if (u < 0.6) {
      features.add('pre');
      return { tag: 'pre', children: [{ text: Array.from({ length: int(1, 4) }, () => sentence(int(1, 6), 'latin')).join('\n') }] };
    }
    if (mixed && u < 0.66) {
      features.add('float');
      // ページより高い CSS の float は、ページで分ける (CSS Fragmentation 3 §2)。字の順は、本文と並べ替わるので見ない
      // 縦書きの文書では、行の向きの大きさ (height) を書く (width はブロックの向きの大きさで、長い文が箱から溢れ、段・ページの外へ出てよい)
      // 表のセル・flex の項目の中 (inCell。極端な値を混ぜる形のほか) は、幅を百分率にする (長さの幅は、セル・項目の min-content を広げる)
      const side = pick(['left', 'right', 'inline-start']);
      const flw = pick([`${int(20, 120)}px`, `${int(10, 45)}%`]);
      const fl = { tag: 'div', role: 'aside', style: { float: side, [doc.vertical ? 'height' : 'width']: inCell && !extreme && flw.endsWith('px') ? `${Math.min(45, parseInt(flw) / 3) | 0}%` : flw, 'background-color': color(), ...(chance(0.4) ? { margin: pad() } : {}), ...(extreme && chance(0.2) ? { height: len() } : {}) }, children: inline(1) };
      return { tag: 'div', children: [fl, ...Array.from({ length: int(1, 3) }, () => ({ tag: 'p', children: inline(0) }))] };
    }
    if (mixed && u < 0.72) {
      features.add('flex');
      const dir = pick(['row', 'row-reverse', 'column', 'column-reverse']);
      if (/reverse/.test(dir)) features.add('flex-reverse');
      // 項目の中も、表のセルの中 (inCell) と同じく、折り返せない箱・float を作らない (項目の min-content の和が容器より広い行は、
      // 狭い段の中などで容器の外へはみ出してよい: Flexbox 1 §4.5 の min-width: auto)
      inCell++;
      const kids = Array.from({ length: int(1, 5) }, () => ({ tag: 'div', style: { 'background-color': color(), ...(chance(0.5) ? { flex: pick(extreme ? ['1', '0 0 auto', '2 1 30px', 'none'] : ['1', '0 1 auto', '2 1 30px']) } : {}), ...(chance(0.2) ? { order: String(int(-2, 3)) } : {}) }, children: chance(0.2) ? [block(depth + 1)] : inline(1) }));
      inCell--;
      return {
        tag: 'div',
        role: 'aside',
        style: { display: 'flex', 'flex-direction': dir, 'flex-wrap': pick(['nowrap', 'wrap', 'wrap-reverse']), gap: `${int(0, 10)}px`, 'justify-content': pick(['flex-start', 'center', 'space-between', 'flex-end']), 'align-items': pick(['stretch', 'flex-start', 'center', 'baseline']) },
        children: kids,
      };
    }
    if (mixed && u < 0.77) {
      features.add('grid');
      const cols = int(1, 4);
      return {
        tag: 'div',
        role: 'aside',
        // 長さの列は、極端な値を混ぜる形のほかでは fit-content(長さ) にする (中身の min-content まで縮む。CSS Grid 1 §7.2.4。
        // 長さの列の和が置く場所 (段・セル・入れ子の箱) より広い grid は、外へはみ出してよい)
        style: { display: 'grid', 'grid-template-columns': Array.from({ length: cols }, () => pick(['1fr', 'auto', `${int(20, 120)}px`, 'minmax(30px, 1fr)', 'min-content'])).map((v) => (!extreme && v.endsWith('px') && !v.startsWith('minmax') ? `fit-content(${v})` : v)).join(' '), gap: `${int(0, 8)}px` },
        children: Array.from({ length: int(1, 6) }, () => ({ tag: 'div', style: { 'background-color': color(), ...(chance(0.25) ? { 'grid-column': `span ${int(1, cols)}` } : {}) }, children: inline(1) })),
      };
    }
    if (mixed && u < 0.81) {
      features.add('position');
      return {
        tag: 'div',
        style: { position: 'relative', 'min-height': `${int(20, 80)}px` },
        children: [
          { tag: 'p', children: inline(0) },
          { tag: 'div', role: 'overflow', style: { position: 'absolute', top: `${int(0, 30)}px`, [pick(['left', 'right'])]: `${int(0, 40)}px`, width: `${int(20, 100)}px`, 'background-color': color() }, children: inline(2) },
        ],
      };
    }
    if (mixed && u < 0.84) {
      features.add('footnote');
      return { tag: 'p', children: [...inline(0), { tag: 'span', attrs: { class: 'fn' }, role: 'aside', children: [{ text: sentence(int(2, 8)) }] }, { text: sentence(2) }] };
    }
    if (mixed && u < 0.87) {
      features.add('image');
      return { tag: 'p', children: [{ tag: 'img', attrs: { src: pick(['a.png', 'b.svg']), alt: t.word('latin') }, style: { width: `${int(10, 200)}px`, ...(chance(0.3) ? { height: `${int(10, 100)}px` } : {}) } }] };
    }
    // 書字方向の違うブロック (表のセルの中には置かない: 表の幅がブロックの幅で決まり、表がページより広くなって、ほかのセルの字も溢れる)
    if (u < 0.9 && !inCell) {
      features.add('writing-mode');
      return { tag: 'div', role: 'overflow', style: { 'writing-mode': pick(['vertical-rl', 'horizontal-tb', 'vertical-lr']), [doc.vertical ? 'width' : 'height']: `${int(60, 200)}px`, ...(chance(0.5) ? { border: `1px solid ${color()}` } : {}) }, children: [{ tag: 'p', children: inline(1) }] };
    }
    // 入れ子の区分
    // 表のセル・flex の項目の中 (極端な値を混ぜる形のほか) では、blockquote を div にする (左右の 40px の余白が入れ子で重なり、
    // セルの min-content を広げて、表がページの外へはみ出す)。乱数を引く順は変えない
    const tag0 = pick(['div', 'section', 'article', 'blockquote']);
    const tag = inCell && !extreme && tag0 === 'blockquote' ? 'div' : tag0;
    // 段組の中の段組と、表のセル・flex の項目の中の段組は、極端な値を混ぜる形だけ (段がとても狭くなり、リストの字下げなどで内容の幅が 0 以下に
    // なって、字が段の外へはみ出してよい。段組の min-content は段の数の倍で (CSS Multi-column 1)、セルの min-content を広げる)
    const cols = chance(0.12) && (extreme || (!doc.columns && !inColumns && !inCell));
    if (cols) inColumns++;
    const el = { tag, children: Array.from({ length: int(1, 4) }, () => block(depth + 1)) };
    if (cols) inColumns--;
    if (chance(0.5)) el.style = blockStyle();
    if (cols) {
      el.style = { ...el.style, 'column-count': String(int(2, 3)), 'column-gap': `${int(4, 20)}px`, ...(chance(0.4) ? { 'column-rule': `1px solid ${color()}` } : {}) };
      features.add('columns');
    }
    return el;
  };

  const blockStyle = () => {
    const s = {};
    if (chance(0.4)) s.margin = `${len()} ${chance(0.5) ? len() : '0'}`;
    if (chance(0.3)) s.padding = pad();
    if (chance(0.3)) s.border = `${int(1, 4)}px ${pick(['solid', 'dashed', 'double', 'dotted'])} ${color()}`;
    if (chance(0.3)) s['background-color'] = color();
    if (chance(0.2)) s['text-indent'] = pick(['1em', '2em', '-1em', '10px']);
    if (chance(0.2)) s['text-align'] = pick(['left', 'center', 'right', 'justify', 'end']);
    if (chance(0.15)) s['line-height'] = pick(['1.2', '2', '24px', 'normal']);
    if (chance(0.1)) s['break-before'] = pick(['page', 'column', 'avoid']);
    if (chance(0.1)) s['break-inside'] = 'avoid';
    if (chance(0.08)) s.widows = String(int(1, 4));
    if (chance(0.08)) s.orphans = String(int(1, 4));
    if (chance(0.1)) s['word-spacing'] = pick(['0.3em', '4px']);
    if (extreme && chance(0.2)) Object.assign(s, pick([{ width: len() }, { 'max-width': len() }, { height: len() }, { 'font-size': pick(['0', '1px', '200px', '-3px']) }, { 'line-height': pick(['0', '-1', '1000px']) }, { 'column-count': String(int(1, 400)) }, { 'letter-spacing': pick(['-1em', '10em']) }]));
    return s;
  };

  const table = (depth) => {
    const cols = int(1, 4);
    const rows = int(1, extreme ? 12 : 5);
    budget -= rows * cols;
    const collapse = chance(0.5);
    // 行ごとのセルの列の数の和を、列の数にそろえる (固定の表の配置では、列の外のセルは描かなくてよい: CSS 2.1 §17.5.2.1)。
    // 行をまたぐセル (rowspan) は、極端な値を混ぜる形 (fuzz) だけ (下の行の列の数がそろわなくなる)
    const cell = (tag, left) => {
      let kids;
      inCell++;
      if (chance(0.15) && depth < 3 && budget > 0) kids = [block(depth + 1)];
      else kids = inline(1);
      inCell--;
      const el = { tag, style: { border: `${int(0, 3)}px solid ${color()}`, padding: `${int(0, 6)}px` }, children: kids };
      if (left > 1 && chance(0.12)) el.attrs = { colspan: String(int(2, left)) };
      else if (extreme && chance(0.08)) el.attrs = { rowspan: String(int(1, 3)) };
      return el;
    };
    const tr = (tag) => {
      const cells = [];
      for (let left = cols; left > 0; left -= Number(cells[cells.length - 1].attrs?.colspan ?? 1)) cells.push(cell(tag, left));
      return { tag: 'tr', children: cells };
    };
    return {
      tag: 'table',
      role: 'aside',
      // 決まった長さの幅は、flow の形では書かない (ページより広い表は、ページの外へ溢れる: CSS 2.1 §17.5.2)
      // 極端な値を混ぜる形 (fuzz) のほかの、決まった長さの幅は、どのページにも入る幅 (ページより広い表は、ページの外へ溢れてよい: CSS 2.1 §17.5.2)
      style: { 'border-collapse': collapse ? 'collapse' : 'separate', ...(chance(0.5) ? { width: pick(['100%', 'auto', ...(mixed ? [`${int(40, extreme ? 300 : 110)}px`] : [])]) } : {}), ...(chance(0.2) ? { 'table-layout': 'fixed' } : {}) },
      children: [...(chance(0.4) ? [{ tag: 'thead', children: [tr('th')] }] : []), { tag: 'tbody', children: Array.from({ length: rows }, () => tr('td')) }],
    };
  };

  const body = { tag: 'body', children: [{ tag: 'h1', attrs: { id: 'h1' }, children: [{ text: sentence(int(2, 6)) }] }, ...Array.from({ length: size }, () => block(0))] };
  // flow の形は、行の短すぎるページを作らない (内容の幅が狭いと、表の最小の幅や長い語がページより広くなり、ページの外へ溢れる)
  const pageSize = pick(['A5', 'A6', '300pt 400pt', 'A5 landscape', ...(mixed ? ['200pt 300pt'] : [])]);
  const css = [
    `@page { size: ${pageSize}; margin: ${extreme ? int(10, 25) : int(8, 15)}mm${chance(0.3) ? ` ; @bottom-center { content: counter(page) }` : ''} }`,
    `body { font-size: ${pick(['9pt', '10pt', '11pt'])}; line-height: ${pick(['1.5', '1.7', '1.4'])}${doc.vertical ? '; writing-mode: vertical-rl' : ''}${doc.justify ? '; text-align: justify' : ''}${doc.columns ? `; column-count: ${int(2, 3)}; column-gap: 1em` : ''} }`,
    // 脚注 (float: footnote。CSS GCPM 3 §2)
    '.fn { float: footnote }',
    mixed && chance(0.3) ? `h2::before { content: "§ " counter(h2) " "; counter-increment: h2 }` : '',
    extreme && chance(0.3) ? `p { hyphens: auto; overflow-wrap: anywhere }` : '',
    // 極端な値を混ぜる形 (fuzz) のほかでは、表のセルと flex の容器の中の語をどこでも折り返し (overflow-wrap: anywhere。CSS Text 3 §5.5: min-content も字の幅になる)、
    // pre の長い行を折り返す (pre-wrap。CSS Text 3 §3)。セルの中のリストの字下げは小さくする。列の min-content の和が本文より広い表 (入れ子・段組・縦書きの表、
    // セルの中のリストの多い表)、項目の min-content の和が容器より広い flex の行 (段組の狭い段の中など。Flexbox 1 §4.5 の min-width: auto)、折り返さない pre の行は、
    // 段・セル・ページの外へはみ出してよく、その字は PDF から失われる (組版の誤りではない)。縮めても消えないよう、要素の style でなく、ここに書く
    extreme ? '' : 'table, [style*="display:flex"] { overflow-wrap: anywhere } pre { white-space: pre-wrap } td ul, td ol, th ul, th ol { padding-left: 1em }',
  ]
    .filter(Boolean)
    .join('\n');
  if (mixed && css.includes('::before')) features.add('generated-content');
  const text = htmlText(body, css, pick(['ja', 'en', 'ja']));
  return { kind: 'html', tree: body, css, text, files: profile === 'flow' ? [] : sampleFiles(seed), features: [...features].sort(), profile };
}

/** body の木と CSS から、HTML の文書の文字列を作る */
export function htmlText(body, css, lang = 'ja') {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>生成した文書</title><style>${css}</style></head>${serialize(body)}</html>`;
}

/** 文書が参照する小さな画像 (a.png・b.svg) */
export function sampleFiles(seed) {
  const t = tools(seedOf('files', seed));
  return [
    { name: 'a.png', data: png(t.int(1, 24), t.int(1, 24), t.int(0, 255)) },
    { name: 'b.svg', data: svgDoc(seedOf('b.svg', seed)) },
  ];
}

// ── XSL-FO の文書

const FO_NS = 'http://www.w3.org/1999/XSL/Format';
const AXF_NS = 'http://www.antennahouse.com/names/XSL/Extensions';

/**
 * 種を決めた乱数の XSL-FO の文書。{ kind: 'fo', tree (fo:root の木), text, features } を返す。profile は htmlDoc と同じ
 */
export function foDoc(seed, { profile = 'flow', size = 12 } = {}) {
  const t = tools(seed);
  const { int, pick, chance, sentence, color } = t;
  const features = new Set();
  const extreme = profile === 'fuzz';
  const mixed = profile !== 'flow';
  const len = () => (extreme && chance(0.15) ? pick(['0pt', '-5pt', '1e6pt', '200%', '0.1pt', '99999pt']) : pick([`${int(0, 18)}pt`, `${int(0, 2)}em`, '0pt']));
  const vertical = chance(0.15);
  if (vertical) features.add('vertical');

  const inline = (depth) => {
    const out = [];
    for (let k = 0, n = int(1, 4); k < n; k++) {
      const u = t.r();
      if (u < 0.6 || depth > 3) out.push({ text: sentence(int(2, extreme && chance(0.1) ? 60 : 14)) });
      else if (u < 0.8) {
        const style = {};
        if (chance(0.5)) style['font-weight'] = 'bold';
        if (chance(0.4)) style['background-color'] = color();
        if (chance(0.3)) style['letter-spacing'] = pick(['0.1em', '1pt']);
        if (chance(0.2)) style['baseline-shift'] = pick(['super', 'sub', '3pt']);
        out.push({ tag: 'fo:inline', style, children: inline(depth + 1) });
        features.add('inline');
      } else if (u < 0.85) {
        out.push({ tag: 'fo:basic-link', attrs: { 'internal-destination': 'top' }, children: [{ text: t.word() }] });
        features.add('basic-link');
      } else if (u < 0.9) {
        out.push({ tag: 'fo:page-number-citation', attrs: { 'ref-id': 'top' } });
        features.add('page-number-citation');
      } else if (mixed && u < 0.94) {
        out.push({ tag: 'fo:footnote', role: 'aside', children: [{ tag: 'fo:inline', style: { 'baseline-shift': 'super', 'font-size': '70%' }, children: [{ text: '*' }] }, { tag: 'fo:footnote-body', children: [{ tag: 'fo:block', children: [{ text: sentence(int(2, 8)) }] }] }] });
        features.add('footnote');
      } else if (mixed && u < 0.97) {
        out.push({ tag: 'fo:instream-foreign-object', role: 'aside', attrs: { 'axf:alttext': t.word('latin') }, children: [{ raw: chance(0.5) ? inlineSvg(t, int(16, 60), int(12, 40)) : mathml(int(1, 1e9), { depth: 3 }) }] });
        features.add('instream-foreign-object');
      } else out.push({ text: sentence(int(1, 4)) });
    }
    return out;
  };

  const blockProps = () => {
    const s = {};
    if (chance(0.4)) s['space-before'] = len();
    if (chance(0.3)) s['space-after'] = len();
    if (chance(0.3)) s['start-indent'] = len();
    if (chance(0.3)) s.padding = `${int(0, 8)}pt`;
    if (chance(0.3)) s.border = `${int(1, 3)}pt solid ${color()}`;
    if (chance(0.3)) s['background-color'] = color();
    if (chance(0.2)) s['text-align'] = pick(['start', 'center', 'end', 'justify']);
    if (chance(0.2)) s['text-indent'] = pick(['1em', '-1em', '10pt']);
    if (chance(0.1)) s['break-before'] = pick(['page', 'column']);
    if (chance(0.1)) s['keep-together.within-page'] = pick(['always', '5']);
    if (chance(0.1)) s['keep-with-next.within-page'] = 'always';
    if (chance(0.08)) s.widows = String(int(1, 4));
    if (extreme && chance(0.2)) Object.assign(s, pick([{ 'font-size': pick(['0pt', '1pt', '200pt']) }, { 'line-height': pick(['0', '1000pt']) }, { 'start-indent': '-50pt' }, { 'end-indent': '1e5pt' }]));
    return s;
  };

  let budget = size * 25;
  const block = (depth) => {
    const u = t.r();
    if (depth >= (extreme ? 10 : 4) || u < 0.45 || --budget < 0) return { tag: 'fo:block', style: chance(0.4) ? blockProps() : {}, children: inline(0) };
    if (u < 0.58) {
      features.add('list-block');
      return {
        tag: 'fo:list-block',
        attrs: { 'provisional-distance-between-starts': `${int(10, 30)}pt` },
        children: Array.from({ length: int(1, 4) }, (_, k) => ({
          tag: 'fo:list-item',
          children: [
            { tag: 'fo:list-item-label', attrs: { 'end-indent': 'label-end()' }, children: [{ tag: 'fo:block', children: [{ text: `${k + 1}.` }] }] },
            { tag: 'fo:list-item-body', attrs: { 'start-indent': 'body-start()' }, children: [chance(0.2) ? block(depth + 1) : { tag: 'fo:block', children: inline(1) }] },
          ],
        })),
      };
    }
    if (u < 0.7) {
      features.add('table');
      const cols = int(1, 4);
      const rows = int(1, extreme ? 12 : 5);
      budget -= rows * cols;
      // 行ごとのセルの列の数の和を、列の数 (fo:table-column の数) にそろえる
      const cell = (left) => ({ tag: 'fo:table-cell', style: { border: `${int(0, 2)}pt solid ${color()}`, padding: `${int(0, 4)}pt` }, ...(left > 1 && chance(0.1) ? { attrs: { 'number-columns-spanned': String(int(2, left)) } } : {}), children: [chance(0.15) && depth < 3 && budget > 0 ? block(depth + 1) : { tag: 'fo:block', children: inline(1) }] });
      const row = () => {
        const cells = [];
        for (let left = cols; left > 0; left -= Number(cells[cells.length - 1].attrs?.['number-columns-spanned'] ?? 1)) cells.push(cell(left));
        return { tag: 'fo:table-row', children: cells };
      };
      return {
        tag: 'fo:table',
        role: 'aside',
        attrs: { 'table-layout': 'fixed', width: '100%', 'border-collapse': pick(['collapse', 'separate']) },
        // 長さの列は、極端な値を混ぜる形 (fuzz) のほかでは、入れ子でない表の 1 列だけにする (長さの列の和がセル・本文より広い固定の配置の表は、
        // 外へはみ出してよい (XSL 1.1 §6.7.3)。その字は PDF から失われる (組版の誤りではない))
        children: [...Array.from({ length: cols }, (_, k) => ({ tag: 'fo:table-column', attrs: { 'column-width': extreme || (depth === 0 && k === 0) ? pick(['proportional-column-width(1)', `${int(20, 80)}pt`]) : 'proportional-column-width(1)' } })), { tag: 'fo:table-body', children: Array.from({ length: rows }, row) }],
      };
    }
    if (u < 0.76) {
      features.add('block-container');
      return { tag: 'fo:block-container', role: 'overflow', style: { ...(chance(0.5) ? { 'writing-mode': pick(['tb-rl', 'lr-tb']) } : {}), [vertical ? 'width' : 'height']: chance(0.5) ? `${int(40, 150)}pt` : 'auto', ...(chance(0.3) ? { 'background-color': color() } : {}) }, children: [block(depth + 1)] };
    }
    if (mixed && u < 0.8) {
      features.add('float');
      // 極端な値を混ぜる形 (fuzz) のほかでは、float の中身は短い文 (ページより高い fo:float は溢れてよく (XSL 1.1 §6.10.2)、before の float は本文の領域を
      // 占めて、後ろの本文をページの外へ押し出す。組版の誤りではない)
      return { tag: 'fo:block', children: [{ tag: 'fo:float', role: 'overflow', attrs: { float: pick(['start', 'end', 'before']) }, children: [{ tag: 'fo:block-container', style: { width: `${int(20, 100)}pt`, 'background-color': color() }, children: [{ tag: 'fo:block', children: extreme ? inline(1) : [{ text: sentence(int(2, 5)) }] }] }] }, ...inline(0)] };
    }
    if (mixed && u < 0.84) {
      features.add('marker');
      return { tag: 'fo:block', children: [{ tag: 'fo:marker', role: 'aside', attrs: { 'marker-class-name': 'm' }, children: [{ text: t.word() }] }, ...inline(0)] };
    }
    features.add('nested-block');
    return { tag: 'fo:block', style: blockProps(), children: Array.from({ length: int(1, 4) }, () => block(depth + 1)) };
  };

  const w = int(100, 180);
  const h = int(140, 260);
  const columns = chance(0.15);
  if (columns) features.add('columns');
  const root = {
    tag: 'fo:root',
    attrs: { 'xmlns:fo': FO_NS, 'xmlns:axf': AXF_NS, 'xml:lang': pick(['ja', 'en']) },
    children: [
      {
        tag: 'fo:layout-master-set',
        children: [
          {
            tag: 'fo:simple-page-master',
            attrs: { 'master-name': 'p', 'page-width': `${w}mm`, 'page-height': `${h}mm`, margin: `${int(8, 20)}mm` },
            children: [{ tag: 'fo:region-body', attrs: { 'margin-bottom': '10mm', ...(columns ? { 'column-count': String(int(2, 3)), 'column-gap': '6pt' } : {}), ...(vertical ? { 'writing-mode': 'tb-rl' } : {}) } }, { tag: 'fo:region-after', attrs: { extent: '8mm' } }],
          },
        ],
      },
      // 文書の題 (タグ付き PDF の dc:title。PDF/UA-1 §7.1。アンテナハウスの拡張の axf:document-info)
      { tag: 'fo:declarations', children: [{ tag: 'axf:document-info', attrs: { name: 'document-title', value: '生成した文書' } }] },
      {
        tag: 'fo:page-sequence',
        attrs: { 'master-reference': 'p' },
        children: [
          { tag: 'fo:static-content', attrs: { 'flow-name': 'xsl-region-after' }, role: 'aside', children: [{ tag: 'fo:block', attrs: { 'text-align': 'center' }, children: [{ tag: 'fo:page-number' }, ...(mixed ? [{ tag: 'fo:retrieve-marker', attrs: { 'retrieve-class-name': 'm' } }] : [])] }] },
          { tag: 'fo:flow', attrs: { 'flow-name': 'xsl-region-body' }, style: { 'font-size': pick(['9pt', '10pt']), 'line-height': '1.6', ...(chance(0.4) ? { 'text-align': 'justify' } : {}) }, children: [{ tag: 'fo:block', attrs: { id: 'top', role: 'H1' }, style: { 'font-size': '14pt' }, children: [{ text: sentence(int(2, 6)) }] }, ...Array.from({ length: size }, () => block(0))] },
        ],
      },
    ],
  };
  return { kind: 'fo', tree: root, text: foText(root), features: [...features].sort(), profile };
}

/** fo:root の木から XSL-FO の文書の文字列を作る */
export const foText = (root) => `<?xml version="1.0" encoding="UTF-8"?>${serialize(root, { xml: true })}`;

/** 木の要素が文書の骨組み (消すと文書にならない) か */
export const foSkeleton = (n) => /^(fo:(root|layout-master-set|simple-page-master|region-body|page-sequence|flow|declarations)|axf:document-info)$/.test(n.tag ?? '');

// ── SVG・MathML・draw.io

/** 行の中に置く小さな SVG */
function inlineSvg(t, w, h) {
  // 代わりの文 (aria-label。タグ付き PDF の図の Alt。PDF/UA-1 §7.3) を付ける
  return svgDoc(t.int(1, 1e9), { width: w, height: h, elements: t.int(1, 4) }).replace('<svg ', `<svg aria-label="${escAttr(t.word('latin'))}" `);
}

/** 種を決めた乱数の SVG の文書 (図形・パス・グラデーション・変形・use・クリップ・マスク・字) */
export function svgDoc(seed, { width, height, elements, extreme = false } = {}) {
  const t = tools(seed);
  const { int, pick, chance, color } = t;
  const W = width ?? int(20, 300);
  const H = height ?? int(20, 300);
  const num = () => (extreme && chance(0.1) ? pick(['1e308', '-1e9', 'NaN', '0', '-0', '1e-9', '.5e3']) : String(int(-10, Math.max(W, H) + 10)));
  const defs = [];
  if (chance(0.3)) defs.push(`<linearGradient id="g" x1="0" y1="0" x2="${chance(0.5) ? 1 : 0}" y2="1"><stop offset="0" stop-color="${color()}"/><stop offset="${chance(0.8) ? 1 : num()}" stop-color="${color()}"/></linearGradient>`);
  if (chance(0.2)) defs.push(`<radialGradient id="rg" r="${pick(['0.5', '0', '2'])}"><stop offset="0.2" stop-color="${color()}"/><stop offset="1" stop-color="${color()}" stop-opacity="0.3"/></radialGradient>`);
  if (chance(0.2)) defs.push(`<clipPath id="c"><circle cx="${num()}" cy="${num()}" r="${int(1, 80)}"/></clipPath>`);
  if (chance(0.15)) defs.push(`<mask id="m"><rect width="100%" height="100%" fill="white"/><circle cx="${num()}" cy="${num()}" r="${int(1, 40)}" fill="black"/></mask>`);
  if (chance(0.15)) defs.push(`<pattern id="p" width="${int(1, 20)}" height="${int(1, 20)}" patternUnits="userSpaceOnUse"><rect width="${int(1, 10)}" height="${int(1, 10)}" fill="${color()}"/></pattern>`);
  if (chance(0.15)) defs.push(`<marker id="mk" markerWidth="${int(1, 10)}" markerHeight="${int(1, 10)}" refX="0" refY="0" orient="auto"><path d="M0,0 L5,2 L0,4 z" fill="${color()}"/></marker>`);
  if (chance(0.2)) defs.push(`<g id="u"><rect width="${int(1, 30)}" height="${int(1, 30)}" fill="${color()}"/></g>`);
  if (chance(0.1)) defs.push(`<filter id="f"><feGaussianBlur stdDeviation="${pick(['1', '3', '0'])}"/></filter>`);
  const fills = () => pick([color(), ...(defs.some((d) => d.includes('id="g"')) ? ['url(#g)'] : []), ...(defs.some((d) => d.includes('id="rg"')) ? ['url(#rg)'] : []), ...(defs.some((d) => d.includes('id="p"')) ? ['url(#p)'] : []), 'none']);
  const extra = (stroked = false) =>
    [
      chance(0.2) ? ` transform="${pick([`rotate(${int(-180, 180)})`, `scale(${pick(['0.5', '2', '-1', '0'])})`, `translate(${num()},${num()})`, `skewX(${int(-60, 60)})`, `matrix(1 0 0 1 ${num()} ${num()})`])}"` : '',
      !stroked && chance(0.2) ? ` stroke="${color()}" stroke-width="${pick(['1', '3', '0.5', '0'])}"${chance(0.3) ? ` stroke-dasharray="${int(1, 6)} ${int(0, 4)}"` : ''}${chance(0.2) ? ` stroke-linejoin="${pick(['round', 'bevel', 'miter'])}"` : ''}` : '',
      chance(0.15) ? ` opacity="${pick(['0.5', '0', '1'])}"` : '',
      defs.some((d) => d.includes('id="c"')) && chance(0.3) ? ' clip-path="url(#c)"' : '',
      defs.some((d) => d.includes('id="m"')) && chance(0.3) ? ' mask="url(#m)"' : '',
      defs.some((d) => d.includes('id="f"')) && chance(0.2) ? ' filter="url(#f)"' : '',
    ].join('');
  const path = () => {
    let d = `M${num()} ${num()}`;
    for (let k = 0, n = int(1, extreme ? 40 : 8); k < n; k++) {
      const c = pick(['L', 'l', 'H', 'V', 'C', 'Q', 'S', 'T', 'A', 'Z', 'm']);
      if (c === 'H' || c === 'V') d += ` ${c}${num()}`;
      else if (c === 'C') d += ` C${num()} ${num()} ${num()} ${num()} ${num()} ${num()}`;
      else if (c === 'Q' || c === 'S') d += ` ${c}${num()} ${num()} ${num()} ${num()}`;
      else if (c === 'A') d += ` A${int(0, 50)} ${int(0, 50)} ${int(0, 360)} ${int(0, 1)} ${int(0, 1)} ${num()} ${num()}`;
      else if (c === 'Z') d += ' Z';
      else d += ` ${c}${num()} ${num()}`;
    }
    return d;
  };
  const shape = (depth) => {
    const u = t.r();
    if (u < 0.15) return `<rect x="${num()}" y="${num()}" width="${int(0, W)}" height="${int(0, H)}"${chance(0.3) ? ` rx="${int(0, 10)}"` : ''} fill="${fills()}"${extra()}/>`;
    if (u < 0.27) return `<circle cx="${num()}" cy="${num()}" r="${int(0, 60)}" fill="${fills()}"${extra()}/>`;
    if (u < 0.35) return `<ellipse cx="${num()}" cy="${num()}" rx="${int(0, 60)}" ry="${int(0, 40)}" fill="${fills()}"${extra()}/>`;
    if (u < 0.5) return `<path d="${path()}" fill="${fills()}"${defs.some((d) => d.includes('id="mk"')) && chance(0.4) ? ' marker-end="url(#mk)"' : ''}${extra()}/>`;
    if (u < 0.58) return `<polyline points="${Array.from({ length: int(2, 8) }, () => `${num()},${num()}`).join(' ')}" fill="none" stroke="${color()}"${extra(true)}/>`;
    if (u < 0.64) return `<line x1="${num()}" y1="${num()}" x2="${num()}" y2="${num()}" stroke="${color()}"${extra(true)}/>`;
    if (u < 0.74) return `<text x="${num()}" y="${num()}" font-size="${pick(['8', '12', '20'])}"${chance(0.3) ? ` text-anchor="${pick(['middle', 'end'])}"` : ''}${chance(0.15) ? ' writing-mode="tb"' : ''} fill="${color()}"${extra()}>${escText(t.sentence(int(1, 4)))}${chance(0.3) ? `<tspan dy="${int(-5, 5)}">${escText(t.word())}</tspan>` : ''}</text>`;
    if (u < 0.8 && defs.some((d) => d.includes('id="u"'))) return `<use href="#u" x="${num()}" y="${num()}"${extra()}/>`;
    if (u < 0.88 && depth < (extreme ? 30 : 3)) return `<g${extra()}>${Array.from({ length: int(1, 3) }, () => shape(depth + 1)).join('')}</g>`;
    if (u < 0.93 && depth < 3) return `<svg x="${num()}" y="${num()}" width="${int(1, W)}" height="${int(1, H)}" viewBox="0 0 ${int(1, 100)} ${int(1, 100)}"${chance(0.4) ? ` preserveAspectRatio="${pick(['none', 'xMidYMid slice', 'xMaxYMin meet'])}"` : ''}>${shape(depth + 1)}</svg>`;
    return `<polygon points="${Array.from({ length: int(3, 8) }, () => `${num()},${num()}`).join(' ')}" fill="${fills()}"${chance(0.3) ? ' fill-rule="evenodd"' : ''}${extra()}/>`;
  };
  const n = elements ?? int(1, extreme ? 30 : 10);
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}"${chance(0.5) ? ` viewBox="0 0 ${int(1, W * 2)} ${int(1, H * 2)}"` : ''}>${defs.length ? `<defs>${defs.join('')}</defs>` : ''}${Array.from({ length: n }, () => shape(0)).join('')}</svg>`;
}

/** 種を決めた乱数の MathML の式 (math 要素) */
export function mathml(seed, { depth = 4, display = false } = {}) {
  const t = tools(seed);
  const { int, pick, chance } = t;
  const leaf = () => pick([`<mi>${pick(['x', 'y', 'α', 'β', 'n', 'sin', 'f'])}</mi>`, `<mn>${int(0, 1000)}</mn>`, `<mo>${pick(['+', '−', '=', '×', '(', ')', '∑', '∫', '→', '|'])}</mo>`, `<mtext>${escText(t.word())}</mtext>`]);
  const node = (d) => {
    if (d <= 0 || chance(0.3)) return leaf();
    const a = () => node(d - 1);
    switch (int(0, 13)) {
      case 0:
        return `<mfrac${chance(0.2) ? ' linethickness="0"' : ''}>${a()}${a()}</mfrac>`;
      case 1:
        return `<msqrt>${a()}</msqrt>`;
      case 2:
        return `<mroot>${a()}${a()}</mroot>`;
      case 3:
        return `<msub>${a()}${a()}</msub>`;
      case 4:
        return `<msup>${a()}${a()}</msup>`;
      case 5:
        return `<msubsup>${a()}${a()}${a()}</msubsup>`;
      case 6:
        return `<munderover><mo>${pick(['∑', '∏', '∫'])}</mo>${a()}${a()}</munderover>`;
      case 7:
        return `<mover accent="true">${a()}<mo>${pick(['^', '¯', '→', '~'])}</mo></mover>`;
      case 8:
        return `<mtable>${Array.from({ length: int(1, 3) }, () => `<mtr>${Array.from({ length: int(1, 3) }, () => `<mtd>${a()}</mtd>`).join('')}</mtr>`).join('')}</mtable>`;
      case 9:
        return `<mrow><mo stretchy="true">(</mo>${a()}<mo stretchy="true">)</mo></mrow>`;
      case 10:
        return `<mspace width="${pick(['1em', '0', '-1em', '3mm'])}"/>`;
      case 11:
        return `<mstyle${chance(0.5) ? ` mathsize="${pick(['2', '0.5', '200%'])}"` : ''}${chance(0.5) ? ' displaystyle="true"' : ''}>${a()}</mstyle>`;
      case 12:
        return `<menclose notation="${pick(['box', 'circle', 'radical', 'updiagonalstrike'])}">${a()}</menclose>`;
      default:
        return `<mrow>${Array.from({ length: int(1, 4) }, a).join('')}</mrow>`;
    }
  };
  // 代わりの文 (alttext。MathML Core §2.1。タグ付き PDF の数式の Alt。PDF/UA-1 §7.7)
  return `<math xmlns="http://www.w3.org/1998/Math/MathML" alttext="${escAttr(t.word('latin'))}"${display ? ' display="block"' : ''}>${node(depth)}</math>`;
}

/** 種を決めた乱数の draw.io の図 (mxGraphModel。形・線・ラベル・スタイル) */
export function drawioDoc(seed, { extreme = false } = {}) {
  const t = tools(seed);
  const { int, pick, chance, color } = t;
  const cells = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'];
  const ids = [];
  const n = int(1, extreme ? 40 : 10);
  const num = () => (extreme && chance(0.1) ? pick(['1e9', '-1e6', 'NaN', '0']) : String(int(0, 400)));
  for (let k = 0; k < n; k++) {
    const id = `v${k}`;
    ids.push(id);
    const shape = pick(['rounded=1;', 'ellipse;', 'rhombus;', 'shape=cylinder3;', 'shape=hexagon;', 'triangle;', 'shape=cloud;', 'text;', 'swimlane;', 'shape=process;', 'shape=note;', 'shape=mxgraph.flowchart.document;', '']);
    const style = `${shape}whiteSpace=wrap;html=${chance(0.5) ? 1 : 0};fillColor=${color()};strokeColor=${color()};${chance(0.3) ? `fontSize=${pick(['8', '14', '30'])};` : ''}${chance(0.2) ? `rotation=${int(-90, 90)};` : ''}${chance(0.2) ? 'dashed=1;' : ''}${chance(0.15) ? 'sketch=1;' : ''}${chance(0.2) ? `gradientColor=${color()};` : ''}${chance(0.2) ? `verticalAlign=${pick(['top', 'bottom'])};` : ''}`;
    const label = chance(0.3) ? escAttr(`<b>${t.word()}</b><br>${t.word()}`) : escAttr(t.sentence(int(1, 4)));
    cells.push(`<mxCell id="${id}" value="${label}" style="${style}" vertex="1" parent="1"><mxGeometry x="${num()}" y="${num()}" width="${int(10, 160)}" height="${int(10, 100)}" as="geometry"/></mxCell>`);
  }
  for (let k = 0, m = int(0, n); k < m; k++) {
    const style = `edgeStyle=${pick(['orthogonalEdgeStyle', 'elbowEdgeStyle', 'none', 'entityRelationEdgeStyle'])};rounded=${int(0, 1)};endArrow=${pick(['classic', 'block', 'open', 'none', 'oval'])};${chance(0.3) ? 'curved=1;' : ''}${chance(0.2) ? 'dashed=1;' : ''}strokeColor=${color()};`;
    const pts = chance(0.3) ? `<Array as="points">${Array.from({ length: int(1, 4) }, () => `<mxPoint x="${num()}" y="${num()}"/>`).join('')}</Array>` : '';
    cells.push(`<mxCell id="e${k}" value="${chance(0.3) ? escAttr(t.word()) : ''}" style="${style}" edge="1" parent="1" source="${pick(ids)}" target="${pick(ids)}"><mxGeometry relative="1" as="geometry">${pts}</mxGeometry></mxCell>`);
  }
  return `<mxfile><diagram name="p" id="d"><mxGraphModel dx="800" dy="600" grid="1" gridSize="10"><root>${cells.join('')}</root></mxGraphModel></diagram></mxfile>`;
}

// ── PNG (画像の種と、文書の小さな画像)

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
/** CRC-32 (PNG の塊の検査の値) */
export function crc32(b) {
  let x = 0xffffffff;
  for (const v of b) x = crcTable[(x ^ v) & 0xff] ^ (x >>> 8);
  return (x ^ 0xffffffff) >>> 0;
}

/** 幅 w・高さ h の灰色 (g) の PNG のバイト列 (圧縮はしない: zlib の stored ブロック) */
export function png(w, h, g = 128) {
  const raw = new Uint8Array((w + 1) * h).fill(g);
  for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  const ih = new Uint8Array(13);
  const dv = new DataView(ih.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ih[8] = 8;
  return pngFromChunks([['IHDR', ih], ['IDAT', zlibStored(raw)], ['IEND', new Uint8Array(0)]]);
}

/** 塊の並びから PNG を作る (CRC を付ける) */
export function pngFromChunks(chunks) {
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])];
  for (const [type, data] of chunks) {
    const head = new Uint8Array(8);
    new DataView(head.buffer).setUint32(0, data.length);
    head.set([...type].map((c) => c.charCodeAt(0)), 4);
    const td = new Uint8Array(4 + data.length);
    td.set(head.subarray(4), 0);
    td.set(data, 4);
    const crc = new Uint8Array(4);
    new DataView(crc.buffer).setUint32(0, crc32(td));
    parts.push(head, data, crc);
  }
  return concat(parts);
}

/** zlib の stored ブロック (圧縮しない) と adler-32 */
function zlibStored(data) {
  const out = [Uint8Array.from([0x78, 0x01])];
  for (let i = 0; i < data.length || i === 0; i += 65535) {
    const part = data.subarray(i, i + 65535);
    const h = new Uint8Array(5);
    h[0] = i + 65535 >= data.length ? 1 : 0;
    h[1] = part.length & 0xff;
    h[2] = part.length >> 8;
    h[3] = ~part.length & 0xff;
    h[4] = (~part.length >> 8) & 0xff;
    out.push(h, part);
    if (!data.length) break;
  }
  let a = 1;
  let b = 0;
  for (const v of data) {
    a = (a + v) % 65521;
    b = (b + a) % 65521;
  }
  const ad = new Uint8Array(4);
  new DataView(ad.buffer).setUint32(0, ((b << 16) | a) >>> 0);
  out.push(ad);
  return concat(out);
}

export function concat(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ── Chromium と比べる箱の木

/**
 * Chromium と箱の位置を比べる文書 (scripts/layout-chromium-fuzz.mjs)。flex・grid・float・段組・表・絶対配置を入れ子にし、書字方向を混ぜる。
 * 箱は背景の色で見分ける (どの要素の色も違う)。字は Arimo の「x」の並び (字の幅の違いで箱がずれないように、字は少なくする)。
 * { tree (body の中身の div の木), features } を返す。木の要素には、それぞれの組み方の名前 (feature) を書いておく (違いを分ける鍵)
 */
export function layoutCase(seed, { depth = 3 } = {}) {
  const t = tools(seed);
  const { int, pick, chance, color } = t;
  const leaf = () => {
    const s = { background: color() };
    if (chance(0.7)) {
      s.width = `${int(4, 120)}px`;
      s.height = `${int(4, 60)}px`;
    } else if (chance(0.5)) s.height = `${int(4, 40)}px`;
    if (chance(0.2)) s.margin = `${int(0, 10)}px`;
    if (chance(0.15)) s.padding = `${int(0, 8)}px`;
    if (chance(0.15)) s.border = `${int(1, 6)}px solid #888`;
    const n = { tag: 'div', style: s, children: s.height && s.width ? [] : [{ text: Array.from({ length: int(1, 6) }, () => 'x'.repeat(int(1, 4))).join(' ') }], feature: 'leaf' };
    return n;
  };
  const kids = (d, n) => Array.from({ length: n }, () => (d > 0 && chance(0.45) ? container(d - 1) : leaf()));
  const container = (d) => {
    const kind = pick(['block', 'flex', 'flex', 'grid', 'grid', 'float', 'columns', 'table', 'abs', 'inline-block']);
    const s = { background: color() };
    if (chance(0.25)) s.padding = `${int(0, 10)}px`;
    if (chance(0.2)) s.border = `${int(1, 5)}px solid #444`;
    if (chance(0.15)) s['writing-mode'] = pick(['vertical-rl', 'vertical-lr']);
    if (chance(0.1)) s.direction = 'rtl';
    if (chance(0.3)) s.width = `${int(60, 400)}px`;
    let children;
    switch (kind) {
      case 'flex':
        Object.assign(s, { display: 'flex', 'flex-direction': pick(['row', 'column', 'row-reverse', 'column-reverse']), 'flex-wrap': pick(['nowrap', 'wrap']), 'justify-content': pick(['flex-start', 'center', 'space-between', 'space-around', 'flex-end']), 'align-items': pick(['stretch', 'flex-start', 'center', 'flex-end']) });
        if (chance(0.4)) s.gap = `${int(0, 12)}px`;
        children = kids(d, int(1, 5)).map((c) => (chance(0.4) ? { ...c, style: { ...c.style, flex: pick(['1', '0 0 auto', '2 1 40px', '1 1 0']) } } : c));
        break;
      case 'grid': {
        const cols = int(1, 4);
        Object.assign(s, { display: 'grid', 'grid-template-columns': Array.from({ length: cols }, () => pick(['1fr', 'auto', `${int(20, 120)}px`, 'minmax(20px, 1fr)', '2fr'])).join(' ') });
        if (chance(0.4)) s.gap = `${int(0, 10)}px`;
        if (chance(0.2)) s['grid-auto-rows'] = pick(['30px', 'auto', 'minmax(10px, auto)']);
        if (chance(0.2)) s['align-items'] = pick(['start', 'center', 'end', 'stretch']);
        children = kids(d, int(1, 6)).map((c) => (chance(0.25) ? { ...c, style: { ...c.style, 'grid-column': `span ${int(1, cols)}` } } : c));
        break;
      }
      case 'float':
        children = kids(d, int(1, 4)).map((c) => (chance(0.6) ? { ...c, style: { ...c.style, float: pick(['left', 'right']), ...(c.style.width ? {} : { width: `${int(20, 150)}px` }) } } : c));
        if (chance(0.5)) children.push({ tag: 'div', style: { background: color(), ...(chance(0.5) ? { clear: 'both' } : {}), height: `${int(4, 30)}px` }, children: [], feature: 'leaf' });
        s['display'] = 'flow-root';
        break;
      case 'columns': {
        // orphans・widows を明示する: 初期値 (2) では、段の釣り合わせで両方を満たす区切りが無いとき、Chromium は widows を破って区切り
        // (3 行の段落を 2 行・1 行に分ける)、Kumiori は区切らずに段を高くする。どちらも CSS Fragmentation 3 §4.4 で許される (規則を緩めて
        // よいが、緩めなくてもよい)。値は、段の間隔の偶奇で 1 (区切ってよい) と 4 (短い段落を区切らない) に振り分ける。どちらの値でも
        // 両方が同じに組むので、守る組み方と区切る組み方の両方を比べに残す (乱数は使わないので、ほかの文書は変わらない)
        // (乱数を引く順は前と同じ: 段の数、段の間隔)
        const count = int(2, 3);
        const gap = int(0, 20);
        const ow = gap % 2 === 0 ? '1' : '4';
        Object.assign(s, { 'column-count': String(count), 'column-gap': `${gap}px`, orphans: ow, widows: ow });
        children = kids(d, int(2, 6)).map((c) => ({ ...c, style: { ...c.style, 'break-inside': 'avoid' } }));
        break;
      }
      case 'table': {
        const cols = int(1, 3);
        s['border-collapse'] = pick(['collapse', 'separate']);
        s['border-spacing'] = '0';
        return {
          tag: 'table',
          style: s,
          feature: 'table',
          children: [{ tag: 'tbody', children: Array.from({ length: int(1, 3) }, () => ({ tag: 'tr', children: Array.from({ length: cols }, () => ({ tag: 'td', style: { padding: '0', ...(chance(0.3) ? { border: `${int(1, 4)}px solid #222` } : {}) }, children: [d > 0 && chance(0.3) ? container(d - 1) : leaf()] })) })) }],
        };
      }
      case 'abs':
        s.position = 'relative';
        s['min-height'] = `${int(20, 120)}px`;
        children = [
          ...kids(d, int(0, 3)),
          ...Array.from({ length: int(1, 2) }, () => {
            const l = leaf();
            return { ...l, style: { ...l.style, position: 'absolute', [pick(['top', 'bottom'])]: `${int(0, 40)}px`, [pick(['left', 'right'])]: `${int(0, 60)}px` } };
          }),
        ];
        break;
      case 'inline-block':
        children = kids(d, int(1, 4)).map((c) => ({ ...c, style: { ...c.style, display: 'inline-block', 'vertical-align': pick(['top', 'bottom', 'middle']) } }));
        s['line-height'] = '0';
        break;
      default:
        children = kids(d, int(1, 4));
    }
    return { tag: 'div', style: s, children, feature: kind };
  };
  const tree = { tag: 'div', style: { background: color(), width: `${int(200, 480)}px` }, children: kids(depth, int(1, 3)).concat(chance(0.7) ? [container(depth)] : []), feature: 'root' };
  return { tree, features: caseFeatures(tree) };
}

/** 箱の木の組み方の名前 (feature と、書字方向・方向・入れ子の組の名前) を集める */
export function caseFeatures(tree) {
  const f = new Set();
  const walk = (n, parent) => {
    if (n.feature && n.feature !== 'leaf' && n.feature !== 'root') {
      f.add(n.feature);
      if (parent && parent !== 'root') f.add(`${parent}>${n.feature}`);
    }
    const s = n.style ?? {};
    if (s['writing-mode']) f.add(`writing-mode:${s['writing-mode']}`);
    if (s.direction) f.add('rtl');
    if (s.float) f.add('float');
    if (s.position === 'absolute') f.add('abs');
    if (s['flex-wrap'] === 'wrap') f.add('flex-wrap');
    if (/reverse/.test(s['flex-direction'] ?? '')) f.add('flex-reverse');
    if (/column/.test(s['flex-direction'] ?? '')) f.add('flex-column');
    if (s['grid-column']) f.add('grid-span');
    if (n.text !== undefined) f.add('text');
    for (const c of n.children ?? []) walk(c, n.feature ?? parent);
  };
  walk(tree, undefined);
  return [...f].sort();
}

// ── CSS のスタイルシート

/** 性質と、その値の作り方 (ファジングの CSS。極端な値を混ぜる) */
const CSS_PROPS = {
  display: (t) => t.pick(['block', 'inline', 'flex', 'grid', 'inline-block', 'table', 'table-cell', 'list-item', 'none', 'contents', 'flow-root', 'inline-grid', 'ruby', 'run-in']),
  position: (t) => t.pick(['static', 'relative', 'absolute', 'fixed', 'sticky', 'running(h)']),
  float: (t) => t.pick(['left', 'right', 'none', 'footnote', 'inline-start', 'top', 'snap-block']),
  width: (t) => cssLen(t),
  height: (t) => cssLen(t),
  'min-height': (t) => cssLen(t),
  'max-width': (t) => cssLen(t),
  margin: (t) => `${cssLen(t)} ${cssLen(t)}`,
  padding: (t) => cssLen(t),
  'font-size': (t) => cssLen(t),
  'line-height': (t) => t.pick(['normal', '0', '1', '1.5', '-2', '1e5', cssLen(t)]),
  'letter-spacing': (t) => cssLen(t),
  'word-spacing': (t) => cssLen(t),
  'text-indent': (t) => `${cssLen(t)}${t.chance(0.2) ? ' hanging each-line' : ''}`,
  'column-count': (t) => t.pick(['1', '2', '3', '0', '-1', '9999', 'auto']),
  'column-width': (t) => cssLen(t),
  'column-span': (t) => t.pick(['all', 'none']),
  'grid-template-columns': (t) => t.pick(['repeat(3, 1fr)', 'repeat(auto-fill, minmax(10px, 1fr))', 'subgrid', 'masonry', `repeat(${t.int(0, 5000)}, 1px)`, '1fr auto 1fr', 'none']),
  'grid-column': (t) => t.pick(['1 / -1', `span ${t.int(1, 2000)}`, 'auto', '-1 / 1', `${t.int(-100, 100)}`]),
  'flex-wrap': (t) => t.pick(['wrap', 'nowrap', 'wrap-reverse']),
  flex: (t) => t.pick(['1', '0 0 auto', `${t.int(0, 1e6)} 1 0`, 'none', '1 1 -5px']),
  order: (t) => String(t.int(-1e6, 1e6)),
  'writing-mode': (t) => t.pick(['horizontal-tb', 'vertical-rl', 'vertical-lr', 'sideways-rl', 'sideways-lr']),
  'text-orientation': (t) => t.pick(['mixed', 'upright', 'sideways']),
  'text-combine-upright': (t) => t.pick(['all', 'digits 4', 'none']),
  direction: (t) => t.pick(['ltr', 'rtl']),
  'unicode-bidi': (t) => t.pick(['embed', 'isolate', 'bidi-override', 'plaintext']),
  'text-align': (t) => t.pick(['justify', 'center', 'end', 'match-parent', 'justify-all']),
  'text-align-last': (t) => t.pick(['justify', 'auto', 'center']),
  hyphens: (t) => t.pick(['auto', 'manual', 'none']),
  'white-space': (t) => t.pick(['pre', 'nowrap', 'pre-wrap', 'break-spaces', 'pre-line']),
  'overflow-wrap': (t) => t.pick(['anywhere', 'break-word', 'normal']),
  'word-break': (t) => t.pick(['break-all', 'keep-all', 'auto-phrase']),
  transform: (t) => t.pick(['rotate(45deg)', 'scale(0)', 'scale(1e6)', 'matrix(0,0,0,0,0,0)', 'skewX(90deg)', 'translate(1e9px)', 'perspective(0) rotateX(80deg)']),
  'box-shadow': (t) => `${cssLen(t)} ${cssLen(t)} ${t.pick(['0', '10px', '1e4px'])} ${t.color()}`,
  'text-shadow': (t) => `1px 1px ${t.pick(['0', '5px', '1e5px'])} ${t.color()}`,
  'border-radius': (t) => cssLen(t),
  border: (t) => `${cssLen(t)} ${t.pick(['solid', 'double', 'groove', 'dotted', 'dashed', 'ridge'])} ${t.color()}`,
  'border-image': (t) => t.pick(['linear-gradient(red, blue) 30', 'url(a.png) 10 round']),
  background: (t) => t.pick([t.color(), `linear-gradient(${t.int(0, 360)}deg, ${t.color()}, ${t.color()})`, `repeating-radial-gradient(${t.color()} 0, ${t.color()} 0.001px)`, `conic-gradient(${t.color()}, ${t.color()})`, 'url(a.png) repeat', 'url(b.svg) no-repeat center / cover']),
  opacity: (t) => t.pick(['0', '0.5', '1', '-1', '2']),
  filter: (t) => t.pick(['blur(5px)', 'blur(1e4px)', 'drop-shadow(2px 2px 2px red)', 'grayscale(1)']),
  'clip-path': (t) => t.pick(['circle(50%)', 'polygon(0 0, 100% 0, 50% 100%)', 'inset(10px round 5px)', 'none']),
  'shape-outside': (t) => t.pick(['circle(50%)', 'ellipse()', 'url(a.png)', 'polygon(0 0, 10px 100px)', 'inset(5px)']),
  'list-style-type': (t) => t.pick(['decimal', 'cjk-ideographic', 'lower-greek', '"→"', 'symbols(cyclic "*")', 'none', 'hiragana-iroha']),
  'counter-increment': (t) => `c ${t.int(-1e9, 1e9)}`,
  content: (t) => t.pick(['"x"', 'counter(c)', 'counters(c, ".")', 'attr(title)', 'target-counter(attr(href), page)', 'leader(dotted)', 'string(h)', 'element(h)', 'open-quote', 'url(a.png)', 'counter(page) " / " counter(pages)']),
  'string-set': () => 'h content(text)',
  'break-before': (t) => t.pick(['page', 'left', 'right', 'recto', 'column', 'avoid', 'avoid-page']),
  'break-inside': (t) => t.pick(['avoid', 'avoid-page', 'avoid-column']),
  widows: (t) => String(t.int(0, 1e4)),
  orphans: (t) => String(t.int(0, 1e4)),
  'table-layout': (t) => t.pick(['fixed', 'auto']),
  'border-collapse': (t) => t.pick(['collapse', 'separate']),
  'border-spacing': (t) => cssLen(t),
  'vertical-align': (t) => t.pick(['top', 'middle', 'super', 'sub', '-1e5px', 'text-top', '50%']),
  'ruby-position': (t) => t.pick(['over', 'under', 'inter-character', 'alternate']),
  'text-emphasis': (t) => t.pick(['filled sesame', 'open circle red', '"x"']),
  'text-decoration': (t) => t.pick(['underline wavy', 'line-through double', 'overline dotted 1e3px']),
  'font-family': (t) => t.pick(['serif', 'sans-serif', 'monospace', 'math', 'emoji', 'F, serif', 'system-ui']),
  'font-weight': (t) => t.pick(['bold', '100', '1000', '1', 'bolder']),
  'font-style': (t) => t.pick(['italic', 'oblique 90deg', 'normal']),
  'font-variant': (t) => t.pick(['small-caps', 'all-petite-caps', 'east-asian-width-values', 'jis78']),
  'font-feature-settings': (t) => t.pick(['"liga" 0', '"palt"', '"vert"', '"zzzz" 999999']),
  'font-variation-settings': (t) => t.pick(['"wght" 900', '"wdth" -1e9']),
  'line-clamp': (t) => String(t.int(0, 1e6)),
  'aspect-ratio': (t) => t.pick(['1', '0', '16 / 9', '1e9']),
  'object-fit': (t) => t.pick(['cover', 'contain', 'none', 'scale-down']),
  'page': (t) => t.pick(['wide', 'auto', 'x']),
  'mix-blend-mode': (t) => t.pick(['multiply', 'screen', 'difference']),
  isolation: () => 'isolate',
  'z-index': (t) => String(t.int(-2e9, 2e9)),
  'inset': (t) => cssLen(t),
};

function cssLen(t) {
  return t.pick(['0', 'auto', `${t.int(0, 300)}px`, `${t.int(0, 10)}em`, `${t.int(0, 100)}%`, `${t.int(0, 50)}vw`, '-10px', '1e9px', '-1e9px', '0.0001px', 'calc(100% - 1e9px)', 'min(10px, 5%)', 'max-content', 'min-content', 'fit-content(50%)', 'var(--x, 3px)', `${t.int(1, 5)}lh`, '1ic', '2rlh']);
}

/** 種を決めた乱数の、CSS のスタイルシート (選択子・性質・@page・@media・@font-face・@counter-style) */
export function cssSheet(seed, { rules = 20 } = {}) {
  const t = tools(seed);
  const { int, pick, chance } = t;
  const sel = () => {
    const simple = () => pick(['p', 'div', 'h1', 'li', 'td', 'span', 'body', '*', 'table', 'ul', ':root', 'p:first-child', 'p:nth-child(2n+1)', 'li:nth-of-type(odd)', ':not(p)', ':is(p, li)', ':where(div)', 'p:has(span)', '[title]', '[lang|=ja]', 'p::before', 'p::after', 'p::first-letter', 'p::first-line', 'li::marker', '::footnote-call', '::footnote-marker']);
    let s = simple();
    for (let k = 0, n = int(0, 3); k < n; k++) s = `${simple().replace(/::.*/, '')}${pick([' ', ' > ', ' + ', ' ~ '])}${s}`;
    return s;
  };
  const decls = () =>
    Array.from({ length: int(1, 6) }, () => {
      const [k, f] = pick(Object.entries(CSS_PROPS));
      return `${k}: ${f(t)}${chance(0.05) ? ' !important' : ''}`;
    }).join('; ');
  const out = [];
  if (chance(0.5)) out.push(`@page { size: ${pick(['A4', 'A5 landscape', '100mm 50mm', '1px 1px', '1e5mm 10mm', 'auto'])}; margin: ${cssLen(t)}; @top-center { content: string(h) } @bottom-right { content: counter(page) } }`);
  if (chance(0.2)) out.push(`@page :first { margin-top: ${cssLen(t)} } @page wide { size: landscape }`);
  if (chance(0.2)) out.push(`@counter-style c${int(0, 9)} { system: ${pick(['cyclic', 'fixed', 'symbolic', 'alphabetic', 'numeric', 'additive'])}; symbols: "a" "b"; ${chance(0.3) ? 'additive-symbols: 1000 M, 1 I;' : ''} range: ${pick(['auto', '1 1e9', 'infinite infinite'])} }`);
  if (chance(0.15)) out.push(`@font-face { font-family: F; src: url(${pick(['missing.ttf', 'a.png', 'data:font/ttf;base64,AAEAAA=='])}) }`);
  if (chance(0.15)) out.push('@footnote { float: bottom; max-height: 1e9px }');
  for (let k = 0; k < rules; k++) {
    const r = `${sel()} { ${decls()} }`;
    out.push(chance(0.1) ? `@media ${pick(['print', 'screen', '(min-width: 10px)', 'not all'])} { ${r} }` : chance(0.05) ? `@supports (display: grid) { ${r} }` : r);
  }
  return out.join('\n');
}
