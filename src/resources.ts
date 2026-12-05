/**
 * 文書と CSS が参照するファイル (CSS・画像・書体・SVG など) を集める。
 * typeset の files に無いものは、利用者の関数 (TypesetOptions.resolveResource) に問い合わせ、
 * それでも無い http(s) の CSS は、ネットワークから取る (TypesetOptions.fetchStyles)。
 * 取れたものは files に足し、ほかの処理 (CSS の集め方・画像・@font-face) は、これまでどおりファイルの名前で突き合わせる。
 * ただし CSS と画像は、参照の URL の全体 (問い合わせの ?… を含む) を先に見る (名前が同じで問い合わせだけが違うものを取り違えない)。
 *
 * 参照の見つけ方 (HTML の仕様を読まない、文字の上の近似):
 *  - CSS: <link rel="stylesheet" href>、@import (HTML Living Standard §4.2.4・CSS Cascade 5 §2)
 *  - そのほか: src・data・poster の属性、SVG の <image>・<use>・<feImage> の href・xlink:href、CSS の url()
 *  - XSL-FO: src の url()、CSS と同じ url()
 * CSS の中の相対参照は、その CSS の URL を基準に解決する (CSS Values 4 §4.5.1: url() の相対 URL は、スタイルシートの URL が基準)
 */
import { trimCss, trimCssEnd, trimCssStart } from './whitespace';
import { limits, noteLimitReached } from './limits';
import { COMPLEX_COUNTER, complexCounterSuffix, complexCounterText, predefinedCounterStyles } from './counterStylePredefined';
import { applyTextTransform } from './textTransform';
import { fetchLimits } from './imageLimits';
import { fetchSignal, rejoin, thisCall } from './callContext';

/**
 * 参照の種類: css は CSS として読む (拡張子が .css でなくても。https://fonts.googleapis.com/css2?family=… など)。
 * font は @font-face の src の書体 (ranges はその unicode-range)
 */
export type ResourceKind = 'css' | 'font' | 'other';
export interface ResourceRef {
  url: string;
  kind: ResourceKind;
  ranges?: Array<[number, number]>;
}

/** unicode-range の値 (CSS Fonts 4 §4.5: U+26・U+0-7F・U+4??) → 字の番号の範囲。読めなければ undefined (すべての字) */
export function parseUnicodeRange(v: string): Array<[number, number]> | undefined {
  const out: Array<[number, number]> = [];
  for (const part of v.split(',')) {
    const m = /^[\t\n\f\r ]*u\+([0-9a-f?]{1,6})(?:-([0-9a-f]{1,6}))?[\t\n\f\r ]*$/i.exec(part);
    if (!m) return undefined;
    if (m[1].includes('?')) out.push([parseInt(m[1].replace(/\?/g, '0'), 16), parseInt(m[1].replace(/\?/g, 'f'), 16)]);
    else out.push([parseInt(m[1], 16), parseInt(m[2] ?? m[1], 16)]);
  }
  return out.length ? out : undefined;
}

/**
 * 文書の文字に出てくる字の番号 (タグや CSS の字も含む、多めの見積もり): 書かれたままの字と、数値の文字参照 (&#x65E5;) の字、
 * CSS の逃がし (\65E5。<style>・style 属性の content の文字列など) の字。名前の文字参照 (&alpha; など) は、呼ぶ側が HTML の解析で解いて足す。
 * @font-face の書体のうち、unicode-range がこれと重ならないものは取らない (CSS Fonts 4 §4.5: 範囲の外の字のために書体を取らない・使わない)
 */
export function documentChars(text: string): Set<number> {
  const chars = new Set<number>();
  for (const ch of text) chars.add(ch.codePointAt(0)!);
  if (text.includes('&#')) for (const m of text.matchAll(/&#(?:(\d{1,7})|[xX]([0-9a-fA-F]{1,6}))/g)) chars.add(m[1] ? parseInt(m[1], 10) : parseInt(m[2], 16));
  if (text.includes('\\')) for (const m of text.matchAll(/\\([0-9a-fA-F]{1,6})/g)) chars.add(parseInt(m[1], 16));
  return chars;
}

/**
 * CSS の文字列 ("…"・'…'。content の値など) の字の番号を into に足す。逃がしは解く (CSS Syntax 3 §4.3.7: \ の後ろの 16 進の 1〜6 桁と、
 * その後ろの空白 1 つ。0・代用符号・U+10FFFF より大きい番号は U+FFFD。ほかは次の字そのもの。§4.3.5: \ の後ろの改行は何も表さない)。
 * 注釈の中は見ない。content に限らず、すべての文字列を見る (書体名・url("…") も入る、多めの見積もり)
 */
export function cssStringChars(css: string, into: Set<number>): void {
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/"((?:[^"\\\n]|\\[\s\S])*)"|'((?:[^'\\\n]|\\[\s\S])*)'/g)) {
    const body = m[1] ?? m[2] ?? '';
    const text = body.includes('\\')
      ? body.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\n\r\f]?|(\r\n|[\n\r\f])|([\s\S]))/gu, (_all, hex?: string, nl?: string, ch?: string) => {
          if (nl) return '';
          if (!hex) return ch ?? '';
          const cp = parseInt(hex, 16);
          return cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '�' : String.fromCodePoint(cp);
        })
      : body;
    for (const ch of text) into.add(ch.codePointAt(0)!);
  }
}

