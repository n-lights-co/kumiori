/**
 * cssSelector — CSS のセレクタを読み、要素に合うかを調べる (ブラウザを経由しないカスケード用)。
 *
 *  - 単純セレクタ: 型 (* を含む)・#id・.class・[属性] (= ~= |= ^= $= *=、i)・疑似クラス
 *  - 結合子: 子孫 ( )・子 (>)・隣接 (+)・後続 (~)
 *  - 疑似クラス: :root :first-child :last-child :only-child :nth-child() :nth-last-child() :first-of-type :last-of-type
 *    :only-of-type :nth-of-type() :nth-last-of-type() :not() :is() :where() :matches() :has() :empty :lang() :link :any-link
 *    :checked :disabled :enabled。動的な疑似クラス (:hover など) は合わない
 *  - 疑似要素: ::before ::after (:before :after も)。ほかの疑似要素は名前だけ持つ
 *  - 詳細度は [id, class, type] を 1 つの数 (a×10⁶ + b×10³ + c) にする
 *  - 名前空間 (CSS Namespaces 3 §2・Selectors 4 §5.3・§6.4): @namespace で宣言した接頭辞 (ns|E・ns|*・*|E・|E、[ns|att]・[*|att]・[|att]) と、
 *    既定の名前空間。宣言の表は、規則ごとに parseSelectorList に渡す (NamespaceMap)
 */
import { cssNestLimit } from './limits';
import { splitTop } from './cssText';
import { trimCss, trimCssStart } from './whitespace';

type AttrOp = '' | '=' | '~=' | '|=' | '^=' | '$=' | '*=';

/**
 * スタイルシートの名前空間の宣言 (CSS Namespaces 3 §2: @namespace の規則)。default は既定の名前空間 (型セレクタと全称セレクタに当たる。
 * 属性のセレクタには当たらない)、prefixes は接頭辞 → 名前空間の URI。宣言はスタイルシートごと
 */
export interface NamespaceMap {
  default?: string;
  prefixes: ReadonlyMap<string, string>;
}

interface Compound {
  tag?: string;
  /**
   * 要素の名前空間の条件 (Selectors 4 §5.3)。無ければ、どの名前空間の要素にも合う (*|E、宣言の無いときの E)。
   * null は名前空間の無い要素 (|E)、文字列はその URI の要素 (ns|E、既定の名前空間を宣言したときの E・* と、型セレクタの無い複合セレクタ)
   */
  ns?: string | null;
  ids: string[];
  classes: string[];
  /** ci: true は i (大文字小文字を区別しない)、false は s (区別する)、undefined は属性の名前で決める (HTML 5.2 §4.15.1) */
  attrs: Array<{ name: string; op: AttrOp; value: string; ci?: boolean; ns?: string | null | '*' }>;
  /** of: :nth-child(An+B of S) の S。subSiblings: :has() の相対セレクタ (sub) ごとの、先頭の結合子が + ~ か */
  pseudos: Array<{ name: string; arg?: string; sub?: Selector[]; nth?: [number, number]; of?: Selector[]; subSiblings?: boolean[] }>;
  /** :scope を見るか (:is()・:not()・of S の中のものも含む。:has() の中は、基準を自分に置き換えるので数えない)。照合の結果を基準によらず覚えられるかの判定に使う */
  usesScope?: boolean;
}

/** 右から左へ: compounds[i] と compounds[i+1] の間の結合子が combs[i] */
export interface Selector {
  compounds: Compound[];
  combs: string[];
  /** 疑似要素 (before / after など。無ければ undefined) */
  pseudoElement?: string;
  specificity: number;
  /** :has() か :nth-child(… of S) を含むか、backtrack のセレクタを含む (入れ子の中も)。照合の結果を覚えて使う (SelectorMemo) */
  heavy?: boolean;
  /** 後戻りする結合子 (子孫 ( )・後続の兄弟 (~)) を 2 つ以上持つ。照合の途中の結果を覚えて使う (SelectorMemo.chain・SelectorMemo.bt) */
  backtrack?: boolean;
  /** backtrack のセレクタで、結合子がすべて同じ (すべて子孫か、すべて後続の兄弟)。その結合子。要素ごとに 1 つの数を覚えて照合する (SelectorMemo.chain) */
  chain?: ' ' | '~';
  /**
   * 照合の手間が大きすぎるので、どの要素にも当てないセレクタ (結合子の種類が混ざった backtrack のセレクタで、複合セレクタの数が
   * MAX_BACKTRACK_COMPOUNDS を超えるもの。:is()・:not()・:has() などの中にそれを含むものも)
   */
  tooComplex?: boolean;
  /**
   * 結合子の種類が混ざった backtrack のセレクタ (照合に SelectorMemo.bt を使うもの) であるか、:is()・:not()・:has() などの中にそれを含む。
   * 覚えの予算 (SelectorMemo.btBudget) を使い切った後は、当てない
   */
  btMixed?: boolean;
  /** どれかの複合セレクタが :scope を見る (Compound.usesScope) */
  usesScope?: boolean;
}

/**
 * 関数の形の疑似クラス (:is()・:not()・:has() など) の入れ子の深さの上限。超えるセレクタは読めないものとして扱う (その規則を捨てる)。
 * 入れ子ごとに parseComplex を再帰で呼ぶので、:is(:is(:is(… を数千段に重ねた数十 KB のセレクタで、呼び出しの段が尽きていた
 * (Maximum call stack size exceeded)。実在のスタイルシートの入れ子は数段 (:not(:has(:is(…))) ほど) なので、32 段あれば足りる
 */
const MAX_SELECTOR_NESTING = 32;
let selectorNesting = 0;

/**
 * 後戻りする結合子 (子孫・後続の兄弟) を 2 つ以上持ち、結合子の種類が混ざったセレクタ (a ~ b c など) の、複合セレクタの数の上限。
 * 超えるセレクタは、どの要素にも当てない (Selector.tooComplex。カスケードは警告に出す)。
 * そのようなセレクタの照合は、途中の結果を (複合セレクタの位置, 要素) ごとに覚えるので (SelectorMemo.bt)、手間と覚えの大きさが
 * 複合セレクタの数 × 要素の数になる。数千の結合子を重ねたセレクタ (入力の長さの 2 乗) で、メモリを使い切ってプロセスが落ちていた。
 * 実在のスタイルシートのセレクタの複合セレクタは十数個まで (後戻りする結合子を何十も重ねたものは無い) なので、64 あれば届かない。
 * 64 なら、要素 10 万個の文書でも、1 つのセレクタの照合は数百万回・覚えは十数 MB に収まる。
 * 結合子がすべて同じ種類のセレクタ (Selector.chain) は、要素の数に比例する手間で照合するので、上限を置かない
 */
export const MAX_BACKTRACK_COMPOUNDS = 64;

const spec = (a: number, b: number, c: number) => a * 1e6 + b * 1e3 + c;

/**
 * セレクタの並び (a, b) を読む。どれか 1 つでも読めなければ、並び全体を読めないとして空を返す (Selectors 4 §3.9)。
 * forgiving (:is()・:where() の中) なら、読めないものだけ捨てる
 */
export function parseSelectorList(text: string, forgiving = false, ns: NamespaceMap | undefined = activeNs): Selector[] {
  const saved = activeNs;
  activeNs = ns;
  try {
    const out: Selector[] = [];
    for (const part of splitComma(text)) {
      const s = parseComplex(trimCss(part));
      if (s) out.push(s);
      else if (!forgiving) return [];
    }
    return out;
  } finally {
    activeNs = saved;
  }
}
/** 読んでいるセレクタの名前空間の宣言 (入れ子の :is()・:not()・:has() などの中も、外と同じ宣言で読む) */
let activeNs: NamespaceMap | undefined;
/** 名前空間の接頭辞 (ns|・*|・|) を、要素の条件にする。* は undefined (どれでも)、空は null (名前空間なし)。宣言の無い接頭辞は false (読めない) */
function nsOfPrefix(prefix: string): string | null | '*' | false {
  if (prefix === '*') return '*';
  if (prefix === '') return null;
  // 宣言の無い接頭辞を使ったセレクタは読めない (CSS Namespaces 3 §2・Selectors 4 §5.3)
  return activeNs?.prefixes.get(prefix) ?? false;
}
/** セレクタを覚えるときのキーの、名前空間の宣言の部分 (宣言の無いシートは空) */
export function namespaceKey(ns: NamespaceMap | undefined): string {
  if (!ns) return '';
  // シートの規則はどれも同じ表を持つので、表ごとに 1 度だけ作る (規則の数 × 宣言の数の手間にしない)
  let k = nsKeys.get(ns);
  if (k === undefined) nsKeys.set(ns, (k = `${ns.default ?? ''}\u0001${[...ns.prefixes].map(([p, v]) => `${p}=${v}`).join('\u0001')}`));
  return k;
}
const nsKeys = new WeakMap<NamespaceMap, string>();

