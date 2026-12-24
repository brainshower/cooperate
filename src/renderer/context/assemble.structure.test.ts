// T-U-019 — the assembler's purity boundary (REQ-007 AC3, INV-02), enforced by
// reading the source rather than trusting the test environment: a test file
// that assigned `globalThis.window` by hand could hide a DOM dependency.
// Test Plan: context-service §4.1.7
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const BANNED_IMPORTS = [
  'stores/',
  "'react'",
  '"react"',
  "'react-dom",
  '"react-dom',
  "'electron",
  '"electron',
  'ipc-channels',
  'electronAPI',
  'zustand',
]

describe('assemble.ts structure', () => {
  const source = fs.readFileSync(path.resolve(__dirname, 'assemble.ts'), 'utf8')
  const importLines = [
    ...(source.match(/^\s*(?:import|export)\b[\s\S]*?\bfrom\s+['"][^'"]+['"]/gm) ?? []),
    ...(source.match(/\brequire\([^)]*\)/g) ?? []),
  ]

  it('T-U-019 imports only the shared contract — never stores, React, react-dom, electron or IPC', () => {
    expect(importLines.length).toBeGreaterThan(0)
    for (const line of importLines) {
      for (const banned of BANNED_IMPORTS) expect(line, line).not.toContain(banned)
      expect(line, line).toMatch(/shared\/contextCapture/)
    }
  })

  it('T-U-019 never references window., document., navigator. or process.', () => {
    const code = source.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(code).not.toMatch(/\bwindow\./)
    expect(code).not.toMatch(/\bdocument\./)
    expect(code).not.toMatch(/\bnavigator\./)
    expect(code).not.toMatch(/\bprocess\./)
    expect(code).not.toMatch(/\bDate\.now\(|new Date\(\)/)
  })
})
