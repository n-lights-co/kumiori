/** scripts/fuzz-lib.mjs の型 (test/fuzzSeeds.test.ts から読むため。壊し方の当て方だけ) */
export type ByteOp = { t: string; p: number; [k: string]: unknown };
export function applyByteOps(base: Uint8Array, ops: ByteOp[], o?: { fixPng?: boolean }): Uint8Array;
export function applyTextOps(base: string, ops: ByteOp[]): string;
export function mutateBytes(rng: (() => number) | number, n: number): ByteOp[];
export function mutateText(rng: (() => number) | number, n: number, kind?: string): ByteOp[];
export const FINDING_KINDS: string[];
export function isFinding(status: string): boolean;
