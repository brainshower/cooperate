// The install card and the Ready card in a chat that is reopened after a restart
// (Extensions REQ-011): the only thing a reopened chat still has of a tool call is
// the text of its result, read back from the chat's session file. These tests run the
// real `extension_add`, `extension_open` and `extension_reload` tools, save what they
// return the way a chat is saved, read it back, and build the cards from that.
import { afterEach, beforeEach, expect, vi, test } from 'vitest'

const h = vi.hoisted(() => ({ resolve: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: vi.fn(() => '/tmp') } }))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: h.resolve } }))

import register from '../extensions/cooperate-extensions/index'
import { loadSessionTranscript } from '../main/sessionFiles'
import { extensionAddReply, type ExtensionAddResult } from '../../shared/extensionData'
import type { AccessEntry } from '../../shared/extensionDeclaration'
import type { ToolMessage } from './codingStore'
import { installCardResult, installCardView } from './extensionInstallCardState'
import { madeItems } from './answerItems'
import { itemCardRef, opensIntoReadyCard } from './ExtensionItemLinkCard'

const sessionPath = '/work/.cooperate/agent/sessions/--work--/session.jsonl'
const own = { id: 'own', kind: 'own', records: 'notes' } as unknown as AccessEntry

function tool(name: string) {
  const tools: Array<{ name: string; execute: (id: string, args: unknown, signal: AbortSignal) => Promise<{ content: Array<{ type: string; text?: string }>; details: unknown }> }> = []
  register({ registerTool: (item: never) => tools.push(item), on: () => {} } as never)
  return tools.find(item => item.name === name)!
}

/** Runs the tool against a host that answers as the app does, saves the call and its result as a
 *  chat's session file holds them, and returns the tool message a reopened chat rebuilds. */
async function reopened(name: string, args: Record<string, unknown>, answer: (asked: Record<string, unknown>) => unknown): Promise<ToolMessage> {
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => ({ json: async () => ({ result: answer(JSON.parse(init.body).args) }) })))
  const result = await tool(name).execute('call-1', args, new AbortController().signal)
  const saved = [
    { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call-1', name, arguments: args }] } },
    // The session file keeps the result's content, not its `details`.
    { type: 'message', message: { role: 'toolResult', toolCallId: 'call-1', content: result.content } },
  ].map(line => JSON.stringify(line)).join('\n')
  h.resolve.mockReturnValue({ id: 'local', file: { readFile: vi.fn(async () => saved) } })
  const messages = await loadSessionTranscript(sessionPath, { scopeId: 'test' })
  expect(messages).toHaveLength(1)
  return messages[0] as ToolMessage
}

const added: ExtensionAddResult = { status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board', icon: 'note' }, installedVersion: null, newVersion: 1,
  accessEntries: [own], moreAccess: [], requestId: 'int_a91c44' }
const opened = { panelId: 'pnl_1', item: { id: 'itm_7c2e19', name: 'Vendor renewal' }, record: null, focused: false, alreadyOpen: false }

beforeEach(() => { vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret') })
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); h.resolve.mockReset() })

test('T-U-031 the install card of a reopened chat is rebuilt from the saved extension_add result, with its icon and access list', async () => {
  const msg = await reopened('extension_add', { folder: '~/.cooperate/apps/sticky-board' }, asked => extensionAddReply(added, asked.withLabels === true))
  const result = installCardResult(msg)
  expect(result).toMatchObject({ status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board', icon: 'note' }, installedVersion: null, newVersion: 1, accessEntries: [own], requestId: 'int_a91c44' })
  // Before the installed list has loaded there is nothing to press; then the card stands as the extension does.
  expect(installCardView(result!, undefined, undefined, false)).toMatchObject({ state: 'checking', kind: 'install', version: 1, accessEntries: [own] })
  expect(installCardView(result!, undefined, undefined, true).state).toBe('not-installed')
})

test('T-U-031 a saved extension_add result without what the card is drawn from builds no card', async () => {
  // A host that sends no labels: the reference's keys alone carry no access list.
  expect(installCardResult(await reopened('extension_add', { folder: '~/.cooperate/apps/sticky-board' }, () => extensionAddReply(added, false)))).toBeNull()
  // A refused add is saved as a failed call.
  expect(installCardResult({ type: 'tool', id: 'x', toolCallId: 'x', name: 'extension_add', args: {}, status: 'error', error: 'invalid-extension' } as ToolMessage)).toBeNull()
})

test('T-U-111 in a reopened chat the extension_open that made the extension ready still adds no card of its own; a later open leaves its item link', async () => {
  const first = await reopened('extension_open', { target: 'itm_7c2e19' }, asked => ({ ...opened, ...(asked.withLabels === true ? { labels: { madeReady: true } } : {}) }))
  expect(opensIntoReadyCard(first)).toBe(true)
  const later = await reopened('extension_open', { target: 'itm_7c2e19' }, () => opened)
  expect(opensIntoReadyCard(later)).toBe(false)
  expect(madeItems([first, later])).toMatchObject([{ kind: 'extension', msg: later }])
  expect(itemCardRef(later)).toEqual({ itemId: 'itm_7c2e19', name: 'Vendor renewal' })
})

test('T-U-016 the saved extension_reload result of a chat has the reference\'s keys and nothing else', async () => {
  const msg = await reopened('extension_reload', { extension: 'sticky-board' }, asked => ({ extension: 'sticky-board', version: 3, reloaded: ['pnl_1'], ...(asked.withLabels === true ? { labels: { name: 'Sticky Board' } } : {}) }))
  expect(Object.keys(JSON.parse(msg.result!))).toEqual(['extension', 'version', 'reloaded'])
})
