// =============================================================================
// Installed extensions (Extensions Requirements REQ-005 – REQ-012, REQ-048,
// REQ-049; §7.1). One app-level registry, `userData/extensions/installed.json`:
// what is installed, from which folder, under which version, and who approved
// it. `extension add` checks a folder, asks the user when REQ-008 says to, and
// installs for every workspace. An approved extension is *checking* until the
// agent that built it shows it, then *ready*. Remove keeps the entry (its
// declaration, version and fingerprint) so saved data stays readable and a
// reinstall numbers correctly.
//
// What runs is never the source folder. Installing copies the checked code to
// `userData/extensions/code/<id>/<version>/`, and panels, servers, upgrades and
// samples are served from that copy. So what the agent writes into the source
// folder reaches nobody until `extension add` has installed it, with the
// user's approval where REQ-008 asks for one (REQ-007.3, .6).
//
// No Electron here: everything outside the registry comes in through hooks.
// =============================================================================

import { randomBytes } from 'crypto'
import fsSync from 'fs'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { createJsonStateFile, type JsonStateFile } from '../jsonStateFile'
import { KeyedLock } from '../keyedLock'
import {
  ICON_NAME, MANIFEST_FILE, accessEntries, accessSentenceEnglish, checkManifest, legacyDeclaration, parseManifestText, problemLine,
  type AccessEntry, type ExtensionDeclaration, type ManifestProblem, type OtherExtensionNames,
} from '../../shared/extensionDeclaration'
import { refusal, type ApprovalState, type DataRefusal, type ExtensionAddResult, type ExtensionApproval, type ExtensionChange, type ExtensionView, type InstalledExtension, type StoredApproval } from '../../shared/extensionData'
import type { ExtensionManifest } from '../../shared/extensions'
import { approvalFor } from './approvalRules'
import { englishT, t } from '../../shared/i18n'
import { copyCode, copyDependencies, decideVersion, dependenciesFingerprint, fingerprintFolder, olderCopy, writeManifestVersion, type VersionDecision } from './extensionVersion'

export type { ApprovalState, StoredApproval, ExtensionChange }

/** Who called `extension add`. */
export interface AddCaller {
  workspaceId: string
  /** False in a remote workspace: building is local-only (REQ-013.4). */
  local: boolean
  /** The caller's actor id, when it has one. */
  actorId: string | null
  /** True for the built-in agent in a chat; false for a terminal agent. */
  chat: boolean
  /** The folder the caller ran the command in; a relative folder is read against it. */
  cwd?: string
}


export interface AgentExtensionsOptions {
  /** `userData/extensions`. */
  dir: string
  home?: string
  now?: () => Date
  logger?: Pick<Console, 'warn' | 'error'>
  /** Ids an extension can't take (the built-in panel types). */
  reservedIds?: readonly string[]
  skillTrials?(declaration:ExtensionDeclaration,folder:string,caller:AddCaller):Promise<import('../../shared/extensionData').SkillTrialSample[]>
  /** Whether an upgrade module exports `upgrade` (run in the isolated context). */
  upgradeExports?(source: string): Promise<boolean>
  /** Drop the extension's cached files and provision state, and re-read its manifest (REQ-019.2). */
  invalidate?(extensionId: string): void | Promise<void>
  stopServers?(extensionId: string): void | Promise<void>
  /** Tell the calling agent how its request ended; `wake` starts a turn on it. */
  notifyAgent?(actorId: string, message: string, wake: boolean): void | Promise<void>
  /** A terminal caller's request goes under Needs input; returns the interrupt's id. */
  openApprovalRequest?(approval: ExtensionApproval): string | undefined
  closeApprovalRequest?(interruptId: string, outcome: 'accept' | 'decline' | 'cancel'): void
  /** The installed code changed: upgrade (and retry) the extension's items in open workspaces. */
  upgradeItems?(extensionId: string): void | Promise<void>
}

/** The folder changed between being checked and being copied: nothing was installed. */
const CHANGED_WHILE_INSTALLING = 'The folder changed while it was being installed. Run extension add again.'

interface FolderCheck { declaration: ExtensionDeclaration; fingerprint: string; manifestVersion: unknown }

const KEPT_RESOLVED_APPROVALS = 200

