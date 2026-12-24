import type { AccessEvent, AgentFailure, FileEntry, FileMarker, ResourceEntry, SkillEntry } from '../../shared/agentOverview'
import { isOverviewInternalFile } from './agentFileExclusions'
/** How far an agent's saved conversation has been read for its skills: up to byte `end` of `file`. */
export interface SkillsRead { file: string; end: number; cwd: string }
export interface AgentHistory { resources: ResourceEntry[]; files: FileEntry[]; /** The actor the saved file belongs to (its name is the ID's digest). */ actorId?: string; skills?: SkillEntry[]; skillsRead?: SkillsRead; failure?: AgentFailure; failed?: boolean }
export function createAgentHistory(load: (id: string) => AgentHistory = () => ({ resources: [], files: [] }), save: (id: string, value: AgentHistory) => void = () => {}) {
  const histories = new Map<string, AgentHistory>()
  const flights = new Map<object, Map<symbol, string>>()
  function get(id: string) {
    let value = histories.get(id)
    if (!value) {
      value = structuredClone(load(id))
      value.resources = value.resources.flatMap(entry => {
        if (!entry.history.some(event => event.via?.tool === 'cate.panel.list')) return [entry]
        entry.history = entry.history.filter(event => event.via?.tool !== 'cate.panel.list')
        const lastAccess = entry.history.find(event => event.kind !== 'close')
        if (!lastAccess && entry.access !== 'write') return []
        if (lastAccess) entry.lastAt = entry.history[0].at
        return [entry]
      }).sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      value.skills = Array.isArray(value.skills) ? value.skills.filter(entry => entry && typeof entry.name === 'string' && typeof entry.path === 'string' && typeof entry.lastAt === 'string') : []
      const read = value.skillsRead
      if (read && !(typeof read.file === 'string' && Number.isSafeInteger(read.end) && read.end >= 0 && typeof read.cwd === 'string')) delete value.skillsRead
      value.files = value.files.filter(entry => !isOverviewInternalFile(entry.path))
      for (const entry of value.files) if (entry.renamedFrom && isOverviewInternalFile(entry.renamedFrom)) delete entry.renamedFrom
      for (const entry of [...value.resources, ...value.files]) delete entry.live
      histories.set(id, value)
    }
    return value
  }
  const listeners = new Set<(id: string) => void>()
  const persist = (id: string) => { save(id, get(id)); for (const listener of listeners) listener(id) }
  function access(entry: ResourceEntry | FileEntry, kind: AccessEvent['kind'], via: AccessEvent['via']) {
    entry.lastAt = new Date().toISOString()
    const event = { kind, at: entry.lastAt, via: { tool: via.tool, ...(via.detail ? { detail: [...via.detail].slice(0, 60).join('') } : {}) } }
    const evicted = entry.history.length >= 5 ? entry.history[4] : undefined
    entry.history = [event, ...entry.history].slice(0, 5)
    return { event, evicted }
  }
  function live(id: string, entry: ResourceEntry | FileEntry, kind: string) {
    const token = Symbol(); const active = flights.get(entry) ?? new Map<symbol, string>(); flights.set(entry, active); active.set(token, kind)
    function update() {
      const markers = [...active.values()]
      entry.live = (markers.includes('write') ? 'write' : markers.includes('edit') ? 'edit' : markers.includes('read') ? 'read' : undefined) as never
      persist(id)
    }
    update()
    return () => { active.delete(token); update(); if (!active.size) flights.delete(entry) }
  }
  return {
    get,
    subscribe(listener: (id: string) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    skill(id: string, skill: SkillEntry) {
      const history = get(id)
      const skills = history.skills ??= []
      const existing = skills.find(entry => entry.path === skill.path)
      if (existing && existing.lastAt >= skill.lastAt) return
      if (existing) Object.assign(existing, skill)
      else skills.push({ ...skill })
      skills.sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      persist(id)
    },
    skillsRead(id: string, read: SkillsRead) {
      const history = get(id)
      if (JSON.stringify(history.skillsRead) === JSON.stringify(read)) return
      history.skillsRead = read
      persist(id)
    },
    /** `artifactLabel` gives an artifact's current label, or null once it was
     *  deleted; without it (the registry has not loaded) artifact rows keep
     *  the name they were recorded with. */
    reconcileResources(id: string, panels: { panelId: string; boardId?: string; mapId?: string; artifactId?: string }[], artifactLabel?: (artifactId: string) => string | null) {
      let changed = false
      for (const entry of get(id).resources) {
        const artifactId = entry.key.startsWith('artifact:') ? entry.key.slice(9) : undefined
        if (artifactId && artifactLabel) {
          // The row follows a rename, and a deleted artifact is marked gone (Artifacts REQ-017.3).
          const label = artifactLabel(artifactId)
          if (label === null) { if (!entry.gone) { entry.gone = true; changed = true } }
          else {
            if (entry.gone) { delete entry.gone; changed = true }
            if (label !== entry.name) { entry.name = label; changed = true }
          }
        }
        const panel = panels.find(panel => entry.key.startsWith('board:') ? panel.boardId === entry.key.slice(6)
          : entry.key.startsWith('map:') ? panel.mapId === entry.key.slice(4)
          : artifactId ? panel.artifactId === artifactId : panel.panelId === entry.panelId)
        if (panel && (!entry.open || entry.panelId !== panel.panelId)) {
          entry.open = true; entry.panelId = panel.panelId; delete entry.closedAt; changed = true
        } else if (!panel && entry.open) {
          entry.open = false; entry.closedAt = new Date().toISOString(); changed = true
        }
      }
      if (changed) persist(id)
    },
    setFailure(id: string, failure?: AgentFailure, failed = false) {
      const history = get(id)
      if (failure) history.failure = failure
      else delete history.failure
      if (failed) history.failed = true
      else delete history.failed
      persist(id)
    },
    resource(id: string, target: Pick<ResourceEntry, 'key' | 'panelId' | 'filePath' | 'type' | 'name' | 'open'>, kind: 'read' | 'write', via: AccessEvent['via']) {
      const history = get(id)
      let entry = history.resources.find(item => item.key === target.key)
      const existed = !!entry
      const before = entry ? { access: entry.access, lastAt: entry.lastAt, name: entry.name, type: entry.type,
        panelId: entry.panelId, filePath: entry.filePath, open: entry.open, closedAt: entry.closedAt } : undefined
      if (!entry) { entry = { ...target, access: kind, lastAt: '', history: [] }; history.resources.push(entry) }
      Object.assign(entry, target)
      if (kind === 'write') entry.access = 'write'
      const { event, evicted } = access(entry, kind, via)
      history.resources.sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      const finish = live(id, entry, kind)
      let finished = false
      const end = Object.assign(() => { if (finished) return; finished = true; finish() }, { cancel: () => {
        if (finished) return
        finished = true; finish()
        const index = entry!.history.indexOf(event)
        const newer = index > 0 || index < 0 && entry!.history.some(row => row.at > event.at)
        if (index >= 0) {
          entry!.history.splice(index, 1)
          if (evicted && entry!.history.length < 5) entry!.history.push(evicted)
        }
        if (!existed && !entry!.history.length) history.resources = history.resources.filter(row => row !== entry)
        else {
          entry!.access = before?.access === 'write' || entry!.history.some(row => row.kind === 'write') ? 'write' : 'read'
          if (!newer && before) Object.assign(entry!, before)
          else entry!.lastAt = entry!.history[0]?.at ?? before?.lastAt ?? ''
        }
        history.resources.sort((a, b) => b.lastAt.localeCompare(a.lastAt))
        persist(id)
      } })
      return end
    },
    file(id: string, path: string, kind: 'read' | 'write' | 'edit' | 'delete', existed: boolean, via: AccessEvent['via']) {
      if (isOverviewInternalFile(path)) return () => {}
      const history = get(id)
      let entry = history.files.find(item => item.path === path)
      if (!entry) { entry = { path, marker: 'read', writeDeleted: false, lastAt: '', history: [] }; history.files.push(entry) }
      const created = entry.marker === 'write' || (kind !== 'read' && entry.marker === 'read' && !existed)
      if (kind !== 'read') { entry.marker = created ? 'write' : kind === 'delete' ? 'deleted' : 'edit'; entry.writeDeleted = created && kind === 'delete' }
      const marker: FileMarker = kind === 'read' ? 'read' : entry.marker
      access(entry, kind === 'delete' ? 'delete' : marker === 'write' ? 'write' : kind === 'read' ? 'read' : 'edit', via)
      history.files.sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      return live(id, entry, marker)
    },
    rename(id: string, from: string, to: string, via: AccessEvent['via']) {
      const history = get(id); const source = history.files.find(item => item.path === from)
      if (isOverviewInternalFile(to)) {
        if (source) { history.files = history.files.filter(item => item !== source); persist(id) }
        return
      }
      const entry: FileEntry = source ?? { path: from, marker: 'edit', writeDeleted: false, lastAt: '', history: [] }
      history.files = history.files.filter(item => item.path !== from && item.path !== to)
      entry.path = to; entry.writeDeleted = false
      if (isOverviewInternalFile(from)) delete entry.renamedFrom
      else entry.renamedFrom = from
      if (entry.marker !== 'write') entry.marker = 'edit'
      access(entry, 'rename', via); history.files.unshift(entry); persist(id)
    },
    closePanel(panelId: string, via?: AccessEvent['via']) {
      for (const [id, history] of histories) {
        let changed = false
        for (const entry of history.resources) if (entry.panelId === panelId) {
          if (entry.open) { entry.open = false; entry.closedAt = new Date().toISOString(); changed = true }
          if (via) { access(entry, 'close', via); changed = true }
        }
        if (changed) persist(id)
      }
    },
  }
}
