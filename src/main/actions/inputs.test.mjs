import { expect, it, vi } from 'vitest'
import { runAction } from './runner'
import { checkText } from '../../shared/extensionCheckText'

const rows = [{ id: 'Jane' }]
function call(inputs, values, source = {}) {
  const contacts = {
    spec: () => ({ kind: 'spreadsheet' }), read: () => rows, snapshot: () => ({}), ...source,
  }
  const action = { access: 'read', uses: ['contacts'], inputs }
  const ext = { schema: { id: 'crm', actions: { find: action } }, code: { find: input => ({ result: input }) } }
  return runAction(ext, 'find', values, { contacts }, { ctx: { today: '2026-11-26', now: '2026-11-26T16:30:00Z' } })
}

it('T-U-088 checks all input types and applies clock defaults only to dates', async () => {
  const inputs = {
    'last-contacted': { type: 'date', default: 'today' }, instant: { type: 'date', default: 'now' },
    name: { type: 'text', default: 'today' }, notes: { type: 'markdown' }, file: { type: 'file' },
    count: { type: 'number' }, flag: { type: 'yesno' }, color: { type: 'choice', allowed: ['blue'] },
    person: { type: 'record', in: 'contacts' }, group: { type: 'list', of: 'record', in: 'contacts' },
    metadata: { type: 'object', fields: { size: { type: 'number' } } },
  }
  const values = { notes: 'line one\nline two', file: '/some/file', count: 4, flag: true, color: 'blue',
    person: 'jAnE', group: ['jane'], metadata: { size: 3 } }
  expect((await call(inputs, values)).result).toEqual({ ...values, 'last-contacted': '2026-11-26', instant: '2026-11-26T16:30:00Z', name: 'today' })
  await expect(call(inputs, { instant: '2026-11-26T16:30:00Z' })).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(call(inputs, { group: ['missing'] })).rejects.toMatchObject({ code: 'not-found' })
})
it('T-U-089 reads live allowed values and rejects a fractional whole number', async () => {
  const allowed = vi.fn().mockReturnValueOnce({ color: ['red'] }).mockReturnValue({ color: ['red', 'blue'] })
  const inputs = { label: { type: 'choice', from: 'contacts.color' }, count: { type: 'number', whole: true } }
  await expect(call(inputs, { label: 'blue' }, { allowed })).rejects.toMatchObject({ code: 'invalid-input' })
  expect((await call(inputs, { label: 'blue' }, { allowed })).result.label).toBe('blue')
  await expect(call(inputs, { count: 2.5 }, { allowed })).rejects.toMatchObject({ code: 'invalid-input' })
})
it('T-U-090 reports invalid dates, unknown inputs and the index of a bad list item before the action runs', async () => {
  await expect(call({ day: { type: 'date' }, batch: { type: 'list', of: 'object', fields: { count: { type: 'number' } } } },
    { day: '2026-02-30', other: 1, batch: [{ count: 1 }, { count: 'bad' }] })).rejects.toMatchObject({
      code: 'invalid-input', message: expect.stringMatching(new RegExp(`other: ${checkText('schema.notAnInput')}.*day:.*batch\\[1\\]\\.count`)),
    })
})

it('T-U-030 a choice input in another case, on its own, in a list, in an object or from a source, is the allowed one', async () => {
  const inputs = {
    color: { type: 'choice', allowed: ['Blue', 'BLUE', 'Red'] }, many: { type: 'list', of: 'choice', allowed: ['Red', 'Green'] },
    meta: { type: 'object', fields: { size: { type: 'choice', allowed: ['Large'] }, note: { type: 'text' } } },
    rows: { type: 'list', of: 'object', fields: { size: { type: 'choice', allowed: ['Large'] } } },
    label: { type: 'choice', from: 'contacts.color' },
  }
  const source = { allowed: () => ({ color: ['Shelf A'] }) }
  expect((await call(inputs, { color: ' red', many: ['RED', 'green'], meta: { size: 'large', note: 'large' }, rows: [{ size: 'LARGE' }], label: 'shelf a' }, source)).result)
    .toEqual({ color: 'Red', many: ['Red', 'Green'], meta: { size: 'Large', note: 'large' }, rows: [{ size: 'Large' }], label: 'Shelf A' })
  expect((await call(inputs, { color: 'BLUE' }, source)).result.color).toBe('BLUE')
  for (const bad of [{ color: 'purple' }, { many: ['red', 'blue'] }, { meta: { size: 'small' } }, { label: 'shelf b' }, { color: 5 }])
    await expect(call(inputs, bad, source)).rejects.toMatchObject({ code: 'invalid-input' })
})
