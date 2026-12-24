import { formatActionHelp, formatExtensionHelp, type actionHelp, type extensionHelp } from './actionHelp'
import { cliPlural, cliText } from './i18n/cliText'
// =============================================================================
// What `cate extension <command>` prints for a person (Extensions REQ-024.4).
// Each layout follows its example in the research's command reference;
// `--json` prints the host result as it is and never comes through here.
// =============================================================================

import { formatDataHuman } from './dataFormat'

type Fields = Record<string, unknown>

const object = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {}
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
const count = (amount: number, one: string, many: string): string => `${amount} ${amount === 1 ? one : many}`

/** `2026-11-12T16:10:03Z` → `2026-11-12 16:10:03` (UTC, as the host sent it). */
function clock(at: unknown): string {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(text(at))
  return match ? `${match[1]} ${match[2]}` : text(at)
}

/** Rows with every column but the last padded to its widest cell. */
function columns(rows: string[][], gap = '  '): string[] {
  const widths: number[] = []
  for (const row of rows) row.forEach((cell, index) => { widths[index] = Math.max(widths[index] ?? 0, cell.length) })
  return rows.map(row => row.map((cell, index) => index === row.length - 1 ? cell : cell.padEnd(widths[index])).join(gap).trimEnd())
}

function extensionName(result: Fields): string {
  const extension = result.extension
  return text(result.name) || text(object(extension).name) || text(object(extension).id) || text(extension)
}

function formatList(result: Fields): string {
  const rows = list(result.extensions).map(object).map(extension => [text(extension.id), text(extension.name), `version ${text(extension.version)}`, text(extension.source)])
  return rows.length ? columns(rows).join('\n') : '(no extensions)'
}

function actionResultSummary(title: string, result: unknown): string {
  if (result == null) return cliText('extensionOutput.done', { title })
  if (Array.isArray(result)) return `${title}: ${cliPlural('extensionOutput.results', result.length)}`
  const fields = object(result)
  const details = Object.entries(fields).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
  const summary = typeof result !== 'object' ? String(result)
    : text(fields.id) || details.slice(0, 3).map(([key, value]) => `${key}: ${value}`).join(', ') || cliPlural('extensionOutput.results', 1)
  const line = summary.replace(/\s+/g, ' ').trim()
  return `${title}: ${line.length > 160 ? line.slice(0, 159) + '…' : line}`
}

function formatDescribe(result: Fields, args: Fields): string {
  if (result.usage && result.extension) return formatActionHelp(result as NonNullable<ReturnType<typeof actionHelp>>)
  const access = list(result.access).map(text).filter(Boolean)
  const version = text(result.version) || text(object(result.extension).version)
  return [
    formatDataHuman('describe', result, args),
    '',
    ...(text(result.source) ? [`Source: ${text(result.source)}`] : []),
    ...(version ? [`Version: ${version}`] : []),
    ...(access.length ? ['Access', ...access.map(entry => `  ${entry}`)] : ['Access: none']),
    ...(result.help ? ['',formatExtensionHelp(result.help as ReturnType<typeof extensionHelp>)] : []),
  ].join('\n')
}

function formatAdd(result: Fields): string {
  const name = extensionName(result)
  const installed = typeof result.installedVersion === 'number' ? result.installedVersion : null
  const next = text(result.newVersion)
  if (result.status === 'installed') return `Installed ${name} (version ${next}).`
  if (result.status === 'unchanged') return `${name} is unchanged (version ${installed ?? next}).`
  // A caller with no chat (a terminal agent) has no card: its request is under Needs input (REQ-007.8).
  const noChat = object(result.labels).needsInput === true
  if (installed === null) return noChat
    ? `Waiting for the user: the request to install ${name} (version ${next}) is under Needs input.`
    : `Waiting for the user: the Install card for ${name} (version ${next}) is in the chat.`
  const more = list(result.moreAccess).map(text).filter(Boolean).map(entry => `${entry[0].toLowerCase()}${entry.slice(1)} (new)`)
  const where = noChat ? `the request to replace ${name} (version ${installed} → ${next}) is under Needs input.` : `the Replace card for ${name} (version ${installed} → ${next}) is in the chat.`
  return `Waiting for the user: ${where}${more.length ? ` It can now: ${more.join(', ')}.` : ''}`
}

function formatOpen(result: Fields, args: Fields): string {
  const item = object(result.item)
  const label = `${text(item.name) || text(args.target)}${text(item.id) ? ` (${text(item.id)})` : ''}`
  const record = text(result.record)
  const fit = object(result.fit)
  if (fit.status) {
    const opened = result.alreadyOpen === true
      ? cliText('extensionOutput.fit.existing', { label })
      : cliText('extensionOutput.fit.opened', { label })
    const detail = fit.status === 'unavailable' ? cliText('extensionOutput.fit.unavailable')
      : fit.capped === true ? cliText('extensionOutput.fit.capped')
        : fit.status === 'already-fits' ? cliText('extensionOutput.fit.alreadyFits') : cliText('extensionOutput.fit.fitted')
    return `${opened} ${detail}`
  }
  if (result.alreadyOpen === true) return `${label} is already open. Revealed it${record ? ` at ${record}` : ''}.`
  return `Opened ${label}${record ? ` at ${record}` : ''}, beside this chat.`
}