/** 知っている疑似クラス (動的なもの・この処理では合わないものも含む)。知らない疑似クラスは、セレクタを読めなくする */
const KNOWN_PSEUDO_CLASSES = new Set(
  (
    'root scope first-child last-child only-child first-of-type last-of-type only-of-type nth-child nth-last-child nth-of-type nth-last-of-type ' +
    'not is where matches -webkit-any has empty lang dir link any-link visited local-link target target-within hover active focus focus-within ' +
    'focus-visible checked disabled enabled default indeterminate valid invalid in-range out-of-range required optional read-only read-write ' +
    'placeholder-shown autofill user-valid user-invalid blank current past future playing paused defined open closed modal fullscreen ' +
    'popover-open host host-context first left right heading'
  ).split(' '),
);
/** 知っている疑似要素 */
const KNOWN_PSEUDO_ELEMENTS = new Set('before after first-line first-letter marker placeholder selection backdrop footnote-call footnote-marker file-selector-button grammar-error spelling-error target-text cue'.split(' '));

/** セレクタの並びをカンマで分ける (括弧・[ ]・文字列の中では分けない) */
const splitComma = (s: string): string[] => splitTop(s, ',', { brackets: true });
/**
 * セレクタの並びの、カンマで分けた 1 つずつの字 (前後の空白を除く)。parseSelectorList (forgiving でないもの) が読めた並びでは、
 * 返す Selector と同じ数・同じ順 (1 つの部分から 1 つの Selector を作るので)
 */
export const selectorListParts = (s: string): string[] => splitComma(s).map((p) => trimCss(p));

/** 16 進の逃がしの字。0・サロゲート・0x10FFFF を超える値は U+FFFD (CSS Syntax 3 §4.3.7) */
const cssCodePoint = (hex: string) => {
  const cp = parseInt(hex, 16);
  return String.fromCodePoint(cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? 0xfffd : cp);
};
// 逃がし (CSS Syntax 3 §4.3.7): 16 進の逃がしは、後ろの空白 1 つまでを含む。ほかの字の逃がしは、その字
const ESC = String.raw`\\(?:[0-9a-fA-F]{1,6}[ \t\n\r\f]?|[^\n\r\f0-9a-fA-F])`;
const IDENT = new RegExp(String.raw`^-?(?:[_a-zA-Z\u0080-\uffff]|${ESC})(?:[-_a-zA-Z0-9\u0080-\uffff]|${ESC})*`);
const unesc = (s: string) => s.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\(.)/g, (_m, h: string | undefined, ch: string | undefined) => (h ? cssCodePoint(h) : (ch ?? '')));

function parseComplex(text: string): Selector | undefined {
  if (selectorNesting >= cssNestLimit(MAX_SELECTOR_NESTING)) return undefined;
  selectorNesting++;
  try {
    return parseComplex1(text);
  } finally {
    selectorNesting--;
  }
}

function parseComplex1(text: string): Selector | undefined {
  const compounds: Compound[] = [];
  const combs: string[] = [];
  let pseudoElement: string | undefined;
  let a = 0;
  let b = 0;
  let c = 0;
  let i = 0;
  let cur: Compound = { ids: [], classes: [], attrs: [], pseudos: [] };
  let empty = true;
  let heavy = false;
  let tooComplex = false;
  let btMixed = false;
  let curScope = false;
  const s = text;
  // 型セレクタ・全称セレクタを書いたか (無ければ、既定の名前空間を宣言したシートでは、その名前空間の要素にだけ合う。Selectors 4 §5.3)
  let typed = false;
  const push = () => {
    if (empty) return false;
    if (!typed && activeNs?.default !== undefined) cur.ns = activeNs.default;
    typed = false;
    if (curScope) cur.usesScope = true;
    curScope = false;
    compounds.push(cur);
    cur = { ids: [], classes: [], attrs: [], pseudos: [] };
    empty = true;
    return true;
  };
  while (i < s.length) {
    const ch = s[i];
    if (/[\t\n\f\r ]/.test(ch) || ch === '>' || ch === '+' || ch === '~') {
      // 結合子 (空白だけなら子孫)
      let j = i;
      let comb = ' ';
      while (j < s.length && /[\t\n\f\r >+~]/.test(s[j])) {
        if (s[j] !== ' ' && !/[\t\n\f\r ]/.test(s[j])) comb = s[j];
        j++;
      }
      // 末尾の結合子 (div >) は不正なセレクタ (Selectors 4 §16。空白だけなら末尾の空白)
      if (j >= s.length) {
        if (comb !== ' ') return undefined;
        break;
      }
      if (!push()) {
        if (comb === ' ') {
          i = j;
          continue;
        }
        return undefined; // 先頭の結合子 (相対セレクタ) はここでは読まない
      }
      combs.push(comb);
      i = j;
      continue;
    }
    empty = false;
    if (ch === '*' || ch === '|') {
      // 全称セレクタ (*・ns|*・*|*・|*) か、接頭辞の * か空の型セレクタ (*|E・|E)
      let prefix: string | undefined;
      if (ch === '*') i++;
      if (s[i] === '|' && s[i + 1] !== '=') {
        prefix = ch === '*' ? '*' : '';
        i++;
        if (s[i] === '*') i++;
        else {
          const m2 = IDENT.exec(s.slice(i));
          if (!m2) return undefined;
          cur.tag = unesc(m2[0]).toLowerCase();
          i += m2[0].length;
          c++;
        }
      } else if (ch === '|') return undefined;
      const nsv = prefix === undefined ? (activeNs?.default ?? '*') : nsOfPrefix(prefix);
      if (nsv === false) return undefined;
      if (nsv !== '*') cur.ns = nsv;
      typed = true;
    } else if (ch === '#' || ch === '.') {
      const m = IDENT.exec(s.slice(i + 1));
      if (!m) return undefined;
      if (ch === '#') {
        cur.ids.push(unesc(m[0]));
        a++;
      } else {
        cur.classes.push(unesc(m[0]));
        b++;
      }
      i += 1 + m[0].length;
    } else if (ch === '[') {
      const close = findClose(s, i, '[', ']');
      if (close < 0) return undefined;
      const body = trimCss(s.slice(i + 1, close));
      const m = /^((?:[-\w*]*\|(?!=))?[-\w]+)[\t\n\f\r ]*(?:([~|^$*]?=)[\t\n\f\r ]*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\t\n\f\r \]]+))[\t\n\f\r ]*([iIsS])?)?$/.exec(body);
      if (!m) return undefined;
      const flag = (m[6] ?? '').toLowerCase();
      // 属性の名前空間 (Selectors 4 §6.4): ns|att はその名前空間、*|att はどれでも、|att と接頭辞の無い att は名前空間の無い属性
      // (既定の名前空間は属性に当たらない)。接頭辞の無いものは、前のとおり名前で引く
      const bar = m[1].indexOf('|');
      const an = bar >= 0 ? nsOfPrefix(m[1].slice(0, bar)) : undefined;
      if (an === false) return undefined;
      cur.attrs.push({ name: m[1].slice(bar + 1).toLowerCase(), op: (m[2] ?? '') as AttrOp, value: unesc(m[3] ?? m[4] ?? m[5] ?? ''), ...(flag ? { ci: flag === 'i' } : {}), ...(bar >= 0 ? { ns: an } : {}) });
      b++;
      i = close + 1;
    } else if (ch === ':') {
      const isElement = s[i + 1] === ':';
      const start = i + (isElement ? 2 : 1);
      const m = IDENT.exec(s.slice(start));
      if (!m) return undefined;
      const name = m[0].toLowerCase();
      let j = start + m[0].length;
      let arg: string | undefined;
      if (s[j] === '(') {
        const close = findClose(s, j, '(', ')');
        if (close < 0) return undefined;
        arg = trimCss(s.slice(j + 1, close));
        j = close + 1;
      }
      i = j;
      if (isElement || name === 'before' || name === 'after' || name === 'first-line' || name === 'first-letter') {
        // 知らない疑似要素・疑似要素の後ろのものは読めない
        if (!KNOWN_PSEUDO_ELEMENTS.has(name) || pseudoElement) return undefined;
        pseudoElement = name;
        c++;
        continue;
      }
      if (!KNOWN_PSEUDO_CLASSES.has(name) || pseudoElement) return undefined;
      const p: Compound['pseudos'][number] = { name, ...(arg !== undefined ? { arg } : {}) };
      if (/^(not|is|where|matches|-webkit-any|has)$/.test(name)) {
        // :is()・:where() は読めないものだけ捨てる。:not()・:has() は 1 つでも読めなければ読めない
        const forgiving = !/^(not|has)$/.test(name);
        if (name === 'has') {
          // :has() の引数は相対セレクタの並び (Selectors 4 §4.5)。相対セレクタは、1 つずつ、基準の要素 (:scope) と結合子を先頭に補って読む
          // (結合子が無ければ子孫。§3.4)。補った :scope は詳細度に数えない。疑似要素は :has() の中に書けない
          p.sub = [];
          p.subSiblings = [];
          for (const rel of splitComma(arg ?? '')) {
            const sub = parseComplex(`:scope ${trimCss(rel)}`);
            if (!sub || sub.pseudoElement) return undefined;
            sub.specificity -= spec(0, 1, 0);
            p.sub.push(sub);
            p.subSiblings.push(/^[+~]/.test(trimCss(rel)));
          }
          heavy = true;
          if (p.sub.some((x) => x.tooComplex)) tooComplex = true;
          if (p.sub.some((x) => x.btMixed)) btMixed = true;
        } else {
          p.sub = parseSelectorList(arg ?? '', forgiving);
          if (p.sub.some((x) => x.heavy)) heavy = true;
          if (p.sub.some((x) => x.tooComplex)) tooComplex = true;
          if (p.sub.some((x) => x.btMixed)) btMixed = true;
          if (p.sub.some((x) => x.usesScope)) curScope = true;
        }
        if (!p.sub.length && !forgiving) return undefined;
        // :is・:not・:has は中で一番高い詳細度、:where は 0
        if (name !== 'where') {
          const top = Math.max(0, ...p.sub.map((x) => x.specificity));
          a += Math.floor(top / 1e6);
          b += Math.floor((top % 1e6) / 1e3);
          c += top % 1e3;
        }
      } else {
        if (/^nth-/.test(name)) {
          const ofM = splitNthOf(arg ?? '');
          const nth = parseNth(ofM ? ofM[1] : (arg ?? ''));
          if (!nth) return undefined;
          p.nth = nth;
          // :nth-child(An+B of S): S に合う兄弟の中の順。詳細度に S の一番高いものを足す (Selectors 4 §13.3.1)
          if (ofM && /^nth-(last-)?child$/.test(name)) {
            p.of = parseSelectorList(ofM[2]);
            if (!p.of.length) return undefined;
            heavy = true;
            if (p.of.some((x) => x.tooComplex)) tooComplex = true;
            if (p.of.some((x) => x.btMixed)) btMixed = true;
            if (p.of.some((x) => x.usesScope)) curScope = true;
            const top = Math.max(0, ...p.of.map((x) => x.specificity));
            a += Math.floor(top / 1e6);
            b += Math.floor((top % 1e6) / 1e3);
            c += top % 1e3;
          } else if (ofM) return undefined;
        }
        if (name === 'scope') curScope = true;
        b++;
      }
      cur.pseudos.push(p);
    } else if (ch === '&') {
      i++;
    } else {
      const m = IDENT.exec(s.slice(i));
      if (!m) return undefined;
      // 名前空間の接頭辞 (svg|rect・svg|* など。Selectors 4 §5.3)。接頭辞が無ければ、既定の名前空間 (宣言の無いときは、どれでも)
      let tag: string | undefined = m[0];
      i += tag.length;
      let nsv: string | null | '*' | false = activeNs?.default ?? '*';
      if (s[i] === '|' && s[i + 1] !== '=') {
        nsv = nsOfPrefix(unesc(tag));
        if (s[i + 1] === '*') {
          tag = undefined;
          i += 2;
        } else {
          const m2 = IDENT.exec(s.slice(i + 1));
          if (!m2) return undefined;
          tag = m2[0];
          i += 1 + m2[0].length;
        }
      }
      if (nsv === false) return undefined;
      if (nsv !== '*') cur.ns = nsv;
      typed = true;
      if (tag !== undefined) {
        cur.tag = unesc(tag).toLowerCase();
        c++;
      }
    }
  }
  if (!push() && !compounds.length) return undefined;
  // 右から左に並べる
  compounds.reverse();
  combs.reverse();
  // 子孫・後続の兄弟の結合子が 2 つ以上あると、素直な後戻りの照合は、合わない祖先 (兄弟) の選び方を総当たりする (SelectorMemo.chain・SelectorMemo.bt)
  const backtrack = combs.filter((x) => x === ' ' || x === '~').length >= 2;
  if (backtrack) heavy = true;
  // 結合子がすべて同じなら、要素ごとに 1 つの数を覚えて照合する (chainPrefix)。混ざっていれば (位置, 要素) ごとに覚えるので、複合セレクタの数に上限を置く
  const chain = backtrack && combs.every((x) => x === combs[0]) ? (combs[0] as ' ' | '~') : undefined;
  if (backtrack && !chain) btMixed = true;
  if (backtrack && !chain && compounds.length > MAX_BACKTRACK_COMPOUNDS) tooComplex = true;
  return {
    compounds,
    combs,
    ...(pseudoElement ? { pseudoElement } : {}),
    specificity: spec(a, b, c),
    ...(heavy ? { heavy } : {}),
    ...(backtrack ? { backtrack } : {}),
    ...(chain ? { chain } : {}),
    ...(tooComplex ? { tooComplex } : {}),
    ...(btMixed ? { btMixed } : {}),
    ...(compounds.some((x) => x.usesScope) ? { usesScope: true } : {}),
  };
}

