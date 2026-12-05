/**
 * Node で使う部品: 既定の書体の読み込み (手元の置き場 → キャッシュ → ネットワーク) と、ファイルの参照の読み込み。
 * ファイルシステムを使うので、ブラウザ向けの入口 (index.ts) からは読み込まない。Node のコマンド (cli.ts) と、
 * ライブラリの入口 kumiori/node (node.ts) が使う
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchFont } from './api';
import { FONT_SHA256 } from './fontDigests';
import { msg } from './messages';
import { KumioriFontError } from './errors';
import type { FontSpec } from './types';
import { limits } from './limits';
import { writeFileAtomic } from './atomicWrite';

/** ネットワークからの取得の時限 (ミリ秒) */
export const FETCH_TIMEOUT_MS = 30_000;

/** 読んだ既定の書体 (変換ごとに使い回す) */
const fontCache = new Map<string, ArrayBuffer>();
/** fontCache の書体を読んだ (か保存した) ファイルの道 (localFont の onRead に、覚えた書体を使うときも知らせる) */
const fontCachePath = new Map<string, string>();

/**
 * フォントのキャッシュの既定の場所: 環境変数 KUMIORI_FONT_CACHE があればそこ。無ければ OS のキャッシュ ディレクトリの kumiori/fonts
 * (Windows: %LOCALAPPDATA%、macOS: ~/Library/Caches、ほか: $XDG_CACHE_HOME か ~/.cache)。home が分からなければ undefined (キャッシュしない)
 */
export function defaultFontCacheDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home: string | undefined = os.homedir()): string | undefined {
  if (env.KUMIORI_FONT_CACHE) return path.resolve(env.KUMIORI_FONT_CACHE);
  const sub = path.join('kumiori', 'fonts');
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || (home ? path.join(home, 'AppData', 'Local') : undefined);
    return base ? path.join(base, sub) : undefined;
  }
  if (platform === 'darwin') return home ? path.join(home, 'Library', 'Caches', sub) : undefined;
  if (env.XDG_CACHE_HOME) return path.join(env.XDG_CACHE_HOME, sub);
  return home ? path.join(home, '.cache', sub) : undefined;
}

/** フォントのファイルらしいか (TrueType・OpenType (CFF)・TrueType Collection の先頭 4 バイト)。途中で切れた取得や壊れたキャッシュを見分ける */
export function looksLikeFont(buf: ArrayBuffer | Uint8Array): boolean {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 12) return false;
  const tag = String.fromCharCode(b[0], b[1], b[2], b[3]);
  return tag === 'OTTO' || tag === 'true' || tag === 'ttcf' || (b[0] === 0 && b[1] === 1 && b[2] === 0 && b[3] === 0);
}

/** 既定の書体のキャッシュのファイル名 (spec.urls の、ネットワークでない名前。NotoSerifJP-Regular.ttf など) */
function fontFileName(spec: FontSpec): string {
  return path.basename(spec.urls.find((u) => !/^https?:/.test(u)) ?? spec.urls[0]);
}

/**
 * 既定の書体を読む: --font-dir に同じ名前のファイル → 書体のキャッシュ → ネットワーク (Google Fonts) の順。
 * ネットワークから取った書体は、キャッシュに保存する (書体のファイルらしいものだけ。一時ファイルに書いてから名前を変える)。
 * キャッシュに書けなくても変換は続ける (1 度だけ知らせる)。ネットワークからも取れなければ、理由を添えて投げる
 */
/**
 * onRead: 書体を読んだファイル (置き場・キャッシュの道。取ってキャッシュに保存したものも) を知らせる (コマンドが、出力でそのファイルを上書きしないように覚える)
 */
