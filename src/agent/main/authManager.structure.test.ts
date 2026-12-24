// Test Plan: phase-3b-pi-runtime §4.1
import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    return entry.isDirectory() ? sourceFiles(file) : [file]
  }).filter((file) => /\.(?:ts|tsx)$/.test(file))
}

describe('OAuth imports', () => {
  it('T-U-3b.1.21 uses the provider API without the retired OAuth runtime entry point', () => {
    const src = path.resolve('src')
    const contents = sourceFiles(src).map((file) => fs.readFileSync(file, 'utf8')).join('\n')
    expect(contents).not.toContain(['@earendil-works/pi-ai', 'oauth'].join('/'))

    const authManager = fs.readFileSync(path.join(src, 'agent/main/authManager.ts'), 'utf8')
    expect(authManager).toContain('@earendil-works/pi-ai/compat')
    expect(authManager).toContain('@earendil-works/pi-ai/providers/all')
  })
})
