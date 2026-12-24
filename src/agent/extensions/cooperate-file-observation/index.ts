import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

export const FILE_OBSERVATION_STATUS_KEY = 'cate:file-observation:v1'
const unicodeSpaces = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g

/** Match Pi's resolveToCwd normalization for its direct file tools. */
export function directFilePath(input: string, cwd: string, toolName?: string): string {
  let normalized = input.replace(unicodeSpaces, ' ')
  if (normalized.startsWith('@')) normalized = normalized.slice(1)
  if (normalized === '~') normalized = homedir()
  else if (normalized.startsWith('~/')) normalized = path.join(homedir(), normalized.slice(2))
  if (normalized.startsWith('file://')) normalized = fileURLToPath(normalized)
  const resolved = path.resolve(cwd, normalized)
  if (toolName !== 'read') return resolved
  // Pi's read tool tries these filename variants before reporting a miss.
  const nfd = resolved.normalize('NFD')
  const curly = (value: string) => value.replace(/'/g, '\u2019')
  const candidates = [resolved, resolved.replace(/ (AM|PM)\./gi, '\u202F$1.'), nfd, curly(resolved), curly(nfd)]
  for (const candidate of candidates) {
    try { accessSync(candidate, constants.F_OK); return candidate } catch { /* try next */ }
  }
  return resolved
}

export default function (pi: ExtensionAPI) {
  pi.on('tool_call', (event, ctx) => {
    if (!['read', 'write', 'edit'].includes(event.toolName)) return
    const raw = (event.input as { path?: unknown }).path
    if (typeof raw !== 'string') return
    const file = directFilePath(raw, ctx.cwd, event.toolName)
    let existed = true
    try { accessSync(file, constants.F_OK) } catch { existed = false }
    // setStatus is a fire-and-forget RPC side channel. CodingManager consumes
    // this reserved key before renderer publication; no file contents or model
    // messages are involved. The hook completes before Pi executes the tool.
    ctx.ui.setStatus(FILE_OBSERVATION_STATUS_KEY, JSON.stringify({ toolCallId: event.toolCallId, toolName: event.toolName, path: file, existed }))
  })
}
