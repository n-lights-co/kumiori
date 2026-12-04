/**
 * fontkitCffFlex — fontkit (3.0.0 でも) が、CFF の字形を誤って読む所を正す (1. hflex・hflex1、2. 算術・スタックの命令と random、3. seac)。
 *
 * ── 1. hflex・hflex1 ──
 *
 * hflex・hflex1 は、浅い曲線を 2 本のベジエ曲線で書く命令で、引数を省く代わりに、次の点の y が同じと決まっている
 * (The Type 2 Charstring Format (Adobe Technical Note #5177) §4.1 の hflex・hflex1 の条件 a・b。OpenType 仕様
 *  「CFF2 — Compact Font Format (CFF) Version 2」の「CharString operators」の「Flex mechanism operators」も、同じ番号
 *  (12 34・12 36)・同じ引数・同じ条件):
 *  - hflex [dx1 dx2 dy2 dx3 dx4 dx5 dx6]: 「始点・終点・最初の制御点・最後の制御点の y が同じ」「つなぎ目と、その両隣の制御点の y が同じ」
 *  - hflex1 [dx1 dy1 dx2 dy2 dx3 dx4 dx5 dy5 dx6]: 「始点と終点の y が同じ」「つなぎ目と、その両隣の制御点の y が同じ」
 * fontkit の CFFGlyph の _getPath は、hflex の最後の制御点と終点の y、hflex1 の終点の y を、始点の y に戻さない
 * (つなぎ目・最後の制御点の y のままにする)。字形の命令は前の点からの差で書かれるので、その字形の、その命令より後の点が
 * すべて同じだけ縦にずれ、輪郭がゆがむ (字形の外接枠 bbox・cbox も変わる)。fontkit の変更の記録には、次の版の直しとして載っている (3.0.0 には無い)。
 *
 * ── 2. 算術・スタックの命令と random (#5177 §4.4〜4.6) ──
 *
 * fontkit は、sub・div の引数の順を逆に読み (num2 − num1・num2 ÷ num1)、put の値と番号、ifelse の 4 つの数の取り出す順も逆に読む。
 * exch・index・roll も #5177 の定義と違う。random は Math.random なので、同じ字形が組むたびに違う形になる。
 * OpenType の書体ではまず使われない (手元の 15 書体は全字が fontTools と一致) が、使う字形は、輪郭で描く所で形が壊れる。
 *
 * ── 3. seac (#5177 付録 C) ──
 *
 * endchar の 4 つの数で、標準の符号の 2 つの字 (基底の字とアクセント) を重ねる字形。fontkit は重ねる字を描かない。
 *
 * 直し方: CFF (版 1) の字形の _getPath を 1 回差し替える。fontkit の元の読みをそのまま行い、同じ字形を自前の Type 2 の読み
 * (psCff.ts。上の命令を #5177 の定義のとおりに読み、seac の 2 つの字を重ねる) でも実行して、その字形が上の命令を実行したときだけ、
 * 自前の読みの輪郭を fontkit の Path に直して返す。使わない字形は、fontkit の元の結果をそのまま返す
 * (flex・flex1 を含めて、これまでと同じ輪郭。fontkit の flex・flex1 の読みは #5177 §4.1 のとおり: flex1 の最後の点は、
 * 5 点目までの動きが横に長ければ x が d6 で y は始点の y、そうでなければ x は始点の x で y が d6)。
 * fontkit は字形ごとに輪郭を覚えるので、読むのは字形ごとに 1 回。
 *
 * 変えないもの:
 *  - CFF2 の字形 (fontkit が可変の値を混ぜて読む経路)・TrueType の字形
 *  - 自前の読みで読めない字形 (部分の命令が無い・命令が多すぎるなど)。fontkit の元の結果 (例外を含む) を返す
 *  - PDF に埋め込む書体 (cff.ts の部分書体は、字形の命令のバイト列をそのまま写すので、輪郭の読みを通らない)
 *
 * fontkit 1.x (@pdf-lib/fontkit) のときに補っていた、CID 方式の書体の FDSelect の範囲 (範囲の最初の字が前の範囲の FD になる) は、
 * fontkit 3.0 で直っている (fdForGlyph の二分探索。試験 test/fontkitCffFlex.test.ts で、補い無しで正しく引くことを確かめる)。
 */
import { cffGlyph, parseCff } from './psCff';
import type { CffFont, Type2Info } from './psCff';
import { msg } from './messages';
import { KumioriError } from './errors';

/** 差し替え済みの印 (原型に付ける。pdfFont.ts の patchFontkitSubset と同じく、同じ fontkit を複数回読み込んでも二重に包まない) */
const PATCHED = Symbol.for('kumiori.fontkitCffFlexPatched');

interface FkPath {
  moveTo(x: number, y: number): unknown;
  lineTo(x: number, y: number): unknown;
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): unknown;
  closePath(): unknown;
}

interface FkTable {
  offset: number;
  length: number;
}

/** fontkit の CFFFont (CFF・CFF2 の表を読んだもの) */
interface FkCff {
  topDict?: { FDSelect?: { version?: number; ranges?: ArrayLike<{ first: number; fd: number }> } | null };
  fdForGlyph?(gid: number): number | null;
  [PATCHED]?: boolean;
}

