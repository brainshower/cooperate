// A runtime request is counted per method; a file read or write also per kind of file, with the
// bytes read (the answer) or written (the request's data), never the path (REQ-073 AC1).
// Test Plan: journal-improvements §3.1
import { expect, test } from 'vitest'
import { countRuntimeAnswer } from './runtimeCounting'

function counters(on = true) {
  const runtime: unknown[][] = [], file: unknown[][] = []
  return { runtime, file, counters: { on, runtime: (...args: unknown[]) => { runtime.push(args) }, file: (...args: unknown[]) => { file.push(args) } } }
}
const session = '/synthetic/home/project/.cooperate/session.json'

test('T-U-24.3.16 a runtime request is counted by method, and a file call by kind of file with the bytes it moved', () => {
  const { runtime, file, counters: count } = counters()
  countRuntimeAnswer(count as never, 'file.writeFile', [session, '{"synthetic":true}'], 3, 20)
  countRuntimeAnswer(count as never, 'file.readFile', ['/synthetic/home/project/notes.md'], 2, 4000)
  countRuntimeAnswer(count as never, 'file.stat', [session], 1, 60)
  countRuntimeAnswer(count as never, 'search.query', ['synthetic'], 40, 900)
  expect(runtime).toStrictEqual([['file.writeFile', 20, 3], ['file.readFile', 4000, 2], ['file.stat', 60, 1], ['search.query', 900, 40]])
  expect(file).toStrictEqual([['write', 'session.json', 18, 3], ['read', 'workspace file', 4000, 2]])
  expect(JSON.stringify([runtime, file])).not.toContain('/synthetic')
})

test('T-U-24.3.16 nothing is counted with capture off', () => {
  const { runtime, file, counters: count } = counters(false)
  countRuntimeAnswer(count as never, 'file.writeFile', [session, 'x'], 3, 20)
  expect([...runtime, ...file]).toStrictEqual([])
})
