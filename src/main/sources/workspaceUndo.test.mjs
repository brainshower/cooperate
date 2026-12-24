import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, test } from 'vitest'
import { runAction } from '../actions/runner'
import { csvConnector } from './engines/csv/csvConnector'
import { readHistory } from '../extensionData/history'
import { localItemFs } from '../extensionData/itemFs'

test('T-U-077 a workspace runner change id undoes a positional remove after reconnect', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-undo-'))
  const file = join(dir, 'contacts.csv')
  const original = 'Id,Name\r\nsame,First\r\nsame,Second\r\n'
  const connect = () => csvConnector(file, {
    format: 'csv', headerRow: 1, identifier: 'id',
    fields: { id: { column: 'Id', type: 'text' }, name: { column: 'Name', type: 'text' } },
  })
  const ext = {
    schema: { id: 'crm', actions: { clean: { access: 'write', uses: ['contacts'] } } },
    code: { clean: () => ({ plan: { contacts: [{ op: 'remove', row: 3 }] } }) },
  }
  try {
    writeFileSync(file, original)
    const workspace = {
      workspaceRoot: dir, itemId: 'item', itemFolder: join(dir, 'item'), by: { kind: 'user', through: 'crm' },
      bindings: { contacts: { entryId: 'reg_contacts', path: file } },
    }
    const contacts = connect()
    expect(contacts.check().map(problem => problem.row)).toStrictEqual([2, 3])
    const result = await runAction(ext, 'clean', {}, { contacts }, { workspace })
    expect(result.change).toMatch(/^ch_/)
    expect(readFileSync(file, 'utf8')).toBe('Id,Name\r\nsame,First\r\n')
    await runAction(ext, 'undo', { change: result.change }, { contacts: connect() }, { workspace: { ...workspace } })
    expect(readFileSync(file, 'utf8')).toBe(original)
    expect((await readHistory(localItemFs(), workspace.itemFolder)).entries.map(e => e.change)).toStrictEqual([result.change, result.change])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
