// =============================================================================
// Brand registry accessor. The facts live in resources/brand/brand.json (the one file
// edited for a rename); all TypeScript imports BRAND from here, never the JSON.
// Display sentences do not belong here — they live in src/shared/i18n.
// =============================================================================

import brand from '../../resources/brand/brand.json'

export const BRAND = brand

/** Shipped text that cannot import BRAND (prompts, profile files, skills,
 *  extension manifests) names brand facts with tokens: `{{brand.name}}`,
 *  `{{brand.links.repo}}`. */
const BRAND_TOKEN = /\{\{brand\.([\w.]+)\}\}/g

/** Fill brand tokens in shipped text as it is seeded, installed or composed.
 *  A token that names no string fact is left as written. */
export function applyBrandTokens(text: string): string {
  return text.replace(BRAND_TOKEN, (token, path: string) => {
    const value = path.split('.').reduce<unknown>(
      (node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined),
      BRAND,
    )
    return typeof value === 'string' ? value : token
  })
}
