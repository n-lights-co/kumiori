// 見本 1 つを Chromium と Kumiori (dist-cli) で描いて並べる
import fs from 'node:fs';
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
const [,, modPath, name, out] = process.argv;
const mod = await import(modPath);
const s = mod.SAMPLES.find((x) => x.name === name);
const W = mod.W;
const html = `<!DOCTYPE html><html><head><style>@page { size: ${W * 0.75}pt ${s.h * 0.75}pt; margin: 0 } html, body { margin: 0; background: #fff; font-family: sans-serif; font-size: 16px } body { position: relative; height: ${s.h}px }</style></head><body>${s.body}</body></html>`;
const font = fs.readFileSync('.cache/fonts/Arimo-Regular.ttf').toString('base64');
fs.writeFileSync(out + '.html', html);
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const p = await b.newPage({ viewport: { width: W, height: s.h } });
await p.setContent(html.replace('<style>', `<style>@font-face { font-family: KArimo; src: url("data:font/ttf;base64,${font}") } body, body * { font-family: KArimo !important }`));
await p.evaluate(() => document.fonts.ready);
await p.screenshot({ path: out + '-chromium.png' });
await b.close();
spawnSync(process.execPath, ["dist-cli/cli.js", out + ".html", "-o", out + "-kumiori.png", "--format", "png", "--style", "kumiori"], { stdio: 'inherit' });
