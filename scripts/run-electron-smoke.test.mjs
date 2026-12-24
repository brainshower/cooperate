import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Electron smoke launcher', () => {
  it('AUX-3.5.05 removes ELECTRON_RUN_AS_NODE before spawning Electron', () => {
    const source = readFileSync('scripts/run-electron-smoke.mjs', 'utf8')
    const deleteIndex = source.indexOf('delete env.ELECTRON_RUN_AS_NODE')
    const spawnIndex = source.indexOf("spawn(electron, ['.']")

    expect(deleteIndex).toBeGreaterThan(-1)
    expect(spawnIndex).toBeGreaterThan(deleteIndex)
  })
})
