/**
 * ネットワークから取った CSS の中の相対参照 (CSS Values 4 §4.5.1: url() と @import は、その CSS の場所が基準。転送を経たときは、応答の URL が基準)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONTS, typesetHtml } from '../src/index';
import { ensureFonts, loadCachedFont } from './helpers';

beforeAll(async () => {
  await ensureFonts([...DEFAULT_FONTS.base]);
}, 300_000);

describe('取った CSS の中の相対参照', () => {
  it('背景の url() と @import を、転送の先の CSS の場所を基準に取る', async () => {
    const http = await import('node:http');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(req.url!);
      if (req.url === '/start.css') {
        res.writeHead(302, { location: '/deep/dir/real.css' });
        return res.end();
      }
      if (req.url === '/deep/dir/real.css') {
        res.writeHead(200, { 'content-type': 'text/css' });
        return res.end('@import "imp.css"; p { background: url(relbg.png) }');
      }
      if (req.url === '/deep/dir/imp.css') {
        res.writeHead(200, { 'content-type': 'text/css' });
        return res.end('p { color: red }');
      }
      if (req.url?.endsWith('.png')) {
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(png);
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      await typesetHtml(`<!doctype html><html lang="en"><head><title>t</title><link rel="stylesheet" href="${base}/start.css"></head><body><p>x</p></body></html>`, { loadFont: loadCachedFont });
    } finally {
      server.closeAllConnections();
      server.close();
    }
    // 直す前は、@import を転送の前の場所 (/imp.css) で取り、背景の画像は取りに行かなかった
    expect(seen).toContain('/deep/dir/imp.css');
    expect(seen).not.toContain('/imp.css');
    expect(seen).toContain('/deep/dir/relbg.png');
  }, 60_000);
});
