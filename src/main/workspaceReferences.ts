import { isRuntimeLocator, parseLocator } from '../shared/runtimeLocator'
import { resolveReference, storeReference } from '../shared/workspaceReference'
import type { ProjectWorkspaceFile, ProjectSessionFile } from '../shared/types'
import { PROJECT_DIR } from '../shared/brandFolders'
import type { Runtime } from './runtime/types'
import { recovery } from './workspaceRecovery'
import type { WorkspaceReport, WorkspaceFinding } from '../shared/workspaceDiagnostics'
import { readOptional } from './workspaceFormat'

function internal(value: unknown): value is string {
  return typeof value === 'string' && !!value && !isRuntimeLocator(value) && !/^(?:[/\\]|[a-z]:)/i.test(value)
}

/** Change only the restore snapshot. Never edit a persisted preference during inspection. */
export async function restoreDirectories(
  root: string,
  layout: ProjectWorkspaceFile,
  session: ProjectSessionFile | null,
  available: (path: string) => Promise<boolean>,
) {
  for (const [id, panel] of Object.entries(layout.panels ?? {})) {
    if (panel.type !== 'terminal') continue
    const state = session?.panels[id]
    const value = state?.workingDirectory ?? panel.workingDirectory
    if (!internal(value) || value === '.') continue
    const resolved = resolveReference(root, value)
    if (resolved && (await available(parseLocator(resolved).path).catch(() => false))) continue
    if (state?.workingDirectory) state.workingDirectory = '.'
    else panel.workingDirectory = '.'
  }
}

// Only inspect fields whose storage contract is a path. Never walk user content,
// execute an extension, or probe a foreign host while opening a copied folder.
export async function inspectReferences(
  runtime: Runtime,
  root: string,
  scopeId: string,
  options?: {
    previous: string[]
    report: (report: WorkspaceReport) => void
  },
) {
  const { reasons, names, repairs, name } = await recovery(runtime, root, scopeId)
  const refs = new Set<string>()
  const issues = new Set<string>()
  const add = (value: unknown) => {
    if (internal(value) && value !== '.') refs.add(value.replace(/^\.\//, ''))
  }
  const read = async (name: string) => {
    try {
      const raw = await readOptional(runtime.file, root + '/' + PROJECT_DIR + '/' + name)
      return raw && JSON.parse(raw)
    } catch {
      issues.add(name)
      return null
    }
  }
  const layout: ProjectWorkspaceFile | null = await read('workspace.json')
  for (const panel of Object.values(layout?.panels ?? {})) {
    add(panel?.filePath)
    if (internal(panel?.workingDirectory))
      names.set(panel.workingDirectory, { kind: 'directory', title: panel.title || panel.workingDirectory })
    add(panel?.workingDirectory)
  }
  for (const [media, transcript] of Object.entries(layout?.mediaTranscripts ?? {})) {
    add(media)
    add(transcript)
  }
  const session: ProjectSessionFile | null = await read('session.json')
  for (const panel of Object.values(session?.panels ?? {})) add(panel?.workingDirectory)
  const trees = session?.worktrees
  if (Array.isArray(trees)) for (const tree of trees) add(tree?.path)
  const chats = (await read('chats.json'))?.chats
  if (Array.isArray(chats))
    for (const chat of chats) {
      add(chat?.sessionFile)
      for (const link of [chat?.quickSubject, chat?.quickOutcome?.made]) {
        if (link?.kind === 'file' && typeof link.id === 'string' && link.id.startsWith('./')) add(link.id)
      }
    }
  const skills = (await read('skills.json'))?.skills
  if (Array.isArray(skills)) for (const skill of skills) add(skill?.path)
  for (const kind of ['boards', 'maps', 'artifacts', 'sources']) {
    const registry = await read(kind + '/registry.json')
    for (const entry of Object.values<{ relativePath?: string; path?: string }>(registry ?? {})) {
      add(kind === 'sources' ? entry?.relativePath : entry?.path)
    }
  }
  const foldedNames = new Map<string, string>()
  const invalid = /[<>:"|?*\u0000-\u001f]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
  const canonical = await runtime.validatePathStrict(root, undefined, scopeId)
  const check = async (ref: string) => {
    const key = ref.normalize('NFC').toLowerCase()
    const prior = foldedNames.get(key)
    if (prior && prior !== ref) {
      issues.add(prior)
      issues.add(ref)
    }
    foldedNames.set(key, ref)
    const target = resolveReference(root, ref)
    if (ref.split(/[/\\]/).some((part) => invalid.test(part))) issues.add(ref)
    if (!target) {
      issues.add(ref)
      return
    }
    try {
      const actual = await runtime.validatePathStrict(target, undefined, scopeId)
      if (storeReference(canonical, actual) === actual) issues.add(ref)
      else await runtime.file.stat(target)
    } catch (error) {
      issues.add(ref)
      if (!reasons.has(ref))
        reasons.set(
          ref,
          (error as NodeJS.ErrnoException)?.code === 'ENOENT' || /^ENOENT/.test((error as Error)?.message)
            ? 'missing'
            : 'inaccessible',
        )
    }
  }
  const list = [...refs]
  for (let i = 0; i < list.length; i += 8) await Promise.all(list.slice(i, i + 8).map(check))
  const findings: WorkspaceFinding[] = [...issues].map((path) => ({
    path,
    reason: reasons.get(path) ?? 'invalid',
    ...(names.get(path) ?? { kind: 'file', title: path }),
  }))
  const fingerprints = findings
    .filter((f) => f.kind !== 'worktree')
    .map((f) => JSON.stringify([root, f.kind, f.path, f.reason]))
  options?.report({
    root,
    name,
    findings,
    repairs,
    fingerprints,
    notify: fingerprints.some((id) => !options.previous.includes(id)),
  })
  return [...issues]
}
