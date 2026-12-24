import { describe, expect, it } from 'vitest'
import { descendants, parseFootprint, parseProcessTable, summarize } from './agent-footprint.mjs'

describe('agent footprint parsing', () => {
  it('reads current physical footprint, not peak or resident size', () => {
    expect(parseFootprint('Physical footprint:         82.5M\nPhysical footprint (peak): 110M\n')).toBe(82.5)
    expect(parseFootprint('Physical footprint: 1024K\n')).toBe(1)
    expect(parseFootprint('Physical footprint: 1.5G\n')).toBe(1536)
    expect(parseFootprint('Physical footprint: 1048576B\n')).toBe(1)
    expect(parseFootprint('Physical footprint (peak): 100M\n')).toBeNull()
    expect(parseFootprint('vmmap: process no longer exists')).toBeNull()
  })

  it('finds only descendants and preserves wrappers as separate processes', () => {
    const rows = parseProcessTable(' PID PPID\n 21 1\n22 21\n23 22\n24 1\n25 23\ngarbage\n')
    expect(descendants(rows, 21)).toStrictEqual([22, 23, 25])
    expect(descendants(rows, 24)).toStrictEqual([])
  })

  it('reports median and full range without replacing missing measurements with zero', () => {
    expect(summarize([81, 99, 80])).toStrictEqual({ median: 81, min: 80, max: 99 })
    expect(summarize([1, 2, 3, 4])).toStrictEqual({ median: 2.5, min: 1, max: 4 })
    expect(summarize([null, 80, 81])).toStrictEqual({ median: null, min: null, max: null })
  })
})
