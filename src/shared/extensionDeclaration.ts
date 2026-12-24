import { checkExtensionSkills, type ExtensionSkill } from './extensionSkills'
import { checkText } from './extensionCheckText'
// =============================================================================
// What an extension declares (Extensions Requirements §7.3): its kinds of item
// and record, their fields, and the other extensions' data it reads and
// changes. `checkManifest` turns an untrusted manifest into a declaration or a
// full list of problems; `describeDeclaration` is what `data describe` returns;
// `accessEntries` is what the install card and Settings say it can reach (§7.4).
//
// Pure: file checks go through a probe, so main, the CLI and the tests share it.
// =============================================================================

import { englishText, messageText, type AppKey, type MessageRef } from './i18n'
import { BUILTIN_COMMAND_NAMES, checkActionDeclarations, extensionRelativePath, checkSourceDeclarations, type ActionDeclaration, type SourceDeclaration } from './actionSchema'
import type { ExtensionPanelDef, ExtensionServerSpec } from './extensions'
import { PROJECT_DIR } from './brandFolders'

export const ITEM_ACTIONS = ['new', 'open', 'rename', 'archive', 'delete'] as const
export type ItemAction = (typeof ITEM_ACTIONS)[number]

export const FIELD_TYPES = ['text', 'markdown', 'number', 'yesno', 'date', 'choice', 'list', 'link', 'file'] as const
export type FieldType = (typeof FIELD_TYPES)[number]
/** What a list can hold. */
export const LIST_ITEM_TYPES = ['text', 'number', 'yesno', 'date'] as const
export type ListItemType = (typeof LIST_ITEM_TYPES)[number]

/** Fields CoOperate sets on every record; an extension can't declare or change them. */
export const CATE_FIELDS = ['id', 'created', 'updated', 'updatedBy'] as const
export const RESERVED_FIELD_NAMES = ['id', 'kind', 'created', 'updated', 'updatedBy'] as const

export interface LinkTarget { kind: string; scope: 'same-item' | 'other-item'; itemKind?: string }
export interface FieldDeclaration {
  meaning: string
  type: FieldType
  required: boolean
  /** Saved interaction state is readable and logged, but does not prompt Release. */
  interactionState?: boolean
  allowed?: string[]
  min?: number
  max?: number
  of?: ListItemType
  to?: LinkTarget
  /** Set by CoOperate, never by a command. */
  setBy?: 'cate'
}
export interface BodyDeclaration { meaning: string; type: 'markdown' | 'text'; required: boolean }
export interface RecordKindDeclaration { label: string; plural: string; fields: Record<string, FieldDeclaration>; body?: BodyDeclaration }
export interface ItemKindDeclaration { label: string; plural: string; actions: ItemAction[]; single: boolean; records: string[] }
export interface DataDeclaration {
  formatVersion: number
  upgrade?: string
  newItemsIn: 'workspace' | { folder: string }
  sample?: string
  settings: Record<string, FieldDeclaration>
  itemKinds: Record<string, ItemKindDeclaration>
  recordKinds: Record<string, RecordKindDeclaration>
}
export interface CrossExtensionAccess { extension: string; kinds: string[] }

/** The manifest as CoOperate keeps it: checked, defaults filled. */
export interface ExtensionDeclaration {
  /** Host-derived from executable proofs during install. */
  customSources?: Record<string, string>
  id: string
  name: string
  icon?: string
  whenToUse: string
  howTo?: string
  panels: ExtensionPanelDef[]
  frontend?: string
  server?: ExtensionServerSpec
  cateApi: string[]
  data: DataDeclaration
  sources?: Record<string, SourceDeclaration>
  skills?: ExtensionSkill[]
  actions?: Record<string, ActionDeclaration>
  reads: CrossExtensionAccess[]
  changes: CrossExtensionAccess[]
}

export interface ManifestProblem { file: string; path?: string; message: string }

/** What the checks need to know about the folder. */
export interface ManifestProbe {
  readText?(relativePath: string): string
  fileExists(relativePath: string): boolean
  dirExists(relativePath: string): boolean
  /** Whether the upgrade module exports `upgrade`; undefined when it can't be told here. */
  exportsUpgrade?(relativePath: string): boolean | undefined
}

export const MANIFEST_FILE = 'manifest.json'
export const DEFAULT_FRONTEND_ENTRY = 'index.html'
const KIND_NAME = /^[a-z][a-z0-9-]*$/
const RECORD_KIND_NAME = /^[a-z][a-z0-9]*$/
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]*$/
export const ICON_NAME = /^[a-z][a-z0-9-]*$/

