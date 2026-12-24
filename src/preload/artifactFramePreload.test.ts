import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ARTIFACT_FRAME_CHANNEL } from '../shared/artifacts'

const source = readFileSync(new URL('./artifactFrame.ts', import.meta.url), 'utf8')

describe('artifact frame preload', () => {
  it('uses the shared frame channel name and imports nothing but electron', () => {
    expect(source).toContain(`const ARTIFACT_FRAME_CHANNEL = '${ARTIFACT_FRAME_CHANNEL}'`)
    const imports = [...source.matchAll(/^import .* from '([^']+)'/gm)].map(match => match[1])
    expect(imports).toStrictEqual(['electron'])
  })

  it('T-U-004 exposes only the artifactHost channel to the page', () => {
    const exposed = [...source.matchAll(/exposeInMainWorld\('([^']+)'/g)].map(match => match[1])
    expect(exposed).toStrictEqual(['artifactHost'])
    expect(source).not.toMatch(/ipcRenderer\.invoke|require\(/)
  })
})
