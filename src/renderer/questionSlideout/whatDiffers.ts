export function whatDiffers(items: readonly Record<string, unknown>[]): string[] {
  return [...new Set(items.flatMap(item => Object.keys(item)))].filter(key =>
    items.some(item => JSON.stringify(item[key]) !== JSON.stringify(items[0][key])))
}