/** Host scopes an agent-built extension may declare, in card order (§7.4). */
export const ACCESS_SCOPES = ['workspace.read', 'ui.notify', 'browser', 'agent', 'files.drop'] as const
export type AccessScope = (typeof ACCESS_SCOPES)[number]
/** Scopes every agent-built panel has without declaring them: its own panel
 *  state and the theme. Declaring them is allowed and adds no access sentence. */
export const IMPLICIT_SCOPES = ['storage', 'theme'] as const

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const quote = (name: string) => `"${name}"`

/** Where JSON text first goes wrong, as an offset; -1 when it can't be told.
 *  `JSON.parse` only names a position in some engines. */
function jsonErrorOffset(text: string): number {
  let at = 0
  const space = () => { while (at < text.length && ' \t\r\n'.includes(text[at]!)) at++ }
  const fail = (): never => { throw at }
  function string(): void {
    at++
    while (at < text.length && text[at] !== '"') {
      if (text[at] === '\n') fail()
      at += text[at] === '\\' ? 2 : 1
    }
    if (at >= text.length) fail()
    at++
  }
  function value(): void {
    space()
    const char = text[at]
    if (char === '{' || char === '[') {
      const close = char === '{' ? '}' : ']'
      at++; space()
      if (text[at] === close) { at++; return }
      for (;;) {
        space()
        if (char === '{') { if (text[at] !== '"') fail(); string(); space(); if (text[at] !== ':') fail(); at++ }
        value(); space()
        if (text[at] === ',') { at++; continue }
        if (text[at] === close) { at++; return }
        fail()
      }
    }
    if (char === '"') { string(); return }
    const literal = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(at))
    if (!literal) fail()
    at += literal![0].length
  }
  try { value(); space(); return at < text.length ? at : -1 }
  catch (offset) { return typeof offset === 'number' ? offset : -1 }
}

/** Parse manifest text; a syntax error names its line and column. */
export function parseManifestText(text: string): { value: unknown } | { problem: ManifestProblem } {
  try { return { value: JSON.parse(text) } }
  catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).split('\n')[0]!
    const offset = Math.min(Math.max(jsonErrorOffset(text), 0), text.length)
    const before = text.slice(0, offset)
    const line = before.split('\n').length
    const column = before.length - before.lastIndexOf('\n')
    return { problem: { file: MANIFEST_FILE, message: checkText('manifest.invalidJson', { line, column, detail }) } }
  }
}