/** 定義済みの数え方の名前の並び (長い名前から。cjk-decimal を decimal より先に見つける) */
let counterNames: string[] | undefined;
/** HTML の ol の type 属性の値 → 数え方 (HTML Living Standard §4.4.5 の ol の type) */
const OL_TYPES: Record<string, string> = { '1': 'decimal', a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman' };

/**
 * 文書と CSS の字に出てこないが、組版で生まれる字を chars に足す (多めの見積もり。@font-face の unicode-range の絞り込みに使う。CSS Fonts 4 §4.5)。
 *  - リストの印と counter()・counters() の字 (CSS Lists 3 §3.1・§4、CSS Counter Styles 3 §6・§7): texts に名前の出てくる定義済みの数え方の
 *    記号・前置き・後置き・負の符号・詰め物の字 (extends で継ぐ数え方の字も)。リストがあれば、既定の decimal・disc・circle・square・
 *    disclosure-open・disclosure-closed の字も (counter()・counters() だけなら decimal)。HTML の ol の type 属性 (1・a・A・i・I) の数え方も。@counter-style の規則の中の字は全部
 *    (引用符の無い記号も。CSS のファイルの中の規則は、文書の字に入らない)
 *  - text-transform で変わった字 (CSS Text 3 §2.1): texts に text-transform の値 (uppercase・capitalize・lowercase・full-width・full-size-kana) が
 *    あれば、その時までに集めた字 (上の数え方の字も) を、その値で変えた字。capitalize は uppercase と同じに見積もる
 * texts は、文書の文字と、CSS (渡された CSS・取った CSS) の文字
 */
export function addGeneratedChars(texts: readonly string[], chars: Set<number>): void {
  const all = texts.join('\n');
  const addText = (t: string | undefined) => {
    if (t) for (const ch of t) chars.add(ch.codePointAt(0)!);
  };
  // @counter-style の規則の中の字
  for (const m of all.matchAll(/@counter-style\b[^{]*\{([^}]*)\}/gi)) addText(m[1]);
  // 使われうる定義済みの数え方
  const used = new Set<string>();
  const predefined = predefinedCounterStyles();
  counterNames ??= [...predefined.keys(), ...COMPLEX_COUNTER].sort((a, b) => b.length - a.length);
  const lower = all.toLowerCase();
  for (const name of counterNames) if (new RegExp(`(?:^|[^a-z0-9-])${name}(?![a-z0-9-])`).test(lower)) used.add(name);
  for (const m of all.matchAll(/<ol\b[^>]*\btype[\t\n\f\r ]*=[\t\n\f\r ]*["']?([1aAiI])\b/g)) used.add(OL_TYPES[m[1]]);
  // リストの印の既定 (ol は decimal、ul と入れ子の ul は disc・circle・square、details の summary は disclosure-open・disclosure-closed)。
  // counter()・counters() の既定は decimal (CSS Lists 3 §4.1)
  if (/<(?:ol|ul|li|menu|summary)\b|list-item|list-style/i.test(all)) for (const n of ['decimal', 'disc', 'circle', 'square', 'disclosure-open', 'disclosure-closed']) used.add(n);
  else if (/counters?[\t\n\f\r ]*\(/i.test(all)) used.add('decimal');
  const seen = new Set<string>();
  const addStyle = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    if (COMPLEX_COUNTER.has(name)) {
      // 手順で作る数え方 (§7.1.3 の中国語・§7.2 の ethiopic-numeric): 0〜99 と桁の数と負の数で、使う字が全部出る
      for (const n of [-1, ...Array.from({ length: 100 }, (_, k) => k), 100, 1000, 10000, 1000000]) addText(complexCounterText(name, n));
      addText(complexCounterSuffix(name));
      return;
    }
    const r = predefined.get(name);
    if (!r) return;
    for (const sym of r.symbols ?? []) addText(sym);
    for (const [, sym] of r.additiveSymbols ?? []) addText(sym);
    addText(r.prefix);
    // 後置きの既定は「. 」、負の符号の既定は「-」(§3.1.5・§3.1.3)
    addText(r.suffix ?? '. ');
    addText(r.negative ? r.negative.join('') : '-');
    addText(r.pad?.[1]);
    if (r.extends) addStyle(r.extends);
    if (r.fallback) addStyle(r.fallback);
  };
  for (const n of used) addStyle(n);
  // text-transform の値で変わる字
  const transforms = new Set<string>();
  for (const m of all.matchAll(/text-transform[\t\n\f\r ]*:[\t\n\f\r ]*([^;}"'<>]+)/gi)) {
    const v = m[1].toLowerCase().replace(/capitalize/g, 'uppercase');
    if (/uppercase|lowercase|full-width|full-size-kana/.test(v)) transforms.add(trimCss(v));
  }
  if (transforms.size) {
    const base = String.fromCodePoint(...chars);
    for (const v of transforms) addText(applyTextTransform(base, v));
  }
}

/** URL のスキーム (RFC 3986 §3.1) */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** 取りに行かない参照: 空・文書の中 (#…)・data: (画像の処理が読む)・javascript: など */
function skip(u: string): boolean {
  return !u || u.startsWith('#') || /^(data|javascript|mailto|about|blob):/i.test(u);
}

/** XML で決まっている実体 (XML 1.0 §4.6)。HTML でも同じ字 */
const BASIC_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * 文字参照を解く: 数値の文字参照 (&#38;・&#x26;) と、&amp;・&lt;・&gt;・&quot;・&apos;。ほかの名前の文字参照 (&nbsp; など) はそのまま残す。
 * 属性の値 (href="…css2?family=A&amp;display=swap") は、文字参照を解いたものが参照の URL
 * (HTML Living Standard §13.2.5.36〜38 の属性の値の状態から §13.2.5.77 の文字参照の状態へ。XML 1.0 §4.1)。
 * ; で終わるものだけを解く (属性の値では、; の無い名前の後ろに = や英数字が続くものは文字参照にしない。§13.2.5.78)
 */
export function decodeCharRefs(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return BASIC_ENTITIES[name];
    const cp = dec ? parseInt(dec, 10) : parseInt(hex!, 16);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : all;
  });
}

/** HTML・XSL-FO・SVG の文字から参照を拾う */
export function documentRefs(text: string): ResourceRef[] {
  const out: ResourceRef[] = [];
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}[\\t\\n\\f\\r ]*=[\\t\\n\\f\\r ]*(?:"([^"]*)"|'([^']*)'|([^\\t\\n\\f\\r >]+))`, 'i').exec(tag);
  const val = (m: RegExpExecArray | null) => (m ? trimCss(decodeCharRefs(m[1] ?? m[2] ?? m[3] ?? '')) : undefined);
  for (const m of text.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (val(attr(m[0], 'rel')) ?? '').toLowerCase().split(/[\t\n\f\r ]+/);
    const href = val(attr(m[0], 'href'));
    if (href && rel.includes('stylesheet')) out.push({ url: unwrapUrl(href), kind: 'css' });
  }
  for (const m of text.matchAll(/<(?:[\w-]+:)?(?:img|image|use|feImage|object|embed|video|audio|source|input|external-graphic)\b[^>]*>/gi)) {
    for (const name of ['src', 'data', 'poster', 'xlink:href', 'href']) {
      const v = val(attr(m[0], name));
      if (v) out.push({ url: unwrapUrl(v), kind: 'other' });
    }
  }
  out.push(...cssRefs(text));
  return dedupe(out);
}

/** 同じ参照は 1 つにする (CSS として拾ったものを優先) */
function dedupe(refs: ResourceRef[]): ResourceRef[] {
  const m = new Map<string, ResourceRef>();
  for (const r of refs) if (!m.has(r.url) || r.kind === 'css') m.set(r.url, m.get(r.url) ? { ...m.get(r.url)!, kind: 'css' } : r);
  return [...m.values()];
}

const isSpace = (c: string | undefined) => c !== undefined && /[\t\n\f\r ]/.test(c);

/**
 * CSS の中の url(…) を順に拾う (index〜end が url(…) の全体、raw が中身。引用符は外すが、空白は除かない)。
 * /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]*))\s*\)/gi と同じ照合を、後戻りなしで行う。その正規表現は、「)」で閉じない「url(」が
 * 並ぶ CSS (url( を 5 万個。600KB) で、「url(」ごとに引用符の無い中身の終わりまで読んでは戻るので、長さの 2 乗の時間 (8〜14 秒) がかかった。
 * 引用符の無い中身 (空白・引用符・「)」の無い字の並び) の終わりと、その後ろが「)」かどうかは、同じ並びの中のどの「url(」から
 * 始めても同じなので、並びごとに 1 度だけ調べて覚える
 */
function scanUrls(css: string): Array<{ index: number; end: number; raw: string }> {
  const out: Array<{ index: number; end: number; raw: string }> = [];
  const re = /url\(/gi;
  // 覚えている字の並び (runFrom〜runEnd) と、その後ろの「)」の位置 (閉じなければ -1)
  let runFrom = -1;
  let runEnd = -1;
  let runClose = -1;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    let i = m.index + 4;
    while (isSpace(css[i])) i++;
    const q = css[i];
    let raw: string;
    let close: number;
    if (q === '"' || q === "'") {
      const e = css.indexOf(q, i + 1);
      // 閉じる引用符が無ければ、この先の同じ引用符で始まる url( も閉じない (最後の 1 つだけがここに来る)
      if (e < 0) continue;
      raw = css.slice(i + 1, e);
      close = e + 1;
      while (isSpace(css[close])) close++;
      if (css[close] !== ')') continue;
    } else {
      if (i < runFrom || i > runEnd) {
        runFrom = i;
        runEnd = i;
        while (runEnd < css.length && !/["')\t\n\f\r ]/.test(css[runEnd])) runEnd++;
        runClose = runEnd;
        while (isSpace(css[runClose])) runClose++;
        if (css[runClose] !== ')') runClose = -1;
      }
      if (runClose < 0) continue;
      raw = css.slice(i, runEnd);
      close = runClose;
    }
    out.push({ index: m.index, end: close + 1, raw });
    re.lastIndex = close + 1;
  }
  return out;
}

/** CSS の文字から参照を拾う (@import は CSS、url() はそのほか) */
export function cssRefs(css: string): ResourceRef[] {
  const out: ResourceRef[] = [];
  const imports = new Set<number>();
  for (const m of css.matchAll(/@import[\t\n\f\r ]+(?:url\([\t\n\f\r ]*)?(?:"([^"]*)"|'([^']*)'|([^"')\t\n\f\r ;]+))/gi)) {
    out.push({ url: trimCss(m[1] ?? m[2] ?? m[3] ?? ''), kind: 'css' });
    imports.add(m.index!);
  }
  // @font-face の規則の範囲 (中の url() は書体。unicode-range も読む)
  const faces: Array<{ start: number; end: number; ranges?: Array<[number, number]> }> = [];
  // 「}」は最後のものより後ろには無いので、そこまでだけを探す: 閉じない「@font-face {」が並ぶ CSS (5 万個。650KB) で、
  // 1 つごとに末尾まで「}」を探して、長さの 2 乗の時間 (15 秒) がかかった (その先の @font-face は、どのみち閉じないので合わない)
  for (const m of css.slice(0, css.lastIndexOf('}') + 1).matchAll(/@font-face[\t\n\f\r ]*\{([^}]*)\}/gi)) {
    const ur = /unicode-range[\t\n\f\r ]*:[\t\n\f\r ]*([^;}]+)/i.exec(m[1]);
    faces.push({ start: m.index!, end: m.index! + m[0].length, ...(ur ? { ranges: parseUnicodeRange(ur[1]) } : {}) });
  }
  // faces は位置の順で重ならず、url() も位置の順に来るので、過ぎた規則は見直さない (規則の数 × url() の数の手間にしない)
  let fi = 0;
  for (const m of scanUrls(css)) {
    // @import url(…) は上で拾った
    const before = css.slice(Math.max(0, m.index - 20), m.index);
    if (/@import[\t\n\f\r ]*$/i.test(before)) continue;
    const url = trimCss(m.raw);
    while (fi < faces.length && faces[fi].end <= m.index) fi++;
    const face = fi < faces.length && m.index > faces[fi].start && m.index < faces[fi].end ? faces[fi] : undefined;
    out.push(face ? { url, kind: 'font', ...(face.ranges ? { ranges: face.ranges } : {}) } : { url, kind: 'other' });
  }
  return out;
}

/**
 * 値 v の全体が url(…) なら、その中身 (前後の空白と引用符を外したもの)。そうでなければ undefined。
 *  - quotes: 'match' は、前と後ろが同じ引用符のときだけ外す (/^url\(\s*(['"]?)(.*?)\1\s*\)$/i と同じ結果)。
 *    'any' は、前と後ろの引用符を 1 つずつ、別々に外す (/^url\(\s*['"]?([\s\S]*?)['"]?\s*\)$/i と同じ結果)
 *  - lineBreaks: false なら、中身に改行 (LF・CR・U+2028・U+2029) のある値は url(…) と見なさない (正規表現の . と同じ)
 * それらの正規表現は、前の \s* と中身と後ろの \s* が同じ空白を取り合うので、「url(」と空白の長い並びの後に「)」の無い値で
 * 2 乗・3 乗の手間になる (空白 2,000 個で 8 秒、6,000 個で 200 秒を超えた)。前後を外してから中身を見る (空白は \s と同じ字の trim)
 */
export function urlFunctionBody(v: string, quotes: 'match' | 'any', lineBreaks = true): string | undefined {
  if (!/^url\(/i.test(v) || !v.endsWith(')')) return undefined;
  const inner = trimCssStart(v.slice(4, -1));
  let body: string;
  if (quotes === 'match') {
    const t = trimCssEnd(inner);
    body = t.length >= 2 && (t[0] === '"' || t[0] === "'") && t.endsWith(t[0]) ? t.slice(1, -1) : t;
  } else {
    const head = inner[0] === '"' || inner[0] === "'" ? inner.slice(1) : inner;
    const t = trimCssEnd(head);
    body = t.endsWith('"') || t.endsWith("'") ? t.slice(0, -1) : t;
  }
  return !lineBreaks && /[\n\r\u2028\u2029]/.test(body) ? undefined : body;
}

/** url(…) で包んだ値 (XSL-FO の src="url('a.png')") の中身 */
function unwrapUrl(v: string): string {
  // /^url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')]*))\s*\)$/i と同じ照合。その正規表現は、空白の長い並びを含む値で 2 乗の時間がかかるので、
  // 前後を外してから中身を見る (中身は、引用符で包んだものか、引用符と「)」を含まないもの)
  const t = trimCss(v);
  if (!/^url\(/i.test(t) || !t.endsWith(')')) return v;
  const inner = trimCss(t.slice(4, -1));
  const quoted = inner.length >= 2 && (inner[0] === '"' || inner[0] === "'") && inner.endsWith(inner[0]) && !inner.slice(1, -1).includes(inner[0]);
  if (quoted) return trimCss(inner.slice(1, -1));
  return /["')]/.test(inner) ? v : inner;
}

/**
 * 参照 ref を、それを書いた CSS の URL (base) を基準に解決する。base が無い (文書から直接の参照) か、ref にスキームがあれば ref のまま。
 * base にスキームがあれば URL として (RFC 3986 §5.2)、無ければ (files の名前: css/a.css) パスとしてつなぐ
 */
export function resolveRef(ref: string, base?: string): string {
  if (!base || SCHEME.test(ref) || ref.startsWith('//') && !SCHEME.test(base)) return ref;
  if (SCHEME.test(base)) {
    try {
      return new URL(ref, base).href;
    } catch {
      return ref;
    }
  }
  if (ref.startsWith('/')) return ref.replace(/^\/+/, '');
  // 基準 (files の名前は文書からの相対パス) より上を指す .. は残す (../fx/a.ttf: 入力のディレクトリの外のファイル。
  // RFC 3986 §5.2.4 は絶対の URL の .. を根で止めるが、ここは相対のパスなので、止めると別のファイルの名前になる)
  const parts = base.split('/').slice(0, -1);
  for (const seg of ref.split('/')) {
    if (seg === '..') {
      if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
      else parts.push('..');
    } else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

/**
 * CSS の @font-face の中の相対の url() を、その CSS の場所 (base: URL か、文書からの相対パス css/a.css) を基準に解決した参照に書き換える
 * (CSS Fonts 4 §4.3: src の url() は、@font-face の規則のあるスタイルシートの場所を基準に解決する。CSS Values 4 §4.5.1)。
 * CSS の中身を文書の <style> に差し込むと、どの CSS に書かれていたかが分からなくなるので、差し込む前に書き換えておく。
 * 解決しても変わらない参照と、引用符の中に書けない字のある参照は、そのまま
 */
export function rebaseFontFaceUrls(css: string, base: string): string {
  if (!/@font-face/i.test(css)) return css;
  // 「}」のある所までだけを探す (cssRefs と同じ。閉じない @font-face の並びで 2 乗の時間をかけない)
  const last = css.lastIndexOf('}') + 1;
  return (
    css.slice(0, last).replace(/@font-face[\t\n\f\r ]*\{[^}]*\}/gi, (rule) => {
      let out = '';
      let pos = 0;
      for (const m of scanUrls(rule)) {
        const all = rule.slice(m.index, m.end);
        const ref = trimCss(m.raw);
        const to = skip(ref) ? ref : resolveRef(ref, base);
        out += rule.slice(pos, m.index) + (to === ref || /["\\\n\r\f]/.test(to) ? all : `url("${to}")`);
        pos = m.end;
      }
      return out + rule.slice(pos);
    }) + css.slice(last)
  );
}

/**
 * CSS の中のすべての url() (背景・リストの印・@font-face など) の相対参照を、base (ネットワークから取った CSS の URL) を基準にした参照にする
 * (CSS Values 4 §4.5.1: url() は、それを書いた CSS の場所が基準)。<style> に差し込むと、どの CSS に書かれていたかが分からなくなるため。
 * 取った CSS の中の相対の url() の画像は、取りに行かず、診断も出していなかった
 */
export function rebaseUrls(css: string, base: string): string {
  let out = '';
  let pos = 0;
  for (const m of scanUrls(css)) {
    const all = css.slice(m.index, m.end);
    const ref = trimCss(m.raw);
    const to = skip(ref) ? ref : resolveRef(ref, base);
    out += css.slice(pos, m.index) + (to === ref || /["\\\n\r\f]/.test(to) ? all : `url("${to}")`);
    pos = m.end;
  }
  return out + css.slice(pos);
}

/** ファイルの名前 (問い合わせの ? # を除いた、最後の / の後ろ。%xx は戻す) */
export function refBasename(u: string): string {
  const s = u.split(/[?#]/)[0].split('/').pop() ?? u;
  try {
    return decodeURIComponent(s).toLowerCase();
  } catch {
    return s.toLowerCase();
  }
}

export interface CollectOptions {
  /** すでにあるファイルか (名前で突き合わせる。typeset の files) */
  has(url: string): boolean;
  /** すでにある CSS の中身 (files の CSS。その中の参照もたどる)。名前 → 中身 */
  cssTexts: Array<{ name: string; text: string }>;
  /** 利用者の関数 (TypesetOptions.resolveResource) */
  resolve?: (url: string) => unknown;
  /** http(s) の CSS と、その @font-face の書体を取るか (TypesetOptions.fetchStyles)。転送 (redirect) の先の URL にも聞く */
  fetchStyle: (url: string) => boolean | Promise<boolean>;
  timeoutMs: number;
  /**
   * 文書に出てくる字の番号 (documentChars)。@font-face の書体のうち、unicode-range がこれと重ならないものは取らない (Google Fonts の分けた書体など)。
   * CSS (cssTexts と、取った CSS) の文字列の字は、ここで足して見る (content: "第" の字は、文書の文字には出てこない)
   */
  chars?: ReadonlySet<number>;
}

/** 同時に取りに行く数 */
const PARALLEL = 8;

/** 集めたファイル: name は参照の URL (? # を除く)。css は CSS として読むもの */
export interface CollectedFile {
  name: string;
  url: string;
  data: Uint8Array;
  css: boolean;
}

/**
 * 集める参照の数の上限の既定 (CSS の @import の輪などで、際限なく問い合わせない) と、CSS の中の参照をたどる深さの上限の既定。
 * 呼び出しの上限 (limits.styleRefs・importDepth) で変えられる (深さは下げるだけ)
 */
export const MAX_REFS = 500;
export const MAX_DEPTH = 8;

/**
 * 文書の参照をたどってファイルを集める。CSS は中の参照もたどる (深さ 8 まで)。
 * 戻り値: 足すファイルと、取れなかった・取らなかった参照の警告
 */
export async function collectResources(text: string, o: CollectOptions): Promise<{ files: CollectedFile[]; warnings: string[] }> {
  const files: CollectedFile[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const { styleRefs: maxRefs, importDepth: maxDepth } = limits();
  type Item = ResourceRef & { depth: number };
  const queue: Item[] = documentRefs(text).map((r) => ({ ...r, depth: 0 }));
  // 使う字: 文書の字に、CSS の文字列 (content の値など) の字を足す
  const chars = o.chars ? new Set(o.chars) : undefined;
  /** 字を見る文字 (文書と CSS。組版で生まれる字を見積もる。addGeneratedChars) */
  const texts = [text];
  for (const f of o.cssTexts) {
    texts.push(f.text);
    for (const r of cssRefs(f.text)) queue.push({ ...r, url: resolveRef(r.url, f.name), depth: 1 });
    if (chars) cssStringChars(f.text, chars);
  }
  /** 中身の取れた参照 */
  const have = new Set<string>();
  // 取った CSS の長さの合計 (バイト)。組版の側の CSS の長さの合計の上限 (limits.importedCssChars。@import で広げた CSS の字の合計) を超える分は、
  // 取っても使えないので取らない (1 件の上限 cssBytes と件数の上限 styleRefs だけでは、16MB × 500 件をためられた)
  let cssTotal = 0;
  // 1 つの参照を処理する: files にあれば何もしない。resolveResource に問い合わせ、無ければ http(s) の CSS・書体を取る
  const one = async (it: Item) => {
    const url = it.url;
    if (o.has(url)) return;
    // unicode-range が使う字と重ならない書体は使われないので、取らない (CSS Fonts 4 §4.5)
    if (it.kind === 'font' && it.ranges && chars && !it.ranges.some(([a, b]) => [...chars].some((c) => c >= a && c <= b))) return;
    let data = toBytes(o.resolve ? rejoin(thisCall(), await o.resolve(url)) : undefined);
    /** 中の相対参照の基準 (取った URL。転送を経たときは、その先) */
    let base = url;
    if (!data && (it.kind === 'css' || it.kind === 'font') && /^https?:/i.test(url)) {
      const cssLeft = limits().importedCssChars - cssTotal;
      if (it.kind === 'css' && cssLeft <= 0) {
        noteLimitReached('importedCssChars');
        warnings.push(`css-fetch-failed\t${url}`);
        return;
      }
      if (rejoin(thisCall(), await o.fetchStyle(url))) {
        // 転送の先も fetchStyle に聞く。大きさの上限は種類ごと (fetchLimits)。CSS は、CSS の長さの合計の残りまで
        const got = rejoin(thisCall(), await fetchGuarded(url, { timeoutMs: o.timeoutMs, maxBytes: it.kind === 'css' ? Math.min(fetchLimits.cssBytes, cssLeft) : fetchLimits.fontBytes, allow: o.fetchStyle }));
        data = got?.bytes;
        // 転送を経て取った CSS の中の相対参照は、転送の先 (応答の URL) を基準にする (CSS Values 4 §4.5.1)
        if (got && got.url !== url) base = got.url;
        if (!data) warnings.push(`${it.kind}-fetch-failed\t${url}`);
      } else warnings.push(`${it.kind}-not-fetched\t${url}`);
    }
    if (!data) return;
    if (it.kind === 'css') cssTotal += data.length;
    have.add(url);
    files.push({ name: base.split(/[?#]/)[0], url, data, css: it.kind === 'css' });
    if (it.kind === 'css') {
      const css = new TextDecoder().decode(data);
      texts.push(css);
      if (chars) cssStringChars(css, chars);
      if (it.depth < maxDepth) for (const r of cssRefs(css)) queue.push({ ...r, url: resolveRef(r.url, base), depth: it.depth + 1 });
      // 段の上限より深い参照は取らない (上限に当たったことを知らせる)
      else if (cssRefs(css).length) noteLimitReached('importDepth');
    }
  };
  // 書体は、CSS をすべて集めてから取る (使う字は、後から読む CSS の content の字でも増えるので、先には決まらない)
  const fonts: Item[] = [];
  const seenFonts = new Set<string>();
  for (let fontPass = false; ; fontPass = true) {
    while (queue.length && seen.size < maxRefs) {
      // 同時に PARALLEL 個まで (Google Fonts の CSS は、字の範囲で分けた書体をたくさん参照する)
      const batch: Item[] = [];
      while (queue.length && batch.length < PARALLEL && seen.size < maxRefs) {
        const it = queue.shift()!;
        if (skip(it.url)) continue;
        if (it.kind === 'font' && !fontPass) {
          fonts.push(it);
          continue;
        }
        // 書体は、書体でない参照として先に見ていても、中身が取れていなければ書体として取りに行く
        if (it.kind === 'font' ? seenFonts.has(it.url) || have.has(it.url) : seen.has(it.url)) continue;
        if (it.kind === 'font') seenFonts.add(it.url);
        seen.add(it.url);
        batch.push(it);
      }
      rejoin(thisCall(), await Promise.all(batch.map(one)));
    }
    // 参照の数の上限で、取らずに残した参照があれば、上限に当たったことを知らせる
    if (seen.size >= maxRefs && queue.some((it) => !skip(it.url) && !(it.kind === 'font' ? seenFonts.has(it.url) || have.has(it.url) : seen.has(it.url)))) noteLimitReached('styleRefs');
    if (fontPass || !fonts.length) break;
    // 書体を取る前に、リストの印・数え方・text-transform で生まれる字を足す (CSS をすべて集めた後で)
    if (chars) addGeneratedChars(texts, chars);
    queue.push(...fonts);
  }
  return { files, warnings };
}

function toBytes(d: unknown): Uint8Array | undefined {
  if (d === undefined || d === null) return undefined;
  if (typeof d === 'string') return new TextEncoder().encode(d);
  if (d instanceof Uint8Array) return d;
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  return undefined;
}

/** 取得の結果: 中身と、応答の Content-Type (無ければ空) */
export interface FetchedResource {
  bytes: Uint8Array;
  type: string;
  /** 転送 (redirect) をたどった後の、最後の URL (応答の URL。CSS の中の相対参照の基準。CSS Values 4 §4.5.1・Fetch の response URL) */
  url: string;
}

export interface GuardedFetchOptions {
  /** 時限 (ミリ秒)。転送をたどる間と、本体を読み終えるまでの全体に効く。省けば時限なし */
  timeoutMs?: number;
  /** 本体の大きさの上限 (バイト)。超えたら読むのをやめる */
  maxBytes: number;
  /** 取ってよい URL か (TypesetOptions.fetchImages・fetchStyles の関数)。転送の先の URL にも聞く。省けば、すべて許す */
  allow?: (url: string) => boolean | Promise<boolean>;
}

/** 転送の応答の状態コード (Fetch Standard §2.2.3 の redirect status: 301・302・303・307・308。2026-11 の版で確かめた) */
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/** ブラウザの中か (転送の先の Location をスクリプトから読めない実行環境。ほかの所と同じく document の有無で見分ける) */
const inBrowser = () => typeof document !== 'undefined';

/**
 * 文書に書かれた http(s) の URL を、転送の先と大きさを確かめながら取る。取れない・許されない・大きすぎるものは undefined (投げない)。
 *
 * 転送: 許可の関数 allow には、文書に書かれた URL だけでなく、転送の先の URL も聞く (許したホストが 302 で内部のアドレスを返しても、
 * そこへ要求を出さない)。
 *  - Node など、転送の応答の Location を読める実行環境: redirect: 'manual' で取り、Location を今の URL に対して解決し (RFC 9110 §10.2.2。
 *    Fetch Standard §2.2.6 の location URL: 解決できない Location は network error、Location の無い転送の応答はそのまま返す)、
 *    allow に聞き直してから次の要求を出す。たどるのは fetchLimits.redirects 回まで (Fetch Standard §4.5 HTTP-redirect fetch の
 *    「redirect count が 20 なら network error」: 20 回まではたどり、21 回目の転送で止める。ブラウザの上限と同じ)。
 *    http(s) でないスキームへの転送は断る (同じく §4.5)。https から http への格下げも断る (これは Kumiori の決まり。暗号化した経路で
 *    許したものを、平文の経路で取り直さない)。
 *  - ブラウザ: redirect: 'manual' の応答は中身の見えない opaqueredirect になり、Location を読めない (Fetch Standard §2.2.6 の opaque-redirect filtered response)。
 *    転送の先を確かめずにたどるのはブラウザ自身なので、allow があるときは、たどった後の最後の URL (res.url) を allow に聞き、許されなければ応答を捨てる。
 *    このとき、要求そのものは転送の先に届いている (中身を使わないだけ)。allow が無ければ、これまでどおりブラウザに任せる。
 * allow は URL の文字列を見るだけなので、名前の解決の結果 (内部のアドレスに解決されるホスト名) までは、ここでは防げない。
 *
 * 大きさ: Content-Length が上限を超えていれば本体を読まずに断り、本体は少しずつ読んで、上限を超えた所で読むのをやめる
 * (Content-Length の無い応答・偽った応答でも、上限より多くは持たない)。本体を少しずつ読めない実行環境 (res.body が無い) では、全部を読んでから大きさを見る。
 */
export async function fetchGuarded(url: string, o: GuardedFetchOptions): Promise<FetchedResource | undefined> {
  // 呼び出しの全体の時限 (limits.fetchTotalMs。無ければ 1 つの時限の FETCH_TOTAL_BUDGET 倍)。最初の取得から数え、過ぎたら取らない。
  // 1 件ごとの時限と件数の上限 (styleRefs 500 件 × 30 秒) だけでは、応答しない URL を @import・図の中の画像に並べた数 KB の文書が、
  // 30 分ほど取りに行き続けた
  const meter = fetchMeter();
  const total = limits().fetchTotalMs || (o.timeoutMs ? o.timeoutMs * FETCH_TOTAL_BUDGET : 0);
  let timeoutMs = o.timeoutMs;
  if (meter && total) {
    meter.start ??= Date.now();
    const left = meter.start + total - Date.now();
    if (left <= 0) {
      noteLimitReached('fetchTotalMs');
      return undefined;
    }
    timeoutMs = Math.min(timeoutMs ?? left, left);
  }
  // 時限は 1 つの合図で、転送の連なりの全体と本体の読み取りに効かせる (fetch に渡した合図は、本体を読んでいる間も効く)
  // 呼び出しの止める合図 (TypesetOptions.signal) も合わせる: 止めたら、読みかけの応答も止まる
  const signal = fetchSignal(timeoutMs);
  const init = (redirect: RequestRedirect): RequestInit => ({ redirect, ...(signal ? { signal } : {}) });
  try {
    let res: Response;
    // 最後に取った URL (転送の先。ブラウザーと、Location を読めない実行環境では、応答の URL)
    let finalUrl = url;
    if (inBrowser()) res = rejoin(thisCall(), await fetch(url, init('follow')));
    else {
      let cur = url;
      for (let n = 0; ; n++) {
        res = rejoin(thisCall(), await fetch(cur, init('manual')));
        // Location を読めない実行環境 (ブラウザと同じ扱いの所): たどり直して、最後の URL を確かめる (下)
        if (res.type === 'opaqueredirect') {
          res = rejoin(thisCall(), await fetch(url, init('follow')));
          break;
        }
        const loc = REDIRECT_STATUS.has(res.status) ? res.headers.get('location') : null;
        if (loc === null) break;
        // 転送の応答の本体は使わない (接続を放す)
        rejoin(thisCall(), await res.body?.cancel().catch(() => undefined));
        if (n >= fetchLimits.redirects) return undefined;
        const next = new URL(loc, cur);
        if (!/^https?:$/.test(next.protocol)) return undefined;
        if (next.protocol === 'http:' && /^https:/i.test(cur)) return undefined;
        if (o.allow && !rejoin(thisCall(), await o.allow(next.href))) return undefined;
        cur = next.href;
        finalUrl = cur;
      }
    }
    // 転送の先を前もって確かめられなかったとき: 最後の URL を確かめて、許されないものは使わない
    if (res.redirected) {
      const ok = /^https?:/i.test(res.url) && !(/^http:/i.test(res.url) && /^https:/i.test(url)) && (!o.allow || rejoin(thisCall(), await o.allow(res.url)));
      if (!ok) {
        rejoin(thisCall(), await res.body?.cancel().catch(() => undefined));
        return undefined;
      }
    }
    if (!res.ok) {
      rejoin(thisCall(), await res.body?.cancel().catch(() => undefined));
      return undefined;
    }
    const bytes = rejoin(thisCall(), await readLimited(res, o.maxBytes));
    return bytes ? { bytes, type: res.headers.get('content-type') ?? '', url: res.redirected && res.url ? res.url : finalUrl } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 呼び出しごとの、ネットワークから取って持っている量 (バイト。gzip などを解いた後の大きさ)。読みながら足し、合計の上限
 * (limits.fetchTotalBytes) を超えたら、その応答を読むのをやめる。1 件の上限 (fileBytes・cssBytes・fontBytes) だけでは、
 * 件数 × 1 件の上限を同時に持てた (gzip で縮めた応答なら、送る側は 1/1000 ほどの量で済む)。
 * 取った後で使わなかった本体 (画像でない中身など) は releaseFetched で返す
 */
const fetchMeters = new WeakMap<object, { used: number; start?: number }>();
/** 呼び出しの全体の時限 (limits.fetchTotalMs) の既定の、1 つの取得の時限 (fetchTimeoutMs) に対する倍率 (既定の 30 秒なら 10 分) */
export const FETCH_TOTAL_BUDGET = 20;
function fetchMeter(): { used: number; start?: number } | undefined {
  const call = thisCall();
  if (!call) return undefined;
  let m = fetchMeters.get(call);
  if (!m) fetchMeters.set(call, (m = { used: 0 }));
  return m;
}
/** 取った本体を持たなくなったとき、その大きさを合計から引く (fetchMeter) */
export function releaseFetched(bytes: number): void {
  const m = fetchMeter();
  if (m) m.used = Math.max(0, m.used - bytes);
}
/** 呼び出しの合計の上限 (fetchTotalBytes) の残り (呼び出しの外なら無限) */
export function fetchTotalLeft(): number {
  const m = fetchMeter();
  return m ? limits().fetchTotalBytes - m.used : Infinity;
}

/** 応答の本体を、上限 max バイトまで読む。超えたら読むのをやめて undefined。呼び出しの合計の上限 (fetchTotalBytes) も見る */
async function readLimited(res: Response, max: number): Promise<Uint8Array | undefined> {
  const meter = fetchMeter();
  let charged = 0;
  const over = () => {
    if (meter) meter.used -= charged;
    return undefined;
  };
  // Content-Length は、送られてくる (圧縮されたままの) 本体の長さ。それだけで上限を超えていれば、読まない
  if (Number(res.headers.get('content-length') ?? 0) > max) {
    rejoin(thisCall(), await res.body?.cancel().catch(() => undefined));
    return undefined;
  }
  if (!res.body) {
    const all = new Uint8Array(rejoin(thisCall(), await res.arrayBuffer()));
    if (all.length > max) return undefined;
    if (meter) {
      if (meter.used + all.length > limits().fetchTotalBytes) {
        noteLimitReached('fetchTotalBytes');
        return undefined;
      }
      meter.used += all.length;
    }
    return all;
  }
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = rejoin(thisCall(), await reader.read());
    if (done) break;
    total += value.length;
    if (total > max) {
      rejoin(thisCall(), await reader.cancel().catch(() => undefined));
      return over();
    }
    // 呼び出しの合計 (同時に取っている応答の分も含む) が上限を超えたら、読むのをやめる
    if (meter) {
      meter.used += value.length;
      charged += value.length;
      if (meter.used > limits().fetchTotalBytes) {
        noteLimitReached('fetchTotalBytes');
        rejoin(thisCall(), await reader.cancel().catch(() => undefined));
        return over();
      }
    }
    parts.push(value);
  }
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
