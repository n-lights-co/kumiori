/**
 * ネットワークから取る資源の、呼び出しの全体の大きさの上限 (limits.fetchTotalBytes。gzip などを解いた後の大きさで数える) と、
 * 取る CSS の長さの合計の上限 (limits.importedCssChars)。
 * 1 件の上限 (fileBytes 256MB・cssBytes 16MB) と件数の上限だけでは、gzip で縮めた小さな応答 (200MB のゼロは 204KB) を並べた
 * 数百バイトの文書が、件数 × 1 件の上限のメモリを使わせられた (画像 8 件で 4.6GB、@import 100 件で 3.5GB・67 秒)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { DEFAULT_FONTS, typesetHtml } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

const MB = 1024 * 1024;
/** 8MB のゼロを gzip した本体 (8KB ほど) */
const zeros = gzipSync(new Uint8Array(8 * MB));
/** 8MB の空白を gzip した CSS */
const spaces = gzipSync(Buffer.alloc(8 * MB, 0x20));

async function withServer<T>(body: (base: string, stat: { requests: number; sent: number }) => Promise<T>): Promise<T> {
  const stat = { requests: 0, sent: 0 };
  const server = http.createServer((req, res) => {
    stat.requests++;
    const css = /\.css$/.test(req.url ?? '');
    const b = css ? spaces : zeros;
    stat.sent += b.length;
    res.writeHead(200, { 'content-type': css ? 'text/css' : 'image/png', 'content-encoding': 'gzip', 'content-length': String(b.length) });
    res.end(b);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  try {
    return await body(`http://127.0.0.1:${port}`, stat);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const codes = (r: { diagnostics: Array<{ code: string; args?: Record<string, unknown> }> }) => r.diagnostics.map((d) => `${d.code}${d.args?.limit ? `:${String(d.args.limit)}` : ''}`);

describe('ネットワークの取得の合計の上限', () => {
  it('画像でない中身 (gzip のゼロ) は、取れた順に捨て、合計の上限に数えない', async () => {
    await withServer(async (base) => {
      const html = Array.from({ length: 20 }, (_, k) => `<img src="${base}/z${k}">`).join('');
      // 合計の上限 72MB: 8MB の本体 20 件を全部持てば 160MB。同時に読むのは 8 件まで (64MB) で、読めたら捨てるので、上限には当たらない
      const r = await typesetHtml(html, { loadFont: loadCachedFont, limits: { fetchTotalBytes: 72 * MB } } as never);
      expect(codes(r)).not.toContain('limit/reached:fetchTotalBytes');
      expect(codes(r).filter((c) => c === 'image/not-found').length + codes(r).filter((c) => c.startsWith('image/')).length).toBeGreaterThan(0);
    });
  }, 120_000);
  it('取って持つ量の合計が上限を超えたら、その先の応答は読まずに捨てる (同時に読んでいる応答も数える)', async () => {
    await withServer(async (base) => {
      // 画像の中身は、取り終えるまでは画像か分からない: 同時に読む 6 件 × 8MB は、合計の上限 12MB を超える
      const html = Array.from({ length: 6 }, (_, k) => `<img src="${base}/z${k}">`).join('');
      const r = await typesetHtml(html, { loadFont: loadCachedFont, limits: { fetchTotalBytes: 12 * MB } } as never);
      expect(codes(r)).toContain('limit/reached:fetchTotalBytes');
    });
  }, 120_000);
  it('@import で並べたネットワークの CSS は、CSS の長さの合計の上限 (importedCssChars) までしか取らない', async () => {
    await withServer(async (base, stat) => {
      const css = Array.from({ length: 40 }, (_, k) => `@import url(${base}/c${k}.css);`).join('\n');
      const html = `<!doctype html><html><head><style>${css}</style></head><body><p>x</p></body></html>`;
      const t0 = Date.now();
      const r = await typesetHtml(html, { loadFont: loadCachedFont } as never);
      // 既定の importedCssChars は 8M 字: 8MB の CSS を 1 件取れば残りは取らない (同時に取り始めた分を除く)。前は 40 件 (320MB) を取ってためた
      expect(stat.requests).toBeLessThanOrEqual(8);
      expect(Date.now() - t0).toBeLessThan(60_000);
      expect(codes(r)).toContain('limit/reached:importedCssChars');
    });
  }, 120_000);
});
