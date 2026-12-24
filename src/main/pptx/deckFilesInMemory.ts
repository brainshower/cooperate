// PPTX Presentations — an in-memory DeckFiles for tests.
import type { DeckFiles } from './deckWrite'

export function memoryFiles(initial: Record<string, Uint8Array> = {}): DeckFiles & { data: Map<string, Uint8Array>; failWrites: boolean } {
  const data = new Map(Object.entries(initial))
  const files = {
    data,
    failWrites: false,
    async readBinary(path: string) {
      const bytes = data.get(path)
      // eslint-disable-next-line messages/no-hardcoded-message -- this test fixture simulates a filesystem error
      if (!bytes) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
      return bytes
    },
    async writeBinary(path: string, bytes: Uint8Array) {
      // eslint-disable-next-line messages/no-hardcoded-message -- this test fixture simulates a filesystem error
      if (files.failWrites) throw new Error('disk full')
      data.set(path, bytes)
    },
    async exists(path: string) { return data.has(path) },
    async mkdir() {},
  }
  return files
}
