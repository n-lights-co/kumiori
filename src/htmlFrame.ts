/**
 * htmlFrame — 画面で HTML を読み、スタイルを確定させる (htmlImport の ① の部分。ブラウザ専用)。
 *
 *  - noFrame (既定の「CSS の解釈: Kumiori」): iframe を使わない。HTML は DOMParser で読み、計算値は自前のカスケード (cssCascade) で決める
 *    (ブラウザの配置 rect は無い。Node のコマンドと同じ)
 *  - noFrame でないとき (「CSS の解釈: ブラウザ」。比較用): 見えない iframe に読み込み、ブラウザの計算値と配置を使う
 *
 * どちらでも (CSS の集め方は htmlPrepare で共通):
 *  - スクリプトは実行しない (sandbox。<script> も取り除く。iframe に入れる前に、イベントハンドラーの属性・javascript: の URL も取り除く)
 *  - <link rel="stylesheet"> は、一緒に選んだ CSS ファイルの中身を <style> にして差し込む (ファイル名で突き合わせる)。
 *    参照されていない CSS ファイルは、利用者のスタイルシートとして文書の CSS の後に足す
 *  - 既定のスタイル: browser はブラウザの既定のまま、kumiori は本の組版向けの既定 (KUMIORI_BOOK_CSS) を作成者スタイルシート より前に入れる。
 *    ah はアンテナハウスと同じ CSS 2.1 の既定のスタイルシート (CSS21_DEFAULT_CSS) を入れる。
 *    browser-margin 以外は、印刷向けに body の余白を 0 にする (PRINT_UA_CSS。Vivliostyle・アンテナハウスと同じ)。
 *    browser-margin は、ブラウザの印刷・WeasyPrint と同じく 8px を残す
 *  - ブラウザ経由のとき、iframe の幅は本文の幅にする (百分率の幅などを、ページに合わせて確定させる。自前のカスケードでは viewport の幅)
 */
import type { StyleSource } from './htmlImport';
import type { ParsedCss } from './htmlPaged';
import { cascadeStyles, HTML_UA_CSS } from './cssCascade';
import { styleCascadeOptions } from './compat';
import { faceFileWeights } from './fontMapping';
import { documentMode, prepareHtml, type HtmlDefaults } from './htmlPrepare';
import type { Diagnostic } from './diagnostics';
import { rejoin, thisCall } from './callContext';
import { trimCss } from './whitespace';

export { KUMIORI_BOOK_CSS, PRINT_UA_CSS, CSS21_DEFAULT_CSS, type HtmlDefaults } from './htmlPrepare';

export interface LoadedHtml {
  doc: Document;
  styles: StyleSource;
  /** 文書の CSS の文字列 (既定のスタイル + <style> + 差し込んだ CSS ファイル)。@page を読むのに使う */
  css: string;
  /** 読んだ作成者スタイルシート (未対応・知らない CSS の宣言を数えるのに使う。cssUnsupported.ts) */
  authorSheet: ParsedCss;
  /** 用意の途中の警告 (深すぎる入れ子・多すぎる @import)。画面の警告の欄に出す */
  warnings: Diagnostic[];
  /** 使い終わったら iframe を消す */
  dispose(): void;
}