export function createAgentExtensions(options: AgentExtensionsOptions) {
  const now = options.now ?? (() => new Date())
  const home = options.home ?? os.homedir()
  const logger = options.logger ?? console
  const listeners = new Set<(change: ExtensionChange) => void>()
  const installs = new KeyedLock()
  const registry: JsonStateFile<Record<string, InstalledExtension>> = createJsonStateFile({
    dir: options.dir, filename: 'installed.json', defaults: {}, logger,
    normalize: value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(englishT('extensions:installation.invalidRegistry'))
      return Object.fromEntries(Object.entries(value as Record<string, InstalledExtension>).filter(([id, entry]) =>
        entry && entry.id === id && typeof entry.version === 'number' && entry.declaration && typeof entry.declaration === 'object'))
    },
  })
  const approvalFile: JsonStateFile<Record<string, StoredApproval>> = createJsonStateFile({
    dir: options.dir, filename: 'approvals.json', defaults: {}, logger,
    normalize: value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(englishT('extensions:installation.invalidApprovals'))
      return value as Record<string, StoredApproval>
    },
  })
  let loaded = false
  function load(): void {
    if (loaded) return
    fsSync.mkdirSync(options.dir, { recursive: true })
    registry.load(); approvalFile.load()
    loaded = true
    // The app quit while an agent was still checking what it built: that turn is
    // over, so nothing the user approved stays hidden after a restart (REQ-009).
    const all = registry.get()
    const stranded = Object.values(all).filter(item => item.state === 'checking' && !item.removedAt)
    if (stranded.length) registry.setSync({ ...all, ...Object.fromEntries(stranded.map(item => [item.id, { ...item, state: 'ready' as const }])) })
  }
  const entries = (): Record<string, InstalledExtension> => { load(); return registry.get() }
  const stored = (): Record<string, StoredApproval> => { load(); return approvalFile.get() }
  function emit(change: ExtensionChange): void {
    for (const listener of listeners) { try { listener(change) } catch (error) { logger.error('Extension listener failed', error) } }
  }
  function save(entry: InstalledExtension): void { registry.setSync({ ...entries(), [entry.id]: entry }) }
  function saveApproval(approval: StoredApproval): void {
    const all = { ...stored(), [approval.requestId]: approval }
    const resolved = Object.values(all).filter(item => item.state !== 'pending').sort((a, b) => (a.resolvedAt ?? '') < (b.resolvedAt ?? '') ? -1 : 1)
    for (const old of resolved.slice(0, Math.max(0, resolved.length - KEPT_RESOLVED_APPROVALS))) delete all[old.requestId]
    approvalFile.setSync(all)
  }

  /** The entry CoOperate keeps for an id, also after a Remove. */
  function entry(id: string): InstalledExtension | undefined { return entries()[id] }
  /** The installed extension with that id; a removed one is not installed. */
  function installed(id: string): InstalledExtension | undefined { const found = entry(id); return found && !found.removedAt ? found : undefined }
  const nameOf = (item: InstalledExtension): string => item.user.name ?? item.declaration.name
  const iconOf = (item: InstalledExtension): string | null => item.user.icon ?? item.declaration.icon ?? null
  const whenToUseOf = (item: InstalledExtension): string => item.user.whenToUse ?? item.declaration.whenToUse
  /** A checking extension is visible to the chat that built it and to nobody else (REQ-009.1). */
  function visibleTo(id: string, actorId: string | null): boolean {
    const found = installed(id)
    return !!found && (found.state === 'ready' || (actorId !== null && found.buildChat === actorId))
  }
  /** By id or by name. */
  function find(reference: string, actorId: string | null, includeRemoved = false): InstalledExtension | undefined {
    const candidates = Object.values(entries()).filter(item => includeRemoved ? item.removedAt || visibleTo(item.id, actorId) : visibleTo(item.id, actorId))
    return candidates.find(item => item.id === reference) ?? candidates.find(item => nameOf(item).toLowerCase() === reference.trim().toLowerCase())
  }
  function otherNames(id: string): OtherExtensionNames | undefined {
    const other = installed(id)
    return other ? { name: nameOf(other), plural: kind => other.declaration.data.recordKinds[kind]?.plural } : undefined
  }
  const accessOf = (declaration: ExtensionDeclaration): AccessEntry[] => accessEntries(declaration, otherNames)
  const tilde = (folder: string): string => folder === home ? '~' : folder.startsWith(home + path.sep) ? `~${folder.slice(home.length)}` : folder

  // ---------------------------------------------------------------------------
  // The installed code (REQ-007.3, .6; INV-12)
  // ---------------------------------------------------------------------------

  const codeRoot = path.join(options.dir, 'code')
  /** Where an installed extension's code is served from: CoOperate's own copy of the version it
   *  installed. A legacy extension is served from where the catalog or the sideload path put it. */
  function codeFolder(item: Pick<InstalledExtension, 'id' | 'version' | 'origin' | 'source'>): string {
    return item.origin === 'agent' ? path.join(codeRoot, item.id, String(item.version)) : item.source
  }
  /** Copy the checked code to where it is served from. False, with nothing kept, when the folder
   *  no longer holds what was checked. Throws, with nothing kept, when a server-backed extension's
   *  dependencies can't be copied beside it. */
  async function keepCode(check: FolderCheck, source: string, version: number): Promise<boolean> {
    const folder = path.join(codeRoot, check.declaration.id, String(version))
    const staging = `${folder}.new`
    await fs.rm(staging, { recursive: true, force: true })
    await copyCode(source, staging)
    if (await fingerprintFolder(staging) !== check.fingerprint) {
      await fs.rm(staging, { recursive: true, force: true })
      return false
    }
    // A server-backed extension's dependencies are not its code (REQ-010.2), but they run with it:
    // each installed version takes its own copy of them, so nothing written to the source folder
    // afterwards reaches the running server (REQ-007.6).
    if (check.declaration.server && fsSync.existsSync(path.join(source, 'node_modules'))) {
      try { await copyDependencies(path.join(source, 'node_modules'), path.join(staging, 'node_modules')) }
      catch (error) {
        await fs.rm(staging, { recursive: true, force: true })
        throw error
      }
    }
    await fs.rm(folder, { recursive: true, force: true })
    await fs.rename(staging, folder)
    return true
  }
  /** Drop every kept copy of an extension's code except `keep`. */
  async function dropCode(extensionId: string, keep?: number): Promise<void> {
    const folder = path.join(codeRoot, extensionId)
    try {
      for (const name of await fs.readdir(folder)) if (name !== String(keep)) await fs.rm(path.join(folder, name), { recursive: true, force: true })
      if (keep === undefined) await fs.rm(folder, { recursive: true, force: true })
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn('Could not clear an extension\'s old code', error) }
  }
  /** A copy kept before each version took its own `node_modules` links to the source folder's:
   *  it takes its own copy now. If that can't be made the link goes, and nothing live is left. */
  async function unlinkDependencies(item: InstalledExtension, folder: string): Promise<void> {
    const kept = path.join(folder, 'node_modules')
    let linked = false
    try { linked = (await fs.lstat(kept)).isSymbolicLink() } catch { return }
    if (!linked) return
    const from = path.join(item.source, 'node_modules')
    await fs.rm(kept, { force: true })
    try { if (fsSync.existsSync(from)) await copyDependencies(from, kept) }
    catch (error) {
      await fs.rm(kept, { recursive: true, force: true })
      logger.warn(`Could not copy the node_modules of ${item.id}; its server runs without them until it is replaced`, error)
    }
  }

  /** Which number the code in `source` gets (REQ-010), and for a server-backed extension whether
   *  its dependencies are the ones the installed version runs. The fingerprint leaves
   *  `node_modules` out (REQ-010.2), and the installed version runs its own copy of it, so a change
   *  to the dependencies alone would otherwise never be installed. It is a new version, and goes
   *  through the same approval as any other replace (REQ-007.5, .6; REQ-008). A source folder with
   *  no `node_modules` brings nothing to install: the installed version keeps the ones it has. */
  async function decide(check: FolderCheck, source: string): Promise<VersionDecision> {
    const decision = decideVersion(entry(check.declaration.id), check.fingerprint, { source, manifestVersion: check.manifestVersion })
    const current = installed(check.declaration.id)
    if (decision.kind !== 'unchanged' || !current || current.origin !== 'agent' || !check.declaration.server) return decision
    const from = path.join(source, 'node_modules')
    if (!fsSync.existsSync(from) || !fsSync.existsSync(codeFolder(current))) return decision
    const [kept, now] = await Promise.all([dependenciesFingerprint(path.join(codeFolder(current), 'node_modules')), dependenciesFingerprint(from)])
    if (kept === now) return decision
    // The installed code with other dependencies, in another folder, under a lower number CoOperate
    // gave that code: an older copy of a version that changed only the dependencies (REQ-010.7).
    return olderCopy(current, check.fingerprint, { source, manifestVersion: check.manifestVersion }) ?? { kind: 'install', version: current.version + 1 }
  }

  /** The code folder, made now when it isn't there (an extension installed before copies were
   *  kept): only from a source folder that still holds exactly the installed code. Otherwise the
   *  folder stays absent and nothing is served; the source folder is never served in its place. */
  async function ensureCode(item: InstalledExtension): Promise<string> {
    const folder = codeFolder(item)
    if (item.origin !== 'agent' || item.removedAt) return folder
    if (fsSync.existsSync(folder)) { await unlinkDependencies(item, folder); return folder }
    try {
      if (await fingerprintFolder(item.source) === item.fingerprint) await keepCode({ declaration: item.declaration, fingerprint: item.fingerprint, manifestVersion: item.version }, item.source, item.version)
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn(`Could not keep a copy of the installed code of ${item.id}`, error) }
    return folder
  }

  /** True when the code an installed agent-built extension is served from is not there: its copy is
   *  gone and can't be made again, because its source folder is gone too or no longer holds what
   *  was installed (REQ-005 failure modes). A deleted source folder alone is not this: the copy runs. */
  async function filesMissing(item: InstalledExtension): Promise<boolean> {
    if (item.origin !== 'agent' || item.removedAt) return false
    const folder = await ensureCode(item)
    // A server-backed extension's page is its program's answer, so only its folder is looked for.
    return !fsSync.existsSync(item.declaration.server ? folder : path.join(folder, item.declaration.frontend || 'index.html'))
  }

  function view(item: InstalledExtension): ExtensionView {
    const data = item.declaration.data
    return {
      id: item.id, name: nameOf(item), icon: iconOf(item), version: item.version, state: item.state, updatePendingVersion: item.updatePendingVersion, updateError: item.updateError, origin: item.origin, removed: !!item.removedAt,
      whenToUse: whenToUseOf(item), howTo: item.declaration.howTo ?? null, serverBacked: !!item.declaration.server, access: accessOf(item.declaration),
      buildChat: item.buildChat, buildWorkspace: item.buildWorkspace ?? null,
      declared: { name: item.declaration.name, icon: item.declaration.icon ?? null, whenToUse: item.declaration.whenToUse },
      itemKinds: Object.entries(data.itemKinds).map(([kind, value]) => ({ kind, label: value.label, plural: value.plural, actions: value.actions, single: value.single, records: value.records })),
      recordKinds: Object.entries(data.recordKinds).map(([kind, value]) => ({ kind, label: value.label, plural: value.plural })),
    }
  }

  /** One row of `extension list` (the command reference). */
  function listRow(item: InstalledExtension) {
    return {
      id: item.id, name: nameOf(item), version: item.version, icon: iconOf(item), whenToUse: whenToUseOf(item), source: tilde(item.source),
      serverBacked: !!item.declaration.server, access: accessOf(item.declaration).map(accessSentenceEnglish),
      reads: item.declaration.reads, changes: item.declaration.changes, installedAt: item.installedAt, replacedAt: item.replacedAt,
    }
  }

  // ---------------------------------------------------------------------------
  // Checking a folder (REQ-006)
  // ---------------------------------------------------------------------------

  async function checkFolder(folder: string, inspectOnly = false): Promise<FolderCheck | DataRefusal> {
    let stat: fsSync.Stats
    try { stat = await fs.stat(folder) } catch { return refusal('bad-args', englishT('extensions:installation.folderMissing', { folder: String(tilde(folder)) })) }
    if (!stat.isDirectory()) return refusal('bad-args', englishT('extensions:installation.notFolder', { folder: String(tilde(folder)) }))
    const invalid = (problems: ManifestProblem[]): DataRefusal => refusal('invalid-extension', problemLine(problems[0]!), { problems })
    let text: string
    try { text = await fs.readFile(path.join(folder, MANIFEST_FILE), 'utf8') } catch (error) {
      // No manifest is a problem with the extension; a folder that can't be read is not (REQ-006 failure modes).
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return invalid([{ file: MANIFEST_FILE, message: 'missing' }])
      return refusal('bad-args', englishT('extensions:installation.folderUnreadable', { folder: String(tilde(folder)) }))
    }
    const parsed = parseManifestText(text)
    if ('problem' in parsed) return invalid([parsed.problem])
    const inside = (relative: string) => path.join(folder, relative)
    const upgrade = (parsed.value as { data?: { upgrade?: unknown } } | null)?.data?.upgrade
    let exportsUpgrade: boolean | undefined
    if (!inspectOnly && typeof upgrade === 'string' && options.upgradeExports) {
      try { exportsUpgrade = await options.upgradeExports(await fs.readFile(inside(upgrade), 'utf8')) } catch { exportsUpgrade = undefined }
    }
    const realFolder = fsSync.realpathSync(folder)
    function entryPath(relative: string) {
      const entry = fsSync.realpathSync(inside(relative))
      if (!entry.startsWith(realFolder + path.sep)) throw new Error(englishT('extensions:installs.outsideFolder'))
      return entry
    }
    const { declaration, problems } = checkManifest(parsed.value, {
      fileExists: relative => { try { return fsSync.statSync(entryPath(relative)).isFile() } catch { return false } },
      dirExists: relative => { try { return fsSync.statSync(entryPath(relative)).isDirectory() } catch { return false } },
      readText: relative => fsSync.readFileSync(entryPath(relative), 'utf8'),
      exportsUpgrade: () => exportsUpgrade,
    }, { reservedIds: options.reservedIds })
    let fingerprint = ''
    try { fingerprint = await fingerprintFolder(folder) }
    catch (error) { problems.push({ file: path.relative(folder, (error as NodeJS.ErrnoException).path ?? folder) || '.', message: englishT('extensions:installation.manifestUnreadable') }) }
    if (!declaration || problems.length > 0) return invalid(problems)
    // Inspecting a file from another computer must never execute examples, connectors or upgrade modules.
    if (inspectOnly) return { declaration, fingerprint, manifestVersion: (parsed.value as { version?: unknown }).version }
    if (Object.values(declaration.sources ?? {}).some(s => s.kind !== 'mcp' && s.connector)) {
      try {
        const { proveCustomSources } = await import('../sources/customProof')
        const custom = await proveCustomSources(realFolder, declaration, entryPath)
        if (Object.keys(custom).length) declaration.customSources = custom
      } catch (error) { return invalid([{ file: MANIFEST_FILE, message: 'connector-untested: ' + (error instanceof Error ? error.message : String(error)) }]) }
    }
    const ownActions = Object.fromEntries(Object.entries(declaration.actions ?? {}).filter(([,action]) =>
      action.examples?.length && action.uses.every(id => Object.hasOwn(declaration.data.recordKinds, id))
        && Object.values(action.inputs ?? {}).every(input => !input.in || Object.hasOwn(declaration.data.recordKinds, input.in))))
    if (Object.keys(ownActions).length) {
      try {
        const { checkItemExamples } = await import('../actions/itemExamples')
        await checkItemExamples({...declaration, sources: {}, actions: ownActions}, realFolder, {})
      } catch (error) { return invalid([{file: MANIFEST_FILE, message: error instanceof Error ? error.message : String(error)}]) }
    }
    return { declaration, fingerprint, manifestVersion: (parsed.value as { version?: unknown }).version }
  }

  // ---------------------------------------------------------------------------
  // Install and replace (REQ-007 – REQ-010)
  // ---------------------------------------------------------------------------

  function markedAccess(declaration: ExtensionDeclaration, added: AccessEntry[]): Array<AccessEntry & { added?: true }> {
    const addedIds = new Set(added.map(item => item.id))
    return accessOf(declaration).map(item => addedIds.has(item.id) ? { ...item, added: true as const } : item)
  }
  function addResult(status: ExtensionAddResult['status'], declaration: ExtensionDeclaration, installedVersion: number | null, newVersion: number, added: AccessEntry[], requestId?: string): ExtensionAddResult {
    const existing = entry(declaration.id)
    return {
      status, extension: { id: declaration.id, name: existing?.user.name ?? declaration.name, icon: existing?.user.icon ?? declaration.icon ?? null },
      installedVersion, newVersion, accessEntries: markedAccess(declaration, added),
      moreAccess: added.map(accessSentenceEnglish), ...(requestId ? { requestId } : {}),
    }
  }

  /** Put the checked code in place under `version`. Refused, with nothing changed, when the
   *  folder no longer holds the code that was checked. */
  async function install(check: FolderCheck, source: string, version: number, approver: { chat: string | null; actorId: string | null; workspaceId: string | null }, changeNotes?: StoredApproval['changeNotes']): Promise<InstalledExtension | DataRefusal> {
    const previous = entry(check.declaration.id)
    const wasInstalled = !!previous && !previous.removedAt
    const at = now().toISOString()
    // The version is recorded in the folder's manifest (REQ-010.1): a folder that can't be written isn't installed from.
    try { await writeManifestVersion(source, version) }
    catch { return refusal('bad-args', englishT('extensions:installation.folderUnwritable', { folder: String(tilde(source)) })) }
    try {
      if (!await keepCode(check, source, version)) return refusal('invalid-extension', CHANGED_WHILE_INSTALLING)
    } catch (error) {
      return refusal('write-failed', englishT('extensions:installation.dependencyCopyFailed', { detail: String(error instanceof Error ? error.message : String(error)) }))
    }
    const dependencies = changeNotes && check.declaration.server
      ? await dependenciesFingerprint(path.join(codeFolder({ id: check.declaration.id, version, origin: 'agent', source }), 'node_modules'))
      : undefined
    const notes = changeNotes && dependencies === changeNotes.dependencies ? changeNotes.lines : undefined
    const next: InstalledExtension = {
      id: check.declaration.id, source, origin: 'agent',
      // A replace of a ready extension stays ready (REQ-009.4). A caller with no chat has no check to wait for.
      state: wasInstalled && previous.state === 'ready' ? 'ready' : approver.chat ? 'checking' : 'ready',
      version, fingerprint: check.fingerprint, declaration: check.declaration,
      ...(wasInstalled && approver.chat ? { updatePendingVersion: version } : {}),
      // The chat of this approval, and of no other: after a terminal caller's approval no chat holds it (REQ-008.4).
      approvedInChat: approver.chat,
      buildChat: wasInstalled ? previous.buildChat : approver.chat ?? approver.actorId,
      buildWorkspace: wasInstalled ? previous.buildWorkspace ?? null : approver.workspaceId,
      user: previous?.user ?? {},
      installedAt: wasInstalled ? previous.installedAt : at, replacedAt: wasInstalled ? at : null, removedAt: null,
      history: previous?.version === version ? previous.history : [
        ...(previous?.history ?? []), { version, fingerprint: check.fingerprint, installedAt: at, ...(notes && { notes }) },
      ],
    }
    save(next)
    await options.invalidate?.(next.id)
    if (next.declaration.server) await options.stopServers?.(next.id)
    await dropCode(next.id, version)
    emit({ id: next.id, kind: wasInstalled ? 'replaced' : 'installed' })
    if (next.state === 'ready' && !wasInstalled) emit({ id: next.id, kind: 'ready' })
    // A replace retries items whose upgrade failed, and upgrades the rest when the format rose (REQ-034.2, REQ-035.4).
    await Promise.resolve(options.upgradeItems?.(next.id)).catch(error => logger.error('Extension data upgrade failed to start', error))
    return next
  }

  /** A Settings review represents a single snapshot of the destination, including removals. */
  async function importReviewed(source: string, id: string, previous: InstalledExtension | undefined, version: number) {
    return installs.run(id, async () => {
      const stale = () => new Error(t('extensions:transfer.stale'))
      if (entry(id) !== previous) throw stale()
      const check = await checkFolder(source)
      if ('ok' in check) throw new Error(check.message)
      if (check.declaration.id !== id) throw stale()
      const decision = await decide(check, source)
      if (decision.kind !== 'install' || decision.version !== version || entry(id) !== previous) throw stale()
      const result = await install(check, source, version, { chat: null, actorId: null, workspaceId: null })
      if ('ok' in result) throw new Error(result.message)
    })
  }

  /** Put the installed number back in the manifest of a folder whose code is unchanged. The code is
   *  what is installed either way, so a manifest that can't be written leaves the answer `unchanged` (REQ-010.4). */
  async function restoreManifestVersion(source: string, version: number): Promise<void> {
    try { await writeManifestVersion(source, version) }
    catch (error) { logger.warn(`Could not write version ${version} into the manifest in ${tilde(source)}`, error) }
  }

  function supersedePending(extensionId: string, except?: string): void {
    for (const pending of Object.values(stored())) {
      if (pending.extensionId !== extensionId || pending.state !== 'pending' || pending.requestId === except) continue
      saveApproval({ ...pending, state: 'superseded', resolvedAt: now().toISOString() })
      emit({ id: extensionId, kind: 'approval' })
      if (pending.interruptId) options.closeApprovalRequest?.(pending.interruptId, 'cancel')
      if (pending.actorId) void Promise.resolve(options.notifyAgent?.(pending.actorId,
        `Your earlier request to install ${pending.name} was withdrawn: a newer extension add for it took its place. Only the newer request can be answered.`, false)).catch(() => undefined)
    }
  }

  /** `cate.extension.add` (REQ-007). */
  async function add(folderInput: unknown, caller: AddCaller, notesInput?: unknown): Promise<ExtensionAddResult | DataRefusal> {
    if (!caller.local) return refusal('not-local', englishT('extensions:installation.localWorkspaceOnly'))
    if (typeof folderInput !== 'string' || !folderInput.trim()) return refusal('bad-args', englishT('extensions:installation.folderRequired'))
    let notes: string[] | undefined
    if (notesInput !== undefined) {
      notes = typeof notesInput === 'string' ? notesInput.trim().split(/\r?\n/).map(line => line.trim()) : []
      if (!notes.length || notes.length > 5 || notes.some(line => !line || [...line].length > 160 || /\p{Cc}/u.test(line))) {
        return refusal('bad-args', englishT('extensions:history.invalidNotes'))
      }
    }
    const typed = folderInput.trim()
    const expanded = typed === '~' ? home : typed.startsWith('~/') ? path.join(home, typed.slice(2)) : typed
    // A relative folder is the caller's, not the app's (REQ-005.2).
    if (!path.isAbsolute(expanded) && !caller.cwd) return refusal('bad-args', englishT('extensions:installation.absoluteFolderPath', { folder: String(typed) }))
    const source = path.resolve(caller.cwd ?? home, expanded)
    const check = await checkFolder(source)
    if ('ok' in check) return check
    return installs.run(check.declaration.id, () => addChecked(check, source, caller, notes))
  }

  async function addChecked(check: FolderCheck, source: string, caller: AddCaller, notes?: string[]): Promise<ExtensionAddResult | DataRefusal> {
    const { declaration, fingerprint } = check
    const current = installed(declaration.id)
    const decision = await decide(check, source)
    if (decision.kind === 'unchanged') {
      // Only CoOperate writes a version: a number the agent put there goes, also when nothing else changed (REQ-006.5).
      await restoreManifestVersion(source, current!.version)
      return addResult('unchanged', current!.declaration, current!.version, current!.version, [])
    }
    if (decision.kind === 'older') return refusal('older-version', englishT('extensions:installation.versionOrder', { installed: String(decision.installed), extension: String(declaration.name), candidate: String(decision.version) }), { installedVersion: decision.installed, version: decision.version })
    const changeNotes = notes && {
      lines: notes,
      dependencies: declaration.server ? await dependenciesFingerprint(path.join(source, 'node_modules')) : undefined,
    }
    let skillSample: import('../../shared/extensionData').SkillTrialSample | undefined
    if (declaration.skills?.length) {
      try {
        if (!options.skillTrials) throw new Error(englishT('extensions:installs.noTrialAgent'))
        const results = await options.skillTrials(declaration,source,caller)
        skillSample = results[0]
        if (!skillSample) throw new Error(englishT('extensions:installs.noTrialResult'))
      } catch(error) {
        return refusal('invalid-extension', error instanceof Error ? error.message : String(error))
      }
    }
    const removed: string[] = []
    for (const [name, action] of Object.entries(current?.declaration.actions ?? {})) {
      const next = declaration.actions?.[name]
      if (!next) removed.push(englishT('extensions:installs.removedAction', { action: name }))
      else for (const field of Object.keys(action.inputs ?? {})) {
        if (!Object.hasOwn(next.inputs ?? {}, field)) removed.push(englishT('extensions:installs.removedInput', { action: name, input: field }))
      }
    }
    const changes = removed.length ? {schemaChanges: removed} : {}
    const chat = caller.chat ? caller.actorId : null
    const { ask, added } = approvalFor({ installed: current ? { approvedInChat: current.approvedInChat, access: accessOf(current.declaration) } : null, chat, access: accessOf(declaration) })
    if (!ask && !skillSample) {
      const done = await install(check, source, decision.version, { chat, actorId: caller.actorId, workspaceId: caller.workspaceId }, changeNotes)
      if ('ok' in done) return done
      return {...addResult('installed', declaration, current?.version ?? null, decision.version, []), ...changes}
    }
    // One live approval per extension: a newer request withdraws the older one (REQ-011.11).
    supersedePending(declaration.id)
    const result: ExtensionAddResult = { ...addResult('pending', declaration, current?.version ?? null, decision.version, added, `int_${randomBytes(3).toString('hex')}`), ...(chat ? {} : { needsInput: true as const }), ...changes, ...(skillSample && {skillSample}) }
    const approval: ExtensionApproval = {
      requestId: result.requestId!, kind: current ? 'replace' : 'install', extensionId: declaration.id, name: result.extension.name, icon: result.extension.icon,
      source, fingerprint, installedVersion: result.installedVersion, newVersion: decision.version, accessEntries: result.accessEntries,
      ...(skillSample && {skillSample}), chat, actorId: caller.actorId, workspaceId: caller.workspaceId, createdAt: now().toISOString(),
    }
    // A chat's request is answered on its card; a caller with no chat, under Needs input (REQ-011.9).
    const interruptId = chat ? undefined : options.openApprovalRequest?.(approval)
    saveApproval({ ...approval, ...(interruptId ? { interruptId } : {}), state: 'pending', resolvedAt: null, changeNotes })
    emit({ id: declaration.id, kind: 'approval' })
    return result
  }

  function resolveApproval(approval: StoredApproval, state: ApprovalState): void {
    saveApproval({ ...approval, state, resolvedAt: now().toISOString() })
    if (approval.interruptId) options.closeApprovalRequest?.(approval.interruptId, state === 'approved' ? 'accept' : state === 'declined' ? 'decline' : 'cancel')
    emit({ id: approval.extensionId, kind: 'approval' })
  }

  /** The user's answer on the card or the Needs input row (INV-08): nothing else calls this. */
  async function answerApproval(requestId: string, answer: 'install' | 'not-now'): Promise<{ ok: true; state: ApprovalState } | DataRefusal> {
    const approval = stored()[requestId]
    if (!approval) return refusal('bad-args', englishT('extensions:installs.approvalGone'))
    return installs.run(approval.extensionId, () => answerStoredApproval(requestId, answer))
  }

  async function answerStoredApproval(requestId: string, answer: 'install' | 'not-now'): Promise<{ ok: true; state: ApprovalState } | DataRefusal> {
    const approval = stored()[requestId]
    if (!approval) return refusal('bad-args', englishT('extensions:installs.approvalGone'))
    if (answer === 'not-now') {
      if (approval.state !== 'pending') return refusal('bad-args', englishT('extensions:installation.alreadyAnswered'))
      resolveApproval(approval, 'declined')
      if (approval.actorId) void Promise.resolve(options.notifyAgent?.(approval.actorId,
        `The user chose Not now for ${approval.name}: nothing was installed or replaced, and your source folder is untouched. Don't ask again unless the user asks.`, false)).catch(() => undefined)
      return { ok: true, state: 'declined' }
    }
    // Install also works later on a card the user first answered Not now (REQ-011.4).
    if (approval.state !== 'pending' && approval.state !== 'declined') return refusal('bad-args', englishT('extensions:installation.alreadyAnswered'))
    const check = await checkFolder(approval.source)
    if ('ok' in check) return check
    if (check.declaration.id !== approval.extensionId) return refusal('invalid-extension', englishT('extensions:installation.differentExtension'))
    const current = installed(approval.extensionId)
    const decision = await decide(check, approval.source)
    if (decision.kind === 'older') return refusal('older-version', englishT('extensions:installation.newerVersion', { extension: String(approval.name) }))
    if (decision.kind === 'unchanged') {
      await restoreManifestVersion(approval.source, current!.version)
      resolveApproval(approval, 'approved')
      return { ok: true, state: 'approved' }
    }
    // The folder changed since the card was drawn: the card shows the new version, and the user answers that.
    const shown = new Set(approval.accessEntries.map(item => item.id))
    const next = markedAccess(check.declaration, current ? approvalFor({ installed: { approvedInChat: current.approvedInChat, access: accessOf(current.declaration) }, chat: approval.chat, access: accessOf(check.declaration) }).added : [])
    if (check.declaration.skills?.length && check.fingerprint !== approval.fingerprint) {
      return refusal('invalid-extension', englishT('extensions:installs.changedAfterTrials'))
    }
    const changed = check.fingerprint !== approval.fingerprint
    if (changed && (approval.state === 'declined' || next.some(item => !shown.has(item.id)))) {
      supersedePending(approval.extensionId, approval.requestId)
      const interruptId = approval.chat ? undefined : options.openApprovalRequest?.({ ...approval, accessEntries: next })
      saveApproval({ ...approval, kind: current ? 'replace' : 'install', name: check.declaration.name, icon: check.declaration.icon ?? null, fingerprint: check.fingerprint,
        installedVersion: current?.version ?? null, newVersion: decision.version, accessEntries: next, ...(interruptId ? { interruptId } : {}), state: 'pending', resolvedAt: null, changeNotes: undefined })
      emit({ id: approval.extensionId, kind: 'approval' })
      return { ok: true, state: 'pending' }
    }
    supersedePending(approval.extensionId, approval.requestId)
    const done = await install(check, approval.source, decision.version, { chat: approval.chat, actorId: approval.actorId, workspaceId: approval.workspaceId }, changed ? undefined : approval.changeNotes)
    if ('ok' in done) return done
    resolveApproval({ ...approval, newVersion: done.version }, 'approved')
    if (approval.actorId) void Promise.resolve(options.notifyAgent?.(approval.actorId,
      `The user approved: ${approval.name} is installed as version ${done.version}. ${done.state === 'checking'
        ? 'Check it with extension_screenshot and extension_logs, then show it with extension_open.'
        : 'Open panels keep the old code until you call extension_reload.'}`, true)).catch(() => undefined)
    return { ok: true, state: 'approved' }
  }

  // ---------------------------------------------------------------------------
  // Checking → ready (REQ-009)
  // ---------------------------------------------------------------------------

  function makeReady(item: InstalledExtension): void {
    if (item.state === 'ready' || item.removedAt) return
    save({ ...item, state: 'ready' })
    emit({ id: item.id, kind: 'ready' })
  }
  /** The building chat showed it (`extension open`). True when this made it ready. */
  function noteOpened(extensionId: string, actorId: string | null): boolean {
    const item = installed(extensionId)
    if (!item || item.state !== 'checking' || actorId === null || item.buildChat !== actorId) return false
    makeReady(item)
    return true
  }
  /** Complete only the version whose reload has finished. */
  function noteReloaded(extensionId: string, version: number): boolean {
    const item = installed(extensionId)
    if (!item || item.version !== version || item.updatePendingVersion !== version) return false
    const { updatePendingVersion: _pending, updateError: _error, ...ready } = item
    save(ready)
    emit({ id: extensionId, kind: 'ready' })
    return true
  }
  function noteReloadFailed(extensionId: string, version: number, error: string): void {
    const item = installed(extensionId)
    if (!item || item.version !== version || item.updatePendingVersion !== version) return
    save({ ...item, updateError: error })
    emit({ id: extensionId, kind: 'edited' })
  }
  /** The chat's turn ended, or the chat is gone: nothing it built stays stranded in checking. */
  function noteChatSettled(actorId: string): void {
    for (const item of Object.values(entries())) if (item.state === 'checking' && item.buildChat === actorId) makeReady(item)
  }

  // ---------------------------------------------------------------------------
  // Remove (REQ-048.4, REQ-049) and legacy extensions ([ASSUMPTION-05])
  // ---------------------------------------------------------------------------

  /** The user's Remove. The entry stays, marked removed; the source folder and every item stay too. */
  function remove(extensionId: string): Promise<boolean> {
    return installs.run(extensionId, () => removeInstalled(extensionId))
  }

  async function removeInstalled(extensionId: string): Promise<boolean> {
    const item = installed(extensionId)
    if (!item) return false
    save({ ...item, removedAt: now().toISOString() })
    for (const pending of Object.values(stored())) if (pending.extensionId === extensionId && pending.state === 'pending') resolveApproval(pending, 'superseded')
    await options.stopServers?.(extensionId)
    await options.invalidate?.(extensionId)
    await dropCode(extensionId)
    emit({ id: extensionId, kind: 'removed' })
    return true
  }

  // ---------------------------------------------------------------------------
  // The user's own name, icon and "when to use it" (REQ-050)
  // ---------------------------------------------------------------------------

  /** Settings → Extensions → Edit → Save. Each of `name`, `icon` and `whenToUse` that is given is
   *  kept as the user's; one left out stays as it is. A value that is what the installed version
   *  declares (or a blank icon or wording) is not an edit: it is cleared, so it follows the next
   *  version (REQ-050.5). Nothing else of the entry changes: not the version, the code or its state
   *  (REQ-050.6, REQ-010.9). */
  function edit(extensionId: string, input: unknown): { ok: true; extension: ExtensionView } | DataRefusal {
    const item = installed(extensionId)
    if (!item) return refusal('no-such-extension', englishT('extensions:installation.extensionMissing', { extension: String(extensionId) }))
    const given = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as { name?: unknown; icon?: unknown; whenToUse?: unknown }
    const user = { ...item.user }
    if (given.name !== undefined) {
      if (typeof given.name !== 'string' || !given.name.trim()) return refusal('bad-args', englishT('extensions:installation.nameRequired'))
      if (given.name.trim() === item.declaration.name) delete user.name
      else user.name = given.name.trim()
    }
    if (given.icon !== undefined) {
      if (given.icon !== null && typeof given.icon !== 'string') return refusal('bad-args', englishT('extensions:installation.iconText'))
      const icon = typeof given.icon === 'string' ? given.icon.trim() : ''
      if (icon && !ICON_NAME.test(icon)) return refusal('bad-args', englishT('extensions:installation.validIcon'))
      if (!icon || icon === item.declaration.icon) delete user.icon
      else user.icon = icon
    }
    if (given.whenToUse !== undefined) {
      if (typeof given.whenToUse !== 'string') return refusal('bad-args', englishT('extensions:installation.usageText'))
      const wording = given.whenToUse.trim()
      if (!wording || wording === item.declaration.whenToUse.trim()) delete user.whenToUse
      else user.whenToUse = wording
    }
    const next = { ...item, user }
    if (JSON.stringify(user) !== JSON.stringify(item.user)) {
      save(next)
      emit({ id: item.id, kind: 'edited' })
    }
    return { ok: true, extension: view(next) }
  }

  /** Extensions enabled through the old catalog or sideload paths before the installed list existed
   *  keep working and are listed ([ASSUMPTION-05]). This happens once per profile: afterwards nothing
   *  is installed by being named in settings, only through `extension add` and the user's approval (INV-08). */
  const legacyAdopted = path.join(options.dir, 'legacy-adopted')
  function adoptLegacy(enabled: Array<{ manifest: ExtensionManifest; source: string }>): void {
    load()
    if (fsSync.existsSync(legacyAdopted)) return
    fsSync.writeFileSync(legacyAdopted, `${now().toISOString()}\n`)
    let next: Record<string, InstalledExtension> | null = null
    for (const { manifest, source } of enabled) {
      if (entries()[manifest.id] || next?.[manifest.id]) continue
      next = next ?? { ...entries() }
      next[manifest.id] = { id: manifest.id, source, origin: 'legacy', state: 'ready', version: 1, fingerprint: '', declaration: legacyDeclaration(manifest),
        approvedInChat: null, buildChat: null, buildWorkspace: null, user: {}, installedAt: now().toISOString(), replacedAt: null, removedAt: null, history: [] }
    }
    if (next) registry.setSync(next)
  }

  /** The manifest the panel platform serves an installed extension under. */
  function manifestOf(item: InstalledExtension): ExtensionManifest {
    const declaration = item.declaration
    return { id: item.id, name: nameOf(item), version: String(item.version), panels: declaration.panels,
      ...(declaration.frontend ? { frontend: declaration.frontend } : {}), ...(declaration.server ? { server: declaration.server } : {}),
      // Its own panel state and the theme need no declaration (agent-built only).
      cateApi: item.origin === 'agent' ? [...new Set([...declaration.cateApi, 'storage', 'theme'])] : declaration.cateApi }
  }

  /** A request from a caller with no chat that lost its Needs input row (a restart) gets a new one. */
  function reopenRequest(requestId: string): void {
    const approval = stored()[requestId]
    if (!approval || approval.state !== 'pending' || approval.chat !== null) return
    const interruptId = options.openApprovalRequest?.(approval)
    if (interruptId) saveApproval({ ...approval, interruptId })
  }

  return {
    decide, importReviewed, accessOf, reopenRequest, load, entry, installed, codeFolder, ensureCode, filesMissing, find, visibleTo, view, listRow, manifestOf, add, answerApproval, noteOpened, noteReloaded, noteReloadFailed, noteChatSettled, remove, edit, adoptLegacy, checkFolder,
    name: nameOf, whenToUse: whenToUseOf,
    /** Everything kept, also what was removed. */
    all: (): InstalledExtension[] => Object.values(entries()),
    views: (): ExtensionView[] => Object.values(entries()).map(view),
    /** `extension list`: every ready extension, and a checking one for the chat that built it. */
    list: (actorId: string | null) => Object.values(entries()).filter(item => visibleTo(item.id, actorId)).map(listRow),
    approvals: (): StoredApproval[] => Object.values(stored()),
    approval: (requestId: string): StoredApproval | undefined => stored()[requestId],
    subscribe(listener: (change: ExtensionChange) => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } },
    flush(): void { registry.flushPendingWritesSync(); approvalFile.flushPendingWritesSync() },
  }
}

export type AgentExtensions = ReturnType<typeof createAgentExtensions>
