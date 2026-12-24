import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import type { Interrupt, InterruptResolution } from '../../shared/types'
import { t, englishT } from '../../shared/i18n'
import { MessageError } from '../../shared/i18n/messageError'
import { createJsonStateFile } from '../jsonStateFile'
import { createInstrumentation, RETENTION_MS, transitionEntry, type InterruptLogEntry } from './instrumentation'
import { canMerge, dedupKey } from './dedup'
import { deriveTier, validateReason } from './tier'
import { AGENT_DIR } from '../../shared/brandFolders'

export type CreateInterruptInput = Pick<Interrupt, 'actor' | 'workspaceId' | 'source' | 'payload'> & Partial<Pick<Interrupt, 'surfaceId' | 'askerPanelId' | 'reason' | 'blocking' | 'reversibility' | 'affordances' | 'timeoutMs' | 'onTimeout' | 'dialogId' | 'terminalId' | 'narrative' | 'sourceCard' | 'recipientActorId' | 'mergedFrom' | 'mergedInto' | 'suppressed' | 'deferredUntil'>> & { tier?: unknown }
export interface InterruptStoreOptions {
  userData: string
  now?: () => number
  isOtherAgentWorking?: (workspaceId: string, actorId: string) => boolean
  validateSourceCard?: (input: CreateInterruptInput, cardId: string) => void
  resolveConcernedWindow?: (input: CreateInterruptInput) => Interrupt['concernedWindow']
  resolveSourceBoard?: (input: CreateInterruptInput, cardId: string) => string | undefined
  resolveSourceCard?: (input: CreateInterruptInput) => string | undefined
  validateAcquire?: (input: CreateInterruptInput) => { surfaceId: string; site: string } | undefined
  logger?: Pick<Console, 'warn' | 'error'>
}
export type ResolveInterruptOptions = Pick<Partial<Interrupt>, 'answer' | 'answeredBy' | 'cancelledBy'>

