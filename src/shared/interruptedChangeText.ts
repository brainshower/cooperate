import type { InterruptedChangeNotice } from './extensionData'
import type { AppTFunction } from './i18n'

/** What the item's band says about changes stopped part way through (REQ-027): one sentence naming
 *  every file left as the user changed it since, then, when something else was put back, that it
 *  was. Several unfinished changes read as one. Empty when no file was left as it is.
 *  In parts, the file names apart from the words around them, so the band can set them apart. */
export function interruptedChangeParts(t: AppTFunction, notices: readonly InterruptedChangeNotice[]): Array<string | { file: string }> {
  const files = [...new Set(notices.flatMap(notice => notice.files))]
  if (!files.length) return []
  // The sentence is translated whole, its list joined as the language joins one: each name is in
  // it as a mark, so a name's own characters are never read as anything but its text.
  const left = t('extensions:bands.interrupted', { count: files.length, files: files.map((_, i) => `${i}`) })
  const parts = left.split(/(\d+)/).map((part, i) => i % 2 ? { file: files[Number(part)] } : part)
  return notices.some(notice => notice.putBack) ? [...parts, ' ' + t('extensions:bands.interruptedPutBack')] : parts
}

/** The same as plain text. */
export const interruptedChangeText = (t: AppTFunction, notices: readonly InterruptedChangeNotice[]): string =>
  interruptedChangeParts(t, notices).map(part => typeof part === 'string' ? part : part.file).join('')
