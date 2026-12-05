/**
 * 文書のバイト列の文字の符号化 (src/documentText.ts の decodeDocumentText): XML 宣言の encoding と、HTML の <meta charset>・
 * <meta content="…; charset=…"> を読む。<meta の繰り返しの多い先頭でも、手間が 2 乗に伸びない
 */
import { describe, expect, it } from 'vitest';
import { decodeDocumentText } from '../src/documentText';
import { cpuClock, scaled } from './timing';

/** 「あ」の Shift_JIS のバイト列を本文にした HTML */
const sjis = (head: string) => new Uint8Array([...new TextEncoder().encode(head), 0x82, 0xa0]);

describe('decodeDocumentText', () => {
  it('<meta charset> と <meta content="…; charset=…"> の符号化で読む (前の <meta を飛ばして、後ろの <meta も見る)', () => {
    expect(decodeDocumentText(sjis('<meta charset="Shift_JIS"><p>'))).toBe('<meta charset="Shift_JIS"><p>あ');
    expect(decodeDocumentText(sjis('<meta name="a"><meta\tcharset = shift_jis><p>'))).toMatch(/あ$/);
    expect(decodeDocumentText(sjis('<meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS"><p>'))).toMatch(/あ$/);
    expect(decodeDocumentText(sjis('<?xml version="1.0" encoding="Shift_JIS"?><p>'))).toMatch(/あ$/);
    // 宣言が無ければ UTF-8
    expect(decodeDocumentText(new TextEncoder().encode('<meta name="a"><p>あ'))).toBe('<meta name="a"><p>あ');
  });
  it('<meta の繰り返しの多い先頭でも、すぐに終わる', () => {
    const bytes = new TextEncoder().encode('<meta'.repeat(400) + '\t'.repeat(10) + '<p>a');
    const t = cpuClock();
    for (let k = 0; k < 50; k++) decodeDocumentText(bytes);
    expect(cpuClock() - t).toBeLessThan(scaled(500));
  });
});
