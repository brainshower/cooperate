// Pi transcripts in their real format, for chat search tests.
import fs from 'node:fs/promises'
import path from 'node:path'
import { PROJECT_AGENT_DIR } from '../../shared/brandFolders'

export const SESSIONS_DIR = `${PROJECT_AGENT_DIR}/sessions/--work--`

let counter = 0
const nextId = (): string => (++counter).toString(16).padStart(8, '0')

/** One transcript line. `at` sets the entry time. */
export type Entry = Record<string, unknown>

export const header = (): Entry => ({ type: 'session', version: 3, id: 'sess-0001', timestamp: '2026-11-01T09:00:00.000Z', cwd: '/work' })
export const user = (text: string, at = '2026-11-01T10:00:00.000Z', id = nextId()): Entry => ({ type: 'message', id, parentId: null, timestamp: at, message: { role: 'user', content: [{ type: 'text', text }] } })
export const reply = (text: string, at = '2026-11-01T10:01:00.000Z', id = nextId(), extra: Entry[] = []): Entry => ({ type: 'message', id, parentId: null, timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text }, ...extra] } })
export const thinking = (text: string, at = '2026-11-01T10:01:00.000Z'): Entry => ({ type: 'message', id: nextId(), parentId: null, timestamp: at, message: { role: 'assistant', content: [{ type: 'thinking', thinking: text, thinkingSignature: 'x' }] } })
export const toolCall = (callId: string, name: string, args: unknown, at = '2026-11-01T10:02:00.000Z', id = nextId()): Entry => ({ type: 'message', id, parentId: null, timestamp: at, message: { role: 'assistant', content: [{ type: 'toolCall', id: callId, name, arguments: args }] } })
export const toolResult = (callId: string, name: string, text: string, at = '2026-11-01T10:03:00.000Z', id = nextId(), isError = false): Entry => ({ type: 'message', id, parentId: null, timestamp: at, message: { role: 'toolResult', toolCallId: callId, toolName: name, content: [{ type: 'text', text }], details: null, isError } })
export const system = (text: string): Entry => ({ type: 'message', id: nextId(), parentId: null, timestamp: '2026-11-01T09:00:01.000Z', message: { role: 'system', sections: [{ text }] } })
export const compaction = (summary: string): Entry => ({ type: 'compaction', id: nextId(), parentId: null, timestamp: '2026-11-01T11:00:00.000Z', summary, firstKeptEntryId: 'x', tokensBefore: 10 })

/** Results from the service’s native web search action. */
export function braveSearch(callId: string, query: string, results: { title: string; url: string; description?: string }[]): Entry[] {
  return [
    toolCall(callId, 'brave_web_search', { query }),
    toolResult(callId, 'brave_web_search', JSON.stringify({ web: { results } })),
  ]
}
/** `cooperate search` through bash, as text. */
export function cliSearch(callId: string, query: string, results: { title: string; url: string; snippet?: string }[]): Entry[] {
  const text = ['provider: brave', 'queries: 1', '', ...results.flatMap((r, i) => [`${i + 1}. ${r.title}`, `   ${r.url}`, ...(r.snippet ? [`   ${r.snippet}`] : [])])].join('\n')
  return [toolCall(callId, 'bash', { command: `cooperate search "${query}"` }), toolResult(callId, 'bash', text)]
}
/** `cooperate search --json` through bash. */
export function cliJsonSearch(callId: string, query: string, results: { title: string; url: string; snippet?: string }[]): Entry[] {
  return [toolCall(callId, 'bash', { command: `cooperate search "${query}" --json` }), toolResult(callId, 'bash', JSON.stringify({ results }))]
}

export const lines = (entries: Entry[]): string => entries.map(entry => JSON.stringify(entry)).join('\n') + '\n'

/** Write a transcript under the workspace's sessions folder; returns its relative path. */
export async function writeTranscript(root: string, name: string, entries: Entry[]): Promise<string> {
  const relative = `${SESSIONS_DIR}/${name}.jsonl`
  await fs.mkdir(path.join(root, SESSIONS_DIR), { recursive: true })
  await fs.writeFile(path.join(root, relative), lines(entries))
  return relative
}
export async function appendTranscript(root: string, relative: string, text: string): Promise<void> {
  await fs.appendFile(path.join(root, relative), text)
}

export function pageRead(name: string, failed = false) {
  const details = { url: 'https://orbit.test/heliotrope', title: 'Berylmoon', markdown: 'bodysecret' }
  const result = toolResult('mooncall',name,JSON.stringify(details),undefined,'result1',failed)
  return [toolCall('mooncall',name,{}), { ...result, message: { ...(result.message as object), details } }]
}
