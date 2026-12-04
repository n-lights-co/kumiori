/**
 * fuzz-input — ファジングの入力 (仕事) から、組む文書と設定を作る所と、組んだときの誤りの分け方。
 * 子のプロセス (scripts/fuzz-worker.mjs) と、見つけた入力の試験 (test/fuzzSeeds.test.ts) が共に使う。
 *
 * 仕事 (job): { target, data, ext?, files? }
 *  - target: html・fo (文書そのもの)、css (決まった文書に style.css として当てる)、svg・drawio・image (決まった文書の img と背景の画像で読む。
 *    image は ext の拡張子)、mathml (決まった文書の段落に入れる)、font (決まった文書の @font-face で読む。ext は ttf・otf・woff2 など)
 *  - data: 字 (string)・バイト列 (Uint8Array)・{ b64 } (IPC で渡すバイト列)。files: [{ name, data }] (文書と一緒に渡すファイル)
 */

const bytes = (d) => (typeof d === 'string' || d instanceof Uint8Array ? d : Buffer.from(d.b64, 'base64'));
/** 決まった文書の本文 (和文・欧文・合字・絵文字・数字・太字と斜体・縦書き。いろいろな字形と組み方を引く) */
const BODY = '<h1>見出し Heading</h1><p>組版の試験 office fjord AVATAR 1234567890 ffi ½ 😀 ℃ ①</p><p style="font-weight:bold;font-style:italic">太字 bold italic</p><p style="writing-mode:vertical-rl;height:120px">縦書き「漢字」ー</p>';
const wrap = (body, head = '') => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>fuzz</title>${head}</head><body>${body}</body></html>`;

/** 仕事から、組む文書 (text) と設定 (options: kind・files) を作る */
export function fuzzInput(job) {
  const files = (job.files ?? []).map((f) => ({ name: f.name, data: bytes(f.data) }));
  switch (job.target) {
    case 'html':
      return { text: job.data, options: { kind: 'html', files } };
    case 'fo':
      return { text: job.data, options: { kind: 'fo', files } };
    case 'css':
      return { text: wrap(`${BODY}<table><tr><td>a</td><td>b</td></tr></table><ul><li>x</li></ul>`, '<link rel="stylesheet" href="style.css">'), options: { kind: 'html', files: [...files, { name: 'style.css', data: job.data }] } };
    case 'mathml':
      return { text: wrap(`<p>式 ${job.data} 終わり</p>`), options: { kind: 'html', files } };
    case 'svg':
    case 'drawio':
    case 'image': {
      const ext = job.target === 'image' ? job.ext : job.target;
      return { text: wrap(`<p>画像 <img src="in.${ext}" alt="x"> と <img src="in.${ext}" alt="y" style="width:100px;height:auto"></p><div style="background-image:url(in.${ext});height:40px"></div>`), options: { kind: 'html', files: [...files, { name: `in.${ext}`, data: bytes(job.data) }] } };
    }
    case 'font':
      return {
        text: wrap(`${BODY}<p style="font-variant-ligatures:common-ligatures;font-feature-settings:'liga','kern','palt'">ligatures ffl fi 縦横</p>`, `<style>@font-face { font-family: F; src: url(in.${job.ext}) } body { font-family: F, sans-serif }</style>`),
        options: { kind: 'html', files: [...files, { name: `in.${job.ext}`, data: bytes(job.data) }] },
      };
    default:
      throw new Error(`知らない入力の種類: ${job.target}`);
  }
}

/**
 * 組んだときの誤りを分ける ({ status, error })。isKumioriError はライブラリの関数。
 *  - rejected: Kumiori のエラー (入力・上限・フォント・PDF・設定)。入力を拒んだ (ふつうの結果)
 *  - stack: スタックが尽きた (Kumiori の上限のエラーに替えたもの (limit/nesting-depth) も)。既定の上限の内の入れ子は組めるはずなので、見つけたもの
 *  - exception: Kumiori のエラーでない例外と、中の誤り (internal/…)。見つけたもの
 */
export function classifyError(e, isKumioriError) {
  const error = { name: e?.name ?? typeof e, code: e?.code, message: String(e?.message ?? e).slice(0, 2000), stack: String(e?.stack ?? '').slice(0, 4000) };
  if (isKumioriError(e)) {
    // スタックが尽きたことを、上限のエラーに替えたもの (src/limits.ts の stackExhaustedError)
    if (e.code === 'limit/nesting-depth' && /stack|スタック/.test(e.message)) return { status: 'stack', error };
    if (/^internal\//.test(e.code ?? '')) return { status: 'exception', error };
    return { status: 'rejected', error };
  }
  if (e instanceof RangeError && /call stack/i.test(e.message)) return { status: 'stack', error };
  return { status: 'exception', error };
}
