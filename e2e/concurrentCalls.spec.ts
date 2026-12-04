/**
 * ブラウザー (AsyncLocalStorage の無い環境) で、ライブラリの呼び出しを同時に走らせても、呼び出しごとの文脈 (src/callContext.ts の
 * モジュールの変数の置き場所) の言語・上限 (limits)・スタイルが混ざらないことを確かめる。
 * Node の試験 (test/callContext.test.ts) は、置き場所を __setCallStoreForTest('module') で切り替えて試す。こちらは本物のブラウザーで、
 * 置き場所を切り替えずに (process.getBuiltinModule の無い環境の既定のまま) 試す。
 * 開発サーバーが配る公開 API (src/index.ts) をページの中で読み込む。フォントは既定の取得 (Google Fonts) で、
 * KUMIORI_E2E_FONT_DIR があればそのディレクトリのフォントを返す (app.spec.ts の routeFonts と同じ)
 */
import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { routeFontCache } from './fontCache';

/**
 * KUMIORI_E2E_FONT_DIR があれば、Google Fonts の代わりにそのディレクトリのフォントを返す (ファイルの名前は app.spec.ts の routeFonts と同じ)。
 * 無くて KUMIORI_E2E_FONT_CACHE があれば、配信元から取ったフォントをそこにキャッシュする (e2e/fontCache.ts)
 */
async function routeFonts(page: Page) {
  await routeFontCache(page);
  const dir = process.env.KUMIORI_E2E_FONT_DIR;
  if (!dir) return;
  await page.route('**/fonts.gstatic.com/**', (route) => {
    const u = route.request().url();
    const f = u.includes('/tinos/')
      ? u.includes('buE1')
        ? 'tinos700.ttf'
        : 'tinos400.ttf'
      : u.includes('/arimo/')
        ? u.includes('CstsBw')
          ? 'arimo700.ttf'
          : 'arimo400.ttf'
        : u.includes('notoserifjp')
          ? u.includes('zWPebA') && fs.existsSync(path.join(dir, 'notoserif700.ttf'))
            ? 'notoserif700.ttf'
            : 'notoserif.ttf'
          : u.includes('notosanssymbols2') && fs.existsSync(path.join(dir, 'notosanssymbols2.ttf'))
            ? 'notosanssymbols2.ttf'
            : u.includes('VFPYk75s')
              ? 'notosans700.ttf'
              : 'notosans.ttf';
    return route.fulfill({ body: fs.readFileSync(path.join(dir, f)), contentType: 'font/ttf', headers: { 'access-control-allow-origin': '*' } });
  });
  await page.route('**/fonts.googleapis.com/**', (r) => r.fulfill({ body: '', contentType: 'text/css' }));
}

async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await routeFonts(page);
  await page.goto('/');
  return errors;
}

