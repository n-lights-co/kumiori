import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { chromiumLaunchOptions } from './scripts/chromium.mjs';

/**
 * ブラウザでの結合テスト (e2e/)。画面を開いて、標準サンプルと XSL-FO の組版・PDF 出力が通ることを確かめる。
 * フォントは Google Fonts から取得する (KUMIORI_E2E_FONT_DIR を指定すると、そのディレクトリのフォントを使う。ファイルの名前は e2e/app.spec.ts の routeFonts の説明にある。
 * KUMIORI_E2E_FONT_CACHE を指定すると、取得したフォントをそのディレクトリに覚えておき、次からはそこから返す。e2e/fontCache.ts)。
 * KUMIORI_CHROMIUM に Chromium の実行ファイルを指すと、Playwright の取った Chromium ではなくそれを使う (比較のスクリプトと同じ。scripts/chromium.mjs)。
 */
export default defineConfig({
  testDir: 'e2e',
  timeout: 180_000,
  // 試験は互いに状態を分け合わない (試験ごとに別のページ) ので、ファイルの中の試験も並べて走らせる。ワーカーは CPU の数と、メモリ 1.5GB に 1 つの小さい方
  // (Playwright の既定は CPU の数の半分で、ファイルの中は 1 つずつ。4 つの CPU の機械で 136 秒 → 77 秒。docs/development.md の「確かめの時間」)
  fullyParallel: true,
  workers: Math.max(1, Math.min(os.availableParallelism(), Math.floor(os.totalmem() / (1.5 * 2 ** 30)))),
  reporter: [['list']],
  // Chromium は、字の形のヒンティング (fontconfig の設定) が効くと、字の送りと位置を整数のピクセルにそろえる。そうなると、字の幅・字の描画を
  // Kumiori と比べる試験 (e2e/loclChromium.spec.ts・e2e/canvasScripts.spec.ts など) が、機械のフォントの設定で変わる
  // (GitHub の ubuntu-latest では、Range の幅が 9.3px でなく 9px になった)。どの機械でも字の送りを小数のまま比べるよう、ヒンティングを 2 つの所で止める:
  // fontconfig の設定 (e2e/fontconfig.conf。Chromium 158 の Headless Shell は、これに従った) と、Headless の Chromium の引数 --font-render-hinting=none
  // (fontconfig を見ずに、Headless の既定のヒンティングを使う Chromium のため。GitHub の Chrome Headless Shell 159 は、fontconfig の設定だけでは変わらなかった)
  use: {
    baseURL: 'http://127.0.0.1:5174',
    headless: true,
    launchOptions: {
      ...chromiumLaunchOptions(),
      args: ['--font-render-hinting=none'],
      env: { ...process.env, FONTCONFIG_FILE: path.resolve(import.meta.dirname, 'e2e/fontconfig.conf') },
    },
  },
  webServer: {
    command: 'npx vite --host 127.0.0.1 --port 5174 --strictPort',
    url: 'http://127.0.0.1:5174',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
