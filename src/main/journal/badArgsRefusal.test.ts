// REQ-055 AC4: only a real argument check is journalled as the caller's (`model-args`). A coded
// `bad-args` that refuses for another reason (a folder CoOperate can't read or write, the panel
// owner rule) gets its own layer or none, through both writers that map `bad-args`.
// Test Plan: optimization-capture §4.2.14

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { englishT } from '../../shared/i18n'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { createAgentExtensions } from '../extensions/agentExtensions'
import { writeExtensionFolder } from '../extensions/__fixtures__/extensionFolder'
import { AgentJournal } from '../../agent/main/agentJournal'
import type { JournalInput } from './envelope'
import { badArgsRecord } from './badArgsRefusal'
import { cliJournalEvents } from './cliJournal'

let root: string
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'bad-args-refusal-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

/** The error record each writer journals for `refusal`: the CLI's reply, and an agent tool's
 *  result as a pack that returns a refusal gives it to Pi (`cooperate-browser/index.ts:75`: the
 *  reply's JSON as text and the reply as `details`, not thrown). */
function journalled(refusal: Record<string, unknown>, thrown = false) {
  const cli = cliJournalEvents({ ws: 'synthetic', method: 'cate.extension.add', requestStart: 1, terminal: false }, 200, { result: refusal }, 2)[1]
  const events: JournalInput[] = []
  const journal = new AgentJournal({ ws: 'synthetic', actor: 'fixture-actor', panel: () => 'fixture-panel',
    write: event => { events.push(event); return true }, recording: () => true, now: () => 0 })
  journal.start({ sessionId: 'fixture-session', transcript: '/synthetic/session.jsonl', model: 'faux', role: 'main', title: 'Synthetic', goal: '', guidanceHash: '' })
  journal.observe({ type: 'tool_execution_start', toolName: 'extension', toolCallId: 'call', args: { command: 'add' } })
  // A pack that throws the refusal instead (`cooperate-extensions/index.ts:70`) reaches Pi as its
  // error result: the thrown text and empty details (pi-agent-core `createErrorToolResult`).
  journal.observe({ type: 'tool_execution_end', toolName: 'extension', toolCallId: 'call', isError: thrown,
    result: { content: [{ type: 'text', text: JSON.stringify(refusal) }], details: thrown ? {} : refusal } })
  const agent = events.find(event => event.kind === 'agent.tool.error')
  return { cli: cli?.data?.error, agent: agent?.data?.error }
}

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-U-24.1.52 a folder CoOperate cannot read is journalled with no layer, never as the model\'s arguments', async () => {
  const extensions = createAgentExtensions({ dir: path.join(root, 'userData', 'extensions'), home: root, reservedIds: [] })
  const folder = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
  fs.chmodSync(folder, 0o000)
  let refusal: Record<string, unknown>
  try {
    refusal = await extensions.add(folder, { workspaceId: 'ws1', local: true, actorId: 'agent:builder', chat: true }) as unknown as Record<string, unknown>
  } finally { fs.chmodSync(folder, 0o755) }
  expect(refusal).toMatchObject({ ok: false, code: 'bad-args', message: 'Can\'t read the folder at ~/.cooperate/apps/notes-fixture' })
  expect(journalled(refusal)).toStrictEqual({ cli: { code: 'bad-args' }, agent: { code: 'bad-args' } })
  // Through the extensions pack, which throws its refusals, the code is read from the JSON text:
  // still no layer, as the folder refusal is not the model's arguments.
  expect(journalled(refusal, true).agent).toStrictEqual({ code: 'bad-args' })
})

test('T-U-24.1.52 a folder CoOperate cannot write, and the panel-owner rule, are not argument checks: none and policy', () => {
  const unwritable = { ok: false, code: 'bad-args', message: englishT('extensions:installation.folderUnwritable', { folder: '~/.cooperate/apps/notes-fixture' }) }
  expect(journalled(unwritable)).toStrictEqual({ cli: { code: 'bad-args' }, agent: { code: 'bad-args' } })
  // The handler's copy and the reverse endpoint's own copy of the panel-owner refusal.
  for (const message of [englishT('extensions:api.ownerManagedByClaims'), 'Panel owner is managed by the claim store']) {
    const policy = { code: 'bad-args', layer: 'policy', validation: { rule: message } }
    expect(journalled({ ok: false, code: 'bad-args', message })).toStrictEqual({ cli: policy, agent: policy })
  }
})

test('T-U-24.1.52 a real argument check stays the model\'s, also one whose words are close to a folder refusal', async () => {
  const extensions = createAgentExtensions({ dir: path.join(root, 'userData', 'extensions'), home: root, reservedIds: [] })
  const missing = await extensions.add(path.join(root, 'no-such-folder'), { workspaceId: 'ws1', local: true, actorId: 'agent:builder', chat: true }) as unknown as Record<string, unknown>
  expect(missing).toMatchObject({ ok: false, code: 'bad-args' })
  const argumentCheck = { code: 'bad-args', layer: 'model-args', validation: { message: missing.message } }
  expect(journalled(missing)).toStrictEqual({ cli: argumentCheck, agent: argumentCheck })
  // Only the whole refusal matches: the bare start of the folder text, or the rule inside a longer one, is an argument check.
  expect(badArgsRecord('Can\'t read the folder at ')).toMatchObject({ layer: 'model-args' })
  expect(badArgsRecord('Panel owner is managed by the claim store, use claims')).toMatchObject({ layer: 'model-args' })
  expect(badArgsRecord('')).toStrictEqual({})
})