/** %xx を戻す。不正な % の並び (100%.css など) は、そのままにする */
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const basename = (s: string) => safeDecode(s.split(/[?#]/)[0].split('/').pop() ?? s).toLowerCase();

/** URL を値に取る属性 (HTML Standard の各要素の属性と、SVG 2 §16 (Linking) の href・xlink:href)。javascript: の URL を取り除く */
const URL_ATTRS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data', 'poster', 'background', 'cite', 'longdesc', 'lowsrc', 'dynsrc', 'ping', 'manifest', 'codebase', 'icon']);
/** SVG のアニメーションの、属性に入れる値を取る属性 (SVG Animations Level 2 の set・animate の to・from・by・values。href を javascript: の URL に変えうる) */
const ANIMATION_VALUE_ATTRS = new Set(['to', 'from', 'by', 'values']);
/** リンクの行き先を控える属性 (iframe に読み込んだ後に戻す。restoreLinkTargets) */
const JS_HREF_ATTR = 'data-kumiori-js-href';

/**
 * スクリプトの URL か。URL Standard §4.4 の URL の読み方は、前後の C0 制御文字と空白を除き、途中のタブ・改行を取り除いてから
 * scheme を読み、scheme は大文字・小文字を区別しない
 */
const isScriptUrl = (v: string) => /^(?:javascript|vbscript):/i.test(v.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, ''));

/**
 * 「CSS の解釈: ブラウザ」の iframe の srcdoc に入れる前に、文書から能動的な中身を取り除く (守りの重ね。iframe は allow-scripts を付けない
 * sandbox なので、もともと実行はされない)。取り除くもの:
 *  - イベントハンドラーの属性 (名前が on で始まる属性。HTML Standard §8.1.8.2 のイベントハンドラーのコンテンツ属性。SVG の要素も)
 *  - URL を取る属性の javascript:・vbscript: の URL (a・area の href は data-kumiori-js-href に控え、読み込んだ後に restoreLinkTargets で戻す。
 *    Kumiori の解釈と同じく、リンクを落とした警告 (link/action-dropped) を出すため)
 *  - SVG のアニメーション (set・animate) の、スクリプトの URL を入れる値 (to・from・by・values)
 *  - iframe の srcdoc (中の文書の文字列) と、meta の http-equiv="refresh" (行き先の URL を content に書く)
 * <script> は htmlPrepare で取り除いてある。組版に使う属性 (class・style・src の画像など) は残す
 */
export function stripActiveContent(doc: Document): void {
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    const tag = el.localName.toLowerCase();
    if (tag === 'meta' && trimCss(el.getAttribute('http-equiv') ?? '').toLowerCase() === 'refresh') {
      el.remove();
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc') el.removeAttribute(attr.name);
      else if ((URL_ATTRS.has(name) || (ANIMATION_VALUE_ATTRS.has(name) && (tag === 'set' || tag.startsWith('animate')))) && isScriptUrl(attr.value)) {
        if (name === 'href' && (tag === 'a' || tag === 'area')) el.setAttribute(JS_HREF_ATTR, attr.value);
        el.removeAttribute(attr.name);
      }
    }
  }
}

/**
 * iframe に読み込んだ文書で、stripActiveContent が控えた a・area の href を戻す (DOM の属性として書くだけで、HTML として読み直さない。
 * iframe はスクリプトを実行しないので、javascript: の URL も動かない)。Kumiori はこの href を読んで、リンクを落とした警告を出す
 */
export function restoreLinkTargets(doc: Document): void {
  for (const el of Array.from(doc.querySelectorAll(`[${JS_HREF_ATTR}]`))) {
    // コードの静的な解析 (CodeQL の js/xss-through-dom) は、文書の属性の文字列を href に書く所を、DOM の文字を HTML として読み直すと指摘するが、
    // 悪用できない: (1) setAttribute は属性の値として書くだけで、HTML として読み直さない。(2) この文書は sandbox="allow-same-origin" の iframe の中で、
    // allow-scripts が無いので、javascript: の URL は実行されない (HTML Standard §4.8.5・「Sandboxing」の sandboxed scripts browsing context flag)。
    // (3) iframe は画面の外 (left:-100000px) で visibility:hidden なので、利用者がリンクを押すことも無い。戻すのは、Kumiori がリンクの行き先を読んで警告を出すため
    el.setAttribute('href', el.getAttribute(JS_HREF_ATTR) ?? '');
    el.removeAttribute(JS_HREF_ATTR);
  }
}

/**
 * HTML の文字列と一緒に選んだファイル (CSS) から、スタイルを確定させた文書を作る。
 * pageCss: ページの大きさ・余白を読むための CSS (無ければ文書の CSS から読む)
 */
export async function loadHtml(
  html: string,
  files: File[],
  defaults: HtmlDefaults,
  defaultPage = { width: 210, height: 297, margin: 20 },
  opts: { noFrame?: boolean } = {},
): Promise<LoadedHtml> {
  const { doc: parsed, css, uaSheet, authorSheet, bodyWidthPx, pageWidthsPx, pageHeightsPx, pageHeightPx, warnings } = rejoin(thisCall(), await prepareHtml(html, files, defaults, defaultPage, (t) => new DOMParser().parseFromString(t, 'text/html')));
  // @font-face の書体のファイルは、一緒に選んだファイルの blob URL にする (iframe の中でも書体を読み、その字幅で flex・grid などを置かせる)
  const fontFiles = new Map(files.filter((f) => /\.(ttf|otf|woff2?)$/i.test(f.name)).map((f) => [f.name.toLowerCase(), f]));
  const fontUrls = new Map<string, string>();
  const fontUrl = (u: string) => {
    const name = basename(u);
    const f = fontFiles.get(name);
    if (!f) return undefined;
    if (!fontUrls.has(name)) fontUrls.set(name, URL.createObjectURL(f));
    return fontUrls.get(name);
  };
  // iframe に入れる CSS だけを置き換える (Kumiori が読む CSS は元のファイル名のまま。@font-face をファイル名で突き合わせる)
  const withFonts = (text: string) =>
    text.replace(/@font-face[\t\n\f\r ]*\{[^}]*\}/gi, (block) =>
      block.replace(/url\([\t\n\f\r ]*(["']?)([^"')]+)\1[\t\n\f\r ]*\)/gi, (m, _q: string, u: string) => {
        const url = fontUrl(u);
        return url ? `url("${url}")` : m;
      }),
    );
  if (!opts.noFrame) parsed.querySelectorAll('style').forEach((s) => (s.textContent = withFonts(s.textContent ?? '')));
  // 画像 (<img>) は、元のパスを data-kumiori-src に残し、iframe では一緒に選んだファイルの blob URL にする
  // (iframe の中で画像の大きさが決まり、max-width などが効いた大きさを読める。Kumiori の画像はファイル名で突き合わせる)
  const imageFiles = new Map(files.filter((f) => /\.(png|jpe?g|gif|svg|webp|bmp)$/i.test(f.name)).map((f) => [f.name.toLowerCase(), f]));
  parsed.querySelectorAll('img[src]').forEach((img) => {
    const src = img.getAttribute('src') ?? '';
    const f = imageFiles.get(basename(src));
    if (!f) return;
    img.setAttribute('data-kumiori-src', src);
    if (opts.noFrame) return;
    if (!fontUrls.has('img:' + f.name)) fontUrls.set('img:' + f.name, URL.createObjectURL(f));
    img.setAttribute('src', fontUrls.get('img:' + f.name)!);
  });

  // アンテナハウス互換の bolder・lighter は、@font-face の書体の太さで決める (記述子の無い face は、書体のファイルの太さ。compat.ts の ahCascadeOptions)
  const ahWeights = defaults === 'ah' ? rejoin(thisCall(), await faceFileWeights(css, files.filter((f) => /\.(ttf|otf|woff2?)$/i.test(f.name)))) : undefined;
  // iframe を使わない: 読んだ文書に、自前のカスケードの計算値 (vw・vh と根元の幅は、ページの領域の大きさ。名前付きのページを指定した箱から下の
  // 百分率の幅は、そのページの領域の幅で見積もる。Node のコマンド・API (api.ts) と同じ)
  if (opts.noFrame) {
    return {
      doc: parsed,
      styles: cascadeStyles(parsed, authorSheet, { uaCss: HTML_UA_CSS, uaExtraCss: uaSheet, quirksMode: documentMode(parsed), viewport: { width: Math.max(bodyWidthPx, 100), height: pageHeightPx }, pageWidths: pageWidthsPx, pageHeights: pageHeightsPx, ...styleCascadeOptions(defaults, css, ahWeights) }),
      css,
      authorSheet,
      warnings,
      dispose: () => {
        for (const u of fontUrls.values()) URL.revokeObjectURL(u);
      },
    };
  }
  // iframe は sandbox="allow-same-origin" だけで、allow-scripts を付けない。HTML Standard §4.8.5 (iframe 要素の sandbox 属性) と
  // 「Sandboxing」の節の sandboxed scripts browsing context flag により、srcdoc に入れた文書の中では、スクリプト・イベントハンドラーの属性
  // (on…)・javascript: の URL のどれも実行されない (allow-same-origin は、親から contentDocument を読んで計算値と配置を取るためだけに付ける)。
  // srcdoc の文字列は DOMParser で読んだ文書を直列化したもの (<script> は htmlPrepare で取り除いてある) で、入力は利用者が自分で選んだファイル。
  // 守りを重ねて、直列化の前に、イベントハンドラーの属性・javascript: の URL なども取り除く (stripActiveContent)
  stripActiveContent(parsed);
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.style.cssText = `position:absolute;left:-100000px;top:0;width:${Math.max(bodyWidthPx, 100)}px;height:${Math.round(pageHeightPx)}px;border:0;visibility:hidden`;
  document.body.append(frame);
  rejoin(thisCall(), await new Promise<void>((res) => {
    frame.onload = () => res();
    frame.srcdoc = '<!doctype html>' + parsed.documentElement.outerHTML;
  }));
  const doc = frame.contentDocument!;
  const win = frame.contentWindow!;
  restoreLinkTargets(doc);
  // 書体の読み込み (@font-face) を待つ
  rejoin(thisCall(), await doc.fonts?.ready);
  // 変換 (transform・translate・rotate・scale) は組版に影響しない (CSS Transforms 1 §3) が、getBoundingClientRect は変換した後の
  // 矩形を返す。変換の付いた要素は、変換の計算値を控えてから、何もしない変換 (translate(0)) に置き換えて測る
  // (何もしない変換でも、中の絶対配置の箱の基準になることは変わらない)。計算値は、控えた値で答える
  const TRANSFORM_PROPS = ['transform', 'transform-origin', 'transform-box', 'translate', 'rotate', 'scale'] as const;
  const transforms = new Map<Element, Record<string, string>>();
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    const cs = win.getComputedStyle(el);
    if (['transform', 'translate', 'rotate', 'scale'].every((p) => !cs.getPropertyValue(p) || cs.getPropertyValue(p) === 'none')) continue;
    transforms.set(el, Object.fromEntries(TRANSFORM_PROPS.map((p) => [p, cs.getPropertyValue(p)])));
  }
  for (const el of transforms.keys()) {
    const st = (el as HTMLElement).style;
    if (!st) continue;
    st.setProperty('transform', 'translate(0)', 'important');
    for (const p of ['translate', 'rotate', 'scale']) st.setProperty(p, 'none', 'important');
  }
  const styles: StyleSource = {
    style: (el, pseudo) => {
      const cs = win.getComputedStyle(el, pseudo);
      const kept = pseudo ? undefined : transforms.get(el);
      return kept ? { getPropertyValue: (p: string) => kept[p] ?? cs.getPropertyValue(p) } : cs;
    },
    rect: (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + win.scrollX, y: r.top + win.scrollY, width: r.width, height: r.height };
    },
    isAuto: (el, prop) => {
      // font-family は、計算値からは書いたかどうかが分からない (auto の値も無い) ので、答えない (呼ぶ側が、計算値を親と比べる)
      if (prop === 'font-family') return undefined;
      const map = (el as Element & { computedStyleMap?: () => { get(p: string): unknown } }).computedStyleMap?.();
      if (!map) return undefined;
      const v = map.get(prop) as { value?: unknown } | undefined;
      return typeof v?.value === 'string' ? v.value === 'auto' : false;
    },
  };
  return {
    doc,
    styles,
    css,
    authorSheet,
    warnings,
    dispose: () => {
      frame.remove();
      for (const u of fontUrls.values()) URL.revokeObjectURL(u);
    },
  };
}
