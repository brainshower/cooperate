import { describe, expect, it } from 'vitest'
import { DATA_COMMANDS, DATA_COMMAND_NAMES, DATA_READ_COMMANDS, DATA_USAGE, DATA_WRITE_COMMANDS, parseWhere } from './dataCommands'

describe('DATA_COMMANDS', () => {
  it('T-U-095: defines every data command with the reference\'s positionals and options, plus backups and revert', () => {
    const shape = Object.fromEntries(DATA_COMMAND_NAMES.map(name => {
      const command = DATA_COMMANDS[name] as { fields: readonly string[]; optionalFields?: readonly string[]; options: Record<string, string>; required?: readonly string[] }
      return [name, [command.fields.join(' '), (command.optionalFields ?? []).join(' '), Object.keys(command.options).join(' '), (command.required ?? []).join(' ')]]
    }))
    expect(shape).toStrictEqual({
      list: ['', '', 'extension kind archived limit cursor', ''],
      describe: ['target', '', '', ''],
      show: ['item', '', '', ''],
      records: ['', 'item', 'extension kind where limit cursor', ''],
      read: ['item record', '', '', ''],
      history: ['item', '', 'record since limit cursor', ''],
      join: ['item', '', 'narrative', 'narrative'],
      new: ['extension name', '', 'kind description sources', ''],
      set: ['item', '', 'name description setting sources', ''],
      add: ['item kind', '', 'set body', ''],
      edit: ['item record', '', 'set unset body', ''],
      remove: ['item record', '', '', ''],
      attach: ['item record file', '', 'field', ''],
      detach: ['item record attachment', '', '', ''],
      apply: ['item ops', '', '', ''],
      archive: ['item', '', '', ''],
      restore: ['item', '', '', ''],
      backups: ['item', '', '', ''],
      revert: ['item backup', '', '', ''],
      sheets: ['', 'item', 'source file header', ''],
      switch: ['item source sheet', '', '', ''],
    })
  })

  it('T-U-095: has no delete, and sorts every command into read or write', () => {
    expect(DATA_COMMAND_NAMES).not.toContain('delete')
    expect(DATA_READ_COMMANDS).toStrictEqual(['list', 'describe', 'show', 'records', 'read', 'history', 'backups', 'sheets'])
    expect([...DATA_READ_COMMANDS, ...DATA_WRITE_COMMANDS].sort()).toStrictEqual([...DATA_COMMAND_NAMES].sort())
    for (const name of ['set', 'add', 'edit', 'remove', 'attach', 'detach', 'apply', 'archive', 'restore', 'revert', 'switch'] as const) expect(DATA_COMMANDS[name].needsControl).toBe(true)
    for (const name of ['join', 'new', ...DATA_READ_COMMANDS] as const) expect('needsControl' in DATA_COMMANDS[name]).toBe(false)
  })

  it('T-U-095: the usage text is the reference\'s block, built from the table', () => {
    expect(DATA_USAGE).toBe([
      'Usage: cooperate data <command> [args] [--json]',
      '  list [--extension e] [--kind k] [--archived] [--limit n] [--cursor c]',
      '  describe <extension|item>',
      '  show <item>',
      '  records <item> [--kind k] [--where f<op>v]... [--limit n] [--cursor c]',
      '  records --extension e --kind k [--where f<op>v]... [--limit n] [--cursor c]',
      '  read <item> <record>',
      '  history <item> [--record r] [--since time] [--limit n] [--cursor c]',
      '  join <item> --narrative <text>',
      '  new <extension> <name> [--kind k] [--description text] [--sources json]',
      '  set <item> [--name text] [--description text] [--setting key=value]... [--sources json]',
      '  add <item> <kind> [--set f=v]... [--body text|-]',
      '  edit <item> <record> [--set f=v]... [--unset f]... [--body text|-]',
      '  remove <item> <record>',
      '  attach <item> <record> <file> [--field f]',
      '  detach <item> <record> <attachment>',
      '  apply <item> -',
      '  archive <item> | restore <item>',
      '  backups <item>',
      '  revert <item> <backup>',
      '  sheets <item> --source s | sheets --file path [--header n]',
      '  switch <item> <source> <sheet>',
      '',
      '<item> is an id (itm_…) or an unambiguous name. Any agent can list, describe,',
      'show, read and see history; changing an item needs control (data join), except',
      'an item you made. Only the user deletes an item.',
    ].join('\n'))
  })

  it('T-U-095: --where reads every operator, and refuses what is not an expression', () => {
    expect(parseWhere('tags~pricing')).toStrictEqual({ field: 'tags', op: '~', value: 'pricing' })
    expect(parseWhere('created>=2026-11-05')).toStrictEqual({ field: 'created', op: '>=', value: '2026-11-05' })
    expect(parseWhere('x<=10')).toStrictEqual({ field: 'x', op: '<=', value: '10' })
    expect(parseWhere('x<10')).toStrictEqual({ field: 'x', op: '<', value: '10' })
    expect(parseWhere('x>10')).toStrictEqual({ field: 'x', op: '>', value: '10' })
    expect(parseWhere('color!=pink')).toStrictEqual({ field: 'color', op: '!=', value: 'pink' })
    expect(parseWhere('name=A = B')).toStrictEqual({ field: 'name', op: '=', value: 'A = B' })
    expect(parseWhere('pricing')).toBeNull()
    expect(parseWhere('=pink')).toBeNull()
    expect(parseWhere('')).toBeNull()
  })
})