function checkField(raw: unknown, at: string, problems: ManifestProblem[], context: { recordKinds: string[]; itemKinds: Record<string, string[]>; allowLinks: boolean }): FieldDeclaration | null {
  const problem = (message: string, sub = '') => { problems.push({ file: MANIFEST_FILE, path: sub ? `${at}.${sub}` : at, message }) }
  if (!isObject(raw)) { problem(checkText('field.objectWithType')); return null }
  const type = raw.type
  if (typeof type !== 'string' || !(FIELD_TYPES as readonly string[]).includes(type)) { problem(checkText('field.validType', { types: FIELD_TYPES.join(', ') })); return null }
  const field: FieldDeclaration = { meaning: typeof raw.meaning === 'string' ? raw.meaning : '', type: type as FieldType, required: raw.required === true }
  if (raw.required !== undefined && typeof raw.required !== 'boolean') problem(checkText('field.requiredBoolean'))
  if (raw.interactionState !== undefined && typeof raw.interactionState !== 'boolean') problem(checkText('field.interactionStateBoolean'))
  if (raw.interactionState === true) field.interactionState = true
  if (raw.setBy !== undefined) {
    if (raw.setBy !== 'cate') problem(checkText('field.setByHost', { owner: 'cate' }))
    else field.setBy = 'cate'
  }
  // A declaration only narrows the rules: a field CoOperate sets can't be made changeable.
  if (raw.changeable !== undefined && typeof raw.changeable !== 'boolean') problem(checkText('field.changeableBoolean'))
  if (raw.changeable === true && raw.setBy === 'cate') problem(checkText('field.hostFieldReadOnly'))
  if (raw.changeable === false && raw.setBy !== 'cate') field.setBy = 'cate'
  if (field.setBy && field.required) problem(checkText('field.hostFieldOptional'))
  if (type === 'choice') {
    if (!Array.isArray(raw.allowed) || raw.allowed.length === 0) problem(checkText('field.allowedNonempty'))
    else if (raw.allowed.some(value => !isText(value))) problem(checkText('field.allowedText'))
    else if (new Set(raw.allowed).size !== raw.allowed.length) problem(checkText('field.allowedDistinct'))
    else field.allowed = raw.allowed as string[]
  } else if (raw.allowed !== undefined) problem(checkText('field.allowedOnlyForChoice'))
  if (raw.min !== undefined || raw.max !== undefined) {
    if (type !== 'number') problem(checkText('field.boundsOnlyForNumber'))
    else {
      if (raw.min !== undefined && typeof raw.min !== 'number') problem(checkText('field.minNumber'))
      else if (raw.max !== undefined && typeof raw.max !== 'number') problem(checkText('field.maxNumber'))
      else if (typeof raw.min === 'number' && typeof raw.max === 'number' && raw.min > raw.max) problem(checkText('field.minBelowMax'))
      else { if (typeof raw.min === 'number') field.min = raw.min; if (typeof raw.max === 'number') field.max = raw.max }
    }
  }
  if (type === 'list') {
    if (typeof raw.of !== 'string' || !(LIST_ITEM_TYPES as readonly string[]).includes(raw.of)) problem(checkText('field.validListElement', { types: LIST_ITEM_TYPES.join(', ') }))
    else field.of = raw.of as ListItemType
  } else if (raw.of !== undefined) problem(checkText('field.ofOnlyForList'))
  if (type === 'link') {
    const to = raw.to
    if (!context.allowLinks) problem(checkText('field.settingCannotLink'))
    else if (!isObject(to) || typeof to.kind !== 'string') problem(checkText('field.linkTargetKind'), 'to')
    else if (!context.recordKinds.includes(to.kind)) problem(checkText('field.unknownLinkTarget', { kind: quote(to.kind) }), 'to')
    else if (to.scope !== 'same-item' && to.scope !== 'other-item') problem(checkText('field.linkScope'), 'to')
    else if (to.scope === 'other-item') {
      if (typeof to.itemKind !== 'string' || !(to.itemKind in context.itemKinds)) problem(checkText('field.declaredTargetItemKind'), 'to')
      else if (!context.itemKinds[to.itemKind]!.includes(to.kind)) problem(checkText('field.itemKindDoesNotHoldRecords', { itemKind: quote(to.itemKind), recordKind: quote(to.kind) }), 'to')
      else field.to = { kind: to.kind, scope: 'other-item', itemKind: to.itemKind }
    } else field.to = { kind: to.kind, scope: 'same-item' }
  } else if (raw.to !== undefined) problem(checkText('field.toOnlyForLink'))
  if (type === 'file' && !context.allowLinks) problem(checkText('field.settingCannotBeFile'))
  return field
}

function checkFields(raw: unknown, at: string, problems: ManifestProblem[], context: Parameters<typeof checkField>[3]): Record<string, FieldDeclaration> {
  const fields: Record<string, FieldDeclaration> = {}
  if (raw === undefined) return fields
  if (!isObject(raw)) { problems.push({ file: MANIFEST_FILE, path: at, message: checkText('field.fieldsObject') }); return fields }
  for (const [name, value] of Object.entries(raw)) {
    const path = `${at}.${name}`
    if ((RESERVED_FIELD_NAMES as readonly string[]).includes(name)) { problems.push({ file: MANIFEST_FILE, path, message: checkText('field.reserved', { field: quote(name) }) }); continue }
    if (!FIELD_NAME.test(name)) { problems.push({ file: MANIFEST_FILE, path, message: checkText('field.validName') }); continue }
    const field = checkField(value, path, problems, context)
    if (field) fields[name] = field
  }
  return fields
}

function checkCrossAccess(raw: unknown, at: 'reads' | 'changes', ownId: string, problems: ManifestProblem[]): CrossExtensionAccess[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) { problems.push({ file: MANIFEST_FILE, path: at, message: checkText('access.declarationList') }); return [] }
  const entries: CrossExtensionAccess[] = []
  raw.forEach((value, index) => {
    const path = `${at}.${index}`
    if (!isObject(value) || typeof value.extension !== 'string' || !KIND_NAME.test(value.extension)) { problems.push({ file: MANIFEST_FILE, path, message: checkText('access.otherExtensionId') }); return }
    if (value.extension === ownId) { problems.push({ file: MANIFEST_FILE, path, message: checkText('access.noOwnExtension') }); return }
    if (!Array.isArray(value.kinds) || value.kinds.length === 0 || value.kinds.some(kind => typeof kind !== 'string' || !RECORD_KIND_NAME.test(kind))) {
      problems.push({ file: MANIFEST_FILE, path: `${path}.kinds`, message: checkText('access.recordKinds') }); return
    }
    const existing = entries.find(entry => entry.extension === value.extension)
    if (existing) existing.kinds = [...new Set([...existing.kinds, ...value.kinds as string[]])]
    else entries.push({ extension: value.extension, kinds: [...new Set(value.kinds as string[])] })
  })
  return entries
}

