import { createHash, randomUUID } from 'node:crypto'
import { parse } from 'yaml'
import { PROJECT_AGENT_DIR, PROJECT_DIR } from '../shared/brandFolders'
import { isRuntimeLocator } from '../shared/runtimeLocator'
import { resolveReference, storeReference } from '../shared/workspaceReference'
import type { WorkspaceFinding } from '../shared/workspaceDiagnostics'
import type { Runtime } from './runtime/types'
import { isPlainObject } from './jsonUtils'
import { readOptional, replaceText } from './workspaceFormat'

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException)?.code === 'ENOENT' || /^ENOENT\b/.test(String((error as Error)?.message))
const sessions = PROJECT_AGENT_DIR + '/sessions/'
const limit = 512
const stringify = (data: unknown) => JSON.stringify(data, null, 2) + '\n'
type Kind = WorkspaceFinding['kind']
type Reason = WorkspaceFinding['reason']
type Row = Record<string, unknown>
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(isPlainObject) : []
}

/** A repair only changes registry metadata. All reads and writes use the owner's file scope. */
export async function recovery(runtime: Runtime, root: string, scope: string) {
  const files = runtime.file
  const actual = async (p: string) => runtime.validatePathStrict(p, undefined, scope)
  const canonical = await actual(root)
  const reasons = new Map<string, Reason>()
  const repairs: Kind[] = []
  const names = new Map<string, { title: string; kind: Kind; panel?: string }>()
  const at = (ref: string) => resolveReference(root, ref)
  const managed = async (ref: string) => {
    const p = at(ref)
    if (!p || /^(?:[/\\]|[a-z]:)/i.test(ref) || isRuntimeLocator(ref) || storeReference(root, p) !== ref)
      throw new Error()
    const target = await actual(p)
    if (storeReference(canonical, target) !== ref) throw new Error()
    return p
  }
  async function exists(ref: string) {
    try {
      await files.stat(await managed(ref))
      return true
    } catch (error) {
      if (missing(error)) return false
      throw error
    }
  }
  async function children(parent: string) {
    const list = await files.readDir(await managed(parent))
    if (list.length > limit) throw new Error()
    return list.filter((e) => e.name !== '.' && e.name !== '..' && !/[/\\]/.test(e.name))
  }
  async function text(ref: string) {
    const p = await managed(ref)
    if (((await files.stat(p)).size ?? 0) > 4 * 1024 * 1024) throw new Error()
    return files.readFile(p)
  }
  async function optional(ref: string) {
    try {
      return await readOptional(files, await managed(ref))
    } catch (error) {
      if (missing(error)) return null
      throw error
    }
  }
  const prefix = PROJECT_DIR + '/'
  const backup = prefix + 'recovery'
  async function prepareBackup() {
    // validatePathStrict also resolves the closest existing parent on creation.
    await managed(PROJECT_DIR)
    await files.mkdir(at(backup)!)
    return managed(backup)
  }
  async function commit(name: string, raw: string, next: unknown) {
    const ref = prefix + name
    const target = await managed(ref)
    const copy = (await prepareBackup()) + '/before-' + randomUUID() + '.json'
    await files.writeFile(copy, raw)
    if ((await files.readFile(copy)) !== raw || (await files.readFile(target)) !== raw) throw new Error()
    const content = stringify(next)
    await replaceText(files, target, content)
    if ((await files.readFile(target)) !== content) throw new Error()
  }
  async function registry(name: string, edit: (data: Row) => Promise<Kind[]>) {
    try {
      const raw = await optional(prefix + name)
      if (!raw) return
      const data: unknown = JSON.parse(raw)
      if (!isPlainObject(data)) return
      const changed = await edit(data)
      if (changed.length) {
        await commit(name, raw, data)
        repairs.push(...changed)
      }
    } catch {
      /* The final independent inspection reports unresolved references. */
    }
  }

  // Never match a display name or an encoded working directory. A session header
  // must agree with the stable UUID in the saved native session filename.
  async function sessionIndex() {
    const result = new Map<string, string[]>()
    let inspected = 0
    for (const dir of await children(sessions.slice(0, -1))) {
      if (!dir.isDirectory || !/^--.*--$/.test(dir.name)) continue
      const folder = sessions + dir.name
      for (const entry of await children(folder)) {
        if (entry.isDirectory || !entry.name.endsWith('.jsonl') || entry.name.endsWith('.events.jsonl')) continue
        if (++inspected > limit) throw new Error()
        const ref = folder + '/' + entry.name
        const p = await managed(ref)
        const first = files.readRange
          ? Buffer.from((await files.readRange(p, 0, 16384)).data).toString('utf8')
          : await files.readFile(p)
        let header
        try {
          header = JSON.parse(first.split('\n', 1)[0])
        } catch {
          continue
        }
        if (header?.type === 'session' && typeof header.id === 'string')
          result.set(header.id, [...(result.get(header.id) ?? []), ref])
      }
    }
    return result
  }
  let index: ReturnType<typeof sessionIndex> | undefined
  let chats: Row[] | undefined
  await registry('chats.json', async (data) => {
    if (!Array.isArray(data.chats)) return []
    chats = rows(data.chats)
    const fixed: Kind[] = []
    const used = new Set(chats.map((c) => c.sessionFile))
    for (const row of chats) {
      const ref = row.sessionFile
      if (typeof ref !== 'string') continue
      names.set(ref, {
        kind: 'chat',
        title: String(row.title ?? row.id),
        panel: typeof row.hostPanelId === 'string' ? row.hostPanelId : undefined,
      })
      if (!ref.startsWith(sessions) || !/^--[^/]+--\//.test(ref.slice(sessions.length))) continue
      const id = /_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i.exec(ref)?.[1]
      if (!id) continue
      try {
        if (await exists(ref)) continue
        if (!(await exists(sessions.slice(0, -1)))) continue
        const matches = (await (index ??= sessionIndex())).get(id) ?? []
        if (!matches.length) continue
        if (
          matches.length !== 1 ||
          used.has(matches[0]) ||
          chats.some(
            (other) =>
              other !== row && typeof other.sessionFile === 'string' && other.sessionFile.endsWith('_' + id + '.jsonl'),
          )
        ) {
          reasons.set(ref, 'ambiguous')
          continue
        }
        const transcript = await files.readFile(await managed(matches[0]))
        const messages = transcript
          .split('\n')
          .filter((line) => line.trim())
          .map((line) => JSON.parse(line))
        if (
          messages[0]?.id !== id ||
          !messages.some(
            (entry) =>
              entry?.type === 'message' &&
              entry.message?.role &&
              (typeof entry.message.content === 'string' || Array.isArray(entry.message.content)),
          ) ||
          (await exists(ref + '.events.jsonl'))
        ) {
          reasons.set(ref, 'pending')
          continue
        }
        used.add(matches[0])
        row.sessionFile = matches[0]
        fixed.push('chat')
      } catch {
        reasons.set(ref, 'inaccessible')
      }
    }
    return fixed
  })
  const layout = await optional(prefix + 'workspace.json')
    .then((raw) => (raw ? JSON.parse(raw) : {}))
    .catch(() => null)
  const panels = layout?.panels ?? {}
  for (const row of names.values()) if (row.panel) row.panel = panels[row.panel]?.title
  await registry('session.json', async (data) => {
    const retired = new Set<Row>()
    for (const tree of rows(data.worktrees)) {
      const ref = tree.path
      if (typeof ref !== 'string') continue
      names.set(ref, { kind: 'worktree', title: String(tree.label ?? ref) })
      if (!tree.id || !chats || !layout || ref === '.' || !at(ref) || ref.startsWith('/') || /^[a-z]:/i.test(ref))
        continue
      const references = [...chats, ...Object.values(panels), ...Object.values(data.panels ?? {})]
      if (references.some((r) => isPlainObject(r) && (r.worktreeId === tree.id || r.workingDirectory === ref))) continue
      try {
        if (await exists(ref)) continue
        const trees = await runtime.vcs.worktreeList(root, { scopeId: scope })
        if (trees.some((t) => t.isCurrent && t.path === root) && !trees.some((t) => t.path === at(ref)))
          retired.add(tree)
      } catch {
        /* Offline or uncertain registrations stay available. */
      }
    }
    if (!retired.size) return []
    data.worktrees = (data.worktrees as Row[]).filter((t) => !retired.has(t))
    return ['worktree']
  })

  // Content without an intrinsic ID can only be recovered after a known-good
  // observation. Keep digests in the ignored recovery folder, never in a skill.
  const evidence = backup + '/resources.json'
  const known: Record<string, unknown> = await optional(evidence)
    .then((raw) => (raw ? JSON.parse(raw) : {}))
    .then((x) => (isPlainObject(x) ? x : {}))
    .catch(() => ({}))
  const before = JSON.stringify(known)
  async function identify(kind: Kind, ref: string, id: string, suffix: string) {
    const content = await text(ref + suffix)
    if (kind === 'board' || kind === 'map') return parse(content)?.id === id
    return hash(content) === known[kind + ':' + id]
  }
  for (const kind of ['board', 'map', 'artifact', 'skill'] as const) {
    await registry(kind === 'skill' ? 'skills.json' : kind + 's/registry.json', async (data) => {
      const fixed: Kind[] = []
      const items =
        kind === 'skill' ? rows(data.skills).map((row) => [row.skillId, row] as const) : Object.entries(data)
      for (const [id, row] of items) {
        if (typeof id !== 'string' || !isPlainObject(row) || typeof row.path !== 'string') continue
        const ref = row.path
        names.set(ref, { kind, title: String(row.name ?? row.label ?? id) })
        const skill = kind === 'skill'
        if (skill && !ref.endsWith('/SKILL.md')) continue
        const folder = skill ? ref.slice(0, -9) : ref
        const parent = folder.slice(0, folder.lastIndexOf('/'))
        if (!parent || !folder.includes('/') || !at(ref) || storeReference(root, at(ref)!) !== ref) continue
        const suffix = skill
          ? '/SKILL.md'
          : kind === 'artifact'
            ? row.kind === 'html'
              ? '/artifact.html'
              : '/artifact.jsx'
            : '/' + kind + '.yaml'
        const key = kind + ':' + id
        try {
          if (await exists(ref)) {
            if (skill || kind === 'artifact') known[key] = hash(await text(folder + suffix))
            continue
          }
          if ((skill || kind === 'artifact') && !known[key]) continue
          const matches: string[] = []
          for (const node of await children(parent)) {
            if (!node.isDirectory || node.name.startsWith('.')) continue
            const sibling = parent + '/' + node.name
            if ((await exists(sibling + suffix)) && (await identify(kind, sibling, id, suffix))) matches.push(sibling)
          }
          if (matches.length > 1) reasons.set(ref, 'ambiguous')
          if (
            matches.length === 1 &&
            !items.some(([, other]) => isPlainObject(other) && other.path === matches[0] + (skill ? suffix : ''))
          ) {
            row.path = matches[0] + (skill ? suffix : '')
            fixed.push(kind)
          }
        } catch {
          reasons.set(ref, 'inaccessible')
        }
      }
      return fixed
    })
  }
  if (before !== JSON.stringify(known))
    try {
      await prepareBackup()
      await replaceText(files, at(evidence)!, stringify(known))
    } catch {
      /* Evidence is optional. Do not infer identities without it. */
    }
  // A linked file already carries the hash of its bytes. Only consider a
  // unique unclaimed sibling of the same format, never an external source.
  const sourceFile = 'sources/registry.json'
  try {
    const raw = await optional(prefix + sourceFile)
    const sources = raw && JSON.parse(raw)
    const records = rows(sources)
    const selected = new Set<string>()
    for (const source of records) {
      const ref = source.relativePath
      if (typeof ref !== 'string' || !ref.includes('/') || typeof source.fingerprint !== 'string') continue
      names.set(ref, { kind: 'source', title: ref })
      if (await exists(ref)) continue
      const parent = ref.slice(0, ref.lastIndexOf('/'))
      const ext = /\.[a-z0-9]+$/i.exec(ref)?.[0]
      if (!ext) continue
      const matches: string[] = []
      for (const entry of await children(parent)) {
        if (entry.isDirectory || entry.name.startsWith('.') || !entry.name.endsWith(ext)) continue
        const target = parent + '/' + entry.name
        const p = await managed(target)
        if (((await files.stat(p)).size ?? 0) > 4 * 1024 * 1024) throw new Error()
        const bytes = files.readBinary ? await files.readBinary(p) : Buffer.from(await files.readFile(p))
        if (hash(bytes) === source.fingerprint) matches.push(target)
      }
      if (matches.length > 1) reasons.set(ref, 'ambiguous')
      if (
        matches.length === 1 &&
        !records.some(
          (row) => row.relativePath === matches[0] || (row !== source && row.fingerprint === source.fingerprint),
        )
      ) {
        source.relativePath = matches[0]
        selected.add(ref)
      }
    }
    if (raw && selected.size) {
      await commit(sourceFile, raw, sources)
      repairs.push('source')
    }
  } catch {
    /* Preserve unavailable and ambiguous links. */
  }
  return { reasons, names, repairs, name: typeof layout?.name === 'string' ? layout.name : '' }
}
