/**
 * axf:form-field・axf:form・axf:form-field-option の属性は、接頭辞の無い名前 (field-type・field-name など) でも読む (台帳の FO-25 の (1))。
 * アンテナハウスの公開の説明 (https://www.antenna.co.jp/AHF/help/ja/ahf-ext.html の「フォーム」。2026-11-11 取得) は、性質を
 * axf:field-* の名前で定義し、書き方の例は axf:form・axf:form-field の上に接頭辞なしで書いている。どちらも axf: の要素の属性
 * (作成者が拡張と分かって書いたもの) なので、互換の指定によらず読む。
 * スクリプト (axf:form-field-event・action-type="javascript") は PDF に書かない (読まずに報告する)。
 */
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { importXslFo } from '../src/xslfoImport';
import type { FormField } from '../src/types';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, PDFName, PDFNumber, type PDFDict } from 'pdf-lib';
import { DEFAULT_FONTS, typesetFo, type FontSpec } from '../src/index';
import { ensureFonts, fontDir } from './helpers';

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/xml') as never;
const NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:axf="http://www.antennahouse.com/names/XSL/Extensions"';
const PM = '<fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>';
const imp = (body: string, compat: 'spec' | 'antenna') => {
  const r = importXslFo(`<?xml version="1.0"?><fo:root ${NS} font-size="10pt">${PM}<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence></fo:root>`, parse, { compat });
  const fields: Array<FormField & { boxH?: number; boxW?: number }> = [];
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    const o = n as { formField?: FormField; children?: unknown[]; width?: number; height?: number };
    if (o.formField) fields.push({ ...o.formField, boxW: o.width, boxH: o.height });
    for (const c of o.children ?? []) walk(c);
  };
  walk(r.document.sequences[0].flow);
  return { fields, unsupported: r.report.unsupported };
};
const BOTH = ['spec', 'antenna'] as const;