export function createInterruptStore(options: InterruptStoreOptions) {
  const now = options.now ?? Date.now
  const logger = options.logger ?? console
  const instrumentation = createInstrumentation(options.userData)
  const subscribers = new Set<(record: Interrupt, event: InterruptLogEntry['event']) => void>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let loaded = false
  let disposed = false
  const file = createJsonStateFile<Interrupt[]>({
    dir: path.join(options.userData, AGENT_DIR), filename: 'interrupts.json', defaults: [], logger,
    normalize: raw => {
      if (!Array.isArray(raw) || raw.some(r => !r || typeof r.id !== 'string' || (r.actor != null && !r.actor) || typeof r.createdAt !== 'number' || !['pending', 'answered', 'declined', 'cancelled', 'expired', 'replied'].includes(r.state))) throw new Error(englishT('context:interruptStore.invalidFile'))
      // Older approvals can lack attribution. Give each one a distinct, non-agent identifier.
      const records = raw as Array<Omit<Interrupt, 'actor'> & { actor?: Interrupt['actor'] | null }>
      return records.map(record => ({
        ...record,
        actor: record.actor ?? {
          id: `unknown-interrupt-actor:${record.id}`,
          displayName: t('context:interruptRequests.actorUnknown'),
          kind: 'agent',
          color: '#808080',
        },
      }))
    },
    onCorrupt: filename => {
      let backup = filename + '.bak'
      for (let suffix = 1; fs.existsSync(backup); suffix++) backup = filename + '.' + suffix + '.bak'
      fs.renameSync(filename, backup)
      logger.error('Corrupt interrupt store; moved to', backup)
    },
  })
  const copy = <T>(value: T): T => structuredClone(value)
  function publish(record: Interrupt, event: InterruptLogEntry['event']): void {
    instrumentation.append(transitionEntry(record, event, event === 'resolved' ? record.resolvedAt! : now()))
    for (const subscriber of subscribers) {
      try { subscriber(copy(record), event) } catch (error) { logger.error('Interrupt subscriber failed', error) }
    }
  }
  function records(): Interrupt[] {
    if (loaded) return file.get()
    const time = now()
    const original = file.load()
    const records = original.filter(r => r.state === 'pending' || (r.resolvedAt ?? time) >= time - RETENTION_MS)
      .map(r => {
        if (['join-request', 'comment-reply'].includes(r.reason) && r.state === 'pending') {
          const record = { ...r }
          delete record.mergedInto; delete record.mergedFrom; delete record.mergedActors
          return record
        }
        return r.state === 'pending' ? { ...r, state: 'cancelled' as const, resolution: 'cancel' as const, cancelledBy: 'restart' as const, resolvedAt: time } : r
      })
    file.setSync(records)
    loaded = true
    instrumentation.prune(records, time)
    for (const record of records) if (record.state !== 'pending' && original.find(r => r.id === record.id)?.state === 'pending') publish(record, 'resolved')
    return records
  }
  function load(): Interrupt[] { return copy(records()) }
  function get(id: string): Interrupt | undefined { const record = records().find(r => r.id === id); return record && copy(record) }
  function list(): Interrupt[] { return load() }
  function listPending(): Interrupt[] {
    const all = records()
    return all.filter(r => r.state === 'pending' && !r.mergedInto).map(record => copy({ ...record,
      ...(record.mergedFrom?.length ? { mergedActors: all.filter(r => record.mergedFrom!.includes(r.id)).map(r => r.actor) } : {}),
    }))
  }
  // Lifecycle cleanup and timeout handling must include hidden askers as well.
  function listAllPending(): Interrupt[] { return records().filter(r => r.state === 'pending').map(copy) }
  function arm(record: Interrupt): void {
    if (record.timeoutMs === undefined || record.state !== 'pending' || disposed) return
    const delay = Math.min(2 ** 31 - 1, Math.max(0, record.createdAt + record.timeoutMs - now()))
    const timer = setTimeout(() => { timers.delete(record.id); expire(); const current = get(record.id); if (current?.state === 'pending') arm(current) }, delay)
    timer.unref?.()
    timers.set(record.id, timer)
  }
  function create(input: CreateInterruptInput): Interrupt {
    records()
    if (disposed) throw new Error(englishT('context:interruptStore.disposed'))
    const reason = validateReason(input.reason)
    const badArgs = (message: string) => Object.assign(new Error(message), { code: 'bad-args' })
    if (input.narrative !== undefined && typeof input.narrative !== 'string') throw badArgs('Narrative must be text')
    if (['escalate', 'join-request', 'claim-return-request'].includes(reason) && !input.narrative?.trim()) throw badArgs(`Narrative is required for ${reason}`)
    if (input.sourceCard !== undefined && (typeof input.sourceCard !== 'string' || !input.sourceCard.trim())) throw badArgs('sourceCard must name a card')
    // A store-level arrival is an observation, not another ask on the actor's assigned card.
    const handoffArrival = reason === 'inform' && 'handoffCursor' in input.payload
    const sourceCard = input.sourceCard ?? (handoffArrival || reason === 'join-request' || reason === 'comment-reply' ? undefined : options.resolveSourceCard?.(input))
    if (sourceCard) options.validateSourceCard?.(input, sourceCard)
    const account = input.narrative ?? (reason === 'human-took-over'
      ? `The human took over${'panelId' in input.payload ? ` panel ${input.payload.panelId}` : ''}.`
      : reason === 'stalled' ? ('message' in input.payload ? input.payload.message : t('context:interrupts.narrative.stalled')) : undefined)
    const narrative = account === undefined ? undefined : account.length > 400 ? `${account.slice(0, 400)}…` : account
    if (input.timeoutMs !== undefined && (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0 || !['proceed', 'abandon', 'escalate'].includes(input.onTimeout ?? ''))) throw new Error(englishT('context:interruptStore.timeoutActionRequired'))
    let surfaceId = input.surfaceId
    let payload = copy(input.payload)
    if (reason === 'acquire') {
      const validated = input.surfaceId ? options.validateAcquire?.(input) : undefined
      if (!validated?.surfaceId || !validated.site) throw new Error(englishT('context:interruptStore.acquireRequiresBrowser'))
      surfaceId = validated.surfaceId
      payload = { site: validated.site, panelId: validated.surfaceId }
    }
    const preResolved = input.source === 'notify' || reason === 'human-took-over' || reason === 'stalled'
    // REQ-034/037: asynchronous escalation and claim-return rows never hold a turn.
    const blocking = !preResolved && !['inform', 'join-request', 'escalate', 'claim-return-request', 'comment-reply'].includes(reason)
    const reversibility = reason === 'authorize' ? input.reversibility ?? 'reversible' : 'reversible'
    const time = now()
    const record: Interrupt = {
      id: randomUUID(), actor: { id: input.actor.id, displayName: input.actor.displayName, kind: input.actor.kind, color: input.actor.color },
      workspaceId: input.workspaceId, source: input.source, reason, blocking, reversibility,
      tier: deriveTier({ ...input, reason, blocking, reversibility }, message => logger.warn(message)),
      affordances: preResolved || input.source === 'terminal-hook' ? {} : copy(input.affordances ?? { accept: true, decline: true, cancel: true }),
      payload, createdAt: time, state: preResolved ? 'answered' : 'pending',
      ...(preResolved ? { resolvedAt: time, resolution: 'accept' as const } : {}),
      ...(surfaceId ? { surfaceId, concernedWindow: options.resolveConcernedWindow?.(input) } : {}),
      ...(narrative !== undefined ? { narrative } : {}),
      ...(sourceCard !== undefined ? { sourceCard, sourceBoardId: options.resolveSourceBoard?.(input, sourceCard) } : {}),
      ...(input.recipientActorId !== undefined ? { recipientActorId: input.recipientActorId } : {}),
      ...(input.mergedFrom !== undefined ? { mergedFrom: copy(input.mergedFrom) } : {}),
      ...(input.mergedInto !== undefined ? { mergedInto: input.mergedInto } : {}),
      ...(input.suppressed !== undefined ? { suppressed: input.suppressed } : {}),
      ...(input.deferredUntil !== undefined ? { deferredUntil: input.deferredUntil } : {}),
      ...(input.askerPanelId ? { askerPanelId: input.askerPanelId } : {}),
      ...(input.dialogId ? { dialogId: input.dialogId } : {}),
      ...(input.terminalId ? { terminalId: input.terminalId } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs, onTimeout: input.onTimeout } : {}),
    }
    const first = canMerge(record) ? file.get().find(candidate => canMerge(candidate) && candidate.seenAt === undefined && !candidate.mergedInto && dedupKey(candidate) === dedupKey(record)) : undefined
    if (first) record.mergedInto = first.id
    else if (record.state === 'pending') record.firstSurfacedAt = time
    if (record.tier === 'passive' && options.isOtherAgentWorking?.(record.workspaceId, record.actor.id)) record.suppressed = true
    file.setSync([...file.get().map(candidate => candidate.id === first?.id
      ? { ...candidate, mergedFrom: [...(candidate.mergedFrom ?? []), record.id] } : candidate), record])
    publish(record, 'created')
    if (record.suppressed) publish(record, 'suppressed')
    arm(record)
    return copy(record)
  }
  function resolve(id: string, resolution: InterruptResolution, detail: ResolveInterruptOptions = {}): Interrupt {
    const current = get(id)
    if (!current || current.state !== 'pending') throw new MessageError({ key: 'context:interrupts.errors.notPending' }, 'not-pending')
    if (current.mergedInto && (resolution === 'accept' || resolution === 'decline')) {
      resolve(current.mergedInto, resolution, detail)
      return get(id)!
    }
    const state = { accept: 'answered', decline: 'declined', cancel: 'cancelled', timeout: 'expired', reply: 'replied' } as const
    if (!(resolution in state)) throw new Error(englishT('context:interruptStore.invalidResolution'))
    const record: Interrupt = { ...current, state: state[resolution], resolution, resolvedAt: now(),
      ...(detail.answer ? { answer: copy(detail.answer) } : {}), ...(detail.answeredBy ? { answeredBy: detail.answeredBy } : {}),
      ...(resolution === 'cancel' ? { cancelledBy: detail.cancelledBy ?? 'human' } : {}) }
    const records = file.get()
    const children = records.filter(r => r.state === 'pending' && current.mergedFrom?.includes(r.id)).sort((a, b) => a.createdAt - b.createdAt)
    const updates = new Map<string, Interrupt>([[id, record]])
    let promoted: Interrupt | undefined
    if (resolution === 'cancel' || resolution === 'timeout' || resolution === 'reply') {
      // Each asker keeps its own timeout policy; an untimed peer must keep waiting.
      // Clearing one ask leaves the other askers waiting, with the oldest as root.
      if (children.length) {
        promoted = { ...children[0], mergedFrom: children.slice(1).map(r => r.id), firstSurfacedAt: now() }
        delete promoted.mergedInto
        updates.set(promoted.id, promoted)
        for (const child of children.slice(1)) updates.set(child.id, { ...child, mergedInto: promoted.id })
      }
      if (current.mergedInto) {
        const root = records.find(r => r.id === current.mergedInto)
        if (root) updates.set(root.id, { ...root, mergedFrom: root.mergedFrom?.filter(childId => childId !== id) })
      }
      delete record.mergedInto
      delete record.mergedFrom
    } else {
      for (const child of children) updates.set(child.id, { ...child, state: record.state, resolution,
        resolvedAt: record.resolvedAt, ...(record.answer ? { answer: copy(record.answer) } : {}),
        ...(record.answeredBy ? { answeredBy: record.answeredBy } : {}) })
    }
    file.setSync(records.map(r => {
      const updated = updates.get(r.id)
      if (!updated) return r
      // Tool answers are returned only to the requesting MCP server.
      if ('toolQuestion' in updated.payload) {
        const { answer: _answer, ...withoutAnswer } = updated
        return withoutAnswer
      }
      return updated
    }))
    for (const updated of updates.values()) {
      if (updated.state !== 'pending') {
        clearTimeout(timers.get(updated.id)); timers.delete(updated.id)
        publish(updated, 'resolved')
      }
    }
    if (promoted) publish(promoted, 'promoted')
    return copy(record)
  }
  function expire(time = now()): Interrupt[] {
    const expired: Interrupt[] = []
    for (const record of listAllPending()) {
      if (get(record.id)?.state !== 'pending') continue
      if (record.timeoutMs === undefined || record.createdAt + record.timeoutMs > time) continue
      expired.push(resolve(record.id, 'timeout'))
      if (record.onTimeout === 'escalate') {
        // What was asked: the asker's own words where there are any, otherwise the subject's title.
        const question = 'questions' in record.payload ? record.payload.questions[0]?.text ?? '' : 'message' in record.payload ? record.payload.message
          : 'site' in record.payload ? t('boards:card.interruptComment.login', { site: record.payload.site })
          : 'escalation' in record.payload ? record.payload.escalation.summary
          : 'boardName' in record.payload ? t('boards:card.interruptComment.joinBoard', { board: record.payload.boardName })
          : 'mapName' in record.payload ? t('context:interrupts.subject.joinMap', { map: record.payload.mapName })
          : 'itemName' in record.payload ? record.payload.itemName
          : 'extensionApproval' in record.payload ? record.payload.extensionApproval.name
          : 'toolApproval' in record.payload ? record.payload.toolApproval.service
          : 'toolQuestion' in record.payload ? record.payload.toolQuestion.service
          : t('context:interrupts.subject.panel', { panel: record.payload.panelId })
        create({ actor: record.actor, workspaceId: record.workspaceId, source: record.source === 'terminal-hook' || record.source === 'notify' ? 'cate-ask' : record.source,
          askerPanelId: record.askerPanelId, surfaceId: record.surfaceId, reason: 'disambiguate-input', affordances: { cancel: true }, payload: { message: t('context:interrupts.gaveUp', { name: record.actor.displayName, question }) } })
      }
    }
    return expired
  }
  function appendToolApproval(id: string, item: import('../../shared/externalTools/types').ToolApproval['items'][number]): Interrupt {
    const current = get(id)
    if (!current || current.state !== 'pending' || !('toolApproval' in current.payload)) throw new Error(englishT('context:interruptStore.approvalClosed'))
    const toolApproval = current.payload.toolApproval
    const record = { ...current, payload: { toolApproval: { ...toolApproval, items: [...toolApproval.items, copy(item)] } } }
    file.setSync(file.get().map(candidate => candidate.id === id ? record : candidate))
    publish(record, 'updated')
    return copy(record)
  }
  function removeToolApprovalItem(id: string, itemId: string): void {
    const current = get(id)
    if (!current || current.state !== 'pending' || !('toolApproval' in current.payload)) return
    const { toolApproval } = current.payload
    const items = toolApproval.items.filter(item => item.id !== itemId)
    if (items.length === toolApproval.items.length) return
    if (!items.length) {
      resolve(id, 'cancel', { cancelledBy: 'asker-exit' })
      return
    }
    const record = { ...current, payload: { toolApproval: { ...toolApproval, items } } }
    file.setSync(file.get().map(candidate => candidate.id === id ? record : candidate))
    publish(record, 'updated')
  }
  function markSeen(id: string): void {
    const current = get(id)
    if (!current || current.state !== "pending" || current.seenAt !== undefined) return
    const record = { ...current, seenAt: now() }
    file.setSync(file.get().map(r => r.id === id ? record : r))
    publish(record, "updated")
  }
  function markNotified(id: string): void {
    const current = get(id)
    if (!current || current.state !== 'pending' || current.mergedInto) return
    const record = { ...current, firstSurfacedAt: current.firstSurfacedAt ?? now() }
    file.setSync(file.get().map(r => r.id === id ? record : r))
    publish(record, 'notified')
  }
  function setDeferredUntil(id: string, deadline: number): void {
    const current = get(id)
    if (!current || current.state !== 'pending' || current.deferredUntil === deadline) return
    const record = { ...current, deferredUntil: deadline }
    file.setSync(file.get().map(r => r.id === id ? record : r))
    publish(record, 'updated')
  }
  function prepareJoinApproval(id: string, answeredBy: string, applied = false): void {
    const current = get(id)
    if (!current || current.reason !== 'join-request') throw new Error(englishT('context:interruptStore.participationMissing'))
    const record = { ...current, joinApproval: { answeredBy, applied } }
    file.setSync(file.get().map(r => r.id === id ? record : r))
    publish(record, 'updated')
  }
  /** Take back an Allow that was recorded and then could not be given: the request waits for a new answer. */
  function withdrawJoinApproval(id: string): void {
    const current = get(id)
    if (!current || current.reason !== 'join-request' || !current.joinApproval || current.joinApproval.applied) return
    const { joinApproval: _withdrawn, ...record } = current
    file.setSync(file.get().map(r => r.id === id ? record : r))
    publish(record, 'updated')
  }
  return { create, appendToolApproval, removeToolApprovalItem, resolve, clear: (id: string, answeredBy?: string) => resolve(id, 'cancel', { cancelledBy: 'human', answeredBy }),
    get, list, listPending, listAllPending, load, expire, markSeen, markNotified, setDeferredUntil, prepareJoinApproval, withdrawJoinApproval,
    subscribe(callback: (record: Interrupt, event: InterruptLogEntry['event']) => void) { subscribers.add(callback); return () => { subscribers.delete(callback) } },
    dispose() { disposed = true; for (const timer of timers.values()) clearTimeout(timer); timers.clear(); subscribers.clear() },
  }
}
export type InterruptStore = ReturnType<typeof createInterruptStore>