export function localFont(fontDir: string | undefined, cacheDir: string | undefined, log: (s: string) => void = (s) => console.error(s), timeoutMs = FETCH_TIMEOUT_MS, onRead?: (file: string) => void) {
  let cacheWriteFailed = false;
  const readFile = (p: string): ArrayBuffer | undefined => {
    try {
      const b = fs.readFileSync(p);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    } catch {
      return undefined;
    }
  };
  return async (spec: FontSpec): Promise<ArrayBuffer | undefined> => {
    // 置き場が違えば別の書体として読む (ライブラリから、置き場を変えて何度も作るときに)
    const key = `${fontDir ?? ''}|${cacheDir ?? ''}|${spec.family}|${spec.weight ?? 400}`;
    const hit = fontCache.get(key);
    if (hit) {
      const p = fontCachePath.get(key);
      if (p !== undefined) onRead?.(p);
      return hit;
    }
    let from: string | undefined;
    const names = [...new Set(spec.urls.map((u) => path.basename(u)))];
    const local = fontDir && names.map((n) => path.join(fontDir, n)).find((p) => fs.existsSync(p));
    let buf = local ? readFile(local) : undefined;
    if (buf) from = local;
    // 既定のフォントなら、中身の SHA-256 (fontDigests.ts)。キャッシュのファイルと取得したものを照らす (手元の --font-dir は照らさない:
    // 利用者が別のバージョン・別のフォントを置いてよい所なので)
    const digest = spec.urls.map((u) => FONT_SHA256[u]).find((d) => d !== undefined);
    const matches = (b: ArrayBuffer) => digest === undefined || createHash('sha256').update(new Uint8Array(b)).digest('hex') === digest;
    // キャッシュ: 壊れたファイル (途中で切れた取得など) と、中身が既定のフォントと違うファイル (ほかの利用者も書けるディレクトリに
    // 先に置かれたものなど) は捨てて取り直す
    const cached = !buf && cacheDir ? names.map((n) => path.join(cacheDir, n)).find((p) => fs.existsSync(p)) : undefined;
    if (cached) {
      buf = readFile(cached);
      if (buf) from = cached;
      if (buf && (!looksLikeFont(buf) || !matches(buf))) {
        buf = undefined;
        from = undefined;
        try {
          fs.unlinkSync(cached);
        } catch {
          // 消せなくても取り直す
        }
      }
    }
    if (!buf) {
      buf = await fetchFont(spec, timeoutMs);
      // 取得したものも照らす (違えば、キャッシュに書かず、取得できないエラーにする)
      if (!buf || !looksLikeFont(buf) || !matches(buf)) {
        // 書体の誤りの型 (code: font/load-failed)。ライブラリの呼び手が、ほかの書体の誤りと同じく code で見分けられるように
        throw new KumioriFontError(
          'font/load-failed',
          msg(
            `フォントを取得できません: ${spec.family}${spec.weight && spec.weight !== 400 ? ` (${spec.weight})` : ''} (ネットワークに接続できないときは、--font-dir で手元のフォント (${fontFileName(spec)}) を渡してください)`,
            `cannot fetch the font ${spec.family}${spec.weight && spec.weight !== 400 ? ` (${spec.weight})` : ''} (without network access, pass a local copy (${fontFileName(spec)}) with --font-dir)`,
          ),
          { args: { font: spec.family } },
        );
      }
      if (cacheDir) {
        const file = path.join(cacheDir, fontFileName(spec));
        try {
          fs.mkdirSync(cacheDir, { recursive: true });
          // 一時ファイルは乱数の名前で、既にあれば作らない (writeFileAtomic)
          writeFileAtomic(file, new Uint8Array(buf));
          from = file;
          log(msg(`フォント ${path.basename(file)} を取得して ${cacheDir} に保存しました`, `fetched the font ${path.basename(file)} and saved it to ${cacheDir}`));
        } catch (e) {
          if (!cacheWriteFailed) log(msg(`フォントのキャッシュに書けません: ${cacheDir} (${e instanceof Error ? e.message : String(e)})`, `cannot write to the font cache: ${cacheDir} (${e instanceof Error ? e.message : String(e)})`));
          cacheWriteFailed = true;
        }
      }
    }
    fontCache.set(key, buf);
    if (from !== undefined) {
      fontCachePath.set(key, from);
      onRead?.(from);
    }
    return buf;
  };
}

