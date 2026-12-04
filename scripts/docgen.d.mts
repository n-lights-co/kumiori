/** scripts/docgen.mjs の型 (test/properties.test.ts から読むため) */
export interface DocNode {
  tag?: string;
  attrs?: Record<string, string>;
  style?: Record<string, string>;
  children?: DocNode[];
  text?: string;
  raw?: string;
  role?: 'aside' | 'overflow';
  feature?: string;
}
export interface GeneratedDoc {
  kind: 'html' | 'fo';
  tree: DocNode;
  text: string;
  css?: string;
  files?: Array<{ name: string; data: string | Uint8Array }>;
  features: string[];
  profile: 'flow' | 'mixed' | 'fuzz';
}
export function seededRandom(seed: number): () => number;
export function seedOf(...parts: unknown[]): number;
export function htmlDoc(seed: number, o?: { profile?: 'flow' | 'mixed' | 'fuzz'; size?: number }): GeneratedDoc;
export function foDoc(seed: number, o?: { profile?: 'flow' | 'mixed' | 'fuzz'; size?: number }): GeneratedDoc;
export function textOf(node: DocNode): { all: string; flow: string };
export function hasRole(node: DocNode, role: 'aside' | 'overflow'): boolean;
export function serialize(node: DocNode, o?: { xml?: boolean }): string;
export function svgDoc(seed: number, o?: { width?: number; height?: number; elements?: number; extreme?: boolean }): string;
export function mathml(seed: number, o?: { depth?: number; display?: boolean }): string;
export function drawioDoc(seed: number, o?: { extreme?: boolean }): string;
export function cssSheet(seed: number, o?: { rules?: number }): string;
export function layoutCase(seed: number, o?: { depth?: number }): { tree: DocNode; features: string[] };
export function caseFeatures(tree: DocNode): string[];
export function reduceTree(tree: DocNode, fails: (t: DocNode) => boolean | Promise<boolean>, o?: { keep?: (n: DocNode) => boolean; budget?: number }): Promise<{ tree: DocNode; tries: number }>;
export function reduceText(text: string, fails: (s: string) => boolean | Promise<boolean>, o?: { budget?: number }): Promise<{ text: string; tries: number }>;
