/**
 * フォームの欄 (src/pdfForm.ts) が、前に使っていた pdf-lib のフォーム (getForm・createTextField など・updateAppearances・embedFont(StandardFonts)) と
 * 同じ PDF を書くこと。同じ欄を、同じ順の呼び出しで、pdf-lib のフォームと自前のフォームの両方で作り、書き出したバイト列を比べる
 * (呼び出しの順は、pdfRenderer.ts の addFormFields と同じ)。欄を作れないとき (字を符号にできない・名前がぶつかる) の誤りの文も比べる。
 * 標準のフォントの表 (standardFontWidths.ts) が、pdf-lib の StandardFontEmbedder と同じ符号・幅・高さを返すことも確かめる
 */
import { beforeAll, describe, expect, it } from 'vitest';
import * as lib from 'pdf-lib';
import { useOwnDeflateInPdfLib } from './pdfLibOracle';

// pdf-lib の側も、自前の既定の圧縮 (pako 3) で圧縮する (比べるのは圧縮の関数のほか)
useOwnDeflateInPdfLib();
import { PDFHexString, PDFName, PDFString } from '../src/pdfObjects';
import { PDFDocument } from '../src/pdfDocument';
import { cmyk, grayscale, rgb, type Color } from '../src/pdfOperators';
import { PdfForm, StandardFont } from '../src/pdfForm';
import { PdfFont } from '../src/pdfFont';
import { writePdf } from '../src/pdfWriter';
import { defaultFontBuffer } from './helpers';

let measure: PdfFont;
beforeAll(async () => {
  measure = new PdfFont(PDFDocument.create(), new Uint8Array(await defaultFontBuffer('NotoSansJP-Regular.ttf')), { subset: true });
}, 300_000);

/**
 * 埋め込むフォントで描く欄のための、測るだけのフォント (名前と番号は文書ごとに取る。符号・幅・高さは NotoSansJP の PdfFont で測る)。
 * 欄の見た目の作り方を比べるもので、フォントの埋め込みは比べない (それは pdfFont.test.ts)
 */
function measuringFont(isLib: boolean, ctx: { nextRef(): unknown }, measure: PdfFont): unknown {
  const ref = ctx.nextRef();
  const hex = (t: string) => (isLib ? lib.PDFHexString.of(measure.encodeText(t).asString()) : measure.encodeText(t));
  const f = {
    ref,
    name: 'AAAAAA+NotoSansJP',
    encodeText: hex,
    widthOfTextAtSize: (t: string, s: number) => measure.widthOfTextAtSize(t, s),
    heightAtSize: (s: number, o?: { descender?: boolean }) => measure.heightAtSize(s, o),
    sizeAtHeight: (h: number) => measure.sizeAtHeight(h),
  };
  if (!isLib) return f;
  // pdf-lib のフォームは PDFFont を求める (PDFFont の原型の上に置く。埋め込みは何もしない)
  return Object.assign(Object.create(lib.PDFFont.prototype) as object, f, { modified: false, embed: async () => {} });
}

/** 欄の作り方 (pdfRenderer.ts の FormField と同じ項目) */
interface Spec {
  kind: 'text' | 'checkbox' | 'radio' | 'listbox' | 'combobox' | 'button';
  name: string;
  rect: [number, number, number, number];
  page?: number;
  value?: string;
  checked?: boolean;
  multiline?: boolean;
  password?: boolean;
  maxLength?: number;
  required?: boolean;
  readOnly?: boolean;
  options?: Array<{ label: string; selected?: boolean }>;
  multiple?: boolean;
  editable?: boolean;
  caption?: string;
  fontSize?: number | 'auto';
  color?: Color;
  /** 埋め込むフォントで描く */
  embedded?: boolean;
}

