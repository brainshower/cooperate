// =============================================================================
// `cate data <command>`, the `data_<command>` tools, `cate.data.<command>` host
// methods and `window.cate.data.<command>` all come from this one table
// (Extensions Requirements REQ-036; the research's command reference).
// There is no delete: only the user deletes an item.
// =============================================================================

import { cliText } from './i18n/cliText'

/** How an option's value is read.
 *  - `text` / `int`: one value.
 *  - `flag`: present or not.
 *  - `set`: `--set field=value`, repeatable, gathered into `set` (an object);
 *    `--set -` reads the whole object as JSON from stdin.
 *  - `unset`: `--unset field`, repeatable, gathered into `unset` (a list).
 *  - `where`: `--where field<op>value`, repeatable, gathered into `where` (a list).
 *  - `setting`: `--setting key=value`, repeatable, gathered into `settings` (an object).
 *  - `body`: text, or `-` for stdin. */
export type CommandOptionKind = 'text' | 'int' | 'flag' | 'set' | 'unset' | 'where' | 'setting' | 'body' | 'object'

export interface CommandDefinition {
  /** Positionals, in order. */
  fields: readonly string[]
  /** Positionals that may be left out (after `fields`). */
  optionalFields?: readonly string[]
  options: Readonly<Record<string, CommandOptionKind>>
  /** Options that must be given. */
  required?: readonly string[]
  /** The usage line, without the leading spaces. */
  usage: string
  /** Whether it changes anything (pause and permission lists). */
  access: 'read' | 'write'
  /** Whether an agent needs control of the item. */
  needsControl?: boolean
  /** What the tool tells the model. */
  description: string
}

const paging = { limit: 'int', cursor: 'text' } as const

export const DATA_COMMANDS = {
  list: { fields: [], options: { extension: 'text', kind: 'text', archived: 'flag', ...paging }, access: 'read',
    usage: 'list [--extension e] [--kind k] [--archived] [--limit n] [--cursor c]',
    description: 'List every item in this workspace, newest change first: what extensions saved, and boards, maps and artifacts (extension "board", "map" or "artifact"; work on those with their own tools). Each has its id, name, extension, kind, record count, where it is saved, whether it is open, read-only or archived, and whether you control it.' },
  describe: { fields: ['target'], options: {}, access: 'read',
    usage: 'describe <extension|item>',
    description: 'Describe an extension (or the extension of an item): its guide, its kinds of item with the actions each allows, and each kind of record with its fields, types and allowed values. Read this before changing its data.' },
  show: { fields: ['item'], options: {}, access: 'read',
    usage: 'show <item>',
    description: 'Show one item: its settings, how many records of each kind it holds, where it is saved, and its state.' },
  records: { fields: [], optionalFields: ['item'], options: { extension: 'text', kind: 'text', where: 'where', ...paging }, access: 'read',
    usage: 'records <item> [--kind k] [--where f<op>v]... [--limit n] [--cursor c]',
    description: 'List the records in one item, or (with extension and kind instead of item) every record of that kind across the extension\'s items. Each record includes its fields and a first-line summary. Use where with declared fields or id, kind, created and updated, e.g. "tags~pricing" or "created>=2026-11-05". To search record text, use workspace_search with mode "literal" and kinds ["extension"].' },
  read: { fields: ['item', 'record'], options: {}, access: 'read',
    usage: 'read <item> <record>',
    description: 'Read one record in full: every field, links with their labels, the text and attachments.' },
  history: { fields: ['item'], options: { record: 'text', since: 'text', ...paging }, access: 'read',
    usage: 'history <item> [--record r] [--since time] [--limit n] [--cursor c]',
    description: 'Who changed what in an item, newest first: the agent, the user, or the user through another extension.' },
  join: { fields: ['item'], options: { narrative: 'text' }, required: ['narrative'], access: 'write',
    usage: 'join <item> --narrative <text>',
    description: 'Ask the user for control of an item so you can change it, with one sentence saying what you want to do. The request is pending until the user answers; wait for the answer instead of asking again.' },
  new: { fields: ['extension', 'name'], options: { kind: 'text', description: 'text', sources: 'object' }, access: 'write',
    usage: 'new <extension> <name> [--kind k] [--description text] [--sources json]',
    description: 'Make a new item of an installed extension. It opens beside this chat without taking focus, and you control it. Give kind when the extension has more than one. For file sources, pass sources as source IDs mapped to the paths chosen in this chat’s file questions after agreeing on the layout. For a server source, pass the serverId and dataset selected in this chat’s server question.' },
  set: { fields: ['item'], options: { name: 'text', description: 'text', setting: 'setting', sources: 'object' }, access: 'write', needsControl: true,
    usage: 'set <item> [--name text] [--description text] [--setting key=value]... [--sources json]',
    description: 'Change an item\'s name, description or declared settings. Only what you give changes.' },
  add: { fields: ['item', 'kind'], options: { set: 'set', body: 'body' }, access: 'write', needsControl: true,
    usage: 'add <item> <kind> [--set f=v]... [--body text|-]',
    description: 'Add a record of a kind to an item: its fields (set) and its text (body). Returns the record with its id.' },
  edit: { fields: ['item', 'record'], options: { set: 'set', unset: 'unset', body: 'body' }, access: 'write', needsControl: true,
    usage: 'edit <item> <record> [--set f=v]... [--unset f]... [--body text|-]',
    description: 'Change a record. Only the fields you name change; unset clears optional fields.' },
  remove: { fields: ['item', 'record'], options: {}, access: 'write', needsControl: true,
    usage: 'remove <item> <record>',
    description: 'Delete one record. Records that link to it then show the link as missing; the result says how many.' },
  attach: { fields: ['item', 'record', 'file'], options: { field: 'text' }, access: 'write', needsControl: true,
    usage: 'attach <item> <record> <file> [--field f]',
    description: 'Attach a file (an image, say) to a record. The file is copied into the item\'s folder. With field, it is put in that declared file field.' },
  detach: { fields: ['item', 'record', 'attachment'], options: {}, access: 'write', needsControl: true,
    usage: 'detach <item> <record> <attachment>',
    description: 'Take an attachment off a record and delete the copy.' },
  apply: { fields: ['item', 'ops'], options: {}, access: 'write', needsControl: true,
    usage: 'apply <item> -',
    description: 'Several adds, edits and removes in one item, all or none; an open panel updates once. ops is a list of { op: "add", kind, set?, body?, ref? }, { op: "edit", record, set?, unset?, body? } and { op: "remove", record }. A later op points at an added record as "$<ref>".' },
  archive: { fields: ['item'], options: {}, access: 'write', needsControl: true,
    usage: 'archive <item>',
    description: 'Put a whole item away. It stays on disk and can be restored. You cannot delete an item; only the user can.' },
  restore: { fields: ['item'], options: {}, access: 'write', needsControl: true,
    usage: 'restore <item>',
    description: 'Bring an archived item back.' },
  backups: { fields: ['item'], options: {}, access: 'read',
    usage: 'backups <item>',
    description: 'List the copies kept of an item from before each data upgrade, newest first.' },
  revert: { fields: ['item', 'backup'], options: {}, access: 'write', needsControl: true,
    usage: 'revert <item> <backup>',
    description: 'Put an item back to one of its copies from before an upgrade (see data_backups), then update it to the installed format. Only when the user asks.' },
  sheets: { fields: [], optionalFields: ['item'], options: { source: 'text', file: 'text', header: 'int' }, access: 'read',
    usage: 'sheets <item> --source s | sheets --file path [--header n]',
    description: 'Read only: the sheets of an Excel workbook and which of them look alike (the same column headings in the same order), with lookAlike: each group\'s sheets and latest, the sheet whose name carries the latest date, or null. With file, a workbook the user chose in this chat\'s file question, before there is a contract; header is the row the column headings are on (1 by default). With item and source, a connected source: the engine\'s discovery on the sheet the item uses, that sheet, and offered, a look-alike sheet the user was asked about and hasn\'t answered.' },
  switch: { fields: ['item', 'source', 'sheet'], options: {}, access: 'write', needsControl: true,
    usage: 'switch <item> <source> <sheet>',
    description: 'Switch one of an item\'s workbook sources to the look-alike sheet the user was offered (data_sheets shows it as offered), only once the user has agreed to it with you. The extension\'s tests run on that sheet first; if they fail, nothing changes and the result says why. Either way the user isn\'t asked about that sheet again.' },
} as const satisfies Record<string, CommandDefinition>