interface FkFont {
  'CFF '?: FkCff;
  CFF2?: FkCff;
  directory?: { tables?: Record<string, FkTable | undefined> };
  stream?: { buffer?: Uint8Array };
  _getBaseGlyph?(gid: number): object | null;
}

interface FkCffGlyph {
  id: number;
  _font: FkFont;
}

/** 書体ごとの、自前で読んだ CFF の表 (読むのは 1 回。読めなければ null) */
const parsed = new WeakMap<object, CffFont | null>();

function cffOf(font: FkFont): CffFont | null {
  let c = parsed.get(font);
  if (c !== undefined) return c;
  c = null;
  const t = font.directory?.tables?.['CFF '];
  const buf = font.stream?.buffer;
  if (t && buf && t.offset + t.length <= buf.length) {
    const f = parseCff(buf.subarray(t.offset, t.offset + t.length))[0];
    // Type 2 の字形の命令だけ (CharstringType の既定は 2)
    if (f && f.charstringType === 2) c = f;
  }
  parsed.set(font, c);
  return c;
}

/**
 * fontkit の CFF (版 1) の字形の輪郭の読みを正す (上の 1〜3)。
 * 原型 (prototype) を 1 回差し替えれば、同じ fontkit のすべての CFF・CFF2 の書体に効く。CFF・CFF2 の表の無い書体には何もしない
 */
export function patchFontkitCffFlex(fk: unknown) {
  const font = fk as FkFont;
  let tables: Record<string, FkTable | undefined> | undefined;
  try {
    tables = font.directory?.tables;
  } catch {
    return;
  }
  // TrueType の書体からは、原型を取らない。CFF2 の書体の字形も同じ型 (CFFGlyph) なので、CFF2 の書体しか読まないときも当てておく
  // (CFF2 から作り直した静的な CFF の実体に効く。CFF2 の字形そのものの輪郭は、下で fontkit の元の結果を返す)
  if ((!tables?.['CFF '] && !tables?.CFF2) || tables.glyf) return;
  if (typeof font._getBaseGlyph !== 'function') throw new KumioriError('internal/patch-mismatch', msg('fontkit のフォントの _getBaseGlyph が見つかりません (fontkit のバージョンが変わり、fontkitCffFlex.ts の差し替えが合いません)', '_getBaseGlyph of the fontkit font not found (the fontkit version has changed and the patches in fontkitCffFlex.ts no longer fit)'));
  const glyph = font._getBaseGlyph(0);
  const proto = (glyph ? Object.getPrototypeOf(glyph) : null) as { _getPath?: (this: FkCffGlyph) => FkPath; [PATCHED]?: boolean } | null;
  if (proto?.[PATCHED]) return;
  if (!proto || !Object.prototype.hasOwnProperty.call(proto, '_getPath') || typeof proto._getPath !== 'function') throw new KumioriError('internal/patch-mismatch', msg('fontkit の CFF の字形の _getPath が見つかりません (fontkit のバージョンが変わり、fontkitCffFlex.ts の差し替えが合いません)', '_getPath of the fontkit CFF glyph not found (the fontkit version has changed and the patches in fontkitCffFlex.ts no longer fit)'));
  const orig = proto._getPath;
  proto._getPath = function () {
    // fontkit の元の読みは、いつも行う (使った部分の命令の控えなど、輪郭のほかに残すものを変えない)。
    // fontkit 3.0.0 は、算術の命令 (and の無い字形の sub・div・neg・put など) で「Cannot access 'a' before initialization」の例外になる
    // (命令ごとの分かれ目が、前の分かれ目で宣言した変数を使う)。その例外は、自前の読みで読めれば、その輪郭で置き換える
    let path: FkPath | undefined;
    let error: unknown;
    try {
      path = orig.call(this);
    } catch (e) {
      error = e;
    }
    const fallback = () => {
      if (error !== undefined) throw error;
      return path!;
    };
    try {
      const t = this._font.directory?.tables;
      // CFF2 (同じ字形の型を通る) は変えない
      if (!t?.['CFF '] || t.CFF2) return fallback();
      const cff = cffOf(this._font);
      if (!cff) return fallback();
      const info: Type2Info = {};
      const g = cffGlyph(cff, this.id, info);
      if (!g || !(info.hflex || info.seac || info.arith)) return fallback();
      // 自前の読みの輪郭 (M・L・C・Z。輪郭の閉じ方は fontkit と同じ: 次の輪郭の始まりと字形の終わりで閉じる) を fontkit の Path に直す。
      // Path の型は fontkit の外から見えないので、読めた輪郭か、字形 0 (.notdef) の輪郭から取る
      const Path = (path ?? orig.call(Object.create(this, { id: { value: 0 } }) as FkCffGlyph)).constructor as new () => FkPath;
      const fixed = new Path();
      for (const s of g.segs) {
        if (s.op === 'M') fixed.moveTo(s.x, s.y);
        else if (s.op === 'L') fixed.lineTo(s.x, s.y);
        else if (s.op === 'C') fixed.bezierCurveTo(s.x1, s.y1, s.x2, s.y2, s.x, s.y);
        else fixed.closePath();
      }
      return fixed;
    } catch {
      return fallback();
    }
  };
  proto[PATCHED] = true;
}