// 欄の印の見た目 (pdfRenderer.ts の checkAppearance の、字で描く形)。両方の注釈の形で同じに動く (名前と文字列の型は、その文書のもの)
/* eslint-disable @typescript-eslint/no-explicit-any */
function checkAppearance(isLib: boolean, pdf: any, w: any, font: any) {
  const ctx = pdf.context;
  const PDFName = isLib ? lib.PDFName : OwnName;
  const PDFString = isLib ? lib.PDFString : OwnString;
  const { width, height } = w.getRectangle();
  const ch = '✔';
  const size = Math.max(Math.min((width * 0.8) / Math.max(font.widthOfTextAtSize(ch, 1), 1e-6), (height * 0.8) / Math.max(font.heightAtSize(1), 1e-6)), 0.1);
  const tx = (width - font.widthOfTextAtSize(ch, size)) / 2;
  const ty = (height - font.heightAtSize(size)) / 2 + (font.heightAtSize(size) - font.heightAtSize(size, { descender: false }));
  const on = ctx.stream(`q BT /${font.name} ${size} Tf ${tx} ${ty} Td ${font.encodeText(ch)} Tj ET Q`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height], Resources: { Font: { [font.name]: font.ref as never } } });
  const off = ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height] });
  const n = ctx.obj({});
  n.set(w.getOnValue() ?? PDFName.of('Yes'), ctx.register(on));
  n.set(PDFName.of('Off'), ctx.register(off));
  w.dict.set(PDFName.of('AP'), ctx.obj({ N: n }));
  const mk = w.getOrCreateAppearanceCharacteristics();
  mk.dict.delete(PDFName.of('BG'));
  mk.dict.delete(PDFName.of('BC'));
  mk.dict.set(PDFName.of('CA'), PDFString.of(String.fromCharCode(font.encodeText(ch).asBytes()[0])));
}

