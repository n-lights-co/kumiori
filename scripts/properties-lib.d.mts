/** scripts/properties-lib.mjs の型 (test/properties.test.ts から読むため) */
export const ALLOWED_UA_RULES: Record<string, string>;
export function normalizeText(s: string): string;
export function pdfText(file: string): string | undefined;
export function pdfWordBoxes(file: string): Array<{ width: number; height: number; words: Array<{ x0: number; y0: number; x1: number; y1: number; text: string }> }> | undefined;
export function compareText(expected: string, got: string, o?: { order?: boolean }): string[];
export function wordsOutsidePage(pages: NonNullable<ReturnType<typeof pdfWordBoxes>>, tol?: number): string[];
export function negativeBoxes(treeJson: string | object, eps?: number): string[];
export function firstDifference(a: Uint8Array, b: Uint8Array): string | undefined;
