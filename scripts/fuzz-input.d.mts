/** scripts/fuzz-input.mjs の型 (test/fuzzSeeds.test.ts から読むため) */
export interface FuzzJob {
  target: 'html' | 'fo' | 'css' | 'svg' | 'mathml' | 'drawio' | 'image' | 'font';
  data: string | Uint8Array | { b64: string };
  ext?: string;
  files?: Array<{ name: string; data: string | Uint8Array | { b64: string } }>;
}
export function fuzzInput(job: FuzzJob): { text: string; options: { kind: 'html' | 'fo'; files: Array<{ name: string; data: string | Uint8Array }> } };
export function classifyError(e: unknown, isKumioriError: (e: unknown) => boolean): { status: 'rejected' | 'stack' | 'exception'; error: { name: string; code?: string; message: string; stack: string } };