/** 欄を作る (lib: pdf-lib のフォーム、そうでなければ自前のフォーム)。誤りの文を返す */
async function build(isLib: boolean, specs: Spec[]): Promise<{ bytes: Uint8Array; errors: string[] }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdf: any = isLib ? await lib.PDFDocument.create({ updateMetadata: false }) : PDFDocument.create({ updateMetadata: false });
  const pages = [pdf.addPage([300, 400]), pdf.addPage([300, 400])];
  // ページに描いた後に欄を足す (Kumiori と同じ。ページの資源の辞書がある)
  for (const p of pages) p.drawRectangle({ x: 1, y: 1, width: 2, height: 2, color: isLib ? lib.rgb(0, 0, 0) : rgb(0, 0, 0) });
  const embeddedFont = measuringFont(isLib, pdf.context, measure);
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const form: any = isLib ? pdf.getForm() : PdfForm.of(pdf);
  const helv: any = isLib ? await pdf.embedFont(lib.StandardFonts.Helvetica) : form.embedStandardFont('Helvetica');
  let dingbats: any;
  const radios = new Map<string, any>();
  const errors: string[] = [];
  for (const f of specs) {
    const page = pages[f.page ?? 0];
    const [x1, y1, x2, y2] = f.rect;
    const font: any = f.embedded ? embeddedFont : helv;
    const color = f.color ?? rgb(0, 0, 0);
    const textColor = isLib ? (color.type === 'RGB' ? lib.rgb(color.red, color.green, color.blue) : color.type === 'CMYK' ? lib.cmyk(color.cyan, color.magenta, color.yellow, color.key) : lib.grayscale(color.gray)) : color;
    const opts = { x: x1, y: y1, width: x2 - x1, height: y2 - y1, borderWidth: 0, backgroundColor: undefined, borderColor: undefined, textColor, font };
    try {
      if (f.kind === 'text') {
        const t = form.createTextField(f.name);
        if (f.multiline) t.enableMultiline();
        if (f.password) t.enablePassword();
        if (f.maxLength) t.setMaxLength(f.maxLength);
        if (f.value) t.setText(f.value);
        if (f.required) t.enableRequired();
        if (f.readOnly) t.enableReadOnly();
        t.addToPage(page, opts);
        if (typeof f.fontSize === 'number') t.setFontSize(f.fontSize);
        t.updateAppearances(font);
      } else if (f.kind === 'checkbox') {
        const c = form.createCheckBox(f.name);
        c.addToPage(page, opts);
        if (f.checked) c.check();
        dingbats ??= isLib ? await pdf.embedFont(lib.StandardFonts.ZapfDingbats) : form.embedStandardFont('ZapfDingbats');
        for (const w of c.acroField.getWidgets()) checkAppearance(isLib, pdf, w, dingbats);
      } else if (f.kind === 'radio') {
        let g = radios.get(f.name);
        if (!g) radios.set(f.name, (g = form.createRadioGroup(f.name)));
        const value = f.value ?? `option${g.getOptions().length + 1}`;
        g.addOptionToPage(value, page, opts);
        if (f.checked) g.select(value);
        dingbats ??= isLib ? await pdf.embedFont(lib.StandardFonts.ZapfDingbats) : form.embedStandardFont('ZapfDingbats');
        const ws = g.acroField.getWidgets();
        checkAppearance(isLib, pdf, ws[ws.length - 1], dingbats);
      } else if (f.kind === 'listbox' || f.kind === 'combobox') {
        const labels = (f.options ?? []).map((o) => o.label);
        const sel = (f.options ?? []).filter((o) => o.selected).map((o) => o.label);
        const l = f.kind === 'listbox' ? form.createOptionList(f.name) : form.createDropdown(f.name);
        l.addOptions(labels);
        if (f.kind === 'listbox') {
          if (f.multiple) l.enableMultiselect();
          if (sel.length) l.select(f.multiple ? sel : sel[0]);
        } else {
          if (f.editable) l.enableEditing();
          l.select(sel[0] ?? labels[0] ?? '');
        }
        l.addToPage(page, opts);
        if (typeof f.fontSize === 'number') l.setFontSize(f.fontSize);
        l.updateAppearances(font);
      } else {
        const b = form.createButton(f.name);
        b.addToPage(f.caption ?? '', page, opts);
        for (const w of b.acroField.getWidgets()) w.getAppearanceCharacteristics()?.dict.delete((isLib ? lib.PDFName : PDFName).of('BG'));
        if (typeof f.fontSize === 'number') b.setFontSize(f.fontSize);
        b.updateAppearances(font);
        form.markFieldAsClean(b.ref);
      }
    } catch (e) {
      errors.push(String((e as Error).message));
    }
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */
  // 書き出し (pdf-lib の save と、自前の書き手 (前の手順で、フォームの見た目の作り直しと標準のフォントの辞書))
  try {
    return { bytes: isLib ? await pdf.save({ useObjectStreams: false }) : await writePdf(pdf, { objectStreams: false }), errors };
  } catch (e) {
    return { bytes: new Uint8Array(), errors: [...errors, `save: ${(e as Error).message}`] };
  }
}

async function same(specs: Spec[]) {
  const a = await build(true, specs);
  const b = await build(false, specs);
  expect(b.errors).toEqual(a.errors);
  expect(b.bytes.length).toBe(a.bytes.length);
  expect(Buffer.from(b.bytes).equals(Buffer.from(a.bytes))).toBe(true);
  return a;
}

/* eslint-enable @typescript-eslint/no-explicit-any */
const OwnName = PDFName;
const OwnString = PDFString;
void PDFHexString;

const LONG = 'The quick brown fox jumps over the lazy dog. AVATAR Wolf Type, "quotes" — dash… €100 ½';

