/** Native pickers need each filename extension even when the contract declares a format family. */
export function sourceFileExtensions(kind: string | undefined, formats: readonly string[]): string[] {
  if (kind !== 'records-file') return [...formats]
  return [...new Set(formats.flatMap(format => {
    if (format === 'json') return ['json', 'jsonc']
    if (format === 'yaml') return ['yaml', 'yml']
    return [format]
  }))]
}