export interface ManifestCheckOptions {
  /** Ids an extension can't take: the built-in panel types. */
  reservedIds?: readonly string[]
}

/** Check a parsed manifest fully. Every problem is reported, not only the first. */
export function checkManifest(parsed: unknown, probe: ManifestProbe, options: ManifestCheckOptions = {}): { declaration: ExtensionDeclaration | null; problems: ManifestProblem[] } {
  const problems: ManifestProblem[] = []
  const problem = (path: string | undefined, message: string, file = MANIFEST_FILE) => { problems.push({ file, ...(path ? { path } : {}), message }) }
  if (!isObject(parsed)) { problem(undefined, checkText('manifest.jsonObject')); return { declaration: null, problems } }

  const manifestKeys = ['id', 'version', 'name', 'icon', 'whenToUse', 'howTo', 'guide', 'panels', 'frontend', 'server', 'cateApi', 'data', 'reads', 'changes', 'sources', 'actions', 'skills']
  for (const key of Object.keys(parsed)) if (!manifestKeys.includes(key)) problem(key, checkText('manifest.unknownKey'))

  let id = ''
  if (typeof parsed.id !== 'string' || !KIND_NAME.test(parsed.id)) problem('id', checkText('manifest.validId'))
  else if ((BUILTIN_COMMAND_NAMES as readonly string[]).includes(parsed.id)) problem('id', checkText('manifest.builtInCommand', { id: quote(parsed.id) }))
  else if (options.reservedIds?.includes(parsed.id)) problem('id', checkText('manifest.builtInPanel', { id: quote(parsed.id) }))
  else id = parsed.id
  if (!isText(parsed.name)) problem('name', checkText('manifest.extensionName'))
  if (parsed.icon !== undefined && (typeof parsed.icon !== 'string' || !ICON_NAME.test(parsed.icon))) problem('icon', checkText('manifest.iconName'))
  if (!isText(parsed.whenToUse)) problem('whenToUse', checkText('manifest.usage'))
  if (parsed.howTo !== undefined && typeof parsed.howTo !== 'string') problem('howTo', checkText('manifest.oneLine'))

  if (parsed.guide !== undefined) problem('guide', checkText('manifest.guide'))

  const panels: ExtensionPanelDef[] = []
  if (!Array.isArray(parsed.panels) || parsed.panels.length !== 1) problem('panels', checkText('manifest.onePanel'))
  else {
    const panel = parsed.panels[0]
    if (!isObject(panel) || !isText(panel.id) || !isText(panel.label)) problem('panels.0', checkText('manifest.panelIdAndLabel'))
    else panels.push({ id: panel.id, label: panel.label })
  }

  let server: ExtensionServerSpec | undefined
  if (parsed.server !== undefined) {
    if (!isObject(parsed.server) || !isText(parsed.server.command)) problem('server', checkText('manifest.serverCommand'))
    else server = { command: parsed.server.command, ...(isText(parsed.server.readyPath) ? { readyPath: parsed.server.readyPath } : {}), ...(isText(parsed.server.portEnv) ? { portEnv: parsed.server.portEnv } : {}) }
  }
  let frontend: string | undefined
  if (parsed.frontend !== undefined && (typeof parsed.frontend !== 'string' || !extensionRelativePath(parsed.frontend))) problem('frontend', checkText('manifest.fileInside'))
  else {
    frontend = typeof parsed.frontend === 'string' ? parsed.frontend : undefined
    const entry = frontend ?? DEFAULT_FRONTEND_ENTRY
    if (!server && !probe.fileExists(entry)) problem(undefined, 'missing', entry)
  }

  const cateApi: string[] = []
  if (parsed.cateApi !== undefined) {
    if (!Array.isArray(parsed.cateApi)) problem('cateApi', checkText('manifest.scopeList'))
    else parsed.cateApi.forEach((scope, index) => {
      if (typeof scope !== 'string' || !([...ACCESS_SCOPES, ...IMPLICIT_SCOPES] as string[]).includes(scope)) problem(`cateApi.${index}`, checkText('manifest.invalidScope', { scope: quote(String(scope)), scopes: ACCESS_SCOPES.join(', ') }))
      else if (!cateApi.includes(scope)) cateApi.push(scope)
    })
  }

  const data: DataDeclaration = { formatVersion: 1, newItemsIn: 'workspace', settings: {}, itemKinds: {}, recordKinds: {} }
  const sources = checkSourceDeclarations(parsed.sources, probe, problem)
  // Existing item APIs need a kind to open, rename and archive even when all records live in files.
  const rawData = parsed.data === undefined && Object.keys(sources).length
    ? { itemKinds: { item: { label: 'item', plural: 'items', actions: ITEM_ACTIONS } } }
    : parsed.data
  if (!isObject(rawData)) problem('data', checkText('manifest.declareItemKinds'))
  else {
    if (rawData.formatVersion !== undefined) {
      if (typeof rawData.formatVersion !== 'number' || !Number.isInteger(rawData.formatVersion) || rawData.formatVersion < 1) problem('data.formatVersion', checkText('manifest.positiveFormatVersion'))
      else data.formatVersion = rawData.formatVersion
    }
    if (rawData.upgrade !== undefined) {
      if (typeof rawData.upgrade !== 'string' || !extensionRelativePath(rawData.upgrade)) problem('data.upgrade', checkText('manifest.fileInside'))
      else if (!probe.fileExists(rawData.upgrade)) problem(undefined, 'missing', rawData.upgrade)
      else if (probe.exportsUpgrade?.(rawData.upgrade) === false) problem(undefined, checkText('manifest.upgradeExport'), rawData.upgrade)
      else data.upgrade = rawData.upgrade
    } else if (data.formatVersion > 1) problem('data.upgrade', checkText('manifest.upgradeRequired'))
    if (rawData.newItemsIn !== undefined && rawData.newItemsIn !== 'workspace') {
      const folder = isObject(rawData.newItemsIn) ? rawData.newItemsIn.folder : undefined
      if (typeof folder !== 'string' || !extensionRelativePath(folder) || folder.split(/[\\/]/)[0] === PROJECT_DIR) problem('data.newItemsIn', checkText('manifest.newItemsIn'))
      else data.newItemsIn = { folder }
    }
    if (rawData.sample !== undefined) {
      if (typeof rawData.sample !== 'string' || !extensionRelativePath(rawData.sample.replace(/\/+$/, ''))) problem('data.sample', checkText('manifest.folderInside'))
      else if (!probe.dirExists(rawData.sample.replace(/\/+$/, ''))) problem(undefined, 'missing', rawData.sample)
      else data.sample = rawData.sample.replace(/\/+$/, '')
    }

    const rawRecordKinds = isObject(rawData.recordKinds) ? rawData.recordKinds : {}
    if (rawData.recordKinds !== undefined && !isObject(rawData.recordKinds)) problem('data.recordKinds', checkText('manifest.recordKindsObject'))
    const recordKindNames = Object.keys(rawRecordKinds).filter(name => RECORD_KIND_NAME.test(name))
    const rawItemKinds = isObject(rawData.itemKinds) ? rawData.itemKinds : {}
    if (!isObject(rawData.itemKinds) || Object.keys(rawData.itemKinds).length === 0) problem('data.itemKinds', checkText('manifest.atLeastOneItemKind'))

    for (const [kind, value] of Object.entries(rawItemKinds)) {
      const at = `data.itemKinds.${kind}`
      if (!KIND_NAME.test(kind)) { problem(at, checkText('itemKind.validName')); continue }
      if (!isObject(value)) { problem(at, checkText('schema.object')); continue }
      const single = value.single === true
      const records: string[] = []
      if (value.records !== undefined && !Array.isArray(value.records)) problem(`${at}.records`, checkText('itemKind.recordList'))
      else for (const record of (value.records as unknown[] | undefined) ?? []) {
        if (typeof record !== 'string' || !recordKindNames.includes(record)) problem(`${at}.records`, checkText('itemKind.unknownRecordKind', { kind: quote(String(record)) }))
        else if (!records.includes(record)) records.push(record)
      }
      const actions: ItemAction[] = []
      if (!Array.isArray(value.actions) || value.actions.length === 0) problem(`${at}.actions`, checkText('itemKind.actionList', { actions: ITEM_ACTIONS.join(', ') }))
      else {
        for (const action of value.actions) {
          if (typeof action !== 'string' || !(ITEM_ACTIONS as readonly string[]).includes(action)) problem(`${at}.actions`, checkText('itemKind.unknownAction', { action: quote(String(action)), actions: ITEM_ACTIONS.join(', ') }))
          else if (!actions.includes(action as ItemAction)) actions.push(action as ItemAction)
        }
        const onlyOpen = value.actions.length === 1 && value.actions[0] === 'open'
        if (single && !onlyOpen) problem(`${at}.actions`, checkText('itemKind.singleAllowsOpen'))
        if (!single && onlyOpen) problem(`${at}.actions`, checkText('itemKind.openOnlyRequiresSingle'))
        if (!single && !actions.includes('open')) problem(`${at}.actions`, checkText('itemKind.requiresOpen'))
      }
      if (single && records.length > 0) problem(`${at}.records`, checkText('itemKind.singleHasNoRecords'))
      const label = isText(value.label) ? value.label : kind
      data.itemKinds[kind] = { label, plural: isText(value.plural) ? value.plural : `${label}s`, actions: ITEM_ACTIONS.filter(action => actions.includes(action)), single, records }
    }

    const itemKindRecords = Object.fromEntries(Object.entries(data.itemKinds).map(([kind, value]) => [kind, value.records]))
    for (const [kind, value] of Object.entries(rawRecordKinds)) {
      const at = `data.recordKinds.${kind}`
      if (!RECORD_KIND_NAME.test(kind)) { problem(at, checkText('recordKind.validName')); continue }
      if (!isObject(value)) { problem(at, checkText('schema.object')); continue }
      const label = isText(value.label) ? value.label : kind
      const record: RecordKindDeclaration = { label, plural: isText(value.plural) ? value.plural : `${label}s`,
        fields: checkFields(value.fields, `${at}.fields`, problems, { recordKinds: recordKindNames, itemKinds: itemKindRecords, allowLinks: true }) }
      if (value.body !== undefined) {
        if (!isObject(value.body)) problem(`${at}.body`, checkText('schema.object'))
        else if (value.body.type !== undefined && value.body.type !== 'markdown' && value.body.type !== 'text') problem(`${at}.body`, checkText('recordKind.bodyType'))
        else record.body = { meaning: typeof value.body.meaning === 'string' ? value.body.meaning : '', type: value.body.type === 'text' ? 'text' : 'markdown', required: value.body.required === true }
      }
      data.recordKinds[kind] = record
    }
    data.settings = checkFields(rawData.settings, 'data.settings', problems, { recordKinds: [], itemKinds: {}, allowLinks: false })
    for (const name of ['name', 'description']) if (name in data.settings) problem(`data.settings.${name}`, checkText('manifest.builtInSetting', { setting: quote(name) }))
  }

  for (const [sourceId, source] of Object.entries(sources)) {
    const standIn = source.kind === 'document' ? source.standIn : undefined
    if (standIn && typeof standIn.record === 'string' && !data.recordKinds[standIn.record]?.fields[standIn.file]) problem(`sources.${sourceId}.standIn`, checkText('manifest.standIn'))
  }
  const actions = checkActionDeclarations(parsed.actions, Object.keys(sources), Object.keys(data.recordKinds), probe, problem)
  const skills = checkExtensionSkills(parsed.skills, id, actions, [...Object.keys(sources), ...Object.keys(data.recordKinds)], probe, problem)
  const changes = checkCrossAccess(parsed.changes, 'changes', id, problems)
  const reads = checkCrossAccess(parsed.reads, 'reads', id, problems)
  // A change is also a read.
  for (const change of changes) {
    const read = reads.find(entry => entry.extension === change.extension)
    if (read) read.kinds = [...new Set([...read.kinds, ...change.kinds])]
    else reads.push({ extension: change.extension, kinds: [...change.kinds] })
  }

  if (problems.length > 0) return { declaration: null, problems }
  return { declaration: {
    id, name: (parsed.name as string).trim(), ...(typeof parsed.icon === 'string' ? { icon: parsed.icon } : {}),
    whenToUse: (parsed.whenToUse as string).trim(), ...(isText(parsed.howTo) ? { howTo: parsed.howTo.trim() } : {}),
    ...(parsed.sources !== undefined ? { sources } : {}), ...(parsed.actions !== undefined ? { actions } : {}),
    ...(parsed.skills !== undefined ? { skills } : {}),
    panels, ...(frontend ? { frontend } : {}), ...(server ? { server } : {}), cateApi, data, reads, changes,
  }, problems }
}

