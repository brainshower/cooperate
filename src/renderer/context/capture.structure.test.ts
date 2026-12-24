// T-U-017 — the pipeline and assembler contain no switch or if-chain on panel
// type (REQ-006 AC4, INV-10): context support is resolved from the registry.
// Test Plan: context-service §4.1.6
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const FILES = ['capture.ts', 'assemble.ts', 'liveReads.ts']

describe('capture pipeline structure', () => {
  for (const file of FILES) {
    it(`T-U-017 ${file} never branches on panel.type`, () => {
      const source = fs.readFileSync(path.resolve(__dirname, file), 'utf8')
        .replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
      expect(source).not.toMatch(/switch\s*\(\s*[\w.]*\.type\s*\)/)
      expect(source).not.toMatch(/\.type\s*===?\s*'(?:terminal|browser|editor|canvas|cateAgent|document|extension|kanban|map|search|contextReadout)'/)
      expect(source).not.toMatch(/'(?:terminal|browser|editor|canvas|cateAgent|document|extension|kanban|map|search|contextReadout)'\s*===?\s*[\w.]*\.type/)
      expect(source).not.toMatch(/case\s+'(?:terminal|browser|editor|canvas|cateAgent|document|extension|kanban|map|search|contextReadout)'/)
    })
  }
  it('T-U-017 the pipeline resolves contributors through the registry field', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'liveReads.ts'), 'utf8')
    expect(source).toContain('.describeContext')
  })
})
