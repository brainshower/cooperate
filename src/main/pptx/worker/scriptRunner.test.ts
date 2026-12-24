// PPTX Presentations — script runner (REQ-007). Test Plan §4.2.4.
import { describe, expect, it } from 'vitest'
import { LOG_MAX_CHARS, LOG_MAX_LINES, runScript } from './scriptRunner'

const inputs = { deck: { name: 'deck' }, PptxTs: class {}, Presentation: class {}, readImage: async () => new Uint8Array([7]) }

describe('script runner (REQ-007)', () => {
  it('T-U-034 strips TypeScript types and runs the default export', async () => {
    const out = await runScript('export default async ({ deck }: { deck: { name: string } }): Promise<string> => { const n: number = 2; return deck.name + n }', inputs)
    expect(out.returned).toBe('deck2')
  })

  it('T-U-034 reports a syntax error as pptx/script-syntax', async () => {
    await expect(runScript('export default () => { let = ; }', inputs)).rejects.toMatchObject({ code: 'pptx/script-syntax' })
  })

  it.each([
    ['import x from "fs"\nexport default () => x'],
    ['import "fs"\nexport default () => 1'],
    ['export default async () => (await import("fs")).readFileSync'],
    ['export * from "fs"\nexport default () => 1'],
    ['export * as fs from "fs"\nexport default () => 1'],
    ['export default () => require("fs")'],
  ])('T-U-035 refuses %j with pptx/script-import', async source => {
    await expect(runScript(source, inputs)).rejects.toMatchObject({ code: 'pptx/script-import' })
  })

  it('T-U-036 gives the script no require, process, fetch or Buffer', async () => {
    const out = await runScript('export default () => [typeof process, typeof fetch, typeof Buffer, typeof globalThis.process, typeof globalThis.require]', inputs)
    expect(out.returned).toStrictEqual(['undefined', 'undefined', 'undefined', 'undefined', 'undefined'])
  })

  it('T-U-036 sends console and log to the result, capped', async () => {
    const out = await runScript(`export default ({ log }) => { console.log("a", 1); log({ b: 2 }); for (let i = 0; i < 300; i++) log("x".repeat(${LOG_MAX_CHARS + 50})) }`, inputs)
    expect(out.log[0]).toBe('a 1')
    expect(out.log[1]).toBe('{"b":2}')
    expect(out.log).toHaveLength(LOG_MAX_LINES)
    expect(out.log[5]!).toHaveLength(LOG_MAX_CHARS)
  })

  it('T-U-036 passes readImage through', async () => {
    const out = await runScript('export default async ({ readImage }) => Array.from(await readImage("logo.png"))', inputs)
    expect(out.returned).toStrictEqual([7])
  })

  it('T-U-037 a thrown error becomes pptx/script-error', async () => {
    await expect(runScript('export default () => { throw new Error("boom") }', inputs)).rejects.toMatchObject({ code: 'pptx/script-error', message: 'boom' })
  })

  it.each([['export const x = 1'], ['export default 42']])('T-U-038 %j is refused with pptx/script-shape', async source => {
    await expect(runScript(source, inputs)).rejects.toMatchObject({ code: 'pptx/script-shape' })
  })

  it('T-U-039 leaves out a return value that is not JSON, with a warning', async () => {
    const out = await runScript('export default () => { const a = {}; a.self = a; return a }', inputs)
    expect(out.returned).toBeUndefined()
    expect(out.warnings).toHaveLength(1)
  })

  it('stops a synchronous loop with pptx/timeout', async () => {
    await expect(runScript('while (true) {}\nexport default () => 1', inputs, { timeoutMs: 50 })).rejects.toMatchObject({ code: 'pptx/timeout' })
  })
})
