import { expect, vi, test } from 'vitest'
import { EventEmitter } from 'node:events'
const fake = vi.hoisted(() => ({ child: undefined as unknown }))
vi.mock('child_process', () => ({ spawn: vi.fn(() => fake.child) }))
import { runRipgrepSearch } from './engine'
test('T-I-021 ripgrep JSON preserves multibyte text and paths split across arbitrary stdout chunks', async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: Object.assign(new EventEmitter(), { end: vi.fn() }), kill: vi.fn() })
  fake.child = child
  const batch = vi.fn()
  let finish!: () => void
  const completed = new Promise<void>(resolve => { finish = resolve })
  runRipgrepSearch('rg', { query: 'résumé', isRegex: false, matchCase: false, wholeWord: false }, '/work', [], { onBatch: batch, onDone: (_stats, error) => { expect(error).toBeUndefined(); finish() } })
  const file = '/work/rénovation.txt'
  const events = [
    { type: 'begin', data: { path: { text: file } } },
    { type: 'match', data: { path: { text: file }, lines: { text: 'résumé\n' }, line_number: 1, submatches: [{ match: { text: 'résumé' }, start: 0, end: 8 }] } },
    { type: 'end', data: { path: { text: file } } },
  ]
  const bytes = Buffer.from(events.map(event => JSON.stringify(event)).join('\n') + '\n')
  for (let i = 0; i < bytes.length; i++) child.stdout.emit('data', bytes.subarray(i, i + 1))
  child.emit('close', 0)
  await completed
  expect(batch).toHaveBeenCalledWith([{ path: file, relativePath: 'rénovation.txt', lines: [{ line: 1, text: 'résumé', ranges: [{ start: 0, end: 6 }] }], matchCount: 1 }])
})