/** createFontLoader の設定 */
export interface FontLoaderOptions {
  /** 既定のフォントのファイル (NotoSerifJP-Regular.ttf など) を先に探すディレクトリ */
  fontDir?: string;
  /** ネットワークから取得したフォントを保存して再利用するディレクトリ。既定は defaultFontCacheDir() (KUMIORI_FONT_CACHE か OS のキャッシュ)。null ならキャッシュしない */
  cacheDir?: string | null;
  /** 保存したこと・保存できなかったことの通知。既定は console.error */
  log?: (message: string) => void;
  /** ネットワークからの取得の時限 (ミリ秒)。既定 30000 */
  timeoutMs?: number;
}

/**
 * TypesetOptions.loadFont に渡す、既定のフォントの読み込み (Node のコマンドと同じ): fontDir → キャッシュ → ネットワークの順。
 * ネットワークから取得したフォントはキャッシュに保存し、次からはネットワークに行かない
 *
 *   import { typeset } from 'kumiori';
 *   import { createFontLoader } from 'kumiori/node';
 *   const r = await typeset(html, { loadFont: createFontLoader() });
 */
export function createFontLoader(o: FontLoaderOptions = {}): (spec: FontSpec) => Promise<ArrayBuffer | undefined> {
  const cacheDir = o.cacheDir === null ? undefined : o.cacheDir !== undefined ? path.resolve(o.cacheDir) : defaultFontCacheDir();
  return localFont(o.fontDir, cacheDir, o.log, o.timeoutMs);
}

/**
 * ふつうのファイル (シンボリックリンクはたどった先) を、max バイト + 1 までだけ読む (超えれば、読んだ max + 1 バイトを返し、上限の確かめは読む側に任せる)。
 * ふつうのファイルでないもの (ディレクトリ・名前付きパイプ・/dev/zero のような装置) は読まずに undefined。読むと待つファイル (/proc/kmsg) も、
 * 待たずに読めなければ undefined (O_NONBLOCK で開く)。ファイルの大きさを見ずに全部を読むと、/dev/zero へのリンクでメモリを使い切り、
 * 名前付きパイプでは書き手を待って止まり、大きなファイルを何度か参照するだけで、上限 (fileBytes) を確かめる前にメモリを使い切っていた
 */
