// Step wording — the plain line each tool call gives in a work box, the live line and a quick chat report
// Test Plan: agent-ui-redesign §4.1.8
import { describe, expect, it } from 'vitest'
import { buildCanvasIndex } from './canvasActivity'
import type { ToolMessage } from './codingStore'
import { stepWording, workSteps, type WorkStep } from './stepWording'
import type { ExternalToolActivity } from '../../shared/externalTools/types'

const made = { count: 0 }
const call = (name: string, args: object = {}, result?: object, status: ToolMessage['status'] = 'success'): ToolMessage =>
  ({ type: 'tool', id: `m${++made.count}`, toolCallId: `c${made.count}`, name, args, status, createdAt: 1000, ...(result ? { result: JSON.stringify(result) } : {}) })
const failed = (message: ToolMessage, status: ToolMessage['status'] = 'error'): ToolMessage => ({ ...message, status, error: 'refused' })
const text = (step: WorkStep) => `${step.verb}${step.subject ? ` ${step.subject}` : ''}${step.after ?? ''}`
const lines = (rows: ToolMessage[]) => workSteps(rows, buildCanvasIndex(rows)).map(text)
const done = (message: ToolMessage, rows: ToolMessage[] = [message]) => text(stepWording(message, buildCanvasIndex(rows)))
const running = (message: ToolMessage, rows: ToolMessage[] = [message]) => text(stepWording(message, buildCanvasIndex(rows), true))
const shell = (description?: unknown) => call('bash', { command: 'git push', ...(description === undefined ? {} : { description }) })
const service = (action: string, extra: Partial<ExternalToolActivity> = {}): ToolMessage => ({
  ...call(`gmail_${action}`),
  externalTool: { toolId: 'gmail', service: 'Gmail', action, group: 'reads', via: 'tool', outcome: 'ok', ...extra },
})

// Requirement: REQ-008: When a shell command carries the agent's description, the step line shall be that description in its done, running and failed forms.
describe('T-U-26.1.100 a described shell command reads as its description in each form', () => {
  it.for([
    ['Commit and push the research changes', 'Committed and pushed the research changes', 'Committing and pushing the research changes', "Couldn't commit and push the research changes"],
    ['Run the unit tests', 'Ran the unit tests', 'Running the unit tests', "Couldn't run the unit tests"],
    ['Write the summary file', 'Wrote the summary file', 'Writing the summary file', "Couldn't write the summary file"],
    ['Make a backup folder', 'Made a backup folder', 'Making a backup folder', "Couldn't make a backup folder"],
    ['Copy the icons', 'Copied the icons', 'Copying the icons', "Couldn't copy the icons"],
    ['Stop the dev server', 'Stopped the dev server', 'Stopping the dev server', "Couldn't stop the dev server"],
    ['Check what changed', 'Checked what changed', 'Checking what changed', "Couldn't check what changed"],
    ['Search the notes for TODO', 'Searched the notes for TODO', 'Searching the notes for TODO', "Couldn't search the notes for TODO"],
  ])('%s', ([description, past, now, couldnt]) => {
    const command = shell(description)

    expect([done(command), running(command), done(failed(command))]).toStrictEqual([past, now, couldnt])
  })
})

// Requirement: REQ-008: When a shell command has no usable description, the step line shall read "Ran a command"; a long or multi-line description shall show its first line, cut to 120 characters, and a past-tense one as written.
describe('T-U-26.1.101 a shell command without a usable description falls back to plain command wording', () => {
  it.for([[undefined], [''], ['   '], [42]])('description %j', ([description]) => {
    const command = shell(description)

    expect([done(command), running(command), done(failed(command))]).toStrictEqual(['Ran a command', 'Running a command', "Couldn't run a command"])
  })

  it('shows only the first line of a multi-line description', () => {
    expect(done(shell('Rebuild the index\nthen check the counts'))).toBe('Rebuilt the index')
  })

  it('cuts an over-long description to 120 characters', () => {
    const line = done(shell(`Check ${'the long list of folders '.repeat(10)}`))

    expect(line).toHaveLength(120)
    expect(line.endsWith('…')).toBe(true)
  })

  it('shows a description already in the past tense as written', () => {
    expect(done(shell('Checked the logs'))).toBe('Checked the logs')
  })
})

const pad = call('extension_add', { folder: '/synthetic/apps/sketch-pad' }, { status: 'pending', extension: { id: 'sketch-pad', name: 'Sketch Pad' } })
const list = call('artifact_create', { label: 'Packing list' }, { ok: true, id: 'art_1a2b3c', label: 'Packing list', folder: '.cooperate/artifacts/packing-list' })