describe('フォームの欄 (pdfForm.ts) は、pdf-lib のフォームと同じ PDF を書く', () => {
  it('テキストの欄 (1 行・複数行・パスワード・最大の長さ・文字の大きさ (自動・指定)・色・必須・読み取り専用)', async () => {
    await same([
      { kind: 'text', name: 't1', rect: [10, 10, 110, 24], value: 'hello' },
      { kind: 'text', name: 't2', rect: [10, 30, 200, 90], value: LONG + '\n' + LONG, multiline: true },
      { kind: 'text', name: 't3', rect: [10, 100, 110, 114], value: 'secret', password: true, maxLength: 10, required: true },
      { kind: 'text', name: 't4', rect: [10, 120, 110, 134], value: 'AV To Ty', fontSize: 9, readOnly: true, color: cmyk(0.1, 0.2, 0.3, 0.4) },
      { kind: 'text', name: 't5', rect: [10, 140, 110, 154], fontSize: 'auto', color: grayscale(0.5) },
      { kind: 'text', name: 't6', rect: [10, 160, 30, 164], value: 'tiny box that cannot hold the text' },
      { kind: 'text', name: 't7', rect: [10, 170, 110, 184], value: 'too long', maxLength: 3 },
    ]);
  });

  it('チェックボックス・ラジオボタン (組・選んだもの)', async () => {
    await same([
      { kind: 'checkbox', name: 'c1', rect: [10, 10, 22, 22], checked: true },
      { kind: 'checkbox', name: 'c2', rect: [30, 10, 42, 22], color: rgb(1, 0, 0) },
      { kind: 'radio', name: 'r', rect: [10, 30, 22, 42], value: 'a' },
      { kind: 'radio', name: 'r', rect: [30, 30, 42, 42], value: 'b', checked: true },
      { kind: 'radio', name: 'r', rect: [50, 30, 62, 42] },
      { kind: 'radio', name: 'r2', rect: [10, 50, 22, 62], checked: true, page: 1 },
    ]);
  });

  it('リストボックス (複数選択)・コンボボックス (編集できる・選択肢の外の値)・ボタン', async () => {
    await same([
      { kind: 'listbox', name: 'l1', rect: [10, 10, 110, 60], options: [{ label: 'One' }, { label: 'Two', selected: true }, { label: 'Three', selected: true }], multiple: true },
      { kind: 'listbox', name: 'l2', rect: [10, 70, 110, 120], options: [{ label: 'Alpha' }, { label: 'Beta', selected: true }], fontSize: 8 },
      { kind: 'listbox', name: 'l3', rect: [10, 130, 110, 140], options: [] },
      { kind: 'combobox', name: 'd1', rect: [120, 10, 220, 24], options: [{ label: 'x' }, { label: 'y', selected: true }] },
      { kind: 'combobox', name: 'd2', rect: [120, 30, 220, 44], options: [{ label: 'p' }], editable: true, fontSize: 'auto' },
      { kind: 'combobox', name: 'd3', rect: [120, 50, 220, 64], options: [] },
      { kind: 'button', name: 'b1', rect: [120, 70, 200, 90], caption: 'Send' },
      { kind: 'button', name: 'b2', rect: [120, 100, 200, 120], caption: 'Reset AV', fontSize: 10, color: rgb(0, 0, 1) },
      { kind: 'button', name: 'b3', rect: [120, 130, 200, 150] },
    ]);
  });

  it('点で区切った名前 (非終端の欄)・名前のぶつかり・符号にできない字 (書き出しの前の作り直しも同じ)', async () => {
    const r = await same([
      { kind: 'text', name: 'a.b', rect: [10, 10, 110, 24], value: 'x' },
      { kind: 'text', name: 'a.c.d', rect: [10, 30, 110, 44], value: 'y' },
      { kind: 'checkbox', name: 'a.e', rect: [10, 50, 22, 62] },
      { kind: 'text', name: 'a', rect: [10, 70, 110, 84] },
      { kind: 'text', name: 'a.b.z', rect: [10, 90, 110, 104] },
      { kind: 'text', name: 'q', rect: [10, 110, 110, 124] },
      { kind: 'text', name: 'q.r', rect: [10, 130, 110, 144] },
      { kind: 'text', name: 'a..b', rect: [10, 150, 110, 164] },
      { kind: 'text', name: 'jp', rect: [10, 170, 110, 184], value: '日本語' },
      { kind: 'listbox', name: 'jl', rect: [10, 190, 110, 230], options: [{ label: 'ä' }, { label: '漢', selected: true }] },
    ]);
    expect(r.errors.length).toBeGreaterThan(3);
  });

  it('埋め込むフォントで描く欄 (日本語の文字)', async () => {
    await same([
      { kind: 'text', name: 'j1', rect: [10, 10, 110, 24], value: '日本語の欄', embedded: true },
      { kind: 'text', name: 'j2', rect: [10, 30, 200, 80], value: '長い日本語の文を、複数行の欄に入れて、行を分ける。', multiline: true, embedded: true },
      { kind: 'listbox', name: 'j3', rect: [10, 90, 110, 140], options: [{ label: 'いち' }, { label: 'に', selected: true }], embedded: true },
      { kind: 'combobox', name: 'j4', rect: [10, 150, 110, 164], options: [{ label: 'さん', selected: true }], embedded: true },
      { kind: 'button', name: 'j5', rect: [10, 170, 110, 190], caption: '送る', embedded: true, fontSize: 'auto' },
    ]);
  });
});