function formatReload(result: Fields, args: Fields): string {
  // The reference's result names the extension by id; its name comes with the labels the CLI asks for.
  const name = text(object(result.labels).name) || extensionName(result) || text(args.extension)
  const panels = list(result.reloaded).length
  const version = text(result.version)
  const suffix = version ? ` (version ${version})` : ''
  return panels ? `Reloaded ${count(panels, 'open panel', 'open panels')} of ${name}${suffix}.` : `${name} has no open panels to reload${suffix}.`
}

function formatScreenshot(result: Fields): string {
  const outline = text(result.outline)
  return [
    `${text(result.path)} (${text(result.width)}×${text(result.height)})${result.timedOut === true ? ' · timed out' : ''}`,
    ...list(result.errors).map(object).map(error => `error: ${text(error.message)}${error.line ? ` (line ${text(error.line)})` : ''}`),
    ...list(result.loadFailures).map(failure => `failed to load: ${text(failure) || text(object(failure).url)}`),
    ...(outline.trim() ? ['outline:', ...outline.split('\n').map(line => `  ${line}`)] : ['outline: (empty: the panel rendered blank)']),
  ].join('\n')
}

function formatLogs(result: Fields): string {
  const rows = list(result.entries).map(object).map(entry => {
    const source = object(entry.source)
    const place = text(entry.file) ? ` (${text(entry.file)}${entry.line ? `:${text(entry.line)}` : ''})` : entry.line ? ` (line ${text(entry.line)})` : ''
    // The level column is at least as wide as "output", so short logs line up with long ones.
    return [clock(entry.at), source.kind === 'server' ? 'server' : `panel ${text(source.panelId)}`, text(entry.level).padEnd(6), `${text(entry.message)}${place}`]
  })
  const server = object(result.server)
  const state = text(server.state)
  return [
    ...(rows.length ? columns(rows) : ['(no log entries)']),
    ...(state ? [`server: ${state}${server.exitCode === undefined || server.exitCode === null ? '' : ` (exit code ${text(server.exitCode)})`}`] : []),
  ].join('\n')
}

function formatHistory(result: Fields): string {
  const entries = list(result.entries).map(object)
  const dates = new Intl.DateTimeFormat('en-CA')
  return [
    cliText('extensionOutput.history.heading', { extension: extensionName(result) }),
    ...entries.flatMap(entry => {
      const notes = list(entry.notes).map(text)
      const timestamp = Date.parse(text(entry.installedAt))
      const date = Number.isFinite(timestamp) ? dates.format(timestamp) : text(entry.installedAt)
      return [
        cliText('extensionOutput.history.version', { version: text(entry.version), date }),
        ...(notes.length ? notes : [cliText('extensionOutput.history.noNotes')]).map(note => `- ${note}`),
      ]
    }),
    ...(result.firstRecordedVersion == null ? [cliText('extensionOutput.history.empty')]
      : Number(result.firstRecordedVersion) > 1 ? [cliText('extensionOutput.history.earlier')] : []),
    ...(result.archiveReview === true ? [cliText('extensionOutput.history.archiveReview')] : []),
    ...(result.next ? [cliText('extensionOutput.history.next', { cursor: text(result.next) })] : []),
  ].join('\n')
}

/** The human output of one `cate extension` command. */
export function formatExtensionHuman(command: string, result: unknown, args: Record<string, unknown>): string {
  const fields = object(result)
  switch (command) {
    case 'call': {
      const title = text(args.action) || text(fields.action)
      if (fields.plan) return `${cliText('extensionOutput.dryRun', { title })}\n${JSON.stringify(fields.plan, null, 2)}`
      const changed = list(fields.changed)
      if (changed.length) {
        const summary = changed.length === 1 ? text(changed[0]) : cliPlural('extensionOutput.changes', changed.length)
        return [`${title}: ${summary}`, ...(fields.change ? [cliText('extensionOutput.change', { change: text(fields.change) })] : [])].join('\n')
      }
      if (fields.action === 'refresh') return cliText('extensionOutput.refreshed')
      return actionResultSummary(title, fields.result)
    }
    case 'list': return formatList(fields)
    case 'describe': return formatDescribe(fields, args)
    case 'add': return [formatAdd(fields), ...(Array.isArray(fields.schemaChanges) ? fields.schemaChanges : [])].join('\n')
    case 'history': return formatHistory(fields)
    case 'open': return formatOpen(fields, args)
    case 'reload': return formatReload(fields, args)
    case 'screenshot': return formatScreenshot(fields)
    case 'logs': return formatLogs(fields)
    default: return JSON.stringify(result)
  }
}