// Requirement: REQ-008: An extension or artifact step shall use its own verb and the item's name reported earlier in the chat, and shall say "an extension" or "an artifact" rather than an ID when no name is known.
describe('T-U-26.1.103 extension and artifact steps name the item, never its ID', () => {
  it('uses the names the chat reported', () => {
    const rows = [pad, call('extension_reload', { extension: 'sketch-pad' }, { extension: 'sketch-pad', version: 2 }),
      call('extension_screenshot', { extension: 'sketch-pad', width: 320 }, { path: '/synthetic/shot.png' }),
      call('extension_logs', { extension: 'sketch-pad' }, { entries: [] }),
      list, call('artifact_show', { artifact: 'packing-list' }, { ok: true, id: 'art_1a2b3c', label: 'Packing list' }),
      call('artifact_changes', { artifact: 'art_1a2b3c' }, { ok: true, changes: [] }),
      call('artifact_screenshot', { artifact: 'packing-list' }, { path: '/synthetic/artifact-art_1a2b3c-1.png' })]

    expect(lines(rows)).toStrictEqual(['Asked you to install Sketch Pad', 'Reloaded Sketch Pad', 'Checked Sketch Pad on screen', "Read Sketch Pad's logs",
      'Made Packing list', 'Showed you Packing list', 'Read your changes to Packing list', 'Checked Packing list on screen'])
  })

  it('names an extension item from the result that opened it', () => {
    expect(lines([call('extension_open', { target: 'itm_e47556' }, { item: { id: 'itm_e47556', name: 'Trip budget' } })])).toStrictEqual(['Opened Trip budget'])
  })

  it('says "an extension" or "an artifact" when the chat never reported a name', () => {
    const rows = [call('extension_reload', { extension: 'mystery-tool' }, { extension: 'mystery-tool' }),
      call('artifact_screenshot', { artifact: 'art_9f9f9f' }, { path: '/synthetic/artifact-art_9f9f9f-1.png' }),
      call('extension_open', { target: 'itm_0b2c2d' }, { panelId: 'p' })]

    expect(lines(rows)).toStrictEqual(['Reloaded an extension', 'Checked an artifact on screen', 'Opened an extension item'])
  })
})

const columns = [{ id: 'col_todo', name: 'To do', order: 0 }, { id: 'col_flight', name: 'In-flight', order: 1 }, { id: 'col_done', name: 'Done', order: 2, terminal: true }]
const launch = { id: 'brd_1', name: 'Launch to-do', columns }
const added = (n: number, title: string) => call('board_add', { title }, { ok: true, board: launch, card: { id: `crd_${n}`, title, status: 'col_todo' } })

// Requirement: REQ-008: A board step shall name the card and what happened to it, taking the title from the chat's board results, and shall name the board when no title is known.
describe('T-U-26.1.104 board steps say what happened to which card', () => {
  it('gives each card its own line', () => {
    const rows = [call('todo_board', {}, { ok: true, created: true, board: launch }),
      ...['Draft the guide', 'Check the links', 'List the licences', 'Write the summary', 'Plan the launch'].map((title, i) => added(i + 1, title)),
      call('board_move', { card: 'crd_1', column: 'In-flight' }, { ok: true, board: launch }),
      call('board_comment', { card: 'crd_1', text: 'Started' }, { ok: true, board: launch })]

    expect(lines(rows)).toStrictEqual(['Made the to-do board Launch to-do', 'Added a card: “Draft the guide”', 'Added a card: “Check the links”',
      'Added a card: “List the licences”', 'Added a card: “Write the summary”', 'Added a card: “Plan the launch”',
      'Moved “Draft the guide” to In-flight', 'Commented on “Draft the guide”'])
  })

  it('names the board when the card was never seen', () => {
    expect(lines([call('board_move', { card: 'crd_unknown', column: 'Done' }, { ok: true, board: launch })])).toStrictEqual(['Updated the board Launch to-do'])
  })
})

// Requirement: REQ-008: A connected-service step shall name the service and the action in plain words, never the raw tool name.
describe('T-U-26.1.105 connected-service steps name the service and action', () => {
  it.for([
    ['search_threads', 'Gmail', 'Searched threads in Gmail'],
    ['trash_message', 'Gmail', 'Trashed a message in Gmail'],
    ['get_thread', 'Gmail', 'Read a thread in Gmail'],
    ['create_draft', 'Gmail', 'Made a draft in Gmail'],
    ['list_events', 'Google Calendar', 'Listed events in Google Calendar'],
    ['search', 'Gmail', 'Searched Gmail'],
  ])('%s', ([action, name, line]) => {
    expect(done(service(action, { service: name }))).toBe(line)
  })

  it('reads in the running form while the call runs', () => {
    expect(running(service('search_threads'))).toBe('Searching threads in Gmail')
  })
})

