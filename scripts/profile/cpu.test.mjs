import { it, expect } from 'vitest'
import { summarizeCpu, resolveFrame } from './cpu.mjs'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
it('counts optimization stack categories once per weighted sample, including nested Markdown parsers', () => {
  const frame = (functionName, url) => ({ functionName, url, lineNumber: 0, columnNumber: 0 })
  const result = summarizeCpu({ startTime: 0, endTime: 15000, nodes: [
    { id: 1, callFrame: frame('(root)', ''), children: [2, 4, 5, 6] },
    { id: 2, callFrame: frame('Markdown', '/src/agent/renderer/ChatMarkdown.tsx'), children: [3] },
    { id: 3, callFrame: frame('parse', '/node_modules/remark-parse/index.js') },
    { id: 4, callFrame: frame('restoreScroll', '/src/agent/renderer/ChatThread.tsx') },
    { id: 5, callFrame: frame('syncOverlayPositionObservers', '/src/renderer/panels/BrowserPanel.tsx') },
    { id: 6, callFrame: frame('attach', '/src/renderer/lib/terminal/terminalDom.ts') },
  ], samples: [2, 3, 4, 5, 6], timeDeltas: [1000, 2000, 3000, 4000, 5000] })
  expect(result.categories).toMatchObject({
    markdown: { inclusiveMs: 3, samples: 2 },
    chatScroll: { inclusiveMs: 3, samples: 1 },
    browserOverlaySync: { inclusiveMs: 4, samples: 1 },
    terminalAttach: { inclusiveMs: 5, samples: 1 },
  })
})
it('weights samples by deltas and deduplicates recursive function and file total time', () => {
  const frame = { functionName: 'work', url: '/a.js', lineNumber: 0, columnNumber: 0 }
  const result = summarizeCpu({ startTime: 0, endTime: 10000, nodes: [{ id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 }, children: [2] }, { id: 2, callFrame: frame, children: [3] }, { id: 3, callFrame: frame }], samples: [2, 3], timeDeltas: [3000, 7000] })
  expect(result.self[0]).toMatchObject({ functionName: 'work', selfMs: 10, totalMs: 10, selfShare: 1, totalShare: 1 })
  expect(result.files.find(f => f.file === '/a.js')).toMatchObject({ totalMs: 10, selfMs: 10 })
})
it('preserves missing sampling weights instead of fabricating time', () => {
  expect(() => summarizeCpu({ startTime: 0, endTime: 10, nodes: [], samples: [1], timeDeltas: [] })).toThrow(/delta/)
})
it('maps zero-based frame positions through an adjacent source map and marks absent maps', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cpu-map-'))
  try {
    const file = path.join(dir, 'bundle.js')
    writeFileSync(file, 'x();\n//# sourceMappingURL=bundle.js.map\n')
    writeFileSync(`${file}.map`, JSON.stringify({ version: 3, file: 'bundle.js', sources: ['original.ts'], sourcesContent: ['x();'], names: ['original'], mappings: 'AAAAA' }))
    expect(resolveFrame({ functionName: 'x', url: file, lineNumber: 0, columnNumber: 0 })).toMatchObject({ mapped: true, functionName: 'original', lineNumber: 0 })
    expect(resolveFrame({ functionName: 'x', url: '/missing.js', lineNumber: 12, columnNumber: 8 })).toMatchObject({ mapped: false, lineNumber: 12, columnNumber: 8 })
    writeFileSync(`${file}.map`, JSON.stringify({ version: 3, file: 'bundle.js', sources: ['original.ts'], sourcesContent: ['const restoreScroll = useCallback(() => {'], names: [], mappings: 'AAAA' }))
    expect(resolveFrame({ functionName: '', url: file, lineNumber: 0, columnNumber: 0 })).toMatchObject({ mapped: true, functionName: 'restoreScroll' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
it('computes active shares from non-idle samples, including GC, and handles all idle', () => {
  const frame = functionName => ({ functionName, url: '', lineNumber: -1, columnNumber: -1 })
  const p = { startTime: 0, endTime: 12000, nodes: [{ id: 1, callFrame: frame('(root)'), children: [2, 3, 4] }, { id: 2, callFrame: frame('(idle)') }, { id: 3, callFrame: frame('work') }, { id: 4, callFrame: frame('(garbage collector)') }], samples: [2, 3, 4], timeDeltas: [6000, 3000, 1000] }
  const s = summarizeCpu(p)
  expect(s).toMatchObject({ idleMs: 6, nonIdleMs: 4, idleShare: 0.5 })
  expect(s.self.find(r => r.functionName === 'work')).toMatchObject({ selfShare: 0.25, selfNonIdleShare: 0.75, totalNonIdleShare: 0.75 })
  expect(s.self.find(r => r.functionName === '(idle)').selfNonIdleShare).toBeNull()
  expect(s.total.find(r => r.functionName === '(root)').totalNonIdleShare).toBe(1)
  expect(summarizeCpu({ ...p, samples: [2], timeDeltas: [10000] }).self.every(r => r.selfNonIdleShare === null)).toBe(true)
})
