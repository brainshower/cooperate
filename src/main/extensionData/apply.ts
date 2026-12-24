import { englishT } from '../../shared/i18n'
// =============================================================================
// Adds, edits and removes of records in one item (REQ-043, REQ-044). Every
// operation is checked first against the declaration, on a copy of the item's
// records; only when all pass is anything written, as one change set. `data
// add`, `edit` and `remove` are one operation each through the same path.
// =============================================================================

import { DATA_APPLY_MAX_OPS } from '../../shared/dataCommands'
import type { By, LoggedChange } from '../../shared/extensionData'
import { byFor } from './changeDelivery'
import { requireChangeDeclared } from './crossExtension'
import { bodyRefusal, checkFieldValue, dayRefusal, fieldNameRefusal, storedRecordRefusal } from './fieldChecks'
import type { ItemStore, LoadedItem } from './itemStore'
import { linksTo, resolveLink } from './links'
import { newRecordId, readRecords, recordPath, type StoredRecord } from './records'
import { Refused, refuse, type DataCaller } from './types'

export interface OpsOutcome {
  applied: number
  added: Array<{ ref: string | null; id: string; kind: string }>
  edited: string[]
  removed: string[]
  /** Records as they are after the change, by id. */
  records: Map<string, StoredRecord>
  /** For each edited record, the fields that were named. */
  changed: Map<string, string[]>
  /** For each removed record, how many records linked to it, by their kind. */
  linkedFrom: Map<string, Map<string, number>>
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Check and apply record operations to an item. The caller holds the item's lock and has checked control and read-only. */
export async function applyRecordOps(store: ItemStore, caller: DataCaller, item: LoadedItem, ops: unknown, options: { fromText?: boolean; indexed?: boolean } = {}): Promise<OpsOutcome> {
  if (!Array.isArray(ops)) refuse('bad-args', englishT('extensions:recordChanges.list'))
  if (ops.length > DATA_APPLY_MAX_OPS) refuse('bad-args', englishT('extensions:recordChanges.operationLimit', { limit: String(DATA_APPLY_MAX_OPS), countValue: String(ops.length) }))
  const declaration = store.declarationOf(item)
  const holds = declaration.data.itemKinds[item.file.kind]?.records ?? []
  const by: By = byFor(caller, item.entry.extension)
  const at = store.stamp()
  const original = new Map((await readRecords(store.fs, item.folder)).map(record => [record.id, record]))
  const local = new Map(original)
  const refs = new Map<string, string>()
  const outcome: OpsOutcome = { applied: 0, added: [], edited: [], removed: [], records: new Map(), changed: new Map(), linkedFrom: new Map() }
  const changes: LoggedChange[] = []
  const usedIds = new Set(original.keys())

  const recordKind = (kind: unknown) => {
    if (typeof kind !== 'string' || !declaration.data.recordKinds[kind] || !holds.includes(kind)) {
      refuse('no-such-kind', englishT('extensions:recordChanges.unsupportedRecordKind', { item: String(item.file.kind === '' ? 'This item' : `A ${item.file.kind}`), kind: String(String(kind)), detail: String(holds.length > 0 ? ` (it holds ${holds.join(', ')})` : '') }), { kinds: holds })
    }
    return { name: kind, declared: declaration.data.recordKinds[kind]! }
  }
  const idOf = (reference: unknown): string => {
    if (typeof reference !== 'string' || reference === '') refuse('bad-args', englishT('extensions:recordChanges.recordId'))
    if (!reference.startsWith('$')) return reference
    const id = refs.get(reference.slice(1))
    if (!id) refuse('bad-args', englishT('extensions:recordChanges.unknownReference', { ref: String(reference.slice(1)) }))
    return id
  }
  const existing = (reference: unknown): StoredRecord => {
    const id = idOf(reference)
    const record = local.get(id)
    if (!record) refuse('no-such-record', englishT('extensions:recordChanges.recordMissing', { record: String(id), item: String(item.file.name), itemId: String(item.id) }))
    return record
  }
  /** Check named values and put them in `fields`; returns the names. */
  const setFields = async (kind: ReturnType<typeof recordKind>, fields: Record<string, unknown>, set: unknown): Promise<string[]> => {
    if (set === undefined || set === null) return []
    if (!isObject(set)) refuse('bad-args', englishT('extensions:recordChanges.fieldValues'))
    const names: string[] = []
    for (const [name, given] of Object.entries(set)) {
      const refused = fieldNameRefusal(name, kind.declared.fields, kind.name)
      if (refused) throw new Refused(refused)
      const field = kind.declared.fields[name]!
      if (field.type === 'file') refuse('field-not-changeable', englishT('extensions:recordChanges.useAttach', { field: String(name), detail: String(name) }), { field: name })
      names.push(name)
      if (given === null || given === undefined) {
        if (field.required) refuse('field-required', englishT('extensions:recordChanges.requiredField', { field: String(name), detail: String(field.meaning || name) }), { field: name })
        delete fields[name]
        continue
      }
      const value = field.type === 'link' && typeof given === 'string' && given.startsWith('$') ? idOf(given) : given
      const checked = checkFieldValue(name, field, value, options.fromText === true)
      if (!checked.ok) throw new Refused(checked.refusal)
      const timed = caller.kind !== 'panel' && fields[name] !== checked.value ? dayRefusal(name, field, checked.value) : null
      if (timed) throw new Refused(timed)
      fields[name] = field.type === 'link' && field.to ? await resolveLink(store, item, local, name, field.to, checked.value as string) : checked.value
    }
    return names
  }
  const bodyOf = (given: unknown): string | undefined => {
    if (given === undefined || given === null) return undefined
    if (typeof given !== 'string') refuse('bad-args', englishT('extensions:recordChanges.bodyText'))
    return given
  }

  for (const [index, raw] of ops.entries()) {
    try {
      if (!isObject(raw) || typeof raw.op !== 'string') refuse('bad-args', englishT('extensions:recordChanges.operationShape'))
      if (raw.op === 'add') {
        const kind = recordKind(raw.kind)
        requireChangeDeclared(store, caller, item.entry.extension, kind.name)
        if (raw.ref !== undefined && (typeof raw.ref !== 'string' || !/^[A-Za-z0-9_-]+$/.test(raw.ref) || refs.has(raw.ref))) refuse('bad-args', englishT('extensions:recordChanges.uniqueReference'))
        const fields: Record<string, unknown> = {}
        await setFields(kind, fields, raw.set)
        const body = bodyOf(raw.body) ?? ''
        const stamped = outcome.added.length === 0 ? at : store.stamp()
        const record: StoredRecord = { id: newRecordId(kind.name, id => usedIds.has(id)), kind: kind.name, fields, created: stamped, updated: at, updatedBy: by, body }
        const refused = storedRecordRefusal(kind.declared, kind.name, fields, body)
        if (refused) throw new Refused(refused)
        usedIds.add(record.id)
        local.set(record.id, record)
        if (typeof raw.ref === 'string') refs.set(raw.ref, record.id)
        outcome.added.push({ ref: typeof raw.ref === 'string' ? raw.ref : null, id: record.id, kind: kind.name })
        changes.push({ action: 'add', record: record.id, kind: kind.name })
      } else if (raw.op === 'edit') {
        const before = existing(raw.record)
        const kind = recordKind(before.kind)
        requireChangeDeclared(store, caller, item.entry.extension, kind.name)
        const fields = { ...before.fields }
        const named = await setFields(kind, fields, raw.set)
        if (raw.unset !== undefined && raw.unset !== null) {
          if (!Array.isArray(raw.unset) || raw.unset.some(name => typeof name !== 'string')) refuse('bad-args', englishT('extensions:recordChanges.unsetFields'))
          for (const name of raw.unset as string[]) {
            // A field a hand edit added, which the kind doesn't declare, can be cleared.
            if (!kind.declared.fields[name] && name in fields) { delete fields[name]; named.push(name); continue }
            const refused = fieldNameRefusal(name, kind.declared.fields, kind.name)
            if (refused) throw new Refused(refused)
            const field = kind.declared.fields[name]!
            if (field.required) refuse('field-required', englishT('extensions:recordChanges.clearRequiredField', { field: String(name), detail: String(field.meaning || name) }), { field: name })
            if (field.type === 'file') refuse('field-not-changeable', englishT('extensions:recordChanges.useDetach', { field: String(name) }), { field: name })
            delete fields[name]
            named.push(name)
          }
        }
        const body = bodyOf(raw.body)
        if (body !== undefined) named.push('body')
        if (named.length === 0) refuse('bad-args', englishT('extensions:recordChanges.editFields'))
        if (body !== undefined) {
          const refused = bodyRefusal(kind.declared, body)
          if (refused) throw new Refused(refused)
        }
        // What a hand edit left invalid stays until it is fixed; a change adds nothing invalid.
        const refused = storedRecordRefusal(kind.declared, kind.name, fields, body ?? before.body, before)
        if (refused) throw new Refused(refused)
        const record: StoredRecord = { id: before.id, kind: kind.name, fields, created: before.created || at, updated: at, updatedBy: by, body: body ?? before.body }
        local.set(record.id, record)
        const names = [...new Set(named)]
        if (!outcome.edited.includes(record.id)) outcome.edited.push(record.id)
        outcome.changed.set(record.id, [...new Set([...(outcome.changed.get(record.id) ?? []), ...names])])
        changes.push({ action: 'edit', record: record.id, kind: kind.name, fields: names })
      } else if (raw.op === 'remove') {
        const record = existing(raw.record)
        requireChangeDeclared(store, caller, item.entry.extension, record.kind)
        outcome.linkedFrom.set(record.id, await linksTo(store, item, record, local))
        local.delete(record.id)
        outcome.removed.push(record.id)
        outcome.records.set(record.id, record)
        changes.push({ action: 'remove', record: record.id, kind: record.kind })
      } else refuse('bad-args', englishT('extensions:recordChanges.unknownOperation', { operation: String(raw.op) }))
    } catch (error) {
      if (error instanceof Refused && options.indexed) throw new Refused({ ...error.refusal, index })
      throw error
    }
  }
  if (changes.length === 0) refuse('bad-args', englishT('extensions:recordChanges.empty'))

  const writes = [...local.values()].filter(record => original.get(record.id) !== record)
  const removes = [...original.keys()].filter(id => !local.has(id))
  for (const record of writes) outcome.records.set(record.id, record)
  outcome.edited = outcome.edited.filter(id => local.has(id) && original.has(id))
  outcome.applied = ops.length
  // All or none: removed records (and their attached files) are set aside rather than deleted, so they
  // and every write can be put back if a later step fails, the log line included.
  const staging = store.stagingFolder(item, at)
  const written: StoredRecord[] = []
  const staged: string[] = []
  const undo = async (): Promise<void> => {
    // What can't be put back now stays set aside, and is put back when the workspace next opens.
    let allBack = true
    for (const id of staged.splice(0).reverse()) {
      try { await store.unstageRecord(item, id, staging) } catch (again) { allBack = false; store.logger.error(`[extension data] could not put ${id} back in ${item.id}`, again) }
    }
    for (const record of written.splice(0)) {
      const before = original.get(record.id)
      try {
        if (before) await store.writeRecord(item, before)
        else { store.track(recordPath(store.fs, item.folder, record.id), null); await store.fs.remove(recordPath(store.fs, item.folder, record.id)) }
      } catch (again) { store.logger.error(`[extension data] could not undo a change to ${record.id} in ${item.id}`, again) }
    }
    if (allBack) await store.discardStaging(staging)
  }
  await store.commit(item, by, changes, async () => {
    try {
      for (const record of writes) { written.push(record); await store.writeRecord(item, record) }
      for (const id of removes) { staged.push(id); await store.stageRecord(item, id, staging) }
    } catch (error) {
      await undo()
      throw error
    }
    return undo
  }, at)
  await store.discardStaging(staging)
  return outcome
}

/** A human-ready "2 notes" for what linked to a removed record. */
export function linkedFromWords(item: LoadedItem, counts: Map<string, number>): string {
  const kinds = item.known?.declaration.data.recordKinds ?? {}
  const parts = [...counts].map(([kind, count]) => `${count} ${count === 1 ? kinds[kind]?.label ?? kind : kinds[kind]?.plural ?? `${kind}s`}`)
  return parts.length <= 1 ? parts[0] ?? '' : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}
