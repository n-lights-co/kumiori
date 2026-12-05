/**
 * xhtml — XHTML (application/xhtml+xml) の文書を、同じ中身の HTML の文字列に書き直す。
 *
 * XHTML は XML の構文で読む文書で、要素の名前空間は接頭辞と xmlns で決まる (HTML Living Standard の「The XML syntax」)。
 * 例えば `<s:svg xmlns:s="http://www.w3.org/2000/svg">` は SVG の svg 要素、`<m:math xmlns:m="…/MathML">` は MathML の math 要素。
 * HTML の構文ではこの接頭辞は名前空間として働かないので、名前空間に従って接頭辞の無い名前 (svg・math・HTML の要素) に書き直し、
 * あとは HTML と同じ処理 (CSS の適用・組版) に渡す。
 * XML として正しくない (整形式でない) 文書は、XML の構文の規則どおり誤りとする (例外)。
 */
import { pushAll } from './arrayLoop';
import { msg } from './messages';
import { DOMParser } from '@xmldom/xmldom';
import { KumioriInputError, KumioriLimitError } from './errors';
import { expandInternalEntities } from './xmlParse';

const NS = {
  html: 'http://www.w3.org/1999/xhtml',
  svg: 'http://www.w3.org/2000/svg',
  math: 'http://www.w3.org/1998/Math/MathML',
  xlink: 'http://www.w3.org/1999/xlink',
  xml: 'http://www.w3.org/XML/1998/namespace',
  xmlns: 'http://www.w3.org/2000/xmlns/',
};
/** HTML の空要素 (終了タグを書かない) */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** 中身を文字のまま書く HTML の要素 (HTML の構文では、中身の & や < を文字参照として読まない) */
const RAW = new Set(['script', 'style']);

interface XNode {
  nodeType: number;
  nodeName: string;
  localName?: string | null;
  namespaceURI?: string | null;
  nodeValue?: string | null;
  data?: string;
  target?: string;
  childNodes: ArrayLike<XNode>;
  attributes?: ArrayLike<{ name: string; localName?: string | null; namespaceURI?: string | null; value: string }>;
  documentElement?: XNode;
}

