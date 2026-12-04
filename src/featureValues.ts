/**
 * featureValues — 字形を差し替える OpenType の機能の並び (fontFeatures など) を、整形 (fontkit の layout) に渡す形にする。
 * 並びの要素は、機能の札 (4 字。有効にする) か、「札=値」(値の付いた機能。CSS の font-variant-alternates の stylistic(n)・character-variant() と
 * font-feature-settings の値。CSS Fonts 4 §6.8・§7.2)。値は、別の字形 (GSUB の LookupType 3) の何番目を使うか (1 から)。
 * 0 は機能を止める
 */
export function featureMap(features: readonly string[] | undefined): Record<string, boolean | number> {
  const out: Record<string, boolean | number> = {};
  for (const f of features ?? []) {
    const eq = f.indexOf('=');
    if (eq < 0) out[f] = true;
    else {
      const n = parseInt(f.slice(eq + 1), 10);
      out[f.slice(0, eq)] = n > 1 ? n : n > 0;
    }
  }
  return out;
}

/** 機能の並びの要素の札 (「札=値」の札) */
export const featureTag = (f: string): string => {
  const eq = f.indexOf('=');
  return eq < 0 ? f : f.slice(0, eq);
};