export function readRegularFileSync(p: string, max: number = limits().fileBytes): Uint8Array | undefined {
  let st: fs.Stats;
  try {
    st = fs.statSync(p);
  } catch {
    return undefined;
  }
  if (!st.isFile()) return undefined;
  let fd: number | undefined;
  try {
    fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    // 開いた後でも確かめる (確かめてから開くまでに差し替えられたとき)
    const f = fs.fstatSync(fd);
    if (!f.isFile()) return undefined;
    // 大きさが 0 と書かれたファイル (/proc の下など) は、上限まで少しずつ読む
    const want = Math.min(max + 1, f.size > 0 ? f.size : max + 1);
    // 大きさの分かるファイルは、1 つのバッファーに直に読む (少しずつ読んでからつなぐと、読む間に 2 倍のメモリを使う。
    // TTC のフォント 4 つ (計 93MB) で、読む間の山が 93MB 減る)。読める量が少なければ (読む間に縮んだとき)、読めた分だけ
    if (f.size > 0) {
      const buf = new Uint8Array(want);
      let total = 0;
      while (total < want) {
        const n = fs.readSync(fd, buf, total, want - total, null);
        if (n <= 0) break;
        total += n;
      }
      return total === want ? buf : buf.slice(0, total);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const room = Math.min(want - total, 1 << 20);
      if (room <= 0) break;
      const buf = new Uint8Array(room);
      const n = fs.readSync(fd, buf, 0, room, null);
      if (n <= 0) break;
      chunks.push(n === room ? buf : buf.subarray(0, n));
      total += n;
    }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * TypesetOptions.resolveResource に渡す、file: の URL の参照を読む関数。ファイルが無ければ undefined (これまでどおりの扱い)。
 * root を渡すと、その中のファイルだけを読む (他人の書いた文書を組むときに、ほかの場所のファイルを読ませない)。
 * root は 1 つでも、いくつかの並びでもよい (どれかの中にあれば読む)。
 * 中にあるかは、シンボリックリンクをたどった実体のパス (realpath) どうしで見る: root の中のリンクが外のファイルを指していれば読まない。
 * root 自身がリンクのときは、その指す先が範囲になる。無い root は、何も含まない (その root では何も読めない)。
 * root を省くのは非推奨 (機械のどのファイルも読む。プロセスの中で 1 度だけ、Node の非推奨の警告 (DeprecationWarning・KUMIORI_FILE_RESOLVER_ROOT) を出す)。
 * 次のメジャーバージョンでは root を要るものにする (今と同じにするなら root: '/' と書く)
 */
export function createFileResolver(o: { root?: string | readonly string[] } = {}): (url: string) => Uint8Array | undefined {
  if (o.root === undefined && !rootWarned) {
    rootWarned = true;
    process.emitWarning(msg('createFileResolver の root を省くのは非推奨です (機械のどのファイルも読みます)。読む範囲のディレクトリを root に書いてください (今と同じにするなら root: \'/\')', 'omitting root in createFileResolver is deprecated (it reads any file on the machine); give the directories to read in root (root: \'/\' keeps the current behavior)'), { type: 'DeprecationWarning', code: 'KUMIORI_FILE_RESOLVER_ROOT' });
  }
  return fileResolver(o);
}

/** createFileResolver の root を省いた非推奨の知らせを出したか (プロセスの中で 1 度だけ) */
let rootWarned = false;

/** createFileResolver の中身 (root を省けば、どのファイルも読む。コマンドの --allow-outside-files などの、利用者がはっきり許した使い方は、非推奨の知らせを出さずにこれを使う) */
export function fileResolver(o: { root?: string | readonly string[] } = {}): (url: string) => Uint8Array | undefined {
  const given = o.root === undefined ? undefined : typeof o.root === 'string' ? [o.root] : [...o.root];
  // root の実体のパス。root は関数を作るときに 1 度だけ解く (後から root を別の場所へのリンクに差し替えても、範囲は変わらない)
  const roots = given?.flatMap((r) => {
    try {
      return [fs.realpathSync(path.resolve(r))];
    } catch {
      return [];
    }
  });
  /** real (実体のパス) が root の中か。path.relative が「..」そのものか「..」+ 区切りで始まる、または絶対パス (Windows の別のドライブ) なら外 */
  const inside = (root: string, real: string) => {
    const rel = path.relative(root, real);
    return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  // 読んだファイルの中身 (同じ実体 (装置と i-node・大きさ・更新の時刻) のファイルは 1 度だけ読み、同じ中身を返す。? を変えた URL で同じ大きなファイルを
  // 何度も参照されても、中身を 1 つしか持たない)
  const seen = new Map<string, Uint8Array | undefined>();
  return (url) => {
    if (!/^file:/i.test(url)) return undefined;
    try {
      let p = fileURLToPath(url);
      if (roots) {
        // 実体のパスで範囲を見て、読むのもそのパス (見た後でリンクを差し替えられても、見たものと違うファイルを読まない)
        p = fs.realpathSync(p);
        if (!roots.some((r) => inside(r, p))) return undefined;
      }
      const st = fs.statSync(p);
      if (!st.isFile()) return undefined;
      const id = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`;
      if (seen.has(id)) return seen.get(id);
      const data = readRegularFileSync(p);
      seen.set(id, data);
      return data;
    } catch {
      return undefined;
    }
  };
}
