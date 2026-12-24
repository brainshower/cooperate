import { resolve } from 'node:path'
import { Writable } from 'node:stream'
import { BRAND } from '../shared/brand'
import { ENV_NAMES } from '../shared/processEnvNames'
import { cliText } from '../shared/i18n/cliText'
import { JOURNAL_LOCATION_METHOD, JOURNAL_RUN_METHOD, type JournalRunRequest } from '../shared/journalRun'
import type { RunDeps } from './workspaceCli'

function lineWriter(write: (line: string) => void) {
  let remainder = ''
  return new Writable({
    write(chunk: Buffer, _encoding, done) {
      const lines = (remainder + chunk.toString()).split('\n')
      remainder = lines.pop() ?? ''
      for (const line of lines) write(line)
      done()
    },
    final(done) {
      if (remainder) write(remainder)
      done()
    }
  })
}

function toRequest(options: ReturnType<typeof import('../../scripts/harness-journal.mjs').parseCommandLine>): JournalRunRequest {
  const { command, journals: folders, multi, ...rest } = options
  const filters: JournalRunRequest['filters'] = {}
  for (const [key, values] of Object.entries(multi)) {
    if (values.length) filters[key.slice(2)] = values
  }
  for (const key of ['range', 'last', 'since', 'from', 'to', 'sinceMark', 'turn', 'level', 'flags', 'aroundId',
    'around', 'ledger', 'format', 'brief', 'by', 'maxSize', 'out', 'tz']) {
    const value = rest[key]
    if (typeof value === 'string' || value === true) filters[key] = value
    else if (typeof value === 'number') filters[key] = String(value)
  }
  return { command, folders, filters }
}

// The options that name a file the run writes. Before a run is approved their values become
// absolute, so the card shows where it writes and the tool writes exactly there (REQ-064 AC1).
const WRITE_OPTIONS = new Set(['--out', '--since-mark'])
function absoluteWrites(args: string[], cwd: string): string[] {
  return args.map((word, index) => index > 0 && WRITE_OPTIONS.has(args[index - 1]) ? resolve(cwd, word) : word)
}

export async function runDevJournal(
  argv: string[],
  deps: RunDeps,
  request: (method: string, args: Record<string, unknown>) => Promise<unknown>
): Promise<number> {
  const command = argv[0]
  if (!command || command === 'help' || command === '-h' || command === '--help') {
    deps.stdout(cliText('help.dev'))
    return 0
  }
  if (command !== 'journal') {
    deps.stderr(cliText('errors.usage.unknownSubcommand', { group: 'dev', name: command }))
    return 2
  }

  const tool = await import('../../scripts/harness-journal.mjs')
  const connected = Boolean(deps.env[ENV_NAMES.API] && deps.env[ENV_NAMES.TOKEN])
  const args = connected ? absoluteWrites(argv.slice(1), deps.cwd ?? process.cwd()) : argv.slice(1)
  const prog = [BRAND.pinned.cliCommand, 'dev', 'journal']
  const run = async (defaultJournal?: string) => {
    const stdout = deps.stdoutStream ?? lineWriter(deps.stdout)
    const stderr = deps.stderrStream ?? lineWriter(deps.stderr)
    try { return await tool.main(args, { prog, env: deps.env, defaultJournal, stdout, stderr }) }
    finally {
      if (!deps.stdoutStream) stdout.end()
      if (!deps.stderrStream) stderr.end()
    }
  }
  let parsed
  try { parsed = tool.parseCommandLine(args) }
  catch (error) {
    if (!(error instanceof tool.UsageError)) throw error
    deps.stderr(cliText('errors.journalUsage', { message: tool.usageText(error, prog) }))
    return 2
  }
  if (parsed.command === 'help') return run()
  let folder: string | undefined
  if (connected) {
    const { command, folders, filters } = toRequest(parsed)
    const approval = await request(JOURNAL_RUN_METHOD, { command, folders, filters, commandLine: args }) as { allowed: boolean; grant?: string }
    if (!approval.allowed) {
      deps.stderr(cliText('errors.journalDeclined'))
      return 2
    }
    if (!folders.length) {
      const location = await request(JOURNAL_LOCATION_METHOD, approval.grant ? { grant: approval.grant } : {}) as {
        folder?: string; journals?: Array<{ computer: string; folder: string }>
      }
      folder = location.folder
      if (!folder) {
        for (const item of location.journals ?? []) deps.stderr(cliText('errors.journalKnownFolder', item))
      }
    }
  }
  if (!folder && !parsed.journals.length) {
    deps.stderr(cliText('errors.journalLocation'))
    return 2
  }
  return run(folder)
}
