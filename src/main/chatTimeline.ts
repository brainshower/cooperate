import path from 'node:path'
import { PROJECT_DIR } from '../shared/brandFolders'
import { advanceTimeline, emptyTimeline, EVERY, timelineTurns, truncateTimeline, type ChatTimelineFile } from '../shared/timeline'
import { agentErrorCode } from '../shared/agentErrorMessage'
import { workspaceFileRuntime } from './workspaceFileRuntime'
import { KeyedLock } from './keyedLock'
import log from './logger'

const listeners = new Set<(root: string, id: string) => void>()
export function subscribeTimelines(listener: (root: string, id: string) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function target(root: string, id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new RangeError()
  const { runtime, path: base } = workspaceFileRuntime(root)
  const host = base.startsWith('/') ? path.posix : path.win32
  return { files: runtime.file, file: host.join(base, PROJECT_DIR, 'timelines', id + '.json') }
}

function valid(file: ChatTimelineFile, id: string) {
  const whole = (n: number) => Number.isSafeInteger(n) && n >= 0
  return file.chatId === id && whole(file.v) && file.v >= 1 && whole(file.sentThrough)
    && whole(file.judgedThrough) && file.judgedThrough <= file.sentThrough
    && whole(file.combinedThrough) && file.combinedThrough <= file.sentThrough && whole(file.failures.count)
    && Array.isArray(file.entries) && (file.sentThrough === 0 ? !file.entries.length : file.entries[0]?.start === 1)
    && file.entries.every((entry,i) => whole(entry.start) && entry.start <= file.sentThrough
      && entry.start > (file.entries[i-1]?.start ?? 0) && typeof entry.label === 'string'
      && typeof entry.startEntryId === 'string' && typeof entry.id === 'string' && Number.isFinite(entry.startedAt))
    && Object.keys(file.summaries).length >= file.sentThrough
    && Object.values(file.summaries).every(s => typeof s.summary === 'string' && typeof s.intent === 'string')
}

export async function loadTimeline(root: string, id: string): Promise<ChatTimelineFile> {
  try {
    const { files, file } = target(root,id)
    const parsed = JSON.parse(await files.readFile(file))
    if (valid(parsed,id)) return parsed
  } catch { /* An absent or damaged file starts from U1. */ }
  return emptyTimeline(id)
}

async function save(root: string, data: ChatTimelineFile) {
  const { files, file } = target(root,data.chatId)
  // The runtime writes a sibling temporary file and renames it atomically.
  await files.writeFile(file, JSON.stringify(data))
  for (const listener of listeners) listener(root,data.chatId)
}

const updates = new KeyedLock()
const commits = new KeyedLock()
const pending = new Map<string, Set<{ stale: boolean }>>()
const keyOf = (root: string, id: string) => JSON.stringify([root,id])

// Invalidate even queued updates. A cut waits for a write, never for a model.
function invalidate(root: string, id: string) {
  const key = keyOf(root,id)
  for (const request of pending.get(key) ?? []) request.stale = true
  return key
}

export function deleteTimeline(root: string, id: string) {
  return commits.run(invalidate(root,id), async () => {
    const { files, file } = target(root,id)
    await files.remove(file)
  })
}

function resetFailures(file: ChatTimelineFile) {
  const failures = { ...file.failures, count:0 }
  delete failures.reason
  delete failures.at
  return failures
}

export function cutTimeline(root: string, id: string, count: number) {
  return commits.run(invalidate(root,id), async () => {
    const file = await loadTimeline(root,id)
    if (file.v !== 1) return
    const next = truncateTimeline(file,count)
    if (next !== file || (file.failures.at ?? 0) > count) await save(root,{ ...next, failures:resetFailures(file) })
  })
}

export function timelineReason(error: unknown): NonNullable<ChatTimelineFile['failures']['reason']> {
  const message = error instanceof Error ? error.message : String(error)
  const code = agentErrorCode(error)
  if (code === 'authFailed' || /no api key|missing api key/i.test(message)) return 'no-key'
  if (code === 'modelUnavailable' || /model-gone/i.test(message)) return 'model-gone'
  if (code === 'providerUnreachable' && !/timeout|timed out/i.test(message)) return 'unreachable'
  return 'no-answer'
}

interface Delivery {
  active(): Promise<boolean>
  sessionFile: string
  ask(prompt: string): Promise<string>
}

export function scheduleTimeline(root: string, id: string, delivery: Delivery) {
  const key = keyOf(root,id)
  const requests = pending.get(key) ?? new Set<{ stale: boolean }>()
  const request = { stale:false }
  requests.add(request)
  pending.set(key,requests)
  return updates.run(key, async () => {
    if (request.stale || !await delivery.active()) return
    let file = await loadTimeline(root,id)
    if (file.v !== 1) return
    const { loadSessionTranscript } = await import('../agent/main/sessionFiles')
    const messages = await loadSessionTranscript(delivery.sessionFile,{ scopeId:workspaceFileRuntime(root).workspaceId })
    const turns = timelineTurns(messages.flatMap(m => m.type === 'user' || m.type === 'assistant'
      ? [{ entryId:m.entryId ?? m.id, timestamp:m.createdAt ?? 0, role:m.type, text:m.text }] : []))
    while (turns.length >= Math.max(file.sentThrough,file.failures.at ?? 0) + EVERY) {
      if (request.stale || !await delivery.active()) return
      let next: ChatTimelineFile
      try {
        next = await advanceTimeline(file,turns,async prompt => {
          if (request.stale || !await delivery.active()) throw new Error()
          return delivery.ask(prompt)
        })
        next.failures = resetFailures(file)
      } catch (error) {
        const reason = timelineReason(error)
        next = { ...file, failures:{ ...file.failures, count:file.failures.count+1, reason, at:turns.length } }
      }
      const saved = await commits.run(key,async () => {
        if (request.stale || !await delivery.active()) return false
        if (next.failures.count) log.warn('[timeline] %s',next.failures.reason)
        await save(root,next)
        return true
      })
      if (!saved || next.failures.count) return
      file = next
    }
  }).finally(() => {
    requests.delete(request)
    if (!requests.size) pending.delete(key)
  })
}

// The opt-in live suite exercises the broker on a disposable E2E profile.
if (process.env.CATE_E2E === '1' && process.env.CATE_LIVE_TIMELINE === '1') {
  Object.assign(globalThis, {
    async __cateLiveTimeline({ root, model, prompt }: {
      root: string
      model: import('../shared/types').CateAgentModelRef
      prompt: string
    }) {
      const { runtime, path: cwd } = workspaceFileRuntime(root)
      const { prepareCodingDir, hostCodingDir } = await import('../agent/main/codingDir')
      const { askTimeline } = await import('../agent/main/timelineModel')
      await prepareCodingDir(runtime, cwd)
      try {
        return await askTimeline({ model, runtime, cwd, actorId: 'timeline-live', agentDir: hostCodingDir(runtime.id, cwd) }, prompt)
      } catch (error) {
        // Return only a category, never provider payloads or credentials.
        const reason = /extra usage/i.test(String(error)) ? 'extra-usage'
          : /429|rate limit/i.test(String(error)) ? 'rate-limit' : timelineReason(error)
        throw new Error(reason)
      }
    },
  })
}
