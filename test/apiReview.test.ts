/**
 * 公開の API の見直し (束 I2。design/api-review-0.9.md) で足した、壊れない直しの試験
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FONTS, KumioriFontError, typesetHtml, type FontSpec } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts(DEFAULT_FONTS.base);
}, 300_000);
afterEach(() => vi.restoreAllMocks());

describe('loadFont が null を返したフォントは取得しない (D1)', () => {
  const base = new Set(DEFAULT_FONTS.base.map((s) => `${s.family}|${s.weight}`));
  it('必要なときだけ読むフォント (記号・絵文字) は、取得せずに無しで組み、警告を出す', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const asked: string[] = [];
    const loadFont = async (spec: FontSpec) => {
      if (base.has(`${spec.family}|${spec.weight}`)) return loadCachedFont(spec);
      asked.push(spec.family);
      return null;
    };
    const r = await typesetHtml('<p>記号 ✈ と絵文字 🦀</p>', { loadFont, fetchImages: false, fetchStyles: false });
    expect(asked.length).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.pageCount).toBe(1);
    expect(r.diagnostics.some((d) => d.code === 'font/load-failed' || d.code === 'font/missing-glyph')).toBe(true);
  }, 120_000);
  it('本文のフォントに null を返せば、取得せずに KumioriFontError', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(typesetHtml('<p>本文</p>', { loadFont: async () => null })).rejects.toBeInstanceOf(KumioriFontError);
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 120_000);
});

describe('オプションの知らない名前は、警告 api/unknown-option に出す (E1)', () => {
  it('組む設定・links・drawio・PDF の設定・viewer の知らない名前', async () => {
    const { typesetToPdf } = await import('../src/index');
    const r = await typesetHtml('<p>本文</p>', { loadFont: loadCachedFont, fetchImages: false, ...({ fetchImage: false, links: { schemes: ['https'], schema: 1 } } as object) });
    const opts = r.diagnostics.filter((d) => d.code === 'api/unknown-option').map((d) => d.args?.option);
    expect(opts).toEqual(['fetchImage', 'links.schema']);
    expect(r.warnings.some((w) => w.includes('fetchImage'))).toBe(true);
    await r.toPdf({ ...({ titel: 'x', viewer: { hideToolBar: true } } as object) });
    expect(r.diagnostics.filter((d) => d.code === 'api/unknown-option').map((d) => d.args?.option)).toEqual(['fetchImage', 'links.schema', 'titel', 'viewer.hideToolBar']);
    const p = await typesetToPdf('<p>本文</p>', { loadFont: loadCachedFont, kind: 'html' }, { ...({ lowMemroy: true } as object) });
    expect(p.diagnostics.filter((d) => d.code === 'api/unknown-option').map((d) => d.args?.option)).toEqual(['pdf.lowMemroy']);
  }, 120_000);
  it('知っている名前だけなら出さない (diagnostics.ignore でも消せる)', async () => {
    const r = await typesetHtml('<p>本文</p>', { loadFont: loadCachedFont, fetchImages: false, fetchStyles: false, links: { schemes: ['https'] }, diagnostics: { ignore: ['api/unknown-option'] }, ...({ zzz: 1 } as object) });
    expect(r.diagnostics.some((d) => d.code === 'api/unknown-option')).toBe(false);
  }, 120_000);
});

describe('renderPage の止めるシグナルと設定の確認 (S6)', () => {
  it('止めたシグナルなら描画せずに止め、読めない設定は KumioriOptionError', async () => {
    const { KumioriOptionError } = await import('../src/index');
    const r = await typesetHtml('<p>本文</p>', { loadFont: loadCachedFont, fetchImages: false, fetchStyles: false });
    let touched = false;
    const canvas = new Proxy({}, { get: () => { touched = true; return () => undefined; } }) as unknown as OffscreenCanvas;
    const ac = new AbortController();
    ac.abort();
    await expect(r.renderPage(canvas, 0, { signal: ac.signal })).rejects.toThrow();
    expect(touched).toBe(false);
    await expect(r.renderPage(canvas, 0, { scale: 0 })).rejects.toBeInstanceOf(KumioriOptionError);
    await expect(r.renderPage(canvas, 0, { guides: 'yes' as unknown as boolean })).rejects.toBeInstanceOf(KumioriOptionError);
  }, 120_000);
});

describe('生の TypeError・Error・RangeError に code を持たせる (E2・E3。親の型は保つ)', () => {
  it('無いページ・idPrefix・dpi・pageHref・createSystemFonts・図形ライブラリ', async () => {
    const { KumioriRangeError, KumioriOptionError, KumioriInputError, isKumioriError, createDrawioStencilRegistry } = await import('../src/index');
    const { createSystemFonts } = await import('../src/node');
    const r = await typesetHtml('<p>本文</p>', { loadFont: loadCachedFont, fetchImages: false, fetchStyles: false });
    const page = await r.renderPageToSvg(5).catch((e: unknown) => e);
    expect(page).toBeInstanceOf(KumioriRangeError);
    expect(page).toBeInstanceOf(RangeError);
    expect((page as InstanceType<typeof KumioriRangeError>).code).toBe('api/page-out-of-range');
    expect(isKumioriError(page)).toBe(true);
    const id = await r.renderPageToSvg(0, { idPrefix: 'a b' }).catch((e: unknown) => e);
    expect(id).toBeInstanceOf(RangeError);
    expect((id as InstanceType<typeof KumioriRangeError>).option).toBe('idPrefix');
    const dpi = await r.renderPageToPng(0, { dpi: -1 }).catch((e: unknown) => e);
    expect((dpi as InstanceType<typeof KumioriRangeError>).code).toBe('api/invalid-option');
    expect(dpi).toBeInstanceOf(RangeError);
    const href = await r.renderPageToSvg(0, { pageHref: 'x' as never }).catch((e: unknown) => e);
    expect(href).toBeInstanceOf(KumioriOptionError);
    expect(href).toBeInstanceOf(TypeError);
    expect(() => createSystemFonts({ dirs: 'x' as never })).toThrow(KumioriOptionError);
    const lib = await createDrawioStencilRegistry([{ name: 'bad.xml', data: 'not a library' }]).catch((e: unknown) => e);
    expect(lib).toBeInstanceOf(KumioriInputError);
    expect((lib as InstanceType<typeof KumioriInputError>).code).toBe('input/not-drawio-library');
  }, 120_000);
});

describe('PDF の設定の値を、組む前・書く前に確かめる (E5)', () => {
  it('pages・imageMaxDpi・title の読めない値は、組む前に KumioriOptionError (option は pdf.〜)', async () => {
    const { typesetToPdf, KumioriOptionError } = await import('../src/index');
    let built = false;
    const loadFont = async (s: FontSpec) => ((built = true), loadCachedFont(s));
    for (const [pdf, option] of [[{ pages: [0] }, 'pdf.pages'], [{ imageMaxDpi: -5 }, 'pdf.imageMaxDpi'], [{ title: 3 }, 'pdf.title']] as const) {
      const e = await typesetToPdf('<p>本文</p>', { kind: 'html', loadFont }, pdf as never).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(KumioriOptionError);
      expect((e as InstanceType<typeof KumioriOptionError>).option).toBe(option);
    }
    expect(built).toBe(false);
    const r = await typesetHtml('<p>本文</p>', { loadFont: loadCachedFont, fetchImages: false, fetchStyles: false });
    await expect(r.toPdf({ imageMaxDpi: 0 })).rejects.toBeInstanceOf(KumioriOptionError);
  }, 120_000);
});

describe('fetchImages・fetchStyles の関数は Promise を返してもよい (S8)', () => {
  it('Promise の false なら取得しない (取得しない画像として警告)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const seen: string[] = [];
    const r = await typesetHtml('<p><img src="https://example.invalid/a.png"></p>', {
      loadFont: loadCachedFont,
      fetchImages: async (u) => (seen.push(u), false),
      fetchStyles: false,
    });
    expect(seen).toEqual(['https://example.invalid/a.png']);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.diagnostics.some((d) => d.code === 'resource/not-fetched')).toBe(true);
  }, 120_000);
});

describe('DEFAULT_FONTS は凍結した写し (D6)・Typesetter.dispose (L1)', () => {
  it('DEFAULT_FONTS を書き換えられない', () => {
    expect(Object.isFrozen(DEFAULT_FONTS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_FONTS.math)).toBe(true);
    expect(Object.isFrozen(DEFAULT_FONTS.math.urls)).toBe(true);
    expect(Object.isFrozen(DEFAULT_FONTS.base)).toBe(true);
    expect(() => (DEFAULT_FONTS.math.urls as string[]).push('x')).toThrow(TypeError);
  });
  it('dispose した後は api/typesetter-disposed。組んだ結果はそのまま使える', async () => {
    const { createTypesetter, KumioriError } = await import('../src/index');
    const t = await createTypesetter({ loadFont: loadCachedFont });
    const r = await t.typeset('<p>本文</p>', { kind: 'html', fetchImages: false, fetchStyles: false });
    t.dispose();
    t.dispose();
    const e = await t.typeset('<p>x</p>', { kind: 'html' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(KumioriError);
    expect((e as InstanceType<typeof KumioriError>).code).toBe('api/typesetter-disposed');
    await expect(t.measureText('x')).rejects.toBeInstanceOf(KumioriError);
    expect(t.memoryUsage().total).toBe(0);
    expect((await r.toPdf()).length).toBeGreaterThan(100);
  }, 120_000);
});

describe('messageLang (N1)・compat: ah (N2)', () => {
  it('messageLang で、組む文書の言語と別に、メッセージの言語を選ぶ', async () => {
    const r = await typesetHtml('<p>x</p>', { fetchImages: false, fetchStyles: false, messageLang: 'en', onlyOption: 1 } as never);
    const w = r.diagnostics.find((d) => d.code === 'api/unknown-option');
    expect(w?.message).toMatch(/onlyOption/);
    expect(w?.message).not.toMatch(/[ぁ-ん]/);
  }, 120_000);
  it('lang と messageLang が食い違えば api/invalid-option', async () => {
    const e = await typesetHtml('<p>x</p>', { lang: 'ja', messageLang: 'en' }).catch((x: unknown) => x);
    expect((e as { code?: string }).code).toBe('api/invalid-option');
  });
  it("compat: 'ah' は 'antenna' の別名", async () => {
    const { FO_COMPATS, isAntennaCompat } = await import('../src/compat');
    expect(FO_COMPATS).toContain('ah');
    expect(isAntennaCompat('ah')).toBe(true);
    expect(isAntennaCompat('antenna')).toBe(true);
    expect(isAntennaCompat('spec')).toBe(false);
  });
});

describe('非推奨の書き方は前と同じに動き、警告を出す (S1・S3・S10)', () => {
  it('typesetToPdfStream の古い引数の並び (text, options, output, pdf) は api/deprecated-call', async () => {
    const { typesetToPdfStream, createTypesetter } = await import('../src/index');
    const a: Uint8Array[] = [];
    const b: Uint8Array[] = [];
    const opts = { kind: 'html' as const, loadFont: loadCachedFont, fetchImages: false, fetchStyles: false };
    const date = new Date(Date.UTC(2026, 0, 1));
    const neu = await typesetToPdfStream('<p>本文</p>', (c) => void a.push(c.slice()), opts, { date });
    const old = await typesetToPdfStream('<p>本文</p>', opts, (c) => void b.push(c.slice()), { date });
    expect(neu.diagnostics.some((d) => d.code === 'api/deprecated-call')).toBe(false);
    expect(old.diagnostics.find((d) => d.code === 'api/deprecated-call')?.message).toMatch(/typesetToPdfStream/);
    expect(Buffer.concat(b).equals(Buffer.concat(a))).toBe(true);
    const t = await createTypesetter({ loadFont: loadCachedFont });
    const r = await t.typesetToPdfStream('<p>x</p>', { kind: 'html', diagnostics: { ignore: ['api/deprecated-call'] } }, () => {}, { date });
    expect(r.diagnostics.some((d) => d.code === 'api/deprecated-call')).toBe(false);
    const r2 = await t.typesetToPdfStream('<p>x</p>', () => {});
    expect(r2.bytes).toBeGreaterThan(100);
  }, 120_000);
  it('pdfua・pdfx・pdfa の warnings の配列と、文字列の drawio.fetchStencils は api/deprecated-option', async () => {
    const { typesetToPdf } = await import('../src/index');
    const ua: string[] = [];
    const r = await typesetToPdf('<p>x</p>', { kind: 'html', loadFont: loadCachedFont, fetchImages: false, fetchStyles: false, pdfua: { warnings: ua }, drawio: { fetchStencils: 'https://example.invalid/js/stencils.min.js' } }, { pdfa: { version: 'A-2b', warnings: [] } });
    const dep = r.diagnostics.filter((d) => d.code === 'api/deprecated-option').map((d) => d.message);
    expect(dep).toHaveLength(3);
    expect(dep.join('\n')).toMatch(/pdfua\.warnings[\s\S]*drawio\.fetchStencils|drawio\.fetchStencils[\s\S]*pdfua\.warnings/);
    expect(dep.join('\n')).toMatch(/pdf\.pdfa\.warnings/);
    expect(ua.length).toBeGreaterThan(0);
  }, 120_000);
});

describe('文の言語の既定は実行環境のロケール (D-212 の 4)', () => {
  it('ja で始まれば日本語、ほかは英語', async () => {
    const { environmentMessageLang } = await import('../src/messages');
    const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const set = (language: string) => Object.defineProperty(globalThis, 'navigator', { value: { language }, configurable: true, writable: true });
    try {
      for (const [l, want] of [['ja', 'ja'], ['ja-JP', 'ja'], ['JA_jp', 'ja'], ['en-US', 'en'], ['fr-FR', 'en'], ['jav', 'en']] as const) {
        set(l);
        expect(environmentMessageLang()).toBe(want);
      }
    } finally {
      if (nav) Object.defineProperty(globalThis, 'navigator', nav);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });
});
