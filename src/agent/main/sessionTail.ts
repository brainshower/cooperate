// Reading part of a saved chat. A chat can be tens of megabytes, and most questions about one
// are answered by its end.
import type { WorkspaceFileAccess } from '../../main/runtime/withFileAccess'
import { withFileAccess } from '../../main/runtime/withFileAccess'
import { runtimes } from '../../main/runtime/runtimeManager'
import { parseSessionTranscript, sessionLocation } from './sessionFiles'
import { chatEventsSuffix, isMissing } from './chatEvents'

/** The most one range read returns (runtime/capabilities/file.ts). */
const SPAN = 4 * 1024 * 1024
const NEWLINE = 0x0a

export type SessionRange = (offset: number, length: number) => Promise<{ data: Buffer; size: number }>

/** Range reads of one saved chat. Throws for a file that isn't one. */
export function sessionRange(sessionFile: string, access: WorkspaceFileAccess): SessionRange {
  const { runtimeId, path: hostPath } = sessionLocation(sessionFile)
  return (offset, length) => withFileAccess(runtimes.resolve(runtimeId), access).file.readRange(hostPath, offset, length)
}

/** Rejects when the saved chat can't be opened and read. Reads one byte of it. */
export async function checkSessionReadable(sessionFile: string, access: WorkspaceFileAccess): Promise<void> {
  await sessionRange(sessionFile, access)(0, 1)
}

/** The whole lines of the chat from byte `start` to its end, each with the byte it starts at. A line
 *  still being written is left for later: `end` is where the last whole line ends. */
export async function readSessionFrom(read: SessionRange, start: number): Promise<{ lines: { at: number; text: string }[]; end: number; size: number }> {
  const lines: { at: number; text: string }[] = []
  let parts: Buffer[] = [], lineAt = start, offset = start, size = 0
  for (;;) {
    const span = await read(offset, SPAN)
    size = span.size
    if (!span.data.length) break
    let rest = span.data, at = offset
    for (let nl = rest.indexOf(NEWLINE); nl !== -1; nl = rest.indexOf(NEWLINE)) {
      parts.push(rest.subarray(0, nl))
      lines.push({ at: lineAt, text: Buffer.concat(parts).toString('utf8') })
      parts = []
      at += nl + 1
      lineAt = at
      rest = rest.subarray(nl + 1)
    }
    if (rest.length) parts.push(rest)
    offset += span.data.length
    if (offset >= size) break
  }
  return { lines, end: lineAt, size }
}

/** Starting points only need recent tool calls and results. Never scan back for
 *  a match or read the event sidecar, even if a single tool result fills the tail. */
export async function readRecentSessionMessages(read: SessionRange) {
  const { size } = await read(0, 0)
  const start = Math.max(0, size - 256 * 1024)
  const { data } = await read(start, size - start)
  const first = start === 0 ? 0 : data.indexOf(NEWLINE) + 1
  if (start && !first) return []
  return parseSessionTranscript(data.subarray(first).toString('utf8'), '').messages
}

/** The end of the chat, from the last line `enough` accepts (the whole chat when it accepts none). */
export async function readSessionTail(read: SessionRange, enough: (line: string) => boolean, span = SPAN): Promise<string> {
  const { size } = await read(0, 0)
  let start = size, tail: Buffer = Buffer.alloc(0)
  while (start > 0) {
    const from = Math.max(0, start - span)
    const { data } = await read(from, start - from)
    if (!data.length) break
    tail = Buffer.concat([data, tail])
    start = from
    // The first line may have begun before what was read.
    const whole = start === 0 ? 0 : tail.indexOf(NEWLINE) + 1
    if (start > 0 && whole === 0) continue
    const lines = tail.subarray(whole).toString('utf8').split('\n')
    for (let i = lines.length - 1; i >= 0; i--) if (lines[i] && enough(lines[i])) return lines.slice(i).join('\n')
    if (start === 0) return lines.join('\n')
  }
  return tail.toString('utf8')
}

/** How much of a chat's end its version takes in: chats only grow, and every line has its own id. */
const VERSION_BYTES = 512

/** How long the chat is and how it ends, with the events recorded beside it. Differs once either has changed. */
export async function sessionVersion(sessionFile: string, access: WorkspaceFileAccess): Promise<{ bytes: number; version: string }> {
  const { runtimeId, path: hostPath } = sessionLocation(sessionFile)
  const { file } = withFileAccess(runtimes.resolve(runtimeId), access)
  const end = async (target: string) => {
    const { size } = await file.readRange(target, 0, 0)
    const from = Math.max(0, size - VERSION_BYTES)
    const { data } = await file.readRange(target, from, size - from)
    return { size, version: `${size}:${Buffer.from(data).toString('base64')}` }
  }
  // A file not written yet (a new chat's, in its first moments) reads as empty.
  const endOrEmpty = (target: string) => end(target).catch(error => {
    if (!isMissing(error)) throw error
    return { size: 0, version: '' }
  })
  const chat = await endOrEmpty(hostPath)
  const events = await endOrEmpty(hostPath + chatEventsSuffix)
  return { bytes: chat.size + events.size, version: `${chat.version} ${events.version}` }
}
