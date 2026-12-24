// Test Plan: journal-improvements §3.1
import { describe, expect, it } from 'vitest'
import { createSourceResolver, runResolveJob, type ResolveJob } from './sourceResolver'

const BUNDLE_PATH = '/Applications/Synthetic.app/Contents/Resources/app.asar/dist/renderer/assets/index-CYDDHqBo.js'
const BUNDLE = 'file://' + BUNDLE_PATH
// Generated line 2 (0-based 1), column 0 → source 0, line 10 (0-based 9), column 0.
const MAP = JSON.stringify({ version: 3, sources: ['../../src/renderer/synthetic/Board.tsx'], names: [], mappings: ';AASA' })
const TEXT = 'const a = 1\nfunction layoutCards() {}\n'

function resolver(files: Record<string, string>, run?: (job: ResolveJob) => Promise<ReturnType<typeof runResolveJob> | undefined>) {
  const reads: string[] = []
  const resolve = createSourceResolver({
    read: async path => { reads.push(path); return files[path] },
    run: run ?? (async job => runResolveJob(job)),
  })
  return { resolve, reads }
}

describe('source resolution', () => {
  it('T-U-24.3.15 a profile\'s bundle position is resolved through the map shipped beside the bundle', async () => {
    const { resolve, reads } = resolver({ [BUNDLE_PATH + '.map']: MAP })
    await expect(resolve.positions(BUNDLE, [{ line: 2, col: 1 }, { line: 7, col: 1 }])).resolves.toStrictEqual([
      { source: 'src/renderer/synthetic/Board.tsx', line: 10, col: 1 }, undefined,
    ])
    expect(reads).toStrictEqual([BUNDLE_PATH + '.map'])
  })

  it('T-U-24.3.14 a long frame\'s script, given by character position, gets its bundle line and its source', async () => {
    const { resolve, reads } = resolver({ [BUNDLE_PATH + '.map']: MAP, [BUNDLE_PATH]: TEXT })
    await expect(resolve.chars(BUNDLE, [TEXT.indexOf('function'), 3])).resolves.toStrictEqual([
      { line: 2, col: 1, original: { source: 'src/renderer/synthetic/Board.tsx', line: 10, col: 1 } },
      { line: 1, col: 4 },
    ])
    expect(reads.sort()).toStrictEqual([BUNDLE_PATH, BUNDLE_PATH + '.map'])
  })

  it('T-U-24.3.15 with no map (the main process\'s bundle), a page\'s address, or a failing worker, nothing is resolved and nothing else is read', async () => {
    const { resolve, reads } = resolver({})
    await expect(resolve.positions('file:///Users/synthetic/app/dist/main/index.js', [{ line: 1, col: 1 }])).resolves.toBeUndefined()
    await expect(resolve.positions('https://video.example/player.js', [{ line: 1, col: 1 }])).resolves.toBeUndefined()
    await expect(resolve.positions('http://localhost:5173/src/renderer/a.tsx', [{ line: 1, col: 1 }])).resolves.toBeUndefined()
    await expect(resolve.positions('file:///Users/synthetic/notes.txt', [{ line: 1, col: 1 }])).resolves.toBeUndefined()
    expect(reads).toStrictEqual(['/Users/synthetic/app/dist/main/index.js.map'])
    const failing = resolver({ [BUNDLE_PATH + '.map']: MAP }, async () => { throw new Error('synthetic worker failure') })
    await expect(failing.resolve.positions(BUNDLE, [{ line: 2, col: 1 }])).resolves.toBeUndefined()
  })
})
