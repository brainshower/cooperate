// The brand registry for build scripts (.mjs). App code imports src/shared/brand.
import { readFileSync } from 'node:fs'

export const BRAND = JSON.parse(readFileSync(new URL('../resources/brand/brand.json', import.meta.url), 'utf8'))

/** Fill `{{brand.<path>}}` tokens in shipped text (mirrors src/shared/brand.ts).
 *  `brand` defaults to the registry; a test passes a swapped one. */
export function applyBrandTokens(text, brand = BRAND) {
  return text.replace(/\{\{brand\.([\w.]+)\}\}/g, (token, path) => {
    const value = path.split('.').reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), brand)
    return typeof value === 'string' ? value : token
  })
}