/** The declaration kept for an extension installed before items existed. */
export function legacyDeclaration(manifest: { id: string; name: string; panels: ExtensionPanelDef[]; frontend?: string; server?: ExtensionServerSpec; cateApi?: string[] }): ExtensionDeclaration {
  return { id: manifest.id, name: manifest.name, whenToUse: '', panels: manifest.panels, ...(manifest.frontend ? { frontend: manifest.frontend } : {}), ...(manifest.server ? { server: manifest.server } : {}),
    cateApi: manifest.cateApi ?? [], data: { formatVersion: 1, newItemsIn: 'workspace', settings: {}, itemKinds: {}, recordKinds: {} }, reads: [], changes: [] }
}

/** One line for a refusal: the first problem, as the CLI prints it. */
export function problemLine(problem: ManifestProblem): string {
  return [problem.file, ...(problem.path ? [problem.path] : []), problem.message].join(': ')
}

// -----------------------------------------------------------------------------
// data describe
// -----------------------------------------------------------------------------

export interface DescribedField {
  name: string; meaning: string; type: FieldType; required: boolean
  interactionState?: boolean
  allowed?: string[]; min?: number; max?: number; of?: ListItemType; to?: LinkTarget
  setBy?: 'cate'; changeable: boolean
}
export interface DescribedRecordKind { fields: DescribedField[]; body?: BodyDeclaration }
export interface DescribedItemKind { kind: string; actions: ItemAction[]; single: boolean; recordKinds: string[] }

