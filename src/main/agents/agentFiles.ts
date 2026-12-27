import path from 'node:path'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import ignore from 'ignore'
import { LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import type { Runtime } from '../runtime/types'
import type { createAgentHistory } from './agentHistory'
import { isOverviewInternalFile } from './agentFileExclusions'

/** Conservative shell-word lexer: metacharacters make attribution ambiguous. */
export function singleMove(command: string, root: string): [string, string] | undefined {
  const words: string[] = []; let word = ''; let quote = ''; let escaped = false
  for (const char of command.trim()) {
    if (escaped) { word += char; escaped = false; continue }
    if (char === '\\' && quote !== "'") { escaped = true; continue }
    if (quote) { if (char === quote) quote = ''; else word += char; continue }
    if (char === '"' || char === "'") { quote = char; continue }
    if (/[;&|<>`$\n]/.test(char)) return
    if (/\s/.test(char)) { if (word) { words.push(word); word = '' } } else word += char
  }
  if (quote || escaped) return
  if (word) words.push(word)
  if (words[0] === 'git') words.shift()
  if (words.shift() !== 'mv') return
  while (words[0]?.startsWith('-')) { const option = words.shift(); if (option === '--') break; if (!/^-[finvT]+$/.test(option!)) return }
  if (words.length !== 2) return
  return [path.resolve(root, words[0]), path.resolve(root, words[1])]
}
export function createAgentFileRecorder(history: ReturnType<typeof createAgentHistory>, exclusions: () => string[] = () => [], artifactAccess?: (actorId: string, file: string, tool: string) => Promise<(() => void) | undefined>) {
  const calls = new Map<string, () => void>()
  const pending = new Set<Promise<void>>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const watchers = new Set<() => void>()
  let disposed = false
  let generation = 0
  let draining: Promise<void> | undefined
  const finishingGenerations = new Set<number>()
  let preparedRoot: string | undefined
  let preparedRuntime: Runtime | undefined
  // Lookups run one at a time, so a slow one cannot list its file after files used later.
  let lastLookup: Promise<unknown> = Promise.resolve()
  function lookUpArtifact(actorId: string, file: string, tool: string) {
    if (!artifactAccess) return undefined
    const lookup = lastLookup.then(() => artifactAccess(actorId, file, tool))
    lastLookup = lookup.catch(() => {})
    return lookup
  }
  const activeBash = new Map<string, Map<string, { first: string; last: string }>>()
  function prepare(root: string, runtime: Runtime) {
    if (disposed || draining || preparedRoot === root && preparedRuntime === runtime) return
    for (const off of watchers) off()
    watchers.clear()
    preparedRoot = root; preparedRuntime = runtime
    const off = runtime.file.watch(root, (file, kind) => {
      for (const changes of activeBash.values()) {
        const previous = changes.get(file)
        changes.set(file, { first: previous?.first ?? kind, last: kind })
      }
    }, { includeHidden: true, scopeId: runtime.id })
    watchers.add(off)
  }
  async function exists(runtime: Runtime, file: string) { try { await runtime.file.stat(file); return true } catch { return false } }
  return {
    prepare,
    async start(actorId: string, callId: string, tool: string, args: Record<string, unknown>, root: string, runtime: Runtime,
      observation?: { path: string; existed: boolean }) {
      if (disposed) return
      if (draining) await draining
      const startedIn = generation
      const key = `${actorId}\0${callId}`
      if (['read', 'write', 'edit'].includes(tool) && typeof args.path === 'string') {
        const file = observation?.path ?? path.resolve(root, args.path)
        // Capture local existence before any permission await lets a fast tool
        // create the file; otherwise a new file is recorded as an edit.
        const localExisted = !observation && runtime.id === LOCAL_RUNTIME_ID ? existsSync(file) : undefined
        const finishArtifact = await lookUpArtifact(actorId, file, tool)
        if (disposed || startedIn !== generation) { finishArtifact?.(); return }
        if (isOverviewInternalFile(file)) { if (finishArtifact) calls.set(key, finishArtifact); return }
        // Pi supplies the exact pre-execution observation from its tool host.
        // The local/remote checks remain for standalone recorder callers.
        let existed: boolean
        if (observation) existed = observation.existed
        else if (runtime.id === LOCAL_RUNTIME_ID) existed = localExisted!
        else existed = await exists(runtime, file)
        if (disposed || startedIn !== generation) { finishArtifact?.(); return }
        const finishFile = history.file(actorId, file, tool as 'read' | 'write' | 'edit', existed, { tool })
        calls.set(key, () => { finishFile(); finishArtifact?.() })
      } else if (tool === 'bash') {
        const command = String(args.command ?? '')
        const startedAt = Date.now()
        const changes = new Map<string, { first: string; last: string }>()
        prepare(root, runtime)
        activeBash.set(key, changes)
        calls.set(key, () => {
          if (disposed || startedIn !== generation && !finishingGenerations.has(startedIn)) { activeBash.delete(key); return }
          const timer = setTimeout(() => {
            timers.delete(timer)
            activeBash.delete(key)
            if (disposed || startedIn !== generation && !finishingGenerations.has(startedIn)) return
            const job = (async () => {
              const matchers = new Map<string, ReturnType<typeof ignore>>()
              const negations = new Map<string, ReturnType<typeof ignore>>()
              async function excluded(file: string) {
                if (isOverviewInternalFile(file)) return true
                const relative = path.relative(root, file).replaceAll('\\', '/')
                if (!relative || relative.startsWith('../') || path.isAbsolute(relative)) return true
                const parts = relative.split('/')
                if (parts.includes('.git') || ignore().add(exclusions().flatMap(name => [`**/${name}`, `**/${name}/**`])).ignores(relative)) return true
                // An ignored parent cannot be revived by a nested .gitignore.
                // A nested negation can, however, override an ignored file when
                // its parent directory remains traversable.
                let ignored = false
                for (let depth = 0; depth < parts.length; depth++) {
                  const directory = path.join(root, ...parts.slice(0, depth))
                  let matcher = matchers.get(directory)
                  if (!matcher) {
                    let rules = ''; try { rules = String(await runtime.file.readFile(path.join(directory, '.gitignore'))) } catch { /* absent */ }
                    matcher = ignore().add(rules); matchers.set(directory, matcher)
                    negations.set(directory, ignore().add(`*\n${rules}`))
                  }
                  const relativeFile = parts.slice(depth).join('/')
                  for (let ancestor = depth; ancestor < parts.length - 1; ancestor++) {
                    if (matcher.ignores(parts.slice(depth, ancestor + 1).join('/') + '/')) return true
                  }
                  const match = matcher.test(relativeFile)
                  if (match.ignored) ignored = true
                  else if (match.unignored || negations.get(directory)?.test(relativeFile).unignored) ignored = false
                }
                return ignored
              }
              const accepted = new Map<string, { first: string; last: string }>()
              for (const [file, change] of changes) {
                if (disposed || startedIn !== generation && !finishingGenerations.has(startedIn)) return
                const finishArtifact = await artifactAccess?.(actorId, file, 'bash')
                finishArtifact?.()
                if (disposed || startedIn !== generation && !finishingGenerations.has(startedIn)) return
                if (!await excluded(file)) accepted.set(file, change)
              }
              if (disposed || startedIn !== generation && !finishingGenerations.has(startedIn)) return
              const move = singleMove(command, root)
              const crossesInternal = !!move && isOverviewInternalFile(move[0]) !== isOverviewInternalFile(move[1])
              const moveEvents = crossesInternal ? changes : accepted
              const renamed = move && moveEvents.get(move[0])?.last === 'delete' && moveEvents.get(move[1])?.first === 'create'
                && (!crossesInternal || accepted.has(isOverviewInternalFile(move[0]) ? move[1] : move[0]))
              if (renamed) {
                history.rename(actorId, move[0], move[1], { tool: 'bash', detail: command })
                accepted.delete(move[0]); accepted.delete(move[1])
              }
              for (const [file, change] of accepted) {
                // FSEvents may report an existing file as `create` when a
                // subscription begins. Local birth time resolves that case
                // without mistaking a newly created then edited file for an edit.
                let created = change.first === 'create'
                if (created && change.last !== 'delete' && runtime.id === LOCAL_RUNTIME_ID) {
                  try { created = (await fs.stat(file)).birthtimeMs >= startedAt } catch { /* removed meanwhile */ }
                }
                // Preserve a create→delete within the same window as write · deleted.
                if (created && change.last === 'delete') history.file(actorId, file, 'write', false, { tool: 'bash', detail: command })()
                history.file(actorId, file, change.last === 'delete' ? 'delete' : created ? 'write' : 'edit', !created, { tool: 'bash', detail: command })()
              }
            })().catch(() => {})
            pending.add(job); void job.finally(() => pending.delete(job))
          }, 500)
          timers.add(timer)
        })
      }
    },
    end(actorId: string, callId: string) { const key = `${actorId}\0${callId}`; calls.get(key)?.(); calls.delete(key) },
    async abort() {
      if (draining) return draining
      const oldGeneration = generation
      finishingGenerations.add(oldGeneration)
      for (const finish of calls.values()) finish()
      calls.clear()
      generation++
      draining = (async () => {
        if (timers.size) await new Promise<void>(resolve => setTimeout(resolve, 500))
        await Promise.allSettled([...pending])
        finishingGenerations.delete(oldGeneration)
        for (const off of watchers) off()
        watchers.clear()
        activeBash.clear()
        preparedRoot = undefined; preparedRuntime = undefined
      })()
      try { await draining } finally { draining = undefined }
    },
    async dispose() { await this.abort(); disposed = true },
  }
}
