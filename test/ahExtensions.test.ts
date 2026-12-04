/**
 * アンテナハウスの拡張 (axf:・-ah-) のうち、AH Formatter との差の調べ (design/ah-formatter-gaps.md) で足したものの読み込み。
 * 拡張の中身は、製品の公開の説明 (AH Formatter のオンラインマニュアル) に合わせる。接頭辞の付いた拡張なので、どのモードでも読む
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';
import type { Area, AreaTree, LBlock, LInline, LRuby } from '../src/types';
import { DEFAULT_FONTS, childrenOf, typeset, typesetHtml } from '../src/index';
import { defaultFontBuffer, ensureFonts, loadCachedFont } from './helpers';
import { foFontFaceCss } from '../src/compat';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);
/** HTML を組んで、1 ページ目の字を行 (y) ごとにつないだ文字列の並び */
const htmlLines = async (body: string, css = '', opts = {}) => {
  const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>t</title><style>@page { size: 200pt 300pt; margin: 20pt } body { margin: 0; font-size: 10pt } p { margin: 0 } ${css}</style></head><body>${body}</body></html>`;
  const tree: AreaTree = (await typesetHtml(html, { loadFont: loadCachedFont, ...opts })).areaTree;
  const rows = new Map<number, Array<{ x: number; t: string }>>();
  const rec = (a: Area, ox: number, oy: number) => {
    const x = ox + (a.x ?? 0);
    const y = oy + (a.y ?? 0);
    const b = a as unknown as { text?: string; padding?: { left: number; top: number }; border?: { left?: { width: number }; top?: { width: number } } };
    if (a.type === 'glyph') {
      const k = Math.round(y);
      rows.set(k, [...(rows.get(k) ?? []), { x, t: b.text ?? '' }]);
    }
    for (const c of childrenOf(a)) rec(c as Area, x + (b.border?.left?.width ?? 0) + (b.padding?.left ?? 0), y + (b.border?.top?.width ?? 0) + (b.padding?.top ?? 0));
  };
  rec(tree.sheets[0].page as unknown as Area, 0, 0);
  return [...rows.entries()].sort((p, q) => p[0] - q[0]).map(([, g]) => g.sort((p, q) => p.x - q.x).map((x) => x.t).join(''))
    // 余白の箱のページ番号は除く
    .filter((t) => !/^\d+$/.test(t));
};

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions"';
const fo = (body: string, flowAttrs = '') =>
  `<?xml version="1.0"?><fo:root ${NS} xml:lang="ja"><fo:layout-master-set>` +
  `<fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master>` +
  `</fo:layout-master-set><fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body" font-size="10pt" ${flowAttrs}>${body}</fo:flow></fo:page-sequence></fo:root>`;
/** 木の中のノードを、前から順に集める */
const collect = <T>(n: unknown, pred: (x: { type?: string }) => boolean, out: T[] = []): T[] => {
  if (typeof n !== 'object' || n === null) return out;
  if (pred(n as { type?: string })) out.push(n as T);
  for (const c of ((n as { children?: unknown[] }).children ?? [])) collect(c, pred, out);
  return out;
};
const firstBlock = (xml: string, opts = {}) => {
  const im = importXslFo(xml, parse, opts);
  return { im, block: im.document.sequences[0].flow.children[0] as LBlock };
};
const rubies = (n: unknown) => collect<LRuby>(n, (x) => x.type === 'ruby');

describe('axf:ruby (ルビの要素)', () => {
  it('組が 1 つならグループルビ、2 つ以上なら熟語ルビ (同じ番号の組)。どのモードでも読み、要素を未対応として数えない', () => {
    for (const compat of [undefined, 'antenna'] as const) {
      const { im, block } = firstBlock(
        fo(
          '<fo:block><axf:ruby><axf:ruby-base>紫陽花</axf:ruby-base><axf:ruby-text>あじさい</axf:ruby-text></axf:ruby>と' +
            '<axf:ruby><axf:ruby-base>凝</axf:ruby-base><axf:ruby-text>ぎょう</axf:ruby-text><axf:ruby-base>視</axf:ruby-base><axf:ruby-text>し</axf:ruby-text></axf:ruby></fo:block>',
        ),
        compat ? { compat } : {},
      );
      const rs = rubies(block);
      expect(rs.map((r) => [r.baseText, r.rubyText])).toEqual([
        ['紫陽花', 'あじさい'],
        ['凝', 'ぎょう'],
        ['視', 'し'],
      ]);
      expect(rs[0].jukugo).toBeUndefined();
      expect(rs[1].jukugo).toBeDefined();
      expect(rs[2].jukugo).toBe(rs[1].jukugo);
      expect(im.report.counts.rubies).toBe(3);
      expect(Object.keys(im.report.unsupported).filter((k) => k.includes('ruby'))).toEqual([]);
    }
  });

  it('axf:ruby-position (祖先から継承)・axf:ruby-font-size (比・長さ)・axf:ruby-color・axf:ruby-align を読む', () => {
    const { im, block } = firstBlock(
      fo(
        '<fo:block axf:ruby-position="after" axf:ruby-color="#ff0000">' +
          '<axf:ruby axf:ruby-font-size="0.4" axf:ruby-align="space-between"><axf:ruby-base>漢字</axf:ruby-base><axf:ruby-text>かんじ</axf:ruby-text></axf:ruby>' +
          '<axf:ruby axf:ruby-position="over" axf:ruby-font-size="6pt" axf:ruby-align="start"><axf:ruby-base>上</axf:ruby-base><axf:ruby-text>うえ</axf:ruby-text></axf:ruby>' +
          '</fo:block>',
      ),
    );
    const [a, b] = rubies(block);
    expect(a).toMatchObject({ rubyPosition: 'under', rubyScale: 0.4, rubyAlign: 'space-between' });
    expect(a.rubyColor).toBeTruthy();
    expect(b.rubyPosition).toBeUndefined();
    expect(b.rubyScale).toBeCloseTo(0.6);
    expect(b.rubyAlign).toBe('start');
    // 内側の値で上書きされた祖先の axf:ruby-position も、読まなかった属性として数えない
    expect(Object.keys(im.report.unsupported).filter((k) => k.includes('ruby'))).toEqual([]);
  });

  it('親文字の中の axf:ruby は両側のルビ (外の注釈を 2 段目に)。受けられない値・ほかの axf:ruby-* は未対応として数える', () => {
    const { im, block } = firstBlock(
      fo(
        '<fo:block><axf:ruby axf:ruby-position="after" axf:ruby-offset="1pt"><axf:ruby-base><axf:ruby axf:ruby-position="before"><axf:ruby-base>東南</axf:ruby-base><axf:ruby-text>とうなん</axf:ruby-text></axf:ruby></axf:ruby-base><axf:ruby-text>たつみ</axf:ruby-text></axf:ruby>' +
          '<axf:ruby axf:ruby-align="end"><axf:ruby-base>字</axf:ruby-base><axf:ruby-text>じ</axf:ruby-text></axf:ruby></fo:block>',
      ),
    );
    const [r, e] = rubies(block);
    expect(r).toMatchObject({ baseText: '東南', rubyText: 'とうなん', rubyTextUnder: 'たつみ' });
    expect(r.rubySameSide).toBeUndefined();
    expect(e.rubyAlign).toBeUndefined();
    expect(im.report.unsupported['axf:ruby-offset']).toBe(1);
    expect(im.report.unsupported['axf:ruby-align="end"']).toBe(1);
  });

  it('前にルビの大きさの違うルビがある行の両側のルビも、上のルビを祖先の axf:ruby-color で描く (PNG)', async () => {
    // 同じ行の前に axf:ruby-font-size の違うルビ (下の側) があると、後ろの両側のルビの上の注釈の色が描かれないことがないかを、
    // PNG の画素で確かめる (上の注釈「とうなん」は、親文字の上の帯にある)
    const xml =
      '<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions" xml:lang="ja">' +
      '<fo:layout-master-set><fo:simple-page-master master-name="m" page-width="120mm" page-height="30mm" margin="5mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>' +
      '<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body" font-size="16pt">' +
      '<fo:block axf:ruby-position="after" axf:ruby-color="#ff0000">下<axf:ruby axf:ruby-font-size="0.4"><axf:ruby-base>漢字</axf:ruby-base><axf:ruby-text>かんじ</axf:ruby-text></axf:ruby>と両側' +
      '<axf:ruby axf:ruby-position="after"><axf:ruby-base><axf:ruby axf:ruby-position="before"><axf:ruby-base>東南</axf:ruby-base><axf:ruby-text>とうなん</axf:ruby-text></axf:ruby></axf:ruby-base><axf:ruby-text>たつみ</axf:ruby-text></axf:ruby></fo:block>' +
      '</fo:flow></fo:page-sequence></fo:root>';
    const r = await typeset(xml, { loadFont: loadCachedFont });
    // 上の注釈の字の位置 (エリアツリーの「とうなん」の字) の帯の中に、赤い画素がある
    const glyphs: Area[] = [];
    const walk = (a: Area) => {
      if (a.type === 'glyph' && /[とうなん]/.test((a as Area & { text: string }).text)) glyphs.push(a);
      for (const c of childrenOf(a)) walk(c);
    };
    for (const s of r.areaTree.sheets) walk(s as unknown as Area);
    expect(glyphs.length).toBeGreaterThan(0);
    const { PNG } = await import('pngjs');
    const dpi = 144;
    const png = PNG.sync.read(Buffer.from(await r.renderPageToPng(0, { dpi })));
    const k = dpi / 72;
    const top = Math.min(...glyphs.map((g) => g.y));
    const bottom = Math.max(...glyphs.map((g) => g.y + g.height));
    let red = 0;
    for (let y = Math.floor(top * k); y < Math.ceil(bottom * k); y++)
      for (let x = 0; x < png.width; x++) {
        const i = (y * png.width + x) * 4;
        if (png.data[i] > 150 && png.data[i + 1] < 100 && png.data[i + 2] < 100) red++;
      }
    expect(red).toBeGreaterThan(20);
  });

  it('axf:ruby の字の書式は、ルビを包む行内の要素に当たる', () => {
    const { block } = firstBlock(fo('<fo:block><axf:ruby color="#0000ff"><axf:ruby-base>字</axf:ruby-base><axf:ruby-text>じ</axf:ruby-text></axf:ruby></fo:block>'));
    const inl = collect<LInline>(block, (x) => x.type === 'inline').find((x) => x.children.some((c) => typeof c !== 'string' && c.type === 'ruby'));
    expect(inl?.color).toBeTruthy();
  });
});

describe('圏点・縦中横・文字の向き (axf:text-emphasis-*・axf:text-combine-horizontal・axf:text-orientation)', () => {
  const vert = (body: string) => fo(`<fo:block-container writing-mode="tb-rl" height="50mm" width="50mm">${body}</fo:block-container>`);
  it('圏点は字ごとのルビ。初期値は空白だけを除き、after は 2 段目の側。色・大きさを読む。継承される', () => {
    const { im, block } = firstBlock(
      fo('<fo:block axf:text-emphasis-position="after" axf:text-emphasis-color="#ff0000" axf:text-emphasis-font-size="0.4"><fo:inline axf:text-emphasis-style="open circle">字 、x</fo:inline><fo:inline axf:text-emphasis-style="none">無</fo:inline></fo:block>'),
    );
    const rs = rubies(block);
    expect(rs.map((r) => r.baseText)).toEqual(['字', '、', 'x']);
    expect(rs[0]).toMatchObject({ rubyText: '', rubyTextUnder: '○', rubyScale: 0.4 });
    expect(rs[0].rubyColorUnder).toBeTruthy();
    expect(Object.keys(im.report.unsupported).filter((k) => k.includes('emphasis'))).toEqual([]);
  });
  it('形を書かなければ横書きは circle、縦書きは sesame。skip の punctuation・symbols で約物と記号を除く', () => {
    const h = rubies(firstBlock(fo('<fo:block axf:text-emphasis-style="filled" axf:text-emphasis-skip="spaces punctuation symbols">字、+</fo:block>')).block);
    expect(h.map((r) => [r.baseText, r.rubyText])).toEqual([['字', '●']]);
    const v = rubies(firstBlock(vert('<fo:block axf:text-emphasis-style="filled">字</fo:block>')).block);
    expect(v[0].rubyText).toBe('﹅');
  });
  it('digits N は縦書きの N 字以下の数字の続きを縦中横にし、all は字だけの要素の全体を縦中横にする', () => {
    const { block } = firstBlock(vert('<fo:block axf:text-combine-horizontal="digits 2">平成12年の123件<fo:inline axf:text-combine-horizontal="all">!?</fo:inline></fo:block>'));
    const t = collect<{ text: string }>(block, (x) => x.type === 'tate-chu-yoko').map((x) => x.text);
    expect(t).toEqual(['12', '!?']);
    // 横書きでは縦中横にしない
    const h = collect(firstBlock(fo('<fo:block axf:text-combine-horizontal="digits 2">12</fo:block>')).block, (x) => x.type === 'tate-chu-yoko');
    expect(h).toEqual([]);
  });
  it('axf:text-orientation の upright・sideways を字の向きにし、none・auto は mixed', () => {
    const { block } = firstBlock(vert('<fo:block axf:text-orientation="upright">A<fo:inline axf:text-orientation="auto">B</fo:inline><fo:inline axf:text-orientation="sideways-rl">C</fo:inline></fo:block>'));
    const b = collect<LBlock>(block, (x) => x.type === 'block')[0];
    expect(b.textOrientation).toBe('upright');
    const inl = collect<LInline>(b, (x) => x.type === 'inline');
    expect(inl.map((x) => x.textOrientation)).toEqual(['mixed', 'sideways']);
  });
});

describe('禁則の文字を足す・外す (axf:append-* ・axf:except-*)', () => {
  it('4 つの名前を読み、空白を除いて字の並びにする。どのモードでも読む', () => {
    const { im, block } = firstBlock(
      fo('<fo:block axf:append-non-starter-characters="さ し" axf:except-non-starter-characters="。" axf:append-non-end-of-line-characters="＄" axf:except-non-end-of-line-characters="（">字</fo:block>'),
    );
    expect(block.kinsoku).toEqual({ noStart: 'さし', allowStart: '。', noEnd: '＄', allowEnd: '（' });
    expect(Object.keys(im.report.unsupported)).toEqual([]);
  });
});

describe('CSS の -ah- の禁則の文字 (-ah-append-non-starter-characters など)', () => {
  it('足した行頭禁則の字・外した字で、行の分かれ目が変わる (どのスタイルでも読む)', async () => {
    const css = 'p { width: 100pt; line-break: strict }';
    expect(await htmlLines('<p>あいうえおかきくけさしすせそ</p>', css)).toEqual(['あいうえおかきくけ', 'さしすせそ']);
    expect(await htmlLines('<p style="-ah-append-non-starter-characters: \'さ\'">あいうえおかきくけさしすせそ</p>', css)).toEqual(['あいうえおかきく', 'けさしすせそ']);
    // 外した字は継承される (div に書いて p に効く)。strict では行頭に置かない長音記号を、行頭に置いてよい字にする
    expect(await htmlLines('<p>あいうえおかきくけーこさ</p>', css)).toEqual(['あいうえおかきく', 'けーこさ']);
    expect(await htmlLines('<div style="-ah-except-non-starter-characters: ー"><p>あいうえおかきくけーこさ</p></div>', css)).toEqual(['あいうえおかきくけ', 'ーこさ']);
  });
});

describe('ハイフネーションの例外の語と細かい指定', () => {
  it('例外の表: ハイフンの所だけで分け、ハイフンの無い語は分けない。言語は後ろの部分タグを外して探し、3 字の符号も読む', async () => {
    const { hyphenationExceptionTable, withHyphenationExceptions } = await import('../src/hyphenation');
    const base = () => [0, 1, 2];
    const t = hyphenationExceptionTable({ en: ['ta-ble', 'present'] }, { deu: ['Ab-sen-der'] });
    const h = withHyphenationExceptions(base, t);
    expect(h('table', 'en-GB')).toEqual([1]);
    expect(h('Table', 'en')).toEqual([1]);
    expect(h('present', 'en-US')).toEqual([]);
    expect(h('other', 'en')).toEqual([0, 1, 2]);
    expect(h('absender', 'de')).toEqual([1, 4]);
    // 同じ表の中身なら同じ関数 (組版の覚えが当たる)
    expect(withHyphenationExceptions(base, hyphenationExceptionTable({ en: ['ta-ble', 'present'] }, { deu: ['Ab-sen-der'] }))).toBe(h);
    expect(withHyphenationExceptions(base, undefined)).toBe(base);
  });
  it('axf:hyphenation-info の exceptions の語を文書に読み、hyphen の要素も分け目にする', () => {
    const xml = fo('<fo:block>x</fo:block>').replace(
      '<fo:page-sequence',
      '<fo:declarations><axf:hyphenation-info language="eng" xmlns:axh="http://www.antennahouse.com/names/XSL/Hyphenations"><axh:exceptions> ta-ble pre<axh:hyphen/>sent\n</axh:exceptions></axf:hyphenation-info></fo:declarations><fo:page-sequence',
    );
    const im = importXslFo(xml, parse);
    expect(im.document.hyphenationExceptions).toEqual({ eng: ['ta-ble', 'pre-sent'] });
    expect(Object.keys(im.report.unsupported)).toEqual([]);
  });
  it('axf:hyphenation-zone・-minimum-character-count・axf:hyphenate-caps-word・-hyphenated-word を分綴の制限にする', () => {
    const { block } = firstBlock(fo('<fo:block hyphenate="true" axf:hyphenation-zone="10pt" axf:hyphenation-minimum-character-count="3" axf:hyphenate-caps-word="false-all" axf:hyphenate-hyphenated-word="false">x</fo:block>'));
    expect(block.hyphenLimits).toMatchObject({ zone: 10, minWord: 3, noCapsWords: 'capitalized', noHyphenatedWords: true });
    const p = firstBlock(fo('<fo:block axf:hyphenation-zone="20%" axf:hyphenate-caps-word="false">x</fo:block>')).block;
    expect(p.hyphenLimits).toMatchObject({ zoneRatio: 0.2, noCapsWords: 'all-caps' });
  });
  it('大文字の語・ハイフンでつないだ語を分けない (組版)', async () => {
    const { markHyphenation } = await import('../src/inlineLayout');
    const atom = (ch: string, st: object) => ({ kind: 'glyph', g: {}, first: ch, last: ch, text: ch, st: { hyphenate: true, language: 'en', ...st } }) as never;
    const words = (s: string, st: object) => [...s].map((c) => atom(c, st));
    const run = (s: string, st: object) => {
      const atoms = words(s, st) as Array<{ hyphen?: unknown }>;
      markHyphenation(atoms as never, () => [2], { glyph: () => ({ advance: 5, ch: '-' }) } as never, 'horizontal-tb');
      return atoms.some((a) => a.hyphen);
    };
    expect(run('Capital', {})).toBe(true);
    expect(run('Capital', { hyphenLimits: { noCapsWords: 'capitalized' } })).toBe(false);
    expect(run('Capital', { hyphenLimits: { noCapsWords: 'all-caps' } })).toBe(true);
    expect(run('CAPITAL', { hyphenLimits: { noCapsWords: 'all-caps' } })).toBe(false);
    expect(run('well-formed', {})).toBe(true);
    expect(run('well-formed', { hyphenLimits: { noHyphenatedWords: true } })).toBe(false);
  });
});

describe('TypesetOptions.hyphenationExceptions (組版まで)', () => {
  it('ハイフンの無い例外の語は分けず、ハイフンを入れた語はその所で分ける', async () => {
    const body = '<p lang="en">aaaa bbbb representation</p>';
    const css = 'p { width: 80pt; hyphens: auto; text-align: left }';
    const plain = await htmlLines(body, css);
    expect(plain.some((l) => /-$/.test(l))).toBe(true);
    const none = await htmlLines(body, css, { hyphenationExceptions: { en: ['representation'] } });
    expect(none.some((l) => /-$/.test(l))).toBe(false);
    const forced = await htmlLines(body, css, { hyphenationExceptions: { en: ['re-presentation'] } });
    expect(forced.some((l) => /^.*re-$/.test(l))).toBe(true);
  });
  it('形の違う値はオプションのエラー', async () => {
    await expect(typesetHtml('<p>x</p>', { loadFont: loadCachedFont, hyphenationExceptions: { en: 'ta-ble' } as never })).rejects.toThrow(/hyphenationExceptions/);
  });
});

/** 組んだ結果の 1 ページ目の字のフォントの名前 (fontId の @ の前) */
const fontsOf = (tree: AreaTree) => {
  const out: string[] = [];
  const rec = (a: Area) => {
    if (a.type === 'glyph') out.push(((a as unknown as { fontId?: string }).fontId ?? '').replace(/@.*$/, ''));
    for (const c of childrenOf(a)) rec(c as Area);
  };
  rec(tree.sheets[0].page as unknown as Area);
  return out;
};

describe('フォント名の置き換え表 (TypesetOptions.fontAliases) と axf:font-face', () => {
  it('置き換えた名前でフォントを選ぶ (大文字・小文字・空白は問わない)。形の違う値はオプションのエラー', async () => {
    const html = '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body><p style="font-family: \'MS  Gothic\'">A</p></body></html>';
    const plain = fontsOf((await typesetHtml(html, { loadFont: loadCachedFont })).areaTree);
    const mapped = fontsOf((await typesetHtml(html, { loadFont: loadCachedFont, fontAliases: { 'ms gothic': 'Tinos' } })).areaTree);
    expect(plain.some((f) => /Tinos/.test(f))).toBe(true); // 欧文の既定は明朝系 (Tinos)
    expect(mapped.every((f) => /Tinos/.test(f))).toBe(true);
    const sans = fontsOf((await typesetHtml(html, { loadFont: loadCachedFont, fontAliases: { 'MS Gothic': 'sans-serif' } })).areaTree);
    expect(sans.some((f) => /Arimo/.test(f))).toBe(true);
    await expect(typesetHtml(html, { loadFont: loadCachedFont, fontAliases: { a: 1 } as never })).rejects.toThrow(/fontAliases/);
  });
  it('foFontFaceCss: 属性を @font-face の記述子にし、url() の無いファイル名を包み、unicode-range の all は書かない', () => {
    const css = foFontFaceCss('<fo:declarations><axf:font-face src="fonts/My.ttf" font-family="My &amp; Face" font-weight="bold" unicode-range="all"/><axf:font-face src="url(\'a.woff\') format(woff)" font-family="B" unicode-range="U+0041-005A"/></fo:declarations>');
    expect(css).toBe('@font-face { font-family: "My & Face"; src: url("fonts/My.ttf"); font-weight: bold }\n@font-face { font-family: "B"; src: url(\'a.woff\') format(woff); unicode-range: U+0041-005A }');
    expect(foFontFaceCss('<fo:root/>')).toBeUndefined();
  });
  it('axf:font-face で宣言したフォントを、files から読み込んで font-family の名前で使う', async () => {
    const xml = fo('<fo:block font-family="MyFace">AB</fo:block>').replace('<fo:page-sequence', '<fo:declarations><axf:font-face src="Arimo-Regular.ttf" font-family="MyFace"/></fo:declarations><fo:page-sequence');
    const r = await typeset(xml, { loadFont: loadCachedFont, files: [{ name: 'Arimo-Regular.ttf', data: await defaultFontBuffer('Arimo-Regular.ttf') }] });
    expect(fontsOf(r.areaTree).every((f) => /MyFace/.test(f))).toBe(true);
    expect(r.warnings.filter((w) => /font-face/.test(w))).toEqual([]);
    const miss = await typeset(xml, { loadFont: loadCachedFont });
    expect(miss.diagnostics.some((d) => d.code === 'font/face-not-found')).toBe(true);
  });
});

describe('縁取り (axf:text-stroke・-webkit-text-stroke) と、FO の飾り線の見た目 (axf:text-line-*)', () => {
  it('FO: 一括の名前と個別の名前を読み、継承する。幅 0・透明は線なし', () => {
    const { im, block } = firstBlock(fo('<fo:block axf:text-stroke="1pt #ff0000"><fo:inline axf:text-stroke-color="#0000ff">a</fo:inline><fo:inline axf:text-stroke-width="0pt">b</fo:inline></fo:block>'));
    expect(block.textStroke).toEqual({ width: 1, color: expect.any(String) });
    const [a, b] = collect<LInline>(block, (x) => x.type === 'inline');
    expect(a.textStroke).toMatchObject({ width: 1 });
    expect(a.textStroke!.color).not.toBe(block.textStroke!.color);
    expect(b.textStroke).toBeNull();
    expect(Object.keys(im.report.unsupported)).toEqual([]);
  });
  it('FO: text-decoration を書いた要素の線に、色・線種 (wave は wavy)・太さ・縦書きの側を当てる', () => {
    const { block } = firstBlock(fo('<fo:block axf:vertical-underline-side="right"><fo:inline text-decoration="underline line-through" axf:text-line-color="#0000ff" axf:text-line-style="wave" axf:text-line-width="2pt">x</fo:inline></fo:block>'));
    const d = collect<LInline>(block, (x) => x.type === 'inline')[0].textDecoration!;
    expect(d.styles).toEqual({ underline: 'wavy', lineThrough: 'wavy' });
    expect(d.thickness).toEqual({ underline: 2, lineThrough: 2 });
    expect(d.colors?.underline).toBeTruthy();
    expect(d.underlinePosition).toEqual({ side: 'right' });
  });
  it('HTML: style 属性に大文字で書いたプロパティ名の縁取りも読む (CSS のプロパティ名は大文字と小文字を区別しない)', async () => {
    const r = await typesetHtml('<!DOCTYPE html><html lang="en"><head><title>t</title></head><body><p style="-WEBKIT-TEXT-STROKE: 1pt red">AB</p></body></html>', { loadFont: loadCachedFont });
    const strokes: Array<number | undefined> = [];
    const rec = (a: Area) => {
      if (a.type === 'glyph') strokes.push((a as unknown as { textStroke?: { width: number } }).textStroke?.width);
      for (const c of childrenOf(a)) rec(c as Area);
    };
    rec(r.areaTree.sheets[0].page as unknown as Area);
    expect(strokes.slice(0, 2)).toEqual([1, 1]);
  });
  it('HTML: -webkit-text-stroke と -ah-text-stroke-* を読み、PDF は文字の描画のモード 2 (塗りと輪郭) で描く', async () => {
    const html = '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body><p style="-webkit-text-stroke: 1pt red; color: white">AB</p><p style="-ah-text-stroke-width: 2pt; -ah-text-stroke-color: blue">C</p></body></html>';
    const r = await typesetHtml(html, { loadFont: loadCachedFont });
    const strokes: Array<{ width: number; color: string } | undefined> = [];
    const rec = (a: Area) => {
      if (a.type === 'glyph') strokes.push((a as unknown as { textStroke?: { width: number; color: string } }).textStroke);
      for (const c of childrenOf(a)) rec(c as Area);
    };
    rec(r.areaTree.sheets[0].page as unknown as Area);
    // (後ろはページの余白の箱のページ番号)
    expect(strokes.slice(0, 3).map((x) => x?.width)).toEqual([1, 1, 2]);
    // ページの中身のストリームを展開して、文字の描画のモード 2 と線の幅を探す
    const { inflateSync } = await import('node:zlib');
    const bytes = Buffer.from(await r.toPdf());
    const text = bytes.toString('latin1');
    const ops: string[] = [];
    for (const m of text.matchAll(/stream\r?\n/g)) {
      const start = m.index! + m[0].length;
      const end = text.indexOf('endstream', start);
      try {
        ops.push(inflateSync(bytes.subarray(start, end)).toString('latin1'));
      } catch {
        /* 圧縮していないストリーム */
      }
    }
    const all = ops.join('\n');
    expect(all).toMatch(/\b2 Tr\b/);
    expect(all).toMatch(/\b2 w\b/);
  });
});

describe('トンボ・塗り足しの辺ごとの指定 (axf:bleed-top・axf:crop-offset-top・axf:printer-marks-line-*)', () => {
  const MM = 72 / 25.4;
  const withMaster = (attrs: string) =>
    fo('<fo:block>x</fo:block>').replace('margin="10mm"', `margin="10mm" axf:printer-marks="crop cross" ${attrs}`);
  it('辺ごとの塗り足しで塗り足しの箱を作り、辺ごとの crop-offset で紙の大きさを決める。線の色・長さを読む', async () => {
    const r = await typeset(withMaster('axf:bleed="3mm" axf:bleed-left="0mm" axf:crop-offset="20mm" axf:crop-offset-right="30mm" axf:printer-marks-line-color="#ff0000" axf:printer-marks-line-length="5mm" axf:printer-marks-zero-margin="2mm" axf:crop-area-visibility="visible"'), { loadFont: loadCachedFont });
    const s = r.areaTree.sheets[0];
    expect(s.bleedSides).toEqual({ top: 3 * MM, right: 3 * MM, bottom: 3 * MM, left: 0 });
    expect(s.trimBox.x).toBeCloseTo(20 * MM, 3);
    expect(s.bleedBox.x).toBeCloseTo(20 * MM, 3);
    expect(s.bleedBox.width).toBeCloseTo(s.trimBox.width + 3 * MM, 3);
    // 紙の幅 = 左の crop-offset + 仕上がり + 右の crop-offset
    expect(s.width).toBeCloseTo(20 * MM + s.trimBox.width + 30 * MM, 3);
    expect(s.trimMarkColor).toBeTruthy();
    expect(s.trimMarkLength).toBeCloseTo(5 * MM, 3);
    expect(s.trimMarkZeroMargin).toBeCloseTo(2 * MM, 3);
    expect(s.cropAreaVisible).toBe(true);
    const { trimMarkLines } = await import('../src/paint');
    const lines = trimMarkLines(s);
    // 左上の角の、塗り足しの無い左の辺の水平の仕上がり線は、仕上がりから zero-margin だけ離れた所から 5mm 外へ
    const t = s.trimBox;
    const h = lines.find((l) => l.y1 === t.y && l.y2 === t.y && l.x2 < t.x);
    expect(h!.x1).toBeCloseTo(t.x - 2 * MM, 3);
    expect(h!.x1 - h!.x2).toBeCloseTo(5 * MM, 3);
  });
  it('line-length の 2 つ目の値で、仕上がりの線のトンボを塗り足しの中へ (塗り足しの幅まで) 伸ばす', async () => {
    // 塗り足しは上 3mm・左 0mm。2 つ目の値 1mm は、上の辺では 1mm、塗り足しの無い左の辺では 0 (塗り足しの幅まで)
    const r = await typeset(withMaster('axf:bleed="3mm" axf:bleed-left="0mm" axf:crop-offset="20mm" axf:printer-marks-line-length="5mm 1mm" axf:printer-marks-over-content="true"'), { loadFont: loadCachedFont });
    const s = r.areaTree.sheets[0];
    expect(s.trimMarkBleedExtend).toBeCloseTo(1 * MM, 3);
    const { trimMarkLines } = await import('../src/paint');
    const lines = trimMarkLines(s);
    const t = s.trimBox;
    // 左上の角の垂直の仕上がり線 (x = 仕上がりの左): 上の塗り足しの端 (3mm) から 1mm 中へ
    const v = lines.find((l) => l.x1 === t.x && l.x2 === t.x && l.y2 < t.y);
    expect(v!.y1).toBeCloseTo(t.y - 2 * MM, 3);
    // 左上の角の水平の仕上がり線 (y = 仕上がりの上): 左は塗り足しが無いので、仕上がりの位置から
    const h = lines.find((l) => l.y1 === t.y && l.y2 === t.y && l.x2 < t.x);
    expect(h!.x1).toBeCloseTo(t.x, 3);
    // 上のセンタートンボの縦線も、上の塗り足しの中へ 1mm
    const mx = t.x + t.width / 2;
    const c = lines.find((l) => Math.abs(l.x1 - mx) < 1e-6 && l.x2 === l.x1 && l.y2 < t.y);
    expect(c!.y1).toBeCloseTo(t.y - 2 * MM, 3);
    // 2 つ目の値の書けないもの (長さでない) は報告する
    const im = importXslFo(withMaster('axf:printer-marks-line-length="5mm x"'), parse);
    expect(Object.keys(im.report.unsupported).some((k) => k.includes('line-length'))).toBe(true);
    expect(Object.keys(importXslFo(withMaster('axf:printer-marks-line-length="5mm 1mm" axf:printer-marks-over-content="true"'), parse).report.unsupported)).toEqual([]);
  });
  it('センタートンボの十字の棒の長さは、その辺の外へ伸ばす線の長さ (紙の端までに収めたもの) の 2 倍', async () => {
    // アンテナハウスの見本と同じ形: 既定の 10mm で 20mm、35mm を紙の端までの 25mm に収めて 50mm、紙の端まで 7mm の辺は 14mm
    const { trimMarkLines } = await import('../src/paint');
    const bars = async (attrs: string) => {
      const s = (await typeset(withMaster(attrs), { loadFont: loadCachedFont })).areaTree.sheets[0];
      const t = s.trimBox;
      const mx = t.x + t.width / 2;
      const my = t.y + t.height / 2;
      const ls = trimMarkLines(s);
      const top = ls.find((l) => l.y1 === l.y2 && l.y1 < t.y && Math.abs((l.x1 + l.x2) / 2 - mx) < 1e-6)!;
      const left = ls.find((l) => l.x1 === l.x2 && l.x1 < t.x && Math.abs((l.y1 + l.y2) / 2 - my) < 1e-6)!;
      return [Math.round(((top.x2 - top.x1) / MM) * 100) / 100, Math.round(((left.y2 - left.y1) / MM) * 100) / 100];
    };
    expect(await bars('axf:bleed="4mm" axf:crop-offset="20mm 14mm"')).toEqual([20, 20]);
    expect(await bars('axf:bleed="5mm" axf:crop-offset="3cm" axf:printer-marks-line-length="35mm 40mm"')).toEqual([50, 50]);
    expect(await bars('axf:bleed="4mm" axf:crop-offset="11mm 14mm"')).toEqual([14, 20]);
  });
  it('spine-width で、上下のセンタートンボを背幅トンボ (背の両端の 2 本) にする', async () => {
    const r = await typeset(withMaster('axf:bleed="3mm" axf:printer-marks-spine-width="10mm"'), { loadFont: loadCachedFont });
    const s = r.areaTree.sheets[0];
    expect(s.trimMarkSpineWidth).toBeCloseTo(10 * MM, 3);
    const { trimMarkLines } = await import('../src/paint');
    const t = s.trimBox;
    const mx = t.x + t.width / 2;
    const top = trimMarkLines(s).filter((l) => l.x1 === l.x2 && l.y2 < t.y && l.x1 > t.x && l.x1 < t.x + t.width);
    // 上の縦線は、中央の 1 本でなく、中央 ± 5mm の 2 本
    expect(top.map((l) => l.x1 - mx).sort((a, b) => a - b).map((d) => Math.round(d / MM))).toEqual([-5, 5]);
    // 左右のセンタートンボは 1 本のまま
    const my = t.y + t.height / 2;
    expect(trimMarkLines(s).filter((l) => l.y1 === l.y2 && Math.abs(l.y1 - my) < 1e-6 && l.x2 < t.x)).toHaveLength(1);
    // 0 は背幅トンボにしない。長さでない値は報告する
    expect(importXslFo(withMaster('axf:printer-marks-spine-width="0pt"'), parse).report.unsupported).toEqual({});
    expect(Object.keys(importXslFo(withMaster('axf:printer-marks-spine-width="wide"'), parse).report.unsupported).some((k) => k.includes('spine-width'))).toBe(true);
  });
});

describe('PDF の開き方・両面印刷の設定 (PdfOptions.viewer・axf:document-info・axf:printer-duplex)', () => {
  /** PDF の字 (圧縮したストリーム・オブジェクトのストリームは展開して足す) */
  const pdfText = async (pdf: Uint8Array) => {
    const { inflateSync } = await import('node:zlib');
    const bytes = Buffer.from(pdf);
    const text = bytes.toString('latin1');
    const out = [text];
    for (const m of text.matchAll(/stream\r?\n/g)) {
      const start = m.index! + m[0].length;
      try {
        out.push(inflateSync(bytes.subarray(start, text.indexOf('endstream', start))).toString('latin1'));
      } catch {
        /* 圧縮していないストリーム */
      }
    }
    return out.join('\n');
  };
  it('axf:document-info の pagelayout・pagemode・displaydoctitle・openaction と axf:printer-duplex を文書に読み、PDF に書く', async () => {
    const xml = fo('<fo:block>x</fo:block>')
      .replace('<fo:page-sequence', '<fo:declarations><axf:document-info name="pagelayout" value="TwoPageRight"/><axf:document-info name="pagemode" value="UseThumbs"/><axf:document-info name="displaydoctitle" value="true"/><axf:document-info name="openaction" value="#Named=LastPage"/></fo:declarations><fo:page-sequence axf:printer-duplex="2"');
    const im = importXslFo(xml, parse);
    expect(im.document.info?.viewer).toEqual({ pageLayout: 'TwoPageRight', pageMode: 'UseThumbs', displayDocTitle: true, openAction: { named: 'LastPage' }, duplex: 'DuplexFlipLongEdge' });
    expect(Object.keys(im.report.unsupported)).toEqual([]);
    const r = await typeset(xml, { loadFont: loadCachedFont });
    const pdf = await r.toPdf();
    const all = await pdfText(pdf);
    for (const re of [/\/PageLayout \/TwoPageRight/, /\/PageMode \/UseThumbs/, /\/S \/Named/, /\/N \/LastPage/, /\/Duplex \/DuplexFlipLongEdge/, /\/DisplayDocTitle true/]) expect(re.test(all), String(re)).toBe(true);
    // PdfOptions.viewer は欄ごとに重ねる
    const over = await pdfText(await r.toPdf({ viewer: { pageLayout: 'OneColumn', openAction: { page: 1 } } }));
    expect(/\/PageLayout \/OneColumn/.test(over) && /\/PageMode \/UseThumbs/.test(over)).toBe(true);
    expect(/\/OpenAction\s*\[\s*\d+ 0 R\s*\/Fit\s*\]/.test(over)).toBe(true);
  });
  it('JavaScript などの openaction と知らない名前は報告し、範囲の外のページは書かずに警告。形の違う値はオプションのエラー', async () => {
    const xml = fo('<fo:block>x</fo:block>').replace('<fo:page-sequence', '<fo:declarations><axf:document-info name="openaction" value="#JavaScript=app.alert(1)"/><axf:document-info name="nosuch" value="1"/></fo:declarations><fo:page-sequence');
    const im = importXslFo(xml, parse);
    expect(Object.keys(im.report.unsupported).length).toBe(2);
    const r = await typeset(fo('<fo:block>x</fo:block>'), { loadFont: loadCachedFont });
    const out = await r.toPdf({ viewer: { openAction: { page: 5 } } });
    expect(/\/OpenAction/.test(await pdfText(out))).toBe(false);
    await expect(r.toPdf({ viewer: { pageLayout: 'Spread' as never } })).rejects.toThrow(/pageLayout/);
  });
});

describe('PdfOptions.pages (書くページの選び)', () => {
  const multi = () =>
    fo(Array.from({ length: 5 }, (_, i) => `<fo:block id="b${i}" break-before="page">P${i + 1} <fo:basic-link internal-destination="b${(i + 3) % 5}">to</fo:basic-link></fo:block>`).join('')).replace(
      '<fo:page-sequence',
      '<fo:bookmark-tree><fo:bookmark internal-destination="b3"><fo:bookmark-title>B</fo:bookmark-title></fo:bookmark></fo:bookmark-tree><fo:page-sequence',
    );
  it('選んだページだけを書き、書かないページへのリンクは飛び先を落とす。範囲の外の番号は無視し、どれも無ければエラー', async () => {
    const r = await typeset(multi(), { loadFont: loadCachedFont });
    const pdf = await r.toPdf({ pages: [2, 4, 9] });
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBe(2);
    await expect(r.toPdf({ pages: [9] })).rejects.toThrow(/pages/);
    await expect(r.toPdf({ pages: [0] })).rejects.toThrow(/pages/);
  });
  it('タグ付き PDF とは一緒に使えない (指定していなければ、タグを付けずに書く)', async () => {
    const tagged = await typeset(multi(), { loadFont: loadCachedFont, tagged: true });
    await expect(tagged.toPdf({ pages: [1] })).rejects.toThrow(/pages/);
    const plain = await typeset(multi(), { loadFont: loadCachedFont });
    const pdf = new TextDecoder('latin1').decode(await plain.toPdf({ pages: [1] }));
    expect(pdf.includes('/StructTreeRoot')).toBe(false);
  });
});

describe('CSS の -ah- の名前 (読まない名前を警告に出し、標準の名前の別名は標準の名前として読む)', () => {
  it('読まない -ah- の名前は、知らないプロパティとして警告に出す。-webkit- などは今のまま数えない', async () => {
    const { unsupportedCssReport } = await import('../src/cssUnsupported');
    const { parseCss } = await import('../src/htmlPaged');
    const rep = unsupportedCssReport(parseCss('p { -ah-line-number: show; -ah-foo: 1; -webkit-foo: 1; -ah-border-radius: 3pt; -ah-text-emphasis-style: sesame; -ah-append-non-starter-characters: "x" }'));
    expect(Object.keys(rep.unknown).sort()).toEqual(['-ah-foo', '-ah-line-number']);
  });
  it('-ah-text-emphasis-style・-ah-column-count などは標準の名前と同じに読む', async () => {
    const lines = await htmlLines('<p style="-ah-text-emphasis-style: filled circle">字</p>');
    expect(lines.some((l) => l.includes('●'))).toBe(true);
  });
});
