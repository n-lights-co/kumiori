/**
 * 互換モード (アンテナハウス互換など) の設定を 1 か所にまとめる。値は互換のプロファイルの表 (compatProfiles.ts) から取る。
 * 画面 (main.ts・htmlFrame.ts) と API・CLI (api.ts) は、どちらもここから設定を取り、同じ設定で組む
 */
import { fontFaceWeights, relativeWeightCss21, type CascadeOptions } from './cssCascade';
import { COMPAT_PROFILES, profileOptions, type CompatProfile, type CompatProfileId } from './compatProfiles';
import type { ParsedCss } from './htmlPaged';
import type { HtmlDefaults } from './htmlPrepare';
import type { HtmlImportOptions } from './htmlImport';
import type { LayoutOptions } from './layoutEngine';
import type { PdfRenderOptions } from './pdfRenderer';
import { loadHyphenator } from './hyphenation';
import { countryToRegion } from './languageTag';
import { rejoin, thisCall } from './callContext';
import { trimCss, trimXml } from './whitespace';

/** 文書の種類 (XSL-FO・HTML) */
export type DocKind = 'fo' | 'html';

/**
 * XSL-FO の既定値の流儀 (TypesetOptions.compat・ImportOptions.compat の値)。spec: XSL-FO 1.1 の初期値、antenna: アンテナハウス互換 (AH Formatter 向けに書かれた文書も組めるようにする)。
 * ah は antenna の別名 (HTML の既定のスタイル style: 'ah' と、拡張の名前 (axf:・-ah-) にそろえた名前)
 */
export type FoCompat = 'antenna' | 'ah' | 'spec';
/** compat に使える値 (公開 API・CLI の選択肢の検証に使う) */
export const FO_COMPATS: readonly FoCompat[] = ['spec', 'antenna', 'ah'];
/** HTML の既定のスタイル (TypesetOptions.style) に使える値 (公開 API・CLI の選択肢の検証に使う) */
export const HTML_STYLES: readonly HtmlDefaults[] = ['kumiori', 'browser', 'browser-margin', 'ah', 'vivliostyle', 'weasyprint'];

/**
 * compat の値がアンテナハウス互換か。XSL-FO の読み込み (Importer.spec) と組版・PDF の設定 (isAhCompat) は、どちらもこの 1 つの判定を使う
 * (以前は !== 'antenna' と !== 'spec' の 2 通りの判定があり、知らない値で読み込みと組版が別のモードになった。知らない値は公開 API の入口 (api.ts) で誤りにする)
 */
export function isAntennaCompat(compat: FoCompat | undefined): boolean {
  // 互換のプロファイルの表 (compatProfiles.ts) の fo-antenna・fo-spec の foAntenna
  return COMPAT_PROFILES[compat === 'antenna' || compat === 'ah' ? 'fo-antenna' : 'fo-spec'].foAntenna;
}

/**
 * アンテナハウス互換か: XSL-FO は compat が antenna のとき (compat を省けば互換モード。公開 API は入口で compat を既定の spec に補ってから呼ぶ)、
 * HTML は既定のスタイル (style) が ah のとき
 */
export function isAhCompat(kind: DocKind, mode: { compat?: FoCompat; style?: HtmlDefaults }): boolean {
  return kind === 'fo' ? mode.compat === undefined || isAntennaCompat(mode.compat) : mode.style === 'ah';
}

/**
 * 既定のスタイル (style) ごとの、自前のカスケード (cascadeStyles) の互換の設定 (API (api.ts) と画面 (htmlFrame.ts) で同じものを使う)。
 * 値は互換のプロファイルの表 (compatProfiles.ts) の cascade の欄。ah は ahCascadeOptions (bolder・lighter を書体の太さから決める関数を足す)
 */
export function styleCascadeOptions(style: HtmlDefaults, css: string | ParsedCss, faceWeights?: Map<string, number[]>): Partial<CascadeOptions> {
  if (style === 'ah') return ahCascadeOptions(css, faceWeights);
  return cascadeOf(style);
}

/** プロファイルの cascade の欄 (値のあるものだけ。ahRelativeWeight は関数を作る所で読む) */
function cascadeOf(id: CompatProfileId): Partial<CascadeOptions> {
  const { ahRelativeWeight: _rw, ...fields } = COMPAT_PROFILES[id].cascade;
  return profileOptions(fields);
}

/**
 * 自前のカスケード (cascadeStyles) のアンテナハウス互換の設定 (プロファイル ah の cascade の欄)。
 * 罫の太さの丸め無し・thin/medium/thick の太さ・アンテナハウスの線種・counter() の拡張・数の式の中の型の無い attr()・bolder/lighter を @font-face の太さから決める
 */
export function ahCascadeOptions(
  css: string | ParsedCss,
  faceWeights?: Map<string, number[]>,
): Pick<CascadeOptions, 'noBorderSnap' | 'borderKeywords' | 'ahBorderStyles' | 'ahCounterFlags' | 'ahAttrNumber' | 'ahPagedValues' | 'relativeWeight'> {
  return { ...(cascadeOf('ah') as Pick<CascadeOptions, 'noBorderSnap' | 'borderKeywords' | 'ahBorderStyles' | 'ahCounterFlags' | 'ahAttrNumber' | 'ahPagedValues'>), relativeWeight: ahRelativeWeight(faceWeights ?? fontFaceWeights(css)) };
}