for (const shared of [false, true])
  test(`ブラウザーで${shared ? '、共有のタイプセッター (createTypesetter) の' : ''}、違う言語・上限・スタイルの呼び出しを同時に走らせても、1 つずつ組んだときと同じ結果になる`, async ({ page }) => {
    const errors = await open(page);
    const r = await page.evaluate(async (shared) => {
      const entry = '/src/index.ts';
      const mod = (await import(/* @vite-ignore */ entry)) as typeof import('../src/index');
      const hasAls = typeof (globalThis as { process?: { getBuiltinModule?: unknown } }).process?.getBuiltinModule === 'function';
      // 警告の出る文書 (test/callContext.test.ts と同じ): 未対応・知らない CSS、読めない画像、外の CSS、壊れたフォント、壊れた SVG。
      // 取得 (resolveResource) の途中で間をあけて、ほかの呼び出しが進むようにする
      const html =
        '<!DOCTYPE html><html><head><link rel="stylesheet" href="ext.css"><style>.g { display: grid; font: caption } p { colr: red }' +
        ' @font-face { font-family: Broken; src: url(broken.woff2) } .b { font-family: Broken }</style></head>' +
        '<body><div class="g"><p>a</p></div><p class="b">b <img src="missing.png"> <img src="broken.png"> <img src="bad.svg"></p>' +
        '<p><img src="big.png" style="width: 20pt"></p></body></html>';
      // 40×40 の灰色の PNG (無圧縮の zlib)。fileBytes: 1000 の呼び出しでは大きすぎて読まない
      const png = (() => {
        const W = 40;
        const H = 40;
        const raw = new Uint8Array((W * 3 + 1) * H);
        for (let y = 0; y < H; y++) raw.fill(200, y * (W * 3 + 1) + 1, (y + 1) * (W * 3 + 1));
        const crcT = Array.from({ length: 256 }, (_, n) => {
          let c = n;
          for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
          return c >>> 0;
        });
        const crc = (b: Uint8Array) => {
          let c = 0xffffffff;
          for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8);
          return (c ^ 0xffffffff) >>> 0;
        };
        const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
        const chunk = (t: string, d: number[]) => {
          const td = new Uint8Array([...Array.from(t, (c) => c.charCodeAt(0)), ...d]);
          return [...u32(d.length), ...td, ...u32(crc(td))];
        };
        // zlib の無圧縮のブロック (65535 バイトまで) と Adler-32
        let a = 1;
        let b = 0;
        for (const x of raw) {
          a = (a + x) % 65521;
          b = (b + a) % 65521;
        }
        const z = [0x78, 0x01, 1, raw.length & 255, raw.length >> 8, ~raw.length & 255, (~raw.length >> 8) & 255, ...raw, ...u32(((b << 16) | a) >>> 0)];
        return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', [...u32(W), ...u32(H), 8, 2, 0, 0, 0]), ...chunk('IDAT', z), ...chunk('IEND', [])]);
      })();
      const resolveResource = async (url: string) => {
        await new Promise((ok) => setTimeout(ok, 5));
        if (/ext\.css$/.test(url)) return '.x { colour: blue; text-wrap-style: pretty }';
        if (/broken\.woff2$/.test(url)) return new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);
        if (/bad\.svg$/.test(url)) return '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><use href="#nothing"/><image href="none.png" width="5" height="5"/></svg>';
        if (/big\.png$/.test(url)) return png;
        return /broken\.png$/.test(url) ? new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) : undefined;
      };
      type Variant = { lang: 'ja' | 'en'; small: boolean; style: 'kumiori' | 'browser' };
      // 呼び出しの進捗の順 (同時に走らせたときに、呼び出しが本当に交互に進んだかを見る)
      const trace: number[] = [];
      let nextId = 0;
      const typesetter = shared ? await mod.createTypesetter() : undefined;
      /** 組んで、組版の警告・PDF と SVG の後の警告・ページの数をまとめる */
      const run = async (v: Variant) => {
        const id = nextId++;
        const opts = { name: 't.html', resolveResource, lang: v.lang, style: v.style, onProgress: () => void trace.push(id), ...(v.small ? { limits: { fileBytes: 1000 } } : {}) } as const;
        const res = typesetter ? await typesetter.typeset(html, opts) : await mod.typesetHtml(html, opts);
        const layout = [...res.warnings];
        await new Promise((ok) => setTimeout(ok, 1));
        const pdf = await res.toPdf();
        const svg = await res.renderPageToSvg(0);
        return { layout, all: [...res.warnings], pages: res.pageCount, pdfOk: pdf.length > 1000, svgLength: svg.length };
      };
      const variants: Variant[] = [
        { lang: 'ja', small: false, style: 'kumiori' },
        { lang: 'en', small: true, style: 'browser' },
        { lang: 'en', small: false, style: 'kumiori' },
        { lang: 'ja', small: true, style: 'browser' },
      ];
      const one: Awaited<ReturnType<typeof run>>[] = [];
      for (const v of variants) one.push(await run(v));
      trace.length = 0;
      const together = await Promise.all([...variants, ...variants].map(run));
      // 進捗の並びで、呼び出しの変わり目の数 (1 つずつ進めば 7)
      const switches = trace.filter((id, i) => i > 0 && id !== trace[i - 1]).length;
      return { hasAls, one, together, variants, switches };
    }, shared);
    // ブラウザーには AsyncLocalStorage が無い (モジュールの変数の置き場所で試している)
    expect(r.hasAls).toBe(false);
    // 1 つずつ組んだときに、言語と上限が効いている (試験が意味を持つこと)
    expect(r.one[0].layout.some((w) => w.includes('未対応の CSS'))).toBe(true);
    expect(r.one[2].layout.some((w) => w.includes('ignored unsupported CSS'))).toBe(true);
    // fileBytes: 1000 の呼び出しだけ、big.png を読まない (警告に名前が出る)
    expect(r.one[1].all.some((w) => w.includes('big.png'))).toBe(true);
    expect(r.one[2].all.some((w) => w.includes('big.png'))).toBe(false);
    for (const o of r.one) expect(o.pdfOk).toBe(true);
    // 同時に走らせた呼び出しは、交互に進んだ
    expect(r.switches).toBeGreaterThan(7);
    // 同時に走らせた 8 つが、それぞれ 1 つずつ組んだときと同じ
    r.together.forEach((g, k) => expect(g, `${k}: ${JSON.stringify(r.variants[k % 4])}`).toEqual(r.one[k % 4]));
    expect(errors).toEqual([]);
  });