describe('axf:form-field の接頭辞の無い属性 (FO-25 (1))', () => {
  it('欄の種類・名前・既定の値・最大の字数・複数行・必須・読み取り専用を、接頭辞の無い名前で読む (どのモードでも)', () => {
    for (const c of BOTH) {
      const r = imp(
        '<fo:block><axf:form-field field-type="text" field-name="InputText" field-default-text="hello" field-maxlen="32" field-multiline="true" field-required="true" field-readonly="true" field-description="説明" width="100pt" height="12pt"/>' +
          '<axf:form-field field-type="text" field-name="pw" field-password="true"/></fo:block>',
        c,
      );
      expect(r.fields[0]).toMatchObject({ kind: 'text', name: 'InputText', value: 'hello', maxLength: 32, multiline: true, required: true, readOnly: true, description: '説明' });
      expect(r.fields[1]).toMatchObject({ kind: 'text', name: 'pw', password: true });
      expect(r.unsupported).toEqual({});
    }
  });

  it('チェックボックス・ラジオ・リスト・コンボの指定 (値・チェック・形・選択肢・複数・編集可) を読む', () => {
    const opts = '<axf:form-field-option field-value="ja">Japan</axf:form-field-option><axf:form-field-option field-value="ko">Korea</axf:form-field-option>';
    for (const c of BOTH) {
      const r = imp(
        '<fo:block><axf:form-field field-type="checkbox" field-name="CheckMe" field-checked="true" field-checked-style="circle" field-value="yes"/>' +
          '<axf:form-field field-type="radio" field-name="Choice" field-value="a"/>' +
          `<axf:form-field field-type="listbox" field-name="L" field-multiple="true" field-top-index="2">${opts}</axf:form-field>` +
          `<axf:form-field field-type="combobox" field-name="C" field-editable="true">${opts}</axf:form-field></fo:block>`,
        c,
      );
      expect(r.fields[0]).toMatchObject({ kind: 'checkbox', name: 'CheckMe', checked: true, checkStyle: 'circle', value: 'yes' });
      expect(r.fields[1]).toMatchObject({ kind: 'radio', name: 'Choice', value: 'a' });
      expect(r.fields[2]).toMatchObject({ kind: 'listbox', name: 'L', multiple: true, options: [{ value: 'ja', label: 'Japan' }, { value: 'ko', label: 'Korea', selected: true }] });
      expect(r.fields[3]).toMatchObject({ kind: 'combobox', name: 'C', editable: true });
      // チェックボックス・ラジオは、大きさの指定が無ければ 1 字角
      expect([r.fields[0].boxW, r.fields[0].boxH]).toEqual([10, 10]);
      expect(r.unsupported).toEqual({});
    }
  });

  it('ボタンの表示と動作 (submit・reset)、axf:form の送り方を、接頭辞の無い名前で読む', () => {
    for (const c of BOTH) {
      const r = imp(
        '<axf:form external-destination="https://example.com/post" field-submit-method="post"><fo:block>' +
          '<axf:form-field field-type="button" field-name="S" action-type="submit" field-button-face="Submit!" width="50pt"/>' +
          '<axf:form-field field-type="button" field-name="R" action-type="reset" field-button-face="Reset!" width="50pt"/></fo:block></axf:form>',
        c,
      );
      expect(r.fields[0]).toMatchObject({ kind: 'button', name: 'S', caption: 'Submit!', action: 'submit', submitUrl: 'https://example.com/post', submitMethod: 'post' });
      expect(r.fields[1]).toMatchObject({ kind: 'button', name: 'R', caption: 'Reset!', action: 'reset' });
      expect(r.unsupported).toEqual({});
    }
  });

  it('フォームの送り先の絶対パス・UNC の道は、リンクと同じく links.launch のときだけ書く (相対の送り先と URL はそのまま)', () => {
    const submit = (dest: string, launch = false) => {
      const xml = `<?xml version="1.0"?><fo:root ${NS} font-size="10pt">${PM}<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><axf:form external-destination="${dest}"><fo:block><axf:form-field field-type="button" field-name="S" action-type="submit" width="50pt"/></fo:block></axf:form></fo:flow></fo:page-sequence></fo:root>`;
      const r = importXslFo(xml, parse, launch ? { links: { launch: true } } : {});
      const found: Array<string | undefined> = [];
      const walk = (n: unknown) => {
        if (!n || typeof n !== 'object') return;
        const o = n as { formField?: FormField; children?: unknown[] };
        if (o.formField) found.push(o.formField.submitUrl);
        for (const c of o.children ?? []) walk(c);
      };
      walk(r.document.sequences[0].flow);
      return { url: found[0], dropped: r.report.droppedLinks };
    };
    // 前は、どれもそのまま SubmitForm の送り先に書いていた
    for (const d of ['\\\\host\\share\\x.fdf', '/etc/collect', 'C:\\data\\x.fdf', 'url(/etc/collect)']) {
      const r = submit(d);
      expect(r.url, d).toBeUndefined();
      expect(r.dropped, d).toBeDefined();
      // C:… は、スキームのある URL (c:) として、スキームの方針で決まる (launch では通らない)
      if (!/^C:/.test(d)) expect(submit(d, true).url, d).toBeDefined();
    }
    expect(submit('post.cgi').url).toBe('post.cgi');
    expect(submit('https://example.com/post').url).toBe('https://example.com/post');
    expect(submit('javascript:alert(1)').url).toBeUndefined();
  });

  it('axf: の付いた名前 (説明の正式の名前) も今までどおり読む。両方あれば axf: の付いた方', () => {
    const r = imp('<fo:block><axf:form-field axf:field-type="checkbox" field-type="text" axf:field-name="a" field-name="b"/></fo:block>', 'spec');
    expect(r.fields[0]).toMatchObject({ kind: 'checkbox', name: 'a' });
  });

  it('スクリプトの動作 (axf:form-field-event・action-type="javascript") と、未対応の動作 (uri) は、読まずに報告する (PDF に書かない)', () => {
    for (const c of BOTH) {
      const r = imp(
        '<fo:block><axf:form-field field-type="button" field-name="b" field-button-face="x"><axf:form-field-event name="MouseUp" action-type="javascript">app.alert(1);</axf:form-field-event></axf:form-field>' +
          '<axf:form-field field-type="button" field-name="j" action-type="javascript" field-button-face="x"/>' +
          '<axf:form-field field-type="button" field-name="u" action-type="uri" external-destination="https://example.com/" field-button-face="x"/></fo:block>',
        c,
      );
      expect(r.fields.map((f) => f.action)).toEqual([undefined, undefined, undefined]);
      expect(JSON.stringify(r.fields)).not.toContain('alert');
      expect(r.unsupported).toEqual({ 'axf:form-field-event': 1, 'axf:action-type="javascript" (axf:form-field)': 1, 'axf:action-type="uri" (axf:form-field)': 1 });
    }
  });

  it('署名の欄 (signature) を読み、効かない指定 (field-button-layout など) は報告に出る', () => {
    const r = imp('<fo:block><axf:form-field field-type="signature" field-name="sig1"/><axf:form-field field-type="text" field-name="t" field-scroll="true" field-button-layout="caption"/></fo:block>', 'antenna');
    expect(r.unsupported).toEqual({ 'field-button-layout': 1 });
    expect(r.fields[0]).toMatchObject({ kind: 'signature', name: 'sig1' });
  });
});

