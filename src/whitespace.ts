/**
 * 空白の定義 (どの仕様の「空白」かを、ここで決める)。
 *
 * JavaScript の正規表現の \s (と trim()) は、Unicode の空白 (U+00A0・U+1680・U+2000〜U+200A・U+2028・U+2029・U+202F・U+205F・U+3000・
 * U+FEFF と、U+000B) も空白に数える。文書の構文 (XML・CSS・HTML・PDF) の空白はどれも ASCII の数字だけなので、\s で読むと、全角の空白
 * (U+3000) やノーブレークスペース (U+00A0) を、構文の区切りとして飛ばしたり、文書の文字の空白として詰めたりしてしまう。
 * そのため、src では \s・\S を使わず (test/whitespaceRegex.test.ts が確かめる)、次のどれかの文字の組を、正規表現に直接書く。
 *
 *  - XML の空白 (XML 1.0 §2.3 の S): U+0020・U+0009・U+000D・U+000A。正規表現では [\t\n\r ]。
 *    XML の構文 (XSL-FO・SVG・MathML・draw.io・EPUB の XML) と、XML の属性の値の区切り。
 *    ただし SVG 2 の属性の値の文法 (§9.3.9 の path の wsp・viewBox・points などの数の並び・preserveAspectRatio) の空白は FF (U+000C) を含むので、
 *    CSS の空白の組 [\t\n\f\r ] で読む (SVG 1.1 の文法は FF を含まない。XML 1.0 の文書には FF を書けないが、HTML の中の svg には書ける)。
 *  - CSS の空白 (CSS Syntax 3 §4.2・§3.3。前処理の前の CR・FF を含める) と HTML の ASCII の空白 (HTML §2.3.3・Infra §4.6):
 *    U+0020・U+0009・U+000A・U+000C・U+000D。正規表現では [\t\n\f\r ]。CSS の値・HTML の属性の値の区切り・HTML の構文。
 *  - 文書の文字の空白 (CSS Text 3 §4.1 の document white space): U+0020・U+0009 と区切りの改行 (U+000A・U+000D)。
 *    正規表現では [\t\n\r ] (XML の空白と同じ組)。white-space の詰めと、文字の並びの空白の扱い。
 *  - PDF・PostScript の空白 (ISO 32000-1 §7.2.2 の white-space characters。PostScript も同じ): U+0000・U+0009・U+000A・U+000C・U+000D・U+0020。
 *    正規表現では [\0\t\n\f\r ]。PDF・EPS の構文。
 *
 * Unicode の空白を含めて見るのが正しい所 (字形の無い空白の字か、など。U+3000 も含める) だけは \s を残し、同じ行のコメントに
 * 「Unicode の空白」と理由を書く (試験は、その行を許す)。
 */

/** XML の空白 (XML 1.0 §2.3 の S) の字 */
export const XML_SPACE_CHARS = '\t\n\r ';
/** CSS の空白 (CSS Syntax 3 §4.2) と HTML の ASCII の空白 (Infra §4.6) の字 */
export const CSS_SPACE_CHARS = '\t\n\f\r ';
/** 文書の文字の空白 (CSS Text 3 §4.1 の document white space) の字 */
export const DOCUMENT_SPACE_CHARS = '\t\n\r ';
/** PDF・PostScript の空白 (ISO 32000-1 §7.2.2) の字 */
export const PDF_SPACE_CHARS = '\0\t\n\f\r ';

/*
 * 前後の空白を除く関数。String.prototype.trim・trimStart・trimEnd は Unicode の空白 (U+3000・U+00A0 など。ECMAScript の WhiteSpace と
 * LineTerminator) も除くので、src では使わず (test/whitespaceRegex.test.ts が確かめる)、次のどれかを使う。Unicode の空白を除くのが正しい所
 * だけは trim() を残し、同じ行のコメントに「Unicode の空白」と理由を書く。
 * 正規表現の置き換えより速いように、字の番号で前後から見る (CSS の値の読み込みなど、何度も呼ぶ所で使うため)
 */

const isCss = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
const isXml = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isPdf = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x00;

function trimBy(s: string, sp: (c: number) => boolean, start: boolean, end: boolean): string {
  let a = 0;
  let b = s.length;
  if (start) while (a < b && sp(s.charCodeAt(a))) a++;
  if (end) while (b > a && sp(s.charCodeAt(b - 1))) b--;
  return a === 0 && b === s.length ? s : s.slice(a, b);
}

/** CSS の空白 (CSS Syntax 3 §4.2) と HTML の ASCII の空白 (Infra §4.6) を前後から除く。CSS の値・HTML の属性の値・HTML の構文 */
export const trimCss = (s: string): string => trimBy(s, isCss, true, true);
/** CSS の空白・HTML の ASCII の空白を前から除く */
export const trimCssStart = (s: string): string => trimBy(s, isCss, true, false);
/** CSS の空白・HTML の ASCII の空白を後ろから除く */
export const trimCssEnd = (s: string): string => trimBy(s, isCss, false, true);

/** XML の空白 (XML 1.0 §2.3 の S) を前後から除く。XML の構文・属性の値と、文書の文字の空白 (CSS Text 3 §4.1。同じ字の組) */
export const trimXml = (s: string): string => trimBy(s, isXml, true, true);
/** XML の空白 (文書の文字の空白) を前から除く */
export const trimXmlStart = (s: string): string => trimBy(s, isXml, true, false);
/** XML の空白 (文書の文字の空白) を後ろから除く */
export const trimXmlEnd = (s: string): string => trimBy(s, isXml, false, true);

/** PDF・PostScript の空白 (ISO 32000-1 §7.2.2) を前後から除く。PDF・EPS の構文 */
export const trimPdf = (s: string): string => trimBy(s, isPdf, true, true);