describe('標準のフォント (standardFontWidths.ts の表) は、pdf-lib の StandardFontEmbedder と同じ', () => {
  const texts = ['AV To Ty Wa', 'hello, world', 'quotes “a” ‘b’ — – … € ™ • †‡ ‰ ‹› Œœ Šš Žž Ÿ ƒ ˆ ˜', String.fromCodePoint(...Array.from({ length: 95 }, (_, i) => 0x20 + i)), String.fromCodePoint(...Array.from({ length: 96 }, (_, i) => 0xa0 + i))];
  it('Helvetica の符号・幅 (カーニングを含む)・高さ', async () => {
    const pdf = PDFDocument.create();
    const mine = new StandardFont(pdf, 'Helvetica');
    const ref = lib.StandardFontEmbedder.for(lib.StandardFonts.Helvetica as never);
    for (const t of texts) {
      expect(mine.encodeText(t).toString()).toBe(ref.encodeText(t).toString());
      expect(mine.widthOfTextAtSize(t, 12)).toBe(ref.widthOfTextAtSize(t, 12));
    }
    // 1 字ずつの組の全部 (カーニングの対)
    const chars = Array.from(texts.join(''));
    for (const a of chars) for (const b of chars.slice(0, 60)) expect(mine.widthOfTextAtSize(a + b, 1000)).toBe(ref.widthOfTextAtSize(a + b, 1000));
    for (const d of [true, false]) expect(mine.heightAtSize(10, { descender: d })).toBe(ref.heightOfFontAtSize(10, { descender: d }));
    expect(() => mine.encodeText('あ')).toThrow(/WinAnsi cannot encode "あ" \(0x3042\)/);
    expect(() => ref.encodeText('あ')).toThrow(/WinAnsi cannot encode "あ" \(0x3042\)/);
  });
  it('ZapfDingbats のチェックの印の字', async () => {
    const pdf = PDFDocument.create();
    const mine = new StandardFont(pdf, 'ZapfDingbats');
    const ref = lib.StandardFontEmbedder.for(lib.StandardFonts.ZapfDingbats as never);
    for (const t of ['✔', '●', '■', '✖', '★', '✔★']) {
      expect(mine.encodeText(t).toString()).toBe(ref.encodeText(t).toString());
      expect(mine.widthOfTextAtSize(t, 12)).toBe(ref.widthOfTextAtSize(t, 12));
    }
    for (const d of [true, false]) expect(mine.heightAtSize(10, { descender: d })).toBe(ref.heightOfFontAtSize(10, { descender: d }));
  });
});