/** A kind of record's fields as agents see them, with the ones CoOperate sets. */
export function describeRecordKind(kind: RecordKindDeclaration): DescribedRecordKind {
  const set = (name: string, meaning: string, type: FieldType): DescribedField => ({ name, meaning, type, required: false, setBy: 'cate', changeable: false })
  const declared = Object.entries(kind.fields).map(([name, field]): DescribedField => ({
    name, meaning: field.meaning, type: field.type, required: field.required,
    ...(field.interactionState ? { interactionState: true } : {}),
    ...(field.allowed ? { allowed: field.allowed } : {}), ...(field.min !== undefined ? { min: field.min } : {}), ...(field.max !== undefined ? { max: field.max } : {}),
    ...(field.of ? { of: field.of } : {}), ...(field.to ? { to: field.to } : {}), ...(field.setBy ? { setBy: field.setBy } : {}), changeable: !field.setBy,
  }))
  return { fields: [set('id', `The ${kind.label}'s id`, 'text'), ...declared, set('created', 'When it was made', 'date'), set('updated', 'When it last changed', 'date'), set('updatedBy', 'Who last changed it', 'text')],
    ...(kind.body ? { body: kind.body } : {}) }
}

export function describeItemKinds(data: DataDeclaration): DescribedItemKind[] {
  return Object.entries(data.itemKinds).map(([kind, value]) => ({ kind, actions: value.actions, single: value.single, recordKinds: value.records }))
}