/**
 * アンテナハウス互換: bolder・lighter を CSS 2.1 §15.6 のとおり、@font-face で定義した書体の太さから決める
 * (例: @font-face で Semibold (600) を定義した書体の th・b の太字は 600)。@font-face で定義していない書体は undefined (Fonts 4 の表)。
 * faces: ファミリー (小文字) ごとの face の太さ。font-weight の記述子の無い face は、書体のファイルの太さ (fontMapping.ts の faceFileWeights。
 * 書体の登録 (loadFontFaces の ahFaceWeight) と同じ太さ。見本の PDF: CSS-Print 第 4 版の、記述子なしで Regular・Bold・Heavy を並べた
 * source-han-sans の b・strong は Bold のファイルで組まれる)。ファイルを渡さないときは記述子の太さ (無ければ 400)
 */
function ahRelativeWeight(faces: Map<string, number[]>): (family: string, parentWeight: number, kind: 'bolder' | 'lighter') => number | undefined {
  return (family, pw, kind) => {
    const first = trimCss(family.split(',')[0]).replace(/^["']|["']$/g, '').toLowerCase();
    const ws = first ? faces.get(first) : undefined;
    return ws?.length ? relativeWeightCss21(ws, pw, kind) : undefined;
  };
}

/** HTML の読み込み (importHtml) の、既定のスタイルごとの互換の設定 (プロファイルの htmlImport の欄。値のあるものだけ) */
const htmlImportOf = (id: CompatProfileId): Readonly<Partial<HtmlImportOptions>> => Object.freeze(profileOptions(COMPAT_PROFILES[id].htmlImport));
/** HTML の読み込みのアンテナハウス互換の設定 (プロファイル ah) */
export const AH_HTML_IMPORT_OPTIONS = htmlImportOf('ah');
/** HTML の読み込みの、ブラウザの既定のスタイル (browser・browser-margin) の設定 */
export const BROWSER_HTML_IMPORT_OPTIONS = htmlImportOf('browser');
/** HTML の読み込みの、Vivliostyle の既定のスタイルの設定 */
export const VIVLIOSTYLE_HTML_IMPORT_OPTIONS = htmlImportOf('vivliostyle');
/** HTML の読み込みの、WeasyPrint の既定のスタイルの設定 */
export const WEASYPRINT_HTML_IMPORT_OPTIONS = htmlImportOf('weasyprint');
const KUMIORI_HTML_IMPORT_OPTIONS = htmlImportOf('kumiori');

/** 既定のスタイル (style) ごとの、HTML の読み込みの互換の設定 (画面 (main.ts) と API (api.ts) で同じものを使う) */
export function htmlImportCompatOptions(style: HtmlDefaults): Readonly<Partial<HtmlImportOptions>> {
  switch (style) {
    case 'ah':
      return AH_HTML_IMPORT_OPTIONS;
    case 'browser':
    case 'browser-margin':
      return BROWSER_HTML_IMPORT_OPTIONS;
    case 'vivliostyle':
      return VIVLIOSTYLE_HTML_IMPORT_OPTIONS;
    case 'weasyprint':
      return WEASYPRINT_HTML_IMPORT_OPTIONS;
    default:
      return KUMIORI_HTML_IMPORT_OPTIONS;
  }
}

/**
 * 組版と PDF の設定に使うプロファイル: アンテナハウス互換なら ah (HTML)・fo-antenna (XSL-FO)。そうでなければ、組版と PDF の切り替えは
 * どのプロファイルでも無いので、kumiori・fo-spec
 */
function layoutProfile(ah: boolean, kind: DocKind | undefined): CompatProfile {
  return COMPAT_PROFILES[kind === 'html' ? (ah ? 'ah' : 'kumiori') : ah ? 'fo-antenna' : 'fo-spec'];
}

/** 組版 (LayoutEngine) の互換の設定 (プロファイルの layout の欄) */
export function compatLayoutOptions(ah: boolean, kind?: 'fo' | 'html'): Pick<LayoutOptions, 'kernAh' | 'kanaKernAh' | 'lineFitToleranceAh' | 'fixedColumnBordersAh'> {
  return profileOptions(layoutProfile(ah, kind).layout);
}

/** PDF (renderPdf) の互換の設定 (プロファイルの pdf の欄) */
export function compatPdfOptions(kind: DocKind, ah: boolean): Pick<PdfRenderOptions, 'svgFontUniqueNames' | 'svgRootOverflowVisible' | 'svgMarkerOverflowVisible'> {
  return profileOptions(layoutProfile(ah, kind).pdf);
}

/** フォントの幅の照合をアンテナハウス互換にするか (FontManager.widthMatchAh。プロファイルの widthMatchAh) */
export function compatWidthMatch(kind: DocKind, ah: boolean): boolean {
  return layoutProfile(ah, kind).widthMatchAh;
}

/** XSL-FO の文書に出てくる言語 (xml:lang・language 属性。none は除く) */
export function foLanguages(text: string): string[] {
  const langs = new Set<string>();
  for (const m of text.matchAll(/(?:xml:lang|\blanguage)[\t\n\r ]*=[\t\n\r ]*["']([^"']+)["']/gi)) {
    const v = trimXml(m[1]);
    if (v && v.toLowerCase() !== 'none') langs.add(v);
  }
  return [...langs];
}

/**
 * 分綴 (hyphenate="true") を使う XSL-FO の文書なら、文書に出てくる言語の分綴の規則を先に読み込む (組版は同期で行うため)。
 * 言語の指定の無い所は英語 (en) で分綴するので、en は常に読み込む。対応していない言語は読み飛ばす
 */
export async function loadFoHyphenators(text: string): Promise<void> {
  if (!/hyphenate[\t\n\r ]*=[\t\n\r ]*["']true/.test(text)) return;
  const langs = ['en', ...foLanguages(text)];
  // country (XSL 1.1 §7.10.1) を足した言語 (language="en" country="GB" → en-GB) の規則も読み込む
  const countries = new Set<string>();
  // (取り込みと同じく、ISO 3166 の 3 字・3 桁の数字の符号は 2 字に直す)
  for (const m of text.matchAll(/\bcountry[\t\n\r ]*=[\t\n\r ]*["'][\t\n\r ]*([A-Za-z]{2,3}|\d{3})[\t\n\r ]*["']/g)) {
    const c = countryToRegion(m[1]);
    if (c) countries.add(c);
  }
  for (const l of langs) {
    rejoin(thisCall(), await loadHyphenator(l));
    if (!l.includes('-')) for (const c of countries) rejoin(thisCall(), await loadHyphenator(`${l}-${c}`));
  }
}

/**
 * FO の文字列から、フォントの宣言 (アンテナハウスの拡張 axf:font-face。fo:declarations の子) を拾い、同じ意味の CSS の @font-face の並びにする
 * (無ければ undefined)。製品の公開の説明 (ahf-ext.html の axf:font-face、2026-11-29 取得) のとおり、属性は src (必須)・font-family (必須)・
 * font-style・font-weight・font-stretch・unicode-range (初期値 all)・size-adjust で、値は CSS Fonts 4 の @font-face の記述子と同じ書き方。
 * src にはファイルの名前を url() 無しで書いてもよい。文書を読む前にフォントを登録するために、要素を文字列から拾う
 * (名前空間の接頭辞は axf と決め打ち。属性の値の文字参照と、XML の決まった実体参照は戻す)
 */
export function foFontFaceCss(text: string): string | undefined {
  if (!text.includes('axf:font-face')) return undefined;
  const unescape = (v: string) =>
    v.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e: string) => {
      const k = e.toLowerCase();
      if (k[0] === '#') return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[k]!;
    });
  const out: string[] = [];
  for (const m of text.matchAll(/<axf:font-face\b([^>]*?)\/?>/g)) {
    const attrs = new Map<string, string>();
    for (const a of m[1].matchAll(/([\w:-]+)[\t\n\r ]*=[\t\n\r ]*(?:"([^"]*)"|'([^']*)')/g)) attrs.set(a[1], unescape(a[2] ?? a[3] ?? ''));
    const familyAttr = attrs.get('font-family');
    const family = familyAttr === undefined ? undefined : trimXml(familyAttr);
    const srcAttr = attrs.get('src');
    let src = srcAttr === undefined ? undefined : trimXml(srcAttr);
    if (!family || !src) continue;
    // url()・local() の無いファイルの名前は url() に包む (製品の説明: <uri-specification> はファイルの名前でもよい)
    src = src
      .split(/,(?![^(]*\))/)
      .map((s) => trimCss(s))
      .map((s) => (/^(url|local)\(/i.test(s) ? s : `url(${JSON.stringify(s.replace(/[\t\n\r ]+format\(.*\)$/i, ''))})${(/[\t\n\r ]+(format\(.*\))$/i.exec(s) ?? [])[1] ? ' ' + /[\t\n\r ]+(format\(.*\))$/i.exec(s)![1] : ''}`))
      .join(', ');
    const decl = [`font-family: ${JSON.stringify(family.replace(/^["']|["']$/g, ''))}`, `src: ${src}`];
    for (const k of ['font-style', 'font-weight', 'font-stretch', 'size-adjust']) {
      const attr = attrs.get(k);
      const v = attr === undefined ? undefined : trimXml(attr);
      if (v) decl.push(`${k}: ${v}`);
    }
    const urAttr = attrs.get('unicode-range');
    const ur = urAttr === undefined ? undefined : trimXml(urAttr);
    if (ur && ur.toLowerCase() !== 'all') decl.push(`unicode-range: ${ur}`);
    out.push(`@font-face { ${decl.join('; ')} }`);
  }
  return out.length ? out.join('\n') : undefined;
}
