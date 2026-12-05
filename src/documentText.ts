/**
 * documentText — 文書のバイト列を文字列にする (文字の符号化の判定)。コマンド (cli.ts)・画面 (main.ts)・公開 API が共に使う
 */

/**
 * 文書のバイト列を文字列にする。文字の符号化は、BOM (UTF-8・UTF-16)、XML 宣言の encoding (Shift_JIS・EUC-JP など)、
 * HTML の <meta charset> (または content="…; charset=…") の順に見て決める。どれも無ければ UTF-8。
 * 知らない符号化の名前は UTF-8 として読む (TextDecoder が復号できる符号化が使える)
 */
/**
 * 先頭 (head) の <meta> の要素のうち、charset (attr が 'charset') か content の charset= (attr が 'content') で書いた符号化の名前。
 * <meta から次の > までを 1 つずつ切り出して、その中だけを見る (<meta[^>]*?… の正規表現を文字列全体に当てると、<meta の繰り返しで手間が 2 乗に伸びる)
 */
function metaCharset(head: string, attr: 'charset' | 'content'): string | undefined {
  const lower = head.toLowerCase();
  for (let i = lower.indexOf('<meta'); i >= 0; i = lower.indexOf('<meta', i + 5)) {
    const end = lower.indexOf('>', i);
    const tag = head.slice(i + 5, end < 0 ? head.length : end);
    const m =
      attr === 'charset'
        ? /[\t\n\f\r ]charset[\t\n\f\r ]*=[\t\n\f\r ]*["']?[\t\n\f\r ]*([\w.:-]+)/i.exec(tag)
        : /[\t\n\f\r ]content[\t\n\f\r ]*=[\t\n\f\r ]*["'][^"']*?charset=[\t\n\f\r ]*([\w.:-]+)/i.exec(tag);
    if (m) return m[1];
    if (end < 0) break;
  }
  return undefined;
}

export function decodeDocumentText(bytes: Uint8Array): string {
  const utf8 = () => new TextDecoder('utf-8').decode(bytes);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return utf8();
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  // 先頭を ASCII として見て、宣言の符号化の名前を探す (名前は ASCII で書かれる)。
  // 見るのは先頭の 2048 バイトだけ (HTML §13.2.3.2 の prescan と同じ大きさ) なので、下の正規表現の手間は入力の大きさによらず上限がある
  const head = String.fromCharCode(...bytes.subarray(0, 2048));
  const label = (/^[\t\n\r ]*<\?xml[^>]*?[\t\n\r ]encoding[\t\n\r ]*=[\t\n\r ]*["']([\w.:-]+)["']/i.exec(head)?.[1] ?? metaCharset(head, 'charset')) || metaCharset(head, 'content');
  if (!label || /^utf-?8$/i.test(label)) return utf8();
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return utf8();
  }
}