/** The single kind of an extension that has one and nothing else to make. */
export function singleKindOf(data: DataDeclaration): string | null {
  const kinds = Object.entries(data.itemKinds)
  return kinds.length === 1 && kinds[0]![1].single ? kinds[0]![0] : null
}

// -----------------------------------------------------------------------------
// Access (§7.4)
// -----------------------------------------------------------------------------

export interface AccessEntry {
  /** Stable across versions, so a replace can tell what is new. */
  id: string
  kind: 'own' | 'scope' | 'reads' | 'changes' | 'server' | 'source' | 'skills'
  skillNames?: string[]
  source?: string
  sourceTitle?: string
  sourceAccess?: 'read' | 'read-write'
  sourceTools?: string[]
  customFile?: string
  scope?: AccessScope
  /** Plural record names, joined ("notes and groups"). */
  records?: string
  /** The other extension's name. */
  extension?: string
}

const SCOPE_SENTENCES: Record<AccessScope, AppKey> = {
  'workspace.read': 'extensions:access.workspaceRead',
  'ui.notify': 'extensions:access.notify',
  browser: 'extensions:access.browser',
  agent: 'extensions:access.agent',
  'files.drop': 'extensions:access.filesDrop',
}

/** "notes", "notes and groups", "notes, groups and tags". */
export function joinWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? ''
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

export interface OtherExtensionNames { name: string; plural(kind: string): string | undefined }

/** Everything the extension can reach, in the order of §7.4 (workspace read, its own data, the other scopes, reads, changes, server). `other` names the
 *  extensions it reads or changes; one that isn't installed is named by its id. */
