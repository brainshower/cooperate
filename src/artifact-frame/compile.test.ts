import { describe, expect, it } from 'vitest'
import { compileArtifact, requiredModules } from './compile'

describe(compileArtifact, () => {
  it('T-U-005 compiles a .jsx artifact with a default export to CommonJS and lists its imports', () => {
    const result = compileArtifact([
      'import { useState } from "react"',
      'import { Button } from "@/components/ui/button"',
      'import { useArtifactData } from "artifact"',
      'export const data = { count: 0 }',
      'export default function Counter() { const [n, setN] = useState(0); const [d] = useArtifactData(); return <Button title={String(d.count)} onClick={() => setN(n + 1)}>{n}</Button> }',
    ].join('\n'))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.code).toContain('exports.default')
    expect(result.code).toContain('exports.data')
    expect(result.requires).toStrictEqual(['react/jsx-runtime', 'react', '@/components/ui/button', 'artifact'])
  })

  it('T-U-005 tolerates TypeScript annotations', () => {
    const result = compileArtifact('type Row = { name: string }\nexport default function T({ rows }: { rows: Row[] }) { return <ul>{rows.map(r => <li key={r.name}>{r.name}</li>)}</ul> }')
    expect(result.ok).toBe(true)
  })

  it('T-U-005 a syntax error returns the compiler message and line', () => {
    const result = compileArtifact('export default function Broken() {\n  return (\n    <div>\n      {items.map(i => <span>{i}</span>}\n    </div>\n  )\n}')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.message.length).toBeGreaterThan(3)
    expect(result.line).toBe(4)
  })

  it('finds every required module once, in first-use order', () => {
    expect(requiredModules("var a = require('x'); var b = require(\"y\"); require('x')")).toStrictEqual(['x', 'y'])
    expect(requiredModules('no requires here')).toStrictEqual([])
  })
})

describe('the module loader is hidden from artifact code', () => {
  it('rewrites import requires and shadows require on the first line', async () => {
    const { compileArtifact, ARTIFACT_REQUIRE } = await import('./compile')
    const result = compileArtifact('import { Card } from "@/components/ui/card"\nexport const used = Card\nexport default function A() { return typeof require }')
    if (!result.ok) throw new Error(result.message)
    expect(result.requires).toStrictEqual(['@/components/ui/card'])
    expect(result.code.startsWith('"use strict";var require = void 0; ')).toBe(true)
    expect(result.code).not.toMatch(/\brequire\(/)
    expect(result.code).toContain(`${ARTIFACT_REQUIRE}(`)
    const module = { exports: {} as Record<string, unknown> }
    const loader = (id: string) => (id === 'react/jsx-runtime' ? { jsx: () => null } : { Card: () => null })
    new Function(ARTIFACT_REQUIRE, 'module', 'exports', result.code)(loader, module, module.exports)
    expect((module.exports.default as () => string)()).toBe('undefined')
  })
})