const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** XHTML の文字列 → HTML の文字列。XML として読めなければ例外 */
export function xhtmlToHtml(text: string): string {
  const errors: string[] = [];
  let doc: XNode;
  try {
    // xmldom は DOCTYPE の内部実体 (XML 1.0 §4.2.1・§4.4.2) を展開しないので、読む前に FO と同じく展開する (上限を超えたら KumioriLimitError)
    // 先頭の BOM (U+FEFF) は、文書の文字ではなく符号化の印 (XML 1.0 §4.3.3・付録 F)。文字列で渡された XHTML に残っていると、
    // xmldom はルートの要素の外の字として構文のエラーにするので、読む前に外す (バイト列から読むとき (documentText.ts) は、符号化を解くときに外れている)
    const expanded = expandInternalEntities(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    doc = new DOMParser({ onError: (level: string, msg: string) => void (level !== 'warning' && errors.push(msg)) }).parseFromString(expanded, 'application/xhtml+xml') as unknown as XNode;
  } catch (e) {
    if (e instanceof KumioriLimitError) throw e;
    // 致命的な誤りでは、xmldom が自分の ParseError を投げる: 入力の誤りとして、同じ文にする
    const m = errors[0] ?? (e instanceof Error ? e.message : String(e));
    throw new KumioriInputError('input/xml-parse', msg(`XHTML (XML) の解析に失敗しました: ${m.slice(0, 200)}`, `XHTML (XML) parse error: ${m.slice(0, 200)}`), { cause: e });
  }
  if (errors.length || !doc.documentElement) throw new KumioriInputError('input/xml-parse', msg(`XHTML (XML) の解析に失敗しました: ${(errors[0] ?? '文書の要素がありません').slice(0, 200)}`, `XHTML (XML) parse error: ${(errors[0] ?? 'no document element').slice(0, 200)}`));
  // xml-stylesheet の処理命令 (type が text/css のもの) は、HTML の link 要素にする
  const sheets: string[] = [];
  for (const n of Array.from(doc.childNodes)) {
    if (n.nodeType === 7 && n.target === 'xml-stylesheet') {
      const d = n.data ?? '';
      const href = /href[\t\n\r ]*=[\t\n\r ]*["']([^"']*)["']/.exec(d)?.[1];
      const type = /type[\t\n\r ]*=[\t\n\r ]*["']([^"']*)["']/.exec(d)?.[1];
      if (href && (!type || type === 'text/css')) sheets.push(`<link rel="stylesheet" href="${escAttr(href)}">`);
    }
  }
  const out: string[] = ['<!DOCTYPE html>'];
  // 要素の入れ子を、呼び出しの深さを使わずにたどる (再帰だと、4,000 段ほどの入れ子で RangeError になり、組めなかった。深すぎる入れ子は、
  // HTML として読んだ後の limitTreeDepth が平らにする)。並びには、書く節 (と、その親が字をそのまま書く要素か) と、閉じるタグの文字列を積む
  const todo: Array<{ n: XNode; raw: boolean } | string> = [{ n: doc.documentElement, raw: false }];
  const write = (n: XNode, rawParent: boolean) => {
    if (n.nodeType === 3 || n.nodeType === 4) {
      const t = n.nodeValue ?? n.data ?? '';
      out.push(rawParent ? t : escText(t));
      return;
    }
    if (n.nodeType === 8) {
      out.push(`<!--${(n.nodeValue ?? '').replace(/--/g, '- -')}-->`);
      return;
    }
    if (n.nodeType !== 1) return;
    const ns = n.namespaceURI ?? '';
    const known = ns === NS.html || ns === NS.svg || ns === NS.math;
    // 名前空間の分かる要素は接頭辞を外す (SVG の要素の大文字小文字はそのまま)。ほかの名前空間の要素は、名前をそのまま書く
    const name = known ? (n.localName ?? n.nodeName) : n.nodeName;
    let tag = `<${name}`;
    const attrs = Array.from(n.attributes ?? []);
    // xml:lang だけを持つ要素には lang も書く (HTML の文書では :lang() は lang 属性だけを見る。HTML Living Standard §3.2.6.2)
    const xmlLang = attrs.find((a) => a.namespaceURI === NS.xml && a.localName === 'lang');
    if (xmlLang && !attrs.some((a) => !a.namespaceURI && (a.localName ?? a.name) === 'lang')) tag += ` lang="${escAttr(xmlLang.value)}"`;
    for (const a of attrs) {
      // 名前空間の宣言は書かない (HTML の構文では意味を持たない)
      if (a.name === 'xmlns' || a.name.startsWith('xmlns:') || a.namespaceURI === NS.xmlns) continue;
      const an = a.namespaceURI === NS.xlink ? `xlink:${a.localName}` : a.namespaceURI === NS.xml ? `xml:${a.localName}` : a.namespaceURI ? a.name : (a.localName ?? a.name);
      tag += ` ${an}="${escAttr(a.value)}"`;
    }
    const kids = Array.from(n.childNodes);
    if (ns === NS.html && VOID.has(name)) {
      out.push(tag + '>');
      return;
    }
    // SVG・MathML の中身の無い要素は、HTML の構文でも自己終了の形で書ける
    if (ns !== NS.html && known && !kids.length) {
      out.push(tag + '/>');
      return;
    }
    out.push(tag + '>');
    if (ns === NS.html && name === 'head') pushAll(out, sheets);
    const raw = ns === NS.html && RAW.has(name);
    // pre・textarea・listing の開始タグの直後の改行は、HTML の構文では読み捨てられる (HTML Living Standard §13.2.6.4.7 の "pre"・"listing" と
    // "textarea" の開始タグ)。XML の構文では中身の字なので、中身が改行で始まるときは、改行をもう 1 つ書く (§13.3 の書き出しの注意)
    const first = kids[0];
    if (ns === NS.html && /^(pre|textarea|listing)$/.test(name) && first && (first.nodeType === 3 || first.nodeType === 4) && (first.nodeValue ?? first.data ?? '').startsWith('\n')) out.push('\n');
    // 閉じるタグを先に積み、子を後ろから積む (前から順に取り出して書く)
    todo.push(`</${name}>`);
    for (let k = kids.length - 1; k >= 0; k--) todo.push({ n: kids[k], raw });
  };
  while (todo.length) {
    const t = todo.pop()!;
    if (typeof t === 'string') out.push(t);
    else write(t.n, t.raw);
  }
  return out.join('');
}

/** 入力のファイル名が XHTML (拡張子 .xhtml・.xht) か */
export const isXhtmlFile = (name: string) => /\.(xhtml|xht)$/i.test(name);
