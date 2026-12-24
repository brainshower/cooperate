// =============================================================================
// `cate extension <command>`, the `extension_<command>` tools and the
// `cate.extension.<command>` host methods come from this one table
// (Extensions Requirements REQ-024; the research's command reference).
// There is no remove: only the user removes an extension.
// =============================================================================

import { BRAND } from './brand'
import type { CommandDefinition } from './dataCommands'
import { cliText } from './i18n/cliText'

export const EXTENSION_COMMANDS = {
  call: { fields: ['extension', 'action'], options: {input: 'object', item: 'text', dryRun: 'flag', limit: 'int', cursor: 'text'}, required: ['input'], access: 'write',
    usage: 'call <extension> <action> [--input json] [--item item] [--dry-run] [--limit n] [--cursor c]',
    description: 'Run an installed extension action with its JSON input. For undo pass {change}; refresh uses {}. With several items, give its name or id. dryRun checks the plan without writing. An action that returns records gives 50 at a time (limit, at most 200); pass its next as cursor for the rest.' },
  list: { fields: [], options: {}, access: 'read',
    usage: 'list',
    description: 'List the installed extensions: id, name, version, when to use each, where its source is, and what it can access. Call this before building a new extension, so you extend one that already does the job instead.' },
  describe: { fields: ['extension'], options: {action: 'text'}, access: 'read',
    usage: 'describe <extension> [--action <action>]',
    description: 'Get the help for an installed extension or one action. Its actions, inputs, returns, errors, examples and skills come from the installed schema.' },
  add: { fields: ['folder'], options: {notes: 'text'}, access: 'write',
    usage: 'add <folder> [--notes <text>]',
    description: 'Install the extension in a folder, or replace the installed one with the same id. Include notes for the changelog, one major change per line, up to five lines of 160 characters each. The folder is checked first and every problem comes back in detail. A new extension, or one gaining access, shows a card in the chat for the user to approve: the result is then "pending" and you are told the outcome when the user answers. "installed" means no approval was needed; "unchanged" means the code is the same.' },
  history: { fields: ['extension'], options: { limit: 'int', cursor: 'text' }, access: 'read',
    usage: 'history <extension> [--limit n] [--cursor c]',
    description: 'Read the installed version changelog of an extension, newest first. Returns 10 versions by default, up to 50. Pass next as cursor to read older entries. An empty notes list means no summary was provided. Versions before firstRecordedVersion predate recording. Summarize the recorded notes when the user asks what changed.' },
  open: { fields: ['target'], options: { record: 'text', show: 'flag', fit: 'flag' }, access: 'write',
    usage: 'open <extension|item> [--record r] [--show] [--fit]',
    description: `Open an item beside this chat without taking focus. Set fit to size a supported canvas panel to its contents and place it without overlapping other panels. ${BRAND.name} may pan or zoom to show the fitted panel. Check fit.status and fit.capped in the result. Set show to focus the panel; with record, ask the extension to center and highlight that record. Check recordShown before saying the record is visible. target is an item, or an extension whose kind is single.` },
  reload: { fields: ['extension'], options: {}, access: 'write',
    usage: 'reload <extension>',
    description: 'Reload every open panel of an extension in place with its current code. After an update, run extension_screenshot successfully at two different widths in separate calls, and call extension_logs for that version before reloading.' },
  screenshot: { fields: ['extension'], options: { item: 'text', width: 'int', theme: 'text', out: 'text' }, access: 'read',
    usage: 'screenshot <extension> [--item i] [--width N] [--theme light|dark|<theme-id>] [--out path]',
    description: 'Render an extension\'s panel off-screen and return a PNG plus console errors, failed loads and a text outline. Nothing opens for the user. With item it shows that item, read-only; otherwise a sample item made from the extension\'s own sample data. Check at least two widths.' },
  logs: { fields: ['extension'], options: { since: 'text', limit: 'int' }, access: 'read',
    usage: 'logs <extension> [--since time] [--limit n]',
    description: 'What an extension\'s open panels and server reported: console warnings and errors, failed loads, crashes and server output, newest last. Without since, the newest entries (50, or limit, up to 200). With since, the first of the entries after that time, so asking again with the last entry\'s time reads on through everything kept.' },
} as const satisfies Record<string, CommandDefinition>

export type ExtensionCommand = keyof typeof EXTENSION_COMMANDS
export const EXTENSION_COMMAND_NAMES = Object.keys(EXTENSION_COMMANDS) as ExtensionCommand[]

/** Spellings of removing an extension: only the user does that (INV-01), so the host refuses
 *  these with `human-only` and the CLI forwards them to be refused. */
export const EXTENSION_REMOVE_SPELLINGS: readonly string[] = ['remove', 'delete', 'uninstall']

export const EXTENSION_SCREENSHOT_WIDTH = { min: 200, max: 2400, default: 600 } as const
export const EXTENSION_LOGS_LIMIT = { default: 50, max: 200 } as const

/** The panel id of a render made for `extension screenshot`: never a panel the user has. */
export const SCREENSHOT_PANEL_PREFIX = 'shot_'
export const isScreenshotPanelId = (panelId: unknown): boolean => typeof panelId === 'string' && panelId.startsWith(SCREENSHOT_PANEL_PREFIX)

/** `<command> extension --help`: the text lives in the CLI resources; the command lines come from the table. */
export const EXTENSION_USAGE = cliText('help.extension', {
  commands: EXTENSION_COMMAND_NAMES.map(name => `  ${EXTENSION_COMMANDS[name].usage}`).join('\n'),
})