export function accessEntries(declaration: ExtensionDeclaration, other: (extensionId: string) => OtherExtensionNames | undefined = () => undefined): AccessEntry[] {
  const entries: AccessEntry[] = []
  const ownRecords = Object.values(declaration.data.recordKinds).map(kind => kind.plural)
  const declared = (scope: string) => declaration.cateApi.includes(scope) || declaration.cateApi.includes(scope.split('.')[0]!)
  // Reading the workspace's files comes first, then what it saves itself, then the rest (Matt's ruling, 2026-11-12).
  for (const scope of ACCESS_SCOPES) {
    if (scope !== ACCESS_SCOPES[0] && !entries.some(entry => entry.kind === 'own') && ownRecords.length > 0) entries.push({ id: 'own', kind: 'own', records: joinWords(ownRecords) })
    if (declared(scope)) entries.push({ id: `scope:${scope}`, kind: 'scope', scope })
  }
  for (const kind of ['reads', 'changes'] as const) for (const access of declaration[kind]) {
    const names = other(access.extension)
    for (const record of access.kinds) {
      entries.push({ id: `${kind}:${access.extension}:${record}`, kind, records: names?.plural(record) ?? `${record}s`, extension: names?.name ?? access.extension })
    }
  }
  for (const [id, source] of Object.entries(declaration.sources ?? {})) {
    entries.push({ id: 'source:' + id, kind: 'source', source: id, sourceTitle: source.title, sourceAccess: source.access,
      ...(source.kind === 'mcp' && { sourceTools: [...source.tools.read.map(t => 'read:' + t), ...(source.tools.write ?? []).map(t => 'write:' + t)] }),
      ...(declaration.customSources?.[id] && {customFile: declaration.customSources[id], extension: declaration.name}) })
  }
  if (declaration.server) entries.push({ id: 'server', kind: 'server' })
  if (declaration.skills?.length) {
    const names=declaration.skills.map(s=>s.name)
    entries.push({id:'skills:'+names.slice().sort().join(','),kind:'skills',skillNames:names})
  }
  return entries
}

function accessRef(entry: AccessEntry): MessageRef {
  switch (entry.kind) {
    case 'own': return { key: 'extensions:access.own', params: { records: entry.records ?? '' } }
    case 'scope': return { key: SCOPE_SENTENCES[entry.scope!] }
    case 'reads': return { key: 'extensions:access.reads', params: { records: entry.records ?? '', extension: entry.extension ?? '' } }
    case 'changes': return { key: 'extensions:access.changes', params: { records: entry.records ?? '', extension: entry.extension ?? '' } }
    case 'skills': return {key:'extensions:access.skills',params:{names:joinWords(entry.skillNames ?? [])}}
    case 'source': if (entry.customFile) return { key: 'extensions:access.customSource', params: { extension: entry.extension ?? '', file: entry.customFile } }
      return { key: entry.sourceAccess === 'read-write' ? 'extensions:access.sourceWrite' : 'extensions:access.sourceRead', params: { title: entry.sourceTitle ?? '' } }
    case 'server': return { key: 'extensions:access.server' }
  }
}

/** The sentence on the card. */
export function accessSentence(entry: AccessEntry): string { return messageText(accessRef(entry)) }
/** The same sentence in English, for agents and the CLI. */
export function accessSentenceEnglish(entry: AccessEntry): string { return englishText(accessRef(entry)) }

/** Settings' one sentence: "Can read files in your workspaces, save notes in the folders it creates, and show notifications." */
export function accessSummary(entries: AccessEntry[]): string {
  if (entries.length === 0) return ''
  const parts = entries.map(entry => {
    if (entry.kind === 'source') return messageText({
      key: entry.sourceAccess === 'read-write' ? 'extensions:access.sourceWriteSummary' : 'extensions:access.sourceReadSummary',
      params: { title: entry.sourceTitle ?? '' },
    })
    const sentence = accessSentence(entry)
    return sentence.charAt(0).toLowerCase() + sentence.slice(1)
  })
  if (parts.length === 1) return messageText({ key: 'extensions:access.summaryOne', params: { first: parts[0]! } })
  if (parts.length === 2) return messageText({ key: 'extensions:access.summaryTwo', params: { first: parts[0]!, last: parts[1]! } })
  return messageText({ key: 'extensions:access.summaryMany', params: { list: parts.slice(0, -1).join(', '), last: parts[parts.length - 1]! } })
}

/** Entries `next` has that `previous` didn't: what a replace gains. */
export function addedAccess(previous: AccessEntry[], next: AccessEntry[]): AccessEntry[] {
  const had = new Map(previous.map(entry => [entry.id, entry]))
  return next.filter(entry => {
    const prior = had.get(entry.id)
    return !prior || (entry.kind === 'source' && ((prior.sourceAccess === 'read' && entry.sourceAccess === 'read-write') || (!!entry.customFile && !prior.customFile) || entry.sourceTools?.some(t => !prior.sourceTools?.includes(t))))
  })
}
