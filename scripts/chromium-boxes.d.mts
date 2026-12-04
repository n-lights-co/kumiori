/** scripts/chromium-boxes.mjs の型 (test/chromiumBoxes.ts から読むため) */
export function kumioriBoxesOf(areaTree: unknown, childrenOf: (a: never) => Iterable<unknown>): Record<string, number[][]>;
export function measureInChromium(fragments: boolean): Record<string, number[][]>;
export function boxDiffs(want: Record<string, number[][]>, got: Record<string, number[][]>, tol: number, relative?: boolean, inlineOnly?: boolean | 'vertical', countMismatch?: boolean, ignoreEmpty?: boolean): string[];