/**
 * :nth-child() の引数を「An+B」と「of の後ろのセレクタ」に分ける ([全体, An+B, S]。of が無ければ undefined)。
 * /^(.*?)\s+of\s+(.*)$/s と同じ分け方 (最初の「空白 of 空白」で分け、前後の空白は含めない) を、正規表現の後戻りなしで行う:
 * 元の正規表現は、空白の長い並びのある引数 (:nth-child(a + 改行 10 万個) で、空白の並びの長さの 2 乗の時間がかかった
 */
function splitNthOf(arg: string): [string, string, string] | undefined {
  const m = /[\t\n\f\r ]of[\t\n\f\r ]/.exec(arg);
  if (!m) return undefined;
  let start = m.index;
  while (start > 0 && /[\t\n\f\r ]/.test(arg[start - 1])) start--;
  return [arg, arg.slice(0, start), trimCssStart(arg.slice(m.index + 3))];
}

function findClose(s: string, from: number, open: string, close: string): number {
  let depth = 0;
  let quote = '';
  for (let k = from; k < s.length; k++) {
    const ch = s[k];
    if (quote) {
      if (ch === '\\') k++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return k;
  }
  return -1;
}

/** an+b (odd・even を含む) → [a, b] */
export function parseNth(t: string): [number, number] | undefined {
  // 空白は、前後と、B の符号の前後 (2n + 1・2n- 1・2n -1) だけに書ける (CSS Syntax 3 §6.2 の An+B の文法。2 n+1・- n+1・+ 5 は読めない)
  const s = trimCss(t).toLowerCase();
  if (s === 'odd') return [2, 1];
  if (s === 'even') return [2, 0];
  if (/^[+-]?\d+$/.test(s)) return [0, parseInt(s, 10)];
  const m = /^([+-]?\d*)n(?:[\t\n\f\r ]*([+-])[\t\n\f\r ]*(\d+))?$/.exec(s);
  if (!m) return undefined;
  const a = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : parseInt(m[1], 10);
  return [a, m[3] ? parseInt(m[2] + m[3], 10) : 0];
}

const nthOk = ([a, b]: [number, number], pos: number) => (a === 0 ? pos === b : (pos - b) / a >= 0 && (pos - b) % a === 0);

const elementChildren = (p: Node | null): Element[] => {
  const out: Element[] = [];
  for (let n = p?.firstChild ?? null; n; n = n.nextSibling) if (n.nodeType === 1) out.push(n as Element);
  return out;
};
/**
 * 親ごとの子の要素の一覧と、要素の位置・種類ごとの位置を覚えておく (構造の疑似クラスを、兄弟の多い親で毎回作り直さない)。
 * 最初と最後の子が変わっているか、調べる要素 el の覚えた位置の前後の兄弟が今と違えば作り直す (文書を書き換えた後でも古い一覧を使わない)。
 * 子の数は見ない: linkedom の childNodes.length は子の数に比例する時間がかかり、兄弟 n 個の照合が n² になる
 */
interface SibInfo { first: Node | null; last: Node | null; all: Element[]; pos: Map<Element, number>; types: Map<string, Element[]>; typePos: Map<Element, number> }
const sibCache = new WeakMap<Node, SibInfo>();
const sibInfo = (p: Node, el: Element): SibInfo => {
  const c = sibCache.get(p);
  if (c && c.first === p.firstChild && c.last === p.lastChild) {
    const k = c.pos.get(el);
    if (k !== undefined && (c.all[k - 1] ?? null) === prevEl(el) && (c.all[k + 1] ?? null) === nextEl(el)) return c;
  }
  const all = elementChildren(p);
  const pos = new Map<Element, number>();
  const types = new Map<string, Element[]>();
  const typePos = new Map<Element, number>();
  all.forEach((e, k) => {
    pos.set(e, k);
    const t = nameOf(e);
    let list = types.get(t);
    if (!list) types.set(t, (list = []));
    typePos.set(e, list.length);
    list.push(e);
  });
  const info = { first: p.firstChild, last: p.lastChild, all, pos, types, typePos };
  sibCache.set(p, info);
  return info;
};
const parentEl = (el: Element): Element | null => {
  const p = el.parentNode;
  return p && p.nodeType === 1 ? (p as Element) : null;
};
const prevEl = (el: Element): Element | null => {
  for (let n = el.previousSibling; n; n = n.previousSibling) if (n.nodeType === 1) return n as Element;
  return null;
};
const nextEl = (el: Element): Element | null => {
  for (let n = el.nextSibling; n; n = n.nextSibling) if (n.nodeType === 1) return n as Element;
  return null;
};
const nameOf = (el: Element) => (el.localName ?? el.nodeName).toLowerCase();

/**
 * :has() と :nth-child(… of S) の照合の結果の覚え (疑似クラスごと・要素ごと)。
 * 覚えが無いと、:has() は要素ごとに子孫 (後続の兄弟) の全部を、of S は要素ごとに兄弟の全部を調べ直すので、入れ子にすると
 * 要素の数の (入れ子の段 + 1) 乗の時間がかかった (:has(:has(:has(b))) と 400 個の要素 (5.7KB) で 10 秒、
 * p:nth-child(2n of p:nth-child(2n of …)) の 4 重と 3000 個の p (24KB) で 80 秒超)。
 * 覚えは、木が変わらない間だけ使える: 1 回のカスケード (cascadeStyles) や 1 回の querySelectorAll の間だけ持ち、使い終えたら捨てる。
 * 渡さずに matches を呼ぶと、その 1 回の呼び出しの間だけの覚えを使う
 */
export interface SelectorMemo {
  /** :has() の疑似クラス → 要素 → 合うか */
  has: Map<object, WeakMap<Element, boolean>>;
  /** :has() の相対セレクタ → 要素 → 子孫に、右端の複合セレクタに合うものがあるか */
  desc: Map<Selector, WeakMap<Element, boolean>>;
  /** :has(~ X) の相対セレクタ → 親 → X に合う最後の子 (無ければ null) */
  lastSib: Map<Selector, WeakMap<Node, Element | null>>;
  /** :nth-child(… of S) の疑似クラス → 親 → S に合う子の順 */
  of: Map<object, WeakMap<Node, OfInfo>>;
  /**
   * 子孫の結合子の左側: セレクタ → 複合セレクタの位置 k → 要素 → その要素か祖先が、セレクタの k から先 (matchFrom(・, sel, k)) に合うか。
   * 深い入れ子 (128 段) の要素が多い文書で、要素ごとに祖先を根まで照合し直すと、段数 × 要素の数 × 規則の数の手間になる
   * (<h1><button> × 5 万で、既定のスタイルの :is(article, aside, nav, section) h1 などの照合に 3 秒)。scope の無い照合だけで使う
   */
  anc?: Map<Selector, Array<WeakMap<Element, boolean> | undefined>>;
  /**
   * 後続の兄弟の結合子の左側: セレクタ → 複合セレクタの位置 k → 親 → 子のうち、セレクタの k から先に初めに合うものの位置 (first。無ければ −1) と、
   * 初めから幾つの子を照合したか (scanned)。兄弟の多い文書で、要素ごとに前の兄弟を初めまでたどると、規則の数 × 要素の数 × 兄弟の数の手間になる
   * (.cN ~ * の規則 4,500 個と <p> 400 個で 40 秒ほど)。親ごとに 1 つの項目なので、覚えは小さい。scope の無い照合だけで使う
   */
  prev?: Map<Selector, Array<WeakMap<Node, { scanned: number; first: number }> | undefined>>;
  /**
   * 結合子がすべて同じ backtrack のセレクタ (Selector.chain) の照合の途中の結果: セレクタ → 基準 (:scope を見ないセレクタは基準によらず 1 つ)
   * → 要素 → chainPrefix の数 (祖先 (前の兄弟) に、左端から順に貪欲に合わせられた複合セレクタの数)。
   * 覚えが無いと、div を子孫の結合子で 60 個つないだセレクタ 500 個と 60 段の入れ子の div (126KB) で、合わない祖先の選び方を
   * 総当たりして (結合子の数 × 段数の組み合わせ) 30 秒を超えた。要素ごとに 1 つの数なので、手間と覚えの大きさは要素の数に比例する
   */
  chain?: Map<Selector, Map<object, WeakMap<Element, number>>>;
  /**
   * 結合子の種類が混ざった backtrack のセレクタの照合の途中の結果: セレクタ → 基準 → 要素 → 複合セレクタの位置 k ごとの 1 バイト (BtTable)
   * (BT_AT: matchFrom(要素, sel, k) / BT_UP: その要素か祖先が合うか / BT_BACK: その要素か前の兄弟が合うか。それぞれ 2 ビットで、0 は未定・1 は偽・2 は真)。
   * 手間と覚えの大きさは 複合セレクタの数 × 要素の数 に比例するので、複合セレクタの数に上限を置く (MAX_BACKTRACK_COMPOUNDS)
   */
  bt?: Map<Selector, Map<object, BtTable>>;
  /**
   * bt の覚えの大きさの予算の残り (バイトの見積もり。BT_ROW_BYTES)。undefined なら上限を置かない。
   * 1 つのセレクタの覚えは 複合セレクタの数 × 要素の数 に収まる (MAX_BACKTRACK_COMPOUNDS) が、規則の数には上限が無いので、
   * 1 回のカスケードで覚えの合計が 規則の数 × 要素の数 × 64 になる (そのようなセレクタ 100 個と要素 5000 個で 6 秒・500MB)。
   * 使い切った後は、btMixed のセレクタを当てない (btOver。onBtOver で知らせる)
   */
  btBudget?: number;
  /** btBudget を使い切った */
  btOver?: boolean;
  /** いま照合しているセレクタ (matches の 1 回) の中で、予算を使い切ったために照合を打ち切った (その照合の答えは偽にする) */
  btCut?: boolean;
  /** btBudget を初めて使い切ったときに呼ぶ (カスケードは警告に出す) */
  onBtOver?: () => void;
}
/**
 * bt の覚えの、セレクタ・基準ごとの表。要素ごとに 1 行 (複合セレクタの数のバイト) を、1 つの並び (data) に続けて置く
 * (要素ごとに Uint8Array を作ると、1 行に 240 バイトほどの余分がかかる。行の番号を引く WeakMap の項目は 1 つ 34 バイトほど)
 */
interface BtTable {
  row: WeakMap<Element, number>;
  data: Uint8Array;
  rows: number;
  /** 1 行の長さ (複合セレクタの数) */
  size: number;
}
const BT_AT = 0;
const BT_UP = 2;
const BT_BACK = 4;
/** 基準の無い照合と、:scope を見ないセレクタの照合の、覚えの鍵 */
const NO_SCOPE = {};
interface OfInfo { scope: Element | undefined; first: Node | null; last: Node | null; pos: Map<Element, number>; count: number }
export const createSelectorMemo = (opts: { btBudget?: number; onBtOver?: () => void } = {}): SelectorMemo => ({
  has: new Map(),
  desc: new Map(),
  lastSib: new Map(),
  of: new Map(),
  ...(opts.btBudget !== undefined ? { btBudget: opts.btBudget } : {}),
  ...(opts.onBtOver ? { onBtOver: opts.onBtOver } : {}),
});

/**
 * bt の覚えの 1 行 (要素 1 つの分) の大きさの見積もりの、行の長さ (複合セレクタの数のバイト) を除いた分 (バイト)。
 * 行の番号を引く WeakMap の項目の分で、Node 22 で 100 万個を作って測ると、1 つあたり 34 バイトほど。並びを伸ばすときの空きの分も見込んで 40
 */
const BT_ROW_BYTES = 40;

/**
 * 1 回のカスケードの、bt の覚えの大きさの予算 (バイトの見積もり。SelectorMemo.btBudget)。
 * 超えると、結合子の種類の混ざった backtrack のセレクタ (と、それを含むもの) を、それより後は当てない。
 * 既定のスタイルシートには、そのようなセレクタは無い。要素 1.7 万個の文書 (section 400 個) に、そのようなセレクタ 10 個
 * (main h2 ~ p a・section > p ~ ul li など。どれも多くの要素に当たる) を当てて 310 万ほどなので、3000 万なら、その 10 倍の大きさの文書でも届かない。
 * 届くのは、複合セレクタを数十個つないだセレクタを何十個も並べたもの (複合セレクタ 64 個のもの 100 個と要素 5000 個で、5200 万ほど要る)
 */
export const BT_MEMO_BUDGET = 30_000_000;

/**
 * 照合の結果が要素の親で決まるセレクタか: 右端の複合セレクタが条件の無い * (要素名・id・class・属性・疑似クラスが無い) で、
 * その左が子孫か子の結合子 (div *・*:nth-child(2n) > * など)。
 * 右端は、どの要素にも合うので (Selectors 4 §5.2)、合うかどうかは、子孫の結合子なら祖先のどれかが、子の結合子なら親が、
 * 左の部分に合うかで決まる (§16.1・§16.2)。要素の祖先は「親と、親の祖先」なので、同じ親の子 (兄弟) どうしで答えが同じ。
 * 規則の索引 (右端の id・class・要素名) で候補を絞れない規則なので、要素ごとに照合すると、規則の数 × 要素の数 × 祖先の段の数 の手間になる
 * (*:nth-child(kn+k) * を 1000 規則と、200 個の g に分けた図形 2 万個で 25 秒)。カスケードは、親ごとに 1 度だけ照合して、兄弟に使い回す。
 * 結合子の種類の混ざった backtrack のセレクタ (btMixed) は除く (覚えの予算を使い切った後の答えが、照合する順で変わるので、使い回さない)
 */
export function parentDecides(sel: Selector): boolean {
  const c = sel.compounds[0];
  return (
    sel.compounds.length > 1 &&
    (sel.combs[0] === ' ' || sel.combs[0] === '>') &&
    !sel.btMixed &&
    !c.tag &&
    !c.ids.length &&
    !c.classes.length &&
    !c.attrs.length &&
    !c.pseudos.length
  );
}

/**
 * 照合を「要素自身の右端の複合セレクタ」(matchesRightmost) と「その左の部分」(matchesAbove) に分けられるセレクタか:
 * 右端の左が子孫か子の結合子で、結合子の種類の混ざった backtrack のセレクタ (btMixed) でないもの。
 * 左の部分は、子孫の結合子なら祖先のどれかが、子の結合子なら親が合うかなので (Selectors 4 §16.1・§16.2)、要素の親で決まり、兄弟どうしで同じ。
 * 右端に要素名などがあっても、同じ名前の兄弟がそろって候補になると (*:nth-child(kn+k) span を 1000 規則と、200 個の section に分けた span 2 万個で 26 秒)、
 * 規則の数 × 要素の数 × 祖先の段の数 の手間になるので、カスケードは、左の部分の答えを親ごとに覚えて、兄弟に使い回す
 */
export const splitsAtParent = (sel: Selector): boolean => sel.compounds.length > 1 && (sel.combs[0] === ' ' || sel.combs[0] === '>') && !sel.btMixed;

/** el が、セレクタの右端の複合セレクタに合うか (splitsAtParent のセレクタ。基準の無い照合) */
export const matchesRightmost = (el: Element, sel: Selector, memo: SelectorMemo): boolean => matchCompound(el, sel.compounds[0], undefined, memo);

/**
 * matches(el, sel) のうち、el の右端の複合セレクタより左の部分 (splitsAtParent のセレクタ。基準の無い照合)。
 * matches(el, sel, undefined, memo) は matchesRightmost(el, sel, memo) && matchesAbove(el, sel, memo) と同じ
 */
export function matchesAbove(el: Element, sel: Selector, memo: SelectorMemo): boolean {
  if (sel.chain) return chainPrefix(el, sel, undefined, memo) >= sel.compounds.length - 1;
  return matchAbove(el, sel, 0, undefined, memo);
}

/** 要素がセレクタに合うか (疑似要素の部分は見ない)。memo は、木が変わらない間に続けて呼ぶときの覚え (SelectorMemo) */
export function matches(el: Element, sel: Selector, scope?: Element, memo?: SelectorMemo): boolean {
  if (sel.tooComplex) return false;
  if (!memo || memo.btBudget === undefined || !sel.btMixed) return matchFrom(el, sel, 0, scope, memo ?? (sel.heavy ? createSelectorMemo() : undefined));
  // 覚えの予算を使い切った後は当てない。照合の途中で使い切ったら、その照合も偽にする (中の :not() などの答えが、打ち切った照合で変わらないように)
  if (memo.btOver) return false;
  const outer = memo.btCut;
  memo.btCut = false;
  const r = matchFrom(el, sel, 0, scope, memo);
  const cut = memo.btCut;
  memo.btCut = outer || cut;
  return r && !cut;
}

function matchFrom(el: Element, sel: Selector, k: number, scope: Element | undefined, memo: SelectorMemo | undefined): boolean {
  if (memo && sel.chain) return matchCompound(el, sel.compounds[k], scope, memo) && chainPrefix(el, sel, scope, memo) >= sel.compounds.length - 1 - k;
  if (memo && sel.backtrack) {
    if (memo.btOver) {
      memo.btCut = true;
      return false;
    }
    return matchBt(el, sel, k, scope, memo, btTable(memo, sel, scope));
  }
  return matchCompound(el, sel.compounds[k], scope, memo) && matchAbove(el, sel, k, scope, memo);
}

/** matchFrom(el, sel, k) のうち、el 自身の複合セレクタ (sel.compounds[k]) より左の部分 (backtrack でないセレクタ) */
function matchAbove(el: Element, sel: Selector, k: number, scope: Element | undefined, memo: SelectorMemo | undefined): boolean {
  if (k === sel.compounds.length - 1) return true;
  const comb = sel.combs[k];
  if (comb === '>') {
    const p = parentEl(el);
    return !!p && matchFrom(p, sel, k + 1, scope, memo);
  }
  if (comb === ' ') {
    // 近い祖先は、そのまま照合する (浅い文書では、覚えを引くより速い)。遠い祖先は、覚え (SelectorMemo.anc) を使う
    let p = parentEl(el);
    for (let n = 0; p && n < ANCESTOR_MEMO_FROM; p = parentEl(p), n++) if (matchFrom(p, sel, k + 1, scope, memo)) return true;
    if (!p) return false;
    if (!memo || scope) {
      for (; p; p = parentEl(p)) if (matchFrom(p, sel, k + 1, scope, memo)) return true;
      return false;
    }
    return selfOrAncestorMatches(p, sel, k + 1, memo);
  }
  if (comb === '+') {
    const p = prevEl(el);
    return !!p && matchFrom(p, sel, k + 1, scope, memo);
  }
  // 後続の兄弟の結合子 (Selectors 4 §16.4): 前の兄弟のどれかが k + 1 から先に合うか。
  // 覚え (SelectorMemo.prev) があれば、親ごとに、初めに合う子の位置を覚えて使う (兄弟が多い文書で、要素ごとに前の兄弟を全部たどると、
  // 規則の数 × 要素の数 × 兄弟の数の手間になる)
  const parent = el.parentNode;
  if (memo && !scope && parent) return prevSiblingMatches(el, parent, sel, k + 1, memo);
  for (let p = prevEl(el); p; p = prevEl(p)) if (matchFrom(p, sel, k + 1, scope, memo)) return true;
  return false;
}

/**
 * el の前の兄弟のどれかが matchFrom(・, sel, k) に合うか (scope の無い照合)。親の子を初めから順に照合し、初めに合う子の位置と、どこまで照合したかを、
 * 親ごとに覚える (SelectorMemo.prev)。前の兄弟に合うものがあるのは、初めに合う子が el より前にあるとき。
 * 照合は el の前までで止め、後の兄弟を照合したときに続きから進めるので、1 つの親の子を照合するのは、セレクタの位置ごとに 1 回ずつ
 */
function prevSiblingMatches(el: Element, parent: Node, sel: Selector, k: number, memo: SelectorMemo): boolean {
  const bySel = (memo.prev ??= new Map()).get(sel) ?? memo.prev.set(sel, []).get(sel)!;
  const m = (bySel[k] ??= new WeakMap());
  const info = sibInfo(parent, el);
  const at = info.pos.get(el) ?? 0;
  let st = m.get(parent);
  if (!st) m.set(parent, (st = { scanned: 0, first: -1 }));
  for (; st.first < 0 && st.scanned < at; st.scanned++) if (matchFrom(info.all[st.scanned], sel, k, undefined, memo)) st.first = st.scanned;
  return st.first >= 0 && st.first < at;
}

/** :scope を見ないセレクタは、基準によらない覚えを使う */
const scopeKey = (sel: Selector, scope: Element | undefined): object => (sel.usesScope && scope ? scope : NO_SCOPE);

/**
 * 結合子がすべて同じ (子孫か後続の兄弟) セレクタ (Selector.chain) で、要素 el の前 (子孫なら祖先、後続の兄弟なら前の兄弟。遠い方から順に並べる) に、
 * 左端の複合セレクタから順に、いくつまで合わせられるか (左端から数えた複合セレクタの数。複合セレクタの数 − 1 まで)。
 * 結合子がすべて同じなら、セレクタの左から i 個の複合セレクタが、el の前の要素の並びに、この順で (間を空けてよく) 合うことが、
 * matchFrom(el, sel, 複合セレクタの数 − 1 − i) の、el 自身の複合セレクタより左の部分の条件 (Selectors 4 §16.1・§16.4)。
 * 並びの中に順に合うものを探すのは、前から貪欲に合わせて取りこぼさない (最初に合う所で合わせても、後の複合セレクタの選べる要素は減らない) ので、
 * 要素ごとに 1 つの数で足りる: 前の要素 p の数が g なら、p が左から g + 1 番目の複合セレクタに合えば g + 1、合わなければ g。
 * 数は要素ごとに覚え、覚えの無い要素は、前へたどって覚えのある要素から順に決める (再帰を使わない)。
 * 手間は、要素ごとに複合セレクタの照合 1 回 (位置ごとに照合し直すと、複合セレクタの数 × 要素の数になる)
 */
function chainPrefix(el: Element, sel: Selector, scope: Element | undefined, memo: SelectorMemo): number {
  const byScope = (memo.chain ??= new Map()).get(sel) ?? memo.chain.set(sel, new Map()).get(sel)!;
  const key = scopeKey(sel, scope);
  let t = byScope.get(key);
  if (!t) byScope.set(key, (t = new WeakMap()));
  const up = sel.chain === ' ';
  const last = sel.compounds.length - 1;
  const path: Element[] = [];
  let p: Element | null = el;
  let g = 0;
  for (; p; p = up ? parentEl(p) : prevEl(p)) {
    const known = t.get(p);
    if (known !== undefined) {
      g = known;
      break;
    }
    path.push(p);
  }
  // p は覚えのあった要素 (数は g)。null なら、path の最後の要素は前の要素を持たない (数は 0)
  for (let i = path.length - 1; i >= 0; i--) {
    if (p) g = g < last && matchCompound(p, sel.compounds[last - g], scope, memo) ? g + 1 : g;
    else g = 0;
    p = path[i];
    t.set(p, g);
  }
  return g;
}

/** 結合子の種類が混ざった backtrack のセレクタの照合の覚え (SelectorMemo.bt) の、このセレクタ・この基準の分 */
function btTable(memo: SelectorMemo, sel: Selector, scope: Element | undefined): BtTable {
  const byScope = (memo.bt ??= new Map()).get(sel) ?? memo.bt.set(sel, new Map()).get(sel)!;
  const key = scopeKey(sel, scope);
  let t = byScope.get(key);
  if (!t) byScope.set(key, (t = { row: new WeakMap(), data: new Uint8Array(sel.compounds.length * 16), rows: 0, size: sel.compounds.length }));
  return t;
}
const btGet = (t: BtTable, el: Element, k: number, field: number): boolean | undefined => {
  const i = t.row.get(el);
  if (i === undefined) return undefined;
  const v = (t.data[i * t.size + k] >> field) & 3;
  return v ? v === 2 : undefined;
};
const btSet = (t: BtTable, el: Element, k: number, field: number, r: boolean, memo: SelectorMemo) => {
  const size = t.size;
  let i = t.row.get(el);
  if (i === undefined) {
    t.row.set(el, (i = t.rows++));
    if (t.rows * size > t.data.length) {
      const grown = new Uint8Array(t.data.length * 2);
      grown.set(t.data);
      t.data = grown;
    }
    if (memo.btBudget !== undefined && (memo.btBudget -= size + BT_ROW_BYTES) < 0 && !memo.btOver) {
      // 使い切った。いまの照合は最後まで続ける (中の別の backtrack のセレクタは、matchFrom で打ち切る)
      memo.btOver = true;
      memo.onBtOver?.();
    }
  }
  const at = i * size + k;
  t.data[at] = (t.data[at] & ~(3 << field)) | ((r ? 2 : 1) << field);
};

/**
 * matchFrom と同じ答えを、(位置 k, 要素) ごとに覚えて出す (結合子の種類が混ざった Selector.backtrack のセレクタ)。
 * 子孫 (後続の兄弟) の結合子は「親か祖先 (前の兄弟) のどれかが k + 1 から先に合うか」なので、それも要素ごとに覚える
 */
function matchBt(el: Element, sel: Selector, k: number, scope: Element | undefined, memo: SelectorMemo, t: BtTable): boolean {
  const known = btGet(t, el, k, BT_AT);
  if (known !== undefined) return known;
  let r: boolean;
  if (!matchCompound(el, sel.compounds[k], scope, memo)) r = false;
  else if (k === sel.compounds.length - 1) r = true;
  else {
    const comb = sel.combs[k];
    if (comb === '>' || comb === '+') {
      const p = comb === '>' ? parentEl(el) : prevEl(el);
      r = !!p && matchBt(p, sel, k + 1, scope, memo, t);
    } else {
      const up = comb === ' ';
      const p = up ? parentEl(el) : prevEl(el);
      r = !!p && selfOrNextMatchesBt(p, up, sel, k + 1, scope, memo, t);
    }
  }
  btSet(t, el, k, BT_AT, r, memo);
  return r;
}

/** 要素 from か、その祖先 (up が false なら前の兄弟) が matchBt(・, k) に合うか。たどった要素ごとに答えを覚える */
function selfOrNextMatchesBt(from: Element, up: boolean, sel: Selector, k: number, scope: Element | undefined, memo: SelectorMemo, t: BtTable): boolean {
  const field = up ? BT_UP : BT_BACK;
  const chain: Element[] = [];
  let found = false;
  for (let p: Element | null = from; p; p = up ? parentEl(p) : prevEl(p)) {
    const known = btGet(t, p, k, field);
    if (known !== undefined) {
      found = known;
      break;
    }
    chain.push(p);
    if (matchBt(p, sel, k, scope, memo, t)) {
      found = true;
      break;
    }
  }
  // たどった要素は、どれも合った要素 (か、覚えのあった要素) より下 (後) で、その間の要素は合わなかったので、答えは同じ
  for (const p of chain) btSet(t, p, k, field, found, memo);
  return found;
}

/** 子孫の結合子で、この段数より遠い祖先の照合には覚え (SelectorMemo.anc) を使う */
const ANCESTOR_MEMO_FROM = 16;

/** 要素 from か、その祖先が matchFrom(・, sel, k) に合うか (scope の無い照合。結果を from から合った要素までの要素ごとに覚える) */
function selfOrAncestorMatches(from: Element, sel: Selector, k: number, memo: SelectorMemo): boolean {
  const bySel = (memo.anc ??= new Map()).get(sel) ?? memo.anc.set(sel, []).get(sel)!;
  const m = (bySel[k] ??= new WeakMap());
  const chain: Element[] = [];
  let found = false;
  for (let p: Element | null = from; p; p = parentEl(p)) {
    const known = m.get(p);
    if (known !== undefined) {
      found = known;
      break;
    }
    chain.push(p);
    if (matchFrom(p, sel, k, undefined, memo)) {
      found = true;
      break;
    }
  }
  // たどった要素は、どれも合った要素 (か、覚えのあった要素) の子孫で、それより下の要素は合わなかったので、答えは同じ
  for (const p of chain) m.set(p, found);
  return found;
}

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
/** 要素の名前空間。HTML の文書の、名前空間を持たない要素 (DOM の実装による) は HTML の名前空間 */
const elementNs = (el: Element): string | null => el.namespaceURI ?? (isHtmlDoc(el) ? HTML_NS : null);
/**
 * 名前空間の条件の付いた属性の値 (Selectors 4 §6.4)。'*' はどの名前空間でも (最初に見つかったもの)。
 * 名前空間を持たない DOM の実装 (HTML の文書の xlink:href など) は、名前の接頭辞の xml・xlink・xmlns で名前空間を決める
 */
function attrValueNs(el: Element, name: string, ns: string | null | '*'): string | null {
  for (const a of Array.from(el.attributes ?? [])) {
    const qn = a.name.toLowerCase();
    const colon = qn.indexOf(':');
    // linkedom は、名前空間の無い属性の localName に接頭辞を含める (xlink:href)。そのときは名前から分ける
    const ln = a.localName?.toLowerCase();
    const local = ln && !ln.includes(':') ? ln : colon >= 0 ? qn.slice(colon + 1) : qn;
    if (local !== name) continue;
    const pre = colon >= 0 ? qn.slice(0, colon) : '';
    const ans = a.namespaceURI ?? (pre === 'xml' ? XML_NS : pre === 'xlink' ? XLINK_NS : pre === 'xmlns' ? XMLNS_NS : null);
    if (ns === '*' || ans === ns) return a.value;
  }
  return null;
}

function attrValue(el: Element, name: string): string | null {
  if (el.hasAttribute(name)) return el.getAttribute(name);
  // xml:lang など、接頭辞つきの属性
  for (const a of Array.from(el.attributes ?? [])) if (a.name.toLowerCase() === name) return a.value;
  return null;
}

/** HTML の文書で、値の大文字小文字を区別しない属性 (HTML 5.2 §4.15.1) */
const CI_ATTRS = new Set(
  (
    'accept accept-charset align alink axis bgcolor charset checked clear codetype color compact declare defer dir direction disabled enctype face ' +
    'frame hreflang http-equiv lang language link media method multiple nohref noresize noshade nowrap readonly rel rev rules scope scrolling ' +
    'selected shape target text type valign valuetype vlink'
  ).split(' '),
);
const isHtmlDoc = (el: Element) => ((el.ownerDocument as Document | null)?.contentType ?? 'text/html') === 'text/html';
const HTML_NS = 'http://www.w3.org/1999/xhtml';
const isHtmlEl = (el: Element) => !el.namespaceURI || el.namespaceURI === HTML_NS;

/**
 * 文書の互換性のモード (no-quirks・limited-quirks・quirks)。カスケードを作るときに記録し、セレクタの照合と組版で引く。
 * quirks の文書では、ID とクラスのセレクタは ASCII の大文字小文字を区別しない (HTML Living Standard §4.16.2)
 */
export type DocumentMode = 'no-quirks' | 'limited-quirks' | 'quirks';
const docModes = new WeakMap<object, DocumentMode>();
export function setDocumentMode(doc: Document, mode: DocumentMode): void {
  docModes.set(doc, mode);
}
export const documentModeOf = (doc: Document | null | undefined): DocumentMode => (doc && docModes.get(doc)) || 'no-quirks';
export const isQuirksDoc = (doc: Document | null | undefined) => documentModeOf(doc) === 'quirks';
/** ASCII の大文字だけを小文字にする */
export const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

function matchCompound(el: Element, c: Compound, scope: Element | undefined, memo: SelectorMemo | undefined): boolean {
  if (c.tag && nameOf(el) !== c.tag) return false;
  if (c.ns !== undefined && elementNs(el) !== c.ns) return false;
  const q = (c.ids.length || c.classes.length) && isQuirksDoc(el.ownerDocument as Document | null);
  const norm = q ? asciiLower : (s: string) => s;
  for (const id of c.ids) if (norm(el.getAttribute('id') ?? '') !== norm(id)) return false;
  if (c.classes.length) {
    const cls = norm(el.getAttribute('class') ?? '').split(/[\t\n\f\r ]+/);
    for (const k of c.classes) if (!cls.includes(norm(k))) return false;
  }
  for (const a of c.attrs) {
    const v0 = a.ns !== undefined ? attrValueNs(el, a.name, a.ns) : attrValue(el, a.name);
    if (v0 === null) return false;
    if (!a.op) continue;
    const ci = a.ci ?? (CI_ATTRS.has(a.name) && isHtmlEl(el) && isHtmlDoc(el));
    const v = ci ? v0.toLowerCase() : v0;
    const w = ci ? a.value.toLowerCase() : a.value;
    const ok =
      a.op === '=' ? v === w : a.op === '~=' ? v.split(/[\t\n\f\r ]+/).includes(w) : a.op === '|=' ? v === w || v.startsWith(w + '-') : a.op === '^=' ? !!w && v.startsWith(w) : a.op === '$=' ? !!w && v.endsWith(w) : !!w && v.includes(w);
    if (!ok) return false;
  }
  for (const p of c.pseudos) if (!matchPseudo(el, p, scope, memo)) return false;
  return true;
}

function matchPseudo(el: Element, p: Compound['pseudos'][number], scope: Element | undefined, memo: SelectorMemo | undefined): boolean {
  const parent = parentEl(el);
  const info = () => (el.parentNode ? sibInfo(el.parentNode, el) : { all: [el], pos: new Map([[el, 0]]), types: new Map([[nameOf(el), [el]]]), typePos: new Map([[el, 0]]) });
  const sibs = () => info().all;
  const sameType = () => info().types.get(nameOf(el)) ?? [el];
  switch (p.name) {
    case 'root':
      return !parent;
    case 'scope':
      return scope ? el === scope : !parent;
    case 'first-child':
      return sibs()[0] === el;
    case 'last-child': {
      const s = sibs();
      return s[s.length - 1] === el;
    }
    case 'only-child':
      return sibs().length === 1;
    case 'first-of-type':
      return sameType()[0] === el;
    case 'last-of-type': {
      const s = sameType();
      return s[s.length - 1] === el;
    }
    case 'only-of-type':
      return sameType().length === 1;
    case 'nth-child':
    case 'nth-last-child': {
      if (p.of) {
        // S に合う兄弟の中の順。S に合う兄弟の並びは、親ごとに 1 度だけ作って覚える (要素ごとに兄弟の全部を選び直さない)
        const info = ofInfo(el, p, scope, memo ?? createSelectorMemo());
        const at = info.pos.get(el);
        if (at === undefined) return false;
        return nthOk(p.nth!, p.name === 'nth-child' ? at + 1 : info.count - at);
      }
      const k = info().pos.get(el) ?? 0;
      return nthOk(p.nth!, p.name === 'nth-child' ? k + 1 : sibs().length - k);
    }
    case 'nth-of-type':
      return nthOk(p.nth!, (info().typePos.get(el) ?? 0) + 1);
    case 'nth-last-of-type': {
      const s = sameType();
      return nthOk(p.nth!, s.length - (info().typePos.get(el) ?? 0));
    }
    case 'not':
      return !p.sub!.some((s) => matchFrom(el, s, 0, scope, memo));
    case 'is':
    case 'where':
    case 'matches':
    case '-webkit-any':
      return p.sub!.some((s) => matchFrom(el, s, 0, scope, memo));
    case 'has':
      return matchHas(el, p, memo ?? createSelectorMemo());
    case 'empty':
      for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 || (n.nodeType === 3 && (n.nodeValue ?? '') !== '')) return false;
      return true;
    case 'lang': {
      // 言語の範囲の並び。拡張した絞り込み (RFC 4647 §3.3.2) で比べる (Selectors 4 §7.2)。lang="" は言語が分からない (どれにも合わない)
      const ranges = (p.arg ?? '').split(',').map((x) => trimCss(x).replace(/^["']|["']$/g, '').toLowerCase()).filter(Boolean);
      // HTML の文書 (text/html) では lang だけを見る (xml:lang は XML の文書だけ。ブラウザと同じ)
      const xml = ((el.ownerDocument as Document | null)?.contentType ?? 'text/html') !== 'text/html';
      for (let e: Element | null = el; e; e = parentEl(e)) {
        const has = e.hasAttribute('lang') || (xml && e.hasAttribute('xml:lang'));
        if (!has) continue;
        const v = (xml ? e.getAttribute('xml:lang') || e.getAttribute('lang') : e.getAttribute('lang')) ?? '';
        if (!v) return false;
        return ranges.some((r) => langMatches(v.toLowerCase(), r));
      }
      return false;
    }
    case 'dir': {
      const want = trimCss(p.arg ?? '').toLowerCase();
      return (want === 'ltr' || want === 'rtl') && directionality(el) === want;
    }
    case 'heading': {
      // :heading は h1〜h6、:heading(整数#) は見出しの段階がそのどれかのもの (HTML Living Standard §4.16.3)
      const lv = headingLevel(el);
      if (lv === undefined) return false;
      if (p.arg === undefined) return true;
      return p.arg.split(',').some((x) => /^[\t\n\f\r ]*[+]?\d+[\t\n\f\r ]*$/.test(x) && parseInt(x, 10) === lv);
    }
    case 'link':
    case 'any-link':
      return /^(a|area|link)$/.test(nameOf(el)) && el.hasAttribute('href');
    case 'checked':
      return el.hasAttribute('checked') || el.hasAttribute('selected');
    case 'disabled':
      return el.hasAttribute('disabled');
    case 'enabled':
      return /^(input|button|select|textarea|option)$/.test(nameOf(el)) && !el.hasAttribute('disabled');
    default:
      // 動的な疑似クラス (:hover・:visited など) と、知らない疑似クラスは合わない
      return false;
  }
}

/** 言語の範囲 (r) が言語の名前 (t) に合うか (RFC 4647 §3.3.2 の拡張した絞り込み) */
function langMatches(tag: string, range: string): boolean {
  const t = tag.split('-');
  const r = range.split('-');
  if (r[0] !== '*' && r[0] !== t[0]) return false;
  let i = 1;
  let j = 1;
  while (i < r.length) {
    if (r[i] === '*') i++;
    else if (j >= t.length) return false;
    else if (r[i] === t[j]) {
      i++;
      j++;
    } else if (t[j].length === 1) return false;
    else j++;
  }
  return true;
}

/**
 * 見出しの段階 (HTML Living Standard §4.3.11.1 の computed heading level)。h1〜h6 でなければ undefined。
 * 名前の数に、祖先 (自分を含む) の headingoffset 属性の値を足す。headingreset 属性のある要素で止める。9 を超えれば 9
 */
export function headingLevel(el: Element): number | undefined {
  const m = /^h([1-6])$/.exec(nameOf(el));
  if (!m) return undefined;
  let offset = 0;
  for (let e: Element | null = el; e; e = parentEl(e)) {
    // 負でない整数の読み方 (rules for parsing non-negative integers): 前の空白を飛ばし、+ は認め、数字の並びを読む
    const v = /^[\t\n\f\r ]*\+?(\d+)/.exec(e.getAttribute('headingoffset') ?? '');
    if (v) offset += parseInt(v[1], 10);
    if (e.hasAttribute('headingreset')) break;
  }
  return Math.min(9, parseInt(m[1], 10) + offset);
}

/** 要素の書字の向き (HTML 5.2 §3.2.5.5 の dir 属性。auto は中の文字の最初の強い向きの字で決める) */
function directionality(el: Element): 'ltr' | 'rtl' {
  for (let e: Element | null = el; e; e = parentEl(e)) {
    const d = (e.getAttribute('dir') ?? '').toLowerCase();
    if (d === 'ltr' || d === 'rtl') return d;
    if (isAutoDirection(e)) return autoDirection(e);
  }
  return 'ltr';
}

/** 書字の向きを中の文字で決める要素か (dir="auto" か、dir の無い bdi。HTML 5.2 §3.2.5.5) */
export function isAutoDirection(e: Element): boolean {
  const d = (e.getAttribute('dir') ?? '').toLowerCase();
  return d === 'auto' || (nameOf(e) === 'bdi' && !d);
}

/** 中の文字で決まる書字の向き (中の文字の最初の強い向きの字。無ければ ltr)。isAutoDirection の要素の向き */
export function autoDirection(e: Element): 'ltr' | 'rtl' {
  const m = /[A-Za-z\u00C0-\u02AF\u0370-\u058F\u0900-\u1FFF\u3040-\u9FFF]|[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.exec(e.textContent ?? '');
  return m && /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(m[0]) ? 'rtl' : 'ltr';
}

/**
 * root の子孫の要素を文書順にたどり、f が真を返した所で止めて真を返す (無ければ偽)。
 * 再帰を使わない (数千段に入れ子にした要素で、呼び出しの段を使い切らない) で、子孫の一覧も作らない
 */
function someDescendant(root: Element, f: (e: Element) => boolean): boolean {
  let n: Node | null = root.firstChild;
  while (n) {
    if (n.nodeType === 1) {
      if (f(n as Element)) return true;
      if (n.firstChild) {
        n = n.firstChild;
        continue;
      }
    }
    while (n !== root && !n!.nextSibling) n = n!.parentNode;
    if (!n || n === root) break;
    n = n.nextSibling;
  }
  return false;
}

function descendants(el: Element): Element[] {
  const out: Element[] = [];
  someDescendant(el, (e) => (out.push(e), false));
  return out;
}

const firstElChild = (el: Element): Element | null => {
  for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) return n as Element;
  return null;
};

const memoOf = <K extends object, V extends object>(m: Map<K, V>, key: K, make: () => V): V => {
  let v = m.get(key);
  if (!v) m.set(key, (v = make()));
  return v;
};

/**
 * :has() に合うか (Selectors 4 §4.5)。相対セレクタのどれかについて、子孫 (> は子)・後続の兄弟 (+ ~。その先に結合子が続けば
 * 兄弟の子孫も) のどれかが合えば真 (:scope を el に置き換えて調べる)。結果は基準 (外側の :scope) によらないので、要素ごとに覚える
 */
function matchHas(el: Element, p: Compound['pseudos'][number], memo: SelectorMemo): boolean {
  const seen = memoOf(memo.has, p, () => new WeakMap<Element, boolean>());
  const hit = seen.get(el);
  if (hit !== undefined) return hit;
  const r = p.sub!.some((s, k) => hasRelative(el, s, !!p.subSiblings?.[k], memo));
  seen.set(el, r);
  return r;
}

function hasRelative(el: Element, s: Selector, sibling: boolean, memo: SelectorMemo): boolean {
  const x = s.compounds[0];
  // 相対セレクタが「結合子 + 複合セレクタ 1 つ」(:has(b)・:has(> b)・:has(+ b)・:has(~ b)) で、その複合セレクタが :scope を見なければ、
  // 合うかどうかは相手の要素だけで決まる。子孫に合うものがあるかは下から 1 度ずつ、後続の兄弟は親ごとに「合う最後の子」を 1 度だけ調べる
  // (要素ごとに子孫・兄弟の全部を調べ直すと、p:has(~ b) と兄弟 n 個で n² になる)
  if (s.compounds.length === 2 && !x.usesScope) {
    const comb = s.combs[0];
    if (comb === ' ') return subtreeHas(el, s, memo);
    if (comb === '>') {
      for (let c = firstElChild(el); c; c = nextEl(c)) if (matchCompound(c, x, el, memo)) return true;
      return false;
    }
    if (comb === '+') {
      const n = nextEl(el);
      return !!n && matchCompound(n, x, el, memo);
    }
    const parent = el.parentNode;
    if (!parent) return false;
    const lasts = memoOf(memo.lastSib, s, () => new WeakMap<Node, Element | null>());
    let last = lasts.get(parent);
    if (last === undefined) {
      last = null;
      for (let n = parent.lastChild; n; n = n.previousSibling)
        if (n.nodeType === 1 && matchCompound(n as Element, x, el, memo)) {
          last = n as Element;
          break;
        }
      lasts.set(parent, last);
    }
    if (!last || last === el) return false;
    const pos = sibInfo(parent, el).pos;
    return (pos.get(el) ?? 0) < (pos.get(last) ?? -1);
  }
  const hit = (d: Element) => matchFrom(d, s, 0, el, memo);
  if (!sibling) return someDescendant(el, hit);
  const deep = s.compounds.length > 2;
  for (let n = nextEl(el); n; n = nextEl(n)) if (hit(n) || (deep && someDescendant(n, hit))) return true;
  return false;
}

/** el の子孫に、相対セレクタ s の右端の複合セレクタに合う要素があるか。調べた要素ごとに覚える (子孫の全部を、祖先の数だけ調べ直さない)。再帰を使わない */
function subtreeHas(el: Element, s: Selector, memo: SelectorMemo): boolean {
  const seen = memoOf(memo.desc, s, () => new WeakMap<Element, boolean>());
  const known = seen.get(el);
  if (known !== undefined) return known;
  const x = s.compounds[0];
  const stack: Array<{ el: Element; next: Element | null }> = [{ el, next: firstElChild(el) }];
  while (stack.length) {
    const f = stack[stack.length - 1];
    const c = f.next;
    if (!c) {
      seen.set(f.el, false);
      stack.pop();
      continue;
    }
    f.next = nextEl(c);
    const k = seen.get(c);
    if (k === true || matchCompound(c, x, c, memo)) {
      // 見つかった: たどっている途中の祖先は、どれも子孫に持つ
      for (const g of stack) seen.set(g.el, true);
      return true;
    }
    if (k === undefined) stack.push({ el: c, next: firstElChild(c) });
  }
  return false;
}

/** :nth-child(An+B of S) の、S に合う兄弟の順 (親ごとに 1 度だけ作る。最初と最後の子か基準が変わっていれば作り直す) */
function ofInfo(el: Element, p: Compound['pseudos'][number], scope: Element | undefined, memo: SelectorMemo): OfInfo {
  const parent = el.parentNode;
  const byParent = memoOf(memo.of, p, () => new WeakMap<Node, OfInfo>());
  const c = parent ? byParent.get(parent) : undefined;
  if (c && c.scope === scope && c.first === parent!.firstChild && c.last === parent!.lastChild) return c;
  const pos = new Map<Element, number>();
  for (const e of parent ? elementChildren(parent) : [el]) if (p.of!.some((x) => matchFrom(e, x, 0, scope, memo))) pos.set(e, pos.size);
  const info: OfInfo = { scope, first: parent?.firstChild ?? null, last: parent?.lastChild ?? null, pos, count: pos.size };
  if (parent) byParent.set(parent, info);
  return info;
}

/**
 * 文書の要素の索引から選ぶ関数 (querySelectorAll と同じ結果)。右端の複合セレクタのクラス・タグで候補を絞るので、
 * 規則の数だけ選ぶとき (htmlImport の collectPaged) に、規則ごとの全要素の照合を繰り返さない。
 * 索引は作った時点の木 (文書の要素の増減には追わない。カスケードの後は id 属性を付けるだけという前提。id は索引に使わない)
 */
export function selectorIndex(doc: Document): (text: string, ns?: NamespaceMap) => Element[] {
  const root = doc.documentElement;
  const all = root ? [root, ...descendants(root)] : [];
  const q = isQuirksDoc(doc);
  const norm = q ? asciiLower : (s: string) => s;
  const byTag = new Map<string, Element[]>();
  const byClass = new Map<string, Element[]>();
  const add = (m: Map<string, Element[]>, k: string, e: Element) => {
    const list = m.get(k);
    if (list) list.push(e);
    else m.set(k, [e]);
  };
  for (const e of all) {
    add(byTag, nameOf(e), e);
    for (const c of (e.getAttribute('class') ?? '').split(/[\t\n\f\r ]+/)) if (c) add(byClass, norm(c), e);
  }
  const pool = (s: Selector): Element[] => {
    // compounds は右端 (要素自身に当てる複合セレクタ) から順
    const c = s.compounds[0];
    if (c.classes.length) return byClass.get(norm(c.classes[0])) ?? [];
    if (c.tag && c.tag !== '*') return byTag.get(c.tag) ?? [];
    return all;
  };
  return (text, ns) => {
    const sels = parseSelectorList(text, false, ns).filter((s) => !s.pseudoElement);
    if (!sels.length) return [];
    // :has() などの覚えは、この 1 回の選び出しの間だけ (呼び出しの間に id 属性が付くことがある)
    const memo = sels.some((s) => s.heavy) ? createSelectorMemo() : undefined;
    if (sels.length === 1) return pool(sels[0]).filter((e) => matches(e, sels[0], undefined, memo));
    const hit = new Set<Element>();
    for (const s of sels) for (const e of pool(s)) if (matches(e, s, undefined, memo)) hit.add(e);
    return all.filter((e) => hit.has(e));
  };
}

/** 文書の中の、セレクタの並びに合う要素 (文書順) */
export function querySelectorAll(doc: Document, text: string): Element[] {
  const sels = parseSelectorList(text).filter((s) => !s.pseudoElement);
  if (!sels.length) return [];
  const root = doc.documentElement;
  const memo = sels.some((s) => s.heavy) ? createSelectorMemo() : undefined;
  return root ? [root, ...descendants(root)].filter((e) => sels.some((s) => matches(e, s, undefined, memo))) : [];
}