describe('axf:form-field の文字の揃えと送り (FO-51)', () => {
  it('axf:field-text-align (left・center・right) と field-scroll="false" を読む', () => {
    for (const c of BOTH) {
      const r = imp('<fo:block><axf:form-field field-type="text" field-name="a" axf:field-text-align="center"/><axf:form-field field-type="text" field-name="b" axf:field-text-align="right" field-scroll="false"/><axf:form-field field-type="text" field-name="c" field-scroll="true"/></fo:block>', c);
      expect(r.fields.map((f) => [f.textAlign, f.noScroll])).toEqual([['center', undefined], ['right', true], [undefined, undefined]]);
      expect(r.unsupported).toEqual({});
    }
  });
  it('PDF の欄の Q と、DoNotScroll の旗 (ISO 32000-2 §12.7.4.3・§12.7.5.3)、署名の欄 (FT が Sig。§12.7.5.5) に書く', async () => {
    await ensureFonts([...DEFAULT_FONTS.base]);
    const loadFont = async (spec: FontSpec) => {
      const f = path.join(fontDir, path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
      if (!fs.existsSync(f)) return undefined;
      const b = fs.readFileSync(f);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    };
    const fo = `<?xml version="1.0"?><fo:root ${NS} font-size="10pt">${PM}<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block><axf:form-field field-type="text" field-name="a" axf:field-text-align="right" field-scroll="false" field-default-text="x"/><axf:form-field field-type="signature" field-name="sig1" width="80pt" height="30pt"/></fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const pdf = await PDFDocument.load(await (await typesetFo(fo, { loadFont })).toPdf());
    const fields = (pdf.catalog.lookup(PDFName.of('AcroForm')) as PDFDict).lookup(PDFName.of('Fields')) as unknown as { asArray(): unknown[] };
    const dicts = fields.asArray().map((r) => pdf.context.lookup(r as never) as PDFDict);
    const text = dicts.find((d) => String(d.get(PDFName.of('FT'))) === '/Tx')!;
    expect((text.lookup(PDFName.of('Q')) as PDFNumber).asNumber()).toBe(2);
    expect(((text.lookup(PDFName.of('Ff')) as PDFNumber).asNumber() >> 23) & 1).toBe(1);
    const sig = dicts.find((d) => String(d.get(PDFName.of('FT'))) === '/Sig');
    expect(sig).toBeDefined();
    expect(String(sig!.get(PDFName.of('V')))).toBe('undefined');
  }, 120_000);
});

describe('ボタンのアイコン (axf:field-button-icon・axf:field-button-layout。FO-51)', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAD0lEQVR4nGNgaPiPQMRxAF7CF/FUdRSEAAAAAElFTkSuQmCC';
  it('アイコンと並べ方を読み、欄の注釈の MK に I (アイコンの Form XObject) と TP を書く (ISO 32000-2 §12.5.6.19)', async () => {
    const r = imp(`<fo:block><axf:form-field field-type="button" field-name="b" field-button-face="Go" field-button-icon="url('${PNG}')" field-button-layout="caption-below-icon" width="80pt" height="40pt"/></fo:block>`, 'antenna');
    expect(r.fields[0]).toMatchObject({ kind: 'button', icon: PNG, buttonLayout: 'caption-below-icon' });
    expect(r.unsupported).toEqual({});
    await ensureFonts([...DEFAULT_FONTS.base]);
    const loadFont = async (spec: FontSpec) => {
      const f = path.join(fontDir, path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
      if (!fs.existsSync(f)) return undefined;
      const b = fs.readFileSync(f);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    };
    const fo = `<?xml version="1.0"?><fo:root ${NS} font-size="10pt">${PM}<fo:page-sequence master-reference="m"><fo:flow flow-name="xsl-region-body"><fo:block><axf:form-field field-type="button" field-name="b" field-button-face="Go" field-button-icon="url('${PNG}')" field-button-layout="caption-below-icon" width="80pt" height="40pt"/></fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const pdf = await PDFDocument.load(await (await typesetFo(fo, { loadFont })).toPdf());
    const field = pdf.getForm().getFields()[0].acroField;
    const w = field.getWidgets()[0];
    const mk = w.dict.lookup(PDFName.of('MK')) as PDFDict;
    expect((mk.lookup(PDFName.of('TP')) as PDFNumber).asNumber()).toBe(2);
    expect(mk.get(PDFName.of('I'))).toBeDefined();
  }, 120_000);
});


describe('欄の名前にページ番号を付ける (axf:field-name-suffix-page-number。FO-51)', () => {
  it('fo:static-content の欄の名前に、置かれたページのページ番号をその書式で付ける (見本 axf-form-field-2 と同じ形)。空の値・名前の無い欄では付けない', async () => {
    const r = imp('<fo:block><axf:form-field field-type="text" field-name="a" axf:field-name-suffix-page-number="1"/><axf:form-field field-type="text" field-name="b" axf:field-name-suffix-page-number=""/><axf:form-field field-type="text" axf:field-name-suffix-page-number="1"/></fo:block>', 'antenna');
    expect(r.fields.map((f) => f.nameSuffixPageNumber)).toEqual(['1', undefined, undefined]);
    expect(r.unsupported).toEqual({});
    await ensureFonts([...DEFAULT_FONTS.base]);
    const loadFont = async (spec: FontSpec) => {
      const f = path.join(fontDir, path.basename(spec.urls.find((u) => !/^https:/.test(u)) ?? spec.urls[0]));
      if (!fs.existsSync(f)) return undefined;
      const b = fs.readFileSync(f);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    };
    const head = (fmt: string) =>
      `<fo:static-content flow-name="xsl-region-before"><fo:block><axf:form field-submit-method="post"><fo:block>入力: <axf:form-field field-type="text" field-name="In-Page" axf:field-name-suffix-page-number="${fmt}" width="6em" height="1.2em"/></fo:block></axf:form></fo:block></fo:static-content>`;
    const PM2 = '<fo:layout-master-set><fo:simple-page-master master-name="m" page-width="100mm" page-height="100mm" margin="10mm"><fo:region-body margin-top="10mm"/><fo:region-before extent="8mm"/></fo:simple-page-master></fo:layout-master-set>';
    const fo = `<?xml version="1.0"?><fo:root ${NS} font-size="10pt">${PM2}<fo:page-sequence master-reference="m">${head('1')}<fo:flow flow-name="xsl-region-body"><fo:block>1</fo:block><fo:block break-before="page">2</fo:block></fo:flow></fo:page-sequence><fo:page-sequence master-reference="m" initial-page-number="5">${head('i')}<fo:flow flow-name="xsl-region-body"><fo:block>3</fo:block></fo:flow></fo:page-sequence></fo:root>`;
    const pdf = await PDFDocument.load(await (await typesetFo(fo, { loadFont })).toPdf());
    expect(pdf.getForm().getFields().map((f) => f.getName())).toEqual(['In-Page1', 'In-Page2', 'In-Pagev']);
  }, 120_000);
});
