import { describe, expect, it } from 'vitest'
import { EXTENSION_COMMANDS, EXTENSION_COMMAND_NAMES, EXTENSION_USAGE } from './extensionCommands'

describe('EXTENSION_COMMANDS', () => {
  it('T-U-067: has the extension commands with the reference\'s positionals and options', () => {
    expect(Object.fromEntries(EXTENSION_COMMAND_NAMES.map(name => [name, [EXTENSION_COMMANDS[name].fields.join(' '), Object.entries(EXTENSION_COMMANDS[name].options).map(([option, kind]) => `${option}:${kind}`).join(' ')]]))).toStrictEqual({
      call: ['extension action', 'input:object item:text dryRun:flag limit:int cursor:text'],
      list: ['', ''],
      describe: ['extension', 'action:text'],
      add: ['folder', 'notes:text'],
      history: ['extension', 'limit:int cursor:text'],
      open: ['target', 'record:text show:flag fit:flag'],
      reload: ['extension', ''],
      screenshot: ['extension', 'item:text width:int theme:text out:text'],
      logs: ['extension', 'since:text limit:int'],
    })
  })

  it('T-U-067: has no remove or delete: only the user removes an extension', () => {
    expect(EXTENSION_COMMAND_NAMES).not.toContain('remove')
    expect(EXTENSION_COMMAND_NAMES).not.toContain('delete')
  })

  it('T-U-067: the usage text is the reference\'s block, built from the table', () => {
    expect(EXTENSION_USAGE).toBe([
      'Usage: cooperate extension <command> [args] [--json]',
      '  call <extension> <action> [--input json] [--item item] [--dry-run] [--limit n] [--cursor c]',
      '  list',
      '  describe <extension> [--action <action>]',
      '  add <folder> [--notes <text>]',
      '  history <extension> [--limit n] [--cursor c]',
      '  open <extension|item> [--record r] [--show] [--fit]',
      '  reload <extension>',
      '  screenshot <extension> [--item i] [--width N] [--theme light|dark|<theme-id>] [--out path]',
      '  logs <extension> [--since time] [--limit n]',
      '',
      '<extension> is an id (sticky-board) or a name. add installs or replaces after the',
      'user approves on the card in the chat. Only the user removes an extension.',
    ].join('\n'))
  })
})