// Requirement: REQ-008: When a call failed, was refused, declined or denied, its step line shall read "Couldn't …" and never its done form.
describe('T-U-26.1.106 a failed call says it could not be done', () => {
  const reload = call('extension_reload', { extension: 'sketch-pad' })
  const move = call('board_move', { card: 'crd_1', column: 'In-flight' })
  it.for([
    ['shell command', failed(shell('Commit and push the research changes')), [], "Couldn't commit and push the research changes"],
    ['file read', failed(call('read', { path: '/synthetic/notes.md' })), [], "Couldn't read notes.md"],
    ['board move', failed(move), [added(1, 'Draft the guide')], "Couldn't move “Draft the guide” to In-flight"],
    ['extension reload', failed(reload), [pad], "Couldn't reload Sketch Pad"],
    ['denied extension reload', failed(reload, 'denied'), [pad], "Couldn't reload Sketch Pad"],
    ['refused service call', service('trash_message', { outcome: 'refused' }), [], "Couldn't trash a message in Gmail"],
    ['declined service call', service('send_message', { outcome: 'declined' }), [], "Couldn't send a message in Gmail"],
  ] as const)('%s', ([, message, before, line]) => {
    expect(done(message, [...before, message])).toBe(line)
  })
})

// Requirement: REQ-008: A browser step shall name the page address it acted on, from its own result or the chat's last address for that browser, and say "a web page" when none is known.
describe('T-U-26.1.107 browser steps name their page', () => {
  const open = call('browser_open', { url: 'https://example.org/guide' }, { panelId: 'p1', url: 'https://example.org/guide' })
  const other = call('browser_open', { url: 'https://example.net/notes', newPanel: true }, { panelId: 'p2', url: 'https://example.net/notes' })

  it('takes the address from the call itself', () => {
    const search = call('browser_search', { query: 'licence', panelId: 'p1' }, { panelId: 'p1', url: 'https://example.org/guide', hits: [] })

    expect(lines([search])).toStrictEqual(['Searched example.org/guide for “licence”'])
  })

  it("uses the same browser's last address", () => {
    const read = call('browser_read', { panelId: 'p1', section: 's1' }, { markdown: 'Text' })

    expect(lines([open, other, read]).at(-1)).toBe('Read example.org/guide')
  })

  it('uses the last address of any browser when the call names none', () => {
    const read = call('browser_read', { section: 's1' }, { markdown: 'Text' })

    expect(lines([open, other, read]).at(-1)).toBe('Read example.net/notes')
  })

  it('says "a web page" when the chat recorded no address', () => {
    expect(lines([call('browser_read', { section: 's1' }, { markdown: 'Text' })])).toStrictEqual(['Read a web page'])
  })
})

const term = (name: string, args: object = {}) => call(name, args, { action: name, panelId: 'p9', panelName: 'build' })

// Requirement: REQ-008: Text typed and sent with Enter shall be one terminal line, and selecting, reading, taking control of or releasing a terminal shall add no line of its own but join the nearest terminal line.
describe('T-U-26.1.108 terminal work is one line per command run', () => {
  it('folds the surrounding terminal calls into the command line', () => {
    const rows = [term('terminal_select'), term('terminal_acquire'), term('terminal_type', { text: 'npm test' }), term('terminal_press', { key: 'Enter' }), term('terminal_read')]

    const steps = workSteps(rows, buildCanvasIndex(rows))

    expect(steps.map(text)).toStrictEqual(['Ran “npm test” in build'])
    expect(steps[0].calls.map(c => c.id)).toStrictEqual(rows.map(r => r.id))
  })

  it('reads "Typed" when the text was not sent', () => {
    expect(lines([term('terminal_type', { text: 'npm test' })])).toStrictEqual(['Typed “npm test” in build'])
  })

  it('says it used the terminal when nothing was run', () => {
    expect(lines([term('terminal_select'), term('terminal_read')])).toStrictEqual(['Used the terminal build'])
    expect(lines([term('terminal_select'), call('read', { path: '/synthetic/notes.md' })])).toStrictEqual(['Used the terminal build', 'Read notes.md'])
  })
})
