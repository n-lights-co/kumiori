/**
 * 空白の定義 (どの仕様の「空白」かを、ここで決める)。
 *
 * JavaScript の正規表現の \s (と trim()) は、Unicode の空白 (U+00A0・U+1680・U+2000〜U+200A・U+2028・U+2029・U+202F・U+205F・U+3000・
 * U+FEFF と、U+000B) も空白に数える。文書の構文 (XML・CSS・HTML・PDF) の空白はどれも ASCII の数字だけなので、\s で読むと、全角の空白
 * (U+3000) やノーブレークスペース (U+00A0) を、構文の区切りとして飛ばしたり、文書の文字の空白として詰めたりしてしまう。
 * そのため、src では \s・\S を使わず (test/whitespaceRegex.test.ts が確かめる)、次のどれかの文字の組を、正規表現に直接書く。
 *
 *  - XML の空白 (XML 1.0 §2.3 の S): U+0020・U+0009・U+000D・U+000A。正規表現では [\t\n\r ]。
 *    XML の構文 (XSL-FO・SVG・MathML・draw.io・EPUB の XML) と、XML の属性の値の区切り (SVG の数の並びなど。SVG 2 §4.6 も同じ組)。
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

/** CSS の空白を前後から除く (String.prototype.trim は Unicode の空白も除くので、CSS の値には使わない) */
export function trimCss(s: string): string {
  return s.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
}

/** XML の空白を前後から除く */
export function trimXml(s: string): string {
  return s.replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
}
