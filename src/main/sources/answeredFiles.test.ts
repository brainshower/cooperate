import { expect, test } from 'vitest'
import type { Interrupt } from '../../shared/types'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { knownExtension } from '../extensionData/testWorkspace'
import { answeredFiles } from './answeredFiles'

test('takes path, access and create mode only from the latest accepted question in this workspace and chat', () => {
  const ext = knownExtension(NOTES_MANIFEST)
  ext.declaration.sources = { people: { title: 'People', meaning: 'The contacts', kind: 'spreadsheet', formats: ['csv'], access: 'read-write', contract: 'people.json' } }
  const path = '/approved/people.csv'
  const record = { actor: { id: 'builder' }, workspaceId: 'workspace', source: 'ask_user', state: 'answered', resolution: 'accept', resolvedAt: 2,
    payload: { questions: [{ file: { title: 'People', extensionTitle: ext.name } }] }, answer: { choices: [[path, 'read', 'open']] } } as Interrupt
  const check = (records: Interrupt[], file = path) => answeredFiles(records, 'workspace', 'builder', ext, { people: file })
  expect(check([record])).toStrictEqual([{ id: 'people', path, access: 'read', create: false }])
  expect(check([{ ...record, answer: { choices: [[path, 'read-write', 'create']] } }])[0]).toMatchObject({ create: true, access: 'read-write' })
  for (const candidate of [{ ...record, workspaceId: 'other' }, { ...record, actor: { ...record.actor, id: 'other' } }, { ...record, state: 'pending' as const }])
    expect(() => check([candidate])).toThrow(/^Ask the user to choose People in a file question\.$/)
  expect(() => check([record], '/arbitrary')).toThrow(/^Ask the user to choose People in a file question\.$/)
  expect(() => check([record, { ...record, resolvedAt: 3, answer: { choices: [['/other', 'read', 'open']] } }])).toThrow(/^Ask the user to choose People in a file question\.$/)
})