export type DataCommand = keyof typeof DATA_COMMANDS
export const DATA_COMMAND_NAMES = Object.keys(DATA_COMMANDS) as DataCommand[]
export const DATA_READ_COMMANDS = DATA_COMMAND_NAMES.filter(name => DATA_COMMANDS[name].access === 'read')
export const DATA_WRITE_COMMANDS = DATA_COMMAND_NAMES.filter(name => DATA_COMMANDS[name].access === 'write')

/** Any spelling of deleting a whole item: no agent-facing command does it (INV-01), so the host
 *  refuses these with `human-only` and the CLI forwards them to be refused. `remove` deletes one
 *  record and is not one of them. */
const DELETE_SPELLING = /delete|destroy|erase|purge|^(remove|rm|drop|trash)[-_ ]?(item|board|all)s?$/i
export const isItemDeleteSpelling = (command: string): boolean => DELETE_SPELLING.test(command)

export const DATA_LIMIT_DEFAULT = 50
export const DATA_LIMIT_MAX = 200
export const DATA_APPLY_MAX_OPS = 500
export const WHERE_OPERATORS = ['!=', '<=', '>=', '=', '<', '>', '~'] as const
export type WhereOperator = (typeof WHERE_OPERATORS)[number]

/** `tags~pricing` → field, operator, value. Null when it isn't one. */
export function parseWhere(expression: string): { field: string; op: WhereOperator; value: string } | null {
  const match = /^([A-Za-z][A-Za-z0-9_]*)\s*(!=|<=|>=|=|<|>|~)(.*)$/.exec(expression.trim())
  return match ? { field: match[1]!, op: match[2] as WhereOperator, value: match[3]!.trim() } : null
}

/** `<command> data --help`: the text lives in the CLI resources; the command lines come from the table. */
export const DATA_USAGE = cliText('help.data', {
  commands: DATA_COMMAND_NAMES.filter(name => name !== 'restore').flatMap(name => {
    if (name === 'records') return [`  ${DATA_COMMANDS.records.usage}`, '  records --extension e --kind k [--where f<op>v]... [--limit n] [--cursor c]']
    if (name === 'archive') return ['  archive <item> | restore <item>']
    return [`  ${DATA_COMMANDS[name].usage}`]
  }).join('\n'),
})
